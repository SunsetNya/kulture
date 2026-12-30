// Esqueletos y animación: las cuentas de los huesos, las plantillas, los pesos automáticos, el vínculo que se
// mantiene solo, las animaciones, y que el render, el visor y el GLB deformen exactamente igual que el motor.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { flexed, type State, evaluatedMesh, restMesh, restTriangles, shownTriangles, worldBox, worldMatrix, isPosed } from "../src/core/doc.ts"
import { viewRecord } from "../src/core/ops.ts"
import { type Bone, type Skin, evalPose, aim, reach, rotateWorld, qeuler, sampleClip, skinMatrices, skinTriangles } from "../src/rig/rig.ts"
import { slopesOf } from "../src/rig/slopes.ts"
import { normalsLike } from "../src/mesh/mesh.ts"
import { stateAt } from "../src/rig/bind.ts"
import { m4, type Vec3 } from "../src/math/vec.ts"
import { farthest, glbPlayer } from "./ayuda-glb.ts"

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
const nearV = (a: readonly number[], b: readonly number[], eps: number, what = "") => a.forEach((x, i) => near(x, b[i], eps, `${what}[${i}]`))

/** Un muñeco de arcilla en T (o con los brazos caídos), de 1,7 m, mirando a −Y. */
function muneco(k: Kulture, arms: "t" | "down" = "t") {
  const brazo = arms === "t" ? { from: [0.2, 0, 1.38], to: [0.75, 0, 1.38] } : { from: [0.21, 0, 1.36], to: [0.24, 0, 0.82] }
  ok(k.do({ ops: [
    { op: "clay.create", name: "cuerpo", mirror: "x", resolution: 80, parts: [
      { name: "torso", shape: "capsule", from: [0, 0, 0.95], to: [0, 0, 1.35], radius: 0.16 },
      { name: "cabeza", shape: "sphere", at: [0, 0, 1.6], radius: 0.11 },
      { name: "brazo", shape: "capsule", ...brazo, radius: 0.05 },
      { name: "pierna", shape: "capsule", from: [0.1, 0, 0.9], to: [0.1, 0, 0.06], radius: 0.07 },
    ] },
    { op: "clay.bake", target: "cuerpo" },
  ] }))
}

const bonesOf = (s: State, id = "esqueleto") => {
  const o = s.objects.get(id)!
  const W = worldMatrix(s, o)
  const p = evalPose(o.rig!.bones, o.rig!.pose)
  const at = (name: string) => {
    const i = p.index.get(name)!
    return { head: m4.point(W, p.head[i]), tail: m4.point(W, p.tail[i]) }
  }
  return at
}

// ------------------------------------------------------------------ cuentas de los huesos

const brazo: Bone[] = [
  { name: "hombro", parent: null, head: [0, 0, 1], tail: [0.3, 0, 1] },
  { name: "codo", parent: "hombro", head: [0.3, 0, 1], tail: [0.6, 0, 1] },
  { name: "mano", parent: "codo", head: [0.6, 0, 1], tail: [0.7, 0, 1] },
]

test("huesos: aim apunta exacto, rotate gira en ejes del mundo y los hijos acompañan", () => {
  let pose = aim(brazo, {}, "hombro", [0, -1, 0])
  let p = evalPose(brazo, pose)
  nearV(p.tail[0], [0, -0.3, 1], 1e-9, "hombro")
  nearV(p.tail[2], [0, -0.7, 1], 1e-9, "la mano sigue al hombro")
  pose = rotateWorld(p, pose, "codo", qeuler([0, 0, 90]))
  p = evalPose(brazo, pose)
  // El codo, que apuntaba a −Y, gira 90° alrededor de Z del mundo: ahora apunta a +X
  nearV(p.tail[1], [0.3, -0.3, 1], 1e-9, "codo")
  // Matrices de piel: llevan un punto del reposo a su sitio con la pose
  const M = skinMatrices(brazo, pose)
  const tip = m4.point(Array.from(M.subarray(32, 48)), [0.7, 0, 1])
  nearV(tip, p.tail[2], 1e-6, "punta de la mano")
})

test("huesos: reach con dos huesos es exacto y dobla hacia el polo; con tres converge; lejos, se estira", () => {
  // Objetivo a 0,4 m en línea recta: el codo tiene que salirse de la línea, hacia el polo
  const elbow = (pole: Vec3) => {
    const r = reach(brazo, {}, "codo", [0.4, 0, 1], 2, pole)
    near(r.distance, 0, 1e-9, "dos huesos: exacto")
    const p = evalPose(brazo, r.pose)
    nearV(p.head[0], [0, 0, 1], 1e-12, "el hombro no se mueve")
    near(Math.hypot(p.head[1][0], p.head[1][1], p.head[1][2] - 1), 0.3, 1e-9, "el brazo no cambia de largo")
    return p.head[1]
  }
  assert.ok(elbow([0.2, 0.5, 1])[1] > 0.1, "polo detrás: el codo, detrás")
  assert.ok(elbow([0.2, -0.5, 1])[1] < -0.1, "polo delante: el codo, delante")
  assert.ok(elbow([0.2, 0, 0])[2] < 0.9, "polo abajo: el codo, abajo")
  let r = reach(brazo, {}, "codo", [0.3, -0.3, 1], 2)
  r = reach(brazo, {}, "mano", [0.2, 0.4, 1.2], 3)
  near(r.distance, 0, 1e-5, "tres huesos")
  r = reach(brazo, {}, "codo", [2, 0, 1], 2)
  near(r.distance, 2 - 0.6, 1e-9, "fuera de alcance: la cadena estirada hacia el objetivo")
})

