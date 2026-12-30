// Personajes que tocan, cogen, miran y señalan. Se dice a qué («mano.r a la taza», «cabeza a la puerta») y aquí se decide cómo: de
// qué lado la coge, hacia dónde mira la palma, cuánto tarda. Que el brazo llegue, que el cuerpo se incline o se agache y que los
// pies no se muevan sale solo en cada instante (src/rig/tasks.ts).

import { type Vec3, boxCenter, boxSize, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { type Obj, type State, descendants, isShown, neutralMesh, shownTriangles, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { type Motion, type Move, PACES, isRiding } from "../core/motion.ts"
import { spaceIn, spotIn, stateAtTime, timeLength } from "../core/time.ts"
import { Probe } from "../query/probe.ts"
import { type Handle, handleOf } from "../query/handle.ts"
import { type RigDef, evalPose, tall } from "../rig/rig.ts"
import { skinnedBy } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { type Arm, armOf, fingersBy, palmOf } from "../rig/tasks.ts"
import { type Curl, SHAPES, type Shape, handLong, handOf, restsOf, shaped } from "../rig/fingers.ts"
import { sceneWith, skinAt, spanOf, spotOf, wholeBox } from "./motion.ts"
import { withoutPart } from "./parts.ts"
import { HAND, closing, fingersFor, handHere, handWish, holdOf, missed } from "./grasp.ts"
import { boneIndex, rigObject } from "./rig.ts"

type Rig = Obj & { rig: RigDef }
const UP: Vec3 = [0, 0, 1]
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
const clamp = (x: number, a: number, b: number): number => Math.min(Math.max(a, b), Math.max(Math.min(a, b), x))
const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))
/** Lo que mide en el mundo un metro del esqueleto. */
const metreOf = (state: State, o: Obj): number => v3.len(m4.dir(worldMatrix(state, o), UP))

// ------------------------------------------------------------------ cómo se coge una cosa

const GRIPS = ["side", "top", "press", "handle"] as const
/** Cómo toca una mano algo, en el mundo: qué punto va a dónde, hacia dónde mira la palma y hacia dónde van los dedos. `part`: qué parte de la mano queda ahí (0, la muñeca; 1, la punta). */
type Grasp = { readonly kind: (typeof GRIPS)[number]; readonly at: Vec3; readonly palm: Vec3; readonly fingers: Vec3; readonly part: number }

/** Lo que hay del hueso de la mano a la piel de la palma, en el espacio del esqueleto. */
function thickness(state: State, o: Rig, arm: Arm): number {
  const i = o.rig.bones.findIndex((b) => b.name === arm.bone), bone = o.rig.bones[i], palm = palmOf(o.rig, arm), deep: number[] = []
  for (const m of skinnedBy(state, o.id)) {
    const mesh = neutralMesh(m), sk = m.skin!
    if (sk.n !== mesh.nv) continue
    for (let v = 0; v < mesh.nv; v++) {
      let most = v * 4
      for (let j = most + 1; j < v * 4 + 4; j++) if (sk.w[j] > sk.w[most]) most = j
      if (sk.idx[most] !== i) continue
      const d = v3.dot(v3.sub(m4.point(sk.bind as number[], mesh.vert(v)), bone.head), palm)
      if (d > 0) deep.push(d)
    }
  }
  return deep.length > 8 ? deep.sort((a, b) => a - b)[Math.floor(0.7 * deep.length)] : 0.1 * v3.dist(bone.head, bone.tail)
}

/** Lo que mide la mano entera respecto a su hueso: con dedos, ese hueso acaba en los nudillos. */
const wholeHand = (rig: RigDef, bone: string): number => { const b = rig.bones.find((x) => x.name === bone)!; return handLong(rig, bone) / v3.dist(b.head, b.tail) }

/** Lo primero que toca un rayo de una cosa y lo que cuelga de ella. */
function touch(state: State, o: Obj, from: Vec3, dir: Vec3): Vec3 | null {
  let best: { t: number; point: Vec3 } | null = null
  for (const x of [o, ...descendants(state, o.id)]) {
    if (x.kind !== "mesh" || !x.mesh || !isShown(state, x, o.id)) continue
    const tri = shownTriangles(x), hit = new Probe(tri.positions, tri.normals, worldMatrix(state, x)).cast(from, dir)
    if (hit && (!best || hit.t < best.t)) best = hit
  }
  return best && best.point
}

