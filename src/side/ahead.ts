// Los adelantos: una operación larga de un guion se encarga entera a otro hilo y el guion sigue. En su sitio quedan los objetos con lo que ya se sabe de ellos y
// lo demás pendiente (su forma, su sitio): quien lo mire, sea quien sea, espera en ese momento a que llegue. Nadie tiene que saber que lo está: basta con leer
// `o.mesh` u `o.t`.
//
// Tiene que salir lo mismo que haciéndolas de una en una, y por eso:
// - Cada operación dice qué deja pendiente (`OpDef.ahead`). Donde se hace se comprueba que ha cambiado eso y nada más, y de lo que alguien depende no se encarga nada.
// - Trabaja con la escena de cuando se encargó. Se le mandan los objetos que nombra; si mira otro, lo dice, y se le manda la escena entera.
// - Si algo de eso está aún pendiente, el encargo espera aparcado a que llegue; el guion no. Lo que se pida después para el mismo objeto va detrás, al mismo
//   hilo, sin esperar a que lo de antes vuelva: una tela que se simula y luego se aligera.
// - Quien espera no se queda parado: si lo que necesita no lo ha empezado nadie, lo hace él; y si no, algo de lo aparcado. Le puede tocar en mitad de cualquier
//   cosa, así que lo que sea de todo el hilo mientras dura algo (cómo se redondea) hay que ponerlo como siempre (`here`).
// - Si algo va mal (una operación que falla, un hilo que se cae) no se arregla nada: el guion se hace otra vez desde el principio sin adelantar, y el error sale
//   donde tiene que salir. Es raro, y lo que ya se calculó se recuerda (core/memo.ts).

import { windy } from "../core/force.ts"
import { availableParallelism } from "node:os"
import { MessageChannel, type MessagePort, type Worker, receiveMessageOnPort } from "node:worker_threads"
import type { Obj, State } from "../core/doc.ts"
import { BOOT, nextRev } from "../core/ident.ts"
import { madeIn } from "../core/made.ts"
import { crowd, tidyMeanwhile } from "../core/manners.ts"
import type { OpDef, Tx } from "../core/ops.ts"
import { watching } from "../core/outside.ts"
import { dismiss, hire } from "../core/threads.ts"
import { legibly } from "../math/vec.ts"
import { Link, type Wire } from "./link.ts"
import { hangUp, soloWhile } from "./pool.ts"

/** Qué puede quedar pendiente: la forma de su objeto, el sitio de los suyos, o un objeto nuevo casi entero. */
export const LEAVES = {
  shape: ["mesh", "pattern", "smooth", "source"],
  place: ["t", "r"],
  object: ["t", "r", "s", "mesh", "pattern", "smooth", "source", "materials", "tags"],
} as const satisfies Record<string, readonly (keyof Obj)[]>
/** Lo que se puede escribir en un objeto con algo pendiente, sin esperar: a lo que se escribe encima no le hace falta lo que hubiera. */
const PLAIN: readonly string[] = ["name", "parent", "t", "r", "s", "visible", "tags", "materials", "smooth", "rev", "meshRev"]

/** Lo que se manda. `flag`: sus señales. `ids`: los objetos que va a cambiar, o cómo se llama el nuevo. `from`: su objeto es el que dejó ese otro encargo, con lo que se le haya cambiado desde entonces (`Scene.now`). `whole`: va la escena entera. */
export type Errand = { id: number; flag: Int32Array; op: string; home: string; p: Record<string, any>; given: string[]; ids: string[]; agent: string; from: number; whole: boolean; made: string | null; /** Hay alguna fuerza en la escena (core/force.ts): quien la note tiene que ver toda. */ windy: boolean }
export type Scene = { now: Partial<Obj> | null; objects: Map<string, Obj | null>; materials: State["materials"]; scene: State["scene"] }
/** Lo que se contesta; los objetos van aparte. `blind`: ha mirado algo que no se le ha mandado. `orphan`: no tiene el objeto del que sale. `wrong`: hay que hacerlo todo sin adelantar. */
export type Answer = { id: number; out?: Record<string, unknown>; warnings?: string[]; blind?: true; orphan?: true; wrong?: string; ms?: number }
/** Las señales de un encargo, nuevas cada vez que se manda: si está por empezar (quien la quita, lo hace) y si tiene otro detrás. */
export const TODO = 0, NEXT = 1

