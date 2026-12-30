// Lo que se rompía al juntar cosas: una postura, un gesto y otra orden; algo en la mano y un salto; otra planta; una puerta con su marco; una cuesta de
// lado; una cama. Cada prueba es un fallo que se vio, y falla sin su arreglo.
import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { worldBox, worldMatrix } from "../src/core/doc.ts"
import { type RigDef, evalPose } from "../src/rig/rig.ts"
import { flattened, handOf, restsOf } from "../src/rig/fingers.ts"
import { soleAt } from "../src/rig/onto.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = [], fresh = (): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
type Op = Record<string, unknown> & { op: string }
const run = (k: Kulture, ...ops: Op[]): any => { const r: any = k.do({ ops } as any); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: Op, code: string): any => { const r: any = k.do({ ops: [op] } as any); assert.equal(r.ok, false); assert.equal(r.error.code, code, r.error.message); return r.error }
const box = (name: string, x: [number, number], y: [number, number], z: [number, number]): Op => ({ op: "mesh.box", name, size: [x[1] - x[0], y[1] - y[0], z[1] - z[0]], at: [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2] })
const floor = box("suelo", [-12, 12], [-12, 12], [-0.1, 0]), cup = (x: number, y: number, z: number): Op => ({ op: "mesh.cylinder", name: "taza", radius: 0.04, height: 0.09, at: [x, y, z + 0.045] })
/** Una persona de arcilla de 1,7 m con los brazos en cruz. */
function person(k: Kulture, name = "eva", { at = [0, 0, 0], turn = 0 }: { at?: number[]; turn?: number } = {}): Kulture {
  const cap = (n: string, from: number[], to: number[], radius: number) => ({ name: n, shape: "capsule", from, to, radius }), body = `${name}-cuerpo`
  run(k, { op: "clay.create", name: body, mirror: "x", resolution: 64, parts: [cap("torso", [0, 0, 0.98], [0, 0, 1.3], 0.14), cap("cuello", [0, 0, 1.36], [0, 0, 1.48], 0.05), cap("brazo", [0.18, 0, 1.36], [0.45, 0, 1.36], 0.048), cap("antebrazo", [0.45, 0, 1.36], [0.7, 0, 1.36], 0.038), cap("muslo", [0.09, 0, 0.88], [0.09, 0, 0.49], 0.07), cap("pierna", [0.09, 0, 0.49], [0.09, 0, 0.09], 0.05), cap("pie", [0.09, 0.03, 0.045], [0.09, -0.14, 0.035], 0.04), { name: "cadera", shape: "ellipsoid", at: [0, 0, 0.92], radii: [0.15, 0.11, 0.1] }, { name: "cabeza", shape: "ellipsoid", at: [0, -0.01, 1.585], radii: [0.09, 0.105, 0.115] }, { name: "mano", shape: "ellipsoid", at: [0.78, 0, 1.36], radii: [0.075, 0.022, 0.045] }] }, { op: "clay.bake", target: body },
    ...(turn ? [{ op: "object.transform", target: body, rotate: [0, 0, turn] }] : []), ...(at.some((v) => v) ? [{ op: "object.transform", target: body, move: at }] : []), { op: "rig.create", name, template: "biped", fit: body, bind: [body] })
  return k
}
const scene = (...ops: Op[]): Kulture => { const k = fresh(); run(k, floor, ...ops); return person(k) }
const at = (k: Kulture, t: number) => stateAtTime(k.doc.state, t)
const bones = (k: Kulture, t: number, id = "eva") => { const s = at(k, t), o: any = s.objects.get(id)!, W = worldMatrix(s, o), e = evalPose(o.rig.bones, o.rig.pose); return { o, e, W, head: (n: string): Vec3 => m4.point(W, e.head[e.index.get(n)!]), tail: (n: string): Vec3 => m4.point(W, e.tail[e.index.get(n)!]) } }
const hips = (k: Kulture, t: number): number => bones(k, t).head("muslo.l")[2], end = (k: Kulture): number => timeLength(k.doc.state), problems = (k: Kulture): any[] => (k.ask({ what: "motion" } as any) as any).problems
/** Lo más deprisa que gira un hueso de los que casan, en grados por segundo, y lo más rápido que va su punta. */
function whip(k: Kulture, re: RegExp, from = 0, to = end(k)): { turn: number; speed: number } {
  const f = 60, out = { turn: 0, speed: 0 }
  let a: ReturnType<typeof bones> | null = null
  for (let i = 0; i <= Math.round((to - from) * f); i++) {
    const b = bones(k, from + i / f)
    if (a) for (const [name, j] of b.e.index) if (re.test(name)) (out.turn = Math.max(out.turn, 114.592 * Math.acos(Math.min(1, Math.abs(b.e.q[j].reduce((s: number, v: number, c: number) => s + v * a!.e.q[j][c], 0)))) * f)), (out.speed = Math.max(out.speed, v3.dist(b.tail(name), a.tail(name)) * f))
    a = b
  }
  return out
}
const chair: Op[] = [box("asiento", [-0.225, 0.225], [0.055, 0.505], [0.4, 0.45]), box("respaldo", [-0.225, 0.225], [0.465, 0.505], [0.45, 0.95]), { op: "object.empty", name: "silla", children: ["asiento", "respaldo"] }]
const house: Op[] = [{ op: "component.create", kind: "stairs", name: "esc", at: [2, -4, 0], args: { height: 2.7 } }, box("piso", [0, 4], [-0.19, 4], [2.6, 2.7])]
const ramp = (deg: number, side = false): Op[] => { const a = (deg * Math.PI) / 180, t = 0.2; return [box("rampa", [-8, 8], [-8, 8], [-0.1, 0.1]), { op: "object.transform", target: "rampa", rotate: side ? [0, deg, 0] : [deg, 0, 0] }, { op: "object.transform", target: "rampa", move: side ? [-(t / 2) * Math.sin(a), 0, 6 - (t / 2) * Math.cos(a)] : [0, (t / 2) * Math.sin(a), 6 - (t / 2) * Math.cos(a)] }] }
/** Lo que se meten las suelas en una cuesta que pasa por [0, 0, 6]. */
const deepest = (k: Kulture, h: (p: Vec3) => number, from: number, to: number): number => { let d = 0; for (let t = from; t <= to; t += 1 / 40) { const { o, e, W } = bones(k, t); for (const f of ["pie.l", "pie.r"]) d = Math.max(d, ...soleAt(o.rig, e, e.index.get(f)!).map((q) => { const w = m4.point(W, q); return h(w) - w[2] })) } return d }

