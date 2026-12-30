// Las vistas rápidas: que lo que se ve sea lo que hay, desde cualquier lado y con cualquier matriz.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32, inflateSync } from "node:zlib"
import { Kulture } from "../src/engine.ts"
import { FONT_GLYPHS } from "../src/look/font-data.ts"
import { encodePNG, textWidth } from "../src/look/png.ts"
import { type LookOptions, clashesIn, renderSheet, renderView, setStage } from "../src/look/render.ts"
import { crewOf } from "../src/side/pool.ts"
import { type Lens, type Seen, BACK, BANDS, SPAN, TIES, TUFT, blank, boxOnScreen, drawFlat, drawStep, drawTree, extentOf, flips, lensIn, lensOf, onScreen, tuftsIn, watchTies } from "../src/look/raster.ts"
import { type Mat4, type Vec3, m4 } from "../src/math/vec.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import * as prim from "../src/mesh/primitives.ts"
import { treeOf } from "../src/render/bvh.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-look-"))) as any
const run = (k: any, ...ops: Record<string, unknown>[]) => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const base: LookOptions = { view: "persp", size: 256, mode: "clay", wire: false, grid: false, labels: false, zoom: 1 }

/** Una patata: una esfera con bultos, para que no haya simetrías que tapen un fallo. */
function lumpy() {
  const m = prim.icoSphere(0.5, 4), P = (m.P as number[]).slice()
  for (let i = 0; i < P.length; i += 3) {
    const k = 1 + 0.25 * Math.sin(P[i] * 9) * Math.cos(P[i + 1] * 7 + P[i + 2] * 5)
    for (let c = 0; c < 3; c++) P[i + c] *= k
  }
  return m.withPositions(P)
}
const W = 300, H = 300
const eyeOf = (persp: boolean): Lens => {
  const eye: Vec3 = [1.6, -2.4, 1.3], view = m4.lookAt(eye, [0, 0, 0], [0, 0, 1])
  return lensOf(m4.mul(persp ? m4.perspective(28, 1, 0.01, 50) : m4.orthographic(0.9, 0.9, 0.01, 50), view), W, H, persp)
}

test("una forma se dibuja por su árbol igual que triángulo a triángulo", () => {
  const mesh = lumpy(), tri = trianglesOf(mesh, 30) as any, tree = treeOf(tri)
  const places: [string, Mat4][] = [["girada", m4.compose([0.1, 0, 0.05], [20, 40, 70], [1, 1, 1])], ["estirada y en espejo", m4.compose([0, 0.1, 0], [0, 15, 200], [-1.2, 0.7, 0.9])], ["diminuta", m4.compose([0.2, 0, 0], [0, 0, 0], [0.02, 0.02, 0.02])]]
  // Un agujero que no depende del orden en que se miren los triángulos
  const hole = (t: number, a: number) => (t % 5 === 0 ? a < 0.5 : false)
  for (const persp of [false, true])
    for (const [name, world] of places)
      for (const cut of [null, hole]) {
        const what = `${name}, ${persp ? "perspectiva" : "ortográfica"}${cut ? ", con agujeros" : ""}`, l = lensIn(eyeOf(persp), world), a = blank(W, H), b = blank(W, H)
        const flat = drawFlat(a, 7, l, mesh.P, tri, flips(world), cut)!
        drawTree(b, 7, l, tri, tree, flips(world), cut)
        let seen = 0, front = 0
        for (let i = 0; i < W * H; i++) {
          assert.equal(a.who[i], b.who[i], `${what}: el punto ${i} solo se ve en una de las dos`)
          if (!a.who[i]) continue
          seen++
          if (a.tri[i] < BACK) front++
          assert.ok(Math.abs(a.depth[i] - b.depth[i]) < 1e-5 * (1 + Math.abs(a.depth[i])), `${what}: otra profundidad en el punto ${i}`)
        }
        assert.ok(seen > (name === "diminuta" ? 5 : 5000), `${what}: ${seen} puntos`)
        // Cerrada y sin agujeros, de lo que se ve nada está del revés (tampoco con la matriz en espejo)
        if (!cut) assert.equal(front, seen, `${what}: hay caras del revés`)
        // Lo que ocupa: igual por los dos caminos, y dentro de la caja holgada
        const e = onScreen(l, mesh.P), box = mesh.bbox(), loose = boxOnScreen(l, ...box.min, ...box.max)!
        for (const k of ["x0", "y0", "x1", "y1"] as const) assert.ok(Math.abs(e[k] - flat[k]) < 1e-3, `${what}: ${k} ${e[k]} y ${flat[k]}`)
        assert.ok(loose.x0 <= e.x0 && loose.y0 <= e.y0 && loose.x1 >= e.x1 && loose.y1 >= e.y1, `${what}: la caja no lo abarca`)
      }
})

