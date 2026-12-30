// El diario de lo que se hace, para que un cierre de golpe no se lleve nada: a cada paso se apunta solo lo que ha cambiado. Las formas no cambian nunca por
// dentro, así que basta con mirar qué objetos son otros; una escena de diez mil piezas de la que se mueve una apunta una línea.
//
// Una carpeta por documento abierto:
//  · sesion.json: de quién es, cómo se llama y por dónde va. Se rehace a cada paso; si se estropea, sale de los pasos.
//  · pasos.jsonl: una línea por paso, con su suma de control: lo que se ha puesto, lo que se ha quitado y las formas nuevas. Una línea cortada no cuenta.
//  · listas.bin: las listas largas de números, una detrás de otra, tal como están en la memoria. Una línea dice dónde empieza cada una de las suyas.
//  · base.kulture.json: el proyecto guardado del que se partió, si se partió de uno. Es el mismo archivo del disco con otro nombre: no ocupa.

import { close, closeSync, copyFileSync, existsSync, fdatasync, fstatSync, linkSync, mkdirSync, open, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, write, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { crc32 } from "../core/zip.ts"
import { type Document, type Obj, type State, DEFAULT_MATERIAL, UNNAMED, hasMorphs, hasPattern } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { list as roomy } from "../core/shared.ts"
import { Bulk, type Type, type Typed, TYPES, atOnce, filler } from "./binary.ts"
import { documentOf, readProject, writer } from "./files.ts"
import { besides, swap } from "./safe.ts"

/** Dónde está una lista en `listas.bin`: su número, su tipo, en qué byte empieza, cuántos números tiene y una muestra de ellos. */
type Spot = [n: number, type: Type, at: number, length: number, sum: number]
type Step = {
  seq: number; label: string; agent: string; at: number; name: string
  /** El proyecto del que es, si se ha guardado alguna vez. */
  file?: string
  put?: unknown[]; gone?: string[]
  /** Los ids en su orden, si no sale de lo demás. */
  order?: string[]
  shapes?: { [key: string]: unknown }; materials?: [string, unknown][]; scene?: unknown; lists?: Spot[]
}
/** Lo que se dice de una sesión sin abrir su diario. */
export type Card = { v: 1; pid: number; name: string; /** El proyecto del que es, si se ha guardado alguna vez. */ file?: string | undefined; steps: number; objects: number; label: string; agent: string; at: number; /** Hay algo sin guardar. */ dirty: boolean; /** Ya se dijo que no se quería, o ya se recuperó: no se ofrece, pero sigue ahí. */ dropped?: true }

const NAMES = { card: "sesion.json", steps: "pasos.jsonl", lists: "listas.bin", base: "base.kulture.json" }
/** Las formas del diario se numeran desde aquí: las del proyecto de partida, desde cero. */
const OWN = 1e9
/** Y desde aquí, las que ya van en el proyecto de partida: por qué objeto es y qué cosa suya. */
const BASE = 2e9, SLOTS = ["mesh", "source", "recipe", "uv", "pattern", "idx", "w", "keys", "take", "flow"] as const
/** Lo grande que lleva un objeto, en el orden de SLOTS. */
const partsOf = (o: Obj): (object | undefined)[] => [o.flow ? undefined : o.mesh, o.source, o.component?.recipe, o.uv && o.uv.mesh.FV === o.mesh?.FV ? o.uv.data : undefined, hasPattern(o) ? o.pattern!.P : undefined, o.skin?.idx, o.skin?.w, hasMorphs(o) ? o.morphs!.keys : undefined, hasMorphs(o) ? o.morphs!.take : undefined, o.flow ?? o.volume?.film]
/** Y dónde está cada una en lo que se lee del archivo. */
const RAW: Readonly<Record<(typeof SLOTS)[number], (o: any) => any>> = { mesh: (o) => o.mesh, source: (o) => o.source, recipe: (o) => o.component?.recipe, uv: (o) => o.uv, pattern: (o) => o.pattern, idx: (o) => o.skin?.idx, w: (o) => o.skin?.w, keys: (o) => o.morphs?.keys, take: (o) => o.morphs?.take, flow: (o) => o.flow ?? o.volume?.film }
/** Los bytes de listas.bin a partir de los que se mira si sobra casi todo y conviene empezar otro. */
const PLENTY = 300e6

/** Una muestra de una lista: si el disco se quedó a medias (ceros donde había números), se nota. */
function sampled(l: Typed): number {
  const b = new Uint8Array(l.buffer, l.byteOffset, l.byteLength), step = Math.max(1, Math.floor(b.length / 4096))
  let h = b.length | 0
  for (let i = 0; i < b.length; i += step) h = Math.imul(h ^ b[i], 0x01000193)
  return h >>> 0
}

/** Recoge las listas que aún no están en el diario. */
class Ledger extends Bulk {
  readonly known: WeakMap<object, number>
  readonly fresh: { n: number; type: Type; list: Typed }[] = []
  private next: () => number
  constructor(known: WeakMap<object, number>, next: () => number) {
    super()
    this.known = known
    this.next = next
  }
  protected put(key: object, make: () => Typed): number {
    let n = this.known.get(key)
    if (n === undefined) {
      const list = make(), type = (Object.keys(TYPES) as Type[]).find((k) => list instanceof TYPES[k])!
      this.known.set(key, (n = this.next()))
      this.fresh.push({ n, type, list })
    }
    return n
  }
}

const put = (fd: number, b: Uint8Array, at: number): Promise<void> => new Promise((ok, fail) => {
  const go = (done: number): void => write(fd, b, done, b.length - done, at + done, (e, n) => (e ? fail(e) : done + n < b.length ? go(done + n) : ok()))
  if (b.length) go(0)
  else ok()
})
const lined = (o: object): Buffer => { const s = JSON.stringify(o); return Buffer.from(`${(crc32(s) >>> 0).toString(16).padStart(8, "0")} ${s}\n`) }

/** El diario de un documento, para escribir. */
export class Journal {
  readonly dir: string
  private steps = -1
  private lists = -1
  private ends = { steps: 0, lists: 0 }
  private was: State
  private shapes = new WeakMap<object, number>()
  private known = new WeakMap<object, number>()
  private count = 0
  private line = 0
  private failed = false
  /** Lo que hay que escribir, en orden. */
  private tail: Promise<void> = Promise.resolve()
  card: Card

  /** `from`: de qué estado se parte. `base`: el proyecto guardado que lo lleva; sin él, se parte de nada. */
  constructor(dir: string, from: State, card: Card, base?: string) {
    this.dir = dir
    this.card = card
    mkdirSync(dir, { recursive: true })
    this.was = { objects: new Map(), materials: new Map([[DEFAULT_MATERIAL.id, DEFAULT_MATERIAL]]), scene: null as never }
    if (!base) return
    const own = join(dir, NAMES.base)
    try {
      linkSync(base, own)
    } catch {
      // Un disco que no sabe poner dos nombres a un archivo
      copyFileSync(base, own)
    }
    this.was = from
    // Las formas que ya están en él no se vuelven a escribir
    let i = 0
    for (const o of from.objects.values()) {
      partsOf(o).forEach((x, s) => { if (x && !this.shapes.has(x)) this.shapes.set(x, BASE + i * SLOTS.length + s) })
      i++
    }
  }

  /** Lo que ha cambiado desde lo último apuntado, listo para escribir. null si nada. */
  private diff(state: State): { step: Pick<Step, "put" | "gone" | "order" | "shapes" | "materials" | "scene">; fresh: Ledger["fresh"] } | null {
    const { was } = this
    if (was.objects === state.objects && was.materials === state.materials && was.scene === state.scene) return null
    const ledger = new Ledger(this.known, () => this.count++), shapes: { [key: string]: unknown } = {}, changed = new Set<string>(), gone: string[] = [], step: Pick<Step, "put" | "gone" | "order" | "shapes" | "materials" | "scene"> = {}
    const once = (x: object, make: () => unknown): unknown => {
      let n = this.shapes.get(x)
      if (n === undefined) {
        this.shapes.set(x, (n = OWN + this.line++))
        shapes[n] = ledger.lean(make())
      }
      return { shared: n }
    }
    if (was.objects !== state.objects) {
      for (const [id, o] of state.objects) if (was.objects.get(id) !== o) changed.add(id)
      for (const id of was.objects.keys()) if (!state.objects.has(id)) gone.push(id)
      // El grupo de un componente dice de cada pieza si se ha retocado: si ha cambiado una, su línea también
      if (changed.size) for (const o of state.objects.values()) if (o.component && !changed.has(o.id) && Object.keys(o.component.made).some((id) => changed.has(id))) changed.add(o.id)
      const write = writer(state, once, (v) => ledger.lean(v), true), rows: unknown[] = []
      for (const id of changed) rows.push(write(state.objects.get(id)!))
      if (rows.length) step.put = rows
      if (gone.length) step.gone = gone
      // Lo que se quita desaparece, lo que cambia se queda en su sitio y lo nuevo va detrás. Si no es así, se dice el orden
      const now = state.objects.keys(), left = new Set(gone)
      let same = true
      for (const id of was.objects.keys()) if (!left.has(id) && now.next().value !== id) { same = false; break }
      if (same) for (const id of changed) if (!was.objects.has(id) && now.next().value !== id) { same = false; break }
      if (!same) step.order = [...state.objects.keys()]
    }
    if (was.materials !== state.materials) {
      const list: [string, unknown][] = []
      for (const [id, m] of state.materials) if (was.materials.get(id) !== m) list.push([id, ledger.lean(m)])
      for (const id of was.materials.keys()) if (!state.materials.has(id)) list.push([id, null])
      if (list.length) step.materials = list
    }
    if (was.scene !== state.scene) step.scene = ledger.lean(state.scene)
    if (Object.keys(shapes).length) step.shapes = shapes
    this.was = state
    return Object.keys(step).length ? { step, fresh: ledger.fresh } : null
  }

  /** Apunta cómo está el documento ahora. Lo que tarda lo hace el disco por su cuenta. Devuelve cuántos bytes ha escrito. */
  keep(state: State, about: { seq: number; label: string; agent: string; name: string; file?: string | undefined; dirty: boolean }): number {
    const made = this.failed ? null : this.diff(state)
    this.card = { ...this.card, name: about.name, file: about.file, objects: state.objects.size, label: about.label, agent: about.agent, at: Date.now(), dirty: about.dirty, steps: this.card.steps + (made ? 1 : 0) }
    if (!made) {
      this.queue(() => this.sign())
      return 0
    }
    const spots: Spot[] = [], bytes: { b: Uint8Array; at: number }[] = []
    for (const { n, type, list } of made.fresh) {
      const at = (this.ends.lists + 7) & ~7
      spots.push([n, type, at, list.length, sampled(list)])
      bytes.push({ b: new Uint8Array(list.buffer, list.byteOffset, list.byteLength), at })
      this.ends.lists = at + list.byteLength
    }
    const row = lined({ seq: about.seq, label: about.label, agent: about.agent, at: this.card.at, name: about.name, ...(about.file ? { file: about.file } : {}), ...made.step, ...(spots.length ? { lists: spots } : {}) } satisfies Step), at = this.ends.steps
    this.ends.steps += row.length
    this.queue(async () => {
      if (this.steps < 0) (this.steps = openSync(join(this.dir, NAMES.steps), "w")), (this.lists = openSync(join(this.dir, NAMES.lists), "w"))
      // Primero las listas y después la línea que las nombra: lo que se corte a mitad no se cuenta
      for (const { b, at } of bytes) await put(this.lists, b, at)
      await put(this.steps, row, at)
      await this.sign()
      const fd = this.steps, data = this.lists
      await new Promise<void>((ok) => (bytes.length ? fdatasync(data, () => fdatasync(fd, () => ok())) : fdatasync(fd, () => ok())))
    })
    return row.length + bytes.reduce((n, { b }) => n + b.length, 0)
  }
  /** Hay tanto escrito que ya no sirve que sale mejor empezar otro. `live`: lo que ocupan las formas de ahora. */
  wasteful(live: number): boolean {
    return this.ends.lists > Math.max(PLENTY, 4 * live)
  }
  private queue(job: () => void | Promise<void>): void {
    this.left++
    this.tail = this.tail.then(job).catch(() => {
      // Sin sitio en el disco, o la carpeta ya no está: el trabajo sigue, sin diario
      this.failed = true
    }).finally(() => { this.left-- })
  }
  /** La ficha, entera en el disco antes de ponerla en su sitio: si se va la luz queda la de antes o esta, nunca una a ceros. */
  private async sign(): Promise<void> {
    const file = join(this.dir, NAMES.card), temp = besides(file), bytes = Buffer.from(JSON.stringify(this.card)), fd = await new Promise<number>((ok, fail) => open(temp, "w", (e, n) => (e ? fail(e) : ok(n))))
    try {
      await put(fd, bytes, 0)
      await new Promise<void>((ok) => fdatasync(fd, () => ok()))
    } finally {
      await new Promise<void>((ok) => close(fd, () => ok()))
    }
    swap(temp, file)
  }
  /** No va bien: no hay sitio en el disco o no se puede escribir. */
  get broken(): boolean {
    return this.failed
  }
  /** Cuántos encargos quedan por escribir. */
  private left = 0
  get idle(): boolean {
    return this.left === 0 && !this.failed
  }
  /** Que esté escrito todo lo apuntado hasta ahora. */
  async settled(): Promise<void> {
    await this.tail
  }
  async close(): Promise<void> {
    await this.tail
    for (const fd of [this.steps, this.lists]) if (fd >= 0) closeSync(fd)
    this.steps = this.lists = -1
  }
  /** Lo cierra y lo borra: lo que lleva ya está a salvo en otro sitio. */
  async discard(): Promise<void> {
    await this.close()
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

// ------------------------------------------------------------------ leer

/** Lo que dice de sí un diario, o null si no hay nada que leer en él. Si su ficha está estropeada, lo que cuentan sus pasos. */
export function cardOf(dir: string): Card | null {
  try {
    const c = JSON.parse(readFileSync(join(dir, NAMES.card), "utf8"))
    if (c?.v === 1 && typeof c.name === "string" && Number.isFinite(c.at) && Number.isInteger(c.pid)) return c
  } catch {
    // A ceros o a medias
  }
  const ids = new Set<string>()
  let last: Step | null = null, steps = 0
  try {
    for (const s of rows(dir)) {
      for (const id of s.gone ?? []) ids.delete(id)
      for (const o of (s.put ?? []) as { id: string }[]) ids.add(o.id)
      last = s
      steps++
    }
  } catch {
    // Hasta donde se entienda
  }
  // Quién lo escribía va en el nombre de la carpeta
  return last && { v: 1, pid: Number(/-(\d+)-\d+$/.exec(basename(dir))?.[1] ?? 0), name: last.name, file: last.file, steps, objects: ids.size, label: last.label, agent: last.agent, at: last.at, dirty: true }
}
/** ¿Hay pasos escritos en él, aunque no se entiendan? */
export const written = (dir: string): boolean => { try { return statSync(join(dir, NAMES.steps)).size > 0 } catch { return false } }
/** Cuándo se escribió algo por última vez en él. */
export function touchedAt(dir: string): number {
  try {
    return Math.max(...readdirSync(dir).filter((f) => f !== NAMES.base).map((f) => statSync(join(dir, f)).mtimeMs))
  } catch {
    return 0
  }
}
/** Lo que ocupa, sin contar el proyecto de partida. */
export const sizeOf = (dir: string): number => { try { return readdirSync(dir).filter((f) => f !== NAMES.base).reduce((n, f) => n + statSync(join(dir, f)).size, 0) } catch { return 0 } }
/** Apunta en él algo más (que ya no se quiere). */
export function mark(dir: string, more: Partial<Card>): void {
  const c = cardOf(dir), file = join(dir, NAMES.card), temp = besides(file)
  if (!c) return
  writeFileSync(temp, JSON.stringify({ ...c, ...more }))
  swap(temp, file)
}

/** Las líneas enteras de un diario, en orden: en cuanto una no cuadra, se para. */
function* rows(dir: string): Generator<Step> {
  const b = existsSync(join(dir, NAMES.steps)) ? readFileSync(join(dir, NAMES.steps)) : Buffer.alloc(0)
  for (let from = 0; from < b.length; ) {
    const to = b.indexOf(10, from)
    if (to < 0) return
    const sum = b.toString("latin1", from, from + 8), text = b.toString("utf8", from + 9, to)
    if ((crc32(text) >>> 0).toString(16).padStart(8, "0") !== sum) return
    yield JSON.parse(text)
    from = to + 1
  }
}
/** Los pasos que se pueden recuperar: el último, el más nuevo. */
export const stepsOf = (dir: string): { step: number; label: string; agent: string; at: number }[] => [...rows(dir)].map(({ label, agent, at }, i) => ({ step: i + 1, label, agent, at }))

/** El documento tal como estaba en un paso (el último, si no se dice). */
export function recovered(dir: string, step?: number): Document {
  const from = join(dir, NAMES.base), based = existsSync(from), start = based ? atOnce(readProject(from)) : { kulture: 2, name: "", objects: [], materials: [], shapes: [], scene: undefined }
  const objects = new Map<string, any>((start.objects ?? []).map((o: any) => [o.id, o])), materials = new Map<string, any>((start.materials ?? []).map((m: any) => [m.id, m])), shapes: { [key: string]: unknown } = Object.assign({}, start.shapes), spots = new Map<number, Spot>()
  let scene: unknown = start.scene, name: string = start.name, count = 0, order: string[] | null = null
  const file = join(dir, NAMES.lists), fd = existsSync(file) ? openSync(file, "r") : -1
  try {
    const size = fd < 0 ? 0 : fstatSync(fd).size
    for (const s of rows(dir)) {
      if (step !== undefined && count >= step) break
      // Las listas de este paso, ¿llegaron enteras al disco? Si no, el diario acaba en el de antes
      if ((s.lists ?? []).some(([, type, at, length]) => !Object.hasOwn(TYPES, type) || !(at >= 0) || at + length * TYPES[type].BYTES_PER_ELEMENT > size)) break
      for (const l of s.lists ?? []) spots.set(l[0], l)
      Object.assign(shapes, s.shapes)
      for (const id of s.gone ?? []) objects.delete(id)
      for (const o of (s.put ?? []) as any[]) objects.set(o.id, o)
      for (const [id, m] of s.materials ?? []) m ? materials.set(id, m) : materials.delete(id)
      if (s.scene !== undefined) scene = s.scene
      order = s.order ?? (order && [...order.filter((id) => objects.has(id)), ...((s.put ?? []) as any[]).map((o) => o.id).filter((id) => !order!.includes(id))])
      name = s.name
      count++
    }
    if (!count && !based) throw new KultureError("bad_file", "El diario de esa sesión no llegó a escribirse: no hay nada que recuperar.")
    // Solo se leen las listas que hacen falta
    const read = new Map<number, Typed>(), fill = filler((n) => {
      let l = read.get(n)
      if (l) return l
      const spot = spots.get(n)
      if (!spot) throw new Error("le falta una lista")
      const [, type, at, length, sum] = spot, b = roomy<Typed>(TYPES[type] as never, length), raw = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
      for (let done = 0; done < raw.length; ) {
        const got = readSync(fd, raw, done, raw.length - done, at + done)
        if (!got) throw new Error("una de sus listas está a medias")
        done += got
      }
      if (sampled(b) !== sum) throw new Error("una de sus listas no es la que era")
      read.set(n, (l = b))
      return l
    }), list = order ? order.flatMap((id) => (objects.has(id) ? [objects.get(id)] : [])) : [...objects.values()]
    const used = new Set<number>(), need = (v: any): void => { if (v && typeof v === "object" && !ArrayBuffer.isView(v) && typeof v[0] !== "number") { if (typeof v.shared === "number" && !used.has(v.shared)) { if (v.shared >= BASE) shapes[v.shared] ??= inBase(v.shared); used.add(v.shared); need(shapes[v.shared]) } for (const x of Object.values(v)) if (x && typeof x === "object") need(x) } }
    // Lo que ya iba en el proyecto de partida, sacado de su objeto
    const inBase = (k: number): unknown => { const raw = RAW[SLOTS[(k - BASE) % SLOTS.length]](start.objects?.[Math.floor((k - BASE) / SLOTS.length)] ?? {}); return typeof raw?.shared === "number" ? shapes[raw.shared] : raw }
    list.forEach(need)
    for (const k of used) if (k >= OWN && k < BASE) shapes[k] = fill(shapes[k])
    const doc = documentOf({ kulture: 2, name, scene: fill(scene), materials: [...materials.values()].map(fill), shapes, objects: list.map(fill) }, basename(dir))
    doc.name = name || UNNAMED
    return doc
  } catch (e) {
    if (e instanceof KultureError || step === 0 || count < 2) throw e instanceof KultureError ? e : new KultureError("bad_file", `El diario de esa sesión está estropeado: ${(e as Error).message}.`)
    // El último paso no se puede leer: el de antes
    return recovered(dir, count - 1)
  } finally {
    if (fd >= 0) closeSync(fd)
  }
}
