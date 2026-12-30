// De dónde sale un bloque antes de corregirlo: de sus vecinos ya hechos (intra) o del fotograma anterior movido (inter).

// ---- Intra de 4×4

/**
 * Las orillas de un bloque de 4×4 en una tira: la columna de la izquierda de abajo arriba, la esquina y la fila de arriba
 * de izquierda a derecha, con los extremos repetidos. Todas las diagonales son medias de 2 o 3 seguidos de la tira.
 */
const E = new Uint8Array(15)
/** 0-13: medias de dos seguidos; 17-29: medias de tres (el del centro pesa doble). */
const F = new Uint8Array(32)
/** Para cada modo diagonal (3 a 8), qué media le toca a cada píxel. */
const PICK = Array.from({ length: 9 }, (_, mode) =>
  Uint8Array.from({ length: 16 }, (_, i) => {
    const x = i & 3, y = i >> 2, two = (k: number) => k, three = (k: number) => 16 + k
    if (mode === 3) return three(7 + x + y)
    if (mode === 4) return three(5 + x - y)
    if (mode === 5) {
      const z = 2 * x - y, k = 5 + x - (y >> 1)
      return z < -1 ? three(6 - y) : z & 1 ? three(k) : two(k)
    }
    if (mode === 6) {
      const z = 2 * y - x, k = y - (x >> 1)
      return z < -1 ? three(4 + x) : z & 1 ? three(5 - k) : two(4 - k)
    }
    if (mode === 7) return y & 1 ? three(7 + x + (y >> 1)) : two(6 + x + (y >> 1))
    if (mode === 8) {
      const z = x + 2 * y, k = y + (x >> 1)
      return z > 5 ? two(0) : z & 1 ? three(3 - k) : two(3 - k)
    }
    return 0
  }),
)

/** Lee las orillas del bloque que empieza en `o`. `corner`: hay fila de arriba a la derecha (si no, se repite el último). */
export function edges4(r: Uint8Array, o: number, s: number, left: boolean, top: boolean, corner: boolean): void {
  if (left) {
    E[4] = r[o - 1]
    E[3] = r[o - 1 + s]
    E[2] = r[o - 1 + 2 * s]
    E[0] = E[1] = r[o - 1 + 3 * s]
  }
  if (top) {
    const t = o - s
    E[6] = r[t]
    E[7] = r[t + 1]
    E[8] = r[t + 2]
    E[9] = r[t + 3]
    if (corner) {
      E[10] = r[t + 4]
      E[11] = r[t + 5]
      E[12] = r[t + 6]
      E[13] = E[14] = r[t + 7]
    } else E[10] = E[11] = E[12] = E[13] = E[14] = r[t + 3]
  }
  if (left && top) E[5] = r[o - s - 1]
  for (let k = 0; k < 14; k++) F[k] = (E[k] + E[k + 1] + 1) >> 1
  for (let k = 1; k < 14; k++) F[16 + k] = (E[k - 1] + 2 * E[k] + E[k + 1] + 2) >> 2
}
/** Qué modos se pueden usar según las orillas que haya: arriba 0, 3 y 7; izquierda 1 y 8; las dos, todos. */
export const allowed4 = (mode: number, left: boolean, top: boolean): boolean => mode === 2 || (mode === 0 || mode === 3 || mode === 7 ? top : mode === 1 || mode === 8 ? left : left && top)

/** Pinta el modo pedido con las orillas que leyó `edges4`. */
export function intra4(mode: number, left: boolean, top: boolean, p: Uint8Array, o: number, s: number): void {
  if (mode === 0)
    for (let y = 0; y < 4; y++, o += s) {
      p[o] = E[6]
      p[o + 1] = E[7]
      p[o + 2] = E[8]
      p[o + 3] = E[9]
    }
  else if (mode === 1) for (let y = 0; y < 4; y++, o += s) p[o] = p[o + 1] = p[o + 2] = p[o + 3] = E[4 - y]
  else if (mode === 2) {
    const l = E[1] + E[2] + E[3] + E[4], t = E[6] + E[7] + E[8] + E[9]
    const v = left && top ? (l + t + 4) >> 3 : left ? (l + 2) >> 2 : top ? (t + 2) >> 2 : 128
    for (let y = 0; y < 4; y++, o += s) p[o] = p[o + 1] = p[o + 2] = p[o + 3] = v
  } else {
    const k = PICK[mode]
    for (let i = 0; i < 16; i += 4, o += s) {
      p[o] = F[k[i]]
      p[o + 1] = F[k[i + 1]]
      p[o + 2] = F[k[i + 2]]
      p[o + 3] = F[k[i + 3]]
    }
  }
}

