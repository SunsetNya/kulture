// Los pasos entre huesos con los que una piel se dobla sin hundirse: la misma cuenta que src/rig/midway.ts, para quien dobla en la tarjeta del navegador.
// Sus matrices van detrás de las de los huesos, y cada punto ya viene repartido entre unos y otros.

const STEPS = 8

/** Rellena `out` con las matrices de `bones` huesos (de `mats`) y las de los pasos. */
export function midways(mats, bones, { bone, part, at }, out = new Float32Array((bones + part.length / 4) * 16)) {
  const n = part.length / 4, Q = new Float64Array(bones * 5)
  out.set(mats.subarray(0, bones * 16))
  for (let b = 0; b < bones; b++) {
    const o = b * 16, s = Math.hypot(mats[o], mats[o + 1], mats[o + 2]) || 1, a = mats[o] / s, c = mats[o + 5] / s, e = mats[o + 10] / s, t = a + c + e
    const xy = mats[o + 1] / s, xz = mats[o + 2] / s, yx = mats[o + 4] / s, yz = mats[o + 6] / s, zx = mats[o + 8] / s, zy = mats[o + 9] / s
    let q
    if (t > 0) { const r = Math.sqrt(1 + t) * 2; q = [(yz - zy) / r, (zx - xz) / r, (xy - yx) / r, r / 4] }
    else if (a > c && a > e) { const r = Math.sqrt(1 + a - c - e) * 2; q = [r / 4, (xy + yx) / r, (zx + xz) / r, (yz - zy) / r] }
    else if (c > e) { const r = Math.sqrt(1 + c - a - e) * 2; q = [(xy + yx) / r, r / 4, (yz + zy) / r, (zx - xz) / r] }
    else { const r = Math.sqrt(1 + e - a - c) * 2; q = [(zx + xz) / r, (yz + zy) / r, r / 4, (xy - yx) / r] }
    Q.set(q, b * 5)
    Q[b * 5 + 4] = s
  }
  for (let k = 0; k < n; k++) {
    let top = 0
    for (let j = 1; j < 4; j++) if (part[k * 4 + j] > part[k * 4 + top]) top = j
    const r = bone[k * 4 + top] * 5, p = at.subarray(k * 3, k * 3 + 3), q = [0, 0, 0, 0], c = [0, 0, 0]
    let s = 0
    for (let j = 0; j < 4; j++) {
      const t = part[k * 4 + j] / STEPS
      if (!t) continue
      const b = bone[k * 4 + j], h = b * 5, o = b * 16, u = Q[h] * Q[r] + Q[h + 1] * Q[r + 1] + Q[h + 2] * Q[r + 2] + Q[h + 3] * Q[r + 3] < 0 ? -t : t
      for (let e = 0; e < 4; e++) q[e] += u * Q[h + e]
      for (let e = 0; e < 3; e++) c[e] += t * (mats[o + e] * p[0] + mats[o + 4 + e] * p[1] + mats[o + 8 + e] * p[2] + mats[o + 12 + e])
      s += t * Q[h + 4]
    }
    const l = Math.hypot(...q) || 1, [x, y, z, w] = q.map((v) => v / l), o = (bones + k) * 16
    const m = [s * (1 - 2 * (y * y + z * z)), 2 * s * (x * y + z * w), 2 * s * (x * z - y * w), 2 * s * (x * y - z * w), s * (1 - 2 * (x * x + z * z)), 2 * s * (y * z + x * w), 2 * s * (x * z + y * w), 2 * s * (y * z - x * w), s * (1 - 2 * (x * x + y * y))]
    for (let e = 0; e < 3; e++) { for (let d = 0; d < 3; d++) out[o + d * 4 + e] = m[d * 3 + e]; out[o + 12 + e] = c[e] - m[e] * p[0] - m[3 + e] * p[1] - m[6 + e] * p[2] }
    out[o + 3] = out[o + 7] = out[o + 11] = 0
    out[o + 15] = 1
  }
  return out
}
