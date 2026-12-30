// El laboratorio: hace una lista de pasos sobre una imagen. Vale igual para una foto recién hecha (con su luz entera, sus distancias y sus objetos), para una de un
// archivo y para cada fotograma de un vídeo.

import { KultureError, suggest } from "../core/errors.ts"
import { normalizeColor } from "../core/schema.ts"
import { whiteBalance } from "../render/tone.ts"
import { own, room, scratch, share } from "../side/pool.ts"
import { hexToLinear } from "../tex/color.ts"
import { type Blend, type Place, cropped, joinRows, lensRows, placed } from "./bend.ts"
import type { Table } from "./cube.ts"
import { type Tint, curveThrough, hueOf, tint, tintRows } from "./grade.ts"
import { type Plate, clamp01, easeIn, pointsIn, toLight, toScreen } from "./image.ts"
import { foreOf, keyed, plateOf, screenOf } from "./key.ts"
import { AREAS, type Asked, STEPS } from "./steps.ts"
import { type Area, grown, masked, smoothRing } from "./mask.ts"
import { shining } from "./shine.ts"
import { focused, rounded, soften, streaked, within } from "./spread.ts"
import { blockRows, edgeRows, flowRows, grainRows, run, strokeRows, vignetteRows } from "./touch.ts"
import { type Curve, curveNamed, toneRows, wireRows } from "./curve.ts"

/** Lo que sabe quien pide el acabado: de dónde salen las demás imágenes y qué hay en esta. */
export type Room = {
  /** Una imagen de un archivo, o de las que trae la foto. */
  readonly image: (name: string, path: string) => Plate
  readonly table: (file: string, path: string) => Table
  /** Qué parte de cada punto es de esos objetos. */
  readonly objects?: (ids: readonly string[], path: string) => Float32Array
  /** A cuántos metros está un objeto, y cuánto ocupa hacia el fondo. */
  readonly distance?: (ids: readonly string[], path: string) => { at: number; half: number }
  /** La curva de la escena. */
  readonly curve: Curve
  /** Para que el grano no sea el mismo en todos los fotogramas. */
  readonly frame?: number
}
export type Made = { plate: Plate; notes: string[]; /** Los retoques de color, si todo lo que se ha hecho lo es: con ellos se hace una tabla. */ colors: Tint[] | null }
const bad = (message: string, path: string, more: object = {}): never => { throw new KultureError("bad_params", message, { path, ...more }) }

/** Pasa una imagen de luz a pantalla o al revés. La primera vez que va a pantalla lleva la curva; después, solo la gamma. */
function into(p: Plate, screen: boolean, curve: Curve, seen: Set<Plate>): Plate {
  if (p.screen === screen) return p
  const b: Plate = { ...p, d: room(Float32Array, p.d.length, false), screen, rest: null }
  if (screen && !seen.has(p)) share("toneRows", toneRows, { a: p, b, curve, rest: p.rest ?? null }, p.h)
  else share("wireRows", wireRows, { a: p, b, up: screen }, p.h)
  seen.add(b)
  return b
}
const linear = (hex: string): number[] => { const o = new Float64Array(3); hexToLinear(hex, o); return [...o] }
const pair = (v: unknown, path: string, or: [number, number] = [0.5, 0.5]): [number, number] => (v === undefined ? or : Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 100) ? (v as [number, number]) : bad("Es un sitio de la imagen, [x, y] de 0 a 1 (0, 0 arriba a la izquierda).", path, { received: v, example: [0.5, 0.5] }))
function points(v: unknown, path: string): Float32Array {
  if (!Array.isArray(v) || v.length < 2 || !v.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x)))) bad("Una curva son dos puntos o más, [entra, sale], de 0 a 1.", path, { received: v, example: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]] })
  const p = v as [number, number][]
  if (new Set(p.map((q) => q[0])).size !== p.length) bad("Dos puntos de una curva entran por el mismo sitio.", path, { received: v })
  return curveThrough(p)
}

