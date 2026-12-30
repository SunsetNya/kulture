// Las cuentas de los pesos automáticos (weights.ts), vértice a vértice y con números sueltos: las hace un hilo o se reparten entre los del corro
// (side/pool.ts), y salen igual. Aquí no se decide nada nuevo: qué significa cada paso está en weights.ts.

import { hypot } from "../math/vec.ts"
import { type Wide, rays } from "../query/wide.ts"

/** Cuántos huesos se guardan por vértice mientras se calcula. */
export const NEAR = 6
/** Cómo cae el peso con la distancia: (d_min / d)^FALLOFF. */
export const FALLOFF = 4
/** Por debajo de esto (relativo al hueso más cercano) un hueso no cuenta. */
export const CUT = 0.02
/** A partir de cuántas veces la distancia del más cercano queda por debajo de CUT, con un pelo de margen. */
const FAR = CUT ** (-1 / FALLOFF) * 1.0001
/** Lo que pierde un vecino de un hueso rígido con cada vértice que se sale más de su tronco que del rígido. */
const STEEP = 8
/** Lo deprisa que acaba la transición dentro de un hueso rígido: más estira la nuca al agachar la cabeza; menos, tuerce la barbilla. */
const CRISP = 2

/** Los huesos en listas de números. */
export type Frame = {
  n: number
  /** Ocho por hueso: cabeza, de la cabeza a la punta, lo que mide al cuadrado y lo que mide. */
  sides: Float64Array
  /** Cuánto cuenta de más lo que queda antes de la cabeza y después de la punta. */
  corner: Float64Array
  /** Lo que hay por el esqueleto de cada uno a cada uno. */
  detour: Float64Array
  /** De quién cuelga, o −1. */
  parent: Int32Array
  rigid: Uint8Array
  /** El tronco de cada uno: centro y grosor (negativo, no se sabe). Sin huesos rígidos, null. */
  trunk: Float64Array | null
}
export type PullTask = {
  P: Float64Array
  /** Hacia dónde mira cada vértice. */
  N: Float64Array | null
  frame: Frame
  /** El árbol de la malla, para saber qué huesos quedan tapados. */
  tree: Wide | null
  /** Lo que sale: NEAR huesos y pesos por vértice, y si es dudoso. */
  bone: Int32Array
  pull: Float32Array
  doubt: Uint8Array
}

const C = new Float64Array(3)
/** El punto de un hueso más cercano a otro, en C, y a qué distancia queda. */
function reach(S: Float64Array, i: number, px: number, py: number, pz: number): number {
  const o = i * 8, ax = S[o], ay = S[o + 1], az = S[o + 2], ux = S[o + 3], uy = S[o + 4], uz = S[o + 5], l2 = S[o + 6]
  let t = l2 > 1e-18 ? ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  C[0] = ax + ux * t
  C[1] = ay + uy * t
  C[2] = az + uz * t
  return hypot(px - C[0], py - C[1], pz - C[2])
}
/** Cuántas veces su grosor se sale un punto del tronco de un hueso. */
function beyond(S: Float64Array, trunk: Float64Array, b: number, px: number, py: number, pz: number): number {
  const r = trunk[b * 4 + 3]
  if (r < 0) return 1
  reach(S, b, px, py, pz)
  return Math.max(1, hypot(px - C[0] - trunk[b * 4], py - C[1] - trunk[b * 4 + 1], pz - C[2] - trunk[b * 4 + 2]) / Math.max(r, 1e-9))
}

