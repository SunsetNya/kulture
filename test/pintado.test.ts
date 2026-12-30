// La escena pintada (`drawn: { paint }`): cielo con nubes, sombra del color del cielo, agua, ojo de pez, viento y pincelada. Y lo que hizo falta para montarla: un color por
// punto al construir una malla y copias en sitios exactos.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { rmSync } from "node:fs"
import type { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { onSky } from "../src/draw/finish.ts"
import { gustAt, leaning } from "../src/draw/sway.ts"
import { readImage } from "../src/io/image.ts"
import { sharedTexture } from "../src/tex/prepare.ts"
import { fresh, ok } from "./ayuda.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, open: Kulture[] = []
after(async () => {
  for (const k of open) (await k.close(), rmSync(k.root, { recursive: true, force: true }))
  await closeGpu()
})
const no = (r: any): { message: string } => { assert.equal(r.ok, false, "tenía que fallar"); return r.error }
const stage = (ops: object[], drawn: object = {}, cam: object = {}): Kulture => {
  const k = fresh()
  open.push(k)
  ok(k.do({ ops: [{ op: "camera.create", name: "c", at: [0, -5, 1.5], lookAt: [0, 0, 1.5], lens: 24, active: true, ...cam }, { op: "scene.set", drawn: { paint: { sky: { fine: 0.15, wisps: 0, sun: [40, 45], sunSize: 0, halo: 0, clouds: [] } }, ...drawn } }, ...ops] }))
  return k
}
type Shot = { at: (x: number, y: number) => number[]; w: number; h: number; data: Uint8Array | Uint8ClampedArray; mean: (x0: number, y0: number, x1: number, y1: number) => number[] }
async function shoot(k: Kulture, more: object = {}): Promise<Shot> {
  const i = readImage(ok(await k.render({ drawn: true, width: 240, aspect: 1, ...more })).png), px = (x: number, y: number): number[] => [0, 1, 2].map((c) => i.data[(y * i.width + x) * i.channels + c])
  return { w: i.width, h: i.height, data: i.data as Uint8Array, at: (x, y) => px(Math.floor(x * i.width), Math.floor(y * i.height)), mean: (x0, y0, x1, y1) => { const s = [0, 0, 0]; let n = 0; for (let y = Math.floor(y0 * i.height); y < y1 * i.height; y++) for (let x = Math.floor(x0 * i.width); x < x1 * i.width; x++) { px(x, y).forEach((v, c) => (s[c] += v)); n++ } return s.map((v) => v / n) } }
}
const light = (c: number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], apart = (a: Shot, b: Shot): number => { let s = 0; for (let i = 0; i < a.data.length; i++) s += Math.abs(a.data[i] - b.data[i]); return s / a.data.length }
const GROUND = [{ op: "material.create", name: "arena", color: "#e8d8b0" }, { op: "mesh.plane", name: "suelo", size: [60, 60], material: "arena" }]

test("donde no hay nada se ve el cielo, más oscuro arriba, y una nube es clara y está donde se dijo", { skip }, async () => {
  const bare = await shoot(stage([])), k = stage([], { paint: { sky: { fine: 0.25, wisps: 0, sun: [-60, 50], sunSize: 0, halo: 0, clouds: [{ kind: "heap", at: [0, 4], size: 26, seed: 3 }] } } }), cloud = await shoot(k)
  assert.ok(light(bare.at(0.5, 0.05)) < light(bare.at(0.5, 0.45)) - 25, "el azul de arriba es más hondo que el del horizonte")
  assert.ok(bare.at(0.5, 0.2)[2] > bare.at(0.5, 0.2)[0] + 60, "y es azul")
  assert.ok(light(cloud.mean(0.4, 0.28, 0.6, 0.4)) > light(bare.mean(0.4, 0.28, 0.6, 0.4)) + 40, "la nube aclara el centro")
  assert.ok(Math.abs(light(cloud.at(0.03, 0.05)) - light(bare.at(0.03, 0.05))) < 8, "y la esquina se queda como estaba")
})

test("la sombra cae de verdad y tira al azul; `shade` de un material manda en la suya", { skip }, async () => {
  const s = await shoot(stage([...GROUND, { op: "mesh.box", name: "caja", size: [1, 1, 1.4], at: [0, 0, 0.7], material: "arena" }], { sun: [0.9, 0, 0.6] }))
  const lit = s.at(0.85, 0.75), dark = s.at(0.34, 0.7)
  assert.ok(light(dark) < 0.75 * light(lit), `${dark} frente a ${lit}`)
  assert.ok(dark[2] / dark[0] > (lit[2] / lit[0]) * 1.2, "la sombra es más azul que lo que está al sol")
  const face = (shade: string): Promise<Shot> => shoot(stage([{ op: "material.create", name: "m", color: "#ffffff", drawn: { shade } }, { op: "mesh.sphere", name: "b", radius: 1, at: [0, 0, 1.5], material: "m" }], { sun: [1, 0.2, 0.1] })), red = await face("#ff8080"), blue = await face("#8080ff")
  assert.ok(red.at(0.4, 0.5)[0] > red.at(0.4, 0.5)[2] + 30 && blue.at(0.4, 0.5)[2] > blue.at(0.4, 0.5)[0] + 30, `${red.at(0.4, 0.5)} y ${blue.at(0.4, 0.5)}`)
})

test("la sombra de una bola no sale a escalones donde se acaba la luz", { skip }, async () => {
  // Pocas caras y suavizada: los triángulos del borde se tapaban unos a otros
  const s = await shoot(stage([{ op: "material.create", name: "m", color: "#ffffff", drawn: { soft: 0.02 } }, { op: "mesh.sphere", name: "b", radius: 1.4, segments: 28, rings: 18, at: [0, 0, 1.5], material: "m" }], { sun: [1, 0, 0] })), edge: number[] = []
  for (let y = 0.35; y <= 0.65; y += 0.01) { let x = 0.3; while (x < 0.7 && light(s.at(x, y)) < 200) x += 1 / 240; edge.push(x) }
  const jumps = edge.slice(1).map((x, i) => Math.abs(x - edge[i]) * 240)
  assert.ok(Math.max(...jumps) <= 6, `el borde salta ${jumps.map((j) => j.toFixed(0))} píxeles`)
})

test("el agua enseña su fondo donde cubre poco, se cierra en lo hondo, y no le hace sombra", { skip }, async () => {
  const sea = (deep: number): object[] => [{ op: "material.create", name: "arena", color: "#f0e0b8" }, { op: "material.create", name: "agua", color: "#ffffff", drawn: { water: { clear: 1.5, high: 0.02, sheen: 0, glow: 0, deep: "#003070" } } }, { op: "mesh.plane", name: "fondo", size: [40, 40], at: [0, 0, -deep], material: "arena" }, { op: "mesh.plane", name: "mar", size: [40, 40], material: "agua" }]
  const [low, high] = [await shoot(stage(sea(0.1), {}, { lookAt: [0, 0, 0] })), await shoot(stage(sea(8), {}, { lookAt: [0, 0, 0] }))]
  assert.ok(light(low.mean(0.3, 0.6, 0.7, 0.9)) > 130, `con un palmo de agua, la arena: ${low.mean(0.3, 0.6, 0.7, 0.9).map(Math.round)}`)
  assert.ok(light(high.mean(0.3, 0.6, 0.7, 0.9)) < 80, `con ocho metros, lo hondo: ${high.mean(0.3, 0.6, 0.7, 0.9).map(Math.round)}`)
})

test("con agua o con viento la imagen cambia con el segundo; sin ellos no hay segundo que pedir", { skip }, async () => {
  const k = stage([{ op: "material.create", name: "agua", color: "#ffffff", drawn: { water: { high: 0.2 } } }, { op: "mesh.plane", name: "mar", size: [40, 40], material: "agua" }])
  assert.ok(apart(await shoot(k, { time: 0.5 }), await shoot(k, { time: 1.5 })) > 1, "las ondas se han movido")
  assert.ok(apart(await shoot(k, { time: 0.5 }), await shoot(k, { time: 0.5 })) === 0, "y en el mismo segundo, siempre la misma")
  await assert.rejects(async () => ok(await stage(GROUND).render({ drawn: true, width: 100, time: 1 })), /Nada se mueve/)
})

test("el ojo de pez curva el horizonte y pone el sol donde toca", { skip }, async () => {
  const k = stage(GROUND, {}, { at: [0, -5, 1.5], lookAt: [0, 5, -2.5] }), line = (s: Shot, x: number): number => { let y = 0; while (y < 0.98 && s.at(x, y)[2] > s.at(x, y)[0]) y += 1 / 240; return y }
  const flat = await shoot(k), round = await shoot(k, { drawn: { paint: { fisheye: 150 } } })
  assert.ok(Math.abs(line(flat, 0.05) - line(flat, 0.5)) < 0.02, "con la lente de siempre es una raya")
  assert.ok(line(round, 0.05) - line(round, 0.5) > 0.03, `con ojo de pez cae por los lados: ${line(round, 0.05)} y ${line(round, 0.5)}`)
})
test("dónde cae el sol en la imagen, con las dos lentes", () => {
  const cam: any = { forward: [0, 1, 0], right: [1, 0, 0], up: [0, 0, 1], tanX: 0.5, tanY: 1, crop: null }
  assert.deepEqual(onSky([0, 1, 0], 0, cam), [0.5, 0.5])
  assert.equal(onSky([0, -1, 0], 0, cam), null, "detrás, con la lente de siempre, no está")
  const r = onSky([0, Math.cos(0.5), Math.sin(0.5)], 120, cam)!
  assert.ok(Math.abs(r[1] - (0.5 - 0.5 * (0.5 / (Math.PI / 3)))) < 1e-9, "en el ojo de pez, la altura es el ángulo")
})

test("el sol en la lente aclara la imagen y se apaga si algo lo tapa", { skip }, async () => {
  const sky = { paint: { sky: { fine: 0.4, wisps: 0, halo: 0, sun: [0, 12], sunSize: 2 } } }, wall = [{ op: "mesh.box", name: "muro", size: [1.4, 0.1, 1.4], at: [0, -2, 2.1] }], flare = { finish: { flare: { amount: 1, ghosts: 0 } } }
  const gain = async (ops: object[]): Promise<number> => light((await shoot(stage(ops, { ...sky, ...flare }))).mean(0, 0, 1, 0.5)) - light((await shoot(stage(ops, sky))).mean(0, 0, 1, 0.5)), free = await gain([]), hid = await gain(wall)
  assert.ok(free > 2, `a la vista aclara ${free.toFixed(2)}`)
  assert.ok(Math.abs(hid) < 0.2, `tapado no hace nada: ${hid.toFixed(2)}`)
})
test("la pincelada junta lo menudo sin emborronar un borde", { skip }, async () => {
  const k = stage([{ op: "material.create", name: "m", color: "#808080", layers: [{ name: "motas", set: { color: "#c0c0c0" }, mask: { noise: { size: 0.018 }, coverage: 0.5 } }] }, { op: "mesh.box", name: "p", size: [2, 0.1, 6], at: [-1, 0, 1.5], material: "m" }]), rough = (s: Shot): number => { let t = 0; for (let y = 0.3; y < 0.7; y += 1 / s.h) t += Math.abs(light(s.at(0.25, y)) - light(s.at(0.25, y + 1 / s.h))); return t }, step = (s: Shot): number => Math.max(...Array.from({ length: 24 }, (_, i) => Math.abs(light(s.at(0.45 + i / 240, 0.2)) - light(s.at(0.45 + (i + 1.5) / 240, 0.2)))))
  const [plain, dabbed] = [await shoot(k, { width: 700 }), await shoot(k, { width: 700, drawn: { finish: { brush: 0.8 } } })]
  assert.ok(rough(dabbed) < 0.75 * rough(plain), `lo menudo: ${rough(dabbed).toFixed(0)} frente a ${rough(plain).toFixed(0)}`)
  assert.ok(step(dabbed) > 0.6 * step(plain), `el borde: ${step(dabbed).toFixed(0)} frente a ${step(plain).toFixed(0)}`)
})

test("el viento inclina por la altura y deja el pie en su sitio; quien no lleva `sway`, quieto", () => {
  const k = fresh()
  open.push(k)
  ok(k.do({ ops: [{ op: "material.create", name: "hierba", drawn: { sway: 0.5 } }, { op: "material.create", name: "piedra" }, { op: "mesh.box", name: "a", size: [0.1, 0.1, 1], material: "hierba" }, { op: "mesh.box", name: "b", size: [0.1, 0.1, 1], material: "piedra" }] }))
  const st = k.doc.state, w = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1] as any, lean = leaning(st, { to: [4, 0] }, 1)!, m = lean(st.objects.get("a")!, w)
  assert.deepEqual([m[12], m[13], m[14]], [3, 4, 5], "el pie no se mueve")
  assert.ok(m[8] > 0.02 && m[10] < 1 && m[10] > 0.8, `lo alto se va con el viento: ${m[8]}`)
  assert.equal(lean(st.objects.get("b")!, w), w)
  assert.equal(leaning(st, undefined, 1), null)
  assert.notDeepEqual(gustAt(0, 0, 1, [4, 0], 6), gustAt(9, 0, 1, [4, 0], 6), "la racha no llega a la vez a todas partes")
})

