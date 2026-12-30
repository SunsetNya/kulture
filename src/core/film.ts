// La escena entera en movimiento, fotograma a fotograma, para quien la reproduce sin saber de movimientos: el visor. Solo lleva lo que
// cambia: dónde está cada cosa, los huesos de los esqueletos, los gestos, qué se ve y los materiales que se encienden.

import { type Box, boxGrow, boxSize, boxUnion, boxValid, emptyBox, m4 } from "../math/vec.ts"
import { hexToLinear } from "../tex/color.ts"
import { poseMats, skinnedBy } from "../rig/bind.ts"
import { applySkin } from "../rig/rig.ts"
import { flexed, type Material, type Obj, type State, descendants, hasMorphs, isShown, letPosesGo, neutralMesh, worldBox, worldMatrix } from "./doc.ts"
import { frameAt } from "./flow.ts"
import { shapedBy } from "./live.ts"
import { nowIn } from "./take.ts"
import { between } from "../gas/film.ts"
import { gid } from "./ident.ts"
import { isMoving } from "./motion.ts"
import { stateAtTime, timeLength } from "./time.ts"

/**
 * Lo que cambia de una cosa: `size` números por fotograma, seguidos, desde el número `at`. matrix: su sitio en el mundo (16, por
 * columnas); bones: las matrices de piel de un esqueleto (16 por hueso); morphs: los pesos de sus formas clave, en el orden de
 * `names`; visible: 1 o 0; lens: focal y anchura sin perspectiva (0 si la tiene); material: color, opacidad, luz que emite y su
 * fuerza, rugosidad y metal; flow: qué fotograma de su película lleva un líquido (−1, ninguno); shape: cuál de `shapes` es su
 * forma (−1, la del documento), de lo que cambia de malla: un bisel que crece, una silla que se estira.
 */
export type Reel = { readonly id: string; readonly what: "matrix" | "bones" | "morphs" | "visible" | "lens" | "material" | "flow" | "shape"; readonly size: number; readonly at: number; readonly names?: readonly string[] }
export type Film = {
  readonly length: number
  readonly fps: number
  readonly frames: number
  /** Lo que ocupa todo lo que se mueve de principio a fin; null si no se ve nada moverse. */
  readonly box: Box | null
  readonly reels: readonly Reel[]
  readonly data: Float32Array
  /** Las formas por las que pasa lo que cambia de malla. */
  readonly shapes: readonly Obj[]
  /** Lo que solo está un rato (el listón que le sale a una silla al crecer), con sus materiales. */
  readonly extras: readonly { readonly id: string; readonly materials: readonly string[] }[]
}

/** Lo más que ocupa una película, en números, y lo mínimo de fotogramas por segundo antes de dar menos escena por fluida. */
const MOST = 8e6, LEAST = 6
/** Las caras que caben entre todas las formas de lo que cambia de malla: de ahí sale cada cuántos fotogramas se hace una. */
const FACES = 2.5e6

const REST = new Float32Array(0)
function paintOf(m: Material): number[] {
  const color = [0, 0, 0], glow = [0, 0, 0]
  hexToLinear(m.color, color)
  hexToLinear(m.emissive ?? "#000000", glow)
  return [...color, m.opacity ?? 1, ...glow, m.emissiveStrength ?? 0, m.roughness, m.metallic]
}

type Few = Map<string, { P: Float64Array; idx: Uint16Array; w: Float32Array }>
const SOME = 600
/**
 * Lo que ocupa algo en el mundo, para encuadrar. De una malla con esqueleto, por unos cientos de sus vértices: posar entera a una protagonista de millón y
 * medio en cada fotograma eran ocho segundos y medio giga. `few`: los que se han elegido ya de cada una.
 */
