// Lo que se puede encargar a otro hilo. Cada encargo recibe un motor prestado, unos datos y lo que lleva del documento. Devuelve
// un valor, que se copia, y aparte lo que haya hecho del documento, que cruza por el espejo. `say` cuenta algo antes de acabar.

import { Document, type Head, type Obj, type State, isShown } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import type { Gaze } from "../core/gaze.ts"
import { passing } from "../core/common.ts"
import { gid, lastRev } from "../core/ident.ts"
import type { Held } from "../core/team.ts"
import { type DoRequest, type Kulture, type Mark, type Picture, type Records, type Trial, pictureOf, wantsPicture } from "../engine.ts"
import { loadProjectSoon, saveProjectSoon } from "../io/files.ts"
import { recovered } from "../io/journal.ts"
import { ready } from "../render/ready.ts"
import { bakeInput } from "../tex/baker.ts"

export type Say = (value: unknown, doc?: unknown) => void
export type Outcome = { value?: unknown; doc?: unknown; transfer?: ArrayBuffer[] }
/** El documento tal como estaba al pedirlo: su estado va aparte. */
export type Lent = { head: Head; marks: [string, Mark][] }

function lend(k: Kulture, { head, marks }: Lent, state: State): number {
  k.doc = Document.lent(head, state)
  k.marks = new Map(marks)
  return lastRev()
}
/** Lo que se ve de una escena: lo que hay que tener triangulado para dibujarla. */
const shown = (s: State): Obj[] => [...s.objects.values()].filter((o) => isShown(s, o))
/** Lo que se ha calculado para hornear cada pieza y aún no se ha soltado. */
const leaving = new Map<number, (() => void)[]>()

/** Las comparaciones que se han hecho desde entonces. */
const learnt = (k: Kulture, since: number): [string, Mark][] => [...k.marks].filter(([, m]) => m.stamp > since)

/** Unos bytes que cambian de hilo sin copiarse otra vez. */
function handOver(b: Buffer): { bytes: Uint8Array; transfer: ArrayBuffer[] } {
  const bytes = new Uint8Array(b)
  return { bytes, transfer: [bytes.buffer] }
}
function framed({ png, ...rest }: Picture, more: Record<string, unknown>): Outcome {
  const { bytes, transfer } = handOver(png)
  return { value: { ...rest, ...more, png: bytes }, transfer }
}

/**
 * Lo justo de un estado para dibujar unos objetos: ellos, de lo que cuelgan y los materiales. A mitad de un lote, las listas del
 * estado son las de trabajo y aún van a cambiar: se manda una copia, porque lo que ya ha cruzado no se vuelve a mandar.
 */
function sketch(state: State, objects: { id: string }[], textures: Records["textures"]): State {
  const some = new Map<string, Obj>()
  for (const id of [...objects.map((o) => o.id), ...textures.map(([, of]) => of)])
    for (let o = state.objects.get(id); o && !some.has(o.id); o = o.parent ? state.objects.get(o.parent) : undefined) some.set(o.id, o)
  return { ...state, objects: some, materials: new Map(state.materials) }
}

