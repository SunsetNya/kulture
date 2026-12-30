// Leer modelos hechos con otros programas: glTF y GLB, OBJ y STL. Aquí solo se entiende el archivo y se pasa a los ejes
// de Kulture (Z arriba, el frente hacia −Y); meterlo en la escena es cosa de `object.import`. Los archivos vienen de
// fuera: cada índice y cada tamaño se comprueba antes de usarlo, y nada sale de la carpeta que se indica.

import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, extname, join, relative, isAbsolute, resolve } from "node:path"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Morph, type Morphs, morphBetween, turnMorphs } from "../core/morph.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import type { Block } from "./block.ts"
import type { Strand } from "./loose.ts"
import { trs } from "./glb-make.ts"
import type { Take } from "../core/motion.ts"
import { LUMENS, type LightDef } from "../core/scene.ts"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { list as roomy } from "../core/shared.ts"
import { gatherSoon } from "../side/pool.ts"
import { linearToHex } from "../tex/color.ts"
import { triangulateLoops } from "../mesh/boolean.ts"
import { READABLE, isWebP } from "./image.ts"
import { type RawModel, linear, read3MF } from "./prints.ts"
import { lazily } from "../core/lazy.ts"
import { tall } from "../rig/rig.ts"
import type { LiveModifier } from "./blend-in.ts"
import type { Flesh, ModelRig, Pointed, Tree } from "./gltf-rig.ts"
import { MODEL_FILES } from "./model-files.ts"

const gltfRig = lazily(import.meta.url)<typeof import("./gltf-rig.ts")>("./gltf-rig.ts")

export { MODEL_FILES }

/** Una imagen: un archivo que ya está en el disco, o los bytes que iban dentro del modelo. */
export type ModelImage = { file?: string; bytes?: Uint8Array; ext: string; name: string; /** Si son losetas UDIM ya juntas: qué cuadrados de las UV ocupa. */ patch?: { size: [number, number]; offset: [number, number] } }
export type MapRole = "color" | "roughness" | "metallic" | "normal" | "emissive" | "opacity" | "height"
export type ModelMaterial = {
  name: string
  /** Color por el que se multiplica la foto (lineal). */
  color: Vec3
  opacity: number
  metallic: number
  roughness: number
  emissive: Vec3
  emissiveStrength: number
  /** Lo demás, ya con los nombres de Kulture. */
  extra: Record<string, number | Vec3>
  maps: Partial<Record<MapRole, ModelImage>>
  /** Las fotos que no van colocadas como la principal: cómo, respecto a ella (en los términos de una foto de Kulture). */
  apart: Partial<Record<MapRole, { size: [number, number]; turn: number; offset: [number, number] }>>
  /** Fuerza del mapa de normales, y si su verde va hacia abajo. */
  bump: number
  alpha: "ignore" | "cut"
  repeat: "tile" | "mirror" | "clamp"
}
export type ModelPart = {
  name: string; mesh: PolyMesh; uv: Float32Array | null; matrix: Mat4; smooth: number; morphs?: { keys: Morphs["keys"]; on: Morphs["on"] }
  /** Lo que lleva pintado, por esquina de cara: colores y juegos de UV de más, por su nombre. */
  sheets?: readonly Painted[]
  /** Lo demás que lleva en los vértices, un número en cada uno. */
  marks?: readonly { name: string; data: Float32Array }[]
  /** El color de vértices con el que se ve, y si multiplica al del material o lo sustituye. `alpha`: su opacidad cuenta. */
  tint?: { name: string; blend: "multiply" | "mix"; alpha?: true }
  /** Lo que lleva encima y se puede seguir cambiando: los modificadores, con los nombres de aquí. `tool`: la pieza que los hace, por su número. */
  modifiers?: readonly LiveModifier[]
  /** El esqueleto que la dobla: su número y, por vértice, cuatro huesos y lo que tira cada uno. Con `bone`, va entera con ese. */
  skin?: { rig: number; idx: Uint16Array; w: Float32Array } | { rig: number; bone: string }
}
/** Líneas sueltas, que entran como curvas. `matrix`: su sitio. */
export type ModelStrands = { name: string; lines: readonly Strand[]; matrix: Mat4 }
export type Painted = { name: string; data: Float32Array; wide: 2 | 4 }
/**
 * Lo que cuelga de qué, del padre al hijo: las piezas (`part`, su número), los esqueletos (`rig`) y los grupos. `parent` es su sitio en
 * esta lista, o -1. `node`: su nodo en el archivo, si se mueve.
 */
export type ModelNode = { name: string; matrix: Mat4; part: number | null; parent: number; rig?: number; node?: number; /** Lo que un esqueleto lleva ya metido en sus huesos (que estuviera inclinado, o a otra escala). */ bake?: Mat4; /** En el archivo no se ve: está a tamaño cero. */ hidden?: true; camera?: ModelCamera; light?: ModelLight; /** Con qué lo nombran los modificadores de otra pieza (`LiveModifier.tool`). */ key?: string }
/** Una cámara: el ángulo que abarca de alto (en radianes), su focal en milímetros de 35 o, sin perspectiva, los metros del lado mayor. */
export type ModelCamera = { yfov: number } | { ortho: number } | { lens: number; shift?: readonly [number, number]; fstop?: number }
/** Una luz, en las medidas de Kulture. `per`: los vatios que hay en cada unidad de las del archivo. */
export type ModelLight = Partial<LightDef> & Pick<LightDef, "type" | "power" | "color"> & { per: number }
export type ReadOptions = {
  up?: "y" | "z" | undefined
  /** Sin esqueletos ni animaciones, en la postura en que viene. */
  still?: boolean
  cameras?: boolean
  lights?: boolean
  /** Lo que mide cada punto de una nube, en metros del archivo. */
  dot?: number | undefined
  /** De los acabados que trae (KHR_materials_variants), cuál. */
  variant?: string | undefined
}
export type Model = {
  /** Lo que se ha supuesto de su tamaño, si el archivo no lo dice. */
  guess?: string
  /** Los acabados que trae, por su nombre. */
  variants?: string[]
  strands?: ModelStrands[]
  parts: ModelPart[]; materials: ModelMaterial[]; notes: string[]; unit: number; tree?: ModelNode[]
  rigs?: ModelRig[]
  /** Lo que se mueve sin huesos: las animaciones de un nodo, con sus sitios ya en el espacio de lo que lo lleva y el suyo. */
  takes?: (node: number, frame: Mat4, post: Mat4, morphs: readonly string[], as: { lens: (yfov: number) => number; power: (l: ModelLight, watts: number) => number }) => { [name: string]: Take }
  /** Los nombres de las animaciones del archivo, en su orden: la primera es la que suena al abrirlo. */
  animations?: string[]
  /** El espacio en que el archivo da el sitio de un nodo, visto desde otro nodo de la lista (o desde la escena, -1). */
  between?: (node: number, parent: number) => Mat4
  /** Sus sitios ya van con la Z arriba, también los de cámaras y luces. */
  upright?: true
}

// Cada formato se carga la primera vez que se lee uno
const load = lazily(import.meta.url), fbx = load<typeof import("./fbx-in.ts")>("./fbx-in.ts"), blend = load<typeof import("./blend-in.ts")>("./blend-in.ts"), draco = load<typeof import("./draco.ts")>("./draco.ts"), meshopt = load<typeof import("./meshopt.ts")>("./meshopt.ts"), plain = load<typeof import("./mesh-in.ts")>("./mesh-in.ts"), bvh = load<typeof import("./bvh.ts")>("./bvh.ts"), blocky = load<typeof import("./block.ts")>("./block.ts"), usd = load<typeof import("./usd-in.ts")>("./usd-in.ts"), webp = load<typeof import("./webp.ts")>("./webp.ts"), strings = load<typeof import("./loose.ts")>("./loose.ts")
const MAX_BYTES = 600e6, MAX_TRIANGLES = 4e6


