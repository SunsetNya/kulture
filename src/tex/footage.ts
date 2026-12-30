// Un vídeo puesto en un material (una tele, un móvil, un cartel): qué fotograma toca en cada segundo de la escena. El material guarda
// cómo se llaman los fotogramas y a qué ritmo van; en un instante es el mismo material con la foto de ese fotograma, así que quien
// pinta no sabe de vídeos y solo se lee el que se ve. Aquí no se mira el disco: los archivos los busca reel.ts.

import type { Footage, Layer, Mask, Photo } from "./types.ts"

/** El archivo del fotograma `k` (de 0 en adelante). */
export const frameFile = ({ frames: [head, digits, tail], first }: Footage, k: number): string => head + String(first + k).padStart(digits, "0") + tail

/** Qué fotograma se ve en el segundo `t` de la escena. Antes de empezar, el primero; al acabar se queda en el último, o vuelve a empezar. */
export function frameAt(v: Footage, t: number): number {
  // Un pelo de más: 5 / 24 · 24 puede dar 4,9999999
  const k = Math.floor((t - (v.start ?? 0)) * v.fps + 1e-6)
  return k <= 0 ? 0 : v.loop ? k % v.count : Math.min(k, v.count - 1)
}
/** El segundo de la escena en que acaba. Lo que se repite sin fin cuenta una vuelta. */
export const footageEnd = (v: Footage): number => (v.start ?? 0) + v.count / v.fps

/** Las capas con cada una de sus fotos (también las de las máscaras) pasada por `f`; las mismas si ninguna cambia. */
export function withPhotos(layers: readonly Layer[], f: (p: Photo) => Photo): readonly Layer[] {
  const list = <T>(a: readonly T[], g: (x: T) => T): readonly T[] => { const b = a.map(g); return b.some((x, i) => x !== a[i]) ? b : a }
  const mask = (m: Mask): Mask => {
    if (typeof m !== "object") return m
    const out: Record<string, any> = { ...m }
    if (out.image) out.image = f(out.image)
    for (const k of ["and", "or"]) if (out[k]) out[k] = list(out[k] as Mask[], mask)
    if (out.not !== undefined) out.not = mask(out.not)
    if (out.with) { const w = Object.entries(out.with as Record<string, Mask>), b = w.map(([k, v]) => [k, mask(v)] as const); if (b.some(([, v], i) => v !== w[i][1])) out.with = Object.fromEntries(b) }
    return Object.entries(out).some(([k, v]) => v !== (m as Record<string, unknown>)[k]) ? (out as Mask) : m
  }
  return list(layers, (l) => {
    const photo = l.set.photo && f(l.set.photo), where = l.mask === undefined ? undefined : mask(l.mask)
    return photo === l.set.photo && where === l.mask ? l : { ...l, set: photo ? { ...l.set, photo } : l.set, ...(where === undefined ? {} : { mask: where }) }
  })
}

type Painted = { readonly layers?: readonly Layer[] }
/** Los vídeos que lleva un material. */
export function footageOf(m: Painted): Footage[] {
  const out: Footage[] = []
  withPhotos(m.layers ?? [], (p) => { if (p.video) out.push(p.video); return p })
  return out
}
/** Por qué fotograma va cada uno de sus vídeos, de 0 en adelante. */
export function framesOf(m: Painted): number[] {
  const out: number[] = []
  withPhotos(m.layers ?? [], (p) => { if (p.video) out.push(parseInt(p.maps.color!.slice(p.video.frames[0].length), 10) - p.video.first); return p })
  return out
}
const changed = <T extends Painted>(m: T, f: (p: Photo) => Photo): T => {
  const layers = m.layers && withPhotos(m.layers, f)
  return layers === m.layers ? m : { ...m, layers }
}
/** El material con el fotograma que toca en cada vídeo; él mismo si ya es ese. */
export const footageAt = <T extends Painted>(m: T, t: number): T => changed(m, (p) => {
  const color = p.video && frameFile(p.video, frameAt(p.video, t))
  return !color || color === p.maps.color ? p : { ...p, maps: { ...p.maps, color } }
})
/** El material con sus vídeos parados en el fotograma en que están. */
export const footageHeld = <T extends Painted>(m: T): T => changed(m, (p) => { const { video, ...still } = p; return video ? still : p })
