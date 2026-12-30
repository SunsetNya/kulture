// Lo que no hace falta calcular, no se calcula, y lo que se calcula por otro camino sale igual: los pesos y los rayos, los paños, la arcilla, los dibujos, las uñas y
// las cuentas de un guion.

import { beforeEach, test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { type Vec3, v3 } from "../src/math/vec.ts"
import * as prim from "../src/mesh/primitives.ts"
import { PolyMesh, cornerNormals, cornersIn, trianglesOf } from "../src/mesh/mesh.ts"
import { imprint } from "../src/mesh/imprint.ts"
import { readOutline } from "../src/mesh/outline.ts"
import { compileClay, normalizePart } from "../src/clay/sdf.ts"
import { forgetKept, printOfList, digest, write } from "../src/core/memo.ts"
import { quickBVH } from "../src/query/quick.ts"
import { rays, widen } from "../src/query/wide.ts"
import { Probe, nearestOfAll } from "../src/query/probe.ts"
import { NEAR, blender } from "../src/rig/pulls.ts"
import { benchFor, settleLine } from "../src/rig/ease.ts"
import { weightsWait } from "../src/rig/rig.ts"

beforeEach(() => forgetKept())
const dice = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const skinOf = (k: ReturnType<typeof fresh>, id: string): any => k.doc.state.objects.get(id)!.skin

/** Una pata con tres huesos y un tubo suelto a cada lado. */
const LEGS = [
  { op: "mesh.cylinder", name: "pata", radius: 0.1, height: 1, segments: 16, rings: 12, at: [0, 0, 0.5] }, { op: "mesh.cylinder", name: "bota", radius: 0.12, height: 0.3, segments: 16, rings: 6, at: [0, 0, 0.15] },
  { op: "rig.create", name: "huesos", bones: [{ name: "a", head: [0, 0, 1], tail: [0, 0, 0.6] }, { name: "b", parent: "a", head: [0, 0, 0.6], tail: [0, 0, 0.2] }, { name: "c", parent: "b", head: [0, 0, 0.2], tail: [0, 0, 0] }] },
]

test("en un guion, los pesos de unos huesos elegidos esperan a que alguien los mire, y contestan lo mismo", () => {
  const k = fresh(), now = fresh()
  ok(k.do({ ops: LEGS } as any)); ok(now.do({ ops: LEGS } as any))
  const direct = ok(now.do({ ops: [{ op: "rig.bind", target: "bota", rig: "huesos", only: ["b"] }] } as any)).results[0]
  assert.equal(weightsWait(skinOf(now, "bota")), false, "fuera de un guion se calculan ya")
  ok(k.do({ script: `rig.bind({ target: "bota", rig: "huesos", only: ["b"] })` }))
  assert.equal(weightsWait(skinOf(k, "bota")), true, "nadie los ha mirado")
  assert.deepEqual([...skinOf(k, "bota").w], [...skinOf(now, "bota").w])
  // Quien lee el recuento, lo tiene; y sin elegir huesos se calculan, que de ahí sale el aviso de los que no llevan nada
  assert.deepEqual(ok(k.do({ script: `return rig.bind({ target: "bota", rig: "huesos", only: ["b"] }).bound[0].influence` })).value, direct.bound[0].influence)
  ok(k.do({ script: `rig.bind({ target: "bota", rig: "huesos" })` }))
  assert.equal(weightsWait(skinOf(k, "bota")), false)
})

test("buscar los dedos no calcula los pesos de lo que no puede llevar la mano", () => {
  const k = fresh(), X = 0.27
  ok(k.do({ ops: [
    { op: "clay.create", name: "mano", resolution: 84, blend: 0.004, parts: [
      { name: "palma", shape: "box", at: [X, 0, 0.812], size: [0.026, 0.084, 0.088], round: 0.013 }, { name: "muneca", shape: "capsule", from: [X, 0.004, 0.88], to: [X, 0, 0.83], radius: 0.024 },
      { name: "tenar", shape: "ellipsoid", at: [X - 0.008, -0.026, 0.822], radii: [0.018, 0.02, 0.034] }, { name: "pulgar", shape: "capsule", from: [X - 0.006, -0.038, 0.818], to: [X - 0.014, -0.078, 0.762], radius: 0.0105, radius2: 0.0085 },
      ...[0.074, 0.083, 0.076, 0.06].map((l, i) => { const y = -0.039 + 0.0195 * (i + 0.5); return { name: `dedo ${i}`, shape: "capsule", from: [X, y, 0.78], to: [X, y * 1.12, 0.772 - l], radius: 0.0088, radius2: 0.0076 } }),
    ] }, { op: "clay.bake", target: "mano" }, { op: "mesh.cylinder", name: "bota", radius: 0.06, height: 0.3, at: [0.1, 0, 0.15] },
    { op: "rig.create", name: "ana", bones: [{ name: "brazo", head: [0.24, 0.01, 1.13], tail: [X, 0, 0.87] }, { name: "mano.l", parent: "brazo", head: [X, 0, 0.87], tail: [X, 0, 0.7] }, { name: "pie.l", head: [0.1, 0, 0.3], tail: [0.1, 0, 0] }] },
  ] } as any))
  // La mano también está pendiente, pero la suya sí hay que mirarla
  ok(k.do({ script: `rig.bind({ target: "bota", rig: "ana", only: ["pie.l"] }); rig.bind({ target: "mano", rig: "ana", only: ["brazo"] })` }))
  const read = { bota: 0, mano: 0 }
  for (const id of ["bota", "mano"] as const) { const sk = skinOf(k, id), { get } = Object.getOwnPropertyDescriptor(sk, "idx")!; Object.defineProperty(sk, "idx", { configurable: true, enumerable: true, get: () => (read[id]++, get!.call(sk)) }) }
  assert.equal(ok(k.do({ ops: [{ op: "rig.fingers", target: "ana", hands: ["mano.l"] }] } as any)).results[0].hands["mano.l"].fingers, 5)
  assert.ok(read.mano > 0)
  assert.equal(read.bota, 0, "ha mirado los pesos de la bota")
})

test("el rayo de los pesos contesta lo mismo que mirar los triángulos de uno en uno, se empiece por donde se empiece", () => {
  const ball = prim.uvSphere(0.5, 40, 24), P = Float64Array.from(ball.P, (x, i) => (i % 3 === 2 ? x * 2 : x * (1 + 0.3 * Math.sin(ball.P[i - (i % 3) + 2] * 14)))), pos = Float32Array.from(trianglesOf(ball.withPositions(P), 180).positions), { nodesF, nodesI, tri } = quickBVH(pos)
  /** Lo mismo, sin árbol. */
  const slow = (o: Vec3, d: Vec3, max: number): boolean => {
    for (let t = 0; t < tri.length; t += 9) {
      const e1: Vec3 = [tri[t + 3], tri[t + 4], tri[t + 5]], e2: Vec3 = [tri[t + 6], tri[t + 7], tri[t + 8]], p = v3.cross(d, e2), det = v3.dot(e1, p)
      if (Math.abs(det) < 1e-300) continue
      const s = v3.sub(o, [tri[t], tri[t + 1], tri[t + 2]]), u = v3.dot(s, p) / det, q = v3.cross(s, e1), v = v3.dot(d, q) / det, at = v3.dot(e2, q) / det
      if (u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6 && at > 0 && at < max) return true
    }
    return false
  }
  const look = rays(widen(nodesF, nodesI, tri)), R = dice(7)
  let first = 0, hits = 0
  for (let i = 0; i < 3000; i++) {
    const o: Vec3 = [R() * 2 - 1, R() * 2 - 1, R() * 2.4 - 1.2], to: Vec3 = [R() - 0.5, R() - 0.5, R() - 0.5], far = v3.dist(o, to), d = v3.scale(v3.sub(to, o), 1 / far), want = slow(o, d, far), got = look(0, ...o, ...d, far), again = look(first, ...o, ...d, far)
    assert.equal(got !== 0, want, `rayo ${i}`)
    assert.equal(again !== 0, want, `rayo ${i}, empezando por otro sitio`)
    if (got) (first = got), hits++
  }
  assert.ok(hits > 500 && hits < 2500, `${hits}`)
})

test("alisar los pesos en WebAssembly da lo mismo que vértice a vértice, hasta el último bit", () => {
  const m = prim.uvSphere(1, 30, 20), { nv, FO, FV } = m, bones = 37, R = dice(5), b = benchFor(nv, FV.length * 2, bones), { deg, adj, bone, pull, sum } = b
  for (let k = 0; k < FV.length; k++) deg[FV[k] + 1] += 2
  for (let v = 0; v < nv; v++) deg[v + 1] += deg[v]
  const fill = deg.slice(0, nv)
  for (let f = 0; f < m.nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) { const x = FV[k], y = FV[k + 1 < FO[f + 1] ? k + 1 : FO[f]]; adj[fill[x]++] = y; adj[fill[y]++] = x }
  for (let v = 0; v < nv; v++) {
    const many = Math.floor(R() * (NEAR + 1)), who = new Set<number>()
    while (who.size < many) who.add(Math.floor(R() * bones))
    const w = [...who].map(() => (v % 2 ? Math.fround(R()) : Math.ceil(R() * 3) / 4)).sort((x, y) => y - x)
    let all = 0
    for (let k = 0; k < NEAR; k++) { bone[v * NEAR + k] = [...who][k] ?? -1; pull[v * NEAR + k] = w[k] ?? 0; all += pull[v * NEAR + k] }
    sum[v] = all
  }
  const mine = { deg: deg.slice(), adj: adj.slice(), bones, doubt: new Uint8Array(nv), bone: bone.slice(), pull: pull.slice(), sum: sum.slice() }, blend = blender(mine), list = Array.from({ length: nv }, (_, v) => v).filter((v) => v % 3)
  b.line.set(list)
  settleLine(b, list.length, 5)
  for (let turn = 0; turn < 5; turn++) for (const v of turn % 2 ? list.toReversed() : list) blend(v, false)
  assert.deepEqual([...bone], [...mine.bone])
  assert.deepEqual([...pull], [...mine.pull])
  assert.deepEqual([...sum], [...mine.sum])
  assert.ok(new Set(pull).size > 1000)
})

test("un paño que cuelga solo busca la piel hasta donde le importa; lo que hay más cerca sale igual", () => {
  const balls = [0, 0.9].map((x) => { const t = trianglesOf(prim.quadSphere(0.3, 8), 180); return new Probe(t.positions, t.normals, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]) }), R = dice(4)
  const asks = Array.from({ length: 1500 }, (): Vec3 => [R() * 2 - 0.5, R() - 0.5, R() - 0.5]), all = nearestOfAll(balls, asks.flat()), close = nearestOfAll(balls, asks.flat(), 0.05)
  let some = 0, none = 0
  asks.forEach((q, i) => {
    if (balls.some((b) => b.nearest(q)!.t < 0.0499)) assert.deepEqual(close[i], all[i], `punto ${i}`), some++
    else if (balls.every((b) => b.nearest(q)!.t > 0.0501)) assert.equal(close[i], null, `punto ${i}`), none++
  })
  assert.ok(some > 150 && none > 200, `${some} y ${none}`)
})

