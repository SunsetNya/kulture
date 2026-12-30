// Escribir Draco (formato 2.2). Las caras se recorren pegando cada triángulo a lo ya recorrido y se apunta con un símbolo cómo se pega; el recorrido se deshace
// con el mismo código que lo lee, y con la malla que sale de ahí se cuentan los números: así no puede haber dos ideas distintas de en qué orden van.

import { C, type Corners, E, type Guess, L, R, Reader, S, type Seams, deepFirst, edgebreaker, guessed, next, prev } from "./draco.ts"

/** Una lista de números de los vértices. `kind`: posición, normal, UV o lo demás. `bits`: con cuántos se guarda; sin ellos, son enteros y van tal cual. */
export type Stream = { data: ArrayLike<number>; wide: number; kind: "position" | "normal" | "uv" | "color" | "other"; bits: number | null }
export type Pressed = { bytes: Uint8Array; points: number; faces: number }

class Writer {
  b = new Uint8Array(1 << 16)
  p = 0
  private v = new DataView(this.b.buffer)
  private room(n: number): void { if (this.p + n <= this.b.length) return; const more = new Uint8Array(Math.max(this.b.length * 2, this.p + n)); more.set(this.b); this.b = more; this.v = new DataView(more.buffer) }
  u8(x: number): void { this.room(1); this.b[this.p++] = x }
  i32(x: number): void { this.room(4); this.v.setInt32(this.p, x, true); this.p += 4 }
  f32(x: number): void { this.room(4); this.v.setFloat32(this.p, x, true); this.p += 4 }
  put(l: Uint8Array): void { this.room(l.length); this.b.set(l, this.p); this.p += l.length }
  varint(n: number): void { do { const low = n % 128; n = Math.floor(n / 128); this.u8(n ? low | 128 : low) } while (n) }
  done(): Uint8Array { return this.b.slice(0, this.p) }
}
/** El final de un rANS: su estado, en uno a cuatro bytes con su largo delante. */
function ended(out: number[], s: number, base: number): void {
  s -= base
  const k = s < 2 ** 6 ? 0 : s < 2 ** 14 ? 1 : s < 2 ** 22 ? 2 : 3
  const v = s + k * 2 ** (k * 8 + 6)
  for (let i = 0; i <= k; i++) out.push(Math.floor(v / 2 ** (8 * i)) & 255)
}
/** Bits sueltos con una probabilidad fija: se escriben del último al primero, porque se leen al revés. */
function bits(w: Writer, list: ArrayLike<number>): void {
  let ones = 0
  for (let i = 0; i < list.length; i++) ones += list[i]
  const zero = Math.max(1, Math.min(255, Math.round((256 * (list.length - ones)) / Math.max(1, list.length)))), out: number[] = [], one = 256 - zero
  let s = 4096
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i] ? one : zero
    if (s >= 4096 * p) { out.push(s & 255); s = Math.floor(s / 256) }
    const q = Math.floor(s / p), r = s - q * p
    s = q * 256 + r + (list[i] ? 0 : one)
  }
  ended(out, s, 4096)
  w.u8(zero)
  w.varint(out.length)
  w.put(Uint8Array.from(out))
}
/** Una lista de números naturales: los que salen más ocupan menos. */
function symbols(w: Writer, D: ArrayLike<number>, wide: number): void {
  const n = D.length
  if (!n) return
  let top = 0
  for (let i = 0; i < n; i++) if (D[i] > top) top = D[i]
  // Con muchos valores distintos se cuenta aparte cuántos bits tiene cada grupo; con pocos, directamente cada uno
  const tags = new Uint8Array(Math.ceil(n / wide)), tagged = top > 1 << 18
  const count = (v: ArrayLike<number>, size: number): Uint32Array => { const f = new Uint32Array(size); for (let i = 0; i < v.length; i++) f[v[i]]++; return f }
  const cost = (f: Uint32Array, m: number): { bits: number; kinds: number } => { let b = 0, k = 0; for (const c of f) if (c) { b -= c * Math.log2(c / m); k++ } return { bits: b, kinds: k } }
  for (let i = 0, t = 0; i < n; i += wide, t++) { let m = 0; for (let c = 0; c < wide; c++) if (D[i + c] > m) m = D[i + c]; tags[t] = m ? 32 - Math.clz32(m) : 0 }
  const T = cost(count(tags, 33), tags.length)
  let loose = 0
  for (const t of tags) loose += t * wide
  const raw = tagged ? null : cost(count(D, top + 1), n)
  if (raw && raw.bits + raw.kinds * 12 < T.bits + loose + T.kinds * 12) {
    const length = Math.max(1, Math.min(18, Math.floor(Math.log2(Math.max(1, raw.kinds))) + 1))
    w.u8(1)
    w.u8(length)
    coded(w, D, count(D, top + 1), length)
    return
  }
  w.u8(0)
  coded(w, tags, count(tags, 33), 5)
  // Y detrás, los bits de cada número
  const all = new Uint8Array(Math.ceil(loose / 8))
  let at = 0
  for (let i = 0, t = 0; i < n; i += wide, t++) for (let c = 0; c < wide; c++) { let v = D[i + c]; for (let left = tags[t]; left > 0; ) { const off = at & 7, take = Math.min(8 - off, left); all[at >> 3] |= (v & ((1 << take) - 1)) << off; v = v >>> take; at += take; left -= take } }
  w.put(all)
}
function coded(w: Writer, D: ArrayLike<number>, f: Uint32Array, length: number): void {
  const precision = Math.max(12, Math.min(20, Math.floor((3 * length) / 2))), size = 1 << precision, base = 4 * size
  let last = f.length
  while (last > 0 && !f[last - 1]) last--
  // Reparte la escala según lo que sale cada uno; al que sale, al menos uno. Lo que sobre o falte, a los mayores
  const p = new Uint32Array(last), order = Array.from({ length: last }, (_, i) => i).filter((i) => f[i]).sort((a, b) => f[b] - f[a])
  let sum = 0
  for (const i of order) sum += p[i] = Math.max(1, Math.round((f[i] / D.length) * size))
  for (let k = 0; sum !== size; k = (k + 1) % order.length) { const i = order[k]; if (sum < size) { p[i] += size - sum; sum = size } else if (p[i] > 1) { const cut = Math.min(sum - size, Math.max(1, Math.floor(p[i] / 8)), p[i] - 1); p[i] -= cut; sum -= cut } }
  w.varint(last)
  for (let i = 0; i < last; i++) {
    if (!p[i]) { let run = 0; while (run < 63 && !p[i + run + 1]) run++; w.u8((run << 2) | 3); i += run; continue }
    const extra = p[i] < 64 ? 0 : p[i] < 1 << 14 ? 1 : 2
    w.u8(((p[i] << 2) | extra) & 255)
    for (let b = 0; b < extra; b++) w.u8((p[i] >> (8 * (b + 1) - 2)) & 255)
  }
  const cum = new Uint32Array(last)
  for (let i = 1; i < last; i++) cum[i] = cum[i - 1] + p[i - 1]
  let out = new Uint8Array(D.length * 3 + 16), n = 0, s = base
  for (let i = D.length - 1; i >= 0; i--) {
    const v = D[i], q = p[v]
    while (s >= 1024 * q) { out[n++] = s & 255; s = Math.floor(s / 256) }
    const d = Math.floor(s / q)
    s = d * size + (s - d * q) + cum[v]
  }
  const tail: number[] = []
  ended(tail, s, base)
  out = out.subarray(0, n)
  w.varint(n + tail.length)
  w.put(out)
  w.put(Uint8Array.from(tail))
}

