// La escena, contada para los formatos que solo saben de mallas quietas (OBJ, STL, PLY): cada objeto como se ve ahora, con su sitio, y sus materiales.

import { DEFAULT_MATERIAL, type Obj, type State, cornersOfSheet, evaluatedMesh, isMorphed, isPosed, isShown, shownTriangles, uvOf, worldCurve, worldMatrix } from "../core/doc.ts"
import { type Mat4, m4, v3 } from "../math/vec.ts"
import { encodePNG } from "../look/png.ts"
import { cornersIn } from "../mesh/mesh.ts"
import { colorNames, uvNames } from "../mesh/sheets.ts"
import { hexToLinear } from "../tex/color.ts"
import { isTintedOnly, sampledCorners, tintedCorners } from "../tex/tinted.ts"
import { Z_UP_TO_Y_UP } from "./files.ts"
import type { ExportTexture } from "./glb.ts"
import type { Extra, Paint, Shape } from "./mesh-out.ts"

/** Los materiales, sin repetir, con el número de cada uno. */
function painter(state: State, title: string): { paints: Paint[]; plain: (id: string | undefined, white?: boolean) => number; baked: (o: Obj, id: string | undefined, t: ExportTexture) => number } {
  const paints: Paint[] = [], known = new Map<string, number>(), names = new Set<string>(), shots = new Map<string, Paint["images"]>()
  const add = (key: string, name: string, make: () => Omit<Paint, "name">): number => {
    let i = known.get(key)
    if (i === undefined) { let own = name; for (let n = 2; names.has(own.toLowerCase()); n++) own = `${name}-${n}`; names.add(own.toLowerCase()); known.set(key, (i = paints.push({ name: own, ...make() }) - 1)) }
    return i
  }
  const rgb = (hex: string, k = 1): number[] => { const c = [0, 0, 0]; hexToLinear(hex, c); return c.map((v) => v * k) }
  const base = (id: string | undefined): Omit<Paint, "name"> & { name: string } => { const m = (id && state.materials.get(id)) || DEFAULT_MATERIAL; return { name: m.name || m.id, color: rgb(m.color), metallic: m.metallic, roughness: m.roughness, opacity: m.opacity, transmission: m.transmission ?? 0, ior: m.ior ?? 1.5, emissive: rgb(m.emissive, Math.min(1, m.emissiveStrength)), ...(m.coat ? { coat: m.coat } : {}), ...(m.sheen ? { sheen: m.sheen } : {}) } }
  return {
    paints,
    plain: (id, white = false) => { const own = id && state.materials.has(id) ? id : "default"; return add(`${own}${white ? " blanco" : ""}`, (state.materials.get(own) ?? DEFAULT_MATERIAL).name || own, () => ({ ...base(own), ...(white ? { color: [1, 1, 1] } : {}) })) },
    baked: (o, id, t) => add(`${t.key}|${t.tone ?? ""}|${id}`, o.id, () => {
      let images = shots.get(t.key)
      if (!images) {
        const { size, maps, alpha } = t.baked, n = size * size, part = (data: Uint8Array, pick: number[]): Buffer => { const out = new Uint8Array(n * pick.length); for (let i = 0; i < n; i++) for (let c = 0; c < pick.length; c++) out[i * pick.length + c] = data[i * 4 + pick[c]]; return encodePNG(size, size, out, pick.length as 1 | 3, "photo") }, as = (what: string): string => `${title}-${t.key}-${what}.png`, all: Record<string, { as: string; png: () => Buffer }> = {}
        const color = maps.color as Uint8Array, orm = maps.orm as Uint8Array, even = (c: number): boolean => { for (let i = 1; i < n; i++) if (orm[i * 4 + c] !== orm[c]) return false; return true }
        all.color = { as: as("color"), png: () => part(color, [0, 1, 2]) }
        if (orm) { all.roughness = { as: as("rugosidad"), png: () => part(orm, [1]) }; if (!even(2) || orm[2] > 0) all.metallic = { as: as("metal"), png: () => part(orm, [2]) } }
        if (maps.normal) all.normal = { as: as("normal"), png: () => part(maps.normal as Uint8Array, [0, 1, 2]) }
        if (maps.emissive && t.baked.maxEmission > 0) all.emissive = { as: as("luz"), png: () => part(maps.emissive as Uint8Array, [0, 1, 2]) }
        if (alpha !== "opaque") all.opacity = { as: as("opacidad"), png: () => part(color, [3]) }
        shots.set(t.key, (images = all))
      }
      const { name: _n, ...m } = base(id)
      return { ...m, color: t.tone ?? [1, 1, 1], opacity: 1, metallic: images!.metallic ? 1 : 0, images: images! }
    }),
  }
}

