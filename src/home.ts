// Las carpetas de Kulture: la del programa y la de los trabajos. En una copia que se maneja a mano son la misma. Con el instalador van aparte, para que una
// versión nueva sustituya el programa entero sin acercarse a lo que ha hecho nadie.

import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** Esta versión del programa: src/, viewer/ y lo demás. */
export const APP = join(dirname(fileURLToPath(import.meta.url)), "..")
/** Donde lo dejó el instalador; lo dice kulture.mjs, su lanzador. Sin ella, esta copia no se actualiza sola. */
export const INSTALL: string | null = process.env.KULTURE_INSTALL || null
/** Donde van proyectos/ y .kulture/. */
export const ROOT = process.env.KULTURE_HOME || (INSTALL ? join(homedir(), "Kulture") : APP)
mkdirSync(ROOT, { recursive: true })

/** Lo que hay que ejecutar con Node para poner en marcha Kulture. Instalado, siempre por el lanzador: él sabe cuál es la versión de ahora. */
export const ENTRY = INSTALL ? join(INSTALL, "kulture.mjs") : join(APP, "src", "cli.ts")
/** Cómo se escribe una orden en la consola, para decírselo a quien la necesite. */
export const COMMAND = INSTALL ? "kulture" : "node src/cli.ts"
