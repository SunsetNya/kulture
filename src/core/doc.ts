// El documento: la única fuente de verdad de una escena de Kulture.
// Los objetos son registros inmutables: para cambiar uno se sustituye por otro. Así cada entrada del historial
// es solo un mapa de referencias (deshacer no copia mallas) y el visor sabe qué cambió comparando `rev`.

import { shared } from "./shared.ts"
import { type Shared, sharedOut, withMidways } from "../rig/midway.ts"
import type { ForceDef } from "./force.ts"
import type { Role, VisibleTo } from "./seers.ts"
import type { Flow } from "./flow.ts"
import { type Vec3, type Mat4, type Box, m4, emptyBox, boxUnion, boxGrow, boxValid } from "../math/vec.ts"
import { PolyMesh, trianglesOf, toTriangles } from "../mesh/mesh.ts"
import { TriBuffers } from "../mesh/triangles.ts"
import { gestured } from "../mesh/gesture.ts"
import { lazily } from "./lazy.ts"
import { extreme } from "../mesh/extremes.ts"
import { type CurveDef, type Walk, placeRoute, routeOf, walk } from "../mesh/curve.ts"
import { type UV, transferUV } from "../mesh/uv.ts"
import { type Sheet, type Sheets, byCorner, carrySheet, carrySheets } from "../mesh/sheets.ts"
import { KultureError, suggest } from "./errors.ts"
import { common, madeOf, offer } from "./common.ts"
import { gid, nextRev } from "./ident.ts"
import { type Modifier, type Trouble, bakedMods, evaluate, modsKey } from "./modifiers.ts"
export { nextRev }
import type { ClayDef } from "../clay/sdf.ts"
import type { Layer, MaterialExtra, Pieces } from "../tex/types.ts"
import type { DrawnLook } from "../draw/pens.ts"
import { type Slopes, slopesOf } from "../rig/slopes.ts"
import { type Pull, type RigDef, type Skin, applySkin, samePull, skinReach, skinTriangles, weightsWait } from "../rig/rig.ts"
import { type Morphs, anyOn, morphBetween, morphed, turnMorphs } from "./morph.ts"
import { turnTake } from "./take.ts"
import type { Component } from "./component.ts"
import type { Motion } from "./motion.ts"
import { type LightDef, type VolumeDef, type CameraDef, type SceneSettings, DEFAULT_SCENE } from "./scene.ts"
import { type Derived, clear, derived, woken } from "./attic.ts"
import { totalmem } from "node:os"

/**
 * Cómo se hizo una malla: con qué operación y qué medidas. Mientras nadie la edite a mano se puede rehacer con otras (mesh.remake) y, si va por
 * una curva de la escena, la sigue.
 */
export type Source = {
  readonly op: string
  readonly params: Readonly<Record<string, unknown>>
  /** Qué punto suyo se queda en su sitio si cambia de medidas: el que se usó al colocarla. */
  readonly hold: string
  /** La curva por la que va: su forma, la matriz con la que se trajo hasta la malla, y dónde estaban las dos la última vez que se miró. */
  readonly guide?: { readonly id: string; readonly curve: CurveDef; readonly matrix: Mat4; readonly world: Mat4; readonly own: Mat4 }
  /** La malla se ha cambiado después a mano: ya no sale solo de aquí. */
  readonly edited?: true
}

export type Obj = {
  readonly id: string
  readonly name: string
  /** Unas partículas ("particles") llevan malla y materiales, pero no son una cosa: nada choca con ellas, se apoya en ellas ni las encuadra. */
  readonly kind: "mesh" | "empty" | "light" | "camera" | "rig" | "volume" | "curve" | "particles"
  readonly parent: string | null
  /** Posición, rotación (Euler XYZ en grados) y escala, relativas al padre. */
  readonly t: Vec3
  readonly r: Vec3
  readonly s: Vec3
  readonly visible: boolean
  /** Está en una colección apagada (core/collections.ts). Lo pone solo el motor. */
  readonly off?: true
  /** Quién lo ve y quién no, y qué papel hace en la imagen (seers.ts). Sin decir, lo de cualquier cosa. */
  readonly visibleTo?: VisibleTo
  readonly role?: Role
  /** Malla base (la que editan las operaciones). La que se ve es la evaluada, con los modificadores. */
  readonly mesh?: PolyMesh
  /** De dónde salió la malla, si es de las que se hacen con medidas. */
  readonly source?: Source
  /** Si el objeto es de arcilla: sus piezas. La malla base se genera de aquí y no se edita a mano hasta hornearla. */
  readonly clay?: ClayDef
  /**
   * Matriz local → espacio de patrón de las texturas (sin ella, identidad). Las operaciones que meten una matriz
   * dentro de la malla (aplicar transformación, duplicar en espejo, emparentar) la actualizan para que vetas,
   * manchas y degradados no salten de sitio.
   */
  readonly texFrame?: Mat4
  /**
   * Una tela recuerda la superficie plana de la que salió: `P`, dónde estaba cada vértice. Las texturas se calculan
   * ahí, así que rayas y trama siguen los pliegues. Vale mientras la malla conserve sus caras (`FV` es la misma lista).
   */
  readonly pattern?: { readonly P: ArrayLike<number>; readonly FV: Int32Array }
  /** Las UV que traía un modelo importado (dos por esquina de cara). Tras cada operación se rehacen si cambian las caras. */
  readonly uv?: UV
  /**
   * Marcas: por nombre, un número por vértice, casi siempre de 0 a 1 (dónde hay nieve, dónde está mojado). Las leen los materiales con la máscara { mark }.
   * Valen mientras la malla conserve sus caras, como `pattern`.
   */
  readonly marks?: { readonly FV: Int32Array; readonly of: Readonly<Record<string, Float32Array>> }
  /** Lo que lleva pintado: juegos de color por vértice y juegos de UV de más, por su nombre (src/mesh/sheets.ts). Si cambian sus caras se pasa a las nuevas. */
  readonly sheets?: Sheets
  /** Si el objeto es una luz o una cámara: sus datos. Miran hacia su -Z local. */
  readonly light?: LightDef
  readonly camera?: CameraDef
  /** Si el objeto es humo, una nube o fuego: su receta. */
  readonly volume?: VolumeDef
  /** Si es un objeto vacío que empuja: viento, remolino, imán… (core/force.ts). */
  readonly force?: ForceDef
  /** Si el objeto es una curva: sus puntos y cómo pasa por ellos. */
  readonly curve?: CurveDef
  /** Si el objeto es un esqueleto: sus huesos, su pose actual, sus poses guardadas y sus animaciones. */
  readonly rig?: RigDef
  /** Si la malla está vinculada a un esqueleto: sus pesos y las matrices de la pose actual. */
  readonly skin?: Skin
  /** Formas clave (gestos, músculos): cuánto mueve cada una los vértices de la malla base, y cuánto está puesta cada una. */
  readonly morphs?: Morphs
  /** Si es un líquido que cae: su superficie en cada fotograma. `mesh` es cómo queda al final. */
  readonly flow?: Flow
  /** Si es un componente (un grupo hecho por un guion con parámetros): su receta, sus valores y cómo salió cada pieza. */
  readonly component?: Component
  /** Cómo se mueve en el tiempo. Lo de arriba (sitio, luz, cámara…) es de donde parte. */
  readonly motion?: Motion
  readonly modifiers: readonly Modifier[]
  /** Materiales por ranura: las caras apuntan a una ranura. */
  readonly materials: readonly string[]
  /** Ángulo de suavizado: aristas más cerradas que esto se ven marcadas. 0 = facetado, 180 = todo suave. */
  readonly smooth: number
  readonly tags: readonly string[]
  /** Agente que lo creó. */
  readonly by: string
  /** Sube con cada cambio del objeto. */
  readonly rev: number
  /** Sube solo cuando cambia la geometría que se ve. */
  readonly meshRev: number
}

