// Una foto de fondo: lo que se modela, puesto en ella. Con object.set { catcher } sobre lo que hay en la foto, lleva también sus sombras y sus reflejos.

import type { Image } from "../io/image.ts"
import { srgbToLinear } from "../tex/color.ts"

/** La foto recortada a la proporción de la imagen, sin deformarla, y no más grande que ella: en lineal, tres números por punto. */
export function plateOf(photo: Image, width: number, height: number): { w: number; h: number; d: Float32Array } {
  const { width: pw, height: ph, channels: k, bits, data } = photo, aspect = width / height, cw = Math.min(pw, ph * aspect), ch = Math.min(ph, pw / aspect), left = (pw - cw) / 2, top = (ph - ch) / 2
  const w = Math.max(1, Math.min(width, Math.round(cw))), h = Math.max(1, Math.min(height, Math.round(ch))), d = new Float32Array(new SharedArrayBuffer(w * h * 12)), white = bits === 16 ? 65535 : 255, line = Float32Array.from({ length: white + 1 }, (_, i) => srgbToLinear(i / white)), color = k > 2
  for (let y = 0, o = 0; y < h; y++) {
    const y0 = Math.floor(top + (y * ch) / h), y1 = Math.min(ph, Math.max(y0 + 1, Math.floor(top + ((y + 1) * ch) / h)))
    for (let x = 0; x < w; x++, o += 3) {
      const x0 = Math.floor(left + (x * cw) / w), x1 = Math.min(pw, Math.max(x0 + 1, Math.floor(left + ((x + 1) * cw) / w)))
      let r = 0, g = 0, b = 0
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const p = (j * pw + i) * k; (r += line[data[p]]), (g += line[data[color ? p + 1 : p]]), (b += line[data[color ? p + 2 : p]]) }
      const n = (y1 - y0) * (x1 - x0)
      d[o] = r / n
      d[o + 1] = g / n
      d[o + 2] = b / n
    }
  }
  return { w, h, d }
}
