// La pila de modificadores: cambios que no tocan la malla base y se rehacen solos. Aquí está qué lleva cada uno, cómo se aplica, de qué otros
// objetos depende y qué le pasa cuando se mete una matriz en la malla. Nada de esto conoce el documento: el resultado sale solo de la malla y
// de lo que guarda la pila, así que deshacer es gratis y mil copias iguales lo comparten.

import { type Mat4, type Vec3, boxSize, m4, v3 } from "../math/vec.ts"
import * as edit from "../mesh/edit.ts"
import { capped } from "../mesh/rings.ts"
import type { PullOf } from "../mesh/fine.ts"
import { type Inset, insetFaces } from "../mesh/inset.ts"
import { type PointSel, selectPoints } from "../mesh/points.ts"
import { peel } from "../mesh/double.ts"
import { FACET, type Cuts, bendAlong, evenCuts, rowAlong, sliceAll, sliceMany, stops } from "../mesh/along.ts"
import { type BevelAsk, bevelPlan } from "../mesh/bevelplan.ts"
import type { CornerSel } from "../mesh/corners.ts"
import type { BoolMode, OpenAs } from "../mesh/boolean.ts"
import { type CurveDef, walkCurve } from "../mesh/curve.ts"
import { maskAtVertices, pushOut } from "../mesh/displace.ts"
import type { Sea } from "../mesh/sea.ts"
import { type Build, type Wave, between, builtFaces, waved, weightsOn } from "../mesh/partial.ts"
import type { Stamp } from "../mesh/imprint.ts"
import { type Cage, lattice } from "../mesh/lattice.ts"
import { PolyMesh, mergeMeshes, trianglesOf } from "../mesh/mesh.ts"
import type { Region } from "../mesh/outline.ts"
import { profileShape } from "../mesh/profile.ts"
import { autoDetail, refine, refinedFaces, refinedLike } from "../mesh/refine.ts"
import { type EdgeSel, type FaceSel, selectEdges, selectFaces } from "../mesh/select.ts"
import { softened } from "../mesh/soft.ts"
import { type Thickened, thicken } from "../mesh/thick.ts"
import { type ThickAsk, thickOf } from "../mesh/thickplan.ts"
import { wireframe } from "../mesh/wire.ts"
import { wrapOnto } from "../mesh/wrap.ts"
import type { Layer } from "../tex/types.ts"
import { anchorPoint } from "./anchor.ts"
import { KultureError } from "./errors.ts"
import { type Relief, sculpted } from "../mesh/relief.ts"
import { gid } from "./ident.ts"
import { memo as kept } from "./memo.ts"
import { derived } from "./attic.ts"
import { lazily } from "./lazy.ts"

const fine = lazily(import.meta.url)<typeof import("../mesh/fine.ts")>("../mesh/fine.ts")
const seaLater = lazily(import.meta.url)<typeof import("../mesh/sea.ts")>("../mesh/sea.ts")
const bevelLater = lazily(import.meta.url)<typeof import("../mesh/bevel.ts")>("../mesh/bevel.ts")
const cornersLater = lazily(import.meta.url)<typeof import("../mesh/corners.ts")>("../mesh/corners.ts")
const graft = lazily(import.meta.url)<typeof import("../mesh/graft.ts")>("../mesh/graft.ts")
const imprintLater = lazily(import.meta.url)<typeof import("../mesh/imprint.ts")>("../mesh/imprint.ts")
const reduceLater = lazily(import.meta.url)<typeof import("../mesh/reduce.ts")>("../mesh/reduce.ts")
const remeshLater = lazily(import.meta.url)<typeof import("../mesh/remesh.ts")>("../mesh/remesh.ts")

// ------------------------------------------------------------------ qué lleva cada uno

type Axis = 0 | 1 | 2
/**
 * Otro objeto del que depende un modificador, con su propia foto: la forma de un objeto sale solo de lo que él guarda. Tras cada operación,
 * src/core/live.ts la pone al día si el otro ha cambiado.
 */
export type Link = {
  /** De qué objeto sale; null si ya no existe: lo que hacía se queda como estaba. */
  readonly id: string | null
  /** De su espacio al del objeto que lo lleva. */
  readonly matrix: Mat4
}
/** Una herramienta de una booleana viva. */
export type BoolTool = Link & {
  /** Sus caras quedan en regiones `<prefix>.<su región>`. */
  readonly prefix: string
  readonly mesh: PolyMesh
  /** En qué ranura de material del objeto cae cada una de las suyas (sin ella, en la primera). */
  readonly slots?: readonly number[]
  /** Hasta cuántos grados se ven redondas sus aristas. */
  readonly smooth?: number
}
/** La curva que se sigue. */
export type Guide = Link & { readonly curve: CurveDef }
/** La superficie a la que se pega. */
export type Onto = Link & { readonly mesh: PolyMesh }

/** Cómo va algo sobre una curva: qué eje suyo va hacia delante, qué punto suyo la toca y cuánto se aparta (adelante, izquierda, arriba). */
type Riding = { along: Guide; axis: Axis; anchor?: string | Vec3; offset?: Vec3; range?: readonly [number, number] }
/** `slot`: ranura de material de las caras nuevas. */
type Paint = { slot?: number }

