// Un USD, contado como glTF, igual que el FBX: aquí se traduce y Kulture lo mete en la escena por el camino de siempre. Lee texto, binario y
// paquetes .usdz, con sus capas, referencias, variantes, huesos, gestos, copias, luces, cámaras y animaciones.

import { createHash } from "node:crypto"
import { posix } from "node:path"
import { type Mat4, type Vec3, DEG, m4, v3 } from "../math/vec.ts"
import { type Quat, QI, qaxis, qfromAxes, qmul, qnorm, qrot, qslerp } from "../rig/rig.ts"
import { capsule, cylinder, uvSphere } from "../mesh/primitives.ts"
import { type Cut, concave, quadFan } from "./fans.ts"
import { Glb, trs } from "./glb-make.ts"
import { isWebP } from "./image.ts"
import { unzip } from "./zipfile.ts"
import { type Layer, type Value, readLayer } from "./usd-read.ts"
import { type Node, type Read, Stage } from "./usd-stage.ts"
import { blackbody } from "../render/tone.ts"

type Bytes = { readonly where: string; readonly bytes: Buffer }
/** Vatios por candela, como los cuenta la entrada de glTF. */
const LUMENS = 683, FAR = 200, SHAPES = new Set(["Mesh", "Cube", "Sphere", "Cylinder", "Cone", "Capsule", "Plane"]), LIGHTS = new Set(["SphereLight", "RectLight", "DiskLight", "CylinderLight", "DistantLight"])
const isList = (v: unknown): v is ArrayLike<number> => typeof v === "object" && v !== null && "length" in v
const isImage = (b: Buffer): boolean => b[0] === 0x89 || (b[0] === 0xff && b[1] === 0xd8) || isWebP(b)

