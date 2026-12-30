// La luz guardada en las piezas (render { bake }) y la cámara que mira a todas partes (render { panorama }).
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readEXR } from "../src/io/exr.ts"
import { readImage } from "../src/io/image.ts"
import { layoutOf, texelsOf } from "../src/render/lightmap.ts"
import { TEXEL } from "../src/render/types.ts"

const gpu = await openGpu()
after(() => closeGpu())
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "luz-")))
const must = (r: any): any => { assert.equal(r.ok ?? r.status === "done", true, JSON.stringify(r.error ?? r)); return r }
const light = (file: string): { w: number; at: (x: number, y: number) => number[] } => { const e: any = readEXR(readFileSync(file), file), [r, g, b] = ["R", "G", "B"].map((n) => e.channels.find((c: any) => c.name === n).data); return { w: e.width, at: (x, y) => [r, g, b].map((c) => c[y * e.width + x]) } }
const both = (name: string, f: (device: "cpu" | "gpu") => Promise<void>): void => { test(`${name} (procesador)`, () => f("cpu")); test(`${name} (tarjeta)`, { skip: gpu ? false : gpuUnavailableReason() }, () => f("gpu")) }
/** Los píxeles de una pieza que caen en su superficie, con su sitio en el mundo y su normal. */
const spots = (k: any, map: any, id: string, size: number): { x: number; y: number; p: number[]; n: number[] }[] => {
  const s = map.objects[id], side = Math.round(s.scale * size), layout = { size, pages: 1, density: 1, seats: [{ id, page: 0, x: Math.round(s.offset[0] * size), y: Math.round(s.offset[1] * size), side }] }, { spreads } = layoutOf(k.doc.state, [k.doc.state.objects.get(id)], size, 1), T = texelsOf(layout, spreads, 0, 0, 0, size, size), out = []
  for (let i = 0; i < size * size; i++) if (T[i * TEXEL + 6] || T[i * TEXEL + 7] || T[i * TEXEL + 8]) out.push({ x: i % size, y: Math.floor(i / size), p: [...T.subarray(i * TEXEL, i * TEXEL + 3)], n: [...T.subarray(i * TEXEL + 3, i * TEXEL + 6)] })
  return out
}

both("al sol, un tablero recibe lo que dice la cuenta, sea del color que sea; y a la sombra, nada", async (device) => {
  const k = fresh(), power = 3
  must(k.do({ ops: [{ op: "material.create", name: "negro", color: "#101010", metallic: 1, roughness: 0.2 }, { op: "mesh.plane", name: "tablero", size: [1, 1], material: "negro" }, { op: "mesh.box", name: "tapa", size: [0.3, 0.3, 0.02], at: [0, 0, 0.2] }, { op: "light.create", name: "sol", type: "sun", azimuth: 0, elevation: 90, lookAt: [0, 0, 0], power, angle: 0.5 }, { op: "scene.environment", preset: "studio", strength: 0 }, { op: "scene.set", floor: "none" }] }))
  const r = must(await k.render({ bake: { objects: ["tablero"], size: 256 }, samples: device === "cpu" ? 16 : 128, device, denoise: false, file: "l.exr" })), L = light(r.files[0]), map = JSON.parse(readFileSync(r.map, "utf8"))
  let lit = 0, dark = 0
  for (const { x, y, p } of spots(k, map, "tablero", 256)) {
    const inside = Math.max(Math.abs(p[0]), Math.abs(p[1])), v = L.at(x, y)
    if (inside > 0.17 && inside < 0.48) { lit++; for (const c of v) assert.ok(Math.abs(c - power / Math.PI) < 0.02, `al sol, en ${p}: ${v}`) }
    if (inside < 0.13) { dark++; assert.ok(Math.max(...v) < 0.02, `a la sombra, en ${p}: ${v}`) }
  }
  assert.ok(lit > 2000 && dark > 200, `${lit} ${dark}`)
  await k.close()
})

