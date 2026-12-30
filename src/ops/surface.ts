// Operaciones que dan detalle a una superficie: densidad, relieve de verdad, reparto de copias y fibras.

import { type Mat4, type Vec3, boxCenter, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, type State, cornersOfSheet, descendants, evaluatedMesh, hasPattern, isShown, markOf, textureMatrix, textureMesh, textureTriangles, uvOf, worldBox, worldMatrix } from "../core/doc.ts"
import { freezeLinks, liveTools } from "../core/live.ts"
import { countMask } from "../mesh/edit.ts"
import { selectFaces } from "../mesh/select.ts"
import { rnd, spread, standOn, strands } from "../mesh/scatter.ts"
import { S } from "../core/schema.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { list } from "../core/shared.ts"
import { carrySheets } from "../mesh/sheets.ts"
import { autoDetail, refine, refinedFaces } from "../mesh/refine.ts"
import { type Bump, displace, maskOn } from "../mesh/displace.ts"
import { normalizeMask } from "../tex/grammar.ts"
import type { Shape } from "../tex/shape.ts"
import { pick, selectionFocus } from "./util.ts"

const MAX_FACES = 400_000

/** La forma de un objeto con otra malla, tal como la ven sus texturas. */
export function shapeOf(state: State, o: Obj, mesh: PolyMesh): Shape {
  const like: Obj = { ...o, mesh, modifiers: [], morphs: undefined, ...(hasPattern({ ...o, mesh }) ? {} : { pattern: undefined }), ...(o.sheets && o.sheets.mesh !== mesh ? { sheets: carrySheets(o.sheets, mesh) } : {}) }
  return { id: o.id, mesh: textureMesh(like), tri: textureTriangles(like), smooth: o.smooth, toTex: textureMatrix(state, like), uv: () => uvOf(like), mark: (name) => markOf(like, name), sheet: (name) => cornersOfSheet(like, name) }
}

defineOp({
  name: "mesh.refine",
  label: "Afinar la malla",
  summary: "Parte las aristas largas hasta que ninguna pase de `size`, sin cambiar la forma: triángulos parecidos y pequeños para deformar, esculpir, dar relieve o simular tela.",
  params: {
    target: S.ref("Objeto de malla."),
    faces: S.faces("Limitar a estas caras."),
    size: S.num("Longitud máxima de arista, en metros del objeto.", { min: 1e-6 }),
  },
  examples: [{ target: "mantel", size: 0.02 }],
  run(tx, p) {
    const o = tx.meshObj(p.target), mask = p.faces ? pick(o, p.faces) : undefined
    const r = refine(o.mesh, p.size, { mask, maxFaces: MAX_FACES })
    tx.setMesh(o.id, r.mesh)
    if (r.stopped) tx.warnings.push(`"${o.id}" se quedó en ${r.mesh.nf} caras, el máximo: hay aristas de más de ${p.size} m.`)
    tx.focus(o.id)
    return { id: o.id, verts: r.mesh.nv, faces: r.mesh.nf }
  },
})

