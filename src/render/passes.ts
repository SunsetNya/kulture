// Los pases de una imagen: con lo que apuntó el trazador (parts.ts), la luz por partes, sin ruido y sumando justo la imagen; las sombras y la oclusión; dónde
// está, hacia dónde mira y cómo se mueve lo que se ve; y los recortes por objeto y por material (Cryptomatte). Salen con los nombres y las cuentas de Blender,
// para que quien los abra los reconozca. Se carga solo si alguien los pide.

import { type State, type Obj, isBent, meshed, isShown, neutralMesh, shownTriangles, textureMesh, textureTriangles, uvOf, worldBox, worldMatrix } from "../core/doc.ts"
import { type Eye, bent, eyeOf } from "../core/eye.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { ExrChannel, Attribute } from "../io/exr.ts"
import { triangleCorners } from "../mesh/uv.ts"
import { share } from "../side/pool.ts"
import { slotMaterials } from "../tex/prepare.ts"
import { PART, PART_STRIDE, RANKS } from "./parts.ts"
import { PASSES } from "./pass-names.ts"
import { BUNCH, DONE, LIGHTS, settleParts } from "./settle.ts"
import type { Film, PackedScene, RenderOptions, SheetPlan } from "./types.ts"

export type Pass = keyof typeof PASSES
const NAMES = Object.keys(PASSES) as Pass[], LIGHT: readonly Pass[] = ["diffuse", "glossy", "transmission", "volume", "emission", "environment"], USUAL: readonly Pass[] = [...LIGHT, "shadow", "catcher", "depth", "normal", "objects", "materials"]
/** Otros nombres con los que se piden. */
const ALIAS: Record<string, Pass | readonly Pass[]> = {
  light: LIGHT, beauty: LIGHT, all: NAMES, everything: NAMES, reflection: "glossy", specular: "glossy", glass: "transmission", refraction: "transmission", emit: "emission", emissive: "emission", background: "environment", env: "environment", shadows: "shadow", shadow_catcher: "catcher", ambient_occlusion: "ao", occlusion: "ao", z: "depth", fog: "mist", haze: "mist", denoising: "guides", denoising_data: "guides", denoise: "guides", oidn: "guides",
  normals: "normal", world_position: "position", p: "position", uvs: "uv", motion: "vector", motion_vector: "vector", velocity: "vector", object: "objects", object_id: "objects", cryptomatte: ["objects", "materials"], crypto: ["objects", "materials"], masks: ["objects", "materials"], matte: "objects", material: "materials", material_id: "materials", volumetric: "volume", smoke: "volume", albedo: "diffuse", base_color: "diffuse",
}
export type Wanted = { passes: ReadonlySet<Pass>; /** Metros hasta los que mira la oclusión; 0 si no se pide. */ around: number; /** Entre qué distancias va la niebla; sin decir, de lo más cercano a lo más lejano de la escena. */ mist?: readonly [near: number, far: number] }

