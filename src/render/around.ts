// Lo que se ve con gafas o en una cúpula: la esfera entera o media, y dos ojos en la misma imagen. Qué se ha pedido, qué forma tiene la imagen y lo que se
// apunta en el archivo para que el visor de las gafas o la web sepan cómo ponerla.

import { KultureError } from "../core/errors.ts"
import type { PackOptions } from "./scene.ts"

export type Around = Pick<PackOptions, "round" | "stereo">
const LAYOUTS = ["side", "over"]

/** Lo que piden `panorama` y `stereo`. null: una imagen corriente. */
export function readAround({ panorama, stereo, ...req }: Record<string, any>): Around | null {
  if (panorama !== undefined && typeof panorama !== "boolean" && panorama !== 360 && panorama !== 180) throw new KultureError("bad_params", "`panorama` es true, la esfera entera alrededor de la cámara, o 180, la mitad de delante.", { path: "panorama", received: panorama, example: { panorama: true, camera: "centro", width: 4096, file: "fondo.exr" } })
  const round = panorama === 180 ? 180 : panorama ? 360 : undefined
  let eyes: Around["stereo"]
  if (stereo !== undefined && stereo !== false && stereo !== null) {
    const bad = (path: string, message: string, received: unknown): never => { throw new KultureError("bad_params", message, { path, received, example: { stereo: { apart: 0.064, layout: "side" } } }) }
    if (stereo !== true && (typeof stereo !== "object" || Array.isArray(stereo))) bad("stereo", "`stereo` es true, o { apart, meet, layout }.", stereo)
    const { apart, meet, layout = round === 360 ? "over" : "side", ...odd } = stereo === true ? {} : stereo as Record<string, any>
    for (const k of Object.keys(odd)) bad(`stereo.${k}`, `Parámetro desconocido "stereo.${k}".`, odd[k])
    if (apart !== undefined && !(typeof apart === "number" && apart > 0 && apart <= 100)) bad("stereo.apart", "`apart` son los metros de un ojo a otro (0.064, los de una persona).", apart)
    if (meet !== undefined && !(typeof meet === "number" && meet >= 0 && Number.isFinite(meet))) bad("stereo.meet", "`meet` son los metros a los que las dos imágenes coinciden (el plano de la pantalla); 0, miran en paralelo.", meet)
    if (!LAYOUTS.includes(layout)) bad("stereo.layout", "`layout` es side (una al lado de la otra) u over (la izquierda encima).", layout)
    eyes = { ...(apart === undefined ? {} : { apart }), ...(meet === undefined ? {} : { meet }), over: layout === "over" }
  }
  if (!round && !eyes) return null
  const what = round ? "panorama" : "stereo"
  for (const [k, why] of [...(round ? [["aspect", "la forma la pone la esfera, el doble de ancha que alta (y cuadrada, con 180)"]] : []), ["compare", "la foto es de una cámara normal"], ["material", "la muestra de un material es una sola cosa"], ["passes", "los pases son de una cámara normal"], ["drawn", "un dibujo es de una cámara normal"], ["titles", "un rótulo no sabe curvarse ni partirse en dos ojos"], ["layers", "las capas son de una cámara normal"]])
    if (req[k] !== undefined && req[k] !== false) throw new KultureError("bad_params", `\`${what}\` y \`${k}\` no van juntos: ${why}.`, { path: k })
  return { ...(round ? { round } : {}), ...(eyes ? { stereo: eyes } : {}) }
}

/** La forma de la imagen entera, si la de un ojo es `aspect` (la de la esfera, la suya). */
export const shapeOf = ({ round, stereo }: Around, aspect: number): number => (round ? round / 180 : aspect) * (stereo ? (stereo.over ? 0.5 : 2) : 1)
/** La de un ojo, si la de la imagen entera es `aspect`. */
export const eyeShape = ({ stereo }: Around, aspect: number): number => aspect * (stereo ? (stereo.over ? 2 : 0.5) : 1)

/** Lo que se añade al nombre: los visores de las gafas miran ahí antes que en ningún otro sitio. */
export const tagOf = ({ round, stereo }: Around): string => `${round ? `_${round}` : ""}${stereo ? (stereo.over ? "_TB" : "_LR") : ""}`

const xmp = (inside: string): string => `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/">${inside}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
/** Los datos de una foto de 360° (GPano): con ellos, los visores la abren ya redonda. Solo los hay para la esfera de un ojo. */
export function panoramaXMP({ round, stereo }: Around, width: number, height: number): string | null {
  if (!round || stereo) return null
  const full = round === 360 ? width : width * 2, tag = (k: string, v: unknown): string => `<GPano:${k}>${v}</GPano:${k}>`
  return xmp([["UsePanoramaViewer", "True"], ["ProjectionType", "equirectangular"], ["CroppedAreaImageWidthPixels", width], ["CroppedAreaImageHeightPixels", height], ["FullPanoWidthPixels", full], ["FullPanoHeightPixels", height], ["CroppedAreaLeftPixels", (full - width) / 2], ["CroppedAreaTopPixels", 0]].map(([k, v]) => tag(k as string, v)).join(""))
}
/** Lo mismo para la pista de un MP4, como lo escribe el inyector de Google (Spherical Video V1): lo lee casi todo. */
export function sphericalXML({ round, stereo }: Around): string | null {
  if (round !== 360) return null
  const tag = (k: string, v: string): string => `<GSpherical:${k}>${v}</GSpherical:${k}>`
  return `<?xml version="1.0"?><rdf:SphericalVideo xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:GSpherical="http://ns.google.com/videos/1.0/spherical/">${tag("Spherical", "true")}${tag("Stitched", "true")}${tag("StitchingSoftware", "Kulture")}${tag("ProjectionType", "equirectangular")}${stereo ? tag("StereoMode", stereo.over ? "top-bottom" : "left-right") : ""}</rdf:SphericalVideo>`
}