/** Cómo se coge un mango: la mano lo rodea, con el pulgar hacia la cabeza si se puede, los dedos hacia donde va el brazo y, si está sobre algo, la palma hacia abajo. */
function byHandle({ at, axis, radius }: Handle, low: boolean, ahead: Vec3, side: number, thick: number, part: number): Grasp {
  const u = v3.norm(v3.cross(axis, Math.abs(axis[2]) < 0.8 ? UP : [1, 0, 0])), w = v3.cross(axis, u), inward = v3.scale(v3.cross(ahead, UP), side > 0 ? 1 : -1)
  let best: { palm: Vec3; fingers: Vec3; cost: number } | null = null
  for (let deg = 0; deg < 360; deg += 10) for (const thumb of [1, -1]) {
    const a = (deg * Math.PI) / 180, palm = v3.add(v3.scale(u, Math.cos(a)), v3.scale(w, Math.sin(a))), T = v3.scale(axis, thumb), fingers = side > 0 ? v3.cross(T, palm) : v3.cross(palm, T)
    const cost = 1 - v3.dot(fingers, ahead) + (thumb < 0 ? 0.35 : 0) + (low ? 1.2 * (1 + palm[2]) : 0.5 * (1 - Math.max(v3.dot(palm, inward), -palm[2])))
    if (!best || cost < best.cost - 1e-9) best = { palm, fingers, cost }
  }
  return { kind: "handle", at: v3.sub(at, v3.scale(best!.palm, radius + thick)), palm: best!.palm, fingers: best!.fingers, part }
}

/** Cómo coge un personaje una cosa con una mano, desde donde está. `both`: la coge con las dos. */
function graspOf(state: State, o: Rig, arm: Arm, other: Obj, asked?: (typeof GRIPS)[number], both = false): Grasp | null {
  const box = wholeBox(state, other)
  if (!boxValid(box)) return null
  const W = worldMatrix(state, o), at = evalPose(o.rig.bones, o.rig.pose), bone = (n: string): number => at.index.get(n)!, metre = metreOf(state, o), shoulder = m4.point(W, at.head[bone(arm.top)]), k = bone(arm.bone)
  const hand = v3.dist(at.head[k], at.tail[k]) * wholeHand(o.rig, arm.bone) * metre, thick = thickness(state, o, arm) * metre, long = (v3.dist(at.head[bone(arm.top)], at.head[bone(arm.low)]) + v3.dist(at.head[bone(arm.low)], at.tail[k])) * metre
  // De frente a lo más cercano de la cosa; si está encima o debajo, hacia donde mire
  const middle = boxCenter(box), near = shoulder.map((x, i) => clamp(x, box.min[i], box.max[i])) as Vec3, seen = [flat(v3.sub(near, shoulder)), flat(v3.sub(middle, shoulder)), flat(m4.dir(W, [0, -1, 0]))].find((d) => v3.len(d) > 0.03 * metre) ?? ([0, -1, 0] as Vec3)
  const size = boxSize(box), thin = size.indexOf(Math.min(...size)), others = size.filter((_, i) => i !== thin), plate = size[thin] < 0.45 * Math.min(...others)
  // Una placa en la pared (un interruptor, una puerta) se toca de frente, no de donde esté uno
  const face = plate && thin < 2 && Math.abs(v3.norm(seen)[thin]) > 0.6 ? thin : -1, ahead = face < 0 ? v3.norm(seen) : ([0, 1, 2].map((i) => (i === face ? Math.sign(seen[i]) : 0)) as Vec3)
  const out = v3.scale(v3.cross(ahead, UP), arm.side > 0 ? -1 : 1), along = (d: Vec3): number => d.reduce((s, x, i) => s + Math.abs(x) * size[i], 0), deep = along(ahead), wide = along(out), high = size[2]
  // Con una mano no se abarca lo grande; con las dos, lo que quepa entre los brazos
  const large = both ? wide > 0.45 * tall(o.rig) * metre : Math.min(deep, wide) > 2 * hand
  const kind = asked ?? (face >= 0 ? "press" : (plate && thin === 2) || (large && box.max[2] < shoulder[2] - 0.1 * long) ? "top" : large ? "press" : "side")
  const nimble = !!handOf(o.rig, arm.bone, palmOf(o.rig, arm)), haft = asked === "handle" || (asked === undefined && !both) ? handleOf(state, other, hand) : null
  if (haft) return byHandle(haft, haft.at[2] - haft.radius - box.min[2] < 0.3 * hand && Math.abs(haft.axis[2]) < 0.6, v3.norm(flat(v3.sub(haft.at, shoulder))), arm.side, thick, nimble ? 0.5 : 0.6)
  if (asked === "handle") throw new KultureError("no_effect", `No veo por dónde se coge "${other.id}": no tiene un trozo largo y delgado que quepa en la mano.`, { path: "grip", hint: 'Si lo tiene en una pieza aparte, llámala "mango" o "tirador". Si no, quita `grip` y se coge según su forma.' })
  /** Un punto de la cosa lo más cerca posible de `p`, sin arrimarse a sus cantos. */
  const inside = (p: Vec3): Vec3 => p.map((x, i) => { const edge = Math.min(0.35 * hand, size[i] / 2); return clamp(x, box.min[i] + edge, box.max[i] - edge) }) as Vec3
  if (kind === "top") {
    const p = inside(v3.add(shoulder, v3.scale(ahead, 0.55 * long))), top = touch(state, other, [p[0], p[1], box.max[2] + 1], [0, 0, -1]) ?? ([p[0], p[1], box.max[2]] as Vec3)
    return { kind, at: v3.add(top, [0, 0, thick]), palm: [0, 0, -1], fingers: ahead, part: 0.65 }
  }
  if (kind === "press") {
    const p = inside(v3.sub(shoulder, [0, 0, 0.15 * long])), front = touch(state, other, v3.sub(p, v3.scale(ahead, deep + 1)), ahead) ?? v3.sub(p, v3.scale(ahead, deep / 2))
    // Un botón, con la punta de los dedos; una puerta, con la palma
    return Math.min(wide, high) > 1.5 * hand ? { kind, at: v3.sub(front, v3.scale(ahead, thick)), palm: ahead, fingers: UP, part: 0.5 } : { kind, at: front, palm: [0, 0, -1], fingers: ahead, part: 1 }
  }
  // Con dedos, la cosa se apoya donde acaba la palma, y ellos la rodean; lo bastante lejos de la muñeca para que el pulgar entre por este lado
  const rests = nimble ? clamp(0.38 + deep / 2 / hand, 0.46, 0.62) : 0.6
  // De lado: a media altura, con sitio para la mano por debajo; lo alto, a la altura del pecho; lo hondo, por la parte de delante
  const half = 0.2 * hand, z = clamp(high > 4 * hand ? shoulder[2] - 0.35 * long : middle[2], box.min[2] + half, Math.max(box.min[2] + half, box.max[2] - half / 2)), p = v3.sub([middle[0], middle[1], z], v3.scale(ahead, Math.max(0, deep / 2 - (both ? 1.5 : 0.7) * hand)))
  const skin = touch(state, other, v3.add(p, v3.scale(out, wide + 1)), v3.scale(out, -1)) ?? v3.add(p, v3.scale(out, wide / 2)), way = v3.sub(skin, shoulder)
  // Los dedos, a medio camino entre seguir al brazo y ponerse planos; para rodearla, casi planos: si no, el pulgar queda por encima
  const tilt = (nimble ? 0.12 : 0.5) * Math.atan2(way[2], Math.hypot(way[0], way[1]))
  return { kind: "side", at: v3.add(skin, v3.scale(out, thick)), palm: v3.scale(out, -1), fingers: v3.add(v3.scale(ahead, Math.cos(tilt)), [0, 0, Math.sin(tilt)]), part: rests }
}

