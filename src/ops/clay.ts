// Operaciones de arcilla: modelado orgánico por piezas que se funden.
// Un objeto de arcilla guarda sus piezas; la malla que se ve se genera sola cada vez que cambian. Mientras sea
// arcilla se puede añadir, mover o quitar barro sin romper nada; clay.bake la convierte en malla editable
// (para esculpir o usar las herramientas mesh.*), con una región por pieza.

import { type Vec3, v3, rv, boxSize, boxCenter } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, worldBox } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type ClayDef, type ClayPart, normalizePart, shaky, CLAY_SHAPES } from "../clay/sdf.ts"
import { lazily } from "../core/lazy.ts"

const mesher = lazily(import.meta.url)<typeof import("../clay/mesher.ts")>("../clay/mesher.ts")

const PART_HELP =
  "Cada pieza: { name, shape, ... }. Formas: sphere { at, radius } · ellipsoid { at, radii, rotate? } · capsule { from, to, radius, radius2? } (radius2 distinto la hace cónica; 0 acaba en punta) · box { at, size, round?, rotate? } · cylinder { from, to, radius, round? } · torus { at, radius, tube, rotate? } · limb { path, radius, front?, back?, facing?, square?, ends? }: un dedo, un antebrazo, una pierna o un cuello en una pieza, una curva suave por los puntos con su medio ancho en cada uno (`radius`, un número o uno por punto) y, aparte, lo que sale hacia `facing` (`front`) y hacia el otro lado (`back`); `square` 0–1 la hace más cuadrada y `ends`, cuánto sobresalen las puntas · group { parts }: piezas que se funden primero entre ellas (o se excavan) y luego cuentan como una. Opcionales en todas: mode (add | subtract | intersect), blend (radio de fusión propio) y joint { at, radius, blend }: solo cerca de ese punto se funde con ese otro radio, así un dedo se une a la mano y no al dedo de al lado. Coordenadas en el espacio del objeto."

function clayObj(tx: Tx, id: string): Obj & { clay: ClayDef } {
  const o = tx.obj(id)
  if (!o.clay)
    throw new KultureError("wrong_kind", `"${o.id}" no es de arcilla.`, {
      hint: "Las operaciones clay.* solo valen para objetos creados con clay.create (y que no se hayan horneado con clay.bake).",
    })
  return o as Obj & { clay: ClayDef }
}

function parseParts(raw: unknown, existing: ClayPart[], path = "parts"): ClayPart[] {
  if (!Array.isArray(raw) || !raw.length)
    throw new KultureError("bad_params", `\`${path}\` debe ser una lista con al menos una pieza.`, { path, hint: PART_HELP })
  const names = new Set(existing.map((p) => p.name))
  return raw.map((r, i) => {
    const part = normalizePart(r, `${path}[${i}]`)
    if (part.name.endsWith(".mirror")) throw new KultureError("bad_params", `El nombre "${part.name}" está reservado: ".mirror" lo pone Kulture a las copias reflejadas.`, { path: `${path}[${i}].name` })
    if (names.has(part.name))
      throw new KultureError("duplicate", `Ya hay una pieza llamada "${part.name}" en esta arcilla.`, { path: `${path}[${i}].name`, hint: "Usa otro nombre, o clay.update para cambiar la que existe." })
    names.add(part.name)
    return part
  })
}

/** Avisa si con esas piezas no queda nada, y de por qué puede ser. */
function warnEmpty(tx: Tx, id: string, faces: number, clay: ClayDef): void {
  if (faces || !clay.parts.some((p) => p.mode === "add")) return
  const cut = clay.parts.find((p) => p.mode === "intersect")
  tx.warnings.push(`"${id}": la arcilla no genera superficie ${cut ? `(¿"${cut.name}", que recorta, no toca lo anterior? Una fusión mayor que las piezas también se lo come todo: prueba con blend: 0)` : "(¿resolución demasiado baja para piezas tan pequeñas?)"}.`)
}

