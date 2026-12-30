// Lo que mide una forma en el espacio de su dibujo: de ahí salen el tamaño de los dibujos que van en partes del objeto y la anchura del desgaste.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"

/** El lado de un cubo con la misma superficie, y la caja que ocupa. */
export type Extent = { D: number; min: Vec3; max: Vec3 }
/** Mide unos triángulos pasados por una matriz. */
export function extentOf({ P, corner: C }: { readonly P: Float32Array; readonly corner: Uint32Array }, m: Mat4): Extent {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity], q = new Float64Array(9)
  let area = 0
  for (let t = 0; t < C.length; t += 3) {
    for (let c = 0; c < 9; c += 3) {
      const s = C[t + c / 3] * 3, x = P[s], y = P[s + 1], z = P[s + 2]
      q[c] = m[0] * x + m[4] * y + m[8] * z
      q[c + 1] = m[1] * x + m[5] * y + m[9] * z
      q[c + 2] = m[2] * x + m[6] * y + m[10] * z
      for (let k = 0; k < 3; k++) {
        if (q[c + k] < min[k]) min[k] = q[c + k]
        if (q[c + k] > max[k]) max[k] = q[c + k]
      }
    }
    const ax = q[3] - q[0], ay = q[4] - q[1], az = q[5] - q[2], bx = q[6] - q[0], by = q[7] - q[1], bz = q[8] - q[2]
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2
  }
  if (!C.length) {
    min.fill(0)
    max.fill(0)
  }
  return { D: Math.sqrt(area / 6), min, max }
}

const IDENTITY = m4.identity()
const isIdentity = (m: Mat4): boolean => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-12)

// Lo caro se guarda por geometría: cambiar el material, mover el objeto o copiarlo a otro tamaño no debe recalcularlo.
// Por eso se calcula a TAMAÑO UNIDAD: la matriz al espacio de patrón se parte en forma, tamaño y sitio,
// q = s · (forma · p) + t, y las copias de una malla solo se diferencian en s.
export type Unit = { form: Mat4; s: number; t: Vec3; key: string; same: boolean }
export function unitOf(toTex: Mat4): Unit {
  const c = Math.cbrt(Math.abs(m4.det3(toTex))), s = c > 1e-9 ? c : 1
  const form = [toTex[0] / s, toTex[1] / s, toTex[2] / s, 0, toTex[4] / s, toTex[5] / s, toTex[6] / s, 0, toTex[8] / s, toTex[9] / s, toTex[10] / s, 0, 0, 0, 0, 1] as unknown as Mat4
  return { form, s, t: [toTex[12], toTex[13], toTex[14]], key: form.map((v) => Math.round(v * 1e6)).join(","), same: isIdentity(form) }
}
