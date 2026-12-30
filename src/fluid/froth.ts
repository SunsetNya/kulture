// La espuma de un líquido que se mueve. El agua (solver.ts) no la lleva: se le añade después, mirando dónde se traga el aire —donde dos trozos chocan y donde una cresta
// se dobla con fuerza— y soltando ahí burbujas. Cada una va por su cuenta: por el aire cae como una gota, dentro del agua sube frenada por ella, y arriba se queda
// flotando y se va deshaciendo (Ihmsen, Akinci y Teschner, 2012). Donde se juntan muchas no caben en una capa y se apilan: así sale la corona de una cerveza.

import { Probe } from "../query/probe.ts"
import type { Grain } from "../motes/grains.ts"
import { LEG } from "../motes/motes.ts"

export type Froth = { /** Lo que dura una burbuja arriba, en segundos. */ readonly stays: number; /** Cuánto aire coge, respecto al agua. */ readonly airy: number; /** La corona que hace: lo gorda que es, respecto a lo hondo que es el líquido, y cuánto tarda en bajar a un tercio. */ readonly head?: { readonly thick: number; readonly lasts: number }; readonly color: string; readonly opacity: number }
/** La espuma de cada líquido. El agua limpia casi no la aguanta; lo que lleva proteínas o jabón, sí. Lo espeso no la hace. */
export const FROTHS: { readonly [like: string]: Froth | null } = {
  water: { stays: 0.9, airy: 1, color: "#f4f9fb", opacity: 0.55 }, lemonade: { stays: 1.6, airy: 1.1, color: "#fbf8e6", opacity: 0.6 }, beer: { stays: 1.2, airy: 1.6, head: { thick: 0.24, lasts: 90 }, color: "#fdf0d2", opacity: 0.7 }, wine: { stays: 2.2, airy: 1, color: "#c98a9a", opacity: 0.7 },
  milk: { stays: 5, airy: 1, color: "#fffdf8", opacity: 0.9 }, latte: { stays: 2, airy: 0.8, head: { thick: 0.14, lasts: 60 }, color: "#f3e6d2", opacity: 0.9 }, coffee: { stays: 2, airy: 0.6, head: { thick: 0.035, lasts: 40 }, color: "#b98650", opacity: 0.8 }, tea: { stays: 1.8, airy: 0.8, color: "#e6cfa4", opacity: 0.6 }, honey: null, soup: null, oil: null,
}

export type FrothJob = {
  /** Las partículas de cada fotograma y a qué velocidad van. */
  readonly frames: readonly Float32Array[]
  readonly speeds: readonly Float32Array[]
  readonly fps: number
  /** El lado de la celda con que se calculó: las partículas van a media celda unas de otras. */
  readonly h: number
  readonly walls: Float32Array | null
  /** Hacia dónde cae todo en cada fotograma (m/s²): en una taza que se inclina, cambia. */
  readonly down: (frame: number) => readonly [number, number, number]
  /** Cuánta: 1, la que toca. */
  readonly amount: number
  readonly like: Froth
  /** Lo que mide la mayor. */
  readonly size: number
  /** Las que caben como mucho. */
  readonly most: number
  readonly seed: number
  /** El líquido, al aquietarse, va a su nivel justo: a cuál, y cuánto ha ido ya en cada fotograma. */
  readonly rest?: { readonly z: number; readonly part: (frame: number) => number }
}
export type FrothPath = { readonly born: Float32Array; readonly legs: Float32Array; readonly count: number; /** Cuántas llega a haber arriba a la vez. */ readonly top: number }

/** Las de una rejilla suelta: qué partículas hay en cada casilla, seguidas. */
type Bins = { readonly of: Map<number, number>; readonly next: Int32Array; readonly s: number }
const keyOf = (i: number, j: number, k: number): number => (i + 1024) + 2048 * ((j + 1024) + 2048 * (k + 1024))
function binned(P: Float32Array, s: number): Bins {
  const n = P.length / 3, next = new Int32Array(n), of = new Map<number, number>()
  for (let i = 0; i < n; i++) { const k = keyOf(Math.floor(P[i * 3] / s), Math.floor(P[i * 3 + 1] / s), Math.floor(P[i * 3 + 2] / s)); next[i] = of.get(k) ?? -1; of.set(k, i) }
  return { of, next, s }
}
const hash = (a: number, b: number): number => { let h = Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); return ((h ^ (h >>> 15)) >>> 0) / 4294967296 }
const ramp = (x: number, a: number, b: number): number => Math.min(1, Math.max(0, (x - a) / (b - a)))

