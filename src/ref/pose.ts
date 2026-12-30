// Desde dónde se hizo una foto. Dos maneras de saberlo: por su silueta (se prueba a mirar el modelo desde todas partes, y lo
// que más se parece se ajusta hasta que los contornos caen uno sobre otro) o por unos puntos que alguien ha reconocido en ella.
//
// La cámara se describe por cómo rodea a lo que mira (azimut, altura, giro, distancia, focal): son los números que entiende
// quien la usa, y los que se mueven por separado al ajustar.

import { type Vec3, DEG, aimEuler, m4, v3 } from "../math/vec.ts"
import { type Eye, fromImage, onImage, orthoHalf } from "../core/eye.ts"
import { lensTangents } from "../core/scene.ts"
import type { Item, Stage } from "../look/render.ts"
import { away, contourOf, distanceTo } from "./edges.ts"
import type { Sample } from "./compare.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const cut = lazily(import.meta.url)<typeof import("./cut.ts")>("./cut.ts")
const compare = lazily(import.meta.url)<typeof import("./compare.ts")>("./compare.ts")

/** Una cámara que rodea un punto. Ángulos en grados, como en `look`. `ortho`: metros del lado mayor, o null con perspectiva. */
export type Orbit = { az: number; el: number; roll: number; aim: Vec3; dist: number; lens: number; ortho: number | null }

export function eyeFrom(o: Orbit, aspect: number): Eye {
  const a = o.az * DEG, e = o.el * DEG, dir: Vec3 = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)], eye = v3.add(o.aim, v3.scale(dir, o.dist)), w = m4.rotationEuler(aimEuler(eye, o.aim, o.roll))
  return { eye, right: [w[0], w[1], w[2]], up: [w[4], w[5], w[6]], forward: [-w[8], -w[9], -w[10]], ...(o.ortho ? orthoHalf(o.ortho, aspect) : lensTangents(o.lens, aspect)), ortho: !!o.ortho }
}
/** Cuánto hay que girar para ir de una mirada a otra, en grados. */
export function turnBetween(a: Orbit, b: Orbit): number {
  const d = (o: Orbit): Vec3 => [Math.sin(o.az * DEG) * Math.cos(o.el * DEG), -Math.cos(o.az * DEG) * Math.cos(o.el * DEG), Math.sin(o.el * DEG)]
  return Math.acos(Math.min(1, Math.max(-1, v3.dot(d(a), d(b))))) / DEG
}

/** Los números que se ajustan, en este orden: azimut, altura, giro, a los lados, arriba, distancia (o lo que abarca) y focal. */
const PARTS = 7
const STEP = [0.2, 0.2, 0.2, 0.002, 0.002, 0.002, 0.004]
/** La cámara con unos cambios. Lo que se desplaza va en tantos por uno de la distancia. */
function nudge(o: Orbit, v: ArrayLike<number>): Orbit {
  const e = eyeFrom(o, 1), span = o.ortho ?? o.dist
  return {
    az: o.az + v[0], el: Math.min(90, Math.max(-90, o.el + v[1])), roll: o.roll + v[2],
    aim: v3.add(o.aim, v3.add(v3.scale(e.right, v[3] * span), v3.scale(e.up, v[4] * span))),
    dist: o.ortho ? o.dist : o.dist * Math.exp(v[5]), lens: Math.min(400, Math.max(10, o.lens * Math.exp(v[6]))), ortho: o.ortho ? o.ortho * Math.exp(v[5]) : null,
  }
}
/** Qué se puede mover y cuánto cuesta apartarse de lo que se espera (en su unidad; Infinity = da igual). */
export type Freedom = { free: boolean[]; /** Lo esperado de cada número y su margen. */ prior?: (o: Orbit) => { off: number; by: number[] }[] }

/** Lo que se espera de una foto cualquiera: horizonte recto y una focal corriente. */
export const USUAL = (o: Orbit): { off: number; by: number[] }[] => [
  { off: o.roll / 3, by: [0, 0, 1 / 3, 0, 0, 0, 0] },
  ...(o.ortho ? [] : [{ off: Math.log(o.lens / 50) / 0.4, by: [0, 0, 0, 0, 0, 0, 1 / 0.4] }]),
]