/** Lee un modelo. `root`: la carpeta de la que no pueden salir los archivos que nombre. */
export function readModel(file: string, root: string, { up, dot, ...more }: ReadOptions = {}): Model {
  // Y los de al lado que nombre: no se sabe cuáles son hasta leerlo
  outside()
  const size = statSync(file).size, name = basename(file), ext = extname(file).toLowerCase()
  if (size > MAX_BYTES) throw new KultureError("unsupported", `"${name}" pesa ${Math.round(size / 1e6)} MB: demasiado para importarlo.`)
  // Con mucho que leer harán falta los hilos: que vayan llegando
  if (size > 8e6) gatherSoon()
  if (ext === ".obj" || ext === ".stl" || ext === ".ply") {
    try {
      return ext === ".obj" ? readOBJ(file, root, up ?? "y", dot) : ext === ".stl" ? readSTL(file, up ?? "z") : readPLY(file, up ?? "z", dot)
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
  }
  const bytes = readFileSync(file)
  if (ext === ".bvh") {
    try {
      return readBVH(bytes, name, up, !!more.still)
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
  }
  if (ext === ".glb" || ext === ".gltf") return readGLTF(bytes, file, root, more)
  if (ext === ".blend") {
    try {
      return blend().readBlend(bytes, name, (ref) => sibling(ref, file, root), more)
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
  }
  if (ext === ".fbx" || ext.startsWith(".usd")) {
    let made: { glb: Buffer; notes: string[]; blocks?: ReadonlyMap<number, Block>; limbs?: ReadonlySet<number> }
    try {
      made = ext === ".fbx" ? fbx().fbxToGLB(bytes) : usd().usdToGLB(bytes, file, triangulateLoops, (ref, from) => { const full = sibling(ref, from, root); return full && statSync(full).size <= MAX_BYTES ? { where: full, bytes: readFileSync(full) } : null })
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
    const model = readGLTF(made.glb, file, root, more, made.blocks, made.limbs)
    return { ...model, notes: [...made.notes, ...model.notes] }
  }
  if (ext === ".3mf") {
    try {
      return printed(read3MF(bytes), name, up ?? "z")
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
  }
  throw new KultureError("bad_params", `"${name}" no es un modelo que Kulture sepa leer.`, { hint: `Formatos: ${MODEL_FILES.join(", ")}.` })
}

const broken = (name: string, why: string): KultureError => new KultureError("bad_params", `"${name}" está incompleto o estropeado: ${why}.`)

/** Un archivo nombrado por otro, si existe y no se sale de la carpeta. */
function sibling(ref: string, from: string, root: string): string | null {
  let clean = ref
  try {
    clean = decodeURIComponent(ref)
  } catch {
    // Un nombre con un % suelto se usa tal cual
  }
  const full = resolve(dirname(from), clean.replace(/\\/g, "/")), rel = relative(root, full)
  return rel && !rel.startsWith("..") && !isAbsolute(rel) && existsSync(full) && statSync(full).isFile() ? full : null
}

/** Una imagen que no está donde dice (casi siempre una ruta del disco de quien la hizo): con el mismo nombre, al lado del modelo o en las carpetas donde las deja cada programa. */
function nearby(ref: string, from: string, root: string): string | null {
  let name = basename(ref.replace(/\\/g, "/"))
  try {
    name = decodeURIComponent(name)
  } catch {
    // Tal cual
  }
  const own = basename(from).replace(/\.\w+$/, "")
  for (const folder of [".", `${own}.fbm`, "textures", "Textures", "texturas", "maps", `${own}`, "../textures", "../Textures"]) {
    const found = sibling(encodeURIComponent(name), join(dirname(from), folder, "x"), root)
    if (found) return found
  }
  return null
}

/** Junta triángulos sueltos en una malla: suelda los vértices que están en el mismo sitio y quita los que no tienen área. */
function weld(pos: Float32Array, index: Uint32Array | null, mats: Uint8Array | Uint16Array | null, uv: Float32Array | null, normals: Float32Array | null, regions: string[], matRegion: number[], targets: Float32Array[] = [], pull: { idx: Uint16Array; w: Float32Array } | null = null, fan: ArrayLike<number> | null = null, more: readonly Painted[] = []): { sheets?: Painted[]; mesh: PolyMesh; uv: Float32Array | null; smooth: number; moves: Morph[]; pulled?: { idx: Uint16Array; w: Float32Array } } {
  const corners = index ? index.length : pos.length / 3, nv = pos.length / 3
  // Mismos tres números, mismo vértice (−0 y 0 también). Tabla abierta sobre los bits
  const bits = new Int32Array(pos.buffer, pos.byteOffset, pos.length)
  for (let i = 0; i < pos.length; i++) if (pos[i] === 0) pos[i] = 0
  // Los labios cerrados están en el mismo sitio, pero un gesto los separa: no son el mismo vértice
  let far = 0
  for (const t of targets) for (const v of t) far = Math.max(far, Math.abs(v))
  // Lo mismo si tiran de ellos huesos distintos: la camisa y la piel que tapa
  const alike = (a: number, b: number): boolean => {
    if (!pull) return true
    // Lo que a uno le sobra de cada hueso respecto al otro: como los dos suman uno, es también lo que le falta
    let off = 0
    for (let i = a * 4; i < a * 4 + 4; i++) {
      if (!(pull.w[i] > 0)) continue
      let w = pull.w[i]
      for (let j = b * 4; j < b * 4 + 4; j++) if (pull.w[j] > 0 && pull.idx[j] === pull.idx[i]) w -= pull.w[j]
      off += Math.max(0, w)
    }
    return off < 0.05
  }
  const together = (a: number, b: number): boolean => alike(a, b) && targets.every((t) => [0, 1, 2].every((k) => Math.abs(t[a * 3 + k] - t[b * 3 + k]) <= 1e-4 * far)), from: number[] = []
  let cap = 16
  while (cap < nv * 2) cap *= 2
  const table = new Int32Array(cap).fill(-1), id = new Int32Array(nv), P: number[] = []
  for (let v = 0; v < nv; v++) {
    const a = bits[v * 3], b = bits[v * 3 + 1], c = bits[v * 3 + 2]
    let h = Math.imul(Math.imul(a, 0x9e3779b1) ^ b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35)
    h = (h ^ (h >>> 15)) & (cap - 1)
    while (table[h] >= 0 && !(bits[table[h] * 3] === a && bits[table[h] * 3 + 1] === b && bits[table[h] * 3 + 2] === c && ((!targets.length && !pull) || together(table[h], v)))) h = (h + 1) & (cap - 1)
    if (table[h] < 0) {
      table[h] = v
      id[v] = P.length / 3
      from.push(v)
      P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2])
    } else id[v] = id[table[h]]
  }
  const FO = [0], FV: number[] = [], FM: number[] = [], FR: number[] = [], out: number[] = [], normalsOf: number[] = []
  let last: [number, number] | null = null
  // Cada esquina, de qué vértice del archivo sale: lo que lleve pintado se recoge al final
  const spots: number[] = [], painted = more.length > 0
  for (let t = 0; t + 2 < corners; t += 3) {
    const i0 = index ? index[t] : t, i1 = index ? index[t + 1] : t + 1, i2 = index ? index[t + 2] : t + 2, a = id[i0], b = id[i1], c = id[i2]
    if (a === b || b === c || a === c) continue
    // Triángulos seguidos en abanico desde una misma esquina: eran una sola cara
    if (fan?.[t / 3] && last && last[0] === i0 && last[1] === i1 && (!mats || mats[t / 3] === FM[FM.length - 1]) && !FV.slice(FO[FO.length - 2]).includes(c)) {
      FV.push(c)
      FO[FO.length - 1] = FV.length
      if (uv) out.push(uv[i2 * 2], uv[i2 * 2 + 1])
      if (painted) spots.push(i2)
      if (normals) normalsOf.push(i2)
      last = [i0, i2]
      continue
    }
    last = fan?.[t / 3] ? [i0, i2] : null
    FV.push(a, b, c)
    FO.push(FV.length)
    const m = mats ? mats[t / 3] : 0
    FM.push(m)
    FR.push(matRegion[m] ?? 0)
    if (uv) out.push(uv[i0 * 2], uv[i0 * 2 + 1], uv[i1 * 2], uv[i1 * 2 + 1], uv[i2 * 2], uv[i2 * 2 + 1])
    if (normals) normalsOf.push(i0, i1, i2)
    if (painted) spots.push(i0, i1, i2)
  }
  // Un vértice sin ninguna cara no se ve, pero estira la caja del objeto: fuera
  const place = new Int32Array(P.length / 3).fill(-1)
  for (const v of FV) place[v] = 0
  let count = 0
  for (let v = 0; v < place.length; v++) {
    if (place[v] < 0) continue
    for (let k = 0; k < 3; k++) P[count * 3 + k] = P[v * 3 + k]
    from[count] = from[v]
    place[v] = count++
  }
  P.length = count * 3
  const mesh = new PolyMesh(P, FO, FV.map((v) => place[v]), FR, FM, regions)
  const moves = targets.map((t): Morph => morphBetween(mesh, mesh.withPositions(P.map((p, i) => p + t[from[(i / 3) | 0] * 3 + (i % 3)]))))
  const pulled = pull && { idx: Uint16Array.from({ length: count * 4 }, (_, i) => pull.idx[from[i >> 2] * 4 + (i & 3)]), w: Float32Array.from({ length: count * 4 }, (_, i) => pull.w[from[i >> 2] * 4 + (i & 3)]) }
  const seen = normals ? blocky().rounded(mesh, normals, normalsOf) : { mesh, smooth: 30 }
  const sheets = more.map(({ name, data, wide }): Painted => { const own = new Float32Array(spots.length * wide); for (let k = 0; k < spots.length; k++) for (let i = 0; i < wide; i++) own[k * wide + i] = data[spots[k] * wide + i]; return { name, data: own, wide } })
  return { ...seen, ...(painted ? { sheets } : {}), uv: uv ? Float32Array.from(out) : null, moves, ...(pulled ? { pulled } : {}) }
}

// ------------------------------------------------------------------ glTF

const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
const NUMBER: Record<number, [number, (d: DataView, o: number) => number, number]> = {
  5120: [1, (d, o) => d.getInt8(o), 127], 5121: [1, (d, o) => d.getUint8(o), 255], 5122: [2, (d, o) => d.getInt16(o, true), 32767],
  5123: [2, (d, o) => d.getUint16(o, true), 65535], 5125: [4, (d, o) => d.getUint32(o, true), 4294967295], 5126: [4, (d, o) => d.getFloat32(o, true), 1],
}
/** Las extensiones que un archivo puede exigir y aquí se entienden. */
const KNOWN = /^(KHR_draco_mesh_compression|(EXT|KHR)_meshopt_compression|KHR_mesh_quantization|KHR_texture_transform|KHR_texture_basisu|EXT_texture_webp|KHR_lights_punctual|KHR_animation_pointer|KHR_materials_\w+|EXT_mesh_gpu_instancing)$/

/** Qué juego de UV sigue una foto y cómo las mueve: u' = m0·u + m1·v + m2, v' = m3·u + m4·v + m5, con la v hacia arriba. */
type Placing = { set: number; m: number[] }
const nums = (v: unknown, d: number[]): number[] => (Array.isArray(v) && v.length >= d.length && v.every((n) => Number.isFinite(n)) ? v.slice(0, d.length) : d)
function placing(tex: any): Placing {
  const x = tex?.extensions?.KHR_texture_transform, [ox, oy] = nums(x?.offset, [0, 0]), [sx, sy] = nums(x?.scale, [1, 1]), r = Number.isFinite(x?.rotation) ? x.rotation : 0
  // En glTF la v va hacia abajo: se da la vuelta antes y después
  const c = Math.cos(r), s = Math.sin(r), set = x?.texCoord ?? tex?.texCoord
  return { set: Number.isInteger(set) ? set : 0, m: [c * sx, -s * sy, s * sy + ox, s * sx, c * sy, 1 - c * sy - oy] }
}
/** La foto que manda en un material: las UV del objeto se guardan colocadas para ella. */
const mainTexture = (m: any): any => m && (m.extensions?.KHR_materials_pbrSpecularGlossiness?.diffuseTexture ?? m.pbrMetallicRoughness?.baseColorTexture ?? m.normalTexture ?? m.pbrMetallicRoughness?.metallicRoughnessTexture ?? m.emissiveTexture)
/** De la colocación principal a otra, como tamaño, giro y desplazamiento de una foto. null si haría falta inclinarla. */
function relative2(own: number[], main: number[]): "same" | { size: [number, number]; turn: number; offset: [number, number] } | null {
  const det = main[0] * main[4] - main[1] * main[3]
  if (!(Math.abs(det) > 1e-12)) return null
  const i = [main[4] / det, -main[1] / det, (main[1] * main[5] - main[4] * main[2]) / det, -main[3] / det, main[0] / det, (main[3] * main[2] - main[0] * main[5]) / det]
  const a = own[0] * i[0] + own[1] * i[3], b = own[0] * i[1] + own[1] * i[4], e = own[0] * i[2] + own[1] * i[5] + own[2], c = own[3] * i[0] + own[4] * i[3], d = own[3] * i[1] + own[4] * i[4], f = own[3] * i[2] + own[4] * i[5] + own[5]
  if (Math.max(Math.abs(a - 1), Math.abs(b), Math.abs(c), Math.abs(d - 1)) < 1e-5 && Math.abs(e - Math.round(e)) < 1e-5 && Math.abs(f - Math.round(f)) < 1e-5) return "same"
  const p = Math.hypot(a, b), q = Math.hypot(c, d)
  if (!(p > 1e-9) || !(q > 1e-9) || Math.abs(a * c + b * d) > 1e-3 * p * q || a * d - b * c <= 0) return null
  const n = (v: number) => Number(v.toPrecision(7)) + 0
  return { size: [n(1 / p), n(1 / q)], turn: n((Math.atan2(b, a) * 180) / Math.PI), offset: [n(-e / p), n(-f / q)] }
}

/** Lo que se entiende de los materiales de glTF, y cómo se llama cada cosa. */
const SEEN = new Set(["transmission", "ior", "volume", "clearcoat", "sheen", "iridescence", "dispersion", "specular", "emissive_strength", "pbrSpecularGlossiness", "unlit", "anisotropy", "diffuse_transmission", "variants"])
const NAMED: Readonly<Record<string, string>> = { transmission: "transparencia", volume: "grosor", clearcoat: "barniz", sheen: "pelusilla", iridescence: "lámina de colores", specular: "reflejo", anisotropy: "reflejo alargado", diffuse_transmission: "luz que deja pasar" }
/** `blocks`: las mallas que no van en el archivo porque ya se han leído enteras, por su número. `limbs`: los nodos que son huesos, si se sabe. */
function readGLTF(bytes: Buffer, file: string, root: string, { still = false, cameras = false, lights = false, variant, dot }: ReadOptions, blocks?: ReadonlyMap<number, Block>, limbs?: ReadonlySet<number>): Model {
  const name = basename(file)
  let json: any, bin: Buffer | null = null
  if (bytes.length > 12 && bytes.readUInt32LE(0) === 0x46546c67) {
    if (bytes.readUInt32LE(4) !== 2) throw new KultureError("unsupported", `"${name}" es un glTF de la versión ${bytes.readUInt32LE(4)}: solo se lee la 2.`)
    for (let o = 12; o + 8 <= bytes.length; ) {
      const len = bytes.readUInt32LE(o), kind = bytes.readUInt32LE(o + 4), part = bytes.subarray(o + 8, o + 8 + len)
      if (kind === 0x4e4f534a) json = parseJSON(part.toString("utf8"), name)
      else if (kind === 0x004e4942) bin ??= part
      o += 8 + len + ((4 - (len % 4)) % 4)
    }
  } else json = parseJSON(bytes.toString("utf8"), name)
  if (json && /^1(\.|$)/.test(String(json.asset?.version ?? (json.meshes && !Array.isArray(json.meshes) ? "1.0" : "")))) throw new KultureError("unsupported", `"${name}" es un glTF de la versión 1.0, la de antes de 2017: solo se lee la 2.0.`, { hint: "Ábrelo en un programa que aún la lea y guárdalo otra vez, o pásalo con una herramienta de glTF." })
  if (!json || typeof json !== "object" || (!Array.isArray(json.nodes) && !Array.isArray(json.meshes))) throw broken(name, "su índice no nombra ningún objeto")
  json.meshes ??= []
  // Las imágenes se preparan entre los hilos: que vayan llegando
  if (Array.isArray(json.images) && json.images.length > 2) gatherSoon()
  const notes: string[] = [], list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
  const note = (s: string) => {
    if (!notes.includes(s)) notes.push(s)
  }
  for (const e of list(json.extensionsRequired)) if (!KNOWN.test(String(e))) note(`El archivo pide "${String(e).slice(0, 60)}", que Kulture no conoce: puede faltar algo.`)

  const buffers = list(json.buffers).map((b, i) => () => {
    if (typeof b.uri !== "string") return i === 0 && bin ? bin : null
    const data = /^data:[^,]*;base64,/.exec(b.uri)
    if (data) return Buffer.from(b.uri.slice(data[0].length), "base64")
    const full = sibling(b.uri, file, root)
    return full && statSync(full).size <= MAX_BYTES ? readFileSync(full) : null
  }), loaded: (Buffer | null)[] = []
  const opened = new Map<number, Buffer>()
  const view = (i: number): Buffer => {
    // Comprimido con meshopt: se abre una vez y queda como si no lo estuviera
    const zip = list(json.bufferViews)[i]?.extensions, x = zip?.KHR_meshopt_compression ?? zip?.EXT_meshopt_compression
    if (!x) return slab(list(json.bufferViews)[i])
    let b = opened.get(i)
    if (!b) {
      if (!(x.count >= 0) || x.count > 3 * MAX_TRIANGLES || !(x.byteStride > 0 && x.byteStride <= 256)) throw broken(name, "un bloque comprimido no se entiende")
      const u = meshopt().unpacked(slab(x), { count: x.count, stride: x.byteStride, mode: x.mode ?? "ATTRIBUTES", filter: x.filter })
      opened.set(i, (b = Buffer.from(u.buffer, u.byteOffset, u.byteLength)))
    }
    return b
  }
  const slab = (v: any): Buffer => {
    const n = v?.buffer
    if (!v || typeof n !== "number" || !buffers[n]) throw broken(name, "falta un bloque de datos")
    if (loaded[n] === undefined) loaded[n] = buffers[n]()
    const b = loaded[n], at = v.byteOffset ?? 0
    if (!b) throw new KultureError("not_found", `A "${name}" le falta un archivo de datos: "${json.buffers[n].uri ?? "interno"}".`, { hint: "Un .gltf necesita sus archivos .bin y sus imágenes al lado, dentro de proyectos/. Un .glb lo lleva todo dentro." })
    if (!(at >= 0) || !(v.byteLength >= 0) || at + v.byteLength > b.length) throw broken(name, "un bloque de datos se sale de su archivo")
    return b.subarray(at, at + v.byteLength)
  }
  const variants = list(json.extensions?.KHR_materials_variants?.variants).map((v, i) => String(v?.name ?? `variante-${i + 1}`)), chosen = variant === undefined ? -1 : variants.findIndex((v) => v.toLowerCase() === variant.toLowerCase())
  if (variant !== undefined && chosen < 0) throw new KultureError("not_found", `"${name}" no trae la variante "${variant}".`, { path: "variant", hint: variants.length ? `Trae: ${variants.join(", ")}.` : "No trae ninguna.", ...(variants.length ? { example: { op: "object.import", file, variant: variants[0] } } : {}) })
  if (chosen >= 0) for (const m of json.meshes) for (const p of list(m?.primitives)) for (const x of list(p?.extensions?.KHR_materials_variants?.mappings)) if (list(x?.variants).includes(chosen) && typeof x.material === "number") p.material = x.material
  /** Lo que venía comprimido con Draco, por accesor. */
  const unpacked = new Map<number, Float32Array | Uint32Array>()
  const undraco = (p: any): void => {
    const x = p?.extensions?.KHR_draco_mesh_compression
    if (!x || unpacked.has(p.indices)) return
    const d = draco().undraco(view(x.bufferView))
    unpacked.set(p.indices, d.faces)
    for (const [k, id] of Object.entries(x.attributes ?? {})) {
      const got = d.attributes.get(id as number), i = p.attributes?.[k], a = list(json.accessors)[i], num = NUMBER[a?.componentType]
      if (!got || !num || TYPE_SIZE[a.type] !== got.wide) throw broken(name, `una lista comprimida con Draco no casa (${k})`)
      const top = a.normalized ? num[2] : 1
      unpacked.set(i, got.data instanceof Float32Array ? got.data : Float32Array.from(got.data, (v) => v / top))
    }
  }
  /** Los números de un accesor, seguidos. */
  const read = (i: number, size: number): Float32Array | Uint32Array => {
    const known = unpacked.get(i)
    if (known) return known
    const a = list(json.accessors)[i], num = NUMBER[a?.componentType], per = TYPE_SIZE[a?.type]
    if (!a || !num || per !== size || !(a.count >= 0) || a.count > 3 * MAX_TRIANGLES) throw broken(name, "una lista de datos no se entiende")
    const [width, get, top] = num, out = a.componentType === 5125 || (size === 1 && a.componentType !== 5126) ? new Uint32Array(a.count * per) : new Float32Array(a.count * per)
    const k = a.normalized ? 1 / top : 1
    if (a.bufferView !== undefined) {
      const b = view(a.bufferView), d = new DataView(b.buffer, b.byteOffset, b.byteLength), stride = json.bufferViews[a.bufferView].byteStride ?? width * per, start = a.byteOffset ?? 0
      if (a.count && start + stride * (a.count - 1) + width * per > b.length) throw broken(name, "una lista de datos se sale de su bloque")
      // Lo de casi siempre: números seguidos, que se copian de una vez
      const Plain = ({ 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array } as const)[a.componentType as 5126]
      if (Plain && stride === width * per && k === 1) out.set(new Plain(b.buffer.slice(b.byteOffset + start, b.byteOffset + start + a.count * stride) as ArrayBuffer))
      else for (let n = 0; n < a.count; n++) for (let c = 0; c < per; c++) out[n * per + c] = get(d, start + n * stride + c * width) * k
    }
    if (a.sparse) {
      const s = a.sparse, iv = view(s.indices.bufferView), vv = view(s.values.bufferView), id = new DataView(iv.buffer, iv.byteOffset, iv.byteLength), vd = new DataView(vv.buffer, vv.byteOffset, vv.byteLength), [iw, iget] = NUMBER[s.indices.componentType]
      for (let n = 0; n < s.count; n++) {
        const at = iget(id, (s.indices.byteOffset ?? 0) + n * iw)
        if (at < a.count) for (let c = 0; c < per; c++) out[at * per + c] = get(vd, (s.values.byteOffset ?? 0) + (n * per + c) * width) * k
      }
    }
    return out
  }

  const image = (tex: any): ModelImage | undefined => {
    const t = list(json.textures)[tex?.index]
    if (!t) return undefined
    const src = t.source ?? t.extensions?.EXT_texture_webp?.source ?? t.extensions?.KHR_texture_basisu?.source, img = list(json.images)[src]
    if (!img) return undefined
    const label = String(img.name ?? `imagen-${src}`)
    /** PNG, JPEG y WebP, tal cual: los lee el motor. */
    const raster = (b: Uint8Array): ModelImage | undefined => {
      const ext = b[0] === 0x89 ? ".png" : b[0] === 0xff ? ".jpg" : isWebP(b) ? ".webp" : ""
      if (ext) return { bytes: b, ext, name: label }
      return void note(`La imagen "${label}" va en ${b[0] === 0xab && b[1] === 0x4b && b[2] === 0x54 && b[3] === 0x58 ? "KTX2" : "un formato"} que Kulture no lee: queda su color liso.`)
    }
    if (img.bufferView !== undefined) return raster(view(img.bufferView))
    const data = /^data:[^,]*;base64,/.exec(img.uri ?? "")
    if (data) return raster(Buffer.from(img.uri.slice(data[0].length), "base64"))
    const full = typeof img.uri === "string" ? (sibling(img.uri, file, root) ?? nearby(img.uri, file, root)) : null
    if (!full) return void note(`Falta la imagen "${String(img.uri).slice(0, 80)}": queda su color liso.`)
    if (!READABLE.test(full)) return void note(`La imagen "${basename(full)}" va en un formato que Kulture no lee: queda su color liso.`)
    return { file: full, ext: extname(full).toLowerCase(), name: label }
  }
  /** El recorte de una foto que no lo lleva dentro, si está al lado con el mismo nombre (…_diff_1k.jpg, …_alpha_1k.png). */
  const cutout = (i: ModelImage | undefined): ModelImage | undefined => {
    if (!i?.file || i.ext === ".png") return undefined
    for (const word of ["alpha", "opacity", "mask"]) {
      const twin = basename(i.file).replace(/(^|[_-])(diffuse|diff|albedo|base_?color|color|col)(?=[_.-])/i, `$1${word}`).replace(/\.\w+$/, "")
      for (const ext of [".png", ".jpg", ".jpeg"]) {
        const full = resolve(dirname(i.file), twin + ext)
        if (full !== i.file && existsSync(full)) return { file: full, ext, name: twin }
      }
    }
  }
  const vec = (v: unknown, d: number[]): number[] => (Array.isArray(v) && v.length >= d.length && v.every((n) => typeof n === "number") ? v.slice(0, d.length) : d)
  const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d)
  const materials: ModelMaterial[] = list(json.materials).map((m, i) => {
    const p = m.pbrMetallicRoughness ?? {}, x = m.extensions ?? {}, old = x.KHR_materials_pbrSpecularGlossiness, base = vec(old?.diffuseFactor ?? p.baseColorFactor, [1, 1, 1, 1])
    // El mapa de oclusión no se usa: el trazador ya calcula esas sombras, y con él saldrían dos veces
    const mr = image(p.metallicRoughnessTexture), color = image(old?.diffuseTexture ?? p.baseColorTexture), glow = image(m.emissiveTexture), normal = image(m.normalTexture)
    const clear = m.alphaMode === "MASK" || m.alphaMode === "BLEND", opacity = clear ? cutout(color) : undefined, extra: Record<string, number | Vec3> = {}
    if (x.KHR_materials_transmission) extra.transmission = num(x.KHR_materials_transmission.transmissionFactor, 0)
    if (x.KHR_materials_ior) extra.ior = num(x.KHR_materials_ior.ior, 1.5)
    if (x.KHR_materials_volume?.attenuationDistance) {
      extra.attenuationColor = vec(x.KHR_materials_volume.attenuationColor, [1, 1, 1]) as Vec3
      extra.attenuationDistance = num(x.KHR_materials_volume.attenuationDistance, 0.1)
    }
    if (x.KHR_materials_clearcoat) {
      extra.coat = num(x.KHR_materials_clearcoat.clearcoatFactor, 0)
      extra.coatRoughness = num(x.KHR_materials_clearcoat.clearcoatRoughnessFactor, 0)
    }
    if (x.KHR_materials_sheen) {
      const c = vec(x.KHR_materials_sheen.sheenColorFactor, [0, 0, 0]) as Vec3, top = Math.max(...c)
      if (top > 0) Object.assign(extra, { sheen: Math.min(1, top), sheenColor: v3.scale(c, 1 / top), sheenRoughness: num(x.KHR_materials_sheen.sheenRoughnessFactor, 0) })
    }
    if (num(x.KHR_materials_iridescence?.iridescenceFactor, 0) > 0.5) Object.assign(extra, { film: Math.min(1000, num(x.KHR_materials_iridescence.iridescenceThicknessMaximum, 400)), filmIor: num(x.KHR_materials_iridescence.iridescenceIor, 1.3) })
    if (x.KHR_materials_dispersion?.dispersion) extra.dispersion = Math.min(5, num(x.KHR_materials_dispersion.dispersion, 0))
    if (x.KHR_materials_specular) extra.specular = num(x.KHR_materials_specular.specularFactor, 1)
    if (num(x.KHR_materials_diffuse_transmission?.diffuseTransmissionFactor, 0) > 0) extra.translucency = Math.min(1, num(x.KHR_materials_diffuse_transmission.diffuseTransmissionFactor, 0))
    const titled = String(m.name ?? `material-${i + 1}`)
    if (num(x.KHR_materials_anisotropy?.anisotropyStrength, 0) > 0) {
      extra.anisotropy = Math.min(1, num(x.KHR_materials_anisotropy.anisotropyStrength, 0))
      note(`El reflejo alargado (anisotropía) de "${titled}" va aquí a lo largo de cada pieza; en el archivo sigue a sus UV. \`grain\` cambia hacia dónde.`)
    }
    // Sin luz: lo que enseña es su color tal cual. Aquí todo recibe luz, y se dice cómo dársela propia
    const bare = !!x.KHR_materials_unlit
    if (bare) {
      extra.specular = 0
      note(`"${titled}" va sin luz (unlit): en otros programas enseña su color tal cual, den donde den las luces. Aquí entra mate y le dan las de la escena; para que se vea solo con su color, dale luz propia: ${color ? "`glow: 1` en su foto" : "`emissive` con su color y `emissiveStrength: 1`"}.`)
    }
    for (const [k, v] of Object.entries(x) as [string, any][]) {
      const what = /^KHR_materials_(\w+)$/.exec(k)?.[1], maps = Object.keys(v ?? {}).filter((f) => /Texture$/.test(f) && k !== "KHR_materials_pbrSpecularGlossiness")
      if (what && !SEEN.has(what)) note(`"${titled}" lleva "${k}", que Kulture no conoce: se verá distinto.`)
      else if (maps.length) note(`"${titled}" cambia su ${NAMED[what ?? ""] ?? what} por zonas con una imagen, que aquí no se usa: vale lo mismo en toda la pieza.`)
    }
    const wrap = list(json.samplers)[list(json.textures)[mainTexture(m)?.index]?.sampler], ways = [wrap?.wrapS, wrap?.wrapT], name = String(m.name ?? `material-${i + 1}`)
    const maps: ModelMaterial["maps"] = {}, apart: ModelMaterial["apart"] = {}, main = placing(mainTexture(m))
    const add = (role: MapRole, img: ModelImage | undefined, tex: any) => {
      if (!img) return
      const own = placing(tex), at = own.set === main.set ? relative2(own.m, main.m) : null
      if (!at) return note(`Una foto de "${name}" (${role}) va con otro juego de UV y no se importa.`)
      maps[role] = img
      if (at !== "same") apart[role] = at
    }
    add("color", color, old?.diffuseTexture ?? p.baseColorTexture)
    add("opacity", opacity, old?.diffuseTexture ?? p.baseColorTexture)
    add("normal", normal, m.normalTexture)
    // Cada una en su foto, cuando el archivo de origen las traía por separado
    const own = m.extras?.kulture ?? {}
    for (const role of ["roughness", "metallic"] as const) own[role] ? add(role, image(own[role]), own[role]) : add(role, mr, p.metallicRoughnessTexture)
    if (own.opacity && !maps.opacity) add("opacity", image(own.opacity), own.opacity)
    add("emissive", glow, m.emissiveTexture)
    return {
      name, color: base.slice(0, 3) as Vec3, opacity: m.alphaMode === "BLEND" && !color ? base[3] : 1,
      metallic: old || bare ? 0 : num(p.metallicFactor, 1), roughness: bare ? 1 : old ? 1 - num(old.glossinessFactor, 1) : num(p.roughnessFactor, 1),
      emissive: vec(m.emissiveFactor, [0, 0, 0]) as Vec3, emissiveStrength: num(x.KHR_materials_emissive_strength?.emissiveStrength, 1), extra,
      maps, apart,
      bump: num(m.normalTexture?.scale, 1), alpha: clear || maps.opacity ? "cut" : "ignore", repeat: ways.includes(33648) ? "mirror" : ways.every((w) => w === 33071) ? "clamp" : "tile",
    }
  })
  const layout = (i: number | undefined): Placing => placing(mainTexture(list(json.materials)[i ?? -1]))

  const { names, of: regionOf } = regionNames(materials)
  type Shape = { mesh: PolyMesh; uv: Float32Array | null; smooth: number; sheets?: readonly Painted[]; tint?: ModelPart["tint"]; morphs?: ModelPart["morphs"]; pulled?: { idx: Uint16Array; w: Float32Array } }
  let total = 0, plain = false
  /** Los cuatro huesos que más tiran de cada vértice (puede traer más), y lo que tira cada uno. */
  const pulls = (at: any): { J: Uint16Array; W: Float32Array } | null => {
    const sets: { J: ArrayLike<number>; W: ArrayLike<number> }[] = []
    for (let k = 0; at[`JOINTS_${k}`] !== undefined && at[`WEIGHTS_${k}`] !== undefined; k++) sets.push({ J: read(at[`JOINTS_${k}`], 4), W: read(at[`WEIGHTS_${k}`], 4) })
    if (!sets.length) return null
    const n = sets[0].J.length, J = Uint16Array.from({ length: n }, (_, i) => sets[0].J[i]), W = Float32Array.from({ length: n }, (_, i) => Math.max(0, sets[0].W[i] || 0))
    if (sets.length > 1) for (let v = 0; v < n / 4; v++) {
      const all = sets.flatMap((s) => [0, 1, 2, 3].map((c) => [s.J[v * 4 + c], s.W[v * 4 + c]])).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 4)
      for (let c = 0; c < 4; c++) (J[v * 4 + c] = all[c]?.[0] ?? 0), (W[v * 4 + c] = all[c]?.[1] ?? 0)
    }
    return { J, W }
  }
  /**
   * Una malla del archivo. `bones`: llevada con esas matrices a la postura en que viene o, con `slots`, a la de reposo; entonces dice
   * también qué huesos tiran de cada vértice, con su número en el esqueleto.
   */
  const shape = (mi: number, bones: { mats: Mat4[]; slots?: number[] } | null): Shape | null => {
    const block = blocks?.get(mi)
    if (block) return whole(block, json.meshes[mi], bones)
    const mesh = json.meshes[mi], tug: { J: Uint16Array; W: Float32Array }[] = [], pos: Float32Array[] = [], nor: (Float32Array | null)[] = [], uvs: (Float32Array | null)[] = [], idx: number[] = [], mats: number[] = [], fans: number[] = [], forms: (Float32Array | null)[][] = [], said = mesh?.extras?.kulture ?? {}, inks = new Map<string, { wide: 2 | 4; of: (Float32Array | null)[] }>()
    let cut = false
    /** Apunta una hoja de esta primitiva; las que no la tengan se quedan sin ella. */
    const ink = (name: string, wide: 2 | 4, data: Float32Array): void => { let s = inks.get(name); if (!s) inks.set(name, (s = { wide, of: [] })); while (s.of.length < pos.length) s.of.push(null); s.of.push(data) }
    let base = 0
    for (const p of list(mesh?.primitives)) {
      const at = p.attributes ?? {}
      const mode = p.mode ?? 4
      if (mode < 4 || at.POSITION === undefined) continue
      undraco(p)
      const how = layout(p.material), M = how.m, P = read(at.POSITION, 3) as Float32Array, N = at.NORMAL !== undefined ? (read(at.NORMAL, 3) as Float32Array) : null, n = P.length / 3, set = at[`TEXCOORD_${how.set}`] ?? at.TEXCOORD_0
      let U: Float32Array | null = null
      // Los colores de los vértices, y los juegos de UV que no usa la foto principal
      const main = at[`TEXCOORD_${how.set}`] === undefined ? 0 : how.set
      for (let k = 0; at[`COLOR_${k}`] !== undefined; k++) {
        const wide = TYPE_SIZE[list(json.accessors)[at[`COLOR_${k}`]]?.type] ?? 4, raw = read(at[`COLOR_${k}`], wide), c = new Float32Array(n * 4)
        for (let v = 0; v < n; v++) for (let i = 0; i < 4; i++) c[v * 4 + i] = i < wide ? raw[v * wide + i] : 1
        ink(typeof said.colors?.[k] === "string" ? said.colors[k] : k ? `color.${k + 1}` : "color", 4, c)
        if (!k && materials[p.material]?.alpha === "cut") cut = true
      }
      for (const [k, as] of Object.entries(said.inks ?? {})) if (/^_COLOR_\d+$/.test(k) && typeof as === "string" && list(json.accessors)[at[k]]?.type === "VEC4") ink(as, 4, Float32Array.from(read(at[k], 4)))
      for (let k = 0; at[`TEXCOORD_${k}`] !== undefined; k++) {
        if (k === main) continue
        const c = Float32Array.from(read(at[`TEXCOORD_${k}`], 2))
        for (let i = 1; i < c.length; i += 2) c[i] = 1 - c[i]
        ink(typeof said.uv?.[k] === "string" ? said.uv[k] : `uv.${k + 1}`, 2, c)
      }
      if (set !== undefined) {
        U = Float32Array.from(read(set, 2))
        for (let i = 0; i < U.length; i += 2) {
          const u = U[i], v = 1 - U[i + 1]
          U[i] = M[0] * u + M[1] * v + M[2]
          U[i + 1] = M[3] * u + M[4] * v + M[5]
        }
      }
      const moved = list(p.targets).map((t: any) => (t?.POSITION !== undefined ? Float32Array.from(read(t.POSITION, 3) as Float32Array) : null)), own = bones && pulls(at)
      // En la postura en que viene, el gesto se mueve con sus huesos
      const ends = own ? moved.map((d) => d && d.map((v, i) => v + P[i])) : []
      if (own) for (const e of [...ends, P]) if (e) bend(e, e === P ? N : null, own.J, own.W, bones.mats)
      // Un trozo sin huesos en una malla que los tiene va con el primero
      if (bones) tug.push(own ?? { J: new Uint16Array(n * 4), W: Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)) })
      const list0 = p.indices !== undefined ? (read(p.indices, 1) as Uint32Array) : Uint32Array.from({ length: n }, (_, i) => i)
      const slot = typeof p.material === "number" && materials[p.material] ? p.material : materials.length
      if (slot === materials.length) plain = true
      const fanned = p.extensions?.FB_ngon_encoding ? 1 : 0, push = (a: number, b: number, c: number) => {
        if (a >= n || b >= n || c >= n) throw broken(name, "una cara usa un vértice que no existe")
        idx.push(base + a, base + b, base + c)
        mats.push(slot)
        fans.push(fanned)
      }
      if (mode === 4) for (let i = 0; i + 2 < list0.length; i += 3) push(list0[i], list0[i + 1], list0[i + 2])
      else for (let i = 0; i + 2 < list0.length; i++) mode === 5 ? (i % 2 ? push(list0[i + 1], list0[i], list0[i + 2]) : push(list0[i], list0[i + 1], list0[i + 2])) : push(list0[0], list0[i + 1], list0[i + 2])
      if ((total += list0.length / 3) > MAX_TRIANGLES) throw new KultureError("unsupported", `"${name}" tiene más de ${MAX_TRIANGLES / 1e6} millones de triángulos.`, { hint: "Redúcelo antes de importarlo." })
      ends.forEach((e, k) => e && (moved[k] = e.map((v, i) => v - P[i])))
      forms.push(moved)
      pos.push(P)
      nor.push(N)
      uvs.push(U)
      base += n
    }
    if (!idx.length) return null
    const join = (parts: (Float32Array | null)[], per: number) => {
      const out = new Float32Array(base * per)
      let o = 0
      parts.forEach((a, i) => {
        if (a) out.set(a, o)
        o += (pos[i].length / 3) * per
      })
      return out
    }
    const P = join(pos, 3), N = nor.every((a) => a) ? join(nor, 3) : null
    const D = Array.from({ length: Math.max(0, ...forms.map((x) => x.length)) }, (_, k) => join(forms.map((x) => x[k] ?? null), 3))
    for (const a of [P, N, ...D]) if (a) for (let i = 0; i < a.length; i += 3) {
      const y = a[i + 1]
      a[i + 1] = -a[i + 2]
      a[i + 2] = y
    }
    let pull: { idx: Uint16Array; w: Float32Array } | null = null
    if (bones?.slots) {
      pull = { idx: new Uint16Array(base * 4), w: new Float32Array(base * 4) }
      let o = 0
      for (const { J, W } of tug) {
        tugged(J, W, bones.slots, pull, o)
        o += J.length
      }
    }
    const more = [...inks].map(([name, { wide, of }]): Painted => {
      const all = join(Array.from(pos, (_, i) => of[i] ?? null), wide)
      // Un trozo sin colores va de blanco: no cambia el de su material
      if (wide === 4) { let o = 0; pos.forEach((a, i) => { if (!of[i]) all.fill(1, o, o + (a.length / 3) * 4); o += (a.length / 3) * 4 }) }
      return { name, data: all, wide }
    })
    const { moves, ...made } = { ...weld(P, Uint32Array.from(idx), Uint16Array.from(mats), uvs.some((a) => a) ? join(uvs, 2) : null, N, names, [...regionOf, 0], D, pull, fans.some((f) => f) ? fans : null, more), ...(more[0]?.wide === 4 && list(mesh?.primitives).some((p) => p.attributes?.COLOR_0 !== undefined) ? { tint: { name: more[0].name, blend: "multiply" as const, ...(cut ? { alpha: true as const } : {}) } } : {}) }
    return { ...made, ...gestures(moves, mesh) }
  }
  /** Lo que una malla lleva y no son caras: sus puntos sueltos, como algo que se ve, y sus líneas. */
  const thin = (mi: number, label: string): { dots: ModelPart[]; lines: Strand[] } => {
    const out: { dots: ModelPart[]; lines: Strand[] } = { dots: [], lines: [] }
    for (const p of list(json.meshes[mi]?.primitives)) {
      const mode = p.mode ?? 4, at = p.attributes ?? {}
      if (mode > 3 || at.POSITION === undefined) continue
      const raw = read(at.POSITION, 3), n = raw.length / 3, up = (a: ArrayLike<number>): Float64Array => { const b = Float64Array.from(a); for (let i = 0; i < b.length; i += 3) { const y = b[i + 1]; b[i + 1] = -b[i + 2]; b[i + 2] = y } return b }
      const P = up(raw), I = p.indices !== undefined ? read(p.indices, 1) : Uint32Array.from({ length: n }, (_, i) => i)
      if ((total += I.length) > MAX_TRIANGLES) throw new KultureError("unsupported", `"${name}" tiene demasiados puntos sueltos.`)
      if (I.some((i) => i >= n)) throw broken(name, "una línea usa un vértice que no existe")
      if (mode === 0) {
        const wide = TYPE_SIZE[list(json.accessors)[at.COLOR_0]?.type] ?? 4, ink = at.COLOR_0 !== undefined ? read(at.COLOR_0, wide) : null, N = at.NORMAL !== undefined ? Float32Array.from(up(read(at.NORMAL, 3))) : null
        const each = <T extends Float32Array | Float64Array>(a: ArrayLike<number>, w: number, to: T, own = w): T => { for (let i = 0; i < I.length; i++) for (let k = 0; k < w; k++) to[i * w + k] = k < own ? a[I[i] * own + k] : 1; return to }
        let slot = typeof p.material === "number" && materials[p.material] ? p.material : -1
        if (slot < 0) slot = extra(ink ? [1, 1, 1] : undefined)
        out.dots.push(cloudPart(label, { P: each(P, 3, new Float64Array(I.length * 3)), N: N && each(N, 3, new Float32Array(I.length * 3)), color: ink && each(ink, 4, new Float32Array(I.length * 4), wide) }, slot, dot, notes))
        continue
      }
      const pairs: number[] = []
      if (mode === 1) for (let i = 0; i + 1 < I.length; i += 2) pairs.push(I[i], I[i + 1])
      else for (let i = 0; i + 1 < I.length + (mode === 2 ? 1 : 0); i++) pairs.push(I[i], I[(i + 1) % I.length])
      out.lines.push(...strings().chained(P, pairs))
    }
    return out
  }
  const thins = new Map<number, ReturnType<typeof thin>>(), strands: ModelStrands[] = []
  let points = -1
  /** Un material liso para los puntos que no llevan ninguno. Va detrás de los del archivo. */
  const extra = (color?: Vec3): number => (points >= 0 ? points : (points = materials.push(plainMaterial("puntos", color as [number, number, number])) - 1))
  /** Las formas clave de una malla, con sus nombres y cuánto está puesta cada una. */
  const gestures = (moves: readonly Morph[], mesh: any): Pick<Shape, "morphs"> => {
    if (!moves.length) return {}
    const said = list(mesh.extras?.targetNames), keys: { [k: string]: Morph } = {}, on: { [k: string]: number } = {}
    moves.forEach((m, i) => {
      let k = typeof said[i] === "string" && said[i] ? (said[i] as string) : `forma.${i + 1}`
      while (keys[k]) k += "'"
      keys[k] = m
      const w = num(list(mesh.weights)[i], 0)
      if (w) on[k] = w
    })
    return { morphs: { keys, on } }
  }
  /** Los huesos que tiran de cada vértice, con su número en el esqueleto. Uno que no está en él no tira de nada, y lo de los demás suma uno. */
  const tugged = (J: ArrayLike<number>, W: ArrayLike<number>, slots: readonly number[], pull: { idx: Uint16Array; w: Float32Array }, o = 0): void => {
    for (let v = 0; v < J.length; v += 4) {
      const good = [0, 1, 2, 3].filter((c) => W[v + c] > 0 && (slots[J[v + c]] ?? -1) >= 0), sum = good.reduce((s, c) => s + W[v + c], 0)
      good.forEach((c, k) => { pull.idx[o + v + k] = slots[J[v + c]]; pull.w[o + v + k] = W[v + c] / sum })
      if (!good.length) pull.w[o + v] = 1
    }
  }
  /** Una malla que ya viene entera: lo mismo que `shape`, sin partirla en triángulos ni volver a juntarla. */
  const whole = (b: Block, mesh: any, bones: { mats: Mat4[]; slots?: number[] } | null): Shape | null => {
    if (b.FO.length < 2) return null
    if ((total += b.FV.length - 2 * (b.FO.length - 1)) > MAX_TRIANGLES) throw new KultureError("unsupported", `"${name}" tiene más de ${MAX_TRIANGLES / 1e6} millones de triángulos.`, { hint: "Redúcelo antes de importarlo." })
    // La misma malla puede hacer falta otra vez, con otros huesos: se trabaja en una copia
    const P = roomy(Float64Array, b.P.length), nv = P.length / 3, { FO, FV } = b
    P.set(b.P)
    let normals = b.normals ? { D: Float32Array.from(b.normals.D), where: b.normals.where } : null, moves = b.moves?.map(({ at, d }) => ({ at, d: d.slice() })) ?? [], pull: { idx: Uint16Array; w: Float32Array } | null = null
    if (bones && b.pull) {
      const { idx: J, w: W } = b.pull
      // Cada esquina con su normal: la de dos vértices que la comparten puede girar distinto
      const N = normals && Float32Array.from({ length: FV.length * 3 }, (_, i) => { const k = (i / 3) | 0; return normals!.D[(normals!.where ? normals!.where[k] : FV[k]) * 3 + (i % 3)] })
      // En la postura en que viene, el gesto se mueve con sus huesos
      const ends = moves.map(({ at, d }) => { const Q = P.slice(); for (let i = 0; i < at.length; i++) for (let c = 0; c < 3; c++) Q[at[i] * 3 + c] += d[i * 3 + c]; bend(Q, null, J, W, bones.mats); return Q })
      bend(P, N, J, W, bones.mats, FV)
      moves = moves.map(({ at }, i) => ({ at, d: Float64Array.from({ length: at.length * 3 }, (_, j) => { const o = at[(j / 3) | 0] * 3 + (j % 3); return ends[i][o] - P[o] }) }))
      if (N) normals = { D: N, where: Int32Array.from({ length: FV.length }, (_, k) => k) }
    }
    if (bones?.slots) {
      pull = { idx: new Uint16Array(nv * 4), w: new Float32Array(nv * 4) }
      if (b.pull) tugged(b.pull.idx, b.pull.w, bones.slots, pull)
      else for (let v = 0; v < nv; v++) pull.w[v * 4] = 1
    }
    for (const a of [P, normals?.D, ...moves.map((m) => m.d)]) if (a) for (let i = 0; i < a.length; i += 3) {
      const y = a[i + 1]
      a[i + 1] = -a[i + 2]
      a[i + 2] = y
    }
    const FM = roomy(Uint16Array, b.FM.length), FR = roomy(Uint16Array, FM.length)
    FM.set(b.FM)
    for (let f = 0; f < FM.length; f++) {
      if (FM[f] === blocky().NONE || !materials[FM[f]]) (FM[f] = materials.length), (plain = true)
      else FR[f] = regionOf[FM[f]] ?? 0
    }
    // Las UV, puestas como las quiere la foto principal del material de cada cara
    const how = materials.map((_, i) => layout(i).m), moved = how.map((m) => m.some((v, i) => v !== [1, 0, 0, 0, 1, 0][i]))
    let uv = b.uv ?? null
    if (uv && moved.some((x) => x)) {
      uv = uv.slice()
      for (let f = 0; f < FM.length; f++) if (moved[FM[f]]) for (let k = FO[f], m = how[FM[f]]; k < FO[f + 1]; k++) { const u = uv[k * 2], v = uv[k * 2 + 1]; uv[k * 2] = m[0] * u + m[1] * v + m[2]; uv[k * 2 + 1] = m[3] * u + m[4] * v + m[5] }
    }
    try {
      const { moves: keys, colors = [], sheets = [], ...made } = blocky().built({ ...b, P, FM, FR, regions: names, normals, uv, moves, pull }), first = colors[0]
      // Un FBX no dice si esos colores se ven. Si el material es blanco o gris sin foto, es que lo que se ve son ellos
      const bare = first && materials.every((m, i) => !FM.includes(i) || (!m.maps.color && m.color.every((v) => Math.abs(v - m.color[0]) < 0.01 && v > 0.5)))
      return { ...made, ...gestures(keys, mesh), ...(colors.length + sheets.length ? { sheets: [...colors.map((s) => ({ ...s, wide: 4 as const })), ...sheets.map((s) => ({ ...s, wide: 2 as const }))] } : {}), ...(bare ? { tint: { name: first.name, blend: "mix" as const } } : {}) }
    } catch (e) {
      throw e instanceof KultureError ? e : broken(name, (e as Error).message)
    }
  }

  // El árbol: cada nodo con malla es una parte
  const nodes = list(json.nodes), local = (n: any): Mat4 => (Array.isArray(n.matrix) && n.matrix.length === 16 ? (n.matrix as Mat4) : trs(vec(n.translation, [0, 0, 0]), vec(n.rotation, [0, 0, 0, 1]), vec(n.scale, [1, 1, 1])))
  // Copias instanciadas (EXT_mesh_gpu_instancing): un nodo por copia, con la misma malla, colgado del que las traía
  for (const n of [...nodes]) {
    const at = n?.extensions?.EXT_mesh_gpu_instancing?.attributes
    if (!at || n.mesh === undefined) continue
    const [t, r, s] = [[at.TRANSLATION, 3], [at.ROTATION, 4], [at.SCALE, 3]].map(([i, size]) => (typeof i === "number" ? read(i, size) : null)), count = Math.min(...[t && t.length / 3, r && r.length / 4, s && s.length / 3].filter((v) => v !== null))
    if (!Number.isFinite(count)) continue
    const label = n.name ?? json.meshes[n.mesh]?.name, { mesh, skin: _s, ...rest } = n
    for (let i = 0; i < count; i++) nodes.push({ name: label, mesh, ...(t ? { translation: Array.from(t.subarray(i * 3, i * 3 + 3)) } : {}), ...(r ? { rotation: Array.from(r.subarray(i * 4, i * 4 + 4)) } : {}), ...(s ? { scale: Array.from(s.subarray(i * 3, i * 3 + 3)) } : {}) })
    nodes[nodes.indexOf(n)] = { ...rest, children: [...list(n.children), ...Array.from({ length: count }, (_, i) => nodes.length - count + i)] }
  }
  // Lo que está a tamaño cero está escondido, o esperando a crecer: se trae con el suyo
  const tracks = still ? [] : list(json.animations), asleep = new Set<number>(), sheet = { nodes, animations: tracks, read, count: (i: number): number => list(json.accessors)[i]?.count ?? 0, width: (i: number): number => TYPE_SIZE[list(json.accessors)[i]?.type] ?? 1 }
  nodes.forEach((n, i) => {
    if (!Array.isArray(n?.scale) || n.scale.length !== 3 || !n.scale.every((v: unknown) => typeof v === "number" && Math.abs(v) < 1e-6)) return
    asleep.add(i)
    nodes[i] = { ...n, scale: gltfRig().fullSize(sheet, i) ?? [1, 1, 1] }
  })
  const world: (Mat4 | undefined)[] = [], order: number[] = [], above = new Map<number, number>()
  const roots = list(json.scenes)[json.scene ?? 0]?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => list(n.children).includes(i)))
  const walk = (i: number, parent: Mat4, deep: number): void => {
    if (!nodes[i] || world[i] || deep > 500) return
    world[i] = m4.mul(parent, local(nodes[i]))
    order.push(i)
    for (const c of list(nodes[i].children)) {
      if (nodes[c] && !world[c]) above.set(c, i)
      walk(c, world[i]!, deep + 1)
    }
  }
  for (const r of roots) walk(r, m4.identity(), 0)
  const parts: ModelPart[] = [], shapes = new Map<number, Shape | null>(), partOf = new Map<number, number>(), upright = (i: number, W = world[i]!): Mat4 => m4.mul(m4.mul(gltfRig().UP, W), gltfRig().DOWN)
  if (still && list(json.animations).length) note("Trae animaciones, que se quedan fuera: se ha pedido quieto.")
  ownNames(tracks)
  const file0: Tree = { ...sheet, skins: still ? [] : list(json.skins), ...(still ? {} : { limbs: limbs ?? (list(json.skins).length ? new Set<number>() : gltfRig().bareBones(nodes, order, above, tracks)) }), order, above, world, note }
  const { rigs: joints, rigOf } = gltfRig().jointsOf(file0), flesh: Flesh[][] = joints.map(() => []), held = joints.map(() => new Map<number, number>())
  // Los puntos y las líneas, antes que las caras: pueden añadir un material
  for (const i of order) { const m = nodes[i].mesh; if (m !== undefined && !blocks && !thins.has(m) && list(json.meshes[m]?.primitives).some((p) => (p.mode ?? 4) < 4)) thins.set(m, thin(m, String(nodes[i].name ?? json.meshes[m].name ?? "puntos"))) }
  for (const i of order) {
    const n = nodes[i]
    if (n.mesh === undefined || !json.meshes[n.mesh]) continue
    const slim = thins.get(n.mesh)
    if (slim) {
      const named = String(n.name ?? json.meshes[n.mesh].name ?? "suelto")
      if (slim.lines.length) strands.push({ name: named, lines: slim.lines, matrix: upright(i) })
      for (const q of slim.dots) { if (!partOf.has(i)) partOf.set(i, parts.length); parts.push({ ...q, name: named, matrix: upright(i) }) }
      if (list(json.meshes[n.mesh].primitives).every((p) => (p.mode ?? 4) < 4)) continue
    }
    const skin = n.skin !== undefined ? list(json.skins)[n.skin] : null, label = String(n.name ?? json.meshes[n.mesh].name ?? `pieza-${parts.length + 1}`), of = skin ? rigOf.get(skin) : undefined
    if (skin && of !== undefined) {
      const rest = gltfRig().toRest(file0, joints[of], skin), made = shape(n.mesh, rest)
      if (!made) continue
      const { pulled, ...plainly } = made
      gltfRig().wears(file0, parts.length, i)
      flesh[of].push({ P: made.mesh.P, idx: pulled!.idx, w: pulled!.w, part: parts.length })
      parts.push({ name: label, ...plainly, matrix: m4.identity(), skin: { rig: of, idx: pulled!.idx, w: pulled!.w } })
      continue
    }
    if (skin) {
      note("Trae esqueleto, que se queda fuera: la pieza entra quieta, en la postura en que viene.")
      const own: number[] = list(skin.joints), inv = skin.inverseBindMatrices !== undefined ? (read(skin.inverseBindMatrices, 16) as Float32Array) : null
      const made = shape(n.mesh, { mats: own.map((j, k) => m4.mul(world[j] ?? m4.identity(), inv ? (Array.from(inv.subarray(k * 16, k * 16 + 16)) as unknown as Mat4) : m4.identity())) })
      if (made) parts.push({ name: label, ...made, matrix: m4.identity() })
      continue
    }
    if (!shapes.has(n.mesh)) shapes.set(n.mesh, shape(n.mesh, null))
    const made = shapes.get(n.mesh)
    if (!made) continue
    if (!partOf.has(i)) partOf.set(i, parts.length)
    // Lo que cuelga de un hueso (una espada en la mano) va entero con él, y se deja donde está cuando el hueso está en reposo
    let up: number | undefined = i
    while (up !== undefined && !joints.some((x) => x.slot.has(up!))) up = above.get(up)
    const r = up === undefined ? -1 : joints.findIndex((x) => x.slot.has(up!))
    if (r >= 0) held[r].set(parts.length, up!)
    parts.push({ name: label, ...made, matrix: r < 0 ? upright(i) : upright(i, m4.mul(joints[r].rest[joints[r].slot.get(up!)!], m4.mul(m4.invert(world[up!]!), world[i]!))) })
  }
  // Con sus huesos hechos, cada malla pasa al espacio de su esqueleto
  const rigs = joints.map((x, r): ModelRig => {
    const top = above.get(x.list[0]), called = list(json.skins).find((s) => rigOf.get(s) === r)?.name ?? (top !== undefined && nodes[top].name) ?? "esqueleto"
    const { rig, bone, space } = gltfRig().buildRig(file0, x, flesh[r], new Set(held[r].values()), String(called || "esqueleto")), into = m4.invert(space)
    for (const f of flesh[r]) {
      const q = parts[f.part], skin = q.skin as { rig: number; idx: Uint16Array; w: Float32Array }, mesh = q.mesh.transformed(into)
      parts[f.part] = { ...q, mesh, matrix: space, ...(q.morphs ? { morphs: { keys: turnMorphs(q.morphs.keys, into), on: q.morphs.on } } : {}), skin: { rig: r, ...merged(skin.idx.map((k) => bone[k]), skin.w) } }
    }
    for (const [part, j] of held[r]) parts[part] = { ...parts[part], skin: { rig: r, bone: rig.bones[bone[x.slot.get(j)!]].name } }
    return rig
  })
  if (!parts.length && !rigs.length && !strands.length && !(cameras && list(json.cameras).length) && !(lights && list(json.extensions?.KHR_lights_punctual?.lights).length)) {
    const seers = [list(json.cameras).length && "cameras: true", list(json.extensions?.KHR_lights_punctual?.lights).length && "lights: true"].filter((x) => x)
    throw new KultureError("no_effect", `"${name}" no trae ninguna malla ni ningún esqueleto${still && (list(json.skins).length || limbs?.size) ? " que se quede quieto" : ""}.`, { path: "file", hint: still && (list(json.skins).length || limbs?.size) ? "Es un esqueleto sin malla: sin `still` entra con lo que se mueve." : seers.length ? `Solo lleva cámaras o luces: con ${seers.join(" y ")} entran.` : "El archivo se lee bien, pero no hay nada en él que se vea." })
  }
  if (plain) materials.push({ name: "sin material", color: [0.8, 0.8, 0.8], opacity: 1, metallic: 0, roughness: 0.7, emissive: [0, 0, 0], emissiveStrength: 0, extra: {}, maps: {}, apart: {}, bump: 1, alpha: "ignore", repeat: "tile" })
  // De los nodos sin malla solo cuentan los que juntan varias cosas o se mueven: casi todos son envoltorios que añade cada programa
  // Cámaras y luces, si se piden
  const seers = new Map<number, Pick<ModelNode, "camera" | "light">>(), unseen = { cameras: 0, lights: 0 }, lamps = list(json.extensions?.KHR_lights_punctual?.lights)
  for (const i of order) {
    const c = list(json.cameras)[nodes[i].camera], l = lamps[nodes[i].extensions?.KHR_lights_punctual?.light]
    if (c) cameras ? seers.set(i, { camera: c.type === "orthographic" ? { ortho: 2 * Math.max(num(c.orthographic?.xmag, 1), num(c.orthographic?.ymag, 1)) } : { yfov: num(c.perspective?.yfov, 0.7) } }) : unseen.cameras++
    if (l) lights ? seers.set(i, { light: lampOf(l) }) : unseen.lights++
  }
  if (unseen.cameras + unseen.lights) note(`Trae ${[unseen.cameras && `${unseen.cameras} cámara${unseen.cameras > 1 ? "s" : ""}`, unseen.lights && `${unseen.lights} lu${unseen.lights > 1 ? "ces" : "z"}`].filter((x) => x).join(" y ")}, que se quedan fuera: con ${[unseen.cameras && "cameras: true", unseen.lights && "lights: true"].filter((x) => x).join(" y ")} entran también.`)
  /** Lo que de una cámara o de una luz se mueve apuntando a ello. */
  const aimed = (i: number, { lens, power }: Parameters<NonNullable<Model["takes"]>>[4]): Pointed => {
    const s = seers.get(i), c = `/cameras/${nodes[i].camera}/perspective/yfov`, l = `/extensions/KHR_lights_punctual/lights/${nodes[i].extensions?.KHR_lights_punctual?.light}/`
    return s?.camera ? { [c]: ["camera.lens", (v) => lens(v[0]), true] } : s?.light ? { [`${l}intensity`]: ["light.power", (v) => power(s.light!, v[0] * s.light!.per)], [`${l}color`]: ["light.color", (v) => linearToHex(v[0], v[1], v[2])] } : {}
  }
  const seerMoves = (i: number): boolean => seers.has(i) && Object.keys(aimed(i, { lens: (v) => v, power: (_, v) => v })).some((to) => tracks.some((a) => gltfRig().player(file0, a).pointed(to)))
  const inside = new Map<number, number>(), branches = new Map<number, number>(), tree: ModelNode[] = [], place = new Map<number, number>(), free = new Map([...partOf].filter(([, p]) => !parts[p].skin)), moves = (i: number): boolean => tracks.some((a) => gltfRig().player(file0, a).moves(i))
  for (const i of [...order].reverse()) {
    const n = (inside.get(i) ?? 0) + (free.has(i) || seers.has(i) ? 1 : 0), up = above.get(i)
    inside.set(i, n)
    if (up === undefined || !n) continue
    inside.set(up, (inside.get(up) ?? 0) + n)
    branches.set(up, (branches.get(up) ?? 0) + 1)
  }
  rigs.forEach((x, rig) => tree.push({ name: x.name, matrix: m4.mul(m4.translation(x.at), m4.rotationEuler([0, 0, x.yaw])), part: null, parent: -1, rig }))
  for (const i of order) {
    const part = free.get(i) ?? null, goes = !!inside.get(i) && moves(i), seer = part === null ? seers.get(i) : undefined
    if (part === null && !seer && !goes && !((branches.get(i) ?? 0) > 1 && inside.get(i)! < free.size + seers.size)) continue
    let up = above.get(i)
    while (up !== undefined && !place.has(up)) up = above.get(up)
    place.set(i, tree.length)
    // Una cámara mira hacia su −Z con la Y arriba, en el archivo y aquí: gira con el mundo y no con los ejes de las mallas
    tree.push({ name: part === null ? String(nodes[i].name ?? (seer ? (seer.camera ? "camara" : "luz") : "grupo")).replace(/(\.mira|_Orientation)$/, "") : parts[part].name, matrix: seer ? m4.mul(gltfRig().UP, world[i]!) : upright(i), part, parent: up === undefined ? -1 : place.get(up)!, ...(seer ?? {}), ...(asleep.has(i) ? { hidden: true as const } : {}), ...(goes || seerMoves(i) || (part !== null && tracks.some((a) => gltfRig().player(file0, a).channel(i, "weights"))) ? { node: i } : {}) })
  }
  // Lo que va con esqueleto cuelga de él; lo que se ha dejado quieto ya viene puesto en su sitio
  const curves = strung(strands, parts, notes, dot)
  parts.forEach((q, part) => tree.some((x) => x.part === part) || tree.push({ name: q.name, matrix: q.matrix, part, parent: q.skin ? q.skin.rig : -1 }))
  /** De un nodo a otro de los que lo llevan, por los envoltorios que hay en medio y que no se mueven. */
  const between = (i: number, to: number): Mat4 => {
    let m = m4.identity()
    for (let a = above.get(i); a !== undefined && a !== to; a = above.get(a)) m = m4.mul(local(nodes[a]), m)
    return upright(-1, m)
  }
  const nodeOf = new Map([...place].map(([i, t]) => [t, i]))
  return {
    parts, materials, notes, unit: 1, tree, ...curves, ...(variants.length ? { variants } : {}), ...(rigs.length ? { rigs } : {}),
    ...(tracks.length ? { animations: tracks.map((a) => a.name as string), takes: (i, frame, post, morphs, as) => gltfRig().takesOf(file0, i, frame, post, morphs, aimed(i, as)), between: (n, parent) => between(tree[n].node!, parent < 0 ? -1 : nodeOf.get(parent)!) } : {}),
  }
}

