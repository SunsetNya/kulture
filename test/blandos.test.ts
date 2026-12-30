// Lo que cambia de forma al moverse: cosas blandas que caen, y telas que caen y ondean. Se mide en los vértices, contra lo que dice la física.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { qaxis, qmul, qrot } from "../src/rig/rig.ts"
import { fewShapes, turnOf } from "../src/soft/film.ts"
import { SOFTS, squash } from "../src/soft/solver.ts"
import { FABRICS, simulate } from "../src/cloth/solver.ts"
import { plane } from "../src/mesh/primitives.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const spots = (s: State, id: string): Vec3[] => { const o = s.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(s, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const boxOf = (P: readonly Vec3[]) => ({ lo: [0, 1, 2].map((c) => P.reduce((m, p) => Math.min(m, p[c]), Infinity)), hi: [0, 1, 2].map((c) => P.reduce((m, p) => Math.max(m, p[c]), -Infinity)) })
/** El volumen de una malla cerrada, con sus vértices en el mundo. */
const volume = (s: State, id: string) => { const P = spots(s, id), m = evaluatedMesh(s.objects.get(id)!); let V = 0; for (let f = 0; f < m.nf; f++) { const q = m.face(f); for (let i = 1; i + 1 < q.length; i++) V += v3.dot(P[q[0]], v3.cross(P[q[i]], P[q[i + 1]])) / 6 } return V }
/** Una caja de puntos con la base a esa altura. */
const block = (size: Vec3, z: number, n = 6) => { const v: number[] = []; for (let a = 0; a <= n; a++) for (let b = 0; b <= n; b++) for (let c = 0; c <= n; c++) if ([a, b, c].some((x) => x === 0 || x === n)) v.push((a / n - 0.5) * size[0], (b / n - 0.5) * size[1], z + (c / n) * size[2]); return Float64Array.from(v) }
const fall = (like: string, size: Vec3, z: number, more: object = {}, seconds = 3) => squash({ verts: block(size, z), inside: ([x, y, h]) => Math.abs(x) < size[0] / 2 && Math.abs(y) < size[1] / 2 && h > z && h < z + size[2], soft: { ...SOFTS[like], ...more }, collider: null, ground: 0, gravity: 9.81, v: [0, 0, 0], w: [0, 0, 0], seconds, fps: 48, detail: 6 })
const tall = (f: Float64Array) => { let lo = Infinity, hi = -Infinity; for (let i = 2; i < f.length; i += 3) (lo = Math.min(lo, f[i])), (hi = Math.max(hi, f[i])); return { lo, hi, h: hi - lo } }

// ------------------------------------------------------------------ las cuentas

test("una forma grabada se queda en unas pocas, y se rehace con lo que se dice de error", () => {
  const n = 300, F = 40, S = [0, 1, 2].map((k) => Float64Array.from({ length: n }, (_, i) => Math.sin(i * (k + 1) * 0.37) * 0.1)), base = Float64Array.from({ length: n }, (_, i) => i * 0.01), w = (k: number, f: number) => (f / F) * Math.cos(f * 0.3 * (k + 1))
  const frames = Array.from({ length: F + 1 }, (_, f) => base.map((v, i) => v + S.reduce((s, x, k) => s + w(k, f) * x[i], 0))), r = fewShapes(frames, 1e-6)
  assert.equal(r.shapes.length, 3, "tres movimientos, tres formas")
  assert.ok(r.off < 1e-6 && r.weights.every((x) => x[0] === 0 && x.every((v) => Math.abs(v) <= 1 + 1e-9)))
  for (const f of [7, 40]) for (let i = 0; i < n; i += 17) near(frames[0][i] + r.shapes.reduce((s, x, k) => s + r.weights[k][f] * x[i], 0), frames[f][i], 1e-6)
  const rough = fewShapes(frames, 0.2); assert.ok(rough.shapes.length < 3 && rough.off < 0.2, "con más manga ancha, menos")
  assert.equal(fewShapes([base, base], 1e-3).shapes.length, 0)
  // Y el giro que mejor lleva una nube a otra, también más de media vuelta desde donde se busca
  const P = Float64Array.from({ length: 90 }, (_, i) => Math.sin(i * 7.3)), q = qmul(qaxis([0, 0, 1], 70), qaxis([1, 0, 0], 40)), Q = P.slice(); for (let i = 0; i < 90; i += 3) Q.set(v3.add(qrot(q, [P[i], P[i + 1], P[i + 2]]), [3, 2, 1]), i)
  const c = [0, 0, 0]; for (let i = 0; i < 90; i++) c[i % 3] += P[i] / 30
  const got = turnOf(P, Q, c, v3.add(qrot(q, c as Vec3), [3, 2, 1]), [0, 0, 0, 1]); near(Math.abs(got.reduce((s, x, i) => s + x * q[i], 0)), 1, 1e-9)
})

