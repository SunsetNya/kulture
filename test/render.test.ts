import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readImage } from "../src/io/image.ts"
import { Kulture } from "../src/engine.ts"
import * as prim from "../src/mesh/primitives.ts"
import { PolyMesh, toTriangles, mergeMeshes } from "../src/mesh/mesh.ts"
import { m4, aimEuler } from "../src/math/vec.ts"
import { buildBVH, intersectBVH, occludedBVH } from "../src/render/bvh.ts"
import { insidePixel, sample2D, sample1D } from "../src/render/sampler.ts"
import { bsdfSample, bsdfEval, directionalAlbedo } from "../src/render/bsdf.ts"
import { packLights, sampleLight, hitLights } from "../src/render/lights.ts"
import { makeEnv, sampleEnv, envPdf, envRadiance, envEquirect } from "../src/render/env.ts"
import { toneMap, autoExposure, denoise, develop, createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { encode255 } from "../src/render/tone.ts"
import { createRenderer } from "../src/render/render.ts"
import { DEFAULT_LIGHT, DEFAULT_SCENE, irradianceOnAxis, frameBox, lensTangents } from "../src/core/scene.ts"
import type { State } from "../src/core/doc.ts"
import { BSDF_FLAG, type Film } from "../src/render/types.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const rnd = (i: number, k: number) => sample1D(i, k, 99)

test("BVH: igual que probar todos los triángulos, también con rayos paralelos a los ejes", () => {
  const mesh = mergeMeshes([{ mesh: prim.uvSphere(0.5, 24, 12) }, { mesh: prim.box([0.6, 0.6, 0.6], [2, 2, 2]), matrix: m4.translation([1.1, 0.2, 0]) }, { mesh: prim.torus(0.5, 0.15, 24, 12), matrix: m4.translation([-1.2, 0, 0.1]) }])
  const P = toTriangles(mesh, 30).positions
  const nt = P.length / 9
  const bvh = buildBVH(P)
  assert.equal(new Set(bvh.triSrc).size, nt, "cada triángulo aparece una vez")
  const hit = new Float64Array(4)
  const brute = (o: number[], d: number[]) => {
    let best = 1e30
    for (let t = 0; t < nt; t++) {
      const p = t * 9
      const e1 = [P[p + 3] - P[p], P[p + 4] - P[p + 1], P[p + 5] - P[p + 2]], e2 = [P[p + 6] - P[p], P[p + 7] - P[p + 1], P[p + 8] - P[p + 2]]
      const pv = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]]
      const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2]
      if (Math.abs(det) < 1e-300) continue
      const tv = [o[0] - P[p], o[1] - P[p + 1], o[2] - P[p + 2]]
      const u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) / det
      if (!(u >= 0 && u <= 1)) continue
      const q = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]]
      const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det
      if (!(v >= 0 && u + v <= 1)) continue
      const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det
      if (tt > 0 && tt < best) best = tt
    }
    return best
  }
  let hits = 0
  for (let i = 0; i < 3000; i++) {
    const o = [rnd(i, 1) * 6 - 3, rnd(i, 2) * 4 - 2, rnd(i, 3) * 4 - 2]
    let d = [rnd(i, 4) * 2 - 1, rnd(i, 5) * 2 - 1, rnd(i, 6) * 2 - 1]
    if (i % 10 === 0) d = [0, 0, i % 20 ? 1 : -1]
    if (i % 10 === 1) {
      d = [1, 0, 0]
      o[1] = 0.5 // justo sobre el plano de una cara de la caja
      o[2] = 0.3
    }
    const want = brute(o, d)
    const got = intersectBVH(bvh, o[0], o[1], o[2], d[0], d[1], d[2], 0, 1e30, hit)
    assert.equal(got, want < 1e30, `rayo ${i}`)
    if (got) {
      hits++
      assert.ok(Math.abs(hit[0] - want) < 1e-5 * Math.max(1, want), `rayo ${i}: t ${hit[0]} frente a ${want}`)
      assert.equal(intersectBVH(bvh, o[0], o[1], o[2], d[0], d[1], d[2], 0, hit[0], hit), false, "un impacto en t = tMax no cuenta")
    }
    assert.equal(occludedBVH(bvh, o[0], o[1], o[2], d[0], d[1], d[2], 0, 1e30), got)
  }
  assert.ok(hits > 300)
  const empty = buildBVH(new Float32Array(0))
  assert.equal(intersectBVH(empty, 0, 0, 0, 0, 0, 1, 0, 1e30, hit), false)
  assert.ok(buildBVH(P, true).tri.buffer instanceof SharedArrayBuffer)
})

test("material físico: conserva la energía y sus dos funciones coinciden", () => {
  assert.ok(Math.abs(directionalAlbedo(1, 1, 1, false) - (1 - Math.log(2))) < 0.004)
  const out = new Float64Array(8), ev = new Float64Array(4), u = new Float64Array(2)
  const N = 20000
  for (const metal of [0, 1])
    for (const rough of [0.2, 0.5, 1])
      for (const cosO of [1, 0.5, 0.1]) {
        const s = Float64Array.from([1, 1, 1, metal, rough, 0, 0, 0, 1, 0, 1.5, 0])
        const wx = Math.sqrt(1 - cosO * cosO)
        let sum = 0
        for (let i = 0; i < N; i++) {
          sample2D(7, i, 3, u)
          if (!bsdfSample(s, wx, 0, cosO, u[0], u[1], sample1D(7, i, 4), false, out)) continue
          sum += out[3]
          if (i < 300) {
            bsdfEval(s, wx, 0, cosO, out[0], out[1], out[2], false, ev)
            assert.ok(Math.abs(ev[0] / ev[3] - out[3]) < 1e-9 * out[3] && Math.abs(ev[3] - out[6]) < 1e-9 * out[6])
          }
        }
        assert.ok(Math.abs(sum / N - 1) < 0.02, `metal ${metal}, rugosidad ${rough}, cos ${cosO}: ${sum / N}`)
      }
  // Vidrio: de frente refleja un 4 %; por dentro a 45° la reflexión es total
  const glass = Float64Array.from([1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1.5, 0])
  for (const [cosO, wantR] of [[1, 0.04], [-0.7071, 1]]) {
    let R = 0, T = 0
    for (let i = 0; i < N; i++) {
      sample2D(9, i, 3, u)
      if (!bsdfSample(glass, Math.sqrt(1 - cosO * cosO), 0, cosO, u[0], u[1], sample1D(9, i, 4), false, out)) continue
      if (out[2] * cosO > 0) R += out[3]
      else T += out[3]
    }
    assert.ok(Math.abs(R / N - wantR) < 0.01 && R / N + T / N <= 1.001, `cos ${cosO}: R ${R / N}, T ${T / N}`)
  }
  // Lámina fina: lo que pasa, pasa recto
  for (let i = 0; i < 50; i++) if (bsdfSample(glass, 0.6, 0, 0.8, rnd(i, 1), rnd(i, 2), 0.99, true, out)) assert.deepEqual([out[0], out[1], out[2]], [-0.6, -0, -0.8])
})

