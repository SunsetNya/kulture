// El horneador del motor: prepara los datos de un objeto, los manda al hilo de horneado y guarda
// el resultado. Los mapas ocupan megas, así que la caché tiene un tope en bytes y suelta lo más antiguo.
// Un mismo objeto duplicado comparte horneado: la clave no lleva su id, solo lo que decide su aspecto.

import type { Worker } from "node:worker_threads"
import { availableParallelism } from "node:os"
import { type State, type Obj, isShown, textureMesh, textureTriangles, worldMatrix } from "../core/doc.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { modsKey } from "../core/modifiers.ts"
import { MANY } from "../core/families.ts"
import { atlasOf } from "./atlas.ts"
import type { BakeInput } from "./bake.ts"
import { gid } from "../core/ident.ts"
import { dismiss, hire } from "../core/threads.ts"
import { ownTone, prepareTexture, texKey, isTextured, slotMaterials } from "./prepare.ts"
import type { BakeResult, BakeMap } from "./types.ts"
import { lazily } from "../core/lazy.ts"

const bakeLater = lazily(import.meta.url)<typeof import("./bake.ts")>("./bake.ts")

/** Lo horneado que se guarda: el visor pide los mapas de una textura casi a la vez, y después ya los tiene él. */
const CACHE_BYTES = 32e6
/** Tamaños de imagen: el pequeño llega enseguida; el grande depende de cuánto ocupa el objeto en la escena. */
export const LOW_SIZE = 256
const SIZES = [256, 512, 1024, 2048, 4096]

/** Lo que el visor necesita saber de las texturas de un objeto (sin hornear nada todavía). */
export function textureInfo(state: State, o: Obj): { key: string; maps: BakeMap[] } | null {
  const key = texKey(state, o)
  return key ? { key, maps: bakeLater().mapsFor(slotMaterials(state, o)) } : null
}

const areas = new WeakMap<object, number>()
/** Las caras que se miran para saber cuánto ocupa una malla: de una de un millón, unas pocas repartidas por igual dan lo mismo. */
const ENOUGH = 20_000
/** La superficie de una malla, para elegir tamaño de imagen: no hace falta clavarla. Va por caras, sin cortarlas en triángulos. */
function areaOf(m: PolyMesh): number {
  if (m.nf <= ENOUGH) return m.area()
  // De dos en dos, o por filas, una malla ordenada engañaría: se salta de una a otra por la razón áurea, que no se repite
  let a = 0
  for (let i = 0; i < ENOUGH; i++) a += m.faceArea(Math.floor(((i * 0.6180339887498949) % 1) * m.nf))
  return (a * m.nf) / ENOUGH
}
/** Superficie de un objeto en el mundo (m²), memorizada por geometría. */
function worldArea(state: State, o: Obj): number {
  const mesh = textureMesh(o)
  let a = areas.get(mesh)
  if (a === undefined) areas.set(mesh, (a = areaOf(mesh)))
  const w = worldMatrix(state, o)
  const s = Math.cbrt(Math.abs(w[0] * (w[5] * w[10] - w[6] * w[9]) - w[4] * (w[1] * w[10] - w[2] * w[9]) + w[8] * (w[1] * w[6] - w[2] * w[5])))
  return a * s * s
}

/**
 * De qué objeto sale la textura de cada uno. Cien piedras iguales, cada una a su tamaño, no llevan cien texturas: las que se
 * parecen (menos de un 20 % de diferencia) usan la de una. Si solo se distinguen en el tono, la de la más clara, que las demás oscurecen
 * (ownTone). Con pocas copias, cada una lleva la suya, exacta.
 */
export function textureModels(state: State, list: Obj[]): Map<string, Obj> {
  const uses = new Map<object, Obj[]>(), out = new Map<string, Obj>()
  for (const o of list) if (o.mesh) uses.set(o.mesh, [])
  for (const o of state.objects.values()) if (o.mesh) uses.get(o.mesh)?.push(o)
  const kind = (o: Obj): string => {
    const w = worldMatrix(state, o), size = [0, 4, 8].map((k) => Math.round(Math.log(Math.hypot(w[k], w[k + 1], w[k + 2]) || 1e-9) / Math.log(1.2)))
    return JSON.stringify([size, o.materials, o.smooth, modsKey(o.modifiers), o.texFrame ?? 0, o.uv ? gid(o.uv.data) : 0, ownTone(state, o)?.dye ?? o.id])
  }
  const light = (o: Obj): number => ownTone(state, o)?.tone.reduce((a, b) => a + b, 0) ?? 0
  const first = new Map<object, Map<string, Obj>>()
  for (const [mesh, all] of uses) {
    if (all.length < MANY) continue
    const kinds = new Map<string, Obj>()
    for (const o of all) {
      const k = kind(o)
      if (isShown(state, o) && (!kinds.has(k) || light(o) > light(kinds.get(k)!))) kinds.set(k, o)
    }
    first.set(mesh, kinds)
  }
  for (const o of list) out.set(o.id, (o.mesh && first.get(o.mesh)?.get(kind(o))) ?? o)
  return out
}

/**
 * Lado de la imagen de cada objeto con capas: el más grande de la escena recibe 1024 y los demás, según su
 * superficie (un tornillo no necesita lo mismo que la carcasa).
 */
export function textureSizes(state: State, largest = 1024, only?: Obj[]): Map<string, number> {
  const list = only ?? [...state.objects.values()].filter((o) => isTextured(state, o) && isShown(state, o))
  const area = list.map((o) => worldArea(state, o))
  const max = area.reduce((m, a) => Math.max(m, a), 1e-12)
  const out = new Map<string, number>()
  list.forEach((o, i) => {
    const want = largest * Math.sqrt(area[i] / max)
    out.set(o.id, SIZES.find((s) => s >= want * 0.75 && s <= largest) ?? largest)
  })
  return out
}

