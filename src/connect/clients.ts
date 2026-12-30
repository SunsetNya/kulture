// Presentar Kulture a las IAs que haya en este equipo. Cada programa apunta en un archivo suyo qué herramientas conoce (MCP); aquí se busca cada uno y se añade
// «kulture» sin tocar nada más. Desde entonces basta con decirle «hazlo en Kulture»: la IA ve las herramientas por su nombre, y el puente arranca Kulture si está
// cerrado. Ni direcciones ni puertos.
//
// Son archivos de otros: antes del primer cambio se guarda una copia al lado, lo que no se entiende no se toca, y se escribe de una vez.

import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { APP, ENTRY, INSTALL } from "../home.ts"

export type Client = {
  readonly id: string
  readonly name: string
  /** connected: lista; old: apunta a otro Kulture; off: está el programa, pero no conoce Kulture. */
  state: "connected" | "old" | "off"
  /** Qué tiene que hacer la persona para que lo note. */
  readonly reload: string
  trouble?: string
}
type Kind = {
  readonly id: string
  readonly name: string
  readonly reload: string
  /** ¿Está ese programa en este equipo? */
  readonly here: () => boolean
  /** Con qué arranca Kulture según su archivo, si lo tiene apuntado. */
  readonly read: () => string[] | null
  readonly add: () => void
  readonly remove: () => void
}

/** Lo que tienen que ejecutar: el puente, con el Node del instalador si lo hay. */
export const LINE: readonly string[] = INSTALL ? [process.execPath, ENTRY, "mcp"] : [process.execPath, join(APP, "src", "mcp", "server.ts")]
const [command, ...args] = LINE

const env = (name: string, ...or: string[]): string => process.env[name] || join(homedir(), ...or)
const roaming = (): string => env("APPDATA", "AppData", "Roaming"), local = (): string => env("LOCALAPPDATA", "AppData", "Local")

/** Escribe un archivo ajeno: copia de lo que había la primera vez, y el nuevo entra entero o no entra. */
function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && !existsSync(`${file}.antes-de-kulture`)) copyFileSync(file, `${file}.antes-de-kulture`)
  writeFileSync(`${file}.kulture-nuevo`, text)
  renameSync(`${file}.kulture-nuevo`, file)
}
const text = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "") : "")

type Json = Record<string, any>
function parsed(file: string): Json {
  const t = text(file)
  if (!t.trim()) return {}
  let v: unknown
  try {
    v = JSON.parse(t)
  } catch {
    throw new Error(`Su archivo de configuración tiene algo que no es JSON corriente (comentarios, quizá) y no se ha tocado: ${file}`)
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`No se entiende su archivo de configuración y no se ha tocado: ${file}`)
  return v as Json
}
/** Un programa que lo apunta en un JSON, dentro de `key`. */
function json(id: string, name: string, reload: string, home: () => string | null, path: string[], key: string, entry: () => Json, line: (e: Json) => string[]): Kind {
  const file = (): string => join(home() ?? "", ...path)
  const change = (fn: (list: Json) => void): void => {
    const all = parsed(file()), indent = /^\{\r?\n([ \t]+)/.exec(text(file()))?.[1] ?? "  "
    if (all[key] !== undefined && (typeof all[key] !== "object" || Array.isArray(all[key]))) throw new Error(`No se entiende «${key}» en su archivo de configuración y no se ha tocado: ${file()}`)
    fn((all[key] ??= {}))
    put(file(), `${JSON.stringify(all, null, indent)}\n`)
  }
  return {
    id, name, reload, here: () => home() !== null,
    read: () => { const e = parsed(file())[key]?.kulture; return e ? line(e) : null },
    add: () => change((l) => (l.kulture = entry())), remove: () => change((l) => delete l.kulture),
  }
}
const folder = (...tries: (() => string)[]) => (): string | null => tries.map((t) => t()).find((d) => existsSync(d)) ?? null
const plain = (): Json => ({ command, args }), typed = (): Json => ({ type: "stdio", command, args }), both = (e: Json): string[] => [e.command, ...(e.args ?? [])].map(String)

/** Un programa de la consola, por su nombre: dónde está. */
function program(name: string): string | null {
  const dirs = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), join(roaming(), "npm")]
  for (const d of dirs) for (const ext of process.platform === "win32" ? [".exe", ".cmd"] : [""]) if (d && existsSync(join(d, name + ext))) return join(d, name + ext)
  return null
}
/** Claude Code escribe su archivo a cada momento: se le pide a él, y solo si no está en la consola se edita. */
const claudeFile = (): string => (process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(homedir(), ".claude.json"))
const claudeJson = json("claude-code", "Claude Code", "Abre una conversación nueva.", () => dirname(claudeFile()), [".claude.json"], "mcpServers", typed, both)
function claude(...list: string[]): void {
  const exe = program("claude")!
  // Un .cmd solo lo abre la consola, y ella parte por los espacios
  if (exe.endsWith(".cmd")) execFileSync(`"${exe}"`, list.map((a) => `"${a}"`), { shell: true, stdio: "pipe", timeout: 60_000, windowsHide: true })
  else execFileSync(exe, list, { stdio: "pipe", timeout: 60_000, windowsHide: true })
}
const forget = (): void => { try { claude("mcp", "remove", "kulture", "-s", "user") } catch {} }