/**
 * Una luz del archivo. Si la escribió Kulture, trae lo que glTF no sabe contar (un panel, lo grande que es la bombilla); si no, se
 * pasa de candelas o lux a vatios, como hace Blender.
 */
function lampOf(l: any): ModelLight {
  const sun = l.type === "directional", mine = l.extras?.kulture, per = (sun ? 1 : mine?.type === "area" ? Math.PI : 4 * Math.PI) / LUMENS, n = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d)
  const c = Array.isArray(l.color) ? l.color.map((v: unknown) => n(v, 1)) : [1, 1, 1], outer = n(l.spot?.outerConeAngle, Math.PI / 4), type = sun ? "sun" : mine?.type === "area" ? "area" : l.type === "spot" ? "spot" : "point"
  return {
    type, power: n(l.intensity, 1) * per, color: linearToHex(c[0], c[1], c[2]), per, ...(type === "spot" ? { angle: (outer * 360) / Math.PI, blend: Math.min(1, Math.max(0, 1 - n(l.spot?.innerConeAngle, 0) / outer)) } : {}),
    ...(mine ? { radius: n(mine.radius, 0.05), shadow: mine.shadow !== false, ...(type === "sun" ? { angle: n(mine.angle, 0.5) } : {}), ...(type === "area" && Array.isArray(mine.size) ? { size: [n(mine.size[0], 1), n(mine.size[1], 1)] as [number, number] } : {}) } : {}),
  }
}

