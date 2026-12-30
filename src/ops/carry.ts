// «Coge la taza y déjala en la estantería»: una orden que son ocho. Ir hasta ella si no se alcanza, cogerla, traérsela al cuerpo, andar
// con ella, arrimarse al otro sitio, dejarla, soltarla y volver a la postura de antes. Aquí se decide qué manos usa, dónde se pone
// en cada lado, dónde cabe la cosa y a qué segundo pasa cada cosa.
//
// Mientras va cogida, lo que manda es la cosa: va con el cuerpo, derecha, y acaba justo donde se dijo; las manos van con ella.

import { type Box, type Vec3, boxCenter, boxSize, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { type Motion, type Move } from "../core/motion.ts"
import { spotIn, stateAtTime, timeLength } from "../core/time.ts"
import { Probe } from "../query/probe.ts"
import { handleOf } from "../query/handle.ts"
import { type RigDef, evalPose, tall } from "../rig/rig.ts"
import { isRestPose } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { type Arm, armOf } from "../rig/tasks.ts"
import { type Land, busyUntil, groundWork, landOf, leftover, outings, restingOn, standBy } from "./acting.ts"
import { deedOf, metreOf, stoop, tipOf } from "./hands.ts"
import { LONGEST, footing, sceneWith, wholeBox, withMove } from "./motion.ts"
import { carryAlong, unladen } from "./laden.ts"
import { withoutPart } from "./parts.ts"
import { boneIndex, rigObject } from "./rig.ts"
import { placementParams } from "./util.ts"

type Rig = Obj & { rig: RigDef }
const UP: Vec3 = [0, 0, 1]
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))

/** Lo que tarda una mano en llevar algo tan lejos, en segundos. `far`: en alturas del cuerpo. */
const takes = (far: number): number => clamp(0.4 + 0.65 * Math.sqrt(far), 0.45, 1.4)
/** Entre lo que es de esta orden y el resto del nombre de cada paso suyo. */
const OF = "/"

/** Con qué manos lo coge: las que se digan o, si no, la derecha (o la que esté libre), o las dos si es grande. */
function handsFor(o: Rig, asked: unknown, box: Box, metre: number, t: number, haft: (hand: number) => boolean): Arm[] {
  const body = bodyOf(o.rig), arms = (body?.arms ?? []).filter((a) => a.end !== null).map((a) => armOf(o.rig, a.end!, body)!)
  if (!arms.length) throw new KultureError("unsupported", `"${o.id}" no tiene brazos con los que coger nada.`, { path: "by", hint: "Un brazo son dos huesos seguidos que salen del tronco a un lado, y una mano. Para que algo vaya con él sin manos: anim.hold." })
  if (asked !== undefined) {
    const names = (Array.isArray(asked) ? asked : [asked]) as string[]
    return names.map((name, i) => {
      boneIndex(o.rig, name, Array.isArray(asked) ? `bone[${i}]` : "bone")
      const arm = arms.find((a) => a.bone === name)
      if (!arm) throw new KultureError("bad_params", `«${name}» no es una mano.`, { path: "bone", hint: `Manos: ${arms.map((a) => a.bone).join(", ")}.` })
      return arm
    })
  }
  const hand = Math.max(...arms.map((a) => { const b = o.rig.bones.find((x) => x.name === a.bone)!; return v3.dist(b.head, b.tail) })) * metre, size = boxSize(box)
  // Ocupada: su último encargo antes de ese segundo es estar en algún sitio
  const free = arms.filter((a) => !(o.motion?.moves ?? []).filter((m) => m.bone === a.bone && m.goal !== undefined && m.start <= t + 1e-6).toSorted((x, y) => x.start - y.start).at(-1)?.goal)
  if (Math.min(size[0], size[1]) > 1.25 * hand && arms.length > 1 && free.length && !haft(hand)) {
    if (free.length > 1) return free.slice(0, 2)
    const full = arms.find((a) => !free.includes(a))!
    throw new KultureError("no_effect", `Eso se coge con las dos manos, y "${o.id}" tiene ocupada «${full.bone}».`, { path: "target", hint: `Que deje antes lo que lleva: otra anim.carry de ello, con \`on\`. O que lo coja como pueda, con una: bone: "${free[0].bone}".` })
  }
  const one = free.find((a) => a.side < 0) ?? free[0]
  if (!one) throw new KultureError("bad_params", `En el segundo ${r3(t)} "${o.id}" tiene las manos ocupadas.`, { path: "start", hint: `Que suelte antes lo que lleva: anim.pose { target: "${o.id}", bones: { "${arms[0].bone}": { reach: null } }, start: … }, u otra anim.carry de lo que lleva con \`on\`.` })
  return [one]
}

