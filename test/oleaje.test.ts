// El líquido dentro de algo que se mueve: que las olas vayan al ritmo que dice la teoría, que girar no le regale velocidad, que al inclinar la taza siga
// horizontal, y que se derrame lo que pasa del borde. Con lo de antes (llenar, verter) y lo de después (repetir, guardar) en su sitio.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { buildCollider } from "../src/cloth/collider.ts"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { flow } from "../src/fluid/solver.ts"
import type { Mover } from "../src/fluid/mover.ts"
import { type Sway, push, swayOf } from "../src/fluid/sway.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { box, cylinder, uvSphere } from "../src/mesh/primitives.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)

/** Un depósito visto desde dentro (diez centímetros de ancho, seis de agua) y lo que nota, a sesenta fotogramas por segundo. */
const L = 0.1, H = 0.06
function tank(round: boolean, cells: number, seconds: number, at: (t: number) => Sway, movers: Mover[] = [], calm = {}) {
  const h = L / cells, d = h / 2, m = round ? cylinder({ radius: L / 2, height: 0.3, segments: 40 }) : box([L, L, 0.3]), P = Array.from(m.P, (v, i) => (i % 3 === 2 ? v + 0.15 : v)), FV: number[] = [], FO = [0], start: number[] = []
  for (let f = 0; f < m.nf; f++) { FV.push(...[...m.face(f)].reverse()); FO.push(FV.length) }
  const walls = buildCollider([{ mesh: new PolyMesh(P, FO, FV, Array.from(m.FR), Array.from(m.FM), m.regions), world: m4.identity() }])
  for (let x = -L / 2 + d / 2; x < L / 2; x += d) for (let y = -L / 2 + d / 2; y < L / 2; y += d) for (let z = d / 2; z < H; z += d) if (!round || Math.hypot(x, y) < L / 2 + 2e-4) start.push(x, y, z)
  // El cuadrado, con sus paredes justo en el borde de las celdas; el redondo, lleno hasta meterse un poco en la pared
  return flow({ lo: round ? [-L / 2 - 3.37 * h, -L / 2 - 3.21 * h, -3.29 * h] : [-L / 2 - 3 * h, -L / 2 - 3 * h, -3 * h], hi: [L / 2 + 3 * h, L / 2 + 3 * h, 0.2], h, walls, gravity: [0, 0, 0], sway: { at, mid: [0, 0, 0] }, thick: 1e-6, taps: [], start, movers, seconds, fps: 60, ...calm })
}

test("una ola en un depósito va y viene con el periodo que dice la teoría", () => {
  const r = tank(false, 12, 1.6, (t) => ({ pull: [t < 0.1 ? 0.8 : 0, 0, -9.81], spin: [0, 0, 0], twist: [0, 0, 0] })), X = r.frames.map((P) => { let s = 0; for (let i = 0; i < P.length; i += 3) s += P[i]; return (s * 3) / P.length }).slice(7)
  // El vaivén que mejor casa con cómo va el centro del agua
  const k = Math.PI / L, want = (2 * Math.PI) / Math.sqrt(9.81 * k * Math.tanh(k * H)), fit = (T: number): number => { let a = 0, b = 0, mean = X.reduce((s, v) => s + v, 0) / X.length; X.forEach((v, i) => { const p = (2 * Math.PI * i) / 60 / T; a += (v - mean) * Math.cos(p); b += (v - mean) * Math.sin(p) }); return Math.hypot(a, b) / X.length }
  let best = 0, top = 0
  for (let T = 0.5 * want; T < 1.8 * want; T += 0.002) if (fit(T) > top) (top = fit(T)), (best = T)
  assert.ok(top > 3e-4, `una ola de verdad: ${top}`)
  near(best / want, 1, 0.05, "periodo")
})

test("con las paredes justo en el borde de las celdas el agua quieta sigue quieta", () => {
  const r = tank(false, 16, 0.5, (t) => ({ pull: [t < 0.1 ? 0.4 : 0, 0, -9.81], spin: [0, 0, 0], twist: [0, 0, 0] }), [], { calm: { from: 0.1, rate: 8 } })
  assert.ok(r.stats.steps < 60 && r.stats.speed < 0.012, `${r.stats.steps} pasos, ${r.stats.speed} m/s`)
})

