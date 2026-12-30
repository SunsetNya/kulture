// Los ojos de la IA. Un renderizador por software (sin GPU ni navegador) que dibuja la escena desde la vista
// que se pida y devuelve una imagen pensada para ser LEÍDA por un modelo: vistas ortográficas exactas, nombres
// de objetos rotulados, barra de escala, rejilla del suelo, aristas, y modos que colorean por objeto o por región.
// Las caras vistas por detrás salen en magenta: así un agujero o unas normales invertidas se ven al instante.

import { type Vec3, type Mat4, type Box, v3, m4, r3, boxValid, boxCenter, boxSize, emptyBox, boxUnion, DEG } from "../math/vec.ts"
import type { PolyMesh, TriBuffers } from "../mesh/mesh.ts"
import { extreme } from "../mesh/extremes.ts"
import { type PointSel, selectPoints } from "../mesh/points.ts"
import { type FaceSel, type EdgeSel, selectFaces, selectEdges } from "../mesh/select.ts"
import { type Material, type State, type Obj, evaluatedMesh, gazing, meshed, isShown, shownTriangles, textureTriangles, worldMatrix, worldBox, DEFAULT_MATERIAL } from "../core/doc.ts"
import { hexToRgb } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { Canvas, fitText, textWidth, FONT_HEIGHT } from "./png.ts"
import { Share, room, scratch, share } from "../side/pool.ts"
import { FIELDS } from "../tex/grammar.ts"
import { isTextured, prepareTexture, slotMaterials, wornBy } from "../tex/prepare.ts"
import { photosAhead } from "../tex/photos.ts"
import { photoCuts } from "../tex/ir.ts"
import { evalPose } from "../rig/rig.ts"
import type { Eye } from "../core/eye.ts"
import { type Spot, callThem, families, idRanges, spotLines } from "../core/families.ts"
import { type Coat, HIGHLIGHT, type Painting, holeIn, paintRows, shrinkRows } from "./coat.ts"
import type { Body, Extent, Lens, Scene, Seen } from "./raster.ts"
import { drawAir } from "./air.ts"
import type { Pane } from "./clear.ts"
import { drawLines } from "./lines.ts"
import { VIEWS } from "./views.ts"
import { lazily } from "../core/lazy.ts"

const bvh = lazily(import.meta.url)<typeof import("../render/bvh.ts")>("../render/bvh.ts")
const raster = lazily(import.meta.url)<typeof import("./raster.ts")>("./raster.ts")
const clear = lazily(import.meta.url)<typeof import("./clear.ts")>("./clear.ts")

export { VIEWS }

export type LookMode = "shaded" | "clay" | "objects" | "regions" | "normals"

export type LookOptions = {
  view: string | { azimuth: number; elevation: number }
  /** Mirar por una cámara de la escena en vez de desde una vista: `size` es entonces el lado mayor de la imagen. */
  through?: { name: string; eye: Eye; aspect: number; /** Solo ese trozo de lo que ve: izquierda, arriba, derecha, abajo, de 0 a 1. `aspect` es entonces la del trozo. */ crop?: readonly [number, number, number, number] }
  focus?: string[]
  only?: boolean
  size: number
  mode: LookMode
  wire: boolean
  grid: boolean
  /** true, false o "auto" (solo si hay pocas piezas a la vista). */
  labels: boolean | "auto"
  ortho?: boolean
  zoom: number
  /** Resalta en naranja una selección de caras o de aristas de un objeto. */
  highlight?: { object: string; faces?: FaceSel; edges?: EdgeSel; points?: PointSel }
  /** Huesos de los esqueletos: true (por defecto), "names" (con sus nombres) o false. */
  bones?: boolean | "names"
  /** Encuadre fijo (para que varios fotogramas compartan cámara). */
  box?: Box
  /** Título del panel en vez del nombre de la vista ("" para no poner ninguno). */
  title?: string
  /** Color del fondo, de 0 a 255. */
  backdrop?: [number, number, number]
  /** Cuántos objetos se nombran como mucho en la respuesta (los que más se ven). */
  lines?: number
  /** Es un panel de varios: lo que se repetiría en todos (qué caras se pelean) lo cuenta quien los junta. */
  part?: boolean
}


const BG: [number, number, number] = [70, 76, 86]
const LABEL_BG: [number, number, number] = [16, 18, 22]
const FOV = 34
/** Colores bien separados para pintar por objeto o por región. */
export function idColor(i: number): Vec3 {
  // Se evita la franja magenta/rosa: ese color queda reservado para las caras vistas por detrás
  const h = ((i * 0.61803398875) % 1) * 0.74
  const s = 0.62, l = i % 2 ? 0.58 : 0.5
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p
  }
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)]
}
const toHex = (c: Vec3) => "#" + c.map((n) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, "0")).join("")

type Camera = {
  view: Mat4
  proj: Mat4
  vp: Mat4
  eye: Vec3
  dir: Vec3 // hacia la cámara
  right: Vec3
  up: Vec3
  ortho: boolean
  metersPerPixel: number | null
  radius: number
}

/** El punto de lo que se encuadra que llega más lejos en una dirección del mundo. */
type Reach = (d: Vec3) => Vec3
const reachOfBox = (b: Box): Reach => (d) => d.map((v, k) => (v > 0 ? b.max[k] : b.min[k])) as Vec3

function makeCamera(box: Box, reach: Reach, az: number, el: number, ortho: boolean, zoom: number, size: number): Camera {
  const c = boxCenter(box)
  const half = v3.scale(boxSize(box), 0.5)
  const radius = Math.max(v3.len(half), 1e-3)
  const a = az * DEG, e = el * DEG
  const dir: Vec3 = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
  const up0: Vec3 = Math.abs(el) > 89 ? (el > 0 ? [0, 1, 0] : [0, -1, 0]) : [0, 0, 1]
  const right = v3.norm(v3.cross(up0, dir))
  const up = v3.cross(dir, right)
  // Media anchura necesaria: proyección de las 8 esquinas de la caja sobre el plano de la cámara
  let halfW = 1e-3, halfH = 1e-3
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const p: Vec3 = [half[0] * sx, half[1] * sy, half[2] * sz]
    halfW = Math.max(halfW, Math.abs(v3.dot(p, right)))
    halfH = Math.max(halfH, Math.abs(v3.dot(p, up)))
  }
  const margin = 1.12 / zoom
  let eye: Vec3, proj: Mat4, metersPerPixel: number | null = null, aim = c
  if (ortho) {
    const h = Math.max(halfW, halfH) * margin
    eye = v3.add(c, v3.scale(dir, radius * 4 + 1))
    proj = m4.orthographic(h, h, 0.01, radius * 8 + 2)
    metersPerPixel = (2 * h) / size
  } else {
    // Cuatro planos que pasan por el ojo y tocan la silueta (arriba, abajo y a los lados): lo más cerca que se puede estar
    // viéndolo todo, y con lo que sobra repartido a los dos lados
    const t = Math.tan((FOV * DEG) / 2) / 1.07, z = v3.dot(c, dir)
    const plane = (a: Vec3): number => {
      const n = v3.add(a, v3.scale(dir, t))
      return v3.dot(n, reach(n))
    }
    const r1 = plane(right), r2 = plane(v3.neg(right)), u1 = plane(up), u2 = plane(v3.neg(up)), front = v3.dot(dir, reach(dir)) - z
    const dist = Math.max((r1 + r2) / (2 * t) - z, (u1 + u2) / (2 * t) - z, front * 1.3, 1e-3), from = z + dist
    /** Hasta dónde sube en pantalla (tangente) lo que se ve hacia `a`, con el ojo desplazado `at` en ese eje. */
    const edge = (a: Vec3, at: number): number => {
      let k = -Infinity
      for (let n = 0; n < 6; n++) {
        const p = reach(n ? v3.add(a, v3.scale(dir, k)) : a), next = (v3.dot(a, p) - at) / Math.max(1e-6, from - v3.dot(dir, p))
        if (!(next > k + 1e-4)) break
        k = next
      }
      return k
    }
    const middle = (a: Vec3, at: number): number => {
      for (let n = 0; n < 4; n++) at += ((edge(a, at) - edge(v3.neg(a), -at)) / 2) * dist
      return at
    }
    aim = v3.add(v3.add(v3.scale(right, middle(right, (r1 - r2) / 2)), v3.scale(up, middle(up, (u1 - u2) / 2))), v3.scale(dir, z))
    eye = v3.add(aim, v3.scale(dir, dist / zoom))
    proj = m4.perspective(FOV, 1, Math.max(1e-3, (dist / zoom) * 0.01), dist / zoom + radius * 4)
  }
  const view = m4.lookAt(eye, aim, up)
  return { view, proj, vp: m4.mul(proj, view), eye, dir, right, up, ortho, metersPerPixel, radius }
}

