// BVH: que lo grabado entre como es, que lo de aquí salga igual, y que anim.copy se lo ponga a cualquier cuerpo.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { zxy } from "../src/io/bvh.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { playPose } from "../src/rig/play.ts"
import { type Quat, evalPose, qaxis, qmul } from "../src/rig/rig.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-bvh-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** Dónde está la cabeza de cada hueso en el mundo. */
const heads = (k: any, id: string, clip: string | null, t: number): Record<string, Vec3> => { const st = clip ? k.doc.state : stateAtTime(k.doc.state, t), o = st.objects.get(id), p = evalPose(o.rig.bones, clip ? playPose(o.rig, o.rig.clips[clip], t) : o.rig.pose), W = worldMatrix(st, o); return Object.fromEntries(o.rig.bones.map((b: any, i: number) => [b.name, m4.point(W, p.head[i])])) }
const far = (a: Record<string, Vec3>, b: Record<string, Vec3>): number => Math.max(...Object.keys(a).map((n) => (b[n] ? v3.dist(a[n], b[n]) : Infinity)))

/** Un esqueleto de persona, `k` veces el de siempre; con los brazos en cruz o caídos. */
function person(k = 1, down = false): object[] {
  const arm = down ? [[0.18, 0, 1.42], [0.22, 0.01, 1.14], [0.23, 0, 0.88], [0.23, 0, 0.72]] : [[0.18, 0, 1.42], [0.46, 0.01, 1.42], [0.72, 0, 1.42], [0.88, 0, 1.42]], c = (a: number[], s = 1): number[] => [a[0] * k * s, a[1] * k, a[2] * k]
  const limb = (part: string, up: string, a: number[], b: number[]): object[] => ([[1, "l"], [-1, "r"]] as const).map(([s, x]) => ({ name: `${part}.${x}`, parent: up === "pecho" || up === "cadera" ? up : `${up}.${x}`, head: c(a, s), tail: c(b, s) }))
  return [{ name: "cadera", head: c([0, 0, 0.92]), tail: c([0, 0, 1.05]) }, { name: "columna", parent: "cadera", head: c([0, 0, 1.05]), tail: c([0, 0, 1.22]) }, { name: "pecho", parent: "columna", head: c([0, 0, 1.22]), tail: c([0, 0, 1.45]) }, { name: "cuello", parent: "pecho", head: c([0, 0, 1.45]), tail: c([0, 0, 1.55]) }, { name: "cabeza", parent: "cuello", head: c([0, 0, 1.55]), tail: c([0, 0, 1.75]) },
    ...limb("clavicula", "pecho", [0.03, 0, 1.42], arm[0]), ...limb("brazo", "clavicula", arm[0], arm[1]), ...limb("antebrazo", "brazo", arm[1], arm[2]), ...limb("mano", "antebrazo", arm[2], arm[3]), ...limb("muslo", "cadera", [0.1, 0, 0.9], [0.1, -0.01, 0.5]), ...limb("pierna", "muslo", [0.1, -0.01, 0.5], [0.1, 0, 0.09]), ...limb("pie", "pierna", [0.1, 0, 0.09], [0.1, -0.16, 0.02])]
}

test("un giro cualquiera, en tres ángulos y de vuelta, sin saltos", () => {
  let near: number[] | null = null
  for (let i = 0; i < 400; i++) {
    const q = qmul(qmul(qaxis([0, 1, 0], i * 7), qaxis([1, 0, 0], 90 * Math.sin(i / 9))), qaxis([0, 0, 1], i * 3)) as Quat, a: number[] = zxy(q, near), p = qmul(qmul(qaxis([0, 0, 1], a[0]), qaxis([1, 0, 0], a[1])), qaxis([0, 1, 0], a[2]))
    assert.ok(Math.abs(p.reduce((s, v, k) => s + v * q[k], 0)) > 1 - 1e-12)
    near = a
  }
})

