// Luces con dibujo delante y bombillas de catálogo: lo que llega a cada punto, contra lo que dice el dibujo, el archivo y la fórmula, en los dos trazadores.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { DEFAULT_SCENE } from "../src/core/scene.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { GOBOS, parseIES, tableOf, tableOfIES } from "../src/light/pattern.ts"
import { encodePNG } from "../src/look/png.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"

const gpu = await openGpu(), engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); mkdirSync(join(k.root, "proyectos", "luces"), { recursive: true }); return k }
after(async () => { for (const k of engines) await k.close(); closeGpu() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const NONE = { image: () => assert.fail(), text: () => assert.fail() } as any, PLAIN = { soft: 0, dark: 0, invert: false, seed: 1, scale: 1, turn: 0 }

const N = 24
/** Una pared blanca de 2 × 2 m mirada de frente, con lo que le llega de una luz en cada uno de 24 × 24 puntos (izquierda a derecha, de arriba abajo), por color. */
async function wall(light: object, files: { [name: string]: string | Uint8Array } = {}, more: object[] = []): Promise<{ cpu: number[][]; gpu: number[][] | null }> {
  const k = fresh(); for (const [n, b] of Object.entries(files)) writeFileSync(join(k.root, "proyectos", "luces", n), b)
  run(k, { op: "material.create", name: "blanco", color: "#ffffff", roughness: 1, specular: 0 }, { op: "mesh.box", name: "pared", size: [2, 0.1, 2], at: [0, 0.05, 0], material: "blanco" }, ...more, { op: "light.create", name: "luz", ...light }, { op: "camera.create", name: "c", at: [0, -3, 0], lookAt: [0, 0, 0], ortho: 2, active: true })
  const s = k.doc.state, black = { ...DEFAULT_SCENE.environment, preset: "color" as const, top: "#000000", horizon: "#000000", bottom: "#000000" }, { scene } = packScene({ ...s, scene: { ...s.scene, environment: black, floor: "none" } } as State, { width: N, height: N }), S = 64
  const out = (f: ReturnType<typeof createFilm>) => Array.from({ length: N * N }, (_, i) => [0, 1, 2].map((c) => (f.colorA[i * 3 + c] + f.colorB[i * 3 + c]) / S)), c = createFilm(N, N)
  traceTile(makeContext(scene), c, 0, 0, N, N, 0, S)
  if (!gpu) return { cpu: out(c), gpu: null }
  const t = await GpuTracer.create(gpu, scene), g = createFilm(N, N); try { await t.trace(0, S), await t.read(g) } finally { t.dispose() }
  return { cpu: out(c), gpu: out(g) }
}
const both = (r: Awaited<ReturnType<typeof wall>>, f: (at: (x: number, z: number) => number[], which: string) => void) => { for (const [g, name] of [[r.cpu, "procesador"], [r.gpu, "tarjeta"]] as const) if (g) f((x, z) => g[Math.floor((1 - z) * 0.5 * N) * N + Math.floor((x + 1) * 0.5 * N)], name) }

test("cada dibujo deja pasar parte de la luz, se repite sin costura, y lo borroso, lo invertido y lo que se cuela hacen lo suyo", () => {
  for (const gobo of Object.keys(GOBOS)) {
    const t = tableOf({ ...PLAIN, gobo }, true, NONE), v = Array.from({ length: t.w * t.h }, (_, i) => t.rgb[i * 3]), mean = v.reduce((a, b) => a + b, 0) / v.length, spread = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length)
    assert.ok(mean > 0.15 && mean < 0.9 && spread > 0.12 && v.every((x) => x >= 0 && x <= 1), `${gobo}: media ${mean}, contraste ${spread}`)
    // De un borde al de enfrente no hay más salto que entre dos columnas de dentro
    const jump = (a: number, b: number) => { let s = 0; for (let y = 0; y < t.h; y++) s += Math.abs(v[y * t.w + a] - v[y * t.w + b]); return s / t.h }, inner = Math.max(...Array.from({ length: 40 }, (_, i) => jump(i * 6, i * 6 + 1)))
    assert.ok(jump(t.w - 1, 0) <= inner * 1.3 + 0.02, `${gobo}: costura ${jump(t.w - 1, 0)}, dentro ${inner}`)
    const contrast = (more: object) => { const q = tableOf({ ...PLAIN, gobo, ...more }, true, NONE).rgb; let lo = 9, hi = 0; for (const x of q) (lo = Math.min(lo, x)), (hi = Math.max(hi, x)); return hi - lo }
    assert.ok(contrast({ soft: 1 }) < 0.95 * contrast({}), gobo), near(contrast({ dark: 0.5 }), contrast({}) / 2, 1e-3)
    near(tableOf({ ...PLAIN, gobo, invert: true }, true, NONE).rgb[999], 1 - t.rgb[999], 1e-6)
  }
  assert.notDeepEqual(tableOf({ ...PLAIN, gobo: "leaves", seed: 2 }, true, NONE).rgb, tableOf({ ...PLAIN, gobo: "leaves" }, true, NONE).rgb)
})

/** Un cartel de cuatro cuartos: rojo, verde, azul y blanco (arriba a la izquierda, arriba a la derecha, abajo a la izquierda y abajo a la derecha). */
const CARD = (() => { const px = new Uint8Array(64 * 64 * 3); for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) px.set(y < 32 ? (x < 32 ? [255, 0, 0] : [0, 255, 0]) : x < 32 ? [0, 0, 255] : [255, 255, 255], (y * 64 + x) * 3); return encodePNG(64, 64, px, 3) })()
const RED = [1, 0, 0], GREEN = [0, 1, 0], BLUE = [0, 0, 1], ALL = [1, 1, 1]
const isColor = (c: number[], want: number[], what: string) => { const top = Math.max(...c); assert.ok(top > 1e-3, `${what}: sin luz`); c.forEach((v, i) => near(v / top, want[i], 0.02, what)) }

