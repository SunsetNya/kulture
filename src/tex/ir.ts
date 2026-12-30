// La forma intermedia de una textura: la receta de un material (capas y máscaras) ya resuelta a números, sin
// tamaños "auto", sin valores por defecto y sin nombres. Es la ÚNICA fuente del significado de cada campo: de aquí
// salen los dos evaluadores, el de JavaScript (eval.ts, en árboles de funciones) y el de la GPU (src/gpu/encode.ts,
// en instrucciones para el sombreador). Si un campo cambia aquí, cambia en los dos; test/gpu.test.ts los compara.
// Viaja a los hilos de trabajo: solo importa de src/tex.

import { DEEDS, type Step, readReckoning } from "./reckon.ts"
import { fbm, ridged, noise3, cells, hashU32 } from "./noise.ts"
import { hexToLinear } from "./color.ts"
import { type PhotoData, type PhotoIR, CHANNELS, HAS, PROJ, REPEAT, channelOf, PH } from "./photo.ts"
import { masksIn, type Photo, type Layer, type PhotoMaps, type TexPrep, type MaterialJSON, type Mask, type Pieces, type VertexColor, type EdgeFieldData, STRAND_GRAIN, SURF, SURF_SIZE, AUTO_SIZES, DEFAULT_IOR, EXTRA_DEFAULTS, EXTRA_AT, LAYER_EXTRAS, PIECES_DEFAULTS, carried } from "./types.ts"

/**
 * Tabla de reparto de un campo: convierte su valor en la fracción de superficie que queda por debajo, así cualquier
 * ruido pasa a estar repartido uniforme en 0..1 y `coverage` significa lo que dice.
 * [0] valor mínimo, [1] 1 / (máximo − mínimo) · TABLE_N, [2 … 2 + TABLE_N] fracción en cada paso.
 */
export type Table = Float64Array
export const TABLE_N = 512

/** Un campo de 0 a 1 sobre la superficie, con todos sus números resueltos. */
export type FieldNode =
  | { op: "const"; v: number }
  | { op: "mark"; at: Uint32Array; P: Float32Array; corner: Uint32Array; m: ArrayLike<number> }
  | { op: "noise"; ix: number; iy: number; iz: number; /** Dirección en la que se alarga y cuánto se le quita a lo que se avanza por ella: q = p·i − lean·(dir·p). */ dir: [number, number, number]; lean: number; /** Rasgos por metro donde más apretado está. */ freq: number; oct: number; gain: number; lac: number; warp: number; seed: number; kind: 0 | 1 | 2; table: Table; low: number; tableLow: Table }
  | { op: "cellsRandom"; inv: number; jitter: number; seed: number }
  | { op: "cellsBorder"; inv: number; jitter: number; seed: number; border: number }
  | { op: "cellsDots"; inv: number; jitter: number; seed: number; r: number; vary: number; soft: number }
  | { op: "cellsFill"; inv: number; jitter: number; seed: number; table: Table }
  | { op: "stripes"; ax: number; ay: number; az: number; duty: number; soft: number }
  /** k = eje de los anillos (0..2); c1, c2 = centro en los otros dos ejes (k+1, k+2). */
  | { op: "rings"; k: number; c1: number; c2: number; inv: number; wi: number; wz: number; wobble: number; seed: number; wood: boolean }
  | { op: "checker"; inv: number }
  | { op: "dots"; inv: number; r: number }
  | { op: "bricks"; L: number; W: number; H: number; off: number; mw: number }
  | { op: "bricksRandom"; L: number; W: number; H: number; off: number; seed: number }
  /** mode 0 plain, 1 twill, 2 basket, 3 knit, 4 slub (hebras gruesas y finas; `table` solo para esta). */
  | { op: "weave"; inv: number; mode: number; table: Table | null }
  /** Junta entre tablas o losas (Pieces por "tiles"). */
  | { op: "joint"; p: PiecesIR }
  | { op: "gradient"; k: number; from: number; inv: number }
  /** `P`: los puntos seguidos; lo entero hasta `r0` y nada a partir de `r1`. `k`: el eje del espejo, o −1. */
  | { op: "spot"; P: number[]; r0: number; r1: number; k: number }
  /** ch 0 = cantos convexos, 1 = huecos. El campo y la anchura van a tamaño unidad: el punto se lleva allí con (q − t) · k. */
  | { op: "edges"; field: EdgeFieldData; w: number; ch: 0 | 1; k: number; t: readonly [number, number, number] }
  | { op: "facing"; dx: number; dy: number; dz: number; lo: number; hi: number }
  | { op: "faces"; mask: Uint8Array }
  /** Un canal de una foto (CHANNELS). Con `table`, repartido uniforme para que `coverage` diga la verdad. */
  | { op: "image"; p: PhotoIR; ch: number; table: Table | null }
  | { op: "and"; items: FieldNode[] }
  | { op: "or"; items: FieldNode[] }
  /** 1 − a. Sirve para `not` y para `invert`. */
  | { op: "not"; a: FieldNode }
  | { op: "breakup"; a: FieldNode; inv: number; amount: number; table: Table }
  | { op: "smooth"; a: FieldNode; lo: number; hi: number }
  | { op: "power"; a: FieldNode; e: number }
  /** Una cuenta: sus pasos y los campos que usa. Su resultado, sin salirse de 0 a 1. */
  | { op: "reckon"; steps: readonly Step[]; fields: FieldNode[]; slots: number }
  /** Un dibujo más fino que el píxel se funde en su media (`mean`, ya con los ajustes). La hoja mide cuánto (ver FK en eval.ts). */
  | { op: "fade"; a: FieldNode; mean: number }

