// volume.simulate: humo, fuego, vapor, polvo y explosiones de verdad. Se calcula al dar la orden, en la tarjeta, y queda como una película dentro de su volumen.

import { type Box, type Mat4, type Vec3, boxGrow, boxValid, emptyBox, m4, r3, rv, sig } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, descendants, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { lazily } from "../core/lazy.ts"
import { GAS, type GasLook } from "../gas/looks.ts"
import { type GasFilm, filmEnd } from "../gas/film.ts"
import type { GasMade, GasOrder } from "../gas/simulate.ts"
import type { Body } from "../gas/solids.ts"
import type { GasSource } from "../gpu/gas.ts"
import { LIQUID } from "./fluid.ts"
import { floorUnder } from "./pour.ts"
import { colorProps, glowOf, spot } from "./volume.ts"
import { triangulateFace } from "../mesh/mesh.ts"

const later = lazily(import.meta.url)<typeof import("../gas/simulate.ts")>("../gas/simulate.ts")
const FPS = 24, EXAMPLE = { op: "volume.simulate", look: "fire", at: "hoguera", size: 1 }
/** Los fotogramas que se funden para dar la vuelta, y los triángulos que se miran como mucho. */
const BLEND = 14, MOST_TRIS = 600_000

defineOp({
  name: "volume.simulate",
  label: "Simular humo o fuego",
  summary: `Humo y fuego calculados de verdad: suben por el calor, se enroscan, arden, rodean lo que hay y los empuja lo que se mueve. ${Object.entries(GAS).map(([k, v]) => `${k} (${v.does})`).join(", ")}. \`at\`: de dónde sale, un punto o un objeto (se pone encima); \`from\`: un objeto que arde o echa humo por su piel. Queda como película en el tiempo de la escena y da luz: look { times }, render { time } o { video: true }. Tarda unos segundos y necesita tarjeta gráfica. Para un humo sencillo o una nube, volume.create.`,
  params: {
    look: S.enum(Object.keys(GAS), "Qué es.", { default: "fire" }),
    at: S.any("De dónde sale: el centro de su base [x, y, z], o el id de un objeto: se pone encima.", { optional: true, names: "object" }),
    from: S.ref("En vez de `at`: el objeto que arde o echa humo, por toda su piel. Si se mueve, va con él.", { optional: true }),
    size: S.num("Lo que mide, en metros: lo alto de la llama o de la columna, lo ancho de la explosión o del polvo. Lo grande se mueve despacio y lo pequeño, deprisa, como de verdad.", { optional: true, min: 0.01, max: 1000 }),
    start: S.num("En qué segundo de la escena empieza (una explosión, cuándo revienta).", { default: 0, min: 0 }),
    seconds: S.num("Cuántos segundos se calculan. Por defecto, 4 en lo que no para (y dan la vuelta sin que se note) y lo que dure en una explosión.", { optional: true, min: 0.2, max: 60 }),
    power: S.num("Con cuánta fuerza sale: 0.5 floja, 1 normal, 2 violenta.", { default: 1, min: 0.1, max: 5 }),
    wind: S.any("El viento, [x, y] en metros por segundo.", { optional: true }),
    speed: S.num("A qué paso corre su tiempo: 0.2, a cámara lenta.", { default: 1, min: 0.02, max: 5 }),
    around: S.any("Lo que rodea el humo: por defecto, todas las piezas que haya en medio. Una lista de ids, o null para que lo atraviese todo.", { optional: true, nullable: true, names: "object" }),
    room: S.num("Cuántas veces más ancha y alta que lo normal es la caja donde se calcula, si se sale de ella.", { default: 1, min: 0.5, max: 4 }),
    lit: S.bool("Si ya está encendido al empezar. Por defecto sí, cuando `start` es 0. En false se ve prender.", { optional: true }),
    loop: S.bool("Al acabar vuelve a empezar sin que se note. Por defecto, sí en lo que no para, si nada se mueve cerca.", { optional: true }),
    detail: S.int("Celdas en su lado mayor: 64 para probar, 128 normal, 200 de cerca (cuatro veces más tiempo).", { default: 128, min: 32, max: 320 }),
    seed: S.int("Otro número, otras llamas.", { default: 1, min: 0, max: 1_000_000 }),
    ...colorProps,
    name: S.str("Nombre. Si ya hay uno que se llama así, lo cambia.", { optional: true }),
  },
  examples: [EXAMPLE, { look: "explosion", at: [0, 0, 0], size: 6, start: 1 }, { look: "smoke", at: "chimenea", size: 3, wind: [1, 0] }, { look: "fire", from: "leño", size: 0.6 }],
  run(tx, p) {
    const look = GAS[p.look], pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 200)
    if (p.at !== undefined && p.from !== undefined) throw new KultureError("bad_params", "`at` y `from` dicen lo mismo de dos maneras: pon uno.", { path: "from", hint: "`at`: sale de un punto o de encima de algo. `from`: arde el objeto entero." })
    if (p.wind !== undefined && !pair(p.wind)) throw new KultureError("bad_params", "`wind` es [x, y] en metros por segundo.", { path: "wind", received: p.wind, example: { ...EXAMPLE, wind: [2, 0] } })
    const root = p.from ? tx.obj(p.from) : null, name: string = p.name ?? (root ? `${root.name} ${p.look}` : p.look), twin = [...tx.objects.values()].find((o) => o.volume?.film && o.name === name), own = root && [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && o.mesh?.nf && isShown(tx.state, o))
    if (root && !own!.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path: "from", hint: "Con `at` sale de un punto o de encima de un objeto." })
    if (twin) tx.remove(twin.id)
    // De qué tamaño: el que se pida, o el que le va a lo que arde
    const body = root && boxOf(tx.state, own!), wide = body ? Math.max(body.max[0] - body.min[0], body.max[1] - body.min[1]) : 0, size: number = p.size ?? (body ? sig(Math.max(look.burst ? 3 * wide : 1.4 * wide, 0.6 * (body.max[2] - body.min[2]))) : p.look === "steam" ? 0.3 : p.look === "explosion" ? 4 : p.look === "smoke" ? 2 : p.look === "dust" ? 1.5 : 0.8), k = size / look.tall
    // La maqueta y la escena: metros por k, y segundos por la raíz de k
    const beat = Math.sqrt(k) / p.speed, seconds: number = p.seconds ?? (look.burst ? sig(look.lasts * beat) : 4), frames = Math.max(2, Math.round(seconds * FPS) + 1), fps = FPS * beat
    if (frames > 1500) throw new KultureError("too_heavy", `Son ${frames} fotogramas simulados.`, { path: "seconds", hint: look.burst ? "Con `seconds` más corto." : "Con 4 segundos basta: da la vuelta sin que se note." })
    // Dónde: lo que ocupa la fuente mientras dura
    const times = Array.from({ length: frames }, (_, i) => p.start + i / FPS), moving = timeLength(tx.state) > 0, states = moving ? times.map((t) => stateAtTime(tx.state, t)) : [tx.state]
    const base: Vec3 = body ? [(body.min[0] + body.max[0]) / 2, (body.min[1] + body.max[1]) / 2, body.min[2]] : spot(tx, p.at), path = emptyBox()
    if (body) for (const s of states) { const b = boxOf(s, own!); boxGrow(path, b.min); boxGrow(path, b.max) }
    else boxGrow(path, base)
    const under = floorUnder(tx, [base[0], base[1], base[2] + 1e-3 * size], new Set(own?.map((o) => o.id))), below = 0.25 * look.box[2] * k, ground = base[2] - under < below, bottom = ground ? Math.min(under, path.min[2]) : base[2] - 0.15 * look.box[2] * k
    // Con viento, la caja se alarga hacia donde sopla
    const [wx, wy] = (p.wind ?? [0, 0]) as [number, number], drift = Math.min(1.6, (Math.hypot(wx, wy) / Math.sqrt(k)) * 0.35), lean = Math.hypot(wx, wy) || 1, more: Vec3 = [(drift * Math.abs(wx)) / lean, (drift * Math.abs(wy)) / lean, 0]
    const spread = [0, 1].map((c) => Math.max(0, path.max[c] - path.min[c] - (body ? 0.3 * look.box[c] * k : 0))), box: Vec3 = [look.box[0] * k * p.room * (1 + more[0]) + spread[0], look.box[1] * k * p.room * (1 + more[1]) + spread[1], look.box[2] * k * p.room + (body ? path.max[2] - path.min[2] : 0) * (look.burst ? 0.5 : 1) + base[2] - bottom]
    const middle: Vec3 = [(path.min[0] + path.max[0]) / 2 + (0.5 * more[0] * look.box[0] * k * Math.sign(wx)) * 0.8, (path.min[1] + path.max[1]) / 2 + (0.5 * more[1] * look.box[1] * k * Math.sign(wy)) * 0.8, bottom]
    const { size: grid, cells } = rounded(box, p.detail, k), whole: Box = { min: [middle[0] - (grid[0] * k) / 2, middle[1] - (grid[1] * k) / 2, bottom], max: [middle[0] + (grid[0] * k) / 2, middle[1] + (grid[1] * k) / 2, bottom + grid[2] * k] }
    // El cero de la maqueta: el suelo, si lo hay; en el aire, el centro de la caja
    const zero: Vec3 = [middle[0], middle[1], ground ? bottom : bottom + (grid[2] * k) / 2]
    // Lo que estorba, y lo que arde
    const blocks = inTheWay(tx, p.around, whole, states), { bodies, moves } = bodiesOf(tx, states, [...new Set([...blocks, ...(own ?? []).map((o) => o.id)])], new Set(own?.map((o) => o.id)), new Set(blocks), { zero, k })
    const lit = !look.burst && (p.lit ?? p.start === 0), loop: boolean = p.loop ?? (!look.burst && lit && !moves), blend = loop ? Math.min(BLEND, Math.floor(frames / 3)) : 0
    if (loop && look.burst) throw new KultureError("bad_params", `Un ${p.look} pasa una vez: no da la vuelta.`, { path: "loop" })
    const at: Vec3 = [(base[0] - middle[0]) / k, (base[1] - middle[1]) / k, (base[2] - zero[2]) / k], strong = (s: Omit<GasSource, "at" | "shape" | "size">): Omit<GasSource, "at" | "shape" | "size"> => ({ ...s, ...(s.smoke ? { smoke: s.smoke * Math.sqrt(p.power) } : {}), ...(s.fuel ? { fuel: s.fuel * p.power } : {}), ...(s.heat ? { heat: s.heat * Math.sqrt(p.power) } : {}), ...(s.burst ? { burst: s.burst * p.power } : {}) })
    const sources: GasSource[] = own ? [{ ...strong(look.skin), shape: "body", at: [0, 0, 0], size: [0.1], body: 1 }] : look.from.map((s) => ({ ...s, ...strong(s), at: [at[0] + s.at[0], at[1] + s.at[1], at[2] + s.at[2]] as Vec3 }))
    const glow = glowOf(p.glow, look.look.glow), count = loop ? frames - 1 : frames
    // Tapada del todo no sale nada: se dice por qué cosa
    const covered = (): never => { const over = blocks.filter((id) => { const b = worldBox(tx.state, tx.obj(id)); return [0, 1, 2].every((c) => base[c] >= b.min[c] - 1e-6 && base[c] <= b.max[c] + 1e-6) }); throw new KultureError("no_effect", `No ha salido nada: ${over.length ? `lo tapa ${over.map((id) => `"${id}"`).join(" y ")}` : "la fuente queda tapada del todo"}.`, { path: root ? "from" : "at", hint: over.length ? `Ponla fuera de ${over.length > 1 ? "ellos" : "él"} (at: "${over[0]}", encima), o around: null para que ${over.length > 1 ? "no estorben" : "no estorbe"}.` : "Ponla en un hueco, o quita de `around` lo que la tapa." }) }
    const run = (order: GasOrder): GasMade => { try { return later().simulateGas(order) } catch (e) { if (e instanceof KultureError && e.code === "no_effect") covered(); throw e } }
    const made = run({ blend, glows: !!glow, ...(look.burst ? { fades: Math.max(4, Math.round(0.3 * frames)) } : {}), job: { ...look.job, size: grid, cells, floor: ground, frames: count + blend, fps, steps: Math.max(1, Math.ceil(look.pace / fps)), warm: lit ? look.warm : 0, wind: [wx / Math.sqrt(k), wy / Math.sqrt(k)], seed: p.seed, sources, bodies } })
    const film: GasFilm = { start: p.start, fps: FPS, loop, cells: made.cells, deep: made.deep * k, span: look.span * k, best: made.best, frames: made.frames, data: made.data }
    if (!made.tally.some((t) => t.smoke > 0 || t.light > 0)) covered()
    const real: Vec3 = grid.map((s) => sig(s * k)) as Vec3, o = tx.add({ name, t: middle, volume: { shape: "gas", size: real, opacity: p.opacity ?? look.look.opacity, color: p.color ?? look.look.color, forward: p.forward ?? look.look.forward, glow, billow: 0, grain: 1, soft: 1, seed: p.seed, cells, film } })
    tx.focus([middle[0], middle[1], middle[2] + real[2] / 3])
    const h = real[2] / made.cells[2], top = Math.max(...made.tally.map((t) => t.top)) * h, tip = Math.max(...made.tally.map((t) => t.tip)) * h, best = p.start + film.best / FPS, lost = Math.max(...made.tally.map((t) => (t.smoke > 0 ? t.rim / t.smoke : 0)))
    if (look.burst ? lost > 0.25 : p.look === "fire" && tip > 0.93 * real[2]) tx.warnings.push(`"${o.id}" se sale de la caja donde se calcula, y ahí se desvanece: súbele \`room\` (1.5) si se nota.`)
    if (!lit && loop) tx.warnings.push("Con `loop` y sin `lit`, el principio (cuando prende) no se ve.")
    return {
      id: o.id, look: p.look, size, min: rv(whole.min), max: rv(whole.max), start: r3(p.start), end: r3(filmEnd(film)), ...(loop ? { loop: r3(count / FPS) } : {}), best: r3(best), ...(glow && tip ? { flame: r3(tip - (base[2] - bottom)) } : {}), ...(look.burst ? { wide: r3(Math.max(...made.tally.map((t) => t.wide)) * h) } : {}), top: r3(top - (base[2] - bottom)),
      cells: made.cells, frames: count, ...(blocks.length ? { around: blocks } : {}), megabytes: Math.round(film.data.length / 1e5) / 10,
    }
  },
})

