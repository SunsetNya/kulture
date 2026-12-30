import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { meshClay } from "../src/clay/mesher.ts"
import { atLeast, compileClay, evalClay, evalNear, nearby, normalizePart } from "../src/clay/sdf.ts"
import { sculptStroke, sculptGrab } from "../src/mesh/sculpt.ts"
import { quadSphere } from "../src/mesh/primitives.ts"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { v3 } from "../src/math/vec.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const P = (o: Record<string, unknown>) => normalizePart(o, "p")
function assertClosed(m: PolyMesh, name: string) {
  for (const [, faces] of m.edges()) assert.equal(faces.length, 2, `${name}: arista con ${faces.length} caras`)
  assert.ok(m.volume() > 0, `${name}: volumen ${m.volume()}`)
}

test("una esfera de arcilla sale cerrada y con su volumen", () => {
  const m = meshClay({ resolution: 64, blend: 0, mirror: null, parts: [P({ name: "bola", shape: "sphere", at: [0, 0, 0], radius: 0.5 })] })
  assertClosed(m, "esfera")
  assert.ok(Math.abs(m.volume() - (4 / 3) * Math.PI * 0.125) < 0.004)
  assert.ok(m.FO.every((o, i) => i === 0 || o - m.FO[i - 1] === 4), "todo quads")
})

test("todas las formas de arcilla generan mallas cerradas", () => {
  const shapes = [
    { name: "a", shape: "ellipsoid", at: [0, 0, 0], radii: [0.3, 0.2, 0.5], rotate: [20, 30, 0] },
    { name: "a", shape: "capsule", from: [0, 0, 0], to: [0.3, 0.1, 0.6], radius: 0.15, radius2: 0.05 },
    { name: "a", shape: "capsule", from: [0, 0, 0], to: [0, 0, 0.5], radius: 0.12, radius2: 0 },
    { name: "a", shape: "box", at: [0, 0, 0], size: [0.6, 0.4, 0.3], round: 0.05, rotate: [0, 0, 30] },
    { name: "a", shape: "cylinder", from: [0, 0, 0], to: [0, 0.2, 0.5], radius: 0.15, round: 0.03 },
    { name: "a", shape: "torus", at: [0, 0, 0], radius: 0.4, tube: 0.12, rotate: [45, 0, 0] },
  ]
  for (const s of shapes) assertClosed(meshClay({ resolution: 56, blend: 0, mirror: null, parts: [P(s)] }), s.shape)
})

test("la fusión une piezas, restar quita volumen y la simetría refleja", () => {
  const a = P({ name: "a", shape: "sphere", at: [0, 0, 0], radius: 0.3 }), b = P({ name: "b", shape: "sphere", at: [0.35, 0, 0], radius: 0.3 })
  const hard = meshClay({ resolution: 72, blend: 0, mirror: null, parts: [a, b] })
  const soft = meshClay({ resolution: 72, blend: 0.15, mirror: null, parts: [a, b] })
  assertClosed(hard, "unión")
  assertClosed(soft, "unión suave")
  assert.ok(soft.volume() > hard.volume(), "la fusión rellena la unión")
  const cut = meshClay({ resolution: 72, blend: 0, mirror: null, parts: [a, { ...b, mode: "subtract" }] })
  assertClosed(cut, "resta")
  assert.ok(cut.volume() < hard.volume() * 0.6)
  assert.ok(cut.regionCounts().b > 0, "la cara excavada lleva el nombre de la pieza que resta")
  const mir = meshClay({ resolution: 72, blend: 0.05, mirror: 0, parts: [a, P({ name: "brazo", shape: "capsule", from: [0.2, 0, 0], to: [0.6, 0, 0.2], radius: 0.08 })] })
  assertClosed(mir, "simetría")
  const box = mir.bbox()
  assert.ok(Math.abs(box.min[0] + box.max[0]) < 0.02, "caja simétrica en X")
  assert.ok(mir.regionCounts()["brazo.mirror"] > 0)
})

test("las puntas más finas que la rejilla no dejan aristas no válidas", () => {
  // Una oreja y un cuerno que acaban en punta: a baja resolución la punta es más fina que una celda
  const parts = [
    P({ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.78], radii: [0.115, 0.14, 0.125] }),
    P({ name: "oreja", shape: "capsule", from: [0.11, 0.02, 1.8], to: [0.2, 0.06, 1.88], radius: 0.03, radius2: 0 }),
    P({ name: "cuerno", shape: "capsule", from: [0.07, 0, 1.88], to: [0.09, 0.33, 2.04], radius: 0.03, radius2: 0 }),
    P({ name: "boca", shape: "box", at: [0, -0.1, 1.72], size: [0.12, 0.16, 0.008], mode: "subtract", blend: 0.004 }),
  ]
  for (const resolution of [40, 64, 96, 128]) assertClosed(meshClay({ resolution, blend: 0.03, mirror: 0, parts }), `resolución ${resolution}`)
})

