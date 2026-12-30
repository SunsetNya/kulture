// La tarjeta en su propio proceso (src/gpu/remote.ts, native/) y el trazador por oleadas con sus unidades de trazado (waves.ts, rays.ts).
// Todo se compara con el trazador de un solo sombreador en la misma tarjeta: son las mismas cuentas con los mismos números, así que en una escena
// quieta casi todos los píxeles tienen que salir idénticos. Sin el ejecutable o sin una tarjeta que trace rayos, estas pruebas se saltan.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Stage } from "../src/render/stage.ts"
import { type Gpu, closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { type RemoteDevice, USAGE as U } from "../src/gpu/remote.ts"
import { encodeScene } from "../src/gpu/encode.ts"
import { RayGround } from "../src/gpu/rays.ts"
import { FILM_STRIDE, GpuTracer, TOUCH_STRIDE } from "../src/gpu/tracer.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { createRenderer } from "../src/render/render.ts"
import { type PackOptions, packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"
import { encodePNG } from "../src/look/png.ts"

const gpu = await openGpu(), skip = gpu?.rays ? false : `sin tarjeta aparte: ${gpu?.name ?? gpuUnavailableReason()}`
after(() => closeGpu())
/** La misma tarjeta, haciendo como que no sabe trazar rayos. */
const plain = (g: Gpu): Gpu => ({ ...g, rays: null })
async function fetch(d: RemoteDevice, b: any, size: number): Promise<Uint32Array> {
  const to = d.createBuffer({ size, usage: U.MAP_READ | U.COPY_DST }), e = d.createCommandEncoder()
  e.copyBufferToBuffer(b, 0, to, 0, size)
  d.queue.submit([e.finish()])
  await to.mapAsync(1)
  const out = new Uint32Array(to.getMappedRange())
  to.destroy()
  return out
}

test("tarjeta aparte: lo que se sube es lo que había al subirlo, sea poco o mucho", { skip }, async () => {
  const d = gpu!.rays!
  for (const words of [4, 5000, 9_000_001]) {
    const b = d.createBuffer({ size: words * 4, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC }), src = Uint32Array.from({ length: words }, (_, i) => i ^ 0x5a5a)
    d.queue.writeBuffer(b, 0, src)
    // Cambiarlo después no cambia lo que ya se ha mandado
    src.fill(7)
    d.queue.writeBuffer(b, 8, src, 1, 2)
    const got = await fetch(d, b, words * 4)
    assert.equal(got.length, words)
    assert.ok(got.every((v, i) => v === (i === 2 || i === 3 ? 7 : i ^ 0x5a5a)), `${words} palabras`)
    b.destroy()
  }
})

test("tarjeta aparte: un sombreador mal escrito dice dónde, y un programa imposible no la tumba", { skip }, async () => {
  const d = gpu!.rays!, bad = await d.createShaderModule({ code: "fn a() -> u32 {\n  return 1.5;\n}" }).getCompilationInfo()
  assert.equal(bad.messages[0]?.type, "error")
  assert.equal(bad.messages[0].lineNum, 2)
  const fine = d.createShaderModule({ code: "@compute @workgroup_size(1) fn f() {}" })
  assert.deepEqual((await fine.getCompilationInfo()).messages, [])
  await assert.rejects(d.createComputePipelineAsync({ layout: d.createPipelineLayout({ bindGroupLayouts: [] }), compute: { module: fine, entryPoint: "noestá" } }))
  await d.queue.onSubmittedWorkDone()
  assert.equal(gpu!.lost, null)
})

test("tarjeta aparte: una malla puesta al día da los mismos golpes que una hecha de nuevo", { skip }, async () => {
  const d = gpu!.rays!, n = 24, corners = (lift: number): Float32Array => Float32Array.from({ length: n * n * 4 }, (_, i) => { const x = (i >> 2) % n, y = Math.floor((i >> 2) / n); return [x / (n - 1), y / (n - 1), lift * Math.sin(x * 0.7) * Math.cos(y * 0.5), 0][i & 3] })
  const index = Uint32Array.from({ length: (n - 1) ** 2 * 6 }, (_, i) => { const q = Math.floor(i / 6), at = Math.floor(q / (n - 1)) * n + (q % (n - 1)); return at + [0, 1, n, 1, n + 1, n][i % 6] })
  const buffer = (data: Float32Array | Uint32Array): any => { const b = d.createBuffer({ size: data.byteLength, usage: U.STORAGE | U.COPY_DST | U.BLAS_INPUT }); d.queue.writeBuffer(b, 0, data); return b }
  const verts = buffer(corners(0.1)), indices = buffer(index), source = (mesh: any) => [{ mesh, parts: [{ corners: verts, stride: 16, indices }] }]
  const layout = d.createBindGroupLayout({ entries: [{ binding: 0, accelerationStructure: {} }, { binding: 1, buffer: { type: "storage" } }] })
  // 1024 rayos hacia abajo, y a qué distancia da cada uno
  const code = `enable wgpu_ray_query;
@group(0) @binding(0) var tree: acceleration_structure;
@group(0) @binding(1) var<storage, read_write> o: array<f32>;
@compute @workgroup_size(32) fn f(@builtin(global_invocation_id) id: vec3u) {
  var q: ray_query;
  rayQueryInitialize(&q, tree, RayDesc(1u, 255u, 0.0, 10.0, vec3f((f32(id.x % 32u) + 0.3) / 32.0, (f32(id.x / 32u) + 0.6) / 32.0, 1.0), vec3f(0.0, 0.0, -1.0)));
  while (rayQueryProceed(&q)) {}
  o[id.x] = rayQueryGetCommittedIntersection(&q).t;
}`
  const pipe = await d.createComputePipelineAsync({ layout: d.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module: d.createShaderModule({ code }), entryPoint: "f" } })
  /** Una malla con el último relieve: hecha así, o hecha con otro y puesta al día. */
  const hits = async (first: number | null): Promise<Float32Array> => {
    const mesh = d.createMesh({ bends: true, parts: [{ corners: n * n, indices: index.length, opaque: true }] }), tree = d.createTree(1), run = (f: (e: any) => void): void => { const e = d.createCommandEncoder(); f(e); d.queue.submit([e.finish()]) }
    tree.place(0, [{ mesh, at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], data: 0, mask: 255 }])
    if (first !== null) {
      d.queue.writeBuffer(verts, 0, corners(first))
      run((e) => e.build(source(mesh), [tree]))
    }
    d.queue.writeBuffer(verts, 0, corners(-0.2))
    run((e) => { if (first === null) e.build(source(mesh), [tree]); else (e.bend(source(mesh)), e.build([], [tree])) })
    const out = d.createBuffer({ size: 4096, usage: U.STORAGE | U.COPY_SRC }), back = d.createBuffer({ size: 4096, usage: U.COPY_DST | U.MAP_READ })
    run((e) => {
      const p = e.beginComputePass()
      p.setPipeline(pipe)
      p.setBindGroup(0, d.createBindGroup({ layout, entries: [{ binding: 0, resource: tree }, { binding: 1, resource: { buffer: out } }] }))
      p.dispatchWorkgroups(32)
      p.end()
      e.copyBufferToBuffer(out, 0, back, 0, 4096)
    })
    await back.mapAsync(1)
    return new Float32Array(back.getMappedRange().slice(0))
  }
  const made = await hits(null), bent = await hits(0.1)
  assert.ok(made.some((t) => t > 1.1) && made.some((t) => t > 0 && t < 0.9), "la malla tiene que tener relieve")
  assert.ok(made.every((t, i) => Math.abs(t - bent[i]) < 1e-5), "puesta al día no da lo mismo")
  assert.equal(gpu!.error, null)
})

