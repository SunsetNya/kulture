// Personajes que hacen cosas. «Anda hasta la mesa»: aquí se decide con qué pasos, se gira antes si hace falta, se arranca, se
// cambia de paso y se frena, y se acaba mirando a lo que se iba. Quien no tiene animación de andar la recibe hecha a sus medidas
// (src/rig/gait.ts). Que los pies no resbalen no se hace aquí: sale solo en cada instante (src/rig/act.ts).

import { type Vec3, m4, r3, rv, v3, boxUnion, boxValid, type Box, boxCenter, boxSize } from "../math/vec.ts"
import { bakeCurve, checkCurve, walkCurve } from "../mesh/curve.ts"
import { defineOp, runOp, type Tx } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { type Obj, type State, descendants, isShown, worldBox, worldCurve, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { type Motion, type Move, type Play, lengthOf, playsOf, rigid, walkOf } from "../core/motion.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { NAMES as ACTS, OVER } from "../rig/does.ts"
import { type Clip, type RigDef, evalPose, qconj, qeuler, qrot, tall } from "../rig/rig.ts"
import { cleanPose, isRestPose, skinnedBy } from "../rig/bind.ts"
import { type Body, type Kind, type Manner, armsOut, bodyOf, makeGait } from "../rig/gait.ts"
import { gallopsAt } from "../rig/paws.ts"
import { type Gait, SLOW, feetOf, footwork, gaitOf, groundOf, inStep, legLong, measureSoles } from "../rig/plant.ts"
import { pairs, retarget } from "../rig/retarget.ts"
import { type Pace, paced, pacedOver } from "../rig/stride.ts"
import type { Flight, Line, Slope } from "../rig/relief.ts"
import { carried, playPose, posedOf, solesOf } from "../rig/play.ts"
import type { Flood, Ground } from "../rig/route.ts"
import { footing, inside, middleOf, noClip, parentOf, sceneWith, spanOf, timeAlong, timelineOf, wholeBox } from "./motion.ts"
import { withoutPart } from "./parts.ts"
import { getsDown } from "./perch.ts"
import { curveObj } from "./path.ts"
import { terrainOf } from "./climb.ts"
import { flipPose, rigObject } from "./rig.ts"
import { lazily } from "../core/lazy.ts"

const reliefLater = lazily(import.meta.url)<typeof import("../rig/relief.ts")>("../rig/relief.ts")
const routeLater = lazily(import.meta.url)<typeof import("../rig/route.ts")>("../rig/route.ts")

type Rig = Obj & { rig: RigDef }
const DEG = Math.PI / 180

// ------------------------------------------------------------------ pasos hechos a medida

/** Lo que mide en el mundo un metro del esqueleto. */
const metreOf = (state: State, o: Obj): number => v3.len(m4.dir(worldMatrix(state, o), [0, 0, 1]))
const KINDS = ["walk", "run", "stand", "turn"] as const
/** Cómo se llaman si no se dice. */
const NAMES: { readonly [kind: string]: string } = { walk: "andar", run: "correr", trot: "trotar", gallop: "galopar", stand: "de pie", turn: "en el sitio" }

/** El cuerpo de un personaje, o el error que dice por qué no se le pueden hacer pasos. */
function bodyFor(o: Rig): Body {
  const body = bodyOf(o.rig), feet = feetOf(o.rig)
  if (!body) throw new KultureError("unsupported", `No sé qué partes del cuerpo tiene "${o.id}": hacen falta dos o cuatro pies que lleguen al suelo en reposo, cada uno con dos huesos por encima, y una cabeza.`, { hint: `Pies que encuentro: ${feet.join(", ") || "ninguno"}. Si es una persona o un animal, créale el esqueleto con rig.create { template }. Si no, hazle la animación con anim.create, rig.pose y anim.key.` })
  return body
}
/** Cómo se llama lo que hace a esa velocidad. A cuatro patas, correr es trotar y, de cierta velocidad para arriba, galopar. */
const nameFor = (tx: Tx, o: Rig, kind: string, speed?: number): string => { const body = kind === "run" ? bodyFor(o) : null; return NAMES[body?.legs.length === 4 ? (speed !== undefined && gallopsAt(o.rig, body, speed, metreOf(tx.state, o)) ? "gallop" : "trot") : kind] }
/** Hace unos pasos a la medida del personaje y se los guarda. Velocidades y longitudes, del mundo. */
function makeClip(tx: Tx, o: Rig, kind: Kind, name: string, { speed, step, ...manner }: Manner = {}, spare = true): { speed: number; step: number; clip: Clip } {
  const body = bodyFor(o), metre = metreOf(tx.state, o), rig: RigDef = { ...o.rig, soles: { ...measureSoles(tx.state, o, body.legs.map((l) => l.end!)), ...o.rig.soles } }
  const made = makeGait(rig, body, kind, { ...manner, metre, out: armsOut(tx.state, o, body), ...(speed !== undefined ? { speed: speed / metre } : {}), ...(step !== undefined ? { step: step / metre } : {}) })
  const clip: Clip = { ...made.clip, keys: made.clip.keys.map((k) => ({ ...k, pose: cleanPose(k.pose) })), ...(spare ? { spare } : {}) }
  tx.update(o.id, { rig: { ...rig, clips: { ...rig.clips, [name]: clip } } })
  return { clip, speed: made.speed * metre, step: made.step * metre }
}

defineOp({
  name: "anim.gait",
  label: "Hacer pasos",
  summary:
    "Hace la animación de andar, correr (con cuatro patas, trotar, y a más velocidad galopar), estar de pie respirando o moverse en el sitio de un personaje, a la medida de su esqueleto, con los pies clavados y sin poner una clave. El carácter se lo dan los números: cansado (speed baja, arms y bounce bajos, lean 12), marcial (arms 1.6, lift 1.5), furtivo (lift 1.6, bounce 0, lean 15). Para que vaya a un sitio, anim.walk la usa sola.",
  params: {
    target: S.ref("Esqueleto."),
    kind: S.enum([...KINDS], "walk anda, run corre (o trota), stand está de pie, turn mueve los pies en el sitio (para girarse).", { default: "walk" }),
    name: S.str("Nombre de la animación (por defecto andar, correr, trotar, galopar, de pie o en el sitio). Si ya la tiene, la sustituye.", { optional: true }),
    speed: S.num("A cuántos m/s anda. Por defecto, lo cómodo para sus piernas.", { optional: true, min: 0.01, max: 50 }),
    step: S.num("Cuántos metros mide cada paso. Por defecto, lo natural a esa velocidad: más corto son pasitos, más largo zancadas.", { optional: true, min: 0.001, max: 50 }),
    bounce: S.num("Cuánto sube y baja el cuerpo (1 lo normal, 0 nada).", { default: 1, min: 0, max: 4 }),
    sway: S.num("Cuánto se mueven la cadera y los hombros.", { default: 1, min: 0, max: 4 }),
    arms: S.num("Cuánto mueve los brazos.", { default: 1, min: 0, max: 4 }),
    lift: S.num("Cuánto levanta los pies.", { default: 1, min: 0, max: 4 }),
    lean: S.num("Grados que se echa hacia delante (negativos, hacia atrás). Por defecto, 3 andando y 9 corriendo.", { optional: true, min: -30, max: 60 }),
  },
  examples: [{ target: "esqueleto" }, { target: "esqueleto", kind: "run", speed: 4 }, { target: "esqueleto", name: "cansado", speed: 0.8, arms: 0.4, bounce: 0.6, lean: 12 }],
  run(tx, p) {
    const o = rigObject(tx, p.target), body = bodyFor(o), moving = p.kind === "walk" || p.kind === "run", name = p.name ?? nameFor(tx, o, p.kind, p.speed)
    if (!moving) for (const k of ["speed", "step"]) if (p[k] !== undefined) throw new KultureError("bad_params", `\`${k}\` es de quien anda o corre: ${p.kind} no avanza.`, { path: k })
    const replaced = !!o.rig.clips[name], { bounce, sway, arms, lift, lean, speed, step } = p, made = makeClip(tx, o, p.kind, name, { bounce, sway, arms, lift, lean, speed, step }, false), g = 9.81 * legLong(o.rig) * metreOf(tx.state, o)
    if (p.kind === "walk" && made.speed ** 2 > 0.6 * g) tx.warnings.push(`A ${r3(made.speed)} m/s, con esas piernas ya se corre: kind: "run".`)
    if (p.kind === "run" && made.speed ** 2 < 0.35 * g) tx.warnings.push(`A ${r3(made.speed)} m/s, con esas piernas se anda: kind: "walk".`)
    const next = rigObject(tx, o.id)
    tx.focus(o.id)
    return { id: o.id, clip: name, ...(replaced ? { replaced: true } : {}), duration: r3(made.clip.duration), ...(moving ? { speed: r3(made.speed), step: r3(made.step) } : {}), timeline: timelineOf(next), sceneLength: r3(timeLength(tx.state)) }
  },
})

defineOp({
  name: "anim.copy",
  label: "Copiar una animación",
  summary:
    "Pasa las animaciones de un personaje a otro, aunque midan distinto, uno esté en cruz y el otro no, o vengan de programas distintos: una pierna apunta a donde apunta la otra y los pies quedan sobre el suelo igual que en el original. Sirve para dar a un muñeco tuyo los movimientos de un modelo importado.",
  params: {
    target: S.ref("Esqueleto que la recibe."),
    from: S.ref("Esqueleto que la tiene."),
    clip: S.words("Cuál, o cuáles. Por defecto, todas las suyas.", { optional: true }),
    name: S.str("Con qué nombre, si es una. Por defecto, el mismo. Si ya tiene una así, la sustituye.", { optional: true }),
    plant: S.bool("Clavar los pies que, con otras piernas, resbalarían donde en el original estaban quietos (lo mismo que anim.plant después). Sin ello, cada pierna apunta justo a donde la del original, y si algún pie resbala se avisa.", { default: false }),
  },
  examples: [{ target: "ana", from: "zorro", clip: "Walk" }, { target: "ana", from: "luis" }],
  run(tx, p) {
    const o = rigObject(tx, p.target), src = rigObject(tx, p.from)
    if (o.id === src.id) throw new KultureError("bad_params", "`target` y `from` son el mismo esqueleto.", { path: "from" })
    const all = Object.entries(src.rig.clips).filter(([, c]) => c.keys.length), names: string[] = p.clip ? [p.clip].flat() : all.filter(([, c]) => !c.spare).map(([k]) => k)
    if (!names.length) throw new KultureError("no_effect", `"${src.id}" no tiene ninguna animación que copiar.`, { path: "from" })
    for (const [i, n] of names.entries()) if (!all.some(([k]) => k === n)) noClip(src, n, p.clip && Array.isArray(p.clip) ? `clip[${i}]` : "clip")
    if (p.name !== undefined && names.length > 1) throw new KultureError("bad_params", `Son ${names.length} animaciones: \`name\` es para una sola.`, { path: "name" })
    const same = pairs(o.rig, src.rig)
    if (same.of.size < Math.min(3, src.rig.bones.length)) throw new KultureError("unsupported", `No sé qué hueso de "${o.id}" es cuál de "${src.id}": no se llaman igual ni reconozco el cuerpo de los dos.`, { hint: `Ponles el mismo nombre con rig.edit { set: [{ bone, name }] }. Los de "${src.id}": ${src.rig.bones.slice(0, 30).map((b) => b.name).join(", ")}.` })
    const soled = (x: Rig): RigDef => { const feet = feetOf(x.rig).filter((f) => !x.rig.soles?.[f]); return feet.length ? { ...x.rig, soles: { ...measureSoles(tx.state, x, feet), ...x.rig.soles } } : x.rig }
    const mine = soled(o), its = soled(src), floor = (x: Rig, r: RigDef): number => { const feet = feetOf(r); return feet.length ? groundOf(tx.state, x, Object.fromEntries(feet.map((f) => [f, r.soles![f]]))) : 0 }, ground = { to: floor(o, mine), from: floor(src, its) }
    const clips = { ...o.rig.clips }, made = names.map((n) => { const { spare: _s, ...clip } = { spare: undefined, ...retarget(mine, its, src.rig.clips[n], same, ground) }; clips[p.name ?? n] = clip; return p.name ?? n })
    tx.update(o.id, { rig: { ...mine, clips } })
    let now = rigObject(tx, o.id)
    const metre = metreOf(tx.state, now), planted: string[] = []
    for (const n of made) {
      // Con otras piernas, un pie que en el original se quedaba quieto puede correrse un poco
      const slides = Math.max(0, ...footwork(tx.state, now, now.rig.clips[n]).filter((f) => !f.pinned).map((f) => f.slides))
      if (slides <= 0.02 * tall(now.rig) * metre) continue
      if (p.plant) {
        runOp(tx, tx.state, { op: "anim.plant", target: o.id, clip: n }, `anim.plant «${n}»`, new Set([o.id]))
        planted.push(n)
        now = rigObject(tx, o.id)
      } else tx.warnings.push(`En «${n}» algún pie resbala hasta ${r3(slides)} m: con \`plant: true\`, o después con anim.plant { target: "${o.id}", clip: "${n}" }, se clava (anim.walk ya lo hace solo).`)
    }
    tx.focus(o.id)
    const alone = o.rig.bones.map((b) => b.name).filter((b) => !same.of.has(b))
    return { id: o.id, from: src.id, clips: made.map((n) => ({ clip: n, duration: r3(clips[n].duration), loop: clips[n].loop })), ...(planted.length ? { planted } : {}), bones: same.of.size, ...(alone.length ? { still: alone.slice(0, 24) } : {}), ...(same.lacks.length ? { missing: same.lacks.slice(0, 24) } : {}), timeline: timelineOf(now) }
  },
})

// ------------------------------------------------------------------ cómo va

/** Una manera de andar que ya tiene: a cuánto va en el mundo, hacia dónde, y a qué velocidad hay que ponerla. */
type Way = { readonly clip: string; readonly gait: Gait; readonly speed: number; readonly rate: number; readonly lap: number; readonly dir: Vec3 }
type Asked = { readonly clip?: string; readonly run?: boolean; readonly speed?: number }

function gaitIn(tx: Tx, o: Rig, clip: string): Gait | null {
  const g = gaitOf(tx.state, o, o.rig.clips[clip])
  return g && Math.hypot(g.speed[0], g.speed[1]) > SLOW * tall(o.rig) ? g : null
}
/** Con qué pasos va: los que se digan, los que ya tenga que se parezcan a lo que se pide o unos hechos a su medida. */
function wayFor(tx: Tx, id: string, q: Asked, path: string, made: string[]): Way {
  let o = rigObject(tx, id)
  const metre = metreOf(tx.state, o), fast = (g: Gait): number => Math.hypot(g.speed[0], g.speed[1]) * metre
  let name = q.clip
  if (name !== undefined) {
    const c = o.rig.clips[name]
    if (!c) noClip(o, name, `${path}clip`)
    if (!c.loop) throw new KultureError("bad_params", `«${name}» no es de las que se repiten: no se puede andar con ella.`, { path: `${path}clip`, hint: "Sin `clip`, se elige la que sirva o se hace una a su medida." })
    if (!gaitIn(tx, o, name)) throw new KultureError("bad_params", `En «${name}» los pies no van hacia atrás con el suelo: no es de andar en el sitio.`, { path: `${path}clip`, hint: "Sin `clip`, se elige la que sirva o se hace una a su medida. Si lo que quieres es deslizarlo mientras hace eso, usa anim.path." })
  } else {
    // Correr es ir a más de lo que da andar: depende de la pierna
    const body = bodyOf(o.rig), limit = body ? Math.sqrt(0.5 * 9.81 * legLong(o.rig) * metre) : Infinity, run = q.run ?? (q.speed !== undefined && q.speed > limit)
    const all = Object.keys(o.rig.clips).flatMap((clip) => { const g = gaitIn(tx, o, clip); return g ? [{ clip, v: fast(g) }] : [] }).filter((x) => x.v > limit === run)
    const off = (v: number): number => (q.speed === undefined ? 0 : Math.abs(Math.log(q.speed / v))), best = all.reduce<(typeof all)[number] | null>((a, b) => (!a || off(b.v) < off(a.v) ? b : a), null)
    if (best && (off(best.v) < Math.log(1.25) || !body)) name = best.clip
    else {
      const plain = nameFor(tx, o, run ? "run" : "walk", q.speed)
      name = plain
      for (let n = 2; o.rig.clips[name]; n++) name = `${plain}.${n}`
      makeClip(tx, o, run ? "run" : "walk", name, { speed: q.speed })
      made.push(name)
      o = rigObject(tx, id)
    }
  }
  if (!gaitIn(tx, o, name)!.pinned) {
    runOp(tx, tx.state, { op: "anim.plant", target: id, clip: name }, `anim.plant «${name}»`, new Set([id]))
    tx.warnings.push(`«${name}» no tenía los pies clavados y habría resbalado: se los he clavado (anim.plant).`)
    o = rigObject(tx, id)
  }
  const gait = gaitIn(tx, o, name)
  if (!gait) throw new KultureError("bad_params", `En «${name}» no se sabe cuándo pisa cada pie.`, { path: `${path}clip`, hint: "Sin `clip` se hace una a su medida." })
  const v = fast(gait), rate = q.speed === undefined ? 1 : q.speed / v
  if (rate < 0.6 || rate > 1.7) tx.warnings.push(`«${name}» anda a ${r3(v)} m/s: a ${r3(q.speed!)} se verá a cámara ${rate > 1 ? "rápida" : "lenta"}. Sin \`clip\` se le hace una a esa velocidad.`)
  return { clip: name, gait, speed: v * rate, rate: Math.abs(rate - 1) < 1e-3 ? 1 : rate, lap: o.rig.clips[name].duration / rate, dir: v3.norm([gait.speed[0], gait.speed[1], 0]) }
}

/** ¿Es la pose que tiene la de alguna clave suya? Se quedó puesta al hacer la animación: no la ha elegido nadie para estar quieto. */
export function leftover(o: Rig): boolean {
  const { bones, pose, clips } = o.rig, now = evalPose(bones, pose), tiny = 1e-3 * tall(o.rig)
  return Object.values(clips).some((c) => c.keys.some((k) => [k.pose, flipPose(bones, k.pose)].some((q) => evalPose(bones, q).tail.every((p, i) => v3.dist(p, now.tail[i]) < tiny))))
}
/** Lo que suena debajo cuando no anda: lo que ya hubiera o, si estaba en reposo, de pie y respirando. */
export function groundWork(tx: Tx, id: string, motion: Motion | undefined, start: number, posed: boolean, made: string[]): readonly Play[] {
  const o = rigObject(tx, id), gaits = (p: Play): boolean => !!o.rig.clips[p.clip]?.keys.length && !!gaitIn(tx, o, p.clip)
  // Lo que sonaba sin que nadie lo dijera, si es andar, era por no tener otra cosa: ahora anda cuando toca
  const plays = motion?.plays ?? playsOf({ ...o, motion }).filter((p) => !gaits(p))
  const covers = plays.some((p) => !p.bones && (p.weight ?? 1) >= 1 && p.start <= start && !gaits(p) && (p.end === undefined ? lengthOf(o, p).loop || p.hold !== false : p.end > start || p.hold === true))
  if (covers || posed) return plays
  let clip = Object.keys(o.rig.clips).find((c) => /^(de pie|quiet[oa]|parad[oa]|reposo|respirar|idle|stand(ing)?)\b/i.test(c) && o.rig.clips[c].keys.length)
  if (!clip) {
    if (!bodyOf(o.rig)) return plays
    clip = NAMES.stand
    makeClip(tx, o, "stand", clip)
    made.push(clip)
  }
  return [{ clip, start: 0 }, ...plays]
}

/** En qué postura se quedó quien hizo algo (anim.act), por el nombre de su animación. */
const POSTURES = { sentarse: "sit", "sentarse en el suelo": "ground", acostarse: "bed", agacharse: "low", arrodillarse: "low", tumbarse: "back", gatear: "fours", caerse: "prone" } as const
/** En qué postura está quien no está de pie en un instante; null si está de pie. */
export function postureAt(o: Rig, t: number): (typeof POSTURES)[keyof typeof POSTURES] | null {
  const last = (o.motion?.plays ?? []).filter((p) => p.part !== undefined && !p.bones && !p.adds && p.start <= t + 1e-6 && (p.hold === true || (p.end ?? Infinity) > t)).at(-1)
  return last?.hold ? (POSTURES[last.clip.replace(/\.\d+$/, "") as keyof typeof POSTURES] ?? null) : null
}

/** Los gestos de anim.act, por el nombre de su animación: también se espera a que acaben. */
const GESTURES: ReadonlySet<string> = new Set([...OVER, "wait" as const].map((x) => ACTS[x]))
/** Hasta cuándo está ocupado: andando, haciendo otra cosa o con un gesto. */
export function busyUntil(o: Rig): number {
  const acts = (o.motion?.plays ?? []).filter((x) => x.part !== undefined && ((!x.bones && !x.adds) || GESTURES.has(x.clip.replace(/\.\d+$/, "")))).map((x) => (x.end !== undefined && !x.hold ? x.end : x.start + (o.rig.clips[x.clip]?.duration ?? 0) / (x.speed ?? 1)))
  return Math.max(0, ...outings(o.motion).map((x) => x.end), ...acts, ...(o.motion?.moves ?? []).filter((m) => m.bone !== undefined && m.part !== undefined && GESTURES.has(m.part.replace(/\.\d+$/, ""))).map((m) => m.end))
}

// ------------------------------------------------------------------ a dónde va

const TO = {
  object: S.ref("Objeto."),
  side: S.enum(["front", "back", "left", "right"], "A qué lado suyo se pone (por defecto, el más cercano).", { optional: true }),
  gap: S.num("Metros que deja entre los dos.", { optional: true, min: 0 }),
}
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
/** Lo que ocupa un personaje: las mallas que lo siguen. */
function bodyBox(state: State, o: Obj): Box {
  let box = wholeBox(state, o)
  if (o.rig) for (const m of skinnedBy(state, o.id)) box = boxUnion(box, worldBox(state, m))
  return box
}
/** Lo que sostiene a una cosa: lo que tiene justo debajo y no es el suelo, con el mueble entero (una mesa con sus patas). */
export function restingOn(state: State, o: Obj, box = wholeBox(state, o)): Obj | null {
  const own = new Set([o.id, ...descendants(state, o.id).map((x) => x.id)]), [x, y] = boxCenter(box), bottom = box.min[2], shown = [...state.objects.values()].filter((m) => m.kind === "mesh" && m.mesh && !m.skin && !own.has(m.id) && isShown(state, m))
  const area = (b: Box): number => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1])
  let best: { o: Obj; box: Box } | null = null
  for (const m of shown) {
    const b = worldBox(state, m)
    if (Math.abs(b.max[2] - bottom) < 0.02 && x > b.min[0] && x < b.max[0] && y > b.min[1] && y < b.max[1] && (!best || area(b) > area(best.box))) best = { o: m, box: b }
  }
  // Hacia arriba, mientras el grupo sea el propio mueble y no la habitación
  for (let up = best?.o.parent ? state.objects.get(best.o.parent) : undefined; up?.kind === "empty"; up = up.parent ? state.objects.get(up.parent) : undefined) {
    const none: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, b = descendants(state, up.id).filter((d) => shown.includes(d)).reduce((s, d) => boxUnion(s, worldBox(state, d)), none)
    if (b.max[2] > bottom + 0.02 || area(b) > 1.5 * area(best!.box)) break
    best = { o: up, box: b }
  }
  return best && best.o
}
/** Lo que se sabe del suelo que pisa alguien: por dónde se puede ir y cuánto cuesta llegar a cada sitio. */
export type Land = {
  readonly ground: Ground
  readonly flood: Flood
  readonly from: Vec3
  /** Lo que baja (o sube) su base respecto al suelo. */
  readonly sunk: number
  readonly size: number
  /** Lo que no cuenta como suelo ni estorba. */
  readonly skip: (o: Obj) => boolean
  /** Hasta dónde se ha mirado. */
  readonly area: Box
}
/** Las cosas que lleva un personaje encima en un instante, con lo que cuelga de ellas. */
export function loadOf(state: State, id: string, t: number): Set<string> {
  const out = new Set<string>()
  for (const o of state.objects.values()) if (o.motion?.moves?.some((m) => m.held?.on === id && m.start <= t + 1e-6 && m.end > t)) for (const x of [o, ...descendants(state, o.id)]) out.add(x.id)
  return out
}
/** Lo que sube de un paso: a cuatro patas, más para su altura. */
const stepUp = (o: Rig, size: number): number => (feetOf(o.rig).length === 4 ? (0.42 * legLong(o.rig) * size) / tall(o.rig) : 0.13 * size)
/** Lo que hay de las patas de delante a las de atrás; 0 con dos. */
const longOf = (o: Rig): number => { const y = feetOf(o.rig).map((f) => o.rig.bones.find((b) => b.name === f)!.head[1]); return y.length === 4 ? Math.max(...y) - Math.min(...y) : 0 }
/**
 * Mira el suelo entre donde está alguien y los sitios a los que puede ir. `clear`: lo que no estorba. Si hay dónde estar pero no se llega, mira
 * toda la escena: la escalera puede estar en la otra punta de la casa. `by`: si va a ponerse junto a algo (un mueble), lo que ocupa.
 */
