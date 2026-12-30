import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import * as prim from "../src/mesh/primitives.ts"
import { trianglesOf, PolyMesh, type TriBuffers } from "../src/mesh/mesh.ts"
import { bevelEdges } from "../src/mesh/bevel.ts"
import { selectEdges } from "../src/mesh/select.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { buildAtlas, atlasOf, ATLAS_SIZE } from "../src/tex/atlas.ts"
import { bakeTexture, mapsFor } from "../src/tex/bake.ts"
import { bakeInput, textureSizes, textureInfo } from "../src/tex/baker.ts"
import { objectTexture, surfaceSamples } from "../src/tex/prepare.ts"
import { srgbToLinear } from "../src/tex/color.ts"
import type { Atlas } from "../src/tex/types.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})

/** Comprueba un atlas: UV dentro del cuadrado, nada reflejado, ningún texel compartido por caras que no son vecinas. */
function inspect(mesh: PolyMesh, tri: TriBuffers, a: Atlas) {
  const nt = tri.triFace.length, S = ATLAS_SIZE
  const owner = new Int32Array(S * S).fill(-1)
  let outside = 0, flipped = 0, conflicts = 0
  const density: number[] = []
  for (let t = 0; t < nt; t++) {
    const u = a.uv.subarray(t * 6, t * 6 + 6)
    for (let k = 0; k < 6; k++) if (!(u[k] >= 0 && u[k] <= 1)) outside++
    const x0 = u[0] * S, y0 = u[1] * S, x1 = u[2] * S, y1 = u[3] * S, x2 = u[4] * S, y2 = u[5] * S
    const ar = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    // Con la v hacia abajo, un triángulo visto desde fuera gira en sentido negativo
    if (ar > 1e-9) flipped++
    const P = tri.positions, o = t * 9
    const ax = P[o + 3] - P[o], ay = P[o + 4] - P[o + 1], az = P[o + 5] - P[o + 2], bx = P[o + 6] - P[o], by = P[o + 7] - P[o + 1], bz = P[o + 8] - P[o + 2]
    const a3 = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2
    if (a3 > 1e-12) density.push(Math.abs(ar) / 2 / a3)
    if (Math.abs(ar) < 1e-12) continue
    const bx0 = Math.max(0, Math.floor(Math.min(x0, x1, x2))), bx1 = Math.min(S - 1, Math.ceil(Math.max(x0, x1, x2)))
    const by0 = Math.max(0, Math.floor(Math.min(y0, y1, y2))), by1 = Math.min(S - 1, Math.ceil(Math.max(y0, y1, y2)))
    for (let y = by0; y <= by1; y++)
      for (let x = bx0; x <= bx1; x++) {
        const px = x + 0.5, py = y + 0.5
        const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / ar, w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / ar
        if (w0 < 1e-4 || w1 < 1e-4 || 1 - w0 - w1 < 1e-4) continue
        const f = tri.triFace[t], prev = owner[y * S + x]
        if (prev >= 0 && prev !== f) {
          const pf = mesh.face(prev), cf = mesh.face(f)
          if (pf.filter((v) => cf.includes(v)).length < 2) conflicts++
        }
        owner[y * S + x] = f
      }
  }
  density.sort((p, q) => p - q)
  return { outside, flipped, conflicts, spread: density[Math.floor(density.length * 0.95)] / density[Math.floor(density.length * 0.05)] }
}

