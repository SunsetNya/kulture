// Las cuentas del procesador para la geometría de la tarjeta: cómo se reparte un búfer (shelf.ts) y los vértices de cada malla (rays.ts).
import { test } from "node:test"
import assert from "./asegura.ts"
import { Shelf } from "../src/gpu/shelf.ts"
import { vertsOf } from "../src/gpu/rays.ts"
import { fanOf, reachOf, sampleOf } from "../src/gpu/reach.ts"
import { octEncode } from "../src/gpu/encode.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { Kulture } from "../src/engine.ts"
import { restTriangles, worldMatrix } from "../src/core/doc.ts"
import { v3 } from "../src/math/vec.ts"
import { intersectBVH } from "../src/render/bvh.ts"
import { glance } from "../src/render/glance.ts"
import { packScene, varied } from "../src/render/scene.ts"
import { Stage } from "../src/render/stage.ts"
import { HIT, HIT_SIZE } from "../src/render/types.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Una tarjeta de mentira: búferes que son listas, y copias entre ellos. */
const fake = (): any => ({
  createBuffer: ({ size }: { size: number }) => ({ size, data: new Uint8Array(size), gone: false, destroy() { this.gone = true } }),
  createCommandEncoder: () => ({ jobs: [] as (() => void)[], copyBufferToBuffer(a: any, i: number, b: any, j: number, n: number) { this.jobs.push(() => b.data.set(a.data.subarray(i, i + n), j)) }, finish() { return this.jobs } }),
  queue: { submit: (all: (() => void)[][]) => all.flat().forEach((f) => f()), writeBuffer: (b: any, at: number, d: ArrayBufferView) => b.data.set(new Uint8Array(d.buffer, d.byteOffset, d.byteLength), at) },
})

test("una balda reparte sin pisar a nadie, aprovecha los huecos y al crecer se lleva lo que hubiera", () => {
  const s = new Shelf(fake(), 2, 0, 16), alive = new Map<number, { n: number; mark: number }>()
  let x = 7, mark = 0, most = 0
  const rnd = (n: number): number => (((x = (Math.imul(x, 1103515245) + 12345) | 0) >>> 16) & 0x7fff) % n
  const words = (): Uint32Array => new Uint32Array((s.buffer as any).data.buffer)
  for (let i = 0; i < 4000; i++) {
    if (alive.size && rnd(100) < 48) {
      const at = [...alive.keys()][rnd(alive.size)]
      s.give(at, alive.get(at)!.n)
      alive.delete(at)
    } else {
      const n = 1 + rnd(30), at = s.take(n)
      for (const [b, { n: m }] of alive) assert.ok(at + n <= b || b + m <= at, `${at}+${n} pisa a ${b}+${m}`)
      s.put(at, new Uint32Array(n * 2).fill(++mark))
      alive.set(at, { n, mark })
    }
    most = Math.max(most, [...alive.values()].reduce((a, b) => a + b.n, 0))
  }
  for (const [at, { n, mark }] of alive) assert.ok(words().subarray(at * 2, (at + n) * 2).every((v) => v === mark))
  assert.ok(s.bytes < most * 8 * 4, `${s.bytes} bytes para ${most * 8} como mucho a la vez`)
  // Vacía del todo, vuelve a empezar por el principio
  for (const [at, { n }] of alive) s.give(at, n)
  assert.equal(s.take(5), 0)
})