/** Codex lo apunta en TOML: se cambia solo su trozo, línea a línea, y lo demás queda letra por letra. */
const codexHome = (): string => env("CODEX_HOME", ".codex"), codexFile = (): string => join(codexHome(), "config.toml")
function withoutCodex(t: string): string {
  let ours = false
  return t.split("\n").filter((l) => {
    const head = /^\s*\[+\s*([^\]]+?)\s*\]/.exec(l)?.[1]
    if (head) ours = /^mcp_servers\s*\.\s*"?kulture"?(\s*\.|$)/.test(head)
    return !ours
  }).join("\n")
}

const KINDS: readonly Kind[] = [
  {
    ...claudeJson, here: () => !!program("claude") || existsSync(claudeFile()),
    add: () => { if (!program("claude")) return claudeJson.add(); forget(); claude("mcp", "add", "kulture", "-s", "user", "--", ...LINE) },
    remove: () => (program("claude") ? forget() : claudeJson.remove()),
  },
  json("claude-desktop", "Claude (escritorio)", "Ciérralo del todo, también junto al reloj, y vuelve a abrirlo.",
    claudeHome, ["claude_desktop_config.json"], "mcpServers", plain, both),
  {
    id: "codex", name: "Codex", reload: "Abre una conversación nueva.", here: () => existsSync(codexHome()),
    read: () => {
      const all = text(codexFile()), rest = withoutCodex(all)
      if (rest === all) return null
      const own = all.split("\n").filter((l) => /^\s*(command|args)\s*=/.test(l) && !rest.includes(l))
      return [...own.join("\n").matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => (m[2] !== undefined ? m[2] : (JSON.parse(`"${m[1]}"`) as string)))
    },
    // El texto de JSON entre comillas vale tal cual en TOML
    add: () => put(codexFile(), `${withoutCodex(text(codexFile())).trimEnd()}\n\n[mcp_servers.kulture]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 60\ntool_timeout_sec = 600\n`.trimStart()),
    remove: () => put(codexFile(), `${withoutCodex(text(codexFile())).trimEnd()}\n`),
  },
  json("cursor", "Cursor", "Reinícialo.", folder(() => join(homedir(), ".cursor")), ["mcp.json"], "mcpServers", plain, both),
  json("vscode", "VS Code (Copilot)", "Reinícialo.", folder(() => join(roaming(), "Code", "User"), () => join(homedir(), "Library", "Application Support", "Code", "User"), () => join(homedir(), ".config", "Code", "User")), ["mcp.json"], "servers", typed, both),
  json("gemini", "Gemini CLI", "Abre una conversación nueva.", folder(() => join(homedir(), ".gemini")), ["settings.json"], "mcpServers", plain, both),
  json("antigravity", "Antigravity", "Reinícialo.", folder(() => join(homedir(), ".gemini", "antigravity")), ["mcp_config.json"], "mcpServers", plain, both),
  json("windsurf", "Windsurf", "Reinícialo.", folder(() => join(homedir(), ".codeium", "windsurf")), ["mcp_config.json"], "mcpServers", plain, both),
  json("lmstudio", "LM Studio", "Reinícialo.", folder(() => join(homedir(), ".lmstudio")), ["mcp.json"], "mcpServers", plain, both),
  json("opencode", "OpenCode", "Abre una conversación nueva.", folder(() => join(homedir(), ".config", "opencode")), ["opencode.json"], "mcp", () => ({ type: "local", command: [...LINE], enabled: true }), (e) => (e.command ?? []).map(String)),
]
/** Dónde guarda lo suyo el Claude de escritorio. En Windows ha cambiado dos veces de sitio, y al mudarse deja el viejo con una marca: escribir ahí no sirve. */
function claudeHome(): string | null {
  const inside = (dir: string, start: string, ...rest: string[]): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.toLowerCase().startsWith(start)).map((d) => join(dir, d.name, ...rest)) : [])
  const all = [...inside(join(local(), "Claude-Data"), "claude"), ...inside(join(local(), "Packages"), "claude_", "LocalCache", "Roaming", "Claude"), join(roaming(), "Claude"), join(homedir(), "Library", "Application Support", "Claude")]
    .filter((d) => existsSync(d) && !readdirSync(d).some((f) => f.startsWith(".user-data-left")))
  return all.find((d) => existsSync(join(d, "claude_desktop_config.json"))) ?? all[0] ?? null
}

function seen(k: Kind): Client {
  const { id, name, reload } = k
  try {
    const line = k.read(), same = line?.length === LINE.length && line.every((s, i) => s.replaceAll("\\", "/").toLowerCase() === LINE[i].replaceAll("\\", "/").toLowerCase())
    return { id, name, reload, state: same ? "connected" : line ? "old" : "off" }
  } catch (e) {
    return { id, name, reload, state: "off", trouble: (e as Error).message }
  }
}
const chosen = (ids?: readonly string[]): readonly Kind[] => KINDS.filter((k) => (ids ? ids.includes(k.id) : k.here()))
/** Los programas de IA de este equipo, y si conocen Kulture. */
export const clients = (): Client[] => chosen().map(seen)
function each(ids: readonly string[] | undefined, fn: (k: Kind, now: Client) => void): Client[] {
  return chosen(ids).map((k) => {
    const now = seen(k)
    if (now.trouble) return now
    try {
      fn(k, now)
      return seen(k)
    } catch (e) {
      return { ...seen(k), trouble: (e as Error).message.split("\n")[0] }
    }
  })
}
export const connect = (ids?: readonly string[]): Client[] => each(ids, (k, now) => { if (now.state !== "connected") k.add() })
/** Quita Kulture de donde esté, y deja lo demás como estaba. Sin `ids`, solo de los que lo tengan. */
export const disconnect = (ids?: readonly string[]): Client[] => each(ids, (k, now) => { if (now.state !== "off") k.remove() })
