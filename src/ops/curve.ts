// Curvas con nombre: guías que no salen en el render. Se dibujan con puntos o se sacan de una malla (un canto, el contorno de
// una región), y las siguen un barrido, un tubo, unas copias en fila o una malla que se dobla.

import { type Vec3, r3, v3 } from "../math/vec.ts"
import { type CurveDef, checkCurve } from "../mesh/curve.ts"
import { curvesFromEdges } from "../mesh/chains.ts"
import { countMask } from "../mesh/edit.ts"
import { selectEdges, selectFaces } from "../mesh/select.ts"
import { defineOp } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { evaluatedMesh, worldCurve } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { reparent } from "../core/tree.ts"
import { measureCurve } from "../query/curve.ts"
import { curveObj } from "./path.ts"

const form = {
  closed: S.bool("Une el final con el principio.", { optional: true }),
  bend: S.num("Radio con el que se redondean sus esquinas (0 = vivas).", { optional: true, min: 0 }),
  curve: S.int("Curva suave que pasa por los puntos: en cuántos tramos se parte cada hueco entre dos (8 va bien; 0 = rectas).", { optional: true, min: 0, max: 64 }),
  up: S.any("Hacia dónde queda «arriba» de lo que la siga: [x, y, z], o una lista con uno por punto. Por defecto, su Z.", { optional: true }),
  tilt: S.any("Peralte: grados que se inclina hacia la derecha de quien avanza. Un número, o una lista con uno por punto.", { optional: true }),
}
const POINT = S.vec3("Punto [x, y, z].")

/** Lo de una curva, comprobado: lo que se da se pone encima de lo que tenía. */
function shape(p: Record<string, any>, points: readonly Vec3[], old?: CurveDef): CurveDef {
  const list = <T>(k: "up" | "tilt", one: (v: unknown) => T | null, v: unknown): T | readonly T[] => {
    const single = one(v), many = single === null && Array.isArray(v) ? v.map(one) : null
    if (single !== null) return single
    if (many?.length && many.every((x) => x !== null)) return many as T[]
    throw new KultureError("bad_params", k === "up" ? "`up` es una dirección [x, y, z], o una lista con una por punto." : "`tilt` son grados: un número, o una lista con uno por punto.", { path: k, received: v })
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null), dir = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((n) => num(n) !== null) && v3.len(v as Vec3) > 1e-9 ? (v as Vec3) : null)
  const given = (k: string) => p[k] !== undefined
  if (p.bend && p.curve) throw new KultureError("bad_params", "Usa `bend` (esquinas en arco) o `curve` (curva por los puntos), no los dos.", { path: "bend" })
  // Pedir uno de los dos quita el otro; con menos de dos tramos no hay curva
  const bend = given("bend") ? p.bend : p.curve > 1 ? 0 : old?.bend, curve = given("curve") ? (p.curve > 1 ? p.curve : 0) : p.bend ? 0 : old?.curve
  const up = given("up") ? list<Vec3>("up", dir, p.up) : old?.up, tilt = given("tilt") ? list<number>("tilt", num, p.tilt) : old?.tilt
  return checkCurve({ points, closed: p.closed ?? old?.closed ?? false, ...(bend ? { bend } : {}), ...(curve ? { curve } : {}), ...(up ? { up } : {}), ...(tilt !== undefined && tilt !== 0 ? { tilt } : {}) })
}

