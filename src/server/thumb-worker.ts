// Hilo de las miniaturas: encoge una imagen o la portada de un vídeo, o abre un proyecto y dibuja la suya. De una en una y sin parar al motor.

import "../mesh/manifold.ts"
import { closeSync, openSync, readFileSync, readSync } from "node:fs"
import { parentPort } from "node:worker_threads"
import { attend } from "../core/threads.ts"
import { loadProject } from "../io/files.ts"
import { readImage } from "../io/image.ts"
import { encodePNG } from "../look/png.ts"
import { coverOf } from "../video/mp4.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")

/** La portada de un vídeo va en su ficha, al principio: no hace falta leerlo entero. */
function poster(file: string): Buffer {
  const fd = openSync(file, "r"), head = Buffer.alloc(16e6)
  try {
    const png = coverOf(head.subarray(0, readSync(fd, head)))
    if (!png) throw new Error("ese vídeo no lleva portada")
    return Buffer.from(png)
  } finally {
    closeSync(fd)
  }
}

/** Media de los píxeles que caen en cada píxel de la miniatura. */
function shrink(file: string, width: number): Buffer {
  const img = readImage(/\.mp4$/i.test(file) ? poster(file) : readFileSync(file), file), w = Math.min(width, img.width), h = Math.max(1, Math.round((img.height * w) / img.width))
  const out = new Uint8Array(w * h * 3), c = img.channels, k = img.bits === 16 ? 1 / 257 : 1
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h))
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w)), n = (y1 - y0) * (x1 - x0)
      for (let i = 0; i < 3; i++) {
        const from = c > 2 ? i : 0
        let sum = 0
        for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) sum += img.data[(v * img.width + u) * c + from]
        out[(y * w + x) * 3 + i] = (sum / n) * k
      }
    }
  }
  return encodePNG(w, h, out, 3, "photo")
}

/** La portada de un proyecto: su modelo en perspectiva sobre el fondo del visor, sin rótulos. */
function cover(file: string, width: number): Buffer {
  const doc = loadProject(file)
  return render().renderView(doc.state, { view: "persp", size: width, mode: "shaded", wire: false, grid: false, labels: false, bones: false, zoom: 1.15, title: "", backdrop: [44, 38, 70] }).canvas.toPNG()
}

attend((m: { id: number; file: string; width: number }) => {
  try {
    const png = m.file.endsWith(".json") ? cover(m.file, m.width) : shrink(m.file, m.width)
    parentPort!.postMessage({ id: m.id, png })
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: (e as Error).message })
  }
})
