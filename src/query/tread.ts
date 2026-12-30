// Lo que hace un personaje con el suelo: si resbala lo que pisa, y si va por el aire sin caer ni apoyarse en nada. El suelo es lo que
// tenga debajo de verdad (un peldaño, una cuesta, el piso de arriba), no la altura a la que está de pie.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { type Obj, type State, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { isMoving, playsOf } from "../core/motion.ts"
import { stateAtTime } from "../core/time.ts"
import { type RigDef, evalPose } from "../rig/rig.ts"
import { skinnedBy } from "../rig/bind.ts"
import { carried, solesOf } from "../rig/play.ts"
import { feetOf, footingOf } from "../rig/plant.ts"
import { type Probe, probeOf } from "./probe.ts"
import { lazily } from "../core/lazy.ts"

const contact = lazily(import.meta.url)<typeof import("./contact.ts")>("./contact.ts")

type Problem = { what: string; objects: string[]; t?: number; from?: number; to?: number; why: string; do?: Record<string, unknown>[] }
type Rig = Obj & { rig: RigDef }
/** Un instante: el punto más bajo de cada pie y lo que tiene debajo. */
type Step = { readonly t: number; readonly over: number; readonly root: Vec3 }
const GRAVITY = 9.81, DOWN: Vec3 = [0, 0, -1]

/** La altura de lo que hay debajo de un sitio: lo quieto de la escena o, si no hay nada, su suelo. Donde una malla baja de esa altura (una ladera, un foso) y nadie ha dicho que ahí haya suelo, el suelo es ella. */
export function groundOf(state: State, id: string, size: number): (p: Vec3) => number {
  const told = state.scene.floorHeight, level = told ?? 0, still = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && !o.skin && isShown(state, o) && !drifts(state, o)).map((o) => ({ o, box: worldBox(state, o), probe: null as Probe | null }))
  return (p) => {
    let best = -Infinity
    for (const x of still) {
      const { min, max } = x.box
      if (p[0] < min[0] || p[0] > max[0] || p[1] < min[1] || p[1] > max[1] || min[2] > p[2] + 0.1 * size || max[2] <= best) continue
      const hit = (x.probe ??= probeOf(shownTriangles(x.o), worldMatrix(state, x.o)).many()).cast([p[0], p[1], p[2] + 0.1 * size], DOWN)
      if (hit && hit.point[2] > best) best = hit.point[2]
    }
    return (told !== null || best === -Infinity) && p[2] >= level - 0.1 * size ? Math.max(best, level) : best
  }
}
/** ¿Se mueve, él o lo que lo lleva? */
const drifts = (state: State, o: Obj): boolean => { for (let x: Obj | undefined = o; x; x = x.parent ? state.objects.get(x.parent) : undefined) if (isMoving(x)) return true; return false }

