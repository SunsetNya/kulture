// La escena en un instante. Es una función del documento y del tiempo: no guarda nada ni depende de por dónde se haya pasado
// antes, así que se puede pedir cualquier instante en cualquier orden, y dos muy juntos salen de las mismas cuentas.
//
// Lo que no se mueve es el mismo objeto, no una copia: quien dibuja sabe con mirar la referencia qué no tiene que volver a hacer.

import type { PolyMesh } from "../mesh/mesh.ts"
import { type Mat4, type Vec3, boxCenter, boxValid, m4, v3 } from "../math/vec.ts"
import { type Walk, placeRoute, routeOf, walk } from "../mesh/curve.ts"
import { extreme } from "../mesh/extremes.ts"
import { Probe } from "../query/probe.ts"
import type { Climb, Ground, Actor, Performer } from "../rig/act.ts"
import { posedWith } from "../rig/bind.ts"
import type { Faces } from "../rig/blend.ts"
import { type Pose, type RigDef, aim, blendBone, evalPose, moveWorld, qaxis, qconj, qeuler, qmul, qnorm, qrot, rotateWorld } from "../rig/rig.ts"
import { footageOf } from "../tex/footage.ts"
import { type Material, type Obj, type State, evaluatedMesh, restMesh, shownTriangles, worldBox, worldMatrix } from "./doc.ts"
import { KultureError } from "./errors.ts"
import { type Eyes, LISTENS, reckon } from "./formula.ts"
import { bendOf } from "./morph.ts"
import { wayTo } from "./naming.ts"
import { putAt } from "./paths.ts"
import { type Rule, type Seat, type Ways, obey, seatOf, turnOf, weightAt } from "./rules.ts"
import type { SceneSettings } from "./scene.ts"
import { timedSun } from "./sunpath.ts"
import { linearToHex } from "../tex/color.ts"
import { type Told, flowEnd, frameAt, frameMesh, isTold, rounds, toldMesh } from "./flow.ts"
import { filmEnd, lapped } from "../gas/film.ts"
import { nowIn, takeEnd } from "./take.ts"
import { shapedBy, linkedTo, refreshed } from "./live.ts"
import { modsKey } from "./modifiers.ts"
import { type Animated, type Drive, type Move, type Now, type Spot, type Value, railsOf, startOf, carrying, dressed, eulerOf, isEndless, isMoving, isPull, isRiding, besideWay, climbing, highIn, materialAt, motionEnd, motionRefs, placeAt, playsOf, stretchOf, valueOf, valuesAt, walkOf, wholeOf } from "./motion.ts"
import { lazily } from "./lazy.ts"

const pulse = lazily(import.meta.url)<typeof import("../sound/pulse.ts")>("../sound/pulse.ts")
const act = lazily(import.meta.url)<typeof import("../rig/act.ts")>("../rig/act.ts")

/** Lo que ya se ha rehecho con sus medidas de ese instante: nada, las figuras o también los componentes. */
type Done = "" | "figures" | "all"
type Plan = {
  readonly length: number
  /** Lo que se mueve por su cuenta, y las mallas de cada esqueleto de esos. */
  readonly movers: ReadonlyMap<string, Obj>
  readonly worn: ReadonlyMap<string, readonly Obj[]>
  /** Cámaras y luces que se mueven, ellas o lo que las lleva, y a dónde miran en el espacio de su padre. */
  readonly aims: ReadonlyMap<string, Vec3 | null>
  readonly materials: readonly Material[]
  /** Lo que depende de otros objetos por sus modificadores (un corte, una fila por una curva), primero aquello de lo que dependen los demás. */
  readonly linked: readonly string[]
  /** El humo y el fuego que no están quietos. */
  readonly airs: readonly string[]
  /** Los líquidos que caen. */
  readonly flows: readonly string[]
  /** Las telas en marcha. */
  readonly takes: readonly string[]
  /** Los componentes y las figuras a los que se les anima una medida: hay que rehacerlos. */
  readonly remade: readonly string[]
  /** Lo que se hizo por una curva que se mueve o cambia, y los componentes cuyo guion mira algo que cambia. */
  readonly led: readonly string[]
  /** ¿Cuáles las llevan ya puestas? Lo que se anima de ellas no se pone otra vez. */
  readonly done: Done
  /** ¿Cambia algo por su cuenta sin que nada empiece ni acabe? */
  readonly endless: boolean
  /** Con qué medidas salía por última vez lo que en algún momento no sale, por el instante (en veinticuatroavos) en que se miró. */
  readonly fits: Map<string, Readonly<Record<string, unknown>> | null>
  /** Lo que no ha salido con las medidas de un instante: cuándo y por qué. */
  readonly unfit: Map<string, { t: number; why: string }[]>
  /** Lo último que ha salido de cada cosa: lo que vuelve a estar igual es el mismo objeto. */
  readonly made: Map<string, unknown[]>
  /** Los esqueletos a los que les suena algo. */
  readonly actors: Map<string, Performer>
  /** Dónde estaba cada cosa en los instantes a los que hay que volver una y otra vez (cuando se cogió y cuando se soltó). */
  readonly anchors: Map<string, Mat4 | null>
}
const plans = new WeakMap<State, Plan>()
/** De qué escena es cada instante: pedir otro instante a partir de uno es pedírselo a la escena. */
const origins = new WeakMap<State, State>()
/** Lo que dura una escena en la que solo hay cosas que no acaban, en segundos: un rato. */
const WHILE = 4

/** ¿Se le anima algo que empieza así? */
const touches = (o: Obj, start: string): boolean => !!o.motion && ((o.motion.moves ?? []).some((m) => [...Object.keys(m.set ?? {}), ...Object.keys(m.shake?.by ?? {})].some((k) => k.startsWith(start))) || Object.values(o.motion.clips ?? {}).some((c) => Object.keys(c.tracks).some((k) => k.startsWith(start))) || Object.keys(o.motion.drives ?? {}).some((k) => k.startsWith(start)))

/**
 * Quien sabe rehacer una cosa con otras medidas lo pone aquí al cargarse: las operaciones no son de este módulo. La escena, con ese componente hecho con esos
 * parámetros, o con esa figura hecha con esas medidas; la misma si con esos no sale, y en `why` lo que lo impide.
 */
export const makers: { component?: (state: State, id: string, args: Readonly<Record<string, unknown>>, why?: (message: string) => void) => State; figure?: (state: State, id: string, params: Readonly<Record<string, unknown>>, why?: (message: string) => void) => State; /** Puesta al día con la curva por la que va, donde esté en esa escena. */ rail?: (state: State, id: string) => Obj } = {}

/** Lo que se sabe de una cosa sin saber de las demás: si se mueve, cuándo acaba (una pantalla quieta también pasa su película) y si no acaba nunca. De la misma cosa, una vez. */
const alone = new WeakMap<object, { moves: boolean; end: number; endless: boolean }>()
function aloneOf(o: Animated): { moves: boolean; end: number; endless: boolean } {
  let a = alone.get(o)
  if (!a) alone.set(o, (a = isMoving(o) ? { moves: true, end: motionEnd(o), endless: isEndless(o) } : { moves: false, end: "roughness" in o ? motionEnd(o) : 0, endless: false }))
  return a
}
const spans = new WeakMap<State, number>()
/** Lo que dura una escena, sin preparar nada más: se pregunta después de cada orden. */
/** ¿Hay alguna cuenta que escuche lo que suena? */
export const listens = (state: State): boolean => state.scene.sounds.length > 0 && [state.scene, ...state.materials.values(), ...state.objects.values()].some((o) => !!o.motion && (Object.values(o.motion.drives ?? {}).some((d) => LISTENS.test(d.text)) || (!!o.motion.rules && LISTENS.test(JSON.stringify(o.motion.rules)))))

function spanOf(state: State): number {
  const made = plans.get(state)?.length ?? spans.get(state)
  if (made !== undefined) return made
  let length = 0, endless = false, lap = 0
  const see = (o: Animated): void => { const a = aloneOf(o); if (a.end > length) length = a.end; endless ||= a.endless }
  for (const o of state.objects.values()) {
    if (o.motion || o.rig) see(o)
    const v = o.volume
    // Un humo que empieza o acaba dura hasta que ha subido del todo, o se ha ido
    if (v?.flow) for (const at of [v.flow.start, v.flow.end]) if (at !== null) length = Math.max(length, at + v.size[2] / Math.max(1e-3, v.flow.speed))
    if (v?.film) { length = Math.max(length, filmEnd(v.film)); endless ||= v.film.loop }
    // Unas partículas que no paran duran lo que lo demás; si no hay nada más, una vuelta entera
    if (o.flow && rounds(o.flow)) (endless = true), (lap = Math.max(lap, rounds(o.flow)))
    else if (o.flow) length = Math.max(length, flowEnd(o.flow))
    if (o.morphs?.take) length = Math.max(length, takeEnd(o.morphs.take))
  }
  for (const m of state.materials.values()) see(m)
  see(state.scene)
  // Lo que se mueve con la música dura lo que ella
  if (listens(state)) { length = Math.max(length, pulse().silentFrom(state.scene)); endless ||= state.scene.sounds.some((s) => s.loop) }
  if (!length && endless) length = lap || WHILE
  spans.set(state, length)
  return length
}

