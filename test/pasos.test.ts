// Los pasos de la tela en WebAssembly: que hagan las cuentas que dicen, y que la tela salga igual con un hilo que con cuatro, sin atravesar nada ni dar de sí.

import { test } from "node:test"
import assert from "./asegura.ts"
import { assemble, each, f32, get, set, v4 } from "../src/math/wasm.ts"
import { BEND, EDGE, FACE, MID, PAIR, TETHER, TOUCH, machine } from "../src/cloth/steps.ts"
import { buildCollider } from "../src/cloth/collider.ts"
import { type ClothJob, FABRICS, simulate } from "../src/cloth/solver.ts"
import { crewOf } from "../src/side/pool.ts"
import { m4 } from "../src/math/vec.ts"
import * as prim from "../src/mesh/primitives.ts"

const dice = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)

test("el ensamblador deja lo que se le escribe, y lo mal escrito no compila", () => {
  const sum = assemble([{ name: "sum", takes: ["i32", "i32"], gives: "f32", body: ([at, end], local) => { const v = local("v128"), t = local("f32"); return [each(at, end, 16, [set(v, v4.load(get(at))), set(t, f32.add(get(t), f32.max(v4.lane(get(v), 1), v4.lane(get(v), 3))))]), get(t)] } }], 4)
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true }), run = new WebAssembly.Instance(sum, { m: { m: memory } }).exports as { sum: (a: number, b: number) => number }
  new Float32Array(memory.buffer).set([9, 1, 9, 2, 9, 5, 9, -3, 9, 0.5, 9, 0.25])
  assert.equal(run.sum(0, 48), 7.5)
  assert.throws(() => assemble([{ name: "x", takes: ["i32"], gives: "f32", body: ([a]) => get(a) }], 4), WebAssembly.CompileError)
})