const FEW = NEAR + 1, top = new Int32Array(FEW), eff = new Float64Array(FEW), raw = new Float64Array(FEW), facing = new Float64Array(FEW), rank = new Int32Array(FEW)
/** De cada vértice, los huesos que tiene cerca y a la vista, y cuánto tira cada uno. */
export function pulls({ P, N, frame, tree, bone, pull, doubt }: PullTask, start: number, end: number): void {
  const { n: nb, sides: S, corner, detour, parent, rigid, trunk } = frame, few = Math.min(FEW, nb), dist = new Float64Array(nb), shade = new Int32Array(nb), look = tree && rays(tree)
  /**
   * Un hueso que se ve hacia fuera es de otra parte: la mano que cuelga junto a la cadera, el muslo desde los dedos. Si se une al de
   * dentro (`own`) cuenta cerca de la articulación y cada vez menos lejos de ella: el brazo mueve el hombro, no el costado.
   */
  const apart = (px: number, py: number, pz: number, i: number, own: number): number => {
    if (own < 0) return 4 * dist[i]
    const away = 4 * Math.max(dist[i], dist[own]), joint = parent[i] === own ? i : parent[own] === i ? own : -1
    if (joint < 0) return away
    reach(S, i, px, py, pz)
    const t = Math.min(1, Math.max(0, (hypot(C[0] - S[joint * 8], C[1] - S[joint * 8 + 1], C[2] - S[joint * 8 + 2]) / Math.max(dist[own], 1e-9) - 0.2) / 0.6))
    return dist[i] + (away - dist[i]) * t * t * (3 - 2 * t)
  }
  for (let v = start; v < end; v++) {
    const px = P[v * 3], py = P[v * 3 + 1], pz = P[v * 3 + 2]
    let held = 0
    for (let i = 0, o = 0; i < nb; i++, o += 8) {
      const qx = px - S[o], qy = py - S[o + 1], qz = pz - S[o + 2], ux = S[o + 3], uy = S[o + 4], uz = S[o + 5], l2 = S[o + 6], along = qx * ux + qy * uy + qz * uz
      let t = l2 > 1e-18 ? along / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = px - (S[o] + ux * t), ey = py - (S[o + 1] + uy * t), ez = pz - (S[o + 2] + uz * t)
      let d = Math.sqrt(ex * ex + ey * ey + ez * ez)
      const before = corner[i * 2], after = corner[i * 2 + 1]
      if (before || after) {
        const l = S[o + 7], s = along / l, past = s < 0 ? -s : s - l, extra = s < 0 ? before : after
        if (past > 0 && extra > 0) d = Math.sqrt(d * d + extra * past * past)
      }
      dist[i] = d
      // Uno más de los que se guardan: su peso es el «suelo» que se resta a los demás. Así, cuando dos vecinos
      // tienen candidatos distintos, el que entra o sale lo hace con peso 0 y no abre una costura en la malla.
      if (held === few && !(d < dist[top[few - 1]])) continue
      let k = held < few ? held++ : few - 1
      for (; k > 0 && dist[top[k - 1]] > d; k--) top[k] = top[k - 1]
      top[k] = i
    }
    let dmin = Infinity, first = -1, sure = Infinity, inside = !N
    if (trunk) for (let k = 0; k < few; k++) if (rigid[top[k]]) inside = true
    const plain = !inside
    // `facing`: hacia dónde queda cada hueso que se ve (negativo, hacia dentro); 2, no se ve
    for (let k = 0; k < few; k++) {
      const i = top[k]
      let d = dist[i]
      facing[k] = 2
      // Tan lejos que no va a pesar, se vea o no, y ya se sabe cuál es el de dentro: no hace falta el rayo
      if (!(plain && inside && d > FAR * sure) && look && d > 1e-9) {
        // ¿Hay superficie entre el vértice y el hueso? Entonces ese hueso es de otra parte del cuerpo
        const far = Math.max(reach(S, i, px, py, pz), 1e-9), dx = (C[0] - px) / far, dy = (C[1] - py) / far, dz = (C[2] - pz) / far, e = Math.max(1e-6, far * 1e-3)
        // Se mira antes donde quedó tapado ese mismo hueso la última vez: suele taparlo también desde el vértice de al lado
        const over = look(shade[i], px + dx * e, py + dy * e, pz + dz * e, dx, dy, dz, far - 2 * e)
        if (over) {
          shade[i] = over
          d *= 4
          sure = Math.min(sure, d)
        } else {
          facing[k] = N ? dx * N[v * 3] + dy * N[v * 3 + 1] + dz * N[v * 3 + 2] : -1
          if (plain && !inside && facing[k] < -0.2) {
            inside = true
            sure = Math.min(sure, d)
          }
        }
      }
      eff[k] = d
      if (d < dmin) {
        dmin = d
        first = i
      }
    }
    // El de dentro: el primero que se ve claramente hacia dentro. Lo que se ve al ras no lo está, si hay otro que sí: es el brazo visto desde un lado del pecho
    let own = -1, deep = false, aside = false
    for (let k = 0; k < few && !deep; k++) if (facing[k] < -0.2) {
      own = top[k]
      deep = true
    }
    for (let k = 0; k < few && own < 0; k++) if (facing[k] < 0) own = top[k]
    for (let k = 0, least = deep ? -0.2 : 0; k < few; k++) {
      if (!(facing[k] >= least && facing[k] < 2)) continue
      aside = true
      if (top[k] !== own) eff[k] = apart(px, py, pz, top[k], own)
    }
    if (aside) {
      dmin = Infinity
      for (let k = 0; k < few; k++) if (eff[k] < dmin) {
        dmin = eff[k]
        first = top[k]
      }
    }
    // Y el que está cerca, pero solo se llega a él dando un rodeo: el muslo desde la yema de un dedo, un dedo desde el de al lado
    for (let k = 0; k < few; k++) if (detour[first * nb + top[k]] > 3 * (dist[top[k]] + dist[first])) eff[k] *= 4
    if (first !== top[0]) doubt[v] = 1
    dmin = Math.max(dmin, 1e-9)
    // Cae rápido con la distancia: manda el hueso más cercano y solo los parecidos comparten
    for (let k = 0; k < few; k++) raw[k] = Math.pow(dmin / Math.max(eff[k], 1e-9), FALLOFF)
    // Un hueso rígido se queda con lo que a sus vecinos les pilla más lejos que su grosor: la barbilla está cerca del
    // cuello, pero no es cuello. Los demás se reparten el resto como antes
    if (trunk) for (let k = 0; k < few; k++) {
      if (!rigid[top[k]] || !(raw[k] > 0)) continue
      // El pecho también queda lejos de su hueso, pero mucho más de la cabeza: cuenta solo lo que se sale de más
      const mine = beyond(S, trunk, top[k], px, py, pz)
      let all = 0, kept = 0
      for (let j = 0; j < few; j++) {
        if (j === k) continue
        all += raw[j]
        kept += raw[j] / Math.max(1, beyond(S, trunk, top[j], px, py, pz) / mine) ** STEEP
      }
      if (!(all > 0)) continue
      // De la articulación hacia el cuello se reparte como siempre (un cuello se retuerce poco a poco); hacia el cráneo, deprisa
      const q = kept / raw[k], share = 1 / (1 + (q < 1 ? q ** CRISP : q)), rest = (1 - share) / all
      let most = -Infinity
      for (let j = 0; j < few; j++) {
        raw[j] = j === k ? share : raw[j] * rest
        if (raw[j] > most) most = raw[j]
      }
      for (let j = 0; j < few; j++) raw[j] /= most
    }
    let floor = few > NEAR ? Infinity : 0
    if (few > NEAR) for (let k = 0; k < few; k++) if (raw[k] < floor) floor = raw[k]
    // De más a menos, y a igualdad el más cercano
    for (let k = 0, least = Math.max(floor, CUT); k < few; k++) {
      const x = (raw[k] -= least)
      let j = k
      for (; j > 0 && raw[rank[j - 1]] < x; j--) rank[j] = rank[j - 1]
      rank[j] = k
    }
    for (let k = 0; k < few && k < NEAR; k++) {
      if (!(raw[rank[k]] > 0)) break
      bone[v * NEAR + k] = top[rank[k]]
      pull[v * NEAR + k] = raw[rank[k]]
    }
  }
}

