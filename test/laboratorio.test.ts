// El laboratorio de imagen (src/lab/): retoques sobre una foto ya hecha. Cada cosa, contra lo que tiene que salir.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Curve, toned } from "../src/lab/curve.ts"
import { makeCube, readCube } from "../src/lab/cube.ts"
import { type Plate, toScreen } from "../src/lab/image.ts"
import { develop, tinted } from "../src/lab/lab.ts"
import { openPlate, savePlate } from "../src/lab/open.ts"
import { atTime, readSteps } from "../src/lab/steps.ts"
import { specOf } from "../src/io/save.ts"
import { readImage } from "../src/io/image.ts"

const near = (a: number, b: number, tol: number, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const curve: Curve = { name: "agx", look: { contrast: 1, saturation: 1, warmth: 0 } }, none = (name: string): never => { throw new Error(name) }
const look = { image: none, table: none, curve }
/** Una imagen por su cuenta: `f` da el color (y lo que tapa) de cada punto. */
const make = (w: number, h: number, f: (x: number, y: number) => number[], screen = true, depth?: (x: number, y: number) => number): Plate => {
  const d = new Float32Array(w * h * 4), z = depth ? new Float32Array(w * h) : null
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b, a = 1] = f(x, y), o = (y * w + x) * 4; d[o] = r * a; d[o + 1] = g * a; d[o + 2] = b * a; d[o + 3] = a; if (z) z[y * w + x] = depth!(x, y) }
  return { w, h, d, screen, depth: z }
}
const go = (p: Plate, steps: unknown, more: object = {}, end: "screen" | "light" = p.screen ? "screen" : "light"): Plate => develop(p, readSteps(steps), { ...look, ...more } as any, end).plate
const at = (p: Plate, x: number, y: number): number[] => [...p.d.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 4)]
const ramp = make(96, 64, (x, y) => [x / 95, y / 63, (x + y) / 158])
const worst = (a: Plate, b: Plate): number => { let m = 0; for (let i = 0; i < a.d.length; i++) m = Math.max(m, Math.abs(a.d[i] - b.d[i])); return m }

test("lo que no cambia nada, no cambia nada", () => {
  for (const s of [[{ contrast: 1 }], [{ saturation: 1 }], [{ curves: { all: [[0, 0], [1, 1]] } }], [{ wheels: {} }], [{ tint: {} }], [{ exposure: 0 }], [{ hue: { from: 120 } }], [{ blur: 0 }], [{ lens: {} }], [{ move: {} }]]) assert.ok(worst(go(ramp, s), ramp) < 2e-3, `${JSON.stringify(s)}: ${worst(go(ramp, s), ramp)}`)
  // Y la de partida no se toca
  const was = Float32Array.from(ramp.d)
  go(ramp, [{ exposure: 2 }, { blur: 9 }, { grain: 1 }])
  assert.deepEqual([...ramp.d], [...was])
})

test("el contraste, el tinte y la viveza no queman las luces ni hunden las sombras", () => {
  const p = make(64, 1, (x) => [x / 63, x / 63, x / 63])
  for (const s of [[{ contrast: 2 }], [{ tint: { shadows: "#1f4a6a", lights: "#ffcf9a" } }], [{ saturation: 3 }]]) {
    const q = go(p, s)
    at(q, 0, 0).slice(0, 3).forEach((v) => near(v, 0, 1e-6, "negro"))
    at(q, 63, 0).slice(0, 3).forEach((v) => near(v, 1, 1e-5, "blanco"))
  }
  const vivid = go(make(1, 1, () => [0.9, 0.5, 0.2]), [{ saturation: 3 }])
  assert.ok(Math.max(...at(vivid, 0, 0)) <= 1 + 1e-6 && Math.min(...at(vivid, 0, 0)) >= -1e-6)
  // Tintar no cambia lo clara que es
  const lum = (c: number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], t = go(ramp, [{ tint: { shadows: "#1f4a6a", lights: "#ffcf9a" } }])
  for (let x = 5; x < 90; x += 7) near(lum(at(t, x, 30)), lum(at(ramp, x, 30)), 2e-3)
})

