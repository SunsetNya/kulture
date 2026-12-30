// glTF entero: abrir lo comprimido (Draco, meshopt), comprimir al escribir, .gltf con sus archivos al lado, varios juegos de UV y de color, y acabados entre los que elegir.
// Los de test/datos los ha escrito Blender: la misma dona rota y el mismo cubo, sin comprimir y comprimidos de todas las maneras que sabe.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { undraco } from "../src/io/draco.ts"
import { pressed } from "../src/io/draco-out.ts"
import { readImage } from "../src/io/image.ts"
import { encodePNG } from "../src/look/png.ts"
import { packedTriangles, packedVertices, unpacked } from "../src/io/meshopt.ts"
import { m4 } from "../src/math/vec.ts"
import { byCorner } from "../src/mesh/sheets.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-gltf-")), folder = join(root, "proyectos"), data = join(import.meta.dirname, "datos")
mkdirSync(folder, { recursive: true })
for (const f of readdirSync(data)) if (f.startsWith("mini")) copyFileSync(join(data, f), join(folder, f))
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const bring = (file: string, more: object = {}): any => { const k = fresh(), r = go(k, { op: "object.import", file, name: "v", ...more }); return { k, r: r.results[0], warnings: r.warnings ?? [], objs: [...k.doc.state.objects.values()].filter((o: any) => o.mesh) as Obj[] } }
const jsonOf = (file: string): any => { const b = readFileSync(join(folder, file)); return file.endsWith(".gltf") ? JSON.parse(b.toString()) : JSON.parse(b.toString("utf8", 20, 20 + b.readUInt32LE(12))) }

/** Cada esquina: dónde está y qué lleva. Con esquinas y no con vértices se ve si las costuras están donde deben. */
type Spot = { p: number[]; n: number[]; uv: number[]; two: number[]; c: number[] }
function spots(k: any, o: Obj): Spot[] {
  const m = evaluatedMesh(o), W = worldMatrix(k.doc.state, o), sheets = Object.values(o.sheets?.of ?? {}), color = sheets.find((s) => s.wide === 4), two = sheets.find((s) => s.wide === 2), C = color && byCorner(color, m.FV), U = two && byCorner(two, m.FV)
  return Array.from({ length: m.nf }, (_, f) => Array.from({ length: m.faceSize(f) }, (_, i): Spot => { const c = m.FO[f] + i; return { p: m4.point(W, m.vert(m.FV[c])), n: m.faceNormal(f), uv: o.uv ? [o.uv.data[c * 2], o.uv.data[c * 2 + 1]] : [], two: U ? [U[c * 2], U[c * 2 + 1]] : [], c: C ? Array.from(C.subarray(c * 4, c * 4 + 4)) : [] } })).flat()
}
const off = (a: number[], b: number[]): number => (a.length !== b.length ? Infinity : a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0))
/** Lo más que se aparta una esquina de la suya, que es la del mismo sitio en una cara que mira igual y lleva las UV más parecidas. */
function apart(A: Spot[], B: Spot[]): Record<string, number> {
  const out = { p: 0, uv: 0, two: 0, c: 0 }
  assert.equal(A.length, B.length)
  for (const a of A) {
    const near = B.filter((b) => off(a.p, b.p) < 5e-3 && off(a.n, b.n) < 0.05).sort((x, y) => off(a.uv, x.uv) - off(a.uv, y.uv))[0]
    assert.ok(near, `falta ${a.p}`)
    for (const k of ["p", "uv", "two", "c"] as const) out[k] = Math.max(out[k], off(a[k], near[k]))
  }
  return out
}

test("lo que Blender comprime con Draco y con meshopt se abre igual que sin comprimir, esquina a esquina", () => {
  const plain = bring("mini.glb"), want = plain.objs.map((o: Obj) => spots(plain.k, o))
  assert.ok(want.length === 2 && want.every((w: Spot[]) => w[0].uv.length === 2) && want.some((w: Spot[]) => w[0].c.length === 4 && w[0].two.length === 2), "la dona lleva color y dos juegos de UV")
  for (const f of ["draco0", "draco4", "draco10", "EXT", "KHR"]) {
    const got = bring(`mini-${f}.glb`)
    assert.deepEqual(got.objs.map((o: Obj) => o.id), plain.objs.map((o: Obj) => o.id), f)
    got.objs.forEach((o: Obj, i: number) => { const d = apart(want[i], spots(got.k, o)); assert.ok(d.p < 1e-3 && d.uv < 1e-3 && d.two < 1e-3 && d.c < 0.02, `${f} ${o.id}: ${JSON.stringify(d)}`) })
  }
})

