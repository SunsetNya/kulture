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
import { findReel } from "../tex/reel.ts"
import { locate } from "../tex/photos.ts"
import { type FrameWork, type Shown, type Source, frameWork } from "./frame.ts"
import { rateOf } from "./shot.ts"
import { Tape } from "./tape.ts"
import { Watch } from "./watch.ts"
import { lazily } from "../core/lazy.ts"

const titlesLater = lazily(import.meta.url)<typeof import("./titles.ts")>("./titles.ts")

type Clip = { file: string; from?: number; to?: number; mix?: number }
type Placed = { /** El archivo de cada fotograma suyo que se usa. */ files: string[]; /** En qué fotograma de la película empieza y cuántos dura el fundido con el anterior. */ at: number; mix: number }
export type Cut = { state: State; clips: unknown; fps?: unknown; fade?: unknown; file: string; mute?: boolean }
export type Montage = { png: Buffer; frames: number; seconds: number; bytes: number; width: number; height: number; track: Soundtrack | null; report: object; plan: { file: string; at: number; frames: number }[] }

const EXAMPLE = { video: { join: [{ file: "planos/01" }, { file: "planos/02", mix: 0.5 }, { file: "renders/final.mp4", from: 1, to: 4 }] } }
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const bad = (path: string, why: string, received: unknown): never => { throw new KultureError("bad_params", why, { path, received, example: EXAMPLE }) }

/** Dónde cae cada plano. */
function placed(clips: unknown, fps: number): { clips: Placed[]; frames: number; names: string[] } {
  if (!Array.isArray(clips) || !clips.length || clips.length > 500) bad("video.join", "`join` es la lista de planos, en orden: carpetas de fotogramas numerados o vídeos de proyectos/.", clips)
  const out: Placed[] = [], names: string[] = []
  let end = 0
  for (const [k, raw] of (clips as unknown[]).entries()) {
    const path = `video.join[${k}]`, c = (typeof raw === "string" ? { file: raw } : raw) as Clip
    if (!c || typeof c !== "object" || typeof c.file !== "string") bad(path, `${path} es un archivo o { file, from?, to?, mix? }.`, raw)
    const odd = Object.keys(c).find((x) => !["file", "from", "to", "mix"].includes(x))
    if (odd) bad(`${path}.${odd}`, `Un plano no lleva \`${odd}\`: lleva file, from, to y mix (segundos que se funde con el anterior).`, (c as Record<string, unknown>)[odd])
    const reel = findReel(c.file, `${path}.file`), rate = reel.fps ?? fps, long = reel.count / rate, from = c.from ?? 0, to = c.to ?? long
    if (!num(from) || from < 0 || from >= long) bad(`${path}.from`, `\`from\` va de 0 a ${r3(long)}, lo que dura ese plano.`, c.from)
    if (!num(to) || to <= from || to > long + 0.5 / rate) bad(`${path}.to`, `\`to\` va después de \`from\` y hasta ${r3(long)}.`, c.to)
    const n = Math.max(1, Math.round((to - from) * fps)), files = Array.from({ length: n }, (_, i) => frameFile({ ...reel, fps: rate }, Math.min(reel.count - 1, Math.floor((from + (i + 0.5) / fps) * rate)))), most = out.length ? Math.min(n, out[out.length - 1].files.length) : 0, mix = c.mix === undefined ? 0 : num(c.mix) && c.mix >= 0 ? Math.round(c.mix * fps) : bad(`${path}.mix`, "`mix` son los segundos que se funde con el anterior.", c.mix)
    if (mix > most) bad(`${path}.mix`, k ? `No caben ${c.mix} s de fundido: uno de los dos planos dura menos.` : "El primer plano no tiene con quién fundirse: para que aparezca, video { fade: { in: 0.5 } }.", c.mix)
    out.push({ files, at: end - mix, mix })
    names.push(c.file)
    end = end - mix + n
  }
  return { clips: out, frames: end, names }
}

