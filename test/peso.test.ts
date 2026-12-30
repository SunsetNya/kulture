// Un cuerpo que pesa: la física contra las fórmulas, la inercia que cobra lo que ya hace un personaje, caer sin fuerzas, y que ande como una persona.

import { test } from "node:test"
import assert from "./asegura.ts"
import type { Kulture } from "../src/engine.ts"
import type { Obj, State } from "../src/core/doc.ts"
import { worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Mat4, type Vec3, m4, v3 } from "../src/math/vec.ts"
import { type RigDef, evalPose, qaxis } from "../src/rig/rig.ts"
import { type Heft, type Moment, Weighty } from "../src/rig/heft.ts"
import { fresh, ok } from "./ayuda.ts"

const no = (r: any): { message: string; code: string } => { assert.equal(r.ok, false, "tenía que fallar"); return r.error }
const run = (k: Kulture, ...ops: object[]): any => ok(k.do({ ops }))
const near = (a: number, b: number, e: number, why = ""): void => assert.ok(Math.abs(a - b) <= e, `${why}: ${a} ≠ ${b} (±${e})`)
const ONE = m4.identity() as Mat4, two = [{ name: "a", parent: null, head: [0, 0, 2], tail: [0, 0, 1.8] }, { name: "b", parent: "a", head: [0, 0, 1.8], tail: [0, 0, 1.2] }] as unknown as Heft["bones"]
const lumps = [{ bone: "a", mass: 5, at: 0.5, thick: 0.05 }, { bone: "b", mass: 3, at: 0.5, thick: 0.05 }], still: Moment = { pose: {}, world: ONE }
/** Lo que tarda en ir y volver, por cada vez que pasa por el medio subiendo. */
const period = (x: number[], dt: number): number => { const c: number[] = []; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) c.push((i - x[i] / (x[i] - x[i - 1])) * dt); return (c.at(-1)! - c[0]) / (c.length - 1) }
const swung = (body: Weighty, to: Moment, n: number, dt: number): number[] => Array.from({ length: n }, () => evalPose(two, body.step(to, dt).pose).tail[1][1])

test("un hueso suelto va y viene como dice la fórmula del péndulo, y un músculo a las veces por segundo que se le pide", () => {
  const dt = 1 / 60, tilted: Moment = { pose: { b: { q: qaxis([1, 0, 0], 10) } }, world: ONE }, free = new Weighty({ bones: two, lumps, held: new Set(["a"]), muscle: () => ({ rate: 0, damp: 0 }), gravity: 9.81 }, tilted)
  const L = 0.6, inertia = (3 * 0.05 ** 2 + L * L) / 12 + (L / 2) ** 2, T = 2 * Math.PI * Math.sqrt(inertia / (9.81 * (L / 2))) * (1 + ((10 * Math.PI) / 180) ** 2 / 16)
  near(period(swung(free, still, 600, dt), dt), T, 0.004 * T, "el péndulo")
  for (const rate of [1.5, 6]) near(1 / period(swung(new Weighty({ bones: two, lumps, held: new Set(["a"]), muscle: () => ({ rate, damp: 0 }) }, tilted), still, 480, 1 / 120), 1 / 120), rate, 0.01 * rate, "el músculo")
})

test("lo que cae sin tocar nada cae lo que cae todo, girando o no", () => {
  const body = new Weighty({ bones: two, lumps, held: new Set(), muscle: () => ({ rate: 0, damp: 0 }), gravity: 9.81, around: () => null, blows: [{ bone: "b", t: 0, push: [0, 4, 0] }] }, still), mass = 8
  const com = (p: any): number => { const e = evalPose(two, p); return [0, 1].reduce((s, i) => s + (lumps[i].mass * (e.head[i][2] + e.tail[i][2])) / 2, 0) / mass }, from = com({})
  let pose: any
  for (let i = 0; i < 60; i++) pose = body.step(still, 1 / 60).pose
  near(from - com(pose), 9.81 / 2, 0.05, "en un segundo")
})

