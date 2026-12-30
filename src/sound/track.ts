// La banda sonora de un trozo de escena: lee lo que suena, sitúa cada cosa respecto a la cámara, lo mezcla y dice qué ha salido, en números:
// quien la pide no la puede oír.

import { type Vec3, boxCenter, boxValid, m4, r3, v3 } from "../math/vec.ts"
import { type State, descendants, worldBox, worldMatrix } from "../core/doc.ts"
import type { Eye } from "../core/eye.ts"
import { type Sound, soundCalled } from "../core/sound.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { SENSOR } from "../core/scene.ts"
import { evalPose } from "../rig/rig.ts"
import { RATE } from "./aac.ts"
import { type Mix, type Pace, ducked, lasting, lowest, paceOf, ride } from "./bend.ts"
import { type Event, eventsIn } from "./events.ts"
import { type Loaded, loadSound } from "./files.ts"
import { type Report, hear } from "./ear.ts"
import { LASTING, SINGS, lengthOf, played } from "./make.ts"
import { linear, type Track, echo, loudness, mastered, mixed } from "./mix.ts"
import { type Played, looped, playScore } from "./music.ts"
import { readScore } from "./score.ts"
import { type Noise, heardThrough } from "./through.ts"

/** Un trozo de escena y, si se mira por algún sitio, por dónde en cada segundo: es desde donde se oye. */
export type Ear = { readonly from: number; readonly to: number; readonly eye?: (t: number) => Eye | null }
export type Heard = { readonly id: string; /** En qué segundos de la escena suena. */ readonly spans: readonly (readonly [number, number])[]; readonly lufs: number; /** Lo que ha llegado a apartarse cuando entraba otro, en decibelios. */ readonly ducked?: number }
export type Soundtrack = { readonly channels: [Float32Array, Float32Array]; readonly seconds: number; readonly sounds: Heard[]; readonly lufs: number; /** Lo que se ha subido la mezcla. */ readonly gain: number; readonly held: number; readonly quiet: [number, number][]; readonly warnings: string[] }

/** Lo que ya está tocado cuando se empieza a mezclar (rehearse.ts): los ruidos y las músicas por su receta, y los archivos por su nombre. */
export type Stock = { noises: Map<string, Float32Array[]>; songs: Map<string, Played>; files: Map<string, Loaded> }
/** El ruido de cada vez que suena algo. El de un ruido suelto que se repite es siempre otra toma: dos golpes calcados cantan. */
export const recipesOf = ({ make, times }: Noise): NonNullable<Sound["make"]>[] => (make ? (times.length ? times : [0]).map((_, i) => (times.length > 1 && !LASTING.has(make.kind) ? { ...make, seed: (make.seed ?? 0) + (i % 5) } : make)) : [])
const noise = (recipe: NonNullable<Sound["make"]>, stock?: Stock): Float32Array[] => stock?.noises.get(JSON.stringify(recipe)) ?? played(recipe)

/** Dónde está algo en ese instante: el centro de lo que se ve o, de un esqueleto, su cabeza. */
export function placeOf(s: State, at: string | Vec3): Vec3 | null {
  if (typeof at !== "string") return at
  const o = s.objects.get(at)
  if (!o) return null
  if (o.rig) { const e = evalPose(o.rig.bones, o.rig.pose), top = e.tail.reduce((a, p) => (p[2] > a[2] ? p : a)); return m4.point(worldMatrix(s, o), top) }
  for (const x of [o, ...descendants(s, o.id)]) { const b = worldBox(s, x); if (boxValid(b)) return boxCenter(b) }
  return m4.point(worldMatrix(s, o), [0, 0, 0])
}
/** Cuánto llega y de qué lado, desde un sitio. Con un teleobjetivo lo lejano se ve cerca, y se oye cerca. A metro y medio, entero. */
function heardFrom(e: Eye, p: Vec3): { near: number; side: number } {
  const d = v3.sub(p, e.eye), far = v3.len(d) * (e.ortho ? 0.3 : Math.min(1, e.tanX / (SENSOR / 100)))
  return { near: far > 1.5 ? (1.5 / far) ** 0.7 : 1, side: far > 1e-6 ? (0.8 * v3.dot(d, e.right)) / v3.len(d) : 0 }
}