defineOp({
  name: "mesh.displace",
  label: "Dar relieve",
  loose: ["mask", "height"],
  summary: "Relieve de verdad en la geometría (no solo en el dibujo): empuja la superficie según una máscara, la misma gramática que las capas de los materiales. Rocas, terrenos, estuco, corteza, arrugas, ladrillos que sobresalen, almohadillado. Primero parte la malla en triángulos de `detail`.",
  params: {
    target: S.ref("Objeto de malla."),
    mask: S.any('Dibujo de 0 a 1: "noise", { noise: { size: 0.1, octaves: 5 } }, { cells: {…} }, { bricks: {…} }… (help { topic: "masks" }).', { optional: true }),
    height: S.num("Metros que sale la superficie donde la máscara vale 1 (negativo = se hunde).", { optional: true }),
    layers: S.any("Varios relieves sumados en un solo empujón, en vez de mask y height: [{ mask, height, mid?, where? }, …]. De lo grande a lo fino (bultos, grietas, estrías, grano). Uno detrás de otro, el segundo empujaría las paredes de las grietas del primero unas contra otras y se cruzarían.", { optional: true }),
    mid: S.num("Valor de la máscara que no se mueve: 0 = solo sale, 0.5 = la mitad sube y la otra baja.", { default: 0, min: 0, max: 1 }),
    where: S.any("Otra máscara que dice dónde actúa: donde vale 0, ni sube ni baja, y el borde se difumina. Meterla con `and` en `mask` no es lo mismo: con `mid`, lo de fuera se hundiría.", { optional: true }),
    detail: S.num("Tamaño de los triángulos en metros. Por defecto, unos 40 000 en total; pide menos de la mitad del detalle más fino del dibujo.", { optional: true, min: 1e-6 }),
    direction: S.vec3("Dirección fija en el mundo, en vez de hacia fuera (terrenos: [0, 0, 1]).", { optional: true }),
    faces: S.faces("Limitar a estas caras."),
  },
  examples: [
    { target: "roca", mask: { noise: { size: 0.3, octaves: 6 } }, height: 0.12, mid: 0.5 },
    { target: "terreno", mask: { noise: { size: 4, octaves: 7 }, power: 2 }, height: 1.5, direction: [0, 0, 1], detail: 0.05 },
    { target: "corteza", detail: 0.002, layers: [{ mask: { noise: { size: 0.1 } }, height: 0.01, mid: 0.5 }, { mask: { noise: { size: 0.03, type: "ridged", stretch: 5, along: [0, 0, 1] }, power: 3 }, height: -0.012 }, { mask: { noise: { size: 0.006 } }, height: 0.002 }] },
  ],
  run(tx, p) {
    const o = tx.meshObj(p.target), only = p.faces ? pick(o, p.faces) : undefined
    const layers = reliefs(p), size = p.detail ?? autoDetail(o.mesh, 40_000, only)
    const r = refine(o.mesh, size, { mask: only, maxFaces: MAX_FACES })
    if (r.stopped) tx.warnings.push(`"${o.id}" llegó al máximo de ${MAX_FACES} caras antes de bajar a ${size} m.`)
    const mark = only && refinedFaces(r, only)
    // La altura va en metros del mundo aunque el objeto esté escalado
    const w = worldMatrix(tx.state, o), scale = [0, 1, 2].map((c) => Math.hypot(w[c * 4], w[c * 4 + 1], w[c * 4 + 2]) || 1) as Vec3
    const d = displace(r.mesh, shapeOf(tx.state, o, r.mesh), { layers, ...(p.direction ? { direction: v3.norm(m4.dir(m4.invert(w), p.direction)) } : {}), only: mark, scale })
    tx.warnings.push(...d.warnings)
    tx.setMesh(o.id, d.mesh)
    if (o.smooth > 0 && o.smooth < 60) tx.update(o.id, { smooth: 60 })
    if (mark) selectionFocus(tx, tx.obj(o.id) as never, mark)
    else tx.focus(o.id)
    const b = d.mesh.bbox()
    return { id: o.id, faces: d.mesh.nf, detail: r3(size), moved: [r3(d.low), r3(d.high)], min: rv(b.min), max: rv(b.max) }
  },
})

/** Los relieves pedidos: uno con mask y height, o la lista. */
function reliefs(p: Record<string, any>): Bump[] {
  const example = { op: "mesh.displace", target: "roca", layers: [{ mask: { noise: { size: 0.3 } }, height: 0.1, mid: 0.5 }, { mask: { noise: { size: 0.03 } }, height: 0.01 }] }
  if (p.layers === undefined) {
    if (p.mask === undefined || p.height === undefined) throw new KultureError("bad_params", `Falta \`${p.mask === undefined ? "mask" : "height"}\`: el dibujo y los metros que sale, o varios de una vez en \`layers\`.`, { path: p.mask === undefined ? "mask" : "height", example })
    return [{ mask: normalizeMask(p.mask, "mask"), height: p.height, mid: p.mid, ...(p.where !== undefined ? { where: normalizeMask(p.where, "where") } : {}) }]
  }
  if (p.mask !== undefined || p.height !== undefined) throw new KultureError("bad_params", "O un relieve con `mask` y `height`, o varios en `layers`: las dos cosas no.", { path: "layers", example })
  if (!Array.isArray(p.layers) || !p.layers.length || p.layers.length > 12) throw new KultureError("bad_params", "`layers` es una lista de 1 a 12 relieves.", { path: "layers", example })
  return p.layers.map((l: any, i: number) => {
    const known = ["mask", "height", "mid", "where"], extra = l && typeof l === "object" ? Object.keys(l).find((k) => !known.includes(k)) : undefined
    if (extra) throw new KultureError("bad_params", `layers[${i}] no admite "${extra}".`, { path: `layers[${i}].${extra}`, hint: `Cada relieve lleva mask, height y, si se quiere, mid y where.${suggest(extra, known)}`, example })
    if (!l || typeof l.height !== "number" || !Number.isFinite(l.height) || l.mask === undefined || (l.mid !== undefined && !(typeof l.mid === "number" && l.mid >= 0 && l.mid <= 1))) throw new KultureError("bad_params", `layers[${i}] es { mask, height, mid? }, con height en metros y mid de 0 a 1.`, { path: `layers[${i}]`, received: l, example })
    return { mask: normalizeMask(l.mask, `layers[${i}].mask`), height: l.height, mid: l.mid ?? p.mid, ...((l.where ?? p.where) !== undefined ? { where: normalizeMask(l.where ?? p.where, l.where !== undefined ? `layers[${i}].where` : "where") } : {}) }
  })
}

