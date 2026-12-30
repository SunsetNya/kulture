// Lo que suena: archivos, ruidos hechos con cuentas, música escrita con notas y lo que se oye al moverse las cosas. Va en el vídeo; aquí solo
// se dice qué, cuándo y de dónde sale.

import type { Vec3 } from "../math/vec.ts"
import { r3, rv } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Design, type Layer, type Recipe, type Sound, soundCalled, soundId } from "../core/sound.ts"
import { timeLength } from "../core/time.ts"
import type { Duck, Mix, Slow } from "../sound/bend.ts"
import { CLOSE } from "../sound/close.ts"
import { KNOWN, SPACES, STYLES } from "../sound/design.ts"
import { hear } from "../sound/ear.ts"
import { RATE } from "../sound/aac.ts"
import { eventsIn } from "../sound/events.ts"
import { loadSound } from "../sound/files.ts"
import { KINDS, LASTING, STRETCHY, STUFF, played } from "../sound/make.ts"
import { RECIPES } from "../sound/recipes.ts"
import { GROUND } from "../sound/snow.ts"
import { type Part, type Score, type Tempo, HOW, beatsIn, nameOf, readScore } from "../sound/score.ts"
import { type Noise, THROUGH } from "../sound/through.ts"
import { SUNG, VOICES } from "../sound/voices.ts"

const MOST = 200, stuffs = Object.keys(STUFF)
const through = S.enum([...Object.keys(THROUGH), "none"], `Por dónde se oye, en vez de en directo: ${Object.entries(THROUGH).map(([k, v]) => `${k}, ${v}`).join("; ")}. Queda igual de fuerte; none lo quita.`, { optional: true })
const COMMON = {
  start: S.num("Segundo de la escena en que empieza.", { optional: true, min: 0 }),
  times: S.arr(S.num("Segundo.", { min: 0 }), "En vez de `start`: todos los segundos en que suena.", { optional: true }),
  duration: S.num("Cuánto se oye, en segundos. Sin decirlo, entero; el viento, la lluvia y lo que se repite, hasta el final.", { optional: true, min: 0.01 }),
  from: S.num("Desde qué segundo del archivo.", { optional: true, min: 0 }),
  loop: S.bool("Al acabar empieza otra vez: música de fondo.", { optional: true }),
  gain: S.num("Decibelios: 0, tal cual; −6, la mitad de fuerte; 6, el doble.", { optional: true, min: -60, max: 24 }),
  fade: S.num("Segundos que tarda en entrar.", { optional: true, min: 0 }),
  leave: S.num("Segundos que tarda en irse.", { optional: true, min: 0 }),
  through,
  speed: S.num("A qué velocidad: 0.5, el doble de largo y una octava más grave; 2, al revés. Para frenarlo a mitad, sound.slow.", { optional: true, min: 0.1, max: 4 }),
  band: S.any("Solo una franja, en hercios: [200, 800]; null en un lado, sin cortar: [null, 300] deja los graves. Para apartar un ruido de otro o hacer un viento por capas. null lo quita.", { optional: true, nullable: true }),
  level: S.any("El volumen a lo largo de la escena: [[segundo, decibelios], …], sobre `gain`; entre punto y punto va poco a poco. Rachas de viento, una música que se aparta. null lo quita.", { optional: true, nullable: true }),
  pan: S.num("A qué lado se oye, sin ponerlo en un sitio: −1, izquierda; 0, en medio; 1, derecha. Llega antes y más fuerte a ese oído.", { optional: true, min: -1, max: 1 }),
  at: S.any("De dónde sale: el id de un objeto o un punto [x, y, z]. Se oye más flojo de lejos y por su lado, desde la cámara. null, de todas partes (música, narrador).", { optional: true, names: "object", nullable: true }),
}