test("los vértices de una malla suben una vez, y los de un gesto casan con los triángulos de siempre", () => {
  const k: any = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), r = k.do({ ops: [{ op: "mesh.box", name: "caja", size: 1 }, { op: "mesh.sphere", name: "bola", radius: 1, segments: 24, rings: 12, smooth: 180 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  for (const [id, want] of [["caja", 24], ["bola", 24 * 11 + 2]] as const) {
    const o = k.doc.state.objects.get(id), tri = trianglesOf(o.mesh, o.smooth), v = vertsOf(tri, tri), bits = new Uint32Array(v.buffer)
    assert.equal(v.length / 4, want, id)
    for (let u = 0; u < want; u++) {
      for (let j = 0; j < 3; j++) assert.equal(v[u * 4 + j], tri.P[u * 3 + j])
      assert.equal(bits[u * 4 + 3], octEncode(tri.N[u * 3], tri.N[u * 3 + 1], tri.N[u * 3 + 2]))
    }
    // La misma malla facetada tiene otras esquinas distintas: puestas en el orden de la suave, cada triángulo sigue en su sitio
    const flat = trianglesOf(o.mesh, 0), like = vertsOf(flat, tri)
    for (let c = 0; c < tri.corner.length; c++) for (let j = 0; j < 3; j++) assert.equal(like[tri.corner[c] * 4 + j], flat.P[flat.corner[c] * 3 + j])
  }
})

test("lo que recorre algo en la foto se mide en píxeles, y solo si corre mucho se reparten más instantes", () => {
  const c = { eye: [0, -4, 0], right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0], tanX: 0.5, tanY: 0.25, ortho: false, lensR: 0, focusD: 4, blades: 0 } as const
  const at = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0], dot = sampleOf([0, 0, 0]), go = (xs: number[]): number => reachOf(c as any, 1000, dot, xs.flatMap(at), 1, xs.length)
  // A 4 m, la foto mide 4 m de ancho: 0,4 m son 100 píxeles
  assert.ok(Math.abs(go([0, 0.4]) - 100) < 1e-6)
  // Ida y vuelta es el doble; lo que no sale en la foto, nada
  assert.ok(Math.abs(go([0, 0.4, 0]) - 200) < 1e-6)
  assert.equal(go([10, 11]), 0)
  assert.deepEqual([fanOf(0, 24, 8), fanOf(60, 24, 8), fanOf(100, 24, 8), fanOf(5000, 24, 8), fanOf(5000, 24, 3)], [1, 1, 2, 8, 2])
})

test("lo que lleva un camino, por oleadas también se guarda: cada campo de Path sale en wave.wgsl", () => {
  const read = (f: string): string => readFileSync(new URL(`../src/gpu/wgsl/${f}.wgsl`, import.meta.url), "utf8"), path = read("path"), wave = read("wave")
  const body = path.slice(path.indexOf("struct Path {") + 13, path.indexOf("\n}", path.indexOf("struct Path {"))).replace(/\/\/.*/g, ""), fields = [...body.matchAll(/(\w+)\s*:/g)].map((m) => m[1])
  assert.ok(fields.length > 20)
  // Entre una tarea y otra el camino solo existe en `paths`: un campo nuevo se guarda en save/saveInside y se lee en loadRay/loadInside
  assert.deepEqual(fields.filter((f) => !new RegExp(`\\bP\\.${f}\\b`).test(wave)), [])
})

test("un rayo suelto da donde el del árbol: mallas giradas, estiradas, reflejadas y posadas con huesos; y enfocar no obliga a levantarlo", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  const r = k.do({ ops: [
    { op: "mesh.sphere", name: "bola", radius: 0.4, at: [0, 0, 0.6], smooth: 180 }, { op: "object.transform", target: "bola", scale: [-1.3, 0.8, 1.1], rotate: [20, 30, 40] }, { op: "mesh.box", name: "caja", size: 0.5, at: [1, 0.4, 0.3], rotate: [0, 0, 25] },
    { op: "mesh.cylinder", name: "tallo", radius: 0.12, height: 1.2, at: [-1, 0, 0.6], segments: 16 }, { op: "mesh.loopcut", target: "tallo", edges: { where: "abs(d.z) > 0.9" }, cuts: 8 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [-1, 0, 0], tail: [-1, 0, 0.6] }, { name: "b", parent: "a", head: [-1, 0, 0.6], tail: [-1, 0, 1.2] }] }, { op: "rig.bind", target: "tallo", rig: "hueso" }, { op: "rig.pose", target: "hueso", bones: { b: { rotate: [0, 60, 0] } } },
    { op: "camera.create", name: "c", at: [0, -4, 0.8], lookAt: [0, 0, 0.6], fstop: 2, focus: "bola" },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const state = k.doc.state, { scene } = packScene(state, { width: 64, height: 48, camera: "c" })
  const all = [...state.objects.values()].filter((o) => o.kind === "mesh").map((o) => ({ o, form0: restTriangles(o), world: worldMatrix(state, o), away: false })), hit = new Float64Array(HIT_SIZE), names = new Set<string>()
  for (let i = 0; i < 400; i++) {
    const d = v3.norm([((i % 20) / 19 - 0.5) * 0.9, 1, (Math.floor(i / 20) / 19 - 0.55) * 0.5]), eye: [number, number, number] = [0, -4, 0.8], t = glance(state, all, eye, d), found = intersectBVH(scene.bvh, ...eye, ...d, 0, Infinity, hit)
    // Justo en un canto puede caer a cada lado
    if (found && t < Infinity) (assert.ok(Math.abs(t - hit[HIT.T]) < 1e-4, `${t} y ${hit[HIT.T]}`), names.add(all.find((s) => Math.abs(glance(state, [s], eye, d) - t) < 1e-9)!.o.id))
    else assert.equal(t < Infinity, !!found, `rayo ${i}`)
  }
  assert.deepEqual([...names].sort(), ["bola", "caja", "tallo"])
  // Lo enfocado es la cara de la bola que mira a la cámara, no su centro
  assert.ok(scene.camera.focusD > 3.3 && scene.camera.focusD < 3.8, String(scene.camera.focusD))
  const stage = new Stage()
  packScene(state, { width: 64, height: 48, camera: "c", stage })
  assert.equal(stage.turn, 0, "se han colocado los triángulos sin que nadie los pida")
  // Lo que se calcula al leerlo sigue así después de preparar la escena, y también en una copia con cambios (la exposición de un trozo)
  const lazy = (x: object, k: string): boolean => !!Object.getOwnPropertyDescriptor(x, k)?.get, copy = varied(scene, { width: 32 })
  assert.ok(scene.objects.every((x) => lazy(x, "restP") && lazy(x, "restN")) && lazy(copy, "bvh") && copy.width === 32)
  // Mirando hacia atrás no hay nada
  assert.equal(glance(state, all, [0, -4, 0.8], [0, -1, 0]), Infinity)
})