export type Material = {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly metallic: number
  readonly roughness: number
  readonly emissive: string
  readonly emissiveStrength: number
  readonly opacity: number
  /** Vidrio: 0 opaco, 1 deja pasar la luz refractándola. */
  readonly transmission?: number
  /** Índice de refracción (vidrio 1.5, agua 1.33, diamante 2.4). */
  readonly ior?: number
  /** Capas procedurales, de abajo arriba: cada una cambia propiedades donde su máscara lo dice. */
  readonly layers?: readonly Layer[]
  /** En qué piezas se corta (tablas, partes de un mueble…). Ver Pieces en src/tex/types.ts. */
  readonly pieces?: Pieces
  /** Receta de la biblioteca de la que salió, si salió de una. */
  readonly preset?: string
  /** Cómo se ve dibujado (render { drawn: true }): su sombra y su tinta. */
  readonly drawn?: DrawnLook
  /** Cómo cambia en el tiempo: una pantalla que se enciende. */
  readonly motion?: Motion
  /** Sube con cada cambio del material (para saber cuándo hay que volver a hornear o a compilar). */
  readonly rev?: number
} & Readonly<MaterialExtra>

export type State = {
  readonly objects: ReadonlyMap<string, Obj>
  readonly materials: ReadonlyMap<string, Material>
  /** Entorno, fondo, suelo, exposición y cámara activa. */
  readonly scene: SceneSettings
}

export type HistoryEntry = {
  seq: number
  state: State
  label: string
  agent: string
  time: number
  ops: string[]
  /** Un paso que deshace (o rehace) otro anterior del mismo agente, con trabajo de los demás por medio: su número. */
  undoes?: number
  redoes?: number
}

/** Material de los objetos que aún no tienen ninguno: arcilla azul verdosa, como una maqueta de escultor. */
export const DEFAULT_MATERIAL: Material = {
  id: "default", name: "default", color: "#8ccdd6", metallic: 0, roughness: 0.7, emissive: "#000000", emissiveStrength: 0, opacity: 1, rev: 0,
}

const weights = new WeakMap<State, number>()
/** Lo que ocupan las formas de un estado, en bytes: cada lista, una vez. */
export function weightOf(state: State): number {
  let sum = weights.get(state)
  if (sum !== undefined) return sum
  const seen = new Set<unknown>()
  sum = 0
  for (const o of state.objects.values())
    for (const l of [...(o.mesh?.lists() ?? []), o.pattern?.P, o.uv?.data, ...Object.values(o.marks?.of ?? {}), ...Object.values(o.sheets?.of ?? {}).map((s) => s.data), ...(o.skin && !weightsWait(o.skin) ? [o.skin.idx, o.skin.w] : []), ...Object.values(o.morphs?.keys ?? {}).flatMap((k) => [k.at, k.d]), ...(o.morphs?.take?.frames ?? []), o.volume?.film?.data]) {
      if (!l || seen.has(l)) continue
      seen.add(l)
      sum += ArrayBuffer.isView(l) ? l.byteLength : (l as readonly number[]).length * 8
    }
  weights.set(state, sum)
  return sum
}

/** Un número por malla: dos objetos con el mismo número comparten la malla. */
export const meshId = (m: PolyMesh): number => gid(m)

type Posed<T> = { of: Pull; out: T; /** En qué vuelta se usó por última vez. */ turn: number }
/** Las listas de poses guardadas (sin sujetarlas: si se va la malla, se van), y por qué vuelta va el rodaje. */
const poseLists = new Set<WeakRef<Posed<unknown>[]>>()
let poseTurn = 0
/**
 * Un rodaje ha acabado un fotograma: las poses que no se han usado ni en este ni en el anterior no van a volver, y se
 * sueltan. Sin esto, dos segundos de un personaje con ropa y pelo se comían 11 GB.
 */
export function letPosesGo(): void {
  poseTurn++
  for (const ref of poseLists) {
    const list = ref.deref()
    if (list) for (let i = list.length - 1; i >= 0; i--) if (list[i].turn < poseTurn - 1) list.splice(i, 1)
    if (!list) poseLists.delete(ref)
  }
}
/** Cuántas poses hay guardadas ahora mismo (para las pruebas). */
export const posesKept = (): number => [...poseLists].reduce((n, r) => n + (r.deref()?.length ?? 0), 0)
/**
 * Lo calculado para las últimas poses de una malla: diez copias de un personaje pueden estar cada una en la suya. Se
 * guardan más cuanto más ligera es (`size`, números que ocupa cada una).
 */
function posed<T>(cache: Derived<object, Posed<T>[]>, rest: object, sk: Skin, size: number, make: () => T): T {
  let list = cache.get(rest)
  if (!list) (cache.set(rest, (list = [])), poseLists.add(new WeakRef(list as Posed<unknown>[])))
  let hit = list.find((c) => samePull(c.of, sk))
  if (!hit) {
    if (list.length >= Math.min(64, Math.max(4, 2e7 / size))) list.shift()
    list.push((hit = { of: { mats: sk.mats, w: sk.w, idx: sk.idx, bind: sk.bind }, out: make(), turn: poseTurn }))
  }
  hit.turn = poseTurn
  return hit.out
}
const posedCache = derived<object, Posed<PolyMesh>[]>()

/**
 * Malla que se ve: la base con sus modificadores y, si está vinculada a un esqueleto, deformada por su pose.
 * Los pesos son de la malla con modificadores: si su geometría cambia después de vincular, deja de coincidir el
 * nº de vértices y se devuelve sin deformar hasta que se vuelva a vincular (rig.bind).
 */
export function evaluatedMesh(o: Obj): PolyMesh {
  const m = restMesh(o)
  if (!o.skin?.mats || o.skin.n !== m.nv) return m
  const sk = flexed(o)!
  return posed(posedCache, m, sk, m.P.length, () => m.withPositions(common(sk.mats!, `pose ${pullKey(m, sk)}`, () => applySkin(m.P, sk))))
}

