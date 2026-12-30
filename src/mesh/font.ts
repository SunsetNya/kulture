// Letras: lee fuentes TrueType (.ttf, .ttc) instaladas en el equipo o puestas en proyectos/fuentes/ y da sus contornos.
// Un agente las pide por su nombre ("georgia bold"), nunca por una ruta.

import { hypot2 } from "../math/vec.ts"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { KultureError, suggest } from "../core/errors.ts"
import { outside, stampWith } from "../core/outside.ts"
import { meltLoops } from "./boolean.ts"
import type { P2 } from "./outline.ts"
import { drawnOrder } from "./scripts.ts"

/** Carpetas donde se buscan. El motor añade la del proyecto. */
export const fontDirs: string[] = [
  join(process.env.WINDIR ?? "C:/Windows", "Fonts"), join(process.env.LOCALAPPDATA ?? "", "Microsoft/Windows/Fonts"),
  "/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts", join(homedir(), "Library/Fonts"),
  "/usr/share/fonts", "/usr/local/share/fonts", join(homedir(), ".fonts"), join(homedir(), ".local/share/fonts"),
]
/** Nombre habitual → principio del archivo, cuando no se parecen. */
const FILES: Record<string, string> = {
  arial: "arial", "arial bold": "arialbd", "arial italic": "ariali", "arial black": "ariblk", georgia: "georgia", "georgia bold": "georgiab", "georgia italic": "georgiai", times: "times", "times new roman": "times", "times bold": "timesbd",
  courier: "cour", "courier new": "cour", "courier bold": "courbd", calibri: "calibri", "calibri bold": "calibrib", verdana: "verdana", "verdana bold": "verdanab", impact: "impact", "comic sans": "comic", consolas: "consola", "consolas bold": "consolab",
  "segoe ui": "segoeui", "segoe ui bold": "segoeuib", "segoe script": "segoesc", trebuchet: "trebuc", tahoma: "tahoma", bahnschrift: "bahnschrift", garamond: "gara", "brush script": "brushsci",
}
/** Cómo acaba el archivo de cada estilo: georgiaz, arialbi, dejavusans-boldoblique. */
const STYLES: Record<string, string[]> = { bold: ["bd", "b", "-bold"], italic: ["i", "it", "-italic", "-oblique"], "bold italic": ["bi", "z", "-bolditalic", "-boldoblique"] }
const DEFAULTS = ["arial", "helvetica", "liberationsans-regular", "dejavusans", "notosans-regular"]

let catalog: Map<string, string> | null = null
function fonts(): Map<string, string> {
  if (catalog) return catalog
  catalog = new Map()
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || !dir || !existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), depth + 1)
      else if (/\.tt[fc]$/i.test(e.name)) catalog!.set(e.name.replace(/\.tt[fc]$/i, "").toLowerCase(), join(dir, e.name))
    }
  }
  for (const d of fontDirs) walk(d, 0)
  return catalog
}
/** Para el motor: añade la carpeta de fuentes del proyecto. */
export function addFontDir(dir: string): void {
  if (fontDirs.includes(dir)) return
  fontDirs.push(dir)
  catalog = null
}

type Font = { em: number; ascent: number; descent: number; /** ¿Tiene dibujo para esa letra? */ has(c: number): boolean; glyph(c: number): { loops: { p: P2; on: boolean }[][]; width: number }; kern(a: number, b: number): number }
const loaded = new Map<string, Font>()

/** Cuál de las que hay es la que se pide. */
function fontNamed(name: string | undefined): string | undefined {
  const all = fonts()
  if (name === undefined) return DEFAULTS.find((d) => all.has(d)) ?? all.keys().next().value
  const n = name.trim().toLowerCase(), flat = n.replace(/[^a-z0-9]/g, ""), [, family, style] = /^(.*?) (bold italic|bold|italic)$/.exec(n) ?? [], base = family && (FILES[family] ?? family.replace(/[^a-z0-9]/g, ""))
  return [FILES[n], n, flat, ...(base ? STYLES[style].map((s) => base + s) : [])].find((k) => k && all.has(k)) ?? [...all.keys()].find((k) => k.replace(/[^a-z0-9]/g, "") === flat) ?? [...all.keys()].filter((k) => k.replace(/[^a-z0-9]/g, "").startsWith(flat)).sort((a, b) => a.length - b.length)[0]
}
// La que se usa si no se dice cuál va con el nombre vacío: ninguna se llama así
stampWith("font", (name) => { const key = fontNamed(name || undefined), full = key && fonts().get(key), st = full && statSync(full, { throwIfNoEntry: false }); return st ? `${full}|${st.mtimeMs}|${st.size}` : "" })

