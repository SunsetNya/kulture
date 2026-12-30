// Telas: manteles, cortinas, cojines y cualquier malla que deba caer, colgar o hincharse. El resultado es una malla
// quieta, que recuerda su patrón plano para que el dibujo de la tela siga los pliegues.

import { forcesFor } from "../core/force.ts"
import { type Box, type Mat4, type Vec3, boxCenter, boxSize, boxUnion, boxValid, emptyBox, boxGrow, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, type State, evaluatedMesh, hasPattern, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { takeAt, takeOf } from "../core/take.ts"
import { Probe } from "../query/probe.ts"
import { spaceIn, stateAtTime } from "../core/time.ts"
import { viewAt } from "./physics.ts"
import { MeshBuilder, PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { maskVertices, vertexNormals } from "../mesh/edit.ts"
import { selectFaces } from "../mesh/select.ts"
import { compileWhere } from "../mesh/where.ts"
import { refine } from "../mesh/refine.ts"
import { plane } from "../mesh/primitives.ts"
import { readOutline } from "../mesh/outline.ts"
import { sweepOutline } from "../mesh/shapes.ts"
import { CONTACTS, DEPTH, buildCollider, contactsOf, movingCollider } from "../cloth/collider.ts"
import { wayOut } from "../cloth/free.ts"
import type { ClothJob, ClothResult, Fabric } from "../cloth/solver.ts"
import { FABRICS } from "../cloth/fabrics.ts"
import { hashU32 } from "../tex/noise.ts"
import { list } from "../core/shared.ts"
import { playShapes, withoutFilm } from "./soft.ts"
import { placementDelta, placementParams } from "./util.ts"
import { lazily } from "../core/lazy.ts"

const reduceLater = lazily(import.meta.url)<typeof import("../mesh/reduce.ts")>("../mesh/reduce.ts")
const solver = lazily(import.meta.url)<typeof import("../cloth/solver.ts")>("../cloth/solver.ts")

const GRAVITY: Vec3 = [0, 0, -9.81]
const MAX_FACES = 40_000

const fabricParams = {
  fabric: S.str(`Tejido: ${Object.entries(FABRICS).map(([k, f]) => `${k} (${f.does})`).join("; ")}.`, { default: "linen" }),
  detail: S.num("Lado de los triángulos con los que se simula, en metros. Por defecto sale de la superficie; con 0.01–0.015 aparecen arrugas pequeñas (y tarda más).", { optional: true, min: 0.0005 }),
  thickness: S.num("Grosor de la tela en metros. 0 = una sola lámina, lo que necesita una tela translúcida. Por defecto, el del tejido si pasa de 1 mm.", { optional: true, min: 0, max: 0.1 }),
  against: S.refs("Con qué choca. Por defecto, con todo lo visible que tenga cerca.", { optional: true }),
  seed: S.int("Otra semilla da otros pliegues.", { default: 1 }),
}
const lookParams = {
  name: S.str("Nombre del objeto.", { optional: true }),
  material: S.mat("Material de la tela.", { optional: true }),
}

export function fabricOf(name: string): Fabric {
  const f = FABRICS[name]
  if (!f) throw new KultureError("bad_params", `No conozco el tejido "${name}".`, { path: "fabric", hint: `Tejidos: ${Object.keys(FABRICS).join(", ")}.${suggest(name, Object.keys(FABRICS))}` })
  return f
}

/** Grosor con el que se dibuja: el de una sábana no se ve, y como lámina pesa la mitad. */
const solid = (f: Fabric, asked?: number): number => asked ?? (f.thickness > 0.001 ? f.thickness : 0)

/** Con qué puede chocar una tela que ocupa `box`: lo visible que esté a su alcance o debajo. */
function obstacles(tx: Tx, box: Box, against: string[] | undefined, self: string[]) {
  const size = boxSize(box), side = Math.max(size[0], size[1], 0.2) * 0.75
  const reach: Box = { min: [box.min[0] - side, box.min[1] - side, -Infinity], max: [box.max[0] + side, box.max[1] + side, box.max[2] + 0.05] }
  const list = against
    ? against.map((id) => tx.obj(id)).flatMap((o) => (o.kind === "mesh" ? [o] : [...tx.objects.values()].filter((c) => isInside(tx, c, o.id))))
    : [...tx.objects.values()].filter((o) => {
        // Las fibras no paran una tela, y son cientos de miles
        if (o.kind !== "mesh" || !o.mesh || !isShown(tx.state, o) || self.includes(o.id) || o.tags.includes("strands")) return false
        const b = worldBox(tx.state, o)
        return boxValid(b) && [0, 1, 2].every((k) => b.min[k] <= reach.max[k] && b.max[k] >= reach.min[k])
      })
  const used = list.filter((o) => o.mesh && !self.includes(o.id))
  return { ids: used.map((o) => o.id), parts: used.map((o) => ({ mesh: evaluatedMesh(o), world: worldMatrix(tx.state, o) })) }
}
type Parts = ReturnType<typeof obstacles>["parts"]
/**
 * Una tela que cae. La misma no se simula dos veces (core/memo.ts): todo de lo que depende va en `job` y en `against`, menos cómo se sujeta, que es una
 * función y no se puede comparar. `held` lleva con ella los datos de los que sale.
 */
function drape(job: Omit<ClothJob, "collider" | "pin">, against: Parts | null, held?: { pin: ClothJob["pin"] | null; from: unknown }): ClothResult {
  return memo("tela", { job, against, held: held?.pin ? held.from : null }, () => solver().simulate({ ...job, collider: against && buildCollider(against), ...(held?.pin ? { pin: held.pin } : {}) }))
}
const isInside = (tx: Tx, o: Obj, root: string): boolean => {
  for (let p = o.parent; p; p = tx.objects.get(p)?.parent ?? null) if (p === root) return !!o.mesh
  return false
}

const boxOf = (x: ArrayLike<number>): Box => {
  const b = emptyBox()
  for (let i = 0; i < x.length; i += 3) boxGrow(b, [x[i], x[i + 1], x[i + 2]])
  return b
}
/** Unos puntos (tres números cada uno) llevados por una matriz. */
function moved(P: ArrayLike<number>, M: Mat4, out: Float64Array): Float64Array {
  for (let i = 0; i < out.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    for (let k = 0; k < 3; k++) out[i + k] = M[k] * x + M[k + 4] * y + M[k + 8] * z + M[k + 12]
  }
  return out
}
const areaOf = (m: PolyMesh): number => {
  let a = 0
  for (let f = 0; f < m.nf; f++) a += m.faceArea(f)
  return a
}
/** Lado por defecto: unos 6 000 triángulos (24 000 al alisar), sin bajar de 6 mm. */
const autoSize = (area: number, asked?: number): number => {
  const least = Math.sqrt((area * 4) / MAX_FACES)
  if (asked !== undefined && asked < least) throw new KultureError("bad_params", `Con triángulos de ${asked} m saldrían más de ${MAX_FACES} caras.`, { path: "detail", hint: `Para esta tela, de ${r3(least * 1.05)} en adelante.` })
  return asked ?? Math.max(0.006, Math.sqrt((area * 4) / 6_000))
}

/** Los apuntes por segundo de una tela que se graba. */
const FPS = 30
const filmParams = {
  record: S.bool("Guarda cómo cae o cómo ondea, como animación, desde el segundo `start`; en el documento queda como empieza.", { default: false }),
  start: S.num("Con record: en qué segundo empieza.", { default: 0, min: 0 }),
  wind: S.any("Viento: su velocidad [x, y, z] en m/s, o { v, gust }, con lo racheado que es de 0 a 1. 3, brisa; 8, viento; 15, vendaval.", { optional: true }),
}
function windOf(v: unknown): ClothJob["wind"] {
  if (v === undefined || v === null) return undefined
  const q = Array.isArray(v) ? { v } : (v as Record<string, unknown>), dir = q?.v, gust = (q as { gust?: unknown })?.gust ?? 0.35
  if (!q || typeof q !== "object" || Object.keys(q).some((k) => k !== "v" && k !== "gust") || !Array.isArray(dir) || dir.length !== 3 || !dir.every((x) => typeof x === "number" && Math.abs(x) <= 60) || typeof gust !== "number" || !(gust >= 0 && gust <= 1)) throw new KultureError("bad_params", "`wind` es [x, y, z] en m/s, hasta 60, o { v, gust }.", { path: "wind", received: v, example: { wind: [5, 0, 0] } })
  return dir.some((x) => x) ? { v: dir as Vec3, gust } : undefined
}
/**
 * Los apuntes de una tela, ya con su grosor, en el espacio de su objeto. Con `loop`, acaba como empieza: el principio se va fundiendo con lo
 * que venía después del final.
 */
function framesOf(r: ClothResult, thickness: number, into: (p: Float64Array) => Float64Array, loop: boolean): Float64Array[] {
  let all = r.frames!.map((x) => Float64Array.from(thicken(r.pattern, into(x), thickness).mesh.P))
  if (!loop) return all
  const tail = Math.min(Math.round(BLEND * FPS), Math.floor(all.length / 3)), n = all.length - tail
  all = all.slice(0, n).map((x, i) => { if (i >= tail) return x; const u = i / tail, k = u * u * (3 - 2 * u), y = all[n + i]; return x.map((v, j) => y[j] + (v - y[j]) * k) })
  return [...all, all[0]]
}
/** Lo que se funde el final con el principio, y lo que se deja correr antes de empezar a grabar algo que se repite. */
const BLEND = 0.6, WARM = 1.5
function played(tx: Tx, id: string, name: string, frames: Float64Array[], start: number, loop: boolean): Record<string, unknown> {
  const o = tx.obj(id), W = worldMatrix(tx.state, o), scale = Math.cbrt(Math.abs(m4.det3(W))), size = v3.len(boxSize(worldBox(tx.state, o))), near = loop ? 0.003 * size : Math.min(6e-4, 0.001 * size), kept = playShapes(tx, id, { name, start, fps: FPS, frames, near: near / scale, loop })
  if (kept.off * scale > Math.max(4 * near, 0.03 * size)) tx.warnings.push(`"${id}" se mueve tanto que la película se aparta hasta ${r3(kept.off * scale * 1000)} mm de lo calculado.`)
  return { play: name, start: r3(start), ...(loop ? { loop: r3((frames.length - 1) / FPS) } : { end: r3(start + (frames.length - 1) / FPS) }), shapes: kept.shapes }
}

/** Da grosor a la tela, la mitad hacia cada lado. El patrón se dobla igual: el dibujo es el mismo por las dos caras. */
export function thicken(m: PolyMesh, x: Float64Array, t: number): { mesh: PolyMesh; pattern: Float64Array } {
  const flat = m.P.slice()
  if (!(t > 0)) return { mesh: m.withPositions(x.slice()), pattern: flat }
  const posed = m.withPositions(x.slice()), N = vertexNormals(posed), F = vertexNormals(m), { nv, nf, FO, FV, FM } = m, corners = FV.length, P = new Float64Array(nv * 6), Q = new Float64Array(nv * 6)
  for (let i = 0; i < nv * 3; i++) {
    const up = N[i] * t * 0.5, out = F[i] * t * 0.5
    P[i] = x[i] + up
    P[i + nv * 3] = x[i] + -up
    Q[i] = flat[i] + out
    Q[i + nv * 3] = flat[i] + -out
  }
  // Las dos caras y, por cada arista suelta, el canto que las une
  const { a, b, one, many } = m.edges().flat(), rim: number[] = []
  for (let e = 0; e < a.length; e++) if (many[e] === 1) rim.push(e)
  const regions = [""], named = (name: string): number => { const i = regions.indexOf(name); return i < 0 ? regions.push(name) - 1 : i }, faces = nf * 2 + rim.length
  const O = new Int32Array(faces + 1), V = new Int32Array(corners * 2 + rim.length * 4), R = new Uint16Array(faces), M = new Uint16Array(faces), own = m.regions.map(() => -1)
  for (let f = 0; f < nf; f++) {
    const from = FO[f], to = FO[f + 1], r = m.FR[f]
    if (own[r] < 0) own[r] = named(m.regionOf(f) || "cloth")
    O[f + 1] = to
    O[nf + f + 1] = corners + to
    for (let k = from; k < to; k++) {
      V[k] = FV[k]
      V[corners + k] = FV[from + to - 1 - k] + nv
    }
    R[f] = own[r]
    M[f] = M[nf + f] = FM[f]
  }
  R.fill(named("inside"), nf, nf * 2)
  rim.forEach((e, i) => {
    const f = one[e], v = m.face(f), forward = v[(v.indexOf(a[e]) + 1) % v.length] === b[e], [p, q] = forward ? [a[e], b[e]] : [b[e], a[e]], g = nf * 2 + i
    V.set([q, p, p + nv, q + nv], corners * 2 + i * 4)
    O[g + 1] = corners * 2 + (i + 1) * 4
    R[g] = named("hem")
    M[g] = FM[f]
  })
  return { mesh: new PolyMesh(P, O, V, R, M, regions), pattern: Q }
}

type Made = { mesh: PolyMesh; pattern: Obj["pattern"]; at: Vec3 }
/** El resultado como objeto sin girar: su origen, el centro de la caja. */
function settle(r: ClothResult, thickness: number, region: string): Made {
  const named = r.pattern.regions.length > 1 ? r.pattern : new PolyMesh(r.pattern.P, r.pattern.FO, r.pattern.FV, r.pattern.FR.map(() => 1), r.pattern.FM, ["", region])
  const at = boxCenter(boxOf(r.positions)), x = r.positions.map((v, i) => v - at[i % 3]), out = thicken(named, x, thickness)
  return { mesh: out.mesh, pattern: { P: out.pattern, FV: out.mesh.FV }, at }
}

/** Lo que una IA necesita saber de la simulación, y avisos si algo no ha ido bien. */
function report(tx: Tx, id: string, r: Pick<ClothResult, "stats">, touching: string[], held = false) {
  const s = r.stats, box = worldBox(tx.state, tx.obj(id))
  if (s.inside > s.faces * 0.002 && s.depth > 0.001) tx.warnings.push(`"${id}" se mete hasta ${r3(s.depth * 1000)} mm en lo que toca, en ${s.inside} triángulos: baja \`detail\`, o empieza con la tela más separada.`)
  if (!s.still) tx.warnings.push(`"${id}" aún se movía al acabar (${r3(s.speed)} m/s)${touching.length || held ? ": sube `seconds`" : ": no tiene nada debajo ni está sujeta"}.`)
  if (s.stretch > 0.06) tx.warnings.push(`"${id}" ha quedado estirada un ${Math.round(s.stretch * 100)} %: hay puntos sujetos demasiado separados.`)
  tx.focus(id)
  return { id, faces: tx.obj(id).mesh!.nf, size: rv(boxSize(box)), min: rv(box.min), max: rv(box.max), still: s.still, stretch: `${r3(s.stretch * 100)} %`, touches: touching.slice(0, 12), regions: Object.keys(tx.obj(id).mesh!.regionCounts()) }
}
/** Una tela con grosor, otra vez en una lámina: a media distancia de sus dos caras o, si ya no casan una con otra (se ha reducido o recortado después), la de fuera. */
function oneLayer(m: PolyMesh, flat: number[]): { mesh: PolyMesh; flat: number[] } {
  const outer: number[] = [], inner: number[] = [], n = m.nv / 2
  for (let f = 0; f < m.nf; f++) { const r = m.regionOf(f); if (r === "inside") inner.push(f); else if (r !== "hem") outer.push(f) }
  // Cada cara de dentro, la de fuera del revés y con los vértices de la segunda mitad
  const paired = Number.isInteger(n) && inner.length === outer.length && outer.every((f, i) => { const a = m.face(f), b = m.face(inner[i]); return a.length === b.length && a.every((v, k) => v < n && b[a.length - 1 - k] === v + n) })
  const b = new MeshBuilder(), q: number[] = [], id = new Int32Array(m.nv).fill(-1), put = (v: number): number => {
    if (id[v] >= 0) return id[v]
    const mid = (l: ArrayLike<number>, k: number): number => (paired ? (l[v * 3 + k] + l[(v + n) * 3 + k]) / 2 : l[v * 3 + k])
    for (let k = 0; k < 3; k++) q.push(mid(flat, k))
    return (id[v] = b.vertex([mid(m.P, 0), mid(m.P, 1), mid(m.P, 2)]))
  }
  if (paired) for (let v = 0; v < n; v++) put(v)
  for (const f of outer) b.face(m.face(f).map(put), m.regionOf(f), m.FM[f])
  return { mesh: b.build(), flat: q }
}
/** Triángulos que salen por cada cuadro de `detail` de lado, de una pieza que no venía ya cortada: entre 16 y 30. Y a partir de cuántas veces eso se avisa de que sobran. */
const PER_SQUARE = 20, SPARE = 2
const trisOf = (m: PolyMesh): number => m.FV.length - 2 * m.nf
/** Una tela con sus triángulos justos y con su grosor. Se quitan de la lámina y el grosor se da después: cada cara tiene enfrente la suya, y volver a simularla funciona igual. `short`: por qué no ha llegado. */
function fewer(flat: PolyMesh, x: Float64Array, slim: number, W: Mat4, faces: number): { out: ReturnType<typeof thicken>; short: string } {
  const whole = thicken(flat, x, slim), posed = flat.withPositions(x)
  if (trisOf(whole.mesh) <= faces) return { out: whole, short: "" }
  let goal = slim > 0 ? Math.floor(faces / 2) : faces
  for (let k = 0; ; k++) {
    const { out: [r], torn } = reduceLater().reduceWithin([{ mesh: posed, matrix: W, pattern: flat.P }], goal), out = thicken(r.mesh.withPositions(r.pattern!), Float64Array.from(r.mesh.P), slim), over = trisOf(out.mesh) - faces
    // El canto que une las dos caras también cuenta, y hasta reducir no se sabe cuánto mide
    if (over <= 0 || torn || k === 4 || goal <= over) return { out, short: torn ? "con menos, la tela se cruza consigo misma y se verían agujeros" : "el resto son bordes y límites entre regiones, que ya no pueden perder más" }
    goal -= Math.ceil(over / 2)
  }
}
/** Lo que de verdad toca, para no enumerar la escena entera. */
function touched(tx: Tx, b: Box, ids: string[]): string[] {
  return ids.filter((id) => {
    const o = worldBox(tx.state, tx.obj(id))
    return [0, 1, 2].every((k) => o.min[k] <= b.max[k] + 0.01 && o.max[k] >= b.min[k] - 0.01)
  })
}

defineOp({
  name: "cloth.cover",
  label: "Cubrir con una tela",
  summary: "Echa una tela por encima de algo y la deja caer: manteles, sábanas, mantas, paños, fundas. Cae sobre todo lo que encuentre (platos incluidos). Regiones: cloth, inside, hem.",
  params: {
    ...lookParams,
    on: S.refs("Qué cubre: un objeto, un grupo o varios."),
    overhang: S.num("Cuánto cuelga por cada lado, en metros.", { default: 0.25, min: -10 }),
    size: S.vec2("Tamaño de la tela [x, y], en vez de overhang.", { optional: true }),
    shape: S.enum(["rect", "circle"], "Forma de la tela.", { default: "rect" }),
    turn: S.num("Grados que gira la tela sobre la vertical (45 = en rombo).", { default: 0 }),
    offset: S.vec2("Desplazamiento de la tela respecto al centro [x, y].", { default: [0, 0] }),
    ...fabricParams,
    ...filmParams,
    seconds: S.num("Segundos de caída como mucho.", { default: 2.5, min: 0.1, max: 20 }),
  },
  ahead: { home: import.meta.url, leaves: "object", worth: () => true },
  examples: [{ name: "mantel", on: "mesa", overhang: 0.25, fabric: "linen" }, { name: "manta", on: "sofa", size: [1.3, 1.7], turn: 12, fabric: "wool" }],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const fabric = fabricOf(p.fabric)
    let box = emptyBox()
    for (const id of p.on) box = boxUnion(box, worldBox(tx.state, tx.obj(id)))
    if (!boxValid(box)) throw new KultureError("bad_params", `"${p.on.join(", ")}" no tiene geometría que cubrir.`, { path: "on" })
    const s = boxSize(box), c = boxCenter(box), W = p.size?.[0] ?? s[0] + 2 * p.overhang, H = p.size?.[1] ?? s[1] + 2 * p.overhang
    if (!(W > 0.005 && H > 0.005)) throw new KultureError("bad_params", "La tela quedaría sin tamaño.", { path: "overhang" })
    const detail = autoSize(W * H, p.detail), pattern = sheet(W, H, detail, p.shape === "circle"), thick = solid(fabric, p.thickness), gap = 0.0015 + thick / 2
    // Lo que ya está puesto encima (una fuente, un libro) también queda debajo
    let top = box.max[2]
    const resting = [...tx.objects.values()].filter((o) => o.kind === "mesh" && isShown(tx.state, o) && !p.on.includes(o.id)).map((o) => worldBox(tx.state, o)).filter((b) => boxValid(b) && [0, 1].every((k) => (b.min[k] + b.max[k]) / 2 > box.min[k] && (b.min[k] + b.max[k]) / 2 < box.max[k])).sort((a, b) => a.min[2] - b.min[2])
    for (const b of resting) if (b.min[2] > box.min[2] + s[2] * 0.3 && b.min[2] < top + 0.02 && b.max[2] > top) top = b.max[2]
    const a = (p.turn * Math.PI) / 180, x = Float64Array.from(pattern.P)
    for (let i = 0; i < x.length; i += 3) {
      const u = x[i], v = x[i + 1]
      x[i] = c[0] + p.offset[0] + u * Math.cos(a) - v * Math.sin(a)
      x[i + 1] = c[1] + p.offset[1] + u * Math.sin(a) + v * Math.cos(a)
      x[i + 2] = top + gap + 0.004
    }
    const near = obstacles(tx, boxOf(x), p.against, [])
    const r = drape({ pattern, start: x, detail, fabric, gap, gravity: GRAVITY, seconds: p.seconds, self: true, seed: p.seed, wind: windOf(p.wind), ...(p.record ? { film: { fps: FPS, from: 0 } } : {}) }, near.parts)
    // Grabada, el documento se queda con cómo empieza
    const made = settle(p.record ? { ...r, positions: r.frames![0] } : r, thick, "cloth")
    const o = tx.add({ name: p.name ?? "tela", mesh: made.mesh, pattern: made.pattern, t: made.at, materials: p.material ? [p.material] : [], smooth: 180, tags: ["cloth"] })
    const film = p.record ? played(tx, o.id, "caer", framesOf(r, thick, (x) => x.map((v, i) => v - made.at[i % 3]), false), p.start, false) : {}
    return { ...report(tx, o.id, r, touched(tx, boxOf(r.positions), near.ids)), ...film }
  },
})

/** Tela plana de cuadros parecidos, del tamaño grueso con el que empieza la simulación. */
function sheet(W: number, H: number, detail: number, round = false): PolyMesh {
  let c = detail
  while ((W * H * 4) / (c * c) > 1600) c *= 2
  const n: [number, number] = [Math.max(2, Math.ceil(W / c)), Math.max(2, Math.ceil(H / c))], m = plane([W, H], n)
  if (!round) return m
  // Cuadrado → círculo conservando el reparto (Shirley y Chiu)
  const P = [...m.P]
  for (let i = 0; i < P.length; i += 3) {
    const u = (2 * P[i]) / W, v = (2 * P[i + 1]) / H, big = Math.abs(u) > Math.abs(v), r = big ? u : v, t = r === 0 ? 0 : big ? (Math.PI / 4) * (v / u) : Math.PI / 2 - (Math.PI / 4) * (u / v)
    P[i] = (r * Math.cos(t) * W) / 2
    P[i + 1] = (r * Math.sin(t) * H) / 2
  }
  return m.withPositions(P)
}

defineOp({
  name: "cloth.curtain",
  label: "Colgar una cortina",
  summary: "Cortina colgada de un riel, con sus ondas. `width` y `height` son el hueco que tapa; `fullness` es cuánta tela lleva (2 = el doble de ancha que el hueco). Las ondas necesitan sitio: deja 10 cm entre el riel y la pared. `at` es el centro del riel; cuelga hacia abajo, a lo ancho de X. Regiones: cloth (y inside, hem con grosor).",
  params: {
    ...lookParams,
    width: S.num("Ancho del riel que ocupa.", { min: 0.02 }),
    height: S.num("Caída, en metros.", { min: 0.02 }),
    at: S.vec3("Centro del riel en el mundo."),
    turn: S.num("Grados que gira el riel sobre la vertical (90 = a lo largo de Y).", { default: 0 }),
    fullness: S.num("Tela entre ancho del hueco: 1.5 discreta, 2 normal, 2.5 abundante.", { default: 2, min: 1.02, max: 4 }),
    folds: S.int("Número de ondas. Por defecto, una cada 12 cm.", { optional: true, min: 1, max: 200 }),
    tie: S.obj({
      height: S.num("Altura del recogido desde el bajo, en metros."),
      width: S.num("Ancho del haz recogido.", { default: 0.12, min: 0.02 }),
      side: S.enum(["left", "right", "center"], "Hacia dónde se recoge.", { default: "left" }),
    }, "Recogida con un alzapaños a cierta altura.", { optional: true }),
    ...fabricParams,
    thickness: S.num("Grosor en metros. 0 = una lámina, para que la luz la atraviese.", { default: 0, min: 0, max: 0.05 }),
    seconds: S.num("Segundos como mucho.", { default: 2, min: 0.1, max: 20 }),
  },
  ahead: { home: import.meta.url, leaves: "object", worth: () => true },
  examples: [{ name: "cortina", width: 0.8, height: 2.3, at: [0, 2, 2.4], fabric: "linen", fullness: 2.2 }, { name: "recogida", width: 0.7, height: 2.2, at: [-0.6, 2, 2.3], fabric: "velvet", tie: { height: 0.9, side: "left" } }],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const fabric = fabricOf(p.fabric), n = p.folds ?? Math.max(1, Math.round(p.width / 0.12)), W = p.width * p.fullness, H = p.height, rnd = (i: number, k: number) => (hashU32(i, k, p.seed + 31) >>> 8) / 16777216 - 0.5
    // Cada onda, un poco distinta: con todas iguales parece de plástico
    const span = Array.from({ length: n }, (_, i) => 1 + rnd(i, 1) * 0.35), total = span.reduce((a, b) => a + b, 0), edges = [0]
    for (const s of span) edges.push(edges[edges.length - 1] + (s / total) * p.width)
    const wave = (A: number): Vec3[] => {
      const out: Vec3[] = []
      for (let i = 0; i < n; i++)
        for (let k = 0; k < 32; k++) {
          const t = k / 32, a = A * (1 + rnd(i, 2) * 0.3)
          out.push([edges[i] + (edges[i + 1] - edges[i]) * t - p.width / 2, a * Math.sin(t * 2 * Math.PI), 0])
        }
      out.push([p.width / 2, 0, 0])
      return out
    }
    const length = (q: Vec3[]) => q.reduce((s, v, i) => (i ? s + v3.dist(v, q[i - 1]) : 0), 0)
    let lo = 0, hi = W
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (length(wave(mid)) < W) lo = mid
      else hi = mid
    }
    const line = wave(hi), acc = [0]
    for (let i = 1; i < line.length; i++) acc.push(acc[i - 1] + v3.dist(line[i], line[i - 1]))
    const spot = (u: number): Vec3 => {
      const d = Math.min(1, Math.max(0, u / W + 0.5)) * acc[acc.length - 1]
      let i = 1
      while (i < acc.length - 1 && acc[i] < d) i++
      return v3.lerp(line[i - 1], line[i], (d - acc[i - 1]) / (acc[i] - acc[i - 1] || 1))
    }
    const turn = (p.turn * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn)
    const world = (q: Vec3): Vec3 => [p.at[0] + q[0] * cos - q[1] * sin, p.at[1] + q[0] * sin + q[1] * cos, p.at[2] + q[2]]
    const detail = autoSize(W * H, p.detail)
    // El patrón queda en XY, con Y hacia arriba; la malla empieza ya ondulada, algo más abierta por abajo
    const pattern = sheet(W, H, Math.min(detail, W / n / 7)), x = Float64Array.from(pattern.P)
    for (let i = 0; i < x.length; i += 3) {
      const down = 0.5 - x[i + 1] / H, q = spot(x[i]), loose = down * down, k = Math.floor(((x[i] / W + 0.5) * n * 2))
      const g = world([q[0] + loose * 0.03 * Math.sin(q[0] * 9 + p.seed), q[1] * (1 + loose * 0.5 * rnd(k, 3)) + loose * 0.04 * Math.sin(q[0] * 5.3 + p.seed * 2), -down * H])
      for (let c = 0; c < 3; c++) x[i + c] = g[c]
    }
    const tie = p.tie, band = Math.max(0.02, detail * 1.2)
    if (tie && !(tie.height > 0.05 && tie.height < H - 0.05)) throw new KultureError("bad_params", `El recogido va entre el bajo y el riel: de 0.05 a ${r3(H - 0.05)} m.`, { path: "tie.height" })
    const side = tie ? (tie.side === "left" ? -1 : tie.side === "right" ? 1 : 0) * (p.width - tie.width) * 0.5 : 0
    const near = obstacles(tx, boxOf(x), p.against, []), deep = Math.max(...line.map((q) => Math.abs(q[1])))
    // Unas ondas que nacen metidas en la pared salen arrugadas: se dice cuánto separar el riel
    if (near.parts.length) {
      const inside = memo("ondas", { x, against: near.parts }, () => {
        const hit = new Float64Array(6 * CONTACTS), c = buildCollider(near.parts)
        let n = 0
        for (let i = 0; c && i < x.length; i += 3) if (contactsOf(c, x[i], x[i + 1], x[i + 2], 0.02, hit, 0) && DEPTH[0] < 0) n++
        return n
      })
      if (inside > x.length / 150) tx.warnings.push(`Las ondas salen ${r3(deep)} m a cada lado del riel y chocan con lo que hay detrás: separa el riel, baja \`fullness\` o sube \`folds\`.`)
    }
    // De dónde queda sujeta: sale de los parámetros y de las ondas, que también salen de ellos
    const r = drape({ pattern, start: x, detail, fabric, gap: 0.002 + p.thickness / 2, gravity: GRAVITY, seconds: p.seconds + (tie ? 1.5 : 0), self: true, seed: p.seed }, near.parts, {
      from: { at: p.at, turn: p.turn, width: p.width, tie, line, acc, W, H, band, side },
      pin: (flat, origin) => {
        if (flat[1] > H / 2 - 1e-6) return origin
        if (!tie || Math.abs(flat[1] + H / 2 - tie.height) > band) return null
        const q = spot(flat[0]), t = q[0] / p.width
        // El haz: las ondas se juntan sin perder su orden, y sube lo que se gasta en ir hacia el lado
        return world([side + t * tie.width, q[1] * 0.8, tie.height - H + 0.04 + Math.abs(side - q[0]) * 0.18])
      },
    })
    const made = settle(r, p.thickness, "cloth")
    const o = tx.add({ name: p.name ?? "cortina", mesh: made.mesh, pattern: made.pattern, t: made.at, materials: p.material ? [p.material] : [], smooth: 180, tags: ["cloth"] })
    return { ...report(tx, o.id, r, touched(tx, boxOf(r.positions), near.ids), true), folds: n, depth: r3(deep * 2), cloth: rv([W, H, 0]).slice(0, 2) }
  },
})

