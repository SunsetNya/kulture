// La luz directa: a lo que brilla sin ser una luz se le apunta como a una lámpara, y de las luces se elige la que de verdad alumbra ahí. La imagen
// tiene que ser la misma que encontrándolo por casualidad, con mucho menos ruido, y en los dos trazadores.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { Ground, encodeScene } from "../src/gpu/encode.ts"
import { GpuTracer, compile, shaderSource } from "../src/gpu/tracer.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { type PackOptions, packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, roots: string[] = [], open: Kulture[] = []
after(async () => {
  for (const k of open) await k.close()
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const W = 60, H = 40, N = W * H
/** La escena a oscuras: solo alumbra lo que se ponga. `time`: el obturador, abierto de medio segundo a uno. */
function room(ops: object[], opts: Partial<PackOptions> = {}, time = false): PackedScene {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-brillos-")))
  const k = new Kulture(roots.at(-1)!), r = k.do({ ops } as any) as any
  open.push(k)
  assert.ok(r.ok, JSON.stringify(r.error))
  const s0: State = { ...k.doc.state, scene: { ...k.doc.state.scene, environment: { ...k.doc.state.scene.environment, strength: 0 }, floor: "none" } }, at = (u: number): State => stateAtTime(s0, 0.5 + u * 0.5)
  const { scene } = packScene(time ? at(0.5) : s0, { width: W, height: H, worth: 100, ...(time ? { motion: { from: at(0), to: at(1), at } } : {}), ...opts })
  // Sin recortar los golpes de suerte: con ellos, lo que se encuentra por casualidad perdería luz
  return { ...scene, clamp: Infinity }
}
/** Sin la lista, el camino solo encuentra lo que brilla por casualidad: tarda más, pero no puede equivocarse. */
const blind = (s: PackedScene): PackedScene => ({ ...s, glow: null })
async function onGpu(scene: PackedScene, samples: number): Promise<Film> {
  const t = await GpuTracer.create(gpu!, scene), film = createFilm(W, H)
  try {
    await t.trace(0, samples)
    await t.read(film)
    return film
  } finally {
    t.dispose()
  }
}
function onCpu(scene: PackedScene, samples: number): Film {
  const film = createFilm(W, H)
  traceTile(makeContext(scene), film, 0, 0, W, H, 0, samples)
  return film
}
const lum = (f: Film, i: number, S: number): number => (0.2126 * (f.colorA[i * 3] + f.colorB[i * 3]) + 0.7152 * (f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]) + 0.0722 * (f.colorA[i * 3 + 2] + f.colorB[i * 3 + 2])) / S
/** Cuánto se apartan dos películas, de media por bloques de 10 × 10 y en total. */
function apart(a: Film, b: Film, Sa: number, Sb: number): { blocks: number; whole: number } {
  let sum = 0, p0 = 0, q0 = 0
  for (let y = 0; y < H; y += 10) for (let x = 0; x < W; x += 10) {
    let p = 0, q = 0
    for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) (p += lum(a, (y + j) * W + x + i, Sa)), (q += lum(b, (y + j) * W + x + i, Sb))
    sum += Math.abs(p - q) / Math.max(p, q, 0.01)
    p0 += p
    q0 += q
  }
  return { blocks: sum / 24, whole: Math.abs(p0 - q0) / q0 }
}
/** El ruido de una muestra frente a la luz que hay, en el píxel de en medio de todos los que se ven. */
function grain(f: Film, S: number): number {
  const all: number[] = []
  for (let i = 0; i < N; i++) { const l = lum(f, i, S); if (f.alpha[i] === S && l > 0) all.push((f.lum2[i] / S - l * l) / (l * l)) }
  return all.sort((a, b) => a - b)[all.length >> 1]
}

