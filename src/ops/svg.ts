// mesh.svg: un archivo .svg entero, hecho piezas. Cada figura sale con su color, su nombre y su grupo, y las que van encima de otras sobresalen un poco más,
// como recortes de cartulina pegados.

import { readFileSync, statSync } from "node:fs"
import { basename } from "node:path"
import { type Mat4, type Vec3, boxCenter, boxSize, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { lazily } from "../core/lazy.ts"
import { outside } from "../core/outside.ts"
import { DEFAULT_MATERIAL, type Material, nextRev, sceneBox, slug } from "../core/doc.ts"
import { idRanges } from "../core/families.ts"
import { reparent } from "../core/tree.ts"
import { filledLoops, strokeLoops } from "../mesh/boolean.ts"
import { CRUDE } from "../mesh/scripts.ts"
import { type LineShape, capOf, hasFont, lacking, lineShape, reachOfFont } from "../mesh/font.ts"
import { type P2, area2, clean, nest } from "../mesh/outline.ts"
import { extrudeOutline } from "../mesh/shapes.ts"
import type { Drawing, Figure, Ink, Matrix } from "../io/svg.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { linearToHex, hexToLinear } from "../tex/color.ts"
import type { Layer } from "../tex/types.ts"
import { findModel, keepImage, loadPhoto } from "../tex/photos.ts"
import { placementDelta, placementParams } from "./util.ts"

const svg = lazily(import.meta.url)<typeof import("../io/svg.ts")>("../io/svg.ts")

type Piece = { name: string; groups: string[]; ink: Ink; loops: P2[][]; tracks: { points: P2[]; closed: boolean }[] }
const MOST = 20_000

const made = (f: Figure, name: string, ink: Ink, loops: P2[][], tracks: Piece["tracks"], tidy: number): Piece[] => { const l = loops.map(clean).filter((x) => x.length > 2 && Math.abs(area2(x)) > tidy * tidy); return l.length ? [{ name, groups: f.groups, ink, loops: l, tracks }] : [] }

const times = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
/** Las UV de una pieza que lleva una imagen: dónde cae en ella cada esquina, con la v hacia arriba. */
function laid({ P, FV }: PolyMesh, m: Matrix): Float32Array {
  const out = new Float32Array(FV.length * 2)
  for (let i = 0; i < FV.length; i++) { const x = P[FV[i] * 3], y = P[FV[i] * 3 + 1]; out[i * 2] = m[0] * x + m[2] * y + m[4]; out[i * 2 + 1] = 1 - (m[1] * x + m[3] * y + m[5]) }
  return out
}

/** Las familias que no son de ninguna fuente, y la que se usa aquí. */
const GENERIC: Readonly<Record<string, string>> = { "sans-serif": "arial", serif: "times new roman", monospace: "consolas", "system-ui": "segoe ui", "ui-sans-serif": "segoe ui", "-apple-system": "segoe ui", "ui-monospace": "consolas", cursive: "comic sans ms", fantasy: "impact" }
/** Un renglón de un SVG: cada trozo, con sus letras puestas en su sitio del dibujo y con qué se pinta. */
function lettered(t: NonNullable<Figure["text"]>, steps: number, fonts: Map<string, string | undefined>, warn: (s: string) => void): { name: string; loops: P2[][]; fill: Ink | null; stroke: (Ink & { width: number; cap: string; join: "miter" | "round" | "bevel" }) | null }[] {
  const known = (names: readonly string[]): string | undefined => { const key = names.join(); if (!fonts.has(key)) fonts.set(key, choose(names)); return fonts.get(key) }, choose = (names: readonly string[]): string | undefined => {
    for (const n of names) {
      const [, family, bold, slant] = /^(.*?)( bold)?( italic)?$/.exec(n)!, base = GENERIC[family.toLowerCase()] ?? family
      // Si no está justo con ese estilo, la misma con el que más se le parezca, antes que otra
      for (const one of [n, ...new Set([`${base}${bold ?? ""}${slant ?? ""}`, `${base}${bold ?? ""}`, `${base}${slant ?? ""}`, base])]) if (hasFont(one)) try { capOf(one); return one } catch { /* Está, pero no se puede usar: la siguiente */ }
    }
    warn(`No está la fuente "${names[0]}": ese texto va en la de siempre.`)
    const style = / (bold|italic|bold italic)$/.exec(names[0])?.[0] ?? ""
    try { capOf(`arial${style}`); return `arial${style}` } catch { return undefined }
  }
  const [last] = t.runs.slice(-1), trimmed = t.runs.map((r) => (r === last ? { ...r, text: r.text.trimEnd() } : r)).filter((r) => r.text), letters = trimmed.reduce((n, r) => n + r.text.length, 0)
  // Ninguna fuente lo tiene todo: lo que falte se busca en las demás, y si no está en ninguna se dice
  const text = trimmed.map((r) => r.text).join(""), lost = [...new Set(trimmed.flatMap((r) => lacking(r.text, known(r.fonts))))]
  if (lost.length) warn(`Ninguna fuente de este equipo tiene ${lost.length > 1 ? "las letras" : "la letra"} ${lost.slice(0, 8).join(" ")}: ${lost.length > 1 ? "salen como cuadros" : "sale como un cuadro"}. Pon una que ${lost.length > 1 ? "las" : "la"} tenga en proyectos/fuentes/.`)
  if (CRUDE.test(text)) warn(`"${text.slice(0, 24)}" está en una escritura que junta y recoloca sus letras, y aquí van una detrás de otra: conviértelo en curvas en el programa del que sale.`)
  const lay = (more: number): { r: (typeof trimmed)[number]; font: string | undefined; shape: LineShape }[] => trimmed.map((r) => { const font = known(r.fonts); return { r, font, shape: lineShape(r.text, { size: capOf(font) * r.size, ...(font ? { font } : {}), gap: r.gap + more, wordGap: r.wordGap, steps }) } })
  let set = lay(0), long = set.reduce((n, { r, shape }) => n + r.skip[0] + shape.width, 0)
  // Tiene que medir lo que dice: lo que falta se reparte entre las letras
  if (t.length > 0 && letters > 1 && Math.abs(t.length - long) > 1e-3 * t.length) (set = lay((t.length - long) / (letters - 1))), (long = t.length)
  let x = t.at[0] - (t.anchor === "middle" ? long / 2 : t.anchor === "end" ? long : 0), y = t.at[1]
  const m = t.matrix
  return set.flatMap(({ r, font, shape }) => {
    x += r.skip[0]
    y += r.skip[1]
    // Con qué altura de la letra casa el renglón
    const { ascent, descent, x: small } = r.base === "auto" || r.base === "alphabetic" ? { ascent: 0, descent: 0, x: 0 } : reachOfFont(font), base = r.lift + r.size * (r.base === "middle" ? small / 2 : r.base === "central" ? (ascent - descent) / 2 : r.base === "hanging" ? ascent * 0.8 : /before-edge|text-top/.test(r.base) ? ascent : /after-edge|ideographic|text-bottom/.test(r.base) ? -descent : 0)
    const own = shape.glyphs.flatMap((g) => g.loops.map((l) => l.map(([a, b]): P2 => [x + a, y + base - b]))), loops = own.map((l) => l.map(([a, b]): P2 => [m[0] * a + m[2] * b + m[4], m[1] * a + m[3] * b + m[5]]))
    x += shape.width
    return loops.length ? [{ name: r.name, loops, ...r.inks(own.map((points) => ({ points, closed: true }))) }] : []
  })
}

const windows = new WeakMap<Figure["clip"], P2[][]>()
/** Varios recortes a la vez: lo que cae en todos. Casi siempre los comparten muchas figuras. */
function windowOf(clip: Figure["clip"]): P2[][] {
  let w = windows.get(clip)
  if (!w) windows.set(clip, (w = clip.map((c) => c.map((l) => l.map(([x, y]): P2 => [x, -y]).reverse())).reduce((a, b) => filledLoops(b, "NonZero", a))))
  return w
}

/** Lo que se ve de cada figura, en las unidades del dibujo y con la Y hacia arriba: su relleno y, encima, su raya. */
function piecesOf(d: Drawing, steps: number, warn: (s: string) => void): Piece[] {
  const up = ([x, y]: P2): P2 => [x, -y], size = Math.max(d.box.w, d.box.h), tidy = size * 1e-6, fonts = new Map<string, string | undefined>()
  return d.figures.flatMap((f: Figure, i): Piece[] => {
    const name = f.name ?? `figura-${i + 1}`, out: Piece[] = [], within = f.clip.length ? windowOf(f.clip) : null
    const add = (label: string, ink: Ink, loops: P2[][], tracks: Piece["tracks"]): void => void out.push(...made(f, label, ink, loops, tracks, tidy))
    if (f.text) {
      for (const { name, loops, fill, stroke } of lettered(f.text, steps, fonts, warn)) {
        const flat = loops.map((l) => l.map(up))
        if (fill) out.push(...made(f, name, fill, within ? filledLoops(flat, "NonZero", within, tidy) : flat, flat.map((points) => ({ points, closed: true })), tidy))
        if (stroke) out.push(...made(f, fill ? `${name}-raya` : name, stroke, filledLoops(flat.flatMap((l) => strokeLoops(l, stroke.width, { closed: true, round: stroke.cap === "round", steps: 6, ...(stroke.join === "round" ? {} : { corner: stroke.join }) })), "NonZero", within, tidy), [], tidy))
      }
      return out
    }
    const tracks = f.tracks.map(({ points, closed }) => ({ points: points.map(up), closed }))
    // Lo relleno se cierra solo, aunque el trazado no lo diga
    if (f.fill) { const loops = tracks.map((t) => t.points).filter((p) => p.length > 2); if (loops.length) add(name, f.fill, filledLoops(loops, f.rule, within, tidy), tracks) }
    if (f.stroke) {
      const { width, cap, dash, shift, join } = f.stroke, lines = (dash.length ? tracks.flatMap((t) => svg().dashed(t, dash, shift)) : tracks).flatMap(({ points, closed }) => {
        let p = points.filter((q, k) => !k || Math.hypot(q[0] - points[k - 1][0], q[1] - points[k - 1][1]) > tidy)
        if (closed && p.length > 1 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) <= tidy) p = p.slice(0, -1)
        if (p.length < 2) return []
        if (cap === "square" && !closed) { const far = (a: P2, b: P2): P2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [b[0] + ((b[0] - a[0]) / l) * (width / 2), b[1] + ((b[1] - a[1]) / l) * (width / 2)] }; p = [far(p[1], p[0]), ...p.slice(1, -1), far(p[p.length - 2], p[p.length - 1])] }
        return strokeLoops(p, width, { closed: closed && p.length > 2, round: cap === "round", steps, ...(join === "round" ? {} : { corner: join }) })
      })
      if (lines.length) add(f.fill && out.length ? `${name}-raya` : name, f.stroke, f.tracks.length > 1 || within || dash.length ? filledLoops(lines, "NonZero", within, tidy) : lines, f.fill ? [] : tracks)
    }
    return out
  })
}

