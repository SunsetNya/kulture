// Un .blend como modelo, leído aquí mismo y sin Blender (blend-read.ts lo entiende; esto lo traduce). Las mallas entran como están en él, con sus cuadros y sus UV, y
// lo que en Blender es un modificador, aquí también: se puede seguir cambiando. Los dos usan los mismos ejes, los mismos metros y los mismos vatios.

import { readFileSync } from "node:fs"
import { extname } from "node:path"
import { type Tile, UDIM, sewn } from "../tex/udim.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { morphBetween, turnMorphs } from "../core/morph.ts"
import { clipOf, poser } from "./gltf-rig.ts"
import { Moves, bonesOf } from "./blend-anim.ts"
import type { Take, Track } from "../core/motion.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { linearToHex } from "../tex/color.ts"
import type { Bone } from "../rig/rig.ts"
import { BlendFile, type Thing } from "./blend-read.ts"
import type { Model, ModelImage, ModelMaterial, ModelNode, ModelPart, ModelStrands, MapRole } from "./model.ts"

const POINT = 0, FACE = 2, CORNER = 3
type Column = { data: Float32Array | Int32Array | Uint8Array; wide: number; single: boolean }
/** Los tipos de dato de un atributo desde la 5.0, y los de una capa de antes: cuántos números lleva y de qué clase. */
const NEW: Readonly<Record<number, readonly [wide: number, kind: "f" | "i" | "b"]>> = { 0: [1, "b"], 3: [1, "i"], 5: [1, "f"], 6: [2, "f"], 7: [3, "f"], 9: [4, "b"], 10: [4, "f"] }
const OLD: Readonly<Record<number, readonly [wide: number, kind: "f" | "i" | "b"]>> = { 50: [1, "b"], 11: [1, "i"], 10: [1, "f"], 49: [2, "f"], 48: [3, "f"], 17: [4, "b"], 47: [4, "f"] }

const named = (t: Thing | null | undefined): string => t?.sub("id")?.text("name").slice(2) ?? ""
const vec3 = (v: readonly number[]): Vec3 => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0]
/** Una matriz de Blender, que va por columnas como las de aquí. */
const mat4 = (v: readonly number[]): Mat4 => (v.length === 16 && v.some((x) => x !== 0) ? (v as unknown as Mat4) : m4.identity())

/** Lo que lleva una malla en sus puntos, sus caras o sus esquinas, por su nombre. */
class Columns {
  private readonly found = new Map<string, Column>()
  readonly names: { name: string; domain: number; wide: number; bytes: boolean }[] = []
  constructor(me: Thing, counts: readonly number[]) {
    const take = (name: string, domain: number, wide: number, kind: "f" | "i" | "b", address: bigint, single: boolean): void => {
      const n = single ? 1 : counts[domain], data = kind === "f" ? me.floats(address, n * wide) : kind === "i" ? me.ints(address, n * wide) : me.raw(address, n * wide)
      if (!data) return
      this.found.set(`${domain}|${name}`, { data: data as Column["data"], wide, single })
      this.names.push({ name, domain, wide, bytes: kind === "b" })
    }
    const store = me.sub("attribute_storage")
    if (store) for (const a of store.row("dna_attributes", store.num("dna_attributes_num"))) {
      const how = NEW[a.num("data_type")], box = a.to("data"), name = a.told("name")
      if (how && box && name) take(name, a.num("domain"), ...how, box.address("data"), a.num("storage_type") === 1)
    }
    for (const [field, domain] of [["vdata", POINT], ["pdata", FACE], ["ldata", CORNER]] as const) {
      const data = me.sub(field)
      if (!data) continue
      for (const l of data.row("layers", data.num("totlayer"))) { const how = OLD[l.num("type")]; if (how && !this.found.has(`${domain}|${l.text("name")}`)) take(l.text("name"), domain, ...how, l.address("data"), false) }
    }
  }
  get(name: string, domain: number): Column | undefined { return this.found.get(`${domain}|${name}`) }
}
const at = (c: Column | undefined, i: number): number => (c ? c.data[c.single ? 0 : i] : 0)

