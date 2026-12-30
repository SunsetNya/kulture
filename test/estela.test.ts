// El obturador abierto: lo que se mueve deja su estela. La foto movida tiene que ser la media de las fotos quietas de cada instante, en los
// dos trazadores, y una escena quieta no puede enterarse de que esto existe.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { readImage } from "../src/io/image.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { Ground } from "../src/gpu/encode.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { intersectBVH, occludedBVH } from "../src/render/bvh.ts"
import { FACE, FACE_SIZE, faceAt, makeContext, traceTile } from "../src/render/integrator.ts"
import { frameNow, setShutter } from "../src/render/motion.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import type { Shutter } from "../src/render/shutter.ts"
import { Stage } from "../src/render/stage.ts"
import { type Film, HIT, HIT_SIZE, type PackedScene } from "../src/render/types.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
const roots: string[] = [], open: Kulture[] = []
after(async () => {
  for (const k of open) await k.close()
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const fresh = (ops: object[] = []): Kulture => {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-estela-")))
  const k = new Kulture(roots.at(-1)!), r = k.do({ ops } as any) as any
  open.push(k)
  assert.ok(!ops.length || r.ok, JSON.stringify(r.error))
  return k
}
/**
 * En un segundo: un aspa que da media vuelta colgada de un carro que avanza, una copia de bola que cruza (las otras, quietas), una barra
 * que se dobla, una pieza reflejada que gira y crece, un foco y la cámara.
 */
const story = (): Kulture => fresh([
  { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05] }, { op: "material.create", name: "rayas", color: "#d9a98a", layers: [{ name: "b", set: { color: "#1c2f5e", height: 0.003 }, mask: { stripes: { size: 0.1, axis: "z" } } }] },
  { op: "object.empty", name: "carro", at: [-1.2, 0, 0.6] }, { op: "mesh.box", name: "aspa", size: [0.9, 0.1, 0.15], at: [-1.2, 0, 0.6] }, { op: "material.assign", target: "aspa", material: "rayas" }, { op: "object.parent", target: "aspa", parent: "carro" },
  { op: "anim.tween", target: "carro", move: [0.5, 0, 0], start: 0, end: 1, ease: "linear" }, { op: "anim.tween", target: "aspa", turn: 180, axis: "y", start: 0, end: 1, ease: "linear" },
  { op: "mesh.sphere", name: "bola", radius: 0.15, at: [-0.4, -1, 0.15], segments: 24 }, { op: "object.duplicate", target: "bola", count: 3, move: [0.5, 0, 0] }, { op: "anim.tween", target: "bola.copia.2", move: [-0.4, 0.5, 0.4], start: 0, end: 1, ease: "in" },
  { op: "mesh.cylinder", name: "barra", radius: 0.08, height: 1, at: [0.8, 0.6, 0.5], segments: 12 }, { op: "mesh.loopcut", target: "barra", edges: { where: "abs(d.z) > 0.9" }, cuts: 8 }, { op: "material.assign", target: "barra", material: "rayas" },
  { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0.8, 0.6, 0], tail: [0.8, 0.6, 0.5] }, { name: "b", parent: "a", head: [0.8, 0.6, 0.5], tail: [0.8, 0.6, 1] }] }, { op: "rig.bind", target: "barra", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 80, 0] } }, start: 0, end: 1 },
  { op: "mesh.box", name: "ele", size: [0.3, 0.2, 0.4], at: [1.6, -0.6, 0.3] }, { op: "object.transform", target: "ele", scale: [-1, 1.2, 1] }, { op: "anim.tween", target: "ele", turn: 130, axis: [1, 1, 0], scale: [1.5, 1, 0.8], start: 0, end: 1, ease: "linear" },
  { op: "light.create", name: "foco", type: "area", size: [0.6, 0.6], at: [-1, -2, 3], lookAt: [0, 0, 0], power: 150 }, { op: "anim.tween", target: "foco", move: [1.5, 0, 0], start: 0, end: 1, ease: "linear" },
  { op: "camera.create", name: "ojo", at: [0.4, -4.5, 2.2], lookAt: [0.2, 0, 0.35], lens: 40, active: true }, { op: "anim.tween", target: "ojo", move: [0.25, 0, 0.1], start: 0, end: 1, ease: "linear" }, { op: "scene.environment", preset: "studio", strength: 0.4 },
])
/** El obturador abierto de un segundo a otro. */
const during = (s: State, a: number, b: number): Shutter => { const at = (u: number): State => stateAtTime(s, a + u * (b - a)); return { from: at(0), to: at(1), at } }
const VIEW = { width: 60, height: 40, worth: 500 }

