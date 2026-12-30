// Pesos automáticos: qué huesos mueven cada vértice y cuánto. La IA no pinta pesos; el motor los deduce de la
// forma: cada vértice sigue a los huesos que tiene cerca, se descartan los que quedan «al otro lado» de la
// superficie (la otra pierna, el torso visto desde el brazo) y el resultado se suaviza sobre la malla para que
// las articulaciones doblen sin escalones. Donde lo tapado es el hueso más cercano no se adivina: puede ser la otra
// pierna o el propio cráneo visto desde la punta de una ceja. Ahí manda la piel de alrededor.

import { hypot, v3 } from "../math/vec.ts"
import { brief } from "../core/rest.ts"
import { type PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { probeOf } from "../query/probe.ts"
import { quickBVH } from "../query/quick.ts"
import { widen } from "../query/wide.ts"
import { Share, own, room, scratch, share } from "../side/pool.ts"
import { benchFor, settleLine, soften } from "./ease.ts"
import { type FourTask, type Frame, NEAR, blender, pulls, strongestFour } from "./pulls.ts"
import type { Bone } from "./rig.ts"

/** Donde dos huesos se unen en ángulo, cuánto más lejos cuenta lo que queda pasado el final de uno: el talón es del pie, no de la pierna. */
const CORNER = 24

/** De cada hueso, cuánto cuenta de más lo que queda antes de su cabeza y después de su punta (0 si ahí sigue recto o no sigue). */
function corners(bones: readonly Bone[]): Float64Array {
  const out = new Float64Array(bones.length * 2), at = new Map(bones.map((b, i) => [b.name, i])), dir = (b: Bone) => {
    const d = [b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]], l = hypot(d[0], d[1], d[2]) || 1
    return [d[0] / l, d[1] / l, d[2] / l, l]
  }
  bones.forEach((b, i) => {
    const pi = b.parent === null ? undefined : at.get(b.parent)
    if (pi === undefined) return
    const p = bones[pi], d = dir(b), u = dir(p)
    if (hypot(b.head[0] - p.tail[0], b.head[1] - p.tail[1], b.head[2] - p.tail[2]) > 0.02 * Math.min(d[3], u[3])) return
    // Casi nada hasta los 45°: codos y rodillas se quedan como están
    const extra = CORNER * (1 - (d[0] * u[0] + d[1] * u[1] + d[2] * u[2])) ** 2
    out[i * 2] = extra
    out[pi * 2 + 1] = Math.max(out[pi * 2 + 1], extra)
  })
  return out
}

/** El valor que quedaría en el puesto `k` si la lista estuviera ordenada, sin ordenarla entera. La deja revuelta. */
function ranked(l: Float64Array, k: number): number {
  for (let lo = 0, hi = l.length - 1; lo < hi; ) {
    const mid = l[(lo + hi) >> 1]
    let i = lo, j = hi
    while (i <= j) {
      while (l[i] < mid) i++
      while (l[j] > mid) j--
      if (i > j) break
      const x = l[i]
      l[i++] = l[j]
      l[j--] = x
    }
    if (k <= j) hi = j
    else if (k >= i) lo = i
    else break
  }
  return l[k]
}

/**
 * El tronco que rodea a cada hueso: hacia dónde queda su centro (el hueso del cuello va por la nuca) y su grosor, cuatro números por hueso; con el grosor
 * negativo, no se sabe. Sale de la piel que le toca, del tercio más cercano: al cuello también le caen cerca la barbilla y los hombros, y eso no es cuello.
 */