test("girar con su recipiente sube el agua por los bordes y no le regala velocidad", () => {
  const W = 8, r = tank(true, 12, 1.5, () => ({ pull: [0, 0, -9.81], spin: [0, 0, W], twist: [0, 0, 0] })), over = (P: Float32Array, from: number, to: number): number => { const top = new Map<number, number>(); for (let i = 0; i < P.length; i += 3) { const d = Math.hypot(P[i], P[i + 1]); if (d < from || d > to) continue; const a = Math.floor((Math.atan2(P[i + 1], P[i]) / Math.PI + 1) * 4); top.set(a, Math.max(top.get(a) ?? 0, P[i + 2])) } return [...top.values()].reduce((s, v) => s + v, 0) / top.size }, mean = (from: number, to: number): number => r.frames.slice(-40).reduce((s, P) => s + over(P, from, to) / 40, 0)
  // De llano a la parábola se bambolea; sin más, se dispararía a varios metros por segundo
  assert.ok(r.stats.speed < 0.3, `corre a ${r.stats.speed}`)
  assert.equal(r.stats.lost, 0)
  const rise = mean(0.036, 0.046) - mean(0, 0.015)
  assert.ok(rise > 0.002 && rise < 0.011, `por el borde sube ${rise}; en la teoría, ${(W * W * (0.041 ** 2 - 0.01 ** 2)) / 2 / 9.81}`)
  // Lo que está quieto fuera da vueltas visto desde dentro, y así sigue: ni se acerca ni se aleja
  const e = W / 480, at = Float64Array.from([0.05, 0, 0]), v = Float64Array.from([0.05 * W * Math.sin(e), -0.05 * W * Math.cos(e), 0])
  for (let i = 0; i < 600; i++) { push({ pull: [0, 0, 0], spin: [0, 0, W], twist: [0, 0, 0] }, 1 / 240, [0, 0, 0], at, v, 1); for (let c = 0; c < 3; c++) at[c] += v[c] / 240 }
  near(Math.hypot(at[0], at[1]), 0.05, 0.004, "su sitio"); near(Math.hypot(v[0], v[1]), 0.05 * W, 0.035, "su velocidad")
})

const still = (): Sway => ({ pull: [0, 0, -9.81], spin: [0, 0, 0], twist: [0, 0, 0] }), ease = (u: number): number => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t) }
test("una bola que se hunde aparta el agua sin dejar que entre, sube el nivel lo que ocupa y todo se calma", () => {
  const R = 0.022, down = (t: number): number => 0.12 - 0.085 * ease(t / 0.6), r = tank(false, 12, 1.6, still, [{ skin: buildCollider([{ mesh: uvSphere(R, 32, 16), world: m4.translation([0, 0, 0.12]) }])!, at: (t) => m4.translation([0, 0, down(t) - 0.12]) }], { calm: { from: 0.7, rate: 3 } })
  r.frames.forEach((P, f) => { for (let i = 0; i < P.length; i += 3) assert.ok(Math.hypot(P[i], P[i + 1], P[i + 2] - down(f / 60)) > R - 2e-4, `una dentro en el fotograma ${f}`) })
  // El centro del agua: más agua arriba. Si no se perdiera sitio, el nivel subiría V/A
  const level = (P: Float32Array): number => { const top = new Map<string, number>(), w = L / 8; for (let i = 0; i < P.length; i += 3) { const k = `${Math.floor(P[i] / w)},${Math.floor(P[i + 1] / w)}`; top.set(k, Math.max(top.get(k) ?? 0, P[i + 2])) } return [...top.values()].reduce((s, v) => s + v, 0) / top.size }
  near(level(r.frames.at(-1)!) - level(r.frames[0]), ((4 / 3) * Math.PI * R ** 3) / (L * L), 0.0022, "sube")
  assert.equal(r.stats.lost, 0); assert.ok(r.stats.speed < 0.03, `y se para: ${r.stats.speed}`)
})

