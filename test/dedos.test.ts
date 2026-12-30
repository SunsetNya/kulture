// Dedos: encontrarlos en la malla de una mano, gestos con nombre y cerrarse sobre lo que se coge. Se mide en la piel y en el mundo.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, shownTriangles, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { Probe } from "../src/query/probe.ts"
import { type Hand, SHAPES, closeOn, handOf, palmAt, restsOf } from "../src/rig/fingers.ts"
import { type RigDef, evalPose } from "../src/rig/rig.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)

const side = (s: number, x: string) => [
  { name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0, 0.1] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0, 0.1], tail: [0.1 * s, -0.16, 0.03] },
  { name: `brazo.${x}`, parent: "tronco", head: [0.2 * s, 0, 1.42], tail: [0.24 * s, 0.01, 1.13] }, { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.24 * s, 0.01, 1.13], tail: [0.27 * s, 0, 0.87] }, { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.27 * s, 0, 0.87], tail: [0.27 * s, -0.004, 0.68] },
]
const BONES = [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.47] }, { name: "cuello", parent: "tronco", head: [0, 0, 1.47], tail: [0, 0, 1.55] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.55], tail: [0, 0, 1.76] }, ...side(1, "l"), ...side(-1, "r")]
/** Una mano caída, la palma hacia el cuerpo y el pulgar hacia delante. `n`: dedos largos; `thumb` false: una manopla del todo. */
const hand = (s: number, x: string, n: number, thumb = true): object => {
  const X = 0.27 * s, long = [0.074, 0.083, 0.076, 0.06], w = n ? 0.078 / n : 0
  return { op: "clay.create", name: `mano ${x}`, resolution: 84, blend: 0.004, parts: [
    { name: "palma", shape: "box", at: [X, 0, 0.812], size: [0.026, 0.084, 0.088], round: 0.013 }, { name: "muneca", shape: "capsule", from: [X, 0.004, 0.88], to: [X, 0, 0.83], radius: 0.024 },
    ...(thumb ? [{ name: "tenar", shape: "ellipsoid", at: [X - 0.008 * s, -0.026, 0.822], radii: [0.018, 0.02, 0.034] }, { name: "pulgar", shape: "capsule", from: [X - 0.006 * s, -0.038, 0.818], to: [X - 0.014 * s, -0.078, 0.762], radius: 0.0115, radius2: 0.0095 }] : []),
    ...(n ? Array.from({ length: n }, (_, i) => { const y = -0.039 + w * (i + 0.5), l = long[Math.round((i * 3) / Math.max(1, n - 1))]; return { name: `dedo ${i}`, shape: "capsule", from: [X, y, 0.78], to: [X, y * 1.12, 0.772 - l], radius: 0.0088, radius2: 0.0076 } }) : [{ name: "manopla", shape: "ellipsoid", at: [X, 0, 0.745], radii: [0.016, 0.04, 0.06] }]),
  ] }
}
/** Alguien con dos manos. `n`: dedos largos de cada una. */
const body = (n = 4, thumb = true): Kulture => { const k = fresh(); run(k, hand(1, "l", n, thumb), hand(-1, "r", n, thumb), { op: "rig.create", name: "ana", bones: BONES }, { op: "rig.limits", target: "ana", template: "biped" }, ...["mano-l", "mano-r"].map((target) => ({ op: "rig.bind", target, rig: "ana", mode: "auto" }))); return k }
const ready = (): Kulture => { const k = body(); run(k, { op: "rig.fingers", target: "ana" }); return k }
const rigOf = (s: State): RigDef => (s.objects.get("ana") as any).rig
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
/** Dónde está la punta (o la cabeza) de un hueso, en el mundo. */
const spot = (s: State, bone: string, tail = true): Vec3 => { const o = s.objects.get("ana")! as any, e = evalPose(o.rig.bones, o.rig.pose), i = e.index.get(bone)!; return m4.point(worldMatrix(s, o), tail ? e.tail[i] : e.head[i]) }
const FINGERS = ["pulgar", "indice", "corazon", "anular", "menique"]
/** De una mano a una cosa: lo más cerca que está la piel (negativo, metida) y cuántos dedos la tocan. */
function skin(s: State, mesh: string, thing: string): { least: number } {
  const o = s.objects.get(thing)!, tri = shownTriangles(o), p = new Probe(tri.positions, tri.normals, worldMatrix(s, o)), m = s.objects.get(mesh)!, M = worldMatrix(s, m), g = evaluatedMesh(m)
  let least = Infinity
  for (let v = 0; v < g.nv; v += 2) { const q = m4.point(M, g.vert(v)), n = p.nearest(q)!; least = Math.min(least, Math.sign(v3.dot(v3.sub(q, n.point), n.normal) || 1) * n.t) }
  return { least }
}
const CUP = (at: Vec3): object => ({ op: "mesh.lathe", name: "taza", profile: [[0, 0], [0.036, 0], [0.041, 0.01], [0.041, 0.095], [0.037, 0.095], [0.037, 0.012], [0, 0.012]], segments: 48, at })