test("las operaciones de arcilla crean, modelan y hornean", () => {
  const k = fresh()
  const r = k.do({ ops: [
    { op: "clay.create", name: "bicho", resolution: 48, mirror: "x", parts: [{ name: "cuerpo", shape: "ellipsoid", at: [0, 0, 0.5], radii: [0.3, 0.2, 0.25] }] },
    { op: "clay.add", target: "bicho", parts: [{ name: "pata", shape: "capsule", from: [0.2, 0, 0.4], to: [0.3, 0, 0], radius: 0.06 }] },
    { op: "clay.update", target: "bicho", part: "cuerpo", move: [0, 0, 0.05] },
  ] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const info = k.ask({ what: "object", id: "bicho" }) as any
  assert.equal(info.clay.parts.length, 2)
  assert.equal(info.clay.mirror, "x")
  assert.equal(info.health.closed, true)
  assert.deepEqual(info.clay.parts[0].at, [0, 0, 0.55])
  // Mientras es arcilla no se edita la malla a mano
  const locked = k.do({ ops: [{ op: "mesh.subdivide", target: "bicho" }] })
  assert.equal((locked.error as any).code, "clay_locked")
  const sculptLocked = k.do({ ops: [{ op: "sculpt.grab", target: "bicho", from: [0, 0, 0.8], to: [0, 0, 0.9], radius: 0.1 }] })
  assert.equal((sculptLocked.error as any).code, "clay_locked")
  // Los errores de pieza enseñan qué falta
  const bad = k.do({ ops: [{ op: "clay.add", target: "bicho", parts: [{ name: "x", shape: "capsule", from: [0, 0, 0] }] }] })
  assert.match((bad.error as any).message, /le falta `to`/)
  const typo = k.do({ ops: [{ op: "clay.update", target: "bicho", part: "cuerpoo", move: [0, 0, 1] }] })
  assert.match((typo.error as any).hint, /cuerpo/)
  // Hornear la deja como malla con una región por pieza
  const baked = k.do({ ops: [{ op: "clay.bake", target: "bicho", resolution: 64 }, { op: "mesh.region", target: "bicho", faces: "pata*", name: "patas" }] })
  assert.equal(baked.ok, true, JSON.stringify(baked.error))
  assert.deepEqual((baked.results![0] as any).regions.sort(), ["cuerpo", "pata", "pata.mirror"])
  assert.equal((k.ask({ what: "object", id: "bicho" }) as any).clay, undefined)
})

test("guardar y abrir conserva la arcilla", () => {
  const k = fresh()
  k.do({ ops: [{ op: "clay.create", name: "bola", resolution: 32, parts: [{ name: "a", shape: "sphere", at: [0, 0, 0], radius: 0.2 }] }] })
  k.io({ action: "save", file: "arcilla.kulture.json" })
  k.io({ action: "new" })
  k.io({ action: "open", file: "arcilla.kulture.json" })
  const r = k.do({ ops: [{ op: "clay.update", target: "bola", part: "a", set: { radius: 0.3 } }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.ok(Math.abs((r.objects![0] as any).size[0] - 0.6) < 0.03)
})

test("los trazos de escultura mueven solo lo que toca el pincel", () => {
  const base = quadSphere(0.5, 24)
  const draw = sculptStroke(base, { kind: "draw", path: [[0, 0, 0.5]], radius: 0.15, strength: 0.05, falloff: "smooth", mirror: null, snap: true })
  assert.ok(draw.touched > 20 && draw.touched < base.nv / 4)
  assert.ok(Math.abs(draw.maxMove - 0.05) < 0.004, `el centro sube 5 cm (subió ${draw.maxMove})`)
  assert.ok(draw.mesh.bbox().max[2] > 0.54)
  assert.ok(Math.abs(draw.mesh.bbox().min[2] + 0.5) < 1e-9, "el otro lado no se mueve")
  assertClosed(draw.mesh, "draw")
  // Un trazo largo: la altura en el centro del trazo es la fuerza pedida, no la suma de los toques
  const line = sculptStroke(base, { kind: "draw", path: [[-0.2, 0, 0.46], [0.2, 0, 0.46]], radius: 0.08, strength: 0.03, falloff: "smooth", mirror: null, snap: true })
  assert.ok(line.dabs > 5)
  assert.ok(line.maxMove > 0.02 && line.maxMove < 0.045, `altura ${line.maxMove}`)
  // La simetría repite el trazo al otro lado
  const sym = sculptStroke(base, { kind: "inflate", path: [[0.4, 0, 0.3]], radius: 0.1, strength: 0.03, falloff: "smooth", mirror: 0, snap: true })
  const b = sym.mesh.bbox()
  assert.ok(Math.abs(b.min[0] + b.max[0]) < 1e-6)
})

test("suavizar quita el ruido y agarrar estira la zona", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "roca", radius: 0.5, kind: "quad", segments: 20 }, { op: "mesh.deform", target: "roca", kind: "noise", amount: 0.04, scale: 0.08, seed: 2 }] })
  const before = (k.ask({ what: "health", object: "roca" }) as any).health.roca.area
  const r = k.do({ ops: [{ op: "sculpt.stroke", target: "roca", kind: "smooth", path: [[0, 0, 0.5], [0.3, 0, 0.4], [0.5, 0, 0]], radius: 0.3, strength: 1 }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.ok((k.ask({ what: "health", object: "roca" }) as any).health.roca.area < before)
  const g = k.do({ ops: [{ op: "sculpt.grab", target: "roca", from: [0, -0.5, 0], to: [0, -0.8, 0], radius: 0.2 }] })
  assert.equal(g.ok, true, JSON.stringify(g.error))
  assert.ok((g.objects![0] as any).min[1] < -0.7)
  const far = k.do({ ops: [{ op: "sculpt.stroke", target: "roca", path: [[3, 3, 3]], radius: 0.05, strength: 0.01, snap: false }] })
  assert.equal((far.error as any).code, "no_effect")
  assert.match((far.error as any).hint, /más cercano/)
  const grab = sculptGrab(quadSphere(0.5, 12), { from: [0.5, 0, 0], to: [0.8, 0, 0], radius: 0.2, strength: 1, falloff: "smooth", mirror: 0 })
  const bb = grab.mesh.bbox()
  assert.ok(Math.abs(bb.max[0] - 0.8) < 0.02 && Math.abs(bb.min[0] + 0.8) < 0.02)
})

test("la arcilla llega a medio milímetro sin guardar la rejilla entera, y cierra igual que de gordo", () => {
  const parts = [P({ name: "bola", shape: "sphere", at: [0, 0, 0], radius: 0.12 }), P({ name: "hoyo", shape: "sphere", at: [0, -0.12, 0], radius: 0.01, mode: "subtract" }), P({ name: "pelo", shape: "capsule", from: [0.1, 0, 0], to: [0.16, 0, 0.02], radius: 0.002 })]
  const m = meshClay({ resolution: 400, blend: 0.004, mirror: null, parts })
  assertClosed(m, "fina")
  assert.ok(m.nf > 250_000, `${m.nf} caras`)
  // Lo que hay de verdad en cada punto: la esfera, a su radio
  let worst = 0
  for (let v = 0; v < m.nv; v++) { const [x, y, z] = m.vert(v), r = Math.hypot(x, y, z); if (y > -0.09 && x < 0.08) worst = Math.max(worst, Math.abs(r - 0.12)) }
  assert.ok(worst < 2e-5, `se aparta ${worst}`)
})

test("varias piezas que se funden mucho no dejan escalones entre un bloque y otro", () => {
  // Las normales de dos caras vecinas, en una forma lisa y fina, casi no cambian
  const m = meshClay({ resolution: 260, blend: 0.02, mirror: "x", parts: [P({ name: "a", shape: "ellipsoid", at: [0, 0, 0], radii: [0.075, 0.09, 0.075] }), P({ name: "b", shape: "ellipsoid", at: [0, -0.045, -0.06], radii: [0.058, 0.046, 0.058], blend: 0.03 }), P({ name: "c", shape: "ellipsoid", at: [0.036, -0.06, -0.08], radii: [0.021, 0.022, 0.027], blend: 0.022 }), P({ name: "d", shape: "capsule", from: [0.0, 0.026, -0.08], to: [0, 0.04, -0.2], radius: 0.05, blend: 0.03 })] })
  const h = 0.32 / 260, normal = (f: number): number[] => { const [a, b, c, d] = m.face(f).map((v) => m.vert(v)), u = [0, 1, 2].map((i) => c[i] - a[i]), w = [0, 1, 2].map((i) => d[i] - b[i]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1; return n.map((v) => v / l) }
  const seen = new Map<string, number[]>()
  let worst = 0
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f), n = normal(f)
    if (Math.hypot(...[0, 1, 2].map((i) => m.vert(v[2])[i] - m.vert(v[0])[i])) < 0.6 * h) continue
    for (let c = 0; c < 4; c++) { const a = v[c], b = v[(c + 1) % 4], key = a < b ? `${a}|${b}` : `${b}|${a}`, o = seen.get(key); if (o) worst = Math.max(worst, 1 - (o[0] * n[0] + o[1] * n[1] + o[2] * n[2])); else seen.set(key, n) }
  }
  assert.ok(worst < 0.03, `dos caras vecinas se tuercen ${worst}`)
})

test("el orden de las piezas manda: lo que se añade después de un hoyo queda dentro de él", () => {
  const m = meshClay({ resolution: 90, blend: 0, mirror: null, parts: [P({ name: "bola", shape: "sphere", at: [0, 0, 0], radius: 0.1 }), P({ name: "hoyo", shape: "sphere", at: [0, 0, 0.1], radius: 0.05, mode: "subtract" }), P({ name: "canica", shape: "sphere", at: [0, 0, 0.07], radius: 0.015 })] })
  let hole = 0, marble = 0
  for (let v = 0; v < m.nv; v++) { const [x, y, z] = m.vert(v); if (Math.abs(Math.hypot(x, y, z - 0.1) - 0.05) < 1e-3 && z < 0.08) hole++; if (Math.abs(Math.hypot(x, y, z - 0.07) - 0.015) < 1e-3) marble++ }
  assert.ok(hole > 100 && marble > 100, `hoyo ${hole}, canica ${marble}`)
})

test("una pieza que recorta se lleva también lo que está lejos de ella", () => {
  const bar = P({ name: "barra", shape: "capsule", from: [0, 0, 0], to: [1, 0, 0], radius: 0.05 }), box = P({ name: "caja", shape: "box", at: [0, 0, 0], size: 0.4 }), cut = (p: ReturnType<typeof P>) => ({ ...p, mode: "intersect" as const })
  const clay = (parts: ReturnType<typeof P>[], extra = {}) => meshClay({ resolution: 80, blend: 0, mirror: null, parts, ...extra })
  const span = (m: PolyMesh, a = 0) => { const v = Array.from({ length: m.nv }, (_, i) => m.P[i * 3 + a]); return [Math.min(...v), Math.max(...v)] }
  const near = (got: number[], want: number[], what: string) => got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 0.006, `${what}: ${got} en vez de ${want}`))
  // La barra mide 1 m y la caja solo deja sus primeros 25 cm, vaya quien vaya delante
  const volume = Math.PI * 0.05 ** 2 * 0.2 + (2 / 3) * Math.PI * 0.05 ** 3
  for (const [what, parts] of [["recorta la caja", [bar, cut(box)]], ["recorta la barra", [box, cut(bar)]]] as const) {
    const m = clay([...parts])
    assertClosed(m, what)
    near(span(m), [-0.05, 0.2], what)
    assert.ok(m.nf > 1000, `${what}: el detalle se gasta en lo que queda, no en lo recortado (${m.nf} caras)`)
    assert.ok(Math.abs(m.volume() / volume - 1) < 0.03, `${what}: ${m.volume()} en vez de ${volume}`)
  }
  // Lo que se añade después del recorte se queda, aunque esté lejos
  const late = P({ name: "bola", shape: "sphere", at: [0.8, 0, 0], radius: 0.1 })
  near(span(clay([bar, cut(box), late])), [-0.05, 0.9], "con una bola añadida después")
  // En espejo, cada lado se recorta con su copia
  const wide = P({ name: "barra", shape: "capsule", from: [-0.6, 0, 0], to: [0.6, 0, 0], radius: 0.05 }), side = P({ name: "lado", shape: "box", at: [0.5, 0, 0], size: 0.2 })
  const both = clay([wide, cut(side)], { mirror: 0, resolution: 220 })
  assertClosed(both, "en espejo")
  near(span(both), [-0.6, 0.6], "en espejo")
  assert.ok(Math.abs(both.volume() / (2 * Math.PI * 0.05 ** 2 * 0.2) - 1) < 0.03, `en espejo: ${both.volume()}`)
  // Y si no queda nada, se dice
  const k = fresh(), r = k.do({ ops: [{ op: "clay.create", name: "nada", blend: 0, parts: [{ name: "a", shape: "sphere", at: [0, 0, 0], radius: 0.1 }, { name: "b", shape: "sphere", at: [1, 0, 0], radius: 0.1, mode: "intersect" }] }] }) as { ok: boolean; warnings?: string[] }
  assert.ok(r.ok && r.warnings?.some((w) => w.includes("b")), JSON.stringify(r))
})

