// El hilo de un ayudante: un motor como el otro, que trabaja con el documento que le prestan.

import "../mesh/manifold.ts"
import { parentPort } from "node:worker_threads"
import { KultureError } from "../core/errors.ts"
import { trim, watch } from "../core/attic.ts"
import { sitDown } from "../core/common.ts"
import { stayBusy, tidySoon } from "../core/manners.ts"
import { attend, given } from "../core/threads.ts"
import { Kulture } from "../engine.ts"
import { CHORES, overhear } from "./chores.ts"
import type { Order, Reply } from "./helpers.ts"
import { Link, type Wire } from "./link.ts"
import { Stuck } from "./mirror.ts"

const { root, slot, turns, room } = given<{ root: string; slot: number; turns: Int32Array; room: string }>()
sitDown(turns, slot + 1, room)
const k = new Kulture(root), link = new Link<Reply, Order>(parentPort!)
const tell = (reply: Reply, doc?: unknown, transfer?: ArrayBuffer[]): void => {
  for (const _ of link.send(reply, doc, transfer, undefined, true));
}
overhear(k, (value) => tell({ id: 0, kind: "event", value }))

let going = 0
attend(async (m: Wire) => {
  stayBusy()
  const got = link.receive(m)
  if (!got) return
  going++
  const { id, action, data } = got.body
  watch(action !== "do")
  try {
    const { value, doc, transfer } = await CHORES[action](k, data, got.doc, (v, d) => tell({ id, kind: "note", value: v }, d))
    tell({ id, kind: "done", value }, doc, transfer)
  } catch (e) {
    // Con un mensaje a medias los dos lados ya no saben lo mismo: que empiece otro
    if (!link.whole) throw e
    tell({ id, kind: "failed", value: e instanceof KultureError ? { code: e.code, message: e.message, details: e.details } : e instanceof Stuck ? { stuck: true } : { crash: (e as Error).stack ?? String(e) } })
  } finally {
    trim()
    // Al hornear, cada textura deja decenas de megas que ya no hacen falta, y detrás viene otra
    if (!--going) tidySoon(action === "bake" ? 50e6 : undefined)
  }
})