test("una tabla .cube hace lo mismo que los pasos de los que sale, y un gris sigue gris", () => {
  const steps = [{ contrast: 1.2 }, { tint: { shadows: "#1f4a6a", lights: "#ffcf9a" } }, { hue: { from: "#c05030", turn: 20 } }], made = develop(ramp, readSteps(steps), look as any, "screen"), table = readCube(makeCube(33, tinted(made.colors!), "x"), "x.cube")
  assert.equal(table.title, "x")
  const q = go(ramp, [{ lut: "x.cube" }], { table: () => table })
  const off = [...q.d].map((v, i) => Math.abs(v - made.plate.d[i])).sort((a, b) => a - b)
  assert.ok(off[Math.floor(off.length / 2)] < 0.002 && off[Math.floor(off.length * 0.98)] < 0.03, `la mitad ${off[off.length >> 1]}, el 98 % ${off[Math.floor(off.length * 0.98)]}, lo peor ${off.at(-1)}`)
  const plain = readCube(makeCube(5, () => {}, "igual"), "igual.cube"), gray = go(make(40, 1, (x) => [x / 39, x / 39, x / 39]), [{ lut: "igual.cube" }], { table: () => plain })
  for (let x = 0; x < 40; x++) at(gray, x, 0).slice(0, 3).forEach((v) => near(v, x / 39, 1e-6))
  // Con algo que mira alrededor no hay tabla que valga
  assert.equal(develop(ramp, readSteps([{ contrast: 1.2 }, { blur: 4 }]), look as any, "screen").colors, null)
  for (const [text, why] of [["LUT_3D_SIZE 2\n0 0 0", /debería traer 8/], ["0 0 0", /sin decir/], ["LUT_3D_SIZE 500", /mide 500/], ["LUT_1D_SIZE 2\n0 0 0\n1 1 x", /una línea/]] as const) assert.throws(() => readCube(text, "m.cube"), why)
})

test("el desenfoque suave tiene la anchura pedida y no pierde luz; el de lente, un disco parejo", () => {
  const dot = make(1081, 1080, (x, y) => (x === 540 && y === 540 ? [10000, 10000, 10000] : [0, 0, 0]), false), soft = go(dot, [{ blur: 40 }]), hard = go(dot, [{ blur: { size: 30, kind: "lens" } }])
  let s = 0, v = 0, t = 0, on = 0
  for (let y = 400; y < 680; y++) for (let x = 400; x < 680; x++) { const a = at(soft, x, y)[0], b = at(hard, x, y)[0]; s += a; v += a * (x - 540) ** 2; t += b; if (b > 0.5 * at(hard, 540, 540)[0]) on++ }
  near(s, 10000, 5, "luz")
  // 40 puntos son dos desviaciones típicas
  near(Math.sqrt(v / s), 20, 0.4, "anchura")
  near(t, 10000, 20, "luz del disco")
  near(on, Math.PI * 30 * 30, 60, "área")
  for (const [x, y] of [[540, 540], [560, 545], [525, 530]]) near(at(hard, x, y)[0], at(hard, 540, 540)[0], 1e-3)
})

test("el foco: lo nítido no se toca, un suelo liso sigue liso y lo de delante se derrama por encima", () => {
  const h = 540, w = 600, flat = make(w, h, () => [0.5, 0.4, 0.3], false, (_, y) => 20 / (1 + y / 20))
  const q = go(flat, [{ focus: { at: 2, blur: 40 } }])
  for (let y = 0; y < h; y += 9) for (const x of [40, 300, 560]) [0.5, 0.4, 0.3].forEach((c, k) => near(at(q, x, y)[k], c, 1e-3, `suelo ${x},${y}`))
  // Una franja roja nítida delante de un fondo blanco lejano, y una azul muy cerca
  const p = make(w, h, (x) => (x < 100 ? [0, 0, 1] : x > 250 && x < 350 ? [1, 0, 0] : [1, 1, 1]), false, (x) => (x < 100 ? 1 : x > 250 && x < 350 ? 5 : Infinity)), r = go(p, [{ focus: { at: 5, blur: 30 } }])
  assert.deepEqual(at(r, 252, 270).map((v) => +v.toFixed(3)), [1, 0, 0, 1])
  assert.deepEqual(at(r, 300, 270).map((v) => +v.toFixed(3)), [1, 0, 0, 1])
  // Junto a la franja, el fondo no se mancha de rojo
  near(at(r, 240, 270)[1], 1, 0.02)
  assert.ok(at(r, 115, 270)[2] > 0.99 && at(r, 115, 270)[0] < 0.95 && at(r, 85, 270)[0] > 0.05, "lo cercano se deshace hacia los dos lados")
})