test("por franjas, y saltándose lo que no puede verse, sale lo mismo punto a punto", () => {
  const mesh = prim.icoSphere(0.5, 5), tri = trianglesOf(mesh, 30), nv = mesh.nv, count = tuftsIn(tri), wall = m4.compose([0.3, -0.45, 0], [10, 0, 5], [1, 0.05, 1])
  assert.ok(count > 100)
  // Entera, tan cerca que se sale de la imagen, y con el ojo dentro
  for (const persp of [false, true]) for (const size of [1, 2.6, 7]) {
    const l = lensIn(eyeOf(persp), m4.compose([0, 0, 0], [15, 30, 0], [size, size, size])), w = lensIn(eyeOf(persp), wall), plain = blank(W, H), bands = blank(W, H), what = `${persp ? "perspectiva" : "ortográfica"}, ${size}`
    for (const g of [plain, bands]) watchTies(g, l)
    // De uno en uno, un puñado por triángulo: así no se salta ninguno
    const all = [w, l].map((x, n) => {
      let e: number[] | null = null
      for (let c = 0; c < tri.corner.length; c += 3) {
        const one = drawFlat(plain, n + 1, x, mesh.P, { corner: tri.corner.subarray(c, c + 3), vert: tri.vert }, false, null)
        if (one) e = e ? [Math.min(e[0], one.x0), Math.min(e[1], one.y0), Math.max(e[2], one.x1), Math.max(e[3], one.y1)] : [one.x0, one.y0, one.x1, one.y1]
      }
      return e
    })
    const bodies = [w, l].map((x, i) => ({ id: i + 1, m: x.m, flipped: false, P: mesh.P, tri, tree: null, at: i * nv, first: i * count, y0: -Infinity, y1: Infinity, coat: null })), shows = new Uint8Array(3)
    const scene = { ...bands, persp, bodies, places: Int32Array.of(0, 0, nv, 1, 0, 500, 1, 500, nv), tufts: Int32Array.of(0, 0, count, 1, 0, 9, 1, 9, count), S: new Float64Array(6 * nv), spans: new Float64Array(2 * count * SPAN), marks: new Uint32Array(2 * count * TUFT), step: new Int32Array(1), ties: new Float64Array(BANDS * TIES), shows }
    for (const [step, n] of [3, 3, BANDS].entries()) (scene.step[0] = step, drawStep(scene, 0, n))
    for (let i = 0; i < W * H; i++) {
      if (plain.who[i] !== bands.who[i]) assert.fail(`${what}: ${plain.who[i]} y ${bands.who[i]} en ${i}`)
      // Dibujado de uno en uno, el número del triángulo no dice nada: solo de qué lado se ve
      if (plain.who[i] && (plain.depth[i] !== bands.depth[i] || plain.tri[i] >= BACK !== bands.tri[i] >= BACK || plain.bary[2 * i] !== bands.bary[2 * i])) assert.fail(`${what}: otra cosa en ${i}`)
    }
    assert.deepEqual([...shows], [0, 1, 2].map((id) => (plain.who.includes(id) ? 1 : 0)))
    all.forEach((e, n) => { const got = extentOf(scene.spans, n * count, count); assert.deepEqual(got && [got.x0, got.y0, got.x1, got.y1], e, what) })
    assert.equal(Array.from({ length: BANDS }, (_, b) => scene.ties[b * TIES]).reduce((a, b) => a + b), plain.ties!.length, what)
  }
})