/** Cada uno puede tener su nombre: con él se anima, y vale aunque cambie de sitio en la pila. */
export type Modifier = { readonly name?: string } & (
  | { type: "mirror"; axis: Axis; offset: number; clip: boolean }
  | { type: "subdivision"; levels: number; simple: boolean; crease?: readonly { edges: EdgeSel; amount: number }[]; /** Lo esculpido en sus niveles, del más grueso al más fino. */ relief?: readonly Relief[] }
  | ({ type: "solidify" } & ThickAsk & Paint)
  | ({ type: "bevel"; width?: number; segments: number; angle: number; edges?: EdgeSel; /** Esquinas en vez de aristas. */ corners?: CornerSel; tag?: string } & Omit<BevelAsk, "width"> & Paint)
  | ({ type: "boolean"; mode: BoolMode; tools: readonly BoolTool[]; /** Qué es la pieza si tiene bordes abiertos. */ open?: OpenAs } & Paint)
  // Tres maneras de repetir: en fila (offset), en corro (around) y por una curva (along)
  | { type: "array"; count: number; offset: Vec3 }
  | { type: "array"; count: number; around: Axis; angle: number; center: Vec3; offset?: Vec3; turn: boolean }
  | ({ type: "array"; count?: number; spacing?: number; roll?: number; grow?: number; turn: boolean; upright?: boolean } & Riding)
  | ({ type: "curve"; fit: boolean } & Riding)
  | { type: "displace"; mask: Layer["mask"]; height: number; mid: number; detail?: number; direction?: Vec3; faces?: FaceSel; /** De la malla al espacio donde se lee la máscara. */ frame?: Mat4 }
  | ({ type: "deform"; faces?: FaceSel; segments?: number } & edit.Deform)
  | { type: "smooth"; iterations: number; factor: number; faces?: FaceSel }
  | { type: "decimate"; faces?: number; ratio?: number; error?: number }
  | { type: "remesh"; size?: number; sharp: number }
  | ({ type: "wire"; thickness: number; sides: number; edges?: EdgeSel; faces?: FaceSel; keep: boolean } & Paint)
  | { type: "wrap"; onto: Onto; gap: number; amount: number; direction?: Vec3; faces?: FaceSel; detail?: number }
  | ({ type: "lattice" } & Cage)
  | { type: "weld"; distance: number }
  | ({ type: "extrude"; faces?: FaceSel; edges?: EdgeSel; points?: PointSel; distance: number; direction?: Vec3; mode?: "region" | "individual"; scale?: number; rotate?: Vec3; steps?: number; width?: number; clean?: boolean; tag: string } & Paint)
  | ({ type: "inset"; faces: FaceSel; amount: number; depth: number; mode: "region" | "individual"; tag: string } & Paint)
  /** Un dibujo marcado: lo que se pidió, ya leído y con su sitio. `unit`: metros de la malla que hace cada uno del dibujo. */
  | ({ type: "imprint"; outline: unknown; drawing: readonly Region[]; /** `turn`: con cuántos grados se colocó; lo que se haya girado después lo gira el dibujo en su sitio. */ stamp: Stamp & { readonly unit: number; readonly turn?: number }; turn: number; wrap?: boolean; through: boolean; depth?: number; faces?: FaceSel; tag: string } & Paint)
  | { type: "slice"; axis: Axis; at: readonly number[]; clear?: "above" | "below"; cap: boolean; faces?: FaceSel }
  | ({ type: "wave" } & Wave)
  | ({ type: "sea" } & Sea)
  | ({ type: "build" } & Build & { frame?: Mat4 })
)
/** Los que solo mueven puntos admiten mandar a medias (`strength`) y no en todas partes por igual (`where`, una máscara). `frame`: de la malla al espacio donde se lee. */
type Partly = { readonly strength?: number; readonly where?: Layer["mask"]; readonly frame?: Mat4 }
export const PARTLY: readonly string[] = ["curve", "displace", "deform", "lattice", "wrap", "smooth", "wave", "sea"]

export type ModifierType = Modifier["type"]
type Of<T extends ModifierType> = Extract<Modifier, { type: T }>

// ------------------------------------------------------------------ de quién dependen

/** Los objetos de los que depende un modificador. */
export const linksOf = (m: Modifier): readonly (BoolTool | Guide | Onto)[] => (m.type === "boolean" ? m.tools : "along" in m ? [m.along] : m.type === "wrap" ? [m.onto] : [])
export const allLinks = (mods: readonly Modifier[]): (BoolTool | Guide | Onto)[] => mods.flatMap(linksOf)

/** Los mismos modificadores con sus vínculos cambiados por `fn`; si no cambia ninguno, la misma lista. */
export function editLinks(mods: readonly Modifier[], fn: <L extends BoolTool | Guide | Onto>(l: L) => L): readonly Modifier[] {
  let changed = false
  const out = mods.map((m): Modifier => {
    if (m.type === "boolean") {
      const tools = m.tools.map(fn)
      if (tools.every((t, i) => t === m.tools[i])) return m
      changed = true
      return { ...m, tools }
    }
    const old = "along" in m ? m.along : m.type === "wrap" ? m.onto : null, now = old && fn(old)
    if (now === old) return m
    changed = true
    return (m.type === "wrap" ? { ...m, onto: now } : { ...m, along: now }) as Modifier
  })
  return changed ? out : mods
}

// ------------------------------------------------------------------ aplicarlos

/**
 * La malla en un punto de la pila. `flat`: la misma, con sus mismas caras, donde se calcula su dibujo. Así la veta de una tabla sigue la curva
 * por la que se dobla y cada copia de una fila lleva la suya; sin él, el dibujo se calcula en la propia malla.
 */
type Stage = { readonly mesh: PolyMesh; readonly flat?: () => PolyMesh }
/** Lo que llega a un modificador; `smooth`: hasta cuántos grados se ven redondas las aristas del objeto. */
type Given = Stage & { readonly smooth: number }
/**
 * Lo que va mal en la pila. Se guarda con la forma, que comparten las copias, así que no lleva nombres: en el error, el objeto es "@" y sus
 * vínculos "@.0", "@.1"…; `idle` son las herramientas de una booleana que no llegan a tocarlo.
 */
export type Trouble = { readonly at: number; readonly error?: KultureError; readonly idle?: readonly number[] }
type Step = Stage & { /** La malla que llegó, con los mismos puntos que ha dejado: sin decirla, es la que llegó. */ readonly still?: PolyMesh; readonly trouble?: Omit<Trouble, "at">; /** Lo que conviene contar de cómo ha quedado. */ readonly note?: Readonly<Record<string, number>> }

