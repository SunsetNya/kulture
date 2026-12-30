// OpenVDB (.vdb): el formato en que se pasan humos, fuegos y nubes de un programa a otro. Es un árbol de tres pisos con la rejilla partida en cubos de 8, y dentro de
// cada cubo solo lo que hay. Aquí se lee y se escribe sin la biblioteca de C++: lo comprimido, en zlib o en Blosc con LZ4, que es lo que usan todos.

import { deflateSync, inflateSync, zstdDecompressSync } from "../core/zip.ts"
import { type Mat4, type Vec3, m4 } from "../math/vec.ts"

/** Una rejilla de números. `lo`: la casilla en la que empieza lo que hay; `n`, cuántas en cada eje; `data`, con z más deprisa (como en el archivo). `matrix`: de casillas a metros. */
export type VdbGrid = { name: string; kind: string; background: number; lo: Vec3; n: Vec3; data: Float32Array; matrix: Mat4 }
const MAGIC = 0x56444220, ZIP = 1, ACTIVE = 2, BLOSC = 4, MOST = 4e8

/** LZ4, un bloque. */
function lz4(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  let i = 0, o = 0
  while (i < src.length) {
    const token = src[i++]
    let long = token >> 4
    if (long === 15) for (let b = 255; b === 255; ) long += b = src[i++]
    if (o + long > size || i + long > src.length) throw new Error("un trozo comprimido está dañado")
    out.set(src.subarray(i, i + long), o)
    i += long
    o += long
    if (i >= src.length) break
    const back = src[i] | (src[i + 1] << 8)
    i += 2
    let run = token & 15
    if (run === 15) for (let b = 255; b === 255; ) run += b = src[i++]
    run += 4
    if (!back || back > o || o + run > size) throw new Error("un trozo comprimido está dañado")
    for (let k = 0; k < run; k++, o++) out[o] = out[o - back]
  }
  return out
}
/** Blosc: el envoltorio, con sus bloques y sus bytes barajados (los primeros de cada número juntos, luego los segundos…). */
function blosc(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), flags = b[2], wide = b[3] || 1, total = v.getUint32(4, true), block = v.getUint32(8, true), out = new Uint8Array(total)
  if (flags & 2) { out.set(b.subarray(16, 16 + total)); return out }
  const how = flags >> 5, blocks = Math.ceil(total / block)
  if (flags & 4 || ![1, 3, 4].includes(how)) throw new Error("está comprimido de una manera que no sé abrir (Blosc)")
  for (let k = 0; k < blocks; k++) {
    const long = Math.min(block, total - k * block), whole = long === block, parts = !(flags & 16) && wide <= 16 && block / wide >= 128 && whole ? wide : 1, each = long / parts, raw = new Uint8Array(long)
    let at = v.getInt32(16 + 4 * k, true)
    for (let p = 0; p < parts; p++) {
      const n = v.getInt32(at, true), src = b.subarray(at + 4, at + 4 + n)
      raw.set(n === each ? src : how === 1 ? lz4(src, each) : how === 3 ? inflateSync(src) : zstdDecompressSync(src), p * each)
      at += 4 + n
    }
    if (!(flags & 1) || wide === 1) out.set(raw, k * block)
    else { const n = Math.floor(long / wide), rest = n * wide; for (let j = 0; j < wide; j++) for (let i = 0; i < n; i++) out[k * block + i * wide + j] = raw[j * n + i]; for (let i = rest; i < long; i++) out[k * block + i] = raw[i] }
  }
  return out
}
const half = (h: number): number => { const e = (h >> 10) & 31, f = h & 1023, s = h & 0x8000 ? -1 : 1; return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15) }
const bitsOn = (m: Uint8Array): number => { let n = 0; for (let b of m) for (; b; b &= b - 1) n++; return n }