const SUB = DEEDS.indexOf("sub"), MUL = DEEDS.indexOf("mul")
export type LayerIR = {
  mask: FieldNode | null
  amount: number
  /** 0 mix, 1 multiply, 2 add. */
  blend: 0 | 1 | 2
  /** Color lineal, o null si la capa no lo toca (o lleva rampa). */
  color: [number, number, number] | null
  /** Rampa: 3 números lineales por color, o null. El valor de la máscara dice por dónde va. */
  ramp: number[] | null
  /** NaN = la capa no toca ese valor. */
  metallic: number
  roughness: number
  opacity: number
  transmission: number
  /** Emisión lineal ya multiplicada por su fuerza, o null. */
  emission: [number, number, number] | null
  /** La rampa de su luz, ya con su fuerza: la máscara dice qué color toca. */
  embers: number[] | null
  height: number
  /** Cuánto llena el relieve de las de debajo (0 nada, 1 lo deja liso). */
  fill: number
  /** Las de LAYER_EXTRAS, en ese orden (NaN = la capa no la toca), o null si no toca ninguna. */
  extra: number[] | null
  photo: PhotoIR | null
}
/** Piezas en que se corta el material, resueltas. Ver Pieces (types.ts) y `pieceAt`. */
export type PiecesIR = {
  tiles: boolean
  L: number
  W: number
  off: number
  /** Losas: eje del largo en el suelo (0 x, 1 y) y si en las paredes va hacia arriba. */
  run: 0 | 1
  up: boolean
  gap: number
  vary: number
  /** La paleta: por cuánto se multiplica el color del material para dar cada uno de los suyos (3 números por color), o null. */
  dyes: Float64Array | null
  tilt: number
  seed: number
  /** El reflejo alargado sigue el lado largo de cada pieza (grain "auto"). */
  grain: boolean
  /** Objeto o partes: parte de cada triángulo (null = una sola), eje largo y centro de cada una. */
  of: Uint16Array | null
  axis: Uint8Array
  centre: Float32Array
}
export type SlotIR = {
  base: Float64Array
  layers: LayerIR[]
  pieces: PiecesIR | null
  /** El recorte de una foto, cuando decide él solo la opacidad (sin máscara ni otra capa que la toque): se puede mirar
   * suelto, sin evaluar el material entero. Es lo que usan los rayos de sombra. */
  cut: { photo: PhotoIR; amount: number } | null
}

// ------------------------------------------------------------------ recorridos sobre la gramática

/**
 * Los nodos { region } y { faces } de todas las capas, en orden fijo (ranuras, capas y recorrido en profundidad).
 * Es la única fuente de ese orden: prepare.ts calcula una máscara de caras por nodo y lowerTexture las consume
 * en el mismo orden.
 */
export function faceMaskNodes(slots: readonly MaterialJSON[]): { slot: number; layer: number; sel: unknown }[] {
  const out: { slot: number; layer: number; sel: unknown }[] = []
  const walk = (m: Mask | undefined, slot: number, layer: number): void => {
    if (!m || typeof m !== "object") return
    const o = m as Record<string, unknown>
    if ("region" in o) out.push({ slot, layer, sel: { region: o.region } })
    else if ("faces" in o) out.push({ slot, layer, sel: o.faces })
    else for (const c of masksIn(m)) walk(c, slot, layer)
  }
  slots.forEach((mat, slot) => (mat.layers ?? []).forEach((l, layer) => walk(l.mask, slot, layer)))
  return out
}

/** Los colores pintados en los vértices que usan unos materiales: su nombre y si cuenta su opacidad. */
export function tintsIn(slots: readonly MaterialJSON[]): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const mat of slots) for (const { set: { color: c } } of mat.layers ?? []) if (c && typeof c === "object" && !Array.isArray(c)) out.set(c.vertex, !!c.alpha || !!out.get(c.vertex))
  return out
}
/** Cómo se llama entre las marcas un canal de esos colores, repartido entre cero y su mayor valor. */
export const tintMark = (name: string, channel: number): string => `${name}\u0001${channel}`
/** Las marcas de la malla que usan unos materiales. */
export function marksIn(slots: readonly MaterialJSON[]): string[] {
  const out = new Set<string>()
  const walk = (m: Mask | undefined): void => {
    if (!m || typeof m !== "object") return
    const o = m as Record<string, unknown>
    if ("mark" in o) out.add(o.mark as string)
    for (const c of masksIn(m)) walk(c)
  }
  for (const mat of slots) for (const l of mat.layers ?? []) walk(l.mask)
  return [...out]
}

/** Qué anchuras de `edges` y `cavity` usa un conjunto de materiales para un objeto de tamaño D (0 = ninguna). */
export function maxEdgeWidth(slots: readonly MaterialJSON[], D: number): number {
  let w = 0
  const walk = (m: Mask | undefined): void => {
    if (!m) return
    if (m === "edges" || m === "cavity") w = Math.max(w, D / AUTO_SIZES[m])
    if (typeof m !== "object") return
    const o = m as Record<string, any>
    for (const k of ["edges", "cavity"]) if (k in o) w = Math.max(w, typeof o[k]?.width === "number" ? o[k].width : D / AUTO_SIZES[k])
    for (const c of masksIn(m)) walk(c)
  }
  for (const mat of slots) for (const l of mat.layers ?? []) walk(l.mask)
  return w
}

// ------------------------------------------------------------------ reparto uniforme

const tables = new Map<string, Table>()
/** Tabla de reparto de un campo. Se calcula una vez por forma del campo (las semillas y los tamaños no la cambian). */
function spread(key: string, sample: (x: number, y: number, z: number) => number): Table {
  let t = tables.get(key)
  if (t) return t
  const n = 4096
  const v = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const h = hashU32(i, 0x71a3, 7)
    v[i] = sample(((h & 2047) / 2047) * 41.7, (((h >>> 11) & 2047) / 2047) * 37.3, ((hashU32(i, 0x2b5d, 3) & 4095) / 4095) * 43.1)
  }
  t = tableFrom(v)
  tables.set(key, t)
  if (tables.size > 512) tables.delete(tables.keys().next().value!)
  return t
}
function tableFrom(v: Float64Array): Table {
  const n = v.length
  v.sort()
  // Primero los cuantiles (valor en cada 1/255 de la superficie) y de ellos la función inversa en pasos iguales
  const q = new Float64Array(256)
  for (let k = 0; k < 256; k++) q[k] = v[Math.round((k / 255) * (n - 1))]
  const lo = q[0], hi = q[255], span = hi > lo ? hi - lo : 1
  const t = new Float64Array(TABLE_N + 3)
  t[0] = lo
  t[1] = TABLE_N / span
  let j = 0
  for (let k = 0; k <= TABLE_N; k++) {
    const x = lo + (span * k) / TABLE_N
    while (j < 254 && q[j + 1] <= x) j++
    const d = q[j + 1] - q[j]
    const f = (j + (d > 0 ? (x - q[j]) / d : 0)) / 255
    t[2 + k] = f < 0 ? 0 : f > 1 ? 1 : f
  }
  return t
}