/** Lo que toca un rayo: a qué distancia, qué es, si algo le tapa hasta un metro y medio, su normal ahí y qué punto de su dibujo cae en ese sitio. */
type Touch = { t: number; id: string; shaded: boolean; n: number[]; drawn: number[] }
function touched(s: PackedScene, o: number[], d: number[]): Touch {
  const h = new Float64Array(HIT_SIZE), hit = intersectBVH(s.bvh, o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, Infinity, h), shaded = occludedBVH(s.bvh, o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, 1.5)
  if (!hit) return { t: Infinity, id: "", shaded, n: [0, 0, 0], drawn: [0, 0, 0] }
  const f = new Float64Array(FACE_SIZE)
  faceAt(s, h, f)
  const O = s.objects[f[FACE.OBJ]], w = [1 - f[FACE.U] - f[FACE.V], f[FACE.U], f[FACE.V]], unit = (v: number[]): number[] => v.map((x) => x / Math.hypot(...v)), p = o.map((x, k) => x + h[HIT.T] * d[k])
  const n = unit([0, 1, 2].map((k) => w[0] * f[9 + k] + w[1] * f[12 + k] + w[2] * f[15 + k])), at = (f[FACE.SRC] - O.triStart) * 9, ka = O.flip ? 6 : 3
  const m = f[FACE.POSE] < 0 ? O.worldToTex : frameNow(s.bvh.motion!, f[FACE.POSE], O).worldToTex
  // El dibujo de lo que se dobla está en su forma en reposo
  const drawn = [0, 1, 2].map((k) => (O.restP ? (w[0] * O.restP[at + k] + w[1] * O.restP[at + ka + k] + w[2] * O.restP[at + 9 - ka + k]) / O.prep.unit.k + O.prep.unit.t[k] : m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k]))
  return { t: h[HIT.T], id: O.id, shaded, n, drawn }
}
let x = 11
const rnd = (): number => (((x = (Math.imul(x, 1103515245) + 12345) | 0) >>> 16) & 4095) / 4095
/**
 * Unos rayos al azar en dos escenas: cuántos no ven lo mismo (el mismo objeto, a la misma distancia, inclinado igual y por el mismo punto de
 * su dibujo), y cuántos tocan algo que se mueve. La ele crece: con el obturador abierto su dibujo se estira con ella.
 */
function compare(a: PackedScene, b: PackedScene, u: number, n = 2500, which = ["aspa", "bola.copia.2", "barra", "ele"]): { off: number; live: number } {
  let off = 0, live = 0
  for (let i = 0; i < n; i++) {
    const w = rnd() * 2 * Math.PI, o = [3 * Math.cos(w), 3 * Math.sin(w), 0.1 + 2 * rnd()], v = [3.4 * rnd() - 1.5 - o[0], 2.6 * rnd() - 1.4 - o[1], 1.1 * rnd() - o[2]], l = Math.hypot(...v), d = v.map((c) => c / l)
    setShutter(u)
    const p = touched(a, o, d), q = touched(b, o, d)
    if (p.id !== q.id || p.shaded !== q.shaded || (q.id && (Math.abs(p.t - q.t) > 2e-4 || !(Math.hypot(...p.n.map((v, k) => v - q.n[k])) <= 0.02) || (q.id !== "ele" && Math.hypot(...p.drawn.map((v, k) => v - q.drawn[k])) > 2e-3)))) off++
    if (which.includes(q.id)) live++
  }
  setShutter(0.5)
  return { off, live }
}

test("en cada instante, los rayos ven la escena tal como está en él", () => {
  const s = story().doc.state, m = packScene(stateAtTime(s, 0.5), { ...VIEW, motion: during(s, 0, 1) }).scene
  assert.equal(m.bvh.motion!.poses.length / 20 / 17, 3, "aspa, copia y ele: enteras")
  assert.ok(m.bvh.motion!.frames >= 5, "la barra, en varios momentos")
  for (const u of [0, 0.0625, 0.3125, 0.5, 0.75, 1]) {
    const { off, live } = compare(m, packScene(stateAtTime(s, u), VIEW).scene, u)
    assert.ok(live > 200, `${live}`)
    // En un canto, dos caras quedan a la misma distancia
    assert.ok(off <= 3, `en ${u}, ${off} rayos ven otra cosa`)
  }
})