defineOp({
  name: "cloth.cushion",
  label: "Crear cojín",
  summary: "Dos telas cosidas por el borde y rellenas: cojines, almohadas, asientos blandos, sacos. Sale con las arrugas y las esquinas de un cojín de verdad. Con `settle` cae donde lo pongas y se apoya en lo que haya, también de canto contra un respaldo: el relleno le guarda la forma, y si nace metido en algo se saca antes. Regiones: top, bottom, piping.",
  params: {
    ...lookParams,
    size: S.vec2("Tamaño de la tela plana [x, y]: relleno, encoge un 10–15 %.", { default: [0.45, 0.45] }),
    fill: S.num("Relleno: 0.5 flojo, 0.85 normal, 1 a tope.", { default: 0.85, min: 0.05, max: 1.2 }),
    piping: S.num("Radio del vivo: el cordón cosido por el borde (0.004 en un cojín). 0 = sin él.", { default: 0, min: 0, max: 0.05 }),
    ...placementParams,
    rotate: S.vec3("Giro en grados [x, y, z].", { default: [0, 0, 0] }),
    settle: S.bool("Dejarlo caer desde donde está hasta que se apoye.", { default: false }),
    ...fabricParams,
    fabric: S.str(`Tejido: ${Object.keys(FABRICS).join(", ")}.`, { default: "cotton" }),
    seconds: S.num("Segundos de caída como mucho.", { default: 1.5, min: 0.1, max: 20 }),
  },
  ahead: { home: import.meta.url, leaves: "object", worth: () => true },
  examples: [{ name: "cojin", size: [0.45, 0.45], piping: 0.004, on: { object: "sofa", side: "top" }, settle: true }],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const fabric = fabricOf(p.fabric), [W, H] = p.size
    if (!(W > 0.01 && H > 0.01)) throw new KultureError("bad_params", "El cojín necesita un tamaño [x, y] de más de 1 cm.", { path: "size" })
    const detail = autoSize(W * H * 2, p.detail), one = sheet(W, H, detail), b = new MeshBuilder(), nv = one.nv, up: number[] = [], low: number[] = []
    // Los lados entran un poco hacia dentro, como los corta quien los cose: si no, las esquinas salen como orejas
    const taper = (u: number, v: number) => 1 - 0.035 * (1 - (2 * v) ** 2) * Math.min(1, Math.abs(2 * u) ** 3)
    for (let i = 0; i < nv; i++) {
      const u = one.P[i * 3], v = one.P[i * 3 + 1], q: Vec3 = [u * taper(u / W, v / H), v * taper(v / H, u / W), 0], rim = Math.abs(Math.abs(u) - W / 2) < 1e-9 || Math.abs(Math.abs(v) - H / 2) < 1e-9
      up.push(b.vertex(q))
      low.push(rim ? up[i] : b.vertex(q))
    }
    for (let f = 0; f < one.nf; f++) {
      // La diagonal de cada cuadro de esquina sale de la esquina: si no, su triángulo sería el mismo arriba y abajo
      const v = one.face(f), rim = v.map((q) => up[q] === low[q]), i = Math.max(0, v.findIndex((_, k) => rim[k] && rim[(k + 1) % 4] && rim[(k + 3) % 4])), q = [...v.slice(i), ...v.slice(0, i)]
      for (const t of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
        b.face(t.map((x) => up[x]), "top")
        b.face(t.map((x) => low[x]).reverse(), "bottom")
      }
    }
    const pattern = b.build(), x = Float64Array.from(pattern.P), seen = new Set(up)
    for (let i = 0; i < pattern.nv; i++) {
      const u = (2 * x[i * 3]) / W, v = (2 * x[i * 3 + 1]) / H, h = Math.min(W, H) * 0.03 * (1 - u * u) * (1 - v * v)
      x[i * 3 + 2] = seen.has(i) ? Math.max(h, 0) : -Math.max(h, 0)
    }
    const base: Omit<ClothJob, "start" | "seconds" | "collider" | "gravity"> = { pattern, detail, fabric, gap: 0.0015, fill: p.fill, self: false, seed: p.seed }
    let r = drape({ ...base, start: x, gravity: [0, 0, 0], seconds: 1.2, polish: !p.settle }, null)
    // En su sitio: se gira alrededor de su centro y se coloca por su caja
    const spin = m4.compose([0, 0, 0], p.rotate, [1, 1, 1]), put = (d: Vec3) => {
      for (let i = 0; i < r.positions.length; i += 3) for (let k = 0; k < 3; k++) r.positions[i + k] += d[k]
    }
    for (let i = 0; i < r.positions.length; i += 3) {
      const q = m4.point(spin, [r.positions[i], r.positions[i + 1], r.positions[i + 2]])
      for (let k = 0; k < 3; k++) r.positions[i + k] = q[k]
    }
    const delta = placementDelta(tx, boxOf(r.positions), p)
    if (delta) put(delta)
    let ids: string[] = []
    if (p.settle) {
      put([0, 0, 0.004])
      const near = obstacles(tx, boxOf(r.positions), p.against, [])
      ids = near.ids
      // Si nace metido en algo, primero se saca entero
      const walls = near.parts.length ? buildCollider(near.parts) : null, way = walls && wayOut(walls, r.positions, up.flatMap((a, i) => (a === low[i] ? [] : [[a, low[i]] as const])), base.gap, Math.min(W, H) * 0.75)
      if (way) put(way)
      const far = way ? v3.len(way) : 0
      if (walls && !way) tx.warnings.push(`"${p.name ?? "cojin"}" empieza muy metido en lo que hay a su alrededor y no encuentro por dónde sacarlo: puede acabar atravesándolo. Ponlo más arriba o más separado (\`at\`).`)
      else if (far > 0.005) tx.warnings.push(`"${p.name ?? "cojin"}" empezaba metido en algo: lo he sacado ${r3(far * 100)} cm antes de soltarlo.`)
      r = drape({ ...base, fabric: { ...fabric, friction: GRIP + 0.6 * fabric.friction }, pattern: r.pattern, start: r.positions, gravity: GRAVITY, seconds: p.seconds, single: true, body: FIRM * p.fill ** 2 }, near.parts)
    }
    const made = piped(settle(r, 0, "cloth"), p.piping)
    // La costura es un canto: no se funde el brillo de una cara con el de la otra
    const o = tx.add({ name: p.name ?? "cojin", mesh: made.mesh, pattern: made.pattern, t: made.at, materials: p.material ? [p.material] : [], smooth: 60, tags: ["cloth"] })
    return report(tx, o.id, r, touched(tx, boxOf(r.positions), ids))
  },
})