test("una chapa más fina que una celda empuja el agua por delante y no la deja pasar", () => {
  const X = (t: number): number => -0.03 + 0.05 * ease(t / 0.4), r = tank(false, 12, 0.4, still, [{ skin: buildCollider([{ mesh: box([0.001, 0.098, 0.14]), world: m4.translation([-0.03, 0, 0.07]) }])!, at: (t) => m4.translation([X(t) + 0.03, 0, 0]) }])
  const front = (f: number): number => { const P = r.frames[f], x = X(f / 60); let n = 0; for (let i = 0; i < P.length; i += 3) if (P[i] > x) n++; return n / (P.length / 3) }
  near(front(24), front(0), 0.04, "la misma agua delante"); assert.ok(front(0) > 0.7)
  let high = 0
  for (let i = 0; i < r.frames[24].length; i += 3) if (r.frames[24][i] > X(0.4)) high = Math.max(high, r.frames[24][i + 2])
  assert.ok(high > H + 0.02, `se amontona hasta ${high}`)
})

test("lo que llega de otra parte se ve antes de que salga, y lo apretado se suelta despacio aunque los pasos sean mínimos", () => {
  const base = { lo: [-0.05, -0.05, 0] as Vec3, hi: [0.05, 0.05, 0.1] as Vec3, h: 0.005, walls: null, gravity: [0, 0, 0] as Vec3, thick: 1e-6, taps: [] }
  // Sale a los tres centésimos: en el primer fotograma ya se dibuja, por donde venía
  const f = flow({ ...base, drops: [{ born: 0.03, p: [0, 0, 0.05], v: [1, 0, 0] }], seconds: 0.1, fps: 24 })
  assert.equal(f.frames[0].length, 3); near(f.frames[0][0], -0.03, 1e-6)
  const S: number[] = []
  for (let x = -0.01; x < 0.01; x += 0.002) for (let y = -0.01; y < 0.01; y += 0.002) for (let z = 0.04; z < 0.06; z += 0.002) S.push(x, y, z)
  const tight = flow({ ...base, start: S, seconds: 0.005, fps: 2000 })
  assert.equal(tight.frames.at(-1)!.length, S.length, "sin gravedad ni paredes no se pierde nada")
  assert.ok(tight.stats.speed < 0.08, `se abre a ${tight.stats.speed} m/s`)
})

test("lo que se nota dentro sale de cómo se mueve: acelerar, caer, dar vueltas", () => {
  const every = (f: (t: number) => number[]): ReturnType<typeof swayOf> => swayOf(Array.from({ length: 121 }, (_, k) => f(k / 60)), 60, [0.2, 0, 0]), same = (a: Vec3, b: Vec3, tol: number): void => a.forEach((v, c) => near(v, b[c], tol, `${a} contra ${b}:`))
  same(every((t) => m4.translation([t * t, 0, 0]))(1).pull, [-2, 0, -9.81], 1e-6)
  same(every((t) => m4.translation([0, 0, -4.905 * t * t]))(1).pull, [0, 0, 0], 1e-6)
  const turning = every((t) => m4.rotationEuler([0, 0, 90 * t]))(1)
  same(turning.spin, [0, 0, Math.PI / 2], 1e-6)
  // El punto desde el que se mide da vueltas a veinte centímetros: tira hacia fuera, que en sus ejes es siempre +x
  same(turning.pull, [0.2 * (Math.PI / 2) ** 2, 0, -9.81], 2e-3)
  same(every(() => m4.rotationEuler([0, 30, 0]))(1).pull, [9.81 * 0.5, 0, -9.81 * Math.cos(Math.PI / 6)], 1e-6)
})

