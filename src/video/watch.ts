// Un vídeo contado en números. Quien lo pide suele ser una IA, que no puede verlo: de cada fotograma se apunta cuánta luz tiene, cuánto
// cambia respecto al anterior, cuánto parpadea y dónde está cada protagonista; de ahí salen los avisos (un salto, un parpadeo, alguien
// que se sale del cuadro) y los fotogramas que merece la pena enseñar en una hoja: no a ciegas, sino repartidos por lo que cambia.

import { Canvas } from "../look/png.ts"
import { r3 } from "../math/vec.ts"

/** Lo que se ve de alguien en un fotograma: su caja en píxeles y cuántos ocupa. */
export type Seen = { readonly id: string; readonly px: readonly [number, number, number, number]; readonly pixels: number }
export type Note = {
  /** El segundo de la escena. */
  t: number
  /** Luz media de la imagen, y qué parte está en negro o quemada (0 a 1). */
  light: number
  dark: number
  burnt: number
  /** De cada protagonista, qué parte de la imagen ocupa, y si lo corta el borde. */
  cast: { [id: string]: readonly [share: number, cut: boolean] }
  /** Es una imagen que ya estaba en la carpeta: no se sabe qué hay en ella. */
  blind?: true
}
export type Problem = { what: string; t: number; to?: number; objects?: string[]; why: string; try?: object }
/** Con qué se ha hecho: para decir cómo arreglar lo que no esté bien. */
export type Made = { fps: number; loop: boolean; ev?: number; more?: object; /** Cuántos fotogramas dura cada dibujo, si va a doses o a treses. */ hold?: number }

/** Lo que ocupan como mucho todas las miniaturas, y lo que mide de ancho la mayor. */
const ROOM = 96e6, WIDEST = 400
/** El ancho al que se comparan dos fotogramas: el grano se promedia y queda lo que se nota. */
const NEAR = 160
/** Lo que cambia un píxel, en escalones de 255, a partir de lo cual no es ruido sino algo que ha pasado por delante. */
const BLINK = 14

export class Watch {
  readonly width: number
  readonly height: number
  /** Lo que mide una miniatura. */
  readonly tw: number
  readonly th: number
  readonly notes: Note[] = []
  readonly thumbs: Uint8Array[] = []
  /** Cuánto cambia cada uno respecto al anterior: la media de lo que cambia cada píxel (0 a 1). */
  readonly change: number[] = []
  /** Lo que va y vuelve entre el de antes, este y el siguiente (0 a 1). */
  readonly flicker: number[] = []
  /** Fotogramas en los que se cambia de cámara: ahí es normal que cambie todo. */
  private readonly cuts: ReadonlySet<number>
  /** Los dos últimos y el primero, en pequeño. */
  private near: { first: Uint8Array; a: Uint8Array; b: Uint8Array } | null = null

  /** Fotogramas en los que cambia a propósito: un fundido, un rótulo que entra. */
  private readonly meant: ReadonlySet<number>

  constructor(width: number, height: number, frames: number, cuts: Iterable<number> = [], meant: ReadonlySet<number> = new Set()) {
    this.meant = meant
    this.cuts = new Set(cuts)
    this.width = width
    this.height = height
    this.tw = Math.max(16, Math.min(width, WIDEST, Math.floor(Math.sqrt((ROOM / 3 / Math.max(1, frames)) * (width / height)))))
    this.th = Math.max(1, Math.round((height * this.tw) / width))
  }