test("sentado, con un gesto o una pausa antes de levantarse, sigue sentado hasta que se levanta", () => {
  const k = scene(...chair)
  const [sit] = run(k, { op: "anim.act", target: "eva", do: "sit", on: "silla" }).results, low = hips(k, sit.end)
  run(k, { op: "anim.act", target: "eva", do: "talk", seconds: 2 }, { op: "anim.act", target: "eva", do: "wait", seconds: 2 })
  const up = run(k, { op: "anim.act", target: "eva", do: "stand", start: 8 }).results[0]
  for (const t of [sit.end + 0.05, 3, 5, 7.9]) assert.ok(Math.abs(hips(k, t) - low) < 0.01, `en el ${t}: ${hips(k, t)} y sentado ${low}`)
  assert.ok(hips(k, up.end) > low + 0.3)
  assert.deepEqual(problems(k), [])
})

test("con una falda colgada de la cadera se sienta a la misma altura que sin ella, y avisa de que no se dobla", () => {
  const plain = scene(...chair), dressed = scene(...chair)
  run(dressed, { op: "mesh.lathe", name: "falda", profile: [[0.16, 0.95], [0.275, 0.45], [0.265, 0.45], [0.15, 0.95]] }, { op: "rig.bind", target: "falda", rig: "eva", mode: "rigid", bone: "cadera" })
  const sit: Op = { op: "anim.act", target: "eva", do: "sit", on: "silla" }
  run(plain, sit)
  assert.match(run(dressed, sit).warnings.join(" "), /falda.*cuelga/)
  assert.ok(Math.abs(hips(plain, end(plain)) - hips(dressed, end(dressed))) < 0.01, `${hips(plain, end(plain))} y ${hips(dressed, end(dressed))}`)
})

test("con la taza cogida, darse la vuelta andando no tuerce el brazo: la taza gira con él aunque aún se la esté acercando", () => {
  const k = scene(box("mesa", [-1.6, -0.4], [-1.85, -1.15], [0, 0.75]), cup(-1.1, -1.4, 0.75))
  run(k, { op: "anim.carry", target: "taza", by: "eva" })
  const w = run(k, { op: "anim.walk", target: "eva", to: [1, 2, 0] }).results[0], x = whip(k, /brazo|mano/, w.start, w.end)
  assert.ok(x.turn < 1200 && x.speed < 8, JSON.stringify(x))
})

