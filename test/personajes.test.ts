// Personajes y escenas de otros programas: entran con sus huesos, sus pesos y sus animaciones, y se mueven como en su archivo. Con los
// nombres de aquí, les valen las mismas órdenes que a los hechos en Kulture. Lo que dice el archivo lo calcula ayuda-glb.ts, aparte.

import { test } from "node:test"
import assert from "./asegura.ts"
import { readFileSync, writeFileSync } from "node:fs"
import type { Kulture } from "../src/engine.ts"
import { type Obj, type State, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { type RigDef, evalPose, qconj, qmul } from "../src/rig/rig.ts"
import { rolesOf, sided } from "../src/rig/roles.ts"
import { feetOf, gaitOf, groundOf, lowest, measureSoles, steps } from "../src/rig/plant.ts"
import { lateral, named } from "../src/io/gltf-rig.ts"
import { fresh, ok, put } from "./ayuda.ts"
import { Gltf, farthest, glbPlayer } from "./ayuda-glb.ts"

const obj = (k: Kulture, id: string): Obj => k.doc.state.objects.get(id)!
const rigOf = (k: Kulture, id: string): RigDef => obj(k, id).rig!
const points = (s: State, id: string): Vec3[] => { const o = s.objects.get(id)!, W = worldMatrix(s, o), m = evaluatedMesh(o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} y ${b}`)
/** Lo más que se separan una pieza de aquí y la del archivo, en los dos sentidos. */
const gap = (k: Kulture, g: ReturnType<typeof glbPlayer>, id: string, name: string, anim: number | null, t: number): number => { const mine = points(anim === null ? k.doc.state : stateAtTime(k.doc.state, t), id), its = g.points(name, anim, t); return Math.max(farthest(mine, its), farthest(its, mine)) }
const load = (k: Kulture, g: Gltf, name: string) => { put(k, `m/${name}.glb`, g.buffer()); return glbPlayer(`${k.root}/proyectos/m/${name}.glb`) }
const run = (k: Kulture, ...ops: object[]) => ok(k.do({ ops } as any))
const spin = (axis: number, deg: number): number[] => { const q = [0, 0, 0, Math.cos((deg * Math.PI) / 360)]; q[axis] = Math.sin((deg * Math.PI) / 360); return q }

/** Una torre de 12 anillos cuadrados, en centímetros y con Z arriba: como la escribe un FBX pasado a glTF. */
function arm(): Gltf {
  const g = new Gltf(), P: number[] = [], J: number[] = [], W: number[] = [], J2: number[] = [], W2: number[] = [], I: number[] = [], D: number[] = []
  for (let r = 0; r <= 12; r++) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const z = r * 10, u = Math.min(1, Math.max(0, (z - 30) / 60))
    P.push(x * 8, y * 6, z)
    D.push(x * u * 4, 0, 0)
    // Los pesos vienen en dos juegos de cuatro, con morralla: los que mandan están repartidos entre los dos
    J.push(0, 2, 2, 0), W.push((1 - u) * 0.999, 0, 0.001, 0)
    J2.push(1, 0, 2, 2), W2.push(u * 0.999, 0, 0, 0)
  }
  for (let r = 0; r < 12; r++) for (let s = 0; s < 4; s++) { const a = r * 4 + s, b = r * 4 + ((s + 1) % 4); I.push(a, b, b + 4, a, b + 4, a + 4) }
  const joints = (list: number[]) => g.json.accessors.push({ bufferView: g.view(Uint8Array.from(list)), componentType: 5121, type: "VEC4", count: list.length / 4 }) - 1
  const T = (z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -z, 1]
  g.json.meshes.push({ name: "brazo", extras: { targetNames: ["gordo"] }, primitives: [{ attributes: { POSITION: g.real("VEC3", P), JOINTS_0: joints(J), WEIGHTS_0: g.real("VEC4", W), JOINTS_1: joints(J2), WEIGHTS_1: g.real("VEC4", W2) }, targets: [{ POSITION: g.real("VEC3", D) }], indices: g.index(I) }] })
  g.square()
  g.json.skins = [{ name: "robot", joints: [2, 3, 4], inverseBindMatrices: g.real("MAT4", [...T(10), ...T(60), ...T(110)]) }]
  // El nodo de fuera pone los centímetros y endereza; los huesos vienen doblados: la postura en que está no es la de reposo
  g.json.nodes = [
    { name: "Armature", scale: [0.01, 0.01, 0.01], rotation: spin(0, -90), translation: [2, 0, 0], children: [1, 2] }, { name: "brazo", mesh: 0, skin: 0 },
    { name: "rig:Base", translation: [0, 0, 10], rotation: spin(1, 5), children: [3] }, { name: "rig:Codo", translation: [0, 0, 50], rotation: spin(1, 30), children: [4, 5] }, { name: "rig:Codo_end", translation: [0, 0, 50] },
    // Un cartel cogido al codo, que no tiene huesos
    { name: "cartel", mesh: 1, translation: [0, -10, 20], scale: [30, 30, 30] },
  ]
  const q = [spin(1, 5), spin(1, -20), spin(1, 5)].flat(), at = (list: number[]) => g.real("SCALAR", list)
  g.json.animations = [
    { name: "Armature|Saluda", samplers: [{ input: at([0, 0.5, 1.5]), output: g.real("VEC4", q) }, { input: at([0, 1.5]), interpolation: "CUBICSPLINE", output: g.real("VEC3", [0, 0, 0, 0, 0, 50, 0, 40, 0, 10, 0, 0, 0, 0, 60, 0, 0, 0]) }, { input: at([0, 1, 1.5]), output: g.real("SCALAR", [0, 1, 0.5]) }], channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }, { sampler: 1, target: { node: 3, path: "translation" } }, { sampler: 2, target: { node: 1, path: "weights" } }] },
    { name: "Armature|Quieto", samplers: [{ input: at([0, 1]), output: g.real("VEC4", [spin(0, 40), spin(0, 40)].flat()) }], channels: [{ sampler: 0, target: { node: 3, path: "rotation" } }] },
  ]
  return g
}

test("entra con sus huesos, sus pesos y sus animaciones, y se mueve como en su archivo", () => {
  const k = fresh(), g = load(k, arm(), "brazo"), r = run(k, { op: "object.import", file: "m/brazo.glb", name: "robot" }).results[0]
  assert.deepEqual(r.skeletons, [{ id: "robot", bones: 2, clips: ["Saluda (1.5 s)", "Quieto (1 s, en bucle)"] }], "la marca del final no es un hueso, y los nombres van sin lo que añade cada programa")
  const { bones, clips } = rigOf(k, "robot"), skin = obj(k, "brazo").skin!
  assert.deepEqual(bones.map((b) => [b.name, b.parent]), [["Base", null], ["Codo", "Base"]])
  // En metros y de pie, con la punta donde acababa el archivo
  bones.flatMap((b) => [b.head, b.tail]).forEach((p, i) => p.forEach((v, c) => near(v, [[0, 0, 0.1], [0, 0, 0.6], [0, 0, 0.6], [0, 0, 1.1]][i][c], 1e-6, `hueso ${i}`)))
  assert.deepEqual([skin.mode, skin.rig, obj(k, "brazo").parent], ["own", "robot", "robot"])
  assert.deepEqual([obj(k, "cartel").skin!.mode, obj(k, "cartel").skin!.bone], ["rigid", "Codo"], "lo que cuelga de un hueso va atado a él")
  obj(k, "robot").t.forEach((v, c) => near(v, [2, 0, 0][c], 1e-6))
  // Quieto está como venía, doblado; en reposo, recto
  for (const id of ["brazo", "cartel"]) assert.ok(gap(k, g, id, id, null, 0) < 1e-5, `${id} como venía`)
  for (const t of [0, 0.25, 0.5, 0.9, 1.2, 1.5]) for (const id of ["brazo", "cartel"]) { const e = gap(k, g, id, id, 0, t); assert.ok(e < 1.5e-3, `${id} a los ${t} s: ${e}`) }
  assert.ok(clips.Saluda.keys.length < 50, `${clips.Saluda.keys.length} claves`)
  assert.deepEqual(Object.keys(clips.Saluda.keys[0].morphs!), ["brazo"], "los gestos, a nombre de su malla")
  run(k, { op: "anim.play", target: "robot", clip: "Quieto", start: 0 })
  assert.ok(gap(k, g, "brazo", "brazo", 1, 0.5) < 1e-4, "la otra animación")
  run(k, { op: "rig.pose", target: "robot", reset: true })
  const z = points(k.doc.state, "brazo")
  near(Math.max(...z.map((p) => p[2])), 1.2, 1e-5), near(Math.max(...z.map((p) => Math.abs(p[0] - 2))), 0.08, 1e-5, "recto en reposo")
})

test("al cambiar la malla o los huesos conserva sus pesos: no se deducen otros", () => {
  const k = fresh()
  load(k, arm(), "brazo")
  run(k, { op: "object.import", file: "m/brazo.glb", name: "robot" })
  const before = points(k.doc.state, "brazo"), was = obj(k, "brazo").skin!
  const r = run(k, { op: "mesh.slice", target: "brazo", axis: "z", at: 0.55 })
  const sk = obj(k, "brazo").skin!, now = points(k.doc.state, "brazo")
  assert.equal(sk.mode, "own")
  assert.ok(sk.n > was.n, "hay vértices nuevos")
  assert.ok(farthest(before, now) < 1e-6, "los de antes no se mueven")
  assert.ok(farthest(now, before) < 0.1, "y los nuevos caen entre ellos")
  assert.ok(!(r.warnings ?? []).some((w: string) => /vuelto a vincular/.test(w)))
  // Un corte a media altura tira de los dos huesos lo que tiraban sus vecinos
  const m = evaluatedMesh({ ...obj(k, "brazo"), skin: undefined } as Obj), v = Array.from({ length: m.nv }, (_, i) => i).find((i) => Math.abs(m.vert(i)[2] - 0.55) < 1e-6)!, pull = [0, 1, 2, 3].filter((c) => sk.idx[v * 4 + c] === 1).reduce((s, c) => s + sk.w[v * 4 + c], 0)
  near(pull, (55 - 30) / 60, 2e-3, "lo que tira el codo a 55 cm")
  // Con otro nombre siguen siendo los suyos, y sin el codo todo pasa a la base
  run(k, { op: "rig.edit", target: "robot", set: [{ bone: "Codo", name: "antebrazo" }] })
  assert.ok(farthest(points(k.doc.state, "brazo"), now) < 1e-6)
  run(k, { op: "rig.pose", target: "robot", reset: true }, { op: "rig.edit", target: "robot", remove: ["antebrazo"] }, { op: "rig.pose", target: "robot", bones: { Base: { rotate: [0, 90, 0] } } })
  assert.ok(Math.max(...points(k.doc.state, "brazo").map((p) => p[2])) < 0.2, "todo gira con la base")
})

test("todo en una malla (join) y quieto (still) se ven igual que por piezas", () => {
  const k = fresh()
  load(k, arm(), "brazo")
  run(k, { op: "object.import", file: "m/brazo.glb", name: "suelto" }, { op: "object.import", file: "m/brazo.glb", name: "junto", join: true }, { op: "object.import", file: "m/brazo.glb", name: "quieto", still: true })
  const id = [...k.doc.state.objects.values()].find((o) => o.parent === "junto" && o.mesh)!.id, parts = ["brazo", "cartel"], all = (s: State) => parts.flatMap((p) => points(s, p))
  for (const t of [0.5, 1.2]) { const s = stateAtTime(k.doc.state, t); assert.ok(farthest(all(s), points(s, id)) < 1e-5 && farthest(points(s, id), all(s)) < 1e-5, `a los ${t} s`) }
  const still = [...k.doc.state.objects.values()].filter((o) => o.id.startsWith("quieto") || o.parent === "quieto").filter((o) => o.mesh)
  assert.ok(still.length === 2 && still.every((o) => !o.skin))
  assert.ok(farthest(all(k.doc.state), still.flatMap((o) => points(k.doc.state, o.id))) < 1e-5)
})

/** Un muñeco de Kulture, exportado y con los huesos como los llama otro programa. */
async function doll(k: Kulture, more: object[] = []): Promise<string> {
  const S = [[1, "l"], [-1, "r"]] as const, limb = (part: string, up: string, at: number[][]) => S.map(([s, x]) => ({ name: `${part}.${x}`, parent: up === "pecho" || up === "cadera" ? up : `${up}.${x}`, head: [at[0][0] * s, at[0][1], at[0][2]], tail: [at[1][0] * s, at[1][1], at[1][2]] }))
  const bones = [
    { name: "cadera", head: [0, 0, 0.92], tail: [0, 0, 1.05] }, { name: "columna", parent: "cadera", head: [0, 0, 1.05], tail: [0, 0, 1.22] }, { name: "pecho", parent: "columna", head: [0, 0, 1.22], tail: [0, 0, 1.45] }, { name: "cuello", parent: "pecho", head: [0, 0, 1.45], tail: [0, 0, 1.55] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.55], tail: [0, 0, 1.75] },
    ...limb("clavicula", "pecho", [[0.03, 0, 1.42], [0.18, 0, 1.42]]), ...limb("brazo", "clavicula", [[0.18, 0, 1.42], [0.46, 0.01, 1.42]]), ...limb("antebrazo", "brazo", [[0.46, 0.01, 1.42], [0.72, 0, 1.42]]), ...limb("mano", "antebrazo", [[0.72, 0, 1.42], [0.88, 0, 1.42]]),
    ...limb("muslo", "cadera", [[0.1, 0, 0.9], [0.1, -0.01, 0.5]]), ...limb("pierna", "muslo", [[0.1, -0.01, 0.5], [0.1, 0, 0.09]]), ...limb("pie", "pierna", [[0.1, 0, 0.09], [0.1, -0.16, 0.02]]),
  ], box = (name: string, bone: string, size: number[], at: number[]) => [{ op: "mesh.box", name, size, at }, { op: "rig.bind", target: name, rig: "ana", mode: "rigid", bone }]
  run(k, { op: "rig.create", name: "ana", bones, limits: false }, { op: "rig.limits", target: "ana", template: "biped" }, ...box("torso", "pecho", [0.3, 0.18, 0.5], [0, 0, 1.2]), ...box("cara", "cabeza", [0.16, 0.2, 0.22], [0, -0.01, 1.65]),
    ...S.flatMap(([s, x]) => [...box(`muslo ${x}`, `muslo.${x}`, [0.12, 0.12, 0.4], [0.1 * s, 0, 0.7]), ...box(`pierna ${x}`, `pierna.${x}`, [0.1, 0.1, 0.4], [0.1 * s, 0, 0.3]), ...box(`zapato ${x}`, `pie.${x}`, [0.09, 0.26, 0.08], [0.1 * s, -0.06, 0.04]), ...box(`manga ${x}`, `brazo.${x}`, [0.28, 0.08, 0.08], [0.32 * s, 0, 1.42]), ...box(`codo ${x}`, `antebrazo.${x}`, [0.26, 0.07, 0.07], [0.59 * s, 0, 1.42]), ...box(`mano ${x}`, `mano.${x}`, [0.16, 0.08, 0.03], [0.8 * s, 0, 1.42])]), ...more)
  const names: Record<string, string> = { cadera: "Hips", columna: "Spine", pecho: "Spine1", cuello: "Neck", cabeza: "Head" }, other: Record<string, string> = { clavicula: "Shoulder", brazo: "Arm", antebrazo: "ForeArm", mano: "Hand", muslo: "UpLeg", pierna: "Leg", pie: "Foot" }
  const { file } = await (k.io({ action: "export", format: "glb", file: "ana.glb" } as any) as any), b = readFileSync(file), n = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + n).toString())
  for (const x of json.nodes) { const [w, s] = String(x.name).split("."); if (names[x.name]) x.name = `mixamorig:${names[x.name]}`; else if (s && other[w] && x.mesh === undefined) x.name = `mixamorig:${s === "l" ? "Left" : "Right"}${other[w]}` }
  let text = Buffer.from(JSON.stringify(json))
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 32)])
  const head = Buffer.from(b.subarray(0, 20))
  head.writeUInt32LE(text.length, 12), head.writeUInt32LE(b.length - n + text.length, 8)
  writeFileSync(file, Buffer.concat([head, text, b.subarray(20 + n)]))
  return "ana.glb"
}

test("un cuerpo se reconoce por cómo está hecho: sus huesos toman los nombres de aquí y al exportar vuelven a los suyos", async () => {
  // Con un codo algo más alto que el otro: casi nadie es simétrico del todo
  const k = fresh(), file = await doll(k, [{ op: "rig.edit", target: "ana", set: [{ bone: "brazo.l", tail: [0.46, 0.01, 1.45] }, { bone: "antebrazo.l", head: [0.46, 0.01, 1.45] }] }, { op: "object.transform", target: "ana", rotate: [0, 0, 90], move: [3, 1, 0] }]), mine = rigOf(k, "ana")
  const r = run(k, { op: "object.import", file, name: "eva" }).results[0], rig = rigOf(k, "eva")
  assert.equal(r.skeletons[0].body, "biped")
  assert.deepEqual(rig.bones.map((b) => b.name).sort(), mine.bones.map((b) => b.name).sort())
  assert.equal(rig.bones.find((b) => b.name === "mano.l")!.source, "LeftHand")
  assert.deepEqual(Object.keys(rig.limits!).sort(), Object.keys(mine.limits!).sort(), "y sus codos se doblan hacia donde se doblan los codos")
  for (const b of mine.bones) if (b.name !== "cabeza" && !/^(mano|pie)/.test(b.name)) b.tail.forEach((v, c) => near(rig.bones.find((x) => x.name === b.name)!.tail[c], v, 1e-4, b.name))
  // La punta del pie es la puntera, y la de la mano, los dedos
  const tip = (bone: string) => rig.bones.find((b) => b.name === bone)!.tail, sole = obj(k, "ana").t[2]
  near(tip("pie.l")[1] - rig.bones[0].head[1], -0.19, 1e-3), near(tip("pie.l")[2] + sole, 0.04, 1e-3), near(tip("mano.r")[0], -0.88, 1e-3)
  // Venía mirando hacia +X: aquí es su giro, y por dentro mira al frente como todos
  near(((obj(k, "eva").r[2] % 360) + 360) % 360, 90, 0.01), obj(k, "eva").t.forEach((v, c) => near(v, obj(k, "ana").t[c], 1e-4, "su sitio"))
  // Y le valen las órdenes de siempre
  const walk = run(k, { op: "object.delete", target: "ana" }, { op: "anim.walk", target: "eva", to: [3, -2, 0] }, { op: "anim.pose", target: "eva", bones: { cabeza: { lookAt: [0, 0, 1.5] } } }).results[1]
  assert.ok(walk.steps > 3)
  const wrong = k.do({ ops: [{ op: "rig.pose", target: "eva", bones: { LeftHand: { rotate: [0, 0, 10] } } }] } as any) as any
  assert.match(wrong.error.hint, /se llama aquí "mano\.l"/)
  const out = glbPlayer((await (k.io({ action: "export", format: "glb", file: "eva.glb" } as any) as any)).file)
  assert.ok(["Hips", "LeftHand", "RightFoot"].every((n) => out.gltf.nodes.some((x: any) => x.name === n)) && !out.gltf.nodes.some((x: any) => x.name === "mano.l"))
  assert.deepEqual(out.gltf.animations.map((a: any) => a.name), ["escena"], "los pasos que se hizo una orden para sí van dentro, no sueltos")
  // Sin la mano, el guante va con el antebrazo, que es quien la llevaba
  const glove = [...k.doc.state.objects.values()].find((o) => o.parent === "eva" && o.id.startsWith("mano-r"))!.id
  run(k, { op: "rig.edit", target: "eva", remove: ["mano.r"] })
  assert.equal(rigOf(k, "eva").bones[obj(k, glove).skin!.idx[0]].name, "antebrazo.r")
  run(k, { op: "rig.edit", target: "eva", set: [{ bone: "mano.l", name: "garra.l" }] })
  assert.equal(rigOf(k, "eva").bones.find((b) => b.name === "garra.l")!.source, undefined, "un nombre puesto a propósito manda")
})

test("una pata de animal tiene un hueso más: el pie es el que va detrás de los dos largos", () => {
  const leg = (s: string, x: number, y: number) => [[`muslo${s}`, "lomo", [x, y, 0.5], [x, y - 0.03, 0.31]], [`pierna${s}`, `muslo${s}`, [x, y - 0.03, 0.31], [x, y + 0.08, 0.16]], [`corvejon${s}`, `pierna${s}`, [x, y + 0.08, 0.16], [x, y + 0.03, 0.01]], [`pezuña${s}`, `corvejon${s}`, [x, y + 0.03, 0.01], [x, y - 0.02, 0]]] as const
  const bones = [["lomo", null, [0, 0.3, 0.55], [0, -0.3, 0.55]], ["cuello", "lomo", [0, -0.3, 0.55], [0, -0.4, 0.7]], ["morro", "cuello", [0, -0.4, 0.7], [0, -0.7, 0.68]], ...leg("a", 0.07, 0.3), ...leg("b", -0.07, 0.3), ...leg("c", 0.07, -0.2), ...leg("d", -0.07, -0.2)].map(([name, parent, head, tail]) => ({ name, parent, head, tail })) as any
  assert.deepEqual(feetOf({ bones } as any).sort(), ["corvejona", "corvejonb", "corvejonc", "corvejond"])
  const roles = rolesOf({ bones })
  assert.deepEqual([roles.get("muslo" + "a"), roles.get("corvejona"), roles.get("pezuñaa"), roles.get("muslod"), roles.get("morro")], ["muslo.l", "pie.l", "dedos.l", "brazo.r", "cabeza"])
})

test("anda por la escena con la animación que traía, aunque sus pies no sean perfectos", async () => {
  const k = fresh(), file = await doll(k, [{ op: "anim.gait", target: "ana", name: "paseo", speed: 1.2 }])
  run(k, { op: "object.delete", target: "ana" }, { op: "object.import", file, name: "eva" })
  const clip = rigOf(k, "eva").clips.paseo, eva = () => obj(k, "eva") as Obj & { rig: RigDef }, was = gaitOf(k.doc.state, eva(), clip)!
  assert.equal(clip.loop, true)
  assert.ok(clip.keys.at(-1)!.t < clip.duration - 1e-3, "la clave que repite la primera sobra")
  near(Math.hypot(...was.speed), 1.2, 0.1, "lo rápido que anda")
  // Un pie que roza el suelo un instante al pasar no da otra pisada
  const own: RigDef = { ...rigOf(k, "eva"), soles: measureSoles(k.doc.state, eva(), ["pie.l", "pie.r"]) }, up = clip.keys.map((x) => lowest(own, own.bones.findIndex((b) => b.name === "pie.l"), x.pose, 0)), on = new Set(steps(own, clip, 0, 0.05, ["pie.l"]).map((s) => s.key)), air = clip.keys.map((_, n) => n).filter((n) => !on.has(n)), i = air[air.length >> 1], down = clip.keys[up.indexOf(Math.min(...up))].pose
  const graze = { ...clip, keys: clip.keys.map((x, n) => (n === i || n === i + 1 ? { ...x, pose: { ...x.pose, cadera: down.cadera, "pierna.l": down["pierna.l"], "muslo.l": down["muslo.l"], "pie.l": down["pie.l"] } } : x)) }
  const low = (n: number): number => lowest(own, own.bones.findIndex((b) => b.name === "pie.l"), graze.keys[n].pose, 0)
  assert.ok(low(i) < 0.05 && low(i + 1) < 0.05, "roza de verdad")
  assert.ok(!steps(own, graze, 0, 0.05, ["pie.l"]).some((s) => s.key === i), "y no cuenta como pisada")
  assert.ok(gaitOf(k.doc.state, eva(), graze), "sigue siendo de andar")
  const r = run(k, { op: "anim.walk", target: "eva", to: [0, -4, 0], clip: "paseo" })
  assert.equal(r.results[0].clip, "paseo")
  assert.ok((r.warnings ?? []).join(" ").length < 900, "los avisos se leen")
  // Mientras pisa, no resbala
  const feet = ["zapato-l", "zapato-r"].map((s) => [...k.doc.state.objects.values()].find((o) => o.parent === "eva" && o.id.startsWith(s))!.id), T = r.results[0].end
  for (const id of feet) for (let t = 0.8; t < T - 0.8; t += 0.05) {
    const a = points(stateAtTime(k.doc.state, t), id), b = points(stateAtTime(k.doc.state, t + 0.01), id), low = a.map((p, v) => [p[2], v]).sort((x, y) => x[0] - y[0])[0][1]
    if (a[low][2] < 0.004 && b[low][2] < 0.004) assert.ok(Math.hypot(a[low][0] - b[low][0], a[low][1] - b[low][1]) < 0.004, `${id} a los ${t.toFixed(2)} s`)
  }
})

test("anim.copy: el mismo movimiento en otro cuerpo, de otra talla, con los brazos caídos y otros nombres", async () => {
  const k = fresh()
  await doll(k, [{ op: "anim.gait", target: "ana", name: "paseo", speed: 1.2 }, { op: "anim.create", target: "ana", name: "salto", duration: 1, loop: false }, { op: "rig.pose", target: "ana", bones: { cadera: { move: [0.1, 0, -0.2] }, "brazo.l": { aim: [0.3, -1, 0.4] }, "antebrazo.l": { aim: [0, -0.4, 1] }, cabeza: { rotate: [0, 0, 40] } }, limits: false }, { op: "anim.key", target: "ana", clip: "salto", time: 0 }, { op: "rig.pose", target: "ana", reset: true }, { op: "anim.key", target: "ana", clip: "salto", time: 1 }])
  // La mitad de alto, piernas más cortas todavía, un solo hueso en la espalda y brazos pegados al cuerpo
  const side = (s: number, x: string) => [
    { name: `thigh ${x}`, parent: "hips", head: [0.06 * s, 0, 0.4], tail: [0.06 * s, -0.01, 0.22] }, { name: `shin ${x}`, parent: `thigh ${x}`, head: [0.06 * s, -0.01, 0.22], tail: [0.06 * s, 0, 0.05] }, { name: `foot ${x}`, parent: `shin ${x}`, head: [0.06 * s, 0, 0.05], tail: [0.06 * s, -0.09, 0.01] },
    { name: `arm ${x}`, parent: "back", head: [0.11 * s, 0, 0.72], tail: [0.13 * s, 0.01, 0.58] }, { name: `forearm ${x}`, parent: `arm ${x}`, head: [0.13 * s, 0.01, 0.58], tail: [0.14 * s, -0.01, 0.45] }, { name: `hand ${x}`, parent: `forearm ${x}`, head: [0.14 * s, -0.01, 0.45], tail: [0.14 * s, -0.01, 0.38] },
  ], kid = [{ name: "hips", head: [0, 0, 0.42], tail: [0, 0, 0.5] }, { name: "back", parent: "hips", head: [0, 0, 0.5], tail: [0, 0, 0.75] }, { name: "skull", parent: "back", head: [0, 0, 0.78], tail: [0, 0, 0.95] }, ...side(1, "left"), ...side(-1, "right")]
  run(k, { op: "rig.create", name: "leo", bones: kid }, { op: "mesh.box", name: "bota", size: [0.05, 0.14, 0.04], at: [0.06, -0.03, 0.02] }, { op: "rig.bind", target: "bota", rig: "leo", mode: "rigid", bone: "foot left" }, { op: "mesh.box", name: "bota d", size: [0.05, 0.14, 0.04], at: [-0.06, -0.03, 0.02] }, { op: "rig.bind", target: "bota-d", rig: "leo", mode: "rigid", bone: "foot right" })
  const r = run(k, { op: "anim.copy", target: "leo", from: "ana" }).results[0], ana = rigOf(k, "ana"), leo = rigOf(k, "leo")
  assert.deepEqual(r.clips.map((c: any) => c.clip), ["paseo", "salto"])
  assert.deepEqual(r.missing.sort(), ["clavicula.l", "clavicula.r", "columna", "cuello"])
  const twin: Record<string, string> = { "muslo.l": "thigh left", "pierna.r": "shin right", "brazo.l": "arm left", "antebrazo.l": "forearm left", "mano.r": "hand right" }, dir = (rig: RigDef, pose: any, bone: string) => { const p = evalPose(rig.bones, pose), i = p.index.get(bone)!; return v3.norm(v3.sub(p.tail[i], p.head[i])) }, spin = (rig: RigDef, pose: any, bone: string) => { const p = evalPose(rig.bones, pose), i = p.index.get(bone)!; return qmul(p.q[i], qconj(p.rest[i])) }
  for (const clip of ["paseo", "salto"]) ana.clips[clip].keys.forEach((key, n) => {
    const now = leo.clips[clip].keys[n]
    assert.equal(now.t, key.t)
    // Brazos y piernas apuntan a donde los otros; pies, pecho y cabeza giran lo mismo
    for (const [a, b] of Object.entries(twin)) dir(ana, key.pose, a).forEach((v, c) => near(dir(leo, now.pose, b)[c], v, 1e-6, `${clip} ${key.t} ${b}`))
    for (const [a, b] of [["pie.l", "foot left"], ["pecho", "back"], ["cabeza", "skull"], ["cadera", "hips"]]) { const p = spin(ana, key.pose, a), q = spin(leo, now.pose, b); near(Math.abs(p.reduce((s, v, c) => s + v * q[c], 0)), 1, 1e-9, `${clip} ${key.t} ${b}`) }
  })
  // La cadera va de lado en proporción a las piernas, y el pie que pisa queda a la altura que le toca
  const low = leo.clips.salto.keys[0].pose.hips!.t!, at0 = evalPose(leo.bones, leo.clips.salto.keys[0].pose), k0 = (0.42 - 0) / (0.92 - 0)
  near(at0.head[0][0], 0.1 * k0, 1e-3), assert.ok(low.length === 3 && at0.head[0][2] < 0.42 - 0.05, "agachado")
  const foot = (id: string, feet: string[], clip: string, n: number): number => { const rig = rigOf(k, id), floor = groundOf(k.doc.state, obj(k, id), Object.fromEntries(feet.map((f) => [f, rig.soles![f]]))); return Math.min(...feet.map((f) => lowest(rig, rig.bones.findIndex((b) => b.name === f), rig.clips[clip].keys[n].pose, floor))) }
  for (const n of ana.clips.paseo.keys.keys()) near(foot("leo", ["foot left", "foot right"], "paseo", n), foot("ana", ["pie.l", "pie.r"], "paseo", n) * k0, 4e-3, `el pie que pisa, en la clave ${n}`)
  // Y con ella se anda; copiar una sola le cambia el nombre
  const walk = run(k, { op: "anim.walk", target: "leo", to: [2, -2, 0], clip: "paseo" }).results[0]
  assert.equal(walk.clip, "paseo")
  assert.equal(run(k, { op: "anim.copy", target: "leo", from: "ana", clip: "salto", name: "brinco" }).results[0].clips[0].clip, "brinco")
  const bad = (op: object) => (k.do({ ops: [{ op: "anim.copy", target: "leo", from: "ana", ...op }] } as any) as any).error
  assert.match(bad({ clip: "volar" }).message, /volar/)
  assert.match(bad({ name: "x" }).message, /para una sola/)
  assert.match(bad({ from: "leo" }).message, /el mismo esqueleto/)
  run(k, { op: "rig.create", name: "cuerda", template: "chain", from: [5, 0, 0], to: [5, 0, 1], count: 4 })
  assert.match(bad({ target: "cuerda" }).message, /No sé qué hueso de "cuerda" es cuál de "ana"/)
})

test("los dos lados de un cuerpo, aunque venga girado y no sea simétrico del todo", () => {
  // Con los brazos en cruz es casi plano: reflejado de delante atrás también queda igual, pero sus lados son los otros
  const half = [[0.18, 0, 1.42], [0.46, 0.01, 1.42], [0.72, 0, 1.42], [0.1, 0, 0.9], [0.1, -0.01, 0.5], [0.1, 0, 0.09]], heads = [[0, 0, 0.92], [0, 0, 1.2], [0, 0, 1.5], ...half, ...half.map(([x, y, z]) => [-x * 0.9, y, z * 1.03])]
  for (const deg of [0, 90, 37, -120]) {
    const turned = heads.map((p) => m4.point(m4.mul(m4.translation([4, -2, 0]), m4.rotationEuler([0, 0, deg])), p as Vec3)), { side, middle } = lateral(turned, 2.2), want = m4.dir(m4.rotationEuler([0, 0, deg]), [1, 0, 0])
    assert.ok(Math.abs(side[0] * want[0] + side[1] * want[1]) > 0.999, `girado ${deg}: ${side}`)
    near(Math.abs(middle - (4 * side[0] - 2 * side[1])), 0, 0.03, "el medio pasa por la columna")
  }
})

test("los nombres: sin lo que se repite delante, sin repetidos y con su lado al final", () => {
  assert.deepEqual(named(["mixamorig:Hips", "mixamorig:Spine", "mixamorig:Spine"]), ["Hips", "Spine", "Spine.2"])
  assert.deepEqual(named(["Hips", "rig:Spine"]), ["Hips", "rig:Spine"])
  assert.deepEqual(["LeftHandThumb1", "thumb_01_l", "Finger.R", "arm_joint_L_3", "Bright", "leftover", "Tail"].map(sided), ["HandThumb1.l", "thumb_01.l", "Finger.r", "arm_joint_3.l", "Bright", "leftover", "Tail"])
})

test("lo que se mueve sin huesos también entra: grupos estirados, curvas, golpes, lo escondido, cámaras y luces", () => {
  const k = fresh(), g = new Gltf(), at = (list: number[]) => g.real("SCALAR", list)
  for (const x of ["a", "b"]) g.json.meshes[g.square()].name = x
  g.json.cameras = [{ type: "perspective", perspective: { yfov: 0.6, znear: 0.1 } }]
  g.json.extensions = { KHR_lights_punctual: { lights: [{ type: "point", color: [1, 1, 1], intensity: 683 }] } }
  g.json.extensionsUsed = ["KHR_lights_punctual", "KHR_animation_pointer"]
  g.json.scenes[0].nodes = [0, 6]
  g.json.nodes = [
    { name: "mesa", mesh: 0, scale: [2, 2, 2], rotation: spin(1, 30), translation: [1, 0, 0], children: [1, 7] }, { name: "envoltorio", translation: [0, 0.5, 0], rotation: spin(0, 20), children: [2, 3] },
    { name: "bola", mesh: 1, translation: [0, 1, 0], scale: [0.5, 1, 0.5] }, { name: "sorpresa", mesh: 1, translation: [0, 2, 0], scale: [0, 0, 0] }, { name: "ojo", camera: 0, rotation: spin(1, 180) }, { name: "bombilla", translation: [0, 3, 0], extensions: { KHR_lights_punctual: { light: 0 } } }, { name: "aparte", translation: [0, 1, -4], children: [4, 5] },
    // Un envoltorio con una sola cosa dentro no llega a la escena, pero lo que hace sí
    { name: "caja", translation: [1, 0, 0.5], rotation: spin(1, 40), scale: [0.5, 0.5, 0.5], children: [8] }, { name: "moneda", mesh: 1 },
  ]
  g.json.animations = [{ name: "todo", samplers: [
    { input: at([0, 2]), output: g.real("VEC4", [spin(1, 30), spin(1, 150)].flat()) }, { input: at([0, 1, 2]), interpolation: "CUBICSPLINE", output: g.real("VEC3", [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0.5, 1.5, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 0]) },
    { input: at([0, 1.25]), interpolation: "STEP", output: g.real("VEC3", [0, 0, 0, 0.7, 0.7, 0.7]) }, { input: at([0, 2]), output: g.real("VEC3", [0, 1, -4, 2, 1, -4]) }, { input: at([0, 2]), output: g.real("SCALAR", [0.6, 1.2]) }, { input: at([0, 2]), output: g.real("SCALAR", [683, 0]) }, { input: at([0, 2]), output: g.real("VEC3", [0, 0, 0, 1, 0, 0]) },
  ], channels: [ { sampler: 6, target: { node: 8, path: "translation" } },
    { sampler: 0, target: { node: 0, path: "rotation" } }, { sampler: 1, target: { node: 2, path: "translation" } }, { sampler: 2, target: { node: 3, path: "scale" } }, { sampler: 3, target: { node: 6, path: "translation" } },
    { sampler: 4, target: { path: "pointer", extensions: { KHR_animation_pointer: { pointer: "/cameras/0/perspective/yfov" } } } }, { sampler: 5, target: { path: "pointer", extensions: { KHR_animation_pointer: { pointer: "/extensions/KHR_lights_punctual/lights/0/intensity" } } } },
  ] }]
  const f = load(k, g, "suelto"), plain = run(k, { op: "object.import", file: "m/suelto.glb", name: "sin" })
  assert.match(plain.warnings.join(" "), /1 cámara y 1 luz, que se quedan fuera: con cameras: true y lights: true/)
  run(k, { op: "object.delete", target: "sin" })
  const r = run(k, { op: "object.import", file: "m/suelto.glb", name: "v", cameras: true, lights: true, at: [0, 0, 0], anchor: "center", size: { z: 2 } })
  assert.equal(timeLength(k.doc.state), 2)
  assert.deepEqual(r.results[0].animations, ["todo"])
  // Importado a otro tamaño y en otro sitio: todo a la vez, también lo que se mueve
  const s0 = k.doc.state, group = obj(k, "v"), one = points(s0, "mesa"), its = f.points("mesa"), scale = Math.hypot(...one[1].map((v, c) => v - one[0][c])) / Math.hypot(...its[1].map((v, c) => v - its[0][c]))
  for (const t of [0, 0.4, 1, 1.3, 1.7, 2]) {
    const s = stateAtTime(s0, t), put = (p: Vec3): Vec3 => p.map((v, c) => v * scale + group.t[c]) as Vec3
    for (const id of ["mesa", "bola", "moneda", ...(t > 1.25 ? ["sorpresa"] : [])]) { const e = farthest(points(s, id), f.points(id, 0, t).map(put)); assert.ok(e < 2e-5, `${id} a los ${t} s: ${e}`) }
    assert.equal(s.objects.get("sorpresa")!.visible, t > 1.25)
    const W = worldMatrix(s, s.objects.get("ojo")!)
    m4.point(W, [0, 0, 0]).forEach((v, c) => near(v, put(f.at("ojo", 0, t))[c], 1e-5, "cámara"))
    m4.dir(W, [0, 0, -1]).forEach((v, c) => near(v, f.dir("ojo", [0, 0, -1], 0, t)[c], 1e-5, "a dónde mira"))
    near(Math.atan(18 / s.objects.get("ojo")!.camera!.lens / k.doc.state.scene.aspect) * 2, 0.6 + 0.3 * t, 1e-4, "su lente")
    near(s.objects.get("bombilla")!.light!.power, 4 * Math.PI * scale * scale * (1 - t / 2), 1e-3, "sus vatios")
  }
  assert.equal(obj(k, "sorpresa").visible, false)
  assert.equal(k.doc.state.objects.has("caja"), false)
})