// ------------------------------------------------------------------ anim.pose

const BONE = {
  reach: S.any("A dónde llega su punta (con hand: 'point', lo señala si está lejos y lo toca con el dedo si está cerca). Un punto [x, y, z]; el id de un objeto (la mano se pone como para cogerlo, y lo sigue si se mueve); { object, bone, at }; o null, que la suelta y vuelve a su animación.", { optional: true, nullable: true, names: "object" }),
  grip: S.enum([...GRIPS], "Con reach a un objeto: side lo coge de lado (una taza), top pone la palma encima (un libro, una mesa), press lo toca de frente (un botón, una puerta), handle lo coge por el mango (un martillo, una sartén). Sin decirlo, según su forma.", { optional: true }),
  palm: S.any('Con reach: hacia dónde mira la palma: "down", "up", "front", "back", "in" (hacia el cuerpo), "out" o una dirección del mundo [x, y, z].', { optional: true }),
  lift: S.num("Con reach: metros que se levanta de más por el camino, para pasar por encima de algo.", { optional: true }),
  lookAt: S.any("A qué mira su frente: un punto, un objeto, { object, bone, at }, o null para dejar de mirar. En la cabeza ayuda el cuello, y lo que queda detrás no se mira.", { optional: true, nullable: true, names: "object" }),
  aimAt: S.any("A qué apunta el hueso, de su cabeza a su punta: un punto, un objeto, { object, bone, at }, o null para dejar de apuntar.", { optional: true, nullable: true, names: "object" }),
  rotate: S.vec3("Grados que gira alrededor de los ejes X, Y, Z del mundo, encima de lo que haga su animación.", { optional: true }),
  hand: S.any(`${HAND} Al coger algo con reach se cierran solos.`, { optional: true, nullable: true, names: "object" }),
}
const VERBS = ["reach", "lookAt", "aimAt", "rotate", "hand"] as const
type Verb = (typeof VERBS)[number]
type Wish = { readonly bone: string; readonly verb: Verb; readonly v: Record<string, any>; readonly arm: Arm | null }

