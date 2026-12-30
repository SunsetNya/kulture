// Repartir un objeto en varios, y elegir sobre qué punto gira cada uno.

import { type Mat4, type Vec3, boxCenter, boxValid, m4, rv, sig, v3 } from "../math/vec.ts"
import { SIDE_NAMES, anchorPoint } from "../core/anchor.ts"
import { type Obj, DEFAULT_MATERIAL, children, evaluatedMesh, worldBox, worldCurve, worldMatrix } from "../core/doc.ts"
import { bakeCurve } from "../mesh/curve.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { MANY, idRanges } from "../core/families.ts"
import { selecting } from "../core/live.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { into, keepingKids, moveWith, spotsWith } from "../core/tree.ts"
import { countMask } from "../mesh/edit.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { cornersOf, loose, part, shells, solids } from "../mesh/pieces.ts"
import { selectEdges } from "../mesh/select.ts"
import { patch } from "../mesh/around.ts"
import { pick } from "./util.ts"

// ------------------------------------------------------------------ el punto de giro

const PIVOT = '"center" (el centro), "base" (el centro de abajo), un lado o una esquina suya ("left", "top", "bottom-front"…), "mass" (el centro de masas), "world" (el origen del mundo), un punto del mundo [x, y, z] o { object: "eje" } (el punto de giro de otro)'

/** Un punto del mundo, dicho de cualquiera de esas maneras. */
function spotFor(tx: Tx, o: Obj, to: unknown): Vec3 {
  const bad = (): never => { throw new KultureError("bad_params", `El punto de giro es ${PIVOT}.`, { path: "to", received: to, hint: typeof to === "string" ? suggest(to, ["center", "base", "mass", "world", ...SIDE_NAMES]) || undefined : undefined, example: { op: "object.pivot", target: o.id, to: "left" } }) }
  if (Array.isArray(to)) return to.length === 3 && to.every((x) => typeof x === "number" && Number.isFinite(x)) ? (to as unknown as Vec3) : bad()
  if (to && typeof to === "object" && typeof (to as { object?: unknown }).object === "string") return m4.point(worldMatrix(tx.state, tx.obj(tx.named((to as { object: string }).object))), [0, 0, 0])
  if (typeof to !== "string") return bad()
  if (to === "world") return [0, 0, 0]
  const box = worldBox(tx.state, o)
  if (!boxValid(box)) throw new KultureError("wrong_kind", `"${o.id}" no tiene geometría: di un punto del mundo, [x, y, z].`, { path: "to" })
  if (to === "mass" && o.curve) return alongOf(worldCurve(tx.state, o).route.points, !!o.curve.closed)
  if (to === "mass") return massOf(evaluatedMesh(o), worldMatrix(tx.state, o)) ?? boxCenter(box)
  if (to === "base") return anchorPoint(box, "bottom")
  return to === "center" || to.split(/[-_ ]+/).every((s) => s === "center" || SIDE_NAMES.includes(s)) ? anchorPoint(box, to) : bad()
}
/** El centro de una curva como si fuera un alambre: cada tramo pesa lo que mide. */
function alongOf(p: readonly Vec3[], closed: boolean): Vec3 {
  let c: Vec3 = [0, 0, 0], long = 0
  for (let i = 0; i < p.length - (closed ? 0 : 1); i++) { const q = p[(i + 1) % p.length], l = v3.dist(p[i], q); long += l; c = v3.add(c, v3.scale(v3.add(p[i], q), l / 2)) }
  return long ? v3.scale(c, 1 / long) : p[0]
}
/** El centro de masas de un sólido, o el de su superficie si está abierto. */
function massOf(m: PolyMesh, w: Mat4): Vec3 | null {
  const closed = !m.edges().tally.open
  let total = 0, c: Vec3 = [0, 0, 0]
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f), a = m.vert(v[0])
    for (let i = 1; i + 1 < v.length; i++) {
      const b = m.vert(v[i]), d = m.vert(v[i + 1]), k = closed ? v3.dot(a, v3.cross(b, d)) / 6 : v3.len(v3.cross(v3.sub(b, a), v3.sub(d, a))) / 2
      total += k
      c = v3.add(c, v3.scale(v3.add(v3.add(a, b), d), k / (closed ? 4 : 3)))
    }
  }
  return Math.abs(total) > 1e-18 ? m4.point(w, v3.scale(c, 1 / total)) : null
}

