// Poner claves en medio de una curva sin que la curva cambie. Cada tramo se parte por donde toca: uno con ritmo propio (un rebote) se queda con su trozo de ese
// ritmo a cada lado, y uno que pasa sin pararse, con los mandos de la misma curva. Así, lo que se retoque después parte de lo que ya se veía.

import { type Arms, type Take, type Track, type Value, easeAt, isPull, numbersOf, trackAt, valueFrom } from "./motion.ts"
import { type Pace, inside, pace, sliceOf, through } from "./pace.ts"

type Node = { t: number; v: Value; ease: Pace; in?: number[]; out?: number[]; tan?: readonly [readonly number[], readonly number[]] }
const EDGE = 1e-9

/** ¿Va un giro por números sueltos (sobre un solo eje, las vueltas que sean) o como giro entero? */
const spins = (k: Track): boolean => k.v.every((r) => (r as readonly number[]).length === 3) && [0, 1, 2].filter((i) => k.v.some((r) => (r as readonly number[])[i] !== (k.v[0] as readonly number[])[i])).length <= 1

/**
 * Las mismas claves con otras en esos instantes. `loose`: los que no se han podido poner justos (un giro sobre varios ejes a la vez que pasa sin pararse): ahí
 * quien lo pide pone alguna más.
 */