test("animación: interpolación suave, bucle que vuelve a la primera clave y salto con step", () => {
  const a = { hombro: { q: qeuler([0, 0, 0]) } }, b = { hombro: { q: qeuler([0, 0, 90]) } }
  const clip = { duration: 1, loop: true, keys: [{ t: 0, ease: "smooth" as const, pose: a }, { t: 0.5, ease: "smooth" as const, pose: b }] }
  const at = (t: number) => evalPose(brazo, sampleClip(clip, t)).tail[0]
  nearV(at(0.25), [0.3 * Math.cos(Math.PI / 4), 0.3 * Math.sin(Math.PI / 4), 1], 1e-9, "a mitad, 45°")
  nearV(at(0.5), [0, 0.3, 1], 1e-9, "en la clave")
  nearV(at(0.75), at(0.25), 1e-9, "en bucle vuelve hacia la primera")
  nearV(at(1.25), at(0.25), 1e-9, "periódica")
  const step = { duration: 1, loop: false, keys: [{ t: 0, ease: "step" as const, pose: a }, { t: 0.5, ease: "step" as const, pose: b }] }
  nearV(evalPose(brazo, sampleClip(step, 0.49)).tail[0], [0.3, 0, 1], 1e-9, "step: no se mueve hasta la clave")
  nearV(evalPose(brazo, sampleClip(step, 3)).tail[0], [0, 0.3, 1], 1e-9, "sin bucle se queda en la última")
})

// ------------------------------------------------------------------ plantillas y pesos

test("plantilla bípeda: ajustada a la malla, simétrica, con la izquierda en +X y los brazos detectados", () => {
  const k = fresh()
  muneco(k, "t")
  const r = ok(k.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo" }] })).results[0]
  assert.equal(r.bones.length, 19)
  assert.match(r.arms, /abiertos/)
  const by = Object.fromEntries(r.bones.map((b: any) => [b.name, b]))
  assert.ok(by["mano.l"].tail[0] > 0.7, `la mano izquierda llega a la punta del brazo en +X: ${by["mano.l"].tail}`)
  for (const n of ["brazo", "antebrazo", "mano", "muslo", "pierna", "pie"]) {
    nearV(by[`${n}.r`].head, [-by[`${n}.l`].head[0], by[`${n}.l`].head[1], by[`${n}.l`].head[2]], 1e-3, n)
  }
  near(by["muslo.l"].head[0], 0.1, 0.03, "piernas donde están las piernas")
  near(by.cabeza.tail[2], 1.71, 0.02, "la cabeza llega arriba")
  // Con los brazos caídos, la mano queda abajo junto a la cadera
  const k2 = fresh()
  muneco(k2, "down")
  const r2 = ok(k2.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo" }] })).results[0]
  assert.match(r2.arms, /caídos/)
  const mano = r2.bones.find((b: any) => b.name === "mano.l")
  assert.ok(mano.tail[2] < 0.9 && mano.tail[0] > 0.15, `mano abajo: ${mano.tail}`)
})

test("cadena: sigue la línea central de una malla curva; cuadrúpedo: patas donde están las patas", () => {
  const k = fresh()
  ok(k.do({ ops: [
    { op: "mesh.tube", name: "cola", path: [[0, 0, 0], [0, 0.3, 0.1], [0, 0.5, 0.4], [0.2, 0.6, 0.6]], radius: 0.04 },
    { op: "rig.create", name: "c", template: "chain", fit: "cola", count: 4, prefix: "cola", bind: ["cola"] },
  ] }))
  const at = bonesOf(k.doc.state, "c")
  // Las articulaciones caen dentro del tubo (a menos de su radio de la curva), no en el centro de la caja
  const mid = at("cola.2").tail
  assert.ok(mid[2] < 0.35 && mid[2] > 0.08, `la cadena sigue la curva: ${mid}`)
  ok(k.do({ ops: [
    { op: "mesh.box", name: "lomo", size: [0.3, 1, 0.3], at: [0, 0, 0.75] },
    ...[[0.1, -0.35], [-0.1, -0.35], [0.1, 0.35], [-0.1, 0.35]].map(([x, y], i) => ({ op: "mesh.cylinder", name: `pata${i}`, radius: 0.05, height: 0.6, at: [x, y, 0.3] })),
    { op: "object.join", target: ["lomo", "pata0", "pata1", "pata2", "pata3"], name: "perro" },
    { op: "rig.create", name: "q", template: "quadruped", fit: "perro" },
  ] }))
  const q = bonesOf(k.doc.state, "q")
  near(q("mano.l").tail[1], -0.35, 0.06, "pata delantera")
  near(q("pie.r").tail[1], 0.35, 0.06, "pata trasera")
  assert.ok(q("cabeza").tail[1] < -0.45, "la cabeza mira a −Y")
})

test("pesos automáticos: suman 1, como mucho 4 huesos, cada lado sigue a sus huesos y no hay costuras", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }] }))
  const s = k.doc.state, o = s.objects.get("cuerpo")!, sk = o.skin!, rig = s.objects.get("esqueleto")!.rig!
  const m = restMesh(o)
  assert.equal(sk.n, m.nv)
  const W = worldMatrix(s, o)
  for (let v = 0; v < m.nv; v++) {
    let sum = 0
    for (let j = 0; j < 4; j++) sum += sk.w[v * 4 + j]
    near(sum, 1, 1e-5, `vértice ${v}`)
    const p = m4.point(W, m.vert(v))
    const names = [0, 1, 2, 3].filter((j) => sk.w[v * 4 + j] > 1e-4).map((j) => rig.bones[sk.idx[v * 4 + j]].name)
    // Una pierna no se lleva vértices de la otra (el hueso de la otra queda al otro lado de la superficie)
    if (p[2] < 0.6 && p[0] > 0.05) assert.ok(!names.some((n) => n.endsWith(".r")), `pierna izquierda con pesos de la derecha: ${names}`)
    if (p[0] > 0.7) assert.equal(rig.bones[sk.idx[v * 4]].name, "mano.l", "la punta del brazo la mueve la mano")
  }
  // Doblar cada articulación 60° no abre costuras (ninguna arista se estira más del 400 %)
  const q = k.ask({ what: "skin", object: "cuerpo" }) as any
  for (const b of q.bend) assert.ok(b.stretch < 400, `${b.bone}: ${b.stretch} %`)
  assert.ok(!q.warnings, JSON.stringify(q.warnings))
})

