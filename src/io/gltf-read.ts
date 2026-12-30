// Un glTF ya hecho, para contarlo en otro idioma (FBX, USD): sus listas de números, sus nodos con su sitio en el mundo y sus animaciones.

import { type Mat4, m4 } from "../math/vec.ts"
import { type Quat, qnorm, qslerp } from "../rig/rig.ts"

const PER: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
/** Una cara: sus esquinas, en orden, como números de vértice de su primitiva. */
export type Loop = readonly number[]
export type Prim = { readonly P: Float32Array; readonly N: Float32Array | null; readonly U: Float32Array | null; readonly J: ArrayLike<number> | null; readonly W: Float32Array | null; readonly loops: readonly Loop[]; readonly material: number | undefined; readonly moves: readonly Float32Array[] }
export type Track = { readonly node: number; readonly path: "translation" | "rotation" | "scale" | "weights"; readonly times: Float32Array; readonly values: Float32Array; readonly width: number; readonly step: boolean }

export class Gltf {
  readonly json: any
  private bin: Buffer
  constructor(json: any, bin: Buffer) { this.json = json; this.bin = bin }
  bytes(view: number): Buffer { const v = this.json.bufferViews[view]; return this.bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength) }
  list(i: number): Float32Array | Uint32Array | Uint16Array {
    const a = this.json.accessors[i], n = a.count * PER[a.type], make = (view: number, at: number, type: number, count: number): any => { const b = this.bytes(view), copy = new Uint8Array(b.subarray(at)).buffer; return type === 5126 ? new Float32Array(copy, 0, count) : type === 5125 ? new Uint32Array(copy, 0, count) : type === 5123 ? new Uint16Array(copy, 0, count) : Uint16Array.from(new Uint8Array(copy, 0, count)) }
    const out = a.bufferView !== undefined ? make(a.bufferView, a.byteOffset ?? 0, a.componentType, n) : new Float32Array(n)
    if (a.sparse) { const at = make(a.sparse.indices.bufferView, 0, a.sparse.indices.componentType, a.sparse.count), v = make(a.sparse.values.bufferView, 0, a.componentType, a.sparse.count * PER[a.type]); for (let k = 0; k < at.length; k++) for (let c = 0; c < PER[a.type]; c++) out[at[k] * PER[a.type] + c] = v[k * PER[a.type] + c] }
    return out
  }
  prims(mesh: number): Prim[] {
    return this.json.meshes[mesh].primitives.map((p: any): Prim => {
      const get = (k: string): any => (p.attributes[k] === undefined ? null : this.list(p.attributes[k])), index = this.list(p.indices), of = p.extras?.kultureFaces === undefined ? null : this.list(p.extras.kultureFaces)
      return { P: get("POSITION"), N: get("NORMAL"), U: get("TEXCOORD_0"), J: get("JOINTS_0"), W: get("WEIGHTS_0"), loops: loopsOf(index, of), material: p.material, moves: (p.targets ?? []).map((t: any) => this.list(t.POSITION) as Float32Array) }
    })
  }
  /** Dónde está cada nodo respecto a su padre, en reposo. */
  local(i: number): { t: number[]; q: Quat; s: number[] } {
    const n = this.json.nodes[i]
    if (n.matrix) { const m = n.matrix as Mat4, s = [0, 4, 8].map((c) => Math.hypot(m[c], m[c + 1], m[c + 2]) || 1); if (m4.det3(m) < 0) s[0] = -s[0]; return { t: m.slice(12, 15), q: fromMatrix(m, s), s } }
    return { t: n.translation ?? [0, 0, 0], q: n.rotation ?? [0, 0, 0, 1], s: n.scale ?? [1, 1, 1] }
  }
  parents(): number[] { const up = this.json.nodes.map(() => -1); this.json.nodes.forEach((n: any, i: number) => { for (const c of n.children ?? []) up[c] = i }); return up }
  /** Lo que se mueve sin ser el sitio de un nodo (KHR_animation_pointer): el ángulo de una cámara, el color de un material… `to`: dónde está en el archivo. */
  aimed(a: any): { to: string; times: Float32Array; values: Float32Array; width: number; step: boolean }[] {
    return a.channels.flatMap((c: any) => {
      const to = c.target.extensions?.KHR_animation_pointer?.pointer
      if (typeof to !== "string") return []
      const s = a.samplers[c.sampler], times = this.list(s.input) as Float32Array, values = this.list(s.output) as Float32Array
      return [{ to, times, values, width: values.length / times.length, step: s.interpolation === "STEP" }]
    })
  }
  tracks(a: any): Track[] {
    return a.channels.flatMap((c: any): Track[] => {
      if (c.target.node === undefined) return []
      const s = a.samplers[c.sampler], times = this.list(s.input) as Float32Array, values = this.list(s.output) as Float32Array
      return [{ node: c.target.node, path: c.target.path, times, values, width: values.length / times.length, step: s.interpolation === "STEP" }]
    })
  }
}
/** Lo que vale una pista en un instante. */
export function valueAt(k: Track, t: number): number[] {
  const { times, values, width } = k, n = times.length, at = (i: number): number[] => Array.from(values.subarray(i * width, (i + 1) * width))
  if (t <= times[0]) return at(0)
  if (t >= times[n - 1]) return at(n - 1)
  let a = 0, b = n - 1
  while (b - a > 1) { const m = (a + b) >> 1; if (times[m] <= t) a = m; else b = m }
  if (k.step) return at(a)
  const u = (t - times[a]) / (times[b] - times[a] || 1), p = at(a), q = at(b)
  return k.path === "rotation" ? qslerp(p as Quat, q as Quat, u) : p.map((v, i) => v + (q[i] - v) * u)
}
/** Los instantes de una pista; los giros, también en medio de sus claves si están lejos: quien los cuenta con tres ángulos no va por el mismo camino. */
export function timesFor(k: Track): number[] {
  const out: number[] = []
  k.times.forEach((t, i) => { out.push(t); const next = k.times[i + 1]; if (k.path === "rotation" && !k.step && next !== undefined) for (let j = 1, n = Math.ceil((next - t) * 30 - 1e-3); j < n; j++) out.push(t + ((next - t) * j) / n) })
  return out
}
/** Junta los triángulos de cada cara en una sola: sus lados son los que no comparten dos de ellos. */
function loopsOf(index: ArrayLike<number>, of: ArrayLike<number> | null): Loop[] {
  const out: Loop[] = [], tris = index.length / 3, one = (t: number): Loop => [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]]
  for (let t = 0; t < tris; ) {
    let e = t + 1
    while (of && e < tris && of[e] === of[t]) e++
    if (e - t === 1) out.push(one(t))
    else {
      const next = new Map<number, number>(), sides = new Set<string>()
      let ok = true
      for (let k = t; k < e; k++) { const v = one(k); v.forEach((a, i) => sides.add(`${a} ${v[(i + 1) % 3]}`)) }
      for (const s of sides) { const [a, b] = s.split(" ").map(Number); if (sides.has(`${b} ${a}`)) continue; if (next.has(a)) ok = false; next.set(a, b) }
      const start = next.keys().next().value, loop: number[] = []
      if (ok && start !== undefined) for (let v: number | undefined = start; v !== undefined && loop.length <= next.size; v = next.get(v)) { loop.push(v); if (next.get(v) === start) break }
      // Con agujeros, o con esquinas que no casan, se quedan los triángulos
      if (ok && loop.length === next.size && loop.length === e - t + 2) out.push(loop)
      else for (let k = t; k < e; k++) out.push(one(k))
    }
    t = e
  }
  return out
}
function fromMatrix(m: Mat4, s: readonly number[]): Quat {
  const r = [0, 1, 2].map((c) => [0, 1, 2].map((k) => m[c * 4 + k] / s[c])), t = r[0][0] + r[1][1] + r[2][2]
  if (t > 0) { const k = 0.5 / Math.sqrt(t + 1); return qnorm([(r[1][2] - r[2][1]) * k, (r[2][0] - r[0][2]) * k, (r[0][1] - r[1][0]) * k, 0.25 / k]) }
  const i = r[0][0] > r[1][1] && r[0][0] > r[2][2] ? 0 : r[1][1] > r[2][2] ? 1 : 2, j = (i + 1) % 3, k = (i + 2) % 3, w = 2 * Math.sqrt(Math.max(1e-12, 1 + r[i][i] - r[j][j] - r[k][k])), q: Quat = [0, 0, 0, 0]
  q[i] = w / 4; q[j] = (r[i][j] + r[j][i]) / w; q[k] = (r[i][k] + r[k][i]) / w; q[3] = (r[j][k] - r[k][j]) / w
  return qnorm(q)
}
