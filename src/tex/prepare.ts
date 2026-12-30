// El puente entre el documento y el evaluador de texturas: de un objeto, su forma y sus materiales, y de ahí un TexPrep (shape.ts).

import { m4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import { type State, type Obj, type Material, cornersOfSheet, hasPattern, meshed, markOf, textureMesh, textureTriangles, uvOf, worldMatrix, textureMatrix, DEFAULT_MATERIAL } from "../core/doc.ts"
import { modsKey } from "../core/modifiers.ts"
import { BOOT, gid } from "../core/ident.ts"
import { compileTexture } from "./eval.ts"
import { photosOf } from "./ir.ts"
import { photoStamp } from "./photos.ts"
import { pieceTone, prepareShape, shapeTrouble } from "./shape.ts"
import { hashU32 } from "./noise.ts"
import { linearToHex, hexToLinear as hexToLinearLocal } from "./color.ts"
import { type Layer, SURF_SIZE, type TexPrep, type TexEval } from "./types.ts"

/** Materiales de las ranuras de un objeto (al menos uno). */
export function slotMaterials(state: State, o: Obj): Material[] {
  const ids = o.materials.length ? o.materials : ["default"]
  return ids.map((id) => unpainted(state.materials.get(id) ?? DEFAULT_MATERIAL, o))
}
/** El color de la capa que pone mesh.paint («pintado …»), si esta lo es. */
const paintOf = (l: Layer): string | null => { const c = l.set.color; return c && typeof c === "object" && !Array.isArray(c) && l.name === `pintado ${c.vertex}` ? c.vertex : null }
const paints = new WeakMap<Material, readonly string[]>(), plains = new WeakMap<Material, Map<string, Material>>()
/** El material sin las capas de lo pintado en otro objeto que lo comparte: en uno que no lleva ese color no hacen nada, y solo servirían para darlo por texturado (y hornearlo al exportar). */
function unpainted(m: Material, o: Obj): Material {
  if (!m.layers?.length) return m
  let names = paints.get(m)
  if (!names) paints.set(m, (names = m.layers.flatMap((l) => paintOf(l) ?? [])))
  const gone = names.length ? names.filter((n) => o.sheets?.of[n]?.wide !== 4) : names
  if (!gone.length) return m
  let made = plains.get(m)
  if (!made) plains.set(m, (made = new Map()))
  const key = gone.join("\n")
  let bare = made.get(key)
  if (!bare) {
    const { layers, ...rest } = m, left = layers.filter((l) => { const c = paintOf(l); return c === null || !gone.includes(c) })
    made.set(key, (bare = left.length ? { ...rest, layers: left } : rest))
  }
  return bare
}

/** Los materiales que llevan estos objetos, una vez cada uno. */
export const wornBy = (state: State, objs: readonly Obj[]): Material[] => [...new Set(objs.flatMap((o) => o.materials))].flatMap((id) => state.materials.get(id) ?? [])
/** true si alguna ranura del objeto tiene capas (si no, basta con el color liso de siempre). */
export function isTextured(state: State, o: Obj): boolean {
  return meshed(o) && slotMaterials(state, o).some((m) => m.layers?.length || m.pieces)
}

/**
 * El tono de un objeto que es una sola pieza (`pieces: { by: "object" }`): por cuánto se multiplica todo su color, y `dye`, qué colores de
 * sus paletas le han tocado. Con eso, mil piedras del mismo material comparten una textura y cada una sigue siendo distinta. null si su
 * dibujo es suyo de otra manera (tablas, partes) o si no es el mismo tono en todo él.
 */
export const ownTone = (state: State, o: Obj): ReturnType<typeof pieceTone> => pieceTone(o.id, slotMaterials(state, o))

/** Todo lo que el evaluador necesita de un objeto. Ver TexPrep (src/tex/types.ts). */
export function prepareTexture(state: State, o: Obj, quick = false): TexPrep {
  // En reposo: si el objeto sigue a un esqueleto, el dibujo va pegado a la superficie y no cambia con la pose
  return prepareShape({ id: o.id, mesh: textureMesh(o), tri: textureTriangles(o), smooth: o.smooth, toTex: textureMatrix(state, o), uv: () => uvOf(o), mark: (name) => markOf(o, name), sheet: (name) => cornersOfSheet(o, name) }, slotMaterials(state, o), quick)
}

/** Un valor de siempre, o el color de cada vértice: no mira en qué sitio de la pieza está el punto ni lo grande que es. */
const settled = (v: unknown): boolean => typeof v !== "object" || v === null || (!Array.isArray(v) && Object.keys(v).join() === "vertex")
/** Lo que puede cambiar una capa de un material liso: nada que dé relieve. */
const TINTS = new Set(["color", "roughness", "metallic", "emissive", "emissiveStrength", "opacity"])
const even = new WeakMap<Material, boolean>()
/** ¿Es liso este material? Lo que deja pasar la luz no cuenta como tal: a ese sí le importa el tamaño. */
function isEven(m: Material): boolean {
  let is = even.get(m)
  if (is === undefined) {
    const { layers = [], drawn: _, ...own } = m
    even.set(m, (is = Object.values(own).every((v) => typeof v !== "object" || v === null) && !(m.transmission! > 0) && !(m.subsurface! > 0) && layers.every((l) => !l.mask && Object.entries(l.set).every(([k, v]) => TINTS.has(k) && settled(v)))))
  }
  return is
}
type Even = { slots: readonly Material[]; smooth: number; sheets: Obj["sheets"]; marks: Obj["marks"]; uv: Obj["uv"]; prep: TexPrep }
const evens = new WeakMap<TriBuffers, Even[]>()
/** prepareTexture para dibujar o trazar muchas copias: las de materiales lisos comparten la receta aunque cada una tenga su tamaño. En un prado son veinte mil matas y cuatro recetas. */
export function sharedTexture(state: State, o: Obj): TexPrep {
  const slots = slotMaterials(state, o)
  if (!slots.every(isEven)) return prepareTexture(state, o)
  const tri = textureTriangles(o), made = evens.get(tri) ?? []
  let e = made.find((x) => x.smooth === o.smooth && x.sheets === o.sheets && x.marks === o.marks && x.uv === o.uv && x.slots.length === slots.length && x.slots.every((m, i) => m === slots[i]))
  if (!e) {
    e = { slots, smooth: o.smooth, sheets: o.sheets, marks: o.marks, uv: o.uv, prep: prepareShape({ id: o.id, mesh: textureMesh(o), tri, smooth: o.smooth, toTex: m4.identity(), uv: () => uvOf(o), mark: (name) => markOf(o, name), sheet: (name) => cornersOfSheet(o, name) }, slots) }
    evens.set(tri, [...made.slice(-7), e])
  }
  return e.prep
}

/** Lo que no va a funcionar de los materiales de un objeto (ver shapeTrouble). */
export const textureTrouble = (state: State, o: Obj): string[] => shapeTrouble({ id: o.id, mesh: textureMesh(o), uv: () => uvOf(o), mark: (name) => markOf(o, name), sheet: (name) => cornersOfSheet(o, name) }, slotMaterials(state, o)).warnings

/** Más caras que esto no se miran cada vez que se toca una capa. */
const MANY = 60_000
/** Capas de un material que en este objeto no tapan casi nada, o mucho menos de lo que se pidió con `coverage` (unos puntos pequeños no dan para más): se ponen, se renderiza, no aparecen, y nadie sabe por qué. Solo las que se miran deprisa: los cantos y los huecos hay que calcularlos. */
export function unseenLayers(state: State, o: Obj, material: string, names: readonly string[]): { name: string; covers: number; asked: number | null }[] {
  if (!o.mesh || o.mesh.nf > MANY) return []
  const slot = slotMaterials(state, o).findIndex((m) => m.id === material), layers = slotMaterials(state, o)[slot]?.layers ?? [], asked = layers.map((l, i) => ({ l, i })).filter(({ l }) => names.includes(l.name) && l.amount !== 0 && !/"(edges|cavity|occlusion|paint|mark)"/.test(JSON.stringify(l.mask ?? "")))
  if (!asked.length) return []
  const ot = objectTexture(state, o, true), S = surfaceSamples(ot.tri, 1500, 11), sums = asked.map(() => 0)
  let count = 0
  for (let i = 0; i < S.count; i++) {
    if (S.slot[i] !== slot) continue
    count++
    asked.forEach(({ i: l }, k) => { sums[k] += ot.layerAmount(slot, l, S.p.subarray(i * 3, i * 3 + 3), S.n.subarray(i * 3, i * 3 + 3), S.tri[i]) })
  }
  const told = asked.map(({ l }, k) => { const want = (l.mask as { coverage?: unknown } | undefined)?.coverage; return { name: l.name, covers: sums[k] / count, asked: typeof want === "number" ? want : null } })
  return count < 100 ? [] : told.filter((t) => t.covers < 0.003 || (t.asked !== null && t.asked >= 0.05 && t.covers < 0.25 * t.asked))
}

/**
 * Clave de las texturas de un objeto: cambia cuando cambia algo que las altera (geometría, regiones, suavizado,
 * capas de sus materiales, escala) y NO cuando solo se mueve. null si el objeto no tiene capas. No se repite tras
 * reiniciar el motor (BOOT): el navegador guarda las imágenes por ella.
 */
export function texKey(state: State, o: Obj): string | null {
  if (!isTextured(state, o) || !o.mesh) return null
  const w = worldMatrix(state, o)
  const scale = [Math.hypot(w[0], w[1], w[2]), Math.hypot(w[4], w[5], w[6]), Math.hypot(w[8], w[9], w[10])].map((v) => Math.round(v * 1e6))
  const text = JSON.stringify([BOOT, gid(o.mesh.P), gid(o.mesh.FV), gid(o.mesh.FM), gid(o.mesh.FR), hasPattern(o) ? gid(o.pattern!.P) : 0, o.uv ? gid(o.uv.data) : 0, Object.values(o.marks?.of ?? {}).map(gid), Object.values(o.sheets?.of ?? {}).map((s) => gid(s.data)), o.smooth, modsKey(o.modifiers), o.texFrame ?? 0, scale, slotMaterials(state, o).map((m) => [m.id, m.rev ?? 0]), slotMaterials(state, o).some((m) => m.pieces) ? o.id : 0, photosOf(slotMaterials(state, o)).map((p) => photoStamp(p.maps))])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, "0")
}

