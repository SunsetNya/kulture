// El mostrador: por aquí habla el servidor con el motor. El hilo principal solo atiende, guarda y avisa; lo que tarda lo hacen los
// ayudantes (helpers.ts). Mientras una IA ejecuta un guion largo, las demás siguen mirando y midiendo, y el visor sigue vivo.
//
// Lo que cambia el documento va por turnos: cada cambio se hace sobre el anterior ya guardado. Lo que solo mira no espera a nadie,
// salvo a los cambios que haya pedido antes el mismo agente: quien pide un cambio y detrás una imagen ve el cambio.

import type { Gaze } from "../core/gaze.ts"
import type { Glimpse } from "../render/live.ts"
import { statSync } from "node:fs"
import { Document, type State, weightOf } from "../core/doc.ts"
import { tidySoon } from "../core/manners.ts"
import { metIn } from "../core/shared.ts"
import { type DoRequest, type Kulture, type Mark, type Records, wantsPicture } from "../engine.ts"
import type { BakeInput } from "../tex/bake.ts"
import type { Lent, Overheard } from "./chores.ts"
import { Diary, rescue } from "./diary.ts"
import { Helpers, type Word } from "./helpers.ts"
import { gatherSoon } from "./pool.ts"

/** Preguntas que se contestan en un momento: no hacen cola detrás de lo pesado. */
const QUICK = new Set(["scene", "object", "measure", "materials", "lights", "rig"])
/** Lo que cruza de un hilo a otro llega como bytes sueltos. */
const buffer = (b: Uint8Array): Buffer => (Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength))

export class Desk {
  private k: Kulture
  private helpers: Helpers
  /** Lo último que cambia el documento: lo siguiente va detrás. */
  private last: Promise<unknown> = Promise.resolve()
  /** Agente → lo último suyo que cambia el documento. */
  private own = new Map<string, Promise<unknown>>()
  /** Lo que se hace queda apuntado en el disco según se hace. */
  readonly diary: Diary
  /** Sube cuando el visor pide el documento entero y cuando se le da. */
  private loads = 0

  constructor(k: Kulture) {
    this.k = k
    this.diary = new Diary(k)
    this.helpers = new Helpers(k.root, () => [k.doc.state, ...[...k.looked.values()].map((d) => d.state)], () => weightOf(k.doc.state), (o) => this.heard(o), () => k.rest())
  }

  // ------------------------------------------------------------------ turnos

  private turn<T>(agent: string, job: () => T | Promise<T>): Promise<T> {
    const mine = this.last.then(job), over = mine.catch(() => {})
    this.last = over
    this.own.set(agent, over)
    void over.then(() => this.own.get(agent) === over && this.own.delete(agent)).then(() => this.diary.touch())
    return mine
  }
  /** Que esté hecho lo que este agente ha pedido antes. */
  private async after(agent: string): Promise<void> {
    await this.own.get(agent)
  }

  private lent(): Lent {
    return { head: this.k.doc.head, marks: [...this.k.marks] }
  }
  /** Lo que un ayudante ha comparado con una foto también cuenta la próxima vez. */
  private learn(marks: [string, Mark][] = []): void {
    for (const [key, m] of marks) {
      if ((this.k.marks.get(key)?.stamp ?? 0) >= m.stamp) continue
      this.k.marks.delete(key)
      this.k.marks.set(key, m)
      if (this.k.marks.size > 16) this.k.marks.delete(this.k.marks.keys().next().value!)
    }
  }
  /** Un ayudante ha guardado un archivo, o va por otra muestra de un render: se cuenta como si lo hubiera hecho este hilo. */
  private heard({ event, render }: Overheard): void {
    const { k } = this
    if (event.type === "render" || event.kind === "render") k.lastRender = render
    k.publish({ ...event, type: event.type, ...("color" in event ? { color: k.agents.get(event.agent)?.color } : {}) })
  }

  // ------------------------------------------------------------------ las acciones

  /** La respuesta y, la primera vez que habla cada agente, si se quedó algo sin guardar de otra sesión. */
  private reminded<T extends Record<string, any>>(agent: string, answer: T, always = false): T {
    const unsaved = this.diary.offer(agent, always)
    return unsaved ? { ...answer, unsaved } : answer
  }