const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
function made(ops: any[]): any {
  const k = fresh(), r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
const pack = (k: any, opts: Partial<PackOptions> = {}, change = (s: State): State => s): PackedScene => packScene(change(k.doc.state), { width: 160, height: 96, camera: "c", ...opts }).scene
async function film(g: Gpu, scene: PackedScene, stops: number[], split = 1): Promise<Film> {
  const t = await GpuTracer.create(g, scene, split), out = createFilm(scene.width, scene.height, true, scene.camera.lensR > 0)
  try {
    assert.equal(!!t.waves, !!g.rays)
    let from = 0
    for (const to of stops) assert.ok(await t.trace(from, to)), (from = to)
    await t.read(out)
    return out
  } finally {
    t.dispose()
  }
}
/** Qué parte de los píxeles sale igual, y cuánto se aparta la media de la imagen y el peor bloque de 16 × 16. */
function alike(a: Film, b: Film): { same: number; mean: number; worst: number } {
  const { width: W, height: H } = a, L = (f: Film, i: number) => f.colorA[i * 3] + f.colorB[i * 3] + f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1] + f.colorA[i * 3 + 2] + f.colorB[i * 3 + 2]
  let same = 0, p = 0, q = 0, worst = 0
  for (let i = 0; i < W * H; i++) {
    const x = L(a, i), y = L(b, i)
    p += x
    q += y
    if (Math.abs(x - y) <= 1e-3 * (1e-2 + Math.abs(x)) && a.objId[i] === b.objId[i] && Math.abs(a.alpha[i] - b.alpha[i]) < 1e-3) same++
  }
  for (let y = 0; y + 16 <= H; y += 16) for (let x = 0; x + 16 <= W; x += 16) {
    let u = 0, v = 0
    for (let j = 0; j < 256; j++) (u += L(a, (y + (j >> 4)) * W + x + (j & 15))), (v += L(b, (y + (j >> 4)) * W + x + (j & 15)))
    worst = Math.max(worst, Math.abs(u - v) / Math.max(u, v, (p / (W * H)) * 25))
  }
  return { same: same / (W * H), mean: Math.abs(p - q) / Math.max(p, 1e-9), worst }
}

