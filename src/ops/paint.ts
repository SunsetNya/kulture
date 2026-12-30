// mesh.paint: colores pintados en los vértices de una malla. Se pintan con las máscaras de los materiales, con fórmulas o cara a cara; se ven sin hacer nada más,
// porque el material aprende a usarlos, y viajan en los archivos que los llevan (GLB, FBX, PLY, OBJ).

import { type Tx, defineOp } from "../core/ops.ts"
import { S, normalizeColor } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { DEFAULT_MATERIAL, type Material, type Obj, descendants, nextRev, slug, worldMatrix } from "../core/doc.ts"
import { idRanges } from "../core/families.ts"
import { type Vec3, m4, rv } from "../math/vec.ts"
import { list } from "../core/shared.ts"
import { type PolyMesh, mergeMeshes } from "../mesh/mesh.ts"
import { vertexNormals } from "../mesh/edit.ts"
import { maskOn } from "../mesh/displace.ts"
import { type Sheet, byCorner, colorNames, slim } from "../mesh/sheets.ts"
import { type Adjust, BLENDS, type Blend, bled, blended, litAs, meanOf, retouch, seenAs, softened, washed } from "../mesh/tints.ts"
import { transferUV, triangleCorners } from "../mesh/uv.ts"
import { compileWhere } from "../mesh/where.ts"
import { hexToLinear, linearToHex, srgbToLinear } from "../tex/color.ts"
import { normalizeMask } from "../tex/grammar.ts"
import { objectTexture } from "../tex/prepare.ts"
import { SURF, SURF_SIZE } from "../tex/types.ts"
import { shapeOf } from "./surface.ts"
import { pick } from "./util.ts"

const EXAMPLE = { target: "jarron", color: "#c0392b", mask: { gradient: { from: "0%", to: "40%" }, invert: true } }
const VARS = ["x", "y", "z", "u", "v", "w", "nx", "ny", "nz", "i", "r", "g", "b", "a"], FORMULA_HELP = "Variables: x, y, z (metros del objeto), u, v, w (0 a 1 en su caja), nx, ny, nz (hacia dónde mira), i (número de vértice) y r, g, b, a (lo que hay pintado ahora, de 0 a 1 como se ve). Cada fórmula da un número de 0 a 1."
const ADJUSTS = ["hue", "saturation", "brightness", "contrast", "gamma", "levels", "invert", "opacity", "smooth"]

const bad = (message: string, path: string, example: object = EXAMPLE, hint?: string): never => { throw new KultureError("bad_params", message, { path, ...(hint ? { hint } : {}), example }) }

/** Un color de los que se escriben, en lineal. */
function linear(v: unknown, path: string): [number, number, number] {
  const hex = normalizeColor(v), out: [number, number, number] = [0, 0, 0]
  if (!hex) return bad(`No es un color: ${JSON.stringify(v)}.`, path)
  hexToLinear(hex, out)
  return out
}

/** Los retoques, comprobados. */
function adjustsOf(v: unknown): Adjust & { smooth?: number } {
  const example = { target: "jarron", adjust: { hue: 20, saturation: 1.2, contrast: 1.1 } }
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("`adjust` es un objeto con los retoques.", "adjust", example)
  const o = v as Record<string, unknown>, limits: Record<string, [number, number]> = { hue: [-360, 360], saturation: [0, 10], brightness: [-1, 1], contrast: [0, 10], gamma: [0.05, 20], opacity: [0, 1], smooth: [0, 200] }
  for (const [k, x] of Object.entries(o)) {
    if (!ADJUSTS.includes(k)) bad(`"${k}" no es un retoque.`, `adjust.${k}`, example, `Retoques: ${ADJUSTS.join(", ")}.${suggest(k, ADJUSTS)}`)
    if (k === "invert" ? typeof x !== "boolean" : k === "levels" ? !Array.isArray(x) || x.length !== 2 || !x.every(Number.isFinite) || x[0] === x[1] : typeof x !== "number" || !(x >= limits[k][0] && x <= limits[k][1])) bad(k === "invert" ? "`invert` es true o false." : k === "levels" ? "`levels` son dos números distintos: qué pasa a ser negro y qué blanco, de 0 a 1." : `\`${k}\` va de ${limits[k][0]} a ${limits[k][1]}.`, `adjust.${k}`, example)
  }
  return o as Adjust
}