/** Lo que se pide a cada hueso, comprobado. */
function wishesOf(o: Rig, spec: unknown): Wish[] {
  if (!spec || typeof spec !== "object" || Array.isArray(spec) || !Object.keys(spec).length) throw new KultureError("bad_params", "`bones` es { hueso: { reach | lookAt | aimAt | rotate } }.", { path: "bones", received: spec, example: { bones: { "mano.r": { reach: "taza" }, cabeza: { lookAt: "taza" } } } })
  const body = bodyOf(o.rig)
  return Object.entries(spec).flatMap(([bone, raw]) => {
    boneIndex(o.rig, bone, `bones.${bone}`)
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new KultureError("bad_params", `bones.${bone} dice qué hace ese hueso.`, { path: `bones.${bone}`, received: raw, hint: `Uno o varios de: ${VERBS.join(", ")}.`, example: { [bone]: { reach: "taza" } } })
    const v = validate(raw as Record<string, unknown>, BONE, `bones.${bone}`), verbs = VERBS.filter((k) => v[k] !== undefined && !(k === "hand" && v.hand !== null && v.reach)) // los dedos van con la mano que llega: es un solo movimiento
    if (!verbs.length) throw new KultureError("bad_params", `bones.${bone} no dice qué hace.`, { path: `bones.${bone}`, hint: `Uno o varios de: ${VERBS.join(", ")}.`, example: { [bone]: { reach: "taza" } } })
    for (const k of ["grip", "palm", "lift"]) if (v[k] !== undefined && v.reach === undefined) throw new KultureError("bad_params", `\`${k}\` va con \`reach\`.`, { path: `bones.${bone}.${k}` })
    if (v.hand !== undefined && v.hand !== null) handHere(o.rig, bone, `bones.${bone}.hand`)
    return verbs.map((verb): Wish => {
      const arm = verb === "reach" ? armOf(o.rig, bone, body) : null
      if (verb === "reach" && !arm) throw new KultureError("bad_params", `«${bone}» no cuelga de ningún hueso: no puede llegar a un sitio.`, { path: `bones.${bone}.reach`, hint: "Para mover el personaje entero: anim.walk, anim.path o anim.tween." })
      return { bone, verb, v, arm }
    })
  })
}

/** Una dirección por su nombre, vista desde el personaje, o tal cual. En el mundo. */
function facingOf(state: State, o: Rig, arm: Arm, v: unknown, path: string): Vec3 {
  const W = worldMatrix(state, o), side = arm.side || 1, named: { readonly [name: string]: Vec3 } = { up: UP, down: [0, 0, -1], front: m4.dir(W, [0, -1, 0]), back: m4.dir(W, [0, 1, 0]), in: m4.dir(W, [-side, 0, 0]), out: m4.dir(W, [side, 0, 0]) }
  const d = typeof v === "string" ? named[v] : isPoint(v) ? v : undefined
  if (!d || v3.len(d) < 1e-9) throw new KultureError("bad_params", `\`${path}\` es ${Object.keys(named).join(", ")} o una dirección [x, y, z].`, { path, received: v })
  return v3.norm(d)
}