export function readVDB(file: Uint8Array, want: (name: string) => boolean = () => true): VdbGrid[] {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let at = 0
  const need = (n: number): void => { if (n < 0 || at + n > file.length) throw new Error("está cortado o dañado") }
  const u8 = (): number => { need(1); return file[at++] }, i32 = (): number => { need(4); at += 4; return v.getInt32(at - 4, true) }, u32 = (): number => { need(4); at += 4; return v.getUint32(at - 4, true) }, i64 = (): number => { need(8); at += 8; return Number(v.getBigInt64(at - 8, true)) }, f64 = (): number => { need(8); at += 8; return v.getFloat64(at - 8, true) }
  const take = (n: number): Uint8Array => { need(n); at += n; return file.subarray(at - n, at) }, word = (): string => { const n = u32(); if (n > 1e6) throw new Error("está dañado"); return Buffer.from(take(n)).toString("utf8") }
  const facts = (): Map<string, unknown> => { const out = new Map<string, unknown>(), n = u32(); if (n > 1e5) throw new Error("está dañado"); for (let i = 0; i < n; i++) { const name = word(), type = word(), b = take(u32()), d = new DataView(b.buffer, b.byteOffset, b.byteLength); out.set(name, type === "string" ? Buffer.from(b).toString("utf8") : type === "bool" ? b[0] !== 0 : type === "int32" ? d.getInt32(0, true) : type === "float" ? d.getFloat32(0, true) : null) } return out }
  if (file.length < 60 || u32() !== MAGIC) throw new Error("no es un archivo OpenVDB")
  at = 8
  const version = u32()
  if (version < 222) throw new Error(`es de una versión muy antigua (${version})`)
  at += 8
  const offsets = u8()
  at += 36
  facts()
  const out: VdbGrid[] = [], grids = u32()
  if (!offsets) throw new Error("no dice dónde empieza cada rejilla")
  for (let g = 0; g < grids; g++) {
    // Las que se llaman igual llevan un número detrás
    const name = word().split("\x1e")[0], type = word()
    word()
    const start = i64(), leaves = i64(), end = i64(), small = type.endsWith("_HalfFloat"), next = (): void => void (at = end)
    if (!/^Tree_float_5_4_3/.test(type) || !want(name)) { next(); continue }
    at = start
    const packed = u32(), about = facts(), map = word(), D = (n: number): number[] => Array.from({ length: n }, f64)
    let matrix: Mat4
    if (map === "UniformScaleMap" || map === "ScaleMap") { const s = D(15); matrix = m4.scaling([s[0], s[1], s[2]]) } else if (map === "UniformScaleTranslateMap" || map === "ScaleTranslateMap") { const s = D(18); matrix = m4.mul(m4.translation([s[0], s[1], s[2]]), m4.scaling([s[3], s[4], s[5]])) } else if (map === "TranslationMap") matrix = m4.translation(D(3) as unknown as Vec3)
    else if (map === "AffineMap" || map === "UnitaryMap") matrix = D(16) as unknown as Mat4
    else throw new Error(`lleva una rejilla deformada ("${map}")`)
    if (i32() !== 1) throw new Error("está dañado")
    const f32 = (): number => { need(4); at += 4; return v.getFloat32(at - 4, true) }, background = f32()
    /** Una tira de números, como la guarda: solo los que cuentan, y los demás con uno o dos valores de relleno. */
    const values = (count: number, mask: Uint8Array): Float32Array => {
      const how = u8(), one = (): number => (small ? half((at += 2, v.getUint16(at - 2, true))) : f32())
      let off0 = how === 0 ? background : -background, off1 = background
      if (how === 2 || how === 4 || how === 5) off0 = one()
      if (how === 5) off1 = one()
      const pick = how >= 3 && how <= 5 ? take(count / 8) : null, some = packed & ACTIVE && how !== 6 ? bitsOn(mask) : count, bytes = some * (small ? 2 : 4)
      let raw: Uint8Array
      // Los de medio tamaño, si no hay ninguno, ni lo dicen
      if (small && !some) raw = new Uint8Array(0)
      else if (packed & (ZIP | BLOSC)) { const n = i64(); raw = n <= 0 ? take(-n) : packed & BLOSC ? blosc(take(n)) : new Uint8Array(inflateSync(take(n))) } else raw = take(bytes)
      if (raw.length < bytes) throw new Error("está dañado")
      const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), get = (i: number): number => (small ? half(d.getUint16(2 * i, true)) : d.getFloat32(4 * i, true)), list = new Float32Array(count)
      if (some === count) for (let i = 0; i < count; i++) list[i] = get(i)
      else for (let i = 0, k = 0; i < count; i++) list[i] = mask[i >> 3] & (1 << (i & 7)) ? get(k++) : pick && pick[i >> 3] & (1 << (i & 7)) ? off1 : off0
      return list
    }
    type Leaf = { x: number; y: number; z: number; mask: Uint8Array; data: Float32Array }
    /** Los cubos enteros con el mismo valor, y las hojas. */
    const solid: { x: number; y: number; z: number; side: number; value: number }[] = [], blocks: Leaf[] = []
    const inner = (x: number, y: number, z: number, log: number, below: number): void => {
      const count = 1 << (3 * log), kids = take(count / 8), on = take(count / 8), list = values(count, on), side = 1 << below, each = (i: number): Vec3 => [x + (i >> (2 * log)) * side, y + ((i >> log) & ((1 << log) - 1)) * side, z + (i & ((1 << log) - 1)) * side]
      for (let i = 0; i < count; i++) if (!(kids[i >> 3] & (1 << (i & 7))) && on[i >> 3] & (1 << (i & 7))) { const [a, b, c] = each(i); solid.push({ x: a, y: b, z: c, side, value: list[i] }) }
      for (let i = 0; i < count; i++) if (kids[i >> 3] & (1 << (i & 7))) { const [a, b, c] = each(i); if (below === 3) blocks.push({ x: a, y: b, z: c, mask: take(64), data: new Float32Array(0) }); else inner(a, b, c, 4, 3) }
    }
    const tiles = u32(), roots = u32()
    for (let i = 0; i < tiles; i++) { const [x, y, z] = [i32(), i32(), i32()], value = f32(); if (u8()) solid.push({ x, y, z, side: 4096, value }) }
    for (let i = 0; i < roots; i++) { const [x, y, z] = [i32(), i32(), i32()]; inner(x, y, z, 5, 7) }
    at = leaves
    for (const b of blocks) { b.mask = take(64); b.data = values(512, b.mask) }
    // Todo junto, en una rejilla entera de lo que ocupa
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity], grow = (p: readonly number[], q: readonly number[]): void => { for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], p[c])), (hi[c] = Math.max(hi[c], q[c])) }
    for (const s of solid) grow([s.x, s.y, s.z], [s.x + s.side, s.y + s.side, s.z + s.side])
    for (const b of blocks) for (let i = 0; i < 512; i++) if (b.mask[i >> 3] & (1 << (i & 7))) { const p = [b.x + (i >> 6), b.y + ((i >> 3) & 7), b.z + (i & 7)]; grow(p, [p[0] + 1, p[1] + 1, p[2] + 1]) }
    next()
    if (!(hi[0] > lo[0])) { out.push({ name, kind: String(about.get("class") ?? ""), background, lo: [0, 0, 0], n: [0, 0, 0], data: new Float32Array(0), matrix }); continue }
    const n: Vec3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
    if (n[0] * n[1] * n[2] > MOST) throw new Error(`"${name}" ocupa ${Math.round((n[0] * n[1] * n[2]) / 1e6)} millones de casillas`)
    const data = new Float32Array(n[0] * n[1] * n[2]).fill(background)
    for (const s of solid) for (let x = s.x - lo[0]; x < s.x - lo[0] + s.side; x++) for (let y = s.y - lo[1]; y < s.y - lo[1] + s.side; y++) data.fill(s.value, (x * n[1] + y) * n[2] + s.z - lo[2], (x * n[1] + y) * n[2] + s.z - lo[2] + s.side)
    for (const b of blocks) for (let i = 0; i < 512; i++) { const x = b.x + (i >> 6) - lo[0], y = b.y + ((i >> 3) & 7) - lo[1], z = b.z + (i & 7) - lo[2]; if (x >= 0 && y >= 0 && z >= 0 && x < n[0] && y < n[1] && z < n[2]) data[(x * n[1] + y) * n[2] + z] = b.data[i] }
    out.push({ name, kind: String(about.get("class") ?? ""), background, lo, n, data, matrix })
  }
  return out
}

