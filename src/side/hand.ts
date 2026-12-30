// Un hilo de la cuadrilla (crew.ts): recibe un encargo con sus listas, lo hace y las devuelve. Cada oficio carga lo suyo la primera vez.

import { parentPort } from "node:worker_threads"
import { KultureError } from "../core/errors.ts"
import { keepMadeIn } from "../core/made.ts"
import { attend, over } from "../core/threads.ts"
import type { Tree } from "../render/bvh.ts"
import type { Body, BodyWork, FieldWork, MeansWork, SlopesWork } from "../render/workshop.ts"
import type { Slopes } from "../rig/slopes.ts"
import type { State } from "../core/doc.ts"
import type { Take } from "../sound/studio.ts"
import type { Soundtrack, Stock } from "../sound/track.ts"
import type { EdgeFieldData } from "../tex/types.ts"
import type { FrameWork, Shown } from "../video/frame.ts"

/** Qué sabe hacer, con qué y qué devuelve. */
export type Works = {
  body: { data: BodyWork; out: Body }
  tree: { data: Float32Array; out: Tree }
  fields: { data: FieldWork; out: EdgeFieldData[] }
  means: { data: MeansWork; out: Float64Array }
  slopes: { data: SlopesWork; out: Slopes | null }
  sweep: { data: null; out: null }
  /** Cargar lo que va a hacer falta. */
  wake: { data: null; out: null }
  take: { data: Take; out: { channels: Float32Array[]; info: object } }
  mix: { data: { scene: State["scene"]; from: number; to: number; stock: Stock }; out: Soundtrack | null }
  aac: { data: { channels: readonly Float32Array[]; from: number; to: number }; out: Uint8Array[] }
  frame: { data: FrameWork; out: Shown }
  /** Guarda una imagen RGB en un PNG. Devuelve lo que pesa. */
  print: { data: { file: string; px: Uint8Array; width: number; height: number }; out: number }
}
/** Lo que vuelve y las listas que se entregan sin copiar. `later`: lo que puede hacerse después de contestar (guardar en disco). */
export type Result<K extends keyof Works> = { out: Works[K]["out"]; transfer?: ArrayBuffer[]; later?: () => void }

/** Lo que llega: un encargo, o una lista que se reparten entre todos cogiendo cada uno el siguiente (`next`). `made`: dónde se guarda lo hecho. */
export type Asked = { id: number; what: keyof Works; data?: unknown; share?: { list: readonly unknown[]; next: Int32Array }; made: string | null }
/** Lo que se contesta. `i`: de cuál de la lista; sin él, el encargo entero ha acabado. */
export type Said = { id: number; i?: number | undefined; out?: unknown; error?: string | { code: string; message: string; details: Record<string, unknown> } }

const WORKS: { [K in keyof Works]: (data: Works[K]["data"]) => Promise<Result<K>> } = {
  body: async (d) => (await import("../render/workshop.ts")).bodyWork(d),
  tree: async (d) => (await import("../render/workshop.ts")).treeWork(d),
  fields: async (d) => (await import("../render/workshop.ts")).fieldWork(d),
  means: async (d) => (await import("../render/workshop.ts")).meansWork(d),
  slopes: async (d) => (await import("../render/workshop.ts")).slopesWork(d),
  print: async (d) => ({ out: (await import("../video/prints.ts")).print(d) }),
  take: async (d) => (await import("../sound/studio.ts")).takeWork(d),
  mix: async (d) => (await import("../sound/studio.ts")).mixWork(d),
  aac: async (d) => (await import("../sound/studio.ts")).aacWork(d),
  frame: async (d) => (await import("../video/frame.ts")).frameWork(d),
  wake: async () => { await import("../render/workshop.ts"); return { out: null } },
  sweep: async () => { (await import("../core/made.ts")).sweep(); return { out: null } },
}

const told = (e: unknown): Said["error"] => (e instanceof KultureError ? { code: e.code, message: e.message, details: e.details } : (e as Error).stack ?? String(e))
attend(async ({ id, what, data, share, made }: Asked) => {
  const after: (() => void)[] = [], one = async (d: unknown, i?: number): Promise<void> => {
    try {
      const { out, transfer, later } = await WORKS[what](d as never)
      parentPort!.postMessage({ id, i, out } satisfies Said, transfer ?? [])
      if (later) after.push(later)
    } catch (e) {
      parentPort!.postMessage({ id, i, error: told(e) } satisfies Said)
    }
  }
  keepMadeIn(made)
  if (!share) await one(data)
  else {
    // De la lista, el siguiente que no haya cogido nadie
    for (let i; !over() && (i = Atomics.add(share.next, 0, 1)) < share.list.length; ) await one(share.list[i], i)
    parentPort!.postMessage({ id } satisfies Said)
  }
  for (const f of after) f()
})