test("un miembro de arcilla mide lo que se le dice en cada punto, por delante y por detrás", () => {
  const limb = (o: Record<string, unknown>, resolution = 120) => meshClay({ resolution, blend: 0, mirror: null, parts: [P({ name: "m", shape: "limb", ...o })] })
  // Recto: media elipse por delante y otra por detrás, con sus puntas
  const m = limb({ path: [[0, 0, 0], [0.2, 0, 0], [0.5, 0, 0]], radius: 0.05, front: 0.03, back: 0.06, facing: [0, 0, 1], ends: [0.02, 0.04] }), box = m.bbox()
  assertClosed(m, "recto")
  for (const [got, want] of [[box.min, [-0.02, -0.05, -0.06]], [box.max, [0.54, 0.05, 0.03]]] as const) got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.0015, `${got} en vez de ${want}`))
  const area = Math.PI * 0.05 * 0.045, volume = area * 0.5 + (2 / 3) * area * 0.06
  assert.ok(Math.abs(m.volume() / volume - 1) < 0.01, `volumen ${m.volume()} en vez de ${volume}`)
  // Doblado en ángulo recto: el ancho y el grueso son los pedidos en cada punto, medidos en su sección
  const path = [[0, 0, 0], [0.2, 0, 0], [0.3, 0, -0.1], [0.3, 0, -0.3]], w = [0.03, 0.05, 0.04, 0.02], bent = limb({ path, radius: w, front: [0.03, 0.04, 0.05, 0.02], back: [0.03, 0.045, 0.03, 0.02], facing: [[0, 0, 1], [0, 0, 1], [1, 0, 0], [1, 0, 0]] }, 200)
  assertClosed(bent, "doblado")
  const reach = (from: number[], dir: number[]) => { let far = 0; for (let v = 0; v < bent.nv; v++) { const q = bent.vert(v).map((x, i) => x - from[i]), a = q[0] * dir[0] + q[1] * dir[1] + q[2] * dir[2], off = Math.hypot(...q.map((x, i) => x - a * dir[i])); if (off < 0.003 && a > far) far = a } return far }
  assert.ok(Math.abs(reach([0.2, 0, 0], [0, 1, 0]) - 0.05) < 0.0015 && Math.abs(reach([0.3, 0, -0.1], [0, 1, 0]) - 0.04) < 0.0015, "a los lados")
  assert.ok(Math.abs(reach([0, 0, 0], [0, 0, 1]) - 0.03) < 0.0015 && Math.abs(reach([0.3, 0, -0.3], [1, 0, 0]) - 0.02) < 0.0015, "hacia donde mira")
  // Con `square` llena más su caja
  const round = limb({ path: [[0, 0, 0], [0.3, 0, 0]], radius: 0.05, facing: [0, 0, 1] }).volume(), square = limb({ path: [[0, 0, 0], [0.3, 0, 0]], radius: 0.05, facing: [0, 0, 1], square: 0.8 }).volume()
  assert.ok(square > round * 1.15 && square < (round * 4) / Math.PI, `${round} redondo y ${square} cuadrado`)
  // En espejo, cada lado mira a su sitio
  const both = meshClay({ resolution: 160, blend: 0, mirror: 0, parts: [P({ name: "m", shape: "limb", path: [[0.2, 0, 0], [0.2, 0, 0.4]], radius: 0.05, front: 0.1, back: 0.03, facing: [1, 0, 0] })] }), wide = both.bbox()
  assert.ok(Math.abs(wide.max[0] - 0.3) < 0.003 && Math.abs(wide.min[0] + 0.3) < 0.003 && both.regionCounts()["m.mirror"] > 0, `${wide.min} ${wide.max}`)
  // Y los errores dicen qué falta
  assert.throws(() => P({ name: "m", shape: "limb", path: [[0, 0, 0], [1, 0, 0]], radius: [0.1, 0.1, 0.1] }), /3 medidas y el camino 2/)
})