export function landOf(tx: Tx, state: State, id: string, t: number, goals: readonly Vec3[], clear: ReadonlySet<string> = new Set(), by: Box | null = null): Land {
  const near = landIn(tx, state, id, t, goals, clear), stands = (by ? besides(near, by) : goals).filter((g) => near.ground.free(g) > 0)
  if (!stands.length || stands.some((g) => near.ground.walk(near.flood, g) < Infinity)) return near
  const more = 12 * near.size, all = [near.from, ...goals], lo = [0, 1].map((i) => Math.min(...all.map((p) => p[i])) - more), hi = [0, 1].map((i) => Math.max(...all.map((p) => p[i])) + more)
  const whole = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && !near.skip(o) && isShown(state, o)).map((o) => worldBox(state, o)).filter((b) => boxValid(b) && [0, 1].every((i) => b.max[i] > lo[i] && b.min[i] < hi[i])).reduce((a, b) => boxUnion(a, b), { min: near.from, max: near.from } as Box)
  const area: Box = { min: [Math.max(lo[0], whole.min[0] - near.size), Math.max(lo[1], whole.min[1] - near.size), 0], max: [Math.min(hi[0], whole.max[0] + near.size), Math.min(hi[1], whole.max[1] + near.size), 0] }
  if ([0, 1].every((i) => area.min[i] > near.area.min[i] - near.size && area.max[i] < near.area.max[i] + near.size)) return near
  return landIn(tx, state, id, t, goals, clear, boxUnion(area, near.area))
}
function landIn(tx: Tx, state: State, id: string, t: number, goals: readonly Vec3[], clear: ReadonlySet<string>, wide?: Box): Land {
  const o = state.objects.get(id)! as Rig, size = tall(o.rig) * metreOf(state, o), from = footing(state, o), load = loadOf(state, id, t), own = new Set(descendants(state, id).map((x) => x.id)), far = Math.max(2 * size, ...goals.map((g) => 0.6 * v3.dist(flat(g), flat(from))))
  // Lo que se está moviendo no se rodea: cuando llegue, estará en otro sitio
  const later = [0.7, 1.9, 4.3].map((d) => stateAtTime(tx.state, t + d)), wanders = new Map<string, boolean>(), moves = (x: Obj): boolean => {
    const y = x.skin ? (state.objects.get(x.skin.rig) ?? x) : x
    let known = wanders.get(y.id)
    if (known === undefined) wanders.set(y.id, (known = later.some((s) => { const A = worldMatrix(state, y), B = worldMatrix(s, s.objects.get(y.id)!); return A.some((v, i) => Math.abs(v - B[i]) > 1e-3) })))
    return known
  }
  const all = [from, ...goals], area: Box = wide ?? { min: [Math.min(...all.map((p) => p[0])) - far, Math.min(...all.map((p) => p[1])) - far, 0], max: [Math.max(...all.map((p) => p[0])) + far, Math.max(...all.map((p) => p[1])) + far, 0] }
  const level = state.scene.floorHeight ?? 0, skip = (x: Obj): boolean => x.skin?.rig === id || own.has(x.id) || load.has(x.id) || clear.has(x.id) || moves(x), map = (level: number): Ground => new (routeLater().Ground)(state, area, level, { ...routeLater().walkerOf(size), step: stepUp(o, size) }, skip, state.scene.floorHeight === null)
  // Quien está en un piso de arriba tiene debajo el suelo de siempre; si no hay nada bajo sus pies, el suelo está donde él
  let stage = map(level)
  if (Math.abs(from[2] - level) > 0.15 * size && !(stage.free(from) > 0)) stage = map(from[2])
  const flood = stage.flood(from)
  return { ground: stage, flood, from, sunk: from[2] - stage.base(flood, from[2]), size, skip, area }
}
/** A qué altura se pisa junto a algo cuya base está a `base`: el suelo de su planta, no el de la de abajo ni la cama de al lado. Sin mapa, o si ahí no hay suelo, `spare`. */
export function floorBy(land: Land | null, p: Vec3, base: number, spare: number): number {
  if (!land || Math.abs(base - land.from[2]) < 0.02 * land.size) return spare
  const top = base + 0.1 * land.size, z = land.ground.under([p[0], p[1], top])
  return z === top || Math.abs(z + land.sunk - spare) < 0.02 * land.size ? spare : z + land.sunk
}
/** Los cuatro sitios al pie de algo. */
function besides(land: Land, { min, max }: Box): Vec3[] {
  const r = 0.2 * land.size, [x, y] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
  return ([[min[0] - r, y], [max[0] + r, y], [x, min[1] - r], [x, max[1] + r]] as const).map(([a, b]): Vec3 => [a, b, floorBy(land, [a, b, 0], min[2], land.from[2])])
}
/**
 * A qué altura se pisa junto a algo: donde está él, salvo que eso quede en otra planta (o en una tarima). `most`: desde qué altura suya, en alturas del
 * cuerpo, ya no puede ser de esta: una silla está en su suelo; un cajón, no.
 */