const midCache = derived<Float32Array, { idx: Uint16Array; P: PolyMesh["P"]; bind: string; full: number; mid: Skin["mid"]; out: Shared | null }[]>(), midMats = new WeakMap<Float32Array, { of: Shared; out: Float32Array }[]>(), flexedCache = new WeakMap<Skin, { P: PolyMesh["P"]; out: Skin }>()
/** Los pasos intermedios de la piel de un objeto (rig/midway.ts); null si no los lleva. */
export function midwaysOf(o: Obj): Shared | null {
  const sk = o.skin!, m = neutralMesh(o)
  if (!sk.full || m.nv !== sk.n) return null
  const { w, idx, full, mid } = sk, bind = sk.bind.join(), list = midCache.get(w) ?? []
  let hit = list.find((h) => h.idx === idx && h.P === m.P && h.bind === bind && h.full === full && h.mid === mid)
  if (!hit) {
    const made = sharedOut(m, { idx, w }, full, sk.bind, mid)
    midCache.set(w, [...list.slice(-3), (hit = { idx, P: m.P, bind, full, mid, out: made && { ...made, idx: shared(made.idx), w: shared(made.w) } })])
  }
  return hit.out
}
/** El vínculo tal como dobla la malla: con sus pesos repartidos entre huesos y pasos, y las matrices de unos y otros. Quien pregunte de qué hueso es un punto mira `o.skin`. */
export function flexed(o: Obj): Skin | undefined {
  const sk = o.skin
  if (!sk?.full || sk.mode === "rigid") return sk
  // Una malla editada con sus mismos pesos es otra cuenta
  const { P } = neutralMesh(o), known = flexedCache.get(sk)
  if (known?.P === P) return known.out
  const of = midwaysOf(o)
  let out = sk
  if (of) {
    out = { ...sk, idx: of.idx, w: of.w }
    if (sk.mats) {
      const list = midMats.get(sk.mats) ?? []
      let m = list.find((x) => x.of === of)
      if (!m) midMats.set(sk.mats, [...list, (m = { of, out: shared(withMidways(sk.mats, of.bones, of.mid)) })])
      out = { ...out, mats: m.out }
    }
  }
  flexedCache.set(sk, { P, out })
  return out
}

/** De qué salen una malla posada y sus triángulos, además de las matrices de sus huesos. */
const pullKey = (m: PolyMesh, sk: Skin): string => `${gid(m)} ${gid(sk.w)} ${gid(sk.idx)} ${sk.bind.join()}`

/** ¿Está la malla deformada ahora mismo por la pose de un esqueleto? */
export const isPosed = (o: Obj): boolean => !!o.skin?.mats && !!o.mesh && o.skin.n === restMesh(o).nv

const shownCache = derived<object, Posed<TriBuffers>[]>()

const formCache = derived<PolyMesh, { flat: TriBuffers; out: TriBuffers }>()
/**
 * Triángulos de la malla en reposo, con sus formas clave. Cada cara se corta por la misma diagonal que en la neutra: así
 * cada esquina es la misma con un gesto y sin él, y no se mueven ni las UV ni las normales que se exportan.
 */
export function restTriangles(o: Obj): TriBuffers {
  const rest = restMesh(o)
  if (!isMorphed(o)) return trianglesOf(rest, o.smooth)
  const mesh = neutralMesh(o), flat = trianglesOf(mesh, o.smooth)
  if (mesh.FV.length !== rest.FV.length || mesh.nf !== rest.nf) return trianglesOf(rest, o.smooth)
  let hit = formCache.get(rest)
  if (hit?.flat !== flat) formCache.set(rest, (hit = { flat, out: gestured(rest, mesh, flat, o.smooth) }))
  return hit!.out
}
/** Los triángulos con una sola forma puesta entera, en el orden de la neutra; null si sus caras son otras. */
export function formTriangles(o: Obj, name: string): TriBuffers | null {
  const full = restTriangles({ ...o, morphs: { ...o.morphs!, on: { [name]: 1 } } })
  return full.triFace === trianglesOf(neutralMesh(o), o.smooth).triFace ? full : null
}
/** Hacia dónde mira cada esquina con esa forma puesta. */
export const formNormals = (o: Obj, name: string): Float32Array | null => formTriangles(o, name)?.normals ?? null

const tiltCache = derived<Float32Array, { idx: Uint16Array; corner: Uint32Array; out: Slopes | null }[]>()
const tiltName = (sk: Skin, tri: TriBuffers): string => `cuestas ${gid(sk.idx)} ${gid(tri.corner)}`
const tiltKnown = ({ w, idx }: Skin, { corner }: TriBuffers) => tiltCache.get(w)?.find((h) => h.idx === idx && h.corner === corner)
/** Cómo cambian los pesos de la piel de un objeto alrededor de cada esquina de `tri`, que son sus triángulos (los que se ven o los de su dibujo). Se mira sin gesto: así vale para todos. */
export function tiltOf(o: Obj, tri: TriBuffers): Slopes | null {
  const sk = flexed(o)!, hit = tiltKnown(sk, tri)
  if (hit) return hit.out
  const made = common(sk.w, tiltName(sk, tri), () => slopesOf(tri, calmPoints(o), sk.idx, sk.w) ?? {})
  return keepTilt(sk, tri, "at" in made ? (made as Slopes) : null)
}
/** Dónde está cada vértice de lo que se dobla, sin ningún gesto. */
function calmPoints(o: Obj): Float64Array {
  const rest = restMesh(o), calm = neutralMesh(o)
  return (calm.nv === rest.nv ? calm : rest).P
}
function keepTilt(sk: Skin, { corner }: TriBuffers, out: Slopes | null): Slopes | null {
  tiltCache.set(sk.w, [...(tiltCache.get(sk.w) ?? []).slice(-7), { idx: sk.idx, corner, out }])
  return out
}
/** ¿Se dobla de verdad con sus huesos? Lo que va entero con uno, no. */
export const bends = (o: Obj): boolean => isPosed(o) && o.skin!.mode !== "rigid"
/** Las cuestas que le faltan a un objeto, para que las haga otro hilo: cómo se llaman, con qué y a dónde van. null si no le faltan. */
export function tiltTodo(o: Obj): { name: string; tri: TriBuffers; P: Float64Array; idx: Uint16Array; w: Float32Array; adopt: (out: Slopes | null) => void } | null {
  if (!bends(o)) return null
  const sk = flexed(o)
  const tri = restTriangles(o), what = tiltName(sk!, tri)
  if (tiltKnown(sk!, tri) || madeOf(sk!.w, what)) return null
  return { name: `${gid(sk!.w)} ${what}`, tri, P: calmPoints(o), idx: sk!.idx, w: sk!.w, adopt: (out) => {
    if (out) offer(sk!.w, what, out)
    keepTilt(sk!, tri, out)
  } }
}

/**
 * Triángulos listos para dibujar tal como se ve el objeto. Con una pose, son los del REPOSO deformados uno a uno:
 * mismo orden y mismas esquinas, para que las UV y las texturas (que se calculan en reposo) no cambien al posar.
 */
