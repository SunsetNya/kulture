// La escena dibujada, como en un anime: tonos planos de color exacto, un corte limpio entre luz y sombra, y tinta donde una cosa tapa a otra.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { rmSync } from "node:fs"
import type { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { penOf, readLook, readSheet } from "../src/draw/pens.ts"
import { readImage } from "../src/io/image.ts"
import { fresh, ok } from "./ayuda.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, open: Kulture[] = []
after(async () => {
  for (const k of open) (await k.close(), rmSync(k.root, { recursive: true, force: true }))
  await closeGpu()
})
const W = 240
/** Una escena por una cámara de frente, sin perspectiva: 1 metro, `W` píxeles. */
const stage = (ops: object[], drawn: object = {}): Kulture => {
  const k = fresh()
  open.push(k)
  ok(k.do({ ops: [{ op: "camera.create", name: "c", at: [0, -5, 0], lookAt: [0, 0, 0], ortho: 1, active: true }, { op: "scene.set", background: "#ffffff", aspect: 1, drawn: { sun: [-0.6, -0.6, 0.53], ink: 0, ...drawn } }, ...ops] } as any))
  return k
}
type Shot = { at: (x: number, y: number) => string; count: Map<string, number>; row: (y: number) => string[]; info: any; w: number; h: number; alpha: (x: number, y: number) => number }
/** `at`: el color en un punto de la imagen, de 0 a 1. `count`: cuántos píxeles hay de cada color. */
async function shoot(k: Kulture, more: object = {}): Promise<Shot> {
  const r = ok(await k.render({ drawn: true, width: W, ...more })), i = readImage(r.png), hex = (x: number, y: number): string => "#" + [0, 1, 2].map((c) => i.data[(y * i.width + x) * i.channels + c].toString(16).padStart(2, "0")).join(""), count = new Map<string, number>()
  for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width; x++) count.set(hex(x, y), (count.get(hex(x, y)) ?? 0) + 1)
  return { at: (x, y) => hex(Math.floor(x * i.width), Math.floor(y * i.height)), count, row: (y) => Array.from({ length: i.width }, (_, x) => hex(x, Math.floor(y * i.height))), info: r.info, w: i.width, h: i.height, alpha: (x, y) => (i.channels === 4 ? i.data[(Math.floor(y * i.height) * i.width + Math.floor(x * i.width)) * 4 + 3] : 255) }
}
const BALL = { op: "mesh.sphere", name: "bola", radius: 0.3, segments: 96, rings: 64, material: "azul" }, BLUE = { op: "material.create", name: "azul", color: "#3f7fd0", drawn: { shade: "#24407a" } }
const tone = (c: string): number => (parseInt(c.slice(1, 3), 16) + parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5, 7), 16)) / 3

test("una bola es dos manchas: su color exacto a la luz y el de sombra que se pidió, sin nada en medio", { skip }, async () => {
  const s = await shoot(stage([BLUE, BALL])), body = [...s.count].filter(([c]) => c !== "#ffffff").reduce((n, [, x]) => n + x, 0)
  assert.equal(s.at(0.4, 0.4), "#3f7fd0")
  assert.equal(s.at(0.68, 0.66), "#24407a")
  assert.ok(((s.count.get("#3f7fd0") ?? 0) + (s.count.get("#24407a") ?? 0)) / body > 0.92, `lo demás, solo los bordes: ${JSON.stringify([...s.count].sort((a, b) => b[1] - a[1]).slice(0, 6))}`)
})

test("la tinta rodea lo que se ve, engorda con `ink` y no aparece en mitad de una superficie lisa", { skip }, async () => {
  const dark = (row: string[]): number => row.filter((c) => tone(c) < 60).length
  const thin = await shoot(stage([BLUE, BALL], { ink: 9 })), fat = await shoot(stage([BLUE, BALL], { ink: 27 }))
  const [a, b] = [dark(thin.row(0.5)), dark(fat.row(0.5))]
  assert.ok(a >= 3 && a <= 9 && b > 2 * a, `${a} y ${b} píxeles de línea en la fila del medio`)
  // Por dentro, ni una mota: cada fila entra y sale de la línea dos veces
  for (const y of [0.35, 0.45, 0.55, 0.65]) {
    const row = thin.row(y).map((c) => tone(c) < 60), turns = row.filter((v, i) => i && v !== row[i - 1]).length
    assert.equal(turns, 4, `a ${y} de altura la línea empieza y acaba ${turns} veces`)
  }
})

