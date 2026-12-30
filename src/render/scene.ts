// Del documento a la escena del trazador. Se ejecuta en un hilo del motor: recorre los objetos visibles, pasa
// sus triángulos al mundo, construye el BVH, prepara las texturas de cada objeto y resuelve cámara, luces y suelo.
// El resultado (PackedScene) son solo datos: se puede clonar o compartir con los hilos de trabajo.

import { offOf } from "./lens.ts"
import { type Mat4, type Vec3, m4, v3, emptyBox, boxGrow, boxValid, boxCenter, type Box, aimEuler, rv, r3, boxSize } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { isOpen } from "../mesh/edges.ts"
import { extreme } from "../mesh/extremes.ts"
import { type Material, type State, type Obj, evaluatedMesh, isShown, shownTriangles, textureTriangles, meshed, isMoved, worldBox, worldMatrix, getObject, idOf } from "../core/doc.ts"
import { isTold } from "../core/flow.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Eye, bent, eyeAt, eyeOf } from "../core/eye.ts"
import { type CameraDef, type Environment, DEFAULT_LIGHT, frameBox, type LightDef } from "../core/scene.ts"
import { sharedTexture, wornBy } from "../tex/prepare.ts"
import { photosAhead } from "../tex/photos.ts"
import { restCorners } from "../tex/shape.ts"
import { photoCuts, photoKey } from "../tex/ir.ts"
import { HAS } from "../tex/photo.ts"
import { hexToLinear } from "../tex/color.ts"
import { gid } from "../core/ident.ts"
import { SURF, SURF_SIZE, type TexPrep } from "../tex/types.ts"
import { VIEWS } from "../look/views.ts"
import type { Copy, Placed } from "./bvh.ts"
import { lightTable } from "../light/files.ts"
import { lightCount, packLights, sampleLight } from "./lights.ts"
import { packHaze } from "../volume/pack.ts"
import { packAerial } from "./aerial.ts"
import { packDrift } from "./driftbed.ts"
import { envOnGround, makeEnv } from "./env.ts"
import { hazeClear } from "./haze.ts"
import type { SunInfo } from "./sky.ts"
import { plainTriangles, pose, skinOf, treeTriangles } from "./flesh.ts"
import { type Glow, glowOf, placesOf, GLOW_AT } from "./glow.ts"
import { thinness } from "./thin.ts"
import { likeness, slotMeans } from "./means.ts"
import { restMesh, restTriangles } from "../core/doc.ts"
import { glance } from "./glance.ts"
import { type Role, hiddenFrom, roleOf } from "../core/seers.ts"
import { setShutter } from "./motion.ts"
import { type Bent, type Mover, type Moves, type Shutter, KEYS, flattened, moveTree, moveCrown, mover, reachOf, watch } from "./shutter.ts"
import type { Laid, Lists, Stage } from "./stage.ts"
import { type BVH, type PackedScene, type PackedObject, type PackedCamera, type LightInput, type EnvMap, LS, LS_SIZE, CAMERA_STRIDE } from "./types.ts"
import { lazily } from "../core/lazy.ts"

const bvhLater = lazily(import.meta.url)<typeof import("./bvh.ts")>("./bvh.ts")
const skyLater = lazily(import.meta.url)<typeof import("./sky.ts")>("./sky.ts")

export type PackOptions = {
  width: number
  height: number
  /** Solo este trozo de la imagen, en píxeles: izquierda, arriba, derecha, abajo. */
  crop?: readonly [number, number, number, number]
  /** Id de una cámara; sin él, la activa de la escena; sin ninguna, se encuadra solo. */
  camera?: string | null
  /** Vista para el encuadre automático: nombre de `look` o { azimuth, elevation }. */
  view?: string | { azimuth: number; elevation: number }
  /** Objetos que encuadrar (por defecto, todo lo visible). */
  focus?: string[]
  /** Con qué escena se encuadra, se enfoca y se pone el suelo, si no es esta: una capa va con la imagen entera. */
  seen?: State
  /** Por luces: en qué grupo va cada luz, cada cosa que brilla y el entorno ("environment"), por su id. */
  groups?: { count: number; of: (id: string) => number }
  /** Detrás no hay nada, o hay una foto: por el vidrio se ve. */
  sheer?: boolean
  /** Desde dónde se mira, ya decidido: ni cámara ni vista (los fotogramas de un vídeo). */
  eye?: Eye
  /** Arrays grandes en SharedArrayBuffer (para repartir entre hilos). */
  shared?: boolean
  /** Lo que se mueve con el obturador abierto; `state` es la escena a mitad. Sin él (o si nada se mueve), una foto nítida. */
  motion?: Shutter
  /** Lo que dejó hecho el fotograma anterior de un vídeo. */
  stage?: Stage
  /** Triángulos que tiene que ahorrar una forma repetida para guardarla una sola vez (ver Copies). Infinity = nunca. */
  worth?: number
  /** Cómo cargar la foto de un entorno de imagen (la lee el motor, que sabe qué carpeta se puede tocar). */
  image?: (file: string) => EnvMap
  /** Con cáusticas: la luz que junta el vidrio. */
  caustics?: boolean
  /** Dónde está cada cosa ahora mismo, si no es donde dice el documento: lo que se cimbrea con el viento de un dibujo. */
  lean?: (o: Obj, world: Mat4) => Mat4
  /** Lo que hay alrededor de la cámara, desenrollado: los grados que abarca de lado a lado, 360 o 180. */
  round?: number
  /** Dos ojos en la misma imagen: a cuántos metros están uno de otro (sin decir, lo justo para esa distancia), a qué distancia coinciden (0: miran en paralelo; sin decir, donde se mira) y si van uno encima del otro. */
  stereo?: { apart?: number; meet?: number; over: boolean }
}

/** La imagen de un entorno (el cielo calculado o la foto) y su sol, si tiene. Nada si el entorno es una fórmula. */
export function environmentImage(e: Environment, load?: (file: string) => EnvMap): { map: EnvMap | null; sun: SunInfo | null; moon?: SunInfo } {
  if (e.preset === "sky" && e.sun) {
    // El giro del entorno mueve también su sol
    const { map, sun, moon } = skyLater().makeSky(e.sun), m = e.sun.night?.moon
    return { map, sun: e.rotation ? { ...sun, dir: skyLater().sunDirection(e.sun.azimuth + e.rotation, e.sun.elevation) } : sun, ...(moon ? { moon: e.rotation ? { ...moon, dir: skyLater().sunDirection(m!.azimuth + e.rotation, m!.elevation) } : moon } : {}) }
  }
  if (e.preset === "image" && e.image && load) return { map: load(e.image), sun: null }
  return { map: null, sun: null }
}