export function shownTriangles(o: Obj): TriBuffers {
  const rest = restTriangles(o)
  if (!o.skin?.mats || o.skin.n !== restMesh(o).nv) return rest
  const sk = flexed(o)!
  return posed(shownCache, rest, sk, rest.P.length * 2, () => {
    const { positions, normals } = common(sk.mats!, `shown ${o.smooth} ${pullKey(restMesh(o), sk)}`, () => skinTriangles(rest.P, rest.N, rest.vert, sk, tiltOf(o, rest)))
    return rest.moved(positions, normals)
  })
}

/** ¿Tiene formas clave que casan con su malla? */
export const hasMorphs = (o: Obj): boolean => !!o.morphs && !!o.mesh && o.morphs.mesh.FV === o.mesh.FV
/** ¿Hay alguna puesta ahora mismo? */
export const isMorphed = (o: Obj): boolean => hasMorphs(o) && anyOn(o.morphs!)
/** Qué forma se ve, en un texto: dos objetos con el mismo se ven iguales. Sale de lo que la decide (la malla, sus modificadores, los gestos y la pose), no de haberla calculado. */
export function formOf(o: Obj): string {
  const mesh = String(gid(o.mesh!)), mods = o.modifiers.length ? `${modsKey(o.modifiers)}@${o.smooth}` : "", on = isMorphed(o) ? o.morphs! : null, sk = isPosed(o) ? o.skin! : null
  return mods || on || sk ? `${mesh}|${mods}|${on ? `${gid(on.keys)}${JSON.stringify(on.on)}${on.take && on.now !== undefined ? `${gid(on.take)}@${on.now}` : ""}` : ""}|${sk ? `${gid(sk.mats!)},${gid(sk.w)},${gid(sk.idx)},${sk.bind}${sk.full ? `,${sk.full}${sk.mid ? gid(sk.mid) : ""}` : ""}` : ""}` : mesh
}
/** ¿La doblan sus modificadores? Entonces su dibujo se calcula en la forma de antes: la veta sigue la curva. */
export const isBent = (o: Obj): boolean => !!o.mesh && o.modifiers.length > 0 && !!evaluate(o.mesh, o.modifiers, o.smooth).flat
/** ¿Se ve en otro sitio que donde se calculan sus texturas? (una pose, una forma clave, una tela, algo doblado) */
export const isMoved = (o: Obj): boolean => hasPattern(o) || isPosed(o) || isMorphed(o) || isBent(o)

/** ¿Lleva el objeto su patrón plano, y sigue casando con la malla? */
export const hasPattern = (o: Obj): boolean => !!o.pattern && !!o.mesh && o.pattern.FV === o.mesh.FV

const patternCache = derived<PolyMesh, { P: ArrayLike<number>; flat: () => PolyMesh }>()
/** La forma en la que se calculan las texturas de un objeto: su patrón plano si es una tela; si no, la malla en reposo y neutra, y antes de que la doblen sus modificadores. */
export function textureMesh(o: Obj): PolyMesh {
  const base = o.mesh
  if (!base) return PolyMesh.empty()
  let own: (() => PolyMesh) | undefined
  if (hasPattern(o)) {
    let hit = patternCache.get(base)
    if (!hit || hit.P !== o.pattern!.P) {
      const out = base.withPositions(o.pattern!.P)
      patternCache.set(base, (hit = { P: o.pattern!.P, flat: () => out }))
    }
    own = hit.flat
  }
  if (!o.modifiers.length) return own?.() ?? base
  const { mesh, flat } = evaluate(base, o.modifiers, o.smooth, own)
  return flat ? flat() : mesh
}
const flatCache = derived<TriBuffers, { mesh: PolyMesh; out: TriBuffers }>()
/** Una malla por triangular: con cuántos grados de suavizado, y qué triángulos hay que cortar igual. */
export type Cut = { mesh: PolyMesh; smooth: number; like: TriBuffers }
/** Los triángulos de `textureMesh`, si son unos que ya hay, o cómo hacerlos. */
function textureCut(o: Obj): TriBuffers | Cut {
  if (!hasPattern(o) && isBent(o)) {
    // Las caras de antes de doblarla, cortadas por las mismas diagonales
    const like = restTriangles(o), mesh = textureMesh(o), rest = restMesh(o)
    return mesh.nf !== rest.nf || mesh.FV.length !== rest.FV.length ? like : { mesh, smooth: o.smooth, like }
  }
  if (!hasPattern(o)) {
    const plain = neutralMesh(o), flat = trianglesOf(plain, o.smooth)
    // Con las mismas caras no hace falta ni mirar el gesto que lleve puesto
    if (restMesh(o).FV === plain.FV) return flat
    const rest = restTriangles(o)
    // Si no, un modificador que mira la forma (un bisel por ángulo) ha dado otras caras con el gesto puesto
    if (flat.triFace === rest.triFace) return flat
    if (plain.FV.length !== restMesh(o).FV.length) return rest
  }
  // Las caras del patrón, planas y cortadas por las mismas diagonales
  return { mesh: textureMesh(o), smooth: 0, like: restTriangles(o) }
}
/** Cómo se llaman entre lo común (common.ts). Salen de `mesh.P`: la malla de un patrón la hace cada hilo, pero sus puntos son los mismos en todos. */
const cutName = ({ mesh, smooth, like }: Cut): string => `dibujo ${gid(mesh.FV)} ${smooth} ${gid(like.triFace)}`
/** Triángulos de `textureMesh`, en el mismo orden y con las mismas esquinas que los que se ven (`shownTriangles`). */
export function textureTriangles(o: Obj): TriBuffers {
  const cut = textureCut(o)
  if (cut instanceof TriBuffers) return cut
  const hit = flatCache.get(cut.like)
  if (hit?.mesh === cut.mesh) return hit.out
  const { like } = cut, made = common(cut.mesh.P, cutName(cut), () => toTriangles(cut.mesh, cut.smooth, like))
  // La lista de caras es la misma que la de `like`, también si los ha hecho otro hilo: hay quien lo mira
  const out = made.triFace === like.triFace ? made : new TriBuffers(made.corner, made.vert, made.P, made.N, like.triFace, made.triMaterial)
  flatCache.set(cut.like, { mesh: cut.mesh, out })
  return out
}
/** Lo que queda por hacer para tener `textureTriangles`, por si se hace en otro hilo; null si nada. */
export function textureTodo(o: Obj): Cut | null {
  const cut = textureCut(o)
  return cut instanceof TriBuffers || flatCache.get(cut.like)?.mesh === cut.mesh || madeOf(cut.mesh.P, cutName(cut)) ? null : cut
}
/** Los que ha hecho otro hilo. */
export function adoptTextureTriangles(cut: Cut, out: TriBuffers): void {
  flatCache.set(cut.like, { mesh: cut.mesh, out })
  offer(cut.mesh.P, cutName(cut), out)
}
/** Dónde estaba cada vértice de la malla neutra antes de doblarla (o de coserla): lo que guarda un objeto al hornear sus modificadores. undefined si es la misma. */
export function flatOf(o: Obj): Obj["pattern"] {
  if (!hasPattern(o) && !isBent(o)) return undefined
  const mesh = neutralMesh(o), flat = textureMesh(o)
  return flat.P.length === mesh.P.length ? { P: flat.P, FV: mesh.FV } : undefined
}
const seaLater = lazily(import.meta.url)<typeof import("../mesh/sea.ts")>("../mesh/sea.ts")
const trods = new WeakMap<Morphs["keys"], { name: string; on: string; out: Float32Array }[]>()
/** Dónde se ha pisado (mesh.tread) hasta ahora: 1 en lo más hondo. */
function troddenMark({ mesh, keys, on }: Morphs, name: string): Float32Array {
  const own = Object.entries(keys).filter(([k]) => k.startsWith(`~${name} `)), now = own.map(([k]) => on[k] ?? 0).join(), hits = trods.get(keys) ?? [], hit = hits.find((x) => x.name === name && x.on === now)
  if (hit) return hit.out
  // Hacia abajo es hacia donde va lo que más se ha movido
  const all = new Float64Array(mesh.nv * 3), put = (to: Float64Array, w: (k: string) => number): void => { for (const [k, { at, d }] of own) { const u = w(k); if (u) for (let i = 0; i < at.length; i++) for (let c = 0; c < 3; c++) to[at[i] * 3 + c] += u * d[i * 3 + c] } }
  put(all, () => 1)
  let most = 0, v = 0
  for (let i = 0; i < mesh.nv; i++) { const l = Math.hypot(all[i * 3], all[i * 3 + 1], all[i * 3 + 2]); if (l > most) (most = l), (v = i) }
  const way = [0, 1, 2].map((c) => all[v * 3 + c] / (most * most || 1)), P = new Float64Array(mesh.nv * 3), out = new Float32Array(mesh.nv)
  put(P, (k) => on[k] ?? 0)
  for (let i = 0; i < mesh.nv; i++) out[i] = Math.min(1, Math.max(0, P[i * 3] * way[0] + P[i * 3 + 1] * way[1] + P[i * 3 + 2] * way[2]))
  trods.set(keys, [...hits.slice(-3), { name, on: now, out }])
  return out
}
/** Una marca de la malla de texturas de un objeto, un número por vértice, o null si no la lleva (o si sus caras ya son otras). */
export function markOf(o: Obj, name: string): Float32Array | null {
  const data = o.marks?.of[name]
  if (data) return o.mesh && textureMesh(o).FV === o.marks!.FV ? data : null
  // La espuma y las crestas de un mar salen del instante en que esté
  const trod = o.morphs && o.mesh && Object.keys(o.morphs.keys).some((k) => k.startsWith(`~${name} `)) ? troddenMark(o.morphs, name) : null
  if (trod) return trod
  const sea = o.modifiers.find((m) => m.type === "sea")
  return sea?.type === "sea" && o.mesh && textureMesh(o).FV === o.mesh.FV ? seaLater().seaMark(o.mesh, sea, name) : null
}
const uvCache = derived<PolyMesh, { data: Float32Array; out: Float32Array }>()
/** Las UV de la malla de texturas de un objeto (con sus modificadores), o null si no trae. */
export function uvOf(o: Obj): Float32Array | null {
  if (!o.uv || !o.mesh) return null
  const mesh = isBent(o) ? textureMesh(o) : neutralMesh(o)
  if (mesh.FV === o.uv.mesh.FV) return o.uv.data
  let hit = uvCache.get(mesh)
  if (hit?.data !== o.uv.data) uvCache.set(mesh, (hit = { data: o.uv.data, out: transferUV(o.mesh.FV === o.uv.mesh.FV ? o.mesh : o.uv.mesh, o.uv.data, mesh) }))
  return hit!.out
}