const MOST = 3_000_000
const heavy = (faces: number, hint: string): void => {
  if (faces > MOST) throw new KultureError("too_heavy", `"@" pasaría a ${Math.round(faces / 1e5) / 10} millones de caras.`, { hint })
}
const once = <T>(make: () => T): (() => T) => {
  let v: T | undefined
  return () => (v ??= make())
}
/** Los vértices de otra malla en las caras de esta, si vienen de lo mismo. */
const like = (m: PolyMesh, other: PolyMesh): PolyMesh => (other.nv === m.nv && other.nf === m.nf && other.FV.length === m.FV.length ? m.withPositions(other.P) : m)
/** Un cambio de caras que no mira dónde está cada vértice: vale igual para la forma y para su dibujo. */
function both({ mesh, flat }: Stage, change: (m: PolyMesh) => PolyMesh): Stage {
  const out = change(mesh)
  return flat ? { mesh: out, flat: once(() => like(out, change(flat()))) } : { mesh: out }
}
/** Los vértices cambian de sitio, con unos cortes antes. Si `follows`, el dibujo se queda en la forma de antes y va con ellos. */
const moved = (s: Stage, mesh: PolyMesh, cuts: readonly Cuts[], follows: boolean): Stage => (s.flat || follows ? { mesh, flat: once(() => like(mesh, sliceAll(s.flat?.() ?? s.mesh, cuts))) } : { mesh })

function faces(m: PolyMesh, sel: FaceSel | undefined): edit.FaceMask | undefined {
  if (sel === undefined) return undefined
  const mask = selectFaces(m, sel)
  if (!edit.countMask(mask)) throw new KultureError("empty_selection", `\`faces\` no casa con ninguna cara de "@" tal como llega a ese modificador.`, { path: "faces", received: sel, hint: `Regiones ahí: ${Object.keys(m.regionCounts()).slice(0, 40).join(", ") || "(ninguna)"}.` })
  return mask
}
function edges(m: PolyMesh, sel: EdgeSel): Set<number> {
  const keys = selectEdges(m, sel)
  if (!keys.size) throw new KultureError("empty_selection", `\`edges\` no casa con ninguna arista de "@" tal como llega a ese modificador.`, { path: "edges", received: sel, hint: `Regiones ahí: ${Object.keys(m.regionCounts()).slice(0, 40).join(", ") || "(ninguna)"}. Vivas de más de 30°: ${selectEdges(m, { sharp: 30 }).size}.` })
  return keys
}
/** Las caras de unas regiones, a otra ranura de material. */
function painted(s: Stage, slot: number | undefined, regions: readonly string[]): Stage {
  if (slot === undefined) return s
  const { mesh } = s, own = mesh.regions.map((r) => regions.includes(r)), out = new PolyMesh(mesh.P, mesh.FO, mesh.FV, mesh.FR, mesh.FM.map((v, f) => (own[mesh.FR[f]] ? slot : v)), mesh.regions, mesh.soft)
  return s.flat ? { mesh: out, flat: once(() => like(out, s.flat!())) } : { mesh: out }
}

/** Dónde se apoya una pieza en la curva que sigue. */
const riding = (m: Riding, mesh: PolyMesh) => ({ axis: m.axis, anchor: typeof m.anchor === "string" ? anchorPoint(mesh.bbox(), m.anchor) : (m.anchor ?? ([0, 0, 0] as Vec3)), offset: m.offset ?? ([0, 0, 0] as Vec3) })
const guided = (m: Riding) => walkCurve(m.along.curve, m.along.matrix)

/** Lo que gira cada copia de un corro sobre la anterior: con la vuelta entera, la última no cae sobre la primera. */
export const ringStep = (m: { count: number; angle: number }): number => (m.count < 2 ? 0 : m.angle / (Math.abs(m.angle % 360) < 1e-9 ? m.count : m.count - 1))
/** Dónde va cada copia de un corro. */
function ring(m: Extract<Of<"array">, { around: Axis }>): Mat4[] {
  const step = ringStep(m), axis = [0, 1, 2].map((k) => +(k === m.around)) as Vec3
  return Array.from({ length: m.count }, (_, i) => {
    const turn = m4.rotationAxis(axis, step * i), up = v3.scale(m.offset ?? [0, 0, 0], i), spot = m4.point(turn, v3.neg(m.center))
    return m.turn ? m4.mul(m4.translation(v3.add(m.center, up)), m4.mul(turn, m4.translation(v3.neg(m.center)))) : m4.translation(v3.add(v3.add(m.center, spot), up))
  })
}

/** El tamaño de triángulo con el que algo se pega bien a una superficie curva: el mismo esté girado como esté. */
function wrapDetail(m: PolyMesh): number {
  const c = [0, 1, 2].map((k) => m.P.reduce((s, v, i) => (i % 3 === k ? s + v : s), 0) / m.nv) as Vec3
  let far = 0
  for (let v = 0; v < m.nv; v++) far = Math.max(far, v3.dist(m.vert(v), c))
  return far / 14
}