function roomOf(s: State, o: Obj, few: Few): Box {
  const sk = o.skin?.mats ? flexed(o) : o.skin, mesh = neutralMesh(o)
  if (!sk?.mats || sk.n !== mesh.nv || sk.n < 2 * SOME) return worldBox(s, o)
  // Las tres cosas: la bota izquierda y la derecha comparten los pesos, y no los huesos
  const key = [mesh.P, sk.idx, sk.w].map(gid).join()
  let some = few.get(key)
  if (!some) {
    const n = SOME, at = Uint32Array.from({ length: n }, (_, i) => Math.floor((i * sk.n) / n)), four = (l: ArrayLike<number>, size: number) => (_: unknown, i: number): number => l[at[Math.floor(i / size)] * size + (i % size)]
    few.set(key, (some = { P: Float64Array.from({ length: n * 3 }, four(mesh.P, 3)), idx: Uint16Array.from({ length: n * 4 }, four(sk.idx, 4)), w: Float32Array.from({ length: n * 4 }, four(sk.w, 4)) }))
  }
  const P = applySkin(some.P, { ...sk, n: SOME, idx: some.idx, w: some.w }), W = worldMatrix(s, o), box = emptyBox()
  for (let i = 0; i < P.length; i += 3) boxGrow(box, m4.point(W, [P[i], P[i + 1], P[i + 2]]))
  // Lo que pueda asomar entre uno y otro
  const more = 0.02 * Math.max(...boxSize(box))
  return { min: box.min.map((v) => v - more) as Box["min"], max: box.max.map((v) => v + more) as Box["max"] }
}

/** Lo que se mueve y lo que va con ello. Y, aparte, aquello cuya forma depende de algo de eso: un corte que sigue a su herramienta, una fila por una curva. */
export function moving(state: State): { ids: Set<string>; shaped: Set<string> } {
  const ids = new Set<string>(), shaped = new Set<string>()
  for (const o of state.objects.values()) if (isMoving(o)) for (const x of [o, ...descendants(state, o.id), ...(o.rig ? skinnedBy(state, o.id) : [])]) ids.add(x.id)
  if (ids.size) for (let more = true; more; ) {
    more = false
    for (const o of state.objects.values()) if (!shaped.has(o.id) && shapedBy(o).some((id) => ids.has(id) || shaped.has(id))) { shaped.add(o.id); more = true; if (o.component) for (const x of descendants(state, o.id)) shaped.add(x.id) }
  }
  return { ids, shaped }
}