test("atlas: UV dentro del cuadrado, sin reflejos, sin solapes y con densidad pareja", () => {
  const box = prim.box([1, 0.6, 0.4], [1, 1, 1])
  const helix: [number, number, number][] = []
  for (let i = 0; i <= 160; i++) helix.push([Math.cos(i * 0.25) * 0.3, Math.sin(i * 0.25) * 0.3, i * 0.006])
  const shapes: [string, PolyMesh, number][] = [
    ["caja", prim.box([1, 1, 1], [1, 1, 1]), 30],
    ["caja biselada", bevelEdges(box, selectEdges(box, "sharp"), { width: 0.05, segments: 3 }).mesh, 30],
    ["cilindro", prim.cylinder({ radius: 0.3, height: 1, segments: 32 }), 30],
    ["esfera", prim.uvSphere(0.5, 32, 16), 180],
    ["toro", prim.torus(0.5, 0.15, 32, 12), 180],
    // Un muelle: su parte de arriba se pisaría a sí misma al proyectarla en plano
    ["muelle", prim.tube(helix, 0.03, 10), 180],
  ]
  for (const [name, mesh, smooth] of shapes) {
    const tri = trianglesOf(mesh, smooth)
    const a = buildAtlas(mesh, tri)
    const r = inspect(mesh, tri, a)
    assert.equal(r.outside, 0, `${name}: UV fuera`)
    assert.equal(r.flipped, 0, `${name}: triángulos reflejados`)
    assert.equal(r.conflicts, 0, `${name}: texels compartidos`)
    assert.ok(r.spread < 1.45, `${name}: densidad p95/p5 ${r.spread}`)
    assert.ok(a.used > 0.4 && a.charts > 0 && a.texelsPerMeter > 0, `${name}: uso ${a.used}`)
    assert.deepEqual(buildAtlas(mesh, tri).uv, a.uv, `${name}: determinista`)
    assert.equal(atlasOf(mesh, tri), atlasOf(mesh, tri), "memorizado por geometría")
  }
  const c = buildAtlas(prim.box([1, 1, 1], [1, 1, 1]), trianglesOf(prim.box([1, 1, 1], [1, 1, 1]), 30))
  assert.equal(c.charts, 6)
  // La tangente es unitaria y está apoyada en la superficie
  const cube = prim.box([1, 1, 1], [1, 1, 1]), tri = trianglesOf(cube, 30), at = buildAtlas(cube, tri)
  for (let i = 0; i < at.tangent.length; i += 3) {
    const t = at.tangent.subarray(i, i + 3), n = tri.normals.subarray(i, i + 3)
    assert.ok(Math.abs(Math.hypot(t[0], t[1], t[2]) - 1) < 1e-5 && Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) < 1e-5)
  }
  const empty = PolyMesh.empty()
  assert.equal(buildAtlas(empty, trianglesOf(empty, 30)).charts, 0)
})

test("atlas: unos aros, un cable largo y una roca aprovechan la imagen en vez de dejarla casi vacía", () => {
  const line: [number, number, number][] = Array.from({ length: 60 }, (_, i) => [i * 0.05, Math.sin(i * 0.1) * 0.2, 0]), rock = prim.uvSphere(1, 96, 48)
  for (let i = 0; i < rock.P.length; i += 3) {
    const n = 1 + 0.05 * Math.sin(rock.P[i] * 41) * Math.sin(rock.P[i + 1] * 37) * Math.sin(rock.P[i + 2] * 43)
    for (let k = 0; k < 3; k++) rock.P[i + k] *= n
  }
  for (const [name, mesh, least] of [["aro", prim.torus(1, 0.004, 256, 8), 0.2], ["cable", prim.tube(line, 0.003, 8), 0.2], ["roca", rock, 0.72]] as const) {
    const tri = trianglesOf(mesh, 180), a = buildAtlas(mesh, tri), r = inspect(mesh, tri, a)
    assert.deepEqual([r.outside, r.flipped, r.conflicts], [0, 0, 0], `${name}: fuera, reflejados, compartidos`)
    assert.ok(a.used > least, `${name}: aprovecha ${a.used.toFixed(3)}`)
  }
})

/** Lee un mapa RGBA con filtro bilineal, como hará la tarjeta gráfica. */
function sample(map: Uint8Array, size: number, u: number, v: number, ch: number): number {
  const x = u * size - 0.5, y = v * size - 0.5
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y)), x1 = Math.min(size - 1, x0 + 1), y1 = Math.min(size - 1, y0 + 1)
  const fx = x - x0, fy = y - y0
  const g = (xx: number, yy: number) => map[(yy * size + xx) * 4 + ch] / 255
  return (g(x0, y0) * (1 - fx) + g(x1, y0) * fx) * (1 - fy) + (g(x0, y1) * (1 - fx) + g(x1, y1) * fx) * fy
}