function trunks(P: ArrayLike<number>, bones: readonly Bone[]): Float64Array {
  const all: number[][] = bones.map(() => []), c = new Float64Array(3), ends = Float64Array.from(bones.flatMap((b) => [...b.head, ...b.tail])), nb = bones.length
  // De cada hueso, dónde empieza, hacia dónde va y lo que mide al cuadrado
  const S = Float64Array.from(bones.flatMap((b) => { const u = v3.sub(b.tail, b.head); return [...b.head, ...u, u[0] * u[0] + u[1] * u[1] + u[2] * u[2]] }))
  for (let i = 0; i + 2 < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    let best = 0, bd = Infinity, near = Infinity
    for (let k = 0, o = 0; k < nb; k++, o += 7) {
      const ux = S[o + 3], uy = S[o + 4], uz = S[o + 5], l2 = S[o + 6]
      let t = l2 > 1e-18 ? ((x - S[o]) * ux + (y - S[o + 1]) * uy + (z - S[o + 2]) * uz) / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const dx = x - (S[o] + ux * t), dy = y - (S[o + 1] + uy * t), dz = z - (S[o + 2] + uz * t), d2 = dx * dx + dy * dy + dz * dz
      // Casi todos quedan lejos: el que no, se mide bien
      if (d2 > near * (1 + 1e-9)) continue
      near = Math.min(near, d2)
      const d = hypot(dx, dy, dz)
      if (d < bd) (bd = d), (best = k)
    }
    segment(x, y, z, bones[best], c)
    const e = best * 6
    if (hypot(c[0] - ends[e], c[1] - ends[e + 1], c[2] - ends[e + 2]) > 1e-9 && hypot(c[0] - ends[e + 3], c[1] - ends[e + 4], c[2] - ends[e + 5]) > 1e-9) all[best].push(x - c[0], y - c[1], z - c[2])
  }
  const out = new Float64Array(bones.length * 4)
  all.forEach((l, b) => {
    const n = l.length / 3
    out[b * 4 + 3] = -1
    if (n < 8) return
    for (let a = 0; a < 3; a++) {
      const s = new Float64Array(n)
      for (let i = 0; i < n; i++) s[i] = l[i * 3 + a]
      out[b * 4 + a] = (ranked(s, Math.floor(n * 0.1)) + ranked(s, Math.ceil(n * 0.9) - 1)) / 2
    }
    const far = new Float64Array(n)
    for (let i = 0; i < n; i++) far[i] = hypot(l[i * 3] - out[b * 4], l[i * 3 + 1] - out[b * 4 + 1], l[i * 3 + 2] - out[b * 4 + 2])
    out[b * 4 + 3] = ranked(far, Math.floor(n / 3))
  })
  return out
}

/** Distancia de un punto a un segmento. Escribe en c el punto más cercano del segmento. */
function segment(px: number, py: number, pz: number, b: Bone, c: Float64Array): number {
  const ax = b.head[0], ay = b.head[1], az = b.head[2]
  const ux = b.tail[0] - ax, uy = b.tail[1] - ay, uz = b.tail[2] - az
  const l2 = ux * ux + uy * uy + uz * uz
  let t = l2 > 1e-18 ? ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  c[0] = ax + ux * t
  c[1] = ay + uy * t
  c[2] = az + uz * t
  return hypot(px - c[0], py - c[1], pz - c[2])
}

/** Lo que hay que recorrer por el esqueleto para ir de un hueso a otro: de la mano al muslo, todo el brazo y el tronco. */
function detours(bones: readonly Bone[]): Float64Array {
  const n = bones.length, at = new Map(bones.map((b, i) => [b.name, i])), out = new Float64Array(n * n), c = new Float64Array(3)
  // Por dónde llega cada hueso a cada uno de los que lo sostienen, y lo que lleva recorrido
  const ways = bones.map((b, i) => {
    const way = new Map<number, { at: number[]; run: number }>([[i, { at: [...b.head], run: 0 }]])
    let from: Bone = b, run = 0
    for (let p = b.parent === null ? undefined : at.get(b.parent); p !== undefined && !way.has(p); p = from.parent === null ? undefined : at.get(from.parent)) {
      run += segment(from.head[0], from.head[1], from.head[2], bones[p], c)
      way.set(p, { at: [...c], run })
      run += hypot(c[0] - bones[p].head[0], c[1] - bones[p].head[1], c[2] - bones[p].head[2])
      from = bones[p]
    }
    return way
  })
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    let far = Infinity
    for (const [k, a] of ways[i]) { const b = ways[j].get(k); if (b) { far = a.run + b.run + (k === i || k === j ? 0 : hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2])); break } }
    out[i * n + j] = out[j * n + i] = far
  }
  return out
}