function shared<T extends Float32Array | Uint16Array | Uint8Array>(src: T, use: boolean): T {
  if (!use) return src
  const C = src.constructor as { new (b: ArrayBufferLike): T }
  const out = new C(new SharedArrayBuffer(Math.max(1, src.byteLength)))
  ;(out as any).set(src)
  return (out as any).subarray(0, src.length) as T
}

/** Triángulos ahorrados a partir de los que una forma repetida se guarda una sola vez. Medido: con menos da igual, y con más nunca sale peor. */
const WORTH = 2_000

/** Lleva los triángulos de una malla al mundo, a partir del triángulo `at`. Devuelve la caja que ocupan. */
function place(tri: TriBuffers, world: Mat4, at: number, positions: Float32Array, normals: Float32Array): Box {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = world
  const [na, nb, nc, , nd, ne, nf, , ng, nh, ni] = m4.normalMatrix(world)
  // Con una matriz reflejada se invierte el orden de las esquinas para que el triángulo siga mirando hacia fuera
  const flip = m4.det3(world) < 0
  const { P, N, corner: C } = tri, n = tri.triFace.length
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let t = 0; t < n; t++)
    for (let k = 0; k < 3; k++) {
      const s = C[t * 3 + (flip && k ? 3 - k : k)] * 3, o = ((at + t) * 3 + k) * 3
      const px = P[s], py = P[s + 1], pz = P[s + 2]
      const wx = a * px + d * py + g * pz + x, wy = b * px + e * py + h * pz + y, wz = c * px + f * py + i * pz + z
      positions[o] = wx
      positions[o + 1] = wy
      positions[o + 2] = wz
      if (wx < x0) x0 = wx
      if (wx > x1) x1 = wx
      if (wy < y0) y0 = wy
      if (wy > y1) y1 = wy
      if (wz < z0) z0 = wz
      if (wz > z1) z1 = wz
      const qx = N[s], qy = N[s + 1], qz = N[s + 2]
      const nx = na * qx + nd * qy + ng * qz, ny = nb * qx + ne * qy + nh * qz, nz = nc * qx + nf * qy + ni * qz
      const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
      normals[o] = nx * l
      normals[o + 1] = ny * l
      normals[o + 2] = nz * l
    }
  return { min: [x0, y0, z0], max: [x1, y1, z1] }
}

const sameMatrix = (a: Mat4, b: Mat4): boolean => a === b || a.every((v, i) => v === b[i])

/**
 * Coloca las mallas en las listas de triángulos y ajusta su árbol. Con `stage`, si es la misma escena que el fotograma anterior solo
 * se vuelve a colocar lo que se ha movido, ha cambiado de forma o de transparencia. `total`: los triángulos que hay que guardar.
 * `film`: qué hace cada cosa con el obturador abierto.
 */
