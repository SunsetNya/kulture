// Qué se rueda: de qué segundo a cuál, a cuántos fotogramas por segundo y desde dónde. Con una cámara en la escena se mira por ella. Sin
// cámara se busca un encuadre que valga para todo el plano, o que vaya con quien se aleja: si cada fotograma se encuadrara por su
// cuenta, la imagen daría tumbos. Y si en la escena no se mueve nada, el plano es una vuelta alrededor.

import { type Box, type Vec3, boxCenter, boxSize, boxUnion, boxValid, emptyBox, m4, r3, v3 } from "../math/vec.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Eye, eyeAt, eyeOf, portrayed } from "../core/eye.ts"
import { eulerOf, isMoving } from "../core/motion.ts"
import { cutsOf, momentOf } from "../core/marks.ts"
import { frameBox } from "../core/scene.ts"
import { alwaysOn, stateAtTime, timeLength } from "../core/time.ts"
import { skinnedBy } from "../rig/bind.ts"
import { qaxis, qeuler, qmul } from "../rig/rig.ts"

export type Shot = {
  readonly from: number
  readonly to: number
  /** Fotogramas por segundo, en fracción: 24/1, 30000/1001. */
  readonly fps: readonly [number, number]
  readonly frames: number
  /** El final empalma con el principio: se puede repetir sin que se note. */
  readonly loop: boolean
  /** Grados que se da la vuelta alrededor (0 = ninguno). */
  readonly turn: number
  /** La cámara de la escena por la que se empieza a mirar; null si no hay y se ha buscado un encuadre. */
  readonly camera: string | null
  /** Los cortes a otra cámara: en qué fotograma empieza cada una. */
  readonly cuts: readonly { readonly frame: number; readonly camera: string; /** Cuántos fotogramas, a cada lado, se funden las dos cámaras. */ readonly mix?: number }[]
  /** Cuántos segundos tarda en aparecer y en irse, y en qué color. */
  readonly fade: { readonly in: number; readonly out: number; readonly color: string } | null
  /** Con encuadre propio: si va con quien se aleja. */
  readonly follows: boolean
  /** De quién hay que decir si se sale o se corta: su nombre y las mallas que lleva. */
  readonly cast: ReadonlyMap<string, ReadonlySet<string>>
  readonly notes: readonly string[]
  /** El segundo de la escena de un fotograma. */
  time(i: number): number
  /**
   * La escena de un fotograma y por dónde se mira: una de sus cámaras, o un encuadre propio. `x`: un poco antes o después, en fotogramas,
   * mientras el obturador está abierto. La vuelta del plato no cuenta: deja nítido lo que solo da vueltas con ella.
   * `by`: por qué cámara, si no es la que toca (null, el encuadre propio).
   */
  at(i: number, x?: number, by?: string | null): { state: State; eye: Eye | null; camera: string | null }
  /** Si ese fotograma cae en un fundido entre cámaras: qué otra se ve también y cuánto. */
  mixed(i: number): { readonly by: string | null; readonly k: number } | null
}
export type Ask = { readonly camera: string | null; /** Se ha pedido una cámara o una vista: las de las marcas no cuentan. */ readonly fixed?: boolean; readonly view: { readonly azimuth: number; readonly elevation: number }; readonly focus?: readonly string[]; readonly fps?: number; readonly aspect: number; /** El id de una cámara por su nombre; se queja si no existe. */ readonly named?: (ref: unknown) => string }

/** Más de esto no es un plano: es media hora de cálculo pedida sin querer. */
const MOST = 7200
/** Lo que dura una vuelta si no se dice nada, en segundos. */
const TURN = 6
const LENS = 70, FILL = 0.8

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const bad = (key: string, message: string, received: unknown, example: object): never => {
  throw new KultureError("bad_params", message, { path: key ? `video.${key}` : "video", received, example: { video: example } })
}

/** 23.976, 29.97 y 59.94 son en realidad fracciones; las demás, lo que se diga. */
export function rateOf(v: number): [number, number] {
  for (const n of [24, 30, 60, 120]) if (Math.abs(v - (n * 1000) / 1001) < 0.006) return [n * 1000, 1001]
  return Number.isInteger(v) ? [v, 1] : [Math.round(v * 1000), 1000]
}