export function storeyOf(tx: Tx, state: State, id: string, t: number, box: Box, clear: ReadonlySet<string>, most = 0.13): number {
  const o = state.objects.get(id)! as Rig, here = footing(state, o)[2], size = tall(o.rig) * metreOf(state, o), up = box.min[2] - here
  if (!boxValid(box) || (up < most * size && up > -0.13 * size)) return here
  const land = landOf(tx, state, id, t, [boxCenter(box)], clear, box), best = besides(land, box).map((p) => ({ z: p[2], way: wayTo(land, land.from, p) })).reduce((a, b) => (b.way < a.way ? b : a))
  return best.way < Infinity ? best.z : Math.max(here, ...besides(land, box).map((p) => p[2]).filter((z) => z <= box.min[2] + 0.1 * size))
}
/** Lo que se anda hasta un sitio. Sin mapa, en línea recta. */
const wayTo = (land: Land | null, from: Vec3, to: Vec3): number => (land ? land.ground.walk(land.flood, to) : v3.dist(flat(from), flat(to)))

/** ¿Hay algo en medio de un sitio del suelo donde se pondría alguien? */
function taken(state: State, p: Vec3, who: Obj, size: number, skip: ReadonlySet<string>): boolean {
  const r = 0.1 * size
  return [...state.objects.values()].some((m) => {
    if (m.kind !== "mesh" || !m.mesh || m.skin?.rig === who.id || skip.has(m.id) || !isShown(state, m)) return false
    const b = worldBox(state, m)
    return b.max[2] > p[2] + 0.12 * size && b.min[2] < p[2] + 0.9 * size && p[0] > b.min[0] - r && p[0] < b.max[0] + r && p[1] > b.min[1] - r && p[1] < b.max[1] + r
  })
}
/**
 * Dónde se pone uno para alcanzar una cosa: arrimado al mueble en el que está, por el lado desde el que le quede más a mano; si está en el
 * suelo, a un paso de ella. `shift`: metros que se aparta a su derecha, para tener delante el hombro de la mano que usa. `square`: de
 * frente a una de sus caras, que miran hacia ahí (una caja que se coge con las dos manos).
 */