/** Para un OBJ: con la Y arriba, sus UV o las de sus imágenes, y sus materiales. */
export function shapesOBJ(state: State, objs: readonly Obj[], title: string, textures?: ReadonlyMap<string, ExportTexture>): { shapes: Shape[]; paints: Paint[] } {
  const { paints, plain, baked } = painter(state, title.replace(/\s+/g, "_"))
  const shapes = objs.map((o): Shape => {
    const mesh = evaluatedMesh(o), tex = textures?.get(o.id), posed = isMorphed(o) || isPosed(o), tinted = !tex && isTintedOnly(state, o), uv = tex ? null : uvOf(o), ids = o.materials.length ? o.materials : [undefined]
    return {
      name: o.id, world: m4.mul(Z_UP_TO_Y_UP, worldMatrix(state, o)), slots: ids.map((id) => (tex ? baked(o, id, tex) : plain(id, tinted))),
      form: { mesh, smooth: o.smooth, ...(tex || posed ? { tri: shownTriangles(o), posed } : {}), atlas: tex && { uv: tex.uv }, uv: uv?.length === mesh.FV.length * 2 ? [{ name: "UVMap", data: uv }] : [], colors: tinted ? [{ name: "color", data: tintedCorners(state, o) }] : [] },
    }
  })
  return { shapes, paints }
}
/** Las curvas que se ven (o solo esas), como líneas de un OBJ. */
export const strandsOBJ = (state: State, ids?: readonly string[]): { name: string; points: number[][]; closed: boolean }[] => [...state.objects.values()].filter((o) => o.curve && isShown(state, o) && (!ids || ids.includes(o.id))).map((o) => { const { route } = worldCurve(state, o); return { name: o.id, closed: route.closed, points: route.points.map((p) => m4.point(Z_UP_TO_Y_UP as Mat4, p)) } })
/** ¿Le caben a un OBJ sus colores? Solo si cada vértice es de uno: con cantos vivos van mejor en una imagen. */
export const isEvenlyTinted = (state: State, o: Obj): boolean => isTintedOnly(state, o) && Object.values(o.sheets!.of).every((s) => s.wide === 2 || s.by === "vertex")
export const shapesSTL = (state: State, objs: readonly Obj[]): Shape[] => objs.map((o) => ({ name: o.id, world: worldMatrix(state, o), slots: [0], form: { mesh: evaluatedMesh(o), smooth: 0 } }))
/** Para un PLY: el color de cada esquina, si no es liso, y con `all`, lo demás que lleve. */
export function shapesPLY(state: State, objs: readonly Obj[], all: boolean): { shapes: (Shape & { colors: Float32Array | null; extra: Extra[] })[]; face: number[][] } {
  const { paints, plain } = painter(state, "")
  const shapes = objs.map((o) => {
    const mesh = evaluatedMesh(o), extra: Extra[] = [], corners = mesh.FV.length, colors = sampledCorners(state, o)
    if (all) {
      // Hacia dónde mira cada esquina, ya en el mundo
      const { own, D } = cornersIn(mesh, o.smooth), Q = m4.normalMatrix(worldMatrix(state, o)), N = new Float32Array(corners * 3)
      for (let k = 0; k < corners; k++) { const u = own[k] * 3; N.set(v3.norm(m4.dir(Q, [D[u], D[u + 1], D[u + 2]])), k * 3) }
      extra.push({ names: ["nx", "ny", "nz"], data: N, by: "corner" })
      const uv = uvOf(o)
      if (uv?.length === corners * 2) extra.push({ names: ["s", "t"], data: uv, by: "corner" })
      for (const k of uvNames(o.sheets)) extra.push({ names: [`${k}_u`, `${k}_v`], data: cornersOfSheet(o, k)!.data, by: "corner" })
      for (const [i, k] of colorNames(o.sheets).entries()) if (i || !isTintedOnly(state, o)) extra.push({ names: ["r", "g", "b", "a"].map((c) => `${k}_${c}`), data: cornersOfSheet(o, k)!.data, by: "corner" })
      if (o.marks?.FV === mesh.FV) for (const [k, data] of Object.entries(o.marks.of)) extra.push({ names: [k], data, by: "vertex" })
    }
    return { name: o.id, world: worldMatrix(state, o), slots: (o.materials.length ? o.materials : [undefined]).map((id) => plain(id)), form: { mesh, smooth: o.smooth }, colors, extra }
  })
  return { shapes, face: paints.map((p) => [...p.color]) }
}
