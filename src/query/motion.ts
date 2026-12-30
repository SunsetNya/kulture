// Lo que una IA necesita saber de lo que se mueve, sin verlo: qué hace cada cosa y cuándo, por dónde pasa, a qué velocidad, si da
// un salto, si se mete en el suelo o en otra cosa, si se sale de la imagen. Se mira la escena en muchos instantes y se cuenta lo
// que cambia; donde algo va más deprisa de la cuenta se parte el tiempo hasta saber si es un salto de verdad.

import { type Box, type Vec3, boxCenter, boxSize, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Material, type Obj, type State, descendants, evaluatedMesh, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { idRanges } from "../core/families.ts"
import { aspectOf, eyeOf, onImage } from "../core/eye.ts"
import { momentOf } from "../core/marks.ts"
import { type Animated, FOREVER, type Move, idleIn, isSeat, placing, type Spot, type Value, isMoving, isRiding, lengthOf, motionEnd, motionRefs, playsOf, valueOf, walkOf } from "../core/motion.ts"
import { nameOf } from "../core/naming.ts"
import { paceName } from "../core/pace.ts"
import { alwaysOn, partOf, placesAt, reckoned, remadePieces, spotIn, stateAtTime, timeLength, unfitIn } from "../core/time.ts"
import { footageOf, framesOf } from "../tex/footage.ts"
import { Solids } from "../mesh/boolean.ts"
import { flowEnd, isTold, rounds } from "../core/flow.ts"
import { NAMES } from "../rig/does.ts"
import { bodyOf } from "../rig/gait.ts"
import { type Pose, type RigDef, evalPose, tall } from "../rig/rig.ts"
import { sharedWithBox } from "./boxed.ts"
import { bondsOf, spotName } from "./bonds.ts"
import { probeOf } from "./probe.ts"
import { groundOf, treadProblems } from "./tread.ts"
import { lazily } from "../core/lazy.ts"

const contact = lazily(import.meta.url)<typeof import("./contact.ts")>("./contact.ts")

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

// ------------------------------------------------------------------ en palabras

const short = (v: unknown): unknown => (Array.isArray(v) ? v.map(short) : typeof v === "number" ? r3(v) : v)
const plain = (v: Value): string => (Array.isArray(v) ? JSON.stringify(short(v)) : typeof v === "number" ? String(r3(v)) : String(v))
/** El nombre de un valor como se pide: «light.power» es `power`. */
const said = nameOf

/** Qué hace un movimiento, en pocas palabras. */
export function doing(m: Move): string {
  const parts: string[] = []
  if (m.held) parts.push(`va cogido de "${m.held.on}"${m.held.bone ? ` (${m.held.bone})` : ""}`)
  if (m.fall) parts.push(`cae y acaba a ${r3(v3.len(m.fall.at.at(-1)!))} m`)
  if (m.path) parts.push(`recorre ${r3(walkOf(m).length)} m${m.rail ? ` por la curva "${m.rail}"` : ""}${m.path.closed ? " en redondo" : ""}`)
  if (m.goal !== undefined) parts.push(m.goal === null ? "vuelve a su sitio" : `llega a ${spotName(m.goal)}`)
  if (m.by) parts.push(`se desplaza ${plain(m.by)}`)
  if (m.to) parts.push(`va a ${plain(m.to)}`)
  if (m.arc) parts.push("en arco")
  if (m.turn) parts.push(`gira ${r3(m.turn.deg)}°`)
  if (m.scale) parts.push(`cambia de tamaño ×${m.scale.by.every((k) => k === m.scale!.by[0]) ? r3(m.scale.by[0]) : plain(m.scale.by)}`)
  if (m.look) parts.push(`mira a ${spotName(m.look)}`)
  if (m.shake) parts.push(`tiembla ${m.shake.rate} veces por segundo: ${Object.entries(m.shake.by).map(([k, v]) => `${said(k)} ±${plain(v as Value)}`).join(", ")}`)
  if (m.bone !== undefined && m.look === null) parts.push("deja de mirar")
  if (m.aim !== undefined) parts.push(m.aim ? `apunta a ${spotName(m.aim)}` : "deja de apuntar")
  for (const [k, v] of Object.entries(m.set ?? {})) parts.push(k === "visible" ? (v ? "aparece" : "desaparece") : `${said(k)} → ${plain(v)}`)
  const how = [...(m.back ? ["ida y vuelta"] : []), ...(m.repeat && m.repeat > 1 ? [`${m.repeat} veces`] : []), ...(m.loop ? ["sin fin"] : []), ...(m.arrive ? ["al revés: acaba como está"] : [])]
  return `${m.bone ? `«${m.bone}» ` : ""}${parts.join(", ") || "nada"}${how.length ? ` (${how.join(", ")})` : ""}`
}
/** Los movimientos de algo, en el orden en que empiezan. */
export const movesOf = (o: Animated): Record<string, unknown>[] => (o.motion?.moves ?? []).toSorted((a, b) => a.start - b.start).map((m) => ({ name: m.name, start: r3(m.start), ...(m.held && m.end >= FOREVER ? {} : { end: r3(m.end) }), does: doing(m), ...(m.held || m.shake || m.ease === "smooth" ? {} : { ease: paceName(m.ease) }) }))

// ------------------------------------------------------------------ instantes sueltos

const MOST = 16
/** Los instantes que se piden: cuántos repartidos por la escena, una lista, o un tramo. */
export function timesOf(state: State, asked: unknown): number[] {
  const mark = (x: unknown, path: string): unknown => momentOf(state.scene.marks, x, path), v = Array.isArray(asked) ? asked.map((x, i) => mark(x, `times[${i}]`)) : asked && typeof asked === "object" ? { ...asked, ...("from" in asked ? { from: mark(asked.from, "times.from") } : {}), ...("to" in asked ? { to: mark(asked.to, "times.to") } : {}) } : asked
  // Un fuego no acaba: se miran unos segundos
  const all = timeLength(state) || (alwaysOn(state) ? 4 : 0), example = { times: { from: 1, to: 2, count: 6 } }
  const spread = (from: number, to: number, n: number): number[] => Array.from({ length: n }, (_, i) => (n === 1 ? from : from + ((to - from) * i) / (n - 1)))
  if (Array.isArray(v)) {
    if (!v.length || !v.every((t) => num(t) && t >= 0)) throw new KultureError("bad_params", "`times` como lista son segundos: [0, 0.5, 1].", { path: "times", received: v, example })
    if (v.length > MOST) throw new KultureError("bad_params", `Caben ${MOST} instantes en una hoja y hay ${v.length}.`, { path: "times" })
    return v as number[]
  }
  const q = typeof v === "number" ? { count: v } : v && typeof v === "object" ? (v as Record<string, unknown>) : null
  if (!q) throw new KultureError("bad_params", "`times` es cuántos instantes (repartidos por toda la escena), una lista de segundos o { from, to, count }.", { path: "times", received: v, example })
  for (const k of Object.keys(q)) if (!["from", "to", "count"].includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "times.${k}".`, { path: `times.${k}`, hint: "Lleva from, to y count.", example })
  const { from = 0, to = Math.max(all, (q.from as number) ?? 0), count = 6 } = q
  if (!num(from) || !num(to) || from < 0 || to < from) throw new KultureError("bad_params", "`times.from` y `times.to` son segundos, de menos a más.", { path: "times", received: v, example })
  if (!num(count) || count < 1 || count > MOST || !Number.isInteger(count)) throw new KultureError("bad_params", `Entre 1 y ${MOST} instantes por hoja.`, { path: typeof v === "number" ? "times" : "times.count", received: count, example })
  if (!all) throw new KultureError("no_effect", "Nada se mueve en la escena: todos los instantes son iguales.", { path: "times", hint: "Anima algo con anim.tween, anim.path o anim.keys, o ponle una animación a un esqueleto con anim.key.", example: { op: "anim.tween", target: [...state.objects.keys()][0] ?? "puerta", turn: 90, pivot: "left", start: 0.5, end: 1.5 } })
  return spread(from, to, count)
}
/** Un instante que se pide para mirar la escena, comprobado. */
export function timeOf(state: State, asked: unknown): number {
  const v = momentOf(state.scene.marks, asked, "time")
  if (!num(v) || v < 0) throw new KultureError("bad_params", "`time` es un segundo de la animación, desde 0.", { path: "time", received: v, example: { time: 1.5 } })
  if (v > 0 && !timeLength(state) && !alwaysOn(state)) throw new KultureError("no_effect", "Nada se mueve en la escena: en todos los segundos está igual.", { path: "time", hint: "`time` es un instante de la animación. Para que algo se mueva: anim.tween." })
  return v
}

/** Qué valores (además de su sitio) cambia el movimiento de algo. */
function valuesIn(o: Animated): string[] {
  const out = new Set([...(o.motion?.moves ?? []).flatMap((m) => [...Object.keys(m.set ?? {}), ...Object.keys(m.shake?.by ?? {}).filter((k) => k.length > 1)]), ...Object.keys(o.motion?.drives ?? {}).filter((k) => !placing(k) && !k.startsWith("pose."))].filter((k) => !k.startsWith("motion.")))
  for (const c of Object.values(o.motion?.clips ?? {})) for (const k of Object.keys(c.tracks)) if (!isSeat(k)) out.add(k)
  return [...out]
}
const round = (v: Value | undefined): unknown => (typeof v === "number" ? r3(v) : Array.isArray(v) ? (v as number[]).map(r3) : v)
const flat = (list: unknown[]): boolean => list.every((x) => JSON.stringify(x) === JSON.stringify(list[0]))

/** Cómo está en cada instante lo que se mueve por su cuenta: solo lo que cambia de un instante a otro. */
export function timeTable(state: State, states: readonly State[], max = 12): Record<string, unknown> {
  const rows: [string, Record<string, unknown>][] = []
  for (const o of state.objects.values()) {
    if (!isMoving(o)) continue
    const now = states.map((s) => s.objects.get(o.id)!), row: Record<string, unknown[]> = {
      position: states.map((s, i) => rv(m4.point(worldMatrix(s, now[i]), [0, 0, 0]))), rotation: now.map((x) => rv(x.r)), scale: now.map((x) => rv(x.s)),
      ...Object.fromEntries(valuesIn(o).map((k) => [said(k), now.map((x) => round(valueOf(x, k)))])),
    }
    const moved = Object.entries(row).filter(([, v]) => !flat(v))
    if (moved.length) rows.push([o.id, Object.fromEntries(moved)])
  }
  if (isMoving(state.scene)) {
    const moved = valuesIn(state.scene).map((k) => [said(k), states.map((s) => round(valueOf(s.scene, k)))] as const).filter(([, v]) => !flat(v))
    if (moved.length) rows.push(["scene", Object.fromEntries(moved)])
  }
  for (const m of state.materials.values()) {
    const playing = footageOf(m).length ? states.map((s) => framesOf(s.materials.get(m.id)!)) : []
    if (!m.motion && !playing.length) continue
    const moved: (readonly [string, unknown[]])[] = valuesIn(m).map((k) => [said(k), states.map((s) => round(valueOf(s.materials.get(m.id)!, k)))] as const).filter(([, v]) => !flat(v))
    if (!flat(playing)) moved.push(["videoFrame", playing.map((f) => (f.length > 1 ? f : f[0]))])
    if (moved.length) rows.push([`material ${m.id}`, Object.fromEntries(moved)])
  }
  return { ...(rows.length ? { moving: Object.fromEntries(rows.slice(0, max)) } : {}), ...(rows.length > max ? { moreMoving: idRanges(rows.slice(max).map(([id]) => id)) } : {}) }
}

// ------------------------------------------------------------------ toda la escena, instante a instante

type Mover = {
  o: Obj
  /** Puntos suyos que se siguen: las esquinas de lo que ocupa y su centro. De un esqueleto, las puntas de sus huesos. */
  marks: Vec3[]
  size: number
  /** Las mallas que van con él. */
  body: Obj[]
}
type Problem = { what: string; objects: string[]; t?: number; from?: number; to?: number; why: string; do?: Record<string, unknown>[] }

function moverOf(state: State, o: Obj): Mover {
  const body = [o, ...descendants(state, o.id)].filter((x) => x.kind === "mesh" && x.mesh), inv = m4.invert(worldMatrix(state, o))
  if (o.camera || o.light) return { o, marks: [[0, 0, 0]], size: 0, body: [] }
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const x of body) {
    const b = worldBox(state, x)
    if (boxValid(b)) (lo = v3.min(lo, b.min)), (hi = v3.max(hi, b.max))
  }
  const box: Box = { min: lo, max: hi }, size = boxValid(box) ? v3.len(boxSize(box)) : 0
  const marks = boxValid(box) ? [boxCenter(box), ...Array.from({ length: 8 }, (_, i): Vec3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]])] : [m4.point(worldMatrix(state, o), [0, 0, 0])]
  return { o, marks: marks.map((p) => m4.point(inv, p)), size, body }
}
/** Dónde están los puntos de algo en un instante. */
function placesOf(state: State, m: Mover): Vec3[] {
  const o = state.objects.get(m.o.id)!, W = worldMatrix(state, o)
  if (!o.rig) return m.marks.map((p) => m4.point(W, p))
  return [m4.point(W, [0, 0, 0]), ...evalPose(o.rig.bones, o.rig.pose as Pose).tail.map((p) => m4.point(W, p))]
}
const farthest = (a: readonly Vec3[], b: readonly Vec3[]): number => a.reduce((d, p, i) => Math.max(d, v3.dist(p, b[i])), 0)

/** Los tramos seguidos en los que algo pasa, en segundos. */
function spells(times: readonly number[], is: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = []
  times.forEach((t, i) => {
    if (!is(i)) return
    if (i && is(i - 1)) out[out.length - 1][1] = t
    else out.push([t, t])
  })
  return out.map(([a, b]) => [r3(a), r3(b)])
}

/** Al repetirse sin fin, ¿acaba donde empieza? */
const closesUp = (m: Move): boolean => !!m.back || !!m.path?.closed || !((m.by && v3.len(m.by) > 1e-9) || m.to || m.scale || m.look || m.path || Object.keys(m.set ?? {}).length || (m.turn && Math.abs(((m.turn.deg % 360) + 540) % 360 - 180) < 179.999))

/** ask { what: "motion" } */
export function askMotion(state: State, q: Record<string, any>): Record<string, unknown> {
  const all = timeLength(state)
  if (!all) {
    // Lo que solo sigue a otro o sale de una cuenta no se mueve mientras no se mueva aquello, pero lo hace siempre
    const tied = [...state.objects.values(), ...state.materials.values(), state.scene].filter((o) => o.motion?.drives || o.motion?.rules?.length).map((o) => ({ id: idOf(o), ...bondsOf(o) }))
    return { length: 0, moving: [], ...(tied.length ? { bound: tied.slice(0, 40), ...(tied.length > 40 ? { more: tied.length - 40 } : {}), problems: broken(state, [...state.objects.values(), ...state.materials.values(), state.scene].filter((o) => o.motion), 0, 0) } : {}), note: tied.length ? "Nada se mueve, pero esto depende de otras cosas y cambiará con ellas." : "Nada se mueve. anim.tween hace que algo se mueva, gire o cambie de un segundo a otro." }
  }
  const from = q.from ?? 0, to = q.to ?? all
  if (!(to > from)) throw new KultureError("bad_params", "`from` y `to` son segundos, de menos a más.", { path: "to", received: q.to })
  const only: Set<string> | null = q.id || q.object ? new Set([q.id ?? q.object]) : null
  if (only) for (const d of descendants(state, [...only][0])) only.add(d.id)
  const objs = [...state.objects.values()].filter((o) => isMoving(o) && (!only || only.has(o.id))), mats = [...state.materials.values()].filter(isMoving)
  if (only && !objs.length && ![...only].some((id) => state.objects.get(id)?.flow)) return { length: r3(all), moving: [], note: `"${[...only][0]}" no se mueve por su cuenta, ni nada que cuelgue de él.` }
  // Los fotogramas de un vídeo; en una escena larga, menos por segundo
  const steps = Math.min(1800, Math.max(2, Math.ceil((to - from) * 30))), dt = (to - from) / steps, times = Array.from({ length: steps + 1 }, (_, i) => from + i * dt)
  const movers = objs.map((o) => moverOf(state, o)), problems: Problem[] = []
  const trace = movers.map(() => [] as Vec3[][]), seen = movers.map(() => [] as boolean[]), cam = state.objects.get(q.camera ?? state.scene.camera ?? ""), aspect = cam?.camera ? aspectOf(state, cam) : 1
  for (const t of times) {
    const now = placesAt(state, t), eye = cam?.camera ? eyeOf(now, now.objects.get(cam.id)!, aspect) : null
    movers.forEach((m, i) => {
      const at = placesOf(now, m)
      trace[i].push(at)
      if (!eye || m.o.camera || m.o.light) return
      const [x, y, z] = onImage(eye, m.o.rig ? middle(at) : at[0])
      seen[i].push(z > 0 && x >= 0 && x <= 1 && y >= 0 && y <= 1)
    })
  }

  const pours = [...state.objects.values()].filter((o) => o.flow && (!only || only.has(o.id))).map((o) => ({ id: o.id, flows: { start: r3(o.flow!.start), ...(rounds(o.flow!) ? { loop: r3(rounds(o.flow!)) } : { end: r3(flowEnd(o.flow!)) }), does: o.kind === "particles" ? "partículas" : isTold(o.flow!) ? "líquido que revienta en el aire" : "líquido que cae y se aquieta" } }))
  const lines = movers.map((m, i) => {
    const P = trace[i], step = P.slice(1).map((p, k) => farthest(P[k], p)), jumps = jumpsOf(state, m, times, step)
    for (const j of jumps) problems.push(j)
    problems.push(...shaky(m, times, P, jumps))
    const calm = step.map((d, k) => (jumps.some((j) => j.t! >= times[k] - 1e-9 && j.t! <= times[k + 1] + 1e-9) ? 0 : d)), top = calm.reduce((a, d, k) => (d > calm[a] ? k : a), 0)
    const travel = P.slice(1).reduce((s, p, k) => s + v3.dist(p[0], P[k][0]), 0), out = seen[i].length ? spells(times, (k) => !seen[i][k]) : [], plays = playsOf(m.o)
    return {
      id: m.o.id,
      ...(m.o.motion?.moves?.length ? { moves: movesOf(m.o) } : {}),
      ...(plays.length ? { plays: plays.map((p) => playLine(m.o, p)) } : {}),
      ...bondsOf(m.o),
      ...(travel > 1e-3 ? { travels: r3(travel), start: rv(P[0][0]), end: rv(P[P.length - 1][0]) } : {}),
      ...(calm[top] > 1e-4 ? { topSpeed: r3(calm[top] / dt), topSpeedAt: r3((times[top] + times[top + 1]) / 2) } : {}),
      ...(out.length ? { offCamera: out.length === 1 && out[0][0] <= from + 1e-6 && out[0][1] >= r3(to) - 1e-6 ? "todo el rato" : out.slice(0, 6) } : {}),
    }
  })

  for (const m of [...objs, ...mats]) for (const x of m.motion?.moves ?? []) if (x.loop && !closesUp(x)) problems.push({ what: "salta al repetirse", objects: [m.id], t: r3(x.end), why: `«${x.name}» se repite sin fin y no acaba donde empieza: en cada vuelta da un salto. Con back: true va y vuelve.` })
  for (const o of objs) for (const id of new Set(motionRefs(o.motion))) if (!state.objects.has(id)) problems.push({ what: "apunta a algo que no existe", objects: [o.id], why: `Un movimiento suyo depende de "${id}", que ya no está en la escena.` })
  for (const o of objs) if (o.rig) for (const name of Object.keys(o.rig.clips)) if (o.rig.clips[name].keys.length && !o.rig.clips[name].spare && !playsOf(o).some((p) => p.clip === name)) problems.push({ what: "no suena", objects: [o.id], why: `La animación «${name}» está hecha, pero no está en la línea de tiempo.`, do: [{ op: "anim.play", target: o.id, clip: name, start: r3(all) }] })
  problems.push(...bodies(state, objs, from, to), ...inTheWay(state, movers, from, to), ...broken(state, [...objs, ...mats, ...(only ? [] : [state.scene])], from, to))
  return {
    length: r3(all), ...(q.from !== undefined || q.to !== undefined ? { from: r3(from), to: r3(to) } : {}),
    moving: [...pours, ...lines].slice(0, 40), ...(lines.length > 40 ? { more: lines.length - 40 } : {}),
    ...(mats.length && !only ? { materials: mats.map((m) => ({ id: m.id, ...(m.motion?.moves?.length ? { moves: movesOf(m) } : {}), ...(playsOf(m).length ? { plays: playsOf(m).map((p) => playLine(m, p)) } : {}), ...bondsOf(m) })) } : {}),
    ...(isMoving(state.scene) && !only ? { scene: { moves: movesOf(state.scene), ...(playsOf(state.scene).length ? { plays: playsOf(state.scene).map((p) => playLine(state.scene, p)) } : {}), ...bondsOf(state.scene) } } : {}),
    problems: problems.slice(0, 30), ...(problems.length > 30 ? { moreProblems: problems.length - 30 } : {}),
    note: "Segundos y metros. travels = lo que recorre su centro (de un esqueleto, su origen); topSpeed = lo más rápido que va alguno de sus puntos, en m/s; offCamera = cuándo su centro se sale de la cámara activa.",
  }
}

const idOf = (o: Animated): string => ("id" in o ? o.id : "scene")
/** Lo que se anima y no se ve: porque ya no está lo que cambiaba, o porque en algún momento no sale con esas medidas. */
function broken(state: State, all: readonly Animated[], from: number, to: number): Problem[] {
  const out: Problem[] = []
  for (const o of all) for (const x of idleIn(o)) out.push({ what: "no hace nada", objects: [idOf(o)], why: `${x.kind === "drive" ? `La cuenta de «${nameOf(x.name)}»` : `«${x.name}» anima ${x.what.map((p) => `«${nameOf(p)}»`).join(", ")} y`} no cambia nada: ${x.why}.`, do: [{ op: "anim.delete", ...("roughness" in o ? { material: o.id } : { target: idOf(o) }), [x.kind]: x.kind === "drive" ? nameOf(x.name) : x.name }] })
  // Una cuenta que ya no se puede echar (nombra algo que se fue) deja el valor como estaba, y sin mirarla no se nota
  for (const o of all) if (o.motion?.drives) for (const t of [from, (from + to) / 2, to]) {
    const bad = [...reckoned("kind" in o ? partOf(state, [o.id]) : state, "kind" in o ? "object" : "roughness" in o ? "material" : "scene", "id" in o ? o.id : "", t)].find(([, r]) => "why" in r)
    if (bad) { out.push({ what: "una cuenta falla", objects: [idOf(o)], t: r3(t), why: `La de «${nameOf(bad[0])}»: ${(bad[1] as { why: string }).why} Mientras, se queda en lo que valdría sin ella.` }); break }
  }
  for (const [id, list] of unfitIn(state)) {
    const mine = list.filter((x) => x.t >= from - 1e-9 && x.t <= to + 1e-9).map((x) => x.t).sort((a, b) => a - b)
    if (mine.length && all.some((o) => idOf(o) === id)) out.push({ what: "no sale con esas medidas", objects: [id], from: r3(mine[0]), to: r3(mine[mine.length - 1]), t: r3(mine[0]), why: `Ahí se queda como la última vez que salía. ${list[0].why}` })
  }
  return out
}

/** Lo que va mal en un personaje: pies que patinan, manos que no llegan a donde van. */
function bodies(state: State, objs: readonly Obj[], from: number, to: number): Problem[] {
  const out: Problem[] = []
  for (const o of objs) {
    if (!o.rig) continue
    const size = tall(o.rig) * v3.len(m4.dir(worldMatrix(state, o), [0, 0, 1]))
    // Cada mano que llega a un sitio, en el instante en que llega y a la mitad de lo que se queda
    for (const m of o.motion?.moves ?? []) {
      if (m.bone === undefined || !m.goal || m.back || m.end < from || m.end > to) continue
      // Señalar no es llegar
      if (m.part?.replace(/\.\d+$/, "") === NAMES.point) continue
      // Si otro encargo se la lleva antes de llegar, era solo de paso
      if (o.motion!.moves!.some((x) => x !== m && x.bone === m.bone && x.goal !== undefined && x.start > m.start + 1e-6 && x.start < m.end - 1e-6)) continue
      const next = (o.motion?.moves ?? []).filter((x) => x.bone === m.bone && x.goal !== undefined && x.start >= m.end - 1e-6).reduce((a, x) => Math.min(a, x.start), to)
      const gaps = [m.end, (m.end + next) / 2].filter((t) => t <= to).map((t) => {
        const s = stateAtTime(state, t), p = spotIn(s, m.goal!), who = s.objects.get(o.id)!, at = evalPose(who.rig!.bones, who.rig!.pose), i = at.index.get(m.bone!)
        return { t, gap: !p || i === undefined ? 0 : v3.dist(p, m4.point(worldMatrix(s, who), v3.lerp(at.head[i], at.tail[i], m.grip?.at ?? 1))) }
      }), worst = gaps.reduce((a, b) => (b.gap > a.gap ? b : a))
      if (worst.gap > 0.012 * size) out.push({ what: "no llega", objects: [o.id, ...(isRiding(m.goal) ? [m.goal.on] : [])], t: r3(worst.t), why: `«${m.bone}» se queda a ${r3(worst.gap)} m de ${spotName(m.goal)}: está lejos, o en ese momento se ha movido.${isRiding(m.goal) && m.goal.on !== o.id ? ` Que se acerque antes con anim.walk { target: "${o.id}", to: "${m.goal.on}" }.` : ""}` })
    }
    // Los pies: lo que resbala lo que toca el suelo, y si va por el aire
    out.push(...treadProblems(state, o as Obj & { rig: RigDef }, from, to, size))
  }
  return out
}
const middle = (at: readonly Vec3[]): Vec3 => v3.scale(at.reduce((a, p) => v3.add(a, p), [0, 0, 0] as Vec3), 1 / at.length)
const playLine = (o: Animated, p: ReturnType<typeof playsOf>[number]): Record<string, unknown> => {
  const { long, loop } = lengthOf(o, p)
  return { clip: p.clip, start: r3(p.start), ...(p.end !== undefined ? { end: r3(p.end) } : loop ? { loop: true } : { end: r3(p.start + long) }), ...(p.fade ? { fade: r3(p.fade) } : {}), ...(p.bones ? { bones: p.bones } : {}) }
}

/** Lo que tiembla, y los latigazos: una rodilla o un codo que cruza de golpe al otro lado. No son saltos (en medio hay movimiento), pero al verlo se rompe. */
function shaky(m: Mover, times: readonly number[], P: readonly (readonly Vec3[])[], jumps: readonly Problem[]): Problem[] {
  const out: Problem[] = [], dt = times[1] - times[0], moves = m.o.motion?.moves ?? []
  if (dt > 0.04 || P.length < 8) return out
  // Ida y vuelta muchas veces por segundo, sin que nadie lo haya pedido así
  if (!moves.some((x) => x.back || x.loop || (x.repeat ?? 1) > 1)) {
    const least = Math.max(0.006, 0.012 * (m.o.rig ? tall(m.o.rig) : m.size)), wide = Math.ceil(0.7 / dt)
    let worst: { n: number; k: number; by: number } | null = null
    for (let j = 0; j < P[0].length; j++) {
      let turns: number[] = [], big = 0
      for (let k = 1; k + 1 < P.length; k++) {
        const a = v3.sub(P[k][j], P[k - 1][j]), b = v3.sub(P[k + 1][j], P[k][j]), la = v3.len(a), lb = v3.len(b)
        if (la > least && lb > least && v3.dot(a, b) < -0.5 * la * lb) turns.push(k), (big = Math.max(big, Math.min(la, lb)))
        turns = turns.filter((x) => x > k - wide)
        if (turns.length >= 9 && (!worst || turns.length > worst.n)) worst = { n: turns.length, k, by: big }
      }
    }
    if (worst) out.push({ what: "tiembla", objects: [m.o.id], t: r3(times[worst.k] - 0.35), why: `Va y viene ${r3(worst.by)} m unas ${Math.round(worst.n / 0.7)} veces por segundo${m.o.rig ? " alguno de sus huesos" : ""}: se ve vibrar. Sobran claves, o dos animaciones tiran de lo mismo.` })
  }
  const body = m.o.rig && bodyOf(m.o.rig)
  if (!body) return out
  // Lo más rápido que va un codo o una rodilla, visto desde la cadera: lanzando con todo, unos 9 m/s
  const { bones } = m.o.rig!, at = (n: string): number => 1 + bones.findIndex((b) => b.name === n), root = at(body.root), size = tall(m.o.rig!) * v3.len(m4.dir(m4.compose([0, 0, 0], [0, 0, 0], m.o.s), [0, 0, 1])), most = 14 * Math.sqrt(size / 1.7)
  let worst: { v: number; k: number; bone: string } | null = null
  for (const l of [...body.arms, ...body.legs]) {
    const i = at(l.top)
    for (let k = 1; k < P.length; k++) {
      const v = v3.dist(v3.sub(P[k][i], P[k][root]), v3.sub(P[k - 1][i], P[k - 1][root])) / dt
      if (v > most && (!worst || v > worst.v) && !jumps.some((j) => Math.abs(j.t! - times[k]) < 1.5 * dt)) worst = { v, k, bone: l.top }
    }
  }
  if (worst) out.push({ what: "da un latigazo", objects: [m.o.id], t: r3(times[worst.k]), why: `La punta de «${worst.bone}» va a ${Math.round(worst.v)} m/s respecto a la cadera: la articulación cruza de un lado a otro de golpe. Una persona no pasa de 9.` })
  return out
}

/** Los saltos de algo: entre dos instantes tan juntos como se quiera, sigue habiendo distancia. */
function jumpsOf(state: State, m: Mover, times: readonly number[], step: readonly number[]): Problem[] {
  const least = Math.max(0.002, m.size * 0.01), odd = step.map((d, k) => ({ k, d, over: d - ((step[k - 1] ?? step[k + 1] ?? 0) + (step[k + 1] ?? step[k - 1] ?? 0)) / 2 })).filter((x) => x.d > least && x.over > least / 2)
  const out: Problem[] = []
  for (const { k } of odd.sort((a, b) => b.over - a.over).slice(0, 12)) {
    let a = times[k], b = times[k + 1], A = placesOf(placesAt(state, a), m), B = placesOf(placesAt(state, b), m)
    // Partiendo el rato por la mitad, la distancia solo puede bajar: en cuanto es poca ya se sabe que no es un salto
    for (let n = 0; n < 12 && farthest(A, B) >= least; n++) {
      const t = (a + b) / 2, C = placesOf(placesAt(state, t), m)
      if (farthest(A, C) > farthest(C, B)) (b = t), (B = C)
      else (a = t), (A = C)
    }
    let d = farthest(A, B), quick = 0
    // Aunque no sea de golpe, lo que en menos de un fotograma llega lejos y antes y después casi no se mueve, al verlo es un salto
    if (d < least) {
      const most = Math.max(0.15, 0.3 * m.size)
      if (step[k] + (step[k - 1] ?? 0) + (step[k + 1] ?? 0) < most || (step[k - 2] ?? 0) > 0.1 * step[k] || (step[k + 2] ?? 0) > 0.1 * step[k]) continue
      const [t0, t1] = [times[Math.max(0, k - 1)], times[Math.min(times.length - 1, k + 2)]], P = Array.from({ length: 25 }, (_, i) => placesOf(stateAtTime(state, t0 + ((t1 - t0) * i) / 24), m)), gone = P.slice(1).map((p, i) => farthest(P[i], p)), all = gone.reduce((s, x) => s + x, 0)
      let first = 0, end = gone.length
      for (let sum = 0; first < end && sum + gone[first] < 0.1 * all; first++) sum += gone[first]
      for (let sum = 0; end > first && sum + gone[end - 1] < 0.1 * all; end--) sum += gone[end - 1]
      quick = ((end - first) * (t1 - t0)) / 24
      const far = farthest(P[first], P[end])
      if (quick > 0.035 || far < most) continue
      ;(d = far), (b = t0 + ((t1 - t0) * end) / 24)
    }
    const was = placesAt(state, a), now = placesAt(state, b)
    if (!isShown(was, was.objects.get(m.o.id)!) || !isShown(now, now.objects.get(m.o.id)!)) continue
    // Un cambio que se pidió de golpe no es un fallo
    const meant = (m.o.motion?.moves ?? []).some((x) => (x.loop && !closesUp(x) && b > x.end) || (x.end === x.start ? Math.abs(x.start - b) < 2e-3 : x.ease === "step" && b > x.start && (x.loop || b < x.end + 2e-3)))
    if (!meant) out.push({ what: "salta", objects: [m.o.id], t: r3(b), why: quick ? `En ${r3(quick)} s recorre ${r3(d)} m${m.o.rig ? " alguno de sus huesos" : ""} (${Math.round(d / quick)} m/s): menos de un fotograma, así que al verlo salta. Dale más tiempo.` : `En un instante cambia ${r3(d)} m de sitio${m.o.rig ? " alguno de sus huesos" : ""}.` })
  }
  return out.sort((a, b) => a.t! - b.t!)
}

/** Instantes en los que mirar lo que cuesta más: repartidos, y además cuando empieza y acaba cada cosa. */
function keyTimes(movers: readonly Mover[], from: number, to: number, n: number): number[] {
  const out = new Set(Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1)))
  for (const { o } of movers) for (const t of [...(o.motion?.moves ?? []).flatMap((m) => [m.start, (m.start + m.end) / 2, m.end]), motionEnd(o)]) if (t >= from && t <= to) out.add(t)
  return [...out].sort((a, b) => a - b).slice(0, 4 * n)
}

/** Lo que se mete en el suelo o en otra cosa mientras se mueve, y no estaba ya así al empezar. */
function inTheWay(state: State, movers: readonly Mover[], from: number, to: number): Problem[] {
  const ground = state.scene.floorHeight ?? 0, out: Problem[] = [], meshes = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh)
  /** Con quién va cada malla: la que mueve otro movimiento distinto es de ese. */
  const whose = new Map<string, Mover>()
  for (const m of movers) for (const x of m.body) {
    const now = whose.get(x.id)
    if (!now || now.body.length > m.body.length) whose.set(x.id, m)
  }
  if (!whose.size) return out
  const posed = meshes.filter((o) => o.skin && whose.has(o.id)).reduce((n, o) => n + evaluatedMesh(o).nf, 0)
  // Una malla posada es otra en cada instante: con muchas caras se mira en menos
  const times = keyTimes(movers, from, to, Math.max(8, Math.min(48, Math.round(1.5e6 / (posed + 1)), Math.ceil(1200 / (remadePieces(state) || 1)))))
  type Hit = { a: Obj; b: Obj; t: number; share: number }
  const low = new Map<string, { t: number; z: number }[]>(), hits: Hit[] = [], solids = new Solids(), volume = new Map<string, number>()
  const size = (s: State, o: Obj): number => {
    let v = volume.get(o.id)
    if (v === undefined) volume.set(o.id, (v = Math.abs(evaluatedMesh(o).volume() * m4.det3(worldMatrix(s, o)))))
    return v
  }
  try {
    for (const t of [null, ...times]) {
      const now = t === null ? state : stateAtTime(state, t), shown = meshes.map((o) => now.objects.get(o.id)!).filter((o) => isShown(now, o)), box = new Map(shown.map((o) => [o.id, worldBox(now, o)]))
      // Por parejas solo se miran las que se pisan a lo ancho: con mil cosas, casi ninguna
      const row = shown.map((o, i) => ({ o, i, B: box.get(o.id)! })).sort((p, q) => p.B.min[0] - q.B.min[0]), near = new Map<string, { o: Obj; i: number }[]>(), meet = (a: Obj, b: { o: Obj; i: number }): void => { const l = near.get(a.id); if (l) l.push(b); else near.set(a.id, [b]) }
      for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length && row[j].B.min[0] < row[i].B.max[0] - 5e-4; j++) {
        const p = row[i], q = row[j]
        if (![1, 2].every((k) => p.B.min[k] < q.B.max[k] - 5e-4 && q.B.min[k] < p.B.max[k] - 5e-4)) continue
        const x = whose.get(p.o.id), y = whose.get(q.o.id)
        if (x) meet(p.o, q)
        if (y) meet(q.o, p)
      }
      for (const a of shown) {
        const m = whose.get(a.id)
        if (!m) continue
        const A = box.get(a.id)!, key = m.o.id, list = low.get(key) ?? []
        if (list.at(-1)?.t === (t ?? -1)) list[list.length - 1].z = Math.min(list[list.length - 1].z, A.min[2])
        else list.push({ t: t ?? -1, z: A.min[2] })
        low.set(key, list)
        for (const { o: b } of (near.get(a.id) ?? []).sort((p, q) => p.i - q.i)) {
          const other = whose.get(b.id)
          if (other === m || (other && b.id < a.id) || together(state, a, b)) continue
          const B = box.get(b.id)!
          if (![0, 1, 2].every((k) => A.min[k] < B.max[k] - 5e-4 && B.min[k] < A.max[k] - 5e-4)) continue
          // Ni compartiendo todo lo que comparten sus cajas llegaría a contar
          if ([0, 1, 2].reduce((n, k) => n * (Math.min(A.max[k], B.max[k]) - Math.max(A.min[k], B.min[k])), 1) < 0.003 * Math.min(size(now, a), size(now, b))) continue
          // Con una caja (el suelo, una pared) se cuenta de una pasada; con lo demás hay que cortar
          const quick = sharedWithBox(now, a, b)
          if (quick === 0 || (quick === null && contact().surfaceDistance(now, a, b, 1e-6)?.distance !== 0)) continue
          const shared = quick ?? contact().sharedVolume(now, a, b, solids)?.volume
          if (shared) hits.push({ a, b, t: t ?? -1, share: shared / Math.max(1e-12, Math.min(size(now, a), size(now, b))) })
        }
      }
    }
  } finally {
    solids.close()
  }
  out.push(...leftInTheAir(state, movers, to))
  const sunk = new Set<string>()
  for (const [id, list] of low) {
    const start = list.find((x) => x.t < 0)?.z ?? Infinity, deep = list.filter((x) => x.t >= 0 && x.z < ground - 0.005 && x.z < Math.min(start, ground) - 0.005)
    if (!deep.length) continue
    const worst = deep.reduce((a, b) => (b.z < a.z ? b : a))
    // Si nadie ha dicho dónde está el suelo y ahí abajo hay otro (una ladera, un sótano), no está debajo de nada
    if (state.scene.floorHeight === null) { const s = stateAtTime(state, worst.t), at = placesOf(s, movers.find((m) => m.o.id === id)!)[0]; if (groundOf(state, id, 1)([at[0], at[1], Math.max(at[2], worst.z) + 0.05]) < ground - 0.005) continue }
    sunk.add(id)
    out.push({ what: "bajo el suelo", objects: [id], from: r3(deep[0].t), to: r3(deep[deep.length - 1].t), t: r3(worst.t), why: `Se mete ${r3(ground - worst.z)} m por debajo del suelo (z = ${r3(ground)}).` })
  }
  const pairs = new Map<string, Hit[]>(), met = new Set<string>()
  for (const h of hits) pairs.set(`${h.a.id}|${h.b.id}`, [...(pairs.get(`${h.a.id}|${h.b.id}`) ?? []), h])
  for (const list of pairs.values()) {
    // Al chocar, lo que cae se hunde un pelo antes de rebotar, y una mano que aprieta también: eso no es atravesar nada
    const grip = Math.max(gripping(state, list[0].a, list[0].b), gripping(state, list[0].b, list[0].a)), lets = [list[0].a, list[0].b].some((o) => whose.get(o.id)?.o.motion?.moves?.some((m) => m.fall)) ? Math.max(0.02, grip) : Math.max(0.003, grip), start = list.find((h) => h.t < 0)?.share ?? (within(worldBox(state, list[0].a), worldBox(state, list[0].b)) || within(worldBox(state, list[0].b), worldBox(state, list[0].a)) ? 1 : 0), bad = list.filter((h) => h.t >= 0 && h.share > Math.max(lets, start * 1.5))
    if (!bad.length || [[list[0].a, list[0].b], [list[0].b, list[0].a]].some(([x, floor]) => sunk.has(whose.get(x.id)?.o.id ?? "") && !whose.has(floor.id) && worldBox(state, floor).max[2] < ground + 0.005)) continue
    const worst = bad.reduce((a, b) => (b.share > a.share ? b : a))
    met.add(`${worst.a.id}|${worst.b.id}`).add(`${worst.b.id}|${worst.a.id}`)
    out.push({ what: "se atraviesan", objects: [worst.a.id, worst.b.id], from: r3(bad[0].t), to: r3(bad[bad.length - 1].t), t: r3(worst.t), why: `Donde más, "${worst.a.id}" y "${worst.b.id}" comparten el ${Math.max(1, Math.round(worst.share * 100))} % de lo que ocupa el menor.` })
  }
  out.push(...through(state, movers, from, to, met))
  return out
}
/** Empieza metido del todo en lo otro: la plataforma de un ascensor al ras del suelo. */
const within = (a: Box, b: Box): boolean => [0, 1, 2].every((k) => a.min[k] > b.min[k] - 1e-3 && a.max[k] < b.max[k] + 1e-3)
/** Lo que va tan deprisa que entre dos fotogramas pasa de un lado a otro de una pared: en ningún instante de los que se miran la toca. */
function through(state: State, movers: readonly Mover[], from: number, to: number, met: ReadonlySet<string>): Problem[] {
  const out: Problem[] = [], still = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && !o.skin && !isMoving(o) && isShown(state, o))
  for (const m of movers) {
    if (m.o.rig || !m.body.length || (m.o.motion?.moves ?? []).some((x) => x.fall || x.held)) continue
    for (const x of m.o.motion?.moves ?? []) {
      if (!x.by && !x.to && !x.path) continue
      const a = Math.max(from, x.start), b = Math.min(to, x.end), n = Math.min(240, Math.ceil((b - a) * 30))
      let was = b > a ? placesOf(stateAtTime(state, a), m)[0] : null
      for (let k = 1; was && k <= n; k++) {
        const t = a + ((b - a) * k) / n, now = placesOf(stateAtTime(state, t), m)[0], d = v3.sub(now, was), far = v3.len(d)
        if (far > 0.7 * m.size) for (const w of still) {
          if (met.has(`${m.o.id}|${w.id}`) || together(state, m.o, w)) continue
          const B = worldBox(state, w)
          if ([0, 1, 2].some((c) => Math.max(was![c], now[c]) < B.min[c] || Math.min(was![c], now[c]) > B.max[c])) continue
          const hit = probeOf(shownTriangles(w), worldMatrix(state, w)).cast(was, v3.scale(d, 1 / far), far)
          if (!hit || out.some((p) => p.objects[0] === m.o.id && p.objects[1] === w.id)) continue
          out.push({ what: "se atraviesan", objects: [m.o.id, w.id], t: r3(t), why: `"${m.o.id}" pasa de un lado a otro de "${w.id}" entre dos fotogramas, a ${Math.round((far * n) / (b - a))} m/s.` })
        }
        was = now
      }
    }
  }
  return out
}
/** Lo que al empezar se apoyaba en algo y, cuando acaba de moverse de sitio, no: se quedó corto o se pasó. */
function leftInTheAir(state: State, movers: readonly Mover[], to: number): Problem[] {
  const ground = state.scene.floorHeight ?? 0, tol = 0.002, out: Problem[] = [], rooms = new Map<State, { o: Obj; B: Box }[]>()
  /** Lo que tiene más cerca de su cuerpo, sin contar lo que va con él. */
  const nearest = (s: State, m: Mover, limit: number): { to: string; gap: number } => {
    const mine = new Set(m.body.map((o) => o.id)), body = m.body.map((o) => s.objects.get(o.id)!).filter((o) => isShown(s, o)), low = Math.min(...body.map((o) => worldBox(s, o).min[2])) - ground
    let best = { to: "suelo", gap: Math.max(0, low) }
    let all = rooms.get(s)
    if (!all) rooms.set(s, (all = [...s.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && isShown(s, o)).map((o) => ({ o, B: worldBox(s, o) }))))
    const reach = best.gap < limit ? best.gap : limit, own = body.reduce((b, o) => { const x = worldBox(s, o); return { min: v3.min(b.min, x.min), max: v3.max(b.max, x.max) } }, { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 })
    for (const { o, B } of all) {
      if (B.min[0] - own.max[0] > reach || own.min[0] - B.max[0] > reach || B.min[1] - own.max[1] > reach || own.min[1] - B.max[1] > reach || mine.has(o.id)) continue
      for (const x of body) {
        const A = worldBox(s, x), reach = Math.min(limit, best.gap), apart = Math.hypot(...[0, 1, 2].map((k) => Math.max(A.min[k] - B.max[k], B.min[k] - A.max[k], 0)))
        if (apart >= reach) continue
        const d = contact().surfaceDistance(s, x, o, reach)
        if (d && d.distance < best.gap) best = { to: o.id, gap: d.distance }
      }
    }
    return best
  }
  for (const m of movers) {
    if (!m.body.length || m.o.rig || !(m.o.motion?.moves ?? []).some((x) => x.by || x.to || x.path || x.held)) continue
    const end = Math.min(to, motionEnd(m.o)), first = stateAtTime(state, 0), last = stateAtTime(state, end)
    if (!isShown(last, last.objects.get(m.o.id)!) || v3.dist(placesOf(first, m)[0], placesOf(last, m)[0]) < 0.01 || (m.o.motion?.moves ?? []).some((x) => x.held && x.end > end)) continue
    if (nearest(first, m, tol).gap > tol) continue
    const { to: near, gap } = nearest(last, m, 0.5)
    if (gap > tol) out.push({ what: "queda en el aire", objects: [m.o.id], t: r3(end), why: `Al acabar de moverse no se apoya en nada: lo más cercano, ${near === "suelo" ? "el suelo" : `"${near}"`}, está a ${r3(gap)} m. Para dejarlo justo encima de algo, usa on: { object, side: "top" }.` })
  }
  return out
}
/** Lo que se le deja compartir a un cuerpo con algo a lo que echa la mano, o que va con ello: el roce de tocarlo y, si es un pomo o una manilla, lo que se cierra la mano en torno. 0 si no lo coge. */
function gripping(state: State, body: Obj, thing: Obj): number {
  const kin = new Set([thing.id, ...(thing.parent ? [thing.parent] : [])]), rig = body.skin && state.objects.get(body.skin.rig)
  if (!rig?.rig || !rig.motion?.moves?.some((m) => isRiding(m.goal) && (kin.has(m.goal.on) || state.objects.get(m.goal.on)?.parent === thing.id))) return 0
  const { min, max } = worldBox(state, thing), slim = [0, 1, 2].map((k) => max[k] - min[k]).sort((a, b) => a - b)[1]
  return slim < 0.04 * tall(rig.rig) * v3.len(m4.dir(worldMatrix(state, rig), [0, 0, 1])) ? 0.6 : 0.02
}
/** ¿Van juntos por oficio? Un personaje y su ropa, algo y lo que cuelga de él, la mano y lo que lleva. */
function together(state: State, a: Obj, b: Obj): boolean {
  const up = (o: Obj): Set<string> => {
    const out = new Set([o.id, ...(o.skin ? [o.skin.rig] : [])])
    for (const id of out) {
      const x = state.objects.get(id)
      if (x?.parent) out.add(x.parent)
      for (const m of x?.motion?.moves ?? []) if (m.held) out.add(m.held.on)
    }
    return out
  }
  const A = up(a), B = up(b)
  return A.has(b.id) || B.has(a.id) || [...A].some((id) => B.has(id) && state.objects.get(id)?.kind === "rig")
}