export function standBy(state: State, o: Obj & { rig: RigDef }, box: Box, on: Obj | null, from: Vec3, { shift = 0, skip = new Set(), square, land = null }: { shift?: number; skip?: ReadonlySet<string>; square?: readonly Vec3[]; land?: Land | null } = {}): { stand: Vec3; away: number } {
  const size = tall(o.rig) * metreOf(state, o), c = boxCenter(box), under = on && wholeBox(state, on), spots: { stand: Vec3; away: number; cost: number }[] = [], base = (under ?? box).min[2]
  const add = (stand: Vec3, face: Vec3, away: number, cost: number): void => {
    const s = v3.add(stand, v3.scale(v3.cross(face, [0, 0, 1]), shift)), way = wayTo(land, from, s)
    // Junto a una mesa de arriba que da al hueco de la escalera, por ese lado se quedaría en la planta de abajo
    spots.push({ stand: s, away, cost: cost + 8 * Math.max(0, ((under ?? box).max[2] - s[2]) / size - 0.7) + (way < Infinity ? 0.25 * way : 1000 + 0.25 * v3.dist(flat(from), flat(s))) + (!land && taken(state, s, o, size, skip) ? 5 : 0) })
  }
  const ramp = (x: number): number => { const u = Math.min(1, Math.max(0, x)); return u * u * (3 - 2 * u) }
  if (under && under.max[2] - floorBy(land, [c[0], c[1], 0], base, from[2]) > 0.15 * size) for (const axis of [0, 1] as const) for (const sign of [-1, 1] as const) {
    const edge = (sign > 0 ? under.max : under.min)[axis], away = Math.abs(edge - c[axis]), stand: Vec3 = [c[0], c[1], from[2]], face: Vec3 = [0, 0, 0]
    stand[axis] = edge + sign * 0.17 * size
    stand[2] = floorBy(land, stand, base, from[2])
    // A una mesa se arrima; si es más bajo, deja sitio a las rodillas, y si le queda a la altura de la cabeza, a la cabeza
    const tallness = (under.max[2] - stand[2]) / size
    stand[axis] = edge + sign * (0.15 + 0.035 * ramp((0.42 - tallness) / 0.14) + 0.06 * ramp((tallness - 0.6) / 0.15)) * size
    face[axis] = -sign
    add(stand, face, away, 2.5 * away + 10 * Math.max(0, away - 0.4 * size))
  }
  else {
    const d = flat(v3.sub(from, c)), way = v3.len(d) > 1e-3 ? v3.norm(d) : ([0, -1, 0] as Vec3), half = boxSize(box)
    const ways = square ?? [0, 45, -45, 90, -90, 135, -135, 180].map((deg): Vec3 => { const k = Math.cos(deg * DEG), z = Math.sin(deg * DEG); return [way[0] * k - way[1] * z, way[0] * z + way[1] * k, 0] })
    for (const w of ways) {
      const away = 0.22 * size + (Math.abs(w[0]) * half[0] + Math.abs(w[1]) * half[1]) / 2, x = c[0] + w[0] * away, y = c[1] + w[1] * away
      add([x, y, floorBy(land, [x, y, 0], base, from[2])], v3.scale(w, -1), away, 1 - v3.dot(w, way))
    }
  }
  return spots.reduce((a, b) => (b.cost < a.cost ? b : a))
}
/** ¿Se llega andando a algún sitio al pie de una cosa, a su altura? */
function climbable({ ground, flood }: Land, box: Box, size: number): boolean {
  const r = 0.25 * size, z = box.min[2]
  return [[box.min[0] - r, 0], [box.max[0] + r, 0], [0, box.min[1] - r], [0, box.max[1] + r]].some(([x, y]) => {
    const p: Vec3 = [x || (box.min[0] + box.max[0]) / 2, y || (box.min[1] + box.max[1]) / 2, z]
    return Math.abs(ground.under(p) - z) < 0.06 * size && ground.walk(flood, p) < Infinity
  })
}
/** Más o menos dónde queda un sitio al que se va. */
function towards(tx: Tx, state: State, to: unknown): Vec3 | null {
  if (Array.isArray(to)) return to.length === 3 && to.every(Number.isFinite) ? (to as unknown as Vec3) : null
  const name = typeof to === "string" ? to : (to as { object?: unknown } | null)?.object, box = typeof name === "string" ? wholeBox(state, state.objects.get(tx.obj(tx.named(name)).id)!) : null
  return box && boxValid(box) ? boxCenter(box) : null
}
/** Dónde se para quien va hacia algo, y a qué mira al llegar. */
function goalOf(tx: Tx, state: State, o: Rig, v: unknown, from: Vec3, mapped: (goals: readonly Vec3[]) => Land | null): { stand: Vec3; look: Vec3 | null } {
  if (Array.isArray(v)) {
    if (v.length !== 3 || !v.every((x) => typeof x === "number" && Number.isFinite(x))) throw new KultureError("bad_params", "`to` es un punto del suelo [x, y, z], el id de un objeto o { object, side, gap }.", { path: "to", received: v })
    return { stand: v as Vec3, look: null }
  }
  const q = typeof v === "string" ? { object: v } as { object: string; side?: string; gap?: number } : v && typeof v === "object" ? (validate(v as Record<string, unknown>, TO, "to") as { object: string; side?: string; gap?: number }) : null
  if (!q) throw new KultureError("bad_params", "`to` es un punto del suelo [x, y, z], el id de un objeto o { object, side, gap }.", { path: "to", received: v, example: { to: "mesa" } })
  const other = tx.obj(tx.named(q.object)), there = state.objects.get(other.id)!
  if (other.id === o.id || other.skin?.rig === o.id) throw new KultureError("bad_params", `"${o.id}" no puede ir hacia sí mismo.`, { path: "to" })
  const size = tall(o.rig) * metreOf(state, o), box = bodyBox(state, there)
  if (!boxValid(box)) {
    const at = m4.point(worldMatrix(state, there), [0, 0, 0])
    return { stand: [at[0], at[1], from[2]], look: null }
  }
  // A lo que está encima de un mueble se llega arrimándose al mueble
  const on = there.rig || q.side || q.gap !== undefined ? null : restingOn(state, there, box)
  const land = on && wholeBox(state, on).max[2] - from[2] > 0.15 * size ? mapped([boxCenter(box)]) : null
  // Salvo que sea un suelo: una terraza a la que se sube andando
  // O que quede por encima de su cabeza: entonces está en otro piso, y arrimarse por debajo no es llegar
  if (on && wholeBox(state, on).max[2] - from[2] > 0.15 * size && wholeBox(state, on).max[2] - from[2] < 0.95 * size && !(land && climbable(land, box, size))) return { stand: standBy(state, o, box, on, from, { land }).stand, look: boxCenter(box) }
  // Si está en otro piso, se va a ese
  const base = there.rig ? footing(state, there)[2] : box.min[2], low = Math.abs(base - from[2]) > 0.13 * size ? base : from[2], floored = (stand: Vec3, land: Land | null): Vec3 => (low === from[2] || !land ? stand : [stand[0], stand[1], land.ground.under(stand)])
  // A una persona se le deja sitio para hablar; a una mesa se arrima uno
  const middle = there.rig ? footing(state, there) : boxCenter(box), gap = (q.gap ?? (there.rig ? 0.3 : 0.08) * size) + 0.07 * size
  if (there.rig && !q.side) {
    const d = flat(v3.sub(from, middle)), l = v3.len(d), depth = 0.07 * tall(there.rig) * metreOf(state, there)
    const way: Vec3 = l > 1e-6 ? v3.scale(d, 1 / l) : [0, -1, 0]
    const stand: Vec3 = [middle[0] + way[0] * (gap + depth), middle[1] + way[1] * (gap + depth), low]
    return { stand: floored(stand, low === from[2] ? null : mapped([stand])), look: middle }
  }
  const SIDE: { readonly [side: string]: readonly [0 | 1, 1 | -1] } = { front: [1, -1], back: [1, 1], left: [0, -1], right: [0, 1] }
  const inner = (k: 0 | 1): number => Math.max(0, boxSize(box)[k] / 2 - 0.15 * size), spots = Object.entries(SIDE).filter(([side]) => !q.side || side === q.side).map(([, [axis, sign]]) => {
    const across = axis ? 0 : 1, stand: Vec3 = [0, 0, low], look: Vec3 = [0, 0, middle[2]]
    stand[axis] = (sign > 0 ? box.max : box.min)[axis] + sign * gap
    // Por el sitio más a mano de ese lado; si se dice el lado, por el medio
    stand[across] = q.side ? middle[across] : Math.min(middle[across] + inner(across), Math.max(middle[across] - inner(across), from[across]))
    look[axis] = middle[axis]
    look[across] = stand[across]
    return { stand, look }
  })
  if (spots.length === 1) return { ...spots[0], stand: floored(spots[0].stand, low === from[2] ? null : mapped([spots[0].stand])) }
  const map = mapped(spots.map((s) => s.stand)), all = spots.map((s) => ({ ...s, stand: floored(s.stand, map) }))
  // De los sitios que quedan a la altura de la cosa (al borde de una terraza, los de fuera caen a la calle), el que menos haya que andar
  const off = (s: { stand: Vec3 }): number => Math.abs(s.stand[2] - low), least = Math.min(...all.map(off)), good = all.filter((s) => off(s) < least + 0.13 * size), costs = good.map((s) => wayTo(map, from, s.stand)), best = costs.reduce((a, c, i) => (c < costs[a] ? i : a), 0)
  return good[best]
}

