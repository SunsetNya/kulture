// De la escena empaquetada (PackedScene, la misma que usa el trazador de JavaScript) a los búferes de la GPU.
// Las posiciones de cada registro están descritas en src/gpu/wgsl/scene.wgsl, texture.wgsl y lights.wgsl.

import { spends } from "../tex/reckon.ts"
import { m4 } from "../math/vec.ts"
import type { Placed } from "../render/bvh.ts"
import { COPY_STRIDE, type PackedScene, finest } from "../render/types.ts"
import { SURF, SURF_SIZE, type EdgeFieldData, type TexPrep } from "../tex/types.ts"
import { type FieldNode, type PiecesIR, type SlotIR, type Table, lowerTexture } from "../tex/ir.ts"
import { type PhotoData, type PhotoIR } from "../tex/photo.ts"
import { dyeAt, reliefOf } from "../tex/eval.ts"
import { PERM } from "../tex/noise.ts"
import { dielectricTable, ggxTable, glassTable, sheenTable } from "../render/bsdf.ts"
import { makeEnv, BOXES } from "../render/env.ts"
import { packRGB } from "../render/hdr.ts"
import { LIGHT_STRIDE, lightCount } from "../render/lights.ts"
import { GLOW_AT } from "../render/glow.ts"
import { gazeOf, offOf, pixelAngle, strange } from "../render/lens.ts"
import { FOG_SIZE, MED, MEDIUM } from "../render/haze.ts"
import { KultureError } from "../core/errors.ts"
import type { Lamps } from "./waves.ts"
import type { RayGround } from "./rays.ts"

export const OBJ_STRIDE = 41, SLOT_STRIDE = SURF_SIZE * 2 + 10, LAYER_STRIDE = 28, PHOTO_STRIDE = 50
const LEAF = 0x80000000
/** Huecos de la pila del intérprete de máscaras (`stk` en texture.wgsl). */
const MASK_STACK = 8
/** Huecos de la pila del recorrido (`STACK_SIZE` en bvh.wgsl). */
export const BVH_STACK = 72
/** Vectores de cada copia de una forma repetida, detrás de los nodos (`COPY_SIZE` en bvh.wgsl). */
const COPY_SIZE = 6

/**
 * Un búfer de palabras de 32 bits que crece solo; se escribe como entero (`u`) o como real (`f`).
 * Al crecer cambia de array: reserva primero, guarda la posición y escribe después. `w.f[w.reserve(1)] = x` escribiría
 * en el array viejo, porque JavaScript evalúa `w.f` antes que el índice.
 */
export class Words {
  u = new Uint32Array(1 << 16)
  f = new Float32Array(this.u.buffer)
  n = 0
  reserve(k: number): number {
    const at = this.n
    this.n += k
    if (this.n > this.u.length) {
      let cap = this.u.length
      while (cap < this.n) cap *= cap < 1 << 26 ? 2 : 1.25
      this.grow(cap)
    }
    return at
  }
  private grow(cap: number): void {
    const u = new Uint32Array(Math.ceil(cap))
    u.set(this.u)
    this.u = u
    this.f = new Float32Array(u.buffer)
  }
  /** Deja sitio para `k` palabras más, y un poco de sobra. */
  room(k: number): void {
    if (this.n + k > this.u.length) this.grow((this.n + k) * 1.05 + (1 << 20))
  }
  int(v: number): void {
    const at = this.reserve(1)
    this.u[at] = v
  }
  real(v: number): void {
    const at = this.reserve(1)
    this.f[at] = v
  }
  reals(v: ArrayLike<number>): number {
    const at = this.reserve(v.length)
    this.f.set(v, at)
    return at
  }
  ints(v: ArrayLike<number>): number {
    const at = this.reserve(v.length)
    this.u.set(v, at)
    return at
  }
}

export type EncodedScene = { nodes: Float32Array; tris: Float32Array; norms: Uint32Array; data: Words; uniforms: ArrayBuffer; depth: number; /** ¿Hay alguna ranura recortada por una foto? */ cutout: boolean; /** Desde qué palabra de `data` cambia algo respecto al fotograma anterior del mismo vídeo. */ from: number; photos: PhotoSlice[]; /** Las luces, para quien las quiera aparte (waves.ts). */ lamps: () => Lamps }
/** Un juego de fotos en la tarjeta: sus datos sin los `first` niveles mayores, y en qué palabra empieza. */
export type PhotoSlice = { data: PhotoData; first: number; at: number; words: Uint32Array }

const OP: Record<string, number> = {
  const: 0, noise: 1, cellsRandom: 2, cellsBorder: 3, cellsFill: 4, stripes: 5, rings: 6, checker: 7, dots: 8, bricks: 9, gradient: 10,
  edges: 11, facing: 12, faces: 13, bricksRandom: 14, weave: 15, joint: 16, image: 17, spot: 18, edgesAt: 19, and: 32, or: 33, not: 34, breakup: 35, smooth: 36, power: 37, fade: 38, gate: 39, cellsDots: 20, mark: 21, place: 22, take: 23, deed: 40, keep: 41, unit: 42, stash: 43,
}

/** Una máscara de cantos o de huecos. */
export type EdgesNode = Extract<FieldNode, { op: "edges" }>
/** Un campo de aristas, como lo lee edgeSum en texture.wgsl. Devuelve dónde está. */
export function writeEdges(w: Words, e: EdgeFieldData): number {
  const keys = w.ints(e.keys), start = w.ints(e.start), list = w.ints(e.list), seg = w.reals(e.seg), at = w.reserve(9)
  w.f[at] = e.cell
  w.f.set(e.origin, at + 1)
  w.u.set([e.keys.length - 1, keys, start, list, seg], at + 4)
  return at
}

