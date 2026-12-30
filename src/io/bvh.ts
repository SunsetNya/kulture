// BVH, el formato más corriente de los movimientos grabados: un esqueleto por sus articulaciones, sin girar en reposo, y una línea de números por fotograma.

import { type Vec3, v3 } from "../math/vec.ts"
import { cursor, real } from "./text.ts"
import type { Quat } from "../rig/rig.ts"

/** Una articulación: cuelga de `parent` (-1, de nadie), a `offset` de ella. `end`: solo dice dónde acaba la anterior. */
export type Joint = { name: string; parent: number; offset: Vec3; end: boolean; /** Sus canales, por orden: 0 a 2, el sitio; 3 a 5, un giro alrededor de X, Y o Z. */ channels: number[]; first: number }
export type Bvh = { joints: Joint[]; frames: number; step: number; /** De cada articulación que se mueve, su giro en cada fotograma, y su sitio si también cambia. */ turns: Map<number, Float32Array>; places: Map<number, Float32Array> }

const KINDS = ["xposition", "yposition", "zposition", "xrotation", "yrotation", "zrotation"], AXIS = Math.PI / 360
export function readBVH(bytes: Uint8Array): Bvh {
  // Con un salto de línea al final, que es donde paran los números
  const b = new Uint8Array(bytes.length + 1)
  b.set(bytes)
  b[bytes.length] = 10
  let p = 0
  const word = (): string => { while (b[p] <= 32 && p < b.length) p++; const from = p; while (b[p] > 32) p++; return Buffer.from(b.subarray(from, p)).toString("utf8") }
  const rest = (): string => { const from = p; while (b[p] !== 10 && b[p] !== 13 && p < b.length) p++; return Buffer.from(b.subarray(from, p)).toString("utf8").trim() }
  const num = (): number => { while (b[p] <= 32 && p < b.length) p++; cursor.at = p; const v = real(b); p = cursor.at; if (!Number.isFinite(v)) throw new Error(p >= bytes.length ? "se acaba antes de tiempo" : "hay algo donde tenía que ir un número"); return v }
  if (word().replace(/^\uFEFF/, "").toUpperCase() !== "HIERARCHY") throw new Error("no parece un BVH")
  const joints: Joint[] = [], above: number[] = []
  let width = 0, now = -1
  for (;;) {
    const w = word(), k = w.toUpperCase()
    if (!w) throw new Error("se acaba antes de tiempo")
    if (k === "MOTION") break
    if (k === "ROOT" || k === "JOINT") { const name = rest(); joints.push({ name: name.replace(/\s*\{$/, "") || `hueso ${joints.length + 1}`, parent: k === "ROOT" ? -1 : now, offset: [0, 0, 0], end: false, channels: [], first: 0 }); if (name.endsWith("{")) (above.push(now), (now = joints.length - 1)) }
    else if (k === "END") { rest(); joints.push({ name: `${joints[now]?.name ?? "hueso"}_End`, parent: now, offset: [0, 0, 0], end: true, channels: [], first: 0 }) }
    else if (k === "{") { above.push(now); now = joints.length - 1 }
    else if (k === "}") now = above.pop() ?? -1
    else if (k === "OFFSET" && joints[now]) joints[now].offset = [num(), num(), num()]
    else if (k === "CHANNELS" && joints[now]) { const n = num(), j = joints[now]; j.first = width; for (let i = 0; i < n; i++) { const c = KINDS.indexOf(word().toLowerCase()); if (c < 0) throw new Error(`"${j.name}" tiene un canal que no se conoce`); j.channels.push(c) } width += n }
    else throw new Error(`no se entiende "${w.slice(0, 30)}"`)
    if (joints.length > 2000) throw new Error("tiene demasiados huesos")
  }
  if (!joints.some((j) => !j.end)) throw new Error("no trae ningún hueso")
  let frames = 0, step = 1 / 30
  for (let i = 0; i < 2; i++) { const w = word().toLowerCase(); if (w.startsWith("frames")) frames = num(); else if (w === "frame") { word(); step = num() } }
  if (!(frames >= 0) || frames > 1e6 || !(step > 0)) throw new Error("no dice cuántos fotogramas trae")
  const M = new Float64Array(frames * width)
  cursor.at = p
  for (let i = 0; i < M.length; i++) {
    let q = cursor.at
    while (b[q] <= 32 && q < b.length) q++
    cursor.at = q
    const v = real(b)
    if (v !== v) throw new Error(q >= bytes.length ? `dice traer ${frames} fotogramas y acaba en el ${Math.floor(i / width)}` : "hay algo donde tenía que ir un número")
    M[i] = v
  }
  const turns: Bvh["turns"] = new Map(), places: Bvh["places"] = new Map()
  joints.forEach((j, n) => {
    const spin = j.channels.flatMap((c, i) => (c > 2 ? [[c - 3, j.first + i]] : [])), move = j.channels.flatMap((c, i) => (c < 3 ? [[c, j.first + i]] : []))
    if (spin.length) {
      const Q = new Float32Array(frames * 4)
      for (let f = 0; f < frames; f++) {
        // Los giros se componen en el orden en que se nombran, cada uno en los ejes que deja el anterior
        let x = 0, y = 0, z = 0, w = 1
        for (const [a, at] of spin) {
          const h = M[f * width + at] * AXIS, s = Math.sin(h), c = Math.cos(h)
          if (a === 0) [x, y, z, w] = [x * c + w * s, y * c + z * s, z * c - y * s, w * c - x * s]
          else if (a === 1) [x, y, z, w] = [x * c - z * s, y * c + w * s, z * c + x * s, w * c - y * s]
          else [x, y, z, w] = [x * c + y * s, y * c - x * s, z * c + w * s, w * c - z * s]
        }
        Q[f * 4] = x; Q[f * 4 + 1] = y; Q[f * 4 + 2] = z; Q[f * 4 + 3] = w
      }
      turns.set(n, Q)
    }
    if (move.length) {
      const T = new Float32Array(frames * 3)
      for (let f = 0; f < frames; f++) { for (let c = 0; c < 3; c++) T[f * 3 + c] = j.offset[c]; for (const [a, at] of move) T[f * 3 + a] = M[f * width + at] }
      // Una articulación que se queda en su sitio no se mueve, aunque lleve los canales
      if (j.parent < 0 || T.some((v, i) => Math.abs(v - j.offset[i % 3]) > 1e-4 * (1 + v3.len(j.offset)))) places.set(n, T)
    }
  })
  return { joints, frames, step, turns, places }
}

/** Un hueso que se escribe: de quién cuelga, dónde está respecto a él en reposo y dónde acaba, con la Y arriba. */
export type Limb = { readonly name: string; readonly parent: number; readonly offset: Vec3; readonly tail: Vec3 }
/**
 * Un BVH. `turns`: de cada hueso, en cada fotograma, lo que ha girado respecto al reposo visto desde su padre; `places`, dónde está el primero y los que se
 * mueven de su sitio.
 */
export function bvhText(limbs: readonly Limb[], frames: number, fps: number, turns: readonly (readonly Quat[])[], places: ReadonlyMap<number, readonly Vec3[]>): string {
  const n = (v: number): string => { const s = v.toFixed(5); return s === "-0.00000" ? "0.00000" : s }, out: string[] = ["HIERARCHY"], order: number[] = [], kids = limbs.map((_, i) => limbs.flatMap((b, k) => (b.parent === i ? [k] : [])))
  const write = (i: number, deep: number): void => {
    const pad = "\t".repeat(deep), { name, parent, offset, tail } = limbs[i]
    order.push(i)
    out.push(`${pad}${parent < 0 ? "ROOT" : "JOINT"} ${name.replace(/\s+/g, "_")}`, `${pad}{`, `${pad}\tOFFSET ${offset.map(n).join(" ")}`, `${pad}\tCHANNELS ${places.has(i) ? "6 Xposition Yposition Zposition" : "3"} Zrotation Xrotation Yrotation`)
    for (const k of kids[i]) write(k, deep + 1)
    if (!kids[i].length) out.push(`${pad}\tEnd Site`, `${pad}\t{`, `${pad}\t\tOFFSET ${tail.map(n).join(" ")}`, `${pad}\t}`)
    out.push(`${pad}}`)
  }
  limbs.forEach((b, i) => b.parent < 0 && write(i, 0))
  out.push("MOTION", `Frames: ${frames}`, `Frame Time: ${(1 / fps).toFixed(7)}`)
  const last = limbs.map((): number[] | null => null)
  for (let f = 0; f < frames; f++) {
    const row: string[] = []
    for (const i of order) {
      const at = places.get(i)
      if (at) for (const v of at[f]) row.push(n(v))
      for (const v of (last[i] = zxy(turns[i][f], last[i]))) row.push(n(v))
    }
    out.push(row.join(" "))
  }
  return out.join("\n") + "\n"
}
/** Un giro como tres ángulos (Z, X, Y), en grados, lo más cerca que se pueda de los de antes. */
export function zxy([x, y, z, w]: Quat, near: readonly number[] | null): number[] {
  const s = Math.max(-1, Math.min(1, 2 * (y * z + w * x))), D = 180 / Math.PI
  let a: number, b = Math.asin(s) * D, c: number
  if (Math.abs(s) > 0.9999995) {
    // Mirando justo arriba o abajo, Z e Y son el mismo giro: se deja la Y como estaba
    c = near?.[2] ?? 0
    a = Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z)) * D - Math.sign(s) * c
  } else {
    a = Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z)) * D
    c = Math.atan2(-2 * (x * z - w * y), 1 - 2 * (x * x + y * y)) * D
  }
  if (!near) return [a, b, c]
  const by = (v: number, t: number): number => v + 360 * Math.round((t - v) / 360), one = [by(a, near[0]), by(b, near[1]), by(c, near[2])], two = [by(a + 180, near[0]), by(180 - b, near[1]), by(c + 180, near[2])], far = (l: number[]): number => l.reduce((m, v, i) => m + Math.abs(v - near[i]), 0)
  return far(two) < far(one) ? two : one
}
