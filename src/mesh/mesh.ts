// PolyMesh: la malla poligonal de Kulture. Caras de cualquier número de lados (triángulos, quads, n-gons),
// guardadas en formato compacto (CSR): FO[i]..FO[i+1] delimita los vértices de la cara i dentro de FV.
// Una malla NO se modifica después de construirse: cada operación devuelve una malla nueva. Eso hace que
// deshacer sea gratis (el historial guarda referencias) y que el visor pueda cachear por versión.
//
// Cada cara lleva una «región» con nombre (FR → regions[]) y una ranura de material (FM). Las regiones son la
// forma en que una IA se refiere a partes de la malla sin depender de índices que cambian: "top", "cuello.lado"...

import { type Vec3, type Mat4, type Box, v3, m4, emptyBox, boxGrow, hypot } from "../math/vec.ts"
import { EdgeTable } from "./edges.ts"
import { brief, onRest } from "../core/rest.ts"
import { common, forgetOf, madeOf, offer } from "../core/common.ts"
import { Recent, clear, derived, inherit, stir, stow } from "../core/attic.ts"
import { gid, isCommon } from "../core/ident.ts"
import { list } from "../core/shared.ts"
import { TriBuffers } from "./triangles.ts"
export { TriBuffers }

type Kind = typeof Float64Array | typeof Int32Array | typeof Uint16Array
const typed = new WeakMap<object, Float64Array | Int32Array | Uint16Array>()
/** Una lista corriente, hecha bloque de números. Si ya se había hecho y sigue igual, la misma: por ella se sabe si dos mallas tienen las mismas caras. */
function listed<T extends Float64Array | Int32Array | Uint16Array>(l: ArrayLike<number>, Kind: Kind): T {
  if (l instanceof Kind) return l as T
  const known = typed.get(l)
  if (known instanceof Kind && known.length === l.length) {
    let i = 0
    while (i < l.length && known[i] === l[i]) i++
    if (i === l.length) return known as T
  }
  const out = new Kind(l.length)
  out.set(l)
  typed.set(l, out)
  return out as T
}
/** Una lista de medidas o de índices como la llevan las mallas: si ya lo era, la misma. */
export const reals = (l: ArrayLike<number>): Float64Array => listed(l, Float64Array)
export const integers = (l: ArrayLike<number>): Int32Array => listed(l, Int32Array)
/** Las regiones y las ranuras caben de sobra en dos bytes; si algún día no, van en cuatro y se leen igual. */
function tags(l: ArrayLike<number>): Uint16Array {
  if (l instanceof Uint16Array) return l
  for (let i = 0; i < l.length; i++) if (l[i] > 65535) return listed<Int32Array>(l, Int32Array) as unknown as Uint16Array
  return listed(l, Uint16Array)
}

export class PolyMesh {
  /** Posiciones xyz seguidas. */
  readonly P: Float64Array
  /** Desplazamientos de cara; longitud = caras + 1. */
  readonly FO: Int32Array
  /** Índices de vértice de todas las caras, seguidos. */
  readonly FV: Int32Array
  /** Región de cada cara (índice en `regions`). */
  readonly FR: Uint16Array
  /** Ranura de material de cada cara. */
  readonly FM: Uint16Array
  /** Nombres de región; el índice 0 es "" (sin región). */
  readonly regions: string[]
  /**
   * Hacia dónde mira la superficie en cada esquina de cada cara (tres números por esquina, en el orden de FV) donde las caras de alrededor no lo
   * dicen: en los cortes de algo curvo. Con ceros, lo que digan las caras. Lo escribe src/mesh/soft.ts.
   */
  readonly soft?: Float32Array

  private _normals?: Float64Array
  private _areas?: Float64Array
  private _bbox?: Box
  private _edges?: EdgeTable
  private static shaded = new Recent<PolyMesh>(40e6, (m) => (m._normals = m._areas = undefined))
  private static joined = new Recent<PolyMesh>(40e6, (m) => (m._edges = undefined))

  /** Las listas corrientes se copian; las que ya son bloques de números del tipo que toca se quedan tal cual, y no se deben tocar después. */
  constructor(P: ArrayLike<number>, FO: ArrayLike<number>, FV: ArrayLike<number>, FR: ArrayLike<number>, FM: ArrayLike<number>, regions: string[], soft?: Float32Array) {
    this.P = listed(P, Float64Array)
    this.FO = listed(FO, Int32Array)
    this.FV = listed(FV, Int32Array)
    this.FR = tags(FR)
    this.FM = tags(FM)
    this.regions = regions
    this.soft = soft
  }

  get nv(): number {
    return this.P.length / 3
  }
  get nf(): number {
    return this.FO.length - 1
  }

  /** La lleva al desván: suelta lo que se calculó de ella. Devuelve lo que pesa, sin las listas que comparta con lo que sigue en uso. */
  shelve(busy: ReadonlySet<unknown>): number {
    this._normals = this._areas = this._edges = this._bbox = undefined
    clear(this)
    stow(this)
    const mine = this.lists().filter((l) => !busy.has(l))
    mine.forEach(clear)
    forgetOf([this, ...mine].filter(isCommon).map(gid))
    return mine.reduce((n, l) => n + l.byteLength, 0)
  }
  /** Sus listas. */
  lists(): (Float64Array | Int32Array | Uint16Array | Float32Array)[] {
    const { P, FO, FV, FR, FM, soft } = this
    return soft ? [P, FO, FV, FR, FM, soft] : [P, FO, FV, FR, FM]
  }

  /** La misma malla con otras listas iguales a las suyas, en el orden de `lists`. Lo calculado sigue valiendo. */
  relisted([P, FO, FV, FR, FM, soft]: ArrayLike<number>[]): PolyMesh {
    const out = new PolyMesh(P, FO, FV, FR, FM, this.regions, soft as Float32Array | undefined)
    out._normals = this._normals
    out._areas = this._areas
    out._bbox = this._bbox
    out._edges = this._edges
    inherit(this, out)
    return out
  }

  static empty(): PolyMesh {
    return new PolyMesh([], [0], [], [], [], [""])
  }