/** Lleva el origen de un objeto a un punto del mundo sin que nada se mueva a la vista. `axes`: además, hacia dónde quedan sus ejes (giro en el mundo, en grados). */
export function movePivot(tx: Tx, id: string, at: Vec3, axes?: Vec3): Vec3 {
  const o = tx.obj(id), W = worldMatrix(tx.state, o), was: Vec3 = [W[12], W[13], W[14]], next: Mat4 = axes ? m4.compose(at, axes, [1, 1, 1]) : ([...W.slice(0, 12), ...at, 1] as unknown as Mat4), baked = m4.mul(m4.invert(next), W)
  keepingKids(tx, id, () => {
    const parent = o.parent ? worldMatrix(tx.state, tx.obj(o.parent)) : m4.identity(), local = m4.mul(m4.invert(parent), next), d = axes ? m4.decompose(local) : null
    // Su sitio, dicho para su padre. Sin cambiar los ejes, el giro y el tamaño son los mismos
    const place = d ? { t: d.t, r: m4.toEuler(m4.compose([0, 0, 0], d.r, [1, 1, 1])), s: d.s } : { t: [local[12], local[13], local[14]] as Vec3, r: o.r, s: o.s }
    const motion = o.motion ? { motion: moveWith(tx, o, m4.identity(), baked) } : {}
    tx.update(id, { ...(o.mesh ? into(o, W, baked, next) : o.curve ? { curve: bakeCurve(o.curve, baked) } : {}), ...place, ...motion })
  })
  if (o.mesh) spotsWith(tx, id, baked)
  return was
}

defineOp({
  name: "object.pivot",
  label: "Cambiar el punto de giro",
  summary: "Cambia el origen de un objeto (el punto sobre el que gira y crece) sin que se mueva nada a la vista: ni él, ni lo que cuelga de él, ni sus texturas, ni sus animaciones. La bisagra de una puerta, el centro de una rueda, la base de un árbol. Con varios, cada uno el suyo.",
  params: {
    target: S.refs("Objeto u objetos."),
    to: S.any(`A dónde: ${PIVOT}.`),
    axes: S.vec3('Además, hacia dónde quedan sus ejes: su giro en el mundo, en grados. [0, 0, 0] los deja como los del mundo, con la pieza como esté.', { optional: true }),
  },
  examples: [{ target: "puerta", to: "left" }, { target: ["rueda.1", "rueda.2"], to: "center" }, { target: "aguja", to: { object: "eje" } }, { target: "rampa", to: "base", axes: [0, 0, 0] }],
  run(tx, p) {
    const out = (p.target as string[]).map((id) => {
      const o = tx.obj(id)
      if (o.light || o.camera) throw new KultureError("wrong_kind", `"${o.id}" es ${o.light ? "una luz" : "una cámara"}: no tiene más punto que el suyo.`, { hint: "Muévela con object.transform." })
      if (o.clay || o.volume) throw new KultureError("wrong_kind", `El punto de giro se cambia en mallas, curvas y grupos; "${o.id}" es ${o.clay ? "arcilla (hornéala antes con clay.bake)" : "humo"}.`)
      if (o.rig) throw new KultureError("wrong_kind", `"${o.id}" es un esqueleto: su origen es el de sus huesos.`, { hint: "Cuélgalo de un grupo (object.empty { at, children }) y gira el grupo." })
      if (p.axes && !o.mesh && !o.curve && children(tx.state, o.id).length === 0) throw new KultureError("no_effect", `"${o.id}" está vacío: gíralo con object.transform.`)
      const at = spotFor(tx, o, p.to), was = movePivot(tx, o.id, at, p.axes)
      return { id: o.id, pivot: rv(at), moved: rv(v3.sub(at, was)) }
    })
    tx.focus(out[0].id)
    return out.length === 1 ? out[0] : { objects: out }
  },
})

// ------------------------------------------------------------------ separar

