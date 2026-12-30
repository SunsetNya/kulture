// Siluetas: contornos cerrados en 2D con agujeros. Salen de puntos, de figuras con nombre, de un trazado SVG o de un
// texto, y sirven de tapa, de perfil de un barrido o de sección de una transición (src/mesh/shapes.ts).

import { hypot2 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { meltLoops, strokeLoops, triangulateLoops } from "./boolean.ts"
import { textLoops } from "./font.ts"
import { svgPaths } from "./svgpath.ts"

export type P2 = [number, number]
/** Un contorno (antihorario) con sus agujeros (horarios): el material queda siempre a la izquierda de quien lo recorre. */
export type Region = { outer: P2[]; holes: P2[][] }

const FORMS = ["points", "line", "rect", "circle", "ellipse", "polygon", "star", "draw", "svg", "text", "photo"]
const EXTRAS: Record<string, string[]> = {
  points: ["smooth"], line: ["width", "closed", "smooth", "cap", "steps"], rect: ["radius", "steps"], circle: ["segments"], ellipse: ["segments"], polygon: ["radius"], star: ["radius", "inner"], draw: ["scale", "steps"], svg: ["size", "scale", "steps"],
  text: ["size", "font", "steps", "align", "spacing", "lineHeight"], photo: ["crop", "detail"],
}
/** De dónde sale el contorno de una foto: lo sabe quien tiene la escena delante (src/ref/trace.ts). */
export type Traced = (o: Record<string, any>, path: string) => P2[][]
const COMMON = ["holes", "at", "rotate", "mirror"]

export const OUTLINE_HELP =
  'lista de puntos [[x, y], …], o { points, smooth: true } (curva suave por ellos), { line: [[x, y], …], width, closed, smooth, cap: "round" } (una raya con ese grosor: surcos, juntas, cables), { rect: [ancho, alto], radius }, { circle: r }, { ellipse: [rx, ry] }, { polygon: 6, radius }, { star: 5, radius, inner }, { draw: "M0 0 H3 V5 C3 8 0 8 0 10 Z", scale: 0.01 } (órdenes de SVG con tus coordenadas: Y hacia arriba y sin mover nada), { svg: "M…Z", size } (un icono: queda centrado y derecho), { text: "Bar", size, font }, { photo: "<cámara con foto>", crop: [izq, arriba, der, abajo], detail: metros } (el contorno de lo que hay en la foto, con sus agujeros, en metros y donde está en ella: help { topic: "reference" }). Todas admiten holes: [silueta, …], at: [x, y], rotate: grados y mirror: "x"'

const bad = (path: string, message: string, received?: unknown): never => {
  throw new KultureError("bad_params", `\`${path}\`: ${message}`, { path, ...(received === undefined ? {} : { received }), hint: `Una silueta es ${OUTLINE_HELP}.` })
}
const isPoint = (p: unknown): p is P2 => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])
const number = (v: unknown, or: number, path: string, min = -Infinity): number => (v === undefined ? or : typeof v === "number" && Number.isFinite(v) && v >= min ? v : bad(path, `se esperaba un número${min > -Infinity ? ` de ${min} en adelante` : ""}.`, v))
const whole = (v: unknown, or: number, path: string, min: number, max: number) => Math.min(max, Math.round(number(v, or, path, min)))

export const area2 = (r: P2[]): number => {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]
  return a / 2
}
const arc = (cx: number, cy: number, rx: number, ry: number, from: number, to: number, n: number): P2[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 180
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]
  })
const circle = (rx: number, ry: number, n: number): P2[] => arc(0, 0, rx, ry, 0, 360, n).slice(0, n)

