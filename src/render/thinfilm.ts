// Los colores que no son pigmento: la lámina fina (una pompa, aceite en un charco, titanio calentado) y la dispersión del vidrio (el
// arcoíris de un prisma). Mismas cuentas en src/gpu/wgsl/bsdf.wgsl.
//
// LÁMINA. La luz que rebota en sus dos caras recorre caminos distintos y, según el color, se suma o se anula. Se usa la aproximación de
// Belcour y Barla (2017), la de glTF y three.js: la interferencia de cada orden, ya sumada para todo el espectro que ve cada canal. Con dos
// arreglos que la acercan a la óptica exacta: Fresnel de verdad en las dos caras (el atajo de Schlick se queda corto con una pompa de lado)
// y el blanco de la pantalla (sin él, todo tira a rojo).
//
// DISPERSIÓN. Cada color se desvía distinto al entrar. Un camino que cruza un vidrio así se queda con un solo color del espectro, al azar,
// y pesa lo que ese color aporta a cada canal: de media, uno. El índice sigue la ley de Cauchy.

/** De XYZ a sRGB lineal, y lo que da el blanco de igual energía: se divide por ello para que lo gris salga gris. */
const M = [3.2404542, -0.969266, 0.0556434, -1.5371385, 1.8760108, -0.2040259, -0.4985314, 0.041556, 1.0572252]
const E = [0, 1, 2].map((c) => M[c] + M[c + 3] + M[c + 6])

/** Lo que suma un orden de interferencia a cada canal. `opd`: diferencia de caminos en nanómetros; `shift`: desfase de los rebotes. */
function sensitivity(opd: number, sr: number, sg: number, sb: number, out: Float64Array): void {
  const phase = 2 * Math.PI * opd * 1e-9, p2 = phase * phase
  const X = (5.4856e-13 * Math.sqrt(2 * Math.PI * 4.3278e9) * Math.cos(1.681e6 * phase + sr) * Math.exp(-p2 * 4.3278e9) + 9.747e-14 * Math.sqrt(2 * Math.PI * 4.5282e9) * Math.cos(2.2399e6 * phase + sr) * Math.exp(-p2 * 4.5282e9)) / 1.0685e-7
  const Y = (4.4201e-13 * Math.sqrt(2 * Math.PI * 9.3046e9) * Math.cos(1.7953e6 * phase + sg) * Math.exp(-p2 * 9.3046e9)) / 1.0685e-7
  const Z = (5.2481e-13 * Math.sqrt(2 * Math.PI * 6.6121e9) * Math.cos(2.2084e6 * phase + sb) * Math.exp(-p2 * 6.6121e9)) / 1.0685e-7
  out[0] = (M[0] * X + M[3] * Y + M[6] * Z) / E[0]
  out[1] = (M[1] * X + M[4] * Y + M[7] * Z) / E[1]
  out[2] = (M[2] * X + M[5] * Y + M[8] * Z) / E[2]
}
/** Lo que refleja el paso de un medio a otro. `a`, `b`: sus índices; `ca`, `cb`: los cosenos a cada lado. */
function step(a: number, ca: number, b: number, cb: number): number {
  const rs = (a * ca - b * cb) / (a * ca + b * cb), rp = (b * ca - a * cb) / (b * ca + a * cb)
  return (rs * rs + rp * rp) / 2
}
const S1 = new Float64Array(3), S2 = new Float64Array(3), PHI = new Float64Array(3)

/**
 * Qué parte de la luz devuelve, por canal, una superficie con una lámina encima. `cos`: del ángulo con la normal; `thickness`: nanómetros;
 * `n2`: el índice de la lámina; `f0`: lo que devolvería de frente lo de debajo sin ella (3 números). En `out`, de 0 a 1.
 */