const CORES = availableParallelism()
/** Los que trabajan a la vez, además del guion, que también echa una mano: uno menos que en el corro (pool.ts). Y cuántos encargos puede haber sin acabar por cada uno. */
const HANDS = process.env.KULTURE_THREADS === "off" ? 0 : Math.max(1, Math.min(4, CORES >> 1) - 1, Math.min(6, (CORES * 3) >> 3) - 2), QUEUE = 6
/** Milésimas que tiene que tardar algo para encargarlo, si ya hay hilos y si hay que arrancarlos. */
const LEAST = 40, LEAST_START = 150
/** Milésimas sin nada que hacer, y se van. Y sin noticias en este tiempo, se da por perdido lo que se espera. */
const REST = 10_000, LOST = 120_000

/** `gone`: se pone a 1 cuando se va. */
type Hand = { worker: Worker; port: MessagePort; link: Link<Errand, Answer>; gone: Int32Array; jobs: Map<number, Job> }
type Job = {
  id: number; def: OpDef; p: Record<string, any>; given: string[]; ids: string[]; agent: string
  /** Los objetos y la escena, como estaban al encargarlo (de uno nuevo, lo que se sabe de él); y el encargo pendiente del que sale su objeto. */
  was: Map<string, Obj>; scene: State | null; before: Job | null
  whole: boolean
  /** Lo que ocupa su sitio en los avisos hasta que se sepa cuáles son. */
  token: string
  /** Quién lo está haciendo, y las señales con las que se le mandó. Nulo: aparcado. */
  hand: Hand | null; flag: Int32Array | null
  answer: Answer | null; objs: Map<string, Obj> | null
}

const signals = (n: number): Int32Array => new Int32Array(new SharedArrayBuffer(4 * n))
let hands: Hand[] = [], count = 0, most = HANDS, eager = false, timer: ReturnType<typeof setTimeout> | undefined, seen = 0
/** El timbre: cuántas veces ha contestado alguien. Y cuántos están trabajando ahora. */
const bell = signals(2)
/** Cuántos hilos adelantan trabajo, como mucho, y si encargan también lo corto. Y cuántos encargos se han mandado, cuántos ha acabado haciendo quien los pidió y cuántos guiones ha habido que repetir. Para las pruebas. */
export const aheadWith = (n: number, short = false): void => void ((most = n), (eager = short))
export const tally = { sent: 0, here: 0, again: 0 }
/** Las operaciones que, pedidas con esos parámetros, miran más que lo que nombran. */
const nosy = new Set<string>()
/** Lo que ha tardado cada operación, más o menos, las últimas veces. */
const took = new Map<string, number>()
/** Una operación de las que se pueden encargar ha tardado esto. */
export const learn = (def: OpDef, ms: number): void => void took.set(def.name, ((took.get(def.name) ?? ms) + ms) / 2)
const kindOf = (j: Pick<Job, "def" | "given">): string => `${j.def.name} ${j.given.join(" ")}`

function recruit(): Hand {
  // Uno que se cae no llega a decir que ya no trabaja
  if (!hands.length) Atomics.store(bell, 1, 0)
  const { port1, port2 } = new MessageChannel(), gone = signals(1)
  const worker = hire(new URL("./ahead-worker.ts", import.meta.url), { port: port2, bell, gone, boot: BOOT }, [port2], { maxYoungGenerationSizeMb: 16 })
  const hand: Hand = { worker, port: port1, link: new Link({ postMessage: (m, transfer) => worker.postMessage(m, transfer) }), gone, jobs: new Map() }
  worker.on("error", () => {})
  worker.on("exit", () => void (hands = hands.filter((h) => h !== hand)))
  port1.unref()
  hands.push(hand)
  return hand
}
/** Quién puede coger algo: uno parado, o uno más. Lo que no coge nadie espera aparcado, y se lo lleva el primero que quede libre. Con `deep`, también uno que ya tenga algo. */
function idle(deep: number): Hand | null {
  const load = (h: Hand): number => [...h.jobs.values()].filter((j) => !j.before || j.before.objs).length, up = hands.filter((h) => !Atomics.load(h.gone, 0)), free = up.find((h) => !h.jobs.size)
  if (free) return free
  if (up.length < room()) return recruit()
  return deep > 1 ? (up.filter((h) => load(h) < deep).sort((a, b) => load(a) - load(b))[0] ?? null) : null
}
/** Que se vayan los hilos. */
export async function restAhead(): Promise<void> {
  clearTimeout(timer)
  const all = hands
  hands = []
  await Promise.all(all.map((h) => dismiss(h.worker)))
}
/** Cuántos pueden trabajar ahora: uno por cada tres núcleos que dejen libres los demás programas. */
const room = (): number => eager ? most : Math.min(most, Math.floor(((1 - crowd()) * CORES) / 3))