const cup = (...ops: object[]): any => { const k: any = new Kulture(root); engines.push(k); go(k, { op: "mesh.lathe", name: "taza", profile: [[0, 0], [0.04, 0], [0.04, 0.1], [0.036, 0.1], [0.036, 0.005], [0, 0.005]], segments: 32 }, ...ops); return k }
/** La superficie en un instante, en el mundo: lo alta que está en cada punta de la taza, y su normal media. */
function top(k: any, t: number): { left: number; right: number; normal: Vec3; volume: number } {
  const s = stateAtTime(k.doc.state, t), o: any = [...s.objects.values()].find((x: any) => x.tags.includes("liquid")), m = evaluatedMesh(o), W = worldMatrix(s, o), C = worldMatrix(s, s.objects.get("taza")!), up: Vec3 = [C[8], C[9], C[10]], side: Vec3 = [C[0], C[1], C[2]], c = m4.point(C, [0, 0, 0])
  let left = -Infinity, right = -Infinity, normal: Vec3 = [0, 0, 0], volume = 0
  for (let v = 0; v < m.nv; v++) { const p = v3.sub(m4.point(W, m.vert(v)), c), x = v3.dot(p, side), z = v3.dot(p, up); if (x < -0.022) left = Math.max(left, z); if (x > 0.022) right = Math.max(right, z) }
  for (let f = 0; f < m.nf; f++) { const P = m.face(f).map((v) => m4.point(W, m.vert(v))); for (let i = 1; i + 1 < P.length; i++) { const n = v3.cross(v3.sub(P[i], P[0]), v3.sub(P[i + 1], P[0])), mid = v3.dot(v3.sub(P[0], c), up); volume += v3.dot(P[0], v3.cross(P[i], P[i + 1])) / 6; if (v3.dot(v3.norm(n), up) > 0.5 && mid > 0.02) normal = v3.add(normal, n) } }
  return { left, right, normal: v3.norm(normal), volume }
}

test("al arrancar la taza el café se queda atrás, al parar se aquieta donde estaba, y repetirlo no lo cambia", () => {
  const k = cup({ op: "fluid.fill", in: "taza", like: "coffee", level: 0.55 }, { op: "anim.tween", target: "taza", move: [0.12, 0, 0], start: 0.5, duration: 0.4 }), was = top(k, 0), r = go(k, { op: "fluid.slosh", in: "taza", detail: 9, settle: 0.8 }).results[0]
  near(r.start, 0.5, 0.05, "empieza al moverse"); assert.equal(r.spilt, 0)
  const before = top(k, 0.3)
  near(before.left, was.left, 1e-4, "antes, como estaba"); near(before.volume, was.volume, 1e-7)
  const a = [0.6, 0.65, 0.7].map((t) => top(k, t)), lean = Math.max(...a.map((x) => x.left - x.right))
  assert.ok(lean > 0.006, `se queda atrás ${lean}`)
  for (let t = 0.5; t < r.end; t += 0.1) near(top(k, t).volume / was.volume, 1, 0.12, `lo que hay en ${t}`)
  const end = top(k, r.end + 0.2)
  near(end.left, was.left, 1.5e-3, "acaba a su nivel"); near(end.right, was.right, 1.5e-3); near(end.volume / was.volume, 1, 0.03)
  const again = go(k, { op: "fluid.slosh", in: "taza", detail: 9, settle: 0.8 }).results[0]
  near(again.litres, r.litres, 1e-3); assert.equal([...k.doc.state.objects.values()].filter((o: any) => o.tags.includes("liquid")).length, 1)
  near(top(k, 0.3).left, was.left, 2e-4, "y antes sigue como estaba")
})

/** Lo que va de lo más alto a lo más bajo de la superficie, lejos de las paredes, en el mundo. */
function rough(k: any, t: number): number {
  const s = stateAtTime(k.doc.state, t), o: any = [...s.objects.values()].find((x: any) => x.tags.includes("liquid")), m = evaluatedMesh(o), W = worldMatrix(s, o), I = m4.mul(m4.invert(worldMatrix(s, s.objects.get("taza")!)), W), z: number[] = []
  for (let f = 0; f < m.nf; f++) { const v = m.face(f), P = v.map((i) => m4.point(W, m.vert(i))); if (v3.norm(v3.cross(v3.sub(P[1], P[0]), v3.sub(P[2], P[0])))[2] > 0.5) v.forEach((i, c) => { const q = m4.point(I, m.vert(i)); if (Math.hypot(q[0], q[1]) < 0.025 && q[2] > 0.012) z.push(P[c][2]) }) }
  // Sin contar alguna burbuja suelta por dentro
  z.sort((a, b) => a - b)
  return z[Math.floor(z.length * 0.98)] - z[Math.floor(z.length * 0.02)]
}

