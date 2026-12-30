// Vínculo de las mallas con sus esqueletos: calcular los pesos, llevar la pose de un esqueleto a sus mallas y
// mantenerlo todo coherente después de cada operación (sin que nadie tenga que acordarse de «volver a vincular»).
//
// Un vínculo (`Skin`) guarda la matriz que lleva la malla a la vez del esqueleto tal como estaban al vincular
// (vínculo = mundo_esqueleto⁻¹ · mundo_malla), los pesos sobre la malla EN REPOSO (con modificadores) y las matrices
// de piel de la pose actual. Sin pose, no hay matrices: la malla se ve en reposo y no cuesta nada.

import { laterWith, memo, promise, recipeOf } from "../core/memo.ts"
import { brief } from "../core/rest.ts"
import { shared } from "../core/shared.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { type State, type Obj, isShown, midwaysOf, neutralMesh, restMesh, worldMatrix } from "../core/doc.ts"
import { allLinks, modsKey } from "../core/modifiers.ts"
import type { Tx } from "../core/ops.ts"
import { type Morphs, cleanOn, drivenBy } from "../core/morph.ts"
import { type Clip, type RigDef, type Skin, type Pose, type BonePose, reskin, sampleMorphs, skinMatrices } from "./rig.ts"
import { probeOf } from "../query/probe.ts"
import { playPose } from "./play.ts"
import { lazily } from "../core/lazy.ts"

const weightsLater = lazily(import.meta.url)<typeof import("./weights.ts")>("./weights.ts")

const EPS = 1e-9

/** ¿Deja este hueso tal como está en reposo? */
export function isRestBone(p: BonePose | undefined): boolean {
  if (!p) return true
  if (p.q && (Math.abs(p.q[0]) > EPS || Math.abs(p.q[1]) > EPS || Math.abs(p.q[2]) > EPS)) return false
  if (p.t && (Math.abs(p.t[0]) > EPS || Math.abs(p.t[1]) > EPS || Math.abs(p.t[2]) > EPS)) return false
  if (p.s !== undefined && Math.abs(p.s - 1) > EPS) return false
  return true
}

/** ¿Es la pose el reposo (ningún hueso girado, movido ni escalado)? */
export const isRestPose = (pose: Pose): boolean => Object.values(pose).every(isRestBone)

/** Quita de una pose los huesos que están en reposo (así se guarda y se compara más corta). */
export function cleanPose(pose: Pose): Pose {
  const out: { [bone: string]: BonePose } = {}
  for (const [name, p] of Object.entries(pose)) if (!isRestBone(p)) out[name] = p
  return out
}

const matsCache = new WeakMap<RigDef, Float32Array | null>()

/** Matrices de piel de la pose actual de un esqueleto; undefined si está en reposo. Memorizado por esqueleto. */
export function poseMats(rig: RigDef): Float32Array | undefined {
  let m = matsCache.get(rig)
  if (m === undefined) {
    m = isRestPose(rig.pose) ? null : skinMatrices(rig.bones, rig.pose)
    matsCache.set(rig, m)
  }
  return m ?? undefined
}

const keyCache = new WeakMap<RigDef, string>()

/** Firma de los huesos (nombres, padres y reposo): cambia cuando se editan los huesos, no cuando se posan. */
export function bonesKey(rig: RigDef): string {
  let k = keyCache.get(rig)
  if (k === undefined) {
    const r = (v: number) => Math.round(v * 1e6)
    // Los sueltos del final no cambian nada de lo de los demás: ponerlos no obliga a vincular otra vez
    let last = rig.bones.length
    while (last > 0 && rig.bones[last - 1].apart) last--
    k = rig.bones.slice(0, last).map((b) => `${b.name}<${b.parent ?? ""}:${b.head.map(r).join(",")}:${b.tail.map(r).join(",")}${b.rigid ? "!" : ""}${b.apart ? "~" : ""}`).join("|")
    keyCache.set(rig, k)
  }
  return k
}

