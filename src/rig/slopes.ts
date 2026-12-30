// Hacia dónde mira una piel doblada. La normal no puede girar con los huesos de su vértice y ya está: entre un vértice que va con el pecho y el de al lado, que
// va con el brazo, la superficie se estira y se tuerce, y ninguno de los dos huesos lo sabe. En una manga con el brazo en alto la normal se apartaba 15° de la
// tela, y en la tira que queda entre dos piezas, más de 60: el trazador la veía de canto y salía negra. Lo que falta es cuánto cambia cada peso alrededor del
// vértice, que no depende de la postura: se calcula una vez. Tarini, Panozzo y Sorkine-Hornung, 2014.
//
// Con x' = Σ wᵢ Tᵢ x, un paso t por la superficie se convierte en Σ wᵢ Tᵢ t + Σ (∇wᵢ · t) (Tᵢ x − T₀ x), y la normal es la que corta a dos de ellos. Donde
// todo gira junto, el segundo sumando es cero y sale lo de siempre.

import type { TriBuffers } from "../mesh/triangles.ts"

/**
 * Las cuestas de los pesos. `at`: de cada esquina, cuál es la suya (−1: a su alrededor los pesos no cambian). Cada una lleva cuatro huesos (`bone`; el
 * primero, el que más pesa; NO_BONE, ninguno) y, de los otros tres, hacia dónde y cuánto sube su peso por metro (`tilt`, 4 palabras: el número mayor de los
 * nueve, y cada cuesta en 3 × 10 bits, como parte de él). Así, tal cual, las lee también la tarjeta (skin.wgsl).
 */
export type Slopes = { at: Int32Array; bone: Uint16Array; tilt: Uint32Array }
export const NO_BONE = 65535
/** Las que está haciendo la cuadrilla y aún no ha entregado (render/ready.ts). Quien pueda esperarlas sin parar nada, que las espere: pedirlas antes sería hacerlas dos veces. */
export const coming = new Set<Promise<unknown>>()

const real = new Float32Array(1), bits = new Uint32Array(real.buffer)

