// Un hilo que adelanta trabajo de un guion (ahead.ts): le llega una operación con el objeto que cambia y devuelve cómo queda. No tiene motor: carga solo el archivo
// de cada operación que le piden, que es la mitad de memoria y de espera.

import "../mesh/manifold.ts"
import type { MessagePort } from "node:worker_threads"
import type { Obj } from "../core/doc.ts"
import { keepMadeIn } from "../core/made.ts"
import { tidy, tidyMeanwhile } from "../core/manners.ts"
import { rest } from "../core/rest.ts"
import { Tx, getOp } from "../core/ops.ts"
import { inShared } from "../core/share.ts"
import { frugal } from "../core/shared.ts"
import { attend, given as data } from "../core/threads.ts"
import { type Answer, type Errand, NEXT, type Scene, TODO, errand } from "./ahead.ts"
import { Link, type Wire } from "./link.ts"
import { keepLess, soloWhile } from "./pool.ts"

const { port, bell, gone } = data<{ port: MessagePort; bell: Int32Array; gone: Int32Array }>(), link = new Link<Answer, Errand>(port)
frugal()
keepLess()
// Con varios trabajando a la vez cada uno hace lo suyo: repartirlo cuesta más de lo que da. El que se queda solo sí llama al corro
soloWhile(() => Atomics.load(bell, 1) > 1)
/** Lo que se ha quedado para el encargo que viene detrás, por su número. */
const made = new Map<number, Obj>()
const ring = (): void => {
  Atomics.add(bell, 0, 1)
  Atomics.notify(bell, 0)
}
process.on("exit", () => {
  Atomics.store(gone, 0, 1)
  ring()
})

/** Ha mirado algo que no se le ha mandado. */
class Blind extends Error {}
/** Unos pocos objetos de la escena. Preguntar por otro, o por cuáles hay, no se puede contestar. */
class Few extends Map<string, Obj> {
  readonly puts: string[] = []
  readonly born: string[] = []
  readonly tied = new Set<string>()
  /** No hay ninguna fuerza entre lo que falta: no hace falta verlo para saberlo. */
  readonly calm: boolean
  constructor(from: ReadonlyMap<string, Obj>, calm: boolean) {
    super()
    this.calm = calm
    for (const [id, o] of from) super.set(id, o)
  }
  private look(): never {
    throw new Blind()
  }
  override get(id: string): Obj {
    return super.get(id) ?? this.look()
  }
  override has(id: string): boolean {
    return super.has(id) || this.look()
  }
  override get size(): number {
    return this.look()
  }
  override keys(): never {
    return this.look()
  }
  override values(): never {
    return this.look()
  }
  override entries(): never {
    return this.look()
  }
  override forEach(): never {
    return this.look()
  }
  override [Symbol.iterator](): never {
    return this.look()
  }
}

function work({ id, op, p, given, ids, agent, from, whole, windy }: Errand, { now, objects: some, materials, scene }: Scene): { answer: Answer; objs?: Map<string, Obj> } {
  if (from) {
    const base = made.get(from)
    if (!base) return { answer: { id, orphan: true } }
    // En su sitio: el orden de la escena cuenta
    some.set(ids[0], { ...base, ...now } as Obj)
  }
  const objects = some as Map<string, Obj>, tx = new Tx({ objects, materials, scene }, agent)
  if (!whole) tx.objects = new Few(objects, !windy) as unknown as Tx["objects"]
  try {
    const def = getOp(op), { answer, objs } = errand(tx, def, p, given, ids)
    made.delete(from)
    // De lo que solo cambia de sitio, la forma es la que llegó: no hay que copiarla
    return { answer: { id, ...answer }, ...(objs ? { objs: def.ahead!.leaves === "place" ? objs : new Map([...objs].map(([k, o]) => [k, inShared(o)])) } : {}) }
  } catch (e) {
    // El objeto del que sale se queda: se lo van a pedir otra vez
    if (e instanceof Blind) return { answer: { id, blind: true } }
    return { answer: { id, wrong: (e as Error).message } }
  }
}

/** Sin nada detrás, suelta lo que ha usado: puede que no le llegue nada más, y el guion sigue necesitando la memoria. */
let nap: ReturnType<typeof setTimeout> | undefined
/** De uno en uno y por orden, aunque cargar una operación haga esperar. */
let turn: Promise<void> = Promise.resolve()
attend((m: Wire) => (turn = turn.then(() => serve(m))))
async function serve(m: Wire): Promise<void> {
  clearTimeout(nap)
  const got = link.receive(m)
  if (!got) return
  const { body, doc } = got
  keepMadeIn(body.made)
  await import(body.home)
  // Puede que quien lo encargó se haya cansado de esperar y lo esté haciendo él
  if (!Atomics.exchange(body.flag, TODO, 0)) return void made.delete(body.from)
  Atomics.add(bell, 1, 1)
  const { answer, objs } = work(body, doc as Scene)
  Atomics.sub(bell, 1, 1)
  // Ya hay otro encargo que sale de este
  if (objs && Atomics.load(body.flag, NEXT)) made.set(body.id, objs.get(body.ids[0])!)
  for (const _ of link.send(answer, objs ?? null, [], undefined, true));
  ring()
  tidyMeanwhile(20e6)
  nap = setTimeout(() => (made.clear(), rest(), tidy()), 20)
}