/** Curva suave por los puntos (Catmull-Rom centrípeta), `n` puntos por tramo. Cerrada, o de punta a punta. */
function smoothLoop(pts: P2[], n: number, closed = true): P2[] {
  const m = pts.length, out: P2[] = []
  /** Más allá de una punta, lo mismo reflejado en ella. */
  const at = (i: number): P2 => (closed ? pts[(i + m) % m] : i < 0 ? [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1]] : i >= m ? [2 * pts[m - 1][0] - pts[m - 2][0], 2 * pts[m - 1][1] - pts[m - 2][1]] : pts[i])
  for (let i = 0; i < (closed ? m : m - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const gap = (p: P2, q: P2) => Math.max(1e-6, Math.sqrt(hypot2(q[0] - p[0], q[1] - p[1])))
    const t1 = gap(a, b), t2 = t1 + gap(b, c), t3 = t2 + gap(c, d)
    const mix = (p: P2, q: P2, u: number, v: number, t: number): P2 => [(p[0] * (v - t) + q[0] * (t - u)) / (v - u), (p[1] * (v - t) + q[1] * (t - u)) / (v - u)]
    for (let j = 0; j < n; j++) {
      const t = t1 + ((t2 - t1) * j) / n
      const x = mix(a, b, 0, t1, t), y = mix(b, c, t1, t2, t), z = mix(c, d, t2, t3, t)
      out.push(mix(mix(x, y, 0, t2, t), mix(y, z, t1, t3, t), t1, t2, t))
    }
  }
  if (!closed) out.push(pts[m - 1])
  return out
}

/** Quita los puntos repetidos (también el que cierra). */
export function clean(r: P2[]): P2[] {
  let size = 0
  for (const p of r) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]))
  const eps = Math.max(size * 1e-7, 1e-9), out: P2[] = []
  for (const p of r) if (!out.length || hypot2(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > eps) out.push([p[0], p[1]])
  while (out.length > 1 && hypot2(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= eps) out.pop()
  return out
}

const inside = (p: P2, r: P2[]): boolean => {
  let k = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) k = !k
  return k
}

/** ¿Está un contorno dentro de otro? Pueden tocarse en un punto, y ese no dice nada: se mira en medio de tres lados y, si no casan, en todos. */
function within(r: P2[], big: P2[]): boolean {
  const n = r.length, mid = (i: number): boolean => { const a = r[i], b = r[(i + 1) % n]; return inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], big) }, [a, b, c] = [mid(0), mid((n / 3) | 0), mid(((2 * n) / 3) | 0)]
  if (a === b && b === c) return a
  let yes = 0
  for (let i = 0; i < n; i++) if (mid(i)) yes++
  return yes * 2 > n
}
/** Ordena contornos sueltos: los que quedan dentro de otro son sus agujeros (y dentro de un agujero, islas). */
export function nest(loops: P2[][]): Region[] {
  const rs = loops.map(clean).filter((r) => r.length >= 3 && Math.abs(area2(r)) > 1e-14)
  const parents = rs.map((r, i) => rs.map((_, j) => j).filter((j) => j !== i && Math.abs(area2(rs[j])) > Math.abs(area2(r)) && within(r, rs[j])))
  const out = new Map<number, Region>()
  rs.forEach((r, i) => {
    if (parents[i].length % 2 === 0) out.set(i, { outer: area2(r) > 0 ? r : r.toReversed(), holes: [] })
  })
  rs.forEach((r, i) => {
    if (parents[i].length % 2 === 0) return
    const owner = parents[i].filter((j) => out.has(j)).sort((a, b) => Math.abs(area2(rs[a])) - Math.abs(area2(rs[b])))[0]
    out.get(owner)!.holes.push(area2(r) < 0 ? r : r.toReversed())
  })
  return [...out.values()].map((r) => (r.holes.length ? unstuck(r) : r))
}
/**
 * Un agujero que toca el borde, u otro agujero, justo en una punta: esa punta se mete una diezmilésima de su lado. No se nota, y así no hay dos paredes que
 * compartan una arista ni caras sin superficie, que es lo que estropea una pieza para cortar o imprimir.
 */
