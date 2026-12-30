// Archivos de Blender (.blend), leídos sin Blender: src/io/blend-read.ts y blend-in.ts. Los de test/datos los hizo Blender 5.2, y los números con los que se comparan
// (puntos y caras con sus modificadores ya hechos) son los que dio él.

import { test } from "node:test"
import assert from "./asegura.ts"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Obj, evaluatedMesh, uvOf, worldBox, worldMatrix } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { stateAtTime } from "../src/core/time.ts"
import { evalPose } from "../src/rig/rig.ts"
import { BlendFile } from "../src/io/blend-read.ts"

const open = (file: string, more: object = {}): { k: Kulture; r: any; get: (id: string) => Obj } => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-blend-")))
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  copyFileSync(new URL(`./datos/${file}`, import.meta.url), join(k.root, "proyectos", file))
  const r = k.do({ ops: [{ op: "object.import", file, name: "todo", cameras: true, lights: true, ...more }] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return { k, r, get: (id) => { const o = [...k.doc.state.objects.values()].find((x) => x.name === id || x.id === id); assert.ok(o, `falta ${id}: ${[...k.doc.state.objects.keys()]}`); return o! } }
}
const near = (a: number, b: number, e = 1e-4): void => assert.ok(Math.abs(a - b) < e, `${a}, y tenía que ser ${b}`)

test("una escena de Blender entra como es: mallas en cuadros, modificadores vivos, materiales, foto, luces y cámara", () => {
  const { k, r, get } = open("cuarto.blend")
  // Puntos y caras en crudo, y con los modificadores hechos: los mismos que en Blender
  for (const [id, v, f, ev, ef, mods] of [["suelo", 4, 1, 4, 1, ""], ["mona", 507, 500, 7958, 7872, "subdivision"], ["caja", 8, 6, 96, 98, "bevel"], ["bola", 482, 512, 482, 512, ""], ["fila", 8, 6, 32, 24, "array"], ["hijo", 8, 6, 8, 6, ""]] as const) {
    const o = get(id), e = evaluatedMesh(o)
    assert.deepEqual([o.mesh!.nv, o.mesh!.nf, e.nv, e.nf, o.modifiers.map((m) => m.type).join()], [v, f, ev, ef, mods], id)
  }
  // El hijo cuelga de la caja y está encima de ella, no donde dicen sus números
  assert.equal(get("hijo").parent, get("caja").id)
  const top = worldBox(k.doc.state, get("caja")).max[2], son = worldBox(k.doc.state, get("hijo"))
  near(son.min[2], 0.9); near(top, 0.8); near((son.min[0] + son.max[0]) / 2, -1.6)
  assert.equal(get("escondida").visible, false)
  const m = (id: string, slot = 0): any => k.doc.state.materials.get(get(id).materials[slot]!)
  near(m("mona").metallic, 1); near(m("mona").roughness, 0.22, 0.002); near(m("bola").transmission, 1); near(m("bola").ior, 1.45, 0.002); near(m("caja").coat, 0.6, 0.002)
  assert.ok(m("hijo").emissiveStrength === 6 && m("cono").metallic === 1 && get("cono").materials.length === 2)
  assert.ok(m("suelo").layers.some((l: any) => l.set.photo) && uvOf(get("suelo"))!.length === 8, "el suelo lleva su foto")
  const cam = get("camara"), lamp = get("panel").light!, W = worldMatrix(k.doc.state, cam)
  near(cam.camera!.lens, 40); near(W[12]!, 4.2); near(W[13]!, -5.6); near(W[14]!, 3.2); near(-W[10]!, -Math.cos((65 * Math.PI) / 180))
  assert.deepEqual([lamp.type, lamp.power, lamp.size[0]], ["area", 400, 2])
  assert.equal(get("bombilla").light!.power, 60)
  assert.match(r.warnings.join(" "), /no hay luz alrededor.*scene\.environment.*contrast: 0\.833/)
})

test("esqueleto y pesos, gestos, restas con otra pieza, colecciones repetidas y curvas", () => {
  const { k, r, get } = open("piezas.blend"), s = k.doc.state
  const rig = get("brazo-huesos"), arm = get("brazo"), names = rig.rig!.bones.map((b) => [b.source, b.parent])
  assert.deepEqual(names, [["Upper Arm.L", null], ["Fore Arm.L", rig.rig!.bones[0]!.name], ["Hand.L", rig.rig!.bones[1]!.name]])
  near(rig.rig!.bones[2]!.tail[2], 1.8); near(arm.mesh!.nv, 176)
  // Se dobla: al girar el antebrazo se mueve lo de arriba y lo de abajo no
  const before = worldBox(s, arm)
  assert.ok((k.do({ ops: [{ op: "rig.pose", target: rig.id, bones: { [rig.rig!.bones[1]!.name]: { rotate: [70, 0, 0] } } }] } as any) as any).ok)
  const after = worldBox(k.doc.state, get("brazo"))
  near(before.max[2], 1.8, 0.01); near(after.min[2], 0, 0.01)
  assert.ok(after.max[2] < 1.45 && after.max[2] > 0.8, `doblado llega a ${after.max[2]}`)
  const face = get("cara")
  assert.deepEqual(Object.keys(face.morphs!.keys), ["Nariz", "Alta"])
  near(face.morphs!.on.Nariz!, 0.6)
  near(worldBox(s, face).min[1], -0.5 - 0.6 * 0.3, 0.002)
  // El bloque, con su agujero vivo: los mismos puntos que en Blender, y se mueve con la broca
  const block = evaluatedMesh(get("bloque"))
  assert.deepEqual([block.nv, block.nf, get("bloque").modifiers[0]!.type, get("broca").visible], [72, 40, "boolean", false])
  // Dos faroles, cada uno en su sitio y a su tamaño
  const posts = [...s.objects.values()].filter((o) => /^poste/.test(o.name)).map((o) => worldBox(s, o))
  assert.deepEqual(posts.map((b) => [b.min, b.max].map((q) => Math.round(((q[2]!) + Number.EPSILON) * 100) / 100)), [[0, 0.8], [0, 1.1]])
  near((posts[0]!.min[0] + posts[0]!.max[0]) / 2, 0.4, 0.002); near((posts[1]!.min[1] + posts[1]!.max[1]) / 2, -1.2, 0.002)
  const road = get("camino").curve!
  assert.ok(road.points.length > 20 && !road.closed)
  near(get("Camera").camera!.shift![1], 0.05)
  assert.match(r.warnings.join(" "), /luz lisa.*preset: 'color'.*rotulo.*mesh\.text/s)
})

test("lo que no se puede abrir se dice, y con las opciones de siempre", () => {
  const { get } = open("piezas.blend", { still: true, lights: false, cameras: false })
  assert.ok(get("brazo").mesh && !get("brazo").skin)
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-blend-"))), whole = readFileSync(new URL("./datos/cuarto.blend", import.meta.url))
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  for (const [name, bytes] of [["cortado.blend", whole.subarray(0, 60000)], ["otro.blend", Buffer.from("esto no es de Blender, aunque lo diga su nombre")]] as const) {
    writeFileSync(join(k.root, "proyectos", name), bytes)
    const r = k.do({ ops: [{ op: "object.import", file: name }] } as any) as any
    assert.ok(!r.ok && r.error.message.includes(name), JSON.stringify(r.error))
  }
  const f = new BlendFile(whole)
  assert.ok(f.version >= 500 && f.all("OB").length === 11)
})

test("lo que se mueve en Blender se mueve igual aquí: claves, padres, tiras montadas, huesos, IK, lo que mira o sigue a otro, luz, lente y gestos", () => {
  const { k, r, get } = open("mueve.blend"), want = JSON.parse(readFileSync(new URL("./datos/mueve.json", import.meta.url), "utf8")) as { [frame: string]: { [id: string]: { box?: number[][]; bones?: { [b: string]: number[][] }; m?: number[]; w?: number; lens?: number; hide?: boolean } } }
  assert.ok(!/restricci|driver|no quedan?/.test(r.warnings.join(" ")), r.warnings.join("\n"))
  for (const [f, objects] of Object.entries(want)) {
    const s = stateAtTime(k.doc.state, (Number(f) - 1) / 24)
    for (const [id, w] of Object.entries(objects)) {
      const o = [...s.objects.values()].find((x) => x.name === id)!, W = worldMatrix(s, o), say = `${id} en el fotograma ${f}`
      if (w.box) { const b = worldBox(s, o); for (let c = 0; c < 3; c++) assert.ok(Math.abs(b.min[c]! - w.box[0]![c]!) < 1.5e-3 && Math.abs(b.max[c]! - w.box[1]![c]!) < 1.5e-3, `${say}: ${b.min} ${b.max}, y en Blender ${w.box}`) }
      if (w.bones) { const p = evalPose(o.rig!.bones, o.rig!.pose); o.rig!.bones.forEach((b, i) => { for (const [at, to] of [[p.head[i]!, w.bones![b.source!]![0]!], [p.tail[i]!, w.bones![b.source!]![1]!]] as const) for (let c = 0; c < 3; c++) near(W[c]! * at[0] + W[4 + c]! * at[1] + W[8 + c]! * at[2] + W[12 + c]!, to[c]!, 1.5e-3) }) }
      if (w.m) for (const c of [8, 9, 10, 12, 13, 14]) assert.ok(Math.abs(W[c]! - w.m[c]!) < 2e-3, `${say}: ${W}`)
      if (w.w !== undefined) near(o.light!.power, w.w, 0.01)
      if (w.lens !== undefined) near(o.camera!.lens, w.lens, 0.01)
      if (w.hide !== undefined) assert.equal(o.visible, !w.hide, say)
    }
  }
  // Con sus claves y sus mandos, para poder seguir tocándolas; y las otras acciones del esqueleto, por su nombre
  const t = get("caja").motion!.clips!.cajaAction!.tracks.t!
  assert.ok(t.t.length === 3 && t.arms?.length === 3 && get("mira").motion!.clips!.escena)
  assert.deepEqual(Object.keys(get("brazo-huesos").rig!.clips), ["Golpe", "Saluda"])
  // Sin animaciones, donde se guardó
  assert.ok(!open("mueve.blend", { still: true }).get("caja").motion?.clips)
})

test("los diez ritmos del menú de Blender por sus cuatro lados, y sus curvas en bucle, a saltos, con tope o sumando una onda", () => {
  const { k } = open("ritmos.blend"), want = JSON.parse(readFileSync(new URL("./datos/ritmos.json", import.meta.url), "utf8")) as { [id: string]: { [frame: string]: number } }
  assert.equal(Object.keys(want).length, 52)
  for (const f of Object.keys(want["sine-auto"]!)) {
    const s = stateAtTime(k.doc.state, (Number(f) - 1) / 30), at = new Map([...s.objects.values()].map((o) => [o.name, o.t[2]]))
    for (const [id, w] of Object.entries(want)) assert.ok(Math.abs(at.get(id)! - w[f]!) < 3e-3, `${id} en ${f}: ${at.get(id)}, y en Blender ${w[f]}`)
  }
})