defineOp({
  name: "mesh.paint",
  label: "Pintar en los vértices",
  summary:
    "Pinta colores en los vértices de una malla (o en sus caras, con canto vivo): con una máscara de las de los materiales, con una fórmula, cada cara o cada parte de un color, o copiando lo que ya se ve. Se ve al momento, sin tocar el material a mano, y sale en GLB, FBX, PLY y OBJ. Sin UV ni imágenes: para mallas densas, esculturas, modelos de pocas caras, escaneos. Cada pasada se mezcla con lo pintado; varias con nombres distintos en `colors` son juegos aparte. `adjust` retoca lo que hay.",
  params: {
    target: S.refs("Qué se pinta. Un grupo (un mueble, un componente) se pinta como si fuera una sola pieza: la máscara y la fórmula lo recorren entero. Varios objetos, o un nombre con comodín, cada uno por su lado."),
    color: S.any('El color: "#c0392b", un nombre, o una lista (una rampa que recorre la máscara; con `each`, los que se reparten). "material": lo que se ve ahora con sus capas y fotos, pasado a los vértices. { vertex: "otro" }: el de otro juego.', { optional: true }),
    mask: S.any('Dónde y cuánto, como en las capas de un material (help { topic: "masks" }): "cavity", { noise: {…} }, { spot: { at: [[x, y, z], …], radius } } (un trazo), { facing: "+z" }…', { optional: true }),
    faces: S.faces("Solo en estas caras, con canto vivo."),
    formula: S.any('En vez de color y máscara, el color de cada vértice: { r: "u", g: "0.5 + 0.5 * sin(z * 40)", b: 0.2, a: 1 }, o una sola para los tres. ' + FORMULA_HELP, { optional: true }),
    each: S.enum(["face", "part", "region"], "Un color para cada cara, cada parte suelta o cada región, al azar entre los de `color` (o de cualquier tono, si no se dice).", { optional: true }),
    adjust: S.any("Retoca lo pintado: { hue (grados), saturation, brightness, contrast, gamma, levels: [negro, blanco], invert, opacity, smooth (veces que se difumina) }. Con `mask` o `faces`, solo ahí.", { optional: true }),
    amount: S.num("Cuánto cubre, de 0 a 1.", { default: 1, min: 0, max: 1 }),
    blend: S.enum([...BLENDS], "Cómo se mezcla con lo pintado. erase lo borra.", { default: "mix" }),
    colors: S.str("Nombre del juego de colores.", { default: "color" }),
    base: S.color("De qué color se parte la primera vez. Sin decirlo, de nada (se ve el material que ya tenía) o, si no tenía ninguno, de blanco.", { optional: true }),
    seed: S.int("Otro reparto al azar.", { default: 0 }),
    show: S.bool("Que su material lo use. Con false se guarda y ya: para un programa que lo lea, o para usarlo a mano en una capa.", { default: true }),
    remove: S.bool("Quita ese juego de colores.", { default: false }),
  },
  examples: [EXAMPLE, { target: "roca", color: ["#3b2f2a", "#a08c74", "#e8dcc4"], mask: { noise: { size: 0.1 } } }, { target: "dragon", color: "#1a1210", mask: "cavity", blend: "multiply", amount: 0.7 }, { target: "bola", formula: { r: "u", g: "v", b: "w" } }, { target: "casa", each: "part", color: ["#d96c4f", "#e8b04a", "#5b8e7d"] }, { target: "roca", adjust: { saturation: 1.3, smooth: 2 } }, { target: "silla", color: "#2b1d12", mask: { gradient: { from: "0%", to: "35%" }, invert: true }, amount: 0.6 }],
  loose: ["color", "formula", "adjust", "each", "remove"],
  run(tx, p) {
    const done = (p.target as string[]).map((id) => { const o = tx.obj(id); return o.mesh ? alone(tx, o.id, p) : together(tx, o, p) })
    return done.length === 1 ? done[0] : { objects: done.length, ids: idRanges(done.map((d) => d.id as string)).slice(0, 40), ...(p.remove ? { removed: p.colors } : { colors: p.colors }) }
  },
})

