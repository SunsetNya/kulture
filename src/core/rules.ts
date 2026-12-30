// Reglas: lo que hace una cosa por otra mientras dure. Copiarle el sitio, no alejarse de ella, no hundirse, mirarla, estirarse hasta ella, ir por una
// curva, pegarse a una superficie, no salirse de un plano. Van en orden, después de lo que se mueva por su cuenta, y cada una manda lo que diga
// `influence`. Aquí solo están las cuentas, sobre un sitio del mundo; quién es quién en cada instante lo dice time.ts. Valen igual para un objeto que
// para un hueso.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import type { Walk } from "../mesh/curve.ts"
import type { Probe } from "../query/probe.ts"
import { type Quat, qaxis, qbetween, qconj, qeuler, qfromAxes, qmul, qnorm, qrot, qslerp } from "../rig/rig.ts"
import type { Spot } from "./motion.ts"

/** Un número, o la cuenta que lo da (formula.ts). */
export type Num = number | string
type Range = readonly [number | null, number | null]
/** Lo que se copia, entre qué se queda. */
export type What = "position" | "rotation" | "scale"
type Shared = {
  /** Con él se cambia, se quita y se anima (`set: { "sigue.influence": 0 }`). */
  readonly name: string
  /** De 0 (nada) a 1 (entera). */
  readonly influence?: Num
  /** De qué segundo a cuál manda, y cuánto tarda en entrar y en irse. */
  readonly start?: number
  readonly end?: number
  readonly fade?: number
  /** De un esqueleto: es cosa de este hueso. */
  readonly bone?: string
}
export type Rule = Shared & (
  /** Le copia el sitio, el giro o el tamaño. `rel`: dónde estaba el otro al empezar, si guarda la distancia: entonces no se le pone encima, se le mueve lo mismo que él. */
  | { readonly type: "copy"; readonly of: readonly { readonly spot: Spot; readonly weight: number; readonly rel?: Mat4 }[]; readonly what: readonly What[]; readonly axes?: readonly (0 | 1 | 2)[]; readonly offset?: Vec3; readonly flip?: true; readonly lag?: Num }
  /** No se acerca más de `min` ni se aleja más de `max`. */
  | { readonly type: "distance"; readonly to: Spot; readonly min?: Num; readonly max?: Num }
  /** No se sale de ahí: en metros del mundo (o de su padre), grados y veces. */
  | { readonly type: "limit"; readonly position?: readonly Range[]; readonly rotation?: readonly Range[]; readonly scale?: readonly Range[]; readonly local?: true }
  /** Se queda en un plano, o solo por encima de él. `foot`: es su punto más bajo el que no lo cruza. */
  | { readonly type: "plane"; readonly at: Spot; readonly normal: Vec3; readonly above?: true; readonly foot?: true; readonly gap?: Num }
  /** Mira a algo. `about`: solo girando sobre un eje suyo; `up`: de pie, sin tumbarse. */
  | { readonly type: "aim"; readonly at: Spot; readonly front: Vec3; readonly about?: Vec3; readonly up?: true; readonly lag?: Num }
  /** Va de un punto a otro: gira y se estira. `near` y `far`: qué puntos suyos van a cada lado. */
  | { readonly type: "stretch"; readonly from?: Spot; readonly to: Spot; readonly near: Vec3; readonly far: Vec3; readonly volume: number }
  /** Va por una curva: en qué parte (de 0 a 1) o, sin decirlo, en la que le pille más cerca. */
  | { readonly type: "path"; readonly along: string; readonly at?: Num; readonly turn?: true; readonly front: Vec3; readonly offset?: Vec3; readonly chain?: number; readonly fit?: true }
  /** Pegado a la superficie de una malla. `way`: hacia dónde la busca; sin él, el punto más cercano. */
  | { readonly type: "surface"; readonly on: string; readonly gap?: Num; readonly turn?: Vec3; readonly way?: Vec3; readonly foot?: true }
)
export type RuleType = Rule["type"]
export const RULES: readonly RuleType[] = ["copy", "distance", "limit", "plane", "aim", "stretch", "path", "surface"]

/** Lo que una regla pregunta. `lag`: hace cuántos segundos. */
export type Ways = {
  spot(s: Spot, lag?: number): Vec3 | null
  frame(on: string, bone?: string, lag?: number): Mat4 | null
  curve(id: string): Walk | null
  skin(id: string): Probe | null
  number(v: Num | undefined, usual: number): number
  /** Lo más lejos que llega su cuerpo en una dirección, con él así puesto. */
  reach(s: Seat, way: Vec3): number
}
/** Dónde está algo en el mundo. */
export type Seat = { p: Vec3; q: Quat; s: Vec3 }