/** Escribe las texturas de los objetos. Las tablas, los campos de aristas y las máscaras repetidas se guardan una vez. */
function textureWriter(w: Words, slices: Map<PhotoData, PhotoSlice>, keep: Keep | null, baked: (n: EdgesNode) => { at: number; parts: number } | null) {
  const seen = new Map<object, number>()
  /** Lo que sigue igual de un fotograma al siguiente se queda escrito para todos. Lo que sale nuevo en cada uno (la malla de un líquido), no: se iría acumulando. */
  const ever = (key: object, write: () => number): number => {
    const at = keep?.fixed.get(key)
    if (at !== undefined || !keep) return at ?? once(key, write)
    keep.now.add(key)
    if (keep.last && !keep.last.has(key)) return once(key, write)
    const fresh = write()
    keep.fixed.set(key, fresh)
    keep.grown = true
    return fresh
  }
  const once = (key: object, write: () => number): number => {
    let at = seen.get(key)
    if (at === undefined) seen.set(key, (at = write()))
    return at
  }
  const table = (t: Table) => ever(t, () => w.reals(t))
  const edges = (e: EdgeFieldData) =>
    ever(e, () => writeEdges(w, e))
  const bits = (m: Uint8Array) =>
    ever(m, () => {
      const at = w.reserve((m.length >> 5) + 1)
      for (let i = 0; i < m.length; i++) if (m[i]) w.u[at + (i >> 5)] |= 1 << (i & 31)
      return at
    })
  /** Una foto puesta en un material (registro descrito en photo.wgsl). */
  const photo = (p: PhotoIR): number =>
    once(p, () => {
      const s = slices.get(p.data)!, d = p.data, uv = p.uv ? ever(p.uv, () => w.reals(p.uv!)) : 0
      const at = w.reserve(PHOTO_STRIDE)
      w.u.set([s.at, Math.max(1, d.width >> s.first), Math.max(1, d.height >> s.first), d.levels - s.first, d.stride, d.has, p.proj, p.repeat], at)
      w.f.set([p.iu, p.iv, p.c, p.s, p.ou, p.ov], at + 8)
      w.u[at + 14] = p.cut ? 1 : 0
      w.f.set([...p.gain, p.rough, p.ku, p.kv, p.glow], at + 15)
      w.u[at + 22] = uv
      const own = p.place ?? p.unit
      if (own) w.f.set(own, at + 23)
      for (let k = s.first; k < d.levels; k++) w.u[at + 37 + k - s.first] = d.at[k] - d.at[s.first]
      return at
    })
  /** Datos que una máscara necesita fuera de sus instrucciones (se escriben antes que ellas). */
  const prepare = (n: FieldNode): void => {
    if (n.op === "image") {
      photo(n.p)
      if (n.table) table(n.table)
    } else if (n.op === "noise") {
      table(n.table)
      table(n.tableLow)
    } else if (n.op === "cellsFill" || (n.op === "weave" && n.table)) table(n.table!)
    else if (n.op === "edges") baked(n) ?? edges(n.field)
    else if (n.op === "faces") bits(n.mask)
    else if (n.op === "mark") ever(n.at, () => w.ints(n.at))
    else if (n.op === "and" || n.op === "or") n.items.forEach(prepare)
    else if (n.op === "reckon") n.fields.forEach(prepare)
    else if (n.op === "not" || n.op === "smooth" || n.op === "power" || n.op === "fade") prepare(n.a)
    else if (n.op === "breakup") {
      table(n.table)
      prepare(n.a)
    }
  }
  /** Reserva una instrucción: cabecera (código en los 8 bits bajos, longitud en el resto) y `k` parámetros. */
  const op = (name: string, k: number): number => {
    const at = w.reserve(1 + k)
    w.u[at] = OP[name] | ((1 + k) << 8)
    return at + 1
  }
  /** Escribe una máscara en notación postfija. Devuelve los huecos de pila que necesita. */
  const mask = (n: FieldNode, slot = 0): number => {
    switch (n.op) {
      case "const": {
        const a = op("const", 1)
        w.f[a] = n.v
        return 1
      }
      case "noise": {
        const a = op("noise", 17)
        w.f.set([n.ix, n.iy, n.iz], a)
        w.u[a + 3] = n.oct
        w.f.set([n.gain, n.lac, n.warp], a + 4)
        w.u.set([n.seed, n.low, table(n.tableLow), table(n.table), n.kind], a + 7)
        w.f.set([...n.dir, n.lean, n.freq], a + 12)
        return 1
      }
      case "cellsRandom":
      case "cellsBorder":
      case "cellsFill": {
        const a = op(n.op, 4)
        w.f[a] = n.inv
        w.f[a + 1] = n.jitter
        w.u[a + 2] = n.seed
        if (n.op === "cellsBorder") w.f[a + 3] = n.border
        else if (n.op === "cellsFill") w.u[a + 3] = table(n.table)
        return 1
      }
      case "cellsDots": {
        const a = op("cellsDots", 6)
        w.f.set([n.inv, n.jitter, n.r, n.vary, n.soft], a)
        w.u[a + 5] = n.seed
        return 1
      }
      case "stripes": {
        const a = op("stripes", 5)
        w.f.set([n.ax, n.ay, n.az, n.duty, n.soft], a)
        return 1
      }
      case "rings": {
        const a = op("rings", 9)
        w.u[a] = n.k
        w.f.set([n.c1, n.c2, n.inv, n.wi, n.wobble], a + 1)
        w.u[a + 6] = n.seed
        w.f[a + 7] = n.wz
        w.u[a + 8] = n.wood ? 1 : 0
        return 1
      }
      case "checker": {
        const a = op("checker", 1)
        w.f[a] = n.inv
        return 1
      }
      case "dots": {
        const a = op("dots", 2)
        w.f.set([n.inv, n.r], a)
        return 1
      }
      case "bricks": {
        const a = op("bricks", 5)
        w.f.set([n.L, n.W, n.H, n.off, n.mw], a)
        return 1
      }
      case "bricksRandom": {
        const a = op("bricksRandom", 5)
        w.f.set([n.L, n.W, n.H, n.off], a)
        w.u[a + 4] = n.seed
        return 1
      }
      case "weave": {
        const a = op("weave", 3)
        w.f[a] = n.inv
        w.u[a + 1] = n.mode
        w.u[a + 2] = n.table ? table(n.table) : 0
        return 1
      }
      case "joint":
        // Lee las piezas de su propia ranura
        op("joint", 0)
        return 1
      case "gradient": {
        const a = op("gradient", 3)
        w.u[a] = n.k
        w.f.set([n.from, n.inv], a + 1)
        return 1
      }
      case "spot": {
        const a = op("spot", 4 + n.P.length)
        w.u[a] = n.P.length / 3
        w.u[a + 1] = n.k < 0 ? 3 : n.k
        w.f.set([n.r0, n.r1, ...n.P], a + 2)
        return 1
      }
      case "edges": {
        const grid = baked(n)
        if (grid) {
          const a = op("edgesAt", 3)
          w.u.set([grid.at, grid.parts, n.ch], a)
          return 1
        }
        const a = op("edges", 7)
        w.u[a] = edges(n.field)
        w.f[a + 1] = n.w
        w.u[a + 2] = n.ch
        w.f.set([n.k, ...n.t], a + 3)
        return 1
      }
      case "facing": {
        const a = op("facing", 5)
        w.f.set([n.dx, n.dy, n.dz, n.lo, n.hi], a)
        return 1
      }
      case "faces": {
        const a = op("faces", 1)
        w.u[a] = bits(n.mask)
        return 1
      }
      case "mark": {
        const a = op("mark", 1)
        w.u[a] = ever(n.at, () => w.ints(n.at))
        return 1
      }
      case "image": {
        const a = op("image", 3)
        w.u.set([photo(n.p), n.ch, n.table ? table(n.table) : 0], a)
        return 1
      }
      case "and":
      case "or": {
        // De dos en dos: el producto (o la unión) no cambia y la pila no crece con el número de elementos
        let need = 1
        // Un producto que ya vale 0 no necesita el resto: tras cada elemento, un salto hasta el final
        const gates: number[] = []
        n.items.forEach((item, i) => {
          const m = mask(item, slot)
          need = Math.max(need, i ? m + 1 : m)
          if (i) {
            const a = op(n.op, 1)
            w.u[a] = 2
          }
          if (n.op === "and" && i < n.items.length - 1) gates.push(op("gate", 1))
        })
        for (const a of gates) w.u[a] = w.n - (a + 1)
        if (!n.items.length) {
          const a = op("const", 1)
          w.f[a] = n.op === "and" ? 1 : 0
        }
        return need
      }
      case "reckon": {
        // Una cuenta dentro de otra guarda lo suyo detrás de lo de la de fuera
        let sp = 0, need = 1
        for (const s of n.steps) {
          if ("deed" in s) { w.u[op("deed", 1)] = s.deed; sp -= spends(s.deed) - 1; continue }
          if ("keep" in s) { w.u[op("keep", 1)] = slot + s.keep; continue }
          if ("stash" in s) { w.u[op("stash", 1)] = slot + s.stash; sp--; continue }
          if ("put" in s) { const a = op("const", 1); w.f[a] = s.put } else if ("at" in s) w.u[op("place", 1)] = s.at
          else if ("take" in s) w.u[op("take", 1)] = slot + s.take
          else need = Math.max(need, sp + mask(n.fields[s.field], slot + n.slots))
          need = Math.max(need, ++sp)
        }
        op("unit", 0)
        return need
      }
      case "not": {
        const m = mask(n.a, slot)
        op("not", 0)
        return m
      }
      case "breakup": {
        const m = mask(n.a, slot)
        const a = op("breakup", 3)
        w.f.set([n.inv, n.amount], a)
        w.u[a + 2] = table(n.table)
        return m
      }
      case "smooth": {
        const m = mask(n.a, slot)
        const a = op("smooth", 2)
        w.f.set([n.lo, n.hi], a)
        return m
      }
      case "power": {
        const m = mask(n.a, slot)
        const a = op("power", 1)
        w.f[a] = n.e
        return m
      }
      case "fade": {
        const m = mask(n.a, slot)
        const a = op("fade", 1)
        w.f[a] = n.mean
        return m
      }
    }
  }
  /** Las capas de una ranura. Devuelve dónde empiezan. */
  const layers = (s: SlotIR): number => {
    for (const l of s.layers) if (l.mask) prepare(l.mask)
    const ramps = s.layers.map((l) => (l.ramp ? w.reals(l.ramp) : 0)), embers = s.layers.map((l) => (l.embers ? w.reals(l.embers) : 0)), photos = s.layers.map((l) => (l.photo ? photo(l.photo) : 0))
    const at = w.reserve(s.layers.length * LAYER_STRIDE)
    s.layers.forEach((l, i) => {
      const o = at + i * LAYER_STRIDE
      let flags: number = l.blend
      if (l.color) flags |= 4
      if (l.metallic === l.metallic) flags |= 8
      if (l.roughness === l.roughness) flags |= 16
      if (l.opacity === l.opacity) flags |= 32
      if (l.emission) flags |= 64
      if (l.transmission === l.transmission) flags |= 1 << 14
      const from = w.n
      if (l.mask && mask(l.mask) > MASK_STACK) throw new KultureError("unsupported", "Una máscara tiene demasiados niveles de and, or y not anidados para la GPU.", { hint: `Máximo ${MASK_STACK} niveles.` })
      const to = w.n
      const c = l.color ?? [0, 0, 0], e = l.emission ?? [0, 0, 0]
      w.u[o] = flags
      w.f.set([l.amount, c[0], c[1], c[2], l.metallic || 0, l.roughness || 0, l.opacity || 0, e[0], e[1], e[2], l.height], o + 1)
      w.u[o + 12] = from
      w.u[o + 13] = to
      w.u[o + 22] = photos[i]
      w.f[o + 23] = l.transmission || 0
      w.f[o + 25] = l.fill
      if (l.ramp) {
        w.u[o] |= 1 << 13
        w.u[o + 20] = ramps[i]
        w.u[o + 21] = l.ramp.length / 3
      }
      if (l.embers) {
        w.u[o] |= 1 << 16
        w.u[o + 26] = embers[i]
        w.u[o + 27] = l.embers.length / 3
      }
      l.extra?.forEach((v, k) => {
        if (v !== v) return
        // Las seis primeras, seguidas; la lámina fina llegó después
        w.u[o] |= k < 6 ? 128 << k : 1 << 15
        w.f[o + (k < 6 ? 14 + k : 24)] = v
      })
    })
    return at
  }
  /** El corte en piezas de una ranura (registro descrito en texture.wgsl). Devuelve dónde está. */
  const pieces = (p: PiecesIR, dye: number): number => {
    const of = p.of ? once(p.of, () => w.ints(p.of!)) : 0
    const table = once(p.centre, () => {
      const at = w.reserve(p.axis.length * 4)
      p.axis.forEach((k, i) => {
        w.u[at + i * 4] = k
        w.f.set(p.centre.subarray(i * 3, i * 3 + 3), at + i * 4 + 1)
      })
      return at
    })
    const dyes = p.dyes ? once(p.dyes, () => w.reals(p.dyes!)) : 0, at = w.reserve(16)
    w.u[at] = p.tiles ? 1 : 0
    w.f.set([p.L, p.W, p.off], at + 1)
    w.u[at + 4] = p.run
    w.u[at + 5] = p.up ? 1 : 0
    w.f.set([p.gap, p.vary, p.tilt], at + 6)
    w.u.set([p.seed, of, table, p.grain ? 1 : 0, p.dyes ? p.dyes.length / 3 : 0, dyes, Math.max(0, dye)], at + 9)
    return at
  }
  return { layers, pieces, photo, once, ever }
}

