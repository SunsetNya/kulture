// Las curvas del revelado: de luz lineal ya expuesta a color de pantalla. Las fórmulas son copia de las de three.js (el
// visor), para que visor y render coincidan. `toneMap` es la exacta; `makeToner` hace lo mismo con tablas, muchas veces
// más rápido, y le añade los retoques de cámara (calidez, saturación, contraste).

import type { Tone } from "../core/scene.ts"

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/**
 * AgX entera, como la hace Blender (el método es de T. Sobotka y E. Chow; comprobada aquí contra sus números: 0,4 niveles de 255 de media). La del visor web, que se
 * usaba antes, se salta dos cosas, y por eso apagaba los colores puros: que cada color conserve casi todo su tono, y que lo que no cabe en la pantalla se
 * traiga dentro sin que cambie lo que brilla.
 */
const STOPS = 16.5, UNDER = 10, PIVOT = UNDER / STOPS, KNEE = 0.18 ** (1 / 2.4), SLOPE = 2.4
const bend = (X: number, Y: number): number => ((SLOPE * X) ** -1.5 * ((SLOPE * (X / Y)) ** 1.5 - 1)) ** (-1 / 1.5), TOE = -bend(PIVOT, KNEE), SHOULDER = bend(1 - PIVOT, 1 - KNEE)
/** La curva: de pasos de luz repartidos de 0 a 1 (diez por debajo del gris medio y seis y medio por encima) a luz de pantalla. */
const film = (x: number): number => { const k = x < PIVOT ? TOE : SHOULDER, t = (SLOPE * (x - PIVOT)) / k, v = (k * t) / (1 + t ** 1.5) ** (1 / 1.5) + KNEE; return v > 0 ? v ** 2.4 : 0 }
/** El paso de 0 a 1 de una luz, con más o menos contraste alrededor del gris medio. */
const stopOf = (v: number, contrast: number): number => { const x = PIVOT + (Math.log2((v < 1e-10 ? 1e-10 : v) / 0.18) / STOPS) * contrast; return x < 0 ? 0 : x > 1 ? 1 : x }
/** De la luz de la escena (Rec. 709) a los primarios con los que trabaja AgX, y de lo formado a Rec. 2020: las matrices, ya multiplicadas. */
const A = [0.856627153315983, 0.0951212405381588, 0.0482516061458583, 0.137318972929847, 0.761241990602591, 0.101439036467562, 0.11189821299995, 0.0767994186031903, 0.811302368396859]
const B = [0.6274, 0.3293, 0.0433, 0.0691, 0.9195, 0.0113, 0.0164, 0.088, 0.8956]
const INTO = Array.from({ length: 9 }, (_, i) => A[i - (i % 3)] * B[i % 3] + A[i - (i % 3) + 1] * B[3 + (i % 3)] + A[i - (i % 3) + 2] * B[6 + (i % 3)])
const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = INTO
/** Trae adentro un color con algún canal negativo: se aclara lo justo y se oscurece hasta que brille lo mismo. Ahí mismo, en `c`. */
function inside(c: Float64Array | number[], wr: number, wg: number, wb: number): void {
  const [r, g, b] = c, lo = r < g ? (r < b ? r : b) : g < b ? g : b
  if (lo >= 0) return
  const hi = r > g ? (r > b ? r : b) : g > b ? g : b, wide = hi - lo, y = wr * r + wg * g + wb * b, was = wide - (hi - y) + y, now = wide - (hi - y) + y - lo, k = now > was && now > 0 ? was / now : 1
  c[0] = (r - lo) * k
  c[1] = (g - lo) * k
  c[2] = (b - lo) * k
}
const held = new Float64Array(3)
/** De los tres canales ya formados (`f`), y los que tenían antes (`p`), a la pantalla. */
function formed(pr: number, pg: number, pb: number, fr: number, fg: number, fb: number, out: Float64Array): void {
  // El tono de un color es dónde cae su canal de en medio entre los otros dos. La curva lo corre; aquí se queda a cuatro décimas de camino
  const ph = pr > pg ? (pr > pb ? pr : pb) : pg > pb ? pg : pb, pl = pr < pg ? (pr < pb ? pr : pb) : pg < pb ? pg : pb, wide = ph - pl
  if (wide > 1e-9 * ph) {
    const fh = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb, fl = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb, span = fh - fl
    if (span > 1e-12) {
      // El mayor y el menor se quedan donde están (0,6 · 1 + 0,4 · 1, y 0): solo se mueve el de en medio
      const k = (0.6 * span) / wide
      fr = fl + 0.4 * (fr - fl) + k * (pr - pl)
      fg = fl + 0.4 * (fg - fl) + k * (pg - pl)
      fb = fl + 0.4 * (fb - fl) + k * (pb - pl)
    }
  }
  held[0] = 1.1271005818144368 * fr - 0.11060664309660323 * fg - 0.016493938717834573 * fb
  held[1] = -0.1413297634984383 * fr + 1.157823702216272 * fg - 0.016493938717834257 * fb
  held[2] = -0.14132976349843826 * fr - 0.11060664309660294 * fg + 1.2519364065950405 * fb
  inside(held, 0.2627, 0.678, 0.0593)
  const [r, g, b] = held
  held[0] = 1.6605 * r - 0.5876 * g - 0.0728 * b
  held[1] = -0.1246 * r + 1.1329 * g - 0.0083 * b
  held[2] = -0.0182 * r - 0.1006 * g + 1.1187 * b
  inside(held, 0.2126, 0.7152, 0.0722)
  for (let i = 0; i < 3; i++) out[i] = held[i] <= 0 ? 0 : held[i] >= 1 ? 1 : held[i]
}

