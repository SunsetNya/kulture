// De un texto a lo que hace la boca al decirlo. Cada letra (o pareja) es un sonido, cada sonido una postura de la boca, y entre ellas la boca
// pasa sin pararse: lo que se ve al hablar es sobre todo cuándo se cierra (p, b, m), cuándo se redondea (o, u) y cuándo se abre (a). En
// español la letra dice el sonido; en inglés se aproxima, que para los labios sobra. Son cuentas sueltas: no sabe de caras.

/** Una postura de la boca, de 0 a 1 cada cosa: lo que se abre, lo que se estira hacia los lados, lo que se redondea, labios juntos, y el de abajo bajo los dientes. */
export type Mouth = { readonly open: number; readonly wide: number; readonly round: number; readonly shut: number; readonly bite: number }
/** Un sonido: cuándo está la boca en su postura, si es la vocal fuerte de su palabra y si silba (una s). */
export type Beat = { readonly t: number; readonly mouth: Mouth; readonly strong?: boolean; readonly hiss?: boolean }
/** Una palabra, de cuándo a cuándo: para casar gestos con lo que se dice. */
export type Word = { readonly text: string; readonly start: number; readonly end: number }
export type Speech = { readonly beats: readonly Beat[]; readonly words: readonly Word[]; readonly length: number }

const m = (open: number, wide = 0, round = 0, shut = 0, bite = 0): Mouth => ({ open, wide, round, shut, bite })
export const REST: Mouth = m(0)
/** La postura de cada sonido. */
const LOOKS: { readonly [sound: string]: Mouth } = {
  a: m(0.8, 0.15), e: m(0.42, 0.5), i: m(0.2, 0.8), o: m(0.5, 0, 0.65), u: m(0.2, 0, 1), P: m(0, 0, 0, 1), F: m(0.08, 0, 0, 0, 1), T: m(0.2, 0.25), S: m(0.12, 0.45), R: m(0.22, 0.1), K: m(0.3, 0.05), X: m(0.15, 0, 0.5), W: m(0.15, 0, 0.9), D: m(0.25, 0.2),
}
/** Lo que dura cada sonido, en segundos, a un ritmo normal. */
const LONG: { readonly [sound: string]: number } = { a: 0.115, e: 0.105, i: 0.095, o: 0.11, u: 0.1, P: 0.08, F: 0.085, T: 0.06, S: 0.085, R: 0.05, K: 0.07, X: 0.09, W: 0.07, D: 0.06 }
/** Lo que se calla en cada signo. */
const PAUSE: { readonly [mark: string]: number } = { ",": 0.24, ";": 0.32, ":": 0.32, ".": 0.48, "!": 0.45, "?": 0.45, "…": 0.6, "\n": 0.5, "-": 0.2, "—": 0.25, "–": 0.25 }
type Sound = { s: string; strong?: boolean }

// ------------------------------------------------------------------ español

const STRONG = "áéíóú", PLAIN: { readonly [c: string]: string } = { á: "a", é: "e", í: "i", ó: "o", ú: "u", ü: "u" }
/** Los sonidos de una palabra española. */
function spanish(word: string): Sound[] {
  const out: Sound[] = [], w = word, at = (i: number): string => w[i] ?? "", soft = (c: string): boolean => "eiéí".includes(c) && c !== ""
  for (let i = 0; i < w.length; i++) {
    const c = w[i], n = at(i + 1), put = (s: string, skip = 0): void => { out.push({ s }); i += skip }
    if ("aeiouáéíóúü".includes(c)) out.push({ s: PLAIN[c] ?? c, ...(STRONG.includes(c) ? { strong: true } : {}) })
    else if (c === "y") put(n && "aeiouáéíóú".includes(n) ? "X" : "i")
    else if (c === "h") continue
    else if (c === "c" && n === "h") put("X", 1)
    else if (c === "l" && n === "l") put("X", 1)
    else if (c === "q") put("K", n === "u" && soft(at(i + 2)) ? 1 : 0)
    else if (c === "g" && n === "u" && soft(at(i + 2))) put("K", 1)
    else if (c === "r" && n === "r") put("R", 1)
    else if ("pbmv".includes(c)) put("P")
    else if (c === "f") put("F")
    else if (c === "c") put(soft(n) ? "S" : "K")
    else if ("sz".includes(c)) put("S")
    else if (c === "x") out.push({ s: "K" }, { s: "S" })
    else if ("gjk".includes(c)) put("K")
    else if (c === "w") put("W")
    else if (c === "ñ") put("X")
    else if (c === "r") put("R")
    else if ("tdnl".includes(c)) put("T")
  }
  if (!out.some((x) => x.strong)) {
    // Sin tilde: la penúltima sílaba si acaba en vocal, n o s; si no, la última. Una i o una u junto a otra vocal no cuentan
    const v = out.flatMap((x, k) => ("aeiou".includes(x.s) ? [k] : [])), weak = (k: number): boolean => "iu".includes(out[k].s), nuclei = v.filter((k, j) => !(weak(k) && (v[j + 1] === k + 1 || (v[j - 1] === k - 1 && !weak(k - 1)))))
    const end = w[w.length - 1], pick = nuclei[nuclei.length - ("aeiouns".includes(end) && nuclei.length > 1 ? 2 : 1)]
    if (pick !== undefined) out[pick].strong = true
  }
  return out
}

