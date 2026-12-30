// hair.create: pelo en mechones, por unas curvas (src/mesh/hair.ts). hair.groom: una cabellera pelo a pelo, desde unas guías (src/mesh/groom.ts).

import { reparent } from "../core/tree.ts"
import { shared } from "../core/shared.ts"
import { tressesOf } from "../rig/tresses.ts"
import { rolesOf } from "../rig/roles.ts"
import { bindMatrix, ownWeights } from "../rig/bind.ts"
import { type Bone, weightsWait } from "../rig/rig.ts"
import { type Mat4, type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { evaluatedMesh, neutralMesh, worldMatrix } from "../core/doc.ts"
import { type Lock, evenCurve, hairMesh, segmentsOf } from "../mesh/hair.ts"
import { type PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { type Look, type Skull, groom } from "../mesh/groom.ts"
import { Probe } from "../query/probe.ts"

const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))
const LOCK = ["path", "width", "thick", "root", "tip", "belly", "out", "twist", "strands", "spread", "region", "lift", "segments"]
const EXAMPLE = { op: "hair.create", name: "pelo", on: "cabeza", locks: [{ path: [[0, -0.06, 1.72], [0.03, -0.1, 1.68], [0.05, -0.09, 1.6]], width: 0.025 }], material: "pelo" }

/** El pelo de unos mechones: por fuera de lo que haya debajo, y con sus hebras. */
function grown(p: Record<string, any>, under: { mesh: PolyMesh; base: PolyMesh; world: Mat4 } | null): { mesh: PolyMesh; longest: number; segments: number[] } {
  let probe: Probe | null = null, mid: Vec3 = [0, 0, 0]
  if (under) { const t = trianglesOf(under.mesh, 180), b = under.base.bbox(); probe = new Probe(t.positions, t.normals, under.world); mid = m4.point(under.world, v3.scale(v3.add(b.min, b.max), 0.5)) }
  const locks: Lock[] = p.locks.map((raw: unknown, i: number): Lock => {
    const l = raw as Record<string, unknown>, path = `locks[${i}]`, num = (k: string, or: number, min = -Infinity): number => { const v = l[k] ?? or; if (typeof v !== "number" || !Number.isFinite(v) || v < min) throw new KultureError("bad_params", `${path}.${k} es un número.`, { path: `${path}.${k}`, received: v }); return v }
    if (!l || typeof l !== "object") throw new KultureError("bad_params", `${path} es un mechón: { path, width }.`, { path, received: raw, example: EXAMPLE })
    const odd = Object.keys(l).find((k) => !LOCK.includes(k))
    if (odd) throw new KultureError("bad_params", `Un mechón no lleva \`${odd}\`.`, { path: `${path}.${odd}`, hint: `Lleva: ${LOCK.join(", ")}.` })
    if (!Array.isArray(l.path) || l.path.length < 2 || !l.path.every(isPoint)) throw new KultureError("bad_params", `${path}.path es una lista de al menos dos puntos [x, y, z].`, { path: `${path}.path`, received: l.path, example: EXAMPLE })
    let line = l.path as Vec3[]
    const lift = num("lift", p.lift, 0), width = num("width", 0.022, 1e-4)
    if (probe) {
      // Por fuera del cráneo: cada punto que se meta sale por donde queda la piel
      line = evenCurve(line, Math.max(8, (line.length - 1) * 5)).map((q) => { const n = probe!.nearest(q); if (!n) return q; const d = v3.dot(v3.sub(q, n.point), n.normal), far = v3.dist(q, n.point); return d < 0 || far < lift ? v3.add(n.point, v3.scale(n.normal, d < 0 ? lift : Math.max(lift, d))) : q })
      for (let k = 0; k < 2; k++) line = line.map((q, j) => (j === 0 || j === line.length - 1 ? q : v3.add(v3.scale(q, 0.5), v3.scale(v3.add(line[j - 1], line[j + 1]), 0.25))))
    }
    const segments = l.segments === undefined && !p.segments ? segmentsOf(line) : num("segments", p.segments)
    if (!Number.isInteger(segments) || segments < 4 || segments > 200) throw new KultureError("bad_params", `${path}.segments va de 4 a 200, sin decimales.`, { path: `${path}.segments`, received: segments })
    const out = l.out === undefined ? (probe?.nearest(line[Math.min(2, line.length - 1)])?.normal ?? v3.norm(v3.sub(line[0], mid))) : l.out
    if (!isPoint(out)) throw new KultureError("bad_params", `${path}.out es una dirección [x, y, z].`, { path: `${path}.out`, received: l.out })
    return { path: line, width, thick: num("thick", 0.35, 0.02), root: num("root", 0.55, 0), tip: num("tip", 0, 0), belly: Math.min(0.95, num("belly", 0.35, 0.02)), out, twist: num("twist", 0), strands: Math.round(num("strands", p.strands, 0)), spread: num("spread", 1, 0), seed: p.seed * 1000 + i, region: typeof l.region === "string" ? l.region : "pelo", segments }
  })
  return { mesh: hairMesh(locks, { strand: p.strand, ridge: p.ridges }), segments: locks.map((l) => l.segments!), longest: Math.max(...locks.map((l) => l.path.slice(1).reduce((s, q, i) => s + v3.dist(q, l.path[i]), 0))) }
}