/** Nombres para las animaciones: sin lo que cada programa pone delante ("Armature|Walk", "Armature|mixamo.com|Layer0") y sin repetir. */
function ownNames(animations: any[]): void {
  const seen = new Set<string>()
  for (const a of animations) {
    const word = String(a.name ?? "").split("|").map((s) => s.trim()).filter((s) => s && !/^(armature|rig|scene|mixamo\.com|(base ?)?layer ?\d*)$/i.test(s)).at(-1) ?? "animacion"
    let name = word
    for (let n = 2; seen.has(name); n++) name = `${word}.${n}`
    seen.add((a.name = name))
  }
}
/** Dos articulaciones que han acabado en el mismo hueso tiran como una. */
function merged(idx: Uint16Array, w: Float32Array): { idx: Uint16Array; w: Float32Array } {
  for (let v = 0; v < idx.length; v += 4) for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) if (w[v + b] > 0 && w[v + a] > 0 && idx[v + a] === idx[v + b]) (w[v + a] += w[v + b]), (w[v + b] = 0)
  return { idx, w }
}

function parseJSON(text: string, name: string): any {
  try {
    return JSON.parse(text)
  } catch {
    throw broken(name, "su índice no se puede leer")
  }
}

/** Una región por material, para poder elegir sus caras por el nombre. */
function regionNames(materials: { name: string }[]): { names: string[]; of: number[] } {
  const names = [""], of = materials.map((m) => {
    const n = m.name.trim() || "material"
    if (!names.includes(n)) names.push(n)
    return names.indexOf(n)
  })
  return { names, of }
}

