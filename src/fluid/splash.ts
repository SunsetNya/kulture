// Un líquido que revienta en el aire: con qué láminas se hace cada caso, y su malla en cada instante. Lo que hace una lámina, en weave.ts.

import { type Vec3, v3 } from "../math/vec.ts"
import { PolyMesh, TriBuffers, adoptTriangles } from "../mesh/mesh.ts"
import type { Ground, Sheet, Woven } from "./weave.ts"
import { lazily } from "../core/lazy.ts"

const weaveLater = lazily(import.meta.url)<typeof import("./weave.ts")>("./weave.ts")

export type Splash = {
  /** burst: revienta hacia todas partes; crown: una corona que sube de una superficie; cut: la lámina que saca un tajo; throw: lo que se lanza de una copa. */
  readonly how: "burst" | "crown" | "cut" | "throw"
  /** En m³. */
  readonly volume: number
  /** Lo que mide antes de reventar. */
  readonly radius: number
  /** Hacia dónde va (en una corona, hacia arriba) y, a escuadra, lo que tiene de lado: en un tajo, hacia dónde mira el corte. */
  readonly dir: Vec3
  readonly side: Vec3
  /** m/s. */
  readonly speed: number
  /** Lo que ya llevaba todo: la velocidad de lo que lo suelta. */
  readonly drift: Vec3
  /** En un tajo: si parte una bola de líquido, y no algo que ya tiene sus mitades. */
  readonly halves: boolean
  /** Tensión entre densidad, m³/s²; y viscosidad, m²/s. */
  readonly pull: number
  readonly thick: number
  readonly seed: number
  /** Cuántos agujeros y gotas: 1, lo normal. */
  readonly detail: number
  /** A qué altura está el suelo, desde donde revienta. */
  readonly floor: number | null
}

const G = 9.81
function chance(seed: number): () => number {
  let a = (seed * 0x9e3779b1) >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
/** Un campo suave de −1 a 1 (más o menos), hecho de unas cuantas ondas. */
function ripple(dice: () => number, size: number, waves = 7): (x: number, y: number, z?: number) => number {
  const w = Array.from({ length: waves }, () => { const z = 2 * dice() - 1, a = 2 * Math.PI * dice(), r = Math.sqrt(1 - z * z), k = (2 * Math.PI * (0.7 + 0.6 * dice())) / size; return [k * r * Math.cos(a), k * r * Math.sin(a), k * z, 2 * Math.PI * dice()] }), k = Math.sqrt(2 / waves) * 0.7
  return (x, y, z = 0) => { let s = 0; for (const [a, b, c, f] of w) s += Math.sin(a * x + b * y + c * z + f); return s * k }
}
function frame(n: Vec3): [Vec3, Vec3] { const x = v3.norm(v3.cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)); return [x, v3.cross(n, x)] }

