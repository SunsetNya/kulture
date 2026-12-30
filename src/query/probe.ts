// Tocar la superficie de un objeto con un rayo o buscar su punto más cercano. Lo usa lo que se pega o se apoya en ella.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type BVH, HIT, HIT_SIZE } from "../render/types.ts"
import { own, room, scratch, share, still } from "../side/pool.ts"
import { type AllTask, NEAR, type Ordered, type Skin, coverMany, nearestIn, nearestMany, nearestOfMany, slackOf } from "./near.ts"
import { quickBVH } from "./quick.ts"
import { brief } from "../core/rest.ts"
import { lazily } from "../core/lazy.ts"

const bvhLater = lazily(import.meta.url)<typeof import("../render/bvh.ts")>("../render/bvh.ts")

export type Touch = { point: Vec3; normal: Vec3; tri: number; t: number; /** Coordenadas del punto en su triángulo (de las esquinas 1 y 2). */ u: number; v: number }

/** Unos triángulos sin ordenar, como un árbol de una sola hoja. Cada uno va como su primera esquina y los dos lados que salen de ella. */
function heap(P: Float32Array): BVH {
  const n = P.length / 9, tri = new Float32Array(P.length), triSrc = new Uint32Array(n), box = new Float32Array(8).fill(Infinity, 0, 3).fill(-Infinity, 3, 6)
  for (let t = 0; t < n; t++) {
    triSrc[t] = t
    for (let c = 0; c < 9; c++) {
      const i = t * 9 + c, k = c % 3, v = P[i]
      tri[i] = c < 3 ? v : v - P[t * 9 + k]
      if (v < box[k]) box[k] = v
      if (v > box[k + 3]) box[k + 3] = v
    }
  }
  return { nodesF: box, nodesI: Int32Array.from([0, 0, 0, 0, 0, 0, 0, n]), tri, triSrc }
}

/** Triángulos (9 números cada uno) con sus normales, llevados por `matrix`. */
export class Probe {
  positions: Float32Array
  private normals: Float32Array
  private bvh: BVH | null = null
  /** Consultas que quedan antes de que salga a cuenta ordenar los triángulos: para unos pocos rayos se tarda menos en mirarlos todos. */
  private few = 8
  private hit = new Float64Array(HIT_SIZE)
  /** Por dónde empezar: el triángulo de la última respuesta. */
  private last = -1
  private slack = 0

  constructor(positions: ArrayLike<number>, normals: ArrayLike<number>, matrix: Mat4 = m4.identity()) {
    const n = positions.length, nm = m4.normalMatrix(matrix), still = matrix.every((v, i) => v === (i % 5 ? 0 : 1))
    const P = (this.positions = still && positions instanceof Float32Array ? positions : new Float32Array(n)), N = (this.normals = new Float32Array(n))
    const [a, b, c, , d, e, f, , g, h, j, , x, y, z] = matrix, [na, nb, nc, , nd, ne, nf, , ng, nh, nj] = nm
    for (let i = 0; i < n; i += 3) {
      if (P !== positions) {
        const px = positions[i], py = positions[i + 1], pz = positions[i + 2]
        P[i] = a * px + d * py + g * pz + x
        P[i + 1] = b * px + e * py + h * pz + y
        P[i + 2] = c * px + f * py + j * pz + z
      }
      const qx = normals[i], qy = normals[i + 1], qz = normals[i + 2], ox = na * qx + nd * qy + ng * qz, oy = nb * qx + ne * qy + nh * qz, oz = nc * qx + nf * qy + nj * qz, l = Math.sqrt(ox * ox + oy * oy + oz * oz) || 1
      N[i] = ox / l
      N[i + 1] = oy / l
      N[i + 2] = oz / l
    }
  }
  /** Hacia dónde mira cada esquina, ya en su sitio. */
  get facing(): Float32Array {
    return this.normals
  }
  /** Van a ser muchas preguntas: se ordenan ya. */
  many(): this {
    if (this.few > 0) this.few = 0
    return this
  }
  private tree(): BVH {
    const sort = this.few-- === 0
    if (sort || !this.bvh) {
      this.bvh = sort ? quickBVH(this.positions) : heap(this.positions)
      this.slack = slackOf(this.bvh.nodesF)
      this.last = -1
    }
    return this.bvh
  }

  at(tri: number, u: number, v: number, t: number): Touch {
    const w = 1 - u - v, o = tri * 9, P = this.positions, N = this.normals
    const x = w * N[o] + u * N[o + 3] + v * N[o + 6], y = w * N[o + 1] + u * N[o + 4] + v * N[o + 7], z = w * N[o + 2] + u * N[o + 5] + v * N[o + 8]
    return { point: [w * P[o] + u * P[o + 3] + v * P[o + 6], w * P[o + 1] + u * P[o + 4] + v * P[o + 7], w * P[o + 2] + u * P[o + 5] + v * P[o + 8]], normal: v3.norm([x, y, z]), tri, t, u, v }
  }

