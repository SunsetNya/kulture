// Lo que hace anim.use: de qué lado está la bisagra, si se empuja o se tira, dónde hay que ponerse y cuándo se suelta. La orden y su ayuda están en
// src/ops/use.ts.

import { type Vec3, boxCenter, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, runOp } from "../core/ops.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { type Motion } from "../core/motion.ts"
import { spotIn, stateAtTime, timeLength } from "../core/time.ts"
import { type RigDef, evalPose, tall } from "../rig/rig.ts"
import { isRestPose } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { armOf } from "../rig/tasks.ts"
import { busyUntil, groundWork, leftover, outings, storeyOf } from "./acting.ts"
import { metreOf, tipOf } from "./hands.ts"
import { LEAF, checkDrawer, hingeOf, knobsOf, matesOf, named, partToMove, swings } from "./leaves.ts"
import { footing, wholeBox, withMove } from "./motion.ts"
import { busyHands, carryAlong, unladen } from "./laden.ts"
import { withoutPart } from "./parts.ts"
import { rigObject } from "./rig.ts"

type Rig = Obj & { rig: RigDef }
const UP: Vec3 = [0, 0, 1], OF = "/", DEG = Math.PI / 180
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))
const around = (v: Vec3, deg: number): Vec3 => { const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG); return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]] }