test("al inclinar la taza el líquido sigue horizontal; volcada, se derrama y se dice", () => {
  const k = cup({ op: "fluid.fill", in: "taza", like: "water", level: 0.4 }, { op: "anim.tween", target: "taza", rotate: [0, 25, 0], start: 0, duration: 0.8 }), r = go(k, { op: "fluid.slosh", in: "taza", detail: 9, settle: 1 })
  const n = top(k, r.results[0].end + 0.1).normal
  assert.ok(n[2] > 0.995, `la superficie mira a ${n}`)
  assert.equal(r.results[0].spilt, 0)
  // Y se ha ido alisando antes de acabar, en la postura en que queda
  const late = rough(k, r.results[0].end - 0.1)
  assert.ok(late < 6e-4, `antes de acabar aún sube y baja ${late}`)
  for (const back of [0.1, 0.25]) { const s = stateAtTime(k.doc.state, r.results[0].end - back), o = s.objects.get(r.results[0].id)!, m = evaluatedMesh(o), I = m4.mul(m4.invert(worldMatrix(s, s.objects.get("taza")!)), worldMatrix(s, o)); for (let v = 0; v < m.nv; v++) { const p = m4.point(I, m.vert(v)); assert.ok(Math.hypot(p[0], p[1]) < 0.0385, `un punto sale por la pared: ${p}`) } }
  const over = cup({ op: "fluid.fill", in: "taza", like: "water", level: 0.7 }, { op: "anim.tween", target: "taza", rotate: [0, 110, 0], start: 0, duration: 0.5 }), s = go(over, { op: "fluid.slosh", in: "taza", detail: 8, settle: 0.6 })
  assert.ok(s.results[0].spilt > 0.8 * s.results[0].litres, `se derraman ${s.results[0].spilt} de ${s.results[0].litres}`)
  assert.match(`${s.warnings}`, /se derraman.*acaba volcado/)
})

test("un hielo que cae en una taza quieta salpica y deja el nivel más alto; lo que pasa por fuera ni se nota", () => {
  const ice = (x: number): any => cup({ op: "fluid.fill", in: "taza", like: "coffee", level: 0.5 }, { op: "mesh.box", name: "hielo", size: 0.024, at: [x, 0.002, 0.16], rotate: [20, 30, 0] }, { op: "anim.tween", target: "hielo", move: [0, 0, -0.135], start: 0.2, duration: 0.18, ease: "in" })
  const k = ice(0.004), was = top(k, 0), r = go(k, { op: "fluid.slosh", in: "taza", detail: 9, settle: 0.8 }).results[0], end = top(k, r.end + 0.1)
  assert.ok(r.start > 0.25 && r.start < 0.36, `empieza al entrar: ${r.start}`)
  near(end.left - was.left, 0.024 ** 3 / (Math.PI * 0.036 ** 2), 0.0012, "sube lo que ocupa")
  near(r.litres, was.volume * 1000, 0.02 * was.volume * 1000); assert.ok(r.rise > 0.004, `salta ${r.rise}`)
  // Una pajita quieta, sin colgar del vaso: el agua la rodea
  const straw = cup({ op: "fluid.fill", in: "taza", like: "coffee", level: 0.5 }, { op: "mesh.cylinder", name: "pajita", radius: 0.009, height: 0.12, segments: 24, at: [-0.02, 0, 0.07] }, { op: "mesh.box", name: "hielo", size: 0.016, at: [0.016, 0.002, 0.16] }, { op: "anim.tween", target: "hielo", move: [0, 0, -0.14], start: 0.2, duration: 0.18, ease: "in" }), before = top(straw, 0).volume * 1000, s = go(straw, { op: "fluid.slosh", in: "taza", detail: 11, settle: 0.4 }).results[0], tall = 0.5 * 0.095
  near(s.litres, before - Math.PI * 0.009 ** 2 * tall * 1000 * 0.93, 0.006, "sin lo que ocupa la pajita")
  const out = ice(0.2).do({ ops: [{ op: "fluid.slosh", in: "taza" }] })
  assert.match(out.error.message, /no se mueve, ni nada dentro/)
})