test("un archivo comprimido roto lo dice, sin colgarse", () => {
  const whole = readFileSync(join(folder, "mini-draco4.glb")), at = whole.indexOf("DRACO"), cut = Uint8Array.from(whole.subarray(at, at + 1400))
  let heard = 0
  for (let i = 0; i < 300; i++) {
    const b = Uint8Array.from(cut)
    b[11 + ((i * 37) % (b.length - 11))] ^= 1 + ((i * 101) % 255)
    try { undraco(i % 3 ? b : b.subarray(0, 12 + i * 4)) } catch (e: any) { heard++; assert.equal(e.code, "bad_file", `${e.stack}`) }
  }
  assert.ok(heard > 20, `${heard}`)
  const b = Buffer.from(whole)
  b.fill(0x5a, at + 11, at + 200)
  writeFileSync(join(folder, "roto.glb"), b)
  const r = fresh().do({ ops: [{ op: "object.import", file: "roto.glb" }] })
  assert.ok(!r.ok && /Draco/.test(r.error.message) && r.error.hint, JSON.stringify(r.error))
})

test("la compresión meshopt propia va y vuelve bit a bit, con cualquier lista", () => {
  let seed = 7
  const rnd = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32
  for (const [count, stride] of [[1, 4], [16, 4], [17, 8], [255, 12], [2049, 16], [700, 64]] as const) for (const wild of [0, 0.05, 1]) {
    const V = Uint8Array.from({ length: count * stride }, (_, i) => (rnd() < wild ? rnd() * 256 : (i / stride) * (i % stride)))
    assert.deepEqual(Buffer.from(unpacked(packedVertices(V, count, stride), { count, stride, mode: "ATTRIBUTES" })), Buffer.from(V), `${count} × ${stride}, ${wild}`)
  }
  const grid: number[] = []
  for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) { const a = y * 31 + x; grid.push(a, a + 1, a + 32, a, a + 32, a + 31) }
  for (const I of [grid, Array.from({ length: 900 }, () => Math.floor(rnd() * 5e6)), [0, 1, 2], [5, 5, 5, 0, 1, 2, 2, 1, 3]]) {
    const out = new Uint32Array(unpacked(packedTriangles(I), { count: I.length, stride: 4, mode: "TRIANGLES" }).buffer)
    // Un triángulo puede salir empezando por otra esquina, pero en el mismo orden
    for (let t = 0; t < I.length; t += 3) { const a = I.slice(t, t + 3), b = Array.from(out.subarray(t, t + 3)); assert.ok([0, 1, 2].some((s) => a.every((v, i) => v === b[(i + s) % 3])), `${a} ${b}`) }
  }
})

test("exportar comprimido: ocupa mucho menos y vuelve igual, con su esqueleto y su animación", async () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 96, rings: 48 }, { op: "mesh.displace", target: "bola", mask: { noise: { size: 0.3 } }, height: 0.05 }, { op: "mesh.paint", target: "bola", formula: { r: "u", g: "v", b: "w" } }, { op: "anim.tween", target: "bola", to: [1, 0, 0], duration: 1 })
  const a = await k.io({ action: "export", file: "a.glb" }), b = await k.io({ action: "export", file: "b.glb", compress: true })
  assert.ok(b.bytes < a.bytes * 0.45, `${a.bytes} → ${b.bytes}`)
  const x = bring("a.glb"), y = bring("b.glb")
  const m = evaluatedMesh(x.objs[0]), n = evaluatedMesh(y.objs[0])
  assert.ok(m.nf === n.nf && m.nv === n.nv)
  for (let i = 0; i < m.P.length; i++) assert.ok(Math.abs(m.P[i] - n.P[i]) < 3e-5, `${m.P[i]} ${n.P[i]}`)
  assert.deepEqual(y.r.animations, x.r.animations)
  const j = jsonOf("b.glb")
  assert.ok(j.extensionsRequired.includes("EXT_meshopt_compression") && j.buffers[1].extensions.EXT_meshopt_compression.fallback && j.bufferViews.every((v: any) => (v.extensions?.EXT_meshopt_compression ?? v).byteOffset % 4 === 0))
  for (const f of ["fbx", "obj"]) { const e = await Promise.resolve().then(() => k.io({ action: "export", file: `c.${f}`, compress: true })).then(() => null, (e: any) => e); assert.match(e.message, /compress/) }
})