function unstuck(r: Region): Region {
  let size = 0
  for (const p of r.outer) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]))
  const step = size * 1e-9 || 1, seen = new Set<string>(), key = (p: P2): string => `${Math.round(p[0] / step)},${Math.round(p[1] / step)}`
  let moved = false
  for (const p of r.outer) seen.add(key(p))
  const holes = r.holes.map((h) => {
    let own = h
    h.forEach((p, i) => {
      const k = key(p)
      if (!seen.has(k)) return void seen.add(k)
      const a = h[(i + h.length - 1) % h.length], b = h[(i + 1) % h.length], u = hypot2(a[0] - p[0], a[1] - p[1]) || 1, v = hypot2(b[0] - p[0], b[1] - p[1]) || 1
      // Hacia dentro del agujero, que va en el sentido de las agujas del reloj
      let x = (a[0] - p[0]) / u + (b[0] - p[0]) / v, y = (a[1] - p[1]) / u + (b[1] - p[1]) / v
      const l = hypot2(x, y), bend = (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])
      if (l < 1e-6) (x = (b[1] - p[1]) / v), (y = -(b[0] - p[0]) / v)
      else { const s = (bend > 0 ? -1 : 1) / l; x *= s; y *= s }
      const d = 1e-4 * Math.min(u, v)
      if (own === h) own = h.slice()
      own[i] = [p[0] + x * d, p[1] + y * d]
      moved = true
    })
    return own
  })
  return moved ? { outer: r.outer, holes } : r
}

/** Lee un trazado SVG (M L H V C S Q T A Z, también en minúscula) como contornos, con la Y hacia arriba. */
export const svgLoops = (d: string, steps: number, path: string): P2[][] => svgPaths(d, steps, (m) => bad(path, m)).flatMap(({ points }) => (points.length > 2 ? [points.map(([a, b]): P2 => [a, -b])] : []))

const boxOf = (rs: P2[][]) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const r of rs)
    for (const [x, y] of r) {
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
  return { x0, y0, x1, y1 }
}