const photoTables = new WeakMap<PhotoData, Map<number, Table>>()
/** Tabla de reparto de un canal de una foto. */
function photoTable(d: PhotoData, ch: number): Table {
  let byCh = photoTables.get(d)
  if (!byCh) photoTables.set(d, (byCh = new Map()))
  let t = byCh.get(ch)
  if (t) return t
  // Una versión reducida basta: unos miles de puntos
  let k = 0
  while (k < d.levels - 1 && (d.width >> k) * (d.height >> k) > 40_000) k++
  const n = Math.max(1, d.width >> k) * Math.max(1, d.height >> k), v = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const o = (d.at[k] + i) * d.stride, c = d.words[o], e = d.has & HAS.DATA ? d.words[o + 1] : 0
    PH[0] = ((c & 255) / 255) ** 2
    PH[1] = (((c >>> 8) & 255) / 255) ** 2
    PH[2] = (((c >>> 16) & 255) / 255) ** 2
    PH[3] = (c >>> 24) / 255
    PH[4] = (e & 255) / 255
    PH[5] = ((e >>> 8) & 255) / 255
    PH[6] = (e >>> 16) / 65535
    v[i] = channelOf(ch)
  }
  byCh.set(ch, (t = tableFrom(v)))
  return t
}

/** Clave de un juego de mapas: dos materiales con las mismas imágenes comparten memoria. */
export const photoKey = (m: PhotoMaps): string => JSON.stringify([m.color ?? 0, m.opacity ?? 0, m.roughness ?? 0, m.gloss ?? 0, m.metallic ?? 0, m.height ?? 0, m.normal ?? 0, m.ao ?? 0, m.arm ?? 0, m.normalDown ? 1 : 0, m.bump ? 1 : 0, m.solid ? 1 : 0])
/** Todas las fotos de unos materiales, en capas y en máscaras. */
export function photosOf(slots: readonly MaterialJSON[]): Photo[] {
  const out: Photo[] = []
  const walk = (m: Mask | undefined): void => {
    if (!m || typeof m !== "object") return
    const o = m as Record<string, any>
    if ("image" in o) out.push(o.image)
    for (const c of masksIn(m)) walk(c)
  }
  for (const m of slots) for (const l of m.layers ?? []) {
    if (l.set.photo) out.push(l.set.photo)
    walk(l.mask)
  }
  return out
}
/** ¿Da relieve esta foto? */
export const photoRelief = (p: Photo): boolean => (p.relief ?? 1) !== 0 && !!(p.maps.normal || p.maps.height || p.maps.bump)
/** ¿Puede agujerear el objeto? */
export const photoCuts = (p: Photo): boolean => (p.alpha ?? (p.place ? "blend" : "cut")) === "cut"

/** Valor de un campo → fracción de superficie por debajo de él (0..1). */
export function equalize(t: Table, v: number): number {
  const x = (v - t[0]) * t[1]
  if (!(x > 0)) return 0
  if (x >= TABLE_N) return 1
  const i = Math.floor(x)
  return t[2 + i] + (t[3 + i] - t[2 + i]) * (x - i)
}

/**
 * Giro fijo del dominio del ruido, por filas. El ruido de gradiente se apaga en los planos de su rejilla, y las paredes,
 * mesas y cajas (medidas redondas, dibujos de tamaño redondo) caían justo en ellos: menos contraste y una cobertura
 * que no era la pedida. Girada, ninguna superficie recta coincide con la rejilla.
 */
export const SPIN = [0.747253057, -0.515452185, 0.419430463, 0.662758183, 0.624238621, -0.413615443, -0.04862571, 0.587056376, 0.808084372] as const

/** Ruido fractal con el dominio deformado por otro ruido (`warp`). kind: 0 nubes, 1 crestas, 2 bultos. */
export function warpedFbm(x0: number, y0: number, z0: number, oct: number, gain: number, lac: number, warp: number, seed: number, kind = 0, fine = 0): number {
  let x = SPIN[0] * x0 + SPIN[1] * y0 + SPIN[2] * z0, y = SPIN[3] * x0 + SPIN[4] * y0 + SPIN[5] * z0, z = SPIN[6] * x0 + SPIN[7] * y0 + SPIN[8] * z0
  if (warp > 0) {
    const wx = noise3(x + 5.2, y + 1.3, z + 7.1, seed + 17), wy = noise3(x + 9.4, y + 3.7, z + 2.8, seed + 29), wz = noise3(x + 1.9, y + 8.6, z + 4.4, seed + 43)
    x += warp * wx
    y += warp * wy
    z += warp * wz
  }
  if (kind) {
    const r = ridged(x, y, z, oct, gain, lac, seed, fine)
    return kind === 1 ? r : 1 - r
  }
  return fbm(x, y, z, oct, gain, lac, seed, fine)
}

/** Lo que cuesta mirar un campo, más o menos. En un `and` va primero lo barato: si ya da cero, lo demás no se mira. */
function costOf(n: FieldNode): number {
  switch (n.op) {
    case "and":
    case "or": return n.items.reduce((s, x) => s + costOf(x), 0)
    case "reckon": return n.fields.reduce((s, x) => s + costOf(x), 0.2 * n.steps.length)
    case "breakup": return costOf(n.a) + 3
    case "not":
    case "smooth":
    case "power":
    case "fade": return costOf(n.a)
    case "noise": return n.oct + (n.warp > 0 ? 3 : 0)
    case "mark":
    case "faces":
    case "gradient":
    case "facing": return 0.1
    case "edges": return 6
    default: return 4
  }
}