test("lo que está en otra planta: lleva la taza arriba por la escalera, se sienta arriba y abre la puerta de arriba", () => {
  const T = (n: string, x: number, y: number, z: number): Op => box(n, [x - 0.6, x + 0.6], [y - 0.35, y + 0.35], [z + 0.7, z + 0.75])
  const k = scene(...house, T("mesa", -1, -1.8, 0), cup(-1, -1.7, 0.75), T("alta", 2, 2, 2.7)), c = run(k, { op: "anim.carry", target: "taza", by: "eva", on: "alta" })
  assert.ok(Math.abs(c.results[0].at[2] - 3.45) < 1e-3 && c.results[0].walks.at(-1).stands[2] > 2.6, JSON.stringify(c.results[0]))
  assert.ok(!(c.warnings ?? []).some((w: string) => /no llega|no le llega/.test(w)), JSON.stringify(c.warnings))
  assert.deepEqual(problems(k), [])
  const j = scene(...house, ...chair, { op: "object.transform", target: "silla", move: [1, 2.2, 2.7] })
  assert.ok(run(j, { op: "anim.act", target: "eva", do: "sit", on: "silla" }).results[0].stands[2] > 2.6)
  const d = scene(...house, box("hoja", [1.6, 2.4], [2, 2.04], [2.7, 4.7]))
  assert.ok(run(d, { op: "anim.use", target: "hoja", by: "eva" }).results[0].walks[0].stands[2] > 2.6)
})

test("anim.use abre la puerta entera por su hoja, sin arrancar el marco; de una cómoda, un cajón; y lo que no se abre lo dice", () => {
  const k = scene({ op: "component.create", kind: "door", name: "puerta", at: [0, -2, 0] }), jamb = worldBox(k.doc.state, k.doc.state.objects.get("jamba")!), o = run(k, { op: "anim.use", target: "puerta", by: "eva" }).results[0]
  assert.equal(o.id, "hoja")
  assert.equal(o.of, "puerta")
  assert.deepEqual(worldBox(at(k, o.end), at(k, o.end).objects.get("jamba")!), jamb)
  const leaf = worldBox(at(k, o.end), at(k, o.end).objects.get("tablero")!)
  assert.ok(leaf.max[0] - leaf.min[0] < 0.1 && leaf.max[1] < -1.9, "abierta 90 grados")
  assert.equal(run(k, { op: "anim.use", target: "puerta", by: "eva", do: "close" }).results[0].id, "hoja")
  const c = scene({ op: "component.create", kind: "cabinet", name: "comoda", at: [0, -2, 0], rotate: [0, 0, 180] }), out = run(c, { op: "anim.use", target: "comoda", by: "eva" })
  assert.match(out.results[0].id, /^cajon/)
  assert.match(out.warnings.join(" "), /se abren \d+ cosas/)
  // La puerta de un mueble sale hacia fuera, con su pomo, que no cuelga de ella
  const door = run(c, { op: "anim.use", target: "puerta", by: "eva" }).results[0], knob = c.doc.state.objects.get("pomo.5")!
  assert.equal(door.way, "pull")
  assert.ok(knob.motion?.moves?.some((m) => m.turn), "el pomo va con la puerta")
  fails(c, { op: "anim.use", target: "suelo", by: "eva" }, "bad_params")
  assert.match(fails(scene(box("caja", [-0.5, 0.5], [-2, -1.2], [0, 0.6])), { op: "anim.use", target: "caja", by: "eva" }, "bad_params").hint, /push/)
})

test("corriendo cuesta arriba la rodilla no se da la vuelta, y al arrancar y frenar no pega un tirón", () => {
  const k = fresh()
  run(k, ...ramp(22))
  person(k, "eva", { at: [0, 0, 6] })
  run(k, { op: "anim.walk", target: "eva", to: [0, 6, 6 + Math.tan((22 * Math.PI) / 180) * 6], run: true })
  const x = whip(k, /muslo|pierna|pie/)
  assert.ok(x.turn < 1500 && x.speed < 12, JSON.stringify(x))
  assert.deepEqual(problems(k), [])
})

test("en una cuesta de lado los pies van a su altura al girarse, al andar y bailando, sin pedir nada más", () => {
  const h = (p: Vec3): number => 6 - Math.tan((25 * Math.PI) / 180) * p[0], on = (): Kulture => { const k = fresh(); run(k, ...ramp(25, true)); return person(k, "eva", { at: [0, 0, 6] }) }
  const k = on(), w = run(k, { op: "anim.walk", target: "eva", to: [0, 3, 6] }).results[0]
  assert.ok(deepest(k, h, 0, w.end) < 0.004, `andando: ${deepest(k, h, 0, w.end)}`)
  const j = on()
  run(j, { op: "anim.act", target: "eva", do: "dance", style: "step", seconds: 4 })
  assert.ok(deepest(j, h, 0.5, 3.6) < 0.004, `bailando: ${deepest(j, h, 0.5, 3.6)}`)
  const steep = fresh()
  run(steep, ...ramp(44))
  person(steep, "eva", { at: [0, 0, 6] })
  assert.match(fails(steep, { op: "anim.walk", target: "eva", to: [0, -3, 6 - 3 * Math.tan((44 * Math.PI) / 180)] }, "blocked").message, /44°/)
})