/** Los objetos con algo pendiente: de cada campo, qué encargo lo trae. Y lo que contestan las operaciones pendientes. */
const promised = new WeakMap<object, Record<string, Job>>(), late = new WeakSet<object>()
/** ¿Está pendiente este campo de un objeto? Sin campo, ¿lo está algo? */
export const isPromised = (o: Obj, key?: keyof Obj): boolean => { const all = promised.get(o); return !!all && (!key || key in all) }
/** ¿Es lo que contesta una operación pendiente? Leer de ahí algo que no sea su `id` es esperar. */
export const isLate = (out: object): boolean => late.has(out)
/** Lo que contesta una operación lleva algo que se calcula al mirarlo: que el guion se lo quede así, y no lo copie entero. */
export const readLater = <T extends object>(out: T): T => (late.add(out), out)
/** No se ha podido adelantar: el guion se hace otra vez. No es un error que nadie tenga que ver. */
export class Undone extends Error {}

/** Los adelantos de un guion. */
export class Ahead {
  private tx: Tx
  /** Otra transacción igual, sobre otra escena. */
  private another: (state: State, agent: string) => Tx
  /** Los encargos sin acabar y, de ellos, los que aún no se han mandado. Por orden. */
  private open = new Set<Job>()
  private parked = new Set<Job>()
  private failed = false
  /** Los avisos de cada encargo que ha llegado: van en el sitio de su señal, pero al final, que hay operaciones que los cuentan por su puesto. */
  private told = new Map<string, string[]>()
  /** El número del encargo que se está haciendo aquí. Uno anterior no puede depender de él; uno posterior, sí. */
  private doing = Infinity
  /** Operaciones que en este guion se han encargado para nada: se ha mirado lo que hacían en el acto. */
  private wasted = new Set<OpDef>()
  constructor(tx: Tx, another: (state: State, agent: string) => Tx) {
    this.tx = tx
    this.another = another
    // Los que se hayan caído, con lo que tuvieran entre manos
    hands = hands.filter((h) => !Atomics.load(h.gone, 0))
    crowd()
  }

  /** ¿Tiene algo pendiente este objeto, o alguno de los que lo llevan? Hasta entonces no se sabe cómo es ni dónde está. */
  waits(id: string): boolean {
    for (let o = this.tx.objects.get(id); o; o = this.tx.objects.get(o.parent ?? "")) if (promised.has(o)) return true
    return false
  }

  /** La escena para quien mira mientras tanto: lo pendiente, como si aún no se hubiera hecho. Nulo: no hay nada pendiente. */
  view(): State | null {
    if (!this.open.size) return null
    const { tx } = this, objects = new Map<string, Obj>()
    for (const [id, o] of tx.objects) {
      let was: Obj | undefined = o
      for (let all: Record<string, Job> | undefined; was && (all = promised.get(was)); ) {
        const [job] = Object.values(all)
        was = job.def.ahead!.leaves === "object" ? undefined : job.was.get(id)
      }
      if (was) objects.set(id, was)
    }
    return { objects, materials: tx.materials, scene: tx.scene }
  }