/** Los valores que toma una hoja sobre una superficie grande (para saber su media), o null si no se funde con la distancia. */
function valuesOf(n: FieldNode): number[] | null {
  const steps = Array.from({ length: 64 }, (_, i) => (i + 0.5) / 64)
  switch (n.op) {
    case "noise":
    case "cellsFill":
    case "cellsRandom":
    case "bricksRandom":
      return steps
    case "rings":
      return steps.map((v) => ringProfile(v, n.wood) * (n.wood ? 0.725 : 1))
    case "weave":
      return n.mode === 4 ? steps : Array.from({ length: 256 }, (_, i) => weaveAt(((i & 15) + 0.5) / 4, ((i >> 4) + 0.5) / 4, n.mode))
    default:
      return null
  }
}
/** Un valor de la hoja, pasado por los ajustes que lleva encima. */
function adjusted(f: FieldNode, leaf: FieldNode, v: number): number {
  if (f === leaf) return v
  if (f.op === "smooth") return smoothstep(f.lo, f.hi, adjusted(f.a, leaf, v))
  if (f.op === "power") return Math.pow(adjusted(f.a, leaf, v), f.e)
  return f.op === "not" ? 1 - adjusted(f.a, leaf, v) : v
}
export const smoothstep = (lo: number, hi: number, v: number): number => {
  if (hi === lo) return v < lo ? 0 : 1
  const t = (v - lo) / (hi - lo)
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}
/** Hebras gruesas y finas de una tela, en sus dos direcciones. u, v en hebras; w separa unas caras de otras. */
export const slubAt = (u: number, v: number, w: number): number => noise3(u, v * 0.02, w, 91) + noise3(u * 0.02, v, w, 92)
/** Lo ancho y lo oscuro que es cada anillo de una madera cambia de un año a otro: r = radio en anillos. */
export const ringYears = (r: number, seed: number): number => r + 0.6 * noise3(r * 0.31, 7.7, 3.3, seed + 9)
export const ringTone = (year: number, seed: number): number => 0.45 + (0.55 * (hashU32(year, seed, 77) >>> 8)) / 16777216
/** Un anillo: v = 0..1 desde donde empieza hasta donde acaba. */
export const ringProfile = (v: number, wood: boolean): number => (wood ? v * v * (1 - smoothstep(0.9, 1, v)) : 1 - Math.abs(2 * v - 1))

export const BREAKUP = { octaves: 3, gain: 0.5, lacunarity: 2, seed: 911 } as const

// ------------------------------------------------------------------ de la gramática a números