test("mesh.build { colors }: cada punto con su color, y se ve sin tocar el material", { skip }, async () => {
  const quad = { op: "mesh.build", name: "q", points: [[-2, 0, 0], [2, 0, 0], [2, 0, 3], [-2, 0, 3]], faces: [[0, 1, 2, 3]], colors: ["#ff0000", "#ff0000", [0, 0, 1], [0, 0, 1]] }, s = await shoot(stage([{ op: "material.create", name: "m", color: "#ffffff", drawn: { flat: true } }, { ...quad, material: "m" }]))
  assert.ok(s.at(0.5, 0.67)[0] > s.at(0.5, 0.67)[2] + 40 && s.at(0.5, 0.33)[2] > s.at(0.5, 0.33)[0] + 40, `${s.at(0.5, 0.67)} abajo y ${s.at(0.5, 0.33)} arriba`)
  const k = fresh()
  open.push(k)
  assert.match(no(k.do({ ops: [{ ...quad, colors: ["#ff0000"] }] })).message, /uno? .*color por punto|un color por punto/)
  assert.match(no(k.do({ ops: [{ ...quad, colors: ["rojo", "#ff0000", "#ff0000", "#ff0000"] }] })).message, /no es un color/)
})

test("object.plant pone cada copia en su sitio, con su giro, su tamaño y su inclinación, y todas comparten la forma", () => {
  const k = fresh()
  open.push(k)
  const r = ok(k.do({ ops: [{ op: "mesh.box", name: "a", size: [1, 1, 1] }, { op: "mesh.sphere", name: "b", radius: 0.5 }, { op: "object.plant", name: "copias", source: ["a", "b"], places: [{ at: [1, 2, 3], of: 0 }, { at: [5, 0, 0], turn: 90, scale: [1, 2, 3], of: 1 }, { at: [0, 0, 9], tilt: [90, 0], of: 0 }] }] })) as any
  assert.equal(r.results[2].copies, 3)
  const st = k.doc.state, kids = [...st.objects.values()].filter((o) => o.parent === "copias")
  assert.equal(kids.length, 3)
  assert.deepEqual(kids[0].t.map((x) => Math.round(x * 1e6) / 1e6), [1, 2, 3])
  assert.equal(kids[0].mesh, st.objects.get("a")!.mesh, "la misma malla, no otra igual")
  assert.deepEqual(kids[1].s.map((x) => Math.round(x * 1e6) / 1e6), [1, 2, 3])
  assert.ok(Math.abs(kids[1].r[2] - 90) < 1e-6 && Math.abs(kids[2].r[0] - 90) < 1e-6)
  assert.equal(st.objects.get("a")!.visible, false, "el original se oculta")
  assert.match(no(k.do({ ops: [{ op: "object.plant", source: "b", places: [[1, 2]] }] })).message, /places\[0\]/)
  assert.match(no(k.do({ ops: [{ op: "object.plant", source: "b", places: [{ at: [0, 0, 0], of: 4 }] }] })).message, /original que no hay/)
})