/** ¿Llega lo marcado a un canto vivo de la pieza? */
function reachesEdge(m: PolyMesh, inside: edit.FaceMask): boolean {
  const { one, two, many } = m.edges().flat(), N = m.faceNormals()
  for (let e = 0; e < one.length; e++) if (many[e] === 2 && inside[one[e]] !== inside[two[e]]) { const f = one[e] * 3, g = two[e] * 3; if (N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2] < 0.5) return true }
  return false
}
/** Un dibujo girado sobre su [0, 0], en contra del reloj. En una superficie redonda se enrolla ya girado, como una pegatina en una lata. */
function spun(drawing: readonly Region[], degrees: number): Region[] {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), turn = (l: Region["outer"]): Region["outer"] => l.map(([x, y]) => [x * c - y * s, x * s + y * c])
  return drawing.map((r) => ({ outer: turn(r.outer), holes: r.holes.map(turn) }))
}
/** Un dibujo marcado en una malla, hundido o en relieve. */
function pressed(s: Given, m: Of<"imprint">): Step {
  const round = m.stamp.radius ?? 0, drawing = m.stamp.turn === undefined || m.stamp.turn === m.turn ? m.drawing : spun(m.drawing, m.turn - m.stamp.turn), wide = round && drawing !== m.drawing ? drawing.reduce(([a, b], r) => r.outer.reduce(([a, b], [x]) => [Math.min(a, x), Math.max(b, x)], [a, b]), [Infinity, -Infinity]) : [0, 0]
  if (wide[1] - wide[0] > 2 * Math.PI * round) throw new KultureError("bad_params", "Girado así, el dibujo da más de una vuelta a la superficie: no cabe.", { path: "turn", hint: "Hazlo más pequeño." })
  const only = faces(s.mesh, m.faces), r = imprintLater().imprint(s.mesh, drawing, m.stamp, { tag: m.tag, through: m.through, only }), marked = edit.countMask(r.inside)
  if (!marked) throw new KultureError("no_effect", `El dibujo no cae en ninguna cara de "@" que mire hacia él.`, { path: "at", hint: "`facing` dice el lado y `at` el punto del mundo donde va su centro; `faces`, si está puesto, limita las caras." })
  const mesh = m.slot === undefined ? r.mesh : edit.setMaterialSlot(r.mesh, r.inside, m.slot), cut: Stage = s.flat ? { mesh, flat: once(() => like(mesh, r.like(s.flat!()))) } : { mesh }
  const { mesh: whole, flat } = m.depth ? both(cut, (x) => edit.extrudeFaces(x, r.inside, { distance: m.depth! * m.stamp.unit, tag: m.tag, ways: x === cut.mesh ? r.ways() : undefined })) : cut
  // Donde llega a un canto, sus paredes quedan pegadas a la cara de al otro lado: ahí se abre
  const bare = m.depth && !flat && reachesEdge(cut.mesh, r.inside) ? peel(whole) : { mesh: whole, from: undefined }
  // Lo que se hunde o sale va detrás de las caras que ya había: esas siguen redondas
  return { mesh: softened(bare.mesh, (f) => { const g = bare.from ? bare.from[f] : f; return g < r.from.length ? { mesh: s.mesh, face: r.from[g] } : null }, s.smooth), ...(flat ? { flat } : {}), note: { covered: r.covered, failed: r.failed, faces: marked } }
}