function findFont(name: string | undefined, path: string): Font {
  outside("font", name ?? "")
  const all = fonts(), key = fontNamed(name)
  if (!key) {
    const names = [...new Set([...Object.keys(FILES).filter((f) => all.has(FILES[f])), ...all.keys()])]
    throw new KultureError("not_found", name === undefined ? "No hay ninguna fuente TrueType en este equipo." : `No encuentro la fuente "${name}".`, { path: `${path}.font`, hint: `Hay, entre otras: ${Object.keys(FILES).filter((f) => all.has(FILES[f])).join(", ") || names.slice(0, 20).join(", ")}. También puedes dejar un .ttf en proyectos/fuentes/.${suggest(name ?? "", names)}` })
  }
  let f = helped.get(key)
  if (!f) helped.set(key, (f = helping(open(key), key)))
  return f
}
const open = (key: string): Font => { let f = loaded.get(key); if (!f) loaded.set(key, (f = readFont(readFileSync(fonts().get(key)!), key))); return f }
const helped = new Map<string, Font>()
/** Fuentes con muchas escrituras, para las letras que no traiga la que se pide: chino, japonés, coreano, árabe, símbolos. */
const HELPERS = ["segoeui", "arial", "msyh", "yugothm", "msgothic", "malgun", "simsun", "leelawui", "nirmala", "seguisym", "notosanssc-regular", "notosansjp-regular", "notosanskr-regular", "notosansarabic-regular", "notosanshebrew-regular", "notosanssymbols2-regular", "dejavusans", "arialunicode", "arial unicode", "hiragino sans gb", "applesdgothicneo"]
/** La misma fuente, que para lo que no tiene usa otra a su tamaño. Si no la hay, su cuadro de siempre. */
function helping(font: Font, key: string): Font {
  const other = new Map<number, Font | null>(), helper = (c: number): Font | null => {
    let f = other.get(c)
    if (f === undefined) other.set(c, (f = HELPERS.filter((k) => k !== key && fonts().has(k)).reduce<Font | null>((got, k) => { if (got) return got; try { const x = open(k); return x.has(c) ? x : null } catch { return null } }, null)))
    return f
  }, drawn = new Map<number, ReturnType<Font["glyph"]>>()
  return {
    ...font, has: (c) => font.has(c) || !!helper(c),
    glyph(c) {
      if (font.has(c) || c <= 32) return font.glyph(c)
      const f = helper(c)
      if (!f) return font.glyph(c)
      let g = drawn.get(c)
      if (!g) { const own = f.glyph(c), k = font.em / f.em; drawn.set(c, (g = { width: own.width * k, loops: own.loops.map((l) => l.map((q) => ({ on: q.on, p: [q.p[0] * k, q.p[1] * k] as P2 }))) })) }
      return g
    },
    kern: (a, b) => (font.has(a) && font.has(b) ? font.kern(a, b) : 0),
  }
}
/** Las letras de un texto que ninguna fuente de este equipo sabe dibujar: salen como un cuadro. */
export const lacking = (text: string, name?: string): string[] => { const f = findFont(name, "text"); return [...new Set(drawnOrder(text))].filter((c) => c.codePointAt(0)! > 32 && !f.has(c.codePointAt(0)!)) }