/** Una silueta escrita por un agente, como contornos con sus agujeros. */
export function readOutline(def: unknown, path = "outline", traced?: Traced): Region[] {
  if (Array.isArray(def)) def = { points: def }
  if (!def || typeof def !== "object") bad(path, "falta la silueta.", def)
  const o = def as Record<string, any>
  const form = FORMS.find((f) => o[f] !== undefined)
  if (!form) bad(path, `no dice qué figura es.${suggest(Object.keys(o)[0] ?? "", FORMS)}`, def)
  const known = [form!, ...EXTRAS[form!], ...COMMON]
  for (const k of Object.keys(o)) if (!known.includes(k)) bad(path, `"${k}" no va con ${form}. Admite: ${known.slice(1).join(", ")}.${suggest(k, known)}`)
  const steps = whole(o.steps, 8, `${path}.steps`, 1, 64)
  let loops: P2[][] = []
  switch (form) {
    case "points": {
      if (!Array.isArray(o.points) || o.points.length < 3 || !o.points.every(isPoint)) bad(`${path}`, "hacen falta al menos 3 puntos [x, y].", o.points)
      const pts = o.points.map((p: number[]) => [p[0], p[1]] as P2)
      loops = [o.smooth ? smoothLoop(clean(pts), typeof o.smooth === "number" ? whole(o.smooth, 8, `${path}.smooth`, 1, 64) : 8) : pts]
      break
    }
    case "line": {
      if (!Array.isArray(o.line) || o.line.length < 2 || !o.line.every(isPoint)) bad(`${path}.line`, "una raya son al menos 2 puntos [x, y].", o.line)
      if (!(typeof o.width === "number" && o.width > 0)) bad(`${path}.width`, "una raya lleva su grosor en metros.", o.width)
      if (o.cap !== undefined && o.cap !== "round" && o.cap !== "flat") bad(`${path}.cap`, 'las puntas son "flat" o "round".', o.cap)
      const all = o.line.map((p: number[]) => [p[0], p[1]] as P2), pts = clean(all), shut = !!o.closed || (all.length > 3 && pts.length < all.length && hypot2(all[0][0] - all.at(-1)![0], all[0][1] - all.at(-1)![1]) < 1e-9)
      if (pts.length < (shut ? 3 : 2)) bad(`${path}.line`, shut ? "una raya cerrada son al menos 3 puntos distintos." : "los puntos de la raya son el mismo.", o.line)
      loops = strokeLoops(o.smooth ? smoothLoop(pts, typeof o.smooth === "number" ? whole(o.smooth, 8, `${path}.smooth`, 1, 64) : 8, shut) : pts, o.width, { closed: shut, round: o.cap === "round", steps })
      break
    }
    case "rect": {
      if (!isPoint(o.rect)) bad(`${path}.rect`, "se esperaba [ancho, alto].", o.rect)
      const w = o.rect[0] / 2, h = o.rect[1] / 2, r = Math.min(number(o.radius, 0, `${path}.radius`, 0), w, h)
      if (!(w > 0 && h > 0)) bad(`${path}.rect`, "el ancho y el alto son mayores que 0.", o.rect)
      loops = [r > 0 ? [...arc(w - r, r - h, r, r, -90, 0, steps), ...arc(w - r, h - r, r, r, 0, 90, steps), ...arc(r - w, h - r, r, r, 90, 180, steps), ...arc(r - w, r - h, r, r, 180, 270, steps)] : [[-w, -h], [w, -h], [w, h], [-w, h]]]
      break
    }
    case "circle": {
      const r = number(o.circle, 0, `${path}.circle`, 1e-9)
      loops = [circle(r, r, whole(o.segments, 48, `${path}.segments`, 3, 1024))]
      break
    }
    case "ellipse": {
      if (!isPoint(o.ellipse) || !(o.ellipse[0] > 0 && o.ellipse[1] > 0)) bad(`${path}.ellipse`, "se esperaba [radio x, radio y].", o.ellipse)
      loops = [circle(o.ellipse[0], o.ellipse[1], whole(o.segments, 48, `${path}.segments`, 3, 1024))]
      break
    }
    case "polygon": {
      const r = number(o.radius, 0.5, `${path}.radius`, 1e-9)
      loops = [circle(r, r, whole(o.polygon, 6, `${path}.polygon`, 3, 1024))]
      break
    }
    case "star": {
      const n = whole(o.star, 5, `${path}.star`, 2, 512), r = number(o.radius, 0.5, `${path}.radius`, 1e-9), q = number(o.inner, r * 0.5, `${path}.inner`, 1e-9)
      loops = [Array.from({ length: n * 2 }, (_, i) => {
        const a = Math.PI / 2 + (i * Math.PI) / n, l = i % 2 ? q : r
        return [Math.cos(a) * l, Math.sin(a) * l] as P2
      })]
      break
    }
    case "draw": {
      if (typeof o.draw !== "string" || o.draw.length > 100_000) bad(`${path}.draw`, 'se esperaban órdenes de dibujo: "M0 0 H3 V5 Z".', typeof o.draw)
      const k = number(o.scale, 1, `${path}.scale`, 1e-12)
      loops = svgLoops(o.draw, steps, `${path}.draw`).map((l) => l.map(([x, y]) => [x * k, -y * k]))
      if (!loops.length) bad(`${path}.draw`, "el dibujo no encierra ninguna superficie.")
      break
    }
    case "svg": {
      if (typeof o.svg !== "string" || o.svg.length > 100_000) bad(`${path}.svg`, "se esperaba el trazado (el atributo d de un path).", typeof o.svg)
      loops = svgLoops(o.svg, steps, `${path}.svg`)
      if (!loops.length) bad(`${path}.svg`, "el trazado no encierra ninguna superficie.")
      // Centrada, y del tamaño pedido
      const b = boxOf(loops), k = o.size !== undefined ? number(o.size, 1, `${path}.size`, 1e-9) / Math.max(b.x1 - b.x0, b.y1 - b.y0) : number(o.scale, 1, `${path}.scale`, 1e-12)
      loops = loops.map((l) => l.map(([x, y]) => [(x - (b.x0 + b.x1) / 2) * k, (y - (b.y0 + b.y1) / 2) * k]))
      break
    }
    case "text":
      loops = textLoops(o as { text: string }, path, steps)
      break
    case "photo":
      if (!traced) bad(path, "aquí no se puede usar el contorno de una foto.")
      loops = traced!(o, path)
      break
  }
  if (form === "polygon" || form === "star" || loops.length === 1) {
    if (loops[0].length < 3 || Math.abs(area2(clean(loops[0]))) < 1e-14) bad(path, "la silueta no encierra ninguna superficie.")
  }
  // El trazado y el texto ya traen sus agujeros; en las demás se dan aparte
  if (o.holes !== undefined) {
    if (!Array.isArray(o.holes)) bad(`${path}.holes`, "se esperaba una lista de siluetas.", o.holes)
    const outer = nest(loops), cut: P2[][] = []
    o.holes.forEach((h: unknown, i: number) => {
      for (const r of readOutline(h, `${path}.holes[${i}]`, traced)) {
        if (!outer.some((q) => r.outer.every((p) => inside(p, q.outer)))) bad(`${path}.holes[${i}]`, "el agujero se sale de la silueta.")
        cut.push(r.outer)
      }
    })
    // Dos agujeros que se pisan son uno solo
    loops.push(...meltLoops(cut))
  }
  const regions = nest(loops)
  const turn = (number(o.rotate, 0, `${path}.rotate`) * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn)
  if (o.at !== undefined && !isPoint(o.at)) bad(`${path}.at`, "se esperaba [x, y].", o.at)
  if (o.mirror !== undefined && o.mirror !== "x" && o.mirror !== "y") bad(`${path}.mirror`, 'vale "x" o "y".', o.mirror)
  if (!turn && !o.at && !o.mirror) return regions
  const [dx, dy] = (o.at ?? [0, 0]) as P2, kx = o.mirror === "x" ? -1 : 1, ky = o.mirror === "y" ? -1 : 1
  const move = (r: P2[]): P2[] => {
    const q = r.map(([x, y]) => [x * kx * cos - y * ky * sin + dx, x * kx * sin + y * ky * cos + dy] as P2)
    return kx * ky < 0 ? q.reverse() : q
  }
  return regions.map((r) => ({ outer: move(r.outer), holes: r.holes.map(move) }))
}

