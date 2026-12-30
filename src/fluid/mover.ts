// Lo que se mueve dentro de un líquido: una cuchara, un hielo que cae. Es duro y va a lo suyo: aparta el agua, la arrastra y le hace sitio, pero el agua
// no lo mueve a él. Lo cerca que se está de él se mide una vez, en su sitio de partida, y en cada paso se consulta llevando el punto hasta allí.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { CONTACTS, type Collider, DEPTH, contactsOf } from "../cloth/collider.ts"
import { Probe } from "../query/probe.ts"

/** Sus triángulos donde estaba al empezar, y cómo se ha movido desde entonces, sin cambiar de tamaño. */
export type Mover = { readonly skin: Collider; readonly at: (t: number) => Mat4 }
export type Solid = {
  /** Lo coloca entre dos instantes. */
  readonly set: (from: number, to: number) => void
  /** La caja en la que hay algo que mirar, donde está ahora. */
  readonly lo: Vec3
  readonly hi: Vec3
  /** Lo lejos que queda de un punto; dentro, en negativo. A más de tres celdas, tres celdas. */
  readonly far: (x: number, y: number, z: number) => number
  /** A qué velocidad va ese punto suyo. */
  readonly speed: (x: number, y: number, z: number, out: Vec3) => Vec3
  /** Lleva a `to` lo que iba de `from` (al empezar el paso) a `to` (al acabarlo), sin que lo cruce y a `gap` de él. */
  readonly stop: (from: Vec3, to: Vec3, gap: number) => void
}

/** Nudos de la tabla de distancias por encima de los que no se hace. */
const MOST = 3e6
export function solidOf({ skin, at }: Mover, h: number): Solid | null {
  const g = h / 2, reach = 3 * h, a: Vec3 = [Infinity, Infinity, Infinity], b: Vec3 = [-Infinity, -Infinity, -Infinity], tmp = new Float64Array(6 * CONTACTS)
  for (let i = 0; i < skin.tri.length; i++) { a[i % 3] = Math.min(a[i % 3], skin.tri[i]); b[i % 3] = Math.max(b[i % 3], skin.tri[i]) }
  for (let c = 0; c < 3; c++) { a[c] -= reach; b[c] += reach }
  const n = [0, 1, 2].map((c) => Math.ceil((b[c] - a[c]) / g) + 1), [nx, ny, nz] = n, XY = nx * ny
  if (XY * nz > MOST) return null
  const T = new Float32Array(XY * nz)
  let deep = 0
  for (let k = 0, o = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, o++) { T[o] = contactsOf(skin, a[0] + i * g, a[1] + j * g, a[2] + k * g, reach, tmp, 0) ? DEPTH[0] : reach; if (T[o] < deep) deep = T[o] }
  // A una chapa más fina que media celda se le cuenta media: si no, el agua no la notaría
  const pad = Math.max(0, 0.25 * h + deep), probe = new Probe(skin.tri, new Float32Array(skin.tri.length)), lo: Vec3 = [0, 0, 0], hi: Vec3 = [0, 0, 0]
  let M0 = m4.identity(), M1 = M0, I0 = M0, I1 = M0, D = M0, Im = M0
  const own = (x: number, y: number, z: number): number => {
    const fx = (Im[0] * x + Im[4] * y + Im[8] * z + Im[12] - a[0]) / g, fy = (Im[1] * x + Im[5] * y + Im[9] * z + Im[13] - a[1]) / g, fz = (Im[2] * x + Im[6] * y + Im[10] * z + Im[14] - a[2]) / g
    if (!(fx >= 0 && fy >= 0 && fz >= 0 && fx < nx - 1 && fy < ny - 1 && fz < nz - 1)) return reach
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), u = fx - i, v = fy - j, w = fz - k, o = i + nx * j + XY * k
    return (1 - w) * ((1 - v) * ((1 - u) * T[o] + u * T[o + 1]) + v * ((1 - u) * T[o + nx] + u * T[o + nx + 1])) + w * ((1 - v) * ((1 - u) * T[o + XY] + u * T[o + XY + 1]) + v * ((1 - u) * T[o + XY + nx] + u * T[o + XY + nx + 1]))
  }
  const speed = (x: number, y: number, z: number, out: Vec3): Vec3 => { for (let c = 0; c < 3; c++) out[c] = D[c] * x + D[c + 4] * y + D[c + 8] * z + D[c + 12]; return out }
  return {
    lo, hi, speed, far: (x, y, z) => own(x, y, z) - pad,
    set(from, to) {
      const long = Math.max(1e-9, to - from), Mm = at((from + to) / 2)
      M0 = at(from); M1 = at(to); I0 = m4.invert(M0); I1 = m4.invert(M1); Im = m4.invert(Mm)
      D = m4.mul(M1.map((v, i) => (v - M0[i]) / long), Im)
      for (let c = 0; c < 3; c++) (lo[c] = Infinity), (hi[c] = -Infinity)
      for (let e = 0; e < 8; e++) { const p = m4.point(Mm, [e & 1 ? b[0] : a[0], e & 2 ? b[1] : a[1], e & 4 ? b[2] : a[2]]); for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], p[c])), (hi[c] = Math.max(hi[c], p[c])) }
    },
    stop(from, to, gap) {
      const p = m4.point(I0, from), q = m4.point(I1, to), d = v3.sub(q, p), l = v3.len(d)
      let end = q
      if (l > 1e-12) { const u = v3.scale(d, 1 / l), hit = probe.cast(p, u, l + gap); if (hit) end = v3.add(p, v3.scale(u, Math.max(0, hit.t - gap))) }
      const c = contactsOf(skin, end[0], end[1], end[2], 1.5 * gap, tmp, 0) || (own(to[0], to[1], to[2]) < 0 ? contactsOf(skin, end[0], end[1], end[2], reach, tmp, 0) : 0)
      if (c && DEPTH[0] < gap) end = v3.add([tmp[0], tmp[1], tmp[2]], v3.scale([tmp[3], tmp[4], tmp[5]], gap))
      if (end === q) return
      const r = m4.point(M1, end)
      to[0] = r[0]; to[1] = r[1]; to[2] = r[2]
    },
  }
}
/** Puntos de relleno por dentro de lo que se mueve, junto al agua que lo toca: así su piel llega hasta él y un poco más. */
export function lining(P: ArrayLike<number>, { skin, at }: Mover, t: number, h: number): number[] {
  const M = at(t), I = m4.invert(M), out: number[] = [], tmp = new Float64Array(6 * CONTACTS)
  for (let q = 0; q + 2 < P.length; q += 3) {
    const p = m4.point(I, [P[q], P[q + 1], P[q + 2]])
    if (!contactsOf(skin, p[0], p[1], p[2], 1.1 * h, tmp, 0)) continue
    const n: Vec3 = [tmp[3], tmp[4], tmp[5]]
    for (let far = 0.5 * h; far < DEPTH[0] + 0.8 * h; far += 0.5 * h) out.push(...m4.point(M, v3.sub(p, v3.scale(n, far))))
  }
  return out
}
