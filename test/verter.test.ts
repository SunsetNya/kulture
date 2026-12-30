// Líquidos que caen: que llenen hasta donde se pide sin perder una gota ni atravesar el vidrio, que en reposo no se muevan, que lo espeso no
// corra como el agua, y que la película se guarde, se vea en su momento y vaya con su vaso.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { flowEnd, frameMesh, packed, unpacked } from "../src/core/flow.ts"
import { filmOf } from "../src/core/film.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { buildCollider } from "../src/cloth/collider.ts"
import { flow } from "../src/fluid/solver.ts"
import { mouldOf, skinner } from "../src/fluid/skin.ts"
import { type Vec3, v3 } from "../src/math/vec.ts"
import { PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { Probe } from "../src/query/probe.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
const fresh = (at = mkdtempSync(join(tmpdir(), "kulture-"))): any => { const k = new Kulture(at); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const at = (k: any, id: string): Obj => k.doc.state.objects.get(id)

/** Un vaso de paredes de 2,5 mm: más finas que una celda. Por dentro va de 27,8 mm de radio a 33,5. */
const GLASS = { op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.03, 0], [0.036, 0.11], [0.0335, 0.11], [0.0278, 0.004], [0, 0.004]], segments: 48 }
const inner = (z: number): number => 0.0278 + ((z - 0.004) / 0.106) * 0.0057
const wallsOf = (k: any, id: string) => buildCollider([{ mesh: evaluatedMesh(at(k, id)), world: worldMatrix(k.doc.state, at(k, id)) }])
function volume(m: PolyMesh): number {
  let v = 0
  for (let f = 0; f < m.nf; f++) { const [a, ...r] = m.face(f).map((i) => m.vert(i)); for (let i = 0; i + 1 < r.length; i++) { const [b, c] = [r[i], r[i + 1]]; v += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6 } }
  return v
}
const poured = (() => { let k: any = null, r: any = null; return () => { if (!k) { k = fresh(root); go(k, GLASS); r = go(k, { op: "fluid.pour", into: "vaso", like: "milk", level: 0.5, start: 0.5, detail: 8, settle: 1.2 }).results[0] } return { k, r, o: at(k, r.id) } } })()

test("el agua ya puesta en un vaso ni se hunde, ni sube, ni se mueve, aunque la pared sea más fina que una celda", () => {
  const k = fresh()
  go(k, GLASS)
  for (const h of [0.005, 0.0042]) {
    const S: number[] = []
    for (let z = 0.004 + h / 4; z < 0.05; z += h / 2) for (let x = -0.035 + h / 4; x < 0.035; x += h / 2) for (let y = -0.035 + h / 4; y < 0.035; y += h / 2) if (Math.hypot(x, y) < inner(z) - 0.12 * h) S.push(x, y, z)
    const f = flow({ lo: [-0.05, -0.05, -0.01], hi: [0.05, 0.05, 0.12], h, walls: wallsOf(k, "vaso"), gravity: [0, 0, -9.81], thick: 1e-6, taps: [], start: S, seconds: 1, fps: 24 }), mean = (P: Float32Array): number => { let s = 0; for (let q = 2; q < P.length; q += 3) s += P[q]; return (3 * s) / P.length }
    assert.equal(f.stats.lost, 0)
    assert.ok(Math.abs(mean(f.frames.at(-1)!) - mean(f.frames[0])) < 0.0008, `sigue a su altura con celdas de ${h}: ${mean(f.frames[0])} → ${mean(f.frames.at(-1)!)}`)
    assert.ok(f.stats.speed < 0.03, `quieta: ${f.stats.speed} m/s`)
  }
})

