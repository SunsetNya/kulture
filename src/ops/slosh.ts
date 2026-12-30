// El líquido que va dentro de algo que se mueve: ondea al llevarlo, sube por un lado al frenar, sigue recto al inclinar la taza y, si se pasa, se
// derrama. Se calcula sobre lo que el recipiente ya hace y queda como una película.

import { type Box, type Mat4, type Vec3, boxGrow, emptyBox, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, descendants, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { flowEnd, flowOf, frameMesh, isTold } from "../core/flow.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { buildCollider } from "../cloth/collider.ts"
import type { Loose } from "../fluid/solver.ts"
import { type Mover, lining } from "../fluid/mover.ts"
import { skinsOf } from "../fluid/skins.ts"
import { swayOf } from "../fluid/sway.ts"
import { type PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { levelFor, liquidOf, poolAt } from "../mesh/vessel.ts"
import { LIQUID, LIQUIDS, THICK, foamParam, foamed, hollowOf, inside, levelled, meshFrom } from "./fluid.ts"
import { lazily } from "../core/lazy.ts"

const solver = lazily(import.meta.url)<typeof import("../fluid/solver.ts")>("../fluid/solver.ts")
const skinLater = lazily(import.meta.url)<typeof import("../fluid/skin.ts")>("../fluid/skin.ts")

/** Los fotogramas de la película, y las veces por segundo que se mira cómo va el recipiente. */
const FPS = 24, RATE = 60, LONGEST = 40
const smooth = (u: number): number => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t) }
const carried = (m: PolyMesh, M: Mat4): PolyMesh => m.withPositions(Array.from({ length: m.nv }, (_, v) => m4.point(M, m.vert(v))).flat())

defineOp({
  name: "fluid.slosh",
  label: "Mover el líquido",
  summary: "El líquido de un recipiente se mueve con él: ondea cuando alguien lleva la taza, sube por un lado al frenar, se queda horizontal al inclinarla y se derrama si pasa del borde. También nota lo rígido que se mueve dentro: una cuchara que remueve, un hielo que cae (aparta el agua y sube el nivel; el agua no lo mueve a él). Llénalo antes (fluid.fill o fluid.pour) y anima el recipiente, como sea: a mano, llevado por un personaje o dentro de un coche. Se calcula sobre lo que ya hace: pídelo lo último, y otra vez si cambias lo de antes.",
  params: {
    in: S.ref("El recipiente, con su líquido dentro."),
    start: S.num("Desde qué segundo. Por defecto, desde que el recipiente se mueve.", { optional: true, min: 0 }), end: S.num("Hasta cuál se mueve. Por defecto, hasta que se para.", { optional: true, min: 0 }),
    settle: S.num("Segundos que se deja después para que se aquiete.", { default: 1.5, min: 0.2, max: 20 }), foam: foamParam, detail: S.num("Celdas que caben a lo ancho del recipiente: 8 para probar, 12 normal, 20 fino.", { default: 12, min: 6, max: 48 }),
  },
  examples: [{ in: "taza" }, { in: "pecera", settle: 3, detail: 16 }],
  run(tx, p) {
    const { id, spilt, litres, tipped, froth, ...r } = sloshed(tx, p as Asked)
    tx.focus(id)
    if (spilt > 0.03 * litres) tx.warnings.push(`De ${r3(litres)} litros se derraman ${r3(spilt)}: lo que cae fuera deja de verse. ${tipped ? `"${r.root}" acaba volcado.` : "Muévelo más despacio, o llénalo menos."} Si lo que quieres es servirlo: fluid.pour { from: "${r.root}", into }.`)
    return { id, in: r.root, start: r3(r.start), end: r3(r.end), litres: r3(litres), spilt: r3(spilt > 0.005 * litres ? spilt : 0), rise: r3(r.rise), room: r3(r.room), particles: r.particles, frames: r.frames, ...froth }
  },
})