test("la imagen es la misma la haga un hilo o varios", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 160, rings: 100 }, { op: "mesh.box", name: "suelo", size: [4, 4, 0.1], at: [0, 0, -0.5] }, { op: "mesh.box", name: "losa", size: [1, 1, 0.1], at: [1, 0, -0.5] }, { op: "mesh.plane", name: "hoja", size: 1, at: [0.4, -0.8, 0.3] },
    { op: "material.create", name: "veta", color: "#885533", layers: [{ name: "v", set: { color: "#221100", height: 0.004 }, mask: { noise: { size: 0.1 } } }, { name: "c", set: { color: "#ffffff" }, mask: { edges: { width: 0.02 } } }] },
    { op: "material.create", name: "calada", color: "#33aa44", layers: [{ name: "h", set: { opacity: 0 }, mask: { dots: { size: 0.12, radius: 0.3 } } }] }, { op: "material.assign", target: "bola", material: "veta" }, { op: "material.assign", target: "hoja", material: "calada" })
  try {
    for (const mode of ["shaded", "objects", "regions", "normals"] as const) {
      const [one, many, again] = [1, 4, 4].map((n) => { crewOf(n); const { canvas, info } = renderView(k.doc.state, { ...base, view: "persp", size: 500, mode }); return { px: Buffer.from(canvas.px), info } })
      assert.ok(one.px.equals(many.px) && one.px.equals(again.px), mode)
      assert.deepEqual(many.info, one.info, mode)
    }
  } finally {
    crewOf(4)
  }
})

test("en perspectiva se sabe qué punto del triángulo se ve, no el de su dibujo en la pantalla", () => {
  // Un suelo de dos triángulos enormes visto de refilón: ahí es donde se nota
  const mesh = prim.plane([2, 2]), tri = trianglesOf(mesh, 30), l = eyeOf(true), g: Seen = blank(W, H), P = tri.positions
  drawFlat(g, 1, l, mesh.P, tri, false, null)
  let n = 0
  for (let i = 0; i < W * H; i++) {
    if (!g.who[i]) continue
    n++
    const t = g.tri[i] % BACK, u = g.bary[i * 2], v = g.bary[i * 2 + 1], p = [0, 1, 2].map((c) => u * P[t * 9 + c] + v * P[t * 9 + 3 + c] + (1 - u - v) * P[t * 9 + 6 + c])
    const row = (r: number) => l.m[r] * p[0] + l.m[r + 1] * p[1] + l.m[r + 2] * p[2] + l.m[r + 3], x = row(0) / row(12), y = row(4) / row(12)
    assert.ok(Math.hypot(x - (i % W) - 0.5, y - Math.floor(i / W) - 0.5) < 0.02, `el punto ${i % W},${Math.floor(i / W)} dice ser ${x.toFixed(1)},${y.toFixed(1)}`)
  }
  assert.ok(n > 20_000)
})

test("lo estirado y lo puesto en espejo se ilumina con sus normales de verdad", () => {
  for (const scale of [[1, 1, 1], [-1, 1, 1], [1, 1, 0.3], [-1.5, 0.6, 0.3], [-1, -1, -1]]) {
    const k = fresh()
    run(k, { op: "mesh.sphere", name: "e", radius: 0.5, segments: 96, rings: 64 }, { op: "object.transform", target: "e", scale })
    const { canvas, info } = renderView(k.doc.state, { ...base, view: "front", mode: "normals" }), px = canvas.px, N = base.size
    const m = info.cmPerPixel! / 100, r = scale.map((s) => Math.abs(s) * 0.5)
    let worst = 0, n = 0
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        // Contra el elipsoide exacto, sin mirar el borde
        const u = (x + 0.5 - N / 2) * m, w = (N / 2 - y - 0.5) * m, q = 1 - (u / r[0]) ** 2 - (w / r[2]) ** 2
        if (q < 0.15) continue
        const g = [u, -r[1] * Math.sqrt(q), w].map((v, i) => v / r[i] ** 2), i = (y * N + x) * 3, got = [0, 1, 2].map((c) => (px[i + c] / 255) * 2 - 1)
        const d = g.reduce((s, v, c) => s + v * got[c], 0) / Math.hypot(...g) / Math.hypot(...got)
        worst = Math.max(worst, (Math.acos(Math.min(1, d)) * 180) / Math.PI)
        n++
      }
    assert.ok(n > 5000 && worst < 2, `escala ${scale}: ${worst.toFixed(1)}° de error`)
  }
})