// ------------------------------------------------------------------ escaleras

/** Los pasos con los que se sube o se baja un tramo: uno por peldaño (o más, si son pequeños para él o va corriendo). `mark` y `off`: ver Stairs (src/rig/stride.ts). */
type Climb = Way & { readonly mark: number; readonly off: number }
function climbFor(tx: Tx, id: string, f: Flight, running: boolean, of: Vec3, made: string[]): Climb {
  let o = rigObject(tx, id)
  bodyFor(o)
  const metre = metreOf(tx.state, o), step = f.per * f.run
  const lap = 2 * (running ? 0.36 : f.rise > 0 ? 0.6 : 0.54) * Math.sqrt((legLong(o.rig) * metre) / 0.86), plain = f.rise > 0 ? "subir" : "bajar", own = (c: string): boolean => {
    const g = o.rig.clips[c].spare && (c === plain || c.startsWith(`${plain}.`)) ? gaitIn(tx, o, c) : null
    return !!g && Math.abs(o.rig.clips[c].duration - lap) < 0.01 * lap && Math.abs(Math.hypot(g.speed[0], g.speed[1]) * metre * (lap / 2) - step) < 0.01 * step
  }
  let clip = Object.keys(o.rig.clips).find(own)
  if (!clip) {
    clip = plain
    for (let n = 2; o.rig.clips[clip]; n++) clip = `${plain}.${n}`
    makeClip(tx, o, "walk", clip, { speed: (2 * step) / lap, step, lift: 1.5, lean: f.rise > 0 ? 9 : 0, arms: 1.3, climbs: true })
    made.push(clip)
    o = rigObject(tx, id)
  }
  const gait = gaitIn(tx, o, clip)!, v = Math.hypot(gait.speed[0], gait.speed[1]) * metre, dir = v3.norm([gait.speed[0], gait.speed[1], 0]), long = o.rig.clips[clip].duration
  // Con el pie plano, bajo el cuerpo: a cuánto queda de él el medio de la suela
  const [foot, tread] = [...gait.treads][0], mark = (tread.from + 0.4 * tread.long) % 1, at = posedOf(o.rig.bones, playPose(o.rig, o.rig.clips[clip], mark * long)), i = at.index.get(foot)!, ahead = solesOf(o.rig, i).map((p) => v3.dot(dir, v3.sub(carried(at, i, p), of)))
  return { clip, gait, speed: v, rate: 1, lap: long, dir, mark, off: ((Math.min(...ahead) + Math.max(...ahead)) / 2) * metre }
}

/** Los pasos de una cuesta: más cortos y más despacio cuanto más empinada, echado hacia delante al subir. */
function slopeFor(tx: Tx, id: string, { rise }: Slope, flat: Way, made: string[]): Way {
  const o = rigObject(tx, id), metre = metreOf(tx.state, o), less = Math.max(0.5, 1 - (rise > 0 ? 1.1 : 0.8) * Math.abs(rise)), step = less * flat.speed * (flat.lap / 2), speed = flat.speed * less ** (rise > 0 ? 1.4 : 1.1)
  const plain = rise > 0 ? "cuesta arriba" : "cuesta abajo", clip = Object.keys(o.rig.clips).find((c) => { const g = o.rig.clips[c].spare && c.startsWith(plain) ? gaitIn(tx, o, c) : null; return !!g && Math.abs(Math.hypot(g.speed[0], g.speed[1]) * metre - speed) < 0.08 * speed }) ?? (() => {
    let name = plain
    for (let n = 2; o.rig.clips[name]; n++) name = `${plain}.${n}`
    makeClip(tx, o, "walk", name, { speed, step, lean: rise > 0 ? 3 + Math.min(9, 25 * rise) : 0 })
    made.push(name)
    return name
  })()
  const gait = gaitIn(tx, rigObject(tx, id), clip)!
  return { clip, gait, speed: Math.hypot(gait.speed[0], gait.speed[1]) * metre, rate: 1, lap: rigObject(tx, id).rig.clips[clip].duration, dir: v3.norm([gait.speed[0], gait.speed[1], 0]) }
}

// ------------------------------------------------------------------ andar

/** De cuándo a cuándo anda en cada orden que ya tenga. */
export function outings(motion: Motion | undefined): { name: string; start: number; end: number }[] {
  const all = new Map<string, { name: string; start: number; end: number }>()
  for (const m of motion?.moves ?? []) {
    const name = m.part ?? (m.speeds ? m.name : undefined)
    // Coger o señalar algo no ocupa las piernas, salvo que sea un paso de una orden que también anda (anim.carry)
    if (name === undefined || (m.bone !== undefined && !m.name.startsWith(`${name}/`))) continue
    const x = all.get(name)
    all.set(name, x ? { name, start: Math.min(x.start, m.start), end: Math.max(x.end, m.end) } : { name, start: m.start, end: m.end })
  }
  return [...all.values()]
}
/** De una dirección del suelo a otra, en grados: positivo, hacia la izquierda. */
const angle = (a: Vec3, b: Vec3): number => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / DEG
/** Lo que se gira sin pararse antes a girar, y lo que se gira en cada paso cuando sí. */
const EASY = 50, PIVOT = 65
/** Los radios con los que da la vuelta andando quien va a cuatro patas, en alturas suyas. */
const LOOPS = [0.9, 0.7, 0.55, 0.45]
/**
 * Lo que gira un cuerpo en cada paso en el sitio: con las patas lejos de en medio, menos. Mientras una pisa, el cuerpo gira sobre ella, y la
 * pierna tiene que llegar.
 */
function pivotOf(o: Rig): number {
  const feet = feetOf(o.rig).map((f) => o.rig.bones.find((b) => b.name === f)!.head), mid = v3.scale(feet.reduce((a, b) => v3.add(a, b), [0, 0, 0] as Vec3), 1 / (feet.length || 1)), wide = Math.max(1e-6, ...feet.map((f) => v3.len(flat(v3.sub(f, mid)))))
  return Math.min(PIVOT, (2 * Math.asin(Math.min(1, (0.5 * legLong(o.rig)) / (2 * wide)))) / DEG / 1.3)
}
/** Las respuestas dan los segundos redondeados: a menos de esto, dos órdenes van seguidas. */
export const SEAM = 2e-3

