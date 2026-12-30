// Un líquido que revienta en el aire: un globo de agua, una corona, lo que parte un tajo o lo que se lanza de una copa. No se calcula al dar la
// orden: queda su receta, y cada instante sale de ella (fluid/splash.ts).

import { type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, descendants, evaluatedMesh, worldMatrix } from "../core/doc.ts"
import { type Told, sceneTime, toldStill } from "../core/flow.ts"
import { stateAtTime } from "../core/time.ts"
import type { Splash } from "../fluid/splash.ts"
import { LIQUID, LIQUIDS, THICK, liquidMaterial } from "./fluid.ts"
import { floorUnder } from "./pour.ts"
import { lazily } from "../core/lazy.ts"

const splashLater = lazily(import.meta.url)<typeof import("../fluid/splash.ts")>("../fluid/splash.ts")

const kinds = Object.entries(LIQUIDS).map(([k, v]) => `${k} (${v.does})`).join(", ")
/** Tensión entre densidad, en m³/s²: lo deprisa que se abre un agujero y se corta un hilo. */
const PULL: { readonly [name: string]: number } = { water: 7.2e-5, wine: 5e-5, milk: 4.6e-5, honey: 3.9e-5, coffee: 5.5e-5, latte: 4.6e-5, tea: 7e-5, beer: 4.4e-5, lemonade: 6.4e-5, juice: 4.8e-5, oil: 3.5e-5, soup: 4.8e-5 }
const HELP = { op: "fluid.splash", from: [0, 0, 1.2], volume: 0.2, burst: "all", slow: 10 }