export function soundNamed(tx: Tx, id: string): Sound {
  const all = tx.scene.sounds, s = soundCalled(all, id)
  if (!s) throw new KultureError("not_found", `No hay ningún sonido "${id}".`, { path: "id", hint: all.length ? `Hay: ${all.map((x) => x.id).join(", ")}.${suggest(id, all.map((x) => x.id))}` : "En la escena no suena nada: sound.add." })
  return s
}
const placed = (tx: Tx, v: unknown): Sound["at"] => {
  if (v === null || v === undefined) return null
  if (Array.isArray(v)) { if (v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))) return v as unknown as Vec3; throw new KultureError("bad_params", "`at` es el id de un objeto, un punto [x, y, z] o null.", { path: "at", received: v }) }
  return tx.obj(tx.named(String(v))).id
}
const summary = (s: Noise): Record<string, unknown> => ({
  id: s.id, ...(s.file ? { file: s.file.path, seconds: r3(s.file.seconds) } : s.score ? { music: s.score.parts.map((p) => p.name ?? p.play) } : s.make?.design ? { design: `${s.make.design.layers.length} capas`, seconds: r3(s.make.seconds ?? 0) } : s.make ? { make: s.make } : { live: s.live }), ...(s.live ? {} : s.times.length > 1 ? { times: s.times.map(r3) } : { start: r3(s.times[0] ?? 0) }), ...(s.long !== undefined ? { duration: r3(s.long) } : {}), ...(s.loop ? { loop: true } : {}),
  gain: s.gain, ...(s.through ? { through: s.through } : {}), ...(s.speed ? { speed: s.speed } : {}), ...(s.pan ? { pan: s.pan } : {}), ...(s.band ? { band: s.band } : {}), ...(s.level ? { level: s.level.length > 8 ? `${s.level.length} puntos` : s.level } : {}), ...(s.at === null ? {} : { at: typeof s.at === "string" ? s.at : rv(s.at) }), ...(s.says ? { says: s.says } : {}),
})
/** La franja y el volumen a mano, ya mirados; lo que no se diga, como estaba. */
function shaped(p: Record<string, any>, was: Pick<Noise, "band" | "level"> = {}): Pick<Noise, "band" | "level"> {
  const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x), side = (x: unknown): boolean => x === null || (num(x) && x >= 10 && x <= 20000)
  let { band, level } = was
  if (p.band === null) band = undefined
  else if (p.band !== undefined) {
    if (!Array.isArray(p.band) || p.band.length !== 2 || !p.band.every(side) || (num(p.band[0]) && num(p.band[1]) && p.band[0] >= p.band[1])) throw new KultureError("bad_params", "`band` es [de, hasta] en hercios (de 10 a 20000), o null en un lado para no cortar.", { path: "band", received: p.band, example: { make: "gale", band: [null, 300] } })
    band = p.band as [number | null, number | null]
  }
  if (p.level === null) level = undefined
  else if (p.level !== undefined) {
    const l = p.level as [number, number][]
    if (!Array.isArray(l) || !l.length || l.length > 2000 || !l.every((x, i) => Array.isArray(x) && x.length === 2 && num(x[0]) && num(x[1]) && x[1] >= -90 && x[1] <= 40 && (!i || x[0] > l[i - 1][0]))) throw new KultureError("bad_params", "`level` es [[segundo, decibelios], …] con los segundos en orden y de −90 a 40 dB.", { path: "level", example: { make: "gale", level: [[0, -8], [3, 0], [6, -8]] } })
    level = l
  }
  return { ...(band ? { band } : {}), ...(level ? { level } : {}) }
}
/** Lo de `through`, `speed` y `pan`, sin guardar lo que no cambia nada. */
const passing = (p: Record<string, any>, was: Pick<Noise, "through" | "speed" | "pan"> = {}): Pick<Noise, "through" | "speed" | "pan"> => { const by = p.through ?? was.through, speed = p.speed ?? was.speed, pan = p.pan ?? was.pan; return { ...(by && by !== "none" ? { through: by } : {}), ...(speed && speed !== 1 ? { speed } : {}), ...(pan ? { pan } : {}) } }
/** Pone un sonido o, si ya hay uno así, lo cambia. */
export function putSound(tx: Tx, s: Noise): void {
  const all = tx.scene.sounds, i = all.findIndex((x) => x.id === s.id)
  tx.setScene({ sounds: i < 0 ? [...all, s] : all.map((x, k) => (k === i ? s : x)) })
}
/** Los que casan con «mus-*». null: no es un comodín. */
const like = (names: readonly string[], x: string): string[] | null => { if (!x.includes("*")) return null; const [a, ...rest] = x.split("*"), b = rest.at(-1)!; return names.filter((n) => n.length >= a.length + b.length && n.startsWith(a) && n.endsWith(b)) }
const freeId = (tx: Tx, name: string): string => { const base = soundId(name); let id = base; for (let n = 2; tx.scene.sounds.some((x) => x.id === id); n++) id = `${base}-${n}`; return id }
function recipeOf(p: Record<string, any>, was?: Recipe): Recipe | undefined {
  const kind = p.make ?? was?.kind
  if (!kind) {
    for (const k of ["stuff", "size", "pitch", "ground", "seed"]) if (p[k] !== undefined) throw new KultureError("bad_params", `\`${k}\` es de los ruidos hechos: va con \`make\`.`, { path: k, example: { make: "hit", [k]: p[k] } })
    return undefined
  }
  if (kind === "design") {
    for (const k of ["stuff", "size", "pitch", "ground"]) if (p[k] !== undefined) throw new KultureError("bad_params", `Un sonido montado por capas no lleva \`${k}\`: es de cada capa.`, { path: k, hint: "sound.design { name, change: { 0: { … } } } cambia una capa." })
    return { ...was!, ...(p.seed !== undefined ? { seed: p.seed } : {}) }
  }
  // Los de primer plano dicen qué se les puede pedir: lo demás no les haría nada
  const close = CLOSE[kind]
  if (!close && p.ground !== undefined) throw new KultureError("bad_params", `"${kind}" no lleva \`ground\`: es de crampon.`, { path: "ground", hint: "En un paso corriente, el suelo es `stuff`." })
  if (close) for (const k of ["stuff", "size", "pitch", "ground"] as const) if (p[k] !== undefined && !close.takes?.some((x) => x === k)) throw new KultureError("bad_params", `"${kind}" (${close.does}) no lleva \`${k}\`.`, { path: k, hint: `Se le puede pedir: ${[...(close.takes ?? []), ...(close.lasts ? ["duration"] : []), "seed", "speed"].join(", ")}.` })
  const out: Recipe = { ...(p.make && p.make !== was?.kind ? {} : was), kind, ...(p.stuff ? { stuff: p.stuff } : {}), ...(p.size !== undefined ? { size: p.size } : {}), ...(p.pitch !== undefined ? { pitch: p.pitch } : {}), ...(p.ground !== undefined ? { ground: p.ground } : {}), ...(p.seed !== undefined ? { seed: p.seed } : {}), ...(STRETCHY.has(kind) && p.duration !== undefined ? { seconds: p.duration } : {}) }
  return out
}
const MAKE = { make: S.enum(Object.keys(KINDS), "Un ruido hecho, sin archivo. Qué es cada uno: help { topic: \"sound\" }.", { optional: true }), stuff: S.enum(stuffs, "De qué es lo que se golpea, o el suelo que se pisa.", { optional: true }), size: S.num("Lo que mide lo que se golpea, en metros: lo grande suena grave.", { optional: true, min: 0.005, max: 20 }), pitch: S.num("Tono en hercios, de un pitido, una campanilla, un motor o un vaso.", { optional: true, min: 20, max: 12000 }), ground: S.enum(Object.keys(GROUND), `En crampon, qué nieve se pisa: ${Object.entries(GROUND).map(([k, v]) => `${k}, ${v}`).join("; ")}.`, { optional: true }), seed: S.int("Otra toma del mismo ruido: 1, 2, 3…", { optional: true, min: 0, max: 9999 }) }