test("un miembro estrechado a un rincón sigue midiendo fuera de él", () => {
  const [limb] = compileClay({ parts: [normalizePart({ name: "m", shape: "limb", path: [[0, 0, 0], [0.1, 0, 0.02], [0.2, 0, 0], [0.3, 0.05, 0]], radius: [0.02, 0.03, 0.02, 0.01], front: 0.02, back: 0.025 }, "m")], resolution: 60, blend: 0.004, mirror: null } as any), near = limb.narrow!(0, 0, 0, 0.004), R = dice(9)
  for (let i = 0; i < 400; i++) {
    const q = [R() * 0.4 - 0.05, R() * 0.2 - 0.1, R() * 0.2 - 0.1] as const, got = near.eval(...q)
    assert.ok(Number.isFinite(got) && got >= limb.eval(...q) - 1e-9, `en ${q}: ${got}`)
  }
})

test("las caras que un dibujo no pisa siguen tal cual, y en su orden", () => {
  const m = prim.uvSphere(1, 60, 40), r = imprint(m, readOutline({ circle: 0.2 }), { to: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1], unit: 1 } as any, { tag: "marca" })
  let same = 0
  for (let f = 0; f < r.mesh.nf; f++) {
    const a = r.mesh.face(f).map((v) => r.mesh.vert(v).join()), b = m.face(r.from[f]).map((v) => m.vert(v).join())
    if (a.join("|") === b.join("|")) same++
    if (f) assert.ok(r.from[f] >= r.from[f - 1], "el orden de las caras")
  }
  assert.ok(r.inside.some((x) => x) && same > m.nf * 0.95 && same < m.nf, `${same} de ${m.nf}`)
})