  async do(req: DoRequest): Promise<Record<string, any>> {
    return this.reminded(this.k.agent(req.agent ?? "ia").name, await this.done(req))
  }
  private async done(req: DoRequest): Promise<Record<string, any>> {
    const { k } = this, agent = k.agent(req.agent ?? "ia")
    let picture!: Promise<Word>
    if (req.look) gatherSoon()
    const result = await this.turn(agent.name, async () => {
      const { doc } = k, watched = k.watched, { loads } = this
      try {
        return await new Promise<Record<string, any>>((done, fail) => {
          const data = { req, agent: agent.name, watched, claims: k.claims.lent(doc), trial: k.trials.get(agent.name), ...this.lent() }
          const heard = ({ value, doc: made }: Word): void => {
            if (value.event) {
              k.working(agent, value.event)
              // Quien se ha conectado a mitad no tiene lo de antes: lo pedirá entero al acabar
              if (watched) k.publish({ ...value.event, color: agent.color }, made ?? undefined, value.textures)
            } else if (value.plan) {
              this.learn(value.marks)
              const { change, sheet, ...plan } = value.plan
              done(k.carryOut({ ...plan, ...(sheet ? { sheet: { ...sheet, png: buffer(sheet.png) } } : {}), ...(change ? { change: { ...change, state: made } } : {}) }, agent))
            }
          }
          picture = this.helpers.run({ action: "do", data, doc: { state: doc.state } }, (word) => {
            try {
              heard(word)
            } catch (e) {
              fail(e)
            }
          })
          picture.then(heard).catch(fail)
        })
      } catch (e) {
        agent.current = null
        if (watched) k.resync("rollback")
        throw e
      } finally {
        // A quien ha pedido el documento a mitad se le ha dado sin lo que ya se había contado
        if (k.watched && (!watched || this.loads !== loads)) k.resync("late")
      }
    })
    if (!wantsPicture(req, result)) return result
    try {
      const { value } = await picture
      if (value.error) return { ...result, look: { error: value.error } }
      this.learn(value.marks)
      const { png, info } = k.shown(buffer(value.png), value.info, agent, value.what)
      return { ...result, png, look: info }
    } catch (e) {
      // El cambio ya está hecho: lo que ha fallado es la imagen
      return { ...result, look: { error: { code: "internal", message: `No se ha podido hacer la imagen: ${(e as Error).message}` } } }
    }
  }

  async ask(q: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { k } = this
    await this.after(q?.agent ? k.agent(String(q.agent)).name : "ia")
    // El historial entero solo está aquí
    if (q?.what === "history") return k.ask(q)
    const { value } = await this.helpers.run({ action: "ask", data: { q, ...this.lent() }, doc: { state: k.doc.state }, light: QUICK.has(q?.what as string), first: true })
    this.learn(value.marks)
    return this.reminded(q?.agent ? k.agent(String(q.agent)).name : "ia", k.withClaims(q, value.answer) as Record<string, unknown>)
  }

  async look(req: Record<string, any> = {}): Promise<{ png: Buffer; info: Record<string, unknown> }> {
    const { k } = this, agent = k.agent(req.agent ?? "ia")
    await this.after(agent.name)
    // Mientras el ayudante se pone, que vayan llegando los hilos
    gatherSoon()
    const { uid, state } = k.doc, { value } = await this.helpers.run({ action: "look", data: { req, ...this.lent() }, doc: { state } })
    this.learn(value.marks)
    return k.shown(buffer(value.png), value.info, agent, value.what, uid)
  }

  async history(req: Record<string, any> = {}): Promise<Record<string, any>> {
    const { k } = this, agent = k.agent(req.agent ?? "ia").name
    if ((req.action ?? "list") !== "list") return this.turn(agent, () => k.history(req))
    await this.after(agent)
    return k.history(req)
  }