defineOp({
  name: "sound.add",
  label: "Añadir sonido",
  summary: "Hace que algo suene en la escena: un archivo de proyectos/ (WAV; con ffmpeg instalado, también mp3, ogg o m4a) o un ruido hecho al momento (`make`: hit, step, rain, slash, glass, applause…). Para hacer uno propio, sound.design. Con `at` sale de un objeto y se oye desde la cámara. Va en el vídeo que haga render. Los pasos y los golpes de lo que se mueve los pone sound.foley; la música se escribe con sound.music.",
  params: { file: S.str("Archivo dentro de proyectos/: \"sonidos/musica.wav\".", { optional: true }), ...MAKE, name: S.str("Nombre, para cambiarlo luego. Si ya hay uno así, lo sustituye.", { optional: true }), ...COMMON },
  examples: [{ file: "sonidos/musica.wav", gain: -12, loop: true, leave: 2 }, { make: "hit", stuff: "glass", size: 0.1, start: 2.4, at: "copa" }, { make: "slash", start: 3.1, duration: 0.5 }, { make: "jingle", at: "tele", through: "tv", gain: -10 }, { make: "drizzle", gain: -8 }],
  run(tx, p) {
    if (!p.file === !p.make) throw new KultureError("bad_params", "Di `file` (un archivo) o `make` (un ruido hecho), uno de los dos.", { path: p.file ? "make" : "file", example: { make: "hit", stuff: "wood", start: 1 } })
    if (p.start !== undefined && p.times) throw new KultureError("bad_params", "`start` y `times` dicen lo mismo: pon uno.", { path: "times" })
    if (p.times && (!p.times.length || p.times.length > MOST)) throw new KultureError("bad_params", `\`times\` son de 1 a ${MOST} segundos.`, { path: "times" })
    if (p.pan && p.at !== undefined && p.at !== null) throw new KultureError("bad_params", "`pan` y `at` dicen los dos de qué lado viene: pon uno.", { path: "pan", hint: "Con `at` sale de un sitio de la escena y el lado sale solo." })
    const loaded = p.file ? loadSound(p.file) : null, make = recipeOf(p), from = p.from ?? 0
    if (loaded && from >= loaded.seconds) throw new KultureError("bad_params", `El archivo dura ${r3(loaded.seconds)} s.`, { path: "from", received: from })
    if (!loaded && (p.from !== undefined || (p.loop && !LASTING.has(p.make)))) throw new KultureError("bad_params", "`from` y `loop` son de los archivos. Para que un ruido se repita, `times`.", { path: p.from !== undefined ? "from" : "loop" })
    const id = soundCalled(tx.scene.sounds, p.name)?.id ?? freeId(tx, p.name ?? (loaded ? loaded.path.split("/").at(-1)!.replace(/\.\w+$/, "") : p.make))
    const s: Noise = {
      id, ...passing(p), ...shaped(p), ...(loaded ? { file: { path: loaded.path, seconds: loaded.seconds } } : { make: make! }), times: (p.times ?? [p.start ?? 0]).toSorted((a: number, b: number) => a - b), from, ...(p.duration !== undefined && !make?.seconds ? { long: p.duration } : {}),
      loop: !!p.loop, gain: p.gain ?? 0, fade: p.fade ?? (make && LASTING.has(make.kind) ? 0.5 : 0), leave: p.leave ?? (make && LASTING.has(make.kind) ? 0.5 : p.duration !== undefined && loaded ? 0.05 : 0), at: placed(tx, p.at),
    }
    putSound(tx, s)
    return summary(s)
  },
})

