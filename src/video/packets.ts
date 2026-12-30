// Lo que sale de un codificador H.264 ajeno, puesto como lo guarda un MP4: cada trozo con lo que mide delante, y las dos fichas del flujo aparte.

import { Bits, packet } from "./bits.ts"
import { colours } from "./mp4.ts"

/** Las dos fichas de un flujo: la del vídeo y la de la imagen. */
export type Sets = readonly [sps: Uint8Array, pps: Uint8Array]
/** Un fotograma: sus trozos con la medida delante, si se puede empezar por él y, entonces, las fichas con las que se lee. */
export type Cut = { data: Uint8Array; key: boolean; sets?: Sets }

/** Parte un paquete por sus marcas (00 00 01). */
function pieces(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  let from = -1
  for (let i = 0; i + 2 < b.length; i++) {
    if (b[i + 2] > 1) {
      i += 2
      continue
    }
    if (b[i] || b[i + 1] || b[i + 2] !== 1) continue
    if (from >= 0) out.push(b.subarray(from, i))
    from = i + 3
    i += 2
  }
  if (from >= 0) out.push(b.subarray(from))
  // Los ceros de detrás son de la marca siguiente
  return out.map((p) => { let n = p.length; while (n && !p[n - 1]) n--; return p.subarray(0, n) }).filter((p) => p.length)
}

const known = new Map<string, Uint8Array>()
/** Lee el paquete de un fotograma. Lanza si no trae imagen. */
export function cut(b: Uint8Array, fps: readonly [number, number]): Cut {
  const parts = pieces(b), of = (kind: number): Uint8Array[] => parts.filter((p) => (p[0] & 31) === kind), image = parts.filter((p) => (p[0] & 31) === 1 || (p[0] & 31) === 5), key = of(5).length > 0, [sps] = of(7), [pps] = of(8)
  if (!image.length) throw new Error("un paquete sin imagen")
  const data = new Uint8Array(image.reduce((n, p) => n + p.length + 4, 0)), d = new DataView(data.buffer)
  let at = 0
  for (const p of image) {
    d.setUint32(at, p.length)
    data.set(p, at + 4)
    at += p.length + 4
  }
  if (!key || !sps || !pps) return { data, key }
  const id = `${fps.join("/")}|${sps.join()}`
  let own = known.get(id)
  if (!own) known.set(id, (own = told(sps, fps)))
  return { data, key, sets: [own, pps.slice()] }
}

/**
 * La ficha del vídeo, con sus colores y su ritmo dichos. Windows no los dice, y un reproductor que no mire la del archivo se los inventaría: por debajo de
 * 720 líneas suele suponer los de la tele antigua, y los rojos salen anaranjados.
 */
function told(sps: Uint8Array, fps: readonly [number, number]): Uint8Array {
  // Sin los 3 que se meten para que dentro no haya marcas
  const raw: number[] = []
  for (let i = 0, zeros = 0; i < sps.length; i++) {
    if (zeros >= 2 && sps[i] === 3) {
      zeros = 0
      continue
    }
    raw.push(sps[i])
    zeros = sps[i] ? 0 : zeros + 1
  }
  let at = 8
  const b = new Bits(64), bit = (): number => { const v = (raw[at >> 3] >> (7 - (at & 7))) & 1; if (at++ >= raw.length * 8) throw new Error("la ficha del vídeo está cortada"); return v }
  /** Copia `n` bits. */
  const same = (n: number): number => { let v = 0; for (let i = 0; i < n; i++) { const x = bit(); b.put(x, 1); v = v * 2 + x } return v }
  /** Copia un número de los de largo variable. */
  const vary = (): number => { let n = 0; while (!same(1)) n++; return 2 ** n - 1 + same(n) }
  const profile = same(8)
  same(16)
  vary()
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    if (vary() === 3) same(1)
    vary()
    vary()
    same(1)
    if (same(1)) throw new Error("una ficha con tablas propias")
  }
  vary()
  const order = vary()
  if (order === 0) vary()
  else if (order === 1) {
    same(1)
    vary()
    vary()
    for (let n = vary(); n > 0; n--) vary()
  }
  const back = vary()
  same(1)
  vary()
  vary()
  if (!same(1)) same(1)
  same(1)
  if (same(1)) for (let i = 0; i < 4; i++) vary()
  colours(b, fps, back)
  b.close()
  return packet(sps[0], b).subarray(4)
}