/** Escribe unas rejillas: lo que vale 0 no ocupa. */
export function writeVDB(grids: readonly VdbGrid[], notes: Readonly<Record<string, string>> = {}): Buffer {
  const parts: Buffer[] = []
  let long = 0
  const put = (b: Buffer | Uint8Array): void => { parts.push(Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength)); long += b.length }, num = (n: number, how: "u8" | "i32" | "i64" | "f32" | "f64"): Buffer => { const b = Buffer.alloc(how === "u8" ? 1 : how === "i32" || how === "f32" ? 4 : 8); how === "u8" ? b.writeUInt8(n) : how === "i32" ? b.writeInt32LE(n) : how === "f32" ? b.writeFloatLE(n) : how === "f64" ? b.writeDoubleLE(n) : b.writeBigInt64LE(BigInt(n)); return b }, word = (s: string): Buffer => { const b = Buffer.from(s, "utf8"); return Buffer.concat([num(b.length, "i32"), b]) }
  const facts = (list: readonly (readonly [string, string, Buffer])[]): Buffer => Buffer.concat([num(list.length, "i32"), ...list.flatMap(([name, type, b]) => [word(name), word(type), num(b.length, "i32"), b])]), told = (s: string): Buffer => Buffer.from(s, "utf8")
  put(num(MAGIC, "i64")), put(num(224, "i32")), put(num(10, "i32")), put(num(0, "i32")), put(num(1, "u8")), put(told("4b554c54-5552-4500-8000-000000000000")), put(facts(Object.entries({ creator: "Kulture", ...notes }).map(([k, x]) => [k, "string", told(x)] as const))), put(num(grids.length, "i32"))
  for (const { name, kind, lo, n, data, matrix: M } of grids) {
    // Los cubos de 8 que llevan algo, dentro de los de 128 y los de 4096
    const at = (x: number, y: number, z: number): number => (x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2] ? 0 : data[(x * n[1] + y) * n[2] + z]), down = (x: number, s: number): number => Math.floor(x / s) * s
    const tree = new Map<string, { at: Vec3; kids: Map<number, { kids: Map<number, { mask: Uint8Array; data: Buffer }> }> }>()
    let active = 0
    for (let X = down(lo[0], 8); X < lo[0] + n[0]; X += 8) for (let Y = down(lo[1], 8); Y < lo[1] + n[1]; Y += 8) for (let Z = down(lo[2], 8); Z < lo[2] + n[2]; Z += 8) {
      const mask = new Uint8Array(64), own: number[] = []
      for (let i = 0; i < 512; i++) { const q = at(X + (i >> 6) - lo[0], Y + ((i >> 3) & 7) - lo[1], Z + (i & 7) - lo[2]); if (q) (mask[i >> 3] |= 1 << (i & 7)), own.push(q) }
      if (!own.length) continue
      active += own.length
      const root = [down(X, 4096), down(Y, 4096), down(Z, 4096)] as Vec3, key = root.join(), a = ((X - root[0]) >> 7 << 10) | ((Y - root[1]) >> 7 << 5) | ((Z - root[2]) >> 7), b = (((X >> 3) & 15) << 8) | (((Y >> 3) & 15) << 4) | ((Z >> 3) & 15)
      let r = tree.get(key)
      if (!r) tree.set(key, (r = { at: root, kids: new Map() }))
      let m = r.kids.get(a)
      if (!m) r.kids.set(a, (m = { kids: new Map() }))
      m.kids.set(b, { mask, data: Buffer.from(Float32Array.from(own).buffer) })
    }
    const sorted = <T>(m: Map<number, T>): [number, T][] => [...m].sort((x, y) => x[0] - y[0]), maskOf = (m: Map<number, unknown>, count: number): Uint8Array => { const b = new Uint8Array(count / 8); for (const i of m.keys()) b[i >> 3] |= 1 << (i & 7); return b }, zipped = (raw: Buffer): Buffer => { const z = deflateSync(raw); return z.length < raw.length ? Buffer.concat([num(z.length, "i64"), z]) : Buffer.concat([num(-raw.length, "i64"), raw]) }
    // Sin nada activo en el medio del árbol: todo lo demás es el fondo
    const none = (count: number): Buffer => Buffer.concat([Buffer.alloc(count / 8), num(0, "u8"), num(0, "i64")]), roots = [...tree.values()].sort((p, q) => p.at[0] - q.at[0] || p.at[1] - q.at[1] || p.at[2] - q.at[2]), flat = [0, 5, 10].every((i) => M[i] > 0) && [1, 2, 4, 6, 8, 9].every((i) => Math.abs(M[i]) < 1e-12), s = [M[0], M[5], M[10]]
    const even = flat && Math.abs(s[0] - s[1]) < 1e-12 && Math.abs(s[0] - s[2]) < 1e-12, map = flat ? [word(even ? "UniformScaleTranslateMap" : "ScaleTranslateMap"), ...[M[12], M[13], M[14], ...s, ...s, ...s.map((x) => 1 / x), ...s.map((x) => 1 / (x * x)), ...s.map((x) => 0.5 / x)].map((x) => num(x, "f64"))] : [word("AffineMap"), ...Array.from(M, (x) => num(x, "f64"))]
    const box = (p: readonly number[]): Buffer => Buffer.concat(p.map((x) => num(x, "i32")))
    const head = Buffer.concat([num(ZIP | ACTIVE, "i32"), facts([["class", "string", told(kind || "fog volume")], ["file_bbox_max", "vec3i", box([lo[0] + n[0] - 1, lo[1] + n[1] - 1, lo[2] + n[2] - 1])], ["file_bbox_min", "vec3i", box(lo)], ["file_voxel_count", "int64", num(active, "i64")], ["name", "string", told(name)]]), ...map, num(1, "i32"), num(0, "f32"), num(0, "i32"), num(roots.length, "i32"),
      ...roots.flatMap((r) => [box(r.at), Buffer.from(maskOf(r.kids, 32768)), none(32768), ...sorted(r.kids).flatMap(([, m]) => [Buffer.from(maskOf(m.kids, 4096)), none(4096), ...sorted(m.kids).map(([, l]) => Buffer.from(l.mask))])])])
    const body = Buffer.concat(roots.flatMap((r) => sorted(r.kids).flatMap(([, m]) => sorted(m.kids).flatMap(([, l]) => [Buffer.from(l.mask), num(0, "u8"), zipped(l.data)]))))
    put(word(name)), put(word("Tree_float_5_4_3")), put(word(""))
    const start = long + 24
    put(num(start, "i64")), put(num(start + head.length, "i64")), put(num(start + head.length + body.length, "i64")), put(head), put(body)
  }
  return Buffer.concat(parts)
}