type Asked = { foam?: number; in: string; start?: number | undefined; end?: number | undefined; settle: number; detail: number }
export type Sloshed = { id: string; root: string; start: number; end: number; litres: number; spilt: number; froth: Record<string, unknown>; tipped: boolean; rise: number; room: number; particles: number; frames: number; /** Lo que se ha salido, en el mundo y en el tiempo de la escena, y cuánto es cada gota. */ left: Loose[]; drop: number }
/** ¿Lleva líquido y se mueve? */
export const pours = (tx: Tx, id: string): boolean => {
  if (!descendants(tx.state, id).some((o) => o.tags.includes(LIQUID))) return false
  const end = timeLength(tx.state), at = (t: number): Mat4 => { const s = stateAtTime(tx.state, t); return worldMatrix(s, s.objects.get(id)!) }, first = at(0)
  for (let t = 0.1; t <= end + 0.05; t += 0.1) if (at(t).some((v, i) => Math.abs(v - first[i]) > 1e-4)) return true
  return false
}
/** Mueve el líquido de un recipiente con él, y lo deja puesto como película. */
export function sloshed(tx: Tx, p: Asked): Sloshed {
  const root = tx.obj(p.in), liquids = descendants(tx.state, root.id).filter((o) => o.tags.includes(LIQUID) && o.mesh?.nf), own = liquids[0]
  if (!own) throw new KultureError("not_found", `"${root.id}" no lleva ningún líquido dentro.`, { path: "in", example: { op: "fluid.fill", in: root.id, like: "coffee" } })
  if (liquids.length > 1) tx.warnings.push(`"${root.id}" lleva varios líquidos: se mueve «${own.id}».`)
  // Lo que hubiera de otra vez se deja en su reposo antes de mirar nada
  const had = own.flow && !isTold(own.flow) ? own.flow : undefined, calm = had?.rest === undefined ? own.mesh! : frameMesh(had, had.rest), before = had ? had.frames.slice(0, had.rest ?? had.frames.length).map((_, i) => frameMesh(had, i)) : []
  if (had) tx.update(own.id, { mesh: calm, flow: before.length ? { ...had, frames: had.frames.slice(0, before.length), rest: undefined } : undefined })
  const ready = before.length ? had!.start + (before.length - 1) / FPS : 0, state = tx.state, length = timeLength(state), poses = new Map<number, Mat4>(), at = (t: number): State => stateAtTime(state, t)
  const placed = (k: number): Mat4 => { let m = poses.get(k); if (!m) { const s = at(k / RATE); poses.set(k, (m = worldMatrix(s, s.objects.get(root.id)!))) } return m }, last = Math.ceil(length * RATE), differ = (a: Mat4, b: Mat4): boolean => a.some((v, i) => Math.abs(v - b[i]) > 1e-5)
  // Lo que se mueve por dentro: lo que entra en su hueco y no va pegado a él, una cuchara, un hielo que cae. Todo se mira desde el recipiente
  const first = Math.max(0, Math.ceil(ready * RATE - 1e-6)), H0 = at(first / RATE), room = hollowOf({ state: H0 }, H0.objects.get(root.id)!, undefined, "in"), seen = new Map<string, Mat4>(), beside = (id: string, k: number): Mat4 => { const key = `${id}|${k}`; let m = seen.get(key); if (!m) { const s = at(k / RATE); seen.set(key, (m = m4.mul(m4.invert(worldMatrix(s, s.objects.get(root.id)!)), worldMatrix(s, s.objects.get(id)!)))) } return m }
  const inHole = (o: Obj, k: number): boolean => { const b = worldBox(at(k / RATE), at(k / RATE).objects.get(o.id)!), M = m4.mul(placed(first), m4.invert(placed(k))), c = emptyBox(); for (let e = 0; e < 8; e++) boxGrow(c, m4.point(M, [e & 1 ? b.max[0] : b.min[0], e & 2 ? b.max[1] : b.min[1], e & 4 ? b.max[2] : b.min[2]])); return c.min[0] < room.hi[0] && c.max[0] > room.lo[0] && c.min[1] < room.hi[1] && c.max[1] > room.lo[1] && c.min[2] < room.top && c.max[2] > room.low }
  const steps = [...Array.from({ length: Math.floor((last - first) / 3) + 1 }, (_, i) => first + i * 3), last], mine = new Set(descendants(state, root.id).map((o) => o.id)), stirs = [...state.objects.values()].filter((o) => {
    if (o.kind !== "mesh" || !o.mesh?.nf || o.id === root.id || o.tags.includes(LIQUID) || !isShown(H0, H0.objects.get(o.id) ?? o)) return false
    const still = beside(o.id, first), goes = steps.some((k) => differ(beside(o.id, k), still))
    // Lo que va con el recipiente ya es una pared suya; lo de fuera cuenta si entra, se mueva o no
    if (!goes && mine.has(o.id)) return false
    return steps.some((k) => inHole(o, k)) && (goes || !mine.has(o.id))
  })
  // Lo que se dobla con un esqueleto no aparta el líquido; se avisa solo si de verdad se moja (la mano que lleva la taza anda cerca y no entra)
  const wetBy = (o: Obj): boolean => { const top0 = topOf(carried(calm, worldMatrix(H0, H0.objects.get(own.id)!))), mid = [0, 1].map((c) => (room.lo[c] + room.hi[c]) / 2), half = [0, 1].map((c) => 0.35 * (room.hi[c] - room.lo[c])); return steps.filter((_, i) => i % Math.max(1, Math.ceil(steps.length / 12)) === 0).some((k) => { const s = at(k / RATE), e = s.objects.get(o.id)!, M = m4.mul(m4.mul(placed(first), m4.invert(placed(k))), worldMatrix(s, e)), m = evaluatedMesh(e); for (let v = 0; v < m.nv; v++) { const p = m4.point(M, m.vert(v)); if (Math.abs(p[0] - mid[0]) < half[0] && Math.abs(p[1] - mid[1]) < half[1] && p[2] > room.low && p[2] < top0) return true } return false }) }
  for (const o of stirs.filter((x) => x.skin)) if (wetBy(o)) tx.warnings.push(`«${o.id}» se dobla con su esqueleto y se mete en "${root.id}": el líquido solo nota lo que es rígido.`)
  const rigid = stirs.filter((x) => !x.skin), shifts = (k: number): boolean => differ(placed(k), placed(k + 1)) || rigid.some((o) => differ(beside(o.id, k), beside(o.id, k + 1)) && (inHole(o, k) || inHole(o, k + 1)))
  // Entre cuándo y cuándo se mueve
  let from = Math.max(0, Math.ceil(ready * RATE - 1e-6)), to = last
  while (from < last && !shifts(from)) from++
  while (to > from && !shifts(to - 1)) to--
  if (p.start !== undefined) from = Math.max(Math.round(p.start * RATE), Math.ceil(ready * RATE - 1e-6))
  if (p.end !== undefined) to = Math.round(p.end * RATE)
  if (to <= from) throw new KultureError("no_effect", `"${root.id}" no se mueve, ni nada dentro de él${ready ? ` después de los ${r3(ready)} s, que es cuando acaba de llenarse` : ""}: el líquido se queda como está.`, { path: "in", hint: "Anima antes el recipiente (anim.tween, anim.carry…) y pide esto lo último." })
  if ((to - from) / RATE > LONGEST) throw new KultureError("too_heavy", `Se mueve durante ${r3((to - from) / RATE)} segundos (máximo ${LONGEST}).`, { path: "end", hint: "Di con `start` y `end` el trozo que se ve de cerca." })
  // El recipiente y lo que lleva, como están al empezar. Desde ahí se cuenta todo: es él quien está quieto
  const t0 = from / RATE, S0 = at(t0), vessel = S0.objects.get(root.id)!, hollow = hollowOf({ state: S0 }, vessel, undefined, "in"), L0 = worldMatrix(S0, S0.objects.get(own.id)!), still = carried(calm, L0), W0 = m4.invert(placed(from))
  const wide = 2 * Math.sqrt((poolAt(hollow.shell, hollow.tri, hollow.low + 0.6 * (hollow.top - hollow.low))?.volume ?? poolAt(hollow.shell, hollow.tri, hollow.top)!.volume) / (Math.PI * 0.6 * (hollow.top - hollow.low))), h = wide / p.detail
  const box: Box = emptyBox(), pad = 0.4 * wide
  boxGrow(box, [hollow.lo[0] - pad, hollow.lo[1] - pad, hollow.lo[2] - pad]); boxGrow(box, [hollow.hi[0] + pad, hollow.hi[1] + pad, hollow.top + 0.6 * wide])
  const cells = [0, 1, 2].reduce((n, c) => (n * (box.max[c] - box.min[c])) / h, 1)
  if (cells > 6e6) throw new KultureError("too_heavy", `Son ${Math.round(cells / 1e6)} millones de celdas.`, { path: "detail", hint: "Baja `detail`." })
  const parts = [vessel, ...descendants(S0, vessel.id)].filter((o) => o.kind === "mesh" && o.mesh?.nf && isShown(S0, o) && !o.tags.includes(LIQUID) && !rigid.some((x) => x.id === o.id)), walls = buildCollider(parts.map((o) => ({ mesh: evaluatedMesh(o), world: worldMatrix(S0, o) })))
  const seeds = filled(still, h / 2), seconds = (to - from) / RATE + p.settle, end = t0 + seconds, count = Math.ceil(seconds * RATE) + 1
  if (seeds.length < 3 * 60) throw new KultureError("no_effect", "Hay tan poco líquido que no se llega a ver cómo se mueve.", { path: "detail", hint: "Sube `detail`." })
  const mid: Vec3 = [0, 1, 2].map((c) => (hollow.lo[c] + hollow.hi[c]) / 2) as Vec3, moves = Array.from({ length: count }, (_, k) => m4.mul(placed(Math.min(from + k, Math.max(last, to))), W0))
  // Cada uno, desde donde estaba al empezar, visto desde el recipiente
  const W00 = placed(from), movers = rigid.map((o): Mover => {
    const start = m4.mul(W00, beside(o.id, from)), inv = m4.invert(start), path = Array.from({ length: count }, (_, k) => m4.mul(m4.mul(W00, beside(o.id, Math.min(from + k, Math.max(last, to)))), inv))
    return { skin: buildCollider([{ mesh: evaluatedMesh(S0.objects.get(o.id)!), world: start }])!, at: (t) => { const x = Math.max(0, Math.min(count - 1, t * RATE)), k = Math.min(count - 2, Math.floor(x)), u = x - k; return count < 2 || u < 1e-9 ? path[Math.max(0, Math.min(count - 1, Math.round(x)))] : (path[k].map((v, i) => v + (path[k + 1][i] - v) * u) as Mat4) } }
  })
  const r = solver().flow({ lo: box.min, hi: box.max, h, walls, gravity: [0, 0, 0], sway: { at: swayOf(moves, RATE, mid), mid }, thick: THICK[likeOf(own)] ?? 1e-6, taps: [], start: seeds, movers, tell: true, ...(p.foam ? { swift: true } : {}), calm: { from: (to - from) / RATE, rate: 2.2 / p.settle }, seconds, fps: FPS })
  // Lo que hay de verdad: sin lo que ocupaba ya algo metido dentro
  const total = Math.max(1, r.frames[0].length / 3), real = movers.length ? (volumeOf(still) * total) / (seeds.length / 3) : volumeOf(still)
  // Dónde queda: a nivel, en la postura en que acaba el recipiente. Si ha acabado volcado, donde haya quedado
  const M1 = moves[count - 1], back = m4.invert(M1), S1 = at(end), rest = ((): { hollow: ReturnType<typeof hollowOf>; flat: number; kept: number } | null => {
    let own1: ReturnType<typeof hollowOf>
    try { own1 = hollowOf({ state: S1 }, S1.objects.get(root.id)!, undefined, "in") } catch { return null }
    const P = r.frames[r.frames.length - 1], Q = new Float32Array(P.length)
    for (let i = 0; i < P.length; i += 3) Q.set(m4.point(M1, [P[i], P[i + 1], P[i + 2]]), i)
    const kept = inside(Q, own1, [(own1.lo[0] + own1.hi[0]) / 2, (own1.lo[1] + own1.hi[1]) / 2, own1.top]) / total, all = real * kept, most = poolAt(own1.shell, own1.tri, own1.top)!.volume, sunk = rigid.map((o) => { const e = S1.objects.get(o.id)!; return filled(carried(evaluatedMesh(e), worldMatrix(S1, e)), h / 3) }), V3 = (h / 3) ** 3
    // Con algo dentro, el nivel sube lo que ocupa la parte que queda por debajo
    let flat = levelFor(own1.shell, own1.tri, own1.low, own1.top, Math.min(all, 0.99 * most))
    if (sunk.some((q) => q.length)) for (let n = 0; n < 24; n++) { let under = 0; for (const q of sunk) for (let i = 0; i < q.length; i += 3) if (q[i + 2] < flat && q[i] > own1.lo[0] && q[i] < own1.hi[0] && q[i + 1] > own1.lo[1] && q[i + 1] < own1.hi[1] && q[i + 2] > own1.low) under += V3; const next = levelFor(own1.shell, own1.tri, own1.low, own1.top, Math.min(all + under, 0.99 * most)); if (Math.abs(next - flat) < 1e-6) break; flat += 0.7 * (next - flat) }
    return kept > 0.05 ? { hollow: own1, flat, kept } : null
  })()
  const settled = (to - from) / RATE + 0.25 * p.settle, flat0 = topOf(still), meshes = skinsOf(skinLater().mouldOf(box.min, box.max, h, walls), movers.length ? r.frames.map((P, i) => Float32Array.from([...P, ...movers.flatMap((m) => lining(P, m, i / FPS, h))])) : r.frames).map((s, i) => {
    if (i === 0) return still
    let m = meshFrom(s)
    const t = i / FPS, first = 1 - smooth(t / 0.2), w = rest ? smooth((t - settled) / (0.7 * p.settle)) : 0
    if (first > 0) m = levelled(m, flat0, first, 5 * h, hollow)
    if (w > 0) m = carried(levelled(carried(m, M1), rest!.flat, w, 5 * h, rest!.hollow), back)
    return m
  })
  const pool = rest && poolAt(rest.hollow.shell, rest.hollow.tri, rest.flat)
  if (pool && r.frames[r.frames.length - 1].length / 3 / total - rest.kept < 0.02) meshes[meshes.length - 1] = carried(liquidOf(pool, rest.flat, Math.min(2e-4, 2e-3 * wide), Math.min(0.0016, 0.03 * wide)), back)
  // En el espacio del líquido, que ya cuelga de su recipiente
  const into = m4.invert(L0), local = meshes.map((m, i) => (i === 0 ? calm : carried(m, into))), wait = before.length ? Math.round((t0 - ready) * FPS) : 0, film = flowOf([...before, ...new Array<PolyMesh>(wait).fill(calm), ...local], { start: before.length ? had!.start : t0, fps: FPS, region: "surface", rest: before.length + (before.length ? wait : 0) })
  tx.update(own.id, { mesh: local[local.length - 1], flow: film })
  const froth = foamed(tx, tx.obj(own.id), likeOf(own), { frames: r.frames, speeds: r.speeds ?? [], h, walls, box, deep: () => Math.max(0, topOf(still) - hollow.low), down: (f) => m4.dir(m4.invert(moves[Math.min(count - 1, f)]), [0, 0, -9.81]), into: m4.mul(m4.invert(worldMatrix(S0, S0.objects.get(own.parent ?? root.id)!)), m4.identity()), start: t0, fps: FPS, amount: p.foam ?? 0 })
  const litres = real * 1000, spilt = litres * (1 - (rest?.kept ?? 0)), high = r.frames.reduce((m, P) => { for (let i = 2; i < P.length; i += 3) if (P[i] > m) m = P[i]; return m }, -Infinity)
  // Lo que se ha salido, visto desde fuera
  const Rm = (k: number): number => Math.max(0, Math.min(count - 1, k)), left = r.left.map(({ born, p: at0, v }): Loose => {
    const k = Math.round(born * RATE), M = moves[Rm(k)], a = m4.point(moves[Rm(k - 2)], at0), b = m4.point(moves[Rm(k + 2)], at0), long = (Rm(k + 2) - Rm(k - 2)) / RATE || 1
    return { born: t0 + born, p: m4.point(M, at0), v: v3.add(m4.dir(M, v), v3.scale(v3.sub(b, a), 1 / long)) }
  }).sort((a, b) => a.born - b.born)
  return { id: own.id, root: root.id, start: t0, end: flowEnd(film), litres, spilt, froth, tipped: !rest, rise: Math.max(0, high - flat0), room: hollow.top - flat0, particles: seeds.length / 3, frames: r.frames.length, left, drop: (h * h * h) / solver().PER_CELL }
}

