// La escena entera fotograma a fotograma, como la reproduce el visor: lo mismo que da el motor en cada segundo, solo lo que cambia, y
// servida por el camino por el que la pide.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, isShown, posesKept, worldBox, worldMatrix } from "../src/core/doc.ts"
import { forgetAll } from "../src/core/attic.ts"
import { boxUnion, emptyBox } from "../src/math/vec.ts"
import { type Film, type Reel, filmOf } from "../src/core/film.ts"
import { stateAtTime } from "../src/core/time.ts"
import { skinMatrices } from "../src/rig/rig.ts"
import { startServer } from "../src/server/http.ts"
import { hexToLinear } from "../src/tex/color.ts"

const open: { close(): Promise<void> }[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const fresh = () => {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-peli-")))
  const k = new Kulture(roots.at(-1)!)
  open.push(k)
  return k
}
const run = (k: Kulture, ...ops: object[]) => {
  const r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
/** Un poco de todo lo que se mueve, y una mesa que no. */
const story = () => {
  const k = fresh()
  run(k,
    { op: "mesh.box", name: "mesa", size: 1, at: [5, 0, 0.5] }, { op: "object.empty", name: "carro" }, { op: "mesh.box", name: "caja", size: 0.4, at: [0, 0, 0.2] }, { op: "object.parent", target: "caja", parent: "carro" }, { op: "anim.tween", target: "carro", move: [2, 0, 0], turn: 90, end: 2, ease: "linear" },
    { op: "mesh.sphere", name: "luz", radius: 0.1, at: [0, 2, 1] }, { op: "material.create", name: "led", color: "#202020" }, { op: "material.assign", target: "luz", material: "led" }, { op: "anim.tween", material: "led", emissive: "#ff0000", emissiveStrength: 4, start: 1, end: 2 }, { op: "anim.tween", target: "luz", visible: true, start: 0.5 },
    { op: "rig.create", name: "brazo", bones: [{ name: "a", parent: null, head: [0, 3, 0], tail: [0, 3, 1] }, { name: "b", parent: "a", head: [0, 3, 1], tail: [0, 3, 2] }] }, { op: "mesh.box", name: "palo", size: [0.1, 0.1, 2], at: [0, 3, 1] }, { op: "rig.bind", target: "palo", rig: "brazo", mode: "rigid", bone: "b" },
    { op: "anim.pose", target: "brazo", bones: { b: { rotate: [0, 60, 0] } }, start: 0, end: 1.5 },
    { op: "mesh.sphere", name: "cara", radius: 0.3, at: [0, -3, 1] }, { op: "morph.make", target: "cara", morph: "ancha", weight: 0, ops: [{ op: "mesh.transform", faces: "all", scale: [1.5, 1, 1] }] }, { op: "anim.tween", target: "cara", morph: { ancha: 1 }, end: 2 },
    { op: "camera.create", name: "ojo", at: [0, -8, 2], lookAt: [0, 0, 1], lens: 35 }, { op: "anim.tween", target: "ojo", lens: 85, end: 2, ease: "linear" })
  return k
}
const reel = (f: Film, id: string, what: Reel["what"]) => f.reels.find((r) => r.id === id && r.what === what)
const row = (f: Film, r: Reel, i: number) => [...f.data.subarray(r.at + i * r.size, r.at + (i + 1) * r.size)]
const close = (a: readonly number[], b: ArrayLike<number>, what: string) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-5, `${what} [${i}]: ${x} y ${b[i]}`))