test("horneado: la imagen leída por sus UV da lo mismo que evaluar las capas en 3D", () => {
  const k = fresh()
  const r = k.do({ ops: [
    { op: "mesh.box", name: "pieza", size: [0.3, 0.2, 0.25] }, { op: "mesh.bevel", target: "pieza", width: 0.012, segments: 3 },
    { op: "material.create", name: "m", color: "#b8322a", roughness: 0.4, layers: [
      { name: "manchas", set: { color: "#222222", roughness: 0.9 }, mask: { noise: { size: 0.05, octaves: 2 }, coverage: 0.3, sharp: 0.2 } },
      { name: "metal", set: { metallic: 1 }, mask: { region: "top" } },
    ] },
    { op: "material.assign", target: "pieza", material: "m" },
  ] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const st = k.doc.state, o = st.objects.get("pieza")!
  const size = 512
  const baked = bakeTexture(bakeInput(st, o, size))
  assert.deepEqual(Object.keys(baked.maps), ["color", "orm"], "sin relieve no hay mapa de normales")
  assert.equal(baked.alpha, "opaque")
  const mesh = evaluatedMesh(o), tri = trianglesOf(mesh, o.smooth), atlas = atlasOf(mesh, tri), ot = objectTexture(st, o)
  const S = surfaceSamples(tri, 2000, 5)
  const out = new Float64Array(12)
  let eColor = 0, eRough = 0, eMetal = 0
  for (let i = 0; i < S.count; i++) {
    const t = S.tri[i], P = tri.positions, q = t * 9
    const p = [S.p[i * 3], S.p[i * 3 + 1], S.p[i * 3 + 2]]
    // Baricéntricas del punto en su triángulo → sus UV
    const e1 = [P[q + 3] - P[q], P[q + 4] - P[q + 1], P[q + 5] - P[q + 2]], e2 = [P[q + 6] - P[q], P[q + 7] - P[q + 1], P[q + 8] - P[q + 2]], d = [p[0] - P[q], p[1] - P[q + 1], p[2] - P[q + 2]]
    const d11 = e1[0] ** 2 + e1[1] ** 2 + e1[2] ** 2, d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2], d22 = e2[0] ** 2 + e2[1] ** 2 + e2[2] ** 2
    const r1 = d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2], r2 = d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2]
    const det = d11 * d22 - d12 * d12, b1 = (r1 * d22 - r2 * d12) / det, b2 = (r2 * d11 - r1 * d12) / det, b0 = 1 - b1 - b2
    const u = b0 * atlas.uv[t * 6] + b1 * atlas.uv[t * 6 + 2] + b2 * atlas.uv[t * 6 + 4], v = b0 * atlas.uv[t * 6 + 1] + b1 * atlas.uv[t * 6 + 3] + b2 * atlas.uv[t * 6 + 5]
    ot.surface(S.slot[i], p, S.n.subarray(i * 3, i * 3 + 3), t, 0, out)
    eColor += Math.abs(srgbToLinear(sample(baked.maps.color!, size, u, v, 0)) - out[0])
    eRough += Math.abs(sample(baked.maps.orm!, size, u, v, 1) - out[4])
    eMetal += Math.abs(sample(baked.maps.orm!, size, u, v, 2) - out[3])
  }
  assert.ok(eColor / S.count < 0.012, `color ${eColor / S.count}`)
  assert.ok(eRough / S.count < 0.015, `rugosidad ${eRough / S.count}`)
  assert.ok(eMetal / S.count < 0.02, `metal ${eMetal / S.count}`)
  assert.ok(baked.maps.orm!.every((b, i) => i % 4 !== 0 || b === 255), "el canal rojo queda a 255")
})