/** Lo mismo, con las marcas cambiadas por su segundo. */
function named(state: State, q: Record<string, unknown>): Record<string, unknown> {
  const { marks } = state.scene, at = (v: unknown, path: string): unknown => momentOf(marks, v, `video.${path}`), out = { ...q }
  for (const k of ["from", "to"]) if (typeof q[k] === "string") out[k] = at(q[k], k)
  if (Array.isArray(q.cuts)) out.cuts = q.cuts.map((c, i) => (c && typeof c === "object" && typeof c.at === "string" ? { ...c, at: at(c.at, `cuts[${i}].at`) } : c))
  return out
}

/** Lee `video` y prepara el plano. `ask`: por dónde se mira. */
export function planShot(state: State, v: unknown, ask: Ask): Shot {
  const example = { from: 0, to: 4, fps: 24 }, q = v === true ? {} : v && typeof v === "object" && !Array.isArray(v) ? named(state, v as Record<string, unknown>) : bad("", "`video` es true (la escena entera, o una vuelta si nada se mueve) o { from, to, seconds, fps, turntable, cuts }.", v, example)
  const keys = ["from", "to", "seconds", "fps", "turntable", "cuts", "fade", "sound"], alias: Record<string, string> = { start: "from", end: "to", duration: "seconds", length: "seconds", rate: "fps", framerate: "fps", spin: "turntable", tiles: "sheet", spritesheet: "sheet", sprite_sheet: "sheet", flipbook: "sheet", orbit: "turntable", turn: "turntable", degrees: "turntable", cameras: "cuts", shots: "cuts" }
  for (const k of Object.keys(q)) if (!keys.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "video.${k}".`, { path: `video.${k}`, hint: alias[k] ? `¿Quisiste decir "${alias[k]}"?` : `Lleva ${keys.join(", ")} y sheet.${suggest(k, keys)} Lo demás (camera, quality, width…) va fuera, como en un render.`, example: { video: example } })
  const long = timeLength(state), alive = long > 0 || alwaysOn(state), notes: string[] = []
  const { from = 0, fps = ask.fps ?? 24, seconds } = q
  if (!num(fps) || fps < 1 || fps > 60) return bad("fps", "`fps` son los fotogramas por segundo, de 1 a 60 (24, cine; 30, vídeo; 60, muy fluido y el doble de caro).", fps, { fps: 24 })
  if (!num(from) || from < 0) return bad("from", "`from` es el segundo de la escena en que empieza, desde 0.", from, example)
  if (seconds !== undefined && (!num(seconds) || seconds <= 0)) return bad("seconds", "`seconds` es lo que dura el vídeo.", seconds, { seconds: 6, turntable: true })
  if (seconds !== undefined && q.to !== undefined) return bad("seconds", "`to` y `seconds` dicen lo mismo de dos maneras: pon uno.", q, example)
  const table = q.turntable === undefined ? !alive : q.turntable
  const turn = table === true ? 360 : table === false ? 0 : num(table) && table && Math.abs(table) <= 3600 ? table : bad("turntable", "`turntable` es true (una vuelta entera) o los grados que se gira, de −3600 a 3600.", table, { turntable: 180, seconds: 4 })
  if (!alive && !turn) throw new KultureError("no_effect", "Nada se mueve en la escena: el vídeo sería una foto.", { path: "video", hint: "Quita `turntable: false` y dará una vuelta alrededor, o anima algo con anim.tween, anim.path o anim.play." })
  const to = q.to ?? (num(seconds) ? from + seconds : long > from ? long : from + TURN)
  if (!num(to) || to <= from) return bad("to", `\`to\` va después de \`from\` (${r3(from)}).`, q.to ?? to, example)
  if (!alive && q.turntable === undefined) notes.push("Nada se mueve en la escena: he rodado una vuelta alrededor. Para otra cosa, anima la cámara o los objetos (help anim).")
  // Lo que se repite sin fin sigue: solo se avisa si de verdad se queda todo parado
  if (long && to > long + 1e-6 && [0.13, 0.41, 0.77].every((u) => alikeAt(state, long, long + u * (to - long)))) notes.push(`La animación acaba en el segundo ${r3(long)}: de ahí al ${r3(to)} todo está quieto${turn ? ", salvo la vuelta" : ""}.`)
  // Las cámaras de las marcas son los cortes, si no se dicen otros ni se pide una vista propia
  const byMarks = q.cuts === undefined && !turn && !ask.fixed ? cutsOf(state.scene.marks, from, to) : null
  if (byMarks && (byMarks.first || byMarks.cuts.length)) {
    if (byMarks.cuts.length) q.cuts = byMarks.cuts
    if (byMarks.first) ask = { ...ask, camera: byMarks.first }
    notes.push(`Las cámaras, por las marcas de la escena${byMarks.cuts.length ? `: ${byMarks.cuts.length} ${byMarks.cuts.length > 1 ? "cortes" : "corte"}` : ""}. Con \`cuts\` se dicen otras, y con \`cuts: []\`, ninguna.`)
  }
  const rate = rateOf(fps), real = rate[0] / rate[1]
  // Una vuelta entera acaba donde empieza; lo demás, si la escena está igual al final que al principio. Con cortes no se busca
  const loop = q.cuts === undefined && (turn ? turn % 360 === 0 : true) && (!alive || alikeAt(state, from, to)), frames = Math.max(1, Math.round((to - from) * real) + (loop ? 0 : 1))
  if (frames > MOST) return bad("to", `Son ${frames} fotogramas; caben ${MOST}.`, q, { from: r3(from), to: r3(from + MOST / real) })
  const cuts = cutsIn(q.cuts, { from, to, real, frames, turn, camera: ask.camera, named: ask.named })
  const time = (i: number): number => Math.min(to, from + i / real), fade = fadeIn(q.fade, to - from)
  /** Un instante entre fotogramas: antes de empezar, en un bucle, es el final de la vuelta anterior. */
  const instant = (x: number): number => (x >= 0 ? from + x / real : loop && !from ? to + x / real : Math.max(0, from + x / real)), still = (x: number): State => (alive ? stateAtTime(state, instant(x)) : state)
  /** Unos cuantos instantes repartidos, para medir. */
  const some = [...new Set(Array.from({ length: Math.min(frames, 17) }, (_, k, l = Math.min(frames, 17)) => Math.round((k * (frames - 1)) / Math.max(1, l - 1))))]

  const bodyOf = (id: string): Obj[] => {
    const o = state.objects.get(id)
    return !o ? [] : [o, ...descendants(state, id)].flatMap((x) => (x.rig ? [x, ...skinnedBy(state, x.id)] : [x])).filter((x) => x.kind === "mesh")
  }
  const cast = castOf(state, ask.focus, long > 0, bodyOf), wanted = ask.focus ? new Set(ask.focus.flatMap((id) => bodyOf(id).map((x) => x.id))) : null
  const cloudAt = (s: State): Cloud => cloudOf(s, wanted ? [...wanted].map((id) => s.objects.get(id)!).filter((o) => isShown(s, o)) : portrayed(s))
  const middle = (): Vec3 => {
    const box = some.reduce((b, i) => boxUnion(b, cloudAt(still(i)).box), emptyBox())
    return boxValid(box) ? boxCenter(box) : [0, 0, 0]
  }
  const axis = turn ? middle() : null
  /** Una vuelta entera va a paso fijo, para que empalme; un trozo arranca y frena suave. */
  const angle = (i: number): number => {
    if (!turn) return 0
    if (loop || turn % 360 === 0) return (turn * i) / (loop ? frames : Math.max(1, frames - 1))
    const u = frames > 1 ? i / (frames - 1) : 0
    return turn * u * u * (3 - 2 * u)
  }
  // Dentro de una habitación no hay plato que girar: da la vuelta la cámara, y el sol sigue entrando por su ventana
  const indoors = !!axis && !!ask.camera && within(still(0), ask.camera)
  if (indoors) notes.push("La cámara está dentro de la escena: gira ella, y las luces se quedan en su sitio. Si atraviesa una pared, `problems` lo dirá.")
  const place = (i: number, x = i): State => (axis ? turned(still(x), axis, angle(i), indoors) : still(x))
  const base = { from, to, fps: rate, frames, loop, turn, camera: ask.camera, cuts, fade, cast, time }
  /** Por qué cámara va en ese fotograma, si es una de la escena. */
  const through = (i: number): string | null => cuts.findLast((c) => c.frame <= i)?.camera ?? ask.camera
  const mixed: Shot["mixed"] = (i) => {
    const n = cuts.findIndex((c) => c.mix && i >= c.frame - c.mix && i < c.frame + c.mix)
    if (n < 0) return null
    const c = cuts[n], u = (i - (c.frame - c.mix!) + 0.5) / (2 * c.mix!), k = u * u * (3 - 2 * u)
    return i < c.frame ? { by: c.camera, k } : { by: n ? cuts[n - 1].camera : ask.camera, k: 1 - k }
  }
  if (ask.camera) return { ...base, follows: false, notes, mixed, at: (i, x, by = through(i)) => ({ state: place(i, x), eye: null, camera: by }) }
  const framed = (at: (i: number, x: number) => { state: State; eye: Eye }): Shot["at"] => (i, x = i, by = through(i)) => (by ? { state: still(x), eye: null, camera: by } : { ...at(i, x), camera: null })

  // Un encuadre propio: el mismo tamaño en todo el plano
  const { azimuth, elevation } = ask.view, clouds = some.map((i) => cloudAt(still(i))), all = clouds.reduce((b, c) => boxUnion(b, c.box), emptyBox())
  if (!boxValid(all)) throw new KultureError("no_effect", ask.focus ? "Lo que hay que encuadrar no se ve en ningún momento del plano." : "No se ve nada en la escena durante el plano.", { path: ask.focus ? "focus" : "video" })
  const centres = clouds.map((c) => (boxValid(c.box) ? boxCenter(c.box) : null)), wide = Math.max(...clouds.map((c) => (boxValid(c.box) ? v3.len(boxSize(c.box)) : 0)))
  const follows = !!ask.focus && !turn && v3.len(boxSize(all)) > 1.5 * wide
  if (follows) {
    // La cámara va con quien se aleja, sin copiar cada braceo: su sitio es la media de un buen rato
    const path = smooth(Array.from({ length: frames }, (_, i) => { const b = cloudAt(still(i)).box; return boxValid(b) ? boxCenter(b) : null }), Math.max(1, Math.round(real * 0.45)))
    const near = clouds.map((c, k) => ({ pts: c.pts, by: path[some[k]] })).filter((_, k) => centres[k]), fit = fitted(near, azimuth, elevation, ask.aspect)
    const along = (x: number): Vec3 => { const k = Math.min(frames - 1, Math.max(0, x)), a = Math.floor(k), b = Math.min(frames - 1, a + 1); return v3.lerp(path[a], path[b], k - a) }
    return { ...base, follows, notes, mixed, at: framed((_, x) => { const c = along(x); return { state: still(x), eye: eyeAt(v3.add(c, fit.eye), v3.add(c, fit.aim), LENS, ask.aspect) } }) }
  }
  // Con la vuelta, que quepa de lado y de frente
  const around = turn ? Array.from({ length: 24 }, (_, k) => azimuth + Math.sign(turn) * Math.min(Math.abs(turn), 360) * (k / 23)) : [azimuth], from0 = axis ?? boxCenter(all)
  const fits = around.map((a) => fitted(clouds.map((c) => ({ pts: c.pts, by: from0 })), a, elevation, ask.aspect, turn ? [0, 0, 0] : undefined)), far = fits.reduce((a, b) => (b.distance > a.distance ? b : a))
  const eye = (deg: number): Eye => {
    if (!turn) return eyeAt(v3.add(from0, fits[0].eye), v3.add(from0, fits[0].aim), LENS, ask.aspect)
    const a = ((azimuth + deg) * Math.PI) / 180, e = (elevation * Math.PI) / 180, dir: Vec3 = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
    return eyeAt(v3.add(from0, v3.scale(dir, far.distance)), from0, LENS, ask.aspect)
  }
  return { ...base, follows, notes, mixed, at: framed((i, x) => ({ state: place(i, x), eye: eye(angle(i)) })) }
}