/** Qué líquido es, por su material. */
const likeOf = (o: Obj): string => Object.keys(LIQUIDS).find((k) => LIQUIDS[k].does === o.materials[0]) ?? "water"
/** Lo más alto de una malla. */
const topOf = (m: PolyMesh): number => { let z = -Infinity; for (let i = 2; i < m.P.length; i += 3) z = Math.max(z, m.P[i]); return z }
const volumeOf = (m: PolyMesh): number => { const T = trianglesOf(m, 180).positions; let v = 0; for (let i = 0; i < T.length; i += 9) v += v3.dot([T[i], T[i + 1], T[i + 2]], v3.cross([T[i + 3], T[i + 4], T[i + 5]], [T[i + 6], T[i + 7], T[i + 8]])); return Math.abs(v / 6) }
/** Puntos repartidos cada `d` metros por dentro de una malla cerrada: en cada columna, entre donde se entra y donde se sale. */
function filled(m: PolyMesh, d: number): Float64Array {
  const T = trianglesOf(m, 180).positions, columns = new Map<string, number[]>(), out: number[] = []
  for (let i = 0; i < T.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = T.subarray(i, i + 9), area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-18) continue
    for (let x = Math.ceil(Math.min(ax, bx, cx) / d - 0.5); (x + 0.5) * d <= Math.max(ax, bx, cx); x++) for (let y = Math.ceil(Math.min(ay, by, cy) / d - 0.5); (y + 0.5) * d <= Math.max(ay, by, cy); y++) {
      const px = (x + 0.5) * d, py = (y + 0.5) * d, u = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area, v = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area
      if (u < 0 || v < 0 || u + v >= 1) continue
      const key = `${x},${y}`, z = az + u * (bz - az) + v * (cz - az)
      columns.get(key)?.push(z) ?? columns.set(key, [z])
    }
  }
  for (const [key, zs] of columns) {
    const [x, y] = key.split(",").map(Number)
    zs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < zs.length; i += 2) for (let k = Math.ceil(zs[i] / d - 0.5); (k + 0.5) * d < zs[i + 1]; k++) out.push((x + 0.5) * d, (y + 0.5) * d, (k + 0.5) * d)
  }
  return Float64Array.from(out)
}