  /** Encarga una operación, si se puede y compensa. Devuelve lo que contesta: el objeto, y lo demás cuando se lea. Nulo: que se haga aquí. */
  take(def: OpDef, p: Record<string, any>, given: ReadonlySet<string>): Record<string, unknown> | null {
    this.poll()
    const { tx, open } = this
    if (!def.ahead) return null
    const { leaves, worth } = def.ahead, fresh = leaves === "object", one = leaves === "shape", keys: readonly string[] = LEAVES[leaves], was = new Map<string, Obj>()
    if (fresh ? typeof p.name !== "string" : ![p.target].flat().every((id) => tx.objects.has(id) && was.set(id, tx.objects.get(id)!))) return null
    // Lo que cuelga de otro de los que se mueven va con él: lo suyo no cambia
    if (leaves === "place") for (const [id, o] of was) for (let up = o.parent; up; up = tx.objects.get(up)?.parent ?? null) if (was.has(up)) was.delete(id)
    if (one && was.size !== 1) return null
    const [o] = was.values(), before = one ? only(promised.get(o)) : null
    if (one && !promised.has(o) && !(o.kind === "mesh" && o.mesh)) return null
    if (!worth(p, !one || isPromised(o, "mesh") ? Infinity : o.mesh!.nf) || ![...was.values()].every((x) => this.alone(x, one)) || (!open.size && !room())) return null
    if (!before && !eager && ((took.get(def.name) ?? Infinity) < (hands.length ? LEAST : LEAST_START) || (!open.size && this.wasted.has(def)))) return null
    const rev = nextRev(), id = ++count, scene = { objects: new Map(tx.objects), materials: new Map(tx.materials), scene: tx.scene }
    if (fresh) {
      const name = tx.uniqueId(p.name)
      was.set(name, newborn(name, p, tx.agent, rev))
    }
    const job: Job = { id, def, p, given: [...given], ids: [...was.keys()], agent: tx.agent, was, scene, before, whole: false, token: `adelanto ${id}`, hand: null, flag: null, answer: null, objs: null }
    job.whole = nosy.has(kindOf(job))
    open.add(job)
    this.parked.add(job)
    this.release()
    for (const [id, x] of was) {
      const old = promised.get(x) ?? {}, data = known(x)
      for (const k of keys) delete data[k as keyof Obj]
      tx.objects.set(id, this.promise({ ...data, rev, meshRev: leaves === "place" ? x.meshRev : rev } as Obj, { ...old, ...Object.fromEntries(keys.map((k) => [k, job])) }))
      tx.touched.add(id)
      tx.removed.delete(id)
    }
    tx.warnings.push(job.token)
    tx.focus(job.ids.at(-1)!)
    if (open.size > QUEUE * Math.max(1, most)) this.need([...open][0])
    // Se llena la primera vez que hace falta, y desde entonces es un objeto como otro cualquiera: el guion puede escribir en él. Su `id` puede haber cambiado de nombre
    const own: Record<string, unknown> = leaves === "place" ? {} : { id: job.ids[0] }
    let full = false
    const all = (): object => {
      if (full) return own
      const said = this.said(job), { id } = own
      delete own.id
      full = true
      return Object.assign(own, said, id === undefined ? {} : { id })
    }
    const out = new Proxy(own, {
      get: (_, k) => Reflect.get(k === "id" || typeof k === "symbol" ? own : all(), k),
      has: (_, k) => Reflect.has(all(), k),
      ownKeys: () => Reflect.ownKeys(all()),
      getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(all(), k),
    })
    late.add(out)
    return out
  }

  /** Escribe en un objeto con algo pendiente, sin esperar a lo que falta. Nulo: no hay nada pendiente, o lo que se escribe depende de ello. */
  amend(o: Obj, patch: Partial<Obj>): Obj | null {
    const all = promised.get(o)
    if (!all || !Object.keys(patch).every((k) => PLAIN.includes(k))) return null
    return this.promise({ ...known(o), ...patch } as Obj, Object.fromEntries(Object.entries(all).filter(([k]) => !(k in patch))))
  }

  /** Espera a todo lo pendiente y dice si ha ido bien. Con esto acaba un guion, vaya como vaya. */
  sound(): boolean {
    try {
      while (this.open.size) this.need([...this.open][0])
    } catch (e) {
      if (!(e instanceof Undone)) throw e
    }
    // Hay que hacerlo todo de otra manera: lo que aún no ha empezado nadie, que no se haga
    if (this.failed) for (const job of this.open) this.grab(job)
    else this.tx.warnings = this.tx.warnings.flatMap((w) => this.told.get(w) ?? [w])
    // Si no llega otro, que se vayan los hilos, aunque lo haya hecho todo este y no hayan contestado nunca
    clearTimeout(timer)
    timer = setTimeout(() => void restAhead(), REST).unref()
    return !this.failed
  }

