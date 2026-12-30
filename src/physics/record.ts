// La película de lo que cae. Al simular se apunta dónde está cada cuerpo en cada paso, cientos por segundo; aquí se queda en unas pocas
// claves. Entre dos, el centro va por una curva (un vuelo entero, que es una parábola, cabe en una) y el giro, seguido; donde algo
// choca cambia de golpe la velocidad, y ahí cae una clave. Ninguna se aparta de lo simulado más de lo que se nota.

import { hypot } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import type { World } from "./world.ts"

type Quat = [number, number, number, number]
/** Dónde está el centro de un cuerpo y cómo ha girado, en el mundo: en cada clave, con qué velocidad llega y con cuál sale. */
export type Path = { readonly t: number[]; readonly at: Vec3[]; readonly go: [Vec3, Vec3][]; readonly turn: Quat[] }

/** Números por apunte: el segundo, el centro y el giro. */
const EACH = 8
/** Más que cualquier paso de la simulación, en segundos. */
const PAUSE = 0.02

export class Recorder {
  readonly w: World
  private notes = new Map<number, number[]>()
  /** Hasta cuándo sigue como en su último apunte. */
  private idle = new Map<number, number>()
  constructor(w: World) {
    this.w = w
    w.watch = () => this.snap()
  }

  /** Empieza a apuntar un cuerpo desde donde está ahora. Si ya se apuntaba, desde cero. */
  begin(i: number): void {
    this.notes.set(i, this.now(i))
    this.idle.set(i, this.w.time)
  }
  private now(i: number): number[] {
    const { X, Q, time } = this.w
    return [time, X[i * 3], X[i * 3 + 1], X[i * 3 + 2], Q[i * 4], Q[i * 4 + 1], Q[i * 4 + 2], Q[i * 4 + 3]]
  }
  private snap(): void {
    for (const [i, list] of this.notes) {
      const now = this.now(i), last = list.length - EACH, tiny = 1e-6 * this.w.size[i]
      let off = 0
      for (let k = 1; k < EACH; k++) off = Math.max(off, Math.abs(now[k] - list[last + k]) * (k < 4 ? 1 : this.w.size[i]))
      if (off < tiny) {
        this.idle.set(i, now[0])
        continue
      }
      // Lo que estaba quieto y echa a andar: hasta justo antes no se había movido
      const still = this.idle.get(i)!
      if (still > list[last] + 1e-9) list.push(still, ...list.slice(last + 1, last + EACH))
      list.push(...now)
      this.idle.set(i, now[0])
    }
  }

  /** Por dónde ha ido un cuerpo desde que se empezó a apuntar, acabando justo donde está ahora. `from`, `to`: cuándo empieza y cuándo se queda quieto. */
  path(i: number): { from: number; to: number; path: Path } {
    return pathOf([...this.notes.get(i)!, ...this.now(i)], this.w.size[i])
  }
}

/** De unos apuntes seguidos (el segundo, el centro y el giro de cada uno) al camino en pocas claves. `size`: lo que mide. `pause`: un hueco más largo que esto es que estaba quieto. */
export function pathOf(S: number[], size: number, pause = PAUSE): { from: number; to: number; path: Path } {
  const n = S.length / EACH, near = Math.min(1e-3, Math.max(2e-5, 0.003 * size)), turned = near / size
  // Se queda quieto en el primer apunte desde el que ya no se aparta de donde acaba
  const end = (n - 1) * EACH, rests = (k: number): boolean => {
    const o = k * EACH
    let turn = 0
    for (let c = 4; c < EACH; c++) turn += (S[o + c] - S[end + c]) ** 2
    return hypot(S[o + 1] - S[end + 1], S[o + 2] - S[end + 2], S[o + 3] - S[end + 3]) < near && 2 * Math.sqrt(turn) < turned
  }
  let last = n - 1
  while (last > 0 && rests(last - 1)) last--
  for (let c = 1; c < EACH; c++) S[last * EACH + c] = S[end + c]
  return { from: S[0], to: S[last * EACH], path: few(S, last, near, turned, pause) }
}

const spot = (S: readonly number[], k: number): Vec3 => [S[k * EACH + 1], S[k * EACH + 2], S[k * EACH + 3]]