// ---- Intra de 16×16 y del color

const clip = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v)

/** Un plano inclinado que sigue las orillas: `n` = 16 (luz) u 8 (color). */
function plane(r: Uint8Array, o: number, s: number, p: Uint8Array, n: number): void {
  const h = n / 2, t = o - s, l = o - 1
  let H = 0, V = 0
  for (let i = 0; i < h; i++) {
    H += (i + 1) * (r[t + h + i] - r[t + h - 2 - i])
    V += (i + 1) * (r[l + (h + i) * s] - r[l + (h - 2 - i) * s])
  }
  const k = n === 16 ? 5 : 34, b = (k * H + 32) >> 6, c = (k * V + 32) >> 6
  let row = 16 * (r[l + (n - 1) * s] + r[t + n - 1]) + 16 - (h - 1) * (b + c)
  for (let y = 0, d = 0; y < n; y++, row += c) for (let x = 0, v = row; x < n; x++, v += b) p[d++] = clip(v >> 5)
}

/** Pinta en `p` (16×16) la predicción de la luz. Modos: 0 vertical, 1 horizontal, 2 media, 3 plano. */
export function intra16(mode: number, r: Uint8Array, o: number, s: number, left: boolean, top: boolean, p: Uint8Array): void {
  if (mode === 0) for (let y = 0; y < 256; y += 16) for (let x = 0; x < 16; x++) p[y + x] = r[o - s + x]
  else if (mode === 1) for (let y = 0; y < 16; y++) p.fill(r[o - 1 + y * s], y * 16, y * 16 + 16)
  else if (mode === 2) {
    let t = 0, l = 0
    if (top) for (let x = 0; x < 16; x++) t += r[o - s + x]
    if (left) for (let y = 0; y < 16; y++) l += r[o - 1 + y * s]
    p.fill(left && top ? (l + t + 16) >> 5 : left || top ? (l + t + 8) >> 4 : 128)
  } else plane(r, o, s, p, 16)
}

/** Pinta en `p` (8×8) la predicción de un color. Modos: 0 media (de cada cuarto), 1 horizontal, 2 vertical, 3 plano. */
export function intraChroma(mode: number, r: Uint8Array, o: number, s: number, left: boolean, top: boolean, p: Uint8Array): void {
  if (mode === 3) return plane(r, o, s, p, 8)
  if (mode === 2) {
    for (let y = 0; y < 64; y += 8) for (let x = 0; x < 8; x++) p[y + x] = r[o - s + x]
    return
  }
  if (mode === 1) {
    for (let y = 0; y < 8; y++) p.fill(r[o - 1 + y * s], y * 8, y * 8 + 8)
    return
  }
  for (let q = 0; q < 4; q++) {
    const qx = (q & 1) * 4, qy = (q >> 1) * 4
    let t = 0, l = 0
    if (top) for (let x = 0; x < 4; x++) t += r[o - s + qx + x]
    if (left) for (let y = 0; y < 4; y++) l += r[o - 1 + (qy + y) * s]
    // Los cuartos de fuera de la diagonal prefieren la orilla que tocan
    const both = left && top && (q === 0 || q === 3), useTop = q === 2 ? !left : top
    const v = both ? (t + l + 4) >> 3 : !left && !top ? 128 : useTop ? (t + 2) >> 2 : (l + 2) >> 2
    for (let y = 0; y < 4; y++) p.fill(v, (qy + y) * 8 + qx, (qy + y) * 8 + qx + 4)
  }
}
export const allowed16 = (mode: number, left: boolean, top: boolean): boolean => mode === 2 || (mode === 0 ? top : mode === 1 ? left : left && top)
export const allowedChroma = (mode: number, left: boolean, top: boolean): boolean => mode === 0 || (mode === 2 ? top : mode === 1 ? left : left && top)

// ---- El fotograma de referencia, con aire alrededor para que un bloque pueda venir de fuera

/** Píxeles de margen por cada lado en la luz (en el color, la mitad). */
export const PAD = 32
/** Cuánto puede salirse del cuadro un bloque: lo que cabe en el margen con las 3 muestras que pide el filtro. */
export const OUT = 24

export type Layout = {
  /** Macrobloques a lo ancho y a lo alto. */
  readonly mw: number
  readonly mh: number
  /** Lo que mide una fila con su margen, y dónde empieza el primer píxel: luz y color. */
  readonly ys: number
  readonly yo: number
  readonly cs: number
  readonly co: number
}
export const layout = (width: number, height: number): Layout => {
  const mw = Math.ceil(width / 16), mh = Math.ceil(height / 16), ys = mw * 16 + 2 * PAD, cs = mw * 8 + PAD
  return { mw, mh, ys, yo: PAD * ys + PAD, cs, co: (PAD / 2) * cs + PAD / 2 }
}