/** Bytes de fotos que se suben a la tarjeta como mucho. Si no caben, las más grandes van a la mitad. */
const PHOTO_BYTES = 1.2e9
/** Reparte las fotos de una escena en un solo bloque. */
function slicePhotos(irs: SlotIR[][]): Map<PhotoData, PhotoSlice> {
  const out = new Map<PhotoData, PhotoSlice>()
  const add = (p: PhotoIR | null): void => {
    if (p && !out.has(p.data)) out.set(p.data, { data: p.data, first: 0, at: 0, words: p.data.words })
  }
  const walk = (n: FieldNode): void => {
    if (n.op === "image") add(n.p)
    else if (n.op === "and" || n.op === "or") n.items.forEach(walk)
    else if ("a" in n) walk(n.a)
  }
  for (const slots of irs) for (const s of slots) for (const l of s.layers) {
    add(l.photo)
    if (l.mask) walk(l.mask)
  }
  const all = [...out.values()]
  let total = all.reduce((n, s) => n + s.words.byteLength, 0)
  while (total > PHOTO_BYTES) {
    const big = all.reduce((a, b) => (b.words.length > a.words.length ? b : a))
    if (big.data.levels - big.first < 2) break
    total -= big.words.byteLength
    big.first++
    big.words = big.data.words.subarray(big.data.at[big.first] * big.data.stride)
    total += big.words.byteLength
  }
  let at = 0
  for (const s of all) {
    s.at = at
    at += s.words.length
  }
  return out
}