/** Desplaza un contorno `d` hacia el material (a su izquierda), con las esquinas en inglete. */
export function offsetLoop(r: P2[], d: number): P2[] {
  const n = r.length
  return r.map((p, i) => {
    const a = r[(i + n - 1) % n], b = r[(i + 1) % n]
    const u = hypot2(p[0] - a[0], p[1] - a[1]) || 1, v = hypot2(b[0] - p[0], b[1] - p[1]) || 1
    const n0 = [-(p[1] - a[1]) / u, (p[0] - a[0]) / u], n1 = [-(b[1] - p[1]) / v, (b[0] - p[0]) / v]
    const k = d / Math.max(0.25, 1 + n0[0] * n1[0] + n0[1] * n1[1])
    return [p[0] + (n0[0] + n1[0]) * k, p[1] + (n0[1] + n1[1]) * k]
  })
}

/**
 * Lo que les falta a estos triángulos para tapar bien el contorno: Infinity si se pisan o se dejan algo (con los justos y la misma área, no hay otra); si
 * no, cuántos son una raya sin superficie.
 */
export function flaws(r: Region, tris: readonly number[]): number {
  const pts: P2[] = [...r.outer, ...r.holes.flat()], net = Math.abs(area2(r.outer) + r.holes.reduce((s, h) => s + area2(h), 0))
  if (tris.length !== 3 * (pts.length + 2 * r.holes.length - 2)) return Infinity
  let sum = 0, thin = 0
  for (let i = 0; i < tris.length; i += 3) {
    const a = Math.abs(area2([pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]]]))
    sum += a
    if (a < net * 1e-12) thin++
  }
  return Math.abs(sum - net) <= net * 1e-6 ? thin : Infinity
}