type Shape = { mesh: PolyMesh; uv: Float32Array | null; sheets: NonNullable<ModelPart["sheets"]>; smooth: number; morphs?: NonNullable<ModelPart["morphs"]>; loose: number; weights: { idx: Uint16Array; w: Float32Array; groups: string[] } | null }
/** Una malla. null: no tiene caras. */
function shapeOf(me: Thing): Shape | null {
  const nv = me.num("totvert"), nf = me.num("totpoly"), nc = me.num("totloop"), cols = new Columns(me, [nv, me.num("totedge"), nf, nc])
  if (!(nv > 0 && nf > 0 && nc >= 3 * nf)) return null
  // Los puntos y las caras han ido cambiando de sitio: primero en listas sueltas y, antes, en fichas
  let P = cols.get("position", POINT)?.data as Float32Array | undefined
  if (!P) { const v = me.row("mvert", nv); P = new Float32Array(nv * 3); v.forEach((x, i) => P!.set(x.nums("co"), i * 3)) }
  let corners = cols.get(".corner_vert", CORNER)?.data as Int32Array | undefined
  if (!corners) corners = Int32Array.from(me.row("mloop", nc), (x) => x.num("v"))
  let starts = me.ints(me.address("poly_offset_indices") || me.address("face_offset_indices"), nf + 1), slots = cols.get("material_index", FACE), flat = cols.get("sharp_face", FACE)
  if (!starts) {
    const p = me.row("mpoly", nf)
    starts = Int32Array.from({ length: nf + 1 }, (_, i) => (i < nf ? p[i]?.num("loopstart") ?? 0 : nc))
    slots ??= { data: Int32Array.from(p, (x) => x.num("mat_nr")), wide: 1, single: false }
    flat ??= { data: Uint8Array.from(p, (x) => (x.num("flag") & 1 ? 0 : 1)), wide: 1, single: false }
  }
  if (P.length !== nv * 3 || corners.length !== nc || starts[nf] !== nc) throw new Error(`la malla "${named(me)}" no se entiende`)
  for (const v of corners) if (v < 0 || v >= nv) throw new Error(`la malla "${named(me)}" tiene una cara con un punto que no está`)
  const FM = Uint16Array.from({ length: nf }, (_, f) => Math.max(0, at(slots, f))), mesh = new PolyMesh(P, starts, corners, new Uint16Array(nf), FM, [""])
  // Suave o a facetas: Blender lo dice cara a cara; aquí es un ángulo
  let faceted = 0
  for (let f = 0; f < nf; f++) faceted += at(flat, f) ? 1 : 0
  const smooth = faceted === nf ? 0 : faceted || cols.names.some((n) => n.name === "sharp_edge") ? 35 : 180
  const uvs = cols.names.filter((n) => n.domain === CORNER && n.wide === 2 && !n.name.startsWith(".")), liked = me.told("active_uv_map_attribute") || me.told("default_uv_map_attribute"), first = uvs.find((n) => n.name === liked) ?? uvs[0]
  let uv = first ? Float32Array.from(cols.get(first.name, CORNER)!.data) : null
  // Antes de la 3.5, las UV iban en fichas
  if (!uv) { const ld = me.sub("ldata"), l = ld?.row("layers", ld.num("totlayer")).find((x) => x.num("type") === 16), a = l?.to("data"); if (l && a?.has("uv")) uv = Float32Array.from(l.row("data", nc).flatMap((x) => x.nums("uv"))) }
  const sheets: { name: string; data: Float32Array; wide: 2 | 4 }[] = uvs.filter((n) => n !== first).map((n) => ({ name: n.name, data: Float32Array.from(cols.get(n.name, CORNER)!.data), wide: 2 }))
  for (const n of cols.names) {
    if (n.wide !== 4 || (n.domain !== CORNER && n.domain !== POINT) || n.name.startsWith(".")) continue
    const c = cols.get(n.name, n.domain)!, k = n.bytes ? 1 / 255 : 1, data = new Float32Array(nc * 4)
    // Los de bytes van como se ven; los otros, en luz
    for (let q = 0; q < nc; q++) for (let e = 0; e < 4; e++) { const v = c.data[(n.domain === CORNER ? q : corners[q]) * 4 + e] * k; data[q * 4 + e] = n.bytes && e < 3 ? (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) : v }
    sheets.push({ name: n.name, data, wide: 4 })
  }
  // Formas clave: la primera es la malla; las demás, lo que se apartan de ella
  const key = me.to("key"), blocks = key?.list("block") ?? [], shapes = blocks.map((b) => ({ name: b.text("name"), on: b.num("curval"), P: b.num("totelem") === nv ? b.floats(b.address("data"), nv * 3) : null }))
  let morphs: Shape["morphs"]
  if (shapes.length > 1 && shapes[0].P) {
    const base = new PolyMesh(shapes[0].P, starts, corners, mesh.FR, FM, [""]), keys = Object.fromEntries(shapes.slice(1).filter((s) => s.P).map((s) => [s.name, morphBetween(base, new PolyMesh(s.P!, starts!, corners!, mesh.FR, FM, [""]))]))
    morphs = { keys, on: Object.fromEntries(shapes.slice(1).filter((s) => s.P && Math.abs(s.on) > 1e-4).map((s) => [s.name, s.on])) }
    mesh.P.set(shapes[0].P)
  }
  // Los pesos de los huesos: los cuatro que más tiran de cada punto
  const vd = me.sub("vdata"), layer = vd?.row("layers", vd.num("totlayer")).find((l) => l.num("type") === 2), dv = layer ? layer.row("data", nv) : me.row("dvert", nv)
  let weights: Shape["weights"] = null
  if (dv.length === nv && dv[0]?.has("totweight")) {
    const idx = new Uint16Array(nv * 4), w = new Float32Array(nv * 4)
    dv.forEach((d, v) => { const all = d.row("dw", d.num("totweight")).map((x) => [x.num("def_nr"), x.num("weight")]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 4); all.forEach(([g, x], k) => { idx[v * 4 + k] = g; w[v * 4 + k] = x }) })
    weights = { idx, w, groups: me.list("vertex_group_names").map((g) => g.text("name")) }
  }
  const used = new Uint8Array(nv)
  for (const v of corners) used[v] = 1
  return { mesh, uv, sheets, smooth, ...(morphs ? { morphs } : {}), loose: used.reduce((n, x) => n + (x ? 0 : 1), 0), weights }
}

// ------------------------------------------------------------------ materiales

type Wires = { nodes: Thing[]; from: Map<number, { node: Thing; socket: Thing }> }
const wiresOf = (tree: Thing): Wires => ({ nodes: tree.list("nodes"), from: new Map(tree.list("links").flatMap((l) => { const to = l.to("tosock"), node = l.to("fromnode"), socket = l.to("fromsock"); return to && node && socket ? [[to.at, { node, socket }] as const] : [] })) })
const kind = (n: Thing): string => n.text("idname")
const input = (n: Thing, ...ids: string[]): Thing | undefined => { const all = n.list("inputs"); for (const id of ids) { const s = all.find((x) => x.text("identifier") === id) ?? all.find((x) => x.text("name") === id); if (s) return s } return undefined }
const value = (s: Thing | undefined, or: number[]): number[] => { const v = s?.to("default_value")?.nums("value"); return v?.length ? v : or }