/** La superficie de un objeto en metros del mundo, con la máscara que dice dónde caen más puntos. */
function ground(tx: Tx, p: Record<string, any>) {
  const o = tx.meshObj(p.on), mesh = evaluatedMesh(o), world = mesh.transformed(worldMatrix(tx.state, o)), only = p.faces ? selectFaces(mesh, p.faces) : undefined
  if (only && !countMask(only)) throw new KultureError("empty_selection", `La selección \`faces\` no casa con ninguna cara de "${o.id}".`, { path: "faces", hint: `Regiones de "${o.id}": ${Object.keys(mesh.regionCounts()).join(", ")}.` })
  let area = 0
  for (let f = 0; f < world.nf; f++) if (!only || only[f]) area += world.faceArea(f)
  let value: ((t: number, a: number, b: number, c: number) => number) | undefined
  if (p.mask !== undefined) {
    const field = maskOn(shapeOf(tx.state, o, mesh), normalizeMask(p.mask, "mask")), { positions: P, normals: N } = field.tri
    tx.warnings.push(...field.warnings)
    value = (t, a, b, c) => {
      const i = t * 9, mix = (v: Float32Array, k: number) => v[i + k] * a + v[i + 3 + k] * b + v[i + 6 + k] * c
      return field.at(mix(P, 0), mix(P, 1), mix(P, 2), mix(N, 0), mix(N, 1), mix(N, 2), t)
    }
  }
  return { o, world, only, area, value }
}
const groundParams = {
  on: S.ref("Superficie donde se reparten."),
  faces: S.faces("Limitar a estas caras."),
  mask: S.any('Dónde salen más: una máscara como las de los materiales, de 0 (nada) a 1 (todo). Ejemplo: { noise: { size: 0.5 }, coverage: 0.6 }.', { optional: true }),
  seed: S.int("Otra semilla da otro reparto.", { default: 1 }),
}

/** Las copias ya puestas, en una sola malla con los materiales de todas. */
function joined(tx: Tx, p: Record<string, any>, roots: Obj[], placed: { o: Obj; m: Mat4 }[], copies: number) {
  const slots: string[] = [], shapes = new Map(placed.map(({ o }) => [o, evaluatedMesh(o)])), slotOf = (id: string): number => { const k = slots.indexOf(id); return k < 0 ? slots.push(id) - 1 : k }
  let nv = 0, nf = 0, nc = 0
  for (const { o } of placed) { const m = shapes.get(o)!; nv += m.nv; nf += m.nf; nc += m.FV.length }
  if (nf > 12e6) throw new KultureError("too_heavy", `Saldrían ${nf} caras (máximo 12 millones).`, { path: "count", hint: "Con originales más ligeros (mesh.decimate) o menos copias." })
  const P = list(Float64Array, nv * 3), FO = list(Int32Array, nf + 1), FV = list(Int32Array, nc), FR = list(Uint16Array, nf), FM = list(Uint16Array, nf), regions = [""]
  let v = 0, f = 0, c = 0
  for (const { o, m } of placed) {
    const s = shapes.get(o)!, own = s.regions.map((r) => { const k = regions.indexOf(r); return k < 0 ? regions.push(r) - 1 : k }), mine = (o.materials.length ? o.materials : ["default"]).map(slotOf), flip = m4.det3(m) < 0
    for (let i = 0; i < s.nv; i++) {
      const x = s.P[i * 3], y = s.P[i * 3 + 1], z = s.P[i * 3 + 2]
      for (let k = 0; k < 3; k++) P[(v + i) * 3 + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]
    }
    for (let i = 0; i < s.nf; i++) {
      const a = s.FO[i], n = s.FO[i + 1] - a
      for (let k = 0; k < n; k++) FV[c + k] = v + s.FV[a + (flip ? n - 1 - k : k)]
      c += n
      FR[f] = own[s.FR[i]] ?? 0
      FM[f] = mine[s.FM[i]] ?? mine[0]
      FO[++f] = c
    }
    v += s.nv
  }
  const mesh = new PolyMesh(P, FO, FV, FR, FM, regions)
  if (!p.keep) for (const root of roots) for (const o of [root, ...descendants(tx.state, root.id)]) tx.update(o.id, o === root ? { visible: false } : {})
  if (copies < p.count) tx.warnings.push(`Han cabido ${copies} de ${p.count} copias${p.spacing ? ` con ${p.spacing} m de separación` : ""}.`)
  const o = tx.add({ name: p.name ?? `${roots[0].name}.repartido`, mesh, materials: slots.filter((id) => id !== "default" || slots.length > 1), smooth: Math.max(...placed.map(({ o }) => o.smooth)) })
  tx.focus(o.id)
  return { id: o.id, copies, faces: mesh.nf }
}