/**
 * Curva de tono. Entrada: color lineal ya expuesto. Salida: lineal 0..1, lista para pasar a sRGB.
 * "agx" = la de Blender: las luces altas se apagan hacia el blanco como en una película.
 * "neutral" = Khronos PBR Neutral (respeta el color hasta 0.76 y comprime las luces altas).
 * "filmic" = ACES de Hill, con el ×1/0.6 que le pone three.
 */
export function toneMap(mode: Tone, r: number, g: number, b: number, out: Float64Array, contrast = 1): void {
  if (mode === "agx") {
    const x = stopOf(m0 * r + m1 * g + m2 * b, contrast), y = stopOf(m3 * r + m4 * g + m5 * b, contrast), z = stopOf(m6 * r + m7 * g + m8 * b, contrast)
    return formed(2 ** (STOPS * x), 2 ** (STOPS * y), 2 ** (STOPS * z), film(x), film(y), film(z), out)
  } else {
    if (contrast !== 1) {
      r = r > 0 ? 0.18 * Math.pow(r / 0.18, contrast) : 0
      g = g > 0 ? 0.18 * Math.pow(g / 0.18, contrast) : 0
      b = b > 0 ? 0.18 * Math.pow(b / 0.18, contrast) : 0
    }
    if (mode === "neutral") {
      const start = 0.8 - 0.04, desat = 0.15
      const x = r < g ? (r < b ? r : b) : g < b ? g : b
      const offset = x < 0.08 ? x - 6.25 * x * x : 0.04
      r -= offset
      g -= offset
      b -= offset
      const peak = r > g ? (r > b ? r : b) : g > b ? g : b
      if (peak >= start) {
        const d = 1 - start
        const newPeak = 1 - (d * d) / (peak + d - start)
        const k = newPeak / peak
        r *= k
        g *= k
        b *= k
        const t = 1 - 1 / (desat * (peak - newPeak) + 1)
        r += (newPeak - r) * t
        g += (newPeak - g) * t
        b += (newPeak - b) * t
      }
    } else {
      r /= 0.6
      g /= 0.6
      b /= 0.6
      const ir = 0.59719 * r + 0.35458 * g + 0.04823 * b, ig = 0.076 * r + 0.90834 * g + 0.01566 * b, ib = 0.0284 * r + 0.13383 * g + 0.83777 * b
      const fr = hill(ir), fg = hill(ig), fb = hill(ib)
      r = 1.60475 * fr - 0.53108 * fg - 0.07367 * fb
      g = -0.10208 * fr + 1.10813 * fg - 0.00605 * fb
      b = -0.00327 * fr - 0.07276 * fg + 1.07602 * fb
    }
  }
  out[0] = r <= 0 ? 0 : r >= 1 ? 1 : r
  out[1] = g <= 0 ? 0 : g >= 1 ? 1 : g
  out[2] = b <= 0 ? 0 : b >= 1 ? 1 : b
}
const hill = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)