/** Las láminas de cada caso. */
function sheetsOf(s: Splash, dice: () => number): Sheet[] {
  // Muy deprisa, o siendo mucho, los agujeros no llegan a juntarse antes de que la lámina no sea nada: ahí la rompe el aire, y todo va más rápido que por la tensión sola
  const rush = Math.max(1, (0.06 * Math.sqrt(s.volume / s.pull) * s.speed) / (12 * Math.cbrt((3 * s.volume) / (4 * Math.PI))))
  const { volume: V, radius: R, speed, thick } = s, pull = s.pull * rush * rush, holds = 0.009 * Math.cbrt(V), common = { pull, thick, holds, jet: 0.12 * speed, slices: s.detail < 0.6 ? 5 : s.detail > 1.4 ? 11 : s.how === "burst" ? 7 : 9 }
  // El borde de una lámina se afila; lo demás, a ojos vistas desigual
  const lumpy = (lumps: number): Sheet["load"] => { const a = ripple(dice, 1.3), b = ripple(dice, 0.55); return (x, y) => Math.sqrt(Math.max(0, 1 - (x * x + y * y) ** 3)) * Math.max(0.2, 1 + lumps * (0.8 * a(x, y) + 0.4 * b(x, y))) }
  if (s.how === "burst") {
    // La bola se abre en gajos: cada uno es una lámina curva que sale por su lado
    const count = s.detail < 0.6 ? 6 : 11, dirs: Vec3[] = []
    while (dirs.length < count) { let best: Vec3 = [0, 0, 1], far = -1; for (let k = 0; k < 4; k++) { const z = 2 * dice() - 1, a = 2 * Math.PI * dice(), r = Math.sqrt(1 - z * z), p: Vec3 = [r * Math.cos(a), r * Math.sin(a), z], d = Math.min(9, ...dirs.map((q) => v3.dist(p, q))); if (d > far) (far = d), (best = p) } dirs.push(best) }
    const sheets = dirs.map((c, k) => {
      const [e, f] = frame(c), others = dirs.filter((_, j) => j !== k)
      /** Hasta dónde llega el gajo en cada rumbo: a medio camino de los de al lado, con las esquinas romas. */
      const reach = (a: number): number => { const u = v3.add(v3.scale(e, Math.cos(a)), v3.scale(f, Math.sin(a))); let s = 0; for (const q of others) { const g = Math.atan2(1 - v3.dot(c, q), v3.dot(u, q)); if (g > 0 && g < Math.PI) s += Math.exp(-9 * Math.min(g, 1.25)) } return Math.min(1.1, -Math.log(s + 1e-9) / 9) }
      const table = Array.from({ length: 128 }, (_, i) => reach((i / 128) * 2 * Math.PI)), edge = (a: number): number => { const u = ((a / (2 * Math.PI) + 2) % 1) * 128, i = Math.floor(u), w = u - i; return table[i % 128] * (1 - w) + table[(i + 1) % 128] * w }
      const open = table.reduce((n, r) => n + 1 - Math.cos(r), 0) / 256, fast = speed * (0.45 + 1.0 * dice()), narrow = 0.45 * dice() ** 1.3, own = 0.07 * fast * (1 - narrow) * Math.sqrt(2 * open), n1 = ripple(dice, 1.8), n2 = ripple(dice, 1.6), n3 = ripple(dice, 1.6), n4 = ripple(dice, 0.6)
      const lumps = lumpy(0.55)
      // Igual de gorda por todas partes, abra lo que abra
      const load = (x: number, y: number): number => { const e = 0.96 * edge(Math.atan2(y, x)), w = Math.max(1e-6, Math.hypot(x, y) * e); return (lumps(x, y) * e * e * Math.sin(w)) / w }
      return { open, sheet: { ...common, load, volume: 0, holes: 0, fingers: 0.4, jet: 0.12 * fast, round: true, place: (x: number, y: number) => {
        const r = Math.hypot(x, y), a = Math.atan2(y, x), w = r * edge(a) * 0.96, d = v3.add(v3.scale(c, Math.cos(w)), v3.scale(v3.add(v3.scale(e, Math.cos(a)), v3.scale(f, Math.sin(a))), Math.sin(w)))
        const go = v3.add(v3.scale(d, 1 - narrow), v3.scale(c, narrow)), v = v3.scale(go, fast * (1 + 0.22 * n1(x, y) + 0.035 * n4(x, y)))
        return { x: v3.scale(d, 0.32 * R), v: v3.add(v, v3.add(v3.scale(e, own * n2(x, y)), v3.scale(f, own * n3(x, y)))) }
      } } }
    })
    const all = sheets.reduce((n, { open }) => n + open, 0)
    return sheets.map(({ open, sheet }) => ({ ...sheet, volume: (V * open) / all, holes: Math.max(4, Math.round((36 * s.detail * open) / all)) }))
  }
  const c = s.dir, [e, f] = [s.side, v3.cross(c, s.side)], n1 = ripple(dice, 1.7), n2 = ripple(dice, 1.4), n3 = ripple(dice, 0.7), n4 = ripple(dice, 1.4), whole = Math.max(12, Math.round(38 * s.detail))
  const mix = (a: number, b: number, d: number): Vec3 => [0, 1, 2].map((k) => a * c[k] + b * e[k] + d * f[k]) as Vec3
  if (s.how === "crown") {
    // De una superficie: lo de fuera sube abriéndose; lo de dentro se queda extendiéndose abajo
    return [{ ...common, load: lumpy(0.35), volume: V, holes: whole, fingers: 0.75, place: (x, y) => {
      const r = Math.hypot(x, y), up = weaveLater().smooth(0.3, 1.05, r), a = r > 1e-6 ? [x / r, y / r] : [1, 0], go = speed * (0.36 * weaveLater().smooth(-0.3, 0.55, r) * Math.min(1, r / 0.3) + 0.2 * up * up) * (1 + 0.12 * n2(x, y)), rise = speed * up * (1 + 0.15 * n1(x, y) + 0.05 * n3(x, y))
      return { x: mix(0.18 * R * up, a[0] * r * 1.15 * R, a[1] * r * 1.15 * R), v: mix(rise, a[0] * go, a[1] * go) }
    } }]
  }
  if (s.how === "throw") {
    // Lo que sale de una copa: una lengua que se abre y se arquea, con la punta más deprisa que la cola; y dos chorros que se le adelantan
    const tongue = (V: number, fast: number, off: Vec3, wide: number, long: number, turn: number, holes: number): Sheet => {
      const a1 = ripple(dice, 1.7), a2 = ripple(dice, 1.4), a3 = ripple(dice, 0.7), co = Math.cos(turn), si = Math.sin(turn)
      return { ...common, load: lumpy(0.45), volume: V, holes, fingers: 0.6, place: (u, w) => {
        const x = u, y = w, arc = 0.5 * x, along = speed * fast * (1 + long * x + 0.1 * a1(x, y)), side = speed * wide * (y * (0.8 + 0.5 * x) + 0.18 * a2(x, y)), lift = speed * (0.16 * (x * x - 0.4) * 1.2 + 0.2 * y * y + 0.03 * a3(x, y) + 0.22 * x * y)
        const v = mix(along * Math.cos(arc * 0.6), side * co - lift * si, side * si + lift * co)
        return { x: v3.add(off, mix(0.95 * R * x, 0.95 * R * (y * co), 0.95 * R * (y * si))), v }
      } }
    }
    return [tongue(0.78 * V, 1, [0, 0, 0], 0.42, 0.42, 0, whole), tongue(0.14 * V, 1.35, mix(0.5 * R, 0.5 * R, 0.6 * R), 0.16, 0.4, 0.9, Math.max(6, Math.round(whole / 5))), tongue(0.08 * V, 0.72, mix(-0.4 * R, -0.5 * R, -0.7 * R), 0.2, 0.5, -0.7, Math.max(5, Math.round(whole / 6)))]
  }
  // Un tajo: la lámina sale por el plano del corte, sobre todo hacia donde va la hoja
  return [{ ...common, load: lumpy(0.4), volume: V, holes: whole, fingers: 0.75, place: (x, y) => {
    const r = Math.hypot(x, y), a = r > 1e-6 ? [x / r, y / r] : [1, 0], fan = 0.35 + 0.65 * ((1 + a[0]) / 2) ** 1.3, go = speed * r * fan * (1 + 0.16 * n1(x, y)) + speed * 0.12 * r
    const up = speed * (0.05 * n4(x, y) + 0.02 * n3(x, y)) * r
    return { x: v3.scale([0, 1, 2].map((k) => c[k] * x + f[k] * y) as Vec3, R), v: [0, 1, 2].map((k) => go * (c[k] * a[0] + f[k] * a[1]) + up * e[k] + speed * 0.1 * r * c[k]) as Vec3 }
  } }]
}