const sheetCache = derived<PolyMesh, Map<Float32Array, Sheet>>()
/** Una hoja (colores o UV de más) puesta en `mesh`, que es la del objeto con sus modificadores, o null si no la lleva. */
export function sheetOn(o: Obj, name: string, mesh: PolyMesh): Sheet | null {
  const s = o.sheets, own = s?.of[name]
  if (!s || !own || !o.mesh) return null
  if (mesh.FV === s.mesh.FV) return own
  let known = sheetCache.get(mesh)
  if (!known) sheetCache.set(mesh, (known = new Map()))
  let hit = known.get(own.data)
  if (!hit) known.set(own.data, (hit = carrySheet(s.mesh, own, mesh)))
  return hit
}
/** Los números de una hoja en la malla de texturas del objeto, esquina a esquina. */
export function cornersOfSheet(o: Obj, name: string): { data: Float32Array; wide: 2 | 4 } | null {
  const mesh = isBent(o) ? textureMesh(o) : neutralMesh(o), s = sheetOn(o, name, mesh)
  return s && { data: byCorner(s, mesh.FV), wide: s.wide }
}

/**
 * Lo que lleva encima una malla (sus modificadores, su patrón y sus UV) con una matriz ya metida en sus vértices, para que
 * se vea igual. Los modificadores que no admiten esa matriz (un bisel estirado, un espejo inclinado) quedan aplicados.
 */
export function bakedInto(o: Obj, m: Mat4): { mesh: PolyMesh; pattern: Obj["pattern"]; uv?: UV; sheets?: Sheets; marks?: Obj["marks"]; modifiers?: readonly Modifier[]; morphs?: Morphs } {
  const mods = o.modifiers.length ? bakedMods(o.modifiers, m) : o.modifiers
  if (!mods) {
    // Lo que estaba doblado recuerda, como una tela, la forma recta en la que se calcula su dibujo
    const uv = uvOf(o), mesh = neutralMesh(o), done: Obj = { ...o, mesh, modifiers: [], morphs: morphsThrough(o), uv: uv ? { data: uv, mesh } : undefined, sheets: o.sheets && carrySheets(o.sheets, mesh), pattern: flatOf(o) }
    return { ...bakedInto(done, m), modifiers: [] }
  }
  // Aunque la matriz refleje y dé la vuelta a las caras, los vértices siguen en su orden: las marcas valen igual
  const mesh = o.mesh!.transformed(m)
  return { mesh, ...(o.uv ? { uv: { data: transferUV(o.mesh!, o.uv.data, mesh), mesh } } : {}), ...(o.sheets ? { sheets: carrySheets(o.sheets, mesh) } : {}), ...(o.marks?.FV === o.mesh!.FV ? { marks: { FV: mesh.FV, of: o.marks!.of } } : {}), pattern: hasPattern(o) ? { P: o.mesh!.withPositions(o.pattern!.P).transformed(m).P, FV: mesh.FV } : undefined, ...(mods.length ? { modifiers: mods } : {}), ...(hasMorphs(o) ? { morphs: { ...o.morphs!, mesh, keys: turnMorphs(o.morphs!.keys, m), ...(o.morphs!.take ? { take: turnTake(o.morphs!.take, m) } : {}) } } : {}) }
}

/** La malla con sus modificadores, sin la pose del esqueleto ni las formas clave: donde se calculan texturas y pesos. */
export const neutralMesh = (o: Obj): PolyMesh => (!o.mesh ? PolyMesh.empty() : o.modifiers.length ? evaluate(o.mesh, o.modifiers, o.smooth).mesh : o.mesh)
/** La malla con sus formas clave y sus modificadores, sin la pose del esqueleto (su forma en reposo). */
export const restMesh = (o: Obj): PolyMesh => (isMorphed(o) ? neutralMesh({ ...o, mesh: morphed(o.mesh!, o.morphs!) }) : neutralMesh(o))