test("lo que gira muy deprisa no se sale de sus cajas entre un momento y otro", () => {
  // Un cuarto de vuelta entre momento y momento, y en todos ellos inclinada 45°: lo más que se estira queda siempre en medio
  const s = fresh([{ op: "mesh.box", name: "pala", size: [2, 0.1, 0.1], at: [0.2, 0, 0.5], rotate: [0, 45, 0] }, { op: "anim.tween", target: "pala", turn: 1440, axis: "y", start: 0, end: 1, ease: "linear" }]).doc.state, m = packScene(stateAtTime(s, 0.5), { ...VIEW, motion: during(s, 0, 1) }).scene
  for (const k of [0.5, 3.5, 8.5, 15.5]) {
    const { off, live } = compare(m, packScene(stateAtTime(s, k / 16), VIEW).scene, k / 16, 2500, ["pala"])
    assert.ok(live > 100 && off <= 2, `en ${k}/16, ${off} de ${live}`)
  }
})

/** Un junco que se cimbrea: pasa por su reposo en el segundo 1 y en el 2 se queda en él. La piedra va atada al mismo esqueleto, pero a un hueso que no se mueve. */
const reed = (): Kulture => fresh([
  { op: "mesh.cylinder", name: "junco", radius: 0.1, height: 1, at: [0, 0, 0.5], segments: 12 }, { op: "mesh.loopcut", target: "junco", edges: { where: "abs(d.z) > 0.9" }, cuts: 8 }, { op: "material.create", name: "rayas", color: "#d9a98a", layers: [{ name: "b", set: { color: "#1c2f5e" }, mask: { stripes: { size: 0.1, axis: "z" } } }] }, { op: "material.assign", target: "junco", material: "rayas" },
  { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "rig.bind", target: "junco", rig: "hueso" }, { op: "mesh.box", name: "piedra", size: [0.1, 0.1, 0.06], at: [0.2, 0, 0.03] }, { op: "rig.bind", target: "piedra", rig: "hueso", bone: "a" },
  ...[[0, 1, 40], [1, 2, -40]].map(([start, end, deg]) => ({ op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, deg, 0] } }, start, end, back: true, ease: "linear" })),
])
test("lo que se dobla y pasa por su reposo: el dibujo no resbala, y al parar no quedan restos", () => {
  const s = reed().doc.state, stage = new Stage()
  assert.ok(!packScene(stateAtTime(s, 1), VIEW).scene.objects[0].restP, "en el segundo 1 está en reposo")
  // Dos fotos con el reposo justo en medio, y otra ya parado
  for (const t of [1, 1.02, 1, 2.6, 2.7]) {
    const motion = during(s, t - 0.25, t + 0.25), state = stateAtTime(s, t), kept = packScene(state, { ...VIEW, motion, stage }).scene, whole = packScene(state, { ...VIEW, motion }).scene
    // En un vídeo, lo que alguna vez se dobla tiene su sitio en todos los fotogramas, también cuando está quieto: no se rehace nada al arrancar
    assert.equal(!!whole.bvh.motion, t < 2)
    if (t < 2) assert.ok(kept.bvh.motion)
    assert.equal(whole.bvh.motion?.poses.length ?? 0, 0, "la piedra está quieta aunque su esqueleto se mueva")
    for (const u of [0, 0.25, 0.5, 1]) {
      const still = packScene(stateAtTime(s, t - 0.25 + u / 2), VIEW).scene
      for (const m of [kept, whole]) { const { off, live } = compare(m, still, u, 700, ["junco"]); assert.ok(live > 20 && off <= 2, `a los ${t} s, en ${u}: ${off} de ${live}`) }
    }
    const [a, b] = [kept, whole].map((m) => Array.from(m.bvh.nodesF.slice(0, 6)))
    assert.ok(a.every((v, k) => Math.abs(v - b[k]) < 1e-4), `a los ${t} s la escena mide ${a} y debe medir ${b}`)
  }
  stage.close()
})