test("un grupo se funde por dentro, y con lo demás solo donde nace", () => {
  // Una palma y dos dedos paralelos a 3 mm: se unen a ella con suavidad, y entre ellos no
  const palm = P({ name: "palma", shape: "box", at: [0, 0, 0], size: [0.04, 0.05, 0.02], round: 0.005 }), finger = (name: string, y: number, extra = {}) => P({ name, shape: "group", ...extra, parts: [{ name: "a", shape: "capsule", from: [0.015, y, 0], to: [0.05, y, 0], radius: 0.008 }, { name: "b", shape: "capsule", from: [0.05, y, 0], to: [0.09, y, 0], radius: 0.007, blend: 0.004 }] })
  const clay = (parts: ReturnType<typeof P>[]) => meshClay({ resolution: 200, blend: 0.008, mirror: null, parts })
  const joint = (y: number) => ({ blend: 0, joint: { at: [0.018, y, 0], radius: 0.02, blend: 0.008 } })
  const apart = clay([palm, finger("uno", -0.0085, joint(-0.0085)), finger("dos", 0.0085, joint(0.0085))]), glued = clay([palm, finger("uno", -0.0085), finger("dos", 0.0085)]), hard = clay([palm, finger("uno", -0.0085, { blend: 0 }), finger("dos", 0.0085, { blend: 0 })])
  for (const [m, name] of [[apart, "con joint"], [glued, "sin él"], [hard, "sin fundir"]] as const) assertClosed(m, name)
  // En medio de los dos dedos, lejos de la palma: aire en uno, carne en el otro
  const inside = (m: PolyMesh, p: number[]) => { let best = Infinity; for (let v = 0; v < m.nv; v++) best = Math.min(best, Math.hypot(...m.vert(v).map((x, i) => x - p[i]))); return best }
  assert.ok(Math.abs(inside(apart, [0.07, 0, 0]) - 0.0015) < 0.0004, `entre los dedos hay ${inside(apart, [0.07, 0, 0])}`)
  const span = (m: PolyMesh, x: number) => { let far = 0; for (let v = 0; v < m.nv; v++) { const q = m.vert(v); if (Math.abs(q[0] - x) < 0.0006 && Math.abs(q[1]) < 0.0012) far = Math.max(far, Math.abs(q[2])) } return far }
  assert.ok(span(apart, 0.06) === 0 && span(glued, 0.06) > 0.001, `con joint ${span(apart, 0.06)}, sin él ${span(glued, 0.06)}`)
  // Junto a la palma sí se han fundido
  assert.ok(apart.volume() > hard.volume() * 1.004, `${apart.volume()} fundido, ${hard.volume()} sin fundir`)
  assert.deepEqual(Object.keys(apart.regionCounts()).sort(), ["dos", "palma", "uno"])
  // Un grupo que resta quita lo que daría él solo, y en espejo se lleva sus piezas al otro lado
  const slab = P({ name: "losa", shape: "box", at: [0, 0, 0], size: [0.2, 0.1, 0.04] }), hole = P({ name: "hueco", shape: "group", mode: "subtract", blend: 0, parts: [{ name: "a", shape: "box", at: [0.06, 0, 0], size: [0.04, 0.04, 0.1] }, { name: "b", shape: "box", at: [0.06, 0, 0], size: [0.02, 0.02, 0.2], mode: "subtract", blend: 0 }] })
  const cut = meshClay({ resolution: 200, blend: 0, mirror: 0, parts: [slab, hole] }), want = 0.2 * 0.1 * 0.04 - 2 * 0.04 * (0.04 ** 2 - 0.02 ** 2)
  assertClosed(cut, "hueco")
  assert.ok(Math.abs(cut.volume() / want - 1) < 0.01, `${cut.volume()} en vez de ${want}`)
  // Mover el grupo mueve lo de dentro, y también dónde nace
  const k = fresh(); k.do({ ops: [{ op: "clay.create", name: "mano", blend: 0.004, resolution: 60, parts: [palm, finger("uno", 0, joint(0))] }] })
  assert.ok(k.do({ ops: [{ op: "clay.update", target: "mano", part: "uno", move: [0, 0.01, 0] }] }).ok)
  const uno = (k.ask({ what: "object", id: "mano" }) as any).clay.parts[1]
  assert.deepEqual([uno.parts[0].from, uno.joint.at], [[0.015, 0.01, 0], [0.018, 0.01, 0]])
})

