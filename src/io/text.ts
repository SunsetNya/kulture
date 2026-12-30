// Números escritos como texto, deprisa: leer los de un OBJ, un STL o un PLY byte a byte y escribir los de un OBJ, a trozos que se reparten los hilos del corro.

const TEN = Float64Array.from({ length: 23 }, (_, i) => 10 ** i)
/** Por dónde se va leyendo. */
export const cursor = { at: 0 }
/** El siguiente número de la línea, o NaN si no lo es (o si la línea se ha acabado). */
export function real(b: Uint8Array): number {
  let p = cursor.at, c = b[p], neg = false
  while (c === 32 || c === 9) c = b[++p]
  if (c === 45) { neg = true; c = b[++p] } else if (c === 43) c = b[++p]
  const from = p
  let m = 0, e = 0
  while (c >= 48 && c <= 57) { if (m < 9e14) m = m * 10 + (c - 48); else e++; c = b[++p] }
  let dot = 0
  if (c === 46) { dot = 1; c = b[++p]; while (c >= 48 && c <= 57) { if (m < 9e14) { m = m * 10 + (c - 48); e-- } c = b[++p] } }
  if (p - from - dot <= 0) {
    // «nan», «inf» o cualquier otra cosa: se salta entera
    while (c > 32) c = b[++p]
    cursor.at = p
    return NaN
  }
  if (c === 101 || c === 69) {
    let s = 1, x = 0
    c = b[++p]
    if (c === 45) { s = -1; c = b[++p] } else if (c === 43) c = b[++p]
    while (c >= 48 && c <= 57) { x = x * 10 + (c - 48); c = b[++p] }
    e += s * x
  }
  cursor.at = p
  const v = e === 0 ? m : e < 0 ? (e >= -22 ? m / TEN[-e] : m * 10 ** e) : e <= 22 ? m * TEN[e] : m * 10 ** e
  return neg ? -v : v
}

/** ¿Es lo que hay en `p` una palabra de una o dos letras y un espacio? */
const spaced = (b: Uint8Array, p: number): boolean => b[p] === 32 || b[p] === 9

