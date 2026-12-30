// Abrir la compresión Draco de los glTF (KHR_draco_mesh_compression, formato 2.2). Las caras van como un recorrido por la malla («edgebreaker»): cada símbolo
// dice cómo se pega un triángulo a lo ya hecho; después, cada lista de números se cuenta como lo que se aparta de lo que se adivinaba por los vecinos.

import { KultureError } from "../core/errors.ts"

export type Decoded = { faces: Uint32Array; points: number; attributes: Map<number, { data: Float32Array | Int32Array; wide: number; kind: number }> }

const broken = (why = "están cortados o estropeados"): never => { throw new KultureError("bad_file", `Los datos comprimidos con Draco ${why}.`, { hint: "Vuelve a exportar el archivo sin compresión." }) }
const NONE = -1

export class Reader {
  readonly b: Uint8Array
  p = 0
  private v: DataView
  constructor(b: Uint8Array) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength) }
  need(n: number): void { if (!(n >= 0) || this.p + n > this.b.length) broken() }
  u8(): number { this.need(1); return this.b[this.p++] }
  i8(): number { return (this.u8() << 24) >> 24 }
  i32(): number { this.need(4); this.p += 4; return this.v.getInt32(this.p - 4, true) }
  f32(): number { this.need(4); this.p += 4; return this.v.getFloat32(this.p - 4, true) }
  varint(): number { let n = 0, k = 1; for (let i = 0; i < 8; i++) { const b = this.u8(); n += (b & 127) * k; if (b < 128) return n; k *= 128 } return broken() }
}

/** Bits sueltos con una probabilidad fija (rANS). */
class Bits {
  private s = 0
  private at = 0
  private zero = 0
  private b: Uint8Array
  constructor(r: Reader) {
    this.zero = r.u8()
    const n = r.varint()
    r.need(n)
    this.b = r.b.subarray(r.p, r.p + n)
    r.p += n
    ;[this.s, this.at] = begin(this.b, 4096)
  }
  next(): boolean {
    if (this.s < 4096 && this.at > 0) this.s = this.s * 256 + this.b[--this.at]
    const p = 256 - this.zero, x = this.s, q = x >> 8, rem = x & 255, one = q * p
    if (rem < p) { this.s = one + rem; return true }
    this.s = x - one - p
    return false
  }
}
/** El estado del que parte un rANS, que está al final, y dónde acaba lo demás. */
function begin(b: Uint8Array, base: number): [number, number] {
  const n = b.length
  if (n < 1) return broken()
  const k = b[n - 1] >> 6
  if (n < k + 1) broken()
  let v = 0
  for (let i = k; i >= 0; i--) v = v * 256 + b[n - 1 - (k - i)]
  return [(v & (2 ** (k * 8 + 6) - 1)) + base, n - 1 - k]
}

/** Una lista de números naturales. */
function symbols(r: Reader, count: number, wide: number, out: Int32Array): void {
  if (!count) return
  const raw = r.u8()
  if (raw > 1) broken()
  const ans = new Symbols(r, raw ? r.u8() : 5)
  if (raw) { ans.fill(out, count); return }
  const { b } = r, tags = new Int32Array(Math.ceil(count / wide))
  ans.fill(tags, tags.length)
  let bit = r.p * 8, i = 0
  for (const n of tags) {
    if (n > 32 || (bit + n * wide + 7) >> 3 > b.length) broken()
    for (let c = 0; c < wide; c++) { let v = 0, got = 0; while (got < n) { const off = bit & 7, take = Math.min(8 - off, n - got); v |= ((b[bit >> 3] >> off) & ((1 << take) - 1)) << got; got += take; bit += take } out[i++] = v }
  }
  r.p = (bit + 7) >> 3
}
class Symbols {
  private sym: Uint32Array
  private prob: Uint32Array
  private cum: Uint32Array
  private bits: number
  private b: Uint8Array
  constructor(r: Reader, length: number) {
    this.bits = Math.max(12, Math.min(20, Math.floor((3 * length) / 2)))
    const n = r.varint(), size = 1 << this.bits
    if (n > r.b.length * 64 || !n) broken()
    const prob = (this.prob = new Uint32Array(n)), cum = (this.cum = new Uint32Array(n)), sym = (this.sym = new Uint32Array(size))
    for (let i = 0; i < n; i++) {
      const d = r.u8(), token = d & 3
      if (token === 3) { i += d >> 2; continue }
      let p = d >> 2
      for (let k = 0; k < token; k++) p |= r.u8() << (8 * (k + 1) - 2)
      prob[i] = p
    }
    let at = 0
    for (let i = 0; i < n; i++) { cum[i] = at; if (at + prob[i] > size) broken(); sym.fill(i, at, at + prob[i]); at += prob[i] }
    if (at !== size) broken()
    const bytes = r.varint()
    r.need(bytes)
    this.b = r.b.subarray(r.p, r.p + bytes)
    r.p += bytes
  }
  fill(out: Int32Array, n: number): void {
    const { sym, prob, cum, bits, b } = this, base = 4 << bits, mask = (1 << bits) - 1
    let [s, at] = begin(b, base)
    for (let i = 0; i < n; i++) {
      while (s < base && at > 0) s = s * 256 + b[--at]
      const rem = s & mask, v = sym[rem]
      s = (s >>> bits) * prob[v] + rem - cum[v]
      out[i] = v
    }
  }
}

