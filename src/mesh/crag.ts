// El relieve de un terreno, punto a punto: dadas unas crestas, dónde queda la superficie en (x, y) y cuánta nieve se le queda. Son cuentas puras sobre
// listas tipadas, para repartirlas entre los hilos del corro (side/pool.ts): cada punto sale igual lo haga quien lo haga, y a la resolución que sea.
//
// De lo grande a lo pequeño:
//  1. Las crestas. De cada una bajan dos laderas con su pendiente, que se tienden al alejarse; el terreno es la más alta de todas, fundidas donde se cruzan.
//  2. Un ruido que rompe las laderas, y los barrancos: surcos que siguen la pendiente y se ramifican, porque cada octava baja por donde ha dejado la
//     ladera la anterior. Es lo que hace el agua, sin simularla: vale en cualquier punto sin mirar los de al lado.
//  3. La roca, ya empujando la superficie hacia donde mira y no solo hacia arriba: bultos, grietas y estratos que salen y entran.
//  4. La nieve, que es otra superficie: lisa, más honda en los huecos y más fina cuanto más cae la ladera. Se ve la que quede por encima de la otra.

import { PERM, hashU32, noise3 } from "../tex/noise.ts"

/** Un tramo de cresta: de dónde a dónde (6), la pendiente a su izquierda y a su derecha (tangentes), en cuántos metros se tiende, su redondeo, lo mellada que está y la pendiente en la que acaba a cada lado. */
export const SPAN = 13
/** Los números de un trazo de nieve: de dónde a dónde (dos direcciones unitarias vistas desde `from`), su radio (en radianes) y cuánta pone. */
export const STROKE = 8
/** Los números de una zona de grietas. */
export const ZONE = 6
/** Todo en metros. Lo que vale 0 no se hace. */
export type Crags = {
  /** Tramos de cresta, seguidos, y en cuál empieza cada cresta (una de más, al final). */
  readonly spans: Float64Array
  readonly starts: Int32Array
  /** Altura del suelo entre las montañas, lo que sube por metro en cada eje, y en cuántos metros se funde con las laderas; `blend`, unas crestas con otras. */
  readonly base: number
  readonly tilt: readonly [number, number]
  readonly apron: number
  readonly blend: number
  /** Cuánto se tuerce el dibujo de las crestas, y a qué escala. */
  readonly warp: number
  readonly warpSize: number
  readonly rough: number
  readonly roughSize: number
  /** Barrancos: hondura y ancho de los mayores, cuántas octavas, cuánto queda de una a otra, cuánto se ramifican y lo afilado de lo que queda entre dos. */
  readonly gully: number
  readonly gullySize: number
  readonly gullies: number
  readonly gullyGain: number
  readonly branch: number
  readonly sharp: number
  /** Roca: lo que sobresalen los bultos mayores, su tamaño y cuánto más altos son que anchos. */
  readonly rock: number
  readonly rockSize: number
  readonly tall: number
  /** Cuánto de esa roca son caras planas y aristas, como bloques partidos, en vez de bultos (0 a 1). */
  readonly facet: number
  /** Estratos: cuánto entran y salen, su grueso, hacia dónde se inclinan (metros que suben por metro) y cuánto ondulan. */
  readonly bed: number
  readonly bedSize: number
  readonly dip: readonly [number, number]
  readonly bend: number
  /** Nieve: hondura de partida, cuánta más por kilómetro de altura desde `line`, grados a partir de los que resbala y metros que pierde por grado; la de los huecos, lo irregular que es y a qué escala. */
  readonly snow: number
  readonly line: number
  readonly climb: number
  readonly hold: number
  readonly shed: number
  readonly hollow: number
  readonly patch: number
  readonly patchSize: number
  /** Cuánto de lo irregular son hebras que se ramifican, en vez de manchas (0 a 1). */
  readonly vein: number
  /** Cuánto rellena los huecos que tapa: 0 sigue la roca, 1 queda lisa. La muy honda (de 7 a 14 m) siempre los rellena. */
  readonly level: number
  /** Nieve puesta o quitada a mano: trazos vistos desde un sitio. */
  readonly from: readonly [number, number, number]
  readonly strokes: Float64Array
  /** Acanaladuras de la nieve muy tendida en laderas: hondura y ancho. */
  readonly flute: number
  readonly fluteSize: number
  /** Grietas de un glaciar: hondura, separación y largo; y dónde: x, y, radio, fuerza y hacia dónde van (vector unidad) en cada zona. */
  readonly crack: number
  readonly crackSize: number
  readonly crackLong: number
  readonly zones: Float64Array
  readonly seed: number
}
export type CragWork = {
  readonly s: Crags
  /** Puntos (x, y) y, de cada uno, lo que mide allí la malla: lo más fino que eso no se hace. */
  readonly xy: Float64Array
  readonly cell: Float32Array
  /** Sale: dónde queda cada punto (3). Y, si se piden, la nieve (0.5 = justo el borde), las grietas y la dirección de la ladera sin detalle (3). */
  readonly P: Float64Array
  readonly snow: Float32Array | null
  readonly crack: Float32Array | null
  readonly N: Float32Array | null
  /** Solo la forma grande: sin roca ni nieve, hacia arriba. */
  readonly plain: boolean
}

