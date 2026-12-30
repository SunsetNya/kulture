// El montaje de planos ya rodados: a otra velocidad (src/video/between.ts), con pasos que no son un corte (turnover.ts) y con cosas encima (fit.ts).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { encodePNG } from "../src/look/png.ts"
import { between } from "../src/video/between.ts"
import { fit, lean, resize } from "../src/video/fit.ts"
import { frameWork } from "../src/video/frame.ts"
import { TOWARD, WAYS, turnover } from "../src/video/turnover.ts"
import { homography, pinned, steadied, through } from "../src/track/steady.ts"

const W = 160, H = 96
/** Un fondo con dibujo que se corre `pan`, un cuadro claro en `x` y, si se pide, una chispa. */
function scene(pan: number, x: number, spark?: readonly [number, number]): Uint8Array {
  const out = new Uint8Array(W * H * 3)
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const o = (v * W + u) * 3, p = u - pan, tone = 60 + 24 * Math.sin(p * 0.31) + 18 * Math.sin(v * 0.4 + p * 0.13), box = u >= x && u < x + 30 && v >= 30 && v < 66, lit = spark && Math.hypot(u - spark[0], v - spark[1]) < 1.8
    out[o] = lit ? 255 : box ? 200 + 20 * Math.sin((u - x) * 0.9) : tone
    out[o + 1] = lit ? 220 : box ? 150 : tone * 0.8
    out[o + 2] = lit ? 160 : box ? 60 : tone * 1.2
  }
  return out
}
const db = (a: ArrayLike<number>, b: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i]! - b[i]!) ** 2; return 10 * Math.log10(255 ** 2 / Math.max(1e-9, s / a.length)) }

test("el fotograma que falta: el cuadro y el fondo, cada uno a medio camino de lo suyo, y no dos copias", () => {
  const a = scene(0, 40), b = scene(-6, 52)
  // Lo que el cuadro destapa no se puede saber: por eso cerca de los extremos se le saca menos al fundido
  for (const [u, more] of [[0.25, 2.5], [0.5, 4], [0.75, 2.5]] as const) {
    const got = between(a, b, W, H, 3, u), real = scene(-6 * u, 40 + 12 * u), mix = a.map((v, i) => v + (b[i]! - v) * u)
    assert.ok(db(got, real) > db(mix, real) + more && db(got, real) > 27, `a ${u}: ${db(got, real)} dB, y fundido ${db(mix, real)}`)
  }
  assert.equal(between(a, b, W, H, 3, 0), a)
  assert.equal(between(a, b, W, H, 3, 1), b)
})

test("una chispa que corre más de lo que ningún trozo de imagen puede seguir no desaparece: está a medio camino", () => {
  const got = between(scene(0, 40, [100, 14]), scene(0, 40, [110, 20]), W, H, 3, 0.5), bright = (x: number, y: number): number => got[(y * W + x) * 3]!
  assert.ok(bright(105, 17) > 200, `en medio, ${bright(105, 17)}`)
  assert.ok(bright(100, 14) < 130 && bright(110, 20) < 130, `y donde estaba y donde estará, ${bright(100, 14)} y ${bright(110, 20)}`)
})

test("cada paso empieza en el plano que se va y acaba en el que llega", () => {
  const a = scene(0, 20), b = scene(3, 100).map((v) => 255 - v)
  for (const way of Object.keys(WAYS)) for (const toward of Object.keys(TOWARD)) {
    const at = (u: number): Uint8Array => { const x = b.slice(); turnover(a, x, W, H, { way, toward: TOWARD[toward]!, color: "#000000" }, u); return x }
    assert.ok(db(at(0), a) > 34, `${way} hacia ${toward}, al empezar: ${db(at(0), a)} dB`)
    assert.ok(db(at(1), b) > 34, `${way} hacia ${toward}, al acabar: ${db(at(1), b)} dB`)
    const mid = at(0.5)
    assert.ok(db(mid, a) < 30 && db(mid, b) < 30, `${way} hacia ${toward}, en medio`)
  }
  // Hacia la izquierda: lo que llega entra por la derecha
  const x = b.slice()
  turnover(a, x, W, H, { way: "push", toward: TOWARD.left!, color: "#000000" }, 0.25)
  assert.deepEqual([...x.slice(0, 3)], [...a.slice(40 * 3, 40 * 3 + 3)])
  assert.deepEqual([...x.slice(120 * 3, 120 * 3 + 3)], [...b.slice(0, 3)])
})