test("lo blando cede lo que se pide, conserva su volumen, la goma bota más que la espuma y la masa se queda chafada", () => {
  // Una columna que puede ensancharse sin rozar cede por su peso lo que dice `give`
  for (const give of [0.05, 0.12]) { const r = fall("jelly", [0.05, 0.05, 0.1], 0, { give, friction: 0, damp: 5 }); near(1 - tall(r.frames.at(-1)!).h / 0.1, give, 0.35 * give, `give ${give}`) }
  // Lo que tiembla al segundo y medio de caer: con poco freno, mucho más
  const shake = (damp: number) => { const h = fall("jelly", [0.1, 0.1, 0.1], 0.1, { damp }, 2.2).frames.slice(72).map((f) => tall(f).h); return Math.max(...h) - Math.min(...h) }, loose = shake(0.5), tight = shake(9)
  assert.ok(loose > 4 * tight, `suelto ${loose}, frenado ${tight}`)
  const low = (r: ReturnType<typeof fall>) => r.frames.map((f) => tall(f).lo), bounce = (r: ReturnType<typeof fall>) => { const z = low(r), hit = z.findIndex((x) => x < 0.004); return Math.max(...z.slice(hit + 2)) }
  const rubber = fall("rubber", [0.1, 0.1, 0.1], 0.3), foam = fall("foam", [0.1, 0.1, 0.1], 0.3), dough = fall("dough", [0.1, 0.1, 0.1], 0.3)
  assert.ok(bounce(rubber) > 0.06 && bounce(foam) < 0.02, `la goma ${bounce(rubber)}, la espuma ${bounce(foam)}`)
  near(low(rubber).findIndex((x) => x < 0.004) / 48, Math.sqrt(0.6 / 9.81), 0.03, "cae a su hora")
  const kept = 1 - tall(dough.frames.at(-1)!).h / 0.1, back = 1 - tall(foam.frames.at(-1)!).h / 0.1
  assert.ok(kept > 0.18 && back < 0.07 && foam.squash > 0.2, `la masa se queda un ${kept}, la espuma vuelve a ${back} tras aplastarse ${foam.squash}`)
  for (const r of [rubber, foam, dough]) assert.ok(Math.min(...low(r)) > -1e-3, "nada se mete en el suelo")
})

// ------------------------------------------------------------------ soft.drop

test("soft.drop: se posa donde cae, sin meterse, con su volumen; y grabado, en el documento sigue donde estaba", () => {
  const scene = [{ op: "mesh.box", name: "mesa", size: [0.6, 0.6, 0.4], at: [0, 0, 0.2] }, { op: "object.empty", name: "grupo", at: [0.05, 0, 0] }, { op: "mesh.sphere", name: "flan", radius: 0.5, segments: 24, rings: 16, at: [0, 0, 0] }, { op: "object.transform", target: "flan", set: { scale: [0.12, 0.12, 0.12], rotation: [30, 20, 10], position: [0, 0, 0.6] } }, { op: "object.parent", target: "flan", parent: "grupo" }]
  const k = fresh(); run(k, ...scene)
  const V = volume(k.doc.state, "flan"), r = run(k, { op: "soft.drop", target: "flan" }).results[0], b = boxOf(spots(k.doc.state, "flan"))
  near(b.lo[2], 0.4, 1.5e-3, "encima de la mesa"), assert.ok(b.hi[2] - b.lo[2] < 0.115, "aplastado"), near(volume(k.doc.state, "flan") / V, 1, 0.05, "su volumen"), assert.ok(r.pieces[0].squashed > 0.05)
  assert.equal(k.doc.state.objects.get("flan")!.morphs, undefined), assert.equal(timeLength(k.doc.state), 0)
  // La misma caída, grabada
  const f = fresh(); run(f, ...scene); const was = spots(f.doc.state, "flan"), film = run(f, { op: "soft.drop", target: "flan", record: true, start: 1 }).results[0], s = f.doc.state, at = (t: number) => spots(stateAtTime(s, t), "flan")
  assert.deepEqual(spots(s, "flan"), was), at(0.9).forEach((p, i) => assert.ok(v3.dist(p, was[i]) < 1e-9, "hasta que empieza, quieto"))
  const end = at(film.end + 1), same = spots(k.doc.state, "flan"); near(Math.max(...end.map((p, i) => v3.dist(p, same[i]))), 0, 2.5e-3, "acaba igual que sin grabar")
  const h = Array.from({ length: 60 }, (_, i) => boxOf(at(1 + i / 40))), least = Math.min(...h.map((x) => x.hi[2] - x.lo[2]))
  assert.ok(least < 0.1 && Math.min(...h.map((x) => x.lo[2])) > 0.4 - 2e-3, `se aplasta hasta ${least}`)
  near(boxOf(at(1 + Math.sqrt((2 * 0.1) / 9.81))).lo[2], 0.6 - 0.06 - 0.1, 6e-3, "y cae con la gravedad")
  // Las formas de la película no son gestos: no se enseñan. Repetir la orden la cambia, y quitar el movimiento se lo lleva todo
  assert.deepEqual(Object.keys((f.ask({ what: "object", id: "flan" }) as any).morphs ?? {}), [])
  const keys = () => Object.keys(f.doc.state.objects.get("flan")!.morphs?.keys ?? {}).length, first = keys()
  run(f, { op: "soft.drop", target: "flan", like: "rubber", record: true, start: 2 }); const o = f.doc.state.objects.get("flan")!
  assert.ok(first > 3 && keys() > 3), assert.deepEqual([o.motion!.moves!.length, o.motion!.plays!.length, Object.keys(o.motion!.clips!).length], [1, 1, 1]), near(o.motion!.plays![0].start, 2, 1e-9)
  run(f, { op: "anim.delete", target: "flan", move: "caer" }); const bare = f.doc.state.objects.get("flan")!; assert.deepEqual([bare.motion, bare.morphs], [undefined, undefined])
})

