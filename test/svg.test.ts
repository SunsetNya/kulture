// mesh.svg: un .svg entero, con lo que ponen los programas de dibujo. Y lo que se ve de la escena, de vuelta a un SVG en milímetros.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldBox } from "../src/core/doc.ts"
import { dashed, readSVG, svgColor } from "../src/io/svg.ts"
import { pathOf } from "../src/io/svg-out.ts"
import { svgPaths } from "../src/mesh/svgpath.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { linearToSrgb } from "../src/tex/color.ts"
import { encodePNG } from "../src/look/png.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-svg-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const open = (svg: string, more: object = {}): any => { const k = fresh(), r = go(k, { op: "mesh.svg", svg, name: "d", depth: 0, ...more }); return { k, r: r.results[0], warnings: r.warnings ?? [], of: (id: string): Obj => k.doc.state.objects.get(id) } }
/** Lo que mide la cara de una pieza, su color y dónde está. */
const area = (o: Obj): number => evaluatedMesh(o).faceAreas().reduce((a, b) => a + b, 0)
const color = (k: any, o: Obj): string => k.doc.state.materials.get(o.materials[0]).color
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} y ${b}`)

test("los colores de SVG: con nombre, cortos, con opacidad, rgb y hsl", () => {
  for (const [s, c, a] of [["green", "#008000", 1], ["#abc", "#aabbcc", 1], ["#0a08", "#00aa00", 136 / 255], ["rgb(255, 50%, 0)", "#ff8000", 1], ["rgba(0 0 0 / 25%)", "#000000", 0.25], ["hsl(120, 100%, 25%)", "#008000", 1], ["RebeccaPurple", "#663399", 1]] as const) { const v = svgColor(s)!; assert.equal(v.color, c, s); near(v.opacity, a, 1e-9, s) }
  assert.equal(svgColor("azulito"), null)
})

test("cada figura, con su superficie, su color, su nombre y su grupo; lo que no se ve no entra", () => {
  const { k, r, of } = open(`<?xml version="1.0"?><!-- hola --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <style>.a{fill:#ff0000} g > .b { fill: blue } #c{fill:lime}</style><defs><rect id="molde" width="10" height="10"/></defs>
    <g id="capa uno"><rect id="r" class="a" x="0" y="0" width="100" height="50"/><circle id="b" class="b" cx="50" cy="75" r="20"/></g>
    <path id="c" d="M0 60h10v10h-10z" style="fill:#123456"/><path id="hueco" fill-rule="evenodd" fill="black" d="M80 60h20v20h-20z M85 65h10v10h-10z"/><path id="relleno" d="M80 85h15v15h-15z M85 90h5v5h-5z"/>
    <use id="copia" href="#molde" x="5" y="85" fill="orange"/><rect width="30" height="30" display="none"/><rect width="30" height="30" fill="none"/><g visibility="hidden"><rect width="9" height="9"/></g>
  </svg>`, { size: 1 })
  assert.equal(r.figures, 6)
  assert.deepEqual(r.groups, ["capa-uno"])
  assert.equal(of("r").parent, "capa-uno")
  near(area(of("r")), 0.5, 1e-9, "rectángulo"), near(area(of("b")), Math.PI * 0.04, 2e-4, "círculo")
  near(area(of("hueco")), 0.03, 1e-9, "evenodd deja el agujero"), near(area(of("relleno")), 0.0225, 1e-9, "sin decir nada, los dos del mismo sentido se suman")
  assert.deepEqual(["r", "b", "c", "hueco"].map((i) => color(k, of(i))), ["#ff0000", "#0000ff", "#123456", "#000000"], "el estilo propio manda sobre la hoja, y la hoja, sobre los atributos")
  // La Y de un dibujo va hacia abajo: el rectángulo queda arriba
  const b = worldBox(k.doc.state, of("r"))
  assert.ok(b.max[1] > 0.49 && b.min[1] > -0.01)
})

test("giros, escalas, dibujos dentro de otros, recortes y rayas con su grosor, sus esquinas y sus cortes", () => {
  const { of } = open(`<svg viewBox="0 0 100 100"><rect id="marco" width="100" height="100" fill="white"/>
    <g transform="translate(50 50) rotate(90)"><rect id="girado" width="40" height="10" fill="red"/></g>
    <svg x="0" y="50" width="20" height="20" viewBox="0 0 10 10"><rect id="dentro" width="10" height="5"/></svg>
    <clipPath id="k"><circle cx="20" cy="20" r="10"/></clipPath><rect id="cortado" clip-path="url(#k)" x="0" y="0" width="20" height="40"/>
    <path id="ele" d="M60 10v20h20" fill="none" stroke="black" stroke-width="4"/><path id="redonda" d="M60 80h20" stroke="black" stroke-width="4" stroke-linecap="round" fill="none"/>
    <line id="trozos" x1="10" y1="95" x2="90" y2="95" stroke="black" stroke-width="2" stroke-dasharray="10 10"/><rect id="borde" x="60" y="40" width="20" height="20" fill="gold" stroke="black" stroke-width="2" stroke-linejoin="bevel"/></svg>`, { size: 100 }), size = (id: string): number[] => { const m = evaluatedMesh(of(id)).bbox(); return [m.max[0] - m.min[0], m.max[1] - m.min[1]] }
  near(size("girado")[0], 10, 1e-6, "ancho"), near(size("girado")[1], 40, 1e-6, "alto")
  near(size("dentro")[0], 20, 1e-6), near(size("dentro")[1], 10, 1e-6)
  near(area(of("cortado")), (Math.PI * 100) / 2, 0.6, "medio círculo")
  near(area(of("ele")), 40 * 4, 1e-6, "la esquina, en pico"), near(area(of("redonda")), 80 + Math.PI * 4, 0.05)
  near(area(of("trozos")), 4 * 10 * 2, 1e-6, "cuatro trozos de diez")
  near(area(of("borde-raya")), 22 * 22 - 18 * 18 - 2, 1e-6, "esquinas cortadas")
  const d = dashed({ points: [[0, 0], [10, 0], [10, 10]], closed: false }, [6, 2], 0)
  assert.deepEqual(d.map((t) => t.points), [[[0, 0], [6, 0]], [[8, 0], [10, 0], [10, 4]], [[10, 6], [10, 10]]])
})

test("medidas, grosor, pisos, curvas y todo junto", () => {
  const svg = '<svg width="50mm" height="20mm" viewBox="0 0 500 200"><rect id="base" width="500" height="200" fill="navy"/><circle id="arriba" cx="100" cy="100" r="50" fill="gold"/><circle id="otra" cx="400" cy="100" r="50" fill="gold"/></svg>'
  const a = open(svg, { depth: undefined }), top = (o: Obj): number => worldBox(a.k.doc.state, o).max[2]
  near(a.r.size[0], 0.05, 1e-9, "los milímetros del archivo mandan"), near(a.r.depth, 0.001, 1e-9)
  near(top(a.of("base")), 0.001, 1e-9), near(top(a.of("arriba")), 0.0011, 1e-9, "la de encima sobresale"), near(top(a.of("otra")), 0.0011, 1e-9, "y la otra, lo mismo: no se pisan")
  assert.equal(a.r.colors.length, 2)
  const j = open(svg, { join: true, size: { x: 2 }, depth: 0.1, rotate: [90, 0, 0] })
  assert.deepEqual([[...j.k.doc.state.objects.keys()], j.of("d").materials.length], [["d"], 2])
  near(j.r.size[0], 2, 1e-6), near(j.r.size[2], 0.8, 1e-6, "de pie")
  const c = open('<svg viewBox="0 0 10 10"><path id="s" d="M0 5C3 0 7 10 10 5" fill="none" stroke="black"/></svg>', { kind: "curve", size: 1 })
  assert.ok(c.of("s").curve!.points.length > 10 && !c.of("s").curve!.closed)
  // object.import también lo abre
  writeFileSync(join(folder, "logo.svg"), svg)
  assert.equal(go(fresh(), { op: "object.import", file: "logo.svg", at: [0, 0, 1] }).results[0].figures, 3)
})

test("degradados y textos", () => {
  const { k, of } = open('<svg viewBox="0 0 100 100"><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><radialGradient id="r"><stop offset="0" stop-color="white"/><stop offset="1" stop-color="black"/></radialGradient><rect id="cae" width="100" height="50" fill="url(#g)"/><circle id="bola" cx="20" cy="80" r="20" fill="url(#r)"/><text id="t" x="50" y="80" font-family="Arial" font-size="20" text-anchor="start">HOLA</text></svg>', { size: 1, depth: 0.02 })
  const at = (id: string, x: number, y: number): number[] => { const o = of(id), t = objectTexture(k.doc.state, o), s = new Float64Array(SURF_SIZE); t.surface(0, [x, y, 0.01], [0, 0, 1], 0, 0, s); return [s[SURF.R], s[SURF.G], s[SURF.B]] }
  const top = at("cae", 0, 0.249), low = at("cae", 0, -0.249)
  assert.ok(top[0] > 0.97 && top[2] < 0.01 && low[2] > 0.97 && low[0] < 0.01, `${top} ${low}`)
  assert.ok(at("bola", 0, 0)[0] > 0.97 && at("bola", 0.199, 0)[0] < 0.01)
  near(at("bola", 0.1, 0)[0], 0.214, 0.06, "a medio camino, el gris de en medio")
  const b = evaluatedMesh(of("t")).bbox(), w = worldBox(k.doc.state, of("t"))
  near(b.max[1] - b.min[1], 0.2 * 0.73, 0.01, "una mayúscula de Arial, siete décimas del cuerpo"), near((w.min[0] - worldBox(k.doc.state, of("cae")).min[0]) / evaluatedMesh(of("cae")).bbox().max[0], 1, 0.05, "empieza donde dice")
})

test("la escena vista desde un lado, a SVG en milímetros, y de vuelta del mismo tamaño", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "mesh.box", name: "base", size: [0.4, 0.2, 0.02], at: [0, 0, 0.01] }, { op: "mesh.cylinder", name: "tapa", radius: 0.05, height: 0.1, segments: 64, at: [0.1, 0, 0.07], material: "rojo" }, { op: "curve.create", name: "guia", points: [[-0.1, 0, 0.2], [-0.1, 0.05, 0.2]] })
  const r = await k.io({ action: "export", file: "planta.svg" }), text = readFileSync(join(folder, "planta.svg"), "utf8")
  assert.deepEqual([r.figures, r.size], [3, [0.4, 0.2]])
  assert.ok(/width="400mm"/.test(text) && text.indexOf('id="base"') < text.indexOf('id="tapa"') && /id="guia" fill="none"/.test(text))
  const b = fresh(), q = go(b, { op: "mesh.svg", file: "planta.svg", depth: 0 }).results[0]
  near(q.size[0], 0.4, 1e-6)
  // Lo redondo sale como un arco de verdad: al volver, su superficie es la del círculo y no la del polígono de 64 lados
  near(area(b.doc.state.objects.get("tapa")), Math.PI * 0.05 ** 2, 1e-5)
  assert.ok(/id="tapa"[^>]*d="M[^L]*A50 50 0 0 [01][^L]*Z"/.test(text) && !/id="base"[^>]*A/.test(text), text)
  assert.equal(color(b, b.doc.state.objects.get("tapa")), "#c02020")
  const f = await k.io({ action: "export", file: "frente.svg", view: "front" })
  assert.deepEqual(f.size, [0.4, 0.20025])
  await assert.rejects(k.io({ action: "export", file: "x.svg", view: "arriba" }), (e: any) => /top, bottom/.test(e.message))
})

test("un SVG roto, vacío o con cosas que no se entienden lo dice", () => {
  const k = fresh(), bad = (o: object): any => { const r = k.do({ ops: [{ op: "mesh.svg", ...o }] }); assert.ok(!r.ok && r.error.code !== "internal", JSON.stringify(r)); return r.error }
  assert.match(bad({ svg: "hola" }).message, /ningún <svg>/)
  assert.match(bad({ svg: "<svg><defs><rect width='1' height='1'/></defs></svg>" }).message, /ninguna figura/)
  assert.match(bad({ svg: "<svg><path id='p' d='M0 0L1'/></svg>" }).hint, /«p» se queda a medias/)
  assert.match(bad({ svg: "<svg><rect width='1'" }).message, /a medias/)
  assert.match(bad({ file: "nadie.svg" }).message, /ningún dibujo/)
  assert.ok(bad({}).example)
  // Copias que se llaman a sí mismas, y sin fin: no se cuelga
  assert.equal(readSVG('<svg xmlns:xlink="x"><g id="a"><rect width="1" height="1"/><use xlink:href="#a"/></g></svg>', 4).figures.length, 1)
  assert.match(open('<svg viewBox="0 0 9 9"><rect width="9" height="9" fill="url(#n) red"/><image href="x.png"/></svg>').warnings.join(), /imágenes/)
})

/** El color y lo que tapa una pieza en un punto del dibujo (en sus unidades, con la Y hacia abajo), mirándola de frente. */
function seenAt(k: any, id: string, p: [number, number], size: number, box: [number, number]): number[] {
  const o: Obj = k.doc.state.objects.get(id), t = objectTexture(k.doc.state, o), surf = new Float64Array(SURF_SIZE), W = worldBox(k.doc.state, o), m = evaluatedMesh(o).bbox(), unit = size / Math.max(...box), x = (p[0] - box[0] / 2) * unit - (W.min[0] - m.min[0]), y = (box[1] / 2 - p[1]) * unit - (W.min[1] - m.min[1])
  t.surface(0, [x, y, 0], [0, 0, 1], 0, 0, surf)
  return [...[SURF.R, SURF.G, SURF.B].map((c) => 255 * linearToSrgb(surf[c])), surf[SURF.OPACITY]]
}

test("los textos miden lo que en el navegador: espacio entre letras, de palabra, centrados, varios estilos en un renglón y renglones seguidos", () => {
  // Medido en Edge con Arial de 40: «HH HH» sin nada va de 103,2 a 223,4
  const at = (attrs: string, inner = "HH HH"): number[] => { const { k, r } = open(`<svg viewBox="0 0 600 100" width="600mm" height="100mm"><rect width="600" height="100" fill="#fff"/><text id="t" x="200" y="60" font-family="Arial" font-size="40" ${attrs}>${inner}</text></svg>`, {}), b = worldBox(k.doc.state, k.doc.state.objects.get("t") ?? k.doc.state.objects.get(r.parts.at(-1))); return [b.min[0] * 1000 + 200, b.max[0] * 1000 + 200] }
  const [a, b] = at("")
  for (const [attrs, x0, x1] of [['letter-spacing="20"', a, b + 80], ['letter-spacing="20" text-anchor="middle"', a - (b - a + 2 * (a - 100) + 100) / 2, b + 80 - (b - a + 2 * (a - 100) + 100) / 2], ['word-spacing="30"', a, b + 30], ['style="font:40px Arial"', a, b], ['textLength="300"', a, NaN]] as [string, number, number][]) {
    const [c, d] = at(attrs)
    near(c, x0, 0.4, attrs)
    if (x1 === x1) near(d, x1, 0.4, attrs)
    else near(d, 400 - (a - 100), 0.6, attrs)
  }
  const { k, of } = open(`<svg viewBox="0 0 200 100"><rect width="200" height="100" fill="#fff"/><text x="10" y="30" font-family="Arial" font-size="20" fill="blue">Uno <tspan id="dos" fill="red">dos</tspan> tres</text><text x="10" y="50" font-size="10"><tspan id="p" x="10">aH</tspan><tspan id="q" x="10" dy="12">aH</tspan><tspan id="s" x="10" dy="12">aH</tspan></text></svg>`), X = (id: string): number[] => { const w = worldBox(k.doc.state, of(id)); return [w.min[0], w.max[0], w.min[1]] }
  assert.deepEqual(["uno", "dos", "tres"].map((id) => color(k, of(id))), ["#0000ff", "#ff0000", "#0000ff"])
  assert.ok(X("uno")[1] < X("dos")[0] && X("dos")[1] < X("tres")[0], "uno detrás de otro")
  near(X("p")[2] - X("q")[2], 12 / 200, 1e-4, "un renglón más abajo"), near(X("q")[2] - X("s")[2], 12 / 200, 1e-4, "y otro")
})

test("variables con su recambio, máscaras blancas, recortes dentro de otros y degradados en cualquier dirección", () => {
  const { k, of, warnings } = open(`<svg viewBox="0 0 100 100"><style>:root{--tinta:#1c6b9e}</style>
    <linearGradient id="d" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
    <radialGradient id="o"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <mask id="m"><rect x="0" y="0" width="5" height="10" fill="#fff"/></mask><clipPath id="a"><rect width="10" height="10"/></clipPath><clipPath id="b"><rect x="5" y="5" width="10" height="10"/></clipPath>
    <rect width="100" height="100" fill="#fff"/><rect id="una" width="10" height="10" fill="var(--x, #acc6e6)"/><rect id="dos" width="10" height="10" fill="var(--tinta)"/><g style="--y: var(--tinta)"><rect id="tres" width="10" height="10" fill="var(--y)"/></g>
    <rect id="tapada" width="10" height="10" mask="url(#m)"/><g clip-path="url(#a)"><rect id="cortada" width="20" height="20" clip-path="url(#b)"/></g>
    <rect id="sesgo" x="20" y="20" width="60" height="30" fill="url(#d)"/><ellipse id="oval" cx="50" cy="75" rx="40" ry="20" fill="url(#o)"/></svg>`, { size: 1 })
  assert.deepEqual(warnings, [])
  assert.deepEqual(["una", "dos", "tres"].map((id) => color(k, of(id))), ["#acc6e6", "#1c6b9e", "#1c6b9e"])
  near(area(of("tapada")), 0.005, 1e-9), near(area(of("cortada")), 0.0025, 1e-9)
  // Los mismos sitios que pinta el navegador: t = (x/60 + y/30) / 2 y, en el óvalo, la distancia a su centro
  for (const [x, y] of [[20, 20], [50, 35], [35, 27.5], [65, 42.5], [80, 20], [20, 50]]) near(seenAt(k, "sesgo", [x, y], 1, [100, 100])[0], 255 * ((x - 20) / 60 + (y - 20) / 30) / 2, 3.5, `sesgo ${x},${y}`)
  for (const t of [0, 0.25, 0.5, 0.75, 1]) for (const [x, y] of [[50 + 40 * t, 75], [50, 75 + 20 * t]]) { const [r, , , a] = seenAt(k, "oval", [x, y], 1, [100, 100]); near(r, 255 * (1 - t), 14, `óvalo ${t}`), near(a, 1 - t, 0.03, `óvalo, lo que tapa ${t}`) }
})

test("una imagen dentro del dibujo, suelta o como relleno, entra puesta en su sitio", () => {
  // Cuatro puntos: rojo y verde arriba, azul y blanco abajo
  const png = encodePNG(2, 2, Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]), 3).toString("base64"), { k, of } = open(`<svg xmlns:xlink="x" viewBox="0 0 100 50"><image id="foto" x="0" y="0" width="60" height="50" href="data:image/png;base64,${png}"/><pattern id="p" patternContentUnits="objectBoundingBox" width="1" height="1"><use xlink:href="#i" transform="scale(0.5)"/></pattern><image id="i" width="2" height="2" xlink:href="data:image/png;base64,${png}"/><rect id="relleno" x="60" y="0" width="40" height="50" fill="url(#p)"/></svg>`, { size: 1 })
  const w = worldBox(k.doc.state, of("foto"))
  near(w.max[0] - w.min[0], 0.5, 1e-6, "sin deformarse: cabe entera y centrada"), near(w.min[0], -0.45, 1e-6)
  for (const [id, u, v, want] of [["foto", 0, 1, [255, 0, 0]], ["foto", 1, 1, [0, 255, 0]], ["foto", 0, 0, [0, 0, 255]], ["relleno", 1, 1, [0, 255, 0]], ["relleno", 1, 0, [255, 255, 255]]] as [string, number, number, number[]][]) {
    const o = of(id), m = evaluatedMesh(o), t = objectTexture(k.doc.state, o), surf = new Float64Array(SURF_SIZE), b = m.bbox(), p = [b.min[0] + (0.02 + 0.96 * u) * (b.max[0] - b.min[0]), b.min[1] + (0.02 + 0.96 * v) * (b.max[1] - b.min[1]), 0] as [number, number, number], tri = Array.from({ length: t.tri.corner.length / 3 }, (_, f) => f).find((f) => { const q = [0, 1, 2].map((c) => { const i = t.tri.corner[f * 3 + c] * 3; return [t.tri.P[i], t.tri.P[i + 1]] }), s = q.map((a, i) => { const z = q[(i + 1) % 3]; return (z[0] - a[0]) * (p[1] - a[1]) - (z[1] - a[1]) * (p[0] - a[0]) }); return s.every((x) => x >= 0) })!
    t.surface(0, p, [0, 0, 1], tri, 0, surf)
    assert.deepEqual([SURF.R, SURF.G, SURF.B].map((c) => Math.round(255 * linearToSrgb(surf[c]))), want, `${id} ${u},${v}`)
  }
})

test("un contorno se escribe con arcos solo donde los hay", () => {
  const n = (v: number): string => String(Math.round(v * 1e4) / 1e4 + 0), ring = (r: number, k: number, from = 0, to = 360): [number, number][] => Array.from({ length: k }, (_, i) => { const a = ((from + ((to - from) * i) / (to - from === 360 ? k : k - 1)) * Math.PI) / 180; return [r * Math.cos(a), r * Math.sin(a)] })
  const cuts = (d: string): string => d.replace(/[^A-Z]/g, "")
  assert.equal(cuts(pathOf(ring(10, 8), true, n)), "MLLLLLLLZ", "un octógono sigue siéndolo")
  assert.equal(cuts(pathOf(ring(10, 48), true, n)), "MAAAZ")
  // Un rectángulo de 40 × 20 con las esquinas redondas de 5: cuatro arcos y cuatro rectas, empiece donde empiece
  const soft = [[15, 5, 0], [-15, 5, 90], [-15, -5, 180], [15, -5, 270]].flatMap(([x, y, a]) => ring(5, 9, a, a + 90).map(([u, v]): [number, number] => [x + u, y + v]))
  for (let s = 0; s < soft.length; s++) {
    const d = pathOf([...soft.slice(s), ...soft.slice(0, s)], true, n), [t] = svgPaths(d, 64, () => assert.fail("no se lee")), P = t.points
    assert.equal(cuts(d).replace(/[MZ]/g, "").split("").sort().join("").replace(/L+/, "L"), "AAAAL", d)
    near(Math.abs(P.reduce((q, [x, y], i) => { const [u, v] = P[(i + 1) % P.length]; return q + x * v - u * y }, 0) / 2), 40 * 20 - (4 - Math.PI) * 25, 0.02, d)
  }
  assert.equal(cuts(pathOf([[-20, 0], ...ring(10, 13, 180, 0), [20, 0]], false, n)), "MLAAL", "una raya con un puente en medio, de media vuelta: dos arcos")
})
