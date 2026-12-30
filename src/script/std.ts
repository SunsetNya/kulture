// La biblioteca de los guiones que no sabe nada de la escena: métodos de listas y textos, matemáticas, vectores,
// azar repetible y puntos sobre curvas.

import type { Fn, Meter } from "./run.ts"
import { lazily } from "../core/lazy.ts"

const parse = lazily(import.meta.url)<typeof import("./parse.ts")>("./parse.ts")

type Ctx = { at: number; meter: Meter; str: (v: unknown) => string }
type Vec = number[]

const MAX = 1_000_000

function needFn(v: unknown, name: string, at: number): Fn {
  if (typeof v !== "function") throw new (parse().ScriptError)(`${name} necesita una función: ${name}(x => …).`, at)
  return v as Fn
}
const index = (v: unknown, or: number) => (typeof v === "number" ? v : or)

/** Lo que se puede hacer con una lista. */
export const ARRAY: Record<string, (a: any[], args: any[], c: Ctx) => unknown> = {
  map: (a, [f], c) => a.map((x, i) => needFn(f, "map", c.at)(x, i, a)),
  filter: (a, [f], c) => a.filter((x, i) => needFn(f, "filter", c.at)(x, i, a)),
  forEach: (a, [f], c) => a.forEach((x, i) => needFn(f, "forEach", c.at)(x, i, a)),
  find: (a, [f], c) => a.find((x, i) => needFn(f, "find", c.at)(x, i, a)),
  findIndex: (a, [f], c) => a.findIndex((x, i) => needFn(f, "findIndex", c.at)(x, i, a)),
  some: (a, [f], c) => a.some((x, i) => needFn(f, "some", c.at)(x, i, a)),
  every: (a, [f], c) => a.every((x, i) => needFn(f, "every", c.at)(x, i, a)),
  flatMap: (a, [f], c) => a.flatMap((x, i) => needFn(f, "flatMap", c.at)(x, i, a) as any),
  reduce: (a, args, c) => {
    const f = needFn(args[0], "reduce", c.at)
    if (args.length < 2 && !a.length) throw new (parse().ScriptError)("reduce sobre una lista vacía necesita un valor inicial.", c.at)
    return args.length > 1 ? a.reduce((s, x, i) => f(s, x, i, a), args[1]) : a.reduce((s, x, i) => f(s, x, i, a))
  },
  includes: (a, [v]) => a.includes(v),
  indexOf: (a, [v]) => a.indexOf(v),
  join: (a, [sep], c) => a.map(c.str).join(sep === undefined ? "," : c.str(sep)),
  concat: (a, args) => a.concat(...args),
  slice: (a, [i, j]) => a.slice(i, j),
  splice: (a, args) => (a.splice as Fn)(...args),
  push: (a, args, c) => {
    if (a.length + args.length > MAX) c.meter.size(MAX + 1, c.at)
    for (const x of args) a.push(x)
    c.meter.tick(args.length >> 2, c.at)
    return a.length
  },
  pop: (a) => a.pop(),
  shift: (a) => a.shift(),
  unshift: (a, args) => a.unshift(...args),
  reverse: (a) => a.reverse(),
  toReversed: (a) => a.toReversed(),
  sort: (a, [f], c) => (f === undefined ? a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)) : a.sort(needFn(f, "sort", c.at) as any)),
  toSorted: (a, [f], c) => (f === undefined ? a.toSorted((x, y) => (x < y ? -1 : x > y ? 1 : 0)) : a.toSorted(needFn(f, "toSorted", c.at) as any)),
  fill: (a, [v, i, j]) => a.fill(v, i, j),
  flat: (a, [d]) => a.flat(Math.min(index(d, 1), 10)),
  at: (a, [i]) => a.at(index(i, 0)),
  keys: (a) => a.map((_, i) => i),
  values: (a) => a.slice(),
  entries: (a) => a.map((x, i) => [i, x]),
}

