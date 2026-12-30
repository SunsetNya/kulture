// Los vídeos de proyectos/ que se ponen en una pantalla. Lo que se usa son siempre fotogramas sueltos, uno por archivo, y así solo se lee
// el que se ve: una carpeta de imágenes numeradas vale tal cual, y un MP4 se reparte una vez, con ffmpeg si está instalado, en una carpeta
// de proyectos/importados/. Desde entonces ya no hace falta ni ffmpeg ni el vídeo.

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { frameFile } from "./footage.ts"
import type { PhotoData } from "./photo.ts"
import { loadPhoto, locate, placeFor, short } from "./photos.ts"
import type { Footage, Photo } from "./types.ts"

const VIDEO = /\.(mp4|m4v|mov|webm|mkv|avi|gif)$/i, NUMBERED = /^(.*?)(\d+)(\.(?:png|jpe?g|webp|tiff?|exr|bmp|tga))$/i
/** Ritmo de una carpeta de fotogramas de la que no se dice otra cosa. */
export const REEL_FPS = 24
/** Lo más que se reparte de un vídeo, en fotogramas: cinco minutos a 30 por segundo. */
const MOST = 9000
const CARD = "video.json"
export const isVideo = (ref: string): boolean => VIDEO.test(ref)

export type Reel = Pick<Footage, "frames" | "first" | "count"> & { fps?: number; file?: string; name: string }

/** Los fotogramas de una carpeta: la serie de imágenes numeradas más larga. */
function seriesIn(folder: string, ref: string, path: string): Pick<Footage, "frames" | "first" | "count"> {
  const sets = new Map<string, { head: string; tail: string; at: string[] }>()
  for (const f of readdirSync(folder)) {
    const m = NUMBERED.exec(f)
    if (!m) continue
    const key = `${m[1]}|${m[3]}`, s = sets.get(key) ?? { head: m[1], tail: m[3], at: [] }
    s.at.push(m[2])
    sets.set(key, s)
  }
  const [best, next] = [...sets.values()].sort((a, b) => b.at.length - a.at.length), example = { video: ref, fps: 24, glow: 3 }
  if (!best || best.at.length < 2) throw new KultureError("not_found", `En la carpeta "${ref}" no hay fotogramas numerados.`, { path, hint: "Se esperan imágenes (PNG, JPEG, EXR, TIFF, WebP…) con el mismo nombre y un número: 0001.png, 0002.png… Para una imagen quieta, `photo` a secas.", example })
  if (next && next.at.length === best.at.length) throw new KultureError("bad_params", `En la carpeta "${ref}" hay más de una serie de fotogramas ("${best.head}…${best.tail}" y "${next.head}…${next.tail}").`, { path, hint: "Deja cada una en su carpeta." })
  const digits = Math.min(...best.at.map((n) => n.length)), have = new Set(best.at), first = Math.min(...best.at.map(Number)), count = best.at.length
  for (let k = first; k < first + count; k++) {
    const n = String(k).padStart(digits, "0")
    if (!have.has(n)) throw new KultureError("bad_params", `A los fotogramas de "${ref}" les falta el ${best.head}${n}${best.tail}.`, { path, hint: "Tienen que ir seguidos, sin saltarse ningún número y con las mismas cifras." })
  }
  return { frames: [`${short(folder)}/${best.head}`, digits, best.tail], first, count }
}

/** Dónde van los fotogramas de un vídeo: el nombre cambia si cambia el archivo. Con el principio, el final y lo que ocupa basta. */
function folderFor(full: string): string {
  const file = openSync(full, "r"), { size } = fstatSync(file), some = Buffer.alloc(Math.min(size, 1 << 20)), hash = createHash("sha256").update(String(size))
  try {
    for (const at of [0, size - some.length]) hash.update(some.subarray(0, readSync(file, some, 0, some.length, at)))
  } finally {
    closeSync(file)
  }
  return `importados/${basename(full, extname(full)).replace(/[^\p{L}\d_-]+/gu, "-")}-${hash.digest("hex").slice(0, 12)}`
}