test("la perspectiva se ciñe a lo que hay, y lo deja en el centro", () => {
  const shapes: Record<string, Record<string, unknown>[]> = {
    plano: [{ op: "mesh.plane", name: "p", size: [4, 4] }],
    poste: [{ op: "mesh.cylinder", name: "p", radius: 0.05, height: 3, at: [2, 1, 1.5] }],
    esfera: [{ op: "mesh.sphere", name: "p", radius: 0.5, at: [-5, 0, 2] }],
    lejos: [{ op: "mesh.box", name: "p", size: 0.1, at: [0, 0, 0] }, { op: "mesh.box", name: "q", size: 0.1, at: [3, 4, 1] }],
  }
  for (const [name, ops] of Object.entries(shapes))
    for (const view of ["persp", "persp-left", { azimuth: 80, elevation: 60 }]) {
      const k = fresh()
      run(k, ...ops)
      const { info } = renderView(k.doc.state, { ...base, view }), list = info.objects.map((o: any) => o.px as number[])
      const [x0, y0, x1, y1] = [Math.min(...list.map((p) => p[0])), Math.min(...list.map((p) => p[1])), Math.max(...list.map((p) => p[2])), Math.max(...list.map((p) => p[3]))], what = `${name}, ${JSON.stringify(view)}: ${[x0, y0, x1, y1]}`
      assert.ok(x0 >= 2 && y0 >= 2 && x1 <= base.size - 2 && y1 <= base.size - 2, `${what} se sale`)
      assert.ok(Math.max(x1 - x0, y1 - y0) > 0.85 * base.size, `${what} ocupa poco`)
      assert.ok(Math.abs(x0 + x1 - base.size) <= 6 && Math.abs(y0 + y1 - base.size) <= 6, `${what} no está centrado`)
    }
})

test("dice cuánto se ve de cada cosa, qué no se ve y cuándo las aristas no caben", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "mesh.sphere", name: "dentro", radius: 0.2 }, { op: "mesh.sphere", name: "densa", radius: 0.3, at: [1, 0, 0], segments: 200, rings: 120 })
  const { info } = k.look({ view: "front", size: 256, wire: true })
  assert.deepEqual(info.unseen, ["dentro"])
  assert.deepEqual(info.objects.map((o: any) => o.id).sort(), ["caja", "densa"])
  const [caja] = info.objects.filter((o: any) => o.id === "caja"), side = 100 / info.cmPerPixel
  assert.ok(Math.abs(caja.pixels - side * side) < 0.03 * side * side, `la caja mide ${side}² y dice ${caja.pixels}`)
  assert.match(info.warnings.join(), /"densa".*Acércate/)
  assert.ok(!info.warnings.join().includes("caja"))
  // En una hoja solo cuenta lo que no se ve desde ningún lado
  run(k, { op: "mesh.box", name: "detras", size: 0.2, at: [0, 2, 0] })
  assert.deepEqual(k.look({ views: ["front", "top"], size: 128 }).info.unseen, ["dentro"])
  assert.deepEqual(k.look({ view: "front", size: 128 }).info.unseen, ["dentro", "detras"])
})

test("los rótulos tienen todas las letras del español, cada una con su dibujo", () => {
  const seen = new Map<string, string>()
  for (const [ch, g] of Object.entries(FONT_GLYPHS)) {
    assert.equal(seen.get(g.a), undefined, `«${ch}» se pinta igual que «${seen.get(g.a)}»`)
    seen.set(g.a, ch)
  }
  for (const ch of "áéíóúüñÁÉÍÓÚÜÑ¿¡°·×±≈→") assert.ok(FONT_GLYPHS[ch], `falta «${ch}»`)
  // Una letra con acento ocupa lo mismo que sin él; y las de otros idiomas salen sin su acento, no como un interrogante
  assert.equal(textWidth("muñéco"), textWidth("muneco"))
  assert.equal(textWidth("façana"), textWidth("facana"))
  assert.ok(textWidth("ï") === textWidth("i") && textWidth("ï") < textWidth("?"))
})

test("en la leyenda de regiones se sabe de quién es cada una", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "mesa", size: 1, at: [0, 0, 0.5] }, { op: "mesh.box", name: "otra", size: 1, at: [1.2, 0, 0.5] })
  const names = Object.keys(k.look({ view: "persp", size: 256, mode: "regions", focus: ["mesa"] }).info.legend)
  assert.ok(names.includes("mesa/front") && names.some((n) => n.startsWith("otra/")), names.join())
  assert.ok(Object.keys(k.look({ view: "persp", size: 256, mode: "regions", focus: ["mesa"], only: true }).info.legend).includes("front"))
})