export function cutTrack(what: string, k: Track, take: Pick<Take, "duration" | "loop" | "lap">, times: readonly number[]): { track: Track; loose: number[] } {
  const loops = take.loop && !take.lap, once = { duration: take.duration, loop: loops }, whole = what === "r" && !spins(k), loose: number[] = []
  const list: Node[] = k.t.map((t, i) => ({ t, v: k.v[i], ease: easeAt(k, i), ...(k.arms?.[i]?.in ? { in: [...k.arms[i]!.in!] } : {}), ...(k.arms?.[i]?.out ? { out: [...k.arms[i]!.out!] } : {}), ...(k.tan ? { tan: k.tan[i] } : {}) }))
  const built = (): Track => {
    const eases = list.map((x) => x.ease), arms = list.map((x): Arms | null => (x.in || x.out ? { ...(x.in ? { in: x.in } : {}), ...(x.out ? { out: x.out } : {}) } : null)), { tan: _t, arms: _a, ...rest } = k
    return { ...rest, t: list.map((x) => x.t), v: list.map((x) => x.v), ease: eases.every((e) => e === eases[0]) ? eases[0] : eases, ...(k.tan ? { tan: list.map((x) => x.tan!) } : {}), ...(arms.some(Boolean) ? { arms } : {}) }
  }
  // Lo que vale en cada instante sale siempre de la curva de antes: la que se va haciendo puede no ser ya la misma alrededor de lo recién puesto
  const source = { ...k, whole: undefined } as Track
  /** La clave `i`, dando la vuelta si se repite, y cuándo cae. */
  const at = (i: number): (Node & { when: number; i: number }) | undefined => { const n = list.length, j = loops ? ((i % n) + n) % n : i, x = list[j]; return x && { ...x, i: j, when: x.t + (loops ? Math.floor(i / n) * take.duration : 0) } }
  const nums = (v: Value): readonly number[] | null => numbersOf(what, v)
  /** Deja escritos los mandos de un tramo que los sacaba de las claves de al lado: al poner otra en medio, esas ya no serían las mismas. */
  const settle = (i: number): (() => void) | null => {
    const a = at(i), b = at(i + 1)
    if (!a || !b || k.tan || b.ease === "step" || ((b.ease !== "flow" || whole) && !a.out && !b.in) || (a.out && b.in)) return null
    const A = nums(a.v), B = nums(b.v), h = b.when - a.when, p = at(i - 1), q = at(i + 2)
    if (!A || !B || A.length !== B.length || !(h > 0)) return null
    const armed = !!(a.out || b.in), P = p && p.when < a.when && (armed || a.ease === "flow") ? nums(p.v) : null, Q = q && q.when > b.when && (armed || q.ease === "flow") ? nums(q.v) : null
    // Con un mando sí y otro no, el que falta mira las claves de la lista y no las de la vuelta de al lado
    const near = (x: typeof p): boolean => !armed || (!!x && x.when >= -EDGE && x.when <= list[list.length - 1].t + EDGE)
    const out = a.out ?? [h / 3, ...A.map((x, c) => (P && near(p) ? through((x - P[c]) / (a.when - p!.when), (B[c] - x) / h, a.when - p!.when, h) : 0) * (h / 3))]
    const into = b.in ?? [-h / 3, ...B.map((x, c) => -(Q && near(q) ? through((x - A[c]) / h, (Q[c] - x) / (q!.when - b.when), h, q!.when - b.when) : 0) * (h / 3))]
    return () => { list[a.i].out = out; list[b.i].in = into }
  }
  const put = (t: number, deep = 0): void => {
    if (list.some((x) => Math.abs(x.t - t) < 1e-6)) return
    let i = list.findIndex((x) => x.t > t) - 1
    if (i === -2) i = list.length - 1
    const a = at(i), b = at(i + 1), add = (x: Node): void => void list.splice(i + 1, 0, x), v = trackAt(what, source, once, t)
    if (v === undefined || isPull(v)) return
    // Antes de la primera o después de la última no pasa nada
    if (!a || !b) { if (!b) add({ t, v, ease: "linear", ...(k.tan ? { tan: [zeros(v), zeros(v)] } : {}) }); else { list[0].ease = "linear"; list.unshift({ t, v, ease: b.ease, ...(k.tan ? { tan: [zeros(v), zeros(v)] } : {}) }) } return }
    const h = b.when - a.when, s = t - a.when, x = s / h, e = b.ease
    if (k.tan) {
      // Una cúbica partida es la misma cúbica: lo que vale ahí y a qué velocidad pasa. Sin redondear el cuaternión, que ya lo hace quien lo lee
      const A = a.v as readonly number[], B = b.v as readonly number[], m = a.tan![1], n = b.tan![0], x2 = x * x, x3 = x2 * x
      const p = A.map((y, c) => (2 * x3 - 3 * x2 + 1) * y + (x3 - 2 * x2 + x) * h * m[c] + (3 * x2 - 2 * x3) * B[c] + (x3 - x2) * h * n[c]), d = A.map((y, c) => ((6 * x2 - 6 * x) * (y - B[c])) / h + (3 * x2 - 4 * x + 1) * m[c] + (3 * x2 - 2 * x) * n[c])
      return add({ t, v: p, ease: e, tan: [d, d] })
    }
    const A = nums(a.v), B = nums(b.v), turn = whole && !a.out && !b.in
    if (e === "step" || (!turn && (!A || !B || A.length !== B.length))) return add({ t, v: a.v, ease: "step" })
    if (turn && e === "flow") { loose.push(t); return add({ t, v, ease: "flow" }) }
    // Los tramos de los lados, con sus mandos escritos antes de que cambien sus vecinas
    for (const f of [settle(i - 1), settle(i), settle(i + 1)]) f?.()
    const out = list[a.i].out, into = list[b.i].in
    if (!turn && A && B && (out || into)) {
      const o = inside(h, out ?? [h / 3, ...A.map(() => 0)]), n = inside(h, into ?? [-h / 3, ...B.map(() => 0)])
      // Por de Casteljau: los mandos de los dos trozos salen de ir partiendo la curva por el mismo sitio
      let lo = 0, hi = 1
      const X = [0, o[0], h + n[0], h], mix = (p: number, q: number, u: number): number => p + (q - p) * u, on = (P: readonly number[], u: number): number => { const v = 1 - u; return v * v * v * P[0] + 3 * v * v * u * P[1] + 3 * v * u * u * P[2] + u * u * u * P[3] }
      for (let j = 0; j < 80 && hi - lo > 1e-15; j++) { const m = (lo + hi) / 2; if (on(X, m) < s) lo = m; else hi = m }
      const u = (lo + hi) / 2, parts = [X, ...A.map((y, c) => [y, y + (o[c + 1] ?? 0), B[c] + (n[c + 1] ?? 0), B[c]])].map(([p0, p1, p2, p3]) => { const a1 = mix(p0, p1, u), m = mix(p1, p2, u), b2 = mix(p2, p3, u), a2 = mix(a1, m, u), b1 = mix(m, b2, u), mid = mix(a2, b1, u); return { a: a1 - p0, l: a2 - mid, r: b1 - mid, b: b2 - p3, mid } })
      list[a.i].out = parts.map((p) => p.a)
      list[b.i].in = parts.map((p) => p.b)
      return add({ t, v: valueFrom(what, parts.slice(1).map((p) => p.mid), a.v), ease: e, in: parts.map((p) => p.l), out: parts.map((p) => p.r) })
    }
    if (e === "linear") return add({ t, v, ease: "linear" })
    // De un ritmo, su trozo a cada lado. Donde vuelve a valer lo mismo que en una punta no hay de dónde contar: se parte antes por otro sitio
    const f = pace(e, x), flat = (from: number, to: number): boolean => [0.2, 0.4, 0.6, 0.8].every((q) => Math.abs(pace(e, from + (to - from) * q) - pace(e, from)) < 1e-9)
    const lost = [[0, x, f], [x, 1, 1 - f]].find(([from, to, d]) => Math.abs(d) < 1e-6 && !flat(from, to))
    if (lost && deep < 6) { put(a.when + h * (lost[0] + (lost[1] - lost[0]) * 0.437), deep + 1); return put(t, deep + 1) }
    list[b.i].ease = Math.abs(1 - f) < 1e-6 ? "linear" : sliceOf(e, x, 1)
    add({ t, v: turn ? v : valueFrom(what, A!.map((y, c) => y + (B![c] - y) * f), a.v), ease: Math.abs(f) < 1e-6 ? "linear" : sliceOf(e, 0, x) })
  }
  for (const t of [...times].sort((a, b) => a - b)) put(t)
  return { track: built(), loose }
}
const zeros = (v: Value): number[] => (v as readonly number[]).map(() => 0)