test("un .gltf sale con su .bin y sus imágenes al lado, y se abre igual", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "oxidado", color: "#888888", layers: [{ name: "o", set: { color: "rust" }, mask: { noise: { size: 0.1 }, coverage: 0.5 } }] }, { op: "mesh.box", name: "caja", size: 0.5, material: "oxidado" })
  const r = await k.io({ action: "export", file: "mi caja.gltf", textureSize: 256 })
  assert.ok(r.files.includes("mi caja.bin") && r.files.filter((f: string) => /\.png$/.test(f)).length >= 2, `${r.files}`)
  assert.equal(r.bytes, [...r.files, "mi caja.gltf"].reduce((n, f) => n + statSync(join(folder, f)).size, 0))
  const j = jsonOf("mi caja.gltf")
  assert.ok(j.images.every((i: any) => i.uri && i.bufferView === undefined) && j.buffers[0].uri === "mi%20caja.bin")
  const b = bring("mi caja.gltf")
  assert.equal(evaluatedMesh(b.objs[0]).nf, evaluatedMesh(bring("mini.glb").objs[0]).nf ? 12 : 0)
  assert.ok(b.k.doc.state.materials.get(b.objs[0].materials[0]).layers.some((l: any) => l.set.photo), "con su foto")
  assert.deepEqual(b.warnings, [])
})

test("colores que no son los que se ven y juegos de UV de más: van y vuelven con su nombre", async () => {
  const k = fresh()
  go(k, { op: "object.import", file: "mini.glb", name: "v" })
  const id = [...k.doc.state.objects.values()].find((o: any) => o.sheets && Object.keys(o.sheets.of).length > 1)!.id
  go(k, { op: "mesh.paint", target: id, formula: { r: "u", g: 0, b: "w", a: "v" }, colors: "viento", show: false })
  await k.io({ action: "export", file: "hojas.glb" })
  const b = bring("hojas.glb"), o = b.objs.find((x: Obj) => x.sheets?.of.viento)!, was = k.doc.state.objects.get(id)
  assert.ok(o && Object.values(o.sheets!.of).filter((s) => s.wide === 2).length === 1)
  const only = (x: Obj): Obj => ({ ...x, sheets: { mesh: x.sheets!.mesh, of: { viento: x.sheets!.of.viento } } }), d = apart(spots(k, only(was)), spots(b.k, only(o)))
  assert.ok(d.c < 1e-3 && d.uv < 1e-5, JSON.stringify(d))
})

