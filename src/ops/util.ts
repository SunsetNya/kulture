// Ayudas compartidas por las operaciones: selección con comprobación, colocación relativa y foco del visor.

import { type Vec3, v3, m4, rv, sig, boxCenter, boxGrow, boxSize, boxValid, emptyBox, type Box } from "../math/vec.ts"
import { PolyMesh, foldedFace } from "../mesh/mesh.ts"
import { type FaceMask, countMask } from "../mesh/edit.ts"
import { POINT_FORMS, type PointSel, selectPoints } from "../mesh/points.ts"
import { EDGE_FORMS, type EdgeSel, type FaceSel, selectEdges, selectFaces, describeSelection } from "../mesh/select.ts"
import { KultureError } from "../core/errors.ts"
import { S } from "../core/schema.ts"
import { type Tx } from "../core/ops.ts"
import { SIDES, SIDE_NAMES, anchorPoint } from "../core/anchor.ts"
import { type Obj, DEFAULT_MATERIAL, worldBox, worldMatrix } from "../core/doc.ts"
import { selecting } from "../core/live.ts"
import type { Near } from "../mesh/tangle.ts"
import { lazily } from "../core/lazy.ts"

const tangle = lazily(import.meta.url)<typeof import("../mesh/tangle.ts")>("../mesh/tangle.ts")

/** Selección obligatoriamente no vacía: si no casa ninguna cara, se explica qué hay en la malla. */
export function pick(o: Obj & { mesh: PolyMesh }, sel: FaceSel | undefined, what = "faces"): FaceMask {
  const mask = selecting(o, () => selectFaces(o.mesh, sel))
  if (!countMask(mask))
    throw new KultureError("empty_selection", `La selección \`${what}\` no casa con ninguna cara de "${o.id}".`, {
      received: sel,
      hint: `Regiones de "${o.id}": ${Object.entries(o.mesh.regionCounts()).map(([r, n]) => `${r} (${n})`).join(", ") || "(ninguna)"}. También valen "+z", {facing}, {box}, {where}. Las coordenadas son locales: la malla va de ${JSON.stringify(rv(o.mesh.bbox().min))} a ${JSON.stringify(rv(o.mesh.bbox().max))}.`,
    })
  return mask
}