/** Las capas que quedan: las que se dan, las de una receta o las que ya tenía, con lo que se cambie de cada una. */
function layersOf(p: Record<string, any>, was: readonly Layer[] | undefined): readonly Layer[] {
  if (p.layers && p.like) throw new KultureError("bad_params", "`like` ya trae sus capas: di `layers` o `like`, uno de los dos.", { path: "layers", hint: "Para retocar una receta, `change`; para sumarle capas, `add`." })
  if (p.like && !RECIPES[p.like]) throw new KultureError("bad_params", `No hay receta "${p.like}".`, { path: "like", hint: `Hay: ${Object.keys(RECIPES).join(", ")}.${suggest(p.like, Object.keys(RECIPES))}` })
  const base = p.layers ?? (p.like ? RECIPES[p.like].layers : was), example = { name: "choque", layers: [{ hit: "sword", with: "greatsword", force: 0.9, loose: 0.5 }, { rub: "sword", on: "steel", at: 0.03, long: 0.15, gain: -10 }] }
  if (!base) throw new KultureError("bad_params", "Di qué suena: `layers`, una lista de capas, o `like`, una receta de la que partir.", { path: "layers", hint: `Capas: ${Object.entries(KNOWN).map(([k, v]) => `${k} (${v.does})`).join("; ")}. Recetas: ${Object.keys(RECIPES).join(", ")}.`, example })
  const fine = (l: unknown, path: string): Layer[] => { const list = [l].flat(); if (!list.length || !list.every((x) => x && typeof x === "object")) throw new KultureError("bad_params", "Las capas son una lista de objetos.", { path, received: l, example }); return list as Layer[] }
  const out: (Layer | null)[] = [...fine(base, "layers")]
  for (const [k, v] of Object.entries((p.change ?? {}) as Record<string, any>)) {
    const i = Number(k), old = out[i], path = `change.${k}`
    if (!old) throw new KultureError("bad_params", `No hay capa ${k}: van de 0 a ${out.length - 1}.`, { path, hint: out.map((l, j) => `${j}: ${Object.keys(KNOWN).find((q) => l?.[q] !== undefined) ?? "?"}`).join(", ") })
    if (v !== null && (typeof v !== "object" || Array.isArray(v))) throw new KultureError("bad_params", "De cada capa se dice lo que cambia, o null para quitarla.", { path, received: v, example: { name: "choque", change: { 1: { gain: -6 }, 2: null } } })
    // Si pasa a ser otra cosa, deja de ser la que era
    out[i] = v === null ? null : Object.fromEntries(Object.entries({ ...(Object.keys(v).some((q) => KNOWN[q] && old[q] === undefined && !known(old).takes.includes(q)) ? {} : old), ...v }).filter(([, x]) => x !== null))
  }
  const all = [...out.filter((l) => l !== null), ...(p.add ? fine(p.add, "add") : [])]
  if (!all.length || all.length > 64) throw new KultureError("bad_params", all.length ? "Caben 64 capas." : "Sin capas no suena nada.", { path: "layers", received: all.length })
  return all
}
const known = (l: Layer): (typeof KNOWN)[string] => KNOWN[Object.keys(KNOWN).find((k) => l[k] !== undefined) ?? "hit"]
defineOp({
  name: "sound.design",
  label: "Montar sonido",
  summary: "Hace el sonido que quieras, por capas, sin archivos: golpes y roces de cosas de verdad (de qué son, qué forma y tamaño tienen, con qué se les da), montones de piezas, roturas, aire, explosiones, electricidad, energía, gargantas y sintetizador; luego, el sitio donde suena y el estilo. Contesta lo que se oye, en palabras y en números, y avisa si suena a hecho con cuentas. Con el nombre de uno ya montado, cambia solo lo que se dice.",
  params: {
    name: S.str("Nombre, para afinarlo luego. Con uno que ya hay, lo cambia.", { optional: true }),
    layers: S.any("Las capas, todas a la vez: [{ hit: \"sword\", with: \"shield\", force: 0.8 }, { noise: 3000, long: 0.1, at: 0.02, gain: -8 }]. Qué hay y qué lleva cada una: help { topic: \"sfx\" }.", { optional: true }),
    like: S.str(`Una receta de la que partir: ${Object.keys(RECIPES).join(", ")}.`, { optional: true }),
    change: S.any("Lo que cambia de cada capa, por su número (la primera es la 0): { 0: { with: \"axe\" }, 2: { gain: -6 }, 3: null }; null la quita.", { optional: true }),
    add: S.any("Capas de más.", { optional: true }),
    space: S.enum(Object.keys(SPACES), `Dónde suena: ${Object.entries(SPACES).map(([k, v]) => `${k}, ${v}`).join("; ")}. Sin decirlo, field.`, { optional: true }),
    far: S.num("A cuántos metros está hecho: de lejos pierde lo agudo y manda el eco.", { optional: true, min: 0, max: 5000 }),
    style: S.enum(Object.keys(STYLES), `Cómo: ${Object.entries(STYLES).map(([k, v]) => `${k}, ${v}`).join("; ")}.`, { optional: true }),
    drive: S.num("Lo que se aprieta todo, de 0 a 1: más fuerte y más sucio.", { optional: true, min: 0, max: 1 }),
    bend: S.any("Semitonos que sube o baja todo: un número o [[segundo, semitonos], …]. −12 lo hace el doble de grande.", { optional: true }),
    sung: S.bool("Tiene que cantar (una campana, un tono): que mande una nota no es un fallo.", { optional: true }),
    seed: S.int("Otra toma del mismo sonido: 1, 2, 3…", { optional: true, min: 0, max: 9999 }),
    ...COMMON,
  },
  examples: [{ name: "choque", like: "clash", start: 1.2 }, { name: "maza", layers: [{ hit: "shield", with: "hammer", force: 0.9, loose: 0.4 }, { thump: 70, long: 0.15 }], space: "hall", style: "cine" }, { name: "choque", change: { 0: { with: "axe" }, 3: null }, far: 12 }],
  run(tx, p) {
    if (p.start !== undefined && p.times) throw new KultureError("bad_params", "`start` y `times` dicen lo mismo: pon uno.", { path: "times" })
    if (p.times && (!p.times.length || p.times.length > MOST)) throw new KultureError("bad_params", `\`times\` son de 1 a ${MOST} segundos.`, { path: "times" })
    if (p.from !== undefined) throw new KultureError("bad_params", "`from` es de los archivos: aquí, quita o mueve capas.", { path: "from" })
    const old = soundCalled(tx.scene.sounds as readonly Noise[], p.name), had = old?.make?.design, from = p.like ? RECIPES[p.like] : p.layers ? undefined : had
    if (old && !had && !p.layers && !p.like) throw new KultureError("bad_params", `"${old.id}" no está montado por capas.`, { path: "name", hint: "Da `layers` o `like` para sustituirlo, o cámbialo con sound.update." })
    if ((p.pan ?? old?.pan) && (p.at === undefined ? old?.at ?? null : p.at) !== null) throw new KultureError("bad_params", "`pan` y `at` dicen los dos de qué lado viene: pon uno.", { path: "pan" })
    const loop = p.loop ?? old?.loop ?? false, pick = <K extends "space" | "far" | "style" | "drive" | "bend" | "sung">(k: K): Partial<Design> => { const v = p[k] ?? from?.[k]; return v === undefined ? {} : { [k]: v } }
    const design: Design = { layers: layersOf(p, had?.layers), ...pick("space"), ...pick("far"), ...pick("style"), ...pick("drive"), ...pick("bend"), ...pick("sung"), ...(loop ? { lap: true } : {}) }, seed = p.seed ?? old?.make?.seed, made: Recipe = { kind: "design", ...(seed ? { seed } : {}), design }
    // Se toca ya: es lo que dice si se puede, cuánto dura y qué se oye
    const channels = played(made), seconds = r3(channels[0].length / RATE), id = old ? old.id : freeId(tx, p.name ?? p.like ?? "sonido"), base: Partial<Noise> = old && had ? old : {}
    const s: Noise = {
      ...(old && had ? { ...passing(p, old), ...shaped(p, old) } : { ...passing(p), ...shaped(p) }), id, make: { ...made, seconds }, times: p.times?.toSorted((a: number, b: number) => a - b) ?? (p.start !== undefined ? [p.start] : base.times ?? [0]), from: 0, ...(p.duration ?? base.long ? { long: p.duration ?? base.long } : {}),
      loop, gain: p.gain ?? base.gain ?? 0, fade: p.fade ?? base.fade ?? 0, leave: p.leave ?? base.leave ?? (p.duration !== undefined || loop ? 0.1 : 0), at: p.at !== undefined ? placed(tx, p.at) : base.at ?? null,
    }
    putSound(tx, s)
    const { warnings, ...hears } = hear(channels, { sung: !!design.sung, loop })
    tx.warnings.push(...warnings)
    return { ...summary(s), ...(p.like || p.change || p.add ? { layers: design.layers } : {}), hears }
  },
})