const spread = (list: readonly P2[][]): { x0: number; y0: number; x1: number; y1: number } => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const l of list) for (const [x, y] of l) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y } return { x0, y0, x1, y1 } }
/** En qué piso va cada una: uno más que la más alta de las que pisa. */
function floors(boxes: readonly ReturnType<typeof spread>[]): number[] {
  const all = boxes.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) })), few = boxes.length <= 3000, out: number[] = [], N = 256, top = new Int32Array(few ? 0 : N * N), cell = (v: number, lo: number, hi: number): number => Math.max(0, Math.min(N - 1, Math.floor(((v - lo) / (hi - lo || 1)) * N)))
  boxes.forEach((b, i) => {
    let n = 0
    if (few) { for (let j = 0; j < i; j++) { const o = boxes[j]; if (out[j] >= n && b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1) n = out[j] + 1 } }
    else {
      const [a, c, d, e] = [cell(b.x0, all.x0, all.x1), cell(b.x1, all.x0, all.x1), cell(b.y0, all.y0, all.y1), cell(b.y1, all.y0, all.y1)]
      for (let y = d; y <= e; y++) for (let x = a; x <= c; x++) n = Math.max(n, top[y * N + x])
      for (let y = d; y <= e; y++) for (let x = a; x <= c; x++) top[y * N + x] = n + 1
    }
    out.push(n)
  })
  return out
}