const lum = (f: Film, n: number): Float64Array => Float64Array.from({ length: f.alpha.length }, (_, i) => (0.2126 * (f.colorA[i * 3] + f.colorB[i * 3]) + 0.7152 * (f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]) + 0.0722 * (f.colorA[i * 3 + 2] + f.colorB[i * 3 + 2])) / n)
const cpu = async (s: PackedScene, n: number): Promise<Film> => { const f = createFilm(s.width, s.height, false, !!s.motion?.camera); traceTile(makeContext(s), f, 0, 0, s.width, s.height, 0, n); return f }
const card = async (s: PackedScene, n: number, g = gpu!): Promise<Film> => { const f = createFilm(s.width, s.height, false, !!s.motion?.camera), t = await GpuTracer.create(g, s); await t.trace(0, n); await t.read(f); t.dispose(); return f }
/** Cuánto se apartan de media dos imágenes, por bloques de 5 × 5, respecto a la luz que tienen. */
function apart(a: Float64Array, b: Float64Array, w = VIEW.width, size = 5): number {
  let sum = 0, all = 0
  for (let y = 0; y < b.length / w; y += size) for (let x0 = 0; x0 < w; x0 += size) {
    let p = 0, q = 0
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) (p += a[(y + j) * w + x0 + i]), (q += b[(y + j) * w + x0 + i])
    sum += Math.abs(p - q)
    all += q
  }
  return sum / all
}
async function photo(shoot: typeof cpu, samples: number, stills: number): Promise<void> {
  const s = story().doc.state, both = [new Float64Array(VIEW.width * VIEW.height), new Float64Array(VIEW.width * VIEW.height)], alpha = [both[0].slice(), both[0].slice()]
  const m = await shoot(packScene(stateAtTime(s, 0.5), { ...VIEW, motion: during(s, 0, 1) }).scene, samples * stills)
  for (let i = 0; i < stills; i++) {
    const { scene } = packScene(stateAtTime(s, (i + 0.5) / stills), VIEW)
    scene.seed = i + 2
    const f = await shoot(scene, samples), l = lum(f, samples)
    l.forEach((v, k) => ((both[i & 1][k] += (2 * v) / stills), (alpha[i & 1][k] += (2 * f.alpha[k]) / samples / stills)))
  }
  const mean = both[0].map((v, k) => (v + both[1][k]) / 2), moved = lum(m, samples * stills), noise = apart(both[0], both[1]), off = apart(moved, mean), frozen = apart(lum(await shoot(packScene(stateAtTime(s, 0.5), VIEW).scene, samples * 8), samples * 8), mean)
  assert.ok(off < 1.1 * noise && off < 0.02, `se aparta un ${(100 * off).toFixed(2)} %; las quietas entre sí, un ${(100 * noise).toFixed(2)} %`)
  assert.ok(frozen > 4 * off, `una foto nítida se aparta un ${(100 * frozen).toFixed(2)} %: si no, esto no probaría nada`)
}
test("la foto movida es la media de las fotos quietas de cada instante", () => photo(cpu, 8, 24))
test("GPU: la foto movida es la media de las fotos quietas de cada instante", { skip }, () => photo(card, 64, 32))

test("una escena en la que no se mueve nada no se entera", () => {
  const s = fresh([{ op: "mesh.box", name: "caja" }, { op: "camera.create", name: "ojo", at: [3, -3, 2], lookAt: [0, 0, 0], active: true }, { op: "mesh.box", name: "luego", at: [3, 0, 0] }, { op: "anim.tween", target: "luego", move: [1, 0, 0], start: 5, end: 6 }]).doc.state, a = packScene(stateAtTime(s, 1), { ...VIEW, motion: during(s, 0.9, 1.1) }).scene, b = packScene(stateAtTime(s, 1), VIEW).scene
  assert.deepEqual([a.motion, a.bvh.motion], [undefined, undefined])
  assert.deepEqual([a.bvh.nodesF, a.bvh.tri, a.bvh.copies], [b.bvh.nodesF, b.bvh.tri, b.bvh.copies])
  // Tampoco si ya acabó de moverse, ni si dos movimientos se anulan
  const both = fresh([{ op: "mesh.box", name: "caja" }, ...[1, -1].map((x) => ({ op: "anim.tween", target: "caja", name: `m${x}`, move: [x, 0, 0], start: 0, end: 1, ease: "linear" }))]).doc.state
  for (const [st, from, to] of [[s, 7.5, 8.5], [both, 0.2, 0.8]] as const) {
    const still = packScene(stateAtTime(st, (from + to) / 2), { ...VIEW, motion: during(st, from, to) }).scene
    assert.deepEqual([still.motion, still.bvh.motion], [undefined, undefined])
  }
})