test("las esquinas que se guardan miran hacia donde siempre, y se piden una sola vez", () => {
  const m = prim.cylinder({ radius: 1, height: 1, segments: 24 }), a = cornersIn(m, 40), N = cornerNormals(m, 40)
  assert.equal(cornersIn(m, 40), a)
  assert.notEqual(cornersIn(m, 10), a)
  for (let k = 0; k < m.FV.length; k++) for (let c = 0; c < 3; c++) assert.equal(a.D[a.own[k] * 3 + c], N[k * 3 + c])
})

test("una uña sale igual tenga lo que tenga lejos el objeto", () => {
  const finger = { name: "f", shape: "limb", path: [[0, 0, 0], [0, 0, 0.02], [0, 0.0004, 0.033], [0, 0.0006, 0.045], [0, 0.0012, 0.049]], radius: [0.0081, 0.008, 0.0078, 0.0068, 0.005], front: [0.0075, 0.0072, 0.0066, 0.0052, 0.004], back: [0.0075, 0.0076, 0.0074, 0.0062, 0.0046], facing: [0, -1, 0] }
  const [alone, more] = [false, true].map((far) => {
    const k = fresh()
    ok(k.do({ ops: [{ op: "clay.create", name: "dedo", resolution: 110, blend: 0, parts: [finger] }, { op: "clay.bake", target: "dedo" }, ...(far ? [{ op: "mesh.sphere", name: "brazo", radius: 0.1, segments: 48, rings: 32, at: [0, 0, -0.4] }, { op: "object.join", target: ["dedo", "brazo"], name: "dedo" }] : [])] } as any))
    const r = ok(k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: [0, -0.02, 0.04], along: [0, 0, 1], width: 0.0105, name: "una" }] } as any)).results[0]
    return { P: k.doc.state.objects.get("una")!.mesh!.P, said: [r.finger, r.fold, r.at] }
  })
  assert.deepEqual(more.said, alone.said)
  assert.equal(more.P.length, alone.P.length)
  for (let i = 0; i < alone.P.length; i++) assert.ok(Math.abs(more.P[i] - alone.P[i]) < 1e-7)
})

