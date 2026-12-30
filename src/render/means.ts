// Lo que vale de media cada material de un objeto: es lo que se usa en los rebotes, donde el detalle fino no se aprecia. Se saca preguntando a su textura en
// unos cuantos puntos de su superficie, así que puede hacerlo un hilo (ready.ts).

import { gid } from "../core/ident.ts"
import type { TriBuffers } from "../mesh/triangles.ts"
import { m4 } from "../math/vec.ts"
import { compileTexture, setFootprint } from "../tex/eval.ts"
import { surfaceSamples } from "../tex/prepare.ts"
import { SURF, SURF_SIZE, type TexPrep } from "../tex/types.ts"

const means = new WeakMap<TriBuffers, Map<string, Float64Array>>()
const keyOf = (prep: TexPrep): string => `${prep.kin}|${prep.toTex.join()}`
/** Cómo se llaman entre lo común a todos los hilos (common.ts). `kin` empieza por el número de los triángulos, que en cada hilo son otros: el de su lista es el mismo. */
export const meansName = (prep: TexPrep, rest: TriBuffers): string => `medias ${gid(rest.corner)}${prep.kin.slice(prep.kin.indexOf("|"))}|${prep.toTex.join()}`
/** Las que dan el mismo valor medio: apenas cambia de una copia a otra algo mayor, y vale el mismo cada cuarto de octava. */
export const likeness = (prep: TexPrep): string => `${prep.like}|${Math.round(-Math.log2(prep.unit.k) * 4)}`
/** ¿Son lisos todos sus materiales? Entonces no hay nada que promediar. */
export const isPlain = (prep: TexPrep): boolean => prep.slots.every((m) => !m.layers?.length && !m.pieces)
export const hasMeans = (prep: TexPrep, rest: TriBuffers): boolean => !!means.get(rest)?.has(keyOf(prep))
/** Guarda las de una forma: las hechas aquí o las que trae un hilo. */
export function adoptMeans(prep: TexPrep, rest: TriBuffers, made: Float64Array): void {
  let by = means.get(rest)
  if (!by) means.set(rest, (by = new Map()))
  if (by.size >= 12) by.delete(by.keys().next().value!)
  by.set(keyOf(prep), made)
}

/** Valor medio de cada ranura de un objeto: lo que se usa en los rebotes, donde el detalle fino no se aprecia. */
export function slotMeans(prep: TexPrep, rest: TriBuffers): Float64Array {
  const known = means.get(rest)?.get(keyOf(prep))
  if (known) return known
  const tex = compileTexture(prep), nslots = prep.slots.length, m = prep.toTex, tn = m4.normalMatrix(m)
  const slotMean = new Float64Array(nslots * SURF_SIZE), counts = new Float64Array(nslots), weights = new Float64Array(nslots), out = new Float64Array(SURF_SIZE)
  const S = surfaceSamples(rest, isPlain(prep) ? 0 : Math.min(256, Math.max(32, nslots * 48)), 7)
  // Cada toma vale por el trozo de superficie que le toca
  setFootprint(prep.D * Math.sqrt(6 / Math.max(1, S.count)))
  for (let i = 0; i < S.count; i++) {
    const slot = S.slot[i] < nslots ? S.slot[i] : 0
    if (tex.flat(slot)) continue
    const px = S.p[i * 3], py = S.p[i * 3 + 1], pz = S.p[i * 3 + 2], nx = S.n[i * 3], ny = S.n[i * 3 + 1], nz = S.n[i * 3 + 2]
    let qx = tn[0] * nx + tn[4] * ny + tn[8] * nz, qy = tn[1] * nx + tn[5] * ny + tn[9] * nz, qz = tn[2] * nx + tn[6] * ny + tn[10] * nz
    const l = Math.hypot(qx, qy, qz) || 1
    qx /= l
    qy /= l
    qz /= l
    tex.surface(slot, m[0] * px + m[4] * py + m[8] * pz + m[12], m[1] * px + m[5] * py + m[9] * pz + m[13], m[2] * px + m[6] * py + m[10] * pz + m[14], qx, qy, qz, S.tri[i], 0, out)
    // Lo que hay en los huecos de una foto recortada (su fondo) no se ve: no cuenta para el color
    const w = Math.max(1e-4, out[SURF.OPACITY])
    for (let k = 0; k < SURF_SIZE; k++) slotMean[slot * SURF_SIZE + k] += k === SURF.OPACITY ? out[k] : out[k] * w
    weights[slot] += w
    counts[slot]++
  }
  for (let s = 0; s < nslots; s++) {
    if (counts[s]) for (let k = 0; k < SURF_SIZE; k++) slotMean[s * SURF_SIZE + k] /= k === SURF.OPACITY ? counts[s] : weights[s]
    else {
      // Un material liso vale lo mismo en todas partes
      tex.surface(s, 0, 0, 0, 0, 0, 1, 0, 1, out)
      slotMean.set(out, s * SURF_SIZE)
    }
  }
  setFootprint(0)
  adoptMeans(prep, rest, slotMean)
  return slotMean
}