test("un foco proyecta su imagen derecha, sin espejo, del tamaño de su cono; girada, gira", async () => {
  const spot = { type: "spot", at: [0, -2, 0], lookAt: [0, 0, 0], angle: 45, blend: 0, radius: 0, power: 100 }, half = 2 * Math.tan((22.5 * Math.PI) / 180)
  both(await wall({ ...spot, pattern: { image: "luces/cartel.png", soft: 0 } }, { "cartel.png": CARD }), (at, w) => { isColor(at(-0.3, 0.3), RED, `${w} arriba izquierda`), isColor(at(0.3, 0.3), GREEN, w), isColor(at(-0.3, -0.3), BLUE, w), isColor(at(0.3, -0.3), ALL, w), assert.equal(Math.max(...at(-half - 0.06 - 2 / N, 0)), 0) })
  both(await wall({ ...spot, pattern: { image: "luces/cartel.png", soft: 0, scale: 0.5 } }, { "cartel.png": CARD }), (at, w) => { isColor(at(-0.2, 0.2), RED, w), assert.equal(Math.max(...at(-half / 2 - 0.09, 0.2)), 0, "a media escala, medio cono") })
  both(await wall({ ...spot, pattern: { image: "luces/cartel.png", soft: 0, turn: 90 } }, { "cartel.png": CARD }), (at, w) => isColor(at(-0.3, 0.3), GREEN, `${w}, girada un cuarto`))
  // Lo que deja pasar llega entero: igual que el mismo foco sin nada
  const bare = await wall(spot), dressed = await wall({ ...spot, pattern: { image: "luces/cartel.png", soft: 0 } }, { "cartel.png": CARD }); near(dressed.cpu[14 * N + 14][0] / bare.cpu[14 * N + 14][0], 1, 1e-3)
})