/** El fundido del principio y el del final. */
function fadeIn(v: unknown, long: number): Shot["fade"] {
  if (v === undefined || v === false) return null
  const example = { fade: { in: 0.5, out: 1 } }, q = v === true ? { in: 0.5, out: 0.8 } : num(v) ? { in: v, out: v } : v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad("fade", "`fade` son los segundos que tarda en aparecer y en irse: { in, out, color? }, un número o true.", v, example)
  for (const k of Object.keys(q)) if (!["in", "out", "color"].includes(k)) return bad(`fade.${k}`, `Parámetro desconocido "video.fade.${k}".`, q, example)
  const { in: a = 0, out: b = 0, color = "#000000" } = q as { in?: unknown; out?: unknown; color?: unknown }
  if (!num(a) || !num(b) || a < 0 || b < 0 || a + b > long + 1e-9) return bad("fade", `Los dos fundidos tienen que caber en los ${r3(long)} s del vídeo.`, v, example)
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return bad("fade.color", '`color` es "#rrggbb": negro si no se dice.', color, { fade: { out: 1, color: "#ffffff" } })
  return a || b ? { in: a, out: b, color } : null
}
/** Los cortes: en qué segundo se pasa a otra cámara. */
function cutsIn(v: unknown, { from, to, real, frames, turn, camera, named }: { from: number; to: number; real: number; frames: number; turn: number; camera: string | null; named?: ((ref: unknown) => string) | undefined }): { mix?: number; frame: number; camera: string }[] {
  if (v === undefined) return []
  const example = { cuts: [{ at: 2, camera: "detalle" }, { at: 3.5, camera: "general" }] }
  if (!Array.isArray(v) || !v.every((c) => c && num(c.at) && c.camera !== undefined && (c.mix === undefined || (num(c.mix) && c.mix >= 0)) && Object.keys(c).every((k) => ["at", "camera", "mix"].includes(k)))) return bad("cuts", "`cuts` dice en qué segundo de la escena se pasa a otra cámara: [{ at, camera, mix? }, …]. `mix`: segundos que tardan en fundirse.", v, example)
  if (turn) return bad("cuts", "Una vuelta alrededor no lleva cortes.", v, example)
  const out = (v as { at: number; camera: unknown; mix?: number }[]).toSorted((a, b) => a.at - b.at).map((c) => {
    if (c.at <= from || c.at >= to) return bad("cuts", `El corte del segundo ${r3(c.at)} cae fuera del vídeo, que va del ${r3(from)} al ${r3(to)}.${c.at <= from ? " Para empezar por otra cámara, `camera`." : ""}`, c, example)
    const frame = Math.min(frames - 1, Math.max(1, Math.round((c.at - from) * real))), mix = Math.round(((c.mix ?? 0) * real) / 2)
    return { frame, camera: named!(c.camera), ...(mix ? { mix } : {}) }
  })
  out.forEach((c, i) => {
    const a = i ? out[i - 1].frame + (out[i - 1].mix ?? 0) : 0, b = i + 1 < out.length ? out[i + 1].frame : frames
    if (c.mix && (c.frame - c.mix < a || c.frame + c.mix > b)) bad("cuts", `El fundido del segundo ${r3(from + c.frame / real)} no cabe entre los de al lado: acórtalo.`, v, example)
  })
  // Pasar a la cámara que ya estaba no es un corte
  return out.filter((c, i) => c.camera !== (i ? out[i - 1].camera : camera) && c.frame !== out[i + 1]?.frame)
}