// ------------------------------------------------------------------ las caras

/** Una malla de triángulos por sus esquinas: de cada una, su vértice y la de enfrente. La siguiente y la anterior son las de su mismo triángulo. */
export type Corners = { V: Int32Array; O: Int32Array; left: Int32Array; nv: number }
export const next = (c: number): number => (c < 0 ? c : c % 3 === 2 ? c - 2 : c + 1), prev = (c: number): number => (c < 0 ? c : c % 3 === 0 ? c + 2 : c - 1)
const swingRight = (O: Int32Array, c: number): number => { const o = O[prev(c)]; return o < 0 ? NONE : prev(o) }
const swingLeft = (O: Int32Array, c: number): number => { const o = O[next(c)]; return o < 0 ? NONE : next(o) }

/** Lo que se ha visitado de un recorrido: qué esquina abrió cada valor, y qué valor es el de cada vértice. */
export type Order = { corner: Int32Array; of: Int32Array; n: number }
/** Lo propio de unos números con sus costuras. */
export type Seams = Corners & { onSeam: Uint8Array; used: boolean; order: Order | null }

export const C = 0, S = 1, L = 3, R = 5, E = 7
const TOPOLOGY = [C, S, L, R, E]

export function edgebreaker(r: Reader): { table: Corners; seams: Seams[]; faces: Uint32Array; points: number; pointCorner: Int32Array | null } {
  const how = r.u8()
  if (how !== 0 && how !== 2) broken("usan un recorrido que ya no se escribe")
  const nv = r.varint(), nf = r.varint(), sets = r.u8(), ns = r.varint(), nsplit = r.varint(), most = nv + nsplit
  if (nf > r.b.length * 4096 || nv > nf * 3 || ns > nf || nsplit > ns) broken()
  const splits = r.varint(), from = new Int32Array(splits), to = new Int32Array(splits), side = new Uint8Array(splits)
  if (splits > nf) broken()
  for (let i = 0, last = 0; i < splits; i++) { from[i] = last += r.varint(); to[i] = last - r.varint() }
  if (splits) { r.need((splits + 7) >> 3); for (let i = 0; i < splits; i++) side[i] = (r.b[r.p + (i >> 3)] >> (i & 7)) & 1; r.p += (splits + 7) >> 3 }
  let bit = 0
  if (how === 0) { const n = r.varint(); r.need(n); bit = r.p * 8; r.p += n }
  const starts = new Bits(r), seamBits = Array.from({ length: sets }, () => new Bits(r)), contexts: Int32Array[] = [], left_ = new Int32Array(6), valence = how === 2 ? new Int32Array(most) : null
  if (how === 2) for (let i = 0; i < 6; i++) { const n = r.varint(); if (n > nf) broken(); contexts.push(new Int32Array(n)); left_[i] = n; symbols(r, n, 1, contexts[i]) }
  const V = new Int32Array(nf * 3).fill(NONE), O = new Int32Array(nf * 3).fill(NONE), left = new Int32Array(most).fill(NONE), hole = new Uint8Array(most).fill(1), { b } = r
  const stack: number[] = [], waiting = new Map<number, number>(), gone: number[] = [], face = (a: number, b: number): void => { O[a] = b; O[b] = a }
  let made = 0, verts = 0, back = splits - 1, context = NONE
  const fresh = (): number => (verts < most ? verts++ : broken())
  for (let i = 0; i < ns; i++) {
    let s: number
    if (valence) { if (context < 0) s = E; else { const k = --left_[context]; s = k < 0 ? broken() : (TOPOLOGY[contexts[context][k]] ?? broken()) } }
    else {
      s = (b[bit >> 3] >> (bit & 7)) & 1
      bit++
      if (s) { s |= ((b[bit >> 3] >> (bit & 7)) & 1) << 1; bit++; s |= ((b[bit >> 3] >> (bit & 7)) & 1) << 2; bit++ }
    }
    const c = made * 3
    if (++made > nf) broken()
    if (s === E) {
      for (let k = 0; k < 3; k++) { const v = fresh(); V[c + k] = v; left[v] = c + k }
      stack.push(c)
    } else {
      const top = stack.length - 1
      if (top < 0) broken()
      let a = stack[top]
      if (s === C) {
        const x = V[next(a)], d = next(left[x])
        if (a === d || d < 0 || O[a] >= 0 || O[d] >= 0) broken()
        face(a, c + 1)
        face(d, c + 2)
        const p = V[prev(a)]
        V[c] = x
        V[c + 1] = V[next(d)]
        V[c + 2] = p
        left[p] = c + 2
        hole[x] = 0
      } else if (s === R || s === L) {
        if (O[a] >= 0) broken()
        const [o, l, q] = s === R ? [c + 2, c + 1, c] : [c + 1, c, c + 2], v = fresh(), p = V[prev(a)]
        face(o, a)
        V[o] = v
        left[v] = o
        V[q] = p
        left[p] = q
        V[l] = V[next(a)]
      } else if (s === S) {
        const d = stack.pop()!, w = waiting.get(i)
        if (w !== undefined) stack.push(w)
        if (!stack.length) broken()
        a = stack[stack.length - 1]
        if (a === d || O[a] >= 0 || O[d] >= 0) broken()
        face(a, c + 2)
        face(d, c + 1)
        const p = V[prev(a)], q = V[prev(d)]
        V[c] = p
        V[c + 1] = V[next(a)]
        V[c + 2] = q
        left[q] = c + 2
        let n = next(d)
        const old = V[n]
        if (valence) valence[p] += valence[old]
        left[p] = left[old]
        for (let k = 0; n >= 0; n = swingLeft(O, n)) { V[n] = p; if (++k > nf * 3) broken() }
        left[old] = NONE
        if (!sets) gone.push(old)
      } else broken()
      stack[stack.length - 1] = c
    }
    if (valence) {
      const x = V[c], n = V[c + 1], p = V[c + 2]
      if (s === C || s === S) { valence[n]++; valence[p]++ }
      else if (s === R) { valence[x]++; valence[n]++; valence[p] += 2 }
      else if (s === L) { valence[x]++; valence[n] += 2; valence[p]++ }
      else { valence[x] += 2; valence[n] += 2; valence[p] += 2 }
      context = Math.max(2, Math.min(7, valence[n])) - 2
    }
    // Los sitios por los que otra vuelta volverá a este triángulo
    if (s === R || s === L || s === E) for (const mine = ns - i - 1; back >= 0 && from[back] >= mine; back--) {
      if (from[back] > mine) broken()
      waiting.set(ns - to[back] - 1, side[back] ? next(c) : prev(c))
    }
  }
  while (stack.length) {
    const a = stack.pop()!
    if (!starts.next()) continue
    const n = V[next(a)], d = next(left[n]), x = V[next(d)], e = next(left[x]), p = V[next(e)], c = made * 3
    if (++made > nf || a === d || a === e || d === e || O[a] >= 0 || O[d] >= 0 || O[e] >= 0) broken()
    face(c, a)
    face(c + 1, d)
    face(c + 2, e)
    V[c] = x
    V[c + 1] = p
    V[c + 2] = n
    hole[x] = hole[p] = hole[n] = 0
  }
  if (made !== nf) broken()
  // Los vértices que se fundieron con otros dejan su número al último
  let count = verts
  for (const dead of gone) {
    while (count > 0 && left[count - 1] < 0) count--
    const last = count - 1
    if (last < dead) continue
    for (let c = left[last], k = 0; c >= 0; ) { V[c] = dead; c = swingRight(O, c); if (c === left[last] || ++k > nf * 3) break }
    left[dead] = left[last]
    left[last] = NONE
    hole[dead] = hole[last]
    hole[last] = 0
    count--
  }
  const table: Corners = { V, O, left, nv: verts }
  if (!sets) return { table, seams: [], faces: Uint32Array.from(V), points: count, pointCorner: null }

  // Por dónde se parten las normales, las UV… que no lo hacen con los vértices
  const cuts = seamBits.map(() => new Uint8Array(nf * 3)), touched = seamBits.map(() => new Uint8Array(verts))
  for (let f = 0; f < nf; f++) for (let k = 0; k < 3; k++) {
    const c = f * 3 + k, o = O[c]
    if (o >= 0 && ((o / 3) | 0) < f) continue
    for (let i = 0; i < sets; i++) if (o < 0 || seamBits[i].next()) {
      const cut = cuts[i], on = touched[i]
      cut[c] = 1
      on[V[next(c)]] = on[V[prev(c)]] = 1
      if (o >= 0) { cut[o] = 1; on[V[next(o)]] = on[V[prev(o)]] = 1 }
    }
  }
  const seams = cuts.map((cut, i): Seams => {
    const W = new Int32Array(nf * 3).fill(NONE), Q = new Int32Array(nf * 3), first: number[] = []
    for (let c = 0; c < Q.length; c++) Q[c] = cut[c] ? NONE : O[c]
    for (let v = 0; v < verts; v++) {
      const start = left[v]
      if (start < 0) continue
      let c0 = start
      if (touched[i][v]) for (let c = swingLeft(Q, c0); c >= 0; c = swingLeft(Q, c)) { c0 = c; if (c === start) broken() }
      W[c0] = first.length
      first.push(c0)
      for (let c = swingRight(O, c0); c >= 0 && c !== c0; c = swingRight(O, c)) { if (cut[next(c)]) first.push(c); W[c] = first.length - 1 }
    }
    return { V: W, O: Q, left: Int32Array.from(first), nv: first.length, onSeam: touched[i], used: true, order: null }
  })
  // Un punto por cada combinación distinta
  const P = new Int32Array(nf * 3), corner: number[] = []
  for (let v = 0; v < verts; v++) {
    const c = left[v]
    if (c < 0) continue
    let c0 = c
    if (!hole[v]) for (let i = 0; i < sets; i++) {
      if (!seams[i].onSeam[v]) continue
      const W = seams[i].V, was = W[c]
      let hit = false
      for (let a = swingRight(O, c); a !== c; a = swingRight(O, a)) { if (a < 0) broken(); if (W[a] !== was) { c0 = a; hit = true; break } }
      if (hit) break
    }
    P[c0] = corner.length
    corner.push(c0)
    for (let q = c0, a = swingRight(O, c0); a >= 0 && a !== c0; q = a, a = swingRight(O, a)) {
      let same = true
      for (let i = 0; i < sets && same; i++) same = seams[i].V[a] === seams[i].V[q]
      if (!same) { P[a] = corner.length; corner.push(a) } else P[a] = P[q]
    }
  }
  return { table, seams, faces: Uint32Array.from(P), points: corner.length, pointCorner: Int32Array.from(corner) }
}