/** Cuánto tira un relleno a tope hacia la forma del cojín (`body` en cloth/solver.ts): de canto se tiene y se arruga abajo por su peso; a medio llenar, se vence. */
const FIRM = 0.006
/** Lo que se agarra de más algo mullido, que se amolda a lo que toca: con el rozamiento de la tela sola, un cojín apoyado en el respaldo resbalaba hasta quedar tumbado. */
const GRIP = 0.5

/** Añade un cordón por la costura entre las dos telas. */
function piped(made: Made, radius: number): Made {
  if (!(radius > 0)) return made
  const m = made.mesh, next = new Map<number, number[]>()
  for (const [key, f] of m.edges()) {
    if (f.length !== 2 || m.FR[f[0]] === m.FR[f[1]]) continue
    const [a, b] = m.edgeFromKey(key)
    next.set(a, [...(next.get(a) ?? []), b])
    next.set(b, [...(next.get(b) ?? []), a])
  }
  const loop: Vec3[] = [], first = next.keys().next().value
  for (let v = first, last = -1; v !== undefined; ) {
    loop.push(m.vert(v))
    const to = next.get(v)!.find((q) => q !== last)
    last = v
    v = to === first ? undefined : to
    if (loop.length > m.nv) return made
  }
  const cord = sweepOutline(readOutline({ circle: radius, segments: 8 }), loop, { closed: true }), b = new MeshBuilder(), base = m.nv
  for (const q of [m, cord]) for (let i = 0; i < q.nv; i++) b.vertex(q.vert(i))
  for (let f = 0; f < m.nf; f++) b.face(m.face(f), m.regionOf(f), m.FM[f])
  for (let f = 0; f < cord.nf; f++) b.face(cord.face(f).map((v) => v + base), "piping", 0)
  const mesh = b.build()
  return { ...made, mesh, pattern: { P: [...Array.from(made.pattern!.P), ...cord.P], FV: mesh.FV } }
}