  vert(i: number): Vec3 {
    return [this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2]]
  }

  /** Vértices de la cara f, en orden antihorario visto desde fuera. */
  face(f: number): number[] {
    const { FO, FV } = this, a = FO[f], n = FO[f + 1] - a, out = new Array<number>(n)
    for (let k = 0; k < n; k++) out[k] = FV[a + k]
    return out
  }
  faceSize(f: number): number {
    return this.FO[f + 1] - this.FO[f]
  }
  regionOf(f: number): string {
    return this.regions[this.FR[f]] ?? ""
  }
  /** Lo que lleva apuntado una cara de cómo se redondea, si lleva algo. */
  softOf(f: number): Float32Array | undefined {
    const own = this.soft?.subarray(this.FO[f] * 3, this.FO[f + 1] * 3)
    return own?.some((v) => v !== 0) ? own : undefined
  }

  /** Normales de cara (método de Newell, robusto con n-gons algo alabeados). 3 números por cara. */
  faceNormals(): Float64Array {
    if (this._normals) return this._normals
    stir(this)
    const { P, FO, FV } = this
    const N = new Float64Array(this.nf * 3), W = new Float64Array(this.nf)
    for (let f = 0; f < this.nf; f++) {
      let nx = 0, ny = 0, nz = 0
      const a = FO[f], b = FO[f + 1]
      for (let k = a; k < b; k++) {
        const i = FV[k] * 3
        const j = FV[k + 1 < b ? k + 1 : a] * 3
        nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
        ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
        nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
      }
      const size = hypot(nx, ny, nz), l = size || 1
      W[f] = size / 2
      N[f * 3] = nx / l
      N[f * 3 + 1] = ny / l
      N[f * 3 + 2] = nz / l
    }
    this._areas = W
    PolyMesh.shaded.add(this, 32 * this.nf)
    return (this._normals = N)
  }
  /** Área de cada cara. */
  faceAreas(): Float64Array {
    if (!this._areas) this._normals = undefined
    this.faceNormals()
    return this._areas!
  }
  faceNormal(f: number): Vec3 {
    const N = this.faceNormals()
    return [N[f * 3], N[f * 3 + 1], N[f * 3 + 2]]
  }
  faceCenter(f: number): Vec3 {
    const { P, FO, FV } = this
    let x = 0, y = 0, z = 0
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const i = FV[k] * 3
      x += P[i]
      y += P[i + 1]
      z += P[i + 2]
    }
    const n = b - a
    return [x / n, y / n, z / n]
  }
  faceArea(f: number): number {
    const { P, FO, FV } = this
    let nx = 0, ny = 0, nz = 0
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const i = FV[k] * 3
      const j = FV[k + 1 < b ? k + 1 : a] * 3
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
      ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
      nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
    }
    return hypot(nx, ny, nz) / 2
  }

  bbox(): Box {
    if (this._bbox) return this._bbox
    stir(this)
    const b = emptyBox()
    const P = this.P
    for (let i = 0; i < P.length; i += 3) boxGrow(b, [P[i], P[i + 1], P[i + 2]])
    return (this._bbox = b)
  }

  /** Clave única de una arista sin dirección. */
  edgeKey(a: number, b: number): number {
    return a < b ? a * this.nv + b : b * this.nv + a
  }
  edgeFromKey(k: number): [number, number] {
    const nv = this.nv
    return [Math.floor(k / nv), k % nv]
  }

  /** Mapa arista → caras que la usan. 1 cara = borde abierto, 2 = normal, 3 o más = no es variedad. */
  edges(): EdgeTable {
    if (!this._edges) {
      stir(this)
      this._edges = new EdgeTable(this.FO, this.FV, this.nv)
      PolyMesh.joined.add(this, this._edges.bytes)
    }
    return this._edges
  }

  /** Volumen con signo (positivo si las normales miran hacia fuera). Solo tiene sentido en mallas cerradas. */
  volume(): number {
    const { P, FO, FV } = this
    let vol = 0
    for (let f = 0; f < this.nf; f++) {
      const a = FO[f], b = FO[f + 1]
      const i0 = FV[a] * 3
      for (let k = a + 1; k + 1 < b; k++) {
        const i1 = FV[k] * 3, i2 = FV[k + 1] * 3
        vol +=
          P[i0] * (P[i1 + 1] * P[i2 + 2] - P[i1 + 2] * P[i2 + 1]) -
          P[i0 + 1] * (P[i1] * P[i2 + 2] - P[i1 + 2] * P[i2]) +
          P[i0 + 2] * (P[i1] * P[i2 + 1] - P[i1 + 1] * P[i2])
      }
    }
    return vol / 6
  }

  area(): number {
    let a = 0
    for (let f = 0; f < this.nf; f++) a += this.faceArea(f)
    return a
  }

  /** Copia con las posiciones transformadas por una matriz. Si la matriz invierte (escala negativa), gira las caras. */
  transformed(m: Mat4): PolyMesh {
    const P = new Float64Array(this.P.length)
    for (let i = 0; i < P.length; i += 3) {
      const x = this.P[i], y = this.P[i + 1], z = this.P[i + 2]
      P[i] = m[0] * x + m[4] * y + m[8] * z + m[12]
      P[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
      P[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    }
    const det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
    // Solo movida, mira igual: la misma lista, que así la siguen compartiendo las copias
    let soft = this.soft
    if (soft && ![0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => m[i] === +(i % 5 === 0))) {
      const S = soft, N = m4.normalMatrix(m), side = det < 0 ? -1 : 1
      soft = new Float32Array(S.length)
      for (let i = 0; i < S.length; i += 3) if (S[i] || S[i + 1] || S[i + 2]) soft.set(v3.scale(v3.norm(m4.dir(N, [S[i], S[i + 1], S[i + 2]])), side), i)
    }
    const out = new PolyMesh(P, this.FO, this.FV, this.FR, this.FM, this.regions, soft)
    return det < 0 ? out.flipped() : out
  }

  /** Copia con todas las caras en sentido contrario (normales invertidas). */
  flipped(): PolyMesh {
    const FV = new Int32Array(this.FV.length), S = this.soft, soft = S && new Float32Array(S.length)
    for (let f = 0; f < this.nf; f++) {
      const a = this.FO[f], b = this.FO[f + 1]
      for (let k = a; k < b; k++) {
        const from = a + (b - 1 - k)
        FV[k] = this.FV[from]
        if (soft) for (let c = 0; c < 3; c++) soft[k * 3 + c] = -S![from * 3 + c]
      }
    }
    return new PolyMesh(this.P, this.FO, FV, this.FR, this.FM, this.regions, soft)
  }

  /** Copia con otras posiciones y la misma topología (para deformaciones). */
  withPositions(P: ArrayLike<number>): PolyMesh {
    const out = new PolyMesh(P, this.FO, this.FV, this.FR, this.FM, this.regions)
    return this.soft ? new PolyMesh(P, this.FO, this.FV, this.FR, this.FM, this.regions, this.softOn(out)) : out
  }
  /** Lo apuntado del redondeo, llevado a las mismas caras en otro sitio: gira lo que haya girado cada una. */
  private softOn(to: PolyMesh): Float32Array {
    const out = new Float32Array(this.soft!.length)
    const frame = (m: PolyMesh, f: number): [Vec3, Vec3, Vec3] => {
      const n = m.faceNormal(f), d = v3.sub(m.vert(m.FV[m.FO[f]]), m.faceCenter(f)), u = v3.norm(v3.sub(d, v3.scale(n, v3.dot(d, n))))
      return [u, v3.cross(n, u), n]
    }
    for (let f = 0; f < this.nf; f++) {
      const own = this.softOf(f)
      if (!own) continue
      const a = frame(this, f), b = frame(to, f)
      for (let i = 0; i < own.length; i += 3) {
        const s: Vec3 = [own[i], own[i + 1], own[i + 2]], w = a.map((e) => v3.dot(e, s))
        for (let c = 0; c < 3; c++) out[this.FO[f] * 3 + i + c] = b[0][c] * w[0] + b[1][c] * w[1] + b[2][c] * w[2]
      }
    }
    return out
  }

  /** Caras de cada vértice en formato CSR: [offsets, caras]. */
  vertexFaces(): [Uint32Array, Uint32Array] {
    const nv = this.nv
    const off = new Uint32Array(nv + 1)
    for (let k = 0; k < this.FV.length; k++) off[this.FV[k] + 1]++
    for (let i = 0; i < nv; i++) off[i + 1] += off[i]
    const fill = off.slice(0, nv)
    const list = new Uint32Array(this.FV.length)
    for (let f = 0; f < this.nf; f++) {
      for (let k = this.FO[f]; k < this.FO[f + 1]; k++) list[fill[this.FV[k]]++] = f
    }
    return [off, list]
  }

  /** Resumen de regiones: nombre → nº de caras. */
  regionCounts(): Record<string, number> {
    const { FR, regions, nf } = this, many = new Map<number, number>(), out: Record<string, number> = {}
    // Casi siempre van seguidas las de la misma
    for (let f = 0; f < nf; ) {
      const r = FR[f], from = f
      while (f < nf && FR[f] === r) f++
      many.set(r, (many.get(r) ?? 0) + f - from)
    }
    for (const [r, n] of many) if (regions[r]) out[regions[r]] = (out[regions[r]] ?? 0) + n
    return out
  }
}

/** Constructor de mallas. Las operaciones crean una malla nueva con esto. */
export class MeshBuilder {
  P: number[] = []
  FO: number[] = [0]
  FV: number[] = []
  FR: number[] = []
  FM: number[] = []
  regions: string[] = [""]
  private regionIndex = new Map<string, number>([["", 0]])
  /** El redondeo apuntado, si alguna cara lo trae (PolyMesh.soft). */
  private soft: number[] | null = null

  get nv(): number {
    return this.P.length / 3
  }
  get nf(): number {
    return this.FO.length - 1
  }

  vertex(p: Vec3): number {
    this.P.push(p[0], p[1], p[2])
    return this.P.length / 3 - 1
  }

  region(name: string): number {
    let i = this.regionIndex.get(name)
    if (i === undefined) {
      i = this.regions.length
      this.regions.push(name)
      this.regionIndex.set(name, i)
    }
    return i
  }

  /** Añade una cara. Ignora las degeneradas (menos de 3 vértices distintos). `soft`: lo que lleva apuntado de su redondeo (PolyMesh.softOf). */
  face(verts: number[], region = "", material = 0, soft?: ArrayLike<number>): number {
    const clean: number[] = [], kept: number[] = []
    for (let i = 0; i < verts.length; i++) {
      const v = verts[i]
      if (v !== verts[(i + 1) % verts.length] && !clean.includes(v)) {
        clean.push(v)
        if (soft) kept.push(i)
      }
    }
    if (clean.length < 3) return -1
    if (soft && !this.soft) this.soft = new Array(this.FV.length * 3).fill(0)
    if (this.soft) for (let i = 0; i < clean.length; i++) for (let c = 0; c < 3; c++) this.soft.push(soft ? soft[kept[i] * 3 + c] : 0)
    for (const v of clean) this.FV.push(v)
    this.FO.push(this.FV.length)
    this.FR.push(this.region(region))
    this.FM.push(material)
    return this.FO.length - 2
  }

  /** Copia todos los vértices de una malla; devuelve el desplazamiento de índices. */
  appendVertices(m: PolyMesh): number {
    const base = this.nv
    for (let i = 0; i < m.P.length; i++) this.P.push(m.P[i])
    return base
  }

  /** Copia una cara de otra malla (sus vértices ya deben estar copiados con el desplazamiento dado). */
  copyFace(m: PolyMesh, f: number, base = 0, regionPrefix = "", materialOffset = 0): number {
    // Casi todas pasan tal cual: sin listas por el camino
    if (!this.soft && !m.soft) {
      const a = m.FO[f], b = m.FO[f + 1], { FV } = m
      let plain = b - a > 2
      for (let i = a; plain && i < b; i++) for (let j = i + 1; j < b; j++) if (FV[i] === FV[j]) { plain = false; break }
      if (plain) {
        for (let i = a; i < b; i++) this.FV.push(FV[i] + base)
        this.FO.push(this.FV.length)
        this.FR.push(this.named(m, m.FR[f], regionPrefix))
        this.FM.push(m.FM[f] + materialOffset)
        return this.FO.length - 2
      }
    }
    const verts = m.face(f)
    if (base) for (let i = 0; i < verts.length; i++) verts[i] += base
    const r = m.regionOf(f)
    return this.face(verts, regionPrefix && r ? `${regionPrefix}${r}` : r, m.FM[f] + materialOffset, m.softOf(f))
  }

  /** Qué número tiene aquí cada región de la malla de la que se está copiando. */
  private ids: { regions: readonly string[]; prefix: string; at: Int32Array } | null = null
  private named(m: PolyMesh, r: number, prefix: string): number {
    if (this.ids?.regions !== m.regions || this.ids.prefix !== prefix) this.ids = { regions: m.regions, prefix, at: new Int32Array(m.regions.length + 1).fill(-1) }
    const { at } = this.ids
    if (r >= at.length) return this.region("")
    if (at[r] < 0) { const name = m.regions[r] ?? ""; at[r] = this.region(prefix && name ? `${prefix}${name}` : name) }
    return at[r]
  }

  /** Copia una cara tal cual, con los mismos vértices y sin su redondeo: lo que no cambia de una malla que se retoca. */
  keepFace(m: PolyMesh, f: number): number {
    const a = m.FO[f], b = m.FO[f + 1], name = m.regionOf(f)
    let plain = b - a > 2 && !this.soft
    for (let i = a; plain && i < b; i++) for (let j = i + 1; j < b; j++) if (m.FV[i] === m.FV[j]) plain = false
    if (!plain) return this.face(m.face(f), name, m.FM[f])
    for (let i = a; i < b; i++) this.FV.push(m.FV[i])
    this.FO.push(this.FV.length)
    this.FR.push(this.region(name))
    this.FM.push(m.FM[f])
    return this.FO.length - 2
  }

  /** Añade una malla entera. */
  append(m: PolyMesh, opts: { regionPrefix?: string; materialOffset?: number } = {}): void {
    const base = this.appendVertices(m)
    for (let f = 0; f < m.nf; f++) this.copyFace(m, f, base, opts.regionPrefix ?? "", opts.materialOffset ?? 0)
  }

  /** Termina la malla. Quita los vértices que ninguna cara usa. */
  build(): PolyMesh {
    const nv = this.nv
    const used = new Uint8Array(nv)
    for (const v of this.FV) used[v] = 1
    let unused = 0
    for (let i = 0; i < nv; i++) if (!used[i]) unused++
    const soft = this.soft ? Float32Array.from(this.soft) : undefined
    if (!unused) return new PolyMesh(this.P, this.FO, this.FV, this.FR, this.FM, this.regions, soft)
    const remap = new Int32Array(nv)
    const P: number[] = []
    for (let i = 0; i < nv; i++) {
      if (used[i]) {
        remap[i] = P.length / 3
        P.push(this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2])
      }
    }
    const FV = this.FV.map((v) => remap[v])
    return new PolyMesh(P, this.FO, FV, this.FR, this.FM, this.regions, soft)
  }
}

