// Booleanas entre sólidos: unión, diferencia e intersección.
//
// El cálculo exacto lo hace Manifold (la única dependencia del motor): garantiza que el resultado es un sólido
// cerrado. Aquí se le pasan los sólidos triangulados y, a la vuelta, se rehacen los polígonos: cada triángulo
// recuerda de qué cara salió, así que conserva su región y su material y se vuelve a fundir con sus hermanos.

import { type Mat4, type Vec3, m4, v3, hypot2 } from "../math/vec.ts"
import { PolyMesh, triangulateFace } from "./mesh.ts"
import { mergeFaces, dissolveCollinear, dropSlivers } from "./cleanup.ts"
import { fillHoles, thin } from "./edit.ts"
import { part as someOf, shells, solids } from "./pieces.ts"
import { softened } from "./soft.ts"
import { derived } from "../core/attic.ts"
import { KultureError } from "../core/errors.ts"

let wasm: any = null
let loadError = "falta importar mesh/manifold.ts"
/** Se la da mesh/manifold.ts, que es quien la espera: así ningún otro módulo tiene que esperar a nada, y se pueden cargar al usarlos (core/lazy.ts). */
export function useManifold(lib: unknown, why = ""): void {
  wasm = lib
  loadError = why
}

export type BoolMode = "union" | "difference" | "intersect"
/**
 * Qué es una pieza con bordes abiertos. `sheet`: una lámina sin grosor, que se recorta y nada más; `solid`: un sólido al que le falta la tapa, que se le
 * pone para operar y se le quita después.
 */
export type OpenAs = "sheet" | "solid"

export type BoolPart = {
  name: string
  mesh: PolyMesh
  matrix?: Mat4
  /** Nombre de región para cada cara de esta pieza en el resultado. */
  region?: (name: string) => string
  /** Ranura de material de cada cara en el resultado. */
  material?: (slot: number) => number
  /** Hasta cuántos grados se ven redondas sus aristas: así se sigue viendo lo que quede de ella. */
  smooth?: number
}

export type BoolResult = {
  mesh: PolyMesh
  /** Cuántos triángulos han quedado de cada pieza. */
  facesFrom: number[]
  volume: number
  /** Lo que ocupaba cada pieza, sin contar dos veces lo que se pisa. */
  volumes: number[]
  /** Las que tenían bordes abiertos: cuántos, y qué se ha hecho con ellas. */
  open: { part: number; edges: number; as: OpenAs }[]
  /** Las que venían del revés, con las caras hacia dentro: se les ha dado la vuelta. */
  turned: number[]
}

/**
 * Una malla hecha de piezas que se pisan (unidas con object.join, copias de un array) no es un sólido: donde coinciden
 * contaría dos veces. Devuelve sus caras repartidas en sólidos sueltos, cada uno con sus huecos, o null si no se pisa nada.
 */
function overlapping(m: PolyMesh): number[][] | null {
  const s = shells(m)
  if (!s) return null
  const { box, volume } = s, solid = Array.from(volume.keys()).filter((i) => volume[i] > 0)
  if (solid.length < 2) return null
  // Barrido por X para no comparar todas con todas
  const sorted = Int32Array.from(solid).sort((a, b) => box[a * 6] - box[b * 6]), meet = (a: number, b: number): boolean => [0, 1, 2].every((k) => box[a * 6 + k] <= box[b * 6 + 3 + k] && box[b * 6 + k] <= box[a * 6 + 3 + k])
  for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length && box[sorted[j] * 6] <= box[sorted[i] * 6 + 3]; j++) if (meet(sorted[i], sorted[j])) return solids(m, s)
  return null
}