test("una jarra que se inclina sirve en un vaso: lo que sale de una es lo que entra en el otro, cuando toca; y sin llegar a caer se dice", () => {
  const JUG = [{ op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.042, 0], [0.042, 0.1], [0.039, 0.1], [0.039, 0.005], [0, 0.005]], segments: 32, at: [0.085, 0, 0] }, { op: "mesh.lathe", name: "jarra", profile: [[0, 0], [0.045, 0], [0.045, 0.12], [0.041, 0.12], [0.041, 0.005], [0, 0.005]], segments: 32, at: [-0.1, 0, 0.2] }, { op: "fluid.fill", in: "jarra", like: "milk", level: 0.75 }], tip = (deg: number): object[] => [{ op: "anim.tween", target: "jarra", rotate: [0, deg, 0], start: 0.2, duration: 0.7 }, { op: "anim.tween", target: "jarra", rotate: [0, -deg, 0], start: 1.3, duration: 0.5, name: "vuelve" }]
  const k: any = new Kulture(root)
  engines.push(k)
  go(k, ...JUG, ...tip(80))
  const all = (t: number): { [in_: string]: number } => { const s = stateAtTime(k.doc.state, t), out: { [k: string]: number } = {}; for (const o of s.objects.values()) if (o.tags.includes("liquid")) { const m = evaluatedMesh(o), W = worldMatrix(s, o); let v = 0; for (let f = 0; f < m.nf; f++) { const P = m.face(f).map((i) => m4.point(W, m.vert(i))); for (let i = 1; i + 1 < P.length; i++) v += v3.dot(P[0], v3.cross(P[i], P[i + 1])) / 6 } out[o.parent!] = v * 1000 } return out }
  const full = all(0).jarra, r = go(k, { op: "fluid.pour", from: "jarra", into: "vaso", like: "milk", detail: 8 }).results[0], end = all(r.end + 0.2)
  assert.ok(r.start > 0.4 && r.start < 1, `empieza a caer en ${r.start}`)
  assert.ok(end.vaso > 0.1, `en el vaso hay ${end.vaso}`)
  near(end.vaso + r.spilt, r.litres, 0.06 * full, "entra lo que ha salido"); near(end.jarra + r.litres, full, 0.08 * full, "y en la jarra queda el resto")
  assert.ok(r.spilt < 0.08 * r.litres, `fuera caen ${r.spilt} de ${r.litres}`)
  // El chorro va por el aire de la boca de una (que da la vuelta por su base) al otro, y no antes de que la jarra lo suelte
  const s = stateAtTime(k.doc.state, r.start + 0.35), air = s.objects.get(r.id)!, m = evaluatedMesh(air), W = worldMatrix(s, air), J = worldMatrix(s, s.objects.get("jarra")!), lip = m4.point(J, [0.041, 0, 0.12])
  let top: Vec3 = [0, 0, -Infinity]
  for (let v = 0; v < m.nv; v++) { const p = m4.point(W, m.vert(v)); if (p[2] > top[2]) top = p }
  assert.ok(v3.dist(top, lip) < 0.07 && top[2] > 0.15, `se ve desde ${top}, y la boca está en ${lip}`)
  const low = (t: number): number => { const q = stateAtTime(k.doc.state, t), w = m4.point(worldMatrix(q, q.objects.get("jarra")!), [0, 0, 1]); return (Math.acos(w[2] - 0.2) * 180) / Math.PI }
  assert.ok(low(r.start) > 40, `sale cuando ya va por ${low(r.start)}°`)
  const error = (deg: number, more: object): any => { const e: any = new Kulture(root); engines.push(e); go(e, ...JUG, ...tip(deg)); const x = e.do({ ops: [{ op: "fluid.pour", from: "jarra", into: "vaso", detail: 7, ...more }] }); assert.ok(!x.ok); return x.error }
  // Con el vaso donde no es, dice dónde tendría que estar
  const off: any = new Kulture(root)
  engines.push(off)
  go(off, ...JUG, ...tip(80), { op: "object.transform", target: "vaso", move: [-0.06, 0, 0] })
  const missed = go(off, { op: "fluid.pour", from: "jarra", into: "vaso", detail: 7 })
  near(missed.results[0].lands[0], 0.085, 0.02, "por donde cae")
  assert.match(`${missed.warnings}`, /el chorro cae por \[0\.0\d+,.*pon ahí "vaso"/)
  assert.match(error(12, {}).message, /no llega a caer nada/)
  assert.match(error(80, { level: 0.5 }).message, /lo dice cómo se inclina/)
})