/** Avisa del miembro cuyo camino tiembla: por dentro de la curva le saldrá una grieta. */
function warnShaky(tx: Tx, parts: readonly ClayPart[]): void {
  for (const p of parts) {
    const at = shaky(p)
    if (at.length) tx.warnings.push(`"${p.name}": su camino se tuerce de golpe en ${at.length > 1 ? `los puntos ${at.slice(0, 5).join(", ")}${at.length > 5 ? "…" : ""}` : `el punto ${at[0]}`} (el primero es el 0), más cerrado que su grosor: por dentro de la curva saldrá una grieta. Pon menos puntos, separados como medio grosor o más, o alisa el camino antes.`)
  }
}

function remesh(tx: Tx, o: Obj, clay: ClayDef) {
  const t0 = performance.now()
  const n = tx.setClay(o.id, clay)
  warnEmpty(tx, o.id, n.mesh!.nf, clay)
  const box = worldBox(tx.state, n)
  return {
    id: n.id,
    parts: clay.parts.length,
    verts: n.mesh!.nv,
    faces: n.mesh!.nf,
    ...(n.mesh!.nf ? { size: rv(boxSize(box)), center: rv(boxCenter(box)) } : {}),
    meshMs: Math.round(performance.now() - t0),
  }
}

function partFocus(tx: Tx, o: Obj, part: ClayPart): void {
  if (part.parts) return partFocus(tx, o, part.parts[0])
  const p: Vec3 = part.at ?? part.path?.[part.path.length >> 1] ?? (part.from && part.to ? v3.scale(v3.add(part.from, part.to), 0.5) : [0, 0, 0])
  tx.focus(tx.toWorld(o.id, p))
}

/** Una pieza desplazada, con todo lo que lleva dentro. */
function moved(raw: Record<string, unknown>, by: Vec3): Record<string, unknown> {
  const out = { ...raw }, joint = raw.joint as ClayPart["joint"]
  for (const k of ["at", "from", "to"]) if (raw[k]) out[k] = v3.add(raw[k] as Vec3, by)
  if (raw.path) out.path = (raw.path as Vec3[]).map((p) => v3.add(p, by))
  if (raw.parts) out.parts = (raw.parts as Record<string, unknown>[]).map((p) => moved(p, by))
  if (joint) out.joint = { ...joint, at: v3.add(joint.at, by) }
  return out
}

defineOp({
  name: "clay.create",
  label: "Crear arcilla",
  summary:
    "Crea un objeto de arcilla: un conjunto de piezas redondeadas que se funden entre sí como barro. Es la forma de modelar cuerpos, caras, criaturas y formas orgánicas. `mirror` duplica en espejo las piezas que no estén en el plano (modela un brazo y sale el otro). " +
    PART_HELP,
  params: {
    name: S.str("Nombre del objeto."),
    parts: S.any("Piezas iniciales (lista).", { optional: true }),
    resolution: S.int("Celdas a lo largo del lado más largo: 48 boceto rápido, 96 normal, 160 detalle, 600 una cara para verla de cerca.", { default: 96, min: 8, max: 1000 }),
    blend: S.num("Radio de fusión entre piezas, en metros (0 = uniones marcadas).", { default: 0.04, min: 0 }),
    mirror: S.axis('Eje de simetría ("x" para izquierda/derecha).', { optional: true }),
    at: S.vec3("Posición del objeto.", { default: [0, 0, 0] }),
    material: S.mat("Material.", { optional: true }),
  },
  examples: [
    {
      name: "cuerpo",
      mirror: "x",
      blend: 0.05,
      parts: [
        { name: "torso", shape: "ellipsoid", at: [0, 0, 1.35], radii: [0.2, 0.13, 0.28] },
        { name: "cabeza", shape: "sphere", at: [0, 0, 1.78], radius: 0.115 },
        { name: "brazo", shape: "capsule", from: [0.24, 0, 1.52], to: [0.34, 0, 1.2], radius: 0.055, radius2: 0.045 },
      ],
    },
  ],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const clay: ClayDef = { parts: p.parts === undefined ? [] : parseParts(p.parts, []), resolution: p.resolution, blend: p.blend, mirror: p.mirror ?? null }
    const o = tx.add({ name: p.name, kind: "mesh", mesh: mesher().clayMesh(clay), clay, t: p.at, materials: p.material ? [p.material] : [], smooth: 180 })
    tx.focus(o.id)
    warnEmpty(tx, o.id, o.mesh!.nf, clay)
    warnShaky(tx, clay.parts)
    const box = worldBox(tx.state, o)
    return { id: o.id, parts: clay.parts.length, verts: o.mesh!.nv, faces: o.mesh!.nf, ...(o.mesh!.nf ? { size: rv(boxSize(box)), center: rv(boxCenter(box)) } : {}) }
  },
})

