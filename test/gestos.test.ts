// Formas clave: gestos que se esculpen sin tocar la malla neutra, se mezclan, siguen a la malla, se animan y viajan en el GLB.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, neutralMesh, restMesh, textureTriangles, shownTriangles } from "../src/core/doc.ts"
import { stateAt } from "../src/rig/bind.ts"
import { trianglesOf, type PolyMesh } from "../src/mesh/mesh.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-gestos-")))
const ok = (r: any) => (assert.ok(r.ok, JSON.stringify(r.error)), r)
const run = (k: Kulture, ...ops: object[]) => ok(k.do({ ops } as any))
const obj = (k: Kulture, id: string) => k.doc.state.objects.get(id)!
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b}`)
/** El vértice más cercano a un punto en la malla neutra, y dónde está ahora. */
const at = (now: PolyMesh, rest: PolyMesh, p: number[]) => {
  let best = 0, bd = Infinity
  for (let v = 0; v < rest.nv; v++) { const d = Math.hypot(...p.map((x, i) => x - rest.P[v * 3 + i])); if (d < bd) (bd = d), (best = v) }
  return now.P.slice(best * 3, best * 3 + 3)
}
/** Una bola de 10 cm con un gesto a los dos lados: tira de sus costados hacia arriba. */
const SMILE = [{ op: "sculpt.grab", from: [0.09, 0, 0], to: [0.09, 0, 0.03], radius: 0.05, symmetry: "x" }]
function face(...more: object[]): Kulture {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "cara", radius: 0.1, segments: 32, rings: 24 }, { op: "morph.make", target: "cara", morph: "sonrisa", ops: SMILE }, ...more)
  return k
}
const lift = (k: Kulture, x: number, id = "cara") => at(evaluatedMesh(obj(k, id)), neutralMesh(obj(k, id)), [x, 0, 0])[2]
const fail = (k: Kulture, op: object, re: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }

test("morph.make esculpe el gesto y deja la malla neutra como estaba; morph.set lo mezcla", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "cara", radius: 0.1, segments: 32, rings: 24 })
  const mesh = obj(k, "cara").mesh!
  const r = run(k, { op: "morph.make", target: "cara", morph: "sonrisa", ops: SMILE }).results[0]
  assert.equal(obj(k, "cara").mesh, mesh)
  assert.ok(r.verts > 10 && r.verts < mesh.nv / 2)
  near(lift(k, 0.1), 0.03, 0.004, "queda puesta entera")
  const full = lift(k, 0.1)
  for (const w of [0.5, 0, -1, 2]) {
    run(k, { op: "morph.set", target: "cara", weights: { sonrisa: w } })
    near(lift(k, 0.1), full * w, 1e-9, `al ${w}`)
  }
  // Seguir esculpiendo parte de donde estaba; de cero, no
  run(k, { op: "morph.make", target: "cara", morph: "sonrisa", ops: [{ op: "mesh.transform", faces: "all", move: [0, 0, 0.01] }] })
  near(lift(k, 0.1), full + 0.01, 1e-9)
  run(k, { op: "morph.make", target: "cara", morph: "sonrisa", reset: true, ops: [{ op: "mesh.transform", faces: "all", move: [0, 0, 0.01] }] })
  near(lift(k, 0.1), 0.01, 1e-9)
  assert.deepEqual((k.ask({ what: "object", id: "cara" } as any) as any).morphs, { sonrisa: 1 })
  // El aviso de caras del revés
  assert.match(run(k, { op: "morph.make", target: "cara", morph: "roto", ops: [{ op: "sculpt.grab", from: [0.1, 0, 0], to: [-0.2, 0, 0], radius: 0.06 }] }).warnings.join(), /del revés/)
})

test("lo que no puede ser se dice, y no se queda a medias", () => {
  const k = face(), before = obj(k, "cara")
  fail(k, { op: "morph.make", target: "cara", morph: "x", ops: [{ op: "mesh.subdivide", levels: 1 }] }, /no vale para una forma clave.*sculpt\.grab/)
  fail(k, { op: "morph.make", target: "cara", morph: "x", ops: [{ op: "mesh.transform", faces: "all", move: [0, 0, 0] }] }, /no mueve nada/)
  fail(k, { op: "morph.make", target: "cara", morph: "x" }, /`ops`.*`from`/)
  fail(k, { op: "morph.set", target: "cara", weights: { sonrissa: 1 } }, /ninguna forma clave "sonrissa".*sonrisa/)
  fail(k, { op: "morph.set", target: "cara", weights: { sonrisa: 5 } }, /de -1 a 2/)
  fail(k, { op: "morph.edit", target: "cara", morph: "sonrisa", mirror: true }, /no es de un lado/)
  fail(k, { op: "morph.edit", target: "cara", morph: "sonrisa", drive: { bone: "x" } }, /no está vinculada/)
  assert.equal(obj(k, "cara"), before)
})

test("split saca los dos lados de un gesto simétrico, y mirror hace el otro a partir de uno", () => {
  const k = face({ op: "morph.edit", target: "cara", morph: "sonrisa", split: true }), set = (weights: object) => run(k, { op: "morph.set", target: "cara", reset: true, weights })
  const both = lift(k, 0.1)
  set({ "sonrisa.l": 1 })
  near(lift(k, 0.1), both, 1e-9, ".l es +X")
  near(lift(k, -0.1), 0, 1e-9)
  set({ "sonrisa.l": 1, "sonrisa.r": 1 })
  near(lift(k, -0.1), both, 1e-9)
  run(k, { op: "morph.make", target: "cara", morph: "guiño.l", ops: [{ op: "sculpt.grab", from: [0.06, -0.075, 0], to: [0.07, -0.085, 0.02], radius: 0.04 }] }, { op: "morph.edit", target: "cara", morph: "guiño.l", mirror: true })
  set({ "guiño.r": 1 })
  const rest = obj(k, "cara").mesh!, a = at(evaluatedMesh(obj(k, "cara")), rest, [-0.06, -0.075, 0])
  set({ "guiño.l": 1 })
  const b = at(evaluatedMesh(obj(k, "cara")), rest, [0.06, -0.075, 0])
  near(a[0], -b[0], 1e-6)
  near(a[1], b[1], 1e-6)
  near(a[2], b[2], 1e-6)
  run(k, { op: "morph.edit", target: "cara", morph: "guiño.l", scale: 0.5, rename: "parpado.l" }, { op: "morph.edit", target: "cara", morph: "sonrisa", remove: true })
  assert.deepEqual(Object.keys(obj(k, "cara").morphs!.keys).sort(), ["guiño.r", "parpado.l", "sonrisa.l", "sonrisa.r"])
  assert.deepEqual(obj(k, "cara").morphs!.on, { "parpado.l": 1 })
})

test("`from` toma la forma de una copia esculpida, y `reset` quita las demás", () => {
  const k = face({ op: "object.duplicate", target: "cara", name: "otra", move: [1, 0, 0] }, { op: "morph.set", target: "otra", reset: true })
  run(k, { op: "sculpt.grab", target: "otra", from: [1, 0, 0.1], to: [1, 0, 0.14], radius: 0.06 }, { op: "morph.make", target: "cara", morph: "sorpresa", from: "otra" }, { op: "morph.set", target: "cara", reset: true, weights: { sorpresa: 1 } })
  near(at(evaluatedMesh(obj(k, "cara")), obj(k, "cara").mesh!, [0, 0, 0.1])[2], 0.14, 0.004)
  near(lift(k, 0.1), 0, 1e-9)
  run(k, { op: "mesh.box", name: "caja", size: [1, 1, 1] })
  fail(k, { op: "morph.make", target: "cara", morph: "y", from: "caja" }, /no tiene las mismas caras/)
})

test("las formas siguen a la malla: subdividir, modificadores, aplicar, espejo, unir, guardar", () => {
  const k = face(), full = lift(k, 0.1)
  // Mover la neutra no cambia el gesto; se avisa de que sigue puesto encima
  assert.match(run(k, { op: "mesh.transform", target: "cara", faces: "all", move: [0, 0, 0.5] }).warnings.join(), /forma neutra; «sonrisa» sigue puesta/)
  near(at(restMesh(obj(k, "cara")), obj(k, "cara").mesh!, [0.1, 0, 0.5])[2], 0.5 + full, 1e-9)
  run(k, { op: "mesh.transform", target: "cara", faces: "all", move: [0, 0, -0.5] })
  const nv = obj(k, "cara").mesh!.nv
  run(k, { op: "mesh.subdivide", target: "cara", levels: 1, simple: true })
  assert.ok(obj(k, "cara").mesh!.nv > nv * 3)
  near(lift(k, 0.1), full, 1e-9, "subdividida")
  // Los vértices nuevos se mueven con sus vecinos: no quedan dientes
  const o = obj(k, "cara"), m = evaluatedMesh(o), lone = [...m.edges().keys()].filter((e) => { const [a, b] = m.edgeFromKey(e); const d = (v: number) => m.P[v * 3 + 2] - o.mesh!.P[v * 3 + 2]; return Math.abs(d(a) - d(b)) > 0.012 })
  assert.equal(lone.length, 0)
  // Con un modificador delante, y aplicado
  run(k, { op: "modifier.add", target: "cara", type: "subdivision", levels: 1 })
  const seen = lift(k, 0.1)
  assert.ok(seen > full * 0.8)
  run(k, { op: "modifier.apply", target: "cara" })
  near(lift(k, 0.1), seen, 1e-9, "aplicado")
  assert.equal(obj(k, "cara").modifiers.length, 0)
  // Girado y con la matriz dentro: el gesto tira hacia donde tiraba en el mundo
  run(k, { op: "object.transform", target: "cara", rotate: [90, 0, 0], scale: [2, 2, 2] }, { op: "object.apply", target: "cara" })
  near(at(evaluatedMesh(obj(k, "cara")), obj(k, "cara").mesh!, [0.2, 0, 0])[1], -2 * seen, 1e-6)
  run(k, { op: "object.transform", target: "cara", rotate: [-90, 0, 0], scale: [0.5, 0.5, 0.5] }, { op: "object.apply", target: "cara" })
  // La copia en espejo lo lleva reflejado; al unir, dos con el mismo nombre son una
  run(k, { op: "morph.edit", target: "cara", morph: "sonrisa", split: true }, { op: "morph.set", target: "cara", reset: true, weights: { "sonrisa.l": 1 } }, { op: "object.duplicate", target: "cara", name: "reflejo", mirror: "x" })
  near(lift(k, -0.1, "reflejo"), seen, 1e-6)
  near(lift(k, 0.1, "reflejo"), 0, 1e-6)
  run(k, { op: "object.transform", target: "reflejo", move: [0.5, 0, 0] }, { op: "object.join", target: ["cara", "reflejo"], name: "caras", pivot: [0, 0, 0] })
  run(k, { op: "morph.set", target: "caras", reset: true, weights: { "sonrisa.l": 0.5 } })
  near(lift(k, 0.1, "caras"), seen / 2, 1e-6, "unida, la primera")
  near(at(evaluatedMesh(obj(k, "caras")), obj(k, "caras").mesh!, [0.4, 0, 0])[2], seen / 2, 1e-6, "unida, la segunda")
  k.io({ action: "save", file: "caras" })
  k.io({ action: "open", file: "caras.kulture.json" })
  near(lift(k, 0.1, "caras"), seen / 2, 1e-6, "guardada")
})

test("la textura no resbala con el gesto: se calcula en la malla neutra", () => {
  const k = face(), o = obj(k, "cara"), tex = textureTriangles(o), seen = shownTriangles(o), P = o.mesh!.P
  assert.equal(tex.triVert.length, seen.triVert.length)
  let moved = 0
  for (let c = 0; c < tex.triVert.length; c++) {
    assert.equal(tex.triVert[c], seen.triVert[c])
    near(tex.positions[c * 3 + 2], P[tex.triVert[c] * 3 + 2], 1e-6)
    if (Math.abs(seen.positions[c * 3 + 2] - tex.positions[c * 3 + 2]) > 1e-3) moved++
  }
  assert.ok(moved > 30)
})

test("cada cara se corta igual con el gesto que sin él: ni las UV ni las normales exportadas se descolocan", async () => {
  const k = fresh()
  // Un paño de cuadros muy arrugado por el gesto: sin cuidado, muchos se cortarían por la otra diagonal
  run(k, { op: "mesh.plane", name: "paño", size: [0.4, 0.4], segments: [16, 16] }, { op: "object.set", target: "paño", smooth: 180 },
    { op: "morph.make", target: "paño", morph: "bulto", ops: [{ op: "sculpt.grab", from: [0.03, 0.02, 0], to: [0.07, 0.05, 0.12], radius: 0.13 }] })
  const o = obj(k, "pano"), flat = trianglesOf(o.mesh!, 180), alone = trianglesOf(restMesh(o), 180), seen = shownTriangles(o)
  assert.ok(alone.triVert.some((v, i) => v !== flat.triVert[i]), "la prueba necesita caras que se cortarían distinto")
  assert.deepEqual(seen.triVert, flat.triVert)
  const out = await (k.io({ action: "export", format: "glb", file: "paño.glb" } as any) as any), buf = readFileSync(out.file), json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8")), bin = 28 + buf.readUInt32LE(12)
  const read = (i: number): Float32Array => {
    const a = json.accessors[i], out = new Float32Array(a.count * 3), at = (v: number) => bin + (json.bufferViews[v].byteOffset ?? 0)
    if (a.bufferView !== undefined) for (let j = 0; j < out.length; j++) out[j] = buf.readFloatLE(at(a.bufferView) + j * 4)
    if (a.sparse) for (let j = 0; j < a.sparse.count; j++) for (let c = 0; c < 3; c++) out[buf.readUInt16LE(at(a.sparse.indices.bufferView) + j * 2) * 3 + c] = buf.readFloatLE(at(a.sparse.values.bufferView) + (j * 3 + c) * 4)
    return out
  }
  const prim = json.meshes[0].primitives[0], P = read(prim.attributes.POSITION), N = read(prim.attributes.NORMAL), dP = read(prim.targets[0].POSITION), dN = read(prim.targets[0].NORMAL)
  // Con el gesto entero, la normal de cada vértice es la de la malla deformada (en ejes de glTF)
  const want = new Map<string, number[]>(), key = (x: number, y: number, z: number) => [x, y, z].map((v) => Math.round(v * 1e4) + 0).join()
  for (let c = 0; c < seen.triVert.length; c++) want.set(key(seen.positions[c * 3], seen.positions[c * 3 + 2], -seen.positions[c * 3 + 1]), [seen.normals[c * 3], seen.normals[c * 3 + 2], -seen.normals[c * 3 + 1]])
  let tilted = 0
  for (let v = 0; v < P.length; v += 3) {
    const w = want.get(key(P[v] + dP[v], P[v + 1] + dP[v + 1], P[v + 2] + dP[v + 2]))
    if (!w) continue
    for (let c = 0; c < 3; c++) near(N[v + c] + dN[v + c], w[c], 2e-3, "normal")
    if (w[1] < 0.9) tilted++
  }
  assert.ok(tilted > 20, `solo ${tilted} vértices inclinados`)
})

/** Un brazo de dos huesos con un gesto suelto y otro que manda el codo. */
function arm(): Kulture {
  const k = fresh()
  run(k, { op: "mesh.tube", name: "brazo", path: [[0, 0, 0], [0, 0, 0.1], [0, 0, 0.2], [0, 0, 0.3], [0, 0, 0.4], [0, 0, 0.5], [0, 0, 0.6]], radius: 0.04, segments: 16 },
    { op: "rig.create", name: "huesos", bones: [{ name: "alto", head: [0, 0, 0], tail: [0, 0, 0.3] }, { name: "bajo", parent: "alto", head: [0, 0, 0.3], tail: [0, 0, 0.6] }], bind: ["brazo"] },
    { op: "morph.make", target: "brazo", morph: "biceps", ops: [{ op: "sculpt.grab", from: [0, -0.04, 0.1], to: [0, -0.07, 0.1], radius: 0.06 }] },
    { op: "morph.make", target: "brazo", morph: "hincha", ops: [{ op: "sculpt.grab", from: [0, 0.04, 0.1], to: [0, 0.06, 0.1], radius: 0.06 }], weight: 0 },
    { op: "morph.edit", target: "brazo", morph: "biceps", drive: { bone: "bajo", from: 0, to: 90 } })
  return k
}
const bend = (deg: number) => ({ op: "rig.pose", target: "huesos", reset: true, bones: { bajo: { rotate: [deg, 0, 0] } } })
const on = (k: Kulture) => obj(k, "brazo").morphs!.on

test("un hueso puede mandar sobre una forma: se pone sola al doblarlo y sigue a su nombre", () => {
  const k = arm()
  assert.deepEqual(on(k), {})
  run(k, bend(90))
  near(on(k).biceps, 1, 1e-6)
  run(k, bend(45))
  near(on(k).biceps, 0.5, 1e-6)
  // Girar sobre su eje no es doblarse
  run(k, { op: "rig.pose", target: "huesos", reset: true, bones: { bajo: { twist: 80 } } })
  assert.equal(on(k).biceps ?? 0, 0)
  fail(k, { op: "morph.set", target: "brazo", weights: { biceps: 1 } }, /la mueve el hueso «bajo»/)
  run(k, { op: "rig.edit", target: "huesos", set: [{ bone: "bajo", name: "antebrazo" }] }, { op: "rig.pose", target: "huesos", reset: true, bones: { antebrazo: { rotate: [90, 0, 0] } } })
  near(on(k).biceps, 1, 1e-6)
  assert.equal(obj(k, "brazo").skin!.n, obj(k, "brazo").mesh!.nv)
})

test("anim.key guarda los gestos con la pose, anim.goto los pone, y siguen a la malla al renombrarla o copiarla", () => {
  const k = arm()
  run(k, { op: "anim.create", target: "huesos", name: "gesto", duration: 2, loop: false }, { op: "anim.key", target: "huesos", clip: "gesto", time: 0 },
    bend(90), { op: "morph.set", target: "brazo", weights: { hincha: 1 } }, { op: "anim.key", target: "huesos", clip: "gesto", time: 2, ease: "linear" },
    { op: "anim.goto", target: "huesos", clip: "gesto", time: 0.5 })
  near(on(k).hincha, 0.25, 1e-9)
  assert.ok(on(k).biceps > 0.05 && on(k).biceps < 0.3)
  run(k, { op: "object.set", target: "brazo", name: "manga" }, { op: "object.duplicate", target: "huesos", name: "otro", move: [1, 0, 0] })
  const st = stateAt(k.doc.state, "otro", obj(k, "otro").rig!.clips.gesto, 2), copy = [...st.objects.values()].find((o) => o.skin?.rig === "otro")!
  assert.notEqual(copy.id, "manga")
  near(copy.morphs!.on.hincha, 1, 1e-9)
  near(obj(k, "manga").morphs!.on.hincha, 0.25, 1e-9)
})

test("el GLB lleva las formas con su nombre, su peso y su animación, y al importarlo vuelven", async () => {
  const k = arm()
  run(k, { op: "anim.create", target: "huesos", name: "gesto", duration: 1, loop: false }, { op: "anim.key", target: "huesos", clip: "gesto", time: 0 }, { op: "morph.set", target: "brazo", weights: { hincha: 1 } }, bend(90), { op: "anim.key", target: "huesos", clip: "gesto", time: 1 },
    { op: "rig.pose", target: "huesos", reset: true }, { op: "morph.set", target: "brazo", weights: { hincha: 0.5 } })
  const out = await (k.io({ action: "export", format: "glb", file: "brazo.glb" }) as any), buf = readFileSync(out.file), json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"))
  const mesh = json.meshes[0]
  assert.deepEqual(mesh.extras.targetNames, ["biceps", "hincha"])
  assert.deepEqual(mesh.weights, [0, 0.5])
  assert.equal(mesh.primitives[0].targets.length, 2)
  assert.ok(json.accessors[mesh.primitives[0].targets[0].POSITION].sparse.count < json.accessors[mesh.primitives[0].targets[0].POSITION].count / 2)
  const ch = json.animations[0].channels.find((c: any) => c.target.path === "weights"), acc = json.accessors[json.animations[0].samplers[ch.sampler].output], view = json.bufferViews[acc.bufferView], bin = 28 + buf.readUInt32LE(12) + view.byteOffset
  assert.equal(json.nodes[ch.target.node].mesh, 0)
  const last = [0, 1].map((i) => buf.readFloatLE(bin + (acc.count - 2 + i) * 4))
  near(last[0], 1, 1e-5, "el codo doblado hincha el bíceps")
  near(last[1], 1, 1e-6)
  const seen = evaluatedMesh(obj(k, "brazo")), size = seen.bbox()
  run(k, { op: "object.import", file: out.file, name: "vuelta" })
  const back = [...k.doc.state.objects.values()].find((o) => o.parent === "vuelta" && o.mesh)!
  assert.deepEqual(Object.keys(back.morphs!.keys), ["biceps", "hincha"])
  assert.deepEqual(back.morphs!.on, { hincha: 0.5 })
  const box = evaluatedMesh(back).bbox()
  for (let i = 0; i < 3; i++) near(box.max[i] - box.min[i], size.max[i] - size.min[i], 1e-4, "misma talla con el gesto puesto")
  assert.equal(back.mesh!.nv, obj(k, "brazo").mesh!.nv)
})

test("lo que pide el visor: cada gesto por esquina y sus pesos en cada fotograma", () => {
  const k = arm()
  run(k, { op: "anim.create", target: "huesos", name: "gesto", duration: 1, loop: false }, { op: "anim.key", target: "huesos", clip: "gesto", time: 0 }, { op: "morph.set", target: "brazo", weights: { hincha: 1 } }, { op: "anim.key", target: "huesos", clip: "gesto", time: 1 })
  const head = (b: Buffer) => { const n = b.readUInt32LE(0); return { h: JSON.parse(b.subarray(4, 4 + n).toString()), at: 4 + n } }
  const o = obj(k, "brazo"), r = obj(k, "huesos"), skin = k.skinBuffer("brazo", o.meshRev)!, s = head(skin), clip = k.clipBuffer("huesos", r.meshRev, "gesto", 30)!, c = head(clip)
  assert.deepEqual(s.h.morphs, ["biceps", "hincha"])
  assert.equal(skin.length, s.at + s.h.corners * (12 + 8 + 8 + (s.h.wide ? 8 : 4) + 48) + s.h.shown * 4 + (s.h.steps ?? 0) * 24)
  assert.deepEqual(c.h.morphs, [{ id: "brazo", names: ["biceps", "hincha"] }])
  assert.equal(clip.length, c.at + c.h.frames * (c.h.bones * 64 + 8))
  near(clip.readFloatLE(clip.length - 4), 1, 1e-6)
  // La luz también cambia: detrás de cada gesto van sus normales
  const from = s.at + s.h.corners * 44 + s.h.shown * 4, turn = Array.from({ length: s.h.corners * 3 }, (_, i) => Math.abs(skin.readFloatLE(from + i * 4)))
  assert.ok(Math.max(...turn) > 0.2 && Math.max(...turn) <= 2)
  near(clip.readFloatLE(c.at + c.h.frames * c.h.bones * 64 + 4), 0, 1e-6)
})

test("un gesto que la malla mueve por su cuenta manda sobre el de la clave de postura: el pelo al viento mientras gira la cabeza", async () => {
  const { stateAtTime } = await import("../src/core/time.ts"), k = fresh()
  run(k, { op: "mesh.sphere", name: "pelo", radius: 0.1 }, { op: "rig.create", name: "huesos", bones: [{ name: "b", head: [0, 0, -0.1], tail: [0, 0, 0.1] }] }, { op: "rig.bind", target: "pelo", rig: "huesos", bone: "b" },
    { op: "morph.make", target: "pelo", morph: "viento", ops: SMILE }, { op: "morph.make", target: "pelo", morph: "arrastre", ops: SMILE }, { op: "anim.create", target: "huesos", name: "giro", duration: 1, loop: false },
    { op: "morph.set", target: "pelo", weights: { arrastre: 0.5 } }, { op: "anim.key", target: "huesos", clip: "giro", time: 0 }, { op: "rig.pose", target: "huesos", bones: { b: { rotate: [0, 0, 40] } } }, { op: "anim.key", target: "huesos", clip: "giro", time: 1 }, { op: "morph.set", target: "pelo", reset: true },
    { op: "anim.keys", target: "pelo", clip: "viento", keys: [{ time: 0, morph: { viento: 0 }, ease: "linear" }, { time: 1, morph: { viento: 1 }, ease: "linear" }] })
  const now = stateAtTime(k.doc.state, 0.5).objects.get("pelo")!.morphs!.on
  near(now.viento ?? 0, 0.5, 1e-6, "el suyo, el de la malla")
  near(now.arrastre ?? 0, 0.5, 1e-6, "el que solo dice la postura, el de la postura")
})
