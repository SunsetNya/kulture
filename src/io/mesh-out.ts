// Escribir OBJ (con su .mtl y sus imágenes), STL y PLY. Todo sale por trozos que preparan los hilos del corro y van al archivo sin juntarlos antes.

import { writeSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { KultureError } from "../core/errors.ts"
import { type Mat4, m4 } from "../math/vec.ts"
import { type PolyMesh, triangulateFace } from "../mesh/mesh.ts"
import { VERSION } from "../core/version.ts"
import { linearToSrgb } from "../tex/color.ts"
import { list } from "../core/shared.ts"
import { room, scratch, share } from "../side/pool.ts"
import { writeSafe, writeSafely } from "./safe.ts"
import { type SolidOf, distinct, solidOf } from "./solid.ts"
import { plyFaceOut, plyPointOut, stlWrite, textFaces, textLines } from "./text.ts"

/** Un objeto, listo para contarlo: `form`, lo que hace falta para poner su malla en el archivo; `slots`, el número de cada material suyo. */
export type Shape = { readonly name: string; readonly form: Omit<SolidOf, "world" | "slots">; readonly world: Mat4; readonly slots: readonly number[] }
/** Un material, con sus imágenes en PNG si las lleva. Los colores, en lineal. */
export type Paint = { readonly name: string; readonly color: readonly number[]; readonly metallic: number; readonly roughness: number; readonly opacity: number; readonly transmission: number; readonly ior: number; readonly emissive: readonly number[]; readonly coat?: number; readonly sheen?: number; readonly images?: { readonly [map: string]: { readonly as: string; readonly png: () => Buffer } } }

const LINES = 4096
/** Escribe `n` líneas repartidas: `fill` las deja en trozos de como mucho `cap` bytes por línea. */
function lines(n: number, each: number, put: (b: Uint8Array) => void, fill: (o: { step: number; cap: number; out: Uint8Array; used: Int32Array }, parts: number) => void): void {
  if (!n) return
  // En vueltas de unos cien megas: así un archivo enorme no pide de golpe toda la memoria
  const cap = LINES * each, parts = Math.ceil(n / LINES)
  scratch(() => {
    const out = room(Uint8Array, parts * cap, false), used = room(Int32Array, parts)
    fill({ step: LINES, cap, out, used }, parts)
    for (let k = 0; k < parts; k++) put(out.subarray(k * cap, k * cap + used[k]))
  })
}
/** Las UV de cada vértice, si en ninguno hay dos distintas. */
function whole(FV: Int32Array, nv: number, uv: Float32Array): Float32Array | null {
  const T = list(Float32Array, nv * 2), seen = new Uint8Array(nv)
  for (let k = 0; k < FV.length; k++) {
    const v = FV[k], a = uv[k * 2], b = uv[k * 2 + 1]
    if (!seen[v]) { seen[v] = 1; T[v * 2] = a; T[v * 2 + 1] = b } else if (T[v * 2] !== a || T[v * 2 + 1] !== b) return null
  }
  return T
}
const clean = (s: string): string => s.replace(/\s+/g, "_") || "pieza"

/** Una curva que va con ellas, ya en sus ejes: en un OBJ, una línea suelta. */
export type Strand = { readonly name: string; readonly points: readonly (readonly number[])[]; readonly closed: boolean }
export function writeOBJ(file: string, shapes: readonly Shape[], paints: readonly Paint[], strands: readonly Strand[] = []): { file: string; bytes: number; objects: number; curves?: number; files?: string[] } {
  const title = basename(file).replace(/\.obj$/i, ""), here = dirname(file), files: string[] = []
  let extra = 0
  const aside = (as: string, data: string | Buffer): void => { extra += writeSafe(join(here, as), data); files.push(as) }
  const used = new Set<number>(), bytes = writeSafely(file, (fd) => {
    let at = 0
    const raw = (b: Uint8Array): void => { for (let done = 0; done < b.length; ) { const n = writeSync(fd, b, done, b.length - done, at); done += n; at += n } }, say = (s: string): void => raw(Buffer.from(s, "utf8"))
    say(`# Kulture ${VERSION} (metros, Y arriba)\nmtllib ${clean(title)}.mtl\n`)
    let v = 1, vt = 1, vn = 1
    for (const { name, form, world, slots } of shapes) {
      const s = solidOf({ ...form, world, slots }), { P, FO, FV, normals: { D, where } } = s, nf = FO.length - 1, uv = s.uv[0], tint = s.colors[0]
      say(`o ${clean(name)}\n`)
      // El color de cada vértice, detrás de su sitio: la media de sus esquinas
      let C = new Float32Array(0)
      if (tint) { C = new Float32Array(P.length); const n = new Uint32Array(P.length / 3); for (let k = 0; k < FV.length; k++) { n[FV[k]]++; for (let c = 0; c < 3; c++) C[FV[k] * 3 + c] += tint.data[k * 4 + c] } for (let i = 0; i < C.length; i++) C[i] = linearToSrgb(C[i] / Math.max(1, n[(i / 3) | 0])) }
      lines(P.length / 3, tint ? 100 : 68, raw, (o, parts) => share("textLines", textLines, { word: 0, D: P, wide: 3, digits: 6, tint: C, ...o }, parts, 1))
      let FT: Int32Array = new Int32Array(0), nt = 0
      if (uv) {
        let T = whole(FV, P.length / 3, uv.data)
        if (T) FT = FV
        else {
          const d = distinct(FV, P.length / 3, uv.data, 2)
          T = new Float32Array(d.first.length * 2)
          for (let i = 0; i < d.first.length; i++) { T[i * 2] = uv.data[d.first[i] * 2]; T[i * 2 + 1] = uv.data[d.first[i] * 2 + 1] }
          FT = d.where
        }
        nt = T.length / 2
        lines(nt, 48, raw, (o, parts) => share("textLines", textLines, { word: 116, D: T, wide: 2, digits: 6, tint: new Float32Array(0), ...o }, parts, 1))
      }
      const nn = D.length / 3
      lines(nn, 48, raw, (o, parts) => share("textLines", textLines, { word: 110, D, wide: 3, digits: 4, tint: new Float32Array(0), ...o }, parts, 1))
      say(form.smooth > 0.5 ? "s 1\n" : "s off\n")
      // Las caras de cada material, juntas; y dentro, las de cada zona
      const { FR, regions } = form.mesh, zoned = form.mesh.nf === nf && FR.some((r) => r !== FR[0]), Z = zoned ? regions.length : 1, start = new Int32Array(s.materials.length * Z + 1), key = (f: number): number => s.slot[f] * Z + (zoned ? FR[f] : 0)
      let order = new Int32Array(0)
      if (zoned) for (let f = 0; f < nf; f++) start[key(f) + 1]++
      else { const { slot } = s; for (let f = 0; f < nf; f++) start[slot[f] + 1]++ }
      const groups = start.reduce((n, c) => n + +(c > 0), 0)
      for (let g = 0; g + 1 < start.length; g++) start[g + 1] += start[g]
      if (groups > 1) { order = new Int32Array(nf); const to = start.slice(); for (let f = 0; f < nf; f++) order[to[key(f)]++] = f }
      let widest = 3
      for (let f = 0; f < nf; f++) if (FO[f + 1] - FO[f] > widest) widest = FO[f + 1] - FO[f]
      let last = -1
      for (let g = 0; g + 1 < start.length; g++) {
        const from0 = start[g], count = start[g + 1] - from0, m = Math.floor(g / Z)
        if (!count) continue
        if (zoned) say(`g ${regions[g % Z] ? clean(regions[g % Z]) : "default"}\n`)
        if (m !== last && s.materials[m] >= 0) { say(`usemtl ${clean(paints[s.materials[m]].name)}\n`); used.add(s.materials[m]); last = m }
        lines(count, 3 + widest * 33, raw, (o, parts) => share("textFaces", textFaces, { FO, FV, FT, FN: where, base: Float64Array.of(v, vt, vn), order, from0, count, flip: false, ...o }, parts, 1))
      }
      v += P.length / 3
      vt += nt
      vn += nn
    }
    for (const { name, points, closed } of strands) {
      say(`o ${clean(name)}\n${points.map((p) => `v ${p.map((x) => (Math.round(x * 1e6) / 1e6 + 0).toString()).join(" ")}\n`).join("")}l ${[...points.keys(), ...(closed ? [0] : [])].map((i) => v + i).join(" ")}\n`)
      v += points.length
    }
    return at
  })
  const n = (x: number): string => String(Math.round(x * 1e5) / 1e5), done = new Set<string>()
  // Los colores van en lineal y Tf es lo que deja pasar, como lo escribe y lo lee Blender
  aside(`${clean(title)}.mtl`, [`# Kulture ${VERSION}`, ...[...used].sort((a, b) => a - b).map((i) => {
    const m = paints[i], im = m.images ?? {}, rgb = (c: readonly number[]): string => c.map(n).join(" "), out = [`newmtl ${clean(m.name)}`, `Kd ${rgb(im.color ? [1, 1, 1] : m.color)}`, `Ks ${rgb([0.5, 0.5, 0.5])}`, `Ns ${n((1 - (im.roughness ? 0.5 : m.roughness)) ** 2 * 1000)}`, `Ni ${n(m.ior)}`, `d ${n(m.transmission > 0.5 ? 1 : m.opacity)}`, `Tf ${rgb([m.transmission, m.transmission, m.transmission])}`, `illum ${m.transmission > 0.5 ? 9 : 2}`, `Pr ${n(im.roughness ? 1 : m.roughness)}`, `Pm ${n(im.metallic ? 1 : m.metallic)}`, ...(m.coat ? [`Pc ${n(m.coat)}`] : []), ...(m.sheen ? [`Ps ${n(m.sheen)}`] : []), ...(m.emissive.some((c) => c > 0) || im.emissive ? [`Ke ${rgb(im.emissive ? [1, 1, 1] : m.emissive)}`] : [])]
    for (const [map, word] of [["color", "map_Kd"], ["roughness", "map_Pr"], ["metallic", "map_Pm"], ["emissive", "map_Ke"], ["normal", "norm"], ["normal", "map_Bump -bm 1"], ["opacity", "map_d"]] as const) {
      const image = im[map]
      if (!image) continue
      if (!done.has(image.as)) { done.add(image.as); aside(image.as, image.png()) }
      out.push(`${word} ${image.as}`)
    }
    return out.join("\n")
  })].join("\n\n") + "\n")
  return { file, bytes: bytes + extra, objects: shapes.length, ...(strands.length ? { curves: strands.length } : {}), files }
}

/** Un cuadro, por su otra diagonal. */
const OTHER = [1, 2, 3, 1, 3, 0]
/** Por dónde se parte cada cara en triángulos, con el número de sus esquinas. */
function cutsOf(mesh: PolyMesh): { T: Int32Array; fans: Int32Array } {
  const { P, FO, FV, nf } = mesh, T = new Int32Array(nf + 1)
  for (let f = 0; f < nf; f++) T[f + 1] = T[f] + FO[f + 1] - FO[f] - 2
  const fans = new Int32Array(T[nf] * 3), one: number[] = []
  for (let f = 0, o = 0; f < nf; f++) {
    const a = FO[f], n = FO[f + 1] - a
    if (n === 3) { fans[o + 1] = 1; fans[o + 2] = 2; o += 3; continue }
    if (n === 4) {
      // El corte sale de la misma esquina salvo que el cuadro tenga una hacia dentro
      const A = FV[a] * 3, B = FV[a + 1] * 3, C = FV[a + 2] * 3, E = FV[a + 3] * 3, x = P[C] - P[A], y = P[C + 1] - P[A + 1], z = P[C + 2] - P[A + 2], ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], wx = P[E] - P[A], wy = P[E + 1] - P[A + 1], wz = P[E + 2] - P[A + 2]
      if ((uy * z - uz * y) * (y * wz - z * wy) + (uz * x - ux * z) * (z * wx - x * wz) + (ux * y - uy * x) * (x * wy - y * wx) >= 0) { fans[o + 1] = 1; fans[o + 2] = 2; fans[o + 4] = 2; fans[o + 5] = 3 }
      else fans.set(OTHER, o)
      o += 6
      continue
    }
    one.length = 0
    triangulateFace(mesh, f, one)
    for (const v of one) { let k = 0; while (FV[a + k] !== v) k++; fans[o++] = k }
    while (o < T[f + 1] * 3) fans[o++] = 0
  }
  return { T, fans }
}

