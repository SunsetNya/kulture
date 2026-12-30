// Los archivos de sonido de proyectos/: se leen, se pasan al ritmo de la mezcla y se recuerdan mientras no cambien. Un WAV se lee aquí;
// lo demás (mp3, ogg, m4a) lo abre ffmpeg, si está instalado.

import { spawnSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { extname } from "node:path"
import { KultureError } from "../core/errors.ts"
import { locate, short } from "../tex/photos.ts"
import { RATE } from "./aac.ts"
import { type Audio, readWAV, resampled } from "./wav.ts"

export type Loaded = { readonly path: string; readonly seconds: number; readonly channels: readonly Float32Array[] }
const kept = new Map<string, Loaded>()

/** Lo que hay en ese archivo, a 48 kHz y con dos canales como mucho. `path`: en qué parámetro se pidió. */
export function loadSound(ref: string, path = "file"): Loaded {
  const full = locate(ref)
  if (!full || !statSync(full).isFile()) throw new KultureError("not_found", `No existe el sonido "${ref}".`, { path, hint: "Los sonidos van dentro de proyectos/ (por ejemplo proyectos/sonidos/voz.wav) y se nombran desde ahí: \"sonidos/voz.wav\". Para un ruido corriente no hace falta archivo: sound.add { make: \"hit\" }." })
  const st = statSync(full), key = `${full}|${st.mtimeMs}|${st.size}`, hit = kept.get(key)
  if (hit) return hit
  const audio = readWAV(readFileSync(full)) ?? opened(full, ref, path), channels = audio.channels.slice(0, 2).map((c) => resampled(c, audio.rate / RATE)), out: Loaded = { path: short(full), seconds: channels[0].length / RATE, channels }
  if (!channels[0].length) throw new KultureError("bad_params", `"${ref}" está vacío.`, { path })
  if (kept.size > 24) kept.delete(kept.keys().next().value!)
  kept.set(key, out)
  return out
}
/** Lo que no es un WAV corriente, con ffmpeg. */
function opened(full: string, ref: string, path: string): Audio {
  const r = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-i", full, "-vn", "-f", "wav", "-c:a", "pcm_f32le", "-ar", String(RATE), "pipe:1"], { maxBuffer: 2 ** 30, timeout: 60_000, windowsHide: true })
  const audio = r.status === 0 && r.stdout ? readWAV(r.stdout) : null
  if (audio) return audio
  const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
  throw new KultureError("bad_params", missing ? `Para abrir un ${extname(ref) || "archivo así"} hace falta ffmpeg, y no está instalado.` : `"${ref}" no es un sonido que se pueda abrir.`, { path, hint: missing ? "Pásalo a WAV, que se abre siempre." : String(r.stderr ?? "").trim().split("\n")[0]?.slice(0, 160) || undefined })
}