/** Entre qué distancias por delante del ojo está todo lo que hay. */
function depthRange(e: Eye, box: Box): { near: number; far: number } {
  const away = (p: Vec3): number => v3.dot(v3.sub(p, e.eye), e.forward), far = Math.max(1e-2, away(reachOfBox(box)(e.forward)) * 1.5)
  return { near: e.ortho ? Math.min(0, away(reachOfBox(box)(v3.neg(e.forward))) * 1.5) : far * 1e-5, far }
}
/** La misma cámara que usará el render. `box`: lo que hay en la escena, para saber hasta dónde llega. */
function cameraThrough(e: Eye, box: Box, width: number): Camera {
  // La lente corrida es una pirámide torcida: su centro cae a un lado
  const dir = v3.neg(e.forward), { near, far } = depthRange(e, box), [sx, sy] = e.shift ?? [0, 0]
  const proj: Mat4 = e.ortho ? m4.orthographic(e.tanX, e.tanY, near, far) : [1 / e.tanX, 0, 0, 0, 0, 1 / e.tanY, 0, 0, sx, sy, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]
  if (e.ortho) (proj[12] -= sx), (proj[13] -= sy)
  const view = m4.lookAt(e.eye, v3.add(e.eye, e.forward), e.up)
  return { view, proj, vp: m4.mul(proj, view), eye: e.eye, dir, right: e.right, up: e.up, ortho: e.ortho, metersPerPixel: e.ortho ? (2 * e.tanX) / width : null, radius: Math.max(1e-3, v3.len(boxSize(box)) / 2) }
}

/** La misma cámara mirando solo un trozo de su imagen, que pasa a llenarla entera. */
function cropped(cam: Camera, [x0, y0, x1, y1]: readonly [number, number, number, number]): Camera {
  const w = x1 - x0, h = y1 - y0, C: Mat4 = [1 / w, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, 1, 0, (1 - x0 - x1) / w, (y0 + y1 - 1) / h, 0, 1]
  return { ...cam, vp: m4.mul(C, cam.vp), metersPerPixel: cam.metersPerPixel ? cam.metersPerPixel * w : null }
}

/** Lo que se ve por una cámara, punto a punto y sin color: de quién es y a qué distancia por delante del ojo está. */
type Pierced = (it: Item) => ((t: number, a: number, b: number) => boolean) | null
export type Sight = { seen: Seen; items: Item[]; distance: (i: number) => number }
/** `pierced`: de un objeto, por qué puntos de sus triángulos se ve lo de detrás, además de por sus agujeros. */
export function sightOf(stage: Stage, eye: Eye, W: number, H: number, ties = false, pierced?: Pierced): Sight {
  const cam = cameraThrough(eye, stage.box, W), lens = raster().lensOf(cam.vp, W, H, !cam.ortho), seen = raster().paperFor(W, H), { depth } = seen, { near, far } = depthRange(eye, stage.box)
  if (ties) raster().watchTies(seen, lens)
  scratch(() => drawAll(stage.items, lens, W, H, seen, pierced))
  return { seen, items: stage.items, distance: eye.ortho ? (i) => near + ((1 - depth[i]) / 2) * (far - near) : (i) => 1 / depth[i] }
}

/** Cuántos vértices, o triángulos, se preparan de una vez. */
const PIECE = 8192
/**
 * Qué se ve en cada punto. De delante a atrás: así lo tapado se descarta pronto. Por franjas, entre los hilos del corro. Devuelve lo que ocupa cada objeto en la
 * pantalla y de cuáles se ve algo.
 */
/** `skip`: los que no se dibujan. Los demás llevan el mismo número que si estuvieran todos. */
function drawAll(items: Item[], lens: Lens, W: number, H: number, seen: Seen, pierced?: Pierced, skip?: (it: Item) => boolean): { extents: (Extent | null)[]; shows: Uint8Array } {
  const queue = items.flatMap((it, index) => {
    if (skip?.(it)) return []
    const l = raster().lensIn(lens, it.world), b = it.mesh.bbox(), e = raster().boxOnScreen(l, ...b.min, ...b.max)
    return e && (e.x1 < 0 || e.y1 < 0 || e.x0 > W || e.y0 > H) ? [] : [{ it, index, l, e }]
  })
  queue.sort((a, b) => (b.e?.near ?? Infinity) - (a.e?.near ?? Infinity) || a.index - b.index)
  let at = 0, first = 0
  const places: number[] = [], tufts: number[] = [], bodies = queue.map(({ it, index, l, e }, n): Body => {
    const { tri, mesh: { P, nv } } = it, tree = it.tree && e && e.x0 >= 0 && e.y0 >= 0 && e.x1 <= W && e.y1 <= H ? bvh().treeOf(tri as TriBuffers & { positions: Float32Array }) : null
    // Recortes (una hoja, una reja): por el agujero se ve lo de detrás
    const body: Body = { id: index + 1, m: l.m, flipped: it.flipped, P, tri: { P: tri.P, corner: tri.corner, vert: tri.vert }, tree, at, first, y0: e?.y0 ?? -Infinity, y1: e?.y1 ?? Infinity, coat: it.cuts?.some(Boolean) ? it.coat() : null, ...(pierced ? { pierced: pierced(it) } : {}) }
    if (tree) return body
    const count = raster().tuftsIn(tri)
    for (let v = 0; v < nv; v += PIECE) places.push(n, v, Math.min(nv, v + PIECE))
    for (let k = 0; k < count; k += PIECE / raster().TUFT) tufts.push(n, k, Math.min(count, k + PIECE / raster().TUFT))
    at += nv
    first += count
    return body
  })
  const ints = (l: number[]): Int32Array => { const out = room(Int32Array, l.length, false); out.set(l); return out }
  const scene: Scene = {
    W, H, depth: seen.depth, who: seen.who, tri: seen.tri, bary: seen.bary, slack: seen.slack, persp: lens.persp, bodies, places: ints(places), tufts: ints(tufts),
    S: room(Float64Array, at * 3, false), spans: room(Float64Array, first * raster().SPAN, false), marks: room(Uint32Array, first * raster().TUFT, false), ties: seen.ties && room(Float64Array, raster().BANDS * raster().TIES, false), shows: room(Uint8Array, items.length + 1), step: room(Int32Array, 1),
  }
  const team = new Share("drawStep", raster().drawStep, scene)
  for (const [step, count] of [places.length / 3, tufts.length / 3, raster().BANDS].entries()) {
    scene.step[0] = step
    // Una función (`pierced`) no cruza a otro hilo
    if (pierced) raster().drawStep(scene, 0, count)
    else team.anew().run(count, step === 2 ? 1 : undefined)
  }
  team.end()
  if (scene.ties) for (let k = 0; k < raster().BANDS; k++) for (let i = 1; i <= scene.ties[k * raster().TIES]; i++) seen.ties!.push(scene.ties[k * raster().TIES + i])
  const extents: (Extent | null)[] = new Array(items.length).fill(null)
  for (const b of bodies) extents[b.id - 1] = b.tree ? raster().onScreen({ m: b.m, persp: lens.persp }, b.P as Float64Array) : raster().extentOf(scene.spans, b.first, raster().tuftsIn(b.tri))
  return { extents, shows: scene.shows.slice() }
}