/** Las claves que hacen falta de los apuntes 0 a `last`. */
function few(S: readonly number[], last: number, near: number, turned: number, pause: number): Path {
  const out: Path = { t: [], at: [], go: [], turn: [] }, put = (k: number): void => {
    out.t.push(S[k * EACH] - S[0])
    out.at.push(spot(S, k))
    out.turn.push([S[k * EACH + 4], S[k * EACH + 5], S[k * EACH + 6], S[k * EACH + 7]])
    out.go.push([[0, 0, 0], [0, 0, 0]])
  }
  put(0)
  for (let a = 0; a < last; ) {
    // Se dobla el tramo mientras valga y después se busca, partiendo, el más largo que vale
    let ok = 1, best = span(S, a, a + 1, near, turned, pause)!, bad = last - a + 1
    for (let l = 2; ; l *= 2) {
      const len = Math.min(l, last - a), fit = len > ok ? span(S, a, a + len, near, turned, pause) : null
      if (!fit) {
        if (len > ok) bad = len
        break
      }
      ;(ok = len), (best = fit)
      if (len < l) break
    }
    while (bad - ok > 1) {
      const m = (ok + bad) >> 1, fit = span(S, a, a + m, near, turned, pause)
      if (fit) (ok = m), (best = fit)
      else bad = m
    }
    out.go[out.go.length - 1][1] = best[0]
    put((a += ok))
    out.go[out.go.length - 1][0] = best[1]
  }
  return out
}

/** Las velocidades de salida y de llegada con las que una sola curva pasa por los apuntes de `a` a `b`, o null si no pasa. */
function span(S: readonly number[], a: number, b: number, near: number, turned: number, pause: number): [Vec3, Vec3] | null {
  const A = a * EACH, B = b * EACH, t0 = S[A], h = S[B] - t0, straight = [1, 2, 3].map((c) => (h > 0 ? (S[B + c] - S[A + c]) / h : 0)) as Vec3
  if (b - a < 2) return [straight, [...straight]]
  // Mientras algo está quieto no se apunta nada: una curva por encima de ese hueco lo movería sin que nadie lo viera
  for (let k = a; k < b; k++) if (S[(k + 1) * EACH] - S[k * EACH] > pause) return null
  if (b - a === 2) {
    // Por tres puntos pasa una parábola, y es la que hace algo que vuela
    const o = A + EACH, u = (S[o] - t0) / h, bend = [1, 2, 3].map((c) => (S[A + c] + (S[B + c] - S[A + c]) * u - S[o + c]) / (u * (1 - u) * h)) as Vec3
    return near4(S, a, b, turned) ? [straight.map((v, c) => v - bend[c]) as Vec3, straight.map((v, c) => v + bend[c]) as Vec3] : null
  }
  // Mínimos cuadrados: las dos velocidades que menos se apartan de lo de en medio
  let p = 0, q = 0, r = 0
  const x = [0, 0, 0], y = [0, 0, 0]
  for (let k = a + 1; k < b; k++) {
    const o = k * EACH, u = (S[o] - t0) / h, v = 1 - u, h10 = u * v * v * h, h11 = -u * u * v * h, h00 = v * v * (1 + 2 * u), h01 = u * u * (3 - 2 * u)
    p += h10 * h10
    q += h10 * h11
    r += h11 * h11
    for (let c = 0; c < 3; c++) {
      const left = S[o + 1 + c] - h00 * S[A + 1 + c] - h01 * S[B + 1 + c]
      x[c] += h10 * left
      y[c] += h11 * left
    }
  }
  const det = p * r - q * q, flat = !(det > 1e-9 * p * r), go = [0, 1, 2].map((c) => (flat ? straight[c] : (x[c] * r - y[c] * q) / det)) as Vec3, come = [0, 1, 2].map((c) => (flat ? straight[c] : (y[c] * p - x[c] * q) / det)) as Vec3
  for (let k = a + 1; k < b; k++) {
    const o = k * EACH, u = (S[o] - t0) / h, v = 1 - u, h10 = u * v * v * h, h11 = -u * u * v * h, h00 = v * v * (1 + 2 * u), h01 = u * u * (3 - 2 * u)
    let off = 0
    for (let c = 0; c < 3; c++) off += (h00 * S[A + 1 + c] + h10 * go[c] + h01 * S[B + 1 + c] + h11 * come[c] - S[o + 1 + c]) ** 2
    if (off > near * near) return null
  }
  return near4(S, a, b, turned) ? [go, come] : null
}

/** ¿Se puede ir del giro de un apunte al del otro, seguido, sin apartarse de los de en medio? */
function near4(S: readonly number[], a: number, b: number, turned: number): boolean {
  const A = a * EACH, B = b * EACH, t0 = S[A], h = S[B] - t0
  let cos = 0
  for (let c = 4; c < EACH; c++) cos += S[A + c] * S[B + c]
  // Más de un tercio de vuelta entre dos claves se podría entender por el otro lado
  if (cos < 0.5) return false
  const angle = Math.acos(Math.min(1, cos)), sin = Math.sin(angle)
  for (let k = a + 1; k < b; k++) {
    const o = k * EACH, u = (S[o] - t0) / h, ka = sin > 1e-7 ? Math.sin((1 - u) * angle) / sin : 1 - u, kb = sin > 1e-7 ? Math.sin(u * angle) / sin : u
    let turn = 0
    for (let c = 4; c < EACH; c++) turn += (ka * S[A + c] + kb * S[B + c] - S[o + c]) ** 2
    if (4 * turn > turned * turned) return false
  }
  return true
}