/** `done`: qué lleva ya las medidas de este instante. */
function planOf(state: State, done: Done = ""): Plan {
  let plan = plans.get(state)
  if (plan) return plan
  const movers = new Map<string, Obj>(), worn = new Map<string, Obj[]>(), aims = new Map<string, Vec3 | null>()
  for (const o of state.objects.values()) {
    if (!(o.motion || o.rig) || !aloneOf(o).moves) continue
    movers.set(o.id, o)
    if (o.rig) worn.set(o.id, [])
  }
  const materials = [...state.materials.values()].filter((m) => isMoving(m) || footageOf(m).length)
  if (movers.size)
    for (const o of state.objects.values()) {
      if (o.skin) worn.get(o.skin.rig)?.push(o)
      if (!o.light && !o.camera) continue
      let up: Obj | undefined = o
      while (up && !movers.has(up.id)) up = up.parent ? state.objects.get(up.parent) : undefined
      if (!up) continue
      const aim = o.light?.aim ?? o.camera?.aim ?? null, parent = o.parent && state.objects.get(o.parent)
      aims.set(o.id, aim && parent ? m4.point(m4.invert(worldMatrix(state, parent)), aim) : aim)
    }
  const flows = [...state.objects.values()].filter((o) => o.flow), takes = [...state.objects.values()].filter((o) => o.morphs?.take)
  const linked: string[] = [], seen = new Set<string>(), visit = (id: string): void => {
    const o = state.objects.get(id)
    if (!o || seen.has(id)) return
    seen.add(id)
    const on = linkedTo(o.modifiers)
    for (const x of on) visit(x)
    if (on.length) linked.push(id)
  }
  if (movers.size) for (const o of state.objects.values()) if (o.modifiers.length) visit(o.id)
  const remade: string[] = []
  for (const o of movers.values()) if ((o.component && touches(o, "component.args.")) || (o.source && touches(o, "source.params."))) remade.push(o.id)
  // Solo si se mueve algo que otro mire: buscarlo no cuesta nada, y casi nunca lo hay
  const led: string[] = [], live = new Set<string>(), shifts = (id: string): boolean => { for (let o = state.objects.get(id), n = 0; o && n < 256; o = o.parent ? state.objects.get(o.parent) : undefined, n++) if (movers.has(o.id)) return true; return live.has(id) }
  for (const id of linked) if (linkedTo(state.objects.get(id)!.modifiers).some(shifts)) live.add(id)
  if (movers.size) for (const o of state.objects.values()) if ((o.source?.guide && !o.source.edited && shifts(o.source.guide.id)) || o.component?.reads.some((r) => shifts(r.id))) led.push(o.id), live.add(o.id)
  const endless = aloneOf(state.scene).endless || [...movers.values(), ...materials].some((o) => aloneOf(o).endless), length = spanOf(state)
  plans.set(state, (plan = { length, remade, led, done, endless, movers, worn, aims, materials, linked, airs: [...state.objects.values()].filter((o) => o.volume?.flow || o.volume?.film).map((o) => o.id), flows: flows.map((o) => o.id), takes: takes.map((o) => o.id), fits: new Map(), unfit: new Map(), made: new Map(), actors: new Map(), anchors: new Map() }))
  return plan
}

/** Uno de los últimos que han salido, si es igual al que se pide; si no, el nuevo. */
function same<T>(plan: Plan, key: string, is: (old: T) => boolean, make: () => T): T {
  let list = plan.made.get(key) as T[] | undefined
  if (!list) plan.made.set(key, (list = []))
  let hit = list.find(is)
  if (!hit) {
    if (list.length >= 4) list.shift()
    list.push((hit = make()))
  }
  return hit
}

/** De unas partículas en un instante, en cuál (desde que empiezan). */
const instants = new WeakMap<Obj, number>(), told = (f: Told, o: Obj, i: number): Obj => { if (i >= 0 && "motes" in f) instants.set(o, rounds(f) ? i : i - f.start); return o }
/** Las mismas partículas que en `mid`, donde están en `o`: con el obturador abierto ninguna deja su hueco a otra (motes/motes.ts). */
export function heldAs(o: Obj, mid: Obj | undefined): Obj {
  const t = instants.get(o), m = mid && instants.get(mid)
  if (t === undefined || m === undefined || t === m || !o.flow || !isTold(o.flow)) return o
  // Justo al dar la vuelta, uno cae al final y otro al principio: se cuenta desde la vuelta siguiente
  const flow = o.flow, lap = rounds(flow), base = flow.start + m + lap, off = t - m - (lap ? Math.round((t - m) / lap) * lap : 0)
  return formed({ ...o }, () => toldMesh(flow, base + off, base))
}

/** Un objeto cuya malla se hace la primera vez que alguien la mira. */
function formed(o: Obj, make: () => PolyMesh): Obj {
  let mesh: PolyMesh | undefined
  return Object.defineProperty({ ...o }, "mesh", { enumerable: true, configurable: true, get: () => (mesh ??= make()) })
}

const near = (a: unknown, b: unknown): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i] || (typeof v === "object" && near(v, b[i]))))
/** Lo mismo con tres números: se pregunta por cada cosa que se mueve, y varias veces. */
const near3 = (a: Vec3, b: Vec3): boolean => a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2])
const sameSet = (a: Now["set"], b: Now["set"]): boolean => {
  let n = 0
  for (const k in a) { if (!near(a[k], b[k])) return false; n++ }
  for (const _ in b) n--
  return n === 0
}

/** ¿Hace algo ese esqueleto? Le suena una animación, o alguno de sus huesos va a un sitio o sigue una regla. */
const acts = (o: Obj): boolean => !!o.rig && (playsOf(o).some((p) => o.rig!.clips[p.clip]?.keys.length) || !!o.motion?.moves?.some((m) => m.bone !== undefined) || bossed(o))
/** ¿Hay huesos suyos que sigan una regla o una cuenta? */
const bossed = (o: Obj): boolean => !!o.motion?.rules?.some((r) => r.bone !== undefined) || Object.keys(o.motion?.drives ?? {}).some((k) => k.startsWith("pose."))
/** Lo que se pone antes de saber dónde está algo, por orden: su reloj y su sitio. */
const SEATS = ["r", "r.0", "r.1", "r.2", "turn.0", "turn.1", "turn.2", "s", "s.0", "s.1", "s.2", "t", "t.0", "t.1", "t.2"]

/** De unas cuentas, las del sitio, en el orden en que se ponen, y las de los demás valores. De las mismas, una vez. */
const sorted = new WeakMap<object, { seats: readonly string[]; rest: readonly string[] }>()
function sortOf(drives: { readonly [what: string]: Drive }): { seats: readonly string[]; rest: readonly string[] } {
  let s = sorted.get(drives)
  if (!s) sorted.set(drives, (s = { seats: SEATS.filter((k) => drives[k]), rest: Object.keys(drives).filter((k) => k !== "time" && !k.startsWith("pose.") && !SEATS.includes(k)) }))
  return s
}

/** Lo que ya se sabe de las pisadas de un esqueleto, y de qué salió. */
const walked = new WeakMap<RigDef, { deps: readonly unknown[]; actor: Actor }[]>()
/**
 * Todo lo que decide por dónde va un personaje y qué le suena: lo suyo sin lo que hacen sus huesos por su cuenta, y las cosas de
 * las que cuelga, que lo llevan o a las que mira, con las de ellas. Si es lo mismo que antes, sus pisadas también.
 */
function pathOf(state: State, o: Obj): unknown[] {
  const out: unknown[] = [o.t, o.r, o.s, o.parent, o.motion?.plays, o.motion?.clips, o.motion?.drives, ...(o.motion?.rules ?? []).filter((r) => r.bone === undefined), ...(o.motion?.moves ?? []).filter((m) => m.bone === undefined)], seen = new Set([o.id])
  const see = (x: Obj, whole: boolean): void => {
    const moves = (x.motion?.moves ?? []).filter((m) => whole || m.bone === undefined)
    for (const id of [...(x.parent ? [x.parent] : []), ...motionRefs({ ...x.motion, moves })]) {
      if (seen.has(id)) continue
      seen.add(id)
      const y = state.objects.get(id)
      out.push(id, y)
      if (y) see(y, true)
    }
  }
  see(o, false)
  return out
}