const through = derived<Morphs["keys"], { mesh: PolyMesh; mods: string; out: Morphs["keys"] }>()
/** Las formas clave tal como quedan en la malla neutra ya con sus modificadores. Las que cambian sus caras no se pueden llevar. */
export function morphsThrough(o: Obj): Morphs | undefined {
  if (!hasMorphs(o)) return undefined
  const m = o.morphs!, mesh = neutralMesh(o)
  if (mesh === o.mesh) return m
  const hit = through.get(m.keys), mods = modsKey(o.modifiers)
  if (hit?.mesh === mesh && hit.mods === mods) return { mesh, keys: hit.out, on: m.on }
  const out: { [k: string]: Morphs["keys"][string] } = {}
  for (const [k, key] of Object.entries(m.keys)) {
    const full = neutralMesh({ ...o, mesh: morphed(o.mesh!, { keys: m.keys, on: { [k]: 1 } }) })
    if (full.nv === mesh.nv && full.FV.length === mesh.FV.length) out[k] = { ...morphBetween(mesh, full), ...(key.drive ? { drive: key.drive } : {}), ...(key.worn ? { worn: key.worn } : {}) }
  }
  through.set(m.keys, { mesh, mods, out })
  return { mesh, keys: out, on: m.on }
}

/** Qué va mal en la pila de un objeto, o undefined si todo funciona. */
export const modifierTrouble = (o: Obj): Trouble | undefined => (o.mesh && o.modifiers.length ? evaluate(o.mesh, o.modifiers, o.smooth).trouble : undefined)

export function slug(name: string): string {
  return plainName(name).replace(/^-+|-+$/g, "") || "obj"
}
/** Un nombre (o un trozo) escrito como los ids: sin acentos, en minúsculas y con guiones por espacios. */
export function plainName(name: string): string {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-")
}
/** El id que le tocó a algo, por su nombre tal como se escribió: "Mesa de café" → "mesa-de-cafe". Si no hay nada con él, el texto igual. */
export function idOf(all: ReadonlyMap<string, unknown>, name: string): string {
  if (typeof name !== "string" || all.has(name) || name.includes("*")) return name
  const id = slug(name)
  return all.has(id) ? id : name
}

/** Por dónde va un documento: lo que otro hilo necesita saber de su historial. */
export type Head = { uid: number; name: string; seq: number; canUndo: boolean; canRedo: boolean }

/** Cómo se llama un documento al que nadie ha puesto nombre. */
export const UNNAMED = "sin-titulo"

export class Document {
  name: string
  state: State = { objects: new Map(), materials: new Map([[DEFAULT_MATERIAL.id, DEFAULT_MATERIAL]]), scene: DEFAULT_SCENE }
  history: HistoryEntry[] = []
  /** Posición actual en el historial (índice de la entrada vigente). */
  cursor = -1
  /** Estados con nombre. Guardan la entrada entera: siguen valiendo aunque se deshaga y se tome otro camino. */
  checkpoints = new Map<string, HistoryEntry>()
  seq = 0
  /** Distinto en cada documento, también entre dos con el mismo nombre: los pasos se numeran desde 1 en todos. */
  readonly uid = nextRev()
  createdAt = Date.now()
  /** Entrada del historial que coincide con lo guardado en disco (si se deshace hasta ella, no hay cambios). */
  savedSeq = 0

  constructor(name = UNNAMED) {
    this.name = name
    this.push(this.state, "Documento nuevo", "kulture", [])
    this.markSaved()
  }

  /** Un documento que empieza por lo que había en un archivo. */
  static opened(name: string, state: State, label: string): Document {
    const doc = new Document(name)
    doc.commit(state, label, "kulture", [])
    doc.markSaved()
    return doc
  }

  get head(): Head {
    return { uid: this.uid, name: this.name, seq: this.history[this.cursor].seq, canUndo: this.canUndo(), canRedo: this.canRedo() }
  }
  /** El documento como lo ve otro hilo: el estado que le llega y, del historial, solo por dónde va. */
  static lent({ uid, name, seq, canUndo, canRedo }: Head, state: State): Document {
    const doc = new Document(name), now = { ...doc.history[0], seq, state }
    return Object.assign(doc, { uid, state, seq, history: [...(canUndo ? [now] : []), now, ...(canRedo ? [now] : [])], cursor: canUndo ? 1 : 0 })
  }

  /** Lo que hay ahora es lo guardado (o un documento recién creado, que no tiene nada que perder). */
  markSaved(): void {
    this.savedSeq = this.history[this.cursor].seq
  }

  /** ¿Hay cambios que se perderían al abrir otro documento? */
  isDirty(): boolean {
    return this.history[this.cursor].seq !== this.savedSeq
  }

  private push(state: State, label: string, agent: string, ops: string[]): HistoryEntry {
    this.history.length = this.cursor + 1
    const entry: HistoryEntry = { seq: ++this.seq, state, label, agent, time: Date.now(), ops }
    this.history.push(entry)
    this.cursor = this.history.length - 1
    this.enter(state)
    return entry
  }

  /** Cuánto pueden ocupar las mallas viejas del historial: 200 MB en un PC de 8 GB y 600 desde 24. Al pasarse, se olvidan los pasos más antiguos. */
  static room = Math.min(600e6, Math.max(128e6, totalmem() / 40))
  /** Los pasos que se han olvidado por falta de sitio. */
  forgotten = 0
  private weight = 0

  /** Pasa a otro estado: lo que se queda atrás va al desván (attic.ts). */
  private enter(state: State): void {
    const was = this.state
    this.state = state
    const gone = new Map<PolyMesh, Obj | null>()
    for (const [id, o] of was.objects) if (o.mesh && state.objects.get(id)?.mesh !== o.mesh) gone.set(o.mesh, o)
    // Y de lo que se calculó algo solo porque alguien lo miró
    for (const m of woken) if (m instanceof PolyMesh && !gone.has(m)) gone.set(m, null)
    woken.clear()
    if (!gone.size) return
    const busy = new Set<unknown>()
    for (const o of state.objects.values()) if (o.mesh) for (const x of [o.mesh, ...o.mesh.lists(), o.pattern?.P, o.pattern?.FV]) busy.add(x)
    for (const [m, o] of gone) {
      if (busy.has(m) || m.P.length < 3000) continue
      this.weight += m.shelve(busy)
      if (o && state.objects.get(o.id)?.modifiers !== o.modifiers) clear(o.modifiers)
    }
    if (this.weight > Document.room) this.forget()
  }

