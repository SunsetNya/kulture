// Una lámina de líquido que vuela y se deshace. No se simula: se cuenta. En el aire cada trozo sigue con la velocidad que llevaba; la lámina adelgaza lo
// que se estira y se agujerea donde se queda fina; un agujero se abre a √(2σ/ρh) y su canto recoge lo que barre; donde se juntan dos queda un
// hilo, que se estrangula cada nueve radios (Rayleigh y Plateau) y acaba en gotas; y del borde salen dedos, que hacen lo mismo. Todo son fórmulas del
// tiempo sobre las mismas caras: cualquier instante sale exacto, a cámara lenta va igual de fino, y deja estela como un personaje que se mueve.

import { type Vec3, hypot, v3 } from "../math/vec.ts"
import { type Vec2, cellsOf, tidied } from "./cells.ts"

/** Cómo es una lámina. Sus puntos, [x, y] en un disco de radio 1. Metros, segundos y m³. */
export type Sheet = {
  /** Dónde está un punto al empezar y a qué velocidad va. */
  readonly place: (x: number, y: number) => { x: Vec3; v: Vec3 }
  /** Cuánto líquido lleva, en partes de lo que lleva de media. En el borde, nada. */
  readonly load: (x: number, y: number) => number
  readonly volume: number
  /** Cuántos agujeros se le hacen, y con qué grueso. */
  readonly holes: number
  readonly holds: number
  /** Cuántos dedos le salen al borde (0 a 1, de los que caben) y cuánto más corren que él, en m/s. */
  readonly fingers: number
  readonly jet: number
  /** Sale en redondo de donde revienta: por dentro no pasa del centro. */
  readonly round?: boolean
  /** Si hay suelo: cuándo llega a él algo que sale de `x` a `v`; lo que resbala después, en segundos; y lo alto que sube el líquido por el pie de lo que se apoya. */
  readonly floor?: { readonly lands: (x: Vec3, v: Vec3) => number; readonly slide: number; readonly foot: number }
  /** Tensión entre densidad (m³/s²) y viscosidad (m²/s). */
  readonly pull: number
  readonly thick: number
  /** Puntos a lo largo de una gota de los hilos, de punta a punta: impar. */
  readonly slices: number
}

export const NEVER = 1e9
/** Filas de cada lado de un hilo, del borde del agujero a su lomo: el hilo tiene 4·ROWS lados. */
const ROWS = 5, SIDE = 2 * ROWS - 1
/** Lados de un dedo, y puntos a lo largo de cada una de sus gotas. */
const FACETS = 12, BITS = 9
/** Los puntos del borde de los que sale un dedo, y cuál le toca a cada lado suyo. */
const MOUTH = 8, nearest = (j: number): number => Math.round((j * MOUTH) / FACETS)
/** El pie de un dedo: a qué altura va cada anillo, y a cuánto del borde, en partes de lo que coge de él. Se abre en curva, como una trompeta. */
const FOOT = [0.1, 0.24, 0.44, 0.7, 1], RISE = [0.18, 0.45, 0.9, 1.6, 1e9]
/** Lo que mide un trozo de hilo antes de hacerse gota, en radios. */
const WAVE = 9
/** Dónde acaban los agujeros y empieza el borde. */
const RIM = 0.77

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v)
export const smooth = (a: number, b: number, v: number): number => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
/** Seis veces el volumen que encierra una cara con el origen. */
export const wedge = (P: ArrayLike<number>, a: number, b: number, c: number): number => P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])

/** Qué parte de una gota queda antes de cada rodaja: del hilo a punto de partirse (φ de −1 a 1) y de la bola (ζ, igual). */
const threadPart = (f: number): number => (f + 1) / 2 + Math.sin(Math.PI * f) / (2 * Math.PI)
const ballPart = (z: number): number => (2 + 3 * z - z ** 3) / 4
/** Los puntos a lo largo de una gota: en el hilo y en la bola, con el mismo líquido a cada lado. */
function spotsOf(slices: number): { phi: number; zeta: number }[] {
  return Array.from({ length: slices }, (_, i) => {
    if (2 * i === slices - 1) return { phi: 0, zeta: 0 }
    const u = i / (slices - 1), zeta = -Math.cos(Math.PI * (u - (0.3 / (2 * Math.PI)) * Math.sin(2 * Math.PI * u))), part = ballPart(zeta)
    let a = -1, b = 1
    for (let k = 0; k < 50; k++) { const m = (a + b) / 2; if (threadPart(m) < part) a = m; else b = m }
    return { phi: i === 0 ? -1 : i === slices - 1 ? 1 : (a + b) / 2, zeta }
  })
}
const mixOf = (phi: number): number => smooth(-1, 1, phi)
/** Lo que tarda en crecer el estrangulamiento de un hilo de radio `a`. */
const slowness = (a: number, pull: number, thick: number): number => 2.91 * Math.sqrt(a ** 3 / pull) * (1 + (3 * thick) / Math.sqrt(pull * a))
/** Lo que se ha encogido una punta suelta hacia su gota: se pasa un poco y vuelve. */
const DAMP = 0.36, RING = Math.sqrt(1 - DAMP * DAMP)
const shrunk = (x: number, beat: number): number => (x <= 0 ? 0 : 1 - Math.exp(-DAMP * beat * x) * (Math.cos(RING * beat * x) + (DAMP / RING) * Math.sin(RING * beat * x)))
/** Lo recogido que está un punto de una gota, según lo que se han recogido sus dos puntas. Mientras una siga unida, la otra solo se redondea: si se recogiera del todo adelantaría a lo de en medio. */
const gathered = (a: number, b: number, mix: number): number => { const both = Math.min(a, b); return both + LOOSE_END * ((a - both) * (1 - mix) + (b - both) * mix) }
const LOOSE_END = 0.4
/** Empieza poco a poco y acaba yendo a uno por segundo. */
const ramp = (x: number, beat: number): number => (x > 0 ? x - (1 - Math.exp(-x * beat)) / beat : 0)
/** El tiempo de algo que se queda quieto en `when`, frenando en `beat`. */
const held = (t: number, when: number, beat: number): number => (t <= when ? t : when + (1 - Math.exp(-(t - when) * beat)) / beat)

type Bead = { /** Los suyos: en una gota, seguidos; en un nudo, él y después sus brazos, de dentro afuera. */ nodes: number[]; knot: boolean; volume: number; mid: number; r: number; beat: number; free: number; first: number; kick: Vec3 }
type Tip = { /** Sus puntos: a qué altura del dedo, y como los de los hilos (`necks`, los dos cuellos de cada uno). */ y: number[]; phi: number[]; zeta: number[]; bead: number[]; necks: number[] }
type Finger = Tip & { /** El radio del borde de donde sale. */ girth: number; /** De qué gotas del borde sale su líquido. */ from: number[]; host: number; ray: number; spot: number; first: number; share: number; volume: number; slow: number; ratio: number; pace: number; beads: { from: number; r: number; beat: number; volume: number; free: number; kick: Vec3; own: number }[]; root: number; /** Lo que se va de lado la punta, en m/s; el pie, nada. */ veer: Vec3; bow: Vec3 }