test("varias caen una sobre otra; y lo que no puede ser se explica", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: [0.2, 0.2, 0.1], at: [0, 0, 0.07] }, { op: "mesh.box", name: "b", size: [0.08, 0.08, 0.08], at: [0.005, 0, 0.2] }, { op: "mesh.refine", target: "a", size: 0.02 }, { op: "mesh.refine", target: "b", size: 0.02 }, { op: "soft.drop", target: ["b", "a"], like: "marshmallow" })
  const A = boxOf(spots(k.doc.state, "a")), B = boxOf(spots(k.doc.state, "b"))
  near(A.lo[2], 0, 1.5e-3), near(B.lo[2], A.hi[2], 6e-3, "b, encima de a")
  run(k, { op: "object.empty", name: "g" }, { op: "rig.create", name: "r", bones: [{ name: "h", parent: null, head: [0, 0, 0], tail: [0, 0, 1] }] }, { op: "mesh.box", name: "c", size: [0.1, 0.1, 1], at: [0, 0, 0.5] }, { op: "rig.bind", target: "c", rig: "r" })
  fails(k, { op: "soft.drop", target: "g" }, "wrong_kind", "target"), fails(k, { op: "soft.drop", target: "c" }, "unsupported", "target"), fails(k, { op: "soft.drop", target: "a", like: "agua" }, "bad_params", "like"), fails(k, { op: "soft.drop", target: "a", give: 2 }, "bad_params", "give")
})

// ------------------------------------------------------------------ telas

test("cloth.flag: sujeta por su palo, sale hacia donde sopla, no para de moverse y empalma al repetirse", () => {
  const k = fresh(), r = run(k, { op: "cloth.flag", name: "bandera", at: [1, 0, 3], size: [1.2, 0.8], wind: [0, 7, 0], seconds: 2, detail: 0.05 }).results[0], s = k.doc.state, at = (t: number) => spots(stateAtTime(s, t), "bandera"), P = at(0)
  const held = P.map((p, i) => [p, i] as const).filter(([p]) => Math.abs(p[1]) < 1e-3).map(([, i]) => i); assert.ok(held.length > 5)
  for (const t of [0.5, 1.3]) { const Q = at(t), b = boxOf(Q); for (const i of held) assert.ok(v3.dist(P[i], Q[i]) < 0.012, "el lado del palo no se mueve"); assert.ok(b.hi[1] > 0.9 && b.lo[1] > -0.02 && b.hi[2] < 3.05, `hacia +Y: ${b.hi}`) }
  const tip = P.reduce((m, p, i) => (p[1] > P[m][1] ? i : m), 0), ways = Array.from({ length: 21 }, (_, i) => at(i * 0.1)[tip]); assert.ok(Math.max(...ways.map((p) => p[0])) - Math.min(...ways.map((p) => p[0])) > 0.08, "ondea")
  const lap = r.loop, apart = (a: number, b: number) => { const A = at(a), B = at(b); return Math.max(...A.map((p, i) => v3.dist(p, B[i]))) }
  near(lap, 2, 0.05, "lo que se pide")
  near(apart(0.3, 0.3 + lap), 0, 3e-3, "a la vuelta, igual"), near(apart(lap - 1e-4, lap + 1e-4), 0, 5e-3, "y sin tirón")
  const film = Array.from({ length: 61 }, (_, i) => at((i * lap) / 60)), step = Math.max(...film.slice(1).map((Q, i) => Math.max(...Q.map((p, j) => v3.dist(p, film[i][j]))))); assert.ok(step < 0.35, `nada salta: ${step}`)
  // De una cuerda, hacia +X desde su esquina
  const h = fresh(); run(h, { op: "cloth.flag", name: "sabana", from: "top", at: [0, 0, 2], size: [1, 0.8], wind: [0, -3, 0], fabric: "cotton", seconds: 1, detail: 0.06 })
  const b = boxOf(spots(h.doc.state, "sabana")); assert.ok(b.lo[0] > -0.05 && b.hi[0] < 1.05 && b.lo[1] < -0.15 && b.hi[1] < 0.1, JSON.stringify(b))
  assert.ok(k.doc.state.objects.has("palo") && h.doc.state.objects.has("barra")), fails(k, { op: "cloth.flag", wind: [0, 0, 0] }, "bad_params", "wind"), fails(k, { op: "cloth.flag", wind: { v: [1, 0, 0], gust: 4 } }, "bad_params", "wind"), fails(k, { op: "cloth.simulate", target: "bandera", loop: true }, "bad_params", "loop")
})