function layOut(state: State, bodies: readonly Body[], total: number, stage: Stage | undefined, shared: boolean, film: ReturnType<typeof watch> | null): { lists: Lists; laid: Laid[]; bvh: BVH } {
  const sign = ({ triObj, triSlot, triFlags }: Lists, { tri, prep, clear }: Body, oi: number, at: number): void => {
    const nt = tri.triFace.length, nslots = prep.slots.length
    triObj.fill(oi, at, at + nt)
    for (let t = 0; t < nt; t++) {
      const slot = tri.triMaterial[t] < nslots ? tri.triMaterial[t] : 0
      triSlot[at + t] = slot
      triFlags[at + t] = clear[slot]
    }
  }
  /** Lo que se deforma en un vídeo va en sus propias listas (Stage.cardOf): aquí no se le guarda sitio, que con un personaje son cientos de megas. */
  const card = !!film && !!stage && bodies.some((b) => b.last), old = stage?.lists && (card || !stage.lists.card) && matches(stage.laid, bodies) ? stage : null, moved = new Set<Placed>()
  let lists: Lists, laid: Laid[]
  if (old) {
    lists = old.lists!
    laid = bodies.map((b, i) => {
      if (!film) (old.laid[i].part.reach = undefined, old.laid[i].part.ends = undefined)
      if (b.away) return old.laid[i]
      if (b.last && film) {
        const { part } = old.laid[i], look = b.clear.join("")
        // Si empieza a transparentarse, sus triángulos lo tienen que decir
        if ((part.signed = look !== old.laid[i].look)) (sign(lists, b, i, part.start), moved.add(part))
        return { ...old.laid[i], tri: b.tri, world: b.world, look, bent: false }
      }
      const was = old.laid[i], { o, tri, world, form } = b, { part } = was, look = b.clear.join(""), shaped = tri !== was.tri, bent = !!b.moves?.bends, went = shaped || part.soft || !sameMatrix(world, was.world) || bent || was.bent
      let own = was.own
      if (went && form.once) {
        own = worldBox(state, o)
        if (shaped && !moved.has(part)) {
          lists.positions.set(tri.positions, part.start * 9)
          lists.normals.set(tri.normals, part.start * 9)
          moved.add(part)
        }
      } else if (went) {
        own = place(tri, world, part.start, lists.positions, lists.normals)
        moved.add(part)
      }
      if (look !== was.look || (shaped && tri.triMaterial !== was.tri.triMaterial)) {
        sign(lists, b, i, part.start)
        moved.add(part)
      }
      return { id: o.id, tri, world, look, once: form.once, own, part, bent }
    })
    lists.forest.settle(film ? [...moved].filter((p) => !p.soft) : moved)
  } else {
    const parts: Placed[] = [], shapes: Placed[] = [], known = new Map<Form, Placed>(), own = card ? total - bodies.reduce((n, b) => n + (b.last ? b.tri.triFace.length : 0), 0) : total, room = { card, positions: new Float32Array(own * 9), normals: new Float32Array(own * 9), triObj: new Uint16Array(total), triSlot: new Uint8Array(total), triFlags: new Uint8Array(total) }
    let at = 0
    laid = bodies.map((b, i) => {
      const { o, tri, world, form } = b
      let part = form.once ? known.get(form) : undefined, own: Box | null = null
      if (!part) {
        part = { tree: bvhLater().treeOf(treeTriangles(o)), start: at, count: tri.triFace.length }
        if (form.once) {
          known.set(form, part)
          shapes.push(part)
          room.positions.set(tri.positions, at * 9)
          room.normals.set(tri.normals, at * 9)
        } else {
          parts.push(part)
          part.soft = card && b.last
          own = part.soft ? emptyBox() : place(tri, world, at, room.positions, room.normals)
        }
        sign(room as Lists, b, i, at)
        at += part.count
      }
      return { id: o.id, tri, world, look: b.clear.join(""), once: form.once, own: own ?? worldBox(state, o), part, bent: !!b.moves?.bends }
    })
    lists = { ...room, forest: new (bvhLater().Forest)(room.positions, total, parts, shared, shapes, bodies.filter((b) => b.form.once).length) }
  }
  const shapes = new Map<Placed, number>(), copies: Copy[] = [], movers: Mover[] = []
  bodies.forEach((b, i) => {
    laid[i].part.away = b.away
    if (!b.form.once) return
    const { part } = laid[i], m = b.moves ? mover(copies.length, b.moves.at, b.o) : null
    if (!shapes.has(part)) shapes.set(part, shapes.size)
    if (m) movers.push(m)
    copies.push({ away: b.away, form: shapes.get(part)!, world: b.world, box: m ? reachOf(m.boxes) : copyBox(state, b), object: i })
  })
  const first = film && stage ? bodies.findIndex((b) => b.last) : -1
  if (first >= 0) {
    const from = laid[first].part.start, each = total - from, n = Math.max(2, film!.frames()), card = stage!.cardOf(n, each), { forest } = lists, had = stage!.size === `${n} ${each}`
    stage!.size = `${n} ${each}`
    forest.still(moved)
    for (let i = first; i < bodies.length; i++) {
      const b = bodies[i], { part } = laid[i], sig = b.moves ? null : [b.o.skin?.mats, restMesh(b.o), ...b.world]
      if (b.away) continue
      const was = laid[i].sig
      laid[i].sig = sig
      if (had && old && sig && was && sig.every((v, k) => v === was[k])) { laid[i].own = { min: [...part.reach!.min] as Vec3, max: [...part.reach!.max] as Vec3 }; continue }
      const at = part.start - from
      for (let k = 0; k < (b.moves ? n : 1); k++) {
        const s = b.moves ? film!.still(b.o, b.moves, k) : b
        pose(s.o, s.world, part.tree, card.tris, card.norms, k * each + at)
      }
      // Lo que ahora está quieto, igual en todos los momentos
      if (!b.moves) for (let k = 1; k < n; k++) {
        card.tris.copyWithin((k * each + at) * 12, at * 12, (at + part.count) * 12)
        card.norms.copyWithin((k * each + at) * 3, at * 3, (at + part.count) * 3)
      }
      forest.flesh(part, card.tris, n, each, part.start - from)
      laid[i].own = { min: [...part.reach!.min] as Vec3, max: [...part.reach!.max] as Vec3 }
      moved.add(part)
    }
    Object.assign(stage!, { lists, laid, moved: [...moved], turn: stage!.turn + 1 })
    if (!old) stage!.since = stage!.turn
    const bvh = forest.crown(copies)
    bvh.motion = moveCrown(bvh, forest, movers, card, from, n)
    return { lists, laid, bvh }
  }
  const bent = film && laid.some((l) => l.bent) ? bend(bodies, laid, total, film) : null
  if (stage) {
    Object.assign(stage, { lists, laid, moved: [...moved], turn: stage.turn + 1 })
    if (!old) stage.since = stage.turn
  }
  const bvh = lists.forest.crown(copies)
  if (movers.length || bent) bvh.motion = moveTree(bvh, movers, bent, shared)
  return { lists, laid, bvh }
}
/** Lo que se deforma, en cada momento. Va al final de las listas; de lo que hay ahí, lo que está quieto se repite igual en todos. */
function bend(bodies: readonly Body[], laid: readonly Laid[], total: number, film: ReturnType<typeof watch>): Bent {
  const first = bodies.findIndex((b) => b.last), from = laid[first].part.start, size = (total - from) * 9, n = film.frames(), room = (): Float32Array[] => Array.from({ length: n }, () => new Float32Array(size)), out: Bent = { from, positions: room(), normals: room() }
  for (let i = first; i < bodies.length; i++) {
    const { o, tri, world, moves } = bodies[i], { part } = laid[i]
    let reach: Box | undefined
    for (let k = 0; k < n; k++) {
      const s = moves?.bends ? film.frame(o, moves, k) : { tri, world }, box = place(s.tri, s.world, part.start - from, out.positions[k], out.normals[k])
      if (reach) (boxGrow(reach, box.min), boxGrow(reach, box.max))
      else reach = box
    }
    part.reach = reach
  }
  return out
}
/** ¿Son las mismas mallas, en el mismo orden y guardadas igual? Que estén en otro sitio da lo mismo. */
function matches(laid: readonly Laid[], bodies: readonly Body[]): boolean {
  const known = new Map<Form, Placed>(), taken = new Set<Placed>()
  return laid.length === bodies.length && bodies.every(({ o, form0, form }, i) => {
    const l = laid[i]
    if (l.id !== o.id || l.once !== form.once || l.part.count !== form0.triFace.length) return false
    if (!form.once) return true
    // Las que compartían forma la siguen compartiendo, y nadie más
    if (!known.has(form) && !taken.has(l.part)) (known.set(form, l.part), taken.add(l.part))
    return known.get(form) === l.part
  })
}

/** Una malla de la escena. `form0`: sus triángulos sin posar; `tri`: lo que se ve, que con huesos no se calcula hasta que hace falta; `rest`: lo mismo en reposo, donde se calculan las texturas; `form`: con quién comparte triángulos; `moves`: qué hace con el obturador abierto; `last`: va al final, con lo que se deforma. */
const stills = new WeakMap<Obj, { above: readonly Obj[]; m: Mat4 }>()
/** worldMatrix, que de un fotograma a otro casi nunca cambia. Un objeto que ya está en el documento no se toca: se pone otro en su lugar, y lo mismo el grupo del que cuelga. */
function stillOf(state: State, o: Obj): Mat4 {
  const had = stills.get(o)
  if (had) {
    let p = o.parent, i = 0
    while (p && i < had.above.length && state.objects.get(p) === had.above[i]) p = had.above[i++].parent
    if (!p ? i === had.above.length : !state.objects.has(p) && i === had.above.length) return had.m
  }
  const above: Obj[] = []
  for (let p = o.parent; p && above.length < 256; ) { const up = state.objects.get(p); if (!up) break; above.push(up); p = up.parent }
  const m = worldMatrix(state, o)
  stills.set(o, { above, m })
  return m
}
type Body = { o: Obj; form0: TriBuffers; readonly tri: TriBuffers; rest: TriBuffers; world: Mat4; prep: TexPrep; clear: readonly number[]; form: Form; moves: Moves | null; last: boolean; away: boolean; hidden: number; /** No cuenta para el encuadre: no sale. */ aside: boolean; role: Role | null; /** No está donde dice el documento: `lean`. */ leans?: boolean }
/** Las mallas que tienen los mismos triángulos con las mismas ranuras. `once`: se guarda una sola vez, sin colocar. */
type Form = { uses: number; once: boolean }