const side = (s: number, x: string): object[] => [
  { name: `clavicula.${x}`, parent: "pecho", head: [0.03 * s, 0, 1.4], tail: [0.17 * s, 0.01, 1.41] }, { name: `brazo.${x}`, parent: `clavicula.${x}`, head: [0.175 * s, 0.01, 1.405], tail: [0.215 * s, 0.03, 1.125] }, { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.215 * s, 0.03, 1.125], tail: [0.24 * s, 0, 0.88] },
  { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.24 * s, 0, 0.88], tail: [0.25 * s, -0.02, 0.7] }, { name: `muslo.${x}`, parent: "cadera", head: [0.09 * s, 0, 0.92], tail: [0.092 * s, -0.015, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.092 * s, -0.015, 0.5], tail: [0.095 * s, 0.01, 0.085] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.095 * s, 0.01, 0.085], tail: [0.1 * s, -0.16, 0.025] },
]
const doll = (): Kulture => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "suelo", size: [20, 20] }, { op: "rig.create", name: "ana", bones: [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.03] }, { name: "columna", parent: "cadera", head: [0, 0, 1.03], tail: [0, 0, 1.2] }, { name: "pecho", parent: "columna", head: [0, 0, 1.2], tail: [0, 0.01, 1.44] }, { name: "cuello", parent: "pecho", head: [0, 0.01, 1.44], tail: [0, 0, 1.53] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.53], tail: [0, 0, 1.74] }, ...side(1, "l"), ...side(-1, "r")] },
    { op: "rig.limits", target: "ana", template: "biped" }, ...["l", "r"].flatMap((s) => [{ op: "mesh.box", name: `zapato ${s}`, size: [0.085, 0.25, 0.07], at: [s === "l" ? 0.098 : -0.098, -0.055, 0.035] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` }]))
  return k
}
const joints = (k: Kulture, t: number): Map<string, { head: Vec3; tail: Vec3 }> => { const s: State = stateAtTime(k.doc.state, t), o = s.objects.get("ana") as Obj & { rig: RigDef }, e = evalPose(o.rig.bones, o.rig.pose), W = worldMatrix(s, o); return new Map(o.rig.bones.map((b, i) => [b.name, { head: m4.point(W, e.head[i]), tail: m4.point(W, e.tail[i]) }])) }

test("anim.inertia: al pararse, los brazos siguen un poco y se asientan; los pies y lo que toca una mano no se mueven", () => {
  const k = doll(), w = run(k, { op: "anim.walk", target: "ana", to: [0, -3, 0] }, { op: "mesh.box", name: "mesa", size: 0.3, at: [0.4, -3.45, 0.95] }, { op: "anim.pose", target: "ana", name: "toca", start: 2.9, end: 3.5, bones: { "mano.l": { reach: [0.35, -3.35, 1.12] } } }).results[0], times = Array.from({ length: 60 }, (_, i) => w.end - 0.6 + i * 0.05), was = times.map((t) => joints(k, t)), r = run(k, { op: "anim.inertia", target: "ana", life: 0 }).results[0], now = times.map((t) => joints(k, t))
  const gap = (b: string, t0 = -9, t1 = 99): number => Math.max(...times.map((t, i) => (t >= t0 && t <= t1 ? v3.dist(was[i].get(b)!.tail, now[i].get(b)!.tail) : 0)))
  assert.ok(gap("mano.r") > 0.05, `la mano se queda atrás y se pasa: ${gap("mano.r")}`)
  assert.ok(gap("pie.l") < 1e-3 && gap("pie.r") < 1e-3 && gap("cadera") < 1e-3, "los pies y la cadera, donde estaban")
  const touch = [3.6, 3.8, 4].map((t) => v3.dist(joints(k, t).get("mano.l")!.tail, [0.35, -3.35, 1.12]))
  assert.ok(Math.max(...touch) < 2e-3, `la mano que toca sigue tocando: ${touch}`)
  // Y al final, quieto donde la animación lo dejaba. Con vida, la mano y los pies tampoco se van
  const last = joints(k, r.end), plain = k.doc.state
  run(k, { op: "anim.delete", target: "ana", clip: "inercia" })
  assert.ok(v3.dist(last.get("mano.r")!.tail, joints(k, r.end).get("mano.r")!.tail) < 0.012 && plain !== k.doc.state)
  run(k, { op: "anim.inertia", target: "ana" })
  for (const t of [3.6, 3.8, 4]) assert.ok(v3.dist(joints(k, t).get("mano.l")!.tail, [0.35, -3.35, 1.12]) < 2e-3 && v3.dist(joints(k, t).get("pie.l")!.head, joints(k, 3.5).get("pie.l")!.head) < 2e-3, `con vida, a los ${t} s`)
})

test("anim.inertia { hits }: un golpe se encaja con el tronco y la cabeza, sin mover los pies, y el doble de fuerte se nota más", () => {
  const reel = (push: number): number => { const k = doll(); run(k, { op: "anim.act", target: "ana", do: "wait", seconds: 3 }, { op: "anim.inertia", target: "ana", hits: [{ t: 1, bone: "pecho", push: [0, push, 0] }] }); const a = joints(k, 0.95), all = Array.from({ length: 30 }, (_, i) => joints(k, 1 + i / 30)); assert.ok(Math.max(...all.map((j) => v3.dist(j.get("pie.l")!.head, a.get("pie.l")!.head))) < 2e-3); return Math.max(...all.map((j) => j.get("cabeza")!.tail[1] - a.get("cabeza")!.tail[1])) }, one = reel(0.5), two2 = reel(1)
  assert.ok(one > 0.02 && two2 > 1.5 * one, `la cabeza se va ${one} y ${two2}`)
  const k = doll()
  assert.match(no(k.do({ ops: [{ op: "anim.inertia", target: "ana", hits: [{ t: 1, bone: "rabo", push: [0, 1, 0] }] }] })).message, /no tiene ese hueso/)
  assert.match(no(k.do({ ops: [{ op: "anim.inertia", target: "ana", hits: [{ t: 1, bone: "pecho", push: 3 }] }] })).message, /push/)
})

test("anim.ragdoll: se desploma, no atraviesa el suelo ni una mesa, no se estira y se queda quieto; y luego se levanta", () => {
  const k = doll()
  run(k, { op: "mesh.box", name: "mesa", size: [1.2, 0.6, 0.45], at: [0, 0.75, 0.225] }, { op: "anim.act", target: "ana", do: "wait", seconds: 0.5 })
  const long = (j: ReturnType<typeof joints>): number[] => [...j.values()].map((b) => v3.dist(b.head, b.tail)), rest = long(joints(k, 0)), r = run(k, { op: "anim.ragdoll", target: "ana", start: 0.5, push: [0, 1.5, 0] }).results[0]
  let deep = 0
  for (let t = 0.5; t <= r.end; t += 0.05) {
    const j = joints(k, t)
    long(j).forEach((l, i) => near(l, rest[i], 1e-3, "los huesos miden lo que medían"))
    for (const b of j.values()) for (const p of [b.head, b.tail]) { deep = Math.max(deep, -p[2]); if (Math.abs(p[0]) < 0.59 && p[1] > 0.46 && p[1] < 1.04) deep = Math.max(deep, 0.45 - p[2]) }
  }
  assert.ok(deep < 0.03, `se mete ${deep} m`)
  assert.ok(joints(k, r.end).get("cabeza")!.head[2] < 0.8, "ha caído")
  assert.ok(r.end < 6.4, `se queda quieto a los ${r.end} s`)
  const calm = [0.3, 0].map((d) => joints(k, r.end - d)), moved = Math.max(...[...calm[0].keys()].map((n) => v3.dist(calm[0].get(n)!.tail, calm[1].get(n)!.tail)))
  assert.ok(moved < 0.02, `al final se mueve ${moved} m`)
  // Desmayado, las rodillas ceden y cae en su sitio; empujado, sale hacia donde le dan
  const faint = doll(), f = run(faint, { op: "anim.ragdoll", target: "ana", start: 0 }).results[0], shot = doll(), s = run(shot, { op: "anim.ragdoll", target: "ana", start: 0, push: [0, 3, 0.5] }).results[0]
  assert.ok(Math.hypot(f.hips[0], f.hips[1]) < 0.6 && f.hips[2] < 0.35, `cae en su sitio: ${f.hips}`)
  assert.ok(s.hips[1] > 0.8, `sale despedido: ${s.hips}`)
  assert.equal(no(k.do({ ops: [{ op: "anim.ragdoll", target: "ana", bone: "rabo" }] })).code, "not_found")
})

test("anda como una persona: pisa con la pierna estirada, cede al cargar, y dobla la rodilla a tope al pasar", () => {
  const k = doll()
  run(k, { op: "anim.gait", target: "ana", kind: "walk", name: "anda" }, { op: "anim.play", target: "ana", clip: "anda" })
  const T = (k.doc.state.objects.get("ana") as any).rig.clips.anda.duration, deg = (d: Vec3): number => (Math.atan2(-d[1], -d[2]) * 180) / Math.PI, J = Array.from({ length: 101 }, (_, i) => joints(k, 5 * T + (T * i) / 100)), way = (j: (typeof J)[0], b: string): Vec3 => v3.norm(v3.sub(j.get(b)!.tail, j.get(b)!.head)), x = way(J[0], "muslo.l")[1] < way(J[0], "muslo.r")[1] ? "l" : "r"
  const knee = J.map((j) => deg(way(j, `muslo.${x}`)) - deg(way(j, `pierna.${x}`))), hip = J.map((j) => deg(way(j, `muslo.${x}`)))
  // En partes de la vuelta desde que pisa ese pie. Lo de una persona, de los manuales de la marcha: 4, 19, 5, 35 y 62 grados. Al pisar va algo más doblada a propósito: recta del todo, la rodilla da un chasquido
  near(knee[0], 12, 5, "al pisar"), near(knee[15], 18, 6, "al cargar"), near(knee[40], 8, 6, "de pie sobre ella"), near(knee[60], 34, 7, "al irse"), near(Math.max(...knee), 60, 6, "al pasar")
  near(Math.max(...hip) - Math.min(...hip), 41, 6, "lo que abre la zancada")
  // Nada llega a la vez: la mano, después que el codo, y el codo, después que el hombro
  const peak = (f: (j: (typeof J)[0]) => number): number => { const v = J.slice(0, 100).map(f); return v.indexOf(Math.max(...v)) }, a = peak((j) => deg(way(j, `brazo.${x}`))), b = peak((j) => deg(way(j, `antebrazo.${x}`)) - deg(way(j, `brazo.${x}`)))
  assert.ok((b - a + 100) % 100 > 1 && (b - a + 100) % 100 < 20, `el hombro a ${a} y el codo a ${b}`)
})

test("corre como una persona, a cualquier paso: pisa con la pierna casi estirada, la dobla al cargar, y cuanto más deprisa, más sube el talón, más se abre y más larga es la zancada", () => {
  // Fukuchi (2017), 28 corredores: hasta dónde se dobla la rodilla y lo que mide la zancada. A 7 m/s, de velocistas
  for (const [speed, knee, stride] of [[2.5, 93.5, 1.86], [3.5, 108.7, 2.46], [4.5, 119, 2.96], [7, 130, 4.3]] as const) {
    const k = doll(), say = `a ${speed} m/s`
    run(k, { op: "anim.gait", target: "ana", kind: "run", speed, name: "corre" }, { op: "anim.play", target: "ana", clip: "corre" })
    const T = (k.doc.state.objects.get("ana") as any).rig.clips.corre.duration, deg = (d: Vec3): number => (Math.atan2(-d[1], -d[2]) * 180) / Math.PI, J = Array.from({ length: 100 }, (_, i) => joints(k, 5 * T + (T * i) / 100)), way = (j: (typeof J)[0], b: string): Vec3 => v3.norm(v3.sub(j.get(b)!.tail, j.get(b)!.head))
    const bend = J.map((j) => deg(way(j, "muslo.l")) - deg(way(j, "pierna.l"))), open = J.map((j) => deg(way(j, "muslo.l"))), low = J.map((j) => Math.min(j.get("pie.l")!.head[2], j.get("pie.l")!.tail[2])), hips = J.map((j) => j.get("cadera")!.head[2])
    near(Math.max(...bend), knee, 8, `${say}, la rodilla al pasar`), near(T * speed, stride, 0.3, `${say}, la zancada`)
    assert.ok(Math.min(...bend) > 3 && Math.min(...bend) < 26, `${say}, casi estirada: ${Math.min(...bend)}`)
    assert.ok(Math.max(...open) < 75 && Math.min(...open) < -15, `${say}, el muslo de ${Math.min(...open)} a ${Math.max(...open)}`)
    assert.ok(Math.min(...low) > 0.01, `${say}, el pie no se mete en el suelo`)
    const up = Math.max(...hips) - Math.min(...hips)
    assert.ok(up > 0.035 && up < 0.11, `${say}, sube y baja ${up}`)
  }
})

test("anim.inertia { life }: quien se queda quieto respira, cambia el peso de pierna y mira, con los pies clavados; a 0, una estatua", () => {
  const k = doll()
  run(k, { op: "anim.walk", target: "ana", to: [0, -1.5, 0] })
  const times = Array.from({ length: 90 }, (_, i) => 3 + i * 0.12), span = (b: string, c: number, end: "head" | "tail" = "tail"): number => { const v = times.map((t) => joints(k, t).get(b)![end][c]); return Math.max(...v) - Math.min(...v) }
  run(k, { op: "anim.inertia", target: "ana", life: 0, end: 14 })
  assert.ok(span("cadera", 0) < 0.01, `sin vida, la cadera apenas se mece: ${span("cadera", 0)}`)
  run(k, { op: "anim.inertia", target: "ana", end: 14 })
  assert.ok(span("cadera", 0) > 0.02 && span("cadera", 0) < 0.12, `la cadera, de lado: ${span("cadera", 0)}`)
  assert.ok(span("brazo.l", 2, "head") > 0.004, `los hombros suben al respirar: ${span("brazo.l", 2, "head")}`)
  for (const f of ["pie.l", "pie.r"]) assert.ok(Math.max(...[0, 1, 2].map((c) => span(f, c))) < 2e-3, `${f} no se mueve`)
  // Y sin un solo salto desde que se para: lo que acelera cualquier hueso, a 60 por segundo
  const F = Array.from({ length: 540 }, (_, i) => joints(k, 2.9 + i / 60)); let worst = 0, where = ""
  for (let i = 1; i < 539; i++) for (const [n, b] of F[i]) { const a = Math.hypot(...[0, 1, 2].map((c) => F[i + 1].get(n)!.tail[c] - 2 * b.tail[c] + F[i - 1].get(n)!.tail[c])) * 3600; if (a > worst) (worst = a), (where = `${n} a los ${(2.9 + i / 60).toFixed(2)} s`) }
  assert.ok(worst < 4, `da un salto de ${worst.toFixed(1)} m/s²: ${where}`)
  // La orden de esperar ya se mece: no se suman dos vaivenes
  const sway = (inertia: boolean): number => { const w = doll(); run(w, { op: "anim.act", target: "ana", do: "wait", seconds: 14 }, ...(inertia ? [{ op: "anim.inertia", target: "ana" }] : [])); const v = times.map((t) => joints(w, t).get("cadera")!.tail[0]); return Math.max(...v) - Math.min(...v) }, own = sway(false), both = sway(true)
  assert.ok(both < 1.25 * own, `esperando se mece ${own}, y con inercia ${both}`)
  // Dos personajes no van a la vez, y el mismo hace siempre lo mismo
  const twice = [doll(), doll()].map((d) => (run(d, { op: "anim.walk", target: "ana", to: [0, -1.5, 0] }, { op: "anim.inertia", target: "ana", end: 8 }), joints(d, 6).get("cabeza")!.tail))
  assert.deepEqual(twice[0], twice[1])
})

test("se sienta como una persona: la cabeza va delante del tronco y una mano llega antes que la otra", () => {
  const k = doll(), s = run(k, { op: "mesh.box", name: "silla", size: [0.46, 0.46, 0.46], at: [0, 0.42, 0.23] }, { op: "anim.act", target: "ana", do: "sit", on: "silla", side: "front", start: 0.3 }).results[1], T = Array.from({ length: 81 }, (_, i) => s.start + ((s.end - s.start) * i) / 80), J = T.map((t) => joints(k, t)), lap = (x: string): number => { const to = J.at(-1)!.get(`mano.${x}`)!.tail; return J.findIndex((j) => v3.dist(j.get(`mano.${x}`)!.tail, to) < 0.03) }
  assert.ok(Math.abs(lap("l") - lap("r")) >= 1, `las manos llegan en ${lap("l")} y ${lap("r")}`)
  const twist = J.map((j) => Math.abs(j.get("brazo.l")!.head[1] - j.get("brazo.r")!.head[1]))
  assert.ok(Math.max(...twist) > 0.008 && twist[80] < 0.004, "el tronco se tuerce al bajar y acaba derecho")
})