/** Lleva los vértices a donde los ponen sus huesos. `corners`: de qué vértice es cada normal, si no hay una por vértice. */
function bend(P: Float32Array | Float64Array, N: Float32Array | null, J: ArrayLike<number>, W: ArrayLike<number>, mats: Mat4[], corners?: Int32Array): void {
  if (N && corners) {
    // Cada esquina, como si fuera un vértice: solo interesa hacia dónde mira
    bend(new Float32Array(N.length), N, Uint16Array.from({ length: corners.length * 4 }, (_, i) => J[corners[i >> 2] * 4 + (i & 3)]), Float32Array.from({ length: corners.length * 4 }, (_, i) => W[corners[i >> 2] * 4 + (i & 3)]), mats)
    N = null
  }
  // Los huesos que hacen lo mismo cuentan como uno: así dos vértices del mismo sitio siguen en el mismo sitio, hasta el último número
  const alike = mats.map((m, i) => mats.findIndex((x, k) => k <= i && x.every((v, c) => Math.abs(v - m[c]) <= 1e-5 * (1 + Math.abs(v)))))
  for (let v = 0; v < P.length / 3; v++) {
    const m = new Array<number>(16).fill(0)
    let sum = 0, one = -1
    for (let k = 0; k < 4; k++) if (W[v * 4 + k] > 0 && mats[J[v * 4 + k]]) one = one === -1 || one === alike[J[v * 4 + k]] ? alike[J[v * 4 + k]] : -2
    for (let k = 0; k < 4; k++) {
      const w = one >= 0 ? (k ? 0 : 1) : W[v * 4 + k], b = one >= 0 ? mats[one] : mats[J[v * 4 + k]]
      if (!(w > 0) || !b) continue
      sum += w
      for (let i = 0; i < 16; i++) m[i] += w * b[i]
    }
    if (!(sum > 0)) continue
    const o = v * 3, x = P[o], y = P[o + 1], z = P[o + 2]
    for (let k = 0; k < 3; k++) P[o + k] = (m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]) / sum
    if (!N) continue
    const a = N[o], b = N[o + 1], c = N[o + 2], n = v3.norm([m[0] * a + m[4] * b + m[8] * c, m[1] * a + m[5] * b + m[9] * c, m[2] * a + m[6] * b + m[10] * c])
    N.set(n, o)
  }
}