/** Vector unitario → octaedro en 2 × 16 bits (lo deshace octDecode en scene.wgsl). */
export function octEncode(x: number, y: number, z: number): number {
  const k = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1)
  let a = x * k, b = y * k
  if (z < 0) {
    const t = a
    a = (1 - Math.abs(b)) * (t < 0 ? -1 : 1)
    b = (1 - Math.abs(t)) * (b < 0 ? -1 : 1)
  }
  return ((Math.round(a * 32767) & 0xffff) | ((Math.round(b * 32767) & 0xffff) << 16)) >>> 0
}

/** Un tramo de una lista: desde qué elemento y hasta cuál, sin incluirlo. */
export type Stretch = readonly [from: number, to: number]

/**
 * La geometría como la lee la tarjeta. `nodes`: el BVH con las cajas de los dos hijos dentro de cada nodo (4 vectores por nodo) y,
 * detrás, las copias de las formas repetidas (desde el vector `copies`). `tris` y `norms`: triángulos y normales, en orden de hoja.
 * Los nodos van en el orden del árbol: los de cada pieza, seguidos y siempre en el mismo sitio, así que cuando una se mueve basta
 * con reescribir los suyos y los de la copa (`update`).
 *
 * Si algo se mueve con el obturador abierto, detrás de cada lista va su `tail`: las posturas de lo que se mueve entero, las cuatro cajas
 * al cerrar de cada nodo con algo dentro que cambia de sitio, y los triángulos y normales de lo que se deforma en cada momento.
 */
export class Ground {
  readonly nodes: Float32Array
  readonly tris: Float32Array
  readonly norms: Uint32Array
  root = 0
  copies = 0
  /** Niveles que puede llegar a bajar un rayo. */
  depth = 0
  tail: { nodes: Float32Array; tris: Float32Array; norms: Uint32Array } = { nodes: new Float32Array(0), tris: new Float32Array(0), norms: new Uint32Array(0) }
  private readonly nu: Uint32Array
  private readonly tu: Uint32Array
  /** El puesto que ocupa cada nodo con hijos. */
  private readonly number: Int32Array
  private inner = 0
  /** Los niveles de cada forma repetida, y los de la pieza que más baja: sus árboles no cambian nunca. */
  private depths = new Map<number, number>()
  private below = 0

  constructor(scene: PackedScene) {
    const { nodesI: ni, triSrc } = scene.bvh, all = ni.length / 8, nc = scene.bvh.copies ? scene.bvh.copies.at.length / 3 : 0
    this.number = new Int32Array(all)
    const room = scene.bvh.room ?? 0
    for (let i = 0; i < room; i++) if (this.splits(ni, i)) this.number[i] = this.inner++
    // La copa puede crecer cuando aparezca algo: sus puestos se guardan todos
    this.inner = Math.max(this.inner, room >> 1)
    for (let i = room; i < all; i++) if (this.splits(ni, i)) this.number[i] = this.inner++
    this.nodes = new Float32Array(Math.max(1, this.inner * 4 + nc * COPY_SIZE) * 4)
    this.nu = new Uint32Array(this.nodes.buffer)
    this.tris = new Float32Array(Math.max(1, triSrc.length) * 12)
    this.tu = new Uint32Array(this.tris.buffer)
    this.norms = new Uint32Array(Math.max(1, triSrc.length) * 3)
    this.branch(scene, 0, all)
    this.leaves(scene, 0, triSrc.length)
    this.crown(scene, false)
    this.drag(scene, [[0, all]])
  }

  /** Al día con el fotograma siguiente de la misma escena. Devuelve qué vectores de `nodes` y qué triángulos han cambiado. */
  update(scene: PackedScene, moved: readonly Placed[]): { nodes: Stretch[]; tris: Stretch[] } {
    const top = scene.bvh.crown ?? scene.bvh.nodesI.length / 8, { nodesI: ni } = scene.bvh, nodes: Stretch[] = [], tris: Stretch[] = []
    // La copa tiene siempre los mismos nodos, pero no en el mismo orden
    let next = 0
    for (let i = 0; i < top; i++) if (this.splits(ni, i)) this.number[i] = next++
    this.branch(scene, 0, top)
    if (next) nodes.push([0, next * 4])
    for (const p of moved) {
      const [from, to] = p.nodes!, own = this.branch(scene, from, to)
      if (own) nodes.push([own[0] * 4, own[1] * 4])
      if (p.ends && !p.signed) continue
      this.leaves(scene, p.start, p.start + p.count)
      tris.push([p.start, p.start + p.count])
    }
    this.crown(scene, true)
    this.drag(scene, [[0, top], ...moved.map((p) => p.nodes!)])
    if (scene.bvh.copies) nodes.push([this.copies, this.nodes.length / 4])
    return { nodes, tris }
  }