const boxOf = (state: State, list: readonly Obj[]): Box => { const b = emptyBox(); for (const { id } of list) { const o = state.objects.get(id); if (!o) continue; const w = worldBox(state, o); if (boxValid(w)) (boxGrow(b, w.min), boxGrow(b, w.max)) } return b }
/** La caja en metros de maqueta, con un número redondo de celdas. */
function rounded(box: Vec3, detail: number, k: number): { size: Vec3; cells: number } {
  const long = Math.max(...box), cells = Math.max(32, Math.round(detail / 16) * 16), h = long / cells, n = box.map((s) => Math.max(16, Math.ceil(s / h / 16 - 0.25) * 16)), most = 12e6
  if (n[0] * n[1] * n[2] > most) throw new KultureError("too_heavy", `Son ${Math.round((n[0] * n[1] * n[2]) / 1e6)} millones de celdas.`, { path: "detail", hint: `Baja \`detail\` a ${Math.floor(cells * Math.cbrt(most / (n[0] * n[1] * n[2])) / 16) * 16}, o \`room\`.` })
  return { size: n.map((c) => (c * h) / k) as Vec3, cells }
}
/** Las piezas que hay en la caja en algún momento. */
function inTheWay(tx: Tx, around: unknown, box: Box, states: readonly State[]): string[] {
  if (around === null) return []
  const asked = around === undefined ? null : (Array.isArray(around) ? around : [around]).flatMap((id) => [tx.obj(id as string), ...descendants(tx.state, tx.obj(id as string).id)]).map((o) => o.id), few = states.length > 12 ? states.filter((_, i) => i % Math.ceil(states.length / 12) === 0 || i === states.length - 1) : states
  return [...tx.objects.values()].filter((o) => {
    if (o.kind !== "mesh" || !o.mesh?.nf || o.flow || o.tags.includes(LIQUID) || !isShown(tx.state, o) || (asked && !asked.includes(o.id))) return false
    return few.some((s) => { const x = s.objects.get(o.id), b = x && worldBox(s, x); return !!b && boxValid(b) && [0, 1, 2].every((c) => b.min[c] < box.max[c] && b.max[c] > box.min[c] + (c === 2 ? 1e-6 : 0)) })
  }).map((o) => o.id)
}
/** Las mallas, en metros de maqueta y con su sitio o su forma en cada fotograma. */
function bodiesOf(tx: Tx, states: readonly State[], ids: readonly string[], emits: ReadonlySet<string>, blocks: ReadonlySet<string>, { zero, k }: { zero: Vec3; k: number }): { bodies: Body[]; moves: boolean } {
  const small: Mat4 = [1 / k, 0, 0, 0, 0, 1 / k, 0, 0, 0, 0, 1 / k, 0, -zero[0] / k, -zero[1] / k, -zero[2] / k, 1], bodies: Body[] = []
  let tris = 0, moves = false
  for (const id of ids) {
    const o = tx.obj(id), all = states.map((s) => s.objects.get(id) ?? o), W = states.map((s, i) => worldMatrix(s, all[i])), shapes = all.map((x) => evaluatedMesh(x)), bends = shapes.some((m) => m !== shapes[0]), goes = W.some((w) => w.some((v, i) => Math.abs(v - W[0][i]) > 1e-9)), mirrored = m4.det3(W[0]) < 0
    const flat: number[] = []
    for (let f = 0; f < shapes[0].nf; f++) triangulateFace(shapes[0], f, flat)
    tris += flat.length / 3
    if (tris > MOST_TRIS) throw new KultureError("too_heavy", `Lo que rodea el humo suma más de ${MOST_TRIS / 1000} mil triángulos.`, { path: "around", hint: `Di solo lo que importa: around: ["${ids[0]}"], o null.` })
    const T = Uint32Array.from(flat)
    if (mirrored) for (let i = 0; i < T.length; i += 3) { const t = T[i + 1]; T[i + 1] = T[i + 2]; T[i + 2] = t }
    const place = (P: ArrayLike<number>, w: Mat4): Float32Array => { const m = m4.mul(small, w), out = new Float32Array(P.length); for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) out[i + c] = m[c] * P[i] + m[4 + c] * P[i + 1] + m[8 + c] * P[i + 2] + m[12 + c]; return out }
    const sameFaces = shapes.every((m) => m.nv === shapes[0].nv && m.nf === shapes[0].nf), changes = (bends && sameFaces) || goes
    moves ||= changes
    // Lo que se mueve entero lleva sus sitios; lo que se dobla, su forma en cada fotograma
    bodies.push({ P: bends || !goes ? place(shapes[0].P, W[0]) : Float32Array.from(shapes[0].P), tris: T, blocks: blocks.has(id), ...(emits.has(id) ? { emits: 1 } : {}), ...(bends && sameFaces ? { shapes: shapes.map((m, i) => place(m.P, W[i])) } : goes ? { poses: W.map((w) => m4.mul(small, w)) } : {}) })
  }
  return { bodies, moves }
}