/** Los triángulos como esquinas: cada una con la de enfrente. Donde una arista la comparten más de dos caras, o un vértice une dos piezas, se separa. */
function cornersOf(V0: Int32Array, nv0: number): { V: Int32Array; O: Int32Array; nv: number } {
  const V = V0.slice(), nc = V.length, O = new Int32Array(nc).fill(-1), first = new Int32Array(nv0).fill(-1), after = new Int32Array(nc)
  // Cada arista, por el vértice del que sale
  for (let c = 0; c < nc; c++) { const a = V[next(c)], b = V[prev(c)]; let hit = -1, was = -1; for (let e = first[b], p = -1; e >= 0; p = e, e = after[e]) if (V[prev(e)] === a) { hit = e; was = p; break } if (hit >= 0) { O[c] = hit; O[hit] = c; if (was < 0) first[b] = after[hit]; else after[was] = after[hit] } else { after[c] = first[a]; first[a] = c } }
  // Las esquinas de un vértice que no se tocan dando la vuelta son de otro
  let nv = nv0
  const seen = new Uint8Array(nc), used = new Uint8Array(nv0)
  for (let c = 0; c < nc; c++) {
    if (seen[c]) continue
    const v = V[c], fan = used[v] ? nv++ : v
    used[v] = 1
    let start = c
    for (let l = c; ; ) { const o = O[next(l)]; if (o < 0) { start = l; break } l = next(o); if (l === c) break }
    for (let q = start; q >= 0 && !seen[q]; ) { seen[q] = 1; V[q] = fan; const o = O[prev(q)]; q = o < 0 ? -1 : prev(o) }
  }
  return { V, O, nv }
}