/** Una cabeza con cejas que sobresalen y cuello, sobre dos huesos. */
const cabeza = (k: Kulture, rigid: boolean) => ok(k.do({ ops: [
  { op: "clay.create", name: "cabeza", resolution: 60, parts: [
    { name: "cuello", shape: "capsule", from: [0, 0, 0], to: [0, 0, 0.12], radius: 0.045 }, { name: "craneo", shape: "ellipsoid", radii: [0.08, 0.1, 0.11], at: [0, -0.01, 0.2], blend: 0.02 },
    { name: "ceja.l", shape: "ellipsoid", radii: [0.025, 0.02, 0.007], at: [0.032, -0.105, 0.232], blend: 0.004 }, { name: "ceja.r", shape: "ellipsoid", radii: [0.025, 0.02, 0.007], at: [-0.032, -0.105, 0.232], blend: 0.004 },
  ] }, { op: "clay.bake", target: "cabeza" },
  { op: "rig.create", name: "huesos", bones: [{ name: "cuello", head: [0, 0, 0], tail: [0, 0, 0.11] }, { name: "craneo", parent: "cuello", head: [0, 0, 0.11], tail: [0, 0, 0.31], ...(rigid ? { rigid: true } : {}) }], bind: ["cabeza"] },
] }))
/** Cuánto manda el cráneo en cada vértice. */
const crane = (k: Kulture) => {
  const s = k.doc.state.objects.get("cabeza")!.skin!, m = restMesh(k.doc.state.objects.get("cabeza")!)
  return { m, w: Array.from({ length: m.nv }, (_, v) => [0, 1, 2, 3].reduce((t, j) => t + (s.idx[v * 4 + j] === 1 ? s.w[v * 4 + j] : 0), 0)) }
}

test("pesos automáticos: lo que sobresale (una ceja) sigue a la piel de alrededor, aunque no vea su hueso", () => {
  const k = fresh()
  cabeza(k, false)
  const { m, w } = crane(k)
  let jump = 0, brow = 1
  for (const e of m.edges().keys()) { const [a, b] = m.edgeFromKey(e); jump = Math.max(jump, Math.abs(w[a] - w[b])) }
  for (let v = 0; v < m.nv; v++) if (m.P[v * 3 + 1] < -0.1 && Math.abs(m.P[v * 3 + 2] - 0.232) < 0.015) brow = Math.min(brow, w[v])
  assert.ok(jump < 0.2, `salto de ${jump.toFixed(2)} entre dos vértices vecinos`)
  assert.ok(brow > 0.7, `una ceja sigue al cráneo solo en ${brow.toFixed(2)}`)
})

test("un hueso rígido no comparte: la cara gira entera, sin torcerse con el cuello; las plantillas lo ponen en la cabeza", () => {
  const face = (k: Kulture) => { const { m, w } = crane(k); return Math.min(...w.filter((_, v) => m.P[v * 3 + 2] > 0.17)) }
  const k = fresh(), soft = fresh()
  cabeza(k, true)
  cabeza(soft, false)
  assert.ok(face(soft) < 0.8, "sin él, el cuello tira de la cara")
  assert.ok(face(k) > 0.98, `con él la cara es del cráneo: ${face(k).toFixed(2)}`)
  const whole = crane(k), chin = Math.min(...whole.w.filter((_, v) => whole.m.P[v * 3 + 2] > 0.12))
  assert.ok(chin > 0.95, `y casi toda la barbilla: ${chin.toFixed(2)}`)
  // El cuello sigue siendo cuello, y entre los dos no hay escalón
  const { m, w } = crane(k), was = crane(soft).w
  w.forEach((x, v) => m.P[v * 3 + 2] < 0.06 && near(x, was[v], 0.12, "el cuello se reparte como antes"))
  let jump = 0
  for (const e of m.edges().keys()) { const [a, b] = m.edgeFromKey(e); jump = Math.max(jump, Math.abs(w[a] - w[b])) }
  assert.ok(jump < 0.35, `salto de ${jump.toFixed(2)}`)
  // Se cambia después, se vuelve a vincular solo, se guarda y se ve al preguntar
  ok(soft.do({ ops: [{ op: "rig.edit", target: "huesos", set: [{ bone: "craneo", rigid: true }] }] }))
  assert.ok(face(soft) > 0.98)
  soft.io({ action: "save", file: "cabeza" })
  soft.io({ action: "open", file: "cabeza.kulture.json" })
  assert.equal((soft.ask({ what: "rig", object: "huesos" }) as any).bones[1].rigid, true)
  const b = fresh()
  muneco(b)
  ok(b.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }] }))
  const bones = b.doc.state.objects.get("esqueleto")!.rig!.bones, body = b.doc.state.objects.get("cuerpo")!, at = bones.findIndex((x) => x.rigid), rest = restMesh(body)
  assert.deepEqual(bones.filter((x) => x.rigid).map((x) => x.name), ["cabeza"])
  // El pecho también queda lejos de su hueso, y no por eso es de la cabeza
  for (let v = 0; v < rest.nv; v++) if (rest.P[v * 3 + 2] < 1.38) for (let j = 0; j < 4; j++) if (body.skin!.idx[v * 4 + j] === at) assert.ok(body.skin!.w[v * 4 + j] < 0.02, "el pecho sigue a la cabeza")
})

// ------------------------------------------------------------------ posar y vincular

test("decir el hueso ya ata la pieza entera a él; con pesos deducidos no se puede elegir uno", () => {
  const k = fresh()
  ok(k.do({ ops: [{ op: "rig.create", name: "h", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "mesh.box", name: "piedra", size: 0.1, at: [0.2, 0, 0.45] }, { op: "rig.bind", target: "piedra", rig: "h", bone: "a" }] }))
  // Girar el otro hueso no la toca, aunque lo tenga más cerca
  const box = () => worldBox(k.doc.state, k.doc.state.objects.get("piedra")!), before = box()
  ok(k.do({ ops: [{ op: "rig.pose", target: "h", bones: { b: { rotate: [0, 90, 0] } } }] }))
  assert.deepEqual(box(), before)
  const r = k.do({ ops: [{ op: "rig.bind", target: "piedra", rig: "h", bone: "a", mode: "auto" }] }) as any
  assert.ok(!r.ok && r.error.path === "bone", JSON.stringify(r))
})