/** Un paso de color, en números. null si no es de color. */
function colorOf(s: Asked, room: Room): Tint | null {
  const w = s.with, wheel = (k: string): { c: number[]; light: number } => { const q = w[k] as { color?: string; light?: number } | undefined, c = q?.color ? [1, 3, 5].map((i) => parseInt(q.color!.slice(i, i + 2), 16) / 255) : [0.5, 0.5, 0.5], m = (c[0] + c[1] + c[2]) / 3; return { c: c.map((x) => x - m), light: q?.light ?? 0 } }
  switch (s.verb) {
    case "exposure": { const k = 2 ** (w.by ?? 0); return { kind: "gain", by: [k, k, k], plus: [0, 0, 0] } }
    case "balance": {
      const k = whiteBalance(w.warmth ?? 0, w.tint ?? 0) as number[]
      if (w.white) { const c = linear(w.white), m = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; if (Math.min(...c) < 0.002) bad("Ese color no tiene de los tres: de él no se puede sacar un gris.", `${s.path}.white`, { received: w.white }); for (let i = 0; i < 3; i++) k[i] *= m / c[i] }
      return { kind: "gain", by: k, plus: [0, 0, 0] }
    }
    case "contrast": return { kind: "contrast", by: w.amount ?? 1, pivot: w.pivot ?? 0.435 }
    case "saturation": return { kind: "vivid", all: w.amount ?? 1, dull: w.dull ?? 0 }
    case "curves": {
      const at = new Float32Array(4 * 4096), line = curveThrough([[0, 0], [1, 1]])
      ;["all", "r", "g", "b"].forEach((k, i) => at.set(w[k] === undefined ? line : points(w[k], `${s.path}.${k}`), i * 4096))
      return { kind: "curves", at, light: w.light === undefined ? null : points(w.light, `${s.path}.light`) }
    }
    case "wheels": {
      const a = wheel("shadows"), b = wheel("mids"), c = wheel("lights")
      return { kind: "wheels", lift: a.c.map((x) => 0.35 * x + 0.35 * a.light), gamma: b.c.map((x) => 2 ** (-1.4 * (x + b.light))), gain: c.c.map((x) => 2 ** (0.9 * (x + c.light))) }
    }
    case "tint": {
      const k = w.amount ?? 1, to = (hex?: string): number[] => { if (!hex) return [1, 1, 1]; const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), m = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] || 1; return c.map((x) => Math.max(0.02, 1 + (x / m - 1) * 0.55 * k)) }
      return { kind: "split", shadows: to(w.shadows), lights: to(w.lights), middle: w.middle ?? 0.5 }
    }
    case "hue": {
      const c = typeof w.from === "string" ? normalizeColor(w.from) : null, h = typeof w.from === "number" ? ((w.from % 360) + 360) % 360 : c ? hueOf(...(([1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255)) as [number, number, number])) : bad('Falta qué tono: un color ("#3a8f3a") o grados de 0 a 360.', `${s.path}.from`, { received: w.from, example: { hue: { from: "#3a8f3a", turn: -20 } } }), at = new Float32Array(360 * 3), wide = w.width ?? 30
      for (let i = 0; i < 360; i++) { const k = 1 - easeIn(wide * 0.5, wide * 1.3, Math.abs(((i - h + 540) % 360) - 180)); at[i * 3] = (w.turn ?? 0) * k; at[i * 3 + 1] = 1 + ((w.saturation ?? 1) - 1) * k; at[i * 3 + 2] = 1 + ((w.light ?? 1) - 1) * k }
      return { kind: "hue", at }
    }
    case "lut": if (typeof w.file !== "string") bad("Falta la tabla: un archivo .cube de proyectos/.", `${s.path}.file`, { received: w.file }); return { kind: "table", table: room.table(w.file, `${s.path}.file`), light: false }
    case "mono": { const c = w.color ? [1, 3, 5].map((i) => parseInt(w.color.slice(i, i + 2), 16) / 255) : null, m = c && (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] || 1); return { kind: "mono", by: [w.r ?? 0.2126, w.g ?? 0.7152, w.b ?? 0.0722], color: c && c.map((x) => x / m!) } }
    case "posterize": return { kind: "steps", n: Math.round(w.levels ?? 4), soft: w.soft ?? 0 }
    case "invert": return w.on === false ? { kind: "gain", by: [1, 1, 1], plus: [0, 0, 0] } : { kind: "invert" }
    default: return null
  }
}

