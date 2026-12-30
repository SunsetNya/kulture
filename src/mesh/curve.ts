// Curvas con nombre: unos puntos y cómo se pasa por ellos (rectas, esquinas en arco o curva suave). Aquí se resuelven en una
// ruta con sus direcciones exactas y se recorren por longitud:
//   const w = walkCurve(def, matriz); w.length; w.at(1.5)   → { p, dir, up, right } a metro y medio del principio
// El marco no se retuerce: si la curva no se pone de pie, «arriba» sigue siendo arriba; si lo hace (un bucle), gira lo mínimo.
// De aquí salen las copias en fila, lo que se dobla por una curva y cualquier cosa que tenga que seguir un camino.

import { type Mat4, type Vec3, DEG, m4, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { type PathTrace, roundPath, smoothPath, turnAbout } from "./shapes.ts"

export type CurveDef = {
  readonly points: readonly Vec3[]
  readonly closed: boolean
  /** Radio de sus esquinas; sin él, vivas. */
  readonly bend?: number
  /** Curva suave por los puntos: en cuántos tramos se parte cada hueco. */
  readonly curve?: number
  /** Hacia dónde queda «arriba» de lo que la siga (por defecto, su Z): una dirección, o una por punto (la superficie de la que salió). */
  readonly up?: Vec3 | readonly Vec3[]
  /** Peralte: grados que se inclina hacia la derecha de quien avanza, para toda o uno por punto. */
  readonly tilt?: number | readonly number[]
}

export type Route = {
  readonly points: readonly Vec3[]
  readonly closed: boolean
  /** Con qué dirección se llega a cada punto y con cuál se sale: solo son distintas en una esquina viva. */
  readonly into: readonly Vec3[]
  readonly from: readonly Vec3[]
  /** Qué punto de la ruta es cada punto de la curva (con decimales, en medio de su arco). */
  readonly marks: readonly number[]
  readonly up?: Vec3 | readonly Vec3[]
  readonly tilt?: number | readonly number[]
  readonly smooth: boolean
}

/** Un punto del recorrido: dónde, hacia dónde se avanza, y arriba y la derecha de quien avanza. */
export type Step = { p: Vec3; dir: Vec3; up: Vec3; right: Vec3 }

export type Walk = {
  readonly length: number
  readonly closed: boolean
  readonly route: Route
  /** A qué longitud queda cada punto de la ruta, y cada punto con el que se definió la curva. */
  readonly along: readonly number[]
  readonly marks: readonly number[]
  /** Las esquinas vivas: a qué longitud están y el plano (su normal) por el que se cortan a inglete. */
  readonly corners: readonly { s: number; cut: Vec3 }[]
  /** Una cerrada da vueltas; de una abierta se sale recto por sus extremos. En una esquina viva, la dirección es la de en medio. */
  at(s: number): Step
  /** Lo mismo como matriz: X hacia delante, Y a la izquierda, Z arriba. */
  frame(s: number): Mat4
}

const MAX_POINTS = 200_000

/** Comprueba una curva. `what` es cómo se llama su lista de puntos en la operación. */
export function checkCurve(def: CurveDef, what = "points"): CurveDef {
  const { points: P, closed } = def, m = P.length
  if (closed && m < 3) throw new KultureError("bad_params", "Un camino cerrado necesita al menos 3 puntos.", { path: what })
  if (m < 2) throw new KultureError("bad_params", "Un camino necesita al menos 2 puntos.", { path: what })
  if (def.bend && def.curve) throw new KultureError("bad_params", "Usa `bend` (esquinas en arco) o `curve` (curva por los puntos), no los dos.", { path: "bend" })
  for (let i = closed ? 0 : 1; i < m; i++) {
    const j = (i + m - 1) % m
    if (v3.dist(P[i], P[j]) < 1e-9) throw new KultureError("bad_params", `Los puntos ${j} y ${i} del camino son el mismo.`, { path: `${what}[${i}]`, hint: closed ? "Un camino cerrado no repite el primer punto al final." : undefined })
  }
  if (m * (def.curve || 1) > MAX_POINTS) throw new KultureError("too_heavy", `Esa curva tendría ${m * def.curve!} puntos.`, { hint: "Baja `curve` o quita puntos." })
  for (const [k, v] of [["up", isList(def.up) ? def.up : null], ["tilt", Array.isArray(def.tilt) ? def.tilt : null]] as const)
    if (v && v.length !== m) throw new KultureError("bad_params", `\`${k}\` es uno para toda la curva o uno por punto: hay ${m} puntos y llegaron ${v.length}.`, { path: k })
  return def
}

const isList = (up: CurveDef["up"]): up is readonly Vec3[] => !!up && Array.isArray(up[0])

const routes = new WeakMap<CurveDef, Route>()
/** Por dónde pasa una curva, con la dirección exacta en cada punto. */
export function routeOf(def: CurveDef): Route {
  let r = routes.get(def)
  if (r) return r
  const { closed } = def, pts = def.points as Vec3[], trace: PathTrace = { dirs: [], marks: [] }
  const points = def.curve ? smoothPath(pts, def.curve, closed, trace) : def.bend ? roundPath(pts, def.bend, closed, 8, trace) : pts
  const n = points.length, segs = closed ? n : n - 1, chord = Array.from({ length: segs }, (_, i) => v3.norm(v3.sub(points[(i + 1) % n], points[i])))
  const into = points.map((_, i) => trace.dirs[i] ?? chord[closed ? (i + segs - 1) % segs : Math.max(0, i - 1)])
  const from = points.map((_, i) => trace.dirs[i] ?? chord[Math.min(i, segs - 1)])
  r = { points, closed, into, from, marks: trace.marks.length ? trace.marks : pts.map((_, i) => i), up: def.up, tilt: def.tilt, smooth: !!def.curve }
  routes.set(def, r)
  return r
}

const each = <T>(v: T | readonly T[], many: boolean, f: (x: T) => T): T | readonly T[] => (many ? (v as readonly T[]).map(f) : f(v as T))

/** Una ruta vista desde otro espacio. */
export function placeRoute(r: Route, M: Mat4): Route {
  const turn = (d: Vec3) => v3.norm(m4.dir(M, d)), N = m4.normalMatrix(M), mirrored = m4.det3(M) < 0
  return {
    ...r, points: r.points.map((p) => m4.point(M, p)), into: r.into.map(turn), from: r.from.map(turn),
    // Sin «arriba» propio es su Z, que en el otro espacio puede apuntar a otro lado
    up: each(r.up ?? ([0, 0, 1] as Vec3), isList(r.up), (u) => v3.norm(m4.dir(N, u))) as Route["up"],
    ...(r.tilt !== undefined && mirrored ? { tilt: each(r.tilt, Array.isArray(r.tilt), (a) => -a) } : {}),
  }
}

/** La misma curva con una matriz metida en sus puntos. */
export function bakeCurve(def: CurveDef, M: Mat4): CurveDef {
  const r = placeRoute({ points: def.points, closed: def.closed, into: [], from: [], marks: [], up: def.up, tilt: def.tilt, smooth: false }, M)
  const { up: _u, tilt: _t, ...rest } = def, up = r.up as Vec3 | readonly Vec3[], plain = !isList(up) && v3.dist(up as Vec3, [0, 0, 1]) < 1e-9
  return { ...rest, points: r.points, ...(def.bend ? { bend: def.bend * Math.cbrt(Math.abs(m4.det3(M))) } : {}), ...(plain ? {} : { up }), ...(r.tilt !== undefined ? { tilt: r.tilt } : {}) }
}

/** Lo que mira hacia `ref` sin dejar de ser perpendicular a `d`. */
const facing = (d: Vec3, ref: Vec3): Vec3 => v3.norm(v3.sub(ref, v3.scale(d, v3.dot(ref, d))))
/** Lleva `v`, perpendicular a `a`, a ser perpendicular a `b` con el menor giro que lo consigue. */
const carry = (v: Vec3, a: Vec3, b: Vec3): Vec3 => {
  const axis = v3.cross(a, b), s = v3.len(axis)
  return s < 1e-12 ? v : facing(b, turnAbout(v, v3.scale(axis, 1 / s), Math.atan2(s, v3.dot(a, b))))
}
/** Radianes de `a` a `b` alrededor de `d`, las dos perpendiculares a él. */
const angleAround = (d: Vec3, a: Vec3, b: Vec3): number => Math.atan2(v3.dot(v3.cross(a, b), d), v3.dot(a, b))

/**
 * Reparte unos valores puestos en `xs` por todo un recorrido: sin pasarse de ellos y, con `smooth`, sin quiebros. En uno cerrado,
 * `around` es lo que mide la vuelta y `turn` lo que vale un giro entero (los ángulos se cierran por el lado corto).
 */
export function between(xs: readonly number[], ys: readonly number[], smooth: boolean, around = 0, turn = 0): (x: number) => number {
  let X = [...xs], Y = [...ys]
  const m = X.length
  if (around) {
    const lap = turn * Math.round((Y[m - 1] - Y[0]) / (turn || 1))
    X = [X[m - 1] - around, ...X, X[0] + around, X[1 % m] + around]
    Y = [Y[m - 1] - lap, ...Y, Y[0] + lap, Y[1 % m] + lap]
  }
  const n = X.length, d = Array.from({ length: n - 1 }, (_, i) => (Y[i + 1] - Y[i]) / Math.max(1e-12, X[i + 1] - X[i]))
  const slope = X.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])))
  return (x) => {
    let i = 0
    while (i < n - 2 && x >= X[i + 1]) i++
    const h = Math.max(1e-12, X[i + 1] - X[i]), t = Math.min(1, Math.max(0, (x - X[i]) / h))
    if (!smooth) return Y[i] + (Y[i + 1] - Y[i]) * t
    const t2 = t * t, t3 = t2 * t
    return Y[i] * (2 * t3 - 3 * t2 + 1) + slope[i] * h * (t3 - 2 * t2 + t) + Y[i + 1] * (3 * t2 - 2 * t3) + slope[i + 1] * h * (t3 - t2)
  }
}

