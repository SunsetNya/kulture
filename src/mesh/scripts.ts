// Escrituras que no van letra a letra de izquierda a derecha: el árabe y el hebreo van al revés, y en árabe cada letra cambia de forma según las que
// tenga al lado. Un texto sale de aquí como se dibuja: ya en orden y con la forma de cada letra.

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/
const LTR = /[A-Za-z\u00c0-\u058f\u0900-\u1fff\u2c00-\ud7ff\uf900-\ufaff]|[\ud800-\udfff]/
const DIGIT = /[\d\u0660-\u0669\u06f0-\u06f9]/, NUMBER = /[\d\u0660-\u0669\u06f0-\u06f9]+(?:[.,:/][\d\u0660-\u0669\u06f0-\u06f9]+)*/g
/** Escrituras cuyas letras se juntan o se recolocan de una manera que no se hace aquí. */
export const CRUDE = /[\u0900-\u0dff\u0f00-\u109f\u1780-\u17ff]/

/** De cada letra árabe, sus formas: sola, al final, al principio y en medio. Las que solo se unen a la de antes tienen dos. */
const FORMS = new Map<number, readonly number[]>()
{
  let at = 0xfe80
  const put = (c: number, n: number, from?: number): void => { const a = from ?? at; FORMS.set(c, Array.from({ length: n }, (_, i) => a + i)); if (from === undefined) at += n }
  ;[1, 2, 2, 2, 2, 4, 2, 4, 2, 4, 4, 4, 4, 4, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4].forEach((n, i) => put(0x621 + i, n))
  ;[4, 4, 4, 4, 4, 4, 4, 2, 2, 4].forEach((n, i) => put(0x641 + i, n))
  // Las del persa y el urdu
  for (const [c, n, from] of [[0x67e, 4, 0xfb56], [0x679, 4, 0xfb66], [0x686, 4, 0xfb7a], [0x688, 2, 0xfb88], [0x691, 2, 0xfb8c], [0x698, 2, 0xfb8a], [0x6a9, 4, 0xfb8e], [0x6af, 4, 0xfb92], [0x6ba, 2, 0xfb9e], [0x6d2, 2, 0xfbae], [0x6cc, 4, 0xfbfc]]) put(c, n, from)
}
/** Lam y alef se escriben en una sola letra. */
const LAM_ALEF = new Map([[0x622, 0xfef5], [0x623, 0xfef7], [0x625, 0xfef9], [0x627, 0xfefb]])
const TATWEEL = 0x640, mark = (c: number): boolean => (c >= 0x610 && c <= 0x61a) || (c >= 0x64b && c <= 0x65f) || c === 0x670 || (c >= 0x6d6 && c <= 0x6ed && c !== 0x6dd && c !== 0x6de && c !== 0x6e9)

/** Un trozo en árabe, con cada letra en su forma. En su orden de siempre. */
function joined(text: readonly number[]): number[] {
  const out: number[] = [], beside = (i: number, step: number): number | undefined => { for (i += step; text[i] !== undefined && mark(text[i]); i += step); return text[i] }
  const both = (c: number | undefined): boolean => c === TATWEEL || (FORMS.get(c ?? 0)?.length ?? 0) === 4, any = (c: number | undefined): boolean => both(c) || (FORMS.get(c ?? 0)?.length ?? 0) === 2
  for (let i = 0; i < text.length; i++) {
    const c = text[i], forms = FORMS.get(c)
    if (!forms) { out.push(c); continue }
    const before = both(beside(i, -1)) && forms.length > 1
    if (c === 0x644) {
      let j = i + 1
      while (text[j] !== undefined && mark(text[j])) j++
      const one = LAM_ALEF.get(text[j])
      if (one) { out.push(one + (before ? 1 : 0), ...text.slice(i + 1, j)); i = j; continue }
    }
    const after = forms.length === 4 && any(beside(i, 1))
    out.push(forms[before ? (after ? 3 : 1) : after ? 2 : 0])
  }
  return out
}

const FACING: { readonly [c: string]: string } = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "«": "»", "»": "«", "‹": "›", "›": "‹" }
/** Un renglón tal como se dibuja, de izquierda a derecha. Lo que no lleva árabe ni hebreo sale igual. */
export function drawnOrder(line: string): string {
  if (!RTL.test(line)) return line
  const all = [...line], way: number[] = all.map((c) => (DIGIT.test(c) ? -2 : RTL.test(c) ? 1 : LTR.test(c) ? 0 : -1)), base = way.find((w) => w >= 0)!
  // Un número va con la palabra de antes, aunque dentro se lea siempre igual
  for (let i = 0, last = base; i < all.length; i++) { if (way[i] >= 0) last = way[i]; else if (way[i] === -2) way[i] = last }
  // Un espacio o una coma van con lo que tengan a los dos lados; si no coinciden, con el renglón
  for (let i = 0; i < all.length; ) {
    if (way[i] >= 0) { i++; continue }
    let j = i
    while (j < all.length && way[j] < 0) j++
    const a = i ? way[i - 1] : base, b = j < all.length ? way[j] : base
    way.fill(a === b ? a : base, i, j)
    i = j
  }
  const runs: string[] = []
  for (let i = 0; i < all.length; ) {
    let j = i
    while (j < all.length && way[j] === way[i]) j++
    const part = all.slice(i, j)
    runs.push(way[i] ? joined(part.map((c) => c.codePointAt(0)!)).reverse().map((c) => { const s = String.fromCodePoint(c); return FACING[s] ?? s }).join("").replace(NUMBER, (n) => [...n].reverse().join("")) : part.join(""))
    i = j
  }
  return (base ? runs.reverse() : runs).join("")
}
