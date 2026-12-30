// Lo que nota un líquido dentro de algo que se mueve. Se calcula desde dentro del recipiente, donde sus paredes están quietas y lo que cambia es la
// gravedad: se inclina si él se inclina, empuja hacia atrás si arranca y hacia fuera si da vueltas.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { qconj, qfromAxes, qmul, qrot } from "../rig/rig.ts"

/** En un instante, en los ejes del recipiente: lo que tira de todo por igual, cómo gira (radianes por segundo) y cómo cambia ese giro. */
export type Sway = { readonly pull: Vec3; readonly spin: Vec3; readonly twist: Vec3 }

/**
 * Cambia la velocidad `V` de lo que está en `P` por lo que nota en `dt`. Lo que tuerce de lado un giro no da ni quita velocidad: se aplica entero, como
 * un giro, entre las dos mitades de lo demás. Sumado sin más, en cada paso le regalaría un poco y el agua acabaría disparada.
 */
export function push({ pull, spin: [wx, wy, wz], twist: [tx, ty, tz] }: Sway, dt: number, mid: Vec3, P: Float64Array, V: Float64Array, n: number): void {
  const ax = wx * dt, ay = wy * dt, az = wz * dt, k = 2 / (1 + ax * ax + ay * ay + az * az), e = dt / 2, w2 = wx * wx + wy * wy + wz * wz
  for (let i = 0; i < n * 3; i += 3) {
    const x = P[i] - mid[0], y = P[i + 1] - mid[1], z = P[i + 2] - mid[2], along = wx * x + wy * y + wz * z
    const gx = (pull[0] + w2 * x - wx * along - (ty * z - tz * y)) * e, gy = (pull[1] + w2 * y - wy * along - (tz * x - tx * z)) * e, gz = (pull[2] + w2 * z - wz * along - (tx * y - ty * x)) * e
    const vx = V[i] + gx, vy = V[i + 1] + gy, vz = V[i + 2] + gz, ux = vx + vy * az - vz * ay, uy = vy + vz * ax - vx * az, uz = vz + vx * ay - vy * ax
    V[i] = vx + k * (uy * az - uz * ay) + gx; V[i + 1] = vy + k * (uz * ax - ux * az) + gy; V[i + 2] = vz + k * (ux * ay - uy * ax) + gz
  }
}

/**
 * `moves`: cómo se ha movido el recipiente respecto a como estaba al principio, `rate` veces por segundo. `mid`: el punto desde el que se miden los
 * giros, donde estaba al principio. Las aceleraciones salen de comparar cada instante con los de dos pasos antes y después.
 */
export function swayOf(moves: readonly Mat4[], rate: number, mid: Vec3, gravity: Vec3 = [0, 0, -9.81]): (t: number) => Sway {
  const S = 2, n = moves.length, at = (k: number): number => Math.max(0, Math.min(n - 1, k)), h = S / rate
  const C = moves.map((m) => m4.point(m, mid)), Q = moves.map((m) => qfromAxes(v3.norm([m[0], m[1], m[2]]), v3.norm([m[4], m[5], m[6]]), v3.norm([m[8], m[9], m[10]])))
  const spin = Q.map((q, k): Vec3 => {
    const d = qmul(Q[at(k + S)], qconj(Q[at(k - S)])), s = d[3] < 0 ? -1 : 1, l = Math.hypot(d[0], d[1], d[2]), a = 2 * Math.atan2(l, d[3] * s), long = (at(k + S) - at(k - S)) / rate
    return l < 1e-12 || !(long > 0) ? [0, 0, 0] : qrot(qconj(q), v3.scale([d[0], d[1], d[2]], (s * a) / l / long))
  })
  const table = Q.map((q, k): Sway => {
    const a = C[at(k + S)], b = C[at(k - S)], jerk = [0, 1, 2].map((c) => (a[c] - 2 * C[k][c] + b[c]) / (h * h)) as Vec3
    return { pull: qrot(qconj(q), v3.sub(gravity, jerk)), spin: spin[k], twist: v3.scale(v3.sub(spin[at(k + S)], spin[at(k - S)]), 1 / (2 * h)) }
  })
  return (t) => {
    const x = Math.max(0, Math.min(n - 1, t * rate)), k = Math.min(n - 2, Math.floor(x)), u = x - k
    if (n < 2) return table[0]
    return { pull: v3.lerp(table[k].pull, table[k + 1].pull, u), spin: v3.lerp(table[k].spin, table[k + 1].spin, u), twist: v3.lerp(table[k].twist, table[k + 1].twist, u) }
  }
}
