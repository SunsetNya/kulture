// Luz con dibujo: lo que deja pasar una persiana, una ventana o unas hojas puestas delante de un foco o del sol, y lo que reparte de verdad
// una bombilla según su catálogo (IES). Todo acaba en una tabla de cuánto sale hacia cada lado, que los trazadores miran al alumbrar.

import { KultureError } from "../core/errors.ts"
import type { LightPattern } from "../core/scene.ts"

/** `kind`: 1, por ángulos (columnas: vuelta entera alrededor de donde mira; filas: de donde mira, 0, a su espalda, 180); 2, una imagen que llena el cono de un foco; 3, una baldosa que se repite a lo ancho del sol. */
export type Table = { readonly kind: 1 | 2 | 3; readonly w: number; readonly h: number; readonly rgb: Float32Array }

/** Lo que se puede poner delante de una luz sin tener una imagen. */
export const GOBOS: { readonly [name: string]: string } = {
  blinds: "persiana: rayas de luz tumbadas", window: "ventana de seis cristales", leaves: "hojas de un árbol", branches: "ramas sin hojas", clouds: "claros y nubes", grid: "rejilla", dots: "celosía de agujeros", water: "reflejos del agua",
}
const SIDE = 256, clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
const step = (a: number, b: number, v: number): number => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const dice = (seed: number): (() => number) => { let s = (seed * 0x9e3779b1) >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
/** La distancia más corta en una baldosa que se repite. */
const wrap = (d: number): number => d - Math.round(d)

/** Cuánta luz deja pasar cada dibujo en un punto de la baldosa (0 a 1 en los dos lados; lo de arriba, arriba). Todos se repiten sin costura. */
function drawn(name: string, seed: number): (u: number, v: number) => number {
  const roll = dice(seed + 17), soft = 0.006
  if (name === "blinds") return (_u, v) => { const x = Math.abs(((v * 9) % 1) - 0.5); return 1 - step(0.27 - soft * 9, 0.27 + soft * 9, x) }
  if (name === "grid") return (u, v) => { const x = Math.min(0.5 - Math.abs(((u * 7) % 1) - 0.5), 0.5 - Math.abs(((v * 7) % 1) - 0.5)); return step(0.09, 0.13, x) }
  if (name === "dots") return (u, v) => { const row = Math.floor(v * 8), x = ((u * 8 + (row & 1 ? 0.5 : 0)) % 1) - 0.5, y = ((v * 8) % 1) - 0.5; return 1 - step(0.3, 0.35, Math.hypot(x, y)) }
  if (name === "window") return (u, v) => { const x = (u - 0.12) / 0.76, y = (v - 0.08) / 0.84; if (x < 0 || x > 1 || y < 0 || y > 1) return 0; const a = Math.min(0.5 - Math.abs(((x * 2) % 1) - 0.5), 1) / 2, b = Math.min(0.5 - Math.abs(((y * 3) % 1) - 0.5), 1) / 3; return step(0.018, 0.026, Math.min(a * 0.76, b * 0.84)) }
  if (name === "clouds") {
    // Ruido de varias octavas que se repite: cada una, una cuadrícula de valores al azar que da la vuelta
    const layers = [3, 6, 12, 24, 48].map((n) => ({ n, v: Float32Array.from({ length: n * n }, () => roll()) }))
    const noise = ({ n, v }: (typeof layers)[0], x: number, y: number): number => { const i = Math.floor(x * n), j = Math.floor(y * n), s = step(0, 1, x * n - i), t = step(0, 1, y * n - j), at = (a: number, b: number): number => v[(((b % n) + n) % n) * n + (((a % n) + n) % n)]; return (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t }
    return (u, v) => step(0.38, 0.62, layers.reduce((s, l, k) => s + noise(l, u, v) / 2 ** (k + 1), 0) / 0.969)
  }
  if (name === "water") {
    // La luz que devuelve una superficie rizada se junta en una red de hilos finos: los bordes entre celdas, retorcidos
    const n = 6, dots = Array.from({ length: n * n }, () => [roll(), roll()]), bend = Array.from({ length: 4 }, (_, i) => ({ x: 1 + (i & 1), y: 1 + (i >> 1), p: roll() * 7 }))
    return (u, v) => {
      let x = u, y = v
      for (const w of bend) (x += 0.018 * Math.sin(2 * Math.PI * (w.x * v + w.y * u) + w.p)), (y += 0.018 * Math.cos(2 * Math.PI * (w.x * u - w.y * v) + w.p))
      const i = Math.floor(x * n), j = Math.floor(y * n)
      let near = 9, next = 9
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const q = dots[((((j + b) % n) + n) % n) * n + ((((i + a) % n) + n) % n)], d = Math.hypot(i + a + q[0] - x * n, j + b + q[1] - y * n); if (d < near) (next = near), (near = d); else if (d < next) next = d }
      return clamp(0.16 + 0.95 * Math.exp(-9 * (next - near)) + 0.1 * near)
    }
  }
  if (name === "leaves") {
    const leaves = Array.from({ length: 190 }, () => { const a = roll() * 2 * Math.PI, l = 0.045 + 0.05 * roll(); return { x: roll(), y: roll(), c: Math.cos(a), s: Math.sin(a), l, w: l * (0.36 + 0.14 * roll()) } })
    return (u, v) => { let open = 1; for (const q of leaves) { const dx = wrap(u - q.x), dy = wrap(v - q.y), a = (dx * q.c + dy * q.s) / q.l, b = (dy * q.c - dx * q.s) / q.w; if (Math.abs(a) >= 1.1 || Math.abs(b) >= 1.1) continue; const edge = (1 - a * a) * (1 - 0.35 * a) - Math.abs(b); if (edge > -0.1) open *= 1 - 0.93 * step(-0.1, 0.1, edge) } return open }
  }
  if (name === "branches") {
    type Twig = { x: number; y: number; dx: number; dy: number; l: number; w: number }
    const twigs: Twig[] = [], grow = (x: number, y: number, a: number, l: number, w: number, deep: number): void => {
      twigs.push({ x, y, dx: Math.cos(a), dy: Math.sin(a), l, w })
      if (deep) for (let i = 0, n = 2 + Math.floor(roll() * 2); i < n; i++) { const t = 0.35 + 0.65 * roll(); grow(x + Math.cos(a) * l * t, y + Math.sin(a) * l * t, a + (roll() < 0.5 ? -1 : 1) * (0.35 + 0.6 * roll()), l * (0.5 + 0.25 * roll()), w * 0.62, deep - 1) }
    }
    for (let i = 0; i < 4; i++) grow(roll(), roll(), roll() * 2 * Math.PI, 0.5, 0.016, 4)
    return (u, v) => { let open = 1; for (const q of twigs) { const dx = wrap(u - q.x - q.dx * q.l * 0.5) + q.dx * q.l * 0.5, dy = wrap(v - q.y - q.dy * q.l * 0.5) + q.dy * q.l * 0.5, t = Math.max(0, Math.min(q.l, dx * q.dx + dy * q.dy)), d = Math.hypot(dx - q.dx * t, dy - q.dy * t), w = q.w * (1 - (0.45 * t) / q.l); if (d < w + 0.004) open *= step(w * 0.6, w + 0.004, d) } return open }
  }
  throw new KultureError("bad_params", `No hay ningún dibujo "${name}".`, { path: "pattern", hint: `Hay: ${Object.keys(GOBOS).join(", ")}.` })
}

/** Desenfoca una baldosa que se repite. `r`: en píxeles. */
function blurred(a: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 0.5) return a
  const R = Math.round(r)
  for (let pass = 0; pass < 3; pass++) for (const [n, m, along, across] of [[h, w, 1, w], [w, h, w, 1]]) {
    const out = new Float32Array(a.length)
    for (let i = 0; i < n; i++) { let s = 0; for (let j = -R; j <= R; j++) s += a[i * across + ((j + m * 9) % m) * along]; for (let j = 0; j < m; j++) { out[i * across + j * along] = s / (2 * R + 1); s += a[i * across + ((j + R + 1) % m) * along] - a[i * across + ((j - R + m * 9) % m) * along] } }
    a = out
  }
  return a
}

