// Imágenes HDR del entorno: lee fotos esféricas en formato Radiance (.hdr) y las guarda empaquetadas, un entero por
// píxel (9 bits por color y 5 de exponente común), igual para los hilos y para la tarjeta gráfica.

import { KultureError } from "../core/errors.ts"
import type { EnvMap } from "./types.ts"

/** Valor de cada exponente: mantisa · 2^(e − 24). */
export const E5 = Float64Array.from({ length: 32 }, (_, e) => Math.pow(2, e - 24))

/** Tres números lineales (≥ 0) → un entero (el formato RGB9E5 de las tarjetas gráficas). */
export function packRGB(r: number, g: number, b: number): number {
  const top = 65408
  r = r > 0 ? (r < top ? r : top) : 0
  g = g > 0 ? (g < top ? g : top) : 0
  b = b > 0 ? (b < top ? b : top) : 0
  const m = r > g ? (r > b ? r : b) : g > b ? g : b
  let e = Math.max(-16, Math.floor(Math.log2(m || 1e-30))) + 16
  if (Math.floor(m / E5[e] + 0.5) >= 512) e++
  const s = 1 / E5[e]
  return ((e << 27) | (Math.floor(b * s + 0.5) << 18) | (Math.floor(g * s + 0.5) << 9) | Math.floor(r * s + 0.5)) >>> 0
}
export function unpackRGB(v: number, out: Float64Array, o = 0): void {
  const s = E5[v >>> 27]
  out[o] = (v & 511) * s
  out[o + 1] = ((v >>> 9) & 511) * s
  out[o + 2] = ((v >>> 18) & 511) * s
}

const bad = (file: string, why: string): never => {
  throw new KultureError("bad_image", `No se puede leer "${file}": ${why}.`, { path: "image", hint: "Se admite el formato Radiance (.hdr) en proyección equirectangular, el doble de ancho que de alto. Poly Haven lo ofrece así." })
}