test("la punta de un miembro que se afina sigue su inclinación, sin surco donde empieza", () => {
  // Como la última falange de un dedo: se estrecha deprisa y acaba en una punta redonda
  const m = meshClay({ resolution: 260, blend: 0, mirror: null, parts: [P({ name: "m", shape: "limb", path: [[0, 0, 0], [0.02, 0, 0], [0.026, 0, 0], [0.03, 0, 0]], radius: [0.008, 0.0078, 0.007, 0.0054], ends: 0.0035 })] })
  assertClosed(m, "punta")
  // El radio en cada altura: cuesta abajo, y cada vez más deprisa (por fuera, todo convexo)
  const at = (x: number) => { let sum = 0, n = 0; for (let v = 0; v < m.nv; v++) { const q = m.vert(v); if (Math.abs(q[0] - x) < 0.00012) (sum += Math.hypot(q[1], q[2])), n++ } return sum / n }
  const r = [...Array(12)].map((_, i) => at(0.0262 + i * 0.0005)), fall = r.slice(1).map((x, i) => r[i] - x)
  for (let i = 1; i < fall.length; i++) assert.ok(fall[i] > fall[i - 1] - 0.00006, `en ${(26.2 + i * 0.5).toFixed(1)} mm deja de cerrarse: ${fall.map((x) => (x * 1000).toFixed(2))}`)
  assert.ok(m.bbox().max[0] > 0.0325 && m.bbox().max[0] < 0.0337, `acaba en ${m.bbox().max[0]}`)
})