// ------------------------------------------------------------------ triangulación y normales de vértice

/**
 * ¿Se parte un cuadro por la diagonal de su primera esquina a la tercera? Va por la más corta: da mejores triángulos en los alabeados. Si tiene una
 * esquina hacia dentro (una punta de flecha), solo vale la que sale de ella: la otra dejaría un triángulo del revés. `a`…`d`: dónde empiezan en P.
 */
function cutsAC(P: ArrayLike<number>, a: number, b: number, c: number, d: number): boolean {
  const ux = P[c] - P[a], uy = P[c + 1] - P[a + 1], uz = P[c + 2] - P[a + 2], wx = P[d] - P[b], wy = P[d + 1] - P[b + 1], wz = P[d + 2] - P[b + 2]
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
  const ac = Math.min(side(P, a, b, c, nx, ny, nz), side(P, a, c, d, nx, ny, nz)), bd = Math.min(side(P, a, b, d, nx, ny, nz), side(P, b, c, d, nx, ny, nz))
  if (ac < 0 !== bd < 0) return bd < 0
  // Se mide con cuidado solo si casi empatan
  const u2 = ux * ux + uy * uy + uz * uz, w2 = wx * wx + wy * wy + wz * wz
  return Math.abs(u2 - w2) > 1e-9 * (u2 + w2) ? u2 < w2 : hypot(ux, uy, uz) <= hypot(wx, wy, wz)
}
/** Doble del área de (p, q, r) en el sentido de la cara. */
function side(P: ArrayLike<number>, p: number, q: number, r: number, nx: number, ny: number, nz: number): number {
  const x1 = P[q] - P[p], y1 = P[q + 1] - P[p + 1], z1 = P[q + 2] - P[p + 2], x2 = P[r] - P[p], y2 = P[r + 1] - P[p + 1], z2 = P[r + 2] - P[p + 2]
  return (y1 * z2 - z1 * y2) * nx + (z1 * x2 - x1 * z2) * ny + (x1 * y2 - y1 * x2) * nz
}

