// Leer OBJ, STL y PLY. El archivo se corta en trozos por donde acaban las líneas y se reparte: un millón de caras de texto se leen en medio segundo.
// Cada pieza sale como un `Block`, con sus caras enteras, sus UV, sus normales y sus colores.

import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { jointList, list } from "../core/shared.ts"
import { room, scratch, share } from "../side/pool.ts"
import { type Block, grouped } from "./block.ts"
import { cursor, objRead, objScan, plyFaces, plyPoints, real, stlRead } from "./text.ts"

const CHUNK = 1 << 19
/** Un archivo entero en memoria que ven los hilos, con un salto de línea de más al final. Dentro de un `scratch`. */
export function loaded(file: string, more = 1): { b: Uint8Array; size: number } {
  const fd = openSync(file, "r")
  try {
    const size = fstatSync(fd).size, b = room(Uint8Array, size + more, false)
    for (let at = 0; at < size; ) { const n = readSync(fd, b, at, Math.min(size - at, 1 << 30), at); if (!n) throw new Error("no se ha podido leer entero"); at += n }
    b.fill(10, size)
    return { b, size }
  } finally {
    closeSync(fd)
  }
}
const words = (b: Uint8Array, p: number): string => { let e = p; while (b[e] !== 10) e++; return Buffer.from(b.subarray(p, e)).toString("utf8").trim() }
const lit = (v: number): number => (v <= 0 ? 0 : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

export type ObjPiece = { name: string; block: Block }
/** Lo que no son caras: tramos de línea (de dos en dos, con su nombre) y puntos. */
export type ObjLoose = { P: Float64Array; C: Float32Array | null; lines: { name: string; pairs: number[] }[]; points: number[] }
/** `slot`: el número del material de ese nombre; `library`: hay que leer ese archivo de materiales; `loose`: lo que no son caras. */
export function readOBJ(file: string, up: boolean, title: string, slot: (name: string) => number, library: (ref: string) => void, most: number, loose: (l: ObjLoose) => void): ObjPiece[] {
  return scratch(() => {
    const { b, size } = loaded(file)
    // Una línea que sigue en la de abajo: se hace una sola
    for (let i = b.indexOf(92); i >= 0; i = b.indexOf(92, i + 1)) { const n = b[i + 1] === 13 ? 2 : 1; if (b[i + n] === 10 && i + n < size) b.fill(32, i, i + n + 1) }
    const at = [0]
    while (at[at.length - 1] < size) { const e = Math.min(size, at[at.length - 1] + CHUNK); at.push(e >= size ? size + 1 : b.indexOf(10, e) + 1) }
    const n = at.length - 1, cuts = Float64Array.from(at), tally = room(Float64Array, n * 7)
    share("objScan", objScan, { b, cuts, tally }, n, 1)
    const sums = new Float64Array(n * 6 + 6)
    let tinted = false
    for (let k = 0; k < n; k++) { for (let i = 0; i < 6; i++) sums[(k + 1) * 6 + i] = sums[k * 6 + i] + tally[k * 7 + i]; tinted ||= tally[k * 7 + 6] > 0 }
    const [nv, nt, nn, nf, nc, no] = sums.subarray(n * 6)
    if (!nf && !nv) return []
    if (nf > most) throw new Error("tiene demasiadas caras")
    const V = jointList(Float64Array, nv * 3), FO = jointList(Int32Array, nf + 1), FV = jointList(Int32Array, nc), T = room(Float32Array, nt * 2), N = jointList(Float32Array, nn * 3), C = room(Float32Array, tinted ? nv * 3 : 0), FT = room(Int32Array, nc), FN = jointList(Int32Array, nc), O = room(Float64Array, no * 2), bad = room(Int32Array, 1)
    share("objRead", objRead, { b, cuts, at: sums, V, C, T, N, FO, FV, FT, FN, O, up, bad }, n, 1)
    if (bad[0]) throw new Error("una cara usa un vértice que no existe")

    // Lo que no son números va por orden: a partir de qué cara cambia de pieza, de material, de zona o de suavizado
    type Run = { from: number; name: string; mat: number; region: string; /** Grupo de suavizado: 0, en facetas; -1, no lo dice. */ smooth: number }
    const runs: Run[] = [], now = { name: "", mat: -1, region: "", smooth: -1 }, lines: [string, string, number][] = []
    let named = false, pieces = 0
    const paint: number[] = [], order: number[] = []
    for (let i = 0; i < no; i++) {
      const s = words(b, O[i * 2]), cut = s.search(/\s/), key = cut < 0 ? s : s.slice(0, cut), rest = cut < 0 ? "" : s.slice(cut + 1).trim()
      if (key === "o") named = true
      // El color que pinta ZBrush: ocho cifras por vértice, opacidad y color
      if (key === "#MRGB") for (let k = 0; k + 8 <= rest.length; k += 8) paint.push(parseInt(rest.slice(k + 2, k + 8), 16))
      else (lines.push([key, rest, O[i * 2 + 1]]), order.push(i))
    }
    if (paint.length && paint.length >= nv) { tinted = true }
    const put = (from: number): void => { const r = { from, ...now }, last = runs[runs.length - 1]; if (last?.from === from) runs[runs.length - 1] = r; else runs.push(r) }
    let piece = title
    const strings: ObjLoose["lines"] = [], points: number[] = []
    /** Los vértices que nombra una línea suelta. Si cuenta desde el final, se mira cuántos iban hasta ahí. */
    const spots = (rest: string, k: number): number[] => {
      let sofar = -1
      const before = (): number => { if (sofar < 0) { sofar = 0; for (let p = 0, end = O[order[k] * 2]; p < end; p++) { while (b[p] === 32 || b[p] === 9) p++; if (b[p] === 118 && (b[p + 1] === 32 || b[p + 1] === 9)) sofar++; while (b[p] !== 10) p++ } } return sofar }
      return rest.split(/\s+/).map((w) => { const n = parseInt(w, 10); return n < 0 ? before() + n : n - 1 }).filter((v) => v >= 0 && v < nv)
    }
    for (const [k, [key, rest, from]] of lines.entries()) {
      if (key === "l" || key === "p") {
        const at = spots(rest, k)
        if (key === "p") for (const v of at) points.push(v)
        else { const title = `${pieces} ${piece}`; if (strings.at(-1)?.name !== title) strings.push({ name: title, pairs: [] }); for (let i = 1; i < at.length; i++) strings.at(-1)!.pairs.push(at[i - 1], at[i]) }
        continue
      }
      if (key === "o" || (key === "g" && !named)) { piece = rest || "pieza"; pieces++; now.region = "" }
      else if (key === "g") now.region = rest === "default" || rest === "off" ? "" : rest
      else if (key === "usemtl") now.mat = slot(rest)
      else if (key === "s") now.smooth = rest === "off" ? 0 : Number.parseInt(rest, 10) || 0
      else if (key === "mtllib") { library(rest); continue }
      else continue
      now.name = `${pieces} ${piece}`
      put(from)
    }
    if (!runs.length || runs[0].from > 0) runs.unshift({ from: 0, name: `0 ${title}`, mat: -1, region: "", smooth: -1 })
    const names = new Map<string, Run[]>(), ends = runs.map((r, i) => runs[i + 1]?.from ?? nf)
    runs.forEach((r) => { const l = names.get(r.name); if (l) l.push(r); else names.set(r.name, [r]) })
    const end = new Map(runs.map((r, i) => [r, ends[i]])), out: ObjPiece[] = [], mark = names.size > 1 ? new Int32Array(nv).fill(-1) : null
    let color: Float32Array | null = null
    if (tinted) {
      color = new Float32Array(nv * 4).fill(1)
      if (paint.length >= nv) for (let v = 0; v < nv; v++) for (let k = 0; k < 3; k++) color[v * 4 + k] = lit(((paint[v] >> (16 - 8 * k)) & 255) / 255)
      else { let top = 0; for (let i = 0; i < C.length; i++) if (C[i] > top) top = C[i]; const k = top > 1.001 ? 1 / 255 : 1; for (let v = 0; v < nv; v++) for (let i = 0; i < 3; i++) color[v * 4 + i] = lit(C[v * 3 + i] * k) }
    }
    for (const [label, list_] of names) {
      const nf = list_.reduce((s, r) => s + end.get(r)! - r.from, 0)
      if (!nf) continue
      const regions = [""], M = new Uint16Array(nf), R = new Uint16Array(nf), S = new Int32Array(nf)
      let f = 0
      for (const r of list_) {
        const to = end.get(r)!, mat = r.mat < 0 ? slot("") : r.mat, zone = r.region || `\u0000${mat}`
        let i = regions.indexOf(zone, 1)
        if (i < 0) i = regions.push(zone) - 1
        M.fill(mat, f, f + to - r.from)
        R.fill(i, f, f + to - r.from)
        S.fill(r.smooth, f, f + to - r.from)
        f += to - r.from
      }
      let P: Float64Array = V, fo = FO, fv = FV, ft: Int32Array = FT, fn: Int32Array = FN, back: Int32Array | null = null
      if (mark) {
        // Solo sus vértices, en el orden en que aparecen
        let size = 0
        for (const r of list_) size += FO[end.get(r)!] - FO[r.from]
        fo = list(Int32Array, nf + 1)
        fv = list(Int32Array, size)
        ft = new Int32Array(size)
        fn = list(Int32Array, size)
        const mine: number[] = []
        let k = 0, g = 0
        for (const r of list_) for (let q = r.from, to = end.get(r)!; q < to; q++) {
          for (let j = FO[q]; j < FO[q + 1]; j++, k++) { const v = FV[j]; if (mark[v] < 0) mark[v] = mine.push(v) - 1; fv[k] = mark[v]; ft[k] = FT[j]; fn[k] = FN[j] }
          fo[++g] = k
        }
        back = Int32Array.from(mine)
        P = list(Float64Array, mine.length * 3)
        for (let v = 0; v < back.length; v++) { const o = back[v] * 3; P[v * 3] = V[o]; P[v * 3 + 1] = V[o + 1]; P[v * 3 + 2] = V[o + 2]; mark[back[v]] = -1 }
      }
      let uv: Float32Array | null = null, whole = nn > 0
      if (nt) { let any = false; const u = new Float32Array(fv.length * 2); for (let k = 0; k < fv.length; k++) { const t = ft[k]; if (t >= 0) { u[k * 2] = T[t * 2]; u[k * 2 + 1] = T[t * 2 + 1]; any = true } } if (any) uv = u }
      for (let k = 0; whole && k < fn.length; k++) whole = fn[k] >= 0
      let colors: Block["colors"]
      if (color) { const c = new Float32Array(fv.length * 4); let some = false; for (let k = 0; k < fv.length; k++) { const v = (back ? back[fv[k]] : fv[k]) * 4; c[k * 4] = color[v]; c[k * 4 + 1] = color[v + 1]; c[k * 4 + 2] = color[v + 2]; c[k * 4 + 3] = 1; if (c[k * 4] + c[k * 4 + 1] + c[k * 4 + 2] < 3) some = true } if (some) colors = [{ name: "color", data: c }] }
      // Sin normales, mandan los grupos de suavizado, si los lleva: todo en uno, o cada grupo por su lado
      const groups = whole ? new Set<number>() : new Set(S), one = groups.size === 1 ? S[0] : -1, normals = whole ? { D: N, where: fn } : groups.size > 1 ? { D: grouped(P, fo, fv, S), where: Int32Array.from({ length: fv.length }, (_, k) => k) } : null
      out.push({ name: label.slice(label.indexOf(" ") + 1), block: { P, FO: fo, FV: fv, FM: M, FR: R, regions, uv, ...(colors ? { colors } : {}), ...(normals ? { normals } : {}), smooth: one < 0 ? 30 : one ? 180 : 0 } })
    }
    // Solo vértices, sin nada que los una: es una nube de puntos
    if (!nf && !strings.length && !points.length) for (let v = 0; v < nv; v++) points.push(v)
    if (strings.length || points.length) {
      // Fuera de aquí la memoria prestada ya es de otro
      const P = Float64Array.from(V)
      loose({ P, C: color, lines: strings.map(({ name, pairs }) => ({ name: name.slice(name.indexOf(" ") + 1), pairs })), points })
    }
    return out
  })
}

/** Los triángulos de un STL, de los dos tipos. Cada pieza de uno de texto lleva su nombre. */
export function readSTL(file: string, up: boolean, most: number): { name: string; block: Block }[] {
  return scratch(() => {
    const { b, size } = loaded(file), d = new DataView(b.buffer, b.byteOffset, b.byteLength), n = size >= 84 ? d.getUint32(80, true) : 0, out: { name: string; block: Block }[] = []
    const add = (name: string, P: Float64Array): void => { const nt = P.length / 9, FO = list(Int32Array, nt + 1), FV = list(Int32Array, nt * 3); for (let i = 0; i <= nt; i++) FO[i] = i * 3; for (let i = 0; i < FV.length; i++) FV[i] = i; out.push({ name, block: { P, FO, FV, FM: new Uint16Array(nt), FR: new Uint16Array(nt), regions: [""], smooth: 30 } }) }
    if (n && size >= 84 + n * 50 && size < 84 + n * 50 + 50) {
      if (n > most) throw new Error("tiene demasiados triángulos")
      const P = jointList(Float64Array, n * 9)
      share("stlRead", stlRead, { b, P, up }, n, 1 << 14)
      add("", P)
      return out
    }
    let i = 0
    while (b[i] <= 32 && i < size) i++
    if (Buffer.from(b.subarray(i, i + 5)).toString("latin1").toLowerCase() !== "solid") throw new Error("no parece un STL")
    let P: number[] = [], name = ""
    const close = (): void => { if (P.length >= 9) add(name, Float64Array.from(P.slice(0, P.length - (P.length % 9)))); P = [] }
    for (let p = i; p < size; p++) {
      while (b[p] === 32 || b[p] === 9) p++
      const c = b[p] | 32
      if (c === 118) { cursor.at = p + 6; const x = real(b), y = real(b), z = real(b); up ? P.push(x, 0 - z, y) : P.push(x, y, z); p = cursor.at }
      else if (c === 115) { close(); name = words(b, p).slice(5).trim() }
      while (b[p] !== 10) p++
    }
    close()
    return out
  })
}

// ------------------------------------------------------------------ PLY

const KIND: Record<string, [number, number]> = { char: [1, 0], int8: [1, 0], uchar: [1, 1], uint8: [1, 1], short: [2, 2], int16: [2, 2], ushort: [2, 3], uint16: [2, 3], int: [4, 4], int32: [4, 4], uint: [4, 5], uint32: [4, 5], float: [4, 6], float32: [4, 6], double: [8, 7], float64: [8, 7] }
const TOP = [127, 255, 32767, 65535, 2147483647, 4294967295, 1, 1]
type Prop = { name: string; kind: number; size: number; at: number; list: [number, number] | null }
type Element = { name: string; count: number; props: Prop[]; stride: number }
/** Una columna de números de los vértices. */
function column(d: DataView, b: Uint8Array, kind: number, at: number, stride: number, le: boolean, out: Float64Array | Float32Array): void {
  const n = out.length
  let o = at
  if (kind === 6 && le) for (let v = 0; v < n; v++, o += stride) out[v] = d.getFloat32(o, true)
  else if (kind === 6) for (let v = 0; v < n; v++, o += stride) out[v] = d.getFloat32(o, false)
  else if (kind === 1) for (let v = 0; v < n; v++, o += stride) out[v] = b[o]
  else if (kind === 7) for (let v = 0; v < n; v++, o += stride) out[v] = d.getFloat64(o, le)
  else for (let v = 0; v < n; v++, o += stride) out[v] = kind === 4 ? d.getInt32(o, le) : kind === 5 ? d.getUint32(o, le) : kind === 3 ? d.getUint16(o, le) : kind === 2 ? d.getInt16(o, le) : d.getInt8(o)
}
function paired(FV: Int32Array, s: Float32Array, t: Float32Array): Float32Array {
  const out = new Float32Array(FV.length * 2)
  for (let k = 0; k < FV.length; k++) { const v = FV[k]; out[k * 2] = s[v]; out[k * 2 + 1] = t[v] }
  return out
}
/** ¿Hay alguna que no sea la de un vértice? */
function astray(FV: Int32Array, nv: number): boolean { let odd = 0; for (let k = 0; k < FV.length; k++) if (FV[k] >>> 0 >= nv) odd++; return odd > 0 }
const sane = (P: Float64Array): boolean => { let odd = 0; for (let i = 0; i < P.length; i++) odd += P[i] * 0; return odd === 0 }
export type Cloud = { P: Float64Array; N: Float32Array | null; color: Float32Array | null }
/** Lo de un PLY: la malla o, sin caras, los puntos. `marks`: los demás números que llevan los vértices, por su nombre; `faces`, el color de cada cara. */
export function readPLY(file: string, up: boolean, most: number): { block: Block | null; cloud: Cloud | null; marks: { name: string; data: Float32Array }[]; faces: Int32Array | null; split: boolean } {
  return scratch(() => {
    const { b, size } = loaded(file, 16), d = new DataView(b.buffer, b.byteOffset, b.byteLength), top = Buffer.from(b.subarray(0, Math.min(size, 1 << 16))).toString("latin1"), cut = top.indexOf("end_header"), head = top.slice(0, cut), how = /format\s+(\S+)/.exec(head)?.[1]
    if (cut < 0 || !/^ply/.test(head) || !/^(ascii|binary_(little|big)_endian)$/.test(how ?? "")) throw new Error("no parece un PLY")
    const elements: Element[] = [], le = how !== "binary_big_endian", text = how === "ascii", kind = (t: string): [number, number] => { const k = KIND[t]; if (!k) throw new Error(`lleva un tipo de número que no existe ("${String(t).slice(0, 20)}")`); return k }
    for (const l of head.split(/\r?\n/)) {
      const w = l.trim().split(/\s+/), e = elements.at(-1)
      if (w[0] === "element") elements.push({ name: w[1], count: Number(w[2]), props: [], stride: 0 })
      else if (w[0] === "property" && e) {
        if (w[1] === "list") { const [a, m] = kind(w[2]), [s, k] = kind(w[3]); e.props.push({ name: w[4], kind: k, size: s, at: -1, list: [a, m] }); e.stride = -1 }
        else { const [s, k] = kind(w[1]); e.props.push({ name: w[2], kind: k, size: s, at: e.stride, list: null }); if (e.stride >= 0) e.stride += s }
      }
    }
    const take = (k: number, o: number): number => (k === 6 ? d.getFloat32(o, le) : k === 1 ? b[o] : k === 4 ? d.getInt32(o, le) : k === 5 ? d.getUint32(o, le) : k === 7 ? d.getFloat64(o, le) : k === 3 ? d.getUint16(o, le) : k === 2 ? d.getInt16(o, le) : d.getInt8(o))
    let p = cut + 10
    while (b[p] !== 10 && p < size) p++
    p++
    // De texto se lee número a número, sin mirar las líneas
    const scan = (): number => { while (b[p] <= 32 && p < size) p++; if (p >= size) throw new Error("se acaba antes de tiempo"); cursor.at = p; const v = real(b); p = cursor.at; return v }
    const step = (k: number, n: number): number => { if (text) return scan(); if (p + n > size) throw new Error("se acaba antes de tiempo"); const v = take(k, p); p += n; return v }
    let nv = 0, points: Float64Array | null = null, FO: Int32Array | null = null, FV: Int32Array | null = null, faces: Int32Array | null = null, corners: Float32Array | null = null, strips: number[] | null = null
    const V = new Map<string, Float64Array>(), top1 = new Map<string, number>()
    for (const e of elements) {
      if (!(e.count >= 0) || e.count > 60e6 || (!text && e.stride > 0 && p + e.stride * e.count > size)) throw new Error(e.count > 60e6 ? "dice que trae demasiadas cosas" : "se acaba antes de tiempo")
      if (e.name === "vertex") {
        nv = e.count
        const xyz = ["x", "y", "z"].map((k) => e.props.find((q) => q.name === k && q.kind === 6))
        if (!text && le && e.stride > 0 && xyz.every((q) => q)) { points = jointList(Float64Array, nv * 3); share("plyPoints", plyPoints, { b, P: points, at: p, stride: e.stride, o3: xyz.map((q) => q!.at), up }, nv, 1 << 14) }
        const cols = e.props.map((q) => { const c = q.list || (points && xyz.includes(q)) ? null : q.name === "x" || q.name === "y" || q.name === "z" ? new Float64Array(nv) : (new Float32Array(nv) as unknown as Float64Array); if (c) { V.set(q.name, c); top1.set(q.name, TOP[q.kind]) } return c })
        if (!text && e.stride > 0) e.props.forEach((q, i) => { const c = cols[i]; if (c) column(d, b, q.kind, p + q.at, e.stride, le, c) }), (p += e.stride * nv)
        else for (let v = 0; v < nv; v++) e.props.forEach((q, i) => { if (q.list) for (let n = step(q.list[1], q.list[0]); n > 0; n--) step(q.kind, q.size); else cols[i]![v] = step(q.kind, q.size) })
      } else if (e.name === "face" && e.count) {
        const nf = e.count, loop = e.props.findIndex((q) => q.list && /^vertex_ind/.test(q.name)), rgb = ["red", "green", "blue"].map((c) => e.props.findIndex((q) => q.name === c && !q.list)), tinted = rgb.every((i) => i >= 0), uvs = e.props.findIndex((q) => q.list && /^tex(ture_)?coord/.test(q.name))
        if (nf > most) throw new Error("tiene demasiadas caras")
        if (loop < 0) throw new Error("las caras no dicen qué vértices usan")
        const fo = (FO = list(Int32Array, nf + 1)), scale = tinted ? 255 / TOP[e.props[rgb[0]].kind] : 1
        if (tinted) faces = new Int32Array(nf)
        let fv = list(Int32Array, 0), k = 0, uv: number[] | null = uvs >= 0 ? [] : null
        // Lo de casi siempre: una lista de enteros y, si acaso, el color detrás
        const L = e.props[loop], quick = !text && le && loop === 0 && L.list![0] === 1 && (L.kind === 4 || L.kind === 5) && e.props.slice(1).every((q) => !q.list), after = quick ? e.props.slice(1).reduce((s, q) => s + q.size, 0) : 0
        const row = new Float64Array(e.props.length), n0 = b[p], rec = 1 + n0 * 4 + after
        let from = 0
        if (quick && !tinted && n0 > 2 && nf > 5000 && p + rec * nf <= size) {
          // Casi siempre son todas iguales
          const all = jointList(Int32Array, nf * n0), bad = room(Int32Array, 1)
          share("plyFaces", plyFaces, { b, FV: all, at: p, rec, n: n0, bad }, nf, 1 << 14)
          if (!bad[0]) { fv = all; k = nf * n0; for (let f = 0; f <= nf; f++) fo[f] = f * n0; from = nf; p += rec * nf }
        }
        for (let f = from; f < nf; f++) {
          if (quick) {
            const n = b[p]
            if (p + 1 + n * 4 + after > size) throw new Error("se acaba antes de tiempo")
            if (k + n > fv.length) { const more = list(Int32Array, Math.max(k + n, Math.ceil(fv.length * 1.5))); more.set(fv); fv = more }
            p++
            for (let i = 0; i < n; i++, p += 4) fv[k++] = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)
            if (tinted) for (let c = 0; c < 3; c++) { const q = e.props[rgb[c]]; let o = p; for (let i = 1; i < rgb[c]; i++) o += e.props[i].size; row[rgb[c]] = take(q.kind, o) }
            p += after
          } else for (let i = 0; i < e.props.length; i++) {
            const q = e.props[i]
            if (!q.list) { row[i] = step(q.kind, q.size); continue }
            const n = step(q.list[1], q.list[0])
            if (!(n >= 0) || n > 1e5) throw new Error("una cara dice tener demasiados lados")
            if (i === loop && k + n > fv.length) { const more = list(Int32Array, Math.max(k + n, Math.ceil(fv.length * 1.5))); more.set(fv); fv = more }
            for (let j = 0; j < n; j++) { const v = step(q.kind, q.size); if (i === loop) fv[k++] = v; else if (i === uvs) uv!.push(v) }
          }
          fo[f + 1] = k
          if (tinted) faces![f] = (Math.max(0, Math.min(255, Math.round(row[rgb[0]] * scale))) << 16) | (Math.max(0, Math.min(255, Math.round(row[rgb[1]] * scale))) << 8) | Math.max(0, Math.min(255, Math.round(row[rgb[2]] * scale)))
        }
        FV = fv.length === k ? fv : fv.slice(0, k)
        if (uv?.length === k * 2) corners = Float32Array.from(uv)
      } else if (e.name === "tristrips") {
        // Tiras de triángulos, con −1 donde acaba cada una: los escaneos de Stanford
        strips = []
        for (let i = 0; i < e.count; i++) for (const q of e.props) for (let n = q.list ? step(q.list[1], q.list[0]) : 1; n > 0; n--) strips.push(step(q.kind, q.size))
      } else if (!text && e.stride >= 0) p += e.stride * e.count
      else for (let i = 0; i < e.count; i++) for (const q of e.props) for (let n = q.list ? step(q.list[1], q.list[0]) : 1; n > 0; n--) step(q.kind, q.size)
    }
    if (!FV && strips) {
      const fv: number[] = []
      for (let i = 0, from = 0; i < strips.length; i++) { if (strips[i] < 0) { from = i + 1; continue } if (i - from >= 2) (i - from) % 2 ? fv.push(strips[i - 1], strips[i - 2], strips[i]) : fv.push(strips[i - 2], strips[i - 1], strips[i]) }
      FV = Int32Array.from(fv)
      FO = Int32Array.from({ length: fv.length / 3 + 1 }, (_, i) => i * 3)
    }
    const [x, y, z] = ["x", "y", "z"].map((k) => V.get(k))
    if (!points && (!x || !y || !z)) throw new Error("los vértices no dicen dónde están")
    if (FV && astray(FV, nv)) throw new Error("tiene números que no valen")
    const P = points ?? list(Float64Array, nv * 3), N0 = ["nx", "ny", "nz"].map((k) => V.get(k)), name = (...l: string[]): Float64Array | undefined => { for (const k of l) { const c = V.get(k); if (c) return c } return undefined }
    if (!points) for (let v = 0; v < nv; v++) { const o = v * 3; P[o] = x![v]; if (up) { P[o + 1] = 0 - z![v]; P[o + 2] = y![v] } else { P[o + 1] = y![v]; P[o + 2] = z![v] } }
    if (!sane(P)) throw new Error("tiene números que no valen")
    let N: Float32Array | null = null
    if (N0.every((c) => c) && nv) { N = new Float32Array(nv * 3); let sum = 0; for (let v = 0; v < nv; v++) { const o = v * 3, a = N0[0]![v], c = N0[1]![v], e = N0[2]![v]; N[o] = a; N[o + 1] = up ? 0 - e : c; N[o + 2] = up ? c : e; sum += Math.abs(a) + Math.abs(c) + Math.abs(e) } if (!(sum > 0)) N = null }
    // Los colores van de 0 a 1 o en enteros, como se ven
    const rgb = ["red", "green", "blue"].map((c) => name(c, `diffuse_${c}`, c[0])), alpha = name("alpha", "diffuse_alpha", "a"), tops = ["red", "diffuse_red", "r"].map((k) => top1.get(k)).find((t) => t !== undefined) ?? 255, ta = top1.get("alpha") ?? top1.get("diffuse_alpha") ?? top1.get("a") ?? 255
    let color: Float32Array | null = null
    if (rgb.every((c) => c)) { color = new Float32Array(nv * 4); const T = Float32Array.from({ length: 256 }, (_, i) => lit(i / 255)); for (let v = 0; v < nv; v++) { for (let c = 0; c < 3; c++) { const s = rgb[c]![v]; color[v * 4 + c] = tops === 255 ? T[s] : lit(s / tops) } color[v * 4 + 3] = alpha ? alpha[v] / ta : 1 } }
    const s = name("s", "u", "texture_u", "texture_s"), t = name("t", "v", "texture_v", "texture_t"), taken = new Set(["x", "y", "z", "nx", "ny", "nz", "red", "green", "blue", "alpha", "diffuse_red", "diffuse_green", "diffuse_blue", "diffuse_alpha", "r", "g", "b", "a", ...(s && t ? ["s", "t", "u", "v", "texture_u", "texture_v", "texture_s", "texture_t"] : [])])
    const marks = [...V].filter(([k]) => !taken.has(k)).map(([k, data]) => ({ name: k, data: data as unknown as Float32Array }))
    if (!FV || !FO || !FV.length) return { block: null, cloud: nv ? { P, N, color } : null, marks, faces: null, split: false }
    const spread = (D: Float32Array, wide: number): Float32Array => { const out = new Float32Array(FV!.length * wide); for (let k = 0, o = 0; k < FV!.length; k++) for (let i = 0, q = FV![k] * wide; i < wide; i++) out[o++] = D[q + i]; return out }
    const uv = corners ?? (s && t ? paired(FV, s as unknown as Float32Array, t as unknown as Float32Array) : null), nf = FO.length - 1
    return { block: { P, FO, FV, FM: new Uint16Array(nf), FR: new Uint16Array(nf), regions: [""], uv, ...(color ? { colors: [{ name: "color", data: spread(color, 4) }] } : {}), ...(N ? { normals: { D: N, where: null } } : {}), smooth: 30 }, cloud: null, marks, faces, split: /comment\s+kulture\s+partido/.test(head) }
  })
}