const walls = [
  { op: "mesh.box", name: "suelo", size: [4, 4, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "pared", size: [4, 0.1, 2.4], at: [0, 1.2, 1.2] },
  { op: "mesh.sphere", name: "pulida", radius: 0.25, at: [0.9, -0.2, 0.25], smooth: 180 }, { op: "material.create", name: "laca", color: "#aa3322", roughness: 0.12 }, { op: "material.assign", target: "pulida", material: "laca" },
  { op: "camera.create", name: "ojo", at: [0, -4.2, 1.6], lookAt: [0, 0.3, 0.7], lens: 40, active: true },
]
const glows = (name: string, strength: number, color = "#ffcc88"): object => ({ op: "material.create", name, color: "#000000", emissive: color, emissiveStrength: strength })
/** Bombillas repetidas (copias de una forma), una reflejada y estirada, un rótulo medio transparente con franjas que brillan y otras que no, y una vela tras un cristal (una lámina: en uno macizo la luz se desvía, y apuntar en línea recta es solo aproximado). */
const lamps = [
  glows("fuego", 60), glows("azul", 8, "#4488ff"),
  { op: "mesh.sphere", name: "luz", radius: 0.05, segments: 16, at: [-1.4, 0.6, 1.3], material: "fuego" }, { op: "object.duplicate", target: "luz", count: 3, move: [0.35, 0.05, 0.1] },
  { op: "mesh.box", name: "tira", size: [0.5, 0.04, 0.05], at: [1.2, 0.9, 1.2], material: "azul" }, { op: "object.transform", target: "tira", scale: [-1, 1, 2] },
  { op: "material.create", name: "rotulo", color: "#111111", opacity: 0.6, layers: [{ name: "a", set: { emissive: "#66ff99", emissiveStrength: 6 }, mask: { stripes: { size: 0.1 } } }] }, { op: "mesh.plane", name: "cartel", size: [0.6, 0.4], at: [0, 1, 1], rotate: [90, 0, 0], material: "rotulo" },
  { op: "mesh.sphere", name: "vela", radius: 0.03, at: [-0.4, -0.5, 0.2], material: "fuego" }, { op: "mesh.plane", name: "cristal", size: [0.6, 0.6], at: [-0.4, -0.3, 0.31], rotate: [90, 0, 0] }, { op: "material.create", name: "vidrio", preset: "glass" }, { op: "material.assign", target: "cristal", material: "vidrio" },
]

test("lo que brilla alumbra lo mismo apuntándole que por casualidad, con una fracción del ruido: copias, reflejadas, a franjas, translúcidas y tras un vidrio", { skip }, async () => {
  const scene = room([...walls, ...lamps]), aimed = await onGpu(scene, 4096), found = await onGpu(blind(scene), 65536)
  assert.ok(scene.glow!.upTo.length >= 7 && scene.glow!.seats.some((s) => s.copy >= 0), "falta alguna pieza, o ninguna es una copia")
  const e = apart(aimed, found, 4096, 65536)
  assert.ok(e.blocks < 0.02 && e.whole < 0.01, `se aparta ${JSON.stringify(e)}`)
  const g = grain(aimed, 4096), g0 = grain(found, 65536)
  assert.ok(g < g0 / 20, `ruido ${g} apuntando y ${g0} por casualidad`)
  // Y el procesador hace lo mismo que la tarjeta
  const cpu = onCpu(scene, 256), c = apart(cpu, aimed, 256, 4096)
  assert.ok(c.blocks < 0.03 && c.whole < 0.015, `el procesador se aparta ${JSON.stringify(c)}`)
  assert.ok(grain(cpu, 256) < g * 1.5, `ruido en el procesador ${grain(cpu, 256)}, en la tarjeta ${g}`)
})

test("lo que brilla y se mueve, crece o se dobla con el obturador abierto alumbra desde donde está en cada instante", { skip }, async () => {
  const scene = room([
    ...walls, glows("fuego", 80), glows("azul", 12, "#4488ff"),
    { op: "mesh.sphere", name: "bola", radius: 0.06, at: [-1.2, 0.2, 0.4], material: "fuego" }, { op: "anim.tween", target: "bola", move: [2.4, 0, 0.6], scale: 2, start: 0, end: 1, ease: "linear" },
    { op: "mesh.cylinder", name: "barra", radius: 0.04, height: 0.8, at: [0.9, 0.7, 0.9], segments: 12, material: "azul" }, { op: "mesh.loopcut", target: "barra", edges: { where: "abs(d.z) > 0.9" }, cuts: 8 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0.9, 0.7, 0.5], tail: [0.9, 0.7, 0.9] }, { name: "b", parent: "a", head: [0.9, 0.7, 0.9], tail: [0.9, 0.7, 1.3] }] }, { op: "rig.bind", target: "barra", rig: "hueso" },
    { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, -80, 0] } }, start: 0, end: 1, ease: "linear" },
  ], {}, true)
  assert.ok(scene.motion && scene.bvh.motion!.frames > 0 && scene.bvh.motion!.poseOf.some((p) => p >= 0), "no hay nada que se mueva y nada que se doble")
  const aimed = await onGpu(scene, 4096), e = apart(aimed, await onGpu(blind(scene), 65536), 4096, 65536)
  assert.ok(e.blocks < 0.02 && e.whole < 0.01, `se aparta ${JSON.stringify(e)}`)
  const c = apart(onCpu(scene, 256), aimed, 256, 4096)
  assert.ok(c.blocks < 0.03 && c.whole < 0.015, `el procesador se aparta ${JSON.stringify(c)}`)
})

