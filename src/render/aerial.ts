// El aire que hay de aquí a lo lejos: una montaña a diez kilómetros se ve más clara, más azul y con menos contraste, y en un
// valle la bruma se acumula abajo. Con el aire más fino cuanto más arriba, lo que deja pasar un tramo tiene fórmula, y un jirón de
// niebla (una campana de Gauss en las tres direcciones) también: es una cuenta por rayo, sin pasos ni azar, así que no añade ruido ni
// tiempo. No hace haces de luz ni sombras en el aire (eso es scene.fog). La misma cuenta está en src/gpu/wgsl/lights.wgsl (`aerialAlong`).

import { type AerialDef, fogDensity } from "../core/scene.ts"
import { hexToLinear } from "../tex/color.ts"
import { envOnGround, envRadiance, envSeen } from "./env.ts"
import type { EnvData } from "./types.ts"

/**
 * Posiciones: extinción por metro (3), dónde empieza a aclararse, en cuántos metros cae a un tercio, hasta dónde llega la sombra, color del aire
 * en sombra (3), tinte (3), en cuántos metros le va dando el sol y cuántos jirones. Detrás, de cada jirón: centro (3), uno partido por su tamaño (3) y espesor.
 */
export const AERIAL = 14, BANK = 7

/** Lo que necesita el trazador, o null si no hay. El color del aire es el del cielo que lo rodea: al sol, el del horizonte hacia el que se mira; a la sombra, el del cielo entero. */
export function packAerial(a: AerialDef | null, env: EnvData): Float64Array | null {
  if (!a) return null
  const banks = a.banks ?? [], A = new Float64Array(AERIAL + banks.length * BANK), s = fogDensity(a.visibility), sky = envOnGround(env)
  // Lo que más desvía el aire es el azul: longitudes de onda de los tres colores respecto al verde
  for (let c = 0; c < 3; c++) A[c] = s * Math.pow([550 / 630, 1, 550 / 465][c], a.blue)
  A[3] = a.base
  A[4] = a.height ?? 1e7
  A[5] = a.shade ? Math.max(a.shade[0], a.base) : -1e9
  hexToLinear(a.color, A, 9)
  for (let c = 0; c < 3; c++) A[6 + c] = (sky[c] / Math.PI) * A[9 + c]
  // De una altura a la otra pasa del 0 al 95 % de sol
  A[12] = a.shade ? Math.max(1, (a.shade[1] - A[5]) / 3) : 1
  A[13] = banks.length
  banks.forEach((b, i) => A.set([...b.at, ...b.size.map((v) => 2 / v), -Math.log(1 - Math.min(0.99, b.opacity))], AERIAL + i * BANK))
  return A
}

const faded = (x: number): number => -Math.expm1(-x)
/** Aire acumulado desde `base` hasta una altura, en metros del de abajo. */
const pile = (A: Float64Array, z: number): number => (z < A[3] ? z - A[3] : A[4] * faded((z - A[3]) / A[4]))
const dense = (A: Float64Array, z: number): number => (z < A[3] ? 1 : Math.exp(-(z - A[3]) / A[4]))
/** El que está al sol, acumulado desde donde acaba la sombra. */
function sunny(A: Float64Array, z: number): number {
  const u = z - A[5], H = 1 / (1 / A[4] + 1 / A[12])
  return u <= 0 ? 0 : pile(A, z) - pile(A, A[5]) - dense(A, A[5]) * H * faded(u / H)
}
/** Qué parte del aire de una altura ve el sol. */
const lit = (A: Float64Array, z: number): number => (z <= A[5] ? 0 : faded((z - A[5]) / A[12]))
/** Metros de aire de los de abajo que hay en un tramo de `t` metros que va de la altura z0 a la z1, y cuántos al sol. */
const PART = [0, 0]
function thick(A: Float64Array, z0: number, z1: number, t: number): void {
  const d = z1 - z0
  if (d > 0.05 || d < -0.05) (PART[0] = (t * (pile(A, z1) - pile(A, z0))) / d), (PART[1] = (t * (sunny(A, z1) - sunny(A, z0))) / d)
  else (PART[0] = t * dense(A, z0)), (PART[1] = PART[0] * lit(A, z0))
}

/** La función de error (Abramowitz y Stegun 7.1.27: menos de 5 diezmilésimas). */
export function erf(x: number): number {
  const a = Math.abs(x), p = 1 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108))), q = p * p
  return Math.sign(x) * (1 - 1 / (q * q))
}
const far = new Float64Array(3)
/** De un tramo del rayo: cuánto deja pasar (out[0..2]) y la luz que pone el aire por delante (out[3..5]). `open`: es el cielo lo que hay detrás, que ya lleva su aire: solo cuentan los jirones. */
export function aerialAlong(A: Float64Array, env: EnvData, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t: number, out: Float64Array, open = false): void {
  // El cielo justo encima del horizonte, hacia donde se mira
  const up = dz > 0.03 ? dz : 0.03, h = Math.sqrt((1 - up * up) / Math.max(1e-12, dx * dx + dy * dy))
  envRadiance(env, dx * h, dy * h, up, far)
  out[0] = out[1] = out[2] = 1
  out[3] = out[4] = out[5] = 0
  // En dos trozos: lo de cerca tapa a lo de lejos, y no tiene por qué darle el mismo sol
  if (!open) for (let k = 0, z0 = oz; k < 2; k++) {
    const long = (k ? 0.65 : 0.35) * t, z1 = z0 + dz * long
    thick(A, z0, z1, long)
    const w = PART[0] > 1e-9 ? PART[1] / PART[0] : 0
    for (let c = 0; c < 3; c++) {
      const T = Math.exp(-A[c] * PART[0])
      out[3 + c] += out[c] * (1 - T) * (A[6 + c] + (far[c] * A[9 + c] - A[6 + c]) * w)
      out[c] *= T
    }
    z0 = z1
  }
  for (let i = 0, o = AERIAL; i < A[13]; i++, o += BANK) {
    const px = (ox - A[o]) * A[o + 3], py = (oy - A[o + 1]) * A[o + 4], pz = (oz - A[o + 2]) * A[o + 5], qx = dx * A[o + 3], qy = dy * A[o + 4], qz = dz * A[o + 5]
    const a = Math.sqrt(qx * qx + qy * qy + qz * qz), b = (px * qx + py * qy + pz * qz) / a, off = px * px + py * py + pz * pz - b * b
    const cover = faded(A[o + 6] * Math.exp(-off / 2) * 0.5 * (erf((a * t + b) * Math.SQRT1_2) - erf(b * Math.SQRT1_2)))
    if (cover < 1e-4) continue
    // Está al sol o a la sombra según la altura por la que se le cruza, y tapa también el aire de detrás
    const w = lit(A, oz + (dz * Math.max(0, -b)) / a)
    for (let c = 0; c < 3; c++) {
      out[3 + c] += (A[6 + c] + (far[c] * A[9 + c] - A[6 + c]) * w - out[3 + c]) * cover
      out[c] *= 1 - cover
    }
  }
}

const veil = new Float64Array(6)
/** El cielo que se ve de frente desde un punto, con los jirones de niebla que haya por medio. */
export function skyFrom(A: Float64Array | null | undefined, env: EnvData, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: Float64Array): void {
  envSeen(env, dx, dy, dz, out)
  if (!A || !A[13]) return
  aerialAlong(A, env, ox, oy, oz, dx, dy, dz, 1e6, veil, true)
  for (let c = 0; c < 3; c++) out[c] = out[c] * veil[c] + veil[3 + c]
}