/** Lee `passes`: true, un nombre, una lista, o { list, ao: metros }. null si no se pide nada. */
export function readPasses(v: unknown): Wanted | null {
  if (v === undefined || v === null || v === false) return null
  let list: unknown = v, reach: unknown, mist: Wanted["mist"]
  if (typeof v === "object" && !Array.isArray(v)) {
    const { list: inside, ao, mist: fog, ...other } = v as Record<string, unknown>, odd = Object.keys(other)[0]
    if (odd) throw new KultureError("bad_params", `\`passes\` no lleva \`${odd}\`.`, { path: `passes.${odd}`, hint: "{ list: [\"diffuse\", \"ao\", \"mist\"], ao: 0.5, mist: [2, 12] }: ao es hasta cuántos metros mira la oclusión, y mist, entre qué distancias va la niebla.", example: { passes: { list: "all", ao: 0.5 } } })
    if (ao !== undefined && (typeof ao !== "number" || !(ao > 0))) throw new KultureError("bad_params", "`passes.ao` son los metros hasta los que mira la oclusión.", { path: "passes.ao", received: ao, example: { passes: { list: ["ao"], ao: 0.5 } } })
    reach = ao
    list = inside ?? true
    if (fog !== undefined) {
      const [near, far] = Array.isArray(fog) ? fog : [NaN, NaN]
      if (!(near >= 0 && far > near)) throw new KultureError("bad_params", "`passes.mist` son dos distancias a la cámara, en metros: donde empieza la niebla y donde ya lo tapa todo.", { path: "passes.mist", received: fog, example: { passes: { list: ["mist"], mist: [2, 12] } } })
      mist = [near, far]
      if (list !== true) list = [list, "mist"].flat()
    }
    if (ao !== undefined && list !== true && !NAMES.includes("ao")) list = [list, "ao"].flat()
  }
  const out = new Set<Pass>(), names = list === true ? USUAL : Array.isArray(list) ? list : [list]
  for (const n of names) {
    const key = String(n).trim().toLowerCase().replace(/[\s-]+/g, "_"), hit = NAMES.includes(key as Pass) ? (key as Pass) : ALIAS[key] ?? ALIAS[key.replace(/_(direct|indirect|color)$/, "")] ?? (NAMES.includes(key.replace(/_(direct|indirect|color)$/, "") as Pass) ? (key.replace(/_(direct|indirect|color)$/, "") as Pass) : undefined)
    if (!hit && /^light(_?groups?|s)$|^luces$/.test(key)) throw new KultureError("bad_params", "Lo que pone cada luz no va en los pases, sino en capas.", { path: "passes", hint: "La imagen y, aparte, una versión por luz; sumadas dan la imagen.", example: { layers: "lights", file: "luces.exr" } })
    if (!hit) throw new KultureError("bad_params", `No hay ningún pase "${String(n)}".`, { path: "passes", hint: `Pases: ${NAMES.join(", ")}; o "all", todos. true da los corrientes.${suggest(String(n), [...NAMES, ...Object.keys(ALIAS)])}`, example: { passes: ["diffuse", "glossy", "depth", "objects"], file: "foto.exr" } })
    for (const p of typeof hit === "string" ? [hit] : hit) out.add(p)
  }
  if (!out.size) throw new KultureError("bad_params", "`passes` está vacío.", { path: "passes", example: { passes: true } })
  if (reach !== undefined) out.add("ao")
  if (mist) out.add("mist")
  return { passes: out, ...(mist ? { mist } : {}), around: out.has("ao") ? ((reach as number | undefined) ?? 1) : 0 }
}

/** Los materiales de cada objeto de la escena, por ranura, numerados desde 1, y cómo se llaman. */
export function materialsIn(state: State, objects: PackedScene["objects"]): { lists: readonly (readonly number[])[]; names: string[] } {
  const known = new Map<string, number>(), names: string[] = [], shared = new Map<string, readonly number[]>()
  const lists = objects.map(({ id }) => {
    const ids = slotMaterials(state, state.objects.get(id)!).map((m) => m.id), key = ids.join("|")
    let list = shared.get(key)
    if (!list) shared.set(key, (list = ids.map((m) => known.get(m) ?? (names.push(m), known.set(m, names.length), names.length))))
    return list
  })
  return { lists, names }
}

/** Un canal en un sitio suyo, con la precisión con la que se va a guardar: la película de la que sale ocupa cien veces más. */
export function kept(c: ExrChannel, n: number): ExrChannel {
  const { data, at = 0, step = 1, times = 1 } = c, out = c.as === "uint" ? new Uint32Array(n) : c.as === "float" ? new Float32Array(n) : new Float16Array(n)
  for (let i = 0, o = at; i < n; i++, o += step) out[i] = data[o] * times
  return { name: c.name, data: out, ...(c.as ? { as: c.as } : {}) }
}

// ------------------------------------------------------------------ Cryptomatte