test("desenfocar una zona no arrastra dentro lo de fuera", () => {
  const p = make(300, 200, (x) => (x < 150 ? [1, 0, 0] : [0, 0, 1]), true, (x) => (x < 150 ? 1 : 10)), q = go(p, [{ blur: 60, mask: { depth: [5, null], soft: 0.1 } }])
  for (const x of [151, 160, 200, 290]) { near(at(q, x, 100)[0], 0, 0.01, `x ${x}`); near(at(q, x, 100)[2], 1, 0.01) }
  assert.deepEqual(at(q, 100, 100), [1, 0, 0, 1])
})

test("quitar un fondo verde mal alumbrado: el fondo a cero, lo macizo entero, y los bordes con su transparencia", () => {
  const G = [0.03, 0.42, 0.09], cover = (x: number, y: number): number => Math.min(1, Math.max(0, (90 - Math.hypot(x - 200, y - 150)) / 10)), own = [0.5, 0.35, 0.3]
  const p = make(400, 300, (x, y) => { const a = cover(x, y), k = 0.8 + (0.4 * x) / 400; return own.map((c, i) => c * a + G[i] * k * (1 - a)) }, false), q = go(p, [{ key: {} }])
  let edge = 0, n = 0
  for (let y = 0; y < 300; y += 3) for (let x = 0; x < 400; x += 3) { const a = cover(x, y), o = at(q, x, y); if (a === 0) near(o[3], 0, 0.01, `fondo ${x},${y}`); else if (a === 1) { near(o[3], 1, 0.01); own.forEach((c, i) => near(o[i], c, 0.02, "color")) } else { edge += Math.abs(o[3] - a); n++ } }
  assert.ok(edge / n < 0.045, `bordes ${edge / n}`)
  assert.throws(() => go(make(50, 50, () => [0.5, 0.4, 0.4], false), [{ key: {} }]), /No encuentro un fondo verde/)
})

test("juntar, mover y recortar imágenes; y lo que se guarda con nombre se puede volver a usar", () => {
  const red = make(100, 60, () => [1, 0, 0]), half = make(100, 60, (x) => [0, 0, 1, x < 50 ? 1 : 0]), files: Record<string, Plate> = { "azul.png": half }
  const q = go(red, [{ join: { image: "azul.png" } }], { image: (n: string) => files[n] })
  assert.deepEqual([at(q, 10, 10), at(q, 90, 10)], [[0, 0, 1, 1], [1, 0, 0, 1]])
  const c = go(ramp, [{ crop: [0.25, 0.5, 0.75, 1] }])
  assert.deepEqual([c.w, c.h], [48, 32])
  at(c, 0, 0).forEach((v, k) => near(v, at(ramp, 24, 32)[k], 1e-6))
  const f = go(ramp, [{ move: { flip: "x" } }])
  at(f, 5, 20).forEach((v, k) => near(v, at(ramp, 90, 20)[k], 2e-3))
  const k = go(ramp, [{ invert: true, as: "negativo" }, { join: { image: "negativo", amount: 0.5 } }])
  at(k, 40, 30).slice(0, 3).forEach((v) => assert.ok(v > 0.3 && v < 0.8))
  assert.equal(go(ramp, [{ size: [40, 20] }]).w, 40)
})

test("lo que cambia con el tiempo, y lo que está mal escrito", () => {
  const s = [{ exposure: { keys: [[0, 0], [2, 1]] } }, { fill: { color: { keys: [[0, "#000000"], [2, "#ffffff"]] } } }]
  near(atTime(s, 1)[0].exposure, 0.5, 1e-9)
  assert.equal(atTime(s, 1)[1].fill.color, "#808080")
  assert.equal(atTime(s, 9)[0].exposure, 1)
  for (const [steps, re] of [[[{ blurr: 3 }], /No hay ningún paso "blurr"/], [[{}], /no dice qué hacer/], [[{ blur: { sise: 3 } }], /no tiene "sise"/], [[{ contrast: 9 }], /va de 0 a 5/], [[], /lista de pasos/], [[{ exposure: 1, amount: 3 }], /va de 0 a 1/]] as const) assert.throws(() => readSteps(steps), re)
  for (const [steps, re] of [[[{ exposure: 1, mask: { zone: 1 } }], /no tiene "zone"/], [[{ focus: 3 }], /a qué distancia/], [[{ exposure: 1, mask: { object: "x" } }], /qué objeto hay/], [[{ curves: { all: [[0, 0]] } }], /dos puntos o más/], [[{ crop: [0, 0, 2, 1] }], /de 0 a 1/]] as const) assert.throws(() => go(ramp, steps), re)
})