/** Ocho direcciones, dos veces. */
const G2 = Float64Array.from({ length: 32 }, (_, i) => { const a = ((i >> 1) * Math.PI) / 8 + 0.2; return 1.2 * (i & 1 ? Math.sin(a) : Math.cos(a)) })
/** Lo último que ha dado `swell`: cuánto vale y cuánto crece hacia cada lado. */
let sv = 0, sx = 0, sy = 0
/** Ruido plano de gradiente, de −1 a 1, con su pendiente. */
function swell(x: number, y: number, seed: number): void {
  const fx = Math.floor(x), fy = Math.floor(y), X = (fx + seed) & 255, Y = (fy + (seed >>> 8) + seed * 7) & 255
  x -= fx
  y -= fy
  const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10), du = 30 * x * x * (x * (x - 2) + 1), dv = 30 * y * y * (y * (y - 2) + 1)
  const A = PERM[X] + Y, B = PERM[X + 1] + Y
  let g = (PERM[A] & 15) * 2
  const ax = G2[g], ay = G2[g + 1], a = ax * x + ay * y
  g = (PERM[B] & 15) * 2
  const bx = G2[g], by = G2[g + 1], b = bx * (x - 1) + by * y
  g = (PERM[A + 1] & 15) * 2
  const cx = G2[g], cy = G2[g + 1], c = cx * x + cy * (y - 1)
  g = (PERM[B + 1] & 15) * 2
  const dx = G2[g], dy = G2[g + 1], d = dx * (x - 1) + dy * (y - 1)
  const k1 = b - a, k2 = c - a, k3 = a - b - c + d, uv = u * v
  sv = a + u * k1 + v * k2 + uv * k3
  sx = ax + u * (bx - ax) + v * (cx - ax) + uv * (ax - bx - cx + dx) + du * (k1 + v * k3)
  sy = ay + u * (by - ay) + v * (cy - ay) + uv * (ay - by - cy + dy) + dv * (k2 + u * k3)
}

/** Lo último que ha dado `furrow`: coseno y seno de la onda. */
let fc = 0, fs = 0
/**
 * Ondas paralelas que corren a lo largo de la pendiente: (tx, ty) es el través, unitario. Cada celda lleva la suya con su fase y entre todas se promedian: por eso
 * se juntan y se parten en vez de ir rectas de arriba abajo.
 */
function furrow(x: number, y: number, tx: number, ty: number, seed: number): void {
  const cx = Math.floor(x), cy = Math.floor(y)
  let c = 0, s = 0, all = 0
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const gx = cx + i, gy = cy + j, h = PERM[PERM[(gx + seed) & 255] + ((gy + (seed >>> 8)) & 255)], h2 = PERM[(h + 91) & 255]
    const dx = x - (gx + 0.5 + (h - 127.5) * 0.0029), dy = y - (gy + 0.5 + (h2 - 127.5) * 0.0029), far = 1 - (dx * dx + dy * dy) * 0.42
    if (far <= 0) continue
    const w = far * far * far, a = (dx * tx + dy * ty) * 6.2831853 + h * 0.0246
    c += w * Math.cos(a)
    s += w * Math.sin(a)
    all += w
  }
  c /= all
  s /= all
  // Donde las de alrededor no se ponen de acuerdo la onda se queda en nada: se le devuelve casi toda su fuerza
  const l = Math.sqrt(c * c + s * s), k = 1 / (l + 0.12)
  fc = c * k
  fs = s * k
}