test("material completo: barniz, pelusilla, lámina, difuso rugoso, cepillado e interior no crean ni pierden luz", () => {
  const surf = (o: Partial<Record<keyof typeof SURF, number>>, c = [1, 1, 1]) => {
    const s = new Float64Array(SURF_SIZE)
    s.set(c)
    s[SURF.ROUGHNESS] = 0.5
    s[SURF.IOR] = 1.5
    s[SURF.OPACITY] = s[SURF.SPECULAR] = s[SURF.EXT] = 1
    s[SURF.COAT_ROUGHNESS] = 0.3
    s[SURF.SHEEN_ROUGHNESS] = 0.4
    s.fill(1, SURF.SHEEN_R, SURF.SHEEN_B + 1)
    for (const [k, v] of Object.entries(o)) s[SURF[k as keyof typeof SURF]] = v
    return s
  }
  // [nombre, material, energía mínima y máxima que puede devolver uno blanco]
  const cases: [string, Float64Array, number, number][] = [
    ["liso", surf({}), 0.98, 1.02],
    ["barniz", surf({ COAT: 1 }), 0.97, 1.02],
    ["barniz sobre metal", surf({ COAT: 1, METALLIC: 1 }), 0.95, 1.03],
    ["pelusilla", surf({ SHEEN: 1 }), 0.97, 1.03],
    ["lámina", surf({ TRANSLUCENCY: 0.6 }), 0.98, 1.02],
    ["difuso rugoso", surf({ DIFFUSE_ROUGHNESS: 1 }), 0.98, 1.02],
    ["cepillado", surf({ METALLIC: 1, ANISOTROPY: 0.9 }), 0.85, 1.03],
    ["interior", surf({ SUBSURFACE: 1 }), 0.98, 1.02],
    ["todo a la vez", surf({ COAT: 0.6, SHEEN: 0.5, TRANSLUCENCY: 0.4, DIFFUSE_ROUGHNESS: 0.7, ANISOTROPY: 0.5, SUBSURFACE: 0.3 }), 0.93, 1.03],
  ]
  const out = new Float64Array(8), ev = new Float64Array(4), u = new Float64Array(2)
  const N = 20000
  for (const [name, s, lo, hi] of cases)
    for (const cosO of [0.95, 0.5, 0.15]) {
      const wx = Math.sqrt(1 - cosO * cosO) * 0.8, wy = Math.sqrt(1 - cosO * cosO) * 0.6
      let sum = 0
      for (let i = 0; i < N; i++) {
        sample2D(11, i, 3, u)
        if (!bsdfSample(s, wx, wy, cosO, u[0], u[1], sample1D(11, i, 4), false, out)) continue
        sum += out[3]
        // Elegir una dirección y evaluarla tienen que contar lo mismo (lo que entra en el sólido no se puede evaluar)
        if (i < 400 && !(out[7] & BSDF_FLAG.SUBSURFACE)) {
          bsdfEval(s, wx, wy, cosO, out[0], out[1], out[2], false, ev)
          assert.ok(Math.abs(ev[0] / ev[3] - out[3]) < 1e-9 * out[3] && Math.abs(ev[3] - out[6]) < 1e-9 * out[6], `${name}: evaluar y muestrear no coinciden`)
        }
      }
      assert.ok(sum / N > lo && sum / N < hi, `${name}, cos ${cosO}: ${sum / N}`)
    }
  // La densidad de probabilidad, sumada en toda la esfera (con la lámina, también por detrás), más las direcciones que
  // un reflejo rugoso manda por debajo del horizonte y se descartan, da 1
  for (const [name, s] of cases.filter((c) => c[0] !== "interior" && c[0] !== "todo a la vez")) {
    let p = 0
    for (let i = 0; i < 20000; i++) {
      sample2D(17, i, 3, u)
      if (!bsdfSample(s, 0.5, 0, Math.sqrt(0.75), u[0], u[1], sample1D(17, i, 4), false, out)) p += 1 / 20000
    }
    for (let i = 0; i < 60000; i++) {
      sample2D(13, i, 3, u)
      const z = 2 * u[0] - 1, q = Math.sqrt(1 - z * z), a = 2 * Math.PI * u[1]
      bsdfEval(s, 0.5, 0, Math.sqrt(0.75), q * Math.cos(a), q * Math.sin(a), z, false, ev)
      p += (ev[3] * 4 * Math.PI) / 60000
    }
    assert.ok(Math.abs(p - 1) < 0.015, `${name}: la densidad suma ${p}`)
  }
})

test("muestreador: determinista, nunca 1 y bien repartido", () => {
  const u = new Float64Array(2), grid = new Uint8Array(16)
  for (let i = 0; i < 16; i++) {
    sample2D(1234, i, 0, u)
    assert.ok(u[0] >= 0 && u[0] < 1 && u[1] >= 0 && u[1] < 1)
    grid[Math.floor(u[0] * 4) * 4 + Math.floor(u[1] * 4)]++
  }
  assert.ok(grid.every((c) => c === 1), "16 puntos, uno en cada celda de 4×4")
  sample2D(5, 3, 2, u)
  const a = [u[0], u[1]]
  sample2D(5, 3, 2, u)
  assert.deepEqual([u[0], u[1]], a)
})

test("luces: irradiancias de la tabla de unidades y coherencia entre muestrear y acertar con un rayo", () => {
  const out = new Float64Array(8), h = new Float64Array(8), u = new Float64Array(2)
  const mk = (type: string, extra: object, at: [number, number, number]) => packLights([{ id: "l", def: { ...DEFAULT_LIGHT, type, ...extra } as any, matrix: m4.compose(at, aimEuler(at, [0, 0, 0]), [1, 1, 1]) }])
  const E = (L: Float64Array, check = true) => {
    let sum = 0
    const N = 8000
    for (let i = 0; i < N; i++) {
      sample2D(5, i, 2, u)
      if (!sampleLight(L, 0, 0, 0, 0, u[0], u[1], out)) continue
      if (out[7] === 0) return out[4] * Math.max(0, out[2])
      sum += (out[4] * Math.max(0, out[2])) / out[7]
      if (check && i < 200) {
        assert.equal(hitLights(L, 0, 0, 0, out[0], out[1], out[2], 1e30, h), 0)
        assert.ok(Math.abs(h[7] - out[7]) < 1e-6 * out[7] && Math.abs(h[4] - out[4]) < 1e-9 * out[4] && Math.abs(h[3] - out[3]) < 1e-6)
      }
    }
    return sum / N
  }
  const point = 100 / (4 * Math.PI * 4)
  assert.ok(Math.abs(E(mk("point", { power: 100, radius: 0 }, [0, 0, 2])) - point) < 1e-9)
  assert.ok(Math.abs(E(mk("point", { power: 100, radius: 0.5 }, [0, 0, 2])) - point) < 0.01 * point)
  assert.ok(Math.abs(E(mk("spot", { power: 100, radius: 0, angle: 45 }, [0, 0, 2])) - point) < 1e-9)
  assert.equal(sampleLight(mk("spot", { power: 100, radius: 0, angle: 45 }, [0, 0, 2]), 0, 2, 0, 0, 0.5, 0.5, out), false, "fuera del cono")
  const sunAt: [number, number, number] = [Math.sin(Math.PI / 3) * 5, 0, 2.5]
  assert.ok(Math.abs(E(mk("sun", { power: 3, angle: 0 }, sunAt)) - 1.5) < 1e-9)
  assert.ok(Math.abs(E(mk("sun", { power: 3, angle: 30 }, sunAt), false) - 1.5) < 0.015)
  const area = mk("area", { power: 100, size: [1, 1] }, [0, 0, 1])
  const want = irradianceOnAxis({ type: "area", power: 100, size: [1, 1] }, 1)
  assert.ok(Math.abs(want - 23.946) < 0.001)
  assert.ok(Math.abs(E(area) - want) < 0.01 * want)
  assert.equal(sampleLight(area, 0, 0, 0, 2, 0.5, 0.5, out), false, "por detrás no emite")
})