test("una luz muy potente que queda detrás de la pared no le quita los rayos a la que alumbra", { skip }, async () => {
  const lights = [{ op: "light.create", name: "cerca", type: "point", at: [-1, -1, 1.5], power: 20, radius: 0.05 }, { op: "light.create", name: "detras", type: "point", at: [0, 1.6, 1.2], power: 2000, radius: 0.05 }]
  const both = room([...walls, ...lights]), alone = room([...walls, lights[0]]), a = await onGpu(both, 256), b = await onGpu(alone, 256)
  // La pared de enfrente la ve de espaldas. Eligiendo por potencia y distancia, le tocaba un rayo de cada tres mil a la que la alumbra; lo que queda son los rebotes, que
  // no saben que la pared la tapa
  const wall = (f: Film): number => { const all: number[] = []; for (let y = 6; y < 14; y++) for (let x = 20; x < 40; x++) { const i = y * W + x, l = lum(f, i, 256); all.push((f.lum2[i] / 256 - l * l) / (l * l)) } return all.sort((p, q) => p - q)[all.length >> 1] }
  assert.ok(wall(a) < 5 && wall(b) < 0.2, `ruido ${wall(a)} con las dos y ${wall(b)} con una`)
})

test("con más luces de las que se prueban, la imagen no cambia", { skip }, async () => {
  const many = Array.from({ length: 22 }, (_, i) => ({ op: "light.create", name: `l${i}`, at: [Math.cos(i) * 1.5, Math.sin(i * 1.7) - 0.4, 0.5 + 0.07 * i], power: 1 + (i % 5) * 4, ...(i % 3 ? { type: "point", radius: 0.06 } : { type: "area", size: [0.4, 0.3], lookAt: [0, 0.4, 0.3] }) })), scene = room([...walls, ...many])
  // Con las luces de una en una, sumadas, no hay nada que elegir
  const sum = createFilm(W, H)
  for (let i = 0; i < 22; i++) {
    const f = await onGpu({ ...scene, lights: scene.lights.slice(i * 28, (i + 1) * 28) }, 512)
    for (let k = 0; k < N * 3; k++) (sum.colorA[k] += f.colorA[k]), (sum.colorB[k] += f.colorB[k])
  }
  const e = apart(await onGpu(scene, 2048), sum, 2048, 512)
  assert.ok(e.blocks < 0.012 && e.whole < 0.006, `se aparta ${JSON.stringify(e)}`)
  const c = apart(onCpu(scene, 128), sum, 128, 512)
  assert.ok(c.blocks < 0.03 && c.whole < 0.012, `el procesador se aparta ${JSON.stringify(c)}`)
})

