// El montaje: planos ya rodados (carpetas de fotogramas o vídeos), uno detrás de otro, con sus cortes y fundidos, y encima los rótulos y el
// sonido de la escena. Nada se vuelve a calcular: cada fotograma se lee, se mezcla si toca y va a la cinta. Los fotogramas los preparan varios
// hilos (frame.ts) y la banda sonora, otros a la vez; aquí se ponen en orden y se escriben las letras.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname } from "node:path"
import type { State } from "../core/doc.ts"
import type { Eye } from "../core/eye.ts"
import { KultureError } from "../core/errors.ts"
import { readImage } from "../io/image.ts"
import { encodePNG } from "../look/png.ts"
import { r3 } from "../math/vec.ts"
import { Crew, crew } from "../side/crew.ts"
import { voiced } from "../sound/rehearse.ts"
import type { Soundtrack } from "../sound/track.ts"
import { frameFile } from "../tex/footage.ts"
import { type Reel, findReel } from "../tex/reel.ts"
import { locate } from "../tex/photos.ts"
import type { Fit, Laid } from "./fit.ts"
import { type FrameWork, type Over, type Shown, type Source, frameWork, grey } from "./frame.ts"
import { type Quad, type Warp, pinned, steadied } from "../track/steady.ts"
import { rateOf } from "./shot.ts"
import { Tape } from "./tape.ts"
import { TOWARD, WAYS, type Way } from "./turnover.ts"
import { Watch } from "./watch.ts"
import { lazily } from "../core/lazy.ts"

const titlesLater = lazily(import.meta.url)<typeof import("./titles.ts")>("./titles.ts")

type Clip = { file: string; from?: number; to?: number; mix?: number; way?: string; toward?: string; color?: string; speed?: number | readonly (readonly [number, number])[]; fit?: Fit; steady?: boolean | number }
type Placed = { /** Lo que se ve en cada fotograma suyo. */ shows: Source[]; /** En qué fotograma de la película empieza y cuántos dura el paso desde el anterior. */ at: number; mix: number; way: Way }
/** Una imagen o un vídeo encima de la película. */
type Above = { shows: Source[]; at: number; /** Hasta qué fotograma; sin decir, el final. */ until?: number; box: readonly [number, number, number, number]; laid: Omit<Laid, "box">; in: number; out: number; /** Si va en algo plano de la película: sus cuatro esquinas en cada fotograma. */ quads?: readonly Quad[] }
export type Cut = { state: State; clips: unknown; over?: unknown; fps?: unknown; fade?: unknown; /** El ancho de la película y su proporción; sin decir, los del primer plano. */ width?: number; aspect?: number; file: string; mute?: boolean }
export type Montage = { png: Buffer; frames: number; seconds: number; bytes: number; width: number; height: number; track: Soundtrack | null; report: object; plan: { file: string; at: number; frames: number }[] }

const EXAMPLE = { video: { join: [{ file: "planos/01" }, { file: "planos/02", mix: 0.5 }, { file: "renders/final.mp4", from: 1, to: 4 }] } }
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const bad = (path: string, why: string, received: unknown): never => { throw new KultureError("bad_params", why, { path, received, example: EXAMPLE }) }