defineOp({
  name: "anim.walk",
  label: "Andar hasta un sitio",
  summary:
    "Un personaje va andando a un sitio: a un punto, a un objeto (se para delante, mirándolo) o por un camino. Se gira si hace falta, arranca, anda con los pasos justos y se para con los pies juntos, sin que los pies resbalen. Sube y baja escaleras (rectas, de caracol, con descansillos), cuestas y bordillos: pisa cada peldaño sin pisar el canto, se inclina con la cuesta y va a lo que esté en otro piso. Con `run` o una `speed` alta corre, y con `change` cambia de paso sin pararse. Si no tiene animación de andar, se le hace una a su medida. Varias órdenes seguidas van una detrás de otra. Devuelve cuándo llega, para casar lo siguiente.",
  params: {
    target: S.ref("Esqueleto del personaje."),
    to: S.any('A dónde: un punto del suelo [x, y, z], el id de un objeto (se para delante, a mano) o { object, side: "front", gap: 0.3 }.', { optional: true, names: "object" }),
    path: S.any('Por dónde pasa antes de llegar (o el camino entero, sin `to`): puntos [[x, y, z], …] o una curva de la escena, { curve: "sendero" }. El sitio donde está no hace falta ponerlo.', { optional: true, names: "object" }),
    name: S.str("Nombre de la orden. Si ya tiene una así, la sustituye entera.", { optional: true }),
    start: S.num("Segundo en que empieza. Por defecto, cuando acabe lo que ya anduviera (o el 0).", { optional: true, min: 0 }),
    speed: S.num("A cuántos m/s. Por defecto, lo cómodo para sus piernas.", { optional: true, min: 0.01, max: 50 }),
    run: S.bool("Va corriendo.", { optional: true }),
    clip: S.str("Con qué animación suya (andar en el sitio, en bucle). Por defecto, la que mejor le vaya a esa velocidad.", { optional: true }),
    change: S.arr(S.obj({ at: S.num("A cuántos metros de camino.", { min: 0 }), speed: S.num("m/s.", { optional: true, min: 0.01, max: 50 }), run: S.bool("Corre.", { optional: true }), clip: S.str("Animación.", { optional: true }) }, "Un cambio."), "Cambios de paso por el camino: [{ at: 3, run: true }] echa a correr a los tres metros.", { optional: true }),
    face: S.any("A qué queda mirando al llegar: un objeto, un punto, o null (como llegue). Por defecto, a lo que iba.", { optional: true, nullable: true, names: "object" }),
    bend: S.num("Radio con el que toma las esquinas del camino, en metros.", { optional: true, min: 0 }),
    avoid: S.bool("Rodea lo que haya en medio. Con false va en línea recta, aunque lo atraviese.", { default: true }),
    through: S.refs("Lo que no hay que rodear: hierba, una cortina, una puerta que se abrirá.", { optional: true }),
  },
  examples: [{ target: "esqueleto", to: "mesa" }, { target: "esqueleto", path: [[2, 0, 0], [2, 3, 0]], to: { object: "puerta", side: "front" } }, { target: "esqueleto", to: [0, -8, 0], change: [{ at: 3, run: true }] }],
  run(tx, p) {
    if (p.path !== undefined) {
      const c = Array.isArray(p.path) ? null : worldCurve(tx.state, curveObj(tx, p.path, "path")), n = c && Math.max(2, Math.ceil(c.length / 0.5) + 1)
      p.path = c ? Array.from({ length: n! }, (_, i) => c.at((c.length * i) / (n! - 1)).p) : validate({ path: p.path }, { path: S.arr(S.vec3("Punto [x, y, z]."), "Puntos del camino.", { min: 1 }) }).path
    }
    const first = rigObject(tx, p.target), id = first.id, made: string[] = [], posed = !isRestPose(first.rig.pose) && !leftover(first)
    if (p.to === undefined && !p.path && !p.face) throw new KultureError("bad_params", "Di a dónde va: `to` (un punto, un objeto) o `path` (un camino).", { path: "to", example: { op: "anim.walk", target: id, to: [2, 0, 0] } })
    if (p.run !== undefined && p.clip !== undefined) throw new KultureError("bad_params", "Usa `run` o `clip`, no los dos.", { path: "run" })
    let name: string = p.name ?? "andar"
    if (p.name === undefined) for (let n = 2; first.motion?.moves?.some((m) => m.name === name || m.part === name); n++) name = `andar.${n}`
    // Sin decir cuándo: si es una orden que ya estaba, cuando estaba; si es nueva, detrás de las demás. Pegada a otra, justo a la vez
    const own = (first.motion?.plays ?? []).filter((x) => x.part === name).map((x) => x.start)
    let kept = withoutPart(first.motion, name)
    const others = outings(kept), asked: number = p.start ?? (own.length ? Math.min(...own) : undefined) ?? outings(first.motion).find((x) => x.name === name)?.start ?? busyUntil({ ...first, motion: kept } as Rig)
    let start = others.find((x) => Math.abs(x.end - asked) < SEAM)?.end ?? asked, clash = others.find((x) => start < x.end - 1e-6 && start >= x.start - SEAM)
    spanOf({ start, end: start })
    if (clash) throw new KultureError("bad_params", `En el segundo ${r3(start)} "${id}" todavía está en «${clash.name}», hasta el ${r3(clash.end)}.`, { path: "start", hint: `Sin \`start\` va detrás. Para cambiar aquella orden, repite su nombre: name: "${clash.name}".` })
    // Quien está sentado o tumbado, antes se levanta
    const rises = postureAt({ ...first, motion: kept } as Rig, start) ? start : null
    if (rises !== null) {
      tx.update(id, { motion: kept })
      runOp(tx, tx.state, { op: "anim.act", target: id, do: "stand", name, start }, `anim.act de «${name}»`, new Set([id]))
      kept = rigObject(tx, id).motion
      start = Math.max(...kept!.plays!.filter((x) => x.part === name).map((x) => x.end ?? 0))
    }
    // Y quien está subido a una caja, se baja
    const whither = p.path?.[0] ?? p.to, perch = p.avoid && whither !== undefined ? getsDown(tx, id, name, start, sceneWith(tx, rigObject(tx, id), kept ?? {}, start), kept, (s) => towards(tx, s, whither), (s) => loadOf(s, id, start)) : null
    if (perch) {
      kept = rigObject(tx, id).motion
      // Quien lo mandó a esa altura contaba con que seguía ahí arriba
      if (Array.isArray(p.to) && Math.abs(p.to[2] - perch.z) < 1e-3) p.to = [p.to[0], p.to[1], footing(tx.state, tx.state.objects.get(id)!)[2]]
      start = Math.max(...kept!.plays!.filter((x) => x.part === name).map((x) => x.end ?? 0))
    }
    const ways = [wayFor(tx, id, p, "", made)], changes = (p.change ?? []) as (Asked & { at: number })[]
    changes.forEach((c, i) => {
      if (c.at <= (i ? changes[i - 1].at : 0)) throw new KultureError("bad_params", "Los cambios de paso van en orden, cada uno más adelante que el anterior.", { path: `change[${i}].at`, received: c.at })
      if (c.speed === undefined && c.run === undefined && c.clip === undefined) throw new KultureError("bad_params", `change[${i}] no dice a qué cambia.`, { path: `change[${i}]`, example: { at: c.at, run: true } })
      ways.push(wayFor(tx, id, c, `change[${i}].`, made))
    })
    const level0 = ways[0]
    const below = groundWork(tx, id, kept, start, posed, made), plays: Play[] = [], moves: Move[] = []
    // Dónde está y hacia dónde mira cuando empieza
    const o = rigObject(tx, id), base: Motion = { ...kept, plays: below }, state = sceneWith(tx, o, base, start), now = state.objects.get(id)! as Rig, W = worldMatrix(state, now), at = footing(state, now), of = inside(state, now, at), size = tall(o.rig) * metreOf(state, now)
    const through = new Set((p.through ?? []).flatMap((x: string) => [tx.obj(x).id, ...descendants(state, tx.obj(x).id).map((d) => d.id)]) as string[]), last = p.path?.length ? (p.path[p.path.length - 1] as Vec3) : at
    const goal = p.to === undefined ? null : goalOf(tx, state, now, p.to, last, (goals) => (p.avoid && !p.path ? landOf(tx, state, id, start, goals, through) : null)), points = [at]
    // Un poco más alto o más bajo en el mismo sitio es el mismo sitio: no hay a dónde ir. En otra planta, no
    for (const q of [...((p.path ?? []) as Vec3[]), ...(goal ? [goal.stand] : [])]) { const last = points[points.length - 1]; if (v3.dist(flat(q), flat(last)) > 0.004 * size || Math.abs(q[2] - last[2]) > 0.13 * size) points.push(q) }
    // Por donde se pueda pasar: rodeando lo que haya en medio. Un camino dado se sigue tal cual, y se dice si atraviesa algo
    const land = p.avoid && points.length > 1 ? landOf(tx, state, id, start, points.slice(1), through) : null, around = land && !p.path ? detour(tx, land, id, points[1], p.to) : null
    if (land && p.path) crossing(tx, land, points)
    if (around) points.splice(1, 1, ...around.points)
    let t = start, facing = v3.norm(flat(m4.dir(W, ways[0].dir)))
    // A cuatro patas no se gira en el sitio si hay sitio para dar la vuelta andando: con el cuerpo largo, las patas barrerían el suelo
    const four = longOf(o) > 0, loop = four && land && points.length > 1 ? land.ground.curl(points[1], points[0], v3.scale(facing, -1), LOOPS) : []
    if (loop.length > 1) points.splice(1, 0, ...loop.slice(0, -1).reverse())
    /** Se gira en el sitio, dando pasos. Devuelve el pie que ha pisado el último. */
    const pivot = (deg: number, what: string, lap: number): string | null => {
      // Si no va a ninguna parte, los dos pies: con uno solo, el otro se quedaría torcido donde estaba
      const step = stepping(tx, id, made), halves = Math.max(points.length > 1 ? 1 : 2, Math.ceil(Math.abs(deg) / pivotOf(o))), long = (halves * lap) / 2, P = parentOf(state, now)
      moves.push({ name: `${name}.${what}`, part: name, start: t, end: t + long, ease: "smooth", turn: { axis: qrot(qconj(qeuler(now.r)), P ? m4.dir(m4.invert(rigid(P)), [0, 0, 1]) : [0, 0, 1]), deg: deg * (m4.det3(W) < 0 ? -1 : 1), about: of } })
      // Abre el paso con el pie del lado hacia el que gira: el otro es el que pisa primero
      const feet = [...step.gait.treads.keys()], stays = feet.find((f) => sideOf(o, f) === (deg > 0 ? -1 : 1)) ?? feet[0], rate = step.duration / lap
      plays.push({ clip: step.clip, part: name, start: t, end: t + long, from: step.gait.treads.get(stays)!.from * step.duration, fade: lap / 4, leave: lap / 4, ...(Math.abs(rate - 1) > 1e-3 ? { speed: rate } : {}) })
      t += long
      return halves % 2 ? (feet.find((f) => sideOf(o, f) === -sideOf(o, stays)) ?? null) : stays
    }
    let steps = 0, length = 0, stands = at, passes: number[] = [], climbs: Record<string, unknown> | null = null
    if (points.length > 1) {
      const way = v3.norm(flat(v3.sub(points[1], points[0]))), off = v3.len(way) > 0.5 ? angle(facing, way) : 0, turned = Math.abs(off) > (four ? 20 : EASY) ? pivot(off, "girar", ways[0].lap) : null
      const P = parentOf(state, now), grow = P ? Math.cbrt(Math.abs(m4.det3(P))) : 1, bend = p.bend ?? (land && around ? widest(land, points, (four ? 0.7 : 0.35) * size) : (four ? 0.7 : 0.35) * size)
      const curve = (points: readonly Vec3[]) => { const c = checkCurve({ points, closed: false, ...(points.length > 2 && bend > 0 ? { bend } : {}) }, "path"); return P ? bakeCurve(c, m4.invert(P)) : c }
      let def = curve(points), walk = walkOf({ name, start: t, end: t, ease: "linear", path: def })
      // Si el suelo sube o baja, el camino va llano y con él se guarda lo que sube
      const level = points.map((p): Vec3 => [p[0], p[1], at[2]]), flatDef = land ? curve(level) : def, flatWalk = land ? walkOf({ name, start: t, end: t, ease: "linear", path: flatDef }) : walk
      const given: Line = points.flatMap((p, i) => [i ? level.slice(1, i + 1).reduce((n, q, k) => n + v3.dist(q, level[k]), 0) : 0, p[2]]), rise = land && flatWalk.length > 1e-3 ? terrainOf(state, land.skip, flatWalk, P, given, at[2], { size, leg: (legLong(o.rig) * size) / tall(o.rig), step: stepUp(o, size), ...(longOf(o) ? { long: longOf(o) * metreOf(state, now) } : {}), side: Math.max(0.03 * size, 0.8 * spreadOf(o)), grow, runs: p.run === true }) : null
      if (rise) (def = flatDef), (walk = flatWalk)
      length = walk.length * grow
      const stairs = rise?.flights.length && bodyOf(o.rig) ? rise.flights.map((f) => climbFor(tx, id, { ...f, from: f.from * grow, to: f.to * grow, run: f.run * grow, rise: f.rise * grow }, p.run === true, of, made)) : []
      if (stairs.length && ways.length > 1) tx.warnings.push("Con escaleras por medio, los cambios de paso (`change`) no se hacen: parte el camino en varias órdenes.")
      // En una cuesta, pasos de cuesta, si nadie ha dicho cómo va
      if (rise && !stairs.length && ways.length === 1 && bodyOf(o.rig) && [p.speed, p.run, p.clip].every((x) => x === undefined || x === false)) for (const x of rise.slopes) {
        const from = Math.max(0, x.from * grow - 0.1 * size), to = x.to * grow
        if (from < 0.4 * size && ways.length === 1) ways[0] = slopeFor(tx, id, x, ways[0], made)
        else changes.push({ at: from }), ways.push(slopeFor(tx, id, x, level0, made))
        if (to < length - 0.8 * size) changes.push({ at: to }), ways.push(level0)
      }
      const go = ways.filter((_, i) => !i || (!stairs.length && changes[i - 1].at < length - 1e-3))
      if (go.length < ways.length && !stairs.length) tx.warnings.push(`El camino mide ${r3(length)} m: ${ways.length - go.length > 1 ? "hay cambios de paso que caen" : "un cambio de paso cae"} después de llegar.`)
      // Echa a andar con el pie que no acaba de pisar o, si va hacia un lado, con el de ese lado
      const { treads } = go[0].gait, stays = turned && treads.has(turned) ? turned : ([...treads.keys()].find((f) => sideOf(o, f) === (off > 0 ? -1 : 1)) ?? [...treads.keys()][0]), whole = rigObject(tx, id), clips = whole.rig.clips
      const main: Pace = { speed: go[0].speed, lap: go[0].lap, beat: treads.get(stays)!.from, at: 0, ahead: 0 }, over = stairs.length ? pacedOver(main, stairs.map((w, i) => {
        const f = rise!.flights[i], beat = [...w.gait.treads.values()][0].from
        return { from: f.from * grow, to: f.to * grow, run: f.run * grow, mark: w.mark, off: w.off, pace: { speed: w.speed, lap: w.lap, beat, at: 0, ahead: inStep(tx.state, whole, clips[go[0].clip], clips[w.clip]) ?? 0 } }
      }), length) : null
      const plan = over ?? paced(go.map((w, i): Pace => ({ speed: w.speed, lap: w.lap, beat: i ? [...w.gait.treads.values()][0].from : treads.get(stays)!.from, at: i ? changes[i - 1].at : 0, ahead: i ? (inStep(tx.state, whole, clips[go[i - 1].clip], clips[w.clip]) ?? 0) : 0 })), length)
      const small = go.length === 1 && !over && plan.stretch < 0.85, end = t + plan.time, cast = over ? over.which.map((k) => (k ? stairs[k - 1] : go[0])) : go
      cast.forEach((w, i) => {
        const x = plan.plays[i], last = i === cast.length - 1
        plays.push({
          clip: w.clip, part: name, start: t + x.start, fade: x.fade, ...(last ? { end: end - plan.leave, leave: plan.leave } : { end: t + plan.plays[i + 1].start }), ...(w.rate !== 1 ? { speed: w.rate } : {}), ...(i ? {} : { from: plan.from * clips[w.clip].duration }),
          ...(small ? { weight: plan.stretch } : {}), ...(i ? { step: { on: cast[i - 1].clip, by: inStep(tx.state, whole, clips[cast[i - 1].clip], clips[w.clip]) ?? 0 } } : {}),
        })
      })
      const move: Move = { name, start: t, end, ease: "linear", path: def, ...(v3.len(of) > 1e-9 ? { of } : {}), front: ways[0].dir, ahead: Math.min((0.12 * size) / grow, walk.length / 6), speeds: plan.speeds, ...(rise ? { relief: rise.relief } : {}) }
      moves.push(move)
      steps = plan.steps
      passes = (around && around.points.length > 4 ? [] : walk.marks.slice(1, -1)).map((s) => timeAlong(plan.speeds, s / walk.length) + t)
      facing = v3.norm(flat(v3.sub(points[points.length - 1], points[points.length - 2])))
      stands = points[points.length - 1]
      if (rise) {
        const up = reliefLater().heightAt(rise.relief.body, walk.length) * grow
        stands = [stands[0], stands[1], at[2] + up]
        climbs = { up: r3(up), ...(rise.flights.length ? { stairs: rise.flights.map((f, i) => ({ at: r3(f.from * grow), treads: f.count, rise: r3(f.rise * grow), run: r3(f.run * grow), ...(f.per > 1 ? { by: f.per } : {}), ...(stairs[i] ? { clip: stairs[i].clip } : {}) })) } : {}), ...(rise.slopes.length ? { slopes: rise.slopes.map((x) => ({ at: r3(x.from * grow), length: r3((x.to - x.from) * grow), degrees: r3(Math.atan(x.rise) / DEG) })) } : {}) }
      }
      t = end
      const look = lookFor(tx, state, p, goal, stands)
      if (look) {
        const left = angle(facing, flat(v3.sub(look, stands)))
        // Poco: con los últimos pasos. Mucho: se para y se gira
        if (Math.abs(left) > 40) pivot(left, "mirar", cast[cast.length - 1].lap)
        else if (Math.abs(left) > 0.5) moves.push({ name: `${name}.mirar`, part: name, start: end - Math.max(plan.leave, Math.min(plan.time / 2, 0.6)), end, ease: "smooth", look, front: ways[0].dir, eye: of })
      }
    } else {
      const look = lookFor(tx, state, p, goal, stands), left = look ? angle(facing, flat(v3.sub(look, stands))) : 0
      if (Math.abs(left) < 0.5) throw new KultureError("no_effect", `"${id}" ya está ahí.`, { path: "to" })
      pivot(left, "mirar", ways[0].lap)
    }
    spanOf({ start, end: t })
    const all = [...below, ...plays].map((x, i) => ({ x, i })).sort((a, b) => a.x.start - b.x.start || a.i - b.i).map((x) => x.x)
    tx.update(id, { motion: { ...base, moves: [...(kept?.moves ?? []), ...moves], plays: all } })
    tx.focus(id)
    // La que venía después se hizo para salir de donde acababa la de antes: si esta acaba en otro sitio o más tarde, ya no enlaza
    const next = others.filter((x) => x.start > start + SEAM).sort((x, y) => x.start - y.start)[0], off = next && kept!.moves!.find((m) => (m.part ?? m.name) === next.name && m.path)
    if (next && off) {
      const P = parentOf(state, now), then = stateAtTime(tx.state, off.start), was = walkOf(off).at(0).p, from = P ? m4.point(P, was) : was, here = footing(then, then.objects.get(id)! as Rig), late = t > next.start + SEAM, away = v3.dist(here, from)
      if (late || away > 0.01 * size) tx.warnings.push(`«${next.name}» ${late ? `sale en el segundo ${r3(next.start)}, y esta acaba en el ${r3(t)}` : `se hizo para salir de ${JSON.stringify(rv(from))} y ahora sale de ${JSON.stringify(rv(here))}, a ${r3(away)} m: llegará, pero andando de lado`}. Repite aquella orden con su nombre para que enlace (name: "${next.name}"${late ? `, start: ${r3(t)}` : ""}).`)
    }
    const done = stateAtTime(tx.state, t), end = done.objects.get(id)!, ahead = v3.norm(flat(m4.dir(worldMatrix(done, end), ways[0].dir)))
    return {
      id, name, start: r3(start), end: r3(t), ...(steps ? { steps, length: r3(length), speed: r3(ways[0].speed), clip: ways.length > 1 ? ways.map((w) => w.clip) : ways[0].clip } : {}), ...(made.length ? { made } : {}),
      ...(rises !== null ? { rises: r3(rises) } : {}), ...(perch ? { stepsOff: perch.on } : {}), ...(climbs ? { climbs } : {}), ...(passes.length ? { passes: passes.map(r3) } : {}), ...(around && around.points.length > 1 ? { around: around.around } : {}), stands: rv(footing(done, end)), faces: rv(ahead), sceneLength: r3(timeLength(tx.state)),
    }
  },
})