defineOp({
  name: "clay.add",
  label: "Añadir barro",
  summary: "Añade piezas a una arcilla (mode add suma, subtract excava, intersect deja solo lo que cae dentro de ella). El orden importa: cada pieza se combina con todo lo anterior. " + PART_HELP,
  params: { target: S.ref("Objeto de arcilla."), parts: S.any("Piezas nuevas (lista).") },
  examples: [
    { target: "cuerpo", parts: [{ name: "nariz", shape: "capsule", from: [0, -0.1, 1.78], to: [0, -0.14, 1.75], radius: 0.014, radius2: 0.02, blend: 0.015 }] },
    { target: "cuerpo", parts: [{ name: "cuenca", shape: "sphere", at: [0.04, -0.1, 1.8], radius: 0.022, mode: "subtract", blend: 0.01 }] },
  ],
  run(tx, p) {
    const o = clayObj(tx, p.target)
    const parts = parseParts(p.parts, o.clay.parts)
    const out = remesh(tx, o, { ...o.clay, parts: [...o.clay.parts, ...parts] })
    warnShaky(tx, parts)
    partFocus(tx, o, parts[parts.length - 1])
    return { ...out, added: parts.map((x) => x.name) }
  },
})

defineOp({
  name: "clay.update",
  label: "Modelar barro",
  summary:
    "Cambia una pieza de la arcilla: cualquiera de sus campos (at, radius, radii, from, to, radius2, size, round, tube, rotate, blend, mode) con `set`, o la desplaza con `move`. La superficie se regenera fundiéndose de nuevo.",
  params: {
    target: S.ref("Objeto de arcilla."),
    part: S.str("Nombre de la pieza."),
    set: S.any("Campos nuevos de la pieza, p. ej. { radius: 0.13 }.", { optional: true }),
    move: S.vec3("Desplazamiento de la pieza [x, y, z].", { optional: true }),
  },
  examples: [{ target: "cuerpo", part: "torso", set: { radii: [0.22, 0.14, 0.3] } }, { target: "cuerpo", part: "cabeza", move: [0, -0.02, 0.03] }],
  run(tx, p) {
    const o = clayObj(tx, p.target)
    const i = o.clay.parts.findIndex((x) => x.name === p.part)
    if (i < 0)
      throw new KultureError("not_found", `La arcilla "${o.id}" no tiene ninguna pieza "${p.part}".`, {
        hint: `Piezas: ${o.clay.parts.map((x) => x.name).join(", ") || "(ninguna)"}.${suggest(p.part, o.clay.parts.map((x) => x.name))}`,
      })
    if (p.set === undefined && !p.move) throw new KultureError("bad_params", "Indica `set` o `move`.", { example: { op: "clay.update", target: o.id, part: p.part, move: [0, 0, 0.05] } })
    if (p.set !== undefined && (typeof p.set !== "object" || p.set === null || Array.isArray(p.set))) throw new KultureError("bad_params", "`set` debe ser un objeto con los campos a cambiar.", { path: "set", received: p.set })
    let raw: Record<string, unknown> = { ...o.clay.parts[i], ...(p.set ?? {}) }
    if ((p.set as Record<string, unknown> | undefined)?.shape && (p.set as Record<string, unknown>).shape !== o.clay.parts[i].shape)
      throw new KultureError("bad_params", "No se puede cambiar la forma de una pieza.", { hint: `Quítala con clay.remove y añade otra con clay.add. Formas: ${CLAY_SHAPES.join(", ")}.` })
    if (p.move) raw = moved(raw, p.move)
    const part = normalizePart(raw, "set")
    const others = o.clay.parts.filter((_, j) => j !== i)
    if (others.some((x) => x.name === part.name)) throw new KultureError("duplicate", `Ya hay otra pieza llamada "${part.name}".`)
    const parts = [...o.clay.parts]
    parts[i] = part
    const out = remesh(tx, o, { ...o.clay, parts })
    warnShaky(tx, [part])
    partFocus(tx, o, part)
    return { ...out, part: part.name }
  },
})

