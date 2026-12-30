// mesh.nail: una uña que nace del dedo (de una mano, de un pie, de una criatura) en vez de estar puesta encima.

import { type Vec3, boxSize, m4, r3, rv, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { children, worldMatrix } from "../core/doc.ts"
import { reparent } from "../core/tree.ts"
import { KultureError } from "../core/errors.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { fingerAt, growNail, nailReach } from "../mesh/nail.ts"
import { Probe, type Touch } from "../query/probe.ts"

/** Las caras que hay a menos de `r` de un punto (por eje) y las que las tocan, para que las esquinas de aquellas miren hacia donde miraban. La misma malla, si son todas. */
function around(m: PolyMesh, at: Vec3, r: number): PolyMesh {
  const { P, FO, FV, soft } = m, side = new Uint8Array(m.nv), near = new Uint8Array(m.nv), take: number[] = []
  for (let v = 0; v < m.nv; v++) for (let a = 0; a < 3; a++) side[v] |= P[v * 3 + a] >= at[a] + r ? 1 << a : P[v * 3 + a] <= at[a] - r ? 8 << a : 0
  for (let f = 0; f < m.nf; f++) {
    let out = 63
    for (let k = FO[f]; k < FO[f + 1]; k++) out &= side[FV[k]]
    if (!out) for (let k = FO[f]; k < FO[f + 1]; k++) near[FV[k]] = 1
  }
  for (let f = 0; f < m.nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) if (near[FV[k]]) { take.push(f); break }
  if (take.length === m.nf) return m
  const verts: number[] = [], from = [0], looks: number[] = []
  for (const f of take) {
    for (let k = FO[f]; k < FO[f + 1]; k++) {
      verts.push(FV[k])
      if (soft) looks.push(soft[k * 3], soft[k * 3 + 1], soft[k * 3 + 2])
    }
    from.push(verts.length)
  }
  return new PolyMesh(P, from, verts, take.map((f) => m.FR[f]), take.map((f) => m.FM[f]), m.regions, soft && Float32Array.from(looks))
}

/** La piel que hay cerca de un punto: el suyo más cercano, con qué tocarla y hasta dónde vale lo que se toque. Preparar una mano entera para cada uña tarda más que la uña. */
type Near = { hit: Touch | null; probe: Probe; reach: number; mesh: PolyMesh; size: number }
const probeAll = (m: PolyMesh): Probe => { const T = trianglesOf(m, 180); return new Probe(T.positions, T.normals) }
function nearby(mesh: PolyMesh, at: Vec3): Near {
  const size = Math.hypot(...boxSize(mesh.bbox())) || 1
  for (let r = Math.min(size, 0.04); ; r *= 4) {
    const some = around(mesh, at, r), all = some === mesh, probe = probeAll(some), hit = some.nf ? probe.nearest(at) : null
    // Lo más cercano tiene que estar bien dentro de lo mirado
    if (all || (hit && v3.dist(hit.point, at) < r / 3)) return { hit, probe, reach: all ? Infinity : r - v3.dist(hit!.point, at), mesh, size }
  }
}
defineOp({
  name: "mesh.nail",
  label: "Poner uña",
  summary:
    "Hace crecer una uña en un dedo: abre su sitio en la carne, mete la raíz bajo la piel, levanta la carne a los lados para que la abrace y deja libre solo el borde de delante. La lámina sigue la curva del dedo y queda como objeto aparte, colgado de él, con X hacia la punta: el dibujo de sus materiales se lee en la lámina extendida, así que `gradient` en x, en porcentajes, sigue la curva de la raíz y del borde (`material.create { preset: \"nail\" }` ya trae la media luna y el borde blanco). Vale para cualquier malla cerrada con forma de dedo; la arcilla, antes, `clay.bake`. Una orden por dedo, después de dar la forma y antes de los detalles finos.",
  params: {
    on: S.ref("La malla del dedo o de la mano entera."),
    at: S.vec3("Un punto del dorso de la última falange, en el mundo. Se pega solo a la piel."),
    along: S.vec3("Hacia la punta del dedo."),
    out: S.vec3("Hacia fuera del dorso. Por defecto, hacia donde mira la piel en ese punto.", { optional: true }),
    width: S.num("Ancho a la vista, en metros. Por defecto, dos tercios del dedo (índice, 0.0105; pulgar, 0.0135; meñique, 0.009).", { optional: true, min: 1e-6 }),
    length: S.num("Largo a la vista, de la piel de la raíz a la punta del dedo. Por defecto, un cuarto más que el ancho.", { optional: true, min: 1e-6 }),
    free: S.num("Cuánto asoma por delante de la punta del dedo, en metros: 0 recién cortada, 0.003 larga, 0.015 una garra.", { default: 0, min: 0 }),
    place: S.enum(["tip", "here"], "tip: se corre a lo largo del dedo hasta que su borde acaba en la punta. here: centrada en `at`.", { default: "tip" }),
    round: S.num("Borde de delante: 1 redondo como la yema, 0 recto (las esquinas asoman por los lados del dedo, como en una uña postiza).", { default: 1, min: 0, max: 1 }),
    depth: S.num("Cuánto se hunde en la carne: 1 lo normal, 0.5 un dedo flaco, 1.5 uno rollizo.", { default: 1, min: 0.1, max: 3 }),
    name: S.str("Nombre de la uña.", { default: "una" }),
    material: S.mat("Material de la lámina.", { optional: true }),
    detail: S.num("Lo que miden las aristas de la carne junto a la uña, en metros. Por defecto, una sesentava parte de su ancho.", { optional: true, min: 1e-7 }),
  },
  examples: [{ on: "mano", at: [0.01, -0.03, 0.11], along: [0, 0, 1], width: 0.011, name: "una-indice", material: "una" }],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const o = tx.meshObj(p.on)
    if (o.clay) throw new KultureError("clay_locked", `"${o.id}" todavía es arcilla.`, { hint: "clay.bake la convierte en malla; las uñas van después.", example: { op: "clay.bake", target: o.id } })
    if (o.modifiers.length) throw new KultureError("bad_params", `"${o.id}" lleva modificadores (${o.modifiers.map((m) => m.type).join(", ")}): la uña se haría en la malla de debajo, no en el dedo que se ve.`, { path: "on", hint: "Aplícalos antes con modifier.apply.", example: { op: "modifier.apply", target: o.id } })
    // Todo en metros del mundo: así un dedo girado, reflejado o a otra escala lleva la uña que se le ve
    const world = worldMatrix(tx.state, o), C = [0, 4, 8].map((c) => [world[c], world[c + 1], world[c + 2]] as Vec3), long = C.map(v3.len)
    if (Math.max(...long) > Math.min(...long) * 1.002 || [[0, 1], [1, 2], [2, 0]].some(([a, b]) => Math.abs(v3.dot(C[a], C[b])) > 0.002 * long[a] * long[b])) throw new KultureError("bad_params", `"${o.id}" está estirado más por un lado que por otro, y la uña que cuelgue de él se torcería.`, { path: "on", hint: "object.apply mete antes ese estirón en la malla, sin cambiar lo que se ve.", example: { op: "object.apply", target: o.id } })
    const still = world.every((v, i) => v === (i % 5 ? 0 : 1)), lasts = { mesh: o.mesh, world, at: p.at, along: p.along, out: p.out }
    // La carne en el mundo y lo que hay cerca, si hace falta: una uña que ya se hizo no lo necesita
    let around: Near | null = null
    const skin = (): Near => (around ??= nearby(still ? o.mesh : o.mesh.transformed(world), p.at)), touch = memo("dedo", lasts, () => { const { hit, size } = skin(); return hit && { point: hit.point, normal: hit.normal, size } })
    if (!touch) throw new KultureError("no_effect", `"${o.id}" no tiene superficie.`, { path: "on" })
    const { size } = touch, spot = touch.point, given = p.out ? v3.norm(p.out) : touch.normal, tip = v3.norm(p.along), flat = v3.sub(tip, v3.scale(given, v3.dot(tip, given)))
    if (v3.len(flat) < 0.5) throw new KultureError("bad_params", "`along` va hacia fuera de la piel, no hacia la punta del dedo.", { path: "along", hint: `Ahí la piel mira hacia ${JSON.stringify(rv(given))}.` })
    const along = v3.norm(flat)
    /** El dedo, y con qué se ha tocado. */
    type Felt = { finger: ReturnType<typeof fingerAt>; probe: Probe; reach: number }
    let known: Felt | null = null
    const felt = (): Felt => (known ??= feel()), feel = (): Felt => {
      const { mesh, probe, reach } = skin()
      let far = 0
      const finger = fingerAt({ cast: (from, dir, max) => { const h = probe.cast(from, dir, max); far = Math.max(far, h ? v3.dist(h.point, spot) : Infinity); return h } }, spot, along, given, size)
      // Un dedo grande (de un gigante, o hecho a otra escala) no cabe en lo mirado
      if (reach === Infinity || far < reach) return { finger, probe, reach }
      const whole = probeAll(mesh)
      return { finger: fingerAt(whole, spot, along, given, size), probe: whole, reach: Infinity }
    }
    const finger = memo("yema", lasts, () => felt().finger)
    if (!finger) throw new KultureError("no_effect", `En ese punto "${o.id}" no tiene grosor.`, { path: "on", hint: "Hace falta una malla cerrada: ask { what: 'health', object } dice por dónde está abierta." })
    if (p.width === undefined && !finger.width) throw new KultureError("bad_params", `Ahí "${o.id}" no tiene forma de dedo: no se ve cuánto mide de lado a lado.`, { path: "at", hint: "Di `width`, o señala el dorso de la última falange." })
    const width: number = p.width ?? finger.width! * 0.67, length: number = p.length ?? width * 1.25
    if (v3.dist(spot, p.at) > width * 2) tx.warnings.push(`El punto pedido estaba a ${r3(v3.dist(spot, p.at))} m de la piel de "${o.id}": la uña ha ido al sitio más cercano, ${JSON.stringify(rv(spot))}.`)
    if (finger.width && width > finger.width * 0.98) throw new KultureError("bad_params", `La uña mediría ${r3(width)} m de ancho y el dedo, ${r3(finger.width)}.`, { path: "width", hint: `Hasta ${r3(finger.width * 0.85)} queda natural. Las medidas van en metros.` })
    if (finger.width && length > finger.width * 4) throw new KultureError("bad_params", `La uña mediría ${r3(length)} m de largo en un dedo de ${r3(finger.width)} de ancho.`, { path: "length", hint: "`length` es lo que va pegado a la carne; lo que asoma por delante es `free`. Las medidas van en metros." })
    if (p.place === "tip" && finger.tip === null) tx.warnings.push(`Desde ahí no se llega a la punta de ningún dedo: la uña queda centrada en el punto pedido.`)
    // Hasta la punta: el borde queda a ras de ella, o asomando lo que se pida
    const front = p.place === "tip" && finger.tip !== null ? finger.tip - width * 0.06 + p.free : length / 2 + p.free, centre = v3.add(spot, v3.scale(along, front - p.free - length / 2))
    // La carne solo se abre una vez: encima de una uña no nace otra
    const old = children(tx.state, o.id).find((c) => c.tags.includes("nail") && v3.dist(m4.point(worldMatrix(tx.state, c), [0, 0, 0]), centre) < width * 0.8)
    if (old) throw new KultureError("duplicate", `Ese dedo ya tiene una uña, "${old.id}", y su hueco abierto en la carne.`, { path: "at", hint: "Para cambiarla, deshaz la de antes (history { action: 'undo' }) y ponla con las medidas nuevas." })
    const spec = { at: spot, along, out: given, width, length, free: p.free, front, round: p.round, depth: p.depth, thick: finger.thick, detail: p.detail ?? width / 60 }, nail = memo("una", { ...lasts, spec, smooth: o.smooth }, () => { const { mesh } = skin(), { probe, reach } = felt(); return growNail(mesh, nailReach(spec) < reach ? probe : probeAll(mesh), spec, o.smooth) })
    if (!nail) throw new KultureError("no_effect", `En ese punto de "${o.id}" no hay sitio para una uña de ${r3(width)} × ${r3(length)} m.`, { path: "at", hint: "Hace falta el dorso de la punta de un dedo, con sitio por delante y por detrás. Señala más cerca de la punta, o pide menos `length`." })
    // Lo que no se ha movido se queda con sus números de antes, sin pasar por el mundo y volver
    let flesh = nail.flesh
    if (!still) { flesh = flesh.transformed(m4.invert(world)); const P = [...flesh.P]; for (let v = 0; v < o.mesh.nv; v++) if (!nail.touched[v]) for (let a = 0; a < 3; a++) P[v * 3 + a] = o.mesh.P[v * 3 + a]; flesh = flesh.withPositions(P) }
    tx.setMesh(o.id, flesh)
    const [x, y, z] = nail.axes, made = tx.add({ name: p.name, mesh: nail.plate, pattern: { P: nail.flat, FV: nail.plate.FV }, t: nail.origin, r: m4.toEuler([...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1]), parent: null, materials: p.material ? [p.material] : [], smooth: 60, tags: ["nail"] })
    reparent(tx, made.id, o.id)
    if (o.skin) tx.warnings.push(`"${o.id}" va con un esqueleto y la uña no sabe a qué hueso seguir: rig.bind { target: "${made.id}", mode: "rigid", bone }, con el último hueso de ese dedo.`)
    tx.focus(made.id)
    if (nail.fold < 0.004 * width) tx.warnings.push("La carne no llega a abrazar la uña por los lados: es más ancha que el dorso del dedo, o el dedo es ahí muy plano.")
    return { id: made.id, on: o.id, at: rv(nail.origin), width: r3(width), length: r3(length), ...(finger.width ? { finger: r3(finger.width) } : {}), fold: r3(nail.fold), moved: r3(nail.moved), fleshFaces: nail.flesh.nf }
  },
})
