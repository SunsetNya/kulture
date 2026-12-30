// Lo animado fuera de aquí: un GLB lleva como formas clave lo que cambia de malla, y la película del visor, cada forma por la que pasa. Se lee el archivo con
// un reproductor aparte y se comparan los vértices con los del motor.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { filmOf } from "../src/core/film.ts"
import { type Vec3, m4 } from "../src/math/vec.ts"
import { farthest, glbPlayer } from "./ayuda-glb.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** Los vértices de algo en el mundo, en un instante. */
const cloud = (k: Kulture, id: string, t: number): Vec3[] | null => {
  const s = stateAtTime(k.doc.state, t), o = s.objects.get(id)
  if (!o) return null
  const { P, nv } = evaluatedMesh(o), W = worldMatrix(s, o)
  return Array.from({ length: nv }, (_, i) => m4.point(W, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]))
}

test("un bisel que crece va en el GLB como formas clave, y pasa por las mismas mallas", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1, at: [0, 0, 0.5] }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.05, segments: 3 }, { op: "anim.tween", target: "caja", set: { "bevel.width": 0.4 }, duration: 2, ease: { bounce: 2, keep: 0.4 } }, { op: "anim.tween", target: "caja", turn: 90, move: [2, 0, 0], duration: 2 })
  const r = await k.io({ action: "export", file: "a.glb" } as any) as any
  assert.ok(r.ok && !r.warnings, JSON.stringify(r))
  const g = glbPlayer(r.file), scene = g.anim("escena"), mesh = g.gltf.meshes[0]
  // Con el ritmo que sea, todas las mallas están en la misma recta: basta una forma
  assert.equal(mesh.primitives[0].targets.length, 1, `${mesh.primitives[0].targets.length} formas`)
  // Y ningún peso se sale de 0 a 1: hay programas que lo recortan
  for (const c of g.gltf.animations[scene].channels) if (c.target.path === "weights") for (const w of g.nums(g.gltf.animations[scene].samplers[c.sampler].output)) assert.ok(w >= 0 && w <= 1, `${w}`)
  for (const t of [0, 0.4, 0.9, 1.5, 2]) { const here = cloud(k, "caja", t)!, there = g.points("caja", scene, t); assert.ok(farthest(here, there) < 2e-3 && farthest(there, here) < 2e-3, `en ${t} s se aparta ${farthest(here, there)}`) }
})

test("lo que cambia de caras va en varias mallas, y en cada instante se ve la suya", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "fila", size: 0.5 }, { op: "modifier.add", target: "fila", type: "array", count: 1, offset: [0.6, 0, 0] }, { op: "anim.tween", target: "fila", set: { "array.count": 4 }, duration: 3, ease: "linear" }, { op: "mesh.box", name: "encima", size: 0.1, at: [0, 0, 1] }, { op: "object.parent", target: "encima", parent: "fila" })
  const r = await k.io({ action: "export", file: "a.glb" } as any) as any, g = glbPlayer(r.file), scene = g.anim("escena"), names = g.gltf.nodes.map((n: any) => n.name).filter((n: string) => n.startsWith("fila~"))
  assert.equal(names.length, 4)
  for (const t of [0.1, 1, 2, 2.9]) {
    // Las que no tocan están a tamaño cero: todos sus puntos en el mismo sitio
    const shown = names.map((n: string) => g.points(n, scene, t)).filter((p: Vec3[]) => farthest(p, [p[0]]) > 1e-6)
    assert.equal(shown.length, 1, `${shown.length} a la vista en ${t} s`)
    assert.ok(farthest(cloud(k, "fila", t)!, shown[0]) < 1e-5)
  }
  // Lo que cuelga de ella sigue en su sitio
  assert.ok(farthest(cloud(k, "encima", 1)!, g.points("encima", scene, 1)) < 1e-5)
})

test("una pieza propia que crece, y lo que le sale por el camino", async () => {
  const k = fresh()
  run(k, { op: "component.create", name: "silla", kind: "chair" }, { op: "anim.tween", target: "silla", set: { height: 1.2, slats: 5 }, duration: 2, ease: "linear" })
  const parts = [...stateAtTime(k.doc.state, 2).objects.values()].filter((o) => o.mesh).map((o) => o.id), born = parts.filter((id) => !k.doc.state.objects.has(id))
  assert.ok(born.length >= 1, "le salen listones")
  const inside = (g: ReturnType<typeof glbPlayer>, scene: number): boolean => g.gltf.animations[scene].channels.filter((c: any) => c.target.path === "weights").every((c: any) => g.nums(g.gltf.animations[scene].samplers[c.sampler].output).every((w) => w >= 0 && w <= 1))
  const r = await k.io({ action: "export", file: "a.glb" } as any) as any, g = glbPlayer(r.file), scene = g.anim("escena"), nodes = g.gltf.nodes.filter((n: any) => n.mesh !== undefined).map((n: any) => n.name)
  assert.ok(inside(g, scene), "pesos de 0 a 1")
  for (const t of [0, 1, 2]) for (const id of parts) {
    const here = cloud(k, id, t), there = nodes.filter((n: string) => n === id || n.startsWith(`${id}~`)).map((n: string) => g.points(n, scene, t)).filter((p: Vec3[]) => farthest(p, [p[0]]) > 1e-6)
    if (!here) { assert.equal(there.length, 0, `${id} no debería verse en ${t} s`); continue }
    assert.equal(there.length, 1, `${id} en ${t} s: ${there.length}`)
    assert.ok(farthest(here, there[0]) < 2e-3, `${id} en ${t} s se aparta ${farthest(here, there[0])}`)
  }
})

