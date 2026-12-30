// Un archivo .svg entero, como figuras planas: sus trazados con su relleno, su raya, su sitio y el grupo en que van, en el orden en que se pintan. Entiende
// estilos en cada figura y en hojas (<style>), grupos, copias (<use>), recortes, degradados y textos. Nada del archivo se ejecuta ni se busca fuera de él.

import { KultureError } from "../core/errors.ts"
import { type P2, type Track, svgPaths } from "../mesh/svgpath.ts"
import { imageSize } from "./image.ts"

export type Stop = { at: number; color: string; opacity: number }
/**
 * Con qué se pinta: un color, un degradado o una imagen. `to` lleva un punto del dibujo a sus coordenadas: en un degradado recto, la primera va de 0 a 1 de punta a
 * punta; en uno redondo, el centro es el cero y el borde está a uno; en una imagen, (0, 0) es su esquina de arriba a la izquierda y (1, 1) la de abajo a la derecha.
 */
export type Ink = { color: string; opacity: number; fade?: { kind: "linear" | "radial"; to: Matrix; stops: Stop[]; /** Lo que tapa además de lo que digan sus colores. */ alpha: number }; photo?: { bytes: Uint8Array; to: Matrix; /** Se repite. */ tile: boolean } }
type Line = Ink & { width: number; cap: "butt" | "round" | "square"; join: "miter" | "round" | "bevel"; dash: number[]; shift: number }
/** Un trozo de texto con la misma letra. `skip`: lo que se corre desde donde acaba el de antes; `lift`: lo que baja de su renglón. `inks`: con qué se pinta, sabiendo ya qué ocupa. */
export type Run = { text: string; size: number; /** Las letras que pide, por orden. */ fonts: string[]; gap: number; wordGap: number; skip: P2; lift: number; base: string; name: string; inks: (box: Track[]) => { fill: Ink | null; stroke: Line | null } }
export type Figure = {
  name: string | null
  /** Los grupos con nombre en los que está, de fuera adentro. */
  groups: string[]
  tracks: Track[]
  fill: Ink | null
  rule: "NonZero" | "EvenOdd"
  stroke: Line | null
  /** Solo se ve lo que cae dentro de todos estos recortes. */
  clip: readonly P2[][][]
  text?: { runs: Run[]; at: P2; anchor: "start" | "middle" | "end"; matrix: Matrix; /** Lo que tiene que medir. */ length: number }
}
export type Drawing = { figures: Figure[]; /** Lo que mide el dibujo, en sus unidades, y dónde empieza. */ box: { x: number; y: number; w: number; h: number }; /** Metros de cada unidad, si el archivo va en medidas de verdad. */ metre: number | null; notes: string[] }
export type Matrix = [number, number, number, number, number, number]