/** Triangula una cara. Triángulos y quads directos; los n-gons, por recorte de orejas en su plano. */
export function triangulateFace(mesh: PolyMesh, f: number, out: number[]): void {
  const v = mesh.face(f)
  const n = v.length
  if (n === 3) {
    out.push(v[0], v[1], v[2])
    return
  }
  if (n === 4) {
    if (cutsAC(mesh.P, v[0] * 3, v[1] * 3, v[2] * 3, v[3] * 3)) out.push(v[0], v[1], v[2], v[0], v[2], v[3])
    else out.push(v[0], v[1], v[3], v[1], v[2], v[3])
    return
  }
  // Recorte de orejas en 2D: se proyecta sobre el plano dominante de la normal
  const nrm = mesh.faceNormal(f)
  const ax = Math.abs(nrm[0]), ay = Math.abs(nrm[1]), az = Math.abs(nrm[2])
  let iu = 0, iv = 1
  let sign = nrm[2] >= 0 ? 1 : -1
  if (ax >= ay && ax >= az) {
    iu = 1
    iv = 2
    sign = nrm[0] >= 0 ? 1 : -1
  } else if (ay >= ax && ay >= az) {
    iu = 2
    iv = 0
    sign = nrm[1] >= 0 ? 1 : -1
  }
  const pts = Array.from(v, (i) => [mesh.P[i * 3 + iu], mesh.P[i * 3 + iv]])
  const idx = Array.from(v, (_, i) => i)
  const cross = (a: number[], b: number[], c: number[]) =>
    ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sign
  // Lo que el último decimal puede cambiar en una de estas cuentas: un punto en mitad de un lado recto (la barra de una H contra su pata) cae en el borde de la
  // oreja, y según cómo esté girada la cara parecía estar dentro o fuera
  let guard = 0, wide = 0
  for (const [x, y] of pts) wide = Math.max(wide, Math.abs(x - pts[0][0]), Math.abs(y - pts[0][1]))
  const edge = 1e-12 * wide * wide, flat = Math.max(1e-14, edge)
  while (idx.length > 3 && guard++ < 10000) {
    let cut = false
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length], i1 = idx[i], i2 = idx[(i + 1) % idx.length]
      const a = pts[i0], b = pts[i1], c = pts[i2]
      if (cross(a, b, c) <= flat) continue // vértice cóncavo o alineado
      let inside = false
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue
        const p = pts[j]
        if (cross(a, b, p) >= -edge && cross(b, c, p) >= -edge && cross(c, a, p) >= -edge) {
          inside = true
          break
        }
      }
      if (inside) continue
      out.push(v[i0], v[i1], v[i2])
      idx.splice(i, 1)
      cut = true
      break
    }
    if (cut) continue
    // Ninguna oreja limpia: vale la primera que solo tenga puntos en el borde
    const clear = idx.findIndex((i1, i) => {
      const i0 = idx[(i + idx.length - 1) % idx.length], i2 = idx[(i + 1) % idx.length], a = pts[i0], b = pts[i1], c = pts[i2]
      return cross(a, b, c) > flat && !idx.some((j) => j !== i0 && j !== i1 && j !== i2 && cross(a, b, pts[j]) > edge && cross(b, c, pts[j]) > edge && cross(c, a, pts[j]) > edge)
    })
    if (clear >= 0) {
      out.push(v[idx[(clear + idx.length - 1) % idx.length]], v[idx[clear]], v[idx[(clear + 1) % idx.length]])
      idx.splice(clear, 1)
      continue
    }
    // El polígono se toca o se cruza un poco: se corta la esquina convexa más abierta y se
    // sigue, para que el daño quede en un triángulo y no en toda la cara
    let bestI = -1, bestC = 1e-14
    for (let i = 0; i < idx.length; i++) {
      const c = cross(pts[idx[(i + idx.length - 1) % idx.length]], pts[idx[i]], pts[idx[(i + 1) % idx.length]])
      if (c > bestC) {
        bestC = c
        bestI = i
      }
    }
    if (bestI < 0) break // sin esquinas convexas: se cierra en abanico
    out.push(v[idx[(bestI + idx.length - 1) % idx.length]], v[idx[bestI]], v[idx[(bestI + 1) % idx.length]])
    idx.splice(bestI, 1)
  }
  for (let i = 1; i + 1 < idx.length; i++) out.push(v[idx[0]], v[idx[i]], v[idx[i + 1]])
}