type Job = Record<string, any>
/** Un objeto de malla. */
function alone(tx: Tx, id: string, p: Job): Record<string, unknown> {
  const o = tx.meshObj(id), name: string = p.colors, had = o.sheets?.of[name], names = colorNames(o.sheets)
  if (had && had.wide !== 4) bad(`"${o.id}" tiene unas UV que se llaman "${name}".`, "colors")
  tx.focus(o.id)
  if (p.remove) {
    if (!had) throw new KultureError("not_found", `"${o.id}" no lleva el color "${name}".`, { path: "colors", hint: names.length ? `Lleva: ${names.join(", ")}.` : "No lleva ninguno." })
    return { id: o.id, removed: name, colors: wiped(tx, o.id, name) }
  }
  const solid = !!p.base || !o.materials.length, { sheet, mean } = brushed(tx, o, p, had, solid)
  put(tx, o.id, name, sheet, solid, p.show && !had)
  return { id: o.id, colors: name, ...mean, per: sheet.by === "vertex" ? "vertex" : "corner", ...(names.length + (had ? 0 : 1) > 1 ? { all: [...new Set([...names, name])] } : {}) }
}
/** Un grupo, como una sola pieza: sus mallas se juntan, se pinta lo junto y a cada una le vuelve lo suyo. */
function together(tx: Tx, group: Obj, p: Job): Record<string, unknown> {
  const name: string = p.colors, all = descendants(tx.state, group.id).filter((o): o is Obj & { mesh: PolyMesh } => o.kind === "mesh" && !!o.mesh && !o.flow)
  if (!all.length) throw new KultureError("wrong_kind", `"${group.id}" no lleva ninguna malla que pintar.`, { path: "target", hint: "Un objeto de malla, o un grupo que lleve alguna dentro." })
  const uvs = all.find((o) => o.sheets?.of[name]?.wide === 2)
  if (uvs) bad(`"${uvs.id}" tiene unas UV que se llaman "${name}".`, "colors")
  const worn = all.filter((o) => o.sheets?.of[name]), names = [...new Set(all.flatMap((o) => colorNames(o.sheets)))]
  tx.focus(group.id)
  if (p.remove) {
    if (!worn.length) throw new KultureError("not_found", `Nada de "${group.id}" lleva el color "${name}".`, { path: "colors", hint: names.length ? `Llevan: ${names.join(", ")}.` : "No llevan ninguno." })
    for (const o of worn) wiped(tx, o.id, name)
    return { id: group.id, removed: name, pieces: worn.length }
  }
  // Lo que ya se ve, o lo de otro juego, es de cada pieza: no hace falta juntarlas
  if (p.color === "material" || (p.color && typeof p.color === "object" && !Array.isArray(p.color) && "vertex" in p.color)) {
    for (const o of all) alone(tx, o.id, p)
    return { id: group.id, colors: name, pieces: all.length }
  }
  const back = m4.invert(worldMatrix(tx.state, group)), parts = all.map((o) => o.mesh.transformed(m4.mul(back, worldMatrix(tx.state, o)))), mesh = mergeMeshes(parts.map((m) => ({ mesh: m }))), solid = !!p.base || all.every((o) => !o.materials.length)
  let had: Sheet | undefined
  if (worn.length) {
    const from = p.base ? linear(p.base, "base") : [1, 1, 1], D = new Float32Array(mesh.FV.length * 4)
    for (let i = 0; i < D.length; i += 4) (D[i] = from[0]), (D[i + 1] = from[1]), (D[i + 2] = from[2]), (D[i + 3] = solid ? 1 : 0)
    let at = 0
    all.forEach((o, i) => { const s = o.sheets?.of[name]; if (s) D.set(transferUV(o.mesh, byCorner(s, o.mesh.FV), parts[i], 4), at); at += parts[i].FV.length * 4 })
    had = slim(D, 4, mesh)
  }
  const { pattern: _p, uv: _u, marks: _m, skin: _s, morphs: _k, source: _r, ...first } = all[0], one: Obj & { mesh: PolyMesh } = { ...first, id: group.id, parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], mesh, modifiers: [], sheets: had ? { mesh, of: { [name]: had } } : undefined }, { sheet, mean } = brushed(tx, one, p, had, solid), whole = byCorner(sheet, mesh.FV)
  let at = 0
  all.forEach((o, i) => {
    const n = parts[i].FV.length * 4, own = slim(transferUV(parts[i], whole.slice(at, at + n), o.mesh, 4), 4, o.mesh)
    at += n
    put(tx, o.id, name, own, solid, p.show && !o.sheets?.of[name])
  })
  return { id: group.id, colors: name, pieces: all.length, ...mean }
}
/** Quita un juego de colores. Dice los que quedan. */
function wiped(tx: Tx, id: string, name: string): string[] {
  const o = tx.meshObj(id), { [name]: _gone, ...left } = o.sheets!.of
  tx.update(id, { sheets: Object.keys(left).length ? { mesh: o.sheets!.mesh, of: left } : undefined })
  for (const m of o.materials) unshow(tx, m, name)
  return Object.keys(left)
}
/** Un color en cada vértice, en lineal: lo que trae puesto una malla al hacerla. */
export const dyed = (tx: Tx, id: string, data: Float32Array): void => put(tx, id, "color", { data, wide: 4, by: "vertex" }, true, true)
/** Deja la hoja en el objeto y, si no se veía, hace que se vea. */
function put(tx: Tx, id: string, name: string, sheet: Sheet, solid: boolean, show: boolean): void {
  const o = tx.meshObj(id)
  tx.update(id, { sheets: { mesh: o.mesh, of: { ...(o.sheets?.mesh.FV === o.mesh.FV ? o.sheets.of : {}), [name]: sheet } } })
  if (show) shown(tx, id, name, solid)
}