/** ¿Está esa cámara dentro de lo que ocupan las mallas de la escena? */
function within(state: State, camera: string): boolean {
  const w = worldMatrix(state, state.objects.get(camera)!), all = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && isShown(state, o)).reduce((b, o) => boxUnion(b, worldBox(state, o)), emptyBox())
  return [0, 1, 2].every((c) => w[12 + c] > all.min[c] && w[12 + c] < all.max[c])
}

/** Por dónde se mira en un fotograma: por la cámara de la escena o desde el encuadre propio. */
export const lookingFrom = ({ state, eye, camera }: ReturnType<Shot["at"]>, aspect: number): Eye => eye ?? eyeOf(state, state.objects.get(camera!)!, aspect)

/** De quién se cuenta si se sale del cuadro: lo que se ha pedido encuadrar o, si no, lo que se mueve por su cuenta. */
function castOf(state: State, focus: readonly string[] | undefined, moving: boolean, bodyOf: (id: string) => Obj[]): Map<string, ReadonlySet<string>> {
  const top = (o: Obj): Obj => { let p = o; for (let n = 0; p.parent && n < 256; n++) p = state.objects.get(p.parent) ?? p; return p }
  // Lo que cuelga de algo que se mueve va con ello: se dice una vez
  const ids = focus ?? (moving ? [...new Set([...state.objects.values()].filter((o) => isMoving(o) && !o.light && !o.camera).map((o) => (isMoving(top(o)) ? top(o).id : o.id)))] : [])
  const all = ids.map((id) => ({ id, body: bodyOf(id) })).filter((x) => x.body.length)
  // De una muchedumbre no interesa cada cual
  if (!focus && all.length > 12) return new Map()
  const size = (body: Obj[]): number => Math.max(...body.map((o) => v3.len(boxSize(worldBox(state, o)))))
  return new Map(all.sort((a, b) => size(b.body) - size(a.body)).slice(0, 6).map((x) => [x.id, new Set(x.body.map((o) => o.id))]))
}