/** Dos objetos con una cara en el mismo sitio: cuántos píxeles se ven rayados y hacia dónde mira esa cara. */
export type Clash = { a: Item; b: Item; pixels: number; facing: Vec3 }
/** Los que se ven, de más a menos. Si los dos son del mismo color liso, da igual quién gane en cada punto. */
export function clashesIn(items: Item[], { ties, depth, who, tri, slack, W, H }: Seen): Clash[] {
  if (!ties?.length) return []
  // Donde dos superficies se cruzan también coinciden, en una línea: eso no se ve rayado
  const few = Math.max(24, W * H * 1e-4)
  const found = new Map<number, { points: Set<number>; at: number }>()
  for (let n = 0; n < ties.length; n += 4) {
    const i = ties[n], a = Math.min(ties[n + 1], ties[n + 2]), b = Math.max(ties[n + 1], ties[n + 2])
    // Puede haberlos tapado después algo más cercano
    if ((who[i] !== a && who[i] !== b) || Math.abs(depth[i] - ties[n + 3]) > Math.max(slack, Math.abs(depth[i]) * 2e-6)) continue
    const key = a * 1048576 + b, pair = found.get(key)
    if (pair) (pair.points.add(i), (pair.at = Math.min(pair.at, i)))
    else found.set(key, { points: new Set([i]), at: i })
  }
  const paintOf = (it: Item): string => (it.cuts || it.mats.length > 1 ? "" : JSON.stringify(it.mats[0]))
  return [...found].flatMap(([key, { points, at }]): Clash[] => {
    const a = items[Math.floor(key / 1048576) - 1], b = items[(key % 1048576) - 1], it = items[who[at] - 1], P = it.tri.P, o = (tri[at] & 0x7fffffff) * 3
    if (points.size < few || (paintOf(a) && paintOf(a) === paintOf(b))) return []
    const [p, q, r] = [0, 1, 2].map((k) => it.tri.corner[o + k] * 3).map((k) => m4.point(it.world, [P[k], P[k + 1], P[k + 2]]))
    return [{ a, b, pixels: Math.ceil(points.size / 4), facing: v3.scale(v3.norm(v3.cross(v3.sub(q, p), v3.sub(r, p))), it.flipped ? -1 : 1) }]
  }).sort((x, y) => y.pixels - x.pixels)
}
/** Cómo se cuenta, y con qué orden se arregla: se saca un milímetro la más pequeña de las dos. */
export function clashFix({ a, b, facing }: Clash): { small: Item; big: Item; op: Record<string, unknown> } {
  const bulk = (it: Item) => v3.len(boxSize(it.box)), [small, big] = bulk(a) > bulk(b) ? [b, a] : [a, b]
  return { small, big, op: { op: "object.transform", target: small.obj.id, move: facing.map((v) => Math.round(v * 1000) / 1e6 + 0) } }
}
/** Los avisos de una hoja o de una vista: cada pareja una vez, con lo más que se ha visto de ella. */
function clashNotes(clashes: Clash[]): string[] {
  const most = new Map<string, Clash>()
  for (const c of clashes) {
    const key = [c.a.called, c.b.called].sort().join("|"), known = most.get(key)
    if (!known || known.pixels < c.pixels) most.set(key, c)
  }
  const all = [...most.values()].sort((x, y) => y.pixels - x.pixels)
  if (!all.length) return []
  const { small, big, op } = clashFix(all[0]), more = all.slice(1, 5).map((c) => `"${c.a.called}" y "${c.b.called}"`)
  return [`"${small.obj.id}" y "${big.obj.id}" tienen una cara en el mismo sitio y se ven rayados (${all[0].pixels} píxeles). Separa uno: ${JSON.stringify(op)}, o haz que sobresalga de verdad.${more.length ? ` Igual ${more.join(", ")}${all.length > 5 ? ` y ${all.length - 5} parejas más` : ""}.` : ""}`]
}

/** Las máscaras que son manchas y ruido. Las demás tienen líneas o cantos: calculadas a saltos se verían dentadas. */
const BLURRY = ["noise", "gradient", "spot", "edges", "cavity"]
const LINED = new RegExp(`"(photo|${Object.keys(FIELDS).filter((k) => !BLURRY.includes(k)).join("|")})"`)
const known = new WeakMap<Material, boolean>()
/** ¿Es el dibujo de un material todo manchas y ruido? */
function isSoft(m: Material): boolean {
  let soft = known.get(m)
  if (soft === undefined) known.set(m, (soft = !m.pieces && !LINED.test(JSON.stringify(m.layers ?? []))))
  return soft
}

/** ¿Hay un agujero (una hoja recortada, una reja) en ese punto de un triángulo? `a` y `b`: el peso de sus dos primeras esquinas. */
export const isHole = (it: Item, t: number, a: number, b: number): boolean => !!it.cuts?.some(Boolean) && holeIn(it.coat())!(t, a, b)

/** Un objeto de la vista. Se prepara una vez y sirve para todas las vistas de una hoja. */
export type Item = {
  obj: Obj
  /** Las copias iguales van juntas: qué grupo es, cómo se llama en la leyenda y su color. */
  group: number
  called: string
  color: Vec3
  mesh: PolyMesh
  tri: TriBuffers
  world: Mat4
  /** Su caja en el mundo. */
  box: Box
  flipped: boolean
  /** De sus normales a las del mundo. */
  normal: Mat4
  /** Conviene dibujarlo por su árbol de cajas: es una forma repetida, o el árbol ya está hecho. */
  tree: boolean
  mats: Coat["mats"]
  cuts: Coat["cuts"]
  /** Lo que lleva puesto, para pintarlo. Si tiene capas, su dibujo se prepara la primera vez que se pide. */
  coat: () => Coat
}
export type Stage = {
  items: Item[]
  /** Humo, nubes y fuego. */
  air: Obj[]
  /** Curvas. */
  lines: Obj[]
  ghosts: Obj[]
  named: string[]
  box: Box
  reach: Reach
  regionColor: Map<string, Vec3>
  /** Solo se dibuja lo que se ha pedido por su nombre, y es una cosa: a sus regiones no hace falta ponerles de quién son. */
  alone: boolean
}
/** Lo que se ve de cada objeto en una vista: dónde cae y cuántos píxeles tiene a la vista. */
type OnScreen = Spot & { top: [number, number]; item: Item }

/** Copias de una forma a partir de las que compensa hacerle un árbol para dibujarla. */
const REPEATED = 8