/** Lo pintado en una malla después de esta pasada. `had`: lo que llevaba; `solid`: donde no hay nada, tapa. */
/** Por qué no se ha pintado nada: casi siempre, un sitio dicho en metros del mundo en un objeto movido o girado. */
function missed(tx: Tx, o: Obj & { mesh: PolyMesh }, p: Job): string {
  const start = `mesh.paint: eso no toca "${o.id}", y no se ha pintado nada.`, first = [p.mask?.spot?.at].flat(1)[0], spot = Array.isArray(first) ? first : p.mask?.spot?.at, W = worldMatrix(tx.state, o)
  if (!Array.isArray(spot) || spot.length !== 3 || !spot.every((x) => typeof x === "number")) return `${start} Mira la máscara y las caras que has dicho.`
  const { min, max } = o.mesh.bbox(), near = m4.point(m4.invert(W), spot as Vec3), reach = Number(p.mask.spot.radius) || 0, fits = near.every((x, i) => x > min[i] - reach && x < max[i] + reach), moved = near.some((x, i) => Math.abs(x - spot[i]) > 1e-6)
  return `${start} El sitio de un trazo va en metros del objeto (de ${JSON.stringify(rv(min))} a ${JSON.stringify(rv(max))}), sin contar dónde está ni cómo está girado.${moved && fits ? ` Si ${JSON.stringify(spot)} es del mundo, ahí es at: [${JSON.stringify(rv(near))}].` : ` Si cae encima, es que no hay ningún punto dentro del radio: más radio, o más divisiones con mesh.refine.`}`
}
function brushed(tx: Tx, o: Obj & { mesh: PolyMesh }, p: Job, had: Sheet | undefined, solid: boolean): { sheet: Sheet; mean: { mean: string; covered: string } } {
  const m = o.mesh, name: string = p.colors, names = colorNames(o.sheets)
  const ways = (["color", "formula", "adjust"] as const).filter((k) => p[k] !== undefined)
  if (ways.length > 1) bad(`\`${ways[0]}\` y \`${ways[1]}\` no van juntos: cada pasada hace una cosa.`, ways[1])
  if (!ways.length && !p.each && p.blend !== "erase") bad("Falta con qué pintar: `color`, `formula`, `each` o `adjust`.", "color")
  if (p.each && (p.formula !== undefined || p.adjust !== undefined)) bad("`each` reparte colores: va con `color` o solo.", "each", { target: "casa", each: "part" })
  if (!had && (p.adjust !== undefined || p.blend === "erase")) throw new KultureError("not_found", `"${o.id}" no lleva pintado "${name}": no hay nada que retocar.`, { path: "colors", hint: names.length ? `Lleva: ${names.join(", ")}.` : "Píntalo antes con `color`.", example: EXAMPLE })
  const from = p.base ? linear(p.base, "base") : [1, 1, 1], { nv, FV, nf, FO } = m, shape = p.mask === undefined ? null! : shapeOf(tx.state, o, m), mask = p.mask === undefined ? null : maskOn(shape, normalizeMask(p.mask, "mask")), only = p.faces === undefined ? null : pick(o, p.faces)
  if (mask) tx.warnings.push(...mask.warnings)
  const ramp = Array.isArray(p.color) && !p.each && !(p.color.length === 3 && p.color.every((x: unknown) => typeof x === "number")) ? (p.color as unknown[]).map((c, i) => linear(c, `color[${i}]`)) : null
  if (ramp && ramp.length < 2) bad("Una rampa lleva dos colores o más.", "color")
  // Por vértice si nada distingue una cara de la de al lado; si no, por esquina
  const sharp = !!only || !!mask?.byFace || !!p.each || p.color === "material" || had?.by === "corner", n = sharp ? FV.length : nv, D = list(Float32Array, n * 4), at = (k: number): number => (sharp ? FV[k] : k)
  if (had) D.set(sharp ? byCorner(had, FV) : had.data)
  else for (let k = 0; k < n; k++) { D[k * 4] = from[0]; D[k * 4 + 1] = from[1]; D[k * 4 + 2] = from[2]; D[k * 4 + 3] = solid ? 1 : 0 }
  // Cuánto le toca a cada punto
  const K = new Float32Array(n).fill(p.amount), field = mask || ramp ? new Float32Array(n).fill(1) : null, N = mask || (p.formula !== undefined && /\bn[xyz]\b/.test(JSON.stringify(p.formula))) || p.color === "material" ? vertexNormals(m) : null
  if (mask) {
    const { P, corner, vert } = shape.tri, seen = new Uint8Array(n), back = sharp ? triangleCorners(shape.mesh, shape.tri) : null
    for (let c = 0; c < corner.length; c++) {
      const u = corner[c], v = vert[u], k = back ? back[c] : v
      if (seen[k]) continue
      seen[k] = 1
      field![k] = Math.max(0, Math.min(1, mask.at(P[u * 3], P[u * 3 + 1], P[u * 3 + 2], N![v * 3], N![v * 3 + 1], N![v * 3 + 2], (c / 3) | 0)))
    }
    // Una rampa la recorre entera; un color solo entra donde diga
    if (!ramp) for (let k = 0; k < n; k++) K[k] *= field![k]
  }
  if (only) for (let f = 0; f < nf; f++) if (!only[f]) for (let k = FO[f]; k < FO[f + 1]; k++) K[k] = 0
  if ((mask || only) && !ramp && p.amount > 0 && !K.some((x) => x > 1e-4)) tx.warnings.push(missed(tx, o, p))

  if (p.adjust !== undefined) {
    const { smooth = 0, ...how } = adjustsOf(p.adjust)
    if (Object.keys(how).length) retouch(D, K, how)
    if (smooth) {
      // Se difumina vértice a vértice: los cantos vivos se pierden, que es lo que se pide
      const V = sharp ? averaged(D, m) : D, weights = sharp ? null : K, soft = softened(V, m, smooth, weights)
      for (let k = 0; k < n; k++) for (let c = 0; c < 4; c++) D[k * 4 + c] += (soft[at(k) * 4 + c] - D[k * 4 + c]) * (sharp ? Math.min(1, K[k]) : 1)
    }
  } else if (p.formula !== undefined) {
    const run = formulaOf(p.formula), box = m.bbox(), span = [0, 1, 2].map((c) => box.max[c] - box.min[c] || 1), out = [0, 0, 0, 0]
    for (let k = 0; k < n; k++) {
      if (!(K[k] > 0)) continue
      const v = at(k) * 3, x = m.P[v], y = m.P[v + 1], z = m.P[v + 2]
      run([x, y, z, (x - box.min[0]) / span[0], (y - box.min[1]) / span[1], (z - box.min[2]) / span[2], N ? N[v] : 0, N ? N[v + 1] : 0, N ? N[v + 2] : 0, v / 3], D, k * 4, out)
      blended(D, k * 4, out[0], out[1], out[2], out[3], K[k], p.blend as Blend)
    }
  } else if (p.color === "material") {
    const t = objectTexture(tx.state, { ...o, modifiers: [], morphs: undefined }), surf = new Float64Array(SURF_SIZE), back = triangleCorners(m, t.tri), seen = new Uint8Array(n), { P, corner, vert, triMaterial } = t.tri
    for (let c = 0; c < corner.length; c++) {
      const k = back[c], u = corner[c] * 3, v = vert[corner[c]] * 3
      if (seen[k]) continue
      seen[k] = 1
      t.surface(triMaterial[(c / 3) | 0], [P[u], P[u + 1], P[u + 2]], [N![v], N![v + 1], N![v + 2]], (c / 3) | 0, 0, surf)
      blended(D, k * 4, surf[SURF.R], surf[SURF.G], surf[SURF.B], 1, K[k], p.blend as Blend)
    }
  } else if (p.each) {
    const group = groupsOf(m, p.each), shades = p.color === undefined ? null : (Array.isArray(p.color) ? p.color : [p.color]).map((c: unknown, i: number) => linear(c, `color[${i}]`))
    for (let f = 0; f < nf; f++) {
      const h = hash(group[f], p.seed), c = shades ? shades[h % shades.length] : anyHue(h)
      for (let k = FO[f]; k < FO[f + 1]; k++) blended(D, k * 4, c[0], c[1], c[2], 1, K[k], p.blend as Blend)
    }
  } else {
    const other = p.color && typeof p.color === "object" && !Array.isArray(p.color) ? o.sheets?.of[(p.color as { vertex?: string }).vertex ?? ""] : undefined
    if (p.color && typeof p.color === "object" && !Array.isArray(p.color) && other?.wide !== 4) throw new KultureError("not_found", `"${o.id}" no lleva el color ${JSON.stringify((p.color as { vertex?: unknown }).vertex)}.`, { path: "color", hint: names.length ? `Lleva: ${names.join(", ")}.` : "No lleva ninguno.", example: { ...EXAMPLE, color: { vertex: names[0] ?? "color" } } })
    const O = other ? (sharp ? byCorner(other, FV) : other.by === "vertex" ? other.data : averaged(other.data, m)) : null, one = ramp || O || p.blend === "erase" ? from : linear(p.color, "color")
    if (!O && !ramp && p.blend === "mix") washed(D, K, one[0], one[1], one[2])
    else for (let k = 0; k < n; k++) {
      if (!(K[k] > 0)) continue
      if (O) blended(D, k * 4, O[k * 4], O[k * 4 + 1], O[k * 4 + 2], O[k * 4 + 3], K[k], p.blend as Blend)
      else if (ramp) { const x = field![k] * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), t = x - i, a = ramp[i], b = ramp[i + 1]; blended(D, k * 4, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1, K[k], p.blend as Blend) }
      else blended(D, k * 4, one[0], one[1], one[2], 1, K[k], p.blend as Blend)
    }
  }
  if (!solid || had) bled(D, m, sharp)
  const sheet: Sheet = sharp ? slim(D, 4, m) : { data: D, wide: 4, by: "vertex" }, mean = meanOf(sheet, m)
  return { sheet, mean: { mean: linearToHex(...mean.color), covered: `${Math.round(mean.covered * 100)} %` } }
}