function materialOf(ma: Thing, picture: (im: Thing) => ModelImage | null, notes: Set<string>): ModelMaterial {
  const name = named(ma), m: ModelMaterial = { name, color: vec3([ma.num("r", 0.8), ma.num("g", 0.8), ma.num("b", 0.8)]), opacity: 1, metallic: ma.num("metallic"), roughness: ma.num("roughness", 0.5), emissive: [0, 0, 0], emissiveStrength: 0, extra: {}, maps: {}, apart: {}, bump: 1, alpha: "ignore", repeat: "tile" }, tree = ma.to("nodetree")
  if (!tree || !ma.num("use_nodes", 1)) return m
  const w = wiresOf(tree), lost = (what: string): void => void notes.add(`del material "${name}", ${what} sale de unos nodos que no son una foto: se queda con un valor fijo`)
  /** La foto de la que sale una entrada, por el camino que lleve, y por qué color se multiplica. */
  const photo = (s: Thing | undefined, deep = 0): { image: Thing; by: Vec3; strength: number } | null => {
    const f = s && w.from.get(s.at)
    if (!f || deep > 8) return null
    const k = kind(f.node)
    if (k === "ShaderNodeTexImage") { const image = f.node.to("id"); return image ? { image, by: [1, 1, 1], strength: 1 } : null }
    if (k === "ShaderNodeNormalMap") { const g = photo(input(f.node, "Color"), deep + 1); return g && { ...g, strength: value(input(f.node, "Strength"), [1])[0] } }
    // Multiplicada por un color fijo, el color cuenta; con lo demás que se le haga por el camino, queda la foto
    if (k === "ShaderNodeMix" || k === "ShaderNodeMixRGB") {
      const [a, b] = k === "ShaderNodeMix" ? [input(f.node, "A_Color"), input(f.node, "B_Color")] : [input(f.node, "Color1"), input(f.node, "Color2")], g = photo(a, deep + 1), h = photo(b, deep + 1), one = g ?? h
      if (!one) return null
      const tint = g && h ? [1, 1, 1] : value(g ? b : a, [1, 1, 1]), multiply = f.node.num("custom1") === 1 || /multiply/i.test(f.node.text("label"))
      return multiply && !(g && h) ? { ...one, by: vec3(one.by.map((v, i) => v * tint[i])) } : one
    }
    for (const x of f.node.list("inputs")) { const g = photo(x, deep + 1); if (g) return g }
    return null
  }
  const put = (role: MapRole, s: Thing | undefined, what: string): Vec3 | null => { const g = photo(s), file = g && picture(g.image); if (g && file) { m.maps[role] = file; if (file.patch) m.apart[role] = { ...file.patch, turn: 0 }; if (role === "normal") m.bump = g.strength; return g.by } if (s && w.from.has(s.at)) lost(what); return null }
  const out = w.nodes.find((n) => kind(n) === "ShaderNodeOutputMaterial" && n.num("flag") & 64) ?? w.nodes.find((n) => kind(n) === "ShaderNodeOutputMaterial"), start = out && w.from.get(input(out, "Surface")?.at ?? -1)?.node
  /** El primer nodo que dice cómo es la superficie, por debajo de las mezclas. */
  const surface = (n: Thing | undefined, deep = 0): Thing | undefined => { if (!n || deep > 8) return undefined; if (/^ShaderNode(Bsdf|Emission|Eevee)/.test(kind(n)) && kind(n) !== "ShaderNodeBsdfTransparent") return n; const all = n.list("inputs").flatMap((s) => { const f = w.from.get(s.at); const g = f && surface(f.node, deep + 1); return g ? [g] : [] }); return all.find((x) => kind(x) === "ShaderNodeBsdfPrincipled") ?? all[0] }
  const top = surface(start) ?? w.nodes.find((n) => kind(n) === "ShaderNodeBsdfPrincipled")
  if (!top) return m
  if (start && start.at !== top.at) notes.add(`el material "${name}" mezcla varias superficies: se queda la principal`)
  const k = kind(top), num = (or: number, ...ids: string[]): number => value(input(top, ...ids), [or])[0]
  const base = input(top, "Base Color", "Color"), by = put("color", base, "el color")
  m.color = by ?? vec3(value(base, [0.8, 0.8, 0.8]))
  m.roughness = put("roughness", input(top, "Roughness"), "lo rugoso") ? 1 : num(0.5, "Roughness")
  if (k === "ShaderNodeEmission") { m.emissive = m.color; m.emissiveStrength = num(1, "Strength"); m.color = [0, 0, 0]; if (m.maps.color) (m.maps.emissive = m.maps.color), delete m.maps.color; return m }
  if (k !== "ShaderNodeBsdfPrincipled") {
    m.metallic = /Glossy|Metallic|Anisotropic/.test(k) ? 1 : 0
    if (/Glass|Refraction/.test(k)) (m.extra.transmission = 1), (m.extra.ior = num(1.45, "IOR"))
    if (/Translucent/.test(k)) m.extra.translucency = 1
    if (/Diffuse/.test(k)) m.roughness = 1
    return m
  }
  m.metallic = put("metallic", input(top, "Metallic"), "lo metálico") ? 1 : num(0, "Metallic")
  if (put("normal", input(top, "Normal"), "el relieve") === null) { const f = w.from.get(input(top, "Normal")?.at ?? -1); if (f && kind(f.node) === "ShaderNodeBump" && put("height", input(f.node, "Height"), "el relieve")) notes.delete(`del material "${name}", el relieve sale de unos nodos que no son una foto: se queda con un valor fijo`) }
  const see = put("opacity", input(top, "Alpha"), "lo transparente")
  // El alfa de la misma foto del color no es otra foto: es que está recortada
  if (see && m.maps.opacity && m.maps.color && m.maps.opacity.name === m.maps.color.name) { delete m.maps.opacity; m.alpha = "cut" }
  if (!see) m.opacity = num(1, "Alpha")
  const glow = num(0, "Emission Strength"), lit = input(top, "Emission Color", "Emission")
  if (glow > 0) { const q = put("emissive", lit, "lo que alumbra"); m.emissive = q ?? vec3(value(lit, [0, 0, 0])); m.emissiveStrength = glow; if (m.emissive.every((v) => v === 0)) m.emissiveStrength = 0 }
  const more = (key: string, v: number, skip = 0): void => { if (Math.abs(v - skip) > 1e-4) m.extra[key] = v }
  more("transmission", num(0, "Transmission Weight", "Transmission"))
  if (m.extra.transmission) m.extra.ior = num(1.45, "IOR")
  else more("ior", num(1.5, "IOR"), 1.5)
  more("coat", num(0, "Coat Weight", "Clearcoat"))
  if (m.extra.coat) m.extra.coatRoughness = num(0.03, "Coat Roughness", "Clearcoat Roughness")
  more("anisotropy", Math.min(1, num(0, "Anisotropic")))
  // 0.5 es lo corriente en Blender, y aquí es 1
  more("specular", Math.min(2, 2 * num(0.5, "Specular IOR Level", "Specular")), 1)
  more("subsurface", num(0, "Subsurface Weight", "Subsurface"))
  if (m.extra.subsurface) { const r = value(input(top, "Subsurface Radius"), [1, 0.2, 0.1]), s = num(0.05, "Subsurface Scale"); m.extra.subsurfaceRadius = vec3(r.map((v) => v * s)) }
  return m
}

// ------------------------------------------------------------------ modificadores