export type Woven = NonNullable<ReturnType<typeof weave>>
/** Todo lo que no cambia con el tiempo. null si el reparto de los agujeros no casa. */
export function weave(s: Sheet, dice: () => number) {
  const slices = s.slices, half = (slices - 1) / 2, spots = spotsOf(slices), bits = spotsOf(BITS)
  // Lo que suma el reparto en todo el disco, para que las partes salgan en m³
  let whole = 0
  for (let i = 0; i < 24; i++) for (let j = 0; j < 48; j++) { const r = (i + 0.5) / 24, a = (2 * Math.PI * j) / 48; whole += (s.load(r * Math.cos(a), r * Math.sin(a)) * r * 2 * Math.PI) / (24 * 48) }
  const X0: number[] = [], V0: number[] = [], A1: number[] = [], A2: number[] = [], B1: number[] = [], B2: number[] = [], M: number[] = []
  const station = (x: number, y: number): number => {
    const { x: a, v } = s.place(x, y), h = 1e-3
    for (const [dx, dy, A, B] of [[h, 0, A1, B1], [0, h, A2, B2]] as const) { const p = s.place(x + dx, y + dy), q = s.place(x - dx, y - dy); for (let c = 0; c < 3; c++) A.push((p.x[c] - q.x[c]) / (2 * h)), B.push((p.v[c] - q.v[c]) / (2 * h)) }
    X0.push(...a)
    V0.push(...v)
    M.push((s.volume * s.load(x, y)) / (2 * whole))
    return M.length - 1
  }
  const at = (L0: number[], L1: number[], k: number, t: number): Vec3 => [0, 1, 2].map((c) => L0[k * 3 + c] + L1[k * 3 + c] * t) as Vec3
  const spread = (k: number, t: number): number => Math.max(1e-12, v3.len(v3.cross(at(A1, B1, k, t), at(A2, B2, k, t))))

  // ---- agujeros: cada uno nace donde y cuando el grueso baja de lo que aguanta ese sitio
  const holes: Vec2[] = []
  while (holes.length < s.holes) {
    // De unos cuantos al azar, el que cae más lejos de los que hay: ni en rejilla ni amontonados
    let best: Vec2 = [0, 0], far = -1
    for (let k = 0; k < 5; k++) { const a = 2 * Math.PI * dice(), r = (RIM - 0.07) * Math.sqrt(dice()), p: Vec2 = [r * Math.cos(a), r * Math.sin(a)], d = Math.min(1.6 * (RIM - r), ...holes.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))); if (d > far) (far = d), (best = p) }
    holes.push(best)
  }
  const seeds = holes.map(([x, y]) => station(x, y))
  // En la lámina sin estirar, un agujero crece siempre al mismo paso: corre más según adelgaza, justo lo que ella se estira
  const born: number[] = [], pace = seeds.map((k) => Math.sqrt(s.pull / M[k]))
  for (const k of seeds) {
    const least = s.holds * Math.exp(0.5 * (dice() + dice() + dice() - 1.5)), slim = (t: number): number => (2 * M[k]) / spread(k, t)
    let a = 0, b = 30
    if (slim(b) > least) { born.push(NEVER); continue }
    for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (slim(m) > least) a = m; else b = m }
    born.push(b)
  }
  const landing = (k: number): number => (s.floor ? s.floor.lands([X0[k * 3], X0[k * 3 + 1], X0[k * 3 + 2]], [V0[k * 3], V0[k * 3 + 1], V0[k * 3 + 2]]) : NEVER)
  // Uno que llega cerca de otro que aún no se ha abierto lo abre: si no, se pararía a sus puertas. Y lo que ya está en el suelo no se agujerea: lo moja
  const down0 = seeds.map(landing)
  for (let again = 0; again < 6; again++) for (let i = 0; i < s.holes; i++) if (born[i] < NEVER) for (let j = 0; j < s.holes; j++) if (i !== j) { const t = born[i] + (0.95 * Math.hypot(holes[i][0] - holes[j][0], holes[i][1] - holes[j][1])) / pace[i]; if (t < born[j] && t < down0[i]) born[j] = t }
  // El que iba a abrirse justo al posarse se abre un poco antes: lo que tiene por encima está todavía en el aire
  for (let i = 0; i < s.holes; i++) if (born[i] >= 0.85 * down0[i]) born[i] = born[i] < 1.25 * down0[i] ? 0.85 * down0[i] : NEVER
  const some = born.filter((b) => b < NEVER).sort((a, b) => a - b), gap = RIM * Math.sqrt(Math.PI / s.holes), usualPace = [...pace].sort((a, b) => a - b)[s.holes >> 1], meet = (some[some.length >> 1] ?? 0.2) + (0.55 * gap) / usualPace
  let reach = pace.map((p, i) => Math.max(0, p * (meet - Math.min(born[i], 2 * meet)))), ease = 1
  // Uno no puede tragarse a otro
  for (let i = 0; i < s.holes; i++) for (let j = 0; j < i; j++) { const d = 0.6 * ((holes[i][0] - holes[j][0]) ** 2 + (holes[i][1] - holes[j][1]) ** 2), w = Math.abs(reach[i] ** 2 - reach[j] ** 2); if (w > d) ease = Math.min(ease, Math.sqrt(d / w)) }
  reach = reach.map((r) => r * ease)
  const raw = cellsOf(holes, reach, RIM)
  if (!raw) return null
  const where = (p: Vec2): Vec3 => { const { x, v } = s.place(p[0], p[1]); return v3.add(x, v3.scale(v, meet)) }, long = (p: Vec2, q: Vec2): number => v3.dist(where(p), where(q)), size = Math.sqrt(spread(seeds[0], meet) * Math.PI)
  const usual = Math.sqrt(s.volume / (Math.PI * raw.threads.length * 0.35 * gap * size))
  const net = tidied(raw, (t) => long(raw.corners[t.a], raw.corners[t.b]) / (4 * usual)), out = s.holes

  // ---- hilos, partidos en gotas
  type Node = { p: Vec2; /** Cuándo llegan a él los agujeros de sus lados. */ when: number; way: Vec2; bead: number; phi: number; zeta: number; thread: number; neck: [number, number]; corner: number }
  const nodes: Node[] = [], beads: Bead[] = [], necks: number[] = [], base = M.length
  /** Por qué parte de su hilo va cada uno. */
  const nodeAt: number[] = []
  const node = (n: Node, at = 0): number => { station(n.p[0], n.p[1]); nodeAt.push(at); return nodes.push(n) - 1 }
  /** A qué parte de su camino por segundo va el borde de fuera, según por dónde. */
  const f1 = 2 + Math.floor(3 * dice()), f2 = 6.28 * dice(), rimPace = ([x, y]: Vec2): number => 1 / (meet * (1.02 + 0.16 * Math.sin(f1 * Math.atan2(y, x) + f2)))
  /** Cuándo se quedan sin tela en un punto del hilo: los dos lados a la vez, a medio camino de lo que tardaría cada uno. Si no, quedarían paños con un canto recto, esperando al otro. */
  const joined = (p: Vec2, i: number, j: number): number => {
    const far = (c: number): number => Math.hypot(p[0] - holes[c][0], p[1] - holes[c][1]), a = i >= 0 && born[i] < NEVER, b = j >= 0 && born[j] < NEVER
    if (j < 0) { const air = 1 / rimPace(p), run = Math.max(1e-3, 1 - v3n(p)); return a ? 0.5 * air + (0.5 * (far(i) + run + pace[i] * born[i])) / (pace[i] + run / air) : air }
    if (a && b) return (far(i) + far(j) + pace[i] * born[i] + pace[j] * born[j]) / (pace[i] + pace[j])
    return a ? born[i] + far(i) / pace[i] : b ? born[j] + far(j) / pace[j] : NEVER
  }
  const least = (p: Vec2, i: number, j: number): number => Math.max(...[i, j].map((c) => (c >= 0 && born[c] < NEVER ? born[c] + (0.35 * Math.hypot(p[0] - holes[c][0], p[1] - holes[c][1])) / pace[c] : 0)))
  const cornerWhen = new Map<number, number>()
  { const at = new Map<number, number[]>(), low = new Map<number, number>()
    for (const t of net.threads) for (const c of [t.a, t.b]) { const w = joined(net.corners[c], t.i, t.j); if (w < NEVER) at.set(c, [...(at.get(c) ?? []), w]); low.set(c, Math.max(low.get(c) ?? 0, least(net.corners[c], t.i, t.j))) }
    for (const [c, l] of low) { const list = at.get(c); cornerWhen.set(c, list ? Math.max(l, list.reduce((a, b) => a + b, 0) / list.length) : NEVER) } }
  const drop = (own: Partial<Bead>): number => beads.push({ nodes: [], knot: false, volume: 0, mid: 0, r: 0, beat: 1, free: 0, first: NEVER, kick: [0, 0, 0], ...own }) - 1
  const cornerAt = new Map<number, number>()
  for (const t of net.threads) for (const c of [t.a, t.b]) if (!cornerAt.has(c)) { const bead = drop({ knot: true }), n = node({ p: net.corners[c], when: cornerWhen.get(c)!, way: [0, 0], bead, phi: 0, zeta: 0, thread: -1, neck: [-1, -1], corner: -1 }); beads[bead].nodes.push(n); beads[bead].mid = n; cornerAt.set(c, n) }
  /** Lo que lleva un sector entre dos puntos y el agujero (o el aire). */
  const slab = (a: Vec2, b: Vec2, c: Vec2): number => (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2) * s.load((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3)
  const outer = ([x, y]: Vec2, k = 1): Vec2 => { const r = k / Math.max(1e-9, Math.hypot(x, y)); return [x * r, y * r] }
  const strands = net.threads.map((t) => {
    const a = net.corners[t.a], b = net.corners[t.b], ta = Math.atan2(a[1], a[0])
    let turn = Math.atan2(b[1], b[0]) - ta
    if (turn <= 0) turn += 2 * Math.PI
    const line = (u: number): Vec2 => [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])], ra = Math.hypot(a[0], a[1]), rb = Math.hypot(b[0], b[1])
    // El borde va por su círculo
    const spot = t.j >= 0 ? line : (u: number): Vec2 => { const r = ra + u * (rb - ra) + (RIM - Math.min(RIM, (ra + rb) / 2)) * 4 * u * (1 - u), w = ta + u * turn; return [r * Math.cos(w), r * Math.sin(w)] }
    const own = [0, 0], N = 6
    let length = 0
    for (let k = 0; k < N; k++) {
      const p = spot(k / N), q = spot((k + 1) / N)
      length += long(p, q)
      own[0] += slab(p, q, holes[t.i])
      if (t.j >= 0) own[1] += slab(p, q, holes[t.j])
      else for (let i = 0; i < 4; i++) { const [p0, p1, q0, q1] = [outer(p, v3n(p) + (i / 4) * (1 - v3n(p))), outer(p, v3n(p) + ((i + 1) / 4) * (1 - v3n(p))), outer(q, v3n(q) + (i / 4) * (1 - v3n(q))), outer(q, v3n(q) + ((i + 1) / 4) * (1 - v3n(q)))]; own[1] += slab(p0, p1, q1) + slab(p0, q1, q0) }
    }
    return { ...t, spot, own, length: Math.max(1e-9, length) }
  })
  const fit = s.volume / strands.reduce((n, e) => n + e.own[0] + e.own[1], 0)
  const chains = strands.map((e, k) => {
    const A = e.own.map((v) => (v * fit) / e.length), a = Math.sqrt((A[0] + A[1]) / Math.PI), slow = slowness(a, s.pull, s.thick)
    const cuts = Math.max(1, Math.round(e.length / (WAVE * a * (0.8 + 0.4 * dice())))), parts = Array.from({ length: cuts + 1 }, (_, i) => (i === 0 || i === cuts ? 0.5 : 1) * (0.35 + 1.5 * dice() ** 1.6)), sum = parts.reduce((x, y) => x + y, 0), first = nodes.length
    const way = (u: number): Vec2 => { const p = e.spot(u + 1e-3), q = e.spot(u - 1e-3); return [(p[0] - q[0]) * 500, (p[1] - q[1]) * 500] }
    const ends = [cornerWhen.get(e.a)!, cornerWhen.get(e.b)!].map((w, q) => { const own = joined(e.spot(q), e.i, e.j); return own >= NEVER || w >= NEVER ? 0 : w - own })
    const whenAt = (u: number): number => { const p = e.spot(u), own = joined(p, e.i, e.j); return own >= NEVER ? NEVER : Math.max(least(p, e.i, e.j), own + (1 - u) * ends[0] + u * ends[1]) }
    let from = 0
    const neckAt = parts.slice(0, -1).map((l) => { from += l / sum; const when = whenAt(from); return necks.push(when >= NEVER ? NEVER : when + slow * Math.log(1 / (0.16 + 0.34 * dice()))) - 1 })
    from = 0
    parts.forEach((l, i) => {
      const wide = l / sum, volume = wide * e.length * (A[0] + A[1])
      if (i === 0 || i === cuts) {
        const back = i === cuts, corner = cornerAt.get(back ? e.b : e.a)!, bead = nodes[corner].bead, neck = back ? neckAt[cuts - 1] : neckAt[0], own: number[] = []
        beads[bead].volume += volume
        for (let q = 1; q <= half; q++) { const { phi, zeta } = spots[half + (back ? half + 1 - q : q)], u = back ? 1 - phi * wide : phi * wide; own.push(node({ p: e.spot(u), when: whenAt(u), way: way(u), bead, phi, zeta, thread: k, neck: [neck, neck], corner }, u)) }
        beads[bead].nodes.push(...(back ? own.reverse() : own))
      } else {
        const own: number[] = [], bead = drop({ nodes: own, volume })
        for (const { phi, zeta } of spots) { const u = from + ((phi + 1) / 2) * wide; own.push(node({ p: e.spot(u), when: whenAt(u), way: way(u), bead, phi, zeta, thread: k, neck: [neckAt[i - 1], neckAt[i]], corner: -1 }, u)) }
        beads[bead].mid = own[half]
      }
      from += wide
    })
    return { ...e, A, slow, first, count: nodes.length - first }
  })

  // ---- por un lado agujero y por el otro nada: el agujero sigue, redondo, y se mete en lo de al lado; por donde le sale un hilo, no
  const alive = (c: number): boolean => c >= 0 && born[c] < NEVER, cellsAt = new Map<number, Set<number>>()
  for (const t of net.threads) for (const c of [t.a, t.b]) { const at = cellsAt.get(c) ?? new Set(); cellsAt.set(c, at.add(t.i).add(t.j)) }
  const drift = new Float64Array(nodes.length * 2), hurry = new Float64Array(nodes.length)
  /** Cuánto se mete por ahí: hacia fuera del agujero, sin llegar al centro del de al lado. */
  const pushed = (p: Vec2, cells: Iterable<number>): { c: number; room: number } | null => {
    const all = [...cells], open = all.filter(alive), shut = all.filter((c) => c >= 0 && !alive(c))
    return open.length !== 1 || !shut.length || all.some((c) => c < 0) ? null : { c: open[0], room: 0.4 * Math.min(...shut.map((c) => Math.hypot(p[0] - holes[c][0], p[1] - holes[c][1]))) }
  }
  const ending = new Map([...cellsAt].map(([c, at]) => [c, pushed(net.corners[c], at)]))
  nodes.forEach((n, i) => {
    let go: { c: number; room: number } | null, k = 1
    if (n.thread < 0) go = ending.get([...cornerAt].find(([, m]) => m === i)![0]) ?? null
    else {
      const e = chains[n.thread], at = e.first <= i ? nodeAt[i] : 0
      go = pushed(n.p, [e.i, e.j])
      // En las puntas, lo que haga la esquina
      const a = ending.get(e.a) ? 1 : 0, b = ending.get(e.b) ? 1 : 0, bow = Math.sqrt(Math.max(0, 1 - (2 * at - 1) ** 2))
      k = a && b ? 1 : a ? Math.sqrt(1 - at * at) : b ? Math.sqrt(1 - (1 - at) ** 2) : bow
    }
    if (!go) return
    const d: Vec2 = [n.p[0] - holes[go.c][0], n.p[1] - holes[go.c][1]], l = Math.max(1e-9, v3n(d))
    drift[i * 2] = (k * go.room * d[0]) / l
    drift[i * 2 + 1] = (k * go.room * d[1]) / l
    hurry[i] = pace[go.c] / go.room
  })

  // ---- radios: de cada agujero a cada punto de su contorno; en el borde, de cada punto al aire
  type Ray = { node: number; seed: number; part: number; far: number; born: number; pace: number; /** Cuándo llega a su punto, y cuándo toca el suelo su canto: ahí se queda. */ end: number; stop: number; out: boolean; du: Vec2; dv: Vec2; hand: number; corner: number }
  const rays: Ray[] = [], rings: Vec2[] = []
  net.loops.forEach((loop, c) => {
    const first = rays.length, air = c === out, side = (x: (typeof chains)[number]): number => (!air && x.i === c ? x.A[0] : x.A[1])
    const add = (n: number, part: number): void => {
      const q = nodes[n].p, o = air ? outer(q) : holes[c], d: Vec2 = [q[0] - o[0], q[1] - o[1]], w = nodes[n].way
      rays.push({ node: n, seed: air ? station(o[0], o[1]) : seeds[c], part, far: Math.hypot(d[0], d[1]), born: air ? 0 : born[c], pace: air ? Math.hypot(d[0], d[1]) / Math.min(1e3, nodes[n].when) : pace[c], end: nodes[n].when, stop: NEVER, out: air, du: d, dv: [-d[0], -d[1]], hand: w[0] * -d[1] + w[1] * d[0] < 0 ? 1 : -1, corner: -1 })
    }
    loop.forEach(({ thread, back }, k) => {
      const e = chains[thread], was = chains[loop[(k + loop.length - 1) % loop.length].thread]
      add(cornerAt.get(back ? e.b : e.a)!, (side(e) + side(was)) / 2)
      for (let q = 0; q < e.count; q++) add(e.first + (back ? e.count - 1 - q : q), side(e))
    })
    rings.push([first, rays.length])
    const own = new Map<number, number>()
    for (let r = first; r < rays.length; r++) if (nodes[rays[r].node].thread < 0) own.set(rays[r].node, r)
    for (let r = first; r < rays.length; r++) { const at = nodes[rays[r].node].corner; if (at >= 0) rays[r].corner = own.get(at)! }
  })

  // ---- el suelo: el canto que llega a él se para, y lo que se queda ahí tendido ya no se parte
  const lands = Float64Array.from(M, (_, k) => landing(k))
  if (s.floor) {
    for (const r of rays) {
      const a = (base + r.node) * 3, b = r.seed * 3, end = Math.min(r.end, r.out ? 1.5 * meet : NEVER)
      if (r.born >= NEVER || end >= NEVER || Math.min(lands[base + r.node], lands[r.seed]) > end) continue
      for (let q = 0; q <= 40; q++) { const t = r.born + (q / 40) * (end - r.born), f = opened(t, r.born, r.pace / r.far, r.end, r.out), at = (L: number[]): Vec3 => [0, 1, 2].map((c) => L[b + c] + f * (L[a + c] - L[b + c])) as Vec3; if (s.floor.lands(at(X0), at(V0)) <= t) { r.stop = t; break } }
    }
    const held = new Float64Array(nodes.length).fill(NEVER)
    for (const r of rays) held[r.node] = Math.min(held[r.node], r.stop)
    nodes.forEach((n, i) => { if (held[i] < NEVER) n.when = NEVER; held[i] = Math.min(held[i], lands[base + i]) })
    for (let again = 0; again < 2; again++) for (const b of beads) { const down = b.nodes.reduce((m, n) => Math.min(m, held[n]), NEVER); for (const n of b.nodes) for (const k of nodes[n].neck) if (k >= 0 && necks[k] > down) necks[k] = NEVER }
  }

  // ---- dedos: salen de lo gordo del borde. El borde se va quedando atrás; la punta sigue a lo suyo
  const N = nodes.length, R = rays.length, fingers: Finger[] = [], [r0, r1] = rings[out], cut = new Uint8Array(R), taken = new Set<number>()
  let nv = 2 * N + R * SIDE
  for (let r = r0 + 2; r < r1 - 2; r++) {
    const n = rays[r].node, bead = beads[nodes[n].bead]
    if (bead.knot || bead.mid !== n || dice() > s.fingers) continue
    // Se lleva lo suyo y lo de las de al lado
    const from = [...new Set([r - slices, r, r + slices].filter((j) => j >= r0 && j < r1).map((j) => nodes[rays[j].node].bead))].filter((b) => !beads[b].knot && !taken.has(b))
    if (!from.includes(nodes[n].bead)) continue
    for (const b of from) taken.add(b)
    const [x, y] = outer(nodes[n].p), { x: a, v } = s.place(x, y), root = s.place(nodes[n].p[0], nodes[n].p[1]), dir = v3.norm(v3.sub(v3.add(a, v3.scale(v, meet)), v3.add(root.x, v3.scale(root.v, meet))))
    const extra = s.jet * (0.4 + 1.6 * dice() ** 2), side: Vec3 = [dice() - 0.5, dice() - 0.5, dice() - 0.5], tip = v3.add(v, v3.scale(dir, extra)), spot = station(x, y)
    for (let c = 0; c < 3; c++) V0[spot * 3 + c] = tip[c]
    const share = 0.35 + 0.35 * dice(), volume = share * from.reduce((n, b) => n + beads[b].volume, 0), whole = v3.dist(v3.add(a, v3.scale(tip, meet)), v3.add(root.x, v3.scale(root.v, meet))), ratio = Math.min(0.92, v3.dist(v3.add(a, v3.scale(v, meet)), v3.add(root.x, v3.scale(root.v, meet))) / whole)
    const wide = Math.sqrt(volume / (Math.PI * 0.8 * whole)), slow = slowness(wide, s.pull, s.thick), count = clamp(Math.round((0.7 * whole) / (WAVE * wide)), 1, 5), parts = [0.5, ...Array.from({ length: count }, (_, k) => (0.3 + 1.6 * dice() ** 2) * (k === count - 1 ? 1.35 : 1))], sum = parts.reduce((p, q) => p + q, 0)
    // Se van soltando de la punta hacia dentro
    let when = meet * (0.5 + 0.3 * dice()) + slow * Math.log(1 / (0.2 + 0.3 * dice()))
    const neckAt: number[] = new Array(count)
    for (let k = count - 1; k >= 0; k--) { neckAt[k] = necks.push(when) - 1; when += slow * (0.35 + 0.8 * dice()) }
    const f: Finger = { from, girth: Math.sqrt((rays[r].part + rays[r].part) / Math.PI), host: n, ray: r, spot, first: nv, share, volume, slow, ratio, pace: rays[r].pace / rays[r].far, y: [], phi: [], zeta: [], bead: [], necks: [], beads: [], root: neckAt[0], veer: v3.scale(side, 0.8 * s.jet), bow: v3.scale([dice() - 0.5, dice() - 0.5, dice() - 0.5], 0.5) }
    let low = parts[0] / sum
    for (const phi of FOOT) { f.y.push(phi * low); f.phi.push(phi); f.zeta.push(0); f.bead.push(-1); f.necks.push(neckAt[0], neckAt[0]) }
    for (let k = 1; k <= count; k++) {
      const wide = parts[k] / sum, v = volume * wide, r = Math.cbrt((3 * v) / (4 * Math.PI)), free = necks[neckAt[k - 1]]
      for (const { phi, zeta } of bits) { f.y.push(low + ((phi + 1) / 2) * wide); f.phi.push(phi); f.zeta.push(zeta); f.bead.push(k - 1); f.necks.push(neckAt[k - 1], k < count ? neckAt[k] : -1) }
      f.beads.push({ from: FOOT.length + (k - 1) * BITS, r, beat: Math.sqrt((8 * s.pull) / r ** 3), volume: v, free, kick: v3.scale([dice() - 0.5, dice() - 0.5, dice() - 0.5], 0.45 * s.jet), own: 0 })
      low += wide
    }
    cut[r - 1] = cut[r] = 1
    for (const b of from) beads[b].volume *= 1 - share
    // El pie, cuando se parte el dedo, vuelve al borde
    bead.volume += (volume * parts[0]) / sum
    nv += f.y.length * FACETS
    fingers.push(f)
    r += 2
  }

  // Entre dedo y dedo el borde se mete más; en el dedo se queda atrás. Las distancias, por el borde y en radios suyos
  const lag = new Float64Array(R), walk = new Float64Array(R)
  let round = 0
  for (let r = r0; r < r1; r++) { walk[r] = round; round += long(nodes[rays[r].node].p, nodes[rays[r + 1 < r1 ? r + 1 : r0].node].p) }
  if (fingers.length) for (let r = r0; r < r1; r++) { let wide = 1, tight = 1; for (const f of fingers) { const d = Math.abs(walk[r] - walk[f.ray]), near = Math.min(d, round - d) / f.girth; wide *= 1 - Math.exp(-((near / 11) ** 2)); tight *= 1 - Math.exp(-((near / 3.6) ** 2)) } lag[r] = 0.75 - 0.6 * wide - 0.45 * tight }
  // De un hilo al siguiente, y de lo que da un dedo a lo que no, sin escalones
  const tax = new Float64Array(N), even = (L: Float64Array, a: number, b: number, times: number): void => { const n = b - a; for (let k = 0; k < times; k++) { const was = L.slice(a, b); for (let i = 0; i < n; i++) L[a + i] = 0.5 * was[i] + 0.25 * (was[(i + 1) % n] + was[(i + n - 1) % n]) }
    // Donde un hilo se va a partir hay dos puntos en el mismo sitio
    for (let r = a; r < b; r++) { const q = r + 1 < b ? r + 1 : a, i = nodes[rays[r].node], j = nodes[rays[q].node]; if (i.thread >= 0 && i.thread === j.thread && i.bead !== j.bead) L[r] = L[q] = (L[r] + L[q]) / 2 } }
  const part = Float64Array.from(rays, (r) => r.part), given = Float64Array.from(rays, (r) => { const b = nodes[r.node].bead, f = r.out ? fingers.findIndex((f) => f.from.includes(b)) : -1; return f < 0 ? 0 : fingers[f].share })
  for (const [a, b] of rings) even(part, a, b, 24), even(given, a, b, 14)
  rays.forEach((r, k) => { if (r.out) tax[r.node] = given[k] })
  const giver = Float64Array.from(nodes, () => 0)
  if (fingers.length) for (let r = r0; r < r1; r++) { let near = 1e9, f = 0; fingers.forEach((g, k) => { const d = Math.min(Math.abs(r - g.ray), r1 - r0 - Math.abs(r - g.ray)); if (d < near) (near = d), (f = k) }); giver[rays[r].node] = f }

  // ---- caras: siempre las mismas
  const up = (r: number, k: number): number => (k === ROWS ? 2 * rays[r].node : 2 * N + r * SIDE + k), down = (r: number, k: number): number => (k === ROWS ? 2 * rays[r].node + 1 : k === 0 ? up(r, 0) : 2 * N + r * SIDE + ROWS - 1 + k), F: number[] = []
  const quad = (a: number, b: number, c: number, d: number): void => void F.push(a, b, c, a, c, d)
  // Las dos caras de la tela van partidas por la misma diagonal: por diagonales distintas se cruzarían donde está doblada
  for (const [a, b] of rings) for (let r = a; r < b; r++) { const q = r + 1 < b ? r + 1 : a; for (let k = cut[r]; k < ROWS; k++) quad(up(r, k), up(r, k + 1), up(q, k + 1), up(q, k)), quad(down(r, k), down(q, k), down(q, k + 1), down(r, k + 1)) }
  const whose = new Int32Array(nv)
  for (let i = 0; i < N; i++) whose[2 * i] = whose[2 * i + 1] = nodes[i].bead
  rays.forEach((r, k) => whose.fill(nodes[r.node].bead, 2 * N + k * SIDE, 2 * N + (k + 1) * SIDE))
  let last = beads.length
  const roots = fingers.map((f) => {
    // De un lado al otro por arriba, y vuelta por debajo
    const r = f.ray, loop = [up(r - 1, 0), up(r - 1, 1), up(r, 1), up(r + 1, 1), up(r + 1, 0), down(r + 1, 1), down(r, 1), down(r - 1, 1)], rings = f.y.length
    for (let j = 0; j < FACETS; j++) {
      const q = (j + 1) % FACETS, a = f.first, x = nearest(j) % MOUTH, y = nearest(j + 1) % MOUTH
      // Del trozo de borde, que tiene ocho puntos, al primer anillo, que tiene doce
      if (x !== y) F.push(loop[x], loop[y], a + q)
      F.push(loop[x], a + q, a + j)
      for (let m = 1; m < rings; m++) quad(a + (m - 1) * FACETS + j, a + (m - 1) * FACETS + q, a + m * FACETS + q, a + m * FACETS + j)
    }
    const tip = f.first + (rings - 1) * FACETS
    for (let j = 1; j < FACETS - 1; j++) F.push(tip, tip + j, tip + j + 1)
    f.beads.forEach((b) => (b.own = last++))
    for (let m = 0; m < rings; m++) whose.fill(f.bead[m] < 0 ? nodes[f.host].bead : f.beads[f.bead[m]].own, f.first + m * FACETS, f.first + (m + 1) * FACETS)
    return Int32Array.from(loop)
  })
  const FV = Int32Array.from(F), own: number[] = []
  for (let f = 0; f < FV.length; f += 3) if (whose[FV[f]] === whose[FV[f + 1]] && whose[FV[f]] === whose[FV[f + 2]]) own.push(f)

  for (const b of beads) {
    b.r = Math.cbrt((3 * b.volume) / (4 * Math.PI))
    b.beat = Math.sqrt((8 * s.pull) / b.r ** 3)
    const ends = b.nodes.flatMap((n) => nodes[n].neck).filter((k) => k >= 0).map((k) => necks[k])
    b.free = Math.max(...ends)
    b.first = Math.min(...ends)
    b.kick = v3.scale([dice() - 0.5, dice() - 0.5, dice() - 0.5], 0.22 * s.jet)
  }
  // Un dedo se suelta antes que lo que lo lleva
  for (const f of fingers) necks[f.root] = Math.min(necks[f.root], landing(base + f.host), ...f.from.map((b) => beads[b].first))
  for (const f of fingers) f.beads.forEach((b, k) => (b.free = Math.max(...f.necks.slice(2 * b.from, 2 * b.from + 2).map((n) => (n < 0 ? 0 : necks[n])), k ? 0 : necks[f.root])))
  const slim = nodes.map((n, i) => v3.len([0, 1, 2].map((c) => { const o = (base + i) * 3 + c; return (A1[o] + B1[o] * meet) * n.way[0] + (A2[o] + B2[o] * meet) * n.way[1] }) as Vec3))
  // Lo que se tuerce un hilo cuando se queda solo
  const w = Array.from({ length: 12 }, () => [2 * Math.PI * dice(), (9 + 9 * dice()) * (dice() < 0.5 ? -1 : 1), (9 + 9 * dice()) * (dice() < 0.5 ? -1 : 1)])
  const late = nodes.map((n) => n.when)
  const wave = (p: Vec2, c: number): number => { let v = 0; for (let k = 0; k < 4; k++) { const [f, x, y] = w[c * 4 + k]; v += Math.sin(f + x * p[0] + y * p[1]) } return v / 2 }
  return {
    bulge: s.round ? Float64Array.from(M, (_, k) => v3.len(at(X0, X0, k, 0)) / Math.sqrt(spread(k, 0))) : null, liquid: s.volume, half, holes: s.holes, meet, N, R, nv, FV, base, stations: M.length, whose, own: Int32Array.from(own), pieces: last,
    X0: Float64Array.from(X0), V0: Float64Array.from(V0), A1: Float64Array.from(A1), A2: Float64Array.from(A2), B1: Float64Array.from(B1), B2: Float64Array.from(B2), M: Float64Array.from(M),
    flat: Float64Array.from(nodes.flatMap((n) => n.p)), phi: Float64Array.from(nodes, (n) => n.phi), zeta: Float64Array.from(nodes, (n) => n.zeta), mix: Float64Array.from(nodes, (n) => mixOf(n.phi)), beadOf: Int32Array.from(nodes, (n) => n.bead), neckA: Int32Array.from(nodes, (n) => n.neck[0]), neckB: Int32Array.from(nodes, (n) => n.neck[1]),
    slow: Float64Array.from(nodes, (n) => (n.thread < 0 ? 1 : chains[n.thread].slow)), way: Float64Array.from(nodes.flatMap((n) => n.way)), slim: Float64Array.from(slim), late: Float64Array.from(late), bend: Float64Array.from(nodes.flatMap((n) => [0, 1, 2].map((c) => 0.07 * s.jet * wave(n.p, c)))),
    rayNode: Int32Array.from(rays, (r) => r.node), raySeed: Int32Array.from(rays, (r) => r.seed), rayCorner: Int32Array.from(rays, (r) => r.corner), rayOut: Uint8Array.from(rays, (r) => (r.out ? 1 : 0)), rayPart: part, tax, giver, rayBorn: Float64Array.from(rays, (r) => r.born), rayPace: Float64Array.from(rays, (r) => r.pace / r.far), rayEnd: Float64Array.from(rays, (r) => r.end), rayStop: Float64Array.from(rays, (r) => r.stop), rayHand: Float64Array.from(rays, (r) => r.hand), drift, hurry, lands: Float64Array.from(M, (_, k) => landing(k)), slide: s.floor?.slide ?? 1, foot: s.floor?.foot ?? 1e-3, rayLag: lag, du: Float64Array.from(rays.flatMap((r) => r.du)), dv: Float64Array.from(rays.flatMap((r) => r.dv)),
    necks: Float64Array.from(necks), beads, fingers, roots,
  }
}
const v3n = ([x, y]: Vec2): number => Math.hypot(x, y)
/** Qué parte de su camino lleva un agujero. Sale al paso que le toca, y acelera o frena para llegar a `end`. El borde de fuera va siempre igual. */
function opened(t: number, born: number, pace: number, end: number, out: boolean): number {
  const x = t - born
  if (x <= 0) return 0
  if (out) return Math.min(3, pace * x)
  const long = end - born, v = Math.min(pace, 1.8 / long), last = 2 / long - v
  return x < long ? x * (v + (x * (1 - v * long)) / (long * long)) : Math.min(3, 1 + last * (x - long))
}