test("lo pintado encima no lleva contorno, y dos regiones de una pieza sí", { skip }, async () => {
  const slab = { op: "mesh.box", name: "tabla", size: [0.8, 0.05, 0.8], segments: [2, 1, 1], material: "claro" }, light = { op: "material.create", name: "claro", color: "#d0d0d0", drawn: { ink: "#000000", seam: 1 } }
  const patch = { op: "mesh.box", name: "ojo", size: [0.3, 0.002, 0.3], at: [0, -0.026, 0], material: "rojo" }, red = (w: number): object => ({ op: "material.create", name: "rojo", color: "#d02020", drawn: { inkWidth: w, touch: 1, flat: true } })
  const blacks = (s: Shot): number => s.row(0.5).slice(40, 200).filter((c) => tone(c) < 40).length
  assert.equal(blacks(await shoot(stage([light, slab, red(0), patch], { ink: 9 }))), 0)
  assert.ok(blacks(await shoot(stage([light, slab, red(1), patch], { ink: 9 }))) > 0)
  // La misma tabla, con una mitad de otra región
  const halves = [light, slab, { op: "mesh.region", target: "tabla", faces: { where: "c.x > 0" }, name: "media" }]
  assert.ok(blacks(await shoot(stage(halves, { ink: 9 }))) > 0)
  assert.equal(blacks(await shoot(stage([...halves, { op: "material.update", id: "claro", drawn: { seam: 0 } }], { ink: 9 }))), 0)
})

test("una cosa da sombra de corte limpio sobre otra, y con `shadows: false` no la recoge", { skip }, async () => {
  const wall = { op: "mesh.box", name: "pared", size: [2, 0.02, 2], material: "claro" }, bar = { op: "mesh.box", name: "barra", size: [0.1, 0.1, 0.4], at: [0, -0.2, 0], material: "azul" }
  const at = async (more: object): Promise<string> => (await shoot(stage([BLUE, { op: "material.create", name: "claro", color: "#e0e0e0", drawn: { shade: "#707070", ...more } }, wall, bar]))).at(0.7, 0.62)
  assert.equal(await at({}), "#707070")
  assert.equal(await at({ shadows: false }), "#e0e0e0")
})

test("`flat` da su color exacto de espaldas a la luz, y `tint` tiñe la hoja entera", { skip }, async () => {
  const ink = { op: "material.create", name: "azul", color: "#8a2be2", drawn: { flat: true } }
  const s = await shoot(stage([ink, BALL]))
  assert.deepEqual([s.at(0.4, 0.4), s.at(0.68, 0.66)], ["#8a2be2", "#8a2be2"])
  assert.notEqual((await shoot(stage([ink, BALL], { tint: "#8080ff" }))).at(0.5, 0.5), "#8a2be2")
})

test("lo que brilla se derrama alrededor con `bloom`, también sobre fondo transparente", { skip }, async () => {
  const lamp = [{ op: "material.create", name: "azul", color: "#200000", emissive: "#ff2020", emissiveStrength: 8, drawn: { flat: true } }, { ...BALL, radius: 0.1 }]
  const off = await shoot(stage(lamp), { background: "#101010", bloom: 0 }), on = await shoot(stage(lamp), { background: "#101010", bloom: 0.5 })
  assert.equal(off.at(0.5, 0.36), "#101010")
  assert.ok(parseInt(on.at(0.5, 0.36).slice(1, 3), 16) > 40, on.at(0.5, 0.36))
  const clear = await shoot(stage(lamp), { background: "transparent", bloom: 0.5 })
  assert.ok(clear.alpha(0.5, 0.5) === 255 && clear.alpha(0.5, 0.36) > 5 && clear.alpha(0.5, 0.36) < 250 && clear.alpha(0.02, 0.02) < 5)
})

test("un trozo (`crop`) sale igual que en la imagen entera", { skip }, async () => {
  const k = stage([BLUE, BALL], { ink: 9 }), whole = await shoot(k), part = await shoot(k, { crop: [0.25, 0.25, 0.75, 0.75] })
  let off = 0
  for (let y = 0.05; y < 1; y += 0.1) for (let x = 0.05; x < 1; x += 0.1) if (Math.abs(tone(part.at(x, y)) - tone(whole.at(0.25 + x / 2, 0.25 + y / 2))) > 24) off++
  assert.ok(part.w === W / 2 && off <= 4, `${part.w} de ancho, ${off} puntos distintos de 100`)
})