export type BlendTask = {
  /** Los vecinos de cada vértice, entre `deg[v]` y `deg[v + 1]`. */
  deg: Uint32Array
  adj: Uint32Array
  bones: number
  doubt: Uint8Array
  bone: Int32Array
  pull: Float32Array
  /** Lo que suman los pesos de cada vértice: lo leen todos sus vecinos. */
  sum: Float64Array
}
/** Pone en un vértice la media de sus vecinos; con `ok`, solo de los ya resueltos. Es lo que `ease.ts` hace deprisa. */
export function blender({ deg, adj, doubt, bones, bone, pull, sum }: BlendTask): (v: number, ok: boolean) => void {
  const acc = new Float64Array(bones), touched = new Int32Array(bones)
  return (v, ok) => {
    const from = deg[v], end = deg[v + 1]
    let many = 0, count = end - from
    if (ok) {
      count = 0
      for (let j = from; j < end; j++) if (!doubt[adj[j]]) count++
    }
    const part = 1 / count
    for (let j = from; j < end; j++) {
      const at = adj[j]
      if (ok && doubt[at]) continue
      const o = at * NEAR, tot = sum[at]
      if (!(tot > 0)) continue
      for (let k = o; k < o + NEAR; k++) {
        const b = bone[k]
        // Van seguidos y de más a menos: detrás de un hueco no hay nada
        if (b < 0) break
        const wt = (part * pull[k]) / tot
        if (!(wt > 0)) continue
        if (acc[b] === 0) touched[many++] = b
        acc[b] += wt
      }
    }
    if (!many) return
    // De más a menos, y a igualdad en el orden en que han salido
    for (let i = 1; i < many; i++) {
      const t = touched[i], a = acc[t]
      let k = i
      for (; k > 0 && acc[touched[k - 1]] < a; k--) touched[k] = touched[k - 1]
      touched[k] = t
    }
    let all = 0
    for (let k = 0, o = v * NEAR; k < NEAR; k++, o++) {
      bone[o] = k < many ? touched[k] : -1
      pull[o] = k < many ? acc[touched[k]] : 0
      all += pull[o]
    }
    sum[v] = all
    for (let i = 0; i < many; i++) acc[touched[i]] = 0
  }
}
export type FourTask = { bone: Int32Array; pull: Float32Array; idx: Uint16Array; w: Float32Array }
/** Los cuatro que más pesan, normalizados. */
export function strongestFour({ bone, pull, idx, w }: FourTask, start: number, end: number): void {
  const B = new Int32Array(NEAR), X = new Float64Array(NEAR)
  for (let v = start; v < end; v++) {
    let n = 0
    for (let o = v * NEAR; o < v * NEAR + NEAR; o++) {
      const x = pull[o]
      if (bone[o] < 0 || !(x > 0)) continue
      let k = n++
      for (; k > 0 && X[k - 1] < x; k--) {
        X[k] = X[k - 1]
        B[k] = B[k - 1]
      }
      X[k] = x
      B[k] = bone[o]
    }
    // Se resta el quinto para que dejar fuera un hueso no cree un salto entre vecinos
    const fifth = n > 4 ? X[4] : 0, m = Math.min(4, n)
    let sum = 0
    for (let k = 0; k < m; k++) sum += X[k] - fifth
    for (let k = 0; k < m; k++) {
      idx[v * 4 + k] = B[k]
      w[v * 4 + k] = sum > 0 ? (X[k] - fifth) / sum : k === 0 ? 1 : 0
    }
  }
}