defineOp({
  name: "clay.remove",
  label: "Quitar barro",
  summary: "Quita piezas de una arcilla por su nombre.",
  params: { target: S.ref("Objeto de arcilla."), parts: S.words("Nombre o nombres de las piezas.") },
  examples: [{ target: "cuerpo", parts: ["nariz"] }],
  run(tx, p) {
    const o = clayObj(tx, p.target)
    const names = o.clay.parts.map((x) => x.name)
    for (const n of p.parts as string[])
      if (!names.includes(n)) throw new KultureError("not_found", `La arcilla "${o.id}" no tiene ninguna pieza "${n}".`, { hint: `Piezas: ${names.join(", ") || "(ninguna)"}.${suggest(n, names)}` })
    const out = remesh(tx, o, { ...o.clay, parts: o.clay.parts.filter((x) => !(p.parts as string[]).includes(x.name)) })
    tx.focus(o.id)
    return { ...out, removed: p.parts }
  },
})

defineOp({
  name: "clay.set",
  label: "Ajustar arcilla",
  summary: "Cambia los ajustes de una arcilla: resolución (más = más detalle y más caras), fusión por defecto o simetría.",
  params: {
    target: S.ref("Objeto de arcilla."),
    resolution: S.int("Celdas a lo largo del lado más largo.", { optional: true, min: 8, max: 1000 }),
    blend: S.num("Radio de fusión por defecto, en metros.", { optional: true, min: 0 }),
    mirror: S.any('Eje de simetría ("x", "y", "z") o null para quitarla.', { optional: true }),
  },
  examples: [{ target: "cuerpo", resolution: 160 }],
  run(tx, p) {
    const o = clayObj(tx, p.target)
    let mirror = o.clay.mirror
    if (p.mirror !== undefined) {
      if (p.mirror === null || p.mirror === "none") mirror = null
      else if (typeof p.mirror === "string" && "xyz".includes(p.mirror.toLowerCase()) && p.mirror.length === 1) mirror = "xyz".indexOf(p.mirror.toLowerCase()) as 0 | 1 | 2
      else throw new KultureError("bad_params", '`mirror` debe ser "x", "y", "z" o null.', { path: "mirror", received: p.mirror })
    }
    if (p.resolution === undefined && p.blend === undefined && p.mirror === undefined) throw new KultureError("bad_params", "Indica resolution, blend o mirror.")
    const out = remesh(tx, o, { ...o.clay, resolution: p.resolution ?? o.clay.resolution, blend: p.blend ?? o.clay.blend, mirror })
    tx.focus(o.id)
    return out
  },
})

defineOp({
  name: "clay.bake",
  label: "Hornear arcilla",
  summary:
    "Convierte la arcilla en una malla normal de quads: a partir de aquí se puede esculpir (sculpt.*) y editar (mesh.*). Cada pieza queda como una región con su nombre (las reflejadas, `<nombre>.mirror`). Ya no se podrán mover las piezas; guarda antes un punto de control si dudas.",
  params: {
    target: S.ref("Objeto de arcilla."),
    resolution: S.int("Resolución final para el horneado (por defecto, la que tenga).", { optional: true, min: 8, max: 1000 }),
  },
  examples: [{ target: "cuerpo", resolution: 128 }],
  run(tx, p) {
    const o = clayObj(tx, p.target)
    const mesh = p.resolution && p.resolution !== o.clay.resolution ? mesher().clayMesh({ ...o.clay, resolution: p.resolution }) : o.mesh!
    if (!mesh.nf) throw new KultureError("no_effect", `La arcilla "${o.id}" no tiene superficie que hornear.`)
    const n = tx.update(o.id, { clay: undefined, mesh })
    tx.focus(o.id)
    return { id: n.id, verts: mesh.nv, faces: mesh.nf, regions: Object.keys(mesh.regionCounts()) }
  },
})
