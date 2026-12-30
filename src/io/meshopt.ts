// La compresión «meshopt» de los glTF (EXT_meshopt_compression, KHR_meshopt_compression): abrirla, y hacerla con la versión 0, que leen todos.
// Los números van por columnas de bytes: de cada byte de un vértice se guarda cuánto cambia respecto al del anterior, en grupos de dieciséis con los bits que hagan falta.

import { KultureError } from "../core/errors.ts"

export type Packed = { count: number; stride: number; mode: "ATTRIBUTES" | "TRIANGLES" | "INDICES"; filter?: "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL" | "COLOR" }

const broken = (): never => { throw new KultureError("bad_file", "Los datos comprimidos con meshopt están cortados o estropeados.", { hint: "Vuelve a exportar el archivo desde el programa del que sale." }) }
/** Lo que tiene un vértice en cada vuelta: hasta 256, y no más de 8 kB. */
const blockOf = (stride: number): number => Math.min((8192 / stride) & ~15, 256)

export function unpacked(src: Uint8Array, { count, stride, mode, filter }: Packed): Uint8Array {
  const out = mode === "ATTRIBUTES" ? attributes(src, count, stride) : mode === "TRIANGLES" ? triangles(src, count, stride) : sequence(src, count, stride)
  if (filter && filter !== "NONE") unfiltered(out, count, stride, filter)
  return out
}

function attributes(src: Uint8Array, count: number, stride: number): Uint8Array {
  const version = src[0] & 15
  if (src[0] >> 4 !== 10 || version > 1 || stride % 4 || !(stride > 0 && stride <= 256)) broken()
  const most = blockOf(stride), tail = version ? stride + stride / 4 : stride, end = src.length - Math.max(tail, version ? 24 : 32), out = new Uint8Array(count * stride), D = new Uint8Array(most * stride)
  const last = src.slice(src.length - tail, src.length - tail + stride), channels = version ? src.subarray(src.length - tail + stride) : null
  let p = 1
  for (let from = 0; from < count; from += most) {
    const n = Math.min(most, count - from), groups = (n + 15) >> 4, header = (groups + 3) >> 2, control = p
    if (version) p += stride / 4
    for (let k = 0; k < stride; k++) {
      const at = k * most, how = version ? (src[control + (k >> 2)] >> ((k & 3) << 1)) & 3 : 0
      if (how === 2) { D.fill(0, at, at + n); continue }
      if (how === 3) { D.set(src.subarray(p, p + n), at); p += n; continue }
      const bits = p
      p += header
      for (let g = 0; g < groups; g++) {
        // Con la versión 1, los modos son 0, 1, 2, 4 bits o 1, 2, 4, 8
        const m = (src[bits + (g >> 2)] >> ((g & 3) << 1)) & 3, wide = version ? (how ? 1 << m : m ? 1 << (m - 1) : 0) : m ? 1 << m : 0
        let o = at + (g << 4)
        if (wide === 0) D.fill(0, o, o + 16)
        else if (wide === 8) for (const e = o + 16; o < e; ) D[o++] = src[p++]
        else if (wide === 4) {
          let x = p + 8
          for (let i = 0; i < 8; i++) { const b = src[p + i], hi = b >> 4, lo = b & 15; D[o++] = hi === 15 ? src[x++] : hi; D[o++] = lo === 15 ? src[x++] : lo }
          p = x
        } else if (wide === 2) {
          let x = p + 4
          for (let i = 0; i < 4; i++) { const b = src[p + i]; for (let s = 6; s >= 0; s -= 2) { const v = (b >> s) & 3; D[o++] = v === 3 ? src[x++] : v } }
          p = x
        } else {
          let x = p + 2
          for (let i = 0; i < 2; i++) { const b = src[p + i]; for (let s = 0; s < 8; s++) D[o++] = (b >> s) & 1 ? src[x++] : 0 }
          p = x
        }
      }
    }
    if (p > end) broken()
    for (let q = 0; q < stride; q += 4) {
      const how = channels ? channels[q >> 2] & 3 : 0
      if (how === 0) for (let k = q; k < q + 4; k++) {
        let v = last[k]
        for (let e = 0, i = k * most, o = from * stride + k; e < n; e++, i++, o += stride) { const d = D[i]; v = (v + (d & 1 ? ~(d >> 1) : d >> 1)) & 255; out[o] = v }
        last[k] = v
      }
      else if (how === 1) for (let k = q; k < q + 4; k += 2) {
        let v = last[k] | (last[k + 1] << 8)
        for (let e = 0, i = k * most, o = from * stride + k; e < n; e++, i++, o += stride) { const d = D[i] | (D[i + most] << 8); v = (v + (d & 1 ? ~(d >> 1) : d >> 1)) & 65535; out[o] = v & 255; out[o + 1] = v >> 8 }
        last[k] = v & 255
        last[k + 1] = v >> 8
      }
      else {
        const turn = channels![q >> 2] >> 4
        let v = last[q] | (last[q + 1] << 8) | (last[q + 2] << 16) | (last[q + 3] << 24)
        for (let e = 0, i = q * most, o = from * stride + q; e < n; e++, i++, o += stride) {
          const d = D[i] | (D[i + most] << 8) | (D[i + 2 * most] << 16) | (D[i + 3 * most] << 24)
          v ^= turn ? (d >>> turn) | (d << (32 - turn)) : d
          out[o] = v & 255; out[o + 1] = (v >> 8) & 255; out[o + 2] = (v >> 16) & 255; out[o + 3] = v >>> 24
        }
        for (let k = 0; k < 4; k++) last[q + k] = (v >>> (k * 8)) & 255
      }
    }
  }
  if (p !== end) broken()
  return out
}