/** Reparte un vídeo en fotogramas dentro de `folder` (de proyectos/). La carpeta aparece entera o no aparece. */
function unroll(full: string, ref: string, folder: string, path: string): void {
  const run = (...args: string[]) => spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-i", full, ...args], { maxBuffer: 1 << 26, timeout: 600_000, windowsHide: true, encoding: "utf8" })
  const seen = run()
  if ((seen.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
    throw new KultureError("bad_params", "Para sacar los fotogramas de un vídeo hace falta ffmpeg, y no está instalado.", { path, hint: "Dame una carpeta de proyectos/ con los fotogramas numerados: vale siempre.", example: { video: "tele/fotogramas", fps: 24 } })
  const text = String(seen.stderr), line = /Stream #\S+.*Video:.*/.exec(text)?.[0] ?? "", rate = Number(/([\d.]+) fps/.exec(line)?.[1] ?? /([\d.]+) tbr/.exec(line)?.[1])
  if (!(rate > 0)) throw new KultureError("bad_params", `"${ref}" no es un vídeo que se pueda abrir.`, { path, hint: text.trim().split("\n").at(-1)?.slice(0, 200) })
  const [h, m, s] = (/Duration: (\d+):(\d+):([\d.]+)/.exec(text)?.slice(1) ?? []).map(Number), fps = Math.min(60, rate), long = h * 3600 + m * 60 + s
  if (long * fps > MOST) throw new KultureError("bad_params", `"${ref}" dura ${Math.round(long)} s: es demasiado para una pantalla (como mucho, ${Math.floor(MOST / fps)} s).`, { path, hint: "Recórtalo antes, o dame una carpeta con los fotogramas que hagan falta." })
  const to = placeFor(folder), made = `${to}.${Math.random().toString(36).slice(2, 8)}`
  mkdirSync(made, { recursive: true })
  try {
    // En un JPEG los colores se cuentan de otra manera que en un vídeo (BT.601 y no BT.709): sin decirlo, los rojos salen oscuros
    const r = run("-map", "0:v:0", "-vf", "scale=w='min(1920,iw)':h=-2:out_color_matrix=bt601:out_range=full:flags=bicubic+accurate_rnd+full_chroma_int,format=yuvj444p", "-r", String(fps), "-frames:v", String(MOST), "-q:v", "2", "-start_number", "0", join(made, "%05d.jpg"))
    if (r.status !== 0) throw new KultureError("bad_params", `No se han podido sacar los fotogramas de "${ref}".`, { path, hint: String(r.stderr ?? r.error?.message ?? "").trim().split("\n").at(-1)?.slice(0, 200) })
    writeFileSync(join(made, CARD), JSON.stringify({ file: short(full), fps }))
    if (!existsSync(to)) renameSync(made, to)
  } finally {
    rmSync(made, { recursive: true, force: true })
  }
}

/** Busca un vídeo de proyectos/: un archivo o una carpeta de fotogramas. */
export function findReel(ref: string, path: string): Reel {
  outside()
  const full = locate(ref), example = { video: "tele/programa.mp4", glow: 3 }
  if (!full) throw new KultureError("not_found", `No existe el vídeo "${ref}".`, { path, hint: "Va dentro de proyectos/, con su ruta desde ahí: un MP4 o una carpeta con los fotogramas numerados (0001.png, 0002.png…).", example })
  if (statSync(full).isDirectory()) return { ...seriesIn(full, ref, path), name: basename(full) }
  if (!isVideo(full)) throw new KultureError("bad_params", `"${ref}" no es un vídeo ni una carpeta de fotogramas.`, { path, hint: NUMBERED.test(basename(full)) ? `Para ver toda la serie, di su carpeta: "${short(dirname(full))}".` : "Vale MP4, MOV, WebM, MKV, AVI o GIF, o una carpeta con imágenes numeradas.", example })
  const folder = folderFor(full)
  if (!locate(folder)) unroll(full, ref, folder, path)
  const at = locate(folder)!, { fps } = JSON.parse(readFileSync(join(at, CARD), "utf8")) as { fps: number }
  return { ...seriesIn(at, ref, path), fps, file: short(full), name: basename(full, extname(full)) }
}

/** La imagen de una foto. De un vídeo solo se recuerdan los últimos fotogramas; si los suyos se han borrado y sigue el vídeo, se sacan otra vez. */
export function loadShown(p: Photo): PhotoData {
  const { video: v, maps } = p
  if (v) outside()
  if (v?.file && maps.color && !locate(maps.color)) {
    const full = locate(v.file)
    if (full) unroll(full, v.file, dirname(maps.color), "video")
  }
  return loadPhoto(maps, v?.frames[0])
}

/** Fecha y tamaño de los fotogramas de un vídeo: cambia si alguien cambia uno. */
export const reelStamp = (v: Footage): string => Array.from({ length: v.count }, (_, k) => {
  const full = locate(frameFile(v, k)), st = full && statSync(full)
  return st ? `${Math.round(st.mtimeMs)}.${st.size}` : "?"
}).join()