/** Matriz de vínculo: espacio local de la malla → espacio del esqueleto, tal como están ahora. */
export function bindMatrix(state: State, mesh: Obj, rigObj: Obj): Mat4 {
  return m4.mul(m4.invert(worldMatrix(state, rigObj)), worldMatrix(state, mesh))
}

/** Lleva un array de puntos xyz con una matriz. */
function transformPoints(P: ArrayLike<number>, M: Mat4, out: { [i: number]: number }): void {
  for (let i = 0; i + 2 < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    out[i] = M[0] * x + M[4] * y + M[8] * z + M[12]
    out[i + 1] = M[1] * x + M[5] * y + M[9] * z + M[13]
    out[i + 2] = M[2] * x + M[6] * y + M[10] * z + M[14]
  }
}

/**
 * Calcula el vínculo de una malla con un esqueleto. `auto` deduce los pesos de la forma (cercanía a los huesos,
 * descartando los que quedan al otro lado de la superficie, y suavizado sobre la malla); `rigid` lo ata todo a un
 * hueso (el pedido o el más cercano al centro de la malla).
 */
export function computeSkin(state: State, mesh: Obj, rigObj: Obj, mode: "auto" | "rigid", bone?: string, smooth?: number, without?: readonly string[], later = false, full = true): Skin {
  const rig = rigObj.rig!
  const rest = neutralMesh(mesh)
  const B = bindMatrix(state, mesh, rigObj)
  const nv = rest.nv
  let weights: Weights, recipe: Recipe | null = null
  // Los que tiran de la piel, y su sitio en la lista
  // «hueso» quita ese y todo lo que cuelga de él; «=hueso», ese y nada más; «+hueso» hace que tire aunque sea de los sueltos
  const marked = (c: string): string[] => (without ?? []).filter((n) => n.startsWith(c)).map((n) => n.slice(1)), alone = marked("="), called = new Set(marked("+")), out = new Set((without ?? []).filter((n) => !/^[=+]/.test(n)))
  for (const b of rig.bones) if (b.parent !== null && out.has(b.parent)) out.add(b.name)
  for (const n of alone) out.add(n)
  const pulls = rig.bones.flatMap((b, i) => ((b.apart && !called.has(b.name)) || out.has(b.name) ? [] : [i])), skinned = pulls.map((i) => rig.bones[i])
  let used: string | undefined
  if (mode === "rigid") {
    let bi = bone ? rig.bones.findIndex((b) => b.name === bone) : -1
    if (bi < 0) {
      const bb = rest.bbox()
      const c: Vec3 = nv ? m4.point(B, [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]) : [0, 0, 0]
      bi = pulls[weightsLater().nearestBone(c, skinned)] ?? 0
    }
    used = rig.bones[bi]?.name
    weights = weightsLater().rigidWeights(nv, Math.max(0, bi))
  } else {
    recipe = { mesh: rest, sharp: mesh.smooth, bind: B, bones: skinned, pulls: pulls.length < rig.bones.length ? pulls : null, smooth }
    weights = later ? { idx: NONE, w: NONE_W } : weigh(recipe)
  }
  const skin: Skin = {
    rig: rigObj.id,
    mode,
    n: nv,
    idx: weights.idx,
    w: weights.w,
    bind: B,
    ...(used ? { bone: used } : {}),
    ...(mode === "auto" && full ? { full: rig.bones.length } : {}),
    ...(mode === "auto" && smooth !== undefined && smooth !== 2 ? { smooth } : {}), ...(mode === "auto" && without?.length ? { without: [...without] } : {}),
    key: bonesKey(rig),
    shape: shapeKey(mesh),
    ...(poseMats(rig) ? { mats: poseMats(rig) } : {}),
  }
  // Los pesos de lo que se vuelve a vincular solo se calculan si alguien los mira: a menudo el paso siguiente cambia otra vez los huesos
  if (later && recipe) promise(skin, "pesos", recipe)
  return skin
}
const NONE = new Uint16Array(0), NONE_W = new Float32Array(0)