/** Una malla lista para operar, sin mirar dónde está: triangulada, con la cara de la que sale cada triángulo y repartida en sólidos si se pisa. */
type Ready = { readonly tris: Uint32Array; readonly faceID: Uint32Array; readonly pieces: number[][] | null }
const known = derived<PolyMesh, Ready>()
function ready(m: PolyMesh): Ready {
  let r = known.get(m)
  if (!r) known.set(m, (r = { ...triangled(m), pieces: overlapping(m) }))
  return r
}
/** Los triángulos de una malla, o los de algunas de sus caras, y de cuál sale cada uno. */
function triangled(m: PolyMesh, faces?: readonly number[]): { tris: Uint32Array; faceID: Uint32Array } {
  const { FO, FV } = m, many = faces ? faces.length : m.nf
  let n = 0
  for (let i = 0; i < many; i++) n += m.faceSize(faces ? faces[i] : i) - 2
  const tris = new Uint32Array(n * 3), faceID = new Uint32Array(n), some: number[] = []
  let t = 0
  for (let i = 0; i < many; i++) {
    const f = faces ? faces[i] : i, a = FO[f]
    if (FO[f + 1] - a === 3) {
      faceID[t / 3] = f
      tris[t++] = FV[a]
      tris[t++] = FV[a + 1]
      tris[t++] = FV[a + 2]
      continue
    }
    some.length = 0
    triangulateFace(m, f, some)
    for (let k = 0; k < some.length; k += 3) {
      faceID[t / 3] = f
      tris[t++] = some[k]
      tris[t++] = some[k + 1]
      tris[t++] = some[k + 2]
    }
  }
  return t === tris.length ? { tris, faceID } : { tris: tris.slice(0, t), faceID: faceID.slice(0, t / 3) }
}

const notSolid = (name: string, what: string, hint: string): KultureError => new KultureError("not_solid", `"${name}" ${what}`, { hint })

function toManifold(name: string, mesh: PolyMesh, matrix: Mat4 | undefined, id: number): any {
  const { open, crowded } = mesh.edges().tally
  if (!mesh.nf || open || crowded)
    throw notSolid(name, `no es un sólido cerrado${open ? `: tiene ${open} aristas abiertas` : crowded ? `: tiene ${crowded} aristas compartidas por más de dos caras` : " (no tiene caras)"}. Las booleanas necesitan sólidos.`, open ? "Tapa los agujeros con mesh.fill, dale grosor con mesh.solidify o, si la mitad que falta la pone un modificador mirror, aplícalo antes con modifier.apply." : "Arréglala con mesh.repair.")
  const r = ready(mesh)
  if (!r.pieces) return solidOf(name, mesh.P, matrix, r, id)
  const made: any[] = []
  try {
    for (const faces of r.pieces) made.push(solidOf(name, mesh.P, matrix, triangled(mesh, faces), id))
    return wasm.Manifold.union(made)
  } finally {
    for (const s of made) s.delete()
  }
}

/** El sólido de Manifold hecho con unos triángulos, en su sitio. Cada uno recuerda de qué cara sale. */
function solidOf(name: string, P: Float64Array, matrix: Mat4 | undefined, { tris, faceID }: { tris: Uint32Array; faceID: Uint32Array }, id: number): any {
  // Solo los vértices que usa, en el orden en que salen
  const at = new Int32Array(P.length / 3).fill(-1), own = new Float64Array(P.length), V = new Uint32Array(tris.length), m = matrix, turned = !!m && m4.det3(m) < 0
  let n = 0
  for (let i = 0; i < tris.length; i++) {
    const v = tris[i]
    if (at[v] < 0) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]
      own[n * 3] = m ? m[0] * x + m[4] * y + m[8] * z + m[12] : x
      own[n * 3 + 1] = m ? m[1] * x + m[5] * y + m[9] * z + m[13] : y
      own[n * 3 + 2] = m ? m[2] * x + m[6] * y + m[10] * z + m[14] : z
      at[v] = n++
    }
    // Reflejado, cada triángulo se recorre al revés
    V[turned ? i - (i % 3) + 2 - (i % 3) : i] = at[v]
  }
  const mesh = new wasm.Mesh64({
    numProp: 3,
    vertProperties: own.subarray(0, n * 3),
    triVerts: V,
    faceID,
    runIndex: Uint32Array.of(0, tris.length),
    runOriginalID: Uint32Array.of(id),
  })
  try {
    return new wasm.Manifold(mesh)
  } catch (e) {
    throw notSolid(name, `no sirve como sólido para una booleana (${(e as { code?: string }).code ?? (e as Error).message}).`, "Suele pasar con caras que se cruzan o mal orientadas: prueba mesh.repair.")
  }
}

