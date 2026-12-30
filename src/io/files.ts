// Guardar y abrir proyectos de Kulture, y exportar a formatos que abren Blender, motores de juego e impresoras 3D:
// GLB (glTF binario, con materiales y texturas), OBJ y STL. glTF usa Y arriba; Kulture, Z arriba: se convierte al exportar.

import { checkedForce } from "../core/force.ts"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync } from "node:fs"
import { basename, dirname } from "node:path"
import { gunzipSync } from "../core/zip.ts"
import { type Vec3, m4 } from "../math/vec.ts"
import { PolyMesh, reals } from "../mesh/mesh.ts"
import { type State, type Obj, type Material, type Source, Document, descendants, getObject, hasMorphs, hasPattern, isShown, restMesh, weightOf, worldMatrix, DEFAULT_MATERIAL, UNNAMED, nextRev } from "../core/doc.ts"
import { type SceneSettings, type VolumeDef, DEFAULT_AERIAL, DEFAULT_DRIFT, DEFAULT_FOG, DEFAULT_SCENE, DEFAULT_LIGHT, DEFAULT_CAMERA } from "../core/scene.ts"
import { type Motion, blinks } from "../core/motion.ts"
import { momentsFrom, restFits } from "./moved.ts"
import { computeSkin } from "../rig/bind.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { frozenMeshes, resolveLive, savedModifiers } from "../core/live.ts"
import { type Component, sameShape } from "../core/component.ts"
import { MODIFIERS } from "../core/modifiers.ts"
import { Pool } from "../core/share.ts"
import { type CurveDef, checkCurve } from "../mesh/curve.ts"
import type { Sheet } from "../mesh/sheets.ts"
import { type Flow, isTold, packed, toldStill, unpacked } from "../core/flow.ts"
import { type Take, packedTake, unpackedTake } from "../core/take.ts"
import { type GasFilm, packedFilm, unpackedFilm } from "../gas/film.ts"
import type { Morphs } from "../core/morph.ts"
import { patched, putTight, tightOf } from "../core/tight.ts"
import { writeSafe } from "./safe.ts"
import { Bulk, NEWEST, type Steps, atOnce, inThreads, isBulk, readBulk, topOf } from "./binary.ts"
import { lazily } from "../core/lazy.ts"

const reliefLater = lazily(import.meta.url)<typeof import("../rig/relief.ts")>("../rig/relief.ts")

// ------------------------------------------------------------------ proyecto

/** Cómo salió de su guion una pieza de un componente, sin su forma: solo si se ha cambiado después. */
const printOf = (was: Obj, now: Obj | undefined): unknown => ({ name: was.name, parent: was.parent, t: was.t, r: was.r, s: was.s, visible: was.visible, visibleTo: was.visibleTo, role: was.role, materials: was.materials, smooth: was.smooth, tags: was.tags, motion: was.motion, light: was.light, camera: was.camera, ...(now && !sameShape(now, was) ? { edited: true } : {}) })
/** Y al revés: la pieza como salió, con la forma de la que hay si no se ha tocado. */
function componentFrom(c: any, o: Obj, objects: ReadonlyMap<string, Obj>, recipe: any): Component | undefined {
  if (!recipe || typeof recipe.script !== "string" || typeof recipe.id !== "string" || !recipe.params || !c.made || typeof c.made !== "object") return undefined
  const state = { objects, materials: new Map(), scene: DEFAULT_SCENE } as State, inv = m4.invert(worldMatrix(state, o))
  const made = Object.fromEntries(Object.entries(c.made as Record<string, any>).map(([id, { edited, ...was }]) => {
    const now = objects.get(id), bare: Obj = { id, name: id, kind: "empty", parent: o.id, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], visible: true, modifiers: [], materials: [], smooth: 30, tags: [], by: o.by, rev: 0, meshRev: 0 }
    return [id, { ...(now && !edited ? now : bare), light: undefined, camera: undefined, motion: undefined, ...was }]
  }))
  const reads = (Array.isArray(c.reads) ? c.reads : []).flatMap((id: unknown) => { const x = objects.get(String(id)); return x ? [{ id: x.id, rev: x.rev, matrix: m4.mul(inv, worldMatrix(state, x)) }] : [] })
  return { recipe, args: c.args ?? {}, made, reads, paints: Array.isArray(c.paints) ? c.paints : [], ...(c.stale ? { stale: String(c.stale) } : {}) }
}

const flows = new WeakMap<object, Flow>(), takes = new WeakMap<object, Take>()
/** La película de un líquido; dos objetos con la misma acaban con la misma. */
function flowFrom(raw: any, file: string, whose: string): Flow {
  const flow = (raw && flows.get(raw)) ?? unpacked(raw)
  if (!flow) throw new KultureError("bad_file", `"${file}" está estropeado: el líquido de ${whose} no se entiende.`)
  flows.set(raw, flow)
  return flow
}

const films = new WeakMap<object, GasFilm>()
/** Lo que queda de una simulación de humo o fuego. */
function gasFrom(raw: any, whose: string): GasFilm {
  const film = (raw && films.get(raw)) ?? unpackedFilm(raw)
  if (!film) throw new KultureError("bad_file", `La simulación de ${whose} no se entiende.`)
  films.set(raw, film)
  return film
}

