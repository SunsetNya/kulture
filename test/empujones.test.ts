// Varias cosas blandas a la vez, y alguna dura: que se empujen sin atravesarse, que nadie saque fuerza de donde no hay y que acaben quietas.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { buildCollider } from "../src/cloth/collider.ts"
import { worldBox } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import type { PolyMesh } from "../src/mesh/mesh.ts"
import { box, icoSphere } from "../src/mesh/primitives.ts"
import { SOFTS, type SoftJob, type SoftResult, squashAll } from "../src/soft/solver.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)

const points = (m: PolyMesh, at: Vec3): Float64Array => { const out = new Float64Array(m.nv * 3); for (let i = 0; i < m.nv; i++) out.set(v3.add(m.vert(i), at), i * 3); return out }
const body = (mesh: PolyMesh, more: PolyMesh, at: Vec3, inside: (p: Vec3) => boolean, like: string, o: Partial<SoftJob> = {}): SoftJob => ({ verts: points(mesh, at), more: points(more, at), inside: (p) => inside(v3.sub(p, at)), soft: SOFTS[like], collider: null, ground: 0, gravity: 9.81, v: [0, 0, 0], w: [0, 0, 0], seconds: 1.5, fps: 60, detail: 7, skin: buildCollider([{ mesh, world: m4.translation(at) }]), ...o })
const cube = (e: Vec3, at: Vec3, like: string, o?: Partial<SoftJob>): SoftJob => body(box(e, [5, 5, 3]), box(e, [14, 14, 8]), at, (p) => p.every((x, k) => Math.abs(x) < e[k] / 2), like, o)
const ball = (r: number, at: Vec3, like: string, o?: Partial<SoftJob>): SoftJob => body(icoSphere(r, 2), icoSphere(r, 3), at, (p) => v3.len(p) < r, like, o)
const span = (f: Float64Array, c: number): [number, number] => { let a = Infinity, b = -Infinity; for (let i = c; i < f.length; i += 3) (a = Math.min(a, f[i])), (b = Math.max(b, f[i])); return [a, b] }
const mid = (f: Float64Array, c: number): number => { let s = 0; for (let i = c; i < f.length; i += 3) s += f[i]; return s / (f.length / 3) }
const last = (r: SoftResult): Float64Array => r.frames.at(-1)!

test("una bola dura se hunde en la espuma y descansa en ella: más cuanto más pesa, sin deformarse ni atravesarla", () => {
  const drop = (density: number): { sunk: number; ball: Float64Array; stir: number } => {
    const [, b] = squashAll([cube([0.4, 0.4, 0.14], [0, 0, 0.0705], "foam"), ball(0.08, [0.01, 0, 0.3], "hard", { density, seconds: 2.4 })]), late = b.frames.slice(-20).map((f) => mid(f, 2))
    return { sunk: 0.14 - span(last(b), 2)[0], ball: last(b), stir: Math.max(...late) - Math.min(...late) }
  }
  const light = drop(1), heavy = drop(5)
  assert.ok(light.stir < 3e-3 && heavy.stir < 5e-3, `acaban quietas: ${light.stir} y ${heavy.stir}`)
  assert.ok(light.sunk > 0.001 && heavy.sunk > 2 * light.sunk && heavy.sunk < 0.12, `se hunden ${light.sunk} y ${heavy.sunk}`)
  const c = [0, 1, 2].map((k) => mid(heavy.ball, k))
  for (let i = 0; i < heavy.ball.length; i += 3) near(Math.hypot(heavy.ball[i] - c[0], heavy.ball[i + 1] - c[1], heavy.ball[i + 2] - c[2]), 0.08, 1e-4, "sigue redonda")
})

test("dos que chocan en el aire rebotan sin atravesarse, y lo que gana una lo pierde la otra", () => {
  for (const [like, density] of [["rubber", 1], ["rubber", 3], ["hard", 2]] as const) {
    const [a, b] = squashAll([ball(0.1, [-0.15, 0, 1], like, { v: [2, 0, 0], gravity: 0, ground: null, seconds: 0.4, density }), ball(0.1, [0.15, 0, 1], "rubber", { v: [-2, 0, 0], gravity: 0, ground: null, seconds: 0.4 })])
    let closest = Infinity
    a.frames.forEach((f, i) => { closest = Math.min(closest, mid(b.frames[i], 0) - mid(f, 0)) })
    assert.ok(closest > 0.12 && closest < 0.199, `${like}: se acercan hasta ${closest}`)
    const speed = (r: SoftResult): number => (mid(last(r), 0) - mid(r.frames.at(-7)!, 0)) * 10, va = speed(a), vb = speed(b)
    near(density * va + vb, 2 * density - 2, 0.12 * density, `${like} ${density}: el impulso`)
    assert.ok(vb - va > 1 && vb - va < 4.02, `${like} ${density}: salen a ${va} y ${vb}`)
  }
})