// ------------------------------------------------------------------ BVH

/** En qué unidad está un cuerpo que mide eso: la que lo deje más cerca de una persona. */
function bodyUnit(size: number): { unit: number; name: string } {
  const all = [{ unit: 1, name: "metros" }, { unit: 0.01, name: "centímetros" }, { unit: 0.0254, name: "pulgadas" }, { unit: 0.1, name: "decímetros" }, { unit: 0.001, name: "milímetros" }, { unit: 0.0564, name: "la unidad de los de Carnegie Mellon (5,64 cm)" }], off = (u: number): number => Math.abs(Math.log((size * u) / 1.7))
  return size > 0.4 && size < 3 ? all[0] : size > 90 && size < 260 ? all[1] : all.reduce((a, b) => (off(b.unit) < off(a.unit) - 1e-9 ? b : a))
}
/** Un movimiento grabado: un esqueleto y lo que hace, sin nada encima. */
function readBVH(bytes: Buffer, file: string, up: "y" | "z" | undefined, still: boolean): Model {
  // Casi todos van con la Y arriba, pero los que escribe Blender no: si así no se reconoce un cuerpo y de la otra manera sí, es uno de esos
  const read = bvh().readBVH(bytes), stands = (way: "y" | "z"): boolean => !!captured(read, file, way, true).rigs![0].limits
  return captured(read, file, up ?? (!stands("y") && stands("z") ? "z" : "y"), still)
}
function captured({ joints, frames, step, turns, places }: ReturnType<ReturnType<typeof bvh>["readBVH"]>, file: string, up: "y" | "z", still: boolean): Model {
  const n = joints.length, title = file.replace(/\.\w+$/, ""), notes: string[] = [], lists: ArrayLike<number>[] = [], put = (l: ArrayLike<number>): number => lists.push(l) - 1
  const from = joints.map((): Vec3 => [0, 0, 0]), over = up === "z" ? m4.invert(gltfRig().UP) : m4.identity()
  joints.forEach((j, i) => { from[i] = j.parent < 0 ? j.offset : v3.add(from[j.parent], j.offset) })
  // En reposo, de pie en el suelo: el archivo casi siempre pone la cadera en el cero
  const low = Math.min(...from.map((p) => m4.point(over, p)[1])), rise = m4.dir(m4.invert(over), [0, -low, 0]), world: Mat4[] = from.map((p) => m4.mul(over, m4.translation(v3.add(p, rise))))
  const above = new Map(joints.flatMap((j, i) => (j.parent < 0 ? (up === "z" ? [[i, n]] : []) : [[i, j.parent]]) as [number, number][])), order = [...(up === "z" ? [n] : []), ...joints.keys()]
  world.push(over)
  const nodes: any[] = [...joints.map((j) => ({ name: j.name, translation: j.offset })), { name: "", matrix: over }], time = put(Float32Array.from({ length: frames }, (_, i) => i * step))
  const channels: any[] = [], samplers: any[] = [], add = (node: number, path: string, data: Float32Array): void => { channels.push({ target: { node, path }, sampler: samplers.push({ input: time, output: put(data) }) - 1 }) }
  if (!still && frames > 0) { for (const [i, q] of turns) add(i, "rotation", q); for (const [i, t] of places) add(i, "translation", t) }
  const tree: Tree = { nodes, skins: [], animations: channels.length ? [{ name: title, channels, samplers }] : [], order, above, world, read: (i) => lists[i], count: (i) => lists[i].length, width: () => 1, note: (s) => void notes.push(s) }
  const list_ = [...joints.keys()], { rig } = gltfRig().buildRig(tree, { list: list_, slot: new Map(list_.map((i) => [i, i])), up: joints.map((j) => j.parent), rest: world.slice(0, n) }, [], new Set(), title)
  const size = tall(rig), { unit, name } = bodyUnit(size)
  return { ...(unit !== 1 ? { guess: `Un BVH no dice en qué mide: con ${Number(size.toPrecision(3))} de alto, se ha tomado por ${name}. \`units\` o \`size\` lo cambian.` } : {}), parts: [], materials: [], notes, unit, rigs: [rig], tree: [{ name: rig.name, matrix: m4.mul(m4.translation(rig.at), m4.rotationEuler([0, 0, rig.yaw])), part: null, parent: -1, rig: 0 }], animations: tree.animations.map((a) => a.name) }
}