/** Resuelve un paso: A x = b con un poco de freno, solo en lo que se puede mover. */
function stepFor(A: Float64Array, b: Float64Array, free: boolean[], brake: number): Float64Array {
  const M = Float64Array.from(A), v = Float64Array.from(b)
  for (let i = 0; i < PARTS; i++) {
    M[i * PARTS + i] += brake * (A[i * PARTS + i] + 1e-9) + 1e-9
    if (free[i]) continue
    for (let j = 0; j < PARTS; j++) M[i * PARTS + j] = M[j * PARTS + i] = 0
    M[i * PARTS + i] = 1
    v[i] = 0
  }
  return cut().solve(M, v)
}

/** De una lista larga, hasta `most` bien repartidos. */
const few = <T, R>(list: ArrayLike<T> | number, most: number, f: (i: number) => R): R[] => {
  const n = typeof list === "number" ? list : list.length, m = Math.min(n, most)
  return Array.from({ length: m }, (_, i) => f(Math.floor((i * n) / m)))
}

/**
 * Ajusta la cámara a la foto a partir de una que ya se le parece: el contorno del modelo sobre el de la foto, el de la foto
 * sobre el del modelo y los bordes de dentro sobre los cantos que haya. El modelo puede estar mal, y al empezar siempre lo
 * está: lo que no cuadra con lo demás va dejando de contar, y cuanto peor cuadra todo, más manda lo que se esperaba.
 */
export function refine(s: Sample, stage: Stage, start: Orbit, how: Freedom, o: { turns?: number; soft?: number; end?: number } = {}): Orbit {
  const { w: W, h: H } = s.picture, aspect = W / H, turns = o.turns ?? 12, end = o.end ?? 2
  let cam = start
  for (let turn = 0; turn < turns; turn++) {
    const soft = Math.max(end, (o.soft ?? 14) * 0.72 ** turn), eye = eyeFrom(cam, aspect), sight = render().sightOf(stage, eye, W, H), { who } = sight.seen
    const own = contourOf(who, W, H)
    if (own.x.length < 12) return cam
    // Cada punto de mi contorno, en el mundo, y a qué canto de la foto se acerca; y al revés
    const place = (x: number, y: number): Vec3 => fromImage(eye, x / W, y / H, sight.distance(Math.floor(y) * W + Math.floor(x))), at = (i: number): Vec3 => place(own.x[i], own.y[i])
    const mine = few(own.x, 420, (i) => ({ X: at(i), bin: binAt(s, own.angle[i]) }))
    const seed = new Uint8Array(W * H), near = new Int32Array(W * H), which = new Int32Array(W * H).fill(-1)
    for (let i = 0; i < own.x.length; i++) {
      const j = Math.floor(own.y[i]) * W + Math.floor(own.x[i])
      seed[j] = 1
      which[j] = i
    }
    distanceTo(seed, W, H, near)
    const theirs = few(s.outline.x, 420, (j) => {
      const x = s.outline.x[j], y = s.outline.y[j], i = which[near[Math.floor(y) * W + Math.floor(x)]], a = s.outline.angle[j]
      return i >= 0 && Math.cos(own.angle[i] - a) > 0.3 ? { X: at(i), x, y, nx: Math.cos(a), ny: Math.sin(a) } : null
    }).filter((v) => v !== null)
    // Los de dentro: donde una pieza tapa a otra y las aristas vivas
    const inner: { X: Vec3; bin: number; k: number }[] = []
    if (s.inside.x.length > 30) {
      const all = compare().rimsOf(sight, eye, s).flatMap((r) => r.x.flatMap((x, i) => (r.kind[i] ? [{ x, y: r.y[i], bin: r.inner[i], k: r.kind[i] === 1 ? 0.6 : 0.35 }] : [])))
      inner.push(...few(all, 420, (i) => ({ X: place(all[i].x, all[i].y), bin: all[i].bin, k: all[i].k })))
    }
    const views = (v: ArrayLike<number>): number[] => {
      const e = eyeFrom(nudge(cam, v), aspect), out: number[] = []
      for (const p of mine) {
        const [u, q] = onImage(e, p.X)
        out.push(away(s.outer, p.bin, u * W, q * H))
      }
      for (const p of theirs) {
        const [u, q] = onImage(e, p.X)
        out.push((u * W - p.x) * p.nx + (q * H - p.y) * p.ny)
      }
      for (const p of inner) {
        const [u, q] = onImage(e, p.X)
        out.push(away(s.inner, p.bin, u * W, q * H))
      }
      return out
    }
    const now = views([0, 0, 0, 0, 0, 0, 0]), J = STEP.map((d, k) => {
      if (!how.free[k]) return null
      const v = [0, 0, 0, 0, 0, 0, 0]
      v[k] = d
      const plus = views(v)
      v[k] = -d
      const minus = views(v)
      return plus.map((q, i) => (q - minus[i]) / (2 * d))
    })
    const A = new Float64Array(PARTS * PARTS), b = new Float64Array(PARTS), outer = mine.length + theirs.length, tight = Math.min(soft, 6)
    now.forEach((r, i) => {
      const weight = i < outer ? 1 / (1 + (r / soft) ** 2) ** 2 : inner[i - outer].k / (1 + (r / tight) ** 2) ** 2
      for (let k = 0; k < PARTS; k++) {
        const jk = J[k]?.[i]
        if (!jk) continue
        b[k] -= weight * jk * r
        for (let m = 0; m < PARTS; m++) A[k * PARTS + m] += weight * jk * (J[m]?.[i] ?? 0)
      }
    })
    // Lo que se separan los contornos dice cuánto se puede sacar de ellos: con un modelo en bloques, poco. Se mira a tres cuartos de
    // la lista y no en medio: un bloque casa por tres lados desde muchos sitios, y lo que delata que no es eso es lo que queda
    const apart = now.slice(0, outer).map(Math.abs).sort((p, q) => p - q), sigma = Math.max(1, 0.87 * (apart[Math.floor(apart.length * 0.75)] ?? 1)), trust = Math.max(4, now.length * 0.02) * sigma ** 2
    for (const { off, by } of how.prior?.(cam) ?? []) for (let k = 0; k < PARTS; k++) {
      b[k] -= trust * by[k] * off
      for (let m = 0; m < PARTS; m++) A[k * PARTS + m] += trust * by[k] * by[m]
    }
    const d = stepFor(A, b, how.free, 0.02), most = [12, 12, 6, 0.2, 0.2, 0.3, 0.3], tooBig = Math.max(1, ...Array.from(d, (v, k) => Math.abs(v) / most[k]))
    if (!d.every(Number.isFinite)) return cam
    cam = nudge(cam, Array.from(d, (v) => v / tooBig))
    if (soft <= end * 1.1 && Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])) < 0.02 && Math.max(Math.abs(d[3]), Math.abs(d[4]), Math.abs(d[5]), Math.abs(d[6])) < 1e-4) break
  }
  return cam
}
/** El sentido de un ángulo entre los del contorno. */
const binAt = (s: Sample, angle: number): number => {
  const n = s.outer.bins.length, t = 2 * Math.PI
  return Math.round(((((angle % t) + t) % t) / t) * n) % n
}