test("los grupos suman la luz entera, y cada uno lleva solo la suya", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const k = fresh()
  must(k.do({ script: 'const rojo = material.create("rojo", { color: "#d03020" }), luz = material.create("luz", { color: "#ffffff", emissive: "#40a0ff", emissiveStrength: 8 })\nmesh.box("suelo", { size: [1.4, 1.4, 0.05], at: [0, 0, -0.025] })\nmesh.box("pared", { size: [1.4, 0.05, 0.8], at: [0, 0.7, 0.4], material: rojo })\nmesh.sphere("farol", { radius: 0.06, at: [0.3, 0, 0.2], material: luz })\nlight.create("sol", { type: "sun", azimuth: -40, elevation: 45, level: 1, angle: 3 })\nscene.environment({ preset: "studio", strength: 0.4 })\nscene.set({ floor: "none" })' }))
  const how = { objects: ["suelo", "pared"], size: 256 }, one = must(await k.render({ bake: how, samples: 1500, denoise: false, file: "todo.exr" })), apart = must(await k.render({ bake: { ...how, groups: { sol: ["sol"], farol: ["farol"] } }, samples: 1500, denoise: false, file: "partes.exr" }))
  assert.deepEqual([one.files.length, apart.files.length, apart.info.groups], [1, 3, ["resto", "sol", "farol"]])
  const W = light(one.files[0]), P = apart.files.map(light), map = JSON.parse(readFileSync(one.map, "utf8")), total = [0, 0, 0], parts = [0, 0, 0], own = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  let n = 0
  for (const { x, y, n: up } of spots(k, map, "suelo", 256)) { if (up[2] < 0.9) continue; n++; W.at(x, y).forEach((v, c) => (total[c] += v)); P.forEach((p, g) => p.at(x, y).forEach((v, c) => { parts[c] += v; own[g][c] += v })) }
  total.forEach((v, c) => assert.ok(Math.abs(parts[c] / v - 1) < 0.03, `${total} ${parts}`))
  // El farol es azul; al sol, el suelo se tiñe del rojo de la pared
  assert.ok(own[2][2] > 2 * own[2][0] && own[1][0] > own[1][2] && n > 3000, JSON.stringify(own))
  await k.close()
})

both("lo que se guarda es lo que se ve en la foto", async (device) => {
  // Todo blanco y mate, sin brillo: la foto desde arriba es la luz tal cual
  const k = fresh()
  must(k.do({ script: 'const b = material.create("b", { color: "#ffffff", roughness: 1, specular: 0 }), c = material.create("c", { color: "#4060d0", roughness: 1, specular: 0 })\nmesh.plane("suelo", { size: [1, 1], material: b })\nmesh.box("cubo", { size: [0.3, 0.3, 0.3], at: [0.12, 0.05, 0.15], rotate: [0, 0, 20], material: c })\nlight.create("panel", { type: "area", at: [-0.8, -0.4, 1], lookAt: [0, 0, 0], size: [0.5, 0.5], level: 1 })\nscene.environment({ preset: "studio", strength: 0.3 })\nscene.set({ floor: "none" })\ncamera.create("arriba", { at: [0, 0, 2], lookAt: [0, 0, 0], ortho: 1 })' }))
  const samples = device === "cpu" ? 200 : 2000, r = must(await k.render({ bake: { objects: ["suelo"], size: 256 }, samples, device, denoise: false, file: "l.exr" })), f = must(await k.render({ camera: "arriba", aspect: "1:1", width: 200, samples, device, denoise: false, exposure: 0, wait: true, file: "foto.exr" }))
  const L = light(r.files[0]), F = light(f.file), map = JSON.parse(readFileSync(r.map, "utf8")), { eye } = { eye: k.ask({ what: "seen" }) }
  void eye
  // Por casillas de cinco por cinco centímetros, lejos del cubo y del borde
  const A = new Float64Array(400), nA = new Float64Array(400), B = new Float64Array(400), nB = new Float64Array(400), cell = (x: number, y: number): number => Math.floor((y + 0.5) * 20) * 20 + Math.floor((x + 0.5) * 20)
  for (const { x, y, p } of spots(k, map, "suelo", 256)) if (Math.max(Math.abs(p[0]), Math.abs(p[1])) < 0.5) (A[cell(p[0], p[1])] += L.at(x, y)[1]), nA[cell(p[0], p[1])]++
  // La cámara mira hacia abajo: a la derecha +X y arriba +Y, o al revés las dos
  const turned = [1, -1].map((s) => { B.fill(0); nB.fill(0); for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) { const c = cell((s * (x + 0.5 - 100)) / 200, (-s * (y + 0.5 - 100)) / 200); B[c] += F.at(x, y)[1]; nB[c]++ } let off = 0, n = 0; for (let c = 0; c < 400; c++) { const X = (c % 20) / 20 - 0.475, Y = Math.floor(c / 20) / 20 - 0.475; if (Math.hypot(X - 0.12, Y - 0.05) < 0.3 || Math.max(Math.abs(X), Math.abs(Y)) > 0.44 || !nA[c]) continue; off += Math.abs(A[c] / nA[c] / (B[c] / nB[c]) - 1); n++ } return off / n })
  assert.ok(Math.min(...turned) < 0.02, `${turned}`)
  await k.close()
})