const TOPS = Array.from({ length: ROWS + 1 }, (_, k) => { const a = (Math.PI / 2) * (k / ROWS); return [Math.cos(a), Math.sin(a)] })
const TURN = Float64Array.from({ length: 2 * FACETS }, (_, i) => { const a = Math.PI - (2 * Math.PI * (i >> 1)) / FACETS; return i & 1 ? Math.sin(a) : Math.cos(a) })
/** El borde gordo de un agujero: por dónde pasa cada fila de su canto (hacia el agujero y hacia arriba, en radios); la última ya es tela. */
const LIP = [[1.02, 0], [0.62, 0.86], [-0.4, 1], [-1.3, 0]]

/** Cuánto se ha estirado la lámina en un punto. */
function spreadOf(w: Woven, k: number, t: number): number { const u: number[] = [], v: number[] = []; for (let c = k * 3; c < k * 3 + 3; c++) u.push(w.A1[c] + w.B1[c] * t), v.push(w.A2[c] + w.B2[c] * t); return hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) }
/** Dónde está el suelo, visto desde lo que cae: a qué altura en cada momento. */
export type Ground = (t: number) => number
/** Los vértices en un instante, desde donde salió y sin contar lo que cae. `out`: dónde se escriben, desde `from`. `liquid`: cuánto tiene que haber. */
export function woven(w: Woven, t: number, out: Float64Array, from: number, liquid = w.liquid, ground: Ground | null = null, skin: Float32Array | null = null): void {
  const { N, R, base, beads } = w, P = out.subarray(from * 3, (from + w.nv) * 3), C = new Float64Array(w.nv * 3), n = w.stations, X = new Float64Array(n * 3), U = new Float64Array(n * 3), W = new Float64Array(n * 3), O = new Float64Array(n * 3), H = new Float64Array(n)
  // Donde la lámina se dobla sobre sí misma no cabe nada: ahí no engorda sin fin
  let usual = 0
  for (let k = 0; k < w.holes; k++) usual += spreadOf(w, k, t) / w.holes
  for (let k = 0; k < n; k++) {
    const o = k * 3
    const down = t - w.lands[k], te = down > 0 ? w.lands[k] + w.slide * (1 - Math.exp(-down / w.slide)) : t
    for (let c = o; c < o + 3; c++) (X[c] = w.X0[c] + w.V0[c] * te), (U[c] = w.A1[c] + w.B1[c] * te), (W[c] = w.A2[c] + w.B2[c] * te)
    if (down > 0 && ground) {
      // En el suelo frena y se tiende
      const z0 = ground(t), deep = Math.max(0, z0 - w.X0[o + 2] - w.V0[o + 2] * t), up = Math.exp(-deep / (3 * w.foot))
      X[o + 2] = z0 - 7 * w.foot * (1 - Math.exp(-deep / (7 * w.foot)))
      U[o + 2] = (w.A1[o + 2] + w.B1[o + 2] * w.lands[k]) * up
      W[o + 2] = (w.A2[o + 2] + w.B2[o + 2] * w.lands[k]) * up
    }
    const x = U[o + 1] * W[o + 2] - U[o + 2] * W[o + 1], y = U[o + 2] * W[o] - U[o] * W[o + 2], z = U[o] * W[o + 1] - U[o + 1] * W[o], J = Math.max(1e-12, hypot(x, y, z))
    O[o] = x / J
    O[o + 1] = y / J
    O[o + 2] = z / J
    H[k] = w.M[k] / Math.max(J, 0.12 * usual)
    // En redondo cabe más por fuera que por dentro: el grueso de una cáscara gorda no es el de una tela
    if (w.bulge) { const r = Math.max(1e-9, w.bulge[k] * Math.sqrt(J)); H[k] = r * Math.min(0.96, 2 * Math.sinh(Math.asinh((1.5 * H[k]) / r) / 3)) }
  }
  // Un hilo que se queda solo se tuerce, y si se estira adelgaza
  const thin = new Float64Array(N), shut = new Float64Array(N)
  for (let i = 0; i < N; i++) {
    const a = (base + i) * 3, x = (t - w.late[i] - 0.012) / 0.005, go = x < -30 ? 0 : 0.005 * (x > 30 ? x : Math.log1p(Math.exp(x)))
    if (go) for (let c = 0; c < 3; c++) X[a + c] += w.bend[i * 3 + c] * go
    if (w.neckA[i] < 0) continue
    const p = w.way[i * 2], q = w.way[i * 2 + 1], grow = (k: number): number => Math.min(1, Math.exp((t - w.necks[k]) / w.slow[i]))
    thin[i] = w.slim[i] / Math.max(1e-12, hypot(U[a] * p + W[a] * q, U[a + 1] * p + W[a + 1] * q, U[a + 2] * p + W[a + 2] * q))
    shut[i] = grow(w.neckA[i]) * (1 - w.mix[i]) + grow(w.neckB[i]) * w.mix[i]
  }
  for (const b of beads) if (b.knot) { let s = 0, c = 0, g = 0, e = 0; for (const k of b.nodes) if (w.neckA[k] >= 0) { s += thin[k]; c++; if (w.phi[k] === 1) (g += shut[k]), e++ } thin[b.mid] = s / Math.max(1, c); shut[b.mid] = e ? g / e : 0 }
  // Lo que se ha ido a los dedos
  const gone = w.fingers.map((f) => smooth(0.06, 0.7, clamp(f.pace * t, 0, 1)))
  for (let i = 0; i < N; i++) if (w.tax[i]) thin[i] *= 1 - w.tax[i] * gone[w.giver[i]]

  // Lo que se ha metido cada uno en lo de al lado
  const moved = new Float64Array(N * 2)
  for (let i = 0; i < N; i++) if (w.hurry[i] && t > w.late[i]) {
    const g = 1 - Math.exp(-w.hurry[i] * (Math.min(t, w.lands[base + i]) - w.late[i])), a = (base + i) * 3
    if (g <= 0) continue
    const p = (moved[i * 2] = g * w.drift[i * 2]), q = (moved[i * 2 + 1] = g * w.drift[i * 2 + 1])
    for (let c = 0; c < 3; c++) X[a + c] += U[a + c] * p + W[a + c] * q
  }

  // Hasta dónde ha llegado cada agujero; con eso, cuánto líquido lleva encima cada hilo y lo gordo que es
  const wide = new Float64Array(R), lip = new Float64Array(R), tube = new Float64Array(R), open = new Float64Array(R), part = new Float64Array(R), span = new Float64Array(R), D = new Float64Array(R * 3), top = new Float64Array(N), num = new Float64Array(N), den = new Float64Array(N), count = new Float64Array(N), lack = new Float64Array(N), rest = new Float64Array(N).fill(1)
  for (let r = 0; r < R; r++) {
    const i = w.rayNode[r], a = (base + i) * 3, b = w.raySeed[r] * 3, far = Math.max(1e-9, hypot(X[a] - X[b], X[a + 1] - X[b + 1], X[a + 2] - X[b + 2])), u = opened(Math.min(t, w.rayStop[r]), w.rayBorn[r], w.rayPace[r], w.rayEnd[r], !!w.rayOut[r]), f = u < 1 ? u * (1 - w.rayLag[r] * (1 - u)) : u, own = Math.max(2e-12, w.rayPart[r] * (1 + shut[i] * Math.cos(Math.PI * w.phi[i])) * thin[i]), swept = Math.min(1, f)
    part[r] = own
    span[r] = far
    open[r] = f
    lip[r] = Math.max(Math.sqrt((own * (w.rayOut[r] ? swept * Math.sqrt(swept) : swept)) / Math.PI), w.rayOut[r] ? 0.3 * H[base + i] : H[base + i])
    tube[r] = f <= 0 ? 0 : smooth(6 * lip[r], 2.3 * lip[r], far * (1 - f)) * smooth(0, 0.35, f)
    num[i] += tube[r] * own
    count[i]++
  }
  for (let r = 0; r < R; r++) {
    const i = w.rayNode[r], q = tube[r], own = Math.max(1e-6, Math.sqrt(((num[i] + (1 - q) * part[r]) * 2) / (count[i] * Math.PI))), soft = 0.35 * own, left = span[r] * (1 - open[r])
    // Lo que queda de tela, sin bajar de lo que ocupa el hilo
    wide[r] = left - own > 30 * soft ? left : own + soft * Math.log1p(Math.exp(Math.max(-40, (left - own) / soft)))
    den[i] += q * wide[r]
    lack[i] += 1 - q
    rest[i] *= 1 - q
  }
  for (let i = 0; i < N; i++) {
    const h = H[base + i], a = lack[i], b = den[i], c = (2 * num[i]) / Math.PI, full = a > 1e-6 ? (Math.sqrt(b * b + 4 * a * c) - b) / (2 * a) : c / Math.max(1e-9, b)
    top[i] = h + (1 - rest[i]) ** 2 * (Math.max(full, 1e-6) - h)
  }

  // Los vértices: en la tela, por la curva entre el hilo y el agujero; en el hilo, por su círculo
  const put = (v: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, h: number): void => { const o = v * 3; C[o] = x; C[o + 1] = y; C[o + 2] = z; P[o] = x + nx * h; P[o + 1] = y + ny * h; P[o + 2] = z + nz * h }
  // Lo que al posarse se ha doblado sobre sí mismo queda debajo de lo demás: si no, se vería su revés
  const z0 = ground ? ground(t) : -Infinity, under = new Uint8Array(ground ? w.nv : 0)
  let tops = 0
  if (ground) for (let k = 0; k < n; k++) if (t > w.lands[k]) tops += O[k * 3 + 2] * w.M[k]
  const face = (v: number, x: number, y: number, z: number, own: number): void => { const o = (from + v) * 3; skin![o] = x * own; skin![o + 1] = y * own; skin![o + 2] = z * own }
  for (let r = 0; r < R; r++) {
    const i = w.rayNode[r], a = (base + i) * 3, k0 = w.raySeed[r], b = k0 * 3, far = span[r], full = wide[r], q = tube[r], ha = H[base + i], hb = H[k0], nx = O[a], ny = O[a + 1], nz = O[a + 2], u0 = w.du[r * 2], u1 = w.du[r * 2 + 1], v0 = w.dv[r * 2], v1 = w.dv[r * 2 + 1]
    // Si su punto se ha movido, el camino es otro
    const m0 = moved[i * 2], m1 = moved[i * 2 + 1], sc = m0 || m1 ? Math.hypot(u0 + m0, u1 + m1) / Math.max(1e-9, Math.hypot(u0, u1)) : 1
    let dx = U[a] * v0 + W[a] * v1, dy = U[a + 1] * v0 + W[a + 1] * v1, dz = U[a + 2] * v0 + W[a + 2] * v1
    const e0 = (U[b] * u0 + W[b] * u1) * sc, e1 = (U[b + 1] * u0 + W[b + 1] * u1) * sc, e2 = (U[b + 2] * u0 + W[b + 2] * u1) * sc, g0 = -dx * sc, g1 = -dy * sc, g2 = -dz * sc
    let l = 1 / Math.max(1e-12, hypot(dx, dy, dz))
    dx *= l; dy *= l; dz *= l
    if (w.neckA[i] >= 0) {
      // En el hilo, a escuadra con él
      const p = w.way[i * 2], p2 = w.way[i * 2 + 1], tx = U[a] * p + W[a] * p2, ty = U[a + 1] * p + W[a + 1] * p2, tz = U[a + 2] * p + W[a + 2] * p2, j = w.rayHand[r] / Math.max(1e-12, hypot(tx, ty, tz))
      dx += q * ((ty * nz - tz * ny) * j - dx); dy += q * ((tz * nx - tx * nz) * j - dy); dz += q * ((tx * ny - ty * nx) * j - dz)
      l = 1 / Math.max(1e-12, hypot(dx, dy, dz)); dx *= l; dy *= l; dz *= l
    }
    D[r * 3] = dx; D[r * 3 + 1] = dy; D[r * 3 + 2] = dz
    const rim = lip[r], hole = Math.min(open[r], 1) * far, begun = smooth(0, 1.6 * rim, hole), nape = smooth(0, Math.max(4 * rim, 0.15 * far), hole), heel = smooth(0, Math.max(9 * rim, 0.3 * far), hole), xc = full - rim * begun
    // Donde la lámina toca el suelo, que haya una fila de puntos: si no, el pie sale a dientes
    let shore = -1, reach = 0, steep = 0
    if (z0 > -Infinity && X[a + 2] < z0 !== X[b + 2] < z0) {
      const step = far / (ROWS - 1), sea = X[b + 2] < z0, high = (f: number): number => { const f2 = f * f, f3 = f2 * f; return (2 * f3 - 3 * f2 + 1) * X[b + 2] + (f3 - 2 * f2 + f) * e2 + (3 * f2 - 2 * f3) * X[a + 2] + (f3 - f2) * g2 - z0 }
      // La primera vez que sale, desde la punta mojada: si la curva sube y baja, las demás aparecen de golpe
      let lo = sea ? 0 : 1, hi = lo
      for (let n = 1; n <= 8; n++) { const f = sea ? n / 8 : 1 - n / 8; if (high(f) >= 0) { hi = f; break } lo = f }
      for (let n = 0; n < 10; n++) { const f = (lo + hi) / 2; if (high(f) < 0) lo = f; else hi = f }
      shore = far * (1 - lo)
      reach = 0.62 * step
      // La que cae plana lo toca todo a la vez: ahí no hay línea que seguir. Y poco a poco: al tocar, la línea aparece ya a medio camino
      steep = smooth(0.5, 0.95, Math.abs(X[a + 2] - X[b + 2]) / far) * smooth(0, 3 * w.foot, z0 - Math.min(X[a + 2], X[b + 2]))
    }
    for (let k = 0; k < ROWS; k++) {
      // Hasta que se abre, las filas se reparten por la tela; el borde las va recogiendo
      const even = far * Math.min(1, (ROWS - k) / (ROWS - 1)), come = k < 2 ? begun : k === 2 ? nape : heel, x1 = Math.max(0, k > 3 ? 0.5 * Math.max(0, even * 2 + heel * (xc + rim * LIP[3][0] - 2 * even)) : k < 2 ? xc + rim * begun * LIP[k][0] : even + come * (xc + rim * LIP[k][0] - even)), x0 = shore >= 0 && x1 < far - 1e-9 && (k > 2 || hole <= 0) ? x1 + steep * (shore - x1) * Math.exp(-(((x1 - shore) / reach) ** 4)) : x1, cloth = Math.sqrt(ha * ha + clamp(x0 / far, 0, 1) * (hb * hb - ha * ha))
      const h0 = k === 0 ? 0 : (k <= 3 ? Math.max(cloth, rim * LIP[k][1] * come * come * come) : cloth) + (top[i] - ha) * Math.exp(-((x0 / Math.max(1e-9, 0.886 * top[i] * (1 + 5 * rest[i]))) ** 2)), xk = x0 + q * (full * TOPS[k][0] - x0), h = h0 + q * (top[i] * TOPS[k][1] - h0)
      const f = 1 - Math.min(xk, far) / far, f2 = f * f, f3 = f2 * f, a0 = 2 * f3 - 3 * f2 + 1, a1 = f3 - 2 * f2 + f, b0 = 3 * f2 - 2 * f3, b1 = f3 - f2, c = (1 - f) * (1 - q), v = 2 * N + r * SIDE + k
      let px = a0 * X[b] + a1 * e0 + b0 * X[a] + b1 * g0, py = a0 * X[b + 1] + a1 * e1 + b0 * X[a + 1] + b1 * g1, pz = a0 * X[b + 2] + a1 * e2 + b0 * X[a + 2] + b1 * g2
      px += q * (X[a] + dx * xk - px); py += q * (X[a + 1] + dy * xk - py); pz += q * (X[a + 2] + dz * xk - pz)
      let ox = nx + c * (O[b] - nx), oy = ny + c * (O[b + 1] - ny), oz = nz + c * (O[b + 2] - nz)
      const j = 1 / Math.max(1e-12, hypot(ox, oy, oz))
      ox *= j; oy *= j; oz *= j
      if (ground && oz * tops < 0 && t > w.lands[base + i] && t > w.lands[k0]) under[v] = under[v + (k ? ROWS - 1 : 0)] = 1
      // En la tela lisa, hacia dónde mira se sabe: sacarlo de las caras deja un pliegue por cada radio
      if (skin) { const own = (1 - q) * clamp(1.5 - (6 * Math.abs(h - cloth)) / cloth, 0, 1); if (own) { face(v, ox, oy, oz, own); if (k) face(v + ROWS - 1, -ox, -oy, -oz, own) } }
      put(v, px, py, pz, ox, oy, oz, h)
      if (k) put(v + ROWS - 1, px, py, pz, -ox, -oy, -oz, h)
    }
  }
  for (let i = 0; i < N; i++) { const a = (base + i) * 3; if (ground && O[a + 2] * tops < 0 && t > w.lands[base + i]) under[2 * i] = under[2 * i + 1] = 1; put(2 * i, X[a], X[a + 1], X[a + 2], O[a], O[a + 1], O[a + 2], top[i]); put(2 * i + 1, X[a], X[a + 1], X[a + 2], -O[a], -O[a + 1], -O[a + 2], top[i]); if (skin) { const h = H[base + i], own = rest[i] * clamp(1.5 - (6 * Math.abs(top[i] - h)) / h, 0, 1); if (own) face(2 * i, O[a], O[a + 1], O[a + 2], own), face(2 * i + 1, -O[a], -O[a + 1], -O[a + 2], own) } }
  const loose = new Float32Array(w.nv), centre = new Float64Array(w.pieces * 3)
  gather(w, t, X, O, U, W, D, P, C, loose, centre)
  stretch(w, t, X, U, W, lip, gone, P, C, loose, centre)
  whole(w, t, P, C, centre)
  // Que no falte ni sobre líquido: lo que sigue unido engorda o adelgaza un poco hasta que la cuenta sale
  const dip = new Float64Array(w.nv), seen = ground ? new Float64Array(P.length) : P, F = slack(P, C, loose), sum = volumeOf(w.FV, P, F), P0 = P.slice()
  for (let k = 0, goal = liquid, was = 0, had = 0; ; k++) {
    const by = fatten(sum, goal, k ? 3 : 1.5)
    for (let o = 0; o < P.length; o++) P[o] = P0[o] + by * F[o]
    if (!ground || !land(w, t, P, C, centre, ground, skin, from, dip) || k === 5) break
    // Lo que se tiende en el suelo pierde sitio: lo demás engorda lo que haga falta
    for (let i = 0; i < w.nv; i++) seen[i * 3] = P[i * 3], seen[i * 3 + 1] = P[i * 3 + 1], seen[i * 3 + 2] = Math.max(z0, P[i * 3 + 2] - Math.max(dip[i], under[i] ? 1.5 * w.foot : 0))
    const v = volumeOf(w.FV, seen, null)[0]
    if (Math.abs(v - liquid) < 1e-3 * liquid) break
    // De lo que se pide de más, solo una parte se nota: la que se vio la vez anterior
    const part = k ? clamp((v - had) / (goal - was), 0.15, 1) : 1
    was = goal
    had = v
    goal += (liquid - v) / part
  }
  if (!ground) return
  // Lo tendido moja: su base va un poco metida en lo que tiene debajo. Con las dos caras en el mismo sitio, la luz que pasea por la leche se perdería por ahí
  for (let i = 0; i < w.nv; i++) P[i * 3 + 2] -= Math.max(dip[i], under[i] ? 1.5 * w.foot : 0)
  // Y si aun así queda alguna cara mirando hacia abajo a ras del suelo, es de un pliegue: justo debajo, sin hacer surco
  const flat = z0 + 0.4 * w.foot, bed = z0 - 0.1 * w.foot, hide = new Uint8Array(w.nv), { FV } = w
  for (let f = 0; f < FV.length; f += 3) {
    const a = FV[f] * 3, b = FV[f + 1] * 3, c = FV[f + 2] * 3, za = P[a + 2], zb = P[b + 2], zc = P[c + 2]
    // La cara de abajo de una gota posada también mira así, y está bien
    if (za > flat || zb > flat || zc > flat || za < bed || zb < bed || zc < bed || loose[FV[f]] > 0.5) continue
    const x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = zb - za, p = P[c] - P[a], q = P[c + 1] - P[a + 1], r = zc - za, up = x * q - y * p
    if (up < -0.1 * w.foot * w.foot && up < -0.6 * hypot(y * r - z * q, z * p - x * r, up)) hide[FV[f]] = hide[FV[f + 1]] = hide[FV[f + 2]] = 1
  }
  for (let i = 0; i < w.nv; i++) if (hide[i]) P[i * 3 + 2] = Math.min(P[i * 3 + 2], z0 - 0.02 * w.foot)
}
/** Cuánto se mueve cada vértice si lo que sigue unido engorda el doble. Lo suelto, nada. */
function slack(P: Float64Array, C: Float64Array, loose: Float32Array): Float64Array {
  const F = new Float64Array(P.length)
  for (let v = 0, o = 0; v < loose.length; v++) { const j = 1 - loose[v]; for (let q = 0; q < 3; q++, o++) F[o] = j * (P[o] - C[o]) }
  return F
}
/** El volumen de una malla cerrada; con `F`, el de P + s·F: 1, s, s² y s³. */
function volumeOf(FV: Int32Array, P: Float64Array, F: Float64Array | null): [number, number, number, number] {
  let v0 = 0, v1 = 0, v2 = 0, v3 = 0
  for (let f = 0; f < FV.length; f += 3) {
    const a = FV[f] * 3, b = FV[f + 1] * 3, c = FV[f + 2] * 3, ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2]
    const x = by * cz - bz * cy, y = bz * cx - bx * cz, z = bx * cy - by * cx
    v0 += ax * x + ay * y + az * z
    if (!F) continue
    const dx = F[a], dy = F[a + 1], dz = F[a + 2], ex = F[b], ey = F[b + 1], ez = F[b + 2], fx = F[c], fy = F[c + 1], fz = F[c + 2], u = ey * fz - ez * fy, v = ez * fx - ex * fz, w = ex * fy - ey * fx
    v1 += dx * x + dy * y + dz * z + ex * (cy * az - cz * ay) + ey * (cz * ax - cx * az) + ez * (cx * ay - cy * ax) + fx * (ay * bz - az * by) + fy * (az * bx - ax * bz) + fz * (ax * by - ay * bx)
    v2 += ax * u + ay * v + az * w + bx * (fy * dz - fz * dy) + by * (fz * dx - fx * dz) + bz * (fx * dy - fy * dx) + cx * (dy * ez - dz * ey) + cy * (dz * ex - dx * ez) + cz * (dx * ey - dy * ex)
    v3 += dx * u + dy * v + dz * w
  }
  return [v0 / 6, v1 / 6, v2 / 6, v3 / 6]
}
/** Cuánto tiene que engordar lo unido (0, nada; −0.2, un quinto más flaco) para que el volumen sea ese. */
function fatten([a, b, c, d]: readonly number[], goal: number, most: number): number {
  let s = 0
  for (let i = 0; i < 12; i++) { const slope = b + s * (2 * c + 3 * s * d); if (!(slope > 1e-3 * Math.abs(goal))) break; s = clamp(s - (a + s * (b + s * (c + s * d)) - goal) / slope, -0.85, most) }
  return s
}