test("entorno: el muestreo por importancia es una densidad válida y da la misma luz que integrar", () => {
  const out = new Float64Array(8), u = new Float64Array(2), t = new Float64Array(3)
  for (const preset of ["studio", "soft", "sky", "color"] as const) {
    const env = makeEnv({ ...DEFAULT_SCENE.environment, preset })
    let Eq = 0, pdfInt = 0
    const NT = 120, NP = 240
    for (let a = 0; a < NT; a++)
      for (let b = 0; b < NP; b++) {
        const th = ((a + 0.5) / NT) * Math.PI, ph = ((b + 0.5) / NP) * 2 * Math.PI
        const st = Math.sin(th), dw = st * (Math.PI / NT) * ((2 * Math.PI) / NP)
        const d = [st * Math.cos(ph), st * Math.sin(ph), Math.cos(th)]
        pdfInt += envPdf(env, d[0], d[1], d[2]) * dw
        if (d[2] > 0) {
          envRadiance(env, d[0], d[1], d[2], t)
          Eq += (0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2]) * d[2] * dw
        }
      }
    let Es = 0
    const N = 20000
    for (let i = 0; i < N; i++) {
      sample2D(3, i, 2, u)
      sampleEnv(env, u[0], u[1], out)
      if (i < 200) assert.ok(Math.abs(envPdf(env, out[0], out[1], out[2]) - out[7]) < 1e-6 * out[7])
      if (out[2] > 0) Es += ((0.2126 * out[4] + 0.7152 * out[5] + 0.0722 * out[6]) * out[2]) / out[7]
    }
    assert.ok(Math.abs(pdfInt - 1) < 0.02, `${preset}: ∫pdf = ${pdfInt}`)
    assert.ok(Math.abs(Es / N - Eq) < 0.03 * Eq, `${preset}: ${Es / N} frente a ${Eq}`)
    assert.ok(Eq > 1.2 && Eq < 3.6, `${preset}: irradiancia hacia arriba ${Eq}`)
  }
  // Girar el entorno 90° lleva lo que estaba en +X a +Y
  const a = makeEnv({ ...DEFAULT_SCENE.environment }), b = makeEnv({ ...DEFAULT_SCENE.environment, rotation: 90 })
  const ra = new Float64Array(3), rb = new Float64Array(3)
  envRadiance(a, 0.8, -0.42, 0.3, ra)
  envRadiance(b, 0.42, 0.8, 0.3, rb)
  assert.ok(Math.abs(ra[0] - rb[0]) < 1e-9)
  // La imagen para el visor: la fila de arriba es el cénit de Kulture (+Z)
  const img = envEquirect({ ...DEFAULT_SCENE.environment, preset: "sky" }, 8, 4)
  envRadiance(makeEnv({ ...DEFAULT_SCENE.environment, preset: "sky" }), 0, 0, 1, ra)
  assert.ok(Math.abs(img[(3 * 8 + 2) * 4 + 2] - ra[2]) < 0.2)
})

test("curvas de tono: los valores de three.js y, en AgX, los de Blender", () => {
  const o = new Float64Array(3)
  toneMap("neutral", 0.18, 0.18, 0.18, o)
  assert.ok(Math.abs(o[0] - 0.14) < 0.002)
  toneMap("neutral", 1, 1, 1, o)
  assert.ok(Math.abs(o[0] - 0.869) < 0.003)
  toneMap("neutral", 0.5, 0.5, 0.5, o)
  assert.ok(Math.abs(o[0] - 0.46) < 1e-12, "entre 0.08 y 0.76 solo resta 0.04")
  toneMap("filmic", 0.18, 0.18, 0.18, o)
  assert.ok(Math.abs(o[0] - 0.213) < 0.004)
  // AgX: grises, naranjas, rojos, azules y verdes, de casi negro a muy por encima del blanco. Los números de 0 a 255 los dio Blender 5.2, sin más contraste que el suyo
  const seen = (x: number): number => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
  const off: number[] = []
  for (const [rgb, want] of [[[0.0225, 0.0225, 0.0225], [35, 35, 35]], [[0.18, 0.18, 0.18], [118, 118, 118]], [[0.72, 0.72, 0.72], [185, 185, 185]], [[2.88, 2.88, 2.88], [226, 226, 226]], [[0.0225, 0.01125, 0.005625], [34, 20, 10]], [[0.18, 0.09, 0.045], [116, 80, 53]], [[0.72, 0.36, 0.18], [189, 152, 125]], [[2.88, 1.44, 0.72], [229, 206, 191]], [[0.0225, 0.001125, 0.000675], [31, 2, 0]], [[0.18, 0.009, 0.0054], [112, 18, 0]], [[0.72, 0.036, 0.0216], [201, 65, 42]], [[2.88, 0.144, 0.0864], [247, 149, 135]], [[0.001125, 0.00675, 0.0225], [0, 16, 34]], [[0.009, 0.054, 0.18], [7, 68, 117]], [[0.036, 0.216, 0.72], [73, 134, 191]], [[0.144, 0.864, 2.88], [163, 194, 232]], [[0.00225, 0.018, 0.0045], [3, 27, 8]], [[0.018, 0.144, 0.036], [27, 100, 47]], [[0.072, 0.576, 0.144], [107, 174, 114]], [[0.288, 2.304, 0.576], [181, 221, 184]]] as [number[], number[]][]) {
    toneMap("agx", rgb[0]!, rgb[1]!, rgb[2]!, o)
    o.forEach((c, i) => off.push(Math.abs(seen(c) - want[i]!)))
    assert.ok(Math.max(...off.slice(-3)) < 9, `agx ${rgb}: ${[...o].map(seen)}, y en Blender ${want}`)
  }
  // De media, menos de un nivel de 255; con la curva de three eran nueve
  assert.ok(off.reduce((a, b) => a + b, 0) / off.length < 1, `${off.map((v) => v.toFixed(1))}`)
  let last = -1
  for (let x = 0; x < 8; x += 0.05) {
    toneMap("filmic", x, x, x, o)
    assert.ok(o[0] >= last && o[0] <= 1)
    last = o[0]
  }
  last = -1
  for (let x = 0; x < 40; x += 0.05) {
    toneMap("agx", x, x, x, o)
    assert.ok(o[0] >= last - 1e-9 && o[0] <= 1)
    last = o[0]
  }
})