export type ObjScan = { b: Uint8Array; cuts: Float64Array; /** De cada trozo: vértices, UV, normales, caras, esquinas, otras líneas, y si algún vértice lleva color. */ tally: Float64Array }
export function objScan({ b, cuts, tally }: ObjScan, from: number, to: number): void {
  for (let k = from; k < to; k++) {
    const end = cuts[k + 1]
    let v = 0, vt = 0, vn = 0, f = 0, corners = 0, other = 0, tinted = 0
    for (let p = cuts[k]; p < end; p++) {
      let c = b[p]
      while (c === 32 || c === 9) c = b[++p]
      if (c === 118) {
        const d = b[p + 1]
        if (d === 32 || d === 9) {
          // Con seis números, los tres últimos son su color
          let n = 0
          for (p++; (c = b[p]) !== 10; p++) if ((c === 32 || c === 9) && b[p + 1] > 32) n++
          if (n >= 6) tinted = 1
          v++
        } else if (d === 116) vt++
        else if (d === 110) vn++
      } else if (c === 102 && spaced(b, p + 1)) {
        f++
        for (p++; ; ) { c = b[p]; while (c === 32 || c === 9) c = b[++p]; if (c < 32 || p >= end) break; corners++; while (c > 32) c = b[++p] }
      } else if (c > 32 && (c !== 35 || (b[p + 1] === 77 && b[p + 2] === 82))) other++
      while (b[p] !== 10) p++
    }
    tally.set([v, vt, vn, f, corners, other, tinted], k * 7)
  }
}
export type ObjRead = { b: Uint8Array; cuts: Float64Array; /** Lo que hay antes de cada trozo, y el total al final. */ at: Float64Array; V: Float64Array; C: Float32Array; T: Float32Array; N: Float32Array; FO: Int32Array; FV: Int32Array; FT: Int32Array; FN: Int32Array; /** De cada otra línea, dónde está y cuántas caras van. */ O: Float64Array; up: boolean; bad: Int32Array }
export function objRead({ b, cuts, at, V, C, T, N, FO, FV, FT, FN, O, up, bad }: ObjRead, from: number, to: number): void {
  const tinted = C.length > 0, last = (cuts.length - 1) * 6, nv = at[last], nt = at[last + 1], nn = at[last + 2]
  for (let k = from; k < to; k++) {
    const end = cuts[k + 1], a = k * 6
    let v = at[a], vt = at[a + 1], vn = at[a + 2], f = at[a + 3], q = at[a + 4], o = at[a + 5]
    for (let p = cuts[k]; p < end; p++) {
      let c = b[p]
      while (c === 32 || c === 9) c = b[++p]
      if (c === 118) {
        const d = b[p + 1]
        cursor.at = p + 2
        if (d === 32 || d === 9) {
          const x = real(b), y = real(b), z = real(b), i = v * 3
          V[i] = x
          if (up) { V[i + 1] = 0 - z; V[i + 2] = y } else { V[i + 1] = y; V[i + 2] = z }
          if (tinted) for (let j = 0; j < 3; j++) { const t = real(b); C[i + j] = t === t ? t : 1 }
          v++
        } else if (d === 116) {
          T[vt * 2] = real(b)
          const y = real(b)
          T[vt * 2 + 1] = y === y ? y : 0
          vt++
        } else if (d === 110) {
          const x = real(b), y = real(b), z = real(b), i = vn * 3
          N[i] = x
          if (up) { N[i + 1] = 0 - z; N[i + 2] = y } else { N[i + 1] = y; N[i + 2] = z }
          vn++
        }
        p = cursor.at
      } else if (c === 102 && spaced(b, p + 1)) {
        for (p++; ; ) {
          c = b[p]
          while (c === 32 || c === 9) c = b[++p]
          if (c < 32 || p >= end) break
          for (let w = 0; w < 3; w++) {
            let n = 0, neg = false
            if (c === 45) { neg = true; c = b[++p] }
            while (c >= 48 && c <= 57) { n = n * 10 + (c - 48); c = b[++p] }
            // Desde el final si es negativo; el cero es que no lo trae
            const i = n === 0 ? -1 : neg ? (w === 0 ? v : w === 1 ? vt : vn) - n : n - 1
            if (w === 0) { FV[q] = i; if (i < 0 || i >= nv) bad[0] = 1 } else if (w === 1) FT[q] = i < nt ? i : -1
            else FN[q] = i < nn ? i : -1
            if (c === 47) c = b[++p]
            else if (w < 2) { FN[q] = -1; if (w === 0) FT[q] = -1; break }
          }
          while (c > 32) c = b[++p]
          q++
        }
        FO[++f] = q
      } else if (c > 32 && (c !== 35 || (b[p + 1] === 77 && b[p + 2] === 82))) { O[o * 2] = p; O[o * 2 + 1] = f; o++ }
      while (b[p] !== 10) p++
    }
  }
}