defineOp({
  name: "sound.update",
  label: "Cambiar sonido",
  summary: "Cambia un sonido: cuándo empieza, a qué volumen, de dónde sale o qué ruido es. Solo cambia lo que se dice.",
  params: { id: S.str("El sonido."), ...MAKE, ...COMMON },
  examples: [{ id: "musica", gain: -18 }, { id: "hit", start: 2.6 }],
  run(tx, p) {
    const s = soundNamed(tx, p.id) as Noise, { id: _i, ...rest } = p, { through: _t, speed: _s, pan: _p, band: _b, level: _l, ...plain } = s
    if (!Object.values(rest).some((v) => v !== undefined)) throw new KultureError("bad_params", "Di qué cambia: start, times, gain, at…", { path: "gain", example: { id: s.id, gain: -6 } })
    if (p.start !== undefined && p.times) throw new KultureError("bad_params", "`start` y `times` dicen lo mismo: pon uno.", { path: "times" })
    if (p.make && !s.make) throw new KultureError("bad_params", `"${s.id}" no es un ruido hecho.`, { path: "make", hint: "Bórralo con sound.delete y pon otro con sound.add." })
    if (!s.make && !s.live) for (const k of ["stuff", "size", "pitch", "ground", "seed"]) if (p[k] !== undefined) throw new KultureError("bad_params", `"${s.id}" no es un ruido hecho: no lleva \`${k}\`.`, { path: k })
    if (s.live) for (const k of ["start", "times", "duration", "from", "loop", "size", "pitch", "ground", "at"]) if (p[k] !== undefined) throw new KultureError("bad_params", `"${s.id}" suena cuando se mueven las cosas: no lleva \`${k}\`.`, { path: k, hint: "Cambia la animación y cambiará él; aquí, `gain` y `stuff`." })
    if ((p.pan ?? s.pan) && (p.at === undefined ? s.at : p.at) !== null) throw new KultureError("bad_params", "`pan` y `at` dicen los dos de qué lado viene: pon uno.", { path: p.pan ? "pan" : "at", hint: "`pan: 0` o `at: null` quitan el que hay." })
    const make = s.make ? recipeOf(p, s.make) : undefined
    const next: Noise = {
      ...plain, ...passing(p, s), ...shaped(p, s), ...(make ? { make } : {}), ...(s.live && p.stuff ? { live: { ...s.live, stuff: p.stuff } } : {}), ...(p.times ? { times: p.times.toSorted((a: number, b: number) => a - b) } : p.start !== undefined ? { times: s.times.length > 1 ? s.times.map((t) => t - s.times[0] + p.start) : [p.start] } : {}),
      ...(p.duration !== undefined && !make?.seconds ? { long: p.duration } : {}), ...(p.from !== undefined ? { from: p.from } : {}), ...(p.loop !== undefined ? { loop: p.loop } : {}), ...(p.gain !== undefined ? { gain: p.gain } : {}), ...(p.fade !== undefined ? { fade: p.fade } : {}), ...(p.leave !== undefined ? { leave: p.leave } : {}), ...("at" in p && p.at !== undefined ? { at: placed(tx, p.at) } : {}),
    }
    if (s.says && next.times[0] !== s.times[0]) tx.warnings.push(`Has movido la voz, pero no la boca: para las dos, anim.say { name, start }.`)
    putSound(tx, next)
    return summary(next)
  },
})

defineOp({
  name: "sound.delete",
  label: "Quitar sonido",
  summary: "Quita un sonido, varios o todos. También un frenazo (sound.slow) o un apartado (sound.duck), por su nombre.",
  params: { id: S.words("El sonido, una lista, \"*\" para todos, o los que empiecen igual: \"mus-*\".") },
  examples: [{ id: "lluvia" }, { id: "prueba-*" }],
  run(tx, p) {
    const mix = tx.scene.mix as Mix, slow = mix.slow ?? [], duck = mix.duck ?? [], names = [...tx.scene.sounds, ...slow, ...duck].map((x) => x.id)
    const ids: string[] = [...new Set<string>(p.id.flatMap((x: string) => (names.includes(x) ? [x] : like(names, x) ?? [soundNamed(tx, x).id])))], stays = (x: string): boolean => !ids.includes(x)
    tx.setScene({ sounds: tx.scene.sounds.filter((x) => stays(x.id)) })
    // Lo que mandaba o se apartaba deja de contar
    setMix(tx, { slow: slow.filter((x) => stays(x.id)).map((x) => ({ ...x, ...(x.except ? { except: x.except.filter(stays) } : {}), ...(x.only ? { only: x.only.filter(stays) } : {}) })).filter((x) => !x.only || x.only.length), duck: duck.filter((x) => stays(x.id)).map((x) => ({ ...x, down: x.down.filter(stays), under: x.under.filter(stays) })).filter((x) => x.down.length && x.under.length) })
    return { deleted: ids, left: tx.scene.sounds.map((x) => x.id) }
  },
})