/** Lo que pregunta una cuenta de `me`, desde un instante. */
class Asker implements Eyes {
  private readonly from: Moment
  readonly t: number
  readonly me: string
  readonly value: Value | undefined
  readonly of: object
  constructor(from: Moment, me: string, value: Value | undefined) {
    this.from = from
    this.t = from.t
    this.me = me
    this.value = value
    this.of = from.plan
  }
  world(id: string, t: number): Mat4 | null { return this.from.state.objects.has(id) ? this.from.at(t).world(id) : null }
  center(id: string, t: number): Vec3 | null { return this.from.state.objects.has(id) ? this.from.at(t).center(id) : null }
  bone(id: string, bone: string, u: number, t: number): Vec3 | null {
    const o = this.from.state.objects.get(id), m = this.from.at(t)
    if (!o?.rig) return null
    const p = evalPose(o.rig.bones, m.skeleton(id)), i = p.index.get(bone)
    return i === undefined ? null : m4.point(m.world(id), v3.lerp(p.head[i], p.tail[i], u))
  }
  bend(id: string, bone: string, axis: string | undefined, t: number): number | null {
    if (!this.from.state.objects.get(id)?.rig?.bones.some((b) => b.name === bone)) return null
    const p = this.from.at(t).skeleton(id)[bone]
    return axis === undefined ? bendOf(p) : eulerOf(p?.q ?? [0, 0, 0, 1])[Math.max(0, "xyz".indexOf(axis))]
  }
  get(of: "object" | "material" | "scene", id: string, what: string, t: number): Value | undefined { return this.from.at(t).valueNow(of, id, what) }
  mark(name: string): number | null { return this.from.state.scene.marks?.find((m) => m.name === name)?.time ?? null }
  hear(what: "level" | "hits", id: string | undefined, band: string | readonly [number, number], t: number): number | { count: number; ago: number } | null {
    const { scene } = this.from.state, { BANDS, chosen, hitsBy, levelAt } = pulse(), sounds = chosen(scene, id), reach = typeof band === "string" ? BANDS[band] : band
    if (!reach) throw new KultureError("bad_params", `No hay ningún trozo «${String(band)}»: hay ${Object.keys(BANDS).join(", ")}, o [desde, hasta] en hercios.`, { path: "formula" })
    return sounds && (what === "level" ? levelAt(scene, sounds, reach, t) : hitsBy(scene, sounds, reach, t))
  }
}

/** Un instante. Cada cosa se calcula cuando se pide: lo que depende de otra la encuentra ya en su sitio. */
class Moment implements Ways {
  readonly state: State
  readonly plan: Plan
  readonly t: number
  /** Lo que se mueve, ya en su sitio (aunque sea el de siempre). */
  readonly out = new Map<string, Obj>()
  readonly nows = new Map<string, Now>()
  readonly worlds = new Map<string, Mat4>()
  readonly poses = new Map<string, { pose: Pose; faces: Faces }>()
  /** El segundo que es para lo que lleva su propio reloj. */
  private readonly clocks = new Map<string, number>()
  /** Los valores de cada material y los de la escena, con los que mandan otros. */
  private readonly values = new Map<string, Now["set"]>()
  /** Lo que se está calculando: dos cosas que dependen una de otra no se persiguen sin fin. */
  private readonly busy = new Set<string>()
  /** De quién no se mira el reloj: sus pisadas ya se cuentan en su tiempo. */
  private readonly raw: string | undefined
  constructor(state: State, plan: Plan, t: number, raw?: string) {
    this.state = state
    this.plan = plan
    this.t = t
    this.raw = raw
  }

  // ---------------------------------------------------------------- lo que manda uno sobre otro

  /** Lo que da una cuenta, si da algo de la misma clase que lo que había. Si no se puede echar, se queda lo que había: quien la puso ya lo comprobó. */
  private driven(me: string, d: Drive, value: Value | undefined, what = ""): Value | undefined {
    const r = reckon(d.text, new Asker(this, me, value))
    this.said?.set(what, { ...r, was: value })
    if ("why" in r) return undefined
    let v = r.v as Value
    if (typeof value === "boolean") return !!v
    if (typeof value === "string" && Array.isArray(v) && v.length === 3) v = linearToHex(v[0], v[1], v[2])
    // Un tamaño con un solo número es el mismo por los tres lados
    if (what === "s" && typeof v === "number") v = [v, v, v]
    if (value !== undefined && value !== null && (typeof v !== typeof value || (Array.isArray(value) && (!Array.isArray(v) || v.length !== value.length)))) return undefined
    if (typeof v === "number" && d.within) v = Math.min(d.within[1] ?? Infinity, Math.max(d.within[0] ?? -Infinity, v))
    return d.whole ? (wholeOf(v) as Value) : v
  }
  /** Lo que ha dado cada cuenta de lo que se mira, para quien la está poniendo. */
  said: Map<string, ({ v: unknown } | { why: string; hint?: string }) & { was?: Value }> | null = null
  /** Cuánto vale algo de otro, por su nombre. */
  valueNow(of: "object" | "material" | "scene", id: string, what: string): Value | undefined {
    const o: Animated | undefined = of === "scene" ? this.state.scene : of === "material" ? this.state.materials.get(id) : this.state.objects.get(id), way = o && wayTo(o, what)
    if (!o || !way) return undefined
    if (of !== "object") {
      const set = this.settled(of === "scene" ? "" : id, o)
      // El sol que va por la hora está donde le toque a la de ahora, no a la del documento
      if (of === "scene" && this.state.scene.environment.sun?.when && /^environment\.sun\.(elevation|azimuth)$/.test(way)) return timedSun(dressed(this.state.scene, set).environment.sun!)[way.slice(16) as "elevation" | "azimuth"]
      return valueIn(o, set, way)
    }
    if (/^[trs](\.\d)?$/.test(way)) { const x = this.plan.movers.has(id) ? this.seat(id) : (o as Obj), v = x[way[0] as "t"]; return way.length > 1 ? v[Number(way[2])] : v }
    if (way.startsWith("pose.")) return undefined
    return this.plan.movers.has(id) ? valueIn(o, this.busy.has(id) ? this.apart(id) : this.valued(id).set, way) : valueOf(o, way)
  }
  /** Los valores de algo que se está colocando, sin su sitio: su altura puede depender de lo ancho de su bisel. */
  private apart(id: string): Now["set"] {
    const key = `${id}!`, had = this.values.get(key), o = this.plan.movers.get(id)!
    if (had) return had
    const set = valuesAt(o, this.clocks.get(id) ?? this.t), drives = o.motion?.drives
    this.values.set(key, set)
    if (drives) for (const what of sortOf(drives).rest) { const v = this.driven(id, drives[what], valueIn(o, set, what), what); if (v !== undefined) set[what] = v }
    return set
  }
  /** Los valores de un material o de la escena en este instante. */
  settled(key: string, o: Animated): Now["set"] {
    const id = `${key}+`, had = this.values.get(id)
    if (had) return had
    const { drives } = o.motion ?? {}, clock = drives?.time ? Number(this.driven(key, drives.time, this.t, "time") ?? this.t) : this.t, set = valuesAt(o, Math.max(0, clock))
    this.values.set(id, set)
    if (drives && !this.busy.has(id)) {
      this.busy.add(id)
      for (const what in drives) if (what !== "time") { const v = this.driven(key, drives[what], valueIn(o, set, what), what); if (v !== undefined) set[what] = v }
      this.busy.delete(id)
    }
    return set
  }
  number(v: number | string | undefined, usual: number): number {
    if (typeof v !== "string") return v ?? usual
    const r = reckon(v, new Asker(this, this.boss, usual))
    return "v" in r && typeof r.v === "number" ? r.v : usual
  }
  /** De quién es la regla que se está mirando. */
  private boss = ""

  // ---------------------------------------------------------------- dónde está cada cosa