test("el sol lleva su dibujo en metros, y se repite", async () => {
  const sun = { type: "sun", at: [0, -5, 0], lookAt: [0, 0, 0], angle: 0, power: 3 }
  both(await wall({ ...sun, pattern: { image: "luces/cartel.png", soft: 0, scale: 1 } }, { "cartel.png": CARD }), (at, w) => { isColor(at(-0.25, 0.25), RED, w), isColor(at(0.25, 0.25), GREEN, w), isColor(at(0.75, 0.25), RED, `${w}: a un metro, otra vez`), isColor(at(-0.25, -0.75), RED, w), near(at(0.25, -0.25)[0], 3 / Math.PI, 0.01, "con su fuerza") })
  both(await wall({ ...sun, pattern: { image: "luces/cartel.png", soft: 0, scale: 4 } }, { "cartel.png": CARD }), (at, w) => { isColor(at(-0.75, 0.75), RED, w), isColor(at(0.75, 0.75), GREEN, `${w}: en cuatro metros cabe una vez`) })
})

/** Un IES inventado: candelas según el ángulo con la vertical. `h`: ángulos de lado que trae. */
const ies = (f: (v: number, h: number) => number, h: number[] = [0], V = Array.from({ length: 37 }, (_, i) => i * 5), type = 1) => ["IESNA:LM-63-1995", "[TEST] prueba", "TILT=NONE", `1 1000 2 ${V.length} ${h.length} ${type} 2 0 0 0`, "1 1 20", V.join(" "), h.join(" "), ...h.map((x) => V.map((v) => f(v, x).toFixed(3)).join(" "))].join("\n")

test("un archivo IES se lee entero, también si trae solo un cuarto de vuelta, y reparte la misma luz hacia donde dice", async () => {
  const q = parseIES(ies((v, h) => 10 * v + h, [0, 45, 90])); assert.deepEqual([q.v.length, q.h, q.cd[2][4]], [37, [0, 45, 90], 2 * (200 + 90)], "con su factor")
  const t = tableOfIES(parseIES(ies((v, h) => (v < 90 ? 100 + h : 0), [0, 90]))), at = (th: number, ph: number) => t.rgb[(th * t.w + ph / 5) * 3]
  for (const [a, b] of [[30, 150], [30, 210], [30, 330], [90, 270]]) near(at(40, a), at(40, b), 1e-5, "cuatro cuartos iguales"); near(at(40, 90) / at(40, 0), 1.9, 1e-4), assert.equal(at(120, 0), 0)
  let mean = 0, all = 0; for (let r = 0; r < t.h; r++) for (let c = 0; c < t.w; c++) { const w = Math.sin((r * Math.PI) / 180); mean += w * t.rgb[(r * t.w + c) * 3]; all += w } near(mean / all, 1, 1e-6, "de media, los vatios que se piden")
  for (const [bad, why] of [["hola", /TILT/], [ies(() => 0), /cuánta luz/], ["TILT=NONE\n1 2 3", /números/], [ies(() => 1, [0], [0, 90], 2), /tipo C/]] as const) assert.throws(() => parseIES(bad), why)
  // En la pared: una bombilla a un metro que da el triple hacia abajo que de frente, y nada hacia arriba
  const lamp = ies((v) => (v <= 90 ? 300 - (200 * v) / 90 : 0)), point = { type: "point", at: [0, -0.5, 0], lookAt: [0, -0.5, -1], radius: 0, power: 100 }, r = await wall({ ...point, pattern: { ies: "luces/b.ies" } }, { "b.ies": lamp }), bare = await wall(point)
  both(r, (get, w) => { const plain = (x: number, z: number) => bare.cpu[Math.floor((1 - z) * 0.5 * N) * N + Math.floor((x + 1) * 0.5 * N)][0], cd = (z: number) => { const v = (Math.acos(-z / Math.hypot(0.5, z)) * 180) / Math.PI; return v <= 90 ? 300 - (200 * v) / 90 : 0 }, rel = (z: number) => get(0.02, z)[0] / plain(0.02, z); near(rel(-0.875) / rel(-0.125), cd(-0.875) / cd(-0.125), 0.03, `${w}: hacia abajo`), assert.equal(get(0.02, 0.5)[0], 0, "hacia arriba, nada") })
})