/** Cambia los frenazos y los apartados. Los que no hay, no se guardan. */
function setMix(tx: Tx, { slow, duck }: { slow?: readonly Slow[]; duck?: readonly Duck[] }): void {
  const { slow: s0, duck: d0, ...mix } = tx.scene.mix as Mix, s = slow ?? s0 ?? [], d = duck ?? d0 ?? [], next: Mix = { ...mix, ...(s.length ? { slow: s } : {}), ...(d.length ? { duck: d } : {}) }
  if (JSON.stringify(next) !== JSON.stringify(tx.scene.mix)) tx.setScene({ mix: next })
}

const PART = S.obj({
  play: S.enum(Object.keys(VOICES), "El instrumento. Cuáles hay y cómo suenan: help { topic: \"sound\" }."),
  notes: S.str(`Las notas, en un texto: "p d4 f4 a4:2 | < (g4 a4)x2 | f Dm:4". ${HOW}`),
  name: S.str("Nombre de la parte, si hay dos del mismo instrumento.", { optional: true }),
  gain: S.num("Decibelios de más o de menos sobre su sitio en la orquesta.", { optional: true, min: -40, max: 18 }),
  pan: S.num("De −1 (izquierda) a 1 (derecha). Sin decirlo, donde se sienta en una orquesta.", { optional: true, min: -1, max: 1 }),
  bar: S.num("En qué compás entra. El primero es el 1.", { optional: true, min: 1 }),
  step: S.num("Lo que dura una nota sin `:`, en tiempos: 0.5 son corcheas.", { optional: true, min: 0.03, max: 64 }),
  transpose: S.int("Semitonos que sube o baja entera.", { optional: true, min: -36, max: 36 }),
  wet: S.num("Cuánta sala, sobre lo suyo: 0, seco; 2, el doble.", { optional: true, min: 0, max: 4 }),
  sing: S.enum(SUNG, "La vocal del coro.", { optional: true }),
  ring: S.bool("Con el pedal: el piano no se apaga al soltar cada nota.", { optional: true }),
}, "Una parte: un instrumento y lo que toca.")
function tempoOf(v: unknown): Tempo {
  const fine = (x: unknown): x is number => typeof x === "number" && x >= 20 && x <= 400
  if (fine(v)) return v
  if (Array.isArray(v) && v.length && v.every((m) => m && typeof m === "object" && typeof m.bar === "number" && m.bar >= 1 && fine(m.bpm) && (m.ramp === undefined || typeof m.ramp === "boolean")) && new Set(v.map((m) => m.bar)).size === v.length) return v.map(({ bar, bpm, ramp }) => ({ bar, bpm, ...(ramp ? { ramp } : {}) }))
  throw new KultureError("bad_params", "`tempo` son negras por minuto, de 20 a 400, o una lista de cambios.", { path: "tempo", received: v, hint: "Una lista: [{ bar: 1, bpm: 90 }, { bar: 9, bpm: 120, ramp: true }]; con `ramp`, llega poco a poco desde el cambio anterior.", example: { tempo: 96 } })
}
defineOp({
  name: "sound.music",
  label: "Música",
  summary: "Escribe una pieza con notas y la toca una orquesta calculada al momento, sin archivos: cuerda, metales, coro, piano, taikos, cuerda pulsada oriental, flauta de bambú y golpes de tráiler. Se coloca en la escena como cualquier sonido. Con el mismo nombre, la sustituye.",
  params: {
    name: S.str("Nombre, para cambiarla luego.", { optional: true }),
    parts: S.arr(PART, "Las partes, todas a la vez.", { min: 1 }),
    tempo: S.any("Negras por minuto, o una lista de cambios [{ bar, bpm, ramp? }].", { default: 100 }),
    meter: S.str("Compás.", { default: "4/4" }),
    scale: S.str("Escala de los barridos (d3..d6): \"d minor pentatonic\", \"e hirajoshi\", \"c major\".", { optional: true }),
    human: S.num("Lo que se equivoca quien toca: 0, una máquina; 1, gente cansada.", { default: 0.35, min: 0, max: 1 }),
    room: S.num("La sala donde se toca: 0, seco; 0.5, un auditorio; 1, una catedral.", { default: 0.5, min: 0, max: 1 }),
    ...COMMON,
    from: S.num("Desde qué segundo de la pieza.", { optional: true, min: 0 }), loop: S.bool("Al acabar su último compás empieza otra vez, sin costura.", { optional: true }),
  },
  examples: [
    { name: "tema", tempo: 92, scale: "d minor pentatonic", start: 0, gain: -4, parts: [{ play: "guzheng", notes: "mf d3+d4 a4 c5 d5 | f5:2^ d5 c5 | d4..d6:1 a5 g5 f5" }, { play: "strings", step: 0.25, bar: 2, notes: "mp < (d3' d3' a3' d3')x4 | ff d2+d3+a3:4" }, { play: "taiko", bar: 2, notes: "f x! x:1/2 x:1/2 x:2~ | ff x:4!" }] },
    { name: "calma", tempo: 66, meter: "3/4", loop: true, gain: -12, parts: [{ play: "piano", ring: true, notes: "p c3 g3+e4 g3+e4 | a2 e3+c4 e3+c4" }] },
  ],
  run(tx, p) {
    if (p.start !== undefined && p.times) throw new KultureError("bad_params", "`start` y `times` dicen lo mismo: pon uno.", { path: "times" })
    if (p.times && (!p.times.length || p.times.length > MOST)) throw new KultureError("bad_params", `\`times\` son de 1 a ${MOST} segundos.`, { path: "times" })
    const parts = p.parts as Part[]
    parts.forEach((x, i) => {
      if (x.sing && x.play !== "choir") throw new KultureError("bad_params", `${x.play} no canta: \`sing\` es del coro.`, { path: `parts[${i}].sing` })
      if (x.ring !== undefined && VOICES[x.play].damp === undefined) throw new KultureError("bad_params", `\`ring\` es el pedal del piano: ${x.play} ${VOICES[x.play].rings ? "ya suena hasta que se apaga solo" : "suena lo que dure la nota"}.`, { path: `parts[${i}].ring` })
    })
    const score: Score = { tempo: tempoOf(p.tempo), meter: p.meter, ...(p.scale ? { scale: p.scale } : {}), human: p.human, room: p.room, parts }, read = readScore(score), speed = p.speed ?? 1
    tx.warnings.push(...read.warnings)
    if (p.from !== undefined && p.from >= read.seconds) throw new KultureError("bad_params", `La pieza dura ${r3(read.seconds)} s.`, { path: "from", received: p.from })
    const id = soundCalled(tx.scene.sounds, p.name)?.id ?? freeId(tx, p.name ?? "musica"), start = p.start ?? p.times?.[0] ?? 0
    const s: Noise = { id, score, ...passing(p), times: (p.times ?? [p.start ?? 0]).toSorted((a: number, b: number) => a - b), from: p.from ?? 0, ...(p.duration !== undefined ? { long: p.duration } : {}), loop: !!p.loop, gain: p.gain ?? 0, fade: p.fade ?? 0, leave: p.leave ?? (p.duration !== undefined || p.loop ? 0.3 : 0), at: placed(tx, p.at) }
    putSound(tx, s)
    // Dónde cae cada compás, que es con lo que se casa la imagen
    const bar = read.clock(beatsIn(score.meter)), steady = typeof score.tempo === "number"
    return {
      ...summary(s), seconds: r3(read.seconds / speed), ends: r3(start + (read.seconds - s.from) / speed), bars: read.bars, ...(steady ? { bar: r3(bar / speed) } : { barsAt: Array.from({ length: Math.min(64, read.bars) }, (_, i) => r3(start + (read.clock(i * beatsIn(score.meter)) - s.from) / speed)) }),
      parts: read.parts.map(({ part, marks }) => { const keys = marks.flatMap((m) => m.keys); return { play: part.play, notes: marks.length, from: r3(start + (read.clock(marks[0].at) - s.from) / speed), ...(keys.length ? { range: `${nameOf(keys.reduce((a, b) => Math.min(a, b)))}–${nameOf(keys.reduce((a, b) => Math.max(a, b)))}` } : {}) } }),
    }
  },
})