const step = (lo: number, hi: number, v: number): number => {
  const t = (v - lo) / (hi - lo)
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}
let qx0 = 0, qy0 = 0
/** Dónde lee un punto el dibujo de las crestas, que va algo torcido para que no salgan rectas. */
function twist(s: Crags, x: number, y: number): void {
  qx0 = x
  qy0 = y
  if (!(s.warp > 0)) return
  let a = s.warp, f = 1 / s.warpSize
  for (let o = 0; o < 3; o++) {
    swell(x * f, y * f, s.seed + 11 + o * 37)
    qx0 += a * sv
    swell(x * f, y * f, s.seed + 23 + o * 37)
    qy0 += a * sv
    a *= 0.45
    f *= 2.1
  }
}
/** Lo mismo, para un punto suelto. */
export function twisted(s: Crags, x: number, y: number): [number, number] {
  twist(s, x, y)
  return [qx0, qy0]
}
/**
 * Bloques partidos, de −1 a 1 más o menos: el espacio en trozos, y cada uno con su cara plana, inclinada y a su altura. Donde se juntan dos hay una arista o una
 * grieta, según cómo caigan.
 */
function facets(x: number, y: number, z: number, seed: number): number {
  const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z)
  let f1 = 9, f2 = 9, h1 = 0, h2 = 0, ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const gx = cx + i, gy = cy + j, gz = cz + k, h = hashU32(gx + seed, gy, gz)
    const dx = x - gx - (h & 1023) / 1023, dy = y - gy - ((h >>> 10) & 1023) / 1023, dz = z - gz - ((h >>> 20) & 1023) / 1023, d = dx * dx + dy * dy + dz * dz
    if (d < f1) {
      f2 = f1
      h2 = h1
      bx = ax
      by = ay
      bz = az
      f1 = d
      h1 = h
      ax = dx
      ay = dy
      az = dz
    } else if (d < f2) {
      f2 = d
      h2 = h
      bx = dx
      by = dy
      bz = dz
    }
  }
  const face = (h: number, dx: number, dy: number, dz: number): number => {
    const q = Math.imul(h, 0x9e3779b1) >>> 0
    return ((h >>> 5) & 255) / 255 - 0.5 + 1.5 * (((q & 255) / 255 - 0.5) * dx + (((q >>> 8) & 255) / 255 - 0.5) * dy + (((q >>> 16) & 255) / 255 - 0.5) * dz)
  }
  const a = face(h1, ax, ay, az), near = (Math.sqrt(f2) - Math.sqrt(f1)) * 7
  return near >= 1 ? a : a + (face(h2, bx, by, bz) - a) * 0.5 * (1 - near)
}
/** Lo que sobresale cada estrato, de −1 a 1: escalones de altura desigual con el canto algo comido. */
function beds(z: number, along: number, across: number, seed: number): number {
  // Cada estrato se adelgaza, se ensancha y se corta a lo largo de la ladera
  const i = Math.floor(z), f = z - i, own = (k: number): number => (PERM[PERM[(k + seed) & 255] + ((seed >>> 8) & 255)] / 127.5 - 1) * 0.35 + 1.5 * noise3(along, across, k * 5.37 + 0.5, seed + 3)
  const here = own(i), edge = 0.22
  return f > 1 - edge ? here + (own(i + 1) - here) * step(1 - edge, 1, f) : here
}

