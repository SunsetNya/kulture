// Lo que flota en el aire: la niebla de la escena y los objetos de humo, nube o fuego. Aquí está cuánta luz dejan pasar,
// dónde choca un rayo y en qué punto del tramo conviene mirar la luz. Lo usa el integrador; las mismas fórmulas, con los
// mismos números de muestreo, están en src/gpu/wgsl/haze.wgsl.
//
// Cada medio es independiente: cuando varios se cruzan, el choque es el del primero que choca y lo que pasa es el
// producto de lo que deja pasar cada uno. Así no hace falta saber quién se solapa con quién.

import { hashU32 } from "./sampler.ts"
import { LIGHT_STRIDE } from "./lights.ts"

/** Lo que flota en la escena, listo para trazar. Clonable; las rejillas pueden ir en memoria compartida. */
export type PackedHaze = {
  /** Niebla: [0] extinción por metro, [1] suelo, [2] techo, [3] cuánto tarda en desvanecerse por encima, [4..6] color, [7] hacia delante. */
  fog: Float64Array | null
  /** MEDIUM números por volumen (ver MED). */
  media: Float64Array
  /** Densidad de cada volumen, por capas (x más rápido): (v / 255)² de la máxima. */
  grids: Uint8Array[]
  /** De los que brillan por su calor, cuánto hay en cada celda (en centésimas) y la luz que da por metro cada calor. Sin ninguno, no está. */
  heats?: (Heat | null)[]
}
export type Heat = { readonly grid: Uint8Array; readonly ramp: Float32Array }
export const FOG_SIZE = 8
export const MEDIUM = 32
/**
 * Posiciones de un volumen: del mundo a su caja unidad (3 filas de 4), tamaño de la caja en sus metros, extinción por
 * metro donde es más denso, hacia delante, densidad media, color, luz propia donde es denso y donde es fino, y celdas.
 */
export const MED = { M: 0, SIZE: 12, SIGMA: 15, G: 16, MEAN: 17, COLOR: 18, GLOW: 21, EDGE: 24, N: 27 } as const

/** Tomas de densidad, como mucho, a lo largo de un tramo. */
const MAX_TAPS = 1024

// ---- números de muestreo: un hash con un contador, porque no se sabe de antemano cuántos hacen falta
let hp = 0, hs = 0, hk = 0
/** Prepara los números del tramo `segment` del camino. */
export function hazeSeed(pixel: number, sample: number, segment: number): void {
  hp = pixel ^ 0x6b43a9
  hs = sample
  hk = segment * 4096
}
export const hazeRandom = (): number => (hashU32(hp, hs, hk++) >>> 8) * (1 / 16777216)

/** 1 − e^−x sin perder los x pequeños. */
const faded = (x: number): number => (x < 1e-3 ? x * (1 - x / 2) : 1 - Math.exp(-x))
/** −ln(1 − x) sin perder los x pequeños. */
const unfade = (x: number): number => (x < 1e-3 ? x * (1 + x / 2) : x < 1 ? -Math.log(1 - x) : 40)

