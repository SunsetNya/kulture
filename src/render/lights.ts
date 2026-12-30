// Las luces del documento para el trazador: empaquetarlas en un array plano, muestrearlas desde un punto
// (luz directa) y saber si un rayo que rebota las toca (para ponderar ambas formas de llegar a la luz).
// Unidades y fórmulas: la tabla de la cabecera de src/core/scene.ts.

import { hexToLinear } from "../tex/color.ts"
import { type LightInput, LS } from "./types.ts"

const PI = Math.PI
/** Números por luz. */
export const LIGHT_STRIDE = 28
// [0] tipo (0 point, 1 spot, 2 sun, 3 area) · [1..3] posición · [4..6] hacia dónde mira · [7..9] eje X · [10..12] eje Y
// [13..15] color lineal · [16] power · [17] radio (negativo: no tiene forma, pero su luz sale de un sitio así de ancho) · [18] cos exterior del foco · [19] cos interior
// [20] semiancho · [21] semialto · [22] cos del semiángulo del sol (1 = puntual) o, en las demás, 1 menos hasta dónde llega (1 = sin límite) · [23] proyecta sombra
// [24] dibujo (0 no lleva; 1 por ángulos, 2 en el cono, 3 baldosa del sol) · [25] dónde empieza su tabla · [26] columnas · [27] filas
const TYPE: Record<string, number> = { point: 0, spot: 1, sun: 2, area: 3 }

export function packLights(lights: LightInput[]): Float64Array {
  const L = new Float64Array(lights.length * LIGHT_STRIDE)
  lights.forEach(({ def, matrix: m, rgb, mask, hidden, soft }, i) => {
    const o = i * LIGHT_STRIDE
    const unit = (a: number, b: number, c: number, at: number, sign: number) => {
      const l = Math.hypot(a, b, c) || 1
      L[at] = (sign * a) / l
      L[at + 1] = (sign * b) / l
      L[at + 2] = (sign * c) / l
    }
    L[o] = TYPE[def.type] ?? 0
    L[o + 1] = m[12]
    L[o + 2] = m[13]
    L[o + 3] = m[14]
    unit(m[8], m[9], m[10], o + 4, -1) // mira hacia su −Z local
    unit(m[0], m[1], m[2], o + 7, 1)
    unit(m[4], m[5], m[6], o + 10, 1)
    if (rgb) L.set(rgb, o + 13)
    else hexToLinear(def.color, L, o + 13)
    L[o + 16] = def.power
    L[o + 17] = def.type === "point" || def.type === "spot" ? (soft ? -soft : Math.max(0, def.radius)) : 0
    const half = ((def.type === "spot" ? Math.min(179, Math.max(1, def.angle)) : 360) * PI) / 360
    L[o + 18] = def.type === "spot" ? Math.cos(half) : -2
    L[o + 19] = def.type === "spot" ? Math.cos(half * (1 - Math.min(1, Math.max(0, def.blend)))) : -1.5
    L[o + 20] = Math.max(1e-4, def.size[0] / 2)
    L[o + 21] = Math.max(1e-4, def.size[1] / 2)
    L[o + 22] = def.type === "sun" && def.angle > 0.01 ? Math.cos((Math.min(90, def.angle) * PI) / 360) : def.type !== "sun" && def.reach ? 1 - def.reach : 1
    // Si da sombra (1) y si es solo para algunos (2)
    L[o + 23] = (def.shadow ? 1 : 0) + (def.only ? 2 : 0) + ((hidden ?? 0) << 2)
    const { pattern } = def
    if (!mask || !pattern) return
    L.set([mask.kind, mask.at, mask.w, mask.h], o + 24)
    // Ni un foco ni el sol usan el tamaño de los paneles: ahí va el del dibujo
    if (def.type !== "area") L[o + 20] = L[o + 21] = Math.max(1e-6, mask.kind === 3 ? pattern.scale / 2 : pattern.scale)
    if (mask.kind === 3) L[o + 21] = (L[o + 20] * mask.h) / mask.w
    const a = (pattern.turn * PI) / 180, c = Math.cos(a), s = Math.sin(a), X = L.slice(o + 7, o + 10), Y = L.slice(o + 10, o + 13)
    for (let k = 0; k < 3; k++) (L[o + 7 + k] = c * X[k] + s * Y[k]), (L[o + 10 + k] = c * Y[k] - s * X[k])
  })
  return L
}

