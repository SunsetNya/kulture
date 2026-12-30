// Las imágenes del laboratorio: cuatro números por punto, el color ya multiplicado por lo que tapa. En luz (lineal, sin tope) o en pantalla (como se ve, con la
// curva puesta). Aquí está lo que mide una, cómo se piden sitio y tamaño, y cómo se lee un punto de en medio.

/** Una imagen de trabajo. `screen`: ya lleva la curva y va como se ve en pantalla (de 0 a 1 con la gamma de sRGB); si no, es luz. */
export type Plate = {
  readonly w: number
  readonly h: number
  readonly d: Float32Array
  screen: boolean
  /** A cuántos metros está cada punto, si se sabe. Infinito donde no hay nada. */
  depth?: Float32Array | null
  /** Lo que la curva no alcanza a dar del fondo que se pidió (un verde puro): se suma después de ella. Cuatro números por punto, en luz de pantalla. */
  rest?: Float32Array | null
}
/** Las medidas se piden en puntos de una imagen de 1080 de alto: el mismo retoque se ve igual en grande y en pequeño. */
export const pointsIn = (h: number): number => h / 1080

/** Un punto cualquiera, entre los cuatro que tiene alrededor. Fuera no hay nada, o se repite el borde (`edge`). */
export function readAt(p: { w: number; h: number; d: Float32Array }, x: number, y: number, out: Float64Array, edge: boolean): void {
  const { w, h, d } = p
  if (edge) {
    x = x < 0 ? 0 : x > w - 1 ? w - 1 : x
    y = y < 0 ? 0 : y > h - 1 ? h - 1 : y
  } else if (!(x > -1 && y > -1 && x < w && y < h)) return void out.fill(0)
  const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0
  let r = 0, g = 0, b = 0, a = 0
  for (let j = 0; j < 2; j++) {
    const yy = y0 + j, q = j ? v : 1 - v
    if (yy < 0 || yy >= h || q === 0) continue
    for (let i = 0; i < 2; i++) {
      const xx = x0 + i, k = q * (i ? u : 1 - u)
      if (xx < 0 || xx >= w || k === 0) continue
      const o = (yy * w + xx) * 4
      r += d[o] * k; g += d[o + 1] * k; b += d[o + 2] * k; a += d[o + 3] * k
    }
  }
  out[0] = r; out[1] = g; out[2] = b; out[3] = a
}
/** Con dieciséis puntos (Catmull y Rom): al girar o agrandar no se emborrona. */
export function readSharp(p: { w: number; h: number; d: Float32Array }, x: number, y: number, out: Float64Array, edge: boolean): void {
  const { w, h, d } = p, x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0
  if (u < 1e-6 && v < 1e-6) return readAt(p, x0, y0, out, edge)
  let r = 0, g = 0, b = 0, a = 0, lo = Infinity, hi = -Infinity
  for (let j = -1; j < 3; j++) {
    const q = spline(v, j)
    let yy = y0 + j
    if (edge) yy = yy < 0 ? 0 : yy >= h ? h - 1 : yy
    else if (yy < 0 || yy >= h) continue
    for (let i = -1; i < 3; i++) {
      let xx = x0 + i
      if (edge) xx = xx < 0 ? 0 : xx >= w ? w - 1 : xx
      else if (xx < 0 || xx >= w) continue
      const k = q * spline(u, i), o = (yy * w + xx) * 4
      r += d[o] * k; g += d[o + 1] * k; b += d[o + 2] * k; a += d[o + 3] * k
      if ((i === 0 || i === 1) && (j === 0 || j === 1)) { if (d[o + 3] < lo) lo = d[o + 3]; if (d[o + 3] > hi) hi = d[o + 3] }
    }
  }
  out[0] = r > 0 ? r : 0
  out[1] = g > 0 ? g : 0
  out[2] = b > 0 ? b : 0
  // Lo que tapa no se pasa de lo que tapan los de al lado: un borde con halo se notaría encima de otra imagen
  out[3] = lo === Infinity ? (a < 0 ? 0 : a > 1 ? 1 : a) : a < lo ? lo : a > hi ? hi : a
}
const spline = (t: number, i: number): number => {
  const x = Math.abs(t - i)
  return x < 1 ? 1 + x * x * (1.5 * x - 2.5) : x < 2 ? 2 + x * (-4 + x * (2.5 - 0.5 * x)) : 0
}
/** De luz a pantalla y al revés, con la curva exacta de sRGB; por encima de 1 sigue, para no perder lo que se pase. */
export const toScreen = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
export const toLight = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
export const lumOf = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
/** De 0 a 1 entre dos valores, sin esquinas. */
export const easeIn = (a: number, b: number, x: number): number => { const t = a === b ? (x < a ? 0 : 1) : clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t) }