test("reglas, cuentas y temblores también van, y sin tiempo se exporta lo que se ve", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 0.4 }, { op: "anim.tween", target: "a", move: [3, 0, 0], turn: 90, duration: 2 }, { op: "mesh.box", name: "b", size: 0.3, at: [0, 1, 0] }, { op: "anim.rule", target: "b", type: "copy", of: "a", keep: true }, { op: "mesh.box", name: "c", size: 0.2, at: [0, 0, 2] }, { op: "anim.drive", target: "c", set: { "position.x": "pos('a').x / 2" } }, { op: "anim.shake", target: "c", turn: 5, rate: 2 })
  const r = await k.io({ action: "export", file: "a.glb" } as any) as any, g = glbPlayer(r.file), scene = g.anim("escena")
  for (const t of [0, 0.7, 1.4, 2]) for (const id of ["a", "b", "c"]) assert.ok(farthest(cloud(k, id, t)!, g.points(id, scene, t)) < 2e-3, `${id} en ${t} s`)
  const still = fresh()
  run(still, { op: "mesh.box", name: "a", size: 0.4, at: [5, 0, 0] }, { op: "mesh.box", name: "b", size: 0.3 }, { op: "anim.rule", target: "b", type: "copy", of: "a" })
  const { readFileSync } = await import("node:fs"), o = await still.io({ action: "export", file: "a.obj" } as any) as any, xs = [...readFileSync(o.file, "utf8").matchAll(/^v (\S+)/gm)].map((m) => Number(m[1]))
  assert.ok(Math.min(...xs) > 4.7, `la que sigue está con la otra: ${Math.min(...xs)}`)
})

test("la película del visor lleva cada forma, y lo que solo está un rato", () => {
  const k = fresh()
  run(k, { op: "component.create", name: "silla", kind: "chair" }, { op: "anim.tween", target: "silla", set: { slats: 5 }, duration: 2, ease: "linear" }, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.05 }, { op: "anim.tween", target: "caja", set: { "bevel.width": 0.3 }, duration: 1 })
  const f = filmOf(k.doc.state, 30)!, reel = f.reels.find((r) => r.id === "caja" && r.what === "shape")!
  assert.ok(reel, "la caja lleva sus formas")
  const at = (r: typeof reel, t: number): number[] => { const i = Math.round((t / f.length) * (f.frames - 1)); return [...f.data.subarray(r.at + i * r.size, r.at + (i + 1) * r.size)] }
  assert.equal(at(reel, 0)[0], -1)
  const o = f.shapes[at(reel, 0.5)[0]], want = stateAtTime(k.doc.state, Math.round(0.5 / f.length * (f.frames - 1)) / (f.frames - 1) * f.length).objects.get("caja")!
  assert.deepEqual((o.modifiers[0] as any).width, (want.modifiers[0] as any).width)
  // La misma forma, una vez: desde que acaba de crecer no hay más
  assert.equal(at(reel, 1.5)[0], at(reel, 2)[0])
  assert.ok(f.extras.length >= 1)
  const seen = f.reels.find((r) => r.id === f.extras.at(-1)!.id && r.what === "visible")!
  assert.equal(at(seen, 0)[0], 0)
  assert.equal(at(seen, 2)[0], 1)
})

test("un corte que sigue a su herramienta también va en el archivo y en el visor", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "bloque", size: 1 }, { op: "mesh.cylinder", name: "broca", radius: 0.15, height: 3, at: [-0.25, 0, 0] }, { op: "modifier.add", target: "bloque", type: "boolean", tool: "broca", mode: "difference" }, { op: "anim.tween", target: "broca", move: [0.5, 0, 0], duration: 1, ease: "linear" })
  const reel = filmOf(k.doc.state, 20)!.reels.find((r) => r.id === "bloque" && r.what === "shape")
  assert.ok(reel, "en el visor")
  const r = await k.io({ action: "export", file: "a.glb", objects: ["bloque"] } as any) as any, g = glbPlayer(r.file), scene = g.anim("escena"), nodes = g.gltf.nodes.filter((n: any) => n.mesh !== undefined).map((n: any) => n.name) as string[]
  for (const t of [0, 0.5, 1]) { const there = nodes.map((n) => g.points(n, scene, t)).filter((p) => farthest(p, [p[0]]) > 1e-6); assert.equal(there.length, 1); assert.ok(farthest(cloud(k, "bloque", t)!, there[0]) < 2e-3, `en ${t} s`) }
})