  async session(req: Record<string, any> = {}): Promise<Record<string, any>> {
    const { k } = this
    // Una reserva cambia lo que los demás pueden hacer: también espera su turno
    if (req.reserve !== undefined || req.release !== undefined) return this.turn(k.agent(req.agent ?? "ia").name, () => k.session(req))
    return this.reminded(k.agent(req.agent ?? "ia").name, k.session(req), true)
  }

  async render(req: Record<string, any> = {}): Promise<Record<string, any> & { png: Buffer }> {
    const { k } = this, agent = k.agent(req.agent ?? "ia")
    await this.after(agent.name)
    const { value } = await this.helpers.paint({ action: "render", data: { req, ...this.lent() }, doc: { state: k.doc.state } })
    this.learn(value.marks)
    return { ...value.answer, png: buffer(value.answer.png) }
  }

  async io(req: Record<string, any> = {}): Promise<Record<string, any>> {
    const { k } = this, agent = k.agent(req.agent ?? "ia").name, action = k.ioAction(req)
    // Lo que ha hecho falta de la biblioteca no toca el documento
    if (action === "library" || action === "fetch") return k.io(req)
    if (action === "new") return this.turn(agent, () => k.io(req))
    if (action === "open")
      return this.turn(agent, async () => {
        if (!req.file) return k.io(req)
        const { value, doc } = await this.helpers.run({ action: "open", data: { file: k.toOpen(req) } })
        return k.io(req, Document.opened(value.name, doc, value.label))
      })
    if (action === "recover")
      return this.turn(agent, async () => {
        const found = rescue(k.root, req, this.diary.dir)
        if ("answer" in found) {
          this.diary.settledOne()
          return found.answer
        }
        const { value, doc } = await this.helpers.run({ action: "recover", data: { dir: found.dir, step: found.step } }), made = await k.io(req, Document.opened(value.name, doc, value.label))
        // Lo que se recupera pasa al diario de esta sesión; el otro se queda unos días, por si acaso
        await this.diary.flush()
        this.diary.settledOne(found.dir)
        return made
      })
    if (action === "capture") {
      // La ligera y su ropa son cambios como los de `do`; al ayudante solo le tocan las imágenes
      const first = k.captureFirst(req), made = first && (await this.done({ agent, ...first })), asked = first ? k.captureNext(req, made!) : req
      await this.after(agent)
      const { value } = await this.helpers.run({ action: "capture", data: { req: asked, ...this.lent() }, doc: { state: k.doc.state } })
      return k.captureDone(value.answer, await this.done({ agent, ...value.dress }), made)
    }
    await this.after(agent)
    const warnings = action === "save" ? k.strange(k.saveAt(req)) : [], { doc } = k, { head, state } = doc, own = action === "save" && !req.file ? k.homes.get(doc)?.file : undefined, { value } = await this.helpers.run({ action: "io", data: { req: own ? { ...req, file: own } : req, ...this.lent() }, doc: { state } })
    // Lo guardado es lo que había al pedirlo, aunque ya se haya seguido
    if (action === "save") {
      doc.savedSeq = head.seq
      if (doc.name !== value.document && value.document) doc.name = value.document
      k.homes.set(doc, { file: value.file, state, stamp: statSync(value.file).mtimeMs })
      this.diary.saved()
      // El ayudante no sabe de qué archivo salió: lo que haya que avisar se mira aquí
      const { warnings: _w, ...made } = value
      return warnings.length ? { ...made, warnings } : made
    }
    return value
  }

  // ------------------------------------------------------------------ para el visor

  private async records(state: State): Promise<Records> {
    return (await this.helpers.run({ action: "records", doc: { state }, light: true })).value
  }

  /** El documento entero, o cómo estaba en un paso. */
  async state(seq?: number, doc?: number): Promise<Record<string, any>> {
    const { k } = this
    if (seq !== undefined) return k.viewStateAt(seq, doc, await this.records(k.stateAt(seq, doc)))
    this.loads++
    try {
      for (let n = 0; n < 4; n++) {
        const { state } = k.doc, records = await this.records(state)
        // Si mientras tanto ha cambiado, esto ya es viejo
        if (k.doc.state === state) return k.viewState(records)
      }
      // No paran de cambiarlo: se pide turno
      return await this.turn("kulture", async () => k.viewState(await this.records(k.doc.state)))
    } finally {
      this.loads++
    }
  }