test("un palo golpeado por una punta gira además de irse; y dos que empiezan metidas una en otra se separan sin salir disparadas", () => {
  const air = { gravity: 0, ground: null, seconds: 0.4 }, [bar, shot] = squashAll([cube([0.5, 0.06, 0.06], [0, 0, 1], "hard", air), ball(0.05, [0.2, -0.2, 1], "hard", { ...air, v: [0, 2, 0] })])
  const way = (r: SoftResult): number => (mid(last(r), 1) - mid(r.frames.at(-7)!, 1)) * 10, turn = (f: Float64Array): number => Math.atan2(f[f.length - 2] - f[1], f[f.length - 3] - f[0]), gone = ((4 / 3) * Math.PI * 0.05 ** 3) * (2 - way(shot))
  near((0.0018 * way(bar)) / gone, 1, 0.2, "el empujón que recibe")
  near(((turn(last(bar)) - turn(bar.frames.at(-7)!)) * 10 * 0.0018 * (0.5 ** 2 + 0.06 ** 2)) / 12 / (0.2 * gone), 1, 0.2, "y el giro")
  const [a, b] = squashAll([cube([0.2, 0.2, 0.1], [0, 0, 1], "hard", { ...air, seconds: 0.6 }), cube([0.2, 0.2, 0.1], [0, 0, 1.08], "hard", { ...air, seconds: 0.6 })]), apart = b.frames.map((f, i) => mid(f, 2) - mid(a.frames[i], 2))
  assert.ok(apart.at(-1)! > 0.098 && apart.at(-1)! < 0.11, `quedan a ${apart.at(-1)}`)
})

test("una encima de otra acaba apoyada en ella, y las dos quietas", () => {
  const [a, b] = squashAll([cube([0.2, 0.2, 0.1], [0, 0, 0.0505], "marshmallow"), cube([0.08, 0.08, 0.08], [0.005, 0, 0.16], "marshmallow")]), top = last(a), low = span(last(b), 2)[0]
  assert.ok(a.still && b.still)
  // La tapa, justo debajo de la de arriba
  let under = -Infinity
  for (let i = 0; i < top.length; i += 3) if (Math.hypot(top[i] - 0.005, top[i + 1]) < 0.035) under = Math.max(under, top[i + 2])
  near(low, under, 4e-3, "apoyada")
  assert.ok(mid(last(b), 2) > 0.11 && Math.abs(mid(last(b), 0)) < 0.03, "no se ha caído")
})

test("soft.drop: cada una de lo suyo, a la vez, y lo que no casa se dice", () => {
  const k = fresh(), run = (...ops: object[]): any => k.do({ ops })
  assert.ok(run({ op: "mesh.box", name: "cojin", size: [0.4, 0.4, 0.12], at: [0, 0, 0.061], segments: [6, 6, 2] }, { op: "mesh.sphere", name: "bola", radius: 0.08, at: [0, 0, 0.35] }).ok)
  const r = run({ op: "soft.drop", target: ["cojin", "bola"], like: { cojin: "foam", bola: "hard" }, density: { bola: 4 }, push: { bola: [0.1, 0, 0] }, record: true, seconds: 1.2, detail: 7 })
  assert.ok(r.ok, JSON.stringify(r.error))
  const at = (id: string, t: number) => { const s = stateAtTime(k.doc.state, t); return worldBox(s, s.objects.get(id)!) }
  assert.deepEqual(r.results[0].pieces.map((p: any) => [p.id, p.squashed > 0.01]), [["cojin", true], ["bola", false]])
  near(at("bola", 0.15).min[2], 0.27 - 4.905 * 0.15 ** 2, 0.01, "cae a la vez")
  const end = at("bola", 2)
  assert.ok(end.min[2] > 0.02 && end.min[2] < 0.118, `hundida en el cojín: ${end.min[2]}`)
  near(end.max[2] - end.min[2], 0.16, 2e-3, "la bola no cede")
  assert.match(`${run({ op: "mesh.box", name: "tocho", size: 0.1, at: [-2, 0, 0.06] }, { op: "soft.drop", target: "tocho", seconds: 0.1 }).warnings}`, /mesh\.refine/)
  // Dos barras cruzadas, sin un vértice cerca de donde se tocan
  assert.ok(run({ op: "mesh.box", name: "x", size: [0.5, 0.08, 0.08], at: [2, 0, 0.041] }, { op: "mesh.box", name: "y", size: [0.08, 0.5, 0.08], at: [2, 0, 0.14] }, { op: "soft.drop", target: ["x", "y"], like: "hard", seconds: 0.4 }).ok)
  assert.ok(at("y", 0).max[2] > 0.14, `la de arriba sigue arriba: ${at("y", 0).max[2]}`)
  assert.match(run({ op: "soft.drop", target: "bola", like: { nada: "foam" } }).error.message, /"nada" no es de lo que cae/)
  assert.match(run({ op: "soft.drop", target: "bola", like: "gelatna" }).error.hint, /jelly/)
})