const dirs = (w: Mat4): [Vec3, Vec3, Vec3] => [[w[0], w[1], w[2]], [w[4], w[5], w[6]], [w[8], w[9], w[10]]]
/** El giro de una matriz, sin su tamaño ni su reflejo. */
export function turnOf(w: Mat4): Quat {
  const [x, y] = dirs(w).map(v3.norm), z = v3.norm(v3.cross(x, y))
  return qnorm(qfromAxes(x, v3.cross(z, x), z))
}
export const seatOf = (w: Mat4): Seat => ({ p: [w[12], w[13], w[14]], q: turnOf(w), s: dirs(w).map(v3.len) as Vec3 })
const quatEuler = (q: Quat): Vec3 => m4.toEuler([...qrot(q, [1, 0, 0]), 0, ...qrot(q, [0, 1, 0]), 0, ...qrot(q, [0, 0, 1]), 0, 0, 0, 0, 1])
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const clamp = (v: number, [lo, hi]: Range): number => (lo !== null && v < lo ? lo : hi !== null && v > hi ? hi : v)
/** La vuelta que está más cerca de otro ángulo. */
const beside = (a: number, near: number): number => a + 360 * Math.round((near - a) / 360)

/** Cuánto manda una regla en un instante, por sus segundos. */
export function weightAt(r: Rule, t: number): number {
  const { start = 0, end, fade = 0 } = r
  if (t < start || (end !== undefined && t > end + fade)) return 0
  return (fade > 0 && start > 0 ? smooth((t - start) / fade) : 1) * (end !== undefined && t > end ? (fade > 0 ? 1 - smooth((t - end) / fade) : 0) : 1)
}