test("la película dice lo mismo que el motor en cada segundo, y solo de lo que cambia", () => {
  const k = story(), { state } = k.doc, f = filmOf(state)!
  assert.equal(f.length, 2)
  assert.equal(f.frames, 61)
  assert.deepEqual([...new Set(f.reels.map((r) => r.id))].sort(), ["brazo", "caja", "cara", "carro", "led", "luz", "ojo", "palo"].filter((id) => id !== "palo"), "ni la mesa, que está quieta, ni el palo, que lo dobla su esqueleto")
  for (const i of [0, 7, 30, 46, 60]) {
    const s = stateAtTime(state, (i / 60) * 2), o = (id: string): Obj => s.objects.get(id)!
    close(row(f, reel(f, "caja", "matrix")!, i), worldMatrix(s, o("caja")), `caja, que va en el carro, en ${i}`)
    assert.equal(row(f, reel(f, "luz", "visible")!, i)[0], isShown(s, o("luz")) ? 1 : 0)
    close(row(f, reel(f, "brazo", "bones")!, i), skinMatrices(o("brazo").rig!.bones, o("brazo").rig!.pose), `huesos en ${i}`)
    close(row(f, reel(f, "cara", "morphs")!, i), [o("cara").morphs!.on.ancha ?? 0], "gesto")
    close(row(f, reel(f, "ojo", "lens")!, i), [o("ojo").camera!.lens, 0], "focal")
    const m = s.materials.get("led")!, glow = [0, 0, 0]
    hexToLinear(m.emissive, glow)
    close(row(f, reel(f, "led", "material")!, i).slice(4, 8), [...glow, m.emissiveStrength], "la luz que emite")
  }
  assert.equal(reel(f, "ojo", "matrix"), undefined, "la cámara no cambia de sitio")
  assert.ok(f.box!.max[0] > 2 && f.box!.min[0] < 0, "el encuadre es de todo el recorrido")
  assert.equal(filmOf(fresh().doc.state), null, "sin nada que se mueva no hay película")
  // Una escena enorme va con menos fotogramas por segundo, no se corta
  const small = filmOf(state, 30, 40 * f.data.length / 61)!
  assert.ok(small.frames < 45 && small.frames > 8 && small.length === 2, `${small.frames}`)
})

test("el visor la pide por su camino: la de ahora, la de un paso y la de un proyecto guardado", async () => {
  const k = story(), s = await startServer(k, 0), url = `http://127.0.0.1:${s.port}/api/`, get = async (what: string) => {
    const r = await fetch(url + what), b = Buffer.from(await r.arrayBuffer())
    if (!r.ok) return { status: r.status, error: JSON.parse(b.toString()).error }
    const n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n).toString())
    return { status: r.status, head, data: new Float32Array(b.buffer.slice(b.byteOffset + 4 + n, b.byteOffset + b.length)) }
  }
  open.push({ close: s.close })
  const film = filmOf(k.doc.state)!, now: any = await get("film")
  assert.deepEqual(now.head.reels, JSON.parse(JSON.stringify(film.reels)))
  assert.ok(Buffer.compare(Buffer.from(now.data.buffer), Buffer.from(film.data.buffer, film.data.byteOffset, film.data.byteLength)) === 0, "por los hilos, los mismos números")
  const events: any[] = [], off = k.on((e) => events.push(e)), state = (await (await fetch(url + "state")).json()) as any
  assert.equal(state.length, 2)
  assert.ok((await s.desk.do({ ops: [{ op: "anim.tween", target: "mesa", move: [0, 0, 1], start: 2, end: 5 }] } as any)).ok)
  assert.equal(events.find((e) => e.type === "commit").length, 5, "al cambiar, lo que dura ahora")
  off()
  assert.equal(((await get("film")) as any).head.length, 5)
  assert.equal(((await get(`film?seq=${state.seq}&doc=${state.doc}`)) as any).head.length, 2, "la de un paso anterior")
  await s.desk.io({ action: "save", file: "peli" } as any)
  assert.ok((await s.desk.do({ ops: [{ op: "mesh.box", name: "otra" }, { op: "anim.delete", target: "mesa", all: true }] } as any)).ok)
  assert.equal(((await get("film?file=peli.kulture.json")) as any).head.length, 5, "la de un proyecto guardado")
  // Y lo que suena, para el visor
  assert.equal((await fetch(url + "film-sound?file=peli.kulture.json")).status, 404)
  assert.ok((await s.desk.do({ ops: [{ op: "anim.tween", target: "otra", move: [0, 0, 1], start: 0, end: 1.5 }, { op: "sound.add", make: "beep", start: 1 }] } as any)).ok)
  const ringing = ((await get("film")) as any).head
  assert.equal(ringing.sound, true)
  const wav = await fetch(url + "film-sound"), heard = Buffer.from(await wav.arrayBuffer())
  assert.deepEqual([wav.status, wav.headers.get("content-type"), heard.toString("latin1", 0, 4)], [200, "audio/wav", "RIFF"])
  assert.equal(heard.length, 44 + ringing.length * 48000 * 4, "lo que dura la escena, en dos canales")
  const still = fresh(), t = await startServer(still, 0)
  open.push({ close: t.close })
  const r = await fetch(`http://127.0.0.1:${t.port}/api/film`)
  assert.equal(r.status, 404)
  assert.match(((await r.json()) as any).error.message, /Nada se mueve/)
})