/** Película sintética: irradiancia `irr(x, y)` sobre albedo `alb(x, y)`, con ruido opcional entre las dos mitades. */
function fakeFilm(w: number, h: number, samples: number, irr: (x: number, y: number) => number, alb: (x: number, y: number) => number, noise = 0): Film {
  const f = createFilm(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, a = alb(x, y), e = irr(x, y)
      // Cada mitad de las muestras lleva su propio ruido, como en un render de verdad
      const n1 = noise * (rnd(i, 1) + rnd(i, 2) + rnd(i, 3) - 1.5) * e, n2 = noise * (rnd(i, 4) + rnd(i, 5) + rnd(i, 6) - 1.5) * e
      for (let c = 0; c < 3; c++) {
        f.colorA[i * 3 + c] = (e + n1) * a * (samples / 2)
        f.colorB[i * 3 + c] = (e + n2) * a * (samples / 2)
        f.albedo[i * 3 + c] = (a - 1e-3) * samples
      }
      f.normal[i * 3 + 2] = samples
      f.depth[i] = 2 * samples
      f.alpha[i] = samples
    }
  return f
}

test("exposición automática: mide la luz, no el color del sujeto", () => {
  const ev = autoExposure(fakeFilm(8, 8, 16, () => 0.25, () => 0.8), 16)
  assert.ok(Math.abs(ev - 1) < 5e-3, `EV ${ev}`)
  assert.ok(Math.abs(autoExposure(fakeFilm(8, 8, 16, () => 0.25, () => 0.16), 16) - ev) < 1e-2, "un sujeto más oscuro no cambia la exposición")
})

test("filtro de ruido: quita ruido, respeta los bordes de color y deja intacto lo limpio", () => {
  const clean = fakeFilm(48, 32, 16, () => 0.5, () => 0.6)
  let d = denoise(clean, 16)
  for (let i = 0; i < d.length; i++) assert.ok(Math.abs(d[i] - 0.3) < 0.0015)
  // Dos mitades con albedo distinto y la misma luz, con ruido: el borde no se mezcla
  const edge = fakeFilm(48, 32, 16, () => 0.5, (x) => (x < 24 ? 0.2 : 0.8), 0.5)
  d = denoise(edge, 16)
  for (let y = 4; y < 28; y++) {
    assert.ok(Math.abs(d[(y * 48 + 23) * 3] - 0.1) < 0.02, `lado oscuro ${d[(y * 48 + 23) * 3]}`)
    assert.ok(Math.abs(d[(y * 48 + 24) * 3] - 0.4) < 0.08, `lado claro ${d[(y * 48 + 24) * 3]}`)
  }
  // Ruido sobre un degradado suave: la imagen filtrada se acerca mucho más a la limpia
  const grad = (x: number) => 0.2 + 0.6 * (x / 47)
  const noisy = fakeFilm(48, 32, 16, grad, () => 0.7, 0.6)
  d = denoise(noisy, 16)
  let e0 = 0, e1 = 0
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 48; x++) {
      const i = y * 48 + x, want = grad(x) * 0.7
      const raw = (noisy.colorA[i * 3] + noisy.colorB[i * 3]) / 16
      e0 += (raw - want) ** 2
      e1 += (d[i * 3] - want) ** 2
    }
  assert.ok(10 * Math.log10(e0 / e1) > 6, `mejora de ${10 * Math.log10(e0 / e1)} dB`)
})

test("revelado: fondo, cobertura, transparencia, suelo de sombras y estadísticas", () => {
  const base = { exposure: 0, tone: "neutral" as const, denoise: false, floor: false }
  const empty = createFilm(8, 6)
  let r = develop(empty, 4, { ...base, background: "#336699" })
  assert.equal(r.hasAlpha, false)
  for (let i = 0; i < 48; i++) assert.ok(Math.abs(r.rgba[i * 4] - 51) <= 1 && Math.abs(r.rgba[i * 4 + 1] - 102) <= 1 && Math.abs(r.rgba[i * 4 + 2] - 153) <= 1)
  r = develop(empty, 4, { ...base, background: { top: "#ffffff", bottom: "#000000" } })
  assert.ok(r.rgba[0] >= 253 && r.rgba[(5 * 8) * 4] <= 2)
  // Un píxel cubierto a medias se mezcla con el fondo
  const half = createFilm(2, 1)
  half.alpha[0] = 2
  for (let c = 0; c < 3; c++) half.colorA[c] = 0.54 * 2 // con 4 muestras, media 0.27 premultiplicada → 0.54 en el sujeto → 0.5 tras la curva
  r = develop(half, 4, { ...base, background: "#000000" })
  const want = Math.round(255 * (1.055 * Math.pow(0.25, 1 / 2.4) - 0.055))
  assert.ok(Math.abs(r.rgba[0] - want) <= 2, `${r.rgba[0]} frente a ${want}`)
  r = develop(half, 4, { ...base, background: "transparent" })
  assert.ok(r.hasAlpha && Math.abs(r.rgba[3] - 128) <= 1 && r.rgba[7] === 0)
  // Suelo: donde llega una cuarta parte de la luz, el fondo se oscurece a la cuarta parte
  const floor = createFilm(4, 4)
  floor.shadowNum.fill(0.25)
  floor.shadowDen.fill(1)
  r = develop(floor, 4, { ...base, floor: true, background: "#ffffff" })
  const quarter = Math.round(255 * (1.055 * Math.pow(0.25, 1 / 2.4) - 0.055))
  assert.ok(Math.abs(r.rgba[0] - quarter) <= 2)
  r = develop(floor, 4, { ...base, floor: true, background: "transparent" })
  assert.ok(Math.abs(r.rgba[3] - 191) <= 1)
  // Estadísticas y tramado determinista
  const f = fakeFilm(10, 10, 8, () => 0.5, () => 0.5)
  const a = develop(f, 8, { ...base, background: "#000000" }), b = develop(f, 8, { ...base, background: "#000000" })
  assert.deepEqual(a.rgba, b.rgba)
  assert.equal(a.stats.coverage, 1)
  assert.deepEqual(a.stats.subjectBox, [0, 0, 9, 9])
  assert.equal(a.stats.noise, 0)
  assert.equal(a.stats.clipped, 0)
})

/** Escena mínima y su película trazada en el hilo principal. */
function traced(ops: Record<string, unknown>[], patch: (s: State) => State, size = 24, samples = 64, view: "front" | null = "front") {
  const k = fresh()
  const r = k.do({ ops })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const state = patch(k.doc.state)
  const packed = packScene(state, { width: size, height: size, ...(view ? { view } : {}) })
  const film = createFilm(size, size)
  traceTile(makeContext(packed.scene), film, 0, 0, size, size, 0, samples)
  return { film, packed, samples }
}

