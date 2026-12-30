// Las fotos de un material: cómo se guardan y cómo se mira su valor en un punto de la superficie. No hacen falta UV:
// la foto se proyecta desde los ejes del objeto (o de su pieza) en metros reales, se pega en un sitio, o sigue las UV
// que traiga una malla importada. Viaja a los hilos de trabajo: solo números y arrays tipados.
// Su gemelo de la tarjeta gráfica es src/gpu/wgsl/photo.wgsl: test/gpu.test.ts comprueba que dan lo mismo.

import { hashU32 } from "./noise.ts"

/**
 * Un juego de mapas ya empaquetado: `stride` palabras de 32 bits por punto, filas de arriba abajo, y detrás las
 * versiones reducidas a la mitad (`levels`).
 *  · palabra 0: color (raíz cuadrada del valor lineal, 8 bits por canal) y opacidad
 *  · si HAS.DATA: rugosidad (8), metal (8) y altura (16)
 *  · si HAS.SLOPE, la última: pendiente a lo ancho y a lo alto, dos números de 16 bits con signo, de −slope a slope
 */
export type PhotoData = {
  key: string
  width: number
  height: number
  levels: number
  stride: number
  has: number
  slope: number
  /** Dónde empieza cada nivel, en puntos. */
  at: Uint32Array
  words: Uint32Array
  /** Medias: color lineal, rugosidad, metal, altura, opacidad. */
  mean: Float64Array
  /** ¿Casa el borde derecho con el izquierdo y el de arriba con el de abajo? */
  tiles: boolean
}
export const HAS = { COLOR: 1, ROUGH: 2, METAL: 4, HEIGHT: 8, SLOPE: 16, ALPHA: 32, DATA: 64, /** La pendiente está por foto, no en metros por metro. */ RELATIVE: 128 } as const

export const PROJ = { box: 0, x: 1, y: 2, z: 3, uv: 4, flat: 5, wrap: 6 } as const
export const REPEAT = { tile: 0, mirror: 1, random: 2, once: 3, clamp: 3 } as const

/** Una foto puesta en un material, resuelta a números (la crea ir.ts). */
export type PhotoIR = {
  data: PhotoData
  proj: number
  repeat: number
  /** Fotos por metro, a lo ancho y a lo alto. */
  iu: number
  iv: number
  /** Coseno y seno del giro, y desplazamiento en fotos. */
  c: number
  s: number
  ou: number
  ov: number
  /** true: lo transparente agujerea el objeto · false: deja ver lo que hay debajo. */
  cut: boolean
  gain: [number, number, number]
  /** Se suma a la rugosidad de la foto. */
  rough: number
  /** Luz que da, con sus propios colores (0 = ninguna). */
  glow: number
  /** Multiplicadores de la pendiente a lo ancho y a lo alto. */
  ku: number
  kv: number
  /** Solo "uv": 8 números por triángulo, los planos (ax, ay, az, a0) y (bx, by, bz, b0) que dan la posición en la foto. */
  uv: Float32Array | null
  /** Solo "uv": k, tx, ty, tz. Los planos van a tamaño unidad: el punto se lleva allí con (q − t) · k. */
  unit: Float64Array | null
  /** Solo pegada: centro, derecha, arriba, hacia fuera (unitarios), fondo y radio (enrollada). 14 números. */
  place: Float64Array | null
}

export const WANT = { COLOR: 1, DATA: 2, SLOPE: 4 } as const
/** Resultado de `samplePhoto`: color lineal (3), opacidad, rugosidad, metal, altura y gradiente de la altura (3). */
export const PH = new Float64Array(10)
/** Lo mismo, de una sola toma: los dos últimos son las pendientes a lo ancho y a lo alto de la foto. */
const T = new Float64Array(9)

