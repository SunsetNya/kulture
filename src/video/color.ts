// De los colores de la pantalla (RGB de 8 bits) a los del vídeo (luz y dos diferencias de color, BT.709, de 16 a 235) y vuelta.

import type { Picture } from "./predict.ts"

// En enteros con 16 bits de decimales: el mismo resultado en cualquier máquina
const K = (v: number): number => Math.round(v * 65536)
const YR = K(0.2126 * 219 / 255), YG = K(0.7152 * 219 / 255), YB = K(0.0722 * 219 / 255)
const UR = K((-0.2126 / 1.8556) * 224 / 255), UG = K((-0.7152 / 1.8556) * 224 / 255), UB = -UR - UG
const VG = K((-0.7152 / 1.5748) * 224 / 255), VB = K((-0.0722 / 1.5748) * 224 / 255), VR = -VG - VB

/**
 * Pasa una imagen RGB o RGBA (sin transparencia: el alfa no se mira) a 4:2:0 y repite el borde hasta llenar macrobloques.
 * El color tiene la mitad de muestras en cada sentido; cada una cae sobre la columna par de la izquierda y entre las dos
 * filas, que es donde la ponen los que leen el vídeo: por eso en horizontal pesa 1-2-1 y no la media de dos.
 */
export function loadRGB(pic: Picture, px: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 3 | 4): void {
  const { ys, yo, cs, co } = pic.at, { y: Y, u: U, v: V } = pic, row = width * channels
  for (let y = 0, i = 0; y < height; y++) for (let x = 0, o = yo + y * ys; x < width; x++, i += channels, o++) Y[o] = (YR * px[i] + YG * px[i + 1] + YB * px[i + 2] + 1081344) >> 16
  const cw = (width + 1) >> 1, ch = (height + 1) >> 1
  for (let y = 0; y < ch; y++) {
    const a = y * 2 * row, b = Math.min(y * 2 + 1, height - 1) * row
    for (let x = 0, o = co + y * cs; x < cw; x++, o++) {
      const m = x * 2 * channels, l = x ? m - channels : m, r = x * 2 + 1 < width ? m + channels : m
      const R = px[a + l] + px[b + l] + 2 * (px[a + m] + px[b + m]) + px[a + r] + px[b + r]
      const G = px[a + l + 1] + px[b + l + 1] + 2 * (px[a + m + 1] + px[b + m + 1]) + px[a + r + 1] + px[b + r + 1]
      const B = px[a + l + 2] + px[b + l + 2] + 2 * (px[a + m + 2] + px[b + m + 2]) + px[a + r + 2] + px[b + r + 2]
      U[o] = (UR * R + UG * G + UB * B + 67371008) >> 19
      V[o] = (VR * R + VG * G + VB * B + 67371008) >> 19
    }
  }
  fill(pic, width, height)
}

/**
 * La misma imagen en NV12, que es como la quiere el codificador de Windows: la luz y, detrás, los dos colores alternados. Con un byte libre delante. El
 * ancho y el alto son pares.
 */
export function toNV12(px: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 3 | 4): Uint8Array {
  const n = width * height, out = new Uint8Array(1 + n + n / 2), cw = width / 2, r = new Int32Array(width + 2), g = new Int32Array(width + 2), b = new Int32Array(width + 2)
  for (let i = 0, o = 1; o <= n; i += channels, o++) out[o] = (YR * px[i] + YG * px[i + 1] + YB * px[i + 2] + 1081344) >> 16
  for (let y = 0, o = 1 + n, row = width * channels; y < height; y += 2) {
    // La suma de las dos filas, con el borde repetido a los lados
    for (let x = 1, i = y * row, j = i + row; x <= width; x++, i += channels, j += channels) (r[x] = px[i] + px[j]), (g[x] = px[i + 1] + px[j + 1]), (b[x] = px[i + 2] + px[j + 2])
    ;(r[0] = r[1]), (g[0] = g[1]), (b[0] = b[1])
    for (let c = 0, x = 1; c < cw; c++, x += 2, o += 2) {
      const R = r[x - 1] + 2 * r[x] + r[x + 1], G = g[x - 1] + 2 * g[x] + g[x + 1], B = b[x - 1] + 2 * b[x] + b[x + 1]
      out[o] = (UR * R + UG * G + UB * B + 67371008) >> 19
      out[o + 1] = (VR * R + VG * G + VB * B + 67371008) >> 19
    }
  }
  return out
}
/** De NV12 (con su byte delante) a los tres planos seguidos. */
export function fromNV12(nv: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height, q = n / 4, out = new Uint8Array(n + 2 * q)
  out.set(nv.subarray(1, 1 + n))
  for (let i = 0, a = 1 + n; i < q; i++, a += 2) (out[n + i] = nv[a]), (out[n + q + i] = nv[a + 1])
  return out
}