/** Las gotas menudas que saltan de los bordes: cuándo salen, de dónde y a qué velocidad. */
type Mist = { readonly born: number; readonly x: Vec3; readonly v: Vec3; readonly r: number }[]
/** La mitad de una bola partida: hacia qué lado del corte cae. */
type Half = { readonly up: 1 | -1; readonly volume: number }
/** El agua que aún no se ha abierto: una bola rizada que encierra las láminas y les va dejando su líquido. Mientras se solapan son una sola agua (`folds` en el trazador). */
type Core = { readonly volume: number; readonly v: Vec3; /** De cuándo a cuándo se va. */ readonly from: number; readonly to: number; /** Cada onda de su piel: hacia dónde, cuánto de deprisa, fase y alto. */ readonly waves: readonly (readonly [number, number, number, number, number, number])[] }
export type Plan = { readonly recipe: Splash; readonly webs: readonly Woven[]; readonly mist: Mist; readonly halves: readonly Half[]; readonly core: Core | null; readonly nv: number; readonly FO: Int32Array; readonly FV: Int32Array; readonly FR: Uint16Array; readonly FM: Uint16Array; /** Los vértices que lleva alguna cara, y las esquinas de cada una entre ellos. */ readonly vert: Uint32Array; readonly corner: Uint32Array; readonly triFace: Uint32Array; /** Cuándo se ve mejor y cuándo ha acabado de caer, en segundos de verdad. */ readonly best: number; readonly over: number }

