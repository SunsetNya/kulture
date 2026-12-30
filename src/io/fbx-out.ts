// La escena en FBX, para los programas que no abren otra cosa. Se parte del glTF que ya se sabe escribir, con todo lo que lleva: piezas con sus
// caras enteras, copias, esqueletos, gestos, texturas, cámaras, luces y la escena en movimiento.
//
// Quien lee un FBX casi siempre lo hace con la biblioteca de Autodesk (Unity, Unreal, Maya, 3ds Max), que da por estropeado un archivo al que le falte
// cualquiera de sus marcas: el identificador que casa con la fecha y el pie, y los huecos vacíos de fbx.ts.

import { type Mat4, DEG, m4 } from "../math/vec.ts"
import { type Quat, qaxis, qmul, qrot } from "../rig/rig.ts"
import { encodePNG } from "../look/png.ts"
import { EdgeTable } from "../mesh/edges.ts"
import { VERSION } from "../core/version.ts"
import { type Node, type Value, Int, n, writeFBX } from "./fbx.ts"
import { type Gltf, type Track, timesFor, valueAt } from "./gltf-read.ts"
import { readImage } from "./image.ts"
import { type Solid, distinct } from "./solid.ts"

const TICKS = 46186158000, CM = 100
/** Una propiedad, con los nombres de tipo que espera cada programa. */
const p = (name: string, kind: string, ...v: (number | string | Int | bigint)[]): Node => {
  const [type, sub, flags] = ({ int: ["int", "Integer", ""], num: ["double", "Number", ""], anum: ["Number", "", "A"], color: ["ColorRGB", "Color", ""], acolor: ["Color", "", "A"], text: ["KString", "", ""], url: ["KString", "Url", ""], date: ["DateTime", "", ""], image: ["Reference", "", "A+U"], enum: ["enum", "", ""], bool: ["bool", "", ""], time: ["KTime", "Time", ""], vec: ["Vector3D", "Vector", ""], t: ["Lcl Translation", "", "A"], r: ["Lcl Rotation", "", "A"], s: ["Lcl Scaling", "", "A"], fov: ["FieldOfView", "", "A"], fovx: ["FieldOfViewX", "", "A"], fovy: ["FieldOfViewY", "", "A"], cmp: ["Compound", "", ""], object: ["object", "", ""], long: ["ULongLong", "", ""], own: ["Number", "", "A+U"], ownColor: ["ColorAndAlpha", "", "A+U"], ownInt: ["int", "Integer", "A+U"], ownText: ["KString", "", "A+U"], ownCmp: ["Compound", "", ""] } as Record<string, string[]>)[kind]
  return n("P", [name, type, sub, flags, ...(v as Value[])])
}
const i32 = (v: number): Value => new Int(v) as unknown as Value
const props = (...list: Node[]): Node => n("Properties70", [], list)
/** Tres ángulos en grados que dan ese giro, girando primero en X; cerca de los de antes, para que una animación no dé la vuelta. */
export function angles(q: Quat, near?: readonly number[]): number[] {
  const x = qrot(q, [1, 0, 0]), y = qrot(q, [0, 1, 0]), z = qrot(q, [0, 0, 1]), sy = Math.max(-1, Math.min(1, -x[2])), flat = Math.abs(sy) > 0.9999999
  const a = flat ? [Math.atan2(-z[1], y[1]), Math.asin(sy), 0] : [Math.atan2(y[2], z[2]), Math.asin(sy), Math.atan2(x[1], x[0])], one = a.map((v) => v / DEG)
  if (!near) return one
  // Cada giro se escribe de dos maneras, y a cada ángulo se le pueden sumar vueltas
  const other = [one[0] + 180, 180 - one[1], one[2] + 180], close = (l: number[]): number[] => l.map((v, i) => v + 360 * Math.round((near[i] - v) / 360)), far = (l: number[]): number => l.reduce((s, v, i) => s + Math.abs(v - near[i]), 0), [u, w] = [close(one), close(other)]
  return far(u) <= far(w) ? u : w
}
/** Hacia dónde mira cada cosa en FBX: las cámaras, hacia +X; las luces, hacia −Y. En glTF, las dos hacia −Z. */
const EYE = qaxis([0, 1, 0], 90), LAMP = qaxis([1, 0, 0], 90)