const STEP = 0.1
/** Las pistas de un sonido. */
function tracksOf(state: State, s: Noise, { from, to, eye }: Ear, stock?: Stock): { tracks: Track[]; spans: [number, number][]; events?: Event[] } {
  // El tiempo de las pistas cuenta desde `from`; el de los frenazos, desde el principio de la escena
  const own = paceOf((state.scene.mix as Mix).slow, s.id), pace: Pace | undefined = own && { at: (t) => own.at(t + from), touches: (a, b) => own.touches(a + from, b + from) }
  const base = { gain: s.gain, fade: s.fade, leave: s.leave, ...(pace ? { pace } : {}) }, heardAt = (at: (t: number) => Vec3 | null): Track["heard"] => {
    if (!eye) return undefined
    const n = Math.ceil((to - from) / STEP) + 2, list: { near: number; side: number }[] = []
    return (t) => {
      const x = Math.max(0, Math.min(n - 1.001, t / STEP)), k = Math.floor(x)
      for (const i of [k, k + 1]) if (!list[i]) { const w = Math.min(to, from + i * STEP), e = eye(w), p = at(w); list[i] = e && p ? heardFrom(e, p) : { near: 1, side: 0 } }
      return { near: list[k].near + (list[k + 1].near - list[k].near) * (x - k), side: list[k].side + (list[k + 1].side - list[k].side) * (x - k) }
    }
  }
  if (s.live) {
    const events = eventsIn(state, Math.max(0, from - 0.5), to, s.live), kinds = new Map<string, Event[]>()
    events.forEach((e, i) => { const size = 2 ** (Math.round(2 * Math.log2(e.size)) / 2), key = JSON.stringify({ kind: e.kind, stuff: e.stuff, size: r3(size), seed: i % 5 }); kinds.set(key, [...(kinds.get(key) ?? []), e]) })
    const tracks = [...kinds].flatMap(([key, list]) => { const sound = heardThrough(noise(JSON.parse(key), stock), s); return list.map((e): Track => ({ ...base, sound, hits: [[e.t - from, e.gain]], heard: heardAt(() => e.at) })) })
    return { tracks, events, spans: events.map((e) => [e.t, e.t + lasting(own, e.t, 0.3)]) }
  }
  const times = s.times.length ? s.times : [0]
  // Lo que empieza después no hace falta ni tocarlo
  if (times.every((t) => t >= to)) return { tracks: [], spans: times.map((t) => [t, t]) }
  const file = s.file ? stock?.files.get(s.file.path) ?? loadSound(s.file.path) : null, song = s.score ? stock?.songs.get(JSON.stringify(s.score)) ?? playScore(s.score) : null, recipes = recipesOf(s), endless = !!s.make && LASTING.has(s.make.kind), loop = s.loop || endless, heard = s.at === null ? undefined : heardAt((t) => placeOf(stateAtTime(state, t), s.at as string | Vec3))
  const tracks = times.map((t, i): Track => {
    const plain = file ? file.channels : song ? (loop ? looped(song) : song.channels) : noise(recipes[i], stock), sound = heardThrough(plain, s, loop), long = s.long ?? (loop ? undefined : sound[0].length / RATE - s.from / (s.speed ?? 1))
    return { ...base, sound, hits: [[t - from, 0]], from: s.from / (s.speed ?? 1), loop, ...(long === undefined ? {} : { long }), ...(heard ? { heard } : {}) }
  })
  // Lo que se repite sin decir hasta cuándo suena hasta el final, y se va en vez de cortarse
  return { tracks, spans: times.map((t, i) => [t, Math.min(to, t + lasting(own, t, tracks[i].long ?? Infinity))]) }
}

/** El volumen que lleva a mano un sonido, en veces, cada centésima de segundo desde `from`. */
function levelCurve(points: readonly (readonly [number, number])[], from: number, n: number): Float32Array {
  return Float32Array.from({ length: Math.ceil(n / (0.01 * RATE)) + 2 }, (_, i) => {
    const t = from + i / 100, k = points.findIndex((p) => p[0] > t)
    if (k <= 0) return linear(k ? points[points.length - 1][1] : points[0][1])
    const [a, x] = points[k - 1], [b, y] = points[k]
    return linear(x + ((y - x) * (t - a)) / (b - a))
  })
}