// ---- niebla: capa pareja entre el suelo y el techo y, por encima, cada vez más fina
let u0 = 0, u1 = 0, e0 = 0, e1 = 0, tu = 0, te = 0
/** Espesor óptico de la niebla en un tramo del rayo. Deja apuntadas sus dos partes: por dentro de la capa y por encima. */
function fogDepth(F: Float64Array, oz: number, dz: number, a: number, b: number): number {
  const z0 = F[1], z1 = F[2], H = F[3]
  u0 = e0 = a
  u1 = e1 = b
  if (dz < 1e-7 && dz > -1e-7) {
    if (oz < z0 || oz > z1) u1 = a
    if (oz <= z1) e1 = a
  } else {
    const ta = (z0 - oz) / dz, tb = (z1 - oz) / dz, lo = ta < tb ? ta : tb, hi = ta < tb ? tb : ta
    if (lo > u0) u0 = lo
    if (hi < u1) u1 = hi
    if (dz > 0) {
      if (tb > e0) e0 = tb
    } else if (tb < e1) e1 = tb
    if (u1 < u0) u1 = u0
    if (e1 < e0) e1 = e0
  }
  tu = F[0] * (u1 - u0)
  te = 0
  if (H > 0 && e1 > e0) {
    const s = F[0] * fogAt(F, oz + dz * (dz > 0 ? e0 : e1)), k = (dz < 0 ? -dz : dz) / H, x = k * (e1 - e0)
    te = x < 1e-3 ? s * (e1 - e0) * (1 - x / 2) : (s * (1 - Math.exp(-x))) / k
  }
  return tu + te
}
/** Densidad de la niebla a una altura, de 0 a 1. */
function fogAt(F: Float64Array, z: number): number {
  if (z < F[1]) return 0
  if (z <= F[2]) return 1
  return F[3] > 0 ? Math.exp(-(z - F[2]) / F[3]) : 0
}
/** A qué distancia lleva el rayo recorrido un espesor óptico `tau`. Va detrás de fogDepth. */
function fogReach(F: Float64Array, oz: number, dz: number, tau: number): number {
  const k = (dz < 0 ? -dz : dz) / F[3]
  if (dz >= 0) {
    if (tau < tu || !(te > 0)) {
      const t = u0 + tau / F[0]
      return t < u1 ? t : u1
    }
    const s = F[0] * fogAt(F, oz + dz * e0), t = e0 + (k * (e1 - e0) < 1e-6 ? (tau - tu) / s : unfade(((tau - tu) * k) / s) / k)
    return t < e1 ? t : e1
  }
  if (tau < te) {
    // Bajando hacia la capa: se mide desde abajo, que es donde hay densidad
    const s = F[0] * fogAt(F, oz + dz * e1), left = te - tau, t = e1 - (k * (e1 - e0) < 1e-6 ? left / s : unfade((left * k) / s) / k)
    return t > e0 ? t : e0
  }
  const t = u0 + (tau - te) / F[0]
  return t < u1 ? t : u1
}

// ---- volúmenes: una caja con su rejilla de densidad
let va = 0, vb = 0, rate = 0, qx = 0, qy = 0, qz = 0, rx = 0, ry = 0, rz = 0
/** Entra el rayo en la caja del volumen: deja el tramo que va por dentro [va, vb], el rayo en la caja y la extinción máxima por metro. */
function enter(M: Float64Array, o: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, a: number, b: number): boolean {
  qx = M[o] * ox + M[o + 1] * oy + M[o + 2] * oz + M[o + 3]
  qy = M[o + 4] * ox + M[o + 5] * oy + M[o + 6] * oz + M[o + 7]
  qz = M[o + 8] * ox + M[o + 9] * oy + M[o + 10] * oz + M[o + 11]
  rx = M[o] * dx + M[o + 1] * dy + M[o + 2] * dz
  ry = M[o + 4] * dx + M[o + 5] * dy + M[o + 6] * dz
  rz = M[o + 8] * dx + M[o + 9] * dy + M[o + 10] * dz
  va = a
  vb = b
  if (!slab(qx, rx) || !slab(qy, ry) || !slab(qz, rz)) return false
  const lx = rx * M[o + MED.SIZE], ly = ry * M[o + MED.SIZE + 1], lz = rz * M[o + MED.SIZE + 2]
  rate = M[o + MED.SIGMA] * Math.sqrt(lx * lx + ly * ly + lz * lz)
  return rate > 0
}
function slab(q: number, r: number): boolean {
  if (r < 1e-12 && r > -1e-12) return q >= 0 && q <= 1
  const i = 1 / r, a = -q * i, b = (1 - q) * i, lo = a < b ? a : b, hi = a < b ? b : a
  if (lo > va) va = lo
  if (hi < vb) vb = hi
  return vb > va
}
/** Densidad (0..1) en un punto de la caja unidad, interpolada entre las ocho celdas vecinas. */
export function gridAt(g: Uint8Array, nx: number, ny: number, nz: number, x: number, y: number, z: number): number {
  let fx = x * nx - 0.5, fy = y * ny - 0.5, fz = z * nz - 0.5
  fx = fx < 0 ? 0 : fx > nx - 1 ? nx - 1 : fx
  fy = fy < 0 ? 0 : fy > ny - 1 ? ny - 1 : fy
  fz = fz < 0 ? 0 : fz > nz - 1 ? nz - 1 : fz
  const ix = fx | 0, iy = fy | 0, iz = fz | 0
  fx -= ix
  fy -= iy
  fz -= iz
  const sx = ix < nx - 1 ? 1 : 0, sy = iy < ny - 1 ? nx : 0, sz = iz < nz - 1 ? nx * ny : 0, i = ix + nx * (iy + ny * iz)
  const a = g[i] + (g[i + sx] - g[i]) * fx, b = g[i + sy] + (g[i + sy + sx] - g[i + sy]) * fx
  const c = g[i + sz] + (g[i + sz + sx] - g[i + sz]) * fx, d = g[i + sz + sy] + (g[i + sz + sy + sx] - g[i + sz + sy]) * fx
  const e = a + (b - a) * fy, v = (e + (c + (d - c) * fy - e) * fz) * (1 / 255)
  return v * v
}
/** Densidad del volumen en el que se acaba de entrar, a una distancia del rayo. */
const tap = (H: PackedHaze, j: number, t: number): number => {
  const n = j * MEDIUM + MED.N, M = H.media
  return gridAt(H.grids[j], M[n], M[n + 1], M[n + 2], qx + rx * t, qy + ry * t, qz + rz * t)
}

