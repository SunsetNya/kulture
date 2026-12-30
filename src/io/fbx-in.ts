// Un FBX, contado como glTF. Kulture ya sabe meter un glTF en la escena con sus esqueletos, animaciones, gestos, cámaras y luces: aquí solo se
// traduce. Lo raro de FBX (giros en el orden que quiera, antes y después, pivotes, centímetros, ejes a elegir) se resuelve al traducir.

import { basename } from "node:path"
import { type Mat4, type Vec3, DEG, m4, v3 } from "../math/vec.ts"
import { type Quat, QI, qaxis, qconj, qmul, qnorm, qrot, qslerp } from "../rig/rig.ts"
import { list as roomy } from "../core/shared.ts"
import { type Block, NONE, grouped } from "./block.ts"
import { Glb } from "./glb-make.ts"
import { type Node, type Value, Later, openLists, parseFBX } from "./fbx.ts"
import type { Sheet } from "./solid.ts"

/** Las unidades de tiempo que hay en un segundo. */
const TICKS = 46186158000
type Obj = { readonly id: string; readonly kind: string; readonly type: string; readonly name: string; readonly node: Node; readonly props: ReadonlyMap<string, Value[]> }
type Link = { readonly to: string; readonly prop: string | null }

const child = (n: Node | undefined, name: string): Node | undefined => n?.kids.find((k) => k.name === name)
const nums = (v: Value | undefined): ArrayLike<number> => (v instanceof Later ? nums(v.list) : v instanceof BigInt64Array ? Array.from(v, Number) : ArrayBuffer.isView(v) ? (v as Float64Array) : typeof v === "number" ? [v] : [])
const list = (n: Node | undefined, name: string): ArrayLike<number> => { const k = child(n, name); return k ? (k.props.length > 1 && k.props.every((v) => typeof v === "number") ? (k.props as number[]) : nums(k.props[0] ?? child(k, "a")?.props[0])) : [] }
const word = (v: Value | undefined): string => (typeof v === "string" ? v : "")
/** «Nombre\0\1Model» en los binarios, «Model::Nombre» en los de texto. */
const plain = (s: string): string => { const cut = s.indexOf("\0"); return (cut >= 0 ? s.slice(0, cut) : s.replace(/^[A-Za-z]*::/, "")).trim() }
const idOf = (v: Value | undefined): string => String(v ?? "")

/** Los giros de FBX: tres ángulos en el orden que se diga. «XYZ» gira primero en X. */
const ORDER = [[0, 1, 2], [0, 2, 1], [1, 2, 0], [1, 0, 2], [2, 0, 1], [2, 1, 0]], AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const turn = (r: readonly number[], order = 0): Quat => (ORDER[order] ?? ORDER[0]).reduce((q, a) => qmul(qaxis(AXES[a], r[a]), q), QI)

