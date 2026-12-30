// Operaciones de edición de malla. Trabajan en el espacio local del objeto y sobre su malla base
// (los modificadores se aplican después, al evaluarla).

import { type Vec3, boxCenter, m4, v3, rv, r3, sig } from "../math/vec.ts"
import * as edit from "../mesh/edit.ts"
import { capped } from "../mesh/rings.ts"
import { type ThickAsk, thickOf } from "../mesh/thickplan.ts"
import { thicken } from "../mesh/thick.ts"
import { fuse } from "../mesh/heal.ts"
import { dropSlivers, dropTwins } from "../mesh/cleanup.ts"
import { peel, stitch } from "../mesh/double.ts"
import { type Inset, type InsetOpts, insetFaces } from "../mesh/inset.ts"
import { agreeSides, flipFaces } from "../mesh/sides.ts"
import { mayOverlap } from "../mesh/boolean.ts"
import type { Near } from "../mesh/tangle.ts"
import type { Shift, PullAsk } from "../mesh/fine.ts"
import { neighbours, spread, starOf } from "../mesh/around.ts"
import { part as someFaces } from "../mesh/pieces.ts"
import { evenTriangles, pairUp } from "../mesh/pairs.ts"
import { DIRECTIONS, selectEdges } from "../mesh/select.ts"
import { type PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { evaluatedMesh, worldCurve, worldMatrix } from "../core/doc.ts"
import { selecting } from "../core/live.ts"
import { Probe } from "../query/probe.ts"
import { softened } from "../mesh/soft.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { SIDES } from "../core/anchor.ts"
import { KultureError } from "../core/errors.ts"
import { boxOf, crossingsOf, meshInfo, painting, pick, placesOf, pickAny, tellThin, tellTight, pickEdges, putPieces, selectionFocus, slotFor } from "./util.ts"
import { lazily } from "../core/lazy.ts"

const tangle = lazily(import.meta.url)<typeof import("../mesh/tangle.ts")>("../mesh/tangle.ts")
const fine = lazily(import.meta.url)<typeof import("../mesh/fine.ts")>("../mesh/fine.ts")
const fillLater = lazily(import.meta.url)<typeof import("../mesh/fill.ts")>("../mesh/fill.ts")
const knife = lazily(import.meta.url)<typeof import("../mesh/knife.ts")>("../mesh/knife.ts")

const target = S.ref("Objeto de malla.")

/** Lo que se extruye puede quedar pegado a otra cara, o meterse por ella: se dice. */
function tellWalls(tx: Tx, id: string, mesh: PolyMesh, wall: string, clean: boolean): void {
  const t = crossingsOf(mesh, wall)
  if (t?.doubled) tx.warnings.push(`mesh.extrude: las paredes nuevas de "${id}" quedan pegadas encima de otras caras (${sig(t.doubled)} m² dos veces): se ven a rayas. ${clean ? "Con clean: true se quitan las dos." : "mesh.repair las quita."}`)
  if (t?.spots.length) tx.warnings.push(`mesh.extrude: lo que ha salido atraviesa "${id}" ${placesOf(t.spots)}. Si es lo que buscas, mesh.repair { fuse: true } lo funde.`)
}

/** De esos puntos, los que no están en ningún borde abierto. */
function spikesOf(m: PolyMesh, points: Iterable<number>): number {
  const rim = new Set<number>()
  for (const [k, f] of m.edges()) if (f.length === 1) (rim.add(Math.floor(k / m.nv)), rim.add(k % m.nv))
  return [...points].filter((v) => !rim.has(v)).length
}

defineOp({
  name: "mesh.extrude",
  label: "Extruir",
  summary:
    "Saca caras hacia fuera (o las hunde con distancia negativa) creando paredes. mode region: como un bloque; individual: cada cara por separado. `scale` estrecha o ensancha lo extruido. Las paredes nuevas quedan en la región `<tag>.side`; las caras extruidas conservan su región, así que se puede encadenar. Con `steps`, en varios tramos que giran (`rotate`) y se estrechan poco a poco: un cuerno, una pata, un pitorro. Con `edges`, cada arista deja detrás una cara (un ala, un faldón, seguir un borde); con `points`, cada punto sale en pico.",
  params: {
    target,
    faces: S.faces("Caras a extruir."),
    edges: S.edges("O aristas: en un borde abierto, sigue la superficie hacia fuera; en medio, sale una aleta."),
    points: S.points("O puntos: la esquina se abre `width` y sale en pico."),
    distance: S.num("Distancia en metros (negativa hunde)."),
    direction: S.vec3("Dirección fija en vez de la normal.", { optional: true }),
    mode: S.enum(["region", "individual"], "Juntas o cada una por su cuenta.", { default: "region" }),
    scale: S.num("Escala de lo extruido respecto a su centro (0.8 lo estrecha; 0, en punta). De puntos, 0 si no se dice.", { optional: true, min: 0 }),
    rotate: S.vec3("Grados que ha girado al llegar al final, [x, y, z], repartidos entre los tramos.", { optional: true }),
    steps: S.int("En cuántos tramos. Con `rotate`, uno cada 15° si no se dice.", { optional: true, min: 1, max: 500 }),
    width: S.num("Con `points`: a cuánto del punto empieza el pico, por sus aristas.", { optional: true, min: 1e-6 }),
    clean: S.bool("Sin paredes de sobra: donde la pared queda en el mismo plano que la cara de al lado, esa cara se alarga y no se añade ninguna línea; hundida a ras de otra cara, el lado se abre (sin esto quedan las dos, pegadas y a rayas).", { default: false }),
    material: S.mat("Material de las paredes nuevas.", { optional: true }),
    tag: S.str("Nombre para las paredes nuevas.", { default: "extrude" }),
  },
  examples: [{ target: "torso", faces: "top", distance: 0.12, scale: 0.7, tag: "cuello" }, { target: "cabeza", faces: { near: [0.1, 0, 0.3] }, distance: 0.4, rotate: [0, 70, 0], scale: 0.1, steps: 12, tag: "cuerno" }, { target: "falda", edges: "boundary", distance: 0.05 }, { target: "maza", points: "sharp", distance: 0.06, width: 0.03 }],
  run(tx, p) {
    const o = tx.meshObj(p.target), sel = pickAny(o, p), focus = boxOf(o.mesh, sel.points)
    let width: number | undefined, steps = 1
    const mesh = painting(tx, o.id, p.material, p.tag, "side", (tag) => { const r = fine().extruded(o.mesh, sel.what === "faces" ? { faces: sel.faces! } : { [sel.what]: sel[sel.what] }, { ...p, tag, smooth: o.smooth } as PullAsk); width = r.width; steps = r.steps; return r.mesh })
    if (width !== undefined && width < p.width) tx.warnings.push(`mesh.extrude en "${o.id}": hay puntos vecinos a menos de ${rv([2 * p.width, 0, 0])[0]} m; para que sus picos no se toquen, la base se queda en ${Number(width.toPrecision(3))}.`)
    if (!mesh.nf) throw new KultureError("empty_result", `Hundir eso ${sig(Math.abs(p.distance))} m se lleva por delante "${o.id}" entero: no queda nada.`, { path: "distance", hint: "Hunde menos que lo que mide la pieza, o bórrala con object.delete." })
    if (p.clean && o.mesh.volume() > 0 && mesh.volume() < 0) throw new KultureError("bad_params", `Hundir eso ${sig(Math.abs(p.distance))} m pasa de largo: "${o.id}" sale del revés por el otro lado.`, { path: "distance", received: p.distance, hint: "Hunde menos que lo que mide la pieza." })
    tellWalls(tx, o.id, mesh, `${p.tag}.side`, sel.what === "faces" && !p.clean)
    const spared = sel.what === "points" ? sel.count - spikesOf(o.mesh, sel.points!) : 0
    if (spared) tx.warnings.push(`mesh.extrude: ${spared} de esos puntos ${spared > 1 ? "están" : "está"} en el borde de la lámina y se ${spared > 1 ? "quedan" : "queda"} como estaba: ahí no hay cara de la que sacar un pico.`)
    tx.setMesh(o.id, mesh)
    // Lo que ha salido, donde ha quedado
    if (sel.what === "faces" && !p.clean) selectionFocus(tx, { ...o, mesh }, sel.faces!)
    else tx.focus(tx.toWorld(o.id, boxCenter(focus)))
    const walls = Object.keys(mesh.regionCounts()).includes(`${p.tag}.side`)
    return { id: o.id, extruded: sel.count - spared, ...(sel.what === "faces" ? {} : { what: sel.what }), ...(steps > 1 ? { steps } : {}), ...(walls ? { newRegion: `${p.tag}.side` } : {}), ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.inset",
  label: "Insertar caras",
  summary:
    "Crea un marco dentro de las caras, dejando la cara interior más pequeña. `depth` negativo la hunde (paneles, ventanas, cuencas). El marco queda en la región `<tag>.rim`.",
  params: {
    target,
    faces: S.faces("Caras donde insertar."),
    amount: S.num("Ancho del marco en metros. Donde no quepa, el que cabe (y se avisa).", { min: 0 }),
    depth: S.num("Cuánto se hunde (negativo) o sale (positivo) la cara interior.", { default: 0 }),
    mode: S.enum(["individual", "region"], "Un marco por cara o uno alrededor del conjunto.", { default: "individual" }),
    material: S.mat("Material del marco.", { optional: true }),
    tag: S.str("Nombre para el marco.", { default: "inset" }),
  },
  examples: [{ target: "peto", faces: "front", amount: 0.03, depth: -0.01, tag: "panel" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mask = pick(o, p.faces)
    let r!: Inset
    const mesh = painting(tx, o.id, p.material, p.tag, "rim", (tag) => (r = insetFaces(o.mesh, mask, { ...p, tag, smooth: o.smooth } as InsetOpts)).mesh)
    if (r.tight === r.of) throw new KultureError("bad_params", r.inner ? `Un marco de ${p.amount} m no cabe: con más de ${sig(r.most)}, las líneas que parten esa zona por dentro se cruzarían.` : `Un marco de ${p.amount} m no cabe: ${r.of > 1 ? "en la cara más grande de esas" : "ahí"} se juntan sus lados con ${sig(r.most)}.`, { path: "amount", received: p.amount, hint: r.inner ? "Baja `amount`. A veces basta con quitar antes esas líneas: mesh.dissolve { edges: { and: [{ of: <la zona> }, { not: { boundaryOf: <la zona> } }] } }." : "Baja `amount`.", example: { op: "mesh.inset", target: o.id, faces: p.faces, amount: sig(r.most * 0.5) } })
    tellTight(tx, o.id, "mesh.inset", r)
    // Un panel hundido puede salir por detrás o cruzarse con el de la cara de al lado
    if (p.depth) { const t = crossingsOf(mesh, `${p.tag}.rim`); if (t?.spots.length) tx.warnings.push(`mesh.inset: lo hundido atraviesa "${o.id}" ${placesOf(t.spots)}: hunde menos (\`depth\`) o deja más marco (\`amount\`).`) }
    tx.setMesh(o.id, mesh)
    selectionFocus(tx, o, mask)
    return { id: o.id, inset: edit.countMask(mask), newRegion: `${p.tag}.rim`, ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.subdivide",
  label: "Subdividir",
  summary:
    "Parte cada cara en quads y redondea la forma (Catmull-Clark). `simple: true` solo divide sin redondear. Para que sea reversible, usa el modificador subdivision en su lugar.",
  params: {
    target,
    levels: S.int("Niveles (cada uno multiplica las caras por 4).", { default: 1, min: 1, max: 6 }),
    simple: S.bool("Dividir sin redondear.", { default: false }),
  },
  examples: [{ target: "cabeza", levels: 2 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const predicted = o.mesh.FV.length * 4 ** (p.levels - 1)
    if (predicted > 4_000_000)
      throw new KultureError("too_heavy", `Subdividir "${o.id}" a nivel ${p.levels} daría unas ${Math.round(predicted / 1e6)} millones de caras.`, { hint: "Baja `levels`." })
    const mesh = edit.subdivide(o.mesh, p.levels, p.simple)
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...meshInfo(mesh) }
  },
})

/** Una dirección escrita como sea: "+z", "z", "top" o [x, y, z]. */
function wayOf(v: unknown, path: string): Vec3 {
  const side = typeof v === "string" ? SIDES[v] : undefined, d = side ? [0, 1, 2].map((k) => (k === side[0] ? side[1] : 0)) : typeof v === "string" ? DIRECTIONS[/^[xyz]$/.test(v) ? `+${v}` : v] : v
  if (!Array.isArray(d) || d.length !== 3 || !d.every((x) => typeof x === "number" && Number.isFinite(x)) || !(v3.len(d as unknown as Vec3) > 0)) throw new KultureError("bad_params", `\`${path}\` es una dirección: "+z", "-y", "top"… o un vector [x, y, z].`, { path, received: v })
  return v3.norm(d as unknown as Vec3)
}

defineOp({
  name: "mesh.slice",
  label: "Cortar por plano",
  summary:
    "Añade anillos de aristas cortando la malla con planos perpendiculares a un eje, en las posiciones `at` (coordenadas locales), o con uno inclinado (`normal` y `point`). Para seguir una forma curva, mesh.loopcut; para una línea a mano, mesh.knife. Con `clear` borra un lado del corte y con `cap` lo tapa; con `split`, los dos lados quedan en dos objetos, cada uno tapado.",
  params: {
    target,
    axis: S.axis("Eje perpendicular al plano de corte.", { optional: true }),
    at: S.any("Posición del corte a lo largo del eje: un número o una lista de números.", { optional: true }),
    normal: S.any('En vez de un eje, hacia dónde mira el plano: [x, y, z]. Con `point`, por dónde pasa (por defecto, el centro de la pieza).', { optional: true }),
    point: S.vec3("Un punto del plano, en coordenadas del objeto.", { optional: true }),
    faces: S.faces("Limitar el corte a estas caras."),
    clear: S.enum(["above", "below"], "Borra lo que queda por encima o por debajo del corte.", { optional: true }),
    cap: S.bool("Tapa el hueco al borrar un lado.", { default: false }),
    split: S.bool("Parte la pieza en dos: este objeto se queda con lo de debajo del corte y sale otro con lo de encima.", { default: false }),
    name: S.str("split: nombre de la otra mitad.", { optional: true }),
  },
  ahead: { home: import.meta.url, leaves: "shape", worth: (p, faces) => faces > 15_000 && !p.split },
  examples: [{ target: "torso", axis: "z", at: [-0.2, 0, 0.2] }, { target: "casco", axis: "z", at: 0, clear: "below", cap: true }, { target: "pan", normal: [1, 0, 0.6], point: [0.05, 0, 0], split: true, name: "rebanada" }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target), b = o.mesh.bbox(), tilted = p.normal !== undefined
    if (tilted ? p.axis !== undefined || p.at !== undefined : p.axis === undefined || p.at === undefined)
      throw new KultureError("bad_params", tilted ? "O un eje (`axis` y `at`) o un plano inclinado (`normal` y `point`), no los dos." : "Di por dónde: `axis` y `at` (un eje y a qué altura) o `normal` y `point` (un plano inclinado).", { path: tilted ? "axis" : "at", example: { op: "mesh.slice", target: o.id, axis: "z", at: 0 } })
    if (!tilted && p.point) throw new KultureError("bad_params", "`point` va con `normal`; con `axis`, la altura es `at`.", { path: "point" })
    if (p.split && (p.clear || p.faces)) throw new KultureError("bad_params", "`split` se queda con los dos lados enteros: no va con `clear` ni con `faces`.", { path: "split" })
    if (p.name !== undefined && !p.split) throw new KultureError("bad_params", "`name` es de `split`, que saca otro objeto.", { path: "name" })
    const normal: Vec3 = tilted ? wayOf(p.normal, "normal") : ([0, 1, 2].map((k) => +(k === p.axis)) as Vec3), middle = boxCenter(b)
    const positions: number[] = tilted ? [v3.dot(p.point ?? middle, normal)] : Array.isArray(p.at) ? p.at : [p.at]
    if (!positions.length || positions.some((n) => typeof n !== "number" || !Number.isFinite(n)))
      throw new KultureError("bad_params", "`at` debe ser un número o una lista de números.", { path: "at", received: p.at })
    if ((p.clear || p.split) && positions.length > 1) throw new KultureError("bad_params", `Con \`${p.split ? "split" : "clear"}\` solo se admite un corte.`, { path: "at" })
    let low = Infinity, high = -Infinity
    for (let v = 0; v < o.mesh.nv; v++) { const h = v3.dot(o.mesh.vert(v), normal); low = Math.min(low, h); high = Math.max(high, h) }
    const outside = positions.filter((n) => n <= low + 1e-9 || n >= high - 1e-9)
    // Lo más corriente es haber dicho el punto en el mundo
    const inside = tilted && p.point ? m4.point(m4.invert(worldMatrix(tx.state, o)), p.point) : null, meant = inside && v3.dot(inside, normal)
    if (outside.length === positions.length)
      throw new KultureError("no_effect", tilted ? `Ese plano no toca la malla: pasa a ${r3(Math.max(low - positions[0], positions[0] - high))} m de ella.` : `Ningún corte toca la malla: en ese eje va de ${r3(low)} a ${r3(high)} (coordenadas locales).`, { received: p.at ?? p.point, ...(meant !== null && meant > low && meant < high ? { hint: `\`point\` va en coordenadas del objeto. Si lo has dicho en las del mundo, en las suyas es ${JSON.stringify(rv(inside!))}.` } : {}) })
    const before = o.mesh.nf, cut = (clear?: "above" | "below"): PolyMesh => positions.reduce((mesh, pos) => {
      const mask = p.faces ? pick({ ...o, mesh }, p.faces) : undefined, from: number[] = []
      return softened(edit.slicePlane(mesh, v3.scale(normal, pos), normal, { mask, clear: clear ?? p.clear, cap: (!!clear || p.cap) && capped, from }), (f) => (from[f] >= 0 ? { mesh, face: from[f] } : null), o.smooth)
    }, o.mesh)
    const focus = tilted ? v3.add(middle, v3.scale(normal, positions[0] - v3.dot(middle, normal))) : ([0, 1, 2].map((k) => (k === p.axis ? positions[0] : middle[k])) as Vec3)
    if (p.split) {
      const solid = !o.mesh.edges().tally.open, [mine, other] = [cut("above"), cut("below")], [other1] = putPieces(tx, o.id, [other], p.name ?? `${o.id}.corte`)
      tx.setMesh(o.id, mine)
      tx.focus(tx.toWorld(o.id, focus))
      return { id: o.id, pieces: [o.id, other1], ...(solid ? { volumes: [sig(mine.volume()), sig(other.volume())] } : {}), capRegion: "slice.cap", ...meshInfo(mine) }
    }
    // Las caras que se eligen pueden depender de algo más que la malla
    const mesh = p.faces ? cut() : memo("corte", { mesh: o.mesh, positions, normal, clear: p.clear, cap: p.cap, smooth: o.smooth }, () => cut())
    tx.setMesh(o.id, mesh)
    tx.focus(tx.toWorld(o.id, focus))
    if (given.has("cap") && p.cap && !p.clear) tx.warnings.push("mesh.slice: `cap` solo tapa cuando se borra un lado (`clear`) o se parte en dos (`split`).")
    return { id: o.id, cuts: positions.length - outside.length, facesAdded: mesh.nf - before, ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.knife",
  label: "Cuchilla",
  summary:
    "Corta la malla a mano, de punto a punto: la línea va recta por la superficie de uno a otro, dobla las esquinas y pasa por los vértices que le caigan cerca. Con `facing`, los puntos se proyectan desde ese lado; con `through`, corta también lo de detrás. Cerrada, lo de dentro queda en la región `tag` para extruirlo o pintarlo. Con `gap`, el corte se abre: una raja, una costura. Para un dibujo o un texto, mesh.imprint; para un plano entero, mesh.slice.",
  params: {
    target,
    path: S.any('Por dónde: puntos en coordenadas del objeto, [[x, y, z], …] (cada uno va al sitio de la superficie que tenga más cerca), o una curva de la escena, { curve: "corte" }.'),
    closed: S.bool("Del último punto se vuelve al primero.", { default: false }),
    facing: S.any('Desde dónde se mira: "-y" (el frente), "+z"… o [x, y, z]. Los puntos caen en lo primero que se ve desde ahí.', { optional: true }),
    through: S.bool("Con `facing`: corta todo lo que haya detrás de la línea, y no solo lo primero.", { default: false }),
    snap: S.num("A cuántos metros de un vértice o de una arista se engancha a ellos.", { optional: true, min: 0 }),
    tag: S.str("Cerrada: región para lo de dentro.", { optional: true }),
    gap: S.num("Abre el corte esos metros.", { optional: true, min: 0 }),
  },
  examples: [{ target: "caja", path: [[-0.2, -0.5, 0.5], [0, -0.5, 0.1], [0.5, 0, 0]] }, { target: "calabaza", path: [[-0.06, -0.2, 0.1], [0.06, -0.2, 0.1], [0, -0.2, 0.18]], closed: true, facing: "-y", tag: "ojo" }, { target: "saco", path: [[0, -0.2, 0.3], [0.02, -0.2, 0.15]], gap: 0.01 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    let path: Vec3[], closed: boolean = p.closed
    if (p.path && typeof p.path === "object" && "curve" in p.path) {
      const c = tx.obj(p.path.curve), w = worldCurve(tx.state, c), back = m4.invert(worldMatrix(tx.state, o))
      closed ||= w.closed
      path = w.route.points.map((q) => m4.point(back, q))
    } else path = p.path
    if (!Array.isArray(path) || path.length < (closed ? 3 : 2) || !path.every((q) => Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number" && Number.isFinite(x)))) throw new KultureError("bad_params", `\`path\` son ${closed ? "tres" : "dos"} puntos o más: [[x, y, z], …], en coordenadas del objeto.`, { path: "path", received: p.path })
    if (p.through && p.facing === undefined) throw new KultureError("bad_params", "`through` necesita `facing`: desde dónde se mira para cortar lo de detrás.", { path: "facing" })
    if (p.tag !== undefined && !closed) throw new KultureError("bad_params", "`tag` es para lo que encierra una línea cerrada: pon closed: true.", { path: "tag" })
    const facing = p.facing === undefined ? undefined : wayOf(p.facing, "facing"), r = p.through ? knife().cutThrough(o.mesh, path, facing!, { closed, snap: p.snap }) : knife().cutAlong(o.mesh, path, { closed, facing, snap: p.snap })
    if (!r.line.size) throw new KultureError("no_effect", "Todos esos puntos caen en el mismo sitio de la malla: no hay nada que cortar.", { path: "path" })
    let mesh = softened(r.mesh, (f) => ({ mesh: o.mesh, face: r.from[f] }), o.smooth), inside = 0
    if (closed) {
      const mask = within(mesh, r.line)
      inside = edit.countMask(mask)
      if (inside) mesh = edit.setRegion(mesh, mask, p.tag ?? "knife")
    }
    let opened: number | undefined
    if (p.gap) {
      const t = fine().rip(mesh, r.line)
      opened = t.added
      if (!t.added) tx.warnings.push("mesh.knife: el corte es de un solo tramo y sus dos puntas siguen unidas: no se puede abrir. Alárgalo hasta un borde o dale más puntos.")
      const whole = mesh
      mesh = apart(t.mesh, whole, r.line, p.gap / 2)
      tellGap(tx, "mesh.knife", o.id, mesh, whole, p.gap)
    }
    tx.setMesh(o.id, mesh)
    tx.focus(tx.toWorld(o.id, path[0]))
    return { id: o.id, cut: r.line.size, facesSplit: r.split, ...(closed ? (inside ? { newRegion: p.tag ?? "knife", inside } : {}) : {}), ...(opened === undefined ? {} : { opened }), ...meshInfo(mesh) }
  },
})
/** Las caras que encierra una línea cerrada: todo lo que queda separado del trozo más grande. */
function within(m: PolyMesh, line: ReadonlySet<number>): edit.FaceMask {
  const of = new Int32Array(m.nf).fill(-1), areas: number[] = [], near: number[][] = Array.from({ length: m.nf }, () => []), touch = new Set<number>()
  for (const [k, f] of m.edges()) if (f.length === 2) { if (line.has(k)) { touch.add(f[0]); touch.add(f[1]) } else { near[f[0]].push(f[1]); near[f[1]].push(f[0]) } }
  for (let seed = 0; seed < m.nf; seed++) if (of[seed] < 0) {
    const g = areas.length, queue = [seed]
    of[seed] = g
    let area = 0
    while (queue.length) { const f = queue.pop()!; area += m.faceArea(f); for (const h of near[f]) if (of[h] < 0) { of[h] = g; queue.push(h) } }
    areas.push(area)
  }
  // Solo cuentan los trozos que tocan la línea: una pieza suelta que ya estaba no está dentro de nada
  const beside = new Set([...touch].map((f) => of[f])), big = [...beside].reduce((a, b) => (areas[b] > areas[a] ? b : a), [...beside][0] ?? -1)
  return Uint8Array.from(of, (g) => +(beside.has(g) && g !== big))
}

const FALLOFF = ["smooth", "linear", "sphere", "sharp", "root", "constant"]

defineOp({
  name: "mesh.transform",
  label: "Mover puntos, aristas o caras",
  summary:
    "Mueve, gira o escala lo que se elija de una malla: `faces`, `edges` o `points` (uno solo, { near: [x, y, z] }, o los que digas). El pivote por defecto es el centro de la selección. Con `soft`, lo de alrededor va detrás y cada vez menos; con `mirror`, lo mismo al otro lado. Es la herramienta para dar forma: estrechar una cintura, inclinar una cara, alargar un extremo, sacar una nariz.",
  params: {
    target,
    faces: S.faces("Caras a transformar (por defecto, todas)."),
    edges: S.edges("O aristas: { near: [x, y, z] }, { loop: … }, \"boundary\"… (help { topic: \"edges\" })."),
    points: S.points("O puntos: { near: [x, y, z] } el más cercano, { farthest: \"+z\" }, { where: \"z > 0.4\" }… (help { topic: \"points\" })."),
    move: S.vec3("Desplazamiento local [x, y, z].", { optional: true }),
    to: S.vec3("O a dónde va el pivote, en coordenadas del objeto: con un punto solo, ese punto acaba justo ahí.", { optional: true }),
    push: S.num("Metros hacia fuera, cada punto por donde mira la superficie (negativo, hacia dentro): engorda o adelgaza lo elegido.", { optional: true }),
    rotate: S.vec3("Giro en grados [x, y, z] alrededor del pivote.", { optional: true }),
    scale: S.vec3("Escala (un número o [x, y, z]) respecto al pivote. Un cero aplana en ese eje.", { optional: true }),
    pivot: S.any('Pivote: "center" (centro de la selección), "origin" (origen del objeto) o un punto [x, y, z].', { default: "center" }),
    soft: S.num("Caída suave: hasta a cuántos metros de lo elegido se arrastra lo demás, cada vez menos.", { optional: true, min: 0 }),
    falloff: S.enum(FALLOFF, "Cómo mengua con la distancia: smooth (una colina), linear (un cono), sphere (una cúpula), sharp (un pico), root, constant.", { default: "smooth" }),
    through: S.bool("Que la caída alcance también lo que está cerca sin estar unido por la superficie (el otro labio, el dedo de al lado).", { default: false }),
    mirror: S.axis("Hace lo mismo, reflejado, en los puntos del otro lado de ese eje.", { optional: true }),
    glide: S.bool("Los puntos se mueven sin salirse de la superficie que había: se recolocan y la forma no cambia.", { default: false }),
  },
  examples: [{ target: "torso", faces: "top", scale: [1.3, 1.1, 1], move: [0, 0, 0.05] }, { target: "cara", points: { near: [0, -0.1, 0.02] }, move: [0, -0.02, 0], soft: 0.03 }, { target: "copa", edges: { boundaryOf: "top" }, scale: 1.2, soft: 0.05 }, { target: "alas", points: { near: [0.3, 0, 0.1] }, to: [0.5, 0.1, 0.2], soft: 0.15, mirror: "x" }],
  run(tx, p, given) {
    if (!p.move && !p.rotate && !p.scale && !p.to && !p.push)
      throw new KultureError("bad_params", "Indica al menos uno de: move, to, push, rotate, scale.", { example: { op: "mesh.transform", target: p.target, faces: "top", scale: 0.8 } })
    if (p.move && p.to) throw new KultureError("bad_params", "O `move` (cuánto) o `to` (a dónde), no los dos.", { path: "to" })
    for (const k of ["falloff", "through"]) if (given.has(k) && !p.soft) throw new KultureError("bad_params", `\`${k}\` es de la caída suave: di también hasta dónde llega, con \`soft\`.`, { path: k })
    const o = tx.meshObj(p.target), sel = pickAny(o, p), m = o.mesh, box = boxOf(m, sel.points)
    let pivot: Vec3
    if (p.pivot === "center") pivot = boxCenter(box)
    else if (p.pivot === "origin") pivot = [0, 0, 0]
    else if (Array.isArray(p.pivot) && p.pivot.length === 3 && p.pivot.every((n: unknown) => typeof n === "number")) pivot = p.pivot as Vec3
    else throw new KultureError("bad_params", '`pivot` debe ser "center", "origin" o un punto [x, y, z].', { path: "pivot", received: p.pivot })
    const how = { move: p.to ? v3.sub(p.to, pivot) : p.move, rotate: p.rotate, scale: p.scale, push: p.push, pivot }, weigh = (set: Iterable<number>): Float64Array => fine().weightsOf(m, set, p.soft, p.falloff, p.through)
    let weights = weigh(sel.points), mesh = fine().shift(m, weights, how), twins: number | undefined
    if (p.mirror !== undefined) {
      const other = mirrored(m, sel.points, p.mirror)
      twins = other.found
      if (!other.set.size) throw new KultureError("no_effect", `Al otro lado del eje ${"xyz"[p.mirror]} no hay ningún punto en el sitio reflejado de los elegidos.`, { path: "mirror", hint: "La malla no es simétrica respecto a su origen en ese eje: muévela con mesh.transform o hazla simétrica con mesh.mirror." })
      if (other.found < sel.points.size) tx.warnings.push(`mesh.transform: ${sel.points.size - other.found} de los ${sel.points.size} puntos no tienen pareja al otro lado, y ahí no se ha hecho nada.`)
      mesh = bothSides(m, mesh, weights, weigh(other.set), how, p.mirror, [...sel.points].reduce((s, v) => s + m.P[v * 3 + p.mirror], 0) >= 0 ? 1 : -1)
    }
    if (p.glide) mesh = onto(m, mesh)
    tx.setMesh(o.id, mesh)
    const after = boxOf(mesh, sel.points)
    tx.focus(tx.toWorld(o.id, boxCenter(after)))
    const moved = weights.reduce((n, w) => n + +(w > 0), 0)
    return {
      id: o.id, [sel.what]: sel.count, ...(p.soft ? { softened: moved - sel.points.size } : {}), ...(twins === undefined ? {} : { mirrored: twins }),
      ...(sel.what === "points" && sel.count === 1 ? { at: rv(after.min) } : { selectionMin: rv(after.min), selectionMax: rv(after.max) }), ...meshInfo(mesh),
    }
  },
})

/** Los puntos que están en el sitio reflejado de otros. */
function mirrored(m: PolyMesh, picked: ReadonlySet<number>, axis: 0 | 1 | 2): { set: Set<number>; found: number } {
  const { min, max } = m.bbox(), tol = 1e-4 * (v3.dist(min, max) || 1), cell = (x: number): number => Math.round(x / (4 * tol)), at = new Map<string, number[]>(), set = new Set<number>()
  for (let v = 0; v < m.nv; v++) { const k = m.vert(v).map(cell).join(), l = at.get(k); if (l) l.push(v); else at.set(k, [v]) }
  let found = 0
  for (const v of picked) {
    const p = m.vert(v), c = (p[axis] = -p[axis], p.map(cell))
    let best = -1, least = tol
    for (let i = 0; i < 27; i++) for (const u of at.get([c[0] + (i % 3) - 1, c[1] + (Math.floor(i / 3) % 3) - 1, c[2] + Math.floor(i / 9) - 1].join()) ?? []) { const d = v3.dist(m.vert(u), p); if (d <= least) { least = d; best = u } }
    if (best >= 0) { set.add(best); found++ }
  }
  return { set, found }
}
/** Cada lado con lo suyo; lo del plano, sin salirse de él. */
function bothSides(m: PolyMesh, one: PolyMesh, w1: Float64Array, w2: Float64Array, how: Shift, axis: 0 | 1 | 2, side: number): PolyMesh {
  const two = fine().shift(m, w2, how, axis), P = m.P.slice(), { min, max } = m.bbox(), flat = 1e-6 * (v3.dist(min, max) || 1)
  for (let v = 0; v < m.nv; v++) {
    const x = m.P[v * 3 + axis] * side, from = Math.abs(x) <= flat ? (w1[v] >= w2[v] ? one : two) : x > 0 ? one : two
    for (let k = 0; k < 3; k++) P[v * 3 + k] = from.P[v * 3 + k]
    if (Math.abs(x) <= flat) P[v * 3 + axis] = m.P[v * 3 + axis]
  }
  return m.withPositions(P)
}
/** Los puntos movidos, de vuelta a la superficie de antes. */
function onto(was: PolyMesh, now: PolyMesh): PolyMesh {
  // Cada punto estaba en la superficie: lo más cercano no puede quedar más lejos de lo que se ha movido, y basta con las caras que haya ahí
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], P = now.P.slice()
  let far = 0
  for (let v = 0; v < now.nv; v++) {
    const d = Math.hypot(P[v * 3] - was.P[v * 3], P[v * 3 + 1] - was.P[v * 3 + 1], P[v * 3 + 2] - was.P[v * 3 + 2])
    if (!d) continue
    far = Math.max(far, d)
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[v * 3 + k]); hi[k] = Math.max(hi[k], P[v * 3 + k]) }
  }
  if (!far) return now
  const around: number[] = []
  for (let f = 0; f < was.nf; f++) {
    let out = false
    for (let k = 0; k < 3 && !out; k++) { let a = Infinity, b = -Infinity; for (let c = was.FO[f]; c < was.FO[f + 1]; c++) { const x = was.P[was.FV[c] * 3 + k]; if (x < a) a = x; if (x > b) b = x } out = b < lo[k] - far || a > hi[k] + far }
    if (!out) around.push(f)
  }
  const { positions, normals } = trianglesOf(around.length === was.nf ? was : someFaces(was, around), 0), skin = new Probe(positions, normals)
  for (let v = 0; v < now.nv; v++) if (P[v * 3] !== was.P[v * 3] || P[v * 3 + 1] !== was.P[v * 3 + 1] || P[v * 3 + 2] !== was.P[v * 3 + 2]) { const hit = skin.nearest(now.vert(v)); if (hit) P.set(hit.point, v * 3) }
  return now.withPositions(P)
}

defineOp({
  name: "mesh.slide",
  label: "Deslizar por la malla",
  summary:
    "Desliza puntos o anillos de aristas por la propia malla: cada punto va por la arista suya que mejor apunte hacia `toward`, así que la forma no cambia y solo se recoloca la línea. Para acercar un anillo a un canto (queda más vivo al subdividir), mover una costura o igualar cuadros.",
  params: {
    target,
    edges: S.edges("Aristas que se deslizan; un anillo entero, { loop: { near: [x, y, z] } }."),
    points: S.points("O puntos sueltos."),
    toward: S.any('Hacia dónde: una dirección ("+z", [0, 0, 1]) o un sitio, { at: [x, y, z] }.'),
    by: S.num("Qué parte del camino hasta el punto siguiente, de 0 a 1.", { optional: true, min: 0, max: 1 }),
    distance: S.num("O cuántos metros; quien no los tenga, llega hasta su punto siguiente.", { optional: true, min: 0 }),
  },
  examples: [{ target: "vaso", edges: { loop: { near: [0.04, 0, 0.05] } }, toward: "+z", distance: 0.01 }, { target: "cara", points: { near: [0.03, -0.08, 0.1] }, toward: { at: [0, -0.1, 0.1] }, by: 0.4 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    if ((p.by === undefined) === (p.distance === undefined)) throw new KultureError("bad_params", "Di cuánto: `by` (de 0 a 1, qué parte del camino) o `distance` (metros).", { path: "by" })
    if (p.edges === undefined && p.points === undefined) throw new KultureError("bad_params", "Di qué se desliza: `edges` o `points`.", { path: "edges" })
    const sel = pickAny(o, p), spot = p.toward && typeof p.toward === "object" && !Array.isArray(p.toward) ? p.toward.at : undefined, way = typeof p.toward === "string" ? DIRECTIONS[p.toward] : p.toward
    if (!(Array.isArray(spot ?? way) && (spot ?? way).length === 3 && (spot ?? way).every((x: unknown) => typeof x === "number"))) throw new KultureError("bad_params", '`toward` es una dirección ("+z" o [x, y, z]) o un sitio, { at: [x, y, z] }.', { path: "toward", received: p.toward })
    const r = fine().slide(o.mesh, sel.points, (q) => (spot ? v3.sub(spot, q) : way), { by: p.by, distance: p.distance, along: sel.edges })
    if (!r.moved) throw new KultureError("no_effect", "Ninguno de esos puntos tiene una arista que vaya hacia ahí.", { path: "toward", hint: "Prueba con otra dirección, o mira cuáles son con look { highlight: { object, edges } }." })
    if (r.moved < sel.points.size) tx.warnings.push(`mesh.slide: ${sel.points.size - r.moved} de los ${sel.points.size} puntos no tienen ninguna arista hacia ahí y se han quedado donde estaban.`)
    if (r.short) tx.warnings.push(`mesh.slide: ${r.short} ha${r.short > 1 ? "n" : ""} llegado al punto siguiente antes de los ${p.distance} m, y ahí se queda${r.short > 1 ? "n" : ""}. Para juntarlos, mesh.weld.`)
    tx.setMesh(o.id, r.mesh)
    tx.focus(tx.toWorld(o.id, boxCenter(boxOf(r.mesh, sel.points))))
    return { id: o.id, moved: r.moved, ...meshInfo(r.mesh) }
  },
})

defineOp({
  name: "mesh.rip",
  label: "Separar por aristas",
  summary: "Corta la malla por unas aristas: cada orilla se queda con las suyas y se pueden abrir (una costura, una boca, una grieta, una solapa). Con `faces`, suelta esas caras de las de al lado sin quitarlas. Para sacarlas a otro objeto, mesh.separate.",
  params: { target, edges: S.edges("Aristas por las que se separa: { path: [[x, y, z], …] }, { loop: … }, { boundaryOf: … }."), faces: S.faces("O caras que se sueltan de sus vecinas."), gap: S.num("Cuánto se apartan las dos orillas, en metros.", { default: 0, min: 0 }) },
  examples: [{ target: "manga", edges: { path: [[0.1, -0.05, 0], [0.1, -0.05, 0.2]] }, gap: 0.01 }, { target: "caja", faces: "top" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    if ((p.edges === undefined) === (p.faces === undefined)) throw new KultureError("bad_params", "Di por dónde: `edges` (unas aristas) o `faces` (unas caras que se sueltan).", { path: "edges" })
    const keys = p.edges !== undefined ? pickEdges(o, p.edges) : (pick(o, p.faces), selecting(o, () => selectEdges(o.mesh, { boundaryOf: p.faces }))), r = fine().rip(o.mesh, keys)
    if (!r.added) throw new KultureError("no_effect", "Por esas aristas no se separa nada: ya son un borde, o es una sola y sus dos puntas siguen unidas por los lados.", { hint: "Dale al menos dos aristas seguidas." })
    const mesh = p.gap > 0 ? apart(r.mesh, o.mesh, keys, p.gap / 2) : r.mesh
    if (p.gap > 0) tellGap(tx, "mesh.rip", o.id, mesh, o.mesh, p.gap)
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, edges: keys.size, added: r.added, openEdges: mesh.edges().tally.open, ...meshInfo(mesh) }
  },
})
/**
 * Aparta las orillas de un corte: cada vértice, hacia el centro de las caras que se ha quedado. Si se abre más de lo que miden esas caras, las de detrás van
 * con él, cada vez menos y sin salirse de la superficie: si no, la orilla les pasaría por encima.
 */
function apart(m: PolyMesh, was: PolyMesh, keys: ReadonlySet<number>, by: number): PolyMesh {
  const P = m.P.slice(), at = new Set<number>(), D = new Map<number, Vec3>()
  for (const k of keys) for (const v of was.edgeFromKey(k)) at.add(v)
  const edges = m.edges(), open = new Set<number>()
  for (const [k, f] of edges) if (f.length === 1) for (const v of m.edgeFromKey(k)) open.add(v)
  for (let f = 0; f < m.nf; f++) for (const v of m.face(f)) if (open.has(v) && (v >= was.nv || at.has(v))) { const n = m.faceNormal(f), d = v3.sub(m.faceCenter(f), m.vert(v)); D.set(v, v3.add(D.get(v) ?? [0, 0, 0], v3.scale(v3.norm(v3.sub(d, v3.scale(n, v3.dot(d, n)))), m.faceArea(f)))) }
  // Las puntas del corte, que siguen siendo un solo punto, no se mueven
  const count = new Map<string, number>(), key = (v: number): string => m.vert(v).join(), moves = new Map<number, Vec3>()
  for (const v of D.keys()) count.set(key(v), (count.get(key(v)) ?? 0) + 1)
  for (const [v, d] of D) if (count.get(key(v))! > 1) moves.set(v, v3.scale(v3.norm(d), by))
  for (const [v, d] of moves) P.set(v3.add(m.vert(v), d), v * 3)
  const s = starOf(m)
  let room = Infinity
  for (const v of moves.keys()) for (const u of neighbours(s, v)) if (!moves.has(u)) room = Math.min(room, v3.dist(m.vert(u), m.vert(v)))
  if (by <= 0.4 * room) return m.withPositions(P)
  const far = Math.max(3 * by, 2 * room), { d, back } = spread(m, moves.keys(), far), home = (v: number): number => { while (back[v] >= 0) v = back[v]; return v }
  for (let v = 0; v < m.nv; v++) if (d[v] > 0 && d[v] < far) { const t = 1 - d[v] / far, w = t * t * (3 - 2 * t); P.set(v3.add(m.vert(v), v3.scale(moves.get(home(v))!, w)), v * 3) }
  return onto(m, m.withPositions(P))
}
/** Una raja más ancha de lo que cabe se cruza: se dice. */
function tellGap(tx: Tx, op: string, id: string, m: PolyMesh, was: PolyMesh, gap: number): void {
  const mask = new Uint8Array(m.nf)
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f]; k < m.FO[f + 1] && !mask[f]; k++) { const v = m.FV[k]; if (v >= was.nv || m.P[v * 3] !== was.P[v * 3] || m.P[v * 3 + 1] !== was.P[v * 3 + 1] || m.P[v * 3 + 2] !== was.P[v * 3 + 2]) mask[f] = 1 }
  const t = tangle().tangleWith(m, mask, 20_000)
  if (t?.spots.length) tx.warnings.push(`${op}: abierta ${gap} m, "${id}" se cruza ${placesOf(t.spots)}. Baja \`gap\` o haz el corte más largo.`)
}

defineOp({
  name: "mesh.edgeturn",
  label: "Girar aristas",
  summary: "Gira aristas dentro de las dos caras que separan: la que las partía de un punto a otro las parte por los siguientes. Sirve para que las líneas de la malla sigan la forma, o para cambiar la diagonal de dos triángulos.",
  params: { target, edges: S.edges("Aristas que se giran.", { optional: false }), back: S.bool("Hacia el otro lado.", { default: false }) },
  examples: [{ target: "cara", edges: { near: [0.03, -0.08, 0.1] } }],
  run(tx, p) {
    const o = tx.meshObj(p.target), keys = pickEdges(o, p.edges), r = fine().turnEdges(o.mesh, keys, p.back)
    if (!r.turned) throw new KultureError("no_effect", "Ninguna de esas aristas se puede girar: son de un borde, o donde caerían ya hay otra.")
    if (r.turned < keys.size) tx.warnings.push(`mesh.edgeturn: ${keys.size - r.turned} de las ${keys.size} no se han girado: comparten cara con otra que sí, o donde caerían ya hay una.`)
    tx.setMesh(o.id, r.mesh)
    tx.focus(o.id)
    return { id: o.id, turned: r.turned, ...meshInfo(r.mesh) }
  },
})

defineOp({
  name: "mesh.merge",
  label: "Unir puntos",
  summary: "Une varios puntos en uno: en medio de todos, donde digas o, con `each`, cada grupo de puntos unidos por aristas en el suyo. Sirve para cerrar una punta, quitar una arista o acabar un anillo. Para soldar los que están casi encima, mesh.weld.",
  params: { target, points: S.points("Puntos que se unen."), edges: S.edges("O aristas: sus puntas se juntan."), at: S.vec3("Dónde queda el punto, en coordenadas del objeto (por defecto, en medio).", { optional: true }), each: S.bool("Cada grupo por separado, y no todos en uno.", { optional: true }) },
  examples: [{ target: "cuerno", points: { farthest: "+z", within: 0.01 } }, { target: "pieza", edges: { where: "length < 0.001" } }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    if (p.points === undefined && p.edges === undefined) throw new KultureError("bad_params", "Di qué se une: `points` o `edges`.", { path: "points" })
    // De unas aristas, lo natural es cerrar cada una
    const sel = pickAny(o, p), each = p.each ?? sel.what === "edges", groups = each ? fine().clumps(o.mesh, sel.points, sel.edges).filter((g) => g.length > 1) : [[...sel.points]]
    if (each && p.at) throw new KultureError("bad_params", "`at` es un solo sitio: con `each` cada grupo tiene el suyo.", { path: "at" })
    if (!groups.length || (groups.length === 1 && groups[0].length < 2)) throw new KultureError("no_effect", "Para unir hacen falta al menos dos puntos.", { hint: "Un punto solo se mueve con mesh.transform { points, to }." })
    const r = fine().mergePoints(o.mesh, groups, p.at)
    if (!r.mesh.nf) throw new KultureError("empty_result", `Uniendo todos esos puntos no queda ninguna cara de "${o.id}".`)
    tx.setMesh(o.id, r.mesh)
    tx.focus(o.id)
    const t = r.mesh.edges().tally
    if (t.crowded > o.mesh.edges().tally.crowded) tx.warnings.push(`mesh.merge: han quedado ${t.crowded} aristas con más de dos caras. Míralo con ask { what: "health" }.`)
    return { id: o.id, merged: r.merged, into: groups.length, ...meshInfo(r.mesh) }
  },
})

defineOp({
  name: "mesh.deform",
  label: "Deformar",
  summary:
    "Deformaciones de conjunto. taper: estrecha a lo largo del eje (start y end son la escala en cada extremo). twist: retuerce `angle` grados. bend: dobla el eje hacia `toward` formando un arco de `angle` grados. inflate: hincha `amount` metros. noise: irregularidad orgánica. spherify: redondea hacia esfera (factor 0 a 1). formula: lleva cada punto a donde digan tres fórmulas: enrollar una lámina con su relieve en un cono o un cilindro, ponerla sobre una onda, una espiral… Necesitan suficientes divisiones para verse bien.",
  params: {
    target,
    kind: S.enum(["taper", "twist", "bend", "inflate", "noise", "spherify", "formula"], "Tipo de deformación."),
    faces: S.faces("Limitar a estas caras."),
    axis: S.axis("Eje de la deformación (taper, twist, bend).", { default: 2 }),
    toward: S.axis("bend: hacia qué eje se dobla.", { default: 0 }),
    start: S.num("taper: escala en el extremo inferior del eje.", { default: 1, min: 0 }),
    end: S.num("taper: escala en el extremo superior del eje.", { default: 0.5, min: 0 }),
    angle: S.num("twist y bend: grados.", { default: 45 }),
    amount: S.num("inflate y noise: metros.", { default: 0.02 }),
    scale: S.num("noise: tamaño del grano en metros.", { default: 0.2, min: 1e-4 }),
    seed: S.int("noise: semilla (mismo número, mismo resultado).", { default: 1 }),
    factor: S.num("spherify: de 0 (nada) a 1 (esfera).", { default: 1, min: 0, max: 1 }),
    to: S.any("formula: a dónde va cada punto, [x, y, z]: tres fórmulas (o números) con x y z (metros del objeto), u v w (0 a 1 en su caja), nx ny nz (hacia dónde mira), i y lo de `with`. sin cos atan2 sqrt pow clamp lerp smoothstep…, radianes.", { optional: true }),
    with: S.any("formula: lo que se usa en ellas, con nombre y por orden: un número, { r: 0.025 }; una cuenta que se hace una vez por punto y ven las de después, { d: \"hypot(x, y)\" }; o una tabla que se usa como función, { perfil: [[0, 0.02], [0.1, 0.05]] } → perfil(z).", { optional: true }),
  },
  examples: [{ target: "lamina", kind: "formula", to: ["(r * z / h + y) * cos(x / r)", "(r * z / h + y) * sin(x / r)", "z"], with: { r: 0.025, h: 0.12 } }, { target: "pierna.l", kind: "taper", axis: "z", start: 0.6, end: 1 }, { target: "cuerno", kind: "bend", axis: "z", toward: "x", angle: 60 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mask = p.faces ? pick(o, p.faces) : undefined
    if (p.kind === "bend" && p.axis === p.toward) throw new KultureError("bad_params", "En bend, `axis` y `toward` deben ser ejes distintos.", { path: "toward" })
    for (const k of ["to", "with"]) if (p[k] !== undefined && p.kind !== "formula") throw new KultureError("bad_params", `\`${k}\` es de kind: "formula".`, { path: k })
    if (p.kind === "formula" && p.to === undefined) throw new KultureError("bad_params", "Falta `to`: a dónde va cada punto.", { path: "to", example: { kind: "formula", to: ["x", "y", "z + 0.02 * sin(x * 20)"] } })
    const mesh = edit.deform(o.mesh, p as edit.Deform, mask)
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.smooth",
  label: "Suavizar",
  summary: "Relaja la malla: cada vértice se acerca a la media de sus vecinos. Quita bultos y picos; encoge un poco la forma.",
  params: {
    target,
    faces: S.faces("Limitar a estas caras."),
    iterations: S.int("Pasadas.", { default: 2, min: 1, max: 200 }),
    factor: S.num("Fuerza de cada pasada, de 0 a 1.", { default: 0.5, min: 0, max: 1 }),
  },
  examples: [{ target: "roca", iterations: 4 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mesh = edit.smooth(o.mesh, { iterations: p.iterations, factor: p.factor, mask: p.faces ? pick(o, p.faces) : undefined })
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.mirror",
  label: "Espejo",
  summary:
    "Refleja la malla respecto a un plano local y une las dos mitades soldando la costura. `clip` descarta antes lo que cruza al otro lado. Para simetría que se mantenga mientras editas, usa el modificador mirror.",
  params: {
    target,
    axis: S.axis("Eje del espejo.", { default: 0 }),
    offset: S.num("Posición del plano a lo largo del eje.", { default: 0 }),
    clip: S.bool("Recortar por el plano antes de reflejar.", { default: true }),
  },
  examples: [{ target: "casco", axis: "x" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mesh = edit.mirror(o.mesh, p.axis, { offset: p.offset, clip: p.clip })
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...meshInfo(mesh) }
  },
})

/** Lo que llevan igual mesh.solidify y el modificador. */
export const solidifyParams = {
  side: S.enum(["in", "both", "out"], "Hacia dónde crece: dentro (la superficie de ahora queda por fuera), a los dos lados o fuera.", { default: "in" }),
  vary: S.any('Que no mida lo mismo en todas partes: por cuánto se multiplica en cada punto, con una fórmula (x y z en metros, u v w de 0 a 1 en su caja, nx ny nz): "0.3 + 0.7 * w", o por zonas, [{ faces: "side", thickness: 0.004 }, …], en metros.', { optional: true }),
  rim: S.bool("Cerrar los bordes abiertos con un canto. Sin él quedan dos láminas sueltas.", { default: true }),
  clamp: S.bool("Donde la forma es tan cerrada que la cara de dentro se daría la vuelta, afinar solo ahí (y se avisa).", { default: true }),
}

defineOp({
  name: "mesh.solidify",
  label: "Dar grosor",
  summary: "Convierte una superficie en una pieza con grosor: hacia dentro, hacia fuera o a los dos lados, igual en las esquinas que en lo llano, y distinto por zonas si se pide. Regiones nuevas: inner y rim. Para capas, placas, telas, hojas, cascos, vasijas; tabiques que se juntan, también.",
  params: { target, thickness: S.num("Grosor en metros.", { min: 1e-6 }), ...solidifyParams, material: S.mat("Material de la cara de dentro y del canto. Por defecto, el de fuera.", { optional: true }) },
  examples: [{ target: "capa", thickness: 0.01 }, { target: "cuenco", thickness: 0.006, side: "both", vary: "0.5 + 0.5 * (1 - w)" }, { target: "coraza", thickness: 0.003, side: "out", vary: [{ faces: "peto", thickness: 0.008 }], material: "cuero" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), slot = p.material === undefined ? undefined : slotFor(tx, o.id, p.material), r = selecting(o, () => thicken(o.mesh, thickOf(o.mesh, p as ThickAsk)))
    let { mesh } = r
    if (slot !== undefined) mesh = edit.setMaterialSlot(mesh, Uint8Array.from({ length: mesh.nf }, (_, f) => +["inner", "rim"].includes(mesh.regionOf(f))), slot)
    tellThin(tx, o.id, r)
    const t = mesh.nf <= 40_000 ? tangle().tangleOf(mesh).spots : []
    if (t.length) tx.warnings.push(`mesh.solidify: con ese grosor, "${o.id}" se atraviesa ${placesOf(t)}: hay partes a menos de eso una de otra. Baja \`thickness\` o cambia \`side\`.`)
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...(r.thinned ? { thinned: r.thinned, leastThickness: sig(r.least) } : {}), ...(mesh.nf > 40_000 ? { unchecked: 'si se atraviesa (más de 40 000 caras): ask { what: "health" }' } : {}), ...(!r.closed ? { closed: false } : { closed: true, volume: sig(mesh.volume()) }), ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.delete",
  label: "Borrar caras",
  summary: "Borra las caras seleccionadas. Deja un hueco abierto (se puede tapar con mesh.fill).",
  params: { target, faces: S.faces("Caras a borrar.", { optional: false }) },
  examples: [{ target: "jarra", faces: "top" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mask = pick(o, p.faces)
    if (edit.countMask(mask) === o.mesh.nf) throw new KultureError("no_effect", `La selección cubre toda la malla de "${o.id}". Para quitar el objeto entero usa object.delete.`)
    selectionFocus(tx, o, mask)
    const mesh = edit.deleteFaces(o.mesh, mask)
    tx.setMesh(o.id, mesh)
    return { id: o.id, deleted: edit.countMask(mask), ...meshInfo(mesh) }
  },
})

/** Lo que un remiendo no ha podido dejar bien. */
function tellPatch(tx: Tx, id: string, bent: number, spots: Near["spots"]): void {
  if (bent) tx.warnings.push(`mesh.fill: el borde del hueco de "${id}" tiene tantos picos que ${bent} caras de la tapa quedan plegadas. Con style: "flat" salen triángulos sin puntos nuevos; o alisa antes el borde con mesh.smooth.`)
  if (spots.length) tx.warnings.push(`mesh.fill: la tapa atraviesa "${id}" ${placesOf(spots)}. Prueba con otro \`style\`.`)
}

defineOp({
  name: "mesh.fill",
  label: "Tapar huecos",
  summary:
    "Tapa los huecos abiertos: todos, o el que se diga con `hole`; el borde de fuera de una lámina no es un hueco. Uno plano, con una cara; uno curvo, siguiendo la curva de lo que lo rodea, como si nunca hubiera estado. `style` elige otra manera: una rejilla de cuadros para seguir modelando o subdividir (grid), un abanico (fan) o los triángulos justos (flat). Las caras nuevas quedan en la región `tag`.",
  params: {
    target,
    hole: S.vec3("Solo el hueco más cercano a este punto, en coordenadas del objeto.", { optional: true }),
    edges: S.edges("O solo los huecos que tengan alguna de estas aristas."),
    style: S.enum(["auto", "flat", "grid", "smooth", "fan"], "auto: lo plano con una cara y lo curvo con smooth; flat: sin puntos nuevos; grid: cuadros, entre los cuatro lados del hueco; smooth: cuadros que continúan la curva de alrededor (un tubo acaba en cúpula); fan: triángulos hasta el centro.", { default: "auto" }),
    material: S.mat("Material de las caras nuevas. Por defecto, el de al lado.", { optional: true }),
    tag: S.str("Nombre para las tapas.", { default: "fill" }),
    maxSides: S.int("No tapar huecos con más lados que esto.", { optional: true, min: 3 }),
  },
  examples: [{ target: "jarra" }, { target: "busto", hole: [0, 0, 0.2], style: "smooth" }, { target: "tapete", style: "grid" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), all = fillLater().gapsOf(o.mesh)
    if (!all.length) throw new KultureError("no_effect", `"${o.id}" no tiene huecos que tapar.`)
    if (p.hole && p.edges !== undefined) throw new KultureError("bad_params", "O `hole` o `edges`, no los dos.", { path: "edges" })
    // El contorno de una lámina ya está tapado por ella: solo si no hay otra cosa, y si al cerrarla encierra algo (un cuenco llano)
    let rims = all.some((r) => r.kind !== "rim") ? all.filter((r) => r.kind !== "rim") : all
    if (p.hole) rims = [all.reduce((a, b) => (v3.dist(b.center, p.hole) < v3.dist(a.center, p.hole) ? b : a))]
    else if (p.edges !== undefined) {
      const keys = pickEdges(o, p.edges)
      rims = all.filter((r) => r.loops[0].some((v, i, l) => keys.has(o.mesh.edgeKey(v, l[(i + 1) % l.length]))))
      if (!rims.length) throw new KultureError("empty_selection", `Ninguna de esas aristas es del borde de un hueco de "${o.id}".`, { path: "edges", hint: `Sus huecos están en ${all.slice(0, 12).map((r) => JSON.stringify(rv(r.center))).join(", ")}.` })
    }
    const loops = rims.map((r) => r.loops[0]).filter((l) => l.length <= (p.maxSides ?? Infinity))
    if (!loops.length) throw new KultureError("no_effect", `Los huecos de "${o.id}" tienen más de ${p.maxSides} lados.`, { path: "maxSides", hint: `El menor tiene ${Math.min(...rims.map((r) => r.loops[0].length))}.` })
    const r = fillLater().fillLoops(o.mesh, loops, { style: p.style, tag: p.tag, slot: p.material === undefined ? undefined : slotFor(tx, o.id, p.material) })
    if (r.left) tx.warnings.push(`mesh.fill: ${r.left} hueco${r.left > 1 ? "s" : ""} de "${o.id}" no se ha${r.left > 1 ? "n" : ""} podido tapar así. Prueba style: "smooth".`)
    if (!r.filled.length) throw new KultureError("no_effect", `No se ha podido tapar ningún hueco de "${o.id}" con style: "${p.style}".`, { path: "style", hint: 'Prueba style: "smooth".' })
    const made = tangle().tangleWith(r.mesh, Uint8Array.from({ length: r.mesh.nf }, (_, f) => +(f >= r.mesh.nf - r.added)), 40_000), sheet = rims.every((x) => x.kind === "rim")
    if (made && (made.doubled > 0 || (sheet && made.spots.length))) throw new KultureError("no_effect", `"${o.id}" es una lámina y ese es su borde de fuera: taparlo pondría otra cara ${made.doubled > 0 ? "encima de ella" : "que la cruza"}.`, { hint: "Para que tenga grosor, mesh.solidify; para cerrar un agujero suyo, di cuál con `hole`." })
    tellPatch(tx, o.id, r.filled.reduce((n, x) => n + x.bent, 0), made?.spots ?? [])
    tx.setMesh(o.id, r.mesh)
    tx.focus(tx.toWorld(o.id, rims[0].center))
    const styles = [...new Set(r.filled.map((f) => f.style))], left = r.mesh.edges().tally.open
    return { id: o.id, filled: r.filled.length, style: styles.length === 1 ? styles[0] : styles, ...(left ? { openEdges: left } : { closed: true }), newRegion: p.tag, ...meshInfo(r.mesh) }
  },
})

defineOp({
  name: "mesh.weld",
  label: "Soldar vértices",
  summary: "Funde los vértices que están más cerca que `distance`. Limpia costuras y vértices duplicados.",
  params: { target, distance: S.num("Distancia de fusión en metros.", { default: 0.0001, min: 0 }) },
  examples: [{ target: "armadura", distance: 0.001 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const { mesh, merged } = edit.weld(o.mesh, p.distance)
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, merged, ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.flip",
  label: "Invertir normales",
  summary: "Da la vuelta a las caras. Sin `faces`, orienta toda la malla hacia fuera automáticamente (si está del revés).",
  params: { target, faces: S.faces("Caras a invertir (sin esto: orientar todo hacia fuera).") },
  examples: [{ target: "cuenco" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    if (!p.faces) {
      const { mesh, flipped } = edit.orientOutward(o.mesh)
      if (flipped) tx.setMesh(o.id, mesh)
      tx.focus(o.id)
      return { id: o.id, flipped }
    }
    const mask = pick(o, p.faces)
    const full = edit.countMask(mask) === o.mesh.nf
    tx.setMesh(o.id, full ? o.mesh.flipped() : flipFaces(o.mesh, mask))
    tx.focus(o.id)
    return { id: o.id, flipped: true }
  },
})

defineOp({
  name: "mesh.triangulate",
  label: "Triangular",
  summary: "Convierte todas las caras en triángulos. Con `even`, gira las diagonales de lo plano para que salgan parejos, sin agujas. Lo contrario (de triángulos a cuadros), mesh.quads.",
  params: { target, even: S.bool("Gira las diagonales que separan triángulos del mismo plano hasta que ninguno se pueda mejorar.", { default: false }) },
  examples: [{ target: "roca" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), tris = edit.triangulate(o.mesh), r = p.even ? evenTriangles(tris) : null, mesh = r?.mesh ?? tris
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    return { id: o.id, ...(r ? { turned: r.turned } : {}), ...meshInfo(mesh) }
  },
})

defineOp({
  name: "mesh.quads",
  label: "Triángulos en cuadros",
  summary: "Junta los triángulos de dos en dos en cuadros, empezando por las parejas que dan los mejores: lo que hace falta para poner anillos, subdividir o esculpir un modelo de fuera. No junta los de dos regiones o materiales, ni los que doblan.",
  params: { target, faces: S.faces("Limitar a estas caras."), angle: S.num("Lo más que pueden doblar los dos triángulos de un cuadro, en grados.", { default: 40, min: 0, max: 180 }) },
  examples: [{ target: "importado" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), mask = p.faces ? pick(o, p.faces) : undefined, r = pairUp(o.mesh, p.angle, mask)
    if (!r.pairs) throw new KultureError("no_effect", `En "${o.id}" no hay triángulos que juntar.`, { hint: "Sube `angle` si la malla dobla mucho entre ellos." })
    tx.setMesh(o.id, r.mesh)
    tx.focus(o.id)
    let left = 0
    for (let f = 0; f < r.mesh.nf; f++) if (r.mesh.faceSize(f) === 3) left++
    return { id: o.id, quads: r.pairs, trianglesLeft: left, ...meshInfo(r.mesh) }
  },
})

defineOp({
  name: "mesh.region",
  label: "Nombrar región",
  summary: "Pone nombre a un conjunto de caras para usarlo después en otras operaciones (`faces: \"nombre\"`).",
  params: { target, faces: S.faces("Caras que forman la región.", { optional: false }), name: S.str("Nombre de la región.") },
  examples: [{ target: "cabeza", faces: { where: "c.y < -0.05 && c.z > 0" }, name: "cara" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    const mask = pick(o, p.faces)
    tx.setMesh(o.id, edit.setRegion(o.mesh, mask, p.name))
    selectionFocus(tx, o, mask)
    return { id: o.id, region: p.name, faces: edit.countMask(mask) }
  },
})

defineOp({
  name: "mesh.repair",
  label: "Reparar malla",
  summary:
    "Arregla lo que suele romper una malla: quita las caras sin área, las repetidas y lo que está dos veces en el mismo sitio, separa las aristas compartidas por cuatro caras (dos superficies que se tocan), pone de acuerdo a las caras que miran al revés que sus vecinas y orienta lo cerrado hacia fuera. Con `weld` suelda vértices duplicados, con `fill` tapa los huecos y con `fuse` funde lo que se atraviesa: piezas sueltas que se pisan, o la superficie que se mete en sí misma. `all: true` lo hace todo sin tocar lo que ya está bien (cose los bordes que casan, tapa lo que falta y deja abiertas las bocas y las láminas) y dice qué queda: es lo primero que probar con un modelo de fuera. Comprueba antes y después con ask { what: 'health' }.",
  params: {
    target,
    all: S.bool("Todo lo de abajo: coser los bordes que casan, tapar huecos y fundir lo que se atraviesa.", { default: false }),
    weld: S.num("Además, soldar vértices más cercanos que esta distancia (0 = no soldar).", { default: 0, min: 0 }),
    fill: S.bool("Además, tapar los huecos (región \"fill\"), también las bocas; con `all`, sin decirlo, solo donde falta superficie.", { default: false }),
    fuse: S.bool("Además, fundir lo que se atraviesa en un solo sólido, sin caras por dentro. Solo en mallas cerradas.", { default: false }),
  },
  ahead: { home: import.meta.url, leaves: "shape", worth: (p, faces) => faces > 15_000 && (p.all || p.fuse) },
  examples: [{ target: "criatura" }, { target: "importado", all: true }, { target: "silla", fuse: true }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target), done: Record<string, unknown> = {}, { min, max } = o.mesh.bbox(), size = v3.dist(min, max), fuseIt = p.fuse || (p.all && !given.has("fuse")), fillIt = p.fill || (p.all && !given.has("fill"))
    let mesh = o.mesh
    const step = <T extends { mesh: PolyMesh }>(r: T, name: string, n: number): void => { if (n) { mesh = r.mesh; done[name] = ((done[name] as number) ?? 0) + n } }
    if (p.weld > 0) { const w = edit.weld(mesh, p.weld); mesh = w.mesh; done.merged = w.merged }
    // Con `all` solo se cosen los bordes: soldar también lo cerrado pegaría entre sí dos piezas que se apoyan una en otra
    if (p.all) { const w = stitch(mesh, size * 1e-6); step(w, "sewn", w.sewn) }
    const twins = dropTwins(mesh)
    step(twins, "dropped", twins.dropped)
    const slim = dropSlivers(mesh)
    step(slim, "dropped", slim.dropped)
    const split = edit.splitNonManifold(mesh)
    mesh = split.mesh
    if (split.fixed) done.separated = split.fixed
    // Un hueco tapado por fuera y por dentro: antes de orientar nada, que ese hueco vuelto hacia fuera sería otra pieza maciza
    const lids = peel(mesh, true), sides = agreeSides(lids.mesh)
    mesh = sides.mesh
    if (sides.turned) done.flipped = true
    if (sides.twisted) tx.warnings.push(`"${o.id}" tiene alguna superficie de una sola cara, como una cinta de Möbius: no se puede decir cuál es su lado de fuera.`)
    const twice = peel(mesh)
    if (twice.area || lids.area) { mesh = twice.mesh; done.peeled = sig(twice.area + lids.area) }
    if (fillIt) {
      const all = fillLater().gapsOf(mesh), rims = all.filter((g) => g.kind === "hole" || (p.fill && g.kind === "mouth")), mouths = all.filter((g) => !p.fill && g.kind === "mouth"), was = tangle().tangleOf(mesh).spots.length
      const r = rims.length ? fillLater().fillLoops(mesh, rims.map((g) => g.loops[0]), {}) : null
      if (r?.filled.length) {
        // Un parche que atraviese la pieza es peor que el hueco: ese se deja, y se dice
        const good = tangle().tangleOf(r.mesh).spots.length <= was
        if (good) { step({ mesh: agreeSides(r.mesh).mesh }, "filled", r.filled.length); const thin = dropSlivers(mesh); step(thin, "dropped", thin.dropped) }
        else tx.warnings.push(`mesh.repair: taparle ${rims.length > 1 ? `los ${rims.length} huecos` : "el hueco"} a "${o.id}" haría que se atravesara: se queda${rims.length > 1 ? "n" : ""} abierto${rims.length > 1 ? "s" : ""}. Tápalos de uno en uno con mesh.fill { hole, style }.`)
      }
      if (p.fill && done.filled === undefined) done.filled = 0
      if (mouths.length) tx.warnings.push(`mesh.repair: ${mouths.length > 1 ? `${mouths.length} bocas` : "una boca"} de "${o.id}" sigue${mouths.length > 1 ? "n" : ""} abierta${mouths.length > 1 ? "s" : ""} (la superficie se acaba ahí, como en un vaso o en un tubo): ${mouths.slice(0, 4).map((g) => JSON.stringify(rv(g.center))).join(", ")}. Si es que falta una cara, mesh.fill { hole } o fill: true.`)
    }
    const { open, crowded: bad } = mesh.edges().tally
    if (fuseIt) {
      const t = tangle().tangleOf(mesh)
      if (!t.pairs && (open || bad || !mayOverlap(mesh))) { if (p.fuse) done.fused = 0 }
      else if (open || bad) tx.warnings.push(`mesh.repair: "${o.id}" se atraviesa, pero no se puede fundir: ${open ? `tiene ${open} aristas abiertas (con fill: true se tapan)` : `tiene ${bad} aristas compartidas por más de dos caras`}.`)
      else {
        const r = fuse(mesh, o.smooth)
        if (r.mesh === mesh && t.pairs && p.fuse && !p.all) throw new KultureError("unsupported", `"${o.id}" se atraviesa a sí misma de una manera que no se puede deshacer recortando alrededor: por ahí la superficie sale del revés.`, { path: "fuse", hint: "Sepárala con mesh.transform { points: { near }, soft } o sculpt.grab donde dice ask { what: 'health' }, o rehazla entera con mesh.remesh." })
        if (r.mesh !== mesh) { mesh = r.mesh; done.pieces = { before: r.pieces[0], after: r.pieces[1] } } else if (p.fuse) done.fused = 0
        if (r.knots[1]) tx.warnings.push(`mesh.repair: quedan ${r.knots[1]} sitios donde la superficie de "${o.id}" se atraviesa a sí misma. mesh.remesh la rehace entera y los funde.`)
      }
    }
    if (mesh === o.mesh) {
      const live = o.modifiers.length ? evaluatedMesh(o) : null, theirs = live && live !== o.mesh && live.nf <= 200_000 && (tangle().tangleOf(live).pairs || tangle().tangleOf(live).doubled || (!live.edges().tally.open && mayOverlap(live)))
      // Lo primero que se le hace a un modelo de fuera: si está sano, mejor, y lo que venga detrás en la lista sigue
      if (p.all && !theirs) return { id: o.id, healthy: true, ...meshInfo(o.mesh) }
      throw new KultureError("no_effect", `"${o.id}" no necesitaba ninguna reparación de las que hace esta operación.`, { hint: theirs ? `Lo que se pisa lo ponen sus modificadores (${o.modifiers.map((m) => m.type).join(", ")}), y esta orden trabaja sobre la malla de debajo: aplícalos antes.` : open && tangle().tangleOf(mesh).pairs ? "Se atraviesa, y para fundirla tiene que ser cerrada: dale grosor con mesh.solidify, o tapa sus huecos con mesh.fill." : open && fillLater().gapsOf(mesh).some((g) => g.kind !== "rim") ? `Tiene ${open} aristas abiertas: tápalas con fill: true, o con mesh.fill.` : tangle().tangleOf(mesh).pairs ? "Se atraviesa: con fuse: true se funde." : undefined, ...(theirs ? { example: { op: "modifier.apply", target: o.id } } : {}) })
    }
    tx.setMesh(o.id, mesh)
    tx.focus(o.id)
    const after = mesh.edges().tally
    return { id: o.id, separated: split.fixed, merged: 0, flipped: sides.turned > 0, ...done, openEdges: after.open, nonManifoldEdges: after.crowded, ...meshInfo(mesh) }
  },
})