test("encuentra los dedos en la malla: cuántos hay, cuál es el pulgar y dónde se doblan", () => {
  for (const [n, names] of [[4, FINGERS], [3, ["pulgar", "indice", "corazon", "menique"]]] as const) {
    const k = body(n), r = run(k, { op: "rig.fingers", target: "ana" }).results[0], s = k.doc.state
    assert.deepEqual([r.hands["mano.l"].fingers, r.hands["mano.r"].fingers, r.pairs], [n + 1, n + 1, true])
    assert.deepEqual([...new Set(r.bones.map((b: string) => b.split(".")[0]))], names)
    near(r.hands["mano.l"].long, 0.18, 0.012, "lo que mide la mano")
    const w = 0.078 / n
    names.slice(1).forEach((f, i) => {
      const y = -0.039 + w * (i + 0.5), knuckle = spot(s, `${f}.1.l`, false), tip = spot(s, `${f}.3.l`)
      near(knuckle[1], y, 0.004, `${f}, su nudillo`), near(tip[1], y * 1.12, 0.004, `${f}, su punta`)
      assert.ok(knuckle[2] > 0.775 && knuckle[2] < 0.82, `el nudillo, dentro de la palma: ${knuckle[2]}`)
      near(v3.dist(spot(s, `${f}.1.l`), spot(s, `${f}.2.l`, false)), 0, 1e-9, "un hueso empieza donde acaba el otro")
    })
    const thumb = spot(s, "pulgar.3.l")
    near(thumb[1], -0.08, 0.008, "la punta del pulgar"), near(thumb[2], 0.758, 0.01)
    assert.ok(spot(s, "mano.l")[2] > 0.76, "la mano acaba en los nudillos")
    assert.match(fails(k, { op: "rig.fingers", target: "ana" }, "no_effect", "hands").message, /ya tienen dedos/)
  }
})

test("una manopla lo dice y, si se pide, los pone por proporciones", () => {
  const k = body(0, false)
  assert.match(fails(k, { op: "rig.fingers", target: "ana" }, "not_found", "hands").hint, /count/)
  const r = run(k, { op: "rig.fingers", target: "ana", hands: ["mano.l"], count: 5 }).results[0], s = k.doc.state
  assert.deepEqual(r.hands["mano.l"].guessed, true)
  assert.equal(r.bones.length, 15)
  assert.ok(spot(s, "pulgar.3.l")[1] < spot(s, "indice.3.l")[1] && spot(s, "indice.3.l")[1] < spot(s, "menique.3.l")[1], "el pulgar, delante")
  assert.ok(!rigOf(s).bones.some((b) => b.name === "indice.1.r"), "solo la que se pide")
  fails(k, { op: "rig.fingers", target: "ana", hands: ["garra"] }, "not_found", "hands[0]")
})

test("sabe cuáles son los dedos aunque se llamen de cualquier manera, y hacia dónde se doblan en las dos manos", () => {
  const k = ready(), rig = rigOf(k.doc.state), plain = { bones: rig.bones.map((b) => { const to = (n: string | null) => (n && FINGERS.some((f) => n.startsWith(f)) ? `x${rig.bones.findIndex((c) => c.name === n)}` : n); return { ...b, name: to(b.name)!, parent: to(b.parent) } }) }
  for (const [bone, s] of [["mano.l", 1], ["mano.r", -1]] as const) {
    const own = rig.bones.find((b) => b.name === bone)!, a = handOf(rig, bone, palmAt(own, s))!, b = handOf(plain, bone, palmAt(own, s))!
    assert.deepEqual(a.fingers.map((f) => f.bones[0].split(".")[0]), FINGERS)
    assert.deepEqual(b.fingers.map((f) => f.bones.map((n) => rig.bones[Number(n.slice(1))].name)), a.fingers.map((f) => [...f.bones]), "sin mirar los nombres, los mismos")
    assert.ok(a.palm[0] * s < -0.95, `la palma, hacia el cuerpo: ${a.palm}`)
  }
  assert.equal(handOf({ bones: rig.bones.filter((b) => !FINGERS.some((f) => b.name.startsWith(f))) }, "mano.l", [-1, 0, 0]), null)
})