/** Un relieve a falta de decir cuánto sale: la malla ya partida, lo que vale la máscara en cada punto y hacia dónde va. */
type Ready = { key: string; from: PolyMesh | undefined; mesh: PolyMesh; flat: PolyMesh | undefined; mark: edit.FaceMask | undefined; values: Float64Array; normals: Float64Array }
const ready = derived<PolyMesh, Ready[]>()
const APPLY: { [K in ModifierType]: (s: Given, m: Of<K>) => Step } = {
  mirror: (s, m) => both(s, (x) => edit.mirror(x, m.axis, { offset: m.offset, clip: m.clip })),
  subdivision(s, m) {
    heavy(s.mesh.FV.length * 4 ** (m.levels - 1), "Baja `levels`.")
    // Viva del todo no se redondea nunca; a medias, unos niveles: cada uno deja el redondeo en la mitad
    const crease = new Map<number, number>()
    for (const c of m.crease ?? []) for (const k of edges(s.mesh, c.edges)) crease.set(k, Math.max(crease.get(k) ?? 0, c.amount >= 1 ? Infinity : c.amount * 4))
    const carved = m.relief?.filter((r) => r.level <= m.levels) ?? []
    if (!carved.length) return both(s, (x) => edit.subdivide(x, m.levels, m.simple, crease))
    // Por tramos: se divide hasta un nivel, se pone lo suyo y se sigue. El dibujo de las texturas se divide igual, sin lo esculpido
    let mesh = s.mesh, level = 0
    for (const r of carved) { mesh = sculpted(edit.subdivide(mesh, r.level - level, m.simple, level ? undefined : crease), r); level = r.level }
    return moved(s, m.levels > level ? edit.subdivide(mesh, m.levels - level, m.simple) : mesh, [], false)
  },
  solidify(s, m) {
    const plan = thickOf(s.mesh, m), notes: Thickened[] = [], out = painted(both(s, (x) => { const r = thicken(x, plan); notes.push(r); return r.mesh }), m.slot, ["inner", "rim"])
    return notes[0].thinned ? { ...out, note: { thinned: notes[0].thinned, least: notes[0].least } } : out
  },
  bevel(s, m) {
    if (m.corners !== undefined) { const list = cornersLater().selectCorners(s.mesh, m.corners), tag = m.tag ?? "corner"; return painted(both(s, (x) => cornersLater().bevelCorners(x, list, { width: m.width!, segments: m.segments, tag }).mesh), m.slot, [tag]) }
    const picked = m.edges !== undefined ? edges(s.mesh, m.edges) : m.widths?.length ? null : selectEdges(s.mesh, { sharp: m.angle }), { keys, opts } = bevelPlan(s.mesh, picked, m)
    return painted(both(s, (x) => bevelLater().bevelEdges(x, keys, { ...opts, segments: m.segments, tag: m.tag, smooth: s.smooth }).mesh), m.slot, [m.tag ?? "bevel"])
  },
  boolean(s, m) {
    let r
    try {
      r = graft().combine(m.mode, [{ name: "@", mesh: s.mesh, smooth: s.smooth }, ...m.tools.map((t, i) => ({
        name: `@.${i}`, mesh: t.mesh, matrix: t.matrix, smooth: t.smooth,
        region: (name: string) => (name ? `${t.prefix}.${name}` : t.prefix),
        material: (slot: number) => m.slot ?? t.slots?.[Math.min(slot, t.slots.length - 1)] ?? 0,
      }))], m.open)
    } catch (e) {
      throw e instanceof KultureError ? e : new KultureError("not_solid", (e as Error).message)
    }
    if (!r.mesh.nf) {
      const names = m.tools.map((_, i) => `"@.${i}"`).join(", ")
      throw new KultureError("empty_result", m.mode === "intersect" ? `"@" y ${names} no tienen nada en común: la intersección queda vacía.` : `${names} cubre a "@" entero: no quedaría nada.`, { hint: "Mira dónde está cada uno con ask { what: 'measure' }." })
    }
    const idle = m.mode === "difference" ? m.tools.flatMap((_, i) => (r.facesFrom[i + 1] ? [] : [i])) : []
    const capped = r.open.filter((x) => x.part || x.as === "solid").length
    return { mesh: r.mesh, ...(idle.length ? { trouble: { idle } } : {}), ...(capped || r.turned.length ? { note: { capped, turned: r.turned.length } } : {}) }
  },
  array(s, m) {
    let at: Mat4[], straight = false
    if ("along" in m) {
      const w = guided(m), { at: spots } = stops(w, m)
      heavy(spots.length * s.mesh.nf, "Baja `count` o sube `spacing`.")
      at = rowAlong(w, spots, riding(m, s.mesh), m)
    } else {
      heavy(m.count * s.mesh.nf, "Baja `count`.")
      straight = !("around" in m) || !m.turn
      at = "around" in m ? ring(m) : Array.from({ length: m.count }, (_, i) => m4.translation(v3.scale(m.offset, i)))
    }
    const mesh = mergeMeshes(at.map((matrix) => ({ mesh: s.mesh, matrix })))
    if (straight && !s.flat) return { mesh }
    // Giradas, cada copia lleva el dibujo como si siguiera derecha, en otro trozo: ni la veta cruza ni salen calcadas
    const far = boxSize(s.mesh.bbox())[0] * 1.05 + 1e-3
    return { mesh, flat: once(() => like(mesh, mergeMeshes(at.map((matrix, i) => ({ mesh: s.flat?.() ?? s.mesh, matrix: straight ? matrix : m4.translation([far * i, 0, 0]) }))))) }
  },
  curve(s, m) {
    const r = bendAlong(s.mesh, guided(m), { ...riding(m, s.mesh), fit: m.fit, range: m.range })
    heavy(r.mesh.nf, "La curva tiene muchos quiebros: baja su `curve`.")
    return { ...moved(s, r.mesh, r.cuts, true), still: sliceAll(s.mesh, r.cuts) }
  },
  displace(s, m) {
    // Partir la malla y leer la máscara es casi todo lo que cuesta, y no depende de cuánto sale: al animar la altura se hace una vez
    const key = JSON.stringify([m.mask, m.detail, m.faces, m.frame]), own = s.flat?.(), list = ready.get(s.mesh) ?? []
    let x = list.find((y) => y.key === key && y.from === own)
    if (!x) {
      const only = faces(s.mesh, m.faces), r = refine(s.mesh, m.detail ?? autoDetail(s.mesh, 40_000, only), { mask: only }), mark = only && refinedFaces(r, only)
      // La máscara se lee donde el dibujo: un relieve de ladrillos casa con su capa de ladrillos
      const flat = own && refinedLike(r, own.P), on = flat ?? r.mesh, tri = trianglesOf(on, 30)
      const { values } = maskAtVertices({ id: "", mesh: on, tri, smooth: 30, toTex: m.frame ?? m4.identity() }, m.mask, edit.vertexNormals(on, mark))
      x = { key, from: own, mesh: r.mesh, flat, mark, values, normals: edit.vertexNormals(r.mesh, mark) }
      ready.set(s.mesh, [x, ...list.slice(0, 1)])
    }
    const { flat, mark, values, normals, mesh: still } = x, way = m.direction && v3.norm(m.direction), { mesh } = pushOut(still, values, normals, { height: m.height, mid: m.mid, ...(way ? { direction: way } : {}), only: mark })
    return flat ? { mesh, still, flat: () => flat } : { mesh, still }
  },
  deform(s, m) {
    const curls = m.kind === "bend" || m.kind === "twist", cuts = curls && !m.faces ? evenCuts(s.mesh, m.axis, m.segments ?? Math.ceil(Math.abs(m.angle) / FACET)) : [], cut = sliceAll(s.mesh, cuts)
    // Doblada o retorcida, la veta va con la pieza; estrechada o hinchada, es la del bloque del que sale
    return { ...moved(s, edit.deform(cut, m, faces(cut, m.faces)), cuts, curls), still: cut }
  },
  smooth: (s, m) => moved(s, edit.smooth(s.mesh, { iterations: m.iterations, factor: m.factor, mask: faces(s.mesh, m.faces) }), [], false),
  decimate(s, m) {
    const tris = s.mesh.FV.length - 2 * s.mesh.nf, goal = Math.min(m.faces ?? (m.ratio === undefined ? 0 : Infinity), m.ratio === undefined ? Infinity : Math.round(tris * m.ratio))
    return tris <= goal ? s : { mesh: reduceLater().reduceWithin([{ mesh: s.mesh, limit: m.error }], goal, m.error).out[0].mesh }
  },
  remesh(s, m) {
    const size = m.size ?? Math.max(...boxSize(s.mesh.bbox())) / 80
    heavy(s.mesh.area() / (size * size), "Sube `size`.")
    const { mesh } = remeshLater().remesh(s.mesh, size, { sharp: m.sharp })
    if (!mesh.nf) throw new KultureError("empty_result", `"@" no encierra ningún volumen con cuadros de ${size} m.`, { path: "size", hint: "Si es una superficie abierta, dale grosor antes (solidify); si es una pieza fina, baja `size`." })
    return { mesh }
  },
  wire(s, m) {
    const keys = m.edges !== undefined ? edges(s.mesh, m.edges) : m.faces !== undefined ? edges(s.mesh, { of: m.faces }) : undefined
    const bars = painted({ mesh: wireframe(s.mesh, { thickness: m.thickness, sides: m.sides, keys }) }, m.slot, ["wire", "wire.joint"]).mesh
    return { mesh: m.keep ? mergeMeshes([{ mesh: s.mesh }, { mesh: bars }]) : bars }
  },
  wrap(s, m) {
    const only = faces(s.mesh, m.faces), r = refine(s.mesh, m.detail ?? wrapDetail(s.mesh), { mask: only }), w = wrapOnto(r.mesh, m.onto.mesh, m.onto.matrix, { gap: m.gap, amount: m.amount, direction: m.direction, mask: only && refinedFaces(r, only) })
    if (!w.reached) throw new KultureError("no_effect", `Desde "@", en esa dirección no se llega a "@.0".`, { path: "direction", hint: "Sin `direction`, cada punto va al más cercano de la otra superficie." })
    return { mesh: w.mesh, still: r.mesh, flat: once(() => like(w.mesh, refinedLike(r, (s.flat?.() ?? s.mesh).P))) }
  },
  lattice(s, m) {
    const r = lattice(s.mesh, m)
    return { ...moved(s, r.mesh, r.cuts, true), still: sliceAll(s.mesh, r.cuts) }
  },
  weld(s, m) {
    const { mesh, merged } = edit.weld(s.mesh, m.distance)
    return merged ? { mesh } : s
  },
  extrude(s, m) {
    const picked = m.points === undefined ? undefined : selectPoints(s.mesh, m.points)
    if (picked && !picked.size) throw new KultureError("empty_selection", '`points` no casa con ningún punto de "@" tal como llega a ese modificador.', { path: "points", received: m.points })
    const sel: PullOf = picked ? { points: picked } : m.edges !== undefined ? { edges: edges(s.mesh, m.edges) } : { faces: faces(s.mesh, m.faces)! }
    return painted(both(s, (x) => fine().extruded(x, sel, { ...m, smooth: s.smooth }).mesh), m.slot, [`${m.tag}.side`])
  },
  inset(s, m) {
    const mask = faces(s.mesh, m.faces)!
    const made: Inset[] = [], out = painted(both(s, (x) => { const r = insetFaces(x, mask, { ...m, smooth: s.smooth }); made.push(r); return r.mesh }), m.slot, [`${m.tag}.rim`]), { mesh: _, inner: _by, ...note } = made[0]
    return note.tight ? { ...out, note } : out
  },
  imprint(s, m) {
    // Es de lo más caro, y sin patrón detrás sale solo de la malla y de lo que dice él
    return s.flat ? pressed(s, m) : kept("dibujo", { mesh: s.mesh, m, smooth: s.smooth }, () => pressed(s, m))
  },
  slice(s, m) {
    const at = [...m.at].sort((a, b) => a - b)
    /** Con lo redondo tal como se veía antes de cortarlo. */
    const round = (out: PolyMesh, was: PolyMesh, from: readonly number[]): PolyMesh => softened(out, (f) => (from[f] >= 0 ? { mesh: was, face: from[f] } : null), s.smooth)
    if (!m.clear && !m.faces) {
      const u = Float64Array.from({ length: s.mesh.nv }, (_, v) => s.mesh.P[v * 3 + m.axis]), from: number[] = [], out = both(s, (x) => sliceMany(x, u, at, x === s.mesh ? from : undefined))
      return { ...out, mesh: round(out.mesh, s.mesh, from) }
    }
    const on = (v: number): Vec3 => [0, 1, 2].map((k) => (k === m.axis ? v : 0)) as Vec3
    return { mesh: at.reduce((x, v) => { const from: number[] = []; return round(edit.slicePlane(x, on(v), on(1), { mask: faces(x, m.faces), clear: m.clear, cap: m.cap && capped, from }), x, from) }, s.mesh) }
  },
  wave: (s, m) => moved(s, waved(s.mesh, m), [], true),
  sea: (s, m) => moved(s, seaLater().seaOn(s.mesh, m), [], true),
  build(s, m) {
    const on = builtFaces(s.mesh, m, m.frame), n = edit.countMask(on)
    return n === s.mesh.nf ? s : both(s, (x) => edit.deleteFaces(x, on.map((v) => 1 - v) as Uint8Array))
  },
}

