// Personajes que se mueven bien: se mide en sus articulaciones, muchas veces por segundo, lo que saltan, lo que resbalan y a cuánto se quedan.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type RigDef, evalPose } from "../src/rig/rig.ts"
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
const doll = () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "ana", bones: BONES }, { op: "rig.limits", target: "ana", template: "biped" }, ...["l", "r"].flatMap((s) => [
    { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.27, 0.08], at: [s === "l" ? 0.09 : -0.09, -0.05, 0.04] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` },
  ]), { op: "mesh.box", name: "cuerpo", size: [0.3, 0.18, 0.5], at: [0, 0, 1.13] }, { op: "rig.bind", target: "cuerpo", rig: "ana", mode: "rigid", bone: "pecho" })
  return k
}
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
/** Cada articulación en el mundo, y hacia dónde está girada. */
const joints = (s: State, id = "ana") => { const o = s.objects.get(id)! as unknown as { rig: RigDef }, e = evalPose(o.rig.bones, o.rig.pose), W = worldMatrix(s, o as any); return o.rig.bones.map((b, i) => ({ name: b.name, head: m4.point(W, e.head[i]), tail: m4.point(W, e.tail[i]), q: e.q[i] })) }
const bone = (s: State, name: string, part = 1, id = "ana"): Vec3 => { const b = joints(s, id).find((x) => x.name === name)!; return v3.lerp(b.head, b.tail, part) }
/** Lo más que acelera una articulación (m/s²) y lo más deprisa que gira (grados por segundo), a 60 por segundo: un salto de 7 cm son 250. */
function whips(k: Kulture, from: number, to: number, which = /./, id = "ana") {
  const fps = 60, all = Array.from({ length: Math.round((to - from) * fps) + 1 }, (_, i) => joints(at(k, from + i / fps), id).filter((b) => which.test(b.name))), out = { push: 0, spin: 0, where: "" }
  for (let i = 2; i < all.length; i++) all[i].forEach((c, j) => {
    const [a, b] = [all[i - 2][j], all[i - 1][j]], push = Math.hypot(...[0, 1, 2].map((x) => c.tail[x] - 2 * b.tail[x] + a.tail[x])) * fps * fps, spin = ((2 * Math.acos(Math.min(1, Math.abs(c.q.reduce((s, v, x) => s + v * b.q[x], 0))))) / Math.PI) * 180 * fps
    if (push > out.push) (out.push = push), (out.where = `${c.name} en ${(from + i / fps).toFixed(2)}`)
    out.spin = Math.max(out.spin, spin)
  })
  return out
}
const ARMS = /brazo|mano/

// ------------------------------------------------------------------ brazos encima de lo que se hace

test("llevarse la mano al cuerpo mientras anda: el codo no salta de un lado a otro", () => {
  const k = doll()
  run(k, { op: "anim.walk", target: "ana", to: [0, -6, 0] })
  for (const [hand, bone, side] of [["mano.l", "cabeza", "left"], ["mano.r", "cabeza", "right"], ["mano.r", "columna", "back"], ["mano.r", "brazo.l", "top"], ["mano.l", "cabeza", "back"]]) for (const [start, until] of [[1, 2.5], [1.37, 3.1]]) {
    run(k, { op: "anim.pose", target: "ana", name: "gesto", start, until, bones: { [hand]: { reach: { object: "ana", bone, at: side } } } })
    const w = whips(k, 0.8, 4.2, ARMS)
    assert.ok(w.push < 150 && w.spin < 1000, `${hand} a ${bone} ${side}, ${start}: ${JSON.stringify(w)}`)
  }
})

test("a lo que se queda atrás al pasar de largo no se agarra: lo suelta poco a poco, y lo dice", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "caja", size: 0.2, at: [0.6, -3, 1.2] }, { op: "anim.walk", target: "ana", to: [0, -6, 0] })
  for (const [hand, reach, start] of [["mano.r", "caja", 1.2], ["mano.l", "caja", 0.9], ["mano.l", [-0.3, -3.9, 1.57], 0.7], ["mano.l", [0.1, -0.35, 1.4], 0.7], ["mano.r", [0.1, 0.3, 1.2], 1]] as const) {
    run(k, { op: "anim.pose", target: "ana", name: "gesto", start, bones: { [hand]: { reach } } })
    const w = whips(k, 0.5, 5, ARMS)
    assert.ok(w.push < 150 && w.spin < 1800, `${hand} a ${JSON.stringify(reach)}: ${JSON.stringify(w)}`)
  }
  // Mientras le da, la mano está ahí; cuando ya queda detrás, va con el paso
  run(k, { op: "anim.pose", target: "ana", name: "gesto", start: 1, bones: { "mano.l": { reach: [0.52, -3, 1.2] } } })
  assert.ok(Math.min(...[2.2, 2.4, 2.6].map((t) => v3.dist(bone(at(k, t), "mano.l"), [0.52, -3, 1.2]))) < 1e-3, "llega al pasar")
  const late = at(k, 4.2)
  run(k, { op: "anim.delete", target: "ana", move: "gesto" })
  assert.ok(v3.dist(bone(late, "mano.l"), bone(at(k, 4.2), "mano.l")) < 0.02, "y después la suelta")
})

test("la mano llega a cualquier sitio que tenga a mano y con la palma hacia donde se pide", () => {
  const k = doll(), miss: string[] = []
  run(k, { op: "anim.gait", target: "ana", kind: "stand" }, { op: "anim.play", target: "ana", clip: "de pie" })
  for (const x of [-0.5, -0.3, -0.1, 0.15]) for (const y of [-0.45, -0.25]) for (const z of [0.9, 1.15, 1.4, 1.6]) for (const palm of ["up", "down", "front"]) {
    run(k, { op: "anim.pose", target: "ana", name: "ir", end: 1, bones: { "mano.r": { reach: [x, y, z], palm } } })
    const gap = v3.dist(bone(at(k, 1.5), "mano.r"), [x, y, z])
    if (gap > 0.015) miss.push(`${[x, y, z]} ${palm}: ${gap.toFixed(3)}`)
  }
  assert.deepEqual(miss, [])
})

test("para tocarse la rodilla o el pie se agacha, con los pies quietos", () => {
  const k = doll()
  run(k, { op: "anim.gait", target: "ana", kind: "stand" }, { op: "anim.play", target: "ana", clip: "de pie" })
  const was = at(k, 0)
  for (const [b, side] of [["pierna.r", "front"], ["pie.r", undefined]] as const) {
    const r = run(k, { op: "anim.pose", target: "ana", name: "ir", start: 0.5, bones: { "mano.r": { reach: { object: "ana", bone: b, ...(side ? { at: side } : {}) } } } }).results[0].bones["mano.r"], s = at(k, 2.5)
    assert.ok(!(r.gap > 0.15) && r.leans > 25, `${b}: ${JSON.stringify(r)}`)
    for (const f of ["pie.l", "pie.r"]) assert.ok(v3.dist(bone(s, f, 0), bone(was, f, 0)) < 2e-3, f)
  }
})

// ------------------------------------------------------------------ ir a un sitio

const box = (name: string, x: [number, number], y: [number, number], z: [number, number] = [0, 2.4]) => ({ op: "mesh.box", name, size: [x[1] - x[0], y[1] - y[0], z[1] - z[0]], at: [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2] })
const problems = (k: Kulture, id: string | null = "ana") => (k.ask({ what: "motion", ...(id ? { id } : {}) } as any) as any).problems

test("busca la escalera aunque quede a un lado o lejos, y la toma de frente por el medio", () => {
  const k = doll()
  run(k, { op: "component.create", kind: "stairs", name: "esc", at: [4, -5, 0] }, box("piso", [2.5, 5.5], [-0.93, 2.07], [2.7, 2.8]))
  const r = run(k, { op: "anim.walk", target: "ana", to: [4, 0.8, 2.8] }).results[0]
  assert.ok(Math.abs(r.stands[2] - 2.8) < 0.01 && r.climbs?.stairs[0].treads >= 15, JSON.stringify(r))
  assert.deepEqual(problems(k), [])
  // Por la escalera va por en medio: a menos de un palmo de su eje
  for (let t = 0; t < r.end; t += 0.1) { const p = bone(at(k, t), "cadera", 0); if (p[1] > -4.9 && p[1] < -1 && p[2] > 1.1) assert.ok(Math.abs(p[0] - 4) < 0.12, `en ${t}: ${p}`) }
})

test("si a donde se le manda no se llega, dice por qué: el desnivel, lo que corta el paso o que ahí no hay suelo", () => {
  const blocked = (k: Kulture, to: unknown) => { const r = k.do({ ops: [{ op: "anim.walk", target: "ana", to }] } as any) as any; assert.equal(r.ok, false); assert.equal(r.error.code, "blocked"); return r.error as { message: string; hint: string } }
  const k = doll()
  run(k, box("piso", [2, 5], [-1, 2], [2.7, 2.8]), { op: "mesh.box", name: "cama", size: [1, 1, 0.5], at: [4, 1, 3.05] })
  const e = blocked(k, [3, 0, 2.8])
  assert.match(e.message, /No hay escalera, rampa ni bordillo.*2\.8 m más arriba/)
  assert.match(e.hint, /kind: "stairs", args: \{ height: 2\.8 \}/)
  // Lo que está en otro piso no se alcanza arrimándose por debajo
  assert.match(blocked(k, "cama").message, /más arriba/)
  const air = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 2.8] })
  assert.match(air.warnings.join(), /no hay nada que pisar a esa altura/)
  // Una puerta cerrada: se dice cuál es y entre qué sitios
  const room = doll()
  run(room, box("norte", [-2, 2], [-3.1, -3]), box("oeste", [-2, -1.9], [-3, -1]), box("este", [1.9, 2], [-3, -1]), box("sur a", [-2, -0.45], [-1, -0.9]), box("sur b", [0.45, 2], [-1, -0.9]), box("puerta", [-0.45, 0.45], [-1, -0.95], [0, 2.1]))
  const d = blocked(room, [0, -2, 0])
  assert.match(d.message, /Lo corta .*"puerta"/)
  const open = run(room, { op: "anim.walk", target: "ana", to: [0, -2, 0], through: ["puerta"] }).results[0]
  assert.ok(open.length < 2.5)
})

test("por las puertas pasa por el medio, sin rozar las jambas con los brazos, vaya de donde vaya", () => {
  for (const [x, to] of [[-2, [2, -3, 0]], [2.5, [0.1, -4, 0]], [0, [-1.5, -1.6, 0]]] as const) {
    const k = doll()
    run(k, box("muro a", [-4, -0.42], [-1.1, -1]), box("muro b", [0.42, 4], [-1.1, -1]), { op: "object.transform", target: "ana", move: [x, 0.5, 0] })
    run(k, { op: "anim.walk", target: "ana", to })
    assert.deepEqual(problems(k), [], `desde ${x}`)
  }
})

test("a cuatro patas da la vuelta andando, y en un pasillo, a pasos cortos: ninguna pata se arrastra", () => {
  const k = fresh()
  const tube = (name: string, from: Vec3, to: Vec3, radius: number) => ({ name, shape: "capsule", from, to, radius })
  run(k, { op: "clay.create", name: "perro", mirror: "x", resolution: 64, parts: [tube("tronco", [0, -0.3, 0.5], [0, 0.3, 0.5], 0.12), tube("cuello", [0, -0.38, 0.55], [0, -0.5, 0.72], 0.06), { name: "cabeza", shape: "ellipsoid", at: [0, -0.58, 0.76], radii: [0.07, 0.12, 0.07] }, tube("del", [0.09, -0.3, 0.42], [0.09, -0.3, 0.03], 0.035), tube("tras", [0.09, 0.3, 0.42], [0.09, 0.3, 0.03], 0.035)] }, { op: "clay.bake", target: "perro" }, { op: "rig.create", name: "can", template: "quadruped", fit: "perro", bind: ["perro"] })
  for (const to of [[2, -2, 0], [3, 0, 0], [0, 3, 0]]) {
    run(k, { op: "anim.walk", target: "can", name: "andar", to })
    assert.deepEqual(problems(k, "can"), [], `a ${to}`)
  }
  run(k, { op: "anim.delete", target: "can", all: true }, box("a", [0.6, 0.7], [-3, 3]), box("b", [-0.7, -0.6], [-3, 3]))
  run(k, { op: "anim.walk", target: "can", to: [0, 2, 0] })
  assert.deepEqual(problems(k, "can").filter((p: any) => p.what !== "se atraviesan"), [], "en un pasillo")
})

test("corriendo cuesta arriba la suela se separa del suelo al levantarla: ni se mete en él ni lo roza", () => {
  const k = doll(), a = (12 * Math.PI) / 180, L = 5
  run(k, { op: "mesh.shape", name: "rampa", outline: { points: [[0, 0], [L * Math.cos(a), 0], [L * Math.cos(a), L * Math.sin(a)]] }, depth: 2, rotate: [90, 0, 90], at: [-1, 1, 0] }, box("alto", [-1, 1], [1 + L * Math.cos(a), 9], [0, L * Math.sin(a)]), { op: "object.transform", target: "ana", move: [0, -1.5, 0], rotate: [0, 0, 180] })
  const r = run(k, { op: "anim.walk", target: "ana", to: [0, 7.5, L * Math.sin(a)], run: true }).results[0], floor = (y: number): number => Math.max(0, Math.min(L * Math.sin(a), (y - 1) * Math.tan(a)))
  const was: Record<string, Vec3[] | undefined> = {}, gone: Record<string, number> = {}
  let slip = 0, deep = 0
  for (let t = 0; t < r.end; t += 1 / 120) for (const x of ["l", "r"]) {
    const s = at(k, t), o = s.objects.get(`zapato-${x}`)!, m = evaluatedMesh(o), W = worldMatrix(s, o), p = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))), h = p.map((q) => q[2] - floor(q[1])), low = h.indexOf(Math.min(...h)), before = was[x]
    deep = Math.max(deep, -h[low])
    gone[x] = before && h[low] < 0.0015 && before[low][2] - floor(before[low][1]) < 0.0015 ? (gone[x] ?? 0) + v3.dist(p[low], before[low]) : 0
    slip = Math.max(slip, gone[x])
    was[x] = p
  }
  assert.ok(slip < 0.012 && deep < 0.006, `resbala ${slip}, se mete ${deep}`)
})

// ------------------------------------------------------------------ comprobarlo con números

test("ask motion ve lo que se ve: un salto de menos de un fotograma, alguien que vuela, una caída lenta y una bala que pasa por una pared", () => {
  const kinds = (k: Kulture) => problems(k, null).map((p: any) => p.what)
  const cube = fresh()
  run(cube, { op: "mesh.box", name: "a", size: 0.3, at: [0, 0, 0.15] }, { op: "anim.keys", target: "a", clip: "x", keys: [{ time: 0, position: [0, 0, 0.15] }, { time: 0.5, position: [0, 0, 0.15] }, { time: 0.52, position: [2, 0, 0.15] }, { time: 1, position: [2, 0, 0.15] }] })
  assert.deepEqual(kinds(cube), ["salta"])
  assert.match(problems(cube, null)[0].why, /menos de un fotograma/)
  const fly = doll()
  run(fly, { op: "anim.path", target: "ana", path: [[0, -1, 1.5], [0, -4, 1.5], [0, -5, 0]], start: 0, end: 3 })
  assert.deepEqual(kinds(fly), ["va por el aire"])
  const slow = doll()
  run(slow, { op: "object.transform", target: "ana", move: [0, 0, 2] }, { op: "anim.path", target: "ana", path: [[0, 0, 0]], start: 0, end: 2 })
  assert.deepEqual(kinds(slow), ["va por el aire"])
  const shot = fresh()
  run(shot, box("muro", [-0.01, 0.01], [-0.5, 0.5], [0, 1]), { op: "mesh.sphere", name: "bala", radius: 0.05, at: [-2, 0, 0.5] }, { op: "anim.tween", target: "bala", move: [4, 0, 0], start: 0, end: 0.1 })
  assert.deepEqual(kinds(shot), ["se atraviesan"])
  // Y lo que está bien no da nada: un golpe seco, una puerta deprisa, alguien de pie en algo que se mueve
  const fine = doll()
  run(fine, box("plataforma", [-1, 1], [-1, 1], [-0.1, 0]), { op: "anim.tween", target: "plataforma", move: [0, -3, 0.5], start: 0, end: 2 }, { op: "anim.hold", target: "ana", by: "plataforma", start: 0, end: 2 }, { op: "mesh.box", name: "puerta", size: [0.9, 0.04, 2], at: [4, 0, 1] }, { op: "anim.tween", target: "puerta", turn: 90, pivot: "left", start: 0.3, end: 0.5 })
  assert.deepEqual(kinds(fine), [])
})

test("lo que comparte un cuerpo con una caja sale de una pasada, exacto", async () => {
  const { sharedWithBox } = await import("../src/query/boxed.ts"), { sharedVolume } = await import("../src/query/contact.ts"), k = fresh()
  let counted = 0
  for (let i = 0; i < 24; i++) {
    const u = (n: number): number => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1
    k.io({ action: "new", force: true } as any)
    run(k, { op: "mesh.torus", name: "t", at: [u(1) - 0.5, u(2) - 0.5, u(3) - 0.5], rotate: [90 * u(4), 90 * u(5), 0] }, { op: "mesh.box", name: "b", size: [0.6 + 2 * u(6), 0.6 + 2 * u(7), 0.6 + 2 * u(8)], at: [2 * u(9) - 1, 2 * u(10) - 1, 2 * u(11) - 1], rotate: [90 * u(12), 90 * u(13), 90 * u(14)] })
    const s = k.doc.state, a = s.objects.get("t")!, b = s.objects.get("b")!, quick = sharedWithBox(s, a, b), slow = sharedVolume(s, a, b)?.volume ?? 0
    if (quick === null || (quick === 0 && slow > 1e-3)) continue
    counted++
    assert.ok(Math.abs(quick - slow) < 1e-9, `${i}: ${quick} y ${slow}`)
  }
  assert.ok(counted > 12, `${counted} casos`)
})

// ------------------------------------------------------------------ posar

test("rig.pose { reach }: a la mano que no le da el brazo la ayuda el cuerpo, con los pies quietos; con chain o body: false, no", () => {
  const k = doll(), hand = (s = k.doc.state) => bone(s, "mano.r")
  run(k, { op: "rig.save", target: "ana", name: "en pie" })
  const feet = ["pie.l", "pie.r"].map((f) => bone(k.doc.state, f, 0))
  for (const to of [[-0.3, -0.4, 0.03], [0.1, -0.5, 0.05], [-0.6, -0.2, 0.4], [-0.1, -0.7, 0.75], [-0.3, -0.4, 1.2]] as Vec3[]) {
    const r = run(k, { op: "rig.pose", target: "ana", from: "en pie", bones: { "mano.r": { reach: to } } }), out = r.results[0]
    assert.ok(v3.dist(hand(), to) < 0.01, `a ${to}: se queda a ${v3.dist(hand(), to)}`)
    feet.forEach((p, i) => assert.ok(v3.dist(bone(k.doc.state, ["pie.l", "pie.r"][i], 0), p) < 1e-3, "los pies, quietos"))
    // Lo que alcanza de pie no hace que se eche; al suelo, se agacha
    if (to[2] > 1) assert.equal(out.leans, undefined)
    if (to[2] < 0.1) assert.ok(out.leans > 30 && out.crouches > 0.25, JSON.stringify(out))
    assert.equal(r.warnings, undefined)
  }
  // Las dos a la vez, a una caja en el suelo
  run(k, { op: "rig.pose", target: "ana", from: "en pie", bones: { "mano.r": { reach: [-0.2, -0.45, 0.2] }, "mano.l": { reach: [0.2, -0.45, 0.2] } } })
  assert.ok(v3.dist(hand(), [-0.2, -0.45, 0.2]) < 0.01 && v3.dist(bone(k.doc.state, "mano.l"), [0.2, -0.45, 0.2]) < 0.01)
  for (const more of [{ body: false, bones: { "mano.r": { reach: [-0.3, -0.4, 0.05] } } }, { bones: { "mano.r": { reach: [-0.3, -0.4, 0.05], chain: 3 } } }]) {
    const r = run(k, { op: "rig.pose", target: "ana", from: "en pie", ...more })
    assert.match(r.warnings.join(), /no llega a/)
    assert.equal(r.results[0].crouches, undefined)
  }
})