test("gestos: señalar deja recto el índice y cierra los demás; el puño los lleva a la palma; null los suelta", () => {
  const k = ready(), reach = (s: State, f: string): number => v3.dist(spot(s, `${f}.1.l`, false), spot(s, `${f}.3.l`)), long = Object.fromEntries(FINGERS.map((f) => [f, reach(k.doc.state, f)]))
  run(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: "point" } }, start: 0.1, end: 0.6 }, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: "fist" } }, start: 1, end: 1.5 }, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: { index: 0, middle: 1, ring: 0, little: 1, thumb: 0 } } }, start: 2, end: 2.5 }, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: null } }, start: 3, end: 3.5 })
  const bent = (t: number) => FINGERS.map((f) => reach(at(k, t), f) / long[f])
  const [, i, m, r, l] = bent(0.7)
  assert.ok(i > 0.99 && m < 0.6 && r < 0.6 && l < 0.6, `señalar: ${bent(0.7)}`)
  const fist = at(k, 1.6), palm = spot(fist, "mano.l")
  for (const f of FINGERS.slice(1)) { assert.ok(v3.dist(spot(fist, `${f}.3.l`), v3.add(palm, [-0.03, 0, 0.02])) < 0.055, `${f}, en la palma`); assert.ok(spot(fist, `${f}.2.l`)[0] < 0.27, "hacia el cuerpo") }
  const [, a, b, c, d] = bent(2.6)
  assert.ok(a > 0.99 && c > 0.99 && b < 0.6 && d < 0.6, `dedo a dedo: ${bent(2.6)}`)
  bent(3.6).forEach((x, n) => near(x, 1, 1e-6, `${FINGERS[n]} suelto`))
  // Entra poco a poco
  let worst = 0
  for (let t = 0; t < 3.5; t += 1 / 60) worst = Math.max(worst, ...FINGERS.map((f) => v3.dist(spot(at(k, t), `${f}.3.l`), spot(at(k, t + 1 / 60), `${f}.3.l`))))
  assert.ok(worst < 0.012, `da un salto de ${worst} m`)
  assert.match(fails(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: "saludo" } } }, "bad_params", "bones.mano.l.hand").hint, /fist/)
  fails(k, { op: "anim.pose", target: "ana", bones: { cabeza: { hand: "fist" } } }, "bad_params", "bones.cabeza.hand")
  assert.match(fails(body(), { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: "fist" } } }, "bad_params", "bones.mano.l.hand").hint, /rig\.fingers/)
  assert.ok(Object.keys(SHAPES).length >= 12)
})