/** Una bola de 42 puntos, y otra de más para lo grande. */
function ball(times: number): { P: number[]; F: number[] } {
  const g = (1 + Math.sqrt(5)) / 2, P = [-1, g, 0, 1, g, 0, -1, -g, 0, 1, -g, 0, 0, -1, g, 0, 1, g, 0, -1, -g, 0, 1, -g, g, 0, -1, g, 0, 1, -g, 0, -1, -g, 0, 1]
  let F = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1]
  for (let k = 0; k < times; k++) {
    const mids = new Map<string, number>(), mid = (a: number, b: number): number => { const key = a < b ? `${a},${b}` : `${b},${a}`; let m = mids.get(key); if (m === undefined) { m = P.length / 3; mids.set(key, m); for (let c = 0; c < 3; c++) P.push((P[a * 3 + c] + P[b * 3 + c]) / 2) } return m }, next: number[] = []
    for (let i = 0; i < F.length; i += 3) { const [a, b, c] = [F[i], F[i + 1], F[i + 2]], x = mid(a, b), y = mid(b, c), z = mid(c, a); next.push(a, x, z, b, y, x, c, z, y, x, y, z) }
    F = next
  }
  for (let i = 0; i < P.length; i += 3) { const l = Math.hypot(P[i], P[i + 1], P[i + 2]); P[i] /= l; P[i + 1] /= l; P[i + 2] /= l }
  return { P, F }
}
const DROP = ball(1), BODY = ball(4), WHOLE = ball(5)
/** Lo que le falta a la bola de caras planas para llenar la redonda. */
const full = ({ P, F }: { P: number[]; F: number[] }): number => { let v = 0; for (let f = 0; f < F.length; f += 3) v += weaveLater().wedge(P, F[f] * 3, F[f + 1] * 3, F[f + 2] * 3); return Math.cbrt((8 * Math.PI) / v) }
const DROP_FIT = full(DROP)
const MIST = 0.02, SHEET = 0.32
/** Lo que lleva la bola antes de abrirse; lo demás son las láminas que tiene dentro, listas para salir. */
const CORE = 0.8

