// DWA, la compresión con pérdida de los EXR (la que usan los estudios para el día a día): el color va como en un JPEG, pero en mitades y con la luz entera; la
// opacidad y lo que no es color, sin perder nada. Para leer los de fuera y para guardar archivos muy pequeños.

import { deflateSync, inflateSync } from "../core/zip.ts"
import { pack, unpack } from "./exr-piz.ts"

const HALF = 1
/** Cómo va cada canal: lo que no se conoce, solo comprimido; el color, con pérdida; la opacidad, por repeticiones. */
const UNKNOWN = 0, LOSSY = 1, RUNS = 2
type Rule = { suffix: string; scheme: number; type: number; csc: number; loose: boolean }
const RULES: readonly Rule[] = [
  ...["R", "G", "B"].flatMap((suffix, csc) => [1, 2].map((type) => ({ suffix, scheme: LOSSY, type, csc, loose: false }))),
  ...["Y", "BY", "RY"].flatMap((suffix) => [1, 2].map((type) => ({ suffix, scheme: LOSSY, type, csc: -1, loose: false }))),
  ...[0, 1, 2].map((type) => ({ suffix: "A", scheme: RUNS, type, csc: -1, loose: false })),
]
type Kind = { scheme: number; csc: number }
const kindsOf = (names: readonly string[], types: readonly number[], rules: readonly Rule[]): Kind[] => names.map((n, i) => {
  const last = n.slice(n.lastIndexOf(".") + 1), r = rules.find((r) => r.type === types[i] && (r.loose ? r.suffix.toLowerCase() === last.toLowerCase() : r.suffix === last))
  return r ? { scheme: r.scheme, csc: r.csc } : { scheme: UNKNOWN, csc: -1 }
})
/** Los canales con pérdida, por grupos: rojo, verde y azul de la misma capa van juntos, como luz y dos diferencias; los demás, solos. */
function groupsOf(names: readonly string[], kinds: readonly Kind[]): number[][] {
  const sets = new Map<string, number[]>(), used = new Set<number>(), out: number[][] = []
  names.forEach((n, i) => {
    if (kinds[i].scheme !== LOSSY || kinds[i].csc < 0) return
    const at = n.lastIndexOf("."), key = at < 0 ? "" : n.slice(0, at), s = sets.get(key) ?? [-1, -1, -1]
    s[kinds[i].csc] = i
    sets.set(key, s)
  })
  for (const s of [...sets].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, s]) => s)) if (s.every((i) => i >= 0)) (out.push(s), s.forEach((i) => used.add(i)))
  names.forEach((_, i) => { if (kinds[i].scheme === LOSSY && !used.has(i)) out.push([i]) })
  return out
}

const ZIGZAG = Uint8Array.from([0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63])
const COS = Float64Array.from({ length: 64 }, (_, i) => Math.cos(((2 * (i >> 3) + 1) * (i & 7) * Math.PI) / 16) * (i & 7 ? 0.5 : Math.SQRT1_2 / 2))
const T = new Float64Array(64)
/** De frecuencias a puntos, y al revés: `COS` por filas es un punto y por columnas, una frecuencia. */
function inverse(d: Float64Array): void {
  for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += COS[x * 8 + u] * d[v * 8 + u]; T[v * 8 + x] = s }
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) { let s = 0; for (let v = 0; v < 8; v++) s += COS[y * 8 + v] * T[v * 8 + x]; d[y * 8 + x] = s }
}
function forward(d: Float64Array): void {
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += COS[x * 8 + u] * d[y * 8 + x]; T[y * 8 + u] = s }
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let s = 0; for (let y = 0; y < 8; y++) s += COS[y * 8 + v] * T[y * 8 + u]; d[v * 8 + u] = s }
}
const h16 = new Float16Array(1), b16 = new Uint16Array(h16.buffer), toBits = (v: number): number => ((h16[0] = v), b16[0]), toReal = (b: number): number => ((b16[0] = b), h16[0])
/** La luz va como la ve el ojo: hasta el blanco, una potencia; por encima, un logaritmo. */
const BASE = Math.exp(2.2), linear = (x: number): number => { const a = Math.abs(x), v = a <= 1 ? a ** 2.2 : BASE ** (a - 1); return x < 0 ? -v : v }, eye = (x: number): number => { const a = Math.abs(x), v = a <= 1 ? a ** (1 / 2.2) : Math.log(a) / 2.2 + 1; return x < 0 ? -v : v }

