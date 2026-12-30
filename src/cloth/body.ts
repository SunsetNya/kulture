// El cuerpo de lo que va relleno. Un saco lleno solo de aire a presión no tiene forma propia: apoyado de canto se dobla por donde quiere, y un cojín acababa como
// un pañuelo. El relleno de verdad tira hacia la forma que tenía al coserlo, sin impedirle girar, ceder un poco ni hundirse donde se apoya.
//
// En cada paso se busca cómo habría que girar la forma de partida para que case con la de ahora (Müller y otros, 2005; el giro, como en Müller y otros, 2016) y
// cada punto se acerca una pizca a su sitio. Como el sitio sale de los propios puntos, no empuja ni gira al conjunto.

/** La forma que guarda el relleno de una pieza. */
export class Body {
  /** La forma de partida alrededor de su centro, y lo que pesa cada punto (0: está sujeto y no cuenta). */
  private readonly rest: Float64Array
  private readonly mass: Float64Array
  private readonly all: number
  private readonly pull: number
  /** El giro de ahora, en cuaternión: del de un paso se parte para el siguiente. */
  private q = [0, 0, 0, 1]

  /** `F`: los vértices, de cuatro en cuatro (sitio e inversa de su masa). `pull`: qué parte de lo que le falta recorre cada punto en un paso. */
  constructor(F: Float32Array, nv: number, pull: number) {
    this.pull = pull
    this.rest = new Float64Array(nv * 3)
    this.mass = Float64Array.from({ length: nv }, (_, i) => (F[i * 4 + 3] > 0 ? 1 / F[i * 4 + 3] : 0))
    this.all = this.mass.reduce((s, m) => s + m, 0) || 1
    const [x, y, z] = this.centre(F)
    for (let i = 0; i < nv; i++) {
      this.rest[i * 3] = F[i * 4] - x
      this.rest[i * 3 + 1] = F[i * 4 + 1] - y
      this.rest[i * 3 + 2] = F[i * 4 + 2] - z
    }
  }
  private centre(F: Float32Array): [number, number, number] {
    const { mass, all } = this
    let x = 0, y = 0, z = 0
    for (let i = 0; i < mass.length; i++) {
      x += mass[i] * F[i * 4]
      y += mass[i] * F[i * 4 + 1]
      z += mass[i] * F[i * 4 + 2]
    }
    return [x / all, y / all, z / all]
  }

  hold(F: Float32Array): void {
    const { rest: Q, mass, pull, q } = this, [cx, cy, cz] = this.centre(F)
    // Lo que casa cada eje de la forma de partida con los de ahora
    let a0 = 0, a1 = 0, a2 = 0, b0 = 0, b1 = 0, b2 = 0, c0 = 0, c1 = 0, c2 = 0
    for (let i = 0, s = 0; i < mass.length; i++, s += 3) {
      const m = mass[i], x = m * (F[i * 4] - cx), y = m * (F[i * 4 + 1] - cy), z = m * (F[i * 4 + 2] - cz), u = Q[s], v = Q[s + 1], w = Q[s + 2]
      a0 += x * u; a1 += y * u; a2 += z * u
      b0 += x * v; b1 += y * v; b2 += z * v
      c0 += x * w; c1 += y * w; c2 += z * w
    }
    let R = turned(q)
    for (let k = 0; k < 3; k++) {
      const x = R[1] * a2 - R[2] * a1 + R[4] * b2 - R[5] * b1 + R[7] * c2 - R[8] * c1, y = R[2] * a0 - R[0] * a2 + R[5] * b0 - R[3] * b2 + R[8] * c0 - R[6] * c2, z = R[0] * a1 - R[1] * a0 + R[3] * b1 - R[4] * b0 + R[6] * c1 - R[7] * c0
      const by = 1 / (Math.abs(R[0] * a0 + R[1] * a1 + R[2] * a2 + R[3] * b0 + R[4] * b1 + R[5] * b2 + R[6] * c0 + R[7] * c1 + R[8] * c2) + 1e-12), turn = Math.sqrt(x * x + y * y + z * z) * by
      if (turn < 1e-7) break
      const s = (Math.sin(turn / 2) * by) / turn, dx = x * s, dy = y * s, dz = z * s, dw = Math.cos(turn / 2), [px, py, pz, pw] = q
      q[0] = dw * px + dx * pw + dy * pz - dz * py
      q[1] = dw * py - dx * pz + dy * pw + dz * px
      q[2] = dw * pz + dx * py - dy * px + dz * pw
      q[3] = dw * pw - dx * px - dy * py - dz * pz
      const l = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
      for (let j = 0; j < 4; j++) q[j] *= l
      R = turned(q)
    }
    for (let i = 0, s = 0; i < mass.length; i++, s += 3) {
      if (!mass[i]) continue
      const u = Q[s], v = Q[s + 1], w = Q[s + 2], o = i * 4
      F[o] += pull * (cx + R[0] * u + R[3] * v + R[6] * w - F[o])
      F[o + 1] += pull * (cy + R[1] * u + R[4] * v + R[7] * w - F[o + 1])
      F[o + 2] += pull * (cz + R[2] * u + R[5] * v + R[8] * w - F[o + 2])
    }
  }
}
/** Un giro, de cuaternión a matriz por columnas. */
function turned([x, y, z, w]: readonly number[]): number[] {
  return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]
}