/** Las gotas de los hilos: cada trozo que se suelta se recoge en una bola que tiembla. */
function gather(w: Woven, t: number, X: Float64Array, O: Float64Array, U: Float64Array, W: Float64Array, D: Float64Array, P: Float64Array, C: Float64Array, loose: Float32Array, centre: Float64Array): void {
  const { beads, base, N, R, half } = w, pull = new Float64Array(N), keep = new Float64Array(N), axis = new Float64Array(N * 3), at = new Float64Array(beads.length * 3)
  const span = (a: number, b: number, t: number): number => { let d = 0; for (let c = 0; c < 3; c++) { const i = (base + a) * 3 + c, j = (base + b) * 3 + c; d += (w.X0[i] - w.X0[j] + (w.V0[i] - w.V0[j]) * t) ** 2 } return Math.max(1e-12, Math.sqrt(d)) }
  beads.forEach((b, k) => {
    if (t <= b.first) return
    const go = ramp(t - b.free, b.beat)
    for (let c = 0; c < 3; c++) { let s = 0; for (const n of b.nodes) s += X[(base + n) * 3 + c]; at[k * 3 + c] = s / b.nodes.length; centre[k * 3 + c] = at[k * 3 + c] + b.kick[c] * go }
    // Suelto, deja de estirarse. Hacia dónde está cada punta, en el plano de la lámina
    const stop = (a: number, c: number, when: number): number => (t <= when ? 1 : span(a, c, held(t, when, b.beat)) / span(a, c, t)), m = (base + b.mid) * 3, u: Vec3 = [O[m], O[m + 1], O[m + 2]]
    const own = b.nodes
    if (!b.knot) {
      const a = own[0], z = own[own.length - 1], p2 = w.way[b.mid * 2], q2 = w.way[b.mid * 2 + 1], d = v3.norm([U[m] * p2 + W[m] * q2, U[m + 1] * p2 + W[m + 1] * q2, U[m + 2] * p2 + W[m + 2] * q2]), h = stop(z, a, b.free), ta = t - w.necks[w.neckA[a]], tb = t - w.necks[w.neckB[a]]
      const p = shrunk(ta, b.beat), q = shrunk(tb, b.beat)
      for (const n of own) (keep[n] = h), axis.set(d, n * 3), (pull[n] = gathered(p, q, w.mix[n]))
      return
    }
    // El nudo no se recoge hasta que se suelta de todos sus brazos
    let knot = 1
    for (let i = 1; i < own.length; i += half) {
      const z = own[i + half - 1], when = w.necks[w.neckA[z]], x = w.flat[z * 2] - w.flat[b.mid * 2], y = w.flat[z * 2 + 1] - w.flat[b.mid * 2 + 1], d = v3.norm([U[m] * x + W[m] * y, U[m + 1] * x + W[m + 1] * y, U[m + 2] * x + W[m + 2] * y]), h = stop(z, b.mid, when), p = shrunk(t - when, b.beat)
      knot = Math.min(knot, p)
      for (let n = i; n < i + half; n++) (keep[own[n]] = h), axis.set(d, own[n] * 3), (pull[own[n]] = shrunk(t - when, b.beat))
    }
    keep[b.mid] = 1
    for (const n of own) pull[n] = knot + LOOSE_END * (pull[n] - knot) * w.phi[n]
    pull[b.mid] = knot
  })
  /** Lleva un vértice hacia su sitio en la bola. */
  const go = (v: number, i: number, k: number, x: number, y: number, z: number): void => {
    const a = (base + i) * 3, o = v * 3, c = k * 3, p = pull[i], g = keep[i], r = beads[k].r
    for (let q = 0; q < 3; q++) { const own = (X[a + q] - at[c + q]) * g, star = own + P[o + q] - X[a + q]; P[o + q] = centre[c + q] + star + p * (r * (q === 0 ? x : q === 1 ? y : z) - star); C[o + q] = centre[c + q] + (own + C[o + q] - X[a + q]) * (1 - p) }
    loose[v] = clamp(p, 0, 1)
  }
  for (let i = 0; i < N; i++) {
    const k = w.beadOf[i], b = beads[k]
    if (t <= b.first) continue
    const m = (base + b.mid) * 3, z = i === b.mid ? 0 : w.zeta[i], l = Math.sqrt(Math.max(0, 1 - z * z)), x = z * axis[i * 3], y = z * axis[i * 3 + 1], u = z * axis[i * 3 + 2]
    go(2 * i, i, k, x + l * O[m], y + l * O[m + 1], u + l * O[m + 2])
    go(2 * i + 1, i, k, x - l * O[m], y - l * O[m + 1], u - l * O[m + 2])
  }
  for (let r = 0; r < R; r++) {
    const i = w.rayNode[r], k = w.beadOf[i], b = beads[k]
    if (t <= b.first) continue
    const m = (base + b.mid) * 3, nx = O[m], ny = O[m + 1], nz = O[m + 2], ax = axis[i * 3], ay = axis[i * 3 + 1], az = axis[i * 3 + 2], hub = w.neckA[i] < 0, h = w.rayHand[r]
    let sx = D[r * 3], sy = D[r * 3 + 1], sz = D[r * 3 + 2], beta = 0
    if (!hub) {
      sx = (ay * nz - az * ny) * h; sy = (az * nx - ax * nz) * h; sz = (ax * ny - ay * nx) * h
      if (w.rayCorner[r] >= 0) {
        // El brazo sale del nudo: su lado es el del agujero que tiene ahí
        const c = w.rayCorner[r] * 3, y = D[c] * sx + D[c + 1] * sy + D[c + 2] * sz
        if (y < 0) (sx = -sx), (sy = -sy), (sz = -sz)
        beta = Math.atan2(Math.abs(y), D[c] * ax + D[c + 1] * ay + D[c + 2] * az)
      }
    }
    for (let j = 0; j < ROWS; j++) {
      const c = TOPS[j][0], u = TOPS[j][1]
      let z = hub ? 0 : w.zeta[i], l = Math.sqrt(Math.max(0, 1 - z * z))
      // Un brazo ocupa en la bola su gajo, hasta donde empieza el de al lado
      if (w.rayCorner[r] >= 0) { const a = Math.atan2(Math.sin(beta), Math.cos(beta) * c) * (Math.acos(clamp(w.zeta[i], -1, 1)) / (Math.PI / 2)); z = Math.cos(a); l = Math.sin(a) }
      const v = 2 * N + r * SIDE + j, x = z * ax + l * c * sx, y = z * ay + l * c * sy, e = z * az + l * c * sz
      go(v, i, k, x + l * u * nx, y + l * u * ny, e + l * u * nz)
      if (j) go(v + ROWS - 1, i, k, x - l * u * nx, y - l * u * ny, e - l * u * nz)
    }
  }
}