/** Separa y diferencia los bytes, como en un EXR con ZIP. */
function mixed(b: Uint8Array): Uint8Array {
  const n = b.length, t = new Uint8Array(n), half = (n + 1) >> 1
  for (let i = 0; i < n; i++) t[i & 1 ? half + (i >> 1) : i >> 1] = b[i]
  for (let i = n - 1; i > 0; i--) t[i] = t[i] - t[i - 1] + 128
  return t
}
function unmixed(t: Uint8Array): Uint8Array {
  const n = t.length, b = new Uint8Array(n), half = (n + 1) >> 1
  for (let i = 1; i < n; i++) t[i] = t[i] + t[i - 1] - 128
  for (let i = 0; i < n; i++) b[i] = t[i & 1 ? half + (i >> 1) : i >> 1]
  return b
}

const HEAD = 88
/** Abre un bloque. Devuelve sus bytes como si no se hubiera comprimido: línea a línea y, en cada una, canal a canal. null: está dañado. */
export function undwa(b: Uint8Array, names: readonly string[], types: readonly number[], plain: readonly boolean[], width: number, rows: number, size: number, unrun: (b: Uint8Array, n: number) => Uint8Array | null): Uint8Array | null {
  if (b.length < HEAD) return null
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), n = Array.from({ length: 11 }, (_, i) => Number(d.getBigUint64(i * 8, true))), [version, unkRaw, unkSize, acSize, dcSize, runSize, runMid, runRaw, acCount, dcCount, acHow] = n
  let at = HEAD, rules = RULES
  if (version < 2) return null
  // Los archivos traen sus propias reglas
  const end = at + d.getUint16(at, true), own: Rule[] = []
  at += 2
  while (at < end) {
    let to = at
    while (b[to]) to++
    const suffix = String.fromCharCode(...b.subarray(at, to)), how = b[to + 1]
    own.push({ suffix, csc: (how >> 4) - 1, scheme: (how >> 2) & 3, loose: (how & 1) > 0, type: b[to + 2] })
    at = to + 3
  }
  rules = own
  at = end
  const part = (n: number): Uint8Array => { if (at + n > b.length) throw new Error("cortado"); const p = b.subarray(at, at + n); at += n; return p }
  const unknown = unkSize ? inflateSync(part(unkSize)) : new Uint8Array(0)
  if (unknown.length !== unkRaw) return null
  const ac = new Uint16Array(acCount), acBytes = part(acSize)
  if (acSize) {
    if (acHow === 0) { if (!unpack(acBytes, 0, acSize, ac, acCount)) return null }
    else { const raw = inflateSync(acBytes); if (raw.length !== acCount * 2) return null; ac.set(new Uint16Array(Uint8Array.from(raw).buffer)) }
  }
  const dc = new Uint16Array(dcCount)
  if (dcSize) { const raw = unmixed(new Uint8Array(inflateSync(part(dcSize)))); if (raw.length !== dcCount * 2) return null; dc.set(new Uint16Array(raw.buffer)) }
  let loose = new Uint8Array(0)
  if (runSize) { const mid = inflateSync(part(runSize)), raw = mid.length === runMid ? unrun(mid, runRaw) : null; if (!raw) return null; loose = raw as Uint8Array<ArrayBuffer> }
  // Dónde cae cada canal en una línea
  const kinds = kindsOf(names, types, rules), wide = types.map((t) => width * (t === HALF ? 2 : 4)), line = wide.reduce((s, w) => s + w, 0), from = wide.map((_, i) => wide.slice(0, i).reduce((s, w) => s + w, 0)), out = new Uint8Array(size), view = new DataView(out.buffer)
  if (line * rows !== size) return null
  let u = 0, r = 0
  kinds.forEach(({ scheme }, c) => {
    if (scheme === UNKNOWN) for (let y = 0; y < rows; y++) { out.set(unknown.subarray(u, u + wide[c]), y * line + from[c]); u += wide[c] }
    else if (scheme === RUNS) {
      // Cada byte de los números, todos seguidos
      const k = types[c] === HALF ? 2 : 4, plane = width * rows
      for (let j = 0; j < k; j++) for (let y = 0, i = r + j * plane; y < rows; y++) for (let x = 0, o = y * line + from[c] + j; x < width; x++, o += k) out[o] = loose[i++]
      r += k * plane
    }
  })
  const cols = Math.ceil(width / 8), tall = Math.ceil(rows / 8), block = [new Float64Array(64), new Float64Array(64), new Float64Array(64)]
  let a = 0, dcAt = 0
  for (const g of groupsOf(names, kinds)) {
    for (let by = 0; by < tall; by++) for (let bx = 0; bx < cols; bx++) {
      for (let c = 0; c < g.length; c++) {
        const B = block[c]
        B.fill(0)
        B[0] = toReal(dc[dcAt + c * cols * tall + by * cols + bx])
        for (let k = 1; k < 64; ) {
          if (a >= acCount) return null
          const v = ac[a++]
          if ((v & 0xff00) === 0xff00) k = v & 255 ? k + (v & 255) : 64
          else B[ZIGZAG[k++]] = toReal(v)
        }
        inverse(B)
      }
      if (g.length === 3) for (let i = 0; i < 64; i++) { const [Y, U, V] = [block[0][i], block[1][i], block[2][i]]; block[0][i] = Y + 1.5747 * V; block[1][i] = Y - 0.1873 * U - 0.4682 * V; block[2][i] = Y + 1.8556 * U }
      for (let c = 0; c < g.length; c++) {
        const ch = g[c], B = block[c]
        for (let y = 0; y < 8 && by * 8 + y < rows; y++) for (let x = 0; x < 8 && bx * 8 + x < width; x++) {
          const v = toReal(toBits(B[y * 8 + x])), l = plain[ch] ? v : linear(v), o = (by * 8 + y) * line + from[ch] + (bx * 8 + x) * (types[ch] === HALF ? 2 : 4)
          if (types[ch] === HALF) view.setUint16(o, toBits(Math.max(-65504, Math.min(65504, l))), true)
          else view.setFloat32(o, l, true)
        }
      }
    }
    dcAt += g.length * cols * tall
  }
  return out
}

const LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99]
const TINT = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)] as number[]
/** La mitad más sencilla (la que menos cuesta decir) que no se aparta más de `slack`. */
function simple(v: number, slack: number): number {
  if (Math.abs(v) <= slack) return 0
  const bits = toBits(v), sign = bits & 0x8000, m = bits & 0x7fff
  for (let k = 10; k > 0; k--) {
    const low = (m >> k) << k, high = low + (1 << k)
    // De las dos con esos bits a cero, la más cercana
    const near = m - low < high - m ? low : high
    if (near < 0x7c00 && Math.abs(toReal(sign | near) - v) <= slack) return sign | near
  }
  return bits
}
/** Aprieta un bloque. `raw`: sus bytes sin comprimir. `level`: cuánto se pierde; 45, lo corriente, no se nota. */
export function dwa(raw: Uint8Array, names: readonly string[], types: readonly number[], width: number, rows: number, level: number, runs: (b: Uint8Array, n: number) => Uint8Array): Uint8Array {
  const kinds = kindsOf(names, types, RULES), wide = types.map((t) => width * (t === HALF ? 2 : 4)), line = wide.reduce((s, w) => s + w, 0), from = wide.map((_, i) => wide.slice(0, i).reduce((s, w) => s + w, 0)), view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const count = (s: number): number => kinds.reduce((n, k, i) => n + (k.scheme === s ? wide[i] * rows : 0), 0), unknown = new Uint8Array(count(UNKNOWN)), loose = new Uint8Array(count(RUNS))
  let u = 0, r = 0
  kinds.forEach(({ scheme }, c) => {
    if (scheme === UNKNOWN) for (let y = 0; y < rows; y++) { unknown.set(raw.subarray(y * line + from[c], y * line + from[c] + wide[c]), u); u += wide[c] }
    else if (scheme === RUNS) {
      const k = types[c] === HALF ? 2 : 4
      for (let j = 0; j < k; j++) for (let y = 0; y < rows; y++) for (let x = 0, o = y * line + from[c] + j; x < width; x++, o += k) loose[r++] = raw[o]
    }
  })
  const groups = groupsOf(names, kinds), cols = Math.ceil(width / 8), tall = Math.ceil(rows / 8), all = groups.reduce((n, g) => n + g.length, 0) * cols * tall, dc = new Uint16Array(all), ac = new Uint16Array(all * 64), block = [new Float64Array(64), new Float64Array(64), new Float64Array(64)], slack = [LUMA.map((v) => ((level / 1e5) * v) / 10), TINT.map((v) => ((level / 1e5) * v) / 17)]
  let a = 0, dcAt = 0
  for (const g of groups) {
    for (let by = 0; by < tall; by++) for (let bx = 0; bx < cols; bx++) {
      for (let c = 0; c < g.length; c++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const o = Math.min(rows - 1, by * 8 + y) * line + from[g[c]] + Math.min(width - 1, bx * 8 + x) * (types[g[c]] === HALF ? 2 : 4), v = types[g[c]] === HALF ? toReal(view.getUint16(o, true)) : view.getFloat32(o, true)
        block[c][y * 8 + x] = Number.isFinite(v) ? eye(v) : 0
      }
      if (g.length === 3) for (let i = 0; i < 64; i++) { const [R, G, B] = [block[0][i], block[1][i], block[2][i]]; block[0][i] = 0.2126 * R + 0.7152 * G + 0.0722 * B; block[1][i] = -0.1146 * R - 0.3854 * G + 0.5 * B; block[2][i] = 0.5 * R - 0.4542 * G - 0.0458 * B }
      for (let c = 0; c < g.length; c++) {
        const B = block[c], loss = slack[g.length === 3 && c ? 1 : 0]
        forward(B)
        dc[dcAt + c * cols * tall + by * cols + bx] = simple(B[0], loss[0])
        for (let k = 1, zeros = 0; k < 64; k++) {
          const v = simple(B[ZIGZAG[k]], loss[ZIGZAG[k]])
          if (!(v & 0x7fff)) { zeros++; if (k === 63) ac[a++] = 0xff00; continue }
          if (zeros) (ac[a++] = 0xff00 | zeros), (zeros = 0)
          ac[a++] = v
        }
      }
    }
    dcAt += g.length * cols * tall
  }
  const huff = new Uint8Array(a * 3 + 200000), acSize = a ? pack(ac, a, huff, 0) : 0, dcBytes = all ? deflateSync(mixed(new Uint8Array(dc.buffer)), { level: 4 }) : new Uint8Array(0), unkBytes = unknown.length ? deflateSync(unknown, { level: 4 }) : new Uint8Array(0), mid = loose.length ? runs(loose, loose.length) : loose, runBytes = loose.length ? deflateSync(mid, { level: 4 }) : loose
  const rules = Buffer.concat(RULES.map((r) => Buffer.concat([Buffer.from(`${r.suffix}\0`, "latin1"), Buffer.from([((r.csc + 1) << 4) | (r.scheme << 2) | (r.loose ? 1 : 0), r.type])]))), head = Buffer.alloc(HEAD + 2)
  ;[2, unknown.length, unkBytes.length, acSize, dcBytes.length, runBytes.length, mid.length, loose.length, a, all, 0].forEach((v, i) => head.writeBigUInt64LE(BigInt(v), i * 8))
  head.writeUInt16LE(rules.length + 2, HEAD)
  return Buffer.concat([head, rules, unkBytes, huff.subarray(0, acSize), dcBytes, runBytes])
}