  /** ¿Depende alguien de este objeto, o él de algo más que de sí mismo? */
  private alone(o: Obj, shape: boolean): boolean {
    if (o.clay || o.skin || o.morphs || o.motion || o.flow || o.component || o.modifiers.length || (shape && (o.uv || o.sheets)) || (!isPromised(o, "source") && o.source?.guide)) return false
    for (const id of this.tx.objects.tied) {
      const x = this.tx.objects.get(id)!
      if (x.motion || (!isPromised(x, "source") && x.source?.guide) || x.component?.reads.length) return false
    }
    for (const links of this.tx.live.values()) if (links.some((l) => l.id === o.id)) return false
    return true
  }

  /** Deja pendientes unos campos de un objeto: leerlos espera a su encargo. Copiarlo entero también es leerlos. */
  private promise(o: Obj, all: Record<string, Job>): Obj {
    if (!Object.keys(all).length) return o
    for (const [k, job] of Object.entries(all)) Object.defineProperty(o, k, { enumerable: true, configurable: true, get: () => this.need(job).get(o.id)![k as keyof Obj] })
    promised.set(o, all)
    return o
  }

  // ------------------------------------------------------------------ mandar

  /** Lo que hay que mandarle de la escena, por su orden: todo, o los suyos, los que nombra y de lo que cuelgan. */
  private sight({ scene, was, p, whole }: Job): Obj[] {
    const all = scene!.objects
    if (whole) return [...all.values()]
    const out = new Set<Obj>()
    for (const id of [...was.keys(), ...named(p)]) for (let o = all.get(id); o && !out.has(o); o = all.get(o.parent ?? "")) out.add(o)
    return [...out]
  }
  /** Lo que le falta a un encargo para poder hacerse. */
  private missing(job: Job, objs = this.sight(job)): Job[] {
    return objs.flatMap((o) => Object.values(promised.get(o) ?? {})).filter((j) => j !== job.before && !j.objs)
  }
  /** Manda los aparcados que ya tienen todo lo que necesitan. */
  private release(deep = 1): void {
    for (let sent = true; sent; ) {
      sent = false
      for (const job of this.parked) {
        const { before } = job, objs = this.sight(job), missing = this.missing(job, objs)
        const hand = missing.length ? null : before && !before.objs ? before.hand : idle(deep)
        if (!hand) continue
        this.parked.delete(job)
        this.send(job, objs, hand)
        sent = true
      }
      // Si alguien se ha quedado sin nada, que se lleve lo que otro tiene en la cola
      if (!sent && hands.some((h) => !h.jobs.size && !Atomics.load(h.gone, 0))) sent = this.unload()
    }
  }
  /** Vuelve a aparcar un encargo que espera detrás de otro que no tiene que ver, con lo que vaya detrás de él. */
  private unload(): boolean {
    for (const h of hands) for (const job of h.jobs.values()) {
      if ((job.before && !job.before.objs) || h.jobs.keys().next().value === job.id || !this.open.has(job) || !this.grab(job)) continue
      for (const next of [job, ...[...h.jobs.values()].filter((j) => j.before === job && this.grab(j))]) (next.hand = null), this.parked.add(next)
      return true
    }
    return false
  }
  private send(job: Job, objs: Obj[], hand: Hand): void {
    const { id, def, p, given, ids, agent, was, before, whole } = job, from = before && !before.objs ? before.id : 0
    const objects = new Map<string, Obj | null>(objs.map((o) => [o.id, from && o.id === ids[0] ? null : arrived(o)]))
    if (from) Atomics.store(before!.flag!, NEXT, 1)
    const doc: Scene = { now: from ? known(was.get(ids[0])!) : null, objects, materials: job.scene!.materials, scene: job.scene!.scene }
    const flag = signals(2)
    flag[TODO] = 1
    // Con lo primero que se le manda en un rato, que tire lo que ya no usa nadie
    for (const _ of hand.link.send({ id, flag, op: def.name, home: def.ahead!.home, p, given, ids, agent, from, whole, made: madeIn(), windy: windy(job.scene!.objects) }, doc, [], hand.jobs.size ? undefined : []));
    job.hand = hand
    job.flag = flag
    hand.jobs.set(id, job)
    tally.sent++
    clearTimeout(timer)
  }

  // ------------------------------------------------------------------ recoger