  /** Apunta el siguiente fotograma, en RGBA o RGB de 8 bits. `cast`: lo que se ve de cada protagonista. */
  add(t: number, px: ArrayLike<number>, channels: 3 | 4, cast: readonly Seen[] | null): { note: Note; thumb: Uint8Array } {
    const { width: w, height: h } = this, n = w * h, { thumb, ...light } = glance(px, w, h, channels, this.tw, this.th)
    const note: Note = { t, ...light, ...(cast ? {} : { blind: true }), cast: Object.fromEntries((cast ?? []).map((s) => [s.id, [s.pixels / n, s.pixels > 0 && (s.px[0] <= 0 || s.px[1] <= 0 || s.px[2] >= w - 1 || s.px[3] >= h - 1)] as const])) }
    this.push(note, thumb)
    return { note, thumb }
  }
  /** Uno que ya estaba apuntado de antes. */
  push(note: Note, thumb: Uint8Array): void {
    const small = this.tw > NEAR ? shrink(thumb, this.tw, this.th, 3, NEAR, Math.max(1, Math.round((this.th * NEAR) / this.tw))) : thumb, { near } = this, i = this.notes.length
    this.notes.push(note)
    this.thumbs.push(thumb)
    this.change.push(near ? mean(near.b, small) : 0)
    this.flicker.push(0)
    if (near && i > 1 && !this.cuts.has(i) && !this.cuts.has(i - 1) && !this.meant.has(i) && !this.meant.has(i - 1)) this.flicker[i - 1] = wobble(near.a, near.b, small)
    this.near = { first: near?.first ?? small, a: near?.b ?? small, b: small }
  }

  /** Los que cuentan el vídeo: el primero, el último y los de en medio repartidos por lo que va cambiando. */
  chosen(count = 8): number[] {
    const n = this.notes.length
    if (n <= count) return this.notes.map((_, i) => i)
    // Un corte vale por el plano al que da paso, no por todo lo que cambia de golpe. Y un poco de tiempo en la mezcla: si la mitad está
    // quieta, también se enseña
    const usual = this.change.reduce((s, x, i) => s + (this.cuts.has(i) ? 0 : x), 0), worth = this.change.map((x, i) => (this.cuts.has(i) ? usual / (count - 1) : x)), total = worth.reduce((s, x) => s + x, 0), out = [0]
    for (let i = 1, sum = 0, k = 1; i < n - 1 && k < count - 1; i++) {
      sum += (total > 0 ? 0.7 * (worth[i] / total) : 0) + (total > 0 ? 0.3 : 1) / n
      if (sum < k / (count - 1)) continue
      out.push(i)
      k = Math.max(k + 1, Math.floor(sum * (count - 1)) + 1)
    }
    out.push(n - 1)
    return out
  }
  /** El fotograma más cercano a cada uno de esos segundos. */
  nearest(times: readonly number[]): number[] {
    return [...new Set(times.map((t) => this.notes.reduce((best, x, i) => (Math.abs(x.t - t) < Math.abs(this.notes[best].t - t) ? i : best), 0)))]
  }

  /** La hoja: esos fotogramas, cada uno con su segundo. */
  sheet(pick: readonly number[]): Canvas {
    const { tw, th } = this, cols = pick.length <= 3 ? Math.max(1, pick.length) : pick.length === 4 ? 2 : pick.length <= 6 ? 3 : 4, rows = Math.max(1, Math.ceil(pick.length / cols)), k = Math.max(1, Math.round(WIDEST / tw))
    const W = tw * k, H = th * k, out = new Canvas(cols * W + (cols - 1) * 2, rows * H + (rows - 1) * 2, [16, 18, 22])
    pick.forEach((f, i) => {
      const one = new Canvas(W, H)
      grow(this.thumbs[f], tw, th, one.px, k)
      one.text(`${this.notes[f].t.toFixed(2)} s`, 8, 6, [255, 255, 255], [16, 18, 22])
      out.paste(one, (i % cols) * (W + 2), Math.floor(i / cols) * (H + 2))
    })
    return out
  }