/** Hace la espuma de una película ya calculada. null si no se mueve lo bastante para coger aire. */
export function froth({ frames, speeds, fps, h, walls, down, amount, like, size, most, seed, rest }: FrothJob): FrothPath | null {
  const R = 1.25 * h, FULL = 48, dt = 1 / fps, probe = walls?.length ? new Probe(walls, new Float32Array(walls.length)) : null, bins = frames.map(() => null as Bins | null)
  const binsOf = (f: number): Bins => (bins[f] ??= binned(frames[f], R))
  const around = (f: number, x: number, y: number, z: number, each: (j: number, d2: number) => void): void => {
    const P = frames[f], { of, next, s } = binsOf(f), a = Math.floor(x / s), b = Math.floor(y / s), c = Math.floor(z / s)
    for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (let k = c - 1; k <= c + 1; k++) for (let q = of.get(keyOf(i, j, k)) ?? -1; q >= 0; q = next[q]) {
      const d2 = (P[q * 3] - x) ** 2 + (P[q * 3 + 1] - y) ** 2 + (P[q * 3 + 2] - z) ** 2
      if (d2 < R * R) each(q, d2)
    }
  }
  // Dónde coge aire: lo que chocan unas partículas con sus vecinas, y lo que lleva de velocidad. Con muchas, se mira una de cada tantas
  const wild: { f: number; i: number; much: number }[] = []
  let sum = 0
  for (let f = 1; f < frames.length; f++) {
    const P = frames[f], V = speeds[f], n = P.length / 3, step = Math.max(1, Math.ceil(n / 9000))
    for (let i = (f * 7) % step; i < n; i += step) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], vx = V[i * 3], vy = V[i * 3 + 1], vz = V[i * 3 + 2], v2 = vx * vx + vy * vy + vz * vz
      if (v2 < 0.02) continue
      let hit = 0, near = 0
      around(f, x, y, z, (q, d2) => {
        if (q === i || !(d2 > 0)) return
        const ax = vx - V[q * 3], ay = vy - V[q * 3 + 1], az = vz - V[q * 3 + 2], va = Math.sqrt(ax * ax + ay * ay + az * az), d = Math.sqrt(d2)
        near++
        if (va > 1e-6) hit += va * (1 - (ax * (x - P[q * 3]) + ay * (y - P[q * 3 + 1]) + az * (z - P[q * 3 + 2])) / (va * d)) * (1 - d / R)
      })
      // Una gota suelta no traga aire: hace falta agua contra agua
      if (near < 5) continue
      const much = ramp(hit / Math.sqrt(near), 0.7, 5) * ramp(v2, 0.03, 1.2) * step
      if (much > 0.002) { wild.push({ f, i, much }); sum += much }
    }
  }
  const want = Math.min(most, Math.round(sum * 0.55 * amount * like.airy))
  if (want < 6) return null
  // Se sortean entre todos los sitios, según lo que traga cada uno
  const born: number[] = [], legs: number[] = [], up: { x: number; y: number; z: number }[] = [], each = want / sum
  type Bubble = { p: [number, number, number]; v: [number, number, number]; left: number; r: number; id: number; path: number[]; from: number; pile: number; top: boolean }
  let owed = 0, id = 0, w = 0, best = 0
  const live: Bubble[] = [], done: Bubble[] = []
  const radius = size / 2, spread = (k: number): number => 2 * hash(seed + id, k) - 1
  for (let f = 1; f < frames.length; f++) {
    const P = frames[f], V = speeds[f], g = down(f), gl = Math.hypot(g[0], g[1], g[2]) || 1, ux = -g[0] / gl, uy = -g[1] / gl, uz = -g[2] / gl
    for (; w < wild.length && wild[w].f === f; w++) {
      const { i, much } = wild[w]
      for (owed += much * each; owed >= 1; owed--) {
        id++
        const r = radius * (0.32 + 0.68 * hash(seed + id, 5) ** 1.7), j = 0.45 * h
        const o: [number, number, number] = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], d: [number, number, number] = [j * spread(1), j * spread(2), j * spread(3)], l = Math.hypot(...d) || 1, wall = probe?.cast(o, [d[0] / l, d[1] / l, d[2] / l], l + r)
        const go = wall ? Math.max(0, wall.t - r) / l : 1
        live.push({ p: [o[0] + go * d[0], o[1] + go * d[1], o[2] + go * d[2]], v: [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]], left: like.stays * (0.35 + 1.3 * hash(seed + id, 6)), r, id, path: [], from: f, pile: 0, top: false })
      }
    }
    // Las de arriba, por casillas: donde no caben en una capa, las viejas quedan encima
    const piles = new Map<number, number>(), wide = 2.1 * radius
    let floating = 0
    const calm = rest?.part(f) ?? 0
    for (let b = 0; b < live.length; b++) {
      const B = live[b], p = B.p
      let c = 0, wx = 0, wy = 0, wz = 0, wt = 0, high = -Infinity
      around(f, p[0], p[1], p[2], (q, d2) => {
        const t = 1 - d2 / (R * R)
        c++
        wt += t; wx += t * V[q * 3]; wy += t * V[q * 3 + 1]; wz += t * V[q * 3 + 2]
        high = Math.max(high, P[q * 3] * ux + P[q * 3 + 1] * uy + P[q * 3 + 2] * uz)
      })
      const mine = p[0] * ux + p[1] * uy + p[2] * uz, was: [number, number, number] = [p[0], p[1], p[2]]
      if (B.top ? c < 1 : c < 5) {
        // Por el aire
        for (let e = 0; e < 3; e++) B.v[e] += g[e] * dt
        B.top = false
        B.left -= 0.15 * dt
      } else {
        const fx = wx / wt, fy = wy / wt, fz = wz / wt, under = high + 0.2 * h - mine
        if (under > 0.45 * h && !B.top) {
          // Dentro: el agua la arrastra y ella sube, más deprisa cuanto más grande
          const rise = Math.min(0.26, 0.09 + 60 * B.r)
          for (let e = 0; e < 3; e++) { const to = [fx, fy, fz][e] + rise * [ux, uy, uz][e]; B.v[e] += (to - B.v[e]) * (1 - Math.exp(-dt * 22)) }
        } else {
          // Arriba: va con el agua, a su altura y en su capa
          floating++
          B.top = true
          B.left -= dt
          const key = keyOf(Math.floor(p[0] / wide), Math.floor(p[1] / wide), 0), k = piles.get(key) ?? 0
          piles.set(key, k + 1)
          B.pile += (Math.min(60, k) * 1.25 * radius - B.pile) * (1 - Math.exp(-dt * 6))
          const at = high + 0.22 * h, lift = (at + (rest ? rest.z + 0.3 * B.r - at : 0) * calm + B.pile - mine) * (1 - Math.exp(-dt * 14)) / dt, flat = fx * ux + fy * uy + fz * uz
          B.v = [fx + (lift - flat) * ux, fy + (lift - flat) * uy, fz + (lift - flat) * uz]
        }
      }
      for (let e = 0; e < 3; e++) p[e] += B.v[e] * dt
      // Ninguna cruza una pared
      const dx = p[0] - was[0], dy = p[1] - was[1], dz = p[2] - was[2], far = Math.hypot(dx, dy, dz)
      if (probe && far > 1e-9) {
        const hit = probe.cast(was, [dx / far, dy / far, dz / far], far + B.r)
        if (hit) { const n = hit.normal, s = n[0] * dx + n[1] * dy + n[2] * dz > 0 ? -1 : 1, t = Math.max(0, hit.t - B.r); for (let e = 0; e < 3; e++) p[e] = was[e] + ([dx, dy, dz][e] / far) * t; const into = (B.v[0] * n[0] + B.v[1] * n[1] + B.v[2] * n[2]) * s; if (into < 0) for (let e = 0; e < 3; e++) B.v[e] -= into * s * n[e] }
      }
      // Se apunta uno de cada dos fotogramas: entre medias va recta
      if ((f - B.from) % 2 === 0) B.path.push(p[0], p[1], p[2])
      if (B.left > 0 && f - B.from < 100000) continue
      done.push(B)
      live[b] = live[live.length - 1]
      live.pop()
      b--
    }
    best = Math.max(best, floating)
    bins[f] = null
  }
  // Las que siguen al acabar la película se quedan donde están lo que les quede
  for (const B of [...done, ...live].sort((a, b) => a.from - b.from)) {
    const n = B.path.length / 3
    if (n < 2) continue
    const still = B.left > 0, from = legs.length / LEG
    born.push(B.from / fps, ((n - 1) * 2) / fps + (still ? B.left : 0), B.r / radius, from)
    for (let k = 0; k < n; k++) { const q = Math.min(n - 1, k + 1), v = k < n - 1 ? fps / 2 : 0; legs.push((k * 2) / fps, B.path[k * 3], B.path[k * 3 + 1], B.path[k * 3 + 2], (B.path[q * 3] - B.path[k * 3]) * v, (B.path[q * 3 + 1] - B.path[k * 3 + 1]) * v, (B.path[q * 3 + 2] - B.path[k * 3 + 2]) * v, 0) }
  }
  const count = born.length / 4
  if (count < 4) return null
  born.push(0, 0, 0, legs.length / LEG)
  return { born: Float32Array.from(born), legs: Float32Array.from(legs), count, top: best }
}

