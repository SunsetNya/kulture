// El campo de aristas de una malla, de lo más caro que hay que saber de ella: el que ya esté en disco (core/made.ts) o, si no, uno nuevo que se deja ahí.

import { type Made, mark, nameOf, recall, stampOf, store } from "../core/made.ts"
import { list } from "../core/shared.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { buildEdgeField } from "./edgefield.ts"
import type { EdgeFieldData } from "./types.ts"

type Asked = Parameters<typeof buildEdgeField>[1]
/** Con menos triángulos que estos se rehace antes de lo que se encuentra. */
const WORTH = 4000

const sums = new WeakMap<object, ReturnType<typeof stampOf>>()
function name({ P, FO, FV }: PolyMesh, { toTex, smooth, maxWidth }: Asked): string {
  let h = sums.get(P)
  if (!h) sums.set(P, (h = mark(stampOf("cantos", new URL("./edgefield.ts", import.meta.url).href), P)))
  return nameOf("cantos", mark(h.copy(), FO, FV, smooth, maxWidth, ...(toTex ? [Float64Array.from(toTex)] : [])))
}
/** Una lista, donde la vean todos los hilos: el que haga falta en uno les vale a los demás. */
const lent = <T extends Float32Array | Int32Array | Uint32Array>(l: T): T => { const out = list(l.constructor as never, l.length) as T; out.set(l as never); return out }

/** El campo, en memoria compartida. `later`: guardarlo, si es nuevo y lo merece; no corre prisa. */
export function keptField(mesh: PolyMesh, asked: Asked): { field: EdgeFieldData; later?: () => void } {
  const file = mesh.FV.length - 2 * mesh.nf >= WORTH ? name(mesh, asked) : null, had: Made | null = file ? recall(file) : null
  if (had) return { field: { ...had.info, ...had.lists } as unknown as EdgeFieldData }
  const made = buildEdgeField(mesh, asked), field = { ...made, seg: lent(made.seg), keys: lent(made.keys), start: lent(made.start), list: lent(made.list) }, { seg, keys, start, list: at, ...info } = field
  return file ? { field, later: () => store(file, { info, lists: { seg, keys, start, list: at } }) } : { field }
}