test("la arcilla sigue la superficie: un miembro muy gordo y muy doblado tampoco deja agujeros", () => {
  // Con radios como lo que se dobla, la distancia salta de un tramo a otro y lo que parecía lejos no lo estaba. Antes, la mitad de estos quedaban abiertos
  let s = 7
  const R = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  for (let c = 0; c < 14; c++) {
    const n = 3 + Math.floor(R() * 5), path = [[0, 0, 0]]
    let d = [1, 0, 0]
    for (let i = 1; i < n; i++) { d = d.map((x) => x + (R() - 0.5) * 1.6); const l = Math.hypot(...d); path.push(path[i - 1].map((x, a) => x + (d[a] / l) * (0.01 + R() * 0.03))) }
    const r = () => path.map(() => 0.004 + R() * 0.024), part = P({ name: "m", shape: "limb", path, radius: r(), front: r(), back: r(), facing: [0, 0, 1], square: path.map(() => R() * 0.6) })
    const m = meshClay({ resolution: 60 + Math.floor(R() * 70), blend: 0, mirror: null, parts: [part] })
    let holes = 0
    for (const [, f] of m.edges()) if (f.length % 2) holes++
    assert.equal(holes, 0, `el ${c}: ${holes} aristas sueltas`)
  }
})

test("lo que se estrecha a un rincón mide allí lo mismo que la pieza entera", () => {
  // Un miembro que vuelve sobre sí mismo: junto a un tramo pasa otro, y hay que acordarse de los dos
  const hook = P({ name: "m", shape: "limb", path: [[0, 0, 0], [0.05, 0, 0], [0.07, 0, 0.012], [0.05, 0, 0.026], [0, 0, 0.026]], radius: [0.006, 0.007, 0.008, 0.007, 0.005], front: 0.005, back: 0.009, facing: [0, -1, 0] }), group = P({ name: "g", shape: "group", parts: [hook, { name: "b", shape: "sphere", at: [0.02, 0, 0.013], radius: 0.004, mode: "subtract", blend: 0.002 }] })
  let s = 3
  const R = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  for (const part of compileClay({ parts: [hook, group], resolution: 50, blend: 0.003, mirror: null }))
    for (let c = 0; c < 300; c++) {
      const p = [R() * 0.09 - 0.01, R() * 0.04 - 0.02, R() * 0.05 - 0.012], half = 0.002 + R() * 0.012, near = part.narrow!(p[0], p[1], p[2], half)
      for (let i = 0; i < 6; i++) { const l = half * Math.cbrt(R()), a = R() * 6.28, z = R() * 2 - 1, r = Math.sqrt(1 - z * z), q = [p[0] + l * r * Math.cos(a), p[1] + l * r * Math.sin(a), p[2] + l * z] as const, want = part.eval(...q), got = near.eval(...q); assert.ok(Math.abs(got - want) < 1e-9 || (part.name === "g" && want > 0.02), `${part.name} en ${q}: ${got} en vez de ${want}`) }
    }
})