/** ¿Alcanza un sitio (o la cosa) desde donde está, sin girarse ni doblarse demasiado? */
function within(tx: Tx, id: string, arms: readonly Arm[], t: number, to: string | readonly Vec3[], grips?: readonly Move["grip"][]): boolean {
  const o = rigObject(tx, id) as Rig, end = t + 1, before = sceneWith(tx, o, o.motion, end), now = before.objects.get(id)! as Rig, W = worldMatrix(before, now)
  const goals = arms.map((arm, i): Move => ({ name: `${arm.bone}?`, bone: arm.bone, start: t, end, ease: "smooth", ...(typeof to === "string" ? deedOf(tx, before, now, { bone: arm.bone, verb: "reach", v: { reach: to }, arm }, arms.length > 1).move : { goal: to[i], grip: grips?.[i] ?? { at: 0.6 } }) }))
  const then = sceneWith(tx, o, { ...o.motion, moves: [...(o.motion?.moves ?? []), ...goals] }, end), ahead = v3.norm(flat(m4.dir(W, [0, -1, 0]))), at = footing(before, now), size = tall(o.rig) * metreOf(before, now)
  const turned = goals.some((m) => { const d = flat(v3.sub(spotIn(then, m.goal!)!, at)); return v3.len(d) > 0.05 * size && v3.dot(v3.norm(d), ahead) < 0.5 })
  return !turned && (stoop(then, id)?.lean ?? 0) - (stoop(before, id)?.lean ?? 0) < 50 && goals.every((m) => v3.dist(spotIn(then, m.goal!)!, tipOf(then, id, m.bone!, m.grip?.at ?? 1)) < 0.01 * size)
}

/** Un sitio libre encima de algo para dejar una cosa, cerca de un borde al que uno se pueda arrimar: dónde queda la mitad de su base, y desde dónde la deja. */
function roomOn(state: State, who: Rig, on: Obj, thing: Obj, box: Box, from: Vec3, shift: number, land: Land | null): { spot: Vec3; stand: Vec3 } | null {
  const top = wholeBox(state, on), size = tall(who.rig) * metreOf(state, who), flatHalf = v3.scale(boxSize(box), 0.5), own = new Set([thing.id, ...descendants(state, thing.id).map((d) => d.id)]), mine = new Set([on.id, ...descendants(state, on.id).map((d) => d.id)])
  const meshes = [...state.objects.values()].filter((m) => m.kind === "mesh" && m.mesh && !own.has(m.id) && m.skin?.rig !== who.id && isShown(state, m)), floor = meshes.filter((m) => mine.has(m.id)).map((m) => { const t = shownTriangles(m); return new Probe(t.positions, t.normals, worldMatrix(state, m)) })
  const others = meshes.filter((m) => !mine.has(m.id)).map((m) => worldBox(state, m)).filter((b) => b.max[2] > top.max[2] + 0.003 && b.min[2] < top.max[2] + 2 * flatHalf[2])
  const height = (x: number, y: number): number => Math.max(-Infinity, ...floor.map((f) => f.cast([x, y, top.max[2] + 1], [0, 0, -1])?.point[2] ?? -Infinity))
  const thin = Math.min(flatHalf[0], flatHalf[1]), lo = [0, 1].map((k) => Math.min(top.min[k] + thin + 0.01 * size, (top.min[k] + top.max[k]) / 2)), hi = [0, 1].map((k) => Math.max(top.max[k] - thin - 0.01 * size, (top.min[k] + top.max[k]) / 2)), N = 12
  // Al llegar mirará hacia otro lado que al cogerla, y la cosa habrá girado con él
  const ahead = flat(m4.dir(worldMatrix(state, who), [0, -1, 0])), spots: { spot: Vec3; stand: Vec3; cost: number }[] = []
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const x = lo[0] + ((hi[0] - lo[0]) * i) / N, y = lo[1] + ((hi[1] - lo[1]) * j) / N, gap = 0.015 * size, z = height(x, y)
    if (!(z > top.max[2] - 0.02)) continue
    const spot: Vec3 = [x, y, z], there = { min: v3.sub(spot, [flatHalf[0], flatHalf[1], 0]), max: v3.add(spot, [flatHalf[0], flatHalf[1], 2 * flatHalf[2]]) }, s = standBy(state, who, there, on, from, { shift, skip: own, land }), way = land ? land.ground.walk(land.flood, s.stand) : v3.dist(flat(s.stand), flat(from))
    const face = flat(v3.sub(spot, s.stand)), turn = Math.atan2(ahead[0] * face[1] - ahead[1] * face[0], ahead[0] * face[0] + ahead[1] * face[1]), k = Math.abs(Math.cos(turn)), q = Math.abs(Math.sin(turn)), half: Vec3 = [flatHalf[0] * k + flatHalf[1] * q, flatHalf[0] * q + flatHalf[1] * k, flatHalf[2]]
    if (x - half[0] < top.min[0] || x + half[0] > top.max[0] || y - half[1] < top.min[1] || y + half[1] > top.max[1]) continue
    if (others.some((b) => x + half[0] + gap > b.min[0] && x - half[0] - gap < b.max[0] && y + half[1] + gap > b.min[1] && y - half[1] - gap < b.max[1])) continue
    // Que apoye entera: en medio y hacia sus cuatro esquinas, a la misma altura
    if (![-0.95, 0.95].every((a) => [-0.95, 0.95].every((b) => Math.abs(height(x + a * half[0], y + b * half[1]) - z) < 0.004))) continue
    // Ni en el canto ni donde haya que echarse encima; y a igualdad, por el medio
    const ideal = 0.12 * size + thin, middle = Math.hypot(x - (top.min[0] + top.max[0]) / 2, y - (top.min[1] + top.max[1]) / 2)
    spots.push({ spot, stand: s.stand, cost: Math.min(1e6, 0.25 * way) + 6 * Math.max(0, s.away - ideal) + 12 * Math.max(0, ideal - s.away) + 0.3 * middle })
  }
  return spots.length ? spots.reduce((a, b) => (b.cost < a.cost ? b : a)) : null
}