// ------------------------------------------------------------------ en qué orden van los números

export function deepFirst({ V, O, left, nv }: Corners): Order {
  const nf = V.length / 3, seen = new Uint8Array(nv), done = new Uint8Array(nf), out: Order = { corner: new Int32Array(nv), of: new Int32Array(nv).fill(NONE), n: 0 }, stack: number[] = []
  const see = (v: number, c: number): void => { seen[v] = 1; out.corner[out.n] = c; out.of[v] = out.n++ }, was = (c: number): boolean => c < 0 || done[(c / 3) | 0] === 1
  for (let f = 0; f < nf; f++) {
    if (done[f]) continue
    stack.push(f * 3)
    if (!seen[V[f * 3 + 1]]) see(V[f * 3 + 1], f * 3 + 1)
    if (!seen[V[f * 3 + 2]]) see(V[f * 3 + 2], f * 3 + 2)
    while (stack.length) {
      let c = stack[stack.length - 1]
      if (was(c)) { stack.pop(); continue }
      for (;;) {
        done[(c / 3) | 0] = 1
        const v = V[c]
        if (!seen[v]) {
          see(v, c)
          // Dentro de la malla se sigue siempre por la derecha
          if (swingLeft(O, left[v]) >= 0) { c = O[next(c)]; continue }
        }
        const right = O[next(c)], other = O[prev(c)]
        if (was(right)) {
          if (was(other)) { stack.pop(); break }
          c = other
        } else if (was(other)) c = right
        else { stack[stack.length - 1] = other; stack.push(right); break }
      }
    }
  }
  return out
}
function byDegree({ V, O, nv }: Corners): Order {
  const nf = V.length / 3, seen = new Uint8Array(nv), done = new Uint8Array(nf), degree = new Int32Array(nv), out: Order = { corner: new Int32Array(nv), of: new Int32Array(nv).fill(NONE), n: 0 }, stacks: number[][] = [[], [], []]
  let best = 0
  const see = (v: number, c: number): void => { if (seen[v]) return; seen[v] = 1; out.corner[out.n] = c; out.of[v] = out.n++ }, was = (c: number): boolean => c < 0 || done[(c / 3) | 0] === 1
  const rank = (c: number): number => (seen[V[c]] ? 0 : ++degree[V[c]] > 1 ? 1 : 2), add = (c: number, p: number): void => { stacks[p].push(c); if (p < best) best = p }
  for (let f = 0; f < nf; f++) {
    if (done[f]) continue
    stacks[0].push(f * 3)
    best = 0
    see(V[f * 3 + 1], f * 3 + 1)
    see(V[f * 3 + 2], f * 3 + 2)
    see(V[f * 3], f * 3)
    for (;;) {
      let c = NONE
      for (let p = best; p < 3; p++) if (stacks[p].length) { c = stacks[p].pop()!; best = p; break }
      if (c < 0) break
      if (was(c)) continue
      for (;;) {
        done[(c / 3) | 0] = 1
        see(V[c], c)
        const right = O[next(c)], other = O[prev(c)], r = was(right)
        if (!was(other)) { const p = rank(other); if (r && p <= best) { c = other; continue } add(other, p) }
        if (!r) { const p = rank(right); if (p <= best) { c = right; continue } add(right, p) }
        break
      }
    }
  }
  return out
}

