// La foto de un entorno, ya preparada: se guarda la última mientras el archivo no cambie. Quien la pone (scene.environment) la lee ya, y así dice en el momento si
// no vale; el render que venga después la encuentra hecha.

import { existsSync, readFileSync, statSync } from "node:fs"
import { imageEnv, readHDR } from "../render/hdr.ts"
import type { EnvMap } from "../render/types.ts"
import { LIBRARY, locate, readFicha } from "../tex/photos.ts"
import { readLight } from "./light.ts"

let last: { key: string; map: EnvMap } | null = null
/** `full`: la ruta entera. `name`: cómo la llama quien la pide, para los errores. */
export function skyPhoto(full: string, name: string): EnvMap {
  const st = statSync(full), key = `${full}|${st.mtimeMs}|${st.size}`
  if (last?.key !== key) last = { key, map: imageEnv(/\.hdr$/i.test(full) ? readHDR(readFileSync(full), name) : readLight(readFileSync(full), name)) }
  return last.map
}
/** Dónde está la foto que se nombra: un archivo de proyectos/ o un cielo de la biblioteca. null: no está. */
export function skyFile(ref: string): string | null {
  const full = locate(ref)
  if (full && statSync(full).isFile()) return full
  const folder = locate(`${LIBRARY}/${ref}`), card = folder && existsSync(folder) ? readFicha(folder) : null
  return card?.kind === "hdri" && card.file ? locate(card.file) : null
}
