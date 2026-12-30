// Escribir un GLB (glTF binario): las piezas con su sitio y su eje, sus materiales y sus fotos, los esqueletos, las cámaras, las luces
// y todo lo que se mueve. Lo del tiempo (cada cuánto se mira y qué claves sobran) está en glb-time.ts.

import { lazily } from "../core/lazy.ts"
import { settledOn } from "../core/morph.ts"
import { Gltf } from "./gltf-read.ts"
import { type Box, type Mat4, type Vec3, boxUnion, emptyBox, m4, v3 } from "../math/vec.ts"
import { type TriBuffers, trianglesOf } from "../mesh/mesh.ts"
import { midwaysOf, type Material, type Obj, type State, DEFAULT_MATERIAL, cornersOfSheet, evaluatedMesh, formNormals, isBent, isMorphed, isPosed, neutralMesh, textureMesh, uvOf, morphsThrough, reachOf, restMesh, restTriangles, sceneBox, shownTriangles, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { blinks, isMoving } from "../core/motion.ts"
import { pathsOf } from "../query/curves.ts"
import { hexToRgb } from "../core/schema.ts"
import { LUMENS, type LightDef, lensTangents } from "../core/scene.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { VERSION } from "../core/version.ts"
import { encodePNG } from "../look/png.ts"
import { morphsAt } from "../rig/bind.ts"
import { playPose } from "../rig/play.ts"
import { gatherSoon } from "../side/pool.ts"
import { type Posed, type Quat, type RigDef, evalPose, qconj, qfromAxes, qmul, qrot } from "../rig/rig.ts"
import { colorNames, uvNames } from "../mesh/sheets.ts"
import { triangleCorners } from "../mesh/uv.ts"
import { isTintedOnly, tintedCorners } from "../tex/tinted.ts"
import { srgbToLinear } from "../tex/color.ts"
import { type BakeResult, EXTRA_DEFAULTS, EXTRA_KEYS } from "../tex/types.ts"
import { Z_UP_TO_Y_UP, drawable } from "./files.ts"
import { type Shot, type Source, type Track, shoot } from "./glb-time.ts"
import { writeSafe } from "./safe.ts"

/** Las texturas ya horneadas de un objeto, con su atlas: lo que el exportador incrusta en el GLB. */
export type ExportTexture = { key: string; baked: BakeResult; uv: Float32Array; tangent: Float32Array; /** Por cuánto se multiplica el color de la imagen: las copias que solo cambian de tono la comparten. */ tone?: [number, number, number] }

/**
 * Escribe un GLB (glTF binario). Los objetos de `textures` salen con sus UV, sus tangentes y sus imágenes
 * incrustadas (color, rugosidad/metal, normales y emisión); el resto, con su material liso.
 * Convenios: UV con el origen arriba a la izquierda (las mismas del atlas); mapa de normales con el verde hacia
 * arriba y bitangente = normal × tangente · w, que es lo que dice glTF.
 */
const load = lazily(import.meta.url), pack = load<typeof import("./glb-pack.ts")>("./glb-pack.ts"), entire = load<typeof import("./solid.ts")>("./solid.ts")

export type GlbOptions = {
  /** Solo estos objetos y lo que cuelga de ellos. */
  readonly ids?: readonly string[] | undefined
  readonly textures?: ReadonlyMap<string, ExportTexture>
  /** Con UV aunque no lleve texturas: las del despliegue automático, que son las de la luz guardada (`render { bake }`). */
  readonly uv?: ((o: Obj) => Float32Array) | undefined
  /** Cuántas veces por segundo se mira lo que se mueve. */
  readonly fps?: number | undefined
  /** Con las luces. Sin decirlo no van: casi todo lo que abre un GLB trae las suyas. Una que se pida por su nombre va siempre. */
  readonly lights?: boolean | undefined
  /** La escena en un instante, si no basta con preguntársela a `state`: lo que cambia de malla (unroll.ts). */
  readonly at?: ((t: number) => State) | undefined
  /** En vez de un GLB, lo que salga de contarlo en otro formato. Entonces cada triángulo lleva apuntada su cara. */
  readonly told?: (g: Gltf) => Buffer
  /** Con `told`: las mallas, enteras y sin partir en triángulos (`solid`, en cada malla de `json`), en vez de como las cuenta glTF. */
  readonly solid?: boolean
  /** Otros materiales con que se puede ver lo mismo (KHR_materials_variants): por su nombre, los de cada objeto que cambia y sus imágenes. */
  readonly variants?: ReadonlyMap<string, { readonly materials: ReadonlyMap<string, readonly string[]>; readonly textures: ReadonlyMap<string, ExportTexture> }>
  /** Con las mallas comprimidas: con meshopt (también las animaciones) o con Draco. */
  readonly compress?: false | "meshopt" | "draco" | undefined
}
export type GlbMade = {
  /** `files`: los que van al lado, si es un .gltf. */
  readonly file: string; readonly bytes: number; readonly files?: readonly string[]; readonly objects: number; readonly triangles: number; readonly images: number; readonly skeletons: number; readonly animations: number
  readonly cameras?: number; readonly lights?: number
  /** La animación con toda la escena, si algo se mueve. */
  readonly scene?: { readonly animation: string; readonly seconds: number; readonly fps: number }
  /** Lo que se mueve y este formato no sabe contar. */
  readonly lost: readonly string[]
}

/** Una cámara y una luz miran en glTF hacia su −Z con la Y arriba, y aquí igual, pero con otros ejes para el mundo: lo que hay de unos a otros. */
const SEER: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]