/** Quita los triángulos que son una raya (tres puntos en línea): cada uno reparte su lado largo con el que tiene al otro lado. */
function unflatten(pts: readonly P2[], tris: number[], least: number): number[] {
  const area = (t: number): number => area2([pts[tris[t]], pts[tris[t + 1]], pts[tris[t + 2]]]), at = new Map<number, number>(), n = pts.length
  for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) at.set(tris[t + k] * n + tris[t + ((k + 1) % 3)], t)
  const queue: number[] = []
  for (let t = 0; t < tris.length; t += 3) if (area(t) < least) queue.push(t)
  for (let turns = queue.length * 8; queue.length && turns > 0; turns--) {
    const t = queue.shift()!
    if (area(t) >= least) continue
    let k = 0, far = -1
    for (let j = 0; j < 3; j++) { const p = pts[tris[t + j]], q = pts[tris[t + ((j + 1) % 3)]], l = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (l > far) (far = l), (k = j) }
    const a = tris[t + k], c = tris[t + ((k + 1) % 3)], b = tris[t + ((k + 2) % 3)], o = at.get(c * n + a)
    if (o === undefined) continue
    const d = [0, 1, 2].map((j) => tris[o + j]).find((v) => v !== a && v !== c)!
    tris.splice(t, 3, b, d, c)
    tris.splice(o, 3, d, b, a)
    at.delete(a * n + c)
    at.delete(c * n + a)
    for (const s of [t, o]) for (let j = 0; j < 3; j++) at.set(tris[s + j] * n + tris[s + ((j + 1) % 3)], s)
    for (const s of [t, o]) if (area(s) < least) queue.push(s)
  }
  return tris
}

/**
 * Triangula un contorno con agujeros. Devuelve tríos de índices en la lista [exterior, agujero 0, agujero 1…]. Los grandes los hace la librería, que
 * no se frena con los puntos; los corrientes, el recorte de orejas de aquí. Lo que sale se comprueba, y si no tapa el contorno justo lo intenta el otro.
 */
export function triangulateRegion(r: Region): number[] {
  const loops = [r.outer, ...r.holes], pts = loops.flat(), least = Math.abs(loops.reduce((s, l) => s + area2(l), 0)) * 1e-12
  /** Lo que sale por cada camino, ya sin rayas, y lo que le falta. */
  const tried = (tris: number[] | null): { tris: number[]; bad: number } => {
    if (!tris) return { tris: [], bad: Infinity }
    const bad = flaws(r, tris)
    if (!bad || bad === Infinity) return { tris, bad }
    const next = unflatten(pts, tris.slice(), least)
    return { tris: next, bad: flaws(r, next) }
  }
  const ways = [() => tried(earClip(r)), () => tried(triangulateLoops(loops))], first = (pts.length > 150 ? ways.pop()! : ways.shift()!)()
  if (!first.bad) return first.tris
  const second = ways[0]()
  return second.bad < first.bad || !first.tris.length ? second.tris : first.tris
}