/** Las cuestas de una malla: sus triángulos, dónde está cada vértice en reposo, y sus huesos y sus pesos. null si toda va con lo mismo. */
export function slopesOf({ corner: C, vert }: Pick<TriBuffers, "corner" | "vert">, P: ArrayLike<number>, idx: Uint16Array, w: Float32Array): Slopes | null {
  const nu = vert.length, at = new Int32Array(nu).fill(-1), alike = (a: number, b: number): boolean => {
    if (a === b) return true
    for (let j = 0; j < 4; j++) if (w[a + j] !== w[b + j] || (w[a + j] > 0 && idx[a + j] !== idx[b + j])) return false
    return true
  }
  // Los triángulos por los que cambia algún peso, y sus esquinas
  let steep = new Uint32Array(1024), ns = 0, n = 0
  for (let c = 0; c < C.length; c += 3) {
    const a = vert[C[c]] * 4
    if (alike(a, vert[C[c + 1]] * 4) && alike(a, vert[C[c + 2]] * 4)) continue
    if (ns === steep.length) { const more = new Uint32Array(ns * 2); more.set(steep); steep = more }
    steep[ns++] = c
    for (let k = c; k < c + 3; k++) if (at[C[k]] < 0) at[C[k]] = n++
  }
  if (!n) return null
  // Los huesos de cada una: los suyos, de más a menos, y en lo que sobre los de sus vecinas que más pesen
  const bone = new Uint16Array(n * 4).fill(NO_BONE), lot = new Float64Array(n * 4)
  const join = (o: number, b: number, much: number): void => {
    let k = o
    for (let j = o; j < o + 4; j++) {
      if (bone[j] === b) return void (lot[j] = Math.max(lot[j], much))
      if (lot[j] < lot[k]) k = j
    }
    if (much <= lot[k]) return
    bone[k] = b
    lot[k] = much
  }
  const loose: number[] = []
  for (let u = 0; u < nu; u++) {
    if (at[u] < 0) continue
    const o = at[u] * 4, v = vert[u] * 4
    let m = o
    for (let j = v; j < v + 4; j++) {
      if (!(w[j] > 0)) continue
      let k = m++
      for (; k > o && lot[k - 1] < w[j] + 2; k--) (lot[k] = lot[k - 1]), (bone[k] = bone[k - 1])
      // Con 2 de más, para que ninguna vecina le quite el sitio
      lot[k] = w[j] + 2
      bone[k] = idx[j]
    }
    if (m === o) loose.push(u)
  }
  // Los huesos que tiran de las tres esquinas de un triángulo, y cuánto pesa cada uno en cada una
  const names = new Int32Array(12), f = new Float64Array(36)
  const gather = (c: number): number => {
    let m = 0
    for (let k = 0; k < 3; k++) for (let j = vert[C[c + k]] * 4, end = j + 4; j < end; j++) {
      const x = w[j], b = idx[j]
      if (!(x > 0)) continue
      let i = 0
      while (i < m && names[i] !== b) i++
      if (i === m) {
        names[m++] = b
        f[i * 3] = f[i * 3 + 1] = f[i * 3 + 2] = 0
      }
      f[i * 3 + k] += x
    }
    return m
  }
  for (let s = 0; s < ns; s++) {
    const m = gather(steep[s])
    for (let k = 0; k < 3; k++) for (let i = 0; i < m; i++) if (f[i * 3 + k] === 0) join(at[C[steep[s] + k]] * 4, names[i], Math.max(f[i * 3], f[i * 3 + 1], f[i * 3 + 2]))
  }
  // La cuesta en cada triángulo es una sola; la de una esquina, la media de los suyos según su área
  const g = new Float32Array(n * 9), area = new Float32Array(n), H = new Float64Array(9)
  for (let c = 0, s = 0; c < C.length; c += 3) {
    const r0 = at[C[c]], r1 = at[C[c + 1]], r2 = at[C[c + 2]], sloped = s < ns && steep[s] === c
    if (sloped) s++
    if (r0 < 0 && r1 < 0 && r2 < 0) continue
    const a = vert[C[c]] * 3, b = vert[C[c + 1]] * 3, d = vert[C[c + 2]] * 3
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (!(l > 0)) continue
    if (r0 >= 0) area[r0] += l
    if (r1 >= 0) area[r1] += l
    if (r2 >= 0) area[r2] += l
    if (!sloped) continue
    nx /= l
    ny /= l
    nz /= l
    // Lo que sube, por su área, lo que vale 1 en cada esquina y 0 en las otras: la normal por la arista de enfrente
    H[3] = ny * -vz - nz * -vy; H[4] = nz * -vx - nx * -vz; H[5] = nx * -vy - ny * -vx
    H[6] = ny * uz - nz * uy; H[7] = nz * ux - nx * uz; H[8] = nx * uy - ny * ux
    H[0] = -H[3] - H[6]; H[1] = -H[4] - H[7]; H[2] = -H[5] - H[8]
    for (let i = 0, m = gather(c); i < m; i++) {
      const f0 = f[i * 3], f1 = f[i * 3 + 1], f2 = f[i * 3 + 2], x = f0 * H[0] + f1 * H[3] + f2 * H[6], y = f0 * H[1] + f1 * H[4] + f2 * H[7], z = f0 * H[2] + f1 * H[5] + f2 * H[8], b = names[i]
      for (let k = 0; k < 3; k++) {
        const r = at[C[c + k]], q = r * 4, j = bone[q + 1] === b ? 0 : bone[q + 2] === b ? 3 : bone[q + 3] === b ? 6 : -1
        if (j < 0) continue
        const o = r * 9 + j
        g[o] += x
        g[o + 1] += y
        g[o + 2] += z
      }
    }
  }
  const tilt = new Uint32Array(n * 4)
  for (let r = 0; r < n; r++) {
    let top = 0
    for (let k = r * 9; k < r * 9 + 9; k++) top = Math.max(top, Math.abs(g[k]))
    if (!(top > 0)) continue
    real[0] = top / area[r]
    tilt[r * 4] = bits[0]
    for (let j = 0; j < 3; j++) {
      const o = r * 9 + j * 3, s = 511 / top
      tilt[r * 4 + 1 + j] = (Math.round(g[o] * s) & 1023) | ((Math.round(g[o + 1] * s) & 1023) << 10) | ((Math.round(g[o + 2] * s) & 1023) << 20)
    }
  }
  // Lo que no lleva ningún hueso va con el objeto
  for (const u of loose) at[u] = -1
  return { at, bone, tilt }
}

/** Las tres cuestas de una esquina, desplegadas en nueve números. */
export function readTilt(tilt: Uint32Array, r: number, out: Float64Array): void {
  bits[0] = tilt[r * 4]
  const k = real[0] / 511
  for (let j = 0; j < 3; j++) {
    const e = tilt[r * 4 + 1 + j]
    out[j * 3] = ((e << 22) >> 22) * k
    out[j * 3 + 1] = ((e << 12) >> 22) * k
    out[j * 3 + 2] = ((e << 2) >> 22) * k
  }
}