/** De una hoja por esquina, la media de cada vértice. */
function averaged(D: Float32Array, { FV, nv }: PolyMesh): Float32Array {
  const out = new Float32Array(nv * 4), n = new Uint32Array(nv)
  for (let k = 0; k < FV.length; k++) { n[FV[k]]++; for (let c = 0; c < 4; c++) out[FV[k] * 4 + c] += D[k * 4 + c] }
  for (let v = 0; v < nv; v++) if (n[v]) for (let c = 0; c < 4; c++) out[v * 4 + c] /= n[v]
  return out
}
const hash = (i: number, seed: number): number => { let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(seed + 7, 0x85ebca6b); h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35); return (h ^ (h >>> 13)) >>> 0 }
/** Un color de tono cualquiera, ni muy claro ni muy oscuro. */
function anyHue(h: number): [number, number, number] {
  const t = (h % 3600) / 600, x = 1 - Math.abs((t % 2) - 1), s = 0.45 + ((h >>> 12) % 100) / 250, v = 0.6 + ((h >>> 20) % 100) / 300, [r, g, b] = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(t) % 6]
  return [r, g, b].map((c) => srgbToLinear(Math.min(1, v * (1 - s + s * c)))) as [number, number, number]
}
/** De qué grupo es cada cara: ella sola, su parte suelta o su región. */
function groupsOf(m: PolyMesh, by: "face" | "part" | "region"): ArrayLike<number> {
  if (by === "face") return Int32Array.from({ length: m.nf }, (_, f) => f)
  if (by === "region") return m.FR
  const up = Int32Array.from({ length: m.nv }, (_, v) => v), find = (v: number): number => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f] + 1; k < m.FO[f + 1]; k++) up[find(m.FV[k])] = find(m.FV[m.FO[f]])
  return Int32Array.from({ length: m.nf }, (_, f) => find(m.FV[m.FO[f]]))
}
/** Las fórmulas del color, listas: dejan en `out` los cuatro números, en lineal. */
function formulaOf(v: unknown): (point: number[], D: Float32Array, o: number, out: number[]) => void {
  const example = { target: "bola", formula: { r: "u", g: "0.5 + 0.5 * sin(z * 40)", b: 0.2 } }, set = typeof v === "string" || typeof v === "number" ? { r: v, g: v, b: v } : v
  if (!set || typeof set !== "object" || Array.isArray(set) || !Object.keys(set).length) return bad("`formula` es { r, g, b, a } con una fórmula en cada uno, o una sola para los tres.", "formula", example, FORMULA_HELP)
  for (const k of Object.keys(set)) if (!["r", "g", "b", "a"].includes(k)) bad(`"${k}" no es un canal: son r, g, b y a.`, `formula.${k}`, example)
  const read = (k: string): ((env: number[]) => unknown) | null => {
    const e = (set as Record<string, unknown>)[k]
    if (e === undefined) return null
    if (typeof e === "number") return () => e
    const f = compileWhere(e as string, { args: VARS, help: FORMULA_HELP, example, name: `formula.${k}` })
    return (env) => f.on(env)
  }
  const F = ["r", "g", "b", "a"].map(read), env = new Array<number>(VARS.length)
  // Lo que hay ya pintado se mira solo si alguna lo nombra
  const looks = Object.values(set).some((e) => typeof e === "string" && /\b[rgba]\b/.test(e)) || F.some((f, c) => !f && c < 3)
  return (point, D, o, out) => {
    for (let i = 0; i < 10; i++) env[i] = point[i]
    if (looks) { for (let c = 0; c < 3; c++) env[10 + c] = seenAs(D[o + c]); env[13] = D[o + 3] }
    for (let c = 0; c < 4; c++) {
      const f = F[c], v = f ? f(env) : c === 3 ? 1 : env[10 + c]
      if (typeof v !== "number" || !Number.isFinite(v)) bad(`La fórmula de "${"rgba"[c]}" no da un número en el vértice ${point[9]}: da ${v}.`, `formula.${"rgba"[c]}`, example, FORMULA_HELP)
      out[c] = c === 3 ? Math.max(0, Math.min(1, v as number)) : v as number <= 1 ? litAs(v as number) : srgbToLinear(v as number)
    }
  }
}