const eye = { op: "camera.create", name: "c", at: [0.4, -3.4, 1.5], lookAt: [0, 0, 0.4], lens: 45 }
const lights = [{ op: "light.create", name: "panel", type: "area", at: [-2, -1.5, 2.4], lookAt: [0, 0, 0.3], power: 90, size: [0.8, 0.8] }, { op: "light.create", name: "foco", type: "spot", at: [1.8, -2, 2.5], lookAt: [0, 0, 0.2], power: 120, radius: 0.08 }]
const floor = { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05] }
const wear = (name: string, on: string, how: object): any[] => [{ op: "material.create", name, ...how }, { op: "material.assign", target: on, material: name }]
const solids = [{ op: "mesh.sphere", name: "bola", radius: 0.35, at: [-0.7, 0, 0.35], smooth: 180 }, { op: "mesh.box", name: "taco", size: 0.5, at: [0.6, 0.4, 0.25], rotate: [0, 0, 25] }, { op: "mesh.bevel", target: "taco", width: 0.03, segments: 2 }]
/** Cada cosa que tiene que saber hacer, la imagen que sale con un solo sombreador y la de las oleadas. */
const cases: Record<string, { ops: any[]; least: number; split?: number; stops?: number[]; change?: (s: State) => State }> = {
  "madera con cantos, oro y suelo": { ops: [floor, ...solids, ...wear("oro", "bola", { preset: "gold" }), ...wear("roble", "taco", { preset: "wood" }), ...lights], least: 0.99 },
  "vidrio macizo con tinte y una lámina": { ops: [floor, ...solids, { op: "mesh.plane", name: "hoja", size: [0.6, 0.6], at: [0, -0.7, 0.4], rotate: [70, 0, 20] }, ...wear("cristal", "bola", { preset: "glass", color: "#a0d8c0" }), ...wear("gasa", "hoja", { color: "#dd3355", opacity: 0.5 }), ...lights], least: 0.97 },
  "piel por dentro": { ops: [floor, ...solids, ...wear("piel", "bola", { color: "#e0a080", subsurface: 1, subsurfaceRadius: [0.04, 0.015, 0.008] }), ...lights], least: 0.97 },
  "muchas copias de una forma": { ops: [floor, { op: "mesh.sphere", name: "canto", radius: 0.12, at: [-1.4, 0, 0.12], smooth: 180, segments: 48 }, ...Array.from({ length: 11 }, (_, i) => ({ op: "object.duplicate", target: "canto", name: `canto${i}`, move: [0.25 * (i + 1), (i % 3) * 0.3 - 0.3, 0] })), { op: "object.duplicate", target: "canto", name: "reflejo", mirror: "x", move: [0, -0.5, 0] }, ...lights], least: 0.98 },
  "suelo invisible y fondo desenfocado": { ops: [...solids, { ...eye, name: "d", fstop: 0.7, focus: "taco" }, ...lights], least: 0.98, change: (s) => ({ ...s, scene: { ...s.scene, floor: "shadow", camera: "d" } }) },
  "varias muestras del mismo punto": { ops: [floor, ...solids, ...wear("roble", "taco", { preset: "wood" }), ...wear("cristal", "bola", { preset: "glass" }), ...lights], least: 0.97, split: 4, stops: [3, 4, 16] },
  "niebla y humo": { ops: [floor, ...solids, { op: "scene.fog", visibility: 9, height: 1.5, fade: 0.8, color: "#ffe8d0" }, { op: "volume.create", name: "humo", look: "smoke", at: [0, 0.2, 0], size: [1, 1, 1] }, ...lights], least: 0.95 },
}
for (const [name, { ops, least, split, stops = [2, 16], change }] of Object.entries(cases)) test(`oleadas: ${name}, igual que con un solo sombreador`, { skip }, async () => {
  const scene = pack(made([...ops, eye]), name.includes("desenfocado") ? { camera: "d" } : {}, change), a = await film(plain(gpu!), scene, stops, split), b = await film(gpu!, scene, stops, split), e = alike(a, b)
  assert.equal(gpu!.error, null)
  assert.ok(e.same >= least, `iguales ${(e.same * 100).toFixed(2)} %, media ${e.mean}, peor bloque ${e.worst}`)
  assert.ok(e.mean < 0.01 && e.worst < 0.12, `media ${e.mean}, peor bloque ${e.worst}`)
})

