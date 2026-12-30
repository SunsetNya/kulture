// Letras encima de los fotogramas: se reparten en líneas que quepan, se dibujan con el borde suave a la medida de la imagen y entran y se
// van con su movimiento. De paso se mide si se van a poder leer: quien las pone no las ve.

import type { State } from "../core/doc.ts"
import type { Title } from "../core/title.ts"
import { KultureError } from "../core/errors.ts"
import { type LineShape, lineShape } from "../mesh/font.ts"
import { r3 } from "../math/vec.ts"
import { MOVES } from "./moves.ts"

export { MOVES }

/** Un trozo de texto con su sitio en el tiempo; y, si se señala, cuándo suena cada palabra. */
type Card = { readonly title: Title; readonly text: string; readonly from: number; readonly to: number; readonly words?: readonly { readonly from: number; readonly to: number }[] }
/** Lo que ocupa de ancho como mucho, y lo que se deja en los bordes. */
const WIDE = 0.88, EDGE = 0.04
/** Lo que tarda en entrar y en irse. */
const MOVE = 0.22

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
const luma = (r: number, g: number, b: number): number => { const f = (v: number): number => (v / 255) ** 2.2; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }

/** Cuánto tapan las letras cada píxel de una ventana: sus contornos, sumando áreas con signo línea a línea. */
class Ink {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly a: Float32Array
  constructor(x: number, y: number, w: number, h: number, a: Float32Array = new Float32Array(Math.max(0, w * h))) { this.x = x; this.y = y; this.w = w; this.h = h; this.a = a }

  static of(loops: readonly (readonly (readonly [number, number])[])[], pad: number): Ink {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const l of loops) for (const [x, y] of l) (x0 = Math.min(x0, x)), (y0 = Math.min(y0, y)), (x1 = Math.max(x1, x)), (y1 = Math.max(y1, y))
    if (!(x1 > x0)) return new Ink(0, 0, 0, 0)
    const X = Math.floor(x0) - pad, Y = Math.floor(y0) - pad, w = Math.ceil(x1) + pad - X + 1, h = Math.ceil(y1) + pad - Y + 1, acc = new Float32Array(w * h + 2)
    const edge = (ax: number, ay: number, bx: number, by: number): void => {
      if (ay === by) return
      const dir = ay < by ? 1 : -1, [px, py, qx, qy] = dir > 0 ? [ax, ay, bx, by] : [bx, by, ax, ay], k = (qx - px) / (qy - py)
      let x = px
      for (let row = Math.floor(py); row < Math.ceil(qy); row++) {
        const dy = Math.min(row + 1, qy) - Math.max(row, py), next = x + k * dy, d = dy * dir, [l, r] = x < next ? [x, next] : [next, x], c0 = Math.floor(l), c1 = Math.ceil(r), at = row * w
        if (c1 <= c0 + 1) { const m = 0.5 * (x + next) - c0; acc[at + c0] += d * (1 - m); acc[at + c0 + 1] += d * m } else {
          // Cruza varias columnas: a cada una, su parte
          const s = 1 / (r - l), f = l - c0, a0 = 0.5 * s * (1 - f) ** 2, e = r - c1 + 1, am = 0.5 * s * e * e
          acc[at + c0] += d * a0
          if (c1 === c0 + 2) acc[at + c0 + 1] += d * (1 - a0 - am)
          else {
            const a1 = s * (1.5 - f)
            acc[at + c0 + 1] += d * (a1 - a0)
            for (let c = c0 + 2; c < c1 - 1; c++) acc[at + c] += d * s
            acc[at + c1 - 1] += d * (1 - (a1 + (c1 - c0 - 3) * s) - am)
          }
          acc[at + c1] += d * am
        }
        x = next
      }
    }
    for (const l of loops) for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; edge(p[0] - X, p[1] - Y, q[0] - X, q[1] - Y) }
    const out = new Ink(X, Y, w, h)
    for (let y = 0; y < h; y++) for (let x = 0, s = 0; x < w; x++) (s += acc[y * w + x]), (out.a[y * w + x] = Math.min(1, Math.abs(s)))
    return out
  }
  /** Lo mismo, `r` píxeles más gordo. */
  fatter(r: number): Ink {
    const { w, h, a } = this, out = new Float32Array(a.length), turns = Math.max(12, Math.ceil(5 * r)), spots: [number, number][] = [[0, 0]]
    for (let ring = r; ring > 0.4; ring -= 1) for (let i = 0; i < turns; i++) spots.push([ring * Math.cos((2 * Math.PI * i) / turns), ring * Math.sin((2 * Math.PI * i) / turns)])
    for (const [dx, dy] of spots) {
      const ix = Math.floor(dx), iy = Math.floor(dy), fx = dx - ix, fy = dy - iy, k00 = (1 - fx) * (1 - fy), k10 = fx * (1 - fy), k01 = (1 - fx) * fy, k11 = fx * fy
      for (let y = Math.max(0, -iy); y < Math.min(h, h - iy - 1); y++) for (let x = Math.max(0, -ix), i = y * w + x, j = (y + iy) * w + x + ix; x < Math.min(w, w - ix - 1); x++, i++, j++) { const v = a[j] * k00 + a[j + 1] * k10 + a[j + w] * k01 + a[j + w + 1] * k11; if (v > out[i]) out[i] = v }
    }
    return new Ink(this.x, this.y, w, h, out)
  }
  /** Lo mismo, desenfocado. */
  softer(r: number): Ink {
    const { w, h } = this
    let a = this.a
    for (let pass = 0; pass < 2; pass++) for (const [n, m, step, line] of [[h, w, 1, w], [w, h, w, 1]]) {
      const out = new Float32Array(a.length)
      for (let i = 0; i < n; i++) { let s = 0; for (let j = -r; j < m; j++) { if (j + r < m) s += a[i * line + (j + r) * step]; if (j - r - 1 >= 0) s -= a[i * line + (j - r - 1) * step]; if (j >= 0) out[i * line + j * step] = s / (2 * r + 1) } }
      a = out
    }
    return new Ink(this.x, this.y, w, h, a)
  }
}