const uses = (m: Material, name: string): boolean => !!m.layers?.some((l) => { const c = l.set.color; return !!c && typeof c === "object" && !Array.isArray(c) && c.vertex === name })
/** Hace que el objeto se vea con lo que lleva pintado: una capa encima de sus materiales o, si no tiene, un material para él. `solid`: cubre todo. */
export function shown(tx: Tx, id: string, name: string, solid: boolean): void {
  const o = tx.meshObj(id), layer = { name: `pintado ${name}`, set: { color: { vertex: name } }, ...(solid ? {} : { mask: { mark: `${name}.a` } }) }
  const put = (m: Material): void => { tx.materials.set(m.id, { ...m, rev: nextRev() }); tx.materialsTouched.add(m.id) }
  if (!o.materials.length) {
    let own = `${slug(o.id)}-pintado`
    for (let n = 2; tx.materials.has(own); n++) own = `${slug(o.id)}-pintado.${n}`
    put({ ...DEFAULT_MATERIAL, id: own, name: own, color: "#ffffff", roughness: 0.6, layers: [layer] } as Material)
    tx.update(id, { materials: [own] })
    return
  }
  // Un material que llevan otros también vale: donde no hay nada pintado con ese nombre, la capa no hace nada
  for (const mid of new Set(o.materials)) {
    const m = tx.materials.get(mid) ?? DEFAULT_MATERIAL
    if (uses(m, name)) continue
    if (mid === DEFAULT_MATERIAL.id) {
      const own = `${slug(o.id)}-pintado`
      put({ ...DEFAULT_MATERIAL, id: own, name: own, layers: [layer] } as Material)
      tx.update(id, { materials: tx.meshObj(id).materials.map((x) => (x === mid ? own : x)) })
    } else put({ ...m, layers: [...(m.layers ?? []), layer] })
  }
}
/** Quita del material las capas que usan ese color, si ya nadie de los que lo llevan lo tiene. */
function unshow(tx: Tx, mid: string, name: string): void {
  const m = tx.materials.get(mid)
  if (!m || !uses(m, name) || [...tx.objects.values()].some((o) => o.materials.includes(mid) && o.sheets?.of[name])) return
  const layers = m.layers!.filter((l) => !uses({ ...m, layers: [l] }, name)), { layers: _l, ...bare } = m
  tx.materials.set(mid, { ...bare, ...(layers.length ? { layers } : {}), rev: nextRev() } as Material)
  tx.materialsTouched.add(mid)
}