/** Suma a T el valor en (a, b) de un nivel, con peso `w`. a crece hacia la derecha y b hacia arriba, en fotos. */
function bilinear(d: PhotoData, level: number, a: number, b: number, w: number, want: number, wrap: boolean): void {
  const lw = Math.max(1, d.width >> level), lh = Math.max(1, d.height >> level)
  const x = a * lw - 0.5, y = (1 - b) * lh - 0.5
  let x0 = Math.floor(x), y0 = Math.floor(y)
  const fx = x - x0, fy = y - y0
  let x1 = x0 + 1, y1 = y0 + 1
  if (wrap) {
    if (x0 < 0) x0 += lw
    if (x1 >= lw) x1 -= lw
    if (y0 < 0) y0 += lh
    if (y1 >= lh) y1 -= lh
  } else {
    if (x0 < 0) x0 = 0
    if (x1 >= lw) x1 = lw - 1
    if (y0 < 0) y0 = 0
    if (y1 >= lh) y1 = lh - 1
  }
  const base = d.at[level], st = d.stride, W = d.words
  for (let k = 0; k < 4; k++) {
    const q = w * (k & 1 ? fx : 1 - fx) * (k & 2 ? fy : 1 - fy)
    if (q <= 0) continue
    let o = (base + (k & 2 ? y1 : y0) * lw + (k & 1 ? x1 : x0)) * st
    if (want & 1) {
      const c = W[o], r = (c & 255) / 255, g = ((c >>> 8) & 255) / 255, l = ((c >>> 16) & 255) / 255
      T[0] += q * r * r
      T[1] += q * g * g
      T[2] += q * l * l
      T[3] += (q * (c >>> 24)) / 255
    }
    if (d.has & 64) {
      o++
      if (want & 2) {
        const c = W[o]
        T[4] += (q * (c & 255)) / 255
        T[5] += (q * ((c >>> 8) & 255)) / 255
        T[6] += (q * (c >>> 16)) / 65535
      }
    }
    if (want & 4 && d.has & 16) {
      const c = W[o + 1]
      T[7] += (q * ((c << 16) >> 16)) / 32767
      T[8] += (q * (c >> 16)) / 32767
    }
  }
}

/** Suma a T la foto en (a, b), eligiendo el nivel según cuántos puntos caben en un píxel. */
function tap(d: PhotoData, a: number, b: number, lam: number, w: number, want: number, wrap: boolean): void {
  if (wrap) {
    a -= Math.floor(a)
    b -= Math.floor(b)
  }
  const top = d.levels - 1, l = lam <= 0 ? 0 : lam >= top ? top : lam, k = Math.floor(l), f = l - k
  bilinear(d, k, a, b, w * (1 - f), want, wrap)
  if (f > 0) bilinear(d, k + 1, a, b, w * f, want, wrap)
}

/** Pone en T la foto en (a, b), según cómo se repite. */
function look(p: PhotoIR, a: number, b: number, lam: number, want: number): void {
  const d = p.data
  T.fill(0)
  if (p.repeat === 0) return tap(d, a, b, lam, 1, want, true)
  if (p.repeat === 3) return tap(d, a < 0 ? 0 : a > 1 ? 1 : a, b < 0 ? 0 : b > 1 ? 1 : b, lam, 1, want, false)
  if (p.repeat === 1) {
    // En espejo: una foto que no casa se repite sin juntas
    const ma = a - 2 * Math.floor(a / 2), mb = b - 2 * Math.floor(b / 2)
    tap(d, ma > 1 ? 2 - ma : ma, mb > 1 ? 2 - mb : mb, lam, 1, want, false)
    if (ma > 1) T[7] = -T[7]
    if (mb > 1) T[8] = -T[8]
    return
  }
  // Al azar (Heitz y Neyret, 2018): una rejilla de triángulos y, en cada esquina, un trozo distinto de la foto
  const x = 2 * a, y = 2 * b, sx = x - 0.57735027 * y, sy = 1.15470054 * y
  const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy, up = 1 - fx - fy > 0, r = up ? 0 : 1
  let w0 = up ? 1 - fx - fy : fx + fy - 1, w1 = up ? fy : 1 - fy, w2 = up ? fx : 1 - fx
  w0 = w0 * w0 * w0
  w1 = w1 * w1 * w1
  w2 = w2 * w2 * w2
  w0 *= w0
  w1 *= w1
  w2 *= w2
  const sum = w0 + w1 + w2
  for (let k = 0; k < 3; k++) {
    const w = (k === 0 ? w0 : k === 1 ? w1 : w2) / sum
    if (w < 0.004) continue
    const h = hashU32(ix + (k === 2 ? 1 - r : r), iy + (k === 1 ? 1 - r : r), 0x3a7)
    tap(d, a + (h & 65535) / 65536, b + (h >>> 16) / 65536, lam, w, want, true)
  }
}

/** Una toma sobre un plano (u hacia la derecha, v hacia arriba, en metros). Deja en T[7..8] la pendiente en u y v. */
function plane(p: PhotoIR, u: number, v: number, foot: number, want: number): void {
  const d = p.data
  const lam = foot > 0 ? Math.log2(foot * Math.max(d.width * p.iu, d.height * p.iv)) - 0.5 : 0
  look(p, (p.c * u + p.s * v) * p.iu + p.ou, (p.c * v - p.s * u) * p.iv + p.ov, lam, want)
  if (want & 4) {
    const a = T[7] * p.ku, b = T[8] * p.kv
    T[7] = a * p.c - b * p.s
    T[8] = a * p.s + b * p.c
  }
}