/** Lo que se puede hacer con un texto. */
export const STRING: Record<string, (s: string, args: any[], c: Ctx) => unknown> = {
  toUpperCase: (s) => s.toUpperCase(),
  toLowerCase: (s) => s.toLowerCase(),
  trim: (s) => s.trim(),
  includes: (s, [v], c) => s.includes(c.str(v)),
  startsWith: (s, [v], c) => s.startsWith(c.str(v)),
  endsWith: (s, [v], c) => s.endsWith(c.str(v)),
  indexOf: (s, [v], c) => s.indexOf(c.str(v)),
  slice: (s, [i, j]) => s.slice(i, j),
  substring: (s, [i, j]) => s.substring(i, j),
  charAt: (s, [i]) => s.charAt(i),
  at: (s, [i]) => s.at(index(i, 0)),
  split: (s, [sep], c) => (sep === undefined ? [s] : s.split(c.str(sep))),
  replace: (s, [a, b], c) => s.replace(c.str(a), () => c.str(b)),
  replaceAll: (s, [a, b], c) => {
    const out = s.split(c.str(a))
    c.meter.size(s.length + out.length * c.str(b).length, c.at)
    return out.join(c.str(b))
  },
  padStart: (s, [n, f], c) => (c.meter.size(index(n, 0), c.at), s.padStart(index(n, 0), f === undefined ? " " : c.str(f))),
  padEnd: (s, [n, f], c) => (c.meter.size(index(n, 0), c.at), s.padEnd(index(n, 0), f === undefined ? " " : c.str(f))),
  repeat: (s, [n], c) => (c.meter.size(s.length * Math.max(0, index(n, 0)), c.at), s.repeat(Math.max(0, Math.floor(index(n, 0))))),
}

export const NUMBER: Record<string, (n: number, args: any[]) => unknown> = {
  toFixed: (n, [d]) => n.toFixed(Math.min(20, Math.max(0, index(d, 0)))),
  toString: (n) => String(n),
}

// ------------------------------------------------------------------ matemáticas y vectores

const bad = (message: string, hint?: string): never => {
  throw new (parse().ScriptError)(message, -1, hint)
}
const nameOf = (v: unknown) => (v === undefined ? "nada" : Array.isArray(v) ? `una lista de ${v.length}` : typeof v === "number" ? String(v) : typeof v)
function num(v: unknown, f: string): number {
  return typeof v === "number" ? v : bad(`${f} necesita un número y llegó ${nameOf(v)}.`)
}
function vec(v: unknown, f: string): Vec {
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === "number")) return v
  return bad(`${f} necesita un punto [x, y, z] y llegó ${nameOf(v)}.`)
}
function points(v: unknown, f: string, min = 2): Vec[] {
  if (Array.isArray(v) && v.length >= min && v.every((p) => Array.isArray(p) && (p.length === 3 || p.length === 2) && p.every((x) => typeof x === "number"))) return v.map((p) => [p[0], p[1], p[2] ?? 0])
  return bad(`${f} necesita una lista de al menos ${min} puntos [x, y, z].`)
}
/** Aplica una función de números también a listas, elemento a elemento. */
const each = (name: string, f: (x: number) => number) => (v: unknown) => (Array.isArray(v) ? vec(v, name).map(f) : f(num(v, name)))

/** Mínimo o máximo de números sueltos o de una lista, sin pasar la lista como argumentos (rebosaría la pila). */
const extreme = (name: string, better: (a: number, b: number) => boolean, start: number) => (...args: unknown[]) => {
  let best = start
  for (const v of args.length === 1 && Array.isArray(args[0]) ? args[0] : args) {
    const n = num(v, name)
    if (n !== n) return NaN
    if (better(n, best)) best = n
  }
  return best
}

const sub = (a: Vec, b: Vec) => a.map((x, i) => x - b[i])
const length = (a: Vec) => Math.hypot(...a)
const pair = (a: unknown, b: unknown, f: string): [Vec, Vec] => {
  const p = vec(a, f), q = vec(b, f)
  return p.length === q.length ? [p, q] : bad(`${f} necesita dos puntos con los mismos números.`)
}

/** Gira un punto `degrees` grados alrededor de un eje ("x", "y", "z" o un vector) que pasa por `centre`. */
function rotate(p: unknown, degrees: unknown, axis: unknown = "z", centre: unknown = [0, 0, 0]): Vec {
  const c = vec(centre, "rotate"), v = sub(vec(p, "rotate"), c), a = (num(degrees, "rotate") * Math.PI) / 180
  const k0 = axis === "x" ? [1, 0, 0] : axis === "y" ? [0, 1, 0] : axis === "z" ? [0, 0, 1] : vec(axis, "rotate"), l = length(k0) || 1, k = k0.map((x) => x / l)
  if (v.length < 3) v.push(0)
  const cos = Math.cos(a), sin = Math.sin(a), d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - cos)
  return [
    v[0] * cos + (k[1] * v[2] - k[2] * v[1]) * sin + k[0] * d + c[0],
    v[1] * cos + (k[2] * v[0] - k[0] * v[2]) * sin + k[1] * d + c[1],
    v[2] * cos + (k[0] * v[1] - k[1] * v[0]) * sin + k[2] * d + (c[2] ?? 0),
  ]
}

