// Tu modelo contra una foto, en números. La foto está enganchada a una cámara, así que las dos imágenes se miran desde el
// mismo sitio. De ahí salen: cuánto se parecen las siluetas, qué sobra y qué falta (dónde y cuántos centímetros), y qué
// pieza habría que mover o estirar para que su borde caiga sobre el de la foto. Cada arreglo que se propone se ha probado
// antes en una copia de la escena: si no mejora el parecido, no se dice.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, descendants, worldMatrix } from "../core/doc.ts"
import { type Eye, fromImage, onImage } from "../core/eye.ts"
import { outside } from "../core/outside.ts"
import type { Item, Sight, Stage } from "../look/render.ts"
import { type Edges, FAR, type Field, away, binFor, contourOf, distanceTo, fieldOf, innerEdges } from "./edges.ts"
import { type Loop, outlinesOf } from "./outline.ts"
import type { Picture } from "./picture.ts"
import { lazily } from "../core/lazy.ts"

const raster = lazily(import.meta.url)<typeof import("../look/raster.ts")>("../look/raster.ts")
const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const cut = lazily(import.meta.url)<typeof import("./cut.ts")>("./cut.ts")

/** Una foto con su sujeto separado, lista para comparar. */
export type Sample = {
  picture: Picture
  mask: Uint8Array
  /** Cuánto fiarse del recorte, de 0 a 1. */
  sure: number
  whole: boolean
  /** La caja del sujeto en píxeles de la foto de trabajo: x0, y0, x1, y1 (sin incluir el último). */
  box: [number, number, number, number]
  /** Sus contornos, más finos que un píxel, y la caja exacta de ellos: con ésta se mide. */
  loops: Loop[]
  fine: [number, number, number, number]
  area: number
  outline: Edges
  outer: Field
  inside: Edges
  inner: Field
}
/** Prepara una foto ya recortada. */
export function sampleOf(picture: Picture, mask: Uint8Array, sure: number, whole: boolean, cover: ArrayLike<number> = mask): Sample {
  const { w, h } = picture, box = extent(mask, w, h), outline = contourOf(mask, w, h)
  // Los cantos de dentro, un poco apartados del contorno: el contorno ya cuenta por su lado
  const edge = new Uint8Array(w * h)
  for (let i = 0; i < outline.x.length; i++) edge[Math.floor(outline.y[i]) * w + Math.floor(outline.x[i])] = 1
  const near = distanceTo(edge, w, h), where = Uint8Array.from(mask, (v, i) => (v && near[i] > 2 ? 1 : 0)), inside = innerEdges(picture, where)
  // Una mota suelta no agranda el sujeto
  const all = whole ? [] : outlinesOf(cover, w, h), loops = all.filter((l) => Math.abs(l.area) > Math.max(2, Math.abs(all[0].area) * 4e-4)), fine: Sample["fine"] = loops.length ? [Infinity, Infinity, -Infinity, -Infinity] : box
  for (const l of loops) for (const [x, y] of l.points) (fine[0] = Math.min(fine[0], x)), (fine[1] = Math.min(fine[1], y)), (fine[2] = Math.max(fine[2], x)), (fine[3] = Math.max(fine[3], y))
  return { picture, mask, sure, whole, box, loops, fine, area: mask.reduce((a: number, v) => a + v, 0), outline, outer: fieldOf(outline, w, h, true), inside, inner: fieldOf(inside, w, h, false) }
}
/** La caja de lo que está a 1. */
export function extent(mask: ArrayLike<number>, w: number, h: number): [number, number, number, number] {
  let x0 = w, y0 = h, x1 = 0, y1 = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x + 1)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y + 1))
  return x1 > x0 ? [x0, y0, x1, y1] : [0, 0, 0, 0]
}

/** Clase de cada punto del borde de una pieza: contorno del modelo, borde contra otra pieza, o arista viva. */
const OUTER = 0, RIM = 1, CREASE = 2
type Rim = { x: number[]; y: number[]; kind: number[]; /** Su sentido entre los del contorno y entre los de dentro. */ outer: number[]; inner: number[] }
const newRim = (): Rim => ({ x: [], y: [], kind: [], outer: [], inner: [] })