test("al cerrarse, cada falange para al tocar, el pulgar queda enfrente y lo que no hay no se agarra", () => {
  const k = ready(), rig = rigOf(k.doc.state), own = rig.bones.find((b) => b.name === "mano.l")!, h = handOf(rig, "mano.l", palmAt(own, 1)) as Hand, rests = restsOf(rig), thick = new Map(h.fingers.flatMap((f) => f.bones.map((b) => [b, 0.009] as const)))
  /** Dónde quedan los huesos de los dedos con esos giros. */
  const lines = (curl: Record<string, readonly number[]>): Map<string, [Vec3, Vec3]> => { const e = evalPose(rig.bones, Object.fromEntries(Object.entries(curl).map(([b, q]) => [b, { q: q as any }]))); return new Map(h.fingers.flatMap((f) => f.bones).map((b) => { const i = e.index.get(b)!; return [b, [e.head[i], e.tail[i]]] })) }
  const start = evalPose(rig.bones, {}).head[rig.bones.indexOf(own)]
  for (const r of [0.014, 0.03, 0.042]) {
    // Un cilindro de adelante atrás, apoyado en la base de los dedos
    const c: Vec3 = [own.head[0] - 0.016 - r, 0, own.head[2] - 0.185 * Math.min(0.62, 0.38 + r / 0.185)], depth = (p: Vec3): number => Math.hypot(p[0] - c[0], p[2] - c[2]) - r, { curl, touching } = closeOn(rig, rests, h, start, [0, 0, 0, 1], thick, depth), pose = lines(curl)
    assert.equal(touching, 5, `radio ${r}`)
    for (const [bone, [a, b]] of pose) if (!bone.startsWith("pulgar.1")) for (const u of [0.4, 0.75]) assert.ok(depth(v3.lerp(a, b, u)) > 0.009 - 0.0025, `radio ${r}: ${bone} se mete ${0.009 - depth(v3.lerp(a, b, u))} m`)
    const tips = FINGERS.slice(1).map((f) => pose.get(`${f}.3.l`)![1]), thumb = pose.get("pulgar.3.l")![1]
    for (const p of tips) assert.ok(depth(p) < 0.02, `radio ${r}: una punta a ${depth(p)} m`)
    // Toca de verdad: alguna falange de cada dedo, a su grueso justo
    for (const f of FINGERS.slice(1)) { const gap = Math.min(...[1, 2, 3].flatMap((n) => { const [a, b] = pose.get(`${f}.${n}.l`)!; return (n === 3 ? [0.3, 0.6, 0.85] : [0.4, 0.75, 1]).map((u) => depth(v3.lerp(a, b, u)) - 0.009) })); assert.ok(Math.abs(gap) < 3e-4, `radio ${r}: ${f}, a ${gap} m`) }
    // El pulgar no atraviesa a los demás
    const along = (n: string): Vec3[] => { const [a, b] = pose.get(n)!; return [0.1, 0.3, 0.5, 0.7, 0.9].map((u) => v3.lerp(a, b, u)) }, mine = ["pulgar.2.l", "pulgar.3.l"].flatMap(along), others = FINGERS.slice(1).flatMap((f) => [1, 2, 3].flatMap((n) => along(`${f}.${n}.l`)))
    assert.ok(Math.min(...mine.flatMap((p) => others.map((q) => v3.dist(p, q)))) > 0.0145, `radio ${r}: el pulgar cruza otro dedo`)
    if (r < 0.02) continue
    const mid = v3.scale(tips.reduce((a, b) => v3.add(a, b)), 1 / 4), A = [mid[0] - c[0], mid[2] - c[2]], B = [thumb[0] - c[0], thumb[2] - c[2]]
    assert.ok((A[0] * B[0] + A[1] * B[1]) / Math.hypot(...A) / Math.hypot(...B) < 0, `radio ${r}: el pulgar, al otro lado`)
  }
  const none = closeOn(rig, rests, h, start, [0, 0, 0, 1], thick, () => 1)
  assert.equal(none.touching, 0)
  assert.ok(Object.values(none.curl).every((q) => Math.abs(Math.hypot(...q) - 1) < 1e-9))
  const half = (2 * Math.acos(none.curl["indice.1.l"][3]) * 180) / Math.PI
  assert.ok(half > 30 && half < 65, `a medio cerrar: ${half}°`)
})

test("coge una taza: abre la mano al acercarse, la rodea sin meterse en ella, no la suelta al llevarla y la abre al dejarla", () => {
  const k = ready()
  run(k, { op: "mesh.box", name: "mesa", size: [1.2, 0.6, 0.75], at: [0, -2.02, 0.375] }, { op: "mesh.box", name: "repisa", size: [0.9, 0.4, 1], at: [2, -1.6, 0.5] }, CUP([0.05, -1.9, 0.75]))
  const w = run(k, { op: "anim.carry", target: "taza", by: "ana", on: { object: "repisa" } }).results[0], open = (t: number): number => { const s = at(k, t); return v3.dist(spot(s, "indice.3.r"), spot(s, "mano.r", false)) }
  assert.equal(w.grip, "side")
  for (let i = 0; i <= 8; i++) { const { least } = skin(at(k, w.grabs + ((w.leaves - w.grabs) * i) / 8), "mano-r", "taza"); assert.ok(least > -0.0035 && least < 0.001, `en el momento ${i} de 8, a ${least} m`) }
  // Las yemas, en la taza: no basta con la palma
  const held = at(k, w.grabs), cup = held.objects.get("taza")!, tri = shownTriangles(cup), wall = new Probe(tri.positions, tri.normals, worldMatrix(held, cup)), tips = FINGERS.map((f) => wall.nearest(spot(held, `${f}.3.r`))!.t)
  assert.ok(Math.max(...tips) < 0.016, `a ${tips} m`)
  assert.ok(open(w.grabs - 0.3) > open(w.grabs) + 0.006, `la abre antes de cogerla: ${open(w.grabs - 0.3)} y ${open(w.grabs)}`)
  const loose = Math.max(...[0.15, 0.25, 0.35].map((d) => open(w.leaves + d)))
  assert.ok(loose > open(w.leaves) + 0.003, "y al soltarla")
  // Al irse, no se lleva la taza por delante
  for (const d of [0.1, 0.2, 0.3]) assert.ok(skin(at(k, w.leaves + d), "mano-r", "taza").least > -0.004, `a los ${d} s de soltarla`)
  const r = run(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { reach: "taza", hand: "fist" } }, start: 9 }).results[0]
  assert.equal(r.bones["mano.l"].fingers, undefined, "si se dice cómo van los dedos, van así")
})