// ------------------------------------------------------------------ y guardar lo hecho

/** Los que hay. */
export const MODIFIERS: Readonly<Record<ModifierType, unknown>> = APPLY

const memo = new WeakMap<Modifier, string>()
/** Lo que hace un modificador, en un texto: de sus vínculos cuenta la forma y el sitio, no el nombre. */
const keyOf = (m: Modifier): string => {
  let k = memo.get(m)
  if (k === undefined) memo.set(m, (k = JSON.stringify(m, function (this: object, name, v) {
    // Cómo se llame no cambia lo que hace
    if (name === "name" && this === m) return undefined
    if (name === "relief" && Array.isArray(v)) return v.map((r) => `#${gid(r)}`)
    if (v instanceof PolyMesh || (name === "curve" && v && typeof v === "object")) return `#${gid(v)}`
    return name === "id" && "matrix" in this ? undefined : v
  })))
  return k
}
/** Lo que hacen unos modificadores, en un texto: dos listas con el mismo texto dan la misma forma. */
export const modsKey = (mods: readonly Modifier[]): string => mods.map(keyOf).join("\n")

/** Los que cortan algo redondo miran cómo se ve. */
const SHADED: readonly ModifierType[] = ["boolean", "imprint", "slice", "bevel", "extrude", "inset"]
type Done = { key: string; flat: Stage["flat"]; out: Step }
/** Lo que vale cada máscara en los puntos de una malla: animar cuánto manda no la vuelve a leer. */
const read = derived<PolyMesh, { key: string; w: Float64Array }[]>()
function weightsFor(m: PolyMesh, where: Layer["mask"], frame: Mat4 | undefined): Float64Array {
  const key = JSON.stringify([where, frame]), list = read.get(m) ?? [], hit = list.find((x) => x.key === key)
  if (hit) return hit.w
  const w = weightsOn(m, where, frame)
  read.set(m, [{ key, w }, ...list.slice(0, 3)])
  return w
}
/** Lo hecho sobre cada malla. Va paso a paso: cambiar el último no repite los de antes, que pueden ser los caros. */
const steps = derived<PolyMesh, Done[]>()
function step(s: Given, m: Modifier): Step {
  const key = SHADED.includes(m.type) ? `${keyOf(m)} ${s.smooth}` : keyOf(m), list = steps.get(s.mesh) ?? [], hit = list.find((d) => d.key === key && d.flat === s.flat)
  if (hit) return hit.out
  const { strength = 1, where, frame, ...whole } = m as Modifier & Partly
  let out: Step
  try {
    if (s.mesh.nf && (strength !== 1 || where !== undefined) && PARTLY.includes(m.type)) {
      // Entero se hace una vez; cuánto se nota en cada punto es una mezcla, y animarlo no vuelve a doblar nada
      const full = step(s, (frame ? { ...whole, frame } : whole) as Modifier), still = full.still ?? s.mesh
      out = full.trouble?.error ? full : { ...full, mesh: between(still, full.mesh, strength, where === undefined ? null : weightsFor(still, where, frame)) }
    } else out = s.mesh.nf ? (APPLY[m.type] as (s: Given, m: Modifier) => Step)(s, m) : s
  } catch (e) {
    // Sin él: la malla sigue como llegó, y se cuenta
    out = { ...s, trouble: { error: e instanceof KultureError ? e : new KultureError("internal", `El modificador ${m.type} ha fallado: ${(e as Error).message}`) } }
  }
  // Se guardan los últimos, por si varias copias llevan modificadores distintos; si pesan, solo el de ahora
  const all = [{ key, flat: s.flat, out }, ...list.slice(0, 63)], room = Math.max(400_000, out.mesh.nf)
  let n = 0, used = 0
  while (n < all.length && (used += all[n].out.mesh.nf) <= room) n++
  steps.set(s.mesh, all.slice(0, Math.max(1, n)))
  return out
}