test("oleadas: una hoja recortada por una foto da sombra de hoja", { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), "kulture-"))
  mkdirSync(join(root, "proyectos"), { recursive: true })
  // Un disco opaco en medio de nada
  writeFileSync(join(root, "proyectos", "hoja.png"), encodePNG(32, 32, Uint8Array.from({ length: 32 * 32 * 4 }, (_, i) => (i % 4 < 3 ? 160 : Math.hypot(((i >> 2) % 32) - 15.5, (i >> 7) - 15.5) < 11 ? 255 : 0)), 4))
  const k: any = new Kulture(root), r = k.do({ ops: [floor, { op: "mesh.plane", name: "hoja", size: [1.2, 1.2], at: [0, 0, 0.7] }, { op: "material.create", name: "h", photo: { file: "hoja.png", size: 1.2 } }, { op: "material.assign", target: "hoja", material: "h" }, ...lights, eye] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const scene = pack(k), a = await film(plain(gpu!), scene, [16]), b = await film(gpu!, scene, [16]), e = alike(a, b)
  assert.ok(encodeScene(scene).cutout, "la escena tiene que llevar un recorte")
  assert.ok(e.same > 0.97 && e.worst < 0.1, `iguales ${e.same}, peor bloque ${e.worst}`)
})

test("oleadas: algo que gira y algo que se dobla con el obturador abierto dejan el mismo rastro", { skip }, async () => {
  const k = made([floor, { op: "mesh.box", name: "aspa", size: [1.4, 0.12, 0.05], at: [0, 0, 0.8] }, { op: "mesh.box", name: "taco", size: 0.4, at: [0.9, 0.5, 0.2] }, ...lights, eye])
  const turn = (deg: number): State => { const s: State = k.doc.state, o = s.objects.get("aspa")!; return { ...s, objects: new Map(s.objects).set("aspa", { ...o, r: [0, 0, deg] }) } }
  const scene = pack(k, { motion: { from: turn(-20), to: turn(20), at: (u) => turn(-20 + 40 * u) } })
  assert.ok(scene.motion && scene.bvh.motion)
  const a = await film(plain(gpu!), scene, [256]), b = await film(gpu!, scene, [256]), e = alike(a, b)
  assert.ok(e.mean < 0.01 && e.worst < 0.06, `media ${e.mean}, peor bloque ${e.worst}`)
})

test("oleadas: un latigazo deja una estela seguida con pocas muestras, no varias copias", { skip }, async () => {
  const k = made([{ op: "mesh.box", name: "vara", size: [0.03, 0.03, 1.6], at: [0, 0, 0.8] }, { op: "scene.environment", preset: "studio" }, ...wear("cal", "vara", { color: "#ffffff" }), eye])
  const turn = (deg: number): State => { const s: State = k.doc.state, o = s.objects.get("vara")!; return { ...s, objects: new Map(s.objects).set("vara", { ...o, r: [0, deg, 0] }) } }
  const scene = pack(k, { motion: { from: turn(-50), to: turn(50), at: (u) => turn(-50 + 100 * u) } }), N = 16, a = await film(gpu!, scene, [N]), b = await film(plain(gpu!), scene, [1024])
  // Cuánto tapa la vara, por bloques de 4 × 4: con todos los píxeles en los mismos dieciséis instantes hay bloques a cero entre copia y copia
  let off = 0, all = 0
  for (let y = 0; y + 4 <= scene.height; y += 4) for (let x = 0; x + 4 <= scene.width; x += 4) {
    let p = 0, q = 0
    for (let j = 0; j < 16; j++) {
      const i = (y + (j >> 2)) * scene.width + x + (j & 3)
      p += a.alpha[i] / N
      q += b.alpha[i] / 1024
    }
    off += Math.abs(p - q)
    all += q
  }
  assert.ok(off < 0.3 * all, `se aparta un ${((100 * off) / all).toFixed(0)} %`)
})