test("saltando en una cuesta, los pies salen y caen a la altura que tiene el suelo en cada sitio", () => {
  const h = (p: Vec3): number => 6 - Math.tan((20 * Math.PI) / 180) * p[1], k = fresh()
  run(k, ...ramp(-20))
  person(k, "eva", { at: [0, 0, 6] })
  const r = run(k, { op: "anim.act", target: "eva", do: "jump", distance: 1 }), j = r.results[0]
  assert.ok(Math.abs(j.stands[2] - h([0, -1, 0])) < 2e-3, JSON.stringify(j.stands))
  assert.ok(!r.warnings.some((w: string) => /estorba/.test(w)), "la cuesta que pisa no le estorba")
  assert.ok(deepest(k, h, 0, j.end) < 0.004, `${deepest(k, h, 0, j.end)}`)
  assert.deepEqual(problems(k), [])
  const side = fresh()
  run(side, ...ramp(15, true))
  person(side, "eva", { at: [0, 0, 6] })
  assert.match(run(side, { op: "anim.act", target: "eva", do: "crawl", distance: 1 }).warnings.join(" "), /llano/)
})

test("en una cuesta, el paso que empieza donde estaba quieto y acaba en el camino nuevo no pega un salto", () => {
  for (const [deg, side, to] of [[25, true, 45], [-20, false, 100]] as const) {
    const k = fresh(), a = (to * Math.PI) / 180, t = Math.tan((deg * Math.PI) / 180), x = 1.5 * Math.cos(a), y = 1.5 * Math.sin(a)
    run(k, ...ramp(deg, side))
    person(k, "eva", { at: [0, 0, 6] })
    run(k, { op: "anim.act", target: "eva", do: "dance", seconds: 2 }, { op: "anim.walk", target: "eva", to: [x, y, 6 + (side ? -t * x : t * y)] })
    assert.deepEqual(problems(k), [], `${deg} hacia ${to}`)
  }
})

test("lo que lleva en la mano va con él al saltar, agacharse y sentarse, derecho; los gestos usan la otra mano", () => {
  const k = scene(box("mesa", [-1.6, -0.4], [-1.85, -1.15], [0, 0.75]), cup(-1.1, -1.4, 0.75), ...chair)
  run(k, { op: "anim.carry", target: "taza", by: "eva" }, { op: "anim.walk", target: "eva", to: [0.5, -1.2, 0] })
  const spot = (t: number): { chest: number; up: number; hand: number } => { const s = at(k, t), T = worldMatrix(s, s.objects.get("taza")!), c = m4.point(T, [0, 0, 0]), b = bones(k, t); return { chest: v3.dist(c, b.tail("pecho")), up: v3.norm(m4.dir(T, [0, 0, 1]))[2], hand: v3.dist(c, b.tail("mano.r")) } }
  for (const act of [{ do: "jump" }, { do: "crouch" }, { do: "sit", on: "silla" }, { do: "stand" }]) {
    const r = run(k, { op: "anim.act", target: "eva", ...act }).results[0], from = r.walks?.at(-1)?.end ?? r.start
    for (let t = from; t <= r.end; t += 0.05) { const x = spot(t); assert.ok(x.chest < 0.62 && x.hand < 0.2 && x.up > 0.97, `${act.do} en ${t.toFixed(2)}: ${JSON.stringify(x)}`) }
    assert.ok(whip(k, /brazo|mano/, from, r.end).speed < 12, act.do)
  }
  assert.equal(run(k, { op: "anim.act", target: "eva", do: "wave" }).results[0].hand, "mano.l")
  assert.match(fails(k, { op: "anim.act", target: "eva", do: "clap" }, "no_effect").message, /taza/)
  const done = run(k, { op: "anim.carry", target: "taza", by: "eva", to: [2.4, 0.6, 0] }).results[0].at
  assert.ok(v3.dist(done, [2.4, 0.6, 0]) < 2e-3, JSON.stringify(done))
})

