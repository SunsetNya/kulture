// La conversación entre dos hilos del motor, vista desde uno de ellos. Un mensaje lleva datos sueltos, que se copian, y cosas del
// documento, que van por el espejo (mirror.ts). Además, sin que nadie lo pida, los dos siguen la misma cuenta de versiones y
// comparten las fotos que lee cualquiera y lo que cuesta calcular: están en memoria compartida.

import { type News, hearNews, newsAfter, newsHere, openCommon } from "../core/common.ts"
import { adopt, lastRev, revsAfter } from "../core/ident.ts"
import { isShared } from "../core/shared.ts"
import { type ReadyPhoto, adoptPhotos, photosAfter, photosHere } from "../tex/photos.ts"
import { type Block, type Def, type List, Mirror, type Packet, toBlock } from "./mirror.ts"

type Port = { postMessage(message: unknown, transfer: ArrayBuffer[]): void }
/** Lo que cruza: listas largas y cosas que van por delante o, con `body`, el mensaje. */
export type Wire = { lists: Block[]; defs?: Def[]; drop?: number[]; body?: unknown; doc?: Packet; rev?: number; photos?: ReadyPhoto[]; news?: News }

/** Cuántos números se copian de una vez: son una o dos milésimas. */
const PIECE = 500_000
/** Y cuántas cosas: mientras este hilo escribe unas, el otro va abriendo las de antes, y ninguno de los dos se queda parado. */
const MANY = 600

export class Link<Out, In> {
  private port: Port
  private mirror = new Mirror()
  /** Hasta qué foto tiene el otro lado. */
  private photos = 0
  /** Y hasta dónde de lo calculado (core/common.ts). */
  private news = 0
  /** false si un mensaje se quedó a medias: ya no se sabe qué tiene el otro lado, y hay que cortar. */
  whole = true
  constructor(port: Port) {
    this.port = port
    openCommon()
  }

  /**
   * Manda un mensaje por trozos: entre uno y otro se puede atender a los demás, pero no mandar otra cosa por aquí. `ahead`: que vaya saliendo según se
   * empaqueta, sin parar; es para quien no tiene a nadie más a quien atender.
   */
  *send(body: Out, doc?: unknown, transfer: ArrayBuffer[] = [], using?: unknown[], ahead = false): Generator<void, void> {
    const send = (lists: [number, List][], defs: Def[], drop?: number[]): void => {
      const moved: ArrayBuffer[] = []
      this.port.postMessage({ lists: lists.map((l) => toBlock(l, moved)), defs, ...(drop ? { drop } : {}) } satisfies Wire, moved)
    }
    // Si algo no puede cruzar falla aquí, con todo como estaba
    const { lists, packet } = this.mirror.pack(doc, using, ahead ? { every: MANY, send } : undefined)
    this.whole = false
    let blocks: Block[] = [], moved: ArrayBuffer[] = [], size = 0
    for (const one of lists) {
      blocks.push(toBlock(one, moved))
      if ((size += lengthOf(one[1])) < PIECE) continue
      this.port.postMessage({ lists: blocks } satisfies Wire, moved)
      blocks = []
      moved = []
      size = 0
      yield
    }
    const { defs } = packet
    let at = 0
    for (; defs.length - at > MANY; at += MANY) {
      this.port.postMessage({ lists: blocks, defs: defs.slice(at, at + MANY) } satisfies Wire, moved)
      blocks = []
      moved = []
      yield
    }
    const wire: Wire = { lists: blocks, body, doc: at ? { ...packet, defs: defs.slice(at) } : packet, rev: lastRev(), photos: photosAfter(this.photos), news: newsAfter(this.news) }
    this.photos = photosHere()
    this.news = newsHere()
    try {
      this.port.postMessage(wire, [...moved, ...transfer])
    } catch (e) {
      // Un guion puede devolver una función, que no cruza: se quita, como en JSON
      if ((e as Error).name !== "DataCloneError") throw e
      this.port.postMessage({ ...wire, body: bare(body) }, [...moved, ...transfer])
    }
    this.whole = true
  }

  /** Lo que llega. Nada, si son listas que iban por delante. */
  receive(m: Wire): { body: In; doc: any } | null {
    this.mirror.receive(m.lists)
    if (m.defs) this.mirror.learn(m.defs)
    if (m.drop) this.mirror.forget(m.drop)
    if (!m.doc) return null
    revsAfter(m.rev!)
    // Las que manda el otro lado no hay que devolvérselas
    const even = this.photos === photosHere(), level = this.news === newsHere()
    adoptPhotos(m.photos!)
    if (even) this.photos = photosHere()
    this.mirror.letGo(m.news!.gone)
    hearNews(m.news!, adopt)
    if (level) this.news = newsHere()
    return { body: m.body as In, doc: this.mirror.open(m.doc) }
  }
}

const lengthOf = (v: List): number => (Array.isArray(v) ? v.length : isShared(v) ? 0 : v.byteLength >> 3)

function bare(v: unknown): unknown {
  if (typeof v === "function" || typeof v === "symbol") return undefined
  if (v === null || typeof v !== "object" || ArrayBuffer.isView(v)) return v
  return Array.isArray(v) ? v.map(bare) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bare(x)]))
}