defineOp({
  name: "curve.create",
  label: "Crear curva",
  summary: "Crea una curva: una guía con nombre que no sale en el render y que otras cosas siguen: mesh.sweep y mesh.tube (path: { curve }), copias en fila o mallas que se doblan (modifier.add). Con `points` pasa por ellos: en rectas, con las esquinas en arco (`bend`) o suave (`curve`). Con `from` sale de una malla: del contorno de unas caras (`faces`) o de unas aristas (`edges`), con su «arriba» mirando hacia fuera, y cuelga de ella: un ribete, un cable por un canto, una correa.",
  params: {
    name: S.str("Nombre; su id sale de aquí.", { optional: true }),
    points: S.arr(POINT, "Puntos por los que pasa.", { optional: true, min: 2 }),
    ...form,
    from: S.ref("Malla de la que sale, tal como se ve ahora.", { optional: true }),
    faces: S.faces("Con `from`: el contorno de estas caras. La curva las deja a su izquierda."),
    edges: S.edges("Con `from`: estas aristas, encadenadas: { between: [\"top\", \"front\"] }, \"sharp\", { where }… Si salen varias líneas, una curva por cada una, la más larga primero."),
    offset: S.num("Con `from`: cuánto se separa de la superficie, hacia fuera, en metros.", { optional: true }),
    at: S.vec3("Punto del mundo donde cae su [0, 0, 0].", { optional: true }),
    rotate: S.vec3("Rotación en grados [x, y, z].", { default: [0, 0, 0] }),
    parent: S.ref("Objeto del que cuelga.", { optional: true }),
  },
  examples: [
    { name: "via", points: [[0, 0, 0], [6, 0, 0.5], [9, 4, 2], [4, 7, 1], [-1, 4, 0]], closed: true, curve: 10 },
    { name: "linde", points: [[0, 0, 0], [8, 0, 0], [8, 5, 0]], bend: 1 },
    { name: "ribete", from: "copa", edges: { boundaryOf: "top" }, offset: 0.002 },
  ],
  run(tx, p) {
    if (p.from === undefined) {
      const alien = ["faces", "edges", "offset"].find((k) => p[k] !== undefined)
      if (alien) throw new KultureError("bad_params", `\`${alien}\` va con \`from\`: la malla de la que sale la curva.`, { path: alien })
      if (!p.points) throw new KultureError("bad_params", "Di por dónde pasa: `points`, o `from` con unas aristas o unas caras de una malla.", { path: "points" })
      const parent = p.parent ? tx.obj(p.parent).id : null, o = tx.add({ name: p.name ?? "curva", curve: shape(p, p.points), t: p.at ?? [0, 0, 0], r: p.rotate, parent: p.at ? null : parent })
      if (p.at && parent) reparent(tx, o.id, parent)
      tx.focus(o.id)
      return { id: o.id, ...measureCurve(tx.state, tx.obj(o.id)) }
    }
    for (const k of ["points", "at", "closed", "up", "tilt"]) if (p[k] !== undefined) throw new KultureError("bad_params", `Con \`from\`, ${k === "points" ? "los puntos" : k === "at" ? "el sitio" : k === "closed" ? "si es cerrada" : "la inclinación"} sale de la malla: sobra \`${k}\`.`, { path: k, hint: "Después puedes cambiarla con curve.update y moverla con object.transform." })
    if ((p.faces === undefined) === (p.edges === undefined)) throw new KultureError("bad_params", "Con `from`, di de dónde sale: `faces` (el contorno de esas caras) o `edges` (esas aristas).", { path: "edges", example: { op: "curve.create", from: p.from, faces: "top" } })
    const src = tx.meshObj(p.from), m = evaluatedMesh(src)
    // Sobre lo que se ve, con sus modificadores: el contorno de un corte también vale
    const mask = p.faces === undefined ? undefined : selectFaces(m, p.faces), keys = mask ? selectEdges(m, { boundaryOf: p.faces }) : selectEdges(m, p.edges)
    if (mask) for (const [k, f] of m.edges()) if (f.length === 1 && mask[f[0]]) keys.add(k)
    if (!keys.size) throw new KultureError("empty_selection", mask && countMask(mask) ? `Esas caras de "${src.id}" son la malla entera: no tienen contorno.` : `La selección no casa con ninguna arista de "${src.id}".`, { path: mask ? "faces" : "edges", hint: `Regiones: ${Object.keys(m.regionCounts()).join(", ") || "(ninguna)"}. También valen { between: ["top", "front"] }, { where: "m.z > 0.5" }…` })
    const found = curvesFromEdges(m, keys, { offset: p.offset, mask })
    if (found.length > 64) throw new KultureError("bad_params", `Salen ${found.length} líneas sueltas: demasiadas para ser una guía.`, { path: mask ? "faces" : "edges", hint: "Elige menos aristas: { between: [regiónA, regiónB] }, { boundaryOf }, { and: [\"sharp\", { where: \"m.z > 0\" }] }." })
    const made = found.map((c) => {
      const o = tx.add({ name: p.name ?? `${src.name}-borde`, curve: shape(p, c.points, c), parent: src.id })
      if (p.parent) reparent(tx, o.id, p.parent)
      if (p.rotate.some((a: number) => a)) tx.update(o.id, { r: p.rotate })
      return tx.obj(o.id)
    })
    tx.focus(made[0].id)
    return { id: made[0].id, ...measureCurve(tx.state, made[0]), ...(made.length > 1 ? { ids: made.map((o) => o.id), lengths: made.map((o) => r3(worldCurve(tx.state, o).length)) } : {}) }
  },
})