/** MurmurHash3 de 32 bits: el que pide la norma. */
export function murmur(text: string): number {
  const b = Buffer.from(text, "utf8"), n = b.length >> 2, rot = (x: number, r: number): number => (x << r) | (x >>> (32 - r))
  let h = 0
  for (let i = 0; i < n; i++) h = (Math.imul(rot(h ^ Math.imul(rot(Math.imul(b.readInt32LE(i * 4), 0xcc9e2d51), 15), 0x1b873593), 13), 5) + 0xe6546b64) | 0
  let k = 0
  for (let i = b.length - 1; i >= n * 4; i--) k = (k << 8) | b[i]
  if (b.length & 3) h ^= Math.imul(rot(Math.imul(k, 0xcc9e2d51), 15), 0x1b873593)
  h ^= b.length
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}
/** El número con el que va un nombre en la imagen: sus bits, leídos como un real que no sea ni infinito ni casi cero. */
export function idOf(name: string): number {
  const h = murmur(name), e = (h >>> 23) & 255
  return e === 0 || e === 255 ? (h ^ (1 << 23)) >>> 0 : h
}
const hex = (v: number): string => v.toString(16).padStart(8, "0")
/** Lo que un EXR lleva apuntado de una lista de recortes: cómo se llama cada número. */
function manifest(layer: string, names: readonly string[]): Record<string, Attribute> {
  const at = `cryptomatte/${hex(murmur(layer)).slice(0, 7)}`
  return { [`${at}/name`]: layer, [`${at}/hash`]: "MurmurHash3_32", [`${at}/conversion`]: "uint32_to_float32", [`${at}/manifest`]: JSON.stringify(Object.fromEntries(names.map((n) => [n, hex(idOf(n))]))) }
}

// ------------------------------------------------------------------ dónde está lo que se ve

