// Limpiar y retocar claves: las de un objeto, un material o la escena (anim.keys), y las de un esqueleto (una captura de movimiento, algo importado, lo hecho
// con anim.key). Lo que se quita o se suaviza se mide de verdad: cuántos milímetros se aparta el punto que más, y cuándo.

import { type Vec3, boxValid, m4, r3, sig, v3 } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { cutTrack } from "../core/cut.ts"
import { type Arms, type Animated, type Motion, type Move, type Pace, type Play, FOREVER, type Take, type Track, type Value, applyTake, easeAt, startOf, eulerOf, isSeat, numbersOf, playsOf, quatOf, trackAt, valueFrom } from "../core/motion.ts"
import { nameOf, wayTo } from "../core/naming.ts"
import { flipped } from "../core/pace.ts"
import { type Rows, around, needed, smoothed, spikes } from "../core/retouch.ts"
import { partOf, stateAtTime, timeLength } from "../core/time.ts"
import { type Clip, type Key, type Pose, type Quat, qconj, qmul, qnorm, qrot, qslerp, sampleClip, sampleMorphs, evalPose, tall } from "../rig/rig.ts"
import { type Owner, calledOf, putMotion, thingOf } from "./animate.ts"
import { clipNames, noClip, ownerIn, tell, timelineOf, wholeBox } from "./motion.ts"

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const bad = (path: string, message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path, ...more }) }

// ------------------------------------------------------------------ unas claves como números

/** Las claves de un valor suelto. */
function rowsOf(what: string, k: Track, take: Take): Rows | null {
  const turns = what === "r" && !oneTurn(k), v = k.v.map((x) => (turns ? quatOf(x as readonly number[]) : numbersOf(what, x)))
  return v.every((x) => x && x.length === v[0]!.length) ? { t: k.t, v: v.map((x) => Float64Array.from(x!)), turns: turns ? [0] : [], loop: take.loop && !take.lap, duration: take.duration } : null
}
/** ¿Gira sobre un solo eje, los grados que sean? Entonces sus ángulos son números como otros. */
const oneTurn = (k: Track): boolean => k.v.every((r) => (r as readonly number[]).length === 3) && [0, 1, 2].filter((i) => k.v.some((r) => (r as readonly number[])[i] !== (k.v[0] as readonly number[])[i])).length <= 1
const back = (what: string, v: Float64Array, like: Value): Value => valueFrom(what, [...v], like)

type Slot = { readonly bone: string; readonly part: "q" | "t" | "s"; readonly at: number }
/** Las de un esqueleto: todos los huesos de cada postura, seguidos. */
function rowsIn(clip: Clip): { rows: Rows; slots: Slot[] } {
  const slots: Slot[] = [], turns: number[] = []
  let n = 0
  for (const bone of new Set(clip.keys.flatMap((k) => Object.keys(k.pose)))) for (const part of ["q", "t", "s"] as const) if (clip.keys.some((k) => k.pose[bone]?.[part] !== undefined)) { slots.push({ bone, part, at: n }); if (part === "q") turns.push(n); n += part === "q" ? 4 : part === "t" ? 3 : 1 }
  const v = clip.keys.map((k) => { const row = new Float64Array(n); for (const { bone, part, at } of slots) { const p = k.pose[bone]; if (part === "q") row.set(p?.q ?? [0, 0, 0, 1], at); else if (part === "t") row.set(p?.t ?? [0, 0, 0], at); else row[at] = p?.s ?? 1 } return row })
  return { rows: { t: clip.keys.map((k) => k.t), v, turns, loop: clip.loop, duration: clip.duration }, slots }
}
function poseOf(row: Float64Array, slots: readonly Slot[], like: Pose): Pose {
  const out: { [bone: string]: { q?: Quat; t?: Vec3; s?: number } } = {}
  for (const { bone, part, at } of slots) {
    if (like[bone]?.[part] === undefined && !(part === "q" ? Math.abs(row[at + 3]) < 1 - 1e-12 : part === "t" ? row[at] || row[at + 1] || row[at + 2] : row[at] !== 1)) continue
    out[bone] = { ...out[bone], ...(part === "q" ? { q: [...row.subarray(at, at + 4)] as Quat } : part === "t" ? { t: [...row.subarray(at, at + 3)] as Vec3 } : { s: row[at] }) }
  }
  return out
}

// ------------------------------------------------------------------ cuánto se nota

/** Los puntos de un esqueleto en una postura, en metros: los dos lados de cada hueso y uno aparte, que acusa si se retuerce. */
function marksOf(o: Obj, pose: Pose): Float64Array {
  const at = evalPose(o.rig!.bones, pose), n = at.head.length, out = new Float64Array(n * 9)
  for (let i = 0; i < n; i++) { const w = v3.dist(at.head[i], at.tail[i]) * 0.25; out.set(at.head[i], i * 9); out.set(at.tail[i], i * 9 + 3); out.set(v3.add(at.tail[i], v3.scale(qrot(at.q[i], [1, 0, 0]), w)), i * 9 + 6) }
  return out
}
const cornersOf = ({ min, max }: { min: Vec3; max: Vec3 }): Vec3[] => Array.from({ length: 8 }, (_, i) => [0, 1, 2].map((d) => ((i >> d) & 1 ? max : min)[d]) as Vec3)
const apart = (a: Float64Array, b: Float64Array): number => { let d = 0; for (let i = 0; i < a.length; i += 3) d = Math.max(d, (a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2); return Math.sqrt(d) }
/** Lo que más cambia el peso de un gesto. */
const changed = (a: ReturnType<typeof sampleMorphs>, b: ReturnType<typeof sampleMorphs>): number => Math.max(0, ...Object.entries(a).flatMap(([mesh, on]) => Object.entries(on).map(([k, v]) => Math.abs(v - (b[mesh]?.[k] ?? 0)))))
const angle = (a: Quat, b: Quat): number => { const d = qmul(qconj(a), b); return 2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3])) }
/** Lo que se aparta un valor de otro: en metros si es un sitio, un giro (de su punto más alejado) o un tamaño; si no, en partes de todo lo que cambia. */
function gapOf(what: string, size: number, k: Track): { off: (a: Value, b: Value) => number; metres: boolean } {
  // Por un solo eje, un número: metros, grados en la punta o tamaño
  if (isSeat(what) && what.length > 1) return { metres: true, off: (a, b) => Math.abs((a as number) - (b as number)) * (what[0] === "t" ? 1 : what[0] === "s" ? size : (size * Math.PI) / 180) }
  if (what === "t") return { metres: true, off: (a, b) => v3.dist(a as Vec3, b as Vec3) }
  if (what === "r") return { metres: true, off: (a, b) => angle(quatOf(a as readonly number[]), quatOf(b as readonly number[])) * size }
  if (what === "s") return { metres: true, off: (a, b) => Math.max(...(a as Vec3).map((x, i) => Math.abs(x - (b as Vec3)[i]))) * size }
  const all = k.v.flatMap((v) => [...(numbersOf(what, v) ?? [])]), range = Math.max(1e-12, Math.max(...all) - Math.min(...all))
  return { metres: false, off: (a, b) => { const A = numbersOf(what, a), B = numbersOf(what, b); return A && B ? Math.max(...A.map((x, i) => Math.abs(x - B[i]))) / range : a === b ? 0 : 1 } }
}

// ------------------------------------------------------------------ lo que se hace

type Ask = { simplify?: { error: number; share: number }; smooth?: number; from: number; to: number; insert?: number[]; bake?: number; close?: number; exaggerate?: number; reverse?: boolean; spikes?: boolean }
type Tally = { before: number; after: number; off: number; when: number; metres: boolean; fixed?: number }

/** A qué velocidad pasa una curva por un instante, para que con menos claves siga siendo la misma. */
const slopeAt = (at: (t: number) => Float64Array, t: number, lo: number, hi: number): Float64Array => { const h = Math.max(1e-5, (hi - lo) * 1e-4), a = Math.max(lo, t - h), b = Math.min(hi, t + h), p = at(a), q = at(b); return q.map((x, i) => (x - p[i]) / (b - a)) }

