// hair.create: pelo en mechones, por unas curvas. Las cuentas, en src/mesh/hair.ts.

import { type Mat4, type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { evaluatedMesh, worldMatrix } from "../core/doc.ts"
import { type Lock, evenCurve, hairMesh, segmentsOf } from "../mesh/hair.ts"
import { type PolyMesh, trianglesOf } from "../mesh/mesh.ts"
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