export const lightCount = (L: Float64Array): number => L.length / LIGHT_STRIDE
export const castsShadow = (L: Float64Array, i: number): boolean => (L[i * LIGHT_STRIDE + 23] & 1) > 0
/** ¿Es una luz solo para algunos objetos? (`only`; ellos llevan `chosen`) */
export const picky = (L: Float64Array, i: number): boolean => (L[i * LIGHT_STRIDE + 23] & 2) > 0
/** Qué clases de rayo no la ven, un bit por cada una (RAY). */
export const dimmed = (L: Float64Array, i: number): number => L[i * LIGHT_STRIDE + 23] >> 2

/** Lo que queda de una luz con tope a esta distancia de su centro: entera hasta media distancia, casi, y nada en el tope. `far2`: la distancia al cuadrado. */
function left(L: Float64Array, o: number, far2: number): number {
  const reach = L[o] === 2 ? 0 : 1 - L[o + 22]
  if (!(reach > 0)) return 1
  const q = far2 / (reach * reach), k = Math.max(0, 1 - q * q)
  return k * k
}
const TINT = new Float64Array(3)
/** Lo que llega de la luz `i` a un punto, por su tope (`reach`) y por el dibujo que lleva delante: multiplica lo que hay en `out`. false: no le llega nada. */
export function dress(L: Float64Array, M: Float32Array | undefined, i: number, px: number, py: number, pz: number, out: Float64Array): boolean {
  const o = i * LIGHT_STRIDE, kind = L[o + 24], dx = px - L[o + 1], dy = py - L[o + 2], dz = pz - L[o + 3], some = left(L, o, dx * dx + dy * dy + dz * dz)
  if (some < 1) {
    if (!some) return (out[LS.R] = out[LS.G] = out[LS.B] = 0) > 0
    out[LS.R] *= some
    out[LS.G] *= some
    out[LS.B] *= some
  }
  if (!kind || !M) return true
  const at = L[o + 25], w = L[o + 26], h = L[o + 27]
  const a = dx * L[o + 7] + dy * L[o + 8] + dz * L[o + 9], b = dx * L[o + 10] + dy * L[o + 11] + dz * L[o + 12], c = dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]
  let u: number, v: number
  if (kind === 1) {
    u = (Math.atan2(b, a) / (2 * PI)) * w
    v = (Math.acos(Math.max(-1, Math.min(1, c / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1)))) / PI) * (h - 1)
  } else if (kind === 3) {
    u = (a / (2 * L[o + 20]) + 0.5) * w - 0.5
    v = (0.5 - b / (2 * L[o + 21])) * h - 0.5
  } else {
    const wide = (Math.sqrt(Math.max(0, 1 - L[o + 18] * L[o + 18])) / Math.max(1e-3, L[o + 18])) * L[o + 20]
    if (!(c > 0)) return false
    const x = a / (c * wide), y = b / (c * wide)
    if (x < -1 || x > 1 || y < -1 || y > 1) return false
    u = (x * 0.5 + 0.5) * w - 0.5
    v = (0.5 - y * 0.5) * h - 0.5
  }
  const i0 = Math.floor(u), j0 = Math.floor(v), s = u - i0, t = v - j0, col = (x: number): number => (kind === 2 ? (x < 0 ? 0 : x > w - 1 ? w - 1 : x) : ((x % w) + w) % w), row = (y: number): number => (kind === 3 ? ((y % h) + h) % h : y < 0 ? 0 : y > h - 1 ? h - 1 : y)
  const a0 = at + row(j0) * w, a1 = at + row(j0 + 1) * w, c0 = col(i0), c1 = col(i0 + 1)
  for (let k = 0; k < 3; k++) TINT[k] = (M[(a0 + c0) * 3 + k] * (1 - s) + M[(a0 + c1) * 3 + k] * s) * (1 - t) + (M[(a1 + c0) * 3 + k] * (1 - s) + M[(a1 + c1) * 3 + k] * s) * t
  out[LS.R] *= TINT[0]
  out[LS.G] *= TINT[1]
  out[LS.B] *= TINT[2]
  return TINT[0] + TINT[1] + TINT[2] > 0
}