/** Curva suave (Catmull-Rom centrípeta) por los puntos dados, con `n` puntos por tramo. */
export function smoothCurve(pts: Vec[], n = 8, closed = false): Vec[] {
  const m = pts.length, get = (i: number) => (closed ? pts[((i % m) + m) % m] : i < 0 ? sub(pts[0].map((x) => 2 * x), pts[1]) : i >= m ? sub(pts[m - 1].map((x) => 2 * x), pts[m - 2]) : pts[i])
  const out: Vec[] = []
  for (let i = 0; i < (closed ? m : m - 1); i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2)
    const gap = (a: Vec, b: Vec) => Math.max(1e-6, Math.sqrt(length(sub(b, a))))
    const t1 = gap(p0, p1), t2 = t1 + gap(p1, p2), t3 = t2 + gap(p2, p3)
    for (let j = 0; j < n; j++) {
      const t = t1 + ((t2 - t1) * j) / n
      const mix = (a: Vec, b: Vec, ta: number, tb: number) => a.map((x, k) => (x * (tb - t) + b[k] * (t - ta)) / (tb - ta))
      const a1 = mix(p0, p1, 0, t1), a2 = mix(p1, p2, t1, t2), a3 = mix(p2, p3, t2, t3)
      out.push(mix(mix(a1, a2, 0, t2), mix(a2, a3, t1, t3), t1, t2))
    }
  }
  if (!closed) out.push([...pts[m - 1]])
  return out
}

/** `n` puestos a la misma distancia a lo largo de una línea de puntos: { at, dir, t }. */
export function alongLine(pts: Vec[], n: number, closed = false): { at: Vec; dir: Vec; t: number }[] {
  const line = closed ? [...pts, pts[0]] : pts, acc = [0]
  for (let i = 1; i < line.length; i++) acc.push(acc[i - 1] + length(sub(line[i], line[i - 1])))
  const total = acc[acc.length - 1], out: { at: Vec; dir: Vec; t: number }[] = []
  for (let i = 0, k = 1; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (closed ? n : n - 1), d = t * total
    while (k < line.length - 1 && acc[k] < d) k++
    const a = line[k - 1], b = line[k], l = acc[k] - acc[k - 1] || 1, f = (d - acc[k - 1]) / l
    out.push({ at: a.map((x, j) => x + (b[j] - x) * f), dir: sub(b, a).map((x) => x / l), t })
  }
  return out
}