/**
 * La foto en un punto. (x, y, z) y la normal van en el marco del dibujo; para las pegadas y las que siguen UV, en el del
 * objeto. `foot`: ancho de un píxel en metros. `want`: qué hace falta (WANT). Escribe PH y devuelve cuánto cubre (0..1).
 */
export function samplePhoto(p: PhotoIR, x: number, y: number, z: number, nx: number, ny: number, nz: number, tri: number, foot: number, want: number): number {
  PH.fill(0)
  const proj = p.proj
  if (proj <= 3) {
    // Desde los tres ejes, mezclando solo donde la superficie está en diagonal
    let wx = nx * nx, wy = ny * ny, wz = nz * nz
    wx *= wx
    wy *= wy
    wz *= wz
    wx *= wx
    wy *= wy
    wz *= wz
    if (proj) {
      wx = proj === 1 ? 1 : 0
      wy = proj === 2 ? 1 : 0
      wz = proj === 3 ? 1 : 0
    }
    const cut = 0.02 * (wx + wy + wz)
    if (wx < cut) wx = 0
    if (wy < cut) wy = 0
    if (wz < cut) wz = 0
    const sum = wx + wy + wz || 1
    for (let k = 0; k < 3; k++) {
      const w = (k === 0 ? wx : k === 1 ? wy : wz) / sum
      if (!(w > 0)) continue
      // Visto de frente, la derecha de la foto queda a la derecha
      const g = k === 1 ? (ny < 0 ? 1 : -1) : (k === 0 ? nx : nz) < 0 ? -1 : 1
      plane(p, g * (k === 0 ? y : x), k === 2 ? y : z, foot, want)
      for (let i = 0; i < 7; i++) PH[i] += w * T[i]
      if (want & 4) {
        PH[k === 0 ? 8 : 7] += w * g * T[7]
        PH[k === 2 ? 8 : 9] += w * T[8]
      }
    }
    return 1
  }
  const d = p.data
  if (proj === 4) {
    const U = p.uv, S = p.unit
    if (!U || !S) return 0
    const o = tri * 8, k = S[0], ax = U[o] * k, ay = U[o + 1] * k, az = U[o + 2] * k, bx = U[o + 4] * k, by = U[o + 5] * k, bz = U[o + 6] * k
    x -= S[1]
    y -= S[2]
    z -= S[3]
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz)
    const lam = foot > 0 ? Math.log2(foot * Math.max(d.width * p.iu * la, d.height * p.iv * lb) + 1e-30) - 0.5 : 0
    // Un mapa de normales da la misma pendiente a cualquier tamaño; una altura, más cuanto más pequeña se ve la foto
    const ka = d.has & 128 ? 1 : 1 / Math.max(1e-10, la), kb = d.has & 128 ? 1 : 1 / Math.max(1e-10, lb)
    const u = ax * x + ay * y + az * z + U[o + 3], v = bx * x + by * y + bz * z + U[o + 7]
    look(p, (p.c * u + p.s * v) * p.iu + p.ou, (p.c * v - p.s * u) * p.iv + p.ov, lam, want)
    for (let i = 0; i < 7; i++) PH[i] = T[i]
    if (want & 4) {
      const a = T[7] * p.ku, b = T[8] * p.kv, ga = (a * p.c - b * p.s) * ka, gb = (a * p.s + b * p.c) * kb
      PH[7] = ga * ax + gb * bx
      PH[8] = ga * ay + gb * by
      PH[9] = ga * az + gb * bz
    }
    return 1
  }
  // Pegada en un sitio
  const P = p.place!
  const dx = x - P[0], dy = y - P[1], dz = z - P[2]
  let ux = P[3], uy = P[4], uz = P[5], ox = P[9], oy = P[10], oz = P[11]
  const vx = P[6], vy = P[7], vz = P[8], h = dx * vx + dy * vy + dz * vz
  let across = dx * ux + dy * uy + dz * uz
  const out = dx * ox + dy * oy + dz * oz
  if (proj === 6) {
    const r = Math.sqrt(across * across + out * out) || 1e-12, s = across / r, c = out / r
    if (Math.abs(r - P[13]) > P[12]) return 0
    across = Math.atan2(s, c) * P[13]
    // La derecha y el fuera giran con la superficie
    const rx = ux, ry = uy, rz = uz
    ux = c * rx - s * ox
    uy = c * ry - s * oy
    uz = c * rz - s * oz
    ox = s * rx + c * ox
    oy = s * ry + c * oy
    oz = s * rz + c * oz
  } else if (Math.abs(out) > P[12]) return 0
  const a = across * p.iu + 0.5, b = h * p.iv + 0.5
  if (a < 0 || a > 1 || b < 0 || b > 1) return 0
  const face = (nx * ox + ny * oy + nz * oz - 0.1) / 0.25
  if (face <= 0) return 0
  look(p, a, b, foot > 0 ? Math.log2(foot * Math.max(d.width * p.iu, d.height * p.iv)) - 0.5 : 0, want)
  for (let i = 0; i < 7; i++) PH[i] = T[i]
  if (want & 4) {
    const ga = T[7] * p.ku, gb = T[8] * p.kv
    PH[7] = ga * ux + gb * vx
    PH[8] = ga * uy + gb * vy
    PH[9] = ga * uz + gb * vz
  }
  return face >= 1 ? 1 : face * face * (3 - 2 * face)
}