/** null: en la escena no suena nada. */
export function soundtrack(state: State, ear: Ear, stock?: Stock): Soundtrack | null {
  const { from, to } = ear, sounds = state.scene.sounds as readonly Noise[], mix = state.scene.mix as Mix, seconds = to - from, warnings: string[] = []
  if (!sounds.length) return null
  const all = sounds.map((s) => ({ s, ...tracksOf(state, s, ear, stock) })), n = Math.max(1, Math.round(seconds * RATE)), bus = (): [Float32Array, Float32Array] => [new Float32Array(n), new Float32Array(n)], open = bus(), flat = bus()
  /** Uno solo, y nada más que el rato en que suena. `at`: en qué muestra empieza. */
  type Solo = { channels: [Float32Array, Float32Array]; at: number }
  const alone = ({ tracks, spans }: (typeof all)[number]): Solo | null => {
    const inside = spans.filter(([a, b]) => b > from && a < to)
    if (!tracks.length || !inside.length) return null
    // Con medio segundo de silencio delante, que es como se mide
    const a = Math.floor(Math.max(0, Math.min(...inside.map((x) => x[0])) - from - 0.4) * 10) / 10, b = Math.min(seconds, Math.max(...inside.map((x) => x[1])) - from + 6)
    return { channels: mixed(tracks, b - a, 0, a), at: Math.round(a * RATE) }
  }
  const ducks = (mix.duck ?? []).filter((d) => d.down.some((id) => sounds.some((s) => s.id === id))), chiefs = new Map<string, Solo | null>()
  for (const x of all) if (ducks.some((d) => d.under.includes(x.s.id))) chiefs.set(x.s.id, alone(x))
  const curves = ducks.map((d) => ({ d, curve: ducked(d.under.flatMap((id) => chiefs.get(id) ?? []), n, d) }))
  const heard = all.map((x): Heard => {
    const { s, spans } = x, inside = spans.filter(([a, b]) => b > from && a < to), pushed = curves.filter(({ d }) => d.down.includes(s.id)), solo = pushed.length || !chiefs.has(s.id) ? alone(x) : chiefs.get(s.id)!
    if (!inside.length) warnings.push(s.live ? `"${s.id}" no suena: ${s.live.steps && !s.live.hits ? "nadie pisa" : s.live.hits && !s.live.steps ? "nada choca" : "nadie pisa y nada choca"} de ${r3(from)} a ${r3(to)} s.` : `"${s.id}" no se oye: suena fuera de ${r3(from)}–${r3(to)} s.`)
    if (!solo) return { id: s.id, spans: inside, lufs: -Infinity }
    for (const { curve } of pushed) ride(solo.channels, solo.at, curve)
    if (s.level) ride(solo.channels, solo.at, levelCurve(s.level, from, n))
    const onto = s.at !== null || s.live ? open : flat
    solo.channels.forEach((c, k) => { for (let i = 0, m = Math.min(c.length, n - solo.at); i < m; i++) onto[k][solo.at + i] += c[i] })
    const down = pushed.reduce((m, { curve }) => m + lowest(curve), 0)
    return { id: s.id, spans: inside, lufs: loudness(solo.channels).lufs, ...(down < -0.5 ? { ducked: down } : {}) }
  })
  // Lo que tiene sitio suena en el sitio: todo lo suyo, junto, a la misma sala
  if (mix.room > 0) echo(open[0].map((v, i) => 0.5 * (v + open[1][i])), open[0], open[1], mix.room)
  const channels = open
  for (let i = 0; i < n; i++) (channels[0][i] += flat[0][i]), (channels[1][i] += flat[1][i])
  const { lufs, gain, held } = mastered(channels, mix.loudness, mix.volume)
  if (held < -8) warnings.push(`Hay golpes ${r3(-held)} dB por encima de lo que cabe: se han sujetado. Baja su \`gain\` o el volumen.`)
  // Dónde no suena nada
  const { levels } = loudness(channels), quiet: [number, number][] = []
  levels.forEach((v, i) => { if (v > -55) return; const a = from + i / 10, last = quiet.at(-1); if (last && a - last[1] < 0.051) last[1] = a + 0.1; else quiet.push([a, a + 0.1]) })
  return { channels, seconds, sounds: heard, lufs, gain, held, quiet: quiet.filter(([a, b]) => b - a >= 1), warnings }
}

/** Hasta qué segundo suena algo. Lo que no acaba solo (lluvia, un motor) cuenta si se le ha dicho cuánto dura. */
export const soundsUntil = (state: State): number =>
  Math.max(0, ...(state.scene.sounds as readonly Noise[]).map((s) => (s.live || s.loop || (LASTING.has(s.make?.kind ?? "") && s.long === undefined) ? 0 : Math.max(0, ...s.times) + (s.long ?? (s.file ? s.file.seconds - s.from : s.score ? readScore(s.score).seconds + 1 : s.make ? lengthOf(s.make) : 1)) / (s.speed ?? 1))))