const secs = (v: unknown, path: string, name: string, least = 0): number => (num(v) && v >= least ? v : bad(path, `\`${name}\` son segundos${least ? `, desde ${least}` : ""}.`, v))
/** Lo que se ve en cada fotograma de un trozo: `n` fotogramas de película desde el segundo `from` de `reel`, a su paso. `clock`: el segundo suyo que toca en cada uno. `smooth`: va a otra velocidad (si no, un plano hecho a doses se queda a doses). */
function shown(reel: Reel, rate: number, clock: readonly number[], fps: number, path: string, smooth: boolean, fit?: Fit, still?: { first: number; warps: readonly Warp[] }): Source[] {
  const at = (k: number): string => frameFile({ ...reel, fps: rate }, Math.min(reel.count - 1, Math.max(0, k))), put = (name: string): string => locate(name) ?? name
  // Sin temblor: a cada fotograma, lo suyo
  const order = new Map(still ? still.warps.map((w, i) => [put(at(still.first + i)), w] as const) : []), eased = (s: Source): Source => (still ? { ...s, warps: [s.file, ...(s.with ?? [])].map((f) => order.get(f) ?? [1, 0, 0, 0]) } : s)
  return clock.map((t, i): Source => {
    const x = t * rate, step = Math.abs((clock[i + 1] ?? 2 * t - (clock[i - 1] ?? t - 1 / fps)) - t) * rate, name = at(Math.floor(x + 1e-6)), base = { file: put(name), name, path, ...(fit ? { fit } : {}) }
    if (!smooth) return base
    // Más lento de lo que se rodó: lo que falta entre dos fotogramas se busca. Más rápido: la media de los que se salta, y queda su estela
    if (step < 0.95) { const u = x - 0.5 - Math.floor(x - 0.5), k = Math.floor(x - 0.5), first = at(k), next = at(k + 1); return u < 0.02 || first === next ? { ...base, file: put(first), name: first } : u > 0.98 ? { ...base, file: put(next), name: next } : { ...base, file: put(first), name: first, with: [put(next)], u } }
    if (step > 1.6) { const n = Math.min(8, Math.round(step)), more = Array.from({ length: n - 1 }, (_, k) => put(at(Math.floor(x + ((k + 1) * step) / n)))).filter((f) => f !== base.file); return more.length ? { ...base, with: more } : base }
    return base
  }).map(eased)
}
/** El reloj de un trozo a otra velocidad: qué segundo suyo toca en cada fotograma de película. `speed`: un número, o [segundo de película, velocidad] y entre uno y otro va poco a poco. */
function clockOf(speed: Clip["speed"], from: number, to: number, fps: number, path: string): number[] {
  const list = speed === undefined ? [[0, 1]] : num(speed) ? [[0, speed]] : speed
  if (!Array.isArray(list) || !list.length || !list.every((p) => Array.isArray(p) && p.length === 2 && p.every(num)) || list.some((p, i) => i > 0 && p[0] <= list[i - 1][0]) || list.some(([, v]) => Math.abs(v) < 0.02 || Math.abs(v) > 50) || list.some(([, v]) => v * list[0][1] < 0)) return bad(`${path}.speed`, "`speed` es cuántas veces más deprisa (0.25, cuatro veces más lento; 8, cámara rápida; −1, hacia atrás), o una lista [[segundo, velocidad], …] para que cambie por el camino.", speed)
  const back = list[0][1] < 0, long = to - from, out: number[] = [], rate = (t: number): number => { const k = list.findIndex((p) => p[0] > t); if (k <= 0) return Math.abs(k ? list[list.length - 1][1] : list[0][1]); const [a, x] = list[k - 1], [b, y] = list[k], u = (t - a) / (b - a); return Math.abs(x + (y - x) * u * u * (3 - 2 * u)) }
  // El centro de cada fotograma: así, a velocidad uno, sale justo el que toca
  for (let i = 0, s = 0; out.length < 60 * 3600; i++) { const v = rate(i / fps) / fps; if (s + v / 2 > long + 1e-6 && out.length) break; out.push(back ? to - s - v / 2 : from + s + v / 2); s += v }
  return out
}

