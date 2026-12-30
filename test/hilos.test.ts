// El motor en varios hilos: el documento cruza sin perder nada, los ayudantes contestan lo mismo que haría el hilo principal, y
// nadie espera a quien tarda.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads"
import { BOOT, gid } from "../src/core/ident.ts"
import type { State } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { startServer } from "../src/server/http.ts"
import { Desk } from "../src/side/desk.ts"
import { Link } from "../src/side/link.ts"
import { Mirror, toBlock } from "../src/side/mirror.ts"
import { photosAfter, photosHere } from "../src/tex/photos.ts"
import { drawing } from "./ayuda-fotos.ts"

const open: { close(): Promise<void> }[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const root = (): string => {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-hilos-")))
  return roots.at(-1)!
}
function fresh(): { k: Kulture; desk: Desk } {
  const k = new Kulture(root()), desk = new Desk(k)
  open.push(desk, k)
  return { k, desk }
}
/** Lo que hay en un documento, sin lo que cada malla guarda ya calculado. */
const bare = (v: any): any =>
  v instanceof PolyMesh ? { P: v.P, FO: v.FO, FV: v.FV, FR: v.FR, FM: v.FM, regions: v.regions } : v instanceof Map ? new Map([...v].map(([k, x]) => [k, bare(x)])) : !v || typeof v !== "object" || ArrayBuffer.isView(v) || typeof v[0] === "number" ? v
    : Array.isArray(v) ? v.map(bare) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bare(x)]))
/** Iguales hasta el último número. Sin enseñar la diferencia entera: son miles de líneas. */
const equal = (a: unknown, b: unknown, what: string) => assert.ok(isDeepStrictEqual(bare(a), bare(b)), what)
/** De un lado a otro, como si hubiera un hilo en medio. */
function cross(from: Mirror, to: Mirror, v: unknown, using?: unknown[]): any {
  const { lists, packet } = from.pack(v, using), moved: ArrayBuffer[] = []
  const wire = structuredClone({ lists: lists.map((l) => toBlock(l, moved)), packet }, { transfer: moved })
  to.receive(wire.lists)
  return to.open(wire.packet)
}
/** Un documento con un poco de todo lo que lleva un documento. */
const EVERYTHING = `
  mesh.sphere('piedra', { radius: 0.2, segments: 40, rings: 24, at: [0, 0, 0.2] })
  morph.make('piedra', { morph: 'gorda', ops: [{ op: 'mesh.transform', faces: 'all', scale: 1.4 }], weight: 0.5 })
  object.duplicate('piedra', { name: 'copia', move: [1, 0, 0], scale: 1.3 })
  material.create({ name: 'roca', preset: 'marble' })
  material.assign(['piedra', 'copia'], { material: 'roca' })
  mesh.box('caja', { size: 0.4, at: [2, 0, 0.2] })
  mesh.box('hueco', { size: 0.2, at: [2, -0.15, 0.3] })
  modifier.add('caja', { type: 'boolean', mode: 'difference', tool: 'hueco' })
  modifier.add('caja', { type: 'bevel', width: 0.01, segments: 2 })
  mesh.cylinder('brazo', { radius: 0.05, height: 1, segments: 12, at: [3, 0, 0.5] })
  mesh.loopcut('brazo', { edges: { where: 'abs(d.z) > 0.9' }, cuts: 6 })
  rig.create('huesos', { bones: [{ name: 'alto', head: [3, 0, 0], tail: [3, 0, 0.5] }, { name: 'bajo', parent: 'alto', head: [3, 0, 0.5], tail: [3, 0, 1] }], bind: ['brazo'] })
  rig.pose('huesos', { bones: { bajo: { rotate: [35, 0, 0] } } })
  camera.frame({ name: 'ojo', azimuth: 25, elevation: 15 })
  light.create({ name: 'foco', type: 'area', at: [2, -3, 3], target: 'caja' })
`