/** Los bordes que se ven de cada pieza, y son suyos: donde algo la tapa, el borde es de lo que tapa. */
export function rimsOf(sight: Sight, eye: Eye, s: Pick<Sample, "outer" | "inner">): Rim[] {
  const { seen: { who, tri, bary, W, H }, items, distance } = sight, out = items.map(newRim), R = 3
  const normal = (i: number): Vec3 => {
    const it = items[who[i] - 1], t = (tri[i] >= raster().BACK ? tri[i] - raster().BACK : tri[i]) * 3, a = bary[i * 2], b = bary[i * 2 + 1], c = 1 - a - b, { N, corner } = it.tri, p = corner[t] * 3, q = corner[t + 1] * 3, r = corner[t + 2] * 3, n = m4.dir(it.normal, [a * N[p] + b * N[q] + c * N[r], a * N[p + 1] + b * N[q + 1] + c * N[r + 1], a * N[p + 2] + b * N[q + 2] + c * N[r + 2]])
    return v3.norm(n)
  }
  const put = (r: Rim, i: number, angle: number, kind: number): void => {
    r.x.push((i % W) + 0.5)
    r.y.push(Math.floor(i / W) + 0.5)
    r.kind.push(kind)
    r.outer.push(binFor(s.outer, angle))
    r.inner.push(binFor(s.inner, angle))
  }
  const around = (i: number, is: (j: number) => boolean): number | null => {
    const x = i % W, y = Math.floor(i / W)
    let gx = 0, gy = 0
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > R * R + 1 || is(Math.min(H - 1, Math.max(0, y + dy)) * W + Math.min(W - 1, Math.max(0, x + dx)))) continue
      gx += dx
      gy += dy
    }
    return gx || gy ? Math.atan2(gy, gx) : null
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, k = who[i]
    if (!k) continue
    let outer = false, rim = false
    const z = distance(i)
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
      if (j < 0 || who[j] === k) continue
      if (!who[j]) outer = true
      else if (z <= distance(j) * 1.004 + 1e-9) rim = true
    }
    if (outer) {
      const a = around(i, (j) => who[j] > 0)
      if (a !== null) put(out[k - 1], i, a, OUTER)
    } else if (rim) {
      const a = around(i, (j) => who[j] === k)
      if (a !== null) put(out[k - 1], i, a, RIM)
    } else {
      const n = normal(i)
      for (const j of [x < W - 1 ? i + 1 : -1, y < H - 1 ? i + W : -1]) {
        if (j < 0 || who[j] !== k) continue
        const m = normal(j)
        if (v3.dot(n, m) > 0.82) continue
        // La arista va por donde se cortan los dos planos; su normal en la imagen, de través
        const l = v3.cross(n, m), lx = v3.dot(l, eye.right), ly = -v3.dot(l, eye.up)
        if (Math.hypot(lx, ly) > 1e-6) put(out[k - 1], i, Math.atan2(lx, -ly), CREASE)
        break
      }
    }
  }
  return out
}

/** Un cambio en la imagen: mover (píxeles) y estirar alrededor de un punto. */
type Shift = { dx: number; dy: number; sx: number; sy: number }
const STILL: Shift = { dx: 0, dy: 0, sx: 1, sy: 1 }
const WEIGHT = [1, 0.8, 0.35]
/** Cuánto «duele» un píxel que cae a esa distancia de su canto: 0 encima, 0.5 a 2.5 píxeles, 1 lejos. */
const pain = (d: number, soft = 2.5): number => (d * d) / (d * d + soft * soft)

/** Los puntos de una pieza (o de varias), en listas sueltas para recorrerlas deprisa. */
type Points = { n: number; x: Float32Array; y: Float32Array; outer: Uint8Array; inner: Uint8Array; kind: Uint8Array; weight: number; /** Lo que pesan todos, también los que no se han cogido. */ all: number; cx: number; cy: number; size: [number, number] }
function pointsOf(rims: Rim[], most: number): Points {
  const total = rims.reduce((a, r) => a + r.x.length, 0), step = Math.max(1, total / most), n = Math.min(total, Math.ceil(total / step))
  const p: Points = { n: 0, x: new Float32Array(n), y: new Float32Array(n), outer: new Uint8Array(n), inner: new Uint8Array(n), kind: new Uint8Array(n), weight: 0, all: 0, cx: 0, cy: 0, size: [0, 0] }
  let at = 0, next = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const r of rims) for (let i = 0; i < r.x.length; i++, at++) {
    x0 = Math.min(x0, r.x[i])
    x1 = Math.max(x1, r.x[i])
    y0 = Math.min(y0, r.y[i])
    y1 = Math.max(y1, r.y[i])
    p.all += WEIGHT[r.kind[i]]
    if (at < next || p.n >= n) continue
    next += step
    p.x[p.n] = r.x[i]
    p.y[p.n] = r.y[i]
    p.outer[p.n] = r.outer[i]
    p.inner[p.n] = r.inner[i]
    p.kind[p.n++] = r.kind[i]
    p.weight += WEIGHT[r.kind[i]]
  }
  if (total) (p.cx = (x0 + x1) / 2), (p.cy = (y0 + y1) / 2), (p.size = [x1 - x0, y1 - y0])
  return p
}
/** Lo que cuesta que un borde que hoy es contorno caiga dentro del sujeto, o al revés: al moverse, una pieza puede quedar delante de otra o asomar. */
const SWAP = 0.15
/** Lo mal que encaja un punto del borde en ese sitio de la foto. `soft`: a cuántos píxeles duele la mitad. */
function painAt(s: Sample, kind: number, outer: number, inner: number, x: number, y: number, soft = 2.5): number {
  const a = pain(away(s.outer, outer, x, y), soft), b = pain(away(s.inner, inner, x, y), soft)
  return kind === OUTER ? Math.min(a, SWAP + b) : Math.min(b, SWAP + a)
}
const moved = (p: Points, i: number, t: Shift): [number, number] => [p.cx + (p.x[i] - p.cx) * t.sx + t.dx, p.cy + (p.y[i] - p.cy) * t.sy + t.dy]
/** Lo mal que encajan esos puntos en la foto si se mueven así. */
function misfit(p: Points, s: Sample, t: Shift, soft = 2.5): number {
  let sum = 0
  for (let i = 0; i < p.n; i++) sum += WEIGHT[p.kind[i]] * painAt(s, p.kind[i], p.outer[i], p.inner[i], p.cx + (p.x[i] - p.cx) * t.sx + t.dx, p.cy + (p.y[i] - p.cy) * t.sy + t.dy, soft)
  return p.weight ? sum / p.weight : 1
}

/**
 * Busca cómo encajan mejor unos puntos en la foto: primero por una rejilla de sitios y tamaños, mirando borroso (así se ve de
 * lejos hacia dónde mejora), después afinando con la vista cada vez más nítida. Se queda con lo más sencillo que explique la
 * foto: quieto antes que movido, y movido antes que estirado.
 */