/** Color de un cuerpo caliente (una bombilla, el sol) a esa temperatura, lineal y con luminancia 1. */
export function blackbody(kelvin: number): [number, number, number] {
  // Curva de Planck en el diagrama uv (aproximación de Krystek, 1000–15000 K)
  const T = kelvin < 1000 ? 1000 : kelvin > 15000 ? 15000 : kelvin
  const u = (0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1 + 8.42420235e-4 * T + 7.08145163e-7 * T * T)
  const v = (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1 - 2.89741816e-5 * T + 1.61456053e-7 * T * T)
  const d = 2 * u - 8 * v + 4, x = (3 * u) / d, y = (2 * v) / d
  const X = x / y, Z = (1 - x - y) / y
  const c: [number, number, number] = [3.2404542 * X - 1.5371385 - 0.4985314 * Z, -0.969266 * X + 1.8760108 + 0.041556 * Z, 0.0556434 * X - 0.2040259 + 1.0572252 * Z]
  const m = c.map((q) => (q < 0 ? 0 : q)) as [number, number, number], l = lum(m[0], m[1], m[2])
  return [m[0] / l, m[1] / l, m[2] / l]
}

/** Cuánto multiplica cada canal un ajuste de calidez (−1 = luz de sombra azulada, 1 = luz de atardecer) y de tinte (−1 = verde, 1 = magenta). */
export function whiteBalance(warmth: number, tint = 0): [number, number, number] {
  if (tint) {
    const [r, g, b] = whiteBalance(warmth), k = Math.pow(2, 0.2 * tint)
    return [r * k, (g / k) / k, b * k]
  }
  if (!warmth) return [1, 1, 1]
  const a = blackbody(6500), b = blackbody(6500 * Math.pow(2, -0.75 * warmth))
  return [b[0] / a[0], b[1] / a[1], b[2] / a[2]]
}

// ------------------------------------------------------------------ versión rápida

const ENC = 4096
/** Lineal → sRGB × 255, en pasos iguales de la raíz: donde la curva es empinada hay más puntos. */
const encTable = Float32Array.from({ length: ENC + 2 }, (_, i) => {
  const v = Math.min(1, (i / ENC) * (i / ENC))
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
})
/** Lineal 0..1 → sRGB 0..255 (sin redondear). */
export const encode255 = (v: number): number => (v >= 1 ? 255 : v > 0 ? encTable[(Math.sqrt(v) * ENC + 0.5) | 0] : 0)

/** Lo mismo en 16 bits, ya redondeado. */
export const encode65535 = (v: number): number => (v >= 1 ? 65535 : v > 0 ? (65535 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) + 0.5) | 0 : 0)

const bitsF = new Float32Array(1), bitsI = new Int32Array(bitsF.buffer)
// Los bits de un número en coma flotante son casi su logaritmo: sirven de índice de tabla (2048 pasos por cada ×2)
const SHIFT = 12
const LOW = Math.pow(2, -13), HIGH = Math.pow(2, 8)
bitsF[0] = LOW
const BASE = bitsI[0] >> SHIFT
bitsF[0] = HIGH
const LOGS = (bitsI[0] >> SHIFT) - BASE

export type Look = { contrast: number; saturation: number; warmth: number; tint?: number; faded?: number; lift?: number; vivid?: number }
export type Toner = (r: number, g: number, b: number, out: Float64Array) => void

/** De serie, AgX lleva el acabado «contraste medio-alto» de Blender (2 niveles de 255 de diferencia con el suyo): sin él, los materiales se ven algo apagados. */
export const AGX_CONTRAST = 1.2