/** Un nombre que no usa nadie en la mezcla, o el que ya hay si se pide el mismo. */
const mixId = (tx: Tx, name: string | undefined, base: string, mine: readonly { id: string }[]): string => { if (name) return name; let id = base; for (let n = 2; mine.some((x) => x.id === id) || tx.scene.sounds.some((x) => x.id === id); n++) id = `${base}-${n}`; return id }
const those = (tx: Tx, ids: string[] | undefined): string[] | undefined => ids && [...new Set(ids.flatMap((x) => { const some = like(tx.scene.sounds.map((s) => s.id), x); return some?.length ? some : [soundNamed(tx, x).id] }))]
defineOp({
  name: "sound.slow",
  label: "Frenar el tiempo",
  summary: "El tiempo se frena en lo que suena: de `start` a `end` todo baja de tono y va más despacio, como una cinta a la que se le pone el dedo, y luego vuelve. Lo que empieza dentro también sale lento. Lo que ya sonaba sigue después donde se quedó, así que acaba más tarde.",
  params: {
    start: S.num("Segundo en que empieza a frenarse.", { min: 0 }), end: S.num("Segundo en que ya va otra vez normal.", { min: 0 }),
    rate: S.num("Lo despacio que llega a ir: 0.25, cuatro veces más lento y dos octavas más grave; 1 lo quita.", { default: 0.25, min: 0.05, max: 1 }),
    into: S.num("Segundos que tarda en frenarse.", { default: 0.35, min: 0.01 }), back: S.num("Segundos que tarda en volver.", { default: 0.35, min: 0.01 }),
    only: S.words("Solo estos sonidos. Vale \"mus-*\".", { optional: true }), except: S.words("Todos menos estos: la música, quien narra.", { optional: true }), name: S.str("Nombre, para cambiarlo o quitarlo.", { optional: true }),
  },
  examples: [{ start: 21, end: 24.5, rate: 0.2, except: ["musica"] }],
  run(tx, p) {
    if (p.end - p.start < 0.05) throw new KultureError("bad_params", "`end` va detrás de `start`.", { path: "end", received: p.end })
    if (p.into + p.back > p.end - p.start + 1e-9) throw new KultureError("bad_params", `Frenar (${p.into} s) y volver (${p.back} s) no caben en ${r3(p.end - p.start)} s.`, { path: "into", hint: "Baja `into` y `back`, o alarga el tramo." })
    if (p.only && p.except) throw new KultureError("bad_params", "`only` y `except` dicen lo contrario: pon uno.", { path: "except" })
    const all = (tx.scene.mix as Mix).slow ?? [], only = those(tx, p.only), except = those(tx, p.except), id = mixId(tx, p.name, "freno", all), rest = all.filter((x) => x.id !== id)
    if (p.rate === 1) { setMix(tx, { slow: rest }); return { deleted: id } }
    const s: Slow = { id, start: p.start, end: p.end, rate: p.rate, into: p.into, back: p.back, ...(only ? { only } : {}), ...(except ? { except } : {}) }
    setMix(tx, { slow: [...rest, s] })
    return { ...s, octaves: r3(Math.log2(p.rate)) }
  },
})
defineOp({
  name: "sound.duck",
  label: "Apartar un sonido",
  summary: "Baja unos sonidos mientras suenan otros: la música cuando alguien habla, el ambiente cuando cae el golpe. Se aparta justo antes de que entren y vuelve despacio.",
  params: {
    id: S.words("Lo que se aparta: un sonido o varios."), under: S.words("Lo que manda: mientras suene, lo otro baja."),
    by: S.num("Decibelios que baja; 0 lo quita.", { default: -9, min: -60, max: 0 }), attack: S.num("Segundos que tarda en bajar.", { default: 0.12, min: 0.01, max: 5 }), release: S.num("Segundos que tarda en volver.", { default: 0.6, min: 0.02, max: 20 }), name: S.str("Nombre, para cambiarlo o quitarlo.", { optional: true }),
  },
  examples: [{ id: "musica", under: ["voz-ana", "tajo"], by: -10 }],
  run(tx, p) {
    const all = (tx.scene.mix as Mix).duck ?? [], down = those(tx, p.id)!, under = those(tx, p.under)!, both = down.find((x) => under.includes(x)), id = p.name ?? all.find((x) => x.down.join() === down.join() && x.under.join() === under.join())?.id ?? mixId(tx, undefined, "aparta", all), rest = all.filter((x) => x.id !== id)
    if (both) throw new KultureError("bad_params", `"${both}" no puede apartarse de sí mismo.`, { path: "under" })
    if (p.by === 0) { setMix(tx, { duck: rest }); return { deleted: id } }
    const d: Duck = { id, down, under, by: p.by, attack: p.attack, release: p.release }
    setMix(tx, { duck: [...rest, d] })
    return { ...d }
  },
})