defineOp({
  name: "curve.update",
  label: "Cambiar curva",
  summary: "Cambia una curva: sus puntos (todos, o solo algunos por su número), si es cerrada, cómo pasa por ellos, su peralte o su sentido. Lo que la sigue con un modificador se rehace solo. Para moverla, girarla o copiarla valen las operaciones de siempre (object.*).",
  params: {
    target: S.ref("Curva."),
    points: S.any('Todos los puntos [[x, y, z], …], o solo los que cambian: { "2": [1, 0, 3] } (el primero es el 0, -1 el último; null lo quita).', { optional: true }),
    move: S.any('Desplaza puntos: { "2": [0, 0, 0.5] }.', { optional: true }),
    ...form,
    reverse: S.bool("Le da la vuelta: empieza por donde acababa.", { default: false }),
  },
  examples: [{ target: "via", points: { "2": [9, 4, 3] } }, { target: "via", curve: 16, tilt: [0, 0, 25, 25, 0] }, { target: "ribete", reverse: true }],
  run(tx, p, given) {
    const o = curveObj(tx, p.target, "target"), old = o.curve
    if (given.size < 2) throw new KultureError("bad_params", "Di qué cambia.", { hint: "points, move, closed, bend, curve, up, tilt o reverse." })
    let points = old.points, up = old.up, tilt = old.tilt
    const many = (v: unknown): v is readonly unknown[] => Array.isArray(v) && (typeof v[0] === "number" ? v === tilt : true)
    /** Un punto por su número, contando desde el final si es negativo. */
    const nth = (key: string, path: string): number => {
      const n = Number(key), i = n < 0 ? points.length + n : n
      if (!Number.isInteger(n) || i < 0 || i >= points.length) throw new KultureError("bad_params", `"${o.id}" no tiene el punto ${key}: van del 0 al ${points.length - 1}.`, { path })
      return i
    }
    const some = (v: unknown, path: string): [number, Vec3 | null][] => {
      if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length) throw new KultureError("bad_params", `\`${path}\` es { número de punto: [x, y, z] }.`, { path, received: v, example: { [path]: { "2": [1, 0, 3] } } })
      return Object.entries(v).map(([k, q]) => [nth(k, path), q === null && path === "points" ? null : (validate({ [k]: q }, { [k]: POINT }, path)[k] as Vec3)])
    }
    if (Array.isArray(p.points)) {
      points = validate({ points: p.points }, { points: S.arr(POINT, "Puntos.", { min: 2 }) }).points
      // Lo que iba punto por punto ya no sabe a cuál le toca
      if (points.length !== old.points.length) {
        if (many(up) && Array.isArray(up[0]) && !given.has("up")) up = undefined
        if (Array.isArray(tilt) && !given.has("tilt")) tilt = undefined
        if (up !== old.up || tilt !== old.tilt) tx.warnings.push(`"${o.id}" tiene ahora ${points.length} puntos en vez de ${old.points.length}: lo que llevaba punto por punto (${[up !== old.up ? "su «arriba»" : "", tilt !== old.tilt ? "su peralte" : ""].filter(Boolean).join(" y ")}) se ha quitado.`)
      }
    } else if (p.points !== undefined) {
      const put = new Map(some(p.points, "points")), keep = (_: unknown, i: number) => put.get(i) !== null
      points = points.map((q, i) => put.get(i) ?? q).filter(keep)
      if (Array.isArray(up?.[0])) up = (up as readonly Vec3[]).filter(keep)
      if (Array.isArray(tilt)) tilt = tilt.filter(keep)
    }
    if (p.move !== undefined) {
      const by = new Map(some(p.move, "move"))
      points = points.map((q, i) => (by.has(i) ? v3.add(q, by.get(i)!) : q))
    }
    let def = shape(p, points, { ...old, up, tilt })
    if (p.reverse) {
      // Al revés, la derecha pasa a ser la izquierda. Una cerrada sigue empezando en el mismo punto
      const turn = <T>(l: readonly T[]) => (def.closed ? [l[0], ...l.slice(1).reverse()] : l.toReversed()), back = def.tilt
      def = { ...def, points: turn(def.points), ...(Array.isArray(def.up?.[0]) ? { up: turn(def.up as readonly Vec3[]) } : {}), ...(back !== undefined ? { tilt: Array.isArray(back) ? turn(back).map((a) => -a) : -(back as number) } : {}) }
    }
    tx.update(o.id, { curve: def })
    tx.focus(o.id)
    return { id: o.id, ...measureCurve(tx.state, tx.obj(o.id)) }
  },
})
