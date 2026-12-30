// Colgar unos objetos de otros sin que se muevan del sitio, giren ni cambien de tamaño.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { rebaseSkin } from "../rig/bind.ts"
import { bakeCurve } from "../mesh/curve.ts"
import { type Obj, bakedInto, children, descendants, texFrameAfterBake, worldMatrix } from "./doc.ts"
import { KultureError } from "./errors.ts"
import { rebased, rehung, remapMotion, respotted } from "./motion.ts"
import type { Tx } from "./ops.ts"

/** Posición, giro y escala de una matriz, sin el ruido del último decimal. null si además está torcida y ningún giro con escala la explica. */
function posed(m: Mat4, now: Obj): Pick<Obj, "t" | "r" | "s"> | null {
  const same = (a: Mat4) => {
    const size = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.abs(m[i])))
    return a.every((v, i) => i > 11 || Math.abs(v - m[i]) <= 1e-9 * size)
  }
  const t: Vec3 = [m[12], m[13], m[14]]
  // Si solo cambia de sitio, sus números de giro y escala siguen siendo los que se escribieron
  if (same(m4.compose([0, 0, 0], now.r, now.s))) return { t, r: now.r, s: now.s }
  const d = m4.decompose(m), clean = (v: number) => (Math.abs(v - Math.round(v * 1e6) / 1e6) < 1e-9 ? Math.round(v * 1e6) / 1e6 + 0 : v)
  return same(m4.compose([0, 0, 0], d.r, d.s)) ? { t, r: d.r.map(clean) as Vec3, s: d.s.map(clean) as Vec3 } : null
}

/**
 * Cuelga un objeto de otro (o de nadie) de forma que en el mundo quede donde dice `world`, con todo lo que cuelga de él. Solo
 * cambian sus números. Si el padre está estirado más en un eje que en otro y lo deforma, la deformación va a la malla.
 * `from`: cómo estaba en el mundo aquello de lo que colgaba, si ya ha cambiado: lo que se mueve lo hace en ese espacio.
 */
export function hang(tx: Tx, id: string, parent: string | null, world: Mat4, from?: Mat4): void {
  const o = tx.obj(id), frame = parent ? worldMatrix(tx.state, tx.obj(parent)) : m4.identity(), local = m4.mul(m4.invert(frame), world), d = posed(local, o)
  // Él y los que cuelgan de él, como están ahora: dónde cae cada uno solo se mira si al final hace falta
  const kids = children(tx.state, id), past = new Map(kids.map((c) => [c.id, c]))
  for (let up: Obj | undefined = o; up && !past.has(up.id); up = up.parent ? tx.objects.get(up.parent) : undefined) past.set(up.id, up)
  // Lo que se mueve lo hace en el espacio de su padre: del de antes al de ahora
  const left = o.motion && m4.mul(m4.invert(frame), from ?? (o.parent ? worldMatrix(tx.state, tx.obj(o.parent)) : m4.identity())), motion = left && d && rehung(o.motion!, left)
  if (d) tx.update(id, { parent, ...d, ...(motion && motion !== o.motion ? { motion } : {}) })
  else if (o.mesh) {
    // Su sitio sigue siendo suyo (la bisagra de una puerta): a la malla solo va la deformación
    const t: Vec3 = [local[12], local[13], local[14]], bent = m4.mul(m4.translation([-t[0], -t[1], -t[2]]), local)
    tx.update(id, { parent, ...into(o, worldMatrix(tx.state, o), bent, m4.mul(frame, m4.translation(t))), t, ...(left ? { motion: moveWith(tx, o, left, bent) } : {}) })
    spotsWith(tx, id, bent)
  }
  else if (o.curve) {
    const t: Vec3 = [local[12], local[13], local[14]]
    tx.update(id, { parent, curve: bakeCurve(o.curve, m4.mul(m4.translation([-t[0], -t[1], -t[2]]), local)), t, r: [0, 0, 0], s: [1, 1, 1] })
  }
  else tx.update(id, { parent, ...m4.decompose(local), s: [1, 1, 1] })
  const now = worldMatrix(tx.state, tx.obj(id))
  if (kids.length && now.some((v, i) => Math.abs(v - world[i]) > 1e-9 * (1 + Math.abs(world[i])))) {
    const then = { ...tx.state, objects: past }, spots = kids.map((c) => worldMatrix(then, c)), was = worldMatrix(then, o)
    kids.forEach((c, i) => hang(tx, c.id, id, spots[i], was))
  }
}

/** Un objeto con la matriz `baked` metida en su malla, y él sin mover, girar ni escalar. */
export const into = (o: Obj, oldWorld: Mat4, baked: Mat4, newWorld: Mat4): Partial<Obj> => ({
  ...bakedInto(o, baked), t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], texFrame: texFrameAfterBake(o.texFrame, oldWorld, baked, newWorld), ...(o.skin ? { skin: rebaseSkin(o.skin, baked) } : {}),
})

/** El movimiento de un objeto al que se le mete en la malla la matriz `baked`; `left` va del espacio de su padre de antes al de ahora, y `world` es el espejo, si lo hay. Avisa de lo que se pierda. */
export function moveWith(tx: Tx, o: Obj, left: Mat4, baked: Mat4, world?: Mat4): Obj["motion"] {
  const { motion, lost } = rebased(o.motion!, left, baked, world)
  if (lost.length) tx.warnings.push(`"${o.id}": ${lost.map((n) => `«${n}»`).join(", ")} estiraba más en un eje que en otro y ya no se puede hacer igual: se ha quitado. Vuelve a ponerlo con anim.tween.`)
  return motion
}

/** La malla de `id` lleva ahora dentro la matriz `baked` (y va en la de `to`, si se ha fundido con otro): quien miraba a un punto suyo lo sigue mirando. */
export function spotsWith(tx: Tx, id: string, baked: Mat4, to = id): void {
  for (const o of [...tx.objects.values()]) {
    const motion = o.motion && remapMotion(respotted(o.motion, id, baked, to), (x) => (x === id ? to : x))
    if (motion !== o.motion) tx.update(o.id, { motion })
  }
}

/** Cambia de quién cuelga un objeto, sin que se mueva del sitio, gire ni cambie de tamaño. */
export function reparent(tx: Tx, id: string, parentId: string | null): void {
  const o = tx.obj(id), parent = parentId ? tx.obj(parentId).id : null
  if (parent && (parent === o.id || descendants(tx.state, o.id).some((d) => d.id === parent)))
    throw new KultureError("bad_params", `"${parent}" no puede ser padre de "${o.id}": formaría un ciclo.`)
  if (parent !== (o.parent ?? null)) hang(tx, o.id, parent, worldMatrix(tx.state, o))
}

/** Hace un cambio que mueve o gira un objeto dejando donde estaba lo que cuelga de él. */
export function keepingKids(tx: Tx, id: string, change: () => void): void {
  const kids = children(tx.state, id).map((c) => ({ id: c.id, world: worldMatrix(tx.state, c) })), was = kids.length ? worldMatrix(tx.state, tx.obj(id)) : undefined
  change()
  for (const c of kids) if (tx.objects.has(c.id)) hang(tx, c.id, id, c.world, was)
}