defineOp({
  name: "anim.carry",
  label: "Coger y llevar",
  summary:
    "Un personaje coge una cosa y la deja en otro sitio, todo en una orden: anda hasta ella si no la alcanza, se inclina o se agacha, la coge (con las dos manos si es grande, por el mango si es una herramienta o una sartén), va con ella delante, también por las escaleras si es en otra planta, y la deja justo encima de otra (`on`, en un hueco libre) o en un punto (`to`). Sin `on` ni `to` se queda con ella en las manos, y otra anim.carry la deja después. Devuelve en qué segundo la coge y en cuál la suelta.",
  params: {
    target: S.ref("Lo que coge: un objeto o un grupo."),
    by: S.ref("Quién: un personaje (su esqueleto)."),
    on: S.obj({ object: S.ref("Sobre qué."), side: placementParams.on.props!.side, gap: placementParams.on.props!.gap, offset: S.vec3("Apartado del centro, en el mundo. Sin decirlo, en el hueco libre que quede más a mano.", { optional: true }) }, "Dónde la deja: encima (o a un lado) de otro objeto. Solo el nombre: encima, donde quepa.", { optional: true, short: "object" }),
    to: S.vec3("Dónde la deja: el punto del mundo en el que queda la mitad de su base.", { optional: true }),
    bone: S.any('Con qué mano: "mano.r", o las dos, ["mano.l", "mano.r"]. Sin decirlo, la derecha, o las dos si es grande.', { optional: true }),
    grip: S.enum(["side", "top", "handle"], "Cómo la coge: side de lado (una taza), top con la palma encima (un libro), handle por el mango (un martillo, una sartén). Sin decirlo, según su forma.", { optional: true }),
    name: S.str("Nombre de la orden. Si el personaje ya tiene una así, la sustituye entera.", { optional: true }),
    start: S.num("Segundo en que empieza. Sin decirlo, detrás de lo que ya haga.", { optional: true, min: 0 }),
    walk: S.bool("Anda hasta donde haga falta. Con false, lo hace todo desde donde está.", { default: true }),
    run: S.bool("Va corriendo de un sitio a otro.", { optional: true }),
    speed: S.num("A cuántos metros por segundo anda.", { optional: true, min: 0.05, max: 20 }),
  },
  examples: [{ target: "taza", by: "esqueleto", on: "estanteria" }, { target: "caja", by: "esqueleto", to: [2, 1, 0], start: 1 }, { target: "taza", by: "esqueleto" }],
  run(tx, p) {
    if (p.on && p.to) throw new KultureError("bad_params", "Usa `on` o `to`, no los dos.", { path: "to" })
    const who = rigObject(tx, p.by) as Rig, id = who.id, thing = tx.obj(p.target), family = new Set([thing.id, ...descendants(tx.state, thing.id).map((d) => d.id)])
    if (thing.id === id || thing.skin?.rig === id) throw new KultureError("bad_params", `"${id}" no puede cogerse a sí mismo.`, { path: "target" })
    if (thing.rig || thing.camera || thing.light) throw new KultureError("wrong_kind", `"${thing.id}" no es una cosa que se coja: solo mallas y grupos.`, { path: "target" })
    let name: string = p.name ?? "llevar"
    const has = (o: Obj, n: string): boolean => !!o.motion?.moves?.some((m) => m.name === n || m.part === n)
    if (p.name === undefined) for (let n = 2; has(who, name) || has(thing, name); n++) name = `llevar.${n}`
    // Si ya había una con ese nombre, cuando estaba
    const old = (who.motion?.moves ?? []).filter((m) => m.part === name), when = old.length ? Math.min(...old.map((m) => m.start)) : undefined
    for (const o of [who, thing] as Obj[]) if (o.motion) tx.update(o.id, { motion: withoutPart(o.motion, name) })
    unladen(tx, id, name)
    const now = (): Rig => rigObject(tx, id) as Rig, mine = (): Obj => tx.obj(thing.id), at = (t: number): State => stateAtTime(tx.state, t), step = (what: string): string => `${name}${OF}${what}`
    const nested = (op: Record<string, unknown> & { op: string }): Record<string, any> => runOp(tx, tx.state, op, `${op.op} de «${name}»`, new Set([id, thing.id, ...(p.on ? [p.on.object] : [])])).out as Record<string, any>
    const busy = [busyUntil(now()), ...(now().motion?.moves ?? []).filter((m) => m.bone !== undefined).map((m) => m.end)], start: number = p.start ?? when ?? Math.max(0, ...busy), held = mine().motion?.moves?.find((m) => m.held?.on === id && m.start <= start + 1e-6 && m.end > start + 1e-6)
    const first = at(start), size = tall(who.rig) * metreOf(first, first.objects.get(id)!), body = bodyOf(who.rig), head = body?.neck.at(-1), walks: Record<string, unknown>[] = [], made: string[] = [], out: Record<string, unknown> = {}
    const box0 = wholeBox(first, first.objects.get(thing.id)!)
    if (!boxValid(box0)) throw new KultureError("bad_params", `"${thing.id}" no tiene geometría que coger.`, { path: "target" })
    // Si ya la lleva, con las manos con las que la lleva
    const arms = held ? (now().motion!.moves ?? []).filter((m) => m.bone !== undefined && m.goal && !Array.isArray(m.goal) && "on" in m.goal && m.goal.on === thing.id).map((m) => m.bone!).filter((b, i, l) => l.indexOf(b) === i).map((b) => armOf(who.rig, b, body)!) : handsFor(now(), p.bone, box0, metreOf(first, first.objects.get(id)!), start, (hand) => (p.grip ? p.grip === "handle" : handleOf(first, first.objects.get(thing.id)!, hand) !== null))
    const shift = arms.length === 1 ? 0.1 * size * (arms[0].side || -1) : 0
    let t = start
    const standing = (s: State): Vec3 => footing(s, s.objects.get(id)!)
    /** Va a ponerse en un sitio mirando a otro. Devuelve cuándo ha llegado; si ya está bien puesto, enseguida. */
    const go = (stand: Vec3, face: Vec3, what: string, t: number): number => {
      const o = at(t).objects.get(id)! as Rig, gone = v3.dist(flat(footing(at(t), o)), flat(stand)) > 0.02 * size
      try {
        const r = nested({ op: "anim.walk", target: id, ...(gone ? { to: stand } : {}), face, name: step(what), start: t, ...(p.run !== undefined ? { run: p.run } : {}), ...(p.speed !== undefined ? { speed: p.speed } : {}) })
        walks.push({ start: r.start, end: r.end, ...(r.length ? { length: r.length } : {}), stands: r.stands })
        for (const c of r.made ?? []) made.push(c)
        // El segundo exacto, no el redondeado de la respuesta
        return outings(now().motion).find((x) => x.name === step(what))!.end
      } catch (e) {
        if (e instanceof KultureError && e.code === "no_effect") return t
        throw e
      }
    }

    /**
     * Mueve la cosa sin arrastrarla ni meterla en lo que tiene debajo: si sube, primero sube (y si es para dejarla, un poco de más) y luego se acerca; si baja, primero se aparta. Es un solo
     * movimiento, en curva: si fueran dos y el segundo empezara ya cogida, no giraría con quien la lleva. `put`: dónde acaba, si tiene que ser justo
     * ahí. Devuelve cuándo llega.
     */
    const bring = (what: string, d: Vec3, start: number, put: Record<string, unknown> | null): number => {
      const far = Math.hypot(d[0], d[1]), rise = Math.abs(d[2]), long = takes((far + rise) / size)
      if (far > 0.04 * size && rise > 0.06 * size) {
        const base = bottomOf(at(start), thing.id), end = v3.add(base, d), over = put && d[2] > 0 ? 0.035 * size : 0
        // De debajo de una mesa sale primero hacia fuera, a ras de suelo; y hasta que no la ha librado no sube
        const clear = d[2] > 0 ? outOf(at(start), standing(at(start)), thing.id, size)?.at : null
        if (clear) {
          nested({ op: "anim.path", target: thing.id, path: [clear, [clear[0], clear[1], end[2] + over], ...(v3.dist(flat(clear), flat(end)) > 0.02 * size ? [end] : [])], bend: 0.35 * rise, front: null, ease: "smooth", start, duration: 1.5 * long, name: step(what) })
          return start + 1.5 * long
        }
        nested({ op: "anim.path", target: thing.id, path: [...(d[2] > 0 ? [[base[0], base[1], end[2] + over], ...(over ? [[end[0], end[1], end[2] + over]] : [])] : [[end[0], end[1], base[2]]]), end], bend: 0.5 * Math.min(far, rise), front: null, ease: "smooth", start, duration: 1.1 * long, name: step(what) })
        return start + 1.1 * long
      }
      nested({ op: "anim.tween", target: thing.id, start, duration: long, name: step(what), ...(put ?? { move: d }), ...(far > 0.04 * size ? { lift: Math.min(0.05 * size, 0.25 * far) } : {}) })
      return start + long
    }

    // ---- coger
    let grab = start, upright = first, bends: [number, number][] = [], down = Infinity
    if (!held) {
      let walked = false
      if (p.walk && !within(tx, id, arms, t, thing.id)) {
        const s = at(t), here = footing(s, s.objects.get(id)!), it = s.objects.get(thing.id)!, box = wholeBox(s, it), on = restingOn(s, it, box), spot = standBy(s, s.objects.get(id)! as Rig, box, on, here, { shift, skip: family, land: landOf(tx, s, id, t, [boxCenter(box)], family, on ? wholeBox(s, on) : box), ...(arms.length > 1 ? { square: facesOf(s, it) } : {}) })
        // Bajo una mesa: algo más apartado, que al agacharse la cabeza se va hacia delante
        const lid = outOf(s, spot.stand, thing.id, size), c = boxCenter(box), off = lid ? Math.min(lid.far + 0.25 * size, 0.5 * size) : 0
        t = go(lid && lid.far + 0.15 * size < off ? [c[0] + lid.way[0] * off, c[1] + lid.way[1] * off, spot.stand[2]] : spot.stand, c, "ir", t)
        walked = true
      }
      if (!walks.length) {
        const o = now(), plays = groundWork(tx, id, o.motion, t, !isRestPose(o.rig.pose) && !leftover(o), made)
        if (plays.length) tx.update(id, { motion: { ...now().motion, plays } })
      }
      let reach = Math.max(0, t - (walked && walks.length ? 0.3 : 0))
      // Cómo está justo antes de echarse a por ella: si estaba tumbado, para andar se ha levantado
      if (walked && walks.length) upright = at(reach)
      // A lo alto se llega por delante: si la mano sube derecha, atraviesa la balda
      const s = at(t), one = s.objects.get(id)! as Rig, it = boxCenter(wholeBox(s, s.objects.get(thing.id)!)), W = worldMatrix(s, one)
      if (it[2] - footing(s, one)[2] > 0.58 * size) {
        const back = v3.scale(v3.norm(flat(m4.dir(W, [0, 1, 0]))), 0.17 * size), side = v3.norm(flat(m4.dir(W, [1, 0, 0])))
        nested({ op: "anim.pose", target: id, name: step("alargar"), start: reach, duration: 0.6, bones: Object.fromEntries(arms.map((a) => [a.bone, { reach: v3.add(it, v3.add(back, v3.add(v3.scale(side, (arms.length > 1 ? 0.12 : 0.02) * size * a.side), [0, 0, 0.03 * size]))) }])) })
        reach += 0.36
      }
      // A lo que está debajo de una mesa, primero se agacha fuera y luego mete el brazo: si no, da con la cabeza en el tablero
      const under = outOf(s, standing(s), thing.id, size)?.at
      if (under) {
        nested({ op: "anim.pose", target: id, name: step("agacharse"), start: reach, duration: 0.85, bones: Object.fromEntries(arms.map((a) => [a.bone, { reach: v3.add(under, v3.add([0, 0, 0.05 * size], v3.scale(v3.norm(flat(m4.dir(W, [1, 0, 0]))), arms.length > 1 ? 0.12 * size * a.side : 0))) }])) })
        reach += 0.6
      }
      down = reach
      const r = nested({ op: "anim.pose", target: id, name: step("coger"), start: reach, bones: { ...Object.fromEntries(arms.map((a) => [a.bone, { reach: thing.id, ...(p.grip ? { grip: p.grip } : {}) }])), ...(head ? { [head]: { lookAt: thing.id } } : {}) } })
      out.grip = r.bones[arms[0].bone].grip
      grab = Math.max(...(now().motion!.moves ?? []).filter((m) => (m.part ?? m.name) === step("coger") && m.goal).map((m) => m.end)) + 0.06
    }

    // ---- adónde va
    const goal = p.on || p.to ? destination(tx, at(grab), id, thing.id, p, shift, grab) : null
    const contacts = (s: State): Vec3[] => arms.map((a) => { const m = (now().motion!.moves ?? []).filter((x) => x.bone === a.bone && x.goal && !Array.isArray(x.goal)).at(-1)!; return spotIn(s, m.goal!)! })
    /** Cómo tiene puestas las manos, visto desde el mundo. */
    const grips = (x: State): Move["grip"][] => arms.map((a) => { const m = (now().motion!.moves ?? []).filter((q) => q.bone === a.bone && q.goal && !Array.isArray(q.goal)).at(-1)!, F = worldMatrix(x, x.objects.get(thing.id)!), way = (v: Vec3 | undefined): Vec3 | undefined => v && v3.norm(m4.dir(F, v)); return { ...m.grip, ...(m.grip?.palm ? { palm: way(m.grip.palm) } : {}), ...(m.grip?.fingers ? { fingers: way(m.grip.fingers) } : {}) } as Move["grip"] })
    // Que llegue al sitio, y también por el camino
    const near = !!goal && [1, 0.5].every((u) => within(tx, id, arms, grab, contacts(at(grab)).map((c) => v3.add(c, v3.scale(v3.sub(goal.spot, bottomOf(at(grab), thing.id)), u))), grips(at(grab))))
    /** Lo más que se separan las manos de ella, y cuándo. */
    const slack = (end: number, parts = 12): { t: number; gap: number } => { const reaches = (now().motion!.moves ?? []).filter((m) => m.bone !== undefined && m.goal && !Array.isArray(m.goal) && "on" in m.goal && family.has(m.goal.on) && arms.some((a) => a.bone === m.bone)); return Array.from({ length: parts + 1 }, (_, i) => grab + ((end - grab) * i) / parts).map((x) => { const s = at(x); return { t: x, gap: Math.max(...reaches.map((m) => v3.dist(spotIn(s, m.goal!)!, tipOf(s, id, m.bone!, m.grip?.at ?? 1)))) } }).reduce((a, b) => (b.gap > a.gap ? b : a)) }
    const rest = [now().motion, mine().motion] as const
    /** Lo que va detrás de cogerla. `stays`: se la acerca al cuerpo y, si hay que dejarla, va andando. Devuelve cuándo la suelta. */
    const finish = (stays: boolean): number => {
      t = grab
      bends = []
      if (!held && stays) {
        // Se la trae al cuerpo: los codos doblados, delante de la mano que la lleva o, con las dos, delante de la barriga
        const by = towardBody(upright, at(grab), id, thing.id, arms, contacts(at(grab)), size)
        t = v3.len(by) > 1e-4 ? bring("subir", by, grab, null) : grab + takes(0)
        if (head) look(tx, id, head, step("coger"), grab + 0.15, null)
      }
      if (stays && down < Infinity) bends.push([down, t])
      // Cogida: va con él entero, no con la mano, que se mueve al andar. La mano va con ella
      const hold = (end: number): void => {
        // Si ya la llevaba, el último trecho: por el camino puede haberse levantado de una silla, y desde entonces va de otra manera
        const last = held && (mine().motion?.moves ?? []).filter((m) => m.held?.on === id && m.end > held.start).sort((a, b) => a.start - b.start).at(-1)
        tx.update(thing.id, { motion: withMove(mine().motion, last ? { ...last, end } : { name: step("cogida"), start: grab, end, ease: "linear", held: { on: id } }) })
      }
      hold(LONGEST)

      // ---- dejar
      let end = t
      if (goal) {
        let from = t
        if (stays) {
          const arrives = go(goal.stand, goal.spot, "volver", held ? t : grab + 0.7 * (t - grab))
          from = Math.max(t, arrives - 0.15)
        }
        end = bring("dejar", v3.sub(goal.spot, bottomOf(at(from), thing.id)), from, goal.put)
        hold(end)
        if (head) look(tx, id, head, step("coger"), Math.max(grab, from - 0.35), goal.spot), look(tx, id, head, step("coger"), end + 0.05, null)
        // De lo alto, la mano sale antes hacia atrás: si cae sin más, se mete en la balda. Y de agachado se tarda más en ponerse derecho
        const s = at(end), high = goal.spot[2] - footing(s, s.objects.get(id)!)[2] > 0.5 * size, back = v3.scale(v3.norm(flat(m4.dir(worldMatrix(s, s.objects.get(id)!), [0, 1, 0]))), 0.2 * size), let0 = end + 0.06, hips = (x: State): number => { const o = x.objects.get(id)! as Rig, e = evalPose(o.rig.bones, o.rig.pose); return m4.point(worldMatrix(x, o), e.head[e.index.get(body?.root ?? o.rig.bones[0].name)!])[2] }, low = clamp((hips(upright) - hips(s)) / (0.22 * size), 0, 1)
        if (high) nested({ op: "anim.pose", target: id, name: step("apartar"), start: let0, duration: 0.42, bones: Object.fromEntries(arms.map((a, i) => [a.bone, { reach: v3.add(contacts(s)[i], v3.add(back, [0, 0, 0.035 * size])) }])) })
        nested({ op: "anim.pose", target: id, name: step("soltar"), start: high ? let0 + 0.34 : let0, duration: 0.55 + 0.6 * low, bones: Object.fromEntries(arms.map((a) => [a.bone, { reach: null }])) })
        Object.assign(out, { leaves: r3(end) })
        bends.push([stays ? from : Math.min(down, from), Math.max(...(now().motion!.moves ?? []).filter((m) => (m.part ?? m.name) === step("soltar")).map((m) => m.end), end)])
      }
      return end
    }
    let end = finish(!goal || (!near && p.walk)), worst = slack(end, near ? 6 : 12)
    // Si por el camino se le escapa (el codo tendría que dar la vuelta), mejor se la acerca y se pone bien
    if (near && p.walk && worst.gap > 0.015 * size) {
      tx.update(id, { motion: rest[0] })
      tx.update(thing.id, { motion: rest[1] })
      end = finish(true)
      worst = slack(end)
    }
    // Lo que tiene en la otra mano se inclina con él, y vuelve
    for (const [a, b] of bends) carryAlong(tx, id, name, a, b, false, (x) => (at(x).objects.get(id) as Rig).rig.pose, thing.id)
    // Todo es de la misma orden: se cambia y se borra junto
    const gather = (motion: Motion): Motion => ({ ...motion, ...(motion.moves ? { moves: motion.moves.map((m) => ((m.part ?? m.name).startsWith(name + OF) ? { ...m, part: name } : m)) } : {}), ...(motion.plays ? { plays: motion.plays.map((x) => (x.part?.startsWith(name + OF) ? { ...x, part: name } : x)) } : {}) })
    for (const o of [now(), mine()] as Obj[]) if (o.motion) tx.update(o.id, { motion: gather(o.motion) })
    tx.focus(thing.id)
    if (worst.gap > 0.015 * size) tx.warnings.push(`En el segundo ${r3(worst.t)} la mano está a ${r3(worst.gap)} m de "${thing.id}": no le llega el brazo.${p.walk ? "" : " Con walk: true se acercaría."}`)
    const done = at(end)
    return { id: thing.id, by: id, name, bones: arms.map((a) => a.bone), start: r3(start), ...(held ? {} : { grabs: r3(grab) }), ...out, ...(goal ? { at: rv(bottomOf(done, thing.id)), ...(p.on ? { on: tx.obj(p.on.object).id } : {}) } : { holds: true }), ...(walks.length ? { walks } : {}), ...(made.length ? { made: [...new Set(made)] } : {}), sceneLength: r3(timeLength(tx.state)) }
  },
})