both("la cámara que mira a todas partes: cada cosa a su lado, y sin costura", async (device) => {
  const k = fresh(), colors: Record<string, string> = { delante: "#ff0000", derecha: "#00ff00", detras: "#0000ff", izquierda: "#ffff00", arriba: "#ff00ff", abajo: "#00ffff" }, at: Record<string, number[]> = { delante: [0, 3, 0], derecha: [3, 0, 0], detras: [0, -3, 0], izquierda: [-3, 0, 0], arriba: [0, 0, 3], abajo: [0, 0, -3] }
  must(k.do({ ops: [...Object.entries(colors).flatMap(([n, c]) => [{ op: "material.create", name: n, color: "#000000", emissive: c, emissiveStrength: 1, specular: 0 }, { op: "mesh.sphere", name: `bola-${n}`, radius: 0.8, at: at[n], material: n }]), { op: "camera.create", name: "ojo", at: [0, 0, 0], lookAt: [0, 5, 0] }, { op: "scene.environment", preset: "studio", strength: 0 }, { op: "scene.set", floor: "none" }] }))
  const r = must(await k.render({ panorama: true, camera: "ojo", width: 400, samples: 16, device, exposure: 0, tone: "neutral", wait: true, file: "v.png" })), i = readImage(readFileSync(r.file), "v")
  assert.deepEqual([i.width, i.height], [400, 200])
  const see = (x: number, y: number): string => [0, 1, 2].map((c) => (Number(i.data[(y * 400 + x) * i.channels + c]) > 120 ? "1" : "0")).join("")
  assert.deepEqual([see(200, 100), see(300, 100), see(2, 100), see(397, 100), see(100, 100), see(200, 3), see(20, 3), see(200, 196)], ["100", "010", "001", "001", "110", "101", "101", "011"])
  await assert.rejects(k.render({ panorama: true, aspect: "1:1" }), /el doble de ancha/)
  await k.close()
})

