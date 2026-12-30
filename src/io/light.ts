// Imágenes con toda la luz (.exr, .hdr y .tif de reales): como luz, para un entorno, o como una foto corriente, para una textura o una referencia.

import { KultureError } from "../core/errors.ts"
import { readHDR } from "../render/hdr.ts"
import { exrChannels, isEXR, readEXR } from "./exr.ts"
import { bc6 } from "./bptc.ts"
import { type Image, isBC6 } from "./image.ts"
import { isTIFF, readTIFF } from "./tiff.ts"

/** Luz por filas de arriba abajo, y lo que tapa cada punto, si lo dice (los colores van entonces multiplicados por ello). */
export type Light = { width: number; height: number; rgb: Float32Array; alpha: Float32Array | null; /** Solo tiene un canal. */ gray: boolean }

/** Qué canales de un EXR son la imagen: los sueltos o, si va por capas, la combinada o la primera que tenga color. */
export function mainOf(names: readonly string[]): { color: [string, string, string] | [string]; alpha: string | null } | null {
  const has = new Set(names), layers = [...new Set(names.map((n) => (n.includes(".") ? n.slice(0, n.lastIndexOf(".") + 1) : "")))], rank = (l: string): number => (l === "" ? 0 : /combined|beauty|rgba?\.$/i.test(l) ? 1 : 2)
  layers.sort((a, b) => rank(a) - rank(b))
  const pick = (l: string, c: string): string | undefined => [c, c.toLowerCase()].map((x) => l + x).find((n) => has.has(n))
  for (const l of layers) {
    const rgb = ["R", "G", "B"].map((c) => pick(l, c))
    if (rgb.every(Boolean)) return { color: rgb as [string, string, string], alpha: pick(l, "A") ?? null }
  }
  for (const l of layers) {
    const one = ["Y", "V", "Z", "R", "X", "L"].map((c) => pick(l, c)).find(Boolean)
    if (one) return { color: [one], alpha: pick(l, "A") ?? null }
  }
  return names.length === 1 ? { color: [names[0]], alpha: null } : null
}

export function readLight(bytes: Uint8Array, file: string): Light {
  if (isEXR(bytes)) {
    const names = exrChannels(bytes, file), main = mainOf(names)
    if (!main) throw new KultureError("bad_image", `"${file}" no trae color.`, { hint: `Lleva estos canales: ${names.slice(0, 20).join(", ")}.` })
    const wanted = new Set([...main.color, ...(main.alpha ? [main.alpha] : [])]), { width, height, channels } = readEXR(bytes, file, (n) => wanted.has(n)), of = (n: string): ArrayLike<number> => channels.find((c) => c.name === n)!.data, n = width * height, rgb = new Float32Array(n * 3), three = main.color.length === 3 ? main.color : [main.color[0], main.color[0], main.color[0]]
    three.forEach((name, c) => { const d = of(name); for (let i = 0; i < n; i++) rgb[i * 3 + c] = d[i] })
    return { width, height, rgb, alpha: main.alpha ? Float32Array.from(of(main.alpha)) : null, gray: main.color.length === 1 }
  }
  if (isTIFF(bytes)) {
    const { width, height, channels: k, bits, data } = readTIFF(bytes, file), n = width * height, rgb = new Float32Array(n * 3), color = k > 2 ? 3 : 1
    if (bits !== 32) throw new KultureError("bad_image", `"${file}" no lleva toda la luz: es un TIFF de ${bits} bits.`, { hint: "Un entorno necesita un .hdr, un .exr o un .tif de 32 bits." })
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[i * k + (color === 3 ? c : 0)]
    return { width, height, rgb, alpha: k === 2 || k === 4 ? Float32Array.from({ length: n }, (_, i) => data[i * k + k - 1]) : null, gray: color === 1 }
  }
  if (isBC6(bytes)) {
    // Un DDS de los de los cielos de un juego: bloques de 4 × 4 en BC6H
    const v = new DataView(bytes.buffer, bytes.byteOffset), height = v.getUint32(12, true), width = v.getUint32(16, true), cols = Math.ceil(width / 4), rgb = new Float32Array(width * height * 3), one = new Float32Array(48)
    if (!(width > 0 && height > 0) || width * height > 3e8 || 148 + cols * Math.ceil(height / 4) * 16 > bytes.length) throw new KultureError("bad_image", `No se puede leer "${file}": está cortado.`, { hint: "Vuelve a exportarlo o descargarlo." })
    for (let y = 0, p = 148; y < height; y += 4) for (let x = 0; x < width; x += 4, p += 16) {
      bc6(bytes, p, bytes[128] === 96, one)
      for (let i = 0; i < 16; i++) { const a = x + (i & 3), b = y + (i >> 2); if (a < width && b < height) rgb.set(one.subarray(i * 3, i * 3 + 3), (b * width + a) * 3) }
    }
    return { width, height, rgb, alpha: null, gray: false }
  }
  return { ...readHDR(bytes, file), alpha: null, gray: false }
}

const encoded = (v: number): number => (v >= 1 ? 65535 : v > 0 ? Math.round(65535 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) : 0)
/**
 * Como una foto corriente, en 16 bits. `as`: "color", con la curva de las fotos (lo que pase del blanco se queda en blanco); "data", los números tal cual (un
 * mapa de alturas, de normales o de rugosidad).
 */
export function pictureOf(bytes: Uint8Array, file: string, as: "color" | "data"): Image {
  if (isTIFF(bytes)) {
    const t = readTIFF(bytes, file)
    if (t.bits !== 32) return { width: t.width, height: t.height, channels: t.channels, bits: t.bits, data: t.data as Uint8Array | Uint16Array }
  }
  const { width, height, rgb, alpha, gray } = readLight(bytes, file), n = width * height, color = gray ? 1 : 3, k = color + (alpha ? 1 : 0), data = new Uint16Array(n * k), put = as === "color" ? encoded : (v: number): number => (v >= 1 ? 65535 : v > 0 ? Math.round(v * 65535) : 0)
  for (let i = 0; i < n; i++) {
    const a = alpha ? alpha[i] : 1, un = a > 0 && a < 1 && as === "color" ? 1 / a : 1
    for (let c = 0; c < color; c++) data[i * k + c] = put(rgb[i * 3 + c] * un)
    if (alpha) data[i * k + color] = a >= 1 ? 65535 : a > 0 ? Math.round(a * 65535) : 0
  }
  return { width, height, channels: k as Image["channels"], bits: 16, data }
}