type Weights = { idx: Uint16Array; w: Float32Array }
/** De qué salen unos pesos automáticos. `pulls`: qué hueso del esqueleto es cada uno de `bones`, si no son todos. */
type Recipe = { mesh: PolyMesh; sharp: number; bind: Mat4; bones: RigDef["bones"]; pulls: number[] | null; smooth: number | undefined }
const weighed = new WeakMap<Recipe, Weights>()
function weigh(r: Recipe): Weights {
  let got = weighed.get(r)
  if (!got) {
    got = memo("pesos", r, () => {
      const { mesh, bind, bones, pulls, smooth } = r, P = new Float64Array(mesh.nv * 3), tri = trianglesOf(mesh, r.sharp), T = new Float32Array(tri.positions.length)
      transformPoints(mesh.P, bind, P)
      transformPoints(tri.positions, bind, T)
      const made = weightsLater().autoWeights(P, bones, { triangles: T, FO: mesh.FO, FV: mesh.FV, smooth })
      if (pulls) for (let i = 0; i < made.idx.length; i++) made.idx[i] = pulls[made.idx[i]] ?? 0
      return { idx: made.idx, w: made.w }
    })
    weighed.set(r, (got = { idx: shared(got.idx), w: shared(got.w) }))
  }
  return got
}
laterWith("pesos", {
  make: (r: Recipe, ready) => {
    if (ready) weighed.set(r, ready as Weights)
    return { idx: () => weigh(r).idx, w: () => weigh(r).w }
  },
  ready: (r: Recipe) => weighed.get(r),
})

/** ¿Es seguro que ese hueso no tira de esta malla? Si los pesos están por calcular se sabe por los huesos de los que van a salir; si no se sabe, no. */
export function neverPulls(sk: Skin, bone: number): boolean {
  const from = recipeOf(sk, "w") as Recipe | undefined
  return !!from?.pulls && !from.pulls.includes(bone)
}

/** Un vínculo con unos pesos ya sabidos: los de la piel que hay debajo de una prenda. `bind`: de la malla al esqueleto. */
export const ownWeights = (mesh: Obj, rigObj: Obj, { idx, w }: { readonly idx: Uint16Array; readonly w: Float32Array }, bind: Mat4, { full, mid }: Pick<Skin, "full" | "mid"> = {}): Skin => {
  const rig = rigObj.rig!, mats = poseMats(rig)
  return { rig: rigObj.id, mode: "own", n: neutralMesh(mesh).nv, idx, w, bind, ...(full ? { full: rig.bones.length, ...(mid ? { mid } : {}) } : {}), key: bonesKey(rig), shape: shapeKey(mesh), ...(mats ? { mats } : {}) }
}

const placedCache = brief<PolyMesh, { key: string; mesh: PolyMesh }>()
/** Una malla llevada al esqueleto, la misma mientras no cambien: a una prenda le siguen veinte, y cada una rehacía su árbol. */
function placed(m: PolyMesh, B: Mat4): PolyMesh {
  const key = Array.from(B).join()
  let hit = placedCache.get(m)
  if (hit?.key !== key) placedCache.set(m, (hit = { key, mesh: m.transformed(B) }))
  return hit!.mesh
}