/** Unos segundos de vídeo hechos de planos sueltos. */
export async function montage(o: Cut): Promise<Montage> {
  if (o.fps !== undefined && !(num(o.fps) && o.fps >= 1 && o.fps <= 60)) bad("video.fps", "`fps` son los fotogramas por segundo, de 1 a 60.", o.fps)
  const fps = (o.fps as number | undefined) ?? 24, { clips, frames, names } = placed(o.clips, fps), q = o.fade === true ? { in: 0.5, out: 0.5 } : ((o.fade ?? {}) as { in?: number; out?: number })
  for (const k of ["in", "out"] as const) if (q[k] !== undefined && !(num(q[k]) && q[k]! >= 0)) bad(`video.fade.${k}`, `\`fade.${k}\` son segundos.`, q[k])
  const start = readImage(readFileSync(locate(clips[0].files[0]) ?? clips[0].files[0]), clips[0].files[0]), width = start.width & ~1, height = start.height & ~1
  const cuts = clips.slice(1).filter((c) => !c.mix).map((c) => c.at), meant = new Set(clips.flatMap((c) => Array.from({ length: c.mix }, (_, i) => c.at + i))), veil = (i: number): number => 1 - Math.max(0, Math.min(1, q.in ? i / (q.in * fps) : 1, q.out ? (frames - 1 - i) / (q.out * fps) : 1))
  for (let i = 0; i < frames; i++) if (veil(i) > 0) meant.add(i)
  const titles = titlesLater().titlesOf(o.state, width, height), watch = new Watch(width, height, frames, cuts, meant), tape = new Tape({ width, height, fps: rateOf(fps), qp: 18, gop: 24, cuts, outside: frames })
  // Mientras dura, más manos que de costumbre: son unos segundos, y van por detrás de los programas del usuario
  const team = crew() && new Crew(Math.max(2, Math.min(8, availableParallelism() >> 1)))
  const source = (k: number, i: number): Source => { const name = clips[k].files[i - clips[k].at]; return { file: locate(name) ?? name, name, path: `video.join[${k}].file` } }
  const made = async (w: FrameWork): Promise<Shown> => (team ? team.do("frame", w, { weight: frames, transfer: w.from instanceof Uint8Array ? [w.from.buffer as ArrayBuffer] : [] }) : frameWork(w).out)
  /** Un fotograma acabado. Las letras se escriben aquí, entre que se lee y que se pasa a los colores del vídeo. */
  const piece = async (i: number): Promise<Shown> => {
    const k = clips.findLastIndex((c) => c.at <= i), c = clips[k], t = i / fps, u = (i - c.at + 0.5) / c.mix, as = tape.outside ? "nv12" as const : "rgb" as const, base = { width, height, thumb: [watch.tw, watch.th] as const, veil: veil(i) }
    const written = titles?.cards.some((x) => t >= x.from - 1e-6 && t < x.to) ?? false, one = await made({ ...base, from: source(k, i), ...(i < c.at + c.mix ? { mix: { from: source(k - 1, i), k: 1 - u * u * (3 - 2 * u) } } : {}), as: written ? "draw" : as })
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
    return { png: encodePNG(sheet.w, sheet.h, sheet.px, 3, "photo"), frames, seconds: r3(frames / fps), bytes: mp4.length, width, height, track: sound?.track ?? null, report: { sheet: pick.map((i) => r3(i / fps)) }, plan: clips.map((c, k) => ({ file: names[k], at: r3(c.at / fps), frames: c.files.length })) }
  } finally {
    tape.close()
    team?.close()
  }
}
/** Quien oye está en el centro, mirando al fondo: lo que suena en un sitio de la escena se coloca desde ahí. */
const EAR: Eye = { eye: [0, -2, 1.2], right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0], tanX: 0.5, tanY: 0.3, ortho: false }