const pinSpec = S.any(
  'Qué queda sujeto (uno o varios): { where: "z > 0.95" } con x, y, z locales; { points: [[x, y, z], …] } del mundo; { faces: "top" }; { border: true }. Con move: [x, y, z], scale: n | [x, y, z] o rotate: [x, y, z] lo sujeto se desplaza mientras cae (scale: [0.5, 1, 1] lo frunce).',
  { optional: true },
)
defineOp({
  name: "cloth.simulate",
  label: "Simular tela",
  summary: "Convierte cualquier malla en tela y la deja caer hasta que se queda quieta: chocando con lo que haya, colgando de lo que se sujete o hinchándose si es cerrada y lleva `fill`. Banderas, ropa, toldos, hamacas, globos. La malla de partida es el patrón: lo que mide es lo que medirá la tela.",
  params: {
    target: S.ref("Objeto de malla (una lámina, o una pieza cerrada si va rellena)."),
    pin: pinSpec,
    fill: S.num("Relleno de una pieza cerrada: 0.7 normal, 1 a tope.", { optional: true, min: 0.02, max: 1.2 }),
    gravity: S.vec3("Aceleración en m/s²: para un viento, `wind`.", { default: GRAVITY }),
    ...fabricParams,
    thickness: S.num("Grosor de la tela en metros (0 = lámina).", { default: 0, min: 0, max: 0.1 }),
    faces: S.int("Triángulos que quedan, como mucho: las que sobran se quitan donde no se nota, y el grosor va después, así que las dos caras no se cruzan. Sin decirlo salen todas, unas 20 por cada cuadro de `detail` de lado (el doble con grosor), o muchas más si la pieza ya venía cortada en tiras: entonces se avisa de cuántas bastan.", { optional: true, min: 20 }),
    ...filmParams,
    moving: S.bool("Con record: lo que toca la tela y lo que la sujeta se mueven como en la escena desde `start` (la manga de un brazo que se dobla, la capa de quien corre), y ella los sigue con su peso, su roce y su inercia. Cada punto sujeto va con quien diga `on` en su `pin`. Se guarda entera, a 60 fotogramas por segundo, con todas sus arrugas, y deja dos marcas para el material: `filo`, los lomos de los pliegues, y `hondo`, lo de dentro.", { default: false }),
    hold: S.num("Con moving, y la tela vinculada a un esqueleto (rig.bind): cuánto la sostiene lo que lleva dentro, un forro o un relleno, para que no pierda la forma: las veces por segundo que oscilaría al soltarla. 0, nada, cuelga; 4, una chaqueta suelta; 9, una acolchada.", { default: 0, min: 0, max: 60 }),
    cut: S.num("Con moving, y la tela vinculada a un esqueleto: un segundo de la escena en el que tiene que llegar sin estirarse: con el codo doblado, la manga mide por fuera lo que pide ese codo, y por dentro lo de siempre, que es lo que ahí se arruga.", { optional: true, min: 0 }),
    slack: S.num("Con moving: cuánto mide la tela de más: 1.04, un 4 %. Es lo que se arruga.", { default: 1, min: 0.8, max: 1.5 }),
    warm: S.num("Con moving: segundos que se asienta, con todo quieto como en `start`, antes de echar a andar.", { default: 1, min: 0, max: 10 }),
    pattern: S.ref("Una malla con las mismas caras que dice lo que mide la tela, si la de partida ya está arrugada o encogida. Sin decirlo, la de partida.", { optional: true }),
    keep: S.num("Cuánto recuerda los pliegues con los que empieza, de 0 a 1: una prenda muy usada los repite siempre en el mismo sitio, y con 0 tiende a quedarse lisa.", { default: 0, min: 0, max: 1 }),
    loop: S.bool("Con record: se repite sin que se note, para algo que ondea. `seconds` es lo que dura cada vuelta.", { default: false }),
    seconds: S.num("Segundos como mucho.", { default: 2.5, min: 0.1, max: 30 }),
  },
  ahead: { home: import.meta.url, leaves: "shape", worth: (p) => !p.record },
  examples: [{ target: "bandera", pin: { where: "x < -0.49" }, gravity: [6, 1, -9.81], fabric: "silk" }, { target: "toldo", pin: { points: [[-1, 0, 2], [1, 0, 2], [-1, 1, 1.7], [1, 1, 1.7]] } }],
  run(tx, p) {
    const o = tx.meshObj(p.target), fabric = fabricOf(p.fabric), W = worldMatrix(tx.state, o), scale = [0, 1, 2].map((k) => Math.hypot(W[k * 4], W[k * 4 + 1], W[k * 4 + 2]) || 1)
    if (o.modifiers.length) throw new KultureError("unsupported", `"${o.id}" lleva modificadores.`, { hint: "Aplícalos antes con modifier.apply." })
    // Una tela ya simulada vuelve a su patrón, y si tenía grosor se queda con su cara de fuera
    let mesh = o.mesh, flat = Array.from(hasPattern(o) ? o.pattern!.P : o.mesh.P)
    if (hasPattern(o) && mesh.regions.includes("hem")) ({ mesh, flat } = oneLayer(mesh, flat))
    if (p.pattern !== undefined) {
      const cut = tx.meshObj(p.pattern).mesh
      if (cut.nv !== mesh.nv || cut.nf !== mesh.nf) throw new KultureError("bad_params", `"${p.pattern}" no tiene las mismas caras que "${o.id}".`, { path: "pattern", hint: "Haz las dos igual (mesh.build con las mismas filas) y mueve solo los puntos." })
      flat = Array.from(cut.P, (v, i) => v * (Math.hypot(...m4.dir(worldMatrix(tx.state, tx.obj(p.pattern)), [i % 3 === 0 ? 1 : 0, i % 3 === 1 ? 1 : 0, i % 3 === 2 ? 1 : 0])) / scale[i % 3]))
    }
    if (p.moving) return alive(tx, o, p, mesh, flat, scale, fabric)
    if (p.loop && !p.record) throw new KultureError("bad_params", "`loop` va con `record`.", { path: "loop" })
    if (p.faces && p.record) throw new KultureError("bad_params", "`faces` no va con `record`: cada fotograma lleva los mismos vértices.", { path: "faces", hint: "Sube `detail`: es el lado de los triángulos." })
    const world = new Float64Array(mesh.nv * 3), near = obstacles(tx, boxOf(moved(mesh.P, W, world)), p.against, [o.id]), { target: _, name: __, material: ___, against: ____, start: _____, ...how } = p
    // Todo de lo que sale: la malla, su patrón, dónde está, cómo se pide y con qué choca
    const forces = forcesFor(tx.state, o.id, p.start, p.seconds + (p.record && p.loop ? WARM + BLEND : 0))
    const r = memo("suelta", { mesh, flat, W, how, against: near.parts, ...(forces ? { forces } : {}) }, () => {
      let pattern = mesh.withPositions(flat.map((v, i) => v * scale[i % 3]))
      const area = areaOf(pattern), detail = autoSize(area, p.detail)
      // Se afina ya al tamaño de partida, para que un punto sujeto tenga su vértice
      let coarse = detail
      while ((area * 4) / (coarse * coarse) > 1600) coarse *= 2
      const f0 = refine(pattern, coarse), local = [...mesh.P]
      pattern = f0.mesh
      for (let i = 0; i < f0.parents.length; i += 2) for (let k = 0; k < 3; k++) local.push((local[f0.parents[i] * 3 + k] + local[f0.parents[i + 1] * 3 + k]) / 2)
      const start = moved(local, W, new Float64Array(local.length)), pin = pins(p.pin, pattern.withPositions(local), Array.from(start), W)
      if (p.fill) for (const n of pattern.edges().flat().many) if (n === 1) throw new KultureError("bad_params", `"${o.id}" está abierta: el relleno se saldría.`, { path: "fill", hint: "Usa una pieza cerrada, o cloth.cushion." })
      const r = solver().simulate({ pattern, start, detail, fabric, collider: buildCollider(near.parts), gap: 0.0015 + p.thickness / 2, gravity: p.gravity, seconds: p.seconds + (p.record && p.loop ? WARM + BLEND : 0), self: !p.fill, seed: p.seed, keep: p.keep, wind: windOf(p.wind), ...(forces ? { forces } : {}), ...(p.record ? { film: { fps: FPS, from: p.loop ? WARM : 0 } } : {}), ...(p.fill ? { fill: p.fill } : {}), ...(pin ? { pin } : {}) })
      const inv = m4.invert(W), home = (w: Float64Array): Float64Array => moved(w, inv, new Float64Array(w.length)), slim = p.thickness / Math.cbrt(scale[0] * scale[1] * scale[2]), frames = p.record ? framesOf(r, slim, home, p.loop) : null, x = home(p.record ? r.frames![0] : r.positions)
      const named = r.pattern.regions.length > 1 ? r.pattern : new PolyMesh(r.pattern.P, r.pattern.FO, r.pattern.FV, r.pattern.FR.map(() => 1), r.pattern.FM, ["", "cloth"])
      const plain = named.withPositions(named.P.map((v, i) => v / scale[i % 3])), few = p.faces ? fewer(plain, x, slim, W, p.faces) : null
      return { out: few?.out ?? thicken(plain, x, slim), short: few?.short, frames, stats: r.stats, box: boxOf(r.positions), held: !!pin, enough: Math.ceil(((area / (detail * detail)) * PER_SQUARE * (slim > 0 ? 2 : 1)) / 1000) * 1000 }
    }), { out, frames } = r, left = trisOf(out.mesh)
    if (p.faces && left > p.faces) tx.warnings.push(`cloth.simulate: quedan ${left} triángulos y pedías ${p.faces}: ${r.short}.`)
    else if (!p.faces && !frames && left > r.enough * SPARE) tx.warnings.push(`"${o.id}" ha salido con ${left} triángulos y con ese \`detail\` bastan unos ${r.enough}: sobran ${left - r.enough}, porque la pieza ya venía cortada más fina o en tiras. No se ha quitado ninguno: con \`faces: ${r.enough}\` se quitan donde no se nota.`)
    // Lo que tuviera grabado de antes era de otra malla
    const { motion } = withoutFilm(o, WAVE)
    tx.update(o.id, { motion, mesh: frames ? out.mesh.withPositions([...frames[0]]) : out.mesh, pattern: { P: out.pattern, FV: out.mesh.FV }, clay: undefined, skin: undefined, morphs: undefined, smooth: 180 })
    const film = frames ? played(tx, o.id, WAVE, frames, p.start, p.loop) : {}
    if (frames && (p.wind || forces)) r.stats.still = true
    return { ...report(tx, o.id, r, touched(tx, r.box, near.ids), r.held), ...film }
  },
})