/** Puntos repartidos por la superficie de lo que hay, tantos por metro cuadrado en todas partes. */
export function scatter(items: Item[], count: number): Float32Array {
  const out = new Float32Array(count * 3), areas: number[] = []
  let total = 0
  const corner = (it: Item, t: number, c: number): Vec3 => {
    const { P } = it.tri, i = it.tri.corner[t * 3 + c] * 3
    return m4.point(it.world, [P[i], P[i + 1], P[i + 2]])
  }
  for (const it of items) for (let t = 0; t < it.tri.triFace.length; t++) {
    const a = corner(it, t, 0), area = v3.len(v3.cross(v3.sub(corner(it, t, 1), a), v3.sub(corner(it, t, 2), a))) / 2
    areas.push(area)
    total += area
  }
  // De una vuelta: el punto que toca cada tanto de área, con un sitio dentro del triángulo que no se repite
  let n = 0, seen = 0, k = 0
  const each = total / count
  for (const it of items) for (let t = 0; t < it.tri.triFace.length; t++) {
    seen += areas[k++]
    while (n < count && (n + 0.5) * each < seen) {
      let u = (n * 0.754877666) % 1, v = (n * 0.569840291) % 1
      if (u + v > 1) (u = 1 - u), (v = 1 - v)
      const a = corner(it, t, 0), b = corner(it, t, 1), c = corner(it, t, 2)
      for (let q = 0; q < 3; q++) out[n * 3 + q] = a[q] + u * (b[q] - a[q]) + v * (c[q] - a[q])
      n++
    }
  }
  return out.subarray(0, n * 3)
}