/**
 * La corona: puntos separados media celda (`h`) que llenan lo que hay desde la superficie del líquido hasta `thick` por encima, en cada fotograma, para hacerles la misma
 * piel que al agua. `walls`: dónde puede haberla. Cada punto tiene su sitio fijo mirando desde arriba; lo que sube y baja es el líquido de debajo, visto en calma: la
 * espuma pesa y no copia cada ola. Donde cae el chorro la abre.
 */
export function headOf({ frames, h, spacing, thick, down, inside, rest }: { frames: readonly Float32Array[]; /** Las celdas del líquido. */ h: number; spacing: number; /** Lo gorda que es en cada fotograma. */ thick: (frame: number) => number; down: (frame: number) => readonly [number, number, number]; /** ¿Cabe ahí? */ inside: (x: number, y: number, z: number) => boolean; rest?: FrothJob["rest"] }): Float32Array[] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  const last = frames[frames.length - 1]
  for (let i = 0; i < last.length; i += 3) (x0 = Math.min(x0, last[i])), (x1 = Math.max(x1, last[i])), (y0 = Math.min(y0, last[i + 1])), (y1 = Math.max(y1, last[i + 1])), (z1 = Math.max(z1, last[i + 2]))
  // La altura del agua, por casillas de una celda: la de en medio, sin las gotas que saltan
  const s = h, W = Math.max(1, Math.ceil((x1 - x0 + 2 * h) / s)), D = Math.max(1, Math.ceil((y1 - y0 + 2 * h) / s)), ox = x0 - h, oy = y0 - h, level = new Float64Array(W * D).fill(NaN)
  const fine = spacing, nx = Math.ceil((x1 - x0 + 2 * h) / fine), ny = Math.ceil((y1 - y0 + 2 * h) / fine), out: Float32Array[] = []
  frames.forEach((P, f) => {
    const T = thick(f), pts: number[] = []
    if (!(T > 0.4 * spacing)) return void out.push(new Float32Array(0))
    const g = down(f), gl = Math.hypot(g[0], g[1], g[2]) || 1, slope = Math.max(0.3, -g[2] / gl)
    // Cuántas hay en cada columna y a qué altura llega lo que está seguido desde abajo
    const cols = new Map<number, number[]>()
    for (let i = 0; i < P.length; i += 3) { const k = Math.floor((P[i] - ox) / s) + W * Math.floor((P[i + 1] - oy) / s); (cols.get(k) ?? cols.set(k, []).get(k)!).push(P[i + 2]) }
    const tops: number[] = [], raw = new Float64Array(W * D).fill(NaN)
    for (const [k, z] of cols) {
      if (z.length < 6 || k < 0 || k >= W * D) continue
      z.sort((a, b) => a - b)
      let top = z[0]
      for (const v of z) { if (v - top > 1.1 * h) break; top = v }
      raw[k] = top; tops.push(top)
    }
    if (!tops.length) return void out.push(new Float32Array(0))
    tops.sort((a, b) => a - b)
    const calm = tops[Math.floor(tops.length * 0.6)]
    for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) {
      // Suavizada a los lados y en el tiempo
      let sum = 0, n = 0
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const v = i + a < 0 || j + b < 0 || i + a >= W || j + b >= D ? NaN : raw[i + a + W * (j + b)]; if (v === v) (sum += Math.max(calm - 1.5 * h, Math.min(calm + 1.5 * h, v))), n++ }
      const k = i + W * j, now = n ? sum / n : calm
      level[k] = level[k] === level[k] ? level[k] + (now - level[k]) * 0.3 : now
    }
    const rows = Math.ceil(T / slope / fine)
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const u = i + 0.5 + 0.35 * (hash(i, j) - 0.5), v = j + 0.5 + 0.35 * (hash(j, i + 7) - 0.5), x = ox + u * fine, y = oy + v * fine, a = Math.min(W - 1, Math.max(0, (x - ox) / s - 0.5)), b = Math.min(D - 1, Math.max(0, (y - oy) / s - 0.5)), i0 = Math.floor(a), j0 = Math.floor(b), i1 = Math.min(W - 1, i0 + 1), j1 = Math.min(D - 1, j0 + 1), p = a - i0, q = b - j0
      const part = rest?.part(f) ?? 0, free = (level[i0 + W * j0] * (1 - p) + level[i1 + W * j0] * p) * (1 - q) + (level[i0 + W * j1] * (1 - p) + level[i1 + W * j1] * p) * q, z = rest ? free + (rest.z - 0.5 * fine - 0.1 * h - free) * part : free
      // Más gorda en unos sitios que en otros, y más alta por el borde del vaso
      const own = (T / slope) * (0.88 + 0.3 * hash(Math.floor(i / 3), Math.floor(j / 3) + 31))
      for (let k = 0; k < rows + 1; k++) {
        const up = (k + 0.3) * fine
        if (up > own) break
        const Z = z + 0.1 * h + up
        if (inside(x, y, Z)) pts.push(x, y, Z)
      }
    }
    out.push(Float32Array.from(pts))
  })
  return out
}

let ball: Grain | undefined
/** Una burbuja de diámetro 1: una bola de ochenta caras. */
export function bubble(): Grain {
  if (ball) return ball
  const t = (1 + Math.sqrt(5)) / 2, V = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1], F = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1]
  const T: number[] = [], mids = new Map<number, number>(), mid = (a: number, b: number): number => { const k = Math.min(a, b) * 64 + Math.max(a, b); let m = mids.get(k); if (m === undefined) { mids.set(k, (m = V.length / 3)); for (let c = 0; c < 3; c++) V.push(V[a * 3 + c] + V[b * 3 + c]) } return m }
  for (let i = 0; i < F.length; i += 3) { const [a, b, c] = F.slice(i, i + 3), x = mid(a, b), y = mid(b, c), z = mid(c, a); T.push(a, x, z, b, y, x, c, z, y, x, y, z) }
  const N = new Float32Array(V.length)
  for (let i = 0; i < V.length; i += 3) { const l = Math.hypot(V[i], V[i + 1], V[i + 2]); for (let c = 0; c < 3; c++) N[i + c] = V[i + c] / l }
  return (ball = { P: N.map((v) => v / 2), N, T: Uint32Array.from(T), S: new Uint16Array(T.length / 3) })
}