/** Por cuánto hay que multiplicar la textura de otro para que sea la de este; null si es la misma. */
export function toneOver(state: State, own: Obj, model: Obj): [number, number, number] | null {
  const a = ownTone(state, own)?.tone, b = ownTone(state, model)?.tone
  if (own === model || !a || !b || a.every((v, c) => Math.abs(v - b[c]) < 1e-6)) return null
  return [0, 1, 2].map((c) => a[c] / Math.max(1e-6, b[c])) as [number, number, number]
}

/** Datos de un objeto listos para hornear (clonables: viajan al hilo). */
export function bakeInput(state: State, o: Obj, size: number, withTangents = false): BakeInput {
  const tri = textureTriangles(o)
  const atlas = atlasOf(textureMesh(o), tri)
  return { corner: tri.corner, P: tri.P, N: tri.N, slots: tri.triMaterial, uv: atlas.uv, prep: prepareTexture(state, o), size, ...(withTangents ? { tangents: atlas.tangent } : {}) }
}

export class Baker {
  /** Milésimas sin nada que hornear, y los hilos se van con lo que quede guardado. */
  static rest = 6_000
  // Varios hilos: cada uno hornea un objeto, así una pieza grande no hace esperar a las pequeñas
  private workers: { w: Worker; busy: number }[] = []
  private limit = Math.max(1, Math.min(4, availableParallelism() - 2))
  private broken = false
  private seq = 0
  private waiting = new Map<number, { ok: (r: BakeResult) => void; fail: (e: Error) => void; slot: { w: Worker; busy: number } }>()
  private cache = new Map<string, { promise: Promise<BakeResult>; bytes: number }>()
  private bytes = 0
  private rest?: ReturnType<typeof setTimeout> | undefined

  /** Hornea (o devuelve lo ya horneado). `key` identifica el contenido: clave de textura + tamaño. */
  bake(key: string, make: () => BakeInput | Promise<BakeInput>): Promise<BakeResult> {
    const hit = this.cache.get(key)
    if (hit) {
      // Lo usado recientemente va al final de la cola de caducidad
      this.cache.delete(key)
      this.cache.set(key, hit)
      return hit.promise
    }
    clearTimeout(this.rest)
    const input = make(), entry = { promise: input instanceof Promise ? input.then((x) => this.run(x)) : this.run(input), bytes: 0 }
    this.cache.set(key, entry)
    entry.promise.then(
      (r) => {
        entry.bytes = Object.values(r.maps).reduce((n, a) => n + (a?.byteLength ?? 0), 0)
        this.bytes += entry.bytes
        for (const [k, e] of this.cache) {
          if (this.bytes <= CACHE_BYTES || k === key) break
          this.cache.delete(k)
          this.bytes -= e.bytes
        }
      },
      () => this.cache.delete(key),
    ).finally(() => {
      clearTimeout(this.rest)
      if (this.idle) this.rest = setTimeout(() => this.idle && void this.leave(), Baker.rest).unref()
    })
    return entry.promise
  }

  private spawn(): { w: Worker; busy: number } {
    const w = hire(new URL("./bake-worker.ts", import.meta.url))
    const slot = { w, busy: 0 }
    w.on("message", (m: { id: number; result?: BakeResult; error?: string }) => {
      const p = this.waiting.get(m.id)
      if (!p) return
      this.waiting.delete(m.id)
      // Sin trabajo, un hilo no debe impedir que el proceso termine
      if (--p.slot.busy === 0) w.unref()
      if (m.result) p.ok(m.result)
      else p.fail(new Error(m.error ?? "fallo al hornear"))
    })
    w.on("error", (e) => {
      // Si un hilo muere, lo que tenía pendiente falla y lo siguiente se hornea en el hilo principal
      this.broken = true
      this.workers = this.workers.filter((x) => x !== slot)
      for (const [id, p] of this.waiting)
        if (p.slot === slot) {
          this.waiting.delete(id)
          p.fail(e as Error)
        }
    })
    this.workers.push(slot)
    return slot
  }

  private run(input: BakeInput): Promise<BakeResult> {
    if (this.broken) return Promise.resolve().then(() => bakeLater().bakeTexture(input))
    try {
      // El hilo menos ocupado; si todos trabajan y aún caben más, uno nuevo
      let slot = this.workers.reduce<{ w: Worker; busy: number } | null>((best, x) => (!best || x.busy < best.busy ? x : best), null)
      if (!slot || (slot.busy > 0 && this.workers.length < this.limit)) slot = this.spawn()
      const id = ++this.seq
      const target = slot
      if (target.busy++ === 0) target.w.ref()
      return new Promise<BakeResult>((ok, fail) => {
        this.waiting.set(id, { ok, fail, slot: target })
        target.w.postMessage({ id, input })
      })
    } catch {
      this.broken = true
      return Promise.resolve().then(() => bakeLater().bakeTexture(input))
    }
  }

  /** ¿No hay nada horneándose? */
  get idle(): boolean {
    return !this.waiting.size
  }

  /** Se van los hilos y lo guardado. El siguiente encargo empieza de cero. */
  private leave(): Promise<void> {
    this.cache.clear()
    this.bytes = 0
    return this.close()
  }
  async close(): Promise<void> {
    clearTimeout(this.rest)
    const all = this.workers
    this.workers = []
    await Promise.all(all.map((x) => dismiss(x.w)))
  }
}