/** Los dedos: del borde, que se queda atrás, a su punta; también se parten en gotas. */
function stretch(w: Woven, t: number, X: Float64Array, U: Float64Array, W: Float64Array, lip: Float64Array, gone: number[], P: Float64Array, C: Float64Array, loose: Float32Array, centre: Float64Array): void {
  for (let k = 0; k < w.fingers.length; k++) {
    const f = w.fingers[k], a = (w.base + f.host) * 3, b = f.spot * 3, p = w.way[f.host * 2], q = w.way[f.host * 2 + 1]
    // Aunque su borde haya llegado al suelo y se quede atrás, el dedo sigue por donde iba
    const old = Math.max(0, t - w.late[f.host] - 0.012), down = t > Math.min(w.lands[w.base + f.host], w.lands[f.spot]), at = (c: number): number => (down ? w.X0[a + c] + w.V0[a + c] * t + w.bend[f.host * 3 + c] * old : X[a + c]), to = (c: number): number => (down ? w.X0[b + c] + w.V0[b + c] * t : X[b + c]), x = at(0), y = at(1), z = at(2)
    drawn(w, f, w.roots[k], t, x, y, z, to(0) - x, to(1) - y, to(2) - z, -(U[a] * p + W[a] * q), -(U[a + 1] * p + W[a + 1] * q), -(U[a + 2] * p + W[a + 2] * q), gone[k], lip[f.ray], P, C, loose, centre)
  }
}
/** Por dónde sale un dedo del borde, en partes del camino hasta la punta. Un poco más allá de donde llega la tela: ahí el borde hace pico. */
function leaves(f: Finger, lag: number, t: number): number { const u = clamp(f.pace * t, 0, 1); return Math.min(0.96, (1 - u * (1 - lag * (1 - u))) * f.ratio + 0.11 * smooth(0, 0.12, u)) }
/** Un dedo: desde (x, y, z), hacia (lx, ly, lz); (sx, sy, sz), por dónde sigue el borde. */
function drawn(w: Woven, f: Finger, loop: Int32Array, t: number, x: number, y: number, z: number, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, grown: number, rim: number, P: Float64Array, C: Float64Array, loose: Float32Array, centre: Float64Array): void {
  const { necks } = w, whole = Math.max(1e-9, hypot(lx, ly, lz)), dx = lx / whole, dy = ly / whole, dz = lz / whole, count = f.y.length
  let fx = 0, fy = 0, fz = 0
  for (let j = 0; j < MOUTH; j++) { const v = loop[j] * 3; fx += P[v] / MOUTH; fy += P[v + 1] / MOUTH; fz += P[v + 2] / MOUTH }
  // Lo que más sobresale del trozo de borde: el dedo empieza de ahí para fuera
  let brow = 0
  for (let j = 0; j < MOUTH; j++) { const v = loop[j] * 3; brow = Math.max(brow, (P[v] - fx) * dx + (P[v + 1] - fy) * dy + (P[v + 2] - fz) * dz) }
  // De lado, por el borde; y hacia arriba
  const along = sx * dx + sy * dy + sz * dz
  sx -= along * dx; sy -= along * dy; sz -= along * dz
  const one = 1 / Math.max(1e-12, hypot(sx, sy, sz))
  sx *= one; sy *= one; sz *= one
  const ux = sy * dz - sz * dy, uy = sz * dx - sx * dz, uz = sx * dy - sy * dx
  const lag = w.rayLag[f.ray], start = leaves(f, lag, t), base = clamp(((fx - x) * dx + (fy - y) * dy + (fz - z) * dz + brow) / whole, 0, 1), long = Math.max(1e-6, (1 - start) * whole), area = (f.volume * grown) / (Math.PI * Math.max(long, 4 * rim)), wave = 0.3 * long, foot = f.y[FOOT.length - 1], l0 = loop[0] * 3, l6 = loop[MOUTH / 2] * 3, grip = 0.5 * hypot(P[l6] - P[l0], P[l6 + 1] - P[l0 + 1], P[l6 + 2] - P[l0 + 2])
  // Del punto en que la línea del dedo cruza el borde al centro del trozo del que sale
  const cut = (fx - x) * dx + (fy - y) * dy + (fz - z) * dz, offx = fx - x - cut * dx, offy = fy - y - cut * dy, offz = fz - z - cut * dz
  for (let m = 0; m < count; m++) {
    const h = f.y[m], bead = f.bead[m], phi = f.phi[m], mix = mixOf(phi), na = necks[f.necks[2 * m]], nb = f.necks[2 * m + 1] < 0 ? -1 : necks[f.necks[2 * m + 1]], ring = f.first + m * FACETS
    // Suelto, se queda en el trozo de dedo en que estaba
    const free = bead < 0 ? necks[f.root] : f.beads[bead].free, beat = bead < 0 ? 1 / f.slow : f.beads[bead].beat, from = leaves(f, lag, held(t, free, beat)), s = from + (1 - from) * h, root = from + (1 - from) * foot, reach = Math.max(1e-9, (root - base) * whole), away = bead < 0 ? Math.min(FOOT[m], (RISE[m] * grip) / reach) : 1, q = bead < 0 ? base + away * Math.max(0, root - base) : s, bow = 4 * s * (1 - s) * wave
    // Donde nace, centrado en su trozo de borde aunque la punta tire de lado
    const lean = t * (bead < 0 ? away * foot : h), stay = bead < 0 ? (1 - away) * (1 - away) : 0, flare = bead < 0 ? (1 - away) * Math.exp((-away * reach) / Math.max(1e-9, 0.45 * grip)) : 0, px = x + q * lx + f.bow[0] * bow + f.veer[0] * lean + stay * offx, py = y + q * ly + f.bow[1] * bow + f.veer[1] * lean + stay * offy, pz = z + q * lz + f.bow[2] * bow + f.veer[2] * lean + stay * offz
    const tight = Math.min(1, Math.exp((t - na) / f.slow)) * (1 - mix) + (nb < 0 ? 0.2 : Math.min(1, Math.exp((t - nb) / f.slow))) * mix, r = Math.max(1e-6, Math.sqrt(area * (1.75 - 1.4 * h) * Math.max(0, 1 + tight * Math.cos(Math.PI * phi))))
    if (bead >= 0) {
      const near = shrunk(t - na, beat)
      // La punta es ya media bola; del centro para atrás, lo que se haya soltado
      pulls[m] = nb < 0 ? near + (1 - near) * smooth(-1, 0, phi) : gathered(near, shrunk(t - nb, beat), mix)
      for (let j = 0; j < FACETS; j++) {
        const c = r * TURN[2 * j], u = r * TURN[2 * j + 1], v = (ring + j) * 3
        C[v] = px; C[v + 1] = py; C[v + 2] = pz
        P[v] = px + c * sx + u * ux; P[v + 1] = py + c * sy + u * uy; P[v + 2] = pz + c * sz + u * uz
      }
      continue
    }
    // El muñón vuelve al borde: una tapa casi lisa
    const back = clamp(shrunk(t - free, beat), 0, 1), turn = (Math.PI / 2) * phi, dome = Math.max(1e-3, Math.cos(turn)), lift = 0.5 * rim * Math.sin(turn)
    for (let j = 0; j < FACETS; j++) {
      const c = r * TURN[2 * j], u = r * TURN[2 * j + 1], v = (ring + j) * 3, g = (j * MOUTH) / FACETS, i = Math.floor(g), l = loop[i] * 3, l2 = loop[(i + 1) % MOUTH] * 3, k = g - i, ex = P[l] + k * (P[l2] - P[l]) - fx, ey = P[l + 1] + k * (P[l2 + 1] - P[l + 1]) - fy, ez = P[l + 2] + k * (P[l2 + 2] - P[l + 2]) - fz, ox = c * sx + u * ux, oy = c * sy + u * uy, oz = c * sz + u * uz
      C[v] = px + back * (fx + ex * dome + dx * lift - px); C[v + 1] = py + back * (fy + ey * dome + dy * lift - py); C[v + 2] = pz + back * (fz + ez * dome + dz * lift - pz)
      P[v] = C[v] + (ox + flare * (ex - brow * dx - ox)) * (1 - back); P[v + 1] = C[v + 1] + (oy + flare * (ey - brow * dy - oy)) * (1 - back); P[v + 2] = C[v + 2] + (oz + flare * (ez - brow * dz - oz)) * (1 - back)
      loose[ring + j] = back
    }
  }
  for (let b = 0; b < f.beads.length; b++) {
    const g = f.beads[b], r = g.r * Math.cbrt(Math.max(1e-6, grown)), go = ramp(t - g.free, g.beat), k = g.own * 3
    let cx = 0, cy = 0, cz = 0
    for (let m = g.from; m < g.from + BITS; m++) { const v = (f.first + m * FACETS) * 3; cx += C[v] / BITS; cy += C[v + 1] / BITS; cz += C[v + 2] / BITS }
    const kx = cx + g.kick[0] * go, ky = cy + g.kick[1] * go, kz = cz + g.kick[2] * go
    centre[k] = kx; centre[k + 1] = ky; centre[k + 2] = kz
    for (let m = g.from; m < g.from + BITS; m++) {
      const e = f.zeta[m] * r, l = Math.sqrt(Math.max(0, 1 - f.zeta[m] * f.zeta[m])) * r, p = pulls[m], free = clamp(p, 0, 1)
      for (let j = 0; j < FACETS; j++) {
        const c = l * TURN[2 * j], u = l * TURN[2 * j + 1], i = f.first + m * FACETS + j, v = i * 3, qx = P[v] - cx, qy = P[v + 1] - cy, qz = P[v + 2] - cz
        P[v] = kx + qx + p * (e * dx + c * sx + u * ux - qx); P[v + 1] = ky + qy + p * (e * dy + c * sy + u * uy - qy); P[v + 2] = kz + qz + p * (e * dz + c * sz + u * uz - qz)
        C[v] = kx + (C[v] - cx) * (1 - p); C[v + 1] = ky + (C[v + 1] - cy) * (1 - p); C[v + 2] = kz + (C[v + 2] - cz) * (1 - p)
        loose[i] = free
      }
    }
  }
}
const pulls = new Float64Array(256)