/** Pasa un USD a los bytes de un GLB. `open`: lo que abre un archivo de al lado, o nada si no está o se sale de la carpeta. */
export function usdToGLB(bytes: Buffer, file: string, cut: Cut, open: (ref: string, from: string) => Bytes | null): { glb: Buffer; notes: string[] } {
  // ---- los archivos: los de fuera, y los que van dentro de un paquete («paquete.usdz[dentro.usdc]»)
  const packs = new Map<string, Map<string, () => Buffer>>(), layers = new Map<string, { layer: Layer; where: string } | null>()
  const unpack = (b: Buffer, where: string): string => { const files = unzip(b), first = [...files.keys()].find((k) => /\.usd[ac]?$/i.test(k)); packs.set(where, files); if (!first) throw new Error("el paquete no lleva ninguna escena"); return `${where}[${first}]` }
  const find = (ref: string, from: string): Bytes | null => {
    const inner = /^(.*)\[([^\]]*)\]$/.exec(from), pack = inner && packs.get(inner[1])
    if (!pack) return open(ref, from)
    for (const name of [posix.normalize(posix.join(posix.dirname(inner[2]), ref)), posix.normalize(ref)]) { const got = pack.get(name); if (got) return { where: `${inner[1]}[${name}]`, bytes: got() } }
    return null
  }
  const layerOf = (b: Bytes): { layer: Layer; where: string } => { if (b.bytes.readUInt32LE(0) !== 0x04034b50) return { layer: readLayer(b.bytes), where: b.where }; const where = unpack(b.bytes, b.where); return { layer: readLayer(packs.get(b.where)!.get(where.slice(b.where.length + 1, -1))!()), where } }
  if (bytes.length < 8) throw new Error("está vacío")
  const first = layerOf({ where: file, bytes }), stage = new Stage(first.layer, first.where, (asset, from) => { const key = `${from}|${asset}`; let got = layers.get(key); if (got === undefined) { const b = find(asset, from); layers.set(key, (got = b && layerOf(b))) } return got })

  const { notes } = stage, out = new Glb(), { json } = out, meta = stage.meta, num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d)
  // ---- medidas: glTF va en metros, con Y arriba; USD, en centímetros si no se dice
  const metre = num(meta.metersPerUnit, 0.01), basis: Quat = meta.upAxis === "Z" ? qaxis([1, 0, 0], -90) : QI, tps = num(meta.timeCodesPerSecond, num(meta.framesPerSecond, 24)) || 24
  // Blender escribe el sol con la cuarta parte de su fuerza y la mitad de su ángulo
  const blender = /^Blender v/.test(String(meta.doc ?? meta.documentation ?? ""))
  /** Los mismos datos, una sola vez. */
  const once = new Map<string, number>(), add: Glb["add"] = (a, type, bounds) => { const k = `${type}${createHash("sha1").update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest("base64")}${a.constructor.name}`; let i = once.get(k); if (i === undefined) once.set(k, (i = out.add(a, type, bounds))); return i }

  // ---- valores en un instante
  let start = num(meta.startTimeCode, NaN)
  const at = (r: Read | null, t = start): Value | undefined => {
    if (!r?.samples || !r.samples.times.length) return r?.value
    const { times: T, values: V } = r.samples, n = T.length
    if (!(t > T[0])) return V[0]
    if (t >= T[n - 1]) return V[n - 1]
    let a = 0, b = n - 1
    while (b - a > 1) { const m = (a + b) >> 1; if (T[m] <= t) a = m; else b = m }
    const p = V[a], q = V[b], u = (t - T[a]) / (T[b] - T[a])
    if (typeof p === "number" && typeof q === "number" && !/^(int|uint|bool)/.test(r.type)) return p + (q - p) * u
    if (!isList(p) || !isList(q) || p.length !== q.length || typeof p[0] !== "number" || /^u?int/.test(r.type)) return p
    const mix = new Array<number>(p.length)
    if (/^quat/.test(r.type)) for (let i = 0; i < p.length; i += 4) { const x = qslerp([p[i], p[i + 1], p[i + 2], p[i + 3]], [q[i], q[i + 1], q[i + 2], q[i + 3]], u); for (let k = 0; k < 4; k++) mix[i + k] = x[k] }
    else for (let i = 0; i < p.length; i++) mix[i] = p[i] + (q[i] - p[i]) * u
    return mix
  }
  const list = (n: Node, name: string, t?: number): ArrayLike<number> => { const v = at(n.read(name), t); return isList(v) ? v : [] }, words = (n: Node, name: string): string[] => { const v = at(n.read(name)); return Array.isArray(v) ? (v as unknown[]).filter((x) => typeof x === "string") : [] }
  const one = (n: Node, name: string, d: number): number => { const v = at(n.read(name)); return typeof v === "boolean" ? +v : num(v, d) }, word = (n: Node, name: string, d = ""): string => { const v = at(n.read(name)); return typeof v === "string" ? v : d }
  const three = (n: Node, name: string, d: Vec3): Vec3 => { const v = at(n.read(name)); return isList(v) && v.length >= 3 ? [v[0], v[1], v[2]] : d }

  // ---- dónde está cada pieza
  type Place = { t: Vec3; q: Quat; s: Vec3 }
  type Op = { kind: string; read: Read; back: boolean }
  const opsOf = new Map<Node, { ops: Op[]; reset: boolean }>(), ops = (n: Node): { ops: Op[]; reset: boolean } => {
    let got = opsOf.get(n)
    if (!got) {
      const order = words(n, "xformOpOrder"), reset = order.lastIndexOf("!resetXformStack!")
      got = { reset: reset >= 0, ops: order.slice(reset + 1).flatMap((w) => { const back = w.startsWith("!invert!"), name = back ? w.slice(8) : w, read = n.read(name); return read ? [{ kind: name.split(":")[1] ?? "", read, back }] : [] }) }
      opsOf.set(n, got)
    }
    return got
  }
  const spun = (kind: string, v: Value | undefined): Quat => {
    if (kind === "orient") return isList(v) ? qnorm([v[0], v[1], v[2], v[3]]) : QI
    const axes = kind.slice(6), a = isList(v) ? v : [num(v, 0)]
    // «rotateXYZ» gira primero en X; los ángulos van siempre en el orden x, y, z
    return [...axes].reduce((q: Quat, c) => { const k = "XYZ".indexOf(c), e: Vec3 = [0, 0, 0]; e[k] = 1; return qmul(qaxis(e, a.length > 1 ? a[k] : a[0]), q) }, QI)
  }
  /** Sitio, giro y tamaño de una pieza en un instante, ya en metros. */
  const place = (n: Node, t: number, top: boolean): Place & { bent?: Mat4 } => {
    const { ops: all } = ops(n), order = all.map((o) => (o.kind === "translate" ? 0 : o.kind.startsWith("rotate") || o.kind === "orient" ? 1 : o.kind === "scale" ? 2 : 9))
    let p: Place & { bent?: Mat4 } = { t: [0, 0, 0], q: QI, s: [1, 1, 1] }
    const vec = (v: Value | undefined, d: number): Vec3 => (isList(v) && v.length >= 3 ? [v[0], v[1], v[2]] : [d, d, d])
    if (order.every((o, i) => o < 9 && !all[i].back && (i === 0 || o >= order[i - 1]) && (o !== 2 || i === order.length - 1))) {
      // Lo de siempre: mover, girar y escalar, por ese orden
      for (const { kind, read } of all) { const v = at(read, t); if (kind === "translate") p.t = v3.add(p.t, v3.scale(vec(v, 0), metre)); else if (kind === "scale") p.s = vec(v, 1); else p.q = qmul(p.q, spun(kind, v)) }
      p.q = qnorm(p.q)
    } else {
      let M = m4.identity()
      for (const { kind, read, back } of all) {
        const v = at(read, t)
        let m: Mat4 = kind === "transform" ? (isList(v) && v.length === 16 ? (Array.from(v) as Mat4) : m4.identity()) : kind === "translate" ? trs(vec(v, 0), QI, [1, 1, 1]) : kind === "scale" ? trs([0, 0, 0], QI, vec(v, 1)) : trs([0, 0, 0], spun(kind, v), [1, 1, 1])
        if (back) m = m4.invert(m)
        M = m4.mul(M, m)
      }
      for (const k of [12, 13, 14]) M[k] *= metre
      p = apart(M)
    }
    return top ? { ...p, t: qrot(basis, p.t), q: qnorm(qmul(basis, p.q)), ...(p.bent ? { bent: m4.mul(trs([0, 0, 0], basis, [1, 1, 1]), p.bent) } : {}) } : p
  }
  const write = (x: any, p: Place & { bent?: Mat4 }): void => {
    if (p.bent) { x.matrix = p.bent; return }
    if (v3.len(p.t) > 0) x.translation = p.t
    if (p.q.some((v, k) => Math.abs(v - QI[k]) > 1e-12)) x.rotation = p.q
    if (p.s.some((v) => Math.abs(v - 1) > 1e-12)) x.scale = p.s
  }

  // ---- materiales
  const pictures = new Map<string, number | null>(), painted = new Map<string, number>()
  /** De dónde sale de verdad un valor: por interfaces de material y grafos de nodos, hasta un número o hasta el nodo que lo calcula. */
  const source = (n: Node, name: string, deep = 0): { read?: Read; node?: Node; port?: string } => {
    const [to] = n.to(name), dot = to?.lastIndexOf(".") ?? -1, from = to ? stage.at(dot > 0 ? to.slice(0, dot) : to) : null, port = to && dot > 0 ? to.slice(dot + 1) : "outputs:out"
    if (from && deep < 20) { if (from.type === "Shader" && from.read("info:id")) return { node: from, port }; const s = source(from, port, deep + 1); if (s.node || s.read) return s }
    const read = n.read(name)
    return read ? { read } : {}
  }
  const picture = (n: Node): number | null => {
    const s = source(n, "inputs:file"), r = s.read ?? n.read("inputs:file"), named = String(at(r) ?? "").replace(/<UDIM>/i, () => { notes.add("Trae texturas en varias losetas (UDIM): solo se importa la primera."); return "1001" })
    if (!r || !named) return null
    const key = `${r.where}|${named}`, known = pictures.get(key)
    if (known !== undefined) return known
    const got = find(named, r.where)
    let i: number | null = null
    if (!got) notes.add(`Falta la imagen "${named.slice(0, 80)}": queda su color liso.`)
    else if (!isImage(got.bytes)) notes.add(`La imagen "${posix.basename(named)}" va en un formato que Kulture no lee: queda su color liso.`)
    else {
      const wrap = (w: string): number => ({ clamp: 33071, black: 33071, mirror: 33648 })[word(n, w)] ?? 10497, ways = { wrapS: wrap("inputs:wrapS"), wrapT: wrap("inputs:wrapT") }
      let sampler = json.samplers.findIndex((x: any) => x.wrapS === ways.wrapS && x.wrapT === ways.wrapT)
      if (sampler < 0) sampler = json.samplers.push(ways) - 1
      json.images.push({ name: posix.basename(named).replace(/\.\w+$/, ""), bufferView: out.view(got.bytes), mimeType: got.bytes[0] === 0x89 ? "image/png" : isWebP(got.bytes) ? "image/webp" : "image/jpeg" })
      i = json.textures.push({ source: json.images.length - 1, sampler }) - 1
    }
    pictures.set(key, i)
    return i
  }
  /** Una foto: cuál, cómo va colocada, por cuánto se multiplica y qué juego de UV pide. */
  const photo = (n: Node, port: string): { info: any; gain: Vec3; port: string; uv: string } | null => {
    const id = word(n, "info:id"), next = (name: string): ReturnType<typeof photo> => { const s = source(n, name); return s.node ? photo(s.node, s.port ?? "") : null }
    // Los que solo pasan la foto a otro, retocada
    if (/normalmap|separate|extract|convert|multiply|saturate|invert|swizzle/i.test(id)) return next("inputs:in") ?? next("inputs:in1")
    if (id !== "UsdUVTexture" && !/_(tiled)?image_|^ND_UsdUVTexture/.test(id)) return null
    const index = picture(n)
    if (index === null) return null
    const info: any = { index }, g = three(n, "inputs:scale", [1, 1, 1])
    let uv = "st"
    for (let s = source(n, n.names.includes("inputs:st") ? "inputs:st" : "inputs:texcoord"), k = 0; s.node && k < 6; k++) {
      const x = s.node, kind = word(x, "info:id")
      if (/transform2d|place2d/i.test(kind)) {
        const pair = (name: string, d: number): [number, number] => { const v = at(source(x, name).read ?? null); return isList(v) ? [v[0], v[1]] : [d, d] }, r = num(at(source(x, "inputs:rotation").read ?? null), 0) * DEG, z = pair("inputs:scale", 1), o = pair("inputs:translation", 0), c = Math.cos(r), q = Math.sin(r)
        // En glTF la v va hacia abajo
        info.extensions = { KHR_texture_transform: { offset: [o[0] - q * z[1], 1 - o[1] - c * z[1]], rotation: r, scale: z } }
        s = source(x, "inputs:in")
      } else { const v = at(source(x, "inputs:varname").read ?? source(x, "inputs:geomprop").read ?? null); if (typeof v === "string" && v) uv = v; break }
    }
    return { info, gain: g, port, uv }
  }
  /** Los nombres de cada cosa en los tres sombreadores que se encuentran por ahí. */
  const NAMES: Record<string, string[]> = { color: ["diffuseColor", "base_color"], metallic: ["metallic", "metalness", "base_metalness"], roughness: ["roughness", "specular_roughness"], glow: ["emissiveColor", "emission_color"], glowing: ["emission", "emission_luminance"], normal: ["normal", "geometry_normal"], opacity: ["opacity", "geometry_opacity"], ior: ["ior", "specular_IOR", "specular_ior"], coat: ["clearcoat", "coat", "coat_weight"], coatRough: ["clearcoatRoughness", "coat_roughness"], base: ["base", "base_weight"], glass: ["transmission", "transmission_weight"], cut: ["opacityThreshold"] }
  const uvOf = new Map<number, string>()
  const paint = (path: string): number | undefined => {
    const m = stage.at(path)
    if (!m) return undefined
    const known = painted.get(path)
    if (known !== undefined) return known
    const s = ["outputs:surface", ...m.names.filter((x) => /^outputs:.*surface$/.test(x) && x !== "outputs:surface")].map((x) => source(m, x).node).find(Boolean), id = s ? word(s, "info:id") : "", x: any = { name: label(m), doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.18, 0.18, 0.18, 1], metallicFactor: 0, roughnessFactor: 0.5 } }, own: any = {}, ext: any = {}, p = x.pbrMetallicRoughness
    if (!s) notes.add(`El material "${label(m)}" no tiene una superficie que se entienda: queda gris.`)
    else {
      if (!/UsdPreviewSurface|standard_surface|open_pbr/i.test(id)) notes.add(`El material "${label(m)}" usa el sombreador «${id}»: se toma lo que se parece a color, metal y rugosidad.`)
      const has = (what: string): string | undefined => NAMES[what].map((k) => `inputs:${k}`).find((k) => s.names.includes(k)), get = (what: string): ReturnType<typeof source> => { const k = has(what); return k ? source(s, k) : {} }
      const val = (what: string, d: number): number => { const v = at(get(what).read ?? null); return isList(v) ? num(v[0], d) : num(v, d) }, rgb = (what: string, d: Vec3): Vec3 => { const v = at(get(what).read ?? null); return isList(v) && v.length >= 3 ? [v[0], v[1], v[2]] : d }, pic = (what: string): ReturnType<typeof photo> => { const g = get(what); if (!g.node) return null; const got = photo(g.node, g.port ?? ""); if (!got && !/Texture|image/i.test(word(g.node, "info:id"))) notes.add(`El material "${label(m)}" calcula su ${what} con nodos, que no se importan.`); return got }
      const said = /UsdPreviewSurface/.test(id), color = pic("color"), base = val("base", 1), rough = pic("roughness"), metal = pic("metallic"), glow = pic("glow"), bump = pic("normal"), see = pic("opacity"), solid = Math.max(0, Math.min(1, val("opacity", 1))), cut = val("cut", 0), glass = said ? 0 : val("glass", 0)
      p.baseColorFactor = [...(color ? color.gain : v3.scale(rgb("color", said ? [0.18, 0.18, 0.18] : [0.8, 0.8, 0.8]), base)).map((v) => Math.max(0, Math.min(1, v))), see ? 1 : solid]
      p.metallicFactor = metal ? 1 : Math.max(0, Math.min(1, val("metallic", 0)))
      p.roughnessFactor = rough ? 1 : Math.max(0, Math.min(1, val("roughness", said ? 0.5 : 0.3)))
      if (color) p.baseColorTexture = color.info
      const wrong = (q: { port: string } | null, good: RegExp): boolean => !!q && !good.test(q.port)
      if (rough) own.roughness = rough.info
      if (metal) own.metallic = metal.info
      // La rugosidad se lee del verde y el metal del azul: si no están ahí, la foto tiene que ser gris
      if ((rough && metal && rough.info.index === metal.info.index && (wrong(rough, /:(g|out\w*)$/) || wrong(metal, /:(b|out\w*)$/)))) notes.add(`El material "${label(m)}" guarda la rugosidad y el metal en canales poco usuales de su foto: revísalos.`)
      if (bump) x.normalTexture = { ...bump.info, scale: Math.abs(bump.gain[0]) / (bump.gain[0] === 1 ? 1 : 2) || 1 }
      const light = v3.scale(glow ? (glow.gain.every((v) => v === 1) ? [1, 1, 1] : glow.gain) : rgb("glow", said ? [0, 0, 0] : [1, 1, 1]), said ? 1 : val("glowing", 0)), top = Math.max(1, ...light)
      if (glow) x.emissiveTexture = glow.info
      if (light.some((v) => v > 0)) { x.emissiveFactor = light.map((v) => Math.max(0, v) / top); if (top > 1) ext.KHR_materials_emissive_strength = { emissiveStrength: top } }
      if (see && color && see.info.index === color.info.index) x.alphaMode = cut > 0 ? "MASK" : "BLEND"
      else if (see) own.opacity = see.info
      else if (solid < 0.999) x.alphaMode = "BLEND"
      if (cut > 0 && x.alphaMode) x.alphaCutoff = cut
      if (has("ior")) ext.KHR_materials_ior = { ior: val("ior", 1.5) }
      if (val("coat", 0) > 0) ext.KHR_materials_clearcoat = { clearcoatFactor: Math.min(1, val("coat", 0)), clearcoatRoughnessFactor: Math.max(0, Math.min(1, val("coatRough", 0.01))) }
      if (glass > 0) ext.KHR_materials_transmission = { transmissionFactor: Math.min(1, glass) }
      const uv = (color ?? bump ?? rough ?? metal ?? glow ?? see)?.uv
      if (Object.keys(own).length) x.extras = { kulture: own }
      if (Object.keys(ext).length) x.extensions = ext
      if (uv) x.uv = uv
    }
    // El mismo material traído varias veces es uno
    const { uv, ...clean } = x, same = json.materials.findIndex((o: any, i: number) => (uvOf.get(i) ?? "st") === (uv ?? "st") && JSON.stringify(o) === JSON.stringify(clean)), i = same >= 0 ? same : json.materials.push(clean) - 1
    uvOf.set(i, uv ?? "st")
    painted.set(path, i)
    return i
  }
  /** El material de una pieza: el suyo, o el del más cercano de los que la llevan. */
  const bound = (n: Node): string | undefined => {
    let got: string | undefined
    for (let p: Node | null = n; p; p = p.parent) for (const k of ["material:binding:preview", "material:binding", "material:binding:full"]) {
      const [to] = p.to(k)
      if (to && (!got || p.read(k)?.meta.bindMaterialAs === "strongerThanDescendants")) { got = to; break }
    }
    return got
  }

  // ---- esqueletos
  type Skel = { node: Node; joints: string[]; nodes: number[]; bind: Mat4[]; rest: Mat4[]; moves: Node | null }
  const skeletons = new Map<string, Skel>()
  const near = (n: Node, rel: string): Node | null => { for (let p: Node | null = n; p; p = p.parent) { const [to] = p.to(rel); if (to) return stage.at(to) } return null }
  const matrices = (v: ArrayLike<number>): Mat4[] => Array.from({ length: Math.floor(v.length / 16) }, (_, i) => { const m = Array.from({ length: 16 }, (_x, k) => v[i * 16 + k]) as Mat4; for (const k of [12, 13, 14]) m[k] *= metre; return m })
  const skeleton = (n: Node, holder: number): void => {
    const joints = words(n, "joints"), index = new Map(joints.map((j, i) => [j, i])), up = joints.map((j) => { let p = j; while (p.includes("/")) { p = p.slice(0, p.lastIndexOf("/")); const i = index.get(p); if (i !== undefined) return i } return -1 })
    let bind = matrices(list(n, "bindTransforms")), rest = matrices(list(n, "restTransforms"))
    if (!joints.length || (bind.length < joints.length && rest.length < joints.length)) return void notes.add(`El esqueleto "${label(n)}" está incompleto y no se importa.`)
    if (rest.length < joints.length) rest = joints.map((_, i) => (up[i] < 0 ? bind[i] : m4.mul(m4.invert(bind[up[i]]), bind[i])))
    if (bind.length < joints.length) { bind = []; joints.forEach((_, i) => { bind[i] = up[i] < 0 ? rest[i] : m4.mul(bind[up[i]] ?? m4.identity(), rest[i]) }) }
    const moves = near(n, "skel:animationSource"), names = words(n, "jointNames"), nodes = joints.map((j, i) => json.nodes.push({ name: names[i] || j.slice(j.lastIndexOf("/") + 1) }) - 1), pose = moves ? posed(moves, joints, rest) : null
    joints.forEach((_, i) => { write(json.nodes[nodes[i]], pose ? pose(start)[i] : apart(rest[i])); (json.nodes[up[i] < 0 ? holder : nodes[up[i]]].children ??= []).push(nodes[i]) })
    skeletons.set(n.path, { node: n, joints, nodes, bind, rest, moves })
  }
  /** Las articulaciones en un instante: lo que diga la animación y, lo que no diga, el reposo. */
  const posed = (a: Node, joints: readonly string[], rest: readonly Mat4[]): ((t: number) => Place[]) => {
    const own = new Map(words(a, "joints").map((j, i) => [j, i])), still = rest.map((m) => apart(m)), T = a.read("translations"), R = a.read("rotations"), Z = a.read("scales")
    return (t) => {
      const [v, q, s] = [T, R, Z].map((r) => { const x = at(r, t); return isList(x) ? x : [] })
      return joints.map((j, k) => {
        const i = own.get(j), d = still[k]
        if (i === undefined) return d
        return { t: v.length >= i * 3 + 3 ? [v[i * 3] * metre, v[i * 3 + 1] * metre, v[i * 3 + 2] * metre] : d.t, q: q.length >= i * 4 + 4 ? qnorm([q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3]]) : d.q, s: s.length >= i * 3 + 3 ? [s[i * 3], s[i * 3 + 1], s[i * 3 + 2]] : d.s }
      })
    }
  }

  // ---- mallas
  type Built = { mesh: number; skin?: number; shapes?: { names: string[]; from: Node }; film?: { times: number[] } }
  const built = new Map<string, Built | null>(), meshes = new Map<string, number>()
  type Raw = { P: ArrayLike<number>; counts: ArrayLike<number>; index: ArrayLike<number>; N?: Spread | null; U?: Spread | null; smooth?: boolean }
  /** Un valor por esquina: dónde está el de cada una. */
  type Spread = { data: ArrayLike<number>; at: (corner: number, vertex: number, face: number) => number }
  const spread = (n: Node, name: string, width: number): Spread | null => {
    const r = n.read(name), data = at(r)
    if (!r || !isList(data) || data.length < width) return null
    const I = list(n, `${name}:indices`), how = r.meta.interpolation ?? (name === "normals" ? "vertex" : "constant"), slot = (c: number, v: number, f: number): number => (how === "faceVarying" ? c : how === "vertex" || how === "varying" ? v : how === "uniform" ? f : 0)
    return { data, at: I.length ? (c, v, f) => { const k = I[slot(c, v, f)]; return (k + 1) * width <= data.length ? k : -1 } : (c, v, f) => { const k = slot(c, v, f); return (k + 1) * width <= data.length ? k : -1 } }
  }
  const solid = (n: Node): Raw | null => {
    const axis = word(n, "axis", "Z"), r = one(n, "radius", n.type === "Capsule" ? 0.5 : 1), h = one(n, "height", n.type === "Capsule" ? 1 : 2), z = one(n, "size", 2) / 2
    if (n.type === "Cube" || n.type === "Plane") {
      const w = n.type === "Plane" ? one(n, "width", 2) / 2 : z, l = n.type === "Plane" ? one(n, "length", 2) / 2 : z
      const P = n.type === "Plane" ? [-w, -l, 0, w, -l, 0, w, l, 0, -w, l, 0] : [-z, -z, -z, z, -z, -z, z, z, -z, -z, z, -z, -z, -z, z, z, -z, z, z, z, z, -z, z, z]
      return { P: n.type === "Plane" ? aimed(P, axis) : P, counts: n.type === "Plane" ? [4] : [4, 4, 4, 4, 4, 4], index: n.type === "Plane" ? [0, 1, 2, 3] : [0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6, 3, 0, 4, 7] }
    }
    const m = n.type === "Sphere" ? uvSphere(r) : n.type === "Capsule" ? capsule(r, h + 2 * r) : cylinder({ radius: r, height: h, ...(n.type === "Cone" ? { radiusTop: 0 } : {}) } as Parameters<typeof cylinder>[0]), b = m.bbox(), mid = v3.scale(v3.add(b.min, b.max), 0.5)
    return { P: aimed(Array.from(m.P, (v, i) => v - mid[i % 3]), axis), counts: Array.from({ length: m.FO.length - 1 }, (_, i) => m.FO[i + 1] - m.FO[i]), index: Array.from(m.FV), smooth: true }
  }
  const shape = (n: Node): Built | null => {
    const subsets = n.kids.filter((k) => k.type === "GeomSubset" && word(k, "elementType", "face") === "face" && (k.to("material:binding").length || word(k, "familyName") === "materialBind")), paths = [bound(n), ...subsets.map((k) => k.to("material:binding")[0] ?? bound(n))], paints = paths.map((p) => (p ? paint(p) : undefined))
    const skel = n.read("primvars:skel:jointIndices") || n.to("skel:blendShapeTargets").length ? near(n, "skel:skeleton") : null, sk = skel && skeletons.get(skel.path), key = `${n.key}|${paints}|${sk ? skel!.path : ""}`, known = built.get(key)
    if (known !== undefined) return known
    built.set(key, null)
    const raw: Raw | null = n.type === "Mesh" ? { P: list(n, "points"), counts: list(n, "faceVertexCounts"), index: list(n, "faceVertexIndices"), N: spread(n, "primvars:normals", 3) ?? spread(n, "normals", 3) } : solid(n)
    if (!raw || !raw.P.length || !raw.index.length) return null
    const { P: V, index } = raw, nv = Math.floor(V.length / 3), flip = word(n, "orientation") === "leftHanded", holes = new Set(Array.from(list(n, "holeIndices"))), scheme = word(n, "subdivisionScheme", "catmullClark"), wants = uvOf.get(paints.find((p) => p !== undefined) ?? -1) ?? "st"
    if (n.type === "Mesh") {
      const sets = n.names.filter((k) => /^primvars:[^:]+$/.test(k) && /^(texCoord|float|half|double)2[fhd]?\[\]$/.test(n.read(k)?.type ?? "")), main = sets.find((k) => k === `primvars:${wants}`) ?? sets.find((k) => k === "primvars:st") ?? sets[0]
      raw.U = main ? spread(n, main, 2) : null
      // Una superficie de subdivisión no trae normales: se ve suave
      if (!raw.N && scheme !== "none") { raw.smooth = true; if (n.read("subdivisionScheme")) notes.add(`"${label(n)}" es una superficie de subdivisión y llega con su malla de control: modifier.add { kind: "subdivision" } la afina.`) }
    }
    if (n.names.some((k) => k === "primvars:displayColor") && !paths[0] && !subsets.length) {
      const c = spread(n, "primvars:displayColor", 3)
      if (c) { paints[0] = plain(n, [c.data[0], c.data[1], c.data[2]]); if (c.data.length > 3) notes.add("Trae colores pintados en los vértices, que no se importan: queda el primero.") }
    }
    // Las esquinas de cada cara, sueltas: al abrirlo se vuelven a soldar las que coinciden
    const slotOf = new Map<number, number>(), corner: number[] = [], where: number[] = [], groups = new Map<number, number[]>()
    subsets.forEach((k, i) => { for (const f of Array.from(list(k, "indices"))) slotOf.set(f, i + 1) })
    for (let f = 0, from = 0; f < raw.counts.length; f++) {
      const count = raw.counts[f], to = from + count, begin = corner.length
      if (!(count >= 0) || to > index.length) throw new Error(`las caras de "${label(n)}" no cuadran`)
      if (count >= 3 && !holes.has(f)) {
        for (let k = 0; k < count; k++) { const c = flip ? from + ((count - k) % count) : from + k, v = index[c]; corner.push(v >= 0 && v < nv ? v : 0); where.push(c, f) }
        const slot = slotOf.get(f) ?? 0
        if (!groups.has(slot)) groups.set(slot, [])
        for (const t of count <= 4 ? quadFan(V, corner, begin, count) : concave(V, corner, begin, count, cut)) groups.get(slot)!.push(begin + t)
      }
      from = to
    }
    const nc = corner.length
    if (!nc) return null
    const P = new Float32Array(nc * 3), N = raw.N || raw.smooth ? new Float32Array(nc * 3) : null, U = raw.U ? new Float32Array(nc * 2) : null, soft = raw.smooth && !raw.N ? softened(V, corner, groups) : null
    for (let c = 0; c < nc; c++) {
      const v = corner[c], c0 = where[c * 2], f = where[c * 2 + 1]
      for (let k = 0; k < 3; k++) P[c * 3 + k] = V[v * 3 + k] * metre
      if (N) { if (soft) N.set([soft[v * 3], soft[v * 3 + 1], soft[v * 3 + 2]], c * 3); else { const { data, at: spot } = raw.N!, i = spot(c0, v, f); N.set(i < 0 ? [0, 1, 0] : v3.norm([data[i * 3], data[i * 3 + 1], data[i * 3 + 2]]), c * 3) } }
      if (U) { const { data, at: spot } = raw.U!, i = spot(c0, v, f); if (i >= 0) (U[c * 2] = data[i * 2]), (U[c * 2 + 1] = 1 - data[i * 2 + 1]) }
    }
    const attributes: any = { POSITION: add(P, "VEC3", true), ...(N ? { NORMAL: add(N, "VEC3") } : {}), ...(U ? { TEXCOORD_0: add(U, "VEC2") } : {}) }
    // ---- huesos: hasta cuatro por vértice
    let skin: number | undefined
    const J0 = list(n, "primvars:skel:jointIndices"), W0 = list(n, "primvars:skel:jointWeights")
    if (sk && J0.length && W0.length === J0.length) {
      const rigid = n.read("primvars:skel:jointIndices")!.meta.interpolation === "constant", per = rigid ? J0.length : Math.max(1, Math.round(num(n.read("primvars:skel:jointIndices")!.meta.elementSize, J0.length / nv))), own = words(n, "skel:joints"), slots = own.length ? own.map((j) => sk.joints.indexOf(j)) : sk.joints.map((_, i) => i), bent = matrices(list(n, "primvars:skel:geomBindTransform"))[0] ?? m4.identity()
      const J = new Uint16Array(nc * 4), W = new Float32Array(nc * 4)
      for (let c = 0; c < nc; c++) {
        const from = rigid ? 0 : corner[c] * per, all: [number, number][] = []
        for (let k = from; k < from + per && k < J0.length; k++) { const j = slots[J0[k]] ?? -1; if (W0[k] > 0 && j >= 0) all.push([j, W0[k]]) }
        const four = all.sort((a, b) => b[1] - a[1]).slice(0, 4), sum = four.reduce((s, x) => s + x[1], 0)
        if (!four.length) W[c * 4] = 1
        four.forEach(([j, w], i) => { J[c * 4 + i] = j; W[c * 4 + i] = w / sum })
      }
      attributes.JOINTS_0 = add(J, "VEC4"); attributes.WEIGHTS_0 = add(W, "VEC4")
      const s = { joints: sk.nodes, inverseBindMatrices: add(Float32Array.from(sk.bind.flatMap((b) => m4.mul(m4.invert(b), bent))), "MAT4") }, same = json.skins.findIndex((o: any) => JSON.stringify(o) === JSON.stringify(s))
      skin = same >= 0 ? same : json.skins.push(s) - 1
    }
    // ---- gestos; y una malla que cambia con el tiempo (una tela, una caché), también como gestos
    const names: string[] = [], targets: any[] = [], push = (name: string, move: Float32Array): void => { const Q = new Float32Array(nc * 3); for (let c = 0; c < nc; c++) for (let k = 0; k < 3; k++) Q[c * 3 + k] = move[corner[c] * 3 + k] * metre; names.push(name); targets.push({ POSITION: add(Q, "VEC3", true) }) }
    const said = words(n, "skel:blendShapes"), ends = n.to("skel:blendShapeTargets")
    ends.forEach((to, i) => {
      const b = stage.at(to), D = b ? list(b, "offsets") : [], I = b ? list(b, "pointIndices") : [], move = new Float32Array(nv * 3)
      if (!b) return
      for (let k = 0; k < D.length / 3; k++) { const v = I.length ? I[k] : k; if (v >= 0 && v < nv) for (let c = 0; c < 3; c++) move[v * 3 + c] = D[k * 3 + c] }
      push(said[i] ?? b.name, move)
    })
    const flow = n.read("points")?.samples, film: number[] = []
    if (flow && flow.times.length > 1 && !targets.length) {
      if (flow.values.some((v) => !isList(v) || v.length !== V.length)) notes.add(`"${label(n)}" cambia de número de puntos con el tiempo: se queda como al principio.`)
      else {
        const most = Math.max(2, Math.min(flow.times.length, 60, Math.floor(6e6 / nv))), step = (flow.times.length - 1) / (most - 1)
        if (most < flow.times.length) notes.add(`"${label(n)}" cambia de forma en ${flow.times.length} instantes: se guardan ${most}.`)
        for (let k = 0; k < most; k++) { const i = Math.round(k * step), Q = flow.values[i] as ArrayLike<number>; film.push((flow.times[i] - start) / tps); push(`forma ${k + 1}`, Float32Array.from({ length: nv * 3 }, (_, c) => Q[c] - V[c])) }
      }
    }
    const body: any = { primitives: [...groups].sort((a, b) => a[0] - b[0]).map(([slot, tris]) => ({ attributes, indices: add(Uint32Array.from(tris), "SCALAR"), ...(paints[slot] !== undefined ? { material: paints[slot] } : {}), ...(targets.length ? { targets } : {}), extensions: { FB_ngon_encoding: {} } })), ...(targets.length ? { weights: names.map(() => 0), extras: { targetNames: names } } : {}) }, print = JSON.stringify(body)
    let mesh = meshes.get(print)
    if (mesh === undefined) meshes.set(print, (mesh = json.meshes.push({ name: label(n), ...body }) - 1))
    const made: Built = { mesh, ...(skin !== undefined ? { skin } : {}), ...(ends.length && sk?.moves ? { shapes: { names, from: sk.moves } } : {}), ...(film.length ? { film: { times: film } } : {}) }
    built.set(key, made)
    return made
  }
  const plain = (n: Node, c: Vec3): number => { const x = { name: `color ${label(n)}`, doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [...c.map((v) => Math.max(0, Math.min(1, v))), 1], metallicFactor: 0, roughnessFactor: 0.5 } }, same = json.materials.findIndex((o: any) => JSON.stringify(o.pbrMetallicRoughness) === JSON.stringify(x.pbrMetallicRoughness) && !o.extensions && !o.extras); return same >= 0 ? same : json.materials.push(x) - 1 }

  // ---- cámaras y luces: miran hacia −Z, como en glTF
  const seer = (n: Node, x: any): void => {
    if (n.type === "Camera") {
      const wide = one(n, "horizontalAperture", 20.955), tall = one(n, "verticalAperture", 15.2908), long = one(n, "focalLength", 50) || 50
      ;(json.cameras ??= []).push(word(n, "projection") === "orthographic" ? { type: "orthographic", orthographic: { xmag: (wide / 20) * metre, ymag: (tall / 20) * metre, znear: 0.01, zfar: FAR } } : { type: "perspective", perspective: { yfov: 2 * Math.atan(tall / 2 / long), aspectRatio: wide / (tall || 1), znear: 0.01 } })
      x.camera = json.cameras.length - 1
      return
    }
    const heat = one(n, "inputs:enableColorTemperature", 0) ? blackbody(one(n, "inputs:colorTemperature", 6500)) : [1, 1, 1], color = three(n, "inputs:color", [1, 1, 1]).map((v, k) => v * heat[k]), r = one(n, "inputs:radius", 0.5) * metre, w = one(n, "inputs:width", 1) * metre, h = one(n, "inputs:height", 1) * metre, cone = one(n, "inputs:shaping:cone:angle", 90), sun = n.type === "DistantLight", flat = n.type === "RectLight" || n.type === "DiskLight"
    const wide = one(n, "inputs:angle", 0.53) * (blender ? 2 : 1), area = sun ? Math.PI * Math.sin((wide / 2) * DEG) ** 2 : n.type === "RectLight" ? w * h : n.type === "DiskLight" ? Math.PI * r * r : n.type === "CylinderLight" ? 2 * Math.PI * r * one(n, "inputs:length", 1) * metre : 4 * Math.PI * r * r, bright = one(n, "inputs:intensity", sun ? 50000 : 1) * 2 ** one(n, "inputs:exposure", 0)
    // Lo que da en total: lo que brilla cada metro, por los metros, por media esfera
    const even = !!(one(n, "inputs:normalize", 0) || one(n, "treatAsPoint", 0)), watts = sun ? bright * (blender ? 4 : even ? 1 : area) : Math.PI * bright * (even ? 1 : area), spot = !sun && !flat && cone < 90, soft = one(n, "inputs:shaping:cone:softness", 0), side = n.type === "RectLight" ? [w, h] : [r * Math.sqrt(Math.PI), r * Math.sqrt(Math.PI)]
    const light: any = { name: label(n), type: sun ? "directional" : spot || flat ? "spot" : "point", color, intensity: (watts * LUMENS) / (sun ? 1 : flat ? Math.PI : 4 * Math.PI), extras: { kulture: { type: sun ? "sun" : flat ? "area" : spot ? "spot" : "point", radius: sun || flat ? 0.05 : r, angle: sun ? wide : cone * 2, blend: soft, size: side, shadow: one(n, "inputs:shadow:enable", 1) !== 0 } } }
    if (light.type === "spot") light.spot = flat ? { innerConeAngle: 0, outerConeAngle: Math.PI / 2 } : { innerConeAngle: Math.min(cone - 1e-4, cone * (1 - soft)) * DEG, outerConeAngle: cone * DEG }
    ;((json.extensions ??= {}).KHR_lights_punctual ??= { lights: [] }).lights.push(light)
    x.extensions = { KHR_lights_punctual: { light: json.extensions.KHR_lights_punctual.lights.length - 1 } }
  }

  // ---- recorrer la escena
  type Moving = { node: number; from: Node; top: boolean }
  const moving: Moving[] = [], shaped: { node: number; from: Node }[] = [], quiet = new Set<string>(), odd = (what: string): void => { if (!quiet.has(what)) { quiet.add(what); notes.add(what) } }
  const solidKind = (n: Node): boolean => SHAPES.has(n.type) || n.type === "Camera" || LIGHTS.has(n.type), hidden = (n: Node): boolean => word(n, "visibility") === "invisible" || /^(guide|proxy)$/.test(word(n, "purpose"))
  if (!Number.isFinite(start)) { start = Infinity; const scan = (n: Node): void => { for (const k of n.names) { const t = n.read(k)?.samples?.times[0]; if (t !== undefined) start = Math.min(start, t) } n.kids.forEach(scan) }; scan(stage.root); if (!Number.isFinite(start)) start = 0 }
  const visit = (n: Node, top: boolean, deep: number, bare = false): number | null => {
    if (deep > FAR || hidden(n) || /^(Material|Shader|NodeGraph|GeomSubset|BlendShape|SkelAnimation)$/.test(n.type)) return null
    if (n.type === "DomeLight") odd("Trae la luz del cielo (DomeLight), que no se importa: ponla con scene.environment.")
    if (/Curves$|^Points$|^NurbsPatch$|^Volume$/.test(n.type)) odd(`Trae ${n.type === "Points" ? "puntos sueltos" : n.type === "Volume" ? "volúmenes" : "curvas"} (${n.type}), que no se importan.`)
    const { ops: own, reset } = ops(n), x: any = { name: label(n) }, i = json.nodes.push(x) - 1
    if (reset && deep > 0 && own.length) odd(`"${label(n)}" no sigue a quien lo lleva (resetXformStack): revisa dónde ha quedado.`)
    if (!bare) { write(x, place(n, start, top)); if (own.some((o) => (o.read.samples?.times.length ?? 0) > 1)) moving.push({ node: i, from: n, top }) } else if (top) write(x, { t: [0, 0, 0], q: basis, s: [1, 1, 1] })
    // Un grupo que solo lleva una cosa, y esa cosa en su sitio, es esa cosa
    const kids = n.kids.filter((k) => !hidden(k)), lone = n.type === "Xform" && kids.length === 1 && solidKind(kids[0]) && !ops(kids[0]).ops.length ? kids[0] : null, body = lone ?? n
    if (SHAPES.has(body.type)) shaped.push({ node: i, from: body })
    else if (body.type === "Camera" || LIGHTS.has(body.type)) seer(body, x)
    if (n.type === "Skeleton") skeleton(n, i)
    if (n.type === "PointInstancer") copies(n, x, deep)
    else for (const k of lone ? lone.kids : kids) { const c = visit(k, false, deep + 1); if (c !== null) (x.children ??= []).push(c) }
    if (!x.children && x.camera === undefined && !x.extensions && !SHAPES.has(body.type) && n.type !== "Xform") { if (i === json.nodes.length - 1) { json.nodes.pop(); return null } return null }
    return i
  }
  /** Muchas copias de unos pocos modelos. */
  const copies = (n: Node, x: any, deep: number): void => {
    const models = n.to("prototypes").map((p) => stage.at(p)), which = list(n, "protoIndices"), P = list(n, "positions"), Q = list(n, "orientations"), Z = list(n, "scales"), off = new Set(Array.from(list(n, "invisibleIds"))), ids = list(n, "ids"), count = Math.min(which.length, 50_000)
    if (which.length > count) notes.add(`"${label(n)}" lleva ${which.length} copias: se importan ${count}.`)
    if (["positions", "orientations", "scales"].some((k) => (n.read(k)?.samples?.times.length ?? 0) > 1)) notes.add(`Las copias de "${label(n)}" se mueven una a una: llegan quietas, como al principio.`)
    for (let i = 0; i < count; i++) {
      const model = models[which[i]]
      if (!model || off.has(ids[i] ?? i)) continue
      const c = visit(model, false, deep + 1)
      if (c === null) continue
      const place: any = { name: label(model), children: [c] }
      write(place, { t: [num(P[i * 3], 0) * metre, num(P[i * 3 + 1], 0) * metre, num(P[i * 3 + 2], 0) * metre], q: Q.length >= i * 4 + 4 ? qnorm([Q[i * 4], Q[i * 4 + 1], Q[i * 4 + 2], Q[i * 4 + 3]]) : QI, s: Z.length >= i * 3 + 3 ? [Z[i * 3], Z[i * 3 + 1], Z[i * 3 + 2]] : [1, 1, 1] })
      ;(x.children ??= []).push(json.nodes.push(place) - 1)
    }
  }
  for (const k of stage.root.kids) { const i = visit(k, true, 0); if (i !== null) json.scenes[0].nodes.push(i) }
  const alive: { node: number; built: Built; from: Node }[] = []
  for (const { node, from } of shaped) { const b = shape(from); if (!b) continue; json.nodes[node].mesh = b.mesh; if (b.skin !== undefined) json.nodes[node].skin = b.skin; if (b.shapes || b.film) alive.push({ node, built: b, from }) }
  if (!json.meshes.length) throw new Error(["no trae ninguna malla", ...notes].join(". ").replace(/\.$/, ""))

  // ---- animaciones: todo comparte un reloj, así que es una sola
  const a: any = { name: "animación", channels: [], samplers: [] }, clips = [...skeletons.values()].flatMap((s) => (s.moves ? [s.moves.name] : []))
  if (new Set(clips).size === 1) a.name = clips[0]
  const track = (target: object, input: number, values: Float32Array, type: "VEC3" | "VEC4" | "SCALAR"): void => { a.samplers.push({ input, output: add(values, type), interpolation: "LINEAR" }); a.channels.push({ sampler: a.samplers.length - 1, target }) }
  const stamps = (reads: (Read | null | undefined)[], dense: boolean): number[] => {
    const T = [...new Set(reads.flatMap((r) => Array.from(r?.samples?.times ?? [])).filter((t) => t >= start))].sort((p, q) => p - q), out: number[] = []
    if (T.length && T[0] > start) T.unshift(start)
    // Varios ángulos a la vez no van rectos de una clave a otra
    T.forEach((t, i) => { out.push(t); const next = T[i + 1]; if (dense && next !== undefined) for (let k = 1, n = Math.ceil((next - t) * (tps > 90 ? 30 / tps : Math.ceil(30 / tps)) - 1e-3); k < n; k++) out.push(t + ((next - t) * k) / n) })
    return out.length > 50_000 ? [] : out
  }, clock = (T: readonly number[]): number => add(Float32Array.from(T, (t) => (t - start) / tps), "SCALAR", true)
  const play = (node: number, T: readonly number[], input: number, poses: readonly Place[]): void => {
    const V = new Float32Array(T.length * 3), Q = new Float32Array(T.length * 4), Z = new Float32Array(T.length * 3), stays = (v: Float32Array, w: number): boolean => { for (let i = w; i < v.length; i++) if (Math.abs(v[i] - v[i % w]) > 1e-6) return false; return true }
    let last: Quat = QI
    poses.forEach((p, i) => { if (p.q.reduce((s, v, k) => s + v * last[k], 0) < 0) p.q = p.q.map((v) => -v) as Quat; last = p.q; V.set(p.t, i * 3); Q.set(p.q, i * 4); Z.set(p.s, i * 3) })
    if (!stays(V, 3)) track({ node, path: "translation" }, input, V, "VEC3")
    if (!stays(Q, 4)) track({ node, path: "rotation" }, input, Q, "VEC4")
    if (!stays(Z, 3)) track({ node, path: "scale" }, input, Z, "VEC3")
  }
  for (const { node, from, top } of moving) {
    const T = stamps(ops(from).ops.map((o) => o.read), ops(from).ops.some((o) => o.kind.startsWith("rotate")))
    if (T.length < 2) continue
    const x = json.nodes[node]
    if (x.matrix) { delete x.matrix; const { bent: _, ...p } = place(from, start, top); write(x, p) }
    play(node, T, clock(T), T.map((t) => place(from, t, top)))
  }
  for (const { joints, rest, nodes, moves } of skeletons.values()) {
    if (!moves) continue
    const T = stamps(["translations", "rotations", "scales"].map((k) => moves.read(k)), false)
    if (T.length < 2) continue
    const pose = posed(moves, joints, rest), all = T.map(pose), input = clock(T)
    nodes.forEach((node, j) => play(node, T, input, all.map((p) => p[j])))
  }
  for (const { node, built: { mesh, shapes, film } } of alive) {
    const n = json.meshes[mesh].weights.length
    if (film) { const W = new Float32Array(film.times.length * n); film.times.forEach((_, i) => { W[i * n + i] = 1 }); track({ node, path: "weights" }, add(Float32Array.from(film.times), "SCALAR", true), W, "SCALAR"); continue }
    const r = shapes!.from.read("blendShapeWeights"), own = words(shapes!.from, "blendShapes"), slots = shapes!.names.map((k) => own.indexOf(k)), row = (t: number): number[] => { const v = at(r, t); return slots.map((s) => (s >= 0 && isList(v) ? num(v[s], 0) : 0)) }, T = stamps([r], false)
    if (T.length < 2) { const w = row(start); if (w.some((v) => v !== 0)) json.nodes[node].weights = w; continue }
    track({ node, path: "weights" }, clock(T), Float32Array.from(T.flatMap(row)), "SCALAR")
  }
  if (a.channels.length) json.animations.push(a)
  return { glb: out.bytes(), notes: [...notes] }
}