export function exportGLB(state: State, file: string, { ids, textures, fps = 30, lights: lit = false, at: whenAt, told, solid = false, compress = false, variants, uv: laying }: GlbOptions = {}): GlbMade {
  // Sin mallas también vale: un esqueleto con lo que hace, o las cámaras
  const objs = drawable(state, ids, true), frames = drawable(state, ids, true, ["rig"])
  if (!objs.length && !frames.length && !drawable(state, ids, true, lit || ids ? ["camera", "light"] : ["camera"]).length) throw new KultureError("no_effect", "No hay nada visible que exportar: ni mallas, ni esqueletos, ni cámaras.")
  // Con mucho que comprimir harán falta los hilos: que vayan llegando
  if (solid && objs.reduce((n, o) => n + (o.mesh?.FV.length ?? 0), 0) > 3e5) gatherSoon()
  const chunks: Buffer[] = []
  let offset = 0
  const bufferViews: any[] = [], accessors: any[] = [], meshes: any[] = [], nodes: any[] = []
  /** Nodos que cuelgan directamente de la escena (los huesos cuelgan de su esqueleto). */
  const roots: number[] = []
  const skins: any[] = [], animations: any[] = [], cameras: any[] = [], lights: any[] = [], lost: string[] = []
  const images: any[] = [], gltfTextures: any[] = []
  const used = new Set<string>()
  const materialIndex = new Map<string, number>()
  const others = [...(variants?.values() ?? [])]
  if (others.length) used.add("KHR_materials_variants")
  const materials: any[] = []
  const raw = (buf: Buffer, target?: number): number => {
    const pad = (4 - (buf.length % 4)) % 4
    chunks.push(buf, Buffer.alloc(pad))
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) })
    offset += buf.length + pad
    return bufferViews.length - 1
  }
  const push = (arr: Float32Array, type: "VEC2" | "VEC3" | "VEC4", minmax: boolean) => {
    const size = type === "VEC2" ? 2 : type === "VEC3" ? 3 : 4
    const acc: any = { bufferView: raw(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), 34962), componentType: 5126, count: arr.length / size, type }
    if (minmax) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < arr.length; i += 3) for (let k = 0; k < 3; k++) {
        if (arr[i + k] < min[k]) min[k] = arr[i + k]
        if (arr[i + k] > max[k]) max[k] = arr[i + k]
      }
      acc.min = min
      acc.max = max
    }
    accessors.push(acc)
    return accessors.length - 1
  }
  /** Un accesor de cualquier tipo (sin destino: matrices de vínculo y animación). */
  const pushAny = (arr: Float32Array | Uint16Array | Uint32Array, type: string, componentType: number, opts: { target?: number; minmax?: boolean } = {}) => {
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type] ?? 1
    const acc: any = { bufferView: raw(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), opts.target), componentType, count: arr.length / size, type }
    if (opts.minmax) {
      const min = new Array(size).fill(Infinity), max = new Array(size).fill(-Infinity)
      for (let i = 0; i < arr.length; i += size) for (let k = 0; k < size; k++) {
        if (arr[i + k] < min[k]) min[k] = arr[i + k]
        if (arr[i + k] > max[k]) max[k] = arr[i + k]
      }
      acc.min = min
      acc.max = max
    }
    accessors.push(acc)
    return accessors.length - 1
  }

  /** Tres números por vértice, casi todos cero (lo que mueve un gesto): solo se escriben los que no lo son. */
  const pushSparse = (arr: Float32Array, minmax: boolean): number => {
    const count = arr.length / 3, at: number[] = []
    for (let i = 0; i < count; i++) if (arr[i * 3] || arr[i * 3 + 1] || arr[i * 3 + 2]) at.push(i)
    if (at.length > count / 2) return push(arr, "VEC3", minmax)
    const acc: any = { componentType: 5126, count, type: "VEC3" }
    if (minmax) for (const [k, pick] of [["min", Math.min], ["max", Math.max]] as const) acc[k] = [0, 1, 2].map((c) => at.reduce((m, i) => pick(m, arr[i * 3 + c]), 0))
    if (at.length) {
      const values = new Float32Array(at.length * 3), ids = count > 65_535 ? Uint32Array.from(at) : Uint16Array.from(at)
      at.forEach((i, n) => values.set(arr.subarray(i * 3, i * 3 + 3), n * 3))
      const bytes = (a: ArrayBufferView) => raw(Buffer.from(a.buffer, a.byteOffset, a.byteLength))
      acc.sparse = { count: at.length, indices: { bufferView: bytes(ids), componentType: ids instanceof Uint16Array ? 5123 : 5125 }, values: { bufferView: bytes(values) } }
    }
    accessors.push(acc)
    return accessors.length - 1
  }

  // ---------------- piezas: un nodo por objeto, con su sitio, su giro y su eje, colgado del mismo padre que en la escena. Así
  // una puerta sigue girando por su bisagra y mil copias son mil nodos con una sola malla. Sin escalas negativas (hay motores
  // que no las admiten): el espejo se queda en la malla y pasa a lo que cuelga de ella.
  type Place = { node: number; flip: Vec3; /** Los ejes que tiene en espejo aquello de lo que cuelga. */ from: Vec3 }
  /** El sitio de un objeto en los ejes de su nodo. */
  const seat = (o: Obj, d: Vec3): { t: number[]; q: number[]; s: number[] } => {
    const R = m4.rotationEuler(o.r), axis = (k: number): Vec3 => [d[0] * R[k * 4] * d[k], d[1] * R[k * 4 + 1] * d[k], d[2] * R[k * 4 + 2] * d[k]], q = qfromAxes(axis(0), axis(1), axis(2))
    return { t: [d[0] * o.t[0], d[2] * o.t[2], -d[1] * o.t[1]], q: [q[0], q[2], -q[1], q[3]], s: [o.s[0], o.s[2], o.s[1]].map(Math.abs) }
  }
  /** Lo que se esconde o aparece por el camino va a tamaño cero mientras no se ve: es lo que entienden todos los programas. */
  const gone = (o: Obj): boolean => !o.visible && blinks(state.objects.get(o.id)!)
  const trs = ({ t, q, s }: ReturnType<typeof seat>, hidden = false) => ({
    ...(t.some((v) => v) ? { translation: t.map((v) => v + 0) } : {}),
    ...(Math.abs(q[3]) < 1 - 1e-15 ? { rotation: q.map((v) => v + 0) } : {}),
    ...(hidden ? { scale: [0, 0, 0] } : s.some((v) => v !== 1) ? { scale: s } : {}),
  })
  const places = new Map<string, Place>()
  const place = (id: string): Place => {
    const known = places.get(id)
    if (known) return known
    const o = state.objects.get(id)!, up = o.parent && state.objects.has(o.parent) ? place(o.parent) : null, from = up?.flip ?? [1, 1, 1], node = nodes.length
    // Una malla con esqueleto va aparte, sin sitio propio: este nodo solo lleva lo que cuelga de ella
    nodes.push({ name: skinOf(o) ? `${id}.piezas` : id, ...trs(seat(o, from), gone(o)) })
    if (up) (nodes[up.node].children ??= []).push(node)
    else roots.push(node)
    const p: Place = { node, from, flip: o.s.map((v, k) => (v * from[k] < 0 ? -1 : 1)) as Vec3 }
    places.set(id, p)
    return p
  }

  // ---------------- esqueletos: el nodo del esqueleto, como el de cualquier pieza, y debajo un nodo por
  // hueso con la pose actual. La malla vinculada va EN REPOSO con sus huesos y pesos; glTF la deforma con la misma
  // cuenta que Kulture: Σ peso · mundo_hueso · (mundo_hueso_en_reposo)⁻¹ · vértice.
  type Bones = { root: Mat4; skin: number; joints: number[]; /** El sitio de cada hueso con una pose, visto desde su padre. */ local: (rig: RigDef, posed: Posed) => ReturnType<typeof boneTRS>[] }
  const rigNodes = new Map<string, Bones>(), formed: { node: number; o: Obj; forms: string[] }[] = []
  const skinOf = (o: Obj) => (o.skin && o.skin.n === restMesh(o).nv && state.objects.get(o.skin.rig)?.rig ? o.skin : null)
  const deep = objs.filter((o) => skinOf(o)?.full && midwaysOf(o)).map((o) => `"${o.id}"`)
  if (deep.length) lost.push(`${deep.slice(0, 4).join(", ")}${deep.length > 4 ? ` y ${deep.length - 4} más` : ""}: en un GLB los codos, las rodillas y las muñecas se doblan con la mezcla sencilla de huesos y se hunden algo más que aquí. Para verlo ya así, rig.bind { volume: false }.`)
  const rigIds = [...new Set([...objs.map(skinOf).filter((s) => s).map((s) => s!.rig), ...frames.map((o) => o.id)])]
  for (const rid of rigIds) {
    const r = state.objects.get(rid)!
    const rig = r.rig!
    const root = m4.mul(Z_UP_TO_Y_UP, worldMatrix(state, r)), { node: rootNode, flip } = place(rid)
    // Los huesos, con los ejes de ese nodo: Y arriba y, si algo por encima está en espejo, reflejados también
    const turned = m4.mul(Z_UP_TO_Y_UP, m4.scaling(flip)), side = m4.det3(turned) < 0 ? -1 : 1, back = m4.invert(turned)
    const inNode = (b: ReturnType<typeof boneTRS>) => ({ translation: m4.dir(turned, b.translation as Vec3).map((v) => v + 0), rotation: [...m4.dir(turned, b.rotation.slice(0, 3) as Vec3).map((v) => v * side + 0), b.rotation[3]], scale: b.scale })
    const posed = evalPose(rig.bones, rig.pose)
    const joints = rig.bones.map((b, i) => {
      nodes.push({ name: b.source ?? b.name, ...inNode(boneTRS(rig, posed, i)) })
      return nodes.length - 1
    })
    rig.bones.forEach((b, i) => {
      const pi = b.parent === null ? undefined : posed.index.get(b.parent)
      nodes[pi === undefined ? rootNode : joints[pi]].children ??= []
      nodes[pi === undefined ? rootNode : joints[pi]].children.push(joints[i])
    })
    const rest = evalPose(rig.bones, {})
    const ibm = new Float32Array(rig.bones.length * 16)
    rig.bones.forEach((_, i) => ibm.set(m4.invert(m4.mul(m4.mul(root, trsMatrix(rest.head[i], rest.q[i], 1)), back)), i * 16))
    skins.push({ name: rid, joints, skeleton: rootNode, inverseBindMatrices: pushAny(ibm, "MAT4", 5126) })
    rigNodes.set(rid, { root, skin: skins.length - 1, joints, local: (r, p) => r.bones.map((_, i) => inNode(boneTRS(r, p, i))) })
  }

  // Lo que va en el material y no en las imágenes: vidrio y su color, barniz, pelusilla, lámina translúcida… Cada cosa,
  // en su extensión oficial de glTF. La dispersión interior y el reflejo alargado no se exportan: glTF no tiene una
  // ratificada para la primera, y el segundo necesita un marco de tangentes que siga a la veta.
  const extras = (m: Material, out: any, thickness: () => number, glassMap?: number): void => {
    const add = (name: string, value: object) => {
      out.extensions = { ...(out.extensions ?? {}), [`KHR_materials_${name}`]: value }
      used.add(`KHR_materials_${name}`)
    }
    const rgb = (hex: string) => hexToRgb(hex).map(srgbToLinear)
    const glass = m.transmission || glassMap !== undefined
    if (glass || (m.ior ?? 1.5) !== 1.5) add("ior", { ior: m.ior ?? 1.5 })
    if (glass) {
      add("transmission", glassMap === undefined ? { transmissionFactor: m.transmission } : { transmissionFactor: 1, transmissionTexture: { index: glassMap } })
      if (m.attenuationColor) add("volume", { thicknessFactor: thickness(), attenuationDistance: m.attenuationDistance ?? EXTRA_DEFAULTS.attenuationDistance, attenuationColor: rgb(m.attenuationColor) })
    }
    // Con capas que la cambian por zonas, la del material: su grosor no va en ninguna imagen
    if (m.film) add("iridescence", { iridescenceFactor: 1, iridescenceIor: m.filmIor ?? EXTRA_DEFAULTS.filmIor, iridescenceThicknessMinimum: m.film, iridescenceThicknessMaximum: m.film })
    if (glass && m.dispersion) add("dispersion", { dispersion: m.dispersion })
    if (m.coat) add("clearcoat", { clearcoatFactor: m.coat, clearcoatRoughnessFactor: m.coatRoughness ?? EXTRA_DEFAULTS.coatRoughness })
    if (m.sheen) add("sheen", { sheenColorFactor: rgb(m.sheenColor ?? EXTRA_DEFAULTS.sheenColor).map((v) => v * m.sheen!), sheenRoughnessFactor: m.sheenRoughness ?? EXTRA_DEFAULTS.sheenRoughness })
    if (m.specular !== undefined && m.specular !== 1) add("specular", { specularFactor: m.specular })
    if (m.translucency) add("diffuse_transmission", { diffuseTransmissionFactor: m.translucency, diffuseTransmissionColorFactor: rgb(m.color) })
  }
  /** Grosor aproximado de un vidrio con color (para los programas que no lo recorren de verdad): el lado menor de su malla, sin su escala, como pide glTF. */
  const thicknessOf = (o: Obj) => (): number => {
    const b = evaluatedMesh(o).bbox()
    return Math.max(1e-4, Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]))
  }
  /** Los materiales que cambian con el tiempo y en cuáles del archivo han acabado, con sus imágenes si las llevan. */
  const changing = new Map<string, { index: number; baked?: BakeResult }[]>()
  const changes = (m: Material, index: number, baked?: BakeResult): void => {
    if (!isMoving(m)) return
    if (!changing.has(m.id)) changing.set(m.id, [])
    changing.get(m.id)!.push({ index, ...(baked ? { baked } : {}) })
  }
  /** `always`: aunque valga lo que vale por defecto, porque después cambia. */
  const strength = (value: number, out: any, always = false): void => {
    if (!always && Math.abs(value - 1) < 1e-9) return
    out.extensions = { ...(out.extensions ?? {}), KHR_materials_emissive_strength: { emissiveStrength: value } }
    used.add("KHR_materials_emissive_strength")
  }
  /** Material liso (sin imágenes), compartido por todos los objetos que lo usan. */
  const matFor = (id: string | undefined, o: Obj, tint: "clear" | "solid" | null = null): number => {
    // Con los colores en los vértices, el suyo va ya multiplicado en ellos
    const own = id && state.materials.has(id) ? id : "default", key = tint ? `${own}|${tint}` : own
    let i = materialIndex.get(key)
    if (i === undefined) {
      const m = tint ? { ...(state.materials.get(own) ?? DEFAULT_MATERIAL), color: "#ffffff", opacity: 1 } : (state.materials.get(own) ?? DEFAULT_MATERIAL)
      const out: any = {
        name: m.name,
        pbrMetallicRoughness: { baseColorFactor: [...hexToRgb(m.color).map(srgbToLinear), m.opacity], metallicFactor: m.metallic, roughnessFactor: m.roughness },
        ...(m.opacity < 1 || tint === "clear" ? { alphaMode: "BLEND" } : {}),
        doubleSided: true,
      }
      const glows = pathsOf(m).some((k) => k === "emissive" || k === "emissiveStrength")
      if (m.emissiveStrength > 0 || glows) {
        // glTF limita el factor a 1: el color va en el factor y lo que pase de 1, en la extensión de fuerza
        out.emissiveFactor = hexToRgb(m.emissive).map(srgbToLinear)
        strength(m.emissiveStrength, out, glows)
      }
      extras(m, out, thicknessOf(o))
      i = materials.length
      materials.push(out)
      materialIndex.set(key, i)
      changes(m, i)
    }
    return i
  }
  // Imágenes de un objeto con textura: se codifican una vez por clave (dos copias de una pieza comparten imágenes)
  const SAMPLER = { magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }
  const textureSets = new Map<string, Record<string, number>>()
  const texturesOf = (t: ExportTexture): Record<string, number> => {
    let set = textureSets.get(t.key)
    if (set) return set
    set = {}
    const n = t.baked.size * t.baked.size
    for (const [map, data] of Object.entries(t.baked.maps) as [string, Uint8Array][]) {
      let png: Buffer
      if (map === "color" && t.baked.alpha !== "opaque") png = encodePNG(t.baked.size, t.baked.size, data, 4, "photo")
      else {
        const rgb = new Uint8Array(n * 3)
        for (let i = 0; i < n; i++) {
          rgb[i * 3] = data[i * 4]
          rgb[i * 3 + 1] = data[i * 4 + 1]
          rgb[i * 3 + 2] = data[i * 4 + 2]
        }
        png = encodePNG(t.baked.size, t.baked.size, rgb, 3, "photo")
      }
      images.push({ bufferView: raw(png), mimeType: "image/png", name: `${t.key}-${map}` })
      gltfTextures.push({ source: images.length - 1, sampler: 0 })
      set[map] = gltfTextures.length - 1
    }
    textureSets.set(t.key, set)
    return set
  }
  /** Material con las imágenes del objeto. Las ranuras que solo difieren en lo que ya va en la imagen lo comparten. */
  const texturedMat = (o: Obj, slotId: string | undefined, t: ExportTexture): number => {
    const m = (slotId && state.materials.get(slotId)) || DEFAULT_MATERIAL
    const key = `tex|${t.key}|${t.tone?.map((v) => v.toFixed(4)) ?? ""}|${isMoving(m) ? m.id : ""}|${m.transmission ?? 0}|${m.ior ?? 1.5}|${EXTRA_KEYS.map((k) => m[k] ?? "").join("|")}`
    let i = materialIndex.get(key)
    if (i === undefined) {
      const set = texturesOf(t)
      const out: any = {
        name: o.id,
        // Los factores se quedan en 1 (su valor por defecto): todo va en las imágenes, salvo el tono de las copias que comparten una
        pbrMetallicRoughness: { ...(t.tone ? { baseColorFactor: [...t.tone, 1] } : {}), baseColorTexture: { index: set.color }, metallicRoughnessTexture: { index: set.orm } },
        ...(set.normal !== undefined ? { normalTexture: { index: set.normal } } : {}),
        ...(t.baked.alpha === "mask" ? { alphaMode: "MASK", alphaCutoff: 0.5 } : t.baked.alpha === "blend" ? { alphaMode: "BLEND" } : {}),
        doubleSided: true,
      }
      const glows = pathsOf(m).some((k) => k === "emissive" || k === "emissiveStrength")
      if (set.emissive !== undefined && t.baked.maxEmission > 0) {
        out.emissiveTexture = { index: set.emissive }
        out.emissiveFactor = [1, 1, 1]
        strength(t.baked.maxEmission, out, glows)
      } else if (glows) {
        out.emissiveFactor = hexToRgb(m.emissive).map(srgbToLinear)
        strength(m.emissiveStrength, out, true)
      }
      extras(m, out, thicknessOf(o), t.baked.glass ? set.orm : undefined)
      i = materials.length
      materials.push(out)
      materialIndex.set(key, i)
      changes(m, i, t.baked)
    }
    return i
  }
  /** Las esquinas de unos triángulos sin las que se repiten: cuáles hacen falta (triángulo · 3 + esquina) y qué trío de ellas es cada triángulo. */
  const weld = (tri: TriBuffers, list: number[], tex: { readonly uv: Float32Array; readonly tangent?: Float32Array } | undefined, mirrored: boolean, more: readonly { data: Float32Array; wide: number }[] = [], back: Uint32Array | null = null): { corners: number[]; index: Uint16Array | Uint32Array } => {
    const first = new Map<number, number>(), next: number[] = [], corners: number[] = [], index = new Uint32Array(list.length * 3), N = tri.normals
    const alike = (a: number, b: number): boolean => {
      for (let k = 0; k < 3; k++) if (Math.abs(N[a * 3 + k] - N[b * 3 + k]) > 1e-4 || (tex?.tangent && Math.abs(tex.tangent[a * 3 + k] - tex.tangent[b * 3 + k]) > 1e-3)) return false
      for (const { data, wide } of more) for (let p = back![a] * wide, q = back![b] * wide, i = 0; i < wide; i++) if (Math.abs(data[p + i] - data[q + i]) > 1e-5) return false
      return !tex || (Math.abs(tex.uv[a * 2] - tex.uv[b * 2]) < 1e-6 && Math.abs(tex.uv[a * 2 + 1] - tex.uv[b * 2 + 1]) < 1e-6)
    }
    let n = 0
    for (const t of list)
      for (let c = 0; c < 3; c++) {
        // En espejo se invierte el orden de las esquinas para que la cara siga mirando hacia fuera
        const corner = t * 3 + (mirrored ? 2 - c : c), v = tri.triVert[corner]
        let i = first.get(v) ?? -1
        while (i >= 0 && !alike(corners[i], corner)) i = next[i]
        if (i < 0) {
          i = corners.length
          corners.push(corner)
          next.push(first.get(v) ?? -1)
          first.set(v, i)
        }
        index[n++] = i
      }
    return { corners, index: corners.length <= 65_535 ? Uint16Array.from(index) : index }
  }

  let triangles = 0
  const sameMesh = new Map<string, number>(), numbers = new Map<object, number>()
  const number = (x: object): number => numbers.get(x) ?? (numbers.set(x, numbers.size), numbers.size - 1)
  for (const o of objs) {
    // Vinculada a un esqueleto: la malla en reposo, en el espacio de la raíz del esqueleto (la deforman los huesos)
    const sk = skinOf(o), at = sk ? null : place(o.id), flip = at?.flip ?? [1, 1, 1]
    // Con formas clave va la neutra, y cada forma como un objetivo suyo con su nombre y su peso
    const through = morphsThrough(o), forms = through ? Object.entries(through.keys).filter(([, m]) => m.at.length) : []
    // Una malla entera solo necesita sus triángulos si lleva un atlas o si no mira hacia donde dicen sus caras
    const turned = solid && !forms.length && (isMorphed(o) || (!sk && isPosed(o))), whole = solid && !turned ? (forms.length ? through!.mesh : sk ? restMesh(o) : evaluatedMesh(o)) : null, tri = whole && !textures?.has(o.id) ? null : forms.length ? trianglesOf(through!.mesh, o.smooth) : sk ? restTriangles(o) : shownTriangles(o)
    const world = sk ? m4.mul(rigNodes.get(sk.rig)!.root, sk.bind as Mat4) : m4.mul(Z_UP_TO_Y_UP, m4.scaling(flip))
    // Las normales no se transforman como los puntos: con escala desigual se torcerían
    const nmat = m4.normalMatrix(world)
    const mirrored = m4.det3(world) < 0
    const nt = tri ? tri.triFace.length : whole!.FV.length - 2 * whole!.nf, slotOf = tri ? tri.triMaterial : whole!.FM
    const drawn = textures?.get(o.id), kin = others.map((x) => x.textures.get(o.id)).filter((t) => t), tex = drawn ?? kin[0], laid = tex || solid ? null : layout(o, tri!) ?? laying?.(o) ?? null, worn = solid && !tex ? uvOf(o) : null
    triangles += nt
    // Lo que lleva pintado: el color de sus vértices, si con eso está dicho todo su aspecto, y los juegos de UV de más
    const tint = !tex && isTintedOnly(state, o) ? tintedCorners(state, o) : null, sheets = !solid && o.sheets ? uvNames(o.sheets).map((name) => ({ name, ...cornersOfSheet(o, name)! })) : [],
      // Los colores que no son los que se ven, con un nombre propio: en COLOR_0 multiplicarían al material
      inks = !solid && o.sheets ? colorNames(o.sheets).filter((_, i) => i || !tint).map((name, i) => ({ name, as: `_COLOR_${i}`, ...cornersOfSheet(o, name)! })) : [], clear = tint?.some((v, i) => i % 4 === 3 && v < 0.999) ? "clear" : tint ? "solid" : null
    const more = solid ? [] : [...(tint ? [{ data: tint, wide: 4 }] : []), ...sheets, ...inks], back = more.length ? triangleCorners(evaluatedMesh(o), tri!) : null
    // Un grupo de triángulos por ranura de material
    const bySlot = new Map<number, number[]>()
    // Aquí solo hace falta saber cuáles hay
    if (solid) for (let t = 0, was = -1; t < slotOf.length; t++) {
      if (slotOf[t] === was) continue
      was = slotOf[t]
      if (!bySlot.has(was)) bySlot.set(was, [])
    }
    else for (let t = 0; t < nt; t++) {
      const l = bySlot.get(slotOf[t])
      if (l) l.push(t)
      else bySlot.set(slotOf[t], [t])
    }
    const painted = [...bySlot.keys()].map((slot) => (drawn ? texturedMat(o, o.materials[slot] ?? o.materials[0], drawn) : matFor(o.materials[slot] ?? o.materials[0], o, clear)))
    // Con qué otros se puede ver cada grupo, y en qué variantes
    const looks = [...bySlot.keys()].map((slot, k) => {
      const by = new Map<number, number[]>()
      others.forEach(({ materials: M, textures: T }, n) => { const own = M.get(o.id), t = T.get(o.id), id = own?.[slot] ?? own?.[0], m = !own ? painted[k] : t ? texturedMat({ ...o, materials: [...own] }, id, t) : matFor(id, o); by.set(m, [...(by.get(m) ?? []), n]) })
      return others.length && [...by.keys()].some((m) => m !== painted[k]) ? [...by].map(([material, variants]) => ({ material, variants })) : null
    })
    // Una copia con lo mismo encima usa la malla que ya está escrita
    const key = `${number(tri ?? whole!)}|${tri ? "" : o.smooth}|${flip}|${painted}|${others.length ? JSON.stringify(looks) : ""}|${tex ? `${number(tex.uv)}|${number(tex.tangent)}` : laid || worn ? number(o.uv?.data ?? laid!) : ""}${Object.values(o.sheets?.of ?? {}).map((s) => `|${number(s.data)}`).join("")}${forms.length ? `|${number(o.morphs!.keys)}${JSON.stringify(o.morphs!.on)}` : ""}`, twin = at ? sameMesh.get(key) : undefined
    if (forms.length) formed.push({ node: at?.node ?? -1, o, forms: forms.map(([k]) => k) })
    if (at && twin !== undefined) {
      nodes[at.node].mesh = twin
      continue
    }
    /** La última malla escrita, en el nodo del objeto; la que lleva esqueleto, en uno suyo. */
    const hang = (): void => {
      if (at) {
        nodes[at.node].mesh = meshes.length - 1
        sameMesh.set(key, meshes.length - 1)
      } else {
        nodes.push({ name: o.id, mesh: meshes.length - 1, skin: rigNodes.get(sk!.rig)!.skin })
        roots.push(nodes.length - 1)
        if (forms.length) formed[formed.length - 1].node = nodes.length - 1
      }
    }
    if (solid) {
      const mesh = whole ?? (sk ? restMesh(o) : evaluatedMesh(o))
      meshes.push({ name: o.id, solid: entire().solidOf({
        mesh, smooth: o.smooth, ...(tri ? { tri, posed: turned } : {}), world, atlas: tex && { uv: tex.uv, ...(tex.baked.maps.normal ? { tangent: tex.tangent } : {}) }, uv: worn?.length === mesh.FV.length * 2 ? [{ name: "UVMap", data: worn }] : [], ...(o.sheets ? { colors: colorNames(o.sheets).map((name, i) => ({ name, data: tint && !i ? tint : cornersOfSheet(o, name)!.data })), more: uvNames(o.sheets).map((name) => ({ name, data: cornersOfSheet(o, name)!.data })) } : {}),
        slots: Array.from({ length: Math.max(1, o.materials.length) }, (_, i) => { const k = [...bySlot.keys()].indexOf(i); return k < 0 ? painted[0] : painted[k] }), pull: sk && { idx: sk.idx, w: sk.w }, moves: forms.map(([name, m]) => ({ name, at: m.at, d: m.d })),
      }), ...(forms.length ? { weights: forms.map(([k]) => settledOn(o.morphs!)[k] ?? 0), extras: { targetNames: forms.map(([k]) => k) } } : {}) })
      hang()
      continue
    }
    const primitives: any[] = []
    let which = 0
    const moves = forms.map(([name, m]) => {
      const d = new Float32Array(through!.mesh.nv * 3)
      m.at.forEach((v, i) => d.set(m4.dir(world, [m.d[i * 3], m.d[i * 3 + 1], m.d[i * 3 + 2]]), v * 3))
      return { d, normals: formNormals(o, name) }
    })
    if (!tri) continue
    for (const list of bySlot.values()) {
      const { corners, index } = weld(tri, list, tex ?? (laid ? { uv: laid } : undefined), mirrored, more, back), count = corners.length
      const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3)
      // Las tangentes solo hacen falta para leer el relieve
      const uv = tex || laid ? new Float32Array(count * 2) : null, tan = [drawn, ...kin].some((t) => t?.baked.maps.normal) ? new Float32Array(count * 4) : null
      const jo = sk ? new Uint16Array(count * 4) : null, we = sk ? new Float32Array(count * 4) : null
      corners.forEach((corner, i) => {
        const src = corner * 3
        if (sk && jo && we) {
          const v = tri.triVert[corner]
          let sum = 0
          for (let j = 0; j < 4; j++) {
            // Un hueso que no pesa se escribe como 0, como pide glTF
            jo[i * 4 + j] = sk.w[v * 4 + j] > 0 ? sk.idx[v * 4 + j] : 0
            we[i * 4 + j] = sk.w[v * 4 + j]
            sum += sk.w[v * 4 + j]
          }
          // glTF exige pesos que sumen 1
          if (sum > 0) for (let j = 0; j < 4; j++) we[i * 4 + j] /= sum
          else we[i * 4] = 1
        }
        const p = m4.point(world, [tri.positions[src], tri.positions[src + 1], tri.positions[src + 2]])
        const n = m4.dir(nmat, [tri.normals[src], tri.normals[src + 1], tri.normals[src + 2]])
        const l = Math.hypot(n[0], n[1], n[2]) || 1
        n[0] /= l
        n[1] /= l
        n[2] /= l
        pos.set(p, i * 3)
        nor.set(n, i * 3)
        if (uv) {
          const from = tex?.uv ?? laid!
          uv[i * 2] = from[corner * 2]
          uv[i * 2 + 1] = from[corner * 2 + 1]
        }
        if (tex && tan) {
          // La tangente sí va con la matriz de los puntos; después se endereza contra la normal
          const g = m4.dir(world, [tex.tangent[src], tex.tangent[src + 1], tex.tangent[src + 2]])
          const d = g[0] * n[0] + g[1] * n[1] + g[2] * n[2]
          g[0] -= d * n[0]
          g[1] -= d * n[1]
          g[2] -= d * n[2]
          const gl = Math.hypot(g[0], g[1], g[2]) || 1
          // w: el lado de la bitangente; una matriz reflejada lo cambia
          tan.set([g[0] / gl, g[1] / gl, g[2] / gl, mirrored ? -1 : 1], i * 4)
        }
      })
      const attributes: any = { POSITION: push(pos, "VEC3", true), NORMAL: push(nor, "VEC3", false) }
      if (uv) attributes.TEXCOORD_0 = push(uv, "VEC2", false)
      if (tan) attributes.TANGENT = push(tan, "VEC4", false)
      if (tint) {
        const c = new Uint16Array(count * 4)
        corners.forEach((corner, i) => { const s = back![corner] * 4; for (let k = 0; k < 4; k++) c[i * 4 + k] = Math.round(Math.max(0, Math.min(1, tint[s + k])) * 65535) })
        attributes.COLOR_0 = pushAny(c, "VEC4", 5123, { target: 34962 })
        accessors[attributes.COLOR_0].normalized = true
      }
      sheets.forEach(({ data }, n) => {
        const c = new Float32Array(count * 2)
        corners.forEach((corner, i) => { const s = back![corner] * 2; c[i * 2] = data[s]; c[i * 2 + 1] = 1 - data[s + 1] })
        attributes[`TEXCOORD_${n + (uv ? 1 : 0)}`] = push(c, "VEC2", false)
      })
      for (const { as, data } of inks) {
        const c = new Float32Array(count * 4)
        corners.forEach((corner, i) => c.set(data.subarray(back![corner] * 4, back![corner] * 4 + 4), i * 4))
        attributes[as] = push(c, "VEC4", false)
      }
      if (jo && we) {
        attributes.JOINTS_0 = pushAny(jo, "VEC4", 5123, { target: 34962 })
        attributes.WEIGHTS_0 = pushAny(we, "VEC4", 5126, { target: 34962 })
      }
      const targets = moves.map(({ d, normals }) => {
        const dp = new Float32Array(count * 3), dn = new Float32Array(count * 3)
        corners.forEach((corner, i) => {
          const v = tri.triVert[corner] * 3, c = corner * 3
          dp.set(d.subarray(v, v + 3), i * 3)
          if (!normals || [0, 1, 2].every((k) => Math.abs(normals[c + k] - tri.normals[c + k]) < 1e-5)) return
          const n = v3.norm(m4.dir(nmat, [normals[c], normals[c + 1], normals[c + 2]]))
          for (let k = 0; k < 3; k++) dn[i * 3 + k] = n[k] - nor[i * 3 + k]
        })
        return { POSITION: pushSparse(dp, true), NORMAL: pushSparse(dn, false) }
      })
      primitives.push({ attributes, ...(targets.length ? { targets } : {}), indices: pushAny(index, "SCALAR", index instanceof Uint16Array ? 5123 : 5125, { target: 34963 }), material: painted[which], ...(looks[which++] ? { extensions: { KHR_materials_variants: { mappings: looks[which - 1] } } } : {}), mode: 4, ...(told ? { extras: { kultureFaces: pushAny(Uint32Array.from(list, (t) => tri.triFace[t]), "SCALAR", 5125) } } : {}) })
    }
    const said = { ...(forms.length ? { targetNames: forms.map(([k]) => k) } : {}), ...(more.length ? { kulture: { ...(tint ? { colors: [colorNames(o.sheets)[0]] } : {}), uv: [...(tex || laid ? ["UVMap"] : []), ...sheets.map((s) => s.name)], ...(inks.length ? { inks: Object.fromEntries(inks.map((s) => [s.as, s.name])) } : {}) } } : {}) }
    meshes.push({ name: o.id, primitives, ...(forms.length ? { weights: forms.map(([k]) => settledOn(o.morphs!)[k] ?? 0) } : {}), ...(Object.keys(said).length ? { extras: said } : {}) })
    hang()
  }

  // ---------------- cámaras y luces: un nodo con su nombre, girado a los ejes de glTF. Si algo cuelga de ella, la cámara va en un hijo.
  const wanted = drawable(state, ids, true, ["camera", "light"]).filter((o) => o.kind === "camera" || lit || ids?.some((id) => id === o.id || id === o.name)), first = state.scene.camera
  const box = objs.length ? sceneBox(state, objs.map((o) => o.id)) : around(state, frames), far = Math.max(1000, 20 * v3.dist(box.min, box.max)), seers: { o: Obj; node: number; from: Vec3; apart: boolean }[] = []
  const lens = (o: Obj): { yfov: number } | { xmag: number; ymag: number } => {
    const { lens: mm, ortho } = o.camera!, { aspect } = state.scene
    if (ortho) return aspect >= 1 ? { xmag: ortho / 2, ymag: ortho / 2 / aspect } : { xmag: (ortho / 2) * aspect, ymag: ortho / 2 }
    return { yfov: 2 * Math.atan(lensTangents(mm, aspect).tanY) }
  }
  // La de la escena, la primera: es la que se abre
  for (const o of wanted.sort((a, b) => Number(b.id === first) - Number(a.id === first))) {
    const holds = places.get(o.id), up = o.parent && state.objects.has(o.parent) ? place(o.parent) : null, from = up?.flip ?? [1, 1, 1], node = nodes.length, look: any = {}
    if (o.camera) {
      const l = lens(o)
      cameras.push("yfov" in l ? { name: o.id, type: "perspective", perspective: { ...l, aspectRatio: state.scene.aspect, znear: 0.01, zfar: far } } : { name: o.id, type: "orthographic", orthographic: { ...l, znear: 0.01, zfar: far } })
      look.camera = cameras.length - 1
    } else {
      lights.push(lamp(o.id, o.light!))
      look.extensions = { KHR_lights_punctual: { light: lights.length - 1 } }
      used.add("KHR_lights_punctual")
    }
    seers.push({ o, node, from, apart: !!holds })
    if (holds) {
      nodes.push({ name: `${o.id}.mira`, rotation: SEER, ...look })
      ;(nodes[holds.node].children ??= []).push(node)
      continue
    }
    const at = seat(o, from)
    nodes.push({ name: o.id, ...trs({ ...at, q: qmul(at.q as Quat, SEER) }, gone(o)), ...look })
    if (up) (nodes[up.node].children ??= []).push(node)
    else roots.push(node)
  }

  // ---------------- lo que se mueve: primero la escena entera, como se ve aquí, y después cada animación suelta de cada esqueleto
  const write = (name: string, shots: readonly Shot[]): void => {
    if (!shots.length) return
    const inputs = new Map<string, number>()
    const samplers = shots.map(({ track, times, values }) => {
      const key = times.join()
      if (!inputs.has(key)) inputs.set(key, pushAny(times, "SCALAR", 5126, { minmax: true }))
      if (track.target.extensions) used.add("KHR_animation_pointer")
      return { input: inputs.get(key)!, output: pushAny(values, track.type, 5126), interpolation: track.how === "step" ? "STEP" : "LINEAR" }
    })
    animations.push({ name, samplers, channels: shots.map(({ track }, sampler) => ({ sampler, target: track.target })) })
  }
  const small = 1e-5 * Math.max(0.05, v3.dist(box.min, box.max))
  /** Dónde está, cómo está girado y lo que mide un nodo. */
  const seated = (node: number, still: { translation?: number[]; rotation?: number[]; scale?: number[] }, how: "line" | "step" = "line"): Track[] => [
    { target: { node, path: "translation" }, type: "VEC3", size: 3, how: "line", tol: small, still: still.translation ?? [0, 0, 0] },
    { target: { node, path: "rotation" }, type: "VEC4", size: 4, how: "turn", tol: 1e-4, still: still.rotation ?? [0, 0, 0, 1] },
    { target: { node, path: "scale" }, type: "VEC3", size: 3, how, tol: 1e-5, still: still.scale ?? [1, 1, 1] },
  ]
  const boned = (rid: string): { tracks: Track[]; read: (rig: RigDef, pose: RigDef["pose"]) => number[] } => {
    const { joints, local } = rigNodes.get(rid)!
    return { tracks: joints.flatMap((j) => seated(j, nodes[j])), read: (rig, pose) => local(rig, evalPose(rig.bones, pose)).flatMap((x) => [...x.translation, ...x.rotation, ...x.scale]) }
  }
  const faced = ({ node, o, forms }: (typeof formed)[number]): Track => ({ target: { node, path: "weights" }, type: "SCALAR", size: forms.length, how: "line", tol: 1e-4, still: forms.map((k) => o.morphs!.on[k] ?? 0) })
  const pointer = (to: string): Track["target"] => ({ path: "pointer", extensions: { KHR_animation_pointer: { pointer: to } } })
  const rgb = (hex: string): number[] => hexToRgb(hex).map(srgbToLinear)

  let scene: GlbMade["scene"]
  const seconds = timeLength(state)
  // Un esqueleto al que nadie manda nada y con una sola animación no es una escena: esa animación ya va suelta
  if (seconds > 0 && ([...places.keys(), ...seers.map((s) => s.o.id), ...objs.map((o) => o.id)].some((id) => state.objects.get(id)!.motion) || changing.size)) {
    const sources: Source<State>[] = []
    for (const [id, { node, from }] of places) {
      const hides = blinks(state.objects.get(id)!)
      sources.push({ tracks: seated(node, nodes[node], hides ? "step" : "line"), read: (s) => { const o = s.objects.get(id)!, at = seat(o, from); return [...at.t, ...at.q, ...(hides && !o.visible ? [0, 0, 0] : at.s)] } })
    }
    for (const rid of rigIds) {
      const { tracks, read } = boned(rid)
      sources.push({ tracks, read: (s) => { const { rig } = s.objects.get(rid)!; return read(rig!, rig!.pose) } })
    }
    for (const f of formed) sources.push({ tracks: [faced(f)], read: (s) => { const m = s.objects.get(f.o.id)!.morphs, on = m ? settledOn(m) : {}; return f.forms.map((k) => on[k] ?? 0) } })
    for (const { o, node, from, apart } of seers) {
      if (!apart) sources.push({ tracks: seated(node, nodes[node]), read: (s) => { const x = s.objects.get(o.id)!, at = seat(x, from); return [...at.t, ...qmul(at.q as Quat, SEER), ...(blinks(o) && !x.visible ? [0, 0, 0] : at.s)] } })
      if (o.camera) {
        const l = lens(o), flat = "xmag" in l, still = flat ? [l.xmag, l.ymag] : [l.yfov], to = `/cameras/${nodes[node].camera}/${flat ? "orthographic" : "perspective"}/`
        sources.push({
          tracks: still.map((v, i) => ({ target: pointer(to + (flat ? ["xmag", "ymag"][i] : "yfov")), type: "SCALAR" as const, size: 1, how: "line" as const, tol: 1e-5 * v, still: [v] })),
          read: (s) => { const n = lens(s.objects.get(o.id)!); return "xmag" in n && flat ? [n.xmag, n.ymag] : "yfov" in n && !flat ? [n.yfov] : still },
        })
        continue
      }
      const n = nodes[node].extensions.KHR_lights_punctual.light, was = lights[n], to = `/extensions/KHR_lights_punctual/lights/${n}/`
      sources.push({
        tracks: [{ target: pointer(`${to}intensity`), type: "SCALAR", size: 1, how: "line", tol: 1e-4 * Math.max(1e-3, was.intensity), still: [was.intensity] }, { target: pointer(`${to}color`), type: "VEC3", size: 3, how: "line", tol: 1e-3, still: was.color }],
        read: (s) => { const x = s.objects.get(o.id)!, l = lamp(o.id, x.light!); return [blinks(o) && !x.visible ? 0 : l.intensity, ...l.color] },
      })
    }
    for (const [id, uses] of changing) {
      const m = state.materials.get(id)!
      for (const { index, baked } of uses) {
        const out = materials[index], to = `/materials/${index}/`, glow = out.extensions?.KHR_materials_emissive_strength, sure = baked && out.emissiveTexture
        const one = (path: string, type: Track["type"], still: readonly number[], read: (x: Material) => readonly number[], tol = 1e-3): Source<State> => ({ tracks: [{ target: pointer(to + path), type, size: still.length, how: "line", tol, still }], read: (s) => read(s.materials.get(id)!) })
        // Con la luz pintada en una imagen, lo que cambia es cuánta de ella sale
        if (glow) sources.push(one("extensions/KHR_materials_emissive_strength/emissiveStrength", "SCALAR", [glow.emissiveStrength], (x) => [sure ? (baked.maxEmission * x.emissiveStrength) / (m.emissiveStrength || 1) : x.emissiveStrength]), ...(sure ? [] : [one("emissiveFactor", "VEC3", out.emissiveFactor, (x) => rgb(x.emissive))]))
        if (baked) {
          if (pathsOf(m).some((k) => !k.startsWith("emissive"))) lost.push(`El material "${id}" cambia con el tiempo y va en imágenes: en el archivo se queda como está ahora, menos la luz que emite.`)
          continue
        }
        const p = out.pbrMetallicRoughness
        sources.push(one("pbrMetallicRoughness/baseColorFactor", "VEC4", p.baseColorFactor, (x) => [...rgb(x.color), x.opacity]), one("pbrMetallicRoughness/metallicFactor", "SCALAR", [p.metallicFactor], (x) => [x.metallic]), one("pbrMetallicRoughness/roughnessFactor", "SCALAR", [p.roughnessFactor], (x) => [x.roughness]))
      }
    }
    for (const o of objs) if (o.morphs?.take) lost.push(`"${o.id}" es una tela en marcha (cloth.simulate con moving) y un GLB no sabe pasarla fotograma a fotograma: va quieta, como al empezar.`)
    for (const o of objs) if (skinOf(o) && blinks(o)) lost.push(`"${o.id}" se esconde o aparece a mitad de la escena, pero la dobla un esqueleto y en un GLB eso se ve siempre. Escóndelo con él ("${o.skin!.rig}") o expórtalo aparte.`)
    const made = shoot(whenAt ?? ((t: number) => stateAtTime(state, t)), seconds, fps, sources)
    let name = "escena"
    while (rigIds.some((rid) => state.objects.get(rid)!.rig!.clips[name])) name += "'"
    write(name, made.shots)
    if (made.shots.length) scene = { animation: name, seconds: Math.round(seconds * 1000) / 1000, fps: made.fps }
    // Lo que en algún momento deja pasar la luz se avisa desde el principio
    for (const { track, values } of made.shots) if (track.type === "VEC4" && track.target.extensions && values.some((v, i) => i % 4 === 3 && v < 1)) materials[Number(/materials\/(\d+)/.exec(JSON.stringify(track.target))![1])].alphaMode = "BLEND"
  }
  for (const rid of rigIds) {
    const o = state.objects.get(rid)!, rig = o.rig!, { tracks, read } = boned(rid), faces = formed.filter((f) => skinOf(f.o)?.rig === rid)
    for (const [name, clip] of Object.entries(rig.clips)) {
      // Las que se hizo una orden para su apaño ya van en la escena
      if (!clip.keys.length || (clip.spare && scene)) continue
      const { shots } = shoot<{ pose: RigDef["pose"]; t: number }>((t) => ({ pose: playPose(rig, clip, t), t }), clip.duration, fps, [
        { tracks, read: (x) => read(rig, x.pose) },
        ...faces.map((f): Source<{ t: number }> => ({ tracks: [faced(f)], read: ({ t }) => { const on = settledOn(morphsAt(f.o.morphs!, f.o.id, rig, clip, t)); return f.forms.map((k) => on[k] ?? 0) } })),
      ])
      write(rigIds.length > 1 ? `${rid}|${name}` : name, shots)
    }
  }

  const gltf = {
    asset: { version: "2.0", generator: `Kulture ${VERSION}` },
    scene: 0,
    scenes: [{ nodes: roots }],
    nodes, meshes, materials, accessors, bufferViews,
    ...(skins.length ? { skins } : {}),
    ...(cameras.length ? { cameras } : {}),
    ...(lights.length || others.length ? { extensions: { ...(lights.length ? { KHR_lights_punctual: { lights } } : {}), ...(others.length ? { KHR_materials_variants: { variants: [...variants!.keys()].map((name) => ({ name })) } } : {}) } } : {}),
    ...(animations.length ? { animations } : {}),
    ...(images.length ? { images, textures: gltfTextures, samplers: [SAMPLER] } : {}),
    ...(used.size ? { extensionsUsed: [...used].sort() } : {}),
    buffers: [{ byteLength: offset }],
  }
  const whole = { gltf: gltf as object, bin: Buffer.concat(chunks) }
  let bytes = 0, files: string[] = []
  if (told) {
    const out = told(new Gltf(gltf, whole.bin))
    bytes = out.length
    writeSafe(file, out)
  } else {
    const ready = compress === "draco" ? pack().dracoed(whole.gltf, whole.bin) : compress ? pack().squashed(whole.gltf, whole.bin) : whole
    if (/\.gltf$/i.test(file)) ({ bytes, files } = pack().writeParts(file, ready.gltf, ready.bin))
    else {
      const out = glbOf(ready.gltf, ready.bin)
      bytes = out.length
      writeSafe(file, out)
    }
  }
  return {
    file, bytes, ...(files.length ? { files } : {}), objects: objs.length, triangles, images: images.length, skeletons: skins.length, animations: animations.length,
    ...(cameras.length ? { cameras: cameras.length } : {}), ...(lights.length ? { lights: lights.length } : {}), ...(scene ? { scene } : {}), lost,
  }
}

