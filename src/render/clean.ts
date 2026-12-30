// Parar donde ya está limpio. A una pared lisa le bastan treinta muestras y la penumbra de una silla pide mil: después de unas cuantas para todos, se mira punto a
// punto cuánto baila todavía la imagen, a ojo, y solo se sigue donde baila más de lo que se pide. Gemelo de src/gpu/wgsl/clean.wgsl.
//
// Lo que baila sale de las propias muestras: su varianza, entre cuántas son. En un solo punto esa cuenta también baila, así que se mira en cinco por cinco. En un
// canto no basta: lo que falta ahí es saber cuánto del punto tapa cada cosa, y eso mejora con los sitios mirados y no con la luz. Entre dos cosas, se cuenta por lo que
// cambia la imagen de un punto al de al lado; contra el fondo, por lo que tapa: lo que falla la media de `n` sitios bien repartidos está medido, y es bastante menos
// que al azar. En un borde borroso (desenfoque, estela) falla más que en uno vivo, y ocupa miles de puntos.

import { type Film, SEEN_STRIDE, STILL } from "./types.ts"

/** Muestras para todos antes de mirar, y cuánto se multiplican en cada vuelta: mirar cuesta muy poco, y con muchas vueltas pocos puntos se pasan. */
export const FIRST = 32, GROW = 1.6
/** Lo que falla lo que tapa un punto: BLUR · √(a · (1 − a)) · n^−SOFT si todo alrededor está a medias, y ^−SHARP en un canto vivo. */
export const BLUR = 0.68, SOFT = 0.665, SHARP = 0.8
/** Si luego se quita el ruido: cuánto más se nota lo que baila lo que tapa un punto que lo que baila su luz (por la red pasa la luz, y eso no), y un canto que un liso. Lo que da, medido, menos error a igual tiempo. */
export const VEIL = 8, EDGE = 2
/** Lo que hay detrás, a ojo (0..1; −1, no se sabe), y esos pesos. `wide`: hay luz que llega a chispazos (cáusticas), y se mira también más lejos. */
export type Behind = { back: number; veil: number; edge: number; wide?: boolean }
/**
 * Con cáusticas, cuántos puntos hay de un sitio a otro de los que se miran alrededor, y cuántos a cada lado. Un trozo pequeño al que aún no le ha tocado ningún chispazo sale oscuro y quieto: por
 * sí solo parece limpio, se dejaba ahí, y quedaban gusanos oscuros entre sus vecinos. Si a su alrededor baila, no ha acabado.
 */
export const FAR = 4, REACH = 4
export const UNKNOWN: Behind = { back: -1, veil: 1, edge: 1 }
/** Con tantos puntos a medias de los veinticinco de alrededor, es un borde borroso: uno vivo toca cinco o seis. */
export const AROUND = 8
/** Cuánto baila lo que se ve por no saber del todo lo que se tapa: `open`, a · (1 − a); `soft`, si es un borde borroso; `q`, cómo se ve lo de delante; `n`, los sitios mirados. */
export const veiled = (open: number, soft: boolean, q: number, n: number, { back, veil }: Behind): number => (open > 0 ? BLUR * Math.sqrt(open) * Math.pow(n, soft ? -SOFT : -SHARP) * veil * (back < 0 ? 0.6 : Math.abs(back - 0.5 * q)) : 0)
/** La parte de la imagen que se puede quedar sin acabar, con 64 muestras. */
const REST = 3e-4

const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b
const slope = (x: number): number => { const v = Math.max(x, 0) + 0.01; return 0.5 / (Math.sqrt(v) * (1 + v) ** 1.5) }

/** El siguiente número de muestras: de tantas en tantas como salgan del mismo sitio. */
export const nextRound = (done: number, of: number, split = 1): number => Math.min(of, Math.max(done + split * 2, Math.ceil((done * GROW) / (split * 2)) * split * 2))
/**
 * ¿Se deja ya, con estos por acabar? Las muestras de un punto van una detrás de otra: mil más tardan lo mismo para diez puntos que para diez mil. Al principio se
 * acaba con casi todos; cuantas más llevan, más se dejan, que son chispas sueltas, y de esas se ocupa quien quita el ruido.
 */