/** El nombre de un proyecto, por el de su archivo. */
export const titleOf = (file: string): string => basename(file).replace(/(\.kulture)?\.json$/i, "")

/** Desde estos bytes en listas de números, un proyecto se guarda a granel (binary.ts). Hasta ahí, en un JSON que se puede leer. */
const BULKY = 3e6
/** Y también si su texto pasa de estos. */
const LONG = 8_000_000

type Saved = { file: string; bytes: number }
export const saveProject = (doc: Document, file: string): Saved => atOnce(saving(doc, file))
/** Lo mismo sin parar este hilo, y en la mitad de tiempo si es grande. */
export const saveProjectSoon = (doc: Document, file: string): Promise<Saved> => inThreads(saving(doc, file))

function* saving(doc: Document, file: string): Steps<Saved> {
  mkdirSync(dirname(file), { recursive: true })
  if (weightOf(doc.state) < BULKY) {
    const { head, shapes, objects } = written(doc, null), lines = [...shapes, ...objects].map((l) => JSON.stringify(l)), n = shapes.length
    if (lines.reduce((sum, l) => sum + l.length, 0) < LONG) {
      const text = `${JSON.stringify(head).slice(0, -1)}${n ? `,"shapes":[${lines.slice(0, n).join(",")}]` : ""},"objects":[${lines.slice(n).join(",")}]}`
      return { file, bytes: writeSafe(file, text) }
    }
  }
  const bulk = new Bulk(), { head, shapes, objects } = written(doc, bulk)
  return { file, bytes: yield* bulk.write(file, { ...head, kulture: NEWEST, shapes: shapes.length, lines: objects.length }, [...shapes, ...objects]) }
}

/** Un documento como va en un archivo. Con `bulk`, las listas largas van aparte, exactas; sin él, en letras y con menos cifras. */
function written(doc: Document, bulk: Bulk | null): { head: object; shapes: unknown[]; objects: unknown[] } {
  const state = doc.state
  // Lo grande que llevan varios objetos (la malla de mil copias) se escribe una vez, en una tabla, y cada uno dice cuál es
  const uses = new Map<object, number>(), index = new Map<object, number>(), shapes: unknown[] = [], lean = (v: unknown): unknown => (bulk ? bulk.lean(v) : v)
  for (const o of state.objects.values())
    for (const x of new Set<object | undefined>([o.source, o.component?.recipe, o.mesh, o.flow, o.uv?.data, ...Object.values(o.marks?.of ?? {}), ...Object.values(o.sheets?.of ?? {}).map((s) => s.data), o.pattern?.P, o.skin?.idx, o.skin?.w, o.morphs?.keys, o.morphs?.take, o.volume?.film, ...frozenMeshes(o.modifiers)])) if (x) uses.set(x, (uses.get(x) ?? 0) + 1)
  const once = (x: object, make: () => unknown): unknown => {
    if (uses.get(x)! < 2) return make()
    let n = index.get(x)
    if (n === undefined) {
      index.set(x, (n = shapes.length))
      shapes.push(null)
      shapes[n] = lean(make())
    }
    return { shared: n }
  }
  const objects = [...state.objects.values()].map(writer(state, once, lean, !!bulk))
  // El 2 es para los que llevan tabla: un Kulture anterior no los entendería, y así lo dice
  return { head: { kulture: shapes.length ? 2 : 1, name: doc.name, savedAt: new Date().toISOString(), scene: state.scene, materials: [...state.materials.values()] }, shapes, objects }
}
/**
 * Cómo se escribe cada objeto. `once`: lo grande, que pueden llevar varios; `lean`: lo último que se le hace a cada uno; `bulk`: las listas largas van aparte,
 * y no en letras. Lo usan el archivo de un proyecto y el diario (journal.ts).
 */
/** Los pasos intermedios de una piel, leídos: o están bien, o se vuelven a sacar de su malla. */
function midFrom(sk: any, read: (v: any) => any): { full?: number; mid?: { bone: Uint16Array; part: Uint8Array; at: Float32Array } } {
  const full = Number.isInteger(sk.full) && sk.full > 0 && sk.full < 32768 ? sk.full : undefined, q = read(sk.mid), bone = read(q?.bone), part = read(q?.part), at = read(q?.at), isList = (l: unknown): l is ArrayLike<number> => Array.isArray(l) || ArrayBuffer.isView(l)
  const fine = full && isList(bone) && isList(part) && isList(at) && bone.length === part.length && bone.length % 4 === 0 && at.length === (bone.length / 4) * 3 && Array.from(bone as ArrayLike<number>).every((b) => b < full)
  return { ...(full ? { full } : {}), ...(!fine ? {} : { mid: { bone: Uint16Array.from(bone as ArrayLike<number>), part: Uint8Array.from(part as ArrayLike<number>), at: Float32Array.from(at as ArrayLike<number>) } }) }
}