/**
 * Holgura, en grados, al comparar el ángulo de una arista con un límite. Un cilindro de 12 lados tiene aristas de 30°
 * justos, y sin ella el redondeo decidía una a una: unas marcadas y otras lisas, unas biseladas y otras no.
 */
export const ANGLE_SLACK = 1e-3

/**
 * Dos caras que se doblan una sobre otra (el filo de una capa fina, la punta de una aguja) no son una curva, por mucho que se pida todo suave: su media
 * mira hacia el canto y no hacia donde mira ninguna de las dos, y pegado a otra cosa el borde sale negro. Hasta 100° entre lo que miran cuentan
 * enteras (el canto de una tela, las esquinas de un cubo); de ahí a 130°, cada vez menos, para que no haya un salto entre un filo y el de al lado.
 */
const FOLD = { from: Math.cos((100 + ANGLE_SLACK) * (Math.PI / 180)), to: Math.cos(130 * (Math.PI / 180)) }
/** El coseno del mayor ángulo entre dos caras que se suavizan enteras. */
export const smoothLimit = (smoothAngle: number): number => Math.max(FOLD.from, Math.cos(Math.min(smoothAngle + ANGLE_SLACK, 180) * (Math.PI / 180)))
/** Cuánto cuenta una cara en la esquina de otra, según el coseno del ángulo que forman y lo que se suaviza. */
export function smoothShare(cos: number, smoothAngle: number, limit: number): number {
  if (cos >= limit) return 1
  if (limit > FOLD.from || cos <= FOLD.to || cos < Math.cos(Math.min(smoothAngle + ANGLE_SLACK, 180) * (Math.PI / 180))) return 0
  const k = (cos - FOLD.to) / (FOLD.from - FOLD.to)
  return k * k * (3 - 2 * k)
}

/**
 * Una cara plana y grande con un canto matado: la tira del canto, por estrecha que sea, tuerce la luz de los bordes de la cara, y en algo pulido se ven abanicos.
 * Donde lo plano (las caras que miran a lo mismo que la mayor) es más del doble que todo lo demás de alrededor, cuenta de más, y cuanto más domina, más: en un canto
 * de verdad acaba mandando del todo. Devuelve lo que hay que sumarle. `flat`: su superficie; `rest`: la de las demás.
 */
export const flatPull = (flat: number, rest: number): number => (flat > 2 * rest && rest > 0 ? flat * (flat / rest - 2) ** 2 : 0)
/** Dos caras que miran a lo mismo. */
export const LEVEL = 1 - 1e-6

/**
 * Hacia dónde mira cada esquina de cada cara (tres números por esquina, en el orden de FV): la media, según su área, de las caras que rodean su
 * vértice y forman con la suya un ángulo de hasta `smoothAngle` grados, sin contar las que se doblan sobre ella (FOLD); o lo que lleve apuntado.
 */