/** STL binario, en milímetros y con Z arriba (lo que esperan los laminadores de impresión 3D). */
export function writeSTL(file: string, shapes: readonly Shape[]): { file: string; bytes: number; triangles: number } {
  const cuts = shapes.map((s) => cutsOf(s.form.mesh)), total = cuts.reduce((n, c) => n + c.T[c.T.length - 1], 0)
  return scratch(() => {
    const size = 84 + total * 50, out = room(Uint8Array, size, false)
    out.fill(0, 0, 84)
    out.set(Buffer.from(`Kulture ${VERSION} STL (mm)`, "latin1"))
    new DataView(out.buffer, out.byteOffset).setUint32(80, total, true)
    let at = 84
    shapes.forEach(({ form: { mesh }, world }, i) => {
      const { T, fans } = cuts[i], M = Float64Array.from(m4.mul(m4.scaling([1000, 1000, 1000]), world))
      share("stlWrite", stlWrite, { P: mesh.P, FO: mesh.FO, FV: mesh.FV, T, fans, out, at, M, flip: m4.det3(world) < 0 }, mesh.nf, 1 << 13)
      at += T[mesh.nf] * 50
    })
    return { file, bytes: writeSafe(file, out), triangles: total }
  })
}

/** Lo que además puede llevar cada vértice de un PLY: juegos de números con el nombre de cada uno, uno por esquina o uno por vértice. */
export type Extra = { readonly names: readonly string[]; readonly data: Float32Array; readonly by: "vertex" | "corner" }
/**
 * PLY binario, en metros y con Z arriba: todo junto, con sus caras enteras. `colors`: el de cada esquina (rojo, verde, azul y opacidad, en lineal), y con
 * ellos van en los vértices; si no, en las caras, con `face`, el de cada material.
 */