test("andando van sueltos; se guarda, se abre y sigue a los huesos que cambian de nombre", async () => {
  const k = ready(), straight = v3.dist(spot(k.doc.state, "indice.1.l", false), spot(k.doc.state, "indice.3.l"))
  const w = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }).results[0]
  assert.ok(v3.dist(spot(at(k, w.end / 2), "indice.1.l", false), spot(at(k, w.end / 2), "indice.3.l")) < 0.97 * straight, "algo doblados")
  run(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: "fist" } }, start: 4, end: 4.5 })
  const tip = spot(at(k, 5), "corazon.3.l")
  await k.io({ action: "save", file: "mano" } as any)
  const b = fresh()
  mkdirSync(join(b.root, "proyectos"), { recursive: true })
  cpSync(join(k.root, "proyectos"), join(b.root, "proyectos"), { recursive: true })
  await b.io({ action: "open", file: "mano" } as any)
  near(v3.dist(spot(at(b, 5), "corazon.3.l"), tip), 0, 1e-6, "abierta, igual")
  run(k, { op: "rig.edit", target: "ana", set: [{ bone: "corazon.2.l", name: "medio.l" }] })
  near(v3.dist(spot(at(k, 5), "corazon.3.l"), tip), 0, 1e-6, "con otro nombre, igual")
  run(k, { op: "rig.edit", target: "ana", remove: ["menique.3.l"] })
  near(v3.dist(spot(at(k, 5), "corazon.3.l"), tip), 0, 1e-6, "sin uno de los demás, igual")
  const file = join(b.root, "proyectos", "mano.kulture.json"), text = readFileSync(file, "utf8"), i = text.indexOf('"curl":{'), j = text.indexOf("[", i)
  assert.ok(i > 0)
  writeFileSync(file, `${text.slice(0, j)}["x",${text.slice(j + 1)}`)
  await assert.rejects(async () => b.io({ action: "open", file: "mano", force: true } as any), /estropead/i)
})

test("señala lo que está lejos con el índice, y lo que tiene a mano lo toca con él", () => {
  const k = ready()
  run(k, { op: "mesh.sphere", name: "globo", radius: 0.1, at: [-2, -2.4, 2] }, { op: "mesh.box", name: "timbre", size: [0.06, 0.03, 0.06], at: [-0.2, -0.5, 1.3] })
  const far = run(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "globo", hand: "point" } }, start: 0 }), one = far.results[0].bones["mano.r"], s = at(k, one.end)
  assert.equal(one.points, "globo")
  assert.equal(far.warnings?.length ?? 0, 0, "no se queja de no llegar")
  const tip = spot(s, "indice.3.r"), way = v3.norm(v3.sub(tip, spot(s, "brazo.r", false))), to = v3.norm(v3.sub([-2, -2.4, 2], spot(s, "brazo.r", false)))
  assert.ok(v3.dot(way, to) > 0.995, `el brazo, hacia el globo: ${v3.dot(way, to)}`)
  assert.ok(v3.dot(v3.norm(v3.sub(tip, spot(s, "indice.1.r", false))), to) > 0.95, "y el dedo también")
  const near_ = run(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "timbre", hand: "point" } }, start: 3 }).results[0].bones["mano.r"], q = skin(at(k, near_.end), "mano-r", "timbre")
  assert.ok(q.least > -0.004 && q.least < 0.004, `el dedo, en el timbre: a ${q.least} m`)
  const spot_ = run(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: [-0.25, -0.45, 1.2] } }, start: 6 }).results[0].bones["mano.r"]
  near(v3.dist(spot(at(k, spot_.end + 0.01), "indice.3.r"), [-0.25, -0.45, 1.2]), 0, 2e-3, "a un punto llega la yema del índice")
  near(v3.dist(spot_.reaches, [-0.25, -0.45, 1.2]), 0, 3e-3, "y eso es lo que contesta")
})