/** Los triángulos de un STL, como puntos seguidos. */
export function stlRead({ b, P, up }: { b: Uint8Array; P: Float64Array; up: boolean }, from: number, to: number): void {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let t = from; t < to; t++) for (let k = 0, s = 96 + t * 50, o = t * 9; k < 3; k++, s += 12, o += 3) {
    P[o] = d.getFloat32(s, true)
    const y = d.getFloat32(s + 4, true), z = d.getFloat32(s + 8, true)
    if (up) { P[o + 1] = 0 - z; P[o + 2] = y } else { P[o + 1] = y; P[o + 2] = z }
  }
}
/** Los puntos de un PLY de lo más corriente: tres decimales sueltos en cada vértice, cada uno en su sitio. */
export function plyPoints({ b, P, at, stride, o3, up }: { b: Uint8Array; P: Float64Array; at: number; stride: number; o3: number[]; up: boolean }, from: number, to: number): void {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), [ox, oy, oz] = o3
  for (let v = from, s = at + from * stride, o = from * 3; v < to; v++, s += stride, o += 3) {
    P[o] = d.getFloat32(s + ox, true)
    const y = d.getFloat32(s + oy, true), z = d.getFloat32(s + oz, true)
    if (up) { P[o + 1] = 0 - z; P[o + 2] = y } else { P[o + 1] = y; P[o + 2] = z }
  }
}
/** Y sus caras, si todas tienen los mismos lados: cada una ocupa lo mismo. */
export function plyFaces({ b, FV, at, rec, n, bad }: { b: Uint8Array; FV: Int32Array; at: number; rec: number; n: number; bad: Int32Array }, from: number, to: number): void {
  let odd = 0
  for (let f = from, s = at + from * rec, k = from * n; f < to; f++, s += rec) {
    if (b[s] !== n) odd = 1
    for (let i = 0, p = s + 1; i < n; i++, p += 4) FV[k++] = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)
  }
  if (odd) bad[0] = 1
}
/** Un triángulo por cada tres puntos, en el orden de los bytes de un STL: su normal y sus tres esquinas. */
export type StlWrite = { P: Float64Array; FO: Int32Array; FV: Int32Array; /** De cada cara, cuántos triángulos van antes. */ T: Int32Array; fans: Int32Array; out: Uint8Array; at: number; M: Float64Array; flip: boolean }
export function stlWrite({ P, FO, FV, T, fans, out, at, M, flip }: StlWrite, from: number, to: number): void {
  const d = new DataView(out.buffer, out.byteOffset, out.byteLength), v = new Float32Array(9)
  for (let f = from; f < to; f++) {
    const a = FO[f], n = T[f + 1] - T[f]
    for (let t = 0; t < n; t++) {
      for (let k = 0; k < 3; k++) {
        const c = FV[a + fans[(T[f] + t) * 3 + (flip ? 2 - k : k)]] * 3, x = P[c], y = P[c + 1], z = P[c + 2]
        v[k * 3] = M[0] * x + M[4] * y + M[8] * z + M[12]
        v[k * 3 + 1] = M[1] * x + M[5] * y + M[9] * z + M[13]
        v[k * 3 + 2] = M[2] * x + M[6] * y + M[10] * z + M[14]
      }
      const ax = v[3] - v[0], ay = v[4] - v[1], az = v[5] - v[2], bx = v[6] - v[0], by = v[7] - v[1], bz = v[8] - v[2], nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      let o = at + (T[f] + t) * 50
      d.setFloat32(o, nx / l, true)
      d.setFloat32(o + 4, ny / l, true)
      d.setFloat32(o + 8, nz / l, true)
      o += 12
      for (let i = 0; i < 9; i++, o += 4) d.setFloat32(o, v[i], true)
      out[o] = out[o + 1] = 0
    }
  }
}

/** Los vértices de un PLY: su sitio, los números que lleven con nombre (las normales también) y su color. */
export function plyPointOut({ out, at, stride, P, M, of, first, K, wide, tinted }: { out: Uint8Array; at: number; stride: number; P: Float64Array; M: Float64Array; of: Int32Array; first: Int32Array; K: Float32Array; wide: number; tinted: boolean }, from: number, to: number): void {
  const d = new DataView(out.buffer, out.byteOffset, out.byteLength)
  for (let i = from; i < to; i++) {
    const v = (of.length ? of[i] : i) * 3, x = P[v], y = P[v + 1], z = P[v + 2]
    let o = at + i * stride
    d.setFloat32(o, M[0] * x + M[4] * y + M[8] * z + M[12], true)
    d.setFloat32(o + 4, M[1] * x + M[5] * y + M[9] * z + M[13], true)
    d.setFloat32(o + 8, M[2] * x + M[6] * y + M[10] * z + M[14], true)
    o += 12
    if (!wide) continue
    const k = first[i] * wide
    for (let c = tinted ? 4 : 0; c < wide; c++, o += 4) d.setFloat32(o, k < 0 ? 0 : K[k + c], true)
    if (tinted) for (let c = 0; c < 4; c++) out[o++] = k < 0 ? 255 : K[k + c]
  }
}
/** Sus caras: cuántos lados, qué vértices y, si se da, de qué color. */
export function plyFaceOut({ out, at, FO, FV, base, paint, flip }: { out: Uint8Array; at: number; FO: Int32Array; FV: Int32Array; base: number; paint: Uint8Array; flip: boolean }, from: number, to: number): void {
  const more = paint.length ? 3 : 0
  for (let f = from; f < to; f++) {
    const a = FO[f], b = FO[f + 1]
    let o = at + f * (1 + more) + a * 4
    out[o++] = b - a
    for (let j = a; j < b; j++, o += 4) { const v = FV[flip ? a + b - 1 - j : j] + base; out[o] = v & 255; out[o + 1] = (v >> 8) & 255; out[o + 2] = (v >> 16) & 255; out[o + 3] = v >>> 24 }
    if (more) { out[o] = paint[f * 3]; out[o + 1] = paint[f * 3 + 1]; out[o + 2] = paint[f * 3 + 2] }
  }
}