/**
 * Parte de la luz que cruza un tramo sin chocar. Exacta en la niebla; en los volúmenes, una estimación que de media
 * acierta. `fog` = false: solo cuentan los volúmenes.
 */
export function hazeClear(H: PackedHaze, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, fog = true): number {
  let T = fog && H.fog ? Math.exp(-fogDepth(H.fog, oz, dz, 0, tMax)) : 1
  for (let j = 0, n = H.grids.length; j < n; j++) {
    if (T < 1e-3) return 0
    if (!enter(H.media, j * MEDIUM, ox, oy, oz, dx, dy, dz, 0, tMax)) continue
    let t = va
    for (let k = 0; k < MAX_TAPS && T >= 1e-3; k++) {
      t -= Math.log(1 - hazeRandom()) / rate
      if (t >= vb) break
      T *= 1 - tap(H, j, t)
    }
  }
  return T
}

/** Pasos con los que se mide lo que un volumen tapa del fondo. */
const COVER_STEPS = 32
/**
 * Cuánto tapa el aire lo que hay detrás de un tramo: 1 − lo que deja pasar hazeClear, pero sumando la densidad a pasos
 * iguales (empezando en un punto al azar). Los choques al azar dan un sí o no por rayo, y eso en la opacidad de la imagen
 * se queda como grano: el filtro de ruido solo limpia la luz.
 */
export function hazeCover(H: PackedHaze, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): number {
  let tau = H.fog ? fogDepth(H.fog, oz, dz, 0, tMax) : 0
  for (let j = 0, n = H.grids.length; j < n; j++) {
    if (!enter(H.media, j * MEDIUM, ox, oy, oz, dx, dy, dz, 0, tMax)) continue
    const dt = (vb - va) / COVER_STEPS, first = va + hazeRandom() * dt
    let sum = 0
    for (let k = 0; k < COVER_STEPS; k++) sum += tap(H, j, first + k * dt)
    tau += sum * dt * rate
  }
  return 1 - Math.exp(-tau)
}