test("cada paso hace la misma cuenta que escrita a mano", () => {
  const nv = 60, r = dice(4), { buffer, steps } = machine(200_000), F = new Float32Array(buffer), I = new Int32Array(buffer), V = nv * 16, Q = V * 2, L = V * 3
  const x = Array.from({ length: nv }, () => [r(), r(), r()]), v = Array.from({ length: nv }, () => [r() - 0.5, r() - 0.5, r() - 0.5]), w = Array.from({ length: nv }, (_, i) => (i % 9 ? 1 + r() : 0))
  const load = (): void => { for (let i = 0; i < nv; i++) (F.set([...x[i], w[i]], i * 4), F.set([...v[i], 0], V / 4 + i * 4), F.set([...x[i].map((c) => c - 0.001), w[i]], Q / 4 + i * 4)) }
  const near = (want: number[][], from: number, what: string): void => { want.forEach((p, i) => p.forEach((c, k) => assert.ok(Math.abs(F[from / 4 + i * 4 + k] - c) < 2e-5 * (1 + Math.abs(c)), `${what}, vértice ${i}: ${F[from / 4 + i * 4 + k]} y ${c}`))); for (let i = 0; i < nv; i++) assert.equal(F[i * 4 + 3], Math.fround(w[i]), `${what} cambia lo que pesa un vértice`) }
  const copy = (): number[][] => x.map((p) => [...p]), sub = (a: number[], b: number[]): number[] => a.map((c, k) => c - b[k]), len = (a: number[]): number => Math.sqrt(a.reduce((s, c) => s + c * c, 0)), dot = (a: number[], b: number[]): number => a.reduce((s, c, k) => s + c * b[k], 0), some = (n: number): number[] => { const s = new Set<number>(); while (s.size < n) s.add(Math.floor(r() * nv)); return [...s] }
  const go = (from: number[], much: number, to: number[]): number[] => to.map((c, k) => c + from[k] * much)

  load()
  let X = copy(), at = L / 4
  for (let q = 0; q < 40; q++, at += BEND / 4) {
    const p = some(4), k = p.map(() => r() - 0.5), s = p.map((i) => (w[i] ? (r() - 0.5) * 0.2 : 0)), sum = [0, 1, 2].map((c) => p.reduce((t, i, j) => t + k[j] * X[i][c], 0))
    I.set(p.map((i) => i * 16), at); F.set(k, at + 4); F.set(s, at + 8)
    p.forEach((i, j) => (X[i] = go(sum, s[j], X[i])))
  }
  steps.bends(L, at * 4)
  near(X, 0, "dobleces")

  load(); X = copy(); at = L / 4
  for (let q = 0; q < 60; q++, at += EDGE / 4) {
    const [a, b] = some(2), long = 0.3 + r() * 0.2, give = w[a] + w[b] + 0.1, d = sub(X[a], X[b]), l = len(d), k = (long - l) / give / l
    I.set([a * 16, b * 16], at); F.set([long, give, w[a], w[b]], at + 2)
    X[a] = go(d, k * w[a], X[a]); X[b] = go(d, -k * w[b], X[b])
  }
  steps.threads(L, at * 4)
  near(X, 0, "hilos")

  load(); X = copy(); at = L / 4
  for (let q = 0; q < 30; q++, at += TETHER / 4) {
    const [a, h] = some(2), most = 0.2 + r() * 0.3, d = sub(X[a], X[h]), l = len(d)
    I.set([a * 16, h * 16], at); F[at + 2] = most
    if (l > most) X[a] = go(d, most / l, X[h])
  }
  steps.tethers(L, at * 4)
  near(X, 0, "correas")

  load(); X = copy(); at = L / 4
  for (let q = 0; q < 60; q++, at += PAIR / 4) {
    const [a, b] = some(2), d = sub(X[a], X[b]), l = len(d), sum = w[a] + w[b]
    I.set([a * 16, b * 16], at)
    if (l < 0.6 && sum) { const k = ((0.6 - l) / l / sum) * 0.5; X[a] = go(d, k * w[a], X[a]); X[b] = go(d, -k * w[b], X[b]) }
  }
  steps.layers(L, at * 4, 0.6)
  near(X, 0, "capas")

  load(); X = copy(); at = L / 4
  for (let q = 0; q < 40; q++, at += MID / 4) {
    const [a, b] = some(2), n0 = [r() - 0.5, r() - 0.5, r() - 0.5], n = n0.map((c) => c / len(n0)), high = r() * 0.6, deep = high - dot(n, X[a].map((c, k) => (c + X[b][k]) / 2)), sum = w[a] + w[b]
    I.set([a * 16, b * 16], at); F.set([...n, high], at + 2)
    if (deep > 0 && sum) { X[a] = go(n, (2 * deep * w[a]) / sum, X[a]); X[b] = go(n, (2 * deep * w[b]) / sum, X[b]) }
  }
  steps.mids(L, at * 4)
  near(X, 0, "mitades")

  load(); X = copy(); at = L / 4
  for (let q = 0; q < 40; q++, at += TOUCH / 4) {
    const [a] = some(1), n0 = [r() - 0.5, r() - 0.5, r() - 0.5], n = n0.map((c) => c / len(n0)), high = r() * 0.6, deep = high - dot(n, X[a])
    I[at] = a * 16; F.set([...n, high], at + 1)
    if (deep <= 0) continue
    X[a] = go(n, deep, X[a])
    const m = X[a].map((c, k) => c - (x[a][k] - 0.001)), s = go(n, -dot(m, n), m)
    X[a] = go(s, -Math.min(1, (0.5 * deep) / len(s)), X[a])
  }
  steps.touches(L, at * 4, Q, 0.5)
  near(X, 0, "roces")

  load(); at = L / 4
  const faces = Array.from({ length: 30 }, () => some(3)), cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], U = v.map((p) => [...p])
  for (const f of faces) (I.set(f.map((i) => i * 16), at), (at += FACE / 4))
  const vol = faces.reduce((s, [a, b, c]) => s + dot(x[a], cross(x[b], x[c])), 0)
  assert.ok(Math.abs(steps.volume(L, at * 4) - vol) < 1e-4)
  for (const f of faces) { const n = cross(sub(x[f[1]], x[f[0]]), sub(x[f[2]], x[f[0]])); for (const i of f) U[i] = go(n, 0.3 * w[i], U[i]) }
  steps.inflate(L, at * 4, V, 0.3)
  near(U, V, "presión")

  load()
  X = x.map((p, i) => { const fall = [0, 0, -0.01].map((g, k) => (v[i][k] + g) * 0.9), l = len(fall), s = l > 0.4 ? 0.4 / l : 1; return w[i] ? go(fall, s * 0.01, p) : [...p] })
  steps.advance(0, V, V, Q, 0, 0, -0.01, 0.01, 0.9, 0.4)
  near(X, 0, "caída")
  near(x, Q, "de dónde salía")
  steps.settle(0, V, V, Q, 100)
  X.forEach((p, i) => p.forEach((c, k) => assert.ok(Math.abs(F[V / 4 + i * 4 + k] - (c - x[i][k]) * 100) < 1e-3)))
})