function triangles(src: Uint8Array, count: number, stride: number): Uint8Array {
  const version = src[0] & 15, tris = count / 3
  if (src[0] >> 4 !== 14 || version > 1 || count % 3 || (stride !== 2 && stride !== 4)) broken()
  const out = new Uint8Array(count * stride), W = stride === 2 ? new Uint16Array(out.buffer) : new Uint32Array(out.buffer), aux = src.length - 16, E = new Uint32Array(32), V = new Uint32Array(16), seen = version ? 13 : 15
  let p = 1 + tris, e = 0, v = 0, next = 0, last = 0, o = 0
  if (p > aux) broken()
  const far = (): number => { let n = 0; for (let s = 0; s < 35; s += 7) { const b = src[p++]; n |= (b & 127) << s; if (b < 128) break } return (last = (last + ((n >>> 1) ^ -(n & 1))) >>> 0) }
  const vert = (x: number): void => { V[v] = x; v = (v + 1) & 15 }, edge = (a: number, b: number): void => { E[e * 2] = a; E[e * 2 + 1] = b; e = (e + 1) & 15 }
  for (let t = 0; t < tris; t++) {
    const code = src[1 + t], hi = code >> 4, lo = code & 15
    let a: number, b: number, c: number
    if (hi < 15) {
      const k = ((e - 1 - hi) & 15) * 2
      a = E[k]
      b = E[k + 1]
      if (lo === 0) vert((c = next++))
      else if (lo < seen) c = V[(v - 1 - lo) & 15]
      else vert((c = lo === 15 ? far() : (last = (last + (lo === 13 ? -1 : 1)) >>> 0)))
      edge(c, b)
      edge(a, c)
    } else {
      const known = lo < 14, x = known ? src[aux + lo] : src[p++], z = x >> 4, w = x & 15
      if (!known && x === 0) next = 0
      a = lo === 15 ? far() : next++
      b = z === 0 ? next++ : !known && z === 15 ? far() : V[(v - z) & 15]
      c = w === 0 ? next++ : !known && w === 15 ? far() : V[(v - w) & 15]
      vert(a)
      if (z === 0 || (!known && z === 15)) vert(b)
      if (w === 0 || (!known && w === 15)) vert(c)
      edge(b, a)
      edge(c, b)
      edge(a, c)
    }
    W[o++] = a
    W[o++] = b
    W[o++] = c
  }
  if (p !== aux) broken()
  return out
}

function sequence(src: Uint8Array, count: number, stride: number): Uint8Array {
  if (src[0] >> 4 !== 13 || (src[0] & 15) > 1 || (stride !== 2 && stride !== 4)) broken()
  const out = new Uint8Array(count * stride), W = stride === 2 ? new Uint16Array(out.buffer) : new Uint32Array(out.buffer), last = [0, 0]
  let p = 1
  for (let i = 0; i < count; i++) {
    let n = 0
    for (let s = 0; s < 35; s += 7) { const b = src[p++]; n |= (b & 127) << s; if (b < 128) break }
    const k = n & 1, d = n >>> 1
    W[i] = last[k] = (last[k] + ((d >>> 1) ^ -(d & 1))) >>> 0
  }
  if (p > src.length - 4) broken()
  return out
}