  /** El sitio de un objeto que se mueve: lo que hacen sus movimientos, lo que mandan sus cuentas y, al final, sus reglas. */
  seat(id: string): Now {
    const had = this.nows.get(id), o = this.plan.movers.get(id)!
    if (had) return had
    if (this.busy.has(id)) return { t: o.t, r: o.r, s: o.s, aim: null, set: {} }
    this.busy.add(id)
    const drives = o.motion?.drives, rules = o.motion?.rules, up = (): Mat4 | null => (o.parent ? this.world(o.parent) : null)
    const clock = drives?.time && this.raw !== id ? Math.max(0, Number(this.driven(id, drives.time, this.t, "time") ?? this.t)) : this.t
    if (clock !== this.t) this.clocks.set(id, clock)
    // Lo que solo va por cuentas y reglas parte de como está en el documento
    const now = !o.motion?.moves && !o.motion?.clips ? startOf(o, this.plan.aims.get(id) ?? null) : placeAt(o, clock, { aim: this.plan.aims.get(id) ?? null, up, spot: (s) => this.spot(s), carried: (m) => this.carried(o, m) })
    if (drives) for (const what of sortOf(drives).seats) carrying(now, () => this.placed(o, now, what, drives[what], up()))
    if (rules) for (const r of rules) if (r.bone === undefined) this.follow(o, now, r, up())
    this.busy.delete(id)
    this.nows.set(id, now)
    return now
  }
  /** El sitio, el giro o el tamaño que manda una cuenta. El sitio va en el mundo, como el que dan las preguntas. */
  private placed(o: Obj, now: Now, what: string, d: Drive, P: Mat4 | null): void {
    if (what[1] === "u") {
      // Lo que gira sobre un eje suyo, además de como ya esté
      const v = this.driven(o.id, d, 0, what), k = Number(what[5])
      if (typeof v === "number") now.r = eulerOf(qnorm(qmul(qeuler(now.r), qaxis([0, 1, 2].map((i) => +(i === k)) as Vec3, v))))
      return
    }
    const k = what[0] as "t" | "r" | "s", i = what.length > 1 ? Number(what[2]) : -1, was: Vec3 = k === "t" && P ? m4.point(P, now.t) : now[k], v = this.driven(o.id, d, i < 0 ? was : was[i], what)
    if (v === undefined) return
    const next = i < 0 ? ([...(v as readonly number[])] as Vec3) : (was.map((x, n) => (n === i ? (v as number) : x)) as Vec3)
    now[k] = k === "t" && P ? m4.point(m4.invert(P), next) : next
  }
  /** Una regla con lo que se le haya animado, y cuánto manda ahora. */
  private rule(r: Rule, set: Now["set"], t: number): { r: Rule; k: number } {
    let own = ""
    for (const what in set) if (what.startsWith("motion.rules.")) { own ||= `motion.rules.${r.name.replace(/[\\.]/g, "\\$&")}.`; if (what.startsWith(own)) r = putAt(r, what.slice(own.length), set[what]) }
    const k = weightAt(r, t)
    return { r, k: k > 0 ? k * Math.min(1, Math.max(0, this.number(r.influence, 1))) : 0 }
  }
  private follow(o: Obj, now: Now, asked: Rule, parent: Mat4 | null): void {
    this.boss = o.id
    const { r, k } = this.rule(asked, now.set, this.t), P = r.type === "limit" && r.local ? null : parent
    if (!(k > 0)) return
    this.shape = { o, now }
    // Sin nadie de quien cuelgue, su sitio en el mundo es el suyo
    const was: Seat = P || !(now.s[0] > 0 && now.s[1] > 0 && now.s[2] > 0) ? seatOf(P ? m4.mul(P, m4.compose(now.t, now.r, now.s)) : m4.compose(now.t, now.r, now.s)) : { p: now.t, q: qeuler(now.r), s: now.s }, to = obey(r, was, k, this)
    this.shape = null
    if (to === was) return
    const change = (): void => {
      if (to.q !== was.q) { const turn = qmul(to.q, qconj(was.q)), p = P ? turnOf(P) : null, q = qeuler(now.r); now.r = eulerOf(qnorm(p ? qmul(qconj(p), qmul(turn, qmul(p, q))) : qmul(turn, q))) }
      if (to.s !== was.s) now.s = now.s.map((v, i) => (v * to.s[i]) / (was.s[i] || 1)) as Vec3
      if (to.p !== was.p) now.t = P ? m4.point(m4.invert(P), to.p) : to.p
    }
    if (r.type !== "aim" || !(o.camera || o.light)) return carrying(now, change)
    change()
    const at = this.spot(r.at)
    if (at && k >= 1) now.aim = P ? m4.point(m4.invert(P), at) : at
  }
  /** El objeto al que se le pone una regla, para saber hasta dónde llega. */
  private shape: { o: Obj; now: Now } | null = null
  reach(s: Seat, way: Vec3): number {
    const { o, now } = this.shape ?? {}, l = qrot(qconj(s.q), way)
    if (!o || !now) return 0
    let far = -Infinity
    for (const { x, rel } of this.bodyOf(o)) {
      const shown = x === o && Object.keys(now.set).some((k) => k.startsWith("modifiers.") || k.startsWith("morphs.")) ? dressed(o, now) : x, { P } = restMesh(shown)
      if (!P.length) continue
      const d = v3.mul(s.s, l), [a, b, c] = [0, 4, 8].map((k) => rel[k] * d[0] + rel[k + 1] * d[1] + rel[k + 2] * d[2]), i = extreme(P, a, b, c)
      far = Math.max(far, a * P[i] + b * P[i + 1] + c * P[i + 2] + v3.dot(d, [rel[12], rel[13], rel[14]]))
    }
    return Number.isFinite(far) ? far : 0
  }
  /** Las mallas de algo y de lo que cuelga de ello, en su espacio, como están en el documento. */
  private bodyOf(o: Obj): { x: Obj; rel: Mat4 }[] {
    return same<{ x: Obj; rel: Mat4 }[]>(this.plan, `${o.id}:cuerpo`, () => true, () => {
      const inv = m4.invert(worldMatrix(this.state, o)), out: { x: Obj; rel: Mat4 }[] = o.mesh ? [{ x: o, rel: m4.identity() }] : [], see = (id: string, n: number): void => { if (n < 64) for (const c of this.kids(id)) { if (c.mesh && c.visible) out.push({ x: c, rel: m4.mul(inv, worldMatrix(this.state, c)) }); see(c.id, n + 1) } }
      see(o.id, 0)
      return out
    })
  }
  private kids(id: string): readonly Obj[] {
    const all = same<Map<string, Obj[]>>(this.plan, ":hijos", () => true, () => { const m = new Map<string, Obj[]>(); for (const o of this.state.objects.values()) if (o.parent) { const l = m.get(o.parent); if (l) l.push(o); else m.set(o.parent, [o]) } return m })
    return all.get(id) ?? []
  }
  /** El centro de lo que ocupa. */
  center(id: string): Vec3 {
    const o = this.state.objects.get(id)!, W = this.world(id), all = this.bodyOf(o)
    if (!all.length) return [W[12], W[13], W[14]]
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (const { x } of all) {
      const { min, max } = evaluatedMesh(this.obj(x.id)).bbox(), w = this.world(x.id)
      for (let i = 0; i < 8; i++) { const p = m4.point(w, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]); for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k])) }
    }
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  }
  curve(id: string): Walk | null {
    const c = this.state.objects.get(id) && this.obj(id).curve, W = this.world(id)
    return c ? same<{ c: unknown; W: Mat4; walk: Walk }>(this.plan, `${id}:curva`, (x) => x.c === c && near(x.W, W), () => ({ c, W, walk: walk(placeRoute(routeOf(c), W)) })).walk : null
  }
  skin(id: string): Probe | null {
    const o = this.state.objects.get(id)?.mesh && this.obj(id), W = o && this.world(id)
    if (!o) return null
    const tri = shownTriangles(o)
    return same<{ tri: unknown; W: Mat4; probe: Probe }>(this.plan, `${id}:piel`, (x) => x.tri === tri && near(x.W, W), () => ({ tri, W: W as Mat4, probe: new Probe(tri.positions, tri.normals, W as Mat4) })).probe
  }

  /** El sitio de un objeto y, además, los valores que mandan otros. */
  private valued(id: string): Now {
    const now = this.seat(id), drives = this.plan.movers.get(id)!.motion?.drives
    const rest = drives && sortOf(drives).rest
    if (!rest?.length) return now
    const o = this.plan.movers.get(id)!, key = `${id}=`
    if (this.values.has(key) || this.busy.has(key)) return now
    this.busy.add(key)
    for (const what of rest) {
      const v = this.driven(id, drives[what], valueIn(o, now.set, what), what)
      if (v !== undefined) now.set[what] = v
    }
    this.busy.delete(key)
    this.values.set(key, now.set)
    return now
  }

  /** Un objeto en su sitio, sin posar todavía: eso va al final. */
  obj(id: string): Obj {
    const o = this.plan.movers.get(id)
    if (!o) return this.state.objects.get(id)!
    const had = this.out.get(id)
    if (had) return had
    if (this.busy.size && (this.busy.has(id) || this.busy.has(`${id}=`))) return o
    const now = this.valued(id)
    type Made = { now: Now; obj: Obj }
    const put = same<Made>(this.plan, id, (x) => near3(x.now.t, now.t) && near3(x.now.r, now.r) && near3(x.now.s, now.s) && sameSet(x.now.set, now.set), () => { const obj = dressed(o, now), { done } = this.plan; return { now, obj: done && ((done === "all" && obj.component !== o.component) || obj.source !== o.source) ? { ...obj, ...(done === "all" ? { component: o.component } : {}), source: o.source } : obj } }).obj
    this.out.set(id, put)
    return put
  }

  world(id: string): Mat4 {
    let w = this.worlds.get(id)
    if (!w) {
      const o = this.state.objects.get(id)!, { t, r, s } = this.plan.movers.has(id) ? this.seat(id) : o, m = m4.compose(t, r, s)
      w = o.parent ? m4.mul(this.world(o.parent), m) : m
      // Preguntado a mitad de colocarlo, no es su sitio todavía
      if (!this.busy.has(id)) this.worlds.set(id, w)
    }
    return w
  }

  /** La misma escena en otro instante. */
  at(t: number): Moment {
    if (t === this.t) return this
    // Mil que miran a otro hace cuatro décimas miran el mismo instante
    let m = this.others.get(t)
    if (!m) { if (this.others.size > 64) this.others.clear(); this.others.set(t, (m = new Moment(this.state, this.plan, t))) }
    return m
  }
  private readonly others = new Map<number, Moment>()
  private ago(lag: number): Moment {
    return this.at(Math.max(0, this.t - lag))
  }

  /** Dónde está un sitio. null si ya no existe aquello a lo que va pegado. */
  spot(s: Spot, lag = 0): Vec3 | null {
    if (!isRiding(s)) return s
    const m = this.frame(s.on, s.bone, lag)
    return m && m4.point(m, s.at)
  }

  /** El espacio de un objeto en el mundo o, de un esqueleto, el que lleva uno de sus huesos (con el hueso en reposo, el del esqueleto). */
  frame(id: string, bone?: string, lag = 0): Mat4 | null {
    if (lag > 0) return this.ago(lag).frame(id, bone)
    const o = this.state.objects.get(id)
    return !o ? null : bone === undefined ? this.world(id) : o.rig ? boneFrame(this.world(id), o.rig, this.skeleton(id), bone) : null
  }

  /** Lo que se ha movido un objeto, en el espacio de su padre, desde que alguien lo cogió: lo mismo que quien lo lleva, hasta que lo suelta. */
  private carried(o: Obj, m: Move): Mat4 | null {
    const { on, bone } = m.held!, part = (t: number): Mat4 | null => {
      const at = this.at(t), H = at.frame(on, bone), P = o.parent ? at.world(o.parent) : null
      return H && (P ? m4.mul(m4.invert(P), H) : H)
    }
    // Los instantes en que se coge y se suelta son los mismos para toda la escena: se calculan una vez
    const fixed = (t: number): Mat4 | null => {
      const key = JSON.stringify([o.id, on, bone, t]), { anchors } = this.plan
      if (!anchors.has(key)) anchors.set(key, part(t))
      return anchors.get(key)!
    }
    const from = fixed(m.start), to = this.t >= m.end ? fixed(m.end) : part(this.t)
    return from && to && m4.mul(to, m4.invert(from))
  }

  /** Un esqueleto al que le suena algo: lo que sabe de sus pisadas vale para todos los instantes. */
  private actor(id: string): Performer {
    const { plan, state } = this
    let actor = plan.actors.get(id)
    if (actor) return actor
    const o = state.objects.get(id)!, at = (t: number) => new Moment(state, plan, t, o.motion?.drives?.time ? id : undefined), deps = pathOf(state, o), known = walked.get(o.rig!) ?? [], had = known.find((x) => x.deps.length === deps.length && x.deps.every((d, i) => d === deps[i])), grounds: Ground[] = [(t) => at(t).world(id)], seen = new Set<string>()
    let travels = false, until = 0
    // Lo que lo lleva y se mueve también puede ser su suelo: el tren por el que anda
    const under = (on: string, bone?: string): void => {
      const key = JSON.stringify([on, bone])
      if (seen.has(key) || on === id || !state.objects.has(on)) return
      seen.add(key)
      grounds.push((t) => {
        const m = at(t), F = m.frame(on, bone)
        return F ? m4.mul(m4.invert(F), m.world(id)) : m.world(id)
      })
    }
    for (let x: Obj | undefined = o; x; x = x.parent ? state.objects.get(x.parent) : undefined) {
      if (!plan.movers.has(x.id)) continue
      const moves = (x.motion?.moves ?? []).filter((m) => m.bone === undefined), takes = playsOf(x).filter((p) => x!.motion?.clips?.[p.clip])
      if (!moves.length && !takes.length) continue
      travels = true
      until = Math.max(until, ...moves.map((m) => m.end), ...(takes.length ? [motionEnd(x)] : []))
      if (x !== o) under(x.id)
      for (const m of moves) if (m.held) under(m.held.on, m.held.bone)
    }
    /** Quién de este esqueleto lleva cogida en ese instante una cosa, o aquello de lo que cuelga, y desde cuándo. */
    const holder = (on: string, t: number): { bone?: string; since: number } | null => {
      for (let x = state.objects.get(on); x; x = x.parent ? state.objects.get(x.parent) : undefined) for (const m of x.motion?.moves ?? []) if (m.held?.on === id && t > m.start && t <= m.end) return { bone: m.held.bone, since: m.start }
      return null
    }
    // Por dónde anda subiendo o bajando: el último camino que haya empezado
    const trips = (o.motion?.moves ?? []).filter((m) => m.path && m.bone === undefined).sort((a, b) => a.start - b.start), climb = (t: number): Climb | null => {
      const m = trips.reduce((a, b) => (b.start <= t ? b : a), trips[0])
      if (!m.relief) return null
      const now = at(t), x = now.obj(id), place = m4.compose(x.t, x.r, x.s), up = highIn(o.parent ? now.world(o.parent) : null), metre = stretchOf(m), { s, lift } = climbing(m, t)
      return { relief: m.relief, place, up, metre, level: v3.dot(up, m4.point(place, m.of ?? [0, 0, 0])) - lift * metre, trace: (p) => { const b = besideWay(walkOf(m), p, up, s * metre); return { s: b.s / metre, left: b.left / metre, way: b.way } } }
    }
    const base = had?.actor ?? new (act().Actor)(o, { grounds, travels, until, ...(trips.some((m) => m.relief) ? { climb } : {}) })
    if (!had) walked.set(o.rig!, [...known.slice(-7), { deps, actor: base }])
    plan.actors.set(id, (actor = new (act().Performer)(base, o, (mesh) => state.objects.get(mesh)?.morphs?.on ?? {}, {
      frame: (s, t, mine, plain) => {
        if (!isRiding(s)) return m4.invert(at(t).world(id))
        if (plain && s.on === id && s.bone !== undefined) return boneFrame(m4.identity(), o.rig!, plain, s.bone)
        const held = s.on === id ? null : holder(s.on, t), when = held?.bone !== undefined && mine.has(held.bone) ? held.since : t
        if (plain && held?.bone !== undefined && when === t) return null
        const m = at(when), F = m.frame(s.on, s.bone)
        return F && m4.mul(m4.invert(m.world(id)), F)
      },
      rides: (s, t) => (isRiding(s) ? (s.on === id ? (s.bone ?? null) : (holder(s.on, t)?.bone ?? null)) : null),
      up: (t) => v3.norm(m4.dir(m4.invert(at(t).world(id)), [0, 0, 1])),
    })))
    return actor
  }

  /** La pose y los gestos de un esqueleto. */
  private acted(id: string): { pose: Pose; faces: Faces } {
    let made = this.poses.get(id)
    if (!made) {
      const o = this.state.objects.get(id)!
      if (o.motion?.drives?.time) this.seat(id)
      made = acts(o) ? this.actor(id).at(this.clocks.get(id) ?? this.t) : { pose: o.rig!.pose, faces: {} }
      // Mientras se ponen sus reglas, quien pregunte por otro hueso suyo ve la pose sin ellas
      this.poses.set(id, made)
      if (bossed(o)) this.poses.set(id, (made = { ...made, pose: this.bones(o, made.pose) }))
    }
    return made
  }
  /** Una pose con lo que mandan las cuentas de sus huesos y, después, sus reglas. */
  private bones(o: Obj, pose: Pose): Pose {
    const { bones } = o.rig!, W = this.world(o.id), { drives = {}, rules = [] } = o.motion!, set = this.plan.movers.has(o.id) ? this.seat(o.id).set : {}, Wq = turnOf(W)
    for (const what in drives) {
      const [, bone, axis] = /^pose\.((?:\\.|[^.\\])+)(?:\.([012]))?$/.exec(what) ?? [], name = bone?.replace(/\\(.)/g, "$1")
      if (!name || !bones.some((b) => b.name === name)) continue
      const was = eulerOf(pose[name]?.q ?? [0, 0, 0, 1]), v = this.driven(o.id, drives[what], axis === undefined ? was : was[Number(axis)], what)
      if (v !== undefined) pose = { ...pose, [name]: { ...pose[name], q: qeuler(axis === undefined ? ([...(v as readonly number[])] as Vec3) : (was.map((x, i) => (i === Number(axis) ? (v as number) : x)) as Vec3)) } }
    }
    for (const asked of rules) {
      if (asked.bone === undefined) continue
      this.boss = o.id
      const { r, k } = this.rule(asked, set, this.t), posed = evalPose(bones, pose), i = posed.index.get(asked.bone)
      if (!(k > 0) || i === undefined) continue
      if (r.type === "path" && r.chain) { pose = this.strung(o, pose, r, i, k); continue }
      const size = m4.dir(W, [0, 0, 1]), was: Seat = { p: m4.point(W, posed.head[i]), q: qmul(Wq, qmul(posed.q[i], qconj(posed.rest[i]))), s: v3.scale([1, 1, 1], v3.len(size) * posed.scale[i]) }, to = obey(r, was, k, this)
      if (to === was) continue
      if (to.s !== was.s) { const grow = Math.max(1e-6, r.type === "stretch" ? Math.max(...to.s.map((v, n) => v / was.s[n])) : (to.s[0] / was.s[0] + to.s[1] / was.s[1] + to.s[2] / was.s[2]) / 3); pose = { ...pose, [asked.bone]: { ...pose[asked.bone], s: (pose[asked.bone]?.s ?? 1) * grow } } }
      if (to.q !== was.q) pose = rotateWorld(posed, pose, asked.bone, qmul(qconj(Wq), qmul(qmul(to.q, qconj(was.q)), Wq)))
      if (to.p !== was.p) { const now = evalPose(bones, pose); pose = moveWorld(now, pose, asked.bone, v3.sub(m4.point(m4.invert(W), to.p), now.head[i])) }
    }
    return pose
  }
  /** Una fila de huesos tendida por una curva: cada uno va de un punto de ella al siguiente. `tip`: el último. */
  private strung(o: Obj, pose: Pose, r: Extract<Rule, { type: "path" }>, tip: number, k: number): Pose {
    const { bones } = o.rig!, w = this.curve(r.along), inv = m4.invert(this.world(o.id)), list = [tip], start = pose
    if (!w) return pose
    for (let i = tip; list.length < r.chain!; ) { const up = bones.findIndex((b) => b.name === bones[i].parent); if (up < 0) break; list.unshift((i = up)) }
    const at = evalPose(bones, pose), long = list.map((i) => v3.dist(at.head[i], at.tail[i])), metre = v3.len(m4.dir(inv, w.at(0).dir)), all = long.reduce((a, b) => a + b, 0), fit = r.fit ? (w.length * metre) / all : 1
    let s = r.at === undefined ? 0 : this.number(r.at, 0) * w.length
    list.forEach((i, n) => {
      const now = evalPose(bones, pose), name = bones[i].name, from = m4.point(inv, w.at(s).p)
      // La cuerda de ese hueso puede ser más corta que la curva: se avanza hasta que la punta cae en ella
      let next = s + (long[n] * fit) / metre
      if (!r.fit) for (let j = 0; j < 6; j++) next += (long[n] - v3.dist(from, m4.point(inv, w.at(next).p))) / metre
      if (!n) pose = moveWorld(now, pose, name, v3.sub(from, now.head[i]))
      const to = m4.point(inv, w.at(next).p), d = v3.sub(to, evalPose(bones, pose).head[i])
      if (v3.len(d) > 1e-9) pose = aim(bones, pose, name, d)
      if (r.fit) pose = { ...pose, [name]: { ...pose[name], s: v3.len(d) / long[n] / (n ? evalPose(bones, pose).frameScale[i] : 1) } }
      s = next
    })
    if (k >= 1) return pose
    const out: { [bone: string]: Pose[string] } = { ...pose }
    for (const i of list) { const n = bones[i].name; out[n] = blendBone(start[n], pose[n], k) }
    return out
  }
  /** La pose de un esqueleto. */
  skeleton(id: string): Pose {
    return this.acted(id).pose
  }

  /** Los gestos de cada malla: los de la clave de postura, menos los que la malla mueve por su cuenta (el pelo al viento mientras gira la cabeza), que mandan. */
  private own(faces: Faces, meshes: readonly Obj[]): Faces {
    let out = faces
    for (const m of meshes) {
      const set = this.nows.get(m.id)?.set, mine = set ? Object.entries(set).filter(([k, v]) => k.startsWith("morphs.") && typeof v === "number") : []
      if (mine.length && faces[m.id]) out = { ...out, [m.id]: { ...out[m.id], ...Object.fromEntries(mine.map(([k, v]) => [k.slice(7), v as number])) } }
    }
    return out
  }

  /** Un esqueleto en su pose y las mallas que lo siguen. */
  pose(id: string): void {
    if (!acts(this.state.objects.get(id)!)) return
    const o = this.obj(id) as Obj & { rig: RigDef }, { pose, faces: worn } = this.acted(id), meshes = this.plan.worn.get(id)!.map((m) => this.obj(m.id)), faces: Faces = this.own(worn, meshes), key = JSON.stringify([pose, faces])
    type Made = { from: Obj; key: string; meshes: Obj[]; out: Obj[] }
    const made = same<Made>(this.plan, `${id} `, (x) => x.from === o && x.key === key && near(x.meshes, meshes), () => ({ from: o, key, meshes, out: posedWith(o, meshes, pose, faces) }))
    for (const x of made.out) this.out.set(x.id, x)
  }
}