/** Una malla de la escena en un instante, para saber dónde cae un punto suyo. */
type Seat = { P: Float32Array; corner: Uint32Array | ArrayLike<number>; m: ArrayLike<number> }
const seatOf = (state: State | null, id: string, count: number): Seat | null => {
  const o = state?.objects.get(id)
  if (!o?.mesh) return null
  const t = shownTriangles(o)
  // Un líquido lleva otra malla en cada fotograma: ahí no hay punto que seguir
  return count >= 0 && t.triFace.length !== count ? null : { P: t.P as Float32Array, corner: t.corner, m: worldMatrix(state!, o) }
}
/** Dónde está el punto del triángulo `t` con esos pesos. */
function pointOn({ P, corner, m }: Seat, t: number, u: number, v: number, out: Float64Array): void {
  const a = corner[t * 3] * 3, b = corner[t * 3 + 1] * 3, c = corner[t * 3 + 2] * 3, w = 1 - u - v, x = w * P[a] + u * P[b] + v * P[c], y = w * P[a + 1] + u * P[b + 1] + v * P[c + 1], z = w * P[a + 2] + u * P[b + 2] + v * P[c + 2]
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12]
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13]
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14]
}
/** Dónde cae un punto en la imagen entera, en píxeles y con la vertical hacia arriba; y su distancia a lo largo de la mirada. */
function pixelOf(e: Eye, W: number, H: number, p: Float64Array, out: Float64Array): void {
  const x = p[0] - e.eye[0], y = p[1] - e.eye[1], z = p[2] - e.eye[2], f = x * e.forward[0] + y * e.forward[1] + z * e.forward[2], k = e.ortho ? 1 : f || 1e-9, a = (x * e.right[0] + y * e.right[1] + z * e.right[2]) / k, b = (x * e.up[0] + y * e.up[1] + z * e.up[2]) / k, s = bent(e.bend, a * a + b * b)
  out[0] = (0.5 + (a * s) / (2 * e.tanX)) * W
  out[1] = (0.5 + (b * s) / (2 * e.tanY)) * H
  out[2] = f
}
/** Lo que hace falta para saber qué se ve en cada punto: la escena de ahora y las de los fotogramas de antes y de después, por dónde mira la cámara en cada una, y el tamaño de la imagen entera. */
export type Sight = { state: State; before: State | null; after: State | null; eye: Eye; eyeBefore: Eye; eyeAfter: Eye; width: number; height: number }
const FAR_AWAY = 1e10
/** Los que dicen dónde está lo que se ve. */
const PLACED = ["position", "depth", "vector", "uv"] as const
/** Los pases de sitio: posición, distancia, movimiento y UV, sacados de las mallas del documento. */
function place(film: Film, ids: readonly string[], w: Wanted["passes"], sight: Sight): void {
  if (!PLACED.some((p) => w.has(p))) return
  const parts = film.parts!, { state, before, after, eye, eyeBefore, eyeAfter, width: W, height: H } = sight, p = new Float64Array(3), now = new Float64Array(3), then = new Float64Array(3), moves = w.has("vector"), painted = w.has("uv")
  type One = { seat: Seat; before: Seat | null; after: Seat | null; uv: Float32Array | null; at: Uint32Array | null }
  const known = new Map<number, One>()
  const get = (k: number): One => {
    let one = known.get(k)
    if (!one) {
      const id = ids[k], seat = seatOf(state, id, -1)!, n = seat.corner.length / 3, o = state.objects.get(id) as Obj, uv = painted ? uvOf(o) : null
      known.set(k, (one = { seat, before: moves ? seatOf(before, id, n) : null, after: moves ? seatOf(after, id, n) : null, uv, at: uv ? triangleCorners(isBent(o) ? textureMesh(o) : neutralMesh(o), textureTriangles(o)) : null }))
    }
    return one
  }
  // En las sumas, todo lo de un punto va junto; en las hojas de la tarjeta, cada número por su lado
  const { sheets } = film, n = film.width * film.height, touch = sheets ? [0, 1, 2, 3].map((c) => sheets.at.get(PART.TOUCH + c)!) : [parts, parts, parts, parts], made: [number, Float32Array | Float16Array][] = []
  const seats = (at: number, count: number): (Float32Array | Float16Array)[] => Array.from({ length: count }, (_, c) => { if (!sheets) return parts; const a = new Float32Array(new SharedArrayBuffer(n * 4)); made.push([at + c, a]); return a })
  const S = sheets ? 1 : PART_STRIDE, at = (k: number): number => (sheets ? 0 : k), [T0, T1, T2, T3] = touch, [X, Y, Z] = seats(DONE.POSITION, 3), [V0, V1, V2, V3] = seats(DONE.VECTOR, 4), [U0, U1] = seats(DONE.UV, 2), [D] = seats(DONE.DEPTH, 1)
  const t0 = at(PART.TOUCH), t1 = at(PART.TOUCH + 1), t2 = at(PART.TOUCH + 2), t3 = at(PART.TOUCH + 3), x = at(DONE.POSITION), y = at(DONE.POSITION + 1), z = at(DONE.POSITION + 2), v0 = at(DONE.VECTOR), v1 = at(DONE.VECTOR + 1), v2 = at(DONE.VECTOR + 2), v3 = at(DONE.VECTOR + 3), u0 = at(DONE.UV), u1 = at(DONE.UV + 1), d = at(DONE.DEPTH)
  for (let i = 0, o = 0; i < n; i++, o += S) {
    const k = T0[o + t0] - 1, t = T1[o + t1], u = T2[o + t2], v = T3[o + t3]
    X[o + x] = Y[o + y] = Z[o + z] = V0[o + v0] = V1[o + v1] = V2[o + v2] = V3[o + v3] = U0[o + u0] = U1[o + u1] = 0
    D[o + d] = FAR_AWAY
    if (k < 0) continue
    const one = get(k)
    pointOn(one.seat, t, u, v, p)
    X[o + x] = p[0]
    Y[o + y] = p[1]
    Z[o + z] = p[2]
    pixelOf(eye, W, H, p, now)
    D[o + d] = now[2]
    if (moves) {
      // Como en Blender: de dónde viene (x, y) y lo que le queda por andar, cambiado de signo (z, w)
      const from = one.before ?? one.seat, to = one.after ?? one.seat
      pointOn(from, t, u, v, p)
      pixelOf(eyeBefore, W, H, p, then)
      V0[o + v0] = then[0] - now[0]
      V1[o + v1] = then[1] - now[1]
      pointOn(to, t, u, v, p)
      pixelOf(eyeAfter, W, H, p, then)
      V2[o + v2] = now[0] - then[0]
      V3[o + v3] = now[1] - then[1]
    }
    if (one.uv && one.at) {
      const a = one.at[t * 3] * 2, b = one.at[t * 3 + 1] * 2, c = one.at[t * 3 + 2] * 2, q = 1 - u - v
      U0[o + u0] = q * one.uv[a] + u * one.uv[b] + v * one.uv[c]
      U1[o + u1] = q * one.uv[a + 1] + u * one.uv[b + 1] + v * one.uv[c + 1]
    }
  }
  for (const [k, a] of made) sheets!.at.set(k, a)
}