/** Lo que se aparta la otra cara de una lámina mientras se recorta, en partes de su tamaño: muchísimo más que el redondeo de las cuentas y nada que se vea. */
const THIN = 1e-7

/**
 * Una pieza con bordes abiertos, cerrada para poder operar: una lámina, con otra cara pegada detrás; lo demás, con sus huecos tapados. Las caras de más van
 * detrás de las suyas. Con lo que ya cierra, la misma.
 */
function closed(name: string, m: PolyMesh, as: OpenAs, open: number): PolyMesh {
  if (!open) return m
  const b = m.bbox(), out = as === "sheet" ? thin(m, THIN * (v3.dist(b.min, b.max) || 1)) : fillHoles(m, "cap").mesh
  if (out.edges().tally.open) throw notSolid(name, `tiene ${open} aristas abiertas que no forman contornos completos.`, "Arréglala con mesh.repair, o mira dónde están con ask { what: 'health' }.")
  return out
}

/** parts[0] es el objeto base; el resto, las herramientas. Todo en el espacio del primero. `open`: qué es la base si está abierta (al unir, siempre un sólido). */
export function booleanMeshes(mode: BoolMode, parts: BoolPart[], open: OpenAs = "sheet"): BoolResult {
  if (!wasm)
    throw new KultureError("unavailable", "Las booleanas necesitan la librería manifold-3d y no se pudo cargar.", {
      hint: `Ejecuta \`npm install\` en la carpeta de Kulture. Detalle: ${loadError}`,
    })
  const firstId = wasm.Manifold.reserveIDs(parts.length), torn: BoolResult["open"] = [], turned: number[] = []
  const made: any[] = []
  let result: any = null, sheet = false
  try {
    parts.forEach((p, i) => {
      const edges = p.mesh.edges().tally, gaps = edges.crowded ? 0 : edges.open, as: OpenAs = i || mode === "union" ? "solid" : open
      if (gaps) torn.push({ part: i, edges: gaps, as })
      if (gaps && !i) sheet = as === "sheet"
      const whole = closed(p.name, p.mesh, as, gaps)
      let s = toManifold(p.name, whole, p.matrix, firstId + i)
      if ((as === "solid" || !gaps) && s.volume() < 0) {
        s.delete()
        s = toManifold(p.name, whole.flipped(), p.matrix, firstId + i)
        turned.push(i)
      }
      made.push(s)
      if (gaps && as === "solid" && !(Math.abs(s.volume()) > 1e-9 * s.surfaceArea() ** 1.5)) throw notSolid(p.name, "no es un sólido cerrado: es una lámina, y ni tapándole los bordes encierra nada.", i ? 'Dale grosor con mesh.solidify, o parte la pieza por ella con mesh.boolean { mode: "split" }.' : "Dale grosor con mesh.solidify.")
    })
    if (mode === "union") result = wasm.Manifold.union(made)
    else if (mode === "intersect") result = wasm.Manifold.intersection(made)
    else result = wasm.Manifold.difference(made)
    const { mesh, facesFrom } = polygons(result.getMesh64(), parts, firstId, sheet, torn.some((t) => !t.part))
    return { mesh, facesFrom, volume: !mesh.nf || sheet ? 0 : torn.length ? result.volume() : mesh.volume(), volumes: made.map((s) => s.volume()), open: torn, turned }
  } finally {
    for (const s of made) s.delete()
    if (result) result.delete()
  }
}