export const enough = (going: number, n: number, samples: number, noise: number): boolean => (noise <= STILL ? !going : going <= n * REST * Math.max(1, samples / 64))

/** Mira los puntos que siguen y da por acabados (`film.ended`) los que ya bailan menos que `noise`. Devuelve cuántos siguen. */
export function judge(film: Film, samples: number, noise: number, gain: number, floor: boolean, split = 1, behind: Behind = UNKNOWN): number {
  const { width: w, height: h, colorA, colorB, lum2, alpha, shadowNum: num, shadowDen: den } = film, ended = film.ended!, n = w * h, l = new Float32Array(n), v = new Float32Array(n), left = floor ? new Float32Array(n) : null, out: number[] = []
  for (let i = 0, k = 0; i < n; i++, k += 3) {
    l[i] = lum(colorA[k] + colorB[k], colorA[k + 1] + colorB[k + 1], colorA[k + 2] + colorB[k + 2]) / samples
    v[i] = Math.max(0, lum2[i] / samples - l[i] * l[i]) / samples
    if (left) { const open = den[k] + den[k + 1] + den[k + 2]; left[i] = open > 1e-9 ? Math.min((num[k] + num[k + 1] + num[k + 2]) / open, 4) : -1 }
  }
  const at = (x: number, y: number): number => (y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)
  let going = 0
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (ended[i]) continue
    let L = 0, V = 0, low = Infinity, high = 0, half = 0, open = 0, s = 0, m = 0
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const j = at(x + dx, y + dy)
      L += l[j] / 25
      V += v[j] / 25
      const a = alpha[j] / samples
      if (a > 0 && a < 1) (half++, (open += (a * (1 - a)) / 25))
      if (dx > -2 && dx < 2 && dy > -2 && dy < 2) {
        const d = l[j] * gain, q = Math.sqrt(d / (1 + d))
        low = Math.min(low, q)
        high = Math.max(high, q)
      }
      if (left) { const a = left[j], b = left[at(x + dx + 1, y + dy)]; if (a >= 0 && b >= 0) (s += (a - b) ** 2), m++ }
    }
    let wide = 0
    if (behind.wide) {
      let V2 = 0, L2 = 0
      const many = (2 * REACH + 1) ** 2
      for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) { const j = at(x + dx * FAR, y + dy * FAR); L2 += l[j] / many; V2 += v[j] / many }
      wide = Math.sqrt(V2) * gain * slope(L2 * gain)
    }
    const a = alpha[i] / samples, d = a > 0 ? (l[i] / a) * gain : 0, e = Math.max(wide, Math.sqrt(V) * gain * slope(L * gain), (0.4 * (high - low) * split * behind.edge) / samples, veiled(half < AROUND ? a * (1 - a) : Math.max(open, a * (1 - a)), half >= AROUND, Math.sqrt(d / (1 + d)), samples / split, behind), m ? 0.35 * Math.sqrt((0.5 * s) / m) : 0)
    if (e < noise) out.push(i)
    else going++
  }
  for (const i of out) ended[i] = samples
  return going
}
/** A los que ya no reciben más, lo sumado se les estira de `from` muestras a `to`: así toda la película va como si llevaran las mismas. `sums`: de cada punto de las partes, qué números son sumas. */
export function stretch(film: Film, from: number, to: number, sums: readonly number[], stride: number): void {
  const ended = film.ended!, k = to / from, { parts } = film
  for (let i = 0; i < ended.length; i++) {
    if (!ended[i]) continue
    for (const a of [film.colorA, film.colorB, film.albedo, film.normal, film.shadowNum, film.shadowDen, ...(film.bg ? [film.bg] : [])]) for (let c = i * 3; c < i * 3 + 3; c++) a[c] *= k
    film.depth[i] *= k
    film.lum2[i] *= k
    film.alpha[i] *= k
    if (parts) for (const c of sums) parts[i * stride + c] *= k
    if (film.seen) for (let c = i * SEEN_STRIDE; c < (i + 1) * SEEN_STRIDE; c++) film.seen[c] *= k
  }
}
/** Cuántas muestras han recibido de media. */
export function meanOf(ended: ArrayLike<number>, samples: number): number {
  let s = 0
  for (let i = 0; i < ended.length; i++) s += ended[i] || samples
  return s / Math.max(1, ended.length)
}