test("removida y con tiempo, ni mengua ni se hincha; y aquietada, se para antes", () => {
  const k = fresh()
  go(k, GLASS)
  const walls = wallsOf(k, "vaso"), radius = 0.0055, speed = 0.7, litres = 0.15e-3, to = litres / (Math.PI * radius ** 2 * speed), run = (seconds: number, calm?: { from: number; rate: number }) => flow({ lo: [-0.05, -0.05, -0.01], hi: [0.05, 0.05, 0.2], h: 0.0067, walls, gravity: [0, 0, -9.81], thick: 1e-6, taps: [{ at: [0.006, 0, 0.185], dir: [0, 0, -1], radius, speed, from: 0, to }], seconds: to + seconds, fps: 24, ...(calm ? { calm } : {}) })
  const f = run(5), P = f.frames.at(-1)!
  let mean = 0
  for (let q = 2; q < P.length; q += 3) mean += (3 * P[q]) / P.length
  // 150 ml en ese vaso llegan a 59,6 mm: su centro queda a 32,5
  assert.ok(Math.abs(mean - 0.0325) < 0.0022, `su centro, a ${mean}`)
  assert.equal(f.stats.lost, 0)
  const wild = run(0.8).stats.speed, soft = run(0.8, { from: to, rate: 3 }).stats.speed
  assert.ok(soft < 0.6 * wild, `aquietada ${soft}, suelta ${wild}`)
})

test("un rayo no se cuela por la arista de dos triángulos", () => {
  const k = fresh()
  go(k, GLASS)
  const m = evaluatedMesh(at(k, "vaso")), tri = trianglesOf(m, 180), probe = new Probe(tri.positions, tri.normals)
  let missed = 0, seen = 0
  for (const from of [[0, 0, 0.05], [0.0125, 0, 0.0275], [0, -0.01, 0.06], [0.01, 0.01, 0.03]] as Vec3[]) for (let i = 0; i < tri.positions.length; i += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) {
    const p = [0, 1, 2].map((c) => (tri.positions[i + a + c] + tri.positions[i + b + c]) / 2), d = v3.sub(p as Vec3, from), l = v3.len(d)
    seen++
    if (!probe.cast(from, v3.scale(d, 1 / l), l * 1.001)) missed++
  }
  assert.ok(seen > 1000)
  assert.equal(missed, 0)
})

test("llena el vaso hasta donde se pide, sin perder nada ni atravesar el vidrio en ningún fotograma", () => {
  const { k, r, o } = poured(), film = o.flow!
  assert.equal(r.level, 0.5)
  assert.ok(r.spilt < 0.001 * r.litres * 1000, `derramado: ${r.spilt}`)
  // Al final es la superficie justa, cerrada
  const last = volume(o.mesh!) * 1000
  assert.ok(Math.abs(last - r.litres) < 0.02 * r.litres, `${last} litros de ${r.litres}`)
  let before = 0
  for (const s of [0.25, 0.5, 0.75, 0.95]) {
    const i = Math.round(s * r.stream * film.fps), m = frameMesh(film, i), v = volume(m) * 1000, due = s * r.litres
    assert.ok(Math.abs(v - due) < 0.22 * r.litres && v > before, `a ${s} del chorro lleva ${v} litros y le tocan ${due}`)
    before = v
  }
  // El vaso está en su sitio y el líquido va en el espacio del vaso, que es el del mundo: nada por fuera de la pared
  for (let i = 0; i < film.frames.length; i += 5) { const m = frameMesh(film, i); for (let v = 0; v < m.nv; v++) { const [x, y, z] = m.vert(v); assert.ok(z > 0.0035 && (z > 0.112 || Math.hypot(x, y) < inner(z) + 0.0012), `fotograma ${i}: ${[x, y, z]}`) } }
})