defineOp({
  name: "fluid.splash",
  label: "Reventar un líquido",
  summary: `Un líquido que revienta en el aire: la lámina que sale, se estira, se agujerea donde adelgaza, deja hilos que se estrangulan y gotas de todos los tamaños, y cae con su peso. Di una de tres: \`burst\` (revienta: "all", hacia todas partes, un globo de agua; "up", una corona que sube de una superficie), \`cut\` (lo parte un tajo: la lámina sale por el plano de la hoja) o \`throw\` (sale lanzado, lo que llevaba una copa). \`slow: 10\` lo pasa a cámara lenta, igual de suave. ${kinds}. Tarda décimas de segundo. look { times } o { time } para verlo, render { time } o { video: true }.`,
  params: {
    from: S.any("De dónde sale: un punto [x, y, z], o un objeto: la copa (se usa el líquido que lleve), el globo, la fruta. Si el objeto se mueve, lo que sale lleva su velocidad."),
    burst: S.any('Revienta: "all" (o true), hacia todas partes; "up", una corona que sube de una superficie: `from`, el punto donde choca.', { optional: true }),
    cut: S.any("Un tajo: hacia dónde va la hoja, [x, y, z]; o { toward, normal }, con hacia dónde mira el corte (por defecto, lo más tumbado que se pueda).", { optional: true }),
    throw: S.any("Sale lanzado: su velocidad [x, y, z] en m/s (3 es un vaso que se vacía de golpe); o true: la que lleve `from` en ese segundo.", { optional: true }),
    volume: S.num("Cuántos litros. Por defecto, los del líquido o el objeto de donde sale; de un tajo, los que se escapan.", { optional: true, min: 1e-6, max: 1000 }),
    like: S.enum(Object.keys(LIQUIDS), `Qué líquido: ${kinds}.`, { default: "water" }),
    speed: S.num("A cuántos m/s se abre. Por defecto, 3; una corona, 2.6. En `throw` ya va en la velocidad.", { optional: true, min: 0.05, max: 100 }),
    start: S.num("En qué segundo de la escena revienta.", { default: 0, min: 0 }),
    slow: S.any("Cuántas veces más despacio que de verdad: 10 = al 10 %. O una lista que cambia por el camino, [{ at, by }], con `at` en segundos desde que empieza: [{ at: 0, by: 1 }, { at: 0.05, by: 20 }].", { default: 1 }),
    seconds: S.num("Cuánto se ve; después desaparece. Por defecto, hasta que ha caído todo, y se queda en el suelo.", { optional: true, min: 0.01, max: 3600 }),
    detail: S.num("Cuántos agujeros, hilos y gotas: 0.5 para algo lejano, 1 normal, 2 para llenar la pantalla.", { default: 1, min: 0.25, max: 3 }),
    seed: S.int("Otro número, otra salpicadura.", { default: 1, min: 0, max: 1e6 }),
    material: S.mat("Otro material.", { optional: true }), name: S.str("Nombre. Si ya hay una que se llama así, la cambia.", { optional: true }),
  },
  examples: [HELP, { from: "copa", throw: [2.5, 0, 1.2], start: 1 }, { from: "pomelo", cut: [1, 0, 0.3], like: "juice", volume: 0.03, slow: 14 }, { from: [0, 0, 0], burst: "up", volume: 0.05 }],
  run(tx, p) {
    const said = ["burst", "cut", "throw"].filter((k) => p[k] !== undefined && p[k] !== null && p[k] !== false)
    if (said.length !== 1) throw new KultureError("bad_params", said.length ? `\`${said.join("` y `")}\` son maneras distintas de salir: pon una.` : "Di cómo sale: `burst` (revienta), `cut` (lo parte un tajo) o `throw` (sale lanzado).", { path: said[1] ?? "burst", hint: 'burst: "all" hacia todas partes; burst: "up", una corona; cut: [1, 0, 0], hacia dónde va la hoja; throw: [2, 0, 1], a qué velocidad en m/s.', example: HELP })
    const pace = paceOf(p.slow), rate = pace[0][1], src = sourceOf(tx, p.from, p.start, rate), ask = said[0]
    const how: Splash["how"] = ask === "burst" ? burstOf(p.burst) : ask as "cut" | "throw"
    if (how === "throw" && p.speed !== undefined) throw new KultureError("bad_params", "Lo que se lanza va a la velocidad que diga `throw`: [x, y, z] en m/s.", { path: "speed", hint: "Quita `speed` y alarga el vector: [3, 0, 1.5] va el doble de rápido que [1.5, 0, 0.75]." })
    const name = p.name ?? `${LIQUIDS[p.like].does} que revienta`, twin = [...tx.objects.values()].find((o) => o.flow && "splash" in o.flow && o.name === name)
    if (twin) { uncover(tx, twin.id); tx.remove(twin.id) }
    // Cuánto: de un tajo sale una parte; de lo demás, todo
    const whole = src.volume * 1000, litres: number = p.volume ?? (whole > 0 ? (how === "cut" && !src.liquid ? 0.08 * whole : whole) : NaN)
    if (!(litres > 0)) throw new KultureError("bad_params", src.id ? `"${src.id}" no tiene volumen ni lleva líquido: di cuánto sale con \`volume\`, en litros.` : "Di cuánto líquido es: `volume`, en litros. Un vaso son 0.2; una copa, 0.12.", { path: "volume", example: { ...HELP, from: p.from } })
    const volume = litres / 1000, ball = Math.cbrt((3 * volume) / (4 * Math.PI))
    let dir: Vec3 = [0, 0, 1], side: Vec3 = [1, 0, 0], speed = p.speed ?? (how === "crown" ? 2.6 : 3), drift: Vec3 = src.drift, at = src.at
    if (how === "cut") { const { toward, normal } = bladeOf(p.cut); (dir = toward), (side = normal) }
    if (how === "throw") {
      const v = p.throw === true ? src.drift : vector(p.throw, "throw", "`throw` es una velocidad, [x, y, z] en m/s, o true: la que lleve `from`.")
      speed = v3.len(v)
      if (speed < 0.2) throw new KultureError(p.throw === true ? "no_effect" : "bad_params", p.throw === true ? `"${src.id ?? "ese punto"}" va a ${r3(speed)} m/s en el segundo ${r3(p.start)}: así no se lanza nada.` : "A menos de 0.2 m/s no se lanza: se cae.", { path: "throw", hint: p.throw === true ? "Anímalo antes (anim.tween) y pon `start` cuando va más deprisa, o di la velocidad: throw: [2.5, 0, 1.2]." : "Un vaso que se vacía de golpe va a unos 3 m/s: [2.5, 0, 1.2].", example: { op: "fluid.splash", from: p.from, throw: [2.5, 0, 1.2] } })
      dir = v3.scale(v, 1 / speed)
      side = level(dir)
      drift = [0, 0, 0]
    }
    // La bola se parte en dos mitades; una fruta o una copa ya tienen las suyas
    const halves = how === "cut" && (!src.id || src.liquid && src.alone), under = new Set(src.own), low = how === "crown" ? 0 : Math.min(-0.5 * ball, floorUnder(tx, at, under) - at[2]), recipe: Splash = { how, volume, radius: how === "cut" && !halves ? src.across(dir, side) : ball, dir, side, speed, drift: how === "crown" ? [0, 0, 0] : drift, halves, pull: PULL[p.like] ?? 6e-5, thick: THICK[p.like] ?? 1e-6, seed: p.seed, detail: p.detail, floor: low }
    const plan = splashLater().planOf(recipe), end = p.start + (p.seconds ?? sceneTime(pace, plan.over)), best = Math.min(end, p.start + sceneTime(pace, plan.best)), flow: Told = { start: p.start, end, pace, ...(p.seconds !== undefined ? { gone: true as const } : {}), splash: recipe }
    // Fuera del tiempo, como cuando mejor se ve
    const mesh = toldStill(flow), o = tx.add({ name, mesh, t: at, materials: [tx.material(p.material ?? liquidMaterial(tx, p.like)).id], smooth: 180, tags: [LIQUID] })
    tx.update(o.id, { flow })
    // Lo que revienta deja de estar entero
    const hides = how === "cut" && !halves ? [] : src.hides(how)
    for (const id of hides) runOp(tx, tx.state, { op: "anim.tween", target: id, name: `revienta ${o.id}`, visible: false, start: Math.max(0, p.start - 0.02), end: p.start }, "lo que revienta ya no está entero", new Set())
    tx.focus(o.id)
    const box = mesh.bbox()
    return { id: o.id, ...(src.id ? { from: src.id } : {}), litres: r3(litres), start: r3(p.start), best: r3(best), end: r3(end), size: rv(v3.sub(box.max, box.min)), drops: plan.webs.reduce((n, w) => n + w.beads.length + w.fingers.reduce((m, f) => m + f.beads.length, 0), plan.mist.length), faces: mesh.nf, ...(hides.length ? { hides } : {}) }
  },
})