/** Deshace lo que se hizo a los números para que cupieran en menos: normales en un octaedro, giros sin su mayor número, decimales con exponente, colores en luz y tono. */
function unfiltered(b: Uint8Array, count: number, stride: number, filter: string): void {
  if (filter === "EXPONENTIAL") {
    const I = new Int32Array(b.buffer, b.byteOffset, (count * stride) / 4), F = new Float32Array(I.buffer, I.byteOffset, I.length)
    for (let i = 0; i < I.length; i++) { const v = I[i]; F[i] = ((v << 8) >> 8) * 2 ** (v >> 24) }
    return
  }
  const short = stride === 8
  if (filter === "COLOR") {
    const U = short ? new Uint16Array(b.buffer, b.byteOffset, count * 4) : b, S = short ? new Int16Array(U.buffer, U.byteOffset, count * 4) : new Int8Array(b.buffer, b.byteOffset, count * 4), top = short ? 65535 : 255
    for (let i = 0; i < count * 4; i += 4) {
      const y = U[i], o = S[i + 1], g = S[i + 2], a = U[i + 3], full = (1 << (32 - Math.clz32(a))) - 1, k = top / full, one = (v: number): number => Math.max(0, Math.min(top, Math.round(v * k)))
      U[i] = one(y + o - g)
      U[i + 1] = one(y + g)
      U[i + 2] = one(y - o - g)
      U[i + 3] = one(((a << 1) & full) | (a & 1))
    }
    return
  }
  const S = short ? new Int16Array(b.buffer, b.byteOffset, count * 4) : new Int8Array(b.buffer, b.byteOffset, count * 4)
  if (filter === "OCTAHEDRAL") {
    const top = short ? 32767 : 127
    for (let i = 0; i < S.length; i += 4) {
      const one = S[i + 2]
      let x = S[i] / one, y = S[i + 1] / one
      const z = 1 - Math.abs(x) - Math.abs(y), t = Math.max(-z, 0)
      x -= x >= 0 ? t : -t
      y -= y >= 0 ? t : -t
      const h = top / Math.sqrt(x * x + y * y + z * z)
      S[i] = Math.round(x * h)
      S[i + 1] = Math.round(y * h)
      S[i + 2] = Math.round(z * h)
    }
  } else if (filter === "QUATERNION") {
    for (let i = 0; i < S.length; i += 4) {
      const m = S[i + 3], big = m & 3, s = Math.SQRT1_2 / (m | 3), x = S[i] * s, y = S[i + 1] * s, z = S[i + 2] * s
      S[i + ((big + 1) & 3)] = Math.round(x * 32767)
      S[i + ((big + 2) & 3)] = Math.round(y * 32767)
      S[i + ((big + 3) & 3)] = Math.round(z * 32767)
      S[i + big] = Math.round(Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)) * 32767)
    }
  } else broken()
}

// ------------------------------------------------------------------ hacerla

/** Comprime los números de `count` vértices de `stride` bytes (múltiplo de 4). */
export function packedVertices(src: Uint8Array, count: number, stride: number): Uint8Array {
  const most = blockOf(stride), Z = new Uint8Array(256 + 16), last = src.slice(0, stride)
  // En el peor caso, todo entero más las cabeceras
  let out = new Uint8Array(1 + Math.ceil(count / most) * stride * ((most >> 6) + 1 + 0) + (count + 16 * Math.ceil(count / most)) * stride + 64 + stride), p = 1
  out[0] = 0xa0
  for (let from = 0; from < count; from += most) {
    const n = Math.min(most, count - from), groups = (n + 15) >> 4
    for (let k = 0; k < stride; k++) {
      let was = last[k]
      for (let e = 0, i = from * stride + k; e < n; e++, i += stride) { const v = src[i], d = ((v - was) << 24) >> 24; Z[e] = (d << 1) ^ (d >> 7); was = v }
      last[k] = was
      Z.fill(0, n, groups << 4)
      const header = p
      p += (groups + 3) >> 2
      out.fill(0, header, p)
      for (let g = 0; g < groups; g++) {
        const at = g << 4
        let any = 0, two = 4, four = 8
        for (let i = at; i < at + 16; i++) { const z = Z[i]; any |= z; if (z >= 3) two++; if (z >= 15) four++ }
        const mode = !any ? 0 : two <= four && two < 16 ? 1 : four < 16 ? 2 : 3
        out[header + (g >> 2)] |= mode << ((g & 3) << 1)
        if (mode === 1) {
          let x = p + 4
          for (let i = 0; i < 4; i++) { let b = 0; for (let s = 0; s < 4; s++) { const z = Z[at + i * 4 + s]; b = (b << 2) | (z >= 3 ? 3 : z); if (z >= 3) out[x++] = z } out[p + i] = b }
          p = x
        } else if (mode === 2) {
          let x = p + 8
          for (let i = 0; i < 8; i++) { const h = Z[at + i * 2], l = Z[at + i * 2 + 1]; out[p + i] = ((h >= 15 ? 15 : h) << 4) | (l >= 15 ? 15 : l); if (h >= 15) out[x++] = h; if (l >= 15) out[x++] = l }
          p = x
        } else if (mode === 3) for (let i = 0; i < 16; i++) out[p++] = Z[at + i]
      }
    }
  }
  // El primer vértice va al final, con al menos 32 bytes de cola
  const pad = Math.max(32 - stride, 0)
  if (p + pad + stride > out.length) { const more = new Uint8Array(p + pad + stride); more.set(out); out = more }
  out.fill(0, p, p + pad)
  out.set(src.subarray(0, stride), p + pad)
  return out.subarray(0, p + pad + stride)
}