const TILE = 32

/** Un fotograma en 4:2:0 con su margen y, si hace falta, sus medios píxeles, que se calculan por baldosas cuando alguien los pide. */
export class Picture {
  readonly at: Layout
  readonly y: Uint8Array
  readonly u: Uint8Array
  readonly v: Uint8Array
  /** Las mismas muestras, para escribir recortando a 0-255. */
  readonly yc: Uint8ClampedArray
  readonly uc: Uint8ClampedArray
  readonly vc: Uint8ClampedArray
  /** Medio píxel a la derecha, abajo y en diagonal. */
  h: Uint8Array | null
  d: Uint8Array | null
  c: Uint8Array | null
  tiles: Uint8Array
  tw: number

  constructor(at: Layout) {
    this.at = at
    const ny = at.ys * (at.mh * 16 + 2 * PAD), nc = at.cs * (at.mh * 8 + PAD)
    this.y = new Uint8Array(ny)
    this.u = new Uint8Array(nc)
    this.v = new Uint8Array(nc)
    this.yc = new Uint8ClampedArray(this.y.buffer)
    this.uc = new Uint8ClampedArray(this.u.buffer)
    this.vc = new Uint8ClampedArray(this.v.buffer)
    this.h = this.d = this.c = null
    this.tw = Math.ceil(at.ys / TILE)
    this.tiles = new Uint8Array(this.tw * Math.ceil((at.mh * 16 + 2 * PAD) / TILE))
  }

  /** Repite los bordes hacia fuera y olvida los medios píxeles: el fotograma ya está terminado y va a servir de referencia. */
  seal(): void {
    const { mw, mh, ys, yo, cs, co } = this.at
    const spread = (p: Uint8Array, s: number, o: number, w: number, h: number, pad: number) => {
      for (let y = 0; y < h; y++) {
        const a = o + y * s
        p.fill(p[a], a - pad, a)
        p.fill(p[a + w - 1], a + w, a + w + pad)
      }
      const first = o - pad, last = first + (h - 1) * s
      for (let y = 1; y <= pad; y++) {
        p.copyWithin(first - y * s, first, first + s)
        p.copyWithin(last + y * s, last, last + s)
      }
    }
    spread(this.y, ys, yo, mw * 16, mh * 16, PAD)
    spread(this.u, cs, co, mw * 8, mh * 8, PAD / 2)
    spread(this.v, cs, co, mw * 8, mh * 8, PAD / 2)
    this.tiles.fill(0)
  }

  /** Calcula los medios píxeles que falten en un rectángulo (en píxeles de la imagen; puede salirse hacia el margen). */
  halves(x0: number, y0: number, x1: number, y1: number): void {
    const { tw, tiles } = this
    const a = (x0 + PAD) >> 5, b = (x1 + PAD) >> 5, c = (y0 + PAD) >> 5, e = (y1 + PAD) >> 5
    for (let ty = c; ty <= e; ty++) for (let tx = a; tx <= b; tx++) if (!tiles[ty * tw + tx]) this.tile(tx, ty)
  }

  private tile(tx: number, ty: number): void {
    const { y: p, at: { ys: s, mh } } = this
    if (!this.h) (this.h = new Uint8Array(p.length)), (this.d = new Uint8Array(p.length)), (this.c = new Uint8Array(p.length))
    const H = this.h, D = this.d!, C = this.c!
    this.tiles[ty * this.tw + tx] = 1
    const x0 = Math.max(2, tx * TILE), x1 = Math.min(s - 3, tx * TILE + TILE), y0 = Math.max(2, ty * TILE), y1 = Math.min(mh * 16 + 2 * PAD - 3, ty * TILE + TILE), w = x1 - x0
    for (let y = y0 - 2; y < y1 + 3; y++) {
      const o = y * s, t = (y - y0 + 2) * TILE, inside = y >= y0 && y < y1
      for (let x = 0; x < w; x++) {
        const i = o + x0 + x, v = p[i - 2] + p[i + 3] - 5 * (p[i - 1] + p[i + 2]) + 20 * (p[i] + p[i + 1])
        HALF[t + x] = v
        if (inside) {
          const n = (v + 16) >> 5
          H[i] = n < 0 ? 0 : n > 255 ? 255 : n
        }
      }
    }
    for (let y = y0; y < y1; y++) {
      const o = y * s, t = (y - y0 + 2) * TILE
      for (let x = 0; x < w; x++) {
        const i = o + x0 + x, k = t + x
        const v = (p[i - 2 * s] + p[i + 3 * s] - 5 * (p[i - s] + p[i + 2 * s]) + 20 * (p[i] + p[i + s]) + 16) >> 5
        D[i] = v < 0 ? 0 : v > 255 ? 255 : v
        const m = (HALF[k - 2 * TILE] + HALF[k + 3 * TILE] - 5 * (HALF[k - TILE] + HALF[k + 2 * TILE]) + 20 * (HALF[k] + HALF[k + TILE]) + 512) >> 10
        C[i] = m < 0 ? 0 : m > 255 ? 255 : m
      }
    }
  }
}
const HALF = new Int32Array((TILE + 5) * TILE)