const spotMask = (lo: number, hi: number, c: number): number => {
  const t = (c - lo) / (hi - lo)
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}

/** Vector unitario a un ángulo dado de un eje: escribe en out[DX..DZ]. */
function cone(ax: number, ay: number, az: number, cosT: number, phi: number, out: Float64Array): void {
  const sinT = Math.sqrt(cosT < 1 ? 1 - cosT * cosT : 0)
  // Base ortonormal alrededor del eje
  let tx: number, ty: number, tz: number
  if (az > -0.99999) {
    const k = 1 / (1 + az)
    tx = 1 - ax * ax * k
    ty = -ax * ay * k
    tz = -ax
  } else {
    tx = 0
    ty = -1
    tz = 0
  }
  const bx = ay * tz - az * ty, by = az * tx - ax * tz, bz = ax * ty - ay * tx
  const c = Math.cos(phi) * sinT, s = Math.sin(phi) * sinT
  out[LS.DX] = tx * c + bx * s + ax * cosT
  out[LS.DY] = ty * c + by * s + ay * cosT
  out[LS.DZ] = tz * c + bz * s + az * cosT
}

/**
 * Muestra la luz i desde el punto p. false si no puede iluminarlo. Escribe en out (LS): dirección hacia la luz,
 * distancia, radiancia (o irradiancia perpendicular si PDF = 0, luz puntual) y pdf de ángulo sólido.
 */
export function sampleLight(L: Float64Array, i: number, px: number, py: number, pz: number, u1: number, u2: number, out: Float64Array): boolean {
  const o = i * LIGHT_STRIDE
  const type = L[o]
  if (type === 2) {
    const E = L[o + 16], cosA = L[o + 22]
    if (cosA >= 1) {
      out[LS.DX] = -L[o + 4]
      out[LS.DY] = -L[o + 5]
      out[LS.DZ] = -L[o + 6]
      out[LS.R] = L[o + 13] * E
      out[LS.G] = L[o + 14] * E
      out[LS.B] = L[o + 15] * E
      out[LS.PDF] = 0
    } else {
      cone(-L[o + 4], -L[o + 5], -L[o + 6], 1 - u1 * (1 - cosA), 2 * PI * u2, out)
      const rad = E / (PI * (1 - cosA * cosA))
      out[LS.R] = L[o + 13] * rad
      out[LS.G] = L[o + 14] * rad
      out[LS.B] = L[o + 15] * rad
      out[LS.PDF] = 1 / (2 * PI * (1 - cosA))
    }
    out[LS.DIST] = Infinity
    return true
  }
  if (type === 3) {
    const a = (2 * u1 - 1) * L[o + 20], b = (2 * u2 - 1) * L[o + 21]
    const dx = L[o + 1] + L[o + 7] * a + L[o + 10] * b - px, dy = L[o + 2] + L[o + 8] * a + L[o + 11] * b - py, dz = L[o + 3] + L[o + 9] * a + L[o + 12] * b - pz
    const d2 = dx * dx + dy * dy + dz * dz
    const dist = Math.sqrt(d2)
    if (!(dist > 1e-9)) return false
    const cosL = -(dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]) / dist
    if (!(cosL > 1e-6)) return false
    const area = 4 * L[o + 20] * L[o + 21]
    const rad = L[o + 16] / (PI * area)
    out[LS.DX] = dx / dist
    out[LS.DY] = dy / dist
    out[LS.DZ] = dz / dist
    out[LS.DIST] = dist
    out[LS.R] = L[o + 13] * rad
    out[LS.G] = L[o + 14] * rad
    out[LS.B] = L[o + 15] * rad
    out[LS.PDF] = d2 / (area * cosL)
    return true
  }
  // puntual o foco
  const dx = L[o + 1] - px, dy = L[o + 2] - py, dz = L[o + 3] - pz
  const d2 = dx * dx + dy * dy + dz * dz
  const dist = Math.sqrt(d2)
  if (!(dist > 1e-9)) return false
  const ax = dx / dist, ay = dy / dist, az = dz / dist
  const mask = type === 1 ? spotMask(L[o + 18], L[o + 19], -(ax * L[o + 4] + ay * L[o + 5] + az * L[o + 6])) : 1
  if (!(mask > 0)) return false
  const I = (L[o + 16] / (4 * PI)) * mask
  const r = L[o + 17]
  if (r < 0) {
    // Repartida por una bola de ese radio, sin forma que se vea: cada vez, desde un punto de ella
    const z = 1 - 2 * u1, s = Math.sqrt(1 - z * z > 0 ? 1 - z * z : 0), ex = dx - r * s * Math.cos(2 * PI * u2), ey = dy - r * s * Math.sin(2 * PI * u2), ez = dz - r * z, e2 = ex * ex + ey * ey + ez * ez, far = Math.sqrt(e2), E = I / (e2 + 0.1 * r * r)
    if (!(far > 1e-9)) return false
    out[LS.DX] = ex / far
    out[LS.DY] = ey / far
    out[LS.DZ] = ez / far
    out[LS.DIST] = far
    out[LS.R] = L[o + 13] * E
    out[LS.G] = L[o + 14] * E
    out[LS.B] = L[o + 15] * E
    out[LS.PDF] = 0
    return true
  }
  if (!(r > 0) || dist <= r * 1.0001) {
    out[LS.DX] = ax
    out[LS.DY] = ay
    out[LS.DZ] = az
    out[LS.DIST] = dist
    const E = I / d2
    out[LS.R] = L[o + 13] * E
    out[LS.G] = L[o + 14] * E
    out[LS.B] = L[o + 15] * E
    out[LS.PDF] = 0
    return true
  }
  // Esfera: se muestrea el cono que subtiende
  const q = (r * r) / d2
  const oneMinusCos = q / (1 + Math.sqrt(1 - q))
  const cosT = 1 - u1 * oneMinusCos
  cone(ax, ay, az, cosT, 2 * PI * u2, out)
  const disc = r * r - d2 * (1 - cosT * cosT)
  out[LS.DIST] = dist * cosT - Math.sqrt(disc > 0 ? disc : 0)
  const rad = I / (PI * r * r)
  out[LS.R] = L[o + 13] * rad
  out[LS.G] = L[o + 14] * rad
  out[LS.B] = L[o + 15] * rad
  out[LS.PDF] = 1 / (2 * PI * oneMinusCos)
  return true
}