/** Lo de un objeto que va por vértices o por esquinas, para unas caras suyas: sus fotos, sus marcas, su dibujo, sus gestos y sus pesos, tal como estaban. */
function sharesOf(o: Obj & { mesh: PolyMesh }, piece: PolyMesh, faces: readonly number[]): Partial<Obj> {
  const m = o.mesh, { corner, vert } = cornersOf(m, faces), out: { -readonly [K in keyof Obj]?: Obj[K] } = {}
  if (o.uv?.mesh === m) { const data = new Float32Array(corner.length * 2); for (let i = 0; i < corner.length; i++) (data[i * 2] = o.uv.data[corner[i] * 2]), (data[i * 2 + 1] = o.uv.data[corner[i] * 2 + 1]); out.uv = { data, mesh: piece } }
  if (o.marks?.FV === m.FV) out.marks = { FV: piece.FV, of: Object.fromEntries(Object.entries(o.marks.of).map(([k, l]) => [k, Float32Array.from(vert, (v) => l[v])])) }
  if (o.pattern?.FV === m.FV) { const P = new Float64Array(vert.length * 3); for (let i = 0; i < vert.length; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = o.pattern.P[vert[i] * 3 + k]; out.pattern = { P, FV: piece.FV } }
  if (o.morphs?.mesh === m && !o.morphs.take) {
    const at = new Map<number, number>()
    vert.forEach((v, i) => at.set(v, i))
    out.morphs = { ...o.morphs, mesh: piece, keys: Object.fromEntries(Object.entries(o.morphs.keys).map(([k, x]) => { const own: number[] = [], d: number[] = []; for (let i = 0; i < x.at.length; i++) { const v = at.get(x.at[i]); if (v !== undefined) (own.push(v), d.push(x.d[i * 3], x.d[i * 3 + 1], x.d[i * 3 + 2])) } return [k, { ...x, at: own, d }] })) }
  }
  // Los pesos automáticos salen de la forma entera: calculados otra vez de cada trozo, las dos orillas del corte irían por su lado al doblarse. Se quedan los que tenía
  if (o.skin && o.skin.n === m.nv && !o.modifiers.length) { const idx = new Uint16Array(vert.length * 4), w = new Float32Array(vert.length * 4); for (let i = 0; i < vert.length; i++) for (let k = 0; k < 4; k++) (idx[i * 4 + k] = o.skin.idx[vert[i] * 4 + k]), (w[i * 4 + k] = o.skin.w[vert[i] * 4 + k]); const { smooth: _s, without: _w, ...bound } = o.skin; out.skin = { ...bound, mode: bound.mode === "auto" ? "own" : bound.mode, n: vert.length, idx, w } }
  return out as Partial<Obj>
}

defineOp({
  name: "mesh.separate",
  label: "Separar en objetos",
  summary:
    "Reparte una malla en varios objetos, cada uno en su sitio y con todo lo suyo: materiales, fotos, esqueleto y movimiento. `by` dice cómo: piezas sueltas (loose), por material, por región, por cantos vivos (sharp) o las caras que elijas (`faces`). Hace falta casi siempre que se trae un modelo de fuera. Cada pieza nueva gira sobre su centro; el objeto se queda con la mayor. Las piezas iguales comparten malla.",
  params: {
    target: S.ref("Objeto de malla."),
    by: S.enum(["loose", "material", "region", "sharp"], "loose: lo que no está unido por ningún punto; material: un objeto por material; region: uno por región con nombre; sharp: se parte por las aristas de más de `angle` grados (las caras de un dado).", { optional: true }),
    faces: S.faces("En vez de `by`, las caras que salen a un objeto nuevo."),
    angle: S.num("sharp: grados.", { default: 30, min: 1, max: 179 }),
    smallest: S.num("Las piezas que midan menos que esto de lado a lado, en metros, se quedan en el objeto en vez de salir cada una por su cuenta (tornillos, migas).", { optional: true, min: 0 }),
    copy: S.bool("Con `faces`: saca una copia y deja también las suyas donde estaban.", { default: false }),
    pivot: S.any('Sobre qué punto gira cada pieza nueva: "center", "base", "mass", un lado, o "keep", el mismo que el objeto.', { default: "center" }),
    name: S.str("Nombre de las piezas (con varias: nombre, nombre.2…). Por material o por región, si no se dice, se llaman como él.", { optional: true }),
  },
  examples: [{ target: "coche", by: "loose", smallest: 0.02 }, { target: "importado", by: "material" }, { target: "caja", faces: "top", name: "tapa" }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target), m = o.mesh
    if ((p.by === undefined) === (p.faces === undefined)) throw new KultureError("bad_params", "Di cómo se separa: `by` (loose, material, region, sharp) o `faces` (unas caras).", { path: "by", example: { op: "mesh.separate", target: o.id, by: "loose" } })
    if (p.copy && p.faces === undefined) throw new KultureError("bad_params", "`copy` va con `faces`.", { path: "copy" })
    if (given.has("angle") && p.by !== "sharp") throw new KultureError("bad_params", '`angle` es de by: "sharp".', { path: "angle" })
    if (o.modifiers.length) throw new KultureError("unsupported", `"${o.id}" tiene modificadores vivos: no se sabe cuáles van con cada pieza.`, { hint: "Hornéalos antes con modifier.apply.", example: { op: "modifier.apply", target: o.id } })
    const sets: { faces: number[]; name: string }[] = [], plain = p.name ?? `${o.id}.pieza`
    if (p.faces !== undefined) {
      const mask = pick(o, p.faces), inside: number[] = []
      if (countMask(mask) === m.nf) throw new KultureError("no_effect", `Esas son todas las caras de "${o.id}": no queda nada de lo que separarlas.`, { hint: "Para otra igual, object.duplicate." })
      for (let f = 0; f < m.nf; f++) if (mask[f]) inside.push(f)
      sets.push({ faces: inside, name: plain })
    } else {
      const of = groupsOf(o, p.by, p.angle), lists = new Map<number, number[]>()
      for (let f = 0; f < m.nf; f++) { const l = lists.get(of.of[f]); if (l) l.push(f); else lists.set(of.of[f], [f]) }
      if (lists.size < 2) throw new KultureError("no_effect", `"${o.id}" es de una pieza: ${{ loose: "todo está unido", material: "lleva un solo material", region: "no tiene más de una región", sharp: `no hay ningún canto cerrado de más de ${p.angle}°` }[p.by as "loose"]}.`, { hint: p.by === "loose" ? 'Prueba por material, por región o por cantos (by: "sharp"), o di qué caras con `faces`.' : undefined })
      // La mayor se queda en el objeto, con su nombre
      const area = m.faceAreas(), all = [...lists].map(([g, faces]) => ({ faces, name: p.name ?? of.name?.(g) ?? plain, area: faces.reduce((s, f) => s + area[f], 0) })).sort((a, b) => b.area - a.area || a.faces[0] - b.faces[0])
      const wide = (faces: readonly number[]): number => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const f of faces) for (const v of m.face(f)) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], m.P[v * 3 + k]); hi[k] = Math.max(hi[k], m.P[v * 3 + k]) } return Math.hypot(...hi.map((x, k) => x - lo[k])) * Math.cbrt(Math.abs(m4.det3(worldMatrix(tx.state, o)))) }
      sets.push(...all.slice(1).filter((s) => p.smallest === undefined || wide(s.faces) >= p.smallest))
      if (!sets.length) throw new KultureError("no_effect", `Todas las piezas de "${o.id}" menos la mayor miden menos de ${p.smallest} m.`, { path: "smallest" })
    }
    if (sets.length > 5000) throw new KultureError("too_heavy", `Saldrían ${sets.length} objetos.`, { hint: "Di con `smallest` cuáles no merecen uno propio." })
    const taken = new Uint8Array(m.nf), made: string[] = [], twins = new Map<string, PolyMesh[]>()
    // Primero todo el reparto, con el objeto como estaba; después se le quitan sus caras
    const parts = sets.map((s) => { const mesh = part(m, s.faces); for (const f of s.faces) taken[f] = 1; return { mesh, name: s.name, own: sharesOf(o, mesh, s.faces) } })
    for (const { mesh, name, own } of parts) {
      const slim = trimmed(o, mesh), c = tx.add({ name, mesh: slim.mesh, parent: o.parent, t: [...o.t], r: [...o.r], s: [...o.s], materials: slim.materials, smooth: o.smooth, texFrame: o.texFrame, uv: own.uv ? { ...own.uv, mesh: slim.mesh } : undefined, marks: own.marks && { ...own.marks, FV: slim.mesh.FV }, pattern: own.pattern && { ...own.pattern, FV: slim.mesh.FV }, morphs: own.morphs && { ...own.morphs, mesh: slim.mesh }, skin: own.skin ?? o.skin, motion: o.motion, tags: [...o.tags], visible: o.visible })
      if (p.pivot !== "keep") { movePivot(tx, c.id, spotFor(tx, tx.obj(c.id), p.pivot)); shareWith(tx, c.id, twins) }
      made.push(c.id)
    }
    if (!p.copy) {
      const rest: number[] = []
      for (let f = 0; f < m.nf; f++) if (!taken[f]) rest.push(f)
      const mesh = part(m, rest)
      tx.update(o.id, { ...sharesOf(o, mesh, rest), mesh })
    }
    tx.focus(made[0])
    const left = tx.meshObj(o.id).mesh, open = left.edges().tally.open - m.edges().tally.open
    if (open > 0) tx.warnings.push(`mesh.separate: "${o.id}" queda con ${open} aristas abiertas por donde estaban unidas las piezas. Para cerrarlas, mesh.fill.`)
    return { id: o.id, pieces: made.length + 1, made: made.length < MANY ? made : idRanges(made), faces: left.nf, ...(p.by === "loose" ? { biggest: sig(left.area()) } : {}) }
  },
})