/** De dónde sale un trozo movido: de un plano (`a` desde `i`) o de la media de dos (y `b` desde `j`), que son los que dicen `aim`. */
export const spot: { a: Uint8Array; i: number; b: Uint8Array | null; j: number } = { a: E, i: 0, b: null, j: 0 }
/** Apunta `spot` al trozo de la luz que está en (x, y) movido (mx, my) cuartos de píxel. Los medios píxeles que use tienen que estar hechos. */
export function aim(r: Picture, x: number, y: number, mx: number, my: number): void {
  const s = r.at.ys, fx = mx & 3, fy = my & 3, at = r.at.yo + (y + (my >> 2)) * s + x + (mx >> 2)
  // Cada cuarto de píxel es la media de las dos muestras enteras o medias que tiene más cerca
  const down = at + (fy === 3 ? s : 0), right = at + (fx === 3 ? 1 : 0)
  spot.i = at
  spot.b = null
  if (fy === 0) {
    spot.a = fx === 0 ? r.y : r.h!
    if (fx & 1) (spot.b = r.y), (spot.j = right)
  } else if (fx === 0) {
    spot.a = r.d!
    if (fy & 1) (spot.b = r.y), (spot.j = down)
  } else if (fx === 2) {
    spot.a = r.c!
    if (fy & 1) (spot.b = r.h!), (spot.j = down)
  } else {
    spot.a = r.d!
    spot.i = right
    spot.b = fy === 2 ? r.c! : r.h!
    spot.j = fy === 2 ? at : down
  }
}
/** Copia ese trozo, de w×h, en `p`. */
export function moveLuma(r: Picture, x: number, y: number, mx: number, my: number, w: number, h: number, p: Uint8Array, o: number, ps: number): void {
  if ((mx | my) & 3) r.halves(x + (mx >> 2), y + (my >> 2), x + (mx >> 2) + w, y + (my >> 2) + h)
  aim(r, x, y, mx, my)
  if (spot.b) mean(spot.a, spot.i, spot.b, spot.j, r.at.ys, w, h, p, o, ps)
  else copy(spot.a, spot.i, r.at.ys, w, h, p, o, ps)
}
function copy(a: Uint8Array, i: number, s: number, w: number, h: number, p: Uint8Array, o: number, ps: number): void {
  for (let y = 0; y < h; y++, i += s, o += ps) for (let x = 0; x < w; x++) p[o + x] = a[i + x]
}
function mean(a: Uint8Array, i: number, b: Uint8Array, j: number, s: number, w: number, h: number, p: Uint8Array, o: number, ps: number): void {
  for (let y = 0; y < h; y++, i += s, j += s, o += ps) for (let x = 0; x < w; x++) p[o + x] = (a[i + x] + b[j + x] + 1) >> 1
}

/** Lo mismo con un color: `x`, `y` y el tamaño en píxeles del color; el movimiento es el de la luz, que aquí son octavos. */
export function moveChroma(a: Uint8Array, at: Layout, x: number, y: number, mx: number, my: number, w: number, h: number, p: Uint8Array, o: number, ps: number): void {
  const s = at.cs, fx = mx & 7, fy = my & 7
  let i = at.co + (y + (my >> 3)) * s + x + (mx >> 3)
  if (fx === 0 && fy === 0) return copy(a, i, s, w, h, p, o, ps)
  const A = (8 - fx) * (8 - fy), B = fx * (8 - fy), C = (8 - fx) * fy, D = fx * fy
  for (let r = 0; r < h; r++, i += s, o += ps) for (let c = 0; c < w; c++) p[o + c] = (A * a[i + c] + B * a[i + c + 1] + C * a[i + s + c] + D * a[i + s + c + 1] + 32) >> 6
}