/** Lo que hace falta saber de la escena antes de dibujarla, sea desde donde sea. */
export const setStage = (state: State, o: Pick<LookOptions, "focus" | "only" | "mode" | "highlight">): Stage => gazing(state, () => stageOf(state, o))
function stageOf(state: State, o: Pick<LookOptions, "focus" | "only" | "mode" | "highlight">): Stage {
  const all = [...state.objects.values()].filter((x) => meshed(x) && isShown(state, x))
  const focusIds = o.focus?.length ? o.focus : null
  if (focusIds)
    for (const id of focusIds)
      if (!state.objects.has(id))
        throw new KultureError("not_found", `No existe el objeto "${id}" para enfocar.`, { path: "focus", hint: `Objetos: ${[...state.objects.keys()].slice(0, 40).join(", ")}.${suggest(id, [...state.objects.keys()])}` })
  // Lo que se pide por su nombre estando oculto (la herramienta de un corte): se encuadra y se dibuja su contorno, o entero si va solo
  const named = focusIds?.filter((id) => !isShown(state, state.objects.get(id)!)) ?? []
  const ghosts = named.length ? [...state.objects.values()].filter((x) => meshed(x) && named.some((id) => x.id === id || (isDescendant(state, x, [id]) && isShown(state, x, id)))) : []
  const asked = (x: Obj): boolean => focusIds!.includes(x.id) || isDescendant(state, x, focusIds!)
  const drawn = focusIds && o.only ? [...all.filter(asked), ...ghosts] : all
  const air = [...state.objects.values()].filter((x) => x.volume && isShown(state, x) && (!focusIds || !o.only || asked(x)))
  // Una curva oculta que se pide por su nombre se dibuja: no tiene otra forma de verse
  const lines = [...state.objects.values()].filter((x) => x.curve && (isShown(state, x) || focusIds?.includes(x.id)) && (!focusIds || !o.only || asked(x)))
  const uses = new Map<TriBuffers, number>()
  for (const x of drawn) uses.set(shownTriangles(x), (uses.get(shownTriangles(x)) ?? 0) + 1)
  if (o.mode === "shaded") photosAhead(wornBy(state, drawn))
  const items = drawn.filter((x) => evaluatedMesh(x).nf).map((obj): Item => {
    const mesh = evaluatedMesh(obj), tri = shownTriangles(obj), world = worldMatrix(state, obj), textured = o.mode === "shaded" && isTextured(state, obj)
    const tree = tri.triFace.length >= 256 && (uses.get(tri)! >= REPEATED || bvh().hasTree(tri))
    const cuts = textured ? slotMaterials(state, obj).map((s) => (s.layers ?? []).some((l) => l.set.opacity !== undefined || (l.set.photo && photoCuts(l.set.photo)))) : null, normal = m4.normalMatrix(world)
    const mats = (obj.materials.length ? obj.materials : [""]).map((id) => state.materials.get(id) ?? DEFAULT_MATERIAL).map((m) => ({ c: hexToRgb(m.color) as Vec3, metal: m.metallic, rough: m.roughness, emissive: m.emissiveStrength > 0 ? (hexToRgb(m.emissive) as Vec3) : null }))
    // La selección se evalúa sobre la malla base; solo se puede resaltar si no hay modificadores que cambien las caras
    const marked = o.highlight && o.highlight.object === obj.id && !obj.modifiers.length && o.highlight.faces !== undefined ? selectFaces(obj.mesh!, o.highlight.faces) : null
    let coat: Coat | null = null
    return {
      obj, group: 0, called: obj.id, color: HIGHLIGHT, mesh, tri, world, box: worldBox(state, obj), flipped: raster().flips(world), normal, tree, mats, cuts,
      coat() {
        if (!coat) {
          const rest = textured ? textureTriangles(obj) : null
          coat = {
            corner: tri.corner, N: tri.N, triFace: tri.triFace, triMaterial: tri.triMaterial, normal, mats, cuts, soft: textured ? slotMaterials(state, obj).map(isSoft) : null, tint: !obj.tags.includes("import"), own: null, regions: null,
            marked, prep: textured ? prepareTexture(state, obj) : null, rest: rest && { corner: rest.corner, P: rest.P, N: rest.N },
          }
        }
        return coat
      },
    }
  })
  families(state, items.map((it) => ({ o: it.obj, it }))).forEach((g, group) => {
    const base = idColor(group), called = g.length > 1 ? callThem(g.map((x) => x.o.id)) : ""
    g.forEach(({ it }, k) => {
      it.group = group
      if (called) it.called = called
      // Las copias llevan el mismo color, cada una un poco más clara o más oscura para que no se fundan
      const light = called ? 0.72 + 0.5 * ((k * 0.618034) % 1) : 1
      it.color = base.map((v) => Math.min(1, v * light)) as Vec3
      if (called && k === 0) it.color = base
    })
  })
  let box = emptyBox()
  const known = new Map(items.map((it) => [it.obj.id, it])), framed: Item[] = [], boxes: Reach[] = []
  // Lo que vuela a miles no agranda la vista: se encuadra lo que hay debajo
  const things = drawn.filter((x) => x.kind !== "particles")
  for (const x of focusIds ? [...all.filter(asked), ...ghosts] : things.length ? things : drawn) {
    const it = known.get(x.id), own = it?.box ?? worldBox(state, x)
    box = boxUnion(box, own)
    if (it) framed.push(it)
    else if (boxValid(own)) boxes.push(reachOfBox(own))
  }
  // El humo y las curvas entran en el encuadre, salvo que sean mucho mayores que lo demás: una nube no deja la casa hecha un punto
  for (const x of focusIds ? [...air, ...lines].filter(asked) : [...air, ...lines]) {
    const own = worldBox(state, x), all = boxUnion(box, own)
    if (boxValid(box) && v3.len(boxSize(all)) > 3 * v3.len(boxSize(box))) continue
    box = all
    boxes.push(reachOfBox(own))
  }
  if (!boxValid(box)) boxes.push(reachOfBox((box = { min: [-1, -1, 0], max: [1, 1, 2] })))
  const reach: Reach = (d) => {
    const [x, y, z] = d
    let far = -Infinity, best: Vec3 = [0, 0, 0]
    for (const { world: w, mesh: { P } } of framed) {
      const u = w[0] * x + w[1] * y + w[2] * z, v = w[4] * x + w[5] * y + w[6] * z, s = w[8] * x + w[9] * y + w[10] * z, i = extreme(P, u, v, s)
      const at = u * P[i] + v * P[i + 1] + s * P[i + 2] + w[12] * x + w[13] * y + w[14] * z
      if (at <= far) continue
      far = at
      best = m4.point(w, [P[i], P[i + 1], P[i + 2]])
    }
    for (const b of boxes) {
      const p = b(d), at = v3.dot(p, d)
      if (at <= far) continue
      far = at
      best = p
    }
    return best
  }
  const alone = focusIds?.length === 1 && new Set(items.map((it) => it.group)).size < 2
  // Un color por región, el mismo en todas las vistas
  const regionColor = new Map<string, Vec3>()
  if (o.mode === "regions")
    for (const it of items)
      for (const name of regionsInOrder(it.mesh)) {
        const k = regionKey(it.called, name, alone)
        if (!regionColor.has(k)) regionColor.set(k, idColor(regionColor.size))
      }
  return { items, air, lines, ghosts, named: named.filter((id) => !state.objects.get(id)!.curve), box, reach, regionColor, alone }
}
/** Cómo se nombra una región en la leyenda: con su objeto delante, salvo que se mire uno solo. */
const regionKey = (id: string, name: string, alone: boolean): string => (alone ? name || "(sin región)" : `${id}/${name || "(sin región)"}`)
/** Los nombres de las regiones de una malla, según van apareciendo en sus caras. */
function regionsInOrder(mesh: PolyMesh): string[] {
  const seen = new Set<string>()
  for (let f = 0; f < mesh.nf; f++) seen.add(mesh.regionOf(f))
  return [...seen]
}
/** Donde se dibuja. De una vista a la siguiente de la misma hoja se reaprovecha: pedir la memoria cuesta casi tanto como llenarla. */
type Paper = { seen?: Seen; color?: Float32Array }
/** Dibuja una vista. Devuelve el lienzo y datos de lo que se ve. */
export const renderView = (state: State, o: LookOptions, stage: Stage = setStage(state, o), paper: Paper = {}): ReturnType<typeof viewOf> => gazing(state, () => scratch(() => viewOf(state, o, stage, paper)))
function viewOf(state: State, o: LookOptions, stage: Stage, paper: Paper) {
  const { through } = o, preset = typeof o.view === "string" ? VIEWS[o.view] : null
  if (typeof o.view === "string" && !preset)
    throw new KultureError("bad_params", `Vista desconocida: "${o.view}".`, {
      path: "view",
      hint: `Vistas: ${Object.keys(VIEWS).join(", ")}, o { azimuth, elevation } en grados.${suggest(o.view, Object.keys(VIEWS))}`,
    })
  if (!preset && !(Number.isFinite((o.view as any)?.azimuth) && Number.isFinite((o.view as any)?.elevation)))
    throw new KultureError("bad_params", `Vista desconocida: ${JSON.stringify(o.view)}.`, { path: "view", hint: `Vistas: ${Object.keys(VIEWS).join(", ")}, o { azimuth, elevation } en grados. Desde un punto concreto, con una cámara: camera.create { name, at, lookAt } y look { camera }.` })
  const az = preset ? preset.az : (o.view as { azimuth: number }).azimuth
  const el = preset ? preset.el : (o.view as { elevation: number }).elevation
  const ortho = o.ortho ?? (preset ? preset.ortho : false)

  const { items, ghosts, named } = stage, focusIds = o.focus?.length ? o.focus : null
  let box = stage.box
  if (o.box && boxValid(o.box)) box = o.box

  const aspect = through?.aspect ?? 1, SW = Math.round(o.size * Math.min(1, aspect)), SH = Math.round(o.size / Math.max(1, aspect))
  const ss = 2
  const W = SW * ss, H = SH * ss
  const cam = through ? cropped(cameraThrough(through.eye, box, SW), through.crop ?? [0, 0, 1, 1]) : makeCamera(box, o.box && boxValid(o.box) ? reachOfBox(box) : stage.reach, az, el, ortho, o.zoom, o.size)
  const used = paper.seen?.W === W && paper.seen.H === H, seen = (paper.seen = used ? { ...paper.seen!, ties: null } : raster().paperFor(W, H, room)), color = (paper.color = used ? paper.color! : room(Float32Array, W * H * 3, false))
  const { depth, who } = seen, back = o.backdrop ?? BG
  const vp = cam.vp
  // Proyecta un punto del mundo: [x píxel, y píxel, cercanía, visible]
  const project = (p: Vec3): [number, number, number, boolean] => {
    const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12]
    const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13]
    const z = vp[2] * p[0] + vp[6] * p[1] + vp[10] * p[2] + vp[14]
    const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15]
    if (!cam.ortho && w <= 1e-6) return [0, 0, 0, false]
    return [(x / w * 0.5 + 0.5) * W, (1 - (y / w * 0.5 + 0.5)) * H, cam.ortho ? -z : 1 / w, true]
  }
  const bias = cam.ortho ? 0.004 : 0

  const key = v3.norm(v3.add(v3.add(v3.scale(cam.right, 0.45), v3.scale(cam.up, 0.7)), v3.scale(cam.dir, 0.65)))
  const fill = v3.norm(v3.add(v3.add(v3.scale(cam.right, -0.7), v3.scale(cam.up, 0.15)), v3.scale(cam.dir, 0.5)))
  const halfVec = v3.norm(v3.add(key, cam.dir))

  // ---- qué se ve en cada punto
  const lens = raster().lensOf(vp, W, H, !cam.ortho)
  const spots: OnScreen[] = [], outlines: (Omit<Spot, "pixels"> & { top: [number, number] })[] = []
  if (o.mode !== "normals") raster().watchTies(seen, lens)
  const { extents, shows } = drawAll(items, lens, W, H, seen), clashes = clashesIn(items, seen)

  // ---- de qué color
  const tan = (through ? 2 * through.eye.tanX * (through.crop ? through.crop[2] - through.crop[0] : 1) : 2 * Math.tan((FOV * DEG) / 2)) / SW, names = [...stage.regionColor.keys()], numbers = new Map(names.map((n, i) => [n, i]))
  const coats = items.map((it, i): Coat | null => {
    if (!shows[i + 1]) return null
    if (o.mode !== "objects" && o.mode !== "regions") return it.coat()
    const own = it.mesh.regions.map((name) => regionKey(it.called, name, stage.alone))
    return { ...it.coat(), ...(o.mode === "objects" ? { own: it.color } : { regions: { of: it.mesh.FR, colors: own.map((k) => stage.regionColor.get(k) ?? it.color), numbers: own.map((k) => numbers.get(k) ?? 0) } }) }
  })
  // Lo claro va aparte: detrás de un vidrio se ve lo que hay, y con su color. En un bote con etiqueta, la etiqueta es opaca y el resto no
  const panes = o.mode === "shaded" ? items.map((it, i): (Pane | null)[] | null => {
    const slots = extents[i] ? (it.obj.materials.length ? it.obj.materials : [""]).map((id) => state.materials.get(id) ?? DEFAULT_MATERIAL) : []
    if (!slots.some((m) => (m.transmission ?? 0) >= 0.3 || m.opacity < 0.97) || it.coat().marked) return null
    const chord = clear().chordOf(it.tri.P, it.tri.corner) * Math.cbrt(Math.abs(m4.det3(it.world)))
    return slots.map((m) => clear().paneOf(m, chord))
  }) : [], glazed = items.filter((_, i) => panes[i]), paneNow = new Map(items.map((it, i) => [it, panes[i]])), whole = (it: Item): boolean => !!paneNow.get(it)?.every(Boolean)
  if (glazed.length) {
    const mixed = glazed.some((it) => !whole(it))
    seen.ties = null
    shows.set(drawAll(items, lens, W, H, seen, mixed ? (it) => { const p = paneNow.get(it); return p ? (t) => !!p[it.tri.triMaterial[t]] : null } : undefined, whole).shows)
    items.forEach((it, i) => { if (shows[i + 1] && !coats[i]) coats[i] = it.coat() })
  }
  /** Cuánto se ve de cada uno (en puntos: cuatro por píxel), y qué regiones. */
  const samples = room(Uint32Array, items.length + 1), regions = room(Uint8Array, names.length + 1)
  share("paintRows", paintRows, { SW, SH, W, depth, who, tri: seen.tri, bary: seen.bary, color, mode: o.mode, back, key, fill, half: halfVec, dir: cam.dir, metersPerPixel: cam.ortho ? cam.metersPerPixel! : null, tan, coats, samples, seen: regions } satisfies Painting, Math.ceil(SH / 2), 8)

  if (glazed.length) {
    // De lejos a cerca; y lo que va dentro de otra cosa, antes que ella: el vino, y luego la copa
    const far = (it: Item): number => v3.dot(boxCenter(it.box), cam.dir), holds = (a: Item, b: Item): boolean => [0, 1, 2].every((c) => a.box.min[c] <= b.box.min[c] + 1e-6 && a.box.max[c] >= b.box.max[c] - 1e-6), one = raster().paperFor(W, H, room)
    const order = [...glazed].sort((a, b) => (holds(a, b) !== holds(b, a) ? (holds(a, b) ? 1 : -1) : far(a) - far(b)))
    for (const it of order) {
      const i = items.indexOf(it), e = extents[i]!, x0 = Math.max(0, Math.floor(e.x0)), x1 = Math.min(W - 1, Math.ceil(e.x1)), y0 = Math.max(0, Math.floor(e.y0)), y1 = Math.min(H - 1, Math.ceil(e.y1))
      if (x0 > x1 || y0 > y1) continue
      drawAll([it], lens, W, H, one)
      samples[i + 1] += clear().glaze({ W, color, depth, one, x0, x1, y0, y1, shape: it.tri, normal: it.normal, panes: panes[i]!, key, half: halfVec, dir: cam.dir })
    }
  }

  let triCount = 0
  items.forEach((it, index) => {
    triCount += it.tri.triFace.length
    const e = extents[index]
    if (!e) return
    const x0 = Math.max(0, Math.floor(e.x0)), x1 = Math.min(W - 1, Math.ceil(e.x1)), y0 = Math.max(0, Math.floor(e.y0)), y1 = Math.min(H - 1, Math.ceil(e.y1))
    if (x0 > x1 || y0 > y1) return
    const top = project([(it.box.min[0] + it.box.max[0]) / 2, (it.box.min[1] + it.box.max[1]) / 2, it.box.max[2]])
    spots.push({ id: it.obj.id, px: [x0 / ss, y0 / ss, x1 / ss, y1 / ss].map(Math.round) as Spot["px"], pixels: Math.ceil(samples[index + 1] / 4), top: [top[0] / ss, top[1] / ss], item: it })
  })

  // Líneas con prueba de profundidad (rejilla y aristas)
  const line3 = (a: Vec3, b: Vec3, c: Vec3, alpha: number, lineBias: number) => {
    if (!cam.ortho) {
      // Lo que pasa por detrás del ojo se corta ahí
      const za = -v3.dot(v3.sub(a, cam.eye), cam.dir), zb = -v3.dot(v3.sub(b, cam.eye), cam.dir), near = cam.radius * 1e-3
      if (za < near && zb < near) return
      if (za < near) a = v3.add(a, v3.scale(v3.sub(b, a), (near - za) / (zb - za)))
      else if (zb < near) b = v3.add(b, v3.scale(v3.sub(a, b), (near - zb) / (za - zb)))
    }
    const pa = project(a), pb = project(b)
    if (!pa[3] || !pb[3]) return
    // Solo el trozo que cae en la imagen
    let t0 = 0, t1 = 1
    for (const [k, top] of [[0, W], [1, H]] as const) {
      const d = pb[k] - pa[k]
      if (Math.abs(d) < 1e-9) {
        if (pa[k] < 0 || pa[k] > top) return
        continue
      }
      const u = -pa[k] / d, v = (top - pa[k]) / d
      t0 = Math.max(t0, Math.min(u, v))
      t1 = Math.min(t1, Math.max(u, v))
    }
    if (t0 >= t1) return
    const steps = Math.ceil(Math.max(Math.abs(pb[0] - pa[0]), Math.abs(pb[1] - pa[1])) * (t1 - t0))
    for (let s = 0; s <= steps; s++) {
      const t = steps ? t0 + ((t1 - t0) * s) / steps : t0
      const x = Math.round(pa[0] + (pb[0] - pa[0]) * t), y = Math.round(pa[1] + (pb[1] - pa[1]) * t)
      if (x < 0 || y < 0 || x >= W || y >= H) continue
      const d = pa[2] + (pb[2] - pa[2]) * t
      const i = y * W + x
      const limit = cam.ortho ? depth[i] - lineBias : depth[i] * (1 - 0.004)
      if (d < limit) continue
      color[i * 3] += (c[0] - color[i * 3]) * alpha
      color[i * 3 + 1] += (c[1] - color[i * 3 + 1]) * alpha
      color[i * 3 + 2] += (c[2] - color[i * 3 + 2]) * alpha
    }
  }

  if (o.grid) {
    const r = cam.radius
    const step = r > 20 ? 5 : r > 4 ? 1 : r > 0.8 ? 0.25 : r > 0.15 ? 0.05 : 0.01
    const c = boxCenter(box)
    const ext = Math.ceil((r * 2.2) / step) * step
    const cx = Math.round(c[0] / step) * step, cy = Math.round(c[1] / step) * step
    for (let k = -ext; k <= ext + 1e-9; k += step) {
      const major = Math.abs(Math.round((cx + k) / (step * 4)) * step * 4 - (cx + k)) < 1e-9
      line3([cx + k, cy - ext, 0], [cx + k, cy + ext, 0], [0.62, 0.66, 0.72], major ? 0.22 : 0.1, bias)
      const majorY = Math.abs(Math.round((cy + k) / (step * 4)) * step * 4 - (cy + k)) < 1e-9
      line3([cx - ext, cy + k, 0], [cx + ext, cy + k, 0], [0.62, 0.66, 0.72], majorY ? 0.22 : 0.1, bias)
    }
    line3([cx - ext, 0, 0], [cx + ext, 0, 0], [0.86, 0.3, 0.3], 0.65, bias)
    line3([0, cy - ext, 0], [0, cy + ext, 0], [0.38, 0.74, 0.36], 0.65, bias)
  }

  const dense: string[] = []
  if (o.wire) {
    for (const [index, { obj, mesh, world }] of items.entries()) {
      const e = extents[index]
      if (!e || !samples[index + 1]) continue
      // Con caras de menos de tres píxeles y pico de lado, las aristas lo tapan todo y no se distingue ninguna
      if (((e.x1 - e.x0) * (e.y1 - e.y0)) / 4 / (mesh.nf / 2) < 14) {
        dense.push(obj.id)
        continue
      }
      for (const k of mesh.edges().keys()) {
        const [a, b] = mesh.edgeFromKey(k)
        line3(m4.point(world, mesh.vert(a)), m4.point(world, mesh.vert(b)), [0.05, 0.06, 0.08], 0.6, bias)
      }
    }
  }

  // Humo, nubes y fuego, sobre lo que ya hay
  const airSpots = o.mode === "normals" || o.mode === "regions" ? [] : drawAir(state, stage.air, { SW, SH, ss, vp, ortho: cam.ortho, eye: cam.eye, dir: cam.dir, key, color, depth, who, project, grey: o.mode === "clay" })

  // El contorno de lo oculto: azul claro, más tenue por donde lo tapa algo
  if (!o.only)
    for (const obj of ghosts) {
      const mesh = evaluatedMesh(obj), world = worldMatrix(state, obj)
      if (mesh.nf > 400_000) continue
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const k of selectEdges(mesh, "sharp")) {
        const [a, b] = mesh.edgeFromKey(k), pa = project(m4.point(world, mesh.vert(a))), pb = project(m4.point(world, mesh.vert(b)))
        if (!pa[3] || !pb[3]) continue
        const steps = Math.ceil(Math.max(Math.abs(pb[0] - pa[0]), Math.abs(pb[1] - pa[1])))
        if (steps > 4 * W) continue
        for (const p of [pa, pb]) {
          x0 = Math.min(x0, p[0])
          x1 = Math.max(x1, p[0])
          y0 = Math.min(y0, p[1])
          y1 = Math.max(y1, p[1])
        }
        for (let s = 0; s <= steps; s++) {
          const t = steps ? s / steps : 0, x = Math.round(pa[0] + (pb[0] - pa[0]) * t), y = Math.round(pa[1] + (pb[1] - pa[1]) * t), d = pa[2] + (pb[2] - pa[2]) * t
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) {
            if (x + dx < 0 || y + dy < 0 || x + dx >= W || y + dy >= H) continue
            const i = (y + dy) * W + x + dx, alpha = d < (cam.ortho ? depth[i] - bias * 3 : depth[i] * (1 - 0.012)) ? 0.45 : 0.95
            color[i * 3] += (0.45 - color[i * 3]) * alpha
            color[i * 3 + 1] += (0.88 - color[i * 3 + 1]) * alpha
            color[i * 3 + 2] += (1 - color[i * 3 + 2]) * alpha
          }
        }
      }
      if (x0 <= x1) {
        const wb = worldBox(state, obj), top = project([(wb.min[0] + wb.max[0]) / 2, (wb.min[1] + wb.max[1]) / 2, wb.max[2]])
        outlines.push({ id: obj.id, px: [x0 / ss, y0 / ss, x1 / ss, y1 / ss].map(Math.round) as Spot["px"], top: [top[0] / ss, top[1] / ss] })
      }
    }

  // Puntos resaltados: un redondel naranja, también a través de una capa fina de superficie
  if (o.highlight?.points !== undefined) {
    const obj = items.find((it) => it.obj.id === o.highlight!.object)?.obj, r = Math.max(3, Math.round(W / 220))
    if (obj?.mesh && !obj.modifiers.length) for (const v of selectPoints(obj.mesh, o.highlight.points)) {
      const p = project(m4.point(worldMatrix(state, obj), obj.mesh.vert(v)))
      if (!p[3]) continue
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const x = Math.round(p[0]) + dx, y = Math.round(p[1]) + dy, d2 = dx * dx + dy * dy, i = y * W + x
        if (d2 > r * r || x < 0 || y < 0 || x >= W || y >= H || p[2] < (cam.ortho ? depth[i] - bias * 3 : depth[i] * (1 - 0.012))) continue
        const rim = d2 > (r - 1.2) ** 2
        color[i * 3] = rim ? 0 : 1
        color[i * 3 + 1] = rim ? 0 : 0.32
        color[i * 3 + 2] = rim ? 0 : 0.02
      }
    }
  }

  // Aristas resaltadas: trazo naranja grueso, visible también a través de una capa fina de superficie
  if (o.highlight?.edges !== undefined) {
    const obj = items.find((it) => it.obj.id === o.highlight!.object)?.obj
    if (obj?.mesh && !obj.modifiers.length) {
      const world = worldMatrix(state, obj)
      const thick = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
      for (const k of selectEdges(obj.mesh, o.highlight.edges)) {
        const [a, b] = obj.mesh.edgeFromKey(k)
        const pa = project(m4.point(world, obj.mesh.vert(a))), pb = project(m4.point(world, obj.mesh.vert(b)))
        if (!pa[3] || !pb[3]) continue
        const steps = Math.ceil(Math.max(Math.abs(pb[0] - pa[0]), Math.abs(pb[1] - pa[1])))
        if (steps > 4 * W) continue
        for (let st = 0; st <= steps; st++) {
          const t = steps ? st / steps : 0
          const x0 = Math.round(pa[0] + (pb[0] - pa[0]) * t), y0 = Math.round(pa[1] + (pb[1] - pa[1]) * t)
          const d = pa[2] + (pb[2] - pa[2]) * t
          for (const [dx, dy] of thick) {
            const x = x0 + dx, y = y0 + dy
            if (x < 0 || y < 0 || x >= W || y >= H) continue
            const i = y * W + x
            const limit = cam.ortho ? depth[i] - bias * 3 : depth[i] * (1 - 0.012)
            if (d < limit) continue
            color[i * 3] = 1
            color[i * 3 + 1] = 0.5
            color[i * 3 + 2] = 0.08
          }
        }
      }
    }
  }

  // Huesos: encima de todo (lo que queda detrás de la malla, más tenue). Lado izquierdo (.l) naranja, derecho (.r)
  // azul, centro amarillo. Un punto en cada cabeza (donde gira el hueso).
  const boneTags: { name: string; x: number; y: number; c: Vec3 }[] = []
  if (o.bones !== false) {
    const rigs = [...state.objects.values()].filter((x) => x.kind === "rig" && x.rig && isShown(state, x) && (!focusIds || !o.only || focusIds.includes(x.id) || isDescendant(state, x, focusIds)))
    const plot = (x: number, y: number, d: number, c: Vec3, r: number) => {
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const px = x + dx, py = y + dy
          if (px < 0 || py < 0 || px >= W || py >= H) continue
          const i = py * W + px
          const hidden = d < (cam.ortho ? depth[i] - bias * 3 : depth[i] * (1 - 0.012))
          const a = hidden ? 0.4 : 1
          color[i * 3] += (c[0] - color[i * 3]) * a
          color[i * 3 + 1] += (c[1] - color[i * 3 + 1]) * a
          color[i * 3 + 2] += (c[2] - color[i * 3 + 2]) * a
        }
    }
    for (const r of rigs) {
      const Wr = worldMatrix(state, r)
      const posed = evalPose(r.rig!.bones, r.rig!.pose)
      r.rig!.bones.forEach((b, i) => {
        const c: Vec3 = /[._-][lL]$/.test(b.name) ? [1, 0.48, 0.27] : /[._-][rR]$/.test(b.name) ? [0.27, 0.7, 1] : [0.95, 0.91, 0.31]
        const pa = project(m4.point(Wr, posed.head[i])), pb = project(m4.point(Wr, posed.tail[i]))
        if (!pa[3] || !pb[3]) return
        const steps = Math.ceil(Math.max(Math.abs(pb[0] - pa[0]), Math.abs(pb[1] - pa[1])))
        if (steps > 4 * W) return
        for (let st = 0; st <= steps; st++) {
          const t = steps ? st / steps : 0
          // Más grueso en la cabeza que en la punta: se ve hacia dónde apunta
          plot(Math.round(pa[0] + (pb[0] - pa[0]) * t), Math.round(pa[1] + (pb[1] - pa[1]) * t), pa[2] + (pb[2] - pa[2]) * t, c, t < 0.6 ? 2 : 1)
        }
        plot(Math.round(pa[0]), Math.round(pa[1]), pa[2], [0.1, 0.1, 0.12], 3)
        plot(Math.round(pa[0]), Math.round(pa[1]), pa[2], c, 2)
        if (o.bones === "names") boneTags.push({ name: b.name, x: (pa[0] + pb[0]) / 2 / ss, y: (pa[1] + pb[1]) / 2 / ss, c })
      })
    }
  }

  // Curvas: como los huesos, a través de lo que las tape
  const lined = drawLines(state, o.bones === false ? stage.lines.filter((x) => x.id.startsWith("~")) : stage.lines, new Set(focusIds), { W, H, ss, ortho: cam.ortho, eye: cam.eye, dir: cam.dir, grain: cam.metersPerPixel ?? tan, near: cam.radius * 1e-3, color, depth, project })
  boneTags.push(...lined.numbers)

  // Reducción 2x2 → imagen final
  const canvas = new Canvas(SW, SH), px = room(Uint8Array, SW * SH * 3, false)
  share("shrinkRows", shrinkRows, { SW, SH, color, px }, SH)
  canvas.px.set(px)

  // Rótulos
  const name = through ? through.name : typeof o.view === "string" ? `${o.view}` : `az ${r3(az)}° el ${r3(el)}°`
  if (o.title !== "") canvas.text(o.title ?? `${name}${cam.ortho ? " · orto" : ""}`, 8, 6, [225, 229, 236], LABEL_BG)
  if (boneTags.length) {
    const placed: [number, number, number][] = []
    for (const t of boneTags) {
      const w = textWidth(t.name)
      const x = Math.round(Math.min(SW - w - 4, Math.max(2, t.x + 4)))
      let y = Math.round(Math.min(SH - FONT_HEIGHT - 2, Math.max(2, t.y - FONT_HEIGHT / 2)))
      let tries = 0
      while (tries++ < 12 && placed.some((p) => Math.abs(p[1] - y) < FONT_HEIGHT && x < p[0] + p[2] + 4 && x + w + 4 > p[0])) y += FONT_HEIGHT
      placed.push([x, y, w])
      canvas.text(t.name, x, y, t.c.map((n) => n * 255) as [number, number, number], LABEL_BG)
    }
  }
  if (cam.metersPerPixel) {
    const target = cam.metersPerPixel * SW * 0.2
    const nice = [10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01, 0.005, 0.001].find((n) => n <= target) ?? 0.001
    const len = Math.round(nice / cam.metersPerPixel)
    const y = SH - 16
    canvas.rect(10, y, len, 2, [235, 238, 244])
    canvas.rect(10, y - 4, 1, 10, [235, 238, 244])
    canvas.rect(10 + len - 1, y - 4, 1, 10, [235, 238, 244])
    canvas.text(nice >= 1 ? `${nice} m` : `${r3(nice * 100)} cm`, 16 + len, y - FONT_HEIGHT / 2 - 1, [235, 238, 244], LABEL_BG)
  }
  // Se rotula lo que se ve; de un montón de copias, la que más a la vista está
  const tags = new Map<string, { label: string; top: [number, number]; color: Vec3 | null; pixels: number }>()
  for (const s of spots) {
    const it = s.item, known = tags.get(it.called)
    if (!s.pixels || (known && known.pixels >= s.pixels)) continue
    tags.set(it.called, { label: it.called, top: s.top, color: o.mode === "objects" ? it.color : null, pixels: s.pixels })
  }
  for (const s of airSpots) tags.set(s.id, { label: s.id, top: s.top, color: null, pixels: s.pixels })
  for (const s of lined.spots) tags.set(s.id, { label: s.id, top: s.top, color: null, pixels: 1 })
  for (const s of outlines) tags.set(s.id, { label: `${s.id} (oculto)`, top: s.top, color: null, pixels: 0 })
  if (o.labels === true || (o.labels === "auto" && tags.size <= 14)) {
    const placed: [number, number, number, number][] = []
    const list = [...tags.values()].sort((a, b) => a.top[1] - b.top[1]).slice(0, 40)
    for (const s of list) {
      const label = fitText(s.label, SW * 0.6), w = textWidth(label)
      let x = Math.round(Math.min(SW - w - 6, Math.max(4, s.top[0] - w / 2)))
      let y = Math.round(Math.min(SH - FONT_HEIGHT - 4, Math.max(FONT_HEIGHT + 10, s.top[1] - FONT_HEIGHT - 6)))
      let tries = 0
      while (tries++ < 30 && placed.some((p) => x < p[0] + p[2] + 6 && x + w + 6 > p[0] && y < p[1] + p[3] + 2 && y + FONT_HEIGHT + 2 > p[1])) y += FONT_HEIGHT + 3
      if (y > SH - FONT_HEIGHT - 2) continue
      placed.push([x, y, w, FONT_HEIGHT])
      const chip = s.color ? (s.color.map((n) => n * 255) as Vec3) : ([240, 242, 246] as Vec3)
      canvas.text(label, x, y, chip, LABEL_BG)
    }
  }
  // Qué es cada color: solo de lo que se ve, y siempre en el mismo orden
  const legend: Record<string, string> = {}
  if (o.mode === "objects") for (const s of spots) if (s.pixels) legend[s.item.called] ??= toHex(items.find((it) => it.group === s.item.group)!.color)
  if (o.mode === "regions") {
    names.forEach((name, i) => { if (regions[i]) legend[name] = toHex(stage.regionColor.get(name)!) })
    let y = 6
    for (const [key, hex] of Object.entries(legend).slice(0, 24)) {
      const k = fitText(key, SW * 0.6), w = textWidth(k)
      const x = SW - w - 26
      canvas.rect(x - 4, y - 1, w + 26, FONT_HEIGHT + 1, LABEL_BG, 0.78)
      canvas.rect(SW - 18, y + 3, 11, 11, hexToRgb(hex).map((n) => n * 255) as [number, number, number])
      canvas.text(k, x, y, [235, 238, 244])
      y += FONT_HEIGHT + 2
    }
  }

  const { unseen, ...shown } = spotLines(state, spots, o.lines ?? 60, o.only ? items.map((it) => it.obj) : undefined)
  const notes: string[] = []
  if (stage.air.length && !airSpots.length && (o.mode === "normals" || o.mode === "regions")) notes.push("El humo y las nubes no se dibujan en este modo.")
  if (named.length) notes.push(`${named.map((id) => `"${id}"`).join(", ")} ${named.length > 1 ? "están ocultos" : "está oculto"}: ${!ghosts.length ? "no hay nada suyo que dibujar" : o.only ? "se dibuja porque lo pides solo" : "se dibuja solo su contorno, en azul claro"}.`)
  if (dense.length) notes.push(`Sin aristas: ${idRanges(dense).slice(0, 12).map((id) => `"${id}"`).join(", ")} ${dense.length > 1 ? "tienen" : "tiene"} las caras más pequeñas que unos píxeles. Acércate con focus o zoom para verlas.`)
  if (!o.part) notes.push(...clashNotes(clashes))
  return {
    canvas,
    spots,
    clashes,
    info: {
      view: name,
      ortho: cam.ortho,
      ...(cam.metersPerPixel ? { cmPerPixel: r3(cam.metersPerPixel * 100) } : {}),
      framed: { center: boxCenter(box).map(r3), size: boxSize(box).map(r3) },
      triangles: triCount,
      ...shown,
      objects: [...shown.objects, ...airSpots.map((s) => ({ id: s.id, px: s.px, pixels: s.pixels, volume: true })), ...lined.spots.map((s) => ({ id: s.id, px: s.px, curve: s.length })), ...outlines.map((s) => ({ id: s.id, px: s.px, hidden: true }))],
      ...(Object.keys(legend).length ? { legend: Object.fromEntries(Object.entries(legend).slice(0, 60)) } : {}),
      ...(unseen.length ? { unseen } : {}),
      ...(notes.length ? { warnings: notes } : {}),
    },
  }
}