/** Lee lo necesario de un archivo TrueType: contornos, anchos, tabla de caracteres y pares de ajuste. */
function readFont(buf: Buffer, name: string): Font {
  const unusable = (why: string): never => {
    throw new KultureError("unsupported", `La fuente "${name}" no se puede usar: ${why}.`, { hint: "Usa una fuente TrueType corriente: arial, georgia, verdana…" })
  }
  const start = buf.toString("latin1", 0, 4) === "ttcf" ? buf.readUInt32BE(12) : 0
  const tables = new Map<string, number>()
  for (let i = 0, n = buf.readUInt16BE(start + 4); i < n; i++) tables.set(buf.toString("latin1", start + 12 + i * 16, start + 16 + i * 16), buf.readUInt32BE(start + 12 + i * 16 + 8))
  const table = (t: string): number => tables.get(t) ?? unusable(`no tiene la tabla ${t}`)
  const head = table("head"), glyf = table("glyf"), loca = table("loca"), hhea = table("hhea"), hmtx = table("hmtx"), cmap = table("cmap")
  const em = buf.readUInt16BE(head + 18), long = buf.readInt16BE(head + 50) === 1, metrics = buf.readUInt16BE(hhea + 34), count = buf.readUInt16BE(table("maxp") + 4)
  // Caracteres → dibujos: la tabla Unicode más completa
  let sub = 0, format = 0
  for (let i = 0, n = buf.readUInt16BE(cmap + 2); i < n; i++) {
    const at = cmap + buf.readUInt32BE(cmap + 8 + i * 8), f = buf.readUInt16BE(at), platform = buf.readUInt16BE(cmap + 4 + i * 8)
    if ((f === 12 || (f === 4 && format !== 12)) && (platform === 3 || platform === 0)) {
      sub = at
      format = f
    }
  }
  if (!sub) unusable("no tiene tabla de caracteres Unicode")
  const index = (c: number): number => {
    if (format === 12) {
      for (let i = 0, n = buf.readUInt32BE(sub + 12); i < n; i++) {
        const o = sub + 16 + i * 12
        if (c >= buf.readUInt32BE(o) && c <= buf.readUInt32BE(o + 4)) return buf.readUInt32BE(o + 8) + c - buf.readUInt32BE(o)
      }
      return 0
    }
    const segs = buf.readUInt16BE(sub + 6) / 2
    for (let i = 0; i < segs; i++) {
      if (c > buf.readUInt16BE(sub + 14 + i * 2)) continue
      const s = sub + 16 + segs * 2 + i * 2, from = buf.readUInt16BE(s)
      if (c < from) return 0
      const delta = buf.readInt16BE(s + segs * 2), o = s + segs * 4, range = buf.readUInt16BE(o)
      if (!range) return (c + delta) & 0xffff
      const g = buf.readUInt16BE(o + range + (c - from) * 2)
      return g ? (g + delta) & 0xffff : 0
    }
    return 0
  }
  const pairs = new Map<number, number>(), kern = tables.get("kern")
  if (kern !== undefined && buf.readUInt16BE(kern) === 0 && buf.readUInt16BE(kern + 2) > 0) for (let i = 0, n = buf.readUInt16BE(kern + 10); i < n; i++) pairs.set(buf.readUInt32BE(kern + 18 + i * 6), buf.readInt16BE(kern + 22 + i * 6))

  const outline = (g: number, depth = 0): { p: P2; on: boolean }[][] => {
    if (g >= count || depth > 6) return []
    const a = glyf + (long ? buf.readUInt32BE(loca + g * 4) : buf.readUInt16BE(loca + g * 2) * 2), b = glyf + (long ? buf.readUInt32BE(loca + g * 4 + 4) : buf.readUInt16BE(loca + g * 2 + 2) * 2)
    if (a === b) return []
    const n = buf.readInt16BE(a)
    let i = a + 10
    if (n < 0) {
      // Compuesto: otros dibujos, movidos y escalados (á = a + ´)
      const out: { p: P2; on: boolean }[][] = []
      for (let more = true; more; ) {
        const flags = buf.readUInt16BE(i), child = buf.readUInt16BE(i + 2)
        i += 4
        const [dx, dy] = flags & 1 ? [buf.readInt16BE(i), buf.readInt16BE(i + 2)] : [buf.readInt8(i), buf.readInt8(i + 1)]
        i += flags & 1 ? 4 : 2
        const f = () => ((i += 2), buf.readInt16BE(i - 2) / 16384)
        let m = [1, 0, 0, 1]
        if (flags & 8) m = [f(), 0, 0, 0].map((_v, k, s) => (k === 0 || k === 3 ? s[0] : 0))
        else if (flags & 0x40) m = [f(), 0, 0, f()]
        else if (flags & 0x80) m = [f(), f(), f(), f()]
        const [mx, my] = flags & 2 ? [dx, dy] : [0, 0]
        for (const l of outline(child, depth + 1)) out.push(l.map((q) => ({ on: q.on, p: [q.p[0] * m[0] + q.p[1] * m[2] + mx, q.p[0] * m[1] + q.p[1] * m[3] + my] })))
        more = !!(flags & 0x20)
      }
      return out
    }
    const ends = Array.from({ length: n }, (_, k) => buf.readUInt16BE(i + k * 2)), total = (ends[n - 1] ?? -1) + 1
    i += n * 2
    i += 2 + buf.readUInt16BE(i)
    const flags: number[] = []
    while (flags.length < total) {
      const f = buf[i++]
      flags.push(f)
      if (f & 8) for (let r = buf[i++]; r > 0; r--) flags.push(f)
    }
    const axis = (short: number, same: number) => {
      let v = 0
      return flags.slice(0, total).map((f) => {
        if (f & short) v += f & same ? buf[i++] : -buf[i++]
        else if (!(f & same)) {
          v += buf.readInt16BE(i)
          i += 2
        }
        return v
      })
    }
    const xs = axis(2, 16), ys = axis(4, 32)
    return ends.map((e, k) => {
      const from = k ? ends[k - 1] + 1 : 0
      return Array.from({ length: e - from + 1 }, (_, j) => ({ p: [xs[from + j], ys[from + j]] as P2, on: !!(flags[from + j] & 1) }))
    })
  }
  const cache = new Map<number, ReturnType<Font["glyph"]>>()
  return {
    em, ascent: buf.readInt16BE(hhea + 4), descent: buf.readInt16BE(hhea + 6),
    has: (c) => index(c) > 0,
    glyph(c) {
      let g = cache.get(c)
      if (!g) {
        const id = index(c)
        cache.set(c, (g = { loops: outline(id), width: buf.readUInt16BE(hmtx + Math.min(id, metrics - 1) * 4) }))
      }
      return g
    },
    kern: (a, b) => (pairs.size ? (pairs.get(((index(a) << 16) | index(b)) >>> 0) ?? 0) : 0),
  }
}