/** Las cuatro ruedas de un coche, ya centradas, son la misma pieza salvo el redondeo de las cuentas: que usen los mismos puntos, y así pesan como una. */
function shareWith(tx: Tx, id: string, twins: Map<string, PolyMesh[]>): void {
  const o = tx.meshObj(id), m = o.mesh, key = `${m.nv} ${m.nf} ${m.FV.length}`, list = twins.get(key) ?? [], { min, max } = m.bbox(), tol = 1e-9 * (v3.dist(min, max) || 1), same = (a: ArrayLike<number>, b: ArrayLike<number>, e = 0): boolean => { for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > e) return false; return true }
  const twin = list.find((x) => same(x.FV, m.FV) && same(x.FO, m.FO) && same(x.P, m.P, tol))
  if (!twin) { twins.set(key, [...list, m]); return }
  const Kind = m.constructor as new (...a: unknown[]) => PolyMesh, whole = !m.soft && !twin.soft && same(m.FR, twin.FR) && same(m.FM, twin.FM) && m.regions.join() === twin.regions.join(), mesh = whole ? twin : new Kind(twin.P, twin.FO, twin.FV, m.FR, m.FM, m.regions, m.soft)
  tx.update(id, { mesh, ...(o.uv?.mesh === m ? { uv: { ...o.uv, mesh } } : {}), ...(o.marks?.FV === m.FV ? { marks: { ...o.marks, FV: mesh.FV } } : {}), ...(o.pattern?.FV === m.FV ? { pattern: { ...o.pattern, FV: mesh.FV } } : {}), ...(o.morphs?.mesh === m ? { morphs: { ...o.morphs, mesh } } : {}) })
}