test("GPU: con el obturador abierto ve los mismos puntos que la CPU, con la misma normal y el mismo dibujo", { skip }, async () => {
  // Con un solo sombreador: las unidades de trazado ponen lo que se mueve en unos pocos instantes, y ahí cada píxel ya no ve el suyo
  const s = story().doc.state, { scene } = packScene(stateAtTime(s, 0.5), { ...VIEW, motion: during(s, 0, 1) }), a = await cpu(scene, 8), b = await card(scene, 8, { ...gpu!, rays: null }), N = VIEW.width * VIEW.height, live = new Set(["aspa", "barra", "ele", "bola.copia.2"].map((id) => scene.objects.findIndex((o) => o.id === id) + 1))
  let seen = 0
  const off = [0, 0, 0]
  for (let i = 0; i < N; i++) {
    if (live.has(a.objId[i])) seen++
    const far = (p: Float32Array, q: Float32Array): number => Math.max(...[0, 1, 2].map((c) => Math.abs(p[i * 3 + c] - q[i * 3 + c]))) / 8
    if (far(a.albedo, b.albedo) > 0.02) off[0]++
    if (far(a.normal, b.normal) > 0.02) off[1]++
    if (Math.abs(a.depth[i] - b.depth[i]) / 8 > 0.02) off[2]++
  }
  // Un rayo que roza un canto o una raya puede caer a cada lado
  assert.ok(seen > 60 && off.every((n) => n < 0.02 * N), `de ${N} píxeles, otro color ${off[0]}, otra normal ${off[1]}, otra distancia ${off[2]}`)
})