defineOp({
  name: "object.scatter",
  label: "Repartir copias",
  summary: "Reparte copias de uno o varios objetos (o grupos) por una superficie, sin que se monten: piedras, árboles, hojas caídas, tornillos, migas, setas. Cada copia sale con su giro y su tamaño. Quedan dentro de un grupo; el original se oculta.",
  params: {
    source: S.refs("Qué se copia. Con varios, a cada sitio le toca uno al azar."),
    ...groundParams,
    name: S.str("Nombre del grupo.", { optional: true }),
    count: S.int("Cuántas copias. Si no caben con `spacing`, salen menos. Con `join`, hasta 200 000.", { default: 50, min: 1, max: 200_000 }),
    spacing: S.num("Separación mínima entre copias, en metros.", { default: 0, min: 0 }),
    scale: S.vec2("Tamaño mínimo y máximo de cada copia.", { default: [0.8, 1.2] }),
    align: S.num("0 = siempre de pie; 1 = perpendicular a la superficie.", { default: 0, min: 0, max: 1 }),
    turn: S.bool("Giro al azar sobre su eje.", { default: true }),
    sink: S.num("Cuánto se hunde en la superficie, en metros.", { default: 0 }),
    keep: S.bool("Dejar visible el original.", { default: false }),
    join: S.bool("Todas en una sola malla, en vez de un objeto cada una: para miles de cosas pequeñas que nadie va a mover (migas, grava, terrones). Se rueda mucho más deprisa.", { default: false }),
  },
  examples: [{ source: ["piedra1", "piedra2"], on: "terreno", count: 120, spacing: 0.3, scale: [0.4, 1.4], align: 0.6, sink: 0.03, name: "piedras" }],
  run(tx, p) {
    if (p.source.includes(p.on)) throw new KultureError("bad_params", "La superficie no puede ser también lo que se reparte.", { path: "source" })
    const g = ground(tx, p), spots = spread(g.world, { count: p.count, spacing: p.spacing || undefined, seed: p.seed, mask: g.only, value: g.value })
    if (!spots.length) throw new KultureError("empty_selection", "No ha caído ninguna copia: la máscara o las caras no dejan sitio.", { path: "mask" })
    // Cada original, apoyado en su base y centrado, con todo lo que cuelga de él
    const tools = new Set([...liveTools(tx.objects).values()].flat())
    const kits = (p.source as string[]).map((id) => {
      const root = tx.obj(id), whole = [root, ...descendants(tx.state, id)].filter((o) => o.kind !== "empty"), b = worldBox(tx.state, root)
      // Lo que lleva oculto (la herramienta de una booleana viva) no se copia, salvo que esté todo oculto
      const seen = whole.filter((o) => isShown(tx.state, o, id)), all = seen.length ? seen : whole.filter((o) => !tools.has(o.id))
      if (!boxValid(b)) throw new KultureError("bad_params", `"${id}" no tiene geometría que copiar.`, { path: "source" })
      const foot = m4.translation([-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]])
      return { root, parts: all.map((o) => ({ o, m: m4.mul(foot, worldMatrix(tx.state, o)), modifiers: freezeLinks(o.modifiers) })) }
    })
    const total = spots.reduce((s, _, i) => s + kits[Math.floor(rnd(i, 21, p.seed) * kits.length)].parts.length, 0)
    if (p.join) {
      const placed = spots.flatMap((s, i) => {
        const kit = kits[Math.floor(rnd(i, 21, p.seed) * kits.length)], size = p.scale[0] + (p.scale[1] - p.scale[0]) * rnd(i, 22, p.seed)
        const at = standOn(s, p.align, p.turn ? rnd(i, 23, p.seed) * 2 * Math.PI : 0, size, p.sink)
        return kit.parts.filter(({ o }) => o.kind === "mesh").map(({ o, m }) => ({ o, m: m4.mul(at, m) }))
      })
      return joined(tx, p, kits.map((k) => k.root), placed, spots.length)
    }
    if (p.count > 5000) throw new KultureError("bad_params", "Más de 5000 copias sueltas son demasiados objetos.", { path: "count", hint: "Con join: true van todas en una malla." })
    if (total > 20_000) throw new KultureError("bad_params", `Saldrían ${total} objetos (máximo 20 000).`, { path: "count", hint: "Une las piezas del original con object.join, o pide menos copias." })
    const group = tx.add({ name: p.name ?? `${kits[0].root.name}.repartido`, kind: "empty", t: boxCenter(worldBox(tx.state, g.o)) })
    spots.forEach((s, i) => {
      const kit = kits[Math.floor(rnd(i, 21, p.seed) * kits.length)], size = p.scale[0] + (p.scale[1] - p.scale[0]) * rnd(i, 22, p.seed)
      const at = standOn(s, p.align, p.turn ? rnd(i, 23, p.seed) * 2 * Math.PI : 0, size, p.sink)
      for (const { o, m, modifiers } of kit.parts) {
        const { t, r, s } = m4.decompose(m4.mul(at, m))
        const c = tx.add({ name: o.name, kind: o.kind, visibleTo: o.visibleTo, role: o.role, mesh: o.mesh, texFrame: o.texFrame, pattern: o.pattern, uv: o.uv, sheets: o.sheets, marks: o.marks, morphs: o.morphs, light: o.light, volume: o.volume, curve: o.curve, source: o.source, t: v3.sub(t, group.t), r, s, parent: group.id, materials: [...o.materials], smooth: o.smooth, tags: [...o.tags] })
        if (modifiers.length) tx.update(c.id, { modifiers })
      }
    })
    if (!p.keep) for (const { root } of kits) for (const o of [root, ...descendants(tx.state, root.id)]) tx.update(o.id, o === root ? { visible: false } : {})
    if (spots.length < p.count) tx.warnings.push(`Han cabido ${spots.length} de ${p.count} copias${p.spacing ? ` con ${p.spacing} m de separación` : ""}.`)
    tx.focus(group.id)
    return { id: group.id, copies: spots.length, objects: total }
  },
})