/** Lo que ocupa algo sin mallas: los huesos de sus esqueletos o, si no hay ninguno, un metro. */
function around(state: State, rigs: readonly Obj[]): Box {
  const box = rigs.reduce((all, o) => boxUnion(all, reachOf(o.rig!.bones.flatMap((b) => [...b.head, ...b.tail]), worldMatrix(state, o))), emptyBox())
  return box.min[0] <= box.max[0] ? box : { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] }
}

/** Un GLB: su cabecera, el índice y los datos. */
export function glbOf(gltf: object, bin: Buffer): Buffer {
  let json = Buffer.from(JSON.stringify(gltf), "utf8")
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8)
  const jh = Buffer.alloc(8)
  jh.writeUInt32LE(json.length, 0)
  jh.writeUInt32LE(0x4e4f534a, 4)
  const bh = Buffer.alloc(8)
  bh.writeUInt32LE(bin.length, 0)
  bh.writeUInt32LE(0x004e4942, 4)
  return Buffer.concat([header, jh, json, bh, bin])
}

/** Las UV que lleva puestas un objeto sin texturas, por esquina de triángulo y con la v hacia abajo, como en glTF. Quien lo abra las tendrá. */
function layout(o: Obj, tri: TriBuffers): Float32Array | null {
  const uv = uvOf(o), mesh = isBent(o) ? textureMesh(o) : neutralMesh(o)
  if (!uv || uv.length !== mesh.FV.length * 2 || tri.triFace.some((f) => f >= mesh.nf)) return null
  const corner = triangleCorners(mesh, tri), out = new Float32Array(corner.length * 2)
  corner.forEach((c, i) => { out[i * 2] = uv[c * 2]; out[i * 2 + 1] = 1 - uv[c * 2 + 1] })
  return out
}