test("un BVH escrito a mano: canales en su orden, sitio, puntas y medida", () => {
  writeFileSync(join(folder, "mano.bvh"), "HIERARCHY\r\nROOT Hips\r\n{\r\n  OFFSET 0 0 0\r\n  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\r\n  JOINT Spine\r\n  {\r\n    OFFSET 0 60 0\r\n    CHANNELS 3 Yrotation Xrotation Zrotation\r\n    End Site\r\n    {\r\n      OFFSET 0 40 0\r\n    }\r\n  }\r\n}\r\nMOTION\r\nFrames: 3\r\nFrame Time: 0.5\r\n0 100 0 0 0 0 0 0 0\r\n0 100 50 0 0 0 0 0 90\r\n0 100 100 0 90 0 90 0 0\r\n")
  const k = fresh(), r = go(k, { op: "object.import", file: "mano.bvh", name: "a", units: "cm" }).results[0], o = k.doc.state.objects.get("a"), clip = Object.keys(o.rig.clips)[0], tip = (t: number): Vec3 => { const p = evalPose(o.rig.bones, playPose(o.rig, o.rig.clips[clip], t)), b = o.rig.bones[1], W = worldMatrix(k.doc.state, o); return m4.point(W, m4.point(m4.identity(), v3.add(p.head[1], v3.scale(m4.dir(m4.identity(), rot(p.q[1])), v3.dist(b.head, b.tail))))) }, rot = ([x, y, z, w]: Quat): Vec3 => [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)]
  assert.equal(o.rig.bones.length, 2)
  assert.equal(o.rig.clips[clip].duration, 1)
  const at = (t: number): Record<string, Vec3> => heads(k, "a", clip, t)
  // La Z del archivo es hacia nosotros (−Y), y la Y, hacia arriba
  const near = (a: Vec3, b: number[], what: string): void => assert.ok(v3.dist(a, b as Vec3) < 1e-4, `${what}: ${a}`)
  const [hip, spine] = o.rig.bones.map((b: any) => b.name)
  near(at(0)[hip], [0, 0, 1], "cadera"), near(at(0)[spine], [0, 0, 1.6], "espalda"), near(tip(0), [0, 0, 2], "punta")
  near(at(0.5)[hip], [0, -0.5, 1], "cadera adelantada"), near(tip(0.5), [-0.4, -0.5, 1.6], "Z a 90°: la punta, a −X")
  near(at(1)[spine], [0, -1.6, 1], "X a 90° en la cadera: la espalda, hacia delante"), near(tip(1), [0, -2, 1], "girar sobre sí no la mueve")
  assert.ok(r.skeletons[0].bones === 2)
  // Sin decir la medida, se supone y se avisa
  assert.match(go(fresh(), { op: "object.import", file: "mano.bvh" }).warnings.join(), /centímetros/)
})

test("lo que anda aquí sale en BVH y vuelve igual, solo o con lo que hace en la escena; y con la Z arriba también se reconoce", async () => {
  const k = fresh()
  go(k, { op: "rig.create", name: "ana", bones: person(), limits: false }, { op: "rig.limits", target: "ana", template: "biped" }, { op: "anim.gait", target: "ana", kind: "walk", name: "anda" }, { op: "anim.walk", target: "ana", to: [2, -1.5, 0] })
  const r = await k.io({ action: "export", file: "ana.bvh", clip: ["anda", "escena"], fps: 60 })
  assert.deepEqual(r.files, ["ana-anda.bvh", "ana-escena.bvh"])
  const b = fresh(), end = timeLength(k.doc.state)
  go(b, { op: "object.import", file: "ana-anda.bvh", name: "solo", units: "cm" }, { op: "object.import", file: "ana-escena.bvh", name: "escena", units: "cm" })
  const names = (id: string): string => Object.keys(b.doc.state.objects.get(id).rig.clips)[0], still = { ...k.doc.state, objects: new Map([["ana", { ...k.doc.state.objects.get("ana"), t: [0, 0, 0], r: [0, 0, 0], motion: undefined }]]) }
  for (const t of [0, 0.25, 0.5]) assert.ok(far(heads({ doc: { state: still } }, "ana", "anda", t), heads(b, "solo", names("solo"), t)) < 1e-3, `a los ${t}`)
  for (const t of [0, 0.5, 1, 2].filter((t) => t < end)) assert.ok(far(heads(k, "ana", null, t), heads(b, "escena", names("escena"), t)) < 1e-3, `en la escena, a los ${t}`)
  // El mismo, girado como lo escribe Blender: con la Z arriba
  const turned = readFileSync(join(folder, "ana-anda.bvh"), "utf8").replace(/OFFSET (\S+) (\S+) (\S+)/g, (_, x, y, z) => `OFFSET ${x} ${-Number(z)} ${y}`)
  writeFileSync(join(folder, "z.bvh"), turned.slice(0, turned.indexOf("MOTION")) + "MOTION\nFrames: 0\nFrame Time: 0.033\n")
  const z = go(b, { op: "object.import", file: "z.bvh", name: "z" }).results[0]
  assert.ok(z.size[2] > 1.6 && z.skeletons[0].body === "biped", JSON.stringify(z))
})