/** Suelta lo hecho sobre una malla que ya no está en la escena: colgando de ella, si el historial la guarda, se quedaría cada versión que vino después. */
export const forgetSteps = (m: PolyMesh): void => void steps.delete(m)

type Evaluated = Stage & { readonly trouble?: Trouble }
type Known = { base: PolyMesh; smooth: number; flat: Stage["flat"]; out: Evaluated }
const evaluated = derived<readonly Modifier[], Known>(), drawn = derived<readonly Modifier[], Known>()
/** Una malla con sus modificadores puestos, en su orden. `smooth`: hasta cuántos grados se ven redondas sus aristas. `flat`: si su dibujo se calcula en otra forma (la de una tela antes de coserla), cuál. */
export function evaluate(base: PolyMesh, mods: readonly Modifier[], smooth = 30, flat?: Stage["flat"]): Evaluated {
  const known = flat ? drawn : evaluated, hit = known.get(mods)
  if (hit?.base === base && hit.flat === flat && hit.smooth === smooth) return hit.out
  let s: Given = flat ? { mesh: base, flat, smooth } : { mesh: base, smooth }, trouble: Trouble | undefined
  mods.forEach((m, at) => {
    const r = step(s, m)
    // Un error manda sobre una herramienta que no llega
    if (r.trouble && (!trouble || (r.trouble.error && !trouble.error))) trouble = { at, ...r.trouble }
    s = r.flat ? { mesh: r.mesh, flat: r.flat, smooth } : { mesh: r.mesh, smooth }
  })
  const out: Evaluated = { mesh: s.mesh, ...(s.flat ? { flat: s.flat } : {}), ...(trouble ? { trouble } : {}) }
  known.set(mods, { base, smooth, flat, out })
  return out
}
/** Lo que hay que contar de lo que ha hecho uno de ellos. */
export const noted = (base: PolyMesh, mods: readonly Modifier[], i: number, smooth = 30): Readonly<Record<string, number>> => step({ ...evaluate(base, mods.slice(0, i), smooth), smooth }, mods[i]).note ?? {}

/** De cada región que solo existe por la pila, qué modificador la hace. */
export function regionsMade(base: PolyMesh, mods: readonly Modifier[], smooth = 30): Map<string, number> {
  const known = new Set(Object.keys(base.regionCounts())), out = new Map<string, number>()
  mods.forEach((_, i) => { for (const r of Object.keys(evaluate(base, mods.slice(0, i + 1), smooth).mesh.regionCounts())) if (!known.has(r)) (known.add(r), out.set(r, i)) })
  const last = evaluate(base, mods, smooth).mesh.regionCounts()
  for (const r of out.keys()) if (!(r in last)) out.delete(r)
  return out
}

// ------------------------------------------------------------------ con una matriz metida en la malla

/** ¿Habla de coordenadas o de direcciones, y no solo de regiones? Entonces no elige lo mismo si la malla cambia de sitio. */
const spatial = (sel: unknown): boolean => sel !== undefined && /"(where|box|near|facing|farthest|along|path)":|"[+-][xyz]"/.test(JSON.stringify(sel))