/** Un objeto listo para evaluar sus texturas desde el espacio LOCAL de su malla. */
export type ObjectTexture = {
  prep: TexPrep
  tex: TexEval
  tri: TriBuffers
  /** Evalúa `surface` en un punto local (posición y normal suavizada locales). */
  surface(slot: number, p: ArrayLike<number>, n: ArrayLike<number>, tri: number, lod: 0 | 1, out: Float64Array): void
  layerAmount(slot: number, layer: number, p: ArrayLike<number>, n: ArrayLike<number>, tri: number): number
}

/** Prepara y compila las texturas de un objeto para evaluarlas aquí mismo (look, consultas). */
export function objectTexture(state: State, o: Obj, quick = false): ObjectTexture {
  const prep = prepareTexture(state, o, quick)
  const tex = compileTexture(prep)
  const tri = textureTriangles(o)
  const m = prep.toTex, nm = m4.normalMatrix(m)
  const q = new Float64Array(6)
  const toTex = (p: ArrayLike<number>, n: ArrayLike<number>): void => {
    q[0] = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]
    q[1] = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]
    q[2] = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]
    const x = nm[0] * n[0] + nm[4] * n[1] + nm[8] * n[2], y = nm[1] * n[0] + nm[5] * n[1] + nm[9] * n[2], z = nm[2] * n[0] + nm[6] * n[1] + nm[10] * n[2]
    const l = Math.hypot(x, y, z) || 1
    q[3] = x / l
    q[4] = y / l
    q[5] = z / l
  }
  return {
    prep,
    tex,
    tri,
    surface(slot, p, n, t, lod, out) {
      toTex(p, n)
      tex.surface(slot, q[0], q[1], q[2], q[3], q[4], q[5], t, lod, out)
    },
    layerAmount(slot, layer, p, n, t) {
      toTex(p, n)
      return tex.layerAmount(slot, layer, q[0], q[1], q[2], q[3], q[4], q[5], t)
    },
  }
}