export function writer(state: State, once: (x: object, make: () => unknown) => unknown, lean: (v: unknown) => unknown, bulk: boolean): (o: Obj) => unknown {
  /** Los arrays tipados no se guardan bien en JSON: van como listas, con las cifras que hacen falta. */
  const numbers = (l: ArrayLike<number>, digits = 0): unknown => (bulk ? l : digits ? Array.from(l, (v) => Math.round(v * digits) / digits) : Array.from(l))
  // En las mallas enormes (fibras, telas) una milmillonésima de metro basta y ocupa la mitad
  const coords = (P: ArrayLike<number>) => numbers(P, P.length > 60_000 ? 1e9 : 0)
  const meshOf = (m: PolyMesh) => once(m, () => ({ P: coords(m.P), FO: numbers(m.FO), FV: numbers(m.FV), FR: numbers(m.FR), FM: numbers(m.FM), regions: m.regions, ...(m.soft ? { soft: numbers(m.soft, 1e5) } : {}) }))
  // Si va por una curva que no ha cambiado, basta con decir cuál
  const madeFrom = (s: Source): unknown => {
    const same = !!s.guide && state.objects.get(s.guide.id)?.curve === s.guide.curve, guide = same ? { ...s.guide, curve: undefined } : s.guide, tight = bulk && tightOf(s)
    return tight ? { op: s.op, hold: s.hold, edited: s.edited, guide, params: { "#tight": tight.text, ...(tight.points.length ? { points: tight.points } : {}) } } : same ? { ...s, guide } : s
  }
  return (o) => lean({
      id: o.id, name: o.name, kind: o.kind, parent: o.parent, t: o.t, r: o.r, s: o.s, visible: o.visible, ...(o.off ? { off: true } : {}),
      modifiers: savedModifiers(o.modifiers, meshOf), materials: o.materials, smooth: o.smooth, tags: o.tags, by: o.by, visibleTo: o.visibleTo, role: o.role,
      clay: o.clay, texFrame: o.texFrame, light: o.light, camera: o.camera, force: o.force, volume: o.volume?.film ? { ...o.volume, film: once(o.volume.film, () => (bulk ? o.volume!.film : packedFilm(o.volume!.film!))) } : o.volume, curve: o.curve, rig: o.rig, motion: o.motion,
      skin: o.skin ? { ...o.skin, shape: undefined, idx: once(o.skin.idx, () => numbers(o.skin!.idx)), w: once(o.skin.w, () => numbers(o.skin!.w, 1e5)), mats: o.skin.mats ? numbers(o.skin.mats) : undefined, mid: o.skin.mid && once(o.skin.mid, () => ({ bone: numbers(o.skin!.mid!.bone), part: numbers(o.skin!.mid!.part), at: numbers(o.skin!.mid!.at, 1e6) })) } : undefined,
      // La de un líquido que se cuenta sale de su receta: medio millón de caras que no hace falta escribir
      mesh: o.mesh && !(o.flow && isTold(o.flow)) ? meshOf(o.mesh) : undefined,
      source: o.source && once(o.source, () => madeFrom(o.source!)),
      component: o.component && { ...o.component, recipe: once(o.component.recipe, () => o.component!.recipe), reads: o.component.reads.map((r) => r.id), made: Object.fromEntries(Object.entries(o.component.made).map(([id, was]) => [id, printOf(was, state.objects.get(id))])) },
      morphs: hasMorphs(o) ? { keys: once(o.morphs!.keys, () => Object.fromEntries(Object.entries(o.morphs!.keys).map(([k, m]) => [k, { ...m, at: numbers(m.at), d: numbers(m.d, 1e9) }]))), on: o.morphs!.on, ...(o.morphs!.take ? { take: once(o.morphs!.take, () => (bulk ? o.morphs!.take : packedTake(o.morphs!.take!))) } : {}) } : undefined,
      flow: o.flow && once(o.flow, () => (bulk ? o.flow : packed(o.flow!))),
      pattern: hasPattern(o) ? once(o.pattern!.P, () => coords(o.pattern!.P)) : undefined,
      uv: o.uv && o.uv.mesh.FV === o.mesh?.FV ? once(o.uv.data, () => numbers(o.uv!.data, 1e6)) : undefined,
      sheets: o.sheets && o.sheets.mesh.FV === o.mesh?.FV ? Object.fromEntries(Object.entries(o.sheets.of).map(([k, s]) => [k, { wide: s.wide, by: s.by, data: once(s.data, () => numbers(s.data, 1e6)) }])) : undefined,
      marks: o.marks && o.marks.FV === o.mesh?.FV ? Object.fromEntries(Object.entries(o.marks.of).map(([k, l]) => [k, once(l, () => numbers(l, 1e4))])) : undefined,
    })
}

/** Lo que ocupa como mucho un archivo comprimido de los de antes, ya abierto: uno hecho con mala idea crecería sin fin. */
const MOST = 4e9

/** Lee un proyecto: a granel (el número 3), en JSON o en JSON comprimido, como se guardaban antes los grandes. */
export function* readProject(file: string): Steps<any> {
  const fd = openSync(file, "r"), start = Buffer.alloc(64)
  try {
    readSync(fd, start, 0, 64, 0)
  } finally {
    closeSync(fd)
  }
  const whole = (head: any, lines: any[]): any => {
    const shapes = head?.shapes ?? 0
    if (lines.length - shapes !== head?.lines) throw new Error("está incompleto")
    return { ...head, shapes: lines.slice(0, shapes), objects: lines.slice(shapes) }
  }
  if (isBulk(start)) {
    const { head, lines } = yield* readBulk(file)
    return head.kulture > NEWEST ? head : { ...whole(head, lines), kulture: 2 }
  }
  const raw = readFileSync(file)
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return JSON.parse(raw.toString("utf8"))
  const all = gunzipSync(raw, { maxOutputLength: MOST }), lines: any[] = []
  for (let from = 0; from < all.length; ) {
    const to = all.indexOf(10, from), end = to < 0 ? all.length : to
    if (end > from) lines.push(JSON.parse(all.toString("utf8", from, end)))
    from = end + 1
  }
  return whole(lines[0], lines.slice(1))
}

