// mesh.ground: un suelo natural con detalle de cerca, desde un mapa de alturas. Las cuentas, en src/mesh/ground.ts. Y mesh.mark: una máscara, calculada una vez en
// los vértices de cualquier malla.

import { readFileSync } from "node:fs"
import { rv } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { memo } from "../core/memo.ts"
import { outside } from "../core/outside.ts"
import { S } from "../core/schema.ts"
import type { Coat, Field, Grain, GroundSpec, Print, Where } from "../mesh/ground.ts"
import { KINDS } from "../mesh/ground-kinds.ts"
import { maskAtVertices } from "../mesh/displace.ts"
import { vertexNormals } from "../mesh/edit.ts"
import { list } from "../core/shared.ts"
import { normalizeMask } from "../tex/grammar.ts"
import { locate } from "../tex/photos.ts"
import { shapeOf } from "./surface.ts"
import { lazily } from "../core/lazy.ts"

const ground = lazily(import.meta.url)<typeof import("../mesh/ground.ts")>("../mesh/ground.ts")

const EXAMPLE = {
  op: "mesh.ground", name: "arista", heights: { cell: 0.5, rows: [[0, 0.2, 0], [0, 0.3, 0.1], [0, 0.2, 0]] }, path: [[0.5, 0], [0.5, 1]], finest: 0.01,
  relief: [{ kind: "lumps", size: 0.1, height: 0.01, where: { slope: [50, 20] } }, { kind: "noise", size: 0.05, stretch: 6, along: "z", height: 0.015, where: { slope: [40, 65] } }],
  marks: { hielo: [{ weight: 1, where: { slope: [45, 70] } }] },
}
const fail = (path: string, message: string, received?: unknown, hint?: string): never => { throw new KultureError("bad_params", message, { path, ...(received === undefined ? {} : { received }), ...(hint ? { hint } : {}), example: EXAMPLE }) }
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
/** El millón largo de triángulos es para lo que se ve de cerca; de aquí en adelante ya no cabe en una tarjeta de 8 GB. */
const MOST = 24e6

/** Un mapa: el general, uno más fino o el dibujo de una marca. */
function heightsOf(h: any, path = "heights"): Field {
  if (!h || typeof h !== "object" || !isNum(h.cell) || h.cell <= 0) return fail(path, "El mapa es { cell, rows } o { cell, columns, file }, con `cell` en metros.", h)
  const from = h.from ?? [0, 0]
  if (!Array.isArray(from) || from.length !== 2 || !from.every(isNum)) fail(`${path}.from`, "`from` es la esquina [x, y] de la primera altura.", from)
  if (h.rows !== undefined) {
    const n = h.rows?.[0]?.length
    if (!Array.isArray(h.rows) || h.rows.length < 2 || !(n >= 2) || !h.rows.every((r: unknown) => Array.isArray(r) && r.length === n && r.every(isNum))) fail(`${path}.rows`, "`rows` son dos filas o más de alturas, todas igual de largas: cada fila es una y, y cada número una x.")
    return { H: Float32Array.from(h.rows.flat()), nx: n, ny: h.rows.length, x0: from[0], y0: from[1], cell: h.cell }
  }
  if (typeof h.file !== "string" || !Number.isInteger(h.columns) || h.columns < 2) fail(path, "Con archivo, `file` (reales de 32 bits seguidos, fila a fila) y `columns`, cuántos lleva cada fila.", h)
  outside("file", h.file)
  const full = locate(h.file) ?? fail(`${path}.file`, `No existe "${h.file}".`, undefined, "Va dentro de proyectos/, con su ruta desde ahí.")
  const raw = readFileSync(full), H = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.byteLength & ~3))), ny = H.length / h.columns
  if (!Number.isInteger(ny) || ny < 2) fail(`${path}.columns`, `"${h.file}" lleva ${H.length} alturas: no salen filas enteras de ${h.columns}.`)
  if (!H.every(Number.isFinite)) fail(`${path}.file`, `"${h.file}" lleva alturas que no son números.`)
  return { H, nx: h.columns, ny, x0: from[0], y0: from[1], cell: h.cell }
}