test("la guía del filtro ve la gota, no lo que hay detrás de ella; un cristal plano sigue dejando ver lo de detrás", { skip }, async () => {
  const scene = room([...walls, { op: "mesh.sphere", name: "gota", radius: 0.3, at: [-0.5, -1.5, 0.8], smooth: 180 }, { op: "mesh.box", name: "luna", size: [0.6, 0.02, 0.6], at: [0.6, -1.5, 0.9] }, { op: "material.create", name: "vidrio", preset: "glass" }, { op: "material.assign", target: ["gota", "luna"], material: "vidrio" }, { op: "light.create", name: "l", type: "point", at: [0, -2, 2], power: 60 }])
  for (const f of [onCpu(scene, 16), await onGpu(scene, 16)]) {
    const of = (id: string) => { const all: number[] = []; for (let i = 0; i < N; i++) if (scene.objects[f.objId[i] - 1]?.id === id) all.push(i); return all }, drop = of("gota"), pane = of("luna")
    // Hacia el borde de la bola todo sale torcido; por el centro, casi recto
    const seen = drop.filter((i) => f.albedo[i * 3 + 1] / f.alpha[i] > 0.95), near = drop.filter((i) => f.depth[i] / f.alpha[i] < 3.2)
    assert.ok(drop.length > 60 && seen.length > drop.length * 0.8 && near.length > drop.length * 0.8, `${seen.length} blancos y ${near.length} cerca, de ${drop.length}`)
    const far = pane.filter((i) => f.depth[i] / f.alpha[i] > 3.5)
    assert.ok(pane.length > 40 && far.length > pane.length * 0.8, `por el cristal plano se ven ${far.length} de ${pane.length}`)
  }
})

test("un sitio que casi no da luz no gana a uno que sí, ni con la suerte a cero: la luz no se sale de lo que cabe en un número", { skip }, async () => {
  const { device: d, usage: U, mapRead } = gpu!, code = `${shaderSource()}
@group(0) @binding(20) var<storage, read_write> told: array<f32>;
@compute @workgroup_size(1) fn faint() {
  var s: Surf;
  s.color = vec3f(0.8);
  s.rough = 1.0;
  s.opacity = 1.0;
  s.ior = 1.5;
  let up = vec3f(0.0, 0.0, 1.0);
  var b = prepareBsdf(s, 1.0);
  var q = Spot(vec3f(0.0), up, up, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), up, vec3f(1.0));
  var a: Aim;
  tryOne(&a, &q, &b, up, 1.0, vec3f(told[0]), 0.0, 1.0, 0u);
  tryOne(&a, &q, &b, up, 1.0, vec3f(told[1]), 0.0, 1.0, 0u);
  let l = a.light / a.won * a.sum;
  told[2] = l.x;
  told[3] = a.won;
}`
  const pipe = await compile(gpu!, "prueba-brillos", code, "faint", "auto"), told = d.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }), back = d.createBuffer({ size: 16, usage: U.COPY_DST | U.MAP_READ })
  // Las tablas del material salen de una escena cualquiera
  const scene = room(walls), { uniforms, data } = encodeScene(scene, new Ground(scene)), S = d.createBuffer({ size: uniforms.byteLength, usage: U.UNIFORM | U.COPY_DST }), D = d.createBuffer({ size: Math.ceil(data.n / 4) * 16, usage: U.STORAGE | U.COPY_DST })
  d.queue.writeBuffer(S, 0, uniforms)
  d.queue.writeBuffer(D, 0, data.u.buffer, data.u.byteOffset, data.n * 4)
  d.queue.writeBuffer(told, 0, Float32Array.of(1, 1e-37, 0, 0))
  const enc = d.createCommandEncoder(), p = enc.beginComputePass()
  p.setPipeline(pipe)
  p.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: S } }, { binding: 5, resource: { buffer: D } }, { binding: 20, resource: { buffer: told } }] }))
  p.dispatchWorkgroups(1)
  p.end()
  enc.copyBufferToBuffer(told, 0, back, 0, 16)
  d.queue.submit([enc.finish()])
  await back.mapAsync(mapRead)
  const [, , light, won] = new Float32Array(back.getMappedRange().slice(0))
  assert.ok(won > 1e-3 && light > 0.1 && light < 1, `gana ${won}, y la luz es ${light}`)
  assert.equal(gpu!.error, null)
})