const plans = new WeakMap<Splash, Plan>()
export function planOf(s: Splash): Plan {
  let plan = plans.get(s)
  if (plan) return plan
  const dice = chance(s.seed * 7919 + 13), all = s.volume * (1 - MIST), floor = s.floor === null ? undefined : { lands: (x: Vec3, v: Vec3): number => { const h = x[2] - s.floor!; return h <= 0 && v[2] <= 0 ? 0 : (v[2] + Math.sqrt(Math.max(0, v[2] * v[2] + 2 * G * h))) / G }, slide: (5 * s.radius) / s.speed, foot: Math.min(0.0022, 0.1 * s.radius) }
  const sheets = sheetsOf({ ...s, volume: s.halves ? SHEET * all : all }, dice).map((sheet) => ({ ...sheet, floor, place: (x: number, y: number) => { const p = sheet.place(x, y); return { x: p.x, v: v3.add(p.v, s.drift) } } }))
  const webs = sheets.map((sheet) => {
    for (let k = 0; k < 60; k++) { const made = weaveLater().weave(sheet, dice); if (made) return made }
    throw new Error("el reparto de los agujeros no casa")
  })
  const meet = webs.reduce((n, w) => n + w.meet * w.liquid, 0) / webs.reduce((n, w) => n + w.liquid, 0), halves: Half[] = s.halves ? [1, -1].map((up) => ({ up: up as 1 | -1, volume: ((1 - SHEET) * all) / 2 })) : []
  // Menudas: casi todas muy pequeñas, y salen del borde mientras la lámina se abre
  const drops = Math.round(240 * s.detail), sizes = Array.from({ length: drops }, () => 0.25 + 1.6 * dice() ** 3), unit = Math.cbrt((MIST * s.volume) / ((4 / 3) * Math.PI * sizes.reduce((n, r) => n + r ** 3, 0))), mist: Mist = sizes.map((r) => {
    const sheet = sheets[Math.floor(dice() ** 1.3 * sheets.length)], a = 2 * Math.PI * dice(), born = meet * (0.05 + 0.75 * dice()), { x, v } = sheet.place(Math.cos(a), Math.sin(a)), kick: Vec3 = [dice() - 0.5, dice() - 0.5, dice() - 0.5]
    return { born, x: v3.sub(v3.add(x, v3.scale(v, born)), [0, 0, 0]), v: v3.add(v3.add(s.drift, v3.scale(v3.sub(v, s.drift), 1 + 0.55 * dice() ** 2)), v3.scale(kick, 0.22 * s.speed)), r: r * unit }
  })
  const own = chance(s.seed * 104729 + 7), opens = s.how === "burst" || s.how === "throw", beat = s.radius / Math.max(0.05, s.speed), core: Core | null = opens ? {
    volume: CORE * all, v: s.how === "throw" ? v3.add(s.drift, v3.scale(s.dir, 0.85 * s.speed)) : s.drift, from: (s.how === "throw" ? 0 : 0.3) * beat, to: (s.how === "throw" ? 1.3 : 1.9) * beat,
    // Cortas y pequeñas las que deja la goma al retirarse; largas las que acaban abriéndola
    waves: Array.from({ length: 26 }, (_, k) => { const z = 2 * own() - 1, a = 2 * Math.PI * own(), r = Math.sqrt(1 - z * z), long = k < 8 ? 3 + 3 * own() : 9 + 11 * own(); return [r * Math.cos(a) * long, r * Math.sin(a) * long, z * long, (own() - 0.5) * 3, 6.28 * own(), k < 8 ? 0.02 : 0.045 / long] as const })
  } : null
  const parts = [...webs.map((w) => ({ nv: w.nv, F: w.FV as ArrayLike<number> })), ...halves.map(() => ({ nv: BODY.P.length / 3, F: BODY.F })), ...(core ? [{ nv: WHOLE.P.length / 3, F: WHOLE.F }] : []), ...mist.map(() => ({ nv: DROP.P.length / 3, F: DROP.F }))], nv = parts.reduce((n, p) => n + p.nv, 0), FV = new Int32Array(parts.reduce((n, p) => n + p.F.length, 0)), nf = FV.length / 3
  let v = 0, f = 0
  for (const p of parts) { for (let i = 0; i < p.F.length; i++) FV[f + i] = p.F[i] + v; v += p.nv; f += p.F.length }
  // Los que se quedaron debajo del pie de un dedo no los lleva nadie
  const place = new Int32Array(nv).fill(-1)
  for (const i of FV) place[i] = 0
  let used = 0
  for (let i = 0; i < nv; i++) if (!place[i]) place[i] = used++
  const vert = new Uint32Array(used)
  for (let i = 0; i < nv; i++) if (place[i] >= 0) vert[place[i]] = i
  const ground = groundOf(s)
  plan = { recipe: s, webs, mist, halves, core, nv, FV, FO: Int32Array.from({ length: nf + 1 }, (_, i) => i * 3), FR: new Uint16Array(nf).fill(1), FM: new Uint16Array(nf), vert, corner: Uint32Array.from(FV, (i) => place[i]), triFace: Uint32Array.from({ length: nf }, (_, i) => i), best: 0.8 * meet, over: s.floor === null ? 2.5 * meet : Math.max(meet, ...webs.map((w) => weaveLater().lastLanding(w, ground!)), ...webs.map((w) => falls(w, s.floor!))) + 0.08 }
  plans.set(s, plan)
  return plan
}
/** Cuándo ha llegado abajo lo último de una lámina, suelto o no. */
function falls(w: Woven, floor: number): number {
  let last = 0
  for (let k = 0; k < w.stations; k++) { const v = w.V0[k * 3 + 2], h = w.X0[k * 3 + 2] - floor; last = Math.max(last, (v + Math.sqrt(Math.max(0, v * v + 2 * G * h))) / G) }
  return last
}
/** El suelo, visto desde lo que cae con todo. */
const groundOf = (s: Splash): Ground | null => (s.floor === null ? null : (t) => s.floor! + 0.5 * G * t * t)