/** Una línea de texto: lo que mide y, de cada letra, de qué palabra es y sus contornos, con el renglón en 0 y hacia arriba. */
export type LineShape = { readonly width: number; readonly glyphs: readonly { readonly word: number; readonly loops: readonly P2[][] }[] }
/** `gap` y `wordGap`: lo que se separa de más cada letra de la siguiente (también detrás de la última, como en la web) y cada palabra, en las mismas unidades que `size`. `steps`: tramos de cada curva. */
export function lineShape(text: string, { size, font: name, gap = 0, wordGap = 0, steps = 6 }: { readonly size: number; readonly font?: string; readonly gap?: number; readonly wordGap?: number; readonly steps?: number }): LineShape {
  const font = findFont(name, "text"), H = font.glyph(72).loops.flat().map((q) => q.p[1]), k = size / (H.length ? Math.max(...H) - Math.min(...H) : font.em * 0.7), glyphs: { word: number; loops: P2[][] }[] = []
  let x = 0, prev = 0, word = 0
  for (const ch of drawnOrder(text)) {
    const c = ch.codePointAt(0)!, g = font.glyph(c)
    if (prev) x += font.kern(prev, c) * k
    if (ch === " ") word++
    else glyphs.push({ word, loops: meltLoops(g.loops.map((l) => flatten(l, steps))).map((l) => l.map(([a, b]): P2 => [x + a * k, b * k])) })
    x += g.width * k + gap + (ch === " " || ch === "\u00a0" ? wordGap : 0)
    prev = c
  }
  return { width: x, glyphs }
}

