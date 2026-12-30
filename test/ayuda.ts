// Lo que comparten las pruebas con imágenes: pintar una dentro de proyectos/ y saber qué color sale en un punto.

import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { encodePNG } from "../src/look/png.ts"
import { linearToHex } from "../src/tex/color.ts"

export const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
export const ok = (r: any) => {
  assert.equal(r.ok, true, JSON.stringify(r.error))
  return r
}

export type Pixel = (x: number, y: number) => number[]
export function png(w: number, h: number, pixel: Pixel): Buffer {
  const channels = pixel(0, 0).length as 1 | 3 | 4, data = new Uint8Array(w * h * channels)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(pixel(x, y), (y * w + x) * channels)
  return encodePNG(w, h, data, channels)
}
/** Escribe un archivo dentro de proyectos/. */
export function put(k: Kulture, file: string, data: Uint8Array | string): string {
  const full = join(k.root, "proyectos", file)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, data)
  return full
}
/** Escribe una imagen dentro de proyectos/. */
export const paint = (k: Kulture, file: string, w: number, h: number, pixel: Pixel): string => put(k, file, png(w, h, pixel))

export const RED = [220, 40, 40], GREEN = [40, 180, 60], BLUE = [40, 60, 210], YELLOW = [230, 210, 40]
/** Cuatro cuartos: arriba rojo y verde, abajo azul y amarillo. */
export const quarters: Pixel = (x, y) => (y < 32 ? (x < 32 ? RED : GREEN) : x < 32 ? BLUE : YELLOW)
const NAMES: [string, number[]][] = [["rojo", RED], ["verde", GREEN], ["azul", BLUE], ["amarillo", YELLOW]]
/** El nombre del cuarto al que se parece un color (lineal), o su código si no es ninguno. */
export const nameOf = (c: ArrayLike<number>): string => {
  const hex = linearToHex(c[0], c[1], c[2]), rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return NAMES.map(([n, v]) => ({ n, d: Math.hypot(v[0] - rgb[0], v[1] - rgb[1], v[2] - rgb[2]) })).sort((a, b) => a.d - b.d).find((e) => e.d < 12)?.n ?? hex
}

/** Un JPEG de 16 × 16 hecho con otro programa: izquierda roja, derecha azul. */
export const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwMEBAQFBgoGBgUFBgwICQcKDgwPDg4MDQ0PERYTDxAVEQ0NExoTFRcYGRkZDxIbHRsYHRYYGRj/2wBDAQQEBAYFBgsGBgsYEA0QGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBj/wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAIBv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ACFClUPzkDkgA2Yw/OQOX//Z", "base64")
