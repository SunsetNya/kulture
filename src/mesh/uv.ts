// Las UV que trae un modelo importado: dos números por esquina de cara, en el mismo orden que `FV`, con la v hacia
// arriba; o las que se ponen con uv.*. Si la malla cambia de caras, las nuevas se sacan de la superficie de antes: cada
// esquina mira qué triángulo tenía debajo. Así aguantan biseles, cortes, booleanas y modificadores.

import { list } from "../core/shared.ts"
import { type Mat4, type Vec3 } from "../math/vec.ts"
import { type PolyMesh, type TriBuffers, trianglesOf } from "./mesh.ts"
import { Probe } from "../query/probe.ts"

export type UV = { readonly data: Float32Array; /** La malla a la que corresponden. */ readonly mesh: PolyMesh }

/** Si las dos mallas tienen las mismas caras con los mismos vértices (quizá en otro orden), las UV se copian. */
function sameFaces(from: PolyMesh, data: Float32Array, to: PolyMesh, wide: number): Float32Array | null {
  if (from.nv !== to.nv || from.nf !== to.nf || from.FV.length !== to.FV.length) return null
  const out = new Float32Array(data.length)
  for (let f = 0; f < to.nf; f++) {
    const a = to.FO[f], b = to.FO[f + 1]
    if (from.FO[f] !== a || from.FO[f + 1] !== b) return null
    for (let i = a; i < b; i++) {
      let j = i
      if (from.FV[j] !== to.FV[i]) for (j = a; j < b && from.FV[j] !== to.FV[i]; j++);
      if (j === b) return null
      for (let e = 0; e < wide; e++) out[i * wide + e] = data[j * wide + e]
    }
  }
  return out
}

/** Pasa las UV de una malla a otra que ocupa (más o menos) la misma superficie; o lo que lleve en cada esquina, de `wide` números. */
export function transferUV(from: PolyMesh, data: Float32Array, to: PolyMesh, wide = 2): Float32Array {
  if (from.FV === to.FV) return data
  const same = sameFaces(from, data, to, wide)
  if (same) return same
  const out = new Float32Array(to.FV.length * wide)
  if (!from.nf || !to.nf) return out
  // Las caras que siguen donde estaban se copian: casi todas, en casi cualquier edición
  const box = from.bbox(), size = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) || 1, q = 1e6 / size
  const spots = new Map<string, number>()
  const spot = (P: ArrayLike<number>, v: number, add: boolean): number => {
    const k = `${Math.round(P[v * 3] * q)},${Math.round(P[v * 3 + 1] * q)},${Math.round(P[v * 3 + 2] * q)}`
    let id = spots.get(k)
    if (id === undefined && add) spots.set(k, (id = spots.size))
    return id ?? -1
  }
  const idFrom = Int32Array.from({ length: from.nv }, (_, v) => spot(from.P, v, true)), idTo = Int32Array.from({ length: to.nv }, (_, v) => spot(to.P, v, false))
  const keyOf = (ids: number[]): string => ids.slice().sort((a, b) => a - b).join()
  const faces = new Map<string, number>()
  for (let f = 0; f < from.nf; f++) faces.set(keyOf(from.face(f).map((v) => idFrom[v])), f)
  let probe: Probe | null = null
  const tri = trianglesOf(from, 180), corner = triangleCorners(from, tri)
  for (let f = 0; f < to.nf; f++) {
    const a = to.FO[f], b = to.FO[f + 1], ids = to.face(f).map((v) => idTo[v]), old = ids.includes(-1) ? undefined : faces.get(keyOf(ids))
    if (old !== undefined) {
      const o = from.FO[old]
      for (let i = a; i < b; i++) {
        let j = o
        while (j < from.FO[old + 1] && idFrom[from.FV[j]] !== ids[i - a]) j++
        for (let e = 0; e < wide; e++) out[i * wide + e] = data[j * wide + e]
      }
      continue
    }
    probe ??= new Probe(tri.positions, tri.normals)
    const c = to.faceCenter(f)
    for (let i = a; i < b; i++) {
      // Un poco hacia dentro de la cara: en una costura, cada lado se queda con lo suyo
      const p = to.vert(to.FV[i]), hit = probe.nearest([p[0] + (c[0] - p[0]) * 0.02, p[1] + (c[1] - p[1]) * 0.02, p[2] + (c[2] - p[2]) * 0.02])!
      const [u, v] = barycentric(tri.positions, hit.tri, p), w = 1 - u - v, k = hit.tri * 3
      for (let e = 0; e < wide; e++) out[i * wide + e] = w * data[corner[k] * wide + e] + u * data[corner[k + 1] * wide + e] + v * data[corner[k + 2] * wide + e]
    }
  }
  return out
}

/** Coordenadas de un punto en el plano de un triángulo; fuera de él, las prolonga (sin pasarse). */
function barycentric(P: Float32Array, t: number, p: Vec3): [number, number] {
  const o = t * 9, ax = P[o + 3] - P[o], ay = P[o + 4] - P[o + 1], az = P[o + 5] - P[o + 2], bx = P[o + 6] - P[o], by = P[o + 7] - P[o + 1], bz = P[o + 8] - P[o + 2]
  const x = p[0] - P[o], y = p[1] - P[o + 1], z = p[2] - P[o + 2]
  const aa = ax * ax + ay * ay + az * az, ab = ax * bx + ay * by + az * bz, bb = bx * bx + by * by + bz * bz, pa = x * ax + y * ay + z * az, pb = x * bx + y * by + z * bz, det = aa * bb - ab * ab
  if (!(det > aa * bb * 1e-9)) return [0, 0]
  const lim = (v: number) => Math.max(-1, Math.min(2, v))
  return [lim((pa * bb - pb * ab) / det), lim((pb * aa - pa * ab) / det)]
}