function isDescendant(state: State, o: Obj, ids: string[]): boolean {
  let p = o.parent
  let guard = 0
  while (p && guard++ < 256) {
    if (ids.includes(p)) return true
    p = state.objects.get(p)?.parent ?? null
  }
  return false
}

/** Fotogramas de una animación en una hoja: cada panel con su estado (la pose de ese instante) y la misma cámara. */
export function renderFrames(frames: { state: State; title: string; through?: LookOptions["through"]; box?: Box }[], view: LookOptions["view"], o: Omit<LookOptions, "view">, cols = frames.length <= 4 ? frames.length : frames.length <= 6 ? 3 : 4) {
  const paper: Paper = {}, drawn = scratch(() => frames.map((f) => { const one = { ...o, ...(f.through ? { through: f.through } : {}), ...(f.box ? { box: f.box } : {}), view, title: f.title, part: true }; return renderView(f.state, one, setStage(f.state, one), paper) }))
  // Cada panel mide lo que mide su imagen: con una cámara apaisada no se deja una franja vacía debajo
  const W = Math.max(...drawn.map((d) => d.canvas.w)), H = Math.max(...drawn.map((d) => d.canvas.h)), rows = Math.ceil(frames.length / cols)
  const sheet = new Canvas(cols * W + (cols - 1) * 2, rows * H + (rows - 1) * 2, [16, 18, 22])
  drawn.forEach(({ canvas }, i) => sheet.paste(canvas, (i % cols) * (W + 2), Math.floor(i / cols) * (H + 2)))
  return { canvas: sheet, infos: drawn.map((d) => d.info), notes: clashNotes(drawn.flatMap((d) => d.clashes)) }
}