/** La luz que da lo que arde a lo largo de un tramo, sin lo que tapa el humo que tiene delante. Se suma a pasos iguales, de una celda más o menos: sale sin grano. */
export const FIRE = new Float64Array(3)
export function hazeFire(H: PackedHaze, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): boolean {
  FIRE.fill(0)
  if (!H.heats) return false
  const M = H.media, n = H.grids.length
  let any = false
  for (let j = 0; j < n; j++) {
    const heat = H.heats[j], o = j * MEDIUM
    if (!heat || !enter(M, o, ox, oy, oz, dx, dy, dz, 0, tMax)) continue
    const a = va, b = vb, nx = M[o + MED.N], ny = M[o + MED.N + 1], nz = M[o + MED.N + 2], steps = Math.min(FIRE_STEPS, Math.max(8, Math.ceil((b - a) * Math.hypot(rx * nx, ry * ny, rz * nz) * 0.8))), dt = (b - a) / steps, long = Math.hypot(rx * M[o + MED.SIZE], ry * M[o + MED.SIZE + 1], rz * M[o + MED.SIZE + 2]), last = heat.ramp.length / 3 - 1, first = a + hazeRandom() * dt
    let T = a > 0 ? 1 - hazeCover(H, ox, oy, oz, dx, dy, dz, a) : 1
    for (let k = 0; k < steps && T > 1e-3; k++) {
      const t = first + k * dt
      let s = H.fog ? H.fog[0] * fogAt(H.fog, oz + dz * t) : 0
      for (let i = 0; i < n; i++) if (enter(M, i * MEDIUM, ox, oy, oz, dx, dy, dz, 0, tMax) && t >= va && t <= vb) s += rate * tap(H, i, t)
      enter(M, o, ox, oy, oz, dx, dy, dz, 0, tMax)
      // La raíz: aquí las celdas van tal cual, no en raíz como el humo
      const h = Math.sqrt(gridAt(heat.grid, nx, ny, nz, qx + rx * t, qy + ry * t, qz + rz * t)) * last, i = Math.min(last - 1, Math.floor(h)), w = h - i, out = Math.exp(-s * dt)
      if (h > 0) for (let c = 0; c < 3; c++) FIRE[c] += T * Math.sqrt(out) * dt * long * (heat.ramp[i * 3 + c] * (1 - w) + heat.ramp[i * 3 + 3 + c] * w)
      T *= out
    }
    any = true
  }
  return any && FIRE[0] + FIRE[1] + FIRE[2] > 0
}
/** Pasos, como mucho, para cruzar una llama. */
const FIRE_STEPS = 160

/** Dónde choca el rayo antes de tMax: el tramo recorrido, o −1. Deja en HIT_HAZE con qué: su color y cuánto sigue hacia delante. */
export const HIT_HAZE = new Float64Array(4)
export function hazeFlight(H: PackedHaze, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): number {
  let best = tMax, who = -2
  if (H.fog) {
    const all = fogDepth(H.fog, oz, dz, 0, tMax), tau = -Math.log(1 - hazeRandom())
    if (tau < all) {
      best = fogReach(H.fog, oz, dz, tau)
      who = -1
    }
  }
  for (let j = 0, n = H.grids.length; j < n; j++) {
    if (!enter(H.media, j * MEDIUM, ox, oy, oz, dx, dy, dz, 0, best)) continue
    let t = va
    for (let k = 0; k < MAX_TAPS; k++) {
      t -= Math.log(1 - hazeRandom()) / rate
      if (t >= vb) break
      if (hazeRandom() < tap(H, j, t)) {
        best = t
        who = j
        break
      }
    }
  }
  if (who === -2) return -1
  const from = who === -1 ? H.fog! : H.media, o = who === -1 ? 4 : who * MEDIUM + MED.COLOR
  for (let c = 0; c < 3; c++) HIT_HAZE[c] = from[o + c]
  HIT_HAZE[3] = who === -1 ? from[7] : from[who * MEDIUM + MED.G]
  return best
}

/** Qué parte de la luz que choca sale en una dirección (por estereorradián). `c`: coseno con la dirección que llevaba. */
export function phase(g: number, c: number): number {
  const q = 1 + g * g - 2 * g * c
  return (1 - g * g) / (4 * Math.PI * q * Math.sqrt(q))
}
/** Coseno de la nueva dirección tras un choque, repartido como `phase`. */
export function phaseCos(g: number, u: number): number {
  if (g < 1e-3 && g > -1e-3) return 1 - 2 * u
  const s = (1 - g * g) / (1 - g + 2 * g * u), c = (1 + g * g - s * s) / (2 * g)
  return c < -1 ? -1 : c > 1 ? 1 : c
}

/**
 * Lo que hay en un punto del rayo, por metro: en AT[0..2] la luz que desvía hacia la cámara si le llega de una
 * dirección (`c`: su coseno con el rayo) y en AT[3..5] la que da él mismo.
 */
export const AT = new Float64Array(6)
export function hazeAt(H: PackedHaze, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t: number, c: number): void {
  AT.fill(0)
  const F = H.fog
  if (F) {
    const s = F[0] * fogAt(F, oz + dz * t) * phase(F[7], c)
    AT[0] = s * F[4]
    AT[1] = s * F[5]
    AT[2] = s * F[6]
  }
  const M = H.media
  for (let j = 0, n = H.grids.length; j < n; j++) {
    const o = j * MEDIUM
    if (!enter(M, o, ox, oy, oz, dx, dy, dz, 0, 1e30) || t < va || t > vb) continue
    const d = tap(H, j, t), s = rate * d, p = s * phase(M[o + MED.G], c)
    for (let k = 0; k < 3; k++) {
      AT[k] += p * M[o + MED.COLOR + k]
      AT[3 + k] += s * (M[o + MED.EDGE + k] + (M[o + MED.GLOW + k] - M[o + MED.EDGE + k]) * d)
    }
  }
}