// ------------------------------------------------------------------ los números

type Attribute = { id: number; type: number; kind: number; wide: number; how: number; table: Corners | null; order: Order; ints: Int32Array; raw: Float32Array | Int32Array | null; parts: number }
const SIZES = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 1]

export function undraco(bytes: Uint8Array): Decoded {
  // Un archivo estropeado puede pedir listas imposibles: es el mismo error
  try { return read(bytes) } catch (e) { return e instanceof KultureError ? (() => { throw e })() : broken() }
}
function read(bytes: Uint8Array): Decoded {
  const r = new Reader(bytes)
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== "DRACO") broken()
  r.p = 5
  const version = r.u8() * 10 + r.u8(), type = r.u8(), method = r.u8(), flags = r.u8() | (r.u8() << 8)
  if (version !== 22 || type !== 1 || method > 1) broken(`son de una versión que no se abre (${version / 10})`)
  if (flags & 0x8000) skipMetadata(r)
  const mesh = method ? edgebreaker(r) : sequential(r), { points, faces } = mesh, decoders = r.u8(), groups: { table: Corners | null; order: Order }[] = []
  // Qué recorrido sigue cada grupo de números
  for (let i = 0; i < decoders; i++) {
    if (!method) { groups.push({ table: null, order: { corner: new Int32Array(0), of: new Int32Array(0), n: points } }); continue }
    const set = r.i8(), perCorner = r.u8(), traversal = r.u8()
    if (set >= mesh.seams.length || (perCorner && set < 0)) broken()
    const table = perCorner ? mesh.seams[set] : mesh.table!
    if (set >= 0 && !perCorner) mesh.seams[set].used = false
    groups.push({ table, order: traversal ? byDegree(table) : deepFirst(table) })
  }
  const lists = groups.map(({ table, order }): Attribute[] => {
    const own = Array.from({ length: r.varint() }, (): Attribute => { const type = r.u8(), kind = r.u8(), wide = r.u8(); r.u8(); if (!SIZES[kind] || !wide) broken(); return { id: r.varint(), type, kind, wide, how: 0, table, order, ints: new Int32Array(0), raw: null, parts: wide } })
    for (const a of own) a.how = r.u8()
    return own
  })
  let position: Attribute | null = null
  for (const own of lists) {
    for (const a of own) {
      if (a.how === 0) raw(r, a)
      else integers(r, a, position)
      if (a.type === 0) position = a
    }
    for (const a of own) if (a.how >= 2) restore(r, a)
  }
  // De cada punto, su valor
  const attributes: Decoded["attributes"] = new Map()
  for (const a of lists.flat()) {
    const from = a.raw ?? a.ints, { wide } = a, out = new (from.constructor as Float32ArrayConstructor)(points * wide)
    if (!a.table) out.set(from.subarray(0, points * wide))
    else {
      const { V } = a.table, { of } = a.order
      if (mesh.pointCorner) for (let p = 0; p < points; p++) { const s = of[V[mesh.pointCorner[p]]] * wide; for (let k = 0; k < wide; k++) out[p * wide + k] = from[s + k] }
      else for (let c = 0; c < V.length; c++) { const p = faces[c], s = of[V[c]] * wide; for (let k = 0; k < wide; k++) out[p * wide + k] = from[s + k] }
    }
    attributes.set(a.id, { data: out as Float32Array | Int32Array, wide, kind: a.kind })
  }
  return { faces, points, attributes }
}