/** Los mismos modificadores para una malla que lleva ya una matriz dentro, o null si alguno no se puede expresar así. */
export function bakedMods(mods: readonly Modifier[], m: Mat4): readonly Modifier[] | null {
  const cols: Vec3[] = [0, 1, 2].map((k) => m4.dir(m, [+(k === 0), +(k === 1), +(k === 2)])), size = cols.map(v3.len), k = size[0], even = size.every((s) => Math.abs(s - k) <= 1e-9 * k)
  const square = even && [0, 1, 2].every((i) => Math.abs(v3.dot(cols[i], cols[(i + 1) % 3])) <= 1e-9 * k ** 2)
  /** Solo un tamaño y un sitio: sin girar ni reflejar. */
  const plain = square && cols.every((c, i) => Math.abs(c[i] - k) <= 1e-9 * k)
  const turned = (v: Vec3): Vec3 => m4.dir(m, v), link = <L extends Link>(l: L): L => ({ ...l, matrix: m4.mul(m, l.matrix) }), long = (v: number | undefined): number | undefined => (v === undefined ? undefined : v * k)
  const out: Modifier[] = []
  for (const mod of mods) {
    const sel = [("faces" in mod ? mod.faces : undefined), ("edges" in mod ? mod.edges : undefined), ("corners" in mod ? mod.corners : undefined), ("crease" in mod ? mod.crease : undefined)]
    if (sel.some(spatial)) return null
    switch (mod.type) {
      case "array":
        if (!("around" in mod) && !("along" in mod)) out.push({ ...mod, offset: turned(mod.offset) })
        else if (!plain) return null
        else if ("around" in mod) out.push({ ...mod, center: m4.point(m, mod.center), ...(mod.offset ? { offset: turned(mod.offset) } : {}) })
        else out.push({ ...mod, along: link(mod.along), spacing: long(mod.spacing), ...ridden(mod) })
        break
      case "curve":
        if (!plain) return null
        out.push({ ...mod, along: link(mod.along), ...ridden(mod) })
        break
      case "solidify":
        // Una fórmula habla de estas coordenadas
        if (!square || (typeof mod.vary === "string" ? !plain || /\b[xyz]\b/.test(mod.vary) : mod.vary?.some((z) => spatial(z.faces)))) return null
        out.push({ ...mod, thickness: mod.thickness * k, ...(Array.isArray(mod.vary) ? { vary: mod.vary.map((z) => ({ ...z, thickness: z.thickness * k })) } : {}) })
        break
      case "wire":
        if (!square) return null
        out.push({ ...mod, thickness: mod.thickness * k })
        break
      case "bevel":
        // Un ancho escrito como fórmula habla de estas coordenadas, y un perfil que empieza por la cara de arriba, de estos ejes
        if (!square || mod.widths?.some((w) => typeof w.width === "string" || spatial(w.edges)) || spatial(mod.from) || (mod.profile !== undefined && mod.from === undefined && !plain && !profileShape(mod.profile, mod.segments).even)) return null
        out.push({ ...mod, width: long(mod.width), ...(mod.radius === undefined ? {} : { radius: mod.radius * k }), ...(mod.widths ? { widths: mod.widths.map((w) => ({ ...w, width: (w.width as number) * k })) } : {}) })
        break
      case "mirror": {
        // El plano del espejo tiene que seguir siendo el de uno de los tres ejes
        const n = v3.norm(cols[mod.axis]), axis = [0, 1, 2].findIndex((c) => Math.abs(n[c]) > 1 - 1e-12)
        if (axis < 0 || [0, 1, 2].some((c) => c !== mod.axis && Math.abs(cols[c][axis]) > 1e-9 * size[c])) return null
        // Al recortar se queda siempre con el lado positivo
        if (mod.clip && n[axis] < 0) return null
        const at: Vec3 = [0, 0, 0]
        at[mod.axis] = mod.offset
        out.push({ ...mod, axis: axis as Axis, offset: m4.point(m, at)[axis] })
        break
      }
      case "boolean":
        out.push({ ...mod, tools: mod.tools.map(link) })
        break
      case "subdivision":
        // Los detalles van en los ejes de la superficie: girar no les hace nada y un tamaño los agranda igual. Al reflejar, las caras se numeran de otra manera
        if (mod.relief && (!square || m4.det3(m) < 0)) return null
        out.push(mod.relief ? { ...mod, relief: mod.relief.map((r) => ({ ...r, d: r.d.map((v) => v * k) })) } : mod)
        break
      case "smooth":
        out.push(mod)
        break
      case "displace":
        if (!square) return null
        out.push({ ...mod, height: mod.height * k, detail: long(mod.detail), ...(mod.direction ? { direction: turned(mod.direction) } : {}), frame: m4.mul(mod.frame ?? m4.identity(), m4.invert(m)) })
        break
      case "decimate": case "weld":
        if (!square) return null
        out.push(mod.type === "weld" ? { ...mod, distance: mod.distance * k } : { ...mod, error: long(mod.error) })
        break
      case "wrap":
        if (!square) return null
        out.push({ ...mod, onto: link(mod.onto), gap: mod.gap * k, detail: long(mod.detail), ...(mod.direction ? { direction: turned(mod.direction) } : {}) })
        break
      case "extrude":
        if (!square || (mod.rotate && !plain) || spatial(mod.edges) || spatial(mod.points)) return null
        out.push({ ...mod, distance: mod.distance * k, ...(mod.width === undefined ? {} : { width: mod.width * k }), ...(mod.direction ? { direction: turned(mod.direction) } : {}) })
        break
      case "inset":
        if (!square) return null
        out.push({ ...mod, amount: mod.amount * k, depth: mod.depth * k })
        break
      case "remesh":
        if (!plain) return null
        out.push({ ...mod, size: long(mod.size) })
        break
      case "imprint":
        if (mod.depth && !square) return null
        out.push({ ...mod, stamp: { ...mod.stamp, to: m4.mul(mod.stamp.to, m4.invert(m)), unit: mod.stamp.unit * k } })
        break
      case "slice":
        if (!plain) return null
        out.push({ ...mod, at: mod.at.map((v) => v * k + m[12 + mod.axis]) })
        break
      case "lattice":
        if (!plain) return null
        out.push({ ...mod, ...(mod.move ? { move: Object.fromEntries(Object.entries(mod.move).map(([n, v]) => [n, v3.scale(v, k)])) } : {}) })
        break
      case "deform":
        // El ruido se lee en cada punto: movido de sitio sería otro
        if (!plain || mod.kind === "noise" || mod.kind === "formula") return null
        out.push(mod.kind === "inflate" ? { ...mod, amount: mod.amount * k } : mod)
        break
      case "wave":
        if (!plain) return null
        out.push({ ...mod, height: mod.height * k, length: mod.length * k, ...(mod.center ? { center: m4.point(m, mod.center) } : {}), ...(mod.fade !== undefined ? { fade: mod.fade * k } : {}) })
        break
      case "sea":
        // El viento y las olas se miden en metros del mundo: otra escala u otro giro serían otro mar
        return null
      case "build":
        // Por un eje, el orden sale de dónde está cada cara: girada sería otro
        if (mod.order.length < 3 && !plain) return null
        out.push(mod.mask === undefined ? mod : { ...mod, frame: m4.mul(mod.frame ?? m4.identity(), m4.invert(m)) })
        break
    }
    // La máscara de dónde manda se sigue leyendo donde estaba
    const last = out[out.length - 1] as Modifier & Partly
    if (last.where !== undefined && last.type !== "displace") out[out.length - 1] = { ...last, frame: m4.mul(last.frame ?? m4.identity(), m4.invert(m)) } as Modifier
  }
  return out

  function ridden(r: Riding): Partial<Riding> {
    return { anchor: typeof r.anchor === "string" ? r.anchor : m4.point(m, r.anchor ?? [0, 0, 0]), ...(r.offset ? { offset: v3.scale(r.offset, k) } : {}), ...(r.range ? { range: [r.range[0] * k, r.range[1] * k] } : {}) }
  }
}