  /** Lo que se puede decir sin verlo. */
  report({ fps, loop, ev, more, hold = 1 }: Made): { light: object; motion: object; problems: Problem[] } {
    const { notes, flicker, cuts } = this, change = this.change.map((x, i) => (cuts.has(i) ? 0 : x)), n = notes.length, problems: Problem[] = [], at = (i: number): number => r3(notes[i].t), usual = middle(change.slice(1))
    let toma = 0
    const shotOf = change.map((_, i) => (cuts.has(i) ? ++toma : toma))
    change.forEach((x, i) => {
      if (!i || cuts.has(i) || this.meant.has(i)) return
      // Un salto: de uno a otro cambia mucho más que entre los de alrededor
      // En un dibujo a doses solo se compara un dibujo nuevo con los otros de su toma: los fotogramas repetidos cambian siempre menos
      const around = middle(change.filter((_, j) => j && j !== i && !cuts.has(j) && Math.abs(j - i) <= 5 * hold && (hold === 1 || ((j - i) % hold === 0 && shotOf[j] === shotOf[i]))))
      // Si los dos siguientes, o los dos de antes, también cambian mucho, es algo que se mueve deprisa: arranca o frena
      const busy = (a: number, b: number): boolean => (change[a] ?? 0) > x / 3 && (change[b] ?? 0) > x / 3
      if (busy(i + hold, i + 2 * hold) || busy(i - hold, i - 2 * hold)) return
      if (n > 4 && x > 0.002 && x > 6 * Math.max(around, 0.0004)) problems.push({ what: "salta", t: at(i), why: `En un solo fotograma la imagen cambia ${Math.round(x / Math.max(around, 0.0004))} veces más que en los de al lado: algo cambia de golpe (de sitio, de luz o de cámara).` })
    })
    if (loop && n > 4) {
      const seam = mean(this.near!.b, this.near!.first)
      if (seam > 0.002 && seam > 4 * Math.max(usual, 0.0004)) problems.push({ what: "no empalma", t: at(n - 1), why: "Del último fotograma al primero hay un tirón: al repetirse se notará." })
    }
    const worst = flicker.reduce((b, x, i) => (x > flicker[b] ? i : b), 0)
    if (n > 4 && middle(flicker.slice(1, -1)) > 0.0035) problems.push({ what: "parpadea", t: at(worst), why: `Hay luz que va y viene de un fotograma a otro (${r3(flicker[worst] * 100)} % en el peor): es ruido que el filtro resuelve distinto cada vez.`, ...(more ? { try: more } : {}) })
    const spell = (what: string, is: (i: number) => boolean, atLeast: number, why: string, extra: object = {}): void => {
      for (const [a, b] of spans(n, is)) if (b - a + 1 >= Math.min(n, atLeast)) problems.push({ what, t: at(a), ...(b > a ? { to: at(b) } : {}), why, ...extra })
    }
    spell("oscuro", (i) => notes[i].light < 0.05 && !this.meant.has(i), 3, "La imagen está casi en negro.", ev === undefined ? {} : { try: { exposure: r3(ev + 1.5) } })
    spell("quemado", (i) => notes[i].burnt > 0.15 && !this.meant.has(i), 3, "Más de un 15 % de la imagen es blanco puro.", ev === undefined ? {} : { try: { exposure: r3(ev - 1) } })
    if (Math.max(...change) > 0.0003) spell("quieto", (i) => i > 0 && this.change[i] < 0.00006, fps * 1.2, "En todo ese rato no cambia nada.")
    if (!notes.some((x) => x.blind)) for (const id of new Set(notes.flatMap((x) => Object.keys(x.cast)))) {
      const share = notes.map((x) => x.cast[id]?.[0] ?? 0), most = Math.max(...share), objects = [id]
      if (most < 0.0002) {
        problems.push({ what: "no se ve", t: at(0), to: at(n - 1), objects, why: "No sale en ningún fotograma: queda fuera del cuadro o tapado." })
        continue
      }
      spell("fuera del cuadro", (i) => share[i] < 0.02 * most, 2, "En ese rato no se ve.", { objects })
      spell("cortado", (i) => !!notes[i].cast[id]?.[1] && share[i] >= 0.02 * most, Math.max(2, fps * 0.4), "El borde de la imagen lo corta.", { objects })
    }
    const lights = notes.map((x) => x.light), top = change.reduce((b, x, i) => (x > change[b] ? i : b), 0)
    return {
      light: { mean: r3(lights.reduce((s, x) => s + x, 0) / Math.max(1, n)), min: r3(Math.min(...lights)), max: r3(Math.max(...lights)) },
      motion: { perFrame: percent(usual), most: percent(change[top] ?? 0), mostAt: n ? at(top) : 0, flicker: percent(middle(flicker.slice(1, -1))) },
      problems: problems.sort((a, b) => a.t - b.t),
    }
  }
}