function skipMetadata(r: Reader): void {
  const one = (deep: number): void => {
    if (deep > 40) broken()
    for (let n = r.varint(); n > 0; n--) { r.p += r.u8(); r.need(0); r.p += r.varint(); r.need(0) }
    for (let n = r.varint(); n > 0; n--) { r.p += r.u8(); r.need(0); one(deep + 1) }
  }
  for (let n = r.varint(); n > 0; n--) { r.varint(); one(0) }
  one(0)
}

function sequential(r: Reader): { table: null; seams: Seams[]; faces: Uint32Array; points: number; pointCorner: null } {
  const nf = r.varint(), points = r.varint(), how = r.u8()
  if (nf > r.b.length * 4096) broken()
  const faces = new Uint32Array(nf * 3)
  if (how === 0) {
    const s = new Int32Array(nf * 3)
    symbols(r, nf * 3, 1, s)
    for (let i = 0, last = 0; i < s.length; i++) faces[i] = last += s[i] & 1 ? -(s[i] >>> 1) : s[i] >>> 1
  } else for (let i = 0; i < faces.length; i++) faces[i] = points < 256 ? r.u8() : points < 65536 ? r.u8() | (r.u8() << 8) : points < 1 << 21 ? r.varint() : r.i32()
  for (const v of faces) if (v >= points) broken()
  return { table: null, seams: [], faces, points, pointCorner: null }
}

function raw(r: Reader, a: Attribute): void {
  const size = SIZES[a.kind], n = a.order.n * a.wide
  r.need(n * size)
  const v = new DataView(r.b.buffer, r.b.byteOffset + r.p, n * size), out = a.kind === 9 || a.kind === 10 ? new Float32Array(n) : new Int32Array(n)
  for (let i = 0; i < n; i++) out[i] = a.kind === 9 ? v.getFloat32(i * 4, true) : a.kind === 10 ? v.getFloat64(i * 8, true) : a.kind === 1 ? v.getInt8(i) : size === 1 ? v.getUint8(i) : a.kind === 3 ? v.getInt16(i * 2, true) : a.kind === 4 ? v.getUint16(i * 2, true) : size === 4 ? v.getInt32(i * 4, true) : Number(v.getBigInt64(i * 8, true))
  r.p += n * size
  a.raw = out
}