/** Los pases que son luz repartida: sin ninguno, ni se reparte ni se limpia por partes. */
const LIT = ["diffuse", "glossy", "transmission", "volume", "emission", "shadow"] as const
/** Lo que hay que traer de la tarjeta para esos pases: la luz y los colores, en mitades; lo que no es luz, en reales. */
function planFor(w: Wanted["passes"], gain: SheetPlan["gain"]): SheetPlan {
  const run = (from: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i), halves: number[] = [], reals: number[] = [], colors: number[] = []
  for (const [p, at] of [["diffuse", PART.DIFFUSE_DIRECT], ["glossy", PART.GLOSSY_DIRECT], ["transmission", PART.TRANSMISSION_DIRECT]] as const) if (w.has(p)) (halves.push(...run(at, 6)), colors.push(...run(PART.DIFFUSE_COLOR + at / 2, 3)))
  if (w.has("volume")) halves.push(...run(PART.VOLUME_DIRECT, 6))
  if (w.has("emission")) halves.push(...run(PART.EMISSION, 3))
  const lights = halves.length
  halves.push(...colors, ...(w.has("shadow") ? run(DONE.SHADOW, 3) : []), ...(w.has("ao") ? [DONE.AO] : []))
  if (w.has("normal")) reals.push(...run(DONE.NORMAL, 3))
  if (w.has("objects")) reals.push(...run(DONE.OBJECTS, RANKS * 2))
  if (w.has("materials")) reals.push(...run(DONE.MATERIALS, RANKS * 2))
  if (PLACED.some((p) => w.has(p))) reals.push(...run(PART.TOUCH, 4))
  return { halves, lights, reals, gain }
}

const hashes = (names: readonly string[]): Float32Array => {
  const out = new Float32Array(names.length + 1), bits = new Uint32Array(out.buffer)
  names.forEach((n, i) => (bits[i + 1] = idOf(n)))
  return out
}
export type Split = { /** Las muestras que lleva cada punto. */ samples: number; wanted: Wanted; ids: readonly string[]; names: readonly string[]; /** Qué parte de la luz se lleva cada cosa, de 0 a 1. Vacío si no se ha repartido. */ shares: Record<string, number> }
/**
 * Lo que hay que añadir a una escena empaquetada para que se trace por partes, y qué hacer cuando lo esté. `around`: la escena de un fotograma antes y uno
 * después, si algo se mueve. `camera`: la cámara, si es una de la escena.
 */