/** Canales que se pueden usar como máscara: lo que se lee de PH y qué hay que pedir. */
export const CHANNELS = ["luminance", "alpha", "height", "roughness", "metallic", "red", "green", "blue"] as const
export type Channel = (typeof CHANNELS)[number]
/** Valor de un canal en el último punto mirado (0..1). Los colores, tal como se ven en la imagen. */
export function channelOf(ch: number): number {
  if (ch === 0) return Math.sqrt(0.2126 * PH[0] + 0.7152 * PH[1] + 0.0722 * PH[2])
  if (ch === 1) return PH[3]
  if (ch === 2) return PH[6]
  if (ch === 3) return PH[4]
  if (ch === 4) return PH[5]
  return Math.sqrt(PH[ch - 5])
}
export const wantOf = (ch: number): number => (ch >= 2 && ch <= 4 ? 2 : 1)

// ------------------------------------------------------------------ empaquetar

/** Un mapa leído: `at(x, y, c)` no hace falta, se leen los datos a mano. */
export type Pixels = { width: number; height: number; channels: number; bits: 8 | 16; data: Uint8Array | Uint16Array }
export type PackInput = {
  color?: Pixels
  opacity?: Pixels
  roughness?: Pixels
  /** La imagen guarda brillo, no rugosidad. */
  gloss?: boolean
  metallic?: Pixels
  height?: Pixels
  normal?: Pixels
  /** El verde del mapa de normales apunta hacia abajo (DirectX). */
  normalDown?: boolean
  ao?: Pixels
  /** Oclusión, rugosidad y metal en una sola imagen (rojo, verde y azul). */
  arm?: Pixels
  /** Sin mapa de normales ni de altura: saca el relieve de lo claro y lo oscuro del color. */
  bump?: boolean
  /** No hacer caso de lo que tenga de transparente. */
  solid?: boolean
}

/** Lee un canal de una imagen a otro tamaño, de 0 a 1 (media al reducir, interpolado al agrandar). */
function channel(p: Pixels, c: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h), k = p.channels, d = p.data, s = 1 / (p.bits === 16 ? 65535 : 255), from = Math.min(c, k - 1)
  if (p.width === w && p.height === h) {
    for (let i = 0, o = from; i < out.length; i++, o += k) out[i] = d[o] * s
    return out
  }
  // Muchos modelos llevan el metal o la rugosidad en una imagen de un solo color
  let even = true
  for (let o = from + k; even && o < d.length; o += k) even = d[o] === d[from]
  if (even) return out.fill(d[from] * s)
  const bx = p.width / w, by = p.height / h
  if (bx >= 1 && by >= 1) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * by), y1 = Math.max(y0 + 1, Math.floor((y + 1) * by))
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * bx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * bx))
        let sum = 0
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += d[(j * p.width + i) * k + from]
        out[y * w + x] = (sum * s) / ((y1 - y0) * (x1 - x0))
      }
    }
    return out
  }
  // Primero a lo ancho, y solo las filas que hay; después, entre dos de ellas
  const X0 = new Int32Array(w), X1 = new Int32Array(w), T = new Float64Array(w), wide = [new Float64Array(w), new Float64Array(w)], of = [-1, -1]
  for (let x = 0; x < w; x++) { const fx = Math.max(0, Math.min(p.width - 1, (x + 0.5) * bx - 0.5)), x0 = Math.floor(fx); X0[x] = x0 * k + from; X1[x] = Math.min(p.width - 1, x0 + 1) * k + from; T[x] = fx - x0 }
  const across = (y: number): Float64Array => {
    const row = wide[y & 1], at = y * p.width * k
    if (of[y & 1] !== y) for (let x = ((of[y & 1] = y), 0); x < w; x++) row[x] = d[at + X0[x]] * (1 - T[x]) + d[at + X1[x]] * T[x]
    return row
  }
  for (let y = 0, o = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(p.height - 1, (y + 0.5) * by - 0.5)), y0 = Math.floor(fy), ty = fy - y0, a = across(y0), b = across(Math.min(p.height - 1, y0 + 1))
    for (let x = 0; x < w; x++) out[o++] = (a[x] * (1 - ty) + b[x] * ty) * s
  }
  return out
}

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
/** sRGB de 8 bits → raíz cuadrada del valor lineal. */
const ROOT = Float32Array.from({ length: 256 }, (_, i) => Math.sqrt(toLinear(i / 255)))
const root = (v: number): number => {
  const x = v * 255, i = x >= 255 ? 254 : x | 0
  return ROOT[i] + (ROOT[i + 1] - ROOT[i]) * (x - i)
}
/** Un valor de 0 a 1, en un byte. */
const byte = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0)
/** Lo que se tuerce una normal, por el byte de una imagen de 8 bits. */
const TILT = Float64Array.from(Float32Array.from({ length: 256 }, (_, i) => i / 255), (v) => (v - 128 / 255) * 2)