// ------------------------------------------------------------------ inglés, a ojo

const PAIRS: readonly (readonly [string, string])[] = [
  ["tion", "Xan"], ["ough", "o"], ["augh", "oF"], ["eigh", "ei"], ["igh", "ai"], ["wh", "W"], ["ph", "F"], ["sh", "X"], ["ch", "X"], ["th", "D"], ["ck", "K"], ["ng", "K"], ["qu", "KW"], ["wr", "R"], ["kn", "T"], ["ee", "i"], ["ea", "i"], ["oo", "u"], ["ou", "au"], ["ow", "ou"], ["oa", "ou"], ["oi", "oi"], ["oy", "oi"], ["ai", "ei"], ["ay", "ei"], ["ey", "i"], ["ie", "i"], ["ew", "u"], ["au", "o"], ["aw", "o"], ["er", "eR"], ["ir", "eR"], ["ur", "eR"], ["ar", "aR"], ["or", "oR"],
]
const ONE: { readonly [c: string]: string } = { a: "a", e: "e", i: "i", o: "o", u: "a", y: "i", b: "P", p: "P", m: "P", f: "F", v: "F", w: "W", r: "R", l: "T", t: "T", d: "T", n: "T", s: "S", z: "S", c: "K", k: "K", g: "K", h: "", j: "X", x: "KS", q: "K" }
const SAID: { readonly [word: string]: string } = { the: "De", you: "iu", your: "ioR", i: "ai", my: "Pai", by: "Pai", why: "Wai", we: "Wi", me: "Pi", he: "i", she: "Xi", be: "Pi", to: "tu", do: "Tu", who: "u", of: "oF", one: "WaT", two: "Tu", are: "aR", were: "WeR", have: "aF", are_: "", love: "TaF", hello: "eTou", was: "WaS", what: "Wat", go: "Kou", no: "Tou", so: "Sou" }
function english(word: string): Sound[] {
  const w = word.replace(/[^a-z]/g, ""), known = SAID[w]?.replaceAll("t", "T")
  let s = known ?? ""
  // Vocal, consonante y e muda al final: la vocal dice su nombre (make, time, home)
  const mute = known === undefined && /[aeiou][^aeiouwx]e$/.test(w) && w.length > 3
  if (known === undefined) for (let i = 0; i < w.length; ) {
    if (mute && i === w.length - 1) break
    if (mute && i === w.length - 3) { s += ({ a: "ei", i: "ai", o: "ou", u: "iu", e: "i" } as Record<string, string>)[w[i]]; i++; continue }
    const pair = PAIRS.find(([k]) => w.startsWith(k, i))
    if (pair) { s += pair[1]; i += pair[0].length; continue }
    if (w[i] === "e" && i === w.length - 1 && /[aiouy]/.test(w.slice(0, -1))) break
    if (w[i] === "c" && "eiy".includes(w[i + 1] ?? "-")) s += "S"
    else if (w[i] === "y" && i === 0) s += "i"
    else if (w[i] === w[i + 1] && !"aeiou".includes(w[i])) { i++; continue }
    else s += ONE[w[i]] ?? ""
    i++
  }
  const out = [...s].map((x): Sound => ({ s: x })), first = out.find((x) => "aeiou".includes(x.s))
  if (first && (w.length > 3 || known === undefined)) first.strong = true
  return out
}

// ------------------------------------------------------------------ números y qué idioma es