/** Dónde está algo a lo que se enfoca: su centro, o su sitio si no tiene cuerpo. */
function spotOf(state: State, v: Value, ahead: Vec3): Vec3 {
  if (Array.isArray(v)) return v as unknown as Vec3
  const o = typeof v === "string" ? state.objects.get(v) : undefined
  if (!o) return ahead
  const box = worldBox(state, o)
  return boxValid(box) ? boxCenter(box) : m4.point(worldMatrix(state, o), [0, 0, 0])
}

/** Lo que vale algo, contando lo que ya le ha cambiado el tiempo: un punto entero, o uno de sus números. */
function valueIn(o: Animated, set: Now["set"], path: string): Value | undefined {
  const v = set[path]
  if (v !== undefined) return isPull(v) ? undefined : v
  const cut = path.lastIndexOf("."), whole = cut > 0 && /^\d+$/.test(path.slice(cut + 1)) ? set[path.slice(0, cut)] : undefined
  return Array.isArray(whole) ? (whole[Number(path.slice(cut + 1))] as Value) : valueOf(o, path)
}
/**
 * Una pieza rehecha con unas medidas. Si con esas no sale (su guion las rechaza), se queda como la última vez que salió: volver de golpe a su forma de partida
 * se vería como un salto. Se busca hacia atrás desde ese instante, no desde lo último que se haya mirado: cada instante da siempre lo mismo.
 */