test("si no cabe, se tumba hacia donde haya sitio; y no salta a través de un techo o una pared ni gatea contra ella", () => {
  const k = scene(box("mesa", [-0.6, 0.6], [0.3, 1.1], [0, 0.7])), r = run(k, { op: "anim.act", target: "eva", do: "lie" }).results[0]
  assert.ok(r.walks?.length, "se gira antes")
  assert.ok(problems(k).every((p) => !/[3-9]\d %/.test(p.why)), JSON.stringify(problems(k)))
  const j = scene(box("techo", [-2, 2], [-2, 2], [1.9, 2]), box("pared", [-2, 2], [-1.6, -1.5], [0, 1.9]))
  assert.match(fails(j, { op: "anim.act", target: "eva", do: "jump", height: 0.5 }, "blocked").message, /techo/)
  assert.match(fails(j, { op: "anim.act", target: "eva", do: "jump", distance: 1.4, height: 0.1 }, "blocked").message, /pared/)
  const c = fails(j, { op: "anim.act", target: "eva", do: "crawl", distance: 3 }, "blocked")
  assert.match(`${c.message} ${c.hint}`, /pared.*distance|distance.*pared/s)
  // Desde lo alto de un cajón cae al suelo, no se queda a su altura
  const b = fresh()
  run(b, floor, box("cajon", [-0.5, 0.5], [-0.5, 0.5], [0, 0.5]))
  person(b, "eva", { at: [0, 0, 0.5] })
  assert.ok(Math.abs(run(b, { op: "anim.act", target: "eva", do: "jump", distance: 1.2 }).results[0].stands[2]) < 0.01)
})

test("se acuesta en la cama a lo largo, con la cabeza en la almohada, y se levanta por donde se acostó; y se sienta en el suelo", () => {
  const k = scene(box("colchon", [-0.7, 0.7], [-4, -2], [0.2, 0.5]), box("cabecero", [-0.7, 0.7], [-2, -1.95], [0, 1]), { op: "object.empty", name: "cama", children: ["colchon", "cabecero"] })
  const r = run(k, { op: "anim.act", target: "eva", do: "lie", on: "cama" }).results[0], b = bones(k, r.end), head = b.tail("cabeza"), foot = b.head("pie.l")
  assert.ok(head[1] > -2.45 && head[1] < -1.95 && foot[1] < -3.2 && Math.abs(head[0]) < 0.7, `cabeza ${head}, pies ${foot}`)
  assert.ok(Math.abs(b.head("cadera")[2] - 0.5) < 0.2)
  assert.ok(whip(k, /./, r.walks.at(-1).end, r.end).speed < 9)
  const up = run(k, { op: "anim.act", target: "eva", do: "stand" }).results[0]
  assert.ok(hips(k, up.end) > 0.8 && whip(k, /./, up.start, up.end).speed < 9)
  assert.match(fails(k, { op: "anim.act", target: "eva", do: "lie", on: "cabecero" }, "bad_params").message, /cabecero/)
  const j = scene(), low = run(j, { op: "anim.act", target: "eva", do: "sit" }).results[0]
  assert.ok(hips(j, low.end) < 0.2)
  run(j, { op: "anim.act", target: "eva", do: "wave" }, { op: "anim.walk", target: "eva", to: [0, -2, 0] })
  assert.deepEqual(problems(j), [])
})

test("ask motion ve lo que tiembla, los latigazos, andar por encima del suelo y hundirse en él; y no protesta de quien está sentado con los pies colgando", () => {
  const seen = (ops: Op[], who = true): string[] => { const k = who ? scene() : fresh(); if (!who) run(k, floor); run(k, ...ops); return problems(k).map((p) => p.what) }
  assert.ok(seen([box("a", [0, 0.3], [0, 0.3], [0, 0.3]), { op: "anim.keys", target: "a", clip: "x", keys: Array.from({ length: 40 }, (_, i) => ({ time: i / 24, position: [i % 2 ? 0.04 : 0, 0.15, 0.15] })) }], false).includes("tiembla"))
  const walk: Op = { op: "anim.walk", target: "eva", to: [0, -4, 0] }
  assert.ok(seen([walk, { op: "object.transform", target: "suelo", move: [0, 0, -0.06] }]).includes("va por el aire"))
  assert.ok(seen([walk, { op: "object.transform", target: "suelo", move: [0, 0, 0.15] }]).includes("se hunde en el suelo"))
  // La rodilla cruza de atrás adelante y vuelve en cuatro centésimas
  const kick = (t: number, deg: number): Op[] => [{ op: "rig.pose", target: "eva", reset: true, bones: { "muslo.r": { rotate: [deg, 0, 0] } } }, { op: "anim.key", target: "eva", clip: "g", time: t }]
  assert.ok(seen([{ op: "anim.create", target: "eva", name: "g", duration: 2 }, ...kick(0, 0), ...kick(1, 0), ...kick(1.045, 150), ...kick(1.09, 0), ...kick(2, 0), { op: "anim.play", target: "eva", clip: "g" }]).includes("da un latigazo"))
  assert.ok(!seen([box("taburete", [-0.2, 0.2], [0.2, 0.6], [0, 0.8]), { op: "anim.act", target: "eva", do: "sit", on: "taburete" }]).includes("va por el aire"))
})