/** Un vínculo con los pesos de otra malla del mismo esqueleto: los de su superficie en el punto más cercano. `whole`: toda la pieza con los del punto que tenga más cerca. */
export function skinLike(state: State, mesh: Obj, rigObj: Obj, like: Obj, whole: boolean, without: readonly string[] = []): Skin {
  const B = bindMatrix(state, mesh, rigObj), rest = neutralMesh(mesh), from = placed(neutralMesh(like), like.skin!.bind as Mat4), to = rest.transformed(B)
  // Lo que lleve un hueso apartado pasa al más cercano por encima que no lo esté
  const { bones } = rigObj.rig!, out = new Set(without), at = new Map(bones.map((b, i) => [b.name, i]))
  const up = bones.map((_, i) => {
    let banned = -1
    for (let k = i; k >= 0; k = bones[k].parent === null ? -1 : at.get(bones[k].parent!)!) if (out.has(bones[k].name)) banned = k
    return banned < 0 ? i : bones[banned].parent === null ? banned : at.get(bones[banned].parent!)!
  })
  const moved = ({ idx, w }: { idx: Uint16Array; w: Float32Array }): { idx: Uint16Array; w: Float32Array } => {
    if (!out.size) return { idx, w }
    const I = new Uint16Array(idx.length), V = new Float32Array(w.length)
    for (let v = 0; v < idx.length; v += 4) {
      const sum = new Map<number, number>()
      for (let j = v; j < v + 4; j++) if (w[j] > 0) sum.set(up[idx[j]], (sum.get(up[idx[j]]) ?? 0) + w[j])
      ;[...sum].sort((a, b) => b[1] - a[1]).forEach(([b, x], j) => { I[v + j] = b; V[v + j] = x })
    }
    return { idx: I, w: V }
  }
  const { idx, w } = like.skin!, carried = (to: PolyMesh): Weights => memo("prestados", { from, idx, w, to }, () => weightsLater().carriedWeights(from, { idx, w }, to))
  // Lo que va ceñido gira alrededor de los mismos centros que la piel de debajo
  if (!whole) return ownWeights(mesh, rigObj, moved(carried(to)), B, { full: like.skin!.full, mid: midwaysOf(like)?.mid })
  const tri = trianglesOf(from, 180), probe = probeOf(tri), step = Math.max(1, Math.floor(to.nv / 400))
  let best: Vec3 = [0, 0, 0], far = Infinity
  for (let v = 0; v < to.nv; v += step) { const p: Vec3 = [to.P[v * 3], to.P[v * 3 + 1], to.P[v * 3 + 2]], n = probe.nearest(p), d = n ? v3.dist(n.point, p) : Infinity; if (d < far) { far = d; best = p } }
  const one = moved(carried(new PolyMesh([...best], [0], [], [], [], [""]))), all = { idx: new Uint16Array(to.nv * 4), w: new Float32Array(to.nv * 4) }
  for (let v = 0; v < to.nv; v++) { all.idx.set(one.idx.subarray(0, 4), v * 4); all.w.set(one.w.subarray(0, 4), v * 4) }
  return ownWeights(mesh, rigObj, all, B, { full: like.skin!.full, mid: midwaysOf(like)?.mid })
}

/** El vínculo con sus propios pesos después de cambiar la malla o los huesos. null si no se sabe de dónde venían. */
function ownSkin(base: State, o: Obj, rigObj: Obj): Skin | null {
  const sk = o.skin!, was = base.objects.get(o.id)?.skin?.w === sk.w ? base.objects.get(o.id)! : [...base.objects.values()].find((x) => x.skin?.w === sk.w), bones = base.objects.get(sk.rig)?.rig?.bones ?? rigObj.rig!.bones
  if (!was || neutralMesh(was).nv !== sk.n) return null
  const mesh = neutralMesh(o), before = neutralMesh(was), own = weightsLater().onBones(sk, bones, rigObj.rig!.bones), { mats: _old, full, mid, ...rest } = sk, mats = poseMats(rigObj.rig!)
  return { ...rest, ...(mesh.nv === before.nv && mesh.FV === before.FV ? { idx: own.idx, w: own.w } : weightsLater().carriedWeights(before, own, mesh)), n: mesh.nv, ...(full ? { full: rigObj.rig!.bones.length, ...(mid && own.idx === sk.idx ? { mid } : {}) } : {}), key: bonesKey(rigObj.rig!), shape: shapeKey(o), ...(mats ? { mats } : {}) }
}

const prints = new WeakMap<PolyMesh, string>()
/** Un número que cambia si cambian los vértices o las caras de una malla. */
function print(m: PolyMesh): string {
  let k = prints.get(m)
  if (k === undefined) {
    let a = 2166136261, b = 5381
    const add = (w: Uint32Array | Int32Array) => {
      for (let i = 0; i < w.length; i++) {
        a = Math.imul(a ^ w[i], 16777619)
        b = (Math.imul(b, 33) + w[i]) | 0
      }
    }
    add(new Uint32Array(Float64Array.from(m.P).buffer))
    add(Int32Array.from(m.FV))
    prints.set(m, (k = `${m.nv}.${a >>> 0}.${b >>> 0}`))
  }
  return k
}