export function splitting(wanted: Wanted, scene: PackedScene, state: State, size: { width: number; height: number }, camera: string | null, around: { before: State; after: State } | null): { parts: NonNullable<PackedScene["parts"]>; finish: NonNullable<RenderOptions["finish"]> } {
  const { lists, names } = materialsIn(state, scene.objects), ids = scene.objects.map((o) => o.id), c = scene.camera, eye: Eye = { eye: c.eye, right: c.right, up: c.up, forward: c.forward, tanX: c.tanX / (c.crop?.w ?? 1), tanY: c.tanY / (c.crop?.h ?? 1), ortho: c.ortho, ...(c.bend ? { bend: c.bend } : {}), ...(c.shift ? { shift: c.shift } : {}), ...(c.fish ? { fish: c.fish } : {}) }
  if (wanted.passes.has("mist") && !wanted.mist) wanted = { ...wanted, mist: reachOf(state, c.eye) }
  const from = (s: State | undefined): Eye => { const o = camera ? s?.objects.get(camera) : undefined; return o?.camera ? eyeOf(s!, o, size.width / size.height) : eye }
  const sight: Sight = { state, before: around?.before ?? null, after: around?.after ?? null, eye, eyeBefore: from(around?.before), eyeAfter: from(around?.after), ...size }
  return { parts: { materials: lists, around: wanted.around, light: LIT.some((p) => wanted.passes.has(p)), ...(wanted.passes.has("guides") ? { guides: true } : {}) }, finish: (film, samples, clean, how) => finishParts(film, samples, clean, wanted, ids, names, sight, how) }
}
/** Deja en su sitio los pases de una película ya trazada. `denoise`: le quita el ruido a una parte (la que empieza en ese número). */
async function finishParts(film: Film, samples: number, clean: Parameters<NonNullable<RenderOptions["finish"]>>[2], wanted: Wanted, ids: readonly string[], names: readonly string[], sight: Sight, { denoise, parts: settle, gain: exposed }: Parameters<NonNullable<RenderOptions["finish"]>>[3]): Promise<Split> {
  // Con la escena vacía queda polvo de la red: eso no es luz de nadie
  const lit = LIT.some((p) => wanted.passes.has(p))
  const shared = async (total: readonly number[]): Promise<Split> => { const gain = await exposed, sum = total.reduce((a, b) => a + b, 0), all = sum * gain > film.width * film.height * 1e-6 ? sum : Infinity; return { samples: Math.max(1, samples), wanted, ids, names, shares: !lit ? {} : Object.fromEntries(["diffuse", "glossy", "transmission", "volume", "emission"].map((k, i) => [k, total[i] / all])) } }
  if (settle) {
    const total = await settle(lit ? clean?.light ?? null : null, hashes(ids), hashes(names), planFor(wanted.passes, exposed))
    place(film, ids, wanted.passes, sight)
    return shared(total)
  }
  const parts = film.parts!, n = film.width * film.height, some = LIGHTS.map(() => false)
  for (let i = 0, o = 0; i < n; i++, o += PART_STRIDE) for (let k = 0; k < 8; k++) if (!some[k] && parts[o + LIGHTS[k]] + parts[o + LIGHTS[k] + 1] + parts[o + LIGHTS[k] + 2] > 0) some[k] = true
  const cleaned: (Float32Array | null)[] = []
  for (let k = 0; k < 8; k++) cleaned.push(clean && denoise && lit && some[k] ? await denoise(LIGHTS[k]) : null)
  const groups = Math.ceil(n / BUNCH), sums = new Float64Array(new SharedArrayBuffer(groups * 9 * 8))
  // El triángulo que se ve en cada punto se mira después, y las sombras ocupan su sitio: primero la luz
  share("settleParts", settleParts, { parts, S: Math.max(1, samples), colorA: film.colorA, colorB: film.colorB, light: clean?.light ?? null, clean: cleaned, objects: hashes(ids), materials: hashes(names), sums }, groups)
  place(film, ids, wanted.passes, sight)
  const total = [0, 0, 0, 0, 0]
  for (let b = 0; b < groups; b++) for (let k = 0; k < 5; k++) total[k] += sums[b * 9 + k]
  return shared(total)
}

/** Lo lejos que está lo que se ve en cada punto, de 0 a 1. Sale de medias, y no de una sola muestra: por eso los cantos quedan suaves, también contra el fondo. */
function mistOf(film: Film, samples: number, [near, far]: readonly [number, number]): Float32Array {
  const { alpha, depth } = film, out = new Float32Array(alpha.length)
  for (let i = 0; i < alpha.length; i++) {
    const a = Math.min(1, alpha[i] / samples), d = a > 0 ? depth[i] / alpha[i] : far
    out[i] = 1 - a * (1 - Math.max(0, Math.min(1, (d - near) / (far - near))))
  }
  return out
}
/** Desde lo más cercano hasta lo más lejano de la escena: lo mismo en un trozo, en una capa y en la imagen entera. */
function reachOf(state: State, eye: readonly number[]): [near: number, far: number] {
  let near = Infinity, far = 0
  for (const o of state.objects.values()) {
    if (!meshed(o) || !isShown(state, o)) continue
    const { min, max } = worldBox(state, o)
    if (min[0] > max[0]) continue
    near = Math.min(near, Math.hypot(...eye.map((e, c) => Math.max(min[c] - e, e - max[c], 0))))
    far = Math.max(far, Math.hypot(...eye.map((e, c) => Math.max(Math.abs(min[c] - e), Math.abs(max[c] - e)))))
  }
  return far > near ? [near, far] : [0, 1]
}