/**
 * Parte la base por las herramientas, y devuelve los trozos de mayor a menor. Con sólidos, dos: lo que queda fuera y lo que hay dentro. Con una lámina, los
 * que deje sueltos al atravesarla (si es uno, no la atraviesa).
 */
export function splitMeshes(parts: BoolPart[], open: OpenAs = "sheet"): PolyMesh[] {
  const torn = (p: BoolPart): boolean => p.mesh.edges().tally.open > 0, size = (m: PolyMesh): number => (m.edges().tally.open ? m.area() : m.volume())
  if (!parts.slice(1).some(torn)) return [booleanMeshes("difference", parts, open).mesh, booleanMeshes("intersect", parts.length > 2 ? [parts[0], together(parts.slice(1))] : parts, open).mesh].filter((m) => m.nf)
  // Un corte finísimo por toda su superficie
  const { min, max } = parts[0].mesh.bbox(), gap = THIN * (v3.dist(min, max) || 1)
  const { mesh } = booleanMeshes("difference", parts.map((p, i) => (i ? { ...p, mesh: thin(p.matrix ? p.mesh.transformed(p.matrix) : p.mesh, gap), matrix: undefined } : p)), open), s = shells(mesh)
  if (!s) return mesh.nf ? [mesh] : []
  const sheet = mesh.edges().tally.open > 0, faces: number[][] = sheet ? Array.from({ length: s.count }, () => []) : solids(mesh, s)
  if (sheet) for (let f = 0; f < mesh.nf; f++) faces[s.of[f]].push(f)
  return faces.map((l) => someOf(mesh, l)).sort((a, b) => size(b) - size(a))
}
/** Varias herramientas en una sola malla, cada cara con su región y su material de cuando llegaban sueltas. */
function together(tools: BoolPart[]): BoolPart {
  const r = booleanMeshes("union", tools)
  return { name: tools.map((t) => t.name).join('", "'), mesh: r.mesh, smooth: tools[0].smooth }
}

/** ¿Tiene piezas sueltas que podrían pisarse, por el sitio que ocupan? */
export const mayOverlap = (m: PolyMesh): boolean => overlapping(m) !== null

/** Lo que ocupa de verdad una malla cerrada hecha de piezas que se pisan, sin contar dos veces lo que comparten. null si no se puede saber. */
export function solidVolume(m: PolyMesh): number | null {
  if (!wasm) return null
  let s: any = null
  try {
    s = toManifold("", m, undefined, wasm.Manifold.reserveIDs(1))
    return s.volume()
  } catch {
    return null
  } finally {
    s?.delete()
  }
}

/** Funde las piezas sueltas que se pisan de una malla cerrada. null si no hay ninguna. */
export function fusePieces(m: PolyMesh, smooth?: number): PolyMesh | null {
  const s = shells(m)
  if (!s) return null
  const list = solids(m, s)
  return list.length < 2 ? null : booleanMeshes("union", list.map((faces, i) => ({ name: `pieza ${i + 1}`, mesh: someOf(m, faces), smooth }))).mesh
}