/** Un nombre de archivo que vale en cualquier sistema. */
const plain = (s: string): string => s.replace(/[\\/:*?"<>|\0-\x1f]/g, "_").slice(0, 80)

export function gltfToFBX(g: Gltf, name: string): Buffer {
  const { json } = g, objects: Node[] = [], links: Node[] = []
  let last = 1000n
  const id = (): bigint => (last += 1n), titled = (s: string, kind: string): string => `${s}\0\x01${kind}`
  const link = (a: bigint, b: bigint, prop?: string): void => void links.push(n("C", prop ? ["OP", a, b, prop] : ["OO", a, b]))
  const count: Record<string, number> = { GlobalSettings: 1 }, add = (node: Node): void => { objects.push(node); count[node.name] = (count[node.name] ?? 0) + 1 }

  // ---- materiales, con sus imágenes dentro del archivo
  const videos = new Map<string, { id: bigint; file: string }>(), taken = new Set<string>()
  /**
   * Una imagen; `channel`: solo un canal, en gris (rugosidad y metal van juntos en glTF y separados aquí). Cada una con un nombre distinto: casi todos los
   * programas las sacan a una carpeta y las buscan por él, así que dos con el mismo acaban siendo la misma.
   */
  const image = (tex: number, owner: string, label: string, channel?: number): { id: bigint; file: string } => {
    const src = json.textures[tex].source, key = `${src} ${channel ?? ""}`, known = videos.get(key)
    if (known) return known
    const img = json.images[src], base = plain(`${owner}-${label}`)
    let data = g.bytes(img.bufferView), k = 2
    const ext = channel === undefined && data[0] === 0xff ? "jpg" : "png"
    let file = `${base}.${ext}`
    while (taken.has(file.toLowerCase())) file = `${base}-${k++}.${ext}`
    taken.add(file.toLowerCase())
    if (channel !== undefined) { const r = readImage(data, file), out = new Uint8Array(r.width * r.height * 3); for (let i = 0; i < r.width * r.height; i++) { const v = r.data[i * r.channels + Math.min(channel, r.channels - 1)] >> (r.bits === 16 ? 8 : 0); out.fill(v, i * 3, i * 3 + 3) } data = encodePNG(r.width, r.height, out, 3, "photo") }
    const v = { id: id(), file }
    add(n("Video", [v.id, titled(file.replace(/\.\w+$/, ""), "Video"), "Clip"], [n("Type", ["Clip"]), props(p("Path", "url", file)), n("UseMipMap", [i32(0)]), n("Filename", [file]), n("RelativeFilename", [file]), n("Content", [new Uint8Array(data)])]))
    videos.set(key, v)
    return v
  }
  const max = (s: string): string => `3dsMax|Parameters|${s}`, cutOut = (m: any): boolean => m.alphaMode === "MASK" || (m.alphaMode === "BLEND" && !!m.pbrMetallicRoughness?.baseColorTexture)
  /** Las imágenes que lleva un material, por su nombre en el «material físico» de 3ds Max. */
  const sockets = (m: any): string[] => { const b = m.pbrMetallicRoughness ?? {}; return [...(b.baseColorTexture ? ["base_color_map"] : []), ...(b.baseColorTexture && cutOut(m) ? ["cutout_map"] : []), ...(m.normalTexture ? ["bump_map"] : []), ...(m.emissiveTexture ? ["emit_color_map"] : []), ...(b.metallicRoughnessTexture ? ["roughness_map", ...((b.metallicFactor ?? 1) > 0 ? ["metalness_map"] : [])] : [])] }
  const materials = (json.materials ?? []).map((m: any): bigint => {
    const me = id(), b = m.pbrMetallicRoughness ?? {}, x = m.extensions ?? {}, c = b.baseColorFactor ?? [1, 1, 1, 1], glow = (m.emissiveFactor ?? [0, 0, 0]) as number[], strong = x.KHR_materials_emissive_strength?.emissiveStrength ?? 1, rough = b.roughnessFactor ?? 1, metal = b.metallicFactor ?? 1, see = m.alphaMode === "BLEND" ? c[3] : 1, glass = x.KHR_materials_transmission?.transmissionFactor ?? 0, clear = Math.max(1 - see, glass), shine = ((1 - rough) * 10) ** 2, lit = glow.some((v) => v > 0), coat = x.KHR_materials_clearcoat, ior = x.KHR_materials_ior?.ior ?? 1.5
    const own = (name: string, kind: string, ...v: (number | string | Int)[]): Node => p(`3dsMax|Parameters|${name}`, kind, ...v)
    add(n("Material", [me, titled(m.name ?? "material", "Material"), ""], [n("Version", [i32(102)]), n("ShadingModel", ["PHONG"]), n("MultiLayer", [i32(0)]), props(
      p("DiffuseColor", "acolor", c[0], c[1], c[2]), p("DiffuseFactor", "anum", 1), p("EmissiveColor", "acolor", glow[0], glow[1], glow[2]), p("EmissiveFactor", "anum", lit ? strong : 0), p("AmbientColor", "acolor", 0, 0, 0), p("AmbientFactor", "anum", 0),
      // Unity saca la opacidad de 1 − TransparencyFactor, o del color si eso da 0 o 1
      p("TransparentColor", "acolor", ...(clear > 0 && clear < 1 ? [c[0], c[1], c[2]] : [clear, clear, clear])), p("TransparencyFactor", "anum", clear), p("Opacity", "anum", 1 - clear), p("BumpFactor", "num", m.normalTexture?.scale ?? 1),
      p("SpecularColor", "acolor", c[0], c[1], c[2]), p("SpecularFactor", "anum", 0.25 * (x.KHR_materials_specular?.specularFactor ?? 1)), p("Shininess", "anum", shine), p("ShininessExponent", "anum", shine), p("ReflectionColor", "acolor", c[0], c[1], c[2]), p("ReflectionFactor", "anum", metal),
      // El sombreado clásico no sabe de metal ni de rugosidad. Los programas de ahora leen además el «material físico» de 3ds Max, y ahí van tal cual. (El lector de
      // Blender y de Godot solo mira ahí si no reconoce el modelo de sombreado, y distingue las mayúsculas; la biblioteca de Autodesk no: por eso PHONG)
      p("3dsMax", "ownCmp"), p("3dsMax|ClassIDa", "ownInt", new Int(1030429932)), p("3dsMax|ClassIDb", "ownInt", new Int(-559038463)), p("3dsMax|SuperClassID", "ownInt", new Int(3072)), p("3dsMax|Parameters", "ownCmp"), own("material_mode", "ownInt", new Int(1)),
      own("base_weight", "own", 1), own("base_color", "ownColor", c[0], c[1], c[2], 1), own("roughness", "own", rough), own("roughness_inv", "ownInt", new Int(0)), own("metalness", "own", metal), own("diff_roughness", "own", 0),
      own("trans_ior", "own", ior), own("transparency", "own", glass), own("trans_color", "ownColor", c[0], c[1], c[2], 1), own("trans_roughness_lock", "ownInt", new Int(1)), own("cutout", "own", see), own("emission", "own", lit ? strong : 0), own("emit_color", "ownColor", glow[0], glow[1], glow[2], 1), own("emit_luminance", "own", 1500),
      own("coating", "own", coat?.clearcoatFactor ?? 0), own("coat_color", "ownColor", 1, 1, 1, 1), own("coat_roughness", "own", coat?.clearcoatRoughnessFactor ?? 0), own("coat_ior", "own", 1.5), own("bump_map_amt", "own", m.normalTexture?.scale ?? 1),
      // El sitio de cada imagen, declarado: la biblioteca de Autodesk (y con ella Unity y Unreal) no hace caso de una imagen conectada a un ajuste que no existe
      ...sockets(m).map((s) => p(max(s), "image")),
    )]))
    const map = (t: any, label: string, to: readonly string[], channel?: number): void => {
      if (!t) return
      const v = image(t.index, m.name ?? "material", label, channel)
      for (const prop of to) {
        const x = id()
        add(n("Texture", [x, titled(`${m.name ?? "material"}-${label}`, "Texture"), ""], [n("Type", ["TextureVideoClip"]), n("Version", [i32(202)]), n("TextureName", [titled(`${m.name ?? "material"}-${label}`, "Texture")]), n("Media", [titled(v.file.replace(/\.\w+$/, ""), "Video")]), n("FileName", [v.file]), n("RelativeFilename", [v.file]), props(p("UVSet", "text", "UVMap"), p("UseMaterial", "bool", new Int(1))), n("ModelUVTranslation", [0, 0]), n("ModelUVScaling", [1, 1]), n("Texture_Alpha_Source", [label === "color" && m.alphaMode && m.alphaMode !== "OPAQUE" ? "Alpha_Black" : "None"]), n("Cropping", [0, 0, 0, 0].map(i32))]))
        link(v.id, x)
        link(x, me, prop)
      }
    }
    const clipped = cutOut(m)
    map(b.baseColorTexture, "color", ["DiffuseColor", max("base_color_map"), ...(clipped ? ["TransparentColor", max("cutout_map")] : [])])
    map(m.normalTexture, "normales", ["NormalMap", max("bump_map")])
    map(m.emissiveTexture, "luz", ["EmissiveColor", max("emit_color_map")])
    if (b.metallicRoughnessTexture) { map(b.metallicRoughnessTexture, "rugosidad", ["ShininessExponent", max("roughness_map")], 1); if (metal > 0) map(b.metallicRoughnessTexture, "metal", ["ReflectionFactor", max("metalness_map")], 2) }
    return me
  })

  // ---- las formas: puntos compartidos y caras enteras
  type Shape = { geo: bigint; slots: readonly number[]; solid: Solid; channels: bigint[] }
  const how = (label: string, mapping: string, ref: string, version = 101): Node[] => [n("Version", [i32(version)]), n("Name", [label]), n("MappingInformationType", [mapping]), n("ReferenceInformationType", [ref])]
  const shapes = json.meshes.map((mesh: any): Shape => {
    const geo = id(), solid = mesh.solid as Solid, { P, FO, FV, slot, normals: { D: N, vertex, where: facing, one }, uv, tangent, colors, materials: slots } = solid, nv = P.length / 3, nc = FV.length, nf = FO.length - 1, channels: bigint[] = []
    const points = new Float64Array(P.length), polys = Int32Array.from(FV)
    for (let i = 0; i < P.length; i++) points[i] = P[i] * CM
    // La última esquina de cada cara se marca con el signo
    for (let f = 0; f < nf; f++) polys[FO[f + 1] - 1] = ~polys[FO[f + 1] - 1]
    /** Una hoja de números por esquina: las distintas, y cuál le toca a cada esquina. */
    const sheet = (kind: string, data: Float32Array, width: number, list: string, index: string, label: string, i: number): Node => {
      const { where, first } = distinct(FV, nv, data, width), D = new Float64Array(first.length * width)
      for (let u = 0; u < first.length; u++) for (let k = 0; k < width; k++) D[u * width + k] = data[first[u] * width + k]
      return n(kind, [i32(i)], [...how(label, "ByPolygonVertex", "IndexToDirect"), n(list, [D]), n(index, [where])])
    }
    // Qué cantos son suaves: todos, si cada vértice tiene una sola normal; si no, los que la comparten a los dos lados en sus dos puntas
    const soft: Node[] = []
    if (one) soft.push(n("LayerElementSmoothing", [i32(0)], [...how("", "ByPolygon", "Direct", 102), n("Smoothing", [new Int32Array(nf).fill(1)])]))
    else {
      const edges = new EdgeTable(FO, FV, nv), flat = edges.flat(), at = new Int32Array(edges.size).fill(-1), smooth = new Int32Array(edges.size).fill(1), a = new Int32Array(edges.size), b = new Int32Array(edges.size)
      for (let f = 0; f < nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) {
        const next = k + 1 < FO[f + 1] ? k + 1 : FO[f], u = FV[k], v = FV[next], e = edges.between(Math.min(u, v), Math.max(u, v)), low = facing[u < v ? k : next], high = facing[u < v ? next : k]
        if (at[e] < 0) (at[e] = k), (a[e] = low), (b[e] = high)
        else if (a[e] !== low || b[e] !== high) smooth[e] = 0
      }
      for (let e = 0; e < edges.size; e++) if (flat.many[e] < 2) smooth[e] = 1
      soft.push(n("Edges", [at]), n("LayerElementSmoothing", [i32(0)], [...how("", "ByEdge", "Direct", 102), n("Smoothing", [smooth])]))
    }
    // Las normales, una por vértice si no tiene más; si no, las distintas y cuál le toca a cada esquina
    const turns = new Float64Array(one ? P.length : N.length)
    if (one) for (let u = 0; u < vertex.length; u++) for (let k = 0; k < 3; k++) turns[vertex[u] * 3 + k] = N[u * 3 + k]
    else turns.set(N)
    const layers: Node[] = [...soft, n("LayerElementNormal", [i32(0)], one ? [...how("", "ByVertice", "Direct"), n("Normals", [turns])] : [...how("", "ByPolygonVertex", "IndexToDirect"), n("Normals", [turns]), n("NormalsIndex", [facing])])]
    if (tangent) {
      const T = new Float64Array(nc * 3), B = new Float64Array(nc * 3)
      for (let k = 0; k < nc; k++) {
        const x = tangent[k * 4], y = tangent[k * 4 + 1], z = tangent[k * 4 + 2], w = tangent[k * 4 + 3], o = facing[k] * 3, nx = N[o], ny = N[o + 1], nz = N[o + 2]
        T[k * 3] = x; T[k * 3 + 1] = y; T[k * 3 + 2] = z
        B[k * 3] = (ny * z - nz * y) * w; B[k * 3 + 1] = (nz * x - nx * z) * w; B[k * 3 + 2] = (nx * y - ny * x) * w
      }
      layers.push(n("LayerElementBinormal", [i32(0)], [...how("UVMap", "ByPolygonVertex", "Direct"), n("Binormals", [B])]), n("LayerElementTangent", [i32(0)], [...how("UVMap", "ByPolygonVertex", "Direct"), n("Tangents", [T])]))
    }
    colors.forEach((c, i) => layers.push(sheet("LayerElementColor", c.data, 4, "Colors", "ColorIndex", c.name, i)))
    uv.forEach((u, i) => layers.push(sheet("LayerElementUV", u.data, 2, "UV", "UVIndex", u.name, i)))
    layers.push(n("LayerElementMaterial", [i32(0)], [...how("", slots.length > 1 ? "ByPolygon" : "AllSame", "IndexToDirect"), n("Materials", [slots.length > 1 ? Int32Array.from(slot) : Int32Array.of(0)])]))
    const kinds = layers.filter((l) => l.name !== "Edges").map((l) => [l.name, (l.props[0] as unknown as Int).v] as const), most = Math.max(...kinds.map(([, i]) => i))
    add(n("Geometry", [geo, titled(mesh.name ?? "malla", "Geometry"), "Mesh"], [
      props(), n("GeometryVersion", [i32(124)]), n("Vertices", [points]), n("PolygonVertexIndex", [polys]), ...layers,
      ...Array.from({ length: most + 1 }, (_, i) => n("Layer", [i32(i)], [n("Version", [i32(100)]), ...kinds.filter(([, k]) => k === i).map(([t]) => n("LayerElement", [], [n("Type", [t]), n("TypedIndex", [i32(i)])]))])),
    ]))
    if (solid.moves.length) {
      const shape = id()
      add(n("Deformer", [shape, titled(mesh.name ?? "gestos", "Deformer"), "BlendShape"], [n("Version", [i32(100)])]))
      link(shape, geo)
      solid.moves.forEach(({ name: label, at, d }, k) => {
        const ch = id(), form = id(), I = Int32Array.from(at), D = Float64Array.from(d, (v) => v * CM), rest = (mesh.weights?.[k] ?? 0) * 100
        add(n("Geometry", [form, titled(label, "Geometry"), "Shape"], [props(), n("Version", [i32(100)]), n("Indexes", [I]), n("Vertices", [D]), n("Normals", [new Float64Array(D.length)])]))
        add(n("Deformer", [ch, titled(label, "SubDeformer"), "BlendShapeChannel"], [n("Version", [i32(100)]), props(p("DeformPercent", "anum", rest)), n("DeformPercent", [rest]), n("FullWeights", [Float64Array.of(100)])]))
        link(ch, shape)
        link(form, ch)
        channels.push(ch)
      })
    }
    return { geo, slots, solid, channels }
  })

  // ---- los nodos
  const parents = g.parents(), joints = new Set<number>((json.skins ?? []).flatMap((s: any) => s.joints)), seen = (i: number): Quat | null => { const x = json.nodes[i]; return x.camera !== undefined ? EYE : x.extensions?.KHR_lights_punctual ? LAMP : null }
  const places = json.nodes.map((x: any, i: number) => { const l = g.local(i), look = seen(i); return x.skin !== undefined ? { t: [0, 0, 0], q: [0, 0, 0, 1] as Quat, s: [1, 1, 1] } : look ? { ...l, q: qmul(l.q, look) } : l }), attributes = new Map<number, bigint>()
  const models: bigint[] = json.nodes.map((x: any, i: number): bigint => {
    const me = id(), { t, q, s } = places[i], cam = x.camera !== undefined ? json.cameras[x.camera] : null, lamp = x.extensions?.KHR_lights_punctual ? json.extensions.KHR_lights_punctual.lights[x.extensions.KHR_lights_punctual.light] : null, kind = x.mesh !== undefined ? "Mesh" : joints.has(i) ? "LimbNode" : cam ? "Camera" : lamp ? "Light" : "Null"
    add(n("Model", [me, titled(x.name ?? `nodo ${i}`, "Model"), kind], [n("Version", [i32(232)]), props(p("InheritType", "enum", new Int(1)), p("Lcl Translation", "t", t[0] * CM, t[1] * CM, t[2] * CM), p("Lcl Rotation", "r", ...angles(q)), p("Lcl Scaling", "s", s[0], s[1], s[2]), p("DefaultAttributeIndex", "int", new Int(0))), n("MultiLayer", [i32(0)]), n("MultiTake", [i32(0)]), n("Shading", [true]), n("Culling", ["CullingOff"])]))
    if (kind === "Mesh") return me
    const a = id(), attribute = (type: string, list: Node[], flags: string): void => { add(n("NodeAttribute", [a, titled(x.name ?? "", "NodeAttribute"), type], [...(list.length ? [props(...list)] : []), n("TypeFlags", [flags]), ...(type === "Camera" || type === "Light" ? [n("GeometryVersion", [i32(124)])] : [])])); link(a, me); attributes.set(i, a) }
    if (kind === "LimbNode") attribute("LimbNode", [p("Size", "num", CM * 0.1)], "Skeleton")
    else if (kind === "Null") attribute("Null", [], "Null")
    else if (cam) { const o = cam.orthographic, r = cam.perspective?.aspectRatio ?? (o ? o.xmag / o.ymag : 16 / 9), y = cam.perspective?.yfov ?? 0.6, fovx = across(y, r), wide = 36 / 25.4; attribute("Camera", [p("AspectRatioMode", "enum", new Int(2)), p("AspectWidth", "num", 1000 * r), p("AspectHeight", "num", 1000), p("PixelAspectRatio", "num", 1), p("FilmWidth", "num", wide), p("FilmHeight", "num", wide / r), p("FilmAspectRatio", "num", r), p("ApertureMode", "enum", new Int(3)), p("GateFit", "enum", new Int(2)), p("FieldOfView", "fov", fovx / DEG), p("FieldOfViewX", "fovx", fovx / DEG), p("FieldOfViewY", "fovy", y / DEG), p("FocalLength", "anum", focal(y, r)), p("CameraProjectionType", "enum", new Int(o ? 1 : 0)), p("OrthoZoom", "num", o ? 2 * o.xmag : 1), p("NearPlane", "num", (cam.perspective?.znear ?? 0.01) * CM), p("FarPlane", "num", (cam.perspective?.zfar ?? 1e4) * CM)], "Camera") }
    else { const l = lamp!; attribute("Light", [p("LightType", "enum", new Int(l.type === "directional" ? 1 : l.type === "spot" ? 2 : 0)), p("CastLight", "bool", new Int(1)), p("Color", "acolor", ...((l.color ?? [1, 1, 1]) as [number, number, number])), p("Intensity", "anum", power(l, l.intensity)), p("DecayType", "enum", new Int(l.type === "directional" ? 0 : 2)), p("CastShadows", "bool", new Int(1)), ...(l.type === "spot" ? [p("OuterAngle", "anum", (2 * l.spot.outerConeAngle) / DEG), p("InnerAngle", "anum", (2 * (l.spot.innerConeAngle ?? 0)) / DEG)] : [])], "Light") }
    return me
  })
  models.forEach((m, i) => link(m, parents[i] < 0 ? 0n : models[parents[i]]))
  // Cada nodo con malla: su forma, sus materiales y, si la llevan huesos, cuáles tiran de cada punto
  const bind: Node[] = []
  json.nodes.forEach((x: any, i: number) => {
    if (x.mesh === undefined) return
    const s: Shape = shapes[x.mesh]
    link(s.geo, models[i])
    for (const m of s.slots) if (m >= 0) link(materials[m], models[i])
    if (x.skin === undefined || !s.solid.pull) return
    const skin = json.skins[x.skin], inverse = g.list(skin.inverseBindMatrices), me = id(), cm = (m: Mat4): Float64Array => Float64Array.from(m, (v, k) => (k >= 12 && k < 15 ? v * CM : v)), posed = (node: bigint, m: Mat4): Node => n("PoseNode", [], [n("Node", [node]), n("Matrix", [cm(m)])])
    add(n("Deformer", [me, titled(x.name ?? "piel", "Deformer"), "Skin"], [n("Version", [i32(101)]), n("Link_DeformAcuracy", [50]), n("SkinningType", ["Linear"])]))
    link(me, s.geo)
    bind.push(posed(models[i], m4.identity()))
    const tugs = pulls(s.solid.pull, skin.joints.length)
    skin.joints.forEach((j: number, k: number) => {
      const inv = Array.from(inverse.subarray(k * 16, k * 16 + 16)) as Mat4, home = m4.invert(inv), c = id(), { at, w } = tugs[k]
      bind.push(posed(models[j], home))
      if (!at.length) return
      add(n("Deformer", [c, titled(json.nodes[j].name ?? `hueso ${k}`, "SubDeformer"), "Cluster"], [n("Version", [i32(100)]), n("UserData", ["", ""]), n("Indexes", [at]), n("Weights", [w]), n("Transform", [cm(inv)]), n("TransformLink", [cm(home)])]))
      link(c, me)
      link(models[j], c)
    })
  })
  // Los de un esqueleto sin malla, también en su postura de reposo
  const bound = new Set<number>(json.nodes.flatMap((x: any) => (x.mesh !== undefined && x.skin !== undefined ? [x.skin] : [])))
  ;(json.skins ?? []).forEach((s: any, i: number) => {
    if (bound.has(i)) return
    const inverse = g.list(s.inverseBindMatrices)
    s.joints.forEach((j: number, k: number) => { const home = m4.invert(Array.from(inverse.subarray(k * 16, k * 16 + 16)) as Mat4); bind.push(n("PoseNode", [], [n("Node", [models[j]]), n("Matrix", [Float64Array.from(home, (v, c) => (c >= 12 && c < 15 ? v * CM : v))])])) })
  })
  if (bind.length) add(n("Pose", [id(), titled("postura de vínculo", "Pose"), "BindPose"], [n("Type", ["BindPose"]), n("Version", [i32(100)]), n("NbPoseNodes", [i32(bind.length)]), ...bind]))

  // ---- el movimiento
  const takes: Node[] = []
  let longest = 0
  for (const a of json.animations ?? []) {
    const tracks = g.tracks(a), aimed = g.aimed(a), end = Math.max(...[...tracks, ...aimed].map((t) => t.times[t.times.length - 1])), stack = id(), layer = id(), tick = (t: number): bigint => BigInt(Math.round(t * TICKS)), title = a.name ?? "escena"
    if (!(tracks.length + aimed.length) || !(end > 0)) continue
    longest = Math.max(longest, end)
    add(n("AnimationStack", [stack, titled(title, "AnimStack"), ""], [props(p("LocalStart", "time", 0n), p("LocalStop", "time", tick(end)), p("ReferenceStart", "time", 0n), p("ReferenceStop", "time", tick(end)))]))
    add(n("AnimationLayer", [layer, titled(title, "AnimLayer"), ""], []))
    link(layer, stack)
    takes.push(n("Take", [title], [n("FileName", [`${title}.tak`]), n("LocalTime", [0n, tick(end)]), n("ReferenceTime", [0n, tick(end)])]))
    const curve = (times: readonly number[], values: readonly number[], step: boolean, to: bigint, axis: string): void => {
      const c = id()
      add(n("AnimationCurve", [c, titled("", "AnimCurve"), ""], [n("Default", [values[0]]), n("KeyVer", [i32(4008)]), n("KeyTime", [BigInt64Array.from(times, tick)]), n("KeyValueFloat", [Float32Array.from(values)]), n("KeyAttrFlags", [Int32Array.of(step ? 2 : 24836)]), n("KeyAttrDataFloat", [Float32Array.of(0, 0, 9.419963346924634e-30, 0)]), n("KeyAttrRefCount", [Int32Array.of(times.length)])]))
      link(c, to, axis)
    }
    const group = (label: string, first: readonly number[], to: bigint, prop: string): bigint => { const c = id(), axes = first.length === 1 ? [`d|${prop}`] : ["d|X", "d|Y", "d|Z"]; add(n("AnimationCurveNode", [c, titled(label, "AnimCurveNode"), ""], [props(...axes.map((x, k) => p(x, "anum", first[k])))])); link(c, layer); link(c, to, prop); return c }
    for (const t of tracks) {
      if (t.path === "weights") {
        const s: Shape = shapes[json.nodes[t.node].mesh]
        s.channels.forEach((ch, k) => { const v = Array.from(t.times, (_, i) => t.values[i * t.width + k] * 100); curve(Array.from(t.times), v, t.step, group("DeformPercent", [v[0]], ch, "DeformPercent"), "d|DeformPercent") })
        continue
      }
      if (json.nodes[t.node].skin !== undefined) continue
      const times = timesFor(t), look = seen(t.node), rows = turned(t, times, look), [label, prop] = { translation: ["T", "Lcl Translation"], rotation: ["R", "Lcl Rotation"], scale: ["S", "Lcl Scaling"] }[t.path], c = group(label, rows[0], models[t.node], prop)
      for (const k of [0, 1, 2]) curve(times, rows.map((r) => r[k]), t.step, c, ["d|X", "d|Y", "d|Z"][k])
    }
    // Lo que cambia de una cámara, de una luz o de un material: glTF lo señala por su sitio en el archivo
    for (const { to, times, values, width, step } of aimed) {
      const [, kind, which, field] = /\/(cameras|lights|materials)\/(\d+)\/(.+)$/.exec(to) ?? [], k = Number(which), T = Array.from(times), at = (i: number, c = 0): number => values[i * width + c]
      const single = (to: bigint, prop: string, v: number[]): void => curve(T, v, step, group(prop, [v[0]], to, prop), `d|${prop}`), three = (to: bigint, prop: string, scale = 1): void => { const c = group(prop, [0, 1, 2].map((x) => at(0, x) * scale), to, prop); for (const x of [0, 1, 2]) curve(T, T.map((_, i) => at(i, x) * scale), step, c, ["d|X", "d|Y", "d|Z"][x]) }
      if (kind === "cameras" && field === "perspective/yfov") json.nodes.forEach((x: any, i: number) => { if (x.camera === k) { const r = json.cameras[k].perspective.aspectRatio ?? 16 / 9; single(attributes.get(i)!, "FocalLength", T.map((_, j) => focal(at(j), r))) } })
      else if (kind === "lights") json.nodes.forEach((x: any, i: number) => { if (x.extensions?.KHR_lights_punctual?.light === k) field === "color" ? three(attributes.get(i)!, "Color") : field === "intensity" && single(attributes.get(i)!, "Intensity", T.map((_, j) => power(json.extensions.KHR_lights_punctual.lights[k], at(j)))) })
      else if (kind === "materials" && materials[k] !== undefined) {
        if (field === "pbrMetallicRoughness/baseColorFactor") { three(materials[k], "DiffuseColor"); if (T.some((_, i) => at(i, 3) !== at(0, 3))) single(materials[k], "TransparencyFactor", T.map((_, i) => 1 - at(i, 3))) }
        else if (field === "emissiveFactor") three(materials[k], "EmissiveColor")
        else if (/emissiveStrength$/.test(field)) single(materials[k], "EmissiveFactor", T.map((_, i) => at(i)))
      }
    }
  }

  const stamp = "01/01/1970 00:00:00.000", said = `Kulture ${VERSION}`, saved = (who: string): Node[] => [p(who, "cmp"), p(`${who}|ApplicationVendor`, "text", "Kulture"), p(`${who}|ApplicationName`, "text", "Kulture"), p(`${who}|ApplicationVersion`, "text", VERSION), p(`${who}|DateTime_GMT`, "date", stamp)]
  return writeFBX([
    n("FBXHeaderExtension", [], [n("FBXHeaderVersion", [i32(1003)]), n("FBXVersion", [i32(7400)]), n("EncryptionType", [i32(0)]), n("CreationTimeStamp", [], [n("Version", [i32(1000)]), ...(["Year", "Month", "Day", "Hour", "Minute", "Second", "Millisecond"] as const).map((k, i) => n(k, [i32([1970, 1, 1, 10, 0, 0, 0][i])]))]), n("Creator", [said]),
      n("SceneInfo", [titled("GlobalInfo", "SceneInfo"), "UserData"], [n("Type", ["UserData"]), n("Version", [i32(100)]), n("MetaData", [], [n("Version", [i32(100)]), ...["Title", "Subject", "Author", "Keywords", "Revision", "Comment"].map((k) => n(k, [k === "Title" ? name : ""]))]), props(p("DocumentUrl", "url", `/${plain(name)}.fbx`), p("SrcDocumentUrl", "url", `/${plain(name)}.fbx`), ...saved("Original"), p("Original|FileName", "text", `/${plain(name)}.fbx`), ...saved("LastSaved"))])]),
    // El identificador casa con esta fecha y con el pie que pone writeFBX: quien los comprueba da por estropeado un archivo sin él
    n("FileId", [Uint8Array.from([0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1])]), n("CreationTime", ["1970-01-01 10:00:00:000"]), n("Creator", [said]),
    n("GlobalSettings", [], [n("Version", [i32(1000)]), props(p("UpAxis", "int", new Int(1)), p("UpAxisSign", "int", new Int(1)), p("FrontAxis", "int", new Int(2)), p("FrontAxisSign", "int", new Int(1)), p("CoordAxis", "int", new Int(0)), p("CoordAxisSign", "int", new Int(1)), p("OriginalUpAxis", "int", new Int(-1)), p("OriginalUpAxisSign", "int", new Int(1)), p("UnitScaleFactor", "num", 1), p("OriginalUnitScaleFactor", "num", 1), p("AmbientColor", "color", 0, 0, 0), p("DefaultCamera", "text", "Producer Perspective"), p("TimeMode", "enum", new Int(6)), p("TimeSpanStart", "time", 0n), p("TimeSpanStop", "time", BigInt(Math.round((longest || 1) * TICKS))), p("CustomFrameRate", "num", 30))]),
    n("Documents", [], [n("Count", [i32(1)]), n("Document", [999n, name, "Scene"], [props(p("SourceObject", "object"), p("ActiveAnimStackName", "text", json.animations?.[0]?.name ?? "")), n("RootNode", [0n])])]),
    n("References"),
    n("Definitions", [], [n("Version", [i32(100)]), n("Count", [i32(Object.values(count).reduce((s, v) => s + v, 0))]), ...Object.entries(count).map(([k, v]) => n("ObjectType", [k], [n("Count", [i32(v)])]))]),
    n("Objects", [], objects), n("Connections", [], links), n("Takes", [], [n("Current", [json.animations?.[0]?.name ?? ""]), ...takes]),
  ])
}
/** Lo que abarca de ancho una cámara que de alto abarca `y`, y su focal en una película de 36 mm. */
const across = (y: number, ratio: number): number => 2 * Math.atan(Math.tan(y / 2) * ratio), focal = (y: number, ratio: number): number => 18 / Math.tan(across(y, ratio) / 2)
/** La fuerza de una luz: 100 es un vatio o, en un sol, un vatio por metro cuadrado. */
const power = (l: any, v: number): number => (l.type === "directional" ? (100 * v) / 683 : (100 * v * 4 * Math.PI) / 683)
/** De cada hueso, los vértices de los que tira y cuánto. Lo de cada vértice suma uno, y uno sin huesos va con el primero. */
function pulls({ idx, w }: NonNullable<Solid["pull"]>, bones: number): { at: Int32Array; w: Float64Array }[] {
  const many = new Int32Array(bones), nv = w.length / 4, each = (say: (v: number, bone: number, much: number) => void): void => {
    for (let v = 0; v < nv; v++) {
      const o = v * 4, sum = w[o] + w[o + 1] + w[o + 2] + w[o + 3]
      if (!(sum > 0)) say(v, 0, 1)
      else for (let k = 0; k < 4; k++) if (w[o + k] > 0) say(v, idx[o + k], w[o + k] / sum)
    }
  }
  each((_, b) => many[b]++)
  const out = Array.from(many, (c) => ({ at: new Int32Array(c), w: new Float64Array(c) }))
  many.fill(0)
  each((v, b, much) => { out[b].at[many[b]] = v; out[b].w[many[b]++] = much })
  return out
}
/** Una pista, en los números de FBX: centímetros, grados y escala. */
function turned(t: Track, times: readonly number[], look: Quat | null): number[][] {
  let near: number[] | undefined
  return times.map((s) => { const v = valueAt(t, s); return t.path === "translation" ? v.map((x) => x * CM) : t.path === "scale" ? v : (near = angles(look ? qmul(v as Quat, look) : (v as Quat), near)) })
}
