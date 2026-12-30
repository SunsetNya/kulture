// Lo que se toca y se mezcla en un hilo de la cuadrilla (side/hand.ts): cada ruido y cada música por separado, la mezcla y la compresión.

import "../mesh/manifold.ts"
import type { Recipe } from "../core/sound.ts"
import { mark, nameOf, recall, stampOf, store } from "../core/made.ts"
import type { State } from "../core/doc.ts"
import type { Result } from "../side/hand.ts"
import { encodeFrame } from "./aac.ts"
import { lapped } from "./make.ts"
import { playScore } from "./music.ts"
import type { Score } from "./score.ts"
import type { Stock } from "./track.ts"
import { lazily } from "../core/lazy.ts"

const track = lazily(import.meta.url)<typeof import("./track.ts")>("./track.ts")

/** Una toma: un ruido o una música. */
export type Take = { recipe: Recipe } | { score: Score }
/** Con menos muestras que estas se rehace antes de lo que se encuentra. */
const WORTH = 24_000

const own = (lists: readonly Float32Array[]): ArrayBuffer[] => [...new Set(lists.flatMap((l) => (l.buffer instanceof ArrayBuffer ? [l.buffer] : [])))]

export function takeWork(t: Take): Result<"take"> {
  const song = "score" in t, name = nameOf("sonido", mark(stampOf(song ? "música" : "ruido", new URL(song ? "./music.ts" : "./make.ts", import.meta.url).href), JSON.stringify(song ? t.score : t.recipe))), had = recall(name)
  if (had) return { out: { channels: Object.values(had.lists) as Float32Array[], info: had.info } }
  // Se copian: la música se queda en la memoria de este hilo, y al entregarla se vaciaría
  const { channels, ...info } = song ? playScore(t.score) : { channels: lapped(t.recipe) }, out = channels.map((c) => c.slice()), made = { info, lists: Object.fromEntries(channels.map((c, i) => [`c${i}`, c.slice()])) }
  return { out: { channels: out, info }, transfer: own(out), ...(out[0].length >= WORTH ? { later: () => store(name, made) } : {}) }
}
/** La mezcla entera, de una escena en la que nada suena en un sitio: para esas no hacen falta los objetos. */
export function mixWork({ scene, from, to, stock }: { scene: State["scene"]; from: number; to: number; stock: Stock }): Result<"mix"> {
  const out = track().soundtrack({ scene, objects: new Map(), materials: new Map() }, { from, to }, stock)
  return { out, transfer: out ? own(out.channels) : [] }
}
/** Unos cuantos trozos de la banda sonora, en AAC. */
export function aacWork({ channels, from, to }: { channels: readonly Float32Array[]; from: number; to: number }): Result<"aac"> {
  const out = Array.from({ length: to - from }, (_, i) => encodeFrame(channels, from + i))
  return { out, transfer: [...new Set(out.map((b) => b.buffer as ArrayBuffer))] }
}