/** De qué grupo es cada cara, y cómo se llama cada uno. */
function groupsOf(o: Obj & { mesh: PolyMesh }, by: string, angle: number): { of: ArrayLike<number>; name?: (g: number) => string } {
  const m = o.mesh
  if (by === "material") return { of: m.FM, name: (s) => o.materials[Math.min(s, o.materials.length - 1)] ?? DEFAULT_MATERIAL.id }
  if (by === "region") return { of: m.FR, name: (r) => m.regions[r] || `${o.id}.resto` }
  if (by === "sharp") {
    if (!selecting(o, () => selectEdges(m, { sharp: angle })).size) return { of: new Int32Array(m.nf) }
    const of = new Int32Array(m.nf).fill(-1)
    for (let seed = 0, n = 0; seed < m.nf; seed++) if (of[seed] < 0) { const one = new Uint8Array(m.nf); one[seed] = 1; patch(m, one, angle).forEach((x, f) => { if (x) of[f] = n }); n++ }
    return { of }
  }
  // Un sólido se lleva los huecos que tenga dentro: son suyos, aunque no se toquen
  const s = m.edges().tally.open ? null : shells(m)
  if (!s || !s.volume.some((v) => v < 0)) return { of: loose(m).of }
  const of = s.of.slice(), list = solids(m, s)
  list.forEach((faces, i) => { for (const f of faces) of[f] = i + s.count })
  return { of }
}
/** Una pieza con solo los materiales que lleva. */
function trimmed(o: Obj, mesh: PolyMesh): { mesh: PolyMesh; materials: string[] } {
  if (o.materials.length < 2) return { mesh, materials: [...o.materials] }
  const used = [...new Set(mesh.FM)].sort((a, b) => a - b), last = o.materials.length - 1
  if (used.length === o.materials.length) return { mesh, materials: [...o.materials] }
  const Kind = mesh.constructor as new (...a: unknown[]) => PolyMesh
  return { mesh: new Kind(mesh.P, mesh.FO, mesh.FV, mesh.FR, mesh.FM.map((s) => used.indexOf(s)), mesh.regions, mesh.soft), materials: used.map((s) => o.materials[Math.min(s, last)]) }
}