export function filmReflectance(cos: number, thickness: number, n2in: number, f0r: number, f0g: number, f0b: number, out: Float64Array): void {
  // Una lámina que se acaba no puede cambiar nada de golpe
  const t = thickness >= 30 ? 1 : thickness / 30, n2 = 1 + (n2in - 1) * t * t * (3 - 2 * t)
  const c2sq = 1 - (1 - cos * cos) / (n2 * n2)
  if (c2sq < 0) {
    out[0] = out[1] = out[2] = 1
    return
  }
  const c2 = Math.sqrt(c2sq), R12 = step(1, cos, n2, c2), T = 1 - R12, opd = 2 * n2 * thickness * c2
  for (let c = 0; c < 3; c++) {
    const f = c === 0 ? f0r : c === 1 ? f0g : f0b, s = Math.sqrt(f < 0 ? 0 : f > 0.9999 ? 0.9999 : f), n3 = (1 + s) / (1 - s)
    PHI[c] = Math.PI + (n3 < n2 ? Math.PI : 0)
  }
  sensitivity(opd, PHI[0], PHI[1], PHI[2], S1)
  sensitivity(2 * opd, 2 * PHI[0], 2 * PHI[1], 2 * PHI[2], S2)
  for (let c = 0; c < 3; c++) {
    const f = c === 0 ? f0r : c === 1 ? f0g : f0b, s = Math.sqrt(f < 0 ? 0 : f > 0.9999 ? 0.9999 : f), n3 = (1 + s) / (1 - s), R23 = step(n2, c2, n3, Math.sqrt(1 - (1 - cos * cos) / (n3 * n3)))
    let k = R12 * R23
    k = k < 1e-5 ? 1e-5 : k > 0.9999 ? 0.9999 : k
    const r = Math.sqrt(k), Rs = (T * T * R23) / (1 - k), Cm = Rs - T, v = R12 + Rs + 2 * (Cm * r * S1[c] + Cm * k * S2[c])
    out[c] = v < 0 ? 0 : v > 1 ? 1 : v
  }
}

/** El índice de un vidrio para un color. `n`: el que tiene en el amarillo (el que dan las tablas); `dispersion`: 20 entre su número de Abbe. */
export const iorAt = (n: number, dispersion: number, wave: number): number => { const um = wave / 1000; return n + (((n - 1) * dispersion) / 20 / 1.9102) * (1 / (um * um) - 2.8963) }

/** Entre qué colores se reparte el espectro, en nanómetros. */
export const WAVES = { from: 400, to: 700 } as const
const lobe = (x: number, m: number, a: number, b: number): number => { const t = (x - m) / (x < m ? a : b); return Math.exp(-0.5 * t * t) }
/** Lo que un color del espectro aporta a cada canal, sin los colores que una pantalla no puede dar. */
function primaries(w: number, out: Float64Array | number[]): void {
  const X = 1.056 * lobe(w, 599.8, 37.9, 31) + 0.362 * lobe(w, 442, 16, 26.7) - 0.065 * lobe(w, 501.1, 20.4, 26.2), Y = 0.821 * lobe(w, 568.8, 46.9, 40.5) + 0.286 * lobe(w, 530.9, 16.3, 31.1), Z = 1.217 * lobe(w, 437, 11.8, 36) + 0.681 * lobe(w, 459, 26, 13.8)
  for (let c = 0; c < 3; c++) out[c] = Math.max(0, M[c] * X + M[c + 3] * Y + M[c + 6] * Z)
}
/** Para que de media cada canal pese uno. La tarjeta lleva estos mismos números escritos (WAVE_K). */
export const WAVE_K = (() => {
  const sum = [0, 0, 0], v = [0, 0, 0], n = 3000
  for (let i = 0; i < n; i++) {
    primaries(WAVES.from + ((WAVES.to - WAVES.from) * (i + 0.5)) / n, v)
    for (let c = 0; c < 3; c++) sum[c] += v[c] / n
  }
  return sum.map((s) => 1 / s)
})()
/** Lo que pesa en cada canal un camino que se ha quedado con ese color. */
export function waveWeight(wave: number, out: Float64Array): void {
  primaries(wave, out)
  for (let c = 0; c < 3; c++) out[c] *= WAVE_K[c]
}