/** Cada gota suelta, con el líquido que se llevó. */
function whole(w: Woven, t: number, P: Float64Array, C: Float64Array, centre: Float64Array): void {
  const { FV, own, whose, nv } = w, size = new Float64Array(w.pieces), grow = new Float64Array(w.pieces).fill(1)
  const out = new Uint8Array(w.pieces)
  w.beads.forEach((b, k) => { if (t > b.free) out[k] = 1 })
  for (const f of w.fingers) for (const b of f.beads) if (t > b.free) out[b.own] = 1
  for (let i = 0; i < own.length; i++) { const f = own[i], k = whose[FV[f]]; if (out[k]) size[k] += wedge(P, FV[f] * 3, FV[f + 1] * 3, FV[f + 2] * 3) }
  const fix = (k: number, b: { free: number; beat: number; volume: number }): void => { const g = smooth(0, 0.7, (t - b.free) * b.beat); if (g > 0 && size[k] > 0) grow[k] = 1 + g * (clamp(Math.cbrt((6 * b.volume) / size[k]), 0.6, 1.6) - 1) }
  w.beads.forEach((b, k) => fix(k, b))
  for (const f of w.fingers) for (const b of f.beads) fix(b.own, b)
  for (let v = 0; v < nv; v++) { const k = whose[v], g = grow[k]; if (g !== 1) for (let q = 0, o = v * 3; q < 3; q++) { const c = centre[k * 3 + q]; P[o + q] = c + g * (P[o + q] - c); C[o + q] = c + g * (C[o + q] - c) } }
}
/** Dónde está una gota suelta: su centro en cualquier momento, desde que se soltó. */
function pathOf(w: Woven, k: number): { free: number; r: number; at: (t: number) => Vec3 } | null {
  const mean = (L: Float64Array, list: readonly number[]): Vec3 => [0, 1, 2].map((c) => list.reduce((s, n) => s + L[(w.base + n) * 3 + c], 0) / list.length) as Vec3
  const b = w.beads[k]
  if (b) {
    const x = mean(w.X0, b.nodes), v = mean(w.V0, b.nodes)
    return { free: b.free, r: b.r, at: (t) => { const go = ramp(t - b.free, b.beat); return [0, 1, 2].map((c) => x[c] + v[c] * t + b.nodes.reduce((s, n) => s + w.bend[n * 3 + c] * Math.max(0, t - w.late[n] - 0.012), 0) / b.nodes.length + b.kick[c] * go) as Vec3 } }
  }
  for (const f of w.fingers) for (const g of f.beads) if (g.own === k) {
    // Va por la línea del dedo, siempre a la misma altura
    const a = (w.base + f.host) * 3, z = f.spot * 3, lag = w.rayLag[f.ray], from = leaves(f, lag, held(NEVER, g.free, g.beat)), late = w.late[f.host] + 0.012
    let h = 0, arc = 0, far = 0
    for (let m = g.from; m < g.from + BITS; m++) { const s = from + (1 - from) * f.y[m]; h += s / BITS; arc += (4 * s * (1 - s)) / BITS; far += f.y[m] / BITS }
    return { free: g.free, r: g.r, at: (t) => {
      const go = ramp(t - g.free, g.beat), old = Math.max(0, t - late), p = [0, 1, 2].map((c) => w.X0[a + c] + w.V0[a + c] * t + w.bend[f.host * 3 + c] * old), l = [0, 1, 2].map((c) => w.X0[z + c] + w.V0[z + c] * t - p[c]) as Vec3, wave = 0.3 * (1 - leaves(f, lag, t)) * v3.len(l)
      return [0, 1, 2].map((c) => p[c] + l[c] * h + f.bow[c] * arc * wave + f.veer[c] * far * t + g.kick[c] * go) as Vec3
    } }
  }
  return null
}
/** De cada gota, cuándo llega al suelo. */
const landings = new WeakMap<Woven, Float64Array>()
function touches(w: Woven, ground: Ground): Float64Array {
  let l = landings.get(w)
  if (!l) {
    l = new Float64Array(w.pieces).fill(NEVER)
    for (let k = 0; k < w.pieces; k++) {
      const p = pathOf(w, k)
      if (!p || p.free >= NEVER) continue
      const over = (t: number): number => p.at(t)[2] - p.r - ground(t)
      let a = p.free, b = p.free + 0.02
      if (over(a) <= 0) { l[k] = a; continue }
      while (over(b) > 0 && b < p.free + 6) (a = b), (b += 0.05)
      if (over(b) > 0) continue
      for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m }
      l[k] = b
    }
    landings.set(w, l)
  }
  return l
}
/** El último momento en que cae algo. */
export const lastLanding = (w: Woven, ground: Ground): number => touches(w, ground).reduce((n, t) => (t < NEVER ? Math.max(n, t) : n), 0)
/** Lo que llega al suelo: una gota se aplasta y se queda, con el líquido que llevaba; lo que aún va unido se tiende encima. */
function land(w: Woven, t: number, P: Float64Array, C: Float64Array, centre: Float64Array, ground: Ground, skin: Float32Array | null, from: number, dip: Float64Array): boolean {
  const when = touches(w, ground), z0 = ground(t)
  let any = false
  /** De cada gota que ya ha llegado: si lo ha hecho, dónde, lo aplastada que está y lo que medía. */
  const flats = new Float64Array(6 * w.pieces)
  for (let k = 0; k < w.pieces; k++) if (t > when[k]) {
    const p = pathOf(w, k)!, x = t - when[k], c = p.at(when[k]), v = v3.scale(v3.sub(c, p.at(when[k] - 1e-3)), 1000), slide = 0.012 * (1 - Math.exp(-x / 0.012))
    // Se abre en unos milisegundos y se queda en un botón un poco bombeado
    const fast = Math.max(0.2, Math.abs(v[2])), flat = 0.26 + 0.74 * Math.exp((-x * fast) / (1.1 * p.r))
    // La que ya estaba tendida cuando se soltó no cae: se recoge ahí
    const lying = when[k] <= p.free
    flats[k * 6] = lying ? smooth(0, 0.012, x) : 1; flats[k * 6 + 1] = c[0] + v[0] * slide; flats[k * 6 + 2] = c[1] + v[1] * slide; flats[k * 6 + 3] = lying ? 0.26 : flat; flats[k * 6 + 4] = p.r; flats[k * 6 + 5] = 1
  }
  // Donde se apoya lo que sigue unido, el líquido sube un poco por él
  const foot = new Float64Array(w.pieces).fill(w.foot), part = (k: number, free: number): void => void (t > free && (foot[k] *= 1 - smooth(0, 0.008, t - free)))
  w.beads.forEach((b, k) => part(k, b.free))
  for (const f of w.fingers) for (const b of f.beads) part(b.own, b.free)
  for (let i = 0; i < w.nv; i++) {
    const o = i * 3, k = w.whose[i]
    const x = P[o], y = P[o + 1], z = P[o + 2], off = z - C[o + 2], low = z0 + Math.abs(off), e = foot[k], over = C[o + 2] - low
    if (over < 6 * e) ((e > 1e-7 && skin ? skin.fill(0, (from + i) * 3, (from + i) * 3 + 3) : 0), P[o + 2] = low + off + (e > 1e-7 ? e * Math.log1p(Math.exp(Math.max(-40, over / e))) : Math.max(0, over))), (any = true)
    const long = hypot(x - C[o], y - C[o + 1], off), down = off < 0 && long > 1e-9 ? off / long : 0, deep = 1.5 * w.foot
    dip[i] = down && over < 6 * w.foot ? deep * down * down * Math.exp(-Math.max(0, P[o + 2] - z0) / w.foot) : 0
    if (!flats[k * 6 + 5]) continue
    const h = flats[k * 6 + 3], wide = 1 / Math.sqrt(h), g = flats[k * 6]
    any = true
    P[o] += g * (flats[k * 6 + 1] + (x - centre[k * 3]) * wide - P[o])
    P[o + 1] += g * (flats[k * 6 + 2] + (y - centre[k * 3 + 1]) * wide - P[o + 1])
    P[o + 2] += g * (z0 + Math.max(0, z - centre[k * 3 + 2] + flats[k * 6 + 4]) * h - P[o + 2])
    const r = flats[k * 6 + 4]
    dip[i] += g * ((z < centre[k * 3 + 2] ? Math.min(deep, r) * (1 - h) * Math.exp(-Math.max(0, z - centre[k * 3 + 2] + r) / (0.15 * r)) : 0) - dip[i])
  }
  return any
}
