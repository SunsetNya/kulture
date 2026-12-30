// Lo que lleva alguien en las manos mientras hace otra cosa. Andando, la cosa va con él entero (src/ops/carry.ts); pero al saltar, sentarse o agacharse el
// cuerpo se mueve dentro de él, y se quedaría quieta en el aire: ese rato va con el pecho, como la llevan los brazos, y derecha.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import type { Tx } from "../core/ops.ts"
import { type Obj, type State, descendants, worldMatrix } from "../core/doc.ts"
import { type Move, isRiding } from "../core/motion.ts"
import { stateAtTime } from "../core/time.ts"
import { type Pose, type RigDef, evalPose, qconj, qmul, qrot } from "../rig/rig.ts"
import { bodyOf } from "../rig/gait.ts"

type Rig = Obj & { rig: RigDef }
type Load = { readonly thing: Obj; readonly hold: Move }
/** Lo que lleva cogido alguien en un segundo, con el movimiento que lo dice. */
export function loadsOf(state: State, id: string, t: number): Load[] {
  return [...state.objects.values()].flatMap((thing) => { const hold = (thing.motion?.moves ?? []).filter((m) => m.held?.on === id && m.start <= t + 1e-6 && m.end > t + 1e-6).at(-1); return hold ? [{ thing, hold }] : [] })
}
/** Las manos que tiene ocupadas en un segundo, y con qué. */
export function busyHands(state: State, id: string, t: number): Map<string, string> {
  const out = new Map<string, string>(), mine = new Map(loadsOf(state, id, t).flatMap(({ thing }) => [thing, ...descendants(state, thing.id)].map((x) => [x.id, thing.id] as const))), last = new Map<string, Move>()
  for (const m of [...(state.objects.get(id)?.motion?.moves ?? [])].sort((a, b) => a.start - b.start)) if (m.bone !== undefined && m.goal !== undefined && m.start <= t + 1e-6) last.set(m.bone, m)
  for (const [bone, m] of last) if (m.goal && isRiding(m.goal) && mine.has(m.goal.on)) out.set(bone, mine.get(m.goal.on)!)
  return out
}

/** Quita lo que puso una orden que se vuelve a hacer: lo que llevaba, como antes de ella. */
export function unladen(tx: Tx, id: string, part: string): void {
  for (const o of [...tx.objects.values()]) {
    const moves = o.motion?.moves, own = moves?.filter((m) => m.part === part && m.name.startsWith(`${part}/llevada`))
    if (o.id === id || !moves || !own?.length) continue
    const from = Math.min(...own.filter((m) => m.held).map((m) => m.start)), to = Math.max(...own.filter((m) => m.held).map((m) => m.end))
    tx.update(o.id, { motion: { ...o.motion, moves: moves.filter((m) => !own.includes(m)).map((m) => (m.held?.on === id && Math.abs(m.end - from) < 1e-6 ? { ...m, end: to } : m)) } })
  }
}

/**
 * Desde `t` hasta `end`, lo que lleva va con su pecho; después, otra vez con él entero, salvo que se quede en esa postura (`stays`). Se endereza según se
 * inclina el tronco: un vaso no se vuelca por agacharse. `pose`: la de lo que hace, en cada segundo; `except`: lo que ya lleva quien lo pide.
 */
export function carryAlong(tx: Tx, id: string, part: string, t: number, end: number, stays: boolean, pose: (t: number) => Pose, except?: string): void {
  const body = bodyOf((tx.obj(id) as Rig).rig), chest = body && (body.spine.at(-1) ?? body.root)
  if (!chest) return
  for (const { thing, hold: now } of loadsOf(tx.state, id, t)) {
    if (thing.id === except) continue
    // Lo que otra postura dejó dicho para después de este segundo ya no vale: ahora manda esta
    const all = tx.obj(thing.id).motion!.moves!, stale = (m: Move): boolean => /\/llevada(\.\d+)*$/.test(m.name) && m.start >= t - 1e-6 && m !== now, chain = all.filter((m) => m.held?.on === id && stale(m)), hold: Move = { ...now, end: Math.max(now.end, ...chain.map((m) => m.end)) }
    const kept = all.filter((m) => !stale(m)).map((m) => (m === now ? hold : m.turn && /\/llevada/.test(m.name) && m.end > t ? { ...m, end: t, turn: { ...m.turn, deg: (m.turn.deg * (t - m.start)) / (m.end - m.start) } } : m))
    const last = Math.min(end, hold.end), n = kept.filter((m) => m.name.startsWith(`${part}/llevada`)).length, piece = (k: number): string => `${part}/llevada${n + k ? `.${n + k + 1}` : ""}`
    const along: Move[] = hold.held!.bone === chest ? [] : [{ name: piece(0), part, start: t, end: stays ? hold.end : last, ease: "linear", held: { on: id, bone: chest } }]
    // Ya iba con el pecho (estaba sentado) y ahora se pone de pie: al acabar, con él entero
    const whole: Move[] = !stays && hold.end > last + 1e-6 ? [{ name: piece(1), part, start: last, end: hold.end, ease: "linear", held: { on: id } }] : [], cut = along.length ? t : whole.length ? last : hold.end
    tx.update(thing.id, { motion: { ...tx.obj(thing.id).motion, moves: [...kept.map((m) => (m === hold ? { ...m, end: cut } : m)), ...along, ...whole] } })
    upright(tx, id, part, thing.id, chest, t, last, piece(2), pose)
  }
}

/** Le quita a una cosa lo que la vuelca el tronco: unos pocos giros seguidos, los justos para seguirlo de cerca. */
function upright(tx: Tx, id: string, part: string, thing: string, chest: string, t: number, end: number, name: string, pose: (t: number) => Pose): void {
  const N = Math.max(2, Math.ceil((end - t) / 0.12)), times = Array.from({ length: N + 1 }, (_, k) => t + ((end - t) * k) / N)
  // Lo que se inclina el pecho hacia delante, visto desde quien lo lleva
  const tips = times.map((x) => { const e = evalPose((tx.obj(id) as Rig).rig.bones, pose(x)), i = e.index.get(chest)!, up = qrot(qmul(e.q[i], qconj(e.rest[i])), [0, 0, 1]); return (Math.atan2(-up[1], up[2]) * 180) / Math.PI })
  if (Math.max(...tips) - Math.min(...tips) < 4) return
  const s = stateAtTime(tx.state, t), across = m4.dir(worldMatrix(s, s.objects.get(id)!), [1, 0, 0]), own = v3.norm(m4.dir(m4.invert(worldMatrix(s, s.objects.get(thing)!)), across)), o = tx.obj(thing), moves: Move[] = []
  for (let k = 1; k <= N; k++) { const deg = -(tips[k] - tips[k - 1]); if (Math.abs(deg) > 0.2) moves.push({ name: `${name}.${k}`, part, start: times[k - 1], end: times[k], ease: "linear", turn: { axis: own as Vec3, deg, about: [0, 0, 0] } }) }
  if (moves.length) tx.update(thing, { motion: { ...o.motion, moves: [...(o.motion?.moves ?? []), ...moves] } })
}