/** Lo que hace un hueso, y qué se busca con él. `end`: cuándo llega. */
type Deed = { readonly move: Pick<Move, "goal" | "grip" | "lift" | "look" | "aim" | "turn" | "curl">; readonly kind?: string; /** Lo que tiene que quedar en el sitio es la yema del índice. */ readonly tip?: boolean }
/** El movimiento que cumple lo que se pide. `state`: la escena cuando tiene que estar hecho. */
function deedOf(tx: Tx, state: State, o: Rig, { bone, verb, v, arm }: Wish, both: boolean): Deed {
  const path = `bones.${bone}.${verb}`, now = state.objects.get(o.id)! as Rig
  if (verb === "rotate") {
    // Los ejes, vistos desde el esqueleto
    const [x, y, z] = v.rotate as Vec3, W = m4.invert(worldMatrix(state, now)), deg = Math.hypot(x, y, z)
    const axis = [x, y, z].filter((d) => d).length > 1 ? null : v3.norm(m4.dir(W, [x, y, z]))
    if (!deg) throw new KultureError("no_effect", "Cero grados no es ningún giro.", { path })
    if (!axis) throw new KultureError("bad_params", "Un giro por orden: alrededor de un solo eje.", { path, received: v.rotate, hint: "Para dos ejes, dos órdenes con distinto `name`." })
    return { move: { turn: { axis, deg, about: [0, 0, 0] } } }
  }
  const body = bodyOf(now.rig), own = verb === "hand" ? { bone, side: body?.arms.find((a) => a.end === bone)?.side ?? 1 } : arm, fingers = own && handOf(now.rig, own.bone, palmOf(now.rig, own)), shape = (s: Shape): { curl?: Curl } => (fingers ? { curl: shaped(now.rig, restsOf(now.rig), fingers, s) } : {})
  if (verb === "hand") return { move: v.hand === null ? { curl: null } : shape(handWish(v.hand, path).shape) }
  // Si a la vez se dice cómo van los dedos, eso; si no, los abre al soltar
  const loose = v.hand === undefined && fingers ? { curl: null } : {}
  if (v[verb] === null) return { move: verb === "reach" ? { goal: null, ...loose } : verb === "lookAt" ? { look: null } : { aim: null } }
  const q = v[verb], spot = spotOf(tx, state, q, path, null)
  if (isRiding(spot) && spot.on === o.id && (spot.bone === undefined || (arm?.own ?? new Set([bone])).has(spot.bone))) throw new KultureError("bad_params", spot.bone === undefined ? `Di qué hueso de "${o.id}".` : `«${bone}» y «${spot.bone}» son del mismo brazo o de la misma pierna: no puede llegar a sí mismo.`, { path, example: { [bone]: { reach: { object: o.id, bone: "cabeza" } } } })
  if (verb === "lookAt") return { move: { look: spot } }
  if (verb === "aimAt") return { move: { aim: spot } }
  const lift = v.lift ? { lift: v.lift / metreOf(state, now) } : {}, whole = typeof q === "string" || (q && typeof q === "object" && !Array.isArray(q) && q.at === undefined && q.bone === undefined)
  const other = isRiding(spot) ? state.objects.get(spot.on)! : null, hand = bone === arm!.bone && now.rig.bones.find((b) => b.name === bone)!.parent === arm!.low
  if (v.grip && !(whole && other && hand)) throw new KultureError("bad_params", "`grip` es para coger un objeto entero con la mano.", { path: `bones.${bone}.grip`, hint: "Con reach a un punto o a un sitio concreto llega la punta; `palm` dice hacia dónde mira la palma." })
  const into = other ? m4.invert(spaceIn(state, spot)!) : null, dir = (d: Vec3): Vec3 => (into ? v3.norm(m4.dir(into, d)) : d)
  // Con dedos, la punta es la del más largo: el hueso de la mano acaba en los nudillos
  const far = hand && fingers ? wholeHand(now.rig, bone) : 1, shaping = (s: Shape): { curl?: Curl } => (v.hand ? shape(handWish(v.hand, `bones.${bone}.hand`).shape) : v.hand === undefined && hand ? shape(s) : {})
  const palm = v.palm === undefined ? null : facingOf(state, now, arm!, v.palm, `bones.${bone}.palm`)
  // Una parte de un cuerpo se toca en la piel, por el lado que le quede más a mano, con la palma hacia ella
  if (isRiding(spot) && spot.bone && hand && (q.at === undefined || typeof q.at === "string")) {
    const e = evalPose(now.rig.bones, now.rig.pose), W = worldMatrix(state, now), S = m4.point(W, e.head[e.index.get(arm!.top)!]), ahead = m4.dir(W, [0, -1, 0]), middle = spotIn(state, spotOf(tx, state, { object: other!.id, bone: spot.bone }, path, null))!
    const way = q.at === undefined ? (other!.id === o.id ? v3.add(ahead, v3.norm(m4.dir(W, [arm!.side || 1, 0, 0]))) : v3.sub(v3.add(S, v3.scale(UP, 0.1 * tall(now.rig) * metreOf(state, now))), middle)) : v3.sub(spotIn(state, spot)!, middle)
    const out = v3.len(way) > 1e-6 ? v3.norm(way) : ahead, skin = q.at === undefined ? skinAt(state, other!, spot.bone, out) : spotIn(state, spot)!, thick = thickness(state, now, arm!) * metreOf(state, now)
    return { kind: "touch", move: { goal: { ...spot, at: m4.point(into!, v3.add(skin, v3.scale(out, thick))) }, ...lift, grip: { palm: dir(palm ?? v3.scale(out, -1)), at: 0.7 * far }, ...shaping({ bend: [0.1, 0.12, 0.12, 0.14, 0.16] }) } }
  }
  // Con el dedo: lo que está a mano se toca con él; lo que no, se señala, y ahí no hay que llegar
  if (v.hand === "point" && whole && other && hand && !v.grip) {
    const e = evalPose(now.rig.bones, now.rig.pose), W = worldMatrix(state, now), S = m4.point(W, e.head[e.index.get(arm!.top)!]), box = wholeBox(state, other), middle = boxValid(box) ? boxCenter(box) : spotIn(state, spot)!, long = (v3.dist(e.head[e.index.get(arm!.top)!], e.head[e.index.get(arm!.low)!]) + v3.dist(e.head[e.index.get(arm!.low)!], e.head[e.index.get(bone)!])) * metreOf(state, now)
    const skin = touch(state, other, S, v3.norm(v3.sub(middle, S))) ?? middle, off = v3.dist(skin, S) > 1.35 * long
    return { kind: off ? "point" : "touch", ...(off ? {} : { tip: true }), move: { goal: { on: other.id, at: m4.point(into!, off ? middle : skin) }, ...lift, grip: { ...(palm ? { palm: dir(palm) } : {}), at: far }, ...shaping(SHAPES.point) } }
  }
  const g = whole && other && hand ? graspOf(state, now, arm!, other, v.grip, both) : null
  if (!g) return { ...(hand && fingers && !palm && !v.hand ? { tip: true } : {}), move: { goal: spot, ...lift, ...(hand && (palm || far > 1) ? { grip: { ...(palm ? { palm: dir(palm) } : {}), ...(far > 1 ? { at: far } : {}) } } : {}), ...(palm ? shaping(SHAPES.flat) : shaping(SHAPES.point)) } }
  return { kind: g.kind, ...(g.part === 1 && fingers && !v.hand ? { tip: true } : {}), move: { goal: { on: other!.id, at: m4.point(into!, g.at) }, ...lift, grip: { palm: dir(palm ?? g.palm), ...(palm ? {} : { fingers: dir(g.fingers) }), at: g.part * far }, ...(g.part === 1 ? shaping(SHAPES.point) : g.kind === "press" ? shaping(SHAPES.flat) : shaping(SHAPES.relaxed)) } }
}