test("una malla con gestos y sin esqueleto también se puede doblar en el visor", () => {
  const k = story(), o = k.doc.state.objects.get("cara")!, b = k.skinBuffer("cara", o.meshRev)!, head = JSON.parse(b.subarray(4, 4 + b.readUInt32LE(0)).toString())
  assert.deepEqual([head.rig, head.morphs], [null, ["ancha"]])
  assert.equal(k.skinBuffer("mesa", k.doc.state.objects.get("mesa")!.meshRev), null)
  // Las animaciones que una orden hace para su apaño no se ofrecen sueltas
  const rec = k.records(k.doc.state).objects.find((x: any) => x.id === "brazo") as any
  assert.deepEqual(rec.rig.clips, [])
})

test("para encuadrar la película no hace falta posar entera una malla pesada", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "brazo", radius: 0.05, height: 1, segments: 64, rings: 60, at: [0, 0, 0.5] }, { op: "rig.create", name: "r", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] },
    { op: "rig.bind", target: "brazo", rig: "r" }, { op: "mesh.sphere", name: "abajo", radius: 0.1, segments: 48, rings: 48 }, { op: "mesh.sphere", name: "arriba", radius: 0.1, segments: 48, rings: 48, at: [0, 0, 1] },
    // Con las mismas caras y los mismos pesos, y cada una con su hueso
    { op: "rig.bind", target: "abajo", rig: "r", mode: "rigid", bone: "a" }, { op: "rig.bind", target: "arriba", rig: "r", mode: "rigid", bone: "b" }, { op: "anim.pose", target: "r", bones: { b: { rotate: [80, 0, 0] } }, start: 0, duration: 1 })
  const [low, high] = ["abajo", "arriba"].map((id) => k.doc.state.objects.get(id)!.skin!)
  assert.ok(low.w === high.w && low.idx !== high.idx)
  forgetAll()
  const f = filmOf(k.doc.state)!
  assert.equal(posesKept(), 0, "no se ha posado ninguna vez")
  // Y la caja es la de verdad, con un poco de margen
  let box = emptyBox()
  for (let i = 0; i < f.frames; i++) { const s = stateAtTime(k.doc.state, i / f.fps); for (const id of ["brazo", "abajo", "arriba"]) box = boxUnion(box, worldBox(s, s.objects.get(id)!)) }
  for (let c = 0; c < 3; c++) {
    assert.ok(f.box!.min[c] <= box.min[c] + 0.005 && f.box!.min[c] > box.min[c] - 0.06, `${c}: ${f.box!.min[c]} y ${box.min[c]}`)
    assert.ok(f.box!.max[c] >= box.max[c] - 0.005 && f.box!.max[c] < box.max[c] + 0.06, `${c}: ${f.box!.max[c]} y ${box.max[c]}`)
  }
})

test("preparar la película no se queda con la postura de cada fotograma", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "brazo", radius: 0.05, height: 1, segments: 16, rings: 12, at: [0, 0, 0.5] }, { op: "rig.create", name: "r", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] },
    { op: "rig.bind", target: "brazo", rig: "r" }, { op: "anim.pose", target: "r", bones: { b: { rotate: [80, 0, 0] } }, start: 0, duration: 2 })
  const f = filmOf(k.doc.state)!
  assert.ok(f.frames > 40, `${f.frames}`)
  assert.ok(posesKept() <= 4, `se han quedado ${posesKept()} posturas de ${f.frames} fotogramas`)
})