function retouchTrack(what: string, k: Track, take: Take, q: Ask, size: number): { track: Track; tally: Tally } {
  const rows = rowsOf(what, k, take), was = (t: number): Value => trackAt(what, k, { duration: take.duration, loop: false }, t) as Value, { off, metres } = gapOf(what, size, k), inside = (t: number): boolean => t >= q.from - 1e-9 && t <= q.to + 1e-9
  let track = k, fixed: number | undefined
  if (rows) {
    if (q.spikes) { const bad = spikes(rows, (a, b) => off(back(what, a, k.v[0]), back(what, b, k.v[0]))).filter((i) => inside(k.t[i])); fixed = bad.length; if (bad.length) track = { ...track, v: track.v.map((v, i) => (bad.includes(i) ? mid(what, track, i) : v)) } }
    if (q.smooth) { const now = rowsOf(what, track, take)!, out = smoothed(now, q.smooth, inside); track = { ...track, v: out.map((v, i) => (inside(track.t[i]) ? back(what, v, track.v[i]) : track.v[i])), ...(track.tan ? { tan: undefined } : {}), ...(track.arms ? { arms: undefined } : {}) } }
    if (q.exaggerate !== undefined) { const r = rowsOf(what, track, take)!, mean = averaged(r); track = { ...track, v: r.v.map((v, i) => (inside(r.t[i]) ? back(what, pushed(v, mean, r.turns, q.exaggerate!), track.v[i]) : track.v[i])) } }
  }
  const at = (x: Track) => (t: number): Value => trackAt(what, x, { duration: take.duration, loop: false }, t) as Value
  if (q.insert) track = cutIn(what, track, take, q.insert, off, metres ? 1e-4 : 1e-3)
  if (q.bake) {
    // Una por fotograma, en la curva que ya había; fuera de `range` todo sigue igual
    const a = Math.max(q.from, track.t[0]), b = Math.min(q.to, track.t[track.t.length - 1]), old = b > a ? cutTrack(what, track, take, [a, b]).track : track, v = at(track), times = b > a ? steps(a, b, q.bake) : []
    if (times.length) {
      const before = old.t.flatMap((t, i) => (t < a - 1e-6 ? [i] : [])), after = old.t.flatMap((t, i) => (t > b + 1e-6 ? [i] : [])), join = <T>(get: (i: number) => T, own: (t: number, n: number) => T): T[] => [...before.map(get), ...times.map(own), ...after.map(get)], edge = (n: number): number => (n === 0 ? old.t.findIndex((t) => Math.abs(t - a) <= 1e-6) : n === times.length - 1 ? old.t.findIndex((t) => Math.abs(t - b) <= 1e-6) : -1)
      const eases = join<Pace>((i) => easeAt(old, i), (_, n) => (n ? "linear" : easeAt(old, edge(0)))), arms = old.arms ? join<Arms | null>((i) => old.arms![i], (_, n) => { const x = old.arms![edge(n)]; return !x ? null : n === 0 ? (x.in ? { in: x.in } : null) : x.out ? { out: x.out } : null }) : null
      const { tan: _t, arms: _a, ...rest } = old, slope = (t: number): number[] => { const s = signed((x) => numsAt(what, v(x)), t, a, b, what === "r" && (v(t) as readonly number[]).length === 4 ? [0] : []); return [...s] }
      track = { ...rest, t: join((i) => old.t[i], (t) => t), v: join((i) => old.v[i], (t, n) => (edge(n) >= 0 ? old.v[edge(n)] : v(t))), ease: eases, ...(old.tan ? { tan: join((i) => old.tan![i], (t, n) => (edge(n) >= 0 ? old.tan![edge(n)] : [slope(t), slope(t)])) } : {}), ...(arms?.some(Boolean) ? { arms } : {}) }
    }
  }
  if (q.close && rows) { const v = at(track), from = take.duration - q.close, first = v(0); track = { ...track, v: track.v.map((x, i) => (track.t[i] > from ? blended(what, x, first, smooth((track.t[i] - from) / q.close!)) : x)) } }
  if (q.reverse) { const l = track.t.length, ease = Array.isArray(track.ease) ? (track.ease as readonly Pace[]) : null; track = { ...track, t: track.t.map((_, i) => take.duration - track.t[l - 1 - i]), v: [...track.v].reverse(), ease: ease ? [ease[0], ...ease.slice(1).reverse()].map(flipped) : flipped(track.ease as Pace), ...(track.tan ? { tan: track.tan.map((_, i) => { const [a, b] = track.tan![l - 1 - i]; return [b.map((x) => -x), a.map((x) => -x)] as const }) } : {}), ...(track.arms ? { arms: track.arms.map((_, i) => { const a = track.arms![l - 1 - i]; return a && { ...(a.out ? { in: [-a.out[0], ...a.out.slice(1)] } : {}), ...(a.in ? { out: [-a.in[0], ...a.in.slice(1)] } : {}) } }) } : {}) } }
  const before = k.t.length
  if (q.simplify && track.t.length > 2 && rowsOf(what, track, take)) {
    // Con la velocidad de la curva en cada clave que se queda, entre dos cabe mucho más que en línea recta
    const full = track, r = rowsOf(what, full, take)!, value = at(full), nums = (t: number): Float64Array => { const v = value(t); return Float64Array.from(r.turns.length ? quatOf(v as readonly number[]) : numbersOf(what, v)!) }, dense = (i: number, j: number): number => full.t[i] + (full.t[i + 1] - full.t[i]) * (j ? 0.6 : 0.25), truth = full.t.map((t, i) => (i + 1 < full.t.length ? [value(t), value(dense(i, 0)), value(dense(i, 1))] : [value(t)])), most = metres ? q.simplify.error : q.simplify.share
    const pins = full.t.flatMap((t, i) => (inside(t) && !(easeOf(full, i) === "step") ? [] : [i])), slopes = new Map<number, Float64Array>(), slope = (i: number): Float64Array => { let s = slopes.get(i); if (!s) { const lo = full.t[Math.max(0, i - 1)], hi = full.t[Math.min(full.t.length - 1, i + 1)]; slopes.set(i, (s = signed(nums, full.t[i], lo, hi, r.turns))) } return s }
    const made = (keep: readonly number[]): Track => {
      const v = keep.map((i) => (r.turns.length ? ([...r.v[i]] as Value) : full.v[i]))
      // Un cuaternión y su opuesto son el mismo giro: que cada uno vaya por el lado del anterior
      const tan = keep.map((i) => { const s = [...slope(i)]; return [s, s] as [number[], number[]] })
      if (r.turns.length) for (let i = 1; i < v.length; i++) if ((v[i] as number[]).reduce((n, x, c) => n + x * (v[i - 1] as number[])[c], 0) < 0) { v[i] = (v[i] as number[]).map((x) => -x); tan[i] = tan[i].map((s) => s.map((x) => -x)) as [number[], number[]] }
      return typeof full.v[0] === "string" ? { t: keep.map((i) => full.t[i]), v, ease: "flow" } : { t: keep.map((i) => full.t[i]), v, ease: "linear", tan, ...(full.whole ? { whole: true as const } : {}) }
    }
    let keep = needed(full.t.length, most, (list, from, to, out, fine) => {
      const near = around(list, from, to), x = at(made(near)), on = new Set(near)
      for (let i = from; i <= to; i++) out[i] = on.has(i) ? 0 : off(x(full.t[i]), truth[i][0])
      if (fine) for (let i = from; i < to; i++) { const k = on.has(i) ? i + 1 : i; for (let j = 0; j < 2; j++) out[k] = Math.max(out[k], off(x(dense(i, j)), truth[i][j + 1])) }
    }, pins)
    keep = surely(full.t, keep, most, (list) => { const x = at(made(list)); return (t) => off(x(t), value(t)) })
    if (keep.length < full.t.length) track = made(keep)
    if (track !== full && typeof full.v[0] !== "string") {
      // Entre dos claves de antes seguidas, una curva se aparta de la recta que había y ya no queda ninguna que poner: ahí, la recta
      const x = at(track), n = keep.length, sharp = keep.slice(1).map((j, i) => j === keep[i] + 1 && [0.2, 0.35, 0.5, 0.65, 0.8].some((u) => { const t = full.t[keep[i]] + (full.t[j] - full.t[keep[i]]) * u; return off(x(t), value(t)) > most }))
      if (r.turns.length && sharp.some(Boolean)) {
        const v = track.v as readonly (readonly number[])[], chord = (i: number): number[] => v[i].map((a, c) => (v[i + 1][c] - a) / (full.t[keep[i + 1]] - full.t[keep[i]]))
        track = { ...track, tan: track.tan!.map(([a, b], i) => [i && sharp[i - 1] ? chord(i - 1) : a, i < n - 1 && sharp[i] ? chord(i) : b] as const) }
      }
      else if (sharp.some(Boolean)) {
        const arm = (i: number, h: number): number[] => [h / 3, ...[...slope(keep[i])].map((s) => (s * h) / 3)], { tan: _t, ...rest } = track
        track = { ...rest, arms: keep.map((_, i) => { const a = i && !sharp[i - 1] ? arm(i, full.t[keep[i - 1]] - full.t[keep[i]]) : null, b = i < n - 1 && !sharp[i] ? arm(i, full.t[keep[i + 1]] - full.t[keep[i]]) : null; return a || b ? { ...(a ? { in: a } : {}), ...(b ? { out: b } : {}) } : null }) }
      }
    }
  }
  const now = at(track), [dmax, when] = worst(q.reverse ? [] : grid(k.t), (t) => off(now(t), was(t)))
  return { track, tally: { before, after: track.t.length, off: dmax, when, metres, ...(fixed !== undefined ? { fixed } : {}) } }
}
const easeOf = (k: Track, i: number): unknown => (Array.isArray(k.ease) ? (k.ease as unknown[])[i] : k.ease)
const dedup = (l: number[]): number[] => [...new Set(l)].sort((a, b) => a - b)
const steps = (from: number, to: number, fps: number): number[] => { const n = Math.max(1, Math.round((to - from) * fps)); return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n) }
/**
 * Al acabar de quitar se mira más de cerca, en otros cuatro sitios entre cada dos claves de las de antes: donde aún se pase de lo pedido vuelve la clave que haga
 * falta. `gap(quedan)` da cuánto se aparta en un instante.
 */
