#!/usr/bin/env node
// Línea de comandos de Kulture. Todo sale en JSON para que lo lea una IA.
//   kulture serve [--port 7717]        arranca el motor y el visor (sin --port, en el de KULTURE_PORT, como las demás)
//   kulture open                       abre el visor en el navegador
//   kulture help [tema …]              uno o varios temas de una vez
//   kulture run [funciones.js …] guion.js ['<json con args>'] [--out imagen.png]   ejecuta un guion (help script)
//   kulture do '<json>' | @archivo.json
//   kulture ask '<json>'
//   kulture look ['<json>'] [--out imagen.png]
//   kulture render ['<json>'] [--out imagen.png]   la imagen final (trazador de caminos)
//   kulture history '<json>'
//   kulture io '<json>'
//   kulture connect [programa …]       presenta Kulture a las IAs de este equipo (Claude, Codex, Cursor…); --list, cuáles hay; --remove, lo quita
//   kulture update                     se pone la última versión; --check, solo mira; --auto on|off, si lo hace sola
//   kulture language auto|es|en         en qué idioma se enseña el visor (auto, el del ordenador)
//   kulture version

import "./core/maglev.ts"
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { basename, join } from "node:path"
import { spawn } from "node:child_process"
import { keepCompiled, saveCompiled } from "./core/compiled.ts"
import { BASE, PORT, call, ensureServer } from "./client.ts"
import { COMMAND, ROOT } from "./home.ts"
import { VERSION } from "./core/version.ts"

const [, , command = "help", ...rest] = process.argv

function flag(name: string): string | undefined {
  const i = rest.indexOf(`--${name}`)
  return i >= 0 ? rest[i + 1] : undefined
}

function jsonArg(): Record<string, unknown> {
  const raw = rest.find((a, i) => !a.startsWith("--") && !(i > 0 && rest[i - 1].startsWith("--")))
  if (!raw) return {}
  return parse(raw)
}

const print = (v: unknown) => console.log(JSON.stringify(v, null, process.stdout.isTTY ? 2 : 0))

/**
 * Acaba con un error que se puede leer, también desde un programa. Sin process.exit(): recién arrancado, V8 aún está compilando en otros hilos, y si se le
 * corta ahí Node aborta («Assertion failed … async.c») y ensucia la salida. Acabando por las buenas, los espera.
 */
function fail(code: string, message: string, hint: string): never {
  print({ ok: false, error: { code, message, hint } })
  process.exitCode = 1
  // Ya está todo dicho: esto solo es para no seguir
  process.once("uncaughtException", () => {})
  throw new Error(code)
}

/** Un argumento en JSON, escrito tal cual o en un archivo (@datos.json). */
function parse(raw: string): Record<string, unknown> {
  let text = raw
  if (raw.startsWith("@")) {
    if (!existsSync(raw.slice(1))) fail("not_found", `No existe el archivo "${raw.slice(1)}".`, `La ruta es relativa a la carpeta desde la que llamas: ${process.cwd()}.`)
    text = readFileSync(raw.slice(1), "utf8").replace(/^\uFEFF/, "")
  }
  try {
    return JSON.parse(text)
  } catch (e) {
    fail("bad_json", `El argumento no es JSON válido: ${(e as Error).message}`, "En PowerShell y bash envuelve el JSON en comillas simples, o pásalo desde un archivo con @archivo.json.")
  }
}

