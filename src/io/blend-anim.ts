// Lo que se mueve en un .blend: sus curvas (con sus mandos, sus rebotes y sus bucles), las tiras montadas unas detrás de otras, y lo que sigue o mira a otra cosa.
// Aquí se sabe dónde está cada objeto y cada hueso en cualquier fotograma, y de ahí salen las claves de Kulture.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Quat, qmul, qnorm, qrot } from "../rig/rig.ts"
import type { Arms, Take, Track } from "../core/motion.ts"
import type { Pace } from "../core/pace.ts"
import { type Track as Line, thin } from "./glb-time.ts"
import type { Thing } from "./blend-read.ts"

type Knot = { x: number; y: number; from: readonly [number, number]; to: readonly [number, number]; how: number; ease: number; back: number; wide: number; period: number }
type Curve = { knots: Knot[]; line: boolean; mods: Thing[] }
/** Una acción puesta en su rato: qué fotograma suyo toca (o ninguno) y cuánto manda. */
type Layer = { curves: Map<string, Curve>; mode: number; at: (f: number) => readonly [frame: number, weight: number] | null; ends: readonly [number, number]; /** La acción tal cual, sin montar. */ bare?: true }

const vec3 = (v: readonly number[]): Vec3 => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0]
const mat4 = (v: readonly number[]): Mat4 => (v.length === 16 && v.some((x) => x !== 0) ? (v as unknown as Mat4) : m4.identity())
const TURN = 180 / Math.PI

// ------------------------------------------------------------------ una curva

/** Cómo se va de una clave a otra, por los nombres del menú de Blender: de 3 (coger impulso) a 12 (seno). `ease`: al salir, al llegar o a los dos lados. */
function eased(k: Knot, t: number, change: number, long: number): number {
  const side = k.ease || (k.how === 3 || k.how === 4 || k.how === 7 ? 2 : 1), u = t / long
  if (k.how === 7) {
    // Elástico, con su amplitud y su periodo
    const both = side === 3, w = both ? 2 * u : u
    if (w === 0) return 0
    if (w === (both ? 2 : 1)) return change
    let x = side === 2 ? -w : w - 1, period = k.period || long * (both ? 0.45 : 0.3), wide = k.wide, f = 1, s: number
    if (!wide || wide < Math.abs(change)) {
      s = period / 4
      if (change) { const l = Math.abs(s), g = Math.abs(x * long); f = wide ? wide / Math.abs(change) : 0; if (g < l) f = (f * g) / l + 1 - g / l }
      wide = change
    } else s = (period / (2 * Math.PI)) * Math.asin(change / wide)
    const swing = (v: number): number => wide * 2 ** (10 * v) * Math.sin(((v * long - s) * 2 * Math.PI) / period)
    if (side === 1) return -f * swing(x)
    if (side === 2) return f * swing(x) + change
    if (x < 0) return -0.5 * f * swing(x)
    x = -x
    return 0.5 * f * swing(x) + change
  }
  const low = 2 ** -10, bounce = (x: number): number => (x < 1 / 2.75 ? 7.5625 * x * x : x < 2 / 2.75 ? 7.5625 * (x - 1.5 / 2.75) ** 2 + 0.75 : x < 2.5 / 2.75 ? 7.5625 * (x - 2.25 / 2.75) ** 2 + 0.9375 : 7.5625 * (x - 2.625 / 2.75) ** 2 + 0.984375)
  const into = (x: number, back = k.back): number => {
    switch (k.how) {
      case 3: return x * x * ((back + 1) * x - back)
      case 4: return 1 - bounce(1 - x)
      case 5: return 1 - Math.sqrt(Math.max(0, 1 - x * x))
      case 6: return x ** 3
      case 8: return x <= 0 ? 0 : (2 ** (10 * (x - 1)) - low) / (1 - low)
      case 9: return x * x
      case 10: return x ** 4
      case 11: return x ** 5
      default: return 1 - Math.cos((x * Math.PI) / 2)
    }
  }
  return change * (side === 1 ? into(u) : side === 2 ? 1 - into(1 - u) : u < 0.5 ? into(2 * u, 1.525 * k.back) / 2 : 1 - into(2 - 2 * u, 1.525 * k.back) / 2)
}
/** La curva de Bézier entre dos claves, en el instante x. Los mandos no pueden pasar de la clave de al lado: sería volver atrás en el tiempo. */
function bend(a: Knot, b: Knot, x: number): number {
  const h = b.x - a.x, held = (k: Knot, [px, py]: readonly [number, number]): [number, number] => { const dx = px - k.x, dy = py - k.y, r = Math.max(1, Math.abs(dx) / h); return [k.x + dx / r, k.y + dy / r] }, [x1, y1] = held(a, a.to), [x2, y2] = held(b, b.from)
  let lo = 0, hi = 1
  for (let i = 0; i < 48; i++) { const t = (lo + hi) / 2, u = 1 - t; if (u * u * u * a.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * b.x < x) lo = t; else hi = t }
  const t = (lo + hi) / 2, u = 1 - t
  return u * u * u * a.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * b.y
}
/** Un ruido suave que va de −0,5 a 0,5, siempre el mismo. */
const wander = (x: number, seed: number): number => { const at = (i: number): number => { const s = Math.sin((i + seed * 57.31) * 127.1) * 43758.5453; return s - Math.floor(s) - 0.5 }, i = Math.floor(x), u = x - i, s = u * u * (3 - 2 * u); return at(i) + (at(i + 1) - at(i)) * s }

