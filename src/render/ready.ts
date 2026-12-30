// Tener listo, antes de montar la escena, lo que más tarda la primera vez que se ve algo: los triángulos de cada malla, su árbol y sus
// campos de aristas. Se hace en varios hilos (o sale del disco) mientras este sigue atendiendo. Lo que aquí no se prepare no se pierde:
// quien lo necesite lo hace en el momento, como siempre.

import { type Cut, type Material, type Obj, type State, adoptTextureTriangles, isMorphed, neutralMesh, textureMatrix, textureMesh, textureTodo, textureTriangles, bends, flexed, meshed, tiltTodo, worldMatrix } from "../core/doc.ts"
import { coming } from "../rig/slopes.ts"
import { catchUp, madeOf, offer, splitWork } from "../core/common.ts"
import { gid } from "../core/ident.ts"
import { SHARED, shared } from "../core/shared.ts"
import { adoptOpen } from "../mesh/edges.ts"
import { type PolyMesh, adoptTriangles, hasTriangles } from "../mesh/mesh.ts"
import { TriBuffers } from "../mesh/triangles.ts"
import { type Crew, crew } from "../side/crew.ts"
import { prepareTexture, slotMaterials, wornBy } from "../tex/prepare.ts"
import { photosAhead } from "../tex/photos.ts"
import { type FieldNeed, adoptExtent, adoptFields, needField } from "../tex/shape.ts"
import type { TexPrep } from "../tex/types.ts"
import { treeTriangles } from "./flesh.ts"
import { thinness } from "./thin.ts"
import { adoptMeans, hasMeans, isPlain, likeness, meansName } from "./means.ts"
import type { BodyWork, Flat } from "./workshop.ts"
import { lazily } from "../core/lazy.ts"

const bvh = lazily(import.meta.url)<typeof import("./bvh.ts")>("./bvh.ts")

/** Con menos caras que estas por hacer, arrancar los hilos cuesta más que hacerlo. */
const FEW = 40_000

/** Una lista, donde la vean los hilos. Las pequeñas se copian al cruzar: cuesta lo mismo. */
const lend = <T extends Float64Array | Float32Array | Int32Array | Uint16Array>(l: T): T => (l.byteLength < SHARED ? l : shared(l))
const flat = (m: PolyMesh): Flat => ({ P: lend(m.P), FO: lend(m.FO), FV: lend(m.FV), FM: lend(m.FM), ...(m.soft ? { soft: lend(m.soft) } : {}) })

/** Se va a trazar esto dentro de nada: si va a haber que prepararlo, que los hilos vayan arrancando mientras se decide lo demás. */
export function soon(state: State): void {
  let faces = 0
  for (const o of state.objects.values()) if (o.mesh && !hasTriangles(o.mesh, o.smooth) && (faces += o.mesh.nf) >= FEW) return crew()?.wake()
}

/** ¿Le pasea la luz por dentro? */
const scatters = (m: Material): boolean => (m.subsurface ?? 0) > 0 || !!m.layers?.some((l) => l.set.subsurface)
/** ¿Hay que saber si está abierta? Al que deja pasar la luz por dentro. */
const deep = (slots: readonly Material[]): boolean => slots.some((m) => [m, ...(m.layers ?? []).map((l) => l.set)].some((s) => (s.transmission ?? 0) > 0 || (s.subsurface ?? 0) > 0))

/**
 * Lo mismo no lo preparan dos ayudantes a la vez. De unas cosas (por su nombre), `start` encarga las que le tocan a este, con una promesa por cada una; después
 * se espera a las que ya estaba haciendo otro, que las deja en común.
 */
async function inTurns(names: readonly string[], start: (own: number[]) => Promise<unknown>[]): Promise<void> {
  const { mine, done, others } = splitWork(names), own = names.map((_, i) => i).filter((i) => mine[i])
  let going: Promise<unknown>[] = []
  try {
    if (own.length) going = start(own)
  } finally {
    await Promise.all(own.map((i, n) => (going[n] ?? Promise.resolve()).catch(() => {}).then(() => done(i))))
  }
  await others()
}

/**
 * Prepara las mallas de estos objetos. `trees`: también sus árboles, que son para trazar. `means`: y lo que vale de media cada material, que es para los
 * rebotes. Una vista de `look` no usa ninguna de las dos cosas. `edges`: a cuáles les van a hacer falta los cantos (a todos, si no se dice). No falla nunca.
 */
