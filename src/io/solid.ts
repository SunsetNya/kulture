// Una malla entera camino de un archivo: sus caras con todos sus lados y lo que lleva cada esquina, sin partir en triángulos. De aquí salen el FBX, el OBJ y
// el PLY; el glTF, que solo sabe de triángulos, va por su cuenta (glb.ts).

import { type Mat4, m4 } from "../math/vec.ts"
import { list } from "../core/shared.ts"
import { type PolyMesh, type TriBuffers, cornersIn, smoothLimit } from "../mesh/mesh.ts"

/** Un juego de números por esquina de cara, en el orden de `FV`, con su nombre. */
export type Sheet = { readonly name: string; readonly data: Float32Array }
export type Solid = {
  /** Vértices, en metros y con los ejes del archivo. */
  readonly P: Float64Array
  readonly FO: Int32Array
  readonly FV: Int32Array
  /** De cada cara, cuál de `materials` le toca. */
  readonly slot: Uint16Array
  readonly materials: readonly number[]
  /** Hacia dónde mira la superficie: las direcciones distintas, de qué vértice es cada una, cuál le toca a cada esquina, y si en ningún vértice hay más de una. */
  readonly normals: { readonly D: Float32Array; readonly vertex: Uint32Array; readonly where: Int32Array; readonly one: boolean }
  /** Los juegos de UV, con la v hacia arriba. */
  readonly uv: readonly Sheet[]
  /** Hacia dónde crece la u en cada esquina, y a qué lado queda la v (cuatro números). */
  readonly tangent: Float32Array | null
  /** Los juegos de color, en lineal: cuatro números por esquina. */
  readonly colors: readonly Sheet[]
  /** Por vértice: cuatro huesos y lo que tira cada uno. */
  readonly pull: { readonly idx: ArrayLike<number>; readonly w: Float32Array } | null
  /** Gestos: qué vértices mueve cada uno y cuánto. */
  readonly moves: readonly { readonly name: string; readonly at: ArrayLike<number>; readonly d: Float64Array }[]
}

/** De cada esquina de cara, una esquina de triángulo que sea la suya (-1: ninguna lo es, porque la cara no tiene área). */
function cornersBack(mesh: PolyMesh, tri: TriBuffers): Int32Array {
  const { FO, FV } = mesh, { corner, vert, triFace } = tri, back = new Int32Array(FV.length).fill(-1)
  for (let c = corner.length - 1; c >= 0; c--) {
    const f = triFace[(c / 3) | 0], v = vert[corner[c]], end = FO[f + 1]
    let k = FO[f]
    while (k < end && FV[k] !== v) k++
    if (k < end) back[k] = c
  }
  return back
}

/**
 * Lo mismo que `cornersIn` cuando en toda la malla cada vértice mira a un solo sitio, que es lo de casi siempre en una suave: la media de sus caras. Si alguna se
 * aparta de ella más de la mitad de lo que se suaviza, null.
 */
function evenly(mesh: PolyMesh, smooth: number): { own: Int32Array; vertex: Uint32Array; D: Float32Array; nu: number } | null {
  const { FO, FV, nf, nv } = mesh
  if (!(smooth > 0.5) || mesh.soft || nf < 5000) return null
  const FN = mesh.faceNormals(), W = mesh.faceAreas(), S = new Float64Array(nv * 3), most = new Float32Array(nv), D = new Float32Array(nv * 3), near = Math.sqrt(Math.max(0, (1 + smoothLimit(smooth)) / 2)) + 1e-6
  for (let f = 0; f < nf; f++) {
    const w = W[f], x = FN[f * 3] * w, y = FN[f * 3 + 1] * w, z = FN[f * 3 + 2] * w
    for (let k = FO[f], e = FO[f + 1]; k < e; k++) { const o = FV[k] * 3; S[o] += x; S[o + 1] += y; S[o + 2] += z; if (w > most[FV[k]]) most[FV[k]] = w }
  }
  for (let o = 0; o < S.length; o += 3) {
    const x = S[o], y = S[o + 1], z = S[o + 2], l = Math.sqrt(x * x + y * y + z * z)
    // Una cara plana que domina a las de alrededor pesa de otra manera (flatPull)
    if (!(l > 1e-12) || most[o / 3] > 0.62 * l) return null
    D[o] = x / l
    D[o + 1] = y / l
    D[o + 2] = z / l
  }
  let odd = 0
  for (let f = 0; f < nf; f++) {
    const x = FN[f * 3], y = FN[f * 3 + 1], z = FN[f * 3 + 2]
    for (let k = FO[f], e = FO[f + 1]; k < e; k++) { const o = FV[k] * 3; if (!(x * D[o] + y * D[o + 1] + z * D[o + 2] > near)) odd++ }
    if (odd) return null
  }
  const vertex = new Uint32Array(nv)
  for (let v = 0; v < nv; v++) vertex[v] = v
  return { own: FV, vertex, D, nu: nv }
}