const UNITS = "cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve".split(" "), TENS = "treinta cuarenta cincuenta sesenta setenta ochenta noventa".split(" "), HUNDREDS = "ciento doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos".split(" ")
/** Un número entero, como se lee en español. */
export function spoken(n: number): string {
  if (n < 30) return UNITS[n]
  if (n < 100) return TENS[Math.floor(n / 10) - 3] + (n % 10 ? ` y ${UNITS[n % 10]}` : "")
  if (n < 1000) return n === 100 ? "cien" : HUNDREDS[Math.floor(n / 100) - 1] + (n % 100 ? ` ${spoken(n % 100)}` : "")
  if (n < 1e6) return (n < 2000 ? "mil" : `${spoken(Math.floor(n / 1000))} mil`) + (n % 1000 ? ` ${spoken(n % 1000)}` : "")
  return n < 1e12 ? `${n < 2e6 ? "un millón" : `${spoken(Math.floor(n / 1e6))} millones`}${n % 1e6 ? ` ${spoken(n % 1e6)}` : ""}` : [...String(n)].map((d) => UNITS[Number(d)]).join(" ")
}
const DIGITS = "zero one two three four five six seven eight nine".split(" ")
/** ¿Está en inglés? Por las palabras que más salen en cada uno. */
export function isEnglish(text: string): boolean {
  const t = ` ${text.toLowerCase()} `
  if (/[áéíóúñ¿¡]/.test(t)) return false
  const count = (list: string): number => list.split(" ").filter((w) => new RegExp(`[^a-z']${w}[^a-z']`).test(t)).length
  return count("the and you is are to of it in that this my what hello we have not for with i'm it's don't") > count("el la los que de y en un una es no por para con hola lo se me te mi como del")
}

// ------------------------------------------------------------------ y con sus tiempos

/** `rate`: 1, normal; 2, el doble de rápido. `lang`: si no se dice, se mira. */
export function speechOf(text: string, { rate = 1, lang = isEnglish(text) ? "en" : "es" }: { readonly rate?: number; readonly lang?: "es" | "en" } = {}): Speech {
  const plain = text.toLowerCase().normalize("NFC").replace(/\d+/g, (d) => (lang === "es" ? spoken(Number(d)) : [...d].map((x) => DIGITS[Number(x)]).join(" ")))
  const parts = plain.match(/[a-záéíóúüñ']+|[^a-záéíóúüñ'\s]|\n/g) ?? [], beats: Beat[] = [], words: Word[] = []
  let t = 0, silent = true
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (!/[a-záéíóúüñ]/.test(p)) {
      const hush = PAUSE[p]
      if (!hush || silent) continue
      // Se cierra la boca y se espera; de varios signos seguidos, el más largo
      let long = hush
      while (PAUSE[parts[i + 1]]) long = Math.max(long, PAUSE[parts[++i]])
      beats.push({ t: t + 0.09 / rate, mouth: REST })
      t += long / rate
      if (i + 1 < parts.length) beats.push({ t: Math.max(t - 0.06 / rate, beats[beats.length - 1].t + 1e-3), mouth: REST })
      silent = true
      continue
    }
    const sounds = lang === "es" ? spanish(p.replaceAll("'", "")) : english(p.replaceAll("'", "")), last = i + 1 >= parts.length || !!PAUSE[parts[i + 1]], start = t
    if (!sounds.length) continue
    if (silent && !beats.length) t += 0.08 / rate
    sounds.forEach(({ s, strong }, k) => {
      const vowel = "aeiou".includes(s), final = last && k >= sounds.length - 2 && vowel, long = ((LONG[s] ?? 0.07) * (strong ? 1.3 : 1) * (final ? 1.35 : 1)) / rate, look = LOOKS[s] ?? REST, more = strong ? 1.12 : vowel ? 0.85 : 1
      beats.push({ t: t + long / 2, mouth: { ...look, open: Math.min(1, look.open * more) }, ...(strong ? { strong: true } : {}), ...(s === "S" || s === "X" ? { hiss: true } : {}) })
      t += long
    })
    words.push({ text: p, start, end: t })
    silent = false
  }
  if (!words.length) return { beats: [], words: [], length: 0 }
  if (!silent) beats.push({ t: t + 0.1 / rate, mouth: REST })
  return { beats, words, length: Math.max(t, beats[beats.length - 1].t) }
}