const RANGES = ["slope", "tilt", "hollow", "crest", "near", "relief", "x", "y", "z"] as const
function whereOf(w: any, path: string): Where {
  if (w === undefined) return {}
  if (!w || typeof w !== "object" || Array.isArray(w)) return fail(path, "`where` es un objeto: { slope, tilt, hollow, crest, near, relief, x, y, z, at, patches }.", w)
  const known = [...RANGES, "at", "patches"], odd = Object.keys(w).find((k) => !known.includes(k))
  if (odd) fail(`${path}.${odd}`, `\`where\` no lleva "${odd}".`, undefined, `Lleva: ${known.join(", ")}.${suggest(odd, known)}`)
  for (const k of RANGES) if (w[k] !== undefined && !(Array.isArray(w[k]) && w[k].length === 2 && w[k].every(isNum))) fail(`${path}.${k}`, `\`${k}\` son dos números: dónde empieza y dónde ya actúa del todo.`, w[k])
  if (w.at !== undefined && !(Array.isArray(w.at) && w.at.length && w.at.every((s: unknown) => Array.isArray(s) && s.length === 3 && s.every(isNum) && s[2] > 0))) fail(`${path}.at`, "`at` es una lista de sitios [x, y, radio].", w.at)
  const q = w.patches
  if (q !== undefined && !(q && isNum(q.size) && q.size > 0 && isNum(q.cover) && q.cover >= 0 && q.cover <= 1)) fail(`${path}.patches`, "`patches` es { size: metros, cover: de 0 a 1, soft? }.", q)
  return w
}
const DIRS: Record<string, [number, number, number]> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
/** Un relieve o una parte de una pintura. */
function grainOf(g: any, path: string, amount: "height" | "weight", seed: number): any {
  const known = ["kind", "size", amount, "seed", "octaves", "gain", "stretch", "along", "warp", "cover", "where", ...(amount === "weight" ? ["map"] : [])], kinds: string[] = amount === "weight" ? ["flat", "map", ...KINDS] : [...KINDS]
  if (!g || typeof g !== "object" || Array.isArray(g)) return fail(path, `Cada parte es un objeto con ${known.join(", ")}.`, g)
  const odd = Object.keys(g).find((k) => !known.includes(k))
  if (odd) fail(`${path}.${odd}`, `\`${path}\` no lleva "${odd}".`, undefined, `Lleva: ${known.join(", ")}.${suggest(odd, known)}`)
  const kind = g.kind ?? (amount === "weight" ? "flat" : "noise")
  if (!kinds.includes(kind)) fail(`${path}.kind`, `No hay un dibujo "${kind}".`, undefined, `Hay: ${kinds.join(", ")}.${suggest(String(kind), kinds)}`)
  if (!isNum(g[amount])) fail(`${path}.${amount}`, amount === "height" ? "Falta `height`: los metros que sube." : "Falta `weight`: cuánto suma, de 0 a 1 (negativo, resta).", g[amount])
  if (kind === "map" ? !g.map : g.map !== undefined) fail(`${path}.map`, 'Una marca dibujada es { kind: "map", map: { cell, from, rows | columns y file }, weight }.', g.map)
  if (kind !== "flat" && kind !== "map" && !(isNum(g.size) && g.size > 0)) fail(`${path}.size`, "Falta `size`: lo que mide el dibujo, en metros.", g.size)
  const along = g.along === undefined ? (kind === "shells" ? [1, 0, 0] : [0, 0, 1]) : typeof g.along === "string" ? DIRS[g.along] : g.along
  if (!Array.isArray(along) || along.length !== 3 || !along.every(isNum) || !along.some((v) => v)) fail(`${path}.along`, '`along` es "x", "y", "z" o una dirección [x, y, z].', g.along)
  for (const [k, lo, hi] of [["octaves", 1, 8], ["gain", 0, 1], ["stretch", 0.01, 1000], ["warp", 0, 10], ["cover", 0, 1], ["seed", -1e6, 1e6]] as const) if (g[k] !== undefined && !(isNum(g[k]) && g[k] >= lo && g[k] <= hi)) fail(`${path}.${k}`, `\`${k}\` va de ${lo} a ${hi}.`, g[k])
  return { kind, size: g.size ?? 1, [amount]: g[amount], seed: g.seed ?? seed, octaves: g.octaves ?? (kind === "noise" ? 3 : 2), gain: g.gain ?? 0.5, stretch: g.stretch ?? 1, along, warp: g.warp ?? 0, cover: g.cover ?? 0.35, where: whereOf(g.where, `${path}.where`), ...(kind === "map" ? { map: heightsOf(g.map, `${path}.map`) } : {}) }
}