test("posar deforma la malla vista sin tocar la de reposo; deshacer la devuelve; rígido sigue al hueso", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { op: "mesh.box", name: "espada", size: [0.02, 0.02, 0.6], at: [0.8, -0.05, 1.38] },
    { op: "rig.bind", target: "espada", rig: "esqueleto", mode: "rigid", bone: "mano.l" },
  ] }))
  const before = k.doc.state.objects.get("cuerpo")!
  const rest = before.mesh
  const r = ok(k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0, 0, -1] } } }] }))
  nearV(r.results[0].bones[0].tail.slice(0, 2), r.results[0].bones[0].head.slice(0, 2), 1e-3, "el brazo apunta abajo")
  const s = k.doc.state, o = s.objects.get("cuerpo")!
  assert.equal(o.mesh, rest, "la malla base no cambia")
  assert.ok(isPosed(o))
  assert.ok(worldBox(s, o).max[0] < 0.4, `el brazo ya no sale hacia +X: ${worldBox(s, o).max}`)
  // La espada, rígida, se mueve con la mano sin deformarse: conserva su longitud
  const e = s.objects.get("espada")!
  const eb = worldBox(s, e)
  near(Math.max(eb.max[0] - eb.min[0], eb.max[1] - eb.min[1], eb.max[2] - eb.min[2]), 0.6, 1e-3, "espada")
  assert.ok(eb.max[2] < 1.3, "la espada bajó con la mano")
  ok(k.history({ action: "undo" }))
  assert.ok(!isPosed(k.doc.state.objects.get("cuerpo")!), "deshacer vuelve al reposo")
})

test("el vínculo se mantiene solo: geometría nueva, huesos editados, esqueleto borrado, renombrado y duplicado", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }, { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0, 0, -1] } } }] }))
  // Cambiar la arcilla cambia el nº de vértices: se vuelve a vincular y sigue posada
  let r = ok(k.do({ ops: [{ op: "modifier.add", target: "cuerpo", type: "subdivision", levels: 1 }] }))
  assert.ok(r.warnings?.some((w: string) => /vuelto a vincular/.test(w)), JSON.stringify(r.warnings))
  let o = k.doc.state.objects.get("cuerpo")!
  assert.equal(o.skin!.n, restMesh(o).nv)
  assert.ok(isPosed(o))
  // Editar huesos (renombrar uno) también: la pose sigue al nombre nuevo
  r = ok(k.do({ ops: [{ op: "rig.edit", target: "esqueleto", set: [{ bone: "brazo.l", name: "brazo-izq.l" }] }] }))
  assert.ok(r.warnings?.some((w: string) => /huesos de «esqueleto» han cambiado/.test(w)))
  assert.ok(k.doc.state.objects.get("esqueleto")!.rig!.pose["brazo-izq.l"], "la pose se renombra")
  // Renombrar el esqueleto: la malla lo sigue
  ok(k.do({ ops: [{ op: "object.set", target: "esqueleto", name: "huesos" }] }))
  assert.equal(k.doc.state.objects.get("cuerpo")!.skin!.rig, "huesos")
  // Duplicar el esqueleto con su malla: la copia sigue a la copia
  ok(k.do({ ops: [{ op: "object.duplicate", target: "huesos", name: "huesos2" }] }))
  const copia = [...k.doc.state.objects.values()].find((x) => x.skin && x.parent === "huesos2")!
  assert.equal(copia.skin!.rig, "huesos2")
  // Una malla vinculada sin ser hija: al borrar el esqueleto, se suelta y queda en reposo
  ok(k.do({ ops: [
    { op: "mesh.box", name: "caja", size: 0.1, at: [0.3, 0, 1.38] },
    { op: "rig.bind", target: "caja", rig: "huesos", mode: "rigid", parent: false },
  ] }))
  r = ok(k.do({ ops: [{ op: "object.delete", target: "huesos" }] }))
  assert.ok(r.warnings?.some((w: string) => /se ha soltado/.test(w)))
  o = k.doc.state.objects.get("caja")!
  assert.equal(o.skin, undefined)
})

test("reflejar y voltear: la pose del otro lado es el reflejo exacto; voltear dos veces deja la misma", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo" },
    { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0.3, -1, -0.5] }, "antebrazo.l": { rotate: [0, 0, 30] }, "muslo.l": { rotate: [-40, 10, 0] }, cabeza: { rotate: [10, 0, 25] } } },
    { op: "rig.mirror", target: "esqueleto", from: "l" },
  ] }))
  // El plano de simetría es el X del esqueleto (su origen está en el centro de sus huesos)
  const cx = k.doc.state.objects.get("esqueleto")!.t[0]
  let at = bonesOf(k.doc.state)
  for (const n of ["brazo", "antebrazo", "mano", "muslo", "pierna", "pie"]) {
    const l = at(`${n}.l`).tail, r = at(`${n}.r`).tail
    nearV(r, [2 * cx - l[0], l[1], l[2]], 1e-6, n)
  }
  const cabeza = at("cabeza").tail
  const pose0 = k.doc.state.objects.get("esqueleto")!.rig!.pose
  ok(k.do({ ops: [{ op: "rig.flip", target: "esqueleto" }] }))
  at = bonesOf(k.doc.state)
  nearV(at("cabeza").tail, [2 * cx - cabeza[0], cabeza[1], cabeza[2]], 1e-6, "el centro se refleja")
  ok(k.do({ ops: [{ op: "rig.flip", target: "esqueleto" }] }))
  const pose2 = k.doc.state.objects.get("esqueleto")!.rig!.pose
  for (const [b, p] of Object.entries(pose0)) nearV(pose2[b].q!, p.q!, 1e-9, b)
})

