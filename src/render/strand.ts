// Una hebra de pelo, vista por la luz (Chiang y otros, «A Practical and Controllable Hair and Fur Model», 2016; las cuentas, como en PBRT). No es una
// superficie: es un cilindro de queratina con escamas inclinadas. Parte de la luz rebota en él, sin color (R, el brillo blanco); parte lo atraviesa y
// sale teñida por el otro lado (TT: el pelo a contraluz, encendido); parte rebota dentro y vuelve (TRT, el segundo brillo, del color del pelo).
//
// Marco local: `y` va por la hebra y `z` mira a quien mira. Una hebra es más fina que un píxel, así que por dónde de su ancho entra el rayo (`off`, de −1 a
// 1) va a suertes: la media es la de la hebra entera. El color es el que tendría una melena, con la luz ya rebotada de hebra en hebra.

import { fresnel } from "./fresnel.ts"

const TS = [0.04361939, 0.08715574, 0.17364818], TC = [0.99904822, 0.9961947, 0.98480775], PI = Math.PI
const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b

function besselLog(x: number): number {
  if (x > 12) return x + 0.5 * (-Math.log(2 * PI) - Math.log(x) + 1 / (8 * x))
  const q = x * x * 0.25
  let t = 1, s = 1
  for (let i = 1; i < 16; i++) { t *= q / (i * i); s += t }
  return Math.log(s)
}
/** Hacia dónde sale a lo largo de la hebra: `v`, lo que se abre. */
function M(cI: number, cO: number, sI: number, sO: number, v: number): number {
  const a = besselLog((cI * cO) / v) - (sI * sO) / v
  return v <= 0.1 ? Math.exp(a - 1 / v + 0.6931 + Math.log(1 / (2 * v))) : Math.exp(a) / (Math.sinh(1 / v) * 2 * v)
}
const cdf = (x: number, s: number): number => 1 / (1 + Math.exp(-x / s))
/** Hacia dónde sale alrededor de ella. */
function N(dphi: number, s: number): number {
  const x = Math.abs(dphi - 2 * PI * Math.round(dphi / (2 * PI))), e = Math.exp(-x / s)
  return e / (s * (1 + e) * (1 + e)) / (cdf(PI, s) - cdf(-PI, s))
}

// Lo que vale para una mirada: lo que lleva cada camino (3 colores), su suerte, su anchura y su giro
const A = new Float64Array(12), P = new Float64Array(4), V = new Float64Array(4), TURN = new Float64Array(3), TILT = new Float64Array(8)
let S = 0, phiO = 0

/** Prepara una mirada. `rough`: a lo largo; `wide`: a lo ancho; `r`, `g`, `b`: el color de la melena. */
export function strandLook(wox: number, woy: number, woz: number, rough: number, wide: number, off: number, ior: number, r: number, g: number, b: number): void {
  const bm = Math.max(rough, 0.05), bn = Math.max(wide, 0.05), v0 = Math.max(1e-4, (0.726 * bm + 0.812 * bm * bm + 3.7 * bm ** 20) ** 2)
  V[0] = v0; V[1] = 0.25 * v0; V[2] = V[3] = 4 * v0
  S = 0.626657069 * (0.265 * bn + 1.194 * bn * bn + 5.372 * bn ** 22)
  const sO = Math.min(0.99999, Math.max(-0.99999, woy)), cO = Math.sqrt(1 - sO * sO)
  phiO = Math.atan2(woz, wox)
  const cT = Math.sqrt(1 - (sO * sO) / (ior * ior)), sg = (off * cO) / Math.sqrt(ior * ior - sO * sO), cg = Math.sqrt(Math.max(0, 1 - sg * sg)), gO = Math.asin(off), gT = Math.asin(Math.min(1, Math.max(-1, sg)))
  TURN[0] = -2 * gO; TURN[1] = 2 * gT - 2 * gO + PI; TURN[2] = 4 * gT - 2 * gO + 2 * PI
  const f = fresnel(Math.min(1, Math.max(0, cO * Math.sqrt(Math.max(0, 1 - off * off)))), ior), spread = 5.969 - 0.215 * bn + 2.532 * bn ** 2 - 10.73 * bn ** 3 + 5.574 * bn ** 4 + 0.245 * bn ** 5
  for (let c = 0; c < 3; c++) {
    const k = Math.log(Math.min(0.98, Math.max(1e-3, c === 0 ? r : c === 1 ? g : b))) / spread, T = Math.exp(-k * k * ((2 * cg) / cT))
    A[c] = f; A[3 + c] = (1 - f) * (1 - f) * T; A[6 + c] = A[3 + c] * T * f; A[9 + c] = (A[6 + c] * f * T) / (1 - T * f)
  }
  let sum = 0
  for (let i = 0; i < 4; i++) sum += P[i] = lum(A[i * 3], A[i * 3 + 1], A[i * 3 + 2])
  for (let i = 0; i < 4; i++) P[i] /= sum
  TILT[0] = sO * TC[1] - cO * TS[1]; TILT[1] = Math.abs(cO * TC[1] + sO * TS[1])
  TILT[2] = sO * TC[0] + cO * TS[0]; TILT[3] = Math.abs(cO * TC[0] - sO * TS[0])
  TILT[4] = sO * TC[2] + cO * TS[2]; TILT[5] = Math.abs(cO * TC[2] - sO * TS[2])
  TILT[6] = sO; TILT[7] = cO
}
/** Lo que manda hacia `wi` (out[0..2], ya por su coseno) y lo probable que es elegirlo (out[3]). */
export function strandEval(wix: number, wiy: number, wiz: number, out: Float64Array): void {
  const sI = Math.min(0.99999, Math.max(-0.99999, wiy)), cI = Math.sqrt(1 - sI * sI), phi = Math.atan2(wiz, wix) - phiO
  out[0] = out[1] = out[2] = out[3] = 0
  for (let i = 0; i < 4; i++) {
    const l = M(cI, TILT[i * 2 + 1], sI, TILT[i * 2], V[i]) * (i < 3 ? N(phi - TURN[i], S) : 1 / (2 * PI))
    for (let c = 0; c < 3; c++) out[c] += l * A[i * 3 + c]
    out[3] += l * P[i]
  }
}
/** Elige hacia dónde sigue la luz: out[0..2]. */
export function strandAim(u1: number, u2: number, u3: number, out: Float64Array): boolean {
  let i = 0, u = Math.min(u3, 0.9999999)
  while (i < 3 && u >= P[i]) u -= P[i++]
  u = Math.min(0.999999, Math.max(1e-6, u / Math.max(P[i], 1e-9)))
  const v = V[i], x = Math.max(u1, 1e-5), c = 1 + v * Math.log(x + (1 - x) * Math.exp(-2 / v)), sI = Math.min(0.99999, Math.max(-0.99999, -c * TILT[i * 2] + Math.sqrt(Math.max(0, 1 - c * c)) * Math.cos(2 * PI * u2) * TILT[i * 2 + 1])), cI = Math.sqrt(1 - sI * sI)
  let phi = 2 * PI * u
  if (i < 3) { const lo = cdf(-PI, S); phi = TURN[i] + Math.min(PI, Math.max(-PI, -S * Math.log(1 / (u * (cdf(PI, S) - lo) + lo) - 1))) }
  out[0] = cI * Math.cos(phiO + phi); out[1] = sI; out[2] = cI * Math.sin(phiO + phi)
  return Math.abs(out[2]) > 1e-6
}
