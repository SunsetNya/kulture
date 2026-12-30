// El cielo de noche: estrellas de verdad en cantidad y en brillo (pocas vivas, muchísimas apenas), la Vía Láctea y la luna con sus mares y su fase. Solo es para lo que
// se mira de frente o en un espejo, como las nubes finas: lo que alumbra de noche es la luna, que va aparte, como un sol flojo (sky.ts).
// La gemela para la tarjeta es `nightSky`, en src/gpu/wgsl/lights.wgsl.

import { hashU32, noise3 } from "../tex/noise.ts"

/** Luna: dónde está, cuánta cara tiene iluminada (1 llena, 0.5 media, 0 nueva; en negativo, la otra media), lo que mide en grados y cuánta luz da. */
export type Moon = { readonly elevation: number; readonly azimuth: number; readonly phase: number; readonly size: number; readonly light: number }
export type Night = { readonly stars: number; readonly moon?: Moon }
export const DEFAULT_MOON: Moon = { elevation: 35, azimuth: 140, phase: 1, size: 0.53, light: 0.05 }
/** Lo que lee quien pinta: [0] fuerza de las estrellas, [1] radio de la luna (0, no hay), [2] su brillo, [3..5] hacia dónde está, [6..8] de dónde le da el sol, [9..11] su derecha. */
export const NIGHT = 12

const PI = Math.PI
const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** `up`: la altura del sol. De día no se ven; van saliendo desde que se pone. */
export function packNight({ stars, moon }: Night, up: number, toward: (azimuth: number, elevation: number) => [number, number, number]): Float32Array {
  const out = new Float32Array(NIGHT)
  out[0] = stars * smooth(-4, -13, up)
  if (!moon) return out
  const m = toward(moon.azimuth, moon.elevation), l = Math.hypot(m[0], m[1]) || 1, right = [-m[1] / l, m[0] / l, 0], lit = Math.min(1, Math.abs(moon.phase)), a = Math.acos(2 * lit - 1), side = moon.phase < 0 ? -1 : 1
  // El sol le da de frente si está llena, y de lado según va menguando: siempre algo desde abajo, que es donde está de noche
  const down = [m[2] * right[1], -m[2] * right[0], right[0] * m[1] - right[1] * m[0]], tilt = 0.35, c = [0, 1, 2].map((k) => side * right[k] * Math.cos(tilt) + down[k] * Math.sin(tilt))
  out.set([(moon.size * PI) / 360, 2.2, ...m, ...[0, 1, 2].map((k) => -m[k] * Math.cos(a) + c[k] * Math.sin(a)), ...right], 1)
  return out
}

const LAYERS = [[24, 0.1, 2.4], [74, 0.11, 0.6], [190, 0.13, 0.17]] as const
/** Hacia dónde está el plano de la galaxia. */
const POLE = [0.52, -0.38, 0.765] as const
const unit = (h: number): number => (h >>> 8) / 16777216