function fitted(state: State, plan: Plan, next: State, id: string, sizes: Readonly<Record<string, unknown>>, t: number): State {
  const o = state.objects.get(id)!, make = o.component ? makers.component! : makers.figure!, sizesAt = (t: number): Readonly<Record<string, unknown>> => { const x = new Moment(state, plan, t).obj(id); return x.component?.args ?? x.source!.params }
  // Dentro de otro componente que también cambia, lo que él anima, y lo demás como se lo haya dado el de fuera
  const given = next.objects.get(id)?.component?.args, inner = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => (!o.component || !given || given === o.component.args ? own : { ...given, ...Object.fromEntries(Object.entries(own).filter(([k]) => touches(o, `component.args.${k}`))) })
  if (o.component && !next.objects.has(id)) return next
  let why = ""
  const made = make(next, id, inner(sizes), (m) => (why = m))
  if (made !== next || !why) return made
  const all = plan.unfit.get(id) ?? []
  plan.unfit.set(id, all)
  if (all.length < 400) all.push({ t, why })
  for (let n = Math.ceil(t * 24) - 1; n >= 0; n--) {
    const key = `${id}|${n}`
    let fit = plan.fits.get(key)
    if (fit === undefined) { const own = sizesAt(n / 24); why = ""; make(next, id, inner(own), (m) => (why = m)); plan.fits.set(key, (fit = why ? null : own)) }
    if (fit) return make(next, id, inner(fit))
  }
  return next
}
/** Lo que no sale con las medidas de algún instante de los que se han mirado, por orden. */
export const unfitIn = (state: State): ReadonlyMap<string, readonly { t: number; why: string }[]> => planOf(origins.get(state) ?? state).unfit

/** La escena con los componentes y las figuras rehechos con las medidas que les tocan en ese instante; la misma si son las de siempre. `light`: solo las figuras, que cuestan poco. */
function remadeAt(state: State, plan: Plan, t: number, light: boolean): State {
  const at = new Moment(state, plan, t), jobs = plan.remade.flatMap((id) => {
    const o = state.objects.get(id)!, now = at.obj(id), args = !light && now.component !== o.component ? now.component!.args : null, params = now.source !== o.source ? now.source!.params : null
    return args || params ? [{ id, args, params }] : []
  })
  if (!jobs.length) return state
  const key = JSON.stringify(jobs), list = (plan.made.get("~medidas") ?? plan.made.set("~medidas", []).get("~medidas")!) as Made[], had = list.find((x) => x.key === key)
  if (had) return had.state
  const made = ((): Made => {
    let next = state
    // El de fuera, antes: rehace también al que lleva dentro, y ese parte ya de las medidas que le toquen
    const deep = (id: string): number => { let n = 0; for (let o = state.objects.get(id); o?.parent && n < 256; o = state.objects.get(o.parent)) n++; return n }
    if (jobs.length > 1) jobs.sort((a, b) => deep(a.id) - deep(b.id))
    for (const { id, args, params } of jobs) {
      if (args) next = fitted(state, plan, next, id, args, t)
      if (params) next = fitted(state, plan, next, id, params, t)
    }
    // La pieza que a esa medida no sale sigue en la escena, sin verse: puede volver
    const gone = [...state.objects.keys()].filter((id) => !next.objects.has(id))
    if (gone.length) { const objects = new Map(next.objects); for (const id of gone) objects.set(id, { ...state.objects.get(id)!, visible: false }); next = { ...next, objects } }
    let faces = 0
    for (const o of next.objects.values()) if (o.mesh && state.objects.get(o.id) !== o) faces += o.mesh.nf
    return { key, state: next, faces }
  })()
  list.push(made)
  trim(list)
  return made.state
}
const trim = (list: Made[]): void => { for (let faces = list.reduce((n, x) => n + x.faces, 0); list.length > 4 && (!roomy || list.length > 256 || faces > 4e6); ) faces -= list.shift()!.faces }
let roomy = false
/** Rehacer una pieza cuesta, y quien revisa una escena entera pregunta varias veces por los mismos instantes: mientras dura, se guardan todos los que quepan. */
export function holding<T>(state: State, f: () => T): T {
  if (roomy) return f()
  roomy = true
  try { return f() } finally { roomy = false; const list = plans.get(origins.get(state) ?? state)?.made.get("~medidas") as Made[] | undefined; if (list) trim(list) }
}
/** La escena con sus piezas rehechas para unas medidas, y cuántas caras nuevas lleva. */
type Made = { key: string; state: State; faces: number }

