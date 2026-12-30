// cloth.panel: un paño cortado y puesto donde se quiere, por una red de puntos. Las cuentas, en src/mesh/sheet.ts.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { evaluatedMesh, worldMatrix } from "../core/doc.ts"
import type { Edge, Fold, Row, Stitch, Trim } from "../mesh/sheet.ts"
import { trianglesOf } from "../mesh/mesh.ts"
import { coverOf, nearestOfAll, probeOf } from "../query/probe.ts"
import { lazily } from "../core/lazy.ts"

const sheetLater = lazily(import.meta.url)<typeof import("../mesh/sheet.ts")>("../mesh/sheet.ts")

const EDGES: Edge[] = ["top", "bottom", "left", "right"]
const isPoint = (v: unknown, n = 3): boolean => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x))
const EXAMPLE = { op: "cloth.panel", name: "capa", rows: [[[-0.18, 0.08, 1.4], [0, 0.13, 1.42], [0.18, 0.08, 1.4]], [[-0.35, 0.2, 0.8], [0, 0.3, 0.8], [0.35, 0.2, 0.8]], { points: [[-0.4, 0.25, 0.4], [0, 0.35, 0.25], [0.4, 0.25, 0.4]], sharp: true }], on: "cuerpo", trim: { edges: ["bottom", "left", "right"], width: 0.01, material: "oro" }, material: "tela-roja" }