/** Un archivo IES (LM-63): los ángulos en vertical, en horizontal y las candelas de cada par. */
export function parseIES(text: string, file = "ies"): { v: number[]; h: number[]; cd: number[][] } {
  const bad = (why: string): never => { throw new KultureError("bad_params", `"${file}" no es un archivo IES que se entienda: ${why}.`, { path: "ies" }) }
  const at = text.search(/^[ \t]*TILT[ \t]*=/im)
  if (at < 0) return bad("no tiene la línea TILT")
  const rest = text.slice(at), first = rest.indexOf("\n"), tilt = rest.slice(0, first).split("=")[1].trim().toUpperCase(), n = rest.slice(first + 1).split(/[\s,]+/).filter(Boolean).map(Number)
  let i = 0
  if (tilt === "INCLUDE") i = 2 + 2 * n[1]
  const [, , scale, nv, nh, type] = n.slice(i, i + 6)
  if (![scale, nv, nh].every(Number.isFinite) || nv < 2 || nh < 1 || n.length < i + 13 + nv + nh + nv * nh) return bad("le faltan números")
  if (type !== 1) return bad("solo valen los de tipo C, que son casi todos")
  const factor = scale * (n[i + 10] || 1), v = n.slice(i + 13, i + 13 + nv), h = n.slice(i + 13 + nv, i + 13 + nv + nh), cd = h.map((_, k) => n.slice(i + 13 + nv + nh + k * nv, i + 13 + nv + nh + (k + 1) * nv).map((x) => Math.max(0, x * factor)))
  if (!cd.flat().every(Number.isFinite) || !cd.flat().some((x) => x > 0)) return bad("no dice cuánta luz da")
  return { v, h, cd }
}
/** Lo que da una bombilla en una dirección, entre lo que dice su archivo: si solo trae un cuarto o la mitad de la vuelta, lo demás es igual. */
function candelas({ v, h, cd }: ReturnType<typeof parseIES>, theta: number, phi: number): number {
  const find = (list: number[], x: number): [number, number] => { if (x <= list[0]) return [0, 0]; const n = list.length - 1; if (x >= list[n]) return [Math.max(0, n - 1), n ? 1 : 0]; let k = 0; while (list[k + 1] < x) k++; return [k, (x - list[k]) / (list[k + 1] - list[k])] }
  if (theta < v[0] - 1e-6 || theta > v[v.length - 1] + 1e-6) return 0
  const end = h[h.length - 1], p = h.length < 2 ? 0 : end <= 90 ? (phi > 180 ? 360 - phi : phi) > 90 ? 180 - (phi > 180 ? 360 - phi : phi) : phi > 180 ? 360 - phi : phi : end <= 180 ? (phi > 180 ? 360 - phi : phi) : phi, [i, s] = find(v, theta), [k, t] = h.length < 2 ? [0, 0] : find(h, p)
  const row = (r: number): number => cd[r][i] + (cd[r][Math.min(i + 1, v.length - 1)] - cd[r][i]) * s
  return row(k) + (row(Math.min(k + 1, h.length - 1)) - row(k)) * t
}