// Las listas que vienen a granel se comprueban con bucles sueltos: en una escena grande son treinta millones de números
function allFinite(l: Float64Array): boolean {
  let odd = 0
  for (let i = 0; i < l.length; i++) odd += l[i] * 0
  return odd === 0
}
function allBelow(l: Int32Array | Uint16Array, n: number): boolean {
  const top = topOf(l)
  if (top !== undefined) return top < n
  let most = 0
  for (let i = 0; i < l.length; i++) if (l[i] >>> 0 > most) most = l[i] >>> 0
  return !l.length || most < n
}
function climbs(FO: Int32Array): boolean {
  let least = 3
  for (let f = 1; f < FO.length; f++) if (FO[f] - FO[f - 1] < least) least = FO[f] - FO[f - 1]
  return least >= 3
}

/** Comprueba lo que se lee de un proyecto antes de creérselo: un archivo tocado a mano o cortado se rechaza al abrirlo, no se rompe después. */
function checked(file: string) {
  const bad = (what: string): never => {
    throw new KultureError("bad_file", `"${basename(file)}" está estropeado: ${what}.`, { hint: "El documento que tenías abierto sigue como estaba. Prueba con otra copia del archivo." })
  }
  const list = (v: unknown): v is any[] => Array.isArray(v) || ArrayBuffer.isView(v), known = new WeakSet<object>()
  const mesh = (m: any, whose: string): void => {
    if (!m || typeof m !== "object") return bad(`la malla de ${whose} no se entiende`)
    if (known.has(m)) return
    const { P, FO, FV, FR, FM, regions } = m
    if (![P, FO, FV, FR, FM, regions].every(list)) return bad(`a la malla de ${whose} le faltan datos`)
    const nv = P.length / 3, nf = FO.length - 1
    if (!Number.isInteger(nv) || !(P instanceof Float64Array ? allFinite(P) : P.every(Number.isFinite))) return bad(`a la malla de ${whose} le faltan coordenadas`)
    if (nf < 0 || FO[0] !== 0 || FO[nf] !== FV.length || !(FO instanceof Int32Array ? climbs(FO) : FO.every((v: number, i: number) => i === 0 || v >= FO[i - 1] + 3))) return bad(`las caras de ${whose} no cuadran`)
    if (!(FV instanceof Int32Array ? allBelow(FV, nv) : FV.every((v: number) => Number.isInteger(v) && v >= 0 && v < nv))) return bad(`una cara de ${whose} usa un vértice que no existe`)
    if (FR.length !== nf || FM.length !== nf || !(FR instanceof Uint16Array ? allBelow(FR, regions.length) : FR.every((r: number) => r >= 0 && r < regions.length))) return bad(`las regiones de ${whose} no cuadran`)
    known.add(m)
  }
  /** Unas formas clave: qué vértices mueve cada una, y cuánto. */
  const morphs = (keys: any, whose: string): void => {
    if (!keys || typeof keys !== "object" || !Object.values(keys).every((k: any) => k && list(k.at) && list(k.d) && k.d.length === 3 * k.at.length)) return bad(`las formas clave de ${whose} no se entienden`)
  }
  const object = (o: any, i: number): void => {
    if (!o || typeof o !== "object" || typeof o.id !== "string" || typeof o.kind !== "string") return bad(`el objeto ${i + 1} no se entiende`)
    for (const k of ["t", "r", "s"]) if (!list(o[k]) || o[k].length !== 3 || !o[k].every(Number.isFinite)) return bad(`"${o.id}" no dice ${{ t: "dónde está", r: "cómo está girado", s: "cuánto mide" }[k]}`)
  }
  const tree = (all: Map<string, Obj>): void => {
    for (const o of all.values()) {
      let up = o.parent, n = 0
      for (; up && n <= all.size; up = all.get(up)!.parent, n++) if (!all.has(up)) return bad(`"${o.id}" cuelga de "${up}", que no está`)
      if (n > all.size) return bad(`"${o.id}" cuelga de sí mismo`)
    }
  }
  return { mesh, morphs, object, tree }
}

/** La receta de un humo o de una nube, con lo que hace falta para poder calcularla. */
function checkedVolume(v: any, whose: string): VolumeDef {
  const cells = v.body?.cells, ok = Array.isArray(v.size) && v.size.length === 3 && v.size.every((n: unknown) => typeof n === "number" && n > 0 && n < 1e6) && [v.opacity, v.forward, v.billow, v.grain, v.soft, v.seed, v.cells].every(Number.isFinite) && v.grain > 0 && v.cells >= 4 && v.cells <= 512 && typeof v.color === "string"
  const full = v.shape !== "body" || (Array.isArray(cells) && cells.length === 3 && typeof v.body.data === "string" && Buffer.from(v.body.data, "base64").length === cells[0] * cells[1] * cells[2])
  const f = v.flow, flows = f === undefined || (f && Number.isFinite(f.speed) && f.speed >= 0 && Array.isArray(f.wind) && f.wind.length === 2 && f.wind.every(Number.isFinite) && [f.start, f.end].every((x) => x === null || Number.isFinite(x)))
  if (!ok || !full || !flows || (v.shape === "gas") !== !!v.film) throw new KultureError("bad_file", `La receta del volumen ${whose} está estropeada.`)
  return v
}