/** Un vector de tres números que no sea cero. */
function vector(v: unknown, path: string, what: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== "number" || !Number.isFinite(x)) || !v3.len(v as Vec3)) throw new KultureError("bad_params", what, { path, received: v, example: { ...HELP, burst: undefined, [path]: path === "throw" ? [2.5, 0, 1.2] : [1, 0, 0.3] } })
  return v as Vec3
}
/** Lo que queda a un lado, tumbado, de quien va hacia ahí. */
const level = (d: Vec3): Vec3 => (Math.hypot(d[0], d[1]) > 1e-3 ? v3.norm(v3.cross([0, 0, 1], d)) : [1, 0, 0])
function burstOf(v: unknown): "burst" | "crown" {
  if (v === true || v === "all" || v === "ball") return "burst"
  if (v === "up" || v === "crown") return "crown"
  throw new KultureError("bad_params", '`burst` es "all" (revienta hacia todas partes) o "up" (una corona que sube).', { path: "burst", received: v, example: HELP })
}
function bladeOf(v: unknown): { toward: Vec3; normal: Vec3 } {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { toward: v }, odd = Object.keys(o).find((k) => k !== "toward" && k !== "normal")
  if (odd) throw new KultureError("bad_params", `\`cut\` no tiene \`${odd}\`: lleva toward (hacia dónde va la hoja) y normal (hacia dónde mira el corte).`, { path: `cut.${odd}` })
  const toward = v3.norm(vector(o.toward, "cut", "`cut` es hacia dónde va la hoja, [x, y, z], o { toward, normal }."))
  if (o.normal === undefined) return { toward, normal: v3.norm(v3.cross(toward, level(toward))) }
  const n = v3.norm(vector(o.normal, "cut", "`cut.normal` es hacia dónde mira el corte, [x, y, z].")), flat = v3.sub(n, v3.scale(toward, v3.dot(n, toward)))
  if (v3.len(flat) < 0.1) throw new KultureError("bad_params", "La hoja no puede ir hacia donde mira el corte: `normal` va a escuadra con `toward`.", { path: "cut.normal", example: { ...HELP, burst: undefined, cut: { toward: [1, 0, 0], normal: [0, 0, 1] } } })
  return { toward, normal: v3.norm(flat) }
}
/** A qué paso corre el tiempo de la salpicadura. */
function paceOf(v: unknown): Told["pace"] {
  const fail = (path = "slow"): never => { throw new KultureError("bad_params", "`slow` es cuántas veces más despacio que de verdad (10 = al 10 %), o una lista [{ at, by }] de menos a más, desde at: 0.", { path, received: v, example: { ...HELP, slow: [{ at: 0, by: 1 }, { at: 0.05, by: 20 }, { at: 3, by: 20 }, { at: 3.4, by: 1 }] } }) }, by = (x: unknown, path?: string): number => (typeof x === "number" && x >= 0.01 && x <= 5000 ? 1 / x : fail(path))
  if (!Array.isArray(v)) return [[0, by(v)]]
  if (!v.length || v.length > 64) fail()
  return v.map((k, i) => { if (typeof k?.at !== "number" || (i ? !(k.at > v[i - 1].at) : k.at !== 0)) fail(`slow[${i}].at`); return [k.at, by(k.by, `slow[${i}].by`)] as const })
}

