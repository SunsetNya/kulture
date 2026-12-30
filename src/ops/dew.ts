// Gotas de agua pegadas a algo: la condensación de un vaso frío, el rocío, una fruta recién lavada. Son agua de verdad (doblan lo que hay detrás y cogen su brillo): con un
// dibujo de relieve sobre el vidrio parecían motas de polvo.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, descendants, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { Probe } from "../query/probe.ts"
import { hashU32 } from "../tex/noise.ts"
import { LIQUID, liquidMaterial } from "./fluid.ts"

/** Gotas como mucho, y cuántos sitios se prueban por cada una. */
const MOST = 9000, TRIES = 5
/** Lo que se mete la gota en lo que la lleva, en partes de su radio: que no quede aire debajo. */
const INTO = 0.12
const rnd = (i: number, k: number, seed: number): number => (hashU32(i, k, seed) >>> 8) / 16777216

defineOp({
  name: "fluid.dew",
  label: "Gotas",
  summary: "Cubre algo de gotas de agua: la condensación de un vaso frío, el rocío de una hoja, una fruta recién lavada, un cristal con lluvia. Son gotas de verdad, de varios tamaños, repartidas al azar sin pisarse y un poco descolgadas; en un vaso con líquido salen por fuera y hasta donde llega lo frío. Repetirla las cambia. Van con su objeto si se mueve.",
  params: {
    on: S.ref("Lo que se moja: una malla o un grupo."),
    amount: S.num("Cuánta superficie tapan: 0.1 unas pocas, 0.35 un refresco recién servido, 0.6 empapado.", { default: 0.3, min: 0.01, max: 0.7 }),
    size: S.num("Lo que mide de lado a lado una gota grande, en metros. Las demás son menores.", { default: 0.0048, min: 2e-4, max: 0.05 }),
    below: S.num("Solo por debajo de esta altura del mundo, en metros. En un vaso con líquido, por defecto, un dedo por encima de él.", { optional: true }),
    material: S.mat("Otro material: por defecto, agua.", { optional: true }), seed: S.int("Otro reparto.", { default: 1, min: 0 }), name: S.str("Nombre.", { optional: true }),
  },
  examples: [{ on: "vaso", amount: 0.35 }, { on: "manzana", amount: 0.2, size: 0.005 }],
  run(tx, p) {
    const root = tx.obj(p.on), all = [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && o.mesh?.nf && isShown(tx.state, o)), old = all.filter((o) => o.tags.includes("dew"))
    const dry = all.filter((o) => !o.tags.includes(LIQUID)), wet = all.filter((o) => o.tags.includes(LIQUID) && !o.tags.includes("dew")), P: number[] = [], N: number[] = []
    if (!dry.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path: "on" })
    for (const o of dry) {
      const t = trianglesOf(evaluatedMesh(o), o.smooth ?? 30), W = worldMatrix(tx.state, o), flip = m4.det3(W) < 0, nm = m4.normalMatrix(W)
      for (let i = 0; i < t.positions.length; i += 9) for (const c of flip ? [0, 6, 3] : [0, 3, 6]) {
        P.push(...m4.point(W, [t.positions[i + c], t.positions[i + c + 1], t.positions[i + c + 2]]))
        const [x, y, z] = [t.normals[i + c], t.normals[i + c + 1], t.normals[i + c + 2]]
        N.push(...v3.norm([nm[0] * x + nm[4] * y + nm[8] * z, nm[1] * x + nm[5] * y + nm[9] * z, nm[2] * x + nm[6] * y + nm[10] * z]))
      }
    }
    // Lo frío llega un dedo por encima del líquido, y ahí se va perdiendo
    const pool = wet.length ? Math.max(...wet.map((o) => worldBox(tx.state, o).max[2])) : null, top = p.below ?? (pool === null ? Infinity : pool + 0.012), fade = p.below === undefined && pool !== null ? 0.02 : 1e-6
    const n = P.length / 9, sum = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) {
      const at = (k: number): Vec3 => [P[i * 9 + k], P[i * 9 + k + 1], P[i * 9 + k + 2]], low = Math.min(P[i * 9 + 2], P[i * 9 + 5], P[i * 9 + 8])
      sum[i + 1] = sum[i] + (low < top ? v3.len(v3.cross(v3.sub(at(3), at(0)), v3.sub(at(6), at(0)))) / 2 : 0)
    }
    if (!(sum[n] > 0)) throw new KultureError("no_effect", `"${root.id}" queda entero por encima de \`below\`.`, { path: "below" })
    // Lo de dentro de un vaso no se moja: desde ahí se ve la pared de enfrente o, desde el fondo, el propio líquido. Ni la base, que está apoyada
    const Q = [...P], M = [...N]
    for (const o of wet) { const t = trianglesOf(evaluatedMesh(o), 180), W = worldMatrix(tx.state, o); for (let i = 0; i < t.positions.length; i += 3) Q.push(...m4.point(W, [t.positions[i], t.positions[i + 1], t.positions[i + 2]])), M.push(0, 0, 1) }
    const probe = new Probe(Q, M), reach = Math.max(...[0, 1, 2].map((c) => { let a = Infinity, b = -Infinity; for (let i = c; i < P.length; i += 3) (a = Math.min(a, P[i])), (b = Math.max(b, P[i])); return b - a })), hollow = wet.length > 0
    const big = p.size / 2, cell = 2.2 * big, grid = new Map<string, number[]>(), drops: { at: Vec3; n: Vec3; r: number }[] = [], key = (q: Vec3): string => q.map((v) => Math.floor(v / cell)).join()
    let covered = 0, outside = 0, tried = 0
    const want = (): number => p.amount * sum[n] * (tried ? outside / tried : 1), most = MOST * TRIES
    for (let i = 0; i < most && drops.length < MOST; i++) {
      const u = rnd(i, 1, p.seed) * sum[n]
      let lo = 0, hi = n
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sum[mid] <= u) lo = mid; else hi = mid }
      let a = rnd(i, 2, p.seed), b = rnd(i, 3, p.seed)
      if (a + b > 1) (a = 1 - a), (b = 1 - b)
      const mix = (A: number[]): Vec3 => [0, 1, 2].map((c) => A[lo * 9 + c] * (1 - a - b) + A[lo * 9 + 3 + c] * a + A[lo * 9 + 6 + c] * b) as Vec3, at = mix(P), nn = v3.norm(mix(N))
      tried++
      if (hollow && (nn[2] < -0.8 || probe.cast(v3.add(at, v3.scale(nn, 1e-4 * reach + 1e-5)), nn, 2 * reach))) continue
      outside++
      if (i > 200 && covered >= want()) break
      // Donde se acaba lo frío, cada vez menos y más pequeñas
      const cold = Math.min(1, Math.max(0, (top - at[2]) / fade))
      if (rnd(i, 4, p.seed) > cold) continue
      // Muchas pequeñas y unas pocas grandes: las grandes, las primeras, que son las que mandan
      const early = Math.min(1, covered / Math.max(1e-12, 0.7 * want())), r = big * Math.max(0.14, (1 - 0.68 * early) * (0.4 + 0.6 * rnd(i, 5, p.seed) ** 2) * (0.5 + 0.5 * cold))
      const c = at.map((v) => Math.floor(v / cell))
      let free = true
      for (let x = -1; x <= 1 && free; x++) for (let y = -1; y <= 1 && free; y++) for (let z = -1; z <= 1 && free; z++) for (const j of grid.get(`${c[0] + x},${c[1] + y},${c[2] + z}`) ?? []) if (v3.dist(drops[j].at, at) < 1.08 * (drops[j].r + r)) { free = false; break }
      if (!free) continue
      const k = key(at)
      grid.set(k, [...(grid.get(k) ?? []), drops.length])
      drops.push({ at, n: nn, r })
      covered += Math.PI * r * r
    }
    if (!drops.length) throw new KultureError("no_effect", `En "${root.id}" no cabe ninguna gota de ese tamaño.`, { path: "size" })
    const V: number[] = [], start = [0], F: number[] = []
    for (const [i, { at, n: up, r }] of drops.entries()) {
      // Una gota es un casquete: más alta cuanto más pequeña, y la que pesa se descuelga
      const heavy = Math.min(1, r / 0.0016), rings = r > 0.5 * big ? 5 : 3, sides = r > 0.5 * big ? 14 : 9, tall = r * (0.72 - 0.2 * heavy), down = v3.sub([0, 0, -1], v3.scale(up, -up[2])), steep = v3.len(down), d = steep > 0.05 ? v3.scale(down, 1 / steep) : v3.norm(v3.cross(up, Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e = v3.cross(up, d), base = V.length / 3
      const phase = 6.283 * rnd(i, 6, p.seed), wob = 0.05 + 0.09 * rnd(i, 7, p.seed) * heavy
      for (let k = 0; k <= rings; k++) {
        const w = (k / rings) * (Math.PI / 2), out = Math.cos(w), high = Math.sin(w)
        for (let s = 0; s < (k === rings ? 1 : sides); s++) {
          const t = (s / sides) * 2 * Math.PI, R = r * (1 + wob * Math.sin(2 * t + phase) + 0.5 * wob * Math.sin(3 * t + 2 * phase)) * out, sag = 0.28 * heavy * steep * r * high * (1 - 0.4 * high)
          const x = R * Math.cos(t) * (1 + 0.16 * heavy * steep) + sag, y = R * Math.sin(t), z = tall * high - INTO * r * (k === 0 ? 1 : 0)
          for (let c = 0; c < 3; c++) V.push(at[c] + d[c] * x + e[c] * y + up[c] * z)
        }
      }
      for (let k = 0; k < rings; k++) for (let s = 0; s < sides; s++) {
        const a = base + k * sides + s, b = base + k * sides + ((s + 1) % sides)
        if (k === rings - 1) F.push(a, b, base + rings * sides)
        else F.push(a, b, b + sides, a + sides)
        start.push(F.length)
      }
      for (let s = sides - 1; s >= 0; s--) F.push(base + s)
      start.push(F.length)
    }
    const nf = start.length - 1, from: Vec3 = [0, 1, 2].map((c) => drops.reduce((s, q) => s + q.at[c], 0) / drops.length) as Vec3, mesh = new PolyMesh(V.map((v, i) => v - from[i % 3]), start, F, new Array(nf).fill(0), new Array(nf).fill(0), [""])
    const material = p.material ?? liquidMaterial(tx, "water"), again = old[0]
    if (again) runOp(tx, tx.state, { op: "object.delete", target: old.map((o) => o.id) }, "las gotas de antes", new Set())
    const o: Obj = tx.add({ name: p.name ?? again?.name ?? "gotas", mesh, t: from, materials: [tx.material(material).id], smooth: 180, tags: [LIQUID, "dew"] })
    runOp(tx, tx.state, { op: "object.parent", target: o.id, parent: root.id }, "van con lo que mojan", new Set())
    tx.focus(o.id)
    const got = covered / Math.max(1e-12, (sum[n] * outside) / Math.max(1, tried))
    if (got < 0.6 * p.amount) tx.warnings.push(`Han cabido ${drops.length} gotas y tapan un ${Math.round(100 * got)} %: con \`size\` mayor cubren más.`)
    return { id: o.id, on: root.id, drops: drops.length, covers: `${Math.round(100 * got)} %`, ...(Number.isFinite(top) ? { below: r3(top) } : {}) }
  },
})