/** Los ajustes de la escena en un instante; los mismos si no cambian. */
function sceneAt(scene: SceneSettings, at: Moment, t: number): SceneSettings {
  let out = scene
  if (isMoving(scene)) {
    out = dressed(scene, at.settled("", scene))
    const { sun } = out.environment
    if (out !== scene && sun?.when && sun !== scene.environment.sun) out = { ...out, environment: { ...out.environment, sun: timedSun(sun) } }
  }
  return scene.drift ? { ...out, drift: { ...out.drift!, now: t } } : out
}

/** `light`: dónde está cada cosa y cuánto vale, sin hacer las mallas de lo que sigue a otro ni las de los componentes. */
function evaluate(state: State, plan: Plan, t: number, light = false): State {
  if (plan.remade.length && !plan.done) {
    const next = remadeAt(state, plan, t, light)
    if (next !== state) return evaluate(next, planOf(next, light ? "figures" : "all"), t, light)
  }
  const at = new Moment(state, plan, t)
  for (const id of plan.movers.keys()) at.obj(id)
  for (const id of plan.worn.keys()) at.pose(id)
  const objects = new Map(state.objects)
  let changed = false
  const put = (o: Obj): void => {
    if (state.objects.get(o.id) === o) return
    objects.set(o.id, o)
    changed = true
  }
  for (const o of at.out.values()) put(o)
  // Con todo en su sitio: a dónde miran las que van montadas en algo, y a qué distancia está lo que se está enfocando
  const placed: State = { ...state, objects }
  for (const [id, aim0] of plan.aims) {
    const o = objects.get(id)!, was = o.light?.aim ?? o.camera?.aim ?? null, now = at.nows.get(id), aim = now ? now.aim : aim0, world = aim && (o.parent ? m4.point(at.world(o.parent), aim) : aim)
    let made = o
    if (world && !(was && v3.dist(was, world) < 1e-9)) made = o.light ? { ...o, light: { ...o.light, aim: world } } : { ...o, camera: { ...o.camera!, aim: world } }
    const pull = now?.set["camera.focus"]
    if (isPull(pull)) {
      const ahead = world ?? m4.point(worldMatrix(placed, o), [0, 0, -1]), focus = v3.lerp(spotOf(placed, pull.from, ahead), spotOf(placed, pull.to, ahead), pull.u)
      made = { ...made, camera: { ...made.camera!, focus } }
    }
    if (made !== o) put(same<{ from: Obj; aim: unknown; obj: Obj }>(plan, `${id}*`, (x) => x.from === o && near(x.aim, world) && near(x.obj.camera?.focus, made.camera?.focus), () => ({ from: o, aim: world, obj: made })).obj)
  }
  // El humo y el fuego, en ese momento suyo
  for (const id of plan.airs) { const o = objects.get(id)!; put({ ...o, volume: { ...o.volume!, now: o.volume!.film ? lapped(o.volume!.film, t) : t } }) }
  // Cada líquido, con la forma que tiene en ese momento; antes de empezar no hay nada
  for (const id of plan.flows) {
    // El que se cuenta es distinto en cada instante, hasta que acaba. Su forma se hace si alguien la mira: con el obturador abierto se pregunta por
    // diecisiete momentos dónde está, y solo por tres cómo es
    const o = objects.get(id)!, f = o.flow!
    if (isTold(f)) { const lap = rounds(f), shown = t >= f.start - 1e-9 && !(f.gone && t > f.end), i = (lap ? (t - f.start) % lap : Math.max(f.start, Math.min(t, f.end))) * (shown ? 1 : -1); put(same<{ from: Obj; i: number; obj: Obj }>(plan, `${id}≈`, (x) => x.from === o && Math.abs(x.i - i) < 1e-9, () => ({ from: o, i, obj: told(f, formed({ ...o, visible: shown && o.visible, uv: undefined, pattern: undefined }, () => toldMesh(f, t)), i) })).obj); continue }
    const i = frameAt(f, t), mesh = i < 0 ? null : i === f.frames.length - 1 ? o.mesh! : frameMesh(f, i), shown = !!mesh?.nf && o.visible
    if (mesh !== o.mesh || shown !== o.visible) put(same<{ from: Obj; i: number; obj: Obj }>(plan, `${id}≈`, (x) => x.from === o && x.i === i, () => ({ from: o, i, obj: { ...o, mesh: mesh ?? o.mesh, visible: shown, uv: undefined, pattern: undefined } })).obj)
  }
  // Y cada tela en marcha, por donde vaya
  for (const id of plan.takes) { const o = objects.get(id)!, now = nowIn(o.morphs!.take!, t); put(same<{ from: Obj; now: number; obj: Obj }>(plan, `${id}#`, (x) => x.from === o && x.now === now, () => ({ from: o, now, obj: { ...o, morphs: { ...o.morphs!, now } } })).obj) }
  // El sol, la niebla, el revelado, y lo que arrastra el viento, por donde va
  const now = sceneAt(state.scene, at, t), scene = now === state.scene ? null : now
  // Lo que se hizo por una curva la sigue, y un guion que mira algo se rehace si eso cambia
  if (!light) for (const id of plan.led) {
    const o = objects.get(id)!, on = shapedBy(o).map((x) => objects.get(x)), places = [o, ...on].map((x) => (x ? worldMatrix(placed, x) : null))
    if (on.every((x) => x && state.objects.get(x.id) === x && near(worldMatrix(placed, x), worldMatrix(state, x))) && near(places[0], worldMatrix(state, state.objects.get(id)!))) continue
    type Led = { from: Obj; on: typeof on; places: typeof places; out: readonly Obj[]; gone: readonly string[] }
    const made = same<Led>(plan, `${id}|`, (x) => x.from === o && near(x.on, on) && near(x.places, places), () => {
      if (!o.component) return { from: o, on, places, out: [makers.rail!(placed, id)], gone: [] }
      const next = makers.component!(placed, id, o.component.args)
      return { from: o, on, places, out: [...next.objects.values()].filter((x) => placed.objects.get(x.id) !== x), gone: [...placed.objects.keys()].filter((k) => !next.objects.has(k)) }
    })
    made.out.forEach(put)
    for (const k of made.gone) put({ ...objects.get(k)!, visible: false })
  }
  // Los cortes siguen a sus herramientas y las filas a sus curvas, también en el tiempo
  if (!light) for (const id of plan.linked) {
    const o = objects.get(id)!, now = refreshed(placed, o)
    if (!now) continue
    const key = modsKey(now.modifiers)
    put(same<{ from: Obj; key: string; obj: Obj }>(plan, `${id}~`, (x) => x.from === o && x.key === key, () => ({ from: o, key, obj: { ...o, ...now } })).obj)
  }
  let materials: Map<string, Material> | undefined
  for (const m of plan.materials) {
    const made = materialAt(m, t, at.settled(m.id, m))
    if (made === m) continue
    materials ??= new Map(state.materials)
    materials.set(m.id, same<Material>(plan, `${m.id}+`, (x) => x.rev === made.rev, () => made))
  }
  return changed || materials || scene ? { ...state, ...(scene ? { scene } : {}), ...(changed ? { objects } : {}), ...(materials ? { materials } : {}) } : state
}

/** ¿Hay algo que no para, aunque nada empiece ni acabe? Un fuego, el humo de una chimenea, una tele con un vídeo que se repite. */
/** Una escena pintada se mueve sola si tiene agua o viento. */
const astir = (state: State): boolean => { const p = state.scene.drawn?.paint; if (!p) return false; for (const m of state.materials.values()) if (m.drawn?.water || (p.wind && m.drawn?.sway)) return true; return false }
export const alwaysOn = (state: State): boolean => { const { airs, materials, endless } = planOf(origins.get(state) ?? state); return endless || airs.length > 0 || !!state.scene.drift || astir(state) || materials.some((m) => footageOf(m).some((v) => v.loop)) }
/** Cuánto dura lo que se mueve, en segundos; 0 si está todo quieto. Lo que se repite sin fin cuenta una vuelta. */
export const timeLength = (state: State): number => spanOf(origins.get(state) ?? state)

