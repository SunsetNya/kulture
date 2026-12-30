import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import * as prim from "../src/mesh/primitives.ts"
import { buildEdgeField, edgeMask, edgeSum, edgesAt } from "../src/tex/edgefield.ts"
import { noise3, fbm, ridged, cells, roundDots } from "../src/tex/noise.ts"
import { normalizeLayers, normalizeMask } from "../src/tex/grammar.ts"
import { compileTexture, setFootprint } from "../src/tex/eval.ts"
import { lowerTexture } from "../src/tex/ir.ts"
import { objectTexture, surfaceSamples, texKey, prepareTexture, textureSummary } from "../src/tex/prepare.ts"
import { hexToLinear, srgbToLinear, linearToSrgb } from "../src/tex/color.ts"
import { type Layer, SURF_SIZE } from "../src/tex/types.ts"
import { findPreset } from "../src/tex/presets.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import type { State } from "../src/core/doc.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
/** Una escena con un objeto y un material con las capas dadas. */
function scene(ops: Record<string, unknown>[], layers: unknown[], id = "pieza"): { state: State; k: Kulture } {
  const k = fresh()
  const r = k.do({ ops: [...ops, { op: "material.create", name: "m", color: "#808080", roughness: 0.6 }, { op: "material.assign", target: id, material: "m" }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const materials = new Map(k.doc.state.materials)
  materials.set("m", { ...materials.get("m")!, layers: normalizeLayers(layers), rev: 1000 })
  return { state: { ...k.doc.state, materials }, k }
}
const coverage = (state: State, id: string, layer: number, n = 20000) => {
  const ot = objectTexture(state, state.objects.get(id)!)
  const S = surfaceSamples(ot.tri, n)
  let sum = 0
  for (let i = 0; i < S.count; i++) sum += ot.layerAmount(0, layer, S.p.subarray(i * 3, i * 3 + 3), S.n.subarray(i * 3, i * 3 + 3), S.tri[i])
  return sum / S.count
}
const SPHERE = [{ op: "mesh.sphere", name: "pieza", radius: 0.5, kind: "ico", subdivisions: 3 }]
const BOX = [{ op: "mesh.box", name: "pieza", size: 1 }]

/** Las dos sumas en un punto: la de los cantos que salen y la de los que entran. */
const sampleEdgeField = (f: Parameters<typeof edgeSum>[0], x: number, y: number, z: number, w: number, out: Float64Array): void => { for (const ch of [0, 1]) out[ch] = edgeSum(f, x, y, z, w, ch) }

test("color: la conversión sRGB es la exacta y de ida y vuelta", () => {
  assert.ok(Math.abs(srgbToLinear(0.5) - 0.21404) < 1e-5)
  for (const c of [0, 0.01, 0.2, 0.5, 0.9, 1]) assert.ok(Math.abs(linearToSrgb(srgbToLinear(c)) - c) < 1e-12)
})

test("ruido: en rango, centrado y determinista", () => {
  let sum = 0, lo = Infinity, hi = -Infinity
  const n = 20000
  for (let i = 0; i < n; i++) {
    const v = fbm(i * 0.37, i * 0.11 + 3, i * 0.23 - 7, 4, 0.5, 2, 5)
    sum += v
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  assert.ok(lo >= 0 && hi <= 1)
  assert.ok(Math.abs(sum / n - 0.5) < 0.02, `media ${sum / n}`)
  assert.equal(noise3(1.3, 2.7, -4.1, 9), noise3(1.3, 2.7, -4.1, 9))
  assert.notEqual(noise3(1.3, 2.7, -4.1, 9), noise3(1.3, 2.7, -4.1, 10))
  const out = new Float64Array(3)
  cells(0.3, 0.4, 0.5, 1, 0, out)
  assert.ok(out[0] <= out[1] && out[2] >= 0 && out[2] < 1)
})

test("puntos sueltos: redondos y del mismo tamaño en cualquier cara, sin tocarse, y en filas sin desorden", () => {
  const S = 12, N = 900
  for (const [n0, jitter, radius] of [[[0, 0, 1], 1, 0.3], [[0.6, 0, 0.8], 1, 0.3], [[0.48, 0.6, 0.64], 1, 0.2], [[0, 0, 1], 0, 0.2]] as const) {
    // Una cara plana con esa inclinación; la primera, justo entre dos capas de celdas
    const [x, y, z] = n0, k = 1 / (1 + z), e = [1 - x * x * k, -x * y * k, -x], f = [y * e[2] - z * e[1], z * e[0] - x * e[2], x * e[1] - y * e[0]], ink = new Uint8Array(N * N), seen = new Uint8Array(N * N), sizes: number[] = [], name = `cara ${n0}, desorden ${jitter}`
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const u = (i / N) * S, v = (j / N) * S; ink[j * N + i] = roundDots(u * e[0] + v * f[0], u * e[1] + v * f[1], u * e[2] + v * f[2], x, y, z, jitter, radius, 0, 0.1, 3) > 0.5 ? 1 : 0 }
    for (let s = 0; s < N * N; s++) {
      if (!ink[s] || seen[s]) continue
      const spot = [s]
      let rim = false, cx = 0, cy = 0, far = 0
      seen[s] = 1
      for (const c of spot) {
        const i = c % N, j = (c / N) | 0
        cx += i
        cy += j
        if (!i || !j || i === N - 1 || j === N - 1) rim = true
        for (const o of [i ? c - 1 : c, i < N - 1 ? c + 1 : c, c - N, c + N]) if (ink[o] && !seen[o]) (seen[o] = 1), spot.push(o)
      }
      if (rim) continue
      for (const c of spot) far = Math.max(far, Math.hypot((c % N) - cx / spot.length, ((c / N) | 0) - cy / spot.length))
      const r = Math.sqrt(spot.length / Math.PI)
      if (r > 5) assert.ok(far < 1.12 * r + 1, `${name}: una mancha de radio ${r} llega a ${far}`)
      sizes.push((r * S) / N)
    }
    sizes.sort((a, b) => a - b)
    assert.ok(sizes.length > 60, `${name}: hay ${sizes.length}`)
    // Casi todos, enteros; los demás, encogidos para no tocar a otro
    assert.ok(Math.abs(sizes[Math.floor(sizes.length * 0.7)] - 0.95 * radius) < 0.02, `${name}: el radio es ${sizes[Math.floor(sizes.length * 0.7)]}`)
    if (!jitter) assert.ok(sizes[0] > 0.9 * radius, `${name}: el menor mide ${sizes[0]}`)
  }
  assert.throws(() => normalizeMask({ cells: { size: 0.01, radius: 0.2 } }, "mask"), /puntos redondos/)
  assert.deepEqual(normalizeMask({ cells: { mode: "dots", size: 0.01, radius: 0.2, vary: 0.5 } }, "mask"), { cells: { mode: "dots", size: 0.01, radius: 0.2, vary: 0.5 } })
})

test("cantos: un canto de 90° suma π/2, una esquina más, y un cilindro liso no se marca", () => {
  const out = new Float64Array(2)
  const f = buildEdgeField(prim.box([1, 1, 1], [1, 1, 1]), { smooth: 30, maxWidth: 0.004 })
  sampleEdgeField(f, 0.5, 0.5, 0, 0.004, out)
  assert.ok(Math.abs(out[0] - Math.PI / 2) < 0.016 && out[1] === 0)
  sampleEdgeField(f, 0.5, 0.496, 0, 0.004, out)
  assert.ok(out[0] < 1e-9, "a una anchura de distancia ya no llega")
  sampleEdgeField(f, 0.5, 0.5, 0.5, 0.004, out)
  assert.ok(Math.abs(out[0] - 2.356) < 0.07)
  for (const sides of [8, 12, 32, 128]) {
    const g = buildEdgeField(prim.cylinder({ radius: 0.02, height: 0.1, segments: sides }), { smooth: 60, maxWidth: 0.004 })
    sampleEdgeField(g, 0.02, 0, 0, 0.004, out)
    const onEdge = out[0]
    const a = Math.PI / sides, r = 0.02 * Math.cos(a)
    sampleEdgeField(g, r * Math.cos(a), r * Math.sin(a), 0, 0.004, out)
    assert.ok(onEdge > 0.19 && onEdge < 0.21 && out[0] > 0.19 && out[0] < 0.21, `${sides} lados: ${onEdge} / ${out[0]}`)
    assert.equal(edgeMask(onEdge), 0)
  }
  // Con suavizado de 30°, las aristas de 45° de un cilindro de 8 lados son vivas
  const g = buildEdgeField(prim.cylinder({ radius: 0.02, height: 0.1, segments: 8 }), { smooth: 30, maxWidth: 0.004 })
  sampleEdgeField(g, 0.02, 0, 0, 0.004, out)
  assert.ok(Math.abs(out[0] - Math.PI / 4) < 0.016)
  // Malla vacía o abierta: nada que sumar, sin lanzar
  const e = buildEdgeField(prim.plane([1, 1], [1, 1]), { smooth: 30, maxWidth: 0.01 })
  sampleEdgeField(e, 0, 0, 0, 0.01, out)
  assert.equal(out[0] + out[1], 0)
})

test("huecos: el rincón de una pieza en L es cóncavo", () => {
  const k = fresh()
  const r = k.do({ ops: [{ op: "mesh.box", name: "a", size: [1, 1, 0.2], at: [0, 0, 0.1] }, { op: "mesh.box", name: "b", size: [0.2, 1, 1], at: [-0.4, 0, 0.5] }, { op: "mesh.boolean", target: "a", tool: "b", mode: "union" }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const f = buildEdgeField(k.doc.state.objects.get("a")!.mesh!, { smooth: 30, maxWidth: 0.01 })
  const out = new Float64Array(2)
  // La malla de «a» está centrada en su origen (z local de −0.1 a 0.9): el rincón queda en x = −0.3, z = 0.1
  sampleEdgeField(f, -0.3, 0, 0.1, 0.01, out)
  assert.ok(Math.abs(out[1] - Math.PI / 2) < 0.02 && out[0] < 1e-9, `cóncavo ${out[1]}, convexo ${out[0]}`)
})

test("coverage decide cuánta superficie cubre una capa", () => {
  for (const c of [0.1, 0.3, 0.7]) {
    const { state } = scene(SPHERE, [{ name: "manchas", set: { color: "#000000" }, mask: { noise: { size: 0.08 }, coverage: c } }])
    const got = coverage(state, "pieza", 0)
    assert.ok(Math.abs(got - c) < 0.04, `coverage ${c} cubre ${got}`)
  }
  const { state } = scene(SPHERE, [{ name: "celdas", set: { color: "#000000" }, mask: { cells: { size: 0.1 }, coverage: 0.5 } }])
  assert.ok(Math.abs(coverage(state, "pieza", 0) - 0.5) < 0.05)
})

test("and, or y not son producto, unión e inverso", () => {
  const prep = prepareTexture(scene(BOX, [{ name: "a", set: { roughness: 1 }, mask: 0.5 }]).state, scene(BOX, [{ name: "a", set: { roughness: 1 }, mask: 0.5 }]).state.objects.get("pieza")!)
  const mk = (mask: unknown) => compileTexture({ ...prep, slots: [{ ...prep.slots[0], layers: [{ name: "x", set: { roughness: 1 }, mask: normalizeMask(mask, "mask") }] }] })
  const at = (mask: unknown) => mk(mask).layerAmount(0, 0, 0.1, 0.2, 0.3, 0, 0, 1, 0)
  assert.ok(Math.abs(at({ and: [0.5, 0.4] }) - 0.2) < 1e-12)
  assert.ok(Math.abs(at({ or: [0.5, 0.4] }) - 0.7) < 1e-12)
  assert.ok(Math.abs(at({ not: 0.25 }) - 0.75) < 1e-12)
  const n = at({ noise: { size: 0.3 } })
  assert.ok(Math.abs(at({ and: [{ noise: { size: 0.3 } }, { not: { noise: { size: 0.3 } } }] }) - n * (1 - n)) < 1e-12)
  assert.ok(Math.abs(at({ noise: { size: 0.3 }, invert: true }) - (1 - n)) < 1e-12)
})

test("las capas mezclan en lineal, la altura siempre suma y los modos son exactos", () => {
  const layers: Layer[] = normalizeLayers([
    { name: "blanco", set: { color: "#ffffff", height: 0.001 }, mask: 0.5 },
    { name: "mate", set: { roughness: 0.5, height: 0.002 }, blend: "multiply" },
    { name: "brillo", set: { metallic: 0.25 }, blend: "add", amount: 0.5 },
  ])
  const base = prepareTexture(scene(BOX, []).state, scene(BOX, []).state.objects.get("pieza")!)
  const tex = compileTexture({ ...base, slots: [{ id: "m", color: "#000000", metallic: 0.1, roughness: 0.6, emissive: "#000000", emissiveStrength: 0, opacity: 1, layers }] })
  const out = new Float64Array(12)
  tex.surface(0, 0, 0, 0, 0, 0, 1, 0, 0, out)
  assert.ok(Math.abs(out[0] - 0.5) < 1e-12, "negro y blanco al 50 % dan 0.5 lineal")
  assert.ok(Math.abs(out[4] - 0.3) < 1e-12, "multiply: 0.6 × 0.5")
  assert.ok(Math.abs(out[3] - 0.225) < 1e-12, "add: 0.1 + 0.25 × 0.5")
  assert.ok(Math.abs(out[11] - 0.0025) < 1e-12, "altura: 0.5 × 1 mm + 2 mm")
  assert.equal(tex.hasHeight(0), true)
  assert.equal(tex.flat(0), false)
})

test("regiones: la que existe pinta sus caras; la que no, vale 0 y avisa sin romper", () => {
  const { state } = scene(BOX, [
    { name: "tapa", set: { color: "#ff0000" }, mask: { region: "top" } },
    { name: "fantasma", set: { color: "#00ff00" }, mask: { region: "no-existe" } },
    { name: "lados", set: { roughness: 1 }, mask: { faces: "+x" } },
  ])
  const o = state.objects.get("pieza")!
  const prep = prepareTexture(state, o)
  assert.equal(prep.warnings.length, 1)
  assert.match(prep.warnings[0], /fantasma.*pieza.*top/s)
  assert.ok(Math.abs(coverage(state, "pieza", 0) - 1 / 6) < 0.01)
  assert.equal(coverage(state, "pieza", 1), 0)
  assert.ok(Math.abs(coverage(state, "pieza", 2) - 1 / 6) < 0.01)
})

test("los tamaños automáticos siguen al tamaño del objeto y la escala no deforma el patrón", () => {
  const big = scene(BOX, [{ name: "n", set: { color: "#000000" }, mask: "noise" }])
  const small = scene([{ op: "mesh.box", name: "pieza", size: 1 }, { op: "object.transform", target: "pieza", scale: 0.1 }], [{ name: "n", set: { color: "#000000" }, mask: "noise" }])
  const pb = prepareTexture(big.state, big.state.objects.get("pieza")!), ps = prepareTexture(small.state, small.state.objects.get("pieza")!)
  assert.ok(Math.abs(pb.D - 1) < 1e-9 && Math.abs(ps.D - 0.1) < 1e-9, "D se mide en metros reales")
  const ob = objectTexture(big.state, big.state.objects.get("pieza")!), os = objectTexture(small.state, small.state.objects.get("pieza")!)
  // El mismo punto local da el mismo valor: el patrón escala con el objeto cuando el tamaño es automático
  for (const p of [[0.5, 0.1, 0.2], [0.2, 0.5, -0.3], [-0.5, 0.4, 0.4]])
    assert.ok(Math.abs(ob.layerAmount(0, 0, p, [1, 0, 0], 0) - os.layerAmount(0, 0, p, [1, 0, 0], 0)) < 1e-9)
})

test("cantos y huecos como máscara de capa", () => {
  const { state } = scene(BOX, [{ name: "desgaste", set: { color: "#ffffff" }, mask: { edges: { width: 0.02 }, breakup: 0 } }, { name: "roto", set: { color: "#ffffff" }, mask: { edges: { width: 0.02 } } }])
  const ot = objectTexture(state, state.objects.get("pieza")!)
  assert.ok(ot.layerAmount(0, 0, [0.5, 0.5, 0], [0.7, 0.7, 0], 0) >= 0.99)
  assert.equal(ot.layerAmount(0, 0, [0.5, 0, 0], [1, 0, 0], 0), 0)
  // Con el borde roto por ruido (por defecto), la franja deja de ser una línea uniforme
  let on = 0
  const n = 400
  for (let i = 0; i < n; i++) on += ot.layerAmount(0, 1, [0.5, 0.489, -0.45 + (0.9 * i) / n], [1, 0, 0], 0)
  assert.ok(on / n > 0.15 && on / n < 0.9, `cobertura a media franja ${on / n}`)
})

test("una copia en espejo conserva sus cantos y sus huecos: no se cambian unos por otros", () => {
  const { state } = scene([...BOX, { op: "object.transform", target: "pieza", set: { position: [2, 0, 0] } }, { op: "object.duplicate", target: "pieza", name: "otra", mirror: "x" }], [{ name: "canto", set: { color: "#ffffff" }, mask: { edges: { width: 0.02 }, breakup: 0 } }, { name: "hueco", set: { color: "#000000" }, mask: { cavity: { width: 0.02 }, breakup: 0 } }])
  const other = { ...state.objects.get("otra")!, materials: ["m"] }, ot = objectTexture({ ...state, objects: new Map([...state.objects, ["otra", other]]) }, other)
  // El canto de una caja sale hacia fuera por los dos lados del espejo
  assert.ok(ot.layerAmount(0, 0, [-0.5, 0.5, 0], [-0.7, 0.7, 0], 0) >= 0.99, "es un canto")
  assert.ok(ot.layerAmount(0, 1, [-0.5, 0.5, 0], [-0.7, 0.7, 0], 0) <= 0.01, "y no un hueco")
})

test("gradiente por porcentaje de la caja y orientación suave", () => {
  const { state } = scene(BOX, [{ name: "g", set: { color: "#ffffff" }, mask: { gradient: { axis: "z", from: "0%", to: "100%" } } }, { name: "polvo", set: { color: "#ffffff" }, mask: { facing: "+z", within: 30 } }])
  const ot = objectTexture(state, state.objects.get("pieza")!)
  assert.ok(Math.abs(ot.layerAmount(0, 0, [0.5, 0, -0.25], [1, 0, 0], 0) - 0.25) < 1e-9)
  assert.equal(ot.layerAmount(0, 1, [0, 0, 0.5], [0, 0, 1], 0), 1)
  assert.equal(ot.layerAmount(0, 1, [0.5, 0, 0], [1, 0, 0], 0), 0)
})

test("una mancha: entera en su sitio, a medias a medio camino, nada a su radio; por un trazo y en espejo", () => {
  const { state } = scene(BOX, [{ name: "punto", set: { color: "#ffffff" }, mask: { spot: { at: [0.5, 0.2, 0], radius: 0.1 } } }, { name: "trazo", set: { color: "#ffffff" }, mask: { spot: { at: [[0.2, 0, 0.5], [0.4, 0, 0.5], [0.4, 0.3, 0.5]], radius: 0.05, soft: 0.2, mirror: "x" } } }])
  const ot = objectTexture(state, state.objects.get("pieza")!), at = (layer: number, x: number, y: number, z: number): number => ot.layerAmount(0, layer, [x, y, z], [0, 0, 1], 0)
  assert.equal(at(0, 0.5, 0.2, 0), 1); assert.ok(Math.abs(at(0, 0.5, 0.25, 0) - 0.5) < 1e-3); assert.equal(at(0, 0.5, 0.31, 0), 0); assert.equal(at(0, -0.5, 0.2, 0), 0, "sin espejo, solo a un lado")
  for (const s of [1, -1]) { assert.equal(at(1, 0.3 * s, 0.03, 0.5), 1); assert.equal(at(1, 0.41 * s, 0.2, 0.5), 1); assert.equal(at(1, 0.3 * s, 0.06, 0.5), 0); assert.equal(at(1, 0.4 * s, 0.36, 0.5), 0) }
})

test("la gramática rechaza lo que no entiende y dice cómo arreglarlo", () => {
  const cases: [unknown, RegExp, RegExp][] = [
    [[{ name: "a", set: { color: "red" }, mask: "curvature" }], /layers\[0\]\.mask/, /edges/],
    [[{ name: "a", set: { color: "red" }, mask: "cuerno" }], /no es una máscara/, /region/],
    [[{ name: "a", set: { color: "red" }, mask: { voronoi: {} } }], /voronoi/, /cells/],
    [[{ name: "a", set: { color: "red" }, mask: { noise: { scale: 5 } } }], /noise\.scale/, /size.*metros/],
    [[{ name: "a", set: { color: "red" }, mask: { noise: {}, cells: {} } }], /un solo campo/, /and/],
    [[{ name: "a", set: { color: "red" }, mask: { noise: {}, coverage: 0.3, levels: [0, 1] } }], /coverage.*levels/, /./],
    [[{ name: "a", set: { bump: 1 } }], /set\.bump/, /height/],
    [[{ name: "a", set: { color: "red" }, mask: { sphere: { at: [0, 0, 0] } } }], /sphere/, /spot/], [[{ name: "a", set: { color: "red" }, mask: { spot: { radius: 0.1 } } }], /spot\.at.*falta dónde/, /./], [[{ name: "a", set: { color: "red" }, mask: { spot: { at: [[0, 0]] } } }], /spot\.at/, /./],
    [[{ name: "a", set: { height: 0.5 } }], /demasiado relieve/, /metros/],
    [[{ name: "a", set: { color: "no-es-color" } }], /no es un color/, /rrggbb/],
    [[{ name: "a", set: { color: "red" } }, { name: "a", set: { color: "blue" } }], /dos capas/, /único/],
    [[{ name: "a", set: { color: "red" }, amount: 2 }], /amount/, /./],
    [[{ name: "a", set: { color: "red" }, mask: { faces: [0, 1] } }], /índices/, /región/],
    [[{ name: "a", set: { metalness: 1 } }], /metalness/, /metallic/],
    [[{ name: "a", set: {} }], /no cambia nada/, /./],
  ]
  for (const [input, message, hint] of cases)
    assert.throws(() => normalizeLayers(input), (e: any) => message.test(e.message) && hint.test(String(e.details?.hint ?? ".")), JSON.stringify(input))
})

test("la clave de textura cambia con las capas y no al mover el objeto", () => {
  const { state, k } = scene(BOX, [{ name: "n", set: { color: "#000000" }, mask: "noise" }])
  const o = state.objects.get("pieza")!
  const key = texKey(state, o)
  assert.ok(key)
  assert.equal(texKey(k.doc.state, o), null, "sin capas no hay textura")
  const moved = { ...o, t: [3, 2, 1] as [number, number, number] }
  assert.equal(texKey({ ...state, objects: new Map([["pieza", moved]]) }, moved), key)
  const materials = new Map(state.materials)
  materials.set("m", { ...materials.get("m")!, rev: 1001 })
  assert.notEqual(texKey({ ...state, materials }, o), key)
})

test("el gradiente de altura de una rampa es el analítico", () => {
  const { state } = scene(BOX, [{ name: "rampa", set: { height: 0.004 }, mask: { gradient: { axis: "x", from: -0.5, to: 0.5 } } }])
  const tex = compileTexture(prepareTexture(state, state.objects.get("pieza")!))
  const g = new Float64Array(3)
  tex.heightGradient(0, 0.1, 0.2, 0.5, 0, 0, 1, 0, 1e-4, g)
  assert.ok(Math.abs(g[0] - 0.004) < 1e-9 && Math.abs(g[1]) < 1e-12 && Math.abs(g[2]) < 1e-12)
})

// ------------------------------------------------------------------ piezas, rampas y lejanía

/** Color lineal y resto de valores de un objeto en un punto (espacio de patrón). */
function at(state: State, id: string, p: number[], n: number[], tri = 0): Float64Array {
  const o = state.objects.get(id)!
  const out = new Float64Array(SURF_SIZE)
  compileTexture(prepareTexture(state, o)).surface(0, p[0], p[1], p[2], n[0], n[1], n[2], tri, 0, out)
  return out
}

test("piezas por losas: un tono por losa, junta entre ellas y la veta a lo largo", () => {
  const k = fresh()
  const r: any = k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [4, 3] }, { op: "material.create", name: "m", color: "#808080", pieces: { by: "tiles", size: [1, 0.2], offset: 0.5, gap: 0.004, gapColor: "#000000", vary: 0.3, tilt: 0 } }, { op: "material.assign", target: "suelo", material: "m" }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const st = k.doc.state, base = srgbToLinear(128 / 255)
  const g = (x: number, y: number) => at(st, "suelo", [x, y, 0], [0, 0, 1])[0]
  // Dentro de una losa (x de 0 a 1 en la hilada 0) el tono es el mismo; entre losas cambia, y nunca más de lo pedido
  assert.equal(g(0.1, 0.05), g(0.9, 0.15))
  const tones = new Set<number>()
  for (let i = -2; i < 2; i++) for (let j = -5; j < 5; j++) tones.add(g(i + 0.3 - 0.5 * j, j * 0.2 + 0.1))
  assert.ok(tones.size > 30, `${tones.size} tonos distintos en 40 losas`)
  for (const t of tones) assert.ok(t >= base * 0.7 - 1e-9 && t <= base * 1.3 + 1e-9)
  // La junta: en la línea entre hiladas y entre losas de la misma hilada; la hilada siguiente va corrida media losa
  assert.ok(g(0.4, 0.2) < base * 0.2 && g(1, 0.1) < base * 0.2, "junta")
  assert.ok(g(1, 0.3) > base * 0.6 && g(0.5, 0.3) < base * 0.2, "la hilada de al lado va corrida")
  assert.match((k.do({ ops: [{ op: "material.create", name: "x", pieces: { by: "tiles" } }] }).error as any).message, /size/)
  assert.match((k.do({ ops: [{ op: "material.create", name: "x", pieces: { by: "part" } }] }).error as any).hint, /parts/)
  assert.match((k.do({ ops: [{ op: "material.create", name: "x", pieces: { by: "parts", variar: 1 } }] }).error as any).hint, /vary/)
  // Se quitan con "none"
  assert.equal(k.do({ ops: [{ op: "material.update", id: "m", pieces: "none" }] }).ok, true)
  assert.equal(k.doc.state.materials.get("m")!.pieces, undefined)
})

test("piezas por partes: cada parte suelta con su tono y su veta; dos copias del mueble no salen iguales", () => {
  const k = fresh()
  const layers = [{ name: "fibra", set: { color: "#000000" }, mask: { noise: { size: 0.01, stretch: 40, octaves: 1 } } }]
  // Un poste de pie y un travesaño tumbado, unidos en una sola malla
  const ops = [
    { op: "mesh.box", name: "a", size: [0.1, 0.1, 1], at: [0, 0, 0.5] }, { op: "mesh.box", name: "b", size: [1, 0.1, 0.1], at: [0.8, 0, 0.5] }, { op: "object.join", target: ["a", "b"], name: "marco" },
    { op: "object.duplicate", target: "marco", move: [0, 2, 0] },
    { op: "material.create", name: "m", color: "#ffffff", layers, pieces: { by: "parts", vary: 0 } }, { op: "material.assign", target: ["marco"], material: "m" },
  ]
  const r: any = k.do({ ops })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const st = k.doc.state, o = st.objects.get("marco")!
  const prep = prepareTexture(st, o)
  assert.equal(prep.parts!.axis.length, 2)
  assert.deepEqual([...prep.parts!.axis].sort(), [0, 2], "una de pie (z) y otra tumbada (x)")
  const S = surfaceSamples(trianglesOf(o.mesh!, o.smooth), 4000)
  const tex = compileTexture(prep), a = new Float64Array(SURF_SIZE), b = new Float64Array(SURF_SIZE)
  // Avanzar 5 mm a lo largo de la veta cambia mucho menos que a través
  const step = [[0, 0], [0, 0]]
  for (let i = 0; i < S.count; i++) {
    const part = prep.parts!.of[S.tri[i]], ax = prep.parts!.axis[part]
    const p = [S.p[i * 3], S.p[i * 3 + 1], S.p[i * 3 + 2]], n = [S.n[i * 3], S.n[i * 3 + 1], S.n[i * 3 + 2]]
    if (Math.abs(n[ax]) > 0.5) continue
    tex.surface(0, p[0], p[1], p[2], n[0], n[1], n[2], S.tri[i], 0, a)
    for (const [w, k2] of [[0, ax], [1, [0, 1, 2].find((q) => q !== ax && Math.abs(n[q]) < 0.5)!]]) {
      const q = [...p]
      q[k2] += 0.005
      tex.surface(0, q[0], q[1], q[2], n[0], n[1], n[2], S.tri[i], 0, b)
      step[w][0] += Math.abs(a[0] - b[0])
      step[w][1]++
    }
  }
  const along = step[0][0] / step[0][1], across = step[1][0] / step[1][1]
  assert.ok(along < across * 0.12, `a lo largo ${along}, a través ${across}`)
  // La copia lleva el mismo material y sale de otro trozo de madera
  const copy = [...st.objects.values()].find((x) => x.id !== "marco" && x.kind === "mesh")!
  const other = prepareTexture({ ...st, objects: new Map([...st.objects, [copy.id, { ...copy, materials: ["m"] }]]) }, { ...copy, materials: ["m"] })
  assert.notEqual(other.rnd, prep.rnd)
  assert.notEqual(texKey(st, o), texKey({ ...st, objects: new Map([...st.objects, [copy.id, { ...copy, materials: ["m"] }]]) }, { ...copy, materials: ["m"] }))
})

test("rampa de color: la máscara dice por dónde va y `amount` cuánto se nota", () => {
  const { state } = scene(BOX, [{ name: "r", set: { color: ["#000000", "#ff0000", "#ffffff"] }, mask: { gradient: { axis: "z" } } }])
  const c = (z: number) => at(state, "pieza", [0.5, 0, z], [1, 0, 0])
  const lo = -0.5
  assert.ok(c(lo)[0] < 1e-9 && Math.abs(c(lo + 0.5)[0] - 1) < 1e-9 && c(lo + 0.5)[1] < 1e-9 && Math.abs(c(lo + 1)[1] - 1) < 1e-9)
  assert.ok(Math.abs(c(lo + 0.25)[0] - 0.5) < 1e-9, "entre dos colores, la mezcla es lineal")
  assert.throws(() => normalizeLayers([{ name: "x", set: { color: ["#000000"] } }]), /rampa/)
  assert.throws(() => normalizeLayers([{ name: "x", set: { color: ["#000000", "no-es-color"] } }]), /color/)
  // Lo mismo con su luz, por la fuerza que lleve: brasas
  const hot = scene(BOX, [{ name: "b", set: { emissive: ["#000000", "#ff0000", "#ffffff"], emissiveStrength: 4 }, mask: { gradient: { axis: "z" } } }]).state, e = (z: number) => [...at(hot, "pieza", [0.5, 0, z], [1, 0, 0])].slice(5, 8)
  assert.deepEqual(e(-0.5).map((v) => Math.round(v * 1e6) / 1e6), [0, 0, 0])
  assert.ok(Math.abs(e(-0.25)[0] - 2) < 1e-6 && Math.abs(e(0)[0] - 4) < 1e-6 && e(0)[1] < 1e-6 && Math.abs(e(0.5)[2] - 4) < 1e-6, `${e(-0.25)} · ${e(0)} · ${e(0.5)}`)
  // [r, g, b] en números sigue siendo un color, no una rampa
  assert.equal(typeof normalizeLayers([{ name: "x", set: { color: [1, 0, 0] } }])[0].set.color, "string")
})

test("desde lejos, un dibujo más fino que el píxel vale su media", () => {
  for (const mask of [{ noise: { size: 0.004 } }, { noise: { size: 0.004 }, coverage: 0.2, sharp: 0.6 }, { cells: { size: 0.004, mode: "random" }, power: 2 }, { weave: { size: 0.004 } }, { rings: { size: 0.003, profile: "wood", wobble: 0 } }, { noise: { size: 0.004 }, levels: [0.6, 0.2], invert: true }]) {
    const { state } = scene(BOX, [{ name: "a", set: { color: "#ffffff" }, mask }])
    const o = state.objects.get("pieza")!, tex = compileTexture(prepareTexture(state, o))
    const S = surfaceSamples(trianglesOf(o.mesh!, o.smooth), 6000)
    const run = (foot: number) => {
      setFootprint(foot)
      let sum = 0, sum2 = 0
      for (let i = 0; i < S.count; i++) {
        const v = tex.layerAmount(0, 0, S.p[i * 3], S.p[i * 3 + 1], S.p[i * 3 + 2], S.n[i * 3], S.n[i * 3 + 1], S.n[i * 3 + 2], S.tri[i])
        sum += v
        sum2 += v * v
      }
      setFootprint(0)
      const mean = sum / S.count
      return { mean, dev: Math.sqrt(Math.max(0, sum2 / S.count - mean * mean)) }
    }
    const near = run(0), far = run(0.05)
    assert.ok(near.dev > 0.1 && Math.abs(near.mean - far.mean) < 0.03, `${JSON.stringify(mask)}: cerca ${near.mean}, lejos ${far.mean}`)
    // Los anillos cortados de plano se abren y se siguen viendo: solo a ellos se les permite variar
    if (!("rings" in mask)) assert.ok(far.dev < 1e-6, `${JSON.stringify(mask)}: de lejos no varía (${far.dev})`)
  }
})

test("materiales hechos: se ven de media del color pedido", () => {
  const k = fresh()
  const mean = (preset: string, color: string) => {
    const r: any = k.do({ ops: [{ op: "mesh.box", name: "p", size: [0.8, 0.6, 0.5] }, { op: "material.create", name: `m-${preset}`, preset, color }, { op: "material.assign", target: "p", material: `m-${preset}` }] })
    assert.equal(r.ok, true, JSON.stringify(r.error))
    const t: any = k.ask({ what: "texture", object: "p", samples: 8000 })
    k.do({ ops: [{ op: "object.delete", target: "p" }] })
    return t.slots[0].color as string
  }
  for (const [preset, color] of [["wood", "#8a5a3a"], ["walnut", "#6d4a33"], ["linen", "#7a8a6a"], ["concrete", "#8a8884"], ["terracotta", "#a0604a"], ["carpet", "#406080"], ["leather", "#5a3020"], ["skin", "#8d5a43"]]) {
    const got = mean(preset, color)
    for (let c = 0; c < 3; c++) {
      const a = parseInt(got.slice(1 + c * 2, 3 + c * 2), 16), b = parseInt(color.slice(1 + c * 2, 3 + c * 2), 16)
      assert.ok(Math.abs(a - b) <= 14, `${preset} ${color}: sale ${got}`)
    }
  }
  // `scale` multiplica todos los tamaños de la receta
  k.do({ ops: [{ op: "material.create", name: "g", preset: "wood", scale: 10 }] })
  const g = k.doc.state.materials.get("g")!, one = findPreset("wood")!.preset
  assert.ok(Math.abs((g.layers![0].mask as any).rings.size - (one.layers![0].mask as any).rings.size * 10) < 1e-9)
  assert.equal(k.do({ ops: [{ op: "material.create", name: "x", color: "red", scale: 2 }] }).ok, false)
})

test("una paleta: cada pieza sale de uno de sus colores, y la junta no se tiñe", () => {
  const k = fresh(), hex = ["#b03a2e", "#2e6db0", "#e0c040"], ok = (r: any) => assert.ok(r.ok, JSON.stringify(r.error))
  ok(k.do({ ops: [{ op: "mesh.plane", name: "mosaico", size: [4, 4] }, { op: "material.create", name: "m", color: "#808080", pieces: { by: "tiles", size: [0.5, 0.5], offset: 0, gap: 0.02, gapColor: "#ffffff", tilt: 0, colors: hex } }, { op: "material.assign", target: "mosaico", material: "m" }] } as any))
  const o = k.doc.state.objects.get("mosaico")!, t = objectTexture(k.doc.state, o), out = new Float64Array(SURF_SIZE), lin = hex.map((h) => { const c = [0, 0, 0]; hexToLinear(h, c); return c }), seen = new Map<string, number>()
  const at = (x: number, y: number): number[] => (t.surface(0, [x, y, 0], [0, 0, 1], 0, 0, out), [out[0], out[1], out[2]])
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    const c = at(-1.75 + i * 0.5, -1.75 + j * 0.5), which = lin.findIndex((l) => l.every((v, q) => Math.abs(v - c[q]) < 1e-6))
    assert.ok(which >= 0, `${c}`)
    seen.set(hex[which], (seen.get(hex[which]) ?? 0) + 1)
  }
  assert.equal(seen.size, 3)
  assert.ok([...seen.values()].every((n) => n > 8), JSON.stringify([...seen]))
  // En el centro de una junta manda el color de la junta, sea la losa que sea
  for (const x of [-1.5, -0.5, 1]) assert.ok(at(x, 0.25).every((v) => v > 0.85), `${at(x, 0.25)}`)
  assert.match((k.do({ ops: [{ op: "material.update", id: "m", pieces: { by: "object", colors: ["#fff"] } }] } as any).error as any).message, /2 a 24 colores/)
  assert.match((k.do({ ops: [{ op: "material.update", id: "m", pieces: { by: "object", colors: ["#fff", "patata"] } }] } as any).error as any).message, /no es un color/)
})

test("cien copias que solo cambian de tono comparten textura, también en el archivo, y cada una sigue siendo distinta", async () => {
  const k = fresh(), ok = (r: any) => assert.ok(r.ok, JSON.stringify(r.error))
  ok(k.do({ ops: [{ op: "mesh.box", name: "libro", size: [0.03, 0.15, 0.22] }, { op: "material.create", name: "tapa", color: "#777777", roughness: 0.6, pieces: { by: "object", vary: 0.3, colors: ["#8c2f2b", "#2f4a6d"] }, layers: [{ name: "mancha", set: { color: "#dddddd" }, blend: "multiply", mask: { noise: { size: 0.05 } } }] }, { op: "material.assign", target: "libro", material: "tapa" }, { op: "object.duplicate", target: "libro", count: 39, move: [0.04, 0, 0] }] } as any))
  const recs = (k.viewState().objects as any[]).filter((o) => o.tex), keys = new Set(recs.map((o) => o.tex.key))
  assert.deepEqual([recs.length, keys.size], [40, 2], "una por color de la paleta")
  assert.ok(new Set(recs.map((o) => String(o.tone))).size > 25)
  for (const r of recs.slice(0, 12)) {
    // Su color medio de verdad, contra el que pinta el visor. El dibujo cae en otro sitio: de ahí la holgura
    const own = textureSummary(k.doc.state, k.doc.state.objects.get(r.id)!).slots[0].color, a = [0, 0, 0], b = [0, 0, 0]
    hexToLinear(own, a)
    hexToLinear(r.tints[0].color, b)
    assert.ok(a.every((v, c) => Math.abs(v - b[c]) < 0.12 * v + 0.004), `${r.id}: ${own} y ${r.tints[0].color}`)
    assert.ok(!r.tone || r.tone.every((v: number) => v <= 1.0001), "la textura es la de la más clara")
  }
  const g: any = await k.io({ action: "export", format: "glb", file: "libros", textureSize: 256 })
  assert.equal(g.textures.sets, 2)
  // Con piezas de otra clase, cada una lleva la suya
  ok(k.do({ ops: [{ op: "material.update", id: "tapa", pieces: { by: "parts", vary: 0.3 } }] } as any))
  assert.equal(new Set((k.viewState().objects as any[]).filter((o) => o.tex).map((o) => o.tex.key)).size, 40)
})

test("una junta más fina que el píxel se ve como una raya tenue, no a puntos: oscurece de media lo mismo", () => {
  for (const [name, more] of [
    ["losas", { pieces: { by: "tiles", size: [0.2, 0.1], gap: 0.002, gapColor: "#000000", vary: 0, tilt: 0 } }],
    ["ladrillo", { layers: [{ name: "llaga", set: { color: "#000000" }, mask: { bricks: { size: [0.2, 0.1, 0.06], gap: 0.002 }, invert: true } }] }],
  ] as const) {
    const k = fresh(), r = k.do({ ops: [{ op: "material.create", name: "m", color: "#ffffff", ...more }, { op: "mesh.box", name: "pieza", size: [2, 2, 2], material: "m" }] })
    assert.equal(r.ok, true, JSON.stringify(r.error))
    const { state } = k.doc, tex = compileTexture(prepareTexture(state, state.objects.get("pieza")!)), out = new Float64Array(SURF_SIZE), N = 90_000
    const look = (pixel: number): { mean: number; dark: number } => {
      setFootprint(pixel)
      let sum = 0, dark = 0
      // La cara de delante, en puntos repartidos sin rejilla: una rejilla también caería a saltos sobre las juntas
      for (let i = 0; i < N; i++) {
        tex.surface(0, -0.9 + 1.8 * ((i * 0.7548776662466927) % 1), -0.96, -0.9 + 1.8 * ((i * 0.5698402909980532) % 1), 0, -1, 0, 0, 0, out)
        sum += out[0]
        if (out[0] < 0.4) dark++
      }
      setFootprint(0)
      return { mean: 1 - sum / N, dark: dark / N }
    }
    const near = look(0), far = look(0.02)
    assert.ok(near.dark > 0.01, `${name}: de cerca, la junta es negra (${near.dark})`)
    assert.equal(far.dark, 0, `${name}: de lejos no quedan puntos negros`)
    assert.ok(Math.abs(far.mean / near.mean - 1) < 0.12, `${name}: oscurece ${near.mean.toFixed(4)} de cerca y ${far.mean.toFixed(4)} de lejos`)
  }
})

test("el relieve a ojo de la vista rápida es el de verdad a lo largo de la cara", () => {
  const { state } = scene([{ op: "mesh.box", name: "pieza", size: [0.4, 0.4, 0.4] }], [{ name: "bultos", set: { height: 0.004 }, mask: { noise: { size: 0.08, octaves: 2 } } }])
  const tex = compileTexture(prepareTexture(state, state.objects.get("pieza")!)), a = new Float64Array(3), b = new Float64Array(3)
  let off = 0, all = 0
  for (let i = 0; i < 300; i++) {
    const t = i * 0.7, z = Math.cos(i * 1.9), r = Math.sqrt(1 - z * z), n = [r * Math.cos(t), r * Math.sin(t), z], p = [0.17 * Math.sin(i * 3.1), 0.17 * Math.sin(i * 5.3), 0.17 * Math.sin(i * 7.7)] as const
    tex.heightGradient(0, ...p, n[0], n[1], n[2], 0, 1e-4, a)
    tex.heightGradient(0, ...p, n[0], n[1], n[2], 0, 1e-4, b, true)
    const up = a[0] * n[0] + a[1] * n[1] + a[2] * n[2]
    for (let c = 0; c < 3; c++) {
      off += Math.abs(a[c] - up * n[c] - b[c])
      all += Math.abs(a[c] - up * n[c])
    }
  }
  assert.ok(all > 1 && off / all < 0.08, `se aparta un ${((off / all) * 100).toFixed(1)} % (${all})`)
})

test("en una malla muy densa se juntan las aristas pequeñas, y la máscara sale igual", () => {
  // Una bola con arrugas, con triángulos ocho veces menores que la anchura que se mira
  const ball = prim.quadSphere(0.05, 110), P = ball.P.map((v) => v)
  for (let i = 0; i < P.length; i += 3) {
    const k = 1 + 0.02 * noise3(P[i] * 400, P[i + 1] * 400, P[i + 2] * 400, 3)
    for (let c = 0; c < 3; c++) P[i + c] *= k
  }
  const mesh = ball.withPositions(P), W = 0.006, exact = buildEdgeField(mesh, { smooth: 180, maxWidth: W, exact: true }), few = buildEdgeField(mesh, { smooth: 180, maxWidth: W })
  assert.ok(few.gathered && !exact.gathered)
  const load = (f: typeof few) => f.list.length / f.keys.filter((k) => k >= 0).length
  assert.ok(load(few) < load(exact) / 4, `${load(few)} aristas por celda, y ${load(exact)} sin juntarlas`)
  const a = new Float64Array(2), b = new Float64Array(2)
  let off = 0, most = 0, all = 0, n = 0
  for (let v = 0; v < mesh.nv; v += 61, n += 2) {
    const p = mesh.vert(v)
    sampleEdgeField(exact, ...p, W, a)
    sampleEdgeField(few, ...p, W, b)
    // Los ángulos sumados, sin pasarlos a máscara: en una bola tan arrugada la máscara vale 1 en todas partes y no diría nada
    for (const c of [0, 1]) { const d = Math.abs(a[c] - b[c]); off += d; all += a[c]; most = Math.max(most, d) }
  }
  assert.ok(all / n > 0.5, "la prueba no vale si no hay cantos ni huecos")
  assert.ok(off / all < 0.02 && most < 0.1 * (all / n), `se separan un ${(100 * off) / all} % de media, y como mucho ${most} de ${all / n}`)
  // Con pocas caras no se toca nada
  assert.ok(!buildEdgeField(prim.box([1, 1, 1], [8, 8, 8]), { smooth: 30, maxWidth: 0.4 }).gathered)
})

test("en cada celda van delante los cantos que salen y detrás los que entran, y la máscara no mira más que los suyos", () => {
  const cross = prim.box([1, 1, 0.2]), k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-cantos-"))), r = k.do({ ops: [{ op: "mesh.box", name: "a", size: [1, 1, 0.2] }, { op: "mesh.box", name: "b", size: [0.3, 0.3, 0.6] }, { op: "mesh.boolean", target: "a", tool: "b", mode: "union" }] }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const mesh = k.doc.state.objects.get("a")!.mesh!, W = 0.03, f = buildEdgeField(mesh, { smooth: 30, maxWidth: W }), sign = (i: number): number => Math.sign(f.seg[f.list[i] * 8 + 6])
  let both = 0
  for (let s = 0; s < f.keys.length; s++) {
    const all = Array.from({ length: f.start[s + 1] - f.start[s] }, (_, i) => sign(f.start[s] + i)), first = all.indexOf(-1)
    if (first > 0) both++
    assert.ok(first < 0 || all.slice(first).every((v) => v < 0))
  }
  assert.ok(both > 0 && cross.nf < mesh.nf, "hay celdas con cantos de los dos")
  /** Todas las aristas del campo, sin rejilla ni atajos. */
  const slowly = (p: number[], ch: number): number => {
    let sum = 0
    for (let o = 0; o < f.seg.length; o += 8) {
      const a = [0, 1, 2].map((c) => f.seg[o + c]), u = [0, 1, 2].map((c) => f.seg[o + 3 + c] - a[c]), q = p.map((v, c) => v - a[c]), len = Math.hypot(...u), t0 = (q[0] * u[0] + q[1] * u[1] + q[2] * u[2]) / len, a2 = q[0] ** 2 + q[1] ** 2 + q[2] ** 2 - t0 * t0, theta = f.seg[o + 6]
      if (a2 >= W * W || theta > 0 !== (ch === 0)) continue
      const c = Math.sqrt(W * W - a2), s0 = Math.max(-c, -t0), s1 = Math.min(c, len - t0), A = 1 - a2 / W ** 2, F = (s: number): number => A * A * s - ((2 * A) / (3 * W * W)) * s ** 3 + s ** 5 / (5 * W ** 4)
      if (s1 > s0) sum += Math.abs(theta) * ((F(s1) - F(s0)) / ((16 * W) / 15))
    }
    return sum
  }
  let seen = 0
  for (let i = 0; i < 400; i++) {
    const p = [0.5 * Math.sin(i * 1.7), 0.5 * Math.sin(i * 2.9 + 1), 0.1 + (i % 2 ? 0.02 * Math.sin(i) : 0)]
    if (i % 4 === 0) (p[0] = 0.15 + 0.01 * Math.sin(i)), (p[1] *= 0.2)
    for (const ch of [0, 1]) {
      const want = slowly(p, ch)
      if (want > 0.01) seen++
      assert.ok(Math.abs(edgeSum(f, p[0], p[1], p[2], W, ch) - want) < 1e-6 * (1 + want), `${i}, ${ch}`)
      assert.equal(edgesAt(f, p[0], p[1], p[2], W, ch), edgeMask(edgeSum(f, p[0], p[1], p[2], W, ch)))
    }
  }
  assert.ok(seen > 60, `${seen}`)
})

test("un dibujo se alarga hacia donde se le diga, no solo por los ejes", () => {
  const { state } = scene(SPHERE, [{ name: "a", set: { roughness: 1 }, mask: 0.5 }]), prep = prepareTexture(state, state.objects.get("pieza")!)
  const at = (mask: unknown) => { const tex = compileTexture({ ...prep, slots: [{ ...prep.slots[0], layers: [{ name: "x", set: { roughness: 1 }, mask: normalizeMask(mask, "mask") }] }] }); return (p: number[]) => tex.layerAmount(0, 0, p[0], p[1], p[2], 0, 0, 1, 0) }
  // Cuánto cambia de media la máscara al andar medio milímetro, hacia ese lado y de través
  const dir = [0.6, 0.64, 0.48], across = [0.8, -0.48, -0.36]
  const steps = (noise: object) => {
    const f = at({ noise }), walk = (d: number[]) => { let sum = 0; for (let i = 0; i < 3000; i++) { const p = [0, 1, 2].map((k) => 0.4 * Math.sin(i * (1.3 + k * 0.7) + k)); sum += Math.abs(f(p) - f(p.map((x, k) => x + d[k] * 0.0005))) } return sum / 3000 }
    return [walk(dir), walk(across)]
  }
  const [along, side] = steps({ size: 0.02, octaves: 1, stretch: 10, along: dir }), [a2, s2] = steps({ size: 0.02, octaves: 1 })
  assert.ok(Math.abs(side / along / 10 - 1) < 0.2, `de través cambia ${(side / along).toFixed(1)} veces más deprisa, no 10`)
  assert.ok(Math.abs(s2 / a2 - 1) < 0.15 && Math.abs(side / s2 - 1) < 0.15, `sin alargar: ${a2} y ${s2}; de través, alargado: ${side}`)
  // Por un eje es lo mismo que el vector de siempre, y sin decir cuánto no vale
  const p = [0.11, 0.07, 0.2]
  assert.ok(Math.abs(at({ noise: { size: 0.05, stretch: 6, along: "y" } })(p) - at({ noise: { size: 0.05, stretch: [1, 6, 1] } })(p)) < 1e-9)
  // Apretado en vez de alargado (menos de 1), desde lejos se funde en su media igual que con el vector
  setFootprint(0.02)
  assert.ok(Math.abs(at({ noise: { size: 0.05, stretch: 0.1, along: "z" } })(p) - at({ noise: { size: 0.05, stretch: [1, 1, 0.1] } })(p)) < 1e-9 && Math.abs(at({ noise: { size: 0.05, stretch: 0.1, along: "z" } })(p) - 0.5) < 1e-9)
  setFootprint(0)
  assert.throws(() => normalizeMask({ noise: { along: [1, 0, 0] } }, "mask"), /falta cuánto/)
  assert.throws(() => normalizeMask({ spot: { at: Array.from({ length: 70 }, (_, i) => [i, 0, 0]) } }, "mask"), /1 a 64, y hay 70/)
})

test("cantos: repartir las aristas en celdas no cambia la cuenta, y una tabla fina y girada no llena la memoria", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  const made = k.do({ ops: [
    { op: "mesh.box", name: "tabla", size: [1.4, 0.3, 0.03] }, { op: "mesh.bevel", target: "tabla", edges: "sharp", width: 0.004, segments: 3 },
    { op: "mesh.cylinder", name: "palo", radius: 0.01, height: 1, segments: 64 }, { op: "mesh.sphere", name: "bola", radius: 0.3, segments: 96, rings: 64 },
  ] })
  assert.ok(made.ok, JSON.stringify(made.error))
  const a = 0.58, c = Math.cos(a), s = Math.sin(a), turned = [c, s * c, s * s, 0, -s, c * c, c * s, 0, 0, -s, c, 0, 0, 0, 0, 1] as any, W = 0.002, x = new Float64Array(2), y = new Float64Array(2)
  let seed = 3
  const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (const [id, most] of [["tabla", 0.2], ["palo", 0.3], ["bola", 4]] as const) {
    const mesh = k.doc.state.objects.get(id)!.mesh!, f = buildEdgeField(mesh, { toTex: turned, smooth: 30, maxWidth: W }), n = f.seg.length / 8, mb = (f.seg.byteLength + f.keys.byteLength + f.start.byteLength + f.list.byteLength) / 1e6
    assert.ok(mb < most, `${id}: ${mb} MB`)
    // Lo mismo, con todas las aristas en una sola celda
    const all = { ...f, cell: 1e6, origin: [-1e5, -1e5, -1e5] as [number, number, number], keys: Int32Array.of(0, -1), start: Uint32Array.of(0, n, n), list: Uint32Array.from({ length: n }, (_, i) => i) }
    let some = 0
    for (let i = 0; i < 400; i++) {
      const v = mesh.face(Math.floor(rnd() * mesh.nf)), u = v.map(() => rnd()), t = u.reduce((m, q) => m + q, 0), p = [0, 1, 2].map((q) => v.reduce((m, w, j) => m + (mesh.P[w * 3 + q] * u[j]) / t, 0)), at = [0, 1, 2].map((q) => turned[q] * p[0] + turned[q + 4] * p[1] + turned[q + 8] * p[2])
      sampleEdgeField(f, at[0], at[1], at[2], W, x)
      sampleEdgeField(all, at[0], at[1], at[2], W, y)
      assert.deepEqual([...x], [...y], `${id} en ${at}`)
      if (x[0]) some++
    }
    assert.ok(some > 50, `${id}: ${some} con canto`)
  }
  // Lo redondeado del canto es la tira del bisel: en medio de la tapa no hay nada, y en el canto está el ángulo entero
  const top = buildEdgeField(k.doc.state.objects.get("tabla")!.mesh!, { smooth: 60, maxWidth: 0.01 })
  sampleEdgeField(top, 0, 0, 0.015, 0.01, x)
  assert.equal(x[0], 0)
  sampleEdgeField(top, 0, 0.15 - 0.0012, 0.015 - 0.0012, 0.01, x)
  assert.ok(x[0] > 1.2, `${x[0]}`)
})

test("una octava más fina que el píxel no se calcula: vale su media, y de cerca no cambia nada", () => {
  const at = (i: number): [number, number, number] => [i * 0.37, i * 0.21 + 3, i * 0.13]
  let grain = 0, far = 0
  for (let i = 0; i < 400; i++) {
    const p = at(i), all = fbm(...p, 5, 0.6, 2, 7), near = fbm(...p, 5, 0.6, 2, 7, 0.02), away = fbm(...p, 5, 0.6, 2, 7, 0.8), one = 0.5 + (0.5 * noise3(...p, 7)) / (1 + 0.6 + 0.36 + 0.216 + 0.1296)
    assert.equal(near, all), assert.ok(Math.abs(away - one) < 1e-12, `${away} ${one}`)
    // Las crestas se quedan en su media, no en cero: de lejos la capa no se oscurece
    grain += ridged(...p, 5, 0.6, 2, 7), far += ridged(...p, 5, 0.6, 2, 7, 0.8)
  }
  assert.ok(Math.abs(grain - far) / 400 < 0.02, `${grain / 400} ${far / 400}`)
})

test("en un `and` se mira antes lo barato, se escriba como se escriba", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-orden-"))), noise = { noise: { size: 0.05, octaves: 6 } }, up = { facing: "+z" }
  const order = [[noise, up], [up, noise]].map((and, i) => {
    const r = k.do({ ops: [{ op: "mesh.sphere", name: `s${i}`, radius: 0.5 }, { op: "material.create", name: `m${i}`, layers: [{ name: "c", mask: { and }, set: { color: "#ff0000" } }] }, { op: "material.assign", target: `s${i}`, material: `m${i}` }] } as any)
    assert.ok(r.ok, JSON.stringify((r as any).error))
    let f = lowerTexture(prepareTexture(k.doc.state, k.doc.state.objects.get(`s${i}`)!))[0].layers[0].mask as any
    while (f.op !== "and") f = f.a
    return f.items.map((x: any) => { while (x.a) x = x.a; return x.op })
  })
  assert.deepEqual(order, [["facing", "noise"], ["facing", "noise"]])
})
