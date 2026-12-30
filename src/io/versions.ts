// Las versiones anteriores de un proyecto: al guardar encima, el archivo que había no se pierde. Se queda en .kulture/versiones/, una carpeta por proyecto, sin
// copiar nada (el mismo archivo del disco con otro nombre) y sin pasar de cierto sitio.

import { createHash } from "node:crypto"
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { KultureError } from "../core/errors.ts"

export type Version = { version: number; time: number; bytes: number; path: string }
const EXT = ".kulture.json"
/** Las últimas, siempre; de las de antes, cada vez más espaciadas (hasta cuándo, y cuánto entre una y otra, en milisegundos). */
const LATEST = 5, SPACED = [[864e5, 6e5], [3 * 864e5, 36e5], [90 * 864e5, 864e5]] as const
/** Lo que pueden ocupar las de un proyecto, además de las dos últimas. */
const ROOM = 600e6

const folderOf = (root: string, file: string): string => {
  const rel = relative(join(root, "proyectos"), file).replace(/\\/g, "/").toLowerCase()
  return join(root, ".kulture", "versiones", `${basename(file).replace(/(\.kulture)?\.json$/i, "").replace(/[^\w.-]+/g, "_").slice(0, 40)}-${createHash("sha1").update(rel).digest("hex").slice(0, 8)}`)
}
/** Las que hay de un proyecto, de la más nueva a la más vieja. La 1 es la de antes de la última vez que se guardó. */
export function versionsOf(root: string, file: string): Version[] {
  const dir = folderOf(root, file)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith(EXT)).sort().reverse().map((f, i) => { const path = join(dir, f), s = statSync(path); return { version: i + 1, time: s.mtimeMs, bytes: s.size, path } })
}
/** Va a cambiar el archivo de un proyecto: el de ahora pasa a ser una versión. */
export function keepVersion(root: string, file: string): void {
  const was = statSync(file, { throwIfNoEntry: false })
  if (!was) return
  const dir = folderOf(root, file), to = join(dir, `${new Date(was.mtimeMs).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 19).replace(".", "-")}${EXT}`)
  try {
    try {
      linkSync(file, to)
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException
      // Guardado dos veces en la misma milésima
      if (code === "EEXIST") return
      if (!existsSync(dir)) (mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, "de.txt"), `${file}\n`))
      try {
        linkSync(file, to)
      } catch {
        // Un disco que no sabe poner dos nombres a un archivo
        copyFileSync(file, to)
      }
    }
    // Quitar las que sobran puede esperar a que se haya guardado
    setImmediate(() => { try { thin(versionsOf(root, file)) } catch { /* otra vez será */ } })
  } catch {
    // Sin sitio o sin permiso: guardar es más importante que tener la de antes
  }
}
/** Quita las que sobran. */
function thin(all: Version[]): void {
  const now = Date.now()
  let last = Infinity, sum = 0
  for (const [i, v] of all.entries()) {
    const age = now - v.time, gap = SPACED.find(([until]) => age < until)?.[1], keep = i < LATEST || (gap !== undefined && last - v.time >= gap)
    if (keep && (i < 2 || (sum += v.bytes) <= ROOM)) last = v.time
    else rmSync(v.path, { force: true })
  }
}
/** Una de ellas: por su número, o la última de antes de una fecha. */
export function versionAt(root: string, file: string, which: unknown): Version {
  const all = versionsOf(root, file), when = typeof which === "string" && !/^\d+$/.test(which) ? Date.parse(which) : NaN, n = Number(which)
  const found = Number.isFinite(when) ? all.find((v) => v.time <= when) : all.find((v) => v.version === n)
  if (!found) throw new KultureError("not_found", all.length ? `No hay ninguna versión "${which}" de "${basename(file)}".` : `De "${basename(file)}" no hay versiones anteriores.`, { path: "version", ...(all.length ? { hint: `Hay ${all.length}: ${all.slice(0, 8).map((v) => `${v.version} (${new Date(v.time).toLocaleString("es-ES")})`).join(", ")}. La 1 es la de antes de la última vez que se guardó. También vale una fecha: la última de antes de ella.`, example: { action: "open", file: basename(file), version: 1 } } : { hint: "Se guarda una cada vez que se guarda encima." }) })
  return found
}
