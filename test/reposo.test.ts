// Lo que Kulture ocupa cuando no hace nada, y con un documento grande: los ayudantes se van, el del render suelta lo suyo y nadie calcula por triplicado.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Document, weightOf } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { Desk } from "../src/side/desk.ts"
import { Helpers } from "../src/side/helpers.ts"

const open: { close(): Promise<void> }[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
function fresh(): { k: Kulture; desk: Desk; helpers: any } {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-reposo-")))
  const k = new Kulture(roots.at(-1)!), desk = new Desk(k)
  open.push(desk, k)
  return { k, desk, helpers: (desk as any).helpers }
}
const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); assert.ok(ok(), what) }

test("al rato de no hacer nada los ayudantes se van, y el siguiente encargo sale igual", async () => {
  const { rest } = Helpers
  try {
    Helpers.rest = 60
    const { k, desk, helpers } = fresh()
    await desk.do({ ops: [{ op: "mesh.box", name: "caja" }] })
    await Promise.all(["a", "b"].map((agent) => desk.look({ agent, view: "front", size: 64 })))
    await until("se han ido todos", () => helpers.all.length === 0)
    assert.equal(((await desk.ask({ what: "scene" })) as any).objects.length, 1)
    assert.ok(k.doc.state.objects.has("caja"))
  } finally {
    Helpers.rest = rest
  }
})

test("al rato de no hacer nada queda un solo ayudante, el que más tiene hecho", async () => {
  const { spare } = Helpers
  try {
    const { desk, helpers } = fresh()
    await desk.do({ ops: [{ op: "mesh.box", name: "caja" }] })
    await Promise.all(["a", "b"].map((agent) => desk.look({ agent, view: "front", size: 64 })))
    const [first, ...others] = [...helpers.all]
    assert.ok(others.length > 0)
    Helpers.spare = 60
    await Promise.all(["a", "b"].map((agent) => desk.look({ agent, view: "front", size: 64 })))
    await until("se han ido los que sobran", () => helpers.all.length === 1)
    await new Promise((r) => setTimeout(r, 200))
    assert.deepEqual([helpers.all[0] === first, first.gone, others.every((h: any) => h.gone)], [true, false, true])
  } finally {
    Helpers.spare = spare
  }
})

test("el del render suelta lo calculado, guarda su último trabajo un tiempo y después también se va", async () => {
  const { rest } = Helpers
  try {
    const { desk, helpers } = fresh()
    await desk.do({ ops: [{ op: "mesh.sphere", name: "bola" }, { op: "camera.frame", name: "ojo" }] })
    const r = await desk.render({ width: 64, samples: 2, device: "cpu", wait: 60 })
    assert.equal(r.status, "done", JSON.stringify(r.info))
    Helpers.rest = 60
    // Volver a revelar lo ya trazado no necesita sus triángulos
    assert.equal((await desk.render({ reuse: true, exposure: 1 })).status, "done")
    const { easel } = helpers
    assert.ok(easel)
    await until("se va tras unos ratos parado", () => helpers.easel === null)
    assert.ok(easel.gone)
  } finally {
    Helpers.rest = rest
  }
})

test("la tarjeta preparada que nadie usa se suelta enseguida, y vuelve a prepararse cuando alguien trabaja", async () => {
  const { rest } = Helpers
  try {
    Helpers.rest = 80
    const { desk, helpers } = fresh()
    await desk.warmUp()
    assert.ok(helpers.easel)
    await until("se ha ido", () => helpers.easel === null)
    // Una pregunta no la despierta; un trabajo, sí
    await desk.ask({ what: "scene" })
    assert.equal(helpers.easel, null)
    await desk.do({ ops: [{ op: "mesh.box", name: "caja" }] })
    assert.ok(helpers.easel)
  } finally {
    Helpers.rest = rest
  }
})

test("con un documento grande, los trabajos pesados van de uno en uno", async () => {
  const { heavy } = Helpers
  try {
    const { k, desk, helpers } = fresh(), most = async () => { let n = 0; const eye = setInterval(() => (n = Math.max(n, helpers.all.filter((h: any) => h.jobs.size && !h.light).length)), 1); await Promise.all(["a", "b", "c"].map((agent) => desk.look({ agent, view: "front", size: 200 }))); clearInterval(eye); return n }
    await desk.do({ script: "for (let i = 0; i < 6; i++) mesh.sphere('b' + i, { radius: 0.3, segments: 200, rings: 100, at: [i, 0, 0] })" })
    const w = weightOf(k.doc.state)
    assert.ok(w > 5e5 && w < 2e6, `${w} bytes: las seis bolas comparten su malla`)
    assert.ok((await most()) > 1, "uno normal, a la vez")
    Helpers.heavy = w - 1
    assert.equal(await most(), 1)
  } finally {
    Helpers.heavy = heavy
  }
})

test("un motor que descansa suelta lo calculado y lo vuelve a hacer igual", () => {
  const { k } = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "bola" }] })
  const m = k.doc.state.objects.get("bola")!.mesh!, was = trianglesOf(m)
  assert.equal(trianglesOf(m), was)
  assert.equal(k.rest(), true)
  assert.notEqual(trianglesOf(m), was)
  assert.deepEqual(trianglesOf(m), was)
})

test("el historial no se queda con una parte grande de la memoria del PC", () => {
  assert.ok(Document.room >= 128e6 && Document.room <= 600e6)
})