/** Unos puntos sueltos, tres números cada uno, y la caja que ocupan. */
type Cloud = { pts: Float32Array; box: Box }
/** Los puntos de unas mallas en el mundo, no más de unos cuantos miles: con ellos el encuadre se ciñe a la silueta. */
function cloudOf(state: State, objs: readonly Obj[], most = 12_000): Cloud {
  const box = objs.reduce((b, o) => boxUnion(b, worldBox(state, o)), emptyBox()), meshes = objs.filter((o) => o.mesh), all = meshes.map((o) => shownTriangles(o).positions), total = all.reduce((n, p) => n + p.length / 3, 0)
  const step = Math.max(1, Math.ceil(total / most)), out: number[] = []
  all.forEach((p, k) => {
    const W = worldMatrix(state, meshes[k])
    for (let i = 0; i < p.length; i += 3 * step) out.push(...m4.point(W, [p[i], p[i + 1], p[i + 2]]))
  })
  // Las esquinas de lo que no es malla (humo) y, si se ha saltado puntos, las de cada caja pequeña
  for (const o of objs) if (!o.mesh) { const b = worldBox(state, o); for (let c = 0; c < 8; c++) out.push(c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]) }
  return { pts: Float32Array.from(out), box }
}
/** Dónde poner la cámara para que quepan unas nubes de puntos, cada una vista desde su centro. El sitio y a dónde mira salen respecto a ese centro. */
function fitted(clouds: readonly { pts: Float32Array; by: Vec3 }[], azimuth: number, elevation: number, aspect: number, about?: Vec3): { eye: Vec3; aim: Vec3; distance: number } {
  const all = new Float32Array(clouds.reduce((n, c) => n + c.pts.length, 0))
  let n = 0
  for (const { pts, by } of clouds) for (let i = 0; i < pts.length; i++) all[n++] = pts[i] - by[i % 3]
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < all.length; i++) (lo[i % 3] = Math.min(lo[i % 3], all[i])), (hi[i % 3] = Math.max(hi[i % 3], all[i]))
  const c = about ?? boxCenter({ min: lo, max: hi })
  return frameBox(c, c, azimuth, elevation, LENS, aspect, FILL, all)
}
/** Un camino suavizado: cada punto es la media de los de alrededor, los de cerca más. Donde no hay nada, lo de al lado. */
function smooth(path: readonly (Vec3 | null)[], reach: number): Vec3[] {
  const known = path.map((p, i) => ({ p, i })).filter((x): x is { p: Vec3; i: number } => !!x.p)
  return path.map((_, i) => {
    let sum: Vec3 = [0, 0, 0], w = 0
    for (const { p, i: j } of known) {
      const d = (j - i) / reach
      if (Math.abs(d) > 3) continue
      const k = Math.exp(-0.5 * d * d)
      sum = v3.add(sum, v3.scale(p, k))
      w += k
    }
    if (w > 1e-9) return v3.scale(sum, 1 / w)
    return known.reduce((a, b) => (Math.abs(b.i - i) < Math.abs(a.i - i) ? b : a)).p
  })
}