test("un suelo de verdad tapa entero al que recoge sombras a su misma altura: sin aguas", () => {
  const k = fresh()
  const r = k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [40, 40] }, { op: "camera.create", name: "c", at: [1.1, -1.5, 1.1], lookAt: [0, 0, 0.05], active: true }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.equal(k.doc.state.scene.floor, "shadow")
  const { scene } = packScene(k.doc.state, { width: 48, height: 36, camera: "c" }), film = createFilm(48, 36)
  traceTile(makeContext(scene), film, 0, 0, 48, 36, 0, 4)
  assert.equal(film.shadowDen.filter((v) => v > 0).length, 0, "ningún píxel del suelo cae en el invisible")
})
const white = { ...DEFAULT_SCENE.environment, preset: "color" as const, top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff" }

test("horno blanco: en una luz uniforme, un objeto mate devuelve su albedo", () => {
  // Mate con albedo 0.8 (#e7e7e7 ≈ 0.8 lineal) y metal blanco: el metal blanco debe devolver TODA la luz, también
  // rugoso (sin compensar la dispersión múltiple se quedaría en 0.9)
  for (const [metallic, roughness, color, want] of [[0, 1, 0.906, 0.8], [1, 0.6, 1, 1], [0, 0.3, 0.906, 0.81]]) {
    const { film, samples } = traced(
      [{ op: "mesh.sphere", name: "bola", radius: 0.5, kind: "ico", subdivisions: 3, smooth: 180 }, { op: "material.create", name: "m", color: [color, color, color], metallic, roughness }, { op: "material.assign", target: "bola", material: "m" }],
      (s) => ({ ...s, scene: { ...s.scene, environment: white, floor: "none" } }),
    )
    let sum = 0, n = 0
    for (let y = 8; y < 16; y++)
      for (let x = 8; x < 16; x++) {
        const i = y * 24 + x
        assert.equal(film.alpha[i], samples)
        sum += (film.colorA[i * 3] + film.colorB[i * 3]) / samples
        n++
      }
    assert.ok(Math.abs(sum / n - (want as number)) < 0.03, `metal ${metallic}, rugosidad ${roughness}: ${sum / n}`)
  }
})

/** Color medio del centro de la imagen, por muestra. */
const centre = (film: Film, samples: number, half = 3): number[] => {
  const c = [0, 0, 0], m = film.width / 2
  let n = 0
  for (let y = m - half; y < m + half; y++)
    for (let x = m - half; x < m + half; x++, n++) for (let k = 0; k < 3; k++) c[k] += (film.colorA[(y * film.width + x) * 3 + k] + film.colorB[(y * film.width + x) * 3 + k]) / samples
  return c.map((v) => v / n)
}
const inWhite = (s: State): State => ({ ...s, scene: { ...s.scene, environment: white, floor: "none" } })

test("vidrio: la luz que lo cruza se cuenta una vez y se tiñe según el grosor", () => {
  // Una bola blanca dentro de una cáscara de vidrio invisible (índice 1), en una luz uniforme: todo vale 1
  const ops = (ior: number) => [
    { op: "mesh.sphere", name: "dentro", radius: 0.4, segments: 48, smooth: 180 }, { op: "material.create", name: "blanco", color: "white", roughness: 1, ior: 1.0001 }, { op: "material.assign", target: "dentro", material: "blanco" },
    { op: "mesh.sphere", name: "fuera", radius: 0.6, segments: 48, smooth: 180 }, { op: "material.create", name: "vidrio", color: "white", roughness: 0.02, transmission: 1, ior }, { op: "material.assign", target: "fuera", material: "vidrio" },
  ]
  for (const [ior, lo] of [[1.0001, 0.97], [1.5, 0.95]]) {
    const { film, samples } = traced(ops(ior), inWhite, 24, 96)
    const got = centre(film, samples)[1]
    assert.ok(got > lo && got < 1.02, `índice ${ior}: ${got}`)
  }
  // Una losa de 10 cm de un líquido que en 10 cm deja el color #bc7f3f (0.503, 0.212, 0.05 en lineal)
  const { film, samples } = traced([{ op: "mesh.box", name: "losa", size: [1, 0.1, 1] }, { op: "material.create", name: "te", color: "white", roughness: 0, transmission: 1, ior: 1.0001, attenuationColor: "#bc7f3f", attenuationDistance: 0.1 }, { op: "material.assign", target: "losa", material: "te" }], inWhite, 24, 32)
  centre(film, samples).forEach((v, k) => assert.ok(Math.abs(v - [0.503, 0.212, 0.05][k]) < 0.012, `canal ${k}: ${v}`))
})

test("dispersión interior: un sólido grande devuelve el color pedido y uno fino deja pasar la luz", () => {
  const ops = (radius: number) => [{ op: "mesh.sphere", name: "bola", radius: 0.5, segments: 48, smooth: 180 }, { op: "material.create", name: "cera", color: "#e7bc7f", roughness: 1, specular: 0, subsurface: 1, subsurfaceRadius: radius }, { op: "material.assign", target: "bola", material: "cera" }]
  // Radio de dispersión de 5 mm en una bola de 1 m: por dentro es «infinita» y el color sale como uno normal
  const { film, samples } = traced(ops(0.005), inWhite, 24, 128)
  centre(film, samples).forEach((v, k) => {
    const want = [0.799, 0.503, 0.212][k]
    assert.ok(Math.abs(v - want) < 0.05 * want + 0.01, `canal ${k}: ${v}, se pedía ${want}`)
  })
  // Con luz solo por detrás, una bola opaca es negra por delante y una de cera, no
  const back = (extra: object) => {
    const r = traced([{ op: "mesh.sphere", name: "bola", radius: 0.1, segments: 32, smooth: 180 }, { op: "material.create", name: "m", color: "#e7bc7f", roughness: 1, specular: 0, ...extra }, { op: "material.assign", target: "bola", material: "m" }, { op: "light.create", name: "l", type: "point", at: [0, 1, 0], power: 50, radius: 0.01 }], (s) => ({ ...s, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }), 24, 128)
    return centre(r.film, r.samples)[0]
  }
  assert.equal(back({}), 0)
  assert.ok(back({ subsurface: 1, subsurfaceRadius: 0.05 }) > 0.02, `${back({ subsurface: 1, subsurfaceRadius: 0.05 })}`)
})

test("dispersión interior: una pieza de pocos milímetros también devuelve el color pedido", () => {
  // Un grano de pulpa: con la receta de algo sin fondo, el azul volvía casi entero (0,94 donde se pide 0,48) y el grano salía gris
  const want = [1, 0.6445, 0.4793], thin = (piece: object, ...more: Record<string, unknown>[]): number[] => { const { film, samples } = traced([{ op: "material.create", name: "pulpa", color: "#ffd2b8", roughness: 1, specular: 0, subsurface: 1, subsurfaceRadius: [0.004, 0.0016, 0.0012] }, { ...piece, name: "grano", material: "pulpa" } as any, ...more], inWhite, 24, 256); return centre(film, samples) }
  for (const [name, piece] of [["bola", { op: "mesh.sphere", radius: 0.001, segments: 48, smooth: 180 }], ["bola", { op: "mesh.sphere", radius: 0.002, segments: 48, smooth: 180 }], ["losa", { op: "mesh.box", size: [0.05, 0.003, 0.05] }]] as const)
    thin(piece).forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 0.06 * want[k], `${name}, canal ${k}: ${v}, se pedía ${want[k]}`))
  // El tamaño que cuenta es el que se ve: encogida diez veces, igual
  thin({ op: "mesh.sphere", radius: 0.02, segments: 48, smooth: 180 }, { op: "object.transform", target: "grano", scale: 0.1 }).forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 0.06 * want[k], `encogida, canal ${k}: ${v}`))
})

