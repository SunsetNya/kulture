// Lo que cuesta calcular se hace una vez para todos los hilos: el segundo ayudante recibe los triángulos y los cantos del primero, en la misma memoria, y
// cuando una malla deja de usarse lo suyo se suelta en todos. Y los triángulos: cada esquina distinta una vez, y desplegados salen como siempre.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads"
import { trim, watch } from "../src/core/attic.ts"
import { common, commonSize, forgetCommon, forgetOf, hearNews, listenIn, newTurns, newsAfter, openCommon, passing, standUp } from "../src/core/common.ts"
import { crosses, gid } from "../src/core/ident.ts"
import { isShared } from "../src/core/shared.ts"
import { shownTriangles, textureMesh, textureTriangles } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { type PolyMesh, cornerNormals, hasTriangles, toTriangles, triangulateFace, trianglesOf } from "../src/mesh/mesh.ts"
import { TriBuffers } from "../src/mesh/triangles.ts"
import { quadSphere } from "../src/mesh/primitives.ts"
import { Desk } from "../src/side/desk.ts"
import { Link } from "../src/side/link.ts"
import { atlasOf } from "../src/tex/atlas.ts"
import { Baker, bakeInput } from "../src/tex/baker.ts"

const open: { close(): Promise<void> }[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const engine = (): Kulture => { roots.push(mkdtempSync(join(tmpdir(), "kulture-comun-"))); const k = new Kulture(roots.at(-1)!); open.push(k); return k }

/** Como se hacían antes: nueve números por triángulo, cada esquina con lo suyo. */
function plainly(m: PolyMesh, smooth: number): { positions: number[]; normals: number[]; triFace: number[]; triVert: number[] } {
  const N = smooth > 0.5 ? cornerNormals(m, smooth) : null, F = m.faceNormals(), out = { positions: [] as number[], normals: [] as number[], triFace: [] as number[], triVert: [] as number[] }
  for (let f = 0; f < m.nf; f++) {
    const cut: number[] = []
    triangulateFace(m, f, cut)
    cut.forEach((v, i) => {
      const k = m.FV.indexOf(v, m.FO[f])
      out.positions.push(...m.vert(v).map(Math.fround))
      out.normals.push(...[0, 1, 2].map((c) => Math.fround(N ? N[k * 3 + c] : F[f * 3 + c])))
      out.triVert.push(v)
      if (i % 3 === 0) out.triFace.push(f)
    })
  }
  return out
}

test("los triángulos desplegados son los de siempre, y juntos ocupan mucho menos", () => {
  const k = engine(), r = k.do({ script: "mesh.sphere('bola', { segments: 48, rings: 24 }); mesh.box('caja'); mesh.bevel('caja', { width: 0.05, segments: 3 }); mesh.cylinder('lata', { segments: 40 })" }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  for (const id of ["bola", "caja", "lata"]) for (const smooth of [0, 30, 180]) {
    const m = k.doc.state.objects.get(id)!.mesh!, t = toTriangles(m, smooth), was = plainly(m, smooth)
    for (const key of ["positions", "normals", "triFace", "triVert"] as const) assert.deepEqual([...t[key]], was[key], `${id}, ${smooth}°, ${key}`)
  }
  const t = trianglesOf(quadSphere(1, 40), 180), before = t.triFace.length * 90
  assert.ok(t.vert.length === quadSphere(1, 40).nv, "en algo suave, una esquina por vértice")
  assert.ok(t.bytes < 0.4 * before, `${t.bytes} de ${before}`)
})

test("al posar, todo cambia de sitio menos los triángulos, y las listas desplegadas no se acumulan", () => {
  const k = engine(), r = k.do({ script: "mesh.cylinder('brazo', { radius: 0.05, height: 1, segments: 24, at: [0, 0, 0.5] }); mesh.loopcut('brazo', { edges: { where: 'abs(d.z) > 0.9' }, cuts: 12 }); rig.create('h', { bones: [{ name: 'a', head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: 'b', parent: 'a', head: [0, 0, 0.5], tail: [0, 0, 1] }], bind: ['brazo'] }); rig.pose('h', { bones: { b: { rotate: [60, 0, 0] } } })" }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const o = k.doc.state.objects.get("brazo")!, shown = shownTriangles(o), rest = textureTriangles(o)
  assert.ok(shown.corner === rest.corner && shown.triFace === rest.triFace && shown.P !== rest.P)
  assert.ok(Math.max(...shown.positions) !== Math.max(...rest.positions))
  // Desplegar muchas no guarda más que las últimas
  const many = Array.from({ length: 60 }, () => new TriBuffers(new Uint32Array(3e5), new Uint32Array(1), new Float32Array(3), new Float32Array(3), new Uint32Array(1e5), new Uint16Array(1e5)))
  for (const t of many) assert.equal(t.positions.length, 9e5)
  assert.ok(many.filter((t) => (t as any).flat.positions).length <= 45, "ciento sesenta megas como mucho")
})

test("lo que un hilo ha calculado llega al otro en la misma memoria, y se suelta en los dos", () => {
  const { port1, port2 } = new MessageChannel(), here = new Link<any, any>(port1), mesh = quadSphere(1, 40), other = new Map<number, object>()
  forgetCommon()
  const loose = quadSphere(1, 41)
  common(loose, "prueba", () => ({ l: new Float32Array(9000) }))
  assert.equal(commonSize().things, 0, "lo que no ha cruzado no se apunta: se va con su malla")
  for (const _ of here.send({}, { mesh }));
  receiveMessageOnPort(port2)
  const tri = trianglesOf(mesh, 50), field = common(mesh.P, "canto", () => ({ cell: 3, list: new Uint32Array(9000).fill(7) }))
  assert.ok(isShared(tri.P) && isShared(field.list) && commonSize().things === 2)
  assert.equal(common(mesh.P, "canto", () => assert.fail("ya estaba hecho")), field)
  const news = structuredClone(newsAfter(0)), kept = news.made.map((m) => m.key)
  assert.deepEqual(kept.sort(), [`${gid(mesh)} tri 50`, `${gid(mesh.P)} canto`].sort())
  // Como si fuera otro hilo: vacío, y lo aprende
  forgetCommon()
  hearNews(news, (l, id) => other.set(id, l))
  const again = common(mesh, "tri 50", () => assert.fail("lo trae el otro")) as TriBuffers
  assert.ok(again instanceof TriBuffers && again !== tri && again.P.buffer.byteLength === tri.P.buffer.byteLength)
  tri.P[0] = 123
  assert.equal(again.P[0], 123, "es la misma memoria")
  assert.deepEqual(again.positions.slice(3), tri.positions.slice(3))
  // La malla sale de la escena: lo suyo se va, y se cuenta
  mesh.shelve(new Set())
  assert.equal(commonSize().things, 0)
  assert.ok(newsAfter(0).gone.includes(gid(mesh)))
  port1.close()
  port2.close()
})

test("por la mesa, el segundo ayudante no repite lo del primero", async () => {
  const k = engine(), desk = new Desk(k), helpers = (desk as any).helpers
  open.unshift(desk)
  await desk.do({ script: "mesh.sphere('bola', { segments: 200, rings: 100 }); material.create({ name: 'gastado', layers: [{ name: 'cantos', set: { color: '#ffffff' }, mask: { edges: {} } }] }); material.assign('bola', { material: 'gastado' })" })
  const a = await desk.look({ view: "front", size: 128 }), had = commonSize()
  assert.ok(had.things >= 2 && had.bytes > 5e5, JSON.stringify(newsAfter(0).made.map((m) => m.key)))
  // Los demás miran a la vez: nadie añade nada
  const [b] = await Promise.all(["b", "c"].map((agent) => desk.look({ agent, view: "front", size: 128 })))
  assert.ok(helpers.all.length > 1 && Buffer.compare(a.png, b.png) === 0)
  assert.deepEqual(commonSize(), had)
  // Y al cambiarla, lo de antes no se queda
  await desk.do({ ops: [{ op: "mesh.deform", target: "bola", kind: "inflate", amount: 0.1 }] })
  await desk.look({ view: "front", size: 128 })
  assert.ok(commonSize().bytes < 1.3 * had.bytes, JSON.stringify([had, commonSize()]))
})

test("dos hilos que necesitan lo mismo a la vez: lo hace uno y el otro lo espera", async () => {
  const at = (file: string): string => new URL(`../src/core/${file}`, import.meta.url).href
  const code = `
    import { parentPort, workerData } from "node:worker_threads"
    import { common, openCommon, sitDown } from "${at("common.ts")}"
    import { adopt, crosses } from "${at("ident.ts")}"
    const { turns, me, seen, slow } = workerData, of = {}
    adopt(of, 77); crosses(of); openCommon(); sitDown(turns, me, "prueba")
    // Los dos salen a la vez
    Atomics.add(seen, 0, 1)
    while (Atomics.load(seen, 0) < 2);
    const make = (n) => () => { Atomics.add(seen, 1, 1); for (const end = Date.now() + slow; Date.now() < end; ); return new Float32Array(9000).fill(n) }
    // Uno ya tiene algo hecho; el otro, que no ha parado, se entera al ir a hacerlo
    const step = (n) => { Atomics.add(seen, 2, 1); while (Atomics.load(seen, 2) < n); }
    if (me === 1) common(of, "de antes", make(4))
    step(2)
    const old = common(of, "de antes", make(4))
    step(4)
    const big = common(of, "grande", make(5)), nested = common(of, "fuera", () => common(of, "dentro", make(6)))
    parentPort.postMessage([old[0], big[8999], nested[0], big.buffer instanceof SharedArrayBuffer])
    setTimeout(() => process.exit(0), 50)`
  const turns = newTurns(), seen = new Int32Array(new SharedArrayBuffer(12))
  const said = await Promise.all([1, 2].map((me) => new Promise((ok, fail) => {
    const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { workerData: { turns, me, seen, slow: 150 } })
    w.on("message", ok)
    w.on("error", fail)
  })))
  assert.deepEqual(said, [[4, 5, 6, true], [4, 5, 6, true]])
  assert.equal(seen[1], 3, "cada cosa se ha hecho una sola vez")
  assert.ok(turns.every((t) => t === 0), "y no queda ningún turno cogido")
  // Un hilo que se va a medias no deja a los demás esperando
  turns[9] = 3
  standUp(turns, 3)
  assert.equal(turns[9], 0)
})

test("lo que se prepara sin parar se reparte: cada cosa le toca a uno, y quien llega tarde encuentra lo hecho", async () => {
  const at = (file: string): string => new URL(`../src/core/${file}`, import.meta.url).href
  const code = `
    import { parentPort, workerData } from "node:worker_threads"
    import { catchUp, commons, offer, openCommon, sitDown, splitWork } from "${at("common.ts")}"
    import { adopt, crosses } from "${at("ident.ts")}"
    const { turns, me, late } = workerData, things = Array.from({ length: 12 }, (_, i) => { const o = {}; adopt(o, 900 + i); crosses(o); return o })
    openCommon(); sitDown(turns, me, "reparto")
    parentPort.on("message", async () => {
      catchUp()
      const lacking = things.map((_, i) => i).filter((i) => !commons(things[i], "hecho").length), { mine, done, others } = splitWork(lacking.map((i) => "hacer " + i))
      await Promise.all(lacking.map(async (i, n) => {
        if (!mine[n]) return
        await new Promise((r) => setTimeout(r, 20 + 10 * i))
        offer(things[i], "hecho", new Float32Array(new SharedArrayBuffer(40000)).fill(i))
        done(n)
      }))
      await others()
      parentPort.postMessage({ mine: lacking.filter((_, n) => mine[n]), got: things.map((o) => commons(o, "hecho")[0]?.[5] ?? null) })
    })
    parentPort.postMessage("listo")`
  const turns = newTurns(), deaf = listenIn("reparto"), all: Worker[] = []
  const hire = async (me: number): Promise<Worker> => { const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { workerData: { turns, me } }); all.push(w); await once(w, "message"); return w }
  const ask = async (w: Worker): Promise<{ mine: number[]; got: number[] }> => { const said = once(w, "message"); w.postMessage(0); return (await said)[0] }
  try {
    const [a, b] = await Promise.all([hire(1), hire(2)]), [x, y] = await Promise.all([ask(a), ask(b)]), whole = Array.from({ length: 12 }, (_, i) => i)
    assert.deepEqual([...x.mine, ...y.mine].sort((p, q) => p - q), whole, "cada cosa, una vez y uno solo")
    assert.deepEqual([x.got, y.got], [whole, whole], "y los dos acaban con todas")
    // Los que las hicieron ya no están: quien llega nuevo las tiene igual, por el hilo principal
    await Promise.all([a.terminate(), b.terminate()])
    const z = await ask(await hire(3))
    assert.deepEqual([z.mine, z.got], [[], whole])
    assert.ok(turns.every((t) => t === 0))
  } finally {
    deaf()
    for (const w of all) await w.terminate()
    forgetCommon()
  }
})

test("tener hechos los triángulos con un ángulo no es tenerlos con otro que se escribe parecido", () => {
  openCommon()
  try {
    const m = quadSphere(1, 40)
    crosses(m)
    trianglesOf(m, 30)
    assert.deepEqual([30, 3].map((a) => hasTriangles(m, a)), [true, false])
    forgetOf([gid(m)])
    assert.equal(commonSize().things, 0)
  } finally {
    forgetCommon()
  }
})

test("lo que se calcula de paso para hornear una textura se suelta al darla por hecha, y lo que ya había se queda", async () => {
  const k = engine(), r = k.do({ script: "mesh.sphere('bola', { segments: 160, rings: 80 }); material.create('m', { color: '#884422', layers: [{ name: 'canto', set: { color: '#ffffff' }, mask: { edges: { width: 0.02 } } }] }); material.assign('bola', { material: 'm' })" }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const { port1, port2 } = new MessageChannel(), one = new Link<any, any>(port1)
  for (const _ of one.send({}, k.doc.state));
  const o = k.doc.state.objects.get("bola")!, tri = textureTriangles(o), before = commonSize()
  assert.ok(before.things > 0)
  const [input, leave] = passing(() => bakeInput(k.doc.state, o, 256))
  assert.equal(textureTriangles(o), tri)
  assert.ok(commonSize().bytes > before.bytes, "los cantos están apuntados")
  assert.ok([input.corner, input.P, input.N, input.uv, input.prep.edges!.seg].every(isShared), "todo lo que va al hilo que hornea es la misma memoria")
  leave()
  assert.ok(commonSize().bytes <= before.bytes)
  assert.equal(atlasOf(textureMesh(o), tri).uv, input.uv, "mientras alguien use un desplegado, es el mismo")
  port1.close()
  port2.close()
})

test("los hilos que hornean se van al rato de no hacer nada, y vuelven si hacen falta", async () => {
  const k = engine(), r = k.do({ script: "mesh.sphere('bola'); material.create('m', { layers: [{ name: 'c', set: { color: '#ff0000' }, mask: { noise: { size: 0.2 } } }] }); material.assign('bola', { material: 'm' })" }) as any, rest = Baker.rest
  assert.ok(r.ok, JSON.stringify(r.error))
  Baker.rest = 60
  const baker = new Baker(), o = k.doc.state.objects.get("bola")!, bake = () => baker.bake("a", () => bakeInput(k.doc.state, o, 256)), hands = (): number => (baker as any).workers.length
  try {
    const one = await bake()
    assert.equal(hands(), 1)
    assert.equal(await bake(), one, "lo recién hecho está guardado")
    await new Promise((ok) => setTimeout(ok, 400))
    assert.equal(hands(), 0)
    const two = await bake()
    assert.ok(two !== one)
    assert.deepEqual(two.maps.color, one.maps.color)
  } finally {
    Baker.rest = rest
    await baker.close()
  }
})

test("lo que cuelga de cada malla no se queda entre un trabajo y otro, y vuelve a salir igual", () => {
  watch(true)
  const all = Array.from({ length: 12 }, (_, i) => quadSphere(1 + i, 150)), first = [...all[0].faceNormals().slice(0, 9)], area = all[0].faceAreas()[5], edges = all[0].edges()
  for (const m of all) (m.faceNormals(), m.edges())
  trim()
  const kept = all.filter((m) => (m as any)._normals).length
  assert.ok(kept < 12 && kept > 0 && !(all[0] as any)._edges, `quedan ${kept}`)
  assert.deepEqual([...all[0].faceNormals().slice(0, 9)], first)
  assert.equal(all[0].faceAreas()[5], area)
  assert.deepEqual(all[0].edges(), edges)
  // Un guion hace y deshace miles: de esas no se apunta ninguna
  watch(false)
  const more = Array.from({ length: 12 }, (_, i) => quadSphere(1 + i, 150))
  for (const m of more) m.edges()
  trim()
  assert.ok(more.every((m) => (m as any)._edges))
})