/**
 * Por dónde se dobla una tela, de media en toda la toma: `filo`, lo que asoma (los lomos, donde se gasta), y `hondo`, lo que queda dentro de los pliegues (donde se
 * junta la roña). Es lo que se aparta cada punto de la tela alisada a `size` metros, de 0 a 1.
 */
function creases(m: PolyMesh, frames: readonly Float64Array[], size: number): { filo: Float32Array; hondo: Float32Array } {
  const { a, b } = m.edges().flat(), { nv } = m, near = new Uint16Array(nv), sum = new Float64Array(nv), filo = list(Float32Array, nv), hondo = list(Float32Array, nv)
  for (let e = 0; e < a.length; e++) near[a[e]]++, near[b[e]]++
  let edge = 0
  for (let e = 0; e < a.length; e++) edge += Math.hypot(frames[0][a[e] * 3] - frames[0][b[e] * 3], frames[0][a[e] * 3 + 1] - frames[0][b[e] * 3 + 1], frames[0][a[e] * 3 + 2] - frames[0][b[e] * 3 + 2]) / a.length
  const times = Math.max(2, Math.min(40, Math.round(2 * (size / edge) ** 2))), some = frames.filter((_, i) => i % Math.max(1, Math.floor(frames.length / 8)) === 0)
  for (const x of some) {
    let P = Float64Array.from(x), Q = new Float64Array(nv * 3)
    for (let n = 0; n < times; n++) {
      Q.fill(0)
      for (let e = 0; e < a.length; e++) { const i = a[e] * 3, j = b[e] * 3; Q[i] += P[j]; Q[i + 1] += P[j + 1]; Q[i + 2] += P[j + 2]; Q[j] += P[i]; Q[j + 1] += P[i + 1]; Q[j + 2] += P[i + 2] }
      for (let v = 0, i = 0; v < nv; v++, i += 3) { const k = 0.5 / Math.max(1, near[v]); Q[i] = Q[i] * k + P[i] / 2; Q[i + 1] = Q[i + 1] * k + P[i + 1] / 2; Q[i + 2] = Q[i + 2] * k + P[i + 2] / 2 }
      ;[P, Q] = [Q, P]
    }
    const N = vertexNormals(m.withPositions(P))
    for (let v = 0, i = 0; v < nv; v++, i += 3) sum[v] += ((x[i] - P[i]) * N[i] + (x[i + 1] - P[i + 1]) * N[i + 1] + (x[i + 2] - P[i + 2]) * N[i + 2]) / some.length
  }
  for (let v = 0; v < nv; v++) (filo[v] = Math.max(0, Math.min(1, sum[v] / (0.3 * size)))), (hondo[v] = Math.max(0, Math.min(1, -sum[v] / (0.3 * size))))
  return { filo, hondo }
}