test("rig.pose: errores que enseñan, objetivos que no se alcanzan y aim que se mantiene tras un reach", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo" }] }))
  let r: any = k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "brazo.izq": { aim: [0, -1, 0] } } }] })
  assert.equal(r.ok, false)
  assert.match(r.error.hint, /brazo\.l/)
  r = k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { apunta: [0, -1, 0] } } }] })
  assert.match(r.error.message, /desconocido/)
  r = k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { pole: [0, 1, 1] } } }] })
  assert.match(r.error.message, /solo valen con reach/)
  r = ok(k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "antebrazo.l": { reach: [3, 0, 1.4] } } }] }))
  assert.ok(r.warnings.some((w: string) => /no llega/.test(w) && /mide/.test(w)), JSON.stringify(r.warnings))
  assert.equal(r.results[0].bones[0].reach.reached, false)
  // La mano apunta abajo aunque después la cinemática inversa mueva el antebrazo
  r = ok(k.do({ ops: [{ op: "rig.pose", target: "esqueleto", reset: true, bones: { "mano.l": { aim: [0, 0, -1] }, "antebrazo.l": { reach: [0.3, -0.3, 1.2], pole: [0.5, 0.3, 1.2] } } }] }))
  const at = bonesOf(k.doc.state)
  const d = [0, 1, 2].map((a) => at("mano.l").tail[a] - at("mano.l").head[a])
  near(d[2] / Math.hypot(d[0], d[1], d[2]), -1, 1e-6, "mano hacia abajo")
  nearV(at("antebrazo.l").tail, [0.3, -0.3, 1.2], 1e-6, "muñeca en su sitio")
})

// ------------------------------------------------------------------ animaciones y archivos

test("animaciones: claves, volteo, ir a un instante, borrar; y todo se guarda y se abre igual", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { op: "anim.create", target: "esqueleto", name: "andar", duration: 1 },
    { op: "rig.pose", target: "esqueleto", bones: { "muslo.l": { rotate: [-30, 0, 0] }, "muslo.r": { rotate: [20, 0, 0] } } },
    { op: "anim.key", target: "esqueleto", clip: "andar", time: 0 },
    { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.5, flip: true },
    { op: "rig.save", target: "esqueleto", name: "contacto" },
  ] }))
  let r: any = k.do({ ops: [{ op: "anim.key", target: "esqueleto", clip: "andar", time: 2 }] })
  assert.match(r.error.message, /fuera/)
  r = k.do({ ops: [{ op: "anim.key", target: "esqueleto", clip: "correr", time: 0 }] })
  assert.match(r.error.hint, /andar/)
  ok(k.do({ ops: [{ op: "anim.goto", target: "esqueleto", clip: "andar", time: 0.5 }] }))
  let at = bonesOf(k.doc.state)
  assert.ok(at("pie.r").tail[1] < -0.1 && at("pie.l").tail[1] > 0.05, "a mitad del ciclo, la derecha delante")
  const posed = evaluatedMesh(k.doc.state.objects.get("cuerpo")!).P.slice()
  const file = join(k.root, "proyectos", "rig.kulture.json")
  ok(k.io({ action: "save", file }))
  ok(k.io({ action: "open", file }))
  const s = k.doc.state
  const rig = s.objects.get("esqueleto")!.rig!
  assert.deepEqual(Object.keys(rig.clips), ["andar"])
  assert.equal(rig.clips.andar.keys.length, 2)
  assert.ok(rig.poses.contacto)
  const again = evaluatedMesh(s.objects.get("cuerpo")!).P
  let worst = 0
  for (let i = 0; i < posed.length; i++) worst = Math.max(worst, Math.abs(posed[i] - again[i]))
  assert.ok(worst < 1e-4, `la malla posada se abre igual (${worst})`)
  ok(k.do({ ops: [{ op: "anim.delete", target: "esqueleto", clip: "andar", time: 0.5 }] }))
  assert.equal(k.doc.state.objects.get("esqueleto")!.rig!.clips.andar.keys.length, 1)
  ok(k.do({ ops: [{ op: "anim.delete", target: "esqueleto", clip: "andar" }] }))
  assert.deepEqual(k.doc.state.objects.get("esqueleto")!.rig!.clips, {})
})

test("object.join deja el resultado sin vínculo y con la forma que se veía (la pose no se aplica dos veces)", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0, 0, -1] } } },
    { op: "mesh.box", name: "gorro", size: 0.1, at: [0, 0, 1.75] },
  ] }))
  const box = worldBox(k.doc.state, k.doc.state.objects.get("cuerpo")!)
  const r = ok(k.do({ ops: [{ op: "object.join", target: ["cuerpo", "gorro"] }] }))
  assert.ok(r.warnings.some((w: string) => /sin vínculo/.test(w)))
  const o = k.doc.state.objects.get("cuerpo")!
  assert.equal(o.skin, undefined)
  const b = worldBox(k.doc.state, o)
  near(b.max[0], box.max[0], 1e-6, "el brazo sigue abajo, una sola vez")
})

// ------------------------------------------------------------------ render, consultas, look, visor y GLB

test("render: lo posado se dibuja deformado y su textura se evalúa en reposo", async () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "material.create", name: "rayas", color: "#d9a98a" },
    { op: "layer.add", material: "rayas", name: "b", set: { color: "#1c2f5e" }, mask: { stripes: { size: 0.06, axis: "z" } } },
    { op: "material.assign", target: "cuerpo", material: "rayas" },
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
  ] }))
  const { packScene } = await import("../src/render/scene.ts")
  let packed = packScene(k.doc.state, { width: 64, height: 64 })
  assert.equal(packed.scene.objects[0].restP, undefined, "en reposo no hace falta")
  ok(k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0, 0, -1] } } }] }))
  packed = packScene(k.doc.state, { width: 64, height: 64 })
  const O = packed.scene.objects[0]
  assert.ok(O.restP && O.restN)
  // Lo que se dibuja es la malla posada (el brazo abajo); lo que lleva la textura, la de reposo (el brazo en T)
  const o = k.doc.state.objects.get("cuerpo")!
  assert.ok(worldBox(k.doc.state, o).max[0] < 0.4)
  let maxX = -Infinity
  for (let i = 0; i < O.restP!.length; i += 3) maxX = Math.max(maxX, O.restP![i])
  near(maxX, m4.point(O.prep.toTex, restMesh(o).bbox().max)[0], 1e-4, "la textura usa el brazo en reposo")
  const r = await k.render({ quality: "preview", width: 96, wait: 120 })
  assert.equal(r.status, "done")
})