const GAUSS = [[0.5, 64 / 225], ...[1, -1].flatMap((k) => [[0.5 + k * 0.2692346550528415, 0.2393143352496832], [0.5 + k * 0.4530899229693320, 0.1184634425280945]])]

/** Una ruta, lista para recorrerla por longitud. */
export function walk(route: Route): Walk {
  const { points: P, closed, into, from } = route, n = P.length, segs = closed ? n : n - 1
  const next = (i: number) => (i + 1) % n
  /** Entre dos puntos, la curva que sale y llega con sus direcciones: su sitio y su derivada en `f` (0 a 1), si mide `l`. */
  const bow = (i: number, l: number, f: number, slope: boolean): Vec3 => {
    const a = P[i], b = P[next(i)], ta = from[i], tb = into[next(i)], f2 = f * f, f3 = f2 * f
    const [A, B, C, D] = slope ? [6 * f2 - 6 * f, (3 * f2 - 4 * f + 1) * l, 6 * f - 6 * f2, (3 * f2 - 2 * f) * l] : [2 * f3 - 3 * f2 + 1, (f3 - 2 * f2 + f) * l, 3 * f2 - 2 * f3, (f3 - f2) * l]
    return [A * a[0] + B * ta[0] + C * b[0] + D * tb[0], A * a[1] + B * ta[1] + C * b[1] + D * tb[1], A * a[2] + B * ta[2] + C * b[2] + D * tb[2]]
  }
  const along = [0], straight: boolean[] = [], chord: Vec3[] = []
  for (let i = 0; i < segs; i++) {
    const c = v3.sub(P[next(i)], P[i]), l = v3.len(c), d = v3.norm(c)
    chord.push(d)
    const a = Math.atan2(v3.len(v3.cross(from[i], d)), v3.dot(from[i], d)), b = Math.atan2(v3.len(v3.cross(d, into[next(i)])), v3.dot(d, into[next(i)])), turn = Math.atan2(v3.len(v3.cross(from[i], into[next(i)])), v3.dot(from[i], into[next(i)]))
    straight.push(a < 1e-7 && b < 1e-7)
    let len = l
    // Un arco de círculo mide lo que dice su fórmula; lo demás se suma por el camino
    if (!straight[i]) {
      len = l * (a + b < 1e-4 ? 1 : (a + b) / 2 / Math.sin(Math.min(3, a + b) / 2))
      if (Math.abs(a - b) > 1e-6 || Math.abs(turn - a - b) > 1e-6) for (let k = 0; k < 3; k++) len = GAUSS.reduce((sum, [f, w]) => sum + w * v3.len(bow(i, len, f, true)), 0)
    }
    along.push(along[i] + len)
  }
  const length = along[segs], marks = route.marks.map((k) => {
    const i = Math.min(segs, Math.floor(k))
    return i === segs ? length : along[i] + (along[i + 1] - along[i]) * (k - i)
  })
  const corner = P.map((_, i) => (closed || (i > 0 && i < n - 1)) && v3.dist(into[i], from[i]) > 2e-4)
  const middle = (i: number): Vec3 => {
    const d = v3.add(into[i], from[i])
    return v3.len(d) > 1e-6 ? v3.norm(d) : from[i]
  }

  // «Arriba» al salir de cada punto. Con uno por punto se parte del marco que menos gira, y se mide cuánto falta en cada uno
  const list = isList(route.up) ? route.up : null, up = v3.norm((list ? undefined : (route.up as Vec3)) ?? [0, 0, 1])
  const upright = !list && chord.every((d) => Math.abs(v3.dot(d, up)) < 0.95), rise: Vec3[] = []
  let miss = 0
  if (!upright) {
    const d0 = from[0]
    rise.push(facing(d0, Math.abs(v3.dot(d0, up)) < 0.95 ? up : Math.abs(d0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
    for (let i = 0; i < segs; i++) rise.push(carry(carry(rise[i], from[i], into[next(i)]), into[next(i)], from[next(i)]))
    // Lo que falta para cerrar se reparte por todo el recorrido
    if (closed) miss = angleAround(d0, rise[segs], rise[0])
  }

  /** En qué tramo cae `s` (de 0 a la longitud) y en qué parte de él. */
  const find = (s: number): [number, number] => {
    let lo = 0, hi = segs - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (along[mid] <= s) lo = mid
      else hi = mid - 1
    }
    const l = along[lo + 1] - along[lo]
    return [lo, l > 0 ? Math.min(1, (s - along[lo]) / l) : 0]
  }
  const place = (s: number): { p: Vec3; dir: Vec3; up: Vec3 } => {
    const [i, f] = find(s), l = along[i + 1] - along[i], close = 1e-9 * (length + l)
    let p: Vec3, dir: Vec3
    if (s - along[i] <= close && corner[i]) [p, dir] = [P[i], middle(i)]
    else if (along[i + 1] - s <= close && corner[next(i)]) [p, dir] = [P[next(i)], middle(next(i))]
    else if (straight[i]) [p, dir] = [v3.lerp(P[i], P[next(i)], f), from[i]]
    else [p, dir] = [bow(i, l, f, false), v3.norm(bow(i, l, f, true))]
    if (upright) return { p, dir, up: facing(dir, up) }
    const rolled = carry(rise[i], from[i], dir)
    return { p, dir, up: miss ? turnAbout(rolled, dir, (miss * s) / length) : rolled }
  }

  const { tilt } = route, lap = closed ? length : 0
  let bank: ((s: number) => number) | null = null
  if (list) {
    const turns: number[] = []
    marks.forEach((s, k) => {
      const at = place(s), want = facing(at.dir, list[k]), last = turns.at(-1) ?? 0
      const a = v3.len(want) < 1e-6 ? last : angleAround(at.dir, at.up, want)
      turns.push(a + 2 * Math.PI * Math.round((last - a) / (2 * Math.PI)))
    })
    bank = between(marks, turns, route.smooth, lap, 2 * Math.PI)
  }
  if (tilt) {
    const before = bank, more = Array.isArray(tilt) ? between(marks, tilt.map((a) => a * DEG), route.smooth, lap) : () => (tilt as number) * DEG
    bank = before ? (s) => before(s) + more(s) : more
  }

  const at = (s: number): Step => {
    const inside = closed ? ((s % length) + length) % length : Math.min(length, Math.max(0, s)), { p, dir, up: u } = place(inside)
    const top = bank ? turnAbout(u, dir, bank(inside)) : u
    return { p: inside === s || closed ? p : v3.add(p, v3.scale(dir, s - inside)), dir, up: top, right: v3.cross(dir, top) }
  }
  return {
    length, closed, route, along, marks,
    corners: P.flatMap((_, i) => (corner[i] ? [{ s: along[i], cut: middle(i) }] : [])),
    at,
    frame(s) {
      const { p, dir, up: u, right: r } = at(s)
      return [dir[0], dir[1], dir[2], 0, -r[0], -r[1], -r[2], 0, u[0], u[1], u[2], 0, p[0], p[1], p[2], 1]
    },
  }
}

/** Una curva, lista para recorrerla por longitud. `matrix` la lleva al espacio en el que se quiere medir (su matriz del mundo: en metros del mundo). */
export const walkCurve = (def: CurveDef, matrix?: Mat4): Walk => walk(matrix ? placeRoute(routeOf(def), matrix) : routeOf(def))

/** El «arriba» de cada tramo de la ruta, para barrer un perfil con el mismo marco con el que se reparte lo demás. */
export const upsOf = (w: Walk): Vec3[] => w.along.slice(1).map((s, i) => w.at((w.along[i] + s) / 2).up)