test("después de verter, la misma película sigue; se guarda y se abre; y sin líquido o sin moverse se explica", async () => {
  const k = cup({ op: "fluid.pour", into: "taza", like: "water", level: 0.3, detail: 7, settle: 0.4 }), poured = [...k.doc.state.objects.values()].find((o: any) => o.flow) as any, ready = poured.flow.start + (poured.flow.frames.length - 1) / 24, first = poured.flow.frames.length
  go(k, { op: "anim.tween", target: "taza", move: [0.08, 0, 0], start: ready + 0.5, duration: 0.3 })
  const r = go(k, { op: "fluid.slosh", in: "taza", detail: 7, settle: 0.4 }).results[0], o = k.doc.state.objects.get(poured.id)
  assert.ok(r.start > ready + 0.4 && o.flow.start === poured.flow.start && o.flow.rest >= first, JSON.stringify([r, o.flow.rest, first]))
  await k.io({ action: "save", file: "ola.kul" })
  const other: any = new Kulture(root)
  engines.push(other)
  await other.io({ action: "open", file: "ola.kul" })
  assert.equal(other.doc.state.objects.get(poured.id).flow.rest, o.flow.rest)
  const fails = (e: any): any => { const x = e.do({ ops: [{ op: "fluid.slosh", in: "taza" }] }); assert.ok(!x.ok); return x.error }
  assert.match(fails(cup()).message, /no lleva ningún líquido/)
  assert.match(fails(cup({ op: "fluid.fill", in: "taza", like: "water" })).message, /no se mueve/)
})

test("un chorro sobre unas palas que giran se rompe sin que ninguna gota salga disparada, y se sabe a qué velocidad va cada una", () => {
  const h = 0.0024, eje: Vec3 = [0, -0.066, 0.06], palas = Array.from({ length: 14 }, (_, i) => { const a = (i * 2 * Math.PI) / 14, c = Math.cos(a), s = Math.sin(a), b = a + 0.28, C = Math.cos(b), S = Math.sin(b); return { mesh: box([0.0155, 0.0026, 0.035]), world: [0, C, S, 0, 0, -S, C, 0, 1, 0, 0, 0, eje[0], eje[1] + 0.0445 * c, eje[2] + 0.0445 * s, 1] as any } })
  const rueda: Mover = { skin: buildCollider(palas)!, at: (t) => { const a = (-45 * t * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), [, y, z] = eje; return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, y - c * y + s * z, z - s * y - c * z, 1] as any } }
  const taps = Array.from({ length: 9 }, (_, i) => ({ at: [(i - 4) * 0.0035, 0, 0.19] as Vec3, dir: [0, -1, 0] as Vec3, radius: 0.0016, speed: 0.36, from: 0, to: 1 })), g = 4.6
  const f = flow({ lo: [-0.038, -0.14, -0.06], hi: [0.038, 0.017, 0.2], h, walls: null, gravity: [0, 0, -g], thick: 1e-6, taps, movers: [rueda], swift: true, seconds: 1, fps: 28 })
  assert.equal(f.speeds!.length, f.frames.length)
  // Lo más que puede llevar algo que cae desde la boca, y un poco de lo que gana al salir de entre dos palas
  const most = Math.hypot(0.36, Math.sqrt(2 * g * 0.26)) * 2.2
  let top = 0
  f.speeds!.forEach((v, n) => { assert.equal(v.length, f.frames[n].length); for (let i = 0; i < v.length; i += 3) top = Math.max(top, Math.hypot(v[i], v[i + 1], v[i + 2])) })
  assert.ok(f.frames.at(-1)!.length > 3000 && top < most, `la más rápida va a ${top.toFixed(1)} m/s, y no debería pasar de ${most.toFixed(1)}`)
})