  private splits = (ni: Int32Array, i: number): boolean => ni[i * 8 + 7] === 0 && ni[i * 8 + 6] > 0
  /** Cómo se llega a un nodo desde su padre: su puesto o, si es una hoja, lo que tiene. */
  private ref(ni: Int32Array, i: number): number {
    const a = ni[i * 8 + 6], n = ni[i * 8 + 7]
    // Una hoja con cero triángulos es una copia. Vacío del todo: el triángulo 0, que no toca nadie
    if (n) return (LEAF | (a << 3) | Math.max(0, n)) >>> 0
    return a <= 0 ? (LEAF | 1) >>> 0 : this.number[i]
  }
  /** Escribe los nodos con hijos que haya entre dos. Devuelve qué puestos ocupan. */
  private branch({ bvh: { nodesF: nf, nodesI: ni } }: PackedScene, from: number, to: number): Stretch | null {
    const { nodes, nu, number } = this
    let first = -1, last = -1
    for (let i = from; i < to; i++) {
      if (!this.splits(ni, i)) continue
      const o = number[i] * 16, L = ni[i * 8 + 6]
      if (first < 0) first = number[i]
      last = number[i]
      for (let c = 0; c < 2; c++) {
        const k = (L + c) * 8, p = o + c * 8
        nodes[p] = nf[k]
        nodes[p + 1] = nf[k + 1]
        nodes[p + 2] = nf[k + 2]
        nodes[p + 4] = nf[k + 3]
        nodes[p + 5] = nf[k + 4]
        nodes[p + 6] = nf[k + 5]
        nu[o + 3 + c * 4] = this.ref(ni, L + c)
      }
      nu[o + 11] = 0
    }
    return first < 0 ? null : [first, last + 1]
  }
  /** Lo que va detrás de cada lista. `spans`: entre qué nodos puede haber algo que se mueva. */
  private drag({ bvh }: PackedScene, spans: readonly Stretch[]): void {
    const { nodesF: nf, nodesI: ni, triSrc, motion: M } = bvh, base = this.nodes.length / 4
    if (!M) {
      if (this.tail.nodes.length) this.tail = { nodes: new Float32Array(0), tris: new Float32Array(0), norms: new Uint32Array(0) }
      return
    }
    /** ¿Es otra la caja de este nodo al cerrar? */
    const shifts = (i: number): boolean => {
      for (let k = 0; k < 6; k++) if (M.close[i * 6 + k] !== nf[i * 8 + k]) return true
      return false
    }
    const who: number[] = [], poses = M.poses.length / 4
    for (const [from, to] of spans) for (let i = from; i < to; i++) if (this.splits(ni, i) && (shifts(ni[i * 8 + 6]) || shifts(ni[i * 8 + 6] + 1))) who.push(i)
    const nodes = new Float32Array((poses + who.length * 4) * 4)
    nodes.set(M.poses)
    who.forEach((i, n) => {
      const at = poses + n * 4, L = ni[i * 8 + 6]
      this.nu[this.number[i] * 16 + 11] = base + at
      for (let c = 0; c < 4; c++) for (let k = 0; k < 3; k++) nodes[(at + c) * 4 + k] = M.close[(L + (c >> 1)) * 6 + (c & 1) * 3 + k]
    })
    if (M.card) {
      this.tail = { nodes, tris: M.tri, norms: M.card }
      return
    }
    const count = M.tri.length / 9, each = M.frames ? count / M.frames : 0, tris = new Float32Array(count * 12), norms = new Uint32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const leaf = i % each, n = (i - leaf + triSrc[M.from + leaf] - M.from) * 9
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < 3; k++) tris[i * 12 + c * 4 + k] = M.tri[i * 9 + c * 3 + k]
        norms[i * 3 + c] = octEncode(M.normals[n + c * 3], M.normals[n + c * 3 + 1], M.normals[n + c * 3 + 2])
      }
    }
    this.tail = { nodes, tris, norms }
  }
  private leaves({ bvh: { tri, triSrc, motion }, normals: N, triObj, triSlot, triFlags }: PackedScene, from: number, to: number): void {
    const card = motion?.card ? motion.from : Infinity
    const { tris, tu, norms } = this
    // De lo que se deforma, aquí solo se lee de quién es y su ranura: dónde está va en la cola
    for (let i = Math.max(from, card); i < to; i++) {
      const src = triSrc[i], o = i * 12
      tu[o + 3] = (triObj[src] | (triSlot[src] << 16) | ((triFlags[src] & 1) << 24)) >>> 0
      tu[o + 7] = src
    }
    for (let i = from, end = Math.min(to, card); i < end; i++) {
      const src = triSrc[i], a = i * 9, o = i * 12, n = src * 9
      tris[o] = tri[a]
      tris[o + 1] = tri[a + 1]
      tris[o + 2] = tri[a + 2]
      tu[o + 3] = (triObj[src] | (triSlot[src] << 16) | ((triFlags[src] & 1) << 24)) >>> 0
      tris[o + 4] = tri[a + 3]
      tris[o + 5] = tri[a + 4]
      tris[o + 6] = tri[a + 5]
      tu[o + 7] = src
      tris[o + 8] = tri[a + 6]
      tris[o + 9] = tri[a + 7]
      tris[o + 10] = tri[a + 8]
      for (let c = 0; c < 3; c++) norms[i * 3 + c] = octEncode(N[n + c * 3], N[n + c * 3 + 1], N[n + c * 3 + 2])
    }
  }
  /** Por dónde se entra, las copias y hasta dónde baja todo. `quick`: por encima, sin recorrer las piezas otra vez. */
  private crown({ bvh }: PackedScene, quick: boolean): void {
    const { nodesI: ni, copies: C } = bvh, nc = C ? C.at.length / 3 : 0, { nodes, nu } = this
    this.root = this.ref(ni, 0)
    this.copies = this.inner * 4
    const top = bvh.crown ?? 0
    /** Niveles desde un nodo. En la copa, una pieza cuenta como la que más baja. */
    const deep = (start: number, short: boolean): number => {
      const stack = [start, 1, 0]
      let most = 1
      while (stack.length) {
        let left = stack.pop()!
        const d = stack.pop()!, i = stack.pop()!
        if (!this.splits(ni, i)) continue
        const L = ni[i * 8 + 6]
        if (i < top && L >= top) {
          if (short) {
            most = Math.max(most, d + this.below)
            continue
          }
          left = d
        }
        if (left) this.below = Math.max(this.below, d - left)
        if (d > most) most = d
        stack.push(L, d + 1, left, L + 1, d + 1, left)
      }
      return most
    }
    const forms = new Map<number, number>()
    for (let c = 0; c < nc; c++) {
      const root = C!.at[c * 3], m = C!.m, e = c * COPY_STRIDE, o = (this.copies + c * COPY_SIZE) * 4
      if (!forms.has(root)) forms.set(root, this.depths.get(root) ?? deep(root, false))
      // Filas de la inversa, con el sitio en el cuarto número, y filas de la matriz, con la raíz, el objeto y si está reflejada
      for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) {
        nodes[o + r * 4 + k] = m[e + r * 4 + k]
        nodes[o + 12 + r * 4 + k] = m[e + 12 + r * 4 + k]
      }
      for (let r = 0; r < 3; r++) nodes[o + r * 4 + 3] = m[e + 12 + r * 4 + 3]
      nu[o + 15] = this.ref(ni, root)
      nu[o + 19] = C!.at[c * 3 + 1]
      nu[o + 23] = C!.at[c * 3 + 2] | (bvh.motion ? (bvh.motion.poseOf[c] + 1) << 1 : 0)
    }
    this.depths = forms
    const more = Math.max(0, ...forms.values()), over = deep(0, quick) + more
    this.depth = quick && over > BVH_STACK ? deep(0, false) + more : over
  }
}

