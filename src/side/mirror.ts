// El mismo documento en dos hilos. Un estado no cambia nunca: cada cambio hace otro, que comparte con el anterior casi todo. Así
// que al otro hilo solo hay que mandarle lo que aún no tiene. Cada cosa (un objeto, una malla, una lista) viaja una vez, con su
// número (core/ident.ts), y desde entonces va solo el número, en los dos sentidos. Lo que aquí era lo mismo allí también lo es:
// las cachés de cada hilo, que se guían por la identidad, valen de un encargo para otro.
//
// Hay un espejo a cada lado, y los dos saben lo mismo cuando nadie está hablando. Las listas grandes del documento están en memoria
// compartida (core/shared.ts): de ellas cruza solo dónde están. Las demás listas largas van delante y sueltas, para que copiarlas no
// pare a nadie: quien las manda las reparte en varios mensajes.

import { clear } from "../core/attic.ts"
import { forgetOf } from "../core/common.ts"
import { adopt, crosses, gid } from "../core/ident.ts"
import type { Source } from "../core/doc.ts"
import { isShared, met } from "../core/shared.ts"
import { type Tight, isTight, putTight, tightOf } from "../core/tight.ts"
import { PolyMesh } from "../mesh/mesh.ts"

/** Un valor en camino: lo sencillo, tal cual; lo pequeño que nadie mira por separado (un sitio, el giro de un hueso), dentro de `v`; lo demás, su número dentro de una lista de uno. */
type Ref = unknown
/** `n`: algo que cruza entero, tal cual. `s`: con qué se hizo una malla, con sus medidas apretadas. Lo demás, por partes: malla, lista, objeto suelto o Map. */
export type Def = [id: number, kind: "n", value: object] | [id: number, kind: "s", rest: object, tight: Tight, guide: Ref] | [id: number, kind: "m" | "a", items: Ref[]] | [id: number, kind: "o" | "M", keys: string[], items: Ref[]]
export type Packet = { defs: Def[]; root: Ref; drop?: number[] }
export type List = number[] | ArrayBufferView
/** Una lista larga hecha bloque de memoria. `plain`: al llegar vuelve a ser una lista corriente. */
export type Block = [id: number, list: ArrayBufferView, plain: boolean]

/** Algo del documento que no se sabe mandar a otro hilo: quien lo pide lo hace en el suyo. */
export class Stuck extends Error {
  constructor(what: string) {
    super(`No se puede mandar a otro hilo: ${what}.`)
  }
}

/** Hasta aquí, una lista de números va con lo demás. */
const SHORT = 32
/** Lo que ha cruzado entero: por dentro no hay nada con número propio. */
const entire = new WeakSet<object>()

export class Mirror {
  private kept = new Map<number, object>()
  /** Lo que pesa todo lo que se ha cruzado, en números, y lo que pesaba lo que se usa la última vez que se limpió. */
  private weight = 0
  private live = 0
  get size(): number {
    return this.kept.size
  }