/** Lee un .hdr. Devuelve los colores lineales por filas de arriba abajo. */
export function readHDR(bytes: Uint8Array, file = "imagen.hdr"): { width: number; height: number; rgb: Float32Array } {
  let p = 0
  const line = (): string => {
    let s = ""
    while (p < bytes.length && bytes[p] !== 10) s += String.fromCharCode(bytes[p++])
    p++
    return s
  }
  if (!/^#\?/.test(line())) bad(file, "no es un archivo Radiance")
  let exposure = 1
  for (let k = 0; k < 200; k++) {
    const l = line()
    if (l === "") break
    if (/^FORMAT=/.test(l) && !/32-bit_rle_rgbe/.test(l)) bad(file, `formato ${l.slice(7)} no admitido`)
    const e = /^EXPOSURE=\s*([\d.eE+-]+)/.exec(l)
    if (e) exposure *= Number(e[1]) || 1
  }
  const dim = /^-Y (\d+) \+X (\d+)$/.exec(line().trim())
  if (!dim) return bad(file, "orientación no admitida")
  const height = Number(dim[1]), width = Number(dim[2])
  if (!(width > 0 && height > 0 && width * height <= 1 << 26)) bad(file, `mide ${width} × ${height} y el máximo son 67 millones de píxeles; con 4096 × 2048 sobra`)
  const rgb = new Float32Array(width * height * 3), row = new Uint8Array(width * 4)
  for (let y = 0; y < height; y++) {
    if (p + 4 > bytes.length) bad(file, "está cortado")
    if (width >= 8 && width < 32768 && bytes[p] === 2 && bytes[p + 1] === 2 && (bytes[p + 2] << 8) + bytes[p + 3] === width) {
      // Cada fila guarda sus cuatro canales por separado, con tramos repetidos comprimidos
      p += 4
      for (let c = 0; c < 4; c++)
        for (let x = 0; x < width; ) {
          const n = bytes[p++]
          if (n > 128) {
            const v = bytes[p++]
            if (x + n - 128 > width) bad(file, "datos dañados")
            for (let k = n - 128; k > 0; k--) row[x++ * 4 + c] = v
          } else {
            if (!n || x + n > width) bad(file, "datos dañados")
            for (let k = n; k > 0; k--) row[x++ * 4 + c] = bytes[p++]
          }
        }
    } else {
      row.set(bytes.subarray(p, p + width * 4))
      p += width * 4
    }
    for (let x = 0; x < width; x++) {
      const e = row[x * 4 + 3], s = e ? Math.pow(2, e - 136) / exposure : 0, o = (y * width + x) * 3
      rgb[o] = (row[x * 4] + 0.5) * s
      rgb[o + 1] = (row[x * 4 + 1] + 0.5) * s
      rgb[o + 2] = (row[x * 4 + 2] + 0.5) * s
    }
  }
  return { width, height, rgb }
}

/** Escribe un .hdr sencillo (sin comprimir): para pruebas y para guardar un entorno propio. */
export function writeHDR(width: number, height: number, rgb: ArrayLike<number>): Uint8Array {
  const head = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`)
  const out = new Uint8Array(head.length + width * height * 4)
  out.set(head)
  for (let i = 0; i < width * height; i++) {
    const m = Math.max(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])
    if (!(m > 1e-32)) continue
    const e = Math.floor(Math.log2(m)) + 1, s = 256 / Math.pow(2, e), o = head.length + i * 4
    for (let c = 0; c < 3; c++) out[o + c] = Math.min(255, Math.floor(rgb[i * 3 + c] * s))
    out[o + 3] = e + 128
  }
  return out
}

export const headHDR = (width: number, height: number): Buffer => Buffer.from(`#?RADIANCE\nSOFTWARE=Kulture\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, "latin1")
/** Unas filas de un .hdr, comprimidas: los colores salen de `light`, de `step` en `step`. */
export function rowsHDR(width: number, rows: number, light: ArrayLike<number>, step: number): Buffer {
  const out = Buffer.allocUnsafe(rows * (4 + width * 4 + Math.ceil(width / 32) * 4 + 8)), plane = new Uint8Array(width * 4), squeezed = width >= 8 && width < 32768
  let o = 0
  for (let y = 0; y < rows; y++) {
    for (let x = 0, i = y * width * step; x < width; x++, i += step) {
      const r = light[i], g = light[i + 1], b = light[i + 2], m = r > g ? (r > b ? r : b) : g > b ? g : b
      plane[x] = plane[width + x] = plane[2 * width + x] = plane[3 * width + x] = 0
      if (!(m > 1e-32)) continue
      const e = Math.min(127, Math.floor(Math.log2(m)) + 1), s = 256 / Math.pow(2, e), byte = (v: number): number => (v > 0 ? Math.min(255, Math.floor(v * s)) : 0)
      plane[x] = byte(r)
      plane[width + x] = byte(g)
      plane[2 * width + x] = byte(b)
      plane[3 * width + x] = e + 128
    }
    if (!squeezed) {
      for (let x = 0; x < width; x++) for (let c = 0; c < 4; c++) out[o++] = plane[c * width + x]
      continue
    }
    out[o++] = 2
    out[o++] = 2
    out[o++] = width >> 8
    out[o++] = width & 255
    for (let c = 0; c < 4; c++)
      for (let x = 0, a = c * width; x < width; ) {
        let n = 1
        while (n < 127 && x + n < width && plane[a + x + n] === plane[a + x]) n++
        if (n > 3) {
          out[o++] = 128 + n
          out[o++] = plane[a + x]
          x += n
          continue
        }
        // Lo que no se repite, hasta que empiece un tramo igual
        let to = x + 1
        while (to < width && to - x < 128 && !(to + 3 < width && plane[a + to] === plane[a + to + 1] && plane[a + to] === plane[a + to + 2] && plane[a + to] === plane[a + to + 3])) to++
        out[o++] = to - x
        out.set(plane.subarray(a + x, a + to), o)
        o += to - x
        x = to
      }
  }
  return Buffer.from(out.subarray(0, o))
}

/**
 * Foto esférica → entorno. El centro de la foto queda detrás de lo que se fotografía de frente (hacia +Y), que es lo
 * que ve la cámara. Las fotos de más de 4096 de ancho se reducen promediando.
 */
export function imageEnv(img: { width: number; height: number; rgb: Float32Array }): EnvMap {
  const k = Math.max(1, Math.ceil(img.width / 4096)), W = Math.floor(img.width / k), H = Math.floor(img.height / k)
  const data = new Uint32Array(W * H)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0
      for (let j = 0; j < k; j++)
        for (let i = 0; i < k; i++) {
          const o = ((y * k + j) * img.width + x * k + i) * 3
          r += img.rgb[o]
          g += img.rgb[o + 1]
          b += img.rgb[o + 2]
        }
      // La longitud crece hacia la izquierda de la foto (se ve desde dentro de la esfera)
      const col = (((Math.floor((3 * W) / 4) - 1 - x) % W) + W) % W, n = k * k
      data[y * W + col] = packRGB(r / n, g / n, b / n)
    }
  return { width: W, height: H, data, kind: 0 }
}