test("una cuenta que da infinito o NaN se nota en el sombreador, y no llega a la imagen", { skip }, async () => {
  const { device: d, usage: U, mapRead } = gpu!, pipe = await compile(gpu!, "prueba-finito", `${shaderSource()}
@group(0) @binding(20) var<storage, read_write> told: array<f32>;
@compute @workgroup_size(1) fn whole() {
  for (var i = 0u; i < 5u; i++) {
    let x = told[i] * told[5] + told[6];
    told[8u + i] = select(0.0, 1.0, finite(x));
    if (!finite(x - told[i])) { told[8u + i] += 2.0; }
  }
}`, "whole", "auto"), told = d.createBuffer({ size: 64, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }), back = d.createBuffer({ size: 64, usage: U.COPY_DST | U.MAP_READ })
  d.queue.writeBuffer(told, 0, Float32Array.of(1, Infinity, -Infinity, NaN, 1e37, 1, 0))
  const enc = d.createCommandEncoder(), p = enc.beginComputePass()
  p.setPipeline(pipe)
  p.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 20, resource: { buffer: told } }] }))
  p.dispatchWorkgroups(1)
  p.end()
  enc.copyBufferToBuffer(told, 0, back, 0, 64)
  d.queue.submit([enc.finish()])
  await back.mapAsync(mapRead)
  // Uno: es un número. Dos: al restarle lo que era (infinito menos infinito) ya no lo es
  assert.deepEqual([...new Float32Array(back.getMappedRange().slice(0)).slice(8, 13)], [1, 2, 2, 2, 1])
})

/** Un cubo sobre un suelo blanco, con el cielo encima: `glow`, lo que brilla el cubo; `sky`, la fuerza del cielo. */
function lit(glow: number, sky: number): PackedScene {
  const s = room([{ op: "scene.environment", preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff" }, { op: "scene.set", background: "environment" }, { op: "material.create", name: "suelo", color: "#cccccc", roughness: 1, specular: 0 },
    { op: "material.create", name: "tela", color: "#000000", specular: 0, emissive: "#ffffff", emissiveStrength: glow }, { op: "mesh.box", name: "suelo", size: [4, 4, 0.1] }, { op: "material.assign", target: "suelo", material: "suelo" }, { op: "mesh.box", name: "cubo", size: 1, at: [0, 0, 0.6] },
    { op: "material.assign", target: "cubo", material: "tela" }, { op: "camera.create", name: "c", at: [0, -4, 2], lookAt: [0, 0, 0.4] }], { camera: "c" } as any)
  const k = open.at(-1)!, st = { ...k.doc.state, scene: { ...k.doc.state.scene, floor: "none" as const, environment: { ...k.doc.state.scene.environment, strength: sky } } }
  return { ...packScene(st, { width: W, height: H, worth: 100, camera: "c" } as any).scene, clamp: Infinity }
}
const mean = (f: Film): number => { let s = 0; for (let i = 0; i < N * 3; i++) s += f.colorA[i] + f.colorB[i]; return s / (N * 3 * 200) }
test("lo que brilla menos que el cielo no es una lámpara, y alumbra lo mismo", { skip }, async () => {
  const dim = lit(0.3, 1), bare = lit(0, 1), dark = lit(0.3, 0), bright = lit(3, 1)
  assert.ok(!dim.glow && dim.objects.some((o) => o.faint), "una pizca de luz bajo el cielo no va a la lista"), assert.ok(dark.glow && bright.glow, "a oscuras, o si brilla más que el cielo, sí")
  // La luz se suma: con el cielo y la pizca, menos solo el cielo, queda lo que da la pizca a oscuras, donde sí se le apunta
  for (const trace of [onCpu, onGpu]) {
    const [a, b, c] = [mean(await trace(dim, 200)), mean(await trace(bare, 200)), mean(await trace(dark, 200))]
    assert.ok(Math.abs(a - b - c) < 0.04 * c, `${a - b} ${c}`)
  }
})