/**
 * Lo que tiene que seguir igual para que los pesos sirvan: el vértice número 7 tiene que ser el mismo. Mover vértices
 * de la malla base no lo cambia; mover la herramienta de un corte vivo o las copias de un array, sí.
 */
const shapeKey = (o: Obj): string => (allLinks(o.modifiers).length ? print(neutralMesh(o)) : modsKey(o.modifiers))

/** El mismo vínculo después de meter una matriz X dentro de la malla (p' = X · p): vínculo' = vínculo · X⁻¹. */
export function rebaseSkin(skin: Skin, X: Mat4): Skin {
  return { ...skin, bind: m4.mul(skin.bind as Mat4, m4.invert(X)) }
}

function sameMats(a: Float32Array | undefined, b: Float32Array | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-7) return false
  return true
}

/**
 * Repaso tras cada operación (lo llama `execute`):
 *  · una malla cuyo esqueleto ya no existe se suelta (y queda en reposo);
 *  · si la malla cambió de nº de vértices o los huesos cambiaron, se vuelve a vincular con el mismo modo;
 *  · las matrices de piel siguen a la pose actual de su esqueleto.
 * Todo lo que hace lo cuenta en `warnings`.
 */
export function reconcileSkins(tx: Tx, base: State): void {
  const warn = (s: string) => {
    if (!tx.warnings.includes(s)) tx.warnings.push(s)
  }
  for (const x of [...tx.objects.values()]) {
    if (!x.skin) continue
    // La piel que apartaba una prenda que ya no está vuelve a su sitio
    if (x.morphs && !coveredBy(tx.state, x.morphs)) tx.update(x.id, { morphs: undefined })
    const o = tx.objects.get(x.id)!, sk = o.skin!, rigObj = tx.objects.get(sk.rig)
    if (!o.mesh || !rigObj || rigObj.kind !== "rig" || !rigObj.rig) {
      tx.update(o.id, { skin: undefined })
      warn(`«${o.id}» se ha soltado del esqueleto «${sk.rig}», que ya no existe: queda en reposo.`)
      continue
    }
    const rig = rigObj.rig
    const nv = restMesh(o).nv
    const before = base.objects.get(o.id)
    const edited = !!before?.skin && before.mesh !== o.mesh
    if (edited && sk.mats) warn(`«${o.id}» está posado: la edición de malla se hizo sobre su forma en reposo (la que da rig.pose { target: "${rigObj.id}", reset: true }).`)
    const lostBone = sk.mode === "rigid" && sk.bone !== undefined && !rig.bones.some((b) => b.name === sk.bone)
    // Un vínculo recién leído no trae firma: vale la de su forma antes del lote
    const shape = shapeKey(o), made = sk.shape ?? (before?.skin === sk ? shapeKey(before) : shape), reshaped = sk.n !== nv || (sk.mode !== "rigid" && made !== shape)
    if (reshaped || sk.key !== bonesKey(rig) || lostBone) {
      const kept = sk.mode === "own" ? ownSkin(base, o, rigObj) : null, fresh = kept ?? computeSkin(tx.state, o, rigObj, sk.mode === "own" ? "auto" : sk.mode, lostBone ? undefined : sk.bone, sk.smooth, sk.without, true, !!sk.full)
      tx.update(o.id, { skin: fresh })
      // Con sus pesos de siempre no hay nada que contar
      if (kept) continue
      warn(reshaped
        ? `«${o.id}» ha cambiado de forma${sk.n !== nv ? ` (${sk.n} → ${nv} vértices)` : ""}: se ha vuelto a vincular a «${rigObj.id}» (pesos ${sk.mode === "auto" ? "automáticos" : "rígidos"}).`
        : `Los huesos de «${rigObj.id}» han cambiado: se ha vuelto a vincular «${o.id}»${lostBone ? ` (su hueso «${sk.bone}» ya no existe: ahora sigue a «${fresh.bone}»)` : ""}.`)
      continue
    }
    if (o.morphs) {
      const morphs = drivenBy(coveredBy(tx.state, o.morphs) ?? o.morphs, rig.pose)
      if (morphs !== o.morphs) tx.update(o.id, { morphs })
    }
    const mats = poseMats(rig)
    if (!sameMats(sk.mats, mats)) {
      tx.update(o.id, { skin: reskin(sk, { shape: made, ...(mats ? { mats } : {}) }, "mats") })
    }
  }
}