/** Cómo queda algo con una regla del todo puesta. null si le falta aquello de lo que depende. */
function ruled(r: Rule, was: Seat, ways: Ways): Seat | null {
  switch (r.type) {
    case "copy": {
      // Solo se saca lo que copia: con mil cosas atadas a otra, el giro que nadie mira era la mitad del rato
      const lag = ways.number(r.lag, 0), moves = r.what.includes("position"), turns = r.what.includes("rotation"), sizes = r.what.includes("scale"), all = r.of.flatMap((o) => { const own = Array.isArray(o.spot) ? m4.translation(o.spot as Vec3) : ways.frame((o.spot as { on: string }).on, (o.spot as { bone?: string }).bone, lag), at = ways.spot(o.spot, lag); return own && at && o.weight > 0 ? [{ own, at, w: o.weight, rel: o.rel }] : [] })
      if (!all.length) return null
      const total = all.reduce((n, x) => n + x.w, 0), rides = turns && moves
      let p: Vec3 = [0, 0, 0], q: Quat | null = null, s: Vec3 = [0, 0, 0], so = 0
      for (const { own, at, w, rel } of all) {
        // Guardando la distancia, lo que el otro se ha movido desde que empezó se lo mueve a él, encima de lo suyo; si le copia también el giro, va con él como pegado
        const at1 = !rel ? at : rides ? m4.point(m4.mul(own, m4.invert(rel)), was.p) : v3.add(was.p, v3.sub([own[12], own[13], own[14]], [rel[12], rel[13], rel[14]])), turn = !turns ? was.q : !rel ? turnOf(own) : qnorm(qmul(qmul(turnOf(own), qconj(turnOf(rel))), was.q)), size = sizes ? dirs(own).map(v3.len) : was.s, grown = !rel || !sizes ? size : size.map((k, i) => (was.s[i] * k) / (v3.len(dirs(rel)[i]) || 1))
        p = v3.add(p, v3.scale(at1, w / total))
        so += w
        q = q ? qslerp(q, turn, w / so) : turn
        s = v3.add(s, v3.scale(grown as Vec3, w / total))
      }
      const out: Seat = { p: was.p, q: was.q, s: was.s }, on = (k: 0 | 1 | 2): boolean => !r.axes || r.axes.includes(k)
      if (moves) out.p = was.p.map((v, k) => (on(k as 0) ? (r.flip ? -p[k] : p[k]) + (r.offset?.[k] ?? 0) : v)) as Vec3
      if (turns) {
        const turned = r.flip ? qconj(q!) : q!
        if (!r.axes) out.q = turned
        // Un eje solo: lo que gira el otro sobre él, y lo demás como estaba
        else { const a = quatEuler(was.q), b = quatEuler(turned); out.q = qeuler(a.map((v, k) => (on(k as 0) ? b[k] : v)) as Vec3) }
      }
      if (sizes) out.s = was.s.map((v, k) => (on(k as 0) ? s[k] : v)) as Vec3
      return out
    }
    case "distance": {
      const to = ways.spot(r.to)
      if (!to) return null
      const d = v3.sub(was.p, to), far = v3.len(d), want = Math.max(r.min === undefined ? 0 : ways.number(r.min, 0), Math.min(far, r.max === undefined ? Infinity : ways.number(r.max, Infinity)))
      return want === far ? was : { ...was, p: v3.add(to, v3.scale(far > 1e-9 ? v3.scale(d, 1 / far) : [0, 0, 1], want)) }
    }
    case "limit":
      return {
        p: r.position ? (was.p.map((v, k) => clamp(v, r.position![k])) as Vec3) : was.p,
        q: r.rotation ? qeuler(quatEuler(was.q).map((v, k) => { const [lo, hi] = r.rotation![k], mid = lo !== null && hi !== null ? (lo + hi) / 2 : (lo ?? hi ?? v); return clamp(beside(v, mid), r.rotation![k]) }) as Vec3) : was.q,
        s: r.scale ? (was.s.map((v, k) => clamp(v, r.scale![k])) as Vec3) : was.s,
      }
    case "plane": {
      const at = ways.spot(r.at), F = Array.isArray(r.at) ? null : ways.frame((r.at as { on: string }).on, (r.at as { bone?: string }).bone)
      if (!at) return null
      const n = v3.norm(F ? m4.dir(m4.normalMatrix(F), r.normal) : r.normal), off = v3.dot(n, v3.sub(was.p, at)) - ways.number(r.gap, 0) - (r.foot ? ways.reach(was, v3.neg(n)) : 0)
      return r.above && off >= 0 ? was : { ...was, p: v3.sub(was.p, v3.scale(n, off)) }
    }
    case "aim": {
      const at = ways.spot(r.at, ways.number(r.lag, 0))
      if (!at) return null
      const d = v3.sub(at, was.p)
      return v3.len(d) < 1e-9 ? was : { ...was, q: facing(was.q, r.front, d, r.about, r.up) }
    }
    case "stretch": {
      const to = ways.spot(r.to), from = r.from ? ways.spot(r.from) : v3.add(was.p, qrot(was.q, v3.mul(was.s, r.near)))
      if (!to || !from) return null
      const body = v3.sub(r.far, r.near), axis = [0, 1, 2].reduce((a, k) => (Math.abs(body[k]) > Math.abs(body[a]) ? k : a), 0), long = Math.abs(body[axis]), d = v3.sub(to, from), far = v3.len(d)
      if (long < 1e-12 || far < 1e-9) return was
      // Al estirarse adelgaza, si conserva lo que ocupa
      const k = far / (long * was.s[axis]), thin = k ** (-r.volume / 2), s = was.s.map((v, i) => (i === axis ? v * k : v * thin)) as Vec3, front: Vec3 = [0, 0, 0]
      front[axis] = Math.sign(body[axis])
      const q = facing(was.q, front, d)
      return { p: v3.sub(from, qrot(q, v3.mul(s, r.near))), q, s }
    }
    case "path": {
      const w = ways.curve(r.along)
      if (!w) return null
      const s = r.at === undefined ? nearestOn(w, was.p) : ways.number(r.at, 0) * w.length, x = w.at(s), [a, l, u] = r.offset ?? [0, 0, 0], left = v3.neg(x.right)
      return { ...was, p: v3.add(x.p, v3.add(v3.add(v3.scale(x.dir, a), v3.scale(left, l)), v3.scale(x.up, u))), q: r.turn ? qmul(basis(x.dir, x.up), qconj(basis(r.front, [0, 0, 1]))) : was.q }
    }
    case "surface": {
      const skin = ways.skin(r.on)
      if (!skin) return null
      const hit = r.way ? skin.cast(was.p, r.way) ?? skin.cast(was.p, v3.neg(r.way)) : skin.nearest(was.p)
      if (!hit) return null
      const n = v3.norm(hit.normal), q = r.turn ? facing(was.q, r.turn, n) : was.q
      return { ...was, q, p: v3.add(hit.point, v3.scale(n, ways.number(r.gap, 0) + (r.foot ? ways.reach({ ...was, q }, v3.neg(n)) : 0))) }
    }
  }
}