/** Grados entre dos normales, esquina a esquina: la media y la peor. */
function apart(a: ArrayLike<number>, b: ArrayLike<number>): { mean: number; worst: number } {
  let sum = 0, worst = 0
  for (let i = 0; i < a.length; i += 3) {
    const d = (Math.acos(Math.max(-1, Math.min(1, a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2]))) * 180) / Math.PI
    sum += d
    worst = Math.max(worst, d)
  }
  return { mean: (3 * sum) / a.length, worst }
}

test("la piel doblada mira hacia donde mira la superficie, no hacia donde giran sus huesos", () => {
  // Una lámina que pasa poco a poco de un hueso a otro: la normal de verdad se sabe con lápiz y papel
  const n = 40, at = (i: number): number => i / n, P: number[] = [], corner: number[] = [], w: number[] = [], idx: number[] = []
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    P.push(at(i), at(j), 0)
    w.push(at(i), 1 - at(i), 0, 0)
    idx.push(3, 1, 0, 0)
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; corner.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1) }
  const A = m4.compose([0, 0, 0.1], [0, 25, 0], [1, 1, 1]), B = m4.compose([0.2, 0, 0.6], [60, -10, 30], [1, 1, 1]), one = m4.identity(), mats = Float32Array.from([...one, ...A, ...one, ...B])
  const vert = Uint32Array.from({ length: P.length / 3 }, (_, i) => i), skin = { rig: "r", mode: "own", n: vert.length, idx: Uint16Array.from(idx), w: Float32Array.from(w), bind: one, mats } as unknown as Skin, up = Float32Array.from(P, (_, i) => (i % 3 === 2 ? 1 : 0))
  const slopes = slopesOf({ corner: Uint32Array.from(corner), vert }, P, skin.idx, skin.w)!, want: number[] = []
  for (let v = 0; v < P.length; v += 3) {
    const s = P[v], p: Vec3 = [s, P[v + 1], 0], a = m4.point(A, p), b = m4.point(B, p), du: number[] = [], dv: number[] = []
    // d/dx y d/dy de (1 − x) · A(p) + x · B(p)
    for (let k = 0; k < 3; k++) du.push((1 - s) * A[k] + s * B[k] + b[k] - a[k]), dv.push((1 - s) * A[4 + k] + s * B[4 + k])
    const c = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]], l = Math.hypot(...c)
    want.push(...c.map((x) => x / l))
  }
  const got = apart(skinTriangles(Float32Array.from(P), up, vert, skin, slopes).normals, want), blind = apart(skinTriangles(Float32Array.from(P), up, vert, skin).normals, want)
  assert.ok(got.worst < 0.3, `se aparta hasta ${got.worst}°`)
  assert.ok(blind.mean > 15, `sin mirar los pesos se apartaba ${blind.mean}°: si no, esto no prueba nada`)
  // Sin moverse, o girando todo junto, no cambia nada
  assert.ok(apart(skinTriangles(Float32Array.from(P), up, vert, { ...skin, mats: Float32Array.from([...one, ...one, ...one, ...one]) } as Skin, slopes).normals, up).worst < 0.03)
  assert.equal(slopesOf({ corner: Uint32Array.from(corner), vert }, P, skin.idx, Float32Array.from(w, (_, i) => (i % 4 ? 0 : 1))), null, "con un solo hueso no hay nada que mirar")
})

test("un personaje posado: las normales son las de su malla ya doblada, también en lo que se estira entre dos huesos", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [{ op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }, { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0.2, -0.3, 1] }, "antebrazo.l": { twist: 70 }, "pierna.r": { aim: [-0.3, -1, 0] } } }] }))
  const o = k.doc.state.objects.get("cuerpo")!, tri = shownTriangles(o), real = normalsLike(evaluatedMesh(o), o.smooth, tri), got = apart(tri.N, real), rest = apart(skinTriangles(restTriangles(o).P, restTriangles(o).N, tri.vert, flexed(o)!).normals, real)
  assert.ok(got.mean < rest.mean / 2 && got.mean < 0.5, `se apartan ${got.mean}° de media (sin mirar los pesos, ${rest.mean}°)`)
})

test("consultas: rig con huesos y poses; skin con influencias y doblado; look con huesos y fotogramas", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0, 0, -1] } } },
    { op: "anim.create", target: "esqueleto", name: "saludo", duration: 1, loop: false },
    { op: "anim.key", target: "esqueleto", clip: "saludo", time: 0 },
    { op: "rig.pose", target: "esqueleto", bones: { "brazo.l": { aim: [0.3, 0, 1] } } },
    { op: "anim.key", target: "esqueleto", clip: "saludo", time: 1 },
  ] }))
  const rq = k.ask({ what: "rig" }) as any
  const b = rq.bones.find((x: any) => x.name === "brazo.l")
  assert.ok(b.pose.rotated > 60 && b.pose.rotated < 110, `grados respecto al reposo: ${b.pose.rotated}`)
  nearV(b.points, [0.29, 0, 0.96], 0.011)
  assert.equal(rq.clips[0].name, "saludo")
  assert.equal(rq.meshes[0].id, "cuerpo")
  const sq = k.ask({ what: "skin", object: "cuerpo" }) as any
  assert.ok(sq.influence.length >= 15 && sq.bend.length >= 5)
  assert.throws(() => k.ask({ what: "skin", object: "esqueleto" }), /no una malla|mesh/)
  const L = k.look({ anim: { clip: "saludo", frames: 4 }, view: "front" }) as any
  assert.equal(L.info.anim.times.length, 4)
  assert.deepEqual(L.info.anim.times, [0, 0.333, 0.667, 1])
  assert.ok(L.info.ends["mano.l"][3][2] > L.info.ends["mano.l"][0][2] + 0.5, "la mano sube durante el saludo")
  assert.ok(L.png.length > 1000)
  assert.ok(k.look({ view: "front", bones: "names" }).png.length > 1000)
  assert.throws(() => k.look({ anim: { clip: "baile" } }), (e: any) => /saludo/.test(e.details.hint))
})