test("oleadas: lo que se posa con huesos y lo que hace un gesto se coloca en la tarjeta igual que en el procesador", { skip }, async () => {
  const k = made([floor, { op: "mesh.cylinder", name: "tallo", radius: 0.15, height: 1.2, at: [-0.5, 0, 0.6], segments: 24 }, { op: "mesh.loopcut", target: "tallo", edges: { where: "abs(d.z) > 0.9" }, cuts: 10 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [-0.5, 0, 0], tail: [-0.5, 0, 0.6] }, { name: "b", parent: "a", head: [-0.5, 0, 0.6], tail: [-0.5, 0, 1.2] }] }, { op: "rig.bind", target: "tallo", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 80, 0] } }, start: 0, end: 1 },
    { op: "mesh.sphere", name: "cara", radius: 0.35, at: [0.7, 0, 0.35], smooth: 180 }, { op: "morph.make", target: "cara", morph: "pico", weight: 0, ops: [{ op: "sculpt.grab", from: [0.7, -0.35, 0.35], to: [0.7, -0.7, 0.5], radius: 0.3 }] }, { op: "anim.tween", target: "cara", morph: { pico: 1 }, start: 0, end: 1 },
    ...wear("roble", "tallo", { preset: "wood" }), ...wear("oro", "cara", { preset: "gold" }), ...lights, eye])
  const at = (t: number): State => stateAtTime(k.doc.state, t)
  // Una foto quieta a medio doblar: casi todo, idéntico
  const still = packScene(at(0.6), { width: 160, height: 96, camera: "c" }).scene, a = await film(plain(gpu!), still, [16]), b = await film(gpu!, still, [16]), e = alike(a, b)
  assert.ok(still.figures!.some((f) => f.id === "tallo" && f.soft), "el tallo tiene que posarse allí")
  assert.ok(e.same > 0.95 && e.worst < 0.1, `quieto: iguales ${(e.same * 100).toFixed(2)} %, peor bloque ${e.worst}`)
  // Y doblándose con el obturador abierto, en un vídeo: dos fotogramas seguidos con el mismo escenario
  const stage = new Stage()
  for (const t of [0.3, 0.5]) {
    const moving = packScene(at(t), { width: 160, height: 96, camera: "c", stage, motion: { from: at(t - 0.1), to: at(t + 0.1), at: (u) => at(t - 0.1 + 0.2 * u) } }).scene, c = await film(gpu!, moving, [256]), d = await film(plain(gpu!), moving, [256]), g = alike(d, c)
    assert.ok(g.mean < 0.01 && g.worst < 0.06, `a los ${t} s: media ${g.mean}, peor bloque ${g.worst}`)
  }
  stage.close()
  assert.equal(gpu!.error, null)
})

test("oleadas: en una malla densa los cantos se suman una vez, y se ven igual; en una de pocas caras, en cada punto", { skip }, async () => {
  const worn = (name: string): any[] => wear(name, name, { color: "#803020", layers: [{ set: { color: "#ffffff", roughness: 0.2 }, mask: { edges: { width: 0.05 } } }] })
  const k = made([{ op: "mesh.sphere", name: "fina", radius: 0.35, at: [-0.55, 0, 0.35], segments: 160, rings: 80, smooth: 180 }, { op: "mesh.displace", target: "fina", mask: { noise: { size: 0.12 } }, height: 0.06 }, { op: "mesh.box", name: "gorda", size: 0.7, at: [0.55, 0, 0.35] }, ...worn("fina"), ...worn("gorda"), ...lights, eye])
  const scene = pack(k), a = await film(plain(gpu!), scene, [64]), t = await GpuTracer.create(gpu!, scene), b = createFilm(scene.width, scene.height)
  try {
    const grids = [...t.waves!.rays.wear.grids.values()], tris = scene.figures!.find((f) => f.id === "fina")!.tri.triFace.length
    assert.deepEqual(grids.map((g) => g.count), [(tris * (grids[0]?.parts + 1) * (grids[0]?.parts + 2)) / 2], "solo la fina")
    await t.trace(0, 64)
    await t.read(b)
  } finally {
    t.dispose()
  }
  const e = alike(a, b)
  assert.ok(e.worst < 0.03 && e.mean < 0.003, `media ${e.mean}, peor bloque ${e.worst}`)
})