/** Las formas clave según la ropa que se lleve ahora: sin las de una prenda que ya no está, y a cero las de una que no se ve. null: no queda ninguna. */
export function coveredBy(state: State, m: Morphs): Morphs | null {
  const names = Object.keys(m.keys).filter((k) => m.keys[k].worn)
  if (!names.length) return m
  const on = { ...m.on }, gone = new Set<string>()
  for (const k of names) { const o = state.objects.get(m.keys[k].worn!); if (!o) (gone.add(k), delete on[k]); else if (isShown(state, o)) on[k] = 1; else delete on[k] }
  const keys = gone.size ? Object.fromEntries(Object.entries(m.keys).filter(([k]) => !gone.has(k))) : m.keys
  if (!Object.keys(keys).length) return null
  return gone.size || names.some((k) => on[k] !== m.on[k]) ? { ...m, keys, on } : m
}

/** Lo que dice una animación de los pesos de una malla, sin tocar los que mandan los huesos. */
export const onFrom = (m: Morphs, said: { readonly [name: string]: number }): Morphs["on"] =>
  cleanOn(m.keys, { ...Object.fromEntries(Object.entries(m.on).filter(([k]) => m.keys[k]?.drive || m.keys[k]?.worn)), ...Object.fromEntries(Object.entries(said).filter(([k]) => !m.keys[k]?.drive && !m.keys[k]?.worn)) })

/** Las formas clave de una malla en un instante de una animación: lo que dice la animación y lo que mandan los huesos. */
export function morphsAt(m: Morphs, mesh: string, rig: RigDef, clip: Clip, t: number): Morphs {
  const said = sampleMorphs(clip, t)[mesh]
  return drivenBy(said ? { ...m, on: onFrom(m, said) } : m, playPose(rig, clip, t))
}

/** El estado en un instante de una animación: la pose y los gestos. */
export const stateAt = (state: State, rigId: string, clip: Clip, t: number): State => {
  const rig = state.objects.get(rigId)?.rig
  return rig ? stateWithPose(state, rigId, playPose(rig, clip, t), sampleMorphs(clip, t)) : state
}

/** Estado con un esqueleto en otra pose (y sus mallas siguiéndola), sin tocar el documento: para fotogramas. */
export function stateWithPose(state: State, rigId: string, pose: Pose, morphs: ReturnType<typeof sampleMorphs> = {}): State {
  const rigObj = state.objects.get(rigId)
  if (!rigObj?.rig) return state
  const objects = new Map(state.objects)
  for (const o of posedWith(rigObj as Obj & { rig: RigDef }, skinnedBy(state, rigId), pose, morphs)) objects.set(o.id, o)
  return { ...state, objects }
}

/** Un esqueleto en otra pose y las mallas que lo siguen, en ese orden. */
export function posedWith(rigObj: Obj & { rig: RigDef }, meshes: readonly Obj[], pose: Pose, morphs: ReturnType<typeof sampleMorphs> = {}): Obj[] {
  const rig: RigDef = { ...rigObj.rig, pose }, mats = poseMats(rig)
  return [{ ...rigObj, rig }, ...meshes.map((o) => {
    const { mats: _old, ...rest } = o.skin!
    const put = o.morphs && drivenBy(morphs[o.id] ? { ...o.morphs, on: onFrom(o.morphs, morphs[o.id]) } : o.morphs, pose)
    return { ...o, skin: mats ? { ...rest, mats } : rest, ...(put ? { morphs: put } : {}) }
  })]
}

/** Las mallas vinculadas a un esqueleto. */
export const skinnedBy = (state: State, rigId: string): Obj[] => [...state.objects.values()].filter((o) => o.skin?.rig === rigId)