export type SolidOf = {
  mesh: PolyMesh
  smooth: number
  /** Sus triángulos, si hacen falta: con un atlas, o si no miran hacia donde dice la malla. */
  tri?: TriBuffers | undefined
  /** Las normales, de los triángulos. */
  posed?: boolean
  /** De la malla a los ejes del archivo. */
  world: Mat4
  slots: readonly number[]
  /** Las UV y las tangentes de un atlas, por esquina de triángulo y con la v hacia abajo. */
  atlas?: { uv: Float32Array; tangent?: Float32Array } | undefined
  /** Las que lleva puestas la malla, por esquina de cara. */
  uv?: readonly Sheet[]
  /** Los demás juegos de UV. */
  more?: readonly Sheet[]
  colors?: readonly Sheet[]
  pull?: Solid["pull"]
  moves?: readonly { name: string; at: ArrayLike<number>; d: ArrayLike<number> }[]
}
export function solidOf({ mesh, smooth, tri, posed = false, world, slots, atlas, uv = [], more = [], colors = [], pull = null, moves = [] }: SolidOf): Solid {
  let { FO, FV, FM } = mesh, back = tri ? cornersBack(mesh, tri) : new Int32Array(0), corners: Int32Array | null = null
  const { nf } = mesh, mirrored = m4.det3(world) < 0
  // En un atlas, dos triángulos de una misma cara pueden haber acabado en sitios distintos: esas caras van en triángulos
  if (atlas && tri) {
    const torn = new Uint8Array(nf), U = atlas.uv
    let some = 0
    for (let c = 0; c < tri.corner.length; c++) {
      const f = tri.triFace[(c / 3) | 0], v = tri.vert[tri.corner[c]]
      if (torn[f]) continue
      let k = FO[f]
      while (k < FO[f + 1] && FV[k] !== v) k++
      const b = back[k]
      if (b !== c && b >= 0 && (Math.abs(U[b * 2] - U[c * 2]) > 1e-6 || Math.abs(U[b * 2 + 1] - U[c * 2 + 1]) > 1e-6)) (torn[f] = 1), some++
    }
    if (some) {
      const fo = [0], fv: number[] = [], fm: number[] = [], from: number[] = [], own: number[] = []
      for (let f = 0, t = 0; f < nf; f++) {
        const first = t
        while (t < tri.triFace.length && tri.triFace[t] === f) t++
        if (!torn[f]) {
          for (let k = FO[f]; k < FO[f + 1]; k++) (fv.push(FV[k]), from.push(back[k]), own.push(k))
          fo.push(fv.length)
          fm.push(FM[f])
        } else for (let s = first; s < t; s++) {
          for (let c = s * 3; c < s * 3 + 3; c++) {
            const v = tri.vert[tri.corner[c]]
            let k = FO[f]
            while (k < FO[f + 1] && FV[k] !== v) k++
            fv.push(v), from.push(c), own.push(k)
          }
          fo.push(fv.length)
          fm.push(FM[f])
        }
      }
      ;[FO, FV, FM, back, corners] = [Int32Array.from(fo), Int32Array.from(fv), Uint16Array.from(fm), Int32Array.from(from), Int32Array.from(own)]
    }
  }
  const nc = FV.length, faces = FO.length - 1
  // En espejo, cada cara se recorre al revés para que siga mirando hacia fuera
  if (mirrored) {
    const fv = new Int32Array(nc), b = new Int32Array(tri ? nc : 0), own = new Int32Array(nc)
    for (let f = 0; f < faces; f++) for (let k = FO[f], j = FO[f + 1] - 1; k < FO[f + 1]; k++, j--) {
      fv[k] = FV[j]
      if (tri) b[k] = back[j]
      own[k] = corners ? corners[j] : j
    }
    ;[FV, back, corners] = [fv, b, own]
  }
  // Las normales no van con la matriz de los puntos: con una escala desigual se torcerían
  const m = world, q = m4.normalMatrix(world), told = posed && tri ? null : (evenly(mesh, smooth) ?? cornersIn(mesh, smooth)), D0 = told ? told.D : tri!.N, count = told ? told.nu : tri!.vert.length, vertex = (told ? told.vertex.subarray(0, count) : tri!.vert) as Uint32Array, D = list(Float32Array, count * 3), where = told && !corners ? new Int32Array(told.own.buffer, told.own.byteOffset, told.own.length) : list(Int32Array, nc)
  for (let o = 0; o < count * 3; o += 3) {
    const x = D0[o], y = D0[o + 1], z = D0[o + 2], a = q[0] * x + q[4] * y + q[8] * z, b = q[1] * x + q[5] * y + q[9] * z, c = q[2] * x + q[6] * y + q[10] * z, l = Math.sqrt(a * a + b * b + c * c) || 1
    D[o] = a / l
    D[o + 1] = b / l
    D[o + 2] = c / l
  }
  if (told) { if (corners) for (let k = 0; k < nc; k++) where[k] = told.own[corners[k]] }
  else for (let k = 0; k < nc; k++) where[k] = back[k] < 0 ? 0 : tri!.corner[back[k]]
  const seen = new Uint8Array(mesh.nv)
  let one = true
  for (let u = 0; one && u < count; u++) seen[vertex[u]] ? (one = false) : (seen[vertex[u]] = 1)
  const P = list(Float64Array, mesh.P.length), from = mesh.P
  for (let i = 0; i < P.length; i += 3) {
    const x = from[i], y = from[i + 1], z = from[i + 2]
    P[i] = m[0] * x + m[4] * y + m[8] * z + m[12]
    P[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
    P[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
  }
  const per = (s: Sheet, width: number): Sheet => {
    if (!corners) return s
    const data = new Float32Array(nc * width)
    for (let k = 0; k < nc; k++) for (let i = 0; i < width; i++) data[k * width + i] = s.data[corners[k] * width + i]
    return { name: s.name, data }
  }
  let sheets = [...uv, ...more].map((s) => per(s, 2)), tangent: Float32Array | null = null
  if (atlas) {
    const data = new Float32Array(nc * 2)
    for (let k = 0; k < nc; k++) if (back[k] >= 0) (data[k * 2] = atlas.uv[back[k] * 2]), (data[k * 2 + 1] = 1 - atlas.uv[back[k] * 2 + 1])
    sheets = [{ name: "UVMap", data }, ...sheets]
    if (atlas.tangent) {
      const T = atlas.tangent, side = mirrored ? -1 : 1
      tangent = new Float32Array(nc * 4)
      for (let k = 0; k < nc; k++) {
        if (back[k] < 0) { tangent[k * 4] = 1; tangent[k * 4 + 3] = side; continue }
        // La tangente sí va con la matriz de los puntos; después se endereza contra la normal
        const s = back[k] * 3, x = T[s], y = T[s + 1], z = T[s + 2], n = where[k] * 3, nx = D[n], ny = D[n + 1], nz = D[n + 2]
        let a = m[0] * x + m[4] * y + m[8] * z, b = m[1] * x + m[5] * y + m[9] * z, c = m[2] * x + m[6] * y + m[10] * z
        const d = a * nx + b * ny + c * nz
        a -= d * nx
        b -= d * ny
        c -= d * nz
        const l = Math.sqrt(a * a + b * b + c * c) || 1
        tangent[k * 4] = a / l
        tangent[k * 4 + 1] = b / l
        tangent[k * 4 + 2] = c / l
        tangent[k * 4 + 3] = side
      }
    }
  }
  // Solo los materiales que lleva alguna cara, en su orden
  const used: number[] = [], known = new Int32Array(65536).fill(-1), slot = new Uint16Array(faces)
  for (let f = 0; f < faces; f++) {
    let w = known[FM[f]]
    if (w < 0) {
      const own = slots[FM[f]] ?? slots[0] ?? -1
      w = used.indexOf(own)
      if (w < 0) w = used.push(own) - 1
      known[FM[f]] = w
    }
    slot[f] = w
  }
  return {
    P, FO, FV, slot, materials: used, normals: { D, vertex, where, one }, uv: sheets, tangent, colors: colors.map((s) => per(s, 4)), pull,
    moves: moves.map(({ name, at, d }) => {
      const out = new Float64Array(d.length)
      for (let i = 0; i < d.length; i += 3) {
        const x = d[i], y = d[i + 1], z = d[i + 2]
        for (let k = 0; k < 3; k++) out[i + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z
      }
      return { name, at, d: out }
    }),
  }
}

/**
 * Las distintas de una hoja de números por esquina: dos esquinas del mismo vértice con los mismos números son una. `where`: cuál le toca a cada esquina;
 * `first`: de qué esquina sale cada una. `one`: en ningún vértice hay más de una.
 */
export function distinct(FV: ArrayLike<number>, nv: number, data: Float32Array, width: number): { where: Int32Array; first: Int32Array; one: boolean } {
  const nc = FV.length, head = new Int32Array(nv).fill(-1), next = new Int32Array(nc), where = new Int32Array(nc), first = new Int32Array(nc)
  let n = 0, seen = 0
  for (let k = 0; k < nc; k++) {
    const v = FV[k]
    let u = head[v]
    if (u < 0) seen++
    for (; u >= 0; u = next[u]) {
      const a = first[u] * width, b = k * width
      let i = 0
      while (i < width && data[a + i] === data[b + i]) i++
      if (i === width) break
    }
    if (u < 0) {
      u = n++
      first[u] = k
      next[u] = head[v]
      head[v] = u
    }
    where[k] = u
  }
  return { where, first: first.subarray(0, n), one: n === seen }
}