/** Hasta dónde llega una malla de la escena en una dirección del mundo. */
function farthest(b: Body, x: number, y: number, z: number): number {
  const w = b.world, P = evaluatedMesh(b.o).P, u = w[0] * x + w[1] * y + w[2] * z, v = w[4] * x + w[5] * y + w[6] * z, s = w[8] * x + w[9] * y + w[10] * z, i = extreme(P, u, v, s)
  return u * P[i] + v * P[i + 1] + s * P[i + 2] + w[12] * x + w[13] * y + w[14] * z
}
/** La caja que ocupa otra caja, llevada por una matriz. */
function boxThrough(local: Box, m: Mat4): Box {
  const min: Vec3 = [m[12], m[13], m[14]], max: Vec3 = [m[12], m[13], m[14]]
  for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) {
    const a = m[c * 4 + k] * local.min[c], b = m[c * 4 + k] * local.max[c]
    min[k] += Math.min(a, b)
    max[k] += Math.max(a, b)
  }
  return { min, max }
}
/** La caja en el mundo de una copia. Con un pelo de más: los triángulos se guardan con menos decimales que los vértices. */
function copyBox(state: State, b: Body): Box {
  const local = evaluatedMesh(b.o).bbox(), box = b.leans ? boxThrough(local, b.world) : worldBox(state, b.o)
  for (let k = 0; k < 3; k++) {
    let e = 0
    for (let c = 0; c < 3; c++) e += Math.abs(b.world[c * 4 + k]) * Math.max(Math.abs(local.min[c]), Math.abs(local.max[c])) * 3e-7
    box.min[k] -= e
    box.max[k] += e
  }
  return box
}

/** ¿Puede no ser opaca cada ranura? (opacidad o vidrio en la base o en alguna capa) */
const clearSlots = (prep: TexPrep): number[] =>
  prep.slots.map((m) => (m.opacity < 1 || (m.transmission ?? 0) > 0 || (m.layers ?? []).some((l) => (l.set.opacity ?? 1) < 1 || (l.set.transmission ?? 0) > 0 || (l.set.photo && photoCuts(l.set.photo) && (prep.photos[photoKey(l.set.photo.maps)]?.has ?? 0) & HAS.ALPHA)) ? 1 : 0))

/** Empaqueta el estado para el trazador. Devuelve además la cámara usada y avisos para la IA. */
/** Los dibujos de todas las luces, seguidos. */
function joined(list: readonly Float32Array[], n: number): Float32Array {
  const out = new Float32Array(n)
  let at = 0
  for (const a of list) out.set(a, at), (at += a.length)
  return out
}

/** La misma escena con algún cambio, sin leer lo que aún no se haya calculado (copiarla con `...` obligaría a hacerlo todo). */
export const varied = (scene: PackedScene, change: Partial<PackedScene>): PackedScene => Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(scene), ...Object.getOwnPropertyDescriptors(change) }) as PackedScene