/** Varias vistas en una sola imagen (hoja de contactos). */
export function renderSheet(state: State, views: LookOptions["view"][], o: Omit<LookOptions, "view">) {
  const cols = views.length <= 1 ? 1 : views.length <= 4 ? 2 : 3
  const rows = Math.ceil(views.length / cols)
  const tile = o.size
  const sheet = new Canvas(cols * tile + (cols - 1) * 2, rows * tile + (rows - 1) * 2, [16, 18, 22])
  let warnings: string[] | undefined, triangles = 0
  const infos: Record<string, unknown>[] = [], stage = setStage(state, o), most = new Map<string, Spot>(), legend: Record<string, string> = {}, paper: Paper = {}, clashes: Clash[] = []
  scratch(() => views.forEach((view, i) => {
    const { canvas, info, spots, clashes: seen } = renderView(state, { ...o, view, lines: 24, part: true }, stage, paper)
    clashes.push(...seen)
    sheet.paste(canvas, (i % cols) * (tile + 2), Math.floor(i / cols) * (tile + 2))
    // Lo que vale para toda la hoja (los colores, lo que no se ve desde ningún lado, los avisos) se dice una vez
    const { legend: colors, unseen: _u, warnings: _w, triangles: _t, ...own } = info as typeof info & { legend?: Record<string, string>; unseen?: string[]; warnings?: string[] }
    Object.assign(legend, colors)
    for (const s of spots) if (s.pixels || !most.has(s.id)) most.set(s.id, s)
    infos.push(own)
    warnings = _w
    triangles = _t
  }))
  const { unseen } = spotLines(state, [...most.values()], 0, o.only ? stage.items.map((it) => it.obj) : undefined), said = [...(warnings ?? []), ...clashNotes(clashes)]
  return {
    canvas: sheet,
    info: {
      triangles,
      views: infos,
      ...(Object.keys(legend).length ? { legend: Object.fromEntries(Object.entries(legend).slice(0, 60)) } : {}),
      ...(unseen.length ? { unseen } : {}),
      ...(said.length ? { warnings: said } : {}),
    },
  }
}