/**
 * Para un rayo que rebota: la luz con forma (esfera o rectángulo) más cercana que toca antes de tMax, o −1.
 * Escribe en out: DIST = t, radiancia y el pdf con que sampleLight habría elegido esa dirección. d unitario.
 */
export function hitLights(L: Float64Array, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, out: Float64Array): number {
  let best = -1, bestT = tMax
  for (let i = 0, n = L.length / LIGHT_STRIDE; i < n; i++) {
    const o = i * LIGHT_STRIDE
    const type = L[o]
    if (type === 3) {
      const denom = dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]
      if (!(denom < -1e-9)) continue
      const t = ((L[o + 1] - ox) * L[o + 4] + (L[o + 2] - oy) * L[o + 5] + (L[o + 3] - oz) * L[o + 6]) / denom
      if (!(t > 1e-9 && t < bestT)) continue
      const hx = ox + dx * t - L[o + 1], hy = oy + dy * t - L[o + 2], hz = oz + dz * t - L[o + 3]
      const a = hx * L[o + 7] + hy * L[o + 8] + hz * L[o + 9], b = hx * L[o + 10] + hy * L[o + 11] + hz * L[o + 12]
      if (a < -L[o + 20] || a > L[o + 20] || b < -L[o + 21] || b > L[o + 21]) continue
      const area = 4 * L[o + 20] * L[o + 21], rad = L[o + 16] / (PI * area)
      best = i
      bestT = t
      out[LS.DIST] = t
      out[LS.R] = L[o + 13] * rad
      out[LS.G] = L[o + 14] * rad
      out[LS.B] = L[o + 15] * rad
      out[LS.PDF] = (t * t) / (area * -denom)
    } else if (type !== 2 && L[o + 17] > 0) {
      const r = L[o + 17]
      const cx = L[o + 1] - ox, cy = L[o + 2] - oy, cz = L[o + 3] - oz
      const d2 = cx * cx + cy * cy + cz * cz
      if (d2 <= r * r * 1.0002) continue
      const b = cx * dx + cy * dy + cz * dz
      const disc = b * b - d2 + r * r
      if (!(disc > 0) || !(b > 0)) continue
      const t = b - Math.sqrt(disc)
      if (!(t > 1e-9 && t < bestT)) continue
      const dist = Math.sqrt(d2)
      const mask = type === 1 ? spotMask(L[o + 18], L[o + 19], -(cx * L[o + 4] + cy * L[o + 5] + cz * L[o + 6]) / dist) : 1
      if (!(mask > 0)) continue
      const q = (r * r) / d2
      const rad = ((L[o + 16] / (4 * PI)) * mask) / (PI * r * r)
      best = i
      bestT = t
      out[LS.DIST] = t
      out[LS.R] = L[o + 13] * rad
      out[LS.G] = L[o + 14] * rad
      out[LS.B] = L[o + 15] * rad
      out[LS.PDF] = 1 / (2 * PI * (q / (1 + Math.sqrt(1 - q))))
    }
  }
  return best
}