function curveOf(fc: Thing): Curve | null {
  const n = fc.num("totvert"), loose = !fc.address("bezt")
  if (fc.num("flag") & 16) return null
  const knots: Knot[] = loose
    ? fc.row("fpt", n).map((p) => { const [x, y] = p.nums("vec"); return { x, y, from: [x, y], to: [x, y], how: 1, ease: 0, back: 0, wide: 0, period: 0 } })
    : fc.row("bezt", n).map((b) => { const v = b.nums("vec"); return { x: v[3], y: v[4], from: [v[0], v[1]], to: [v[6], v[7]], how: b.num("ipo"), ease: b.num("easing"), back: b.num("back"), wide: b.num("amplitude"), period: b.num("period") } })
  const mods = fc.list("modifiers").filter((m) => !(m.num("flag") & 9))
  return knots.length || mods.length ? { knots, line: fc.num("extend") === 1, mods } : null
}
function plainAt({ knots, line }: Curve, x: number): number {
  const n = knots.length
  if (!n) return 0
  const first = knots[0], last = knots[n - 1]
  if (x <= first.x || x >= last.x) {
    const k = x <= first.x ? first : last, near = x <= first.x ? knots[1] : knots[n - 2]
    if (!line || k.how === 0 || !near || x === k.x) return k.y
    const h = k.how === 1 ? [near.x, near.y] : k === first ? k.from : k.to, dx = k.x - h[0]
    return dx ? k.y - ((k.y - h[1]) / dx) * (k.x - x) : k.y
  }
  let lo = 0, hi = n - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (knots[m].x <= x) lo = m; else hi = m }
  const a = knots[lo], b = knots[hi], long = b.x - a.x
  return x === a.x || a.how === 0 || long <= 0 ? a.y : a.how === 1 ? a.y + ((b.y - a.y) * (x - a.x)) / long : a.how === 2 ? bend(a, b, x) : a.y + eased(a, x - a.x, b.y - a.y, long)
}
function curveAt(c: Curve, frame: number): number {
  let x = frame, more = 0
  const within = (m: Thing): boolean => !(m.num("flag") & 16) || (frame >= m.num("sfra") && frame <= m.num("efra"))
  for (const m of [...c.mods].reverse()) {
    const d = m.to("data"), type = m.num("type")
    if (!d || !within(m)) continue
    if (type === 4 && c.knots.length > 1) {
      const a = c.knots[0], b = c.knots.at(-1)!, before = x < a.x, side = before ? -1 : x > b.x ? 1 : 0, mode = side ? d.num(before ? "before_mode" : "after_mode") : 0, most = d.num(before ? "before_cycles" : "after_cycles"), long = b.x - a.x
      if (!mode || long <= 0) continue
      const from = before ? a.x : b.x, turns = Math.abs(x - from) / long
      if (most && turns > most) { x = mode === 3 && most % 2 ? (before ? b.x : a.x) : from; if (mode === 2) more = side * most * (b.y - a.y); continue }
      if (mode === 2) more = (before ? Math.floor((x - from) / long) : Math.ceil((x - from) / long)) * (b.y - a.y)
      const rest = (x - from) % long
      if (rest === 0) x = mode === 3 && Math.floor(turns) % 2 ? (before ? b.x : a.x) : from
      else if (mode === 3 && (Math.floor(turns) + 1) % 2) x = from - rest
      else x = a.x + rest
      if (x < a.x) x += long
    } else if (type === 9) { const s = d.num("step_size", 2), o = d.num("offset"), f = d.num("flag"); if (s > 0 && !(f & 1 && frame < d.num("start_frame")) && !(f & 2 && frame > d.num("end_frame"))) x = Math.trunc((x - o) / s) * s + o } else if (type === 8) { const r = d.nums("rect"), box = r.length ? r : (["xmin", "xmax", "ymin", "ymax"].map((k) => d.sub("rect")?.num(k) ?? 0)), f = d.num("flag"); if (f & 1) x = Math.max(x, box[0]); if (f & 2) x = Math.min(x, box[1]) }
  }
  let y = plainAt(c, x) + more
  for (const m of c.mods) {
    const d = m.to("data"), type = m.num("type"), was = y
    if (!d || !within(m)) continue
    if (type === 1) { const k = d.floats(d.address("coefficients"), d.num("arraysize")) ?? [], v = d.num("mode") === 0 ? [...k].reduce((s, q, i) => s + q * x ** i, 0) : Array.from({ length: k.length >> 1 }, (_, i) => k[2 * i] * x + k[2 * i + 1]).reduce((a, b) => a * b, 1); y = d.num("flag") & 1 ? y + v : v } else if (type === 2) { const a = d.num("phase_multiplier", 1) * x + d.num("phase_offset"), kind = d.num("type"), v = d.num("amplitude", 1) * (kind === 0 ? Math.sin(a) : kind === 1 ? Math.cos(a) : kind === 2 ? Math.tan(a) : kind === 3 ? Math.sqrt(Math.max(0, a)) : kind === 4 ? Math.log(Math.max(1e-9, a)) : Math.abs(a) < 1e-6 ? 1 : Math.sin(Math.PI * a) / (Math.PI * a)) + d.num("value_offset"); y = d.num("flag") & 1 ? y + v : v } else if (type === 5) {
      let v = 0, s = 1, all = 0, w = (x - d.num("offset")) / (d.num("size", 1) || 1)
      for (let i = 0; i <= Math.min(8, d.num("depth")); i++) { v += s * wander(w, d.num("phase") + i * 7); all += s; s *= d.num("roughness", 0.5) || 0.5; w *= d.num("lacunarity", 2) || 2 }
      const n = v / all, k = d.num("strength", 1), how = d.num("modification")
      y = how === 1 ? y + (n + 0.5) * k : how === 2 ? y - (n + 0.5) * k : how === 3 ? y * (n + 0.5) * k : y + n * k
    } else if (type === 8) { const s = d.sub("rect"), f = d.num("flag"); if (s && f & 4) y = Math.max(y, s.num("ymin")); if (s && f & 8) y = Math.min(y, s.num("ymax")) }
    if (m.num("flag") & 32) y = was + (y - was) * m.num("influence", 1)
  }
  return y
}