/** Revelador para unos ajustes: luz lineal → color de pantalla lineal 0..1. `gain` = 2^EV. `exact`: sin tablas, para guardar en 16 bits. */
export function makeToner(mode: Tone, gain: number, look: Look = { contrast: 1, saturation: 1, warmth: 0 }, exact = false): Toner {
  const k = look.faded ?? 0
  if (!(k > 0)) return curveOf(mode, gain, look, exact)
  // Como en una película, lo oscuro va perdiendo color: cuanto menos brilla en pantalla, más
  const curve = curveOf(mode, gain, look, exact)
  return (r, g, b, out) => {
    curve(r, g, b, out)
    const l = lum(out[0], out[1], out[2]), q = 1 - k * Math.exp(-l / FADED)
    for (let i = 0; i < 3; i++) out[i] = l + (out[i] - l) * q
  }
}
/** Hasta dónde se nota `faded`: a esta luz de pantalla (lineal) queda un tercio de lo que quita en el negro. */
export const FADED = 0.2
/** Cuánto tiene de color puro: 0 si en el canal que menos queda algo de luz, 1 si no queda nada. */
const pure = (r: number, g: number, b: number): number => {
  const hi = r > g ? (r > b ? r : b) : g > b ? g : b, lo = r < g ? (r < b ? r : b) : g < b ? g : b, t = hi > 0 ? (0.15 - lo / hi) / 0.15 : 0
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}
function curveOf(mode: Tone, gain: number, look: Look, exact: boolean): Toner {
  const w = whiteBalance(look.warmth, look.tint), kr = gain * w[0], kg = gain * w[1], kb = gain * w[2]
  const sat = look.saturation, contrast = look.contrast * (mode === "agx" ? AGX_CONTRAST : 1)
  // Lo que se esparce en el objetivo no tiene color: se suma después de los retoques
  const lift = look.lift ?? 0
  const adjust = sat !== 1, spare = (1 - sat) * (look.vivid ?? 0)
  if (mode !== "agx" || exact) {
    return (r, g, b, out) => {
      r *= kr
      g *= kg
      b *= kb
      if (adjust) {
        const l = lum(r, g, b), q = spare ? sat + spare * pure(r, g, b) : sat
        r = l + q * (r - l)
        g = l + q * (g - l)
        b = l + q * (b - l)
      }
      toneMap(mode, r + lift, g + lift, b + lift, out, contrast)
    }
  }
  // Lo que da la curva para cada luz, y esa luz con su contraste: lo que hace falta de cada canal
  const curve = new Float32Array(LOGS + 2), bright = new Float32Array(LOGS + 2)
  for (let i = 0; i < curve.length; i++) {
    bitsI[0] = ((BASE + i) << SHIFT) + (1 << (SHIFT - 1))
    const x = stopOf(i === 0 ? 0 : bitsF[0], contrast)
    curve[i] = film(x)
    bright[i] = 2 ** (STOPS * x)
  }
  const at = (v: number): number => {
    if (!(v > LOW)) return 0
    bitsF[0] = v
    const i = (bitsI[0] >> SHIFT) - BASE
    return i > LOGS ? LOGS : i
  }
  return (r, g, b, out) => {
    r *= kr
    g *= kg
    b *= kb
    if (adjust) {
      const l = lum(r, g, b), q = spare ? sat + spare * pure(r, g, b) : sat
      r = l + q * (r - l)
      g = l + q * (g - l)
      b = l + q * (b - l)
    }
    if (lift) (r += lift), (g += lift), (b += lift)
    const x = at(m0 * r + m1 * g + m2 * b), y = at(m3 * r + m4 * g + m5 * b), z = at(m6 * r + m7 * g + m8 * b)
    formed(bright[x], bright[y], bright[z], curve[x], curve[y], curve[z], out)
  }
}

/** El camino de vuelta: qué luz hay que darle a esa curva para que en pantalla salga ese color (en luz lineal, de 0 a 1). */
export function untone(tone: Toner, want: ArrayLike<number>): [number, number, number] {
  const goal = [0, 1, 2].map((i) => Math.log(Math.min(0.97, Math.max(5e-4, want[i])))), v = [...goal], out = new Float64Array(3)
  const miss = (q: number[]): number[] => {
    tone(Math.exp(q[0]), Math.exp(q[1]), Math.exp(q[2]), out)
    return goal.map((g, i) => Math.log(Math.max(1e-5, out[i])) - g)
  }
  for (let turn = 0; turn < 40; turn++) {
    const r = miss(v)
    if (Math.max(...r.map(Math.abs)) < 1e-4) break
    const J = [0, 1, 2].map((k) => {
      const q = [...v]
      q[k] += 1e-3
      return miss(q).map((x, i) => (x - r[i]) / 1e-3)
    }), [a, b, c] = J, det = (p: number[], q: number[], s: number[]): number => p[0] * (q[1] * s[2] - q[2] * s[1]) - q[0] * (p[1] * s[2] - p[2] * s[1]) + s[0] * (p[1] * q[2] - p[2] * q[1]), D = det(a, b, c)
    if (Math.abs(D) < 1e-12) break
    const step = [det(r, b, c) / D, det(a, r, c) / D, det(a, b, r) / D], big = Math.max(1, ...step.map((s) => Math.abs(s)))
    for (let k = 0; k < 3; k++) v[k] = Math.min(8, Math.max(-14, v[k] - step[k] / big))
  }
  return v.map(Math.exp) as [number, number, number]
}
