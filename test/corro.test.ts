// Las cuentas largas al crear: lo que se busca en una superficie, los pesos y la arcilla salen igual lo haga un hilo o varios, y sin depender del orden.

import { test } from "node:test"
import assert from "./asegura.ts"
import { once } from "node:events"
import { syncBuiltinESMExports } from "node:module"
import threads from "node:worker_threads"
import { type Vec3, hypot, hypot2, m4, v3 } from "../src/math/vec.ts"
import * as prim from "../src/mesh/primitives.ts"
import { PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { describeRegions, describeSelection, selectFaces } from "../src/mesh/select.ts"
import { type Reduced, Reducer, reduce, reduceWithin } from "../src/mesh/reduce.ts"
import { Probe, nearestOfAll, probeOf } from "../src/query/probe.ts"
import { rest } from "../src/core/rest.ts"
import { owe, tidy, tidySoon } from "../src/core/manners.ts"
import { HERE, SWEEP, W, crewOf, hostCrew, room, scratch, share } from "../src/side/pool.ts"
import { meshClay } from "../src/clay/mesher.ts"
import { isShared } from "../src/core/shared.ts"
import { blank } from "../src/look/raster.ts"
import { type Skin, applySkin, skinReach, skinTriangles, vertexMatrices } from "../src/rig/rig.ts"
import { autoWeights } from "../src/rig/weights.ts"
import { triangleTree } from "../src/render/bvh.ts"
import { soupTree } from "../src/query/split.ts"
import { FACE, makeHead } from "../src/mesh/head.ts"
import { fresh, ok } from "./ayuda.ts"

/** Números de 0 a 1 siempre iguales. */
const dice = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const same = (a: ArrayLike<number>, b: ArrayLike<number>, what: string): void => {
  assert.equal(a.length, b.length, what)
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) assert.fail(`${what}: el número ${i} es ${a[i]} y ${b[i]}`)
}
/** Lo mismo con un hilo y con cuatro. */
function both<T>(make: () => T): [T, T] {
  try {
    crewOf(1)
    const one = make()
    crewOf(4)
    return [one, make()]
  } finally {
    crewOf(4)
  }
}