/** Hacia dónde mira cada vértice, hacia fuera del cuerpo (una malla reflejada viene del revés). */
function outward(P: ArrayLike<number>, FO: ArrayLike<number>, FV: ArrayLike<number>): Float64Array {
  const N = new Float64Array(P.length)
  let volume = 0
  for (let f = 0; f + 1 < FO.length; f++) for (let k = FO[f] + 1; k + 1 < FO[f + 1]; k++) {
    const a = FV[FO[f]] * 3, b = FV[k] * 3, c = FV[k + 1] * 3, ax = P[a], ay = P[a + 1], az = P[a + 2], ux = P[b] - ax, uy = P[b + 1] - ay, uz = P[b + 2] - az, vx = P[c] - ax, vy = P[c + 1] - ay, vz = P[c + 2] - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    volume += ax * nx + ay * ny + az * nz
    N[a] += nx
    N[a + 1] += ny
    N[a + 2] += nz
    N[b] += nx
    N[b + 1] += ny
    N[b + 2] += nz
    N[c] += nx
    N[c + 1] += ny
    N[c + 2] += nz
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = (hypot(N[i], N[i + 1], N[i + 2]) || 1) * (volume < 0 ? -1 : 1)
    N[i] /= l
    N[i + 1] /= l
    N[i + 2] /= l
  }
  return N
}

/**
 * Pesos de los vértices `P` (en el espacio del esqueleto) respecto a los huesos.
 * `triangles` (9 números por triángulo, mismo espacio) permite descartar huesos tapados por la propia malla;
 * `faces` (lista de caras con sus vértices) da los vecinos para suavizar. Devuelve 4 huesos y 4 pesos por vértice.
 */
export const autoWeights = (P: ArrayLike<number>, bones: readonly Bone[], opts: { triangles?: Float32Array; FO?: ArrayLike<number>; FV?: ArrayLike<number>; smooth?: number } = {}): Weights => scratch(() => weigh(P, bones, opts))
function weigh(P: ArrayLike<number>, bones: readonly Bone[], opts: { triangles?: Float32Array; FO?: ArrayLike<number>; FV?: ArrayLike<number>; smooth?: number }): Weights {
  const nv = Math.floor(P.length / 3), nb = bones.length, { triangles, FO, FV } = opts
  if (!nb || !nv) return { idx: new Uint16Array(nv * 4), w: new Float32Array(nv * 4) }
  const bvh = triangles && triangles.length >= 9 ? quickBVH(triangles) : null
  const at = new Map(bones.map((b, i) => [b.name, i])), frame: Frame = {
    n: nb, detour: detours(bones), corner: corners(bones), parent: Int32Array.from(bones.map((b) => (b.parent === null ? -1 : at.get(b.parent) ?? -1))),
    rigid: Uint8Array.from(bones, (b) => (b.rigid ? 1 : 0)), trunk: bones.some((b) => b.rigid) ? trunks(P, bones) : null,
    sides: Float64Array.from(bones.flatMap((b) => { const u = [b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]], l2 = u[0] * u[0] + u[1] * u[1] + u[2] * u[2]; return [...b.head, ...u, l2, hypot(u[0], u[1], u[2]) || 1] })),
  }
  // Por vértice: hasta NEAR candidatos (hueso, peso)
  const bone = room(Int32Array, nv * NEAR).fill(-1), pull = room(Float32Array, nv * NEAR), doubt = room(Uint8Array, nv)
  share("pulls", pulls, { P: P instanceof Float64Array ? P : Float64Array.from(P), N: FO && FV ? outward(P, FO, FV) : null, frame, tree: bvh && widen(bvh.nodesF, bvh.nodesI, bvh.tri), bone, pull, doubt }, nv)
  let last: FourTask = { bone, pull, idx: room(Uint16Array, nv * 4), w: room(Float32Array, nv * 4) }
  if (FO && FV) {
    const nf = FO.length - 1, bench = benchFor(nv, FV.length * 2, nb), { deg, adj, sum } = bench
    for (let f = 0; f < nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) deg[FV[k] + 1] += 2
    for (let v = 0; v < nv; v++) deg[v + 1] += deg[v]
    const fill = new Uint32Array(deg.subarray(0, nv))
    for (let f = 0; f < nf; f++) {
      const a = FO[f], b = FO[f + 1]
      for (let k = a; k < b; k++) {
        const v0 = FV[k], v1 = FV[k + 1 < b ? k + 1 : a]
        adj[fill[v0]++] = v1
        adj[fill[v1]++] = v0
      }
    }
    // Los rayos ya no hacen falta: en su memoria se alisa
    bench.bone.set(bone)
    bench.pull.set(pull)
    for (let v = 0, o = 0; v < nv; v++) {
      let all = 0
      for (let k = 0; k < NEAR; k++) all += pull[o++]
      sum[v] = all
    }
    const blend = blender({ ...bench, doubt })
    // Los dudosos, de fuera adentro: cada uno toma lo de los vecinos ya resueltos, y luego se alisa el conjunto. Una pieza
    // suelta entera dudosa no tiene de quién tomarlo: se queda con lo que ve
    const patch: number[] = []
    let wave: number[] = []
    const beside = (v: number): boolean => {
      for (let j = deg[v]; j < deg[v + 1]; j++) if (!doubt[adj[j]]) return true
      return false
    }
    for (let v = 0; v < nv; v++) if (doubt[v] && beside(v)) wave.push(v)
    while (wave.length) {
      for (const v of wave) blend(v, true)
      for (const v of wave) doubt[v] = 0
      for (const v of wave) patch.push(v)
      const next = new Set<number>()
      for (const v of wave) for (let j = deg[v]; j < deg[v + 1]; j++) if (doubt[adj[j]]) next.add(adj[j])
      wave = [...next]
    }
    bench.line.set(patch)
    settleLine(bench, patch.length, 24)
    // Suavizado sobre la malla: cada vértice se acerca a la media de sus vecinos
    const passes = opts.smooth ?? 2, turn = room(Int32Array, 1), turns = new Share("soften", soften, { memory: bench.memory, spots: bench.spots, bones: nb, turn })
    for (let pass = 0; pass < passes; pass++) {
      turn[0] = pass
      turns.run(nv)
    }
    turns.end()
    last = { ...last, bone: passes & 1 ? bench.bone2 : bench.bone, pull: passes & 1 ? bench.pull2 : bench.pull }
  }
  share("strongestFour", strongestFour, last, nv)
  return { idx: own(last.idx), w: own(last.w) }
}

