// El acabado de un dibujo (drawn: { finish }): lo que en un anime es la composición. Cada efecto, medido en píxeles.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { rmSync } from "node:fs"
import type { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { withFinish } from "../src/draw/finish.ts"
import { readSheet } from "../src/draw/pens.ts"
import { readImage } from "../src/io/image.ts"
import { srgbToLinear } from "../src/tex/color.ts"
import { fresh, ok } from "./ayuda.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, open: Kulture[] = []
after(async () => {
  for (const k of open) (await k.close(), rmSync(k.root, { recursive: true, force: true }))
  await closeGpu()
})
/** 540 píxeles de lado: la mitad de una imagen de 1080, así que los ajustes en píxeles valen la mitad. */
const W = 540
/** Una escena por una cámara de frente, sin perspectiva, a 5 m: un metro es la imagen entera. Sin tinta. */
const stage = (ops: object[], more: object = {}): Kulture => {
  const k = fresh()
  open.push(k)
  ok(k.do({ ops: [{ op: "camera.create", name: "c", at: [0, -5, 0], lookAt: [0, 0, 0], ortho: 1, active: true }, { op: "scene.set", background: "#000000", aspect: 1, drawn: { ink: 0 }, ...more }, ...ops] } as any))
  return k
}
type Shot = { px: (x: number, y: number) => number[]; data: Uint8Array | Uint8ClampedArray; w: number; h: number; info: any; lum: (x: number, y: number) => number }
async function shoot(k: Kulture, finish?: object | null, more: object = {}): Promise<Shot> {
  const r = ok(await k.render({ drawn: finish === undefined ? true : { finish }, width: W, ...more })), i = readImage(r.png), px = (x: number, y: number): number[] => Array.from(i.data.slice((y * i.width + x) * i.channels, (y * i.width + x + 1) * i.channels))
  return { px, data: i.data, w: i.width, h: i.height, info: r.info, lum: (x, y) => { const p = px(x, y); return (p[0] + p[1] + p[2]) / 3 } }
}
const flat = (name: string, color: string, more: object = {}): object => ({ op: "material.create", name, color, drawn: { flat: true, inkWidth: 0 }, ...more })
/** Una pared de cara a la cámara. `far`: a qué distancia de ella. */
const wall = (name: string, material: string, far: number, x = 0, wide = 4, z = 0, tall = 4): object => ({ op: "mesh.box", name, size: [wide, 0.02, tall], at: [x, far - 5 + 0.01, z], material })
const linear = (v: number): number => srgbToLinear(v / 255), near = (a: number, b: number, by: number, what: string): void => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, y tenía que ser ${b} (±${by})`)
/** Una escena con de todo: algo en el foco, algo detrás y algo que emite. */
const full = (): Kulture => stage([flat("rojo", "#c03028"), flat("gris", "#8090a0"), flat("luz", "#402000", { emissive: "#ffb060", emissiveStrength: 6 }), wall("fondo", "gris", 200), wall("pieza", "rojo", 5, -0.2, 0.3, 0, 0.5), wall("ventana", "luz", 180, 0.3, 0.04, 0.2, 0.04)])

test("con todo a cero, y sin acabado aunque la escena lo lleve, la imagen es la misma byte a byte", { skip }, async () => {
  const k = full(), plain = await shoot(k), same = (s: Shot): boolean => Buffer.from(plain.data).equals(Buffer.from(s.data))
  const nothing = { focus: 5, sharp: 1, blur: 0, diffusion: 0, glow: 0, vignette: 0, grain: 0, split: 0, haze: { color: "red", far: 10, amount: 0 }, shade: { amount: 0 }, light: { from: [0, 0], amount: 0 }, air: { top: "red", amount: 0 }, grade: { shadows: "#808080", highs: "white" } }
  assert.ok(same(await shoot(k, nothing)))
  assert.ok(same(await shoot(k, {})))
  ok(k.do({ ops: [{ op: "scene.set", drawn: { finish: { diffusion: 0.8, vignette: 1 } } }] } as any))
  assert.ok(!same(await shoot(k)))
  assert.ok(same(await shoot(k, null)))
  // Y donde el acabado sí pasa, pero no cambia nada, el color sale exacto salvo el tramado (lo que emite, no: ahí no se recorta canal a canal)
  ok(k.do({ ops: [{ op: "object.delete", target: "ventana" }, { op: "scene.set", drawn: { finish: null } }] } as any))
  const quiet = await shoot(k), passed = await shoot(k, { focus: 5, sharp: 1000, blur: 20 })
  let most = 0
  for (let i = 0; i < quiet.data.length; i++) most = Math.max(most, Math.abs(quiet.data[i] - passed.data[i]))
  assert.ok(most === 1, `como mucho, ${most} niveles de diferencia`)
})

test("una luz desenfocada es un disco de su radio, igual de claro por todo él, y conserva su luz", { skip }, async () => {
  // Un cuadrado de 3 píxeles que emite, a 100 m; el foco, a 1 m. En esta imagen, `blur: 40` son 20 píxeles, menos lo que le falta para estar en el infinito
  const S = 32, k = stage([flat("luz", "#000000", { emissive: "#ffffff", emissiveStrength: S }), wall("punto", "luz", 100, 0, 3 / W, 0, 3 / W)]), light = async (blur: number): Promise<{ sum: number; s: Shot }> => {
    const s = await shoot(k, { focus: 1, sharp: 0, blur })
    let sum = 0
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) sum += linear(s.px(x, y)[1])
    return { sum, s }
  }
  // Un círculo por cada camino: entero (10 píxeles de radio) y a tamaño reducido (20 y 28)
  for (const blur of [20, 40, 56]) {
    const { sum, s } = await light(blur), r = 0.99 * blur * 0.5, mid = W / 2, half = linear(s.px(mid, mid)[1]) / 2
    near(sum / (9 * S), 1, 0.06, `luz que queda con blur ${blur}`)
    const row = Array.from({ length: W }, (_, x) => linear(s.px(x, mid)[1]) > half).filter(Boolean).length, column = Array.from({ length: W }, (_, y) => linear(s.px(mid, y)[1]) > half).filter(Boolean).length
    near(row / 2, r, 1.2, `radio a lo ancho con blur ${blur}`)
    near(column / 2, r, 1.2, `radio a lo alto con blur ${blur}`)
    // Un disco, no una campana ni un cuadrado: igual de claro a la mitad que en medio, y nada en la esquina
    near(linear(s.px(mid + Math.round(0.6 * r), mid)[1]) / (2 * half), 1, 0.06, "claro a seis décimas del centro")
    const corner = mid + Math.round(0.95 * r)
    assert.ok(s.px(corner, corner)[1] < 3, `en la esquina hay ${s.px(corner, corner)[1]}`)
  }
})

test("el borde de lo enfocado sigue nítido, y el fondo borroso no se mancha de su color", { skip }, async () => {
  for (const blur of [12, 24, 60]) {
    const k = stage([flat("rojo", "#e02020"), flat("gris", "#8090a0"), wall("fondo", "gris", 400), wall("pieza", "rojo", 5, -0.3, 0.6)]), plain = await shoot(k), s = await shoot(k, { focus: "pieza", blur })
    for (const y of [100, 270, 400]) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) near(s.px(x, y)[c], plain.px(x, y)[c], 2, `blur ${blur}, píxel ${x}, ${y}, canal ${c}`)
  }
})

test("la tinta de lo enfocado también se queda nítida donde cae sobre el fondo", { skip }, async () => {
  const k = stage([{ op: "material.create", name: "rojo", color: "#e02020", drawn: { flat: true, ink: "#000000" } }, flat("gris", "#8090a0"), wall("fondo", "gris", 400), wall("pieza", "rojo", 5, -0.3, 0.6)], { drawn: { ink: 12 } }), dark = (s: Shot): number => Array.from({ length: W }, (_, x) => s.lum(x, 270) < 20).filter(Boolean).length
  const a = dark(await shoot(k)), b = dark(await shoot(k, { focus: "pieza", blur: 30 }))
  assert.ok(a >= 4 && b === a, `${a} píxeles de línea sin desenfoque y ${b} con él`)
})

test("algo casi enfocado, un poco más allá del foco, no se corre por el cielo que tiene detrás", { skip }, async () => {
  // La pieza, medio píxel de círculo; el fondo, 12 (entero) o 30 (a tamaño reducido). El borde cae a mitad de un píxel: ahí hay de las dos cosas
  const edge = 0.3 * W + 0.5, k = stage([flat("rojo", "#e02020"), flat("gris", "#8090a0"), wall("fondo", "gris", 400), wall("pieza", "rojo", 5.2, edge / W - 0.5 - 0.3, 0.6)])
  for (const blur of [24, 60]) {
    const s = await shoot(k, { focus: 5, sharp: 0.1, blur })
    for (let x = Math.ceil(edge) + 3; x < W; x++) near(s.px(x, 270)[0], 0x80, 2, `blur ${blur}, a ${x - edge} píxeles del borde`)
    near(s.px(Math.floor(edge) - 4, 270)[0], 0xe0, 2, "la pieza")
  }
})

test("lo que está delante del foco se derrama por encima de lo enfocado, y se ve lo de detrás por su borde", { skip }, async () => {
  const k = stage([flat("rojo", "#e02020"), flat("azul", "#2040e0"), wall("pieza", "azul", 5), wall("barra", "rojo", 2, 0, 0.2)]), s = await shoot(k, { focus: 5, sharp: 0.1, blur: 24 }), edge = Math.round(W * 0.6), y = 270
  // La barra, a 2 m con el foco a 5: su círculo sería de 29 píxeles de los de 1080, y se queda en 18
  const red = (x: number): number => linear(s.px(x, y)[0]) - linear(0x20), full0 = linear(0xe0) - linear(0x20)
  near(red(W / 2) / full0, 1, 0.03, "en medio de la barra")
  near(red(edge) / full0, 0.5, 0.06, "en su borde")
  assert.ok(red(edge + 8) / full0 > 0.08 && red(edge + 24) / full0 < 0.01, `fuera: ${red(edge + 8) / full0} a 8 píxeles y ${red(edge + 24) / full0} a 24`)
  // Lo que no tapa la barra es el azul de la pieza, también donde la barra la tapaba: lo que falta de rojo a un lado del borde es lo que hay al otro
  for (const d of [4, 8, 12]) near((red(edge - 1 - d) + red(edge + d)) / full0, 1, 0.05, `a ${d} píxeles a cada lado`)
  for (let x = 200; x < 340; x++) near(linear(s.px(x, y)[0]) + linear(s.px(x, y)[2]), linear(0xe0) + linear(0x20), 0.025, `en ${x}`)
})

test("`focus` es una distancia o un objeto, y `sharp` lo que sigue nítido alrededor", { skip }, async () => {
  const k = stage([flat("claro", "#ffffff"), flat("negro", "#000000"), wall("fondo", "negro", 40), wall("a", "claro", 5, -0.25, 0.2, 0, 0.2), wall("b", "claro", 20, 0.25, 0.2, 0, 0.2)])
  // Cuántos píxeles tarda en pasar de blanco a negro el borde de cada uno, por fuera
  const soft = (s: Shot, from: number): number => Array.from({ length: 120 }, (_, i) => s.lum(from + i - 60, 270)).filter((v) => v > 8 && v < 247).length
  const at = async (finish: object): Promise<[number, number]> => { const s = await shoot(k, { blur: 30, ...finish }); return [soft(s, Math.round(W * 0.35)), soft(s, Math.round(W * 0.85))] }
  for (const [finish, a, b] of [[{ focus: 5 }, false, true], [{ focus: "a" }, false, true], [{ focus: 20 }, true, false], [{ focus: ["b"] }, true, false], [{ focus: ["a", "b"] }, false, false], [{ focus: 5, sharp: 30 }, false, false]] as const) {
    const [x, y] = await at(finish)
    assert.ok(x > 6 === a && y > 6 === b, `${JSON.stringify(finish)}: ${x} y ${y} píxeles de borde`)
  }
})

test("la bruma va con la distancia: nada antes de `near` y `amount` desde `far`", { skip }, async () => {
  const k = stage([flat("negro", "#000000"), wall("fondo", "negro", 300), wall("medio", "negro", 60, 0, 0.3), wall("cerca", "negro", 8, -0.35, 0.3)]), s = await shoot(k, { haze: { color: "#ffffff", near: 20, far: 100, amount: 0.6 } })
  assert.deepEqual(s.px(Math.round(W * 0.15), 270), [0, 0, 0])
  near(linear(s.px(W / 2, 270)[0]), 0.3, 0.01, "a mitad de camino")
  near(linear(s.px(Math.round(W * 0.85), 270)[0]), 0.6, 0.01, "más allá")
})

test("`shade` oscurece lo enfocado hacia el lado contrario de la luz, y no toca lo demás", { skip }, async () => {
  const k = stage([flat("claro", "#c0c0c0"), wall("fondo", "claro", 100), wall("pieza", "claro", 5, -0.25, 0.5)]), s = await shoot(k, { focus: "pieza", shade: { from: [0.25, 0], color: "#000000", size: 1, amount: 0.5 } })
  near(s.px(135, 2)[0], 0xc0, 1, "junto a la luz")
  near(s.px(135, 537)[0], 0x60, 3, "al otro lado, la mitad")
  assert.ok(s.px(135, 270)[0] < 0xb8 && s.px(135, 270)[0] > 0x70)
  for (const y of [2, 270, 537]) near(s.px(400, y)[0], 0xc0, 1, `el fondo, en ${y}`)
})

test("`light` se derrama desde su sitio, y en lo enfocado lava el borde más que el interior", { skip }, async () => {
  const k = stage([flat("negro", "#101010"), flat("claro", "#ffffff"), wall("fondo", "negro", 100), wall("pieza", "negro", 5, -0.25, 0.5), wall("luna", "claro", 90, 0.3, 0.02, 0.3, 0.02)]), here = { focus: "pieza", light: { from: [0.8, 0.2], color: "#ffffff", size: 0.3, amount: 0.5 } }, s = await shoot(k, here)
  const sky = [[440, 108], [440, 270], [440, 430], [440, 530]].map(([x, y]) => s.lum(x, y))
  near(sky[0], 255 * (1 - (1 - 16 / 255) * 0.5), 3, "donde está la luz")
  assert.ok(sky.every((v, i) => !i || v < sky[i - 1] - 4), `alejándose: ${sky}`)
  near(s.lum(440, 270), 255 * (1 - (1 - 16 / 255) * (1 - 0.5 / (1 + ((162 - 0) / 540 / 0.3) ** 2))), 3, "a un tamaño de distancia, la mitad")
  // El borde de la pieza (x = 270) y su interior, a la misma altura
  const edge = s.lum(267, 108), inside = s.lum(200, 108)
  assert.ok(edge > inside + 25 && inside > 16, `borde ${edge}, interior ${inside}`)
  // Con el nombre de lo que está ahí, lo mismo
  const named = await shoot(k, { ...here, light: { ...here.light, from: "luna" } })
  for (const [x, y] of [[440, 270], [267, 108], [40, 500]]) near(named.lum(x, y), s.lum(x, y), 1, `con "luna", en ${x}, ${y}`)
})

test("`air` multiplica de arriba abajo, `subject` aparta lo enfocado y `screen` aclara; lo que emite no se apaga", { skip }, async () => {
  const k = stage([flat("claro", "#808080"), flat("luz", "#808080", { emissive: "#ffffff", emissiveStrength: 3 }), wall("fondo", "claro", 100), wall("pieza", "claro", 5, -0.25, 0.5), wall("ventana", "luz", 90, 0.4, 0.05, -0.4, 0.05)]), air = { top: "#ffffff", bottom: "#000000", amount: 0.5 }
  const all = await shoot(k, { focus: "pieza", air }), back = await shoot(k, { focus: "pieza", air: { ...air, subject: 0 } }), up = await shoot(k, { air: { bottom: "#ffffff", amount: 0.5, blend: "screen" } })
  for (const x of [100, 350]) (near(all.px(x, 1)[0], 128, 1, "arriba"), near(all.px(x, 270)[0], 96, 1, "en medio"), near(all.px(x, 538)[0], 64, 1, "abajo"))
  near(back.px(100, 538)[0], 128, 1, "lo enfocado")
  near(back.px(350, 538)[0], 64, 1, "el fondo")
  near(up.px(350, 538)[0], 192, 1, "aclarado")
  assert.ok(all.lum(Math.round(W * 0.9), Math.round(W * 0.9)) > 250)
})

test("la difusión se sale de lo claro, y lo oscuro lejos de ello no cambia", { skip }, async () => {
  const k = stage([flat("negro", "#101010"), flat("claro", "#f0f0f0"), wall("fondo", "negro", 100), wall("pieza", "claro", 5, 0, 0.3, 0, 0.3)]), s = await shoot(k, { diffusion: 0.5 })
  const out = [4, 16, 40].map((d) => s.lum(Math.round(W * 0.65) + d, 270))
  assert.ok(out[0] > 36 && out[0] > out[1] + 8 && out[1] > out[2] + 5 && s.lum(10, 10) < 18, `fuera del cuadrado: ${out}; en la esquina, ${s.lum(10, 10)}`)
  // Algo oscuro igual de grande no se derrama
  ok(k.do({ ops: [{ op: "material.update", id: "claro", color: "#404040" }] } as any))
  near((await shoot(k, { diffusion: 0.5 })).lum(Math.round(W * 0.65) + 16, 270), 16, 2, "junto a algo oscuro")
})

test("`glow` rodea lo que emite y solo eso, y hace lo que `bloom`", { skip }, async () => {
  const lamp = (more: object): Kulture => stage([flat("claro", "#ffffff"), flat("luz", "#200000", { emissive: "#ff2020", emissiveStrength: 8 }), wall("punto", "luz", 5, -0.25, 0.1, 0, 0.1), wall("papel", "claro", 5, 0.25, 0.1, 0, 0.1)], more), k = lamp({}), s = await shoot(k, { glow: 0.5 }), old = await shoot(lamp({ bloom: 0.5 }))
  const x = Math.round(W * 0.3) + 10
  assert.ok(s.px(x, 270)[0] > 60 && s.px(x, 270)[2] < s.px(x, 270)[0] / 2, `junto a la luz: ${s.px(x, 270)}`)
  near(s.px(x, 270)[0], old.px(x, 270)[0], 4, "igual que bloom")
  assert.ok(s.px(Math.round(W * 0.8) + 10, 270)[2] < 12, `junto al papel: ${s.px(Math.round(W * 0.8) + 10, 270)}`)
  // Con acabado, el `bloom` de la escena sigue valiendo, y `glow` manda sobre él
  const both = lamp({ bloom: 0.5 })
  near((await shoot(both, { vignette: 0.001 })).px(x, 270)[0], old.px(x, 270)[0], 4, "bloom con otro acabado")
  assert.equal((await shoot(both, { vignette: 0.001, glow: 0 })).px(x, 270)[0], 0)
})

test("el etalonado tiñe cada zona hacia su color sin cambiar lo clara que es; un gris no hace nada", { skip }, async () => {
  const k = stage([flat("oscuro", "#404040"), flat("medio", "#808080"), flat("claro", "#e8e8e8"), wall("a", "oscuro", 5, -0.35, 0.3), wall("b", "medio", 5, 0, 0.3), wall("c", "claro", 5, 0.35, 0.3)]), y = 270, xs = [80, 270, 460], lum = (p: number[]): number => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
  const cool = await shoot(k, { grade: { shadows: "#2040a0", highs: "#ff8000" } }), [a, b, c] = xs.map((x) => cool.px(x, y))
  assert.ok(a[2] > a[0] + 20 && c[0] > c[2] + 12 && Math.abs(b[0] - b[2]) < 10, `${a} · ${b} · ${c}`)
  for (const [p, was] of [[a, 0x40], [b, 0x80], [c, 0xe8]] as const) near(lum(p), was, 2, "lo claro que es")
  const mids = (await shoot(k, { grade: { mids: "#408040" } })).px(270, y)
  assert.ok(mids[1] > mids[0] + 8, `${mids}`)
})

test("viñeta, aberración y grano: las esquinas, los bordes de color y una imagen distinta en cada segundo", { skip }, async () => {
  const k = stage([flat("claro", "#c0c0c0"), flat("negro", "#000000"), wall("fondo", "claro", 100), wall("raya", "negro", 5, 0.42, 0.02), wall("centro", "negro", 5, 0, 0.02), wall("reloj", "negro", 5, 3, 0.02), { op: "anim.tween", target: "reloj", move: [1, 0, 0], start: 0, end: 2 }]), v = await shoot(k, { vignette: 0.5 })
  assert.ok(v.px(200, 270)[0] > 0xb8 && v.px(3, 3)[0] < 0xa0 && v.px(3, 270)[0] > v.px(3, 3)[0] + 8)
  // La raya de la derecha: el rojo se va hacia fuera y el azul hacia dentro; la del centro se queda
  const s = await shoot(k, { split: 12 }), middle = (x0: number, x1: number, c: number): number => { let sum = 0, all = 0; for (let x = x0; x < x1; x++) { const d = 0xc0 - s.px(x, 270)[c]; (sum += d * x), (all += d) } return sum / all }
  const [r, g, b] = [0, 1, 2].map((c) => middle(450, 540, c))
  assert.ok(r > g + 1 && b < g - 1, `la raya está en ${r}, ${g} y ${b}`)
  near(middle(240, 300, 0), middle(240, 300, 2), 0.15, "la del centro")
  const at = (time: number): Promise<Shot> => shoot(k, { grain: 0.5 }, { time }), [one, again, next] = [await at(0.5), await at(0.5), await at(0.5 + 1 / 24)], differ = (p: Shot, q: Shot): number => p.data.reduce((n: number, x: number, i: number) => n + (x !== q.data[i] ? 1 : 0), 0) / p.data.length
  assert.equal(differ(one, again), 0)
  assert.ok(differ(one, next) > 0.4, `cambia el ${100 * differ(one, next)} %`)
  let sum = 0, far = 0
  for (let y = 100; y < 200; y++) for (let x = 100; x < 200; x++) { const d = next.px(x, y)[0] - 0xc0; (sum += d), (far += d * d) }
  assert.ok(Math.abs(sum / 1e4) < 0.4 && Math.sqrt(far / 1e4) > 1 && Math.sqrt(far / 1e4) < 8, `media ${sum / 1e4}, desvío ${Math.sqrt(far / 1e4)}`)
  // Sin grano, el tiempo no cambia nada
  assert.equal(differ(await shoot(k, { vignette: 0.5, split: 2 }, { time: 0.5 }), await shoot(k, { vignette: 0.5, split: 2 }, { time: 0.6 })), 0)
})

test("un trozo con acabado sale igual que en la imagen entera, también lo que entra borroso de fuera", { skip }, async () => {
  const k = full(), finish = { focus: "pieza", blur: 24, light: { from: [0.8, 0.2] }, shade: { from: [0.8, 0] }, air: { top: "#8090c0", bottom: "#304060" }, vignette: 0.5, split: 4, grain: 0.3, grade: { shadows: "#203060" } }, whole = await shoot(k, finish), part = await shoot(k, finish, { crop: [0.4, 1 / 3, 0.9, 5 / 6] })
  assert.deepEqual([part.w, part.h], [W / 2, W / 2])
  let most = 0
  for (let y = 0; y < part.h; y++) for (let x = 0; x < part.w; x++) for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(part.px(x, y)[c] - whole.px(x + 216, y + 180)[c]))
  assert.ok(most <= 6, `hasta ${most} niveles de diferencia`)
})

test("sobre fondo transparente, lo borroso se deshace en transparencia y el color no se ensucia", { skip }, async () => {
  const k = stage([flat("rojo", "#e02020"), wall("pieza", "rojo", 50, 0, 0.4, 0, 0.4)]), s = await shoot(k, { focus: 2, blur: 30, diffusion: 0.01 }, { background: "transparent" }), edge = Math.round(W * 0.7), alphas = [-20, 0, 20].map((d) => s.px(edge + d, 270)[3])
  assert.ok(alphas[0] > 250 && Math.abs(alphas[1] - 128) < 14 && alphas[2] < 3, `${alphas}`)
  near(s.px(edge, 270)[0], 0xe0, 5, "el rojo del borde")
})

test("los ajustes se guardan y se cambian de uno en uno, también dentro de cada grupo", () => {
  const k = stage([]), set = (finish: unknown): void => void ok(k.do({ ops: [{ op: "scene.set", drawn: { finish } }] } as any)), now = (): any => k.doc.state.scene.drawn!.finish
  set({ focus: 4, blur: 3, light: { from: [0.5, 0.2], amount: 0.4 } })
  set({ blur: 5, light: { amount: 0.2 }, grain: 0.1 })
  assert.deepEqual(now(), { focus: 4, blur: 5, light: { from: [0.5, 0.2], amount: 0.2 }, grain: 0.1 })
  ok(k.do({ ops: [{ op: "scene.set", drawn: { ink: 3 } }] } as any))
  assert.equal(now().blur, 5)
  ok(k.io({ action: "save", file: "acabado" } as any))
  ok(k.io({ action: "open", file: "acabado", force: true } as any))
  assert.deepEqual(now().light, { from: [0.5, 0.2], amount: 0.2 })
  set({ light: null })
  assert.equal(now().light, undefined)
  set(null)
  assert.deepEqual([now(), k.doc.state.scene.drawn!.ink], [undefined, 3])
  assert.equal(withFinish({ blur: 2 }, null), null)
})

test("los errores dicen qué falta y qué vale", async () => {
  const bad = (finish: unknown, re: RegExp): void => assert.throws(() => readSheet({ finish }), (e: any) => (assert.match(`${e.message} ${e.details?.path} ${e.details?.hint ?? ""}`, re), true))
  bad(3, /entre llaves/)
  bad({ difusion: 0.3 }, /no tiene "difusion".*drawn\.finish\.difusion.*¿Quisiste decir "diffusion"/s)
  bad({ blur: 400 }, /va de 0 a 60/)
  bad({ focus: [] }, /metros desde la cámara, o el id/)
  bad({ focus: -2 }, /metros desde la cámara/)
  bad({ haze: { color: "blancuzco" } }, /es un color.*drawn\.finish\.haze\.color/s)
  bad({ light: { from: [0.5] } }, /un sitio de la imagen/)
  bad({ light: { from: [9, 0] } }, /un sitio de la imagen/)
  bad({ air: { blend: "add" } }, /"multiply" o "screen"/)
  bad({ grade: { middle: "red" } }, /shadows, mids, highs/)
  const k = stage([]), set = (finish: object, re: RegExp): void => { const r = k.do({ ops: [{ op: "scene.set", drawn: { finish } }] } as any) as any; assert.equal(r.ok, false); assert.match(`${r.error.message} ${r.error.path}`, re) }
  set({ light: { amount: 0.3 } }, /le falta `from`/)
  set({ haze: { color: "red" } }, /le falta `far`/)
  set({ haze: { color: "red", near: 10, far: 5 } }, /`far` va más lejos que `near`/)
  if (skip) return
  const fails = (finish: object, re: RegExp): Promise<void> => assert.rejects(k.render({ drawn: { finish }, width: 64 }), (e: any) => (assert.match(`${e.message} ${e.details?.path} ${e.details?.hint ?? ""}`, re), true))
  await fails({ blur: 4 }, /qué sale nítido.*drawn\.finish\.focus/s)
  await fails({ blur: 4, focus: "nadie" }, /No existe "nadie"/)
  await fails({ light: { from: "luna" } }, /No existe "luna".*drawn\.finish\.light\.from/s)
})
