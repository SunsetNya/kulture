// Kulture como programa instalado: qué versión es, si hay otra, cuándo ponerla y con qué IAs está conectado. Lo usan el panel de ajustes del visor y la consola,
// por /api/app. Solo existe en el servidor de verdad: un motor suelto o el de una prueba no mira nada en internet.

import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { type Client, LINE, clients, connect, disconnect } from "../connect/clients.ts"
import { KultureError } from "../core/errors.ts"
import { type Tongue, computerTongue, tongueOf } from "../core/tongue.ts"
import { VERSION } from "../core/version.ts"
import type { Kulture } from "../engine.ts"
import { ENTRY, INSTALL } from "../home.ts"
import type { Desk } from "../side/desk.ts"
import { type Release, newer, published } from "./feed.ts"
import { bring, settled, which } from "./install.ts"

/** Cada cuánto se mira, y cuánto se espera si no se pudo. */
const EVERY = 4 * 3600e3, AGAIN = 30 * 60e3
/** Sin que ninguna IA pida nada durante este rato se puede cambiar de versión sin que nadie lo note. */
const QUIET = 20 * 60e3

export type Running = { readonly port: number; readonly desk: Desk; readonly close: () => Promise<void> }
type Phase = "idle" | "checking" | "available" | "bringing" | "ready" | "restarting"

export class App {
  private readonly k: Kulture
  private readonly install: string | null
  private readonly key: string | undefined
  private running: Running | null = null
  private phase: Phase = "idle"
  private latest: Release | null = null
  private done = 0
  private error: { code: string; message: string; hint?: string } | null = null
  private checked = 0
  private last = Date.now()
  private timer: ReturnType<typeof setTimeout> | undefined
  private work: Promise<void> | null = null

  /** `install` y `key`, para las pruebas. */
  constructor(k: Kulture, install = INSTALL, key?: string) {
    this.k = k
    this.install = install
    this.key = key
  }

  // ------------------------------------------------------------------ lo que elige la persona
  private get settings(): string { return join(this.k.root, ".kulture", "ajustes.json") }
  private get chosen(): { autoUpdate?: boolean; language?: Tongue } {
    try {
      return JSON.parse(readFileSync(this.settings, "utf8")) ?? {}
    } catch {
      return {}
    }
  }
  private choose(more: object): void {
    const all = { ...this.chosen, ...more }
    mkdirSync(join(this.k.root, ".kulture"), { recursive: true })
    writeFileSync(this.settings, JSON.stringify(all, null, 2))
  }
  get auto(): boolean { return this.chosen.autoUpdate !== false }
  /** En qué idioma se enseña el visor: el que haya elegido la persona o, si no, el del ordenador. */
  get tongue(): Tongue {
    const { language } = this.chosen
    return process.env.KULTURE_LANG ? tongueOf(process.env.KULTURE_LANG) : language === "es" || language === "en" ? language : computerTongue()
  }

