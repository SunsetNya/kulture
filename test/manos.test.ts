// Manos que llegan a sitios, cabezas que miran, cuerpos que se agachan; coger, llevar y dejar en una orden; andar rodeando lo que hay
// en medio. Se mide dónde queda la palma de verdad, que nada salte, que los pies no se muevan y que la cosa acabe justo donde se dijo.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, worldBox, worldMatrix } from "../src/core/doc.ts"
import { spotIn, stateAtTime, timeLength } from "../src/core/time.ts"
import { type Posed, type RigDef, evalPose, qconj, qmul, qrot } from "../src/rig/rig.ts"
import { templateLimits } from "../src/rig/limits.ts"
import { type Arm, armOf, palmOf } from "../src/rig/tasks.ts"
import { Ground, walkerOf } from "../src/rig/route.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})
const run = (k: Kulture, ...ops: object[]) => {
  const r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const fails = (k: Kulture, op: object, code: string, path?: string) => {
  const r = k.do({ ops: [op] } as any) as any
  assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`)
  assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message)
  return r.error as { message: string; hint: string }
}
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≠ ${b} (±${eps})`)
const close = (a: readonly number[], b: readonly number[], eps: number, what = "") => a.forEach((x, i) => near(x, b[i], eps, `${what}[${i}] de ${JSON.stringify(a)} y ${JSON.stringify(b)}:`))

// Una persona de palo de 1,7 m, con los huesos y los límites de la plantilla
const side = (s: number, x: string) => [
  { name: `clavicula.${x}`, parent: "pecho", head: [0.03 * s, 0, 1.36], tail: [0.18 * s, 0, 1.37] },
  { name: `brazo.${x}`, parent: `clavicula.${x}`, head: [0.18 * s, 0, 1.37], tail: [0.22 * s, 0.02, 1.08] },
  { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.22 * s, 0.02, 1.08], tail: [0.25 * s, -0.01, 0.83] },
  { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.25 * s, -0.01, 0.83], tail: [0.26 * s, -0.03, 0.66] },
  { name: `muslo.${x}`, parent: "cadera", head: [0.09 * s, 0, 0.9], tail: [0.09 * s, -0.015, 0.49] },
  { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.09 * s, -0.015, 0.49], tail: [0.09 * s, 0, 0.09] },
  { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.09 * s, 0, 0.09], tail: [0.09 * s, -0.16, 0.025] },
]
const BONES = [
  { name: "cadera", parent: null, head: [0, 0, 0.86], tail: [0, 0, 1.0] }, { name: "columna", parent: "cadera", head: [0, 0, 1.0], tail: [0, 0, 1.18] }, { name: "pecho", parent: "columna", head: [0, 0, 1.18], tail: [0, 0, 1.38] },
  { name: "cuello", parent: "pecho", head: [0, 0, 1.38], tail: [0, 0, 1.48] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.48], tail: [0, 0, 1.7] }, ...side(1, "l"), ...side(-1, "r"),
]
const doll = (idle = true) => {
  const k = fresh()
  run(k, { op: "rig.create", name: "ana", bones: BONES }, { op: "rig.limits", target: "ana", template: "biped" }, ...["l", "r"].flatMap((s) => [
    { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.27, 0.08], at: [s === "l" ? 0.09 : -0.09, -0.05, 0.04] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` },
  ]), { op: "mesh.box", name: "cuerpo", size: [0.3, 0.18, 0.5], at: [0, 0, 1.13] }, { op: "rig.bind", target: "cuerpo", rig: "ana", mode: "rigid", bone: "pecho" }, ...(idle ? [{ op: "anim.gait", target: "ana", kind: "stand" }, { op: "anim.play", target: "ana", clip: "de pie" }] : []))
  return k
}
type Rig = { rig: RigDef; motion?: any }
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
const posed = (s: State): { e: Posed; W: number[]; o: Rig } => { const o = s.objects.get("ana")! as unknown as Rig; return { o, e: evalPose(o.rig.bones, o.rig.pose), W: worldMatrix(s, o as any) } }
/** Un punto de un hueso en el mundo: 0, su cabeza; 1, su punta. */
const bone = (s: State, name: string, part = 1): Vec3 => { const { e, W } = posed(s), i = e.index.get(name)!; return m4.point(W, v3.lerp(e.head[i], e.tail[i], part)) }
/** Hacia dónde mira la palma, en el mundo. */
const palm = (s: State, name: string): Vec3 => { const { e, W, o } = posed(s), i = e.index.get(name)!; return v3.norm(m4.dir(W, qrot(qmul(e.q[i], qconj(e.rest[i])), palmOf(o.rig, armOf(o.rig, name) as Arm)))) }
/** Lo que llega a tocar la mano de un encargo, y a qué distancia se queda de su sitio. */
const miss = (k: Kulture, t: number, move: string): number => {
  const s = at(k, t), m = posed(s).o.motion.moves.find((x: any) => x.name === move)
  return v3.dist(spotIn(s, m.goal)!, bone(s, m.bone, m.grip?.at ?? 1))
}
/** Lo más que salta un hueso (o una cosa) en un milisegundo respecto a seguir como iba. */
function jolt(k: Kulture, from: number, to: number, thing?: string) {
  let a: Vec3[] | null = null, b: Vec3[] | null = null, worst = 0, where = ""
  for (let n = 0; n <= Math.round((to - from) * 500); n++) {
    const s = at(k, from + n / 500), { e, W } = posed(s), p = [...e.tail.map((x) => m4.point(W, x)), ...(thing ? [worldBox(s, s.objects.get(thing)!).min] : [])]
    if (a && b) p.forEach((q, i) => { const d = Math.hypot(...[0, 1, 2].map((c) => q[c] - 2 * b![i][c] + a![i][c])) / 2; if (d > worst) (worst = d), (where = `${BONES[i]?.name ?? thing} en ${from + (n - 1) / 500}`) })
    ;(a = b), (b = p)
  }
  return { worst, where }
}
const TABLE = { op: "mesh.box", name: "mesa", size: [1.2, 0.6, 0.72], at: [0, -0.62, 0.36] }, CUP = { op: "mesh.cylinder", name: "taza", radius: 0.04, height: 0.1, at: [-0.15, -0.5, 0.77] }

// ------------------------------------------------------------------ llegar

test("la mano llega justo, el cuerpo ayuda lo que haga falta y los pies no se mueven", () => {
  const k = doll()
  for (const [i, to] of ([[-0.3, -0.45, 1.1], [-0.15, -0.55, 0.8], [-0.1, -0.4, 0.1], [-0.3, -0.35, 1.9], [0.35, -0.3, 1.2]] as Vec3[]).entries()) {
    const r = run(k, { op: "anim.pose", target: "ana", name: "ir", bones: { "mano.r": { reach: to } }, start: 1, end: 1.9, until: 2.6 }).results[0], b = r.bones["mano.r"], s = at(k, 2.2), was = at(k, 0.9)
    close(bone(s, "mano.r"), to, 1e-3, `${to}: la punta en su sitio`)
    assert.equal(b.gap, undefined)
    for (const f of ["pie.l", "pie.r"]) close(bone(s, f, 0), bone(was, f, 0), 2e-3, `${f} no se mueve`)
    // A lo que se alcanza de pie no hace falta echarse; a una mesa, algo; al suelo, agacharse
    if (i === 0) assert.equal(b.leans, undefined)
    if (i === 1) assert.ok(b.leans > 8 && b.leans < 45 && !(b.crouches > 0.12), JSON.stringify(b))
    if (i === 2) assert.ok(b.leans > 35 && b.crouches > 0.2, JSON.stringify(b))
    const j = jolt(k, 0.95, 3.6)
    assert.ok(j.worst < 1.5e-3, `${to}: un tirón de ${j.worst} m, ${j.where}`)
    // Al otro lado del cuerpo, rodeándolo por delante: la recta lo atravesaría
    if (i === 4) for (let t = 1; t < 1.9; t += 0.03) { const p = bone(at(k, t), "mano.r"); assert.ok(Math.hypot(p[0], p[1]) > 0.19, `en ${t} la mano pasa a ${Math.hypot(p[0], p[1])} m del eje`) }
    // Y suelta: vuelve justo a lo que diga su animación
    const back = at(k, 3.6), plain = doll()
    close(bone(back, "mano.r"), bone(at(plain, 3.6), "mano.r"), 1e-6, "vuelve a su sitio")
    void plain
  }
})

test("lo que no se alcanza se señala: se dice a cuánto queda, y no se dobla para nada", () => {
  const k = doll(), r = run(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: [-1, -6, 1.3] } } }), b = r.results[0].bones["mano.r"]
  assert.match(r.warnings.join(), /no llega a \[-1,-6,1\.3\].*se queda a 5/)
  assert.ok(b.gap > 5 && b.leans === undefined, JSON.stringify(b))
  const s = at(k, 2), S = bone(s, "brazo.r", 0), way = v3.norm(v3.sub(bone(s, "mano.r"), S)), want = v3.norm(v3.sub([-1, -6, 1.3], S))
  assert.ok(v3.dot(way, want) > 0.999, "el brazo apunta hacia allí")
  const p = k.ask({ what: "motion" } as any) as any
  assert.deepEqual(p.problems.map((x: any) => x.what), ["no llega"])
})

test("según lo que coja, la mano se pone de una manera: de lado una taza, encima de un libro, de frente un botón", () => {
  const up: Vec3 = [0, 0, 1], cases = [
    { thing: CUP, on: TABLE, grip: "side", palm: [1, 0, 0] as Vec3 }, { thing: { op: "mesh.box", name: "taza", size: [0.16, 0.22, 0.03], at: [-0.15, -0.5, 0.735] }, on: TABLE, grip: "top", palm: [0, 0, -1] as Vec3 },
    { thing: { op: "mesh.box", name: "taza", size: [0.06, 0.02, 0.06], at: [-0.1, -0.54, 1.25] }, on: { op: "mesh.box", name: "mesa", size: [2, 0.1, 2.4], at: [0, -0.6, 1.2] }, grip: "press", palm: [0, 0, -1] as Vec3 },
    { thing: { op: "mesh.box", name: "taza", size: [0.9, 0.05, 2.1], at: [0, -0.5, 1.05] }, on: { op: "mesh.box", name: "mesa", size: [3, 0.05, 0.2], at: [0, -0.5, 2.2] }, grip: "press", palm: [0, -1, 0] as Vec3 },
  ]
  for (const c of cases) {
    const k = doll(), r = run(k, c.on, c.thing, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "taza" } }, start: 0.2 }), b = r.results.at(-1).bones["mano.r"]
    assert.equal(r.warnings, undefined)
    assert.equal(b.grip, c.grip)
    assert.ok(miss(k, b.end + 0.1, "mano.r") < 1e-3, `${c.grip}: a ${miss(k, b.end + 0.1, "mano.r")} m`)
    const n = palm(at(k, b.end + 0.1), "mano.r")
    assert.ok(v3.dot(n, c.palm) > 0.9, `${c.grip}: la palma mira a ${n}`)
  }
  // Con las dos, una a cada lado; y con `grip` y `palm`, como se diga
  const k = doll(), r = run(k, TABLE, { op: "mesh.box", name: "caja", size: [0.45, 0.38, 0.3], at: [0, -0.55, 0.87] }, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "caja" }, "mano.l": { reach: "caja" } }, name: "coge" }), s = at(k, 2)
  for (const [m, x] of [["mano.r", 1], ["mano.l", -1]] as const) {
    assert.ok(miss(k, 2, `coge.${m}`) < 1e-3)
    assert.ok(v3.dot(palm(s, m), [x, 0, 0]) > 0.9, `${m}: la palma mira a la caja`)
  }
  assert.equal(r.results.at(-1).bones["mano.l"].grip, "side")
  // Lo que no cabe entre los brazos no se abraza: las palmas encima
  assert.deepEqual(Object.values(run(k, { op: "object.delete", target: "caja" }, { op: "anim.pose", target: "ana", name: "coge", bones: { "mano.r": { reach: "mesa" }, "mano.l": { reach: "mesa" } } }).results[1].bones).map((b: any) => b.grip), ["top", "top"])
  run(k, { op: "anim.pose", target: "ana", name: "otra", start: 3, bones: { "mano.r": { reach: [-0.25, -0.4, 1.1], palm: "up" } } })
  assert.ok(v3.dot(palm(at(k, 5), "mano.r"), up) > 0.95, "la palma hacia arriba")
  fails(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: [0, 0, 0], grip: "top" } } }, "bad_params", "bones.mano.r.grip")
  fails(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { palm: "up" } } }, "bad_params", "bones.mano.r")
})

test("la mano sigue a lo que se mueve; si es ella la que lo lleva, no se persiguen", () => {
  const k = doll()
  run(k, CUP, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "taza" } }, end: 1 }, { op: "anim.tween", target: "taza", move: [0.2, 0.1, 0.35], start: 1.2, end: 2 })
  for (const t of [1.1, 1.5, 1.8, 2.5]) assert.ok(miss(k, t, "mano.r") < 1.5e-3, `en ${t}: ${miss(k, t, "mano.r")}`)
  // Cogida con la mano: desde ahí la mano se queda como estaba, visto desde el cuerpo, y la taza va con ella
  const j = doll()
  run(j, CUP, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "taza" } }, end: 1 }, { op: "anim.hold", target: "taza", by: "ana", bone: "mano.r", start: 1 }, { op: "anim.path", target: "ana", path: [[0, -2, 0]], start: 1.5, end: 3 })
  const gap = (t: number) => { const s = at(j, t), b = worldBox(s, s.objects.get("taza")!); return v3.dist(v3.scale(v3.add(b.min, b.max), 0.5), bone(s, "mano.r")) }
  for (const t of [1.4, 2, 3]) near(gap(t), gap(1), 1e-6, `en ${t}`)
  const reachOf = (t: number) => { const s = at(j, t); return v3.sub(bone(s, "mano.r"), s.objects.get("ana")!.t as Vec3) }
  for (const t of [1.4, 2.5, 3]) close(reachOf(t), reachOf(1), 0.012, "la mano, donde la cogió visto desde el cuerpo")
  assert.ok(worldBox(at(j, 3), at(j, 3).objects.get("taza")!).max[1] < -2)
  // La otra mano puede ir a por lo que lleva esta, y la cabeza mirarlo
  run(j, { op: "anim.pose", target: "ana", name: "sube", start: 1.1, end: 1.6, bones: { "mano.r": { reach: { object: "ana", bone: "pecho", at: "front" }, lift: 0.1 } } }, { op: "anim.pose", target: "ana", name: "ayuda", start: 1.6, end: 2.4, bones: { "mano.l": { reach: "taza" }, cabeza: { lookAt: "taza" } } })
  assert.ok(miss(j, 2.6, "ayuda.mano.l") < 2e-3, `la otra mano a ${miss(j, 2.6, "ayuda.mano.l")}`)
})

test("tocarse: en la piel y por el lado que se diga, que en un cuerpo es el suyo", () => {
  const k = doll(), box = (s: State) => worldBox(s, s.objects.get("cuerpo")!)
  run(k, { op: "anim.pose", target: "ana", name: "jarras", bones: { "mano.r": { reach: { object: "ana", bone: "pecho", at: "right" } }, "mano.l": { reach: { object: "ana", bone: "pecho", at: "left" } } } })
  const s = at(k, 2.5)
  for (const [m, x] of [["mano.r", -1], ["mano.l", 1]] as const) {
    const p = bone(s, m, 0.7), edge = x > 0 ? box(s).max[0] : box(s).min[0]
    assert.ok(x * (p[0] - edge) > 0 && Math.abs(p[0] - edge) < 0.04, `${m} en su costado, sin meterse: ${p[0]} y ${edge}`)
  }
  fails(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: { object: "ana", bone: "antebrazo.r" } } } }, "bad_params", "bones.mano.r.reach")
  fails(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: { object: "ana", bone: "pecho", at: "origin" } } } }, "bad_params", "bones.mano.r.reach.at")
})

test("la cabeza mira con ayuda del cuello, sin pasarse, y a lo que queda detrás no", () => {
  const k = doll(), front = (s: State): Vec3 => { const { e } = posed(s), i = e.index.get("cabeza")!; return qrot(qmul(e.q[i], qconj(e.rest[i])), [0, -1, 0]) }
  for (const [to, sees] of [[[-1.5, -2, 1.6], true], [[0.5, -1, 0.9], true], [[-3, 0.6, 1.6], false], [[0.1, 4, 1.6], false]] as [Vec3, boolean][]) {
    run(k, { op: "anim.pose", target: "ana", name: "mira", bones: { cabeza: { lookAt: to } }, end: 0.6 })
    const s = at(k, 1), eye = bone(s, "cabeza", 0.5), way = v3.norm(v3.sub(to, eye)), f = front(s), yaw = (Math.atan2(f[0], -f[1]) * 180) / Math.PI
    if (sees) assert.ok(v3.dot(f, way) > 0.995, `mira a ${to}: ${f} y ${way}`)
    // El cuello pone una parte, no todo
    const { e } = posed(s), c = e.index.get("cuello")!, n = qrot(qmul(e.q[c], qconj(e.rest[c])), [0, -1, 0]), part = Math.atan2(n[0], -n[1]) / Math.atan2(f[0], -f[1])
    if (Math.abs(yaw) > 20) assert.ok(part > 0.2 && part < 0.6, `el cuello gira ${part} de lo que gira la cabeza`)
    else assert.ok(Math.abs(yaw) < 76, `no se da la vuelta: ${yaw}°`)
    if (to[1] > 3) assert.ok(Math.abs(yaw) < 8, `lo de detrás no se mira: ${yaw}°`)
  }
  run(k, { op: "anim.pose", target: "ana", name: "mira", bones: { cabeza: { lookAt: [-1.5, -2, 1.6] } }, end: 0.6, until: 1 })
  close(front(at(k, 1.7)), front(at(doll(), 1.7)), 1e-6, "y vuelve")
})

test("rotate asiente las veces que se diga y aimAt apunta un hueso", () => {
  const k = doll(false), pitch = (t: number): number => { const s = at(k, t), a = bone(s, "cabeza", 0), b = bone(s, "cabeza"); return (Math.atan2(a[1] - b[1], b[2] - a[2]) * 180) / Math.PI }
  run(k, { op: "anim.pose", target: "ana", bones: { cabeza: { rotate: [15, 0, 0] } }, back: true, repeat: 2, duration: 1 })
  near(pitch(0.25), 15, 0.01)
  near(pitch(0.5), 0, 0.01)
  near(pitch(0.75), 15, 0.01)
  near(pitch(1.2), 0, 1e-6)
  run(k, { op: "mesh.sphere", name: "mosca", radius: 0.02, at: [-1, -1, 2] }, { op: "anim.pose", target: "ana", bones: { "brazo.l": { aimAt: "mosca" } }, start: 1.5, end: 2 }, { op: "anim.tween", target: "mosca", move: [2, 0, 0], start: 2, end: 3 })
  for (const t of [2, 2.5, 3]) { const s = at(k, t), d = v3.norm(v3.sub(bone(s, "brazo.l"), bone(s, "brazo.l", 0))), b = worldBox(s, s.objects.get("mosca")!), want = v3.norm(v3.sub(v3.scale(v3.add(b.min, b.max), 0.5), bone(s, "brazo.l", 0))); if (t > 2.4) assert.ok(v3.dot(d, want) > 0.98, `en ${t}: ${v3.dot(d, want)}`) }
  fails(k, { op: "anim.pose", target: "ana", bones: { cabeza: { rotate: [10, 10, 0] } } }, "bad_params", "bones.cabeza.rotate")
  fails(k, { op: "anim.pose", target: "ana", bones: { cabeza: {} } }, "bad_params", "bones.cabeza")
  fails(k, { op: "anim.pose", target: "ana", bones: { cadera: { reach: [0, 0, 0] } } }, "bad_params", "bones.cadera.reach")
  fails(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { reach: [0, -0.4, 1] } }, end: 2, until: 1 }, "bad_params", "until")
})

test("mientras anda, la mano y la mirada van a lo suyo, y los pies siguen sin resbalar", () => {
  const k = doll()
  run(k, { op: "mesh.sphere", name: "farol", radius: 0.1, at: [-2, -2, 1.7] }, { op: "anim.walk", target: "ana", to: [0, -4, 0] }, { op: "anim.pose", target: "ana", name: "saluda", start: 0.8, until: 2.4, bones: { "mano.r": { reach: { object: "farol", at: "right" } }, cabeza: { lookAt: "farol" } } })
  const r = k.ask({ what: "motion", id: "ana" } as any) as any
  assert.deepEqual(r.problems.filter((p: any) => p.what !== "no llega"), [])
  const s = at(k, 1.9), way = v3.norm(v3.sub(bone(s, "mano.r"), bone(s, "brazo.r", 0))), want = v3.norm(v3.sub([-1.9, -2, 1.7], bone(s, "brazo.r", 0)))
  assert.ok(v3.dot(way, want) > 0.97, `señala al farol: ${v3.dot(way, want)}`)
  const j = jolt(k, 0.5, 3.2)
  assert.ok(j.worst < 3e-3, `${j.worst} ${j.where}`)
})

test("el codo se dobla por su bisagra y la muñeca no se rompe", () => {
  const k = doll(), limits = templateLimits("biped", posed(k.doc.state).e.bones)
  for (const [n, to] of ([[-0.3, -0.3, 1.2], [-0.1, -0.25, 1.45], [0.15, -0.3, 1.25], [-0.45, -0.1, 0.9]] as Vec3[]).entries()) for (const p of ["down", "up", "back", "front", undefined]) {
    run(k, { op: "anim.pose", target: "ana", name: "ir", bones: { "mano.r": { reach: to, ...(p ? { palm: p } : {}) } }, end: 1 })
    const s = at(k, 1.5), { e } = posed(s), i = (x: string) => e.index.get(x)!, R = (x: string) => qmul(e.q[i(x)], qconj(e.rest[i(x)])), arm = v3.norm(v3.sub(e.tail[i("brazo.r")], e.head[i("brazo.r")])), fore = v3.norm(v3.sub(e.tail[i("antebrazo.r")], e.head[i("antebrazo.r")])), hand = v3.norm(v3.sub(e.tail[i("mano.r")], e.head[i("mano.r")]))
    const f = qrot(R("brazo.r"), limits["antebrazo.r"].hinge!), out = v3.sub(fore, v3.scale(arm, v3.dot(fore, arm))), flat = v3.sub(f, v3.scale(arm, v3.dot(f, arm)))
    if (v3.len(out) > 0.35) assert.ok(v3.dot(v3.norm(out), v3.norm(flat)) > 0.97, `${n} ${p}: el codo se dobla hacia ${v3.dot(v3.norm(out), v3.norm(flat))}`)
    assert.ok((Math.acos(v3.dot(fore, hand)) * 180) / Math.PI < 88, `${n} ${p}: la muñeca a ${(Math.acos(v3.dot(fore, hand)) * 180) / Math.PI}°`)
    // Junto al hombro con la palma hacia arriba no da para más: se queda a menos de un centímetro
    close(bone(s, "mano.r"), to, n === 1 && p !== "down" && p ? 0.012 : 1.5e-3, `${n} ${p}`)
  }
})

// ------------------------------------------------------------------ coger, llevar y dejar

const SHELF = { op: "mesh.box", name: "barra", size: [0.5, 1.4, 1], at: [-1.5, -2.2, 0.5] }
test("anim.carry: va, coge, lleva y deja justo donde se dijo, sin atravesar nada ni despegarse de la mano", () => {
  const k = doll()
  run(k, { ...TABLE, at: [1.8, -1.4, 0.36] }, { ...CUP, at: [1.8, -1.25, 0.77] }, SHELF)
  const r = run(k, { op: "anim.carry", target: "taza", by: "ana", on: "barra" }).results[0], end = at(k, timeLength(k.doc.state)), b = worldBox(end, end.objects.get("taza")!)
  assert.deepEqual([r.by, r.bones, r.grip, r.walks.length], ["ana", ["mano.r"], "side", 2])
  near(b.min[2], 1, 1e-6, "encima de la barra")
  close([(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]], r.at, 1e-3)
  assert.ok(b.min[0] > -1.75 && b.max[0] < -1.25 && b.min[1] > -2.9 && b.max[1] < -1.5, "entera encima")
  close(end.objects.get("taza")!.r.map((x) => Math.abs(x) % 90), [0, 0, end.objects.get("taza")!.r[2] % 90].map(Math.abs), 1e-6, "y derecha")
  const p = k.ask({ what: "motion" } as any) as any
  assert.deepEqual(p.problems, [])
  // La palma en la taza desde que la coge hasta que la deja; antes, la taza no se mueve; después, tampoco
  const goal = posed(k.doc.state).o.motion.moves.find((m: any) => m.goal && m.bone === "mano.r").name
  for (let t = r.grabs; t <= r.leaves; t += 0.1) assert.ok(miss(k, t, goal) < 0.012, `en ${t}: ${miss(k, t, goal)}`)
  close(worldBox(at(k, r.grabs - 0.01), at(k, r.grabs - 0.01).objects.get("taza")!).min, [1.76, -1.29, 0.72], 1e-3)
  close(worldBox(at(k, r.leaves + 0.01), at(k, r.leaves + 0.01).objects.get("taza")!).min, b.min, 1e-6)
  const j = jolt(k, 0, r.leaves + 0.7, "taza")
  assert.ok(j.worst < 3.5e-3, `${j.worst} ${j.where}`)
  // Todo es de la misma orden: repetirla la cambia y borrarla quita también lo de la taza
  const again = run(k, { op: "anim.carry", target: "taza", by: "ana", to: [0.6, -0.8, 0], name: "llevar" }).results[0]
  close(again.at, [0.6, -0.8, 0], 1e-3)
  assert.deepEqual([...new Set(posed(k.doc.state).o.motion.moves.map((m: any) => m.part))], ["llevar"])
  const gone = run(k, { op: "anim.delete", target: "ana", move: "llevar" }).results[0]
  assert.deepEqual(gone.alsoIn, ["taza"])
  assert.equal(k.doc.state.objects.get("taza")!.motion, undefined)
})

test("anim.carry con las dos manos si es grande, recto con sus caras; y en dos veces: cogerla ahora y dejarla luego", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "caja", size: [0.42, 0.3, 0.28], at: [0.3, -1.6, 0.14] }, { ...TABLE, at: [1.8, -1.4, 0.36] })
  const r = run(k, { op: "anim.carry", target: "caja", by: "ana" }).results[0], t = timeLength(k.doc.state)
  assert.deepEqual([r.holds, r.bones], [true, ["mano.l", "mano.r"]])
  assert.ok(t < 20, `lo que se queda en las manos no alarga la escena: ${t}`)
  const held = worldBox(at(k, t), at(k, t).objects.get("caja")!)
  assert.ok(held.min[2] > 0.7 && held.max[2] < 1.35, `la lleva delante de la barriga: ${held.min[2]}`)
  const s = run(k, { op: "anim.walk", target: "ana", to: [-1, -1, 0] }, { op: "anim.carry", target: "caja", by: "ana", on: "mesa", name: "dejarla" }).results
  assert.ok(s[0].start >= r.grabs, "echa a andar cuando ya la tiene")
  assert.equal(s[1].grabs, undefined)
  const end = at(k, timeLength(k.doc.state)), b = worldBox(end, end.objects.get("caja")!)
  near(b.min[2], 0.72, 1e-6)
  // Cogida de frente y dejada de frente a la mesa: sus lados siguen a escuadra
  const dims = [b.max[0] - b.min[0], b.max[1] - b.min[1]].sort((x, y) => x - y)
  close(dims, [0.3, 0.42], 0.01, "a escuadra con la mesa")
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
  fails(k, { op: "anim.carry", target: "ana", by: "ana" }, "bad_params", "target")
  fails(k, { op: "anim.carry", target: "caja", by: "ana", on: "caja" }, "bad_params", "on.object")
  fails(k, { op: "anim.carry", target: "caja", by: "ana", on: "mesa", to: [0, 0, 0] }, "bad_params", "to")
})

test("anim.carry deja la cosa donde apoye entera: entre dos tablones, no en el hueco", () => {
  const k = doll()
  run(k, { op: "object.empty", name: "banco" }, ...[-0.3, 0.3].map((x, i) => ({ op: "mesh.box", name: `tablon ${i}`, size: [0.34, 0.4, 0.05], at: [x, -0.65, 0.7] })), { op: "mesh.box", name: "travesano", size: [0.8, 0.3, 0.04], at: [0, -0.65, 0.4] }, { op: "object.parent", target: ["tablon-0", "tablon-1", "travesano"], parent: "banco" }, { op: "mesh.box", name: "bote", size: [0.12, 0.12, 0.1], at: [-0.75, -0.3, 0.05] }, { op: "mesh.box", name: "maceta", size: [0.3, 0.36, 0.2], at: [-0.3, -0.65, 0.825] })
  run(k, { op: "anim.carry", target: "bote", by: "ana", on: "banco" })
  const end = at(k, timeLength(k.doc.state)), b = worldBox(end, end.objects.get("bote")!)
  near(b.min[2], 0.725, 1e-6)
  assert.ok(b.min[0] >= 0.13 && b.max[0] <= 0.47, `entero en el tablón libre: de ${b.min[0]} a ${b.max[0]}`)
})

test("anim.carry deja la cosa en un hueco libre, y si no cabe lo dice", () => {
  const k = doll(), tray = { op: "mesh.box", name: "bandeja", size: [0.62, 0.36, 0.72], at: [0, -0.62, 0.36] }
  run(k, tray, { op: "mesh.box", name: "taza", size: [0.12, 0.12, 0.1], at: [0.5, -0.4, 0.05] }, { op: "mesh.box", name: "bote", size: [0.12, 0.12, 0.2], at: [0, -0.56, 0.82] })
  run(k, { op: "anim.carry", target: "taza", by: "ana", on: "bandeja" })
  const end = at(k, timeLength(k.doc.state)), a = worldBox(end, end.objects.get("taza")!), b = worldBox(end, end.objects.get("bote")!)
  near(a.min[2], 0.72, 1e-6)
  assert.ok([0, 1].some((c) => a.min[c] >= b.max[c] || a.max[c] <= b.min[c]), "al lado del bote, no encima ni dentro")
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
  run(k, { op: "mesh.box", name: "fuente", size: [0.56, 0.33, 0.05], at: [0, -0.62, 0.945] }, { op: "object.delete", target: "bote" }, { op: "object.transform", target: "fuente", move: [0, 0, -0.2] })
  assert.match(fails(k, { op: "anim.carry", target: "taza", by: "ana", on: "bandeja", name: "llevar" }, "no_effect", "on").message, /No cabe "taza" encima de "bandeja"/)
})

// ------------------------------------------------------------------ rodear

test("anim.walk rodea lo que hay en medio con sitio para el cuerpo; con avoid: false va recto", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "sofa", size: [2, 0.8, 0.8], at: [0.2, -2, 0.4] }, { op: "mesh.sphere", name: "bola", radius: 0.12, at: [-1.6, -2, 0.12] })
  const r = run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0] }).results[0]
  assert.deepEqual(r.around, ["sofa"])
  close(r.stands, [0, -4, 0], 2e-3)
  assert.ok(r.length > 4.1 && r.length < 5.6, `${r.length}`)
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
  let least = Infinity
  for (let t = 0; t < r.end; t += 0.05) { const p = at(k, t).objects.get("ana")!.t; least = Math.min(least, Math.hypot(Math.max(-0.8 - p[0], p[0] - 1.2, 0), Math.max(-2.4 - p[1], p[1] + 1.6, 0))) }
  assert.ok(least > 0.17, `pasa a ${least} m del sofá`)
  const straight = run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0], name: "andar", avoid: false }).results[0]
  near(straight.length, 4, 0.02)
  assert.equal(straight.around, undefined)
  // Un camino dicho a mano se sigue, y se avisa de lo que atraviesa
  assert.match(run(k, { op: "anim.walk", target: "ana", path: [[0, -4, 0]], name: "andar" }).warnings.join(), /por en medio de "sofa"/)
  assert.deepEqual(run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0], name: "andar", through: ["sofa"] }).results[0].around, undefined)
})

test("dobla las esquinas sin comérselas, no pisa lo pequeño y elige el lado al que de verdad se llega", () => {
  const k = doll(), away = (box: number[][], end: number): number => { let least = Infinity; for (let t = 0; t < end; t += 0.04) { const p = at(k, t).objects.get("ana")!.t; least = Math.min(least, Math.hypot(Math.max(box[0][0] - p[0], p[0] - box[0][1], 0), Math.max(box[1][0] - p[1], p[1] - box[1][1], 0))) } return least }
  run(k, { op: "mesh.box", name: "tapia", size: [5, 0.1, 2], at: [-2, -0.9, 1] })
  const r = run(k, { op: "anim.walk", target: "ana", to: [0, -1.8, 0] }).results[0]
  assert.ok(away([[-4.5, 0.5], [-0.95, -0.85]], r.end) > 0.2, `pasa a ${away([[-4.5, 0.5], [-0.95, -0.85]], r.end)} m del canto`)
  // Por una puerta estrecha, girando antes y después: la curva no se come las jambas
  run(k, { op: "object.delete", target: "tapia" }, { op: "mesh.box", name: "muro a", size: [4, 0.1, 2], at: [-1.9, -0.9, 1] }, { op: "mesh.box", name: "muro b", size: [4, 0.1, 2], at: [2.9, -0.9, 1] })
  const d = run(k, { op: "anim.walk", target: "ana", path: [[-1.5, -0.45, 0]], to: [-1.5, -0.45, 0], name: "ponerse" }, { op: "anim.walk", target: "ana", to: [-1.5, -1.5, 0], name: "andar" }).results[1]
  let jamb = Infinity
  for (let t = d.start; t < d.end; t += 0.04) { const p = at(k, t).objects.get("ana")!.t; for (const [x0, x1] of [[-3.9, 0.1], [0.9, 4.9]]) jamb = Math.min(jamb, Math.hypot(Math.max(x0 - p[0], p[0] - x1, 0), Math.max(-0.95 - p[1], p[1] + 0.85, 0))) }
  assert.ok(jamb > 0.19, `pasa a ${jamb} m de la jamba`)
  // Un cajón de 16 cm en medio: se rodea, no se sube uno encima
  run(k, { op: "anim.delete", target: "ana", move: "ponerse" }, { op: "anim.delete", target: "ana", move: "andar" }, { op: "object.delete", target: "muro-a" }, { op: "object.delete", target: "muro-b" }, { op: "mesh.box", name: "cajon", size: [0.3, 0.3, 0.16], at: [0, -1.5, 0.08] })
  const s = run(k, { op: "anim.walk", target: "ana", to: [0, -3, 0], name: "andar" }).results[0]
  assert.ok(away([[-0.15, 0.15], [-1.65, -1.35]], s.end) > 0.15, "rodea el cajón")
  // El lado de delante, contra una pared: va al siguiente
  run(k, { op: "object.delete", target: "cajon" }, { op: "mesh.box", name: "cofre", size: [0.8, 0.8, 0.8], at: [0, -3, 0.4] }, { op: "mesh.box", name: "tabique", size: [2.2, 0.1, 2.2], at: [0, -2.36, 1.1] })
  const c = run(k, { op: "anim.walk", target: "ana", to: "cofre", name: "andar" }).results[0]
  assert.ok(Math.abs(c.stands[0]) > 0.5, `por un costado: ${c.stands}`)
  const inside = run(k, { op: "anim.walk", target: "ana", to: [0, -2.9, 0], name: "andar" })
  assert.match(inside.warnings.join(), /no cabe de pie: está "cofre"\. Se queda en \[/)
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
})

test("en un pasillo justo gira cerrado, y avisa de lo estrecho que es", () => {
  const k = doll(), wall = (name: string, x: [number, number], y: [number, number]) => ({ op: "mesh.box", name, size: [x[1] - x[0], y[1] - y[0], 2], at: [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, 1] })
  run(k, wall("izquierda", [-0.31, -0.21], [-2.6, -0.5]), wall("fondo", [-0.31, 2.6], [-2.6, -2.5]), wall("dentro", [0.21, 2.5], [-2.08, -0.5]), wall("tope", [2.5, 2.6], [-2.5, -2.08]))
  const r = run(k, { op: "anim.walk", target: "ana", to: [2, -2.29, 0] }), w = r.results[0]
  assert.match(r.warnings.join(), /Pasa muy justo entre .*"dentro"/)
  let least = Infinity
  for (let t = 0; t < w.end; t += 0.04) { const p = at(k, t).objects.get("ana")!.t; least = Math.min(least, Math.hypot(Math.max(0.21 - p[0], 0), Math.max(-2.08 - p[1], 0))) }
  assert.ok(least > 0.13, `pasa a ${least} m de la esquina de dentro`)
})

test("si no hay por dónde pasar lo dice, con lo más cerca que llega; por una puerta sí pasa", () => {
  const k = doll(), wall = (name: string, size: number[], at: number[]) => ({ op: "mesh.box", name, size, at })
  run(k, wall("norte", [3, 0.1, 2.4], [0, -1.5, 1.2]), wall("sur", [3, 0.1, 2.4], [0, -4.5, 1.2]), wall("este", [0.1, 3, 2.4], [1.5, -3, 1.2]), wall("oeste", [0.1, 3, 2.4], [-1.5, -3, 1.2]))
  const e = fails(k, { op: "anim.walk", target: "ana", to: [0, -3, 0] }, "blocked", "to")
  assert.match(e.message, /Lo más cerca que llega es \[/)
  assert.match(e.hint, /avoid: false/)
  // Con un hueco de puerta en un lado, da la vuelta hasta él
  run(k, { op: "object.delete", target: "este" }, wall("este-a", [0.1, 1.1, 2.4], [1.5, -2, 1.2]), wall("este-b", [0.1, 1.1, 2.4], [1.5, -4, 1.2]), wall("dintel", [0.1, 0.9, 0.3], [1.5, -3, 2.25]))
  const r = run(k, { op: "anim.walk", target: "ana", to: [0, -3, 0] }).results[0]
  close(r.stands, [0, -3, 0], 2e-3)
  assert.ok(r.length > 4.5, `${r.length}`)
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
  // Bajo un dintel que no le da la altura, no
  run(k, { op: "object.delete", target: "dintel" }, wall("dintel", [0.1, 0.9, 1], [1.5, -3, 1.9]))
  fails(k, { op: "anim.walk", target: "ana", to: [0, -3, 0], name: "andar" }, "blocked", "to")
})

test("a lo que está encima de una mesa se llega arrimándose a la mesa, por el lado que quede a mano y esté libre", () => {
  const k = doll()
  run(k, { ...TABLE, at: [0, -2.5, 0.36] }, { ...CUP, at: [0.3, -2.35, 0.77] })
  const r = run(k, { op: "anim.walk", target: "ana", to: "taza" }).results[0]
  near(r.stands[1], -2.2 + 0.15 * 1.7, 0.02, "delante de la mesa, no dentro")
  close(r.faces, [0, -1, 0], 0.15)
  // Con ese lado tapado, por otro
  run(k, { op: "mesh.box", name: "armario", size: [1.6, 0.5, 1.8], at: [0, -1.9, 0.9] })
  const s = run(k, { op: "anim.walk", target: "ana", to: "taza", name: "andar" }).results[0]
  assert.ok(s.stands[1] < -2.2, `por otro lado: ${s.stands}`)
  assert.deepEqual((k.ask({ what: "motion" } as any) as any).problems, [])
})

test("el mapa del suelo: qué se pisa, qué se rodea y a cuánto queda", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "mesa", size: [1.2, 0.8, 0.05], at: [0, 0, 0.72] }, { op: "mesh.box", name: "alfombra", size: [2, 2, 0.02], at: [3, 0, 0.01] }, { op: "mesh.box", name: "tarima", size: [2, 2, 0.15], at: [6, 0, 0.075] }, { op: "mesh.box", name: "bordillo", size: [2, 2, 0.5], at: [9, 0, 0.25] })
  const g = new Ground(k.doc.state, { min: [-3, -3, 0], max: [11, 3, 0] }, 0, walkerOf(1.7), () => false), far = g.flood([-2, 0, 0])
  assert.equal(g.free([0, 0, 0]), 0, "bajo una mesa no se está de pie")
  near(g.free([0, 0.8, 0]), 0.4, 0.06, "a lo que hay hasta la mesa")
  assert.equal(g.free([0, 1.6, 0]), Infinity, "lejos de todo")
  assert.equal(g.beside([0, 0.7, 0]), "mesa")
  near(g.height([3, 0, 0]), 0.02, 1e-6)
  near(g.height([6, 0, 0]), 0.15, 1e-6)
  assert.ok(g.walk(far, [6, 0, 0.15]) < Infinity, "a una tarima se sube")
  assert.equal(g.walk(far, [9, 0, 0.5]), Infinity, "a medio metro, no")
  near(g.walk(far, [-1.5, 2, 0]), 2.2, 0.35)
})

// ------------------------------------------------------------------ lo demás

test("se guarda y se abre igual, sigue a los huesos que cambian de nombre y un archivo estropeado se rechaza", async () => {
  const k = doll()
  run(k, CUP, { op: "anim.pose", target: "ana", name: "coge", bones: { "mano.r": { reach: "taza" }, cabeza: { lookAt: "taza" } }, end: 1 }, { op: "anim.hold", target: "taza", by: "ana", bone: "mano.r", start: 1 })
  const tip = bone(at(k, 1.2), "mano.r")
  await k.io({ action: "save", file: "mano" } as any)
  await k.io({ action: "open", file: "mano" } as any)
  close(bone(at(k, 1.2), "mano.r"), tip, 1e-6)
  run(k, { op: "rig.edit", target: "ana", set: [{ bone: "mano.r", name: "garra" }] })
  close(bone(at(k, 1.2), "garra"), tip, 1e-6, "con otro nombre, lo mismo")
  assert.equal(k.doc.state.objects.get("taza")!.motion!.moves![0].held!.bone, "garra")
  assert.match(run(k, { op: "rig.edit", target: "ana", remove: ["garra"] }).warnings.join(), /"taza" pierde «cogido»/)
  const file = join(k.root, "proyectos", "mano.kulture.json"), good = readFileSync(file, "utf8")
  for (const [from, to] of [['"grip":{"palm":[', '"grip":{"palm":["x",'], ['"bone":"mano.r"', '"bone":5'], ['"look":{"on":"taza"', '"look":{"on":7']]) {
    assert.ok(good.includes(from), from)
    writeFileSync(file, good.replace(from, to))
    await assert.rejects(async () => k.io({ action: "open", file: "mano", force: true } as any), /estropead/i, to)
  }
})

test("ask motion distingue quien anda de quien patina o mueve los pies en el sitio", () => {
  const what = (...ops: object[]) => { const k = doll(false); run(k, { op: "anim.gait", target: "ana" }, ...ops); return (k.ask({ what: "motion" } as any) as any).problems.map((p: any) => p.what) }
  assert.deepEqual(what({ op: "anim.walk", target: "ana", to: [0, -3, 0] }), [])
  assert.deepEqual(what({ op: "anim.play", target: "ana", clip: "andar" }, { op: "anim.path", target: "ana", path: [[0, -5, 0]], speed: 3 }), ["los pies patinan"])
  assert.deepEqual(what({ op: "anim.play", target: "ana", clip: "andar" }), ["anda sin avanzar"])
})