test("cantos y huecos: salen igual por oleadas, con Dawn y en el procesador, en una malla densa y en una de pocas caras", { skip }, async () => {
  // Sin más luz que la suya: rojo donde sobresale, verde donde se mete. Lo que se ve es la máscara, sin ruido
  const mark = { color: "#000000", roughness: 1, layers: [{ set: { emissive: "#ff0000", emissiveStrength: 1 }, mask: { edges: { width: 0.05 }, breakup: 0 } }, { set: { emissive: "#00ff00", emissiveStrength: 1 }, mask: { cavity: { width: 0.05 }, breakup: 0 } }] }
  const k = made([{ op: "mesh.sphere", name: "fina", radius: 0.35, at: [-0.55, 0, 0.35], segments: 160, rings: 80, smooth: 180 }, { op: "mesh.displace", target: "fina", mask: { noise: { size: 0.2 } }, height: 0.03 },
    { op: "mesh.box", name: "gorda", size: 0.7, at: [0.55, 0, 0.35] }, { op: "mesh.box", name: "muesca", size: 0.5, at: [0.4, -0.3, 0.6] }, { op: "mesh.boolean", target: "gorda", tool: "muesca", mode: "difference" },
    ...wear("marca", "fina", mark), { op: "material.assign", target: "gorda", material: "marca" }, { op: "scene.environment", strength: 0 }, eye])
  const scene = pack(k), [fine, coarse] = ["fina", "gorda"].map((id) => ({ at: scene.objects.findIndex((o) => o.id === id), field: scene.objects.find((o) => o.id === id)!.prep.edges! }))
  // En las dos hay celdas con cantos de los dos signos: ahí es donde importa cómo van colocados
  for (const { field: f } of [fine, coarse]) {
    let both = 0
    for (let s = 0; s < f.keys.length; s++) both += new Set(Array.from(f.list.subarray(f.start[s], f.start[s + 1]), (e) => Math.sign(f.seg[e * 8 + 6]))).size > 1 ? 1 : 0
    assert.ok(both > 0)
  }
  const waves = await film(gpu!, scene, [96]), dawn = await film(plain(gpu!), scene, [96]), cpu = createFilm(scene.width, scene.height, true)
  traceTile(makeContext(scene), cpu, 0, 0, scene.width, scene.height, 0, 96)
  /** De cada objeto, lo que suma cada color, y lo que se aparta el peor cuadro de 16 × 16 sobre lo que hay en uno de los suyos. */
  const seen = (f: Film, at: number, c: number): Float64Array => {
    const out = new Float64Array(Math.ceil(f.width / 16) * Math.ceil(f.height / 16))
    for (let i = 0; i < f.width * f.height; i++) if (f.objId[i] === cpu.objId[i] && f.objId[i] === at + 1) out[Math.floor(i / f.width / 16) * Math.ceil(f.width / 16) + ((i % f.width) >> 4)] += f.colorA[i * 3 + c] + f.colorB[i * 3 + c]
    return out
  }
  for (const [name, { at }] of Object.entries({ densa: fine, "de pocas caras": coarse })) for (const c of [0, 1]) {
    const want = seen(cpu, at, c), all = want.reduce((n, v) => n + v, 0), most = Math.max(...want)
    assert.ok(all > 0, `${name}, ${c}: no se ve nada`)
    for (const [who, f] of Object.entries({ oleadas: waves, Dawn: dawn })) {
      const got = seen(f, at, c), total = got.reduce((n, v) => n + v, 0), worst = Math.max(...got.map((v, i) => Math.abs(v - want[i]))) / most
      assert.ok(Math.abs(total / all - 1) < 0.005 && worst < 0.01, `la ${name}, ${c ? "huecos" : "cantos"}, ${who}: en total ${total / all}, el peor cuadro ${worst}`)
    }
  }
})

test("con esta tarjeta no se preparan árboles, y lo que se compila por adelantado es lo que luego usa el vídeo", { skip }, async () => {
  const renderer = createRenderer(), kept = (): string[] => [...gpu!.pipelines.keys()].filter((k) => k.startsWith("oleadas")).sort()
  assert.deepEqual([await renderer.needsTrees({}), await renderer.needsTrees({ device: "cpu" }), await renderer.needsTrees({ threads: 2 })], [false, true, true])
  await renderer.warm({ air: false, motion: true, stirs: true, photos: true, cutout: false, denoise: false })
  const before = kept(), k = made([floor, { op: "mesh.box", name: "aspa", size: [1.4, 0.12, 0.05], at: [0, 0, 0.8] }, ...lights, eye]), turn = (deg: number): State => { const s: State = k.doc.state, o = s.objects.get("aspa")!; return { ...s, objects: new Map(s.objects).set("aspa", { ...o, r: [0, 0, deg] }) } }
  // En el primer fotograma se mueve; en el segundo, solo la cámara: en el mismo plano, el mismo sombreador
  const stage = new Stage(), at = (from: number, to: number): PackedScene => packScene(turn((from + to) / 2), { width: 64, height: 48, camera: "c", stage, motion: { from: turn(from), to: turn(to), at: (u) => turn(from + (to - from) * u) } }).scene
  stage.moving = stage.stirs = true
  stage.riders.add("aspa")
  await film(gpu!, at(0, 20), [4])
  await film(gpu!, at(20, 20), [4])
  stage.close()
  await renderer.close()
  assert.ok(before.length > 0)
  assert.deepEqual(kept(), before)
})