/** Suma a `out` lo que se ve de noche en una dirección. `px`: lo que mide un píxel, en radianes; `clear`: lo que dejan ver las nubes. */
export function nightSky(N: ArrayLike<number>, x: number, y: number, z: number, px: number, clear: number, out: Float64Array, o = 0): void {
  if (z <= 0 || !(clear > 0)) return
  const thin = clear * smooth(0, 0.3, z)
  let hidden = 0
  if (N[1] > 0) {
    const ex = x - N[3], ey = y - N[4], ez = z - N[5], d = Math.sqrt(ex * ex + ey * ey + ez * ez), R = N[1], edge = Math.max(px * 0.5, R * 0.01)
    if (d < R + edge) {
      // El disco, visto como la bola que es
      const ux = N[4] * N[11] - N[5] * N[10], uy = N[5] * N[9] - N[3] * N[11], uz = N[3] * N[10] - N[4] * N[9], a = (ex * N[9] + ey * N[10] + ez * N[11]) / R, b = (ex * ux + ey * uy + ez * uz) / R, h = Math.sqrt(Math.max(0, 1 - a * a - b * b))
      const nx = N[9] * a + ux * b - N[3] * h, ny = N[10] * a + uy * b - N[4] * h, nz = N[11] * a + uz * b - N[5] * h
      const sea = smooth(-0.12, 0.3, noise3(a * 1.6 + 3.1, b * 1.6 + 1.7, h * 1.6, 5) + 0.45 * noise3(a * 4.1, b * 4.1 + 2.2, h * 4.1, 9)), rough = noise3(a * 13, b * 13, h * 13, 3), spot = Math.hypot(a + 0.12, b + 0.68)
      const tone = (0.42 + 0.58 * sea + 0.09 * rough) * (1 + 0.5 * Math.exp(-spot * spot * 60)) + 0.13 * Math.exp(-spot * 3.2) * Math.max(0, noise3(Math.atan2(b + 0.68, a + 0.12) * 4, 0.5, 0.5, 21)) * 2
      const lit = nx * N[6] + ny * N[7] + nz * N[8], k = N[2] * clear * smooth(0, 0.06, z) * tone * (lit > 0 ? Math.pow(lit, 0.45) : 0) + 0.004
      hidden = Math.min(1, (R + edge - d) / (2 * edge))
      out[o] += k * hidden
      out[o + 1] += k * 0.97 * hidden
      out[o + 2] += k * 0.9 * hidden
    }
  }
  const force = N[0] * thin * (1 - hidden)
  if (!(force > 0)) return
  // Hacia el plano de la galaxia hay más, y un velo de las que no se distinguen, partido por el polvo
  const off = x * POLE[0] + y * POLE[1] + z * POLE[2], belt = Math.exp(-(off * off) / 0.035)
  if (belt > 0.004) {
    const many = (k: number, s: number): number => noise3(x * k, y * k, z * k, s) + 0.55 * noise3(x * k * 2.3, y * k * 2.3, z * k * 2.3, s + 1) + 0.32 * noise3(x * k * 5.1, y * k * 5.1, z * k * 5.1, s + 2) + 0.2 * noise3(x * k * 11, y * k * 11, z * k * 11, s + 3)
    const w = off + 0.05 * noise3(x * 3, y * 3, z * 3, 51), cloud = Math.max(0, 0.55 + 0.75 * many(3.2, 41)), dust = smooth(-0.1, 0.5, many(4.6, 61)) * Math.exp(-(w * w) / 0.0045), core = Math.exp(-(w * w) / 0.009), haze = 0.0065 * force * (0.45 * belt + 0.9 * core) * cloud * (1 - 0.92 * dust)
    out[o] += haze * (0.9 + 0.25 * core)
    out[o + 1] += haze * 0.95
    out[o + 2] += haze * (1.12 - 0.2 * core)
  }
  // Cada una en su casilla de un cubo: así están repartidas por igual y solo hay que mirar una por capa
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z), f = az >= ax && az >= ay ? 0 : ax >= ay ? (x > 0 ? 1 : 2) : y > 0 ? 3 : 4, big = f === 0 ? az : f < 3 ? ax : ay
  const p = (f === 0 ? x : f < 3 ? y : x) / big, q = (f === 0 ? y : z) / big, u = Math.atan(p) * (4 / PI), v = Math.atan(q) * (4 / PI)
  for (let l = 0; l < 3; l++) {
    const [n, some, glow] = LAYERS[l], i = Math.floor((u * 0.5 + 0.5) * n), j = Math.floor((v * 0.5 + 0.5) * n), h = hashU32(i + 512 * f, j, 77 + l), r = unit(h)
    if (r > some * (l ? 0.6 + 0.8 * belt : 1)) continue
    const h2 = hashU32(h, 5, 1), h3 = hashU32(h, 9, 2), su = Math.tan((((i + 0.22 + 0.56 * unit(h2)) / n) * 2 - 1) * (PI / 4)), sv = Math.tan((((j + 0.22 + 0.56 * unit(h3)) / n) * 2 - 1) * (PI / 4)), s = 1 / Math.sqrt(1 + su * su + sv * sv)
    const m = unit(hashU32(h, 3, 3)), bright = glow * (0.1 + 0.9 * m ** 5), R = Math.max(0.00042 * (1 + 0.8 * m * (l ? 0 : 1)), px * 0.62)
    const dx = (p - su) * s, dy = (q - sv) * s, d2 = (dx * dx + dy * dy) / (R * R)
    if (d2 > 6) continue
    // Más fina que un píxel, se ve más ancha y más floja: la misma luz
    const k = force * bright * Math.exp(-d2) * Math.min(1, (0.00055 / R) ** 2 * 1.6), t = unit(hashU32(h, 7, 4)), warm = t < 0.28 ? 1 - t / 0.28 : 0, cold = t > 0.55 ? (t - 0.55) / 0.45 : 0
    out[o] += k * (1 - 0.38 * cold)
    out[o + 1] += k * (1 - 0.3 * warm - 0.16 * cold)
    out[o + 2] += k * (1 - 0.62 * warm)
  }
}