/** La escena en un instante con solo una cosa puesta en él (y lo de `partOf`). */
export const partAt = (state: State, id: string, t: number): State => stateAtTime(partOf(state, [id]), t)
/**
 * Solo unas cosas de la escena: ellas, lo que cuelga de ellas y aquello de lo que dependen. Lo demás no está. Para preguntar por una sin mover las otras mil.
 */
export function partOf(state: State, ids: readonly string[]): State {
  // Con pocas cosas no compensa, salvo que haya que rehacer un componente en cada instante
  if (state.objects.size < 24 && ![...state.objects.values()].some((o) => !!o.motion && !!(o.component || o.source))) return state
  const want = new Set<string>(), queue: string[] = [...ids], kids = new Map<string, string[]>()
  for (const o of state.objects.values()) { if (o.parent) { const l = kids.get(o.parent); if (l) l.push(o.id); else kids.set(o.parent, [o.id]) } }
  // Lo que cuelga de ella, entero; de aquello de lo que depende, solo lo que hace falta para saber dónde está o qué forma tiene
  for (let i = 0; i < queue.length; i++) queue.push(...(kids.get(queue[i]) ?? []))
  while (queue.length) {
    const at = queue.pop()!, o = state.objects.get(at)
    if (!o || want.has(at)) continue
    want.add(at)
    if (o.parent) queue.push(o.parent)
    if (o.motion) {
      queue.push(...motionRefs(o.motion), ...railsOf(o.motion))
      // Una cuenta puede medir lo que ocupa otro, y con él lo que lleva colgado
      if (o.motion.drives || o.motion.rules) for (const x of motionRefs(o.motion)) queue.push(...(kids.get(x) ?? []))
    }
    if (o.skin) queue.push(o.skin.rig)
    queue.push(...shapedBy(o))
    if (o.rig) for (const x of state.objects.values()) if (x.skin?.rig === at) queue.push(x.id)
  }
  // En su orden de siempre
  const objects = new Map<string, Obj>()
  for (const [k, o] of state.objects) if (want.has(k)) objects.set(k, o)
  return { ...state, objects }
}

const rests = new WeakMap<State, State>()
/**
 * La escena sin tiempo, tal como se ve: la del documento, con sus reglas y sus cuentas puestas (un cable tirante lo está siempre) y sin nada de lo que se
 * mueve. La misma si no lleva ninguna.
 */
export function atRest(state: State): State {
  const bound = (o: Animated): boolean => !!o.motion?.drives || !!o.motion?.rules?.length
  if (origins.has(state) || !(bound(state.scene) || [...state.materials.values()].some(bound) || [...state.objects.values()].some(bound))) return state
  let out = rests.get(state)
  if (out) return out
  const calm = <T extends Animated>(o: T): T => (o.motion || (o as unknown as Obj).rig ? { ...o, motion: { plays: [], ...(o.motion?.drives ? { drives: o.motion.drives } : {}), ...(o.motion?.rules ? { rules: o.motion.rules } : {}) } } : o)
  const base: State = { objects: new Map([...state.objects].map(([id, o]) => [id, calm(o)])), materials: new Map([...state.materials].map(([id, m]) => [id, calm(m)])), scene: calm(state.scene) }, now = stateAtTime(base, 0)
  // Con su movimiento de siempre: quien mire la escena quieta y pregunte por él lo encuentra
  const own = <T extends Animated>(was: T, o: T): T => (o.motion === was.motion ? o : { ...o, motion: was.motion })
  out = { objects: new Map([...now.objects].map(([id, o]) => { const was = state.objects.get(id)!, b = base.objects.get(id); return [id, o === b ? was : own(was, o)] })), materials: new Map([...now.materials].map(([id, m]) => [id, m === base.materials.get(id) ? state.materials.get(id)! : own(state.materials.get(id)!, m)])), scene: now.scene === base.scene ? state.scene : own(state.scene, now.scene) }
  rests.set(state, out)
  origins.set(out, state)
  return out
}

/** Lo que dan las cuentas de algo en un instante, o por qué no se pueden echar: para comprobarlas al ponerlas. */
export function reckoned(state: State, of: "object" | "material" | "scene", id: string, t: number): NonNullable<Moment["said"]> {
  const at = new Moment(state, planOf(state), t), said: NonNullable<Moment["said"]> = (at.said = new Map())
  if (of === "object") { at.obj(id); if (state.objects.get(id)?.rig) at.skeleton(id) } else at.settled(of === "scene" ? "" : id, of === "scene" ? state.scene : state.materials.get(id)!)
  return said
}

/** El espacio de un objeto en el mundo o, de un esqueleto, el que lleva uno de sus huesos (con el hueso en reposo, el del esqueleto). */
function boneFrame(w: Mat4, { bones }: RigDef, pose: Pose, bone: string): Mat4 | null {
  const i = bones.findIndex((b) => b.name === bone)
  if (i < 0) return null
  const at = evalPose(bones, pose), q = qmul(at.q[i], qconj(at.rest[i])), k = at.scale[i], h = bones[i].head
  const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((v) => v3.scale(qrot(q, v), k)), t = v3.sub(at.head[i], v3.add(v3.add(v3.scale(x, h[0]), v3.scale(y, h[1])), v3.scale(z, h[2])))
  return m4.mul(w, [...x, 0, ...y, 0, ...z, 0, ...t, 1])
}
/** El espacio de un sitio en una escena ya puesta en su instante. null si no existe aquello a lo que va pegado. */
export function spaceIn(state: State, s: Spot): Mat4 | null {
  if (!isRiding(s)) return m4.identity()
  const o = state.objects.get(s.on), w = o && worldMatrix(state, o)
  return !w ? null : s.bone === undefined ? w : o.rig ? boneFrame(w, o.rig, o.rig.pose, s.bone) : null
}
/** Dónde está. */
export function spotIn(state: State, s: Spot): Vec3 | null {
  const F = spaceIn(state, s)
  return F && m4.point(F, isRiding(s) ? s.at : s)
}

/** Cuántas piezas hay que hacer de nuevo en cada instante: con muchas, se mira en menos. */
export function remadePieces(state: State): number {
  const { remade, led } = planOf(origins.get(state) ?? state)
  return [...new Set([...remade, ...led])].reduce((n, id) => n + Object.keys(state.objects.get(id)?.component?.made ?? {}).length, 0)
}
const bound = new WeakMap<Plan, boolean>()
/** ¿Hay algo que se mueva colgado de una pieza de un componente que se rehace, o que la mire? Entonces dónde está depende de rehacerlo. */
function tethered(state: State, plan: Plan): boolean {
  let is = bound.get(plan)
  if (is === undefined) {
    const made = new Set([...plan.remade, ...plan.led].filter((id) => state.objects.get(id)!.component)), inside = (id: string): boolean => { for (let o = state.objects.get(id), n = 0; o && n < 256; o = o.parent ? state.objects.get(o.parent) : undefined, n++) if (made.has(o.id)) return true; return false }
    bound.set(plan, (is = made.size > 0 && [...plan.movers.values()].some((o) => (o.parent && inside(o.parent)) || motionRefs(o.motion).some(inside))))
  }
  return is
}
const glimpses = new WeakMap<State, Map<number, State>>()
/**
 * Dónde está cada cosa y cuánto vale en el instante `t`, para quien solo pregunta eso: si algo cambia de malla (un componente, un corte vivo), la suya es la del
 * documento, y no se paga por hacerla.
 */
export function placesAt(state: State, t: number): State {
  const base = origins.get(state) ?? state, plan = planOf(base)
  if (!(plan.remade.length || plan.linked.length || plan.led.length) || tethered(base, plan)) return stateAtTime(base, t)
  let list = glimpses.get(base)
  if (!list) glimpses.set(base, (list = new Map()))
  let now = list.get(t)
  if (!now) {
    if (list.size > 8) list.clear()
    list.set(t, (now = evaluate(base, plan, Math.max(0, t), true)))
    if (now !== base) origins.set(now, base)
  }
  return now
}

const moments = new WeakMap<State, { t: number; state: State }[]>()
/** Cómo está todo en el instante `t`: otro estado, que comparte con el de partida lo que no se mueve. */
export function stateAtTime(state: State, t: number): State {
  const base = origins.get(state) ?? state, plan = planOf(base)
  if (!plan.movers.size && !plan.materials.length && !plan.airs.length && !plan.flows.length && !plan.takes.length && !base.scene.drift && !isMoving(base.scene)) return base
  let list = moments.get(base)
  if (!list) moments.set(base, (list = []))
  const hit = list.find((x) => x.t === t)
  if (hit) return hit.state
  const now = evaluate(base, plan, Math.max(0, t))
  if (now !== base) origins.set(now, base)
  if (list.length >= 4) list.shift()
  list.push({ t, state: now })
  return now
}
