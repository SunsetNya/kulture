// La banda sonora, repartida: cada ruido y cada música los toca un hilo (o salen del disco, si ya sonaron en otro montaje), y con todos hechos se
// mezclan y se comprimen. Sale lo mismo, muestra a muestra, que haciéndolo seguido.

import type { State } from "../core/doc.ts"
import { type Crew, crew } from "../side/crew.ts"
import type { Voice } from "../video/mp4.ts"
import { RATE, configOf, encodeFrame, framesFor } from "./aac.ts"
import { loadSound } from "./files.ts"
import type { Played } from "./music.ts"
import type { Take } from "./studio.ts"
import type { Noise } from "./through.ts"
import type { Ear, Soundtrack, Stock } from "./track.ts"
import { lazily } from "../core/lazy.ts"

const trackLater = lazily(import.meta.url)<typeof import("./track.ts")>("./track.ts")

/** Cuántos trozos de AAC se encargan juntos: unos diez segundos de sonido. */
const SHARE = 480

/** Toca de antemano lo que suena antes de `to`. */
async function rehearse(state: State, to: number, team: Crew): Promise<Stock> {
  const stock: Stock = { noises: new Map(), songs: new Map(), files: new Map() }, jobs = new Map<string, Promise<void>>()
  const take = (key: string, t: Take, keep: (channels: Float32Array[], info: object) => void): void => void (jobs.has(key) || jobs.set(key, team.do("take", t, { weight: Infinity }).then(({ channels, info }) => keep(channels, info))))
  for (const s of state.scene.sounds as readonly Noise[]) {
    if (s.live || (s.times.length && s.times.every((t) => t >= to))) continue
    if (s.file) stock.files.set(s.file.path, loadSound(s.file.path))
    else if (s.score) { const key = JSON.stringify(s.score); take(`m${key}`, { score: s.score }, (channels, info) => stock.songs.set(key, { ...info, channels } as unknown as Played)) }
    else for (const recipe of trackLater().recipesOf(s)) { const key = JSON.stringify(recipe); take(`r${key}`, { recipe }, (channels) => stock.noises.set(key, channels)) }
  }
  // Va por delante de los fotogramas: es lo único que se hace seguido al final. Lo que un hilo no pueda, se toca al mezclar
  await Promise.allSettled(jobs.values())
  return stock
}

/** Lo que suena en un trozo de escena, ya comprimido y con su fundido (en segundos). null: no suena nada. */
export async function voiced(state: State, ear: Ear, fade: { in?: number; out?: number } | null, team: Crew | null = crew()): Promise<{ voice: Voice; track: Soundtrack } | null> {
  const sounds = state.scene.sounds as readonly Noise[]
  if (!sounds.length) return null
  const stock = team ? await rehearse(state, ear.to, team) : undefined, { from, to } = ear
  // Quien la pidió ha cerrado su cuadrilla: ya no la quiere, y no es cosa de mezclarla aquí
  if (team?.closed) return null
  // Lo que suena en un sitio de la escena pide saber dónde está en cada momento, y eso se mira aquí
  const track = (team && sounds.every((s) => s.at === null && !s.live) ? await team.do("mix", { scene: state.scene, from, to, stock: stock! }, { weight: Infinity }).catch(() => null) : null) ?? (team?.closed ? null : trackLater().soundtrack(state, ear, stock))
  if (!track) return null
  if (fade) for (const c of track.channels) for (let i = 0, n = c.length; i < n; i++) c[i] *= Math.min(1, fade.in ? i / RATE / fade.in : 1, fade.out ? (n - i) / RATE / fade.out : 1)
  const samples = track.channels[0].length, count = framesFor(samples), shared = team ? track.channels.map((c) => { const s = new Float32Array(new SharedArrayBuffer(c.byteLength)); s.set(c); return s }) : track.channels
  const frames = await Promise.all(Array.from({ length: Math.ceil(count / SHARE) }, async (_, k) => {
    const share = { channels: shared, from: k * SHARE, to: Math.min(count, (k + 1) * SHARE) }, here = (): Uint8Array[] => Array.from({ length: share.to - share.from }, (_, i) => encodeFrame(track.channels, share.from + i))
    return team ? team.do("aac", share, { weight: Infinity }).catch(() => (team.closed ? [] : here())) : here()
  }))
  return { voice: { frames: frames.flat(), config: configOf(2), rate: RATE, channels: 2, samples }, track }
}
