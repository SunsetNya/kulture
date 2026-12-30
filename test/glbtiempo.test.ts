// El GLB lleva la escena en movimiento: cada pieza, cada hueso, cada gesto, las cámaras, las luces y los materiales, en cada instante
// donde los pone el motor. Lo comprueba un reproductor hecho aparte (ayuda-glb.ts), como lo haría otro programa.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, isShown, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4 } from "../src/math/vec.ts"
import { shoot } from "../src/io/glb-time.ts"
import { LUMENS } from "../src/core/scene.ts"
import { farthest, glbPlayer } from "./ayuda-glb.ts"

const open: Kulture[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const fresh = () => {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-glbt-")))
  const k = new Kulture(roots.at(-1)!)
  open.push(k)
  return k
}
const run = (k: Kulture, ...ops: object[]) => {
  const r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const pack = async (k: Kulture, more: object = {}) => (await k.io({ action: "export", format: "glb", file: "x.glb", ...more } as any)) as any
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} y ${b}`)
/** Lo más que se separa una pieza del archivo de donde la pone el motor. */
function off(k: Kulture, g: ReturnType<typeof glbPlayer>, id: string, t: number): number {
  const s = stateAtTime(k.doc.state, t), o = s.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(s, o), want = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v)))
  return farthest(want, g.points(id, g.anim("escena"), t))
}

test("cada pieza va por donde la lleva el motor: grupos, espejos, huesos, gestos y lo que salta o aparece", async () => {
  const k = fresh()
  run(k,
    { op: "object.empty", name: "carro", at: [1, 0, 0] }, { op: "mesh.box", name: "caja", size: [0.4, 0.3, 0.2], at: [1.2, 0, 0.5] }, { op: "object.parent", target: "caja", parent: "carro" }, { op: "anim.tween", target: "carro", move: [2, 1, 0], turn: 270, end: 3, ease: "linear" }, { op: "anim.tween", target: "caja", turn: 90, axis: "x", start: 1, end: 2 },
    { op: "mesh.box", name: "espejo", size: [0.2, 0.3, 0.6], at: [-1, 0, 0.3] }, { op: "mesh.transform", target: "espejo", faces: "right", scale: [1, 0.3, 0.5] }, { op: "object.transform", target: "espejo", scale: [-1.5, 1, 1], rotate: [10, 20, 30] }, { op: "anim.tween", target: "espejo", move: [0, 0, 1], turn: 120, axis: "y", end: 2.5 },
    { op: "mesh.box", name: "salta", size: 0.3, at: [0, 2, 0.15] }, { op: "anim.tween", target: "salta", to: [2, 2, 0.15], start: 1.234, end: 1.234 },
    { op: "mesh.box", name: "luego", size: 0.4, at: [0, -2, 0.2] }, { op: "object.set", target: "luego", visible: false }, { op: "anim.tween", target: "luego", visible: true, start: 1.61, end: 1.61 },
    { op: "mesh.box", name: "nunca", size: 0.4, at: [0, -4, 0.2] }, { op: "object.set", target: "nunca", visible: false },
    { op: "mesh.sphere", name: "cara", radius: 0.3, segments: 8, rings: 6, at: [0, -3, 1] }, { op: "morph.make", target: "cara", morph: "ancha", weight: 0, ops: [{ op: "mesh.transform", faces: "all", scale: [1.5, 1, 1] }] }, { op: "anim.tween", target: "cara", morph: { ancha: 1 }, start: 0.5, end: 2 },
    { op: "rig.create", name: "brazo", bones: [{ name: "a", parent: null, head: [0, 3, 0], tail: [0, 3, 1] }, { name: "b", parent: "a", head: [0, 3, 1], tail: [0, 3, 2] }] }, { op: "mesh.box", name: "palo", size: [0.1, 0.1, 2], at: [0, 3, 1], segments: [1, 1, 8] }, { op: "rig.bind", target: "palo", rig: "brazo", volume: false },
    { op: "anim.pose", target: "brazo", bones: { b: { rotate: [0, 60, 0] } }, start: 0, end: 1.5 }, { op: "anim.tween", target: "brazo", move: [0, 1, 0], start: 1, end: 3 })
  const r = await pack(k), g = glbPlayer(r.file)
  assert.deepEqual(r.scene, { animation: "escena", seconds: 3, fps: 30 })
  assert.equal(r.objects, 6, "lo que aparece después va, lo que no se ve nunca no")
  assert.deepEqual(g.gltf.animations.map((a: any) => a.name), ["escena"])
  for (const f of [0, 13, 31, 48, 61, 90]) for (const id of ["caja", "espejo", "cara", "palo", "salta"]) {
    const e = off(k, g, id, f / 30)
    assert.ok(e < 3e-4, `${id} en ${f / 30}: ${e}`)
  }
  // El salto cae en su instante, no se reparte entre dos fotogramas
  const at = (t: number) => g.at("salta", g.anim("escena"), t)[0]
  assert.deepEqual([at(1.232), at(1.236)].map((x) => Math.round(x * 100) / 100), [0, 2])
  // Lo escondido no ocupa nada hasta que aparece, tampoco sin darle a reproducir
  const tall = (t: number | null) => { const z = g.points("luego", t === null ? null : g.anim("escena"), t ?? 0).map((p) => p[2]); return Math.max(...z) - Math.min(...z) }
  assert.deepEqual([tall(null), tall(1.6), Math.round(tall(1.62) * 1e4) / 1e4], [0, 0, 0.4])
  // Lo que gira 270° seguidos va en claves de 20° como mucho: hay quien mezcla los cuaterniones en línea recta
  const turn = g.gltf.animations[0].channels.find((c: any) => c.target.node === g.find("carro") && c.target.path === "rotation"), keys = g.nums(g.gltf.animations[0].samplers[turn.sampler].input).length
  assert.ok(keys >= 14 && keys <= 24, `${keys} claves`)
  // Lo que no cambia no lleva claves
  assert.ok(!g.gltf.animations[0].channels.some((c: any) => c.target.node === g.find("carro") && c.target.path === "scale"))
})

test("cámaras y luces miran a donde miraban, con su lente y su fuerza, y los materiales se encienden", async () => {
  const k = fresh()
  run(k,
    { op: "mesh.box", name: "mesa", size: 1, at: [0, 0, 0.5] }, { op: "material.create", name: "led", color: "#202020", opacity: 1 }, { op: "material.assign", target: "mesa", material: "led" }, { op: "anim.tween", material: "led", emissive: "#ff0000", emissiveStrength: 4, opacity: 0.5, start: 0, end: 2, ease: "linear" },
    { op: "camera.create", name: "plano", at: [0, 0, 10], lookAt: [0, 0, 0], ortho: 6 }, { op: "camera.create", name: "ojo", at: [0, -8, 2], lookAt: [0, 0, 1], lens: 35, active: true }, { op: "anim.tween", target: "ojo", lens: 85, move: [1, 0, 0], end: 2, ease: "linear" },
    { op: "light.create", name: "foco", type: "spot", at: [2, -2, 3], lookAt: [0, 0, 0], power: 200, angle: 50, blend: 0.4 }, { op: "anim.tween", target: "foco", power: 20, end: 2, ease: "linear" }, { op: "light.create", name: "panel", type: "area", at: [-2, -2, 3], lookAt: [0, 0, 0], power: 100, size: [1, 2] }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [1, 0, 0], power: 3 })
  const plain = await pack(k)
  assert.equal(plain.lights, undefined)
  assert.match(plain.note, /Las 3 luces no van.*lights: true/)
  const r = await pack(k, { lights: true }), g = glbPlayer(r.file), lamps = g.gltf.extensions.KHR_lights_punctual.lights
  assert.deepEqual([r.cameras, r.lights, r.note], [2, 3, undefined])
  assert.equal(g.gltf.cameras[0].name, "ojo", "la de la escena, la primera")
  const escena = g.anim("escena"), facing = (id: string, t: number) => {
    const s = stateAtTime(k.doc.state, t), W = worldMatrix(s, s.objects.get(id)!)
    for (const [v, mine] of [[[0, 0, -1], g.dir(id, [0, 0, -1], escena, t)], [[0, 1, 0], g.dir(id, [0, 1, 0], escena, t)]] as [Vec3, Vec3][]) m4.dir(W, v).forEach((x, i) => near(mine[i], x, 1e-4, `${id} en ${t}`))
    m4.point(W, [0, 0, 0]).forEach((x, i) => near(g.at(id, escena, t)[i], x, 1e-4, `${id} en ${t}`))
  }
  for (const id of ["ojo", "plano", "foco", "panel", "sol"]) {
    for (const t of [0, 1, 2]) facing(id, t)
    const W = worldMatrix(k.doc.state, k.doc.state.objects.get(id)!)
    g.dir(id, [0, 0, -1]).forEach((x, i) => near(x, m4.dir(W, [0, 0, -1])[i], 1e-5, `${id} sin darle a reproducir`))
  }
  const wide = (mm: number) => 2 * Math.atan(18 / mm / k.doc.state.scene.aspect)
  near(g.gltf.cameras[0].perspective.yfov, wide(35), 1e-9)
  near(g.pointed("/cameras/0/perspective/yfov", escena, 2)![0], wide(85), 1e-6)
  assert.deepEqual([g.gltf.cameras[1].orthographic.xmag, g.gltf.cameras[1].orthographic.ymag], [3, 2.25])
  const by = Object.fromEntries(lamps.map((l: any) => [l.name, l]))
  assert.deepEqual(lamps.map((l: any) => l.type), ["spot", "spot", "directional"])
  near(by.foco.intensity, (200 / (4 * Math.PI)) * LUMENS, 1e-6)
  near((by.foco.spot.outerConeAngle * 360) / Math.PI, 50, 1e-9), near(by.foco.spot.innerConeAngle / by.foco.spot.outerConeAngle, 0.6, 1e-9)
  near(by.panel.intensity, (100 / Math.PI) * LUMENS, 1e-6), near(by.sol.intensity, 3 * LUMENS, 1e-6)
  near(g.pointed("/extensions/KHR_lights_punctual/lights/0/intensity", escena, 1)![0], (110 / (4 * Math.PI)) * LUMENS, 0.5)
  const led = g.gltf.materials.findIndex((m: any) => m.name === "led")
  near(g.gltf.materials[led].extensions.KHR_materials_emissive_strength.emissiveStrength, 0, 0)
  near(g.pointed(`/materials/${led}/extensions/KHR_materials_emissive_strength/emissiveStrength`, escena, 1)![0], 2, 2e-3)
  near(g.pointed(`/materials/${led}/emissiveFactor`, escena, 2)![0], 1, 1e-6)
  near(g.pointed(`/materials/${led}/pbrMetallicRoughness/baseColorFactor`, escena, 1)![3], 0.75, 2e-3)
  assert.equal(g.gltf.materials[led].alphaMode, "BLEND")
  assert.ok(["KHR_animation_pointer", "KHR_lights_punctual", "KHR_materials_emissive_strength"].every((e) => g.gltf.extensionsUsed.includes(e)))
  // Una luz que se pide por su nombre va, aunque no se pidan las luces
  assert.equal((await pack(k, { objects: ["mesa", "foco"] })).lights, 1)
})

test("lo que cuelga de una cámara va con ella, y ella sigue mirando a su sitio", async () => {
  const k = fresh()
  run(k, { op: "camera.create", name: "ojo", at: [0, -4, 2], lookAt: [0, 0, 1] }, { op: "mesh.box", name: "visor", size: 0.2, at: [0, -3.5, 2] }, { op: "object.parent", target: "visor", parent: "ojo" }, { op: "anim.tween", target: "ojo", move: [2, 0, 0], end: 1 })
  const g = glbPlayer((await pack(k)).file), escena = g.anim("escena")
  for (const t of [0, 0.5, 1]) {
    assert.ok(off(k, g, "visor", t) < 1e-4)
    const s = stateAtTime(k.doc.state, t), W = worldMatrix(s, s.objects.get("ojo")!)
    g.dir("ojo.mira", [0, 0, -1], escena, t).forEach((x, i) => near(x, m4.dir(W, [0, 0, -1])[i], 1e-4))
  }
  assert.equal(g.gltf.nodes[g.find("ojo.mira")].camera, 0)
})

test("las animaciones de un esqueleto van sueltas detrás de la escena, sin las que hizo una orden para sí", async () => {
  const k = fresh(), bones = [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 1] }, { name: "b", parent: "a", head: [0, 0, 1], tail: [0, 0, 2] }]
  run(k, { op: "rig.create", name: "brazo", bones }, { op: "mesh.box", name: "palo", size: [0.1, 0.1, 2], at: [0, 0, 1], segments: [1, 1, 8] }, { op: "rig.bind", target: "palo", rig: "brazo", volume: false },
    { op: "anim.create", target: "brazo", name: "saludo", duration: 1, loop: false }, { op: "anim.key", target: "brazo", clip: "saludo", time: 0 }, { op: "rig.pose", target: "brazo", bones: { b: { rotate: [0, 90, 0] } } }, { op: "anim.key", target: "brazo", clip: "saludo", time: 1 }, { op: "rig.pose", target: "brazo", reset: true })
  const alone = await pack(k), a = glbPlayer(alone.file)
  assert.equal(alone.scene, undefined, "una sola animación que suena sola no es una escena")
  assert.deepEqual(a.gltf.animations.map((x: any) => x.name), ["saludo"])
  run(k, { op: "anim.play", target: "brazo", clip: "saludo", start: 2 })
  const r = await pack(k, { fps: 60 }), g = glbPlayer(r.file)
  assert.deepEqual(g.gltf.animations.map((x: any) => x.name), ["escena", "saludo"])
  assert.deepEqual(r.scene, { animation: "escena", seconds: 3, fps: 60 })
  for (const t of [1, 2.5, 3]) assert.ok(off(k, g, "palo", t) < 2e-4)
  assert.ok(farthest(g.points("palo", g.anim("saludo"), 1), g.points("palo", g.anim("escena"), 3)) < 1e-4, "la suelta empieza en su segundo 0")
  assert.throws(() => k.io({ action: "export", format: "glb", fps: 0 } as any), /de 1 a 120/)
  assert.throws(() => k.io({ action: "export", format: "glb", lights: "sí" } as any), /true o false/)
})

test("solo se guardan las claves que hacen falta, y mezclándolas sale lo mismo", () => {
  const line = { target: { node: 0, path: "translation" }, type: "VEC3" as const, size: 3, how: "line" as const, tol: 1e-4, still: [0, 0, 0] }
  // Quieto un segundo, uno en línea recta, y quieto otra vez
  const x = (t: number) => Math.min(1, Math.max(0, t - 1)), a = shoot((t) => t, 3, 30, [{ tracks: [line], read: (t) => [x(t), 0, 0] }])
  assert.equal(a.shots.length, 1)
  assert.deepEqual([...a.shots[0].times].map((t) => Math.round(t * 100) / 100), [0, 1, 2, 3])
  // Una curva: las justas para no apartarse más de lo dicho
  const wave = shoot((t) => t, 2, 60, [{ tracks: [{ ...line, tol: 1e-3 }], read: (t) => [Math.sin(t), 0, 0] }]).shots[0], mid = (t: number) => { const i = wave.times.findLastIndex((v) => v <= t), u = (t - wave.times[i]) / (wave.times[i + 1] - wave.times[i]); return wave.values[i * 3] + (wave.values[i * 3 + 3] - wave.values[i * 3]) * u }
  assert.ok(wave.times.length < 30, `${wave.times.length}`)
  for (let f = 0; f < 120; f++) near(mid(f / 60), Math.sin(f / 60), 1.01e-3, `en ${f}`)
  // Lo que no se aparta de como está no lleva nada, y una escena larguísima va con menos fotogramas
  assert.equal(shoot((t) => t, 3, 30, [{ tracks: [line], read: () => [0, 5e-5, 0] }]).shots.length, 0)
  const many = Array.from({ length: 4000 }, () => line), big = shoot((t) => t, 100, 30, [{ tracks: many, read: (t) => new Float64Array(12_000).fill(t) }])
  assert.equal(big.fps, 10)
})