// ------------------------------------------------------------------ una acción

/** Las curvas de una acción, por lo que mueven: «location[2]». Desde la 4.4 van en capas, y cada quien usa las de su ranura. */
function curvesIn(action: Thing | null, slot: number, bones = false): Map<string, Curve> {
  const out = new Map<string, Curve>(), take = (l: Thing[]): void => { for (const fc of l) { const c = curveOf(fc); if (c) out.set(`${fc.told("rna_path")}[${fc.num("array_index")}]`, c) } }
  if (!action) return out
  const datas = action.each("strip_keyframe_data_array", action.num("strip_keyframe_data_array_num"))
  for (const layer of action.each("layer_array", action.num("layer_array_num"))) for (const strip of layer.each("strip_array", layer.num("strip_array_num"))) {
    const bags = datas[strip.num("data_index")]?.each("channelbag_array", datas[strip.num("data_index")].num("channelbag_array_num")) ?? []
    for (const bag of bags) { const l = bag.each("fcurve_array", bag.num("fcurve_array_num")); if (bones ? l.some((x) => x.told("rna_path").startsWith("pose.bones")) : bag.num("slot_handle") === slot || bags.length === 1) { take(l); break } }
  }
  if (!out.size) take(action.list("curves"))
  return out
}
const spanOf = (curves: Map<string, Curve>): [number, number] => { let lo = Infinity, hi = -Infinity; for (const { knots } of curves.values()) if (knots.length) (lo = Math.min(lo, knots[0].x)), (hi = Math.max(hi, knots.at(-1)!.x)); return lo <= hi ? [lo, hi] : [0, 0] }
/** Lo que suena de lo suyo, de abajo arriba: las tiras y, encima, la acción que tiene puesta. */
function layersOf(adt: Thing | null): Layer[] {
  if (!adt) return []
  const out: Layer[] = [], flag = adt.num("flag"), tracks = flag & 2 ? [] : adt.list("nla_tracks"), solo = flag & 1
  for (const t of tracks) {
    if (solo ? !(t.num("flag") & 8) : t.num("flag") & 4) continue
    const strips = t.list("strips").filter((s) => !(s.num("flag") & 4096))
    strips.forEach((s, i) => {
      const curves = curvesIn(s.to("act"), s.num("action_slot_handle")), a = s.num("start"), b = s.num("end"), A = s.num("actstart"), B = s.num("actend"), k = s.num("scale", 1) || 1, long = Math.max(1e-6, B - A), hold = s.num("extendmode"), next = strips[i + 1]?.num("start") ?? Infinity, power = s.num("flag") & 32 ? s.num("influence", 1) : 1
      if (!curves.size) return
      out.push({
        curves, mode: s.num("blendmode"), ends: [a, b],
        at(f) {
          if (f < a && !(hold === 0 && i === 0)) return null
          if (f > b && (hold === 2 || f >= next)) return null
          const x = Math.min(b, Math.max(a, f)), gone = (x - a) / k, turn = gone % long, own = x === b && Math.abs(turn) < 1e-4 && gone > 0 ? long : turn, w = Math.min(1, s.num("blendin") > 0 ? (x - a) / s.num("blendin") : 1, s.num("blendout") > 0 ? (b - x) / s.num("blendout") : 1)
          return [s.num("flag") & 2048 ? B - own : A + own, power * w]
        },
      })
    })
  }
  const curves = curvesIn(adt.to("action"), adt.num("slot_handle"))
  if (curves.size) out.push({ curves, mode: tracks.length ? adt.num("act_blendmode") : 0, ends: spanOf(curves), at: (f) => [f, tracks.length ? adt.num("act_influence", 1) : 1], ...(tracks.length ? {} : { bare: true as const }) })
  return out
}

// ------------------------------------------------------------------ dónde está cada cosa