defineOp({
  name: "cloth.panel",
  label: "Cortar un paño",
  summary:
    "Un paño a medida: pasa por las filas de puntos que le des (de arriba abajo; cada fila, de un lado al otro) y sale con grosor de verdad, canto redondo, forro, ribetes, pespuntes y pliegues. Con `on` se apoya en el cuerpo sin meterse en él. Para lo que no hace cloth.wear: cuellos, solapas, capas, faldones, fajines, puños, bandas y armaduras de placas. Regiones: top, inner, rim, trim, stitch.",
  params: {
    name: S.str("Nombre.", { default: "pano" }),
    rows: S.any("Filas de puntos del mundo, de arriba abajo: [[[x, y, z], …], …]. Se unen con una curva suave. Si todas las filas tienen los mismos puntos, cada uno queda debajo del suyo; si no, se reparten por igual. { points, sharp: true } deja las esquinas (un bajo en pico). Vistas desde fuera, cada fila va de izquierda a derecha."),
    closed: S.bool("Las filas dan la vuelta: un cuello, un puño, un fajín.", { default: false }),
    on: S.refs("Sobre qué se apoya: el cuerpo y lo que ya lleve debajo.", { optional: true }),
    lift: S.num("Lo mínimo que se separa de ello, en metros.", { default: 0.003, min: 0 }),
    cling: S.num("Lo que se le pega: 0, solo no se mete; 1, ceñido del todo.", { default: 0, min: 0, max: 1 }),
    thickness: S.num("Grosor, en metros.", { default: 0.0018, min: 0.0001 }),
    detail: S.num("Lado de cada cuadro, en metros.", { default: 0.006, min: 0.0005 }),
    folds: S.any("Pliegues: [{ from: [u, v], to: [u, v], depth: metros (negativo, hacia dentro), width: metros }]. u va de 0 a 1 a lo largo de las filas; v, de arriba abajo.", { optional: true }),
    crumple: S.any("Arrugas repartidas: { size: 0.05, depth: 0.003, seed?, stretch?: 2 (lo alargadas), angle?: 0 (grados desde lo ancho) }.", { optional: true }),
    trim: S.any("Ribetes: { edges: ['bottom', …] o 'all', width: 0.008, height?: 0.001, material } o una lista de ellos.", { optional: true }),
    stitch: S.any("Pespuntes: { edges: […] o 'all', inset: 0.012, long?: 0.0032, gap?: 0.0016, radius?: 0.0004, material? } o una lista. Con { line: [[u, v], …] }, por donde digas.", { optional: true }),
    material: S.mat("Material.", { optional: true }),
    lining: S.mat("Material del forro: la cara de dentro. Sin decirlo, el mismo.", { optional: true }),
  },
  examples: [EXAMPLE, { op: "cloth.panel", name: "cuello", closed: true, rows: [[[0, -0.06, 1.52], [0.06, 0, 1.53], [0, 0.07, 1.54], [-0.06, 0, 1.53]], [[0, -0.05, 1.47], [0.055, 0, 1.47], [0, 0.06, 1.47], [-0.055, 0, 1.47]]], trim: { edges: ["top"], width: 0.004, material: "oro" } }],
  run(tx, p) {
    const bad = (path: string, why: string, got: unknown): never => { throw new KultureError("bad_params", why, { path, received: got, example: EXAMPLE }) }
    if (!Array.isArray(p.rows) || p.rows.length < 2 || p.rows.length > 400) bad("rows", "`rows` son al menos dos filas de puntos [x, y, z].", p.rows)
    const rows: Row[] = p.rows.map((r: unknown, i: number): Row => { const o = r as { points?: unknown; sharp?: unknown }, pts = Array.isArray(r) ? (isPoint(r) ? [r] : r) : o?.points; if (!Array.isArray(pts) || !pts.length || !pts.every((q) => isPoint(q))) bad(`rows[${i}]`, `La fila ${i} es una lista de puntos [x, y, z], o { points, sharp }.`, r); return { points: pts as Vec3[], sharp: !Array.isArray(r) && !!o.sharp } })
    const materials: string[] = [], slot = (m: unknown, or = 0): number => { if (m === undefined || m === null) return or; const id = String(m); if (!tx.state.materials.has(id)) throw new KultureError("not_found", `No existe el material "${id}".`, { path: "material", hint: `Hay: ${[...tx.state.materials.keys()].slice(0, 30).join(", ")}.` }); const k = materials.indexOf(id); return k >= 0 ? k : materials.push(id) - 1 }
    const main = slot(p.material), lining = slot(p.lining, main), num = (o: Record<string, unknown>, k: string, or: number, path: string, min = -Infinity): number => { const v = o[k] ?? or; if (typeof v !== "number" || !Number.isFinite(v) || v < min) bad(`${path}.${k}`, `${path}.${k} es un número${min > -Infinity ? ` de ${min} o más` : ""}.`, v); return v as number }
    const list = (v: unknown, path: string, keys: string[]): Record<string, unknown>[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]).map((o, i) => { if (!o || typeof o !== "object" || Array.isArray(o)) bad(`${path}[${i}]`, `${path} son objetos con ${keys.join(", ")}.`, o); const odd = Object.keys(o).find((k) => !keys.includes(k)); if (odd) bad(`${path}[${i}].${odd}`, `${path} no lleva \`${odd}\`. Lleva: ${keys.join(", ")}.`, (o as Record<string, unknown>)[odd]); return o as Record<string, unknown> })
    const edgesOf = (v: unknown, path: string): Edge[] => { const e = v === "all" ? EDGES : typeof v === "string" ? [v] : v; if (!Array.isArray(e) || !e.every((x) => EDGES.includes(x as Edge))) bad(path, `${path} es "all" o una lista con ${EDGES.join(", ")}.`, v); return (e as Edge[]).filter((x) => !p.closed || x === "top" || x === "bottom") }
    const trims = list(p.trim, "trim", ["edges", "width", "height", "material", "region"]).map((t, i): Trim => ({ edges: edgesOf(t.edges ?? "all", `trim[${i}].edges`), width: num(t, "width", 0.008, `trim[${i}]`, 1e-4), height: num(t, "height", 0.001, `trim[${i}]`, 0), material: slot(t.material, main), region: typeof t.region === "string" ? t.region : "trim" }))
    const stitches = list(p.stitch, "stitch", ["edges", "inset", "line", "long", "gap", "radius", "material"]).map((t, i): Stitch => { if (t.line !== undefined && !(Array.isArray(t.line) && t.line.length > 1 && t.line.every((q) => isPoint(q, 2)))) bad(`stitch[${i}].line`, "`line` es una lista de [u, v].", t.line); return { edges: t.line ? [] : edgesOf(t.edges ?? "all", `stitch[${i}].edges`), inset: num(t, "inset", 0.012, `stitch[${i}]`, 0), line: t.line as [number, number][] | undefined, long: num(t, "long", 0.0032, `stitch[${i}]`, 1e-4), gap: num(t, "gap", 0.0016, `stitch[${i}]`, 0), radius: num(t, "radius", 0.0004, `stitch[${i}]`, 1e-5), material: slot(t.material, main) } })
    const folds = list(p.folds, "folds", ["from", "to", "depth", "width"]).map((f, i): Fold => { if (!isPoint(f.from, 2) || !isPoint(f.to, 2)) bad(`folds[${i}]`, "Un pliegue va de `from` a `to`, los dos [u, v] de 0 a 1.", f); return { from: f.from as [number, number], to: f.to as [number, number], depth: num(f, "depth", 0.004, `folds[${i}]`), width: num(f, "width", 0.012, `folds[${i}]`, 1e-4) } })
    const c = list(p.crumple, "crumple", ["size", "depth", "seed", "stretch", "angle"])[0], crumple = c ? { size: num(c, "size", 0.05, "crumple", 1e-3), depth: num(c, "depth", 0.003, "crumple"), seed: num(c, "seed", 1, "crumple"), stretch: num(c, "stretch", 2, "crumple", 0.1), angle: num(c, "angle", 0, "crumple") } : null
    const under = ((p.on ?? []) as string[]).map((id) => { const o = tx.meshObj(id); return { mesh: evaluatedMesh(o), world: worldMatrix(tx.state, o) } })
    const sheet = { rows, closed: p.closed as boolean, detail: p.detail as number, thickness: p.thickness as number, lift: p.lift as number, cling: p.cling as number, folds, crumple, trims, stitches, material: main, lining }
    const mesh = memo("pano", { sheet, under }, () => {
      const probes = under.map(({ mesh, world }) => probeOf(trianglesOf(mesh, 180), world))
      const on = probes.length ? (Q: Float64Array, reach: number) => nearestOfAll(probes, Q, reach) : null
      // Con un rayo hacia fuera: lo último que atraviese antes de 5 cm es lo que lo tapa
      const cover = probes.length ? (Q: Float64Array, up: Float64Array) => coverOf(probes, Q, up, 0.05) : null
      return sheetLater().sheetMesh({ ...sheet, on, cover })
    })
    const box = mesh.bbox(), mid = v3.scale(v3.add(box.min, box.max), 0.5)
    const o = tx.add({ name: p.name, kind: "mesh", mesh: mesh.transformed(m4.translation(v3.scale(mid, -1))), materials, smooth: 50, t: mid })
    tx.focus(o.id)
    return { id: o.id, faces: mesh.nf, size: v3.sub(box.max, box.min).map(r3) }
  },
})