export function writePLY(file: string, shapes: readonly (Shape & { readonly colors: Float32Array | null; readonly extra: readonly Extra[] })[], face: readonly (readonly number[])[]): { file: string; bytes: number; faces: number; vertices: number } {
  const tinted = shapes.some((s) => s.colors), names = [...new Set(shapes.flatMap((s) => s.extra.flatMap((e) => e.names)))], byte = (v: number): number => Math.round(linearToSrgb(v) * 255)
  let split = false
  const made = shapes.map((s) => {
    const { mesh } = s.form, { FV, nv, FM } = mesh, mirrored = m4.det3(s.world) < 0
    // Un vértice que lleva dos cosas distintas en dos caras se parte en dos
    const wide = (tinted ? 4 : 0) + names.length, K = new Float32Array(wide ? FV.length * wide : 0)
    if (tinted) for (let k = 0; k < FV.length; k++) if (s.colors) { for (let c = 0; c < 4; c++) K[k * wide + c] = c < 3 ? byte(s.colors[k * 4 + c]) : Math.round(s.colors[k * 4 + 3] * 255) }
    if (tinted && !s.colors) for (let f = 0; f < mesh.nf; f++) { const c = face[s.slots[FM[f]] ?? s.slots[0] ?? 0] ?? [0.8, 0.8, 0.8]; for (let k = mesh.FO[f]; k < mesh.FO[f + 1]; k++) { for (let i = 0; i < 3; i++) K[k * wide + i] = byte(c[i]); K[k * wide + 3] = 255 } }
    for (const e of s.extra) { const at = e.names.map((n) => (tinted ? 4 : 0) + names.indexOf(n)), w = at.length; for (let k = 0; k < FV.length; k++) { const from = (e.by === "vertex" ? FV[k] : k) * w; for (let i = 0; i < w; i++) K[k * wide + at[i]] = e.data[from + i] } }
    const d = wide ? distinct(FV, nv, K, wide) : null, parted = !!d && !d.one, of = parted ? Int32Array.from(d!.first, (k) => FV[k]) : null, n = of ? of.length : nv
    split ||= parted
    // En cada vértice, lo de cualquiera de sus esquinas: todas dicen lo mismo
    let first: Int32Array | null = null
    if (wide) { if (parted) first = d!.first; else { first = new Int32Array(nv).fill(-1); for (let k = 0; k < FV.length; k++) first[FV[k]] = k } }
    return { s, mesh, mirrored, n, of, first, K, wide, FV: parted ? d!.where : FV }
  })
  const nv = made.reduce((n, m) => n + m.n, 0), nf = made.reduce((n, m) => n + m.mesh.nf, 0), stride = 12 + names.length * 4 + (tinted ? 4 : 0), shade = tinted ? 0 : 3
  for (const { s, mesh } of made) for (let f = 0; f < mesh.nf; f++) if (mesh.FO[f + 1] - mesh.FO[f] > 255) throw new KultureError("unsupported", `Una cara de "${s.name}" tiene ${mesh.FO[f + 1] - mesh.FO[f]} lados, y PLY admite 255.`, { hint: "mesh.triangulate." })
  const label = (x: string): string => x.replace(/[^\w.-]+/g, "_")
  const head = Buffer.from(["ply", "format binary_little_endian 1.0", `comment Kulture ${VERSION}`, ...(split ? ["comment kulture partido"] : []), `element vertex ${nv}`, ...["x", "y", "z", ...names.map(label)].map((k) => `property float ${k}`), ...(tinted ? ["red", "green", "blue", "alpha"].map((k) => `property uchar ${k}`) : []), `element face ${nf}`, "property list uchar int vertex_indices", ...(tinted ? [] : ["red", "green", "blue"].map((k) => `property uchar ${k}`)), "end_header", ""].join("\n"), "latin1")
  return scratch(() => {
    const corners = made.reduce((n, m) => n + m.mesh.FV.length, 0), V = room(Uint8Array, nv * stride, false), F = room(Uint8Array, nf * (1 + shade) + corners * 4, false)
    let v = 0, f = 0
    for (const m of made) {
      const { P, FO } = m.mesh, M = Float64Array.from(m.s.world), none = new Int32Array(0)
      share("plyPointOut", plyPointOut, { out: V, at: v * stride, stride, P, M, of: m.of ?? none, first: m.first ?? none, K: m.K, wide: m.wide, tinted }, m.n, 1 << 14)
      // El color de cada cara, el de su material
      const paint = new Uint8Array(tinted ? 0 : m.mesh.nf * 3)
      if (!tinted) { const rgb = m.s.slots.map((i) => (face[i] ?? [0.8, 0.8, 0.8]).map(byte)); if (!rgb.length) rgb.push([0.8, 0.8, 0.8].map(byte)); const { FM } = m.mesh; for (let q = 0; q < m.mesh.nf; q++) { const c = rgb[FM[q]] ?? rgb[0]; paint[q * 3] = c[0]; paint[q * 3 + 1] = c[1]; paint[q * 3 + 2] = c[2] } }
      share("plyFaceOut", plyFaceOut, { out: F, at: f, FO, FV: m.FV, base: v, paint, flip: m.mirrored }, m.mesh.nf, 1 << 14)
      v += m.n
      f += m.mesh.nf * (1 + shade) + m.mesh.FV.length * 4
    }
    return { file, bytes: writeSafe(file, [head, V, F]), faces: nf, vertices: nv }
  })
}