/** Cada agujero se une al exterior por un puente y luego se cortan orejas. */
function earClip(r: Region): number[] {
  const pts: P2[] = [...r.outer, ...r.holes.flat()]
  let loop = r.outer.map((_, i) => i), base = r.outer.length
  const holes = r.holes.map((h) => {
    const ids = h.map((_, i) => base + i)
    base += h.length
    // Se empieza por su punto más a la derecha
    let k = 0
    h.forEach((p, i) => p[0] > h[k][0] && (k = i))
    return [...ids.slice(k), ...ids.slice(0, k)]
  }).sort((a, b) => pts[b[0]][0] - pts[a[0]][0])
  const cross = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const within = (a: P2, b: P2, c: P2, p: P2) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0
  for (const h of holes) {
    const m = pts[h[0]]
    // La arista del contorno que queda justo a su derecha
    let best = -1, bx = Infinity
    for (let i = 0; i < loop.length; i++) {
      const a = pts[loop[i]], b = pts[loop[(i + 1) % loop.length]]
      if (a[1] > m[1] || b[1] < m[1] || a[1] === b[1]) continue
      const x = a[0] + ((m[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])
      if (x >= m[0] - 1e-12 && x < bx) {
        bx = x
        best = a[0] > b[0] ? i : (i + 1) % loop.length
      }
    }
    if (best < 0) continue
    // Si algún vértice entrante estorba, el puente va al que forma menos ángulo con la horizontal
    const q: P2 = [bx, m[1]], c = pts[loop[best]]
    const [t0, t1, t2]: [P2, P2, P2] = cross(m, q, c) > 0 ? [m, q, c] : [m, c, q]
    let angle = Infinity
    for (let i = 0; i < loop.length; i++) {
      const p = pts[loop[i]]
      if (p[0] < m[0] || !within(t0, t1, t2, p)) continue
      const a = pts[loop[(i + loop.length - 1) % loop.length]], b = pts[loop[(i + 1) % loop.length]]
      if (i !== best && cross(a, p, b) > 0) continue
      const s = Math.abs(p[1] - m[1]) / Math.max(1e-12, p[0] - m[0])
      // De las copias de un mismo punto (puentes anteriores), solo vale la que ve el agujero por dentro
      if (cross(a, p, b) > 0 ? cross(a, p, m) < 0 || cross(p, b, m) < 0 : cross(a, p, m) < 0 && cross(p, b, m) < 0) continue
      if (s < angle) {
        angle = s
        best = i
      }
    }
    loop = [...loop.slice(0, best + 1), ...h, h[0], ...loop.slice(best)]
  }
  const out: number[] = [], idx = loop
  let size = 0
  for (const p of pts) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]))
  const eps = size * size * 1e-14
  const same = (a: P2, b: P2) => a[0] === b[0] && a[1] === b[1]
  for (let guard = 0; idx.length > 3 && guard < 200_000; guard++) {
    let ear = -1, spare = -1, wide = eps
    for (let i = 0; i < idx.length; i++) {
      const a = pts[idx[(i + idx.length - 1) % idx.length]], b = pts[idx[i]], c = pts[idx[(i + 1) % idx.length]], turn = cross(a, b, c)
      if (turn <= eps) continue
      if (turn > wide) {
        wide = turn
        spare = i
      }
      let clear = true
      for (const j of idx) {
        const p = pts[j]
        if (same(p, a) || same(p, b) || same(p, c)) continue
        if (within(a, b, c, p)) {
          clear = false
          break
        }
      }
      if (clear) {
        ear = i
        break
      }
    }
    if (ear < 0) ear = spare
    if (ear < 0) break
    out.push(idx[(ear + idx.length - 1) % idx.length], idx[ear], idx[(ear + 1) % idx.length])
    idx.splice(ear, 1)
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2])
  return out
}