/**
 * `count` puntos repartidos por área sobre la superficie de un objeto, deterministas. Devuelve por punto la
 * posición y la normal suavizada en LOCAL, el triángulo y su ranura. Sirve para medias y coberturas.
 */
export function surfaceSamples(tri: TriBuffers, count: number, seed = 1): { p: Float64Array; n: Float64Array; tri: Uint32Array; slot: Uint8Array; count: number } {
  if (!count) return { p: new Float64Array(0), n: new Float64Array(0), tri: new Uint32Array(0), slot: new Uint8Array(0), count }
  const nt = tri.triFace.length
  const { P, N, corner: C } = tri
  const cdf = new Float64Array(nt + 1)
  for (let t = 0; t < nt; t++) {
    const p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3
    const ax = P[q] - P[p], ay = P[q + 1] - P[p + 1], az = P[q + 2] - P[p + 2], bx = P[r] - P[p], by = P[r + 1] - P[p + 1], bz = P[r + 2] - P[p + 2]
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    cdf[t + 1] = cdf[t] + Math.sqrt(nx * nx + ny * ny + nz * nz) / 2
  }
  const total = cdf[nt], sa = (hashU32(seed, 0x51, 2) >>> 8) / 16777216, sb = (hashU32(seed, 0x51, 3) >>> 8) / 16777216
  const n = total > 0 ? count : 0
  const out = { p: new Float64Array(n * 3), n: new Float64Array(n * 3), tri: new Uint32Array(n), slot: new Uint8Array(n), count: n }
  for (let i = 0; i < n; i++) {
    // Estratificado por área: el punto i cae en su tramo de la superficie
    const u = ((i + (hashU32(i, seed, 1) >>> 8) / 16777216) / n) * total
    let lo = 0, hi = nt
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (cdf[mid] <= u) lo = mid
      else hi = mid
    }
    // Dentro de cada triángulo, una sucesión que se reparte sola (R2, de M. Roberts): con pocos puntos ya sale la media
    let a = (sa + i * 0.7548776662466927) % 1, b = (sb + i * 0.5698402909980532) % 1
    if (a + b > 1) {
      a = 1 - a
      b = 1 - b
    }
    const c = 1 - a - b, p = C[lo * 3] * 3, q = C[lo * 3 + 1] * 3, r = C[lo * 3 + 2] * 3
    let nx = 0, ny = 0, nz = 0
    for (let k = 0; k < 3; k++) {
      out.p[i * 3 + k] = c * P[p + k] + a * P[q + k] + b * P[r + k]
      const v = c * N[p + k] + a * N[q + k] + b * N[r + k]
      if (k === 0) nx = v
      else if (k === 1) ny = v
      else nz = v
    }
    const l = Math.hypot(nx, ny, nz) || 1
    out.n[i * 3] = nx / l
    out.n[i * 3 + 1] = ny / l
    out.n[i * 3 + 2] = nz / l
    out.tri[i] = lo
    out.slot[i] = tri.triMaterial[lo]
  }
  return out
}