/**
 * Una luz de Kulture como la cuenta glTF, que solo sabe de puntos, focos y soles. Un panel va como un foco muy abierto que da lo
 * mismo de frente; lo que mide y lo que se difumina su sombra van en `extras`, para quien lo entienda.
 */
function lamp(id: string, l: LightDef): any {
  const name = id, color = hexToRgb(l.color).map(srgbToLinear), extras = { kulture: { type: l.type, power: l.power, radius: l.radius, angle: l.angle, blend: l.blend, size: l.size, shadow: l.shadow } }
  if (l.type === "sun") return { name, type: "directional", color, intensity: l.power * LUMENS, extras }
  if (l.type === "area") return { name, type: "spot", color, intensity: (l.power / Math.PI) * LUMENS, spot: { innerConeAngle: 0, outerConeAngle: Math.PI / 2 }, extras }
  const intensity = (l.power / (4 * Math.PI)) * LUMENS, outer = Math.min(Math.PI / 2, (l.angle * Math.PI) / 360)
  return l.type === "spot" ? { name, type: "spot", color, intensity, spot: { innerConeAngle: Math.min(outer - 1e-6, outer * (1 - l.blend)), outerConeAngle: outer }, extras } : { name, type: "point", color, intensity, extras }
}

/** Matriz de traslación · giro · escala uniforme (por columnas). */
function trsMatrix(t: readonly number[], q: Quat, s: number): Mat4 {
  const x = qrot(q, [s, 0, 0]), y = qrot(q, [0, s, 0]), z = qrot(q, [0, 0, s])
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, t[0], t[1], t[2], 1]
}

/** Un hueso como nodo de glTF: su marco (cabeza, orientación, escala) relativo al de su padre. */
function boneTRS(rig: RigDef, posed: Posed, i: number): { translation: number[]; rotation: number[]; scale: number[] } {
  const b = rig.bones[i]
  const pi = b.parent === null ? undefined : posed.index.get(b.parent)
  if (pi === undefined) return { translation: [...posed.head[i]], rotation: [...posed.q[i]], scale: [posed.scale[i], posed.scale[i], posed.scale[i]] }
  const s = posed.scale[pi] || 1, unit = (q: Quat): number[] => {
    const l = Math.hypot(...q) || 1
    return q.map((v) => Math.min(1, Math.max(-1, v / l)))
  }
  const d = qrot(qconj(posed.q[pi]), [posed.head[i][0] - posed.head[pi][0], posed.head[i][1] - posed.head[pi][1], posed.head[i][2] - posed.head[pi][2]])
  const k = posed.scale[i] / s
  return { translation: [d[0] / s, d[1] / s, d[2] / s], rotation: unit(qmul(qconj(posed.q[pi]), posed.q[i])), scale: [k, k, k] }
}