/**
 * El material de una tinta. `to` lleva un punto del objeto (en metros) al dibujo. `high`: el grosor de la pieza. Un degradado que no va a lo largo de un eje, o uno
 * ovalado, se mide en un sitio girado o estirado para él (`frame`), donde sí va derecho.
 */
function painted(tx: Tx, ink: Ink, name: string, to: Matrix, high: number): { material: string; frame?: Mat4 } {
  const put = (id: string, make: () => Partial<Material>, frame?: Mat4): { material: string; frame?: Mat4 } => {
    const had = tx.materials.get(id), next = { ...DEFAULT_MATERIAL, id, name: id, roughness: 0.6, ...(ink.opacity < 0.999 ? { opacity: Math.round(ink.opacity * 1000) / 1000 } : {}), ...make() } as Material
    if (!had) { tx.materials.set(id, { ...next, rev: nextRev() }); tx.materialsTouched.add(id) }
    return { material: id, ...(frame ? { frame } : {}) }
  }
  const { fade } = ink, thin = ink.opacity < 0.999 ? `-${Math.round(ink.opacity * 100)}` : ""
  if (ink.photo) {
    const color = keepImage({ bytes: ink.photo.bytes, ext: ink.photo.bytes[0] === 0x89 ? ".png" : ".jpg" }), { mean } = loadPhoto({ color })
    return put(`svg-${basename(color).replace(/\.\w+$/, "")}${ink.photo.tile ? "-r" : ""}${thin}`, () => ({ color: linearToHex(mean[0], mean[1], mean[2]), layers: [{ name: "foto", set: { photo: { maps: { color }, size: [1, 1], project: "uv", repeat: ink.photo!.tile ? "tile" : "clamp", alpha: "cut" } } } as Layer] }))
  }
  if (!fade) return put(`svg-${ink.color.slice(1)}${thin}`, () => ({ color: ink.color }))
  // La rampa: ocho colores repartidos por igual, mezclados como se ven
  const at = (t: number): string => { const s = fade.stops, i = s.findIndex((x) => x.at >= t); if (i <= 0) return (i < 0 ? s[s.length - 1] : s[0]).color; const a = s[i - 1], b = s[i], u = (t - a.at) / (b.at - a.at || 1), A = parseInt(a.color.slice(1), 16), B = parseInt(b.color.slice(1), 16); return `#${[16, 8, 0].map((q) => Math.round(((A >> q) & 255) * (1 - u) + ((B >> q) & 255) * u).toString(16).padStart(2, "0")).join("")}` }
  /** Una rampa entre dos sitios, con los colores que mejor siguen a los suyos: con los sitios repartidos a mano, ocho no siempre es lo mejor (con uno justo en medio, siete). */
  const sampled = (lo: number, hi: number): string[] => {
    const mid = (a: string, b: string, u: number): number[] => [16, 8, 0].map((q) => { const x = [0, 0, 0], y = [0, 0, 0]; hexToLinear(a, x); hexToLinear(b, y); const c = 2 - q / 8; return x[c] + (y[c] - x[c]) * u })
    let best: string[] = [], least = Infinity
    for (let n = 8; n >= 2; n--) {
      const list = Array.from({ length: n }, (_, i) => at(lo + ((hi - lo) * i) / (n - 1)))
      let off = 0
      for (let i = 0; i <= 56; i++) { const x = (i / 56) * (n - 1), j = Math.min(n - 2, Math.floor(x)), here = mid(list[j], list[j + 1], x - j), want = [0, 0, 0]; hexToLinear(at(lo + ((hi - lo) * i) / 56), want); for (let c = 0; c < 3; c++) off += Math.abs(Math.sqrt(here[c]) - Math.sqrt(want[c])) }
      if (off < least - 1e-6) (least = off), (best = list)
    }
    return best
  }
  const r = (v: number): number => Number(v.toPrecision(6)), [A, B, C, D, E, F] = times(fade.to, to), { stops, alpha } = fade
  let id = `svg-${slug(name)}`
  for (let n = 2; tx.materials.has(id); n++) id = `svg-${slug(name)}.${n}`
  /** Donde los colores dejan ver más o menos, una capa por tramo, o varias (`parts`, de no verse a verse del todo). `where`: la máscara que va de nada a todo entre dos sitios del degradado. */
  const veils = (where: (lo: number, hi: number) => Layer["mask"], parts: number): Layer[] => stops.slice(1).flatMap((b, i) => { const a = stops[i], n = Math.abs(a.opacity - b.opacity) < 0.004 ? 0 : b.at <= a.at ? 1 : Math.max(1, Math.round(Math.abs(a.opacity - b.opacity) * parts)); return Array.from({ length: n }, (_, q): Layer => { const u = (x: number): number => a.at + ((b.at - a.at) * x) / n; return { name: `velo ${i + 1}${n > 1 ? `.${q + 1}` : ""}`, set: { opacity: r((a.opacity + ((b.opacity - a.opacity) * (q + 1)) / n) * alpha) }, mask: where(u(q), Math.max(u(q + 1), u(q) + 1e-4)) } as Layer }) }), sheer = stops.some((x) => Math.abs(x.opacity - stops[0].opacity) > 0.004), opacity = sheer ? { opacity: r(stops[0].opacity * alpha) } : {}
  // Dos colores en el mismo sitio son un corte: en una rampa de colores repartidos por igual saldría borroso, así que va cada tramo en su capa
  const cut = stops.some((b, i) => i > 0 && b.at - stops[i - 1].at < 0.02 && b.color !== stops[i - 1].color)
  const steps = (where: (lo: number, hi: number) => Layer["mask"]): Layer[] => stops.slice(1).flatMap((b, i) => { const a = stops[i], n = a.color === b.color ? 0 : b.at - a.at < 0.02 ? 1 : 3; return Array.from({ length: n }, (_, q): Layer => { const u = (x: number): number => a.at + ((b.at - a.at) * x) / n; return { name: `tramo ${i + 1}${n > 1 ? `.${q + 1}` : ""}`, set: { color: q + 1 === n ? b.color : at(u(q + 1)) }, mask: where(u(q), Math.max(u(q + 1), u(q) + 1e-4)) } as Layer }) })
  if (fade.kind === "radial") {
    // La mancha se apaga en curva y el degradado va recto: se deshace la curva en los colores. Y va de abajo arriba de la pieza, para que cuente solo lo de lado
    const rings = Array.from({ length: 8 }, (_, i) => at(0.5 - Math.sin(Math.asin(1 - 2 * (1 - i / 7)) / 3))), tall = r(Math.max(1e-6, high)), det = Math.abs(A * D - B * C), R = 1 / Math.sqrt(det)
    // Las dos medidas del óvalo: si son la misma, es un círculo y no hace falta estirar nada
    const sum = A * A + B * B + C * C + D * D, round = sum - 2 * det < 1e-3 * sum, back = (A * D - B * C), [x, y] = round ? [r((C * F - D * E) / back), r((B * E - A * F) / back)] : [0, 0], ball = (radius: number, soft: number): Layer["mask"] => ({ spot: { at: [[x, y, -tall], [x, y, tall]], radius: r(radius), ...(soft < 1 ? { soft: r(soft) } : {}) } }) as Layer["mask"]
    const ring = (lo: number, hi: number): Layer["mask"] => ({ ...(ball(hi * R, 1 - lo / hi) as object), invert: true }) as Layer["mask"]
    return put(id, () => ({ color: cut ? stops[0].color : at(1), ...opacity, layers: [...(cut ? steps(ring) : [{ name: "degradado", set: { color: rings }, mask: ball(R, 1) } as Layer]), ...(sheer ? veils(ring, 6) : [])] }), round ? undefined : [A * R, B * R, 0, 0, C * R, D * R, 0, 0, 0, 0, 1, 0, E * R, F * R, 0, 1])
  }
  // Metros de punta a punta del degradado, y hacia dónde va
  const L = 1 / Math.hypot(A, C), upright = Math.min(Math.abs(A), Math.abs(C)) <= 0.002 * Math.max(Math.abs(A), Math.abs(C)), axis = !upright || Math.abs(A) > Math.abs(C) ? "x" : "y", slope = axis === "x" ? A : C
  /** Un sitio del degradado, en el eje por el que va. */
  const spot = (t: number): number => r(upright ? (t - E) / slope : t * L)
  const between = (lo: number, hi: number): Layer["mask"] => ({ gradient: { axis, from: spot(lo), to: spot(hi) } }) as Layer["mask"], ramp = sampled(0, 1)
  return put(id, () => ({ color: cut ? stops[0].color : ink.color, ...opacity, layers: [...(cut ? steps(between) : [{ name: "degradado", set: { color: ramp }, mask: between(0, 1) } as Layer]), ...(sheer ? veils(between, 1) : [])] }), upright ? undefined : [A * L, -C * L, 0, 0, C * L, A * L, 0, 0, 0, 0, 1, 0, E * L, 0, 0, 1])
}