// ------------------------------------------------------------------ OBJ

const plainMaterial = (name: string, color: [number, number, number] = [0.8, 0.8, 0.8]): ModelMaterial => ({ name, color, opacity: 1, metallic: 0, roughness: 0.6, emissive: [0, 0, 0], emissiveStrength: 0, extra: {}, maps: {}, apart: {}, bump: 1, alpha: "ignore", repeat: "tile" })
/** De un bloque a una pieza: la malla en orden, con lo que lleva pintado. `seen`: se ve con sus colores. */
function pieceOf(name: string, block: Block, marks: readonly { name: string; data: Float32Array }[], seen: "mix" | "multiply", weld?: boolean): ModelPart {
  // Lo que va por vértice viaja por esquina, y al final vuelve a su vértice, que puede tener otro número
  const loose = marks.map((m): { name: string; data: Float32Array } => { const data = new Float32Array(block.FV.length * 2); for (let k = 0; k < block.FV.length; k++) data[k * 2] = m.data[block.FV[k]]; return { name: m.name, data } }), n = block.sheets?.length ?? 0
  const { mesh, uv, smooth, colors = [], sheets = [] } = blocky().built(loose.length ? { ...block, sheets: [...(block.sheets ?? []), ...loose] } : block, weld), first = colors[0]
  const own = sheets.slice(n).map(({ name, data }) => { const out = new Float32Array(mesh.nv); for (let k = 0; k < mesh.FV.length; k++) out[mesh.FV[k]] = data[k * 2]; return { name, data: out } })
  return { name, mesh, uv, smooth, matrix: m4.identity(), ...(first ? { tint: { name: first.name, blend: seen, ...(alphaIn(first.data) ? { alpha: true as const } : {}) } } : {}), ...(colors.length + n ? { sheets: [...colors.map((s) => ({ ...s, wide: 4 as const })), ...sheets.slice(0, n).map((s) => ({ ...s, wide: 2 as const }))] } : {}), ...(own.length ? { marks: own } : {}) }
}
const alphaIn = (D: Float32Array): boolean => { for (let i = 3; i < D.length; i += 4) if (D[i] < 0.999) return true; return false }

function readOBJ(file: string, root: string, up: "y" | "z", dot?: number): Model {
  const notes: string[] = [], materials: ModelMaterial[] = [], known = new Map<string, number>(), name = basename(file), strands: ModelStrands[] = [], clouds: Cloud[] = []
  const materialAt = (label: string): number => { let i = known.get(label); if (i === undefined) known.set(label, (i = materials.push(plainMaterial(label || "sin material")) - 1)); return i }
  const pieces = plain().readOBJ(file, up === "y", name.replace(/\.\w+$/, ""), materialAt, (ref) => {
    // Algunos nombran varios archivos en la misma línea, y otros uno con espacios
    const libs = sibling(ref, file, root) ? [ref] : ref.split(/\s+/).filter((r) => sibling(r, file, root))
    for (const r of libs) { const lib = sibling(r, file, root)!; readMTL(readFileSync(lib, "utf8"), lib, root, materialAt, materials, notes) }
    if (!libs.length) notes.push(`Falta el archivo de materiales "${ref.slice(0, 80)}": las piezas quedan en gris.`)
  }, MAX_TRIANGLES, ({ P, C, lines, points }) => {
    for (const l of lines) strands.push({ name: l.name, lines: strings().chained(P, l.pairs), matrix: m4.identity() })
    if (points.length) clouds.push({ P: Float64Array.from({ length: points.length * 3 }, (_, i) => P[points[(i / 3) | 0] * 3 + (i % 3)]), N: null, color: C && Float32Array.from({ length: points.length * 4 }, (_, i) => C[points[i >> 2] * 4 + (i & 3)]) })
  })
  if (!pieces.length && !strands.length && !clouds.length) throw broken(name, "no tiene ninguna cara")
  const parts = pieces.map(({ name, block }): ModelPart => {
    // Una zona sin nombre se llama como su material; dos que se llamen igual son la misma
    const labels = block.regions.map((r) => (r[0] === "\u0000" ? materials[Number(r.slice(1))].name : r)), names = [...new Set(labels)], to = labels.map((l) => names.indexOf(l))
    if (names.length < labels.length) for (let f = 0; f < block.FR.length; f++) block.FR[f] = to[block.FR[f]]
    // Con un material de verdad debajo, los colores lo tiñen; sin él, son lo que se ve
    const real = block.FM.some((m) => materials[m].maps.color || materials[m].color.some((v) => Math.abs(v - materials[m].color[0]) > 0.01))
    return pieceOf(name, { ...block, regions: names }, [], real ? "multiply" : "mix", true)
  })
  if (clouds.length) { const slot = materials.push(plainMaterial("puntos", clouds[0].color ? [1, 1, 1] : undefined)) - 1; for (const c of clouds) parts.push(cloudPart("puntos", c, slot, dot, notes)) }
  return { parts, materials, notes, unit: 1, ...strung(strands, parts, notes, dot) }
}