/** El camino hasta un sitio, rodeando lo que haya en medio, sin el punto del que sale. */
function detour(tx: Tx, land: Land, id: string, to: Vec3, asked: unknown): { points: Vec3[]; around: string[] } {
  const { ground, flood, from, sunk, size } = land, wide = 0.135 * size, up = (p: Vec3): Vec3 => [p[0], p[1], ground.height(p) + sunk]
  const high = Math.abs(up(to)[2] - to[2]) > 0.13 * size
  if ((ground.free(up(to)) <= 0 || high) && Array.isArray(asked)) {
    // Un punto dentro de un mueble, debajo de una mesa o donde hay alguien: se queda al lado
    const near = ground.closest(flood, to), level = near && Math.abs(near[2] + sunk - to[2]) < 0.13 * size
    if (near && (level || !high) && v3.dist(flat(near), flat(to)) < 0.8 * size) {
      const by = ground.beside(near), who = by === null ? undefined : tx.objects.get(by)?.skin?.rig
      tx.warnings.push(`En ${JSON.stringify(rv(to))} no cabe de pie${by ? `: está "${who ?? by}"` : ""}. Se queda en ${JSON.stringify(rv(near))}.`)
      to = near
    }
  }
  const there: Vec3 = ground.free(up(to)) > 0 ? up(to) : to
  if (Array.isArray(asked) && Math.abs(there[2] - to[2]) > 0.13 * size) tx.warnings.push(`En ${JSON.stringify(rv(to))} no hay nada que pisar a esa altura: lo que hay ahí está a z = ${r3(there[2])}, y a eso va.`)
  if (ground.clear(from, there, wide)) return { points: [there], around: [] }
  const way = ground.free(there) > 0 ? ground.route(flood, from, there) : null, what = typeof asked === "string" ? `"${asked}"` : asked && typeof asked === "object" && "object" in asked ? `"${asked.object}"` : JSON.stringify(rv(to))
  if (!way) {
    const near = ground.closest(flood, to), by = near && ground.beside(near), gap = ground.free(there) > 0 ? ground.gap(flood, there) : null, high = gap && Math.abs(gap.up) > 0.13 * size
    const slope = ground.steep(there) ?? ground.steep(from), cut = slope ? ` "${slope.by}" está a ${Math.round(slope.degrees)}°: andando se sube y se baja hasta 40.` : !gap ? "" : high ? ` No hay escalera, rampa ni bordillo que lleve hasta ahí: lo más cerca, de ${JSON.stringify(rv(gap.from))} a ${JSON.stringify(rv(gap.to))}, ${r3(Math.abs(gap.up))} m más ${gap.up > 0 ? "arriba" : "abajo"}.` : ` Lo corta ${gap.by.length ? gap.by.map((x) => `"${x}"`).join(", ") : `un hueco de ${r3(v3.dist(flat(gap.from), flat(gap.to)))} m`}, entre ${JSON.stringify(rv(gap.from))} y ${JSON.stringify(rv(gap.to))}.`
    throw new KultureError("blocked", `"${id}" no puede llegar andando a ${what}: no hay por dónde pasar.${cut}${near && !high ? ` Lo más cerca que llega es ${JSON.stringify(rv(near))}${by ? `, junto a "${by}"` : ""}.` : ""}`, { path: "to", hint: high ? `Pon una escalera (component.create { kind: "stairs", args: { height: ${r3(Math.abs(gap!.up))} } }) o una rampa de menos de 40°; sube de un paso hasta ${r3(0.13 * size)} m.` : `Le hacen falta ${r3(2 * wide)} m de ancho y ${r3(0.95 * size)} de alto. Aparta algo, di otro lado ({ object, side }), qué puede atravesar (through: ["${gap?.by[0] ?? "puerta"}"]), o avoid: false para que vaya en línea recta.` })
  }
  if (way.room < 0.85 * wide) tx.warnings.push(`Pasa muy justo${way.beside.length ? ` ${way.beside.length > 1 ? "entre" : "junto a"} ${way.beside.map((x) => `"${x}"`).join(" y ")}` : ""}: ${r3(way.room)} m a cada lado, y su cuerpo ocupa ${r3(wide)}.`)
  // Qué ha rodeado: lo que hay en la línea recta
  const met = new Set<string>(), n = Math.ceil(v3.dist(from, there) / (wide / 2))
  for (let k = 1; k < n; k++) { const p = v3.lerp(from, there, k / n), by = ground.free(p) < wide ? ground.beside(p) : null; if (by) met.add(by) }
  return { points: [...way.points.slice(1, -1).map(up), there], around: [...met] }
}
/** El radio más abierto con el que tomar las esquinas de un camino sin arrimarse a las cosas más de lo que ya se arrima él. */
function widest({ ground, size }: Land, points: readonly Vec3[], bend: number): number {
  if (points.length < 3) return bend
  const least = (r: number): number => {
    const walk = walkCurve(checkCurve({ points, closed: false, ...(r > 0 ? { bend: r } : {}) }, "path")), n = Math.max(2, Math.ceil(walk.length / (0.5 * ground.cell)))
    return ground.tightest(Array.from({ length: n + 1 }, (_, k) => walk.at((walk.length * k) / n).p), 0.27 * size)
  }
  const straight = Math.min(least(0), 0.22 * size)
  for (const k of [1, 0.75, 0.55, 0.4, 0.25]) if (least(k * bend) > straight - 0.6 * ground.cell) return k * bend
  return 0.15 * bend
}
/** Avisa si un camino que se ha dicho a mano atraviesa algo. */
function crossing(tx: Tx, { ground, size }: Land, points: readonly Vec3[]): void {
  const wide = 0.135 * size, met = new Set<string>()
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], n = Math.ceil(v3.dist(a, b) / (0.3 * wide))
    for (let k = 0; k <= n; k++) { const p = v3.lerp(a, b, k / n), end = Math.min(v3.dist(p, points[0]), v3.dist(p, points[points.length - 1])); if (ground.free(p) < 0.5 * wide && end > 1.5 * wide) { const by = ground.beside(p); if (by) met.add(by) } }
  }
  if (met.size) tx.warnings.push(`Ese camino pasa por en medio de ${[...met].map((x) => `"${x}"`).join(", ")}. Sin \`path\`, busca él por dónde rodearlo.`)
}