  // ------------------------------------------------------------------ marcha
  /** El servidor ya atiende: esta versión vale, y se empieza a mirar si hay otra. */
  begin(running: Running): void {
    this.running = running
    if (!this.install) return
    try {
      settled(this.install, VERSION)
    } catch (e) {
      console.log(`No se ha podido apuntar que esta versión funciona: ${(e as Error).message}`)
    }
    this.later(15_000)
  }
  end(): void {
    clearTimeout(this.timer)
    this.running = null
  }
  /** Una IA ha pedido algo. */
  touched(): void {
    this.last = Date.now()
  }
  private later(ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.round(), ms)
    this.timer.unref()
  }
  private async round(): Promise<void> {
    if (this.phase === "ready") {
      if (this.auto && this.quiet()) return this.restart()
      return this.later(60_000)
    }
    await this.check()
    if (this.phase === "available" && this.auto) await this.fetch()
    this.later(this.error ? AGAIN : (this.phase as Phase) === "ready" ? 60_000 : EVERY)
  }
  /** Nadie está usando Kulture, y no hay nada sin guardar: al volver se podrá seguir igual, aunque sin deshacer. */
  private quiet(): boolean {
    return Date.now() - this.last > QUIET && !this.k.doc.isDirty() && !this.k.busy
  }

  // ------------------------------------------------------------------ versiones
  /** Mira si hay una versión nueva. */
  async check(): Promise<void> {
    if (!this.install) throw new KultureError("not_installed", "Esta copia de Kulture no la puso el instalador: se actualiza a mano.", { hint: "En una copia del repositorio, `git pull`." })
    if (this.phase !== "idle" && this.phase !== "available") return
    this.phase = "checking"
    this.error = null
    try {
      const r = await published(this.key), known = which(this.install)
      this.latest = r
      // Una que no arrancó aquí no se vuelve a poner
      this.phase = r && newer(r.version, VERSION) && !known.bad?.includes(r.version) ? "available" : "idle"
    } catch (e) {
      this.fail(e)
      this.phase = "idle"
    }
    this.checked = Date.now()
  }
  private async fetch(): Promise<void> {
    const r = this.latest
    if (!r || !this.install || this.phase !== "available") return
    this.phase = "bringing"
    this.done = 0
    this.error = null
    try {
      await bring(this.install, r, (d) => (this.done = d))
      this.phase = "ready"
    } catch (e) {
      this.fail(e)
      this.phase = "available"
    }
  }
  private fail(e: unknown): void {
    this.error = e instanceof KultureError ? { code: e.code, message: e.message, ...(e.details.hint ? { hint: e.details.hint } : {}) } : { code: "internal", message: (e as Error).message }
  }
  /** Cierra esta versión y arranca la que toque, con lo que hubiera abierto: guardado o no, sigue ahí. */
  async restart(): Promise<void> {
    if (!this.running || this.phase === "restarting") return
    this.phase = "restarting"
    clearTimeout(this.timer)
    // Que salga antes la respuesta a quien lo ha pedido
    await new Promise((ok) => setTimeout(ok, 300))
    const { port, desk } = this.running, { doc } = this.k, dirty = doc.isDirty(), home = this.k.homes.get(doc)?.file
    await desk.diary.flush()
    const kept = dirty && desk.diary.dir ? basename(desk.diary.dir) : null
    await this.running.close()
    const back = kept ? ["--recover", kept] : home ? ["--open", relative(join(this.k.root, "proyectos"), home)] : []
    spawn(process.execPath, [ENTRY, "serve", "--port", String(port), "--after", String(process.pid), ...back], { cwd: this.k.root, detached: true, stdio: "ignore", windowsHide: true }).unref()
    // Un instante para que salgan las respuestas que quedaran
    setTimeout(() => process.exit(0), 200)
  }

  // ------------------------------------------------------------------ para el visor y la consola
  status(): Record<string, unknown> {
    const r = this.latest, on = this.phase !== "idle" && this.phase !== "checking" && r
    const fell = this.install && r && which(this.install).bad?.includes(r.version) ? { code: "went_back", message: `La ${r.version} no arrancó en este equipo, y se ha vuelto a la ${VERSION}. Se probará con la siguiente.` } : null
    return {
      ok: true, version: VERSION, installed: !!this.install, folder: join(this.k.root, "proyectos"), auto: this.auto, language: this.chosen.language ?? "auto", tongue: this.tongue, phase: this.phase,
      ...(on ? { next: { version: r.version, notes: r.notes, ...(r.notesEn ? { notesEn: r.notesEn } : {}), date: r.date, size: r.size } } : {}),
      ...(this.phase === "bringing" ? { done: Math.round(this.done * 100) / 100 } : {}),
      ...(this.checked ? { checked: this.checked } : {}), ...(this.error ?? fell ? { trouble: this.error ?? fell } : {}),
    }
  }
  async order(req: Record<string, any>): Promise<Record<string, unknown>> {
    const { action } = req, one = (list: unknown): string[] | undefined => (list === undefined ? undefined : [list].flat().map(String))
    if (action === undefined || action === "status") return this.status()
    if (action === "auto") {
      if (typeof req.on !== "boolean") throw new KultureError("bad_params", "Falta `on`: true o false.", { path: "on", example: { action: "auto", on: true } })
      this.choose({ autoUpdate: req.on })
      if (req.on && this.install) this.later(500)
      return this.status()
    }
    if (action === "language") {
      if (!["auto", "es", "en"].includes(req.language)) throw new KultureError("bad_params", "`language` es auto (el del ordenador), es o en.", { path: "language", received: req.language })
      this.choose({ language: req.language === "auto" ? undefined : req.language })
      return this.status()
    }
    if (action === "check") {
      await this.check()
      if (this.phase === "available" && this.auto) this.later(500)
      return this.status()
    }
    if (action === "update") {
      if (this.phase !== "available" && this.phase !== "ready" && this.phase !== "bringing") await this.check()
      if (this.phase === "idle") return this.status()
      // Bajarla puede tardar: se contesta ya, y con `status` se ve por dónde va
      this.work ??= (async () => {
        await this.fetch()
        if (this.phase === "ready") await this.restart()
      })().finally(() => (this.work = null))
      return this.status()
    }
    if (action === "agents") return { ok: true, agents: clients().map(told), /** Para pegarlo en cualquier otra. */ other: { mcpServers: { kulture: { command: LINE[0], args: LINE.slice(1) } } } }
    if (action === "connect") return { ok: true, agents: connect(one(req.agents)).map(told) }
    if (action === "disconnect") return { ok: true, agents: disconnect(one(req.agents)).map(told) }
    throw new KultureError("bad_params", `No existe la acción "${action}".`, { path: "action", expected: "status, check, update, auto, language, agents, connect o disconnect" })
  }
}
const told = ({ id, name, state, reload, trouble }: Client): Record<string, unknown> => ({ id, name, state, reload, ...(trouble ? { trouble } : {}) })