// ---- en qué punto del tramo mirar la luz
let c0 = 0, c1 = 0, near = 0, mid = 0, w0 = 0, w1 = 0
/**
 * Una luz con sitio vista desde un tramo [a, b] del rayo: el trozo al que puede llegar [c0, c1], por dónde pasa más
 * cerca (`mid`, a `near`) y los ángulos entre los que se ve. Devuelve cuánto ilumina el tramo, a ojo (0 = nada).
 */
function arc(L: Float64Array, i: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, a: number, b: number): number {
  const o = i * LIGHT_STRIDE, type = L[o]
  if (type === 2) return 0
  c0 = a
  c1 = b
  const vx = ox - L[o + 1], vy = oy - L[o + 2], vz = oz - L[o + 3]
  const along = vx * dx + vy * dy + vz * dz, dn = dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6], vn = vx * L[o + 4] + vy * L[o + 5] + vz * L[o + 6]
  if (type === 3 || (type === 1 && L[o + 18] > 0)) {
    // Solo lo que tiene delante
    if (dn > 1e-9) {
      if (-vn / dn > c0) c0 = -vn / dn
    } else if (dn < -1e-9) {
      if (-vn / dn < c1) c1 = -vn / dn
    } else if (!(vn > 0)) return 0
  }
  if (type === 1 && L[o + 18] > 0) {
    // Y en un foco, lo que cae dentro del cono: (v·n + t d·n)² ≥ cos² |v + t d|²
    const k = L[o + 18] * L[o + 18], A = dn * dn - k, B = vn * dn - k * along, C = vn * vn - k * (vx * vx + vy * vy + vz * vz), D = B * B - A * C
    if (A > 1e-9 || A < -1e-9) {
      if (D <= 0) {
        if (A < 0) return 0
      } else {
        const r = Math.sqrt(D), t1 = (-B - r) / A, t2 = (-B + r) / A, lo = t1 < t2 ? t1 : t2, hi = t1 < t2 ? t2 : t1
        if (A < 0) {
          if (lo > c0) c0 = lo
          if (hi < c1) c1 = hi
        } else if (dn > 0) {
          if (hi > c0) c0 = hi
        } else if (lo < c1) c1 = lo
      }
    }
  }
  if (!(c1 > c0)) return 0
  mid = -along
  const px = vx + dx * mid, py = vy + dy * mid, pz = vz + dz * mid
  near = Math.sqrt(px * px + py * py + pz * pz)
  const size = type === 3 ? 0.5 * Math.sqrt(L[o + 20] * L[o + 21]) : Math.abs(L[o + 17])
  if (near < size) near = size
  if (near < 1e-5) near = 1e-5
  w0 = Math.atan((c0 - mid) / near)
  w1 = Math.atan((c1 - mid) / near)
  const lum = 0.2126 * L[o + 13] + 0.7152 * L[o + 14] + 0.0722 * L[o + 15] + 1e-4
  return (lum * L[o + 16] * (w1 - w0)) / ((type === 3 ? Math.PI : 4 * Math.PI) * near)
}

/** Color medio de lo que se cruza en el último tramo mirado por beamPoint. */
export const TINT = new Float64Array(3)
/** Probabilidad por metro del último punto elegido por beamPoint. */
export let beamPdf = 0
/**
 * Elige un punto del tramo donde mirar la luz: unas veces según lo que se cruza y otras cerca de las lámparas, donde
 * la niebla brilla más. `far`: luz de lo que no tiene sitio (soles y entorno). Devuelve la distancia o −1 si no hay nada.
 */