/** Pasa un FBX a los bytes de un GLB. `blocks`: sus mallas, enteras y con los ejes de glTF, que no van en él. `limbs`: qué nodos son huesos. `notes`: lo que no se ha podido llevar. */
export function fbxToGLB(bytes: Buffer): { glb: Buffer; notes: string[]; blocks: Map<number, Block>; limbs: Set<number> } {
  const { root, version } = parseFBX(bytes, true), blocks = new Map<number, Block>(), notes = new Set<string>(), out = new Glb(), { json } = out
  // ---- lo que hay y de quién cuelga
  const templates = new Map<string, Map<string, Value[]>>(), table = (n: Node | undefined): Map<string, Value[]> => new Map((child(n, "Properties70") ?? child(n, "Properties60"))?.kids.map((k) => [word(k.props[0]), k.props.slice(k.name === "P" ? 4 : 3)]) ?? [])
  for (const t of child(root, "Definitions")?.kids ?? []) if (t.name === "ObjectType") templates.set(word(t.props[0]), table(child(t, "PropertyTemplate")))
  const objects = new Map<string, Obj>(), up = new Map<string, Link[]>(), down = new Map<string, { id: string; prop: string | null }[]>()
  // Los de antes de 2011 no llevan número: cada cosa se llama por su nombre, «Model::pata»
  const old = version < 7000
  for (const n of child(root, "Objects")?.kids ?? []) { const id = idOf(n.props[0]); objects.set(id, { id, kind: n.name, type: word(n.props[old ? 1 : 2]), name: plain(word(n.props[old ? 0 : 1])), node: n, props: table(n) }) }
  for (const c of child(root, "Connections")?.kids ?? []) {
    const [, a, b, p] = c.props, from = idOf(a), to = idOf(b), prop = typeof p === "string" ? p : null
    if (!up.has(from)) up.set(from, [])
    up.get(from)!.push({ to, prop })
    if (!down.has(to)) down.set(to, [])
    down.get(to)!.push({ id: from, prop })
  }
  const kidsOf = (id: string, kind: string, type?: string): Obj[] => (down.get(id) ?? []).flatMap((l) => { const o = objects.get(l.id); return o && o.kind === kind && (!type || o.type === type) ? [o] : [] })
  const get = (o: Obj, name: string): Value[] | undefined => o.props.get(name) ?? templates.get(o.kind)?.get(name)
  const num = (o: Obj, name: string, d: number): number => { const v = get(o, name)?.[0]; return typeof v === "number" || typeof v === "bigint" ? Number(v) : typeof v === "boolean" ? +v : d }
  const vec = (o: Obj, name: string, d: Vec3): Vec3 => { const v = get(o, name); return v && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === "number") ? (v.slice(0, 3) as Vec3) : d }

  // ---- ejes y tamaño: glTF va en metros, con Y arriba y el frente hacia +Z
  const world = table(child(root, "GlobalSettings")), setting = (name: string, d: number): number => { const v = world.get(name)?.[0]; return typeof v === "number" ? v : d }
  const metre = setting("UnitScaleFactor", 1) / 100, dir = (axis: string, d: number): Vec3 => { const e: Vec3 = [0, 0, 0]; e[Math.max(0, Math.min(2, setting(`${axis}Axis`, d)))] = setting(`${axis}AxisSign`, 1) < 0 ? -1 : 1; return e }
  const rows = [dir("Coord", 0), dir("Up", 1), dir("Front", 2)], proper = v3.dot(v3.cross(rows[0], rows[1]), rows[2]) > 0.5, basis: Quat = proper ? fromRows(rows) : QI
  if (!proper) notes.add("Los ejes del archivo no se entienden: se ha tomado Y hacia arriba.")

  // ---- cada nodo: su sitio, con sus pivotes y sus giros de antes y de después
  const models = [...objects.values()].filter((o) => o.kind === "Model"), index = new Map<string, number>()
  models.forEach((o, i) => { index.set(o.id, i); json.nodes.push({ name: o.name || `pieza ${i + 1}` }) })
  const parentOf = (o: Obj): number => { for (const l of up.get(o.id) ?? []) { const i = l.prop === null ? index.get(l.to) : undefined; if (i !== undefined) return i } return -1 }
  type Pose = { t: Vec3; r: Vec3; s: Vec3; /** El giro ya hecho, en vez de sus tres ángulos. */ q?: Quat }
  const placed = (o: Obj): Pose => ({ t: vec(o, "Lcl Translation", [0, 0, 0]), r: vec(o, "Lcl Rotation", [0, 0, 0]), s: vec(o, "Lcl Scaling", [1, 1, 1]) })
  const fixed = new Map<string, { active: boolean; order: number; pre: Quat; post: Quat; rOff: Vec3; rPiv: Vec3; sOff: Vec3; sPiv: Vec3; top: boolean }>()
  const local = (o: Obj, p: Pose): { t: Vec3; q: Quat; s: Vec3 } => {
    let f = fixed.get(o.id)
    if (!f) {
      const active = num(o, "RotationActive", 0) !== 0, zero: Vec3 = [0, 0, 0]
      fixed.set(o.id, (f = { active, order: active ? num(o, "RotationOrder", 0) : 0, pre: active ? turn(vec(o, "PreRotation", zero)) : QI, post: active ? turn(vec(o, "PostRotation", zero)) : QI, rOff: vec(o, "RotationOffset", zero), rPiv: vec(o, "RotationPivot", zero), sOff: vec(o, "ScalingOffset", zero), sPiv: vec(o, "ScalingPivot", zero), top: parentOf(o) < 0 }))
    }
    const q = qnorm(qmul(f.pre, qmul(p.q ?? turn(p.r, f.order), qconj(f.post)))), scaled = (v: Vec3): Vec3 => [v[0] * p.s[0], v[1] * p.s[1], v[2] * p.s[2]]
    // T · Roff · Rp · R · Rp⁻¹ · Soff · Sp · S · Sp⁻¹, aplicado al origen
    let at = v3.add(v3.add(f.sOff, f.sPiv), scaled(v3.scale(f.sPiv, -1)))
    at = v3.add(v3.add(v3.add(p.t, f.rOff), f.rPiv), qrot(q, v3.sub(at, f.rPiv)))
    at = v3.scale(at, metre)
    return f.top ? { t: qrot(basis, at), q: qnorm(qmul(basis, q)), s: p.s } : { t: at, q, s: p.s }
  }
  models.forEach((o, i) => {
    const { t, q, s } = local(o, placed(o)), n = json.nodes[i], p = parentOf(o)
    if (v3.len(t) > 0) n.translation = t
    if (q.some((v, k) => Math.abs(v - QI[k]) > 1e-12)) n.rotation = q
    if (s.some((v) => Math.abs(v - 1) > 1e-12)) n.scale = s
    if (p < 0) json.scenes[0].nodes.push(i)
    else (json.nodes[p].children ??= []).push(i)
  })

  // ---- huesos: los que el archivo llama así, tiren o no de alguna malla, y dónde estaba cada uno al vincularla
  const limbs = new Set<number>(models.flatMap((o, i) => (/^(LimbNode|Limb|Root)$/.test(o.type) ? [i] : []))), posed = new Map<number, Mat4>()
  const sixteen = (n: Node | undefined, name: string): Mat4 | null => { const m = Array.from(list(n, name)); return m.length === 16 && m.every(Number.isFinite) ? (m as Mat4) : null }
  for (const o of objects.values()) if (o.kind === "Pose" && (o.type === "BindPose" || word(child(o.node, "Type")?.props[0]) === "BindPose")) for (const x of o.node.kids) if (x.name === "PoseNode") { const i = index.get(idOf(child(x, "Node")?.props[0])), m = sixteen(x, "Matrix"); if (i !== undefined && m && !posed.has(i)) posed.set(i, m) }
  for (const o of objects.values()) if (o.kind === "Deformer" && o.type === "Cluster") { const b = kidsOf(o.id, "Model")[0], i = b && index.get(b.id), m = sixteen(o.node, "TransformLink"); if (i !== undefined) { limbs.add(i); if (m) posed.set(i, m) } }
  /** Un vínculo de varios huesos con lo que diga la postura en que se ató: `base`, dónde estaba entonces lo vinculado. */
  const tied = (i: number, base: Mat4): Mat4 => { const m = m4.mul(m4.invert(posed.get(i)!), base); for (const k of [12, 13, 14]) m[k] *= metre; return m }

  // ---- materiales
  const pictures = new Map<string, number>(), painted = new Map<string, number>()
  const picture = (t: Obj): number | null => {
    const v = kidsOf(t.id, "Video")[0], known = pictures.get(v?.id ?? t.id)
    if (known !== undefined) return known
    const raw = child(v?.node, "Content")?.props[0], data = raw instanceof Uint8Array && raw.length > 16 ? Buffer.from(raw) : typeof raw === "string" && raw.length > 100 ? Buffer.from(raw, "base64") : null, named = word(child(v?.node, "RelativeFilename")?.props[0]) || word(child(t.node, "RelativeFilename")?.props[0]) || word(child(t.node, "FileName")?.props[0]), file = named.replace(/\\/g, "/")
    if (!data && !file) return null
    json.images.push({ name: (basename(file) || t.name || "imagen").replace(/\.\w+$/, ""), ...(data ? { bufferView: out.view(data), mimeType: data[0] === 0x89 ? "image/png" : "image/jpeg" } : { uri: encodeURI(file) }) })
    json.textures.push({ source: json.images.length - 1, sampler: 0 })
    pictures.set(v?.id ?? t.id, json.textures.length - 1)
    return json.textures.length - 1
  }
  // Quién lo escribió: en el sombreado clásico de FBX no hay metal, y solo unos pocos lo dejan en el reflejo (los demás ponen ahí otra cosa)
  const maker = `${word(child(root, "Creator")?.props[0])} ${word(child(child(root, "FBXHeaderExtension"), "Creator")?.props[0])}`, ours = /blender|kulture/i.test(maker)
  /** Los nombres con los que cada programa guarda su material de verdad, además del clásico: 3ds Max (el físico y el de glTF), y Maya (Stingray, el estándar y el de Arnold). */
  const SAYS: Readonly<Record<string, readonly string[]>> = {
    color: ["3dsMax|Parameters|base_color", "3dsMax|main|basecolor", "Maya|baseColor", "Maya|base_color"], metal: ["3dsMax|Parameters|metalness", "3dsMax|main|metalness", "Maya|metalness", "Maya|metallic"], rough: ["3dsMax|Parameters|roughness", "3dsMax|main|roughness", "Maya|specularRoughness", "Maya|roughness"],
    glass: ["3dsMax|Parameters|transparency", "Maya|transmission"], ior: ["3dsMax|Parameters|trans_ior", "Maya|specularIOR"], coat: ["3dsMax|Parameters|coating", "Maya|coat"], coatRough: ["3dsMax|Parameters|coat_roughness", "Maya|coatRoughness"], cut: ["3dsMax|Parameters|cutout"], glow: ["3dsMax|Parameters|emit_color", "Maya|emissionColor", "Maya|emissive"], glowing: ["3dsMax|Parameters|emission", "Maya|emission", "Maya|emissive_intensity"], base: ["3dsMax|Parameters|base_weight", "Maya|base"],
  }
  /** Para qué es una textura, por el nombre de lo que alimenta. */
  const role = (name: string): string | null => {
    const last = name.split("|").at(-1)!.replace(/^TEX_|_map$|Map$/g, "")
    return /^(Diffuse(Color)?|base_?color|color|albedo)$/i.test(last) ? "color" : /^(NormalMap|normal(Camera)?|bump(_map)?|Bump)$/i.test(last) ? "normal" : /^(Emissive(Color|Factor)?|emission(Color)?|emit_color)$/i.test(last) ? "glow" : /^(metalness|metallic)$/i.test(last) || (ours && last === "ReflectionFactor") ? "metal" : /^(roughness|specularRoughness)$/i.test(last) || (ours && /^Shininess(Exponent)?$/.test(last)) ? "rough" : /^(Transparen(t|cy)(Color|Factor)|Opacity|opacity|cutout)$/.test(last) ? "opacity" : null
  }
  const paint = (m: Obj): number => {
    const known = painted.get(m.id)
    if (known !== undefined) return known
    const said = (what: string): Value[] | undefined => { for (const n of SAYS[what]) { const v = m.props.get(n); if (v?.length) return v } return undefined }, one = (what: string): number | undefined => { const v = said(what)?.[0]; return typeof v === "number" ? v : typeof v === "boolean" ? +v : undefined }, three = (what: string): Vec3 | undefined => { const v = said(what); return v && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === "number") ? (v.slice(0, 3) as Vec3) : undefined }
    const part = (v: number): number => Math.max(0, Math.min(1, v)), own = three("color"), color = own ? v3.scale(own, one("base") ?? 1) : v3.scale(vec(m, "DiffuseColor", [0.8, 0.8, 0.8]), num(m, "DiffuseFactor", 1)), lit = three("glow"), glow = lit ? v3.scale(lit, one("glowing") ?? 1) : v3.scale(vec(m, "EmissiveColor", [0, 0, 0]), num(m, "EmissiveFactor", 1)), shine = m.props.get("Shininess")?.[0] ?? m.props.get("ShininessExponent")?.[0], glass = part(one("glass") ?? 0)
    const see = one("cut") ?? (glass > 0 ? 1 : m.props.has("Opacity") ? num(m, "Opacity", 1) : 1 - num(m, "TransparencyFactor", 0) * vec(m, "TransparentColor", m.props.has("TransparencyFactor") && !m.props.has("TransparentColor") ? [1, 1, 1] : [0, 0, 0]).reduce((s, v) => s + v / 3, 0))
    const pbr: any = { baseColorFactor: [...color.map(part), part(see)], metallicFactor: part(one("metal") ?? (ours ? num(m, "ReflectionFactor", 0) : 0)), roughnessFactor: part(one("rough") ?? (typeof shine === "number" ? 1 - Math.sqrt(Math.max(0, Math.min(100, shine)) / 100) : 0.6)) }, extensions: any = {}, x: any = { name: m.name, doubleSided: true, pbrMetallicRoughness: pbr }
    if (glow.some((v) => v > 0)) { const top = Math.max(1, ...glow); x.emissiveFactor = glow.map((v) => v / top); if (top > 1) extensions.KHR_materials_emissive_strength = { emissiveStrength: top } }
    if (glass > 0) extensions.KHR_materials_transmission = { transmissionFactor: glass }
    const ior = one("ior")
    if (ior !== undefined && ior > 1 && ior !== 1.5) extensions.KHR_materials_ior = { ior }
    if ((one("coat") ?? 0) > 0) extensions.KHR_materials_clearcoat = { clearcoatFactor: part(one("coat")!), clearcoatRoughnessFactor: part(one("coatRough") ?? 0) }
    if (see < 0.999) x.alphaMode = "BLEND"
    // La misma imagen llega por dos caminos (el clásico y el del programa): la primera de cada cosa
    const maps = new Map<string, { index: number; extensions?: object }>()
    for (const l of down.get(m.id) ?? []) {
      const t = objects.get(l.id)
      if (t?.kind !== "Texture") continue
      const what = role(l.prop ?? ""), i = picture(t)
      if (i === null) { notes.add(`La textura "${t.name}" no dice qué imagen es.`); continue }
      if (!what) { if (!/specular|reflect|ambient|shin|displacement/i.test(l.prop ?? "") || ![...maps.values()].some((x) => x.index === i)) notes.add(`La textura "${t.name}" va en «${l.prop}», que no se usa.`); continue }
      if (!maps.has(what)) maps.set(what, { index: i, ...laid(t) })
    }
    const map = (what: string): any => maps.get(what)
    if (map("color")) (pbr.baseColorTexture = map("color")), (pbr.baseColorFactor = [1, 1, 1, pbr.baseColorFactor[3]])
    if (map("normal")) x.normalTexture = { ...map("normal"), scale: num(m, "BumpFactor", 1) || 1 }
    if (map("glow")) (x.emissiveTexture = map("glow")), (x.emissiveFactor = glow.some((v) => v > 0) ? x.emissiveFactor : [1, 1, 1])
    // Rugosidad y metal van aquí cada uno en su imagen; lo que valga suelto deja de contar
    const apart: any = {}
    if (map("rough")) (apart.roughness = map("rough")), (pbr.roughnessFactor = 1)
    if (map("metal")) (apart.metallic = map("metal")), (pbr.metallicFactor = 1)
    if (map("opacity")) { x.alphaMode = "MASK"; if (map("opacity").index !== map("color")?.index) apart.opacity = map("opacity") }
    if (Object.keys(apart).length) x.extras = { kulture: apart }
    if (Object.keys(extensions).length) x.extensions = extensions
    json.materials.push(x)
    painted.set(m.id, json.materials.length - 1)
    return json.materials.length - 1
  }
  /** Cómo va puesta una textura, si no va tal cual: su desplazamiento, su tamaño y su giro, como los dice glTF. */
  function laid(t: Obj): { extensions?: object } {
    const at = vec(t, "Translation", [0, 0, 0]), size = vec(t, "Scaling", [1, 1, 1]), turned = vec(t, "Rotation", [0, 0, 0])[2]
    if (!size[0] || !size[1] || (!at[0] && !at[1] && !turned && size[0] === 1 && size[1] === 1)) return {}
    if (turned) {
      // Primero gira y después estira, al revés que glTF: con las dos medidas iguales da lo mismo
      if (Math.abs(size[0] - size[1]) > 1e-3 * Math.abs(size[0])) notes.add(`La textura "${t.name}" va girada y estirada más por un lado que por otro: puede no quedar idéntica.`)
      const k = 1 / Math.sqrt(Math.abs(size[0] * size[1])), c = Math.cos(turned * DEG), s = Math.sin(turned * DEG)
      return { extensions: { KHR_texture_transform: { offset: [k * (s - c * at[0] - s * at[1]), 1 - k * (c + s * at[0] - c * at[1])], scale: [k, k], rotation: -turned * DEG } } }
    }
    return { extensions: { KHR_texture_transform: { offset: [-at[0] / size[0], 1 - (1 - at[1]) / size[1]], scale: [1 / size[0], 1 / size[1]] } } }
  }

  // ---- mallas
  /**
   * Una capa (normales, UV, colores): sus valores y, de cada esquina, cuál le toca (null: van en orden). `by`: por vértice, por esquina, por cara o uno para todos.
   */
  type Layer = { D: ArrayLike<number>; I: ArrayLike<number> | null; by: "corner" | "vertex" | "face" | "all" }
  const layers = (g: Node, name: string, data: string, refs: string): Layer[] => g.kids.filter((k) => k.name === name).flatMap((l) => {
    const D = list(l, data), I = child(l, refs) ? list(l, refs) : null, how = word(child(l, "MappingInformationType")?.props[0]), direct = word(child(l, "ReferenceInformationType")?.props[0]) === "Direct" || !I?.length
    return D.length ? [{ D, I: direct ? null : I, by: how === "ByPolygonVertex" ? "corner" : /^ByVert/.test(how) || how === "ByControlPoint" ? "vertex" : how === "ByPolygon" ? "face" : "all" }] : []
  })
  /** De cada esquina, qué valor de la capa le toca; -1 si dice uno que no existe. */
  const pointed = ({ D, I, by }: Layer, width: number, corner: Int32Array, FO: Int32Array): Int32Array => {
    const nc = corner.length, most = Math.floor(D.length / width), out = new Int32Array(nc)
    // Casi siempre van por esquina, y con una lista que dice cuál es la de cada una
    if (by === "corner") {
      for (let k = 0; k < nc; k++) { const i = I ? I[k] : k; out[k] = i < most ? i : -1 }
      return out
    }
    for (let f = 0; f + 1 < FO.length; f++) for (let k = FO[f]; k < FO[f + 1]; k++) {
      const s = by === "vertex" ? corner[k] : by === "face" ? f : 0, i = I ? I[s] : s
      out[k] = i >= 0 && i < most ? i : -1
    }
    return out
  }
  const built = new Map<string, { mesh: number; skin?: number }>()
  // Las listas que van a hacer falta, abiertas todas a la vez entre los hilos
  const NEEDED = new Set(["Vertices", "PolygonVertexIndex", "Normals", "NormalsIndex", "UV", "UVIndex", "Colors", "ColorIndex", "Materials", "Smoothing", "Indexes", "Weights", "KeyTime", "KeyValueFloat", "KeyAttrFlags", "KeyAttrDataFloat", "KeyAttrRefCount", "a"])
  const wait: Later[] = [], gather = (n: Node): void => { if (NEEDED.has(n.name)) for (const v of n.props) if (v instanceof Later) wait.push(v); n.kids.forEach(gather) }
  for (const o of objects.values()) if (o.kind === "Geometry" || o.kind === "Deformer" || o.kind === "Model") gather(o.node)
  openLists(wait)
  const shape = (o: Obj): { mesh: number; skin?: number } | null => {
    const g = kidsOf(o.id, "Geometry", "Mesh")[0] ?? (o.type === "Mesh" && child(o.node, "Vertices") ? o : undefined)
    if (!g) return null
    const paints = kidsOf(o.id, "Material").map(paint), geo = { t: vec(o, "GeometricTranslation", [0, 0, 0]), r: vec(o, "GeometricRotation", [0, 0, 0]), s: vec(o, "GeometricScaling", [1, 1, 1]) }, key = `${g.id}|${paints}|${JSON.stringify(geo)}`, known = built.get(key)
    if (known) return known
    const V = list(g.node, "Vertices"), PV = list(g.node, "PolygonVertexIndex"), nv = Math.floor(V.length / 3)
    if (!nv || !PV.length) return null
    // El sitio propio de la malla dentro de su pieza, y los centímetros: todo en una matriz
    const turned = m4.mul(m4.translation(geo.t), m4.mul(rotation(turn(geo.r)), m4.scaling(geo.s))), M: Mat4 = m4.mul(m4.scaling([metre, metre, metre]), turned), away = M[12] || M[13] || M[14] || M[1] || M[2] || M[4] || M[6] || M[8] || M[9], P = new Float64Array(nv * 3)
    if (!away) for (let i = 0; i < P.length; i += 3) (P[i] = V[i] * M[0]), (P[i + 1] = V[i + 1] * M[5]), (P[i + 2] = V[i + 2] * M[10])
    else for (let i = 0; i < P.length; i += 3) {
      const x = V[i], y = V[i + 1], z = V[i + 2]
      for (let k = 0; k < 3; k++) P[i + k] = M[k] * x + M[k + 4] * y + M[k + 8] * z + M[k + 12]
    }
    // Cada cara acaba en un índice negativo
    let nf = 0, nc = PV.length
    for (let i = 0; i < nc; i++) if (PV[i] < 0) nf++
    while (nc && PV[nc - 1] >= 0) nc--
    const FO = roomy(Int32Array, nf + 1), FV = roomy(Int32Array, nc)
    for (let i = 0, f = 0; i < nc; i++) {
      const v = PV[i]
      FV[i] = v < 0 ? ~v : v
      if (v < 0) FO[++f] = i + 1
    }
    const normal = layers(g.node, "LayerElementNormal", "Normals", "NormalsIndex")[0], uvs = layers(g.node, "LayerElementUV", "UV", "UVIndex"), inks = layers(g.node, "LayerElementColor", "Colors", "ColorIndex"), names = (kind: string): string[] => g.node.kids.filter((k) => k.name === kind).map((l) => word(child(l, "Name")?.props[0]))
    let normals: Block["normals"] = null
    if (normal) {
      // Las direcciones giran con la malla, pero no se estiran con ella
      const D = Float32Array.from(normal.D), N = m4.normalMatrix(turned)
      if (away || M[0] !== M[5] || M[5] !== M[10] || M[0] < 0) for (let i = 0; i + 2 < D.length; i += 3) { const n = v3.norm(m4.dir(N, [D[i], D[i + 1], D[i + 2]])); D[i] = n[0]; D[i + 1] = n[1]; D[i + 2] = n[2] }
      if (normal.by === "vertex" && !normal.I && D.length >= P.length) normals = { D, where: null }
      else {
        const where = pointed(normal, 3, FV, FO)
        if (!where.includes(-1)) normals = { D, where }
      }
    }
    /** Los números de una capa, por esquina. */
    const spread = (l: Layer, width: 2 | 4): Float32Array => {
      const { D, I } = l, most = D.length / width, plainly = l.by === "corner", where = plainly ? null : pointed(l, width, FV, FO), out = roomy(Float32Array, nc * width)
      for (let k = 0, o = 0; k < nc; k++, o += width) {
        const s = where ? where[k] : I ? I[k] : k, i = s * width
        if (!(s >= 0 && s < most)) continue
        out[o] = D[i]
        out[o + 1] = D[i + 1]
        if (width === 4) (out[o + 2] = D[i + 2]), (out[o + 3] = D[i + 3])
      }
      return out
    }
    const sheets = uvs.map((l, i): Sheet => ({ name: names("LayerElementUV")[i] || `UV${i || ""}`, data: spread(l, 2) })), colors = inks.map((l, i): Sheet => ({ name: names("LayerElementColor")[i] || "color", data: spread(l, 4) }))
    const slot = layers(g.node, "LayerElementMaterial", "Materials", "")[0], FM = new Uint16Array(nf)
    for (let f = 0; f < nf; f++) { const s = !slot ? 0 : slot.D[slot.by === "all" ? 0 : f] ?? 0, m = paints[s >= 0 ? s : 0]; FM[f] = m === undefined ? NONE : m }
    // Sin normales, la capa de suavizado dice si va en facetas
    const soft = layers(g.node, "LayerElementSmoothing", "Smoothing", "")[0]
    let smooth: number | undefined
    if (!normals && soft) {
      let some = 0
      const kinds = new Set<number>()
      for (let i = 0; i < soft.D.length; i++) { if (soft.D[i]) some++; if (kinds.size < 3) kinds.add(soft.D[i]) }
      smooth = !some ? 0 : some === soft.D.length && (kinds.size < 2 || soft.by !== "face") ? 180 : 30
      // Un número por cara: los grupos de 3ds Max
      if (soft.by === "face" && kinds.size > 1 && soft.D.length >= nf) normals = { D: grouped(P, FO, FV, Int32Array.from({ length: nf }, (_, f) => soft.D[f]), true), where: Int32Array.from({ length: nc }, (_, k) => k) }
    }
    // ---- huesos: hasta cuatro por vértice
    const skinner = kidsOf(g.id, "Deformer", "Skin")[0], clusters = skinner ? kidsOf(skinner.id, "Deformer", "Cluster") : []
    let skin: number | undefined
    let base: Mat4 | null = null
    const joints: number[] = [], inverse: number[] = [], pulls: [number, number][][] = Array.from({ length: clusters.length ? nv : 0 }, () => [])
    for (const c of clusters) {
      const bone = kidsOf(c.id, "Model")[0], I = list(c.node, "Indexes"), W = list(c.node, "Weights"), at = bone ? index.get(bone.id) : undefined
      if (at === undefined) continue
      const link = [...Array.from(list(c.node, "TransformLink"))], bind = [...Array.from(list(c.node, "Transform"))]
      const m: Mat4 = bind.length === 16 ? (bind as Mat4) : link.length === 16 ? m4.invert(link as Mat4) : m4.identity()
      if (link.length === 16) base ??= m4.mul(link as Mat4, m)
      for (const k of [12, 13, 14]) m[k] *= metre
      joints.push(at)
      inverse.push(...m)
      for (let i = 0; i < I.length; i++) if (W[i] > 0 && I[i] < nv) pulls[I[i]].push([joints.length - 1, W[i]])
    }
    let pull: Block["pull"] = null
    if (joints.length) {
      // Los huesos que no tiran de nada (la cadera de un muñeco de piezas) no llevan su vínculo, pero son del mismo esqueleto: sin ellos se parte en varios
      const more = new Set<number>()
      for (const j of joints) for (let a = parentOf(models[j]); a >= 0; a = parentOf(models[a])) if (limbs.has(a)) more.add(a)
      for (const j of joints) more.delete(j)
      if (base) for (const j of more) if (posed.has(j)) (joints.push(j), inverse.push(...tied(j, base)))
      const J = new Uint16Array(nv * 4), W = new Float32Array(nv * 4)
      pulls.forEach((l, v) => { const four = l.sort((a, b) => b[1] - a[1]).slice(0, 4), sum = four.reduce((s, x) => s + x[1], 0); if (!four.length) W[v * 4] = 1; four.forEach(([j, w], i) => { J[v * 4 + i] = j; W[v * 4 + i] = w / sum }) })
      pull = { idx: J, w: W }
      json.skins.push({ joints, inverseBindMatrices: out.add(Float32Array.from(inverse), "MAT4") })
      skin = json.skins.length - 1
    }
    // ---- gestos
    const shapes = kidsOf(g.id, "Deformer", "BlendShape").flatMap((b) => kidsOf(b.id, "Deformer", "BlendShapeChannel")).flatMap((ch) => { const s = kidsOf(ch.id, "Geometry", "Shape").at(-1); return s ? [{ ch, s }] : [] })
    const moves = shapes.map(({ s }) => {
      const I = Int32Array.from(list(s.node, "Indexes")), D = Float64Array.from(list(s.node, "Vertices")), good = Array.from(I, (_, i) => i).filter((i) => I[i] >= 0 && I[i] < nv && i * 3 + 2 < D.length), d = new Float64Array(good.length * 3)
      good.forEach((i, k) => d.set(m4.dir(M, [D[i * 3], D[i * 3 + 1], D[i * 3 + 2]]), k * 3))
      return { at: Int32Array.from(good, (i) => I[i]), d }
    })
    const mesh: any = { name: g.name || o.name, primitives: [] }
    if (moves.length) (mesh.weights = shapes.map(({ ch }) => num(ch, "DeformPercent", 0) / 100)), (mesh.extras = { targetNames: shapes.map(({ ch, s }) => ch.name || s.name) })
    json.meshes.push(mesh)
    blocks.set(json.meshes.length - 1, { P, FO, FV, FM, FR: new Uint16Array(nf), regions: [""], normals, uv: sheets[0]?.data ?? null, sheets: sheets.slice(1), colors, pull, moves, ...(smooth === undefined ? {} : { smooth }) })
    const made = { mesh: json.meshes.length - 1, ...(skin !== undefined ? { skin } : {}) }
    shapes.forEach(({ ch }, i) => channels.set(ch.id, { mesh: made.mesh, i }))
    built.set(key, made)
    return made
  }
  const channels = new Map<string, { mesh: number; i: number }>()
  models.forEach((o, i) => { const s = shape(o); if (!s) return; json.nodes[i].mesh = s.mesh; if (s.skin !== undefined) json.nodes[i].skin = s.skin })
  // Un esqueleto sin malla: en reposo, como se ató
  const alone = [...limbs].filter((i) => posed.has(i) && !json.skins.some((s: any) => s.joints.includes(i)))
  if (alone.length > 1) json.skins.push({ joints: alone, inverseBindMatrices: out.add(Float32Array.from(alone.flatMap((i) => tied(i, rotation(qconj(basis))))), "MAT4") })

  // ---- cámaras y luces: cada programa las apunta hacia un lado
  models.forEach((o, i) => {
    const a = kidsOf(o.id, "NodeAttribute")[0]
    if (!a || (a.type !== "Camera" && a.type !== "Light")) return
    const extra: any = { name: a.type === "Camera" ? "objetivo" : "foco" }
    if (a.type === "Camera") {
      const wide = num(a, "FieldOfView", 40), ratio = num(a, "AspectWidth", 320) / (num(a, "AspectHeight", 200) || 200), fovx = (num(a, "FocalLength", 0) > 0 && num(a, "FilmWidth", 0) > 0 ? 2 * Math.atan((num(a, "FilmWidth", 1) * 25.4) / 2 / num(a, "FocalLength", 35)) : wide * DEG)
      ;(json.cameras ??= []).push({ type: "perspective", perspective: { yfov: 2 * Math.atan(Math.tan(fovx / 2) / Math.max(1e-3, ratio)), aspectRatio: ratio, znear: 0.01 } })
      extra.camera = json.cameras.length - 1
      // La cámara de FBX mira hacia +X
      extra.rotation = qaxis([0, 1, 0], -90)
    } else {
      const kind = num(a, "LightType", 0), light: any = { type: kind === 1 ? "directional" : kind === 2 ? "spot" : "point", color: vec(a, "Color", [1, 1, 1]), intensity: num(a, "Intensity", 100) / 100 }
      if (light.type === "spot") light.spot = { outerConeAngle: Math.min(89, num(a, "OuterAngle", num(a, "Cone angle", 45)) / 2) * DEG, innerConeAngle: Math.min(88, num(a, "InnerAngle", 0) / 2) * DEG }
      // Cien de FBX es un vatio: en candelas, lo que da hacia cada lado
      if (light.type !== "directional") light.intensity *= 683 / (4 * Math.PI)
      ;((json.extensions ??= {}).KHR_lights_punctual ??= { lights: [] }).lights.push(light)
      extra.extensions = { KHR_lights_punctual: { light: json.extensions.KHR_lights_punctual.lights.length - 1 } }
      // Y las luces, hacia −Y
      extra.rotation = qaxis([1, 0, 0], -90)
    }
    json.nodes.push(extra)
    ;(json.nodes[i].children ??= []).push(json.nodes.length - 1)
  })

  // ---- animaciones
  /** Lo que pesa una capa, de 0 a 100. */
  const weightOf = (l: Obj): Curve => { for (const c of kidsOf(l.id, "AnimationCurveNode")) if ((up.get(c.id) ?? []).some((x) => x.to === l.id && x.prop === "Weight")) for (const x of down.get(c.id) ?? []) { const k = objects.get(x.id); if (k?.kind === "AnimationCurve") return curveOf(k.node, 0) } return curveOf(null, num(l, "Weight", 100)) }
  for (const stack of [...objects.values()].filter((o) => o.kind === "AnimationStack")) {
    // La primera capa manda; lo de las demás se suma encima o la tapa, tanto como pese cada una
    type Laid = Partial<Record<"t" | "r" | "s", Curve[]>> & { weight: Curve; adds: boolean }
    const moving = new Map<string, Laid[]>(), faces = new Map<number, Map<number, Curve>>()
    for (const [deep, l] of kidsOf(stack.id, "AnimationLayer").entries()) for (const c of kidsOf(l.id, "AnimationCurveNode")) {
      const curves: Curve[] = [curveOf(null, 0), curveOf(null, 0), curveOf(null, 0)]
      let any = false
      for (const x of down.get(c.id) ?? []) { const k = objects.get(x.id), axis = { "d|X": 0, "d|Y": 1, "d|Z": 2, "d|DeformPercent": 0 }[x.prop ?? ""]; if (k?.kind === "AnimationCurve" && axis !== undefined) { curves[axis] = curveOf(k.node, 0); any = true } }
      if (!any) continue
      ;["X", "Y", "Z"].forEach((a, i) => { if (!curves[i].keyed) curves[i] = curveOf(null, num(c, `d|${a}`, NaN)) })
      for (const to of up.get(c.id) ?? []) {
        const what = { "Lcl Translation": "t", "Lcl Rotation": "r", "Lcl Scaling": "s" }[to.prop ?? ""] as "t" | "r" | "s" | undefined, face = channels.get(to.to)
        if (what && index.has(to.to)) {
          const all = moving.get(to.to) ?? [], known = all[deep] ?? { weight: weightOf(l), adds: deep > 0 && num(l, "BlendMode", 0) === 0 }
          known[what] = curves
          all[deep] = known
          moving.set(to.to, all)
        }
        else if (face) { if (!faces.has(face.mesh)) faces.set(face.mesh, new Map()); faces.get(face.mesh)!.set(face.i, curves[0]) }
      }
    }
    const every = [...[...moving.values()].flatMap((all) => all.flatMap((m) => (m ? [...(m.t ?? []), ...(m.r ?? []), ...(m.s ?? []), m.weight] : []))), ...[...faces.values()].flatMap((m) => [...m.values()])].filter((c) => c.keyed)
    if (!every.length) continue
    // En los instantes de sus claves; y si entre dos hay más de un treintavo, también en medio: los giros mezclan tres curvas y no van rectos
    const from = Math.min(...every.map((c) => c.from)), marks = [...new Set(every.flatMap((c) => c.times.map((t) => Math.round(t * 1e5))))].sort((a, b) => a - b).map((t) => t / 1e5), when: number[] = []
    marks.forEach((t, i) => { const next = marks[i + 1]; when.push(t - from); if (next !== undefined) for (let k = 1, n = Math.ceil((next - t) * 30 - 1e-3); k < n; k++) when.push(t - from + ((next - t) * k) / n) })
    if (when.length < 2) when.push(when[0] + 1 / 30)
    if (when.length > 50_000) { notes.add(`La animación "${stack.name}" es demasiado larga y no se importa.`); continue }
    const count = when.length, times = Float32Array.from(when), input = out.add(times, "SCALAR", true), a: any = { name: stack.name || "animación", channels: [], samplers: [] }
    const track = (target: object, values: Float32Array, type: "VEC3" | "VEC4" | "SCALAR"): void => { a.samplers.push({ input, output: out.add(values, type), interpolation: "LINEAR" }); a.channels.push({ sampler: a.samplers.length - 1, target }) }
    for (const [id, all] of moving) {
      const m = { t: all.some((x) => x?.t), r: all.some((x) => x?.r) }, laid = all.filter((x) => x)
      const o = objects.get(id)!, rest = placed(o), node = index.get(id)!, T = new Float32Array(count * 3), Q = new Float32Array(count * 4), Z = new Float32Array(count * 3)
      let last: Quat = QI
      for (let i = 0; i < count; i++) {
        const t = from + times[i], order = num(o, "RotationActive", 0) !== 0 ? num(o, "RotationOrder", 0) : 0, at = (c: Curve[] | undefined, d: Vec3): Vec3 => (c ? (c.map((k, j) => { const v = k.at(t); return Number.isFinite(v) ? v : d[j] }) as Vec3) : d), place: Pose = { t: rest.t, r: rest.r, s: rest.s }
        laid.forEach((x, deep) => {
          const w = Math.max(0, Math.min(1, x.weight.at(t) / 100))
          if (!deep && !x.adds) return void (([place.t, place.r, place.s] = [at(x.t, rest.t), at(x.r, rest.r), at(x.s, rest.s)]))
          // Un giro que se suma va detrás del que hay; los sitios se suman y los tamaños se multiplican
          if (x.t) { const v = at(x.t, x.adds ? [0, 0, 0] : place.t); place.t = place.t.map((p, k) => (x.adds ? p + v[k] * w : p + (v[k] - p) * w)) as Vec3 }
          if (x.s) { const v = at(x.s, x.adds ? [1, 1, 1] : place.s); place.s = place.s.map((p, k) => (x.adds ? p * (1 + (v[k] - 1) * w) : p + (v[k] - p) * w)) as Vec3 }
          if (x.r) { const v = at(x.r, x.adds ? [0, 0, 0] : rest.r), was = place.q ?? turn(place.r, order), now = turn(v, order); place.q = x.adds ? qnorm(qmul(was, qslerp(QI, now, w))) : qslerp(was, now, w) }
        })
        const p = local(o, place)
        // El mismo giro se escribe de dos maneras: la que sigue a la anterior
        if (p.q.reduce((s, v, k) => s + v * last[k], 0) < 0) p.q = p.q.map((v) => -v) as Quat
        last = p.q
        T.set(p.t, i * 3); Q.set(p.q, i * 4); Z.set(p.s, i * 3)
      }
      const moves = (v: Float32Array, w: number): boolean => { for (let i = w; i < v.length; i++) if (Math.abs(v[i] - v[i % w]) > 1e-6) return true; return false }
      if (moves(T, 3) || m.t) track({ node, path: "translation" }, T, "VEC3")
      if (moves(Q, 4) || m.r) track({ node, path: "rotation" }, Q, "VEC4")
      if (moves(Z, 3)) track({ node, path: "scale" }, Z, "VEC3")
    }
    for (const [mesh, by] of faces) { const n = json.meshes[mesh].weights.length, W = new Float32Array(count * n); for (let i = 0; i < count; i++) for (let k = 0; k < n; k++) W[i * n + k] = by.has(k) ? by.get(k)!.at(from + times[i]) / 100 : json.meshes[mesh].weights[k]; json.nodes.forEach((x: any, node: number) => { if (x.mesh === mesh) track({ node, path: "weights" }, W, "SCALAR") }) }
    if (a.channels.length) json.animations.push(a)
  }
  return { glb: out.bytes(), notes: [...notes], blocks, limbs }
}

