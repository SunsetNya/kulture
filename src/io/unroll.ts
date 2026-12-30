// Lo que cambia de malla con el tiempo (un bisel que crece, una silla que se estira, una fila que se alarga), contado como lo cuenta un archivo de otro
// programa: una malla con sus formas clave y cuánto pesa cada una en cada instante. Donde cambian las caras, otra malla, que aparece cuando le toca.
//
// Las formas se eligen solas: la que más se aparta de lo que ya se puede hacer mezclando las que hay, hasta que no se note. Un bisel que crece, con el ritmo
// que sea, es una sola: todas sus mallas están en la misma recta.

import { r3 } from "../math/vec.ts"
import { type Obj, type State, descendants, flatOf, isShown, neutralMesh, uvOf } from "../core/doc.ts"
import { moving } from "../core/film.ts"
import { type Animated, type Motion } from "../core/motion.ts"
import { type Morphs, morphBetween } from "../core/morph.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import type { PolyMesh } from "../mesh/mesh.ts"

export type Unrolled = { readonly state: State; /** La escena en un instante, con esas mallas y esos pesos. */ readonly at: (t: number) => State; readonly lost: readonly string[] }

/** ¿Puede cambiar de malla con el tiempo? Mirar esto no cuesta nada; lo demás solo se hace si es que sí. */
const SHAPES = /^(modifiers|source|component|curve|smooth)(\.|$)/
export function reshapes(o: Animated): boolean {
  const { moves = [], clips = {}, drives = {} } = o.motion ?? {}, any = (x: object | undefined): boolean => !!x && Object.keys(x).some((k) => SHAPES.test(k))
  return moves.some((m) => any(m.set) || any(m.shake?.by)) || Object.values(clips).some((c) => any(c.tracks)) || any(drives)
}

