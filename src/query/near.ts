// El punto más cercano de unos triángulos a otro punto, con números sueltos y listas tipadas: lo usan `Probe` y los hilos, y da lo mismo en los dos sitios.
//
// NO DEPENDE DEL ORDEN. Un punto cuyo sitio más cercano es una arista o un vértice está a la misma distancia de todas las caras que lo comparten, y ellas pueden
// mirar cada una a un lado (el borde de una tapa). Elegir la primera que salga haría que el resultado cambiara con el árbol, con la pregunta de antes o con el
// hilo que contesta. Gana la que mira más de frente a quien pregunta, que además es la que dice bien si está dentro o fuera; y a igualdad, la de menor número.

import { type BVH, HIT, HIT_SIZE } from "../render/types.ts"
import { lazily } from "../core/lazy.ts"

const bvh = lazily(import.meta.url)<typeof import("../render/bvh.ts")>("../render/bvh.ts")

const TODO = new Int32Array(256), FAR = new Float64Array(256)
/** Las caras que empatan a distancia, por si comparten el sitio. */
const MANY = 48, tieI = new Int32Array(MANY), tieD = new Float64Array(MANY), tieU = new Float64Array(MANY), tieV = new Float64Array(MANY)
/** Lo que deja `nearestIn`: el triángulo (su puesto en el árbol), su distancia al cuadrado y las coordenadas en él (de las esquinas 1 y 2). */
export const NEAR = { d: 0, u: 0, v: 0 }

/** Lo que se equivocan unas posiciones de 32 bits de ese tamaño. */
export const slackOf = (B: Float32Array): number => Math.max(Math.abs(B[0]), Math.abs(B[1]), Math.abs(B[2]), Math.abs(B[3]), Math.abs(B[4]), Math.abs(B[5])) * 2 ** -21

/**
 * Árbol en `B`, `I` (como en BVH) con los triángulos `T` (primera esquina y los dos lados) y su número de antes en `src`. `most`: lo más lejos que se mira, al
 * cuadrado. `slack`: de `slackOf`. `seed`: por qué triángulo empezar (el de la última pregunta: casi todo lo demás se descarta sin mirarlo), o −1. Devuelve el
 * puesto del triángulo, o −1.
 */