const reachOf = (o: Obj & { mesh: PolyMesh }): string => `Las coordenadas son locales: la malla va de ${JSON.stringify(rv(o.mesh.bbox().min))} a ${JSON.stringify(rv(o.mesh.bbox().max))}.`
/** Los puntos que se piden, o por qué no hay ninguno. */
export function pickPoints(o: Obj & { mesh: PolyMesh }, sel: PointSel | undefined): Set<number> {
  const out = selecting(o, () => selectPoints(o.mesh, sel))
  if (!out.size) throw new KultureError("empty_selection", `La selección \`points\` no casa con ningún punto de "${o.id}".`, { path: "points", received: sel, hint: `"${o.id}" tiene ${o.mesh.nv} puntos. ${reachOf(o)} Formas: ${POINT_FORMS}` })
  return out
}
/** Selección de aristas obligatoriamente no vacía: si no casa ninguna, se explica qué hay en la malla. */
export function pickEdges(o: Obj & { mesh: PolyMesh }, sel: EdgeSel | undefined): Set<number> {
  const keys = selecting(o, () => selectEdges(o.mesh, sel))
  if (!keys.size) {
    const sharp = selectEdges(o.mesh, { sharp: 30 }).size
    throw new KultureError("empty_selection", `La selección \`edges\` no casa con ninguna arista de "${o.id}".`, {
      received: sel,
      hint: `"${o.id}" tiene ${o.mesh.edges().size} aristas, ${sharp} de ellas vivas (más de 30°). Las coordenadas de \`where\` son locales: la malla va de ${JSON.stringify(rv(o.mesh.bbox().min))} a ${JSON.stringify(rv(o.mesh.bbox().max))}. Regiones: ${Object.keys(o.mesh.regionCounts()).join(", ") || "(ninguna)"}. ${EDGE_FORMS}`,
    })
  }
  return keys
}
/** Lo que se elige de una malla, sea lo que sea: sus vértices, sus aristas si se pidieron aristas, y cuánto es. Solo vale una de las tres maneras. */
export type Picked = { points: Set<number>; edges?: Set<number>; faces?: FaceMask; count: number; what: "points" | "edges" | "faces" }
export function pickAny(o: Obj & { mesh: PolyMesh }, p: { faces?: FaceSel; edges?: EdgeSel; points?: PointSel }): Picked {
  const given = (["points", "edges", "faces"] as const).filter((k) => p[k] !== undefined)
  if (given.length > 1) throw new KultureError("bad_params", `Una selección cada vez: ${given.map((k) => `\`${k}\``).join(" o ")}.`, { path: given[1], hint: "Para juntar varias, { points: [{ of: caras }, { edges: aristas }, …] }." })
  if (p.points !== undefined) { const points = pickPoints(o, p.points); return { points, count: points.size, what: "points" } }
  if (p.edges !== undefined) { const edges = pickEdges(o, p.edges), points = new Set<number>(); for (const k of edges) for (const v of o.mesh.edgeFromKey(k)) points.add(v); return { points, edges, count: edges.size, what: "edges" } }
  const faces = pick(o, p.faces), points = new Set<number>(), { FO, FV } = o.mesh
  for (let f = 0; f < faces.length; f++) if (faces[f]) for (let k = FO[f]; k < FO[f + 1]; k++) points.add(FV[k])
  return { points, faces, count: countMask(faces), what: "faces" }
}
/** La caja de unos puntos. */
export function boxOf(m: PolyMesh, points: Iterable<number>): Box {
  const b = emptyBox()
  for (const v of points) boxGrow(b, m.vert(v))
  return b
}

/** Centro en el mundo de las caras seleccionadas (para el cursor del visor). */
export function selectionFocus(tx: Tx, o: Obj & { mesh: PolyMesh }, mask: FaceMask): void {
  const d = describeSelection(o.mesh, mask)
  if (d.count) tx.focus(m4.point(worldMatrix(tx.state, o), v3.scale(v3.add(d.min, d.max), 0.5)))
}

/** La ranura de un material en un objeto; si no lo lleva, se le añade. */
export function slotFor(tx: Tx, id: string, material: string): number {
  const m = tx.material(material), o = tx.obj(id), list = o.materials.length ? [...o.materials] : [DEFAULT_MATERIAL.id], at = list.indexOf(m.id)
  if (at >= 0) return at
  tx.update(id, { materials: [...list, m.id] })
  return list.length
}

/**
 * Trozos de un objeto, cada uno un objeto nuevo: en el mismo sitio, con el mismo origen, el mismo padre y todo lo suyo (materiales, dibujo, esqueleto, gestos,
 * movimiento). Lo que depende de las caras se rehace solo al acabar la operación. `more`: lo que lleve cada uno de su parte.
 */
export function putPieces(tx: Tx, id: string, meshes: readonly PolyMesh[], name: string, more: (i: number) => Partial<Obj> = () => ({})): string[] {
  const o = tx.obj(id)
  return meshes.map((mesh, i) => {
    const c = tx.add({ name, mesh, parent: o.parent, t: [...o.t], r: [...o.r], s: [...o.s], materials: [...o.materials], smooth: o.smooth, texFrame: o.texFrame, uv: o.uv, skin: o.skin, morphs: o.morphs, motion: o.motion, tags: [...o.tags], visible: o.visible }), own = more(i)
    if (Object.keys(own).length) tx.update(c.id, own)
    return c.id
  })
}

/** Avisa de dónde se ha tenido que afinar un grosor. */
export function tellThin(tx: Tx, id: string, r: { thinned: number; least: number }): void {
  if (r.thinned) tx.warnings.push(`"${id}": en ${r.thinned} punto${r.thinned > 1 ? "s" : ""} la forma es tan cerrada que ese grosor le daría la vuelta a la cara de dentro; ahí se queda en ${Number(r.least.toPrecision(2))} m o algo más.`)
}

/** Un marco que no cabía en todas las caras. */
export function tellTight(tx: Tx, id: string, op: string, r: { tight: number; of: number; least: number }): void {
  if (r.tight) tx.warnings.push(`${op}: en ${r.tight} de las ${r.of} caras de "${id}" no cabía ese marco; ahí es más estrecho (hasta ${sig(r.least)} m).`)
}
/** Resumen de la malla tras una edición: lo justo para que la IA sepa cómo quedó sin tener que preguntar. */
export function meshInfo(m: PolyMesh): { verts: number; faces: number; min: Vec3; max: Vec3 } {
  const b = m.bbox()
  return { verts: m.nv, faces: m.nf, min: rv(b.min), max: rv(b.max) }
}

export { SIDE_NAMES, anchorPoint }

/** Hasta cuántas caras cerca de lo nuevo se mira, sin que nadie lo pida, si se cruza: unas milésimas. */
export const GLANCE = 5000
/** Dónde atraviesan la pieza las caras de una región que se acaban de hacer, y cuánto ha quedado pegado encima de otra cara. null si hay demasiadas. */
export function crossingsOf(mesh: PolyMesh, region: string, most = GLANCE): Near | null {
  const own = mesh.regions.map((r) => r === region)
  return own.includes(true) ? tangle().tangleWith(mesh, Uint8Array.from(mesh.FR, (r) => +own[r]), most) : null
}
/** El centro de las caras que se han quedado dobladas alrededor de una región recién hecha. Las de muchísimos lados no se miran: cuesta más que hacerla. */
export function foldsBy(m: PolyMesh, region: string): Vec3[] {
  const own = m.regions.map((r) => r === region), { FO, FV, FR } = m, by = new Uint8Array(m.nv), out: Vec3[] = []
  let few = 20_000
  for (let f = 0; f < m.nf; f++) if (own[FR[f]]) for (let k = FO[f]; k < FO[f + 1]; k++) by[FV[k]] = 1
  for (let f = 0; f < m.nf && few; f++) {
    let near = FO[f + 1] - FO[f] <= 64 && !own[FR[f]]
    if (near) { near = false; for (let k = FO[f]; k < FO[f + 1] && !near; k++) near = by[FV[k]] === 1 }
    if (near && few-- && foldedFace(m, f)) out.push(m.faceCenter(f))
  }
  return out
}
/** Hace una edición y pinta solo lo nuevo: las caras de la región `<tag>.<part>` que ya había de otra vez se quedan como estaban. */
export function painting(tx: Tx, id: string, material: string | undefined, tag: string, part: string, make: (tag: string) => PolyMesh): PolyMesh {
  if (material === undefined) return make(tag)
  const slot = slotFor(tx, id, material), own = "\u0001", m = make(own), name = `${tag}.${part}`, at = m.regions.indexOf(`${own}.${part}`)
  if (at < 0) return m
  const had = m.regions.indexOf(name), regions = m.regions.map((r, i) => (i === at ? (had < 0 ? name : "") : r))
  return new PolyMesh(m.P, m.FO, m.FV, m.FR.map((r) => (r === at && had >= 0 ? had : r)), m.FM.map((s, f) => (m.FR[f] === at ? slot : s)), regions, m.soft)
}
/** Lo que ha salido mal alrededor de un canto nuevo. */
export function tellEdge(tx: Tx, op: string, id: string, m: PolyMesh, region: string, advice: string): void {
  const crossed = crossingsOf(m, region, 20_000)?.spots ?? [], folded = crossed.length ? [] : foldsBy(m, region)
  if (crossed.length) tx.warnings.push(`${op}el canto nuevo de "${id}" se cruza ${placesOf(crossed)}. ${advice}`)
  else if (folded.length) tx.warnings.push(`${op}junto al canto nuevo de "${id}" ha quedado ${folded.length > 1 ? `${folded.length} caras dobladas` : "una cara doblada"} sobre sí misma${folded.length > 1 ? "s" : ""} (${folded.slice(0, 3).map((c) => JSON.stringify(rv(c))).join(", ")}, en coordenadas del objeto). ${advice}`)
}
/** Los sitios de unos cruces, contados: «en 2 sitios ([x, y, z], [x, y, z], en coordenadas del objeto)». */
export const placesOf = (spots: Near["spots"]): string => `en ${spots.length} sitio${spots.length > 1 ? "s" : ""} (${spots.slice(0, 3).map((x) => JSON.stringify(rv(v3.lerp(x.min, x.max, 0.5)))).join(", ")}, en coordenadas del objeto)`

/** Parámetros de colocación comunes a crear y a colocar objetos. */
export const placementParams = {
  at: S.vec3("Punto del mundo donde va el objeto (por defecto, el origen).", { optional: true }),
  anchor: S.str('Qué punto del objeto cae en `at`: "center" (por defecto), "bottom", "top", "bottom-front"...', { optional: true }),
  on: S.obj(
    {
      object: S.ref("Objeto sobre el que se apoya."),
      side: S.enum(SIDE_NAMES, "Lado del otro objeto donde se coloca.", { default: "top" }),
      gap: S.num("Separación (negativa para hundirlo un poco y que se solapen).", { default: 0 }),
      offset: S.vec3("Desplazamiento extra en el mundo.", { default: [0, 0, 0] }),
    },
    'Coloca el objeto pegado a un lado de otro, centrado: { object: "torso", side: "left" }. Solo el nombre: encima.',
    { optional: true, short: "object" },
  ),
}

/**
 * Calcula el desplazamiento que hay que dar a un objeto (cuya caja en el mundo es `box`) para cumplir
 * la colocación pedida. Devuelve null si no se pidió ninguna.
 */
export function placementDelta(tx: Tx, box: Box, p: { at?: Vec3; anchor?: string; on?: { object: string; side: string; gap: number; offset: Vec3 } }): Vec3 | null {
  if (p.on) {
    const other = tx.obj(p.on.object)
    const ob = worldBox(tx.state, other)
    if (!boxValid(ob)) throw new KultureError("bad_params", `"${other.id}" no tiene geometría sobre la que apoyar nada.`)
    const [axis, sign] = SIDES[p.on.side]
    const target = boxCenter(ob)
    const mine = boxCenter(box)
    const half = boxSize(box)[axis] / 2
    target[axis] = (sign > 0 ? ob.max[axis] : ob.min[axis]) + sign * (half + p.on.gap)
    return v3.add(v3.sub(target, mine), p.on.offset)
  }
  if (p.at) return v3.sub(p.at, anchorPoint(box, p.anchor ?? "center"))
  if (p.anchor && p.anchor !== "center") return v3.sub([0, 0, 0], anchorPoint(box, p.anchor))
  return null
}