test("los ajustes se guardan, se cambian de uno en uno y se quitan; lo que no se diga sale del color", () => {
  const k = stage([BLUE]), look = () => k.doc.state.materials.get("azul")!.drawn
  ok(k.do({ ops: [{ op: "material.update", id: "azul", drawn: { ink: "red" } }] } as any))
  assert.deepEqual(look(), { shade: "#24407a", ink: look()!.ink })
  ok(k.do({ ops: [{ op: "scene.set", drawn: { ink: 3 } }] } as any))
  assert.deepEqual(k.doc.state.scene.drawn, { sun: [-0.6, -0.6, 0.53], ink: 3 })
  ok(k.io({ action: "save", file: "dibujo" } as any))
  ok(k.io({ action: "open", file: "dibujo", force: true } as any))
  assert.deepEqual([look()!.shade, k.doc.state.scene.drawn!.ink], ["#24407a", 3])
  ok(k.do({ ops: [{ op: "material.update", id: "azul", drawn: null }, { op: "scene.set", drawn: null }] } as any))
  assert.deepEqual([look(), k.doc.state.scene.drawn], [undefined, undefined])
  const p = penOf({ color: "#808080" })
  assert.ok(p.shade.every((v) => v < 0.6) && p.line.every((v) => v < 0.02) && !p.flat && p.rimWidth === 0)
})

test("los errores dicen qué hay y qué no", async () => {
  const bad = (f: () => unknown, re: RegExp): void => assert.throws(f, (e: any) => (assert.match(`${e.message} ${e.details?.hint ?? ""}`, re), true))
  bad(() => readLook({ sombra: "red" }), /no tiene "sombra".*shade/s)
  bad(() => readLook({ shade: "rojizo" }), /es un color/)
  bad(() => readLook({ cut: 4 }), /va de -1 a 1/)
  bad(() => readLook({ flat: 1 }), /true o false/)
  bad(() => readSheet({ sun: [0, 0, 0] }), /dirección/)
  bad(() => readSheet({ ink: -1 }), /va de 0 a 60/)
  bad(() => readSheet(3), /entre llaves/)
  const k = stage([])
  await assert.rejects(k.render({ drawn: true, samples: 64 }), (e: any) => (assert.match(e.message, /`samples`: un dibujo no sigue la luz/), true))
  if (!skip) await assert.rejects(k.render({ drawn: true, background: "environment", width: 64 }), (e: any) => (assert.match(e.message, /entorno de fondo/), true))
  else await assert.rejects(k.render({ drawn: true }), (e: any) => (assert.match(e.message, /necesita la tarjeta/), true))
})

test("ni una mota: un rayo que se cuela por un vértice y da en el otro lado de la pieza no deja un punto de tinta", { skip }, async () => {
  // De espaldas a la luz todo es del mismo tono: lo único que delata a esos puntos es que están más lejos
  const k = stage([BLUE, { ...BALL, radius: 0.15, segments: 64, rings: 60, smooth: 180, at: [0.03, 0, 1.7] }, { op: "camera.create", name: "ojo", at: [-0.95, -1.15, 1.72], lookAt: [0, 0, 1.7], lens: 135 }], { ink: 3, sun: [0.6, 1, 0] })
  const s = await shoot(k, { camera: "ojo", crop: [0.4, 0.4, 0.65, 0.6], width: 2400 })
  assert.deepEqual([...s.count.keys()], ["#24407a"])
})