type Source = { id: string | null; at: Vec3; /** En m³. */ volume: number; /** Lo suyo: contra eso no choca. */ own: string[]; /** Si es un líquido, o lo lleva; y si es solo eso. */ liquid: boolean; alone: boolean; drift: Vec3; across: (dir: Vec3, side: Vec3) => number; hides: (how: Splash["how"]) => string[] }
/** De dónde sale: su centro en ese segundo, lo que cabe, y a qué velocidad va. */
function sourceOf(tx: Tx, from: unknown, start: number, rate: number): Source {
  const none = { own: [], liquid: false, alone: false, across: () => 0, hides: () => [] }
  if (Array.isArray(from)) {
    if (from.length !== 3 || from.some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new KultureError("bad_params", "`from` es un punto [x, y, z] o un objeto.", { path: "from", received: from, example: HELP })
    return { id: null, at: from as Vec3, volume: 0, drift: [0, 0, 0], ...none }
  }
  if (typeof from !== "string") throw new KultureError("bad_params", "`from` es un punto [x, y, z] o un objeto.", { path: "from", received: from, example: HELP })
  const root = tx.obj(from), all = [root, ...descendants(tx.state, root.id)], meshes = all.filter((o) => o.kind === "mesh" && o.mesh?.nf && !(o.flow && "splash" in o.flow)), wet = meshes.filter((o) => o.tags.includes(LIQUID)), list = wet.length ? wet : meshes
  if (!list.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path: "from", hint: "Un punto [x, y, z] vale igual." })
  const now = stateAtTime(tx.state, start), solid = bodyOf(now, list), dt = 1 / 48, was = start > dt ? bodyOf(stateAtTime(tx.state, start - dt), list).at : solid.at
  // En una escena a cámara lenta lo que se ve despacio va deprisa
  const drift = v3.scale(v3.sub(solid.at, was), 1 / (dt * rate))
  return {
    id: root.id, at: solid.at, volume: Math.max(0, solid.volume), own: all.map((o) => o.id), liquid: wet.length > 0, alone: wet.length > 0 && wet.length === meshes.length, drift: v3.len(drift) < 0.02 ? [0, 0, 0] : drift,
    across: (dir, side) => { const f = v3.cross(dir, side), near = solid.P.map((p) => v3.sub(p, solid.at)), tall = Math.max(...near.map((p) => Math.abs(v3.dot(p, side)))), band = near.filter((p) => Math.abs(v3.dot(p, side)) < 0.2 * tall), far = (band.length ? band : near).map((p) => Math.hypot(v3.dot(p, dir), v3.dot(p, f))).sort((a, b) => a - b); return Math.max(1e-3, far[Math.floor(0.5 * (far.length - 1))]) },
    // De una copa se va su líquido; un globo desaparece entero
    hides: (how) => (wet.length ? wet.map((o) => o.id) : how === "burst" ? [root.id] : []),
  }
}
function bodyOf(state: State, list: readonly Obj[]): { at: Vec3; volume: number; P: Vec3[] } {
  let volume = 0, at: Vec3 = [0, 0, 0]
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity], P: Vec3[] = []
  for (const { id } of list) {
    const o = state.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(state, o), Q = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))), flip = m4.det3(W) < 0 ? -1 : 1
    for (const p of Q) { for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], p[c])), (hi[c] = Math.max(hi[c], p[c])); P.push(p) }
    for (let f = 0; f < m.nf; f++) { const q = m.face(f); for (let i = 1; i + 1 < q.length; i++) { const [a, b, c] = [Q[q[0]], Q[q[i]], Q[q[i + 1]]], w = (flip * v3.dot(a, v3.cross(b, c))) / 6; volume += w; at = v3.add(at, v3.scale(v3.add(v3.add(a, b), c), w / 4)) } }
  }
  return { at: volume > 1e-12 ? v3.scale(at, 1 / volume) : v3.scale(v3.add(lo, hi), 0.5), volume, P }
}
/** Deshace lo que escondió una salpicadura que se rehace. */
function uncover(tx: Tx, id: string): void {
  for (const o of [...tx.objects.values()]) if (o.motion?.moves?.some((m) => m.name === `revienta ${id}`)) tx.update(o.id, { motion: { ...o.motion, moves: o.motion.moves.filter((m) => m.name !== `revienta ${id}`) } })
}
