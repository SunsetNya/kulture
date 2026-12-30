// Cómo cambia cada valor a lo largo del tiempo, en números: la curva de lo que se anima, sus claves, por dónde pasa y dónde va más deprisa. La dibuja
// src/look/curves.ts; con esto una IA la comprueba sin verla.

import { sig } from "../math/vec.ts"
import type { State } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Animated, type Value, isMoving, isSeat, lengthOf, placing, playsOf, valueOf } from "../core/motion.ts"
import { isObject, nameOf } from "../core/naming.ts"
import { momentOf } from "../core/marks.ts"
import { alwaysOn, partOf, placesAt, timeLength } from "../core/time.ts"

/** Una curva: un número en cada instante. Un punto son tres, y un color, sus tres luces; de una lista de ellos, «2.x» es la x del tercero. */
export type Line = { readonly name: string; readonly part: string; readonly v: readonly number[] }
export type Graph = { readonly who: string; readonly name: string; readonly lines: readonly Line[]; /** Los instantes con clave, y los tramos de cada movimiento. */ readonly keys: readonly number[]; readonly spans: readonly (readonly [number, number])[]; /** Lo que no es un número, en cada instante. */ readonly steps?: readonly Value[] }

/** Los caminos de lo que se le anima a algo. */
export function pathsOf(o: Animated): string[] {
  const { moves = [], clips = {}, drives = {}, rules = [] } = o.motion ?? {}, out = new Set<string>()
  for (const m of moves) {
    if (m.bone !== undefined) continue
    if (m.by || m.to || m.path || m.held || m.fall || m.arc) out.add("t")
    if (m.turn || m.look || m.fall || m.held || (m.path && m.front)) out.add("r")
    if (m.scale) out.add("s")
    for (const k of [...Object.keys(m.set ?? {}), ...Object.keys(m.shake?.by ?? {})]) if (!k.startsWith("motion.")) out.add(k)
  }
  for (const c of Object.values(clips)) for (const k of Object.keys(c.tracks)) out.add(isSeat(k) ? k[0] : k)
  for (const k of Object.keys(drives)) if (!k.startsWith("pose.") && k !== "time") out.add(k.startsWith("turn.") ? "r" : placing(k) ? k[0] : k)
  if (rules.some((r) => r.bone === undefined)) out.add("t"), out.add("r")
  return [...out]
}
const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)
const partsOf = (v: unknown): number[] | null => {
  if (!Array.isArray(v)) return typeof v === "number" ? [v] : typeof v === "boolean" ? [v ? 1 : 0] : isColor(v) ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) : null
  const all = v.map(partsOf)
  return all.every((x) => x) ? (all as number[][]).flat() : null
}
/** Cómo se llama cada número de un valor. */
const lettersOf = (v: unknown): string[] => (isColor(v) ? ["r", "g", "b"] : !Array.isArray(v) ? [""] : v.every((x) => typeof x === "number") ? (v.length < 4 ? ["x", "y", "z"].slice(0, v.length) : v.map((_, i) => String(i))) : v.flatMap((x, i) => lettersOf(x).map((l) => (l ? `${i}.${l}` : String(i)))))