/** Lo que se mueve, con lo que hace falta para poder calcularlo. */
function checkedMotion(m: any, whose: string): Motion {
  const list = (v: unknown): v is any[] => Array.isArray(v), num = Number.isFinite, opt = (v: unknown): boolean => v === undefined || num(v), vec = (v: unknown): boolean => v === undefined || (list(v) && v.length === 3 && v.every(num)), mat = (v: unknown): boolean => v === undefined || (list(v) && v.length === 16 && v.every(num))
  const spot = (v: any): boolean => v === undefined || v === null || (list(v) ? vec(v) : typeof v?.on === "string" && list(v.at) && vec(v.at))
  const path = (c: any): boolean => {
    if (!list(c?.points) || c.points.length < 2 || !c.points.every((q: unknown) => list(q) && vec(q))) return false
    checkCurve(c, "path")
    return true
  }
  const fall = (f: any): boolean => f && list(f.about) && vec(f.about) && list(f.t) && f.t.length > 1 && f.t.every((t: unknown, i: number) => num(t) && (i === 0 ? t === 0 : (t as number) > f.t[i - 1])) && [f.at, f.go, f.turn].every((x) => list(x) && x.length === f.t.length) &&
    f.at.every((v: unknown) => list(v) && vec(v)) && f.go.every((g: any) => list(g) && g.length === 2 && g.every((v: unknown) => list(v) && vec(v))) && f.turn.every((q: any) => list(q) && q.length === 4 && q.every(num))
  const part = (x: any): boolean => x.part === undefined || typeof x.part === "string"
  const move = (x: any): boolean => x && typeof x.name === "string" && part(x) && num(x.start) && num(x.end) && x.end >= x.start && [x.by, x.to, x.of, x.arc, x.front, x.eye, x.turn?.axis, x.turn?.about, x.scale?.by, x.scale?.about].every(vec) && [x.repeat, x.ahead, x.behind, x.lift].every(opt) && (x.speeds === undefined || (list(x.speeds) && x.speeds.length > 1 && x.speeds.every((s: any, i: number) => list(s) && s.length === 2 && s.every(num) && s[1] >= 0 && (i === 0 ? s[0] === 0 : s[0] > x.speeds[i - 1][0])) && x.speeds.some((s: any) => s[1] > 0))) && (x.turn === undefined || num(x.turn.deg)) && mat(x.frame) &&
    spot(x.look) && spot(x.goal) && spot(x.aim) && (x.bone === undefined || typeof x.bone === "string") && (x.grip === undefined || (x.grip && typeof x.grip === "object" && vec(x.grip.palm) && vec(x.grip.fingers) && opt(x.grip.at))) && (x.held === undefined || typeof x.held?.on === "string") && (x.path === undefined || path(x.path)) && (x.curl === undefined || x.curl === null || (typeof x.curl === "object" && Object.values(x.curl).every((q) => list(q) && q.length === 4 && q.every(num)))) && (x.rail === undefined || (typeof x.rail === "string" && x.path !== undefined)) && (x.relief === undefined || (x.path !== undefined && reliefLater().isRelief(x.relief))) && (x.fall === undefined || fall(x.fall))
  const track = (k: any): boolean => k && list(k.t) && list(k.v) && k.t.length > 0 && k.t.length === k.v.length && k.t.every((t: unknown, i: number) => num(t) && (i === 0 || (t as number) > k.t[i - 1])) && (!list(k.ease) || k.ease.length === k.t.length) && (k.tan === undefined || (list(k.tan) && k.tan.length === k.t.length))
  const clip = (c: any): boolean => c && num(c.duration) && c.duration > 0 && c.tracks && typeof c.tracks === "object" && Object.values(c.tracks).every(track) && mat(c.frame) && mat(c.post)
  const play = (p: any): boolean => p && typeof p.clip === "string" && (p.adds === undefined || typeof p.adds === "boolean") && (p.says === undefined || (Array.isArray(p.says) && p.says.every((w: any) => w && typeof w.text === "string" && num(w.start) && num(w.end)))) && part(p) && num(p.start) && (p.step === undefined || (typeof p.step?.on === "string" && num(p.step.by))) && [p.end, p.speed, p.from, p.fade, p.leave, p.weight].every((v) => v === undefined || num(v))
  if (!m || typeof m !== "object" || !(m.moves ?? []).every(move) || !Object.values(m.clips ?? {}).every(clip) || !(m.plays ?? []).every(play) || !restFits(m)) throw new KultureError("bad_file", `El movimiento de ${whose} está estropeado.`)
  return m
}

/** Los puntos de una curva y cómo pasa por ellos. */
function checkedCurve(c: any, whose: string): CurveDef {
  const point = (p: unknown): p is Vec3 => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite), ups = c.up === undefined || point(c.up) || (Array.isArray(c.up) && c.up.every(point))
  const tilts = c.tilt === undefined || Number.isFinite(c.tilt) || (Array.isArray(c.tilt) && c.tilt.every(Number.isFinite)), amounts = [c.bend, c.curve].every((v) => v === undefined || (Number.isFinite(v) && v >= 0))
  try {
    if (Array.isArray(c.points) && c.points.every(point) && ups && tilts && amounts) return checkCurve({ ...c, closed: !!c.closed })
  } catch {}
  throw new KultureError("bad_file", `La curva ${whose} está estropeada.`)
}