export function cornerNormals(mesh: PolyMesh, smoothAngle: number): Float32Array {
  const { FO, FV, soft } = mesh, out = new Float32Array(FV.length * 3), FN = mesh.faceNormals(), cosLimit = smoothLimit(smoothAngle), [vfOff, vfList] = mesh.vertexFaces(), areas = mesh.faceAreas()
  for (let f = 0; f < mesh.nf; f++) {
    const fx = FN[f * 3], fy = FN[f * 3 + 1], fz = FN[f * 3 + 2]
    for (let k = FO[f]; k < FO[f + 1]; k++) {
      let nx = 0, ny = 0, nz = 0
      // Con un límite más bajo que lo que se curva, se quieren ver las facetas
      const own = soft !== undefined && soft[k * 3] * fx + soft[k * 3 + 1] * fy + soft[k * 3 + 2] * fz >= Math.max(cosLimit, 1e-6)
      if (own) {
        nx = soft![k * 3]
        ny = soft![k * 3 + 1]
        nz = soft![k * 3 + 2]
      } else {
        const vi = FV[k]
        let sum = 0, big = 0, at = f
        for (let j = vfOff[vi]; j < vfOff[vi + 1]; j++) {
          const g = vfList[j]
          const gx = FN[g * 3], gy = FN[g * 3 + 1], gz = FN[g * 3 + 2]
          const share = g === f ? 1 : smoothShare(fx * gx + fy * gy + fz * gz, smoothAngle, cosLimit)
          if (share > 0) {
            const w = areas[g] * share
            sum += w
            if (w > big) (big = w), (at = g)
            nx += gx * w
            ny += gy * w
            nz += gz * w
          }
        }
        if (big > 0.3 * sum && big < sum) {
          const bx = FN[at * 3], by = FN[at * 3 + 1], bz = FN[at * 3 + 2]
          let flat = 0
          for (let j = vfOff[vi]; j < vfOff[vi + 1]; j++) { const g = vfList[j], h = g * 3; if (FN[h] * bx + FN[h + 1] * by + FN[h + 2] * bz > LEVEL) flat += areas[g] * (g === f ? 1 : smoothShare(fx * FN[h] + fy * FN[h + 1] + fz * FN[h + 2], smoothAngle, cosLimit)) }
          const p = flatPull(flat, sum - flat)
          nx += bx * p
          ny += by * p
          nz += bz * p
        }
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
        if (l > 1e-12) {
          nx /= l
          ny /= l
          nz /= l
        } else {
          nx = fx
          ny = fy
          nz = fz
        }
      }
      out[k * 3] = nx
      out[k * 3 + 1] = ny
      out[k * 3 + 2] = nz
    }
  }
  return out
}

/**
 * Las esquinas distintas de una malla, vértice a vértice: `vertex`, cuál es cada una; `D`, hacia dónde mira (lo mismo que cornerNormals o, sin suavizar, lo
 * que diga su cara), y `own`, cuál le toca a cada esquina de cada cara (en el orden de FV). Dos que en `apart` son distintas no se juntan.
 */
function cornersOf(mesh: PolyMesh, smoothAngle: number, apart?: Uint32Array): { own: Uint32Array; vertex: Uint32Array; D: Float32Array; nu: number } {
  const { FO, FV, nf, nv, soft } = mesh, nc = FV.length, FN = mesh.faceNormals(), W = mesh.faceAreas(), smooth = smoothAngle > 0.5, limit = smoothLimit(smoothAngle)
  // De cada vértice, sus esquinas (`at`) y de qué cara es cada una (`of`)
  const off = new Uint32Array(nv + 1), at = new Uint32Array(nc), of = new Uint32Array(nc)
  for (let k = 0; k < nc; k++) off[FV[k] + 1]++
  for (let v = 0; v < nv; v++) off[v + 1] += off[v]
  const fill = off.slice(0, nv)
  for (let f = 0; f < nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) {
    const i = fill[FV[k]]++
    at[i] = k
    of[i] = f
  }
  const own = new Uint32Array(nc), vertex = new Uint32Array(nc), D = new Float32Array(nc * 3), bits = new Uint32Array(D.buffer), from = apart && new Uint32Array(nc)
  let nu = 0
  for (let v = 0; v < nv; v++) {
    const a = off[v], b = off[v + 1]
    if (a === b) continue
    // Casi siempre las caras de alrededor forman ángulos pequeños entre todas: una sola dirección para todas sus esquinas
    let even = smooth
    if (apart !== undefined) for (let i = a + 1; even && i < b; i++) even = apart[at[i]] === apart[at[a]]
    if (soft !== undefined) for (let i = a; even && i < b; i++) even = soft[at[i] * 3] === 0 && soft[at[i] * 3 + 1] === 0 && soft[at[i] * 3 + 2] === 0
    for (let i = a; even && i < b; i++) {
      const g = of[i] * 3, x = FN[g], y = FN[g + 1], z = FN[g + 2]
      for (let j = i + 1; j < b; j++) {
        const h = of[j] * 3
        if (!(x * FN[h] + y * FN[h + 1] + z * FN[h + 2] >= limit)) {
          even = false
          break
        }
      }
    }
    if (even) {
      let x = 0, y = 0, z = 0, sum = 0, big = 0, most = a
      for (let i = a; i < b; i++) {
        const g = of[i] * 3, w = W[of[i]]
        x += FN[g] * w
        y += FN[g + 1] * w
        z += FN[g + 2] * w
        sum += w
        if (w > big) {
          big = w
          most = i
        }
      }
      if (big > 0.3 * sum && big < sum) {
        const o = of[most] * 3, bx = FN[o], by = FN[o + 1], bz = FN[o + 2]
        let flat = 0
        for (let i = a; i < b; i++) { const g = of[i] * 3; if (FN[g] * bx + FN[g + 1] * by + FN[g + 2] * bz > LEVEL) flat += W[of[i]] }
        const p = flatPull(flat, sum - flat)
        x += bx * p
        y += by * p
        z += bz * p
      }
      const l = Math.sqrt(x * x + y * y + z * z)
      if (l > 1e-12) {
        vertex[nu] = v
        D[nu * 3] = x / l
        D[nu * 3 + 1] = y / l
        D[nu * 3 + 2] = z / l
        for (let i = a; i < b; i++) own[at[i]] = nu
        nu++
        continue
      }
    }
    const first = nu
    for (let i = a; i < b; i++) {
      const k = at[i], g = of[i] * 3, fx = FN[g], fy = FN[g + 1], fz = FN[g + 2]
      let x = fx, y = fy, z = fz
      // Con un límite más bajo que lo que se curva, se quieren ver las facetas
      if (smooth && soft !== undefined && soft[k * 3] * fx + soft[k * 3 + 1] * fy + soft[k * 3 + 2] * fz >= Math.max(limit, 1e-6)) {
        x = soft[k * 3]
        y = soft[k * 3 + 1]
        z = soft[k * 3 + 2]
      } else if (smooth) {
        x = y = z = 0
        let sum = 0, big = 0, most = i
        for (let j = a; j < b; j++) {
          const h = of[j] * 3, gx = FN[h], gy = FN[h + 1], gz = FN[h + 2]
          const share = j === i ? 1 : smoothShare(fx * gx + fy * gy + fz * gz, smoothAngle, limit)
          if (share > 0) {
            const w = W[of[j]] * share
            x += gx * w
            y += gy * w
            z += gz * w
            sum += w
            if (w > big) {
              big = w
              most = j
            }
          }
        }
        if (big > 0.3 * sum && big < sum) {
          const q = of[most] * 3, bx = FN[q], by = FN[q + 1], bz = FN[q + 2]
          let flat = 0
          for (let j = a; j < b; j++) { const h = of[j] * 3; if (FN[h] * bx + FN[h + 1] * by + FN[h + 2] * bz > LEVEL) flat += W[of[j]] * (j === i ? 1 : smoothShare(fx * FN[h] + fy * FN[h + 1] + fz * FN[h + 2], smoothAngle, limit)) }
          const p = flatPull(flat, sum - flat)
          x += bx * p
          y += by * p
          z += bz * p
        }
        const l = Math.sqrt(x * x + y * y + z * z)
        if (l > 1e-12) {
          x /= l
          y /= l
          z /= l
        } else {
          x = fx
          y = fy
          z = fz
        }
      }
      // ¿Mira como otra de este vértice?
      const o = nu * 3
      D[o] = x
      D[o + 1] = y
      D[o + 2] = z
      let u = first
      while (u < nu && (bits[u * 3] !== bits[o] || bits[u * 3 + 1] !== bits[o + 1] || bits[u * 3 + 2] !== bits[o + 2] || (apart !== undefined && from![u] !== apart[k]))) u++
      if (u === nu) {
        if (apart !== undefined) from![u] = apart[k]
        vertex[nu++] = v
      }
      own[k] = u
    }
  }
  return { own, vertex, D, nu }
}