/** Los fotogramas por segundo de una tela en marcha: los de la simulación. */
const LIVE = 60
/** Una tela que va con lo que se mueve. Se calcula en el mundo, y se guarda en el espacio de quien la lleva: así lo que se mueve entera no gasta precisión. */
function alive(tx: Tx, o: Obj, p: Record<string, any>, mesh: PolyMesh, flat: number[], scale: number[], fabric: Fabric) {
  for (const [k, no] of [["loop", p.loop], ["faces", p.faces], ["fill", p.fill]] as const) if (no) throw new KultureError("bad_params", `\`${k}\` no va con \`moving\`.`, { path: k })
  if (!p.record) throw new KultureError("bad_params", "`moving` va con `record`.", { path: "moving", example: { target: "manga", record: true, moving: true, start: 2, seconds: 1.5, pin: { where: "z > 0.3", on: "brazo" } } })
  tx.update(o.id, { ...withoutFilm(o, WAVE), ...(o.morphs?.take ? { morphs: undefined } : {}) })
  const warm = Math.round(p.warm * LIVE), count = Math.round(p.seconds * LIVE), moment = (frame: number): State => stateAtTime(tx.state, p.start + Math.max(0, frame - warm) / LIVE), mine = (frame: number): Mat4 => { const s = moment(frame); return worldMatrix(s, s.objects.get(o.id)!) }
  // Vinculada a un esqueleto, parte de donde la llevan sus huesos
  const led = !!o.skin, at = (frame: number): Float64Array => { const s = moment(frame), x = s.objects.get(o.id)!; return moved(evaluatedMesh(x).P, worldMatrix(s, x), new Float64Array(mesh.nv * 3)) }
  if (!led) for (const k of ["hold", "cut"]) if (p[k]) throw new KultureError("bad_params", `\`${k}\` necesita una tela vinculada a un esqueleto.`, { path: k, hint: `Antes, rig.bind { target: "${o.id}", rig: … }: así se sabe a dónde la llevan los huesos.` })
  const cut = p.cut === undefined ? null : ((): Float64Array => { const s = stateAtTime(tx.state, p.cut), x = s.objects.get(o.id)!; return moved(evaluatedMesh(x).P, worldMatrix(s, x), new Float64Array(mesh.nv * 3)) })()
  const W = mine(0), pattern = mesh.withPositions(flat.map((v, i) => v * scale[i % 3] * p.slack)), start = led ? at(0) : moved(mesh.P, W, new Float64Array(mesh.nv * 3)), near = obstacles({ ...viewAt(tx, p.start) } as unknown as Tx, boxOf(start), p.against, [o.id])
  // Quién lleva cada punto sujeto: lo que haya dicho `on` y, sin decirlo, nadie: se queda donde está
  const defs = p.pin === undefined || p.pin === null ? [] : Array.isArray(p.pin) ? p.pin : [p.pin], held = defs.map((d: any, i: number) => {
    const { on, ...rest } = d ?? {}, spot = on === undefined ? null : typeof on === "string" ? { on } : on, path = `${Array.isArray(p.pin) ? `pin[${i}]` : "pin"}.on`
    if (spot && (typeof spot !== "object" || typeof spot.on !== "string")) throw new KultureError("bad_params", `\`${path}\` es el objeto que lo lleva, o { on: "esqueleto", bone: "hueso" }.`, { path, received: on })
    const who = spot && { on: tx.obj(spot.on).id, ...(spot.bone === undefined ? {} : { bone: String(spot.bone) }), at: [0, 0, 0] as Vec3 }, first = who && spaceIn(moment(0), who)
    if (who && !first) throw new KultureError("not_found", `"${who.on}" no tiene ningún hueso "${spot.bone}".`, { path })
    const known = new Map<number, Mat4>(), back = first && m4.invert(first), ride = (frame: number): Mat4 | null => {
      if (!who) return null
      let M = known.get(frame)
      if (!M) known.set(frame, (M = m4.mul(spaceIn(moment(frame), who)!, back!)))
      return M
    }
    return { of: pins(rest, pattern.withPositions(mesh.P), Array.from(start), W)!, ride }
  })
  const pin = held.length ? (flat: Vec3, origin: Vec3): Vec3 | null => { for (const h of held) if (h.of(flat, origin)) return origin; return null } : undefined
  const mates = new Map<string, number>()
  let carried: { frame: number; P: Float64Array } | null = null
  const whose = new Map<string, (typeof held)[number]>(), spot = (q: Vec3, frame: number): Vec3 => { const key = q.join(); let h = whose.get(key); if (!h) whose.set(key, (h = held.find((x: (typeof held)[number]) => x.of(q, q))!)); const M = h.ride(frame)
    if (M || !led) return M ? m4.point(M, q) : q
    // Sin `on`, a un punto vinculado lo lleva su esqueleto
    let v = mates.get(key)
    if (v === undefined) { v = 0; for (let i = 0, best = Infinity; i < mesh.nv; i++) { const d = (start[i * 3] - q[0]) ** 2 + (start[i * 3 + 1] - q[1]) ** 2 + (start[i * 3 + 2] - q[2]) ** 2; if (d < best) (best = d), (v = i) } mates.set(key, v) }
    if (carried?.frame !== frame) carried = { frame, P: at(frame) }
    return [q[0] + carried.P[v * 3] - start[v * 3], q[1] + carried.P[v * 3 + 1] - start[v * 3 + 1], q[2] + carried.P[v * 3 + 2] - start[v * 3 + 2]]
  }
  const forces = forcesFor(tx.state, o.id, Math.max(0, p.start - warm / LIVE), (warm + count) / LIVE)
  const walls = movingCollider((frame) => { const s = moment(frame); return near.ids.map((id) => { const x = s.objects.get(id)!; return { mesh: evaluatedMesh(x), world: worldMatrix(s, x) } }) })
  const detail = p.detail ?? Math.max(0.006, Math.sqrt((areaOf(pattern) * 4) / 24_000)), r = solver().simulate({ pattern, start, detail, fabric, collider: null, gap: 0.0015 + p.thickness / 2, gravity: p.gravity, seconds: (warm + count) / LIVE, self: true, seed: p.seed, wind: windOf(p.wind), ...(forces ? { forces } : {}), keep: p.keep, film: { fps: LIVE, from: warm / LIVE }, moving: { walls, spot, ...(p.hold ? { hold: { to: at, hertz: p.hold } } : {}) }, ...(cut ? { reach: cut.map((v) => v * p.slack) } : {}), ...(pin ? { pin } : {}) })
  if (!r.frames!.every((f) => Number.isFinite(f[0]))) throw new KultureError("internal", "La tela se ha desbocado y no se ha guardado nada.", { hint: "Más `warm`, menos detalle, o menos cosas con las que choque (`against`)." })
  const slim = p.thickness / Math.cbrt(scale[0] * scale[1] * scale[2]), plain = r.pattern.withPositions(r.pattern.P.map((v, i) => v / scale[i % 3]))
  let done: ReturnType<typeof thicken> | null = null
  const frames = r.frames!.map((f, i) => { const made = thicken(plain, moved(f, m4.invert(mine(warm + i)), new Float64Array(f.length)), slim); done ??= made; return made.mesh.P }), out = done!, first = out.mesh, take = takeOf(frames, p.start, LIVE)
  tx.update(o.id, { mesh: first, pattern: { P: out.pattern, FV: first.FV }, clay: undefined, skin: undefined, morphs: { mesh: first, keys: {}, on: {}, take }, marks: { FV: first.FV, of: creases(r.pattern, r.frames!, 8 * detail) as unknown as { [k: string]: Float32Array } }, smooth: 180 })
  return { ...report(tx, o.id, { stats: { ...r.stats, still: true } }, near.ids, !!pin), play: "en marcha", start: r3(p.start), end: r3(p.start + count / LIVE), frames: frames.length }
}