test("anim.carry: `to` es donde queda la base, tenga la cosa su origen donde lo tenga; la sartén, por el mango; y de debajo de una mesa se saca antes de subirla", () => {
  const k = scene({ op: "mesh.cylinder", name: "escoba", radius: 0.012, height: 1.4, at: [0, -0.5, 0.7] }, box("cepillo", [-0.15, 0.15], [-0.53, -0.47], [0, 0.1]), { op: "object.join", target: ["escoba", "cepillo"] })
  assert.deepEqual(run(k, { op: "anim.carry", target: "escoba", by: "eva", to: [0.3, -0.5, 0] }).results[0].at, [0.3, -0.5, 0])
  const table = box("mesa", [-0.6, 0.6], [-1.95, -1.25], [0.7, 0.75]), p = scene(table, { op: "mesh.cylinder", name: "sarten", radius: 0.12, height: 0.04, at: [-0.1, -1.5, 0.77] }, box("mango", [0, 0.2], [-1.513, -1.487], [0.772, 0.788]), { op: "object.join", target: ["sarten", "mango"] })
  const pan = run(p, { op: "anim.carry", target: "sarten", by: "eva" }).results[0]
  assert.equal(pan.grip, "handle")
  assert.equal(pan.bones.length, 1)
  const u = scene(table, cup(0, -1.6, 0)), r = run(u, { op: "anim.carry", target: "taza", by: "eva" }).results[0]
  for (let t = r.grabs; t < end(u); t += 0.03) { const b = worldBox(at(u, t), at(u, t).objects.get("taza")!); assert.ok(!(b.max[2] > 0.7 && b.min[2] < 0.75 && b.min[1] < -1.25), `atraviesa el tablero en ${t}`) }
})

test("se cruza de brazos y se coge una mano con la otra; y a donde no llega de sí mismo no le dicen que vaya andando", () => {
  const k = scene()
  run(k, { op: "anim.gait", target: "eva", kind: "stand" }, { op: "anim.pose", target: "eva", start: 0.6, bones: { "mano.r": { reach: { object: "eva", bone: "brazo.l", at: "front" } }, "mano.l": { reach: { object: "eva", bone: "brazo.r", at: "front" } } } })
  assert.deepEqual(problems(k), [])
  const j = scene(), r = run(j, { op: "anim.pose", target: "eva", start: 0.3, bones: { "mano.r": { reach: { object: "eva", bone: "mano.l" } } } })
  assert.equal(r.results[0].bones["mano.r"].gap, undefined)
  const far = run(j, { op: "anim.pose", target: "eva", start: 3, name: "imposible", bones: { "mano.l": { reach: null }, "mano.r": { reach: { object: "eva", bone: "mano.l", at: "left" } } } })
  assert.ok(!(far.warnings ?? []).some((w: string) => /anim\.walk/.test(w)), JSON.stringify(far.warnings))
})

test("la puntera no se mete en la rendija que queda entre el último peldaño y el piso, y ask motion no llama hundirse a rozar un canto", () => {
  const k = scene({ op: "component.create", kind: "stairs", name: "esc", at: [3.5, 1.5, 0], args: { height: 2.7 } }, box("piso", [2.9, 5], [5.35, 9], [2.6, 2.7]))
  const w = run(k, { op: "anim.walk", target: "eva", path: [[3.46, 0.54, 0]], to: [3.46, 7, 2.7] }).results[0], edge = worldBox(k.doc.state, k.doc.state.objects.get("tabica.15")!).min[1]
  for (let t = 0; t < w.end; t += 0.02) { const { o, e, W } = bones(k, t); for (const f of ["pie.l", "pie.r"]) for (const q of soleAt(o.rig, e, e.index.get(f)!)) { const p = m4.point(W, q); assert.ok(p[1] < edge + 0.004 || p[2] > 2.68, `${f} en ${t.toFixed(2)}: ${p}`) } }
  assert.deepEqual(problems(k), [])
})