defineOp({
  name: "mesh.svg",
  shapes: "origin",
  label: "Abrir un dibujo SVG",
  summary: "Un archivo .svg entero (un logotipo, un icono, un plano, un mapa) hecho piezas: cada figura con su color o su degradado, su nombre y su grupo, las rayas con su grosor y los textos con su letra. Las que van encima sobresalen un poco más (`layer`), como cartulinas pegadas. Con kind: \"curve\", cada trazado es una curva que se edita y se sigue. Nace tumbado mirando a +Z; con rotate: [90, 0, 0] queda de pie mirando al frente. Para un trazado suelto, mesh.shape { outline: { svg } }.",
  params: {
    file: S.str('El archivo, dentro de proyectos/: "logos/marca.svg".', { optional: true }),
    svg: S.str("En vez de file, el SVG escrito aquí mismo (<svg …>…</svg>).", { optional: true }),
    name: S.str("Nombre del grupo. Por defecto, el del archivo.", { optional: true }),
    size: S.any("Lo que mide su lado más largo, en metros, o { x } o { y }. Sin decirlo, lo que diga el archivo si va en milímetros, centímetros o pulgadas; si va en píxeles, 1 m.", { optional: true }),
    depth: S.num("Grosor de cada pieza, en metros (0 = láminas). Por defecto, un cincuentavo del tamaño.", { optional: true, min: 0 }),
    layer: S.num("Cuánto sobresale cada una de la que tiene debajo, en metros. Por defecto, una décima parte del grosor.", { optional: true, min: 0 }),
    bevel: S.num("Radio del canto redondeado.", { default: 0, min: 0 }),
    segments: S.int("Divisiones del canto.", { default: 2, min: 1, max: 16 }),
    steps: S.int("Tramos por cada curva del dibujo.", { default: 24, min: 1, max: 64 }),
    kind: S.enum(["solid", "curve"], "Piezas, o curvas sin grosor.", { default: "solid" }),
    join: S.bool("Todo en una sola malla, con un material por color.", { default: false }),
    material: S.mat("Un material para todo, en vez de sus colores.", { optional: true }),
    ...placementParams,
    anchor: S.str('Qué punto del dibujo cae en `at`: "bottom" (el centro de su base, por defecto), "center"…', { optional: true }),
    rotate: S.vec3("Rotación en grados [x, y, z].", { default: [0, 0, 0] }),
    parent: S.ref("Objeto padre: se moverá con él.", { optional: true }),
  },
  loose: ["file", "svg"],
  examples: [{ file: "logos/marca.svg", size: 0.4, depth: 0.01, rotate: [90, 0, 0], at: [0, 0, 1.2] }, { svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="gold" stroke="#333"/></svg>', name: "moneda", size: 0.03 }],
  run(tx, p) {
    if ((p.file === undefined) === (p.svg === undefined)) throw new KultureError("bad_params", "Di qué dibujo: `file`, un archivo de proyectos/, o `svg`, el texto entero.", { path: "file", example: { op: "mesh.svg", file: "logos/marca.svg", size: 0.4 } })
    let text: string = p.svg, title = "dibujo"
    if (p.file !== undefined) {
      outside()
      let found: ReturnType<typeof findModel>
      try { found = findModel(p.file, [".svg"]) } catch (e) { throw e instanceof KultureError && e.code === "not_found" ? new KultureError("not_found", `No hay ningún dibujo "${p.file}".`, { path: "file", hint: "Va dentro de proyectos/, con su ruta. O escríbelo en `svg`.", example: { op: "mesh.svg", file: "logos/marca.svg" } }) : e }
      if (statSync(found.file).size > 30e6) throw new KultureError("too_heavy", `"${p.file}" pesa demasiado para un dibujo.`, { path: "file" })
      text = readFileSync(found.file, "utf8")
      title = found.name
    }
    const warn = (s: string): void => { if (!tx.warnings.includes(s)) tx.warnings.push(s) }, drawing = svg().readSVG(text, p.steps), pieces = piecesOf(drawing, p.steps, warn), curves = p.kind === "curve"
    drawing.notes.forEach(warn)
    const lines = curves ? pieces.filter((q) => q.tracks.length) : pieces
    if (!lines.length) throw new KultureError("no_effect", "El dibujo no tiene ninguna figura que se vea.", { path: p.file !== undefined ? "file" : "svg", hint: drawing.notes.join(" ") || "¿Está todo dentro de <defs>, sin color o escondido?" })
    if (lines.length > MOST) throw new KultureError("too_heavy", `El dibujo tiene ${lines.length} figuras (máximo ${MOST}).`, { path: "file" })
    const boxes = lines.map((q) => spread(curves ? q.tracks.map((t) => t.points) : q.loops)), all = boxes.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) })), W = all.x1 - all.x0, H = all.y1 - all.y0
    const want = p.size, k = want === undefined ? (drawing.metre ?? 1 / Math.max(W, H)) : typeof want === "number" && want > 0 ? want / Math.max(W, H) : want?.x > 0 && W > 0 ? want.x / W : want?.y > 0 && H > 0 ? want.y / H : (() => { throw new KultureError("bad_params", "`size` son los metros de su lado más largo, o { x } o { y }.", { path: "size", received: want, example: { op: "mesh.svg", file: p.file ?? "logo.svg", size: 0.4 } }) })()
    const long = Math.max(W, H) * k, depth = p.depth ?? Number((long / 50).toPrecision(3)), layer = p.layer ?? (depth > 0 ? depth / 10 : long / 1000), level = floors(boxes), mid: P2 = [(all.x0 + all.x1) / 2, (all.y0 + all.y1) / 2]
    const one = p.join && !curves, group = one ? null : tx.add({ name: p.name ?? title, kind: "empty", tags: ["svg"] }), folders = new Map<string, string>(), ids: string[] = []
    const home = (names: string[]): string | null => {
      if (!group) return null
      let at = group.id, key = ""
      for (const n of names) { key += `\u0000${n}`; let id = folders.get(key); if (!id) folders.set(key, (id = tx.add({ name: n, kind: "empty", parent: at }).id)); at = id }
      return at
    }
    let thinned = false
    lines.forEach((q, i) => {
      const b = boxes[i], c: P2 = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], t: Vec3 = [(c[0] - mid[0]) * k, (c[1] - mid[1]) * k, 0], here = ([x, y]: P2): P2 => [(x - c[0]) * k, (y - c[1]) * k], parent = home(q.groups)
      if (curves) {
        for (const { points, closed } of q.tracks) { const pts = clean(points.map(here)); if (pts.length > (closed ? 2 : 1)) ids.push(tx.add({ name: q.name, curve: { points: pts.map(([x, y]): Vec3 => [x, y, 0]), closed }, t, parent }).id) }
        return
      }
      const h = depth > 0 ? depth + level[i] * layer : 0, { mesh, reduced, torn } = extrudeOutline(nest(q.loops.map((l) => l.map(here))), h, { bevel: p.bevel, segments: p.segments })
      thinned ||= reduced !== null
      if (torn) warn(`"${q.name}" no se puede cerrar: sus contornos se pisan. Le quedan huecos en las tapas.`)
      // De los metros del objeto al dibujo, que tiene la Y hacia abajo
      const to: Matrix = [1 / k, 0, 0, -1 / k, c[0], -c[1]], { material, frame } = p.material ? { material: p.material as string, frame: undefined } : painted(tx, q.ink, q.name, to, h), uv = !p.material && q.ink.photo ? laid(mesh, times(q.ink.photo.to, to)) : null
      ids.push(tx.add({ ...(frame ? { texFrame: frame } : {}), ...(uv ? { uv: { data: uv, mesh } } : {}), name: one ? (p.name ?? title) : q.name, mesh, t: [t[0], t[1], depth > 0 ? h / 2 : level[i] * layer], parent, materials: [material], smooth: 30 }).id)
    })
    if (thinned) warn("El canto redondeado no cabe en los trazos más finos: ahí es menor.")
    let top = group?.id ?? ids[0], made = ids
    if (one) {
      if (ids.length > 1) top = runOp(tx, tx.state, { op: "object.join", target: ids, name: p.name ?? title }, "mesh.svg", new Set(ids)).out.id as string
      made = [top]
    }
    if (p.rotate.some((v: number) => v)) tx.update(top, { r: p.rotate })
    const at = (): ReturnType<typeof sceneBox> => sceneBox(tx.state, [top, ...made]), delta = placementDelta(tx, at(), { ...p, anchor: p.anchor ?? (p.at ? "bottom" : undefined) })
    if (delta) tx.update(top, { t: v3.add(tx.obj(top).t, delta) })
    if (p.parent) { if (delta) reparent(tx, top, p.parent); else tx.update(top, { parent: tx.obj(p.parent).id }) }
    tx.focus(top)
    const box = at(), names = idRanges(made)
    return { id: top, size: rv(boxSize(box)), center: rv(boxCenter(box)), figures: lines.length, ...(made.length > 1 ? { parts: names.slice(0, 40), ...(names.length > 40 ? { more: `${made.length} en total` } : {}) } : {}), ...(folders.size ? { groups: [...folders.values()].slice(0, 24) } : {}), ...(curves || p.material ? {} : { colors: [...new Set(made.flatMap((id) => tx.obj(id).materials))].slice(0, 24) }), ...(curves ? {} : { depth, layer }) }
  },
})
