// Fuerzas que se ponen en la escena y notan todas las físicas: viento, remolinos, imanes, aire revuelto y sitios espesos (core/force.ts).

import { type Vec3, r3, rv } from "../math/vec.ts"
import { worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { FORCES, type ForceDef, type ForceKind, aimed } from "../core/force.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"

const NAMES: Record<ForceKind, string> = { wind: "viento", swirl: "remolino", pull: "imán", push: "empuje", stir: "aire revuelto", drag: "freno" }
/** Con qué sale cada una si solo se dice cuál. */
const USUAL: Record<ForceKind, { strength: number; radius: number }> = { wind: { strength: 6, radius: 0 }, swirl: { strength: 8, radius: 2 }, pull: { strength: 20, radius: 2 }, push: { strength: 20, radius: 2 }, stir: { strength: 3, radius: 0 }, drag: { strength: 4, radius: 1 } }

const fields = (loose: boolean) => {
  const opt = { optional: true } as const
  return {
    strength: S.num("Cuánta. Viento, remolino y aire revuelto: m/s del aire (3, brisa; 8, viento; 15, vendaval; 40, levanta cajas de madera). Imán y empuje: m/s² (la gravedad es 9.8). Freno: por segundo (1, agua; 5, miel).", { ...opt, min: 0, max: 10000 }),
    radius: S.num("Hasta dónde llega, en metros; hacia el borde se va apagando. 0, a todas partes (solo viento, aire revuelto y freno).", { ...opt, min: 0, max: 100000 }),
    toward: S.vec3("Hacia dónde sopla el viento, o el eje del remolino.", opt),
    gust: S.num("Viento: lo racheado, de 0 a 1.", { ...(loose ? opt : { default: 0.3 }), min: 0, max: 3 }),
    lift: S.num("Remolino: a cuánto sube por su eje, en m/s.", { ...(loose ? opt : { default: 0 }), min: -10000, max: 10000 }),
    inward: S.num("Remolino: a cuánto se cierra hacia su eje, en m/s: sin algo, lo que gira se escapa.", { ...(loose ? opt : { default: 0 }), min: -10000, max: 10000 }),
    grain: S.num("Aire revuelto: lo que mide cada torbellino, en metros.", { ...(loose ? opt : { default: 0.5 }), min: 0.001, max: 10000 }),
    seed: S.int("Semilla.", loose ? { ...opt, min: 0 } : { default: 1, min: 0 }),
    on: S.refs("A qué afecta, y a lo que cuelgue de ello. Por defecto, a todo.", opt),
  }
}

/** Un remolino o un imán que llegue a todas partes no tiene dónde girar ni de dónde tirar. */
function reached(kind: ForceKind, radius: number): number {
  if (!radius && (kind === "swirl" || kind === "pull" || kind === "push")) throw new KultureError("bad_params", `Un ${NAMES[kind]} necesita \`radius\`: hasta dónde llega.`, { path: "radius", example: { op: "force.create", kind, radius: 2 } })
  return radius
}
const told = (tx: Tx, id: string) => { const o = tx.obj(id), f = o.force!, w = worldMatrix(tx.state, o); return { id, kind: f.kind, strength: f.strength, ...(f.radius ? { radius: f.radius } : {}), at: rv([w[12], w[13], w[14]]), ...(f.kind === "wind" || f.kind === "swirl" ? { toward: rv([w[8], w[9], w[10]] as Vec3) } : {}), ...(f.on ? { on: f.on } : {}) } }

defineOp({
  name: "force.create",
  label: "Poner una fuerza",
  summary: "Un viento, un remolino, un imán (o lo contrario), aire revuelto o un sitio donde cuesta moverse. Desde que está, lo notan todas las físicas que se calculen después: object.drop, object.pile, cloth.simulate, soft.drop, particles.emit, anim.ragdoll y anim.swing. Es un objeto: se mueve, se cuelga de algo y se anima, y la fuerza va con él. Lo ya calculado no cambia: repítelo.",
  params: {
    kind: S.enum([...FORCES], "wind, viento; swirl, remolino; pull, atrae hacia su centro; push, empuja desde él; stir, aire revuelto; drag, freno."),
    at: S.vec3("Su centro.", { default: [0, 0, 0] }), ...fields(false), name: S.str("Nombre.", { optional: true }),
  },
  examples: [{ kind: "wind", toward: [1, 0, 0], strength: 8 }, { kind: "swirl", at: [0, 0, 0], radius: 3, strength: 12, lift: 6, inward: 3 }, { kind: "pull", at: [0, 0, 2], radius: 4, strength: 30, on: ["tornillos"] }],
  run(tx, p) {
    const kind = p.kind as ForceKind, { strength = USUAL[kind].strength, gust, lift, inward, grain, seed, toward } = p, radius = reached(kind, p.radius ?? USUAL[kind].radius)
    if (toward && !(Math.hypot(...(toward as Vec3)) > 1e-9)) throw new KultureError("bad_params", "`toward` no apunta a ningún sitio.", { path: "toward" })
    const force: ForceDef = { kind, strength, radius, gust, lift, inward, grain, seed, ...(p.on ? { on: p.on.map((id: string) => tx.obj(id).id) } : {}) }
    const o = tx.add({ name: p.name ?? NAMES[kind], kind: "empty", t: p.at, r: aimed(toward ?? (kind === "wind" ? [1, 0, 0] : [0, 0, 1])).map(r3) as unknown as Vec3, force })
    tx.focus(o.id)
    return told(tx, o.id)
  },
})

defineOp({
  name: "force.update",
  label: "Cambiar una fuerza",
  summary: "Cambia una fuerza ya puesta. Para moverla, object.transform; para quitarla, object.delete; para apagarla, object.set { visible: false }.",
  params: { target: S.ref("La fuerza."), ...fields(true) },
  examples: [{ target: "viento", strength: 15, gust: 0.8 }],
  run(tx, p) {
    const o = tx.obj(p.target)
    if (!o.force) throw new KultureError("wrong_kind", `"${o.id}" no es una fuerza.`, { path: "target", hint: "force.create pone una." })
    const { target: _, toward, on, ...rest } = p, given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as Partial<ForceDef>
    if (!Object.keys(given).length && !toward && !on) throw new KultureError("no_effect", "No has dicho qué cambiar.", { example: { op: "force.update", target: o.id, strength: 10 } })
    const force: ForceDef = { ...o.force, ...given, ...(on ? { on: on.map((id: string) => tx.obj(id).id) } : {}) }
    reached(force.kind, force.radius)
    tx.update(o.id, { force, ...(toward ? { r: aimed(toward).map(r3) as unknown as Vec3 } : {}) })
    tx.focus(o.id)
    return told(tx, o.id)
  },
})