/** Cuánto se aparta cada número de lo adivinado, y lo adivinado: cada valor se adivina con los que ya se saben de alrededor. */
function integers(r: Reader, a: Attribute, position: Attribute | null): void {
  const W = (a.parts = a.how === 3 ? 2 : a.wide), n = a.order.n, D = (a.ints = new Int32Array(n * W)), way = r.i8(), turn = way === -2 ? -1 : r.i8()
  if (way !== -2 && turn !== 1 && turn !== 3) broken("usan una cuenta que ya no se escribe")
  if (r.u8()) symbols(r, D.length, W, D)
  else {
    const size = r.u8()
    if (size > 4) broken()
    r.need(D.length * size)
    for (let i = 0; i < D.length; i++) { let v = 0; for (let k = 0; k < size; k++) v |= r.b[r.p++] << (k * 8); D[i] = v }
  }
  if (turn !== 3) for (let i = 0; i < D.length; i++) { const v = D[i]; D[i] = v & 1 ? -(v >>> 1) - 1 : v >>> 1 }
  if (way === -2 || !n) { if (way !== -2) broken(); return }
  const { table, order } = a
  // Lo que cada modo trae de más, antes o después de los límites
  const crease: { of: Bits; left: number }[] = []
  let facing: Uint8Array | null = null, flips: Bits | null = null
  if (way === 4) for (let i = 0; i < 4; i++) { const k = r.varint(); crease.push({ of: k ? new Bits(r) : (null as never), left: k }) }
  if (way === 5) { const k = r.i32(); if (k < 0 || k > n) broken(); facing = new Uint8Array(k); const b = new Bits(r); let last = 1; for (let i = 0; i < k; i++) { if (!b.next()) last ^= 1; facing[i] = last } }
  const lo = r.i32(), hi = r.i32()
  if (way === 6) flips = new Bits(r)
  const G = new Int32Array(W)
  let settle: (o: number) => void
  if (turn === 1) {
    const span = 1 + hi - lo
    if (span <= 0) broken()
    settle = (o) => { for (let k = 0; k < W; k++) { const g = G[k], p = g < lo ? lo : g > hi ? hi : g; let v = p + D[o + k]; if (v > hi) v -= span; else if (v < lo) v += span; D[o + k] = v } }
  } else settle = octahedral(lo, G, D)
  guessed({ way, D, W, n, G, settle, table, order, position, crease, facing, flip: () => flips!.next(), top: lo })
}