test("por el motor: de un archivo a otro, el fondo pedido sale exacto, y una zona por el nombre del objeto", async () => {
  const dir = mkdtempSync(join(tmpdir(), "laboratorio-")), k: any = new Kulture(dir), file = (f: string) => join(dir, "proyectos", f)
  mkdirSync(file("b"), { recursive: true })
  await savePlate(file("b/r.png"), specOf("r.png", undefined, undefined), ramp)
  const r = await k.render({ from: "b/r.png", finish: [{ contrast: 1.2 }], file: "b/s.png", lut: "b/l" })
  assert.equal(r.ok, true)
  assert.deepEqual(r.info.steps, ["contrast"])
  const direct = go(openPlate(file("b/r.png"), "r"), [{ contrast: 1.2 }]), saved = openPlate(file("b/s.png"), "s")
  assert.ok(worst(direct, saved) < 0.006)
  assert.equal(readCube((await import("node:fs")).readFileSync(file("b/l.cube"), "utf8"), "l").size, 33)
  await assert.rejects(k.render({ from: "b/nada.png", finish: [{ contrast: 1 }] }), /No existe la imagen/)
  await assert.rejects(k.render({ from: "b/r.png", width: 300, finish: [{ contrast: 1 }] }), /ya está hecha/)
  await assert.rejects(k.render({ finish: [{ contrast: 1 }] }), /ninguna foto hecha/)
  k.do({ ops: [{ op: "material.create", name: "r", color: "#c03028" }, { op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], material: "r" }, { op: "scene.set", floor: "none" }] })
  for (const background of ["#05070c", "#00b140", "#ffffff"]) {
    await k.render({ width: 120, aspect: "1:1", samples: 4, wait: true, background, file: "b/f.png" })
    await k.render({ finish: [{ exposure: 0 }], file: "b/g.png" })
    const f = openPlate(file("b/f.png"), "f"), g = openPlate(file("b/g.png"), "g")
    at(g, 2, 2).forEach((v, c) => near(v, at(f, 2, 2)[c], 0.013, background))
  }
  await k.render({ finish: [{ mono: {}, mask: { object: "bola", invert: true } }, { fill: "#000000" }], file: "b/h.png" })
  const h = at(openPlate(file("b/h.png"), "h"), 60, 60)
  assert.ok(h[0] > h[1] + 0.2, `${h}`)
  // La misma cuenta, de una vez
  const once = await k.render({ width: 120, aspect: "1:1", samples: 4, background: "#05070c", finish: [{ exposure: 0 }], file: "b/i.png" })
  assert.equal(once.status, "done")
  await k.close()
})
void writeFileSync; void toScreen; void toned

test("en un vídeo: los pasos en cada fotograma, lo que cambia con el tiempo en su segundo, y lo que no se puede se dice antes de rodar", async () => {
  // Un fundido a negro a mano, sobre una escena que no se mueve: la luz tiene que bajar con el tiempo
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  try {
    const r = k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5] }, { op: "anim.tween", target: "bola", move: [0.5, 0, 0], start: 0, end: 1 }] } as any) as any
    assert.ok(r.ok, JSON.stringify(r.error))
    const video = { from: 0, to: 1, fps: 8 }, roll = (finish: unknown, file: string): Promise<any> => k.render({ video, quality: "sketch", width: 128, finish, file, wait: 60 } as any) as Promise<any>
    const plain = await roll(undefined, "a/"), dark = await roll([{ exposure: { by: { keys: [[0, 0], [1, -6]] } } }], "b/")
    assert.equal(dark.status, "done", JSON.stringify(dark.info.error))
    const mean = (dir: string, i: number): number => { const im = readImage(readFileSync(join(dir, `${String(i).padStart(5, "0")}.png`)), "f"); return im.data.reduce((a, b) => a + b, 0) / im.data.length }
    assert.ok(Math.abs(mean(dark.file, 1) - mean(plain.file, 1)) < 1.5, "el primero, igual")
    assert.ok(mean(dark.file, 5) < 0.75 * mean(plain.file, 5) && mean(dark.file, 9) < 0.35 * mean(plain.file, 9), `${mean(dark.file, 5)}, ${mean(dark.file, 9)} de ${mean(plain.file, 9)}`)
    for (const [finish, code] of [[[{ focus: { at: 2 } }], "unsupported"], [[{ exposure: -1, mask: { object: "bola" } }], "unsupported"], [[{ crop: [0, 0, 0.5, 0.5] }], "bad_params"], [[{ brillo: 1 }], "bad_params"], [[{ lut: "no.cube" }], "not_found"]] as const) await assert.rejects(() => roll(finish, "c/"), (e: any) => e.code === code, JSON.stringify(finish))
  } finally { await k.close() }
})