  /**
   * Lo que el otro lado aún no tiene de `root`: sus listas largas, por copiar (`toBlock`), y el paquete con lo demás, que va
   * detrás. Con `ahead`, sale por ahí de tantas en tantas cosas según se hace. `using`: lo que se sigue usando; con él se tira lo de estados viejos cuando pesa un tercio de lo vivo. Eso lo hace solo un lado.
   */
  pack(root: unknown, using?: unknown[], ahead?: { every: number; send: (lists: [number, List][], defs: Def[], drop?: number[]) => void }): { lists: [number, List][]; packet: Packet } {
    let lists: [number, List][] = [], defs: Def[] = []
    const fresh: number[] = []
    let sent = false
    // Aparte: mientras se prepara una cosa, las de dentro han podido llevarse la lista
    const put = (d: Def): void => void defs.push(d)
    const ref = (v: unknown): Ref => {
      if (v === null || typeof v !== "object") {
        if (typeof v === "function" || typeof v === "symbol") throw new Stuck(typeof v)
        return v
      }
      if (isRow(v) || isTurn(v)) return { v }
      const id = gid(v)
      if (this.kept.has(id)) return [id]
      this.know(id, v)
      fresh.push(id)
      // Primero lo de dentro: cuando una cosa llega, lo que lleva ya está
      if (isPoints(v)) (entire.add(v), put([id, "n", v]))
      else if (ArrayBuffer.isView(v)) lists.push([id, v])
      else if (Array.isArray(v)) {
        if (!isNumbers(v)) put([id, "a", v.map(ref)])
        else if (v.length < SHORT) put([id, "n", v])
        else lists.push([id, v])
      } else if (v instanceof PolyMesh) put([id, "m", [v.P, v.FO, v.FV, v.FR, v.FM, v.regions, v.soft].map(ref)])
      else if (v instanceof Map) put([id, "M", [...v.keys()], [...v.values()].map(ref)])
      else {
        const proto = Object.getPrototypeOf(v)
        if (proto !== Object.prototype && proto !== null) throw new Stuck(v.constructor?.name)
        // Las medidas con las que se hizo una malla son miles de números y casi nadie los mira
        const tight = "op" in v && "hold" in v && "params" in v ? tightOf(v as Source) : null
        if (tight) {
          const { params: _, guide, ...rest } = Object.getOwnPropertyDescriptors(v) as Record<string, PropertyDescriptor>
          put([id, "s", Object.fromEntries(Object.entries(rest).map(([k, d]) => [k, d.value])), tight, ref(guide?.value)])
        } else put([id, "o", Object.keys(v), Object.values(v).map(ref)])
      }
      if (ahead && defs.length >= ahead.every) {
        ahead.send(lists, defs)
        sent = true
        lists = []
        defs = []
      }
      return [id]
    }
    try {
      const at = ref(root), packet: Packet = { defs, root: at }
      if (using && this.weight > 1.3 * this.live + 1e6) packet.drop = this.sweep([root, ...using])
      return { lists, packet }
    } catch (e) {
      // Nada de esto llegará, y lo que haya salido se tira: el otro lado se queda como estaba
      for (const id of fresh) this.kept.delete(id)
      if (sent) ahead!.send([], [], fresh)
      throw e
    }
  }

  /** Las listas que llegan por delante. */
  receive(blocks: Block[]): void {
    for (const [id, list, plain] of blocks) {
      if (isShared(list)) met(list.byteLength)
      this.meet(id, plain ? toPlain(list as Float64Array) : list)
    }
  }

  /** Lo que venía en el paquete. */
  open({ defs, root, drop }: Packet): unknown {
    this.learn(defs)
    const out = this.get(root)
    if (drop) this.forget(drop)
    return out
  }
  /** Ya no lo usa nadie. */
  forget(ids: readonly number[]): void {
    for (const id of ids) this.kept.delete(id)
  }

  private get = (r: Ref): unknown => {
    if (r === null || typeof r !== "object") return r
    if (!Array.isArray(r)) return (r as { v: unknown }).v
    const v = this.kept.get(r[0] as number)
    if (!v) throw new Error(`Falta la cosa ${r[0]} en este hilo.`)
    return v
  }
  /** Cosas que llegan por delante, cada una después de las que lleva dentro. */
  learn(defs: Def[]): void {
    const { get } = this
    for (const d of defs) {
      let v: object
      if (d[1] === "n") entire.add((v = d[2]))
      else if (d[1] === "s") {
        const guide = get(d[4])
        v = putTight({ ...d[2], params: null, ...(guide ? { guide } : {}) }, d[3])
      } else if (d[1] === "a") v = d[2].map(get)
      else if (d[1] === "m") v = new PolyMesh(...(d[2].map(get) as ConstructorParameters<typeof PolyMesh>))
      else if (d[1] === "M") v = new Map((d[2] as string[]).map((k, i) => [k, get(d[3]![i])]))
      else {
        const out: Record<string, unknown> = (v = {}), keys = d[2] as string[]
        for (let i = 0; i < keys.length; i++) out[keys[i]] = get(d[3]![i])
      }
      this.meet(d[0], v)
    }
  }

  /** De unas cosas que ya no se usan, lo que se haya calculado aquí. */
  letGo(ids: readonly number[]): void {
    for (const id of ids) {
      const v = this.kept.get(id)
      if (v) clear(v)
    }
  }

  private meet(id: number, v: object): void {
    adopt(v, id)
    this.know(id, v)
  }
  private know(id: number, v: object): void {
    crosses(v)
    this.kept.set(id, v)
    this.weight += weigh(v)
  }

