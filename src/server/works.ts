// Los trabajos abiertos en este ordenador. Cada Kulture en marcha lleva un solo documento; si una IA arranca otros para trabajar en varias cosas a la vez, la persona
// los ve todos desde el visor que tenga abierto: aquí se encuentran, se dice qué lleva cada uno y se le pasan las preguntas del visor.
//
// Solo se mira: nada de aquí puede cambiar lo que hace otro Kulture. Lo que se pregunta para la lista (/api/health) se contesta sin tocar el documento, y las formas y
// las texturas de un trabajo solo se piden mientras alguien lo tiene delante.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { request, type IncomingMessage, type ServerResponse } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Kulture } from "../engine.ts"
import { VERSION } from "../core/version.ts"
import { DEFAULT_PORT } from "./port.ts"

type Face = { name: string; color: string; shape: string; current: string | null }
/** Lo que cuenta de sí un Kulture en /api/health. Los de antes de la 0.7.3 no dicen quién trabaja ni cuándo cambió. */
type Health = { ok: true; kulture: string; document: string; objects: number; agents?: Face[]; changed?: number; look?: number | null }
export type Work = {
  port: number; name: string; objects: number; agents: Face[]; /** El de este mismo servidor. */ own: boolean; /** false: se ha cerrado hace poco. */ open: boolean
  /** Cuándo se le vio cambiar por última vez. */ changed: number; /** Cambia cuando hay otra imagen que enseñar; null, todavía ninguna. */ picture: number | null
}
type Known = Work & { seen: number; image: Buffer | null; type: string; asked: number; look: number | null | undefined }

/** Donde cada Kulture deja dicho en qué puerto está: el mismo sitio para todos, tenga cada uno sus trabajos donde los tenga. */
const PLACE = process.env.KULTURE_OPEN || join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "Kulture", "abiertos")
/** Además se prueban estos puertos: ahí suelen estar los que no lo han dicho, porque son de antes. Con otro sitio elegido a mano, solo cuentan los de ese sitio. */
const NEARBY = process.env.KULTURE_OPEN ? [] : Array.from({ length: 24 }, (_, i) => DEFAULT_PORT + i)
const FRESH = 1500, SWEEP = 12_000, KEPT = 30 * 60_000, IMAGE_MAX = 24 * 1024 * 1024
/** Lo único que sale de otro Kulture hacia el visor: con otro tipo, el navegador podría tomarlo por una página de este. */
const PLAIN = /^(application\/(json|octet-stream)|image\/(png|jpeg|webp|gif)|audio\/wav|video\/mp4)\b/, CARRIED = ["content-length", "content-encoding", "cache-control", "accept-ranges", "content-range"]

/** Deja dicho en qué puerto está este Kulture hasta que se cierre. */
export function announce(port: number, place = PLACE): () => void {
  const file = join(place, `${port}.json`), leave = (): void => { try { if (JSON.parse(readFileSync(file, "utf8")).pid === process.pid) rmSync(file, { force: true }) } catch { /* ya no está */ } }
  try {
    mkdirSync(place, { recursive: true })
    writeFileSync(file, JSON.stringify({ port, pid: process.pid, version: VERSION }))
    process.once("exit", leave)
  } catch { /* sin permiso para escribir ahí: se le encontrará probando puertos */ }
  return leave
}
function told(place: string): number[] {
  try {
    return readdirSync(place).filter((f) => /^\d+\.json$/.test(f)).map((f) => parseInt(f)).filter((p) => p > 0 && p < 65536)
  } catch {
    return []
  }
}

/** Lo que cuenta de sí este Kulture. */
export const health = (k: Kulture): Health => {
  const cards = k.faces()
  return { ok: true, kulture: VERSION, document: k.doc.name, objects: k.doc.state.objects.size, agents: cards, changed: k.doc.history[k.doc.cursor].time, look: k.lastLook?.id ?? (k.lastRender?.samples || null) }
}

