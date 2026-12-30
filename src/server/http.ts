// Servidor local de Kulture: la API que usan los agentes (JSON por HTTP), el canal en vivo del visor (SSE)
// y los archivos del visor. Solo escucha en 127.0.0.1.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { createReadStream } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { dirname, join, normalize, extname, sep } from "node:path"
import { fileURLToPath } from "node:url"
import type { Kulture } from "../engine.ts"
import { Desk } from "../side/desk.ts"
import { KultureError } from "../core/errors.ts"
import { readGaze } from "../core/gaze.ts"
import { stepAside } from "../core/manners.ts"
import { gzip } from "../core/zip.ts"
import { COMMAND } from "../home.ts"
import type { App } from "../update/app.ts"
import { DEFAULT_PORT } from "./port.ts"
import { Works, health } from "./works.ts"

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
}

async function send(res: ServerResponse, status: number, body: unknown, req?: IncomingMessage): Promise<void> {
  let buf: Buffer = Buffer.from(JSON.stringify(body))
  const headers: Record<string, string | number> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  if (buf.length > 2048 && /\bgzip\b/.test(String(req?.headers["accept-encoding"] ?? ""))) {
    buf = await gzip(buf)
    headers["Content-Encoding"] = "gzip"
  }
  res.writeHead(status, { ...headers, "Content-Length": buf.length })
  res.end(buf)
}