/** Lo que mide una mayúscula de esa fuente por cada unidad de su cuerpo (el «tamaño de letra» de los demás programas). */
export function capOf(name?: string): number {
  const font = findFont(name, "font"), H = font.glyph(72).loops.flat().map((q) => q.p[1])
  return H.length ? (Math.max(...H) - Math.min(...H)) / font.em : 0.7
}
/** ¿Hay alguna fuente que valga para ese nombre? Sin leerla, y sin preparar un error si no está. */
export const hasFont = (name: string): boolean => (outside("font", name), !!fontNamed(name))
/** Hasta dónde sube y baja una fuente y lo que mide una x, por cada unidad de su cuerpo. */
export function reachOfFont(name?: string): { ascent: number; descent: number; x: number } {
  const font = findFont(name, "font"), X = font.glyph(120).loops.flat().map((q) => q.p[1])
  return { ascent: font.ascent / font.em, descent: -font.descent / font.em, x: X.length ? Math.max(...X) / font.em : 0.5 }
}
/** Contornos de un texto. `size` es la altura de una mayúscula en metros; el conjunto queda centrado. */
export function textLoops(o: { text: string; size?: number; font?: string; align?: string; spacing?: number; lineHeight?: number }, path: string, steps: number): P2[][] {
  if (typeof o.text !== "string" || !o.text.trim()) throw new KultureError("bad_params", `\`${path}.text\` es el texto que se escribe.`, { path: `${path}.text` })
  if (o.text.length > 2000) throw new KultureError("bad_params", "El texto es demasiado largo (máximo 2000 letras).", { path: `${path}.text` })
  const size = o.size ?? 0.1
  if (!(typeof size === "number" && size > 0)) throw new KultureError("bad_params", `\`${path}.size\` es la altura de una mayúscula en metros.`, { path: `${path}.size` })
  if (o.align !== undefined && !["left", "center", "right"].includes(o.align)) throw new KultureError("bad_params", `\`${path}.align\` vale left, center o right.`, { path: `${path}.align` })
  const font = findFont(o.font, path)
  const H = font.glyph(72).loops.flat().map((q) => q.p[1]), cap = H.length ? Math.max(...H) - Math.min(...H) : font.em * 0.7, k = size / cap
  const lines = o.text.split("\n").map((line) => {
    const loops: P2[][] = []
    let x = 0, prev = 0, tail = 0
    for (const ch of drawnOrder(line)) {
      const c = ch.codePointAt(0)!, g = font.glyph(c)
      if (prev) x += font.kern(prev, c) * k
      for (const l of meltLoops(g.loops.map((l) => flatten(l, steps)))) loops.push(l.map(([a, b]) => [x + a * k, b * k]))
      tail = g.width * k * (o.spacing ?? 0)
      x += g.width * k + tail
      prev = c
    }
    // Lo que se separa de la siguiente no cuenta detrás de la última: si no, no quedaría centrado
    return { loops, width: x - tail }
  })
  const width = Math.max(...lines.map((l) => l.width)), step = size * (o.lineHeight ?? 1.7)
  const out = lines.flatMap((l, i) => {
    const x = o.align === "left" ? 0 : o.align === "right" ? width - l.width : (width - l.width) / 2
    return l.loops.map((r) => r.map(([a, b]) => [a + x - width / 2, b - i * step + ((lines.length - 1) * step) / 2 - size / 2] as P2))
  })
  if (!out.length) throw new KultureError("bad_params", "Ese texto no tiene ninguna letra que dibujar.", { path: `${path}.text` })
  return out
}

/** Contorno de letra (curvas cuadráticas con puntos intermedios implícitos) como puntos. */
function flatten(l: { p: P2; on: boolean }[], steps: number): P2[] {
  const n = l.length, out: P2[] = []
  if (!n) return out
  const mid = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  // Se empieza en un punto de la curva
  let s = l.findIndex((q) => q.on)
  const first: P2 = s < 0 ? mid(l[0].p, l[n - 1].p) : l[s].p
  if (s < 0) s = -1
  let cur = first
  out.push(cur)
  for (let i = 1; i <= n; i++) {
    const q = l[(s + i + n) % n]
    if (i === n && s >= 0) break
    if (q.on) {
      cur = q.p
      out.push(cur)
      continue
    }
    const next = i === n || (s < 0 && i === n) ? null : l[(s + i + 1 + n) % n]
    const last = s >= 0 ? i === n - 1 : i === n
    const to: P2 = last ? first : next!.on ? next!.p : mid(q.p, next!.p)
    // Pocos puntos en las curvas cortas o casi rectas
    const bend = hypot2(cur[0] - 2 * q.p[0] + to[0], cur[1] - 2 * q.p[1] + to[1]), m = Math.max(1, Math.min(steps, Math.ceil(Math.sqrt(bend / 12))))
    for (let k = 1; k <= m; k++) {
      const t = k / m, u = 1 - t
      out.push([u * u * cur[0] + 2 * u * t * q.p[0] + t * t * to[0], u * u * cur[1] + 2 * u * t * q.p[1] + t * t * to[1]])
    }
    cur = to
    if (!last && next!.on) i++
  }
  return out
}
