// En qué idioma está el ordenador, para lo que lee la persona (el visor). Español o inglés; quien tenga otro lee inglés.

import { execFileSync } from "node:child_process"
import { join } from "node:path"

export type Tongue = "es" | "en"
/** De una etiqueta de idioma ("es-MX", "pt_BR.UTF-8") a uno de los que hay. */
export const tongueOf = (tag: string | undefined): Tongue => (/^es\b|^es[-_]/i.test((tag ?? "").trim()) ? "es" : "en")

/** El idioma en que Windows enseña sus menús. No es el de las fechas y los números, que mucha gente tiene en otro. */
function windowsTongue(): string | undefined {
  const reg = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe")
  // El que eligió la persona y, si nunca tocó nada, el que trajo el equipo
  for (const [key, value] of [["HKCU\\Control Panel\\Desktop", "PreferredUILanguages"], ["HKCU\\Control Panel\\Desktop\\MuiCached", "MachinePreferredUILanguages"]]) try {
    const said = execFileSync(reg, ["query", key, "/v", value], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 3000 })
    const tag = /REG_\w+\s+([A-Za-z]{2,3}(?:-[\w-]+)?)/.exec(said)?.[1]
    if (tag) return tag
  } catch {
    // Esa clave no está: se mira la siguiente
  }
  return undefined
}

let known: Tongue | undefined
export function computerTongue(): Tongue {
  return (known ??= tongueOf((process.platform === "win32" ? windowsTongue() : process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG) || Intl.DateTimeFormat().resolvedOptions().locale))
}