test("si en el destino hay alguien, se queda a su lado; y volver a pedir el mismo sitio es que ya está ahí", () => {
  const k = scene()
  person(k, "luis", { at: [0, -5, 0], turn: 180 })
  const r = run(k, { op: "anim.walk", target: "eva", to: [0, -5, 0] })
  assert.match(r.warnings.join(" "), /luis/)
  assert.ok(r.results[0].stands[1] > -4.8, "por el lado por el que viene")
  const [x, y, z] = r.results[0].stands
  assert.match(fails(k, { op: "anim.walk", target: "eva", to: [x, y, z + 0.02], face: null }, "no_effect").message, /ya está ahí/)
})

test("los dedos estirados quedan en el plano de la palma aunque en reposo vayan torcidos", () => {
  const bone = (name: string, parent: string | null, head: Vec3, tail: Vec3) => ({ name, parent, head, tail }), fingers = [-0.02, 0, 0.02].flatMap((y, i) => [bone(`d${i}`, "mano", [0.08, y, 0], [0.11, y, 0.018]), bone(`d${i}.2`, `d${i}`, [0.11, y, 0.018], [0.14, y, 0.008])])
  const rig = { bones: [bone("codo", null, [-0.2, 0, 0], [0, 0, 0]), bone("mano", "codo", [0, 0, 0], [0.08, 0, 0]), ...fingers], pose: {}, poses: {}, clips: {} } as unknown as RigDef, palm: Vec3 = [0, 0, -1], hand = handOf(rig, "mano", palm)!, curl = flattened(rig, restsOf(rig), hand, palm), e = evalPose(rig.bones, Object.fromEntries(Object.entries(curl).map(([n, q]) => [n, { q }])))
  for (const [n, i] of e.index) if (n.startsWith("d")) assert.ok(Math.abs(e.tail[i][2]) < 1e-6, `${n} a ${e.tail[i][2]}`)
})

test("de la cama se baja al suelo y anda por él; y de un cajón al que se ha subido, da un salto antes de irse", () => {
  const bed: Op = { op: "component.create", kind: "bed", name: "cama", at: [3, 2.5, 0] }, low = (k: Kulture, t: number): number => Math.min(bones(k, t).head("pie.l")[2], bones(k, t).head("pie.r")[2])
  const k = scene(bed)
  run(k, { op: "anim.act", target: "eva", do: "lie", on: "cama" })
  const w = run(k, { op: "anim.walk", target: "eva", to: [0, 0, 0] }).results[0]
  assert.ok(Math.abs(w.stands[2]) < 0.01, JSON.stringify(w.stands))
  for (let t = w.start; t <= w.end; t += 0.1) assert.ok(low(k, t) < 0.12, `en ${t.toFixed(1)} el pie de abajo va a ${low(k, t)}`)
  const j = scene(box("cajon", [1, 1.5], [-0.25, 0.25], [0, 0.4]))
  run(j, { op: "anim.act", target: "eva", do: "climb", on: "cajon" })
  const off = run(j, { op: "anim.walk", target: "eva", to: [0, -3, 0] }).results[0]
  assert.equal(off.stepsOff, "cajon")
  assert.ok(Math.abs(off.stands[2]) < 0.01)
  assert.deepEqual(problems(j), [])
  const h = fresh()
  run(h, floor, box("alto", [-0.25, 0.25], [-0.25, 0.25], [0, 1.4]))
  person(h, "eva", { at: [0, 0, 1.4] })
  assert.match(fails(h, { op: "anim.walk", target: "eva", to: [0, -3, 0] }, "blocked").message, /subido a "alto"/)
})

test("de un asiento donde le cuelgan los pies, los posa antes de soltarlo", () => {
  const k = scene(box("cama", [-0.5, 0.5], [0.2, 1.6], [0, 0.6])), sit = run(k, { op: "anim.act", target: "eva", do: "sit", on: "cama" }).results[0], up = run(k, { op: "anim.act", target: "eva", do: "stand" }).results[0]
  const foot = (t: number): number => Math.min(bones(k, t).head("pie.l")[2], bones(k, t).head("pie.r")[2]), rest = foot(up.end), seated = hips(k, sit.end)
  let lands = up.start
  while (foot(lands) > rest + 0.01) lands += 0.02
  assert.ok(foot(sit.end) > rest + 0.05 && hips(k, lands) < seated + 0.03, `el pie llega en ${lands.toFixed(2)}, con la cadera a ${hips(k, lands)}; sentado, a ${seated}`)
  assert.ok(problems(k).every((p) => p.what !== "va por el aire"))
})

