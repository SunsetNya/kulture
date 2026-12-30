// El formato de imprimir: 3MF (un zip con la escena en XML, en milímetros y con colores).

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { DEFAULT_MATERIAL, type State, evaluatedMesh, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { VERSION } from "../core/version.ts"
import { triangulateFace } from "../mesh/mesh.ts"
import { drawable } from "./files.ts"
import { writeSafe } from "./safe.ts"
import { unzip, zipped } from "./zipfile.ts"

/** Una pieza leída, sin soldar: sus puntos, sus triángulos (o caras) y de qué color es cada cara. */
export type Raw = { readonly name: string; readonly pos: Float32Array; readonly index: Uint32Array; readonly mats: Uint16Array; /** 1 si el triángulo sigue la misma cara que el de antes. */ readonly fan: Uint8Array | null; readonly matrix: Mat4 }
export type RawModel = { readonly parts: Raw[]; readonly colors: { readonly name: string; readonly hex: string }[]; readonly unit: number }

const none = (): KultureError => new KultureError("no_effect", "No hay ninguna malla visible que exportar.")
const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
const n6 = (v: number): string => String(Math.round(v * 1e5) / 1e5)

/** 3MF: cada objeto, una pieza sólida con el color de sus materiales. Lo abren los laminadores y Windows. */
export function export3MF(state: State, file: string, ids?: string[]): { file: string; bytes: number; objects: number; triangles: number } {
  const objs = drawable(state, ids), colors: string[] = [], names: string[] = [], objects: string[] = [], items: string[] = []
  if (!objs.length) throw none()
  let triangles = 0
  objs.forEach((o, k) => {
    const mesh = evaluatedMesh(o).transformed(m4.mul(m4.scaling([1000, 1000, 1000]), worldMatrix(state, o))), slot = o.materials.map((id) => { const m = state.materials.get(id) ?? DEFAULT_MATERIAL, at = names.indexOf(m.id); if (at >= 0) return at; names.push(m.id); colors.push(`${m.color.toUpperCase()}${Math.round((m.opacity ?? 1) * 255).toString(16).padStart(2, "0").toUpperCase()}`); return names.length - 1 }), T: string[] = [], tris: number[] = []
    for (let f = 0; f < mesh.nf; f++) { const from = tris.length, p = slot[mesh.FM[f]] ?? slot[0]; triangulateFace(mesh, f, tris); for (let t = from; t < tris.length; t += 3) if (tris[t] !== tris[t + 1] && tris[t + 1] !== tris[t + 2] && tris[t] !== tris[t + 2]) (T.push(`<triangle v1="${tris[t]}" v2="${tris[t + 1]}" v3="${tris[t + 2]}"${p !== undefined && p !== slot[0] ? ` pid="1" p1="${p}"` : ""}/>`), triangles++) }
    objects.push(`<object id="${k + 2}" type="model" name="${xml(o.name)}"${slot.length ? ` pid="1" pindex="${slot[0]}"` : ""}><mesh><vertices>${Array.from({ length: mesh.nv }, (_, v) => `<vertex x="${n6(mesh.P[v * 3])}" y="${n6(mesh.P[v * 3 + 1])}" z="${n6(mesh.P[v * 3 + 2])}"/>`).join("")}</vertices><triangles>${T.join("")}</triangles></mesh></object>`)
    items.push(`<item objectid="${k + 2}"/>`)
  })
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="es" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">Kulture ${VERSION}</metadata><resources>${names.length ? `<basematerials id="1">${names.map((x, i) => `<base name="${xml(x)}" displaycolor="${colors[i]}"/>`).join("")}</basematerials>` : ""}${objects.join("")}</resources><build>${items.join("")}</build></model>`
  const out = zipped([
    { name: "[Content_Types].xml", data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
    { name: "_rels/.rels", data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
    { name: "3D/3dmodel.model", data: Buffer.from(model) },
  ], 1, true)
  writeSafe(file, out)
  return { file, bytes: out.length, objects: objs.length, triangles }
}

// ------------------------------------------------------------------ leer

const UNITS: { readonly [u: string]: number } = { micron: 1e-6, millimeter: 1e-3, centimeter: 1e-2, inch: 0.0254, foot: 0.3048, meter: 1 }

export function read3MF(bytes: Buffer): RawModel {
  const files = unzip(bytes), main = [...files.keys()].find((k) => /\.model$/i.test(k) && /^\/?3d\//i.test(k)) ?? [...files.keys()].find((k) => /\.model$/i.test(k))
  if (!main) throw new Error("no lleva ningún modelo dentro")
  const colors: { name: string; hex: string }[] = [], groups = new Map<string, number>(), parts: Raw[] = []
  type Solid = { name: string; pos: Float32Array; index: Uint32Array; mats: Uint16Array; kids: { id: string; path: string; m: Mat4 }[] }
  const known = new Map<string, Map<string, Solid>>(), attrs = (s: string): Record<string, string> => Object.fromEntries([...s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1].replace(/^\w+:/, ""), m[2].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")]))
  const matrix = (s: string | undefined): Mat4 => { const v = s?.trim().split(/\s+/).map(Number); return v?.length === 12 && v.every(Number.isFinite) ? [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1] : m4.identity() }
  let unit = 1e-3
  /** Los objetos de un archivo: algunos programas ponen cada pieza en el suyo. */
  const read = (path: string): Map<string, Solid> => {
    const had = known.get(path)
    if (had) return had
    const out = new Map<string, Solid>(), text = files.get(path)?.().toString("utf8") ?? ""
    known.set(path, out)
    if (path === main) unit = UNITS[attrs(/<model\b([^>]*)>/.exec(text)?.[1] ?? "").unit ?? "millimeter"] ?? 1e-3
    for (const g of text.matchAll(/<(?:\w+:)?(basematerials|colorgroup)\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?\1>/g)) { groups.set(`${path} ${attrs(g[2]).id}`, colors.length); for (const b of g[3].matchAll(/<(?:\w+:)?(?:base|color)\b([^>]*)>/g)) { const a = attrs(b[1]); colors.push({ name: a.name ?? `color ${colors.length + 1}`, hex: (a.displaycolor ?? a.color ?? "#CCCCCC").slice(0, 7).toLowerCase() }) } }
    for (const o of text.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const a = attrs(o[1]), own = a.pid !== undefined ? (groups.get(`${path} ${a.pid}`) ?? -1) + Number(a.pindex ?? 0) + 1 : 0, P: number[] = [], I: number[] = [], M: number[] = []
      for (const v of o[2].matchAll(/<vertex\b([^>]*)>/g)) { const p = attrs(v[1]); P.push(Number(p.x), Number(p.y), Number(p.z)) }
      for (const t of o[2].matchAll(/<triangle\b([^>]*)>/g)) { const p = attrs(t[1]), g = p.pid !== undefined ? groups.get(`${path} ${p.pid}`) : undefined; I.push(Number(p.v1), Number(p.v2), Number(p.v3)); M.push(g !== undefined ? g + Number(p.p1 ?? 0) + 1 : own) }
      if (P.some((v) => !Number.isFinite(v)) || I.some((v) => !(v >= 0 && v < P.length / 3))) throw new Error("una pieza tiene números que no valen")
      out.set(a.id, { name: a.name ?? "", pos: Float32Array.from(P), index: Uint32Array.from(I), mats: Uint16Array.from(M), kids: [...o[2].matchAll(/<component\b([^>]*)>/g)].map((c) => { const p = attrs(c[1]); return { id: p.objectid, path: p.path?.replace(/^\//, "") ?? path, m: matrix(p.transform) } }) })
    }
    return out
  }
  const place = (path: string, id: string, m: Mat4, name: string, depth: number): void => {
    const s = read(path).get(id)
    if (!s || depth > 16) return
    if (s.index.length) parts.push({ name: s.name || name || `pieza ${parts.length + 1}`, pos: s.pos, index: s.index, mats: s.mats, fan: null, matrix: m })
    for (const k of s.kids) place(k.path, k.id, m4.mul(m, k.m), s.name || name, depth + 1)
  }
  const top = files.get(main)!().toString("utf8")
  read(main)
  for (const i of top.matchAll(/<item\b([^>]*)>/g)) { const a = attrs(i[1]); place(a.path?.replace(/^\//, "") ?? main, a.objectid, matrix(a.transform), "", 0) }
  if (!parts.length) for (const id of read(main).keys()) place(main, id, m4.identity(), "", 0)
  return { parts, colors, unit }
}

/** El color de un material en lineal, de 0 a 1. */
export const linear = (hex: string): Vec3 => [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }) as Vec3