test("la superficie queda cerrada, toca el vidrio y no deja burbujas falsas; el aire de una botella cerrada sí es aire", () => {
  const k = fresh()
  go(k, GLASS)
  const h = 0.005, walls = wallsOf(k, "vaso"), S: number[] = []
  for (let z = 0.004 + h / 4; z < 0.05; z += h / 2) for (let x = -0.035 + h / 4; x < 0.035; x += h / 2) for (let y = -0.035 + h / 4; y < 0.035; y += h / 2) if (Math.hypot(x, y) < inner(z) - 0.12 * h) S.push(x, y, z)
  const dug = (test: (x: number, y: number, z: number) => boolean): number[] => { const out: number[] = []; for (let q = 0; q < S.length; q += 3) if (!test(S[q], S[q + 1], S[q + 2])) out.push(S[q], S[q + 1], S[q + 2]); return out }
  const skin = skinner(mouldOf([-0.05, -0.05, -0.01], [0.05, 0.05, 0.12], h, walls)), mesh = (P: number[]): PolyMesh => { const { P: V, Q } = skin(P), n = Q.length / 4; return new PolyMesh(Array.from(V), Array.from({ length: n + 1 }, (_, i) => i * 4), Array.from(Q), new Array(n).fill(0), new Array(n).fill(0), [""]) }
  const full = mesh(S), touching = (m: PolyMesh): number => { let far = 0; for (let v = 0; v < m.nv; v++) { const [x, y, z] = m.vert(v), d = inner(z) - Math.hypot(x, y); if (z > 0.012 && z < 0.04) far = Math.max(far, d) } return far }
  for (const faces of full.edges().values()) assert.ok(faces.length % 2 === 0, "cerrada")
  assert.ok(touching(full) < 1e-4, `pegada al vidrio: ${touching(full)}`)
  // Un hueco pequeño junto al vidrio, a media altura: el aire no llega hasta ahí
  const hole = mesh(dug((x, y, z) => Math.hypot(x - 0.028, y, z - 0.028) < 1.5 * h))
  assert.ok(touching(hole) < 1e-4 && Math.abs(volume(hole) - volume(full)) < 0.01 * volume(full), `sin burbuja: ${touching(hole)}`)
  // Una grande en medio del agua es aire de verdad
  const cave = mesh(dug((x, y, z) => Math.hypot(x, y, z - 0.026) < 0.0165))
  assert.ok(volume(cave) < 0.94 * volume(full), "la burbuja grande se queda")
})

test("la miel hace un charco y se queda; el agua corre mucho más lejos, y el chorro se afina al caer", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "mesa", size: [1, 1, 0.04], at: [0, 0, -0.02] })
  const walls = wallsOf(k, "mesa"), wide = (like: number): { radius: number; low: number; thin: number; thick: number } => {
    const f = flow({ lo: [-0.12, -0.12, -0.0131], hi: [0.12, 0.12, 0.2], h: 0.004, walls, gravity: [0, 0, -9.81], thick: like, taps: [{ at: [0, 0, 0.17], dir: [0, 0, -1], radius: 0.006, speed: 0.3, from: 0, to: 0.6 }], seconds: 0.8, fps: 24 }), P = f.frames.at(-1)!, M = f.frames[10], r: number[] = []
    let low = 9, thin = 0, thick = 0
    for (let q = 0; q < P.length; q += 3) (low = Math.min(low, P[q + 2])), r.push(Math.hypot(P[q], P[q + 1]))
    for (let q = 0; q < M.length; q += 3) { const d = Math.hypot(M[q], M[q + 1]); if (M[q + 2] > 0.155) thick = Math.max(thick, d); else if (M[q + 2] > 0.05 && M[q + 2] < 0.08) thin = Math.max(thin, d) }
    return { radius: r.sort((a, b) => a - b)[Math.floor(0.9 * r.length)], low, thin, thick }
  }, honey = wide(4e-3), water = wide(1e-6)
  assert.ok(honey.low > 0 && water.low > 0, "nada cruza la mesa")
  assert.ok(honey.radius < 0.03, `la miel se frena por dentro: ${honey.radius}`)
  assert.ok(water.radius > 1.8 * honey.radius, `el agua llega a ${water.radius} y la miel a ${honey.radius}`)
  assert.ok(honey.thin < 0.75 * honey.thick, `arriba ${honey.thick}, abajo ${honey.thin}`)
})

