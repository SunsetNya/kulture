// Pies que pisan: el movimiento que pasa por las claves sin pararse, los pies clavados (que ruedan pero no resbalan), y que el
// motor, el visor y el GLB digan lo mismo. Se mide en los vértices de la malla, no en los huesos.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, restMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { type Clip, evalPose, qeuler, sampleClip, sampleMorphs } from "../src/rig/rig.ts"
import { autoWeights } from "../src/rig/weights.ts"
import { stateAt } from "../src/rig/bind.ts"
import { m4, type Vec3 } from "../src/math/vec.ts"
import { glbPlayer } from "./ayuda-glb.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})
const ok = (r: any) => {
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≠ ${b} (±${eps})`)

// Dos piernas de palo con zapatos de caja. El suelo, en 0
const side = (s: number, x: string) => [
  { name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] },
  { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0, 0.1] },
  { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0, 0.1], tail: [0.1 * s, -0.16, 0.03] },
]
const bones = [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.7] }, ...side(1, "l"), ...side(-1, "r")]
const legs = (at: Vec3 = [0, 0, 0]) => {
  const k = fresh()
  ok(k.do({ ops: [
    { op: "rig.create", name: "esqueleto", bones: bones.map((b) => ({ ...b, head: b.head.map((c, i) => c + at[i]), tail: b.tail.map((c, i) => c + at[i]) })) },
    ...[[0.1, "l"], [-0.1, "r"]].flatMap(([x, s]) => [
      { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.28, 0.08], at: [Number(x) + at[0], -0.06 + at[1], 0.04 + at[2]] },
      { op: "rig.bind", target: `zapato-${s}`, rig: "esqueleto", mode: "rigid", bone: `pie.${s}` },
    ]),
  ] } as any))
  return k
}
const contact = { "cadera": { move: [0, 0, -0.04] }, "pierna.l": { reach: [0.1, -0.2, 0.13] }, "pie.l": { aim: [0, -1, 0.05] }, "pierna.r": { reach: [-0.1, 0.2, 0.17] }, "pie.r": { aim: [0, -0.8, -0.75] } }
const passing = { "cadera": { move: [0, 0, -0.01] }, "pierna.l": { reach: [0.1, 0, 0.1] }, "pie.l": { aim: [0, -0.16, -0.07] }, "pierna.r": { reach: [-0.1, 0.02, 0.26] } }
const walk = (ease = "flow") => [
  { op: "anim.create", target: "esqueleto", name: "andar", duration: 1, loop: true },
  { op: "rig.pose", target: "esqueleto", reset: true, bones: contact, limits: false },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0, ease }, { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.5, flip: true, ease },
  { op: "rig.pose", target: "esqueleto", reset: true, bones: passing, limits: false },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.25, ease }, { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.75, flip: true, ease },
]
const rigOf = (k: Kulture, id = "esqueleto") => k.doc.state.objects.get(id)!.rig!
/** Los vértices de un zapato en el mundo, en un instante. */
const shoe = (k: Kulture, clip: string, t: number, id: string, rig = "esqueleto"): Vec3[] => {
  const st = stateAt(k.doc.state, rig, rigOf(k, rig).clips[clip], t), o = st.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(st, o)
  return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v)))
}
/** Lo que se mueve sobre el suelo el vértice que lo toca, y las alturas extremas de lo más bajo, entre dos instantes. */
const slide = (k: Kulture, clip: string, from: number, to: number, id: string, speed = 0, rig = "esqueleto") => {
  let was = shoe(k, clip, from, id, rig), x = 0, y = 0, worst = 0, low = Infinity, high = -Infinity
  for (let n = 1; n <= 40; n++) {
    const now = shoe(k, clip, from + ((to - from) * Math.min(n, 39.999)) / 40, id, rig), c = was.reduce((a, p, i) => (p[2] < was[a][2] - 1e-9 ? i : a), 0), z = Math.min(...now.map((p) => p[2]))
    ;(x += now[c][0] - was[c][0]), (y += now[c][1] - was[c][1] - (speed * (to - from)) / 40), (worst = Math.max(worst, Math.hypot(x, y))), (low = Math.min(low, z)), (high = Math.max(high, z)), (was = now)
  }
  return { worst, low, high }
}

test("flow pasa por las claves sin pararse ni pasarse; con dos claves es igual que smooth; las animaciones de antes no cambian", () => {
  const clip = (ease: any, deg: number[], loop = false): Clip => ({ duration: deg.length - (loop ? 0 : 1), loop, keys: deg.map((d, t) => ({ t, ease, pose: { h: { q: qeuler([0, 0, d]), t: [d / 100, 0, 0], s: 1 + d / 100 } }, morphs: { m: { g: d / 100 } } })) })
  const at = (c: Clip, t: number) => {
    const p = sampleClip(c, t).h, deg = (Math.atan2(p.q![2], p.q![3]) * 360) / Math.PI
    near(p.t![0], sampleMorphs(c, t).m.g, 1e-12, "mover y gestos van igual")
    near(p.s! - 1, p.t![0], 1e-12, "y la escala")
    return { deg, x: p.t![0] * 100 }
  }
  const speed = (c: Clip, t: number, what: "deg" | "x") => (at(c, t + 1e-4)[what] - at(c, t - 1e-4)[what]) / 2e-4
  const steady = clip("flow", [0, 30, 60, 90])
  for (const what of ["deg", "x"] as const) {
    near(speed(steady, 1, what), 30, 0.5, `${what}: pasa por la clave a su velocidad`)
    near(speed(steady, 1.5, what), 30, 0.5, `${what}: y sigue igual`)
    near(speed(clip("smooth", [0, 30, 60, 90]), 1, what), 0, 0.5, `${what}: smooth se para`)
    // Pasa por la clave con la misma velocidad por los dos lados, aunque los tramos no sean iguales
    const uneven = clip("flow", [0, 10, 60, 70])
    near(at(uneven, 1)[what], 10, 1e-6)
    near(at(uneven, 1 + 1e-4)[what] - 10, 10 - at(uneven, 1 - 1e-4)[what], 2e-5, `${what}: sin tirones`)
    assert.ok(speed(uneven, 1, what) > 10, `${what}: sin pararse`)
    for (let t = 0; t < 2.99; t += 0.05) assert.ok(at(uneven, t + 0.01)[what] >= at(uneven, t)[what] - 1e-9, `${what}: siempre hacia delante, en ${t}`)
    // Donde da la vuelta, se para; y nunca se pasa de sus claves
    const turn = clip("flow", [0, 50, 40, 45])
    near(speed(turn, 1, what), 0, 0.5, `${what}: da la vuelta`)
    for (let t = 0; t <= 3; t += 0.05) assert.ok(at(turn, t)[what] <= 50 + 1e-6 && at(turn, t)[what] >= -1e-6, `${what}: se pasa en ${t}`)
    for (let t = 0; t <= 1; t += 0.1) near(at(clip("flow", [0, 80]), t)[what], at(clip("smooth", [0, 80]), t)[what], 1e-6, `${what}: dos claves`)
    // En bucle la primera clave también se pasa: la de antes es la última
    const round = clip("flow", [30, 60, 30, 0], true)
    near(at(round, 0)[what], 30, 1e-6)
    near(speed(round, 0.0002, what), speed(round, 3.9998, what), 0.1, `${what}: la costura del bucle`)
    assert.ok(speed(round, 0.0002, what) > 20, `${what}: no se para en la costura`)
  }
  // Una clave smooth, linear o step corta el paso: allí manda lo que se dijo
  const mixed: Clip = { ...steady, keys: steady.keys.map((k, i) => (i === 2 ? { ...k, ease: "smooth" } : k)) }
  near(speed(mixed, 2, "x"), 0, 0.5, "la clave smooth se para")
  const flat: Clip = { ...steady, keys: steady.keys.map((k) => ({ ...k, ease: "linear" })) }
  near(at(flat, 1.25).x, 37.5, 1e-9)
  const k = legs()
  ok(k.do({ ops: walk() } as any))
  ok(k.do({ ops: [{ op: "anim.create", target: "esqueleto", name: "andar", duration: 1, ease: "linear" }] } as any))
  assert.deepEqual(rigOf(k).clips.andar.keys.map((x) => x.ease), ["linear", "linear", "linear", "linear"])
})

test("el talón es del pie, no de la pierna; un codo recto se reparte como siempre", () => {
  const two = (tail: Vec3) => [{ name: "a", parent: null, head: [0, 0, 1] as Vec3, tail: [0, 0, 0.1] as Vec3 }, { name: "b", parent: "a", head: [0, 0, 0.1] as Vec3, tail }]
  const share = (p: Vec3, tail: Vec3) => { const r = autoWeights([...p, ...p], two(tail)); let w = 0; for (let j = 0; j < 4; j++) if (r.idx[j] === 1) w += r.w[j]; return w }
  assert.ok(share([0, 0.05, 0.02], [0, -0.16, 0.04]) > 0.9, `el talón: ${share([0, 0.05, 0.02], [0, -0.16, 0.04])}`)
  assert.ok(share([0, 0.04, 0.3], [0, -0.16, 0.04]) < 0.1, "la pantorrilla sigue siendo de la pierna")
  near(share([0.04, 0, 0.1], [0, 0, -0.7]), 0.5, 1e-6, "en el codo, a medias")
  near(share([0.04, 0, 0.06], [0, 0, -0.7]), 0.76, 0.06, "y pasado el codo, poco a poco")
})

test("anim.plant: los pies ruedan del talón a la punta sin resbalar, sin hundirse ni despegarse, y todos con el mismo suelo", () => {
  const k = legs()
  ok(k.do({ ops: walk() } as any))
  const before = slide(k, "andar", 0, 0.25, "zapato-l", (shoe(k, "andar", 0.25, "zapato-l")[0][1] - shoe(k, "andar", 0, "zapato-l")[0][1]) / 0.25)
  assert.ok(before.worst > 0.008 || before.high > 0.02, `antes resbalaba o flotaba: ${JSON.stringify(before)}`)
  const keys = rigOf(k).clips.andar.keys, r = ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "andar" }] } as any)).results[0]
  assert.deepEqual(r.planted.map((s: any) => [s.foot, s.from, s.to]), [["pie.l", 0, 0.25], ["pie.l", 0.25, 0.5], ["pie.r", 0.5, 0.75], ["pie.r", 0.75, 1]])
  assert.ok(r.slid > 0.01 && r.slides <= 0.001, JSON.stringify(r))
  assert.ok(r.speed > 0.4 && r.speed < 1.5, `velocidad ${r.speed}`)
  // En la malla de verdad, contra un suelo que va siempre a esa velocidad: de que apoya el talón a que despega la punta
  for (const [id, from] of [["zapato-l", 0], ["zapato-r", 0.5]] as const) {
    const s = slide(k, "andar", from, from + 0.5, id, r.speed)
    assert.ok(s.worst < 0.0015, `${id} resbala ${s.worst}`)
    assert.ok(s.low > -0.0005 && s.high < 0.0005, `${id} entre ${s.low} y ${s.high}`)
  }
  // El que avanza va por el aire
  assert.ok(Math.min(...shoe(k, "andar", 0.25, "zapato-r").map((p) => p[2])) > 0.05)
  // Las claves se han movido lo justo, y en ellas la pose es la guardada
  const now = rigOf(k).clips.andar.keys, i = bones.findIndex((b) => b.name === "pie.l")
  now.forEach((key, n) => {
    const a = evalPose(rigOf(k).bones, keys[n].pose).head[i], b = evalPose(rigOf(k).bones, key.pose).head[i]
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.05)
  })
  ok(k.do({ ops: [{ op: "anim.goto", target: "esqueleto", clip: "andar", time: 0.25 }] } as any))
  assert.deepEqual(rigOf(k).pose, now[1].pose)
  // Repetirlo no cambia nada; soltarlos, sí
  const again = ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "andar" }] } as any)).results[0]
  assert.equal(again.adjusted, undefined, JSON.stringify(again.adjusted))
  ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "andar", off: true }] } as any))
  assert.ok(rigOf(k).clips.andar.keys.every((x) => !x.pins))
  assert.ok(slide(k, "andar", 0, 0.5, "zapato-l", r.speed).worst > 0.01)
})

test("andando de verdad el pie que pisa no se mueve, y si a la pierna no le llega baja la cadera", () => {
  const k = legs([2, 1, 0.5])
  // Un paso largo: el pie izquierdo se queda y el cuerpo avanza 0,5 m
  const step = (t: number, y: number, right: number, up: number) => [
    { op: "rig.pose", target: "esqueleto", reset: true, limits: false, bones: { cadera: { move: [0, y, 0] }, "pierna.l": { reach: [2.1, 1, 0.6] }, "pierna.r": { reach: [1.9, 1 + right, 0.6 + up] }, "pie.l": { aim: [0, -0.16, -0.07] }, "pie.r": { aim: [0, -0.16, -0.07] } } },
    { op: "anim.key", target: "esqueleto", clip: "paso", time: t },
  ]
  ok(k.do({ ops: [{ op: "anim.create", target: "esqueleto", name: "paso", duration: 1, loop: false }, ...step(0, 0.25, 0.4, 0), ...step(0.5, 0, 0, 0.15), ...step(1, -0.25, -0.4, 0)] } as any))
  const r = ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "paso" }] } as any)).results[0]
  assert.equal(r.speed, undefined)
  assert.ok(r.slid > 0.004, `antes ${r.slid}`)
  const s = slide(k, "paso", 0, 1, "zapato-l")
  assert.ok(s.worst < 0.001 && Math.abs(s.low - 0.5) < 0.0006 && Math.abs(s.high - 0.5) < 0.0006, JSON.stringify(s))
  const hip = (t: number) => evalPose(rigOf(k).bones, stateAt(k.doc.state, "esqueleto", rigOf(k).clips.paso, t).objects.get("esqueleto")!.rig!.pose).head[0][2]
  assert.ok(hip(0) < hip(0.5) - 0.02, `la cadera baja en la zancada: ${hip(0)} ${hip(0.5)}`)
})

test("anim.key { pin }: agacharse sin que se muevan los pies; sigue al renombrar, duplicar, voltear, guardar y deshacer", async () => {
  const k = legs()
  ok(k.do({ ops: [
    { op: "anim.create", target: "esqueleto", name: "agacharse", duration: 1, loop: false },
    { op: "rig.pose", target: "esqueleto", reset: true }, { op: "anim.key", target: "esqueleto", clip: "agacharse", time: 0, pin: ["pie.l", "pie.r"] },
    { op: "rig.pose", target: "esqueleto", bones: { cadera: { move: [0.05, 0.05, -0.4] } }, pin: ["pie.l", "pie.r"] }, { op: "anim.key", target: "esqueleto", clip: "agacharse", time: 1 },
  ] } as any))
  const still = (id = "zapato-l", rig = "esqueleto") => slide(k, "agacharse", 0, 1, id, 0, rig)
  assert.ok(still().worst < 1e-4 && Math.abs(still().high) < 1e-4, JSON.stringify(still()))
  const pins = rigOf(k).clips.agacharse.keys[0].pins, loose = { ...rigOf(k).clips.agacharse, keys: rigOf(k).clips.agacharse.keys.map(({ pins: _p, ...x }) => x) }
  assert.deepEqual(pins, ["pie.l", "pie.r"])
  // Sin clavar, a media bajada, el pie se levanta o se hunde
  const mid = evalPose(rigOf(k).bones, sampleClip(loose, 0.5)).head[4]
  assert.ok(Math.hypot(mid[0] - 0.1, mid[1], mid[2] - 0.1) > 0.01, `suelto: ${mid}`)
  assert.deepEqual(k.ask({ what: "rig", object: "esqueleto" } as any).clips[0].pinned, [{ bone: "pie.l", from: 0, to: 1 }, { bone: "pie.r", from: 0, to: 1 }])
  // Rehacer la clave no los suelta; pedir [] sí
  ok(k.do({ ops: [{ op: "rig.pose", target: "esqueleto", reset: true }, { op: "anim.key", target: "esqueleto", clip: "agacharse", time: 0 }] } as any))
  assert.deepEqual(rigOf(k).clips.agacharse.keys[0].pins, ["pie.l", "pie.r"])
  ok(k.do({ ops: [{ op: "anim.key", target: "esqueleto", clip: "agacharse", time: 0, pin: [] }] } as any))
  assert.equal(rigOf(k).clips.agacharse.keys[0].pins, undefined)
  k.history({ action: "undo" })
  // Otro nombre para el hueso, y un duplicado
  ok(k.do({ ops: [{ op: "rig.edit", target: "esqueleto", set: [{ bone: "pie.l", name: "zarpa.l" }] }, { op: "object.duplicate", target: "esqueleto", name: "otro", move: [1, 0, 0] }] } as any))
  assert.deepEqual(rigOf(k).clips.agacharse.keys[0].pins, ["zarpa.l", "pie.r"])
  assert.ok(rigOf(k).soles!["zarpa.l"] && !rigOf(k).soles!["pie.l"])
  assert.ok(still().worst < 1e-4)
  assert.deepEqual(rigOf(k, "otro").clips.agacharse.keys[0].pins, ["zarpa.l", "pie.r"])
  await k.io({ action: "save", file: "pies.kulture.json" } as any)
  await k.io({ action: "open", file: "pies.kulture.json" } as any)
  assert.ok(still().worst < 1e-4, "guardar y abrir")
  assert.ok(rigOf(k).soles!["zarpa.l"].length > 3)
  ok(k.do({ ops: [{ op: "rig.edit", target: "esqueleto", remove: ["zarpa.l"] }] } as any))
  assert.deepEqual(rigOf(k).clips.agacharse.keys[0].pins, ["pie.r"])
})

test("el visor y el GLB pisan igual que el motor", async () => {
  const k = legs()
  ok(k.do({ ops: [...walk(), { op: "anim.plant", target: "esqueleto", clip: "andar" }] } as any))
  const o = k.doc.state.objects.get("esqueleto")!, b = k.clipBuffer("esqueleto", o.meshRev, "andar", 30)!, head = JSON.parse(b.subarray(4, 4 + b.readUInt32LE(0)).toString()), mats = new Float32Array(new Uint8Array(b.subarray(4 + b.readUInt32LE(0))).buffer)
  const i = bones.findIndex((x) => x.name === "pie.l"), sk = k.doc.state.objects.get("zapato-l")!, rest = restMesh(sk), W = worldMatrix(k.doc.state, o)
  for (const f of [3, 10, 13]) {
    const M = Array.from(mats.subarray((f * head.bones + i) * 16, (f * head.bones + i) * 16 + 16)), want = shoe(k, "andar", f / 30, "zapato-l")
    for (let v = 0; v < rest.nv; v++) m4.point(W, m4.point(M, m4.point(sk.skin!.bind as any, rest.vert(v)))).forEach((c, x) => near(c, want[v][x], 1e-5, `visor ${f}`))
  }
  const g = glbPlayer((await k.io({ action: "export", format: "glb", file: "pies.glb" } as any) as any).file), p = g.at("pie.l", g.anim("andar"), 10 / 30)
  const want = m4.point(W, evalPose(rigOf(k).bones, stateAt(k.doc.state, "esqueleto", rigOf(k).clips.andar, 10 / 30).objects.get("esqueleto")!.rig!.pose).head[i])
  p.forEach((x, c) => near(x, want[c], 1e-3, "GLB"))
})

test("look { anim } dice cuánto resbala y qué hacer; los avisos y errores de anim.plant traen números", () => {
  const k = legs()
  ok(k.do({ ops: walk() } as any))
  const look = () => (k.look({ anim: { clip: "andar", frames: 2 }, view: "right", size: 160 } as any) as any).info
  let i = look()
  assert.ok(i.feet.length === 4 && i.feet.some((s: any) => s.slides > 0.01), JSON.stringify(i.feet))
  assert.match(i.advice, /anim\.plant/)
  ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "andar" }] } as any))
  i = look()
  assert.ok(i.feet.every((s: any) => s.pinned && s.slides < 0.002) && !i.advice, JSON.stringify(i))
  const plant = (extra: object) => k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "andar", ...extra }] } as any) as any
  assert.match(plant({ ground: -0.5 }).error.hint, /pie\.l 0\.5/)
  assert.match(plant({ feet: ["cadera"] }).error.message, /no se puede clavar/)
  ok(k.do({ ops: [{ op: "anim.create", target: "esqueleto", name: "corto", duration: 1 }, { op: "anim.key", target: "esqueleto", clip: "corto", time: 0 }] } as any))
  assert.match((k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "corto" }] } as any) as any).error.message, /al menos dos claves/)
  // Con solo las dos claves de contacto, pisa el que va hacia atrás; el que avanza no se clava aunque salga y llegue a ras de suelo
  ok(k.do({ ops: [{ op: "anim.create", target: "esqueleto", name: "corto", duration: 1 }, ...walk().slice(1, 4).map((o: any) => (o.clip ? { ...o, clip: "corto" } : o))] } as any))
  const corto = ok(k.do({ ops: [{ op: "anim.plant", target: "esqueleto", clip: "corto" }] } as any))
  assert.deepEqual(corto.results[0].planted.map((s: any) => [s.foot, s.from]), [["pie.l", 0], ["pie.r", 0.5]])
  // Dos velocidades de suelo: un paso mucho más corto que el otro
  ok(k.do({ ops: [{ op: "anim.delete", target: "esqueleto", clip: "andar", time: 0.25 }, { op: "rig.pose", target: "esqueleto", reset: true, limits: false, bones: { ...passing, "pierna.l": { reach: [0.1, -0.17, 0.1] } } }, { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.25 }] } as any))
  assert.match(plant({}).warnings.join(" "), /no va siempre a la misma velocidad.*m\/s/)
})