/** Lo pintado en los vértices de un proyecto: solo lo que casa con su malla. */
function sheetsFrom(saved: any, mesh: PolyMesh, pack: (l: unknown) => Float32Array | null): Pick<Obj, "sheets"> {
  const of: Record<string, Sheet> = {}
  for (const [k, s] of Object.entries(saved && typeof saved === "object" ? saved : {}) as [string, any][]) {
    const wide = s?.wide === 2 ? 2 : s?.wide === 4 ? 4 : 0, by = s?.by === "vertex" ? "vertex" : "corner", data = wide ? pack(s.data) : null
    if (wide && data?.length === wide * (by === "vertex" ? mesh.nv : mesh.FV.length) && data.every(Number.isFinite)) of[k] = { data, wide, by }
  }
  return Object.keys(of).length ? { sheets: { mesh, of } } : {}
}
/** Con qué medidas se hizo una malla. Si algo no casa, el objeto se queda sin ellas: su forma ya está hecha. */
/** Las marcas de un proyecto: solo las que casan con su malla. */
function marksFrom(saved: any, mesh: PolyMesh, pack: (l: unknown) => Float32Array | null): Pick<Obj, "marks"> {
  const of = Object.fromEntries(Object.entries(saved && typeof saved === "object" ? saved : {}).flatMap(([k, l]) => { const v = pack(l); return v?.length === mesh.nv ? [[k, v]] : [] }))
  return Object.keys(of).length ? { marks: { FV: mesh.FV, of } } : {}
}
function sourceFrom(s: any): Pick<Obj, "source"> {
  const mat = (m: unknown): boolean => Array.isArray(m) && m.length === 16 && m.every(Number.isFinite)
  if (!s || typeof s.op !== "string" || !s.params || typeof s.params !== "object") return {}
  const { guide: g, op, params, edited } = s, { "#tight": text, points } = params, base: Source = { op, params, hold: typeof s.hold === "string" ? s.hold : "center", ...(edited ? { edited: true as const } : {}) }
  try {
    const source = g && typeof g.id === "string" && [g.matrix, g.world, g.own].every(mat) ? { ...base, guide: { ...g, curve: g.curve && checkedCurve(g.curve, "") } } : base
    return { source: typeof text === "string" ? putTight(source, { text, points: points instanceof Float64Array ? points : new Float64Array(0) }) : source }
  } catch {
    return {}
  }
}

/** Los modificadores guardados. De los objetos de los que dependen basta el nombre: la foto se hace al acabar de leer. */
function modsFrom(mods: any[] = [], whose: string, meshFrom: (m: any) => PolyMesh): Obj["modifiers"] {
  const link = (l: any): any => ({ ...l, id: typeof l?.id === "string" ? l.id : null, matrix: Array.isArray(l?.matrix) && l.matrix.length === 16 ? l.matrix : m4.identity() })
  return mods.map((m): Obj["modifiers"][number] => {
    if (!m || !Object.hasOwn(MODIFIERS, m.type)) throw new KultureError("bad_file", `${whose} lleva un modificador que este Kulture no conoce: ${JSON.stringify(m?.type)}.`)
    const skin = (l: any) => ({ ...link(l), mesh: l?.mesh ? meshFrom(l.mesh) : PolyMesh.empty() })
    if (m.type === "boolean") return { ...m, tools: (Array.isArray(m.tools) ? m.tools : []).map(skin) }
    if (m.along) return { ...m, along: { ...link(m.along), curve: m.along.curve ? checkedCurve(m.along.curve, `que sigue ${whose}`) : { points: [[0, 0, 0], [1, 0, 0]], closed: false } } }
    // Los dibujos de antes no decían con qué giro se colocaron: con el suyo
    if (m.type === "imprint" && m.stamp && m.stamp.turn === undefined) return { ...m, stamp: { ...m.stamp, turn: m.turn ?? 0 } }
    return m.type === "wrap" ? { ...m, onto: skin(m.onto) } : m
  })
}

export const loadProject = (file: string): Document => atOnce(loading(file))
/** Lo mismo sin parar este hilo, y en la mitad de tiempo si es grande. */
export const loadProjectSoon = (file: string): Promise<Document> => inThreads(loading(file))