/** Dónde está ahora mismo lo que tiene que llegar: la punta del hueso, o la parte de la mano que toca. */
function tipOf(state: State, id: string, bone: string, part = 1): Vec3 {
  const o = state.objects.get(id)! as Rig, at = evalPose(o.rig.bones, o.rig.pose), i = at.index.get(bone)!
  return m4.point(worldMatrix(state, o), v3.lerp(at.head[i], at.tail[i], part))
}
/** Cómo tiene el cuerpo un personaje: la altura de su cadera y lo inclinado que lleva el tronco, en grados. */
function stoop(state: State, id: string): { hips: number; lean: number } | null {
  const o = state.objects.get(id)! as Rig, body = bodyOf(o.rig)
  if (!body) return null
  const at = evalPose(o.rig.bones, o.rig.pose), W = worldMatrix(state, o), a = m4.point(W, at.head[at.index.get(body.root)!]), b = m4.point(W, at.tail[at.index.get(body.spine.at(-1) ?? body.root)!]), d = v3.norm(v3.sub(b, a))
  return { hips: a[2], lean: (Math.acos(clamp(d[2], -1, 1)) * 180) / Math.PI }
}

defineOp({
  name: "anim.pose",
  label: "Mover un hueso",
  summary:
    "Encima de lo que haga su animación, uno o varios huesos de un personaje hacen algo desde un segundo: una mano llega a un sitio o a un objeto (`reach`), la cabeza mira (`lookAt`), un hueso apunta (`aimAt`) o gira (`rotate`). Si el brazo no llega, el cuerpo se inclina o se agacha, con los pies quietos. Se queda ahí, siguiéndolo si se mueve, hasta otra orden, hasta `until`, o hasta que se suelte con null.",
  params: {
    target: S.ref("Personaje (su esqueleto)."),
    bones: S.any("{ hueso: { reach | lookAt | aimAt | rotate, … } }. Con reach en una mano va el brazo entero; con lookAt en la cabeza, también el cuello."),
    name: S.str("Nombre de la orden. Si el personaje ya tiene una así, la sustituye.", { optional: true }),
    start: S.num("Segundo en que empieza a moverse.", { default: 0, min: 0 }),
    end: S.num("Segundo en que llega. Sin decirlo, lo que tarda una persona.", { optional: true, min: 0 }),
    duration: S.num("Cuánto tarda en llegar, en vez de `end`.", { optional: true, min: 0 }),
    until: S.num("Segundo en que lo deja y vuelve, poco a poco, a su animación.", { optional: true, min: 0 }),
    ease: S.enum([...PACES], "Cómo va.", { default: "smooth" }),
    repeat: S.int("Cuántas veces lo hace en ese tramo: decir que sí con la cabeza.", { default: 1, min: 1, max: 1000 }),
    back: S.bool("Cada vez, ida y vuelta.", { default: false }),
  },
  examples: [
    { target: "esqueleto", bones: { "mano.r": { reach: "taza" }, cabeza: { lookAt: "taza" } }, start: 1 }, { target: "esqueleto", bones: { "mano.r": { reach: null } }, start: 3 },
    { target: "esqueleto", bones: { "mano.l": { reach: { object: "puerta", at: "right" }, palm: "front" } }, start: 1, until: 2.5 }, { target: "esqueleto", bones: { cabeza: { rotate: [15, 0, 0] } }, back: true, repeat: 2, duration: 0.9 },
  ],
  run(tx, p) {
    const first = rigObject(tx, p.target) as Rig, id = first.id, brought = meeting(first, p.bones, p.start), wishes = [...brought, ...wishesOf(first, p.bones)], all = first.motion?.moves ?? []
    let name: string = p.name ?? (new Set(wishes.map((w) => w.bone)).size - brought.length === 1 ? wishes.at(-1)!.bone : "gesto")
    if (p.name === undefined) for (let n = 2, base = name; all.some((m) => m.name === name || m.part === name); n++) name = `${base}.${n}`
    const kept = withoutPart(first.motion, name), limb = wishes.filter((w) => w.verb === "reach" && w.v.reach !== null), said = p.end !== undefined || p.duration !== undefined
    const targetOf = (w: Wish): string | null => (typeof w.v.reach === "string" ? w.v.reach : typeof w.v.reach?.object === "string" ? w.v.reach.object : null)
    const begins = sceneWith(tx, first, kept, p.start), moves: Move[] = [], done: { wish: Wish; move: Move; kind?: string; tip?: boolean }[] = []
    for (const w of wishes) {
      const both = targetOf(w) !== null && limb.some((x) => x !== w && targetOf(x) === targetOf(w)), at = (end: number): Deed => deedOf(tx, sceneWith(tx, first, brought.length && moves.length ? ({ ...kept, moves: [...(kept?.moves ?? []), ...moves] } as Motion) : kept, end), first, w, both)
      // Una persona tarda según lo lejos que lo tenga
      let time = spanOf(p, w.verb === "reach" ? 0.8 : 0.5), deed = at(time.end)
      if (!said && w.verb === "reach") {
        const goal = deed.move.goal ? spotIn(sceneWith(tx, first, kept, time.end), deed.move.goal) : null, far = goal ? v3.dist(goal, tipOf(begins, id, w.bone)) / (tall(first.rig) * metreOf(begins, first)) : 0.3
        time = spanOf({ start: p.start, duration: clamp(0.35 + 0.65 * Math.sqrt(far), 0.4, 1.4) })
        deed = at(time.end)
      }
      // La que va a buscar a la otra sale un poco después: para entonces ya viene de camino
      if (brought.length && !brought.includes(w) && w.verb === "reach") time = { ...time, start: time.start + Math.min(0.4, 0.4 * (time.end - time.start)), end: said ? time.end : time.end + 0.25 }
      const own = wishes.length === 1 ? name : `${name}.${w.bone}${wishes.filter((x) => x.bone === w.bone).length > 1 ? `.${w.verb}` : ""}`, part = own === name ? {} : { part: name }
      const move: Move = { name: own, ...part, bone: w.bone, ...time, ease: p.ease, ...(p.repeat > 1 ? { repeat: p.repeat } : {}), ...(p.back ? { back: true } : {}), ...deed.move }
      moves.push(move)
      done.push({ wish: w, move, kind: deed.kind, tip: deed.tip })
      if (p.until === undefined) continue
      if (p.until < time.end - 1e-6) throw new KultureError("bad_params", `Lo dejaría en el segundo ${r3(p.until)}, antes de llegar (${r3(time.end)}).`, { path: "until" })
      const leave = { start: p.until as number, end: p.until + (time.end - time.start) }, { goal, look, aim, turn } = move
      moves.push({ name: `${own}.dejar`, part: name, bone: w.bone, ...leave, ease: "smooth", ...(move.curl ? { curl: null } : {}), ...(goal !== undefined ? { goal: null } : look !== undefined ? { look: null } : aim !== undefined ? { aim: null } : !turn ? {} : { turn: { ...turn!, deg: -turn!.deg * (p.back ? 0 : p.repeat) } }) })
    }
    const put = (): void => void tx.update(id, { motion: { ...kept, moves: [...(kept?.moves ?? []), ...moves] } as Motion })
    put()
    // Con solo la palma dicha, hacia dónde van los dedos se decide una vez, al llegar: si siguieran al brazo, con él de frente a la palma darían la vuelta
    const flat = moves.map((m) => !!m.goal && !!m.grip?.palm && !m.grip.fingers)
    if (flat.some(Boolean)) {
      const asked = [...moves]
      for (const [n, m] of asked.entries()) if (flat[n]) moves[n] = { ...m, grip: { at: m.grip!.at } }
      put()
      for (const [n, m] of asked.entries()) if (flat[n]) {
        // En el espacio del esqueleto: cómo iría la mano suelta y hacia dónde mira la palma
        const then = stateAtTime(tx.state, m.end), F = spaceIn(then, m.goal!), W = worldMatrix(then, then.objects.get(id)!), back = m4.invert(W), d = v3.sub(tipOf(then, id, m.bone!), tipOf(then, id, m.bone!, 0))
        moves[n] = !F || v3.len(d) < 1e-6 ? m : { ...m, grip: { ...m.grip, fingers: v3.norm(m4.dir(m4.invert(F), m4.dir(W, fingersBy(v3.norm(m4.dir(back, m4.dir(F, m.grip!.palm!))), v3.norm(m4.dir(back, d)), v3.norm(m4.dir(back, UP)))))) } }
      }
      for (const d of done) d.move = moves.find((m) => m.name === d.move.name)!
      put()
    }
    const touching = new Map<string, number>()
    for (const { wish, move, kind } of done) {
      // Con `hand: { on }`, sobre lo que se diga; si no, sobre lo que coge
      const path = `bones.${wish.bone}.hand`, asked = move.curl && wish.v.hand ? handWish(wish.v.hand, path) : null, on = asked?.on ? holdOf(tx, id, asked.on, `${path}.on`) : null
      if (!on && ((kind !== "side" && kind !== "top" && kind !== "handle") || !isRiding(move.goal) || !move.curl || wish.v.hand !== undefined)) continue
      const then = stateAtTime(tx.state, move.end), shut = on ? fingersFor(then, id, wish.bone, asked!, on, path) : closing(then, id, wish.arm!, [(move.goal as { on: string }).on]), k = moves.findIndex((m) => m.name === move.name)
      if (!shut) continue
      moves[k] = { ...moves[k], curl: shut.curl }
      touching.set(wish.bone, shut.touching!)
      if (on && !shut.touching) tx.warnings.push(missed(wish.bone, on))
    }
    if (touching.size) put()
    for (const d of done) if (d.tip && d.move.goal && fingertip(tx, id, d.wish.bone, moves, d, put)) touching.delete(d.wish.bone)
    tx.focus(id)
    return { id, name, start: r3(p.start), bones: Object.fromEntries(Object.entries(Object.groupBy(done, (d) => d.wish.bone)).map(([bone, list]) => [bone, Object.assign({}, ...list!.map((d) => told(tx, id, kept, d)), touching.has(bone) ? { fingers: touching.get(bone) } : {})])), ...(p.until !== undefined ? { until: r3(p.until) } : {}), sceneLength: r3(timeLength(tx.state)) }
  },
})