type Node = { tag: string; attrs: Record<string, string>; kids: Node[]; text: string; up: Node | null }
type Rule = { parts: { tag: string; id: string; classes: string[] }[]; weight: number; set: Record<string, string> }
const fail = (why: string): never => { throw new KultureError("bad_file", `El SVG no se puede leer: ${why}.`, { hint: "Ábrelo en el programa del que salió y guárdalo como «SVG simple»." }) }

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" }
/** Lo que lleva texto que se dibuja: ahí cuenta el orden entre lo suelto y lo que va en sus propias etiquetas. */
const WORDY = /^(text|tspan|a|textPath)$/
const plain = (s: string): string => s.replace(/&(#x?[\da-f]+|\w+);/gi, (all, k: string) => { if (k[0] !== "#") return ENTITY[k] ?? all; const n = k[1] === "x" || k[1] === "X" ? parseInt(k.slice(2), 16) : Number(k.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "" })
function tree(text: string): Node {
  const root: Node = { tag: "", attrs: {}, kids: [], text: "", up: null }
  let now = root, count = 0
  for (let p = 0; p < text.length; ) {
    const open = text.indexOf("<", p)
    if (open < 0) break
    if (open > p) { const s = plain(text.slice(p, open)); now.text += s; if (WORDY.test(now.tag)) now.kids.push({ tag: "#", attrs: {}, kids: [], text: s, up: now }) }
    const skip = (start: string, end: string): boolean => { if (!text.startsWith(start, open)) return false; const e = text.indexOf(end, open + start.length); if (start === "<![CDATA[") now.text += text.slice(open + 9, e < 0 ? undefined : e); p = e < 0 ? text.length : e + end.length; return true }
    if (skip("<!--", "-->") || skip("<![CDATA[", "]]>") || skip("<?", "?>")) continue
    if (text.startsWith("<!", open)) { let deep = 0; for (p = open; p < text.length; p++) { if (text[p] === "[") deep++; else if (text[p] === "]") deep--; else if (text[p] === ">" && deep <= 0) break } p++; continue }
    if (text[open + 1] === "/") { const e = text.indexOf(">", open), tag = text.slice(open + 2, e).trim().replace(/^.*:/, ""); for (let n: Node | null = now; n; n = n.up) if (n.tag === tag) { now = n.up ?? root; break } p = e < 0 ? text.length : e + 1; continue }
    const head = /^<([\w:.-]+)/.exec(text.slice(open, open + 200))
    if (!head) { p = open + 1; continue }
    const attrs: Record<string, string> = {}, one = /\s*([^\s=>/"']+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'))?|\s*(\/?>)/y
    one.lastIndex = open + head[0].length
    let shut = ""
    for (let m = one.exec(text); m; m = one.exec(text)) { if (m[4]) { shut = m[4]; break } attrs[m[1]] = plain(m[2] ?? m[3] ?? "") }
    if (!shut) fail("una etiqueta se queda a medias")
    p = one.lastIndex
    if (++count > 200_000) fail("tiene demasiados elementos")
    const n: Node = { tag: head[1].replace(/^.*:/, ""), attrs, kids: [], text: "", up: now }
    now.kids.push(n)
    if (shut === ">") now = n
  }
  return root
}

/** Las reglas de una hoja de estilos: etiquetas, clases, nombres y unos dentro de otros. Lo demás no se mira. */
function sheet(css: string): Rule[] {
  const out: Rule[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@[^{;]*(;|\{(?:[^{}]*\{[^{}]*\})*[^{}]*\})/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const set = declared(m[2])
    for (const sel of m[1].split(",")) {
      const parts = sel.replace(/:root\b/, "svg").trim().split(/[\s>]+/).filter(Boolean).map((s) => ({ tag: /^[\w-]+/.exec(s)?.[0] ?? "", id: /#([\w-]+)/.exec(s)?.[1] ?? "", classes: [...s.matchAll(/\.([\w-]+)/g)].map((c) => c[1]) }))
      if (parts.length && !/[:[+~]/.test(sel.replace(/:root\b/, ""))) out.push({ parts, set, weight: parts.reduce((n, p) => n + (p.id ? 100 : 0) + p.classes.length * 10 + (p.tag ? 1 : 0), 0) })
    }
  }
  return out.map((r, i) => ({ r, i })).sort((a, b) => a.r.weight - b.r.weight || a.i - b.i).map((x) => x.r)
}
const declared = (s: string): Record<string, string> => Object.fromEntries(s.split(";").flatMap((d) => { const i = d.indexOf(":"); return i > 0 ? [[d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).replace(/!important/i, "").trim()]] : [] }))

const mul = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
const put = (m: Matrix, [x, y]: P2): P2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const ONE: Matrix = [1, 0, 0, 1, 0, 0]
const undone = (m: Matrix): Matrix | null => { const d = m[0] * m[3] - m[1] * m[2]; return Math.abs(d) > 1e-300 ? [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d] : null }
const numbers = (s: string | undefined): number[] => (s?.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number)
function moved(s: string | undefined): Matrix {
  let m = ONE
  for (const [, how, args] of (s ?? "").matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = numbers(args), a = ((v[0] ?? 0) * Math.PI) / 180, c = Math.cos(a), n = Math.sin(a)
    if (how === "matrix" && v.length === 6) m = mul(m, v as Matrix)
    else if (how === "translate") m = mul(m, [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0])
    else if (how === "scale") m = mul(m, [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0])
    else if (how === "rotate") m = mul(mul(mul(m, [1, 0, 0, 1, v[1] ?? 0, v[2] ?? 0]), [c, n, -n, c, 0, 0]), [1, 0, 0, 1, -(v[1] ?? 0), -(v[2] ?? 0)])
    else if (how === "skewX") m = mul(m, [1, 0, Math.tan(a), 1, 0, 0])
    else if (how === "skewY") m = mul(m, [1, Math.tan(a), 0, 1, 0, 0])
  }
  return m
}

// Los colores con nombre de la web, que no son los de Kulture: «green» aquí es #008000
const NAMES = "aliceblue f0f8ff antiquewhite faebd7 aqua 0ff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000 blanchedalmond ffebcd blue 00f blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 0ff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia f0f gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 789 lightslategrey 789 lightsteelblue b0c4de lightyellow ffffe0 lime 0f0 limegreen 32cd32 linen faf0e6 magenta f0f maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 639 red f00 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white fff whitesmoke f5f5f5 yellow ff0 yellowgreen 9acd32"
let named: Map<string, string> | null = null
/** Un color de SVG: #rrggbb y su opacidad, o null si no lo es. */
export function svgColor(s: string): { color: string; opacity: number } | null {
  const v = s.trim().toLowerCase(), hex = /^#([\da-f]{3,8})$/.exec(v)?.[1], two = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")
  if (hex) { const h = hex.length < 5 ? [...hex].map((c) => c + c).join("") : hex; return h.length === 6 || h.length === 8 ? { color: `#${h.slice(0, 6)}`, opacity: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 } : null }
  const f = /^(rgb|hsl)a?\(([^)]*)\)/.exec(v)
  if (f) {
    const parts = f[2].split(/[\s,/]+/).filter(Boolean), at = (i: number, full: number): number => { const n = parseFloat(parts[i] ?? "0"); return parts[i]?.endsWith("%") ? (n / 100) * full : n }, opacity = parts[3] === undefined ? 1 : at(3, 1)
    if (f[1] === "rgb") return { color: `#${two(at(0, 255))}${two(at(1, 255))}${two(at(2, 255))}`, opacity }
    const h = (((at(0, 360) % 360) + 360) % 360) / 30, sat = at(1, 1), l = at(2, 1), a = sat * Math.min(l, 1 - l), c = (n: number): number => { const k = (n + h) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) }
    return { color: `#${two(c(0))}${two(c(8))}${two(c(4))}`, opacity }
  }
  if (v === "transparent") return { color: "#000000", opacity: 0 }
  if (!named) { const w = NAMES.split(" "); named = new Map(); for (let i = 0; i < w.length; i += 2) named.set(w[i], w[i + 1]) }
  const n = named.get(v)
  return n ? svgColor(`#${n}`) : null
}

/** Lo que pasa de un grupo a lo que lleva dentro. */
const INHERITED = ["fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "color", "visibility", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "letter-spacing", "word-spacing", "dominant-baseline", "clip-rule"]
type Style = Record<string, string>
/** Las variables de un valor, por lo que valen: `var(--tinta, #333)`. Sin valor ni recambio, nada. */
function solved(v: string, s: Style, deep = 0): string {
  const at = v.indexOf("var(")
  if (at < 0 || deep > 20) return v
  let open = 1, end = at + 4
  for (; end < v.length && open; end++) if (v[end] === "(") open++; else if (v[end] === ")") open--
  const inner = v.slice(at + 4, end - 1), cut = inner.indexOf(","), name = (cut < 0 ? inner : inner.slice(0, cut)).trim(), got = s[name] ?? (cut < 0 ? "" : inner.slice(cut + 1).trim())
  return solved(v.slice(0, at) + solved(got, s, deep + 1) + v.slice(end), s, deep + 1)
}
/** `font: bold 12px/1.2 Arial, sans-serif`, en sus partes. */
function unfold(s: Style): Style {
  const m = /^(.*?)\s*([\d.]+(?:px|pt|pc|mm|cm|in|em|rem|%)|(?:x+-)?(?:small|large)|medium)(?:\s*\/\s*[\w.%]+)?\s+(.+)$/.exec(s.font ?? "")
  if (!m) return s
  return { "font-family": m[3], "font-size": m[2], ...(/bold|[6-9]00/.test(m[1]) ? { "font-weight": "bold" } : {}), ...(/italic|oblique/.test(m[1]) ? { "font-style": "italic" } : {}), ...s }
}
const UNIT: Record<string, number> = { px: 1, "": 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6 }

/** Lee un SVG. `steps`: en cuántos tramos se parte cada curva. */
export function readSVG(text: string, steps: number): Drawing {
  const doc = tree(text.replace(/^\uFEFF/, "")), root = (function find(n: Node): Node | null { if (n.tag === "svg") return n; for (const k of n.kids) { const f = find(k); if (f) return f } return null })(doc)
  if (!root) return fail("no lleva ningún <svg>")
  const vars = text.includes("var("), ids = new Map<string, Node>(), notes = new Set<string>(), rules: Rule[] = [], figures: Figure[] = []
  ;(function walk(n: Node): void { if (n.attrs.id && !ids.has(n.attrs.id)) ids.set(n.attrs.id, n); if (n.tag === "style") rules.push(...sheet(n.text)); n.kids.forEach(walk) })(root)
  const matches = (n: Node, p: Rule["parts"][number]): boolean => (!p.tag || p.tag === n.tag) && (!p.id || p.id === n.attrs.id) && (!p.classes.length || (() => { const c = (n.attrs.class ?? "").split(/\s+/); return p.classes.every((x) => c.includes(x)) })())
  const own = (n: Node): Style => {
    const s: Style = {}
    for (const [k, v] of Object.entries(n.attrs)) s[k.toLowerCase()] = v
    for (const r of rules) {
      let k = r.parts.length - 1
      if (!matches(n, r.parts[k])) continue
      k--
      for (let a = n.up; a && k >= 0; a = a.up) if (matches(a, r.parts[k])) k--
      if (k < 0) Object.assign(s, r.set)
    }
    if (n.attrs.style) Object.assign(s, declared(n.attrs.style))
    return s.font ? unfold(s) : s
  }
  const view = numbers(root.attrs.viewBox ?? root.attrs.viewbox), wide = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*(\w*|%)/i.exec(root.attrs.width ?? ""), high = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*(\w*|%)/i.exec(root.attrs.height ?? "")
  const px = (m: RegExpExecArray | null): number | null => (m && m[2] !== "%" ? Number(m[1]) * (UNIT[m[2].toLowerCase()] ?? 1) : null), W = px(wide), H = px(high)
  const box = view.length === 4 && view[2] > 0 && view[3] > 0 ? { x: view[0], y: view[1], w: view[2], h: view[3] } : { x: 0, y: 0, w: W ?? 100, h: H ?? 100 }
  // Una medida de verdad (mm, cm, pulgadas) manda; en píxeles, no dice lo que mide
  const real = wide && /^(mm|cm|in|pt|pc|q)$/i.test(wide[2]) && W ? W / box.w : high && /^(mm|cm|in|pt|pc|q)$/i.test(high[2]) && H ? H / box.h : null
  const length = (v: string | undefined, or: number, full: number, em = 16): number => { const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(%|\w*)/i.exec(v ?? ""); if (!m) return or; const n = Number(m[1]), u = m[2].toLowerCase(); return u === "%" ? (n / 100) * full : u === "em" ? n * em : u === "rem" ? n * 16 : n * (UNIT[u] ?? 1) }
  const diagonal = Math.hypot(box.w, box.h) / Math.SQRT2, target = (n: Node): Node | undefined => { const h = n.attrs.href ?? n.attrs["xlink:href"]; return h?.startsWith("#") ? ids.get(h.slice(1)) : undefined }

  /** Los trazados de una figura, en sus propias coordenadas. */
  const drawn = (n: Node, s: Style): Track[] => {
    const a = (k: string, full: number, or = 0): number => length(s[k], or, full)
    if (n.tag === "path") return svgPaths(s.d ?? "", steps, (why) => void notes.add(`${n.attrs.id ? `«${n.attrs.id}»` : "Algún trazado"} se queda a medias, hasta donde se entiende: ${why}`))
    if (n.tag === "rect") {
      const x = a("x", box.w), y = a("y", box.h), w = a("width", box.w), h = a("height", box.h)
      if (!(w > 0 && h > 0)) return []
      const rx = Math.min(w / 2, Math.max(0, a("rx", box.w, a("ry", box.h)))), ry = Math.min(h / 2, Math.max(0, a("ry", box.h, a("rx", box.w))))
      return svgPaths(rx > 0 && ry > 0 ? `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z` : `M${x} ${y}H${x + w}V${y + h}H${x}Z`, steps, fail)
    }
    if (n.tag === "circle" || n.tag === "ellipse") { const x = a("cx", box.w), y = a("cy", box.h), rx = n.tag === "circle" ? a("r", diagonal) : a("rx", box.w), ry = n.tag === "circle" ? rx : a("ry", box.h); return rx > 0 && ry > 0 ? svgPaths(`M${x + rx} ${y}A${rx} ${ry} 0 0 1 ${x - rx} ${y}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`, steps, fail) : [] }
    if (n.tag === "line") return [{ points: [[a("x1", box.w), a("y1", box.h)], [a("x2", box.w), a("y2", box.h)]], closed: false }]
    const v = numbers(s.points), points: P2[] = []
    for (let i = 0; i + 1 < v.length; i += 2) points.push([v[i], v[i + 1]])
    return points.length > 1 ? [{ points, closed: n.tag === "polygon" }] : []
  }
  /** Un estilo con sus variables puestas: las suyas o las que hereda. */
  const filled = (own: Style, from: Style): Style => { if (!vars) return own; let out = own; for (const k in own) if (own[k].includes("var(")) { if (out === own) out = { ...own }; out[k] = solved(own[k], { ...from, ...own }) } return out }
  const flat = (tracks: Track[], m: Matrix): Track[] => tracks.map(({ points, closed }) => ({ points: points.map((p) => put(m, p)), closed }))
  const reach = (tracks: Track[]): { x: number; y: number; w: number; h: number } => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const { points } of tracks) for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) } return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }

  /** Una imagen puesta en su hueco: sus bytes y cómo se llega a ella desde el dibujo. null si no va dentro del archivo o no se entiende. */
  const pictured = (n: Node, m: Matrix): { bytes: Uint8Array; to: Matrix; frame: P2[] } | null => {
    const href = n.attrs.href ?? n.attrs["xlink:href"] ?? "", data = /^data:image\/(?:png|jpe?g);base64,/i.exec(href)
    if (!data) return null
    const bytes = Buffer.from(href.slice(data[0].length), "base64"), size = imageSize(bytes), x = length(n.attrs.x, 0, box.w), y = length(n.attrs.y, 0, box.h)
    if (!size) return null
    const w = length(n.attrs.width, size[0], box.w), h = length(n.attrs.height, size[1], box.h), how = (n.attrs.preserveAspectRatio ?? "xMidYMid meet").trim(), pick = /slice/.test(how) ? Math.max : Math.min
    let [kx, ky] = [w / size[0], h / size[1]]
    if (!how.startsWith("none")) kx = ky = pick(kx, ky)
    const free = (word: string, room: number): number => (word === "Min" ? 0 : word === "Max" ? room : room / 2), ax = /x(Min|Mid|Max)/.exec(how)?.[1] ?? "Mid", ay = /Y(Min|Mid|Max)/.exec(how)?.[1] ?? "Mid"
    const place = mul(m, [size[0] * kx, 0, 0, size[1] * ky, x + free(ax, w - size[0] * kx), y + free(ay, h - size[1] * ky)]), back = undone(place), cut = pick === Math.max
    return back && w > 0 && h > 0 ? { bytes, to: back, frame: cut ? ([[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as P2[]).map((p) => put(m, p)) : ([[0, 0], [1, 0], [1, 1], [0, 1]] as P2[]).map((p) => put(place, p)) } : null
  }
  const ink = (v: string | undefined, alpha: number, s: Style, tracks: Track[], m: Matrix): Ink | null => {
    const url = /^url\(\s*["']?#([^)"']+)["']?\s*\)\s*(.*)$/.exec(v ?? ""), g = url ? ids.get(url[1]) : undefined
    if (!v || v === "none" || (url && !g && !url[2])) return null
    if (g && /^(linear|radial)Gradient$/.test(g.tag)) {
      const chain: Node[] = []
      for (let n: Node | undefined = g; n && chain.length < 16 && !chain.includes(n); n = target(n)) chain.push(n)
      const get = (k: string): string | undefined => chain.find((n) => n.attrs[k] !== undefined)?.attrs[k], from = chain.find((n) => n.kids.some((c) => c.tag === "stop"))
      const stops = (from?.kids ?? []).filter((c) => c.tag === "stop").map((c): Stop => { const t = filled(own(c), s), at = parseFloat(t.offset ?? "0") / (t.offset?.includes("%") ? 100 : 1), k = svgColor(t["stop-color"] === "currentColor" ? (s.color ?? "#000") : (t["stop-color"] ?? "#000")) ?? { color: "#000000", opacity: 1 }; return { at: Math.max(0, Math.min(1, at || 0)), color: k.color, opacity: k.opacity * parseFloat(t["stop-opacity"] ?? "1") } })
      if (!stops.length) return null
      if (stops.length === 1) return { color: stops[0].color, opacity: stops[0].opacity * alpha }
      const unit = get("gradientUnits") !== "userSpaceOnUse", b = reach(tracks), space = mul(m, mul(unit ? [b.w, 0, 0, b.h, b.x, b.y] : ONE, moved(get("gradientTransform")))), at = (k: string, or: string, full: number): number => { const t = get(k) ?? or; return t.includes("%") ? (parseFloat(t) / 100) * (unit ? 1 : full) : length(t, 0, full) }
      const mean = stops.reduce((n, t) => n + t.opacity, 0) / stops.length, mid = stops.reduce((a, t) => (Math.abs(t.at - 0.5) < Math.abs(a.at - 0.5) ? t : a))
      const linear = g.tag === "linearGradient", back = undone(space)
      if (!back) return { color: mid.color, opacity: mean * alpha }
      if (/^(reflect|repeat)$/.test(get("spreadMethod") ?? "")) notes.add("Algún degradado se repite (spreadMethod), y aquí va una sola vez.")
      if (linear) {
        const [ox, oy] = [at("x1", "0%", box.w), at("y1", "0%", box.h)], dx = at("x2", "100%", box.w) - ox, dy = at("y2", "0%", box.h) - oy, dd = dx * dx + dy * dy
        if (!(dd > 0)) return { color: stops[stops.length - 1].color, opacity: stops[stops.length - 1].opacity * alpha }
        return { color: mid.color, opacity: mean * alpha, fade: { kind: "linear", stops, alpha, to: mul([dx / dd, -dy / dd, dy / dd, dx / dd, -(ox * dx + oy * dy) / dd, (ox * dy - oy * dx) / dd], back) } }
      }
      const [cx, cy, r] = [at("cx", "50%", box.w), at("cy", "50%", box.h), at("r", "50%", diagonal)]
      if (!(r > 0)) return { color: stops[stops.length - 1].color, opacity: stops[stops.length - 1].opacity * alpha }
      if ((get("fx") !== undefined && Math.abs(at("fx", "50%", box.w) - cx) > 0.02 * r) || (get("fy") !== undefined && Math.abs(at("fy", "50%", box.h) - cy) > 0.02 * r)) notes.add("Algún degradado redondo nace a un lado (fx, fy), y aquí sale de su centro.")
      return { color: mid.color, opacity: mean * alpha, fade: { kind: "radial", stops, alpha, to: mul([1 / r, 0, 0, 1 / r, -cx / r, -cy / r], back) } }
    }
    if (g?.tag === "pattern") {
      // Un dibujo que se repite, si lo que lleva es una imagen: así ponen las fotos casi todos los programas
      const b = reach(tracks), part = (k: string, or: string, full: number): number => { const v = g.attrs[k] ?? or; return g.attrs.patternUnits === "userSpaceOnUse" ? length(v, 0, full) : v.includes("%") ? parseFloat(v) / 100 : Number(v) || 0 }
      const unit = (k: string): Matrix => (g.attrs[k] === "objectBoundingBox" ? [b.w, 0, 0, b.h, b.x, b.y] : ONE), base = mul(m, moved(g.attrs.patternTransform)), wide = g.attrs.patternUnits === "userSpaceOnUse" ? part("width", "0", box.w) / (b.w || 1) : part("width", "0", 1), high = g.attrs.patternUnits === "userSpaceOnUse" ? part("height", "0", box.h) / (b.h || 1) : part("height", "0", 1)
      const inner = g.kids.filter((k) => !/^(#|title|desc|defs)$/.test(k.tag)), one = inner.length === 1 ? inner[0] : undefined, pic = one?.tag === "use" ? target(one) : one
      // Sin medidas propias, lo de dentro empieza donde la baldosa
      const corner: Matrix = g.attrs.patternContentUnits === "objectBoundingBox" ? ONE : [1, 0, 0, 1, g.attrs.patternUnits === "userSpaceOnUse" ? part("x", "0", box.w) : b.x + part("x", "0", 1) * b.w, g.attrs.patternUnits === "userSpaceOnUse" ? part("y", "0", box.h) : b.y + part("y", "0", 1) * b.h]
      const made = pic?.tag === "image" ? pictured(pic, mul(mul(mul(base, unit("patternContentUnits")), corner), one === pic ? moved(pic.attrs.transform) : mul(moved(one!.attrs.transform), moved(pic.attrs.transform)))) : null
      if (made) return { color: "#ffffff", opacity: alpha, photo: { ...made, tile: wide < 0.999 || high < 0.999 } }
    }
    if (g) { notes.add("Trae rellenos con dibujo (pattern), que quedan en gris."); return { color: "#808080", opacity: alpha } }
    const c = svgColor(url ? url[2] : v === "currentColor" ? (s.color ?? "#000") : v)
    if (!c) { notes.add(`No se entiende el color "${v.slice(0, 40)}": queda en negro.`); return { color: "#000000", opacity: alpha } }
    return c.opacity * alpha > 0 ? { color: c.color, opacity: c.opacity * alpha } : null
  }
  /** Lo que deja ver un recorte. */
  const window = (v: string | undefined, tracks: Track[], m: Matrix): P2[][] | null => {
    const c = ids.get(/^url\(\s*["']?#([^)"']+)/.exec(v ?? "")?.[1] ?? "")
    if (c?.tag !== "clipPath") return null
    const b = reach(tracks), base = mul(c.attrs.clipPathUnits === "objectBoundingBox" ? mul(m, [b.w, 0, 0, b.h, b.x, b.y]) : m, moved(c.attrs.transform)), out: P2[][] = []
    for (const k of c.kids) { const n = k.tag === "use" ? target(k) : k; if (!n) continue; const s = own(n), at = mul(mul(base, moved(k.attrs.transform)), k === n ? ONE : mul([1, 0, 0, 1, length(k.attrs.x, 0, box.w), length(k.attrs.y, 0, box.h)], moved(n.attrs.transform))); for (const t of flat(drawn(n, s), at)) if (t.points.length > 2) out.push(t.points) }
    // Todos hacia el mismo lado, para que se sumen
    return out.map((l) => { let a = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1] } return a < 0 ? l.toReversed() : l })
  }
  const called = (n: Node): string | null => { const title = n.kids.find((k) => k.tag === "title")?.text.trim(); return n.attrs["inkscape:label"] || n.attrs["data-name"] || title || n.attrs.id || null }

  /** Una máscara de formas blancas deja ver lo mismo que un recorte; con grises o degradados, no. */
  const masked = (v: string | undefined, tracks: Track[], m: Matrix): P2[][] | null => {
    const c = ids.get(/^url\(\s*["']?#([^)"']+)/.exec(v ?? "")?.[1] ?? "")
    if (c?.tag !== "mask") return null
    const b = reach(tracks), base = c.attrs.maskContentUnits === "objectBoundingBox" ? mul(m, [b.w, 0, 0, b.h, b.x, b.y]) : m, out: P2[][] = []
    const under = (n: Node, from: Style, at: Matrix): boolean => n.kids.every((k) => {
      if (k.tag === "#" || k.tag === "title" || k.tag === "defs") return true
      const s: Style = { ...from, ...filled(own(k), from) }, here = mul(at, moved(k.attrs.transform))
      if (k.tag === "g") return under(k, s, here)
      if (!/^(path|rect|circle|ellipse|polygon)$/.test(k.tag)) return false
      const ink = svgColor(s.fill === "currentColor" ? (s.color ?? "#000") : (s.fill ?? "#000"))
      if (!ink || ink.color !== "#ffffff" || ink.opacity * parseFloat(s["fill-opacity"] ?? "1") * parseFloat(s.opacity ?? "1") < 0.98 || (s.stroke && s.stroke !== "none")) return false
      for (const t of flat(drawn(k, s), here)) if (t.points.length > 2) out.push(t.points)
      return true
    })
    return under(c, filled(own(c), {}), base) && out.length ? out : null
  }
  /** Con qué se rellena y con qué se traza algo que lleva ese estilo. */
  const inked = (s: Style, a: number, shape: Track[], at: Matrix): { fill: Ink | null; stroke: Line | null } => {
    const size = Math.sqrt(Math.abs(at[0] * at[3] - at[1] * at[2])), line = ink(s.stroke, a * parseFloat(s["stroke-opacity"] ?? "1"), s, shape, at), width = length(s["stroke-width"], 1, diagonal) * size, cap = s["stroke-linecap"]
    const dash = s["stroke-dasharray"] && s["stroke-dasharray"] !== "none" ? numbers(s["stroke-dasharray"]).map((v) => v * size) : []
    return { fill: ink(s.fill ?? "#000", a * parseFloat(s["fill-opacity"] ?? "1"), s, shape, at), stroke: line && width > 0 ? { ...line, width, cap: cap === "round" ? "round" : cap === "square" ? "square" : "butt", join: s["stroke-linejoin"] === "round" ? "round" : s["stroke-linejoin"] === "bevel" ? "bevel" : "miter", dash: dash.length && dash.some((v) => v > 0) && dash.every((v) => v >= 0) ? (dash.length % 2 ? [...dash, ...dash] : dash) : [], shift: length(s["stroke-dashoffset"], 0, diagonal) * size } : null }
  }
  /**
   * Un texto: letra a letra, con su sitio si lo dice, y juntado en renglones (lo que va seguido, que se centra o se arrima junto) hechos de trozos con el mismo
   * estilo.
   */
  const written = (n: Node, s: Style, at: Matrix, a: number, groups: string[], clip: readonly P2[][][]): void => {
    type Letter = { c: string; s: Style; node: Node; alpha: number; x?: number; y?: number; dx: number; dy: number; lift: number }
    const all: Letter[] = [], em = (t: Style): number => length(t["font-size"], 16, 16), keep = (k: Node): boolean => { for (let u: Node | null = k; u; u = u.up) { const v = u.attrs["xml:space"] ?? own(u)["white-space"]; if (v) return v === "preserve" || v === "pre" } return false }
    const gather = (k: Node, t: Style, alpha: number, lift: number): void => {
      const first = all.length
      for (const c of k.kids) {
        if (c.tag === "#") {
          const spaced = keep(k)
          for (const ch of c.text.replace(/[\t\n\r]+/g, " ")) if (spaced || ch !== " " || (all.length && all[all.length - 1].c !== " ")) all.push({ c: ch, s: t, node: k, alpha, dx: 0, dy: 0, lift })
          continue
        }
        if (!WORDY.test(c.tag)) continue
        if (c.tag === "textPath") notes.add("Un texto que sigue una curva (textPath) va recto.")
        const o0 = own(c), o: Style = {}
        if (vars) for (const from of [t, o0]) for (const key in from) if (key.startsWith("--")) o[key] = from[key]
        const o1 = filled(o0, o)
        if (o1.display === "none") continue
        for (const key of INHERITED) { const v = o1[key]; o[key] = v !== undefined && v !== "inherit" ? (key === "font-size" && /%|em$/.test(v) ? String(length(v, 16, em(t), em(t))) : v) : t[key] }
        const shift = o1["baseline-shift"]
        gather(c, o, alpha * (parseFloat(o1.opacity ?? "1") || 0), lift + (shift === "super" ? -0.4 * em(t) : shift === "sub" ? 0.2 * em(t) : shift ? -length(shift, 0, em(t), em(t)) : 0))
      }
      // Las posiciones que dice son letra a letra; las de más adentro mandan
      const e = em(t), list = (v: string | undefined, full: number): number[] => (v?.trim() ? v.trim().split(/[\s,]+/).map((x) => length(x, 0, full, e)) : [])
      list(k.attrs.x, box.w).forEach((v, i) => { const l = all[first + i]; if (l) l.x ??= v })
      list(k.attrs.y, box.h).forEach((v, i) => { const l = all[first + i]; if (l) l.y ??= v })
      list(k.attrs.dx, box.w).forEach((v, i) => { const l = all[first + i]; if (l) l.dx += v })
      list(k.attrs.dy, box.h).forEach((v, i) => { const l = all[first + i]; if (l) l.dy += v })
    }
    gather(n, s, a, 0)
    while (all.length && all[all.length - 1].c === " " && !keep(n)) all.pop()
    let x = 0, y = 0
    for (let i = 0; i < all.length; ) {
      let end = i + 1
      while (end < all.length && all[end].x === undefined && all[end].y === undefined) end++
      const some = all.slice(i, end), runs: Run[] = [], lead = some[0]
      // Un renglón nuevo empieza donde diga; si solo dice la altura, a lo ancho seguiría el anterior, y eso es muy raro
      x = lead.x ?? x
      y = lead.y ?? y
      for (const [j, l] of some.entries()) {
        const was = some[j - 1]
        if (was && was.s === l.s && was.node === l.node && !l.dx && !l.dy) { runs[runs.length - 1].text += l.c; continue }
        const t = l.s, bold = t["font-weight"] === "bold" || Number(t["font-weight"]) >= 600 ? " bold" : "", slant = /italic|oblique/.test(t["font-style"] ?? "") ? " italic" : "", families = (t["font-family"] ?? "arial").split(",").map((f) => f.replace(/["']/g, "").trim()).filter(Boolean)
        runs.push({ text: l.c, size: em(t), fonts: families.map((f) => f + bold + slant), gap: t["letter-spacing"] === "normal" ? 0 : length(t["letter-spacing"], 0, 0, em(t)), wordGap: t["word-spacing"] === "normal" ? 0 : length(t["word-spacing"], 0, 0, em(t)), skip: [l.dx, l.dy], lift: l.lift, base: t["dominant-baseline"] ?? "auto", name: called(l.node) ?? "", inks: (tracks) => inked(t, l.alpha, tracks, at) })
      }
      i = end
      const here: P2 = [x, y]
      y += runs.reduce((q, r) => q + r.skip[1], 0)
      if (!runs.some((r) => r.text.trim())) continue
      const anchor = lead.s["text-anchor"], text = runs.map((r) => r.text).join("").trim()
      for (const r of runs) r.name ||= (runs.length > 1 ? r.text.trim() || text : text).slice(0, 24)
      figures.push({ name: called(n) ?? text.slice(0, 24), groups, tracks: [], fill: null, rule: "NonZero", stroke: null, clip, text: { runs, at: here, anchor: anchor === "middle" ? "middle" : anchor === "end" ? "end" : "start", matrix: at, length: length(n.attrs.textLength, 0, box.w) } })
    }
  }

  const more = (clip: readonly P2[][][], one: P2[][] | null): readonly P2[][][] => (one ? [...clip, one] : clip)
  const visit = (n: Node, from: Style, m: Matrix, alpha: number, groups: string[], clip: readonly P2[][][], deep: number): void => {
    if (deep > 100) return
    if (n.tag === "defs" || n.tag === "symbol" && deep >= 0 && n.up && !from["#use"]) return
    const s: Style = {}
    let s0 = own(n)
    // Las variables pasan a todo lo de dentro
    if (vars) for (const o of [from, s0]) for (const k in o) if (k.startsWith("--")) s[k] = o[k]
    s0 = filled(s0, s)
    for (const k of INHERITED) { const v = s0[k]; s[k] = v !== undefined && v !== "inherit" ? v : from[k] }
    if (s0.display === "none") return
    const at = mul(m, moved(s0.transform)), a = alpha * Math.max(0, Math.min(1, s0.opacity?.endsWith("%") ? parseFloat(s0.opacity) / 100 : parseFloat(s0.opacity ?? "1") || 0))
    if (n.tag === "svg" || n.tag === "g" || n.tag === "a" || n.tag === "switch" || n.tag === "symbol") {
      let here = at
      if (n.tag === "svg" && n !== root || n.tag === "symbol") {
        // Un dibujo dentro de otro, con su propia ventana
        const v = numbers(n.attrs.viewBox), w = length(from["#w"] ?? n.attrs.width, box.w, box.w), h = length(from["#h"] ?? n.attrs.height, box.h, box.h)
        if (n.tag === "svg") here = mul(here, [1, 0, 0, 1, length(n.attrs.x, 0, box.w), length(n.attrs.y, 0, box.h)])
        if (v.length === 4 && v[2] > 0 && v[3] > 0) { const k = Math.min(w / v[2], h / v[3]); here = mul(here, [k, 0, 0, k, (w - v[2] * k) / 2 - v[0] * k, (h - v[3] * k) / 2 - v[1] * k]) }
      }
      const name = n.tag === "g" || n.tag === "a" ? called(n) : null, kids = n.tag === "switch" ? n.kids.filter((k) => !k.attrs.requiredFeatures && !k.attrs.systemLanguage).slice(0, 1) : n.kids, veil = s0.mask && s0.mask !== "none" ? masked(s0.mask, [], at) : null, cut = more(more(clip, s0["clip-path"] ? window(s0["clip-path"], [], at) : null), veil)
      if ((s0.mask && s0.mask !== "none" && !veil) || (s0.filter && s0.filter !== "none")) notes.add("Las máscaras con grises y los filtros no se aplican.")
      for (const k of kids) visit(k, s, here, a, name ? [...groups, name] : groups, cut, deep + 1)
      return
    }
    if (n.tag === "use") {
      const to = target(n)
      if (!to) return void notes.add("Alguna copia (use) apunta a algo que no está en el archivo.")
      for (let u: Node | null = n; u; u = u.up) if (u === to) return
      visit(to, { ...s, "#use": "1", ...(n.attrs.width ? { "#w": n.attrs.width } : {}), ...(n.attrs.height ? { "#h": n.attrs.height } : {}) }, mul(at, [1, 0, 0, 1, length(n.attrs.x, 0, box.w), length(n.attrs.y, 0, box.h)]), a, called(n) && to.tag !== "g" ? groups : groups, clip, deep + 1)
      return
    }
    if (n.tag === "text") return void (s.visibility === "hidden" || written(n, s, at, a, groups, clip))
    if (n.tag === "image") {
      const p = s.visibility === "hidden" ? null : pictured(n, at)
      if (!p) return void (s.visibility !== "hidden" && notes.add("Trae imágenes que no van dentro del archivo, o que no son PNG ni JPEG: se quedan fuera."))
      figures.push({ name: called(n) ?? "imagen", groups, tracks: [{ points: p.frame, closed: true }], fill: { color: "#ffffff", opacity: a, photo: { bytes: p.bytes, to: p.to, tile: false } }, rule: "NonZero", stroke: null, clip: more(clip, window(s0["clip-path"], [], at)) })
      return
    }
    if (!/^(path|rect|circle|ellipse|line|polyline|polygon)$/.test(n.tag) || s.visibility === "hidden") return
    const shape = drawn(n, { ...s0 })
    if (!shape.length) return
    const tracks = flat(shape, at), { fill, stroke } = inked(s, a, shape, at)
    const veil = s0.mask && s0.mask !== "none" ? masked(s0.mask, shape, at) : null
    if ((s0.mask && s0.mask !== "none" && !veil) || (s0.filter && s0.filter !== "none")) notes.add("Las máscaras con grises y los filtros no se aplican.")
    if (["marker", "marker-start", "marker-mid", "marker-end"].some((k) => s0[k] && s0[k] !== "none")) notes.add("Las puntas de flecha (marker) no se dibujan.")
    if (!(fill && n.tag !== "line") && !stroke) return
    figures.push({ name: called(n), groups, tracks, fill: n.tag === "line" ? null : fill, rule: s["fill-rule"] === "evenodd" ? "EvenOdd" : "NonZero", stroke, clip: more(more(clip, window(s0["clip-path"], shape, at)), veil) })
  }
  visit(root, {}, ONE, 1, [], [], 0)
  return { figures, box, metre: real === null ? null : (real * 0.0254) / 96, notes: [...notes] }
}

/** Una raya a trozos: los pedazos que se ven de cada tramo. */
export function dashed({ points, closed }: Track, dash: readonly number[], shift: number): Track[] {
  const all = closed ? [...points, points[0]] : points, period = dash.reduce((a, b) => a + b, 0), out: Track[] = []
  let k = 0, left = ((shift % period) + period) % period
  while (left >= dash[k]) { left -= dash[k]; k = (k + 1) % dash.length }
  left = dash[k] - left
  let cur: P2[] = k % 2 ? [] : [all[0]]
  for (let i = 1; i < all.length; i++) {
    let [x, y] = all[i - 1]
    const [u, v] = all[i]
    for (let d = Math.hypot(u - x, v - y); d > 0; ) {
      const step = Math.min(d, left)
      x += ((u - x) * step) / d
      y += ((v - y) * step) / d
      d -= step
      left -= step
      if (cur.length) cur.push([x, y])
      if (left > 1e-12) continue
      if (cur.length > 1) out.push({ points: cur, closed: false })
      if (out.length > 20_000) return out
      k = (k + 1) % dash.length
      left = Math.max(dash[k], 1e-9)
      cur = k % 2 ? [] : [[x, y]]
    }
  }
  if (cur.length > 1) out.push({ points: cur, closed: false })
  return out
}