test("una tela que se estira entre dos huesos coge la luz que le da de frente", () => {
  // Dos mitades que se separan y dejan en medio una tira muy inclinada: con las normales de sus huesos, que miran hacia arriba, salía casi negra
  const n = 12, P: number[] = [], faces: number[][] = [], idx: number[] = [], w: number[] = [], of = (P: number[], faces: number[][]): PolyMesh => new PolyMesh(P, faces.map((_, i) => i * 4).concat(faces.length * 4), faces.flat(), faces.map(() => 0), faces.map(() => 0), [""])
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) P.push(i / n - 0.5, j / n - 0.5, 0), idx.push(i < 6 ? 0 : 1, 0, 0, 0), w.push(1, 0, 0, 0)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; faces.push([a, a + 1, a + n + 2, a + n + 1]) }
  const one = m4.identity(), mats = Float32Array.from([...one, ...m4.translation([0, 0, 0.8])]), mesh = of(P, faces)
  // Lo que da un trozo de esa tira y lo que da una cara plana puesta igual
  const lit = (o: object): number => {
    const { film, samples } = traced([{ op: "mesh.plane", name: "tela", size: [1, 1] }, { op: "material.create", name: "lona", color: "#cccccc", roughness: 1, specular: 0 }, { op: "material.assign", target: "tela", material: "lona" }, { op: "light.create", name: "sol", type: "sun", at: [-3, 0, 1.4], lookAt: [0, 0, 0.4], level: 1 }, { op: "camera.create", name: "c", at: [-3, 0, 0.4], lookAt: [0, 0, 0.4], ortho: 0.3, active: true }], (s) => ({ ...s, objects: new Map(s.objects).set("tela", { ...s.objects.get("tela")!, ...o }), scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }), 24, 32, null)
    return centre(film, samples)[1]
  }
  const x = (5 / n - 0.5 + 6 / n - 0.5) / 2, flat = lit({ mesh: of([x - 1 / n / 2, -0.5, 0, x + 1 / n / 2, -0.5, 0.8, x + 1 / n / 2, 0.5, 0.8, x - 1 / n / 2, 0.5, 0], [[0, 1, 2, 3]]) }), bent = lit({ mesh, skin: { rig: "r", mode: "own", n: mesh.nv, idx: Uint16Array.from(idx), w: Float32Array.from(w), bind: one, mats } })
  assert.ok(flat > 0.1, `la cara de muestra tiene que verse: ${flat}`)
  assert.ok(bent > 0.8 * flat, `la tira da ${bent} y una cara igual, ${flat}`)
})

test("dispersión interior: lo que haya metido en la piel (un ojo, un hueso) no se traga su luz", () => {
  const skin = [{ op: "mesh.sphere", name: "bola", radius: 0.5, segments: 48, smooth: 180 }, { op: "material.create", name: "piel", color: "#e7bc7f", roughness: 1, specular: 0, subsurface: 1, subsurfaceRadius: 0.05 }, { op: "material.assign", target: "bola", material: "piel" }], bone = [{ op: "mesh.sphere", name: "hueso", radius: 0.47, segments: 32 }, { op: "material.create", name: "negro", color: "#101010" }, { op: "material.assign", target: "hueso", material: "negro" }]
  const [a, b] = [skin, [...skin, ...bone]].map((ops) => { const { film, samples } = traced(ops, inWhite, 24, 96); return centre(film, samples) })
  a.forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 0.03 * v + 0.005, `canal ${k}: ${v} sin nada dentro y ${b[k]} con algo`))
})

test("dispersión interior: dos piezas de piel encajadas (un párpado en su cara, un brazo en su hombro) no se oscurecen entre ellas", () => {
  // Una bola pequeña que asoma de otra grande tiene que verse como las dos unidas en una sola malla
  const ops = [{ op: "material.create", name: "piel", color: "#e7bc7f", roughness: 1, specular: 0, subsurface: 1, subsurfaceRadius: 0.08 }, { op: "mesh.sphere", name: "cuerpo", radius: 0.5, segments: 48, smooth: 180, material: "piel" }, { op: "mesh.sphere", name: "bulto", radius: 0.12, segments: 32, at: [0, -0.5, 0], smooth: 180, material: "piel" }]
  const eye = { op: "camera.create", name: "c", at: [0, -2.4, 0], lookAt: [0, 0, 0], lens: 200, active: true }, [loose, one] = [[], [{ op: "mesh.boolean", target: "cuerpo", tool: "bulto", mode: "union" }]].map((more) => { const { film, samples } = traced([...ops, ...more, eye], inWhite, 16, 160, null); return centre(film, samples, 2) })
  // Lo que las separa es siempre parecido (la luz que pasa de una a otra anda un poco más antes de poder salir): 3 centésimas, sea el canal claro u oscuro
  one.forEach((v, k) => assert.ok(Math.abs(loose[k] - v) < 0.045, `canal ${k}: ${loose[k]} encajadas y ${v} unidas`))
  // Y una lámina de 2 mm metida en la cara no es algo fino: por detrás sigue la cara. Tiene que dar lo que unida a ella
  const face = { op: "mesh.sphere", name: "cara", radius: 0.08, segments: 48, smooth: 180, material: "piel" }, lid = { op: "mesh.box", name: "parpado", size: [0.014, 0.002, 0.014], at: [0, -0.0796, 0], material: "piel" }
  const [set, whole] = [[], [{ op: "mesh.boolean", target: "cara", tool: "parpado", mode: "union" }]].map((more) => { const { film, samples } = traced([{ ...ops[0], subsurfaceRadius: 0.003 }, face, lid, ...more, { op: "camera.create", name: "c", at: [0, -0.4, 0], lookAt: [0, 0, 0], ortho: 0.01, active: true }], inWhite, 16, 256, null); return centre(film, samples) })
  whole.forEach((v, k) => assert.ok(Math.abs(set[k] - v) < 0.045, `canal ${k}: el párpado da ${set[k]} y unido a la cara, ${v}`))
})