export class Works {
  private known = new Map<number, Known>()
  private listed = 0
  private swept = 0
  private going: Promise<void> | null = null
  private k: Kulture
  private own: () => number
  private place: string
  private ports: readonly number[]
  constructor(k: Kulture, own: () => number, place = PLACE, ports: readonly number[] = NEARBY) {
    this.k = k
    this.own = own
    this.place = place
    this.ports = ports
  }

  /** Todos, por puerto y con el de aquí delante: siempre en el mismo orden, para que las pestañas no bailen. */
  async list(): Promise<Work[]> {
    if (Date.now() - this.listed > FRESH) await (this.going ??= this.look().finally(() => (this.going = null)))
    const mine = health(this.k), port = this.own()
    const first: Work = { port, name: mine.document, objects: mine.objects, agents: mine.agents!, own: true, open: true, changed: mine.changed!, picture: mine.look! }
    return [first, ...[...this.known.values()].sort((a, b) => a.port - b.port).map(({ seen: _s, image: _i, type: _t, asked: _a, look: _l, ...w }) => w)]
  }
  /** ¿Es un Kulture que se ha visto? Solo a esos se les pasa algo. */
  has(port: number): boolean {
    return this.known.has(port)
  }

  private async look(): Promise<void> {
    const now = Date.now(), own = this.own(), sweep = now - this.swept > SWEEP, ask = new Set([...told(this.place), ...this.known.keys(), ...(sweep ? this.ports : [])])
    if (sweep) this.swept = now
    ask.delete(own)
    await Promise.all([...ask].map(async (port) => {
      const h = await healthOf(port, this.known.has(port) ? 1500 : 400), was = this.known.get(port)
      if (!h) {
        // Quién lo llevaba se sigue sabiendo: «Ana ha pausado» dice más que «En pausa»
        if (was?.open) was.open = false
        if (was && now - was.seen > KEPT) this.known.delete(port)
        return
      }
      const moved = !was || was.name !== h.document || was.objects !== h.objects || !was.open
      // Los de antes no dicen cuándo cambiaron ni qué se ha mirado: vale lo que se note desde fuera
      const w: Known = { port, name: h.document, objects: h.objects, agents: h.agents ?? [], own: false, open: true, changed: h.changed ?? (moved ? now : was.changed), picture: was?.picture ?? null, seen: now, image: was?.image ?? null, type: was?.type ?? "", asked: was?.asked ?? 0, look: h.look }
      this.known.set(port, w)
      if (h.look !== undefined ? h.look !== was?.look : moved || now - w.asked > 8000) void this.shoot(w)
    }))
    this.listed = Date.now()
  }
  /** Se queda con lo último que ha mirado su IA (o su último render): se enseña en la lista, también si luego se cierra. No le hace calcular nada: ya la tenía hecha. */
  private async shoot(w: Known): Promise<void> {
    w.asked = Date.now()
    for (const name of ["look.png", "render.png"]) {
      const got = await bytes(w.port, `/api/${name}`).catch(() => null)
      if (!got) continue
      const now = this.known.get(w.port)
      if (!now || (now.image && now.image.equals(got.data))) return
      now.image = got.data
      now.type = got.type
      now.picture = Date.now()
      return
    }
  }
  picture(port: number): { data: Buffer; type: string } | null {
    if (port === this.own()) return this.k.lastLook ? { data: this.k.lastLook.png, type: "image/png" } : null
    const w = this.known.get(port)
    return w?.image ? { data: w.image, type: w.type } : null
  }