defineOp({
  name: "mesh.ground",
  label: "Crear un suelo",
  summary:
    "Un suelo natural que aguanta de cerca y de lejos, desde un mapa de alturas a unos centímetros o a unos metros: nieve, arena, tierra, roca. Los triángulos son de `finest` junto a `path` (por donde se anda o pasa la cámara) y crecen al alejarse, medidos sobre la superficie: las paredes llevan los suyos. `relief` le pone lo que el mapa no tiene (bultos, ondas de viento, estrías, terrones, cantos rotos), cada cosa donde toca; `marks` calcula marcas para los materiales, { mask: { mark: 'hielo' } }. Millones de triángulos en segundos. Regiones: ground y, con `depth`, under.",
  params: {
    name: S.str("Nombre.", { default: "suelo" }),
    heights: S.any("El mapa: { cell: metros entre alturas, from: [x, y] de la primera, rows: [[z, …], …] } (cada fila, una y), o { cell, from, columns, file } con un archivo de proyectos/ de reales de 32 bits, fila a fila. `finer`: otros mapas de celda más fina y trozo más pequeño, escritos igual, que se suman encima (metros arriba o abajo; que acaben en cero): lo que se dibuja a mano donde se mira de cerca."),
    path: S.any("Por dónde se ve de cerca: [[x, y], …]. Sin él, por el centro.", { optional: true }),
    finest: S.num("Lado de los triángulos junto a `path`, en metros. Un píxel a dos metros mide uno o dos milímetros.", { default: 0.01, min: 0.0005 }),
    coarsest: S.num("Lo más que miden, lejos.", { optional: true, min: 0.0005 }),
    near: S.num("Hasta cuántos metros de `path` llega lo más fino.", { default: 0.5, min: 0 }),
    spread: S.num("Metros que hay que alejarse de ahí para que midan el doble.", { default: 0.7, min: 0.01 }),
    detail: S.any("Otros sitios que piden malla fina, aunque estén lejos de `path`: [{ path: [[x, y], …], size: lado de sus triángulos }]. Una senda en la ladera de enfrente, unas huellas.", { optional: true }),
    crisp: S.num("Aviva los cantos de un mapa blando (medido, o con pocas alturas): lo ancho que sale en él, en metros, un canto que debería ser vivo.", { default: 0, min: 0, max: 5 }),
    fray: S.any("Deshace los contornos del mapa: [{ size, by }], bordes que se mueven hasta `by` metros con un dibujo de `size`.", { optional: true }),
    relief: S.any(`Lo que se le pone, sumado: [{ kind, size, height, where?, octaves?, gain?, stretch?, along?, warp?, cover?, seed? }]. kind: ${KINDS.join(", ")} (noise, nubes a los dos lados; lumps, bultos con surcos; ridges, crestas; shells, escamas de viento que suben hacia \`along\` y caen de golpe; chips, trozos rotos de cara plana; crumbs, terrones medio hundidos; pits, hoyos, con height negativo). \`stretch\` lo alarga hacia \`along\` ("z": estrías que bajan por una pared). \`where\`: { slope: [grados], tilt: [grados respecto a lo de alrededor, para una ladera], hollow: [metros por debajo de lo de alrededor], crest: [metros por encima de lo de al lado], near: [metros a path], relief: [lo que ya ha subido], x, y, z: [sitio del mapa; z, su altura], at: [[x, y, radio], …] (solo en unos sitios), patches: { size, cover } }; cada par dice dónde empieza y dónde actúa del todo, y al revés si el primero es mayor.`, { optional: true }),
    marks: S.any('Marcas para los materiales: { hielo: [{ weight: 0.8, where: { slope: [40, 70] } }, { kind: "noise", size: 0.1, weight: 0.4 }] }. Con kind "map", un dibujo propio: { kind: "map", map: { cell, from, columns, file }, weight }. Se suman y se quedan entre 0 y 1. Aquí `where.relief` mira el relieve ya puesto.', { optional: true }),
    prints: S.any("Pisadas: [{ at: [x, y], turn?: grados desde +y, length?: 0.31, width?: 0.115, depth?: 0.03, spikes?: true si lleva crampones }].", { optional: true }),
    depth: S.num("Lo cierra por debajo, esos metros más abajo que su borde: hace falta para la luz que entra (subsurface) y para cortarlo.", { optional: true, min: 0.001 }),
    at: S.vec3("Dónde cae el [0, 0, 0] del mapa.", { default: [0, 0, 0] }),
    rotate: S.vec3("Giro en grados [x, y, z]. Puesto de pie es una pared: con [90, 0, -90], lo que en el mapa es altura sale hacia −x, su y va hacia arriba y su x, hacia −y.", { default: [0, 0, 0] }),
    material: S.mat("Material.", { optional: true }),
    smooth: S.num("Ángulo de suavizado en grados.", { default: 180, min: 0, max: 180 }),
  },
  examples: [EXAMPLE],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const heights = heightsOf(p.heights), wide = (heights.nx - 1) * heights.cell, long = (heights.ny - 1) * heights.cell
    const path = p.path ?? [[heights.x0 + wide / 2, heights.y0], [heights.x0 + wide / 2, heights.y0 + long]]
    if (!Array.isArray(path) || !path.length || !path.every((q) => Array.isArray(q) && q.length >= 2 && q.every(isNum))) fail("path", "`path` es una lista de puntos [x, y].", p.path)
    const each = (list: unknown, path: string): any[] => (list === undefined ? [] : Array.isArray(list) ? list : fail(path, `\`${path}\` es una lista.`, list))
    const coarsest = Math.max(p.finest, p.coarsest ?? Math.min(p.finest * 16, Math.max(wide, long) / 20))
    const spec: GroundSpec = {
      heights, ...(p.heights.finer ? { finer: each(p.heights.finer, "heights.finer").map((f, i) => heightsOf(f, `heights.finer[${i}]`)) } : {}), line: Float64Array.from(path.flatMap((q: number[]) => [q[0], q[1]])), finest: p.finest, coarsest, near: p.near, spread: p.spread,
      detail: each(p.detail, "detail").map((q, i) => {
        if (!q || !Array.isArray(q.path) || !q.path.length || !q.path.every((v: unknown) => Array.isArray(v) && v.length >= 2 && v.every(isNum)) || !(isNum(q.size) && q.size >= 0.0005)) fail(`detail[${i}]`, "Cada uno es { path: [[x, y], …], size: metros }.", q)
        return { line: Float64Array.from(q.path.flatMap((v: number[]) => [v[0], v[1]])), size: q.size }
      }),
      crisp: p.crisp,
      fray: each(p.fray, "fray").map((f, i) => (f && isNum(f.size) && f.size > 0 && isNum(f.by) ? { size: f.size, by: f.by, seed: f.seed ?? i + 1 } : fail(`fray[${i}]`, "Cada uno es { size, by }, en metros.", f))),
      relief: each(p.relief, "relief").map((g, i): Grain => grainOf(g, `relief[${i}]`, "height", i + 1)),
      coats: Object.entries((p.marks ?? {}) as Record<string, unknown>).map(([name, parts]): Coat => ({ name, base: 0, parts: each(parts, `marks.${name}`).map((g, i) => grainOf(g, `marks.${name}[${i}]`, "weight", 100 + i)) })),
      prints: each(p.prints, "prints").map((q, i): Print => {
        const n = (k: string, or: number, lo: number, hi: number): number => (q[k] === undefined ? or : isNum(q[k]) && q[k] >= lo && q[k] <= hi ? q[k] : fail(`prints[${i}].${k}`, `\`${k}\` va de ${lo} a ${hi}.`, q[k]))
        if (!q || !Array.isArray(q.at) || q.at.length < 2 || !q.at.every(isNum)) fail(`prints[${i}]`, "Cada pisada lleva `at`: [x, y].", q)
        return { x: q.at[0], y: q.at[1], turn: n("turn", 0, -3600, 3600), length: n("length", 0.31, 0.02, 5), width: n("width", 0.115, 0.01, 3), depth: n("depth", 0.03, 0, 1), spikes: !!q.spikes }
      }),
      ...(p.depth ? { depth: p.depth } : {}),
    }
    if (spec.coats.length > 16) fail("marks", "Caben 16 marcas.")
    // Lo que va a salir, a ojo: el área partida por lo que mide cada triángulo
    const strip = p.near + p.spread, rough = (2 * strip * Math.max(wide, long) * 1.4) / (p.finest * p.finest) * 2
    if (rough > MOST * 3) throw new KultureError("too_heavy", `Con finest ${p.finest} saldrían unos ${Math.round(rough / 1e6)} millones de triángulos.`, { path: "finest", hint: "Súbelo, o baja `near` y `spread`." })
    const { mesh, marks } = memo("suelo", spec, () => ground().groundMesh(spec))
    const o = tx.add({ name: p.name, mesh, ...(spec.coats.length ? { marks: { FV: mesh.FV, of: marks } } : {}), t: p.at, r: p.rotate, materials: p.material ? [p.material] : [], smooth: p.smooth }), box = mesh.bbox()
    tx.focus(o.id)
    return { id: o.id, verts: mesh.nv, faces: mesh.nf, min: rv(box.min), max: rv(box.max), ...(spec.coats.length ? { marks: Object.keys(marks) } : {}) }
  },
})