test("acabados: se exportan entre los que elegir, por objeto o por material, y al abrirlo se elige", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "roble", color: "#a37a47" }, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "material.create", name: "manchado", color: "#404040", layers: [{ name: "m", set: { color: "#e0e0e0" }, mask: { noise: { size: 0.1 }, coverage: 0.5 } }] }, { op: "mesh.box", name: "asiento", size: 0.5, material: "roble" }, { op: "mesh.box", name: "pata", size: [0.1, 0.1, 0.5], at: [0, 0, -0.5], material: "roble" })
  const r = await k.io({ action: "export", file: "silla.glb", textureSize: 256, variants: { pintada: { roble: "rojo" }, vieja: { asiento: "manchado" } } })
  assert.equal(r.textures.sets, 1)
  const j = jsonOf("silla.glb")
  assert.deepEqual(j.extensions.KHR_materials_variants.variants, [{ name: "pintada" }, { name: "vieja" }])
  const color = (b: any, id: string): any => { const o = b.objs.find((x: Obj) => x.id.includes(id)), m = b.k.doc.state.materials.get(o.materials[0]); return m.layers?.some((l: any) => l.set.photo) ? "foto" : m.color }
  assert.deepEqual(bring("silla.glb").r.variants, ["pintada", "vieja"])
  for (const [variant, a, p] of [[undefined, "#a37a47", "#a37a47"], ["pintada", "#c02020", "#c02020"], ["vieja", "foto", "#a37a47"]] as const) { const b = bring("silla.glb", variant ? { variant } : {}); assert.deepEqual([color(b, "asiento"), color(b, "pata")], [a, p], variant) }
  const bad = fresh().do({ ops: [{ op: "object.import", file: "silla.glb", variant: "verde" }] })
  assert.ok(!bad.ok && /pintada, vieja/.test(bad.error.hint))
  for (const [variants, says] of [[{ x: { nadie: "rojo" } }, /ni un objeto ni un material/], [{ x: { asiento: "verde" } }, /No hay ningún material/], [{}, /variants/]] as const) { const e = await Promise.resolve().then(() => k.io({ action: "export", file: "mal.glb", variants })).then(() => null, (e: any) => e); assert.ok(e && says.test(e.message) && e.details.example, `${e?.message}`) }
})

test("una foto en WebP se abre con el lector propio (ffmpeg, aquí, solo la hace)", { skip: spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status !== 0 && "sin ffmpeg" }, async () => {
  const k = fresh(), png = encodePNG(16, 16, Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) => (i % 3 === 0 ? 200 : 40)), 3), r = spawnSync("ffmpeg", ["-v", "error", "-f", "png_pipe", "-i", "pipe:0", "-c:v", "libwebp", "-lossless", "1", "-f", "webp", "pipe:1"], { input: png, windowsHide: true })
  assert.ok(r.stdout.subarray(8, 12).toString() === "WEBP", String(r.stderr))
  writeFileSync(join(folder, "foto.webp"), r.stdout)
  go(k, { op: "mesh.plane", name: "p", size: 1 }, { op: "uv.unwrap", target: "p" })
  await k.io({ action: "export", file: "w.gltf" })
  const j = jsonOf("w.gltf")
  Object.assign(j, { images: [{ uri: "foto.webp" }], textures: [{ extensions: { EXT_texture_webp: { source: 0 } } }], extensionsRequired: ["EXT_texture_webp"] })
  j.materials[0].pbrMetallicRoughness = { baseColorTexture: { index: 0 } }
  writeFileSync(join(folder, "w.gltf"), JSON.stringify(j))
  const b = bring("w.gltf"), layer = b.k.doc.state.materials.get(b.objs[0].materials[0]).layers.find((l: any) => l.set.photo)
  assert.ok(layer && !b.warnings.length, `${b.warnings}`)
  const img = readImage(readFileSync(join(folder, layer.set.photo.maps.color)))
  assert.deepEqual([img.width, img.height, ...img.data.slice(0, 3)], [16, 16, 200, 40, 40])
})