export function beamPoint(H: PackedHaze, L: Float64Array, far: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, u: number, v: number): number {
  const F = H.fog, M = H.media, n = H.grids.length, nl = L.length / LIGHT_STRIDE
  // Cuánto pesa cada medio y entre qué distancias hay algo
  let total = 0, a = 1e30, b = 0, own = 0, reach = 0
  TINT.fill(0)
  if (F) {
    const w = faded(fogDepth(F, oz, dz, 0, tMax))
    if (w > 0) {
      total = w
      reach = w / F[0]
      a = tu > 0 && te > 0 ? (u0 < e0 ? u0 : e0) : tu > 0 ? u0 : e0
      b = tu > 0 && te > 0 ? (u1 > e1 ? u1 : e1) : tu > 0 ? u1 : e1
      for (let c = 0; c < 3; c++) TINT[c] = w * F[4 + c]
    }
  }
  for (let j = 0; j < n; j++) {
    const o = j * MEDIUM
    if (!enter(M, o, ox, oy, oz, dx, dy, dz, 0, tMax)) continue
    const s = rate * M[o + MED.MEAN], w = faded(s * (vb - va))
    if (!(w > 0)) continue
    total += w
    reach += w / s
    if (va < a) a = va
    if (vb > b) b = vb
    for (let c = 0; c < 3; c++) TINT[c] += w * M[o + MED.COLOR + c]
    own += (w / s) * 4 * (M[o + MED.GLOW] + M[o + MED.GLOW + 1] + M[o + MED.GLOW + 2])
  }
  if (!(total > 0)) return -1
  for (let c = 0; c < 3; c++) TINT[c] /= total
  // Lo que iluminan las lámparas con sitio, comparado con lo demás en lo que alcanza a verse del tramo
  let lamps = 0
  for (let i = 0; i < nl; i++) {
    if (L[i * LIGHT_STRIDE] === 2) {
      far += (0.2126 * L[i * LIGHT_STRIDE + 13] + 0.7152 * L[i * LIGHT_STRIDE + 14] + 0.0722 * L[i * LIGHT_STRIDE + 15]) * L[i * LIGHT_STRIDE + 16]
      continue
    }
    lamps += arc(L, i, ox, oy, oz, dx, dy, dz, a, b)
  }
  const share = lamps > 0 ? (0.9 * lamps) / (lamps + far * reach + own) : 0
  let t = -1
  if (u < share) {
    let pick = (u / share) * lamps
    for (let i = 0; i < nl; i++) {
      const w = arc(L, i, ox, oy, oz, dx, dy, dz, a, b)
      if (!(w > 0)) continue
      t = mid + near * Math.tan(w0 + v * (w1 - w0))
      t = t < c0 ? c0 : t > c1 ? c1 : t
      pick -= w
      if (pick < 0) break
    }
  } else {
    let pick = ((u - share) / (1 - share)) * total
    if (F) {
      const all = fogDepth(F, oz, dz, 0, tMax), w = faded(all)
      if (w > 0) {
        t = fogReach(F, oz, dz, unfade(v * w))
        pick -= w
      }
    }
    if (pick >= 0 || t < 0) for (let j = 0; j < n; j++) {
      const o = j * MEDIUM
      if (!enter(M, o, ox, oy, oz, dx, dy, dz, 0, tMax)) continue
      const s = rate * M[o + MED.MEAN], w = faded(s * (vb - va))
      if (!(w > 0)) continue
      t = va + unfade(v * w) / s
      t = t < vb ? t : vb
      pick -= w
      if (pick < 0) break
    }
  }
  // La probabilidad de haber caído ahí, por cualquiera de los caminos
  let p = 0
  if (share > 0) {
    for (let i = 0; i < nl; i++) {
      const w = arc(L, i, ox, oy, oz, dx, dy, dz, a, b)
      if (w > 0 && t >= c0 && t <= c1) p += (w * near) / ((w1 - w0) * (near * near + (t - mid) * (t - mid)))
    }
    p *= share / lamps
  }
  let q = 0
  if (F) {
    // Hasta aquí ha recorrido fogDepth(…, t): la niebla se elige según lo que de verdad brilla
    const s = F[0] * fogAt(F, oz + dz * t)
    if (s > 0) q += s * Math.exp(-fogDepth(F, oz, dz, 0, t))
  }
  for (let j = 0; j < n; j++) {
    const o = j * MEDIUM
    if (!enter(M, o, ox, oy, oz, dx, dy, dz, 0, tMax) || t < va || t > vb) continue
    const s = rate * M[o + MED.MEAN]
    q += s * Math.exp(-s * (t - va))
  }
  beamPdf = p + ((1 - share) * q) / total
  return beamPdf > 0 ? t : -1
}