defineOp({
  name: "hair.create",
  label: "Hacer pelo",
  summary:
    "Pelo en mechones, como el de un personaje de animación de cine: cada mechón es una curva de la raíz a la punta con su ancho, y sale con cuerpo, estrías, hebras sueltas y la punta afilada. Con `on`, la curva se aparta sola del cráneo para no meterse en él. Para flequillos, melenas cortas, coletas y barbas largas; para pelo rapado o pelaje, mesh.strands.",
  params: {
    name: S.str("Nombre.", { default: "pelo" }),
    locks: S.any("Los mechones: [{ path: [[x, y, z], …] (en el mundo, de la raíz a la punta), width: metros, thick?: 0.35 de grueso frente al ancho, root?: 0.55 y tip?: 0 (ancho en la raíz y en la punta), belly?: 0.35 (dónde es más ancho), out?: hacia dónde mira su cara, twist?: grados, strands?: hebras, spread?: 1 lo que se despeinan, lift?: metros de separación del cráneo, segments?, region? }]."),
    on: S.ref("La cabeza: los mechones se quedan por fuera de ella.", { optional: true }),
    lift: S.num("Lo mínimo que se separan de `on`, en metros.", { default: 0.004, min: 0 }),
    strands: S.int("Hebras sueltas en cada mechón.", { default: 40, min: 0, max: 2000 }),
    strand: S.num("Radio de una hebra, en metros.", { default: 0.00022, min: 0.00002 }),
    segments: S.int("Tramos de cada mechón, de la raíz a la punta; por defecto, según su largo, y la respuesta dice cuántos. Dos pelos con los mismos tramos, mechones, hebras y semilla tienen los mismos vértices, y se pasa de uno a otro (un soplido, un cambio de peinado) con morph.make { from }.", { optional: true, min: 4, max: 200 }),
    ridges: S.num("Lo marcadas que van las estrías: 0, liso; 0.1, normal.", { default: 0.09, min: 0, max: 0.4 }),
    seed: S.int("Otra semilla despeina de otra manera.", { default: 1 }),
    material: S.mat("Material.", { optional: true }),
  },
  examples: [EXAMPLE],
  run(tx, p) {
    if (!Array.isArray(p.locks) || !p.locks.length || p.locks.length > 4000) throw new KultureError("bad_params", "`locks` es una lista de mechones.", { path: "locks", received: p.locks, example: EXAMPLE })
    // Todo de lo que sale el pelo: los mechones, cómo son por defecto y la cabeza de debajo
    const on = p.on ? tx.meshObj(p.on) : null, under = on && { mesh: evaluatedMesh(on), base: on.mesh, world: worldMatrix(tx.state, on) }, { name: _, material: __, on: ___, ...how } = p, { mesh, longest, segments } = memo("pelo", { how, under }, () => grown(p, under))
    if (mesh.nf > 6_000_000) throw new KultureError("too_heavy", `Ese pelo tendría ${mesh.nf} caras.`, { path: "strands", hint: "Menos hebras por mechón: con 40 ya se ven." })
    const o = tx.add({ name: p.name, kind: "mesh", mesh, materials: p.material ? [p.material] : [], smooth: 70 })
    tx.focus(o.id)
    return { id: o.id, locks: p.locks.length, faces: mesh.nf, longest: r3(longest), segments: segments.every((n) => n === segments[0]) ? segments[0] : segments.slice(0, 40) }
  },
})