/** Un sitio: dónde, cuánto gira sobre su eje, a qué tamaño y hacia dónde se inclina. */
function spotOf(q: unknown, i: number, kits: number): { at: Vec3; turn: number; size: Vec3; tilt: [number, number]; which: number | null } {
  const bad = (why: string): never => { throw new KultureError("bad_params", `\`places[${i}]\` ${why}: ${JSON.stringify(q)?.slice(0, 80)}.`, { path: `places[${i}]`, example: { op: "object.plant", source: ["mata1", "mata2"], places: [[0, 0, 0], { at: [1, 0, 0], turn: 40, scale: 1.2, tilt: [5, 0], of: 1 }] } }) }
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v), row = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every(num)
  if (Array.isArray(q)) return (q.length === 3 || q.length === 4 || q.length === 5) && q.every(num) && !(q[4] <= 0) ? { at: [q[0], q[1], q[2]], turn: q[3] ?? 0, size: [q[4] ?? 1, q[4] ?? 1, q[4] ?? 1], tilt: [0, 0], which: null } : bad("no es [x, y, z], [x, y, z, giro] ni [x, y, z, giro, tamaño]")
  const { at, turn = 0, scale = 1, tilt = [0, 0], of = null, ...rest } = (q ?? {}) as Record<string, unknown>
  if (Object.keys(rest).length || !row(at, 3) || !num(turn) || !(num(scale) || row(scale, 3)) || !row(tilt, 2)) return bad("no es { at, turn, scale, tilt, of }")
  if (of !== null && !(Number.isInteger(of) && (of as number) >= 0 && (of as number) < kits)) return bad(`pide un original que no hay: \`of\` va de 0 a ${kits - 1}`)
  const size = (num(scale) ? [scale, scale, scale] : scale) as Vec3
  return size.every((x) => x > 0) ? { at: at as Vec3, turn: turn as number, size, tilt: tilt as [number, number], which: of as number | null } : bad("tiene un tamaño que no es mayor que 0")
}
const PLACES = 60_000
defineOp({
  name: "object.plant",
  label: "Plantar copias",
  summary: "Pone una copia en cada sitio de una lista, con su giro, su tamaño y su inclinación: cuando los sitios los calcula un guion (una hilera de postes por un camino, hierba donde diga una cuenta, los radios de una rueda). Comparten la forma: miles pesan como una. Quedan dentro de un grupo; el original se oculta. Para repartir al azar por una superficie, object.scatter.",
  params: {
    source: S.refs("Qué se copia: uno o varios objetos, cada uno de una sola malla. Con varios, al azar o el que diga `of`."),
    places: S.any("Los sitios: [x, y, z], [x, y, z, giro] o [x, y, z, giro, tamaño], o { at, turn: grados sobre su eje, scale: número o [x, y, z], tilt: grados en X y en Y, of: cuál de `source`, desde 0 }. Ahí va el origen del original."),
    name: S.str("Nombre del grupo.", { optional: true }),
    seed: S.int("Con varios originales, otra semilla los reparte de otra manera.", { default: 1 }),
    keep: S.bool("Dejar visible el original.", { default: false }),
  },
  examples: [{ source: "poste", places: [[0, 0, 0], [0, 25, 0.4], [1, 50, 0.9]], name: "postes" }, { source: ["mata1", "mata2"], places: [[0, 0, 0, 30, 1.1], { at: [0.4, 0.1, 0], turn: 80, scale: [1, 1, 1.4], tilt: [6, -3], of: 1 }], name: "hierba" }],
  run(tx, p) {
    if (!Array.isArray(p.places) || !p.places.length) throw new KultureError("bad_params", "`places` es una lista de sitios.", { path: "places", example: { op: "object.plant", source: "poste", places: [[0, 0, 0], [0, 25, 0]] } })
    if (p.places.length > PLACES) throw new KultureError("bad_params", `Son ${p.places.length} copias (máximo ${PLACES}).`, { path: "places", hint: "Junta varias en un original: una mata de cien hojas, y no cien hojas sueltas." })
    const kits = (p.source as string[]).map((id) => {
      const o = tx.obj(id)
      if (o.kind !== "mesh" || !o.mesh) throw new KultureError("bad_params", `"${id}" no es una malla: object.plant copia mallas sueltas.`, { path: "source", hint: "Un grupo se junta antes con object.join, o se copia con object.duplicate." })
      return { o, m: m4.compose([0, 0, 0], o.r, o.s), modifiers: freezeLinks(o.modifiers) }
    })
    const group = tx.add({ name: p.name ?? `${kits[0].o.name}.puesto`, kind: "empty", t: [0, 0, 0] })
    ;(p.places as unknown[]).forEach((q, i) => {
      const spot = spotOf(q, i, kits.length), { o, m, modifiers } = kits[spot.which ?? Math.floor(rnd(i, 21, p.seed) * kits.length)]
      const { t, r, s } = m4.decompose(m4.mul(m4.mul(m4.compose(spot.at, [spot.tilt[0], spot.tilt[1], 0], [1, 1, 1]), m4.compose([0, 0, 0], [0, 0, spot.turn], spot.size)), m))
      const c = tx.add({ name: o.name, kind: o.kind, visibleTo: o.visibleTo, role: o.role, mesh: o.mesh, texFrame: o.texFrame, pattern: o.pattern, uv: o.uv, sheets: o.sheets, marks: o.marks, morphs: o.morphs, light: o.light, volume: o.volume, curve: o.curve, source: o.source, t: v3.sub(t, group.t), r, s, parent: group.id, materials: [...o.materials], smooth: o.smooth, tags: [...o.tags] })
      if (modifiers.length) tx.update(c.id, { modifiers })
    })
    if (!p.keep) for (const { o } of kits) tx.update(o.id, { visible: false })
    tx.focus(group.id)
    return { id: group.id, copies: p.places.length }
  },
})