test("a otra medida: lo liso sigue liso, lo que sobra se corta o se rodea de negro, y lo transparente no mancha", () => {
  const flat = new Uint8Array(40 * 20 * 3).fill(120)
  assert.ok(resize(flat, 40, 20, 3, 97, 33).every((v) => v === 120))
  const tall = fit(flat, 40, 20, 3, 30, 30, "contain"), at = (x: number, y: number): number => tall[(y * 30 + x) * 3]!
  assert.deepEqual([at(15, 2), at(15, 15), at(15, 28)], [0, 120, 0])
  assert.ok(fit(flat, 40, 20, 3, 30, 30, "cover").every((v) => v === 120))
  // Medio blanco opaco, medio negro transparente: al encoger, lo que se ve sigue siendo blanco
  const logo = new Uint8Array(32 * 32 * 4)
  for (let i = 0; i < 32 * 32; i++) if (i % 32 < 15) logo.set([255, 255, 255, 255], i * 4)
  const small = resize(logo, 32, 32, 4, 8, 8)
  for (let i = 0; i < 64; i++) if (small[i * 4 + 3]! > 20) assert.ok(small[i * 4]! > 250, `se ha manchado: ${small[i * 4]}`)
})

test("render { video: { join, over } }: velocidades, pasos y una ventanita, cada cosa en su sitio y en su rato", async () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-montaje-"))), root = join(k.root, "proyectos")
  const dir = (name: string, n: number, px: (i: number) => Uint8Array, w = W, h = H): void => { mkdirSync(join(root, name), { recursive: true }); for (let i = 0; i < n; i++) writeFileSync(join(root, name, `${String(i + 1).padStart(4, "0")}.png`), encodePNG(w, h, px(i), 3)) }
  dir("a", 24, (i) => scene(0, 20 + 2 * i)); dir("b", 24, () => new Uint8Array(W * H * 3).fill(90)); dir("chico", 12, (i) => new Uint8Array(40 * 30 * 3).fill(10 + 20 * i), 40, 30)
  const go = async (video: object, more: object = {}): Promise<any> => { const r = await k.render({ video, file: "corto", ...more } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.info }
  const film = await go({ join: [{ file: "a", speed: 0.5 }, { file: "b", mix: 0.5, way: "whip" }, { file: "a", speed: 4 }, { file: "a", speed: -1, from: 0.5 }], over: [{ file: "chico", start: 1, width: 0.25 }] })
  // Dos segundos el primero, uno (menos medio de paso), un cuarto y medio
  assert.deepEqual(film.clips.map((c: any) => c.frames), [48, 24, 6, 12])
  assert.equal(film.video.frames, 48 + 12 + 6 + 12)
  // Frena a la mitad: dura más que entero y menos que todo lento
  const eased = await go({ join: [{ file: "a", speed: [[0, 1], [0.5, 0.25]] }] })
  assert.ok(eased.video.frames > 40 && eased.video.frames < 96, `${eased.video.frames}`)
  // Planos de otra medida, y la película de otra forma
  assert.deepEqual((await go({ join: ["a", { file: "chico", fit: "contain" }] })).size, [W, H])
  assert.deepEqual((await go({ join: ["a"] }, { width: 200, aspect: "1:1" })).size, [200, 200])
  for (const [video, path] of [[{ join: ["a", { file: "b", mix: 0.2, way: "volteo" }] }, "video.join[1].way"], [{ join: ["a", { file: "b", way: "push" }] }, "video.join[1].way"], [{ join: [{ file: "a", speed: 0 }] }, "video.join[0].speed"], [{ join: ["a"], over: [{ file: "nada.png" }] }, "video.over[0].file"], [{ join: ["a"], over: { file: "chico", start: 5 } }, "video.over.start"]] as const)
    await assert.rejects(async () => k.render({ video } as any), (e: any) => (assert.equal(e.details?.path, path), true))
  await k.close()
})

test("lo que va encima se ve donde se dice, redondeado y con su marco", () => {
  const dir = mkdtempSync(join(tmpdir(), "kulture-encima-")), file = join(dir, "v.png")
  writeFileSync(file, encodePNG(40, 20, new Uint8Array(40 * 20 * 3).fill(250), 3))
  const px = frameWork({ width: W, height: H, thumb: [16, 10], from: new Uint8Array(W * H * 3).fill(60), over: [{ from: { file, name: "v", path: "over" }, laid: { box: [100, 50, 40, 20], opacity: 1, round: 6, edge: { width: 2, color: [255, 0, 0] }, shade: 0.5 } }], veil: 0, as: "rgb" }).out.px, at = (x: number, y: number): number[] => [...px.slice((y * W + x) * 3, (y * W + x) * 3 + 3)]
  assert.deepEqual([at(120, 60), at(120, 49), at(20, 20)], [[250, 250, 250], [255, 0, 0], [60, 60, 60]])
  assert.ok(at(100, 50)[0]! < 255 && at(101, 51)[1]! < 60, `la esquina es redonda: ${at(100, 50)} ${at(101, 51)}`)
  assert.ok(at(120, 74)[0]! < 50, `y echa sombra: ${at(120, 74)}`)
})