const COLS = 72, ROWS = 181
/** La tabla de un catálogo. De media sale 1: los vatios de la luz siguen siendo los que se piden, solo cambia hacia dónde van. */
export function tableOfIES(data: ReturnType<typeof parseIES>): Table {
  const rgb = new Float32Array(COLS * ROWS * 3)
  let sum = 0, all = 0
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const x = candelas(data, r, (c * 360) / COLS), w = Math.sin((r * Math.PI) / (ROWS - 1)); sum += x * w; all += w; rgb.fill(x, (r * COLS + c) * 3, (r * COLS + c) * 3 + 3) }
  for (let i = 0; i < rgb.length; i++) rgb[i] *= all / sum
  return { kind: 1, w: COLS, h: ROWS, rgb }
}

const kept = new Map<string, Table>()
/**
 * La tabla de una luz. `read`: cómo se lee una imagen (en lineal, de 0 a 1) o un archivo de texto de los del proyecto. `flat`: es del sol.
 */
export function tableOf(p: LightPattern, flat: boolean, read: { image(file: string): { w: number; h: number; rgb: Float32Array }; text(file: string): string }): Table {
  const key = JSON.stringify([p.gobo, p.image, p.ies, p.soft, p.seed, p.invert, p.dark, flat]), known = kept.get(key)
  if (known) return known
  let out: Table
  if (p.ies) out = tableOfIES(parseIES(read.text(p.ies), p.ies))
  else {
    let w = SIDE, h = SIDE, rgb = new Float32Array(SIDE * SIDE * 3)
    if (p.image) {
      const i = read.image(p.image)
      ;({ w, h } = i)
      rgb = Float32Array.from(i.rgb)
    } else { const f = drawn(p.gobo!, p.seed); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.fill(f((x + 0.5) / w, 1 - (y + 0.5) / h), (y * w + x) * 3, (y * w + x) * 3 + 3) }
    // La penumbra, y lo que se cuela por lo tapado
    for (let c = 0; c < 3; c++) { const one = blurred(Float32Array.from({ length: w * h }, (_, i) => rgb[i * 3 + c]), w, h, (p.soft * Math.min(w, h)) / 12); for (let i = 0; i < w * h; i++) { const v = p.invert ? 1 - one[i] : one[i]; rgb[i * 3 + c] = p.dark + (1 - p.dark) * v } }
    out = { kind: flat ? 3 : 2, w, h, rgb }
  }
  if (kept.size > 24) kept.delete(kept.keys().next().value!)
  kept.set(key, out)
  return out
}