/** Quien se coge una mano con la otra no va a buscarla a la cadera: la trae delante. Lo que hace la otra, si nadie ha dicho nada de ella. */
function meeting(o: Rig, bones: Record<string, any>, t: number): Wish[] {
  const body = bodyOf(o.rig), hands = new Set((body?.arms ?? []).map((a) => a.end)), front = body?.spine[0] ?? body?.root
  return Object.entries(bones).flatMap(([bone, v]): Wish[] => {
    const other = v?.reach?.object === o.id ? (v.reach.bone as string | undefined) : undefined
    if (!other || other === bone || !hands.has(bone) || !hands.has(other) || bones[other] || !front) return []
    // Si ya está en algún sitio, se queda en él
    if ((o.motion?.moves ?? []).filter((m) => m.bone === other && m.goal !== undefined && m.start <= t + 1e-6).toSorted((a, b) => a.start - b.start).at(-1)?.goal) return []
    return wishesOf(o, { [other]: { reach: { object: o.id, bone: front, at: "front" } } })
  })
}

/** Dónde queda la yema del índice de una mano (o la del dedo que haga de índice), en el mundo. */
function indexTip(state: State, id: string, bone: string): Vec3 | null {
  const o = state.objects.get(id)! as Rig, hand = handOf(o.rig, bone, palmOf(o.rig, { bone, side: bodyOf(o.rig)?.arms.find((a) => a.end === bone)?.side ?? 1 })), last = hand?.fingers.find((f) => !f.thumb)?.bones.at(-1)
  return last === undefined ? null : tipOf(state, id, last)
}
/** Corre el sitio de una mano que toca con el dedo hasta que es la yema la que queda en él. Lo que no alcanza se queda como está. */
function fingertip(tx: Tx, id: string, bone: string, moves: Move[], done: { move: Move }, put: () => void): boolean {
  const { move } = done, k = moves.findIndex((m) => m.name === move.name), want = spotIn(stateAtTime(tx.state, move.end), move.goal!)
  if (!want) return false
  for (let n = 0; n < 3; n++) {
    const then = stateAtTime(tx.state, move.end), tip = indexTip(then, id, bone), goal = moves[k].goal!, now = spotIn(then, goal)!, off = tip && v3.sub(want, tip), o = then.objects.get(id)! as Rig
    if (!off || v3.len(off) > 0.5 * handLong(o.rig, bone) * metreOf(then, o)) return false
    if (v3.len(off) < 2e-4) break
    const to = v3.add(now, off)
    moves[k] = { ...moves[k], goal: isRiding(goal) ? { ...goal, at: m4.point(m4.invert(spaceIn(then, goal)!), to) } : to }
    put()
  }
  done.move = moves[k]
  return true
}