test("oleadas: en un vídeo se apunta lo mismo que en el otro trazador, y cada píxel de la lista hace sus rondas", { skip }, async () => {
  const k = made([floor, ...solids, ...lights, eye]), scene = pack(k), n = scene.width * scene.height, each = FILM_STRIDE + TOUCH_STRIDE + 1
  const roll = async (g: Gpu): Promise<{ first: Float32Array; more: Float32Array }> => {
    const film = g.device.createBuffer({ size: n * each * 4, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }), t = await GpuTracer.create(g, scene, 1, film)
    try {
      assert.equal(await t.trace(28, 32, undefined, undefined, 28), true)
      const first = new Float32Array((await fetch(gpu!.rays!, film, n * each * 4)).buffer)
      // Tres rondas al primero de la lista, dos al segundo y una a los demás
      g.device.queue.writeBuffer(film, n * (each - 1) * 4, Float32Array.of(7000, 3000, 9000, 12000))
      assert.ok((await t.traceMore([4, 2, 1], 4, 100, 28, 1e-4))! > 0)
      return { first, more: new Float32Array((await fetch(gpu!.rays!, film, n * each * 4)).buffer) }
    } finally {
      t.dispose()
      film.destroy()
    }
  }
  const a = await roll(plain(gpu!)), b = await roll(gpu!), note = (f: Float32Array, i: number, what: number): number => f[n * FILM_STRIDE + i * TOUCH_STRIDE + what]
  let owner = 0, votes = 0, far = 0, spot = 0
  for (let i = 0; i < n; i++) {
    const o = i * FILM_STRIDE
    assert.equal(note(b.first, i, 4), 4, `muestras del píxel ${i}`)
    if (a.first[o + 21] !== b.first[o + 21] || note(a.first, i, 3) !== note(b.first, i, 3)) owner++
    if (note(a.first, i, 6) !== note(b.first, i, 6)) votes++
    if (Math.abs(a.first[o + 12] - b.first[o + 12]) > 1e-3 * a.first[o + 12]) far++
    if (note(a.first, i, 0) < 0 !== note(b.first, i, 0) < 0) spot++
  }
  assert.ok(Math.max(owner, votes, far, spot) < n * 0.01, `de otro objeto ${owner}, votos ${votes}, distancia ${far}, sitio ${spot} de ${n}`)
  for (const f of [a.more, b.more]) {
    assert.deepEqual([7000, 3000, 9000, 12000, 7001].map((i) => note(f, i, 4)), [16, 12, 8, 8, 4])
    for (let i = 0; i < n; i++) if (![7000, 3000, 9000, 12000].includes(i)) for (let c = 0; c < 25; c += 3) assert.equal(f[i * FILM_STRIDE + c], (f === a.more ? a : b).first[i * FILM_STRIDE + c])
  }
  assert.equal(gpu!.error, null)
})

test("oleadas: las vueltas las da el otro proceso; mientras, aquí se hace otra cosa, y se puede dejar a medias", { skip }, async () => {
  const k = made([floor, ...solids, ...lights, eye]), scene = pack(k, { width: 640, height: 384 }), t = await GpuTracer.create(gpu!, scene)
  try {
    await t.trace(0, 1)
    // Con el hilo parado se traza igual: al volver a él, ya casi no hay que esperar
    const t0 = performance.now(), going = t.trace(1, 257)
    const queued = performance.now() - t0
    await going
    const whole = performance.now() - t0, t1 = performance.now(), again = t.trace(257, 513)
    while (performance.now() - t1 < whole * 1.5) {}
    const t2 = performance.now()
    await again
    assert.ok(queued < whole / 2 && performance.now() - t2 < whole / 2, `encargar ${queued}, hacer ${whole}, y tras tener parado el hilo ${performance.now() - t2} ms`)
    // A medias, y lo siguiente sale entero
    let stop = false
    setTimeout(() => (stop = true), 20)
    const t3 = performance.now()
    assert.equal(await t.trace(0, 1 << 16, () => stop), false)
    assert.ok(performance.now() - t3 < 3000, `${performance.now() - t3} ms en dejarlo`)
    assert.equal(await t.trace(0, 4), true)
    // Y si faltan muestras que nadie empieza, se dice en vez de esperar para siempre
    const waves = t.waves as any
    waves.run(gpu!.rays!.next(), [0, 640, 4, 0, 1], 80 * 32, 640 * 4 + 5, 0)
    await assert.rejects(waves.finish(0, () => {}), /faltan 5 muestras/)
    assert.equal(await t.trace(0, 4), true)
  } finally {
    t.dispose()
  }
  assert.equal(gpu!.error, null)
})

