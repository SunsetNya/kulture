// De dónde salen los dibujos y los catálogos de las luces: archivos de proyectos/, leídos una vez.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import type { LightDef } from "../core/scene.ts"
import { readImage } from "../io/image.ts"
import { locate } from "../tex/photos.ts"
import { type Table, tableOf } from "./pattern.ts"

/** El lado mayor de una imagen puesta delante de una luz: a más, no se nota. */
const MOST = 512
const found = (file: string, what: string): Uint8Array => {
  const full = locate(file)
  if (!full) throw new KultureError("not_found", `No existe ${what} "${file}".`, { path: "pattern", hint: "Va dentro de proyectos/ y se nombra desde ahí: \"luces/foco.ies\"." })
  return readFileSync(full)
}
const read = {
  text: (file: string): string => Buffer.from(found(file, "el archivo IES")).toString("latin1"),
  image(file: string): { w: number; h: number; rgb: Float32Array } {
    const i = readImage(found(file, "la imagen"), file), k = Math.max(1, Math.max(i.width, i.height) / MOST), w = Math.max(1, Math.round(i.width / k)), h = Math.max(1, Math.round(i.height / k)), rgb = new Float32Array(w * h * 3), top = i.bits === 16 ? 65535 : 255, ch = i.channels
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * i.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * i.width) / w)), y0 = Math.floor((y * i.height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * i.height) / h)), n = (x1 - x0) * (y1 - y0)
      for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
        const p = (v * i.width + u) * ch, alpha = ch === 2 ? i.data[p + 1] / top : ch === 4 ? i.data[p + 3] / top : 1
        for (let c = 0; c < 3; c++) { const s = i.data[p + (ch > 2 ? c : 0)] / top; rgb[(y * w + x) * 3 + c] += ((s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4) * alpha) / n }
      }
    }
    return { w, h, rgb }
  },
}
/** La tabla de una luz con dibujo o de catálogo; null si no lleva. */
export const lightTable = (l: LightDef): Table | null => (l.pattern ? (outside(), tableOf(l.pattern, l.type === "sun", read)) : null)