test("visor: malla en reposo con huesos y pesos por esquina, y matrices por fotograma", () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "rig.create", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { op: "anim.create", target: "esqueleto", name: "a", duration: 0.5 },
    { op: "anim.key", target: "esqueleto", clip: "a", time: 0 },
  ] }))
  const s = k.doc.state
  const o = s.objects.get("cuerpo")!, rig = s.objects.get("esqueleto")!
  const skin = k.skinBuffer(o.id, o.meshRev)!
  const hl = skin.readUInt32LE(0)
  const header = JSON.parse(skin.subarray(4, 4 + hl).toString())
  // De cada esquina distinta: dónde está, hacia dónde mira, cuatro pesos y cuatro huesos. Y detrás, los pasos entre huesos: su centro, sus huesos y sus partes
  assert.ok(header.steps > 20 && header.bones === rig.rig!.bones.length)
  assert.equal(skin.length, 4 + hl + header.corners * (12 + 8 + 8 + 8) + header.steps * (12 + 8 + 4))
  assert.ok(header.corners < 1.3 * o.mesh!.nv && !header.shown, "una vez cada una")
  assert.equal(header.bind.length, 16)
  const clip = k.clipBuffer(rig.id, rig.meshRev, "a", 30)!
  const ch = JSON.parse(clip.subarray(4, 4 + clip.readUInt32LE(0)).toString())
  assert.equal(ch.frames, 16)
  assert.equal(clip.length, 4 + clip.readUInt32LE(0) + ch.frames * ch.bones * 64)
  assert.equal(k.clipBuffer(rig.id, rig.meshRev, "nada", 30), null)
})

test("GLB: esqueleto, pesos y animaciones; la cuenta de glTF deforma igual que Kulture", async () => {
  const k = fresh()
  muneco(k)
  ok(k.do({ ops: [
    { op: "object.transform", target: "cuerpo", move: [0.5, 0.2, 0] },
    { op: "rig.create", template: "biped", fit: "cuerpo" }, { op: "rig.bind", target: "cuerpo", rig: "esqueleto", volume: false },
    { op: "object.transform", target: "esqueleto", rotate: [0, 0, 30] },
    { op: "anim.create", target: "esqueleto", name: "andar", duration: 1 },
    { op: "rig.pose", target: "esqueleto", bones: { "muslo.l": { rotate: [-30, 0, 0] }, "brazo.l": { aim: [0, 0, -1] }, cadera: { move: [0, 0, -0.05] } } },
    { op: "anim.key", target: "esqueleto", clip: "andar", time: 0 },
    { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.5, flip: true },
  ] }))
  const file = join(k.root, "proyectos", "rig.glb")
  const e: any = await k.io({ action: "export", format: "glb", file })
  assert.equal(e.skeletons, 1)
  assert.equal(e.animations, 1)
  const buf = readFileSync(file)
  const jl = buf.readUInt32LE(12)
  const g = JSON.parse(buf.subarray(20, 20 + jl).toString())
  const bin = buf.subarray(20 + jl + 8)
  const read = (i: number) => {
    const a = g.accessors[i], v = g.bufferViews[a.bufferView]
    const n = a.count * { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type as string]!
    return a.componentType === 5123 ? new Uint16Array(bin.buffer.slice(bin.byteOffset + v.byteOffset, bin.byteOffset + v.byteOffset + n * 2)) : new Float32Array(bin.buffer.slice(bin.byteOffset + v.byteOffset, bin.byteOffset + v.byteOffset + n * 4))
  }
  const skin = g.skins[0]
  assert.equal(skin.joints.length, 19)
  // Solo llevan claves los huesos que se mueven, y con las justas sale lo mismo
  const play = glbPlayer(file), moved = new Set(g.animations[0].channels.map((c: any) => g.nodes[c.target.node].name))
  assert.deepEqual([...moved].sort(), ["brazo.l", "brazo.r", "muslo.l", "muslo.r"], "la cadera ya está donde la animación la pone")
  for (const t of [0, 0.2, 0.5, 0.9]) {
    const s = stateAt(k.doc.state, "esqueleto", k.doc.state.objects.get("esqueleto")!.rig!.clips.andar, t), o = s.objects.get("cuerpo")!, W = worldMatrix(s, o), m = evaluatedMesh(o)
    assert.ok(farthest(Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))), play.points("cuerpo", 0, t)) < 1e-3, `en ${t}`)
  }
  // Mundo de cada nodo: raíz (matrix) · TRS de los huesos
  const parent = new Map<number, number>()
  g.nodes.forEach((n: any, i: number) => (n.children ?? []).forEach((c: number) => parent.set(c, i)))
  const local = (n: any): number[] => {
    if (n.matrix) return n.matrix
    const [x, y, z, w] = n.rotation, s = n.scale?.[0] ?? 1, t = n.translation
    return [
      (1 - 2 * (y * y + z * z)) * s, 2 * (x * y + z * w) * s, 2 * (x * z - y * w) * s, 0,
      2 * (x * y - z * w) * s, (1 - 2 * (x * x + z * z)) * s, 2 * (y * z + x * w) * s, 0,
      2 * (x * z + y * w) * s, 2 * (y * z - x * w) * s, (1 - 2 * (x * x + y * y)) * s, 0,
      t[0], t[1], t[2], 1,
    ]
  }
  const global = (i: number): number[] => (parent.has(i) ? m4.mul(global(parent.get(i)!), local(g.nodes[i])) : local(g.nodes[i]))
  const ibm = read(skin.inverseBindMatrices)
  const jm = skin.joints.map((j: number, i: number) => m4.mul(global(j), Array.from(ibm.subarray(i * 16, i * 16 + 16))))
  const meshNode = g.nodes.find((n: any) => n.skin === 0)
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const prim of g.meshes[meshNode.mesh].primitives) {
    const P = read(prim.attributes.POSITION), J = read(prim.attributes.JOINTS_0), Wt = read(prim.attributes.WEIGHTS_0)
    for (let c = 0; c < P.length / 3; c++) {
      const p: Vec3 = [0, 0, 0]
      for (let j = 0; j < 4; j++) {
        const w = Wt[c * 4 + j]
        if (!w) continue
        const q = m4.point(jm[J[c * 4 + j]], [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]])
        for (let a = 0; a < 3; a++) p[a] += w * q[a]
      }
      // De Y arriba (glTF) a Z arriba (Kulture): (x, y, z) → (x, −z, y)
      const kp = [p[0], -p[2], p[1]]
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], kp[a])
        max[a] = Math.max(max[a], kp[a])
      }
    }
  }
  const box = worldBox(k.doc.state, k.doc.state.objects.get("cuerpo")!)
  nearV(min, box.min, 1e-4, "mínimo")
  nearV(max, box.max, 1e-4, "máximo")
})