/** Lo que va mal en cómo pisa un personaje entre dos instantes. */
export function treadProblems(state: State, o: Rig, from: number, to: number, size: number): Problem[] {
  const { rig } = o, feet = feetOf(rig)
  if (!feet.length) return []
  const out: Problem[] = [], plays = playsOf(o).some((p) => rig.clips[p.clip]?.keys.length), n = Math.min(1200, Math.ceil((to - from) * 30)), index = feet.map((f) => rig.bones.findIndex((b) => b.name === f))
  // Si lo lleva algo que se mueve, el suelo es eso: a la altura a la que está de pie
  const under = [...new Set([o.parent, ...(o.motion?.moves ?? []).map((m) => m.held?.on)])].find((id) => id && stateAtTime(state, from).objects.get(id) !== stateAtTime(state, to).objects.get(id)), ground = under ? null : groundOf(state, o.id, size)
  const last = feet.map(() => null as { p: Vec3[]; h: number[] } | null), gone = feet.map(() => 0), worst = { slip: 0, t: 0, foot: "" }, steps: Step[] = []
  // Lo que en reposo se hunde la suela en lo que pisa: de ahí se cuenta
  let sunk: number | null = null
  let deep = 0, deepAt = 0, deepFoot = "", low = 0
  for (let k = 0; k <= n; k++) {
    const t = from + ((to - from) * k) / n, s = stateAtTime(state, t), who = s.objects.get(o.id)! as Rig, W = worldMatrix(s, who), base = under ? m4.invert(worldMatrix(s, s.objects.get(under)!)) : null, at = evalPose(who.rig.bones, who.rig.pose), level = base ? m4.point(W, footingOf(s, who))[2] : 0
    let over = Infinity, sinks = false
    feet.forEach((foot, f) => {
      const p = solesOf(who.rig, index[f]).map((q) => m4.point(W, carried(at, index[f], q))), low = p.reduce((a, b) => (b[2] < a[2] ? b : a)), floor = level
      // Cada punto, sobre lo que tiene debajo: el más bajo puede asomar por el canto de un peldaño
      const h = p.map((q) => (ground ? (q[2] - low[2] < 0.05 * size ? q[2] - ground(q) : Infinity) : q[2] - floor)), least = Math.min(...h), was = last[f], spots = base ? p.map((x) => m4.point(base, x)) : p
      if (sunk === null || least < sunk) sunk = Math.max(-0.01 * size, Math.min(0, least))
      over = Math.min(over, least)
      // Hundido va el pie, no la puntera que asoma un poco por el canto del peldaño siguiente
      const down = -h.toSorted((a, b) => a - b)[h.length >> 1]
      if (down > 0.025 * size) sinks = true
      if (down > deep) (deep = down), (deepAt = t), (deepFoot = foot)
      const touch = sunk + 0.0012 * size
      last[f] = least < touch ? { p: spots, h } : null
      if (!last[f] || !was) return void (gone[f] = 0)
      // El punto que menos se ha movido de los que tocaban y siguen tocando: rodar sobre la suela no es resbalar
      const slid = Math.min(...spots.map((x, i) => (h[i] < touch && was.h[i] < touch ? Math.hypot(x[0] - was.p[i][0], x[1] - was.p[i][1]) : Infinity)))
      gone[f] += slid < Infinity ? slid : 0
      if (gone[f] > worst.slip) (worst.slip = gone[f]), (worst.t = t), (worst.foot = foot)
    })
    steps.push({ t, over, root: m4.point(W, at.head[0]) })
    if (sinks) low++
  }
  // Metido en el suelo: es lo que hay que arreglar, y lo que parezca que resbala viene de ahí
  if (ground && plays && deep > 0.025 * size) out.push({ what: "se hunde en el suelo", objects: [o.id], t: r3(deepAt), why: `«${deepFoot}» se mete ${r3(deep)} m en lo que pisa. Para que ande por encima: anim.walk. Si es de una animación hecha para llano, anim.plant { on: … }; si el personaje está mal colocado, object.place.` })
  if (plays && low < 0.3 * n && worst.slip >= 0.03 * size) {
    const start = stateAtTime(state, from), end = stateAtTime(state, to), origin = (s: State): Vec3 => m4.point(worldMatrix(s, s.objects.get(o.id)!), [0, 0, 0])
    if (!under && !(o.motion?.moves ?? []).some((m) => m.bone === undefined) && v3.dist(origin(start), origin(end)) < 0.05 * size) out.push({ what: "anda sin avanzar", objects: [o.id], t: r3(worst.t), why: `Mueve los pies en el sitio. Para que vaya andando de verdad a alguna parte: anim.walk { target: "${o.id}", to: … }.` })
    else out.push({ what: "los pies patinan", objects: [o.id], t: r3(worst.t), why: `«${worst.foot}» resbala ${r3(worst.slip)} m mientras pisa: el cuerpo no va a la velocidad de sus pasos. Para ir de un sitio a otro, anim.walk en vez de anim.path; si anda en el sitio, anim.plant { clip } dice a cuánto va.` })
  }
  if (ground) out.push(...aloft(state, o, steps, size, 0.04, 0.3))
  // Andar un palmo por encima del suelo se ve aunque sea poco: ahí no hay salto que valga, porque dura
  if (ground && plays && !out.some((x) => x.what === "va por el aire")) out.push(...aloft(state, o, steps, size, 0.02, 1))
  return out
}

/** Los ratos que pasa en el aire sin que lo sostenga nada y sin caer como cae todo. `high`: desde qué altura, en alturas suyas; `least`: cuánto tiene que durar. */
function aloft(state: State, o: Rig, steps: readonly Step[], size: number, high0: number, least: number): Problem[] {
  const out: Problem[] = []
  for (let a = 0; a < steps.length; a++) {
    if (steps[a].over < high0 * size) continue
    let b = a
    while (b + 1 < steps.length && steps[b + 1].over >= high0 * size) b++
    const A = steps[a], B = steps[b], M = steps[(a + b) >> 1], long = B.t - A.t, high = steps.slice(a, b + 1).reduce((m, s) => (s.over > m.over ? s : m))
    // En un salto lo que cuenta es la caída: del medio a los dos lados, lo que cae todo en ese tiempo
    const falls = long > 0 ? (4 * (A.root[2] - 2 * M.root[2] + B.root[2])) / (long * long) : 0
    if (long > least && Math.abs(falls + GRAVITY) > 0.5 * GRAVITY && ![0.15, 0.5, 0.85].every((u) => held(state, o, A.t + long * u, size))) {
      const does = Math.abs(falls) < 2 ? "se queda a la misma altura o va derecho" : `cae a ${r3(-falls)} m/s², y todo cae a ${GRAVITY}`
      out.push({ what: "va por el aire", objects: [o.id], t: r3(high.t), from: r3(A.t), to: r3(B.t), why: `Pasa ${r3(long)} s sin tocar nada, a ${r3(high.over)} m de lo que tiene debajo, y ${does}. Si tiene que ir andando: anim.walk; si salta: anim.act { do: "jump" }.` })
    }
    a = b
  }
  return out
}
/** ¿Lo sostiene algo en ese instante? Está sentado, tumbado, colgado o subido a una cosa: su cuerpo toca algo que no va con él. */
function held(state: State, o: Rig, t: number, size: number): boolean {
  const s = stateAtTime(state, t), body = skinnedBy(s, o.id).map((m) => s.objects.get(m.id)!).filter((m) => isShown(s, m)), reach = 0.02 * size
  for (const m of body) {
    const A = worldBox(s, m)
    for (const x of s.objects.values()) {
      if (x.kind !== "mesh" || !x.mesh || x.skin?.rig === o.id || !isShown(s, x)) continue
      const B = worldBox(s, x)
      if ([0, 1, 2].every((k) => A.min[k] < B.max[k] + reach && B.min[k] < A.max[k] + reach) && contact().surfaceDistance(s, m, x, reach)) return true
    }
  }
  return false
}