/** Una zona, en números de esta imagen. */
function areaOf(m: any, p: Plate, look: Room, find: (name: string, path: string) => Plate, path: string): Float32Array {
  const list = Array.isArray(m) ? m : [m], unit = pointsIn(p.h), known = Object.keys(AREAS)
  let all: Float32Array | null = null
  list.forEach((a, i) => {
    const at = Array.isArray(m) ? `${path}[${i}]` : path
    if (!a || typeof a !== "object" || Array.isArray(a)) bad("Una máscara dice dónde: { circle: … }, { object: … }, { depth: … }", at, { received: a, hint: Object.entries(AREAS).map(([k, v]) => `${k}: ${v}`).join("; "), example: { circle: { at: [0.5, 0.4], size: 0.3 }, soft: 60 } })
    const odd = Object.keys(a).find((k) => !AREAS[k])
    if (odd) bad(`Una máscara no tiene "${odd}".`, `${at}.${odd}`, { hint: `Tiene: ${known.join(", ")}.${suggest(odd, known)}` })
    const soft = typeof a.soft === "number" ? a.soft : 0, sp = soft * unit, out: Area[] = [], pt = (v: unknown, q: string): [number, number] => { const [x, y] = pair(v, q); return [x * p.w, y * p.h] }
    if (a.circle) { const c = Array.isArray(a.circle) ? bad("Un círculo es { at, size }.", `${at}.circle`, { received: a.circle }) : a.circle, r = (typeof c.size === "number" ? c.size : 0.3) * p.h; out.push({ kind: "circle", at: pt(c.at, `${at}.circle.at`), rx: Math.max(0.5, r * (c.wide ?? 1)), ry: Math.max(0.5, r), turn: c.turn ?? 0, soft: sp }) }
    if (a.box) { const b = Array.isArray(a.box) ? { from: a.box.slice(0, 2), to: a.box.slice(2) } : a.box, [x0, y0] = pt(b.from, `${at}.box.from`), [x1, y1] = pt(b.to, `${at}.box.to`); out.push({ kind: "box", x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), turn: b.turn ?? 0, soft: sp, round: (b.round ?? 0) * unit }) }
    if (a.shape) { const q = Array.isArray(a.shape) ? { points: a.shape } : a.shape; if (!Array.isArray(q.points) || q.points.length < 3) bad("Una silueta son tres puntos o más, [x, y] de 0 a 1.", `${at}.shape`, { received: a.shape }); const l = q.points.map((v: unknown, k: number) => pair(v, `${at}.shape[${k}]`)) as [number, number][]; out.push({ kind: "shape", points: Float64Array.from((q.smooth ? smoothRing(l) : l).flatMap(([x, y]) => [x * p.w, y * p.h])), soft: sp }) }
    if (a.ramp) out.push({ kind: "ramp", from: pt(a.ramp.from, `${at}.ramp.from`), to: pt(a.ramp.to, `${at}.ramp.to`) })
    if (a.depth !== undefined) { if (!p.depth) bad("De esta imagen no se sabe a qué distancia está cada punto.", `${at}.depth`, { hint: "Lo sabe una foto recién hecha con render, o un .exr guardado con passes: ['depth']." }); const [n, f] = Array.isArray(a.depth) ? a.depth : [0, a.depth]; if (!(typeof n === "number") || !(f === null || typeof f === "number")) bad("`depth` son dos distancias en metros, [de, a] (a: null, sin fin).", `${at}.depth`, { received: a.depth }); out.push({ kind: "depth", depth: p.depth!, near: n, far: f ?? Infinity, soft }) }
    if (a.object !== undefined) { if (!look.objects) bad("De esta imagen no se sabe qué objeto hay en cada punto.", `${at}.object`, { hint: "Lo sabe una foto recién hecha con render." }); out.push({ kind: "map", map: look.objects!([a.object].flat().map(String), `${at}.object`) }) }
    if (a.light !== undefined) { if (!Array.isArray(a.light) || a.light.length !== 2) bad("`light` son dos claridades de 0 a 1, [de, a].", `${at}.light`, { received: a.light }); out.push({ kind: "light", low: a.light[0], high: a.light[1], soft: soft || 0.08, screen: p.screen }) }
    if (a.color !== undefined) { const q = typeof a.color === "object" && !Array.isArray(a.color) ? a.color : { color: a.color }, hex = normalizeColor(q.color); if (!hex) bad("`color` es un color de la imagen: \"#rrggbb\" o un nombre.", `${at}.color`, { received: a.color }); const c = [1, 3, 5].map((k) => parseInt(hex!.slice(k, k + 2), 16) / 255), hi = Math.max(...c); out.push({ kind: "color", hue: hueOf(c[0], c[1], c[2]), gray: hi - Math.min(...c) < 0.08, L: hi, range: q.range ?? 25, soft: soft || 12, screen: p.screen }) }
    if (a.image !== undefined) out.push({ kind: "picture", p: find(String(a.image), `${at}.image`), alpha: false })
    if (a.alpha) out.push({ kind: "picture", p, alpha: true })
    if (!out.length) bad("La máscara no dice dónde.", at, { hint: `Tiene: ${known.join(", ")}.` })
    const grow = typeof a.grow === "number" ? a.grow * unit : 0
    let one = masked(p, out, !!a.invert && !grow)
    if (grow) { one = grown(one, p.w, p.h, grow); if (a.invert) for (let k = 0; k < one.length; k++) one[k] = 1 - one[k] }
    // El borde de un objeto o de una imagen se suaviza después: no hay distancia que mirar
    if (soft && (a.object !== undefined || a.image !== undefined || a.alpha)) { const q = { w: p.w, h: p.h, d: room(Float32Array, p.w * p.h * 4) }; for (let k = 0; k < one.length; k++) q.d[k * 4] = one[k]; const s = soften(q, sp / 2); for (let k = 0; k < one.length; k++) one[k] = s.d[k * 4] }
    if (!all) all = one
    else for (let k = 0; k < one.length; k++) all[k] *= one[k]
  })
  return all!
}