export async function ready(state: State, objects: Iterable<Obj>, { trees = true, means = true, edges = () => true, team = crew() }: { trees?: boolean; means?: boolean; edges?: (o: Obj) => boolean; team?: Crew | null } = {}): Promise<void> {
  catchUp()
  // Los que comparten malla, juntos
  const groups = new Map<PolyMesh, Map<number, Obj[]>>(), all: Obj[] = []
  let faces = 0
  for (const o of objects) {
    if (!meshed(o) || !o.mesh.nf) continue
    all.push(o)
    const mesh = neutralMesh(o), by = groups.get(mesh) ?? new Map<number, Obj[]>(), list = by.get(o.smooth)
    groups.set(mesh, by)
    if (list) list.push(o)
    else by.set(o.smooth, [o])
    if (!list && !(hasTriangles(mesh, o.smooth) && (!trees || bvh().hasTree(treeTriangles(o))))) faces += mesh.nf
  }
  if (!team || faces < FEW) return
  /** `like`: los triángulos cortados igual; las caras de cada uno son la misma lista, y hay quien lo mira. */
  type Task = { name: string; work: BodyWork; mesh: PolyMesh; like?: TriBuffers; bends?: Obj[]; done: () => boolean; adopt: (tri: TriBuffers) => void }
  /** Triangula y mide mallas enteras. Los hilos se reparten la lista solos, de mayor a menor: compilar un sombreador tiene parado a este a ratos. */
  const cut = async (tasks: Task[]): Promise<void> => {
    tasks.sort((a, b) => b.mesh.nf - a.mesh.nf)
    await inTurns(tasks.map((t) => t.name), (own) => {
      const bodies = team.share("body", own.map((i) => tasks[i].work))
      return own.map(async (i, n) => {
        const { work, mesh, like, bends = [], done, adopt } = tasks[i], made = await bodies[n], { corner, vert, P, N, triFace, triMaterial } = made.tri
        // Mientras tanto pudo hacerlos otro
        if (done()) return
        const tri = new TriBuffers(corner, vert, P, N, like?.triFace ?? triFace, triMaterial)
        adopt(tri)
        if (made.tree) bvh().adoptTree(tri, made.tree)
        if (made.open !== null) adoptOpen(mesh.FV, made.open)
        // Las cuestas de sus pesos salen del mismo encargo: hechas detrás, se esperaba por ellas
        bends.forEach((o, k) => tiltTodo(o)?.adopt(made.slopes[k]))
        for (const { key, toTex, extent, fields } of made.forms) (adoptExtent(tri, toTex, extent), adoptFields({ mesh, smooth: work.edges ?? work.smooth, key }, fields))
      })
    })
  }
  const users = (objs: readonly Obj[]): BodyWork["users"] => objs.map((o) => ({ toTex: textureMatrix(state, o), slots: edges(o) ? slotMaterials(state, o) : [] })), open = (objs: readonly Obj[]): boolean => means && objs.some((o) => deep(slotMaterials(state, o)))
  // Las cuestas de los pesos (rig/slopes.ts). Con las unidades de trazado no hacen falta hasta colocar los cuerpos: se piden lo último, se hacen mientras se monta
  // la escena y aquí no se espera por ellas. Si no, van en el mismo encargo que los triángulos
  const later = means && !trees, bending = (objs: readonly Obj[]): Obj[] => objs.filter((o, i) => !later && bends(o) && objs.findIndex((x) => x.skin?.w === o.skin!.w && x.skin.idx === o.skin!.idx) === i)
  // Lo que está sin empezar va entero de una vez
  const first = cut([...groups].flatMap(([mesh, by]) => [...by].filter(([smooth]) => !hasTriangles(mesh, smooth)).map(([smooth, objs]) => ({
    name: `malla ${gid(mesh)} ${smooth}`, mesh, bends: bending(objs), work: { skins: bending(objs).map((o) => flexed(o)!).map(({ idx, w }) => ({ idx: lend(idx), w: lend(w) })), mesh: flat(mesh), smooth, tree: trees && objs.some((o) => !isMorphed(o)), open: open(objs), users: users(objs.filter((o) => textureMesh(o) === mesh)) },
    done: () => hasTriangles(mesh, smooth), adopt: (tri) => adoptTriangles(mesh, smooth, tri),
  }))))
  // Mientras, este hilo no tiene nada que hacer: que vaya midiendo lo fina que es cada pieza por la que pasea la luz
  if (means) thinness(all.flatMap((o, i) => (slotMaterials(state, o).some((m) => scatters(m)) ? [{ i, o, world: worldMatrix(state, o) }] : [])))
  await first
  const bend = (): Promise<void> => {
    const skins = [...new Map(all.flatMap((o) => { const t = hasTriangles(neutralMesh(o), o.smooth) ? tiltTodo(o) : null; return t ? [[t.name, t] as const] : [] })).values()]
    return inTurns(skins.map((t) => t.name), (own) => own.map((i) => {
      const { tri: { corner, vert }, P, idx, w, adopt } = skins[i]
      return team.do("slopes", { corner, vert, P: lend(P), idx: lend(idx), w: lend(w) }, { weight: corner.length }).then(adopt)
    }))
  }
  const bent = later ? null : bend()
  // Detrás, las que llevan el dibujo de otra forma (el patrón de una tela, algo doblado): se cortan como las de antes
  const drawn = new Map<TriBuffers, { todo: Cut; objs: Obj[] }>()
  for (const o of all) {
    const todo = hasTriangles(neutralMesh(o), o.smooth) ? textureTodo(o) : null, known = todo && drawn.get(todo.like)
    if (known) known.objs.push(o)
    else if (todo) drawn.set(todo.like, { todo, objs: [o] })
  }
  await cut([...drawn.values()].map(({ todo, objs }) => {
    const { corner, vert, P, N, triFace, triMaterial } = todo.like, { mesh, smooth } = todo
    return {
      name: `dibujo ${gid(mesh.P)} ${gid(mesh.FV)} ${smooth} ${gid(triFace)}`, mesh, like: todo.like, work: { mesh: flat(mesh), smooth, edges: objs[0].smooth, like: { corner, vert, P, N, triFace, triMaterial }, tree: false, open: false, users: users(objs) },
      done: () => !textureTodo(objs[0]), adopt: (tri) => adoptTextureTriangles(todo, tri),
    }
  }))
  // Y lo que falte: el árbol de una forma clave o los cantos de algo que ya estaba triangulado
  const more = new Map<string, () => Promise<unknown>>()
  for (const [mesh, by] of groups) for (const [smooth, objs] of by) {
    if (!hasTriangles(mesh, smooth)) continue
    const needs = new Map<string, FieldNeed>()
    for (const o of objs) if (edges(o)) needField({ mesh: textureMesh(o), tri: textureTriangles(o), smooth: o.smooth, toTex: textureMatrix(state, o) }, slotMaterials(state, o), needs)
    if (trees) for (const tri of new Set(objs.map(treeTriangles))) if (!bvh().hasTree(tri)) more.set(`árbol ${gid(tri)}`, () => team.do("tree", lend(tri.positions), { weight: tri.triFace.length }).then((t) => { if (!bvh().hasTree(tri)) bvh().adoptTree(tri, t) }))
    for (const [id, n] of needs) more.set(`cantos ${id} ${n.widths}`, () => team.do("fields", { mesh: flat(n.mesh), smooth: n.smooth, toTex: n.toTex, widths: n.widths }, { weight: 4 * n.mesh.nf }).then((made) => adoptFields(n, made)))
  }
  const jobs = [...more.values()]
  await inTurns([...more.keys()], (own) => own.map((i) => jobs[i]()))
  if (means) {
    // Una de cada parecido, la primera que sale: las demás usan la suya
    const seen = new Set<string>(), asks: { prep: TexPrep; tri: TriBuffers; of: Float64Array; what: string }[] = []
    /** Las que ya haya hecho otro. */
    const told = ({ prep, tri, of, what }: (typeof asks)[number]): boolean => {
      const made = madeOf<Float64Array>(of, what)
      if (made && !hasMeans(prep, tri)) adoptMeans(prep, tri, made)
      return !!made
    }
    photosAhead(wornBy(state, all))
    for (const o of all) {
      const prep = prepareTexture(state, o), like = likeness(prep)
      if (seen.has(like)) continue
      seen.add(like)
      const tri = textureTriangles(o)
      if (isPlain(prep) || hasMeans(prep, tri)) continue
      const ask = { prep, tri, of: textureMesh(o).P, what: meansName(prep, tri) }
      if (!told(ask)) asks.push(ask)
    }
    await inTurns(asks.map(({ of, what }) => `${gid(of)} ${what}`), (own) => {
      const made = team.share("means", own.map((i) => { const { prep, tri: { corner, vert, P, N, triFace, triMaterial } } = asks[i]; return { prep, tri: { corner, vert, P, N, triFace, triMaterial } } }))
      return own.map(async (i, n) => {
        const { prep, tri, of, what } = asks[i], values = lend(await made[n])
        adoptMeans(prep, tri, values)
        offer(of, what, values, 0)
      })
    })
    asks.forEach(told)
  }
  if (bent) await bent
  else {
    const safe = bend().catch(() => {}).then(() => void coming.delete(safe))
    coming.add(safe)
  }
  void team.do("sweep", null).catch(() => {})
}