const DIRS: Record<string, [number, number, number]> = { "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1] }
const AXIS: Record<string, number> = { x: 0, y: 1, z: 2 }

/** Resuelve los materiales de un objeto: una entrada por ranura, con sus capas listas para evaluar. */
export function lowerTexture(prep: TexPrep): SlotIR[] {
  const D = prep.D > 1e-9 ? prep.D : 1e-9
  let faceNode = 0
  const sizeOf = (v: unknown, field: string): number => (typeof v === "number" && v > 0 ? v : D / AUTO_SIZES[field])

  const ext = [prep.max[0] - prep.min[0], prep.max[1] - prep.min[1], prep.max[2] - prep.min[2]]
  const longest = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2
  /** El material que se está resolviendo va cortado en piezas: sus dibujos usan el marco de la pieza. */
  let cut = false

  const photo = (p: Photo): PhotoIR | null => {
    const data = prep.photos[photoKey(p.maps)]
    if (!data) return null
    const laid = p.project === "uv" ? (p.sheet ? prep.sheets?.[p.sheet] : prep.uv) ?? null : null, project = p.project === "uv" && !laid ? "box" : (p.project ?? "box"), a = ((p.turn ?? 0) * Math.PI) / 180, [w, h] = p.size
    const relative = (data.has & HAS.RELATIVE) !== 0, strength = data.slope * (p.relief ?? 1), depth = p.depth ?? (project === "uv" && !p.place ? 0.004 : 0.01 * w)
    const off = p.offset ?? [0, 0], at = p.place
    return {
      data, proj: at ? (at.radius ? PROJ.wrap : PROJ.flat) : PROJ[project],
      repeat: at ? REPEAT.once : REPEAT[p.repeat ?? (data.tiles ? "tile" : "mirror")],
      iu: 1 / w, iv: 1 / h, c: Math.cos(a), s: Math.sin(a), ou: -off[0] / w, ov: -off[1] / h,
      cut: photoCuts(p) && (data.has & HAS.ALPHA) !== 0, gain: [1, 1, 1], rough: 0, glow: p.glow ?? 0,
      ku: relative ? (strength * depth) / w : strength, kv: relative ? (strength * depth) / h : strength,
      uv: project === "uv" && !at ? laid : null, unit: project === "uv" && !at ? Float64Array.of(prep.unit.k, ...prep.unit.t) : null,
      place: at ? Float64Array.of(...at.center, ...at.right, ...at.up, ...at.out, at.depth, at.radius ?? 0) : null,
    }
  }

  const cutPieces = (mat: MaterialJSON): PiecesIR | null => {
    const p = mat.pieces
    if (!p) return null
    const tiles = p.by === "tiles", d = PIECES_DEFAULTS
    const along = p.along ?? d.along
    const byPart = p.by === "parts" && prep.parts
    return {
      tiles, L: p.size?.[0] ?? 1, W: p.size?.[1] ?? 0.12, off: p.offset ?? d.offset,
      run: along === "x" ? 0 : along === "y" ? 1 : ext[1] > ext[0] * 1.001 ? 1 : 0, up: along === "z",
      gap: tiles ? (p.gap ?? d.gap) : 0, vary: p.vary ?? (p.colors ? 0 : d.vary), dyes: dyesOf(mat), tilt: tiles ? (p.tilt ?? d.tilt) : 0,
      seed: seedOf(p, prep.rnd), grain: !!mat.anisotropy && (mat.grain ?? "auto") === "auto",
      of: byPart ? prep.parts!.of : null, axis: byPart ? prep.parts!.axis : Uint8Array.of(longest),
      centre: byPart ? prep.parts!.centre : Float32Array.from([0, 1, 2], (k) => (prep.min[k] + prep.max[k]) / 2),
    }
  }

  const field = (m: Mask): FieldNode => {
    if (typeof m === "number") return { op: "const", v: m }
    if (typeof m === "string") return DIRS[m] ? field({ facing: m }) : field({ [m]: {} } as Mask)
    const o = m as Record<string, any>
    let f: FieldNode = { op: "const", v: 0 }
    let isEdge = false
    let ownWidth = 0
    if ("noise" in o) {
      const p = o.noise ?? {}
      const s = sizeOf(p.size, "noise"), oct = p.octaves ?? 4, gain = p.gain ?? 0.5, lac = p.lacunarity ?? 2, warp = p.warp ?? 0
      const st: number[] = typeof p.stretch === "number" ? [1, 1, 1] : (p.stretch ?? [1, 1, 1])
      // Un número alarga a lo largo de la veta: el eje largo de la pieza (el z de su marco) o, sin piezas, el del objeto
      const to: number[] | null = p.along === undefined ? null : typeof p.along === "string" ? [0, 1, 2].map((k) => (k === AXIS[p.along as string] ? 1 : 0)) : p.along, len = to ? Math.hypot(to[0], to[1], to[2]) || 1 : 1
      if (typeof p.stretch === "number" && !to) st[cut ? 2 : longest] = p.stretch
      const lean = to && typeof p.stretch === "number" ? (1 - 1 / p.stretch) / s : 0
      const kind = p.type === "ridged" ? 1 : p.type === "billow" ? 2 : 0
      const table = (n: number) => spread(`n${n},${gain},${lac},${warp},${kind}`, (x, y, z) => warpedFbm(x, y, z, n, gain, lac, warp, 0, kind))
      const low = oct < 2 ? oct : 2
      f = { op: "noise", ix: 1 / (s * st[0]), iy: 1 / (s * st[1]), iz: 1 / (s * st[2]), dir: to ? [to[0] / len, to[1] / len, to[2] / len] : [0, 0, 0], lean, freq: Math.max(1 / Math.min(st[0], st[1], st[2]), to && typeof p.stretch === "number" ? 1 / p.stretch : 0) / s, oct, gain, lac, warp, seed: p.seed ?? 0, kind, table: table(oct), low, tableLow: table(low) }
    } else if ("cells" in o) {
      const p = o.cells ?? {}
      const inv = 1 / sizeOf(p.size, "cells"), jitter = p.jitter ?? 1, seed = p.seed ?? 0, mode = p.mode ?? "fill"
      if (mode === "random") f = { op: "cellsRandom", inv, jitter, seed }
      else if (mode === "border") f = { op: "cellsBorder", inv, jitter, seed, border: p.border ?? 0.08 }
      else if (mode === "dots") f = { op: "cellsDots", inv, jitter, seed, r: p.radius ?? 0.25, vary: p.vary ?? 0, soft: p.soft ?? 0.2 }
      else {
        const tmp = new Float64Array(3)
        const table = spread(`c${jitter}`, (x, y, z) => {
          cells(x, y, z, jitter, 0, tmp)
          return tmp[1] - tmp[0]
        })
        f = { op: "cellsFill", inv, jitter, seed, table }
      }
    } else if ("stripes" in o) {
      const p = o.stripes ?? {}
      const inv = 1 / sizeOf(p.size, "stripes")
      const a: number[] = typeof p.axis === "string" ? [0, 0, 0] : (p.axis ?? [0, 0, 1])
      if (typeof p.axis === "string") a[AXIS[p.axis]] = 1
      const l = Math.hypot(a[0], a[1], a[2]) || 1
      f = { op: "stripes", ax: (a[0] / l) * inv, ay: (a[1] / l) * inv, az: (a[2] / l) * inv, duty: p.duty ?? 0.5, soft: p.soft ?? 0.1 }
    } else if ("rings" in o) {
      const p = o.rings ?? {}
      const s = sizeOf(p.size, "rings")
      const k = p.axis && p.axis !== "auto" ? AXIS[p.axis] : cut ? 2 : longest
      const c: number[] = p.center ?? [(prep.min[0] + prep.max[0]) / 2, (prep.min[1] + prep.max[1]) / 2, (prep.min[2] + prep.max[2]) / 2]
      // Sin centro pedido, el eje pasa a un lado de la pieza: como una tabla cortada de un tronco, no una diana
      // En una pieza cortada, la médula ya cae a una distancia al azar (pieceAt) y el anillo ondula a lo largo de la veta
      const c1 = p.center ? c[(k + 1) % 3] : cut ? 0 : c[(k + 1) % 3] + 0.35 * D, c2 = p.center ? c[(k + 2) % 3] : cut ? 0 : c[(k + 2) % 3] + 0.2 * D
      f = { op: "rings", k, c1, c2, inv: 1 / s, wi: 1 / (s * 9), wz: 1 / (s * (cut ? 130 : 9)), wobble: p.wobble ?? 0.25, seed: p.seed ?? 0, wood: p.profile === "wood" }
    } else if ("checker" in o) f = { op: "checker", inv: 1 / sizeOf(o.checker?.size, "checker") }
    else if ("dots" in o) f = { op: "dots", inv: 1 / sizeOf(o.dots?.size, "dots"), r: o.dots?.radius ?? 0.3 }
    else if ("bricks" in o) {
      const p = o.bricks ?? {}
      const base = typeof p.size === "number" ? p.size : D / AUTO_SIZES.bricks
      const sz: number[] = Array.isArray(p.size) ? p.size : [base, base / 2, base / 3]
      f = p.mode === "random"
        ? { op: "bricksRandom", L: sz[0], W: sz[1], H: sz[2], off: p.offset ?? 0.5, seed: p.seed ?? 0 }
        : { op: "bricks", L: sz[0], W: sz[1], H: sz[2], off: p.offset ?? 0.5, mw: (p.gap !== undefined ? Math.min(p.gap, sz[0] * 0.9, sz[1] * 0.9, sz[2] * 0.9) : (p.mortar ?? 0.08) * sz[2]) / 2 }
    } else if ("weave" in o) {
      const mode = Math.max(0, ["plain", "twill", "basket", "knit", "slub"].indexOf(o.weave?.mode ?? "plain"))
      f = { op: "weave", inv: 1 / sizeOf(o.weave?.size, "weave"), mode, table: mode === 4 ? spread("slub", (x, y, z) => slubAt(x, y, z)) : null }
    } else if ("gradient" in o) {
      const p = o.gradient ?? {}
      const k = AXIS[p.axis ?? "z"]
      const pos = (v: unknown, def: number): number => {
        if (typeof v === "number") return v
        const pct = typeof v === "string" ? parseFloat(v) : def
        return prep.min[k] + ((prep.max[k] - prep.min[k]) * pct) / 100
      }
      const from = pos(p.from, 0), to = pos(p.to, 100)
      f = { op: "gradient", k, from, inv: to === from ? 0 : 1 / (to - from) }
    } else if ("spot" in o) {
      const { at = [], radius = 0.02, soft = 1, mirror } = o.spot
      f = { op: "spot", P: (at as number[] | number[][]).flat(), r0: radius * (1 - Math.max(0.001, soft)), r1: radius, k: mirror ? AXIS[mirror] : -1 }
    } else if ("edges" in o || "cavity" in o) {
      const kind = "edges" in o ? "edges" : "cavity"
      ownWidth = sizeOf(o[kind]?.width, kind)
      isEdge = true
      const w = ownWidth * prep.unit.k
      if (prep.edges) f = { op: "edges", field: prep.edges, w: w < prep.edges.maxWidth ? w : prep.edges.maxWidth, ch: kind === "edges" ? 0 : 1, ...prep.unit }
    } else if ("facing" in o) {
      const d: number[] = typeof o.facing === "string" ? DIRS[o.facing] : o.facing
      const l = Math.hypot(d[0], d[1], d[2]) || 1
      const within = o.within ?? 45, soft = o.soft ?? 15
      f = {
        op: "facing", dx: d[0] / l, dy: d[1] / l, dz: d[2] / l,
        lo: Math.cos((Math.min(180, within + soft / 2) * Math.PI) / 180), hi: Math.cos((Math.max(0, within - soft / 2) * Math.PI) / 180),
      }
    } else if ("region" in o || "faces" in o) {
      const mask = prep.faceMasks[faceNode++]
      if (mask) f = { op: "faces", mask }
    } else if ("mark" in o) {
      const at = prep.marks[o.mark]
      if (at) f = { op: "mark", at, P: prep.spots!.P, corner: prep.spots!.corner, m: prep.toTex }
    } else if ("image" in o) {
      const p = photo(o.image), ch = Math.max(0, CHANNELS.indexOf(o.image.channel ?? "luminance"))
      if (p) f = { op: "image", p, ch, table: o.coverage !== undefined ? photoTable(p.data, ch) : null }
    } else if ("and" in o) f = { op: "and", items: (o.and as Mask[]).map(field).sort((a, b) => costOf(a) - costOf(b)) }
    else if ("or" in o) f = { op: "or", items: (o.or as Mask[]).map(field) }
    else if ("not" in o) f = { op: "not", a: field(o.not as Mask) }
    else if ("formula" in o) {
      const given = (o.with ?? {}) as Record<string, Mask>, names = Object.keys(given), { steps, fields, slots } = readReckoning(o.formula, names), made = new Map(names.map((k) => [k, field(given[k])]))
      // La caja del objeto se sabe aquí: su parte es una resta y un producto
      f = { op: "reckon", slots, fields: fields.map((k) => made.get(k)!), steps: steps.flatMap((s): Step[] => { if (!("at" in s) || s.at < 6) return [s]; const k = s.at - 6, w = prep.max[k] - prep.min[k]; return [{ at: k }, { put: prep.min[k] }, { deed: SUB }, { put: w > 0 ? 1 / w : 0 }, { deed: MUL }] }) }
    }

    // Ajustes, en orden fijo: breakup → coverage | levels → power → invert
    const leaf = f
    const breakup: number = o.breakup ?? (isEdge ? 0.6 : 0)
    if (breakup > 0) {
      const bs = typeof o.breakupSize === "number" ? o.breakupSize : isEdge ? ownWidth * 1.5 : D / AUTO_SIZES.breakup
      f = { op: "breakup", a: f, inv: 1 / bs, amount: breakup, table: spread("breakup", (x, y, z) => warpedFbm(x, y, z, BREAKUP.octaves, BREAKUP.gain, BREAKUP.lacunarity, 0, BREAKUP.seed)) }
    }
    if (o.coverage !== undefined) {
      const t = 1 - o.coverage, h = 0.25 * (1 - (o.sharp ?? 0.7))
      f = o.coverage <= 0 ? { op: "const", v: 0 } : o.coverage >= 1 ? { op: "const", v: 1 } : { op: "smooth", a: f, lo: t - h, hi: t + h }
    } else if (o.levels) {
      const lo: number = o.levels[0], hi: number = o.levels[1]
      f = lo < hi ? { op: "smooth", a: f, lo, hi } : { op: "not", a: { op: "smooth", a: f, lo: hi, hi: lo } }
    }
    if (o.power !== undefined && o.power !== 1) f = { op: "power", a: f, e: o.power }
    if (o.invert) f = { op: "not", a: f }
    const vals = breakup > 0 ? null : valuesOf(leaf)
    if (vals && f.op !== "const") f = { op: "fade", a: f, mean: vals.reduce((sum, v) => sum + adjusted(f, leaf, v), 0) / vals.length }
    return f
  }

  const lin = (hex: string, k = 1): [number, number, number] => {
    const c: [number, number, number] = [0, 0, 0]
    hexToLinear(hex, c)
    return [c[0] * k, c[1] * k, c[2] * k]
  }
  return prep.slots.map((mat) => {
    const pieces = cutPieces(mat)
    cut = !!pieces
    const base = new Float64Array(SURF_SIZE)
    base.set(lin(mat.color), SURF.R)
    base[SURF.METALLIC] = mat.metallic
    base[SURF.ROUGHNESS] = mat.roughness
    base.set(lin(mat.emissive, mat.emissiveStrength), SURF.ER)
    base[SURF.OPACITY] = mat.opacity
    base[SURF.TRANSMISSION] = mat.transmission ?? 0
    base[SURF.IOR] = mat.ior ?? DEFAULT_IOR
    const x = { ...EXTRA_DEFAULTS, ...definedOnly(mat) }
    LAYER_EXTRAS.forEach((k, i) => (base[EXTRA_AT[i]] = carried(k, x[k])))
    base[SURF.FILM_IOR] = x.filmIor
    base[SURF.DISPERSION] = x.dispersion
    base.set(lin(x.sheenColor), SURF.SHEEN_R)
    base[SURF.SHEEN_ROUGHNESS] = x.sheenRoughness
    base[SURF.DIFFUSE_ROUGHNESS] = x.diffuseRoughness
    base[SURF.ANISOTROPY] = x.hair || x.anisotropy
    base[SURF.GRAIN] = x.hair ? STRAND_GRAIN : x.grain === "auto" ? longest : ["x", "y", "z", "around"].indexOf(x.grain)
    const rad = x.subsurfaceRadius as number | readonly number[]
    const tint = lin(x.attenuationColor)
    for (let c = 0; c < 3; c++) {
      base[SURF.RADIUS_R + c] = typeof rad === "number" ? rad : rad[c]
      // Ley de Beer: tras `attenuationDistance` metros queda el color pedido
      base[SURF.SIGMA_R + c] = (mat.transmission ?? 0) > 0 ? -Math.log(tint[c] < 1e-4 ? 1e-4 : tint[c]) / x.attenuationDistance : 0
    }
    const touched = (k: (typeof LAYER_EXTRAS)[number]) => (mat.layers ?? []).some((l) => l.set[k] !== undefined && l.set[k] !== EXTRA_DEFAULTS[k])
    const plain = x.specular === 1 && !x.coat && !x.sheen && !x.translucency && !x.subsurface && !x.diffuseRoughness && !x.anisotropy && !x.hair && !x.film && !x.dispersion && !base[SURF.SIGMA_R] && !base[SURF.SIGMA_G] && !base[SURF.SIGMA_B]
    base[SURF.EXT] = plain && !LAYER_EXTRAS.some(touched) ? 0 : 1
    const lower = (l: Layer): LayerIR => {
      const s = l.set
      const glows = (s.emissive !== undefined || s.emissiveStrength !== undefined) && !s.photo?.glow
      const ph = s.photo ? photo(s.photo) : null
      let color = typeof s.color === "string" ? lin(s.color) : null, roughness = s.roughness ?? NaN
      if (ph && color && ph.data.has & HAS.COLOR) {
        // El color pedido es el que debe salir de media: la foto pone las diferencias
        ph.gain = color.map((c, i) => Math.min(16, c / Math.max(1e-3, ph.data.mean[i]))) as [number, number, number]
        color = null
      }
      if (ph && s.roughness !== undefined && ph.data.has & HAS.ROUGH) {
        ph.rough = s.roughness - ph.data.mean[3]
        roughness = NaN
      }
      return {
        mask: l.mask === undefined ? null : field(l.mask),
        amount: l.amount ?? 1,
        blend: l.blend === "multiply" ? 1 : l.blend === "add" ? 2 : 0,
        color,
        ramp: Array.isArray(s.color) ? s.color.flatMap((c) => lin(c)) : null,
        metallic: s.metallic ?? NaN,
        roughness,
        opacity: s.opacity ?? NaN,
        transmission: s.transmission ?? NaN,
        emission: glows && !Array.isArray(s.emissive) ? lin(s.emissive ?? mat.emissive, s.emissiveStrength ?? (s.emissive ? 1 : mat.emissiveStrength)) : null,
        embers: glows && Array.isArray(s.emissive) ? s.emissive.flatMap((c) => lin(c, s.emissiveStrength ?? 1)) : null,
        height: s.height ?? 0,
        fill: s.fill ?? 0,
        extra: LAYER_EXTRAS.some((k) => s[k] !== undefined) ? LAYER_EXTRAS.map((k) => carried(k, s[k] ?? NaN)) : null,
        photo: ph,
      }
    }
    /**
     * Una capa que lleva el color pintado en los vértices. Se reparte en capas de un canal cada una, con sus tres valores de máscara: así la entienden los dos
     * evaluadores sin saber nada nuevo. Mezclar es apagar lo de debajo y sumar; multiplicar, quitar a cada canal lo que le falta para el suyo.
     */
    const tinted = (l: Layer, { vertex, alpha }: VertexColor): LayerIR[] => {
      const { color: _c, ...others } = l.set, top = prep.tops?.[vertex], own = { ...l, set: others }
      // El objeto no los lleva: la capa solo cambia lo demás
      if (!top) return Object.keys(others).length ? [lower(own)] : []
      const mask = l.mask === undefined ? null : field(l.mask), mark = (c: number): FieldNode => ({ op: "mark", at: prep.marks[tintMark(vertex, c)], P: prep.spots!.P, corner: prep.spots!.corner, m: prep.toTex })
      const with_ = (f: FieldNode): FieldNode => (mask ? { op: "and", items: [f, mask] } : f), only = (c: number, v: number, rest: number): [number, number, number] => [0, 1, 2].map((k) => (k === c ? v : rest)) as [number, number, number]
      const bare = (f: FieldNode | null, blend: 0 | 1 | 2, color: [number, number, number] | null, opacity = NaN): LayerIR => ({ ...lower({ name: l.name, set: {}, amount: l.amount }), mask: f, blend, color, opacity })
      const out: LayerIR[] = []
      if (l.blend === "multiply") {
        const bright = Math.max(1, top[0], top[1], top[2])
        if (bright > 1) out.push(bare(mask, 1, [bright, bright, bright]))
        for (const c of [0, 1, 2]) out.push(bare(with_({ op: "not", a: mark(c) }), 1, only(c, 0, 1)), ...(top[c] === bright ? [] : [bare(mask, 1, only(c, top[c] / bright, 1))]))
      } else {
        if (l.blend !== "add") out.push(bare(mask, 0, [0, 0, 0]))
        for (const c of [0, 1, 2]) if (top[c] > 0) out.push(bare(with_(mark(c)), 2, only(c, top[c], 0)))
      }
      if (alpha && top[3]) out.push(bare(with_({ op: "not", a: mark(3) }), 0, null, 0))
      return Object.keys(others).length ? [...out, lower({ ...own, blend: l.blend })] : out
    }
    const layers = (mat.layers ?? []).flatMap((l): LayerIR[] => {
      const s = l.set
      if (s.color && typeof s.color === "object" && !Array.isArray(s.color)) return tinted(l, s.color)
      return [lower(l)]
    })
    // La junta entre tablas o losas es una capa más, la de encima; salvo de las que llenan el relieve, que también la tapan
    const cover = layers.findIndex((l) => l.fill > 0)
    if (pieces && pieces.gap > 0)
      layers.splice(cover < 0 ? layers.length : cover, 0, { mask: { op: "joint", p: pieces }, amount: 0.9, blend: 0, color: lin(mat.pieces!.gapColor ?? PIECES_DEFAULTS.gapColor), ramp: null, embers: null, metallic: 0, roughness: 0.95, opacity: NaN, transmission: NaN, emission: null, height: -Math.min(0.003, pieces.gap * 0.6), fill: 0, extra: null, photo: null })
    const holes = layers.filter((l) => l.photo?.cut || !Number.isNaN(l.opacity)), h = holes[0]
    const alone = holes.length === 1 && !pieces && h.photo?.cut && !h.mask && Number.isNaN(h.opacity)
    return { base, layers, pieces, cut: alone ? { photo: h.photo!, amount: Math.max(0, Math.min(1, h.amount)) } : null }
  })
}

// ------------------------------------------------------------------ piezas

const seedOf = (p: Pieces, rnd: number): number => (Math.imul(p.seed ?? PIECES_DEFAULTS.seed, 0x9e3779b1) ^ rnd) >>> 0
function dyesOf(mat: MaterialJSON): Float64Array | null {
  const list = mat.pieces?.colors
  if (!list) return null
  const base = new Float64Array(3), out = new Float64Array(list.length * 3), c = new Float64Array(3)
  hexToLinear(mat.color, base)
  list.forEach((hex, i) => {
    hexToLinear(hex, c)
    for (let k = 0; k < 3; k++) out[i * 3 + k] = c[k] / Math.max(1e-3, base[k])
  })
  return out
}
/** Qué tono le toca a una pieza y, si hay paleta, qué color. */
const toneOf = (id: number, vary: number): number => 1 + vary * (((hashU32(id, 0x35, 7) & 1023) / 1023) * 2 - 1)
const dyeOf = (id: number, count: number): number => hashU32(id, 0x51, 11) % count
/**
 * Por cuánto se multiplica el color de un objeto entero que es una sola pieza (`by: "object"`), y qué color de la paleta le ha tocado:
 * con eso, mil copias comparten una textura. null si no es así. `rnd`: su número propio (TexPrep.rnd).
 */
export function wholeTone(mat: MaterialJSON, rnd: number): { tone: [number, number, number]; dye: number } | null {
  const p = mat.pieces
  if (p?.by !== "object") return null
  const id = hashU32(0, seedOf(p, rnd) | 0, 0x9d2c), dyes = dyesOf(mat), dye = dyes ? dyeOf(id, dyes.length / 3) : 0, k = toneOf(id, p.vary ?? (dyes ? 0 : PIECES_DEFAULTS.vary))
  return { tone: [0, 1, 2].map((c) => k * (dyes ? dyes[dye * 3 + c] : 1)) as [number, number, number], dye }
}

/**
 * El marco de la pieza que hay en un punto. Escribe en out: [0..2] qué eje del objeto es cada eje del dibujo (el z del
 * dibujo es la veta), [3..5] cuánto se desplaza (el z queda en 0 a mitad de la pieza), [6] tono (multiplica el color),
 * [7..8] inclinación de la losa en x y z del dibujo, [9..10] cuánto se tuerce el tronco (x e y por metro de veta),
 * [11] por dónde empieza el dibujo a lo largo de la veta y [12] qué color de la paleta le toca.
 */
export function pieceAt(P: PiecesIR, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number, out: Float64Array): void {
  let id: number
  if (P.tiles) {
    const t = tileAt(P, px, py, pz, nx, ny, nz)
    id = hashU32(t.col, t.row, (P.seed + t.w * 7919) | 0)
    out[0] = t.c
    out[1] = t.w
    out[2] = t.r
    // Centrado en la tabla: la médula del tronco queda a un palmo, no en la otra punta de la habitación
    out[3] = -(t.row + 0.5) * P.W
    out[4] = -(t.w === 0 ? px : t.w === 1 ? py : pz)
    out[5] = -(t.col + 0.5 - P.off * t.row) * P.L
  } else {
    const part = P.of ? P.of[tri] : 0, k = P.axis[part]
    id = hashU32(part, P.seed | 0, 0x9d2c)
    out[0] = (k + 1) % 3
    out[1] = (k + 2) % 3
    out[2] = k
    for (let i = 0; i < 3; i++) out[3 + i] = -P.centre[part * 3 + out[i]]
  }
  const a = (id & 1023) / 1023, b = ((id >>> 10) & 1023) / 1023
  out[3] += (id & 1 ? 1 : -1) * (0.05 + 0.2 * a)
  out[4] += (id & 1024 ? 1 : -1) * (0.03 + 0.12 * b)
  out[11] = ((id >>> 20) & 1023) * 0.05
  const h = hashU32(id, 0x35, 7), g = hashU32(id, 0x71, 3)
  out[6] = toneOf(id, P.vary)
  out[12] = P.dyes ? dyeOf(id, P.dyes.length / 3) : 0
  out[7] = P.tilt * ((((h >>> 10) & 1023) / 1023) * 2 - 1)
  out[8] = P.tilt * ((((h >>> 20) & 1023) / 1023) * 2 - 1)
  out[9] = 0.07 * (((g & 1023) / 1023) * 2 - 1)
  out[10] = 0.07 * ((((g >>> 10) & 1023) / 1023) * 2 - 1)
}

const TILE = { r: 0, c: 0, w: 0, col: 0, row: 0, edge: 0 }
/** Losa que hay en un punto: ejes (r = largo, c = ancho, w = el de la cara), número de hilada y de losa, y distancia al borde. */
export function tileAt(P: PiecesIR, px: number, py: number, pz: number, nx: number, ny: number, nz: number): typeof TILE {
  const ax = nx < 0 ? -nx : nx, ay = ny < 0 ? -ny : ny, az = nz < 0 ? -nz : nz
  const w = az >= ax && az >= ay ? 2 : ax >= ay ? 0 : 1
  let r: number, c: number
  if (w === 2) {
    r = P.run
    c = 1 - r
  } else {
    r = P.up ? 2 : 1 - w
    c = P.up ? 1 - w : 2
  }
  const v = (c === 0 ? px : c === 1 ? py : pz) / P.W, row = Math.floor(v)
  const u = (r === 0 ? px : r === 1 ? py : pz) / P.L + P.off * row, col = Math.floor(u)
  const fu = (u - col) * P.L, fv = (v - row) * P.W
  TILE.r = r
  TILE.c = c
  TILE.w = w
  TILE.col = col
  TILE.row = row
  TILE.edge = Math.min(fu, P.L - fu, fv, P.W - fv)
  return TILE
}

/** Tejido en una cara: altura (0..1) del hilo que queda por encima. u, v en hilos. */
export function weaveAt(u: number, v: number, mode: number): number {
  const iu = Math.floor(u), iv = Math.floor(v)
  const fu = u - iu - 0.5, fv = v - iv - 0.5
  if (mode === 3) {
    // Punto: dos ramas inclinadas por malla
    const d = Math.abs((fu < 0 ? -fu : fu) - 0.13 - 0.2 * (fv + 0.5)) / 0.19
    return d >= 1 ? 0 : Math.sqrt(1 - d * d) * (0.75 + 0.25 * Math.cos(2 * Math.PI * fv))
  }
  const over = mode === 0 ? ((iu + iv) & 1) === 0 : mode === 1 ? ((iu - iv) & 3) < 2 : (((iu >> 1) + (iv >> 1)) & 1) === 0
  const across = over ? fu : fv, along = over ? fv : fu
  const dip = mode === 0 ? 0.4 : 0.2
  return Math.sqrt(1 - across * across * 3.4) * (1 - dip + dip * Math.cos(2 * Math.PI * along))
}

/** Copia sin las claves que están a undefined (para que no tapen los valores por defecto). */
function definedOnly<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}