test("en la escena: no hay nada hasta que empieza, dura lo que dice, y al final se queda; si el vaso se mueve, va con él", async () => {
  const { k, r, o } = poured(), s = k.doc.state
  assert.ok(Math.abs(timeLength(s) - r.end) < 0.002)
  assert.equal(stateAtTime(s, 0.3).objects.get(o.id)!.visible, false)
  const mid = stateAtTime(s, 0.5 + r.stream / 2).objects.get(o.id)!
  assert.ok(mid.visible && mid.mesh !== o.mesh && mid.mesh!.nf > 100)
  assert.equal(stateAtTime(s, 99).objects.get(o.id)!.mesh, o.mesh)
  assert.equal(stateAtTime(s, 1).objects.get("vaso"), s.objects.get("vaso"), "lo que no se mueve es el mismo objeto")
  // El visor sabe qué fotograma toca, y la respuesta de movimiento lo nombra
  const reel = filmOf(s)!, track = reel.reels.find((x) => x.what === "flow")!
  assert.equal(reel.data[track.at], -1)
  assert.equal(reel.data[track.at + reel.frames - 1], o.flow!.frames.length - 1)
  assert.equal((await k.ask({ what: "motion" })).moving[0].flows.end, r.end)
  go(k, { op: "object.transform", target: "vaso", move: [0.3, 0, 0] })
  assert.ok(Math.abs(worldBox(k.doc.state, at(k, o.id)).min[0] + worldBox(k.doc.state, at(k, o.id)).max[0] - 0.6) < 0.003, "con su vaso")
  go(k, { op: "object.transform", target: "vaso", move: [-0.3, 0, 0] })
})

test("se guarda y se abre igual, un archivo estropeado se dice, y al cambiarle la forma deja de caer", async () => {
  const { k, o } = poured(), film = o.flow!
  assert.ok((await k.io({ action: "save", file: "leche.json" })).ok)
  const b = fresh(root)
  await b.io({ action: "open", file: "leche.json" })
  const same = at(b, o.id).flow!
  assert.deepEqual([same.start, same.fps, same.unit, same.frames.length], [film.start, film.fps, film.unit, film.frames.length])
  assert.deepEqual(same.frames[20], film.frames[20])
  assert.equal(flowEnd(same), flowEnd(film))
  const raw: any = structuredClone(packed(film))
  raw.frames[20].q = Buffer.from(new Uint8Array(8).fill(255)).toString("base64")
  assert.equal(unpacked(raw), null, "una cara que apunta a un vértice que no existe")
  // Repetir la orden la cambia; editar la malla la deja quieta
  go(k, { op: "fluid.pour", into: "vaso", like: "milk", level: 0.3, detail: 6, settle: 0.4, seconds: 0.6 })
  assert.equal([...k.doc.state.objects.values()].filter((x: Obj) => x.flow).length, 1)
  go(k, { op: "mesh.transform", target: o.id, move: [0, 0, 0.001] })
  assert.equal(at(k, o.id).flow, undefined)
})

test("de una botella inclinada sale por el borde que queda sobre la copa; y lo que no puede ser se explica", () => {
  const k = fresh()
  go(k, GLASS, { op: "mesh.cylinder", name: "botella", radius: 0.02, height: 0.2, at: [0.12, 0, 0.24], rotate: [0, -70, 0] })
  const r = go(k, { op: "fluid.pour", into: "vaso", from: "botella", like: "wine", level: 0.2, detail: 7, settle: 0.4, seconds: 1.6 }).results[0], first = frameMesh(at(k, r.id).flow!, 5), box = worldBox(k.doc.state, at(k, "botella")), tops = Array.from({ length: first.nv }, (_, v) => first.vert(v)).sort((a, b) => b[2] - a[2])[0]
  assert.ok(Math.abs(tops[0] - box.min[0]) < 0.012, `sale junto a la boca: ${tops} y la botella empieza en ${box.min[0]}`)
  assert.ok(r.spilt < 0.01, `y cae dentro: ${r.spilt}`)
  const bad = (op: object): any => { const x = k.do({ ops: [{ op: "fluid.pour", ...op }] }); assert.equal(x.ok, false); return x.error }
  assert.match(bad({ from: [0, 0, 1] }).message, /volume/)
  assert.match(bad({ volume: 0.1 }).message, /into.*from/)
  assert.match(bad({ into: "vaso", volume: 5 }).message, /caben/)
  assert.match(bad({ into: "vaso", level: 0.5, volume: 0.1 }).message, /dos maneras/)
  assert.equal(bad({ into: "botella" }).code, "no_effect")
})