/** El recorrido: los símbolos, los sitios donde vuelve sobre sí mismo, y qué esquina de las de aquí es la primera de cada triángulo al leerlo. */
function walked({ V, O, nv }: { V: Int32Array; O: Int32Array; nv: number }): { symbols: number[]; splits: [number, number, number][]; starts: number[]; faces: Int32Array; vertices: number; extra: number } {
  const nf = V.length / 3, done = new Uint8Array(nf), seen = new Uint8Array(nv), hole = new Int32Array(nv).fill(-1), holes: boolean[] = [], out: number[] = [], splits: [number, number, number][] = [], starts: number[] = [], path: number[] = [], inits: number[] = [], split = new Int32Array(nf).fill(-1), face = (c: number): number => (c / 3) | 0
  // De un borde, el siguiente: la esquina de enfrente de la arista abierta que sigue
  const along = (c: number): number => { c = next(c); while (O[c] >= 0) c = next(O[c]); return c }
  for (let c = 0; c < V.length; c++) if (O[c] < 0 && hole[V[next(c)]] < 0) { const id = holes.push(false) - 1; for (let e = c; hole[V[next(e)]] < 0; e = along(e)) hole[V[next(e)]] = id }
  const circle = (c: number, all: boolean): void => {
    let e = prev(c)
    while (O[e] >= 0) e = next(O[e])
    const from = V[c]
    if (all) seen[from] = 1
    holes[hole[from]] = true
    for (let v = V[prev(e)]; v !== from; v = V[prev(e)]) { seen[v] = 1; e = along(e) }
  }
  let extra = 0
  const go = (c0: number): void => {
    const stack = [c0], was = (c: number): boolean => c < 0 || done[face(c)] === 1, back = (c: number, side: number): void => { if (c >= 0 && split[face(c)] >= 0) splits.push([out.length, split[face(c)], side]) }
    while (stack.length) {
      let c = stack[stack.length - 1]
      if (was(c)) { stack.pop(); continue }
      for (;;) {
        const f = face(c), v = V[c]
        done[f] = 1
        path.push(c)
        const edge = hole[v] >= 0
        if (!seen[v]) { seen[v] = 1; if (!edge) { out.push(C); c = O[next(c)]; continue } }
        const right = O[next(c)], left = O[prev(c)]
        if (was(right)) {
          back(right, 1)
          if (was(left)) { back(left, 0); out.push(E); stack.pop(); break }
          out.push(R)
          c = left
        } else if (was(left)) { back(left, 0); out.push(L); c = right }
        else {
          if (edge && !holes[hole[v]]) circle(c, false)
          split[f] = out.length
          out.push(S)
          extra++
          stack[stack.length - 1] = left
          stack.push(right)
          break
        }
      }
    }
  }
  for (let f = 0; f < nf; f++) {
    if (done[f]) continue
    // Se empieza por dentro si la cara no toca ningún borde; si lo toca, por él
    let start = -1
    for (let c = f * 3; c < f * 3 + 3 && start < 0; c++) {
      if (O[c] < 0) start = c
      else if (hole[V[c]] >= 0) { let r = c; while (r >= 0) { const o = O[prev(r)]; if (o < 0) break; r = prev(o) } start = prev(r) }
    }
    if (start < 0) {
      const c = f * 3
      starts.push(1)
      seen[V[c]] = seen[V[c + 1]] = seen[V[c + 2]] = 1
      done[f] = 1
      inits.push(next(c))
      const o = O[next(c)]
      if (o >= 0 && !done[face(o)]) go(o)
    } else { starts.push(0); circle(next(start), true); go(start) }
  }
  let vertices = 0
  { const have = new Uint8Array(nv); for (const v of V) if (!have[v]) { have[v] = 1; vertices++ } }
  return { symbols: out, splits, starts, faces: Int32Array.from([...path.reverse(), ...inits]), vertices, extra }
}