/** Los ejes de una cosa vista desde arriba: a lo ancho y a lo fino, y lo que mide por cada uno; `c`, su centro. */
function plan(state: State, o: Obj, skip: ReadonlySet<string>): { c: Vec3; wide: Vec3; thin: Vec3; w: number; d: number; low: number; high: number } {
  const own = [o, ...descendants(state, o.id)].filter((x) => x.kind === "mesh" && x.mesh && !skip.has(x.id) && isShown(state, x, o.id)), W = worldMatrix(state, o), a = flat(m4.dir(W, [1, 0, 0])), ax: Vec3 = v3.len(a) > 1e-6 ? v3.norm(a) : [1, 0, 0], ay: Vec3 = [-ax[1], ax[0], 0], r = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity]
  for (const x of own) {
    const M = worldMatrix(state, x), { positions: q } = shownTriangles(x)
    for (let i = 0; i < q.length; i += 3) {
      const p = m4.point(M, [q[i], q[i + 1], q[i + 2]])
      for (const [k, v] of [v3.dot(p, ax), v3.dot(p, ay), p[2]].entries()) (r[2 * k] = Math.min(r[2 * k], v)), (r[2 * k + 1] = Math.max(r[2 * k + 1], v))
    }
  }
  const c = v3.add(v3.add(v3.scale(ax, (r[0] + r[1]) / 2), v3.scale(ay, (r[2] + r[3]) / 2)), [0, 0, (r[4] + r[5]) / 2]), [x, y] = [r[1] - r[0], r[3] - r[2]]
  return x >= y ? { c, wide: ax, thin: ay, w: x, d: y, low: r[4], high: r[5] } : { c, wide: ay, thin: ax, w: y, d: x, low: r[4], high: r[5] }
}
/** Hace lo que pide un anim.use. */
export function handle(tx: Tx, p: Record<string, any>): Record<string, unknown> {
  const who = rigObject(tx, p.by) as Rig, id = who.id, asked = tx.obj(p.target), body = bodyOf(who.rig)
  let thing = asked
  if (thing.id === id || thing.rig || thing.skin || thing.camera || thing.light) throw new KultureError("wrong_kind", `"${thing.id}" no es una cosa que se abra o se empuje: solo mallas y grupos.`, { path: "target" })
  const every = (body?.arms ?? []).filter((a) => a.end !== null).map((a) => armOf(who.rig, a.end!, body)!)
  if (!every.length) throw new KultureError("unsupported", `"${id}" no tiene manos.`, { path: "by" })
  for (const [k, list] of [["way", ["open"]], ["hinge", ["open"]], ["to", ["push"]]] as const) if (p[k] !== undefined && !(list as readonly string[]).includes(p.do)) throw new KultureError("bad_params", `\`${k}\` no va con ${p.do}.`, { path: k })
  const base = { open: "abrir", close: "cerrar", push: "empujar" }[p.do as "open"], has = (o: Obj, n: string): boolean => !!o.motion?.moves?.some((m) => m.name === n || m.part === n)
  let name: string = p.name ?? base
  if (p.name === undefined) for (let n = 2; has(who, name) || [thing, ...descendants(tx.state, thing.id)].some((o) => has(o, name)); n++) name = `${base}.${n}`
  const old = (who.motion?.moves ?? []).filter((m) => m.part === name), when = old.length ? Math.min(...old.map((m) => m.start)) : undefined
  for (const o of [...tx.objects.values()]) if (o.motion && (o.id === id || (o.motion.moves?.some((m) => m.part === name) && !o.motion.moves.some((m) => m.name.startsWith(`${name}/llevada`))))) tx.update(o.id, { motion: withoutPart(o.motion, name) })
  unladen(tx, id, name)
  thing = tx.obj(thing.id)
  const now = (): Rig => rigObject(tx, id) as Rig, at = (t: number): State => stateAtTime(tx.state, t), step = (what: string): string => `${name}${OF}${what}`, made: string[] = [], walks: Record<string, unknown>[] = [], out: Record<string, unknown> = {}
  const nested = (op: Record<string, unknown> & { op: string }): Record<string, any> => runOp(tx, tx.state, op, `${op.op} de «${name}»`, new Set([id, thing.id, ...mates.map((x) => x.id)])).out as Record<string, any>
  const start: number = p.start ?? when ?? Math.max(busyUntil(now()), ...[thing, ...descendants(tx.state, thing.id)].flatMap((o) => o.motion?.moves ?? []).filter((m) => m.name.endsWith(`${OF}mover`)).map((m) => m.end)), s = at(start), me = s.objects.get(id)! as Rig, size = tall(who.rig) * metreOf(s, me), foot = footing(s, me)
  // De una puerta con su marco o de un mueble, lo que se abre; con ella va el pomo que tenga al lado
  if (p.do !== "push") {
    const pick = partToMove(s, s.objects.get(thing.id)!, p.do, foot, start, size)
    thing = tx.obj(pick.o.id)
    if (thing.id !== asked.id && pick.rest.length) tx.warnings.push(`En "${asked.id}" se abren ${pick.rest.length + 1} cosas: ${p.do === "open" ? "abre" : "cierra"} "${thing.id}", la ${p.do === "open" ? "que tiene más a mano" : "última que abrió"}. Las otras: ${pick.rest.map((x) => `"${x.id}"`).slice(0, 8).join(", ")}.`)
  }
  // Con algo en una mano, con la otra
  const busy = busyHands(s, id, start), arms = every.filter((a) => !busy.has(a.bone))
  if (!arms.length) throw new KultureError("no_effect", `"${id}" tiene las manos ocupadas con ${[...new Set(busy.values())].map((x) => `"${x}"`).join(" y ")}.`, { path: "by", hint: `Que lo deje antes: anim.carry { target: "${[...busy.values()][0]}", by: "${id}", on: … }.` })
  const it = s.objects.get(thing.id)!, mates = p.do === "push" ? [] : matesOf(s, it), family = new Set([it, ...mates].flatMap((x) => [x.id, ...descendants(s, x.id).map((d) => d.id)])), here: Vec3 = [foot[0], foot[1], storeyOf(tx, s, id, start, wholeBox(s, it), family, 0.9)]
  if (!boxValid(wholeBox(s, it))) throw new KultureError("bad_params", `"${thing.id}" no tiene geometría que mover.`, { path: "target" })
  const knobs = knobsOf(s, it, mates), P = plan(s, it, new Set(knobs.map((x) => x.id)))
  const go = (stand: Vec3, face: Vec3, what: string, t: number, more: Record<string, unknown> = {}): number => {
    const o = at(t).objects.get(id)! as Rig, gone = v3.dist(flat(footing(at(t), o)), flat(stand)) > 0.02 * size
    try {
      const r = nested({ op: "anim.walk", target: id, ...(gone ? { to: stand } : {}), face, name: step(what), start: t, ...more })
      walks.push({ start: r.start, end: r.end, ...(r.length ? { length: r.length } : {}), stands: r.stands })
      for (const c of r.made ?? []) made.push(c)
      return outings(now().motion).find((x) => x.name === step(what))!.end
    } catch (e) { if (e instanceof KultureError && e.code === "no_effect") return t; throw e }
  }
  /** Echa las manos y devuelve cuándo tocan. */
  const touch = (hands: readonly (typeof arms)[number][], what: string, grip: string | null, t: number, early: number): number => {
    if (!walks.length) { const o = now(), plays = groundWork(tx, id, o.motion, t, !isRestPose(o.rig.pose) && !leftover(o), made); if (plays.length) tx.update(id, { motion: { ...now().motion, plays } }) }
    nested({ op: "anim.pose", target: id, name: step("tocar"), start: Math.max(start, t - early), bones: { ...Object.fromEntries(hands.map((a) => [a.bone, { reach: what, ...(grip ? { grip } : {}) }])), ...(body?.neck.length ? { [body.neck.at(-1)!]: { lookAt: what } } : {}) } })
    return Math.max(...(now().motion!.moves ?? []).filter((m) => m.part === step("tocar") && m.goal).map((m) => m.end)) + 0.05
  }
  const leave = (hands: readonly (typeof arms)[number][], t: number): void => void nested({ op: "anim.pose", target: id, name: step("soltar"), start: t, duration: 0.6, bones: { ...Object.fromEntries(hands.map((a) => [a.bone, { reach: null }])), ...(body?.neck.length ? { [body.neck.at(-1)!]: { lookAt: null } } : {}) } })
  /** Lo que ha movido esta cosa otra anim.use hasta entonces: para cerrar lo que se abrió. */
  const opened = (thing.motion?.moves ?? []).filter((m) => m.name.endsWith(`${OF}mover`) && m.end <= start + 1e-6).at(-1)
  // Lo que está bajo se coge agachado, y agachado las rodillas salen hacia delante: más lejos
  const knees = (z: number): number => { const x = clamp((0.52 * size - (z - here[2])) / (0.3 * size), 0, 1); return 0.13 * size * x * x * (3 - 2 * x) }
  let end: number, grab: number
  /** De los tiradores que tenga, el que queda más cerca de un sitio. */
  const knobBy = (spot: Vec3): Obj | null => (knobs.length ? knobs.reduce((a, b) => (v3.dist(boxCenter(wholeBox(s, b)), spot) < v3.dist(boxCenter(wholeBox(s, a)), spot) ? b : a)) : null), moved = [thing.id, ...mates.map((x) => x.id)]

  if (p.do === "push") {
    if (p.to && p.distance !== undefined) throw new KultureError("bad_params", "Usa `to` o `distance`, no los dos.", { path: "distance" })
    const foot: Vec3 = [P.c[0], P.c[1], P.low], d = p.to ? flat(v3.sub(p.to as Vec3, foot)) : flat(v3.sub(foot, here)), far = p.to ? v3.len(d) : (p.distance ?? 1)
    if (v3.len(d) < 1e-3) throw new KultureError("no_effect", `"${thing.id}" ya está ahí.`, { path: "to" })
    const dir = v3.norm(d), deep = Math.abs(v3.dot(dir, P.wide)) * P.w + Math.abs(v3.dot(dir, P.thin)) * P.d, stand = v3.add([foot[0], foot[1], here[2]], v3.scale(dir, -(deep / 2 + 0.27 * size))), two = arms.length > 1 ? arms.slice(0, 2) : arms
    const t = go(stand, foot, "ir", start)
    grab = touch(two, thing.id, "press", t, walks.length ? 0.25 : 0)
    // Andan a la vez: mientras la empuja, va pegada a él
    const speed = clamp(0.42 * size, 0.2, 1), came = go(v3.add(stand, v3.scale(dir, far)), v3.add(foot, v3.scale(dir, far + 1)), "empujar", grab, { speed, through: [thing.id] })
    tx.update(thing.id, { motion: withMove(tx.obj(thing.id).motion, { name: step("mover"), start: grab, end: came, ease: "linear", held: { on: id } }) })
    leave(two, came + 0.05)
    end = came
    Object.assign(out, { moves: r3(far), speed: r3(speed) })
  } else {
    const named1 = named(it, LEAF) || (thing.id !== asked.id && !/^caj|^gav|^drawer/i.test(thing.id)), leaf = P.d < (named1 ? 0.45 : 0.28) * P.w && P.high - P.low > 0.35 * P.w && (named1 || knobs.length > 0 || p.hinge !== undefined || P.w < 1.2 * size), side = Math.sign(v3.dot(v3.sub(here, P.c), P.thin)) || 1, mine = v3.scale(P.thin, side), knob = knobBy(here), hold = knob ? boxCenter(wholeBox(s, knob)) : null
    if (leaf) {
      // De qué lado gira: el contrario al tirador. Visto por quien la abre, a su izquierda está el lado contrario a su derecha
      const right = v3.cross(v3.scale(mine, -1), UP), pin = hingeOf(s, it, mates, P.c, P.wide, P.w, P.thin, P.d), told = p.hinge ? (p.hinge === "right" ? 1 : -1) : pin ? Math.sign(v3.dot(v3.sub(pin.at, flat(P.c)), right)) : hold && Math.abs(v3.dot(v3.sub(hold, P.c), right)) > 0.1 * P.w ? -Math.sign(v3.dot(v3.sub(hold, P.c), right)) : null, was = opened?.turn, side1 = told ?? -1
      if (p.do === "close" && !was) throw new KultureError("no_effect", `A "${thing.id}" no la ha abierto nadie antes del segundo ${r3(start)}.`, { path: "do", hint: "Ábrela antes con anim.use { do: \"open\" }: close deshace ese giro." })
      const pivot: Vec3 = was ? m4.point(worldMatrix(s, it), was.about as Vec3) : pin && !p.hinge ? pin.at : v3.add(flat(P.c), v3.scale(right, (side1 * P.w) / 2)), H = flat(pivot), out0 = v3.norm(was ? flat(v3.sub(P.c, H)) : v3.scale(right, -side1))
      const spin = (sign: number): Vec3 => v3.scale(v3.cross(UP, out0), sign), far = P.w, free = (sign: number): boolean => swings(s, H, out0, spin(sign), far, [P.low + 0.08 * (P.high - P.low), P.high - 0.05 * (P.high - P.low)], new Set([...family, id]))
      // Empujar: que se aleje de él. Tirar: que venga
      const away = v3.dot(spin(1), mine) < 0 ? 1 : -1, pull = p.do === "open" && (p.way ? p.way === "pull" : pin?.opens && !p.hinge && free(v3.dot(spin(1), P.thin) * pin.opens > 0 ? 1 : -1) ? v3.dot(v3.scale(P.thin, pin.opens), mine) > 0 : !free(away) && free(-away)), sign = p.do === "close" ? (v3.dot(m4.dir(worldMatrix(s, it), was!.axis as Vec3), UP) * was!.deg > 0 ? -1 : 1) : pull ? -away : away, deg = p.do === "close" ? Math.abs(was!.deg) : p.degrees
      const v = spin(sign), hand = arms.length < 2 ? arms[0] : arms.find((a) => (v3.dot(v3.cross(v, UP), out0) > 0 ? a.side < 0 : a.side > 0)) ?? arms[0], lead = 0.1 * size
      // Empujando, delante del tirador por el lado contrario a donde va; tirando, fuera de lo que barre la hoja
      const reach = hold && p.do === "open" ? v3.dot(flat(v3.sub(hold, H)), out0) : 0.84 * far, low = knees(hold ? hold[2] : P.c[2]), spot = v3.add([H[0], H[1], here[2]], pull ? v3.add(v3.scale(out0, Math.sqrt(Math.max(0.6 * far * far, (far + 0.15 * size) ** 2 - (0.24 * size + low) ** 2))), v3.scale(v, 0.24 * size + low)) : v3.add(v3.scale(out0, reach - lead), v3.scale(v, -(P.d / 2 + 0.25 * size + low)))), look = v3.add([H[0], H[1], P.c[2]], v3.scale(out0, reach))
      const t = go(spot, look, "ir", start)
      grab = touch([hand], knob && (pull || p.do === "open") ? knob.id : thing.id, knob && (pull || p.do === "open") ? null : "press", t, walks.length ? 0.25 : 0)
      const long = 0.7 + deg / 90
      // El eje, donde estén las bisagras o, si no se ven, en la cara por la que se abre: girando por la mitad del grueso, el canto se metería en el marco
      const axle = was || (pin && !p.hinge && v3.dot(P.thin, v) * pin.opens > 0) ? pivot : v3.add(pivot, v3.scale(v, Math.max(0, P.d / 2 - v3.dot(flat(v3.sub(pivot, P.c)), v))))
      for (const one of moved) nested({ op: "anim.tween", target: one, turn: sign * deg, axis: "z", pivot: axle, start: grab, duration: long, name: step("mover") })
      end = grab + long
      // La suelta cuando se le iría de la mano: el resto lo hace sola
      const s1 = at(t), o1 = s1.objects.get(id)! as Rig, e = evalPose(o1.rig.bones, o1.rig.pose), i = e.index.get(hand.top)!, j = e.index.get(hand.low)!, S1 = m4.point(worldMatrix(s1, o1), e.head[i]), full = (v3.dist(e.head[i], e.head[j]) + v3.dist(e.head[j], e.tail[e.index.get(hand.bone)!])) * metreOf(s1, o1), goal = (now().motion?.moves ?? []).filter((q) => q.bone === hand.bone && q.goal).at(-1)!.goal!
      // Tirando, además, antes de que el canto le pase por delante: con la hoja a dos tercios, la mano ya no la sujeta desde ese lado
      const most = pull ? Math.max(0.95 * full, Math.min(1.1 * full, v3.dist(spotIn(at(grab), goal)!, S1) + 0.03 * size)) : 1.1 * full, turned = (p: Vec3): number => Math.acos(clamp(v3.dot(v3.norm(flat(v3.sub(p, H))), out0), -1, 1))
      let last = grab
      for (let k = 1; k <= 24; k++) {
        const p = spotIn(at(grab + (long * k) / 24), goal)!
        if (v3.dist(p, S1) > most || (pull && turned(p) > 1)) break
        last = grab + (long * k) / 24
      }
      leave([hand], Math.max(grab + 0.12, last - 0.12))
      Object.assign(out, { way: pull ? "pull" : "push", degrees: r3(sign * deg), hinge: v3.dot(flat(v3.sub(H, P.c)), right) > 0 ? "right" : "left", hand: hand.bone, leaves: r3(Math.max(grab + 0.12, last - 0.12)) })
      if (told === null && !was) tx.warnings.push(`No se ve de qué lado gira "${thing.id}": la bisagra, a la izquierda de quien la abre. Si es del otro: hinge: "right".`)
    } else {
      // Un cajón: sale hacia el lado del tirador o, sin él, hacia quien lo abre
      if (p.do === "open") checkDrawer(s, it, knobs.length, { w: P.w, d: P.d, low: P.low, high: P.high }, size, p.distance !== undefined)
      const dirs = [P.wide, P.thin].flatMap((d) => [d, v3.scale(d, -1)]), to = hold ? flat(v3.sub(hold, P.c)) : flat(v3.sub(here, P.c)), was = opened?.by
      if (p.do === "close" && !was) throw new KultureError("no_effect", `"${thing.id}" no lo ha abierto nadie antes del segundo ${r3(start)}.`, { path: "do", hint: "Ábrelo antes con anim.use { do: \"open\" }." })
      const up = it.parent ? worldMatrix(s, s.objects.get(it.parent)!) : m4.identity(), back = was ? flat(m4.dir(up, was as Vec3)) : null, dir = back ? v3.norm(back) : dirs.reduce((a, b) => (v3.dot(b, to) > v3.dot(a, to) ? b : a)), deep = Math.abs(v3.dot(dir, P.wide)) * P.w + Math.abs(v3.dot(dir, P.thin)) * P.d, far = back ? v3.len(back) : (p.distance ?? 0.75 * deep)
      const front = v3.add([P.c[0], P.c[1], here[2]], v3.scale(dir, deep / 2)), hand = arms.find((a) => a.side < 0) ?? arms[0], across = v3.cross(v3.scale(dir, -1), UP), t = go(v3.add(front, v3.add(v3.scale(dir, knees(P.c[2]) + (p.do === "open" ? far + 0.17 * size : 0.18 * size)), v3.scale(across, hand.side < 0 ? -0.1 * size : 0.1 * size))), v3.add(front, v3.scale(across, hand.side < 0 ? -0.1 * size : 0.1 * size)), "ir", start)
      grab = touch([hand], knob ? knob.id : thing.id, knob ? null : "press", t, walks.length ? 0.25 : 0)
      const long = 0.55 + 0.9 * Math.sqrt(far / size)
      for (const one of moved) nested({ op: "anim.tween", target: one, ...(it.parent ? { move: m4.dir(m4.invert(up), v3.scale(dir, p.do === "open" ? far : -far)) } : { move: v3.scale(dir, p.do === "open" ? far : -far) }), start: grab, duration: long, name: step("mover") })
      end = grab + long
      leave([hand], end + 0.05)
      Object.assign(out, { way: p.do === "open" ? "pull" : "push", distance: r3(far), hand: hand.bone, leaves: r3(end + 0.05) })
    }
  }
  // Todo es de la misma orden: se cambia y se borra junto
  const gather = (motion: Motion): Motion => ({ ...motion, ...(motion.moves ? { moves: motion.moves.map((m) => ((m.part ?? m.name).startsWith(name + OF) ? { ...m, part: name } : m)) } : {}), ...(motion.plays ? { plays: motion.plays.map((x) => (x.part?.startsWith(name + OF) ? { ...x, part: name } : x)) } : {}) })
  for (const o of [now(), ...moved.map((x) => tx.obj(x))] as Obj[]) if (o.motion) tx.update(o.id, { motion: gather(o.motion) })
  // Lo que lleva en la otra mano se inclina con él, y vuelve
  if (busy.size) carryAlong(tx, id, name, Math.max(start, grab - 0.9), Math.max(end, ...(now().motion!.moves ?? []).filter((m) => m.part === name && m.goal === null).map((m) => m.end)), false, (x) => (at(x).objects.get(id) as Rig).rig.pose, thing.id)
  tx.focus(thing.id)
  // Que la mano no se separe de ella mientras la mueve
  const until = (out.leaves as number | undefined) ?? end, slips = Array.from({ length: 9 }, (_, k) => grab + ((until - 0.02 - grab) * k) / 8).map((t) => { const x = at(t); return { t, gap: Math.max(...(now().motion!.moves ?? []).filter((m) => m.part === name && m.bone !== undefined && m.goal).map((m) => v3.dist(spotIn(x, m.goal!)!, tipOf(x, id, m.bone!, m.grip?.at ?? 1)))) } }), worst = slips.reduce((a, b) => (b.gap > a.gap ? b : a))
  if (worst.gap > 0.02 * size) tx.warnings.push(`En el segundo ${r3(worst.t)} la mano está a ${r3(worst.gap)} m de "${thing.id}".`)
  return { id: thing.id, ...(thing.id !== asked.id ? { of: asked.id } : {}), by: id, name, does: p.do, start: r3(start), touches: r3(grab), end: r3(end), ...out, ...(walks.length ? { walks } : {}), ...(made.length ? { made: [...new Set(made)] } : {}), at: rv(boxCenter(wholeBox(at(end), at(end).objects.get(thing.id)!))), sceneLength: r3(timeLength(tx.state)) }
}