/** Lo que hace falta para adivinar: los valores que ya se saben (`D`), dónde se deja lo adivinado (`G`) y qué se hace con ello en cada uno (`settle`). */
export type Guess = { way: number; D: Int32Array; W: number; n: number; G: Int32Array; settle: (o: number) => void; table: Corners | null; order: Order; position: { parts: number; table: Corners | null; order: Order; ints: Int32Array } | null; crease: { of: { next: () => boolean }; left: number }[]; facing: Uint8Array | null; /** Si la normal adivinada va del revés. */ flip: (x: number, y: number, z: number, i: number) => boolean; top: number }
/** Recorre los valores en su orden y adivina cada uno por los de alrededor. Lo usan quien lee y quien escribe. */
export function guessed({ way, D, W, n, G, settle, table, order, position, crease, facing, flip, top: lo }: Guess): void {
  const before = (o: number): void => { for (let k = 0; k < W; k++) G[k] = o ? D[o - W + k] : 0 }
  if (way === 0 || !table) { for (let i = 0; i < n; i++) { before(i * W); settle(i * W) } return }
  const { V, O } = table, { of, corner } = order
  /** Cierra el paralelogramo con el triángulo de enfrente de una esquina, si ya se sabe entero. */
  const close = (c: number, i: number, into: Float64Array): boolean => {
    const o = O[c]
    if (o < 0) return false
    const x = of[V[o]], y = of[V[next(o)]], z = of[V[prev(o)]]
    if (x >= i || y >= i || z >= i) return false
    for (let k = 0; k < W; k++) into[k] = D[y * W + k] + D[z * W + k] - D[x * W + k]
    return true
  }
  if (way === 1 || way === 4) {
    const guess = Array.from({ length: 4 }, () => new Float64Array(W)), sum = new Float64Array(W)
    settle(0)
    for (let i = 1; i < n; i++) {
      const c0 = corner[i]
      let used = 0
      if (way === 1) { if (close(c0, i, guess[0])) { used = 1; for (let k = 0; k < W; k++) G[k] = guess[0][k] } }
      else {
        let got = 0, right = false
        for (let c = c0; c >= 0; ) {
          if (close(c, i, guess[got]) && ++got === 4) break
          c = right ? swingRight(O, c) : swingLeft(O, c)
          if (c === c0) break
          if (c < 0 && !right) { right = true; c = swingRight(O, c0) }
        }
        if (got) {
          const e = crease[got - 1]
          sum.fill(0)
          for (let j = 0; j < got; j++) { if (--e.left < 0) broken(); if (!e.of.next()) { used++; for (let k = 0; k < W; k++) sum[k] += guess[j][k] } }
          if (used) for (let k = 0; k < W; k++) G[k] = Math.trunc(sum[k] / used)
        }
      }
      if (!used) before(i * W)
      settle(i * W)
    }
    return
  }
  // Con las posiciones de por medio
  const from: NonNullable<typeof position> = position ?? broken(), T = from.table!, Q = from.ints, at = (c: number): number => from.order.of[T.V[c]] * 3
  if (from.parts !== 3) broken()
  if (way === 5) return textures(D, order, V, G, settle, Q, at, facing!)
  if (way !== 6) broken("usan una cuenta que ya no se escribe")
  const half = 2 ** (31 - Math.clz32(lo)) - 1, max = lo - 1
  for (let i = 0; i < n; i++) {
    const c0 = corner[i], p = at(c0)
    let x = 0, y = 0, z = 0, right = false
    for (let c = c0; c >= 0; ) {
      const a = at(next(c)), b = at(prev(c)), ax = Q[a] - Q[p], ay = Q[a + 1] - Q[p + 1], az = Q[a + 2] - Q[p + 2], bx = Q[b] - Q[p], by = Q[b + 1] - Q[p + 1], bz = Q[b + 2] - Q[p + 2]
      x += ay * bz - az * by
      y += az * bx - ax * bz
      z += ax * by - ay * bx
      if (right) c = swingRight(O, c)
      else { c = swingLeft(O, c); if (c < 0) { right = true; c = swingRight(O, c0) } else if (c === c0) break }
    }
    const big = Math.abs(x) + Math.abs(y) + Math.abs(z)
    if (big > 1 << 29) { const q = Math.floor(big / (1 << 29)); x = Math.trunc(x / q); y = Math.trunc(y / q); z = Math.trunc(z / q) }
    const all = Math.abs(x) + Math.abs(y) + Math.abs(z)
    if (!all) x = half
    else { x = Math.trunc((x * half) / all); y = Math.trunc((y * half) / all); const w = half - Math.abs(x) - Math.abs(y); z = z >= 0 ? w : -w }
    if (flip(x, y, z, i)) { x = -x; y = -y; z = -z }
    let s: number, t: number
    if (x >= 0) { s = y + half; t = z + half }
    else { s = y < 0 ? Math.abs(z) : max - Math.abs(z); t = z < 0 ? Math.abs(y) : max - Math.abs(y) }
    if ((s === 0 && t === 0) || (s === 0 && t === max) || (s === max && t === 0)) s = t = max
    else if (s === 0 && t > half) t = half - (t - half)
    else if (s === max && t < half) t = half + (half - t)
    else if (t === max && s < half) s = half + (half - s)
    else if (t === 0 && s > half) s = half - (s - half)
    G[0] = s
    G[1] = t
    settle(i * 2)
  }
}

/** Las normales van desplegadas en un cuadrado: lo que se apartan se cuenta girado al mismo rincón. */
function octahedral(top: number, G: Int32Array, D: Int32Array): (o: number) => void {
  const size = 2 ** (32 - Math.clz32(top)) - 1, half = (size - 1) / 2, wrap = (x: number): number => (x > half ? x - size : x < -half ? x + size : x)
  let s = 0, t = 0
  const invert = (): void => {
    const p = s >= 0 && t >= 0 ? 1 : s <= 0 && t <= 0 ? -1 : s > 0 ? 1 : -1, q = s >= 0 && t >= 0 ? 1 : s <= 0 && t <= 0 ? -1 : t > 0 ? 1 : -1, x = 2 * s - p * half, y = 2 * t - q * half
    s = Math.trunc(((p * q >= 0 ? -y : y) + p * half) / 2)
    t = Math.trunc(((p * q >= 0 ? -x : x) + q * half) / 2)
  }
  const turn = (k: number): void => { if (k === 1) [s, t] = [t, -s]; else if (k === 2) [s, t] = [-s, -t]; else if (k === 3) [s, t] = [-t, s] }
  return (o) => {
    s = G[0] - half
    t = G[1] - half
    const inside = Math.abs(s) + Math.abs(t) <= half
    if (!inside) invert()
    const home = (s === 0 && t === 0) || (s < 0 && t <= 0), k = home ? 0 : s === 0 ? (t > 0 ? 3 : 1) : s > 0 ? (t >= 0 ? 2 : 1) : t <= 0 ? 0 : 3
    turn(k)
    s = wrap(s + D[o])
    t = wrap(t + D[o + 1])
    turn((4 - k) % 4)
    if (!inside) invert()
    D[o] = s + half
    D[o + 1] = t + half
  }
}