const euler = (r: readonly number[], order: number): Quat => {
  // 1 XYZ … 6 ZYX: el orden en que se dan los giros
  const q = (axis: number, a: number): Quat => { const o: Quat = [0, 0, 0, Math.cos(a / 2)]; (o as number[])[axis] = Math.sin(a / 2); return o }, way = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]][Math.max(1, order) - 1] ?? [0, 1, 2]
  return way.reduce<Quat>((all, axis) => qmul(q(axis, r[axis] ?? 0), all), [0, 0, 0, 1])
}
/** Una matriz con su sitio, su giro y su tamaño. */
export function placed(t: readonly number[], [x, y, z, w]: Quat, s: readonly number[]): Mat4 {
  const R = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]
  return [R[0] * s[0], R[1] * s[0], R[2] * s[0], 0, R[3] * s[1], R[4] * s[1], R[5] * s[1], 0, R[6] * s[2], R[7] * s[2], R[8] * s[2], 0, t[0], t[1], t[2], 1] as unknown as Mat4
}
const column = (m: Mat4, i: number): Vec3 => [m[4 * i], m[4 * i + 1], m[4 * i + 2]]
const sizes = (m: Mat4): Vec3 => { const s: Vec3 = [v3.len(column(m, 0)), v3.len(column(m, 1)), v3.len(column(m, 2))]; return m4.det3(m) < 0 ? [-s[0], s[1], s[2]] : s }
const built = (c: readonly Vec3[], s: Vec3, t: Vec3): Mat4 => [...v3.scale(c[0], s[0]), 0, ...v3.scale(c[1], s[1]), 0, ...v3.scale(c[2], s[2]), 0, ...t, 1] as unknown as Mat4
/** El giro de una matriz, sin su tamaño. */
export function turnOf(m: Mat4): Quat {
  const s = sizes(m), [a, b, c] = [0, 1, 2].map((i) => v3.scale(column(m, i), 1 / (s[i] || 1))), tr = a[0] + b[1] + c[2]
  if (tr > 0) { const k = 2 * Math.sqrt(tr + 1); return qnorm([(b[2] - c[1]) / k, (c[0] - a[2]) / k, (a[1] - b[0]) / k, k / 4]) }
  if (a[0] > b[1] && a[0] > c[2]) { const k = 2 * Math.sqrt(1 + a[0] - b[1] - c[2]); return qnorm([k / 4, (b[0] + a[1]) / k, (c[0] + a[2]) / k, (b[2] - c[1]) / k]) }
  if (b[1] > c[2]) { const k = 2 * Math.sqrt(1 + b[1] - a[0] - c[2]); return qnorm([(b[0] + a[1]) / k, k / 4, (c[1] + b[2]) / k, (c[0] - a[2]) / k]) }
  const k = 2 * Math.sqrt(1 + c[2] - a[0] - b[1])
  return qnorm([(c[0] + a[2]) / k, (c[1] + b[2]) / k, k / 4, (a[1] - b[0]) / k])
}
/** El giro más corto que lleva una dirección a otra. */
const swing = (a: Vec3, b: Vec3): Quat => { const d = v3.dot(a, b); if (d < -0.999999) { const o = v3.norm(v3.cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); return [o[0], o[1], o[2], 0] } const c = v3.cross(a, b); return qnorm([c[0], c[1], c[2], 1 + d]) }

const OFF = 4 | 512
/** Las reglas de Blender que se saben hacer: colgar de otro, mirarlo, copiarle el sitio, el giro, el tamaño o todo. */
const KNOWN = new Set([1, 2, 8, 9, 10, 19, 21])