/** Reparte un contorno en `n` puntos a la misma distancia, empezando por el que mira a +X, sin perder sus esquinas. */
export function resampleLoop(r: P2[], n: number): P2[] {
  const m = r.length, b = boxOf([r]), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2
  // Dónde corta el contorno a la horizontal que sale del centro hacia la derecha
  let start = 0, f0 = 0, far = -Infinity
  for (let i = 0; i < m; i++) {
    const p = r[i], q = r[(i + 1) % m]
    if ((p[1] <= cy && q[1] > cy) || (p[1] > cy && q[1] <= cy)) {
      const f = (cy - p[1]) / (q[1] - p[1]), x = p[0] + (q[0] - p[0]) * f
      if (x > cx && x > far) {
        far = x
        start = i
        f0 = f
      }
    }
  }
  const first: P2 = [r[start][0] + (r[(start + 1) % m][0] - r[start][0]) * f0, r[start][1] + (r[(start + 1) % m][1] - r[start][1]) * f0]
  const line: P2[] = [first, ...Array.from({ length: m }, (_, i) => r[(start + 1 + i) % m]), first], acc = [0]
  for (let i = 1; i < line.length; i++) acc.push(acc[i - 1] + hypot2(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]))
  const total = acc[acc.length - 1], out: P2[] = []
  for (let i = 0, k = 1; i < n; i++) {
    const d = (total * i) / n
    while (k < line.length - 1 && acc[k] < d) k++
    const f = (d - acc[k - 1]) / (acc[k] - acc[k - 1] || 1)
    out.push([line[k - 1][0] + (line[k][0] - line[k - 1][0]) * f, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * f])
  }
  // Las esquinas vivas no se redondean: el punto más cercano se lleva justo a ellas
  for (let i = 1; i + 1 < line.length; i++) {
    const a = line[i - 1], p = line[i], q = line[i + 1]
    const turn = Math.abs(Math.atan2((p[0] - a[0]) * (q[1] - p[1]) - (p[1] - a[1]) * (q[0] - p[0]), (p[0] - a[0]) * (q[0] - p[0]) + (p[1] - a[1]) * (q[1] - p[1])))
    if (turn > 0.45) out[Math.round((acc[i] / total) * n) % n] = [p[0], p[1]]
  }
  return out
}

/**
 * Reparte `r` en tantos puntos como `ring`, empezando por donde mejor casan las dos siluetas (centradas y al mismo tamaño):
 * así la piel entre dos secciones distintas no sale torcida.
 */
export function matchLoop(ring: P2[], r: P2[]): P2[] {
  const n = ring.length, fine = 4, M = n * fine, dense = resampleLoop(r, M)
  const unit = (l: P2[]) => { const b = boxOf([l]), k = 2 / (Math.max(b.x1 - b.x0, b.y1 - b.y0) || 1); return l.map(([x, y]): P2 => [(x - (b.x0 + b.x1) / 2) * k, (y - (b.y0 + b.y1) / 2) * k]) }
  const A = unit(ring), B = unit(dense)
  const apart = (s: number) => A.reduce((sum, [x, y], j) => { const q = B[(s + j * fine) % M]; return sum + (x - q[0]) ** 2 + (y - q[1]) ** 2 }, 0) / n
  // Si ya casaban, se queda el comienzo de siempre, que da las caras más regulares
  let shift = 0, best = apart(0) - 0.02
  for (let s = 1; s < M; s++) { const c = apart(s); if (c < best) (best = c), (shift = s) }
  return shift ? cornered(dense, A.map((_, j) => (shift + j * fine) % M)) : resampleLoop(r, n)
}

/** Los puntos `at` de `dense`, con el más cercano a cada esquina viva puesto justo en ella. */
function cornered(dense: P2[], at: number[]): P2[] {
  const M = dense.length, out = at.map((k) => dense[k]), taken = new Set<number>()
  for (let k = 0; k < M; k++) {
    const a = dense[(k + M - 1) % M], p = dense[k], q = dense[(k + 1) % M], u = [p[0] - a[0], p[1] - a[1]], v = [q[0] - p[0], q[1] - p[1]]
    if (Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) <= 0.45) continue
    let near = -1, gap = Infinity
    for (let j = 0; j < at.length; j++) { const d = Math.abs(at[j] - k), g = Math.min(d, M - d); if (g < gap && !taken.has(j)) (gap = g), (near = j) }
    if (near >= 0) (out[near] = p), taken.add(near)
  }
  return out
}