/** Una pelota delante de la palma izquierda, donde la cogería. */
const BALL = (gap = 0): object => ({ op: "mesh.sphere", name: "pomelo", radius: 0.036, segments: 32, rings: 16, at: [0.27 - 0.016 - 0.036 - gap, 0, 0.768] })
const held = (r: any, n = 0): any => r.results[n].bones.find((b: any) => b.name === "mano.l")

test("rig.pose { hand: { on } } cierra los dedos hasta tocar algo sin mover la mano; con dedos sueltos, esos van como se diga", () => {
  const k = ready()
  run(k, BALL())
  const before = spot(k.doc.state, "mano.l", false), open = spot(k.doc.state, "indice.3.l")
  const r = run(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: { on: "pomelo" } } } })
  assert.equal(held(r).fingers, 5, JSON.stringify(r.results[0]))
  assert.ok(v3.dist(spot(k.doc.state, "mano.l", false), before) < 1e-6 && v3.dist(spot(k.doc.state, "indice.3.l"), open) > 0.02, "la mano, quieta; los dedos, no")
  const { least } = skin(k.doc.state, "mano-l", "pomelo")
  assert.ok(least > -0.004 && least < 0.002, `la piel, a ${least} m`)
  // Con el índice estirado, los demás igual que antes
  const ring = spot(k.doc.state, "anular.3.l")
  run(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: { on: "pomelo", index: 0 } } } })
  assert.ok(v3.dist(spot(k.doc.state, "anular.3.l"), ring) < 1e-6 && v3.dist(spot(k.doc.state, "indice.3.l"), open) < 0.012, "el índice, recto")
  // Un gesto quita lo de antes, y null los suelta
  run(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: "fist" } } })
  assert.ok(v3.dist(spot(k.doc.state, "indice.3.l"), open) > 0.06)
  run(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: null } } })
  assert.ok(v3.dist(spot(k.doc.state, "indice.3.l"), open) < 1e-6)
})

test("anim.pose { hand: { on } }: se cierran a su hora sobre lo que haya, donde tenga entonces la mano", () => {
  const k = ready()
  run(k, BALL())
  const open = spot(k.doc.state, "indice.3.l"), r = run(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { hand: { on: "pomelo" } } }, start: 0.5, duration: 0.4 })
  assert.equal(r.results[0].bones["mano.l"].fingers, 5, JSON.stringify(r.results[0]))
  assert.ok(v3.dist(spot(at(k, 0.4), "indice.3.l"), open) < 1e-6, "antes, sueltos")
  const { least } = skin(at(k, 1.2), "mano-l", "pomelo")
  assert.ok(least > -0.004 && least < 0.002, `la piel, a ${least} m`)
  // Con el brazo llevado a otro sitio en la misma orden, se cierra allí
  run(k, { op: "mesh.sphere", name: "lima", radius: 0.03, segments: 32, rings: 16, at: [0.18, -0.42, 1.1] })
  const far = run(k, { op: "anim.pose", target: "ana", bones: { "mano.l": { reach: "lima", grip: "side", hand: { on: "lima", little: 0 } } }, start: 2 })
  assert.ok(far.results[0].bones["mano.l"].fingers >= 3, JSON.stringify(far.results[0]))
})

test("lo que no se puede coger se dice: lejos, sin malla, uno mismo o un gesto que no existe", () => {
  const k = ready()
  run(k, BALL(0.6), { op: "rig.create", name: "nada", template: "chain", from: [0, 1, 0], to: [0, 1, 1], count: 2 })
  const r = run(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: { on: "pomelo" } } } })
  assert.equal(held(r).fingers, 0)
  assert.ok(r.warnings.some((w: string) => w.includes("llega a tocar")), JSON.stringify(r.warnings))
  const hold = (on: unknown): object => ({ op: "rig.pose", target: "ana", bones: { "mano.l": { hand: { on } } } })
  fails(k, hold("mano-l"), "bad_params", "bones.mano.l.hand.on")
  fails(k, hold("nada"), "bad_params", "bones.mano.l.hand.on")
  fails(k, hold([]), "bad_params", "bones.mano.l.hand.on")
  assert.ok(fails(k, { op: "rig.pose", target: "ana", bones: { "mano.l": { hand: "pomelo" } } }, "bad_params", "bones.mano.l.hand").hint.includes("on"))
  fails(k, { op: "rig.pose", target: "ana", bones: { cabeza: { hand: "fist" } } }, "bad_params", "bones.cabeza.hand")
})