const FRAMES = 900, KEYS = 12, POINTS = 6e6
/** Cuántas mallas con caras distintas caben de una sola cosa, y cuántos puntos entre todas: un taladro que avanza es otra malla en cada fotograma. */
const KINDS = 900, EACH = 1.5e6
const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => { if (a === b) return true; if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
const alike = (a: PolyMesh, b: PolyMesh): boolean => a === b || (a.nv === b.nv && same(a.FV, b.FV) && same(a.FO, b.FO) && same(a.FM, b.FM))

/** Unas mallas con las mismas caras, como una de partida, unas pocas formas y los pesos de cada una. */
function formsOf(base: PolyMesh, list: readonly PolyMesh[]): { keys: PolyMesh[]; weights: Float64Array[]; off: number } {
  const { min, max } = base.bbox(), tol = 2e-4 * Math.max(1e-6, max[0] - min[0], max[1] - min[1], max[2] - min[2]), n = base.P.length, rows = list.map((m) => { const d = new Float64Array(n); for (let i = 0; i < n; i++) d[i] = m.P[i] - base.P[i]; return d })
  const left = rows.map((d) => d.slice()), size = (d: Float64Array): number => { let s = 0; for (let i = 0; i < n; i += 3) s = Math.max(s, d[i] * d[i] + d[i + 1] * d[i + 1] + d[i + 2] * d[i + 2]); return Math.sqrt(s) }, dot = (a: Float64Array, b: Float64Array): number => { let s = 0; for (let i = 0; i < n; i++) s += a[i] * b[i]; return s }
  const picked: number[] = [], axes: { q: Float64Array; l: number }[] = []
  let off = 0
  for (;;) {
    let worst = -1
    off = 0
    left.forEach((d, i) => { const s = size(d); if (s > off) (off = s), (worst = i) })
    if (off <= tol || picked.length >= KEYS || worst < 0) break
    picked.push(worst)
    const q = left[worst].slice(), l = dot(q, q)
    axes.push({ q, l })
    for (const d of left) { const k = dot(d, q) / l; for (let i = 0; i < n; i++) d[i] -= k * q[i] }
  }
  // Los pesos, sobre las formas de verdad y no sobre los ejes: así cada forma clave es (casi siempre) una malla por la que se pasa, con sus normales
  const K = picked.length, R = picked.map((p) => axes.map(({ q, l }) => dot(rows[p], q) / l))
  const weights = rows.map((d) => {
    const c = axes.map(({ q, l }) => dot(d, q) / l), w = new Float64Array(K)
    for (let k = K - 1; k >= 0; k--) { let s = c[k]; for (let j = k + 1; j < K; j++) s -= w[j] * R[j][k]; w[k] = s / R[k][k] }
    return w
  })
  // Hay programas que no admiten un peso negativo ni mayor que uno: la que iría del revés se parte en dos, y la que se pasa se hace más grande
  const keys: PolyMesh[] = [], from: { k: number; by: number }[] = []
  picked.forEach((p, k) => {
    for (const side of [1, -1]) {
      const by = weights.reduce((m, w) => Math.max(m, side * w[k]), 0)
      if (by * size(rows[p]) < 0.25 * tol) continue
      from.push({ k, by: side * by })
      keys.push(side === 1 && Math.abs(by - 1) < 1e-9 ? list[p] : base.withPositions(base.P.map((v, i) => v + rows[p][i] * side * by)))
    }
  })
  return { keys, weights: weights.map((w) => Float64Array.from(from, ({ k, by }) => Math.min(1, Math.max(0, w[k] / by)))), off }
}

/** La misma malla sin nada vivo: ni modificadores ni con qué se hizo, con su dibujo y sus UV donde estaban. */
function settled(o: Obj, mesh: PolyMesh, keys: Morphs["keys"]): Partial<Obj> {
  const uv = o.uv && uvOf(o)
  return { mesh, modifiers: [], source: undefined, pattern: flatOf(o), uv: uv ? { data: uv, mesh } : undefined, morphs: { mesh, keys, on: {} } } as Partial<Obj>
}
const APPEARS: Motion = { moves: [{ name: "aparecer", start: 0, end: 0, ease: "linear", set: { visible: true } }] } as Motion

type Kind = { id: string; base: PolyMesh; frames: number[]; weights: Float64Array[]; keys: Morphs["keys"]; own: Partial<Obj> }

/** La escena con lo que cambia de malla ya contado así; null si no hay nada que cambie. */
export function unrolled(state: State, ids?: readonly string[], fps = 30): Unrolled | null {
  const { shaped } = moving(state)
  if (!shaped.size && ![...state.objects.values()].some(reshapes)) return null
  const seconds = timeLength(state)
  if (!(seconds > 0)) return null
  const N = Math.min(FRAMES, Math.max(2, Math.ceil(seconds * fps) + 1)), when = (i: number): number => (seconds * i) / (N - 1), seen = new Map<string, (Obj | null)[]>(), lost: string[] = []
  const wanted = ids && new Set(ids.flatMap((id) => [id, ...descendants(state, id).map((o) => o.id)]))
  const live = [...state.objects.values()].filter((o) => shaped.has(o.id) || reshapes(o)), near = new Set(live.flatMap((o) => [o.id, ...descendants(state, o.id).map((x) => x.id)]))
  for (let i = 0; i < N; i++) {
    const s = stateAtTime(state, when(i)), here = new Set<string>()
    for (const o of s.objects.values()) {
      if (o.kind !== "mesh" || !o.mesh) continue
      const was = state.objects.get(o.id)
      if (was && !near.has(o.id)) continue
      here.add(o.id)
      const list = seen.get(o.id)
      if (list) list.push(o)
      else if (!was || o.mesh !== was.mesh || o.modifiers !== was.modifiers) seen.set(o.id, [...Array.from({ length: i }, () => was ?? null), o])
    }
    // Lo que estaba y ahora no: una pieza que ya no lleva
    for (const id of near) if (!here.has(id) && state.objects.get(id)?.mesh && !seen.has(id) && !s.objects.has(id)) seen.set(id, Array.from({ length: i }, () => state.objects.get(id)!))
    for (const [id, list] of seen) if (list.length === i) list.push(null)
  }
  const objects = new Map(state.objects), plan = new Map<string, { kinds: Kind[]; kindAt: Int16Array; rows: Int32Array; apart: boolean; first: Obj }>()
  for (const [id, list] of seen) {
    const doc = state.objects.get(id) ?? null, first = doc ?? list.find((x) => x)!
    if (wanted && !wanted.has(id) && !(first.parent && wanted.has(first.parent))) continue
    if (first.skin || first.flow || first.morphs) { lost.push(`"${id}" cambia de malla y además ${first.skin ? "la dobla un esqueleto" : "tiene formas clave"}: en el archivo va con la malla de ahora.`); continue }
    const meshes = list.map((x) => { const m = x && neutralMesh(x); return m?.nf ? m : null })
    type Group = { base: PolyMesh; from: Obj; list: PolyMesh[]; at: Map<PolyMesh, number>; frames: number[]; rows: number[] }
    /** Los juegos de caras por los que pasa. `every`: como mucho uno nuevo cada tantos fotogramas; entre medias sigue el de antes. */
    const sorted = (every: number): Group[] => {
      const groups: Group[] = []
      if (doc) groups.push({ base: neutralMesh(doc), from: doc, list: [], at: new Map(), frames: [], rows: [] })
      let since = -Infinity, last: { g: Group; row: number } | null = null
      meshes.forEach((m, i) => {
        if (!m) return void (last = null)
        let g: Group | undefined = last && last.g.list[last.g.list.length - 1] === m ? last.g : (groups.find((x) => x.list[x.list.length - 1] === m) ?? groups.find((x) => alike(x.base, m)))
        if (!g && last && i - since < every) return last.g.frames.push(i), void last.g.rows.push(last.row)
        if (!g) (since = i), groups.push((g = { base: m, from: list[i]!, list: [], at: new Map(), frames: [], rows: [] }))
        let row = g.at.get(m)
        if (row === undefined) g.at.set(m, (row = g.list.push(m) - 1))
        g.frames.push(i)
        g.rows.push(row)
        last = { g, row }
      })
      return groups
    }
    const weigh = (l: readonly Group[]): number => Math.max(l.length / KINDS, l.reduce((n, g) => n + (g.frames.length ? g.base.nv : 0), 0) / EACH)
    let groups = sorted(1), every = 1
    // Si no caben todas, se cambia de malla menos a menudo: nunca se deja de ver
    while (weigh(groups) > 1 && every < N) { every = Math.max(every + 1, Math.ceil(every * weigh(groups))); groups = sorted(every) }
    if (every > 1) lost.push(`"${id}" cambia de caras en cada fotograma y pesa mucho: en el archivo lo hace ${r3((N - 1) / seconds / every)} veces por segundo. Con menos segmentos, o un fps más bajo, irían todas.`)
    const used = groups.filter((g) => g.frames.length), kindAt = new Int16Array(N).fill(-1), rows = new Int32Array(N)
    if (!used.length) continue
    if (used.reduce((n, g) => n + g.base.nv * g.list.length, 0) > POINTS) { lost.push(`"${id}" pesa demasiado para llevar todas sus formas: va con la malla de ahora.`); continue }
    const apart = used.length > 1 || meshes.some((m) => !m) || !doc
    const kinds = used.map((g, k): Kind => {
      const { keys, weights, off } = formsOf(g.base, g.list), names = Object.fromEntries(keys.map((m, i) => [`forma${i + 1}`, morphBetween(g.base, m)]))
      if (off > 2e-3 * Math.max(...g.base.bbox().max.map((v, i) => v - g.base.bbox().min[i]))) lost.push(`"${id}" pasa por tantas formas que en el archivo se aparta hasta ${r3(off * 1000)} mm.`)
      g.frames.forEach((f, i) => { kindAt[f] = k; rows[f] = g.rows[i] })
      return { id: apart ? `${id}~${k + 1}` : id, base: g.base, frames: g.frames, weights, keys: names, own: settled(g.from, g.base, names) }
    })
    plan.set(id, { kinds, kindAt, rows, apart, first })
    if (!apart) { objects.set(id, { ...first, ...kinds[0].own } as Obj); continue }
    // Cada juego de caras, colgado de donde estaba el objeto: él se queda con su sitio, y con lo que cuelgue de él
    objects.set(id, holder(first))
    kinds.forEach((k, i) => objects.set(k.id, { ...first, ...k.own, id: k.id, name: k.id, parent: id, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], visible: kindAt[0] === i && first.visible, motion: APPEARS } as Obj))
  }
  if (!plan.size) return lost.length ? { state, at: (t) => stateAtTime(state, t), lost } : null
  const at = (t: number): State => {
    const s = stateAtTime(state, t), next = new Map(s.objects), f = Math.min(N - 1, Math.max(0, (t / seconds) * (N - 1))), i = Math.floor(f + 1e-6), j = Math.min(N - 1, i + 1), u = Math.max(0, f - i)
    for (const [id, { kinds, kindAt, rows, apart, first }] of plan) {
      const x = s.objects.get(id), k = kindAt[i], still = x ?? first
      const worn = (kind: Kind, now: boolean): Morphs => {
        const a = now ? kind.weights[rows[i]] : null, b = now && kindAt[j] === k ? kind.weights[rows[j]] : a, on: Record<string, number> = {}
        if (a) Object.keys(kind.keys).forEach((n, q) => { const v = a[q] + (b![q] - a[q]) * u; if (v) on[n] = v })
        return { mesh: kind.base, keys: kind.keys, on }
      }
      if (!apart) { next.set(id, { ...still, ...kinds[0].own, morphs: worn(kinds[0], true) } as Obj); continue }
      next.set(id, holder(still))
      kinds.forEach((kind, q) => next.set(kind.id, { ...objects.get(kind.id)!, visible: !!x && isShown(s, x) && q === k, morphs: worn(kind, q === k) } as Obj))
    }
    return { ...s, objects: next }
  }
  return { state: { ...state, objects }, at, lost }
}
/** El sitio de algo, sin su malla. */
const holder = (o: Obj): Obj => { const { mesh: _m, source: _s, uv: _u, pattern: _p, morphs: _k, marks: _x, ...rest } = o; return { ...rest, kind: "empty", visible: true, modifiers: [] } as Obj }