/**
 * La escena girada `deg` grados sobre un plato, con la cámara y las luces del estudio quietas; o, lo que es lo mismo, la cámara, las
 * luces y el entorno dando la vuelta: así no hay que rehacer ninguna malla. Una luz que cuelga de un objeto (una lámpara) va con él.
 * `alone`: solo da la vuelta la cámara.
 */
export function turned(state: State, about: Vec3, deg: number, alone = false): State {
  if (!(Math.abs(deg) > 1e-12)) return state
  const q = qaxis([0, 0, 1], deg), a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), objects = new Map(state.objects)
  const spin = (p: Vec3): Vec3 => { const x = p[0] - about[0], y = p[1] - about[1]; return [about[0] + x * c - y * s, about[1] + x * s + y * c, p[2]] }
  const kids = (id: string): Obj[] => descendants(state, id)
  for (const o of state.objects.values()) {
    if (o.parent) continue
    const all = [o, ...kids(o.id)]
    if (!all.some((x) => x.camera || (x.light && !alone)) || all.some((x) => x.kind === "mesh" || x.kind === "particles" || x.rig || x.volume)) continue
    for (const x of all) {
      const aim = x.light?.aim ?? x.camera?.aim, focus = x.camera?.focus, moved: Obj = x === o ? { ...x, t: spin(x.t), r: eulerOf(qmul(q, qeuler(x.r))) } : x
      objects.set(x.id, {
        ...moved,
        ...(moved.light && aim ? { light: { ...moved.light, aim: spin(aim) } } : {}),
        ...(moved.camera ? { camera: { ...moved.camera, ...(aim ? { aim: spin(aim) } : {}), ...(Array.isArray(focus) ? { focus: spin(focus as Vec3) } : {}) } } : {}),
      })
    }
  }
  const { environment } = state.scene
  if (alone) return { ...state, objects }
  return { ...state, objects, scene: { ...state.scene, environment: { ...environment, rotation: environment.rotation + deg } } }
}

/** ¿Está la escena igual en esos dos instantes? */
function alikeAt(state: State, a: number, b: number): boolean {
  const A = stateAtTime(state, a), B = stateAtTime(state, b)
  for (const [id, x] of A.objects) {
    const y = B.objects.get(id)!
    if (x !== y && !(same(worldMatrix(A, x), worldMatrix(B, y)) && isShown(A, x) === isShown(B, y) && same(bare(x), bare(y)))) return false
  }
  for (const [id, x] of A.materials) if (x !== B.materials.get(id) && !same({ ...x, rev: 0 }, { ...B.materials.get(id)!, rev: 0 })) return false
  return true
}
/** Lo que puede cambiar de algo además de su sitio. Un líquido puede tener siempre los mismos puntos: se mira dónde están unos cuantos. */
const bare = (o: Obj): object => ({ pose: o.rig?.pose, on: o.morphs?.on, light: o.light, camera: o.camera, volume: o.volume, mesh: o.mesh?.P.length, drop: o.flow && o.mesh ? [0.1, 0.3, 0.5, 0.7, 0.9].map((u) => o.mesh!.P[Math.floor(u * o.mesh!.P.length)]) : null })
/** ¿Son iguales, con un pelo de margen en los números? */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(a))
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}