test("en un dedo de gigante se mira más carne: mide lo que mide", () => {
  const nail = (scale: number): any => {
    const k = fresh(), s = (v: number[]): number[] => v.map((x) => x * scale)
    ok(k.do({ ops: [{ op: "clay.create", name: "dedo", resolution: 90, blend: 0, parts: [{ name: "f", shape: "limb", path: [s([0, 0, 0]), s([0, 0, 0.02]), s([0, 0.0006, 0.045]), s([0, 0.0012, 0.049])], radius: s([0.0081, 0.008, 0.0068, 0.005]), front: s([0.0075, 0.0072, 0.0052, 0.004]), back: s([0.0075, 0.0076, 0.0062, 0.0046]), facing: [0, -1, 0] }] }, { op: "clay.bake", target: "dedo" }] } as any))
    return ok(k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: s([0, -0.0062, 0.04]), along: [0, 0, 1], name: "una" }] } as any)).results[0]
  }
  const small = nail(1), big = nail(10)
  assert.ok(Math.abs(big.width / small.width - 10) < 0.6, `${big.width} y ${small.width}`)
  assert.ok(Math.abs(big.finger / small.finger - 10) < 0.6, `${big.finger} y ${small.finger}`)
})

test("la huella de muchas listas cortas es la misma que de una en una, y distingue hasta el signo del cero", () => {
  const print = (v: unknown): string => digest((ink) => write(ink, v)), flat = (l: number[]): string => digest((ink) => { ink.tag("n"); ink.bytes(Float64Array.from(l)) })
  for (const l of [[], [1, 2], [0.1, -0, 1e300, Infinity, NaN], Array.from({ length: 63 }, (_, i) => i / 7), Array.from({ length: 64 }, (_, i) => i / 7)]) assert.equal(print(l), flat(l))
  assert.notEqual(print([[0, 1]]), print([[-0, 1]]))
  assert.notEqual(print([[1, 2], [3]]), print([[1], [2, 3]]))
  assert.equal(printOfList(Float64Array.of(1, 2)), printOfList(Float64Array.of(1, 2)))
})

test("guion: lo que se opera con listas vale igual por el camino corto", () => {
  const value = (script: string): any => ok(fresh().do({ script })).value
  assert.deepEqual(value("const p = [1, 2, 3, 4]\nreturn [p + p, p - 1, 2 - p, p * p, p / 2, 12 / p, p % 2, p ** 2, [7] * 3, [1, 2] + [3, 4]]"), [[2, 4, 6, 8], [0, 1, 2, 3], [1, 0, -1, -2], [1, 4, 9, 16], [0.5, 1, 1.5, 2], [12, 6, 4, 3], [1, 0, 1, 0], [1, 4, 9, 16], [21], [4, 6]])
  assert.deepEqual(value("const l = []\nfor (const i of range(3)) l.push(() => i)\nreturn [l.map((f) => f()), 1 < 2, 'a' < 'b', 2 >= 3, [1, [2, 3]][1][0]]"), [[0, 1, 2], true, true, false, 2])
  const bad = (script: string): string => { const r = fresh().do({ script }) as any; assert.equal(r.ok, false, script); return r.error.message }
  assert.match(bad("return [1, 2] + [1, 2, 3]"), /listas de 2 y 3/)
  assert.match(bad("const f = () => a\nconst b = f()\nconst a = 1"), /antes de tener valor/)
  assert.match(bad("return [1, 'x'] * 2"), /No se puede hacer/)
  assert.match(bad("return [1] < 2"), /No se puede comparar/)
})