const CLOSE = [0.12, 0.38, 0.5, 0.83]
function surely(t: readonly number[], keep: number[], most: number, gap: (keep: readonly number[]) => (t: number) => number): number[] {
  // Una clave nueva cambia su hueco y los dos de cada lado: los demás ya se han mirado
  let fresh: ReadonlySet<number> | null = null
  for (let round = 0; round < 24 && keep.length < t.length; round++) {
    const far = gap(keep), on = new Set(keep), add = new Set<number>()
    for (let k = 0; k + 1 < keep.length; k++) {
      if (fresh && ![-1, 0, 1, 2].some((d) => fresh!.has(keep[k + d]))) continue
      let worst = most, at = -1
      for (let i = keep[k]; i < keep[k + 1]; i++) for (const u of CLOSE) { const d = far(t[i] + (t[i + 1] - t[i]) * u); if (d > worst) (worst = d), (at = i + u) }
      if (at < 0) continue
      // La clave libre más cercana a donde más se aparta; si no queda ninguna en ese hueco, una de los huecos de al lado
      const free = (i: number): boolean => i > 0 && i < t.length - 1 && !on.has(i) && !add.has(i)
      for (let d = 0; d < t.length; d++) { const hit = [Math.round(at) + d, Math.round(at) - d].find(free); if (hit !== undefined) { if (d <= Math.max(2, keep[k + 1] - keep[k])) add.add(hit); break } }
    }
    if (!add.size) break
    keep = [...keep, ...add].sort((a, b) => a - b)
    fresh = add
  }
  return keep
}
const numsAt = (what: string, v: Value): Float64Array => Float64Array.from(numbersOf(what, v) ?? [0])
/**
 * Un giro sobre varios ejes que pasa por sus claves sin pararse, con otras en medio: cada clave dice a cuánto pasa, así que la nueva no cambia a las de al
 * lado, y donde aún se note lleva alguna más. null si no se puede escribir así.
 */
function cutTurn(k: Track, own: { duration: number; loop: boolean }, times: readonly number[], off: (a: Value, b: Value) => number, most: number): Track | null {
  const n = k.t.length, from = k.t[0], to = k.t[n - 1]
  if (k.tan || k.arms || n < 2 || !k.t.every((_, i) => !i || easeAt(k, i) === "flow") || (own.loop && (from > 1e-6 || to < own.duration - 1e-6))) return null
  const was = (t: number): Value => trackAt("r", k, own, t) as Value, q = (t: number): Quat => quatOf(was(t) as readonly number[]), like = (x: Quat, y: Quat): Quat => (x[0] * y[0] + x[1] * y[1] + x[2] * y[2] + x[3] * y[3] < 0 ? (x.map((v) => -v) as Quat) : x)
  // A cuánto pasa, mirando solo hacia un lado: en una clave puede llegar y salir distinto
  const pace = (t: number, way: number, here: Quat): number[] => { const h = 1e-4 * way, a = like(q(t + h), here), b = like(q(t + 2 * h), here); return here.map((v, i) => (4 * a[i] - 3 * v - b[i]) / (2 * h)) }
  let all = dedup([...k.t, ...times.filter((t) => t > from && t < to && k.t.every((x) => Math.abs(x - t) > 1e-6))])
  for (let round = 0; ; round++) {
    let last: Quat | null = null
    const v = all.map((t) => (last = last ? like(q(t), last) : q(t))), tan = all.map((t, i) => [t > from ? pace(t, -1, v[i]) : [0, 0, 0, 0], t < to ? pace(t, 1, v[i]) : [0, 0, 0, 0]] as [number[], number[]])
    const track: Track = { t: all, v, ease: "linear", tan, ...(k.whole ? { whole: true as const } : {}) }, more = all.slice(1).flatMap((t, i) => { const a = all[i]; return [0.25, 0.5, 0.75].some((u) => off(trackAt("r", track, own, a + (t - a) * u) as Value, was(a + (t - a) * u)) > most) ? [(a + t) / 2] : [] })
    if (!more.length || round > 5) return track
    all = dedup([...all, ...more])
  }
}
/** Claves de más en una curva suelta, sin que cambie. */
function cutIn(what: string, k: Track, take: Take, times: readonly number[], off: (a: Value, b: Value) => number, most: number): Track {
  const own = { duration: take.duration, loop: take.loop && !take.lap }, was = (t: number): Value => trackAt(what, k, own, t) as Value
  if (what === "r" && cutTrack(what, k, take, times).loose.length) { const made = cutTurn(k, own, times, off, most); if (made) return made }
  let all = [...times]
  for (let round = 0; ; round++) {
    const { track, loose } = cutTrack(what, k, take, all)
    if (!loose.length || round > 6 || all.length > times.length + 60) return track
    const more = track.t.slice(1).flatMap((t, i) => { const a = track.t[i], d = Math.max(...[0.25, 0.5, 0.75].map((u) => { const x = a + (t - a) * u; return off(trackAt(what, track, own, x) as Value, was(x)) })); return d > most ? [(a + t) / 2] : [] })
    if (!more.length) return track
    all = [...all, ...more]
  }
}
/** Lo que gira un cuaternión, en radianes alrededor de un eje, y al revés. */
const turning = (q: Quat): Vec3 => { const l = Math.hypot(q[0], q[1], q[2]), k = l < 1e-12 ? 0 : ((q[3] < 0 ? -1 : 1) * 2 * Math.atan2(l, Math.abs(q[3]))) / l; return [q[0] * k, q[1] * k, q[2] * k] }
const turned = (v: Vec3): Quat => { const l = v3.len(v), k = l < 1e-12 ? 0.5 : Math.sin(l / 2) / l; return [v[0] * k, v[1] * k, v[2] * k, Math.cos(l / 2)] }
/** A cuánto hay que pasar por una clave pegada a otra para que hacia el lado largo se vaya a `want`, si por ahí la recta va a `chord` (rig.ts saca la velocidad de las dos). */
const needs = (want: number, chord: number, near: number, long: number): number => { const w0 = 2 * long + near, w1 = long + 2 * near, d = (w0 + w1) / want - w1 / chord; return want * chord > 0 && want * d > 0 ? w0 / d : want }
/**
 * Lo mismo en un esqueleto. Donde va a velocidad constante o salta, la postura partida es exacta. Donde pasa sin pararse, la velocidad sale de las claves de al
 * lado, que ya no serían las mismas: la nueva lleva pegada otra a cada lado, a dos décimas de milésima, que dicen a cuánto iba. Y si aún se nota, alguna más.
 */