test("dos cosas con una cara en el mismo sitio: se avisa, con la orden que lo arregla", () => {
  const k = fresh(), said = (o: Record<string, unknown> = {}): string[] => ((k.look({ views: ["front", "persp"], size: 256, ...o }).info.warnings ?? []) as string[]).filter((w) => w.includes("mismo sitio"))
  run(k, { op: "material.create", name: "a", color: "#aa3322" }, { op: "material.create", name: "b", color: "#2244aa" },
    { op: "mesh.box", name: "muro", size: [2, 0.2, 1], at: [0, 0, 0.5], material: "a" }, { op: "mesh.box", name: "zocalo", size: [1.2, 0.05, 0.2], at: [0, -0.075, 0.1], material: "b" })
  const [note, ...rest] = said()
  assert.equal(rest.length, 0, "una vez por hoja, no por vista")
  assert.match(note, /"zocalo" y "muro"/)
  assert.doesNotMatch(note, /Igual/, "la misma pareja, vista desde dos lados, se cuenta una vez")
  const fix = JSON.parse(note.slice(note.indexOf("{"), note.indexOf("}") + 1))
  assert.deepEqual([fix.target, ...fix.move], ["zocalo", 0, -0.001, 0], "la pequeña, y hacia fuera")
  run(k, { ...fix })
  assert.deepEqual(said(), [], "hecho lo que dice, ya no")
  // Apoyarse no es pelearse, y si las dos son del mismo color liso nadie lo nota
  run(k, { op: "object.transform", target: "zocalo", move: [0, 0, 0.9] }, { op: "object.transform", target: "zocalo", move: [0, 0.076, 0] })
  assert.deepEqual(said(), [], "una encima de otra")
  run(k, { op: "object.duplicate", target: "muro", name: "gemelo" })
  assert.deepEqual(said(), [], "del mismo color liso")
  run(k, { op: "material.assign", target: "gemelo", material: "b" })
  assert.match(said()[0], /"gemelo"/, "una copia en el mismo sitio")
  assert.equal(said({ ortho: true, views: ["top"] }).length, 1, "también sin perspectiva")
})

test("en un triángulo ancho se rellena lo mismo que punto a punto", () => {
  // Un abanico de astillas que cruzan toda la imagen, en cualquier dirección: la cuenta de qué tramo de cada fila cae dentro no puede comerse ninguno
  const l: Lens = { m: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), persp: false }
  for (let n = 0; n < 60; n++) {
    const turn = n * 0.7, c = [150 + 40 * Math.cos(n), 150 + 40 * Math.sin(n * 1.3)], P = [0, 0.05 + (n % 7) * 0.12, 2.9].flatMap((a) => [c[0] + 190 * Math.cos(turn + a), c[1] + 190 * Math.sin(turn + a), 1])
    const g = blank(W, H), area = (P[3] - P[0]) * (P[7] - P[1]) - (P[6] - P[0]) * (P[4] - P[1])
    drawFlat(g, 1, l, P, { corner: Uint32Array.of(0, 1, 2), vert: Uint32Array.of(0, 1, 2), triFace: Uint32Array.of(0) } as any, false, null)
    let wrong = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const px = x + 0.5, py = y + 0.5, side = (i: number, j: number): number => ((P[j] - P[i]) * (py - P[i + 1]) - (P[j + 1] - P[i + 1]) * (px - P[i])) / area
      const least = Math.min(side(0, 3), side(3, 6), side(6, 0))
      if (Math.abs(least) > 2e-6 && least > 0 !== (g.who[y * W + x] === 1)) wrong++
    }
    assert.equal(wrong, 0, `astilla ${n}`)
  }
})