/** Un sonido solo, tal como se hizo, sin lo que le hace la escena. */
export function alone(state: State, id: string): { readonly s: Noise; readonly channels: readonly Float32Array[]; readonly heard: Report } {
  const all = state.scene.sounds as readonly Noise[], s = soundCalled(all, id)
  if (!s) throw new KultureError("not_found", `No hay ningún sonido "${id}".`, { path: "id", hint: all.length ? `Hay: ${all.map((x) => x.id).join(", ")}.${suggest(id, all.map((x) => x.id))}` : "En la escena no suena nada: sound.add o sound.design." })
  if (s.live) throw new KultureError("bad_params", `"${id}" son muchos ruidos sueltos, los de lo que se mueve.`, { path: "id", hint: "Sin `id` se ven todos, con su hora." })
  const plain = s.file ? loadSound(s.file.path).channels : s.score ? playScore(s.score).channels : played(recipesOf(s)[0])
  const channels = heardThrough(plain as Float32Array[], s, s.loop)
  return { s, channels, heard: hear(channels, { sung: !!s.score || (s.make ? (s.make.design?.sung ?? SINGS.has(s.make.kind)) : false), loop: s.loop }) }
}
/** ask { what: "sound" }: qué suena, cuándo y a cuánto; con `id`, lo que oiría una persona en ese. */
export function askSound(state: State, { id, from = 0, to }: { id?: string; from?: number; to?: number }, eye?: Ear["eye"]): Record<string, unknown> {
  if (id !== undefined) { const { s, heard } = alone(state, id); return { id, ...heard, ...(s.make?.design ? { design: s.make.design } : s.make ? { make: s.make } : {}), note: "Es una cuenta, no un oído: look { sound } lo dibuja. Si es para alguien, que lo escuche." } }
  const { mix } = state.scene, sounds = state.scene.sounds as readonly Noise[], end = to ?? Math.max(from + 1, timeLength(state), soundsUntil(state))
  const t = soundtrack(state, { from, to: end, ...(eye ? { eye } : {}) })
  if (!t) return { sounds: [], mix, note: "En la escena no suena nada. sound.foley {} pone los pasos y los golpes; sound.add, un archivo o un ruido hecho; sound.design, el que quieras, por capas." }
  const db = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null), loudest = Math.max(...t.sounds.map((x) => x.lufs)), warnings = [...t.warnings]
  const lines = t.sounds.map((h, i) => {
    const s = sounds[i], events = s.live ? eventsIn(state, Math.max(0, from - 0.5), end, s.live) : null
    if (Number.isFinite(h.lufs) && loudest - h.lufs > 26) warnings.push(`"${s.id}" casi no se va a oír: está ${Math.round(loudest - h.lufs)} dB por debajo de lo más fuerte.`)
    return {
      id: s.id, ...(s.file ? { file: s.file.path } : s.score ? { music: h.spans.length ? Object.fromEntries(playScore(s.score).parts.map((p, i, a) => [a.findIndex((q) => q.name === p.name) < i ? `${p.name} ${i + 1}` : p.name, db(p.lufs)])) : s.score.parts.length } : s.make ? { make: s.make.kind } : { live: [...(s.live!.steps ? ["steps"] : []), ...(s.live!.hits ? ["hits"] : [])] }), ...(s.at === null ? {} : { at: s.at }), ...(s.says ? { says: s.says } : {}), gain: s.gain, lufs: db(h.lufs), ...(s.through ? { through: s.through } : {}), ...(h.ducked ? { ducked: db(h.ducked) } : {}),
      ...(events ? { count: events.length, events: events.slice(0, 40).map((e) => ({ t: r3(e.t), what: e.kind, of: e.of, stuff: e.stuff, gain: db(e.gain) })) } : { from: r3(h.spans[0]?.[0] ?? s.times[0] ?? 0), to: r3(h.spans.at(-1)?.[1] ?? 0), ...(h.spans.length > 1 ? { times: h.spans.length } : {}) }),
    }
  })
  // Dos voces a la vez no se entienden
  const voices = sounds.map((s, i) => ({ s, span: t.sounds[i].spans[0] })).filter((x) => x.s.says && x.span)
  voices.forEach((a, i) => voices.slice(i + 1).forEach((b) => { const over = Math.min(a.span[1], b.span[1]) - Math.max(a.span[0], b.span[0]); if (over > 0.25) warnings.push(`"${a.s.id}" y "${b.s.id}" hablan a la vez ${r3(over)} s.`) }))
  return { sounds: lines, from: r3(from), to: r3(end), mix, loudness: db(t.lufs), raised: db(t.gain), ...(t.held < -0.5 ? { peaksHeld: db(t.held) } : {}), ...(t.quiet.length ? { silent: t.quiet.slice(0, 12).map(([a, b]) => [r3(a), r3(b)]) } : {}), ...(warnings.length ? { warnings } : {}) }
}