/** Las tarjetas de un rótulo: una si es fijo; si son subtítulos, las que salgan de lo que se dice. */
export function cardsOf(state: State, title: Title): Card[] {
  const { live } = title, dress = (s: string): string => (title.upper ? s.toUpperCase() : s)
  if (!live) return [{ title, text: dress(title.text!), from: title.start!, to: title.end! }]
  const out: Card[] = []
  for (const o of state.objects.values()) {
    if (!o.rig || (live.of && !live.of.includes(o.id))) continue
    for (const p of o.motion?.plays ?? []) {
      if (!p.says?.length) continue
      const said = p.says.map((w) => ({ text: w.text, from: p.start + w.start, to: p.start + w.end }))
      // Por frases: se corta en los signos o cuando ya es larga; de varias en varias palabras, cuando se cuentan o hay un silencio
      let group: typeof said = []
      const flush = (): void => { if (group.length) out.push({ title, text: dress(group.map((w) => w.text).join(" ")), from: group[0].from, to: group[group.length - 1].to, words: group }); group = [] }
      said.forEach((w, i) => {
        group.push(w)
        const next = said[i + 1], long = group.reduce((n, x) => n + x.text.length + 1, 0), rest = said.slice(i + 1).reduce((n, x) => n + x.text.length + 1, 0)
        if (!next || (live.words ? group.length >= live.words || next.from - w.to > 0.35 : /[.!?…]["»”')]*$/.test(w.text) || (/[,;:]$/.test(w.text) && long > 28) || (long > 58 && rest > 12) || long > 74)) flush()
      })
      flush()
    }
  }
  out.sort((a, b) => a.from - b.from)
  // Se queda un poco después de acabar, sin pisar a la siguiente; y si la siguiente viene enseguida, hasta ella
  return out.map((c, i) => { const next = out[i + 1]?.from ?? Infinity, stay = Math.max(c.to + 0.35, c.from + 0.8); return { ...c, to: next > c.from ? Math.min(stay + (next - stay < 0.25 && next > stay ? next - stay : 0), next) : stay } })
}

type Laid = { readonly lines: readonly { readonly shape: LineShape; readonly x: number; readonly y: number; readonly first: number }[]; readonly cap: number; readonly box: readonly [number, number, number, number]; readonly fits: boolean }
export type TitleNote = { readonly what: string; readonly id: string; readonly t: number; readonly why: string; readonly try?: object }

export class Titles {
  readonly cards: readonly Card[]
  readonly notes: TitleNote[] = []
  private readonly W: number
  private readonly H: number
  private readonly laid = new Map<Card, Laid>()
  private readonly ink = new Map<string, Ink>()
  private readonly told = new Set<string>()

  constructor(state: State, W: number, H: number) {
    this.W = W
    this.H = H
    this.cards = state.scene.titles.flatMap((t) => cardsOf(state, t))
    for (const c of this.cards) {
      const L = this.layout(c), { title: t } = c, letters = c.text.replace(/\s/g, "").length, long = c.to - c.from, id = t.id
      if (!L.fits) this.note({ what: "no cabe", id, t: c.from, why: `"${c.text.slice(0, 40)}" no cabe en la imagen.`, try: { size: r3(t.size * 0.7) } })
      else if (L.box[0] < 0.01 * W || L.box[1] < 0.01 * H || L.box[2] > 0.99 * W || L.box[3] > 0.99 * H) this.note({ what: "se sale", id, t: c.from, why: `"${c.text.slice(0, 40)}" toca el borde de la imagen.`, try: { at: [Math.min(0.9, Math.max(0.1, t.at[0])), Math.min(0.9, Math.max(0.1, t.at[1]))] } })
      if (L.cap < Math.max(0.016 * Math.min(H, 1.1 * W), 7)) this.note({ what: "muy pequeño", id, t: c.from, why: `Las letras miden ${r3(L.cap)} píxeles de alto: no se leerán.`, try: { size: 0.035 } })
      if (letters / long > 24 && letters > 6 && !c.words) this.note({ what: "no da tiempo", id, t: c.from, why: `Son ${letters} letras en ${r3(long)} s: hacen falta ${r3(letters / 15)}.`, try: { duration: r3(letters / 15) } })
    }
    this.cards.forEach((a, i) => this.cards.slice(i + 1).forEach((b) => {
      if (a.title === b.title || Math.min(a.to, b.to) - Math.max(a.from, b.from) < 0.1) return
      const A = this.layout(a).box, B = this.layout(b).box
      if (Math.min(A[2], B[2]) - Math.max(A[0], B[0]) > 2 && Math.min(A[3], B[3]) - Math.max(A[1], B[1]) > 2) this.note({ what: "se pisan", id: a.title.id, t: Math.max(a.from, b.from), why: `"${a.title.id}" y "${b.title.id}" se escriben en el mismo sitio a la vez.` })
    }))
  }
  private note(n: TitleNote): void {
    const key = `${n.what}|${n.id}`
    if (!this.told.has(key)) this.told.add(key), this.notes.push(n)
  }

  /** Reparte el texto en líneas parecidas que quepan. Con letras más pequeñas si una palabra no cabe entera. */
  private layout(c: Card): Laid {
    const known = this.laid.get(c)
    if (known) return known
    const { W, H } = this, { title: t } = c, shape = (s: string, cap: number): LineShape => lineShape(s, { size: cap, ...(t.font ? { font: t.font } : {}) }), paragraphs = c.text.split("\n").map((p) => p.split(/\s+/).filter(Boolean)), long = paragraphs.flat().reduce((a, b) => (b.length > a.length ? b : a), "")
    // En vertical manda el ancho: si no, un título se comería la imagen
    const base = Math.min(H, 1.1 * W)
    let cap = t.size * base
    const room = WIDE * W, widest = shape(long, cap).width
    if (widest > room) cap *= room / widest
    const width = (words: readonly string[]): number => (words.length ? shape(words.join(" "), cap).width : 0), rows: string[][] = []
    for (const words of paragraphs) {
      const greedy = (most: number): string[][] => { const out: string[][] = [[]]; for (const w of words) { const row = out[out.length - 1]; if (row.length && width([...row, w]) > most) out.push([w]); else row.push(w) } return out }
      // Las menos líneas posibles, y de esas, la más estrecha: dos líneas iguales se leen mejor que una larga y una palabra suelta
      const need = greedy(room).length
      let lo = 0, hi = room
      for (let i = 0; i < 9 && need > 1; i++) { const mid = (lo + hi) / 2; if (greedy(mid).length <= need && greedy(mid).every((r) => width(r) <= room)) hi = mid; else lo = mid }
      rows.push(...greedy(hi))
    }
    const step = 1.75 * cap, tall = cap + (rows.length - 1) * step, X = t.at[0] * W, Y = t.at[1] * H, wides = rows.map(width), most = Math.max(...wides)
    // El sitio dice por dónde se agarra: abajo del todo, el bloque crece hacia arriba
    const pad = EDGE * Math.min(W, H), grip = Math.min(1, Math.max(0, (t.at[1] - 0.2) / 0.6)), top = Math.min(H - pad - tall, Math.max(pad, Y - grip * tall)), side = t.align === "left" ? 0 : t.align === "right" ? 1 : 0.5, left = X - side * most
    let first = 0
    const lines = rows.map((r, i) => { const at = first; first += r.length; return { shape: shape(r.join(" "), cap), x: left + side * (most - wides[i]), y: top + cap + i * step, first: at } })
    const out: Laid = { lines, cap, box: [left, top, left + most, top + tall], fits: tall <= H - 2 * pad && cap > 0.35 * t.size * base }
    this.laid.set(c, out)
    return out
  }

  /** Dibuja lo que toque en ese segundo encima de un fotograma de 8 bits. */
  draw(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, t: number): void {
    for (const [k, c] of this.cards.entries()) {
      if (t < c.from - 1e-6 || t >= c.to - 1e-6) continue
      const { title } = c, L = this.layout(c), move = Math.min(MOVE, 0.4 * (c.to - c.from)), inn = Math.min(1, Math.max(0, (t - c.from) / move)), out = Math.min(1, Math.max(0, (c.to - t) / move)), ease = (u: number): number => 1 - (1 - u) ** 3
      let alpha = 1, dy = 0, scale = 1, letters = Infinity
      if (title.enter === "fade") alpha *= inn
      else if (title.enter === "rise") (alpha *= inn), (dy += (1 - ease(inn)) * 1.2 * L.cap)
      else if (title.enter === "pop") scale = inn < 1 ? 0.6 + 0.4 * ease(inn) + 0.16 * Math.sin(Math.PI * inn) : 1
      else if (title.enter === "type") letters = Math.floor((t - c.from) / Math.min(0.05, (0.7 * (c.to - c.from)) / c.text.length)) + 1
      if (title.leave === "fade") alpha *= out
      else if (title.leave === "rise") (alpha *= out), (dy -= (1 - ease(out)) * 1.2 * L.cap)
      else if (title.leave === "pop") scale *= out < 1 ? 0.5 + 0.5 * out : 1
      if (alpha <= 0.004) continue
      const lit = c.words && title.live?.lit ? c.words.findLastIndex((w) => t >= w.from - 0.02) : -1, cx = (L.box[0] + L.box[2]) / 2, cy = (L.box[1] + L.box[3]) / 2, place = ([x, y]: readonly [number, number]): [number, number] => [cx + (x - cx) * scale, cy + (y - cy) * scale]
      /** Las letras de esas palabras, puestas en la imagen. */
      const loops = (keep: (word: number) => boolean): [number, number][][] => {
        let n = 0
        return L.lines.flatMap((l) => l.shape.glyphs.flatMap((g) => { if (n++ >= letters || !keep(l.first + g.word)) return []; return g.loops.map((r) => r.map(([x, y]) => place([l.x + x, l.y - y]))) }))
      }
      const key = `${k}|${scale === 1 ? "" : scale.toFixed(4)}|${letters === Infinity ? "" : letters}`, stroke = title.stroke ? Math.max(1, title.stroke.width * L.cap * scale) : 0, blur = title.shadow ? Math.max(1, Math.round(0.16 * L.cap)) : 0, pad = Math.ceil(stroke + 3 * blur + 3)
      const ink = (name: string, make: () => Ink): Ink => { const id = `${key}|${name}`; let v = this.ink.get(id); if (!v) { if (this.ink.size > 60) this.ink.delete(this.ink.keys().next().value!); this.ink.set(id, (v = make())) } return v }
      const all = ink("todo", () => Ink.of(loops(() => true), pad)), drop = Math.round(dy)
      if (title.box) {
        const m = 0.55 * L.cap * scale, [x0, y0] = place([L.box[0], L.box[1]]), [x1, y1] = place([L.box[2], L.box[3]]), b = [x0 - 1.3 * m, y0 - m, x1 + 1.3 * m, y1 + m + 0.15 * L.cap].map(Math.round), r = Math.round(0.4 * L.cap)
        this.panel(px, channels, b, r, drop, rgb(title.box.color), title.box.opacity * alpha)
      }
      if (title.shadow) this.lay(px, channels, ink("sombra", () => (stroke ? all.fatter(stroke) : all).softer(blur)), drop + Math.max(1, Math.round(0.06 * L.cap)), [0, 0, 0], 0.75 * alpha)
      const under = title.box || title.stroke ? null : this.behind(px, channels, all, drop)
      if (stroke) this.lay(px, channels, ink("borde", () => all.fatter(stroke)), drop, rgb(title.stroke!.color), alpha)
      const color = rgb(title.color)
      if (lit < 0) this.lay(px, channels, all, drop, color, alpha)
      else this.lay(px, channels, ink(`resto ${lit}`, () => Ink.of(loops((w) => w !== lit), pad)), drop, color, alpha), this.lay(px, channels, ink(`dice ${lit}`, () => Ink.of(loops((w) => w === lit), pad)), drop, rgb(title.live!.lit!), alpha)
      // ¿Se distingue de lo que tiene detrás? Como en las páginas web: menos de 3 a 1 no se lee
      if (under !== null && alpha > 0.95) { const a = luma(...color), ratio = (Math.max(a, under) + 0.05) / (Math.min(a, under) + 0.05); if (ratio < (title.shadow ? 1.6 : 3)) this.note({ what: "se confunde", id: title.id, t, why: `Las letras y lo de detrás se parecen (${ratio.toFixed(1)} a 1; hacen falta 3).`, try: { stroke: a > 0.3 ? "#000000" : "#ffffff" } }) }
    }
  }
  /** La luz media de lo que queda justo detrás de las letras. */
  private behind(px: ArrayLike<number>, channels: number, ink: Ink, dy: number): number | null {
    const { W, H } = this
    let s = 0, n = 0
    for (let y = 0; y < ink.h; y += 2) for (let x = 0; x < ink.w; x += 2) { const X = ink.x + x, Y = ink.y + y + dy; if (ink.a[y * ink.w + x] < 0.5 || X < 0 || Y < 0 || X >= W || Y >= H) continue; const o = (Y * W + X) * channels; if (channels === 4 && px[o + 3] < 128) continue; s += luma(px[o], px[o + 1], px[o + 2]); n++ }
    return n ? s / n : null
  }
  private lay(px: Uint8Array | Uint8ClampedArray, channels: number, ink: Ink, dy: number, [r, g, b]: readonly [number, number, number], alpha: number): void {
    const { W, H } = this
    for (let y = Math.max(0, -ink.y - dy); y < ink.h && ink.y + y + dy < H; y++) for (let x = Math.max(0, -ink.x), i = y * ink.w + x, o = ((ink.y + y + dy) * W + ink.x + x) * channels; x < ink.w && ink.x + x < W; x++, i++, o += channels) {
      const k = ink.a[i] * alpha
      if (k < 0.002) continue
      if (channels === 4 && px[o + 3] < 255) {
        dab(px, o, r, g, b, k)
        continue
      }
      px[o] = px[o] + (r - px[o]) * k + 0.5
      px[o + 1] = px[o + 1] + (g - px[o + 1]) * k + 0.5
      px[o + 2] = px[o + 2] + (b - px[o + 2]) * k + 0.5
    }
  }
  /** Un fondo con las esquinas redondas. */
  private panel(px: Uint8Array | Uint8ClampedArray, channels: number, [x0, y0, x1, y1]: readonly number[], r: number, dy: number, [cr, cg, cb]: readonly [number, number, number], alpha: number): void {
    const { W, H } = this
    for (let y = Math.max(0, y0 + dy); y < Math.min(H, y1 + dy); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const qx = Math.max(x0 + r - x - 0.5, x + 0.5 - (x1 - r), 0), qy = Math.max(y0 + dy + r - y - 0.5, y + 0.5 - (y1 + dy - r), 0), k = alpha * Math.min(1, Math.max(0, r - Math.hypot(qx, qy) + 0.5)), o = (y * W + x) * channels
      if (channels === 4 && px[o + 3] < 255) {
        dab(px, o, cr, cg, cb, k)
        continue
      }
      px[o] = px[o] + (cr - px[o]) * k + 0.5
      px[o + 1] = px[o + 1] + (cg - px[o + 1]) * k + 0.5
      px[o + 2] = px[o + 2] + (cb - px[o + 2]) * k + 0.5
    }
  }
}
/** Un color encima de un píxel que no tapa del todo: cada uno pesa lo que tapa. */
function dab(px: Uint8Array | Uint8ClampedArray, o: number, r: number, g: number, b: number, k: number): void {
  const under = (px[o + 3] / 255) * (1 - k), all = under + k
  if (!(all > 0)) return
  px[o] = (px[o] * under + r * k) / all + 0.5
  px[o + 1] = (px[o + 1] * under + g * k) / all + 0.5
  px[o + 2] = (px[o + 2] * under + b * k) / all + 0.5
  px[o + 3] = all * 255 + 0.5
}
/** null si en la escena no hay nada escrito. */
export const titlesOf = (state: State, W: number, H: number): Titles | null => (state.scene.titles.length ? new Titles(state, W, H) : null)
/** Que la fuente exista se mira al pedirla, no al dibujar. */
export const checkFont = (font: string): void => { try { lineShape("A", { size: 1, font }) } catch (e) { if (e instanceof KultureError) e.details.path = "font"; throw e } }