defineOp({
  name: "mesh.mark",
  label: "Marcar los vértices",
  summary: "Calcula una máscara en los vértices de una malla y la guarda con nombre; después, cualquier capa la usa con { mask: { mark: 'nombre' } }. Vale lo mismo que la máscara, hasta el tamaño de los triángulos, y en el render no cuesta nada: para dibujos de muchas partes sobre mallas densas (terrenos, esculturas).",
  params: {
    target: S.ref("Objeto de malla."),
    mark: S.str("Nombre de la marca. Si ya estaba, se cambia."),
    mask: S.any("La máscara, como las de los materiales (help { topic: 'masks' })."),
  },
  examples: [{ target: "terreno", mark: "musgo", mask: { and: [{ facing: "+z" }, { noise: { size: 0.4 }, coverage: 0.4 }] } }],
  run(tx, p) {
    const o = tx.meshObj(p.target), m = o.mesh, w = maskAtVertices(shapeOf(tx.state, o, m), normalizeMask(p.mask, "mask"), vertexNormals(m)), data = list(Float32Array, m.nv)
    tx.warnings.push(...w.warnings)
    let sum = 0
    for (let v = 0; v < m.nv; v++) sum += data[v] = Math.max(0, Math.min(1, w.values[v]))
    const of = { ...(o.marks?.FV === m.FV ? o.marks.of : {}), [p.mark]: data }
    tx.update(o.id, { marks: { FV: m.FV, of } })
    tx.focus(o.id)
    return { id: o.id, mark: p.mark, mean: Math.round((sum / Math.max(1, m.nv)) * 100) / 100, marks: Object.keys(of) }
  },
})