/** Las UV se adivinan llevando a su plano el triángulo que forman las posiciones. Con enteros exactos: si no caben en 53 bits, con números grandes. */
function textures(D: Int32Array, { corner, of, n }: Order, V: Int32Array, G: Int32Array, settle: (o: number) => void, Q: Int32Array, at: (c: number) => number, facing: Uint8Array): void {
  let left = facing.length
  for (let i = 0; i < n; i++) {
    const c = corner[i], nd = of[V[next(c)]], pd = of[V[prev(c)]]
    let known = false
    if (nd >= 0 && pd >= 0 && nd < i && pd < i) {
      const nu = D[nd * 2], nv = D[nd * 2 + 1], pu = D[pd * 2], pv = D[pd * 2 + 1]
      if (nu === pu && nv === pv) { G[0] = pu; G[1] = pv; known = true }
      else {
        const t = at(c), a = at(next(c)), b = at(prev(c)), px = Q[b] - Q[a], py = Q[b + 1] - Q[a + 1], pz = Q[b + 2] - Q[a + 2], cx = Q[t] - Q[a], cy = Q[t + 1] - Q[a + 1], cz = Q[t + 2] - Q[a + 2], len = px * px + py * py + pz * pz
        if (len) {
          const dot = px * cx + py * cy + pz * cz, du = pu - nu, dv = pv - nv
          if (!left) broken()
          const way = facing[--left] ? 1 : -1
          // Donde cae la punta sobre el lado, y a qué distancia
          if (Math.max(Math.abs(nu), Math.abs(nv)) * len + Math.abs(dot) * Math.max(Math.abs(du), Math.abs(dv)) < 2 ** 51 && Math.abs(dot) * Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)) < 2 ** 52) {
            const dx = cx - Math.trunc((dot * px) / len), dy = cy - Math.trunc((dot * py) / len), dz = cz - Math.trunc((dot * pz) / len), h = root(dx * dx + dy * dy + dz * dz, len)
            G[0] = Math.trunc((nu * len + dot * du + way * dv * h) / len)
            G[1] = Math.trunc((nv * len + dot * dv - way * du * h) / len)
          } else {
            const B = BigInt, l = B(len), d = B(px) * B(cx) + B(py) * B(cy) + B(pz) * B(cz), dx = B(cx) - (d * B(px)) / l, dy = B(cy) - (d * B(py)) / l, dz = B(cz) - (d * B(pz)) / l, h = bigRoot((dx * dx + dy * dy + dz * dz) * l)
            G[0] = Number((B(nu) * l + d * B(du) + B(way) * B(dv) * h) / l)
            G[1] = Number((B(nv) * l + d * B(dv) - B(way) * B(du) * h) / l)
          }
          known = true
        }
      }
    }
    if (!known) {
      const k = nd >= 0 && nd < i ? nd : i - 1
      G[0] = k < 0 ? 0 : D[k * 2]
      G[1] = k < 0 ? 0 : D[k * 2 + 1]
    }
    settle(i * 2)
  }
}
/** La parte entera de la raíz de a·b. */
function root(a: number, b: number): number {
  const r = Math.sqrt(a * b), n = Math.round(r)
  // Tan cerca de un entero que el redondeo puede engañar: se mira con números exactos
  if (r > 2 ** 24 && Math.abs(r - n) < 1e-5) { const x = BigInt(a) * BigInt(b), m = BigInt(n); return m * m > x ? n - 1 : n }
  return Math.floor(r)
}
function bigRoot(x: bigint): bigint {
  if (x < 1n) return 0n
  let s = BigInt(Math.floor(Math.sqrt(Number(x)))) + 1n
  while (s * s > x) s = (s + x / s) / 2n
  while ((s + 1n) * (s + 1n) <= x) s++
  return s
}

/** De enteros a lo que eran. */
function restore(r: Reader, a: Attribute): void {
  const { ints: D, wide, order: { n } } = a, out = new Float32Array(n * wide)
  if (a.how === 2) {
    const low = Array.from({ length: wide }, () => r.f32()), span = r.f32(), k = span / (2 ** r.u8() - 1)
    for (let i = 0; i < out.length; i++) out[i] = D[i] * k + low[i % wide]
  } else {
    const k = 2 / (2 ** r.u8() - 2)
    for (let i = 0; i < n; i++) {
      let y = D[i * 2] * k - 1, z = D[i * 2 + 1] * k - 1
      const x = 1 - Math.abs(y) - Math.abs(z), t = Math.max(-x, 0)
      y += y < 0 ? t : -t
      z += z < 0 ? t : -t
      const l = Math.sqrt(x * x + y * y + z * z) || 1
      out[i * 3] = x / l
      out[i * 3 + 1] = y / l
      out[i * 3 + 2] = z / l
    }
  }
  a.raw = out
}