/** Azar que se repite: el mismo guion da siempre lo mismo. */
export class Dice {
  s = 1
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Las funciones sueltas de los guiones. `noise(x, y, z)` y el resto de la escena los pone host.ts. */
export function library(meter: Meter): { functions: Record<string, unknown>; math: Record<string, unknown> } {
  const dice = new Dice()
  const list = <T>(n: number, f: (i: number) => T): T[] => {
    meter.size(n, -1)
    return Array.from({ length: n }, (_, i) => f(i))
  }
  const math: Record<string, unknown> = {
    PI: Math.PI, E: Math.E, SQRT2: Math.SQRT2,
    min: extreme("min", (a, b) => a < b, Infinity),
    max: extreme("max", (a, b) => a > b, -Infinity),
    hypot: (...a: unknown[]) => a.reduce((s: number, v) => Math.hypot(s, num(v, "hypot")), 0),
    atan2: (y: unknown, x: unknown) => Math.atan2(num(y, "atan2"), num(x, "atan2")),
    pow: (a: unknown, b: unknown) => num(a, "pow") ** num(b, "pow"),
    random: () => dice.next(),
  }
  for (const k of ["abs", "sqrt", "cbrt", "sin", "cos", "tan", "asin", "acos", "atan", "floor", "ceil", "round", "trunc", "sign", "exp", "log", "log2", "log10"] as const) math[k] = each(k, Math[k])
  const { log: _log, random: _random, E: _e, ...plain } = math // `log` suelto escribe un mensaje, como en consola
  const functions: Record<string, unknown> = {
    ...plain,
    TAU: Math.PI * 2,
    rad: (d: unknown) => (num(d, "rad") * Math.PI) / 180,
    deg: (r: unknown) => (num(r, "deg") * 180) / Math.PI,
    range: (a: unknown, b?: unknown, step: unknown = 1) => {
      const from = b === undefined ? 0 : num(a, "range"), to = b === undefined ? num(a, "range") : num(b, "range"), s = num(step, "range")
      if (!s) bad("El paso de range no puede ser 0.")
      return list(Math.max(0, Math.ceil((to - from) / s - 1e-9)), (i) => from + i * s)
    },
    sum: (l: unknown) => { if (!Array.isArray(l)) throw new (parse().ScriptError)("sum suma una lista de números.", -1, "sum([1, 2, 3])"); return l.reduce((s: number, x) => s + num(x, "sum"), 0) },
    clamp: (x: unknown, a: unknown = 0, b: unknown = 1) => Math.min(num(b, "clamp"), Math.max(num(a, "clamp"), num(x, "clamp"))),
    lerp: (a: unknown, b: unknown, t: unknown) => {
      const k = num(t, "lerp")
      if (!Array.isArray(a)) return num(a, "lerp") + (num(b, "lerp") - num(a, "lerp")) * k
      const [p, q] = pair(a, b, "lerp")
      return p.map((x, i) => x + (q[i] - x) * k)
    },
    smoothstep: (a: unknown, b: unknown, x: unknown) => {
      const p = num(a, "smoothstep"), t = Math.min(1, Math.max(0, (num(x, "smoothstep") - p) / (num(b, "smoothstep") - p || 1)))
      return t * t * (3 - 2 * t)
    },
    dot: (a: unknown, b: unknown) => pair(a, b, "dot").reduce((p, q) => p.map((x, i) => x * q[i])).reduce((s, x) => s + x, 0),
    cross: (a: unknown, b: unknown) => {
      const [p, q] = pair(a, b, "cross")
      return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
    },
    len: (a: unknown) => length(vec(a, "len")),
    norm: (a: unknown) => {
      const v = vec(a, "norm"), l = length(v)
      return l ? v.map((x) => x / l) : bad("norm no puede dar dirección a un vector nulo.")
    },
    dist: (a: unknown, b: unknown) => length(sub(...pair(a, b, "dist"))),
    rotate,
    /** `n` puntos en círculo: [x, y, z]. */
    ring: (n: unknown, r: unknown, z: unknown = 0, start: unknown = 0) =>
      list(num(n, "ring"), (i) => {
        const a = ((num(start, "ring") + (360 * i) / (n as number)) * Math.PI) / 180
        return [Math.cos(a) * num(r, "ring"), Math.sin(a) * (r as number), num(z, "ring")]
      }),
    /** Rejilla centrada de nx × ny puntos separados sx, sy. */
    grid: (nx: unknown, ny: unknown, sx: unknown, sy: unknown = sx) => {
      const w = num(nx, "grid"), h = num(ny, "grid")
      return list(w * h, (i) => [((i % w) - (w - 1) / 2) * num(sx, "grid"), (Math.floor(i / w) - (h - 1) / 2) * num(sy, "grid"), 0])
    },
    curve: (pts: unknown, n: unknown = 8, closed: unknown = false) => {
      const p = points(pts, "curve"), k = num(n, "curve")
      if (!(k >= 1)) bad("curve necesita al menos 1 punto por tramo.")
      meter.size(p.length * k, -1)
      const out = smoothCurve(p, Math.floor(k), !!closed)
      // De puntos planos, puntos planos: valen para un perfil o una silueta
      return (pts as unknown[]).every((q) => (q as unknown[]).length === 2) ? out.map(([x, y]) => [x, y]) : out
    },
    along: (pts: unknown, n: unknown, closed: unknown = false) => {
      meter.size(num(n, "along"), -1)
      return alongLine(points(pts, "along"), Math.max(0, Math.floor(n as number)), !!closed)
    },
    random: (a?: unknown, b?: unknown) => {
      if (Array.isArray(a)) return a.length ? a[Math.floor(dice.next() * a.length)] : undefined
      if (a === undefined) return dice.next()
      const from = b === undefined ? 0 : num(a, "random"), to = b === undefined ? num(a, "random") : num(b, "random")
      return from + (to - from) * dice.next()
    },
    seed: (n: unknown) => {
      dice.s = Math.imul(num(n, "seed") * 1000, 0x9e3779b1) | 0
    },
    parseFloat: (s: unknown) => parseFloat(String(s)),
    parseInt: (s: unknown) => parseInt(String(s), 10),
    isNaN: (n: unknown) => Number.isNaN(n),
  }
  return { functions, math }
}