  /** Olvida los pasos más viejos hasta que lo guardado cabe. El de ahora, los que se pueden rehacer y los puntos de control se quedan. */
  private forget(): void {
    const seen = new Set<unknown>()
    let sum = 0, from = this.history.length
    /** Lo que ocupa un estado que no se haya contado ya. */
    const count = (state: State): number => {
      let bytes = 0
      for (const { mesh } of state.objects.values()) {
        if (!mesh || seen.has(mesh)) continue
        seen.add(mesh)
        for (const l of mesh.lists()) if (!seen.has(l)) (seen.add(l), (bytes += l.byteLength))
      }
      return bytes
    }
    count(this.state)
    while (from > 0) {
      const more = count(this.history[from - 1].state)
      if (from <= this.cursor && sum + more > Document.room * 0.75) break
      sum += more
      from--
    }
    this.history.splice(0, from)
    this.cursor -= from
    this.forgotten += from
    this.weight = sum
  }

  commit(state: State, label: string, agent: string, ops: string[], about: Pick<HistoryEntry, "undoes" | "redoes"> = {}): HistoryEntry {
    return Object.assign(this.push(state, label, agent, ops), about)
  }

  canUndo(): boolean {
    return this.cursor > 0
  }
  canRedo(): boolean {
    return this.cursor < this.history.length - 1
  }
  undo(steps = 1): HistoryEntry {
    this.cursor = Math.max(0, this.cursor - steps)
    this.enter(this.history[this.cursor].state)
    return this.history[this.cursor]
  }
  redo(steps = 1): HistoryEntry {
    this.cursor = Math.min(this.history.length - 1, this.cursor + steps)
    this.enter(this.history[this.cursor].state)
    return this.history[this.cursor]
  }
  /** Vuelve a un punto del historial por su número de secuencia. */
  goto(seq: number): HistoryEntry {
    const i = this.history.findIndex((h) => h.seq === seq)
    if (i < 0)
      throw new KultureError("not_found", `No hay ninguna entrada ${seq} en el historial.`, {
        hint: `Entradas disponibles: de ${this.history[0].seq} a ${this.history[this.history.length - 1].seq}.${this.forgotten ? " Las anteriores ocupaban demasiada memoria y se han olvidado." : ""}`,
      })
    this.cursor = i
    this.enter(this.history[i].state)
    return this.history[i]
  }
}

// ------------------------------------------------------------------ consultas sobre un estado

/** ¿Se ve? Lo que cuelga de algo oculto también está oculto. Con `within`, solo cuenta lo que haya por debajo de él. */
export function isShown(state: State, o: Obj, within?: string): boolean {
  for (let x: Obj | undefined = o, n = 0; x && x.id !== within && n < 256; x = x.parent ? state.objects.get(x.parent) : undefined, n++) if (!x.visible || x.off) return false
  return true
}

/** Matriz que lleva del espacio local de `o` al de `to`. Si cuelga de él, no depende de dónde esté el conjunto. */
export function relativeMatrix(state: State, o: Obj, to: Obj): Mat4 {
  let m = m4.compose(o.t, o.r, o.s), p = o.parent
  for (let n = 0; p && n < 256; n++) {
    if (p === to.id) return m
    const parent = state.objects.get(p)
    if (!parent) break
    m = m4.mul(m4.compose(parent.t, parent.r, parent.s), m)
    p = parent.parent
  }
  return m4.mul(m4.invert(worldMatrix(state, to)), worldMatrix(state, o))
}

export function getObject(state: State, id: string): Obj {
  const o = state.objects.get(idOf(state.objects, id))
  if (!o) {
    const ids = [...state.objects.keys()]
    if (typeof id !== "string") throw new KultureError("bad_params", "Falta decir qué objeto: su id, en texto.", { path: "object", ...(id === undefined ? {} : { received: id }), hint: `Objetos de la escena: ${ids.length ? ids.slice(0, 40).join(", ") : "(vacía)"}.` })
    throw new KultureError("not_found", `No existe ningún objeto con id "${id}".`, {
      hint: `Objetos de la escena: ${ids.length ? ids.slice(0, 40).join(", ") : "(vacía)"}.${suggest(id, ids)}`,
    })
  }
  return o
}

/** ¿Se dibuja con su malla? Las piezas, y lo que vuela a miles. */
export const meshed = (o: Obj): o is Obj & { mesh: PolyMesh } => (o.kind === "mesh" || o.kind === "particles") && !!o.mesh

export function getMeshObject(state: State, id: string): Obj & { mesh: PolyMesh } {
  const o = getObject(state, id)
  if (o.kind !== "mesh" || !o.mesh)
    throw new KultureError("wrong_kind", `"${id}" es un objeto de tipo ${o.kind}, no una malla.`, { hint: "Esta operación necesita un objeto con geometría." })
  return o as Obj & { mesh: PolyMesh }
}

/** Lo que se pregunta muchas veces de un estado que se está mirando: quién cuelga de quién, dónde está cada uno y lo que ocupa. */
type Gaze = { objects: State["objects"]; kids: Map<string, Obj[]> | null; at: Map<Obj, Mat4>; box: Map<Obj, Box> }
let gaze: Gaze | null = null
/** Hace algo con un estado que no va a cambiar mientras dure: eso que se pregunta muchas veces se calcula una. Contar mil piezas lo pide cinco mil. */
export function gazing<T>(state: State, work: () => T): T {
  const was = gaze
  if (was?.objects === state.objects) return work()
  gaze = { objects: state.objects, kids: null, at: new Map(), box: new Map() }
  try {
    return work()
  } finally {
    gaze = was
  }
}
const seenIn = (state: State): Gaze | null => (gaze?.objects === state.objects ? gaze : null)

/** Matriz que lleva del espacio local del objeto al mundo. */
export function worldMatrix(state: State, o: Obj): Mat4 {
  const g = seenIn(state)
  if (!g) return matrixOf(state, o)
  let m = g.at.get(o)
  if (!m) g.at.set(o, (m = matrixOf(state, o)))
  return m.slice()
}
function matrixOf(state: State, o: Obj): Mat4 {
  let m = m4.compose(o.t, o.r, o.s)
  let p = o.parent
  let guard = 0
  while (p && guard++ < 256) {
    const parent = state.objects.get(p)
    if (!parent) break
    m = m4.mul(m4.compose(parent.t, parent.r, parent.s), m)
    p = parent.parent
  }
  return m
}

/** Una curva de la escena, lista para recorrerla en metros del mundo (ver src/mesh/curve.ts). */
export function worldCurve(state: State, o: Obj): Walk {
  if (!o.curve) {
    const ids = [...state.objects.values()].filter((x) => x.curve).map((x) => x.id)
    throw new KultureError("wrong_kind", `"${o.id}" es un objeto de tipo ${o.kind}, no una curva.`, { hint: `Curvas: ${ids.slice(0, 40).join(", ") || "(ninguna; créala con curve.create)"}.${suggest(o.id, ids)}` })
  }
  return walk(placeRoute(routeOf(o.curve), worldMatrix(state, o)))
}

const columnLengths = (m: Mat4): Vec3 => [Math.hypot(m[0], m[1], m[2]) || 1, Math.hypot(m[4], m[5], m[6]) || 1, Math.hypot(m[8], m[9], m[10]) || 1]