export type SlotSummary = {
  material: string
  /** Fracción de la superficie del objeto que ocupa la ranura. */
  share: number
  /** Valores medios sobre la superficie. */
  color: string
  metallic: number
  roughness: number
  roughnessRange: [number, number]
  /** Relieve mínimo y máximo, en metros (solo sombreado). */
  heightRange: [number, number]
  /** Cobertura media de cada capa (0..1), de abajo arriba. */
  layers: { name: string; coverage: number }[]
}

const summaries = new Map<string, { slots: SlotSummary[]; warnings: string[] }>()

/**
 * Resumen en números de las texturas de un objeto: color y rugosidad medios por ranura y cuánta superficie cubre
 * cada capa. Se calcula muestreando la superficie y se guarda por clave de textura (no cambia al mover el objeto). `quick`: solo las medias, sin el
 * desgaste de los cantos ni la suciedad de los huecos, que apenas las mueven y son casi todo el tiempo.
 */
export function textureSummary(state: State, o: Obj, samples = 3000, quick = false): { slots: SlotSummary[]; warnings: string[] } {
  const key = `${texKey(state, o) ?? `liso:${slotMaterials(state, o).map((m) => `${m.id}@${m.rev ?? 0}`).join(",")}:${o.id}`}:${samples}${quick ? ":q" : ""}`
  const hit = summaries.get(key)
  if (hit) return hit
  const ot = objectTexture(state, o, quick)
  const S = surfaceSamples(ot.tri, samples, 11)
  const n = ot.prep.slots.length
  const acc = ot.prep.slots.map((m) => ({ count: 0, r: 0, g: 0, b: 0, metallic: 0, roughness: 0, rmin: Infinity, rmax: -Infinity, hmin: Infinity, hmax: -Infinity, layers: (m.layers ?? []).map(() => 0) }))
  const out = new Float64Array(SURF_SIZE)
  for (let i = 0; i < S.count; i++) {
    const slot = S.slot[i] < n ? S.slot[i] : 0
    const a = acc[slot]
    const p = S.p.subarray(i * 3, i * 3 + 3), nr = S.n.subarray(i * 3, i * 3 + 3)
    ot.surface(slot, p, nr, S.tri[i], 0, out)
    a.count++
    a.r += out[0]
    a.g += out[1]
    a.b += out[2]
    a.metallic += out[3]
    a.roughness += out[4]
    if (out[4] < a.rmin) a.rmin = out[4]
    if (out[4] > a.rmax) a.rmax = out[4]
    if (out[11] < a.hmin) a.hmin = out[11]
    if (out[11] > a.hmax) a.hmax = out[11]
    if (!quick) for (let l = 0; l < a.layers.length; l++) a.layers[l] += ot.layerAmount(slot, l, p, nr, S.tri[i])
  }
  const warnings = [...ot.prep.warnings]
  const slots = ot.prep.slots.map((m, s): SlotSummary => {
    const a = acc[s]
    const k = a.count || 1
    const layers = (quick ? [] : m.layers ?? []).map((l, i) => ({ name: l.name, coverage: a.count ? a.layers[i] / k : 0 }))
    if (a.count)
      for (const l of layers) {
        if (l.coverage < 0.005) warnings.push(`La capa "${l.name}" de "${m.id}" cubre menos del 0,5 % de "${o.id}": no se ve.`)
        else if (l.coverage > 0.995 && (m.layers ?? []).length > 1 && l.name !== (m.layers ?? [])[0].name) warnings.push(`La capa "${l.name}" de "${m.id}" cubre casi todo "${o.id}": tapa lo que tiene debajo.`)
      }
    const base = new Float64Array(3)
    if (!a.count) hexToLinearLocal(m.color, base)
    return {
      material: m.id,
      share: S.count ? a.count / S.count : 0,
      color: a.count ? linearToHex(a.r / k, a.g / k, a.b / k) : m.color,
      metallic: a.count ? a.metallic / k : m.metallic,
      roughness: a.count ? a.roughness / k : m.roughness,
      roughnessRange: a.count ? [a.rmin, a.rmax] : [m.roughness, m.roughness],
      heightRange: a.count ? [a.hmin, a.hmax] : [0, 0],
      layers,
    }
  })
  const res = { slots, warnings: [...new Set(warnings)] }
  summaries.set(key, res)
  if (summaries.size > 4000) summaries.delete(summaries.keys().next().value!)
  return res
}