/** Cómo se llama la animación de una tela simulada. */
const WAVE = "ondear"

/** Los trozos de una malla que no se tocan: de cuál es cada vértice, lo que mide el lado mayor de cada uno y su centro. */
function piecesOf(m: PolyMesh): { of: Int32Array; size: number[]; middle: Vec3[] } {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), top = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f] + 1; k < m.FO[f + 1]; k++) up[top(m.FV[k])] = top(m.FV[m.FO[f]])
  const ids = new Map<number, number>(), of = new Int32Array(m.nv), boxes: Box[] = []
  for (let v = 0; v < m.nv; v++) { const r = top(v); let k = ids.get(r); if (k === undefined) ids.set(r, (k = boxes.push(emptyBox()) - 1)); of[v] = k; boxGrow(boxes[k], m.vert(v)) }
  return { of, size: boxes.map((b) => Math.max(...boxSize(b))), middle: boxes.map(boxCenter) }
}

defineOp({
  name: "cloth.attach",
  label: "Pegar a una tela en marcha",
  summary: "Cose algo a una tela en marcha (cloth.simulate con moving): pespuntes, botones, un parche, un cordón, una mancha de barro. Se deja puesto encima, con la tela como está en el documento, y desde entonces cada punto suyo va con el trozo de tela que tiene debajo, arrugas incluidas.",
  params: { target: S.refs("Qué se cose: una malla o varias, ya en su sitio."), to: S.ref("La tela."), rigid: S.bool("Cada pieza suelta va entera, sin doblarse. Sin decirlo, las que miden menos de 2 cm (botones, puntadas) y no las mayores (un parche, un cordón).", { optional: true }) },
  examples: [{ target: ["boton-1", "boton-2"], to: "camisa" }],
  run(tx, p) {
    const cloth = tx.meshObj(p.to), take = cloth.morphs?.take, C = cloth.mesh
    if (!take || cloth.morphs!.mesh.FV !== C.FV) throw new KultureError("wrong_kind", `"${cloth.id}" no es una tela en marcha.`, { path: "to", hint: "Antes, cloth.simulate { target, record: true, moving: true }. A una malla con esqueleto se le pega con rig.bind { target, like }." })
    const W = worldMatrix(tx.state, cloth), inv = m4.invert(W), tri = trianglesOf(C, 180), probe = new Probe(tri.positions, tri.normals).many(), spots = take.frames.map((_, i) => { const P = takeAt(take, i); return { P, N: vertexNormals(C.withPositions(P)) } }), first = { P: C.P, N: vertexNormals(C) }
    const out = (p.target as string[]).map((id) => {
      const o = tx.meshObj(id)
      if (o.id === cloth.id || o.modifiers.length || o.skin) throw new KultureError("unsupported", `"${o.id}" ${o.id === cloth.id ? "es la propia tela" : o.skin ? "ya va con un esqueleto" : "lleva modificadores"}.`, { path: "target", ...(o.modifiers.length ? { hint: "Aplícalos antes con modifier.apply." } : {}) })
      const M = m4.mul(inv, worldMatrix(tx.state, o)), mesh = o.mesh.transformed(M), { nv } = mesh, V = new Int32Array(nv * 3), B = new Float64Array(nv * 6)
      let off = 0
      /** El suelo de un punto (dónde está, y hacia dónde van su normal y los dos lados del triángulo): doce números en `G`. Son miles de puntos por cientos de fotogramas: sin listas intermedias. */
      const G = new Float64Array(12), ground = (P: ArrayLike<number>, N: ArrayLike<number>, i: number): void => {
        const a = V[i * 3] * 3, b = V[i * 3 + 1] * 3, c = V[i * 3 + 2] * 3, j = B[i * 6], k = B[i * 6 + 1], l = B[i * 6 + 2]
        let nx = j * N[a] + k * N[b] + l * N[c], ny = j * N[a + 1] + k * N[b + 1] + l * N[c + 1], nz = j * N[a + 2] + k * N[b + 2] + l * N[c + 2], d = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
        ;(nx *= d), (ny *= d), (nz *= d)
        let ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2]
        d = ux * nx + uy * ny + uz * nz
        ;(ux -= d * nx), (uy -= d * ny), (uz -= d * nz)
        d = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1)
        ;(ux *= d), (uy *= d), (uz *= d)
        for (let e = 0; e < 3; e++) G[e] = j * P[a + e] + k * P[b + e] + l * P[c + e]
        ;(G[3] = nx), (G[4] = ny), (G[5] = nz), (G[6] = ux), (G[7] = uy), (G[8] = uz), (G[9] = ny * uz - nz * uy), (G[10] = nz * ux - nx * uz), (G[11] = nx * uy - ny * ux)
      }
      // Las piezas sueltas, y las que van enteras: a esas las lleva el trozo de tela que hay debajo de su centro
      const { of, size, middle } = piecesOf(mesh), scale = Math.cbrt(Math.abs(m4.det3(W))), under = middle.map((q, k) => (p.rigid ?? size[k] * scale < 0.02 ? { ...probe.nearest(q)! } : null))
      for (let i = 0; i < nv; i++) {
        const q = mesh.vert(i), hit = under[of[i]] ?? probe.nearest(q)!, k = [1 - hit.u - hit.v, hit.u, hit.v]
        for (let c = 0; c < 3; c++) (V[i * 3 + c] = tri.triVert[hit.tri * 3 + c]), (B[i * 6 + c] = k[c])
        ground(first.P, first.N, i)
        const x = q[0] - G[0], y = q[1] - G[1], z = q[2] - G[2]
        off = Math.max(off, Math.sqrt(x * x + y * y + z * z))
        for (let c = 0; c < 3; c++) B[i * 6 + 3 + c] = x * G[3 + c * 3] + y * G[4 + c * 3] + z * G[5 + c * 3]
      }
      const frames = spots.map((S) => {
        const P = new Float64Array(nv * 3)
        for (let i = 0; i < nv; i++) { ground(S.P, S.N, i); const h = B[i * 6 + 3], x = B[i * 6 + 4], y = B[i * 6 + 5]; for (let e = 0; e < 3; e++) P[i * 3 + e] = G[e] + h * G[3 + e] + x * G[6 + e] + y * G[9 + e] }
        return P
      })
      const still = mesh.withPositions(frames[0])
      tx.update(o.id, { ...withoutFilm(o, WAVE), parent: cloth.parent, t: cloth.t, r: cloth.r, s: cloth.s, mesh: still, pattern: { P: mesh.P, FV: still.FV }, morphs: { mesh: still, keys: {}, on: {}, take: takeOf(frames, take.start, take.fps) } })
      return { id: o.id, apart: r3(off * Math.cbrt(Math.abs(m4.det3(W)))) }
    })
    for (const x of out) if (x.apart > 0.05) tx.warnings.push(`"${x.id}" está a ${x.apart} m de la tela: se le ha pegado igual, pero conviene ponerlo encima antes.`)
    return { to: cloth.id, attached: out, frames: take.frames.length }
  },
})