test("lo primero que hacen el motor y la línea de comandos es apagar lo que estropea números en Node 24", () => {
  // El fallo sale una vez de cada cinco, y forzándolo: aquí se mira que el remedio siga en su sitio.
  for (const f of ["engine.ts", "cli.ts"]) assert.match(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"), /^(\/\/.*\r?\n|#!.*\r?\n|\r?\n)*import "\.\/core\/maglev\.ts"/, f)
  assert.match(readFileSync(new URL("../src/core/maglev.ts", import.meta.url), "utf8"), /^setFlagsFromString\("--no-maglev-escape-analysis"\)/m)
})

test("un estado cruza entero, lo compartido sigue siendo lo mismo, y la segunda vez solo viaja lo nuevo", () => {
  const k = new Kulture(root()), a = new Mirror(), b = new Mirror(), r = k.do({ script: EVERYTHING })
  assert.ok(r.ok, JSON.stringify(r.error))
  const here = k.doc.state, there = cross(a, b, here) as State
  equal(there, here, "llega todo")
  assert.ok(there.objects.get("brazo")!.mesh instanceof PolyMesh)
  const [x, y] = ["piedra", "copia"].map((id) => there.objects.get(id)!)
  assert.equal(x.mesh!.FV, y.mesh!.FV, "las dos copias siguen llevando las mismas caras")
  for (const [id, o] of here.objects) assert.equal(gid(there.objects.get(id)!), gid(o), "cada cosa conserva su número")
  assert.equal(gid(there.objects.get("piedra")!.mesh!), gid(here.objects.get("piedra")!.mesh!))
  k.do({ ops: [{ op: "object.transform", target: "piedra", move: [0, 0, 1] }] })
  const { lists, packet } = a.pack(k.doc.state)
  assert.equal(lists.length, 0, "moverla no manda otra vez su malla")
  assert.ok(packet.defs.length < 12, `${packet.defs.length} cosas`)
  const next = b.open(structuredClone(packet)) as State
  equal(next, k.doc.state, "el segundo estado también")
  assert.equal(next.objects.get("copia"), there.objects.get("copia"), "lo que no cambia es lo mismo de antes")
  // Lo que vuelve es lo de aquí, no otra copia
  const back = cross(b, a, { ...next, extra: [1, 2, 3] })
  assert.equal(back.objects, k.doc.state.objects)
  assert.deepEqual(back.extra, [1, 2, 3])
})

test("las listas cruzan exactas, sean de lo que sean", () => {
  const a = new Mirror(), b = new Mirror(), long = (f: (i: number) => number) => Array.from({ length: 100 }, (_, i) => f(i))
  const odd = { whole: long((i) => i - 50), real: long((i) => i / 7), zero: long((i) => (i === 90 ? -0 : i)), big: long((i) => (i === 99 ? 2 ** 31 : i)), strange: long((i) => [NaN, Infinity, -Infinity][i % 3]), short: [1, 2.5, -0], none: [], words: long(() => 0).map((_, i) => `p${i}`), nothing: undefined, no: null,
    f: Float32Array.of(1.5, -2), u: Uint16Array.of(1, 65535), b: Buffer.from("un trozo de una reserva mayor"), s: new Float32Array(new SharedArrayBuffer(8)) }
  const got = cross(a, b, odd)
  assert.deepStrictEqual({ ...got, b: null }, { ...odd, b: null })
  assert.ok(Object.is(got.zero[90], -0) && Object.is(got.short[2], -0), "el cero negativo también")
  assert.equal(Buffer.from(got.b).toString(), "un trozo de una reserva mayor")
  assert.equal(got.b.buffer.byteLength, got.b.byteLength, "sin arrastrar la reserva entera")
  odd.s[1] = 7
  assert.equal(got.s[1], 7, "la memoria compartida es la misma en los dos lados")
})

test("un material o una foto que no cambian siguen siendo los mismos al otro lado, aunque cambie quien los lleva", () => {
  const a = new Mirror(), b = new Mirror(), stone = { id: "piedra", color: "#888888", roughness: 0.8 }, camera = { focal: 50, photo: { file: "a.png", opacity: 1 } }, turn = { q: [0, 0, 0, 1] }
  const one = cross(a, b, { materials: new Map([["piedra", stone]]), camera, pose: { codo: turn } }), two = cross(a, b, { materials: new Map([["piedra", stone], ["otro", { id: "otro" }]]), camera: { ...camera }, pose: { codo: turn, mano: turn } })
  assert.ok(two.materials.get("piedra") === one.materials.get("piedra") && two.camera.photo === one.camera.photo)
  assert.equal(gid(two.camera.photo), gid(camera.photo))
  assert.deepEqual(two.pose, { codo: turn, mano: turn })
})

test("con qué se hizo una malla cruza apretado, y se deshace cuando alguien lo lee", () => {
  const a = new Mirror(), b = new Mirror(), outline = Array.from({ length: 300 }, (_, i) => [i / 7, 1 - i / 3]), params = { sections: [{ at: 0, outline }, { at: 1, outline: outline.map(([x, y]) => [x * 2, y]) }], closed: true, name: "asa", none: null }
  const source = { op: "mesh.loft", params, hold: "center", edited: true, guide: { id: "c", list: Array.from({ length: 50 }, (_, i) => `g${i}`) } }
  const { packet } = a.pack({ source, again: source })
  assert.ok(packet.defs.length < 6, `${packet.defs.length} cosas: no van los puntos de uno en uno`)
  const got = cross(new Mirror(), b, { source, again: source })
  assert.equal(got.source, got.again)
  assert.equal(typeof Object.getOwnPropertyDescriptor(got.source, "params")!.get, "function", "sin deshacer")
  // Vuelve a cruzar, y se guarda, tal como está
  const third = cross(new Mirror(), new Mirror(), { source: got.source })
  assert.equal(typeof Object.getOwnPropertyDescriptor(got.source, "params")!.get, "function", "y mandarlo a otro no lo deshace")
  assert.deepStrictEqual({ ...third.source }, source)
  assert.deepStrictEqual({ ...got.source }, source)
  assert.equal(got.source.params, got.source.params, "una vez deshecho, siempre el mismo")
  // Lo que un texto no sabría contar cruza como todo lo demás
  const odd = { op: "mesh.x", params: { zero: -0, wide: Infinity, no: undefined, list: [1, NaN] }, hold: "base" }, back = cross(new Mirror(), new Mirror(), { odd }).odd
  assert.ok(Object.is(back.params.zero, -0) && back.params.wide === Infinity && "no" in back.params && Number.isNaN(back.params.list[1]))
})

test("lo que contesta un ayudante sale según se empaqueta, y si algo no puede cruzar el otro lado se queda como estaba", () => {
  const { port1, port2 } = new MessageChannel(), one = new Link<any, any>(port1), two = new Link<any, any>(port2), kids = Array.from({ length: 3000 }, (_, i) => ({ id: i, own: { list: Array.from({ length: 40 }, (_, k) => `${i}-${k}`), deep: { more: { i } } } }))
  const read = (): any[] => { const out = []; for (let m; (m = receiveMessageOnPort(port2)); ) { const got = two.receive(m.message); out.push(got) } return out }
  for (const _ of one.send({ id: 1 }, { kids }, [], undefined, true));
  const got = read()
  assert.ok(got.length > 5 && got.slice(0, -1).every((m) => m === null), `en ${got.length} trozos`)
  assert.deepEqual(got.at(-1), { body: { id: 1 }, doc: { kids } })
  const size = (two as any).mirror.size, more = kids.map((k) => ({ ...k, own: { ...k.own } }))
  assert.throws(() => { for (const _ of one.send({}, { more, bad: () => 1 }, [], undefined, true)); }, /otro hilo/)
  assert.ok(read().length > 1, "algo ya había salido")
  assert.equal((two as any).mirror.size, size)
  assert.equal(one.whole, true)
  for (const _ of one.send({ id: 2 }, { more }, [], undefined, true));
  assert.deepEqual(read().at(-1), { body: { id: 2 }, doc: { more } })
  port1.close()
  port2.close()
})

test("si algo no puede cruzar se dice, y lo que venga después llega completo", () => {
  const a = new Mirror(), b = new Mirror(), good = { P: Array.from({ length: 50 }, (_, i) => i) }
  assert.throws(() => a.pack({ good, bad: () => 1 }), /otro hilo/)
  assert.throws(() => a.pack({ good, bad: new Date() }), /otro hilo/)
  assert.deepEqual(cross(a, b, { good }), { good })
  // Una función suelta en una respuesta se quita, como en JSON; una lista mezclada, no se disimula
  const { port1, port2 } = new MessageChannel(), one = new Link<any, any>(port1), two = new Link<any, any>(port2)
  for (const _ of one.send({ id: 1, f: () => 1, list: [1, () => 2] }, good));
  const got = two.receive(receiveMessageOnPort(port2)!.message)!
  assert.deepEqual([got.body, got.doc], [{ id: 1, f: undefined, list: [1, undefined] }, good])
  assert.throws(() => { for (const _ of one.send({}, [...good.P, "texto"].concat() as never)); }, /mezcla/)
  assert.equal(one.whole, false, "a medias: hay que cortar")
  port1.close()
  port2.close()
})

test("de lo viejo se olvidan los dos a la vez, y lo que se usa se queda", () => {
  const a = new Mirror(), b = new Mirror(), base = Array.from({ length: 400_000 }, (_, i) => i / 3)
  let state = { base, now: [0] as number[] }
  for (let i = 1; i <= 12; i++) {
    state = { base, now: Array.from({ length: 300_000 }, () => i / 7) }
    assert.deepEqual((cross(a, b, state, []) as typeof state).now[5], i / 7)
    assert.equal(a.size, b.size)
  }
  assert.ok(a.size < 12, `quedan ${a.size}`)
  const { lists } = a.pack({ base, more: 1 })
  assert.equal(lists.length, 0, "lo que se seguía usando no se ha olvidado")
})

test("cada hilo numera lo suyo sin pisar a los demás, y lo nuevo siempre es más nuevo", async () => {
  // Dos hilos con sus huecos: los números de uno no los da nunca el otro
  const from = async (slot: number) => {
    const w = new Worker(`import("${new URL("../src/core/ident.ts", import.meta.url).href}").then(({ gid, nextRev, revsAfter, BOOT }) => { const a = [nextRev(), nextRev()]; revsAfter(a[1] + 1e6); require("node:worker_threads").parentPort.postMessage({ revs: [...a, nextRev()], gids: [gid({}), gid({})], BOOT }) })`, { eval: true, workerData: { slot, boot: BOOT }, execArgv: ["--disable-warning=ExperimentalWarning"] })
    const [m] = await once(w, "message")
    await w.terminate()
    return m
  }
  const [a, b] = await Promise.all([from(1), from(2)]), mine = [gid({}), gid({})]
  assert.deepEqual([a.revs, b.revs].map((l) => l.map((r: number) => r % 8)), [[1, 1, 1], [2, 2, 2]])
  assert.ok(a.revs[2] > a.revs[1] + 1e6 && a.revs[2] < a.revs[1] + 1e6 + 20, "sigue donde iba el otro")
  assert.equal(new Set([...a.gids, ...b.gids, ...mine]).size, 6)
  assert.deepEqual([a.BOOT, b.BOOT], [BOOT, BOOT])
  // Lo que hizo un ayudante que arrancó después no le parece nuevo al que arrancó antes
  const { k, desk } = fresh(), { all } = (desk as any).helpers
  await desk.do({ ops: [{ op: "mesh.box", name: "uno" }] })
  await new Promise((r) => setTimeout(r, 40))
  const busy = desk.look({ agent: "otra", size: 900 })
  await new Promise((r) => setImmediate(r)) // el primero ya está con eso: lo siguiente le toca a otro
  await desk.do({ ops: [{ op: "mesh.box", name: "dos" }] })
  await busy
  assert.equal(all.length, 2)
  const seen: string[][] = []
  k.on((e) => e.type === "op" && seen.push((e.objects as any[]).map((o) => o.id)))
  await desk.do({ ops: [{ op: "mesh.box", name: "tres" }] })
  assert.deepEqual(seen, [["tres"]])
})

test("la foto que lee un ayudante les vale a todos: no se lee otra vez", async () => {
  const { k, desk } = fresh(), had = photosHere()
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  writeFileSync(join(k.root, "proyectos", "tela.png"), drawing(64, 64, [0, 0, 32, 32, [200, 40, 40]]))
  assert.ok((await desk.do({ ops: [{ op: "mesh.box", name: "caja" }, { op: "material.create", name: "tela", photo: { color: "tela.png", size: 0.5 } }, { op: "material.assign", target: "caja", material: "tela" }], look: { view: "front", size: 128 } })).ok)
  assert.equal(photosHere(), had + 1, "el principal ya la tiene")
  const [one] = photosAfter(had)
  assert.ok(one.data.words.buffer instanceof SharedArrayBuffer)
  await Promise.all(["a", "b", "c"].map((agent) => desk.look({ agent, view: "right", size: 512 })))
  assert.equal(photosHere(), had + 1, "y nadie la ha vuelto a leer")
})

/** Lo que cambia de una vez a otra sin que cambie lo que dice. */
const steady = (v: any): any => JSON.parse(JSON.stringify(v, (key, x) => (key === "ms" || key === "time" || key === "png" ? undefined : x)))

test("por los hilos se contesta lo mismo que en uno solo, también los errores", async () => {
  const solo = new Kulture(root()), { k, desk } = fresh(), photo = drawing(300, 400, [90, 60, 120, 280, [60, 90, 160]])
  open.push(solo)
  for (const x of [solo, k]) {
    mkdirSync(join(x.root, "proyectos"), { recursive: true })
    writeFileSync(join(x.root, "proyectos", "foto.png"), photo)
  }
  const same = async (what: string, action: "do" | "ask" | "look" | "history" | "session", req: any) => {
    const get = async (f: () => unknown) => { try { return await f() } catch (e: any) { return { thrown: { code: e.code, message: e.message, details: e.details } } } }
    const a: any = await get(() => (solo as any)[action](structuredClone(req))), b: any = await get(() => (desk as any)[action](structuredClone(req)))
    assert.deepEqual(steady(b), steady(a), what)
    assert.equal(!!b.png, !!a.png, what)
    if (a.png) assert.ok(Buffer.compare(a.png, b.png) === 0, `${what}: la imagen es la misma`)
    return b
  }
  await same("un guion con imagen", "do", { script: EVERYTHING, look: true })
  await same("un lote", "do", { ops: [{ op: "mesh.box", name: "b", size: 0.3 }, { op: "object.transform", target: "b", move: [0, 1, 0] }] })
  await same("una operación que falla", "do", { ops: [{ op: "mesh.box", name: "c" }, { op: "mesh.bevel", target: "nadie", width: 0.1 }] })
  await same("un guion que falla", "do", { script: "mesh.box('z'); noexiste()" })
  await same("en seco", "do", { dryRun: true, ops: [{ op: "mesh.box", name: "seco" }] })
  await same("un parámetro que no hay", "do", { opps: [] })
  await same("una vista que no hay", "look", { view: "arriba" })
  for (const q of [{ what: "scene" }, { what: "object", id: "piedra" }, { what: "measure", a: "piedra", b: "caja" }, { what: "materials" }, { what: "contacts" }, { what: "critique" }, { what: "history" }, { what: "nada" }]) await same(`ask ${q.what}`, "ask", q)
  await same("una vista", "look", { view: "right", size: 300 })
  await same("cuatro", "look", { size: 200 })
  await same("deshacer", "history", { action: "undo" })
  await same("rehacer", "history", { action: "redo" })
  await same("la foto", "do", { ops: [{ op: "object.delete", target: ["piedra", "copia", "caja", "huesos", "brazo", "b", "ojo", "foco"] }, { op: "camera.match", image: "foto.png", view: "front", height: 0.7 }, { op: "mesh.box", name: "mueble", size: [0.34, 0.2, 0.7], at: [0, 0, 0.35] }] })
  const first = await same("compararse", "ask", { what: "compare" })
  await same("acercarse", "do", { ops: [{ op: "object.transform", target: "mueble", scale: [0.9, 1, 1] }], look: { compare: true } })
  const second = await same("y otra vez", "look", { compare: true })
  assert.equal(second.info.before, first.score, "se acuerda de cómo quedó la vez anterior")
  await same("variantes", "do", { script: "mesh.box('mueble', { size: [args.w, 0.2, 0.7], at: [0, 0, 0.35] })", variants: [{ name: "a", args: { w: 0.2 } }, { name: "b", args: { w: 0.3 } }], look: { size: 160 } })
  await same("quedarse con la mejor", "do", { keep: "best" })
  await same("y con otra que no hay", "do", { keep: "c" })
  assert.deepEqual(steady(k.doc.history.map((h) => [h.seq, h.label, h.agent, h.ops])), steady(solo.doc.history.map((h) => [h.seq, h.label, h.agent, h.ops])))
  // Guardar escribe lo mismo, y lo que se abre también es lo mismo
  const files = [solo, k].map((x) => join(x.root, "proyectos", "igual.kulture.json"))
  solo.io({ action: "save", file: "igual" })
  assert.equal((await desk.io({ action: "save", file: "igual" })).file, files[1])
  const [a, b] = files.map((f) => JSON.parse(readFileSync(f, "utf8"), (key, x) => (key === "savedAt" || key === "rev" ? 0 : x)))
  assert.deepEqual(b, a)
  assert.equal(k.doc.isDirty(), false)
  const uid = k.doc.uid
  assert.equal((await desk.io({ action: "open", file: "igual" })).ok, true)
  assert.notEqual(k.doc.uid, uid)
  assert.equal(k.doc.isDirty(), false)
  await same("lo abierto", "ask", { what: "object", id: "mueble" }).catch(() => {}) // el otro sigue con el suyo: aquí solo importa que conteste
  assert.equal(((await desk.ask({ what: "object", id: "mueble" })) as any).id, "mueble")
})

/** Un guion que tarda alrededor de un segundo. */
const SLOW = "let n = 0; for (let i = 0; i < 2500000; i++) n += i % 3; mesh.box('tarde', { size: 0.2 })"

test("mientras una IA hace algo largo las demás preguntan y miran, y cada una ve hecho lo que pidió ella", async () => {
  const { k, desk } = fresh(), order: string[] = [], mark = <T>(name: string, p: Promise<T>) => p.then((v) => (order.push(name), v))
  await desk.do({ agent: "ana", ops: [{ op: "mesh.box", name: "caja" }] })
  // Con los hilos ya en marcha: arrancar uno tarda lo que el guion
  await Promise.all(["ana", "blas", "caro"].map((agent) => desk.look({ agent, view: "front", size: 128 })))
  const long = mark("ana hace", desk.do({ agent: "ana", script: SLOW }))
  const [scene, , own, next] = await Promise.all([
    mark("blas mide", desk.ask({ agent: "blas", what: "scene" })), mark("blas mira", desk.look({ agent: "blas", view: "front", size: 200 })),
    mark("ana mide", desk.ask({ agent: "ana", what: "object", id: "tarde" })), mark("blas hace", desk.do({ agent: "blas", ops: [{ op: "mesh.box", name: "otra" }] })), long,
  ])
  assert.deepEqual(new Set(order.slice(0, 2)), new Set(["blas mide", "blas mira"]), order.join(", "))
  assert.equal(((scene as any).objects as unknown[]).length, 1, "ve la escena como estaba")
  assert.equal((own as any).id, "tarde", "ana espera a lo suyo y lo ve hecho")
  assert.ok(next.ok)
  assert.deepEqual(k.doc.history.slice(1).map((h) => h.agent), ["ana", "ana", "blas"], "los cambios, por orden de llegada")
  assert.deepEqual([...k.doc.state.objects.keys()], ["caja", "tarde", "otra"], "y cada uno sobre el anterior")
})

test("una pregunta corta va antes que las formas que ha pedido el visor", async () => {
  const { k, desk } = fresh(), order: string[] = []
  await desk.do({ script: "for (let i = 0; i < 12; i++) mesh.sphere('b' + i, { radius: 0.3, segments: 200, rings: 100, at: [i, 0, 0] })" })
  const shapes = [...k.doc.state.objects.values()].map((o) => desk.buffer("geometry", o.id, o.meshRev).then((b) => (order.push("forma"), assert.ok(b))))
  await desk.ask({ what: "scene" }).then(() => order.push("pregunta"))
  await Promise.all(shapes)
  assert.ok(order.indexOf("pregunta") < 4, order.join(", "))
})

test("las reservas se respetan aunque se pidan a la vez que el trabajo", async () => {
  const { k, desk } = fresh()
  await desk.do({ agent: "ana", ops: [{ op: "mesh.box", name: "mesa" }, { op: "mesh.box", name: "silla", at: [2, 0, 0] }] })
  const [reserved, refused, free] = await Promise.all([desk.session({ agent: "ana", reserve: "mesa" }), desk.do({ agent: "blas", ops: [{ op: "object.transform", target: "mesa", move: [1, 0, 0] }] }), desk.do({ agent: "blas", ops: [{ op: "object.transform", target: "silla", move: [1, 0, 0] }] })])
  assert.deepEqual(reserved.reserved, ["mesa"])
  assert.deepEqual([refused.ok, refused.error.code], [false, "reserved"])
  assert.equal(free.ok, true, JSON.stringify(free.error))
  assert.match(free.warnings.join(" "), /silla.*«ana» hace poco/)
  assert.equal((await desk.ask({ what: "scene" }) as any).reserved[0].name, "ana")
  assert.equal(k.agents.get("blas")!.ops, 1, "la que se rechazó no cuenta como hecha")
})

test("el visor lo ve en directo: cada operación con lo que hace falta para dibujarla, y quien llega a mitad lo pide todo al final", async () => {
  const { k, desk } = fresh(), events: any[] = [], off = k.on((e) => events.push(e))
  const solo = new Kulture(root()), alone: any[] = []
  open.push(solo)
  solo.on((e) => alone.push(e))
  // El grupo del que cuelga la pieza es de antes: lo que cuente la operación no lo nombra
  const group = { ops: [{ op: "object.empty", name: "grupo", at: [0, 3, 0] }, { op: "object.transform", target: "grupo", scale: 3 }] }
  await desk.do(group)
  solo.do(group)
  events.length = alone.length = 0
  const script = "for (let i = 0; i < 60; i++) mesh.box('c', { size: 0.1, at: [i, 0, 0] }); material.create({ name: 'm', preset: 'marble' }); object.parent('c', { parent: 'grupo' }); material.assign('c', { material: 'm' })"
  const going = desk.do({ agent: "ana", script }), shapes: Promise<Buffer | null>[] = [], skins: ReturnType<Desk["texture"]>[] = [], kinds: string[] = []
  // Lo que pide el visor en cuanto se entera, cuando el cambio aún no está guardado
  k.on((e) => {
    if (e.type !== "op") return
    const o = (e.objects as any[]).findLast((x) => x.kind === "mesh")
    kinds.push(k.doc.state.objects.has(o.id) ? "guardado" : "a medias")
    shapes.push(desk.buffer("geometry", o.id, o.meshRev))
    if (o.tex) skins.push(desk.texture(o.tex.key, "color", 256))
  })
  assert.ok((await going).ok)
  solo.do({ agent: "ana", script })
  const told = (list: any[]) => steady(list.filter((e) => e.type === "op" || e.type === "commit").map(({ id: _i, doc: _d, color: _c, objects, ...e }) => ({ ...e, objects: objects?.map((o: any) => ({ ...o, rev: 0, meshRev: 0, geo: 0, tex: o.tex && { ...o.tex, key: 0 } })), materials: e.materials?.map((m: any) => ({ ...m, rev: 0 })) })))
  assert.deepEqual(told(events), told(alone))
  // Contarlo por el camino no le quita nada al documento: lo que se creó a mitad del lote está
  const kept = (x: Kulture) => ({ materials: [...x.doc.state.materials.values()].map((m) => ({ ...m, rev: 0 })), objects: [...x.doc.state.objects.values()].map((o) => [o.id, o.parent, o.materials, o.t]) })
  equal(kept(k), kept(solo), "el documento queda igual que sin nadie mirando")
  assert.ok(kinds.includes("a medias"), kinds.join(", "))
  for (const s of await Promise.all(shapes)) assert.ok(s && s.length > 400)
  // Cuelga de un grupo que se agranda: su textura sale a la escala que le toca, también pedida a medias
  const [mine, sole] = await Promise.all([skins[0], solo.textureMap(alone.flatMap((e) => (e.type === "op" ? e.objects : [])).find((o: any) => o.tex).tex.key, "color", 256)])
  assert.ok(mine!.data.length === 256 * 256 * 4 && Buffer.compare(mine!.data, sole!.data) === 0)
  assert.equal(events.filter((e) => e.type === "sync").length, 0)
  // Se conecta alguien con el trabajo empezado: su primera petición es anterior al cambio
  events.length = 0
  const late = desk.do({ agent: "ana", script: SLOW }), state = await desk.state()
  assert.equal(state.objects.some((o: any) => o.id === "tarde"), false)
  assert.ok((await late).ok)
  assert.deepEqual(events.filter((e) => ["commit", "sync"].includes(e.type)).map((e) => e.type), ["commit", "sync"])
  assert.equal((await desk.state()).objects.some((o: any) => o.id === "tarde"), true)
  off()
})

test("si un ayudante se para se dice, el documento queda como estaba y el siguiente trabaja", async () => {
  const { k, desk } = fresh()
  await desk.do({ ops: [{ op: "mesh.box", name: "caja" }] })
  const events: string[] = []
  k.on((e) => events.push(e.type as string))
  const { state } = k.doc, work = desk.do({ script: SLOW }), queued = desk.do({ ops: [{ op: "mesh.box", name: "luego" }] })
  await new Promise((r) => setTimeout(r, 20))
  for (const h of (desk as any).helpers.all) if (h.jobs.size) void h.worker.terminate()
  await assert.rejects(work, (e: any) => e.code === "internal" && /se ha parado/.test(e.message) && /no ha cambiado/.test(e.details.hint))
  assert.equal(k.agents.get("ia")!.current, null)
  assert.ok(events.includes("sync"), "el visor vuelve a pedirlo todo: puede haber visto algo a medias")
  assert.equal(k.doc.history.some((h) => h.state !== state && [...h.state.objects.keys()].includes("tarde")), false)
  assert.ok((await queued).ok)
  assert.deepEqual([...k.doc.state.objects.keys()], ["caja", "luego"])
})

test("una captura pedida al servidor deja la pieza ligera en la escena, vestida, y se guarda con ella", async () => {
  const { k, desk } = fresh(), solo = new Kulture(root()), hacer = [{ op: "material.create", name: "rojo", color: "#c02010" }, { op: "mesh.sphere", name: "fina", radius: 0.5, segments: 64, at: [0, 0, 1], material: "rojo" }]
  open.push(solo); assert.ok((await desk.do({ agent: "ana", ops: hacer } as any)).ok); solo.do({ agent: "ana", ops: hacer } as any)
  const pide = { agent: "ana", action: "capture", target: "ligera", from: ["fina"], faces: 400, size: 256 }, r = await desk.io(pide), igual = solo.io(pide) as Record<string, any>
  assert.equal(r.ok, true); assert.equal(r.found, igual.found); assert.deepEqual(r.triangles, igual.triangles); assert.deepEqual(r.files, igual.files)
  const o = k.doc.state.objects.get("ligera")!; assert.ok(o, "la ligera está en la escena"); assert.deepEqual(o.materials, [r.material]); assert.ok(k.doc.state.materials.has(r.material)); assert.deepEqual([...k.doc.state.objects.keys()], [...solo.doc.state.objects.keys()])
  // Otra vez, sobre la que ya hay: solo cambia su ropa
  await desk.do({ agent: "ana", ops: [{ op: "material.assign", target: "ligera", material: "rojo" }] } as any); await desk.io({ agent: "ana", action: "capture", target: "ligera", from: ["fina"], size: 256 }); assert.deepEqual(k.doc.state.objects.get("ligera")!.materials, [r.material])
  // Y lo que no se puede pedir se dice igual, sin dejar nada a medias
  await assert.rejects(desk.io(pide), (e: any) => /Ya hay un objeto/.test(e.message)); await assert.rejects(desk.io({ ...pide, target: "otra", size: 77 }), /512/); assert.equal(k.doc.state.objects.has("otra"), false)
  await desk.io({ agent: "ana", action: "save", file: "con-ligera" }); const otro = new Kulture(k.root); open.push(otro); otro.io({ action: "open", file: "con-ligera" }); assert.ok(otro.doc.state.objects.has("ligera"))
})
test("guardar guarda lo que había al pedirlo: lo que se haga mientras tanto sigue sin guardar", async () => {
  const { k, desk } = fresh()
  await desk.do({ agent: "ana", script: EVERYTHING })
  const [saved, more] = await Promise.all([desk.io({ agent: "ana", action: "save", file: "uno" }), desk.do({ agent: "blas", ops: [{ op: "mesh.box", name: "nueva" }] })])
  assert.ok(more.ok && existsSync(saved.file))
  assert.equal(JSON.parse(readFileSync(saved.file, "utf8")).objects.some((o: any) => o.id === "nueva"), false)
  assert.equal(k.doc.isDirty(), true)
})

test("el servidor contesta al momento con un trabajo largo en marcha", async () => {
  const k = new Kulture(root()), server = await startServer(k, 0)
  open.push({ close: () => server.close() }, k)
  const call = (path: string, body?: unknown): Promise<any> => new Promise((ok, fail) => {
    const q = request({ host: "127.0.0.1", port: server.port, path, method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json" } : {} }, (r) => {
      let text = ""
      r.on("data", (c) => (text += c)).on("end", () => ok(JSON.parse(text)))
    })
    q.on("error", fail).end(body ? JSON.stringify(body) : undefined)
  })
  await call("/api/do", { agent: "ana", ops: [{ op: "mesh.box", name: "caja" }] })
  let going = true, answered = 0
  const long = call("/api/do", { agent: "ana", script: SLOW, look: { view: "front", size: 256 } }).finally(() => (going = false))
  while (going) {
    assert.equal((await call("/api/health")).ok, true)
    if (going) answered++
  }
  const r = await long
  assert.deepEqual([r.ok, typeof r.png, r.look.view], [true, "string", "front"])
  assert.ok(answered > 20, `contestó ${answered} veces`)
  assert.equal((await call("/api/ask", { what: "nada" })).error.code, "bad_params")
})

test("con KULTURE_THREADS=off hace lo mismo sin ayudantes", async () => {
  process.env.KULTURE_THREADS = "off"
  try {
    const { k, desk } = fresh(), events: string[] = []
    k.on((e) => events.push(e.type as string))
    const r = await desk.do({ ops: [{ op: "mesh.box", name: "caja" }], look: { size: 128, view: "front" } })
    assert.ok(r.ok && r.png.length > 100)
    assert.equal((desk as any).helpers.all.length, 0)
    assert.deepEqual(events, ["agent", "op", "commit", "look"])
    assert.equal(((await desk.ask({ what: "scene" })) as any).objects.length, 1)
    await assert.rejects(async () => desk.look({ view: "nada" }), { code: "bad_params" })
  } finally {
    delete process.env.KULTURE_THREADS
  }
})