/** Comprime una malla de triángulos. null si no se puede (no queda ningún triángulo con área que contar). */
export function pressed(faces: ArrayLike<number>, streams: readonly Stream[]): Pressed | null {
  const pos = streams.find((s) => s.kind === "position")
  if (!pos || faces.length < 3) return null
  // Los vértices del archivo se parten por las costuras de las UV y las normales: aquí los del mismo sitio son uno, y las costuras se cuentan aparte
  const Q = streams.map(quantized)
  const at = streams.indexOf(pos), site = same(Q[at].ints, 3), all = new Int32Array(faces.length)
  let many = 0
  for (let t = 0; t + 2 < faces.length; t += 3) { const a = site[faces[t]], b = site[faces[t + 1]], c = site[faces[t + 2]]; if (a !== b && b !== c && a !== c) { all[many++] = faces[t]; all[many++] = faces[t + 1]; all[many++] = faces[t + 2] } }
  if (!many) return null
  const kept = all.subarray(0, many), sites = new Int32Array(many)
  for (let i = 0; i < many; i++) sites[i] = site[kept[i]]
  const mesh = cornersOf(sites, most(site) + 1), { symbols: marks, splits, starts, faces: first, vertices, extra } = walked(mesh), nf = first.length
  const others = streams.map((_, i) => i).filter((i) => i !== at)
  const connect = (w: Writer, seams: Uint8Array[]): void => {
    w.u8(0)
    w.varint(vertices)
    w.varint(nf)
    w.u8(seams.length)
    w.varint(marks.length)
    w.varint(extra)
    w.varint(splits.length)
    splits.forEach(([s, t], i) => { w.varint(s - (i ? splits[i - 1][0] : 0)); w.varint(s - t) })
    if (splits.length) { const b = new Uint8Array((splits.length + 7) >> 3); splits.forEach(([, , side], i) => { b[i >> 3] |= side << (i & 7) }); w.put(b) }
    const b = new Uint8Array(marks.length * 3)
    let n = 0
    for (let i = marks.length - 1; i >= 0; i--) for (let k = 0, m = marks[i], long = m === C ? 1 : 3; k < long; k++, n++) b[n >> 3] |= ((m >> k) & 1) << (n & 7)
    w.varint((n + 7) >> 3)
    w.put(b.subarray(0, (n + 7) >> 3))
    bits(w, starts)
    for (const s of seams) bits(w, s)
  }
  // La malla tal como la verá quien la lea
  const try_ = new Writer()
  connect(try_, [])
  const seen = edgebreaker(new Reader(try_.done())), { O } = seen.table, mine = new Int32Array(nf * 3)
  for (let f = 0; f < nf; f++) { const c = first[f]; mine[f * 3] = kept[c]; mine[f * 3 + 1] = kept[next(c)]; mine[f * 3 + 2] = kept[prev(c)] }
  const seams = others.map((i) => {
    const one = same(Q[i].ints, Q[i].parts), id = new Int32Array(nf * 3), cut = new Uint8Array(nf * 3)
    for (let c = 0; c < id.length; c++) id[c] = one[mine[c]]
    let n = 0
    for (let f = 0, c = 0; f < nf; f++) for (let k = 0; k < 3; k++, c++) {
      const o = O[c]
      if (o < 0 || o < f * 3) continue
      const a = k === 2 ? c - 2 : c + 1, b = k === 0 ? c + 2 : c - 1
      cut[n++] = id[a] !== id[prev(o)] || id[b] !== id[next(o)] ? 1 : 0
    }
    return cut.subarray(0, n)
  })
  const w = new Writer()
  w.put(Uint8Array.from([68, 82, 65, 67, 79, 2, 2, 1, 1, 0, 0]))
  const from = w.p
  connect(w, seams)
  const whole = edgebreaker(new Reader(w.b.subarray(from, w.p)))
  w.u8(streams.length)
  const order = [at, ...others]
  order.forEach((_, k) => { w.u8(k ? k - 1 : 255); w.u8(k ? 1 : 0); w.u8(0) })
  order.forEach((i) => { const { kind, wide, bits: b } = streams[i]; w.varint(1); w.u8({ position: 0, normal: 1, color: 2, uv: 3, other: 4 }[kind]); w.u8(b === null ? 4 : 9); w.u8(wide); w.u8(0); w.varint(i); w.u8(kind === "normal" ? 3 : b === null ? 1 : 2) })
  let position: Guess["position"] = null
  order.forEach((i, k) => {
    const table: Corners | Seams = k ? whole.seams[k - 1] : whole.table, seq = deepFirst(table), { ints, parts, after } = Q[i], n = seq.n, D = new Int32Array(n * parts), out = new Int32Array(n * parts), G = new Int32Array(parts), normal = streams[i].kind === "normal"
    for (let e = 0; e < n; e++) { const v = mine[seq.corner[e]]; for (let c = 0; c < parts; c++) D[e * parts + c] = ints[v * parts + c] }
    if (!k) position = { parts, table, order: seq, ints: D }
    if (normal) {
      const top = 2 ** streams[i].bits! - 1, flips: number[] = [], miss = missed(top, G)
      guessed({ way: 6, D, W: 2, n, G, settle: (o) => miss(D, o, out), table, order: seq, position, crease: [], facing: null, top, flip: (x, y, z, e) => { const u = unfolded(D[e * 2], D[e * 2 + 1], top), no = u[0] * x + u[1] * y + u[2] * z < 0; flips.push(no ? 1 : 0); return no } })
      w.u8(6)
      w.u8(3)
      w.u8(1)
      symbols(w, out, 2)
      w.i32(top)
      w.i32((top - 1) / 2)
      bits(w, flips)
    } else {
      let lo = Infinity, hi = -Infinity
      for (const v of D) { if (v < lo) lo = v; if (v > hi) hi = v }
      const span = 1 + hi - lo, high = Math.floor(span / 2) - (span % 2 ? 0 : 1), low = -Math.floor(span / 2)
      // Lo que falta de lo adivinado a lo que es, dando la vuelta si es más corto
      guessed({ way: 1, D, W: parts, n, G, table, order: seq, position, crease: [], facing: null, top: 0, flip: () => false, settle: (o) => { for (let c = 0; c < parts; c++) { const g = G[c] < lo ? lo : G[c] > hi ? hi : G[c]; let d = D[o + c] - g; if (d > high) d -= span; else if (d < low) d += span; out[o + c] = d < 0 ? -d * 2 - 1 : d * 2 } } })
      w.u8(1)
      w.u8(1)
      w.u8(1)
      symbols(w, out, parts)
      w.i32(lo)
      w.i32(hi)
    }
    after(w)
  })
  return { bytes: w.done(), points: whole.points, faces: nf }
}
const most = (l: Int32Array): number => { let m = -1; for (let i = 0; i < l.length; i++) if (l[i] > m) m = l[i]; return m }
/** De cada grupo de `wide` enteros, cuál es de los distintos que hay, por orden de aparición. */
function same(l: Int32Array, wide: number): Int32Array {
  const n = l.length / wide, out = new Int32Array(n)
  let cap = 16, kinds = 0
  while (cap < n * 2) cap *= 2
  const table = new Int32Array(cap).fill(-1), first = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const o = i * wide
    let h = 0
    for (let c = 0; c < wide; c++) h = Math.imul(h ^ l[o + c], 0x9e3779b1) ^ (h >>> 13)
    h = (h ^ (h >>> 15)) & (cap - 1)
    for (let u = table[h]; u >= 0; u = table[h]) { const q = first[u] * wide; let c = 0; while (c < wide && l[q + c] === l[o + c]) c++; if (c === wide) break; h = (h + 1) & (cap - 1) }
    if (table[h] < 0) { table[h] = kinds; first[kinds++] = i }
    out[i] = table[h]
  }
  return out
}