const CLIP = ["file", "from", "to", "mix", "way", "toward", "color", "speed", "fit", "steady"], FITS = ["cover", "contain", "stretch"]
/** Dónde cae cada plano. */
function placed(clips: unknown, fps: number): { clips: Placed[]; frames: number; names: string[]; notes: string[] } {
  if (!Array.isArray(clips) || !clips.length || clips.length > 500) bad("video.join", "`join` es la lista de planos, en orden: carpetas de fotogramas numerados o vídeos de proyectos/.", clips)
  const out: Placed[] = [], names: string[] = [], notes: string[] = []
  let end = 0
  for (const [k, raw] of (clips as unknown[]).entries()) {
    const path = `video.join[${k}]`, c = (typeof raw === "string" ? { file: raw } : raw) as Clip
    if (!c || typeof c !== "object" || typeof c.file !== "string") bad(path, `${path} es un archivo o { file, from?, to?, mix?, way?, speed? }.`, raw)
    const odd = Object.keys(c).find((x) => !CLIP.includes(x))
    if (odd) bad(`${path}.${odd}`, `Un plano no lleva \`${odd}\`: lleva ${CLIP.join(", ")}.`, (c as Record<string, unknown>)[odd])
    const reel = findReel(c.file, `${path}.file`), rate = reel.fps ?? fps, long = reel.count / rate, from = c.from ?? 0, to = c.to ?? long
    if (!num(from) || from < 0 || from >= long) bad(`${path}.from`, `\`from\` va de 0 a ${r3(long)}, lo que dura ese plano.`, c.from)
    if (!num(to) || to <= from || to > long + 0.5 / rate) bad(`${path}.to`, `\`to\` va después de \`from\` y hasta ${r3(long)}.`, c.to)
    if (c.fit !== undefined && !FITS.includes(c.fit)) bad(`${path}.fit`, "`fit` es cover (llena la película y corta lo que sobra), contain (cabe entero, con negro alrededor) o stretch (se estira).", c.fit)
    const way = c.way ?? "fade", toward = c.toward ?? "left"
    if (!(way in WAYS)) bad(`${path}.way`, `\`way\` es cómo se pasa: ${Object.entries(WAYS).map(([n, w]) => `${n} (${w})`).join("; ")}.`, c.way)
    if (!(toward in TOWARD)) bad(`${path}.toward`, `\`toward\` es hacia dónde: ${Object.keys(TOWARD).join(", ")}.`, c.toward)
    if (c.color !== undefined && !/^#[0-9a-f]{6}$/i.test(c.color)) bad(`${path}.color`, "`color` es un \"#rrggbb\".", c.color)
    if (c.way !== undefined && c.mix === undefined) bad(`${path}.way`, "Di cuánto dura el paso con `mix`, en segundos: sin él es un corte.", c.way)
    const clock = clockOf(c.speed, from, Math.min(to, long), fps, path), n = c.speed === undefined ? Math.max(1, Math.round((to - from) * fps)) : clock.length, times = c.speed === undefined ? Array.from({ length: n }, (_, i) => from + (i + 0.5) / fps) : clock
    let still: { first: number; warps: readonly Warp[] } | undefined
    if (c.steady) {
      if (c.steady !== true && !(num(c.steady) && c.steady > 0 && c.steady <= 1)) bad(`${path}.steady`, "`steady` es true, o cuánto se le quita de temblor, de 0 a 1 (0.5, lo corriente; 1, casi como con un trípode).", c.steady)
      const first = Math.max(0, Math.floor(Math.min(...times) * rate) - 1), last = Math.min(reel.count - 1, Math.floor(Math.max(...times) * rate) + 1), name = (k: number): string => frameFile({ ...reel, fps: rate }, first + k), file = (k: number): string => locate(name(k)) ?? name(k), size = readImage(readFileSync(file(0)), name(0))
      if (last - first < 7) bad(`${path}.steady`, "Con tan pocos fotogramas no hay temblor que quitar.", c.steady)
      const got = steadied(last - first + 1, (k) => grey({ file: file(k), name: name(k), path: `${path}.file` }, size.width, size.height), c.steady === true ? 0.5 : c.steady, rate)
      still = { first, warps: got.warps }
      notes.push(`"${c.file}" temblaba ${r3(got.shook)} milésimas del ancho por fotograma y ahora ${r3(got.shakes)}; para que no asomen los bordes se ha acercado un ${Math.round((got.zoom - 1) * 100)} %.`)
    }
    const shows = shown(reel, rate, times, fps, `${path}.file`, c.speed !== undefined, c.fit, still), most = out.length ? Math.min(n, out[out.length - 1].shows.length - out[out.length - 1].mix) : 0, mix = c.mix === undefined ? 0 : Math.round(secs(c.mix, `${path}.mix`, "mix") * fps)
    if (mix > most) bad(`${path}.mix`, k ? `No caben ${c.mix} s de paso: uno de los dos planos dura menos.` : "El primer plano no tiene con quién fundirse: para que aparezca, video { fade: { in: 0.5 } }.", c.mix)
    out.push({ shows, at: end - mix, mix, way: { way, toward: TOWARD[toward], color: c.color ?? "#000000" } })
    names.push(c.file)
    end = end - mix + n
  }
  return { clips: out, frames: end, names, notes }
}

const OVER = ["file", "start", "end", "from", "speed", "at", "width", "opacity", "round", "border", "borderColor", "shadow", "fade", "loop", "pin", "follow"]
/** Lo que va encima de la película: un logo, otra cámara en una esquina, un marco. */
function above(over: unknown, fps: number, frames: number, W: number, H: number, behind: (i: number) => Source, notes: string[]): Above[] {
  if (over === undefined) return []
  const list = Array.isArray(over) ? over : [over]
  return list.map((raw, k): Above => {
    const path = Array.isArray(over) ? `video.over[${k}]` : "video.over", o = (typeof raw === "string" ? { file: raw } : raw) as Record<string, any>
    if (!o || typeof o !== "object" || typeof o.file !== "string") bad(path, `${path} es { file, start?, end?, at?, width?, … }: una imagen o un vídeo que va encima.`, raw)
    const odd = Object.keys(o).find((x) => !OVER.includes(x))
    if (odd) bad(`${path}.${odd}`, `Lo que va encima no lleva \`${odd}\`: lleva ${OVER.join(", ")}.`, o[odd])
    const still = /\.(png|jpe?g|webp|bmp|tga|tiff?)$/i.test(o.file), start = secs(o.start ?? 0, `${path}.start`, "start"), end = o.end === undefined ? undefined : secs(o.end, `${path}.end`, "end")
    const between = (name: string, v: unknown, a: number, b: number, d: number): number => (v === undefined ? d : num(v) && v >= a && v <= b ? v : bad(`${path}.${name}`, `\`${name}\` va de ${a} a ${b}.`, v)), hex = (v: unknown): [number, number, number] => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number] : bad(`${path}.borderColor`, "Un color es \"#rrggbb\".", v))
    if (end !== undefined && end <= start) bad(`${path}.end`, "`end` va después de `start`.", end)
    const first = Math.round(start * fps), last = Math.min(frames, end === undefined ? frames : Math.round(end * fps)), n = last - first
    if (n < 1) bad(`${path}.start`, `La película dura ${r3(frames / fps)} s: eso empieza cuando ya ha acabado.`, o.start)
    let shows: Source[]
    if (still) { const file = locate(o.file); if (!file) return bad(`${path}.file`, `No existe la imagen "${o.file}".`, o.file); shows = [{ file, name: o.file, path: `${path}.file` }] } else {
      const reel = findReel(o.file, `${path}.file`), rate = reel.fps ?? fps, long = reel.count / rate, from = secs(o.from ?? 0, `${path}.from`, "from"), clock = clockOf(o.speed, Math.min(from, long - 0.5 / rate), long, fps, path)
      shows = shown(reel, rate, clock.slice(0, n), fps, `${path}.file`, o.speed !== undefined)
      if (o.loop && shows.length < n) shows = Array.from({ length: n }, (_, i) => shows[i % shows.length])
    }
    const size = readImage(readFileSync(shows[0].file), shows[0].name), width = between("width", o.width, 0.01, 4, still ? Math.min(1, size.width / W) : 0.3), w = Math.max(2, Math.round(width * W)), h = Math.max(2, Math.round((w * size.height) / size.width)), at = o.at ?? (still ? [0.5, 0.5] : [1 - width / 2 - 0.03, 1 - h / H / 2 - 0.03 * (W / H)])
    if (!(Array.isArray(at) && at.length === 2 && at.every(num))) bad(`${path}.at`, "`at` es dónde cae su centro: [x, y] de 0 a 1, desde la esquina de arriba a la izquierda.", o.at)
    let quads: readonly Quad[] | undefined
    if (o.pin !== undefined) {
      const q = o.pin
      if (!(Array.isArray(q) && q.length === 4 && q.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every(num)))) bad(`${path}.pin`, "`pin` son las cuatro esquinas de la pantalla o del cartel donde va, en el fotograma en que empieza: [[x, y], …] de 0 a 1, desde la de arriba a la izquierda y en el sentido del reloj.", q)
      if (o.at !== undefined || o.width !== undefined) bad(`${path}.${o.at !== undefined ? "at" : "width"}`, "Con `pin`, las esquinas ya dicen dónde va y cuánto mide.", o.at ?? o.width)
      if (o.follow === false) quads = [q as Quad]
      else { const got = pinned(n, (i) => grey(behind(first + i), W, H), q as Quad); quads = got.quads; if (got.sure < n - 1) notes.push(`${path}: he podido seguirlo hasta el segundo ${r3((first + got.sure) / fps)}; desde ahí se queda quieto. Di \`end\`, o pon otro que empiece ahí con sus esquinas.`) }
    }
    const fade = o.fade === undefined ? 0 : o.fade === true ? 0.4 : secs(o.fade, `${path}.fade`, "fade")
    return {
      shows, at: first, ...(quads ? { quads } : {}), box: [Math.round(at[0] * W - w / 2), Math.round(at[1] * H - h / 2), w, h], in: fade * fps, out: fade * fps,
      laid: { opacity: between("opacity", o.opacity, 0, 1, 1), round: between("round", o.round, 0, 0.5, 0) * Math.min(w, h), shade: between("shadow", o.shadow === true ? 0.5 : o.shadow === false ? 0 : o.shadow, 0, 1, 0), ...(o.border ? { edge: { width: between("border", o.border, 0, 0.1, 0) * W, color: hex(o.borderColor ?? "#ffffff") } } : {}) },
      until: last,
    }
  })
}