/** Un cambio vivo con los nombres de aquí. `needs`: el objeto que hace falta que exista ya, por su bloque. */
export type LiveModifier = { params: Record<string, unknown>; tool?: string }
/** `size`: lo que crece la malla al entrar (su escala va metida en ella), y con ella lo que se mide en metros. */
function modifiersOf(ob: Thing, box: Vec3, scale: number, notes: Set<string>): { live: LiveModifier[]; smooth?: number } {
  const live: LiveModifier[] = [], name = named(ob), lost = (what: string): void => void notes.add(`"${name}" lleva un modificador de Blender que aquí no hay (${what}): entra sin él`)
  let smooth: number | undefined
  for (const md of ob.list("modifiers")) {
    const head = md.has("modifier") ? md.sub("modifier")! : md, on = head.num("mode", 3) & 2, k = md.type, deg = (v: number): number => Math.round(((v * 180) / Math.PI) * 100) / 100, m = (v: number): number => v * scale
    if (!on) continue
    const add = (params: Record<string, unknown>, tool?: string): void => void live.push({ params: { name: head.text("name").toLowerCase().replace(/[^\p{L}\d]+/gu, "-") || undefined, ...params }, ...(tool ? { tool } : {}) })
    if (k === "SubsurfModifierData" || k === "MultiresModifierData") { const levels = Math.min(4, Math.max(md.num("levels", md.num("lvl")), md.num("renderLevels", md.num("renderlvl")))); if (k === "MultiresModifierData") lost("la escultura por niveles"); else if (levels > 0) add({ type: "subdivision", levels }) }
    else if (k === "MirrorModifierData") { if (md.address("mirror_ob")) { lost(`${head.text("name")}, respecto a otro objeto`); continue } for (const [axis, bit] of [["x", 8], ["y", 16], ["z", 32]] as const) if (md.num("flag") & bit) add({ type: "mirror", axis }) }
    else if (k === "ArrayModifierData") {
      const how = md.num("offset_type"), by = md.nums("offset"), rel = md.nums("scale"), fit = md.num("fit_type"), offset = [0, 1, 2].map((i) => m((how & 1 ? by[i] : 0)) + (how & 2 ? rel[i] * box[i] : 0))
      if (how & 4 || fit === 2) lost(`${head.text("name")}, por otro objeto o por una curva`)
      else add(fit === 1 ? { type: "array", offset, fit: m(md.num("length")) } : { type: "array", count: Math.max(1, md.num("count", 2)), offset })
    } else if (k === "SolidifyModifierData") add({ type: "solidify", thickness: Math.max(1e-6, m(Math.abs(md.num("offset", 0.01)))) })
    else if (k === "BevelModifierData") { if (md.num("affect_type", 1) === 0) { lost(`${head.text("name")}, de puntos`); continue } const angle = md.num("lim_flags") & 8 ? deg(md.num("bevel_angle")) : 0; add({ type: "bevel", width: Math.max(1e-6, m(md.num("value", 0.1))), segments: Math.max(1, md.num("res", 1)), ...(angle > 0 ? { edges: { sharp: angle } } : {}) }) }
    else if (k === "BooleanModifierData") { const tool = md.to("object"); if (tool) add({ type: "boolean", mode: ["intersection", "union", "difference"][md.num("operation")] ?? "difference" }, String(tool.at)); else lost(head.text("name")) }
    else if (k === "DecimateModifierData") add({ type: "decimate", ratio: Math.max(0.01, md.num("percent", 1)) })
    else if (k === "WireframeModifierData") add({ type: "wire", thickness: Math.max(1e-6, m(md.num("offset", 0.02))) })
    else if (k === "SimpleDeformModifierData" && [1, 2, 3].includes(md.num("mode"))) { const mode = md.num("mode"), axis = "xyz"[md.num("deform_axis")] ?? "z"; add(mode === 3 ? { type: "deform", kind: "taper", axis, amount: md.num("factor") } : { type: "deform", kind: mode === 1 ? "twist" : "bend", axis, angle: deg(md.num("factor")) }) }
    else if (k === "TriangulateModifierData" || k === "WeightedNormalModifierData" || k === "ArmatureModifierData" || k === "UVProjectModifierData") continue
    else if (k === "EdgeSplitModifierData") smooth = deg(md.num("split_angle", 0.52))
    else if (k === "NodesModifierData") { const g = named(md.to("node_group")); if (/smooth by angle/i.test(g)) smooth = 30; else lost(g ? `los nodos "${g}"` : "unos nodos de geometría") }
    else lost(head.text("name") || k.replace("ModifierData", ""))
  }
  return { live, ...(smooth !== undefined ? { smooth } : {}) }
}

// ------------------------------------------------------------------ objetos

const MESH = 1, CURVE = 2, FONT = 4, LAMP = 10, CAMERA = 11, ARMATURE = 25

/** Los puntos de una curva, ya repartidos. */
function linesOf(cu: Thing): { points: Vec3[]; closed: boolean }[] {
  return cu.list("nurb").flatMap((nu) => {
    const closed = (nu.num("flagu") & 1) === 1, n = nu.num("pntsu"), steps = Math.max(2, nu.num("resolu", 12)), out: Vec3[] = []
    if (nu.num("type") === 1) {
      const b = nu.row("bezt", n).map((x) => { const v = x.nums("vec"); return [vec3(v.slice(0, 3)), vec3(v.slice(3, 6)), vec3(v.slice(6, 9))] })
      for (let i = 0; i < n - (closed ? 0 : 1); i++) { const [, p, h] = b[i], [g, q] = b[(i + 1) % n]; for (let k = 0; k < steps; k++) { const t = k / steps, u = 1 - t; out.push([0, 1, 2].map((e) => u * u * u * p[e] + 3 * u * u * t * h[e] + 3 * u * t * t * g[e] + t * t * t * q[e]) as Vec3) } }
      if (!closed && b.length) out.push(b[n - 1][1])
    } else out.push(...nu.row("bp", n).map((x) => vec3(x.nums("vec"))))
    return out.length > 1 ? [{ points: out, closed }] : []
  })
}