/** Dónde caen los puntos `from` a `to`. Es una cuenta del corro (side/kernels.ts). */
export function terrainPoints(d: CragWork, from: number, to: number): void {
  const { s, xy, cell, P, snow, crack, N, plain } = d, { spans: S, starts, seed } = s
  const ridges = starts.length - 1, bedded = s.bed > 0 && s.bedSize > 0
  const hill = step(0.25, 0.35, Math.sqrt(s.tilt[0] * s.tilt[0] + s.tilt[1] * s.tilt[1]))
  for (let i = from; i < to; i++) {
    const x = xy[i * 2], y = xy[i * 2 + 1], c = cell[i]
    // ---- 1. las crestas, en un plano algo torcido
    twist(s, x, y)
    const px = qx0, py = qy0
    const floor = s.base + s.tilt[0] * x + s.tilt[1] * y
    let h = -1e9, gx = 0, gy = 0, edge = 0, teeth = 0
    for (let r = 0; r < ridges; r++) {
      let best = -1e9, bx = 0, by = 0, away = 0, bite = 0
      for (let q = starts[r] * SPAN, end = starts[r + 1] * SPAN; q < end; q += SPAN) {
        const ax = S[q], ay = S[q + 1], az = S[q + 2], ux = S[q + 3] - ax, uy = S[q + 4] - ay, uz = S[q + 5] - az, wx = px - ax, wy = py - ay
        const len2 = ux * ux + uy * uy, reach = S[q + 8], round = S[q + 9]
        let t = 0, side = 0
        if (len2 > 1e-6) {
          const len = Math.sqrt(len2)
          side = (ux * wy - uy * wx) / len
          const g = uz / len, k = side > 0 ? S[q + 6] : S[q + 7], room = k * k - g * g
          // El punto de la cresta del que viene la ladera más alta no es el más cercano, si la cresta sube
          t = ((wx * ux + wy * uy) / len + (room > 0.01 ? (Math.abs(side) * g) / Math.sqrt(room) : 0)) / len
          t = t < 0 ? 0 : t > 1 ? 1 : t
        }
        const qx = wx - ux * t, qy = wy - uy * t, far2 = qx * qx + qy * qy, soft = Math.sqrt(far2 + round * round), far = soft - round
        const lean = 0.5 + (0.5 * side) / Math.sqrt(far2 + 1), k = S[q + 7] + (S[q + 6] - S[q + 7]) * lean, eased = reach / (reach + far), end = S[q + 12] + (S[q + 11] - S[q + 12]) * lean, low = end < k ? end : k, v = az + uz * t - far * (low + (k - low) * eased)
        if (v > best) {
          best = v
          away = far
          bite = S[q + 10]
          const slope = -(low + (k - low) * eased * eased) / (soft + 1e-9)
          bx = slope * qx
          by = slope * qy
        }
      }
      // La más alta de las dos, fundidas donde se igualan
      const gap = Math.abs(h - best), m = gap < s.blend ? 1 - gap / s.blend : 0, over = best > h ? 1 - m / 2 : m / 2
      h = (best > h ? best : h) + (m * m * s.blend) / 4
      gx += (bx - gx) * over
      gy += (by - gy) * over
      edge += (away - edge) * over
      teeth += (bite - teeth) * over
    }
    {
      const gap = Math.abs(h - floor), m = gap < s.apron ? 1 - gap / s.apron : 0, over = floor > h ? 1 - m / 2 : m / 2
      h = (floor > h ? floor : h) + (m * m * s.apron) / 4
      gx += (s.tilt[0] - gx) * over
      gy += (s.tilt[1] - gy) * over
    }
    // Cuánto es ladera y cuánto es fondo de valle; un suelo inclinado también es ladera
    const rise = Math.max(step(0.15 * s.apron, 1.2 * s.apron + 1, h - floor), hill)
    // La cresta, mellada: dientes a varias escalas que se pierden ladera abajo
    if (teeth > 0) {
      let a = teeth * rise * (1 - step(teeth, 9 * teeth, edge)), f = 1 / (6 * teeth)
      for (let o = 0; o < 4 && a > 0.05 && 1 / f > 2 * c; o++) {
        swell(x * f, y * f, seed + 41 + o * 29)
        const k = sv < 0 ? -1 : 1
        h += a * (0.35 - 2.2 * sv * k)
        gx -= a * f * sx * 2.2 * k
        gy -= a * f * sy * 2.2 * k
        a *= 0.5
        f *= 2.2
      }
    }
    // ---- 2. rotura y barrancos
    // `small`: lo que sube y baja lo menudo, que una nieve honda tapa
    let small = 0
    const wavy = ridges ? rise : 1
    if (s.rough > 0 && wavy > 0) {
      // Menos junto a la cresta, que va por donde se ha dicho
      let a = s.rough * wavy * (0.3 + 0.7 * step(0, 0.35 * s.roughSize, ridges ? edge : 1e9)), f = 1 / s.roughSize
      for (let o = 0; o < 4 && 1 / f > 2 * c; o++) {
        swell(x * f, y * f, seed + 71 + o * 53)
        // Mitad crestas, mitad lomas
        const k = sv < 0 ? -1 : 1
        const up = a * (0.6 * sv + 0.35 - 0.9 * sv * k)
        h += up
        if (o > 1) small += up
        gx += a * f * sx * (0.6 - 0.9 * k)
        gy += a * f * sy * (0.6 - 0.9 * k)
        a *= 0.5
        f *= 2.03
      }
    }
    let valley = 0
    if (s.gully > 0 && rise > 0) {
      let a = s.gully * rise, size = s.gullySize, weigh = 0.5
      for (let o = 0; o < s.gullies; o++) {
        const seen = step(1.6, 3.5, size / c)
        if (seen <= 0) break
        const l = Math.sqrt(gx * gx + gy * gy) + 1e-6, tx = -gy / l, ty = gx / l, steep = step(0.12, 0.75, l)
        furrow(x / size, y / size, tx, ty, seed + 131 + o * 61)
        // Entre dos barrancos, un filo (sharp 1) o una loma (0)
        const half = Math.sqrt((1 - fc) * 0.5 + 0.004), v = fc + (1 - 2 * half - fc) * s.sharp, slope = -fs + (-fs / (2 * half) + fs) * s.sharp
        // En la misma cresta aún no hay barrancos: nacen algo más abajo
        const k = a * steep * seen * step(0, 0.8 * size, edge)
        h += k * v
        if (o > 0) small += k * v
        const lean = (s.branch * k * slope * 6.2831853) / size
        gx += lean * tx
        gy += lean * ty
        valley += weigh * steep * seen * (0.5 - 0.5 * v)
        weigh *= 0.62
        a *= s.gullyGain
        size *= 0.52
      }
    }
    let out = 0, rip = 0
    // ---- grietas del hielo
    if (s.crack > 0) {
      for (let q = 0; q < s.zones.length; q += ZONE) {
        const dx = x - s.zones[q], dy = y - s.zones[q + 1], far = Math.sqrt(dx * dx + dy * dy) / s.zones[q + 2]
        if (far >= 1.4) continue
        const where = s.zones[q + 3] * (1 - step(0.3, 1.4, far)), ux = s.zones[q + 4], uy = s.zones[q + 5], along = (x * ux + y * uy) / s.crackLong, off = (y * ux - x * uy) / s.crackSize
        swell(along * 0.7 + 3.1, off * 0.3, seed + 401 + q)
        const bow = sv
        swell(along * 0.45 - 7.7, off * 0.16, seed + 421 + q)
        const rare = sv
        swell(along, off + 0.9 * bow, seed + 411 + q)
        // Finas: donde la ola cruza el cero, y a trechos
        const thin = sv < 0 ? -sv : sv, open = (1 - step(0.02 + 0.03 * where, 0.06 + 0.06 * where, thin)) * step(0.35 - 0.75 * where, 0.6 - 0.75 * where, rare)
        if (open > rip) rip = open
      }
      out -= s.crack * rip
    }
    // ---- 3. la roca
    const l = Math.sqrt(gx * gx + gy * gy + 1), nx = -gx / l, ny = -gy / l, nz = 1 / l
    if (N !== null) {
      N[i * 3] = nx
      N[i * 3 + 1] = ny
      N[i * 3 + 2] = nz
    }
    if (plain) {
      P[i * 3] = x
      P[i * 3 + 1] = y
      P[i * 3 + 2] = h + out
      if (snow !== null) snow[i] = valley
      continue
    }
    const grade = Math.acos(nz > 1 ? 1 : nz) * 57.29578, bare = step(16, 40, grade) * rise
    let crag = 0
    if (s.rock > 0 && bare > 0) {
      let a = s.rock, size = s.rockSize
      const low = 1 / s.tall
      for (let o = 0; o < 9; o++) {
        const seen = step(1.5, 3, size / c)
        if (seen <= 0) break
        const f = 1 / size, n = noise3(x * f + 7.3 * o, y * f - 3.1 * o, h * f * (o < 2 ? low : 1.5) + 1.7 * o, seed + 211 + o * 17), m = n < 0 ? -n : n
        // Lo grande, en filos; lo fino, en bloques con grietas entre ellos
        crag += a * seen * (o < 2 ? 0.55 * n + 0.42 - 1.5 * m : 0.55 * n + 0.8 * m - 0.2) * (1 - 0.75 * s.facet)
        a *= 0.53
        size *= 0.5
      }
      a = 1.1 * s.rock * s.facet
      size = 0.8 * s.rockSize
      for (let o = 0; o < 4 && a > 0; o++) {
        const seen = step(1.5, 3, size / c)
        if (seen <= 0) break
        const f = 1 / size
        crag += a * seen * facets(x * f, y * f, h * f * low, seed + 253 + o * 23)
        a *= 0.42
        size *= 0.4
      }
    }
    if (bedded && bare > 0) {
      const z = h + s.dip[0] * x + s.dip[1] * y + s.bend * noise3(x / (9 * s.bedSize), y / (9 * s.bedSize), h / (14 * s.bedSize), seed + 307)
      let a = s.bed, size = s.bedSize
      for (let o = 0; o < 4; o++) {
        // Un estrato se ve mientras su grueso en la ladera pase de un par de triángulos
        const seen = step(1.2, 2.6, size / c)
        if (seen > 0) crag += a * seen * beds(z / size, x / (5 * size), y / (5 * size), seed + 331 + o * 19)
        a *= 0.46
        size *= 0.41
      }
    }
    crag *= bare
    // ---- 4. la nieve
    let white = 0
    if (s.snow > -1e8) {
      const f = 1 / s.patchSize, z = h + s.dip[0] * x + s.dip[1] * y, blot = noise3(x * f, y * f, z * f * 2, seed + 503), loose = blot + 0.6 * noise3(x * f * 2.3, y * f * 2.3, z * f * 6, seed + 509) + 0.35 * noise3(x * f * 5.1, y * f * 5.1, z * f * 13, seed + 521)
      let blotch = loose
      if (s.vein > 0) {
        // Hebras: las líneas donde un ruido cruza el cero son largas, finas y se juntan unas con otras, como la nieve en las repisas de una pared
        const a = noise3(x * f * 0.7 + 11, y * f * 0.7, z * f * 3.2, seed + 531), b = noise3(x * f * 1.6, y * f * 1.6 + 7, z * f * 6.6, seed + 541), e = noise3(x * f * 3.8, y * f * 3.8, z * f * 11 + 3, seed + 547)
        const web = 0.95 - 3.4 * (a < 0 ? -a : a) + 0.75 * (0.6 - 3 * (b < 0 ? -b : b)) + 0.35 * (0.5 - 2.6 * (e < 0 ? -e : e))
        blotch += (web + 0.35 * blot - loose) * s.vein
      }
      let deep = s.snow + (s.climb * (h - s.line)) / 1000 - s.shed * (grade > s.hold ? grade - s.hold : 0) + s.hollow * (valley - 0.45 + 0.9 * (1 - rise)) + s.patch * blotch
      if (s.strokes.length) {
        // A mano: con el borde comido por el mismo ruido, para que no se vea el pincel
        let vx = x - s.from[0], vy = y - s.from[1], vz = h - s.from[2]
        const l = 1 / Math.sqrt(vx * vx + vy * vy + vz * vz)
        vx *= l
        vy *= l
        vz *= l
        for (let q = 0; q < s.strokes.length; q += STROKE) {
          const T = s.strokes, ax = vx - T[q], ay = vy - T[q + 1], az = vz - T[q + 2], r = T[q + 6]
          const ux = T[q + 3] - T[q], uy = T[q + 4] - T[q + 1], uz = T[q + 5] - T[q + 2], m = ux * ux + uy * uy + uz * uz
          if (ax * ax + ay * ay + az * az > (Math.sqrt(m) + 2 * r) ** 2) continue
          let k = m > 0 ? (ax * ux + ay * uy + az * uz) / m : 0
          k = k < 0 ? 0 : k > 1 ? 1 : k
          const ex = ax - ux * k, ey = ay - uy * k, ez = az - uz * k, far = Math.sqrt(ex * ex + ey * ey + ez * ez) / r + 0.55 * blotch
          if (far < 1.25) deep += T[q + 7] * (1 - step(0.55, 1.25, far))
        }
      }
      const cap = 6 + 0.25 * s.rock, last = deep - s.patch * (blotch - 0.35 * blot)
      let lie = last > cap ? cap : last
      if (s.flute > 0 && deep > crag && (hill > 0 || grade > 12)) {
        const seen = step(1.6, 3.5, s.fluteSize / c) * step(0, 1, deep - crag)
        if (hill > 0) {
          // En un suelo inclinado, la caída es la misma en todas partes: canales de arriba abajo que se arriman, se juntan, se cortan y cambian de ancho
          const lt = 1 / Math.sqrt(s.tilt[0] * s.tilt[0] + s.tilt[1] * s.tilt[1]), d = ((x * s.tilt[0] + y * s.tilt[1]) * lt) / s.fluteSize
          let a = ((x * s.tilt[1] - y * s.tilt[0]) * lt) / s.fluteSize
          const part = noise3(a * 0.4, d * 0.17, 5.3, seed + 641), much = 0.65 + 1.4 * noise3(a * 0.16, d * 0.1, 3.1, seed + 619)
          a += 1.1 * noise3(a * 0.28, d * 0.12, 2.7, seed + 631)
          const n = noise3(a, d * 0.065, 0.5, seed + 611), w = noise3(a * 2.3, d * 0.2, 7.5, seed + 617)
          lie += s.flute * (much < 0.15 ? 0.15 : much) * (0.15 + 0.85 * step(-0.3, 0.2, part)) * seen * (0.55 - 2 * (n < 0 ? -n : n) + 0.45 * w)
        } else {
          const lg = Math.sqrt(gx * gx + gy * gy) + 1e-6
          furrow(x / s.fluteSize, y / s.fluteSize, -gy / lg, gx / lg, seed + 601)
          lie += s.flute * step(12, 28, grade) * seen * (0.7 - 1.4 * Math.sqrt((1 - fc) * 0.5 + 0.003))
        }
      }
      const t = deep - crag, soft = 0.6 + 0.5 * c, over = 2 + 1.5 * s.rock + s.flute + (small < 0 ? -small : small)
      white = 0.5 + t / (2 * soft)
      white = white < 0 ? 0 : white > 1 ? 1 : white
      // Lo irregular decide dónde hay nieve, no cómo es: ella va lisa, a su altura, y se acuña contra la roca en el borde
      if (t > 0) {
        lie -= crag + 0.85 * small * nz
        // Solo en el borde mismo no puede subir más de lo que hay: más adentro, lo irregular ya no le da forma
        const thick = t < 1.5 ? t : t + 6 * (t - 1.5), most = over > t + s.flute ? over : t + s.flute, top = thick < most ? thick : most
        crag += (s.level + (1 - s.level) * step(7, 14, t)) * step(0, 3 + 2 * c, t) * (lie < -over ? -over : lie > top ? top : lie)
      }
    }
    out += crag
    P[i * 3] = x + nx * out
    P[i * 3 + 1] = y + ny * out
    P[i * 3 + 2] = h + nz * out
    if (snow !== null) snow[i] = white
    if (crack !== null) crack[i] = rip
  }
}