test("la compresión Draco propia devuelve los mismos triángulos, con sus números, en mallas de todas las clases", () => {
  type Mesh = { P: number[]; I: number[] }
  // Con coordenadas enteras y quince de lado, 16 bits las dan exactas
  const grid = (w: number, h: number, hole: (x: number, y: number) => boolean = () => false, z = 0): Mesh => { const P: number[] = [], I: number[] = []; for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) P.push(x, y, z + Math.round(3 * Math.sin(x) * Math.cos(y)) + 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!hole(x, y)) { const a = y * (w + 1) + x; I.push(a, a + 1, a + w + 2, a, a + w + 2, a + w + 1) } return { P, I } }
  const join = (...l: Mesh[]): Mesh => l.reduce((a, b) => ({ P: [...a.P, ...b.P], I: [...a.I, ...b.I.map((v) => v + a.P.length / 3)] }))
  // Una rosca de bloques: cerrada y con un asa, que obliga al recorrido a volver sobre sí mismo
  const ring = (n: number, m: number): Mesh => { const P: number[] = [], I: number[] = [], S = [[0, 0], [2, 0], [2, 2], [0, 2]]; for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = (i / n) * 2 * Math.PI, [r, z] = S[j]; P.push(Math.round(7.5 + (4 + r) * Math.cos(a)), Math.round(7.5 + (4 + r) * Math.sin(a)), z); const q = (x: number, y: number): number => (x % n) * m + (y % m); I.push(q(i, j), q(i + 1, j), q(i + 1, j + 1), q(i, j), q(i + 1, j + 1), q(i, j + 1)) } return { P, I } }
  const wild = (seed: number): Mesh => { let s = seed; const rnd = (n: number): number => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n }; return { P: Array.from({ length: 120 }, () => rnd(16)), I: Array.from({ length: 90 }, () => rnd(40)) } }
  const all: Record<string, Mesh> = { uno: { P: [0, 0, 0, 15, 0, 0, 0, 15, 0], I: [0, 1, 2] }, tetra: { P: [0, 0, 0, 15, 0, 0, 0, 15, 0, 0, 0, 15], I: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] }, rejilla: grid(15, 7), agujeros: grid(15, 9, (x, y) => (x + y * 3) % 7 === 0), rosca: ring(12, 4), varias: join(grid(15, 3), ring(9, 4), grid(4, 4, undefined, 5)), ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((i) => [`azar ${i}`, wild(i)])) }
  for (const [name, { P, I }] of Object.entries(all)) {
    // Las normales y las UV, por vértice; y las esquinas pares, con otras: una costura
    const n = P.length / 3, V = [...P, ...P], F = I.map((v, k) => (Math.floor(k / 3) % 2 ? v + n : v)), uv = Array.from({ length: n * 4 }, (_, i) => (i % 2 ? Math.floor(i / 2) % 9 : Math.floor(i / 2) % 13) / 15), N = Array.from({ length: n * 2 }, (_, v) => { const a = v * 0.7, b = Math.cos(v); return [Math.cos(a) * Math.sqrt(1 - b * b), Math.sin(a) * Math.sqrt(1 - b * b), b] }).flat(), J = Array.from({ length: n * 8 }, (_, i) => (i * 7) % 60)
    const r = pressed(F, [{ data: V, wide: 3, kind: "position", bits: 16 }, { data: N, wide: 3, kind: "normal", bits: 10 }, { data: uv, wide: 2, kind: "uv", bits: 14 }, { data: J, wide: 4, kind: "other", bits: null }])!, d = undraco(r.bytes), [Q, M, U, K] = [0, 1, 2, 3].map((i) => d.attributes.get(i)!.data)
    const corner = (p: ArrayLike<number>, m: ArrayLike<number>, u: ArrayLike<number>, j: ArrayLike<number>, v: number): string => `${[0, 1, 2].map((c) => Math.round(p[v * 3 + c]))} ${[0, 1].map((c) => Math.round(u[v * 2 + c] * 15))} ${[0, 1, 2, 3].map((c) => j[v * 4 + c])}`
    const told = (f: ArrayLike<number>, p: ArrayLike<number>, m: ArrayLike<number>, u: ArrayLike<number>, j: ArrayLike<number>): string[] => Array.from({ length: f.length / 3 }, (_, t) => { const c = [0, 1, 2].map((k) => corner(p, m, u, j, f[t * 3 + k])), i = c.indexOf([...c].sort()[0]); return [c[i], c[(i + 1) % 3], c[(i + 2) % 3]].join(" | ") }).sort()
    // Los que no tienen área no se cuentan
    const real_ = F.filter((_, k) => { const t = k - (k % 3), at = [0, 1, 2].map((c) => V.slice(F[t + c] * 3, F[t + c] * 3 + 3).join()); return new Set(at).size === 3 })
    assert.deepEqual(told(d.faces, Q, M, U, K), told(real_, V, N, uv, J), name)
    const spots = new Map<string, number[][]>()
    for (const v of real_) { const k = corner(V, N, uv, J, v); (spots.get(k) ?? spots.set(k, []).get(k)!).push(N.slice(v * 3, v * 3 + 3)) }
    for (const v of d.faces) assert.ok(spots.get(corner(Q, M, U, K, v))!.some((x) => x.every((c, i) => Math.abs(c - M[v * 3 + i]) < 6e-3)), `${name}: normal`)
  }
})