export function nearestIn(B: Float32Array, I: Int32Array, T: Float32Array, src: Uint32Array, slack: number, px: number, py: number, pz: number, most: number, seed: number): number {
  let best = most, room = most, leaf = -1, bu = 0, bv = 0, edge = false, ties = 0, sp = 1
  TODO[0] = 0
  FAR[0] = 0
  while (sp) {
    if (seed < 0 && FAR[--sp] > room) continue
    let o = TODO[sp] * 8
    // Se baja por la mitad más cercana hasta una hoja, y se apunta la otra
    let count = seed < 0 ? I[o + 7] : 1
    while (!count) {
      const l = I[o + 6], q = l * 8
      if (!(l > 0)) break
      let e = B[q] - px, f = px - B[q + 3], dl = 0, dr = 0
      if (e > 0) dl += e * e
      else if (f > 0) dl += f * f
      e = B[q + 1] - py
      f = py - B[q + 4]
      if (e > 0) dl += e * e
      else if (f > 0) dl += f * f
      e = B[q + 2] - pz
      f = pz - B[q + 5]
      if (e > 0) dl += e * e
      else if (f > 0) dl += f * f
      e = B[q + 8] - px
      f = px - B[q + 11]
      if (e > 0) dr += e * e
      else if (f > 0) dr += f * f
      e = B[q + 9] - py
      f = py - B[q + 12]
      if (e > 0) dr += e * e
      else if (f > 0) dr += f * f
      e = B[q + 10] - pz
      f = pz - B[q + 13]
      if (e > 0) dr += e * e
      else if (f > 0) dr += f * f
      const near = dl < dr ? dl : dr, other = dl < dr ? dr : dl
      if (near > room) break
      if (other <= room) {
        TODO[sp] = dl < dr ? l + 1 : l
        FAR[sp++] = other
      }
      o = dl < dr ? q : q + 8
      count = I[o + 7]
    }
    if (!(count > 0)) continue
    const first = seed < 0 ? I[o + 6] : seed
    seed = -1
    for (let i = first, end = i + count; i < end; i++) {
      // Punto más cercano de un triángulo: el de su plano si cae dentro; si no, el mejor de sus tres lados
      const t = i * 9, abx = T[t + 3], aby = T[t + 4], abz = T[t + 5], acx = T[t + 6], acy = T[t + 7], acz = T[t + 8]
      const apx = px - T[t], apy = py - T[t + 1], apz = pz - T[t + 2]
      const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
      const d00 = abx * abx + aby * aby + abz * abz, d01 = abx * acx + aby * acy + abz * acz, d11 = acx * acx + acy * acy + acz * acz
      const den = d00 * d11 - d01 * d01
      let u = den > 0 ? (d11 * d1 - d01 * d2) / den : 0, v = den > 0 ? (d00 * d2 - d01 * d1) / den : 0, d = 0, rim = false
      if (u < 0 || v < 0 || u + v > 1 || !(den > 0)) {
        rim = true
        let ab = d00 > 0 ? d1 / d00 : 0, ac = d11 > 0 ? d2 / d11 : 0
        const bb = d00 - 2 * d01 + d11
        let bc = bb > 0 ? (d00 - d01 - d1 + d2) / bb : 0
        ab = ab < 0 ? 0 : ab > 1 ? 1 : ab
        ac = ac < 0 ? 0 : ac > 1 ? 1 : ac
        bc = bc < 0 ? 0 : bc > 1 ? 1 : bc
        let ex = apx - ab * abx, ey = apy - ab * aby, ez = apz - ab * abz
        d = ex * ex + ey * ey + ez * ez
        u = ab
        v = 0
        ex = apx - ac * acx
        ey = apy - ac * acy
        ez = apz - ac * acz
        let q = ex * ex + ey * ey + ez * ez
        if (q < d) {
          d = q
          u = 0
          v = ac
        }
        const cb = 1 - bc
        ex = apx - cb * abx - bc * acx
        ey = apy - cb * aby - bc * acy
        ez = apz - cb * abz - bc * acz
        q = ex * ex + ey * ey + ez * ez
        if (q < d) {
          d = q
          u = cb
          v = bc
        }
      } else {
        const ex = apx - u * abx - v * acx, ey = apy - u * aby - v * acy, ez = apz - u * abz - v * acz
        d = ex * ex + ey * ey + ez * ez
      }
      if (d > room || (leaf < 0 && !(d < most))) continue
      if (leaf < 0 || d < best || (d === best && src[i] < src[leaf])) {
        const wide = d + slack * (2 * Math.sqrt(d) + slack)
        // Lo apuntado antes queda ya demasiado lejos
        if (best > wide) ties = 0
        best = d
        room = wide
        leaf = i
        bu = u
        bv = v
        edge = rim
      }
      if (ties < MANY) {
        tieI[ties] = i
        tieD[ties] = d
        tieU[ties] = u
        tieV[ties++] = v
      }
    }
  }
  if (leaf < 0) return -1
  if (edge && ties > 1) {
    // En un borde: de las caras que llegan a ese mismo sitio, la que mira más de frente
    const o = leaf * 9, x = T[o] + bu * T[o + 3] + bv * T[o + 6], y = T[o + 1] + bu * T[o + 4] + bv * T[o + 7], z = T[o + 2] + bu * T[o + 5] + bv * T[o + 8], wx = px - x, wy = py - y, wz = pz - z, same = 16 * slack * slack
    let most = facing(T, leaf, wx, wy, wz)
    for (let k = 0; k < ties; k++) {
      const i = tieI[k], t = i * 9, u = tieU[k], v = tieV[k]
      if (i === leaf || tieD[k] > room) continue
      const ex = T[t] + u * T[t + 3] + v * T[t + 6] - x, ey = T[t + 1] + u * T[t + 4] + v * T[t + 7] - y, ez = T[t + 2] + u * T[t + 5] + v * T[t + 8] - z
      if (ex * ex + ey * ey + ez * ez > same) continue
      const f = facing(T, i, wx, wy, wz)
      if (f > most || (f === most && src[i] < src[leaf])) {
        most = f
        leaf = i
        bu = u
        bv = v
      }
    }
  }
  NEAR.d = best
  NEAR.u = bu
  NEAR.v = bv
  return leaf
}
/** Lo de frente que mira una cara hacia un lado, en pasos de una millonésima: dos que miran igual empatan, aunque la última cifra baile. */
function facing(T: Float32Array, i: number, x: number, y: number, z: number): number {
  const t = i * 9, nx = T[t + 4] * T[t + 8] - T[t + 5] * T[t + 7], ny = T[t + 5] * T[t + 6] - T[t + 3] * T[t + 8], nz = T[t + 3] * T[t + 7] - T[t + 4] * T[t + 6], l = Math.sqrt((nx * nx + ny * ny + nz * nz) * (x * x + y * y + z * z))
  return l > 0 ? Math.round((Math.abs(nx * x + ny * y + nz * z) / l) * 1e6) : -1
}

/** El árbol de una superficie y sus triángulos, con su número de antes. */
export type Ordered = { B: Float32Array; I: Int32Array; T: Float32Array; src: Uint32Array; slack: number }
/** Una superficie donde buscar: con las posiciones y normales de sus esquinas (9 números por triángulo). */
export type Skin = Ordered & { P: Float32Array; N: Float32Array }
/** Muchos puntos de una vez: tres números por punto en `Q`; de cada uno, su triángulo (o −1) y tres números: u, v y la distancia. */
export type NearTask = { skin: Ordered; Q: Float64Array; tri: Int32Array; at: Float64Array }
export function nearestMany({ skin: { B, I, T, src, slack }, Q, tri, at }: NearTask, from: number, to: number): void {
  for (let k = from, last = -1; k < to; k++) {
    const leaf = nearestIn(B, I, T, src, slack, Q[k * 3], Q[k * 3 + 1], Q[k * 3 + 2], Infinity, last)
    tri[k] = leaf < 0 ? -1 : src[leaf]
    if (leaf < 0) continue
    last = leaf
    at[k * 3] = NEAR.u
    at[k * 3 + 1] = NEAR.v
    at[k * 3 + 2] = Math.sqrt(NEAR.d)
  }
}