type Corners = ReturnType<typeof cornersOf>
/** Las de las últimas mallas: quien marca dibujos en una se las pide a la de antes y a la de después, y luego se triangulan. */
let lately: { mesh: PolyMesh; angle: number; got: Corners }[] = []
onRest(() => void (lately = []))
/** Las esquinas distintas de una malla. No se cambian. */
export function cornersIn(mesh: PolyMesh, smoothAngle: number): Corners {
  const known = lately.find((x) => x.mesh === mesh && x.angle === smoothAngle)
  if (known) return known.got
  const got = cornersOf(mesh, smoothAngle)
  lately = [{ mesh, angle: smoothAngle, got }, ...lately.slice(0, 2)]
  return got
}

/** Dónde está en FV un vértice de una cara. */
function spotOf({ FO, FV }: PolyMesh, v: number, f: number): number {
  let k = FO[f]
  while (FV[k] !== v && k < FO[f + 1]) k++
  return k
}
/** De cada esquina de cada cara, cuál era en `like`. Lo que allí eran dos aquí también lo son, aunque ahora miren igual: así lo de aquellas (sus pesos, sus UV) vale para estas. */
function cornersLike(mesh: PolyMesh, { corner, vert, triFace }: TriBuffers): Uint32Array {
  const out = new Uint32Array(mesh.FV.length)
  for (let c = 0; c < corner.length; c++) out[spotOf(mesh, vert[corner[c]], triFace[(c / 3) | 0])] = corner[c]
  return out
}
/** Las normales de una malla que es la de `like` con sus vértices en otro sitio, una por cada esquina de `like`. */
export function normalsLike(mesh: PolyMesh, smoothAngle: number, like: TriBuffers): Float32Array {
  const was = cornersLike(mesh, like), { own, D } = cornersOf(mesh, smoothAngle, was), out = new Float32Array(like.vert.length * 3)
  // Dos caras que allí compartían esquina y aquí se doblan una sobre otra miran a sitios distintos, y para las dos no hay más que una: la de en medio
  const first = new Int32Array(like.vert.length).fill(-1), split = new Set<number>(), told = new Set<number>()
  for (let k = 0; k < own.length; k++) {
    const u = was[k], n = own[k] * 3, id = u * D.length + own[k]
    if (first[u] === own[k] || told.has(id)) continue
    if (first[u] >= 0) split.add(u), told.add(id)
    else first[u] = own[k]
    for (let c = 0; c < 3; c++) out[u * 3 + c] += D[n + c]
  }
  for (const u of split) {
    const x = out[u * 3], y = out[u * 3 + 1], z = out[u * 3 + 2], l = Math.sqrt(x * x + y * y + z * z), a = first[u] * 3
    for (let c = 0; c < 3; c++) out[u * 3 + c] = l > 1e-6 ? out[u * 3 + c] / l : D[a + c]
  }
  return out
}

/**
 * Convierte la malla en triángulos listos para dibujar, con normales de vértice.
 * `smoothAngle` (grados): las aristas con un ángulo mayor entre caras quedan marcadas (facetadas).
 * 0 = todo facetado; 180 = todo suave. `like`: los triángulos de la misma malla con sus vértices en otro sitio, para cortar
 * cada cara igual.
 */
export function toTriangles(mesh: PolyMesh, smoothAngle = 30, like?: TriBuffers): TriBuffers {
  const { P, FO, FV, FM, nf } = mesh, nc = FV.length, { own, vertex, D, nu } = like ? cornersOf(mesh, smoothAngle, cornersLike(mesh, like)) : cornersIn(mesh, smoothAngle)
  const vert = list(Uint32Array, nu), Q = list(Float32Array, nu * 3), N = list(Float32Array, nu * 3)
  vert.set(vertex.subarray(0, nu))
  N.set(D.subarray(0, nu * 3))
  for (let u = 0; u < nu; u++) {
    const v = vertex[u] * 3, o = u * 3
    Q[o] = P[v]
    Q[o + 1] = P[v + 1]
    Q[o + 2] = P[v + 2]
  }
  // Los triángulos: de cada cara, sus lados menos dos
  const nt = like ? like.triFace.length : nc - 2 * nf, corner = list(Uint32Array, nt * 3), triFace = like?.triFace ?? list(Uint32Array, nt), triMaterial = list(Uint16Array, nt)
  const which = (v: number, f: number): number => own[spotOf(mesh, v, f)]
  if (like) for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) corner[t * 3 + c] = which(like.vert[like.corner[t * 3 + c]], triFace[t])
  else for (let f = 0, t = 0; f < nf; f++) {
    const k = FO[f], n = FO[f + 1] - k, a = own[k], b = own[k + 1], c = own[k + 2]
    let o = t * 3
    if (n === 3) (corner[o] = a), (corner[o + 1] = b), (corner[o + 2] = c)
    else if (n === 4) {
      const d = own[k + 3], ac = cutsAC(P, FV[k] * 3, FV[k + 1] * 3, FV[k + 2] * 3, FV[k + 3] * 3)
      corner[o] = a
      corner[o + 1] = b
      corner[o + 2] = ac ? c : d
      corner[o + 3] = ac ? a : b
      corner[o + 4] = c
      corner[o + 5] = d
    } else {
      const cut: number[] = []
      triangulateFace(mesh, f, cut)
      for (const v of cut) corner[o++] = which(v, f)
    }
    for (let i = 2; i < n; i++) triFace[t++] = f
  }
  for (let t = 0; t < nt; t++) triMaterial[t] = FM[triFace[t]]
  return new TriBuffers(corner, vert, Q, N, triFace, triMaterial)
}