/** Todos los vértices a un solo hueso (piezas rígidas: una armadura, una rueda). */
export function rigidWeights(nv: number, bone: number): { idx: Uint16Array; w: Float32Array } {
  const idx = new Uint16Array(nv * 4), w = new Float32Array(nv * 4)
  for (let v = 0; v < nv; v++) {
    idx[v * 4] = bone
    w[v * 4] = 1
  }
  return { idx, w }
}

/** El hueso más cercano a un punto. */
export function nearestBone(p: ArrayLike<number>, bones: readonly Bone[]): number {
  const c = new Float64Array(3)
  let best = 0, bd = Infinity
  bones.forEach((b, i) => {
    const d = segment(p[0], p[1], p[2], b, c)
    if (d < bd) {
      bd = d
      best = i
    }
  })
  return best
}

const spotCache = brief<PolyMesh, (Q: ArrayLike<number>, v: number) => number>()
/** Qué vértice de una malla está justo donde uno de otra, o -1: el del mismo número si vale, y si no el primero. */
function spots(m: PolyMesh): (Q: ArrayLike<number>, v: number) => number {
  let hit = spotCache.get(m)
  if (hit) return hit
  const P = Float64Array.from(m.P, (x) => x + 0), nv = m.nv, bits = new Uint32Array(P.buffer), one = new Float64Array(3), ones = new Uint32Array(one.buffer)
  let size = 16
  while (size < nv * 2) size *= 2
  const table = new Int32Array(size).fill(-1), hash = (B: Uint32Array, o: number): number => { let h = 17; for (let k = o; k < o + 6; k++) { h = Math.imul(h ^ B[k], 0x9e3779b1); h ^= h >>> 15 } return h & (size - 1) }
  const find = (x: number, y: number, z: number, h: number): number => { while (table[h] >= 0) { const o = table[h] * 3; if (P[o] === x && P[o + 1] === y && P[o + 2] === z) break; h = (h + 1) & (size - 1) } return h }
  for (let v = 0; v < nv; v++) { const h = find(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], hash(bits, v * 6)); if (table[h] < 0) table[h] = v }
  hit = (Q, v) => {
    const x = Q[v * 3] + 0, y = Q[v * 3 + 1] + 0, z = Q[v * 3 + 2] + 0
    if (v < nv && P[v * 3] === x && P[v * 3 + 1] === y && P[v * 3 + 2] === z) return v
    one[0] = x
    one[1] = y
    one[2] = z
    return table[find(x, y, z, hash(ones, 0))]
  }
  spotCache.set(m, hit)
  return hit
}