  /** Una pregunta del visor, a ese Kulture, y su respuesta de vuelta según llega. */
  pass(port: number, path: string, req: IncomingMessage, res: ServerResponse): void {
    const headers: Record<string, string> = { Host: `127.0.0.1:${port}` }
    for (const h of ["accept-encoding", "range"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h] as string
    const up = request({ host: "127.0.0.1", port, path, headers }, (r) => {
      const type = String(r.headers["content-type"] ?? ""), out: Record<string, string> = { "Content-Type": PLAIN.test(type) ? type : "application/octet-stream", "X-Content-Type-Options": "nosniff" }
      for (const [h, v] of Object.entries(r.headers)) if (typeof v === "string" && (CARRIED.includes(h) || h.startsWith("x-kulture-"))) out[h] = v
      res.writeHead(r.statusCode ?? 502, out)
      r.pipe(res)
      r.on("error", () => res.destroy())
    })
    up.on("error", () => {
      if (res.headersSent) return void res.destroy()
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      res.end(JSON.stringify({ ok: false, error: { code: "away", message: "Ese Kulture está cerrado ahora." } }))
    })
    res.on("close", () => up.destroy())
    up.end()
  }
  /** Lo que pasa en ese Kulture, en directo. Si se cierra, se dice y se vuelve a probar hasta que vuelva: a la página no se le corta nada. */
  events(port: number, req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" })
    res.write("retry: 1500\n\n")
    let up: ReturnType<typeof request> | null = null, timer: ReturnType<typeof setTimeout> | undefined, done = false, away = false
    const tie = (): void => {
      let lost = false
      const gone = (): void => {
        if (lost || done) return
        lost = true
        // Lo que se quedara a medias se cierra antes de decir nada más
        if (!away) res.write(`\n\ndata: ${JSON.stringify({ type: "away" })}\n\n`)
        away = true
        timer = setTimeout(tie, 1500)
      }
      up = request({ host: "127.0.0.1", port, path: "/events", headers: { Host: `127.0.0.1:${port}` } }, (r) => {
        if (r.statusCode !== 200) return void (r.resume(), gone())
        away = false
        res.write(`data: ${JSON.stringify({ type: "back" })}\n\n`)
        r.pipe(res, { end: false })
        r.on("end", gone)
        r.on("close", gone)
        r.on("error", gone)
      })
      up.on("error", gone)
      up.end()
    }
    const ping = setInterval(() => away && res.write(": ping\n\n"), 20_000)
    req.on("close", () => {
      done = true
      clearTimeout(timer)
      clearInterval(ping)
      up?.destroy()
    })
    tie()
  }
}

/** Lo que cuenta de sí el Kulture de un puerto; null si ahí no hay ninguno. */
async function healthOf(port: number, wait: number): Promise<Health | null> {
  try {
    const { data } = await bytes(port, "/api/health", wait, 64 * 1024), h = JSON.parse(data.toString("utf8"))
    return h?.ok === true && typeof h.kulture === "string" && typeof h.document === "string" ? { ok: true, kulture: h.kulture, document: h.document.slice(0, 120), objects: Number(h.objects) || 0, ...(Array.isArray(h.agents) ? { agents: h.agents.slice(0, 12).map(face) } : {}), ...(Number.isFinite(h.changed) ? { changed: h.changed } : {}), ...(h.look === null || Number.isFinite(h.look) ? { look: h.look } : {}) } : null
  } catch {
    return null
  }
}
const face = (a: any): Face => ({ name: String(a?.name ?? "").slice(0, 60), color: /^#[0-9a-f]{6}$/i.test(a?.color) ? a.color : "#8f86a8", shape: /^[a-z]+$/.test(a?.shape) ? a.shape : "cube", current: typeof a?.current === "string" ? a.current.slice(0, 120) : null })
function bytes(port: number, path: string, wait = 4000, max = IMAGE_MAX): Promise<{ data: Buffer; type: string }> {
  return new Promise((ok, fail) => {
    const r = request({ host: "127.0.0.1", port, path, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      if (res.statusCode !== 200) return void (res.resume(), fail(new Error(String(res.statusCode))))
      const parts: Buffer[] = []
      let n = 0
      res.on("data", (c: Buffer) => { n += c.length; if (n > max) r.destroy(new Error("demasiado")); else parts.push(c) })
      res.on("end", () => ok({ data: Buffer.concat(parts), type: PLAIN.test(String(res.headers["content-type"])) ? String(res.headers["content-type"]) : "application/octet-stream" }))
      res.on("error", fail)
    })
    r.setTimeout(wait, () => r.destroy(new Error("tarda")))
    const limit = setTimeout(() => r.destroy(new Error("tarda")), wait)
    r.on("close", () => clearTimeout(limit))
    r.on("error", fail)
    r.end()
  })
}