/** Lo que falta desde un punto hasta la caja de una superficie, al cuadrado: 0 si está dentro. */
export function away(B: Float32Array, x: number, y: number, z: number): number {
  const a = Math.max(B[0] - x, x - B[3], 0), b = Math.max(B[1] - y, y - B[4], 0), c = Math.max(B[2] - z, z - B[5], 0)
  return a * a + b * b + c * c
}
/** ¿Queda el punto por dentro del triángulo `t` de una superficie, según su normal en (u, v)? */
function behind({ P, N }: Skin, t: number, u: number, v: number, x: number, y: number, z: number): boolean {
  const w = 1 - u - v, o = t * 9, nx = w * N[o] + u * N[o + 3] + v * N[o + 6], ny = w * N[o + 1] + u * N[o + 4] + v * N[o + 7], nz = w * N[o + 2] + u * N[o + 5] + v * N[o + 8]
  return (x - (w * P[o] + u * P[o + 3] + v * P[o + 6])) * nx + (y - (w * P[o + 1] + u * P[o + 4] + v * P[o + 7])) * ny + (z - (w * P[o + 2] + u * P[o + 5] + v * P[o + 8])) * nz < 0
}
/**
 * El punto más cercano entre varias superficies, contando como negativo lo que está por dentro: de cada punto, además, de cuál es (`which`). Fuera de la caja
 * de una no se puede estar dentro de ella, y si queda más lejos que lo que ya hay, no se mira. Se empieza por la que ganó la última vez, que suele volver a
 * ganar; a igualdad, la primera de la lista. `reach`: a quien no tenga ninguna a menos de esto no le importa cuál es, y se queda sin ella.
 */
export type AllTask = { skins: Skin[]; Q: Float64Array; reach: number; which: Int32Array; tri: Int32Array; at: Float64Array }
export function nearestOfMany({ skins, Q, reach, which, tri, at }: AllTask, from: number, to: number): void {
  const order = skins.map((_, i) => i), last = skins.map(() => -1)
  for (let k = from; k < to; k++) {
    const x = Q[k * 3], y = Q[k * 3 + 1], z = Q[k * 3 + 2]
    let far = Infinity, won = -1
    which[k] = tri[k] = -1
    if (reach < Infinity) {
      // Con encontrar algo más cerca que eso ya se sabe que hay que mirarlo bien
      let any = false
      for (let i = 0; i < order.length && !any; i++) { const s = order[i], { B, I, T, src, slack } = skins[s]; any = away(B, x, y, z) < reach * reach && nearestIn(B, I, T, src, slack, x, y, z, reach * reach, last[s]) >= 0 }
      if (!any) continue
    }
    for (let i = 0; i < order.length; i++) {
      const s = order[i], skin = skins[s], a = away(skin.B, x, y, z)
      if (a > 0 && (far <= 0 || a > far * far)) continue
      const most = a > 0 && far < Infinity ? far * (1 + 1e-9) + 1e-12 : Infinity, leaf = nearestIn(skin.B, skin.I, skin.T, skin.src, skin.slack, x, y, z, most * most, last[s])
      if (leaf < 0) continue
      last[s] = leaf
      const { u, v } = NEAR, t = Math.sqrt(NEAR.d), d = a <= 0 && behind(skin, skin.src[leaf], u, v, x, y, z) ? -t : t
      if (d > far || (d === far && s > order[won])) continue
      far = d
      won = i
      which[k] = s
      tri[k] = skin.src[leaf]
      at[k * 3] = u
      at[k * 3 + 1] = v
      at[k * 3 + 2] = t
    }
    if (won > 0) {
      const s = order[won]
      order[won] = order[0]
      order[0] = s
    }
  }
}

/** Lo que hay que subir desde cada punto de `Q`, hacia `up`, para quedar por encima de todo lo que tenga delante a menos de `most`. */
export type CoverTask = { skins: Ordered[]; Q: Float64Array; up: Float64Array; most: number; out: Float64Array }
const HITS = new Float64Array(HIT_SIZE)
export function coverMany({ skins, Q, up, most, out }: CoverTask, from: number, to: number): void {
  const trees = skins.map((s): BVH => ({ nodesF: s.B, nodesI: s.I, tri: s.T, triSrc: s.src }))
  for (let k = from; k < to; k++) {
    const x = Q[k * 3], y = Q[k * 3 + 1], z = Q[k * 3 + 2], dx = up[k * 3], dy = up[k * 3 + 1], dz = up[k * 3 + 2]
    let high = 0
    for (const tree of trees) for (let t = 1e-5, n = 0; n < 8; n++) {
      if (!bvh().intersectBVH(tree, x + dx * t, y + dy * t, z + dz * t, dx, dy, dz, 0, most - t, HITS)) break
      t += HITS[HIT.T] + 1e-5
      high = Math.max(high, t)
    }
    out[k] = high
  }
}