/** Lo que devuelve Manifold, otra vez en polígonos: con sus regiones, sus materiales y su redondeo. De una lámina, solo sus caras; de algo destapado, todo menos las tapas. */
function polygons(out: any, parts: BoolPart[], firstId: number, sheet: boolean, torn: boolean): { mesh: PolyMesh; facesFrom: number[] } {
  const facesFrom = parts.map(() => 0), regions = [""], named = new Map([["", 0]]), V: Uint32Array = out.triVerts, faceID: Uint32Array = out.faceID, np: number = out.numProp, VP: Float64Array = out.vertProperties
  const total = V.length / 3, group = new Int32Array(total), part = new Int32Array(total), source = new Int32Array(total), FR = new Int32Array(total), FM = new Int32Array(total), FV = new Int32Array(V.length), FO = new Int32Array(total + 1)
  // De cada pieza, qué grupo le ha tocado a cada cara, y cómo se llama aquí cada una de sus regiones y de sus materiales
  const own = parts.map((p) => ({ group: new Int32Array(p.mesh.nf).fill(-1), region: new Int32Array(p.mesh.regions.length).fill(-1), slot: new Map<number, number>() }))
  let n = 0, groups = 0
  for (let r = 0; r < out.runOriginalID.length; r++) {
    const pi = out.runOriginalID[r] - firstId, p = parts[pi], mine = own[pi]
    if (!p || (sheet && pi)) {
      // Las paredes que ha dejado la herramienta en una lámina no son nada, pero dicen que la ha tocado
      if (p) facesFrom[pi] += (out.runIndex[r + 1] - out.runIndex[r]) / 3
      continue
    }
    const m = p.mesh
    for (let t = out.runIndex[r] / 3, end = out.runIndex[r + 1] / 3; t < end; t++) {
      const src = faceID.length ? faceID[t] : 0
      // Las caras de más: las tapas de una herramienta cierran el hueco; las de la base se le quitan
      if (src >= m.nf && !pi && torn) continue
      const known = src < m.nf, r0 = known ? m.FR[src] : -1, s0 = known ? m.FM[src] : 0
      facesFrom[pi]++
      if (known && mine.group[src] < 0) mine.group[src] = groups++
      let region = known ? mine.region[r0] : -1, slot = mine.slot.get(s0)
      if (region < 0) {
        const raw = known ? (m.regions[r0] ?? "") : "cap", name = p.region ? p.region(raw) : raw
        region = named.get(name) ?? regions.push(name) - 1
        named.set(name, region)
        if (known) mine.region[r0] = region
      }
      if (slot === undefined) mine.slot.set(s0, (slot = p.material ? p.material(s0) : s0))
      group[n] = known ? mine.group[src] : -1
      part[n] = pi
      source[n] = src
      FR[n] = region
      FM[n] = slot
      for (let k = 0; k < 3; k++) FV[n * 3 + k] = V[t * 3 + k]
      FO[++n] = n * 3
    }
  }
  if (!n) return { mesh: PolyMesh.empty(), facesFrom }
  const P = np === 3 ? VP.slice() : Float64Array.from({ length: (VP.length / np) * 3 }, (_, i) => VP[((i / 3) | 0) * np + (i % 3)])
  const raw = new PolyMesh(P, FO.slice(0, n + 1), FV.slice(0, n * 3), short(FR.subarray(0, n)), short(FM.subarray(0, n)), regions)
  // Manifold puede dejar alguna cara sin anchura donde dos cortes casi coinciden
  const merged = mergeFaces(raw, group), clean = dropSlivers(dissolveCollinear(merged.mesh).mesh), from = (f: number): number => { const g = clean.from ? clean.from[f] : f; return merged.from?.[g] ?? g }
  // Alrededor del corte, lo redondo sigue viéndose redondo
  const placed = parts.map((p) => (p.matrix ? p.mesh.transformed(p.matrix) : p.mesh))
  return { mesh: softened(clean.mesh, (f) => { const t = from(f), p = part[t], s = source[t]; return s < placed[p].nf ? { mesh: placed[p], face: s, smooth: parts[p].smooth } : null }, parts[0].smooth ?? 30), facesFrom }
}
/** En dos bytes, si caben. */
const short = (l: Int32Array): Uint16Array | Int32Array => (l.some((v) => v > 65535) ? l.slice() : Uint16Array.from(l))

export const booleanAvailable = (): boolean => !!wasm

/**
 * Triangula contornos de un plano (los de fuera antihorarios, los agujeros al revés). Devuelve tríos de índices en la
 * lista de todos los puntos seguidos, o null si no está la librería o no puede.
 */
export function triangulateLoops(loops: [number, number][][]): number[] | null {
  if (!wasm) return null
  try {
    return (wasm.triangulate(loops, -1, false) as [number, number, number][]).flat()
  } catch {
    return null
  }
}