/** Lo que ha hecho un hueso, en números, y el aviso si no llega. */
function told(tx: Tx, id: string, kept: Motion | undefined, { wish: { bone, verb, arm }, move, kind, tip: touches }: { wish: Wish; move: Move; kind?: string; tip?: boolean }): Record<string, unknown> {
  const end = { end: r3(move.end) }
  if (verb !== "reach" || !move.goal || move.back) return end
  const then = stateAtTime(tx.state, move.end), goal = spotIn(then, move.goal), tip = tipOf(then, id, bone, move.grip?.at ?? 1), gap = goal ? v3.dist(goal, tip) : 0, was = arm!.leans ? stoop(sceneWith(tx, tx.obj(id), kept, move.end), id) : null, is = was && stoop(then, id)
  const what = isRiding(move.goal) ? `"${move.goal.on}"${move.goal.bone ? ` (${move.goal.bone})` : ""}` : JSON.stringify(rv(move.goal as Vec3))
  if (kind === "point") return { ...end, points: isRiding(move.goal) ? move.goal.on : rv(move.goal as Vec3) }
  if (gap > 0.01) tx.warnings.push(`«${bone}» no llega a ${what} (segundo ${r3(move.end)}): se queda a ${r3(gap)} m${arm!.leans ? ", aunque se incline" : ""}.${isRiding(move.goal) ? ` ${move.goal.on === id ? "A sí mismo no se acerca nadie: elige un sitio que tenga más a mano, o lleva las dos manos a un punto delante del cuerpo." : `Que se acerque antes: anim.walk { target: "${id}", to: "${move.goal.on}" }.`}` : ""}`)
  return { ...end, ...(kind ? { grip: kind } : {}), reaches: rv((touches && indexTip(then, id, bone)) || tip), ...(gap > 0.002 ? { gap: r3(gap) } : {}), ...(is && was && is.lean - was.lean > 3 ? { leans: Math.round(is.lean - was.lean) } : {}), ...(is && was && was.hips - is.hips > 0.02 ? { crouches: r3(was.hips - is.hips) } : {}) }
}

export type { Grasp, Wish }
export { deedOf, graspOf, metreOf, stoop, tipOf }