const GRID = 64
/** Una silueta encajada en un cuadrado, centrada por su caja y al mismo tamaño: así se compara la forma y no dónde está. */
function framed(each: (put: (x: number, y: number) => void) => void, box: [number, number, number, number], fill: boolean): Uint8Array {
  const k = (GRID - 6) / Math.max(1e-9, box[2] - box[0], box[3] - box[1]), cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2, out = new Uint8Array(GRID * GRID)
  each((x, y) => {
    out[Math.floor(GRID / 2 + (y - cy) * k) * GRID + Math.floor(GRID / 2 + (x - cx) * k)] = 1
  })
  if (!fill) return out
  // Tapa los huecos entre puntos: engordar uno y adelgazar uno
  const fat = new Uint8Array(GRID * GRID), thin = new Uint8Array(GRID * GRID)
  for (let y = 1; y < GRID - 1; y++) for (let x = 1; x < GRID - 1; x++) {
    const i = y * GRID + x
    fat[i] = out[i] | out[i - 1] | out[i + 1] | out[i - GRID] | out[i + GRID]
  }
  for (let y = 1; y < GRID - 1; y++) for (let x = 1; x < GRID - 1; x++) {
    const i = y * GRID + x
    thin[i] = fat[i] & fat[i - 1] & fat[i + 1] & fat[i - GRID] & fat[i + GRID]
  }
  return thin
}

/** Lo que mide todo, y su centro. */
function ballOf(stage: Stage): { center: Vec3; radius: number } {
  const { min, max } = stage.box
  return { center: v3.scale(v3.add(min, max), 0.5), radius: Math.max(1e-6, v3.len(v3.sub(max, min)) / 2) }
}
/** La cámara que, mirando desde ahí, deja el modelo del tamaño y en el sitio del sujeto de la foto. `fixed`: sin cambiar la escala. */
export function seat(s: Sample, points: ArrayLike<number>, o: Orbit, fixed = false): Orbit {
  const { w: W, h: H } = s.picture, [x0, y0, x1, y1] = s.box
  let cam = o
  for (let turn = 0; turn < 6; turn++) {
    const e = eyeFrom(cam, W / H)
    let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity
    for (let i = 0; i < points.length; i += 3) {
      const [u, v] = onImage(e, [points[i], points[i + 1], points[i + 2]])
      a0 = Math.min(a0, u * W)
      a1 = Math.max(a1, u * W)
      b0 = Math.min(b0, v * H)
      b1 = Math.max(b1, v * H)
    }
    const k = fixed ? 1 : Math.sqrt((Math.max(1, a1 - a0) * Math.max(1, b1 - b0)) / (Math.max(1, x1 - x0) * Math.max(1, y1 - y0))), px = 2 * e.tanX * (e.ortho ? 1 : cam.dist) / W
    cam = { ...cam, dist: cam.ortho ? cam.dist : cam.dist * k, ortho: cam.ortho ? cam.ortho * k : null }
    // Lo que falta para que las cajas compartan centro, contando con el tamaño nuevo
    const dx = ((a0 + a1) / 2 - W / 2) / k + W / 2 - (x0 + x1) / 2, dy = ((b0 + b1) / 2 - H / 2) / k + H / 2 - (y0 + y1) / 2
    cam = { ...cam, aim: v3.add(cam.aim, v3.add(v3.scale(e.right, dx * px * k), v3.scale(e.up, -dy * px * k))) }
  }
  return cam
}

export type Found = { orbit: Orbit; overlap: number; inside: number | null; /** Para elegir entre varias: silueta, bordes de dentro y colores. */ value: number }

/** ¿Van por el mismo camino los colores de la foto y los de los materiales? −1 a 1; 0 si el modelo aún no tiene colores. */
function sameColors(s: Sample, items: Item[], who: ArrayLike<number>): number {
  const n = [0, 0, 0], x = [0, 0, 0], y = [0, 0, 0], xx = [0, 0, 0], yy = [0, 0, 0], xy = [0, 0, 0], tint = items.map((it) => {
    const c = it.mats[0]?.c ?? [0.7, 0.7, 0.7], m = Math.max(...c), l = Math.min(...c)
    return [(m + l) / 2, c[0] - (c[1] + c[2]) / 2, c[2] - (c[0] + c[1]) / 2]
  })
  for (let i = 0; i < who.length; i += 3) if (who[i] && s.mask[i]) for (let k = 0; k < 3; k++) {
    const L = s.picture.lab, a = tint[who[i] - 1][k], b = k === 0 ? L[i * 3] : k === 1 ? L[i * 3 + 1] : -L[i * 3 + 2]
    n[k]++
    x[k] += a
    y[k] += b
    xx[k] += a * a
    yy[k] += b * b
    xy[k] += a * b
  }
  let sum = 0
  for (let k = 0; k < 3; k++) {
    const vx = xx[k] / n[k] - (x[k] / n[k]) ** 2, vy = yy[k] / n[k] - (y[k] / n[k]) ** 2
    if (vx > 1e-4 && vy > 0.5) sum += (xy[k] / n[k] - (x[k] * y[k]) / n[k] ** 2) / Math.sqrt(vx * vy)
  }
  return Number.isFinite(sum) ? sum / 3 : 0
}
/** Lo bien que cuadra una cámara: con ella se ve lo mismo que en la foto. */
export function judge(s: Sample, stage: Stage, orbit: Orbit): Found {
  const { w: W, h: H } = s.picture, eye = eyeFrom(orbit, W / H), sight = render().sightOf(stage, eye, W, H), shape = compare().measure(s, sight, eye, compare().rimsOf(sight, eye, s))
  return { orbit, overlap: shape.overlap, inside: shape.inside, value: shape.overlap + 0.2 * (shape.inside ?? 0.5) + 0.1 * sameColors(s, stage.items, sight.seen.who) }
}