test("solo se pelean las caras que se ven, de frente las dos y de objetos distintos", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "a", color: "#aa3322" }, { op: "material.create", name: "b", color: "#2244aa" }, { op: "mesh.box", name: "x", size: 1, material: "a" }, { op: "mesh.box", name: "y", size: [0.6, 1, 0.6], material: "b" },
    { op: "mesh.box", name: "delante", size: [3, 0.1, 3], at: [0, -1, 0], material: "a" }, { op: "mesh.box", name: "detras", size: [0.6, 1, 0.6], at: [0, 1, 0], material: "b" })
  // De frente y sin perspectiva; `y` tiene su cara de delante en el plano de la de `x`, y `detras` la suya justo contra la de atrás de `x`
  const l = lensOf(m4.mul(m4.orthographic(1, 1, 0.01, 20), m4.lookAt([0, -8, 0], [0, 0, 0], [0, 0, 1])), W, H, false), { items } = setStage(k.doc.state, { mode: "shaded" })
  const drawn = (...names: string[]): Seen => {
    const g = blank(W, H)
    watchTies(g, l)
    for (const n of names) {
      const i = items.findIndex((it) => it.obj.id === n), it = items[i]
      drawFlat(g, i + 1, lensIn(l, it.world), it.mesh.P, it.tri, it.flipped, null)
    }
    return g
  }
  const pairs = (g: Seen) => clashesIn(items, g).map((c) => `${c.a.obj.id}-${c.b.obj.id}`)
  assert.deepEqual(pairs(drawn("x", "y")), ["x-y"])
  assert.deepEqual(pairs(drawn("y", "x")), ["x-y"], "da igual cuál se dibuje antes")
  assert.deepEqual(pairs(drawn("x", "y", "delante")), [], "tapada después por otra cosa")
  assert.equal(drawn("detras", "x").ties!.length, 0, "la espalda de una contra la cara de otra es apoyarse")
  assert.equal(drawn("x", "x").ties!.length, 0, "consigo mismo, no")
})

test("en una hoja, cada vista sale igual que pedida sola", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 0.4, 0.7] }, { op: "mesh.sphere", name: "bola", radius: 0.4, at: [0.9, 0.5, 0.3] })
  const o = { ...base, size: 160, title: "" }, views = ["front", "persp", "top"], { canvas: sheet } = renderSheet(k.doc.state, views, o)
  views.forEach((view, n) => {
    const { canvas } = renderView(k.doc.state, { ...o, view }), x0 = (n % 2) * 162, y0 = Math.floor(n / 2) * 162
    let off = 0
    for (let y = 0; y < 160; y++) for (let x = 0; x < 160 * 3; x++) if (canvas.px[y * 480 + x] !== sheet.px[((y0 + y) * sheet.w + x0) * 3 + x]) off++
    assert.equal(off, 0, view)
  })
})

test("la luz se calcula una vez por píxel, salvo donde dos caras se juntan en él", () => {
  // La arista vertical de un cubo: lo que cae en medio es la mezcla de las dos caras, no una tercera cara que mire entre las dos
  const k = fresh()
  run(k, { op: "mesh.box", name: "cubo", size: 1 })
  let mixed = 0
  for (let size = 120; size < 150; size++) {
    const { canvas } = renderView(k.doc.state, { ...base, view: { azimuth: 30, elevation: 0 }, ortho: true, size, title: "" }), at = (x: number) => canvas.px[(Math.floor(size / 2) * size + x) * 3], row = Array.from({ length: size }, (_, x) => at(x))
    const steps = row.flatMap((v, x) => (x > size * 0.2 && x < size * 0.8 && Math.abs(v - row[x - 1]) > 3 ? [x] : []))
    if (steps.length !== 2) continue // la arista cae justo entre dos píxeles
    const [a, m, b] = [row[steps[0] - 1], row[steps[0]], row[steps[1]]]
    mixed++
    assert.ok(Math.abs(m - (a + b) / 2) <= 2, `tamaño ${size}: entre ${a} y ${b} sale ${m}`)
  }
  assert.ok(mixed > 5, `${mixed} tamaños con la arista dentro de un píxel`)
  // Dos regiones en la misma cara plana: el borde entre sus colores también sale suave
  run(k, { op: "mesh.imprint", target: "cubo", outline: { circle: 0.3 }, facing: "top", at: [0, 0, 0.5], tag: "disco" })
  const { canvas: { px } } = renderView(k.doc.state, { ...base, mode: "regions", view: "top", size: 200, title: "" }), count = new Map<string, number>()
  for (let y = 90; y < 160; y++) for (let x = 40; x < 160; x++) {
    const c = [0, 1, 2].map((d) => px[(y * 200 + x) * 3 + d]).join()
    count.set(c, (count.get(c) ?? 0) + 1)
  }
  assert.equal([...count.values()].filter((n) => n > 500).length, 2, "dos colores")
  assert.ok([...count.values()].filter((n) => n < 500).reduce((a, b) => a + b, 0) > 40, "y los píxeles del borde, mezcla de los dos")
})