/** Todo lo que se mueve en un archivo. */
export class Moves {
  readonly fps: number
  readonly first: number
  readonly last: number
  private readonly layers = new Map<number, Layer[]>()
  private readonly worlds = new Map<string, Mat4 | null>()
  private readonly poses = new Map<string, Map<string, Mat4>>()
  readonly notes: Set<string>
  constructor(scene: Thing | null | undefined, notes: Set<string>) {
    const r = scene?.sub("r")
    this.fps = (r?.num("frs_sec", 24) || 24) / (r?.num("frs_sec_base", 1) || 1)
    this.first = r?.num("sfra", 1) ?? 1
    this.last = Math.max(this.first, r?.num("efra", 250) ?? 250)
    this.notes = notes
  }
  layersFor(owner: Thing | null): Layer[] { if (!owner) return []; let l = this.layers.get(owner.at); if (!l) { const adt = owner.to("adt"); this.layers.set(owner.at, (l = layersOf(adt))); if (adt?.list("drivers").length) this.notes.add(`hay valores de "${owner.sub("id")?.text("name").slice(2)}" que los calcula un driver de Blender: se quedan como estaban; aquí eso es anim.drive`) } return l }
  /** Lo que vale algo en un fotograma. Sin fotograma, lo que hay guardado. */
  value(owner: Thing | null, path: string, i: number, base: number, f: number | null): number {
    if (f === null || !owner) return base
    let v = base
    for (const l of this.layersFor(owner)) {
      const c = l.curves.get(`${path}[${i}]`), at = c && l.at(f)
      if (!c || !at) continue
      const y = curveAt(c, at[0]), w = at[1]
      v = l.mode === 1 ? v + w * y : l.mode === 2 ? v - w * y : l.mode === 3 ? v * (1 - w + w * y) : v + (y - v) * w
    }
    return v
  }
  moves(owner: Thing | null, path: RegExp): boolean { return this.layersFor(owner).some((l) => [...l.curves.keys()].some((k) => path.test(k))) }
  /** Un sitio, un giro y un tamaño, de los que lleva un objeto o un hueso. */
  private trs(owner: Thing, own: Thing, path: string, names: { loc: string; eul: string; size: string }, f: number | null): Mat4 {
    const read = (name: string, to: string, or = 0): number[] => own.nums(name).map((v, i) => this.value(owner, path + to, i, v || or, f)), mode = own.num("rotmode"), t = read(names.loc, "location"), s = read(names.size, "scale")
    let q: Quat
    if (mode > 0) q = euler(read(names.eul, "rotation_euler"), mode)
    else if (mode === 0) { const v = read("quat", "rotation_quaternion"), l = Math.hypot(...v); q = l ? [v[1] / l, v[2] / l, v[3] / l, v[0] / l] : [0, 0, 0, 1] }
    else { const a = this.value(owner, `${path}rotation_axis_angle`, 0, own.num("rotAngle"), f), ax = own.nums("rotAxis").map((v, i) => this.value(owner, `${path}rotation_axis_angle`, i + 1, v, f)), l = Math.hypot(...ax) || 1; q = [(ax[0] / l) * Math.sin(a / 2), (ax[1] / l) * Math.sin(a / 2), (ax[2] / l) * Math.sin(a / 2), Math.cos(a / 2)] }
    return placed(t, q, s)
  }
  /** Un objeto respecto a lo que lo lleva, sin lo que se guarda de cuando se colgó. */
  local(ob: Thing, f: number | null): Mat4 {
    const m = this.trs(ob, ob, "", { loc: "loc", eul: "rot", size: "size" }, f), d = ob.nums("dloc").map((v, i) => this.value(ob, "delta_location", i, v, f)), k = ob.nums("dscale")
    return [m[0] * (k[0] || 1), m[1] * (k[0] || 1), m[2] * (k[0] || 1), 0, m[4] * (k[1] || 1), m[5] * (k[1] || 1), m[6] * (k[1] || 1), 0, m[8] * (k[2] || 1), m[9] * (k[2] || 1), m[10] * (k[2] || 1), 0, m[12] + (d[0] ?? 0), m[13] + (d[1] ?? 0), m[14] + (d[2] ?? 0), 1] as unknown as Mat4
  }
  /** Lo que lo lleva: otro objeto, o uno de sus huesos (por la punta). `rest`: con el esqueleto en reposo. */
  carrier(ob: Thing, f: number | null, rest = false): Mat4 {
    const up = ob.to("parent")
    if (!up) return m4.identity()
    const inv = mat4(ob.nums("parentinv")), world = this.world(up, f)
    if (ob.num("partype") !== 7) return m4.mul(world, inv)
    const name = ob.text("parsubstr"), bone = bonesOf(up.to("data")).get(name), arm = bone && mat4(bone.nums("arm_mat")), long = bone ? v3.dist(vec3(bone.nums("arm_head")), vec3(bone.nums("arm_tail"))) : 0
    return arm ? m4.mul(m4.mul(m4.mul(world, rest ? arm : this.pose(up, f).get(name) ?? arm), m4.translation([0, long, 0])), inv) : m4.mul(world, inv)
  }
  world(ob: Thing, f: number | null): Mat4 {
    const key = `${ob.at}@${f}`, had = this.worlds.get(key)
    if (had !== undefined) return had ?? this.local(ob, f)
    this.worlds.set(key, null)
    let m = m4.mul(this.carrier(ob, f), this.local(ob, f))
    for (const c of ob.list("constraints")) m = this.ruled(c, m, ob, "", f, named(ob))
    this.worlds.set(key, m)
    return m
  }
  /** Lo que hace con un sitio una de sus reglas. */
  private ruled(c: Thing, m: Mat4, owner: Thing, path: string, f: number | null, who: string): Mat4 {
    const type = c.num("type"), d = c.to("data"), name = c.text("name"), tar = d?.to("tar"), power = this.value(owner, `${path}constraints["${name}"].influence`, 0, c.num("enforce", 1), f)
    if (c.num("flag") & OFF || !d || !(power > 0)) return m
    if (!KNOWN.has(type) || !tar || [c.num("ownspace"), c.num("tarspace")].some((s) => s !== 0 && s !== 2)) { if (type !== 3 || !path) this.notes.add(`"${who}" lleva una restricción de Blender que aquí no se sabe seguir ("${name}"): va como si no la tuviera`); return m }
    const sub = d.text("subtarget"), T = sub && tar.num("type") === 25 ? m4.mul(this.world(tar, f), this.pose(tar, f).get(sub) ?? m4.identity()) : this.world(tar, f), s = sizes(m), at: Vec3 = [m[12], m[13], m[14]], to: Vec3 = [T[12], T[13], T[14]], flag = d.num("flag")
    let out = m
    if (type === 1) out = m4.mul(m4.mul(T, mat4(d.nums("invmat"))), m)
    else if (type === 9) out = [...m.slice(0, 12), ...at.map((v, i) => (flag & (1 << i) ? (flag & (16 << i) ? -to[i] : to[i]) + (flag & 128 ? v : 0) : v)), 1] as unknown as Mat4
    else if (type === 8) { if ((flag & 7) === 7) out = placed(at, flag & 128 || d.num("mix_mode") ? qmul(turnOf(T), turnOf(m)) : turnOf(T), s); else { const a = m4.toEuler(m), b = m4.toEuler(T); out = m4.mul(m4.mul(m4.translation(at), m4.rotationEuler(a.map((v, i) => (flag & (1 << i) ? (flag & (16 << i) ? -b[i] : b[i]) : v)) as Vec3)), m4.scaling(s)) } }
    else if (type === 10) { const k = sizes(T); out = built([0, 1, 2].map((i) => v3.scale(column(m, i), 1 / (s[i] || 1))), s.map((v, i) => (flag & (1 << i) ? k[i] : v)) as Vec3, at) }
    else if (type === 19) out = d.num("mix_mode") ? m4.mul(T, m) : T
    else if (type === 2) {
      let axis = d.num("reserved1"), n = v3.sub(at, to)
      const up = d.num("reserved2")
      n = v3.len(n) > 1e-9 ? v3.norm(n) : [0, 0, 1]
      if (axis > 2) axis -= 3
      else n = v3.scale(n, -1)
      if (axis === up) return m
      const u: Vec3 = d.num("flags") & 1 ? v3.norm(column(T, 2)) : [0, 0, 1], flat = v3.sub(u, v3.scale(n, v3.dot(u, n))), p = v3.len(flat) > 1e-6 ? v3.norm(flat) : v3.norm(v3.sub([0, 1, 0], v3.scale(n, n[1]))), cols: Vec3[] = [], side = 3 - axis - up
      cols[axis] = n
      cols[up] = p
      cols[side] = v3.cross(cols[(side + 1) % 3], cols[(side + 2) % 3])
      out = built(cols, s, at)
    } else if (type === 21) {
      const k = d.num("trackflag"), axis = k % 3, way = v3.sub(to, at), have = v3.scale(v3.norm(column(m, axis)), k > 2 ? -1 : 1)
      if (v3.len(way) > 1e-9) { const q = swing(have, v3.norm(way)); out = built([0, 1, 2].map((i) => qrot(q, v3.scale(column(m, i), 1 / (s[i] || 1)))), s, at) }
    }
    if (power >= 1) return out
    const a = turnOf(m), b = turnOf(out), dot = a.reduce((x, v, i) => x + v * b[i], 0), o = sizes(out)
    return placed(at.map((v, i) => v + (out[12 + i] - v) * power), qnorm(a.map((v, i) => v + ((dot < 0 ? -b[i] : b[i]) - v) * power) as unknown as Quat), s.map((v, i) => v + (o[i] - v) * power))
  }
  /** Dónde está cada hueso en el espacio de su esqueleto. `with`: con otra acción que la suya. */
  pose(ob: Thing, f: number | null, other?: Layer[]): Map<string, Mat4> {
    const key = `${ob.at}@${f}`, had = other ? undefined : this.poses.get(key)
    if (had) return had
    const out = new Map<string, Mat4>(), mine = this.layersFor(ob), chans = new Map((ob.to("pose")?.list("chanbase") ?? []).map((c) => [c.text("name"), c])), world = this.world(ob, f), back = m4.invert(world)
    if (!other) this.poses.set(key, out)
    else this.layers.set(ob.at, other)
    const walk = (b: Thing, up: Thing | null): void => {
      const name = b.text("name"), c = chans.get(name), arm = mat4(b.nums("arm_mat")), above = up ? mat4(up.nums("arm_mat")) : null, path = `pose.bones["${name}"].`, own = c ? this.trs(ob, c, path, { loc: "loc", eul: "eul", size: "size" }, f) : m4.identity()
      let m: Mat4
      if (!above) m = m4.mul(arm, own)
      else {
        const P = out.get(up!.text("name"))!, step = m4.mul(m4.invert(above), arm), full = m4.mul(P, step), hinge = b.num("flag") & 512, how = b.num("inherit_scale_mode")
        if (!hinge && how < 2) m = m4.mul(full, own)
        else {
          // Ni gira ni crece con su padre, pero va con él
          const R = hinge ? above : P, k = sizes(R), g = how >= 3 || hinge ? (how === 3 ? Math.cbrt(Math.abs(m4.det3(P))) : 1) : 1, clean = how === 2 && !hinge ? R : built([0, 1, 2].map((i) => v3.scale(column(R, i), 1 / (k[i] || 1))), [g, g, g], [0, 0, 0]), base = m4.mul(clean, step)
          m = m4.mul([...base.slice(0, 12), full[12], full[13], full[14], 1] as unknown as Mat4, own)
        }
      }
      for (const x of c?.list("constraints") ?? []) m = m4.mul(back, this.ruled(x, m4.mul(world, m), ob, path, f, `${named(ob)} · ${name}`))
      out.set(name, m)
      for (const kid of b.list("childbase")) walk(kid, b)
    }
    for (const b of ob.to("data")?.list("bonebase") ?? []) walk(b, null)
    if (other) this.layers.set(ob.at, mine)
    else if (chans.size) this.reach(ob, f, out, chans, world, back)
    return out
  }
  /** Las cadenas que llegan a un sitio (cinemática inversa): se doblan hasta que su punta lo toca, hacia donde diga su polo. */
  private reach(ob: Thing, f: number | null, out: Map<string, Mat4>, chans: Map<string, Thing>, world: Mat4, back: Mat4): void {
    const bones = bonesOf(ob.to("data"))
    for (const [name, c] of chans) for (const x of c.list("constraints")) {
      const d = x.num("type") === 3 && !(x.num("flag") & OFF) ? x.to("data") : null, tar = d?.to("tar")
      if (!d || !tar) continue
      const power = this.value(ob, `pose.bones["${name}"].constraints["${x.text("name")}"].influence`, 0, x.num("enforce", 1), f)
      if (!(power > 0)) continue
      const spot = (o: Thing, sub: string): Vec3 => { const T = sub && o.num("type") === 25 ? m4.mul(this.world(o, f), (o.at === ob.at ? out : this.pose(o, f)).get(sub) ?? m4.identity()) : this.world(o, f); return m4.point(back, [T[12], T[13], T[14]]) }
      const chain: string[] = [], most = d.num("rootbone") || 255, whole = (d.num("flag") & 1) !== 0
      for (let b = bones.get(name) ?? null; b && chain.length < most; b = b.to("parent")) if (chain.length || whole) chain.unshift(b.text("name")); else if (!whole) { chain.length = 0; const p = b.to("parent"); if (!p) break; b = p; chain.unshift(p.text("name")) }
      if (!chain.length) continue
      const head = (n: string): Vec3 => { const m = out.get(n)!; return [m[12], m[13], m[14]] }, longOf = (n: string): number => { const b = bones.get(n)!; return v3.dist(vec3(b.nums("arm_head")), vec3(b.nums("arm_tail"))) * v3.len(column(out.get(n)!, 1)) }
      const goal = spot(tar, d.text("subtarget")), long = chain.map(longOf), P: Vec3[] = [...chain.map(head), m4.point(out.get(chain.at(-1)!)!, [0, longOf(chain.at(-1)!) / (v3.len(column(out.get(chain.at(-1)!)!, 1)) || 1), 0])], start = P[0], far = long.reduce((a, b) => a + b, 0), pole = d.to("poletar"), aim = v3.sub(goal, start), dist = v3.len(aim)
      if (dist < 1e-9) continue
      const u = v3.scale(aim, 1 / dist)
      if (chain.length === 2) {
        // Dos huesos: un triángulo. El codo, hacia el polo o hacia donde ya apuntaba
        const L = Math.min(far * 0.99999, Math.max(Math.abs(long[0] - long[1]) * 1.00001, dist)), along = (long[0] ** 2 - long[1] ** 2 + L * L) / (2 * L), high = Math.sqrt(Math.max(0, long[0] ** 2 - along * along)), hint = pole ? v3.sub(spot(pole, d.text("polesubtarget")), start) : v3.sub(P[1], start), flat = v3.sub(hint, v3.scale(u, v3.dot(hint, u)))
        const side = v3.len(flat) > 1e-7 ? v3.norm(flat) : v3.norm(v3.cross(u, Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]))
        P[1] = v3.add(start, v3.add(v3.scale(u, along), v3.scale(side, high)))
        P[2] = v3.add(start, v3.scale(u, L))
      } else for (let pass = 0; pass < 60; pass++) {
        if (dist >= far) { for (let i = 0; i < chain.length; i++) P[i + 1] = v3.add(P[i], v3.scale(u, long[i])); break }
        P[chain.length] = goal
        for (let i = chain.length - 1; i >= 0; i--) P[i] = v3.add(P[i + 1], v3.scale(v3.norm(v3.sub(P[i], P[i + 1])), long[i]))
        P[0] = start
        for (let i = 0; i < chain.length; i++) P[i + 1] = v3.add(P[i], v3.scale(v3.norm(v3.sub(P[i + 1], P[i])), long[i]))
        if (v3.dist(P[chain.length], goal) < 1e-5 * far) break
      }
      const was = new Map(out), follow = (b: Thing, parent: string): void => { const n = b.text("name"); if (!chain.includes(n)) out.set(n, m4.mul(m4.mul(out.get(parent)!, m4.invert(was.get(parent)!)), was.get(n)!)); for (const k of b.list("childbase")) if (!chain.includes(k.text("name"))) follow(k, n) }
      chain.forEach((n, i) => {
        // Cada uno sigue a su padre y, desde ahí, gira lo justo para apuntar al siguiente
        const w = was.get(n)!, m = i ? m4.mul(m4.mul(out.get(chain[i - 1])!, m4.invert(was.get(chain[i - 1])!)), w) : w, s = sizes(m), q = swing(v3.norm(column(m, 1)), v3.norm(v3.sub(P[i + 1], P[i]))), t = i ? P[i] : start, now = built([0, 1, 2].map((k) => qrot(q, v3.scale(column(m, k), 1 / (s[k] || 1)))), s, t)
        out.set(n, power >= 1 ? now : placed([0, 1, 2].map((k) => m[12 + k] + (t[k] - m[12 + k]) * power), qnorm(turnOf(m).map((v, k, a) => { const b = turnOf(now), dot = a.reduce((z, y, j) => z + y * b[j], 0); return v + ((dot < 0 ? -b[k] : b[k]) - v) * power }) as unknown as Quat), s))
      })
      for (const n of chain) for (const k of bones.get(n)!.list("childbase")) if (!chain.includes(k.text("name"))) follow(k, n)
    }
  }
  seconds(f: number): number { return Math.round(((f - this.first) / this.fps) * 1e5) / 1e5 }
  /** Hasta qué fotograma pasa algo, sin salir de lo que dura la escena. */
  until(owners: readonly (Thing | null)[]): number {
    let end = this.first
    for (const o of owners) for (const l of this.layersFor(o)) end = Math.max(end, l.ends[1], ...[...l.curves.values()].map((c) => (c.line || c.mods.length ? this.last : 0)))
    return Math.min(this.last, Math.ceil(end - 1e-4))
  }
  /** Si después de acabar lo suyo la escena sigue, no se repite. */
  goesOn(end: number): boolean { return this.last > end + 1 }

  /** Una sola cosa (la fuerza de una luz, un gesto) con sus claves y sus mandos, si en Blender son de las corrientes; y si no, fotograma a fotograma. */
  track(owner: Thing, path: string, base: readonly number[], put: (v: number[]) => number | readonly number[] | string, tol: number, straight = true): Track | null {
    if (!this.moves(owner, new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\[`))) return null
    const layers = this.layersFor(owner), n = base.length, own = base.map((_, i) => layers[0].curves.get(`${path}[${i}]`)), some = own.find((c) => c), nums = (v: number[]): number[] => [put(v)].flat() as number[]
    const same = straight && layers.length === 1 && !!layers[0].bare && !!some && some.knots[0].x >= this.first - 1e-6 && own.every((c) => !c || (!c.mods.length && !c.line && c.knots.length === some.knots.length && c.knots.every((k, i) => { const o = some.knots[i], last = i === c.knots.length - 1; return Math.abs(k.x - o.x) < 1e-4 && (last || (k.how === o.how && k.how < 3 && (k.how !== 2 || (Math.abs(k.to[0] - o.to[0]) < 2e-3 && Math.abs(c.knots[i + 1].from[0] - some.knots[i + 1].from[0]) < 2e-3)))) })))
    if (same) {
      const knots = some!.knots, at = (i: number): number[] => nums(base.map((b, c) => own[c]?.knots[i].y ?? b)), zero = nums(base.map(() => 0)), arm = (i: number, side: "from" | "to"): number[] | undefined => {
        const j = side === "to" ? i + 1 : i - 1, k = knots[i], o = knots[j]
        if (!o || knots[Math.min(i, j)].how === 0) return undefined
        // En línea recta, los mandos a un tercio: así cada número va por su cuenta, como allí
        const line = knots[Math.min(i, j)].how === 1, dx = line ? (o.x - k.x) / 3 : k[side][0] - k.x, d = nums(base.map((_, c) => { const q = own[c]?.knots; return !q ? 0 : line ? (q[j].y - q[i].y) / 3 : q[i][side][1] - q[i].y })).map((v, c) => v - zero[c])
        return [dx / this.fps, ...d].map((v) => Number(v.toPrecision(7)))
      }
      return { t: knots.map((k) => this.seconds(k.x)), v: knots.map((_, i) => { const v = at(i).map((x) => Number(x.toPrecision(7))); return n === 1 ? v[0] : v }), ease: knots.map((_, i): Pace => (i && knots[i - 1].how === 0 ? "step" : "linear")), arms: knots.map((_, i): Arms => { const a = arm(i, "from"), b = arm(i, "to"); return { ...(a ? { in: a } : {}), ...(b ? { out: b } : {}) } }) }
    }
    const end = this.until([owner]), frames = Array.from({ length: end - this.first + 1 }, (_, i) => this.first + i), all = frames.map((f) => base.map((b, c) => this.value(owner, path, c, b, f)))
    if (frames.length < 2) return null
    const keep = thin(frames.map((f) => (f - this.first) / this.fps), [{ track: { target: { path: "" }, type: "SCALAR", size: n, how: "line", tol, still: [] }, values: Float64Array.from(all.flat()) }])
    return { t: keep.map((i) => this.seconds(frames[i])), v: keep.map((i) => { const v = put(all[i]); return typeof v === "string" ? v : typeof v === "number" ? Number(v.toPrecision(7)) : v.map((x) => Number(x.toPrecision(7))) }), ease: "linear" }
  }
  /** Sitio, giro y tamaño fotograma a fotograma, con las claves justas. `at`: dónde está en cada uno. */
  sampled(at: (f: number) => Mat4, end: number, size: number): { [what: string]: Track } {
    const frames = Array.from({ length: end - this.first + 1 }, (_, i) => this.first + i), all = frames.map(at), T = all.flatMap((m) => [m[12], m[13], m[14]]), S = all.flatMap(sizes), R = new Float64Array(all.length * 4), out: { [what: string]: Track } = {}
    all.forEach((m, i) => { const q = turnOf(m), dot = i ? q.reduce((s, v, k) => s + v * R[i * 4 - 4 + k], 0) : 1; q.forEach((v, k) => (R[i * 4 + k] = dot < 0 ? -v : v)) })
    if (frames.length < 2) return out
    const times = frames.map((f) => (f - this.first) / this.fps)
    for (const [k, v, wide, how, tol] of [["t", Float64Array.from(T), 3, "line", 1e-4 * size], ["r", R, 4, "turn", 1e-3], ["s", Float64Array.from(S), 3, "line", 1e-4]] as [string, Float64Array, number, Line["how"], number][]) {
      if (![...v].some((x, i) => Math.abs(x - v[i % wide]) > tol)) continue
      const keep = thin(times, [{ track: { target: { path: "" }, type: "SCALAR", size: wide, how, tol, still: [] }, values: v }])
      out[k] = { t: keep.map((i) => this.seconds(frames[i])), v: keep.map((i) => Array.from(v.subarray(i * wide, (i + 1) * wide), (x) => Number(x.toPrecision(7)))), ease: "linear" }
    }
    // El giro y el sitio solo valen juntos con el resto: lo que no cambia, dicho una vez
    if (Object.keys(out).length) for (const [k, v, wide] of [["t", T, 3], ["r", R, 4], ["s", S, 3]] as [string, ArrayLike<number>, number][]) out[k] ??= { t: [0], v: [Array.from({ length: wide }, (_, i) => Number(v[i].toPrecision(7)))], ease: "linear" }
    return out
  }
  /** Las acciones del archivo que mueven huesos de este esqueleto, además de la suya. */
  others(ob: Thing, actions: readonly Thing[]): { name: string; layers: Layer[]; from: number; to: number }[] {
    const bones = bonesOf(ob.to("data")), own = ob.to("adt")?.to("action")?.at, out: { name: string; layers: Layer[]; from: number; to: number }[] = []
    for (const a of actions) {
      if (a.at === own) continue
      const curves = curvesIn(a, 0, true), used = new Set([...curves.keys()].flatMap((k) => /^pose\.bones\["(.+?)"\]/.exec(k)?.[1] ?? []))
      if (!used.size || [...used].filter((n) => bones.has(n)).length < 0.6 * used.size) continue
      const ends = spanOf(curves)
      if (ends[1] > ends[0]) out.push({ name: named(a), layers: [{ curves, mode: 0, ends, at: (f) => [f, 1] }], from: ends[0], to: ends[1] })
    }
    return out
  }
}
const named = (t: Thing): string => t.sub("id")?.text("name").slice(2) ?? ""
const kept = new WeakMap<object, Map<number, Map<string, Thing>>>()
/** Los huesos de un esqueleto, por su nombre. */
export function bonesOf(arm: Thing | null): Map<string, Thing> {
  if (!arm) return new Map()
  let mine = kept.get(arm.file)
  if (!mine) kept.set(arm.file, (mine = new Map()))
  let out = mine.get(arm.at)
  if (!out) { const all = new Map<string, Thing>(), walk = (b: Thing): void => { all.set(b.text("name"), b); b.list("childbase").forEach(walk) }; arm.list("bonebase").forEach(walk); mine.set(arm.at, (out = all)) }
  return out
}
export type { Layer, Take }