function cutClip(clip: Clip, times: readonly number[], off: (a: Pose, b: Pose) => number, most: number): Clip {
  const E = 2e-4, faces = clip.keys.some((k) => k.morphs), at = (t: number): Pose => sampleClip(clip, t), n = clip.keys.length, ends = clip.loop || !n ? null : [clip.keys[0].t, clip.keys[n - 1].t], keys: Key[] = [...clip.keys]
  const put = (t: number, pose = at(t), ease?: Key["ease"]): boolean => {
    if (t < 0 || t > clip.duration || keys.some((k) => Math.abs(k.t - t) < 1e-6)) return false
    const j = keys.findIndex((k) => k.t > t), next = keys[j < 0 ? 0 : j], prev = keys[j < 0 ? keys.length - 1 : j - 1], out = ends && (t < ends[0] || t > ends[1]), step = next.ease === "step" && !out
    if (next.ease === "smooth" && !out) keys[keys.indexOf(next)] = { ...next, ease: "flow" }
    keys.splice(j < 0 ? keys.length : j, 0, { t, ease: ease ?? (step ? "step" : next.ease === "linear" || out ? "linear" : "flow"), pose: step && prev ? prev.pose : pose, ...(faces ? { morphs: sampleMorphs(clip, t) } : {}), ...(prev?.pins && String(prev.pins) === String(next.pins ?? "") ? { pins: prev.pins } : {}) })
    return true
  }
  const soft = (t: number): boolean => { const j = clip.keys.findIndex((k) => k.t > t), next = clip.keys[j < 0 ? 0 : j]; return next.ease !== "linear" && next.ease !== "step" && !(ends && (t <= ends[0] || t >= ends[1])) }, spots = dedup([...times]).filter((t) => !clip.keys.some((k) => Math.abs(k.t - t) < 1e-6)), curved = spots.filter(soft)
  for (const t of spots) put(t)
  // Las que llevan otra pegada: las nuevas y las dos entre las que caen, si su velocidad ha cambiado
  const beside = curved.flatMap((t) => { const j = clip.keys.findIndex((k) => k.t > t); return [clip.keys[(j < 0 ? n : j) - 1].t, clip.keys[j < 0 ? 0 : j].t] })
  const pinned = (t: number): void => {
    const i = keys.findIndex((k) => Math.abs(k.t - t) < 1e-6), here = keys[i], todo: { t: number; pose: Pose }[] = []
    for (const side of [-1, 1]) {
      const far = keys[i + side], long = far ? Math.abs(far.t - t) - E : 0
      if (!far || long < 4 * E || (side < 0 ? here : far).ease !== "flow") continue
      const h = 2e-5, a = at(t + side * E), b = at(t + side * (E + h)), pose: { [bone: string]: Pose[string] } = {}
      for (const name of new Set([...Object.keys(here.pose), ...Object.keys(far.pose)])) {
        const p = here.pose[name] ?? {}, f = far.pose[name] ?? {}, x = a[name] ?? {}, y = b[name] ?? {}, I: Quat = [0, 0, 0, 1], own: { q?: Quat; t?: Vec3; s?: number } = {}
        if (p.q || f.q) { const want = turning(qmul(qconj(x.q ?? I), y.q ?? I)), chord = turning(qmul(qconj(p.q ?? I), f.q ?? I)), d = want.map((v, c) => needs(v / h, chord[c] / long, E, long) * E) as Vec3; own.q = qnorm(qmul(p.q ?? I, turned(d))) }
        const go = (p: number, f: number, x: number, y: number): number => p + needs((y - x) / h, (f - p) / long, E, long) * E
        if (p.t || f.t) own.t = [0, 1, 2].map((c) => go(p.t?.[c] ?? 0, f.t?.[c] ?? 0, x.t?.[c] ?? 0, y.t?.[c] ?? 0)) as Vec3
        if (p.s !== undefined || f.s !== undefined) own.s = go(p.s ?? 1, f.s ?? 1, x.s ?? 1, y.s ?? 1)
        pose[name] = own
      }
      todo.push({ t: t + side * E, pose })
    }
    for (const x of todo) put(x.t, x.pose, "flow")
  }
  const now = (): Clip => ({ ...clip, keys: [...keys] }), wrong = (t: number, c: Clip): boolean => [-0.02, 0.02].some((d) => t + d >= 0 && t + d <= clip.duration && off(sampleClip(c, t + d), at(t + d)) > most / 4)
  for (const t of curved) pinned(t)
  const c = now()
  for (const t of dedup(beside)) if (wrong(t, c)) pinned(t)
  for (let round = 0; round < 5 && keys.length < n + 9 * times.length + 20; round++) {
    const next = now(), more = next.keys.slice(1).flatMap((k, i) => { const a = next.keys[i].t, h = k.t - a; return h > 0.02 && k.ease !== "step" && Math.max(...[0.2, 0.5, 0.8].map((u) => off(sampleClip(next, a + h * u), at(a + h * u)))) > most ? [a + h / 2] : [] })
    if (!more.length) break
    for (const t of more) put(t)
  }
  return now()
}
/** Las claves y cuatro sitios entre cada dos. */
const grid = (t: readonly number[]): number[] => t.flatMap((x, i) => (i + 1 < t.length ? [0, 0.25, 0.375, 0.5, 0.75].map((u) => x + (t[i + 1] - x) * u) : [x]))
function worst(times: readonly number[], off: (t: number) => number): [number, number] { let d = 0, when = 0; for (const t of times) { const x = off(t); if (x > d) (d = x), (when = t) } return [d, when] }
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** La velocidad de una curva en un sitio, contando que un giro puede venir escrito por su otro lado. */
function signed(at: (t: number) => Float64Array, t: number, lo: number, hi: number, turns: readonly number[]): Float64Array {
  if (!turns.length) return slopeAt(at, t, lo, hi)
  const own = at(t)
  return slopeAt((x) => { const v = at(x); return own.reduce((n, y, i) => n + y * v[i], 0) < 0 ? v.map((y) => -y) : v }, t, lo, hi)
}
/** Lo de en medio de las dos claves de al lado. */
function mid(what: string, k: Track, i: number): Value { const a = k.v[i - 1], b = k.v[i + 1], u = (k.t[i] - k.t[i - 1]) / (k.t[i + 1] - k.t[i - 1]); return blended(what, a, b, u) }
function blended(what: string, a: Value, b: Value, u: number): Value {
  if (what === "r") return (a as readonly number[]).length === 3 && (b as readonly number[]).length === 3 && [0, 1, 2].filter((i) => (a as Vec3)[i] !== (b as Vec3)[i]).length <= 1 ? (a as Vec3).map((x, i) => x + ((b as Vec3)[i] - x) * u) : eulerOf(qslerp(quatOf(a as readonly number[]), quatOf(b as readonly number[]), u))
  const A = numbersOf(what, a), B = numbersOf(what, b)
  return A && B ? back(what, Float64Array.from(A, (x, i) => x + (B[i] - x) * u), a) : a
}
/** La media de unas claves, por lo que dura cada una. */
function averaged({ t, v, turns }: Rows): Float64Array {
  const out = new Float64Array(v[0].length)
  let all = 0
  v.forEach((x, i) => { const w = ((t[i + 1] ?? t[i]) - (t[i - 1] ?? t[i])) / 2 || 1e-9; all += w; for (let j = 0; j < out.length; j++) { const o = turns.find((o) => j >= o && j < o + 4), s = o !== undefined && [0, 1, 2, 3].reduce((n, c) => n + x[o + c] * v[0][o + c], 0) < 0 ? -1 : 1; out[j] += x[j] * w * s } })
  for (let j = 0; j < out.length; j++) out[j] /= all
  for (const o of turns) out.set(qnorm([...out.subarray(o, o + 4)] as Quat), o)
  return out
}
/** Más lejos (o más cerca) de la media: lo mismo, más marcado. */
function pushed(v: Float64Array, mean: Float64Array, turns: readonly number[], k: number): Float64Array {
  const out = v.map((x, i) => mean[i] + (x - mean[i]) * k)
  for (const o of turns) { const m = [...mean.subarray(o, o + 4)] as Quat, d = qmul(qconj(m), [...v.subarray(o, o + 4)] as Quat), s = d[3] < 0 ? -1 : 1, l = Math.hypot(d[0], d[1], d[2]), a = 2 * Math.atan2(l, Math.abs(d[3])) * k; out.set(l < 1e-12 ? m : qmul(m, [...([0, 1, 2].map((c) => (d[c] * s * Math.sin(a / 2)) / l) as Vec3), Math.cos(a / 2)] as Quat), o) }
  return out
}