test("dos piezas iguales atadas al mismo personaje van cada una con su hueso y desde su sitio", () => {
  const k = fresh()
  // Dos ojos: la misma esfera en el mismo hueso. Dos zapatos: la misma caja en huesos distintos
  ok(k.do({ ops: [
    { op: "rig.create", name: "ana", bones: [
      { name: "tronco", parent: null, head: [0, 0, 0.5], tail: [0, 0, 1.4] }, { name: "cabeza", parent: "tronco", head: [0, 0, 1.4], tail: [0, 0, 1.7] },
      { name: "pie.l", parent: "tronco", head: [0.1, 0, 0.1], tail: [0.1, -0.2, 0] }, { name: "pie.r", parent: "tronco", head: [-0.1, 0, 0.1], tail: [-0.1, -0.2, 0] },
    ] },
    ...[["l", 1], ["r", -1]].flatMap(([s, x]) => [
      { op: "mesh.sphere", name: `ojo ${s}`, radius: 0.02, at: [0.04 * Number(x), -0.1, 1.55] }, { op: "rig.bind", target: `ojo-${s}`, rig: "ana", mode: "rigid", bone: "cabeza" },
      { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.28, 0.08], at: [0.1 * Number(x), -0.06, 0.04] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` },
    ]),
  ] }))
  // Y dos piezas en el mismo sitio, cada una de un hueso
  ok(k.do({ ops: ["l", "r"].flatMap((s) => [{ op: "mesh.box", name: `pieza ${s}`, size: 0.05, at: [0.1, 0, 0.1] }, { op: "rig.bind", target: `pieza-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` }]) }))
  assert.equal(k.doc.state.objects.get("ojo-l")!.mesh, k.doc.state.objects.get("ojo-r")!.mesh, "comparten la malla: por eso hay que mirarlo")
  const rest = Object.fromEntries(["ojo-l", "ojo-r", "zapato-l", "zapato-r"].map((id) => [id, worldBox(k.doc.state, k.doc.state.objects.get(id)!)])), mid = (b: { min: Vec3; max: Vec3 }) => [0, 1, 2].map((c) => (b.min[c] + b.max[c]) / 2)
  ok(k.do({ ops: [{ op: "rig.pose", target: "ana", bones: { cabeza: { rotate: [0, 0, 90] }, "pie.l": { rotate: [0, 0, 90], move: [0, 0, 0.2] } } }] }))
  const s = k.doc.state, now = (id: string) => mid(worldBox(s, s.objects.get(id)!)), turned = (id: string, x: number) => { const [a, b, c] = mid(rest[id]); return [x - b, a - x, c] }
  for (const id of ["ojo-l", "ojo-r"]) nearV(now(id), turned(id, 0), 1e-6, id)
  nearV(now("zapato-l"), turned("zapato-l", 0.1).map((x, i) => x + (i === 2 ? 0.2 : 0)), 1e-6, "el zapato girado")
  nearV([now("pieza-l")[2], now("pieza-r")[2]], [0.3, 0.1], 1e-6, "desde el mismo sitio, cada una con su hueso")
  nearV(now("zapato-r"), mid(rest["zapato-r"]), 1e-6, "el otro no se mueve")
  // Lo que se dibuja, lo que se renderiza y lo que pide el visor, también
  const geo = (id: string) => (viewRecord(s, s.objects.get(id)!) as any).geo
  assert.equal(new Set(["ojo-l", "ojo-r", "zapato-l", "zapato-r", "pieza-l", "pieza-r"].map(geo)).size, 6)
  assert.notEqual(shownTriangles(s.objects.get("ojo-l")!), shownTriangles(s.objects.get("ojo-r")!))
  // Y una copia posada igual sigue compartiendo la forma: no se calcula dos veces
  ok(k.do({ ops: [{ op: "object.duplicate", target: "ojo-l", name: "copia" }] }))
  const twin = k.doc.state.objects.get("copia")!
  if (twin.skin) assert.equal(evaluatedMesh(twin), evaluatedMesh(k.doc.state.objects.get("ojo-l")!))
})

test("lo que cuelga de una malla que se vincula no la seguirá: se dice, y deja de decirse al vincularlo", () => {
  const k = fresh(), told = (target: string | string[]): string => `${(ok(k.do({ ops: [{ op: "rig.bind", target, rig: "r" }] })) as any).warnings ?? ""}`
  ok(k.do({ ops: [
    { op: "mesh.box", name: "dedo", size: [0.02, 0.02, 0.1] }, { op: "object.empty", name: "grupo", at: [0, -0.01, 0.04], parent: "dedo" }, { op: "mesh.box", name: "esmalte", size: [0.01, 0.002, 0.01], at: [0, -0.011, 0.045], parent: "grupo" }, { op: "mesh.box", name: "otra", size: [0.1, 0.1, 0.1], at: [1, 0, 0] },
    { op: "rig.create", name: "r", bones: [{ name: "a", parent: null, head: [0, 0, -0.05], tail: [0, 0, 0] }, { name: "b", parent: "a", head: [0, 0, 0], tail: [0, 0, 0.05] }] },
  ] }))
  assert.match(told("dedo"), /^"esmalte" cuelga de lo que acabas de vincular y no lo sigue/)
  assert.doesNotMatch(told(["dedo", "esmalte"]), /cuelga/)
  // La herramienta de un corte vivo no: el corte ya va en la malla
  ok(k.do({ ops: [{ op: "mesh.box", name: "broca", size: [0.005, 0.1, 0.005], at: [0, 0, -0.03], parent: "dedo" }, { op: "modifier.add", target: "dedo", type: "boolean", tool: "broca", mode: "difference" }] }))
  assert.doesNotMatch(told("dedo"), /cuelga/)
})