/** Lo que hay debajo, apuntado en una rejilla de `step` metros: a cuánto queda la piel y hacia dónde. Preguntarlo por cada punto de cada pelo sería eterno. */
function skullOf(probe: Probe, lo: Vec3, hi: Vec3, step: number): Skull {
  const nx = Math.ceil((hi[0] - lo[0]) / step) + 1, ny = Math.ceil((hi[1] - lo[1]) / step) + 1, nz = Math.ceil((hi[2] - lo[2]) / step) + 1, D = new Float32Array(nx * ny * nz).fill(NaN)
  const at = (i: number, j: number, k: number): number => {
    const id = (k * ny + j) * nx + i
    if (!Number.isNaN(D[id])) return D[id]
    const q: Vec3 = [lo[0] + i * step, lo[1] + j * step, lo[2] + k * step], n = probe.nearest(q)
    if (!n) return (D[id] = 1)
    const d = v3.dist(q, n.point)
    return (D[id] = v3.dot(v3.sub(q, n.point), n.normal) < 0 ? -d : d)
  }
  return (x, y, z, out) => {
    const u = (x - lo[0]) / step, v = (y - lo[1]) / step, w = (z - lo[2]) / step, i = Math.floor(u), j = Math.floor(v), k = Math.floor(w)
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return 1
    const a = u - i, b = v - j, c = w - k, d000 = at(i, j, k), d100 = at(i + 1, j, k), d010 = at(i, j + 1, k), d110 = at(i + 1, j + 1, k), d001 = at(i, j, k + 1), d101 = at(i + 1, j, k + 1), d011 = at(i, j + 1, k + 1), d111 = at(i + 1, j + 1, k + 1)
    const x00 = d000 + (d100 - d000) * a, x10 = d010 + (d110 - d010) * a, x01 = d001 + (d101 - d001) * a, x11 = d011 + (d111 - d011) * a, y0 = x00 + (x10 - x00) * b, y1 = x01 + (x11 - x01) * b
    out[0] = ((d100 - d000) * (1 - b) + (d110 - d010) * b) * (1 - c) + ((d101 - d001) * (1 - b) + (d111 - d011) * b) * c
    out[1] = (x10 - x00) * (1 - c) + (x11 - x01) * c
    out[2] = y1 - y0
    const l = Math.sqrt(out[0] ** 2 + out[1] ** 2 + out[2] ** 2) || 1
    out[0] /= l; out[1] /= l; out[2] /= l
    return y0 + (y1 - y0) * c
  }
}
/** Dónde nace cada pelo: al azar por la piel que hay alrededor de las raíces de las guías, y más claro hacia el borde. */
function rootsOn(P: ArrayLike<number>, W: Mat4, guides: readonly Vec3[][], count: number, reach: number, seed: number): Float64Array {
  let h = seed * 2654435761 + 12345
  const rnd = (): number => { h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + 0x9e3779b9; let x = Math.imul(h ^ (h >>> 12), 0x297a2d39); x ^= x >>> 15; return (x >>> 0) / 4294967296 }, reach2 = reach * reach, sum: number[] = [], tri: Vec3[][] = []
  let all = 0
  for (let i = 0; i + 8 < P.length; i += 9) {
    const [a, b, c] = [0, 3, 6].map((k): Vec3 => m4.point(W, [P[i + k], P[i + k + 1], P[i + k + 2]])), m = v3.scale(v3.add(v3.add(a, b), c), 1 / 3)
    if (!guides.some((g) => v3.dist(g[0], m) < reach * 1.3)) continue
    all += v3.len(v3.cross(v3.sub(b, a), v3.sub(c, a))); sum.push(all); tri.push([a, b, c])
  }
  const out = new Float64Array(count * 3)
  if (!tri.length) return new Float64Array(0)
  for (let s = 0, tries = 0; s < count && tries < count * 12; tries++) {
    const q = rnd() * all; let lo = 0, hi = sum.length - 1
    while (lo < hi) { const m = (lo + hi) >> 1; if (sum[m] > q) hi = m; else lo = m + 1 }
    const [a, b, c] = tri[lo], r = Math.sqrt(rnd()), t = rnd(), p = v3.add(v3.add(v3.scale(a, 1 - r), v3.scale(b, r * (1 - t))), v3.scale(c, r * t))
    let d = Infinity
    for (const g of guides) { const e = (g[0][0] - p[0]) ** 2 + (g[0][1] - p[1]) ** 2 + (g[0][2] - p[2]) ** 2; if (e < d) d = e }
    if (d > reach2 || rnd() < ((Math.sqrt(d) / reach - 0.55) / 0.45) * 0.95) continue
    out.set(p, s++ * 3)
    if (s === count) return out
  }
  return out.slice(0, (out.findIndex((_, i) => i % 3 === 0 && out[i] === 0 && out[i + 1] === 0 && out[i + 2] === 0) + 1 || out.length + 1) - 1)
}