function* loading(file: string): Steps<Document> {
  // Vale el nombre sin la terminación
  if (!existsSync(file) && existsSync(`${file}.kulture.json`)) file = `${file}.kulture.json`
  if (!existsSync(file)) {
    const folder = dirname(file), there = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".kulture.json")) : []
    throw new KultureError("not_found", `No existe el archivo "${file}".`, { path: "file", ...(there.length ? { hint: `En esa carpeta: ${there.slice(0, 30).join(", ")}.${suggest(basename(file), there)}` } : {}) })
  }
  let data: any
  try {
    data = yield* readProject(file)
  } catch (e) {
    throw new KultureError("bad_file", `"${file}" no es un proyecto de Kulture válido: ${(e as Error).message}`)
  }
  return documentOf(data, file)
}
/** El documento que cuentan esos datos, ya comprobados. `file`: de dónde salen. */
export function documentOf(data: any, file: string): Document {
  if (data?.kulture > 2) throw new KultureError("bad_file", `"${file}" es de un Kulture más nuevo que este.`)
  if (data?.kulture !== 1 && data?.kulture !== 2) throw new KultureError("bad_file", `"${file}" no es un proyecto de Kulture (falta la marca de versión).`)
  // Los objetos que llevan lo mismo acaban compartiéndolo, también los de los archivos de antes, que lo repetían
  const pool = new Pool(), typed = new Map<object, object>(), made = new Map<object, PolyMesh>(), isList = (v: unknown): v is ArrayLike<number> => Array.isArray(v) || ArrayBuffer.isView(v)
  const read = (x: any) => {
    if (typeof x?.shared !== "number") return x
    if (!data.shapes?.[x.shared]) throw new KultureError("bad_file", `"${file}" está estropeado: le falta una de las formas que comparten sus objetos.`)
    return data.shapes[x.shared]
  }
  const check = checked(file)
  let whose = ""
  const meshFrom = (m: any): PolyMesh => {
    m = read(m)
    check.mesh(m, whose)
    let mesh = made.get(m)
    if (!mesh) made.set(m, (mesh = pool.mesh(new PolyMesh(m.P, m.FO, m.FV, m.FR, m.FM, m.regions, isList(m.soft) && m.soft.length === m.FV.length * 3 ? floats(m.soft) : undefined))))
    return mesh
  }
  const floats = (l: ArrayLike<number>): Float32Array => (l instanceof Float32Array ? l : Float32Array.from(l)), indices = (l: ArrayLike<number>): Uint16Array => (l instanceof Uint16Array ? l : Uint16Array.from(l))
  const pack = <T extends Float32Array | Uint16Array>(list: ArrayLike<number>, make: (list: ArrayLike<number>) => T): T => {
    let t = typed.get(list)
    if (!t) typed.set(list, (t = pool.list(make(list))))
    return t as T
  }
  const keysFrom = (raw: any): Morphs["keys"] => {
    const keys = read(raw)
    check.morphs(keys, whose)
    let own = typed.get(keys) as Morphs["keys"] | undefined
    if (!own) typed.set(keys, (own = pool.keys(keys)))
    return own!
  }
  const takeFrom = (raw: any, mesh: PolyMesh): Take => {
    const held = read(raw), take = (held && takes.get(held)) ?? unpackedTake(held, mesh.nv)
    if (!take) throw new KultureError("bad_file", `"${file}" está estropeado: la tela en marcha de ${whose} no se entiende.`)
    takes.set(held, take)
    return take
  }
  const objects = new Map<string, Obj>()
  for (const [i, o] of [...(data.objects ?? [])].entries()) {
    check.object(o, i)
    whose = `"${o.id}"`
    const rev = nextRev(), told = !o.mesh && o.flow ? flowFrom(read(o.flow), file, whose) : undefined, mesh = o.mesh ? meshFrom(o.mesh) : told && isTold(told) ? toldStill(told) : undefined, pattern = read(o.pattern), uv = read(o.uv), sk = o.skin && { ...o.skin, idx: read(o.skin.idx), w: read(o.skin.w) }
    objects.set(o.id, {
      id: o.id, name: o.name, kind: o.kind, parent: o.parent ?? null, t: o.t, r: o.r, s: o.s, visible: o.visible !== false, ...(o.off === true ? { off: true } : {}),
      mesh,
      ...(mesh && o.flow ? { flow: told ?? flowFrom(read(o.flow), file, whose) } : {}),
      ...(mesh && isList(pattern) && pattern.length === mesh.P.length ? { pattern: { P: pool.list(reals(pattern)), FV: mesh.FV } } : {}),
      ...(mesh && o.morphs ? { morphs: { mesh, keys: keysFrom(o.morphs.keys), on: o.morphs.on ?? {}, ...(o.morphs.take ? { take: takeFrom(o.morphs.take, mesh) } : {}) } } : {}),
      ...(mesh && isList(uv) && uv.length === mesh.FV.length * 2 ? { uv: { data: pack(uv, floats), mesh } } : {}),
      ...(mesh && o.sheets ? sheetsFrom(o.sheets, mesh, (l) => { const v = read(l); return isList(v) ? pack(v, floats) : null }) : {}),
      ...(mesh && o.marks ? marksFrom(o.marks, mesh, (l) => { const v = read(l); return isList(v) ? pack(v, floats) : null }) : {}),
      clay: o.clay,
      ...(Array.isArray(o.texFrame) && o.texFrame.length === 16 ? { texFrame: o.texFrame } : {}),
      ...(o.rig ? { rig: { bones: o.rig.bones ?? [], pose: o.rig.pose ?? {}, poses: o.rig.poses ?? {}, clips: o.rig.clips ?? {}, ...(o.rig.limits ? { limits: o.rig.limits } : {}), ...(o.rig.soles ? { soles: o.rig.soles } : {}) } } : {}),
      ...(sk && isList(sk.idx) && isList(sk.w) ? { skin: { ...sk, idx: pack(sk.idx, indices), w: pack(sk.w, floats), mats: sk.mats ? pool.list(floats(sk.mats)) : undefined, ...midFrom(sk, read) } } : {}),
      ...(o.light ? { light: { ...DEFAULT_LIGHT, ...o.light } } : {}),
      ...(o.camera ? { camera: { ...DEFAULT_CAMERA, ...o.camera } } : {}),
      ...(o.kind === "empty" && o.force ? { force: checkedForce(o.force, whose) } : {}),
      ...(o.kind === "volume" && o.volume ? { volume: checkedVolume(o.volume.film ? { ...o.volume, film: gasFrom(read(o.volume.film), whose) } : o.volume, whose) } : {}),
      ...(o.motion ? { motion: checkedMotion(o.motion, whose) } : {}),
      ...(o.kind === "curve" && o.curve ? { curve: checkedCurve(o.curve, whose) } : {}),
      ...(mesh ? sourceFrom(read(o.source)) : {}),
      modifiers: modsFrom(o.modifiers, whose, meshFrom), materials: o.materials ?? [], smooth: o.smooth ?? 30, tags: o.tags ?? [], by: o.by ?? "archivo", rev, meshRev: rev, ...(o.visibleTo ? { visibleTo: o.visibleTo } : {}), ...(o.role ? { role: o.role } : {}),
    })
  }
  check.tree(objects)
  for (const o of objects.values()) {
    const g = o.source?.guide
    if (!g || g.curve) continue
    // La misma curva, no otra igual: si no, lo que va por ella creería que ha cambiado
    const curve = objects.get(g.id)?.curve
    objects.set(o.id, { ...o, source: patched(o.source!, { guide: curve ? { ...g, curve } : undefined }) })
  }
  for (const { id, component: c } of data.objects ?? []) if (c) objects.set(id, { ...objects.get(id)!, component: componentFrom(c, objects.get(id)!, objects, read(c.recipe)) })
  const materials = new Map<string, Material>([[DEFAULT_MATERIAL.id, DEFAULT_MATERIAL]])
  for (const m of data.materials ?? []) materials.set(m.id, m.motion ? { ...m, motion: checkedMotion(m.motion, `«${m.id}»`) } : m)
  // Los proyectos anteriores a la 0.4 no traen ajustes de escena: se usan los de un documento nuevo
  const scene: SceneSettings = { ...DEFAULT_SCENE, ...(data.scene ?? {}), environment: { ...DEFAULT_SCENE.environment, ...(data.scene?.environment ?? {}) }, fog: data.scene?.fog ? { ...DEFAULT_FOG, ...data.scene.fog } : null, aerial: data.scene?.aerial ? { ...DEFAULT_AERIAL, ...data.scene.aerial, ...(typeof data.scene.aerial.shade === "number" ? { shade: [data.scene.aerial.shade, data.scene.aerial.shade + 300] } : {}) } : null, drift: data.scene?.drift ? { ...DEFAULT_DRIFT, ...data.scene.drift } : null }
  const marks = momentsFrom(data.scene?.marks)
  if (scene.motion) Object.assign(scene, { motion: checkedMotion(scene.motion, "la escena") })
  if (marks) Object.assign(scene, { marks })
  else delete (scene as { marks?: unknown }).marks
  resolveLive({ objects, materials, scene })
  // Un corte rehecho puede salir con otro número de vértices que al guardar: sus pesos se calculan de nuevo
  for (const o of objects.values()) {
    const rig = o.skin && objects.get(o.skin.rig)
    if (o.skin && rig?.rig && o.modifiers.length && o.skin.n !== restMesh(o).nv) objects.set(o.id, { ...o, skin: computeSkin({ objects, materials, scene }, o, rig, o.skin.mode === "own" ? "auto" : o.skin.mode, o.skin.bone, o.skin.smooth, o.skin.without, false, !!o.skin.full) })
  }
  // El que se guardó sin nombre se llama como su archivo
  return Document.opened(data.name && data.name !== UNNAMED ? data.name : titleOf(file), { objects, materials, scene }, `Abrir ${basename(file)}`)
}