function settle(p: Points, few: Points, s: Sample, o: { reach: number; scale: "none" | "same" | "free"; guess?: Shift[] }): { shift: Shift; before: number; after: number; rival: number } {
  const R = Math.max(6, Math.min(FAR, o.reach)), before = misfit(p, s, STILL)
  /** Entre dos sitios igual de buenos, el que menos cambia. */
  const price = (t: Shift): number => 0.05 * (Math.hypot(t.dx, t.dy) / R) + 0.12 * (Math.abs(Math.log(t.sx)) + Math.abs(Math.log(t.sy)))
  const tries: [number, Shift][] = [], step = R > 16 ? 4 : 2
  for (const k of o.scale === "none" ? [1] : [1, 0.93, 1.075, 0.86, 1.16, 0.79, 1.26]) for (let dy = -R; dy <= R; dy += step) for (let dx = -R; dx <= R; dx += step) {
    if (dx * dx + dy * dy > R * R) continue
    const t = { dx, dy, sx: k, sy: k }
    tries.push([misfit(few, s, t, 7) + price(t), t])
  }
  tries.sort((a, b) => a[0] - b[0])
  const starts: Shift[] = [STILL, ...(o.guess ?? [])]
  for (const [, t] of tries) {
    if (starts.length >= 10 + (o.guess?.length ?? 0)) break
    if (starts.every((q) => Math.hypot(q.dx - t.dx, q.dy - t.dy) > 7 || Math.abs(q.sx - t.sx) > 0.05)) starts.push(t)
  }
  const refine = (start: Shift, scale: "none" | "same" | "free", steps: number[][]): Shift => {
    let t = start
    for (const [soft, d, k] of steps) {
      let v = misfit(p, s, t, soft) + price(t)
      for (let turn = 0; turn < 10; turn++) {
        const next: Shift[] = [{ ...t, dx: t.dx + d }, { ...t, dx: t.dx - d }, { ...t, dy: t.dy + d }, { ...t, dy: t.dy - d }]
        if (scale !== "none") {
          next.push({ ...t, sx: t.sx * (1 + k), sy: t.sy * (1 + k) }, { ...t, sx: t.sx / (1 + k), sy: t.sy / (1 + k) })
          if (scale === "free") {
            const hx = (p.size[0] / 2) * k * t.sx, hy = (p.size[1] / 2) * k * t.sy
            // Estirar dejando quieto un lado: lo corriente cuando algo es más corto de lo debido
            for (const q of [1, -1]) {
              next.push({ ...t, sx: t.sx * (1 + q * k) }, { ...t, sy: t.sy * (1 + q * k) })
              for (const side of [1, -1]) next.push({ ...t, sx: t.sx * (1 + q * k), dx: t.dx + side * q * hx }, { ...t, sy: t.sy * (1 + q * k), dy: t.dy + side * q * hy })
            }
          }
        }
        let better = false
        for (const q of next) {
          if (q.sx < 0.5 || q.sx > 2 || q.sy < 0.5 || q.sy > 2) continue
          const c = misfit(p, s, q, soft) + price(q)
          if (c < v - 1e-5) (v = c), (t = q), (better = true)
        }
        if (!better) break
      }
    }
    return t
  }
  const wide = [[7, 3, 0.04], [5, 1.5, 0.02]], fine = [[3.5, 1, 0.015], [2.5, 0.5, 0.01], [2.5, 0.25, 0.005], [2.5, 0.12, 0.003]]
  // De lo sencillo a lo complicado, y solo si se gana algo de verdad con ello
  const ends = starts.map((start) => {
    let t = start, v = misfit(p, s, t)
    for (const scale of o.scale === "free" ? (["none", "same", "free"] as const) : o.scale === "same" ? (["none", "same"] as const) : (["none"] as const)) {
      if (scale === "none" && start.sx !== 1) continue
      const q = refine(t, scale, scale === "free" ? fine : [...wide, ...fine]), c = misfit(p, s, q)
      if (scale === "none" ? c < v : c < v - 0.03) (t = q), (v = c)
    }
    return { t, v: v + price(t), fit: v }
  }).sort((a, b) => a.v - b.v)
  let best = ends[0]
  const plain = ends.find((e) => e.t.sx === 1 && e.t.sy === 1)
  if (plain && plain.fit < best.fit + 0.03) best = plain
  if (before < best.fit + 0.04) return { shift: STILL, before, after: before, rival: 1 }
  const other = ends.find((e) => Math.hypot(e.t.dx - best.t.dx, e.t.dy - best.t.dy) > 6)
  return { shift: best.t, before, after: best.fit, rival: other ? Math.max(0, other.fit - best.fit) : 1 }
}

/**
 * Cuánto fiarse de un arreglo, de 0 a 1. Los pesos salen de 1.800 casos con la respuesta conocida (piezas movidas a propósito
 * y fotos de antes de moverlas): de lo que dice con más de 0.8, acierta el 95 %.
 */
function chance(p: Points, fit: { shift: Shift; before: number; after: number; rival: number }, other: number): number {
  const { dx, dy, sx, sy } = fit.shift, won = fit.before - fit.after, outer = p.kind.reduce((a: number, k) => a + (k === OUTER ? 1 : 0), 0) / Math.max(1, p.n)
  const v = -6.03 + 2.11 * Math.min(1, won * 2) + 1.14 * Math.log(Math.max(1, won * p.all)) - 0.76 * fit.after + 1.31 * Math.min(1, Math.sqrt(fit.rival)) - 2.95 * other + 1.61 * outer - 1.8 * Math.min(1, 2 * (Math.abs(sx - 1) + Math.abs(sy - 1))) + 0.75 * Math.min(1, Math.hypot(dx, dy) / 40)
  return 1 / (1 + Math.exp(-v))
}