test("el reparto: ninguna pieza pisa a otra, a la misma densidad, y lo mal pedido se dice", async () => {
  const k = fresh()
  must(k.do({ script: 'for (const i of range(30)) mesh.box("c", { size: [0.1 + 0.05 * (i % 5), 0.2, 0.1], at: [i * 0.4, 0, 0] })\nmesh.sphere("b", { radius: 0.5, at: [0, 3, 0] })' }))
  const list = [...k.doc.state.objects.values()], { layout, spreads } = layoutOf(k.doc.state, list as any, 2048, 1)
  assert.equal(layout.pages, 1)
  for (const [i, a] of layout.seats.entries()) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.side <= 2048 && a.y + a.side <= 2048 && Math.floor(a.x / 1024) === Math.floor((a.x + a.side - 1) / 1024))
    for (const b of layout.seats.slice(i + 1)) assert.ok(a.page !== b.page || a.x + a.side + 4 <= b.x || b.x + b.side + 4 <= a.x || a.y + a.side + 4 <= b.y || b.y + b.side + 4 <= a.y || Math.floor(a.x / 1024) !== Math.floor(b.x / 1024) || Math.floor(a.y / 1024) !== Math.floor(b.y / 1024), `${a.id} y ${b.id}`)
    const s = spreads.get(a.id)!, d = a.side * Math.sqrt(s.used / s.area)
    assert.ok(a.side === 1024 || Math.abs(d / layout.density - 1) < 0.12, `${a.id}: ${d} de ${layout.density}`)
  }
  // Una mata, toda bordes, no se queda con la hoja; y a una pieza se le puede dar más detalle que a las demás
  must(k.do({ script: 'const h = mesh.build("hojita", { rows: [[[0, 0, 0], [0.004, 0, 0]], [[0, 0.02, 0], [0.004, 0.02, 0]]] })\nconst m = range(1200).map((i) => object.duplicate(h, { move: [(i % 40) * 0.01, 5 + floor(i / 40) * 0.03, 0] }))\nobject.join([h, ...m], { name: "mata" })' }))
  const wide = [...k.doc.state.objects.values()], share = (weight?: (id: string) => number): Map<string, number> => new Map(layoutOf(k.doc.state, wide as any, 2048, 1, undefined, weight).layout.seats.map((s) => [s.id, s.side])), as = share(), more = share((id) => (id === "c" ? 3 : 1))
  assert.ok(as.get("mata")! < 700, `la mata, ${as.get("mata")}`), assert.ok(more.get("c")! / more.get("c.2")! > 2.3)
  await assert.rejects(k.render({ bake: { detail: { c: 0 } } }), /1 es como las demás/)
  await assert.rejects(k.render({ bake: { size: 300 } }), /256, 512/)
  await assert.rejects(k.render({ bake: { sise: 512 } }), /no tiene "sise"/)
  await assert.rejects(k.render({ bake: true, camera: "x" }), /no es una foto/)
  await assert.rejects(fresh().render({ bake: true }), /ninguna pieza/)
  await k.close()
})

test("lo que se exporta sin texturas lleva también el UV de su luz guardada, si se pide", async () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "mesh.box", name: "lisa", size: [0.4, 0.3, 0.2] }] }))
  const uvs = async (extra: object): Promise<number[] | null> => {
    const r = must(await k.io({ action: "export", file: "lisa.gltf", ...extra } as any)), g = JSON.parse(readFileSync(r.file, "utf8")), at = g.meshes[0].primitives[0].attributes.TEXCOORD_0
    if (at === undefined) return null
    const a = g.accessors[at], v = g.bufferViews[a.bufferView], bin = readFileSync(join(dirname(r.file), decodeURIComponent(g.buffers[0].uri)))
    return Array.from({ length: a.count * 2 }, (_, i) => bin.readFloatLE((v.byteOffset ?? 0) + (a.byteOffset ?? 0) + i * 4))
  }
  assert.equal(await uvs({}), null)
  const got = (await uvs({ uv: true }))!, o = k.doc.state.objects.get("lisa")!, { spreads } = layoutOf(k.doc.state, [o] as any, 512, 1), own = [...spreads.get("lisa")!.uv]
  const corners = (list: number[]): Set<string> => new Set(Array.from({ length: list.length / 2 }, (_, i) => `${list[i * 2].toFixed(4)} ${list[i * 2 + 1].toFixed(4)}`))
  assert.deepEqual([...corners(got)].sort(), [...corners(own)].sort())
  await assert.rejects(async () => k.io({ action: "export", file: "lisa.fbx", uv: true } as any), /glb y gltf/)
})