test("horneado: el relieve sale en el mapa de normales con el signo correcto y la emisión en el suyo", () => {
  const k = fresh()
  const r = k.do({ ops: [
    { op: "mesh.plane", name: "placa", size: [1, 1] },
    { op: "material.create", name: "m", color: "#808080", emissive: "#ff8800", emissiveStrength: 4, layers: [{ name: "rampa", set: { height: 0.02 }, mask: { gradient: { axis: "x", from: -0.5, to: 0.5 } } }] },
    { op: "material.assign", target: "placa", material: "m" },
  ] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const st = k.doc.state, o = st.objects.get("placa")!
  assert.deepEqual(mapsFor(textureInfo(st, o) ? st.materials.get("m") ? [st.materials.get("m")!] : [] : []), ["color", "orm", "normal", "emissive"])
  const size = 256
  const baked = bakeTexture(bakeInput(st, o, size))
  const tri = trianglesOf(evaluatedMesh(o), o.smooth), atlas = atlasOf(evaluatedMesh(o), tri)
  // La superficie sube hacia +X, así que su normal se inclina hacia −X: en el marco de la imagen, hacia −(dirección en que crece X)
  const n = baked.maps.normal!
  // Dirección en UV en la que crece X (del primer triángulo): la normal horneada debe inclinarse en sentido contrario
  const P = tri.positions
  let du = 0, dv = 0
  for (let c = 1; c < 3; c++) {
    const dx = P[c * 3] - P[0]
    if (Math.abs(dx) > 1e-9) {
      du = (atlas.uv[c * 2] - atlas.uv[0]) / dx
      dv = (atlas.uv[c * 2 + 1] - atlas.uv[1]) / dx
    }
  }
  const mid = Math.floor(((atlas.uv[0] + atlas.uv[2] + atlas.uv[4]) / 3) * size) + Math.floor(((atlas.uv[1] + atlas.uv[3] + atlas.uv[5]) / 3) * size) * size
  const a = n[mid * 4] / 127.5 - 1, b = n[mid * 4 + 1] / 127.5 - 1, c2 = n[mid * 4 + 2] / 127.5 - 1
  assert.ok(Math.abs(Math.hypot(a, b, c2) - 1) < 0.03, "normal unitaria")
  // +rojo = hacia donde crece u; +verde = hacia donde DECRECE v (arriba en la imagen)
  const along = a * Math.sign(du || 0) * (Math.abs(du) > Math.abs(dv) ? 1 : 0) + b * -Math.sign(dv || 0) * (Math.abs(dv) >= Math.abs(du) ? 1 : 0)
  assert.ok(along < -0.01, `la normal se inclina cuesta abajo (${a}, ${b}, ${c2}; du ${du}, dv ${dv})`)
  assert.ok(c2 > 0.9)
  // Pendiente 0.02 m por metro: el ángulo es atan(0.02)
  assert.ok(Math.abs(Math.hypot(a, b) - Math.sin(Math.atan(0.02))) < 0.012, `inclinación ${Math.hypot(a, b)}`)
  assert.ok(Math.abs(baked.maxEmission - 4) < 1e-6)
  assert.ok(baked.maps.emissive![mid * 4] > 250 && baked.maps.emissive![mid * 4 + 2] < 5)
})

test("el motor sirve UV y mapas horneados de los objetos con capas", async () => {
  const k = fresh()
  const r = k.do({ ops: [
    { op: "mesh.box", name: "grande", size: 1, at: [0, 0, 0.5] }, { op: "mesh.box", name: "chico", size: 0.1, at: [2, 0, 0.05] }, { op: "mesh.box", name: "liso", size: 0.3, at: [-2, 0, 0.15] },
    { op: "material.create", name: "m", preset: "worn-steel" }, { op: "material.assign", target: ["grande", "chico"], material: "m" },
  ] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const view = k.viewState()
  const rec = (id: string) => view.objects.find((o: any) => o.id === id) as any
  assert.equal(rec("liso").tex, undefined, "sin capas no hay textura que hornear")
  const big = rec("grande").tex, small = rec("chico").tex
  assert.ok(big.key && big.maps.includes("color") && big.maps.includes("orm"))
  assert.equal(big.size, 1024)
  assert.ok(small.size < big.size, "una pieza pequeña recibe menos resolución")
  assert.notEqual(big.key, small.key, "otra escala, otro dibujo")
  assert.deepEqual([...textureSizes(k.doc.state).keys()].sort(), ["chico", "grande"])
  const uv = k.uvBuffer("grande", rec("grande").meshRev)!
  const head = JSON.parse(uv.subarray(4, 4 + uv.readUInt32LE(0)).toString())
  assert.ok(head.tris === 12 && head.corners >= 24 && head.corners <= 36, "dos números por esquina distinta, y los triángulos con ellas")
  const map = (await k.textureMap(big.key, "color", 256))!
  assert.equal(map.data.length, 256 * 256 * 4)
  assert.equal(await k.textureMap(big.key, "no-existe", 256), null)
  assert.equal(await k.textureMap("no-hay", "color", 256), null)
  assert.equal(await k.textureMap(big.key, "color", 300), null)
  // Cambiar una capa cambia la clave; mover el objeto, no
  k.do({ ops: [{ op: "object.transform", target: "grande", move: [0, 1, 0] }] })
  assert.equal((k.viewState().objects.find((o: any) => o.id === "grande") as any).tex.key, big.key)
  k.do({ ops: [{ op: "layer.update", material: "m", layer: "manchas", amount: 0.2 }] })
  assert.notEqual((k.viewState().objects.find((o: any) => o.id === "grande") as any).tex.key, big.key)
})