test("los atajos de la arcilla miden lo mismo que la arcilla entera, también con piezas planas y grupos", () => {
  // Lo que se da por lejos cerca de un punto no puede cambiar nada allí: ni una aleta fina, ni un miembro plano, ni lo que hay dentro de un grupo que se funde mucho
  let s = 11, wrong = 0, worst = 0, n = 0
  const R = () => ((s = (s * 48271) % 2147483647) / 2147483647), u = (a: number, b: number) => a + (b - a) * R(), v = (m: number): [number, number, number] => [u(-m, m), u(-m, m), u(-m, m)]
  const make = (name: string, kind: number): Record<string, unknown> => {
    const more = { name, mode: name === "a" || R() < 0.7 ? "add" : "subtract", ...(R() < 0.3 ? { joint: { at: v(0.1), radius: u(0.03, 0.1), blend: u(0.01, 0.05) } } : {}) }
    if (kind === 0) return { ...more, shape: "ellipsoid", at: v(0.12), radii: [u(0.003, 0.01), u(0.04, 0.09), u(0.04, 0.09)], rotate: v(90) }
    if (kind === 1) return { ...more, shape: "capsule", from: v(0.12), to: v(0.12), radius: u(0.01, 0.05) }
    if (kind === 2) { const from = v(0.1), to = v(0.1); return { ...more, shape: "limb", path: [from, v3.add(v3.lerp(from, to, 0.5), v(0.02)), to], radius: [0.03, 0.02, 0.03], front: [0.003, 0.004, 0.003], back: 0.004 } }
    return { ...more, shape: "group", blend: 0.06, parts: [{ ...make("a", 1), blend: 0.005 }, { ...make("b", 0), blend: 0.005 }, { ...make("c", 2), blend: 0.005 }] }
  }
  for (let c = 0; c < 160; c++) {
    const parts = compileClay({ resolution: 96, blend: 0.03, mirror: c % 3 ? null : 0, parts: ["a", "b", "c"].map((name, i) => P(make(name, (c + i * (1 + (c % 3))) % 4))) })
    for (let i = 0; i < 30; i++) {
      let p = v(0.18)
      const half = u(0.004, 0.02)
      for (let k = 0; k < 10; k++) { const d = evalClay(parts, ...p), g = [0, 1, 2].map((a) => { const q = [...p] as typeof p; q[a] += 1e-5; return (evalClay(parts, ...q) - d) / 1e-5 }), l = Math.hypot(...g) || 1; p = p.map((x, a) => x - (g[a] / l) * d * 0.7) as typeof p }
      const { near } = nearby(parts, ...p, half), least = Float64Array.from(near, (q) => atLeast(q, ...p, half))
      for (let j = 0; j < 6; j++) {
        const l = half * Math.cbrt(R()), a = R() * 6.28, z = R() * 2 - 1, r = Math.sqrt(1 - z * z), q = [p[0] + l * r * Math.cos(a), p[1] + l * r * Math.sin(a), p[2] + l * z] as const, want = evalClay(parts, ...q)
        if (Math.abs(want) > half) continue
        const off = Math.max(Math.abs(evalClay(near, ...q) - want), Math.abs(evalNear(near, least, half, ...q) - want))
        n++; worst = Math.max(worst, off); if (off > 1e-5) wrong++
      }
    }
  }
  assert.ok(n > 15000 && worst < 0.0002 && wrong < n / 5000, `${wrong} de ${n} puntos mal, y el peor por ${(worst * 1000).toFixed(3)} mm`)
})

test("en espejo no se duplica lo que ya es igual a los dos lados, ni se pierde una mitad al recortar", () => {
  const clay = (parts: Record<string, unknown>[], mirror: 0 | 1 | 2 | null = 0, blend = 0.04) => { const m = meshClay({ resolution: 90, blend, mirror, parts: parts.map(P) }); assertClosed(m, String(parts.at(-1)!.name)); return m }
  const same = (a: PolyMesh, b: PolyMesh, what: string) => { const x = a.bbox(), y = b.bbox(); assert.ok([...x.min, ...x.max].every((v, i) => Math.abs(v - [...y.min, ...y.max][i]) < 0.0012) && Math.abs(a.volume() / b.volume() - 1) < 0.006, `${what}: ${x.min} ${x.max} y ${y.min} ${y.max}; ${a.volume()} y ${b.volume()}`) }
  const ball = { name: "bola", shape: "sphere", at: [0, 0, 0], radius: 0.2 }, ear = { name: "oreja", shape: "sphere", at: [0.22, 0, 0], radius: 0.05 }
  // Un grupo con una pieza en medio y otra a un lado: se refleja por dentro, como si las piezas estuvieran sueltas
  same(clay([{ name: "cabeza", shape: "group", parts: [ball, ear] }]), clay([ball, ear]), "grupo")
  // Una bola en medio que nace a un lado, y un cuello que mira a un lado siendo igual por delante que por detrás
  same(clay([{ ...ball, joint: { at: [0.2, 0, 0], radius: 0.05, blend: 0.05 } }]), clay([ball]), "joint")
  const neck = { name: "cuello", shape: "limb", path: [[0, 0, 0], [0, 0.02, 0.1], [0, 0, 0.3]], radius: 0.05, front: 0.04, back: 0.04 }
  same(clay([{ ...neck, facing: [1, 0, 0] }]), clay([{ ...neck, facing: [1, 0, 0] }], null), "cuello")
  // Y si nace a un lado, se funde también al otro
  const plate = { name: "placa", shape: "box", at: [0, 0, -0.03], size: [0.4, 0.1, 0.02] }, bar = { name: "barra", shape: "capsule", from: [-0.15, 0, 0], to: [0.15, 0, 0], radius: 0.018, blend: 0, joint: { at: [0.1, 0, -0.02], radius: 0.05, blend: 0.03 } }, both = compileClay({ resolution: 60, blend: 0, mirror: 0, parts: [P(plate), P(bar)] })
  assert.ok(evalClay(both, 0.1, 0.024, -0.014) < evalClay(both, 0, 0.024, -0.014) - 0.002 && Math.abs(evalClay(both, 0.1, 0.024, -0.014) - evalClay(both, -0.1, 0.024, -0.014)) < 1e-9, "solo a un lado")
  // Una pieza de lado a lado también es su propio reflejo: unos hombros, un manillar
  for (const [name, o] of [["cápsula", { shape: "capsule", from: [-0.15, 0, 0], to: [0.15, 0, 0], radius: 0.05 }], ["miembro", { shape: "limb", path: [[-0.2, 0, 0], [-0.1, 0, 0.05], [0.1, 0, 0.05], [0.2, 0, 0]], radius: [0.03, 0.05, 0.05, 0.03], front: 0.04, back: 0.02, facing: [0, -1, 0] }]] as const) assert.equal(compileClay({ resolution: 60, blend: 0.04, mirror: 0, parts: [P({ name, ...o })] }).length, 1, name)
  assert.equal(compileClay({ resolution: 60, blend: 0.04, mirror: 0, parts: [P({ name: "cono", shape: "capsule", from: [-0.15, 0, 0], to: [0.15, 0, 0], radius: 0.05, radius2: 0.02 })] }).length, 2)
  // Recortar en espejo deja las dos mitades, lo haga una cápsula, un miembro o un grupo
  const post = { path: [[0.1, 0, -0.3], [0.1, 0, 0.3]], from: [0.1, 0, -0.3], to: [0.1, 0, 0.3] }, rod = { name: "corte", shape: "capsule", from: post.from, to: post.to, radius: 0.05 }, want = clay([ball, { ...rod, mode: "intersect" }], 0, 0)
  same(clay([ball, { name: "corte", shape: "limb", path: post.path, radius: 0.05, mode: "intersect" }], 0, 0), want, "recorte con un miembro")
  same(clay([ball, { name: "corte", shape: "group", parts: [rod], mode: "intersect" }], 0, 0), want, "recorte con un grupo")
  // Una pata sin `facing`: la copia de detrás mira al revés, como en un espejo
  const leg = clay([{ name: "pata", shape: "limb", path: [[0, 0.15, 0.2], [0, 0.15, -0.2]], radius: 0.04, front: 0.03, back: 0.08 }], 1, 0).bbox()
  assert.ok(Math.abs(leg.min[1] + leg.max[1]) < 0.001 && Math.abs(leg.max[1] - 0.23) < 0.002, `${leg.min[1]} y ${leg.max[1]}`)
})