/** Lo que se separan los pies del medio, en el mundo. */
const spreadOf = (o: Rig): number => {
  const feet = feetOf(o.rig).map((f) => o.rig.bones.find((b) => b.name === f)!.head[0])
  return feet.length ? ((Math.max(...feet) - Math.min(...feet)) / 2) * v3.len(o.s) / Math.sqrt(3) : 0
}
/** De qué lado del cuerpo es un pie. */
const sideOf = (o: Rig, foot: string): number => {
  const feet = feetOf(o.rig).map((f) => o.rig.bones.find((b) => b.name === f)!), mid = feet.reduce((n, b) => n + b.head[0], 0) / (feet.length || 1)
  return Math.sign((feet.find((b) => b.name === foot)?.head[0] ?? mid) - mid)
}
/** Los pasos en el sitio de un personaje, para girarse. */
function stepping(tx: Tx, id: string, made: string[]): { clip: string; gait: Gait; duration: number } {
  let o = rigObject(tx, id)
  const clip = NAMES.turn
  if (!o.rig.clips[clip]) {
    makeClip(tx, o, "turn", clip)
    made.push(clip)
    o = rigObject(tx, id)
  }
  const gait = gaitOf(tx.state, o, o.rig.clips[clip])
  if (!gait) throw new KultureError("bad_params", `«${clip}» no es una animación de pasos en el sitio.`, { hint: `Hazla otra vez: anim.gait { target: "${id}", kind: "turn" }.` })
  return { clip, gait, duration: o.rig.clips[clip].duration }
}
/** A qué queda mirando, en el mundo; null si a nada. */
function lookFor(tx: Tx, state: State, p: Record<string, any>, goal: { look: Vec3 | null } | null, stands: Vec3): Vec3 | null {
  if (p.face === null) return null
  if (p.face === undefined) return goal?.look && v3.len(flat(v3.sub(goal.look, stands))) > 1e-3 ? goal.look : null
  if (typeof p.face === "string") {
    const x = state.objects.get(tx.obj(p.face).id)!
    return x.rig ? footing(state, x) : middleOf(state, x)
  }
  if (Array.isArray(p.face) && p.face.length === 3 && p.face.every((x: unknown) => typeof x === "number" && Number.isFinite(x))) return p.face as Vec3
  throw new KultureError("bad_params", "`face` es un punto [x, y, z], el id de un objeto o null.", { path: "face", received: p.face })
}