/**
 * Para un rayo que escapa de la escena: suma en out[R..B] la radiancia de los soles con tamaño angular que cubren
 * esa dirección y devuelve el pdf con que se habría muestreado (0 si ninguno). `pick[i]` es la probabilidad con
 * que se eligió la luz i en el punto anterior.
 */
export function sunsRadiance(L: Float64Array, dx: number, dy: number, dz: number, pick: Float64Array | null, out: Float64Array, M?: Float32Array, px = 0, py = 0, pz = 0): number {
  let pdf = 0, r = 0, g = 0, b = 0
  for (let i = 0, n = L.length / LIGHT_STRIDE; i < n; i++) {
    const o = i * LIGHT_STRIDE
    if (L[o] !== 2 || L[o + 22] >= 1) continue
    const cosA = L[o + 22]
    if (-(dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]) < cosA) continue
    const rad = L[o + 16] / (PI * (1 - cosA * cosA))
    out[LS.R] = L[o + 13] * rad
    out[LS.G] = L[o + 14] * rad
    out[LS.B] = L[o + 15] * rad
    dress(L, M, i, px, py, pz, out)
    r += out[LS.R]
    g += out[LS.G]
    b += out[LS.B]
    pdf += (pick ? pick[i] : 1) / (2 * PI * (1 - cosA))
  }
  out[LS.R] = r
  out[LS.G] = g
  out[LS.B] = b
  return pdf
}

/** Aporte aproximado, sin oclusión, de la luz i en p: sirve para elegir una luz con probabilidad proporcional. */
export function lightWeight(L: Float64Array, i: number, px: number, py: number, pz: number): number {
  const o = i * LIGHT_STRIDE
  const lum = 0.2126 * L[o + 13] + 0.7152 * L[o + 14] + 0.0722 * L[o + 15] + 1e-4
  const type = L[o]
  if (type === 2) return lum * L[o + 16]
  const dx = L[o + 1] - px, dy = L[o + 2] - py, dz = L[o + 3] - pz
  const d2 = dx * dx + dy * dy + dz * dz + 1e-12, some = left(L, o, d2)
  if (!some) return 0
  if (type === 3) {
    const cosL = -(dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]) / Math.sqrt(d2)
    if (!(cosL > 0)) return 0
    // Cerca del panel la caída no es 1/d²: se acota con su tamaño
    const area = 4 * L[o + 20] * L[o + 21]
    return (some * lum * L[o + 16] * (cosL + 0.1)) / (PI * (d2 + area))
  }
  let mask = 1
  if (type === 1) {
    mask = spotMask(L[o + 18], L[o + 19], -(dx * L[o + 4] + dy * L[o + 5] + dz * L[o + 6]) / Math.sqrt(d2))
    // Con radio, puntos justo fuera del cono aún ven parte de la esfera: nunca peso 0 si la máscara puede valer
    if (!(mask > 0)) return 0
  }
  return (some * lum * L[o + 16] * mask) / (4 * PI * (L[o + 17] < 0 ? d2 + L[o + 17] * L[o + 17] : d2))
}