/** Un giro cuyo Y va hacia `d` y cuyo Z, lo más cerca que pueda de `high`. */
function basis(d: Vec3, high: Vec3): Quat {
  const y = v3.norm(d), x0 = v3.cross(y, high), x = v3.norm(v3.len(x0) > 1e-6 ? x0 : v3.cross(y, Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
  return qnorm(qfromAxes(x, y, v3.cross(x, y)))
}
/** El giro que lleva `front` (suyo) a mirar hacia `d`: por el camino corto, solo sobre un eje suyo o quedándose de pie. */
export function facing(q: Quat, front: Vec3, d: Vec3, about?: Vec3, up?: boolean): Quat {
  if (about) {
    const a = v3.norm(qrot(q, about)), flat = (v: Vec3): Vec3 => v3.sub(v, v3.scale(a, v3.dot(a, v))), f = flat(qrot(q, front)), g = flat(d)
    if (v3.len(f) < 1e-9 || v3.len(g) < 1e-9) return q
    return qnorm(qmul(qaxis(a, (Math.atan2(v3.dot(a, v3.cross(f, g)), v3.dot(f, g)) * 180) / Math.PI), q))
  }
  if (up) return qnorm(qmul(basis(d, [0, 0, 1]), qconj(basis(front, Math.abs(front[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1]))))
  return qnorm(qmul(qbetween(v3.norm(qrot(q, front)), v3.norm(d)), q))
}
/** A cuántos metros de una curva queda más cerca un punto. */
function nearestOn(w: Walk, p: Vec3): number {
  let best = 0, least = Infinity
  const N = Math.min(400, Math.max(24, w.route.points.length * 2)), far = (s: number): number => v3.dist(w.at(s).p, p)
  for (let i = 0; i <= N; i++) { const s = (i / N) * w.length, d = far(s); if (d < least) (least = d), (best = s) }
  let lo = Math.max(0, best - w.length / N), hi = Math.min(w.length, best + w.length / N)
  for (let n = 0; n < 40; n++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; far(a) < far(b) ? (hi = b) : (lo = a) }
  return (lo + hi) / 2
}

/** Un sitio con una regla puesta lo que mande en ese instante; el mismo si no hace nada. `k`: sus segundos por su influencia. */
export function obey(r: Rule, was: Seat, k: number, ways: Ways): Seat {
  if (!(k > 0)) return was
  const to = ruled(r, was, ways)
  if (!to || to === was) return was
  return k >= 1 ? to : { p: to.p === was.p ? was.p : v3.lerp(was.p, to.p, k), q: to.q === was.q ? was.q : qslerp(was.q, to.q, k), s: to.s === was.s ? was.s : v3.lerp(was.s, to.s, k) }
}

/** Los sitios de los que depende una regla. */
export function spotsOf(r: Rule): Spot[] {
  switch (r.type) {
    case "copy": return r.of.map((o) => o.spot)
    case "distance": return [r.to]
    case "plane": case "aim": return [r.at]
    case "stretch": return r.from ? [r.from, r.to] : [r.to]
    default: return []
  }
}
/** Los objetos de los que depende, de la manera que sea. */
export const ruleRefs = (r: Rule): string[] => [...spotsOf(r).flatMap((s) => (Array.isArray(s) ? [] : [(s as { on: string }).on])), ...(r.type === "path" ? [r.along] : r.type === "surface" ? [r.on] : [])]
/** Las cuentas que lleva. */
export const ruleTexts = (r: Rule): string[] => Object.values(r).filter((v, i) => typeof v === "string" && ["influence", "lag", "min", "max", "gap", "at"].includes(Object.keys(r)[i])) as string[]
/** La misma con otros nombres de objetos, y sus cuentas pasadas por `text`. */
export function remapRule(r: Rule, to: (id: string) => string, text: (t: string) => string): Rule {
  const spot = (s: Spot): Spot => (Array.isArray(s) ? s : { ...(s as { on: string; at: Vec3 }), on: to((s as { on: string }).on) }), out: Record<string, unknown> = { ...r }
  if (r.type === "copy") out.of = r.of.map((o) => ({ ...o, spot: spot(o.spot) }))
  if (r.type === "distance") out.to = spot(r.to)
  if (r.type === "plane" || r.type === "aim") out.at = spot(r.at)
  if (r.type === "stretch") { out.to = spot(r.to); if (r.from) out.from = spot(r.from) }
  if (r.type === "path") out.along = to(r.along)
  if (r.type === "surface") out.on = to(r.on)
  for (const k of ["influence", "lag", "min", "max", "gap", ...(r.type === "path" ? ["at"] : [])]) if (typeof out[k] === "string") out[k] = text(out[k] as string)
  return out as Rule
}