export function packScene(state: State, opts: PackOptions): { scene: PackedScene; camera: Record<string, unknown>; lights: number; air: { id: string; px: number[]; volume: true }[]; warnings: string[] } {
  const warnings: string[] = []
  const objs = [...state.objects.values()].filter((o) => meshed(o) && (isShown(state, o) || opts.stage?.cast.has(o.id)) && o.mesh.nf > 0)
  if (objs.length > 65000) throw new KultureError("unsupported", `Demasiados objetos para un render (${objs.length}; máximo 65000).`, { hint: "Une piezas con object.join." })
  photosAhead(wornBy(state, objs))
  // Lo que se ve (con la pose, si la hay) y, para las texturas, la misma malla en reposo: mismos triángulos en el
  // mismo orden, así el patrón va pegado a la piel y no resbala al posar
  const preps = new Map<string, TexPrep>(), clears = new Map<string, number[]>(), forms = new Map<TriBuffers, Map<string, Form>>()
  const film = opts.motion ? watch(state, opts.motion, warnings, !!opts.stage) : null, { stage } = opts
  // Casi nunca dice nadie quién lo ve: no se mira objeto por objeto
  let choosy = false
  for (const o of state.objects.values()) if (o.visibleTo || o.role) { choosy = true; break }
  const bodies = objs.map((o): Body => {
    const away = !isShown(state, o), moves = away ? null : film?.of(o, stage?.benders.has(o.id)) ?? null
    if (moves) (moves.bends ? stage?.benders : stage?.riders)?.add(o.id)
    const last = !!moves?.bends || !!stage?.benders.has(o.id)
    const bare = last && !!film && !!stage, form0 = bare ? plainTriangles(o) : restTriangles(o), own = sharedTexture(state, o), key = `${own.kin}|${own.toTex.join()}`
    // Dos copias del mismo tamaño comparten la receta entera. Los avisos de una copia son los de todas
    const hidden = choosy ? hiddenFrom(state, o) : 0, role = choosy ? roleOf(state, o) : null, aside = ((opts.seen ? hiddenFrom(opts.seen, opts.seen.objects.get(o.id) ?? o) : hidden) & 1) > 0
    let prep = preps.get(key), clear = clears.get(own.kin)
    if (!prep) preps.set(key, (prep = own))
    if (!clear) {
      clears.set(own.kin, (clear = clearSlots(own)))
      warnings.push(...own.warnings)
    }
    // Lo que no todos los rayos ven hay que mirarlo cara a cara, como un vidrio, para pasarlo por alto
    if (hidden) clear = clear.map(() => 1)
    let byLook = forms.get(form0)
    if (!byLook) forms.set(form0, (byLook = new Map()))
    // Una copia aplastada del todo no tiene matriz inversa con la que mirarla en su sitio: va suelta, ya colocada
    const still = stillOf(state, o), world = opts.lean ? opts.lean(o, still) : still, bones = !bare && skinOf(o)?.mats, look = clear.join("") + (flattened(world) || last ? `|${o.id}` : "") + (bones ? `|${gid(o.skin!)}` : "")
    let form = byLook.get(look)
    if (!form) byLook.set(look, (form = { uses: 0, once: false }))
    form.uses++
    // Lo que se mueve entero va siempre como copia: en cada instante, otra matriz
    if (!last && (moves || (stage?.riders.has(o.id) && !flattened(world)))) form.once = true
    return { o, form0, get tri() { return bare ? form0 : shownTriangles(o) }, rest: textureTriangles(o), world, prep, clear, form, moves, last, away, hidden, aside, role, ...(world === still ? {} : { leans: true }) }
  })
  // Un vidrio, si detrás de la imagen no hay nada que ver en él
  const sheer = !!opts.sheer && bodies.some((b) => !b.away && b.prep.slots.some((m) => (m.transmission ?? 0) > 0 || m.layers?.some((l) => (l.set.transmission ?? 0) > 0)))
  const picky = sheer || state.scene.floor === "elsewhere" || bodies.some((b) => !b.away && (b.hidden || b.role)), catches = bodies.some((b) => !b.away && b.role === "catcher")
  // Lo que se deforma, al final: así se sabe por el número del triángulo
  if (bodies.some((b) => b.last)) bodies.sort((a, b) => Number(a.last) - Number(b.last))
  // Una forma que se repite mucho se guarda una vez, sin colocar; lo demás va colocado en el mundo
  const worth = opts.worth ?? WORTH
  let total = 0
  for (const [tri, looks] of forms) for (const f of looks.values()) {
    const nt = tri.triFace.length
    f.once ||= f.uses > 1 && (f.uses - 1) * nt >= worth
    total += f.once ? nt : nt * f.uses
  }
  // Colocar los triángulos y levantar el árbol es lo que más cuesta, y quien traza con las unidades de la tarjeta no lo necesita: se hace cuando
  // alguien lo pide por primera vez
  let made: ReturnType<typeof layOut> | null = null
  const lay = (): ReturnType<typeof layOut> => (made ??= layOut(state, bodies, total, stage, !!opts.shared, film))
  const stirs = !!film && bodies.some((b) => b.moves || (b.last && stage)), placed = new Map<Form, number>()
  let filled = 0
  /** En qué triángulo de la escena empieza cada malla (las copias de una forma, en el mismo). */
  const starts = bodies.map(({ form0, form }) => {
    const known = form.once ? placed.get(form) : undefined
    if (known !== undefined) return known
    const at = filled
    if (form.once) placed.set(form, at)
    filled += form0.triFace.length
    return at
  })
  // Lo que ocupa todo solo hace falta si de ahí sale algo que se ve: el encuadre, la altura del suelo o la de la niebla
  const seat0 = opts.eye || opts.camera || (opts.view === undefined && state.scene.camera), sized = !seat0 || state.scene.floor !== "none" || !!state.scene.fog
  const boxOf = (b: Body, i: number): Box => (b.last && film ? lay().laid[i].own : worldBox(state, b.o))
  const objects: PackedObject[] = []
  const box = emptyBox(), focusBox = emptyBox()
  const focusIds = opts.focus?.length ? new Set(opts.focus) : null
  if (focusIds) for (const id of focusIds) getObject(state, id)
  const sizes = new Map<string, { mean: Float64Array; prep: TexPrep }>(), told = new Set<string>()
  const solids: { i: number; o: Obj; world: Mat4 }[] = []
  bodies.forEach((b, oi) => {
    const { o, form0, rest, world, prep, clear, last } = b, nt = form0.triFace.length, own = !b.away && sized && !b.aside ? boxOf(b, oi) : null
    if (own) for (const g of !focusIds || focusIds.has(o.id) ? [box, focusBox] : [box]) {
      boxGrow(g, own.min)
      boxGrow(g, own.max)
    }
    const near = likeness(prep)
    let first = sizes.get(near)
    if (!first) sizes.set(near, (first = { mean: slotMeans(prep, rest), prep }))
    // De las copias que solo cambian de tono, el mismo con el suyo
    const slotMean = first.prep.tone.every((v, c) => v === prep.tone[c]) ? first.mean : first.mean.map((v, k) => (k % SURF_SIZE < 3 ? (v * prep.tone[k % SURF_SIZE]) / first.prep.tone[k % SURF_SIZE] : v))
    let open = false
    const glassy = clear.some((c, s) => c && (prep.slots[s].transmission ?? 0) > 0)
    const deep = prep.slots.some((m) => (m.subsurface ?? 0) > 0 || m.layers?.some((l) => l.set.subsurface))
    if (glassy || deep) {
      open = isOpen(restMesh(o))
      if (deep && !open) solids.push({ i: oi, o, world })
      if (open && glassy && !told.has(prep.kin)) warnings.push(`"${o.id}" lleva vidrio pero su malla está abierta: se trata como una lámina fina (la luz la cruza sin desviarse).`)
      told.add(prep.kin)
    }
    const w3 = m4.mul(prep.toTex, m4.invert(world)), posed = isMoved(o) || last
    objects.push({
      id: o.id, triStart: starts[oi], triCount: nt, flip: m4.det3(world) < 0, prep, worldToTex: w3,
      normalToTex: m4.normalMatrix(w3),
      gradToWorld: [w3[0], w3[4], w3[8], 0, w3[1], w3[5], w3[9], 0, w3[2], w3[6], w3[10], 0, 0, 0, 0, 1],
      slotMean, open, thin: 0, ...(b.hidden ? { hidden: b.hidden } : {}), ...(b.role ? { role: b.role } : {}), ...(o.tags.includes("liquid") ? { liquid: true, ...(o.flow && isTold(o.flow) ? { merged: true } : {}) } : {}),
      // Perezosas de verdad: dentro de un `...{ }` se calcularían al copiarlas
      posed, get restP() { return posed ? restCorners(rest, prep.toTex).p : undefined }, get restN() { return posed ? restCorners(rest, prep.toTex).n : undefined },
    })
  })

  if (solids.length) for (const [i, thin] of thinness(solids)) objects[i].thin = thin

  const { map: envMap, sun: sky, moon } = environmentImage(state.scene.environment, opts.image)
  // Lo que brilla sin ser una luz. Las copias van numeradas como las cuenta layOut
  let copied = 0, seats: Glow["seats"] | null = null
  const copyOf = bodies.map((b) => (b.form.once ? copied++ : -1)), shining = glowOf(objects, (i) => ({ tri: bodies[i].form0, world: bodies[i].world, away: bodies[i].away }), () => { const [r, g, b] = envOnGround(makeEnv(state.scene.environment, envMap, false)); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / Math.PI })
  const seated = ({ at, tables, upTo }: Omit<Glow, "seats">): Glow["seats"] => Array.from(upTo, (_, k) => {
    const i = at[k * GLOW_AT], { tree, start } = lay().laid[i].part
    return { copy: copyOf[i], start, place: placesOf(tree.order, tables[at[k * GLOW_AT + 1]]) }
  })

  // Luces
  const lightObjs = [...state.objects.values()].filter((o) => o.kind === "light" && o.light && isShown(state, o))
  const masks: Float32Array[] = [], where = new Map<Float32Array, number>()
  let drawn = 0
  /** El dibujo que lleva una luz, guardado una vez aunque lo lleven varias. */
  const masked = (l: LightDef): Pick<LightInput, "mask"> => {
    const t = lightTable(l)
    if (!t) return {}
    if (!where.has(t.rgb)) where.set(t.rgb, drawn), masks.push(t.rgb), (drawn += t.w * t.h)
    return { mask: { kind: t.kind, at: where.get(t.rgb)!, w: t.w, h: t.h } }
  }
  // Las luces solo para algunos: se marcan ellos y lo que cuelga de ellos
  const wanted = new Set(lightObjs.flatMap((o) => o.light!.only ?? []))
  if (wanted.size) for (const p of objects) for (let x = state.objects.get(p.id); x; x = x.parent ? state.objects.get(x.parent) : undefined) if (wanted.has(x.id)) { p.chosen = true; break }
  const lights: LightInput[] = lightObjs.map((o) => {
    const hidden = choosy ? hiddenFrom(state, o) : 0
    return { id: o.id, def: o.light!, matrix: worldMatrix(state, o), ...masked(o.light!), ...(hidden ? { hidden } : {}) }
  })
  // Entorno de imagen: el cielo físico (que trae su sol, si no hay ya uno puesto a mano) o una foto HDR
  let sun: PackedScene["sun"] = null
  const E = state.scene.environment.strength
  // La luna alumbra como un sol muy flojo. Va antes: con un sol puesto a mano, no hay ninguno de los dos
  if (moon && E > 0 && !lights.some((l) => l.def.type === "sun")) {
    const top = Math.max(...moon.irradiance), def: LightDef = { ...DEFAULT_LIGHT, type: "sun", power: top * E, angle: moon.angle }
    if (top > 0) lights.push({ id: "(luna)", def, matrix: [...m4.rotationEuler(aimEuler(moon.dir, [0, 0, 0]))] as Mat4, ...masked(def), rgb: [moon.irradiance[0] / top, moon.irradiance[1] / top, moon.irradiance[2] / top] })
  }
  if (sky && E > 0 && sky.irradiance[0] > 0 && !lights.some((l) => l.def.type === "sun" && l.id !== "(luna)")) {
    const [x, y, z] = sky.dir, top = Math.max(...sky.irradiance), cos = Math.cos((sky.angle * Math.PI) / 360)
    const m = [...m4.rotationEuler(aimEuler([x, y, z], [0, 0, 0]))] as Mat4
    const { pattern } = state.scene.environment.sun ?? {}, def: LightDef = { ...DEFAULT_LIGHT, type: "sun", power: top * E, angle: sky.angle, ...(pattern ? { pattern } : {}) }
    lights.push({ id: "(sol)", def, matrix: m, ...masked(def), rgb: [sky.irradiance[0] / top, sky.irradiance[1] / top, sky.irradiance[2] / top] })
    const L = E / (Math.PI * Math.max(1e-9, 1 - cos * cos))
    sun = { dir: sky.dir, cos, radiance: [sky.irradiance[0] * L, sky.irradiance[1] * L, sky.irradiance[2] * L] }
  }

  // Niebla, humo y fuego
  const air = packHaze(state, box, !!opts.shared)
  lights.push(...air.lights)
  warnings.push(...air.warnings)
  if (!boxValid(box)) for (const o of state.objects.values()) if (o.volume && isShown(state, o)) {
    // Sin mallas, se encuadra lo que flota
    const b = worldBox(state, o)
    boxGrow(box, b.min)
    boxGrow(box, b.max)
  }

  // Cámara: la pedida, la activa o un encuadre automático
  const aspect = (opts.width / opts.height) * (opts.stereo ? (opts.stereo.over ? 2 : 0.5) : 1)
  const subject: Box = boxValid(focusBox) ? focusBox : boxValid(box) ? box : { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] }
  const camId = opts.eye ? null : opts.camera === undefined || opts.camera === null ? (opts.view === undefined ? state.scene.camera : null) : idOf(state.objects, String(opts.camera))
  let camera: PackedCamera
  let cameraInfo: Record<string, unknown>
  let optics: CameraDef | null = null
  if (camId) {
    const o = state.objects.get(camId)
    if (!o || o.kind !== "camera" || !o.camera) {
      const ids = [...state.objects.values()].filter((x) => x.kind === "camera").map((x) => x.id)
      throw new KultureError("not_found", `No existe la cámara "${camId}".`, { path: "camera", hint: `Cámaras: ${ids.join(", ") || "(ninguna; créala con camera.frame)"}.${suggest(camId, ids)}` })
    }
    camera = { ...eyeOf(state, o, aspect), lensR: 0, focusD: 1, blades: o.camera.blades ?? 0 }
    cameraInfo = { id: o.id, position: rv(camera.eye), ...(o.camera.ortho ? { ortho: r3(o.camera.ortho) } : { lens: o.camera.lens }), ...(o.camera.aim ? { aimsAt: rv(o.camera.aim) } : {}) }
    optics = o.camera
  } else if (opts.eye) {
    camera = { ...opts.eye, lensR: 0, focusD: 1, blades: 0 }
    cameraInfo = { auto: true, position: rv(opts.eye.eye) }
  } else {
    const view = opts.view ?? "persp"
    const preset = typeof view === "string" ? VIEWS[view] : null
    if (typeof view === "string" && !preset)
      throw new KultureError("bad_params", `Vista desconocida: "${view}".`, { path: "view", hint: `Vistas: ${Object.keys(VIEWS).join(", ")}, o { azimuth, elevation } en grados.${suggest(view, Object.keys(VIEWS))}` })
    const az = preset ? preset.az : (view as { azimuth: number }).azimuth, el = preset ? preset.el : (view as { elevation: number }).elevation
    if (!Number.isFinite(az) || !Number.isFinite(el)) throw new KultureError("bad_params", "`view` necesita { azimuth, elevation } en grados.", { path: "view", example: { view: { azimuth: 35, elevation: 20 } } })
    const lens = 70
    // Se ciñe a la silueta de lo que se encuadra (todo, o los objetos de `focus`)
    const seen = focusIds && boxValid(focusBox) ? bodies.filter((b) => focusIds.has(b.o.id)) : bodies
    const f = frameBox(subject.min, subject.max, az, el, lens, aspect, 0.8, seen.length ? (x, y, z) => {
      let far = -Infinity
      for (const b of seen) {
        const d = farthest(b, x, y, z)
        if (d > far) far = d
      }
      return far
    } : undefined)
    camera = { ...eyeAt(f.eye, f.aim, lens, aspect), lensR: 0, focusD: 1, blades: 0 }
    cameraInfo = { auto: true, view: typeof view === "string" ? view : { azimuth: r3(az), elevation: r3(el) }, position: rv(f.eye), aimsAt: rv(f.aim), lens }
  }

  // Suelo que recoge sombras
  let floor: PackedScene["floor"] = null
  // Si ya hay algo que recoge las sombras, el suelo invisible sobra: recogería también las de eso, que en la foto no están
  if (state.scene.floor !== "none" && !catches) {
    const color = new Float64Array(3)
    // El de la imagen entera, aunque esta sea una capa sin fondo
    const bg = (opts.seen ?? state).scene.background
    hexToLinear(typeof bg === "object" ? bg.bottom : typeof bg === "string" && bg.startsWith("#") ? bg : "#808080", color)
    // Un pelo por debajo de la altura pedida: así un suelo de verdad a esa misma altura lo tapa entero, en vez de
    // disputarse cada píxel con él
    const z = state.scene.floorHeight ?? (boxValid(box) ? box.min[2] : 0), size = boxValid(box) ? Math.max(...boxSize(box)) : 1
    floor = { z: z - Math.max(1e-6, size * 2e-4), color: [color[0], color[1], color[2]], ...(state.scene.floor === "elsewhere" ? { elsewhere: true } : {}) }
    if (bg === "environment") {
      // Con todo lo que le llega sin nada encima (el entorno y los soles), devuelve lo que se ve ahí en el entorno
      const E0 = envOnGround(makeEnv(state.scene.environment, envMap, false)), L = packLights(lights.filter((l) => l.def.type === "sun")), ls = new Float64Array(LS_SIZE)
      for (let i = 0; i < lightCount(L); i++) if (sampleLight(L, i, 0, 0, 0, 0, 0, ls) && ls[LS.DZ] > 0) for (let c = 0; c < 3; c++) E0[c] += (ls[LS.R + c] * ls[LS.DZ]) / (ls[LS.PDF] || 1)
      if (E0.every((v) => v > 1e-6)) floor.sky = [Math.PI / E0[0], Math.PI / E0[1], Math.PI / E0[2]]
    }
  }
  const seat = film?.scene(camId, aspect, lights), motion = seat && (stirs || seat.camera || seat.lit.length || stage?.moving) ? { keys: KEYS, ...seat } : undefined
  if (motion && film!.airMoves()) warnings.push("El humo y el fuego no dejan rastro: salen como están a mitad de la foto.")
  // Lo que se mida desde aquí (a qué distancia está lo que se enfoca), con la escena a mitad de la foto
  setShutter(0.5)
  if (optics?.exposure) camera.ev = optics.exposure
  if (optics?.fstop && !camera.ortho) {
    // Diafragma: el radio sale de la focal real en milímetros, así que el desenfoque es el de una cámara de verdad
    camera.lensR = optics.lens / 2000 / optics.fstop
    const f = optics.focus
    const o = typeof f === "string" ? state.objects.get(f) : undefined
    if (typeof f === "string" && !o) warnings.push(`La cámara enfoca a "${f}", que ya no existe: enfoca a donde mira.`)
    const b = o ? worldBox(state, o) : null
    const point: Vec3 = b && boxValid(b) ? boxCenter(b) : Array.isArray(f) ? (f as unknown as Vec3) : optics.aim ?? v3.add(camera.eye, camera.forward)
    let depth = v3.dot(v3.sub(point, camera.eye), camera.forward)
    if (o || !f) {
      // Se enfoca la superficie que da a la cámara, no el centro del objeto
      const d = v3.norm(v3.sub(point, camera.eye)), t = glance(state, o ? bodies.filter((b) => b.o.id === o.id) : bodies.filter((b) => !b.aside), camera.eye, d)
      if (o ? t < Infinity : t < v3.dist(point, camera.eye) * 1.5) depth = t * v3.dot(d, camera.forward)
    }
    camera.focusD = Math.max(1e-3, depth)
    cameraInfo = { ...cameraInfo, fstop: optics.fstop, focusDistance: r3(camera.focusD), ...(f ? { focus: f } : {}) }
  }
  if (state.scene.fog) {
    const c = boxCenter(subject), far = v3.dist(camera.eye, c), T = hazeClear({ ...air.haze!, media: new Float64Array(0), grids: [] }, ...camera.eye, ...v3.norm(v3.sub(c, camera.eye)), far)
    if (T < 0.05) warnings.push(`La niebla se come lo que se retrata: está a ${r3(far)} m y solo se ve hasta ${state.scene.fog.visibility}. Acerca la cámara o sube \`visibility\` en scene.fog.`)
  }
  // Un trozo: la misma cámara, con los rayos corridos hacia él
  const [cutX, cutY, cutR, cutB] = opts.crop ?? [0, 0, opts.width, opts.height], W = cutR - cutX, H = cutB - cutY
  if (opts.round) {
    camera.round = true
    camera.tanX = opts.round / 360
    camera.tanY = 1
    camera.ortho = false
    delete camera.bend
    delete camera.fish
    delete camera.shift
  }
  if (camera.round || camera.fish) {
    camera.lensR = 0
    // Con el obturador abierto se mueve, pero abarca siempre lo mismo
    if (motion?.camera) for (let i = 0; i < motion.camera.length; i += CAMERA_STRIDE) (motion.camera[i + 3] = camera.tanX), (motion.camera[i + 7] = camera.tanY)
  }
  if (opts.stereo) {
    const { apart, meet, over } = opts.stereo, around = !!camera.round || !!camera.fish
    if (camera.ortho) throw new KultureError("bad_params", "Una cámara sin perspectiva no tiene dos ojos: los dos verían lo mismo.", { path: "stereo", hint: "Quítale `ortho` (camera.update { ortho: null }) o mira por otra cámara." })
    // Donde se mira: ahí las dos imágenes coinciden, y lo que está más cerca sale de la pantalla
    const aim = optics?.aim ?? (boxValid(subject) ? boxCenter(subject) : null), far = meet || (aim ? Math.max(1e-3, v3.dot(v3.sub(aim, camera.eye), camera.forward)) : 3), eyes = apart ?? (around ? 0.064 : Math.min(0.064, far / 30))
    camera.stereo = { half: eyes / 2, converge: around || meet === 0 ? 0 : 1 / far, over }
    cameraInfo = { ...cameraInfo, stereo: { apart: r3(eyes * 1000) / 1000, ...(camera.stereo.converge ? { meet: r3(far) } : {}), layout: over ? "over" : "side" } }
  }
  if (opts.crop) {
    const w = W / opts.width, h = H / opts.height
    camera.crop = { x: ((cutX + cutR) / opts.width - 1) / w, y: (1 - (cutY + cutB) / opts.height) / h, w, h }
    camera.tanX *= w
    camera.tanY *= h
    if (motion?.camera) for (let i = 0; i < motion.camera.length; i += CAMERA_STRIDE) {
      motion.camera[i + 3] *= w
      motion.camera[i + 7] *= h
    }
  }
  const spot = opts.crop && ([opts.width, cutY * opts.width + cutX] as const)
  const [offX, offY] = offOf(camera)
  // La llama más viva que se ve en la foto: la exposición automática no la quema
  let glare = 0
  for (const f of air.flames) if (f.level > glare && f.points.some((p) => {
    const d = v3.sub(p, camera.eye), z = v3.dot(d, camera.forward), k = camera.ortho ? 1 : z
    const a = v3.dot(d, camera.right) / k, b = v3.dot(d, camera.up) / k, m = bent(camera.bend, a * a + b * b)
    if (!(z > 0) || Math.abs((a * m) / camera.tanX - offX) > 1 || Math.abs((b * m) / camera.tanY - offY) > 1) return false
    const from: Vec3 = camera.ortho ? v3.sub(p, v3.scale(camera.forward, z)) : camera.eye, far = v3.dist(p, from)
    return glance(state, bodies, from, v3.norm(v3.sub(p, from)), far) === Infinity
  })) glare = f.level
  const ev = typeof state.scene.exposure === "number" ? state.scene.exposure : 0
  const veiled = (m: Material): boolean => { const l = m.layers ?? [], lit = m.emissiveStrength > 0 && !/^#0{3,6}$/.test(m.emissive); return (lit || l.some((x) => x.set.emissive !== undefined || (x.set.emissiveStrength ?? 0) > 0)) && (m.opacity < 1 || l.some((x) => (x.set.opacity ?? 1) < 1)) }
  const veils = [...state.objects.values()].some((o) => meshed(o) && isShown(state, o) && o.materials.some((id) => { const m = state.materials.get(id); return !!m && veiled(m) }))
  const scene: PackedScene = {
    width: W, height: H,
    get bvh() { return lay().bvh }, ...(opts.stage ? { stage: opts.stage } : {}),
    get normals() { return shared(lay().lists.normals, !!opts.shared) }, get triObj() { return shared(lay().lists.triObj, !!opts.shared) }, get triSlot() { return shared(lay().lists.triSlot, !!opts.shared) }, get triFlags() { return shared(lay().lists.triFlags, !!opts.shared) },
    figures: bodies.map(({ o, form0, rest, world, clear, form, moves, last, away, hidden, role }) => {
      // Lo que lleva huesos se posa allí, aunque sea para una foto
      const soft = (last && !!film) || !!skinOf(o)?.mats
      return {
        id: o.id, tri: form0, rest: isMoved(o) || last ? rest : null, world, clear, away, apart: form.once || !!hidden || !!role, ...(picky ? { mask: (0x3f & ~hidden) | (role === "catcher" ? 0xc0 : 0x80) } : {}), at: moves && !moves.bends ? moves.at : null,
        soft: soft ? { frames: moves?.bends ? film!.frames() : 1, pose: (k: number) => (moves?.bends ? film!.still(o, moves, k) : { o, world }) } : null,
      }
    }),
    objects, lights: packLights(lights), ...(shining ? { glow: { ...shining, get seats() { return (seats ??= seated(shining)) } } } : {}), ...(masks.length ? { masks: joined(masks, drawn * 3) } : {}), env: state.scene.environment, envMap, sun, camera, floor, haze: air.haze, aerial: state.scene.aerial && packAerial(state.scene.aerial, makeEnv(state.scene.environment, envMap, false)), glare,
    ...(state.scene.drift ? { windy: true, drift: packDrift(state, makeEnv(state.scene.environment, envMap, false), packLights(lights.filter((l) => l.def.type === "sun")), floor?.z ?? state.scene.floorHeight ?? (boxValid(box) ? box.min[2] : 0)) } : {}),
    ...(veils ? { veils } : {}), ...(picky || lights.some((l) => l.hidden) ? { picky: true } : {}), ...(catches ? { catches } : {}), ...(sheer ? { sheer } : {}), ...(opts.groups ? { groups: { count: opts.groups.count, lights: lights.map((l) => opts.groups!.of(l.id === "(sol)" ? "environment" : l.id)), sky: opts.groups.of("environment"), things: objects.map((o) => opts.groups!.of(o.id)) } } : {}),
    clamp: 12 / Math.pow(2, ev), seed: 1, ...(spot ? { spot } : {}), ...(motion ? { motion } : {}), ...(opts.caustics ? { caustics: true } : {}),
  }
  if (opts.caustics) {
    if (!objects.some((o) => !o.open && Array.from({ length: o.slotMean.length / SURF_SIZE }, (_, k) => o.slotMean[k * SURF_SIZE + SURF.TRANSMISSION]).some((t) => t > 0))) warnings.push("`caustics` no cambia nada: no hay vidrio macizo ni líquido a la vista.")
    else if (!lights.some((l) => l.def.type === "area" || (l.def.type !== "sun" && l.def.radius > 0)) && !(state.scene.environment.strength > 0)) warnings.push("Ninguna luz tiene tamaño para que el vidrio la junte: pon un panel (light.create { type: 'area' }) o dale `radius` a la bombilla.")
    else if (lights.length && lights.every((l) => l.def.type === "sun" && l.def.angle < 4.1)) warnings.push("El sol es demasiado pequeño para `caustics`: con él el vidrio sigue con la sombra aproximada. Para ver la mancha de luz, un panel (light.create { type: 'area' }) o un sol más ancho (sunSize: 5; en una luz de tipo sun, angle: 5).")
  }
  // Dónde cae cada volumen en la imagen, para contarlo en los datos del render
  const airSpots = [...state.objects.values()].filter((o) => o.volume && isShown(state, o)).flatMap((o) => {
    const b = worldBox(state, o)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let i = 0; i < 8; i++) {
      const d = v3.sub([i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]], camera.eye), z = camera.ortho ? 1 : Math.max(1e-6, v3.dot(d, camera.forward))
      const a = v3.dot(d, camera.right) / z, c = v3.dot(d, camera.up) / z, m = bent(camera.bend, Math.min(4, a * a + c * c)), x = ((a * m) / camera.tanX - offX + 1) / 2 * W, y = (1 - (c * m) / camera.tanY + offY) / 2 * H
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
    const px = [Math.max(0, x0), Math.max(0, y0), Math.min(W - 1, x1), Math.min(H - 1, y1)].map(Math.round)
    return px[2] > px[0] && px[3] > px[1] ? [{ id: o.id, px, volume: true as const }] : []
  })
  return { scene, camera: cameraInfo, lights: lights.length, air: airSpots, warnings: [...new Set(warnings)] }
}