test("al revelar, lo que pasa del blanco se queda en blanco: una llama contra el cielo no saca manchas de color", () => {
  assert.deepEqual([encode255(-0.01), encode255(0), encode255(1), encode255(1.0004), encode255(1.05), encode255(40)], [0, 0, 255, 255, 255, 255])
  assert.ok(Math.abs(encode255(0.2140411) - 127.5) < 0.2)
  const { packed, film, samples } = traced([{ op: "volume.create", look: "fire" }], (s) => ({ ...s, scene: { ...s.scene, floor: "none" as const } }), 40, 16)
  const { rgba } = develop(film, samples, { exposure: 1.5, tone: "agx", contrast: 1, saturation: 1, warmth: 0, bloom: 0, vignette: 0, background: { top: "#46566b", bottom: "#1b212b" }, denoise: false, floor: false, haze: true, glare: packed.scene.glare, env: packed.scene.env, envMap: packed.scene.envMap, sun: packed.scene.sun, camera: packed.scene.camera } as any)
  let bright = 0
  for (let i = 0; i < rgba.length; i += 4) { if (rgba[i + 1] > 200) bright++; assert.ok(!(rgba[i] < 60 && rgba[i + 1] > 180), `cian en ${i / 4}: ${rgba.slice(i, i + 3)}`) }
  assert.ok(bright > 20, `la llama se ve: ${bright}`)
})

test("lámina translúcida: iluminada por detrás brilla por delante; una hoja opaca, no", () => {
  const front = (translucency: number) => {
    const { film, samples } = traced(
      [{ op: "mesh.plane", name: "hoja", size: [1, 1], rotate: [90, 0, 0] }, { op: "material.create", name: "m", color: "white", roughness: 1, specular: 0, translucency }, { op: "material.assign", target: "hoja", material: "m" }, { op: "light.create", name: "l", type: "point", at: [0, 2, 0], power: 100, radius: 0 }],
      (s) => ({ ...s, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }), 24, 32,
    )
    return centre(film, samples, 1)[1]
  }
  assert.equal(front(0), 0)
  // De frente a 2 m: L = τ·P/(4π²·d²) = 0.7·100/(4π²·4) = 0.443
  assert.ok(Math.abs(front(0.7) - 0.443) < 0.02, `${front(0.7)}`)
})

test("el filtro del píxel: una campana que asoma medio píxel a cada lado y deja suave el canto de un brillo fuerte", () => {
  const N = 4000, at = [...Array(N)].map((_, i) => insidePixel((i + 0.5) / N) - 0.5)
  for (const [i, x] of at.entries()) {
    assert.ok(x > -1 && x < 1 && (i === 0 || x > at[i - 1]) && Math.abs(x + at[N - 1 - i]) < 1e-9, `en ${i}: ${x}`)
    // La parte de la campana que queda a su izquierda es su puesto
    assert.ok(Math.abs(0.5 + x / 2 + Math.sin(Math.PI * x) / (2 * Math.PI) - (i + 0.5) / N) < 2e-5, `en ${i}: ${x}`)
  }
  // Una placa que brilla cien veces más que el blanco ocupa tres píxeles justos. Al de fuera le entra un 9 %, y al siguiente, nada
  const { film, samples } = traced(
    [{ op: "mesh.box", name: "placa", size: [1, 0.1, 4], at: [0, 0, 0] }, { op: "material.create", name: "m", color: "#000000", emissive: "#ffffff", emissiveStrength: 100 }, { op: "material.assign", target: "placa", material: "m" }],
    (s) => ({ ...s, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }), 15, 256,
  )
  const row = [...Array(15)].map((_, x) => (film.colorA[(7 * 15 + x) * 3] + film.colorB[(7 * 15 + x) * 3]) / samples / 100)
  const want = [0, 0.0908, 0.9092, 1, 0.9092, 0.0908, 0]
  for (const [i, w] of want.entries()) assert.ok(Math.abs(row[4 + i] - w) < 0.012, row.map((x) => x.toFixed(3)).join(" "))
})

test("una luz puntual sobre un plano da la radiancia de la fórmula", () => {
  const { film, samples } = traced(
    [{ op: "mesh.box", name: "suelo", size: [4, 0.1, 4], at: [0, 0.05, 0] }, { op: "material.create", name: "m", color: [0.735, 0.735, 0.735], roughness: 1 }, { op: "material.assign", target: "suelo", material: "m" }],
    (s) => {
      const objects = new Map(s.objects)
      const at: [number, number, number] = [0, -2, 0]
      objects.set("luz", { ...s.objects.get("suelo")!, id: "luz", name: "luz", kind: "light", mesh: undefined, materials: [], t: at, r: aimEuler(at, [0, 0, 0]), light: { ...DEFAULT_LIGHT, type: "point", power: 100, radius: 0 } })
      return { ...s, objects, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }
    },
    25, 16,
  )
  // #bbbbbb ≈ 0.5 lineal; en el centro, de frente a 2 m: L = ρ·P/(4π²·d²) = 0.5·100/(4π²·4) = 0.3166
  const i = 12 * 25 + 12
  const got = (film.colorA[i * 3] + film.colorB[i * 3]) / samples
  // La parte especular del dieléctrico quita un poco al difuso: se admite un 6 %
  assert.ok(Math.abs(got - 0.3166) < 0.02, `radiancia ${got}`)
})

test("el suelo invisible recoge la sombra del objeto", () => {
  const { film } = traced(
    [{ op: "mesh.box", name: "caja", size: 0.4, at: [0, 0, 0.2] }],
    (s) => s,
    32, 32,
  )
  // Vista de frente: la fila de abajo del encuadre queda por debajo del objeto solo si la cámara mira algo desde arriba;
  // de frente el suelo se ve de canto, así que se comprueba con una vista elevada
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "caja", size: 0.4, at: [0, 0, 0.2] }] })
  const packed = packScene(k.doc.state, { width: 32, height: 32, view: "high" })
  const f = createFilm(32, 32)
  traceTile(makeContext(packed.scene), f, 0, 0, 32, 32, 0, 32)
  let lit = 0, shaded = 0
  for (let i = 0; i < 32 * 32; i++) {
    if (!(f.shadowDen[i * 3] > 0)) continue
    const r = f.shadowNum[i * 3] / f.shadowDen[i * 3]
    // La caja también le devuelve algo: junto a ella puede tener un poco más de luz que vacío
    assert.ok(r >= -1e-6 && r < 1.3, `${r}`)
    if (r > 0.97) lit++
    if (r < 0.8) shaded++
  }
  assert.ok(lit > 20 && shaded > 5, `suelo despejado ${lit}, en sombra ${shaded}`)
  void film
})