/** Lee un .blend. `sibling`: el archivo de al lado que nombre, si está donde se puede mirar. */
export function readBlend(bytes: Buffer, name: string, sibling: (ref: string) => string | null, o: { cameras?: boolean; lights?: boolean; still?: boolean }): Model {
  const file = new BlendFile(bytes), notes = new Set<string>(), parts: ModelPart[] = [], tree: ModelNode[] = [], strands: ModelStrands[] = [], materials: ModelMaterial[] = [], rigs: NonNullable<Model["rigs"]> = []
  const glob = file.all("GLOB")[0], scene = glob?.to("curscene") ?? file.all("SC")[0], shapes = new Map<number, Shape | null>(), slots = new Map<number, number>(), images = new Map<number, ModelImage | null>()
  const picture = (im: Thing): ModelImage | null => {
    if (images.has(im.at)) return images.get(im.at)!
    const path = im.text("name") || im.text("filepath"), label = named(im) || path.split(/[\\/]/).at(-1)! || "foto", packs = im.list("packedfiles"), pack = packs[0]?.to("packedfile") ?? im.to("packedfile")
    let out: ModelImage | null = null
    // Losetas: una imagen por cada cuadrado de las UV
    if (im.num("source") === 6) {
      const inside = new Map(packs.map((p) => [p.num("tile_number"), p.to("packedfile")])), tiles = im.list("tiles").flatMap((t): Tile[] => { const n = t.num("tile_number"), p = inside.get(n), data = p?.raw(p.address("data"), p.num("size")), full = data ? null : sibling(path.replace(/^\/\//, "").replaceAll("\\", "/").replace(UDIM, String(n))); return data ? [{ n, bytes: new Uint8Array(data), name: `${label} ${n}`, stamp: "" }] : full ? [{ n, bytes: readFileSync(full), name: full, stamp: "" }] : [] })
      if (tiles.length) { const { bytes, ...patch } = sewn(tiles, "color"); out = { bytes: new Uint8Array(bytes), ext: ".png", name: label.replace(/\.\w+$/, "").replace(UDIM, "udim"), patch } }
    } else if (pack) { const data = pack.raw(pack.address("data"), pack.num("size")); if (data) out = { bytes: new Uint8Array(data), ext: (extname(path) || (data[0] === 0xff ? ".jpg" : ".png")).toLowerCase(), name: label.replace(/\.\w+$/, "") } }
    else { const full = sibling(path.replace(/^\/\//, "").replaceAll("\\", "/")); if (full) out = { file: full, ext: extname(full).toLowerCase(), name: label.replace(/\.\w+$/, "") } }
    if (!out) notes.add(`no encuentro la foto "${label}": estaba en ${path || "la memoria de Blender, sin guardar"}`)
    images.set(im.at, out)
    return out
  }
  const slotOf = (ma: Thing | null): number => { const key = ma?.at ?? -1; let i = slots.get(key); if (i === undefined) { slots.set(key, (i = materials.length)); materials.push(ma ? materialOf(ma, picture, notes) : { name: "blender", color: [0.8, 0.8, 0.8], opacity: 1, metallic: 0, roughness: 0.5, emissive: [0, 0, 0], emissiveStrength: 0, extra: {}, maps: {}, apart: {}, bump: 1, alpha: "ignore", repeat: "tile" }) } return i }

  // Qué hay en la escena: lo que cuelga de su colección, y lo que cada colección esconde
  const seen = new Map<number, { ob: Thing; hidden: boolean }>(), walk = (c: Thing | null, hidden: boolean, deep = 0): void => {
    if (!c || deep > 32) return
    const off = hidden || (c.num("flag") & 0b1000) !== 0
    for (const x of c.list("gobject")) { const ob = x.to("ob"); if (ob && !(seen.get(ob.at)?.hidden === false)) seen.set(ob.at, { ob, hidden: off }) }
    for (const x of c.list("children")) walk(x.to("collection"), off, deep + 1)
  }
  walk(scene?.to("master_collection") ?? null, false)
  if (!seen.size) for (const ob of file.all("OB")) seen.set(ob.at, { ob, hidden: false })
  // Dónde está cada cosa: ahora mismo (lo guardado) y, si se mueve, en cada fotograma
  const moves = new Moves(scene, notes), movers: { ob: Thing; up: Thing | null; base: Mat4; data: Thing | null }[] = [], worldOf = (ob: Thing): Mat4 => moves.world(ob, null)
  const place = new Map<string, number>(), bones = new Map<number, number>(), bound = new Map<ModelPart, { rig: number; idx: Uint16Array; w: Float32Array; groups: string[] }>()
  /** Un objeto, y lo que lleva dentro si es la copia de una colección. `under`: desde dónde se mira. */
  const put = (ob: Thing, hidden: boolean, base: Mat4, parent: number, path: string, deep: number): void => {
    const type = ob.num("type"), data = ob.to("data"), bone = ob.num("partype") === 7 ? ob.text("parsubstr") : "", tied = bone && !o.still && ob.to("parent") ? bones.get(ob.to("parent")!.at) : undefined, world = m4.mul(base, tied === undefined || type !== MESH ? worldOf(ob) : m4.mul(moves.carrier(ob, null, true), moves.local(ob, null))), label = named(ob), key = `${path}${ob.at}`, node = (n: Partial<ModelNode>): number => { const i = tree.push({ name: label, matrix: world, part: null, parent, key, ...(hidden || ob.num("restrictflag") & 4 ? { hidden: true as const } : {}), ...(o.still ? {} : { node: movers.push({ ob, up: deep ? null : carried, base, data }) - 1 }), ...n }) - 1; place.set(key, i); return i }, carried = parent < 0 ? null : ob.to("parent")
    if (type === MESH && data) {
      if (!shapes.has(data.at)) { shapes.set(data.at, shapeOf(data)); const s = shapes.get(data.at); if (s?.loose) notes.add(`"${label}" lleva ${s.loose} puntos sueltos, sin caras: se quedan fuera`) }
      const s = shapes.get(data.at)
      if (!s) { notes.add(`"${label}" no tiene caras: no entra`); return }
      // Sus materiales: los de la malla, o los que lleve el objeto en su lugar
      const own = ob.num("matbits") ? [...(ob.raw(ob.address("matbits"), ob.num("totcol")) ?? [])] : [], total = Math.max(1, ob.num("totcol"), data.num("totcol")), list = Array.from({ length: total }, (_, i) => { const from = own[i] ? ob : data, a = from.address("mat") ? from.raw(from.address("mat") + BigInt(8 * i), 8) : null; return slotOf(a ? file.thingAt(a.readBigUint64LE(0)) : null) })
      const FM = s.mesh.FM.map((m) => list[Math.min(total - 1, m)]), mesh = new PolyMesh(s.mesh.P, s.mesh.FO, s.mesh.FV, s.mesh.FR, FM, s.mesh.regions), b = mesh.bbox(), size = m4.decompose(world).s, k = Math.cbrt(Math.abs(size[0] * size[1] * size[2])) || 1, box = v3.sub(b.max, b.min).map((v, i) => v * Math.abs(size[i])) as Vec3, { live, smooth } = modifiersOf(ob, box, k, notes)
      if (live.length && Math.max(...size.map(Math.abs)) > 1.02 * Math.min(...size.map(Math.abs)) && live.some((x) => ["bevel", "solidify", "wire"].includes(String(x.params.type)))) notes.add(`"${label}" está estirado más por un lado que por otro: el grosor de sus modificadores es el de media`)
      const rig = ob.list("modifiers").map((m) => (m.type === "ArmatureModifierData" ? m.to("object") : null)).find((x) => x) ?? null
      const part: ModelPart = { name: label, mesh, uv: s.uv, matrix: world, smooth: smooth ?? s.smooth, ...(s.sheets.length ? { sheets: s.sheets } : {}), ...(s.morphs ? { morphs: s.morphs } : {}), ...(live.length ? { modifiers: live } : {}) }
      if (tied !== undefined) { const b = rigs[tied]?.bones.find((x) => (x.source ?? x.name) === bone); if (b) part.skin = { rig: tied, bone: b.name } }
      if (rig && s.weights && !o.still) bound.set(part, { rig: rig.at, ...s.weights, groups: s.weights.groups.length ? s.weights.groups : ob.list("defbase").map((g) => g.text("name")) })
      node({ part: parts.push(part) - 1 })
      return
    }
    if (type === LAMP && data) {
      if (!o.lights) return
      const how = data.num("type"), watts = (data.num("energy_new") || data.num("energy")) * 2 ** data.num("exposure"), color = linearToHex(data.num("r", 1), data.num("g", 1), data.num("b", 1)), deg = 180 / Math.PI
      node({ light: { per: 1, power: watts, color, ...(how === 1 ? { type: "sun", angle: data.num("sun_angle") * deg } : how === 2 ? { type: "spot", angle: data.num("spotsize", 0.8) * deg, blend: data.num("spotblend", 0.15), radius: data.num("radius") } : how === 4 ? { type: "area", size: [data.num("area_size", 1), data.num("area_shape") % 4 ? data.num("area_sizey", 1) : data.num("area_size", 1)] as const } : { type: "point", radius: data.num("radius") }) } })
      return
    }
    if (type === CAMERA && data) {
      if (!o.cameras) return
      const wide = data.num("sensor_x", 36), lens = (data.num("lens", 50) * 36) / (data.num("sensor_fit") === 2 ? data.num("sensor_y", 24) : wide), shift = [data.num("shiftx"), data.num("shifty")] as const, dof = data.sub("dof")
      node({ camera: data.num("type") === 1 ? { ortho: data.num("ortho_scale", 6) } : { lens, ...(shift[0] || shift[1] ? { shift } : {}), ...(dof && dof.num("flag") & 1 ? { fstop: dof.num("aperture_fstop", 2.8) } : {}) } })
      return
    }
    if ((type === CURVE || type === FONT) && data) {
      const solid = data.num("ext1") || data.num("ext2") || data.num("extrude") || data.num("bevel_radius") || data.address("bevobj")
      if (type === FONT) notes.add(`"${label}" es un texto de Blender: escríbelo aquí con mesh.text`)
      else { const lines = linesOf(data); if (lines.length) strands.push({ name: label, lines, matrix: world }); if (solid) notes.add(`"${label}" es una curva con grosor: entra la curva, y mesh.tube { along } le da cuerpo`) }
      return
    }
    if (type === ARMATURE && data && !o.still) { bones.set(ob.at, rigs.length); const r = rigOf(ob, data, world, label, moves, deep ? [] : file.all("AC"), notes); if (r) { rigs.push(r.rig); node({ rig: rigs.length - 1, matrix: r.matrix, bake: r.into }); return } bones.delete(ob.at) }
    const inside = ob.num("transflag") & 256 ? ob.to("dup_group") ?? ob.to("instance_collection") : null, self = node({})
    if (!inside || deep > 4) return
    const within = (c: Thing, off: boolean, d: number): void => { const base2 = m4.mul(world, m4.translation(v3.scale(vec3(c.nums("dupli_ofs").length ? c.nums("dupli_ofs") : c.nums("instance_offset")), -1))); for (const x of c.list("gobject")) { const q = x.to("ob"); if (q) put(q, off, base2, self, `${key}/`, deep + 1) } if (d < 16) for (const x of c.list("children")) { const q = x.to("collection"); if (q) within(q, off, d + 1) } }
    within(inside, hidden, 0)
  }
  // El que lleva a otro, antes que él
  const order = [...seen.values()], up = (ob: Thing): number => { let n = 0; for (let p = ob.to("parent"); p && n < 64; p = p.to("parent")) n++; return n }
  order.sort((a, b) => up(a.ob) - up(b.ob))
  for (const { ob, hidden } of order) { const p = ob.to("parent"); put(ob, hidden, m4.identity(), p ? place.get(String(p.at)) ?? -1 : -1, "", 0) }
  // Lo que se dobla con un esqueleto: sus pesos, con los huesos por su número
  for (const part of parts) {
    const tied = bound.get(part), r = tied && bones.get(tied.rig)
    if (!tied || r === undefined || !rigs[r]) continue
    const at2 = new Map(rigs[r].bones.map((b, i) => [b.source ?? b.name, i])), idx = new Uint16Array(tied.idx.length), w = new Float32Array(tied.w.length)
    for (let v = 0; v < idx.length; v += 4) { let sum = 0; for (let k = 0; k < 4; k++) { const b = at2.get(tied.groups[tied.idx[v + k]] ?? ""); if (b !== undefined && tied.w[v + k] > 0) (idx[v + k] = b), (w[v + k] = tied.w[v + k]), (sum += tied.w[v + k]) } if (sum > 0) for (let k = 0; k < 4; k++) w[v + k] /= sum; else w[v] = 1 }
    const into = m4.mul(m4.invert(tree.find((n) => n.rig === r)!.matrix), part.matrix), node = tree.find((n) => n.part === parts.indexOf(part))!
    part.mesh = part.mesh.transformed(into)
    if (part.morphs) part.morphs = { ...part.morphs, keys: turnMorphs(part.morphs.keys, into) }
    part.matrix = m4.identity()
    part.skin = { rig: r, idx, w }
    node.parent = tree.findIndex((n) => n.rig === r)
  }
  const said = [...notes]
  // La luz de alrededor no se cambia sola: es de toda la escena, y puede haber más cosas en ella
  const wo = o.lights ? scene?.to("world") : null
  if (wo) {
    const t = wo.to("nodetree"), back = t?.list("nodes").find((n) => kind(n) === "ShaderNodeBackground"), wired = !!t && !!back && wiresOf(t).from.has(input(back, "Color")?.at ?? -1), color = back ? value(input(back, "Color"), [0, 0, 0]) : [wo.num("horr"), wo.num("horg"), wo.num("horb")], strength = back ? value(input(back, "Strength"), [1])[0] : 1, hex = linearToHex(color[0], color[1], color[2])
    said.unshift(wired ? "su luz de alrededor sale de una foto o de un cielo de Blender: ponla con scene.environment { image } o { preset: 'sky' }" : strength * Math.max(...color.slice(0, 3)) < 1e-4 ? "allí no hay luz alrededor: para verlo igual, scene.environment { strength: 0 } y scene.set { background: '#000000' }" : `allí todo recibe una luz lisa: para verlo igual, scene.environment { preset: 'color', top: '${hex}', bottom: '${hex}', strength: ${Math.round(strength * 1000) / 1000} }`)
  } else if (o.lights && scene) said.unshift("allí no hay luz alrededor: para verlo igual, scene.environment { strength: 0 } y scene.set { background: '#000000' }")
  // El revelado de aquí es el de Blender con su «contraste medio-alto»: con el suyo de serie, algo más apagado
  const view = o.cameras || o.lights ? scene?.sub("view_settings") : null, curve = view?.text("view_transform") ?? "", finish = view?.text("look") ?? "", ev = view?.num("exposure") ?? 0
  if (view) { const set = [...(curve === "AgX" && !/contrast/i.test(finish) ? ["contrast: 0.833"] : curve === "Standard" || curve === "Khronos PBR Neutral" ? ["tone: 'neutral'"] : curve === "Filmic" ? ["tone: 'filmic'"] : []), `exposure: ${Math.round(ev * 100) / 100}`]; said.push(`para que la imagen salga con el mismo tono que allí, scene.set { ${set.join(", ")} }`) }
  return { parts, materials, notes: said.length > 14 ? [...said.slice(0, 13), `y ${said.length - 13} avisos más del mismo estilo`] : said, unit: scene?.sub("unit")?.num("scale_length", 1) || 1, tree, ...(strands.length ? { strands } : {}), ...(rigs.length ? { rigs } : {}), ...(movers.length ? { upright: true as const, takes: (i, frame, post, _, { power }) => takeOf(moves, movers[i], tree.find((n) => n.node === i)!, frame, post, power), between: () => m4.identity() } : {}) }
}

/** Lo que hace un objeto en lo que dura la escena, en claves: dónde está respecto a lo que lo lleva, si se ve, sus gestos, y su luz o su lente. */
function takeOf(moves: Moves, { ob, up, base, data }: { ob: Thing; up: Thing | null; base: Mat4; data: Thing | null }, n: ModelNode, frame: Mat4, post: Mat4, power: (l: NonNullable<ModelNode["light"]>, watts: number) => number): { [name: string]: Take } {
  const tracks: { [what: string]: Track } = {}, type = ob.num("type"), key = type === MESH ? data?.to("key") ?? null : null, ruled = ob.list("constraints").length > 0, up0 = ob.to("parent"), astray = (up0 && up0.at !== up?.at) || (ob.num("partype") === 7 && type !== MESH)
  const goes = moves.moves(ob, /^(delta_)?(location|rotation|scale)/)
  // Lo que cuelga de un hueso ya va con él
  if ((goes || ruled || astray) && !(n.part !== null && ob.num("partype") === 7)) {
    const chain: Thing[] = [ob], follows = (x: Thing): void => { for (const c of x.list("constraints")) { const t = c.to("data")?.to("tar"); if (t && !chain.some((q) => q.at === t.at)) (chain.push(t), climb(t)) } }, climb = (x: Thing): void => { follows(x); for (let p = x.to("parent"); p && !chain.some((q) => q.at === p!.at); p = p.to("parent")) (chain.push(p), follows(p)) }
    climb(ob)
    const plainly = goes && !ruled && !astray && !moves.moves(ob, /^delta_/) && ob.num("rotmode") === 1 && !ob.nums("dloc").some((v) => v !== 0) && !ob.nums("dscale").some((v) => v !== 1 && v !== 0), read = (k: string): number[] => ob.nums(k), inv = up ? mat4(ob.nums("parentinv")) : m4.identity()
    const got = plainly ? { t: moves.track(ob, "location", read("loc"), (v) => v, 1e-4), r: moves.track(ob, "rotation_euler", read("rot"), (v) => v.map((x) => (x * 180) / Math.PI), 0.02), s: moves.track(ob, "scale", read("size"), (v) => v, 1e-4) } : null
    // Con sus propias claves si son de las corrientes: así se pueden seguir tocando
    if (got && m4.mul(base, inv).every((v, i) => Math.abs(v - (i % 5 ? 0 : 1)) < 1e-9)) for (const [k, v] of Object.entries(got)) { if (v) tracks[k] = v } else {
      const end = moves.until(chain), size = Math.max(1e-3, Math.hypot(...[12, 13, 14].map((i) => n.matrix[i])) * 0.1, 1)
      Object.assign(tracks, moves.sampled((f) => m4.mul(up ? m4.invert(moves.world(up, f)) : base, moves.world(ob, f)), end, size))
    }
    // Lo que lleva escala metida en la malla o cuelga torcido necesita las tres cosas a la vez
    if (Object.keys(tracks).length) for (const [k, v] of [["t", read("loc")], ["r", read("rot").map((x) => (x * 180) / Math.PI)], ["s", read("size")]] as const) tracks[k] ??= { t: [0], v: [v], ease: "linear" }
  }
  const shows = moves.moves(ob, /^hide_render/) ? "hide_render" : moves.moves(ob, /^hide_viewport/) ? "hide_viewport" : ""
  if (shows) { const end = moves.until([ob]), t: number[] = [], v: boolean[] = []; for (let f = moves.first; f <= end; f++) { const on = moves.value(ob, shows, 0, 0, f) < 0.5; if (on !== v.at(-1)) (t.push(moves.seconds(f)), v.push(on)) } tracks.visible = { t, v, ease: "step" } }
  const add = (what: string, k: Track | null): void => { if (k) tracks[what] = k }
  if (key) for (const b of key.list("block").slice(1)) { const name = b.text("name"); add(`morphs.${name}`, moves.track(key, `key_blocks["${name}"].value`, [b.num("curval")], ([v]) => v, 1e-3)) }
  if (n.light && data) {
    const l = n.light, ev = 2 ** data.num("exposure")
    add("light.power", moves.track(data, "energy", [data.num("energy_new") || data.num("energy")], ([v]) => power(l, v * ev), 1e-3 * Math.max(1, l.power), true))
    add("light.color", moves.track(data, "color", [data.num("r", 1), data.num("g", 1), data.num("b", 1)], ([a, b, c]) => linearToHex(a, b, c), 2e-3, false))
    if (l.type === "spot") add("light.angle", moves.track(data, "spot_size", [data.num("spotsize", 0.8)], ([v]) => (v * 180) / Math.PI, 0.02))
  }
  if (n.camera && data) {
    const wide = data.num("sensor_fit") === 2 ? data.num("sensor_y", 24) : data.num("sensor_x", 36)
    if ("lens" in n.camera) add("camera.lens", moves.track(data, "lens", [data.num("lens", 50)], ([v]) => (v * 36) / wide, 0.01))
    if ("ortho" in n.camera) add("camera.ortho", moves.track(data, "ortho_scale", [data.num("ortho_scale", 6)], ([v]) => v * (n.camera && "ortho" in n.camera ? 1 : 1), 1e-3))
  }
  if (!Object.keys(tracks).length) return {}
  const end = Math.max(...Object.values(tracks).map((k) => k.t.at(-1)!)), own = named(ob.to("adt")?.to("action")) || named((key ?? data)?.to("adt")?.to("action")) || "escena", plain = (m: Mat4): boolean => m.every((v, i) => Math.abs(v - (i % 5 ? 0 : 1)) < 1e-9)
  const same = (k: Track): boolean => { const a = [k.v[0]].flat() as number[], b = [k.v.at(-1)!].flat() as number[]; return typeof a[0] !== "number" ? a[0] === b[0] : a.every((v, i) => Math.abs(v - b[i]) < 1e-3) }
  return { [own]: { duration: Math.max(end, 1e-3), loop: !moves.goesOn(Math.round(end * moves.fps) + moves.first) && Object.values(tracks).every(same) && Object.values(tracks).some((k) => k.t.length > 2), tracks, ...(plain(frame) ? {} : { frame }), ...(plain(post) ? {} : { post }) } }
}

/** Un esqueleto en su sitio, con la postura en que se guardó y sus animaciones: la que tiene puesta primero y, detrás, las demás del archivo que son suyas. */
function rigOf(ob: Thing, arm: Thing, world: Mat4, label: string, moves: Moves, actions: readonly Thing[], notes: Set<string>): { rig: NonNullable<Model["rigs"]>[number]; matrix: Mat4; into: Mat4 } | null {
  const bones: Bone[] = [], { t, r } = m4.decompose(world), yaw = r[2], matrix = m4.mul(m4.translation(t), m4.rotationEuler([0, 0, yaw])), into = m4.mul(m4.invert(matrix), world), used = new Set<string>()
  const walk = (b: Thing, parent: string | null): void => {
    const source = b.text("name"), base = source.toLowerCase().replace(/[^\p{L}\d.]+/gu, "-") || "hueso"
    let name = base
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`
    used.add(name)
    bones.push({ name, parent, head: m4.point(into, vec3(b.nums("arm_head"))), tail: m4.point(into, vec3(b.nums("arm_tail"))), source })
    for (const c of b.list("childbase")) walk(c, name)
  }
  for (const b of arm.list("bonebase")) walk(b, null)
  if (!bones.length) return null
  const flat = bones.flatMap((b) => [b.head, b.tail]), size = Math.max(1e-6, ...[0, 1, 2].map((i) => Math.max(...flat.map((p) => p[i])) - Math.min(...flat.map((p) => p[i])))), body = poser(bones, size), rests = new Map([...bonesOf(arm)].map(([k, b]) => [k, m4.mul(m4.invert(mat4(b.nums("arm_mat"))), m4.invert(into))])), clips: NonNullable<Model["rigs"]>[number]["clips"] = {}
  const turned = (at: ReadonlyMap<string, Mat4>) => body.poseOf(bones.map((b) => { const m = at.get(b.source!); return m ? m4.mul(m4.mul(into, m), rests.get(b.source!)!) : m4.identity() }))
  const baked = (name: string, from: number, to: number, zero: number, end: number, at: (f: number) => ReadonlyMap<string, Mat4>): void => {
    const frames = Array.from({ length: Math.min(20000, Math.max(1, Math.round(to - from) + 1)) }, (_, i) => from + i), { clip, idle } = clipOf(bones, body, frames.map((f) => (f - zero) / moves.fps), frames.map((f) => turned(at(f))), (end - zero) / moves.fps, [], name === first && moves.goesOn(end))
    if (!idle || clip.keys.length > 1) clips[name] = clip
  }
  const first = named(ob.to("adt")?.to("action")) || "escena", saved = new Map((ob.to("pose")?.list("chanbase") ?? []).map((c) => [c.text("name"), c.nums("pose_mat")] as const).filter(([, m]) => m.some((v) => v !== 0)).map(([k, m]) => [k, mat4(m)]))
  const driven = (ob.to("pose")?.list("chanbase") ?? []).some((c) => c.list("constraints").length > 0)
  if (moves.moves(ob, /^pose\.bones/) || driven) { const end = moves.until([ob, ...driven ? [...targetsOf(ob)] : []]); if (end > moves.first) baked(first, moves.first, end, moves.first, end, (f) => moves.pose(ob, f)) }
  for (const a of moves.others(ob, actions)) { let name = a.name; for (let n = 2; clips[name]; n++) name = `${a.name}.${n}`; const own = new Map<number, ReadonlyMap<string, Mat4>>(); baked(name, a.from, a.to, a.from, a.to, (f) => { let m = own.get(f); if (!m) own.set(f, (m = moves.pose(ob, f, a.layers))); return m }) }
  // Lo que aquí se ha calculado contra lo que Blender dejó guardado: si no casa, es que algo suyo no se sabe hacer
  if (saved.size) { const mine = moves.pose(ob, null), off = [...saved].filter(([k, m]) => { const q = mine.get(k); return q && Math.hypot(q[12] - m[12], q[13] - m[13], q[14] - m[14]) > 0.02 * size }).map(([k]) => k); if (off.length) notes.add(`"${label}": ${off.length === 1 ? `el hueso "${off[0]}" no queda` : `${off.length} huesos ("${off.slice(0, 3).join('", "')}"…) no quedan`} donde los pone Blender, por sus restricciones: hornea allí la acción (Bake Action) o pásalo en un .glb`) }
  const pose = body.written(turned(saved.size ? saved : moves.pose(ob, null)))
  if (body.skewed) notes.add(`algún hueso de "${label}" se estira más por un lado que por otro, y aquí crece igual por todos: puede no quedar idéntico`)
  return { rig: { name: label, at: t, yaw, bones, pose, clips }, matrix, into }
}
/** A quién siguen los huesos de un esqueleto. */
function targetsOf(ob: Thing): Set<Thing> {
  const out = new Set<Thing>()
  for (const c of ob.to("pose")?.list("chanbase") ?? []) for (const x of c.list("constraints")) for (const k of ["tar", "poletar"]) for (let t = x.to("data")?.to(k) ?? null; t; t = t.to("parent")) out.add(t)
  return out
}
