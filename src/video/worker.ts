// Hilo que codifica: recibe fotogramas en RGB y devuelve sus paquetes. Un grupo de fotogramas (de uno clave al siguiente) lo
// hace entero el mismo hilo y no necesita a los demás: por eso el vídeo sale igual con un hilo que con ocho.

import { parentPort } from "node:worker_threads"
import { attend } from "../core/threads.ts"
import { fromNV12, loadRGB, loadYUV } from "./color.ts"
import { Encoder, type Settings } from "./encoder.ts"

export type Order = { id: number; set?: Settings; px: Uint8Array; /** "nv12": viene ya en los colores del vídeo, con un byte libre delante. */ channels: 3 | 4 | "nv12"; key: boolean; group: number }
export type Reply = { id: number; /** Lo que ocupaba la imagen que se le dio. */ bytes: number; data?: Uint8Array; error?: string }

let encoder: Encoder | null = null

attend((m: Order) => {
  try {
    if (m.set) encoder = new Encoder(m.set)
    const { width, height } = encoder!.set
    if (m.channels === "nv12") loadYUV(encoder!.src, fromNV12(m.px, width, height), width, height)
    else loadRGB(encoder!.src, m.px, width, height, m.channels)
    const data = encoder!.frame(m.key, m.group)
    parentPort!.postMessage({ id: m.id, bytes: m.px.length, data } satisfies Reply, [data.buffer as ArrayBuffer])
  } catch (e) {
    parentPort!.postMessage({ id: m.id, bytes: m.px.length, error: (e as Error).message } satisfies Reply)
  }
})