/** Dónde hay bordes de cada pieza que ya caen sobre un canto de la foto: ese canto ya tiene dueño. */
function claimed(sight: Sight, rims: Rim[], s: Sample): Uint8Array {
  const { W, H } = sight.seen, out = new Uint8Array(W * H)
  for (const r of rims) for (let i = 0; i < r.x.length; i++) if (painAt(s, r.kind[i], r.outer[i], r.inner[i], r.x[i], r.y[i]) < 0.45) out[Math.floor(r.y[i]) * W + Math.floor(r.x[i])] = 1 + r.inner[i]
  return out
}
/** De los puntos que caen bien al mover la pieza, qué parte cae sobre un canto que ya explica otra. */
function borrowed(p: Points, s: Sample, t: Shift, sight: Sight, taken: Uint8Array, own: Set<number>, bins: number): number {
  const { W, H, who } = sight.seen
  let good = 0, other = 0
  for (let i = 0; i < p.n; i++) {
    const [x, y] = moved(p, i, t), k = WEIGHT[p.kind[i]]
    if (painAt(s, p.kind[i], p.outer[i], p.inner[i], x, y) > 0.45) continue
    good += k
    const X = Math.floor(x), Y = Math.floor(y)
    let hit = false
    for (let dy = -2; dy <= 2 && !hit; dy++) for (let dx = -2; dx <= 2; dx++) {
      const u = X + dx, v = Y + dy, j = v * W + u
      if (u < 0 || v < 0 || u >= W || v >= H || !taken[j] || own.has(who[j] - 1)) continue
      const turn = Math.abs(taken[j] - 1 - p.inner[i])
      if (Math.min(turn, bins - turn) <= 1) {
        hit = true
        break
      }
    }
    if (hit) other += k
  }
  return good ? other / good : 1
}

export type Zone = {
  /** "extra": lo tienes tú y no está en la foto. "missing": está en la foto y no lo tienes. */
  kind: "extra" | "missing"
  /** La pieza que sobra ahí o la que tiene más cerca lo que falta. */
  object: string | null
  /** Lo más gordo que es, en metros. */
  depth: number
  /** Sus píxeles, sobre los del sujeto de la foto. */
  part: number
  /** Su caja y su punto más gordo, en fracciones de la imagen. */
  box: [number, number, number, number]
  spot: [number, number]
  at: Vec3
  from: Vec3
  to: Vec3
}
export type Fix = {
  target: string[]
  /** Cómo se arregla: parámetros de object.transform. */
  move?: Vec3 | undefined
  scale?: Vec3 | undefined
  /** Lo que se ve en la imagen, en metros y en tanto por uno: a la derecha, hacia arriba, de ancho y de alto. */
  right: number
  up: number
  wide: number
  tall: number
  /** Cuánto sube la nota (0 a 100) al hacerlo, y cuánto fiarse. */
  gain: number
  sure: number
  whole?: boolean
}
export type Shape = {
  /** De 0 a 100. Sin haber buscado arreglos, solo la silueta; después, también si las piezas de dentro están en su sitio. */
  score: number
  /** Parte común de las dos siluetas sobre la unión, y lo que sobra y falta sobre el sujeto de la foto. */
  overlap: number
  extra: number
  missing: number
  /** Cuánto se separan los contornos, en metros: de media y donde más (sin contar el 3 % peor). */
  gap: number
  worst: number
  /** Qué parte de los bordes de dentro de tu modelo cae sobre un canto de la foto. null si no tiene. */
  inside: number | null
  /** Metros por píxel de la foto de trabajo, a la distancia del sujeto. */
  metres: number
  /** Ancho y alto del sujeto, en metros: en la foto y en el tuyo. */
  size: { photo: [number, number]; yours: [number, number] }
  mine: Uint8Array
}

const cost = (s: Shape): number => 1 - s.overlap + 0.25 * (1 - (s.inside ?? 1))
/** Metros por píxel a esa distancia por delante del ojo. */
const metresAt = (e: Eye, W: number, z: number): number => (2 * e.tanX * (e.ortho ? 1 : z)) / W