/**
 * Matriz local → espacio de patrón de las texturas de un objeto: texFrame · diag(escala del objeto en el mundo).
 * El espacio de patrón está en metros reales aunque el objeto esté escalado, así que `size: 0.02` son 2 cm.
 */
export function textureMatrix(state: State, o: Obj): Mat4 {
  const d = columnLengths(worldMatrix(state, o))
  const scale = m4.scaling(d)
  return o.texFrame ? m4.mul(o.texFrame, scale) : scale
}

/**
 * El `texFrame` que debe llevar un objeto después de meter la matriz `baked` dentro de su malla (p' = baked · p)
 * para que sus texturas no se muevan: texFrame' = texFrame · D · baked⁻¹ · D'⁻¹, con D y D' la escala del objeto
 * en el mundo antes y después. Devuelve undefined si queda la identidad.
 */
export function texFrameAfterBake(texFrame: Mat4 | undefined, oldWorld: Mat4, baked: Mat4, newWorld: Mat4): Mat4 | undefined {
  const d = columnLengths(oldWorld), d2 = columnLengths(newWorld)
  let out = m4.mul(m4.scaling(d), m4.invert(baked))
  if (texFrame) out = m4.mul(texFrame, out)
  out = m4.mul(out, m4.scaling([1 / d2[0], 1 / d2[1], 1 / d2[2]]))
  const id = m4.identity()
  return out.every((v, i) => Math.abs(v - id[i]) < 1e-12) ? undefined : out
}

/** Lo que ocupa cada malla donde se le ha preguntado últimamente: una vista lo pide cinco veces, y mirar todos los vértices de un personaje no es gratis. */
const placed = derived<object, { w: number[]; box: Box }[]>()
const reachCache = derived<object, { of: Pull; w: Mat4; box: Box }[]>()
/** Caja envolvente en el mundo de un objeto (con modificadores). */
export function worldBox(state: State, o: Obj): Box {
  const g = seenIn(state)
  if (!g) return boxOf(state, o)
  let box = g.box.get(o)
  if (!box) g.box.set(o, (box = boxOf(state, o)))
  return { min: [...box.min], max: [...box.max] }
}
function boxOf(state: State, o: Obj): Box {
  const box = emptyBox()
  // Un grupo ocupa lo que ocupan sus hijos
  if (o.kind === "empty") {
    // …que se ven. Un modelo guardado, con todo oculto, se mide entero
    const kids = children(state, o.id), seen = kids.filter((c) => c.visible)
    for (const c of seen.length ? seen : kids) {
      const b = worldBox(state, c)
      if (b.min[0] <= b.max[0]) {
        boxGrow(box, b.min)
        boxGrow(box, b.max)
      }
    }
    return box
  }
  if (o.volume) {
    const w = worldMatrix(state, o), [x, y, z] = o.volume.size
    for (let i = 0; i < 8; i++) boxGrow(box, m4.point(w, [i & 1 ? x / 2 : -x / 2, i & 2 ? y / 2 : -y / 2, i & 4 ? z : 0]))
    return box
  }
  if (o.curve) {
    for (const p of placeRoute(routeOf(o.curve), worldMatrix(state, o)).points) boxGrow(box, p)
    return box
  }
  if (!meshed(o)) return box
  // Con giro, la caja local transformada sería demasiado grande: se buscan los vértices que llegan más lejos en cada eje
  const w = worldMatrix(state, o), rest = restMesh(o), sk = o.skin?.mats && o.skin.n === rest.nv ? flexed(o) : o.skin
  if (!rest.P.length) return box
  const bent = !!sk?.mats && sk.n === rest.nv, done = bent ? posedCache.get(rest)?.find((c) => samePull(c.of, sk!))?.out : undefined
  // Con una pose que nadie ha dibujado aún, sin hacer la malla: para una caja no hace falta
  if (bent && !done) {
    let list = reachCache.get(rest)
    if (!list) reachCache.set(rest, (list = []))
    let hit = list.find((r) => samePull(r.of, sk) && r.w.every((v, i) => v === w[i]))
    if (!hit) {
      const [min, max] = skinReach(rest.P, sk, w)
      if (list.length > 7) list.shift()
      list.push((hit = { of: { mats: sk.mats, w: sk.w, idx: sk.idx, bind: sk.bind }, w, box: { min, max } }))
    }
    return { min: [...hit.box.min], max: [...hit.box.max] }
  }
  const P = (done ?? rest).P
  let known = placed.get(P)
  if (!known) placed.set(P, (known = []))
  let hit = known.find((p) => p.w.every((v, i) => v === w[i]))
  if (!hit && !known.length && P.length > 6e5) known.push((hit = { w: [...w], box: reachOf(P, w) }))
  if (!hit) {
    for (let k = 0; k < 3; k++) {
      const x = w[k], y = w[k + 4], z = w[k + 8], lo = extreme(P, -x, -y, -z), hi = extreme(P, x, y, z)
      box.min[k] = x * P[lo] + y * P[lo + 1] + z * P[lo + 2] + w[k + 12]
      box.max[k] = x * P[hi] + y * P[hi + 1] + z * P[hi + 2] + w[k + 12]
    }
    if (known.length > 3) known.shift()
    known.push((hit = { w: [...w], box }))
  }
  return { min: [...hit.box.min], max: [...hit.box.max] }
}

/** La caja de unos puntos puestos con una matriz, de una pasada: la primera vez que se pregunta por una malla enorme sale seis veces más barata que buscar cada extremo. */
export function reachOf(P: ArrayLike<number>, w: Mat4): Box {
  const [a, b, c, , d, e, f, , g, h, i, , r, s, t] = w
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let o = 0; o < P.length; o += 3) {
    const u = P[o], v = P[o + 1], q = P[o + 2], x = a * u + d * v + g * q + r, y = b * u + e * v + h * q + s, z = c * u + f * v + i * q + t
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  return { min: [x0, y0, z0], max: [x1, y1, z1] }
}

export function sceneBox(state: State, ids?: string[]): Box {
  let box = emptyBox(), air = emptyBox()
  for (const o of ids ? [...new Set(ids)].flatMap((id) => state.objects.get(id) ?? []) : state.objects.values()) if (ids || isShown(state, o)) {
    // La lluvia no agranda la escena: se encuadra lo que hay debajo
    if (!ids && o.kind === "particles") air = boxUnion(air, worldBox(state, o))
    else box = boxUnion(box, worldBox(state, o))
  }
  return boxValid(box) ? box : air
}

export function children(state: State, id: string): Obj[] {
  const g = seenIn(state)
  if (!g) return [...state.objects.values()].filter((o) => o.parent === id)
  if (!g.kids) {
    g.kids = new Map()
    for (const o of state.objects.values()) if (o.parent) {
      const l = g.kids.get(o.parent)
      if (l) l.push(o)
      else g.kids.set(o.parent, [o])
    }
  }
  return g.kids.get(id)?.slice() ?? []
}

export function descendants(state: State, id: string): Obj[] {
  const out: Obj[] = []
  const walk = (p: string) => {
    for (const c of children(state, p)) {
      out.push(c)
      walk(c.id)
    }
  }
  walk(id)
  return out
}