export const CHORES: Record<string, (k: Kulture, data: any, doc: any, say: Say) => Outcome | Promise<Outcome>> = {
  /** Cuenta cada operación según la hace. Si se pide una imagen, antes cuenta cómo queda todo: otro puede ir trabajando ya. */
  async do(k, { req, agent, watched, claims, trial, ...lent }: { req: DoRequest; agent: string; watched: boolean; claims: Held[]; trial?: Trial } & Lent, { state }: { state: State }, say) {
    const since = lend(k, lent, state)
    k.claims.borrow(claims)
    k.trials = new Map(trial ? [[agent, trial]] : [])
    const { change, ...plan } = k.plan(req, agent, (e, now) => {
      const { event, textures } = k.recorded(e, now, watched)
      say({ event, textures }, watched && Array.isArray(event.objects) ? sketch(now, event.objects, textures) : null)
    })
    const made = { value: { plan: { ...plan, change: change && { ...change, state: null } }, marks: learnt(k, since) }, doc: change?.state }
    if (!wantsPicture(req, plan.answer)) return made
    say(made.value, made.doc)
    if (change) k.doc.state = change.state
    await ready(k.doc.state, shown(k.doc.state), { trees: false, means: false, edges: k.sighted(pictureOf(req)) })
    try {
      return framed(k.picture(pictureOf(req)), { marks: learnt(k, since) })
    } catch (e) {
      if (!(e instanceof KultureError)) throw e
      return { value: { error: e.toJSON() } }
    }
  },
  async look(k, { req, ...lent }: { req: Record<string, any> } & Lent, { state }: { state: State }) {
    const since = lend(k, lent, state)
    await ready(state, shown(state), { trees: false, means: false, edges: k.sighted(req) })
    const p = k.picture(req)
    return framed(p, { marks: learnt(k, since) })
  },
  ask(k, { q, ...lent }: { q: Record<string, unknown> } & Lent, { state }: { state: State }) {
    const since = lend(k, lent, state), answer = k.answer(q)
    return { value: { answer, marks: learnt(k, since) } }
  },
  /** Guardar y exportar. */
  async io(k, { req, ...lent }: { req: Record<string, any> } & Lent, { state }: { state: State }) {
    lend(k, lent, state)
    const value = await k.io(req, undefined, saveProjectSoon)
    if (req.action === "export") await k.forgetBakes()
    return { value }
  },
  /** Las imágenes de una captura. Lo que cambia en el documento lo hace luego el hilo principal: aquí se perdería. */
  capture(k, { req, ...lent }: { req: Record<string, any> } & Lent, { state }: { state: State }) {
    lend(k, lent, state)
    return { value: k.captureImages(req) }
  },
  async open(_k, { file }: { file: string }) {
    const doc = await loadProjectSoon(file)
    return { value: { name: doc.name, label: doc.history[doc.cursor].label }, doc: doc.state }
  },

  recover(_k, { dir, step }: { dir: string; step?: number }) {
    const doc = recovered(dir, step)
    return { value: { name: doc.name, label: doc.history[doc.cursor].label }, doc: doc.state }
  },

  // ---------------- para el visor
  records: (k, _data, { state }: { state: State }) => ({ value: k.records(state) }),
  dress: (k, _data, { state }: { state: State }) => ({ value: k.dress(state) }),
  async project(k, { file }: { file: string }) {
    const doc = await loadProjectSoon(file)
    return { value: { name: doc.name, records: k.records(doc.state) }, doc: doc.state }
  },
  buffer(k, { kind, id, rev, clip, fps }: { kind: "geometry" | "edges" | "uv" | "skin" | "air" | "flow" | "clip"; id: string; rev: number; clip: string; fps: number }, at) {
    const b = kind === "clip" ? k.clipBuffer(id, rev, clip, fps, at) : k[`${kind}Buffer`](id, rev, at.o)
    if (!b) return { value: null }
    const { bytes, transfer } = handOver(b)
    return { value: bytes, transfer }
  },
  /** Toda la escena fotograma a fotograma: puede tardar un par de segundos. */
  /** Lo que suena en la escena, para oírla en el visor. */
  hear(k, _data: object, { state }: { state: State }) {
    const b = k.filmSound(state)
    if (!b) return { value: null }
    const { bytes, transfer } = handOver(b)
    return { value: bytes, transfer }
  },
  film(k, { fps }: { fps: number }, { state }: { state: State }) {
    const b = k.filmBuffer(state, fps)
    if (!b) return { value: null }
    const { bytes, transfer } = handOver(b)
    return { value: bytes, transfer }
  },
  /** Con qué hornear una textura. Se pide primero pequeña y luego entera (`last`): entonces se suelta lo que se haya calculado solo para ella. */
  bake(_k, { size, last }: { size: number; last: boolean }, { state, obj }) {
    const [value, leave] = passing(() => bakeInput(state, obj, size)), key = gid(obj)
    leaving.set(key, [...(leaving.get(key) ?? []), leave])
    for (const [k, all] of leaving) {
      if (k !== key && leaving.size <= 8) continue
      if (k === key && !last) continue
      all.forEach((f) => f())
      leaving.delete(k)
    }
    return { value }
  },

  // ---------------- en el hilo del render
  async render(k, { req, ...lent }: { req: Record<string, any> } & Lent, { state }: { state: State }) {
    const since = lend(k, lent, state), answer = await k.render(req)
    return { value: { answer, marks: learnt(k, since) } }
  },
  /** Lo que ve la persona, con la luz de verdad: los puntos, tal cual. */
  async live(k, { gaze, ...lent }: { gaze: Gaze } & Lent, { state }: { state: State }) {
    lend(k, lent, state)
    const shot = await k.live(gaze)
    return { value: shot, ...(shot ? { transfer: [shot.rgba.buffer as ArrayBuffer] } : {}) }
  },
  image: (k, { job }: { job?: string }) => ({ value: k.renderImage(job) }),
  async warmUp(k) {
    await k.warmUp()
    return {}
  },
  /** Un rato sin trabajo. Contesta si de verdad no hay nada en marcha. */
  rest: (k) => ({ value: k.rest() }),
  async close(k) {
    await k.close()
    return {}
  },
}

/** Lo que un motor prestado cuenta por su cuenta, y por dónde va su último render. Lo demás lo cuenta el principal. */
export type Overheard = { event: Record<string, any>; render: Kulture["lastRender"] }
export const overhear = (k: Kulture, tell: (o: Overheard) => void): (() => void) =>
  k.on((e) => {
    if (e.type === "file" || e.type === "render") tell({ event: e, render: k.lastRender })
  })