/** De cada esquina de cada triángulo, qué esquina de cara es (posición en `FV`). */
export function triangleCorners(mesh: PolyMesh, tri: TriBuffers): Uint32Array {
  const out = new Uint32Array(tri.triVert.length)
  for (let c = 0; c < out.length; c++) {
    const f = tri.triFace[(c / 3) | 0], v = tri.triVert[c]
    let i = mesh.FO[f]
    while (i < mesh.FO[f + 1] - 1 && mesh.FV[i] !== v) i++
    out[c] = i
  }
  return out
}

/** De qué trozo es cada cara: van juntas las que en sus dos esquinas comunes tienen las mismas UV. */
export function islandsOf(m: PolyMesh, uv: ArrayLike<number>): Int32Array {
  const up = Int32Array.from({ length: m.nf }, (_, f) => f), find = (f: number): number => { while (up[f] !== f) f = up[f] = up[up[f]]; return f }, at = (f: number, v: number): number => { for (let c = m.FO[f]; c < m.FO[f + 1]; c++) if (m.FV[c] === v) return c; return -1 }
  for (const [key, faces] of m.edges()) for (let i = 1; i < faces.length; i++) { const [f, g] = [faces[0], faces[i]]; if (m.edgeFromKey(key).every((v) => { const a = at(f, v), b = at(g, v); return Math.abs(uv[a * 2] - uv[b * 2]) < 1e-5 && Math.abs(uv[a * 2 + 1] - uv[b * 2 + 1]) < 1e-5 })) up[find(f)] = find(g) }
  const ids = new Map<number, number>()
  return Int32Array.from({ length: m.nf }, (_, f) => { const r = find(f); if (!ids.has(r)) ids.set(r, ids.size); return ids.get(r)! })
}

/** Para el evaluador: por triángulo, los dos planos (x, y, z, término suelto) que dan u y v en el espacio de patrón. */
export function uvPlanes(mesh: PolyMesh, tri: TriBuffers, data: Float32Array, toTex: Mat4): Float32Array {
  const P = tri.positions, m = toTex, nt = tri.triFace.length, corner = triangleCorners(mesh, tri), out = list(Float32Array, nt * 8), q = new Float64Array(9)
  for (let t = 0; t < nt; t++) {
    for (let c = 0; c < 3; c++) {
      const o = t * 9 + c * 3
      for (let k = 0; k < 3; k++) q[c * 3 + k] = m[k] * P[o] + m[k + 4] * P[o + 1] + m[k + 8] * P[o + 2] + m[k + 12]
    }
    const ax = q[3] - q[0], ay = q[4] - q[1], az = q[5] - q[2], bx = q[6] - q[0], by = q[7] - q[1], bz = q[8] - q[2]
    const aa = ax * ax + ay * ay + az * az, ab = ax * bx + ay * by + az * bz, bb = bx * bx + by * by + bz * bz, det = aa * bb - ab * ab
    const c0 = corner[t * 3] * 2, c1 = corner[t * 3 + 1] * 2, c2 = corner[t * 3 + 2] * 2
    for (let e = 0; e < 2; e++) {
      const d = data[c0 + e], da = data[c1 + e] - d, db = data[c2 + e] - d
      // El gradiente dentro del plano del triángulo que cumple g·a = da y g·b = db
      const s = det > aa * bb * 1e-12 ? (da * bb - db * ab) / det : 0, r = det > aa * bb * 1e-12 ? (db * aa - da * ab) / det : 0
      const gx = s * ax + r * bx, gy = s * ay + r * by, gz = s * az + r * bz, o = t * 8 + e * 4
      out[o] = gx
      out[o + 1] = gy
      out[o + 2] = gz
      out[o + 3] = d - gx * q[0] - gy * q[1] - gz * q[2]
    }
  }
  return out
}

/** Una marca, triángulo a triángulo: lo que vale en sus tres esquinas, de 0 a 1 en 10 bits cada una. `data`: un número por vértice de la malla. */
/** Lo mismo con un canal de algo que va por esquina de cara: `at`, qué esquina de cara es cada una de triángulo; `top`, lo que vale el 1. */
export function channelCorners({ triFace }: TriBuffers, at: Uint32Array, data: Float32Array, wide: number, channel: number, top: number): Uint32Array {
  const out = list(Uint32Array, triFace.length), of = (c: number): number => { const v = data[at[c] * wide + channel] / top; return v <= 0 ? 0 : v >= 1 ? 1023 : Math.round(v * 1023) }
  for (let t = 0; t < out.length; t++) out[t] = of(t * 3) | (of(t * 3 + 1) << 10) | (of(t * 3 + 2) << 20)
  return out
}
export function markCorners({ corner, vert, triFace }: TriBuffers, data: Float32Array): Uint32Array {
  const out = list(Uint32Array, triFace.length), at = (c: number): number => { const v = data[vert[corner[c]]]; return v <= 0 ? 0 : v >= 1 ? 1023 : Math.round(v * 1023) }
  for (let t = 0; t < out.length; t++) out[t] = at(t * 3) | (at(t * 3 + 1) << 10) | (at(t * 3 + 2) << 20)
  return out
}