/** Un archivo entero o el trozo que se pida: así se puede saltar por un vídeo sin bajarlo. */
async function sendFile(req: IncomingMessage, res: ServerResponse, full: string, type: string, cache: string): Promise<void> {
  const { size } = await stat(full), ask = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "")), [, a = "", b = ""] = ask ?? []
  // «-500» son los últimos 500
  const from = a ? Number(a) : b ? Math.max(0, size - Number(b)) : 0, to = a && b ? Math.min(size - 1, Number(b)) : size - 1, part = !!(a || b)
  const headers = { "Content-Type": type, "Cache-Control": cache, "Accept-Ranges": "bytes" }
  if (part && (from >= size || from > to)) {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` })
    return void res.end()
  }
  res.writeHead(part ? 206 : 200, { ...headers, "Content-Length": to - from + 1, ...(part ? { "Content-Range": `bytes ${from}-${to}/${size}` } : {}) })
  const file = createReadStream(full, { start: from, end: to })
  file.on("error", () => res.destroy())
  res.on("close", () => file.destroy())
  file.pipe(res)
}

async function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 64 * 1024 * 1024) throw new KultureError("too_large", "La petición supera los 64 MB.")
    chunks.push(c as Buffer)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  if (!text) return {}
  try {
    const v = JSON.parse(text)
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("se esperaba un objeto JSON")
    return v
  } catch (e) {
    throw new KultureError("bad_json", `El cuerpo de la petición no es JSON válido: ${(e as Error).message}`, { hint: "Envía un objeto JSON, por ejemplo {\"ops\": [...]}. PowerShell le quita las comillas a lo que recibe curl: usa Invoke-RestMethod -Method Post -Uri … -ContentType 'application/json' -Body $json, o guarda el JSON en un archivo y pásalo con curl --data-binary @archivo.json." })
  }
}

// ------------------------------------------------------------------ quién puede hablar con el motor
//
// El motor escucha solo en 127.0.0.1, pero eso no basta: cualquier página abierta en el navegador puede mandar
// peticiones a localhost, y con un dominio que «se convierte» en 127.0.0.1 (DNS rebinding) incluso leer las
// respuestas. Por eso cada petición pasa tres filtros:
//   1. `Host` tiene que ser localhost, 127.0.0.1 o [::1] (corta el DNS rebinding).
//   2. Si trae `Origin` (solo lo ponen los navegadores), tiene que ser el propio visor.
//   3. Las POST tienen que ser `application/json`: un navegador no puede mandarlas desde otra web sin pedir
//      permiso antes (CORS), y este servidor no se lo da a nadie.
// Los agentes (MCP, consola, fetch de Node) no mandan `Origin`, así que no les afecta.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

/** Nombre de máquina de una cabecera Host u Origin, sin puerto ("localhost:7717" → "localhost"). */
function hostName(value: string): string {
  const v = value.trim().toLowerCase()
  if (v.startsWith("[")) return v.slice(0, v.indexOf("]") + 1)
  return v.split(":")[0]
}

/** Devuelve el motivo del rechazo, o null si la petición puede pasar. */
export function rejectReason(req: Pick<IncomingMessage, "method" | "headers"> & { url?: string }, port: number): string | null {
  const host = req.headers.host
  if (!host || !LOCAL_HOSTS.has(hostName(host))) return `Host no permitido: "${host ?? "(ninguno)"}". Kulture solo atiende a localhost.`
  const origin = req.headers.origin
  if (origin !== undefined) {
    let ok = false
    try {
      const u = new URL(origin)
      ok = u.protocol === "http:" && LOCAL_HOSTS.has(hostName(u.host)) && Number(u.port || 80) === port
    } catch {
      ok = false
    }
    if (!ok) return `Origen no permitido: "${origin}". Solo el visor de Kulture puede hablar con el motor desde un navegador.`
  }
  // Hace trabajar a la tarjeta: solo para el visor, no para una página de internet que lo ponga como si fuera una imagen
  if (req.headers["sec-fetch-site"] === "cross-site" && /\/api\/live\b/.test(req.url ?? "")) return "La vista en directo es solo para el visor de Kulture."
  if (req.method === "POST") {
    const type = String(req.headers["content-type"] ?? "").toLowerCase()
    if (!type.startsWith("application/json")) return `Las peticiones POST tienen que ser JSON (Content-Type: application/json); llegó "${type || "(ninguno)"}".`
  }
  return null
}

/** Lo que el visor pide de un objeto por su versión, y qué decir cuando ya no está. */
const SHAPES = { geometry: "Esa versión de la geometría", edges: "Esa versión de la geometría", uv: "Esa versión de la geometría", skin: "Esa versión de la malla vinculada", air: "Esa versión del volumen", flow: "Esa versión del líquido", clip: "Esa animación" } as const
const FOREVER = "public, max-age=31536000, immutable"

/**
 * `app`: Kulture como programa (versiones, IAs conectadas); sin él, el servidor es solo el motor. `first`: lo que tiene que estar hecho antes de contestar a nadie.
 */
export async function startServer(k: Kulture, port = DEFAULT_PORT, app?: App, first?: (desk: Desk) => Promise<unknown>): Promise<{ port: number; desk: Desk; close: () => Promise<void> }> {
  stepAside()
  const desk = new Desk(k)
  // Los archivos del visor son del programa; `k.root` es la carpeta de los proyectos y puede ser otra
  const home = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
  const absences = setInterval(() => k.missing(), 20_000)
  absences.unref()
  const viewerDir = join(home, "viewer") + sep
  const threeDir = join(home, "node_modules", "three") + sep

  const works = new Works(k, () => (server.address() as { port: number } | null)?.port ?? port)
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const path = decodeURIComponent(url.pathname)
    const realPort = (server.address() as { port: number } | null)?.port ?? port
    const rejected = rejectReason(req, realPort)
    if (rejected) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      return res.end(JSON.stringify({ ok: false, error: { code: "forbidden", message: rejected, hint: `Usa la consola (${COMMAND}), el servidor MCP o una petición JSON a http://127.0.0.1:${realPort}/api/.` } }))
    }
    try {
      // ---------------- canal en vivo
      if (path === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" })
        res.write(`retry: 1500\n\n`)
        const off = k.on((e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
        const ping = setInterval(() => res.write(`: ping\n\n`), 20000)
        req.on("close", () => {
          off()
          clearInterval(ping)
        })
        return
      }
      // ---------------- otro trabajo abierto en este ordenador: /trabajo/<puerto>/ y lo que se le pregunta. Solo mirar
      const other = /^\/trabajo\/(\d{1,5})(\/events|\/api\/(?!app$|app\/|works)[^?]+)$/.exec(url.pathname)
      if (other && req.method === "GET") {
        const at = Number(other[1])
        // Con la página recién abierta puede que aún no se le haya buscado
        if (!works.has(at)) await works.list()
        if (works.has(at)) return other[2] === "/events" ? works.events(at, req, res) : works.pass(at, other[2] + url.search, req, res)
        return send(res, 404, { ok: false, error: { code: "not_found", message: `En el puerto ${at} no hay ningún Kulture abierto.` } })
      }
      // ---------------- API
      if (path.startsWith("/api/")) {
        const name = path.slice(5)
        if (req.method === "GET") {
          if (name === "health") return send(res, 200, health(k))
          // Los demás Kulture que haya abiertos en el ordenador
          if (name === "works") return send(res, 200, { ok: true, works: await works.list() }, req)
          if (name.startsWith("works/")) {
            const p = works.picture(parseInt(name.slice(6)))
            if (!p) return send(res, 404, { ok: false, error: { code: "not_found", message: "Todavía no hay ninguna imagen de ese trabajo." } })
            res.writeHead(200, { "Content-Type": p.type, "Content-Length": p.data.length, "Cache-Control": "no-cache" })
            return res.end(p.data)
          }
          if (name === "state") return send(res, 200, await (url.searchParams.has("seq") ? desk.state(Number(url.searchParams.get("seq")), Number(url.searchParams.get("doc")) || undefined) : desk.state()), req)
          if (name === "help") return send(res, 200, k.help(url.searchParams.get("topic") ?? undefined), req)
          if (name === "app" && app) return send(res, 200, app.status())
          // Lo guardado, para mirarlo sin tocar el documento de los agentes
          if (name === "shelf") return send(res, 200, k.viewShelf(), req)
          if (name === "project") return send(res, 200, await desk.project(url.searchParams.get("file") ?? ""), req)
          if (name === "picture") {
            const p = await k.viewPicture(url.searchParams.get("file") ?? "", Number(url.searchParams.get("w")) || undefined)
            if (!p) return send(res, 404, { ok: false, error: { code: "not_found", message: "Esa imagen no está o no se puede leer." } })
            // Quien la pide pone en `v` cuándo cambió: con la misma, vale la que ya tenga
            res.writeHead(200, { "Content-Type": p.type, "Content-Length": p.data.length, "Cache-Control": url.searchParams.has("v") ? FOREVER : "no-cache" })
            return res.end(p.data)
          }
          if (name === "video") {
            const full = k.viewVideo(url.searchParams.get("file") ?? "")
            if (!full) return send(res, 404, { ok: false, error: { code: "not_found", message: "Ese vídeo no está." } })
            return sendFile(req, res, full, "video/mp4", url.searchParams.has("v") ? FOREVER : "no-cache")
          }
          const [kind, ...of] = name.split("/")
          if (kind in SHAPES && of.length) {
            const { searchParams: p } = url, buf = await desk.buffer(kind as keyof typeof SHAPES, of.join("/"), Number(p.get("rev")), kind === "clip" ? { clip: p.get("clip") ?? "", fps: Number(p.get("fps")) || 30 } : {})
            if (!buf) return send(res, 404, { ok: false, error: { code: "not_found", message: `${SHAPES[kind as keyof typeof SHAPES]} ya no está disponible.` } })
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": buf.length, "Cache-Control": FOREVER })
            return res.end(buf)
          }
          if (name === "dress") {
            const { searchParams: p } = url, num = (k: string): number | undefined => (p.has(k) ? Number(p.get(k)) : undefined)
            return send(res, 200, await desk.dress({ seq: num("seq"), doc: num("doc"), file: p.get("file") ?? undefined }), req)
          }
          // La escena con la luz de verdad, desde donde mira la persona: los puntos tal cual, que del mismo ordenador llegan antes que comprimidos
          if (name === "live") {
            const { searchParams: p } = url, num = (k: string): number | undefined => (p.has(k) ? Number(p.get(k)) : undefined)
            const shot = await desk.live(readGaze(p), { seq: num("seq"), doc: num("doc"), file: p.get("file") ?? undefined })
            if (!shot) return send(res, 409, { ok: false, error: { code: "busy", message: "Hay un render en marcha, y ese va primero." } })
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": shot.rgba.byteLength, "Cache-Control": "no-store", "X-Kulture-Size": `${shot.width},${shot.height}`, "X-Kulture-Seconds": shot.seconds.toFixed(3) })
            return res.end(Buffer.from(shot.rgba.buffer, shot.rgba.byteOffset, shot.rgba.byteLength))
          }
          if (name === "film" || name === "film-sound") {
            const { searchParams: p } = url, num = (k: string): number | undefined => (p.has(k) ? Number(p.get(k)) : undefined)
            const buf = await desk.film({ seq: num("seq"), doc: num("doc"), file: p.get("file") ?? undefined, fps: num("fps"), sound: name === "film-sound" })
            if (!buf) return send(res, 404, { ok: false, error: { code: "not_found", message: name === "film" ? "Nada se mueve en esa escena." : "Nada suena en esa escena." } })
            res.writeHead(200, { "Content-Type": name === "film" ? "application/octet-stream" : "audio/wav", "Content-Length": buf.length, "Cache-Control": "no-store" })
            return res.end(buf)
          }
          if (name.startsWith("texture/")) {
            // /api/texture/<clave>/<mapa>?size=256|512|1024 → RGBA crudo; la clave identifica el contenido. Con `last`, no se pedirá a más tamaño
            const [key, map] = name.slice(8).split("/")
            const t = await desk.texture(key ?? "", map ?? "", Number(url.searchParams.get("size")) || 256, url.searchParams.has("last"))
            if (!t) return send(res, 404, { ok: false, error: { code: "not_found", message: "Esa textura ya no está disponible." } })
            res.writeHead(200, {
              "Content-Type": "application/octet-stream", "Content-Length": t.data.length, "Cache-Control": FOREVER,
              "X-Kulture-Size": t.size, "X-Kulture-Max-Emission": t.maxEmission, "X-Kulture-Alpha": t.alpha, "X-Kulture-Glass": t.glass ? 1 : 0,
            })
            return res.end(t.data)
          }
          if (name === "render.png") {
            const png = await desk.image(url.searchParams.get("job") ?? undefined)
            if (!png) return send(res, 404, { ok: false, error: { code: "not_found", message: "Todavía no hay ningún render." } })
            res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "no-store" })
            return res.end(png)
          }
          if (name === "look.png") {
            if (!k.lastLook) return send(res, 404, { ok: false, error: { code: "not_found", message: "Ningún agente ha pedido una vista todavía." } })
            res.writeHead(200, { "Content-Type": "image/png", "Content-Length": k.lastLook.png.length, "Cache-Control": "no-store" })
            return res.end(k.lastLook.png)
          }
        }
        if (req.method === "POST") {
          const body = await readBody(req)
          if (name === "app" && app) return send(res, 200, await app.order(body))
          if (name !== "here") app?.touched()
          const agentHeader = req.headers["x-kulture-agent"]
          if (agentHeader && !body.agent) body.agent = String(agentHeader)
          // El puente MCP no sabe si hay otro igual que él: el motor le da un nombre que no esté en uso
          const client = req.headers["x-kulture-client"]
          if (name === "bye") {
            k.leave(typeof client === "string" ? client : "", body.agent)
            return send(res, 200, { ok: true }, req)
          }
          if (name === "here") {
            if (typeof body.agent === "string" && body.agent) k.stillHere(body.agent, typeof client === "string" ? client : undefined)
            return send(res, 200, { ok: true }, req)
          }
          // Hasta ahora iba con el nombre de su programa: ya ha dicho el suyo, y no son dos
          const was = req.headers["x-kulture-was"]
          if (typeof was === "string") k.leave(was)
          if (typeof client === "string" && typeof body.agent === "string") body.agent = k.nameFor(body.agent, client)
          // Quien llama está aquí, aunque solo venga a leer la ayuda
          if (typeof body.agent === "string" && body.agent) k.agent(body.agent)
          if (name === "do") {
            const r = await desk.do(body as any)
            return send(res, 200, r.png ? { ...r, png: r.png.toString("base64") } : r, req)
          }
          if (name === "ask") return send(res, 200, { ok: true, ...(await desk.ask(body)) }, req)
          if (name === "help") return send(res, 200, k.help(body.topic), req)
          if (name === "history") return send(res, 200, await desk.history(body), req)
          if (name === "io") {
            const r = await desk.io(body)
            return send(res, 200, r.png ? { ...r, png: r.png.toString("base64") } : r, req)
          }
          if (name === "session") return send(res, 200, { ok: true, ...(await desk.session(body)) }, req)
          if (name === "render") {
            // Espera como mucho `wait` segundos y devuelve lo que lleve
            const r = await desk.render(body)
            return send(res, 200, { ...r, png: r.png.toString("base64") }, req)
          }
          if (name === "look") {
            const { png, info } = await desk.look(body)
            if (url.searchParams.get("raw") === "1") {
              res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "X-Kulture-Info": encodeURIComponent(JSON.stringify(info)).slice(0, 6000) })
              return res.end(png)
            }
            return send(res, 200, { ok: true, info, png: png.toString("base64") }, req)
          }
        }
        return send(res, 404, { ok: false, error: { code: "not_found", message: `No existe ${req.method} ${path}.`, hint: "Rutas: POST /api/do, /api/ask, /api/look, /api/render, /api/history, /api/io, /api/session, /api/help; GET /api/state, /api/health." } })
      }
      // ---------------- archivos del visor
      let file: string
      if (path.startsWith("/vendor/three/")) file = normalize(join(threeDir, path.slice(14)))
      else file = normalize(join(viewerDir, path === "/" ? "index.html" : path))
      if (!file.startsWith(viewerDir) && !file.startsWith(threeDir)) throw Object.assign(new Error("fuera"), { code: "ENOENT" })
      let data = await readFile(file)
      // La página nace ya en el idioma de quien la abre; sus textos los pone words.js
      if (app?.tongue === "en" && file.endsWith(`${sep}index.html`)) data = Buffer.from(data.toString("utf8").replace('<html lang="es">', '<html lang="en">'))
      const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream"
      const vendor = file.startsWith(threeDir)
      const headers: Record<string, string | number> = { "Content-Type": type, "Cache-Control": vendor ? "public, max-age=86400" : "no-cache" }
      if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && /text|javascript|json|svg/.test(type)) {
        const z = await gzip(data)
        res.writeHead(200, { ...headers, "Content-Encoding": "gzip", "Content-Length": z.length })
        return res.end(z)
      }
      res.writeHead(200, { ...headers, "Content-Length": data.length })
      res.end(data)
    } catch (e) {
      if (e instanceof KultureError) return send(res, 200, { ok: false, error: e.toJSON() })
      if ((e as { code?: string }).code === "ENOENT") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
        return res.end("No encontrado")
      }
      send(res, 500, { ok: false, error: { code: "internal", message: (e as Error).message } })
    }
  })

  await first?.(desk)
  return new Promise((ok, fail) => {
    server.once("error", fail)
    // Con port 0 el sistema elige uno libre: se devuelve el real
    server.listen(port, "127.0.0.1", () => ok({ port: (server.address() as { port: number }).port, desk, close: () => (clearInterval(absences), server.close(), desk.close()) }))
  })
}
