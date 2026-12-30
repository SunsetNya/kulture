// look { times, ghosts, trails }: varios instantes en una sola imagen y el camino que hace algo en el aire.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { readImage } from "../src/io/image.ts"

const stage = (): Kulture => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-cebolla-"))), r = k.do({ ops: [{ op: "material.create", name: "rojo", color: "#ff2010" }, { op: "mesh.sphere", name: "pelota", radius: 0.1, at: [-1, 0, 0.5], material: "rojo" }, { op: "mesh.box", name: "poste", size: [0.1, 0.1, 1], at: [0, 0.5, 0.5] },
    { op: "anim.keys", target: "pelota", clip: "va", keys: [{ time: 0, position: [-1, 0, 0.5], ease: "linear" }, { time: 1, position: [0, 0, 0.5], ease: "linear" }, { time: 2, position: [0, 0, 1.5] }] }] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
/** Lo rojo que hay: cuántos puntos, y de dónde a dónde. */
function reds(png: Uint8Array): { n: number; from: number; to: number } {
  const { data, width: w, height: h } = readImage(png) as any, c = data.length / (w * h), out = { n: 0, from: w, to: 0 }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * c; if (data[i] > data[i + 1] + 22) { out.n++; out.from = Math.min(out.from, x); out.to = Math.max(out.to, x) } }
  return out
}

test("ghosts pone los instantes uno sobre otro sin mover lo que está quieto, y trails dice lo que anda y dónde se quiebra", () => {
  const k = stage(), look = (o: object): any => k.look({ view: "front", size: 400, grid: false, labels: false, ...o } as any), one = look({ time: 2 }), all = look({ times: { from: 0, to: 2, count: 9 }, ghosts: true, trails: "pelota" })
  assert.equal(readImage(all.png).width, readImage(one.png).width, "una sola imagen, no una hoja")
  const seen = reds(all.png), alone = reds(one.png)
  assert.ok(seen.n > 3 * alone.n && seen.to - seen.from > 3 * (alone.to - alone.from), `${JSON.stringify(seen)} y suelta ${JSON.stringify(alone)}`)
  const [t] = all.info.trails
  assert.ok(Math.abs(t.metres - 2) < 0.02, JSON.stringify(t))
  assert.ok(/^(8\d|9[0-2])° en (0\.9|1(\.0\d*)?)/.test(t.sharpest), t.sharpest)
  // Lo que está quieto sale igual que en una sola foto
  const a = readImage(all.png) as any, b = readImage(one.png) as any
  const c = a.data.length / (a.width * a.height)
  let same = 0
  for (let i = 0; i < a.data.length; i += c) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) < 6) same++
  assert.ok(same > 0.85 * (a.data.length / c), `iguales, ${same} de ${a.data.length / c}`)
})

test("se quejan de lo que no existe, diciendo qué hay", () => {
  const k = stage(), err = (o: object): any => { try { k.look(o as any); return null } catch (e) { return e } }
  assert.match(err({ times: 4, ghosts: true, trails: "balon" }).message, /No existe "balon"/)
  assert.match(err({ times: 4, ghosts: true, trails: "pelota/mano" }).message, /no tiene ningún hueso "mano"/)
})