defineOp({
  name: "sound.foley",
  label: "Sonidos de lo que se mueve",
  summary: "Pone solos los ruidos de lo que pasa: cada paso de quien anda, según el suelo que pisa, y cada golpe de lo que cae o choca, según su material, su tamaño y su fuerza. No hay que decir cuándo: salen de la animación, y si la cambias, cambian con ella.",
  params: {
    of: S.refs("De quién. Sin decirlo, de todo lo que se mueva, también lo que se añada después.", { optional: true }),
    steps: S.bool("Los pasos.", { default: true }), hits: S.bool("Los golpes.", { default: true }),
    stuff: S.enum(stuffs, "El suelo, donde no haya ninguno del que se sepa el material.", { optional: true }), gain: S.num("Decibelios de más o de menos.", { default: 0, min: -60, max: 24 }), name: S.str("Nombre.", { default: "ruidos" }),
  },
  examples: [{}, { of: "ana", hits: false, stuff: "stone", gain: -3 }],
  run(tx, p) {
    if (!p.steps && !p.hits) throw new KultureError("bad_params", "Con `steps` y `hits` en false no queda nada que suene.", { path: "steps" })
    const of = p.of ? p.of.map((x: string) => tx.obj(x).id) : null, live = { steps: p.steps, hits: p.hits, of, ...(p.stuff ? { stuff: p.stuff } : {}) }
    putSound(tx, { ...passing({}, tx.scene.sounds.find((x) => x.id === p.name) as Noise | undefined), id: p.name, live, times: [], from: 0, loop: false, gain: p.gain, fade: 0, leave: 0, at: null })
    const events = eventsIn(tx.state, 0, timeLength(tx.state) + 0.5, live), count = (k: string): number => events.filter((e) => e.kind === k).length
    if (!events.length) tx.warnings.push("Ahora mismo nadie pisa ni choca nada: sonará cuando algo ande (anim.walk) o caiga (object.drop con record).")
    return { id: p.name, steps: count("step"), hits: count("hit"), first: events.slice(0, 12).map((e) => ({ t: r3(e.t), what: e.kind, of: e.of, stuff: e.stuff })), ...(events.length > 12 ? { more: events.length - 12 } : {}) }
  },
})

defineOp({
  name: "sound.mix",
  label: "Mezcla",
  summary: "Cómo se mezcla todo lo que suena. De fábrica sale al volumen de un vídeo corriente (−16 LUFS), sin pasarse nunca, y con un poco de sala.",
  params: {
    volume: S.num("Decibelios de más o de menos para todo.", { optional: true, min: -40, max: 12 }), room: S.num("Eco del sitio, de 0 (al aire libre) a 1 (una nave). No lo lleva lo que no tiene sitio, como la música.", { optional: true, min: 0, max: 1 }),
    loudness: S.any("A cuántos LUFS se pone: −14 fuerte, −23 como la tele. null, sin tocar.", { optional: true, nullable: true }),
  },
  examples: [{ room: 0.6 }, { loudness: -14 }],
  run(tx, p) {
    if (p.volume === undefined && p.room === undefined && p.loudness === undefined) throw new KultureError("bad_params", "Di qué cambia: volume, room o loudness.", { path: "volume" })
    if (p.loudness !== undefined && p.loudness !== null && !(typeof p.loudness === "number" && p.loudness >= -40 && p.loudness <= -8)) throw new KultureError("bad_params", "`loudness` va de −40 a −8, o null.", { path: "loudness", received: p.loudness })
    const mix = { ...tx.scene.mix, ...(p.volume !== undefined ? { volume: p.volume } : {}), ...(p.room !== undefined ? { room: p.room } : {}), ...(p.loudness !== undefined ? { loudness: p.loudness } : {}) }
    tx.setScene({ mix })
    return { ...mix }
  },
})