/** Lo mismo con cada guía por su cuenta: a todas les tocan los mismos pelos, alrededor de su raíz. */
function rootsEach(probe: Probe, guides: readonly Vec3[][], count: number, reach: number, seed: number): { roots: Float64Array; own: Int32Array } {
  const roots = new Float64Array(count * 3), own = new Int32Array(count), luck = (n: number): number => { const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return x - Math.floor(x) }
  for (let s = 0; s < count; s++) {
    const g = s % guides.length, [a, b] = guides[g], n = probe.nearest(a)?.normal ?? v3.norm(v3.sub(b, a)), u = v3.norm(v3.cross(n, Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), w = v3.cross(n, u), r = reach * Math.sqrt(luck(s * 2)), t = 2 * Math.PI * luck(s * 2 + 1)
    const p = v3.add(a, v3.add(v3.scale(u, r * Math.cos(t)), v3.scale(w, r * Math.sin(t))))
    roots.set(probe.nearest(p)?.point ?? p, s * 3); own[s] = g
  }
  return { roots, own }
}

const GROOM_EXAMPLE = { op: "hair.groom", name: "melena", on: "cabeza", guides: [[[0.02, -0.06, 1.7], [0.06, -0.05, 1.7], [0.09, -0.01, 1.62], [0.09, 0.01, 1.52]], [[-0.02, -0.06, 1.7], [-0.06, -0.05, 1.7], [-0.09, -0.01, 1.62], [-0.09, 0.01, 1.52]]], count: 40000, material: "pelo" }
defineOp({
  name: "hair.groom",
  label: "Peinar una cabellera",
  summary:
    "Pelo de persona, pelo a pelo: decenas de miles que nacen de la piel de `on` alrededor de la raíz de cada guía y la siguen, mezcladas con las de al lado. Las guías son el peinado (unas cien o doscientas, repartidas por el cuero cabelludo, de la raíz a la punta); lo demás sale solo: mechones dentro de mechones, onda, encrespado, puntas desiguales y pelos sueltos. El material, con `hair: 0.3` y color { vertex: \"color\" }: la luz atraviesa cada pelo. Para un personaje de dibujo, hair.create.",
  params: {
    name: S.str("Nombre.", { default: "melena" }),
    on: S.ref("La cabeza: de su piel nacen, y no se meten en ella."),
    guides: S.any("Las guías: [[[x, y, z], …], …], en el mundo, cada una de la raíz a la punta."),
    count: S.int("Cuántos pelos. Una persona tiene cien mil; con 60 000 algo más gruesos tapa lo mismo.", { default: 50000, min: 1, max: 200000 }),
    reach: S.num("Hasta dónde nacen pelos alrededor de la raíz de una guía, en metros.", { default: 0.012, min: 0.0005 }),
    segments: S.int("Tramos de cada pelo.", { default: 18, min: 3, max: 64 }),
    radius: S.num("Radio de un pelo, en metros.", { default: 0.000045, min: 0.000005 }), tip: S.num("Lo que queda de él en la punta.", { default: 0.3, min: 0, max: 1 }),
    follow: S.num("Cuánto manda la guía más cercana: 1, peinado liso, se mezclan las de alrededor; 3, revuelto, cada guía hace su mechón.", { default: 1.5, min: 0.5, max: 6 }),
    each: S.bool("Cada guía es un mechón suelto: a todas les tocan los mismos pelos, y no se mezclan con las de al lado. Para lo que se ve uno a uno por fuera de la melena.", { default: false }),
    clump: S.num("Lo que mide un mechón en la raíz, en metros (0, sin mechones).", { default: 0.012, min: 0 }), tight: S.num("Cuánto se cierra hacia la punta, 0..1.", { default: 0.75, min: 0, max: 1 }),
    inner: S.num("Los mechones de dentro de cada mechón, en metros.", { default: 0.0035, min: 0 }), innerTight: S.num("Cuánto se cierran esos.", { default: 0.6, min: 0, max: 1 }),
    wave: S.num("Onda: lo que se aparta cada mechón, en metros.", { default: 0.003, min: 0 }), waveLength: S.num("De una onda a la siguiente, en metros.", { default: 0.07, min: 0.002 }), frizz: S.num("Encrespado de cada pelo, en metros.", { default: 0.0008, min: 0 }),
    stray: S.num("Qué parte va suelta, 0..1.", { default: 0.03, min: 0, max: 1 }), strayFar: S.num("Cuánto se aparta lo suelto en la punta, en metros.", { default: 0.012, min: 0 }),
    cut: S.num("Corte desigual de un mechón a otro, 0..1 de su largo.", { default: 0.15, min: 0, max: 0.75 }), cutHair: S.num("Y de un pelo a otro.", { default: 0.12, min: 0, max: 0.75 }),
    root: S.color("Color en la raíz.", { default: "#2a1a12" }), end: S.color("Color en la punta.", { default: "#6b4329" }), from: S.num("Desde qué parte del largo aclara, 0..1.", { default: 0.35, min: 0, max: 1 }), vary: S.num("Lo distinto que es de un mechón a otro: 0.3, parejo; más de 1, con mechas.", { default: 0.3, min: 0, max: 3 }),
    seed: S.int("Otra semilla, otro despeinado.", { default: 1 }),
    material: S.mat("Material.", { optional: true }),
  },
  examples: [GROOM_EXAMPLE],
  run(tx, p) {
    if (!Array.isArray(p.guides) || !p.guides.length || p.guides.length > 5000) throw new KultureError("bad_params", "`guides` es una lista de curvas.", { path: "guides", example: GROOM_EXAMPLE })
    p.guides.forEach((g: unknown, i: number) => { if (!Array.isArray(g) || g.length < 2 || !g.every(isPoint) || g.some((q, k) => k > 0 && v3.dist(q, g[k - 1]) < 1e-7)) throw new KultureError("bad_params", `guides[${i}] es una lista de al menos dos puntos distintos [x, y, z], de la raíz a la punta.`, { path: `guides[${i}]`, example: GROOM_EXAMPLE }) })
    const o = tx.meshObj(p.on), under = { mesh: evaluatedMesh(o), world: worldMatrix(tx.state, o) }, { name: _, material: __, on: ___, guides, count, reach, each, ...look } = p
    const { mesh, colors, many } = memo("melena", { under, guides, count, reach, each, look }, () => {
      const t = trianglesOf(under.mesh, 180), probe = new Probe(t.positions, t.normals, under.world), apart = each ? rootsEach(probe, guides, count, reach, p.seed) : null, roots = apart?.roots ?? rootsOn(t.positions, under.world, guides, count, reach, p.seed)
      if (!roots.length) return { mesh: null, colors: null, many: 0 }
      const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < probe.positions.length; i++) { const c = i % 3; lo[c] = Math.min(lo[c], probe.positions[i] - 0.006); hi[c] = Math.max(hi[c], probe.positions[i] + 0.006) }
      return { ...groom(guides, roots, look as Look, skullOf(probe, lo, hi, Math.max(0.003, v3.dist(lo, hi) / 160)), apart?.own ?? null), many: roots.length / 3 }
    })
    if (!mesh || !colors) throw new KultureError("empty_selection", `Ninguna guía nace a menos de ${reach} m de la piel de "${o.id}".`, { path: "guides", hint: "El primer punto de cada guía va en la piel. O sube `reach`." })
    if (p.material) tx.material(p.material)
    const made = tx.add({ name: p.name, kind: "mesh", mesh, sheets: { mesh, of: { color: { data: colors, wide: 4, by: "vertex" } } }, materials: p.material ? [p.material] : [], smooth: 0, tags: ["strands"] })
    tx.focus(made.id)
    return { id: made.id, hairs: many, guides: guides.length, faces: mesh.nf }
  },
})