defineOp({
  name: "cloth.flag",
  label: "Poner bandera",
  summary: "Una bandera, un banderín, un estandarte o una sábana tendida que ondea con el viento, y se repite sin que se note. Cuelga de su palo, o de una cuerda si va `from: \"top\"`. Para una prenda o un toldo con otra forma: cloth.simulate { pin, wind, record, loop }.",
  params: {
    ...lookParams,
    size: S.vec2("Largo y alto de la tela, en metros.", { default: [1.5, 1] }),
    at: S.vec3("La esquina de arriba por la que se sujeta. Si cuelga de arriba, la de la izquierda: va hacia +X.", { default: [0, 0, 2.5] }),
    wind: S.any("Viento: [x, y, z] en m/s, o { v, gust }. La tela sale hacia donde sopla.", { default: [6, 0, 0] }),
    from: S.enum(["side", "top"], "Por dónde se sujeta: un lado (una bandera en su palo) o arriba (una sábana en su cuerda, un estandarte).", { default: "side" }),
    fabric: S.str(`Tejido: ${Object.keys(FABRICS).join(", ")}.`, { default: "silk" }),
    pole: S.bool("Con su palo hasta el suelo (z = 0), o su barra si cuelga de arriba.", { default: true }),
    seconds: S.num("Lo que dura cada vuelta del ondeo.", { default: 4, min: 1, max: 12 }), start: S.num("En qué segundo empieza a moverse.", { default: 0, min: 0 }),
    detail: S.num("Lado de los triángulos con los que se simula, en metros.", { optional: true, min: 0.0005 }),
  },
  examples: [{ name: "bandera", at: [0, 0, 3], wind: [7, 2, 0], material: "rojo" }, { name: "sabana", from: "top", size: [2, 1.4], at: [-1, 0, 2], wind: [0, 3, 0], fabric: "cotton" }],
  run(tx, p) {
    const wind = windOf(p.wind), [L, H] = p.size as [number, number], hang = p.from === "top"
    if (!wind) throw new KultureError("bad_params", "Sin viento no ondea.", { path: "wind", example: { wind: [6, 0, 0] } })
    // Hacia donde sopla; una que cuelga de arriba se pone de cara al viento
    const flat = Math.hypot(wind.v[0], wind.v[1]) || 1, away = wind.v[1] > 1e-9 || (Math.abs(wind.v[1]) <= 1e-9 && wind.v[0] < 0) ? 1 : -1, d: Vec3 = hang ? [(away * wind.v[1]) / flat, (-away * wind.v[0]) / flat, 0] : [wind.v[0] / flat, wind.v[1] / flat, 0], angle = (Math.atan2(d[1], d[0]) * 180) / Math.PI, only = new Set<string>()
    const place = (u: number, z: number): Vec3 => [p.at[0] + d[0] * u, p.at[1] + d[1] * u, p.at[2] + z], n = [Math.max(6, Math.round(L / 0.08)), Math.max(6, Math.round(H / 0.08))]
    const id = runOp(tx, tx.state, { op: "mesh.plane", name: p.name ?? "bandera", size: [L, H], segments: n, at: place(L / 2, -H / 2), rotate: [90, 0, angle], ...(p.material ? { material: p.material } : {}) }, "la tela", only).out.id as string
    const out = runOp(tx, tx.state, { op: "cloth.simulate", target: id, pin: { where: hang ? `y > ${r3(H / 2) - 1e-3}` : `x < ${-(r3(L / 2) - 1e-3)}` }, wind: p.wind, fabric: p.fabric, record: true, loop: true, seconds: p.seconds, start: p.start, ...(p.detail ? { detail: p.detail } : {}) }, "ondear", only).out as Record<string, unknown>
    let pole: string | undefined
    if (p.pole) {
      const r = Math.max(0.008, 0.012 * Math.max(L, H)), from = hang ? place(-0.06 * L, r) : ([p.at[0] - d[0] * r, p.at[1] - d[1] * r, 0] as Vec3), to = hang ? place(1.06 * L, r) : ([p.at[0] - d[0] * r, p.at[1] - d[1] * r, p.at[2] + 0.06 * H] as Vec3)
      pole = runOp(tx, tx.state, { op: "mesh.tube", name: hang ? "barra" : "palo", path: [from, to], radius: r }, "el palo", only).out.id as string
    }
    tx.focus(id)
    return { ...out, id, ...(pole ? { pole } : {}) }
  },
})

/** Lee los puntos sujetos. Lo que se sujeta se decide con la tela en su sitio de partida. */
function pins(def: unknown, m: PolyMesh, start: number[], W: Mat4): ClothJob["pin"] | null {
  if (def === undefined || def === null) return null
  const list = Array.isArray(def) ? def : [def], inv = m4.invert(W), rules: { has: (q: Vec3) => boolean; to: Mat4 }[] = []
  const bad = (path: string, message: string, received?: unknown): never => {
    throw new KultureError("bad_params", `\`${path}\`: ${message}`, { path, ...(received === undefined ? {} : { received }), example: { where: "z > 0.95", scale: [0.5, 1, 1] } })
  }
  list.forEach((d: any, i) => {
    const path = Array.isArray(def) ? `pin[${i}]` : "pin"
    if (!d || typeof d !== "object") bad(path, "se esperaba { where }, { points }, { faces } o { border: true }.", d)
    const known = ["where", "points", "faces", "border", "move", "scale", "rotate"]
    for (const k of Object.keys(d)) if (!known.includes(k)) bad(path, `"${k}" no existe. Admite: ${known.join(", ")}.${k === "on" ? " `on` va con `moving: true`." : suggest(k, known)}`)
    let has: (q: Vec3) => boolean
    const at = (v: number): Vec3 => [start[v * 3], start[v * 3 + 1], start[v * 3 + 2]], near = (vs: number[]) => {
      const spots = vs.map(at)
      return (q: Vec3) => spots.some((s) => v3.dist(s, q) < 1e-9)
    }
    if (d.where !== undefined) {
      const f = compileWhere(d.where, { args: ["x", "y", "z"], help: "Variables: x, y, z del vértice en el espacio del objeto. Ejemplo: \"z > 0.95 && abs(x) < 0.4\".", example: { where: "z > 0.95" } })
      has = (q) => f(...m4.point(inv, q)) === true
    } else if (d.points !== undefined) {
      if (!Array.isArray(d.points) || !d.points.length || !d.points.every((q: unknown) => Array.isArray(q) && q.length === 3 && q.every((n) => Number.isFinite(n)))) bad(`${path}.points`, "se esperaba una lista de puntos [x, y, z] del mundo.", d.points)
      has = near(d.points.map((q: Vec3) => {
        let best = 0
        for (let v = 1; v < m.nv; v++) if (v3.dist(at(v), q) < v3.dist(at(best), q)) best = v
        return best
      }))
    } else if (d.faces !== undefined) {
      // Con las caras, también los vértices que nazcan dentro de ellas: se guarda su superficie
      const mask = selectFaces(m, d.faces), only = maskVertices(m, mask), box = emptyBox()
      only.forEach((k, v) => k && boxGrow(box, at(v)))
      if (!boxValid(box)) bad(`${path}.faces`, "no casa con ninguna cara.", d.faces)
      const tris = [...Array(m.nf).keys()].filter((f) => mask[f]).map((f) => m.face(f).slice(0, 3).map(at))
      // Solo se mide en los triángulos cuya caja lo tiene: en una manga de veinte mil puntos, medirlos todos era un minuto
      const lim = Float64Array.from(tris.flatMap((t) => [0, 1, 2].flatMap((k) => [Math.min(t[0][k], t[1][k], t[2][k]) - 1e-6, Math.max(t[0][k], t[1][k], t[2][k]) + 1e-6])))
      has = ([x, y, z]) => tris.some(([a, b, c], i) => { const o = i * 6; if (x < lim[o] || x > lim[o + 1] || y < lim[o + 2] || y > lim[o + 3] || z < lim[o + 4] || z > lim[o + 5]) return false; const q: Vec3 = [x, y, z]; return Math.abs(v3.len(v3.cross(v3.sub(a, q), v3.sub(b, q))) + v3.len(v3.cross(v3.sub(b, q), v3.sub(c, q))) + v3.len(v3.cross(v3.sub(c, q), v3.sub(a, q))) - v3.len(v3.cross(v3.sub(b, a), v3.sub(c, a)))) < 1e-9 })
    } else if (d.border) {
      const segs = [...m.edges()].filter(([, f]) => f.length === 1).map(([k]) => m.edgeFromKey(k).map(at))
      has = (q) => segs.some(([a, b]) => Math.abs(v3.dist(a, q) + v3.dist(b, q) - v3.dist(a, b)) < 1e-9)
    } else return bad(path, "falta decir qué se sujeta: where, points, faces o border.", d)
    let box = emptyBox()
    for (let v = 0; v < m.nv; v++) if (has(at(v))) boxGrow(box, at(v))
    if (!boxValid(box)) bad(path, "no sujeta ningún punto de la tela.", d)
    const vec = (v: unknown, name: string, or: Vec3): Vec3 => (v === undefined ? or : typeof v === "number" && name === "scale" ? [v, v, v] : Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)) ? (v as Vec3) : bad(`${path}.${name}`, "se esperaba [x, y, z].", v))
    const c = boxCenter(box), move = vec(d.move, "move", [0, 0, 0])
    rules.push({ has, to: m4.mul(m4.translation(v3.add(c, move)), m4.mul(m4.compose([0, 0, 0], vec(d.rotate, "rotate", [0, 0, 0]), vec(d.scale, "scale", [1, 1, 1])), m4.translation(v3.scale(c, -1)))) })
  })
  return (_flat, origin) => {
    const rule = rules.find((r) => r.has(origin))
    return rule ? m4.point(rule.to, origin) : null
  }
}