// ------------------------------------------------------------------ exportar

/** Las mallas que se exportan: las visibles. Con `ids`, lo que se pide por su nombre, aunque esté oculto, y lo que se ve de lo que cuelga de ello. */
export function drawable(state: State, ids?: readonly string[], inTime = false, kinds: readonly Obj["kind"][] = ["mesh"]): Obj[] {
  const all = [...state.objects.values()].filter((o) => kinds.includes(o.kind) && (o.kind !== "mesh" || o.mesh))
  /** Se ve, o se verá: `inTime` cuenta lo que ahora está oculto y aparece a mitad de la escena. */
  const seen = (o: Obj, within?: string): boolean => {
    if (isShown(state, o, within)) return true
    if (!inTime) return false
    for (let x: Obj | undefined = o; x && x.id !== within; x = x.parent ? state.objects.get(x.parent) : undefined) if (x.off || (!x.visible && !blinks(x))) return false
    return true
  }
  if (!ids) return all.filter((o) => seen(o))
  const wanted = new Set(ids.map((name) => getObject(state, name).id).flatMap((id) => [id, ...descendants(state, id).filter((o) => seen(o, id)).map((o) => o.id)]))
  return all.filter((o) => wanted.has(o.id))
}

/** Matriz que pasa de Z arriba (Kulture) a Y arriba (glTF): (x, y, z) → (x, z, -y). */
export const Z_UP_TO_Y_UP = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]