test("un vídeo dibujado va a doses: el personaje cambia cada dos fotogramas, y el decorado y la cámara, en todos", { skip }, async () => {
  const k = stage([BLUE, { ...BALL, name: "cuerpo", radius: 0.12, at: [-0.2, 0, 0] }, { op: "rig.create", name: "huesos", bones: [{ name: "b", head: [-0.2, 0, -0.1], tail: [-0.2, 0, 0.1] }] }, { op: "rig.bind", target: "cuerpo", rig: "huesos", bone: "b" },
    { op: "material.create", name: "claro", color: "#e0a020", drawn: { flat: true } }, { op: "mesh.sphere", name: "nube", radius: 0.08, at: [0, 0, 0.3], material: "claro" },
    { op: "anim.tween", target: "nube", move: [0.3, 0, 0], start: 0, duration: 0.5, ease: "linear" }, { op: "anim.tween", target: "huesos", move: [0, 0, -0.3], start: 0, duration: 0.5, ease: "linear" }])
  const dir = "dibujos/", r = ok(await k.render({ drawn: true, video: { from: 0, to: 0.5, fps: 24 }, width: 240, aspect: 1, file: dir, wait: true })) as any
  assert.equal(r.status, "done", JSON.stringify(r.info).slice(0, 300))
  const { readdirSync, readFileSync } = await import("node:fs"), { join } = await import("node:path"), at = join(k.root, "proyectos", dir), files = readdirSync(at).filter((f) => f.endsWith(".png")).sort()
  assert.equal(files.length, 13)
  // Por dónde va cada uno: el centro de sus píxeles
  const seen = files.map((f) => { const i = readImage(readFileSync(join(at, f))), sum = { body: [0, 0], cloud: [0, 0] }; for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width; x++) { const o = (y * i.width + x) * i.channels, [a, b, c] = [i.data[o], i.data[o + 1], i.data[o + 2]]; if (c > a + 40) (sum.body[0] += y, sum.body[1]++); else if (a > c + 80) (sum.cloud[0] += x, sum.cloud[1]++) } return [sum.body[0] / sum.body[1], sum.cloud[0] / sum.cloud[1]] })
  for (let i = 1; i < 11; i++) {
    const [body, cloud] = [seen[i][0] - seen[i - 1][0], seen[i][1] - seen[i - 1][1]]
    assert.ok(cloud > 2, `la nube, del fotograma ${i} al siguiente: ${cloud}`)
    if (i % 2) assert.equal(body, 0, `fotograma ${i}`)
    else assert.ok(body > 4, `el cuerpo, en el fotograma ${i}: ${body}`)
  }
})

test("un vídeo a doses no se toma por uno que da saltos, y un corte de verdad en la postura sí se ve", { skip }, async () => {
  const salta = async (extra: any[]) => {
    const k = stage([BLUE, { ...BALL, name: "cuerpo", radius: 0.2 }, { op: "rig.create", name: "huesos", bones: [{ name: "b", head: [0, 0, -0.1], tail: [0, 0, 0.1] }] }, { op: "rig.bind", target: "cuerpo", rig: "huesos", bone: "b" }, ...extra])
    const r = ok(await k.render({ drawn: true, video: { from: 0, to: 1, fps: 24 }, width: 240, aspect: 1, wait: true })) as any
    return ((r.info.problems ?? []) as any[]).filter((p) => p.what === "salta").length
  }
  const anda = { op: "anim.tween", target: "huesos", move: [0.3, 0, 0], start: 0, duration: 1, ease: "linear" }
  assert.equal(await salta([anda]), 0)
  assert.ok((await salta([{ ...anda, move: [0.02, 0, 0] }, { op: "anim.tween", target: "huesos", move: [0, 0, 0.4], start: 0.5, duration: 0.01, name: "golpe" }])) > 0)
})

test("un fotograma del vídeo es el mismo dibujo que su imagen suelta, aunque se aproveche lo del anterior", { skip }, async () => {
  const k = stage([BLUE, { ...BALL, name: "cuerpo", radius: 0.14, at: [-0.15, 0, 0] }, { op: "rig.create", name: "huesos", bones: [{ name: "b", head: [-0.15, 0, -0.1], tail: [-0.15, 0, 0.1] }] }, { op: "rig.bind", target: "cuerpo", rig: "huesos", bone: "b" },
    { op: "mesh.box", name: "caja", size: 0.18, at: [0.2, 0.1, 0.1] }, { op: "mesh.sphere", name: "luego", radius: 0.07, at: [0.1, -0.2, -0.25] }, { op: "anim.tween", target: "luego", visible: true, start: 0.3, duration: 0.01 },
    { op: "anim.tween", target: "caja", turn: 80, axis: [1, 1, 0], start: 0, duration: 0.5, ease: "linear" }, { op: "anim.tween", target: "huesos", move: [0.1, 0, -0.2], start: 0, duration: 0.5, ease: "linear" }])
  ok(await k.render({ drawn: true, video: { from: 0, to: 0.5, fps: 24 }, camera: "c", width: 240, aspect: 1, file: "igual/", wait: true }))
  const { readFileSync } = await import("node:fs"), { join } = await import("node:path")
  for (const i of [2, 6, 8, 12]) {
    const film = readImage(readFileSync(join(k.root, "proyectos", "igual", `${String(i + 1).padStart(5, "0")}.png`))), one = readImage(ok(await k.render({ drawn: true, time: i / 24, camera: "c", width: 240, aspect: 1 }) as any).png)
    let off = 0
    for (let p = 0; p < 240 * 240; p++) for (let c = 0; c < 3; c++) if (film.data[p * film.channels + c] !== one.data[p * one.channels + c]) off++
    assert.equal(off, 0, `fotograma ${i}: ${off} valores distintos`)
  }
})