/** Cómo se llama: el nombre de verdad, si el del camino está recortado a lo que USD deja escribir. */
function label(n: Node): string {
  const shown = n.told("displayName"), blender = n.read("userProperties:blender:object_name")?.value
  return typeof shown === "string" && shown ? shown : typeof blender === "string" && blender ? blender : n.name
}
/** Una matriz en sitio, giro y tamaño; `bent`, entera, si además está inclinada. */
function apart(M: Mat4): { t: Vec3; q: Quat; s: Vec3; bent?: Mat4 } {
  const [x, y, z] = [0, 4, 8].map((o) => [M[o], M[o + 1], M[o + 2]] as Vec3), s: Vec3 = [v3.len(x), v3.len(y), v3.len(z)]
  if (v3.dot(v3.cross(x, y), z) < 0) s[0] = -s[0]
  const [a, b, c] = [x, y, z].map((v, k) => (Math.abs(s[k]) > 1e-12 ? v3.scale(v, 1 / s[k]) : v)), tilted = Math.max(Math.abs(v3.dot(a, b)), Math.abs(v3.dot(b, c)), Math.abs(v3.dot(a, c))) > 1e-4, u = v3.norm(a), w = v3.norm(v3.cross(u, b)), t: Vec3 = [M[12], M[13], M[14]]
  return { t, q: v3.len(w) > 0.5 ? qnorm(qfromAxes(u, v3.cross(w, u), w)) : QI, s, ...(tilted ? { bent: M } : {}) }
}
/** Una forma hecha hacia Z, hacia el eje que toque. */
function aimed(P: ArrayLike<number>, axis: string): number[] {
  const out = Array.from(P)
  if (axis === "Z") return out
  for (let i = 0; i < out.length; i += 3) { const [x, y, z] = [out[i], out[i + 1], out[i + 2]]; out[i] = axis === "X" ? z : y; out[i + 1] = axis === "X" ? x : z; out[i + 2] = axis === "X" ? y : x }
  return out
}
/** Las normales de una superficie suave: en cada vértice, la media de sus caras. */
function softened(V: ArrayLike<number>, corner: readonly number[], groups: ReadonlyMap<number, readonly number[]>): Float64Array {
  const N = new Float64Array(V.length), p = (c: number): Vec3 => [V[corner[c] * 3], V[corner[c] * 3 + 1], V[corner[c] * 3 + 2]]
  for (const T of groups.values()) for (let i = 0; i < T.length; i += 3) { const n = v3.cross(v3.sub(p(T[i + 1]), p(T[i])), v3.sub(p(T[i + 2]), p(T[i]))); for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) N[corner[T[i + k]] * 3 + c] += n[c] }
  for (let i = 0; i < N.length; i += 3) { const n = v3.norm([N[i], N[i + 1], N[i + 2]]); N[i] = n[0]; N[i + 1] = n[1]; N[i + 2] = n[2] }
  return N
}