/** Un paño que cae sobre una bola. */
const draped = (cells: number, detail: number): ClothJob => {
  const m = prim.plane([0.8, 0.8], [cells, cells]), pattern = m, start = Float64Array.from(m.P, (v, i) => (i % 3 === 2 ? 0.36 : v))
  return { pattern, start, detail, fabric: FABRICS.cotton, collider: buildCollider([{ mesh: prim.quadSphere(0.3, 40), world: m4.identity() }]), gap: 0.002, gravity: [0, 0, -9.81], seconds: 1.2, self: true, seed: 3 }
}

test("un paño sobre una bola: igual con un hilo que con cuatro, sin atravesarla y sin dar de sí", () => {
  crewOf(1)
  const one = simulate(draped(2, 0.02))
  crewOf(4)
  const four = simulate(draped(2, 0.02)), again = simulate(draped(2, 0.02))
  assert.equal(Buffer.compare(Buffer.from(one.positions.buffer), Buffer.from(four.positions.buffer)), 0, "cambia con los hilos")
  assert.equal(Buffer.compare(Buffer.from(four.positions.buffer), Buffer.from(again.positions.buffer)), 0, "cambia de una vez a otra")
  assert.equal(four.stats.inside, 0)
  assert.ok(four.stats.contacts > 1000 && four.stats.stretch < 0.02, `tocan ${four.stats.contacts}, se estira ${four.stats.stretch}`)
  for (let i = 0; i < four.positions.length; i += 3) assert.ok(Math.hypot(four.positions[i], four.positions[i + 1], four.positions[i + 2]) > 0.2995)
})

test("una tela que ya viene más fina que lo pedido no se simula dos veces con la misma malla", () => {
  const r = simulate({ ...draped(60, 0.03), seconds: 0.4 })
  assert.equal(r.stats.levels, 1)
  assert.equal(r.stats.inside, 0)
})

test("al posarse sobre algo, la tela no deja marcado el contorno de donde descansa", () => {
  const r = simulate({ ...draped(2, 0.02), fabric: FABRICS.wool, gap: 0.0045 }), P = r.positions, high = (i: number): number => Math.hypot(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) - 0.3
  let steep = 0
  for (const key of r.pattern.edges().keys()) {
    const [a, b] = r.pattern.edgeFromKey(key), long = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])
    if (P[a * 3 + 2] > 0.05 && high(a) < 0.0052 && high(b) < 0.0052) steep = Math.max(steep, Math.abs(high(a) - high(b)) / long)
  }
  assert.ok(steep < 0.16, `entre dos puntos vecinos sube ${steep.toFixed(3)} por metro`)
  assert.equal(r.stats.inside, 0)
})