test("el viento racheado mueve más la tela que el parejo, y sin viento cuelga quieta", () => {
  const m = plane([1.2, 0.8], [16, 10]), start = new Float64Array(m.nv * 3); for (let i = 0; i < m.nv; i++) start.set([0, m.P[i * 3] + 0.6, m.P[i * 3 + 1] + 2.6], i * 3)
  const sway = (gust: number | null) => { const xs = simulate({ pattern: m, start, detail: 0.08, fabric: FABRICS.silk, collider: null, gap: 0.0015, gravity: [0, 0, -9.81], seconds: 4, self: false, polish: false, pin: (p) => (p[0] < -0.599 ? [0, 0, p[1] + 2.6] : null), ...(gust === null ? {} : { wind: { v: [0, 7, 0], gust } }), film: { fps: 30, from: 2.5 } }).frames!.map((f) => f[(m.nv - 1) * 3]); return Math.max(...xs) - Math.min(...xs) }
  const [none, even, wild] = [sway(null), sway(0), sway(1)]
  assert.ok(wild > 1.25 * even && even > 0.12, `parejo ${even}, a golpes ${wild}, nada ${none}`)
})

test("una tela que cae a la vista: empieza estirada, acaba cubriendo, y se guarda y se exporta con su película", async () => {
  const k = fresh(), r = run(k, { op: "mesh.box", name: "mesa", size: [0.5, 0.5, 0.4], at: [0, 0, 0.2] }, { op: "cloth.cover", name: "mantel", on: "mesa", overhang: 0.2, fabric: "cotton", detail: 0.03, record: true, start: 0.5, seconds: 2 }).results[1], s = k.doc.state, at = (t: number) => boxOf(spots(stateAtTime(s, t), "mantel"))
  const flat = boxOf(spots(s, "mantel")); near(flat.hi[2] - flat.lo[2], 0, 1e-3), near(flat.hi[0] - flat.lo[0], 0.9, 1e-3)
  assert.ok(at(0.6).lo[2] < at(0.5).lo[2] - 0.01 && at(0.8).lo[2] < at(0.6).lo[2] - 0.05, "cae"), near(at(r.end).lo[2], 0.4 - 0.2, 0.08, "los picos cuelgan"), near(at(r.end).hi[2], 0.4, 0.012)
  const inside = spots(stateAtTime(s, r.end), "mantel").filter((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])) < 0.245 && p[2] < 0.396).length; assert.equal(inside, 0, "nada se mete en la mesa")
  const again = run(k, { op: "cloth.simulate", target: "mantel", record: true, seconds: 0.5 }).results[0]; assert.equal(again.play, "ondear")
  await k.io({ action: "save", file: "tela" } as any); const P = JSON.stringify(spots(stateAtTime(k.doc.state, 0.4), "mantel").slice(0, 50)); await k.io({ action: "open", file: "tela", force: true } as any); assert.equal(JSON.stringify(spots(stateAtTime(k.doc.state, 0.4), "mantel").slice(0, 50)), P)
  const g = (await k.io({ action: "export", format: "glb", file: "tela" } as any)) as any, b = readFileSync(g.file), j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString())
  assert.ok(j.animations?.some((a: any) => a.channels.some((c: any) => c.target.path === "weights")), "el GLB lleva los pesos"), assert.ok(j.meshes.some((m: any) => m.primitives[0].targets?.length > 3))
})