defineOp({
  name: "hair.rig",
  label: "Poner huesos al pelo",
  summary: "Hace que una cabellera se mueva: la reparte en mechones, pone en cada uno una cadena de huesos que cuelga de la cabeza y ata cada pelo a los suyos. Vale para hair.groom, hair.create y cualquier pelo de tiras o mechones sueltos. Luego, anim.swing { target, bones: [los que devuelve] } la mueve con lo que haga el personaje, y con el viento que haya (force.create).",
  params: {
    target: S.ref("El pelo."), rig: S.ref("El esqueleto del personaje, en reposo."), bone: S.str("El hueso del que cuelga. Sin decirlo, la cabeza.", { optional: true }),
    count: S.int("Cuántos mechones se mueven por separado: 12, una melena recogida; 28, suelta; 60, corta y revuelta.", { default: 28, min: 1, max: 200 }), joints: S.int("Huesos de cada mechón: más, más ondea.", { default: 4, min: 1, max: 12 }),
    hold: S.num("Qué parte del pelo, desde la raíz, va pegada a la cabeza.", { default: 0.12, min: 0, max: 0.9 }), name: S.str("Cómo se llaman sus huesos.", { default: "pelo" }),
  },
  examples: [{ target: "melena", rig: "ana" }, { target: "coleta", rig: "ana", count: 5, joints: 6 }],
  run(tx, p) {
    const o = tx.meshObj(p.target), rigObj = tx.obj(p.rig), rig = rigObj.rig
    if (!rig) throw new KultureError("wrong_kind", `"${rigObj.id}" no es un esqueleto.`, { path: "rig" })
    if (o.modifiers.length) throw new KultureError("unsupported", `"${o.id}" lleva modificadores.`, { path: "target", hint: "Aplícalos antes con modifier.apply." })
    const roles = rolesOf(rig), from = p.bone ?? rig.bones.find((b) => roles.get(b.name) === "head")?.name ?? rig.bones.find((b) => /cabeza|head|cr[aá]neo|skull/i.test(b.name))?.name, root = rig.bones.findIndex((b) => b.name === from)
    if (root < 0) throw new KultureError(p.bone ? "not_found" : "bad_params", p.bone ? `"${rigObj.id}" no tiene ningún hueso "${p.bone}".` : `No sé cuál es la cabeza de "${rigObj.id}".`, { path: "bone", hint: `Huesos: ${rig.bones.slice(0, 40).map((b) => b.name).join(", ")}.` })
    // Los suyos de otra vez se rehacen
    const own = new RegExp(`^${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+\\.\\d+$`), bones = rig.bones.filter((b) => !own.test(b.name)), old = rig.bones.length - bones.length
    if (old && [...tx.objects.values()].some((x) => x.id !== o.id && x.skin?.rig === rigObj.id && !weightsWait(x.skin) && x.skin.idx.some((b, i) => x.skin!.w[i] > 0 && own.test(rig.bones[b]?.name ?? "")))) throw new KultureError("name_taken", `Los huesos "${p.name}.…" ya llevan otro pelo.`, { path: "name", hint: "Con otro `name`, cada pelo tiene los suyos." })
    const head = bones.find((b) => b.name === from)!, B = m4.mul(m4.invert(worldMatrix(tx.state, rigObj)), worldMatrix(tx.state, o)), mid = v3.lerp(head.head, head.tail, 0.5), mesh = neutralMesh(o)
    const made = memo("mechones", { mesh, B, mid, count: p.count, joints: p.joints, hold: p.hold }, () => tressesOf(mesh, B, mid, p.count, p.joints, p.hold))
    if (!made) throw new KultureError("no_effect", `En "${o.id}" no hay ningún pelo suelto que mover.`, { path: "target" })
    const base = bones.length, at = bones.indexOf(head), two = (n: number): string => String(n + 1).padStart(2, "0"), chain: Bone[] = made.chains.flatMap((c, k) => Array.from({ length: p.joints }, (_, j): Bone => ({ name: `${p.name}.${two(k)}.${j + 1}`, parent: j ? `${p.name}.${two(k)}.${j}` : from!, head: c[j], tail: v3.dist(c[j], c[j + 1]) > 1e-6 ? c[j + 1] : v3.add(c[j], [0, 0, -1e-4]), apart: true })))
    const next = { ...rig, bones: [...bones, ...chain] }
    tx.update(rigObj.id, { rig: next })
    if (o.parent !== rigObj.id) reparent(tx, o.id, rigObj.id)
    const idx = made.idx.map((b, i) => (made.w[i] > 0 ? (b ? base + b - 1 : at) : 0)), now = tx.obj(rigObj.id)
    tx.update(o.id, { skin: ownWeights(tx.obj(o.id), now, { idx: shared(idx), w: shared(made.w) }, bindMatrix(tx.state, tx.obj(o.id), now)) })
    tx.focus(o.id)
    if (made.short > 0.5 * made.hairs) tx.warnings.push(`Más de la mitad de los pelos son cortos y van pegados a "${from}": no se mueven.`)
    return { id: o.id, rig: rigObj.id, from, tresses: made.chains.length, joints: p.joints, hairs: made.hairs, bones: made.chains.map((_, k) => `${p.name}.${two(k)}.1`) }
  },
})