if (command === "serve") {
  const port = Number(flag("port")) || PORT, after = Number(flag("after"))
  // Al cambiar de versión, la nueva espera a que la vieja suelte el puerto y sus archivos
  for (const until = Date.now() + 20_000; after && Date.now() < until; await new Promise((r) => setTimeout(r, 50))) try { process.kill(after, 0) } catch { break }
  keepCompiled(join(ROOT, ".kulture", "compilado"))
  // Un ayudante lo va cargando a la vez: así la primera pregunta no lo espera
  void import("./side/early.ts").then(({ headStart }) => headStart(ROOT, 1))
  // El motor, solo aquí: cargarlo es medio segundo largo, y las demás órdenes hablan con el que ya está en marcha
  const [{ Kulture }, { startServer }, { App }] = await Promise.all([import("./engine.ts"), import("./server/http.ts"), import("./update/app.ts")]), { announce } = await import("./server/works.ts"), k = new Kulture(ROOT), app = new App(k)
  // Al arrancar se abre el último proyecto guardado, para que el visor no aparezca vacío (--empty lo evita)
  const dir = join(ROOT, "proyectos"), back = flag("open")
  if (!rest.includes("--empty") && existsSync(dir)) {
    const last = back && existsSync(join(dir, back)) ? { f: back } : readdirSync(dir)
      .filter((f) => f.endsWith(".kulture.json"))
      .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0]
    if (last) {
      try {
        k.io({ action: "open", file: last.f, agent: "kulture" })
      } catch (e) {
        console.log(`No se pudo abrir ${last.f}: ${(e as Error).message}`)
      }
    }
  }
  try {
    const unsaved = flag("recover")
    // Se ha cambiado de versión con algo sin guardar: se sigue donde estaba, y antes de contestar, o la primera pregunta encontraría la escena vacía
    const running = await startServer(k, port, app, async (desk) => { if (unsaved) await desk.io({ action: "recover", id: unsaved, agent: "kulture" }).catch((e: Error) => console.log(`No se pudo volver a lo que había sin guardar: ${e.message}`)) }), { desk } = running
    app.begin(running)
    announce(port)
    console.log(`Kulture en marcha. Visor: http://localhost:${port}/`)
    const { waiting } = desk.diary
    if (waiting.length) console.log(`Hay trabajo sin guardar de una sesión que se cerró de golpe: ${waiting.slice(0, 5).map((l) => `«${l.card.name}», ${l.card.objects} objetos`).join("; ")}. Se recupera con  ${COMMAND} io '{ "action": "recover" }'.`)
    void desk.warmUp().then(() => saveCompiled())
  } catch (e) {
    if ((e as { code?: string }).code === "EADDRINUSE") {
      console.log(`El puerto ${port} ya está en uso: Kulture ya está en marcha, o usa --port con otro número.`)
      process.exit(0)
    }
    throw e
  }
} else if (command === "open") {
  await ensureServer()
  const url = `${BASE.replace("127.0.0.1", "localhost")}/`
  // Abre el visor como ventana de aplicación (sin barra de direcciones) si hay Edge; si no, en el navegador por defecto
  const edge = spawn("cmd", ["/c", "start", "", "msedge", `--app=${url}`, "--window-size=1500,920"], { detached: true, stdio: "ignore", windowsHide: true })
  edge.on("error", () => spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref())
  edge.unref()
  print({ ok: true, viewer: url })
} else if (command === "run") {
  const given = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && rest[i - 1].startsWith("--"))), args = /^\s*\{|^@/.test(given.at(-1) ?? "") ? given.pop() : undefined, file = given.pop()
  const out = flag("out")
  for (const f of [...given, file]) if (!f || !existsSync(f)) fail("not_found", `No existe el guion "${f ?? ""}".`, "kulture run mesa.js '{\"ancho\": 1.6}' --out mesa.png · con funciones de otros archivos: kulture run mano.js mesa.js '{…}'")
  // Los de delante son bibliotecas: sus funciones quedan guardadas en el proyecto
  const library = given.length ? { library: Object.fromEntries(given.map((f) => [basename(f).replace(/\.[^.]*$/, ""), readFileSync(f, "utf8")])) } : {}
  const { png, ...r } = await call("do", { script: readFileSync(file!, "utf8"), ...library, args: args ? parse(args) : {}, look: !!out })
  if (png && out) writeFileSync(out, Buffer.from(png, "base64"))
  print(png && out ? { ...r, image: out } : r)
  if (r.ok === false) process.exitCode = 1
} else if (command === "look") {
  const r = await call("look", jsonArg())
  if (r.ok && r.png) {
    const out = flag("out") ?? "kulture-look.png"
    writeFileSync(out, Buffer.from(r.png, "base64"))
    print({ ok: true, image: out, info: r.info })
  } else print(r)
} else if (command === "render") {
  const r = await call("render", jsonArg())
  if (r.png) {
    // La imagen completa ya queda en proyectos/renders; --out deja además una copia donde se pida
    const out = flag("out")
    if (out) writeFileSync(out, Buffer.from(r.png, "base64"))
    print({ ok: r.ok, status: r.status, job: r.job, file: r.file, ...(out ? { image: out } : {}), info: r.info })
  } else print(r)
  if (r && r.ok === false) process.exitCode = 1
} else if (["do", "ask", "history", "io", "session"].includes(command)) {
  const { png, ...r } = await call(command, jsonArg())
  const out = png ? flag("out") ?? `kulture-${command}.png` : null
  if (out) writeFileSync(out, Buffer.from(png, "base64"))
  print(out ? { ...r, image: out } : r)
  if (r.ok === false) process.exitCode = 1
} else if (command === "connect") {
  // Sin pasar por el motor: el instalador lo usa antes de abrirlo
  const { clients, connect, disconnect } = await import("./connect/clients.ts"), ids = rest.filter((a) => !a.startsWith("--")), some = ids.length ? ids : undefined
  const agents = rest.includes("--list") ? clients() : rest.includes("--remove") ? disconnect(some) : connect(some)
  print({ ok: true, agents, ...(agents.length ? {} : { note: "No se ha encontrado ningún programa de IA de los que Kulture conoce. Cualquiera que hable MCP puede usarlo: en AGENTS.md está cómo." }) })
} else if (command === "update") {
  const auto = flag("auto"), ask = (action: string, more = {}): Promise<any> => call("app", { action, ...more })
  let r = auto !== undefined ? await ask("auto", { on: auto === "on" }) : await ask(rest.includes("--check") ? "check" : "update")
  // Bajarla lleva un rato, y al acabar el motor se reinicia: se espera a que conteste el nuevo
  for (const until = Date.now() + 30 * 60e3; ["bringing", "ready", "restarting"].includes(r.phase) && auto === undefined && !rest.includes("--check") && Date.now() < until; ) {
    await new Promise((ok) => setTimeout(ok, 500))
    r = await ask("status").catch(() => r)
  }
  print(r)
  if (r.ok === false || r.trouble) process.exitCode = 1
} else if (command === "language") {
  const r = await call("app", { action: "language", language: rest[0] ?? "auto" })
  print(r.ok ? { ok: true, language: r.language, viewer: r.tongue } : r)
  if (r.ok === false) process.exitCode = 1
} else if (command === "version" || command === "--version") {
  print({ ok: true, version: VERSION })
} else if (command === "help") {
  const topics = rest.filter((a) => !a.startsWith("--"))
  print(await call("help", topics.length ? { topic: topics.length > 1 ? topics : topics[0] } : {}))
} else {
  print({ ok: false, error: { code: "unknown_command", message: `Comando desconocido: "${command}".`, hint: "Comandos: serve, open, help, run, do, ask, look, render, history, io, session, connect, update, language, version." } })
  process.exitCode = 1
}