test("oleadas: de un fotograma a otro se sabe qué mallas son las mismas, y una cara con un gesto solo se rehace al abrir y al cerrar el obturador", { skip }, async () => {
  const k = made([{ op: "mesh.sphere", name: "cara", radius: 0.35, at: [0.7, 0, 0.35], smooth: 180 }, { op: "mesh.sphere", name: "charco", radius: 0.3, at: [-0.7, 0, 0.3] }, { op: "mesh.box", name: "taco", size: 0.3, at: [0, 0.6, 0.15] },
    { op: "morph.make", target: "cara", morph: "pico", weight: 0, ops: [{ op: "sculpt.grab", from: [0.7, -0.35, 0.35], to: [0.7, -0.7, 0.5], radius: 0.3 }] }, { op: "anim.tween", target: "cara", morph: { pico: 1 }, start: 0, end: 1 }, ...lights, eye])
  const stage = new Stage(), at = (t: number): State => stateAtTime(k.doc.state, t)
  const look = async (t: number): Promise<{ epoch: number; lasts: Record<string, boolean>; gestures: number }> => {
    const scene = packScene(at(t), { width: 160, height: 96, camera: "c", stage, motion: { from: at(t - 0.1), to: at(t + 0.1), at: (u) => at(t - 0.1 + 0.2 * u) } }).scene, sent = new Map<unknown, Float32Array>(), q = gpu!.rays!.queue as any, write = q.writeBuffer
    q.writeBuffer = (b: unknown, from: number, data: any) => (data instanceof Float32Array && sent.set(b, data.slice()), write.call(q, b, from, data))
    const tracer = await GpuTracer.create(gpu!, scene).finally(() => (q.writeBuffer = write))
    try {
      const rays = tracer.waves!.rays as any, figures = scene.figures!, nodes = sent.get(rays.nodes)!
      assert.ok(scene.motion!.keys > 2, "hacen falta momentos entre medias")
      return { epoch: tracer.epoch, lasts: Object.fromEntries(figures.map((f, i) => [f.id, nodes[i * 24 + 15] === 1])), gestures: rays.flesh.list[0].gestures.size }
    } finally {
      tracer.dispose()
    }
  }
  try {
    const first = await look(0.3), second = await look(0.4)
    assert.deepEqual([first.lasts, second.lasts], [{ cara: false, charco: false, taco: false }, { cara: true, charco: true, taco: true }])
    assert.deepEqual([first.gestures, second.gestures], [2, 2])
    // Un líquido tiene otros triángulos en cada fotograma
    assert.ok(k.do({ ops: [{ op: "mesh.displace", target: "charco", mask: { noise: { size: 0.12 } }, height: 0.06 }] }).ok)
    const third = await look(0.5)
    assert.deepEqual([third.lasts, third.epoch], [{ cara: true, charco: false, taco: true }, first.epoch])
    // Y si hay uno menos, los números ya no dicen nada
    assert.ok(k.do({ ops: [{ op: "object.delete", target: "taco" }] }).ok)
    assert.equal((await look(0.6)).epoch, first.epoch + 1)
  } finally {
    stage.close()
  }
  assert.equal(gpu!.error, null)
})

test("lo que se deforma y pesa mucho va en dos instantes por tanda, y en un latigazo se le ponen cuatro", { skip }, async () => {
  const k = made([{ op: "mesh.cylinder", name: "tallo", radius: 0.05, height: 1.2, at: [0, 0, 0.6], segments: 24 }, { op: "mesh.loopcut", target: "tallo", edges: { where: "abs(d.z) > 0.9" }, cuts: 10 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.6] }, { name: "b", parent: "a", head: [0, 0, 0.6], tail: [0, 0, 1.2] }] }, { op: "rig.bind", target: "tallo", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 80, 0] } }, start: 0, end: 1, ease: "linear" }, ...lights, eye])
  const at = (t: number): State => stateAtTime(k.doc.state, t), during = (a: number, b: number): PackedScene => packScene(at((a + b) / 2), { width: 1600, height: 960, camera: "c", motion: { from: at(a), to: at(b), at: (u) => at(a + (b - a) * u) } }).scene
  // Como si no cupiera más que un puñado de triángulos
  const g = new RayGround(gpu!, 100), seen: number[] = []
  for (const [a, b] of [[0.5, 0.52], [0.1, 0.9], [0.5, 0.52]] as const) {
    await g.update(gpu!, during(a, b))
    seen.push(g.soft.times)
    g.build(Array.from({ length: g.moments }, (_, i) => (i + 0.5) / g.moments))
  }
  // Y ya se queda así: en el plano hay más fotogramas como ese
  assert.deepEqual(seen, [2, 4, 4])
  await gpu!.device.queue.onSubmittedWorkDone()
  g.destroy()
  assert.equal(gpu!.error, null)
})

test("si el proceso de la tarjeta se cae, el render acaba igual; y si vuelve a caerse, se sigue sin él", { skip }, async () => {
  const k = made([floor, ...solids, ...lights, eye]), crash = (g: Gpu): void => void (g.rays as any).child.kill()
  // Se cae a mitad de un render: empieza otra vez con uno nuevo
  const job = k.render({ camera: "c", width: 640, samples: 400, denoise: false })
  while (!(k.lastRender?.samples > 0)) await new Promise((r) => setTimeout(r, 5))
  assert.equal(k.lastRender!.status, "running")
  crash(gpu!)
  const r = await job
  assert.ok(r.ok !== false, JSON.stringify(r.error))
  assert.ok(!/procesador/.test(r.info.device), `ha acabado con ${r.info.device}: ${r.info.warnings}`)
  assert.ok(r.info.warnings.some((w: string) => /otra manera/.test(w)), r.info.warnings.join())
  assert.match(gpu!.lost ?? "", /proceso de la tarjeta/)
  const again = await openGpu()
  assert.ok(again && again !== gpu && !again.lost)
  if (!again.rays) return
  crash(again)
  await again.device.lost
  const last = await openGpu()
  assert.ok(!last?.rays, "a la segunda, con Dawn o sin tarjeta")
  await k.close()
})