test("exportar con Draco: una octava parte, y vuelve con su animación, sus acabados y sus gestos", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 96, rings: 48 }, { op: "mesh.sphere", name: "cara", radius: 0.3, segments: 24, rings: 12, at: [2, 0, 0] }, { op: "morph.make", target: "cara", morph: "gordo", ops: [{ op: "mesh.transform", scale: [1.2, 1.2, 1] }] }, { op: "anim.tween", target: "bola", move: [1, 0, 0], duration: 1 })
  const a = await k.io({ action: "export", file: "s.glb", variants: { roja: { bola: "rojo" } } }), b = await k.io({ action: "export", file: "d.glb", compress: "draco", variants: { roja: { bola: "rojo" } } })
  assert.ok(b.bytes < a.bytes * 0.4, `${a.bytes} → ${b.bytes}`)
  const x = bring("s.glb"), y = bring("d.glb")
  assert.deepEqual([y.r.variants, y.r.animations], [x.r.variants, x.r.animations])
  assert.deepEqual(Object.keys(y.objs.find((o: Obj) => o.morphs)!.morphs!.keys), ["gordo"])
  x.objs.forEach((o: Obj, i: number) => { const m = evaluatedMesh(o), n = evaluatedMesh(y.objs[i]); assert.deepEqual([n.nf, n.nv], [m.nf, m.nv]); const s = (q: typeof m): number => q.faceAreas().reduce((t, v) => t + v, 0); assert.ok(Math.abs(s(m) - s(n)) < 1e-4 * s(m)) })
})

/** Un cuadrado de un metro con el material que se le dé. */
const square = (prim: object, more: object = {}): string => { const P = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]).buffer); return JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "n" }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...prim }] }], buffers: [{ byteLength: 48, uri: `data:application/octet-stream;base64,${P.toString("base64")}` }], bufferViews: [{ buffer: 0, byteLength: 48 }], accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }], ...more }) }

test("puntos y líneas entran, lo que no se usa de un material se dice, y uno de la versión 1.0 también", () => {
  writeFileSync(join(folder, "lineas.gltf"), square({ mode: 2 }))
  const l = bring("lineas.gltf"), [c] = [...l.k.doc.state.objects.values()] as Obj[]
  assert.deepEqual(c.curve, { points: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], closed: true })
  assert.match(l.warnings.join(), /entra como curva/)
  writeFileSync(join(folder, "puntos.gltf"), square({ mode: 0 }))
  const p = bring("puntos.gltf", { points: 0.1 })
  assert.equal(p.objs[0].mesh.nf, 16)
  writeFileSync(join(folder, "raros.gltf"), square({ mode: 6, material: 0 }, { materials: [{ name: "cartel", extensions: { KHR_materials_unlit: {}, KHR_materials_anisotropy: { anisotropyStrength: 0.6 }, KHR_materials_diffuse_transmission: { diffuseTransmissionFactor: 0.4 }, KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatTexture: { index: 0 } }, KHR_materials_inventada: {} } }] }))
  const r = bring("raros.gltf"), m = [...r.k.doc.state.materials.values()].find((x: any) => x.name === "cartel") as any, said = r.warnings.join("\n")
  assert.deepEqual([m.metallic, m.roughness, m.specular, m.anisotropy, m.translucency], [0, 1, 0, 0.6, 0.4])
  for (const w of [/sin luz \(unlit\)/, /anisotropía/, /barniz por zonas/, /KHR_materials_inventada/]) assert.match(said, w)
  writeFileSync(join(folder, "viejo.gltf"), JSON.stringify({ asset: { version: "1.0" }, meshes: { a: {} }, nodes: {} }))
  const e = fresh().do({ ops: [{ op: "object.import", file: "viejo.gltf" }] }).error
  assert.ok(e.code === "unsupported" && /1\.0/.test(e.message), JSON.stringify(e))
})