/** Un dibujo que no se repite, visto desde un sitio: `at` dice de qué punto del dibujo es cada punto de la imagen. */
const SPOTS = Array.from({ length: 420 }, (_, i) => [((i * 73.13) % 520) - 100, ((i * 41.71) % 380) - 80, 2.2 + (i % 5) * 0.9, (i % 2 ? 1 : -1) * (24 + (i % 7) * 7)])
const seenFrom = (w: number, h: number, at: (x: number, y: number) => readonly [number, number]): { w: number; h: number; gray: Float32Array } => ({ w, h, gray: Float32Array.from({ length: w * h }, (_, i) => { const [x, y] = at(i % w, Math.floor(i / w)); let v = 110; for (const [a, b, s, k] of SPOTS) { const d = (x - a!) ** 2 + (y - b!) ** 2; if (d < 12 * s! * s!) v += k! * Math.exp(-d / (2 * s! * s!)) } return v }) })

test("quitar el temblor: la cámara que tiembla mientras avanza sigue avanzando, y deja de temblar", () => {
  const w = 320, h = 200, n = 24, path = Array.from({ length: n }, (_, k) => [1.5 * k + 2.2 * Math.sin(k * 2.1), 1.6 * Math.cos(k * 1.7), 0.008 * Math.sin(k * 1.3)])
  const got = steadied(n, (k) => seenFrom(w, h, (x, y) => { const [px, py, r] = path[k]!, u = x - w / 2, v = y - h / 2; return [u * Math.cos(r!) - v * Math.sin(r!) + px! + w / 2, u * Math.sin(r!) + v * Math.cos(r!) + py! + h / 2] }), 0.5, 24)
  assert.ok(got.shakes < 0.25 * got.shook && got.shook > 5, `temblaba ${got.shook} y tiembla ${got.shakes}`)
  assert.ok(got.zoom > 1 && got.zoom < 1.12, `se acerca ${got.zoom}`)
  // Lo que se le quita es el temblor, y no el avance (punto y medio por fotograma)
  const left = got.warps.slice(4, -4).map((q, i) => q[2] * w + (path[i + 4]![0]! - 1.5 * (i + 4)))
  const steps = left.slice(1).map((v, i) => v - left[i]!)
  assert.ok(steps.every((v) => Math.abs(v) < 0.2), `de un fotograma a otro queda ${steps.map((v) => v.toFixed(2))}`)
  // Ni un borde a la vista
  for (const [a, b, tx, ty] of got.warps) for (const [x, y] of [[-0.5, -0.3125], [0.5, -0.3125], [0.5, 0.3125], [-0.5, 0.3125]]) { const X = a * x! - b * y! + tx, Y = b * x! + a * y! + ty; assert.ok(Math.abs(X) < 0.5005 && Math.abs(Y) < 0.313, `${X} ${Y}`) }
})

test("algo plano se sigue aunque la cámara gire, se acerque y se vea de lado", () => {
  const w = 320, h = 200, n = 16, first = [[0.3, 0.25], [0.7, 0.3], [0.68, 0.72], [0.32, 0.7]] as const
  // La pared entera, cada vez más de lado y más cerca
  const view = (k: number): number[] => { const u = k / (n - 1); return homography([[0, 0], [1, 0], [1, 1], [0, 1]], [[0.02 * u, -0.05 * u], [1 + 0.12 * u, 0.06 * u], [1 + 0.1 * u, 1 - 0.02 * u], [-0.03 * u, 1 + 0.08 * u]], false)! }
  const { quads, sure } = pinned(n, (k) => { const back = homography([[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => through(view(k), p as [number, number])), [[0, 0], [1, 0], [1, 1], [0, 1]], false)!; return seenFrom(w, h, (x, y) => { const [a, b] = through(back, [(x + 0.5) / w, (y + 0.5) / h]); return [a * w - 0.5, b * h - 0.5] }) }, first)
  assert.equal(sure, n - 1)
  quads.forEach((q, k) => q.forEach((p, i) => { const [x, y] = through(view(k), first[i] as unknown as [number, number]); assert.ok(Math.hypot((p[0] - x) * w, (p[1] - y) * h) < 0.6, `en el ${k}, la esquina ${i} a ${Math.hypot((p[0] - x) * w, (p[1] - y) * h)} puntos`) }))
})

test("una imagen en cuatro esquinas: cada una en la suya, por dentro entera y por fuera nada", () => {
  const out = new Uint8Array(W * H * 3).fill(40), src = new Uint8Array(64 * 32 * 3)
  for (let i = 0; i < 64 * 32; i++) src.set(i % 64 < 32 ? [220, 20, 20] : [20, 20, 220], i * 3)
  lean(out, W, H, src, 64, 32, 3, [[0.25, 0.25], [0.75, 0.4], [0.7, 0.8], [0.3, 0.75]], 1)
  const at = (x: number, y: number): number[] => [...out.slice((Math.round(y * H) * W + Math.round(x * W)) * 3, (Math.round(y * H) * W + Math.round(x * W)) * 3 + 3)]
  assert.deepEqual([at(0.33, 0.5), at(0.66, 0.6), at(0.1, 0.5), at(0.5, 0.2)], [[220, 20, 20], [20, 20, 220], [40, 40, 40], [40, 40, 40]])
})