function readMTL(text: string, file: string, root: string, at: (name: string) => number, all: ModelMaterial[], notes: string[]): void {
  let m: ModelMaterial | null = null
  const image = (rest: string): ModelImage | undefined => {
    // Las opciones (-bm 1, -s 1 1 1…) van delante del nombre
    const ref = rest.replace(/^(-\w+(\s+-?[\d.]+|\s+(on|off))*\s+)+/, ""), full = sibling(ref, file, root)
    if (full && READABLE.test(full)) return { file: full, ext: extname(full).toLowerCase(), name: basename(full) }
    notes.push(full ? `La imagen "${basename(full)}" va en un formato que Kulture no lee.` : `Falta la imagen "${ref.slice(0, 80)}".`)
  }
  const set = (k: keyof ModelMaterial["maps"], v: ModelImage | undefined) => {
    if (m && v) m.maps[k] = v
  }
  let tf = 0, glassy = false
  const close = (): void => { if (m && tf > 0) { if (glassy) m.extra.transmission = Math.min(1, tf); else if (tf < 1) m.extra.transmission = 1 } }
  for (const raw of text.split("\n")) {
    const line = raw.trim(), s = line.search(/\s/)
    if (!line || line[0] === "#" || s < 0) continue
    const key = line.slice(0, s).toLowerCase(), rest = line.slice(s + 1).trim(), n = rest.split(/\s+/).map(Number), one = Number.isFinite(n[0]) ? n[0] : 0, rgb: Vec3 = [n[0] || 0, n[1] ?? n[0] ?? 0, n[2] ?? n[0] ?? 0]
    if (key === "newmtl") { close(); m = all[at(rest)]; tf = 0; glassy = false }
    else if (!m) continue
    else if (key === "kd") m.color = rgb
    else if (key === "ke") Object.assign(m, { emissive: rgb, emissiveStrength: 1 })
    else if (key === "d") m.opacity = one
    else if (key === "tr") m.opacity = 1 - one
    else if (key === "ns") m.roughness = 1 - Math.sqrt(Math.max(0, Math.min(1000, one)) / 1000)
    else if (key === "pr") { m.roughness = one; glassy = true }
    else if (key === "pm") m.metallic = one
    else if (key === "ni" && one > 1) m.extra.ior = one
    // Quien sabe de rugosidad (Pr) o de vidrio (illum) dice cuánta luz deja pasar; muchos viejos ponen un 1 en lo opaco sin querer decir nada
    else if (key === "tf") tf = (rgb[0] + rgb[1] + rgb[2]) / 3
    else if (key === "illum" && [4, 6, 7, 9].includes(one)) glassy = true
    else if (key === "map_kd") {
      set("color", image(rest))
      // Con foto, muchos programas dejan el color a cero o a medias sin querer decir nada
      if (m.maps.color) m.color = [1, 1, 1]
    } else if (key === "map_d") {
      set("opacity", image(rest))
      if (m.maps.opacity) Object.assign(m, { alpha: "cut", opacity: 1 })
    } else if (key === "map_pr") {
      set("roughness", image(rest))
      if (m.maps.roughness) m.roughness = 1
    } else if (key === "map_pm") {
      set("metallic", image(rest))
      if (m.maps.metallic) m.metallic = 1
    } else if (key === "norm" || key === "map_kn") set("normal", image(rest))
    else if (key === "map_bump" || key === "bump") set(/nor/i.test(rest) ? "normal" : "height", image(rest))
    else if (key === "map_ke") set("emissive", image(rest))
  }
  close()
}

// ------------------------------------------------------------------ STL

/** Lo leído de un 3MF o de un PLY, con sus colores como materiales. */
function printed({ parts, colors, unit }: RawModel, name: string, up: "y" | "z"): Model {
  const turn = up === "y" ? gltfRig().DOWN : m4.identity(), used = [...new Set(parts.flatMap((p) => [...new Set(p.mats)]))].filter((m) => m > 0 && colors[m - 1]).sort((a, b) => a - b), slot = new Map(used.map((m, i) => [m, i])), title = name.replace(/\.\w+$/, "")
  // Sin color, a una ranura aparte: la última
  const materials = used.map((m): ModelMaterial => ({ name: colors[m - 1].name, color: linear(colors[m - 1].hex), opacity: 1, metallic: 0, roughness: 0.6, emissive: [0, 0, 0], emissiveStrength: 0, extra: {}, maps: {}, apart: {}, bump: 1, alpha: "ignore", repeat: "tile" })), regions = ["", ...used.map((m) => colors[m - 1].name)]
  if (parts.reduce((n, p) => n + p.index.length / 3, 0) > MAX_TRIANGLES) throw new KultureError("unsupported", `"${name}" tiene demasiados triángulos.`)
  return { parts: parts.map((p) => ({ name: p.name || title, ...weld(p.pos, p.index, Uint16Array.from(p.mats, (m) => slot.get(m) ?? used.length), null, null, regions, [...used.map((_, i) => i + 1), 0], [], null, p.fan), matrix: m4.mul(turn, p.matrix) })), materials, notes: [], unit }
}

function readSTL(file: string, up: "y" | "z"): Model {
  const name = basename(file), title = name.replace(/\.\w+$/, ""), pieces = plain().readSTL(file, up === "y", MAX_TRIANGLES)
  if (!pieces.length) throw broken(name, "no tiene ninguna cara válida")
  // Los STL van en milímetros (los de Kulture también)
  return { parts: pieces.map((q) => pieceOf(q.name || title, q.block, [], "mix", true)), materials: [], notes: [], unit: 0.001 }
}

function readPLY(file: string, up: "y" | "z", dot?: number): Model {
  const name = basename(file), title = name.replace(/\.\w+$/, ""), notes: string[] = [], { block, cloud, marks, faces, split } = plain().readPLY(file, up === "y", MAX_TRIANGLES)
  if (!block) {
    if (!cloud) throw broken(name, "no tiene ninguna cara")
    if (!cloud.P.length) throw broken(name, "no tiene ninguna cara ni ningún punto")
    const made = dots(cloud, dot, notes)
    return { parts: [pieceOf(title, made, [], "mix", false)], materials: [plainMaterial("puntos", [1, 1, 1])], notes, unit: 1 }
  }
  const materials: ModelMaterial[] = []
  if (faces && !block.colors) {
    // Con pocos colores, un material de cada; con muchos, pintados en las caras
    const seen = new Map<number, number>()
    for (let f = 0; f < faces.length && seen.size <= 64; f++) if (!seen.has(faces[f])) seen.set(faces[f], seen.size)
    const hex = (c: number): string => `#${c.toString(16).padStart(6, "0")}`
    if (seen.size <= 64) {
      for (const c of seen.keys()) materials.push(plainMaterial(hex(c).slice(1), linear(hex(c))))
      for (let f = 0; f < faces.length; f++) block.FM[f] = seen.get(faces[f])!
      if (seen.size > 1) { block.regions.push(...materials.map((m) => m.name)); for (let f = 0; f < faces.length; f++) block.FR[f] = block.FM[f] + 1 }
    } else {
      const data = new Float32Array(block.FV.length * 4)
      for (let f = 0; f < faces.length; f++) { const c = linear(hex(faces[f])); for (let k = block.FO[f]; k < block.FO[f + 1]; k++) { data.set(c, k * 4); data[k * 4 + 3] = 1 } }
      block.colors = [{ name: "color", data }]
    }
  }
  if (!materials.length && block.colors) materials.push(plainMaterial("color", [1, 1, 1]))
  if (!materials.length) block.FM.fill(0)
  return { parts: [pieceOf(title, block, marks, "mix", split || undefined)], materials, notes, unit: 1 }
}
type Cloud = { P: Float64Array; N: Float32Array | null; color: Float32Array | null }
/** Las líneas de más, una curva cada una, dejan de poderse manejar. */
const FEW = 400
/** Las líneas sueltas: curvas o, si son muchas, una malla de varillas que se añade a `parts`. */
function strung(all: readonly ModelStrands[], parts: ModelPart[], notes: string[], dot: number | undefined): { strands?: ModelStrands[] } {
  const some = all.filter((s) => s.lines.length), n = some.reduce((s, x) => s + x.lines.length, 0)
  if (!n) return {}
  if (n <= FEW) {
    notes.push(`Trae ${n === 1 ? "una línea suelta, que entra como curva" : `${n} líneas sueltas, que entran como curvas`}, sin grosor: mesh.tube { path: { curve } } se lo da.`)
    return { strands: some }
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const { lines } of some) for (const { points } of lines) for (const p of points) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k]))
  const thick = dot ?? Math.max(...hi.map((v, k) => v - lo[k])) / 500
  for (const { name, lines, matrix } of some) parts.push({ ...pieceOf(name, strings().rods(lines, thick), [], "mix", false), matrix })
  notes.push(`Trae ${n} líneas sueltas, demasiadas para una curva de cada: entran como varillas de ${Number(thick.toPrecision(2))} de grosor (\`points\` lo cambia).`)
  return {}
}
const cloudPart = (name: string, c: Cloud, slot: number, dot: number | undefined, notes: string[]): ModelPart => { const block = dots(c, dot, notes); block.FM.fill(slot); return pieceOf(name, block, [], "mix", false) }
/** Una nube de puntos como algo que se ve: cada uno, un cuadrado que mira hacia donde mira el punto o, si no lo dice, una pirámide. */
function dots({ P, N, color }: Cloud, size: number | undefined, notes: string[]): Block {
  const all = P.length / 3, each = N ? 1 : 4, most = Math.floor(MAX_TRIANGLES / 2 / each), step = Math.max(1, Math.ceil(all / most)), n = Math.ceil(all / step)
  if (!(size! > 0)) {
    // A la distancia a la que suele estar el punto más cercano
    const near: number[] = []
    for (let i = 0; i < 48; i++) { const a = Math.floor(((i + 0.5) * all) / 48) * 3; let d = Infinity; for (let v = 0; v < all; v++) { const o = v * 3, x = P[o] - P[a], y = P[o + 1] - P[a + 1], z = P[o + 2] - P[a + 2], q = x * x + y * y + z * z; if (q > 0 && q < d) d = q } if (Number.isFinite(d)) near.push(Math.sqrt(d)) }
    size = (near.sort((a, b) => a - b)[near.length >> 1] ?? 0.01) * 1.3 * Math.sqrt(step)
  }
  notes.push(`${all > 1 ? `Es una nube de ${all} puntos, sin caras: cada uno` : "Trae un punto suelto, que"} es ${N ? "un cuadrado" : "una pirámide"} de ${Number(size!.toPrecision(2))} m${step > 1 ? `, y de cada ${step} se queda uno` : ""}. \`points\` cambia la medida; mesh.remesh hace de ellos una superficie.`)
  const r = size! / 2, V = new Float64Array(n * 12), nf = n * each, FO = new Int32Array(nf + 1), FV = new Int32Array(n * (N ? 4 : 12)), C = color ? new Float32Array(FV.length * 4) : null, TETRA = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]
  for (let i = 0; i < n; i++) {
    const s = i * step * 3, x = P[s], y = P[s + 1], z = P[s + 2], o = i * 12
    if (N) {
      const w = v3.norm([N[s], N[s + 1], N[s + 2]]), u = v3.norm(v3.cross(Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], w)), v = v3.cross(w, u)
      for (let k = 0; k < 4; k++) { const a = (k === 0 || k === 3 ? -r : r), b = k < 2 ? -r : r; for (let c = 0; c < 3; c++) V[o + k * 3 + c] = P[s + c] + u[c] * a + v[c] * b }
      for (let k = 0; k < 4; k++) FV[i * 4 + k] = i * 4 + k
    } else {
      V.set([x - r, y - r, z - r, x + r, y + r, z - r, x - r, y + r, z + r, x + r, y - r, z + r], o)
      for (let k = 0; k < 12; k++) FV[i * 12 + k] = i * 4 + TETRA[k]
    }
    if (C) { const m = FV.length / n; for (let k = 0; k < m; k++) for (let c = 0; c < 4; c++) C[(i * m + k) * 4 + c] = color![i * step * 4 + c] }
  }
  for (let f = 0; f <= nf; f++) FO[f] = f * (N ? 4 : 3)
  return { P: V, FO, FV, FM: new Uint16Array(nf), FR: new Uint16Array(nf), regions: [""], ...(C ? { colors: [{ name: "color", data: C }] } : {}), smooth: 0 }
}