test("lo que se pide mal se explica: una nube que no existe, un número fuera, una clave que no es", () => {
  const k = fresh(), bad = (paint: object): string => no(k.do({ ops: [{ op: "scene.set", drawn: { paint } }] })).message
  open.push(k)
  assert.match(bad({ sky: { clouds: [{ kind: "torre" }] } }), /tower/)
  assert.match(bad({ fisheye: 400 }), /220/)
  assert.match(bad({ nubes: [] }), /nubes/)
  ok(k.do({ ops: [{ op: "scene.set", drawn: { paint: { haze: 100, sky: { mist: 0.2 } } } }, { op: "scene.set", drawn: { paint: { sky: { wisps: 0.1 } } } }] }))
  assert.deepEqual([k.doc.state.scene.drawn!.paint!.haze, k.doc.state.scene.drawn!.paint!.sky], [100, { mist: 0.2, wisps: 0.1 }], "se cambia de uno en uno, también dentro del cielo")
})

test("lo que se dibuja se queda en la tarjeta: al moverlo o cambiarlo de forma, la imagen siguiente es la de una escena hecha de nuevo", { skip }, async () => {
  const wall = (x: number): number[][] => [[x - 1, 0, 0.5], [x + 1, 0, 0.5], [x + 0.6, 0, 2.5], [x - 0.6, 0, 2.5]], quad = (x: number) => ({ op: "mesh.build", name: "q", points: wall(x), faces: [[0, 1, 2, 3]], material: "m" }), mat = { op: "material.create", name: "m", color: "#d04030" }, ball = { op: "mesh.sphere", name: "b", radius: 0.4, at: [-1.5, 0, 1], material: "m" }
  const k = stage([...GROUND, mat, quad(-1), ball])
  await shoot(k)
  ok(k.do({ ops: [{ op: "object.delete", target: "q" }, quad(0.8), { op: "object.transform", target: "b", move: [3.3, 0, 1] }] }))
  const after = await shoot(k), fresh2 = await shoot(stage([...GROUND, mat, quad(0.8), { ...ball, at: [1.8, 0, 2] }]))
  assert.ok(apart(after, fresh2) < 0.05, `se separan ${apart(after, fresh2)}`)
})