test("los hilos son del principal: si se va el ayudante que los pidió, siguen trabajando para los demás", async () => {
  // El primero del archivo: aún no hay corro
  assert.equal(Atomics.load(W, HERE), 0)
  const leave = hostCrew(), code = `import { gatherSoon } from "${new URL("../src/side/pool.ts", import.meta.url).href}"\nimport { parentPort } from "node:worker_threads"\ngatherSoon()\nparentPort.on("message", () => {})\nparentPort.postMessage("ya")`
  const helper = new threads.Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`))
  try {
    await once(helper, "message")
    for (let i = 0; i < 400 && Atomics.load(W, HERE) < 3; i++) await new Promise((r) => setTimeout(r, 25))
    assert.ok(Atomics.load(W, HERE) >= 3, "no han llegado")
    await helper.terminate()
    // A los del corro estos datos no les valen: si han cogido algo, la cuenta se hace otra vez entera aquí
    const n = 4000, out = room(Float64Array, n)
    let again = 0
    share("nearestMany", ((d: { out: Float64Array }, from: number, to: number): void => { if (to - from === n) again++; for (let i = from; i < to; i++) { let x = i; for (let k = 0; k < 4000; k++) x = Math.sqrt(x + k); d.out[i] = x } }) as any, { out } as any, n)
    assert.equal(again, 1, "no queda ningún hilo")
  } finally {
    leave()
    await helper.terminate()
  }
})

test("se limpia tras un buen rato parado y no en cada pausa, y con quien manda cuentas limpian también los hilos", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  tidy()
  owe(50e6)
  tidySoon()
  t.mock.timers.tick(10_000)
  assert.ok(owe(0) >= 50e6, "ha limpiado en una pausa corta")
  t.mock.timers.tick(30_000)
  assert.ok(owe(0) < 1e6, "no ha limpiado")
  owe(150e6)
  tidySoon()
  assert.ok(owe(0) < 1e6, "con mucho de más no se espera")
  const n = 4000, before = Atomics.load(W, SWEEP)
  tidy()
  assert.equal(Atomics.load(W, SWEEP), before, "no les había mandado nada")
  share("nearestMany", ((d: { out: Float64Array }, from: number, to: number): void => { for (let i = from; i < to; i++) { let x = i; for (let k = 0; k < 4000; k++) x = Math.sqrt(x + k); d.out[i] = x } }) as any, { out: room(Float64Array, n) } as any, n)
  tidy()
  assert.equal(Atomics.load(W, SWEEP), before + 1)
})

test("la hipotenusa rápida da los mismos bits que Math.hypot", () => {
  const r = dice(7), odd = [0, -0, 1, 3, -4, 5e-324, 1e-160, 1e300, 1.7e308, Infinity, -Infinity, NaN]
  for (const a of odd) for (const b of odd) {
    assert.ok(Object.is(hypot2(a, b), Math.hypot(a, b)), `${a}, ${b}`)
    for (const c of odd) assert.ok(Object.is(hypot(a, b, c), Math.hypot(a, b, c)), `${a}, ${b}, ${c}`)
  }
  for (let i = 0; i < 200_000; i++) {
    const a = (r() - 0.5) * 10 ** (r() * 6 - 5), b = r() - 0.5, c = (r() - 0.5) * 10 ** (r() * 3 - 2)
    if (hypot(a, b, c) !== Math.hypot(a, b, c) || hypot2(a, c) !== Math.hypot(a, c)) assert.fail(`${a}, ${b}, ${c}`)
  }
})

/** Hace algo con el reloj corriendo mucho: el corro cree que todo tarda y reparte hasta lo más pequeño, como en un PC ahogado. */
function hurried<T>(work: () => T): T {
  const now = performance.now.bind(performance)
  let ahead = 0
  crewOf(4)
  // Que hayan llegado todos: hasta entonces no hay a quién dárselo
  const m = prim.torus(1, 0.4, 200, 100), P = trianglesOf(m, 30)
  for (const until = now() + 20_000; Atomics.load(W, HERE) < 3 && now() < until; ) new Probe(P.positions, P.normals).nearestMany(m.P)
  performance.now = () => now() + (ahead += 40)
  try {
    return work()
  } finally {
    performance.now = now
  }
}

test("una piel en su pose sale igual la haga quien la haga, también si es pequeña, y su caja no necesita la malla", () => {
  const r = dice(31), bones = 5, mats = Float32Array.from({ length: bones * 16 }, (_, i) => (i % 16 === 15 ? 1 : i % 16 > 11 ? r() - 0.5 : i % 5 === 0 ? 0.8 + 0.3 * r() : (r() - 0.5) * 0.4)), bind = [0.9, 0.1, 0, 0, -0.1, 1.1, 0.2, 0, 0, -0.2, 1, 0, 0.3, -0.4, 1.2, 1], W = [0, 1, 0, 0, -1, 0, 0.1, 0, 0, 0, 2, 0, 5, 6, 7, 1]
  for (const n of [1, 40, 84, 90, 1500, 2100, 9000, 30_000]) {
    const P = Float64Array.from({ length: n * 3 }, () => r() * 2 - 1), idx = Uint16Array.from({ length: n * 4 }, () => Math.floor(r() * bones)), w = Float32Array.from({ length: n * 4 }, (_, i) => (i >> 2) % 17 === 3 ? 0 : i % 4 === 3 && (i >> 2) % 2 ? 0 : r())
    for (let v = 0; v < n; v++) { const s = w[v * 4] + w[v * 4 + 1] + w[v * 4 + 2] + w[v * 4 + 3]; if (s) for (let j = 0; j < 4; j++) w[v * 4 + j] /= s }
    const skin = { rig: "", mode: "auto", n, idx, w, bind, mats } as unknown as Skin, L = vertexMatrices(skin), want = new Float64Array(n * 3)
    for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) want[v * 3 + k] = L[v * 12 + k] * P[v * 3] + L[v * 12 + 3 + k] * P[v * 3 + 1] + L[v * 12 + 6 + k] * P[v * 3 + 2] + L[v * 12 + 9 + k]
    const got = applySkin(P, skin), off = got.reduce((m, x, i) => Math.max(m, Math.abs(x - want[i])), 0)
    assert.ok(off < 1e-12, `${n} vértices: se aparta ${off}`)
    // Muchas veces: casi siempre acaba antes el que reparte, y entonces no se ve
    for (const other of hurried(() => Array.from({ length: n < 2000 ? 300 : 3 }, () => applySkin(P, skin)))) same(got, other, `${n} vértices, con prisa y sin ella`)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], box = hurried(() => skinReach(P, skin, W))
    for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) { const x = W[k] * got[v * 3] + W[k + 4] * got[v * 3 + 1] + W[k + 8] * got[v * 3 + 2] + W[k + 12]; lo[k] = Math.min(lo[k], x); hi[k] = Math.max(hi[k], x) }
    // La caja se mide con otra cuenta (rig/pull.ts), para no hacer la malla: cuadra hasta el redondeo
    box.flat().forEach((x, i) => assert.ok(Math.abs(x - [...lo, ...hi][i]) < 1e-12, `la caja de ${n} vértices: el número ${i} es ${x} y ${[...lo, ...hi][i]}`))
    const vert = Uint32Array.from({ length: n }, (_, i) => (i * 7) % n), Q = Float32Array.from({ length: n * 3 }, (_, i) => P[vert[(i / 3) | 0] * 3 + (i % 3)]), N = Float32Array.from({ length: n * 3 }, () => r() - 0.5), quick = hurried(() => skinTriangles(Q, N, vert, skin)), slow = skinTriangles(Q, N, vert, skin)
    same(quick.positions, slow.positions, `las esquinas de ${n}`)
    same(quick.normals, slow.normals, `las normales de ${n}`)
    assert.ok(quick.positions.some((x) => x !== 0))
  }
})

test("en el canto de una tapa gana la cara que mira de frente, se pregunte en el orden que se pregunte", () => {
  // Un poco por encima del canto y bastante por fuera: lo más cercano es el canto, que es de la tapa y del costado. El costado mira más hacia el punto
  const m = prim.cylinder({ radius: 0.06, height: 0.4, segments: 60 }), t = trianglesOf(m, 30), top = m.bbox().max[2], n = 200
  const asks = Array.from({ length: n }, (_, i): Vec3 => { const a = (2 * Math.PI * (i + 0.37)) / n; return [0.1 * Math.cos(a), 0.1 * Math.sin(a), top + 0.004] })
  const probe = new Probe(t.positions, t.normals), once = asks.map((q) => probe.nearest(q)!)
  once.forEach((h, i) => assert.ok(Math.abs(h.normal[2]) < 0.01, `el punto ${i} ha dado con la tapa: normal ${h.normal}`))
  const other = new Probe(t.positions, t.normals), back = asks.toReversed().map((q) => other.nearest(q)!).toReversed()
  once.forEach((h, i) => assert.deepEqual([h.tri, h.u, h.v, h.t], [back[i].tri, back[i].u, back[i].v, back[i].t]))
  const many = other.nearestMany(asks.flat())
  once.forEach((h, i) => assert.deepEqual([h.tri, h.u, h.v, h.t], [many.tri[i], many.at[i * 3], many.at[i * 3 + 1], many.at[i * 3 + 2]]))
})

test("entre varias superficies, la más cercana, y por dentro de una cuenta como negativo", () => {
  const balls = [[0, 0, 0], [0.5, 0, 0], [0, 3, 0]].map((at) => { const t = trianglesOf(prim.quadSphere(0.3, 8), 180); return new Probe(t.positions, t.normals, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1]) }), r = dice(3)
  const asks = Array.from({ length: 400 }, (): Vec3 => [r() * 1.2 - 0.4, r() - 0.5, r() - 0.5]), got = nearestOfAll(balls, asks.flat())
  asks.forEach((q, i) => {
    const each = balls.map((b) => { const h = b.nearest(q)!; return { h, d: v3.dot(v3.sub(q, h.point), h.normal) < 0 ? -h.t : h.t } }), best = each.reduce((a, b) => (b.d < a.d ? b : a))
    assert.deepEqual(got[i]!.point, best.h.point)
  })
})

test("con un hilo o con cuatro sale lo mismo, bit a bit", () => {
  const t = trianglesOf(prim.quadSphere(1, 60), 180), r = dice(11), asks = Float64Array.from({ length: 240_000 }, () => r() * 3 - 1.5)
  const [a, b] = both(() => new Probe(t.positions, t.normals).nearestMany(asks))
  same(a.tri, b.tri, "triángulos")
  same(a.at, b.at, "sitios")
  const parts = [{ name: "tronco", shape: "limb", mode: "add", path: [[0, 0, 0.9], [0.02, 0, 1.2], [0, 0.03, 1.5]], radius: [0.16, 0.13, 0.17], front: [0.1, 0.09, 0.12] }, { name: "brazo", shape: "capsule", mode: "add", from: [0.17, 0, 1.45], to: [0.4, 0, 1.0], radius: 0.05, radius2: 0.035 }, { name: "cabeza", shape: "ellipsoid", mode: "add", at: [0, 0, 1.75], radii: [0.09, 0.11, 0.13] }, { name: "hueco", shape: "sphere", mode: "subtract", at: [0, -0.15, 1.2], radius: 0.08 }] as any
  const [c, d] = both(() => meshClay({ parts, blend: 0.04, resolution: 150, mirror: 0 }))
  assert.ok(c.nf > 20_000)
  same(c.P, d.P, "arcilla")
  same(c.FV, d.FV, "caras de la arcilla")
  assert.deepEqual([c.regions, Array.from(c.FR)], [d.regions, Array.from(d.FR)])
  const bone = (name: string, parent: string | null, head: Vec3, tail: Vec3, more = {}) => ({ name, parent, head, tail, ...more }), bones = [bone("tronco", null, [0, 0, 0.9], [0, 0, 1.5]), bone("cabeza", "tronco", [0, 0, 1.55], [0, 0, 1.85], { rigid: true }), bone("brazo.l", "tronco", [0.17, 0, 1.45], [0.4, 0, 1]), bone("brazo.r", "tronco", [-0.17, 0, 1.45], [-0.4, 0, 1])] as any
  const [e, f] = both(() => autoWeights(c.P, bones, { triangles: trianglesOf(c, 180).positions as Float32Array, FO: c.FO, FV: c.FV, smooth: 3 }))
  same(e.idx, f.idx, "huesos")
  same(e.w, f.w, "pesos")
  for (let v = 0; v < c.nv; v += 97) assert.ok(Math.abs(e.w[v * 4] + e.w[v * 4 + 1] + e.w[v * 4 + 2] + e.w[v * 4 + 3] - 1) < 1e-5)
})

test("si un hilo falla, quien lo pidió acaba la cuenta", () => {
  crewOf(4)
  const n = 4000, slow = (d: { out: Float64Array }, from: number, to: number): void => { for (let i = from; i < to; i++) { let x = i; for (let k = 0; k < 4000; k++) x = Math.sqrt(x + k); d.out[i] = x } }
  // Los hilos del corro harán la cuenta de ese nombre, que con estos datos no puede; aquí, la nuestra, que sí
  for (let turn = 0; turn < 4; turn++) {
    const out = room(Float64Array, n), alone = new Float64Array(n)
    share("nearestMany", slow as any, { out } as any, n)
    slow({ out: alone }, 0, n)
    same(out, alone, `vuelta ${turn}`)
  }
  assert.ok(Atomics.load(W, HERE) > 0, "el corro no ha llegado a arrancar")
})

test("cada región se describe igual de una pasada que una a una", () => {
  const m = prim.cylinder({ radius: 0.3, height: 1, segments: 24, rings: 3 }), all = describeRegions(m)
  assert.deepEqual([...all.keys()].sort(), Object.keys(m.regionCounts()).sort())
  for (const [name, d] of all) { const { regions, ...one } = describeSelection(m, selectFaces(m, { region: name })); assert.deepEqual(d, one); assert.deepEqual(regions, { [name]: one.count }) }
})

test("reducir varias mallas a la vez quita siempre donde menos se nota, y repetir con otro límite no arrastra nada", () => {
  const list = [prim.quadSphere(1, 10), prim.torus(1, 0.3, 30, 14), prim.quadSphere(0.4, 8), prim.torus(0.5, 0.2, 18, 10), prim.quadSphere(1, 10)].map((mesh) => ({ mesh })), total = 1500
  // A mano: en cada paso, la primera de las que menos cuestan
  const all = list.map((i) => new Reducer(i)), next = all.map((r) => r.peek())
  for (let n = all.reduce((a, r) => a + r.count, 0); n > total; ) { let k = 0; for (let i = 1; i < all.length; i++) if (next[i] < next[k]) k = i; const was = all[k].count; all[k].step(); n -= was - all[k].count; next[k] = n > total ? all[k].peek() : 0 }
  reduce(list, total).forEach((r, i) => { const by = all[i].finish(); same(r.mesh.P, by.mesh.P, `malla ${i}`); same(r.mesh.FV, by.mesh.FV, `caras ${i}`) })
  const first = new Reducer(list[1], true), run = (r: Reducer): PolyMesh => { while (r.peek() < Infinity) r.step(); return r.finish().mesh }
  run(first.again(0.05))
  const tight = run(first.again(0.004)), plain = run(new Reducer({ ...list[1], limit: 0.004 }))
  same(tight.P, plain.P, "con otro límite")
  assert.ok(tight.nf < list[1].mesh.nf * 2)
  const { gone } = reduceWithin(list, 0, 0.01)
  for (const d of gone) assert.ok(d.max <= 0.0102)
})

/** Una superficie sin dos sitios iguales. */
const lumpy = (m: PolyMesh, k = 0.004): PolyMesh => { const next = dice(m.nv); return m.withPositions(Float64Array.from(m.P, (x) => x + k * next())) }

test("reducir por franjas a la vez deja la misma malla que de una en una, con un hilo y con cuatro", () => {
  const big = lumpy(prim.quadSphere(1, 72)), tail = lumpy(prim.torus(1, 0.3, 200, 60)), flat = lumpy(prim.plane([2, 1], [180, 90])), P = flat.P
  const sheet = new PolyMesh(flat.P, flat.FO, flat.FV, Array.from({ length: flat.nf }, (_, f) => (P[flat.FV[flat.FO[f]] * 3] > 0.31 ? 1 : 0)), flat.FM, ["una", "otra"])
  const alone = (input: ConstructorParameters<typeof Reducer>[0], faces: number): Reduced => { const r = new Reducer(input); while (r.count > faces && r.peek() < Infinity) r.step(); return r.finish() }
  for (const [name, input, faces] of [["bola", { mesh: big }, 9000], ["anillo", { mesh: tail, limit: 0.004 }, 0], ["paño con dos regiones, patrón y bordes", { mesh: sheet, pattern: P }, 5000]] as const) {
    const by = alone(input, faces)
    for (const n of [1, 4]) {
      crewOf(n)
      const r = reduce([input], faces)[0]
      assert.ok(r.mesh.nf < input.mesh.nf, name)
      same(r.mesh.P, by.mesh.P, `${name}, ${n} hilos: vértices`)
      same(r.mesh.FV, by.mesh.FV, `${name}, ${n} hilos: caras`)
      same(r.mesh.FR, by.mesh.FR, `${name}, ${n} hilos: regiones`)
      if (by.pattern) same(r.pattern!, by.pattern, `${name}, ${n} hilos: patrón`)
    }
  }
  crewOf(4)
  // Y de verdad ha ido por franjas: casi todo se quita ahí
  scratch(() => {
    const r = new Reducer({ mesh: big }, true).again(undefined, true), cost = r.sample().cost.sort(), from = r.count
    assert.ok(r.waits)
    assert.ok(r.rush(cost[cost.length >> 1]))
    assert.ok(r.count < from * 0.75, `solo ha quitado ${from - r.count} de ${from}`)
  })
})

test("los árboles, la cabeza y el afinado salen igual con un hilo que con cuatro", () => {
  const soup = trianglesOf(lumpy(prim.quadSphere(1, 90)), 30).positions
  const [a, b] = both(() => soupTree(soup)), by = triangleTree(soup)
  // Y el mismo que hace el trazador
  for (const t of [b, by]) { same(a.nodesI, t.nodesI, "nodos"); same(a.order, t.order, "orden") }
  // Cada triángulo, en una hoja, y cada caja dentro de la de encima
  const seen = new Uint8Array(a.order.length)
  for (let n = 0; n < a.nodesI.length / 8; n++) {
    const first = a.nodesI[n * 8 + 6], count = a.nodesI[n * 8 + 7]
    if (count) for (let i = first; i < first + count; i++) seen[a.order[i]]++
    else for (const c of [first, first + 1]) for (let k = 0; k < 3; k++) assert.ok(a.nodesF[c * 8 + k] >= a.nodesF[n * 8 + k] && a.nodesF[c * 8 + 3 + k] <= a.nodesF[n * 8 + 3 + k])
  }
  assert.ok(seen.every((n) => n === 1))
  const [h, g] = both(() => { const h = makeHead(FACE, [], 0.4); return { P: h.mesh.P, shut: h.posed({ up: [1, 0], low: [0, 0.4] }).flat() } })
  same(h.P, g.P, "cabeza")
  same(h.shut, g.shut, "párpados")
})

test("los pesos de lo que se vuelve a vincular solo se calculan si alguien los mira", () => {
  const k = fresh(), at = (id: string) => (k.doc.state.objects.get(id) as any).skin
  ok(k.do({ ops: [{ op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1, segments: 16, rings: 12, at: [0, 0, 0.5] }, { op: "rig.create", name: "huesos", bones: [{ name: "a", head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "rig.bind", target: "tubo", rig: "huesos" }] }))
  ok(k.do({ ops: [{ op: "rig.edit", target: "huesos", set: [{ bone: "b", head: [0, 0, 0.4] }] }] }))
  const lazy = at("tubo"), later = Object.getOwnPropertyDescriptor(lazy, "w")!.get
  assert.ok(later, "se han calculado sin que nadie los pida")
  ok(k.do({ ops: [{ op: "rig.bind", target: "tubo", rig: "huesos" }] }))
  same(lazy.w, at("tubo").w, "pesos")
  same(lazy.idx, at("tubo").idx, "huesos")
})

test("la memoria de los hilos se presta: muchas cuentas seguidas no la amontonan", () => {
  crewOf(4)
  const lists = (): number => process.memoryUsage().arrayBuffers / 1e6, probes = [0, 0.7, 1.4].map((x) => { const t = trianglesOf(prim.quadSphere(0.5, 80), 180); return new Probe(t.positions, t.normals, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]) }), r = dice(5), asks = Float64Array.from({ length: 24_000 }, (_, i) => (i % 3 === 1 ? 0.6 + r() * 0.4 : i % 3 ? r() * 0.4 : r() * 2.4 - 0.5))
  const first = nearestOfAll(probes, asks), was = lists()
  let last = first
  for (let turn = 0; turn < 30; turn++) last = nearestOfAll(probes, asks)
  assert.deepEqual(last, first)
  assert.ok(lists() - was < 200, `han quedado ${Math.round(lists() - was)} MB de más`)
})

test("cuando se deja de trabajar, se suelta lo que solo servía para el trabajo", async () => {
  crewOf(4)
  tidy()
  const held = (): number => process.memoryUsage().arrayBuffers / 1e6, t = trianglesOf(prim.quadSphere(0.5, 200), 180), asks = Float64Array.from({ length: 30_000 }, (_, i) => Math.sin(i))
  tidy()
  const was = held(), use = (): number => { probeOf(t).nearestMany(asks); return held() - was }
  const busy = use()
  assert.ok(busy > 40, "la prueba no ocupa bastante para notarlo")
  // Lo mirado en esta vuelta no se suelta hasta la siguiente
  await new Promise(setImmediate)
  rest()
  tidy()
  assert.ok(held() - was < 15, `siguen ${Math.round(held() - was)} MB de más, de ${Math.round(busy)}`)
  // Y se rehace si vuelve a hacer falta
  assert.ok(probeOf(t).nearest([0, 0, 1]))
})

test("un guion largo avisa a los hilos por un solo canal: uno abierto guarda todo lo que se avisa después, con sus listas", async () => {
  crewOf(4)
  const real = threads.BroadcastChannel, t = trianglesOf(prim.quadSphere(0.5, 60), 180), probe = new Probe(t.positions, t.normals), asks = Float64Array.from({ length: 60_000 }, (_, i) => Math.sin(i))
  let opened = 0, sent = 0
  threads.BroadcastChannel = class extends real {
    constructor(name: string) { super(name); opened++ }
    override postMessage(m: unknown): void { sent++; super.postMessage(m) }
  }
  syncBuiltinESMExports()
  try {
    // Una sola tarea, como un guion: nada de lo que se cierra al descansar se cierra por el camino
    for (let k = 0; k < 30; k++) probe.nearestMany(asks)
    assert.ok(sent >= 10, `solo se ha avisado ${sent} veces`)
    assert.equal(opened, 1)
    await new Promise((r) => setTimeout(r, 20))
    for (let k = 0; k < 10; k++) probe.nearestMany(asks)
    assert.equal(opened, 2, "al acabar una tarea se cierra")
  } finally {
    threads.BroadcastChannel = real
    syncBuiltinESMExports()
  }
})

test("doblar una malla con sus huesos da lo mismo con un hilo que con varios, y lo pequeño tampoco se pierde", () => {
  const n = 60_000, bones = 5, mats = new Float32Array(bones * 16), P = Float64Array.from({ length: n * 3 }, (_, i) => Math.sin(i * 0.37)), N = new Float32Array(n * 3), idx = new Uint16Array(n * 4), w = new Float32Array(n * 4), vert = Uint32Array.from({ length: n }, (_, i) => (i * 7) % n)
  for (let b = 0; b < bones; b++) mats.set(m4.compose([b * 0.1, -0.2 * b, 0.3], [20 * b, 10, 5 * b], [1, 1 + 0.1 * b, 1]), b * 16)
  for (let v = 0; v < n; v++) {
    N[v * 3 + (v % 3)] = 1
    // Tramos enteros con un hueso, otros repartidos y alguno suelto, sin ninguno
    const rigid = v % 1000 < 400
    for (let j = 0; j < 4; j++) (idx[v * 4 + j] = rigid ? (v / 1000) % bones | 0 : (v + j) % bones), (w[v * 4 + j] = v % 5000 === 4999 ? 0 : rigid ? (j ? 0 : 1) : 0.25)
  }
  const skin = { rig: "r", mode: "own", n, idx, w, bind: m4.compose([0.3, 0, 1], [0, 30, 0], [2, 2, 2]), mats } as any, L = vertexMatrices(skin)
  const [[p, c], [p4, c4]] = [1, 4].map((k) => { crewOf(k); try { return [applySkin(P, skin), skinTriangles(Float32Array.from(P), N, vert, skin)] as const } finally { crewOf(4) } })
  assert.deepEqual(p4, p)
  assert.deepEqual(c4, c)
  for (let v = 0; v < n; v += 137) for (let k = 0; k < 3; k++) assert.equal(p[v * 3 + k], L[v * 12 + k] * P[v * 3] + L[v * 12 + 3 + k] * P[v * 3 + 1] + L[v * 12 + 6 + k] * P[v * 3 + 2] + L[v * 12 + 9 + k])
  // Donde escriben varios hilos tiene que ser la misma memoria para todos, por poca que sea: una lista corriente les llegaría copiada
  const small = skinTriangles(Float32Array.from(P.subarray(0, 30)), N.subarray(0, 30), vert.subarray(0, 10), skin), seen = blank(8, 6)
  for (const l of [applySkin(P, { ...skin, n: 9 }), small.positions, small.normals, seen.depth, seen.who, seen.tri, seen.bary]) assert.ok(isShared(l))
})