/** Las curvas de unas cosas en unos instantes. `names`: solo esos valores. */
export function graphsOf(state: State, who: readonly { of: "object" | "material" | "scene"; id: string }[], times: readonly number[], names?: readonly string[]): Graph[] {
  // De unas cuantas cosas entre mil, solo ellas y aquello de lo que dependen
  const only = who.every((w) => w.of === "object") ? partOf(state, who.map((w) => w.id)) : state, states = times.map((t) => placesAt(only, t)), out: Graph[] = []
  for (const { of, id } of who) {
    const pick = (s: State): Animated => (of === "scene" ? s.scene : of === "material" ? s.materials.get(id)! : s.objects.get(id)!), o = pick(state), all = pathsOf(o), wanted = names ? all.filter((p) => names.some((n) => nameOf(p) === n || p === n || nameOf(p).startsWith(`${n}.`) || n.startsWith(`${nameOf(p)}.`))) : all
    if (names && !wanted.length) throw new KultureError("not_found", `${of === "scene" ? "La escena" : `"${id}"`} no tiene animado «${names.join(", ")}».`, { path: "values", hint: `Tiene animado: ${all.map(nameOf).join(", ") || "nada"}.${suggest(names[0], all.map(nameOf))}` })
    for (const path of wanted) {
      const values = states.map((s): Value | undefined => { const x = pick(s); return isObject(x) && /^[trs]$/.test(path) ? x[path as "t"] : valueOf(x, path) }), some = values.find((v) => v !== undefined), first = partsOf(some), letters = lettersOf(some), n = first?.length ?? 0
      const lines = first && values.every((v) => partsOf(v)?.length === n) ? first.map((_, i): Line => ({ name: nameOf(path), part: n > 1 ? (letters[i] ?? "") : "", v: values.map((v) => partsOf(v)![i]) })) : []
      // Un giro que pasa de media vuelta sigue contando, en vez de saltar al otro lado. Y el mismo giro se escribe de dos maneras: la que siga a la de antes
      if (path === "r" && lines.length === 3) {
        const v = lines.map((l) => l.v as number[]), beside = (x: number, was: number): number => x + 360 * Math.round((was - x) / 360)
        for (let i = 1; i < times.length; i++) {
          const [x, y, z] = v.map((l) => l[i]), ways = [[x, y, z], [x + 180, 180 - y, z + 180]].map((w) => w.map((a, k) => beside(a, v[k][i - 1]))), far = (w: number[]): number => w.reduce((n, a, k) => n + Math.abs(a - v[k][i - 1]), 0), best = far(ways[1]) < far(ways[0]) - 1e-6 ? ways[1] : ways[0]
          best.forEach((a, k) => (v[k][i] = a))
        }
      }
      // Lo que no se mueve de un punto (dos de sus tres números) no se cuenta, salvo que no se mueva ninguno
      const live = lines.filter((l) => l.v.some((v) => Math.abs(v - l.v[0]) > 1e-9))
      const spans = (o.motion?.moves ?? []).filter((m) => m.bone === undefined && (path in (m.set ?? {}) || path in (m.shake?.by ?? {}) || (path === "t" && (m.by || m.to || m.path || m.held || m.fall)) || (path === "r" && (m.turn || m.look || m.fall)) || (path === "s" && m.scale))).map((m) => [m.start, m.end] as const)
      out.push({ who: of === "scene" ? "escena" : id, name: nameOf(path), lines: live.length ? live : lines.slice(0, 1), keys: keysIn(o, path, times[times.length - 1]), spans, ...(lines.length ? {} : { steps: values.map((v) => v ?? null) }) })
    }
  }
  // Sin pedir ninguna, las que no cambian solo estorban (salvo que no cambie ninguna)
  const alive = names ? out : out.filter((g) => g.steps ? g.steps.some((v) => v !== g.steps![0]) : g.lines.some((l) => l.v.some((v) => Math.abs(v - l.v[0]) > 1e-9)))
  return alive.length ? alive : out
}
/** Cuándo cae en la escena cada clave de un valor. */
function keysIn(o: Animated, path: string, to: number): number[] {
  const out: number[] = []
  for (const p of playsOf(o)) {
    const c = o.motion?.clips?.[p.clip], all = Object.entries(c?.tracks ?? {}).flatMap(([what, x]) => (what === path || (isSeat(what) && what[0] === path) ? x.t : []))
    if (!all.length) continue
    const { long, loop } = lengthOf(o, p), stop = Math.min(to, p.end ?? (loop ? to : p.start + long)), speed = p.speed ?? 1
    for (let lap = 0; lap < 200 && p.start + lap * long <= stop + 1e-9; lap++) { for (const t of all) { const at = p.start + (t - (p.from ?? 0)) / speed + lap * long; if (at >= p.start - 1e-9 && at <= stop + 1e-9) out.push(at) } if (!loop) break }
  }
  return [...new Set(out.map((t) => Math.round(t * 1e6) / 1e6))].sort((a, b) => a - b)
}