const cuts = brief<PolyMesh, Int32Array>()
/** Los triángulos de una malla, como índices de sus vértices, cara a cara (tres menos dos por cada una). Son de la malla: no se cambian. */
export function cutUp(mesh: PolyMesh): Int32Array {
  const known = cuts.get(mesh)
  if (known) return known
  const { P, FO, FV, nf } = mesh, out = new Int32Array(Math.max(0, FV.length - 2 * nf) * 3)
  let n = 0
  for (let f = 0; f < nf; f++) {
    const k = FO[f], sides = FO[f + 1] - k, a = FV[k], b = FV[k + 1], c = FV[k + 2]
    if (sides === 3) {
      out[n] = a
      out[n + 1] = b
      out[n + 2] = c
    } else if (sides === 4) {
      const d = FV[k + 3], ac = cutsAC(P, a * 3, b * 3, c * 3, d * 3)
      out[n] = a
      out[n + 1] = b
      out[n + 2] = ac ? c : d
      out[n + 3] = ac ? a : b
      out[n + 4] = c
      out[n + 5] = d
    } else {
      const some: number[] = []
      triangulateFace(mesh, f, some)
      out.set(some, n)
    }
    n += (sides - 2) * 3
  }
  cuts.set(mesh, out)
  return out
}

const triCache = derived<PolyMesh, Map<number, TriBuffers>>()
/**
 * Lo mismo que toTriangles, pero memorizado por malla y ángulo (las mallas no cambian nunca). Lo usan `look`, las
 * texturas y el render: triangular una malla grande cuesta décimas de segundo y antes se repetía en cada vista.
 */
export function trianglesOf(mesh: PolyMesh, smoothAngle = 30): TriBuffers {
  let byAngle = triCache.get(mesh)
  if (!byAngle) triCache.set(mesh, (byAngle = new Map()))
  let t = byAngle.get(smoothAngle)
  if (t) offer(mesh, `tri ${smoothAngle}`, t)
  else byAngle.set(smoothAngle, (t = common(mesh, `tri ${smoothAngle}`, () => toTriangles(mesh, smoothAngle))))
  return t
}
/** ¿Están ya hechos los de esta malla, aquí o en otro hilo? */
export const hasTriangles = (mesh: PolyMesh, smoothAngle: number): boolean => !!triCache.get(mesh)?.has(smoothAngle) || !!madeOf(mesh, `tri ${smoothAngle}`)
/** Los de esta malla, hechos en otro hilo. */
export function adoptTriangles(mesh: PolyMesh, smoothAngle: number, tri: TriBuffers): void {
  if (!triCache.has(mesh)) triCache.set(mesh, new Map())
  triCache.get(mesh)!.set(smoothAngle, tri)
  offer(mesh, `tri ${smoothAngle}`, tri)
}

/** Une varias mallas en una, cada una con su matriz. */
/** Junta mallas en una. `slots` dice a qué ranura de material pasa cada ranura de esa pieza. */
export function mergeMeshes(parts: { mesh: PolyMesh; matrix?: Mat4; regionPrefix?: string; slots?: readonly number[] }[]): PolyMesh {
  const b = new MeshBuilder()
  for (const part of parts) {
    let m = part.matrix ? part.mesh.transformed(part.matrix) : part.mesh
    if (part.slots?.some((s, i) => s !== i)) m = new PolyMesh(m.P, m.FO, m.FV, m.FR, m.FM.map((s) => part.slots![s] ?? s), m.regions, m.soft)
    b.append(m, { regionPrefix: part.regionPrefix })
  }
  return b.build()
}

export { m4 }

/**
 * ¿Está esta cara cruzada o doblada sobre sí misma? Se nota en que alguno de sus triángulos queda del revés, o en que lo
 * que tapan unos lo quitan otros (dos vértices cambiados de orden: una pajarita).
 */
export function foldedFace(m: PolyMesh, f: number, area = m.faceArea(f)): boolean {
  if (m.faceSize(f) === 4) {
    // Lo mismo con sus dos triángulos, sin listas por el camino: son casi todas
    const { P, FV } = m, k = m.FO[f], i = FV[k] * 3, j = FV[k + 1] * 3, l = FV[k + 2] * 3, o = FV[k + 3] * 3, ac = cutsAC(P, i, j, l, o), n = m.faceNormals(), nx = n[f * 3], ny = n[f * 3 + 1], nz = n[f * 3 + 2]
    let total = 0, least = 0
    for (let s = 0; s < 2; s++) {
      const a = s && !ac ? j : i, b = s ? l : j, c = !s && ac ? l : o, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
      total += hypot(x, y, z) / 2
      least = Math.min(least, (x * nx + y * ny + z * nz) / 2)
    }
    return total > 1e-12 && (area < 1e-3 * total || least < -1e-3 * area)
  }
  const n = m.faceNormal(f), t: number[] = []
  triangulateFace(m, f, t)
  let total = 0, least = 0
  for (let i = 0; i < t.length; i += 3) {
    const a = m.vert(t[i]), c = v3.cross(v3.sub(m.vert(t[i + 1]), a), v3.sub(m.vert(t[i + 2]), a))
    total += v3.len(c) / 2
    least = Math.min(least, v3.dot(c, n) / 2)
  }
  return total > 1e-12 && (area < 1e-3 * total || least < -1e-3 * area)
}