/** Los códigos más corrientes de un triángulo que no pega con ninguno de los últimos. */
const AUX = [0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xa9, 0x86, 0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0, 0]
/** Comprime una lista de triángulos. */
export function packedTriangles(I: ArrayLike<number>): Uint8Array {
  const tris = I.length / 3, out = new Uint8Array(1 + tris + I.length * 5 + tris + 16), E = new Uint32Array(32).fill(0xffffffff), V = new Uint32Array(16).fill(0xffffffff)
  let p = 1 + tris, e = 0, v = 0, next = 0, last = 0
  out[0] = 0xe1
  const far = (x: number): void => { const d = (x - last) | 0; let n = ((d << 1) ^ (d >> 31)) >>> 0; last = x; do { out[p++] = (n & 127) | (n > 127 ? 128 : 0); n >>>= 7 } while (n) }
  const vert = (x: number): void => { V[v] = x; v = (v + 1) & 15 }, edge = (a: number, b: number): void => { E[e * 2] = a; E[e * 2 + 1] = b; e = (e + 1) & 15 }
  const recent = (x: number): number => { for (let i = 0; i < 16; i++) if (V[(v - 1 - i) & 15] === x) return i; return -1 }
  for (let t = 0; t < tris; t++) {
    let a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2], hit = -1
    for (let i = 0; i < 15 && hit < 0; i++) {
      const k = ((e - 1 - i) & 15) * 2, x = E[k], y = E[k + 1]
      if (x === a && y === b) hit = i << 2
      else if (x === b && y === c) hit = (i << 2) | 1
      else if (x === c && y === a) hit = (i << 2) | 2
    }
    if (hit >= 0) {
      if ((hit & 3) === 1) [a, b, c] = [b, c, a]
      else if ((hit & 3) === 2) [a, b, c] = [c, a, b]
      const r = recent(c)
      let lo = r >= 1 && r < 13 ? r : c === next ? (next++, 0) : 15
      if (lo === 15) {
        if (c + 1 === last) (lo = 13), (last = c)
        else if (c === last + 1) (lo = 14), (last = c)
        else far(c)
      }
      if (lo === 0 || lo >= 13) vert(c)
      out[1 + t] = ((hit >> 2) << 4) | lo
      edge(c, b)
      edge(a, c)
    } else {
      // Se gira para empezar por el que toque nuevo
      if (b === next) [a, b, c] = [b, c, a]
      else if (c === next) [a, b, c] = [c, a, b]
      // Un reinicio: tres vértices seguidos desde el cero
      const reset = a === 0 && b === 1 && c === 2 && next > 0
      if (reset) next = 0
      const rb = recent(b), rc = recent(c), fa = a === next ? (next++, 0) : 15, fb = rb >= 0 && rb < 14 ? rb + 1 : b === next ? (next++, 0) : 15, fc = rc >= 0 && rc < 14 ? rc + 1 : c === next ? (next++, 0) : 15, x = (fb << 4) | fc, known = reset ? -1 : AUX.indexOf(x)
      if (fa === 0 && known >= 0 && known < 14 && fb !== 15 && fc !== 15) out[1 + t] = 0xf0 | known
      else {
        out[1 + t] = 0xf0 | (fa === 0 ? 14 : 15)
        out[p++] = x
      }
      if (fa === 15) far(a)
      if (fb === 15) far(b)
      if (fc === 15) far(c)
      vert(a)
      if (fb === 0 || fb === 15) vert(b)
      if (fc === 0 || fc === 15) vert(c)
      edge(b, a)
      edge(c, b)
      edge(a, c)
    }
  }
  out.set(AUX, p)
  return out.subarray(0, p + 16)
}