test("con el obturador abierto, un fotograma puesto al día es la misma escena que uno hecho entero", () => {
  const s = story().doc.state, stage = new Stage(), at = [0.1, 0.14, 0.18, 0.9, 0.94, 0.98, 1.02, 1.1, 1.3, 0.5, 0.54]
  let ground: Ground | null = null
  const again: boolean[] = []
  for (const t of at) {
    // Al final se queda todo quieto, y luego arranca otra vez
    const state = stateAtTime(s, t), motion = during(s, Math.max(0, t - 0.02), t + 0.02), kept = packScene(state, { ...VIEW, motion, stage }).scene, whole = packScene(state, { ...VIEW, motion }).scene
    again.push(stage.since === stage.turn)
    if (whole.motion) assert.ok(kept.motion)
    for (const u of [0, 0.4, 1]) assert.ok(compare(kept, whole, u, 700).off <= 1, `a los ${t} s, en ${u}`)
    if (!ground || stage.since === stage.turn) ground = new Ground(kept)
    else {
      const old = { nodes: ground.nodes.slice(), tris: ground.tris.slice(), norms: ground.norms.slice() }, { nodes, tris } = ground.update(kept, stage.moved), fresh_ = new Ground(kept), bits = (f: Float32Array | Uint32Array): Buffer => Buffer.from(f.buffer, f.byteOffset, f.byteLength)
      for (const [a, b] of nodes) old.nodes.set(ground.nodes.subarray(a * 4, b * 4), a * 4)
      for (const [a, b] of tris) (old.tris.set(ground.tris.subarray(a * 12, b * 12), a * 12), old.norms.set(ground.norms.subarray(a * 3, b * 3), a * 3))
      for (const key of ["nodes", "tris", "norms"] as const) {
        assert.equal(Buffer.compare(bits(old[key]), bits(fresh_[key])), 0, `${key} a los ${t} s`)
        assert.equal(Buffer.compare(bits(ground.tail[key]), bits(fresh_.tail[key])), 0, `lo de detrás de ${key} a los ${t} s`)
      }
    }
  }
  // Solo se rehace al principio, cuando aún no se sabía quién se mueve
  assert.deepEqual(again.map(Number), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  stage.close()
})

const QUICK = { samples: 4, threads: 0, width: 96, aspect: "3:2", denoise: false, exposure: 0, wait: true, view: "front" }
test("render { time, shutter } y render { moving }: la estela se ve y se cuenta", async () => {
  const k = fresh([{ op: "mesh.box", name: "caja", size: 0.4, at: [0, 0, 0.2] }, { op: "mesh.box", name: "fondo", size: [3, 0.1, 1], at: [0, 1, 0.5] }, { op: "anim.tween", target: "caja", move: [1, 0, 0], start: 0, end: 0.1, ease: "linear" }])
  const wide = async (req: object): Promise<number> => { const r: any = await k.render({ ...QUICK, ...req }); assert.equal(r.status, "done", JSON.stringify(r.info)); last = r.info; return last.subject.px[2] - last.subject.px[0] }
  let last: any
  const px = async (req: object): Promise<number[]> => { await wide(req); return last.objects.find((o: any) => o.id === "caja").px }
  await wide({ time: 0.05 })
  assert.equal(last.shutter, undefined)
  await wide({ time: 0.05, shutter: true })
  assert.equal(last.shutter, 0.5)
  // Nada se mueve en el segundo 2, ni sin decir segundo en una escena que aún no ha arrancado
  await wide({ time: 2, shutter: 0.5 })
  assert.match(last.warnings.join(" "), /no se mueve nada/)
  // Sin animar nada: la caja ocupa todo lo que recorre, desde donde está
  const [a0, , a1] = await px({}), [b0, , b1] = await px({ moving: [{ target: "caja", move: [-0.6, 0, 0] }] })
  assert.ok(b0 < a0 - 10 && Math.abs(b1 - a1) <= 1, `${[a0, a1]} y ${[b0, b1]}`)
  assert.equal(k.doc.history.length, 2, "no toca el documento")
  for (const [req, why] of [[{ moving: { target: "caja" } }, /lista/], [{ moving: [{ target: "nadie", turn: 20 }] }, /nadie/], [{ moving: [{ target: "caja", turn: 20, start: 1 }] }, /no va `start`/], [{ shutter: 9 }, /de 0 \(nítido\) a 4/], [{ blur: 1 }, /"shutter"/], [{ video: true, moving: [{ target: "caja", turn: 1 }] }, /animado/]] as const)
    await assert.rejects(async () => k.render({ ...QUICK, ...req } as any), (e: any) => why.test(`${e.message} ${e.details?.hint ?? ""}`) || assert.fail(`${JSON.stringify(req)}: ${e.message}`))
})

test("en un vídeo, lo que se mueve deja estela; en el ensayo no, y la vuelta del plato tampoco", async () => {
  const k = fresh([{ op: "mesh.box", name: "caja", size: 0.4, at: [0, 0, 0.2] }, { op: "anim.tween", target: "caja", move: [1.5, 0, 0], start: 0, end: 0.4, ease: "linear" }])
  const film = async (req: object): Promise<any> => { const r: any = await k.render({ ...QUICK, width: 64, ...req }); assert.equal(r.status, "done", JSON.stringify(r.info)); return { ...r.info, job: r.job } }
  /** El salto de luz más brusco de lado a lado en un fotograma. */
  const edge = async (job: string): Promise<number> => { const { data, width, height, channels } = readImage(((await k.render({ job, times: [0.2] })) as any).png, "hoja"); let most = 0; for (let y = 40; y < height; y++) for (let x = 8; x < width; x++) most = Math.max(most, Math.abs(data[(y * width + x) * channels] - data[(y * width + x - 8) * channels])); return most }
  assert.equal((await film({ video: true })).shutter, 0.5)
  assert.equal((await film({ video: true, quality: "preview" })).shutter, 0)
  const sharp = await film({ video: true, shutter: 0, samples: 32 }), soft = await film({ video: true, shutter: 1.5, samples: 32 }), [a0, b0] = [await edge(sharp.job), await edge(soft.job)]
  assert.equal(sharp.shutter, 0)
  assert.ok(b0 < 0.6 * a0, `los bordes: ${b0} con estela y ${a0} sin ella`)
  k.do({ ops: [{ op: "anim.delete", target: "caja", all: true }, { op: "light.create", name: "foco", type: "area", size: [0.5, 0.5], at: [-1, -2, 2], lookAt: [0, 0, 0.2], power: 100 }] } as any)
  const sheet = async (job: string): Promise<Uint8Array> => readImage(((await k.render({ job, times: [0.05, 0.1, 0.15] })) as any).png, "hoja").data
  // Con encuadre propio y por una cámara de la escena
  for (const more of [[], [{ op: "camera.create", name: "ojo", at: [0, -2, 0.8], lookAt: [0, 0, 0.2], active: true }]]) {
    if (more.length) k.do({ ops: more } as any)
    const [a, b] = [await film({ video: { seconds: 0.2, turntable: true }, shutter: 1 }), await film({ video: { seconds: 0.2, turntable: true }, shutter: 0 })]
    assert.deepEqual([a.light, a.motion], [b.light, b.motion])
    assert.equal(Buffer.compare(await sheet(a.job), await sheet(b.job)), 0, `la vuelta del plato sale igual de nítida ${more.length ? "por la cámara" : ""}`)
  }
})