defineOp({
  name: "mesh.strands",
  label: "Crear fibras",
  summary: "Miles de fibras sobre una superficie, en una sola malla: césped, pelo de alfombra, pelaje, cerdas, musgo, espigas. Elige el largo y el ancho reales: una hierba mide 0.05 × 0.003; el pelo de una alfombra, 0.012 × 0.002. Región: strand.",
  params: {
    name: S.str("Nombre del objeto.", { optional: true }),
    material: S.mat("Material de las fibras.", { optional: true }),
    ...groundParams,
    length: S.num("Largo de cada fibra, en metros.", { min: 1e-5 }),
    width: S.num("Ancho en la base, en metros.", { min: 1e-6 }),
    density: S.num("Fibras por metro cuadrado. Por defecto, las que hacen falta para tapar la superficie.", { optional: true, min: 0.01 }),
    count: S.int("Número de fibras, en vez de density.", { optional: true, min: 1, max: 300_000 }),
    shape: S.enum(["ribbon", "round"], "ribbon: cinta plana (hierba). round: con volumen (lana, pelo).", { default: "ribbon" }),
    tip: S.num("Ancho de la punta respecto a la base: 0 acaba en punta, 1 igual de ancha.", { default: 0, min: 0, max: 3 }),
    segments: S.int("Tramos: 1 rectas, 3 o más para que se doblen.", { default: 3, min: 1, max: 16 }),
    vary: S.num("Cuánto cambia el largo de una a otra, de 0 a 1.", { default: 0.4, min: 0, max: 1 }),
    lean: S.num("Inclinación al azar, en grados.", { default: 20, min: 0, max: 80 }),
    comb: S.vec3("Hacia dónde se peinan: [0.5, 0, 0] las echa hacia +X.", { default: [0, 0, 0] }),
    bend: S.num("Cuánto se doblan de la base a la punta, en grados.", { default: 40, min: -360, max: 360 }),
    clump: S.num("Tamaño de los mechones en metros (0 = sin ellos).", { default: 0, min: 0 }),
  },
  ahead: { home: import.meta.url, leaves: "object", worth: () => true },
  examples: [{ name: "cesped", on: "jardin", faces: "surface", length: 0.05, width: 0.003, density: 9000, clump: 0.08, material: "hierba" }, { name: "pelo", on: "alfombra", faces: "top", length: 0.012, width: 0.0025, shape: "round", tip: 0.8, segments: 2, lean: 25, bend: 20 }],
  run(tx, p) {
    if (p.material) tx.material(p.material)
    const g = ground(tx, p), full = p.density !== undefined ? g.area * p.density : g.area / (p.width * p.length * 0.35)
    const want = p.count ?? Math.round(full), count = Math.min(300_000, Math.max(1, want))
    if (want > count) {
      if (p.density !== undefined) throw new KultureError("bad_params", `Serían ${want} fibras (máximo 300 000) en ${r3(g.area)} m².`, { path: "density", hint: `Con esta superficie, hasta ${Math.floor(300_000 / g.area)} por m². Fibras más anchas tapan lo mismo con menos.` })
      tx.warnings.push(`Para tapar ${r3(g.area)} m² harían falta ${want} fibras; hay 300 000. Más anchas o más largas taparían mejor.`)
    }
    const at = boxCenter(worldBox(tx.state, g.o)), { material: _, name: __, ...how } = p, { mesh, many } = memo("fibras", { world: g.world, only: g.only, value: g.value, count, at, how }, () => {
      const spots = spread(g.world, { count, seed: p.seed, mask: g.only, value: g.value })
      return { mesh: strands(spots.map((s) => ({ ...s, p: v3.sub(s.p, at) })), p as never), many: spots.length }
    })
    if (!many) throw new KultureError("empty_selection", "No ha salido ninguna fibra: la máscara o las caras no dejan sitio.", { path: "mask" })
    const o = tx.add({ name: p.name ?? "fibras", mesh, t: at, materials: p.material ? [p.material] : [], smooth: 60, tags: ["strands"] })
    tx.focus(o.id)
    const b = worldBox(tx.state, o)
    return { id: o.id, strands: many, perSquareMetre: Math.round(many / g.area), faces: mesh.nf, min: rv(b.min), max: rv(b.max) }
  },
})