/** Lo mismo con una imagen que ya viene en 4:2:0: los tres planos seguidos, sin margen. */
export function loadYUV(pic: Picture, yuv: Uint8Array, width: number, height: number): void {
  const { ys, yo, cs, co } = pic.at, cw = (width + 1) >> 1, ch = (height + 1) >> 1, n = width * height
  for (let y = 0; y < height; y++) pic.y.set(yuv.subarray(y * width, y * width + width), yo + y * ys)
  for (let y = 0; y < ch; y++) {
    pic.u.set(yuv.subarray(n + y * cw, n + y * cw + cw), co + y * cs)
    pic.v.set(yuv.subarray(n + (ch + y) * cw, n + (ch + y) * cw + cw), co + y * cs)
  }
  fill(pic, width, height)
}

/** Repite la última columna y la última fila hasta llenar los macrobloques. */
function fill(pic: Picture, width: number, height: number): void {
  const { mw, mh, ys, yo, cs, co } = pic.at
  const spread = (p: Uint8Array, s: number, o: number, w: number, h: number, W: number, H: number) => {
    if (W > w) for (let y = 0; y < h; y++) p.fill(p[o + y * s + w - 1], o + y * s + w, o + y * s + W)
    for (let y = h; y < H; y++) p.copyWithin(o + y * s, o + (h - 1) * s, o + (h - 1) * s + W)
  }
  spread(pic.y, ys, yo, width, height, mw * 16, mh * 16)
  spread(pic.u, cs, co, (width + 1) >> 1, (height + 1) >> 1, mw * 8, mh * 8)
  spread(pic.v, cs, co, (width + 1) >> 1, (height + 1) >> 1, mw * 8, mh * 8)
}

/** Los tres planos seguidos, sin margen. */
export function toYUV(pic: Picture, width: number, height: number): Uint8Array {
  const { ys, yo, cs, co } = pic.at, cw = (width + 1) >> 1, ch = (height + 1) >> 1, n = width * height, out = new Uint8Array(n + 2 * cw * ch)
  for (let y = 0; y < height; y++) out.set(pic.y.subarray(yo + y * ys, yo + y * ys + width), y * width)
  for (let y = 0; y < ch; y++) {
    out.set(pic.u.subarray(co + y * cs, co + y * cs + cw), n + y * cw)
    out.set(pic.v.subarray(co + y * cs, co + y * cs + cw), n + (ch + y) * cw)
  }
  return out
}

/** De vuelta a RGB. El color se reparte entre sus vecinos según lo lejos que cae cada píxel. */
export function toRGB(pic: Picture, width: number, height: number): Uint8Array {
  const { ys, yo, cs, co } = pic.at, { y: Y, u: U, v: V } = pic, out = new Uint8ClampedArray(width * height * 3), cw = (width + 1) >> 1, ch = (height + 1) >> 1
  for (let y = 0, i = 0; y < height; y++) {
    // Dos filas de color, la de cerca pesa 3 y la otra 1; en horizontal, las columnas pares caen justo sobre una muestra
    const near = y >> 1, far = Math.max(0, Math.min(ch - 1, y & 1 ? near + 1 : near - 1)), a = co + near * cs, b = co + far * cs
    for (let x = 0; x < width; x++, i += 3) {
      const c = x >> 1, d = x & 1 ? Math.min(cw - 1, c + 1) : c
      const u = (3 * (U[a + c] + U[a + d]) + U[b + c] + U[b + d]) / 8 - 128, v = (3 * (V[a + c] + V[a + d]) + V[b + c] + V[b + d]) / 8 - 128
      const l = (Y[yo + y * ys + x] - 16) * (255 / 219)
      out[i] = l + v * (1.5748 * 255 / 224)
      out[i + 1] = l - u * (0.0722 * 1.8556 / 0.7152 * 255 / 224) - v * (0.2126 * 1.5748 / 0.7152 * 255 / 224)
      out[i + 2] = l + u * (1.8556 * 255 / 224)
    }
  }
  return new Uint8Array(out.buffer)
}