/** Con las unidades de trazado de la tarjeta no hay árbol ni triángulos sueltos que subir. */
const NO_TREE = { nodes: new Float32Array(0), tris: new Float32Array(0), norms: new Uint32Array(0), root: 0, copies: 0, depth: 0 }
/** Lo que se queda escrito de un fotograma de vídeo al siguiente: hasta `mark`, lo que no cambia (posiciones en reposo, tablas, campos de cantos). */
export type Keep = { w: Words; fixed: Map<object, number>; mark: number; /** Lo que podría quedarse, visto en el fotograma de antes y en este. */ last: Set<object> | null; now: Set<object>; grown: boolean }
/**
 * Traduce la escena. Lanza si algo no cabe en los límites del sombreador. `ground`: su geometría, si ya está traducida. `reel`: es un fotograma de los
 * que se limpian con los de alrededor.
 */
export function encodeScene(scene: PackedScene, ground: Ground | RayGround = new Ground(scene), split = 1, reel = false): EncodedScene {
  const keep = scene.stage ? ((scene.stage.keep ??= { w: new Words(), fixed: new Map(), mark: 0, last: null, now: new Set(), grown: false }) as Keep) : null, was = keep?.mark ?? 0
  const rays = "spots" in ground ? ground : null, { nodes, tris, norms, root, copies, depth } = rays ? NO_TREE : (ground as Ground), M = rays ? undefined : scene.bvh.motion
  if (depth > BVH_STACK) throw new KultureError("unsupported", `La geometría da un árbol demasiado profundo para la GPU (${depth} niveles).`)
  const w = keep?.w ?? new Words()
  if (keep) {
    w.u.fill(0, keep.mark, w.n)
    w.n = keep.mark
    keep.now = new Set()
    keep.grown = false
  }
  let cutout = false
  const perm = w.ints(PERM), ggx = w.reals(ggxTable())
  w.reals(sheenTable()) // justo detrás: SHEEN_AT en bsdf.wgsl
  w.reals(dielectricTable()) // y detrás: DIEL_AT
  w.reals(glassTable()) // y GLASS_AT
  // Lo que más ocupa, de una vez: crecer doblándose es copiarlo todo y acabar con el doble de sitio
  if (keep && !rays) w.room(scene.objects.reduce((n, o) => n + (o.restP && !keep.fixed.has(o.restP) ? o.triCount * 18 : 0) + (o.prep.edges && !keep.fixed.has(o.prep.edges) ? (o.prep.edges.seg.length + o.prep.edges.list.length + 2 * o.prep.edges.keys.length) : 0), 0))
  // Objetos y ranuras
  const objs = w.reserve(Math.max(1, scene.objects.length) * OBJ_STRIDE)
  // Las copias del mismo tamaño comparten receta y registros
  const lowered = new Map<TexPrep, SlotIR[]>()
  const irs = scene.objects.map((o) => {
    let ir = lowered.get(o.prep)
    if (!ir) lowered.set(o.prep, (ir = lowerTexture(o.prep)))
    return ir
  })
  const slices = slicePhotos([...lowered.values()]), tex = textureWriter(w, slices, keep, (n) => {
    const grid = rays?.edgesAt(now, n, scene.objects[now].prep.toTex) ?? null
    if (grid) worn.add(scene.objects[now].prep)
    return grid
  })
  /** De qué objeto se están escribiendo las texturas, y las recetas que llevan los cantos ya sumados. */
  let now = 0
  const worn = new Set<TexPrep>()
  /** El registro de una ranura en `so`: material base, valor medio y dónde están sus capas. */
  const writeSlot = (s: SlotIR, so: number, mean: Float64Array): void => {
    const at2 = so + SURF_SIZE * 2
    w.f.set(s.base, so)
    w.f.set(mean, so + SURF_SIZE)
    const layers = s.layers.length ? tex.layers(s) : 0
    w.u[at2] = s.layers.length
    w.u[at2 + 1] = layers
    w.u[at2 + 2] = reliefOf(s)
    const cut = s.pieces ? tex.pieces(s.pieces, dyeAt(s)) : 0
    w.u[at2 + 7] = cut
    // Lo que esta superficie deja pasar a la luz directa: los huecos de la opacidad y el tinte del vidrio
    const op = mean[SURF.OPACITY], tr = op * mean[SURF.TRANSMISSION] * (1 - mean[SURF.METALLIC])
    w.f[at2 + 3] = 1 - op
    for (let c = 0; c < 3; c++) w.f[at2 + 4 + c] = tr * Math.sqrt(mean[c])
    // Si la decide solo el recorte de una foto, los rayos de sombra lo miran punto a punto
    if (s.cut && op < 1) {
      cutout = true
      const photo = tex.photo(s.cut.photo)
      w.u[at2 + 8] = photo
      w.f[at2 + 9] = s.cut.amount
    }
  }
  const moving = new Set<number>(rays?.riding)
  M?.poseOf.forEach((p, c) => p >= 0 && moving.add(scene.bvh.copies!.at[c * 3 + 1]))
  scene.objects.forEach((o, i) => {
    const at = objs + i * OBJ_STRIDE
    // Si se mueve entero, sus matrices parten de su forma en vez del mundo (toForm en motion.wgsl)
    const t = o.prep.toTex, own = moving.has(i), m = own ? t : o.worldToTex, q = own ? m4.normalMatrix(t) : o.normalToTex, g = own ? [t[0], t[4], t[8], 0, t[1], t[5], t[9], 0, t[2], t[6], t[10]] : o.gradToWorld
    // Las matrices llegan por columnas; aquí van por filas
    const f = w.f
    for (let r = 0, k = at; r < 3; r++) for (let c = 0; c < 4; c++) f[k++] = m[c * 4 + r]
    for (let r = 0, k = at + 12; r < 3; r++) for (let c = 0; c < 3; c++, k++) (f[k] = q[c * 4 + r]), (f[k + 9] = g[c * 4 + r])
    f[at + 30] = o.prep.D
    w.u[at + 31] = (o.open ? 1 : 0) | (o.liquid ? 2 : 0) | (o.merged ? 4 : 0) | (o.faint ? 8 : 0) | (o.chosen ? 16 : 0) | ((o.hidden ?? 0) << 5) | (o.role === "catcher" ? 2048 : o.role === "holdout" ? 4096 : 0)
    w.u[at + 33] = rays ? 0 : o.triStart
    f[at + 35] = 1 / o.prep.unit.k
    for (let k = 0; k < 3; k++) f[at + 36 + k] = o.prep.unit.t[k]
    w.u[at + 39] = o.flip ? 1 : 0
    w.f[at + 40] = o.thin
    const ir = irs[i]
    now = i
    const slots = tex.once(o.prep, () => {
      const slots = w.reserve(ir.length * SLOT_STRIDE)
      ir.forEach((s, k) => writeSlot(s, slots + k * SLOT_STRIDE, o.slotMean.subarray(k * SURF_SIZE, (k + 1) * SURF_SIZE)))
      return slots
    })
    w.u[at + 32] = slots
    if (rays) {
      const { rest, vert, first } = rays.spots[i]
      w.u.set([rest, vert, 0, first, worn.has(o.prep) ? 1 : 0], at + 34)
      // Sus vértices en reposo ya están en la tarjeta: aquí, cómo se va de la malla al dibujo (restAt en mesh.wgsl)
      if (rest) {
        const n = m4.normalMatrix(t), rows = tex.once(o.prep.toTex, () => w.reals([t[0], t[4], t[8], t[12], t[1], t[5], t[9], t[13], t[2], t[6], t[10], t[14], n[0], n[4], n[8], n[1], n[5], n[9], n[2], n[6], n[10]]))
        w.u[at + 36] = rows
      }
    } else if (o.restP && o.restN) {
      const { restP, restN } = o
      const rest = tex.ever(restP, () => {
        const rest = w.reserve(o.triCount * 18)
        for (let t = 0, f = w.f, at = rest, s = 0; t < o.triCount; t++, at += 18, s += 9) for (let k = 0; k < 9; k++) (f[at + k] = restP[s + k]), (f[at + 9 + k] = restN[s + k])
        return rest
      })
      w.u[at + 34] = rest
    }
  })
  // Luces: en el sol, el hueco del coseno lleva 1 − cos, que en float32 no pierde los discos pequeños
  const nLights = lightCount(scene.lights)
  const lights = w.reserve(Math.max(1, nLights) * LIGHT_STRIDE)
  w.f.set(scene.lights, lights)
  for (let i = 0; i < nLights; i++) w.f[lights + i * LIGHT_STRIDE + 22] = 1 - scene.lights[i * LIGHT_STRIDE + 22]
  if (scene.masks) {
    const at = w.reserve(scene.masks.length / 3), M = scene.masks
    for (let i = 0; i < M.length / 3; i++) w.u[at + i] = packRGB(M[i * 3], M[i * 3 + 1], M[i * 3 + 2])
    for (let i = 0; i < nLights; i++) { const o = i * LIGHT_STRIDE + 24; w.u.set([scene.lights[o], at + scene.lights[o + 1], scene.lights[o + 2], scene.lights[o + 3]], lights + o) }
  } else for (let i = 0; i < nLights; i++) w.u.fill(0, lights + i * LIGHT_STRIDE + 24, lights + i * LIGHT_STRIDE + 28)
  // Las que se mueven: por luz, dónde empiezan sus momentos (0 = quieta). Y la cámara, igual
  let lit = 0, seat = 0
  if (scene.motion?.lit.length) {
    const { keys, lit: which, lights: L } = scene.motion
    lit = w.reserve(nLights)
    which.forEach((i, n) => {
      const at = w.reserve(keys * LIGHT_STRIDE)
      w.f.set(L.subarray(n * keys * LIGHT_STRIDE, (n + 1) * keys * LIGHT_STRIDE), at)
      for (let k = 0; k < keys; k++) w.f[at + k * LIGHT_STRIDE + 22] = 1 - L[(n * keys + k) * LIGHT_STRIDE + 22]
      w.u[lit + i] = at
    })
  }
  if (scene.motion?.camera) seat = w.reals(scene.motion.camera)
  // Entorno
  const env = makeEnv(scene.env, scene.envMap)
  const marginal = w.reals(env.marginal), conditional = w.reals(env.conditional)
  const boxes = w.n
  for (const b of BOXES) {
    const [cx, cy, cz] = b.c, [ux, uy, uz] = b.u
    w.reals([cx, cy, cz, ux, uy, uz, cy * uz - cz * uy, cz * ux - cx * uz, cx * uy - cy * ux, b.hu, b.hv, b.L])
  }
  const image = scene.envMap ? tex.ever(scene.envMap.data, () => w.ints(scene.envMap!.data)) : 0
  // Las nubes altas: la carta de lo que tapan, con cuatro cuadros por palabra, y los dos cielos que mezcla. La carta es la misma a todas las horas; ellos, no
  const v = scene.envMap?.veil
  const veil = v ? tex.ever(v, () => {
    const at = tex.ever(v.cover, () => {
      const at = w.reserve(v.cover.length >> 2)
      new Uint8Array(w.u.buffer, at * 4, v.cover.length).set(v.cover)
      return at
    })
    return w.ints([v.width, v.height, at, w.ints(v.clear), w.ints(v.cloud)])
  }) : 0
  const airAt = scene.aerial ? w.reals(scene.aerial) : 0
  const driftAt = scene.drift ? w.reals(scene.drift) : 0
  const night = scene.envMap?.night ? w.reals(scene.envMap.night) : 0
  const envAt = w.reserve(27)
  w.u[envAt + 26] = night
  w.f.set(env.aux.subarray(0, 3), envAt)
  w.u[envAt + 3] = env.aux[3]
  w.f.set(env.aux.subarray(4, 13), envAt + 4)
  w.u.set([marginal, conditional, env.width, env.height, BOXES.length, boxes], envAt + 13)
  if (scene.envMap) w.u.set([image, scene.envMap.width, scene.envMap.height, scene.envMap.kind, veil], envAt + 19)
  w.u[envAt + 24] = airAt
  w.u[envAt + 25] = driftAt

  // Lo que flota en el aire: la niebla, los volúmenes y sus rejillas, con cuatro celdas por palabra
  let haze = 0
  if (scene.haze) {
    const { fog, media, grids, heats } = scene.haze, starts = grids.map((g) => {
      const at = w.reserve((g.length + 3) >> 2)
      new Uint8Array(w.u.buffer, at * 4, g.length).set(g)
      return at
    })
    // Lo que brilla por su calor: su tabla de colores y, detrás, su rejilla
    const burns = grids.map((_, j) => { const h = heats?.[j]; if (!h) return 0; const at = w.reserve(h.ramp.length + ((h.grid.length + 3) >> 2)); w.f.set(h.ramp, at); new Uint8Array(w.u.buffer, (at + h.ramp.length) * 4, h.grid.length).set(h.grid); return at })
    haze = w.reserve(FOG_SIZE + media.length)
    if (fog) w.f.set(fog, haze)
    w.f.set(media, haze + FOG_SIZE)
    grids.forEach((_, j) => {
      const at = haze + FOG_SIZE + j * MEDIUM
      for (let c = 0; c < 3; c++) w.u[at + MED.N + c] = media[j * MEDIUM + MED.N + c]
      w.u[at + 30] = starts[j]
      w.u[at + 31] = burns[j]
    })
  }

  // Lo que brilla sin ser una luz (registros descritos en emitters.wgsl)
  let glow = 0
  if (scene.glow) {
    const { total, upTo, at, tables } = scene.glow, seats = rays ? rays.seatsOf(scene.glow) : scene.glow.seats, pieces = w.reserve(upTo.length * 8)
    for (let i = 0; i < upTo.length; i++) {
      const { copy, start, place } = seats[i], object = at[i * GLOW_AT], table = tables[at[i * GLOW_AT + 1]], n = place.length
      // La lista de puestos es de una sola tabla: vale para saber si ya está subida
      const from = tex.ever(place, () => {
        const a = w.reserve(n * 2)
        for (let k = 0; k < n; k++) (w.f[a + k * 2] = table.upTo[k]), (w.u[a + k * 2 + 1] = place[k])
        return a
      })
      w.f[pieces + i * 8] = upTo[i]
      w.u.set([copy < 0 ? 0xffffffff : copy, start, object, from, n], pieces + i * 8 + 1)
    }
    glow = w.reserve(3)
    w.f[glow] = total
    w.u.set([upTo.length, pieces], glow + 1)
  }

  // Por partes: de cada objeto, qué material lleva en cada ranura
  let mats = 0
  if (scene.parts) {
    mats = w.reserve(scene.objects.length)
    const seen = new Map<readonly number[], number>()
    scene.objects.forEach((_, i) => {
      const list = scene.parts!.materials[i]
      let at = seen.get(list)
      if (at === undefined) seen.set(list, (at = w.ints(list)))
      w.u[mats + i] = at
    })
  }

  // Por luces: de qué grupo es cada una, el entorno y cada objeto
  if (scene.groups) mats = w.ints([...scene.groups.lights, scene.groups.sky, ...scene.groups.things])

  const texels = scene.camera.texels ? w.reals(scene.camera.texels) : 0

  const uniforms = new ArrayBuffer(272)
  const f = new Float32Array(uniforms), u = new Uint32Array(uniforms)
  const c = scene.camera
  f.set([...c.eye, c.tanX, ...c.right, c.tanY, ...c.up, Number.isFinite(scene.clamp) ? scene.clamp : 1e30, ...c.forward, scene.env.strength > 0 ? env.power * 0.35 + 1e-6 : 0])
  if (scene.floor) f.set([...(scene.floor.sky ?? scene.floor.color), scene.floor.z], 16)
  u.set([scene.width, scene.height, nLights, (scene.floor ? (scene.floor.sky ? 9 : 1) : 0) | (strange(c) || scene.motion?.camera ? 2 : 0) | (c.round ? 1024 : 0) | (c.fish ? 4096 : 0) | (c.texels ? 2048 : 0) | (c.ortho ? 4 : 0) | (scene.caustics ? 16 : 0) | (reel ? 32 : 0) | (scene.floor || scene.catches ? 64 : 0) | (scene.sheer ? 128 : 0) | (scene.floor?.elsewhere ? 256 : 0) | (scene.parts?.light === false ? 0 : 512), root, objs, lights, envAt, ggx, perm, Math.imul(scene.seed, 0x9e3779b1) >>> 0], 20)
  f[31] = c.ortho || c.texels ? 0 : pixelAngle(c, scene.width)
  f.set([c.lensR, c.focusD, c.blades], 32)
  u[35] = 24
  u[36] = copies
  f.set(offOf(c), 48)
  f.set(gazeOf(c), 60)
  if (c.bend) f.set(c.bend, 52)
  if (scene.parts) (f[54] = scene.parts.around), (u[55] = mats)
  if (scene.groups) (f[54] = -scene.groups.count), (u[55] = mats)
  u.set(scene.spot ?? [scene.width, 0], 56)
  u[50] = split
  u[51] = glow
  f[37] = c.texels ? finest(c.texels) : c.ortho ? (2 * c.tanX) / scene.width : 0
  u[58] = texels
  u.set([haze, scene.haze?.grids.length ?? 0], 38)
  if (scene.motion) u.set([scene.motion.keys, rays ? rays.poses : nodes.length / 4, seat, lit, M?.from ?? 0x7fffffff, M?.frames ? M.tri.length / M.frames / (M.card ? 12 : 9) : 0, M?.frames ?? 0, tris.length / 12], 40)
  if (keep) {
    if (keep.grown) keep.mark = w.n
    keep.last = keep.now
  }
  const lamps = (): Lamps => ({
    words: w.u.slice(lights, lights + nLights * LIGHT_STRIDE),
    moving: lit ? Array.from({ length: nLights }, (_, i) => w.u[lit + i]).flatMap((at, light) => (at ? [{ light, keys: w.f.slice(at, at + scene.motion!.keys * LIGHT_STRIDE) }] : [])) : [],
  })
  return { nodes, tris, norms, data: w, uniforms, depth, cutout, photos: [...slices.values()], from: was, lamps }
}