/**
 * Busca desde dónde se hizo la foto probando a mirar el modelo desde todas partes. `small`: la foto en pequeño, para las
 * vueltas de tanteo. Devuelve las mejores, de más a menos, y solo una por cada dirección.
 */
export function search(s: Sample, small: Sample, stage: Stage, how: Freedom, o: { lens?: number; near?: { az: number; el: number; within: number } } = {}): Found[] {
  const points = scatter(stage.items, 16_000), { center, radius } = ballOf(stage), lens = o.lens ?? 50, { w: W, h: H } = small.picture
  const photo = framed((put) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (small.mask[y * W + x]) put(x + 0.5, y + 0.5)
  }, compare().extent(small.mask, W, H), true)
  let area = 0
  for (const v of photo) area += v
  const tries: { orbit: Orbit; like: number }[] = [], X = new Float32Array(points.length / 3), Y = new Float32Array(points.length / 3), span = Math.max((small.box[2] - small.box[0]) / W, (small.box[3] - small.box[1]) / H)
  // A la distancia a la que el modelo llenaría la foto como la llena el sujeto
  const dist = Math.max(radius * 1.3, (radius * lens) / 18 / Math.max(0.15, span) * 0.8)
  for (let el = -30; el <= 85; el += el < 60 ? 12 : 13) for (let az = -180; az < 180; az += 12) {
    const orbit: Orbit = { az, el, roll: 0, aim: center, dist, lens, ortho: null }
    if (o.near && turnBetween(orbit, { ...orbit, az: o.near.az, el: o.near.el }) > o.near.within) continue
    const e = eyeFrom(orbit, W / H), { right, up, forward, eye } = e
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let i = 0, n = 0; i < points.length; i += 3, n++) {
      const a = points[i] - eye[0], b = points[i + 1] - eye[1], c = points[i + 2] - eye[2], z = Math.max(1e-6, a * forward[0] + b * forward[1] + c * forward[2])
      X[n] = (a * right[0] + b * right[1] + c * right[2]) / z
      Y[n] = -(a * up[0] + b * up[1] + c * up[2]) / z
      x0 = Math.min(x0, X[n])
      x1 = Math.max(x1, X[n])
      y0 = Math.min(y0, Y[n])
      y1 = Math.max(y1, Y[n])
    }
    const mine = framed((put) => {
      for (let n = 0; n < X.length; n++) put(X[n], Y[n])
    }, [x0, y0, x1, y1], true)
    let both = 0, own = 0
    for (let i = 0; i < mine.length; i++) (own += mine[i]), (both += mine[i] & photo[i])
    tries.push({ orbit, like: both / Math.max(1, own + area - both) })
  }
  tries.sort((a, b) => b.like - a.like)
  const starts: Orbit[] = o.near ? [{ az: o.near.az, el: o.near.el, roll: 0, aim: center, dist, lens, ortho: null }] : []
  for (const t of tries) {
    if (starts.length >= 9) break
    if (starts.every((q) => turnBetween(q, t.orbit) > 22)) starts.push(t.orbit)
  }
  const rough: Found[] = [], out: Found[] = []
  for (const q of starts) {
    rough.push(judge(small, stage, refine(small, stage, seat(small, points, q), how, { turns: 10, soft: 12 })))
    rough.sort((a, b) => b.value - a.value)
    // Sabiendo más o menos dónde está, si varias salidas acaban en el mismo sitio no hace falta probar más
    if (o.near && rough.length > 2 && rough.slice(1, 3).every((r) => turnBetween(r.orbit, rough[0].orbit) < 1.5)) break
  }
  for (const r of rough) {
    if (out.length >= 3 || (out.length && r.value < rough[0].value - 0.12)) break
    if (out.some((q) => turnBetween(q.orbit, r.orbit) < 12)) continue
    out.push(judge(s, stage, refine(s, stage, r.orbit, how, { turns: 9, soft: 5 })))
  }
  return out.sort((a, b) => b.value - a.value)
}