/** Los pases como canales de un EXR, con los nombres de Blender. `gain`: la exposición con la que va la luz. `behind`: el fondo, y `shade`, lo que le quitan las sombras, tres números por punto. */
export function passChannels(film: Film, { wanted, ids, names, samples }: Split, layer: string, gain: number, behind: Float32Array | null, shade: Float32Array | null): { channels: ExrChannel[]; notes: Record<string, Attribute> } {
  const data = film.parts!, out: ExrChannel[] = [], notes: Record<string, Attribute> = {}, { passes } = wanted
  const { sheets } = film
  /** `times`: solo la luz lo lleva. En las hojas de la tarjeta ya viene expuesta, y solo cambia si se revela de otra manera. */
  const put = (name: string, at: number, letters: string, times = 1, as?: "float"): void => void [...letters].forEach((l, i) => {
    const own = sheets && times !== 1 ? times / sheets.gain : times
    out.push({ name: `${layer}.${name}.${l}`, ...(sheets ? { data: sheets.at.get(at + i)! } : { data, at: at + i, step: PART_STRIDE }), ...(own === 1 ? {} : { times: own }), ...(as ? { as } : {}) })
  })
  for (const [p, name, at] of [["diffuse", "Diffuse", PART.DIFFUSE_DIRECT], ["glossy", "Glossy", PART.GLOSSY_DIRECT], ["transmission", "Transmission", PART.TRANSMISSION_DIRECT]] as const) if (passes.has(p)) {
    put(`${name} Direct`, at, "RGB", gain)
    put(`${name} Indirect`, at + 3, "RGB", gain)
    put(`${name} Color`, PART.DIFFUSE_COLOR + at / 2, "RGB")
  }
  if (passes.has("volume")) (put("Volume Direct", PART.VOLUME_DIRECT, "RGB", gain), put("Volume Indirect", PART.VOLUME_INDIRECT, "RGB", gain))
  if (passes.has("emission")) put("Emission", PART.EMISSION, "RGB", gain)
  if (passes.has("environment") && behind) [..."RGB"].forEach((l, i) => out.push({ name: `${layer}.Environment.${l}`, data: behind, at: i, step: 3 }))
  if (passes.has("catcher") && shade) [..."RGB"].forEach((l, i) => out.push({ name: `${layer}.Shadow Catcher.${l}`, data: shade, at: i, step: 3 }))
  if (passes.has("shadow")) put("Shadow", DONE.SHADOW, "RGB")
  if (passes.has("ao")) for (const l of "RGB") out.push({ name: `${layer}.Ambient Occlusion.${l}`, ...(sheets ? { data: sheets.at.get(DONE.AO)! } : { data, at: DONE.AO, step: PART_STRIDE }) })
  // Los números que no son luz, en reales: en mitades, una distancia o un recorte no valdrían
  if (passes.has("depth")) put("Depth", DONE.DEPTH, "Z", 1, "float")
  if (passes.has("mist")) out.push({ name: `${layer}.Mist.Z`, data: mistOf(film, samples, wanted.mist!) })
  if (passes.has("normal")) put("Normal", DONE.NORMAL, "XYZ", 1, "float")
  if (passes.has("guides")) {
    [..."RGB"].forEach((l, i) => out.push({ name: `${layer}.Denoising Albedo.${l}`, data: film.albedo, at: i, step: 3, times: 1 / samples }))
    ;[..."XYZ"].forEach((l, i) => out.push({ name: `${layer}.Denoising Normal.${l}`, data: film.normal, at: i, step: 3, times: 1 / samples }))
    out.push({ name: `${layer}.Denoising Depth.Z`, data: film.depth, times: 1 / samples, as: "float" })
  }
  if (passes.has("position")) put("Position", DONE.POSITION, "XYZ", 1, "float")
  if (passes.has("uv")) put("UV", DONE.UV, "UV", 1, "float")
  if (passes.has("vector")) put("Vector", DONE.VECTOR, "XYZW", 1, "float")
  for (const [p, name, at, list] of [["objects", "CryptoObject", DONE.OBJECTS, ids], ["materials", "CryptoMaterial", DONE.MATERIALS, names]] as const) if (passes.has(p)) {
    for (let k = 0; k < RANKS / 2; k++) put(`${name}0${k}`, at + k * 4, "rgba", 1, "float")
    Object.assign(notes, manifest(`${layer}.${name}`, list))
  }
  return { channels: out, notes }
}