/** Una lista en enteros, y lo que hace falta escribir detrás para deshacerlo. */
function quantized({ data, wide, kind, bits: b }: Stream): { ints: Int32Array; parts: number; after: (w: Writer) => void } {
  if (b === null) return { ints: Int32Array.from(data), parts: wide, after: () => {} }
  if (kind === "normal") {
    const n = data.length / 3, out = new Int32Array(n * 2), top = 2 ** b - 1
    for (let i = 0; i < n; i++) { const [s, t] = folded(data[i * 3], data[i * 3 + 1], data[i * 3 + 2], top); out[i * 2] = s; out[i * 2 + 1] = t }
    return { ints: out, parts: 2, after: (w) => w.u8(b) }
  }
  const lo = new Array<number>(wide).fill(Infinity), hi = new Array<number>(wide).fill(-Infinity), out = new Int32Array(data.length)
  for (let i = 0; i < data.length; i++) { const c = i % wide; if (data[i] < lo[c]) lo[c] = data[i]; if (data[i] > hi[c]) hi[c] = data[i] }
  // El tamaño, como lo leerá quien lo abra
  const low = lo.map(Math.fround), span = Math.fround(Math.max(1e-30, ...lo.map((v, c) => hi[c] - v)) * (1 + 1e-7)), k = (2 ** b - 1) / span
  for (let i = 0; i < data.length; i++) out[i] = Math.max(0, Math.min(2 ** b - 1, Math.round((data[i] - low[i % wide]) * k)))
  return { ints: out, parts: wide, after: (w) => { low.forEach((v) => w.f32(v)); w.f32(span); w.u8(b) } }
}
/** Una dirección en el cuadrado de las normales. */
function folded(x: number, y: number, z: number, top: number): [number, number] {
  const half = (top - 1) / 2, max = top - 1, sum = Math.abs(x) + Math.abs(y) + Math.abs(z)
  let a = half, b = 0, c = 0
  if (sum > 0) { a = Math.round((x / sum) * half); b = Math.round((y / sum) * half); if (Math.abs(a) + Math.abs(b) > half) b = Math.sign(b) * (half - Math.abs(a)); c = (z < 0 ? -1 : 1) * (half - Math.abs(a) - Math.abs(b)) }
  let s: number, t: number
  if (a >= 0) { s = b + half; t = c + half }
  else { s = b < 0 ? Math.abs(c) : max - Math.abs(c); t = c < 0 ? Math.abs(b) : max - Math.abs(b) }
  if ((s === 0 && t === 0) || (s === 0 && t === max) || (s === max && t === 0)) return [max, max]
  if (s === 0 && t > half) t = half - (t - half)
  else if (s === max && t < half) t = half + (half - t)
  else if (t === max && s < half) s = half + (half - s)
  else if (t === 0 && s > half) s = half - (s - half)
  return [s, t]
}
function unfolded(s: number, t: number, top: number): [number, number, number] {
  let y = (s * 2) / (top - 1) - 1, z = (t * 2) / (top - 1) - 1
  const x = 1 - Math.abs(y) - Math.abs(z), q = Math.max(-x, 0)
  y += y < 0 ? q : -q
  z += z < 0 ? q : -q
  return [x, y, z]
}
/** Lo que se aparta una normal de la adivinada, girado al mismo rincón que al leerla. */
function missed(top: number, G: Int32Array): (D: Int32Array, o: number, out: Int32Array) => void {
  const half = (top - 1) / 2, sign = (a: number, b: number): [number, number] => (a >= 0 && b >= 0 ? [1, 1] : a <= 0 && b <= 0 ? [-1, -1] : [a > 0 ? 1 : -1, b > 0 ? 1 : -1])
  const invert = ([s, t]: [number, number]): [number, number] => { const [p, q] = sign(s, t), x = 2 * s - p * half, y = 2 * t - q * half; return [Math.trunc(((p * q >= 0 ? -y : y) + p * half) / 2), Math.trunc(((p * q >= 0 ? -x : x) + q * half) / 2)] }
  const turn = ([s, t]: [number, number], k: number): [number, number] => (k === 1 ? [t, -s] : k === 2 ? [-s, -t] : k === 3 ? [-t, s] : [s, t])
  return (D, o, out) => {
    let a: [number, number] = [D[o] - half, D[o + 1] - half], g: [number, number] = [G[0] - half, G[1] - half]
    if (Math.abs(g[0]) + Math.abs(g[1]) > half) { a = invert(a); g = invert(g) }
    const [s, t] = g, home = (s === 0 && t === 0) || (s < 0 && t <= 0), k = home ? 0 : s === 0 ? (t > 0 ? 3 : 1) : s > 0 ? (t >= 0 ? 2 : 1) : t <= 0 ? 0 : 3
    a = turn(a, k)
    g = turn(g, k)
    for (let c = 0; c < 2; c++) { const d = a[c] - g[c]; out[o + c] = d < 0 ? d + top : d }
  }
}