/**
 * Al pasar sin pararse, la primera clave arranca de parado y la última frena. Si lo que hay ya venía andando, una clave pegada a cada punta, una milésima
 * después, dice a qué velocidad iba: el tirón cabe en esa milésima.
 */
function running(clip: Clip, most: number, o: Obj): Clip {
  const { keys } = clip, n = keys.length, once = { ...clip, loop: false }
  if (clip.loop) return clip
  const beside = (i: number, j: number): Key[] => {
    const a = keys[i], b = keys[j], gap = Math.abs(b.t - a.t), t = (a.t + b.t) / 2, still: Clip = { ...once, keys: [i < j ? a : b, i < j ? b : a].map((k) => ({ ...k, ease: "smooth" as const })) }, at = a.t + Math.sign(b.t - a.t) * Math.min(1e-3, gap / 8)
    const off = Math.max(...[0.25, 0.75].map((u) => { const x = Math.min(a.t, b.t) + gap * u; return apart(marksOf(o, sampleClip(once, x)), marksOf(o, sampleClip(still, x))) }))
    return keys[Math.max(i, j)].ease !== "step" && off > most / 2 && Math.abs(t - at) > 1e-9 ? [{ t: at, ease: "flow", pose: sampleClip(once, at), ...(a.morphs ? { morphs: sampleMorphs(once, at) } : {}) }] : []
  }
  return { ...clip, keys: [keys[0], ...beside(0, 1), ...keys.slice(1, n - 1), ...beside(n - 1, n - 2), keys[n - 1]] }
}

function retouchClip(o: Obj, clip: Clip, q: Ask, bones: ReadonlySet<string> | null, metre: number): { clip: Clip; tally: Tally } {
  const inside = (t: number): boolean => t >= q.from - 1e-9 && t <= q.to + 1e-9, was = clip, before = clip.keys.length, once = (c: Clip): Clip => ({ ...c, loop: false }), of = (slots: readonly Slot[]) => (j: number): boolean => !bones || bones.has(slots.findLast((s) => s.at <= j)!.bone)
  let fixed: number | undefined
  const put = (c: Clip, rows: readonly Float64Array[], slots: readonly Slot[]): Clip => ({ ...c, keys: c.keys.map((k, i) => ({ ...k, pose: poseOf(rows[i], slots, k.pose) })) })
  if (q.spikes) {
    const { rows, slots } = rowsIn(clip), mine = of(slots), out = rows.v.map((v) => v.slice())
    fixed = 0
    // Hueso a hueso: el dato que se va es de uno, no de la postura entera
    for (const s of slots) if (mine(s.at)) {
      const n = s.part === "q" ? 4 : s.part === "t" ? 3 : 1, one: Rows = { ...rows, v: rows.v.map((v) => v.slice(s.at, s.at + n)), turns: s.part === "q" ? [0] : [] }
      for (const i of spikes(one, (a, b) => (n === 4 ? angle([...a] as Quat, [...b] as Quat) : Math.hypot(...a.map((x, j) => x - b[j]))))) if (inside(rows.t[i])) { const a = one.v[i - 1], b = one.v[i + 1], u = (rows.t[i] - rows.t[i - 1]) / (rows.t[i + 1] - rows.t[i - 1]); out[i].set(n === 4 ? qslerp([...a] as Quat, [...b] as Quat, u) : a.map((x, j) => x + (b[j] - x) * u), s.at); fixed++ }
    }
    clip = put(clip, out, slots)
  }
  if (q.smooth) { const { rows, slots } = rowsIn(clip); clip = put(clip, smoothed(rows, q.smooth, inside, of(slots)), slots) }
  if (q.exaggerate !== undefined) { const { rows, slots } = rowsIn(clip), mean = averaged(rows), mine = of(slots); clip = put(clip, rows.v.map((v, i) => { if (!inside(rows.t[i])) return v; const p = pushed(v, mean, rows.turns, q.exaggerate!); return v.map((x, j) => (mine(j) ? p[j] : x)) }), slots) }
  if (q.bake) {
    const old = clip, t0 = old.keys[0].t, t1 = old.keys[old.keys.length - 1].t, times = dedup([...old.keys.map((k) => k.t).filter((t) => !inside(t)), ...steps(Math.max(q.from, t0), Math.min(q.to, t1), q.bake)])
    clip = { ...old, keys: times.map((t): Key => old.keys.find((k) => Math.abs(k.t - t) < 1e-6) ?? { t, ease: "linear", pose: sampleClip(once(old), t), ...(old.keys.some((k) => k.morphs) ? { morphs: sampleMorphs(once(old), t) } : {}) }).map((k, i, l) => (i && inside(k.t) && inside(l[i - 1].t) ? { ...k, ease: "linear" as const } : k)) }
  }
  if (q.insert) clip = cutClip(clip, q.insert, (a, b) => apart(marksOf(o, a), marksOf(o, b)), 1e-3 * tall(o.rig!))
  if (q.close) { const from = clip.duration - q.close, { rows, slots } = rowsIn(clip); clip = put(clip, rows.v.map((v, i) => { const u = smooth((rows.t[i] - from) / q.close!); if (!u) return v; const out = v.map((x, j) => x + (rows.v[0][j] - x) * u); for (const o of rows.turns) out.set(qslerp([...v.subarray(o, o + 4)] as Quat, [...rows.v[0].subarray(o, o + 4)] as Quat, u), o); return out }), slots) }
  if (q.reverse) clip = { ...clip, keys: clip.keys.flatMap((_, i, l): Key[] => {
    const k = l[l.length - 1 - i], from = l[(l.length - i) % l.length], t = clip.duration - k.t
    // Un salto al llegar es, del revés, un salto nada más salir: la postura a la que salta, pegada a la de antes, y ahí se queda
    return from.ease === "step" && i ? [{ ...k, t: Math.min(t, clip.duration - from.t + 1e-4), ease: "step" }, { ...k, t, ease: "linear" }] : [{ ...k, t, ease: from.ease }]
  }) }
  if (q.simplify && clip.keys.length > 2) {
    const full = running(clip, q.simplify.error / metre, o), edged = new Set(full.keys.filter((k) => !clip.keys.includes(k))), marks = full.keys.map((k) => marksOf(o, k.pose)), faces = full.keys.some((k) => k.morphs), gestures = faces ? full.keys.map((k) => sampleMorphs(once(full), k.t)) : [], pins = full.keys.flatMap((k, i, l) => (inside(k.t) && !edged.has(k) && k.ease !== "step" && l[i + 1]?.ease !== "step" && String(k.pins ?? "") === String(l[i - 1]?.pins ?? "") ? [] : [i]))
    const made = (keep: readonly number[]): Clip => ({ ...full, keys: keep.map((i) => ({ ...full.keys[i], ease: full.keys[i].ease === "step" ? "step" : "flow" })) })
    // También entre las claves de antes, a un cuarto y a algo más de la mitad: ahí es donde una curva se separa sin que se vea en ellas
    const between = full.keys.slice(1).map((k, i) => [0.25, 0.6].map((u) => { const t = full.keys[i].t + (k.t - full.keys[i].t) * u; return { t, at: marksOf(o, sampleClip(once(clip), t)) } }))
    let keep = needed(full.keys.length, q.simplify.error / metre, (list, from, to, out, fine) => {
      const near = around(list, from, to), c = once(made(near)), on = new Set(near)
      for (let i = from; i <= to; i++) out[i] = on.has(i) ? 0 : apart(marks[i], marksOf(o, sampleClip(c, full.keys[i].t)))
      // Los gestos de la cara no son metros: lo que cambia un peso, en la misma escala
      if (faces) for (let i = from; i <= to; i++) if (!on.has(i)) out[i] = Math.max(out[i], (changed(gestures[i], sampleMorphs(c, full.keys[i].t)) / (4 * q.simplify!.share || 1e-9)) * (q.simplify!.error / metre))
      if (fine) for (let i = from; i < to; i++) {
        const k = on.has(i) ? i + 1 : i
        for (const b of between[i]) out[k] = Math.max(out[k], apart(b.at, marksOf(o, sampleClip(c, b.t))))
      }
    }, pins)
    const T = full.keys.map((k) => k.t), seen = new Map<number, Float64Array>(), truth = (t: number): Float64Array => { let m = seen.get(t); if (!m) seen.set(t, (m = marksOf(o, sampleClip(once(clip), t)))); return m }
    keep = surely(T, keep, q.simplify.error / metre, (list) => { const c = once(made(list)); return (t) => apart(truth(t), marksOf(o, sampleClip(c, t))) })
    if (keep.length < clip.keys.length) clip = made(keep)
  }
  const [d, when] = worst(q.reverse ? [] : grid(was.keys.map((k) => k.t)), (t) => apart(marksOf(o, sampleClip(once(was), t)), marksOf(o, sampleClip(once(clip), t))))
  return { clip, tally: { before, after: clip.keys.length, off: d * metre, when, metres: true, ...(fixed !== undefined ? { fixed } : {}) } }
}