test("anim.copy pasa lo grabado a un cuerpo de otra talla y con los brazos de otra manera: pisa el suelo y hace lo mismo", async () => {
  const k = fresh()
  go(k, { op: "rig.create", name: "ana", bones: person(), limits: false }, { op: "rig.limits", target: "ana", template: "biped" }, { op: "anim.gait", target: "ana", kind: "run", name: "corre" })
  await k.io({ action: "export", file: "corre.bvh", clip: "corre" })
  const b = fresh()
  go(b, { op: "object.import", file: "corre.bvh", name: "actor" }, { op: "rig.create", name: "gigante", bones: person(2.1, true), limits: false })
  const r = go(b, { op: "anim.copy", target: "gigante", from: "actor" }).results[0], clip = r.clips[0].clip
  assert.ok(r.bones === 19 && !r.still, JSON.stringify(r))
  const dir = (h: Record<string, Vec3>, a: string, c: string): Vec3 => v3.norm(v3.sub(h[c], h[a]))
  let low = Infinity
  for (const t of [0, 0.1, 0.2, 0.3, 0.45]) {
    const A = heads(b, "actor", clip, t), G = heads(b, "gigante", clip, t)
    for (const [a, c] of [["brazo.l", "antebrazo.l"], ["antebrazo.r", "mano.r"], ["muslo.l", "pierna.l"], ["pierna.r", "pie.r"]]) assert.ok(v3.dot(dir(A, a, c), dir(G, a, c)) > 0.995, `${a} a los ${t}`)
    low = Math.min(low, G["pie.l"][2], G["pie.r"][2])
  }
  assert.ok(low > 0.05 && low < 0.45, `los pies, sobre el suelo: ${low}`)
})

test("los errores de un BVH dicen qué pasa", async () => {
  const k = fresh(), bad = (text: string): string => { writeFileSync(join(folder, "mal.bvh"), text); const r = k.do({ ops: [{ op: "object.import", file: "mal.bvh" }] }); assert.ok(!r.ok && r.error.code === "bad_params", JSON.stringify(r)); return r.error.message }
  const head = "HIERARCHY\nROOT a\n{\nOFFSET 0 0 0\nCHANNELS 3 Zrotation Xrotation Yrotation\nEnd Site\n{\nOFFSET 0 1 0\n}\n}\nMOTION\nFrames: 2\nFrame Time: 0.1\n"
  assert.match(bad("hola"), /no parece un BVH/)
  assert.match(bad(head + "0 0 0\n0 0"), /dice traer 2 fotogramas y acaba en el 1/)
  assert.match(bad(head.replace("Zrotation", "Wrotation") + "0 0 0\n0 0 0"), /canal que no se conoce/)
  assert.match(bad(head + "0 0 0\n0 x 0"), /tenía que ir un número/)
  const e = (o: object): Promise<any> => k.io({ action: "export", format: "bvh", file: "x.bvh", ...o }).then(() => null, (e: any) => e)
  assert.match((await e({})).message, /ningún esqueleto/)
  go(k, { op: "rig.create", name: "ana", bones: person(), limits: false }, { op: "rig.create", name: "luis", bones: person(), limits: false })
  assert.match((await e({})).message, /Hay 2 esqueletos/)
  assert.ok((await e({ objects: ["ana"], clip: "salta" })).details.example)
})