  /** Recoge lo que haya llegado, sin esperar. Si algo ha ido mal no sigue: lo que se hiciera desde aquí no iba a valer. */
  poll(): void {
    if (Atomics.load(bell, 0) !== seen) this.collect()
    if (this.failed) throw new Undone()
  }
  private collect(): void {
    seen = Atomics.load(bell, 0)
    for (const hand of hands)
      for (let m = receiveMessageOnPort(hand.port); m; m = receiveMessageOnPort(hand.port)) {
        const got = hand.link.receive(m.message as Wire), job = got && hand.jobs.get(got.body.id)
        if (!job) continue
        hand.jobs.delete(job.id)
        if (this.open.has(job)) this.arrive(job, got.body, got.doc as Map<string, Obj> | null)
      }
    this.release()
  }
  private arrive(job: Job, answer: Answer, objs: Map<string, Obj> | null): void {
    const { tx } = this, { ids, def } = job
    if (answer.blind || answer.orphan) {
      // Otra vez: con la escena entera, o detrás de aquel del que sale
      if (answer.blind) (nosy.add(kindOf(job)), (job.whole = true))
      job.hand = null
      this.parked.add(job)
      return
    }
    job.answer = answer
    if (answer.ms !== undefined) learn(def, answer.ms)
    if (answer.wrong !== undefined || !objs) return void (this.failed = true)
    job.objs = objs
    // Nada de lo de antes hace ya falta
    job.scene = job.before = null
    this.open.delete(job)
    this.told.set(job.token, answer.warnings!)
    for (const id of ids) {
      const now = tx.objects.get(id), all = now && promised.get(now)
      if (!all || !Object.values(all).includes(job)) continue
      // Lo que se sabía de él, con lo que se le haya cambiado mientras; lo que llega; y lo que siga pendiente de otros
      tx.objects.set(id, this.promise({ ...objs!.get(id)!, ...known(now) } as Obj, Object.fromEntries(Object.entries(all).filter(([, j]) => j !== job))))
    }
  }
  /** Hace aquí un encargo. */
  private here(job: Job): void {
    const { id, def, p, given, ids, scene, agent } = job, { doing } = this
    this.parked.delete(job)
    this.doing = id
    job.hand = null
    tally.here++
    // Lo que aún esté pendiente y se mire, se espera: los objetos son los mismos
    const tx = this.another({ ...scene!, objects: new Map(scene!.objects) }, agent)
    let done: ReturnType<typeof errand>
    soloWhile(() => Atomics.load(bell, 1) > 1)
    try {
      // Puede tocar en mitad de cualquier cosa: también de lo que pregunta un guion, que va con todos sus decimales
      done = legibly(() => errand(tx, def, p, given, ids))
    } catch (e) {
      if (!(e instanceof Undone)) this.failed = true
      throw e instanceof Undone ? e : new Undone()
    } finally {
      this.doing = doing
      soloWhile(() => false)
    }
    this.arrive(job, { id, ...done.answer }, done.objs)
    this.release()
  }
  /** Quita un encargo de donde esté, si nadie lo ha empezado. */
  private grab(job: Job): boolean {
    if (!job.hand) return this.parked.has(job)
    if (!Atomics.exchange(job.flag!, TODO, 0)) return false
    job.hand.jobs.delete(job.id)
    return true
  }
  /** Mientras se espera a un encargo, algo que hacer: ese mismo, aquel del que sale, o lo primero que esté aparcado. */
  private help(job: Job): boolean {
    let first = job
    while (first.before && !first.before.objs) first = first.before
    if (this.grab(first)) return this.here(first), true
    // Antes de meterse en otra cosa, que nadie se quede sin nada mientras tanto
    this.release(2)
    const other = [...this.parked].find((j) => j.id < this.doing && (!j.before || j.before.objs) && !this.missing(j).length)
    return !!other && (this.here(other), true)
  }
  /** Espera a que un encargo esté hecho. */
  private until(job: Job): void {
    const done = (): boolean => !!job.objs
    this.poll()
    const from = performance.now(), alone = this.open.size === 1
    if (!done()) (hangUp(), tidyMeanwhile())
    for (let since = performance.now(); !done(); ) {
      if (this.failed) throw new Undone()
      if (this.help(job)) {
        // Lo que haya tardado eso no es tiempo sin noticias
        since = performance.now()
        tidyMeanwhile()
        continue
      }
      if (Atomics.load(bell, 0) !== seen) (since = performance.now()), this.poll()
      else if (hands.some((h) => h.jobs.size && Atomics.load(h.gone, 0)) || !hands.some((h) => h.jobs.size) || performance.now() - since > LOST) this.failed = true
      else Atomics.wait(bell, 0, seen, 1000)
    }
    if (alone && job.answer?.ms && performance.now() - from > job.answer.ms * 0.7) this.wasted.add(job.def)
  }
  private need(job: Job): Map<string, Obj> {
    if (!job.objs) this.until(job)
    return job.objs!
  }
  private said(job: Job): Record<string, unknown> {
    this.need(job)
    return job.answer!.out!
  }
}