  /** Un proyecto guardado, sin tocar el documento abierto. */
  async project(file: string): Promise<Record<string, any>> {
    const { k } = this, { full, key } = k.projectAt(file), known = k.looked.get(key)
    if (known) return k.viewDocument(file, key, known, await this.records(known.state))
    const { value, doc } = await this.helpers.run({ action: "project", data: { file: full }, light: true })
    return k.viewDocument(file, key, { name: value.name, state: doc }, value.records)
  }

  /** Los colores y las texturas que faltaban por decir de una escena enorme. */
  async dress(of: { seq?: number; doc?: number; file?: string }): Promise<Record<string, any>> {
    const state = await this.seen(of)
    return this.k.viewDress(state, (await this.helpers.run({ action: "dress", doc: { state }, light: true })).value)
  }
  /** Lo que se está mirando: un proyecto guardado, un paso del documento o cómo está ahora. */
  private async seen({ seq, doc, file }: { seq?: number; doc?: number; file?: string }): Promise<State> {
    const { k } = this
    if (file === undefined) return seq === undefined ? k.doc.state : k.stateAt(seq, doc)
    if (!k.looked.has(k.projectAt(file).key)) await this.project(file)
    return k.looked.get(k.projectAt(file).key)!.state
  }

  /** La forma de un objeto en una de sus versiones, sus UV, su piel, su aire o una de sus animaciones, como las lee el visor. */
  async buffer(kind: "geometry" | "edges" | "uv" | "skin" | "air" | "flow" | "clip", id: string, rev: number, more: { clip?: string; fps?: number } = {}): Promise<Buffer | null> {
    const at = this.k.version(id, rev)
    if (!at) return null
    const { value } = await this.helpers.run({ action: "buffer", data: { kind, id, rev, ...more }, doc: kind === "clip" ? at : { o: at.o }, light: true })
    return value && buffer(value)
  }

  /** La escena en movimiento: la de un paso del documento o la de un proyecto guardado que se está mirando. */
  async film({ seq, doc, file, fps = 30, sound }: { seq?: number; doc?: number; file?: string; fps?: number; /** En vez de lo que se mueve, lo que suena. */ sound?: boolean }): Promise<Buffer | null> {
    const state = await this.seen({ seq, doc, file })
    const { value } = await this.helpers.run({ action: sound ? "hear" : "film", data: { fps }, doc: { state }, light: true })
    return value && buffer(value)
  }

  /** Lo que se está mirando, con la luz de verdad. null: hay un render en marcha, o ya se ha pedido desde otro sitio. */
  async live(gaze: Gaze, of: { seq?: number; doc?: number; file?: string }): Promise<Glimpse | null> {
    const state = await this.seen(of)
    return (await this.helpers.paint({ action: "live", data: { gaze, ...this.lent() }, doc: { state } })).value
  }

  /** `last`: ya no se pedirá a más tamaño. */
  texture(key: string, map: string, size: number, last = false): ReturnType<Kulture["textureMap"]> {
    return this.k.textureMap(key, map, size, async (of) => {
      const { value } = await this.helpers.run({ action: "bake", data: { size, last }, doc: of, light: true })
      metIn(value)
      // Cada hilo por el que pasa lo sujeta hasta que limpia, y este tiene poco que mirar
      tidySoon(40e6)
      return value as BakeInput
    })
  }

  /** PNG de lo que lleva un render: el que se diga o el último. */
  async image(job?: string): Promise<Buffer | null> {
    if (!this.k.lastRender) return null
    const { value } = await this.helpers.paint({ action: "image", data: { job } })
    return value && buffer(value)
  }

  // ------------------------------------------------------------------

  /** Arranca los hilos y prepara la tarjeta gráfica, para que nadie espere la primera vez. */
  async warmUp(): Promise<void> {
    this.helpers.warmUp()
    await this.helpers.paint({ action: "warmUp" }).catch(() => {})
  }
  async close(): Promise<void> {
    await this.diary.close()
    await this.helpers.close()
  }
}