const percent = (v: number): string => `${Math.round(v * 1e4) / 100} %`
const middle = (list: readonly number[]): number => list.toSorted((a, b) => a - b)[list.length >> 1] ?? 0
/** Los tramos seguidos en los que se cumple algo: [primero, último]. */
function spans(n: number, is: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < n; i++) if (is(i)) i && out.length && out[out.length - 1][1] === i - 1 ? (out[out.length - 1][1] = i) : out.push([i, i])
  return out
}
/** Lo que cambia de media cada píxel entre dos imágenes, de 0 a 1. */
function mean(a: Uint8Array, b: Uint8Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length / 255
}
/**
 * Lo que cambia y vuelve. Algo que pasa por delante mueve mucho unos pocos píxeles, y eso no es parpadear: el ruido cambia un poco casi
 * todos. Los cambios grandes solo cuentan si le pasan a casi toda la imagen (una luz que da fogonazos).
 */
function wobble(a: Uint8Array, b: Uint8Array, c: Uint8Array): number {
  let little = 0, much = 0, many = 0
  for (let i = 0; i < b.length; i++) {
    const go = b[i] - a[i], back = c[i] - b[i]
    if (go * back >= 0) continue
    const least = Math.min(Math.abs(go), Math.abs(back))
    if (Math.max(Math.abs(go), Math.abs(back)) <= BLINK) little += least
    else (much += least), many++
  }
  return (little + (many > 0.4 * b.length ? much : 0)) / b.length / 255
}
/** Lo que se mira de una imagen: su luz media, qué parte está en negro o quemada, y ella en pequeño. */
export type Glance = Pick<Note, "light" | "dark" | "burnt"> & { thumb: Uint8Array }
export function glance(px: ArrayLike<number>, w: number, h: number, channels: 3 | 4, tw: number, th: number): Glance {
  const n = w * h
  let red = 0, green = 0, blue = 0, dark = 0, burnt = 0
  for (let k = 0, end = n * channels; k < end; k += channels) {
    const r = px[k], g = px[k + 1], b = px[k + 2]
    red += r
    green += g
    blue += b
    if (r < 6) {
      if (g < 6 && b < 6) dark++
    } else if (r > 252 && g > 252 && b > 252) burnt++
  }
  return { light: (0.2126 * red + 0.7152 * green + 0.0722 * blue) / n / 255, dark: dark / n, burnt: burnt / n, thumb: shrink(px, w, h, channels, tw, th) }
}
/** Una imagen en pequeño: cada píxel, la media de los que tapa. */
export function shrink(px: ArrayLike<number>, w: number, h: number, channels: 3 | 4, tw: number, th: number): Uint8Array {
  const out = new Uint8Array(tw * th * 3)
  for (let y = 0, o = 0; y < th; y++) {
    const y0 = Math.floor((y * h) / th), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / th))
    for (let x = 0; x < tw; x++, o += 3) {
      const x0 = Math.floor((x * w) / tw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / tw)), n = (y1 - y0) * (x1 - x0)
      let r = n >> 1, g = n >> 1, b = n >> 1
      for (let v = y0; v < y1; v++) for (let u = x0, i = (v * w + x0) * channels; u < x1; u++, i += channels) (r += px[i]), (g += px[i + 1]), (b += px[i + 2])
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
    }
  }
  return out
}
/** Una miniatura `k` veces más grande, suavizada. */
function grow(t: Uint8Array, w: number, h: number, out: Uint8ClampedArray, k: number): void {
  for (let y = 0, o = 0; y < h * k; y++) {
    const fy = Math.max(0, Math.min(h - 1, (y + 0.5) / k - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), b = fy - y0
    for (let x = 0; x < w * k; x++) {
      const fx = Math.max(0, Math.min(w - 1, (x + 0.5) / k - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), a = fx - x0
      for (let c = 0; c < 3; c++, o++) out[o] = (t[(y0 * w + x0) * 3 + c] * (1 - a) + t[(y0 * w + x1) * 3 + c] * a) * (1 - b) + (t[(y1 * w + x0) * 3 + c] * (1 - a) + t[(y1 * w + x1) * 3 + c] * a) * b
    }
  }
}