test("los puntos que se ahorran no se notan: igual que pintándolos todos", { skip }, async () => {
  const k = stage([...GROUND, { op: "material.create", name: "hoja", color: "#5aa03c", drawn: { through: "#d2ea62" } }, { op: "mesh.sphere", name: "b", radius: 0.7, at: [-0.8, 0, 1.2], material: "hoja" }, ...Array.from({ length: 14 }, (_, i) => ({ op: "mesh.box", name: `v${i}`, size: [0.012, 0.012, 2.4], at: [0.2 + i * 0.11, 0, 1.2], material: "hoja" }))]), few = await shoot(k, { width: 480 }), all = await shoot(k, { width: 480, drawn: { fine: 6 } })
  const s = (() => { let t = 0; for (let i = 0; i < few.data.length; i++) t += (few.data[i] - all.data[i]) ** 2; return 10 * Math.log10(65025 / (t / few.data.length)) })()
  assert.ok(s > 36, `${s.toFixed(1)} dB con varillas de un píxel y pico`)
})

test("mil copias de un material liso comparten receta aunque cada una tenga su tamaño; con un dibujo que depende del sitio, no", () => {
  const k = fresh(), places = Array.from({ length: 30 }, (_, i) => ({ at: [i, 0, 0], scale: 1 + i * 0.03 }))
  open.push(k)
  ok(k.do({ ops: [{ op: "material.create", name: "liso", color: "#40a040" }, { op: "material.create", name: "motas", color: "#40a040", layers: [{ name: "m", set: { color: "#ffffff" }, mask: { noise: { size: 0.1 }, coverage: 0.5 } }] }, { op: "mesh.box", name: "a", size: [1, 1, 1], material: "liso" }, { op: "mesh.box", name: "b", size: [1, 1, 1], material: "motas" }, { op: "object.plant", name: "as", source: "a", places }, { op: "object.plant", name: "bs", source: "b", places }] }))
  const st = k.doc.state, preps = (g: string): number => new Set([...st.objects.values()].filter((o) => o.parent === g).map((o) => sharedTexture(st, o))).size
  assert.equal(preps("as"), 1)
  assert.equal(preps("bs"), 30)
})