test("una luz con tope se apaga antes de llegar a lo de detrás, igual en los dos trazadores, y el sol no lo admite", async () => {
  for (const light of [{ type: "point", radius: 0.02 }, { type: "area", size: [0.1, 0.1] }]) {
    const how = { ...light, at: [0, -0.5, 0], lookAt: [0, 0, 0], power: 20 }, free = await wall(how), held = await wall({ ...how, reach: 0.9 })
    for (const which of ["cpu", "gpu"] as const) {
      const a = free[which], b = held[which]
      if (!a || !b) continue
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x = ((i + 0.5) / N) * 2 - 1, z = 1 - ((j + 0.5) / N) * 2, q = (x * x + z * z + 0.25) / 0.81, k = Math.max(0, 1 - q * q) ** 2, [was, is] = [a[j * N + i][0], b[j * N + i][0]]
        if (q > 1.25) assert.equal(is, 0, `${which}, ${light.type}: a ${x.toFixed(2)}, ${z.toFixed(2)} no llega nada`)
        else if (k > 0.1) near(is / was, k, 0.09, `${which}, ${light.type}, lo que queda en ${x.toFixed(2)}, ${z.toFixed(2)}`)
      }
    }
  }
  const k = fresh()
  run(k, { op: "light.create", name: "relleno", at: [0, -1, 1], lookAt: [0, 0, 0], reach: 1.2 })
  assert.equal(k.doc.state.objects.get("relleno")!.light!.reach, 1.2)
  run(k, { op: "light.update", id: "relleno", reach: 0 }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [0, 0, 0], reach: 3 })
  assert.ok(k.doc.state.objects.get("relleno")!.light!.reach === undefined && k.doc.state.objects.get("sol")!.light!.reach === undefined)
})

test("una bombilla de catálogo solo brilla, vista en un espejo, por donde alumbra; y las órdenes explican lo que no puede ser", async () => {
  // Un espejo enfrente de una bombilla con tamaño: por el lado que no alumbra, no brilla
  const half = ies((v) => (v < 90 ? 100 : 0)), mirror = [{ op: "material.create", name: "espejo", color: "#ffffff", metallic: 1, roughness: 0 }, { op: "material.assign", target: "pared", material: "espejo" }], lit = (lookAt: number[]) => wall({ type: "point", at: [0, -4, 0], lookAt, radius: 0.4, power: 100, pattern: { ies: "luces/m.ies" } }, { "m.ies": half }, mirror)
  both(await lit([0, 0, 0]), (at, w) => assert.ok(at(0.04, 0.04)[0] > 1, `${w}: de cara`)), both(await lit([0, -9, 0]), (at, w) => assert.equal(at(0.04, 0.04)[0], 0, `${w}: de espaldas`))
  const k = fresh()
  run(k, { op: "light.create", name: "sol", type: "sun", at: [0, -3, 3], lookAt: [0, 0, 0], pattern: "leaves" }); const p = () => k.doc.state.objects.get("sol")!.light!.pattern
  assert.deepEqual([p()!.gobo, p()!.scale], ["leaves", 2]), run(k, { op: "light.update", id: "sol", pattern: { soft: 0.7 } }), assert.deepEqual([p()!.gobo, p()!.soft], ["leaves", 0.7], "solo cambia lo que se dice"), run(k, { op: "light.update", id: "sol", level: 2 }, { op: "light.update", id: "sol", pattern: { dark: 0.2 } }), assert.deepEqual([p()!.soft, p()!.dark], [0.7, 0.2]), run(k, { op: "light.update", id: "sol", pattern: null }), assert.equal(p(), undefined)
  // Y el sol del cielo, bajo un árbol: en una pared hay ratos de sol y ratos de sombra
  const sky = (more: object) => { const e = fresh(); run(e, { op: "mesh.box", name: "pared", size: [2, 0.1, 2], at: [0, 0.05, 0] }, { op: "scene.environment", preset: "sky", sunElevation: 30, sunAzimuth: 0, ...more }, { op: "camera.create", name: "c", at: [0, -3, 0], lookAt: [0, 0, 0], ortho: 2, active: true }); const { scene } = packScene(e.doc.state, { width: N, height: N }), f = createFilm(N, N); traceTile(makeContext(scene), f, 0, 0, N, N, 0, 32); const v = Array.from({ length: N * N }, (_, i) => f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]).sort((a, b) => a - b); return v[Math.floor(0.9 * v.length)] / v[Math.floor(0.1 * v.length)] }
  assert.ok(sky({}) < 1.3 && sky({ sunPattern: { gobo: "leaves", scale: 1 } }) > 2, `${sky({})} y ${sky({ sunPattern: { gobo: "leaves", scale: 1 } })}`), fails(k, { op: "scene.environment", preset: "studio", sunPattern: "leaves" }, "bad_params", "preset")
  fails(k, { op: "light.create", pattern: "leaves" }, "bad_params", "type"), fails(k, { op: "light.create", type: "sun", at: [0, 0, 3], lookAt: [0, 0, 0], pattern: { ies: "luces/x.ies" } }, "bad_params", "type"), fails(k, { op: "light.create", type: "spot", at: [0, 0, 3], lookAt: [0, 0, 0], pattern: "hojas" }, "bad_params", "pattern.gobo"), fails(k, { op: "light.create", type: "spot", at: [0, 0, 3], lookAt: [0, 0, 0], pattern: { gobo: "grid", scale: 3 } }, "bad_params", "pattern.scale"), fails(k, { op: "light.create", type: "spot", at: [0, 0, 3], lookAt: [0, 0, 0], pattern: { gobo: "grid", image: "x.png" } }, "bad_params", "pattern")
  fails(k, { op: "light.create", type: "spot", at: [0, 0, 3], lookAt: [0, 0, 0], pattern: { image: "luces/nada.png" } }, "not_found", "pattern"), fails(k, { op: "light.update", id: "sol", pattern: { borroso: 1 } }, "bad_params", "pattern.borroso")
})