/** Lo que ocupa un juego de mapas de ese tamaño: su lado una vez reducido, sus niveles y dónde empieza cada uno, en puntos. */
export function photoLayout(width: number, height: number, max: number): { w: number; h: number; levels: number; at: Uint32Array; total: number } {
  const cut = Math.max(1, Math.ceil(Math.max(width, height) / max)), w = Math.max(1, Math.floor(width / cut)), h = Math.max(1, Math.floor(height / cut)), levels = Math.floor(Math.log2(Math.max(w, h))) + 1, at = new Uint32Array(levels)
  let total = 0
  for (let k = 0; k < levels; k++) {
    at[k] = total
    total += Math.max(1, w >> k) * Math.max(1, h >> k)
  }
  return { w, h, levels, at, total }
}

/** Junta los mapas de un material en un solo bloque, con sus versiones reducidas. `max`: lado mayor, en puntos. `into`: dónde dejarlo, si cabe. */
export function packPhoto(key: string, m: PackInput, max = 2048, into?: Uint32Array): PhotoData {
  const main = m.color ?? m.arm ?? m.normal ?? m.height ?? m.roughness ?? m.metallic ?? m.opacity ?? m.ao
  if (!main) throw new Error("sin mapas")
  const { w, h, levels, at, total } = photoLayout(main.width, main.height, max), n = w * h
  const alphaIn = m.opacity ? channel(m.opacity, 0, w, h) : m.color && (m.color.channels === 4 || m.color.channels === 2) ? channel(m.color, m.color.channels - 1, w, h) : null
  let alpha = alphaIn
  if (alpha && (m.solid || alpha.every((v) => v > 0.996))) alpha = null
  const rough = m.roughness ? channel(m.roughness, m.roughness.channels >= 3 ? 1 : 0, w, h) : m.arm ? channel(m.arm, 1, w, h) : null
  if (rough && m.gloss) for (let i = 0; i < n; i++) rough[i] = 1 - rough[i]
  const metalIn = m.metallic ? channel(m.metallic, m.metallic === m.roughness && m.metallic.channels >= 3 ? 2 : 0, w, h) : m.arm ? channel(m.arm, 2, w, h) : null
  const metal = metalIn && metalIn.some((v) => v > 0.02) ? metalIn : null
  const tall = m.height ? channel(m.height, 0, w, h) : null
  const ao = m.ao ? channel(m.ao, 0, w, h) : m.arm ? channel(m.arm, 0, w, h) : null

  let has = 0
  if (m.color) has |= HAS.COLOR
  if (rough) has |= HAS.ROUGH
  if (metal) has |= HAS.METAL
  if (tall) has |= HAS.HEIGHT
  if (alpha) has |= HAS.ALPHA
  if (rough || metal || tall) has |= HAS.DATA

  // Pendientes: del mapa de normales, de la altura o, si se pide, de lo claro y lo oscuro del color
  let su: Float32Array | null = null, sv: Float32Array | null = null
  if (m.normal) {
    su = new Float32Array(n)
    sv = new Float32Array(n)
    const s = m.normalDown ? -1 : 1, D = m.normal.data, k = m.normal.channels
    if (m.normal.bits === 8 && m.normal.width === w && m.normal.height === h) for (let i = 0, o = 0; i < n; i++, o += k) {
      const a = TILT[D[o]], b = TILT[D[o + (k > 1 ? 1 : 0)]] * s, q = 1 - a * a - b * b, c = Math.sqrt(q > 0.0225 ? q : 0.0225)
      su[i] = -a / c
      sv[i] = -b / c
    }
    else {
      const x = channel(m.normal, 0, w, h), y = channel(m.normal, 1, w, h), unit = m.normal.bits === 16 ? 32768 / 65535 : 128 / 255
      for (let i = 0; i < n; i++) {
        const a = (x[i] - unit) * 2, b = (y[i] - unit) * 2 * s, c = Math.sqrt(Math.max(0.0225, 1 - a * a - b * b))
        su[i] = -a / c
        sv[i] = -b / c
      }
    }
    has |= HAS.SLOPE
  } else {
    const H = tall ?? (m.bump && m.color ? channel(m.color, m.color.channels >= 3 ? 1 : 0, w, h) : null)
    if (H) {
      su = new Float32Array(n)
      sv = new Float32Array(n)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x, l = y * w + ((x + w - 1) % w), r = y * w + ((x + 1) % w), u = ((y + h - 1) % h) * w + x, d = ((y + 1) % h) * w + x
          su[i] = (H[r] - H[l]) * 0.5 * w
          sv[i] = (H[u] - H[d]) * 0.5 * h
        }
      has |= HAS.SLOPE | HAS.RELATIVE
    }
  }
  let slope = 0
  if (su && sv) {
    // Lo más empinado manda, pero sin que un solo punto raro deje sin precisión a los demás
    let sum = 0
    for (let i = 0; i < n; i++) {
      const u = su[i], v = sv[i]
      sum += u * u + v * v
      if (u > slope) slope = u
      else if (-u > slope) slope = -u
      if (v > slope) slope = v
      else if (-v > slope) slope = -v
    }
    const usual = Math.sqrt(sum / (2 * n))
    slope = Math.max(1e-6, Math.min(slope, usual * 12))
  }

  const stride = 1 + (has & HAS.DATA ? 1 : 0) + (has & HAS.SLOPE ? 1 : 0)
  const W = into && into.length >= total * stride ? into.subarray(0, total * stride) : new Uint32Array(new SharedArrayBuffer(total * stride * 4))
  const snorm = (v: number): number => { const s = v / slope; return ((s < -1 ? -1 : s > 1 ? 1 : s) * 32767) & 0xffff }
  const C = m.color, gray = C ? C.channels < 3 : false, same = C && C.width === w && C.height === h && C.bits === 8
  const R = C && !same ? channel(C, 0, w, h) : null, G = C && !same && !gray ? channel(C, 1, w, h) : null, B = C && !same && !gray ? channel(C, 2, w, h) : null
  // Lo de casi siempre, una imagen de 8 bits a su tamaño y sin nada que la oscurezca: cada número tiene ya su byte
  const quick = same && !ao, data = has & HAS.DATA
  if (quick) tinted8(W, n, stride, C!.data as Uint8Array, C!.channels, alpha)
  else if (!C && !ao) for (let i = 0, o = 0; i < n; i++, o += stride) W[o] = (0xffffff | ((alpha ? byte(alpha[i]) : 255) << 24)) >>> 0
  else for (let i = 0; i < n; i++) {
    let r = 1, g = 1, b = 1
    if (same) {
      const o = i * C!.channels
      r = ROOT[C!.data[o]]
      g = gray ? r : ROOT[C!.data[o + 1]]
      b = gray ? r : ROOT[C!.data[o + 2]]
    } else if (R) {
      r = root(R[i])
      g = G ? root(G[i]) : r
      b = B ? root(B[i]) : r
    }
    if (ao) {
      // La superficie es plana para el trazador: el rincón que la foto sabe oscuro se oscurece aquí
      const k = Math.sqrt(0.35 + 0.65 * ao[i])
      r *= k
      g *= k
      b *= k
    }
    const o = i * stride
    W[o] = (byte(r) | (byte(g) << 8) | (byte(b) << 16) | (byte(alpha ? alpha[i] : 1) << 24)) >>> 0
  }
  if (data) for (let i = 0, o = 1; i < n; i++, o += stride) W[o] = ((rough ? byte(rough[i]) : 0) | ((metal ? byte(metal[i]) : 0) << 8) | (tall ? Math.max(0, Math.min(65535, Math.round(tall[i] * 65535))) << 16 : 0)) >>> 0
  if (su && sv) for (let i = 0, o = stride - 1; i < n; i++, o += stride) W[o] = (snorm(su[i]) | (snorm(sv[i]) << 16)) >>> 0
  // Cada nivel, media de cuatro puntos del anterior (el color, en lineal y pesado por su opacidad)
  for (let k = 1; k < levels; k++) {
    const pw = Math.max(1, w >> (k - 1)), ph = Math.max(1, h >> (k - 1)), lw = Math.max(1, w >> k), lh = Math.max(1, h >> k)
    // Con los dos lados a la mitad justa no hay bordes que mirar; y sin nada transparente, el peso de los cuatro es el mismo
    if (pw === lw * 2 && ph === lh * 2) {
      halve(W, at[k - 1] * stride, at[k] * stride, pw, lw, lh, stride, !!data, !!(has & HAS.SLOPE), !!alpha)
      continue
    }
    for (let y = 0; y < lh; y++)
      for (let x = 0; x < lw; x++) {
        let r = 0, g = 0, b = 0, a = 0, ro = 0, me = 0, he = 0, u = 0, v = 0
        for (let j = 0; j < 4; j++) {
          const px = Math.min(pw - 1, x * 2 + (j & 1)), py = Math.min(ph - 1, y * 2 + (j >> 1)), o = (at[k - 1] + py * pw + px) * stride
          const c = W[o], q = (c >>> 24) + 0.01, cr = c & 255, cg = (c >>> 8) & 255, cb = (c >>> 16) & 255
          r += cr * cr * q
          g += cg * cg * q
          b += cb * cb * q
          a += q
          if (has & HAS.DATA) {
            const e = W[o + 1]
            ro += e & 255
            me += (e >>> 8) & 255
            he += e >>> 16
          }
          if (has & HAS.SLOPE) {
            const e = W[o + stride - 1]
            u += (e << 16) >> 16
            v += e >> 16
          }
        }
        const o = (at[k] + y * lw + x) * stride
        W[o] = (((Math.sqrt(r / a) + 0.5) | 0) | (((Math.sqrt(g / a) + 0.5) | 0) << 8) | (((Math.sqrt(b / a) + 0.5) | 0) << 16) | (Math.min(255, Math.round(a / 4)) << 24)) >>> 0
        if (has & HAS.DATA) W[o + 1] = (((ro / 4 + 0.5) | 0) | (((me / 4 + 0.5) | 0) << 8) | (((he / 4 + 0.5) | 0) << 16)) >>> 0
        if (has & HAS.SLOPE) W[o + stride - 1] = ((Math.round(u / 4) & 0xffff) | ((Math.round(v / 4) & 0xffff) << 16)) >>> 0
      }
  }
  // Bajo lo transparente suele haber un fondo negro o blanco que asoma en los bordes del recorte: se cambia por el color
  // de lo opaco que tenga más cerca, de los niveles pequeños a los grandes
  if (alpha) for (let k = levels - 2; k >= 0; k--) {
    const lw = Math.max(1, w >> k), lh = Math.max(1, h >> k), uw = Math.max(1, w >> (k + 1)), uh = Math.max(1, h >> (k + 1))
    for (let y = 0; y < lh; y++)
      for (let x = 0; x < lw; x++) {
        const o = (at[k] + y * lw + x) * stride, c = W[o], q = c >>> 24
        if (q === 255) continue
        const p = W[(at[k + 1] + Math.min(uh - 1, y >> 1) * uw + Math.min(uw - 1, x >> 1)) * stride], a = q / 255
        const mix = (s: number): number => (((c >>> s) & 255) * a + ((p >>> s) & 255) * (1 - a) + 0.5) | 0
        W[o] = (mix(0) | (mix(8) << 8) | (mix(16) << 16) | (q << 24)) >>> 0
      }
  }
  const last = at[levels - 1] * stride, c = W[last], e = has & HAS.DATA ? W[last + 1] : 0
  const sq = (v: number) => (v / 255) * (v / 255)
  const mean = Float64Array.of(sq(c & 255), sq((c >>> 8) & 255), sq((c >>> 16) & 255), (e & 255) / 255, ((e >>> 8) & 255) / 255, (e >>> 16) / 65535, (c >>> 24) / 255)
  return { key, width: w, height: h, levels, stride, has, slope, at, words: W, mean, tiles: fits(W, w, h, stride) }
}