/** La cámara a partir de puntos reconocidos: dónde están en el mundo y dónde caen en la imagen (0 a 1). `off`: cuánto falla cada uno, en tanto por uno del ancho. */
export function fromPoints(pairs: { at: Vec3; to: [number, number] }[], aspect: number, how: Freedom, o: { lens?: number; ortho?: boolean; near?: { az: number; el: number } } = {}): { orbit: Orbit; off: number[] } {
  const center = v3.scale(pairs.reduce<Vec3>((a, p) => v3.add(a, p.at), [0, 0, 0]), 1 / pairs.length), radius = Math.max(1e-6, ...pairs.map((p) => v3.dist(p.at, center))), mid = [0, 1].map((k) => pairs.reduce((a, p) => a + p.to[k], 0) / pairs.length), wide = Math.max(1e-3, ...pairs.map((p) => Math.hypot(p.to[0] - mid[0], (p.to[1] - mid[1]) / aspect)))
  // En tantos por uno del ancho, para que a lo alto pese lo mismo que a lo ancho
  const miss = (c: Orbit): number[] => {
    const e = eyeFrom(c, aspect)
    return pairs.flatMap((p) => {
      const [u, v, z] = onImage(e, p.at)
      return z > 1e-6 || e.ortho ? [u - p.to[0], (v - p.to[1]) / aspect] : [3, 3]
    })
  }
  const NOISE = 0.004, value = (c: Orbit): number => miss(c).reduce((a, r) => a + (r / NOISE) ** 2, 0) + (how.prior?.(c) ?? []).reduce((a, p) => a + p.off ** 2, 0)
  let best: { orbit: Orbit; value: number } | null = null
  for (const lens of o.ortho ? [50] : o.lens ? [o.lens] : [28, 50, 100]) for (const el of o.near ? [o.near.el] : [-15, 10, 35, 65]) for (const az of o.near ? [o.near.az] : Array.from({ length: 12 }, (_, i) => i * 30 - 180)) {
    const size = (radius / wide) * 0.9, base: Orbit = { az, el, roll: 0, aim: center, dist: o.ortho ? radius * 4 : (size * lens) / 36, lens, ortho: o.ortho ? size * (aspect >= 1 ? 1 : 1 / aspect) : null }
    let cam = base, now = value(cam), brake = 0.05
    for (let turn = 0; turn < 40; turn++) {
      const r = miss(cam), J = STEP.map((d, k) => {
        const v = [0, 0, 0, 0, 0, 0, 0]
        v[k] = d
        const plus = miss(nudge(cam, v))
        v[k] = -d
        const minus = miss(nudge(cam, v))
        return plus.map((q, i) => (q - minus[i]) / (2 * d))
      }), A = new Float64Array(PARTS * PARTS), b = new Float64Array(PARTS)
      for (let k = 0; k < PARTS; k++) for (let i = 0; i < r.length; i++) {
        b[k] -= (J[k][i] * r[i]) / NOISE ** 2
        for (let m = 0; m < PARTS; m++) A[k * PARTS + m] += (J[k][i] * J[m][i]) / NOISE ** 2
      }
      for (const { off, by } of how.prior?.(cam) ?? []) for (let k = 0; k < PARTS; k++) {
        b[k] -= by[k] * off
        for (let m = 0; m < PARTS; m++) A[k * PARTS + m] += by[k] * by[m]
      }
      const d = stepFor(A, b, how.free, brake), most = [25, 25, 10, 0.4, 0.4, 0.5, 0.4], big = Math.max(1, ...Array.from(d, (v, k) => Math.abs(v) / most[k])), next = nudge(cam, Array.from(d, (v) => v / big)), v = value(next)
      if (v < now) {
        const done = now - v < 1e-9 * now
        cam = next
        now = v
        brake = Math.max(1e-7, brake / 4)
        if (done) break
      } else if ((brake *= 5) > 1e6) break
    }
    if (!best || now < best.value) best = { orbit: cam, value: now }
  }
  const r = miss(best!.orbit)
  return { orbit: best!.orbit, off: pairs.map((_, i) => Math.hypot(r[i * 2], r[i * 2 + 1])) }
}