/** Lo que queda de unos contornos de un plano (antihorarios) al quitarles otros: los de fuera antihorarios y los agujeros al revés. null si no está la librería. */
export function loopsMinus(from: [number, number][][], take: [number, number][][]): [number, number][][] | null {
  if (!wasm) return null
  const a = wasm.CrossSection.nonZero(from), b = wasm.CrossSection.nonZero(take), r = a.subtract(b)
  try {
    return r.toPolygons() as [number, number][][]
  } finally {
    for (const x of [a, b, r]) x.delete()
  }
}

/**
 * Lo que rellenan unos contornos que se pisan como se quiera, ya sin pisarse: con `NonZero` cuenta el sentido de cada uno; con `EvenOdd`, cada cruce abre o
 * cierra. `within`: solo lo que cae dentro de esos otros. `tidy`: lo que se puede apartar un punto para quitarlo.
 */
export function filledLoops(loops: [number, number][][], rule: "NonZero" | "EvenOdd", within?: readonly [number, number][][] | null, tidy = 0): [number, number][][] {
  if (!wasm) return loops
  // El constructor solo cuenta los que van al contrario de las agujas del reloj
  let one = rule === "EvenOdd" ? wasm.CrossSection.evenOdd(loops) : wasm.CrossSection.nonZero(loops)
  const also = (next: any): void => { one.delete(); one = next }
  if (within) { const other = wasm.CrossSection.nonZero(within); also(one.intersect(other)); other.delete() }
  if (tidy > 0) also(one.simplify(tidy))
  const out = one.toPolygons() as [number, number][][]
  one.delete()
  return out
}

/** Funde contornos que se pisan (las letras de algunas fuentes se dibujan con trazos sueltos: una K, un palo y dos brazos). Si no se pisan, tal cual. */
export function meltLoops(loops: [number, number][][]): [number, number][][] {
  if (!wasm || loops.length < 2) return loops
  const area = (l: [number, number][]): number => l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) / 2, sum = loops.reduce((s, l) => s + area(l), 0)
  try {
    // Muchas fuentes dibujan lo de fuera en el sentido de las agujas del reloj: aquí tiene que ir al contrario
    const one = new wasm.CrossSection(sum < 0 ? loops.map((l) => l.toReversed()) : loops, "NonZero"), left = one.area() as number
    const out = left > 0 && left < Math.abs(sum) * (1 - 1e-6) ? (one.toPolygons() as [number, number][][]) : loops
    one.delete()
    return out
  } catch {
    return loops
  }
}

/**
 * El contorno de una raya con grosor, con sus esquinas y sus cruces ya fundidos: los de fuera antihorarios y los huecos que encierra, al revés.
 * Las esquinas suaves van en inglete y las cerradas se redondean; `round` redondea también las puntas.
 */
