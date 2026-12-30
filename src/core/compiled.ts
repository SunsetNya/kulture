// Los módulos ya traducidos y compilados, guardados en disco: Kulture son casi seiscientos archivos de TypeScript, y cada hilo los traduce por su cuenta.
// Lo hace Node; aquí solo se le dice dónde, y cuándo guardar: por su cuenta lo haría al terminar el programa, y un servidor no termina casi nunca.

import { readdirSync, rmSync, statSync } from "node:fs"
import { constants, enableCompileCache, flushCompileCache, getCompileCacheDir } from "node:module"
import { join } from "node:path"

/** Lo que puede ocupar. Cada versión de cada archivo deja lo suyo: al pasarse se tira todo y se vuelve a llenar. */
const ROOM = 80e6

/** Desde ahora se usa esa carpeta, también en los hilos que se creen. Hay que llamarla antes de cargar lo que se quiera guardar. */
export function keepCompiled(dir: string): void {
  if (process.env.NODE_COMPILE_CACHE || process.env.NODE_DISABLE_COMPILE_CACHE) return
  try {
    let size = 0
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) size += statSync(join(f.parentPath, f.name)).size
    if (size > ROOM) rmSync(dir, { recursive: true, force: true })
  } catch {
    // Aún no existe
  }
  if (enableCompileCache(dir).status === constants.compileCacheStatus.ENABLED) process.env.NODE_COMPILE_CACHE = dir
}

let due: ReturnType<typeof setTimeout> | undefined, saved = false
/** Guarda lo compilado en este hilo dentro de un momento, una sola vez: cuanto más haya trabajado ya, más funciones se lleva hechas. */
export function saveCompiled(after = 4000): void {
  if (saved || due || !getCompileCacheDir()) return
  due = setTimeout(() => {
    saved = true
    flushCompileCache()
  }, after).unref()
}