/** Hace los pasos. La imagen que llega no se toca. `end`: cómo tiene que salir. */
export const develop = (start: Plate, steps: readonly Asked[], look: Room, end: "screen" | "light"): Made => scratch(() => { const m = work(start, steps, look, end); return { ...m, plate: { ...m.plate, d: own(m.plate.d) } } })
function work(start: Plate, steps: readonly Asked[], look: Room, end: "screen" | "light"): Made {
  const notes: string[] = [], named = new Map<string, Plate>([["foto", start]]), seen = new Set<Plate>(), colors: Tint[] = []
  let now: Plate = { ...start, d: room(Float32Array, start.d.length, false) }, only = true, curve = look.curve
  now.d.set(start.d)
  if (start.screen) seen.add(now)
  const find = (name: string, path: string): Plate => named.get(name) ?? look.image(name, path)
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], step = STEPS[s.verb], w = s.with
    let p = s.on !== undefined ? find(s.on, `${s.path.replace(/\.[^.]*$/, "")}.on`) : now
    if (s.verb === "tone") {
      if (p.screen) { notes.push(`${s.path}: la imagen ya va como se ve en pantalla, y la curva no se le pone dos veces.`); continue }
      curve = curveNamed(w.curve, look.curve, w, s.path)
    }
    const was = p
    // En una de luz, lo que va en luz; lo de pantalla, con la curva ya puesta. Lo que vale en las dos, donde esté
    p = into(p, s.verb === "tone" ? true : step.space === "any" ? p.screen : step.space === "screen", curve, seen)
    const unit = pointsIn(p.h), mask = s.mask === undefined ? null : areaOf(s.mask, p, look, find, `${s.path.replace(/\.[^.]*$/, "")}.mask`), t = colorOf(s, look)
    let out: { w: number; h: number; d: Float32Array } = p
    if (t) {
      // Los de color seguidos, de una pasada: si comparten zona, y en el mismo sitio
      const list = [t]
      while (i + 1 < steps.length && s.on === undefined && !s.as && s.amount === 1 && s.mask === undefined) { const q = steps[i + 1]; if (q.mask !== undefined || q.amount !== 1 || q.on || q.as || STEPS[q.verb].space !== step.space) break; const more = colorOf(q, look); if (!more) break; list.push(more); i++ }
      if (s.mask !== undefined || s.on || s.as || s.amount < 1) only = false
      colors.push(...list)
      const b = { ...p, d: room(Float32Array, p.d.length, false) }
      b.d.set(p.d)
      share("tintRows", tintRows, { p: b, list, mask, amount: s.amount * (s.verb === "lut" ? (w.amount ?? 1) : 1) }, p.h)
      out = b
    } else if (s.verb !== "tone") {
      only = false
      out = shaped(s, p, look, find, unit, mask, notes)
      // Lo que cambia de tamaño o ya cuenta con la máscara no se mezcla con lo de antes
      if ((mask || s.amount < 1) && out !== p && out.w === p.w && out.h === p.h && !OWN.has(s.verb)) { const b = { ...p, d: room(Float32Array, p.d.length, false) }; b.d.set(p.d); share("joinRows", joinRows, { out: b, b: out, how: "replace", amount: s.amount, mask }, p.h); out = b }
    }
    // Lo que se le suma al fondo después de la curva va donde vaya él
    let rest = p.screen ? null : (p.rest ?? null)
    if (rest && SPATIAL.has(s.verb)) rest = shaped(s, { ...p, d: rest.map((v, k) => (k % 4 === 3 ? 1 : v)), rest: null }, look, find, unit, mask, []).d
    const same = out.w === was.w && out.h === was.h, done: Plate = { w: out.w, h: out.h, d: out.d, screen: p.screen, depth: same ? (was.depth ?? null) : null, rest }
    if (seen.has(p) || p.screen) seen.add(done)
    if (s.as) named.set(s.as, done)
    else now = done
  }
  now = into(now, end === "screen", curve, seen)
  return { plate: now, notes: [...new Set(notes)], colors: only ? colors : null }
}
/** Los que ya hacen caso de la máscara por dentro. */
/** Los que mueven o emborronan la imagen. */
const SPATIAL = new Set(["blur", "streak", "focus", "lens", "move", "crop", "size"])
const OWN = new Set(["glow", "grain", "vignette", "join"])