test("una luz solo para algunos (`only`) no toca a los demás, ni en su reflejo, y a los suyos les da lo mismo, en los dos trazadores", async () => {
  // Un panel delante; a la izquierda, un taco de los suyos; el resto es pared. Y otra vez con la pared pulida, que lo reflejaría
  const how = { type: "area", size: [0.6, 0.6], at: [0, -1.2, 0], lookAt: [0, 0, 0], power: 30 }, taco = { op: "mesh.box", name: "taco", size: [0.6, 0.02, 1.6], at: [-0.6, -0.02, 0], material: "blanco" }
  const free = await wall(how, {}, [taco]), some = await wall({ ...how, only: "taco" }, {}, [taco]), shiny = await wall({ ...how, only: ["taco"] }, {}, [taco, { op: "material.update", id: "blanco", roughness: 0.15, metallic: 1 }])
  for (const which of ["cpu", "gpu"] as const) {
    const at = (r: Awaited<ReturnType<typeof wall>>, x: number, z: number) => r[which]?.[Math.floor((1 - z) * 0.5 * N) * N + Math.floor((x + 1) * 0.5 * N)][0]
    if (at(free, 0, 0) === undefined) continue
    for (const z of [-0.5, 0, 0.5]) near(at(some, -0.6, z)! / at(free, -0.6, z)!, 1, 0.12, `${which}: el suyo, igual`), assert.ok(at(some, 0.5, z)! < 0.03 * at(free, 0.5, z)!, `${which}: la pared solo recibe lo que rebota del taco: ${at(some, 0.5, z)} de ${at(free, 0.5, z)}`)
    assert.ok(at(shiny, 0.05, 0)! < 0.01, `${which}: en la pared pulida no se ve (${at(shiny, 0.05, 0)})`)
  }
  const k = fresh(); run(k, { op: "mesh.box", name: "a" }, { op: "mesh.box", name: "b", at: [2, 0, 0] }, { op: "light.create", name: "relleno", at: [0, -3, 1], lookAt: "a", only: "a" })
  assert.deepEqual(k.doc.state.objects.get("relleno")!.light!.only, ["a"])
  fails(k, { op: "light.create", name: "otra", at: [0, -3, 1], lookAt: "b", only: "b" }, "unsupported", "only")
  run(k, { op: "light.update", id: "relleno", only: null }), assert.equal(k.doc.state.objects.get("relleno")!.light!.only, undefined)
})