/** Lo que se sabe de un objeto nuevo antes de hacerlo. */
const newborn = (id: string, p: Record<string, any>, by: string, rev: number): Obj => ({ id, name: p.name, kind: "mesh", parent: null, visible: true, modifiers: [], by, rev, meshRev: rev }) as unknown as Obj
/** Hace una operación en una escena aparte, y comprueba que solo ha mirado y cambiado lo suyo. */
export function errand(tx: Tx, def: OpDef, p: Record<string, any>, given: readonly string[], ids: readonly string[]): { answer: Omit<Answer, "id">; objs: Map<string, Obj> | null } {
  const t = performance.now(), { leaves } = def.ahead!, fresh = leaves === "object", was = ids.map((x) => (fresh ? newborn(x, p, tx.agent, 0) : tx.objects.get(x)!))
  // Cómo se llama lo nuevo se decidió al encargarlo
  if (fresh) tx.uniqueId = () => ids[0]
  const { out: told, looks } = watching(() => def.run(tx, p, new Set(given))), out = (told ?? {}) as Record<string, unknown>
  if (tx.touched.size !== ids.length || !ids.every((x) => tx.touched.has(x)) || tx.removed.size || tx.materialsTouched.size || tx.sceneTouched) return { answer: { wrong: "no ha cambiado justo lo suyo" }, objs: null }
  // Aquí, y no donde llega: lo que no ha cambiado es lo mismo, y no una copia
  const objs = new Map(ids.map((x) => [x, tx.objects.get(x)!]))
  if (!was.every((o) => sameBut(LEAVES[leaves], o, objs.get(o.id)!))) return { answer: { wrong: "ha cambiado algo de lo suyo que no deja pendiente" }, objs: null }
  // Lo que mira fuera del documento tiene que verlo quien recuerda el guion (core/redo.ts)
  if (looks()?.length !== 0) return { answer: { wrong: "ha mirado fuera del documento" }, objs: null }
  return { answer: { out: Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)), warnings: tx.warnings, ms: performance.now() - t }, objs }
}

/** El encargo del que está pendiente un objeto, si es uno solo y trae su forma. */
const only = (all: Record<string, Job> | undefined): Job | null => { const jobs = new Set(Object.values(all ?? {})), [one] = jobs; return jobs.size === 1 && one.def.ahead!.leaves !== "place" ? one : null }
/** De un objeto, lo que se sabe sin esperar. */
const known = (o: Obj): Partial<Obj> => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(o)).filter(([, d]) => !d.get).map(([k, d]) => [k, d.value]))
/** Un objeto con todo lo que tenía pendiente, que ya ha llegado. */
const arrived = (o: Obj): Obj => {
  const all = promised.get(o)
  return all ? ({ ...known(o), ...Object.fromEntries(Object.entries(all).flatMap(([k, j]) => { const from = j.objs!.get(o.id)!; return k in from ? [[k, from[k as keyof Obj]]] : [] })) } as Obj) : o
}
/** Los textos que hay en unos parámetros: entre ellos, los objetos que nombran. */
const named = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" && !ArrayBuffer.isView(v) && typeof (v as unknown[])[0] !== "number" ? Object.values(v).flatMap(named) : [])
/** ¿Solo han cambiado esos campos? Lo pequeño puede ser otro que diga lo mismo. */
function sameBut(keys: readonly string[], was: Obj, now: Obj): boolean {
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (keys.includes(k) || k === "rev" || k === "meshRev" || isPromised(was, k as keyof Obj)) continue
    const a = was[k as keyof Obj], b = now[k as keyof Obj]
    if (a !== b && !(a && b && typeof a === "object" && !("lists" in a) && JSON.stringify(a) === JSON.stringify(b))) return false
  }
  return true
}
