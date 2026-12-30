// Quien está subido a una caja, y le mandan a otro sitio, antes se baja: de un salto corto, hacia donde va o por el lado que esté libre. De una tarima o
// de un piso se baja por donde se pueda, y si no hay por dónde lo dice quien busca el camino.

import { type Vec3, boxCenter, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, runOp } from "../core/ops.ts"
import { type Obj, type State, descendants, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import type { Motion } from "../core/motion.ts"
import { type RigDef, tall } from "../rig/rig.ts"
import { floorOf, frameAt, groundAt, inTheWay } from "./elbowroom.ts"
import { footing } from "./motion.ts"
import { lazily } from "../core/lazy.ts"

const route = lazily(import.meta.url)<typeof import("../rig/route.ts")>("../rig/route.ts")

type Perch = { readonly on: string; readonly here: Vec3; readonly size: number; /** Lo que hay hasta el suelo de al lado. */ readonly drop: number; readonly skip: (o: Obj) => boolean }
/** A qué está subido alguien en un instante, si es algo de donde no se baja andando: una caja, un taburete. `load`: lo que lleva encima. */
export function perchOf(state: State, id: string, load: (s: State) => ReadonlySet<string>): Perch | null {
  const o = state.objects.get(id)! as Obj & { rig: RigDef }, here = footing(state, o), size = tall(o.rig) * v3.len(m4.dir(worldMatrix(state, o), [0, 0, 1])), walker = route().walkerOf(size)
  // Lo corriente: está en el suelo
  if (Math.abs(here[2] - (state.scene.floorHeight ?? 0)) < walker.step) return null
  const own = new Set([...descendants(state, id).map((x) => x.id), ...load(state)]), skip = (x: Obj): boolean => x.skin?.rig === id || own.has(x.id)
  const on = floorOf(state, here, 0.03 * size, skip)
  if (!on) return null
  const box = worldBox(state, state.objects.get(on)!), wide = [0, 1].map((k) => box.max[k] - box.min[k])
  if (Math.max(...wide) > 4 * walker.wide) return null
  // El suelo de al lado: el más alto de los cuatro. Si está a un paso (el peldaño de al lado), se baja andando
  const beside = [[box.min[0] - 0.06 * size, here[1]], [box.max[0] + 0.06 * size, here[1]], [here[0], box.min[1] - 0.06 * size], [here[0], box.max[1] + 0.06 * size]].map(([x, y]) => groundAt(state, [x, y, here[2]], here[2] + walker.step, skip)), drop = here[2] - Math.max(...beside)
  return drop > walker.step ? { on, here, size, drop, skip } : null
}
/**
 * Si está subido a algo y va a otra parte, se baja de un salto. Devuelve de qué se ha bajado, o null si no hacía falta. `state`: la escena en ese segundo;
 * `kept`: lo que hace hasta entonces; `whither`: a dónde va; `load`: lo que lleva encima.
 */
export function getsDown(tx: Tx, id: string, name: string, t: number, state: State, kept: Motion | undefined, whither: (s: State) => Vec3 | null, load: (s: State) => ReadonlySet<string>): { on: string; z: number } | null {
  const perch = perchOf(state, id, load), to = perch && whither(state)
  if (!perch || !to) return null
  const { on, here, size, drop, skip } = perch, box = worldBox(state, state.objects.get(on)!), d: Vec3 = [to[0] - here[0], to[1] - here[1], 0]
  if ([0, 1].every((k) => to[k] > box.min[k] && to[k] < box.max[k]) && Math.abs(to[2] - here[2]) < 0.13 * size) return null
  if (drop > 0.66 * size) throw new KultureError("blocked", `"${id}" está subido a "${on}", a ${r3(drop)} m del suelo: de ahí no se baja andando.`, { path: "to", hint: `Que salte antes: anim.act { do: "jump", distance: … }. O ponle una escalera.` })
  // Hacia donde va; si ahí no cabe, lo menos que haya que apartarse
  const way = v3.len(d) > 1e-6 ? v3.norm(d) : v3.norm(v3.sub(boxCenter(box), here)), angle = Math.atan2(way[1], way[0]), spots = [0, 30, -30, 60, -60, 90, -90, 135, -135, 180].map((deg): Vec3 => {
    const a = angle + (deg * Math.PI) / 180, u: Vec3 = [Math.cos(a), Math.sin(a), 0], out = Math.min(...[0, 1].map((k) => (Math.abs(u[k]) > 1e-6 ? ((u[k] > 0 ? box.max[k] : box.min[k]) - here[k]) / u[k] : Infinity))), [x, y] = v3.add(here, v3.scale(u, out + 0.2 * size))
    return [x, y, groundAt(state, [x, y, here[2]], here[2] + 0.06 * size, skip)]
  }), spot = spots.find((p) => here[2] - p[2] < drop + 0.1 * size && !inTheWay(state, frameAt(p, v3.norm([p[0] - here[0], p[1] - here[1], 0])), [{ min: [-0.13 * size, -0.16 * size, 0.06 * size], max: [0.13 * size, 0.1 * size, 0.97 * size] }], skip))
  if (!spot) throw new KultureError("blocked", `"${id}" está subido a "${on}" y alrededor no hay sitio para bajarse.`, { path: "to", hint: "Aparta lo que tenga al lado." })
  tx.update(id, { motion: kept })
  runOp(tx, tx.state, { op: "anim.act", target: id, do: "jump", to: rv(spot), height: r3(0.03 * size), name, start: t }, `anim.act de «${name}»`, new Set([id]))
  return { on, z: here[2] }
}