defineOp({
  name: "anim.edit",
  label: "Retocar claves",
  summary:
    "Retoca de una vez las claves de una animación: `simplify` deja las que hacen falta con un error máximo en metros, `smooth` quita el temblor de una captura de movimiento, `spikes` sus pinchazos, `exaggerate` marca más el gesto, `close` hace que el final case con el principio para repetirla, `reverse` le da la vuelta, `bake` pone una clave por fotograma. Vale para lo hecho con anim.keys y para las animaciones de un esqueleto (también las importadas). Y en el tiempo, para una animación, un movimiento o todo lo que haga algo: `shift` lo adelanta o retrasa, `stretch` lo hace durar más o menos. Con `into` lo deja en una copia. Dice cuántas claves quedan y cuántos milímetros se ha apartado el punto que más.",
  params: {
    target: S.ref('Objeto o esqueleto, o "scene".', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    clip: S.str("Qué animación. Si solo tiene una, no hace falta decirlo.", { optional: true }),
    move: S.words("En vez de una animación: movimientos de anim.tween, anim.path… por su nombre (solo `shift`, `stretch` y `reverse`).", { optional: true }),
    values: S.words("Solo estos valores: \"position\", \"rotation\", \"bevel.width\".", { optional: true }),
    bones: S.words("De un esqueleto: solo estos huesos (al suavizar, exagerar o quitar pinchazos).", { optional: true }),
    range: S.vec2("Solo las claves entre estos dos segundos de la animación.", { optional: true }),
    simplify: S.any("Quita claves mientras ningún punto se aparte más de esto, en metros (0.002, dos milímetros). O { error, share }: `share` es lo mismo para lo que no son metros, en partes de lo que cambia (0.005).", { optional: true }),
    smooth: S.any("Quita el temblor: segundos que abarca (0.05 suave, 0.2 mucho), o { hz: 5 }: se va lo que vaya y venga más deprisa que eso.", { optional: true }),
    spikes: S.bool("Quita los pinchazos: claves sueltas que se van muy lejos y vuelven.", { default: false }),
    exaggerate: S.num("Aparta cada clave de la postura media: 1.3 lo marca más, 0.7 menos.", { optional: true, min: 0, max: 5 }),
    close: S.num("En los últimos tantos segundos vuelve a como empieza: así se repite sin salto.", { optional: true, min: 0 }),
    reverse: S.bool("Del revés: empieza por el final.", { default: false }),
    bake: S.num("Una clave por fotograma, a tantos por segundo.", { optional: true, min: 1, max: 240 }),
    insert: S.any("Pone claves en estos segundos sin que cambie nada: para retocarlas después.", { optional: true }),
    stretch: S.num("Dura tantas veces lo que duraba: 2, el doble; 0.5, la mitad.", { optional: true, min: 0.001, max: 1000 }),
    shift: S.num("Segundos que se retrasa (o se adelanta, en negativo) cuándo ocurre en la escena.", { optional: true }),
    into: S.str("Déjalo en una animación nueva con este nombre, sin tocar la de antes.", { optional: true }),
  },
  examples: [{ target: "esqueleto", clip: "captura", spikes: true, smooth: 0.06, simplify: 0.003 }, { target: "pelota", simplify: 0.001 }, { target: "esqueleto", clip: "andar", close: 0.3 }, { target: "puerta", move: "girar", shift: 1.5 }, { target: "coche", stretch: 1.5 }],
  run(tx, p, given) {
    const w = ownerIn(tx, p), thing = thingOf(tx, w), o = thing as Obj, shapes = ["simplify", "smooth", "exaggerate", "close", "bake", "insert"].filter((k) => p[k] !== undefined).concat(["spikes", "reverse"].filter((k) => p[k])), times = ["shift", "stretch"].filter((k) => p[k] !== undefined)
    if (!shapes.length && !times.length) return bad("simplify", "Di qué se retoca: simplify, smooth, spikes, exaggerate, close, reverse, bake, insert, shift o stretch.", { example: { op: "anim.edit", target: p.target ?? "pelota", simplify: 0.002 } })
    // Sin animaciones con nombre, dar la vuelta es cosa de sus movimientos
    if (p.move !== undefined || (!given.has("clip") && (!shapes.length || (!clipNames(thing).length && shapes.every((k) => k === "reverse") && thing.motion?.moves?.length)))) return timing(tx, w, p, shapes)
    const names = clipNames(thing), name: string = p.clip ?? (names.length === 1 ? names[0] : names.length ? bad("clip", `${calledOf(w)} tiene varias animaciones: di cuál con \`clip\`.`, { hint: `Tiene: ${names.join(", ")}.` }) : noClip(o, "movimiento"))
    if (!names.includes(name)) noClip(o, name)
    const clip = o.rig?.clips[name], take = thing.motion?.clips?.[name], long = Math.max(clip?.duration ?? 0, take?.duration ?? 0), [from, to] = (p.range as [number, number] | undefined) ?? [0, long]
    if (!(to > from) || from < 0) bad("range", "`range` son dos segundos de la animación, de menos a más.", { received: p.range })
    if (p.bones) { const all = o.rig?.bones.map((b) => b.name) ?? [], lost = (p.bones as string[]).find((b) => !all.includes(b)); if (lost) throw new KultureError("not_found", `${calledOf(w)} no tiene ningún hueso "${lost}".`, { path: "bones", hint: `Huesos: ${all.join(", ") || "(ninguno)"}.${suggest(lost, all)}` }) }
    const hz = (p.smooth as { hz?: unknown } | undefined)?.hz, sigma = p.smooth === undefined ? undefined : num(p.smooth) ? p.smooth / 2 : num(hz) && hz > 0 ? Math.sqrt(Math.LN2) / (2 * Math.PI * hz) : bad("smooth", "`smooth` son segundos, o { hz }.", { received: p.smooth, example: { smooth: 0.08 } })
    if (sigma !== undefined && !(sigma >= 0)) bad("smooth", "`smooth` son segundos, desde 0.", { received: p.smooth })
    const s = p.simplify === undefined ? undefined : num(p.simplify) ? { error: p.simplify, share: 0.005 } : p.simplify === true ? { error: 0.002, share: 0.005 } : p.simplify && typeof p.simplify === "object" ? { error: p.simplify.error ?? 0.002, share: p.simplify.share ?? 0.005 } : bad("simplify", "`simplify` son metros, o { error, share }.", { received: p.simplify, example: { simplify: 0.002 } })
    if (s && !(num(s.error) && s.error >= 0 && num(s.share) && s.share >= 0)) bad("simplify", "`simplify` son metros, desde 0.", { received: p.simplify })
    if (p.close !== undefined && p.close >= long) bad("close", `La animación dura ${r3(long)} s: \`close\` es solo su final.`)
    const insert = p.insert === undefined ? undefined : ([p.insert].flat() as unknown[])
    if (insert && !insert.every((t) => num(t) && t >= 0 && t <= long)) bad("insert", `\`insert\` son segundos de la animación, de 0 a ${r3(long)}.`, { received: p.insert })
    const q: Ask = { from, to, ...(s ? { simplify: s } : {}), ...(sigma ? { smooth: sigma } : {}), ...(p.spikes ? { spikes: true } : {}), ...(p.exaggerate !== undefined ? { exaggerate: p.exaggerate } : {}), ...(p.close ? { close: p.close } : {}), ...(p.reverse ? { reverse: true } : {}), ...(p.bake ? { bake: p.bake } : {}), ...(insert ? { insert: insert as number[] } : {}) }
    const out: Record<string, unknown> = {}, target: string = p.into ?? name
    if (p.into !== undefined && names.includes(p.into) && p.into !== name) throw new KultureError("duplicate", `${calledOf(w)} ya tiene una animación «${p.into}».`, { path: "into", hint: "Otro nombre, o quítala antes con anim.delete." })
    if (clip && !p.values) {
      if (!clip.keys.length) throw new KultureError("no_effect", `«${name}» no tiene claves todavía.`)
      const metre = v3.len(m4.dir(worldMatrix(tx.state, o), [0, 0, 1])) || 1, r = retouchClip(o, clip, q, p.bones ? new Set(p.bones) : null, metre), done = scaled(r.clip, p.stretch ?? 1)
      tx.update(o.id, { rig: { ...o.rig!, clips: { ...o.rig!.clips, [target]: done } } })
      Object.assign(out, tallied(r.tally), q.simplify && r.tally.off > q.simplify.error * 1.05 && !q.exaggerate && !q.close && !q.smooth && !q.spikes && !q.reverse ? { note: `Se pedían ${sig(q.simplify.error * 1000)} mm y en algún punto llega a ${sig(r.tally.off * 1000)}: ahí ya están todas las claves de antes, y pasar por ellas sin pararse no es lo mismo que ir en línea recta de una a otra.` } : r.tally.off > 0.02 * tall(o.rig!) * metre && !q.exaggerate && !q.close ? { note: "Se aparta bastante: mírala con look { anim: { clip } } antes de darla por buena." } : {})
    }
    if (take) {
      // Lo que más lejos queda del punto sobre el que gira: en una puerta con bisagra, la puerta entera
      const box = w.of === "object" ? wholeBox(tx.state, o) : null, real = box && boxValid(box) ? box : null, W = real && worldMatrix(tx.state, o), tips = real ? cornersOf(real) : null, size = tips ? Math.max(...tips.map((c) => v3.dist(c, [W![12], W![13], W![14]]))) : 0.5, only = p.values && new Set((p.values as string[]).map((n) => wayTo(thing, n) ?? n)), parts: Record<string, unknown> = {}, tracks: { [what: string]: Track } = {}
      if (only && ![...only].every((k) => take.tracks[k as string])) bad("values", `«${name}» no lleva ${[...only].filter((k) => !take.tracks[k as string]).map((k) => `«${nameOf(k as string)}»`).join(", ")}.`, { hint: `Lleva: ${Object.keys(take.tracks).map(nameOf).join(", ")}.` })
      const go = (what: string, share = 1): void => {
        const k = take.tracks[what]
        if (only && !only.has(what)) return void (tracks[what] = k)
        const r = retouchTrack(what, k, take, share < 1 ? { ...q, simplify: { ...q.simplify!, error: q.simplify!.error * share } } : q, size)
        tracks[what] = r.track
        parts[nameOf(what)] = tallied(r.tally)
      }
      for (const what of Object.keys(take.tracks)) go(what)
      // Lo que se apartan el sitio, el giro y el tamaño se suma en el mismo punto: a cada uno le toca una parte de lo que se pide
      const seats = Object.keys(tracks).filter((what) => isSeat(what) && (!only || only.has(what)))
      if (q.simplify && tips && seats.length > 1 && shapes.length === 1) {
        const near = m4.invert(W!), spots = tips.map((c) => m4.point(near, c)), times = dedup(seats.flatMap((what) => grid(take.tracks[what].t)))
        const place = (from: Take["tracks"]) => { const only: Take = { duration: take.duration, loop: false, tracks: Object.fromEntries(seats.map((what) => [what, from[what]])), ...(take.frame ? { frame: take.frame } : {}), ...(take.post ? { post: take.post } : {}) }; return (t: number): Vec3[] => { const now = startOf(o); applyTake(o, now, only, t); const M = m4.compose(now.t, now.r, now.s); return spots.map((c) => m4.point(M, c)) } }
        const was = place(take.tracks), before = times.map(was), far = (): [number, number] => { const now = place(tracks); let d = 0, when = 0; times.forEach((t, i) => now(t).forEach((c, j) => { const x = v3.dist(c, before[i][j]); if (x > d) (d = x), (when = t) })); return [d, when] }
        let [off, when] = far()
        for (let share = 1, round = 0; off > q.simplify.error * 1.001 && round < 5; round++) { share *= Math.max(0.3, Math.min(0.9, (q.simplify.error / off) * 0.95)); for (const what of seats) go(what, share); [off, when] = far() }
        if (off > 0) out.moved = { mm: sig(off * 1000), at: r3(when) }
      }
      const k = p.stretch ?? 1, done: Take = { ...take, duration: take.duration * k, tracks: k === 1 ? tracks : Object.fromEntries(Object.entries(tracks).map(([n, x]) => [n, slower(x, k)])) }, now = thingOf(tx, w).motion
      putMotion(tx, w, { ...now, clips: { ...now?.clips, [target]: done } })
      if (Object.keys(parts).length) out.values = parts
    }
    if (p.shift) replay(tx, w, target, p.shift)
    const now = thingOf(tx, w)
    if (p.into !== undefined && !playsOf(now).some((x) => x.clip === p.into)) tx.warnings.push(`«${p.into}» está hecha pero no suena: ponla con anim.play { clip: "${p.into}" }.`)
    if (w.of === "object") tx.focus(w.id)
    return { ...tell(w), clip: target, ...out, duration: r3(Math.max(o.rig ? (tx.obj(w.id).rig!.clips[target]?.duration ?? 0) : 0, now.motion?.clips?.[target]?.duration ?? 0)), timeline: timelineOf(now), sceneLength: r3(timeLength(tx.state)) }
  },
})
const tallied = (t: Tally): Record<string, unknown> => ({ keys: { before: t.before, after: t.after }, ...(t.fixed !== undefined ? { spikes: t.fixed } : {}), ...(t.off > 0 ? (t.metres ? { moved: { mm: sig(t.off * 1000), at: r3(t.when) } } : { moved: { share: sig(t.off), at: r3(t.when) } }) : {}) })
/** Las mismas claves, repartidas en más o menos tiempo. */
const scaled = (c: Clip, k: number): Clip => (k === 1 ? c : { ...c, duration: c.duration * k, keys: c.keys.map((x) => ({ ...x, t: x.t * k })) })
const slower = (x: Track, k: number): Track => ({ ...x, t: x.t.map((t) => t * k), ...(x.tan ? { tan: x.tan.map(([a, b]) => [a.map((v) => v / k), b.map((v) => v / k)] as const) } : {}), ...(x.arms ? { arms: x.arms.map((a) => a && { ...(a.in ? { in: [a.in[0] * k, ...a.in.slice(1)] } : {}), ...(a.out ? { out: [a.out[0] * k, ...a.out.slice(1)] } : {}) }) } : {}) })
/** Cambia cuándo suena una animación. */
function replay(tx: Tx, w: Owner, name: string, shift: number): void {
  const thing = thingOf(tx, w), plays = playsOf(thing), hit = plays.filter((x) => x.clip === name), first = Math.min(...hit.map((x) => x.start))
  if (!hit.length) throw new KultureError("no_effect", `«${name}» no suena: no hay cuándo que cambiar.`, { path: "shift", hint: "anim.play la pone en la línea de tiempo." })
  if (first + shift < -1e-9) bad("shift", `Empezaría ${r3(-(first + shift))} s antes del principio: como mucho se adelanta ${r3(first)} s.`, { received: shift })
  putMotion(tx, w, { ...thing.motion, plays: plays.map((x): Play => (x.clip === name ? { ...x, start: Math.max(0, x.start + shift), ...(x.end !== undefined ? { end: x.end + shift } : {}) } : x)).sort((a, b) => a.start - b.start) })
}
/** Lo de cuándo pasa: unos movimientos por su nombre, o todo lo que hace algo. */
function timing(tx: Tx, w: Owner, p: Record<string, any>, shapes: readonly string[]): Record<string, unknown> {
  const thing: Animated = thingOf(tx, w), moves = thing.motion?.moves ?? [], names = [...new Set(moves.flatMap((m) => (m.part ? [m.part, m.name] : [m.name])))], asked = p.move as string[] | undefined, lost = asked?.find((n) => !names.includes(n)), odd = shapes.find((k) => k !== "reverse")
  if (lost) throw new KultureError("not_found", `${calledOf(w)} no tiene ningún movimiento «${lost}».`, { path: "move", hint: `Tiene: ${names.join(", ") || "ninguno"}.${suggest(lost, names)}` })
  if (odd) bad(odd, `Un movimiento no lleva claves: \`${odd}\` es de una animación (\`clip\`).`, { hint: "A un movimiento se le cambia cuándo pasa (shift, stretch) y su sentido (reverse); su forma, repitiéndolo con el mismo `name`." })
  // Del revés: cada uno acaba por donde empezaba, con su ritmo también del revés; y si son varios, el último pasa a ser el primero
  const last = Math.max(...moves.filter((m) => !m.shake && m.end < FOREVER && (!asked || asked.includes(m.name) || (!!m.part && asked.includes(m.part)))).map((m) => m.end))
  const turned = (m: Move, all: number): Move => {
    if (m.shake) return m
    const { arrive, ...rest } = m, long = m.end - m.start
    return { ...rest, start: all + last - m.end, end: all + last - m.start, ease: flipped(m.ease), ...(arrive ? {} : { arrive: true as const }), ...(m.speeds ? { speeds: m.speeds.map(([t, v]) => [long - t, v] as const).reverse() } : {}) }
  }
  const mine = (m: { name?: string; part?: string }): boolean => !asked || asked.includes(m.name!) || (!!m.part && asked.includes(m.part)), every = playsOf(thing), plays = asked ? every.filter((x) => x.part && asked.includes(x.part)) : every, hit = moves.filter(mine)
  if (!hit.length && !plays.length) throw new KultureError("no_effect", `${calledOf(w)} no hace nada en el tiempo.`, { path: "shift" })
  const first = Math.min(...hit.map((m) => m.start), ...plays.map((x) => x.start)), k = p.stretch ?? 1, shift = p.shift ?? 0, at = (t: number): number => first + (t - first) * k + shift
  if (first + shift < -1e-9) bad("shift", `Empezaría ${r3(-(first + shift))} s antes del principio: como mucho se adelanta ${r3(first)} s.`, { received: p.shift })
  const motion: Motion = {
    ...thing.motion,
    ...(moves.length ? { moves: moves.map((m) => { if (!mine(m)) return m; const x = p.reverse ? turned(m, first) : m; return { ...x, start: Math.max(0, at(x.start)), end: x.end >= FOREVER ? x.end : at(x.end), ...(x.speeds ? { speeds: x.speeds.map(([t, v]) => [t * k, v] as const) } : {}) } }) } : {}),
    ...(plays.length ? { plays: every.map((x): Play => (plays.includes(x) ? { ...x, start: Math.max(0, at(x.start)), ...(x.end !== undefined ? { end: at(x.end) } : {}), ...(k !== 1 ? { speed: (x.speed ?? 1) / k } : {}) } : x)) } : {}),
    // Las reglas que entran y se van a una hora van con todo lo demás
    ...(!asked && thing.motion?.rules ? { rules: thing.motion.rules.map((r) => ({ ...r, ...(r.start !== undefined ? { start: Math.max(0, at(r.start)) } : {}), ...(r.end !== undefined ? { end: at(r.end) } : {}) })) } : {}),
  }
  const film = p.reverse && hit.length && w.of === "object" && !hit.some((m) => m.shake || m.loop) && !plays.length ? 9 : 0, seen = (t: number): Obj => stateAtTime(partOf(tx.state, [w.id]), t).objects.get(w.id)!, before = Array.from({ length: film }, (_, i) => seen(first + ((last - first) * i) / 8))
  putMotion(tx, w, motion)
  if (w.of === "object") tx.focus(w.id)
  const now = thingOf(tx, w)
  if (p.reverse && hit.some((m) => m.shake)) tx.warnings.push("Un temblor no tiene principio ni final: del revés es el mismo, y se queda como estaba.")
  if (p.reverse && plays.length) tx.warnings.push(`Se les ha dado la vuelta a los movimientos. A ${plays.map((x) => `«${x.clip}»`).join(", ")} se le da con clip: anim.edit { clip, reverse: true }.`)
  // Lo que parte de donde dejó algo el movimiento de antes no siempre se puede contar al revés: se mira, y si no sale igual se dice
  if (before.length) { const gap = Math.max(...before.map((x, i) => { const y = seen(at(first + ((last - first) * (8 - i)) / 8)); return v3.dist(x.t, y.t) })); if (gap > 1e-3) tx.warnings.push(`No sale justo la película al revés: en algún momento se aparta ${r3(gap)} m, porque uno de los movimientos sale de donde lo dejaba el anterior. Hazlo de vuelta con anim.keys, o con un anim.tween que vaya al principio.`) }
  return { ...tell(w), moves: (now.motion?.moves ?? []).filter(mine).map((m) => ({ name: m.name, start: r3(m.start), end: r3(m.end) })), ...(plays.length ? { timeline: timelineOf(now) } : {}), sceneLength: r3(timeLength(tx.state)) }
}