export type Weights = { idx: Uint16Array; w: Float32Array }
/** Lo que tira cada hueso de un vértice, según se va sabiendo. */
class Pulls {
  private n = 0
  private bone = new Int32Array(64)
  private much = new Float64Array(64)
  add(bone: number, much: number): void {
    let k = 0
    while (k < this.n && this.bone[k] !== bone) k++
    if (k === this.n) {
      this.bone[this.n] = bone
      this.much[this.n++] = 0
    }
    this.much[k] += much
  }
  /** Los cuatro que más tiran, y entre todos suman uno. Se queda vacío. */
  strongest(out: Weights, v: number): void {
    const { bone, much } = this
    let n = 0, sum = 0
    for (let i = 0; i < this.n; i++) {
      const b = bone[i], x = much[i]
      if (!(x > 1e-4)) continue
      let k = n++
      for (; k > 0 && much[k - 1] < x; k--) {
        much[k] = much[k - 1]
        bone[k] = bone[k - 1]
      }
      much[k] = x
      bone[k] = b
    }
    this.n = 0
    const m = Math.min(4, n)
    for (let k = 0; k < m; k++) sum += much[k]
    for (let k = 0; k < 4; k++) {
      out.idx[v * 4 + k] = k < m ? bone[k] : 0
      out.w[v * 4 + k] = k < m ? much[k] / sum : 0
    }
    if (!m) out.w[v * 4] = 1
  }
}

/**
 * Los pesos de una malla, llevados a la que ha salido de ella: un vértice que sigue en su sitio conserva los suyos, y uno nuevo lleva
 * los de la superficie de antes en el punto más cercano. Sirve para los que ha puesto alguien a mano, que no se pueden volver a deducir.
 */
export function carriedWeights(from: PolyMesh, own: Weights, to: PolyMesh): Weights {
  const out: Weights = { idx: new Uint16Array(to.nv * 4), w: new Float32Array(to.nv * 4) }, known = spots(from)
  const fresh: number[] = [], P = to.P
  for (let v = 0; v < to.nv; v++) {
    // Los vértices que no se han tocado suelen conservar hasta el número
    const same = known(to.P, v)
    if (same >= 0) {
      out.idx.set(own.idx.subarray(same * 4, same * 4 + 4), v * 4)
      out.w.set(own.w.subarray(same * 4, same * 4 + 4), v * 4)
    } else fresh.push(v)
  }
  if (!fresh.length) return out
  const tri = trianglesOf(from, 180), Q = new Float64Array(fresh.length * 3), pull = new Pulls(), { idx, w } = own
  for (let k = 0; k < fresh.length; k++) for (let c = 0; c < 3; c++) Q[k * 3 + c] = P[fresh[k] * 3 + c]
  const hits = probeOf(tri).nearestMany(Q)
  for (let k = 0; k < fresh.length; k++) {
    const t = hits.tri[k]
    if (t >= 0) for (let c = 0, u = hits.at[k * 3], x = hits.at[k * 3 + 1]; c < 3; c++) {
      const at = tri.triVert[t * 3 + c] * 4, much = Math.max(0, c === 0 ? 1 - u - x : c === 1 ? u : x)
      for (let i = at; i < at + 4; i++) if (w[i] > 0) pull.add(idx[i], much * w[i])
    }
    pull.strongest(out, fresh[k])
  }
  return out
}
/** Los mismos pesos cuando los huesos ya no son los mismos: cada uno busca el suyo por el nombre; el de uno que ya no está pasa al que lo llevaba. */
export function onBones(own: Weights, was: readonly Bone[], now: readonly Bone[]): Weights {
  const at = new Map(now.map((b, i) => [b.name, i])), old = new Map(was.map((b) => [b.name, b])), to = was.map((b, i) => {
    // Con otro nombre, pero en su sitio de la lista
    if (!at.has(b.name) && was.length === now.length && !old.has(now[i].name)) return i
    for (let x: Bone | undefined = b; x; x = x.parent === null ? undefined : old.get(x.parent)) if (at.has(x.name)) return at.get(x.name)!
    return 0
  })
  if (to.every((x, i) => x === i)) return own
  const { idx, w } = own, out: Weights = { idx: new Uint16Array(idx.length), w: new Float32Array(w.length) }, pull = new Pulls()
  for (let v = 0; v < idx.length / 4; v++) {
    for (let i = v * 4; i < v * 4 + 4; i++) if (w[i] > 0) pull.add(to[idx[i]] ?? 0, w[i])
    pull.strongest(out, v)
  }
  return out
}