  /** Olvida lo que ya no cuelga de nada que se use, y dice qué números son. */
  private sweep(roots: unknown[]): number[] {
    const used = new Set<object>()
    this.live = 0
    const walk = (v: unknown): void => {
      if (v === null || typeof v !== "object" || used.has(v)) return
      used.add(v)
      this.live += weigh(v)
      if (ArrayBuffer.isView(v) || entire.has(v)) return
      if (isTight(v)) return walk((v as Source).guide)
      if (Array.isArray(v)) { if (typeof v[0] !== "number") v.forEach(walk) }
      else if (v instanceof PolyMesh) [...v.lists(), v.regions].forEach(walk)
      else (v instanceof Map ? [...v.values()] : Object.values(v)).forEach(walk)
    }
    roots.forEach(walk)
    const drop: number[] = []
    for (const [id, v] of this.kept) if (!used.has(v)) (drop.push(id), this.kept.delete(id))
    this.weight = this.live
    forgetOf(drop)
    return drop
  }
}

const weigh = (v: object): number => 16 + (Array.isArray(v) || ArrayBuffer.isView(v) ? (v as ArrayLike<unknown> & object).length : v instanceof Map ? 2 * v.size : 0)
/** ¿Es una lista de números? De una larga se mira el principio, y el resto al copiarla (`toBlock`): recorrerla dos veces se nota. */
const isNumbers = (v: unknown[]): v is number[] => {
  for (let i = Math.min(v.length, SHORT) - 1; i >= 0; i--) if (typeof v[i] !== "number") return false
  return v.length > 0
}

const isSimple = (v: unknown): boolean => v === null || (typeof v !== "object" && typeof v !== "function" && typeof v !== "symbol")
/** Una lista corta de valores sueltos: un sitio, un tamaño, unos nombres. */
const isRow = (v: unknown): boolean => Array.isArray(v) && v.length < SHORT && v.every(isSimple)
/**
 * El giro de un hueso en una clave: hay doce mil en un personaje animado. Estas dos cosas cruzan cada vez que cruza quien las lleva: cuesta menos que
 * ponerles número y buscarlas. Lo demás no: hay quien mira si un material o una foto son los mismos de antes.
 */
const isTurn = (v: object): boolean => "q" in v && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every(isRow)
/** Una lista de puntos: cada uno, unos pocos números. */
function isPoints(v: object): boolean {
  if (!Array.isArray(v) || !v.length) return false
  for (const p of v) if (!Array.isArray(p) || p.length > 16 || !isNumbers(p)) return false
  return true
}

/** Una lista larga, copiada en memoria que después cambia de hilo sin volver a copiarse: queda apuntada en `transfer`. */
export function toBlock([id, v]: [number, List], transfer: ArrayBuffer[]): Block {
  if (!Array.isArray(v)) {
    // La memoria compartida ya está en todos los hilos: basta con decir cuál es
    if (isShared(v)) return [id, v, false]
    // Un Buffer de Node puede ser un trozo de otro mayor: se copia lo suyo y nada más
    const own = v instanceof Uint8Array ? new Uint8Array(v) : new (v.constructor as new (a: ArrayBufferView) => Float32Array<ArrayBuffer>)(v)
    transfer.push(own.buffer)
    return [id, own, false]
  }
  // En enteros, si lo son todos (los índices de las caras): la mitad de memoria. El cero negativo no lo es
  const n = v.length, whole = new Int32Array(n)
  let i = 0
  for (; i < n; i++) {
    const x = v[i]
    whole[i] = x
    if (whole[i] !== x || (x === 0 && 1 / x < 0)) break
  }
  if (i < n) {
    const real = new Float64Array(n)
    for (let j = 0; j < n; j++) {
      const x = v[j]
      if (typeof x !== "number") throw new Stuck("una lista larga que mezcla números y otras cosas")
      real[j] = x
    }
    transfer.push(real.buffer)
    return [id, real, true]
  }
  transfer.push(whole.buffer)
  return [id, whole, true]
}
/** Con un bucle: Array.from tarda ocho veces más. */
function toPlain(b: Int32Array | Float64Array): number[] {
  const n = b.length
  // Pasado este tamaño, una lista que nace entera es una tabla, mucho más lenta
  if (n > 3e7) {
    const out: number[] = []
    for (let i = 0; i < n; i++) out.push(b[i])
    return out
  }
  const out = new Array<number>(n)
  for (let i = 0; i < n; i++) out[i] = b[i]
  return out
}