/** Los vértices en un instante: `t`, segundos de verdad desde que revienta. El centro de lo que revienta es [0, 0, 0]. En `skin`, hacia dónde mira cada uno de los que van en tela lisa, tanto más largo cuanto más lo es. */
export function shapeAt(plan: Plan, t: number, skin: Float32Array | null = null): Float64Array {
  const s = plan.recipe, P = new Float64Array(plan.nv * 3), fall = -0.5 * G * t * t, ground = groundOf(s)
  // Las menudas que aún no han salido son todavía de la lámina
  const out = plan.mist.map((d) => (d.born < t ? weaveLater().smooth(0, 1, (t - d.born) / (0.15 * d.born + 1e-3)) : 0)), kept = plan.mist.reduce((n, d, i) => n + (4 / 3) * Math.PI * d.r ** 3 * (1 - out[i]), 0) / plan.webs.reduce((n, w) => n + w.liquid, 0)
  let from = 0
  const still = plan.core ? 1 - weaveLater().smooth(plan.core.from, plan.core.to, t) : 0, left = 1 + kept - (plan.core ? (still * plan.core.volume) / plan.webs.reduce((n, w) => n + w.liquid, 0) : 0)
  for (const w of plan.webs) { weaveLater().woven(w, t, P, from, w.liquid * left, ground, skin); from += w.nv }
  for (const h of plan.halves) { halfAt(s, h, t, P, from); from += BODY.P.length / 3 }
  if (plan.core) { coreAt(s, plan.core, still, t, P, from); from += WHOLE.P.length / 3 }
  plan.mist.forEach((d, i) => {
    const r = Math.max(1e-6, d.r * Math.cbrt(out[i])) * DROP_FIT, age = Math.max(0, t - d.born), z0 = ground ? ground(t) : -Infinity, low = ground ? hits(d, ground) : Infinity, on = t > low, x = v3.add(d.x, v3.scale(d.v, on ? low - d.born : age)), h = on ? 0.3 : 1, wide = 1 / Math.sqrt(h)
    for (let k = 0; k < DROP.P.length; k += 3) { const o = from * 3 + k; P[o] = x[0] + DROP.P[k] * r * wide; P[o + 1] = x[1] + DROP.P[k + 1] * r * wide; P[o + 2] = on ? z0 + (DROP.P[k + 2] + 1) * r * h : x[2] + DROP.P[k + 2] * r }
    from += DROP.P.length / 3
  })
  for (let o = 2; o < P.length; o += 3) P[o] += fall
  return P
}
/** Cuándo llega una gota menuda al suelo. */
const hit = new WeakMap<object, number>()
function hits(d: Mist[number], ground: Ground): number {
  let t = hit.get(d)
  if (t === undefined) { let a = d.born, b = d.born + 4; const over = (t: number): number => d.x[2] + d.v[2] * (t - d.born) - ground(t); if (over(b) > 0) t = Infinity; else { for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m } t = b } hit.set(d, t) }
  return t
}
/** Media bola recién cortada, que se va recogiendo en una entera y tiembla. La lámina que sale del corte la aparta. */
function halfAt(s: Splash, h: Half, t: number, P: Float64Array, from: number): void {
  const R = Math.cbrt((3 * h.volume * 2) / (4 * Math.PI)), r = Math.cbrt((3 * h.volume) / (4 * Math.PI)), beat = Math.sqrt((8 * s.pull) / r ** 3), mid = (3 / 8) * R, n = v3.scale(s.side, h.up), gather = 1 - Math.exp(-0.16 * beat * t) * Math.cos(beat * t), a = v3.norm(v3.cross(n, s.dir)), b = v3.cross(n, a)
  const gone = v3.add(v3.add(v3.scale(n, mid + 0.1 * R + 0.075 * s.speed * t), v3.scale(s.dir, 0.05 * s.speed * t)), v3.scale(s.drift, t)), own = new Float64Array(BODY.P.length)
  for (let k = 0; k < own.length; k += 3) {
    const x = BODY.P[k], y = BODY.P[k + 1], z = BODY.P[k + 2], flat = z < 0 ? -mid / z : Infinity, B = z * mid, round = -B + Math.sqrt(B * B + R * R - mid * mid), l = (flat ** -14 + round ** -14) ** (-1 / 14), d = l + weaveLater().clamp(gather, 0, 1.45) * (r - l)
    for (let c = 0; c < 3; c++) own[k + c] = d * (x * a[c] + y * b[c] + z * n[c])
  }
  let v = 0
  for (let f = 0; f < BODY.F.length; f += 3) v += weaveLater().wedge(own, BODY.F[f] * 3, BODY.F[f + 1] * 3, BODY.F[f + 2] * 3)
  const fit = Math.cbrt((6 * h.volume) / Math.abs(v)), z0 = groundOf(s)?.(t) ?? -Infinity
  // En el suelo se aplasta y se queda, con el mismo líquido
  let low = Infinity
  for (let k = 2; k < own.length; k += 3) low = Math.min(low, own[k] * fit)
  const deep = z0 - gone[2] - low, flat = deep > 0 ? Math.max(0.35, 1 - deep / (3 * r)) : 1, wide = 1 / Math.sqrt(flat)
  for (let k = 0; k < own.length; k += 3) { const o = from * 3 + k; P[o] = gone[0] + own[k] * fit * wide; P[o + 1] = gone[1] + own[k + 1] * fit * wide; P[o + 2] = deep > 0 ? z0 + (own[k + 2] * fit - low) * flat : gone[2] + own[k + 2] * fit }
}
/** La bola que aún no se ha abierto, con lo que le queda (`still`, de 1 a 0). */
function coreAt(s: Splash, c: Core, still: number, t: number, P: Float64Array, from: number): void {
  const r = Math.cbrt((3 * c.volume * Math.max(1e-9, still)) / (4 * Math.PI)), own = new Float64Array(WHOLE.P.length), x = v3.scale(c.v, t), z0 = groundOf(s)?.(t) ?? -Infinity, go = t / c.to
  // Las ondas crecen según se abre, y a la vez se le echa encima lo que tarda la goma en irse
  const wild = weaveLater().smooth(0, 0.12, go) * (1 + 1.4 * go)
  let v = 0
  for (let k = 0; k < own.length; k += 3) {
    const a = WHOLE.P[k], b = WHOLE.P[k + 1], d = WHOLE.P[k + 2]
    let h = 0
    for (const w of c.waves) h += w[5] * Math.sin(w[0] * a + w[1] * b + w[2] * d + w[3] * go * 2 + w[4])
    const l = Math.max(0.3, 1 + wild * h)
    own[k] = a * l; own[k + 1] = b * l; own[k + 2] = d * l
  }
  for (let f = 0; f < WHOLE.F.length; f += 3) v += weaveLater().wedge(own, WHOLE.F[f] * 3, WHOLE.F[f + 1] * 3, WHOLE.F[f + 2] * 3)
  const fit = r * Math.cbrt((8 * Math.PI) / v)
  for (let k = 0; k < own.length; k += 3) { const o = from * 3 + k; P[o] = x[0] + own[k] * fit; P[o + 1] = x[1] + own[k + 1] * fit; P[o + 2] = Math.max(z0, x[2] + own[k + 2] * fit) }
}
export function meshAt(plan: Plan, t: number): PolyMesh {
  const skin = new Float32Array(plan.nv * 3), mesh = new PolyMesh(shapeAt(plan, t, skin), plan.FO, plan.FV, plan.FR, plan.FM, REGIONS)
  adoptTriangles(mesh, 180, smoothed(plan, mesh.P, skin))
  return mesh
}
const REGIONS = ["", "surface"]
/** Sus triángulos, con la media de las caras de alrededor en cada vértice. Son siempre los mismos: solo hay que ver dónde están. */
function smoothed(plan: Plan, P: Float64Array, skin: Float32Array): TriBuffers {
  const { FV, corner, vert, nv } = plan, S = new Float64Array(nv * 3), Q = new Float32Array(vert.length * 3), N = new Float32Array(vert.length * 3)
  for (let f = 0; f < FV.length; f += 3) {
    const a = FV[f] * 3, b = FV[f + 1] * 3, c = FV[f + 2] * 3, x = P[a], y = P[a + 1], z = P[a + 2], ux = P[b] - x, uy = P[b + 1] - y, uz = P[b + 2] - z, vx = P[c] - x, vy = P[c + 1] - y, vz = P[c + 2] - z, nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    S[a] += nx; S[a + 1] += ny; S[a + 2] += nz; S[b] += nx; S[b + 1] += ny; S[b + 2] += nz; S[c] += nx; S[c + 1] += ny; S[c + 2] += nz
  }
  for (let u = 0; u < vert.length; u++) {
    const v = vert[u] * 3, o = u * 3, l = Math.sqrt(S[v] * S[v] + S[v + 1] * S[v + 1] + S[v + 2] * S[v + 2])
    Q[o] = P[v]; Q[o + 1] = P[v + 1]; Q[o + 2] = P[v + 2]
    const x = skin[v], y = skin[v + 1], z = skin[v + 2]
    // Si la lámina está ahí del revés, plegada, valen las caras
    if (l > 1e-30 && S[v] * x + S[v + 1] * y + S[v + 2] * z > 0.5 * l * Math.sqrt(x * x + y * y + z * z)) {
      const e = (1 - Math.sqrt(x * x + y * y + z * z)) / l, a = S[v] * e + x, b = S[v + 1] * e + y, c = S[v + 2] * e + z, j = 1 / Math.max(1e-9, Math.sqrt(a * a + b * b + c * c))
      N[o] = a * j; N[o + 1] = b * j; N[o + 2] = c * j
    }
    else if (l > 1e-30) (N[o] = S[v] / l), (N[o + 1] = S[v + 1] / l), (N[o + 2] = S[v + 2] / l)
    else N[o + 2] = 1
  }
  return new TriBuffers(corner, vert, Q, N, plan.triFace, plan.FM)
}