/** La película de una escena; null si está todo quieto. */
export function filmOf(state: State, fps = 30, most = MOST): Film | null {
  const length = timeLength(state)
  if (!(length > 0)) return null
  // Lo que se mueve por su cuenta, lo que va con ello y lo que se pone encima
  const ids = new Set<string>()
  for (const o of state.objects.values()) if (o.flow || o.morphs?.take || o.volume?.film) ids.add(o.id)
  const on = moving(state)
  for (const id of [...on.ids, ...on.shaped]) ids.add(id)
  let now = 0
  const shapes: Obj[] = [], extras: { id: string; materials: readonly string[] }[] = []
  type Track = { id: string; what: Reel["what"]; names?: string[]; still: ArrayLike<number>; read: (s: State) => ArrayLike<number>; size: number }
  const tracks: Track[] = [], track = (id: string, what: Reel["what"], read: (s: State) => ArrayLike<number>, names?: string[]): void => {
    const still = read(state)
    tracks.push({ id, what, read, still, size: still.length, ...(names ? { names } : {}) })
  }
  for (const id of ids) {
    // Lo que en ese momento no está (una pieza que ya no lleva), como en el documento y sin verse
    const o = state.objects.get(id)!, its = (s: State): Obj => s.objects.get(id) ?? o
    track(id, "matrix", (s) => (s.objects.has(id) ? worldMatrix(s, its(s)) : worldMatrix(state, o)))
    track(id, "visible", (s) => [s.objects.has(id) && isShown(s, its(s)) ? 1 : 0])
    if (o.kind === "mesh" && !o.flow && !o.morphs?.take && !o.skin) tracks.push(formed(id, o))
    if (o.flow) tracks.push({ id, what: "flow", read: () => [frameAt(o.flow!, now)], still: [-2], size: 1 })
    // De un humo simulado, por qué fotograma va; −1 cuando no hay nada
    else if (o.volume?.film) tracks.push({ id, what: "flow", read: () => { const at = between(o.volume!.film!, now); return [at ? (at.w < 0.5 ? at.i : at.j) : -1] }, still: [-2], size: 1 })
    else if (o.morphs?.take) tracks.push({ id, what: "flow", read: () => [Math.round(nowIn(o.morphs!.take!, now))], still: [-2], size: 1 })
    if (o.rig) {
      const still = Float32Array.from({ length: o.rig.bones.length * 16 }, (_, i) => (i % 16 % 5 ? 0 : 1))
      track(id, "bones", (s) => poseMats(its(s).rig!) ?? still)
    }
    if (hasMorphs(o)) {
      const names = Object.keys(o.morphs!.keys)
      track(id, "morphs", (s) => names.map((k) => its(s).morphs?.on[k] ?? 0), names)
    }
    if (o.camera) track(id, "lens", (s) => { const c = its(s).camera!; return [c.lens, c.ortho ?? 0] })
  }
  /** La forma de algo en cada fotograma: la misma mientras no cambie, y cada cierto rato si pesa mucho. */
  function formed(id: string, o: Obj | null): Track {
    let last = o, at = -1, since = -Infinity
    const same = (a: Obj, b: Obj): boolean => a === b || (a.mesh === b.mesh && a.modifiers === b.modifiers && a.smooth === b.smooth)
    const read = (s: State): number[] => {
      const x = s.objects.get(id)
      if (!x?.mesh || (last && same(x, last))) return [at]
      if (o && same(x, o)) return (last = o), [(at = -1)]
      if (now - since < gap - 1e-9) return [at]
      last = x
      since = now
      return [(at = shapes.push(x) - 1)]
    }
    return { id, what: "shape", read, still: [-1], size: 1 }
  }
  for (const m of state.materials.values()) if (isMoving(m)) track(m.id, "material", (s) => paintOf(s.materials.get(m.id)!))
  if (!tracks.length) return null
  const row = tracks.reduce((n, t) => n + t.size, 0), rate = Math.max(LEAST, Math.min(fps, Math.floor(most / Math.max(1, row) / length))), frames = Math.max(2, Math.min(Math.floor(most / Math.max(1, row)), Math.round(length * rate) + 1))
  const rows = tracks.map((t) => new Float32Array(t.size * frames)), moved = tracks.map(() => false)
  // Cada cuánto se hace una forma nueva: con mallas ligeras, en cada fotograma
  const heavy = tracks.filter((t) => t.what === "shape").reduce((n, t) => { const o = state.objects.get(t.id)!; return n + (Object.keys(o.motion?.moves ?? {}).length || o.motion || o.parent ? (o.mesh?.nf ?? 0) * (1 + o.modifiers.length * 4) : 0) }, 0), gap = Math.max(0, (length * heavy) / FACES - length / frames)
  const few: Few = new Map()
  let box: Box | null = null
  for (let f = 0; f < frames; f++) {
    // Las poses que ya han pasado no vuelven: con una protagonista de ropa y pelo, guardarlas llenaba la memoria del hilo
    letPosesGo()
    const t = (f / (frames - 1)) * length, s = stateAtTime(state, t)
    now = t
    for (const o of s.objects.values()) if (!state.objects.has(o.id) && !ids.has(o.id) && o.kind === "mesh" && o.mesh) {
      // Ha salido ahora: hasta aquí no se veía
      ids.add(o.id)
      extras.push({ id: o.id, materials: o.materials })
      for (const x of [{ id: o.id, what: "matrix" as const, still: REST, size: 16, read: (s: State) => { const x = s.objects.get(o.id); return x ? worldMatrix(s, x) : m4.identity() } }, { id: o.id, what: "visible" as const, still: REST, size: 1, read: (s: State) => { const x = s.objects.get(o.id); return [x && isShown(s, x) ? 1 : 0] } }, formed(o.id, null)]) tracks.push(x), rows.push(new Float32Array(x.size * frames)), moved.push(true)
    }
    tracks.forEach((t, i) => {
      const v = t.read(s), at = f * t.size
      rows[i].set(v as Float32Array, at)
      if (!moved[i]) for (let k = 0; k < t.size; k++) if (Math.abs(v[k] - t.still[k]) > 1e-6) { moved[i] = true; break }
    })
    // Lo que ocupa, cada pocos fotogramas: es para encuadrar
    if (f % Math.max(1, Math.floor(frames / 24)) === 0 || f === frames - 1) for (const id of ids) {
      const o = s.objects.get(id)
      if (!o || o.kind !== "mesh" || !o.mesh || !isShown(s, o)) continue
      const b = roomOf(s, o, few)
      if (boxValid(b)) box = box ? boxUnion(box, b) : b
    }
  }
  // Solo lo que cambia de cómo está en el documento
  const reels: Reel[] = [], parts: Float32Array[] = []
  let at = 0
  tracks.forEach(({ id, what, size, names }, i) => {
    if (!moved[i]) return
    reels.push({ id, what, size, at, ...(names ? { names } : {}) })
    parts.push(rows[i])
    at += rows[i].length
  })
  const data = parts.length ? new Float32Array(at) : REST
  let n = 0
  for (const p of parts) data.set(p, n), (n += p.length)
  return { length, fps: (frames - 1) / length, frames, box, reels, data, shapes, extras }
}