/** Unos segundos de vídeo hechos de planos sueltos. */
export async function montage(o: Cut): Promise<Montage> {
  if (o.fps !== undefined && !(num(o.fps) && o.fps >= 1 && o.fps <= 60)) bad("video.fps", "`fps` son los fotogramas por segundo, de 1 a 60.", o.fps)
  const fps = (o.fps as number | undefined) ?? 24, { clips, frames, names, notes } = placed(o.clips, fps), q = o.fade === true ? { in: 0.5, out: 0.5 } : ((o.fade ?? {}) as { in?: number; out?: number })
  for (const k of ["in", "out"] as const) if (q[k] !== undefined && !(num(q[k]) && q[k]! >= 0)) bad(`video.fade.${k}`, `\`fade.${k}\` son segundos.`, q[k])
  const start = readImage(readFileSync(clips[0].shows[0].file), clips[0].shows[0].name), aspect = o.aspect ?? start.width / start.height, width = Math.max(16, o.width ?? (o.aspect ? Math.round(Math.sqrt(start.width * start.height * aspect)) : start.width)) & ~1, height = Math.max(16, o.width || o.aspect ? Math.round(width / aspect) : start.height) & ~1
  const aboves = above(o.over, fps, frames, width, height, (i) => { const k = clips.findLastIndex((c) => c.at <= i); return clips[k].shows[i - clips[k].at] }, notes)
  const cuts = clips.slice(1).filter((c) => !c.mix).map((c) => c.at), meant = new Set(clips.flatMap((c) => Array.from({ length: c.mix }, (_, i) => c.at + i))), veil = (i: number): number => 1 - Math.max(0, Math.min(1, q.in ? i / (q.in * fps) : 1, q.out ? (frames - 1 - i) / (q.out * fps) : 1))
  for (let i = 0; i < frames; i++) if (veil(i) > 0) meant.add(i)
  const titles = titlesLater().titlesOf(o.state, width, height), watch = new Watch(width, height, frames, cuts, meant), tape = new Tape({ width, height, fps: rateOf(fps), qp: 18, gop: 24, cuts, outside: frames })
  // Mientras dura, más manos que de costumbre: son unos segundos, y van por detrás de los programas del usuario
  const team = crew() && new Crew(Math.max(2, Math.min(8, availableParallelism() >> 1)))
  const source = (k: number, i: number): Source => clips[k].shows[i - clips[k].at]
  /** Lo que va encima en ese fotograma. */
  const upon = (i: number): Over[] => aboves.flatMap((a): Over[] => {
    const n = a.shows.length === 1 ? Infinity : a.shows.length, x = i - a.at, last = Math.min(n, (a.until ?? frames) - a.at)
    if (x < 0 || x >= last) return []
    const k = Math.min(1, a.in ? (x + 1) / a.in : 1, a.out ? (last - x) / a.out : 1)
    const from = a.shows[a.shows.length === 1 ? 0 : x], opacity = a.laid.opacity * k * k * (3 - 2 * k)
    return [a.quads ? { from, quad: a.quads[Math.min(x, a.quads.length - 1)], opacity } : { from, laid: { box: a.box, ...a.laid, opacity } }]
  })
  const made = async (w: FrameWork): Promise<Shown> => (team ? team.do("frame", w, { weight: frames, transfer: w.from instanceof Uint8Array ? [w.from.buffer as ArrayBuffer] : [] }) : frameWork(w).out)
  /** Un fotograma acabado. Las letras se escriben aquí, entre que se lee y que se pasa a los colores del vídeo. */
  const piece = async (i: number): Promise<Shown> => {
    const k = clips.findLastIndex((c) => c.at <= i), c = clips[k], t = i / fps, u = (i - c.at + 0.5) / c.mix, as = tape.outside ? "nv12" as const : "rgb" as const, base = { width, height, thumb: [watch.tw, watch.th] as const, veil: veil(i) }
    const written = titles?.cards.some((x) => t >= x.from - 1e-6 && t < x.to) ?? false, one = await made({ ...base, from: source(k, i), ...(i < c.at + c.mix ? { mix: { from: source(k - 1, i), way: c.way, u: u * u * (3 - 2 * u) } } : {}), ...(aboves.length ? { over: upon(i) } : {}), as: written ? "draw" : as })
    if (!written) return one
    titles!.draw(one.px, 3, t)
    return { ...(await made({ ...base, from: one.px, as })), size: one.size }
  }
  const heard = o.mute ? null : voiced(o.state, { from: 0, to: frames / fps, eye: () => EAR }, q, team)
  // Si falla, ya se dirá al esperarla
  heard?.catch(() => {})
  try {
    // Unos cuantos por delante: los que caben en unos cientos de megas
    const ahead = Math.max(2, Math.min(team ? 3 * team.size : 1, Math.floor(200e6 / (width * height * 3)))), next: Promise<Shown>[] = []
    for (let i = 0; i < frames; i++) {
      while (next.length < ahead && i + next.length < frames) {
        const p = piece(i + next.length)
        p.catch(() => {})
        next.push(p)
      }
      const { px, seen } = await next.shift()!
      const { thumb, ...light } = seen!
      watch.push({ t: i / fps, ...light, cast: {} }, thumb)
      await (px.length === width * height * 3 ? tape.add(px, 3) : tape.addNV12(px))
      await new Promise<void>((r) => setImmediate(r))
    }
    const sound = await heard, pick = watch.chosen(12), sheet = watch.sheet(pick), cover = watch.sheet([pick[pick.length >> 1]]), mp4 = await tape.finish(encodePNG(cover.w, cover.h, cover.px, 3, "photo"), sound?.voice)
    mkdirSync(dirname(o.file), { recursive: true })
    writeFileSync(`${o.file}.tmp`, mp4)
    renameSync(`${o.file}.tmp`, o.file)
    return { png: encodePNG(sheet.w, sheet.h, sheet.px, 3, "photo"), frames, seconds: r3(frames / fps), bytes: mp4.length, width, height, track: sound?.track ?? null, report: { sheet: pick.map((i) => r3(i / fps)), ...(notes.length ? { notes } : {}) }, plan: clips.map((c, k) => ({ file: names[k], at: r3(c.at / fps), frames: c.shows.length })) }
  } finally {
    tape.close()
    team?.close()
  }
}
/** Quien oye está en el centro, mirando al fondo: lo que suena en un sitio de la escena se coloca desde ahí. */
const EAR: Eye = { eye: [0, -2, 1.2], right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0], tanX: 0.5, tanY: 0.3, ortho: false }
