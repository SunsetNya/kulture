// Quien actúa sin moverse del sitio también pisa lo que tiene debajo: bailando en una cuesta, o con un pie en un bordillo, cada pie va a su altura y
// con su inclinación. Es lo mismo que al andar (src/ops/climb.ts), con un camino de nada: el relieve de alrededor se guarda en un movimiento que no
// llega a mover a nadie, y desde ahí lo usa todo lo que haga hasta que se vaya a otra parte.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import type { Tx } from "../core/ops.ts"
import { type Obj, type State, descendants, worldMatrix } from "../core/doc.ts"
import { type Move, walkOf } from "../core/motion.ts"
import { stateAtTime } from "../core/time.ts"
import { bakeCurve, checkCurve } from "../mesh/curve.ts"
import { type RigDef, tall } from "../rig/rig.ts"
import { lastWay } from "../rig/onto.ts"
import { feetOf, legLong } from "../rig/plant.ts"
import { loadOf } from "./acting.ts"
import { terrainOf } from "./climb.ts"
import { footing, inside, parentOf } from "./motion.ts"
import { rigObject } from "./rig.ts"

type Rig = Obj & { rig: RigDef }
/** Un camino de nada donde está en un segundo, mirando a donde mira: en el espacio de lo que lo lleva (`path`) y en el mundo (`at`, `ahead`). null si está tumbado. */
function still(tx: Tx, id: string, t: number): { state: State; now: Rig; size: number; P: Mat4 | null; at: Vec3; long: number; path: Move["path"]; of: Vec3 | null } | null {
  const state = stateAtTime(tx.state, t), now = state.objects.get(id)! as Rig, W = worldMatrix(state, now), P = parentOf(state, now), at = footing(state, now), size = tall(now.rig) * v3.len(m4.dir(W, [0, 0, 1])), d = m4.dir(W, [0, -1, 0]), long = 1e-4 * size
  if (Math.hypot(d[0], d[1]) < 1e-6) return null
  const line = checkCurve({ points: [at, v3.add(at, v3.scale(v3.norm([d[0], d[1], 0]), long))], closed: false }, "path"), of = inside(state, now, at)
  return { state, now, size, P, at, long, path: P ? bakeCurve(line, m4.invert(P)) : line, of: v3.len(of) > 1e-9 ? of : null }
}
/**
 * Le pone debajo el suelo que haya donde está en el segundo `t`, si no es llano. `moved`: acaba de llegar ahí de un salto, y el que llevaba ya no vale.
 * `part`: de qué orden es. Devuelve si pisa algo que no es llano.
 */
export function stands(tx: Tx, id: string, part: string, t: number, moved = false): boolean {
  const o = rigObject(tx, id) as Rig, way = lastWay(o, t), feet = feetOf(o.rig)
  if (way && !moved) return !!way.relief
  const here = feet.length === 2 ? still(tx, id, t) : null
  if (!here) return false
  const { state, size, P, at, long, path, of } = here, metre = size / tall(o.rig), grow = P ? Math.cbrt(Math.abs(m4.det3(P))) : 1, heads = feet.map((f) => o.rig.bones.find((b) => b.name === f)!.head[0])
  // Quieto desde el principio, o desde que lo dejó ahí lo último que lo movió: que el suelo no le cambie bajo los pies al empezar a actuar
  const start = moved ? t : Math.max(0, ...(o.motion?.moves ?? []).filter((m) => m.bone === undefined && !m.held && m.end <= t + 1e-6).map((m) => m.end)), own = new Set([id, ...descendants(state, id).map((x) => x.id), ...loadOf(state, id, t)]), walk = walkOf({ name: part, start, end: start, ease: "linear", path })
  const land = terrainOf(state, (x) => own.has(x.id), walk, P, [0, at[2], long, at[2]], at[2], { size, leg: legLong(o.rig) * metre, step: 0.13 * size, side: Math.max(0.03 * size, (0.8 * metre * (Math.max(...heads) - Math.min(...heads))) / 2), grow, runs: false })
  if (!land && !way?.relief) return false
  const move: Move = { name: `${part}.suelo${moved ? `.${Math.round(1000 * t)}` : ""}`, part, start, end: start + 0.02, ease: "linear", path, ...(of ? { of } : {}), ...(land ? { relief: land.relief } : {}) }
  tx.update(id, { motion: { ...o.motion, moves: [...(o.motion?.moves ?? []), move] } })
  return !!land
}
/** Desde que despega hasta que cae, el suelo que tenía debajo no cuenta: si no, se le sumaría a lo que sube en el salto. `jump`: el movimiento que lo lleva por el aire. */
export function takesOff(tx: Tx, id: string, part: string, jump: Move): void {
  const o = rigObject(tx, id) as Rig, moves = o.motion?.moves ?? [], k = moves.indexOf(jump), here = lastWay(o, jump.start)?.relief && k >= 0 ? still(tx, id, jump.start - 1e-6) : null
  if (!here) return
  const move: Move = { name: `${part}.aire.${Math.round(1000 * jump.start)}`, part, start: jump.start, end: jump.start, ease: "linear", path: here.path, ...(here.of ? { of: here.of } : {}) }
  tx.update(id, { motion: { ...o.motion, moves: [...moves.slice(0, k), move, ...moves.slice(k)] } })
}