  /** Lo primero que toca un rayo. */
  cast(from: Vec3, dir: Vec3, max = Infinity): Touch | null {
    if (!bvhLater().intersectBVH(this.tree(), ...from, ...dir, 0, max, this.hit)) return null
    return this.at(this.bvh!.triSrc[this.hit[HIT.TRI]], this.hit[HIT.U], this.hit[HIT.V], this.hit[HIT.T])
  }

  /** El punto de la superficie más cercano a otro, si lo hay a menos de `max`. */
  nearest(p: Vec3, max = Infinity): Touch | null {
    if (!this.positions.length) return null
    const { nodesF, nodesI, tri, triSrc } = this.tree(), leaf = nearestIn(nodesF, nodesI, tri, triSrc, this.slack, p[0], p[1], p[2], max * max, this.last)
    if (leaf < 0) return null
    this.last = leaf
    return this.at(triSrc[leaf], NEAR.u, NEAR.v, Math.sqrt(NEAR.d))
  }
  /** Lo mismo de muchos puntos (tres números cada uno), repartido entre los hilos: el triángulo de cada uno (−1, ninguno) y tres números: u, v y la distancia. */
  nearestMany(Q: ArrayLike<number>): { tri: Int32Array; at: Float64Array } {
    if (!this.positions.length) return { tri: new Int32Array(Q.length / 3).fill(-1), at: new Float64Array(Q.length) }
    return scratch(() => {
      const n = Q.length / 3, tri = room(Int32Array, n), at = room(Float64Array, n * 3)
      share("nearestMany", nearestMany, { skin: this.ordered(), Q: numbers(Q), tri, at }, n)
      return { tri: own(tri), at: own(at) }
    })
  }
  /** Lo que necesita otro hilo para buscar en ella. */
  skin(): Skin {
    return { ...this.ordered(), P: still(this.positions), N: still(this.normals) }
  }
  ordered(): Ordered {
    if (this.few >= 0) this.few = 0
    const b = this.tree()
    return { B: still(b.nodesF), I: b.nodesI, T: still(b.tri), src: still(b.triSrc), slack: this.slack }
  }
}

const probes = brief<object, { key: string; probe: Probe }[]>()
/** El tocador de unos triángulos en un sitio, guardado: rehacerlo cuesta más que las preguntas que se le hacen. */
export function probeOf(t: { positions: Float32Array; normals: Float32Array }, matrix: Mat4 = m4.identity()): Probe {
  let list = probes.get(t)
  if (!list) probes.set(t, (list = []))
  const key = matrix.join()
  let hit = list.find((x) => x.key === key)
  if (!hit) {
    if (list.length > 2) list.shift()
    list.push((hit = { key, probe: new Probe(t.positions, t.normals, matrix) }))
  }
  return hit.probe
}

/** Unos triángulos (9 números cada uno) ordenados para buscar en ellos, sin nada más: para medir distancias. */
export function ordered(positions: Float32Array): Ordered {
  const b = quickBVH(positions)
  return { B: still(b.nodesF), I: b.nodesI, T: still(b.tri), src: still(b.triSrc), slack: slackOf(b.nodesF) }
}
/** De cada punto (tres números), a qué distancia queda de ellos y cuál es el más cercano. */
export function farFrom(skin: Ordered, Q: ArrayLike<number>): { far: Float64Array; tri: Int32Array } {
  return scratch(() => {
    const n = Q.length / 3, at = room(Float64Array, n * 3), tri = room(Int32Array, n)
    share("nearestMany", nearestMany, { skin, Q: numbers(Q), tri, at }, n)
    return { far: Float64Array.from({ length: n }, (_, k) => at[k * 3 + 2]), tri: tri.slice() }
  })
}
const numbers = (a: ArrayLike<number>): Float64Array => (a instanceof Float64Array ? a : Float64Array.from(a))
/** De muchos puntos, el más cercano entre varias superficies, contando como negativo lo que está por dentro (near.ts). Sin ninguna a menos de `reach`, nada. */
export function nearestOfAll(probes: readonly Probe[], Q: ArrayLike<number>, reach = Infinity): (Touch | null)[] {
  return scratch(() => {
    const n = Q.length / 3, task: AllTask = { skins: probes.map((p) => p.skin()), Q: numbers(Q), reach, which: room(Int32Array, n), tri: room(Int32Array, n), at: room(Float64Array, n * 3) }
    share("nearestOfMany", nearestOfMany, task, n)
    return Array.from({ length: n }, (_, k) => (task.which[k] < 0 ? null : probes[task.which[k]].at(task.tri[k], task.at[k * 3], task.at[k * 3 + 1], task.at[k * 3 + 2])))
  })
}
/** Lo que hay que subir desde cada punto, hacia el lado que se diga, para quedar por encima de lo que tenga delante a menos de `most` metros. */
export function coverOf(probes: readonly Probe[], Q: ArrayLike<number>, up: ArrayLike<number>, most: number): Float64Array {
  return scratch(() => {
    const n = Q.length / 3, out = room(Float64Array, n)
    share("coverMany", coverMany, { skins: probes.map((p) => p.ordered()), Q: numbers(Q), up: numbers(up), most, out }, n)
    return own(out)
  })
}