test("el resultado no depende del número de hilos ni del tamaño de la tesela", async () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5] }, { op: "mesh.box", name: "caja", size: 0.5, at: [0.8, 0, 0.25] }] })
  const packed = packScene(k.doc.state, { width: 40, height: 30, shared: true })
  const a = createFilm(40, 30), b = createFilm(40, 30)
  const ctx = makeContext(packed.scene)
  traceTile(ctx, a, 0, 0, 40, 30, 0, 8)
  for (let y = 0; y < 30; y += 7) for (let x = 0; x < 40; x += 9) for (let s = 0; s < 8; s += 3) traceTile(ctx, b, x, y, Math.min(40, x + 9), Math.min(30, y + 7), s, Math.min(8, s + 3))
  assert.deepEqual(a.colorA, b.colorA)
  assert.deepEqual(a.alpha, b.alpha)
  const dev = { exposure: 0, tone: "neutral" as const, background: "#202020", floor: true }
  const r0 = createRenderer({ threads: 0 }), r2 = createRenderer({ threads: 2 })
  after(async () => {
    await r0.close()
    await r2.close()
  })
  const o0 = await r0.start(packed.scene, { samples: 8, maxSeconds: 0, denoise: false, develop: dev }).done
  const o2 = await r2.start(packed.scene, { samples: 8, maxSeconds: 0, denoise: false, develop: dev }).done
  assert.equal(o0.status, "done")
  assert.equal(o2.status, "done")
  assert.ok(o0.png.equals(o2.png), "misma imagen con 0 y con 2 hilos")
  assert.equal(o0.samples, 8)
  assert.ok(o0.objects.some((o) => o.id === "bola"))
})

test("el presupuesto de tiempo corta en pasada completa y lo dice", async () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5 }] })
  const packed = packScene(k.doc.state, { width: 16, height: 16 })
  // Reloj falso: cada consulta avanza un segundo, así que la segunda pasada ya no cabe en 2,5 s
  let t = 0
  const r = createRenderer({ threads: 0 })
  const o = await r.start(packed.scene, { samples: 64, maxSeconds: 2.5, denoise: false, develop: { exposure: 0, tone: "neutral", background: "#000000", floor: false }, now: () => (t += 1000) }).done
  assert.equal(o.status, "done")
  assert.equal(o.truncated, true)
  assert.ok(o.samples >= 1 && o.samples < 64 && [1, 2, 4, 8, 16, 32, 48].includes(o.samples), `muestras ${o.samples}`)
  // Volver a revelar con otra exposición no vuelve a trazar
  const again = r.redevelop({ exposure: 2, tone: "neutral", background: "#000000", denoise: false, floor: false })
  assert.ok(again && again.stats.exposure.ev === 2 && again.samples === o.samples)
  await r.close()
})

test("encuadre: la caja ocupa justo la fracción pedida", () => {
  for (const aspect of [4 / 3, 1, 9 / 16])
    for (const [az, el] of [[0, 0], [35, 22], [0, 90]]) {
      const min: [number, number, number] = [-0.3, -0.2, 0], max: [number, number, number] = [0.5, 0.4, 1.1]
      const f = frameBox(min, max, az, el, 70, aspect, 0.8)
      const R = m4.rotationEuler(aimEuler(f.eye, f.aim))
      const { tanX, tanY } = lensTangents(70, aspect)
      let worst = 0
      for (let k = 0; k < 8; k++) {
        const p = [(k & 1 ? max[0] : min[0]) - f.eye[0], (k & 2 ? max[1] : min[1]) - f.eye[1], (k & 4 ? max[2] : min[2]) - f.eye[2]]
        const x = p[0] * R[0] + p[1] * R[1] + p[2] * R[2], y = p[0] * R[4] + p[1] * R[5] + p[2] * R[6], z = -(p[0] * R[8] + p[1] * R[9] + p[2] * R[10])
        assert.ok(z > 0)
        worst = Math.max(worst, Math.abs(x) / (z * tanX), Math.abs(y) / (z * tanY))
      }
      assert.ok(Math.abs(worst - 0.8) < 1e-9, `aspecto ${aspect}, vista ${az}/${el}: ${worst}`)
    }
})

test("la acción render devuelve la imagen, la guarda y la describe en números", async () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5] }] })
  const r = await k.render({ width: 96, samples: 4, threads: 0 })
  assert.equal(r.status, "done")
  assert.ok(r.png.length > 200 && r.png[1] === 0x50)
  assert.ok(r.file && existsSync(r.file) && r.file.includes("renders"))
  assert.deepEqual(r.info.size, [96, 72])
  assert.equal(r.info.samples.done, 4)
  assert.ok(r.info.objects.some((o: any) => o.id === "bola"))
  assert.ok(r.info.warnings.some((w: string) => /No hay luces/.test(w)))
  const again = await k.render({ reuse: true, exposure: 1 })
  assert.equal(again.info.exposure.ev, 1)
  await assert.rejects(() => k.render({ resolution: 512 }), (e: any) => /width/.test(e.details.hint))
  // `wait: true` no es un segundo: es «hasta que acabe»; y sin una sola muestra no se opina del encuadre
  const slow = { width: 420, samples: 14, threads: 1, denoise: false }
  assert.equal((await k.render({ ...slow, wait: true })).status, "done")
  const early = await k.render({ ...slow, samples: 4000, wait: false })
  assert.equal(early.status, "running")
  assert.ok(!(early.info.warnings ?? []).some((w: string) => /ocupa solo/.test(w)), `${early.info.warnings}`)
  await k.render({ job: early.job, cancel: true })
  await assert.rejects(() => k.render({ wait: "sí" }), (e: any) => e.code === "bad_params" && e.details.path === "wait")
  await assert.rejects(() => k.render({ file: "../fuera.png", samples: 1, width: 64, threads: 0 }), (e: any) => e.code === "bad_path")
})

test("lo que brilla sin tapar suma su luz al fondo: un velo encendido se ve igual sobre un color de fondo que sobre una pared de ese color", async () => {
  const pixel = async (wall: boolean): Promise<number[]> => {
    const k = fresh()
    try {
      const r = k.do({ ops: [{ op: "material.create", name: "destello", color: "#000000", roughness: 1, emissive: "#0f9dff", emissiveStrength: 2, opacity: 0.05 }, { op: "mesh.plane", name: "velo", size: [4, 4], rotate: [90, 0, 0], material: "destello" }, { op: "camera.create", name: "cam", at: [0, -3, 0], lookAt: [0, 0, 0], active: true }, { op: "scene.set", background: "#000000", exposure: 0, tone: "neutral", floor: "none" }, { op: "scene.environment", strength: 0 },
        ...(wall ? [{ op: "material.create", name: "negro", color: "#000000", roughness: 1 }, { op: "mesh.plane", name: "pared", size: [20, 20], at: [0, 1, 0], rotate: [90, 0, 0], material: "negro" }] : [])] } as any) as any
      assert.ok(r.ok, JSON.stringify(r.error))
      const o = await k.render({ width: 64, aspect: 1, samples: 256, denoise: false, device: "cpu", wait: true } as any) as any, i = readImage(o.png)
      const sum = [0, 0, 0]; for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) for (let c = 0; c < 3; c++) sum[c] += (i.data as Uint8Array)[(y * i.width + x) * i.channels + c] / 1024
      return sum
    } finally { await k.close() }
  }
  const [open, closed] = [await pixel(false), await pixel(true)]
  assert.ok(closed[2] > 40, `la pared se ve: ${closed}`); open.forEach((v, c) => assert.ok(Math.abs(v - closed[c]) < 5, `al aire ${open.map(Math.round)}, con pared ${closed.map(Math.round)}`))
})