/** Las dos siluetas, una contra otra. */
export function measure(s: Sample, sight: Sight, eye: Eye, rims: Rim[]): Shape {
  const { W, H, who } = sight.seen, mine = Uint8Array.from(who, (k) => (k ? 1 : 0))
  let both = 0, extra = 0, missing = 0
  for (let i = 0; i < mine.length; i++) {
    if (mine[i] && s.mask[i]) both++
    else if (mine[i]) extra++
    else if (s.mask[i]) missing++
  }
  // A qué distancia está el sujeto, para pasar de píxeles a metros
  const deep: number[] = []
  for (let i = 0; i < who.length; i += 7) if (who[i]) deep.push(sight.distance(i))
  deep.sort((a, b) => a - b)
  const metres = metresAt(eye, W, deep[deep.length >> 1] ?? 1)
  // Cuánto se separan los contornos, mirado desde los dos
  const own = contourOf(mine, W, H), gaps: number[] = []
  if (own.x.length && s.outline.x.length) {
    const seeds = (e: Edges): Float32Array => {
      const seed = new Uint8Array(W * H)
      for (let i = 0; i < e.x.length; i++) seed[Math.floor(e.y[i]) * W + Math.floor(e.x[i])] = 1
      return distanceTo(seed, W, H)
    }
    const toMine = seeds(own), toPhoto = seeds(s.outline)
    for (let i = 0; i < s.outline.x.length; i++) gaps.push(toMine[Math.floor(s.outline.y[i]) * W + Math.floor(s.outline.x[i])])
    for (let i = 0; i < own.x.length; i++) gaps.push(toPhoto[Math.floor(own.y[i]) * W + Math.floor(own.x[i])])
    gaps.sort((a, b) => a - b)
  }
  let hit = 0, all = 0
  for (const r of rims) for (let i = 0; i < r.x.length; i++) if (r.kind[i] !== OUTER) {
    const k = WEIGHT[r.kind[i]]
    all += k
    hit += k * (1 - painAt(s, r.kind[i], r.outer[i], r.inner[i], r.x[i], r.y[i]))
  }
  const inside = all >= 40 ? hit / all : null, overlap = both / Math.max(1, both + extra + missing), box = extent(mine, W, H), size = (b: number[]): [number, number] => [(b[2] - b[0]) * metres, (b[3] - b[1]) * metres]
  return {
    score: 100 * overlap, overlap, extra: extra / Math.max(1, s.area), missing: missing / Math.max(1, s.area),
    gap: gaps.length ? (gaps.reduce((a, b) => a + b, 0) / gaps.length) * metres : 0, worst: gaps.length ? gaps[Math.floor(gaps.length * 0.97)] * metres : 0,
    inside, metres, size: { photo: size(s.box), yours: size(box) }, mine,
  }
}

/** Los bordes de tu modelo sobre la foto, en píxeles de la de trabajo, y si cada uno cae donde la foto tiene un canto. */
export const landed = (view: View, s: Sample): { x: number; y: number; ok: boolean; outer: boolean }[] =>
  view.rims.flatMap((r) => r.x.map((x, i) => ({ x, y: r.y[i], ok: painAt(s, r.kind[i], r.outer[i], r.inner[i], x, r.y[i]) < 0.5, outer: r.kind[i] === OUTER })))

