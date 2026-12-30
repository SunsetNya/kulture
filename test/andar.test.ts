// Personajes que andan: los pasos hechos a medida, ir a un sitio, tomar esquinas, girarse, correr y parar. Se mide en los vértices
// de los zapatos y en el mundo: lo que toca el suelo no se mueve, nada se hunde, ningún hueso da saltos y se acaba donde se dijo.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { covered, layersAt } from "../src/core/motion.ts"
import { bodyOf } from "../src/rig/gait.ts"
import { bend, playPose } from "../src/rig/play.ts"
import { footwork, gaitOf } from "../src/rig/plant.ts"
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
const fails = (k: Kulture, op: object, code: string, path: string) => {
  const r = k.do({ ops: [op] } as any) as any
  assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`)
  assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message)
}
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≠ ${b} (±${eps})`)
const close = (a: readonly number[], b: readonly number[], eps: number, what = "") => a.forEach((x, i) => near(x, b[i], eps, `${what}[${i}] de ${JSON.stringify(a)} y ${JSON.stringify(b)}:`))

// Un muñeco de palo con zapatos de caja, de 1.75 m
const side = (s: number, x: string) => [
  { name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] },
  { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0, 0.1] },
  { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0, 0.1], tail: [0.1 * s, -0.16, 0.03] },
  { name: `brazo.${x}`, parent: "tronco", head: [0.2 * s, 0, 1.45], tail: [0.24 * s, 0.01, 1.17] },
  { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.24 * s, 0.01, 1.17], tail: [0.26 * s, -0.02, 0.92] },
  { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.26 * s, -0.02, 0.92], tail: [0.27 * s, -0.03, 0.8] },
]
const BONES = [
  { name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.5] },
  { name: "cabeza", parent: "tronco", head: [0, 0, 1.52], tail: [0, 0, 1.75] }, ...side(1, "l"), ...side(-1, "r"),
]
const doll = () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "ana", bones: BONES }, ...[[0.1, "l"], [-0.1, "r"]].flatMap(([x, s]) => [
    { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.28, 0.08], at: [Number(x), -0.06, 0.04] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` },
  ]))
  return k
}
const SHOES = ["zapato-l", "zapato-r"]
const rigOf = (k: Kulture, id = "ana") => k.doc.state.objects.get(id)! as any as { id: string; rig: RigDef; motion?: any }
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
const corners = (s: State, id: string): Vec3[] => {
  const o = s.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(s, o)
  return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v)))
}
/** Dónde está un hueso en el mundo. */
const joint = (s: State, name: string, id = "ana") => {
  const o = s.objects.get(id)! as any, e = evalPose(o.rig.bones, o.rig.pose), i = e.index.get(name)!, W = worldMatrix(s, o)
  return { head: m4.point(W, e.head[i]), tail: m4.point(W, e.tail[i]) }
}
/** Lo más que resbala un pie mientras pisa, lo más bajo que llega y cuántas veces pisa. `ground`: el suelo, si se mueve. */
function soles(k: Kulture, ids = SHOES, { from = 0, to = timeLength(k.doc.state), rate = 100, near: touch = 4e-4, ground = (_: State, p: Vec3): Vec3 => p } = {}) {
  let worst = 0, low = Infinity, where = ""
  const stands = ids.map(() => 0), was: (Vec3[] | null)[] = ids.map(() => null), gone = ids.map(() => [0, 0]), down = ids.map(() => false)
  for (let n = 0; n <= Math.round((to - from) * rate); n++) {
    const s = at(k, from + n / rate)
    ids.forEach((id, f) => {
      const p = corners(s, id).map((q) => ground(s, q)), z = Math.min(...p.map((q) => q[2]))
      low = Math.min(low, z)
      if (z < touch && down[f]) {
        const old = was[f]!, c = old.reduce((a, q, i) => (q[2] < old[a][2] - 1e-9 ? i : a), 0)
        gone[f] = [gone[f][0] + p[c][0] - old[c][0], gone[f][1] + p[c][1] - old[c][1]]
        if (Math.hypot(...gone[f]) > worst) (worst = Math.hypot(...gone[f])), (where = `${id} en ${(from + n / rate).toFixed(2)}`)
      } else if (z < touch) (stands[f]++), (gone[f] = [0, 0])
      down[f] = z < touch
      was[f] = p
    })
  }
  return { worst, where, low, stands }
}
/** Lo más que salta un hueso en un milisegundo respecto a seguir como iba, en metros. */
function jolt(k: Kulture, from: number, to: number, id = "ana") {
  let a: Vec3[] | null = null, b: Vec3[] | null = null, worst = 0, where = ""
  for (let n = 0; n <= Math.round((to - from) * 1000); n++) {
    const s = at(k, from + n / 1000), o = s.objects.get(id)! as any, W = worldMatrix(s, o), p = evalPose(o.rig.bones, o.rig.pose).tail.map((x) => m4.point(W, x))
    if (a && b) p.forEach((q, i) => {
      const d = Math.hypot(...[0, 1, 2].map((c) => q[c] - 2 * b![i][c] + a![i][c]))
      if (d > worst) (worst = d), (where = `${o.rig.bones[i].name} en ${from + (n - 1) / 1000}`)
    })
    ;(a = b), (b = p)
  }
  return { worst, where }
}
/** Lo que le falta (o le sobra) a la animación de andar que acaba en ese segundo para que uno de los pies pise justo entonces, en vueltas. */
const offBeat = (k: Kulture, end: number): number => {
  // En el último instante ya no manda nada: se mira un milisegundo antes
  const o = rigOf(k) as any, l = layersAt(o, end - 1e-3).filter((x) => x.play.clip !== "de pie").pop()!, c = o.rig.clips[l.play.clip], time = l.time + 1e-3 * (l.play.speed ?? 1)
  return Math.min(...[...gaitOf(k.doc.state, o, c)!.treads.values()].map((g) => { const x = time / c.duration - g.from; return Math.abs(x - Math.round(x)) }))
}
const G = 9.81

// ------------------------------------------------------------------ pasos hechos a medida

test("las partes del cuerpo se conocen por cómo están puestas, no por su nombre", () => {
  const other = new Map(BONES.map((b, i) => [b.name, `Bone_${i * 7}`])), k = fresh()
  run(k, { op: "rig.create", name: "raro", bones: BONES.map((b) => ({ ...b, name: other.get(b.name), parent: b.parent && other.get(b.parent) })) })
  const body = bodyOf(rigOf(k, "raro").rig)!, n = (x: string) => other.get(x)!
  assert.equal(body.root, n("cadera"))
  assert.deepEqual([body.spine, body.neck], [[n("tronco")], [n("cabeza")]])
  assert.deepEqual(body.legs.map((l) => [l.top, l.low, l.end, l.side]), [[n("muslo.l"), n("pierna.l"), n("pie.l"), 1], [n("muslo.r"), n("pierna.r"), n("pie.r"), -1]])
  assert.deepEqual(body.arms.map((l) => [l.top, l.low, l.end, l.side]), [[n("brazo.l"), n("antebrazo.l"), n("mano.l"), 1], [n("brazo.r"), n("antebrazo.r"), n("mano.r"), -1]])
  run(k, { op: "rig.create", name: "flexo", bones: [{ name: "pie", parent: null, head: [3, 0, 0], tail: [3, 0, 0.3] }, { name: "brazo", parent: "pie", head: [3, 0, 0.3], tail: [3, 0, 0.6] }] })
  assert.equal(bodyOf(rigOf(k, "flexo").rig), null, "una lámpara no anda")
  fails(k, { op: "anim.gait", target: "flexo" }, "unsupported", undefined as any)
})

test("anim.gait: la velocidad y el paso salen de la pierna, los pies van con el suelo y ninguno se hunde", () => {
  const k = doll(), w = run(k, { op: "anim.gait", target: "ana" }).results[0], leg = 0.9
  assert.equal(w.clip, "andar")
  near(w.speed, Math.sqrt(0.2 * G * leg), 1e-3, "lo cómodo para sus piernas")
  const r = run(k, { op: "anim.gait", target: "ana", kind: "run" }).results[0]
  near(r.speed, Math.sqrt(G * leg), 1e-3, "corriendo")
  assert.ok(r.step > 1.3 * w.step && r.duration < w.duration, "corriendo, pasos más largos y más seguidos")
  for (const [name, down] of [["andar", 0.6], ["correr", 0.365625]] as const) {
    const o = rigOf(k), clip = o.rig.clips[name], feet = footwork(k.doc.state, o as any, clip), g = gaitOf(k.doc.state, o as any, clip)!
    assert.ok(feet.length >= 4 && feet.every((f) => f.pinned && f.slides < 3e-4), `${name}: ${JSON.stringify(feet)}`)
    for (const t of g.treads.values()) near(t.long, down, 1e-6, `${name}: lo que pisa cada pie`)
    const [a, b] = [...g.treads.values()]
    near(Math.abs(a.from - b.from), 0.5, 1e-6, "un pie media vuelta detrás del otro")
    // El brazo va al revés que la pierna de su lado
    const s = (() => { run(k, { op: "anim.play", target: "ana", clip: name }); return at(k, 0) })()
    assert.ok(joint(s, "pie.l").head[1] < joint(s, "pie.r").head[1] - 0.2 && joint(s, "mano.r").tail[1] < joint(s, "mano.l").tail[1] - 0.15, `${name}: brazos y piernas cruzados`)
  }
  // La mitad de alto: la mitad de paso, y la velocidad por la raíz de un medio
  run(k, { op: "object.transform", target: "ana", set: { scale: [0.5, 0.5, 0.5] } })
  const half = run(k, { op: "anim.gait", target: "ana", name: "pequeño" }).results[0]
  near(half.step, w.step / 2, 2e-3)
  near(half.speed, w.speed * Math.SQRT1_2, 2e-3)
  // A la velocidad y con la zancada que se digan, y de pie sin mover los pies
  const slow = run(k, { op: "anim.gait", target: "ana", name: "cansado", speed: 0.4, step: 0.2 }).results[0]
  close([slow.speed, slow.step, slow.duration], [0.4, 0.2, 1], 1e-3)
  assert.match(run(k, { op: "anim.gait", target: "ana", name: "prisa", speed: 3 }).warnings.join(), /ya se corre/)
  fails(k, { op: "anim.gait", target: "ana", kind: "stand", speed: 1 }, "bad_params", "speed")
})

// ------------------------------------------------------------------ ir a un sitio

test("anim.walk: llega justo a donde se dijo, sin resbalar, sin hundirse, sin tirones y con las rodillas a su sitio", () => {
  const k = doll(), r = run(k, { op: "anim.walk", target: "ana", to: [0, -3, 0] }).results[0]
  close(r.stands, [0, -3, 0], 1e-3, "llega")
  close(r.faces, [0, -1, 0], 1e-3)
  near(r.length, 3, 0.02)
  assert.deepEqual(r.made, ["andar", "de pie"])
  const feet = soles(k)
  assert.ok(feet.worst < 1e-3, `resbala ${feet.worst}`)
  assert.ok(feet.low > -5e-4, `se hunde ${feet.low}`)
  assert.equal(feet.stands[0] + feet.stands[1], r.steps + 2, "da los pasos que dice")
  assert.ok(offBeat(k, r.end) < 1e-3, `se para cuando un pie pisa, no con él por el aire: ${offBeat(k, r.end)}`)
  // Se pone en marcha y se para poco a poco, y entre medias va siempre igual
  const y = (t: number) => at(k, t).objects.get("ana")!.t[1], speed = (t: number) => (y(t) - y(t + 0.01)) / 0.01
  assert.ok(speed(0) < 0.1 && speed(r.end - 0.02) < 0.1, `sale a ${speed(0)} y llega a ${speed(r.end - 0.02)}`)
  near(speed(1.2), speed(1.7), 1e-6, "a velocidad constante")
  near(speed(1.5), r.speed, 0.15 * r.speed)
  // Ningún hueso salta, y la rodilla se dobla siempre hacia delante aunque no haya límites que lo digan
  const j = jolt(k, 0, r.end + 0.1)
  assert.ok(j.worst < 4e-3, `un tirón de ${j.worst} m: ${j.where}`)
  for (let t = 0; t <= r.end; t += 0.02) {
    const o = at(k, t).objects.get("ana")! as any, e = evalPose(o.rig.bones, o.rig.pose)
    for (const f of ["pie.l", "pie.r"]) assert.ok(bend(e, e.index.get(f)!)[1] < 0, `${f} en ${t}: la rodilla se dobla hacia atrás`)
  }
})

test("en dos pasos cortos la pierna se estira poco a poco: la rodilla no da un tirón", () => {
  const k = doll(), r = run(k, { op: "anim.walk", target: "ana", to: [0, -0.7, 0] }).results[0], j = jolt(k, 0, r.end + 0.05)
  close(r.stands, [0, -0.7, 0], 1e-3)
  assert.ok(j.worst < 4e-3, `un tirón de ${j.worst} m: ${j.where}`)
})

test("cada instante sale igual se pida cuando se pida, y también después de guardar y abrir", async () => {
  const k = doll()
  run(k, { op: "anim.walk", target: "ana", path: [[0, -1, 0]], to: [1.5, -3, 0], change: [{ at: 1.4, run: true }] })
  const times = [2.3, 0.4, 1.7, 0.41, 1.1], poses = times.map((t) => (at(k, t).objects.get("ana") as any).rig.pose), one = JSON.parse(JSON.stringify(k.doc.state.objects.get("ana")!.motion))
  await k.io({ action: "save", file: "andando" } as any)
  await k.io({ action: "open", file: "andando" } as any)
  assert.deepEqual(JSON.parse(JSON.stringify(k.doc.state.objects.get("ana")!.motion)), one)
  for (const i of [3, 0, 4, 2, 1]) {
    const now = (at(k, times[i]).objects.get("ana") as any).rig.pose
    for (const [bone, p] of Object.entries(poses[i] as { [bone: string]: any })) if (p.q) close(now[bone].q, p.q, 1e-12, `${bone} en ${times[i]}`)
  }
  // Un archivo estropeado se rechaza al abrirlo, no al llegar a ese segundo
  const { readFileSync, writeFileSync } = await import("node:fs"), file = join(k.root, "proyectos", "andando.kulture.json"), good = readFileSync(file, "utf8")
  for (const [from, to] of [['"part":"andar"', '"part":7'], ['"step":{"on":"andar"', '"step":{"on":3'], ['"speeds":[[0,0],', '"speeds":[[0,0],[0,1],']]) {
    assert.ok(good.includes(from), from)
    writeFileSync(file, good.replace(from, to))
    await assert.rejects(async () => k.io({ action: "open", file: "andando", force: true } as any), /estropead/i, to)
  }
})

test("se gira antes si va hacia atrás, toma la esquina en curva y se para delante de la mesa, mirándola", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "mesa", size: [1.2, 0.8, 0.75], at: [2.5, 3, 0.375] })
  const r = run(k, { op: "anim.walk", target: "ana", path: [[0.3, 2, 0]], to: { object: "mesa", side: "front" } }).results[0], tall = 1.75
  assert.ok(r.made.includes("en el sitio"), "se gira dando pasos")
  near(r.stands[0], 2.5, 1e-3, "por el medio del lado que se dijo")
  near(r.stands[1], 2.6 - 0.15 * tall, 0.02, "arrimado a la mesa, con sitio para el cuerpo")
  close(r.faces, [0, 1, 0], 0.01, "mirándola")
  const s = soles(k)
  assert.ok(s.worst < 2e-3 && s.low > -6e-4, JSON.stringify(s))
  // Pasa cerca de la esquina cuando dice, y no por la esquina misma: la redondea
  const p = at(k, r.passes[0]).objects.get("ana")!.t, off = Math.hypot(p[0] - 0.3, p[1] - 2)
  assert.ok(off > 0.02 && off < 0.35, `a ${off} m de la esquina`)
  // Gira sin moverse del sitio hasta que echa a andar; y al llegar se para y entonces se gira hacia la mesa, que es mucho giro para dos pasos
  const part = (name: string) => k.doc.state.objects.get("ana")!.motion!.moves!.find((m) => m.name === name)!, turn = part("andar.girar"), mid = at(k, (turn.start + turn.end) / 2)
  near(part("andar.mirar").start, part("andar").end, 1e-9)
  near(Math.abs(mid.objects.get("ana")!.r[2]) > 20 ? 1 : 0, 1, 0, "a mitad ya ha girado")
  // Sin decir el lado, el que tenga más a mano: ya está en él
  fails(k, { op: "anim.walk", target: "ana", to: "mesa", name: "otra" }, "no_effect", "to")
  const round = run(k, { op: "anim.walk", target: "ana", to: { object: "mesa", side: "right" }, name: "otra" }).results[0]
  near(round.start, r.end, 1e-3, "va detrás de la anterior")
  close(round.faces, [-1, 0, 0], 0.01)
})

test("cambia a correr y vuelve a andar sin pararse, donde se le dice", () => {
  const k = doll(), r = run(k, { op: "anim.walk", target: "ana", to: [0, -9, 0], change: [{ at: 2.5, run: true }, { at: 6.5, run: false }] }).results[0]
  assert.deepEqual(r.clip, ["andar", "correr", "andar"])
  close(r.stands, [0, -9, 0], 1e-3)
  assert.ok(offBeat(k, r.end) < 1e-3, `se para a medio paso: ${offBeat(k, r.end)}`)
  const y = (t: number) => -at(k, t).objects.get("ana")!.t[1], speed = (t: number) => (y(t + 0.01) - y(t)) / 0.01, walk = Math.sqrt(0.2 * G * 0.9), dash = Math.sqrt(G * 0.9)
  let last = -1, fast = 0
  for (let t = 0; t < r.end; t += 0.05) {
    assert.ok(y(t) >= last - 1e-9, "nunca hacia atrás")
    last = y(t)
    const v = speed(t)
    if (last > 3.6 && last < 5.6) near(v, dash, 0.12 * dash, `corriendo en ${last} m`)
    if (last > 1 && last < 1.9) near(v, walk, 0.15 * walk, `andando en ${last} m`)
    fast = Math.max(fast, v)
  }
  const s = soles(k)
  assert.ok(s.worst < 3e-3 && s.low > -1e-3, JSON.stringify(s))
  // Mientras se funden, los dos pasos van a la vez: el mismo pie en el mismo momento
  const o = rigOf(k) as any, play = o.motion.plays.find((p: any) => p.clip === "correr"), layers = layersAt(o, play.start + play.fade / 2).filter((l) => l.play.clip !== "de pie")
  const phase = layers.map((l) => { const c = o.rig.clips[l.play.clip], g = gaitOf(k.doc.state, o, c)!.treads.get("pie.l")!; return l.time / c.duration - g.from - g.long / 2 })
  assert.equal(phase.length, 2)
  near(phase[0] - phase[1] - Math.round(phase[0] - phase[1]), 0, 1e-6, "los dos pies izquierdos, a la vez")
  // Y si acaba corriendo, sin volver a andar, también se para cuando un pie pisa
  const away = run(k, { op: "anim.walk", target: "ana", to: [0, -14, 0], change: [{ at: 2, run: true }] }).results[0]
  assert.ok(offBeat(k, away.end) < 1e-3, `se para a medio paso: ${offBeat(k, away.end)}`)
})

test("varias órdenes van una detrás de otra; repetir el nombre cambia esa, y borrarla la quita entera", () => {
  const k = doll(), moves = () => (rigOf(k).motion?.moves ?? []).map((m: any) => m.part ?? m.name), a = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }).results[0], b = run(k, { op: "anim.walk", target: "ana", to: [0, 1, 0] }).results[0]
  assert.deepEqual([a.name, b.name], ["andar", "andar.2"])
  near(b.start, a.end, 1e-3)
  assert.ok(moves().filter((n: string) => n === "andar.2").length >= 2, "girarse es parte de andar")
  close(b.stands, [0, 1, 0], 2e-3)
  fails(k, { op: "anim.walk", target: "ana", to: [3, 0, 0], start: a.end / 2 }, "bad_params", "start")
  // Con el segundo que dio la respuesta, que va redondeado, y sin decirlo
  for (const start of [{ start: b.start }, {}]) {
    const again = run(k, { op: "anim.walk", target: "ana", to: [1, -2, 0], name: "andar.2", ...start })
    close(again.results[0].stands, [1, -2, 0], 2e-3, "la segunda, cambiada, sale de donde acaba la primera")
    near(again.results[0].start, a.end, 1e-3)
    assert.equal(again.warnings, undefined)
  }
  // Si cambia la primera, la segunda ya no enlaza: se dice
  assert.match(run(k, { op: "anim.walk", target: "ana", to: [0, -1.4, 0], name: "andar" }).warnings.join(), /«andar\.2» se hizo para salir de \[0,-2,0\] y ahora sale de \[0,-1\.4,0\], a 0\.6 m.*name: "andar\.2"\)/)
  assert.match(run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0], name: "andar" }).warnings.join(), /«andar\.2» sale en el segundo 1\.92, y esta acaba en el [\d.]+.*start: /)
  assert.deepEqual(run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0], name: "andar" }).warnings, undefined, "y vuelta a su sitio, enlaza")
  assert.equal(moves().filter((n: string) => n === "andar").length, 1)
  const plays = rigOf(k).motion.plays.length
  run(k, { op: "anim.delete", target: "ana", move: "andar.2" })
  assert.deepEqual([...new Set(moves())], ["andar"])
  assert.ok(rigOf(k).motion.plays.length < plays && rigOf(k).motion.plays.every((p: any) => p.part !== "andar.2"), "y deja de sonar lo suyo")
  assert.ok((k.history({ action: "undo", anyone: true } as any) as any).ok !== false)
  assert.ok(moves().includes("andar.2"), "deshacer lo devuelve")
})

test("usa la animación de andar que ya tenga, y si no estaba clavada la clava", () => {
  const k = doll(), contact = { cadera: { move: [0, 0, -0.04] }, "pierna.l": { reach: [0.1, -0.2, 0.13] }, "pie.l": { aim: [0, -1, 0.05] }, "pierna.r": { reach: [-0.1, 0.2, 0.17] }, "pie.r": { aim: [0, -0.8, -0.75] } }
  const passing = { cadera: { move: [0, 0, -0.01] }, "pierna.l": { reach: [0.1, 0, 0.1] }, "pie.l": { aim: [0, -0.16, -0.07] }, "pierna.r": { reach: [-0.1, 0.02, 0.26] } }
  run(k, { op: "anim.create", target: "ana", name: "mi paso", duration: 1, loop: true }, { op: "rig.pose", target: "ana", reset: true, bones: contact }, { op: "anim.key", target: "ana", clip: "mi paso", time: 0, ease: "flow" }, { op: "anim.key", target: "ana", clip: "mi paso", time: 0.5, flip: true, ease: "flow" },
    { op: "rig.pose", target: "ana", reset: true, bones: passing }, { op: "anim.key", target: "ana", clip: "mi paso", time: 0.25, ease: "flow" }, { op: "anim.key", target: "ana", clip: "mi paso", time: 0.75, flip: true, ease: "flow" })
  const r = run(k, { op: "anim.walk", target: "ana", to: [0, -2.5, 0] })
  assert.equal(r.results[0].clip, "mi paso")
  assert.match(r.warnings.join(), /clavado/)
  assert.deepEqual(r.results[0].made, ["de pie"], "la pose que se quedó puesta al hacer la animación no es la de estar quieto")
  const s = soles(k), j = jolt(k, 0, r.results[0].end)
  assert.ok(s.worst < 1e-3, JSON.stringify(s))
  assert.ok(j.worst < 3.5e-3, `la rodilla no da el tirón de llegar al final: ${j.worst} ${j.where}`)
  // Muy lejos de su velocidad, se le hace una; con `clip`, la suya aunque se vea acelerada, y se avisa
  assert.deepEqual(run(k, { op: "anim.walk", target: "ana", to: [0, -8, 0], run: true, name: "corre" }).results[0].clip, "correr")
  assert.match(run(k, { op: "anim.walk", target: "ana", to: [0, 0, 0], clip: "mi paso", speed: 2.5, name: "deprisa" }).warnings.join(), /cámara rápida/)
  run(k, { op: "anim.create", target: "ana", name: "saludo", duration: 1, loop: false }, { op: "anim.key", target: "ana", clip: "saludo", time: 0 })
  fails(k, { op: "anim.walk", target: "ana", to: [3, 0, 0], clip: "saludo", name: "x" }, "bad_params", "clip")
  fails(k, { op: "anim.walk", target: "ana", to: "ana", name: "x" }, "bad_params", "to")
  fails(k, { op: "anim.walk", target: "ana", name: "x" }, "bad_params", "to")
})

test("en un tren en marcha los pies van con el tren, y andar por él lo deja donde se dijo", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "vagon", size: [2, 8, 0.2], at: [0, 0, -0.1] }, { op: "object.parent", target: "ana", parent: "vagon" }, { op: "anim.walk", target: "ana", to: [0, -2, 0] }, { op: "anim.path", target: "vagon", path: [[4, 3, -0.2], [9, 3, -0.2]], duration: 3, front: "right" })
  const s = soles(k, SHOES, { ground: (st, p) => { const q = m4.point(m4.invert(worldMatrix(st, st.objects.get("vagon")!)), p); return [q[0], q[1], q[2] - 0.1] } })
  assert.ok(s.worst < 1e-3 && s.low > -6e-4, `sobre el tren: ${JSON.stringify(s)}`)
  assert.ok(soles(k, SHOES, { to: 1 }).worst > 0.2, "vistos desde el andén, se van con él")
})

test("con cuatro patas anda y trota, cada pata cuando le toca", () => {
  const k = fresh(), leg = (s: number, y: number, x: string, [top, low, end]: string[]) => [
    { name: `${top}.${x}`, parent: y < 0 ? "pecho" : "cadera", head: [0.08 * s, y, 0.44], tail: [0.08 * s, y + (y < 0 ? 0.03 : -0.03), 0.24] },
    { name: `${low}.${x}`, parent: `${top}.${x}`, head: [0.08 * s, y + (y < 0 ? 0.03 : -0.03), 0.24], tail: [0.08 * s, y, 0.05] }, { name: `${end}.${x}`, parent: `${low}.${x}`, head: [0.08 * s, y, 0.05], tail: [0.08 * s, y - 0.06, 0.01] },
  ]
  const paws = [[1, -0.2, "mano.l"], [-1, -0.2, "mano.r"], [1, 0.2, "pie.l"], [-1, 0.2, "pie.r"]] as const
  run(k, { op: "rig.create", name: "ana", bones: [
    { name: "cadera", parent: null, head: [0, 0.22, 0.46], tail: [0, 0.02, 0.48] }, { name: "pecho", parent: "cadera", head: [0, 0.02, 0.48], tail: [0, -0.22, 0.48] }, { name: "cuello", parent: "pecho", head: [0, -0.22, 0.48], tail: [0, -0.34, 0.62] }, { name: "cabeza", parent: "cuello", head: [0, -0.34, 0.62], tail: [0, -0.5, 0.6] },
    ...leg(1, -0.2, "l", ["brazo", "antebrazo", "mano"]), ...leg(-1, -0.2, "r", ["brazo", "antebrazo", "mano"]), ...leg(1, 0.2, "l", ["muslo", "pierna", "pie"]), ...leg(-1, 0.2, "r", ["muslo", "pierna", "pie"]),
  ] }, ...paws.flatMap(([s, y, bone]) => [{ op: "mesh.box", name: `pata ${bone}`, size: [0.05, 0.08, 0.04], at: [0.08 * s, y - 0.02, 0.02] }, { op: "rig.bind", target: `pata-${bone}`, rig: "ana", mode: "rigid", bone }]))
  const ids = [...k.doc.state.objects.values()].filter((o) => o.skin).map((o) => o.id), r = run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0], change: [{ at: 1.5, run: true }] }).results[0]
  assert.deepEqual([ids.length, r.clip], [4, ["andar", "trotar"]])
  close(r.stands, [0, -4, 0], 2e-3)
  const s = soles(k, ids)
  assert.ok(s.worst < 2.5e-3 && s.low > -1e-3, JSON.stringify(s))
  const g = (clip: string) => gaitOf(k.doc.state, rigOf(k) as any, rigOf(k).rig.clips[clip])!.treads, gap = (a: number, b: number) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d) }
  near(gap(g("trotar").get("mano.l")!.from, g("trotar").get("pie.r")!.from), 0, 1e-6, "trotando, en diagonal")
  near(gap(g("andar").get("mano.l")!.from, g("andar").get("pie.l")!.from), 0.25, 1e-6, "andando, una detrás de otra")
})

/** Un perro de 62 cm a la cruz, con su paletilla y con el muslo por encima de las dos partes que doblan la pata de atrás. */
const DOG = [
  { name: "cadera", parent: null, head: [0, 0.3, 0.58], tail: [0, 0.16, 0.58] }, { name: "lomo", parent: "cadera", head: [0, 0.16, 0.58], tail: [0, -0.04, 0.57] }, { name: "pecho", parent: "lomo", head: [0, -0.04, 0.57], tail: [0, -0.28, 0.57] },
  { name: "cuello", parent: "pecho", head: [0, -0.28, 0.58], tail: [0, -0.42, 0.74] }, { name: "cabeza", parent: "cuello", head: [0, -0.42, 0.74], tail: [0, -0.63, 0.71] }, { name: "cola", parent: "cadera", head: [0, 0.31, 0.58], tail: [0, 0.5, 0.48] },
  ...([[1, "l"], [-1, "r"]] as const).flatMap(([s, x]) => [
    { name: `escapula.${x}`, parent: "pecho", head: [0.05 * s, -0.24, 0.6], tail: [0.07 * s, -0.33, 0.44] }, { name: `brazo.${x}`, parent: `escapula.${x}`, head: [0.07 * s, -0.33, 0.44], tail: [0.075 * s, -0.22, 0.31] },
    { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.075 * s, -0.22, 0.31], tail: [0.075 * s, -0.235, 0.09] }, { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.075 * s, -0.235, 0.09], tail: [0.075 * s, -0.285, 0.02] },
    { name: `muslo.${x}`, parent: "cadera", head: [0.055 * s, 0.27, 0.54], tail: [0.075 * s, 0.2, 0.34] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.075 * s, 0.2, 0.34], tail: [0.07 * s, 0.35, 0.17] },
    { name: `cana.${x}`, parent: `pierna.${x}`, head: [0.07 * s, 0.35, 0.17], tail: [0.07 * s, 0.31, 0.045] }, { name: `pie.${x}`, parent: `cana.${x}`, head: [0.07 * s, 0.31, 0.045], tail: [0.07 * s, 0.25, 0.015] },
  ]),
]
test("un perro anda, trota y galopa: la zancada que le toca a cada velocidad, sin que ninguna pata resbale, y al galopar vuela dos veces y encoge el lomo", () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "can", bones: DOG }, ...([[0.07, 0.27, "pie.l"], [-0.07, 0.27, "pie.r"], [0.075, -0.265, "mano.l"], [-0.075, -0.265, "mano.r"]] as const).flatMap(([x, y, bone]) => [{ op: "mesh.box", name: `pata ${bone}`, size: [0.05, 0.08, 0.03], at: [x, y, 0.015] }, { op: "rig.bind", target: `pata-${bone}`, rig: "can", mode: "rigid", bone }]))
  const h = 0.55
  for (const [kind, speed, clip, beats] of [["walk", undefined, "andar", 0], ["run", undefined, "trotar", 0], ["run", 5.5, "galopar", 2]] as const) {
    const r = run(k, { op: "anim.gait", target: "can", kind, ...(speed ? { speed } : {}) }).results[0], o = rigOf(k, "can") as any, c = o.rig.clips[clip], F = r.speed ** 2 / (9.81 * h)
    assert.equal(r.clip, clip)
    // Alexander (1983): la vuelta entera, en alturas de la cadera
    near((2 * r.step) / h, F < 2 ? 2.4 * F ** 0.34 : 1.9 * F ** 0.4, 0.12, `${clip}, la zancada`)
    const feet = footwork(k.doc.state, o, c)
    assert.ok(feet.length >= 4 && feet.every((f) => f.pinned && f.slides < 2e-3), `${clip}: ${JSON.stringify(feet)}`)
    // Los ratos en que no pisa ninguna
    const treads = [...gaitOf(k.doc.state, o, c)!.treads.values()], up = Array.from({ length: 200 }, (_, i) => !treads.some((t) => (((i / 200 - t.from) % 1) + 1) % 1 < t.long)), flights = up.filter((v, i) => v && !up[(i + 199) % 200]).length
    assert.ok(clip === "trotar" ? flights === 2 : flights === beats, `${clip}: ${flights} vuelos`)
    // Lo que se mueve el muslo, y lo que se dobla el lomo: solo al galopar
    const J = Array.from({ length: 24 }, (_, i) => evalPose(o.rig.bones, playPose(o.rig, c, (c.duration * i) / 24))), at = (n: string): number => J[0]!.index.get(n)!, deg = J.map((j) => (Math.atan2(j.tail[at("muslo.l")]![1] - j.head[at("muslo.l")]![1], -(j.tail[at("muslo.l")]![2] - j.head[at("muslo.l")]![2])) * 180) / Math.PI), slant = (j: (typeof J)[0], n: string): number => { const d = v3.sub(j.tail[at(n)]!, j.head[at(n)]!); return (Math.atan2(d[2], -d[1]) * 180) / Math.PI }, back = J.map((j) => slant(j, "cadera") - slant(j, "pecho"))
    assert.ok(Math.max(...deg) - Math.min(...deg) > (kind === "walk" ? 18 : 30), `${clip}: el muslo abre ${Math.max(...deg) - Math.min(...deg)}`)
    const give = Math.max(...back) - Math.min(...back)
    assert.ok(clip === "galopar" ? give > 30 && give < 60 : give < 4, `${clip}: el lomo se dobla ${give}`)
    run(k, { op: "anim.play", target: "can", clip })
    for (let i = 0; i < 24; i++) { const s = stateAtTime(k.doc.state, 3 * c.duration + (c.duration * i) / 24), low = Math.min(...[...s.objects.values()].filter((x) => x.skin).map((x) => worldBox(s, x).min[2])); assert.ok(low > -2e-3 && (up[Math.round((200 * i) / 24)] || low < 4e-3), `${clip}, en ${i}/24 la pata más baja va a ${low}`) }
  }
})

// ------------------------------------------------------------------ línea de tiempo

test("anim.play: la que entra andando va al paso de la que sonaba", () => {
  const k = doll()
  run(k, { op: "anim.gait", target: "ana" }, { op: "anim.gait", target: "ana", kind: "run" }, { op: "anim.play", target: "ana", clip: "andar" })
  const r = run(k, { op: "anim.play", target: "ana", clip: "correr", start: 1.37, fade: 0.5 }).results[0]
  assert.equal(r.timeline[1].inStepWith, "andar")
  const o = rigOf(k) as any
  for (const t of [1.4, 1.6, 1.8]) {
    const [a, b] = layersAt(o, t).map((l) => { const c = o.rig.clips[l.play.clip], g = gaitOf(k.doc.state, o, c)!.treads.get("pie.r")!; return l.time / c.duration - g.from - g.long / 2 })
    near(a - b - Math.round(a - b), 0, 1e-6, `en ${t}`)
  }
  assert.equal(run(k, { op: "anim.play", target: "ana", clip: "correr", start: 1.37, fade: 0.5, from: 0.1 }).results[0].timeline[1].inStepWith, undefined, "si se dice por dónde empieza, por ahí")
  const j = jolt(k, 1.3, 1.95)
  assert.ok(j.worst < 5e-3, `${j.worst} ${j.where}`)
})

test("anim.path { soft }: arranca y frena en los segundos que se digan, y en medio va siempre igual", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "coche", size: [1, 2, 1], at: [0, 0, 0.5] })
  const go = (p: object) => run(k, { op: "anim.path", target: "coche", name: "ir", path: [[0, -4, 0], [0, -8, 0]], ...p }).results[0], y = (t: number) => -at(k, t).objects.get("coche")!.t[1]
  const r = go({ speed: 2, soft: [1, 0.5], start: 1 })
  near(r.end, 1 + 8 / 2 + 0.75, 1e-9, "tarda lo que le cuesta arrancar y frenar")
  near(y(2), 1, 1e-9, "al acabar de arrancar lleva la mitad de lo que llevaría")
  for (const t of [2, 3, 4, 5.2]) near((y(t + 1e-3) - y(t)) / 1e-3, 2, 1e-6, `en ${t}`)
  near(y(r.end), 8, 1e-9)
  near(y(r.passes[1]), 4, 1e-3, "pasa por el punto cuando dice")
  near(go({ duration: 4, soft: 1 }).speed, 8 / 3, 1e-3, "en cuatro segundos justos")
  // Dando tres vueltas solo arranca una vez y frena una
  const w = run(k, { op: "anim.path", target: "coche", name: "ir", path: [[0, 0, 0], [3, 0, 0], [3, 3, 0]], closed: true, repeat: 3, speed: 2, soft: 1 }).results[0]
  near(w.end, (3 * w.length) / 2 + 1, 1e-3)
  const speed = (t: number) => v3.dist(at(k, t).objects.get("coche")!.t as Vec3, at(k, t + 1e-3).objects.get("coche")!.t as Vec3) / 1e-3
  assert.ok(speed(0) < 0.05 && speed(w.end - 2e-3) < 0.05)
  assert.ok(speed(w.length / 2 + 0.5) > 1.5, "al pasar otra vez por el principio no se para")
  near(covered([[0, 0], [1, 2], [2, 2]], 1.5), 2, 1e-12)
  fails(k, { op: "anim.path", target: "coche", path: [[1, 1, 0]], speed: 1, soft: 1, ease: "smooth" }, "bad_params", "ease")
  fails(k, { op: "anim.path", target: "coche", path: [[1, 1, 0]], speed: 1, soft: -1 }, "bad_params", "soft")
})

test("look { times, focus } va con quien anda: todos los fotogramas del mismo tamaño y él en medio", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "cuerpo", size: [0.3, 0.2, 0.6], at: [0, 0, 1.2] }, { op: "rig.bind", target: "cuerpo", rig: "ana", mode: "rigid", bone: "tronco" }, { op: "anim.walk", target: "ana", to: [0, -6, 0] })
  const wide = k.look({ times: 4, view: "right", size: 160 } as any) as any, tight = k.look({ times: 4, view: "right", size: 160, focus: "ana" } as any) as any
  assert.deepEqual(tight.info.follows, ["ana"])
  assert.equal(wide.info.follows, undefined)
  assert.ok(tight.info.cmPerPixel < 0.5 * wide.info.cmPerPixel, `${tight.info.cmPerPixel} y ${wide.info.cmPerPixel} cm por píxel`)
  // Quieto en su sitio, un solo encuadre
  assert.equal((k.look({ times: [0, 0.05], view: "right", size: 160, focus: "ana" } as any) as any).info.follows, undefined)
  assert.ok(worldBox(at(k, 3), at(k, 3).objects.get("cuerpo")!).max[1] < -2)
})