type Curve = { readonly keyed: boolean; readonly from: number; readonly times: readonly number[]; readonly at: (t: number) => number }
/** Una curva: sus claves, y cómo va de una a otra. Sin claves, siempre lo mismo. */
function curveOf(n: Node | null, still: number): Curve {
  const T = n ? list(n, "KeyTime") : [], V = n ? list(n, "KeyValueFloat") : [], count = Math.min(T.length, V.length)
  if (!count) return { keyed: false, from: 0, times: [], at: () => still }
  const time = Array.from({ length: count }, (_, i) => T[i] / TICKS), flags = list(n!, "KeyAttrFlags"), data = list(n!, "KeyAttrDataFloat"), reps = list(n!, "KeyAttrRefCount"), kind: number[] = []
  for (let a = 0; a < flags.length; a++) for (let r = 0; r < (reps[a] ?? 1); r++) kind.push(a)
  return { keyed: true, from: time[0], times: time, at(t) {
    if (t <= time[0]) return V[0]
    if (t >= time[count - 1]) return V[count - 1]
    let a = 0, b = count - 1
    while (b - a > 1) { const m = (a + b) >> 1; if (time[m] <= t) a = m; else b = m }
    const d = time[b] - time[a], u = d > 0 ? (t - time[a]) / d : 0, k = kind[a] ?? -1, f = flags[k] ?? 4
    if (f & 2) return V[a]
    if (!(f & 8)) return V[a] + (V[b] - V[a]) * u
    // Curva: las pendientes de salida y de llegada van apuntadas en la clave de salida
    const m0 = (data[k * 4] ?? 0) * d, m1 = (data[k * 4 + 1] ?? 0) * d, u2 = u * u, u3 = u2 * u
    return (2 * u3 - 3 * u2 + 1) * V[a] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * V[b] + (u3 - u2) * m1
  } }
}
/** El giro que lleva cada fila (un eje del archivo) a X, Y y Z. */
function fromRows(r: Vec3[]): Quat {
  // Los ejes solo son ±X, ±Y, ±Z: se prueba entre los 24 giros del cubo
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let c = 0; c < 4; c++) { const q = qmul(qaxis([0, 0, 1], c * 90), qmul(qaxis([0, 1, 0], b * 90), qaxis([1, 0, 0], a * 90))); if (r.every((v, i) => v3.dist(qrot(q, v), AXES[i]) < 1e-6)) return qnorm(q) }
  return QI
}
const rotation = (q: Quat): Mat4 => { const x = qrot(q, [1, 0, 0]), y = qrot(q, [0, 1, 0]), z = qrot(q, [0, 0, 1]); return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1] }