test("un dibujo con cantos se mira píxel a píxel; uno borroso, de cuatro en cuatro", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "suelo", size: [1, 1] }, { op: "material.create", name: "damero", color: "#ffffff", layers: [{ name: "cuadros", set: { color: "#000000" }, mask: { checker: { size: 0.021 } } }] }, { op: "material.create", name: "nubes", color: "#ffffff", layers: [{ name: "manchas", set: { color: "#000000" }, mask: { noise: { size: 0.05, octaves: 1 } } }] })
  /** Cuánto cambian dos píxeles vecinos del mismo bloque de 2 × 2, y dos de bloques distintos. */
  const jumps = (material: string): [number, number] => {
    run(k, { op: "material.assign", target: "suelo", material })
    const { canvas: { px, w } } = renderView(k.doc.state, { ...base, mode: "shaded", view: "top", size: 200, title: "" }), out: [number, number] = [0, 0]
    for (let y = 40; y < 160; y++) for (let x = 40; x < 160; x++) out[x & 1] += Math.abs(px[(y * w + x) * 3] - px[(y * w + x + 1) * 3])
    return out
  }
  const [inA, outA] = jumps("damero"), [inB, outB] = jumps("nubes")
  assert.ok(inA > outA * 0.8 && inA > 1000, `damero: ${inA} dentro y ${outA} fuera`)
  assert.ok(inB < outB * 0.2 && outB > 1000, `nubes: ${inB} dentro y ${outB} fuera`)
})

test("una vista que no se entiende es un error, no una imagen vacía", async () => {
  const k: any = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  k.do({ ops: [{ op: "mesh.box", name: "caja" }] })
  for (const view of [{ position: [1, 1, 1], target: [0, 0, 0] }, { azimuth: 30 }, { azimuth: "x", elevation: 2 }]) await assert.rejects(async () => k.look({ view }), /Vista desconocida/)
  await k.close()
})

test("resaltar unas caras que no existen se dice, también si el objeto no se ve", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "detras", size: 0.2, at: [0, 3, 0] })
  assert.throws(() => renderView(k.doc.state, { ...base, view: "front", highlight: { object: "detras", faces: "@no-hay" } as any }), /no-hay/)
})

test("un PNG se comprime por trozos y sale entero, y los mismos bytes con un hilo que con varios", () => {
  /** Los puntos de un PNG, deshaciendo el filtro de cada fila. zlib comprueba él mismo la suma de control. */
  const open = (png: Buffer, w: number, h: number, channels: number): Buffer => {
    const parts: Buffer[] = []
    for (let o = 8; o < png.length; o += 12 + png.readUInt32BE(o)) {
      const body = png.subarray(o + 4, o + 8 + png.readUInt32BE(o))
      assert.equal(crc32(body), png.readUInt32BE(o + 4 + body.length))
      if (body.toString("latin1", 0, 4) === "IDAT") parts.push(body.subarray(4))
    }
    const raw = inflateSync(Buffer.concat(parts)), n = w * channels, out = Buffer.alloc(n * h)
    assert.equal(raw.length, (n + 1) * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < n; x++) {
      const v = raw[y * (n + 1) + 1 + x]
      out[y * n + x] = raw[y * (n + 1)] === 3 ? v + (((x >= channels ? out[y * n + x - channels] : 0) + (y ? out[(y - 1) * n + x] : 0)) >> 1) : v
    }
    return out
  }
  try {
    for (const [w, h, channels] of [[900, 700, 3], [1, 1, 3], [64, 3, 4], [3000, 40, 1]] as const) for (const kind of ["flat", "photo"] as const) {
      const data = Uint8Array.from({ length: w * h * channels }, (_, i) => (i % 97 < 60 ? 40 : (i * 7919) >> 5)), [one, many] = [1, 4].map((n) => { crewOf(n); return encodePNG(w, h, data, channels, kind) })
      assert.ok(one.equals(many), `${w}×${h}, ${kind}`)
      assert.ok(open(one, w, h, channels).equals(Buffer.from(data)), `${w}×${h}, ${kind}`)
    }
  } finally {
    crewOf(4)
  }
})