// ------------------------------------------------------------------ escribir

let p = 0
function whole(out: Uint8Array, n: number): void {
  if (n < 10) { out[p++] = 48 + n; return }
  let size = 1
  for (let t = 10; t <= n; t *= 10) size++
  if (size < 10) for (let m = n | 0, q = p + size - 1; q >= p; q--) { const r = (m / 10) | 0; out[q] = 48 + m - r * 10; m = r }
  else for (let q = p + size - 1; q >= p; q--) { const r = Math.floor(n / 10); out[q] = 48 + n - r * 10; n = r }
  p += size
}
/** Con los decimales de `unit` (un millón son seis), sin los ceros del final. */
function decimal(out: Uint8Array, v: number, unit: number): void {
  const a = Math.round((v < 0 ? -v : v) * unit), i = Math.floor(a / unit)
  if (v < 0 && a > 0) out[p++] = 45
  whole(out, i)
  let n = (a - i * unit) | 0
  if (!n) return
  out[p++] = 46
  for (let d = (unit / 10) | 0; n > 0; d = (d / 10) | 0) { const c = (n / d) | 0; out[p++] = 48 + c; n -= c * d }
}
/** Lo que se escribe en una vuelta: líneas de una letra y `wide` números, o caras. Cada trozo de `step` líneas va a su sitio de `out`, con `cap` bytes como mucho. */
export type Lines = { word: number; D: Float32Array | Float64Array; wide: number; digits: number; tint: Float32Array; step: number; cap: number; out: Uint8Array; used: Int32Array }
export function textLines({ word, D, wide, digits, tint, step, cap, out, used }: Lines, from: number, to: number): void {
  const n = D.length / wide, unit = 10 ** digits
  for (let k = from; k < to; k++) {
    p = k * cap
    for (let i = k * step, end = Math.min(n, i + step); i < end; i++) {
      out[p++] = 118
      if (word) out[p++] = word
      for (let c = 0; c < wide; c++) { out[p++] = 32; decimal(out, D[i * wide + c], unit) }
      if (tint.length) for (let c = 0; c < 3; c++) { out[p++] = 32; decimal(out, tint[i * 3 + c], 1e4) }
      out[p++] = 10
    }
    used[k] = p - k * cap
  }
}
export type FaceLines = { FO: Int32Array; FV: Int32Array; FT: Int32Array; FN: Int32Array; base: Float64Array; order: Int32Array; from0: number; count: number; flip: boolean; step: number; cap: number; out: Uint8Array; used: Int32Array }
export function textFaces({ FO, FV, FT, FN, base, order, from0, count, flip, step, cap, out, used }: FaceLines, from: number, to: number): void {
  for (let k = from; k < to; k++) {
    p = k * cap
    for (let i = k * step, end = Math.min(count, i + step); i < end; i++) {
      const f = order.length ? order[from0 + i] : from0 + i, a = FO[f], b = FO[f + 1]
      out[p++] = 102
      for (let j = a; j < b; j++) {
        const c = flip ? a + b - 1 - j : j
        out[p++] = 32
        whole(out, FV[c] + base[0])
        if (FT.length) { out[p++] = 47; whole(out, FT[c] + base[1]) }
        if (FN.length) { if (!FT.length) out[p++] = 47; out[p++] = 47; whole(out, FN[c] + base[2]) }
      }
      out[p++] = 10
    }
    used[k] = p - k * cap
  }
}