test("pegado a la silla de la que se levanta, da un paso antes de agacharse; en una cuesta, no", () => {
  const k = scene(...chair)
  run(k, { op: "anim.act", target: "eva", do: "sit", on: "silla" })
  const r = run(k, { op: "anim.act", target: "eva", do: "kneel" })
  assert.ok(r.results[0].walks?.length && !(r.warnings ?? []).some((w: string) => /estorba/.test(w)), JSON.stringify(r.warnings))
  assert.ok(problems(k).every((p) => p.to <= r.results[0].walks[0].end), JSON.stringify(problems(k)))
  const s = fresh()
  run(s, ...ramp(25, true))
  person(s, "eva", { at: [0, 0, 6] })
  assert.equal(run(s, { op: "anim.act", target: "eva", do: "crouch" }).results[0].walks, undefined)
})

test("coger algo después de tocarse la cara, con la otra mano ocupada o al levantarse del suelo", () => {
  const table = box("mesa", [-1.6, -0.4], [-1.85, -1.15], [0, 0.75])
  // Lo que ya soltó una mano no le impide echarse a por otra cosa
  const k = scene(table, cup(-1.1, -1.4, 0.75))
  run(k, { op: "anim.pose", target: "eva", start: 0, until: 1.5, bones: { "mano.r": { reach: { object: "eva", bone: "cabeza", at: "right" } } } })
  assert.deepEqual(run(k, { op: "anim.carry", target: "taza", by: "eva" }).warnings ?? [], [])
  assert.deepEqual(problems(k), [])
  // Con la taza en la derecha, coge la otra del suelo: la taza baja con él, sin latigazos
  const j = scene(table, cup(-1.1, -1.4, 0.75), { op: "mesh.cylinder", name: "otra", radius: 0.04, height: 0.09, at: [1, 0, 0.045] }, box("bulto", [2, 2.5], [-0.25, 0.25], [0, 0.4]))
  run(j, { op: "anim.carry", target: "taza", by: "eva" })
  assert.match(fails(j, { op: "anim.carry", target: "bulto", by: "eva" }, "no_effect").message, /dos manos/)
  const two = run(j, { op: "anim.carry", target: "otra", by: "eva" }).results[0], x = whip(j, /brazo|mano/, two.walks.at(-1).end, end(j)), at2 = (t: number): number => { const s = at(j, t), b = worldBox(s, s.objects.get("taza")!); return (b.min[2] + b.max[2]) / 2 }
  assert.deepEqual(two.bones, ["mano.l"])
  assert.ok(x.speed < 8 && x.turn < 1800, JSON.stringify(x))
  assert.ok(at2(two.grabs) < at2(two.start) - 0.2 && Math.abs(at2(end(j)) - at2(two.start)) < 0.04, `baja y vuelve: ${[two.start, two.grabs, end(j)].map(at2)}`)
  // Pedido mientras está sentado en el suelo, lo lleva a la altura de siempre
  const g = scene(box("mesa", [1.4, 2.6], [-2, -1.3], [0, 0.75]), box("bulto", [2, 2.5], [0.25, 0.75], [0, 0.4]))
  run(g, { op: "anim.act", target: "eva", do: "sit" }, { op: "anim.carry", target: "bulto", by: "eva", on: "mesa" })
  assert.deepEqual(problems(g), [])
})

test("con algo en una mano abre con la otra, y cada pomo es de su cajón", () => {
  const k = scene(box("mesa", [-1.6, -0.4], [-1.85, -1.15], [0, 0.75]), cup(-1.1, -1.4, 0.75), { op: "component.create", kind: "cabinet", name: "comoda", at: [2, 0.8, 0] })
  run(k, { op: "anim.carry", target: "taza", by: "eva" })
  const o = run(k, { op: "anim.use", target: "cajon.4", by: "eva" }).results[0]
  assert.equal(o.hand, "mano.l")
  assert.ok(!k.doc.state.objects.get("pomo.5")!.motion, "el pomo de la puerta de al lado no se mueve")
  assert.ok(whip(k, /brazo|mano/, o.start, o.end).speed < 8)
})

test("tira de una puerta con la mano del lado hacia el que se abre, y la suelta antes de que el canto le pase por delante", () => {
  const k = scene({ op: "component.create", kind: "door", name: "puerta", at: [0, 1.6, 0] }), o = run(k, { op: "anim.use", target: "puerta", by: "eva" }).results[0], x = whip(k, /brazo|mano/, o.touches, o.end + 0.6)
  assert.equal(o.way, "pull")
  assert.equal(o.hand, o.hinge === "left" ? "mano.l" : "mano.r")
  assert.ok(o.leaves - o.touches > 0.5 && x.speed < 6 && x.turn < 1300, JSON.stringify([o, x]))
})