/** Un paso que no es solo de color. */
function shaped(s: Asked, p: Plate, look: Room, find: (name: string, path: string) => Plate, unit: number, mask: Float32Array | null, notes: string[]): { w: number; h: number; d: Float32Array } {
  const w = s.with, blank = (): { w: number; h: number; d: Float32Array } => ({ w: p.w, h: p.h, d: room(Float32Array, p.d.length, false) }), copy = (): { w: number; h: number; d: Float32Array } => { const b = blank(); b.d.set(p.d); return b }, tone = (hex: string): number[] => (p.screen ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) : linear(hex))
  switch (s.verb) {
    case "blur": {
      const x = w.x ?? (w.y === undefined ? (w.size ?? 8) : 0), y = w.y ?? (w.x === undefined ? (w.size ?? 8) : 0)
      const how = (q: { w: number; h: number; d: Float32Array }): typeof q => (w.kind === "lens" ? rounded(q, (w.size ?? w.x ?? w.y ?? 8) * unit, Math.round(w.sides ?? 0), w.turn ?? 0) : soften(q, (x * unit) / 2, (y * unit) / 2))
      return mask ? within(p, mask, how) : how(p)
    }
    case "streak": {
      const kind = (w.kind ?? "line") as "line" | "zoom" | "spin", a = ((w.angle ?? 0) * Math.PI) / 180, long = w.length ?? (kind === "line" ? 20 : kind === "zoom" ? 0.1 : 5), [x, y] = pair(w.at, `${s.path}.at`)
      return streaked(p, kind, kind === "line" ? [Math.cos(a) * long * unit, -Math.sin(a) * long * unit] : kind === "zoom" ? [long, 0] : [(long * Math.PI) / 180, 0], [x * p.w, y * p.h])
    }
    case "focus": {
      if (!p.depth) bad("De esta imagen no se sabe a qué distancia está cada punto.", s.path, { hint: "Lo sabe una foto recién hecha con render, o un .exr guardado con passes: ['depth']." })
      const at = w.at === undefined ? bad("Falta qué sale nítido: metros desde la cámara, o el id de un objeto.", `${s.path}.at`) : typeof w.at === "number" ? { at: w.at, half: 0 } : look.distance ? look.distance([w.at].flat().map(String), `${s.path}.at`) : bad("De esta imagen no se sabe dónde está ese objeto: di los metros.", `${s.path}.at`, { received: w.at })
      return focused(p, p.depth!, { focus: at.at, sharp: Math.max(w.sharp ?? 0, at.half), most: (w.blur ?? 12) * unit, sides: Math.round(w.sides ?? 0), turn: w.turn ?? 0 })
    }
    case "sharpen": return run.sharpened(p, soften(p, ((w.size ?? 1.2) * unit) / 2 + 0.3), w.amount ?? 0.5, w.least ?? 0)
    case "specks": return w.on === false ? p : run.specks(p)
    case "glow": { const kind = w.kind ?? "fog", k = w.color ? linear(w.color) : [1, 1, 1], m = Math.max(...k) || 1; return shining(p, { kind, amount: (w.amount ?? 0.5) * s.amount, from: w.from ?? 1, size: w.size ?? (kind === "fog" ? 60 : kind === "stars" ? 200 : kind === "streaks" ? 600 : 420), color: k.map((c) => c / m), rays: Math.round(w.rays ?? 6), angle: w.angle ?? (kind === "stars" ? 15 : 0), mask }, unit) }
    case "vignette": { const b = copy(); share("vignetteRows", vignetteRows, { p: b, amount: (w.amount ?? 0.3) * s.amount, at: pair(w.at, `${s.path}.at`), size: w.size ?? 0.75, soft: w.soft ?? 0.5, round: w.round ?? 0, color: tone(w.color ?? "#000000"), mask }, p.h); return b }
    case "grain": { const b = copy(); share("grainRows", grainRows, { p: b, amount: (w.amount ?? 0.3) * s.amount, size: (w.size ?? 1.3) * Math.max(1, unit), color: w.color ?? 0.2, seed: Math.round(w.seed ?? 0) * 977 + (look.frame ?? 0) * 13, mask }, p.h); return b }
    case "lens": { const b = blank(), bend = (w.bend ?? 0) * 0.35, split = (w.split ?? 0) * unit / (Math.hypot(p.w, p.h) / 2); share("lensRows", lensRows, { a: p, b, bend, split, zoom: bend > 0 ? 1 / (1 + bend) : 1 }, p.h); return b }
    case "pixelate": { const b = blank(), size = Math.max(1, (w.size ?? 12) * unit); share("blockRows", blockRows, { a: p, b, size, dots: !!w.dots, back: tone(w.back ?? "#ffffff") }, Math.ceil(p.h / size)); return b }
    case "edges": { const b = blank(); share("edgeRows", edgeRows, { a: p, b, depth: p.depth ?? null, color: tone(w.color ?? "#000000"), amount: w.amount ?? 1, least: w.least ?? 0.12, wide: (w.width ?? 1) * unit, only: !!w.only }, p.h); return b }
    case "paint": { const f = blank(), b = blank(); share("flowRows", flowRows, { a: p, b: f }, p.h); share("strokeRows", strokeRows, { a: p, flow: soften(f, Math.max(1, 2 * unit)), b, r: Math.max(1.5, (w.size ?? 5) * unit), crisp: w.crisp ?? 8 }, p.h, 4); return b }
    case "key": {
      const found = w.color ? null : screenOf(p)
      if (found && found.share < 0.02) bad("No encuentro un fondo verde ni azul en esta imagen.", s.path, { hint: "Di su color: { key: { color: '#2fa84f' } }." })
      const screen = found ? found.screen : linear(w.color), main = found ? found.main : screen.indexOf(Math.max(...screen))
      if (found) notes.push(`${s.path}: el fondo es ${`#${screen.map((v) => Math.round(clamp01(toScreen(v)) * 255).toString(16).padStart(2, "0")).join("")}`} y ocupa un ${Math.round(found.share * 100)} % de la imagen.`)
      const plate = plateOf(p, screen, main)
      return keyed(p, { screen, main, plate, fore: foreOf(p, plate, main), low: w.low ?? 0.02, high: w.high ?? 0.95, spill: w.spill ?? 1 })
    }
    case "matte": {
      const b = copy(), n = p.w * p.h, a = room(Float32Array, n, false), lo = w.low ?? 0, hi = w.high ?? 1
      for (let i = 0; i < n; i++) a[i] = clamp01((p.d[i * 4 + 3] - lo) / Math.max(1e-4, hi - lo))
      let g = w.grow ? grown(a, p.w, p.h, w.grow * unit) : a
      if (w.soft) { const q = blank(); for (let i = 0; i < n; i++) q.d[i * 4] = g[i]; const f = soften(q, (w.soft * unit) / 2); g = Float32Array.from({ length: n }, (_, i) => f.d[i * 4]) }
      // El color sigue siendo el suyo: cambia solo lo que tapa
      for (let i = 0; i < n; i++) { const u = p.d[i * 4 + 3], k = u > 1e-4 ? g[i] / u : 0; for (let c = 0; c < 3; c++) b.d[i * 4 + c] = p.d[i * 4 + c] * k; b.d[i * 4 + 3] = u > 1e-4 ? g[i] : 0 }
      return b
    }
    case "join": {
      if (typeof w.image !== "string") bad("Falta qué imagen: el nombre que le diste con `as`, o un archivo de proyectos/.", `${s.path}.image`, { received: w.image })
      const other = find(w.image, `${s.path}.image`), how = (w.how ?? "over") as Blend, place: Place = { at: pair(w.at, `${s.path}.at`), scale: w.scale, rotate: w.rotate, flip: w.flip, fit: w.fit }, lit = into(other, false, look.curve, new Set([other])), b = copy()
      share("joinRows", joinRows, { out: b, b: placed(lit, p.w, p.h, place), how, amount: (w.amount ?? 1) * s.amount, mask }, p.h)
      return b
    }
    case "fill": { const c = tone(w.color ?? "#000000"), f = blank(), b = copy(); for (let i = 0; i < f.d.length; i += 4) { f.d[i] = c[0]; f.d[i + 1] = c[1]; f.d[i + 2] = c[2]; f.d[i + 3] = 1 } share("joinRows", joinRows, { out: b, b: f, how: (w.how ?? "under") as Blend, amount: w.amount ?? 1, mask: null }, p.h); return b }
    case "move": return placed(p, p.w, p.h, { at: pair(w.at, `${s.path}.at`), scale: w.scale, rotate: w.rotate, flip: w.flip }, !!w.edge)
    case "crop": {
      const c = w.to
      if (!Array.isArray(c) || c.length !== 4 || !c.every((x) => typeof x === "number" && x >= 0 && x <= 1) || !(c[2] > c[0] && c[3] > c[1])) bad("Un recorte es [x0, y0, x1, y1], de 0 a 1.", s.path, { received: c, example: [0.1, 0.1, 0.9, 0.9] })
      return cropped(p, Math.round(c[0] * p.w), Math.round(c[1] * p.h), Math.max(Math.round(c[0] * p.w) + 1, Math.round(c[2] * p.w)), Math.max(Math.round(c[1] * p.h) + 1, Math.round(c[3] * p.h)))
    }
    case "size": {
      const to = Array.isArray(w.to) ? w.to : [w.to, Math.round((Number(w.to) * p.h) / p.w)]
      if (to.length !== 2 || !to.every((x) => typeof x === "number" && x >= 1 && x <= 32768)) bad("El tamaño es un ancho, o [ancho, alto], en puntos.", s.path, { received: w.to, example: 1920 })
      return placed(p, Math.round(to[0]), Math.round(to[1]), { fit: w.fit ?? "cover" }, true)
    }
    default: throw new KultureError("internal", `Al paso "${s.verb}" le falta quien lo haga.`, { path: s.path })
  }
}
/** Lo que hace una lista de retoques de color a un color de pantalla. */
export const tinted = (list: readonly Tint[]) => (c: Float64Array): void => { for (const t of list) tint(t, c) }
export { toLight }