/** La raíz del color de cada byte, en un byte. */
const ROOT8 = Uint8Array.from(ROOT, byte)
/** El color de una imagen de 8 bits, a su tamaño. */
function tinted8(W: Uint32Array, n: number, stride: number, d: Uint8Array, k: number, alpha: Float32Array | null): void {
  if (k < 3) for (let i = 0, o = 0, q = 0; i < n; i++, o += stride, q += k) W[o] = ROOT8[d[q]] * 0x10101 + (alpha ? byte(alpha[i]) : 255) * 0x1000000
  else if (alpha) for (let i = 0, o = 0, q = 0; i < n; i++, o += stride, q += k) W[o] = ROOT8[d[q]] | (ROOT8[d[q + 1]] << 8) | (ROOT8[d[q + 2]] << 16) | (byte(alpha[i]) << 24)
  else for (let i = 0, o = 0, q = 0; i < n; i++, o += stride, q += k) W[o] = ROOT8[d[q]] | (ROOT8[d[q + 1]] << 8) | (ROOT8[d[q + 2]] << 16) | 0xff000000
}
/** De un nivel al siguiente cuando los dos lados son pares: lo mismo que la cuenta general de `packPhoto`, sin mirar los bordes. */
function halve(W: Uint32Array, from: number, to: number, pw: number, lw: number, lh: number, stride: number, data: boolean, slopes: boolean, clear: boolean): void {
  const line = pw * stride, two = stride * 2
  for (let y = 0; y < lh; y++) for (let x = 0, p = from + y * 2 * line, o = to + y * lw * stride; x < lw; x++, p += two, o += stride) {
    const c0 = W[p], c1 = W[p + stride], c2 = W[p + line], c3 = W[p + line + stride]
    if (clear) {
      const q0 = (c0 >>> 24) + 0.01, q1 = (c1 >>> 24) + 0.01, q2 = (c2 >>> 24) + 0.01, q3 = (c3 >>> 24) + 0.01, a = q0 + q1 + q2 + q3
      let out = Math.min(255, Math.round(a / 4)) << 24
      for (let s = 0; s < 24; s += 8) {
        const v0 = (c0 >>> s) & 255, v1 = (c1 >>> s) & 255, v2 = (c2 >>> s) & 255, v3 = (c3 >>> s) & 255
        out |= ((Math.sqrt((v0 * v0 * q0 + v1 * v1 * q1 + v2 * v2 * q2 + v3 * v3 * q3) / a) + 0.5) | 0) << s
      }
      W[o] = out >>> 0
    } else {
      const r0 = c0 & 255, r1 = c1 & 255, r2 = c2 & 255, r3 = c3 & 255, g0 = (c0 >>> 8) & 255, g1 = (c1 >>> 8) & 255, g2 = (c2 >>> 8) & 255, g3 = (c3 >>> 8) & 255, b0 = (c0 >>> 16) & 255, b1 = (c1 >>> 16) & 255, b2 = (c2 >>> 16) & 255, b3 = (c3 >>> 16) & 255
      W[o] = (((Math.sqrt((r0 * r0 + r1 * r1 + r2 * r2 + r3 * r3) / 4) + 0.5) | 0) | (((Math.sqrt((g0 * g0 + g1 * g1 + g2 * g2 + g3 * g3) / 4) + 0.5) | 0) << 8) | (((Math.sqrt((b0 * b0 + b1 * b1 + b2 * b2 + b3 * b3) / 4) + 0.5) | 0) << 16) | 0xff000000) >>> 0
    }
    if (data) {
      const e0 = W[p + 1], e1 = W[p + stride + 1], e2 = W[p + line + 1], e3 = W[p + line + stride + 1]
      W[o + 1] = ((((e0 & 255) + (e1 & 255) + (e2 & 255) + (e3 & 255) + 2) >> 2) | ((((e0 >>> 8) & 255) + ((e1 >>> 8) & 255) + ((e2 >>> 8) & 255) + ((e3 >>> 8) & 255) + 2) >> 2 << 8) | (((e0 >>> 16) + (e1 >>> 16) + (e2 >>> 16) + (e3 >>> 16) + 2) >> 2 << 16)) >>> 0
    }
    if (slopes) {
      const i = stride - 1, e0 = W[p + i] | 0, e1 = W[p + stride + i] | 0, e2 = W[p + line + i] | 0, e3 = W[p + line + stride + i] | 0
      W[o + i] = (((((e0 << 16) >> 16) + ((e1 << 16) >> 16) + ((e2 << 16) >> 16) + ((e3 << 16) >> 16) + 2) >> 2) & 0xffff | ((((e0 >> 16) + (e1 >> 16) + (e2 >> 16) + (e3 >> 16) + 2) >> 2) & 0xffff) << 16) >>> 0
    }
  }
}

/** ¿Se puede repetir sin que se vea la junta? Compara el salto entre bordes opuestos con el de dos filas vecinas. */
function fits(W: Uint32Array, w: number, h: number, stride: number): boolean {
  if (w < 8 || h < 8) return true
  const diff = (a: number, b: number): number => {
    const p = W[a * stride], q = W[b * stride]
    return Math.abs((p & 255) - (q & 255)) + Math.abs(((p >>> 8) & 255) - ((q >>> 8) & 255)) + Math.abs(((p >>> 16) & 255) - ((q >>> 16) & 255))
  }
  let seamX = 0, nearX = 0, seamY = 0, nearY = 0
  for (let y = 0; y < h; y++) {
    seamX += diff(y * w, y * w + w - 1)
    nearX += (diff(y * w, y * w + 1) + diff(y * w + w - 2, y * w + w - 1)) / 2
  }
  for (let x = 0; x < w; x++) {
    seamY += diff(x, (h - 1) * w + x)
    nearY += (diff(x, w + x) + diff((h - 2) * w + x, (h - 1) * w + x)) / 2
  }
  return seamX / h < 2.5 * (nearX / h) + 4 && seamY / w < 2.5 * (nearY / w) + 4
}