/** Lo que sobra y lo que falta, por trozos, de lo que más se nota a lo que menos. */
export function zonesOf(s: Sample, sight: Sight, eye: Eye, shape: Shape, most = 6): { zones: Zone[]; more: number } {
  const { W, H, who } = sight.seen, size = Math.max(s.box[2] - s.box[0], s.box[3] - s.box[1]), thin = Math.max(1.5, size * 0.006), out: Zone[] = []
  for (const kind of ["extra", "missing"] as const) {
    const diff = new Uint8Array(W * H)
    for (let i = 0; i < diff.length; i++) diff[i] = (kind === "extra" ? shape.mine[i] && !s.mask[i] : s.mask[i] && !shape.mine[i]) ? 1 : 0
    // Un ribete de un píxel no es una diferencia: es el borde suavizado
    const deep = distanceTo(Uint8Array.from(diff, (v) => 1 - v), W, H), core = Uint8Array.from(deep, (d) => (d > thin ? 1 : 0)), near = distanceTo(core, W, H), zone = Uint8Array.from(diff, (v, i) => (v && near[i] <= thin + 1 ? 1 : 0))
    const { of, size: count } = cut().pieces(zone, W, H), at = count.map(() => ({ x0: W, y0: H, x1: 0, y1: 0, top: 0, i: 0, votes: new Map<number, number>() }))
    for (let i = 0; i < of.length; i++) {
      const k = of[i]
      if (k < 0) continue
      const q = at[k], x = i % W, y = Math.floor(i / W)
      q.x0 = Math.min(q.x0, x)
      q.x1 = Math.max(q.x1, x + 1)
      q.y0 = Math.min(q.y0, y)
      q.y1 = Math.max(q.y1, y + 1)
      if (deep[i] > q.top) (q.top = deep[i]), (q.i = i)
      if (kind === "extra") q.votes.set(who[i], (q.votes.get(who[i]) ?? 0) + 1)
      else for (const j of [x > 1 ? i - 2 : -1, x < W - 2 ? i + 2 : -1, i - 2 * W, i + 2 * W]) if (j >= 0 && j < who.length && who[j]) q.votes.set(who[j], (q.votes.get(who[j]) ?? 0) + 1)
    }
    at.forEach((q, k) => {
      const owner = [...q.votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
      // A la distancia de esa pieza: la foto no dice a cuál está lo que falta
      let z = 0
      if (kind === "extra") z = sight.distance(q.i)
      else {
        let best = Infinity
        for (let i = 0; i < who.length; i++) {
          if (!who[i] || (owner && who[i] !== owner)) continue
          const d = ((i % W) - (q.i % W)) ** 2 + (Math.floor(i / W) - Math.floor(q.i / W)) ** 2
          if (d < best) (best = d), (z = sight.distance(i))
        }
        if (!z) z = eye.ortho ? 1 : shape.metres * W / (2 * eye.tanX)
      }
      const u = ((q.i % W) + 0.5) / W, v = (Math.floor(q.i / W) + 0.5) / H, box: Zone["box"] = [q.x0 / W, q.y0 / H, q.x1 / W, q.y1 / H]
      out.push({ kind, object: owner ? sight.items[owner - 1].obj.id : null, depth: 2 * q.top * metresAt(eye, W, z), part: count[k] / Math.max(1, s.area), box, spot: [u, v], at: fromImage(eye, u, v, z), from: fromImage(eye, box[0], box[3], z), to: fromImage(eye, box[2], box[1], z) })
    })
  }
  out.sort((a, b) => b.part * b.depth - a.part * a.depth)
  const big = out.filter((z) => z.part > 0.002)
  return { zones: big.slice(0, most), more: Math.max(0, big.length - most) }
}

/** Ejes del mundo que corresponden a «a la derecha» y «hacia arriba» en la imagen, y cuánto hay que andar por ellos para verlo moverse un metro. */
function screenAxes(e: Eye): { right: Vec3; up: Vec3 } {
  const z = e.up[2], flat = Math.hypot(e.up[0], e.up[1])
  // De lado se sube o se baja; desde arriba se va hacia el fondo
  return { right: e.right, up: Math.abs(z) > 0.6 ? [0, 0, 1 / z] : [e.up[0] / flat ** 2, e.up[1] / flat ** 2, 0] }
}

/** Qué eje suyo va a lo ancho de la imagen y cuál a lo alto, o null si está girado a medias: estirarlo no sería estirar su imagen. */
function sidesOf(state: State, o: Obj, eye: Eye): [number, number] | null {
  const w = worldMatrix(state, o), out = [eye.right, eye.up].map((dir) => {
    const like = [0, 1, 2].map((a) => Math.abs(v3.dot(v3.norm([w[a * 4], w[a * 4 + 1], w[a * 4 + 2]]), dir))), a = like.indexOf(Math.max(...like))
    return like[a] < 0.88 ? -1 : a
  })
  return out[0] < 0 || out[1] < 0 ? null : [out[0], out[1]]
}

/** De un cambio en la imagen a los parámetros de object.transform de ese objeto. */
function toOp(state: State, o: Obj, eye: Eye, W: number, center: Vec3, z: number, t: Shift, quantum: number): { move?: Vec3; scale?: Vec3 } | null {
  const w = worldMatrix(state, o), axes = screenAxes(eye), px = metresAt(eye, W, z), scale: Vec3 = [1, 1, 1]
  const stretched = Math.abs(t.sx - 1) > 0.02 || Math.abs(t.sy - 1) > 0.02
  if (stretched) {
    if (Math.abs(t.sx - t.sy) < 0.025) scale.fill((t.sx + t.sy) / 2)
    else {
      const sides = sidesOf(state, o, eye)
      if (!sides) return null
      scale[sides[0]] *= Math.abs(t.sx - 1) > 0.02 ? t.sx : 1
      scale[sides[1]] *= Math.abs(t.sy - 1) > 0.02 ? t.sy : 1
    }
    for (let a = 0; a < 3; a++) scale[a] = Math.round(scale[a] * 1000) / 1000
  }
  // Se estira desde su pivote: lo que eso lo desplaza se descuenta de lo que hay que moverlo
  const inv = m4.invert(w), local = m4.point(inv, center), grown = m4.point(w, v3.mul(local, scale)), want = v3.add(center, v3.add(v3.scale(axes.right, t.dx * px), v3.scale(axes.up, -t.dy * px)))
  let move = v3.sub(want, grown)
  // Solo cuenta lo que se ve moverse: a lo lejos o hacia la cámara no se sabe
  const r = v3.dot(move, eye.right), u = v3.dot(move, eye.up)
  move = v3.add(v3.scale(axes.right, r), v3.scale(axes.up, u))
  if (o.parent) {
    const p = worldMatrix(state, state.objects.get(o.parent)!)
    move = m4.dir(m4.invert([...p.slice(0, 12), 0, 0, 0, 1]), move)
  }
  move = move.map((v) => Math.round(v / quantum) * quantum || 0) as Vec3
  const out = { ...(move.some(Boolean) ? { move: move.map((v) => Number(v.toFixed(6))) as Vec3 } : {}), ...(scale.some((v) => v !== 1) ? { scale } : {}) }
  return Object.keys(out).length ? out : null
}

/** Lo que se compara: la escena vista por la cámara de la foto. */
export type View = { stage: Stage; sight: Sight; rims: Rim[]; shape: Shape }
export function viewOf(state: State, s: Sample, eye: Eye, targets: string[]): View {
  const stage = render().setStage(state, { focus: targets, only: true, mode: "shaded" }), sight = render().sightOf(stage, eye, s.picture.w, s.picture.h), rims = rimsOf(sight, eye, s)
  return { stage, sight, rims, shape: measure(s, sight, eye, rims) }
}

/** Mueve o estira en una copia de la escena, como lo haría object.transform. */
export type Apply = (state: State, target: string[], change: { move?: Vec3; scale?: Vec3 }) => State

/**
 * Qué pieza hay que mover o estirar para que su borde caiga sobre el de la foto. Se busca la que más mejora, se arregla en
 * una copia, y se vuelve a mirar: así lo que cuelga de otra cosa no se corrige dos veces.
 */
export function fixesOf(base: State, s: Sample, eye: Eye, targets: string[], first: View, apply: Apply, o: { most?: number; seconds?: number; /** Cada candidato, con lo que se ha medido de él: para calibrar `chance`. */ trace?: (candidate: Record<string, unknown>) => void } = {}): { fixes: Fix[]; after: Shape } {
  outside()
  const { w: W } = s.picture, most = o.most ?? 6, until = performance.now() + 1000 * (o.seconds ?? 6), size = Math.max(s.box[2] - s.box[0], s.box[3] - s.box[1]), quantum = 10 ** Math.floor(Math.log10(Math.max(1e-6, first.shape.metres * 0.6)))
  const fixes: Fix[] = [], done = new Set<string>()
  let state = base, view = first
  const middle = (v: View, items: number[]): { center: Vec3; z: number } => {
    const zs: number[] = [], list = new Set(items)
    let x0 = Infinity, x1 = 0, y0 = Infinity, y1 = 0
    const { who } = v.sight.seen
    for (let i = 0; i < who.length; i++) if (list.has(who[i] - 1)) {
      const x = i % W, y = Math.floor(i / W)
      x0 = Math.min(x0, x), x1 = Math.max(x1, x + 1), y0 = Math.min(y0, y), y1 = Math.max(y1, y + 1)
      if (zs.length < 4000) zs.push(v.sight.distance(i))
    }
    zs.sort((a, b) => a - b)
    const z = zs[zs.length >> 1] ?? 1
    return { center: fromImage(eye, (x0 + x1) / 2 / W, (y0 + y1) / 2 / s.picture.h, z), z }
  }
  /** Prueba un arreglo en la copia y lo apunta si de verdad mejora. */
  const tryIt = (ids: string[], items: number[], shift: Shift, sure: number, whole = false): boolean => {
    const { center, z } = middle(view, items), px = metresAt(eye, W, z), change = (t: Shift) => ids.map((id) => toOp(state, state.objects.get(id)!, eye, W, center, z, t, quantum))
    let t = shift, changes = change(t)
    // Si está girada a medias, no se puede estirar así: al menos, a su sitio
    if (changes.some((c) => !c) && (t.sx !== 1 || t.sy !== 1)) changes = change((t = { ...t, sx: 1, sy: 1 }))
    if (changes.some((c) => !c || JSON.stringify(c) !== JSON.stringify(changes[0]))) return false
    let next: State
    try {
      next = apply(state, ids, changes[0]!)
    } catch {
      return false
    }
    const v = viewOf(next, s, eye, targets)
    if (cost(view.shape) - cost(v.shape) < 0.0003 || v.shape.overlap < view.shape.overlap - 0.002) return false
    const { move, scale } = changes[0]!, gain = 100 * (cost(view.shape) - cost(v.shape)), same = fixes.find((f) => f.target.join() === ids.join())
    if (same) {
      // Otra vuelta sobre lo mismo: es un solo arreglo, mejor afinado
      if (move) same.move = same.move ? (v3.add(same.move, move).map((q) => Number(q.toFixed(6))) as Vec3) : move
      if (scale) same.scale = same.scale ? (v3.mul(same.scale, scale).map((q) => Math.round(q * 1000) / 1000) as Vec3) : scale
      same.right += t.dx * px
      same.up -= t.dy * px
      same.wide *= t.sx
      same.tall *= t.sy
      same.gain += gain
      same.sure = Math.max(same.sure, Math.round(sure * 100) / 100)
    } else fixes.push({ target: ids, move, scale, right: t.dx * px, up: -t.dy * px, wide: t.sx, tall: t.sy, gain, sure: Math.round(sure * 100) / 100, ...(whole ? { whole } : {}) })
    state = next
    view = v
    return true
  }
  // Con un recorte dudoso, nada es seguro
  const faith = 0.4 + 0.6 * s.sure

  /** Lo que es casi todo el modelo puede estar muy lejos: se parte de poner su caja sobre la del sujeto, a lo ancho, a lo alto y desde el suelo. */
  const boxed = (p: Points): Shift[] => {
    const [x0, y0, x1, y1] = s.box, w = x1 - x0, h = y1 - y0, W0 = Math.max(4, p.size[0]), H0 = Math.max(4, p.size[1]), cx = (x0 + x1) / 2, out: Shift[] = []
    for (const [sx, sy] of [[h / H0, h / H0], [w / W0, w / W0], [w / W0, h / H0], [1, 1]]) for (const cy of sy === 1 ? [(y0 + y1) / 2, y1 - H0 / 2] : [(y0 + y1) / 2]) if (sx > 0.5 && sx < 2 && sy > 0.5 && sy < 2) out.push({ dx: cx - p.cx, dy: cy - p.cy, sx, sy })
    return out
  }
  // Todo a la vez: si el modelo entero está corrido o a otra escala, ninguna pieza tiene la culpa
  {
    const outer = view.rims.map((r) => {
      const q = newRim(), keep = r.kind.map((k) => k === OUTER)
      for (const k of ["x", "y", "kind", "outer", "inner"] as const) q[k] = r[k].filter((_, i) => keep[i])
      return q
    })
    const all = pointsOf(outer, 1200), fit = settle(all, pointsOf(outer, 240), s, { reach: size * 0.25, scale: "same", guess: boxed(all).filter((t) => t.sx === t.sy) }), { dx, dy, sx } = fit.shift
    if (all.n > 30 && fit.before - fit.after > 0.1 && (Math.hypot(dx, dy) > Math.max(1.5, size * 0.006) || Math.abs(sx - 1) > 0.02)) {
      const roots = [...new Set(view.stage.items.map((it) => {
        let q = it.obj
        while (q.parent && state.objects.has(q.parent)) q = state.objects.get(q.parent)!
        return q.id
      }))]
      // Solo si lo que cuelga de esas raíces es justo lo que se compara
      const mine = new Set(view.stage.items.map((it) => it.obj.id)), clean = roots.every((id) => [state.objects.get(id)!, ...descendants(state, id)].every((q) => q.kind !== "mesh" || !q.visible || mine.has(q.id)))
      if (clean && (roots.length === 1 || Math.abs(sx - 1) <= 0.02)) tryIt(roots, view.stage.items.map((_, i) => i), roots.length === 1 ? { ...fit.shift, sy: sx } : { dx, dy, sx: 1, sy: 1 }, chance(all, fit, 0) * faith, true)
    }
  }
  for (let round = 0; round < most + 4 && fixes.length < most && performance.now() < until; round++) {
    const { stage, rims, sight } = view, index = new Map(stage.items.map((it, i) => [it.obj.id, i])), nodes: { id: string; items: number[] }[] = []
    stage.items.forEach((it, i) => {
      if (it.obj.skin || it.obj.clay || rims[i].x.length < 14) return
      nodes.push({ id: it.obj.id, items: [i] })
    })
    // Un grupo (o una pieza con cosas colgando) se mueve entero
    const above = new Set<string>()
    for (const it of stage.items) for (let up = it.obj.parent; up; up = state.objects.get(up)?.parent ?? null) above.add(up)
    for (const id of above) {
      const items = descendants(state, id).flatMap((q) => index.get(q.id) ?? []), own = index.get(id)
      if (own !== undefined) items.push(own)
      if (items.length < 2 || items.length === stage.items.length) continue
      const known = nodes.findIndex((n) => n.id === id)
      if (known >= 0) nodes.splice(known, 1)
      nodes.push({ id, items })
    }
    // Una pieza que está lejos de su sitio deja allí un hueco: se prueba a llevarla a los que falten de su tamaño
    const holes = s.whole ? [] : zonesOf(s, sight, eye, view.shape, 8).zones.filter((z) => z.kind === "missing").map((z) => [z.box[0] * W, z.box[1] * s.picture.h, z.box[2] * W, z.box[3] * s.picture.h]), toHoles = (p: Points): Shift[] => {
      const [w, h] = p.size.map((v) => Math.max(3, v)), left = p.cx - w / 2, up = p.cy - h / 2
      return holes.flatMap(([x0, y0, x1, y1]) => {
        const a = (x1 - x0) / w, b = (y1 - y0) / h
        // El hueco puede ser solo la parte que asoma: entonces casa por uno de sus lados
        if (Math.max(a, b) < 0.6 || Math.max(a, b) > 1.6 || Math.min(a, b) < 0.25) return []
        const side = (k: number, from: number, to: number, at: number, size: number): number[] => (k > 0.85 ? [(from + to) / 2 - at - size / 2] : [from - at, to - at - size])
        return side(a, x0, x1, left, w).flatMap((dx) => side(b, y0, y1, up, h).map((dy) => ({ dx, dy, sx: 1, sy: 1 })))
      }).slice(0, 8)
    }
    const taken = claimed(sight, rims, s), outline = rims.reduce((a, r) => a + r.kind.filter((k) => k === OUTER).length, 0)
    const found = nodes.filter((n) => !done.has(n.id)).map((n) => ({ ...n, points: pointsOf(n.items.map((i) => rims[i]), 420) })).filter((n) => n.points.n >= 14).sort((a, b) => b.points.all - a.points.all).slice(0, 48).flatMap((n) => {
      // Lo que ya encaja no se toca
      if (performance.now() > until || misfit(n.points, s, STILL) < 0.12) return []
      const reach = Math.min(size * 0.2, Math.max(size * 0.05, Math.max(...n.points.size) * 0.9)), fit = settle(n.points, pointsOf(n.items.map((i) => rims[i]), 110), s, { reach, scale: sidesOf(state, state.objects.get(n.id)!, eye) ? "free" : "same", guess: n.items.reduce((a, i) => a + rims[i].kind.filter((k) => k === OUTER).length, 0) > outline * 0.6 ? boxed(n.points) : toHoles(n.points) }), { dx, dy, sx, sy } = fit.shift, won = fit.before - fit.after
      const far = Math.max(Math.hypot(dx, dy), (Math.abs(sx - 1) * n.points.size[0]) / 2, (Math.abs(sy - 1) * n.points.size[1]) / 2)
      if (far < 1.2 || won * n.points.all < 5) return []
      const other = borrowed(n.points, s, fit.shift, sight, taken, new Set(n.items), s.inner.bins.length), sure = chance(n.points, fit, other) * faith
      o.trace?.({ id: n.id, before: fit.before, after: fit.after, rival: fit.rival, far, won, pts: n.points.all, other, sure, shift: fit.shift, p: n.points, s, misfit, state, op: () => { const { center, z } = middle(view, n.items); return toOp(state, state.objects.get(n.id)!, eye, W, center, z, fit.shift, quantum) }, outer: n.points.kind.reduce((a: number, k) => a + (k === OUTER ? 1 : 0), 0) / n.points.n })
      return sure < 0.5 ? [] : [{ n, fit, sure, worth: won * n.points.all * sure }]
    }).sort((a, b) => b.worth - a.worth)
    let hit = false
    for (const { n, fit, sure } of found) {
      const before = fixes.length
      hit = tryIt([n.id], n.items, fit.shift, sure)
      // Lo que no mejora no se vuelve a probar; lo ya arreglado, una vez más por si se puede afinar
      if (!hit || fixes.length === before) done.add(n.id)
      if (hit || performance.now() > until) break
    }
    if (!hit) break
  }
  return { fixes, after: view.shape }
}

/** Un punto del mundo en la imagen, en píxeles de la foto de trabajo. */
export const spotOf = (e: Eye, p: Vec3, W: number, H: number): [number, number] => {
  const [u, v] = onImage(e, p)
  return [u * W, v * H]
}
export type { Item }