export function strokeLoops(line: readonly [number, number][], width: number, o: { closed?: boolean; round?: boolean; steps?: number; /** En vez de redondear las esquinas cerradas, en pico (si no se aleja más de cuatro veces el grosor) o cortadas. */ corner?: "miter" | "bevel" } = {}): [number, number][][] {
  if (!wasm) throw new KultureError("unavailable", `No se puede dibujar una raya con grosor: falta la librería de booleanas (${loadError}).`, { hint: "Ejecuta `npm install` en la carpeta de Kulture." })
  type P = [number, number]
  const n = line.length, h = width / 2, segs = o.closed ? n : n - 1, polys: P[][] = [], disc = (o.steps ?? 8) * 4
  const side = Array.from({ length: segs }, (_, i): P => { const a = line[i], b = line[(i + 1) % n], l = hypot2(b[0] - a[0], b[1] - a[1]) || 1; return [(-(b[1] - a[1]) / l) * h, ((b[0] - a[0]) / l) * h] })
  const round = (i: number): void => { polys.push(Array.from({ length: disc }, (_, k): P => [line[i][0] + h * Math.cos((2 * Math.PI * k) / disc), line[i][1] + h * Math.sin((2 * Math.PI * k) / disc)])) }
  /** Lo que se aparta el borde en un punto: con el tramo de antes a medias, si el quiebro es suave. */
  const edge = Array.from({ length: n }, (_, i): P | null => {
    const a = i ? side[i - 1] : o.closed ? side[segs - 1] : null, b = i < segs ? side[i] : null
    if (!a || !b) { if (o.round) round(i); return null }
    const cos = (a[0] * b[0] + a[1] * b[1]) / (h * h)
    if (cos < 0.6) {
      if (!o.corner) round(i)
      else {
        // El hueco que dejan los dos tramos por fuera, y el pico hasta donde se cruzan sus bordes
        const s = a[0] * b[1] - a[1] * b[0] > 0 ? -1 : 1, [x, y] = line[i], p: P = [x + a[0] * s, y + a[1] * s], q: P = [x + b[0] * s, y + b[1] * s], tip: P[] = o.corner === "miter" && 2 / (1 + cos) <= 16 ? [[x + ((a[0] + b[0]) * s) / (1 + cos), y + ((a[1] + b[1]) * s) / (1 + cos)]] : [], gap: P[] = [[x, y], p, ...tip, q]
        polys.push(s > 0 ? gap.toReversed() : gap)
      }
      return null
    }
    return [(a[0] + b[0]) / (1 + cos), (a[1] + b[1]) / (1 + cos)]
  })
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n, a = line[i], b = line[j], s = edge[i] ?? side[i], e = edge[j] ?? side[i]
    polys.push([[a[0] - s[0], a[1] - s[1]], [b[0] - e[0], b[1] - e[1]], [b[0] + e[0], b[1] + e[1]], [a[0] + s[0], a[1] + s[1]]])
  }
  const whole = wasm.CrossSection.union(polys), tidy = whole.simplify(width * 1e-4), out = tidy.toPolygons() as P[][]
  whole.delete()
  tidy.delete()
  return out
}

/**
 * Sólidos ya montados, uno por malla: las copias solo se colocan. Para una consulta que mira muchas parejas; al acabar hay que
 * cerrarlo, porque su memoria está en el módulo de Manifold y no se libera sola.
 */
export class Solids {
  private made = new Map<PolyMesh, any>()
  /** La pieza en su sitio. Quien la pide la borra. */
  placed(part: BoolPart): any {
    let s = this.made.get(part.mesh)
    if (s === undefined) {
      // Una malla que no sirve como sólido no se vuelve a intentar en cada pareja
      this.made.set(part.mesh, null)
      this.made.set(part.mesh, (s = toManifold(part.name, part.mesh, undefined, wasm.Manifold.reserveIDs(1))))
    }
    if (!s) throw new KultureError("not_solid", `"${part.name}" no sirve como sólido.`)
    return s.transform(part.matrix ?? m4.identity())
  }
  close(): void {
    for (const s of this.made.values()) s?.delete()
    this.made.clear()
  }
}

/**
 * Volumen que comparten dos sólidos cerrados y la caja de esa zona (en el espacio de las matrices de las piezas).
 * Devuelve null si Manifold no está o si alguna pieza no es un sólido válido: quien llama lo trata como
 * «no se sabe» en vez de fallar (lo usan las consultas, que nunca deben romperse por una malla rara).
 */
export function overlapVolume(a: BoolPart, b: BoolPart, solids?: Solids): { volume: number; min: [number, number, number]; max: [number, number, number] } | null {
  if (!wasm) return null
  const own = solids ?? new Solids(), used: any[] = []
  let inter: any = null
  try {
    used.push(own.placed(a), own.placed(b))
    inter = wasm.Manifold.intersection(used[0], used[1])
    const volume = inter.isEmpty() ? 0 : inter.volume()
    const box = inter.boundingBox()
    return { volume, min: [...box.min] as [number, number, number], max: [...box.max] as [number, number, number] }
  } catch {
    return null
  } finally {
    for (const s of used) s.delete()
    if (inter) inter.delete()
    if (!solids) own.close()
  }
}