/** Si una cosa tiene algo encima (está debajo de una mesa), hasta dónde hay que sacarla hacia quien la coge para poder levantarla: la mitad de su base. null si nada la tapa. */
function outOf(state: State, here: Vec3, thing: string, size: number): { at: Vec3; far: number; way: Vec3 } | null {
  const it = state.objects.get(thing)!, box = wholeBox(state, it), c = boxCenter(box), own = new Set([thing, ...descendants(state, thing).map((d) => d.id)]), d = flat(v3.sub(here, c)), way = v3.len(d) > 1e-6 ? v3.norm(d) : null
  if (!way) return null
  const above = [...state.objects.values()].filter((m) => m.kind === "mesh" && m.mesh && !own.has(m.id) && !m.skin && isShown(state, m)).map((m) => ({ m, b: worldBox(state, m) })).filter(({ b }) => b.max[2] > box.max[2] && b.min[2] < box.max[2] + size && [0, 1].every((k) => b.max[k] > box.min[k] && b.min[k] < box.max[k]))
  const lids = above.filter(({ m }) => { const t = shownTriangles(m); return !!new Probe(t.positions, t.normals, worldMatrix(state, m)).cast([c[0], c[1], box.max[2] + 1e-4], [0, 0, 1], size) })
  if (!lids.length) return null
  const half = (Math.abs(way[0]) * (box.max[0] - box.min[0]) + Math.abs(way[1]) * (box.max[1] - box.min[1])) / 2, far = Math.max(...lids.map(({ b }) => Math.min(...[0, 1].flatMap((k) => (Math.abs(way[k]) > 1e-6 ? [((way[k] > 0 ? b.max[k] : b.min[k]) - c[k]) / way[k]] : [])))))
  const out = Math.min(far + half + 0.03 * size, v3.len(d) - 0.1 * size)
  return out > 0 ? { at: [c[0] + way[0] * out, c[1] + way[1] * out, box.min[2] + 0.004 * size], far, way } : null
}
/** Hacia dónde miran las cuatro caras de los lados de una cosa. */
function facesOf(state: State, o: Obj): Vec3[] {
  const W = worldMatrix(state, o), x = flat(m4.dir(W, [1, 0, 0])), a: Vec3 = v3.len(x) > 1e-6 ? v3.norm(x) : [1, 0, 0]
  return [a, [-a[0], -a[1], 0], [-a[1], a[0], 0], [a[1], -a[0], 0]]
}
/** La mitad de la base de una cosa. */
function bottomOf(state: State, id: string): Vec3 {
  const b = wholeBox(state, state.objects.get(id)!), c = boxCenter(b)
  return [c[0], c[1], b.min[2]]
}
/** Lo que hay que mover una cosa recién cogida para llevarla cómodo, en el mundo. `before`: antes de agacharse; `now`: con las manos en ella. */
function towardBody(before: State, now: State, id: string, thing: string, arms: readonly Arm[], contacts: readonly Vec3[], size: number): Vec3 {
  // Los hombros como estaban sin agacharse, pero donde está ahora
  const o = now.objects.get(id)! as Rig, W = worldMatrix(now, o), was = before.objects.get(id)! as Rig, e = evalPose(was.rig.bones, was.rig.pose), metre = metreOf(now, o), i = (n: string): number => e.index.get(n)!, ahead = v3.norm(flat(m4.dir(W, [0, -1, 0])))
  const upper = Math.max(...arms.map((a) => v3.dist(e.head[i(a.top)], e.head[i(a.low)]))) * metre, fore = Math.max(...arms.map((a) => v3.dist(e.head[i(a.low)], e.tail[i(a.low)]) + 0.5 * v3.dist(e.head[i(a.bone)], e.tail[i(a.bone)]))) * metre, S = arms.map((a) => m4.point(W, e.head[i(a.top)]))
  if (arms.length === 1) return v3.sub(v3.add(S[0], v3.sub(v3.scale(ahead, 0.85 * fore), v3.scale(UP, 0.92 * upper))), contacts[0])
  const box = wholeBox(now, now.objects.get(thing)!), c = boxCenter(box), d = boxSize(box), deep = Math.abs(ahead[0]) * d[0] + Math.abs(ahead[1]) * d[1], mid = footing(now, o)
  const to = v3.add([mid[0], mid[1], (S[0][2] + S[1][2]) / 2 - 0.95 * upper], v3.scale(ahead, Math.max(deep / 2 + 0.11 * size, 0.7 * fore)))
  return v3.sub(to, [c[0], c[1], (contacts[0][2] + contacts[1][2]) / 2])
}
/** Dónde queda la mitad de su base, desde dónde la deja y cómo se le pide a anim.tween. */
function destination(tx: Tx, state: State, id: string, thing: string, p: Record<string, any>, shift: number, t: number): { spot: Vec3; stand: Vec3; put: Record<string, unknown> } {
  const who = state.objects.get(id)! as Rig, it = state.objects.get(thing)!, box = wholeBox(state, it), c = boxCenter(box), here = footing(state, who), half = v3.scale(boxSize(box), 0.5), skip = new Set([thing, ...descendants(state, thing).map((d) => d.id)])
  const around = (spot: Vec3): Box => ({ min: v3.sub(spot, [half[0], half[1], 0]), max: v3.add(spot, [half[0], half[1], 2 * half[2]]) }), under = p.to ? restingOn(state, it, around(p.to as Vec3)) : state.objects.get(tx.obj(p.on.object).id)!, by = under ? wholeBox(state, under) : around(p.to as Vec3), land = p.walk ? landOf(tx, state, id, t, [p.to ?? boxCenter(by)], skip, by) : null
  if (p.to) {
    // Encima de qué cae ese punto, para arrimarse a ello
    const spot = p.to as Vec3
    return { spot, stand: standBy(state, who, around(spot), under, here, { shift, skip, land }).stand, put: { to: spot, anchor: "bottom" } }
  }
  const on = state.objects.get(tx.obj(p.on.object).id)!, top = wholeBox(state, on)
  if (skip.has(on.id)) throw new KultureError("bad_params", `"${thing}" no se puede dejar encima de sí misma.`, { path: "on.object" })
  if (!boxValid(top)) throw new KultureError("bad_params", `"${on.id}" no tiene geometría sobre la que dejar nada.`, { path: "on.object" })
  if (p.on.side === "top" && !p.on.offset) {
    const room = roomOn(state, who, on, it, box, here, shift, land)
    if (!room) throw new KultureError("no_effect", `No cabe "${thing}" encima de "${on.id}": no queda ningún hueco libre donde apoye entera.`, { path: "on", hint: "Di el sitio con `offset` o con `to`, o quita algo de encima." })
    const middle = boxCenter(worldBox(state, on))
    return { ...room, put: { on: { object: on.id, side: "top", gap: p.on.gap, offset: [room.spot[0] - middle[0], room.spot[1] - middle[1], room.spot[2] - worldBox(state, on).max[2]] } } }
  }
  const k = { left: [0, -1], right: [0, 1], front: [1, -1], back: [1, 1], bottom: [2, -1], top: [2, 1] }[p.on.side as string]!, spot = boxCenter(top), offset = p.on.offset ?? [0, 0, 0]
  spot[k[0]] = (k[1] > 0 ? top.max : top.min)[k[0]] + k[1] * (half[k[0]] + p.on.gap)
  const base = v3.add([spot[0], spot[1], spot[2] - half[2]], offset)
  return { spot: base, stand: standBy(state, who, around(base), p.on.side === "top" ? on : null, here, { shift, skip, land }).stand, put: { on: { ...p.on, object: on.id, offset } } }
}
/** Una mirada más de la cabeza, dentro de la misma orden. */
function look(tx: Tx, id: string, bone: string, part: string, t: number, to: Vec3 | null): void {
  const o = tx.obj(id), moves = o.motion?.moves ?? []
  let n = 1
  while (moves.some((m) => m.name === `${part}.mirar.${n}`)) n++
  tx.update(id, { motion: { ...o.motion, moves: [...moves, { name: `${part}.mirar.${n}`, part, bone, start: t, end: t + 0.45, ease: "smooth", look: to }] } })
}