test("un miembro que se dobla mucho no se corta, no se retuerce y no deja nada sin medir", () => {
  const limb = (o: Record<string, unknown>) => compileClay({ resolution: 60, blend: 0, mirror: null, parts: [P({ name: "m", shape: "limb", ...o })] })
  const reach = (parts: ReturnType<typeof limb>, from: number[], dir: number[]) => { let t = 0; while (t < 0.2 && evalClay(parts, from[0] + dir[0] * t, from[1] + dir[1] * t, from[2] + dir[2] * t) < 0) t += 1e-4; return t }
  // En U, de una pata gorda a una fina: la gorda llega a su medida también por el lado de la fina, aunque el eje de esa quede más cerca
  const u = limb({ path: [[0, 0, 0], [0, 0, 0.2], [0.06, 0, 0.22], [0.12, 0, 0.2], [0.12, 0, 0]], radius: [0.09, 0.07, 0.04, 0.02, 0.01] })
  assert.ok(Math.abs(reach(u, [0, 0, 0.02], [1, 0, 0]) - reach(u, [0, 0, 0.02], [-1, 0, 0])) < 0.0015, `${reach(u, [0, 0, 0.02], [1, 0, 0])} hacia la otra pata y ${reach(u, [0, 0, 0.02], [-1, 0, 0])} hacia fuera`)
  // De una pata plana a una redonda: entre las dos manda la piel más cercana, no la del eje que lo parece
  const flat = limb({ path: [[0, 0, 0], [0, 0, 0.2], [0.03, 0, 0.22], [0.055, 0, 0.2], [0.055, 0, 0]], radius: [0.05, 0.05, 0.03, 0.02, 0.02], front: [0.01, 0.01, 0.015, 0.02, 0.02], back: [0.01, 0.01, 0.015, 0.02, 0.02], facing: [[1, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 0], [1, 0, 0]] })
  assert.ok(evalClay(flat, 0.03, 0, 0.05) < 0.008, `${evalClay(flat, 0.03, 0, 0.05)}`)
  // Una cinta sin `facing` que se levanta: sigue siendo ancha por el mismo lado
  const tape = limb({ path: [[0, 0, 0], [0.1, 0, 0], [0.18, 0, 0.05], [0.2, 0, 0.15], [0.2, 0, 0.25]], radius: 0.04, front: 0.01, back: 0.01 })
  for (const [at, thin] of [[[0.05, 0, 0], [0, 0, 1]], [[0.2, 0, 0.2], [1, 0, 0]]]) assert.ok(reach(tape, at, [0, 1, 0]) > 0.036 && reach(tape, at, thin) < 0.013, `en ${at}: ${reach(tape, at, [0, 1, 0])} de ancho y ${reach(tape, at, thin)} de grueso`)
  // Un camino que vuelve justo por donde vino acaba en su punta
  const back = limb({ path: [[0, 0, 0], [0.2, 0, 0], [0, 0, 0]], radius: 0.04 })
  assert.ok(evalClay(back, 0.25, 0, 0) > 0.005 && evalClay(back, 0.2, 0, 0) < -0.03 && Math.abs(evalClay(back, 0.1, 0.05, 0) - 0.01) < 0.001, `${evalClay(back, 0.25, 0, 0)}`)
})

test("muchas piezas fundidas en el mismo sitio engordan sin salirse de la rejilla", () => {
  const m = meshClay({ resolution: 48, blend: 0.1, mirror: null, parts: [0, 1, 2, 3].map((i) => P({ name: "s" + i, shape: "sphere", at: [0.004 * i, 0, 0], radius: 0.03 })) })
  assertClosed(m, "racimo")
  assert.ok(m.bbox().max[2] > 0.07, `${m.bbox().max}`)
})