/** De quién se piden curvas: lo que se diga o, si no, todo lo que se mueve. */
export function whoseCurves(state: State, ids: readonly string[] | undefined, material: string | undefined, most: number): { of: "object" | "material" | "scene"; id: string }[] {
  const moving = [...[...state.objects.values()].filter((o) => isMoving(o) && pathsOf(o).length).map((o) => ({ of: "object" as const, id: o.id })), ...[...state.materials.values()].filter(isMoving).map((m) => ({ of: "material" as const, id: m.id })), ...(isMoving(state.scene) ? [{ of: "scene" as const, id: "" }] : [])]
  if (material !== undefined) return [{ of: "material", id: material }]
  if (!ids) { if (!moving.length) throw new KultureError("no_effect", "Nada se mueve en la escena: no hay curvas.", { hint: "anim.tween o anim.keys animan cualquier valor." }); return moving.slice(0, most) }
  return ids.map((id) => {
    if (id === "scene" && !state.objects.has(id)) return { of: "scene" as const, id: "" }
    const o = state.objects.get(id)
    if (!o) throw new KultureError("not_found", `No existe "${id}".`, { path: "id", hint: `Se mueven: ${moving.map((x) => x.id || "scene").slice(0, 30).join(", ") || "(nada)"}.${suggest(id, [...state.objects.keys()])}` })
    if (!pathsOf(o).length) throw new KultureError("no_effect", `"${id}" no tiene nada animado${o.rig ? " fuera de sus huesos: look { anim: { clip } } enseña una postura detrás de otra" : ""}.`, { path: "id", hint: `Se mueven: ${moving.map((x) => x.id || "scene").slice(0, 30).join(", ") || "(nada)"}.` })
    return { of: "object" as const, id }
  })
}
export const spanFor = (state: State, start: unknown, end: unknown): [number, number] => {
  const from = momentOf(state.scene.marks, start, "from"), to = momentOf(state.scene.marks, end, "to")
  const all = timeLength(state) || (alwaysOn(state) ? 4 : 1), a = typeof from === "number" ? from : 0, b = typeof to === "number" ? to : Math.max(all, a + 1e-3)
  if (!(b > a) || a < 0) throw new KultureError("bad_params", "`from` y `to` son segundos, de menos a más.", { path: "to", received: to })
  return [a, b]
}

/** Lo que hay que saber de una curva sin verla. */
export function toldGraph(g: Graph, times: readonly number[]): Record<string, unknown> {
  if (!g.lines.length) return { changes: g.steps!.flatMap((v, i) => (i && v === g.steps![i - 1] ? [] : [{ t: sig(times[i]), v }])).slice(0, 40), ...(g.keys.length ? { keys: g.keys.slice(0, 60).map(sig) } : {}) }
  const one = (l: Line): Record<string, unknown> => {
    const lo = l.v.reduce((a, v, i) => (v < l.v[a] ? i : a), 0), hi = l.v.reduce((a, v, i) => (v > l.v[a] ? i : a), 0), dt = times[1] - times[0], fast = l.v.reduce((a, v, i) => (i && Math.abs(v - l.v[i - 1]) > Math.abs(l.v[a] - l.v[Math.max(0, a - 1)]) ? i : a), 1)
    return { from: sig(l.v[0]), to: sig(l.v[l.v.length - 1]), min: [sig(l.v[lo]), sig(times[lo])], max: [sig(l.v[hi]), sig(times[hi])], ...(times.length > 1 ? { fastest: [sig((l.v[fast] - l.v[fast - 1]) / dt), sig((times[fast] + times[fast - 1]) / 2)] } : {}) }
  }
  return { ...(g.lines.length === 1 && !g.lines[0].part ? one(g.lines[0]) : Object.fromEntries(g.lines.map((l) => [l.part || "v", one(l)]))), ...(g.keys.length ? { keys: g.keys.slice(0, 60).map(sig) } : {}), ...(g.spans.length ? { moves: g.spans.slice(0, 20).map((s) => s.map(sig)) } : {}) }
}

/** ask { what: "curves" } */
export function askCurves(state: State, q: Record<string, any>): Record<string, unknown> {
  const who = whoseCurves(state, q.id ?? (q.object === undefined ? undefined : q.object), q.material, 12), [from, to] = spanFor(state, q.from, q.to), N = 480, fine = Array.from({ length: N + 1 }, (_, i) => from + ((to - from) * i) / N)
  const graphs = graphsOf(state, who, fine, q.values), count = q.count ?? 9, at = Array.from({ length: count }, (_, i) => (count === 1 ? from : from + ((to - from) * i) / (count - 1))), few = q.count === 0 ? [] : graphsOf(state, who, at, q.values), out: Record<string, Record<string, unknown>> = {}
  graphs.forEach((g, i) => { const f = few[i]; (out[g.who] ??= {})[g.name] = { ...toldGraph(g, fine), ...(f ? { at: f.lines.length ? (f.lines.length === 1 && g.lines.length === 1 && !g.lines[0].part ? f.lines[0].v.map(sig) : Object.fromEntries(f.lines.map((l) => [l.part || "v", l.v.map(sig)]))) : f.steps } : {}) } })
  return { from: sig(from), to: sig(to), times: at.map(sig), curves: out, note: "min y max van con su segundo; fastest, lo más deprisa que cambia (por segundo) y cuándo. `at`: lo que vale en cada uno de `times`. Los sitios y los giros, en el espacio de su padre. look { curves: true, focus } las dibuja." }
}
