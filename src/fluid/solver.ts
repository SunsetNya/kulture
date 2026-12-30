// Líquidos que se mueven: caen, llenan, salpican y se aquietan. El agua son partículas que llevan su velocidad y cómo gira alrededor
// (APIC); en cada paso la dejan en una rejilla, que la corrige para que no se comprima, y la recogen. Las paredes no se redondean a la
// rejilla: de cada cara se mide cuánto está abierta, y una partícula no cruza una pared por fina que sea.
//
// Metros, segundos. Una celda llena lleva ocho partículas.

import { type Vec3, v3 } from "../math/vec.ts"
import { CONTACTS, type Collider, DEPTH, contactsOf } from "../cloth/collider.ts"
import { Probe } from "../query/probe.ts"
import { type Sway, push as swing } from "./sway.ts"
import { type Mover, type Solid, solidOf } from "./mover.ts"

/** Un chorro: por dónde sale, hacia dónde, lo gordo que es, a qué velocidad y entre qué segundos. */
export type Tap = { readonly at: Vec3; readonly dir: Vec3; readonly radius: number; readonly speed: number; readonly from: number; readonly to: number }
export type FlowJob = {
  /** La caja en la que se calcula y el lado de sus celdas. Lo que se sale de ella se pierde. */
  readonly lo: Vec3
  readonly hi: Vec3
  readonly h: number
  readonly walls: Collider | null
  readonly gravity: Vec3
  /** Si las paredes son las de algo que se mueve: lo que nota en cada instante lo que va dentro, en vez de la gravedad, y desde qué punto se miden sus giros. */
  readonly sway?: { readonly at: (t: number) => Sway; readonly mid: Vec3 }
  /** Viscosidad en m²/s: agua 1e-6, aceite 8e-5, miel 7e-3. */
  readonly thick: number
  /** Lo que se agarra a lo que moja, además de lo que frena por ser espeso: qué parte de la velocidad pierde por segundo junto a una pared (en exponente). */
  readonly grip?: number
  readonly taps: readonly Tap[]
  /** Lo que se mueve por dentro: una cuchara, un hielo que cae. */
  readonly movers?: readonly Mover[]
  /** Lo que llega de otra parte cayendo por el aire: de una jarra que se inclina. Por orden de cuándo sale. Hasta la caja, cae sin más. */
  readonly drops?: readonly Loose[]
  /** Contar también a qué velocidad va cada partícula en cada fotograma: para el desenfoque, o para que un juego la mueva entre dos. */
  readonly swift?: boolean
  /** Contar también lo que se sale de la caja: cuándo, por dónde y a qué velocidad. */
  readonly tell?: boolean
  /** El líquido que ya hay al empezar: puntos separados media celda. */
  readonly start?: ArrayLike<number>
  /** Desde cuándo se va aquietando, y cuánto: qué parte de la velocidad pierde por segundo (en exponente). */
  readonly calm?: { readonly from: number; readonly rate: number }
  readonly seconds: number
  readonly fps: number
}
export type Loose = { readonly born: number; readonly p: Vec3; readonly v: Vec3 }
export type FlowResult = { /** Las partículas de cada fotograma. */ readonly frames: Float32Array[]; /** Con `swift`, la velocidad de cada una. */ readonly speeds?: Float32Array[]; readonly left: Loose[]; readonly stats: { readonly particles: number; readonly lost: number; readonly steps: number; readonly speed: number; readonly still: boolean } }

/** Lo que cabe en una celda de partícula, en partes de su volumen. */
export const PER_CELL = 8
/** Qué parte de lo que está apretado de más se suelta en cada paso. */
const CROWD = 0.1
/** Lo menos que se da por paso al soltarlo, en segundos: en uno casi nulo saldría disparado. */
const LEAST = 0.004
/** Hasta dónde mira cada celda para saber cuánta agua tiene alrededor, en celdas: sus vecinas enteras. */
const REACH = 1.5
/** Lo que suma ahí el agua si está todo lleno, por cada celda de volumen; y qué parte queda a este lado de un plano a tantas celdas del centro. */
const WHOLE = 4 * Math.PI * REACH ** 3 * (1 / 3 - 2 / 5 + 1 / 7)
const SHARES = ((): Float64Array => {
  // Cada rodaja del círculo, integrada: π·R²·(1−u²)³/3
  const n = 512, out = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) { const u = (2 * (i - 0.5)) / n - 1; out[i] = out[i - 1] + (1 - u * u) ** 3 }
  return out.map((v) => v / out[n])
})()
const share = (d: number): number => { const x = Math.max(0, Math.min(1, (d / REACH + 1) / 2)) * 512, i = Math.min(511, Math.floor(x)); return SHARES[i] + (SHARES[i + 1] - SHARES[i]) * (x - i) }
/** Al revés: con esa parte llena, a cuántas celdas del centro está la superficie; dentro del agua, en negativo. */
const levelAt = (part: number): number => {
  if (part >= 1) return -REACH
  let a = 0, b = 512
  while (b - a > 1) { const m = (a + b) >> 1; if (SHARES[m] <= part) a = m; else b = m }
  return -((2 * (a + (part - SHARES[a]) / Math.max(1e-12, SHARES[b] - SHARES[a]))) / 512 - 1) * REACH
}
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

export function flow(job: FlowJob): FlowResult {
  const { h, lo } = job, nx = Math.max(4, Math.ceil((job.hi[0] - lo[0]) / h)), ny = Math.max(4, Math.ceil((job.hi[1] - lo[1]) / h)), nz = Math.max(4, Math.ceil((job.hi[2] - lo[2]) / h)), X = nx + 1, Y = ny + 1, XY = X * Y, N = XY * (nz + 1), inv = 1 / h
  const wall = wallsOf(job, nx, ny, nz)
  // Lo que se mueve tapa caras por donde pasa y las empuja: de cada una, lo que queda abierto, lo que mete o saca y a qué velocidad va lo que tapa
  const solids = (job.movers ?? []).map((m) => solidOf(m, h)).filter((x): x is Solid => x !== null), stirred = solids.length > 0, open = stirred ? wall.open.map((o) => o.slice()) : wall.open, table = (v = 0): Float32Array => (stirred ? new Float32Array(N).fill(v) : new Float32Array(0)), flux = [table(), table(), table()], drag = [table(), table(), table()], away = table(1e9), about = stirred ? (o: number): number => Math.min(wall.sd[o], away[o]) : (o: number): number => wall.sd[o]
  const strides0 = [1, X, XY]
  let spots: number[] = [], swift = 0
  const us: Vec3 = [0, 0, 0]
  function stir(from: number, to: number): void {
    for (const o of spots) { away[o] = 1e9; for (let c = 0; c < 3; c++) (open[c][o] = wall.open[c][o]), (flux[c][o] = drag[c][o] = 0) }
    spots = []
    swift = 0
    for (const s of solids) {
      s.set(from, to)
      for (let e = 0; e < 8; e++) { s.speed(e & 1 ? s.hi[0] : s.lo[0], e & 2 ? s.hi[1] : s.lo[1], e & 4 ? s.hi[2] : s.lo[2], us); swift = Math.max(swift, Math.hypot(us[0], us[1], us[2])) }
      const a = [0, 1, 2].map((c) => Math.max(1, Math.floor((s.lo[c] - lo[c]) * inv))), b = [0, 1, 2].map((c) => Math.min([nx, ny, nz][c] - 1, Math.ceil((s.hi[c] - lo[c]) * inv)))
      for (let k = a[2]; k <= b[2]; k++) for (let j = a[1]; j <= b[1]; j++) for (let i = a[0]; i <= b[0]; i++) {
        const o = i + X * j + XY * k, x = lo[0] + (i + 0.5) * h, y = lo[1] + (j + 0.5) * h, z = lo[2] + (k + 0.5) * h, d = s.far(x, y, z)
        if (d >= 2.4 * h) continue
        if (away[o] === 1e9) spots.push(o)
        away[o] = Math.min(away[o], d)
        if (d < 0) {
          // Con el centro dentro, cerrada por todas partes: si no, el agua se iría por media cara hacia donde no hay sitio
          for (let c = 0; c < 3; c++) for (const f of [o, o + strides0[c]]) {
            const up = f === o ? -0.5 * h : 0.5 * h
            s.speed(c === 0 ? x + up : x, c === 1 ? y + up : y, c === 2 ? z + up : z, us)
            if (away[f] === 1e9 && f !== o) spots.push(f)
            open[c][f] = 0; flux[c][f] = wall.open[c][f] * us[c]; drag[c][f] = us[c]
          }
          continue
        }
        if (d >= 1.1 * h) continue
        for (let c = 0; c < 3; c++) {
          const fx = c === 0 ? x - 0.5 * h : x, fy = c === 1 ? y - 0.5 * h : y, fz = c === 2 ? z - 0.5 * h : z, shut = 0.5 - s.far(fx, fy, fz) * inv
          if (shut <= 0) continue
          const left = wall.open[c][o] * (1 - Math.min(1, shut))
          if (left >= open[c][o]) continue
          s.speed(fx, fy, fz, us)
          open[c][o] = left; flux[c][o] = (wall.open[c][o] - left) * us[c]; drag[c][o] = us[c]
        }
      }
    }
  }
  // Partículas: sitio, velocidad y cómo cambia alrededor (nueve números)
  let cap = 4096, n = 0, lost = 0
  let P = new Float64Array(cap * 3), V = new Float64Array(cap * 3), C = new Float64Array(cap * 9)
  const add = (x: number, y: number, z: number, vx: number, vy: number, vz: number): void => {
    if (n === cap) { cap *= 2; const p = new Float64Array(cap * 3), v = new Float64Array(cap * 3), c = new Float64Array(cap * 9); p.set(P); v.set(V); c.set(C); (P = p), (V = v), (C = c) }
    P[n * 3] = x; P[n * 3 + 1] = y; P[n * 3 + 2] = z
    V[n * 3] = vx; V[n * 3 + 1] = vy; V[n * 3 + 2] = vz
    C.fill(0, n * 9, n * 9 + 9)
    n++
  }
  // Lo que ya hay al empezar, separado de las paredes: un líquido se dibuja metido unas décimas en su vaso
  // Y sin lo que ocupa ya una cuchara metida
  if (stirred) stir(0, 1e-3)
  if (job.start) for (let i = 0; i + 2 < job.start.length; i += 3) {
    let p: Vec3 = [job.start[i], job.start[i + 1], job.start[i + 2]]
    if (stirred && solids.some((s) => s.far(p[0], p[1], p[2]) < 0)) continue
    const t = new Float64Array(6 * CONTACTS), k = job.walls ? contactsOf(job.walls, p[0], p[1], p[2], 0.25 * h, t, 0) : 0
    if (k && DEPTH[0] < 0.12 * h) p = [0, 1, 2].map((c) => t[c] + t[c + 3] * 0.12 * h) as Vec3
    if (!k || DEPTH[0] > -0.25 * h) add(p[0], p[1], p[2], 0, 0, 0)
  }
  // La rejilla: una velocidad por cara, en tres tablas del mismo tamaño; `W`, lo que pesa lo que ha llegado
  const U = [0, 1, 2].map(() => new Float64Array(N)), W = [0, 1, 2].map(() => new Float64Array(N)), known = [0, 1, 2].map(() => new Uint8Array(N))
  const count = new Uint16Array(N), dense = new Float64Array(N), phi = new Float64Array(N), slot = new Int32Array(N).fill(-1), p = new Float64Array(N)
  const strides = [1, X, XY]
  let cells = new Int32Array(1024), m = 0, wet = new Int32Array(0), w = 0, rim = new Int32Array(1024), edges = 0, queue = new Int32Array(4096), stamp = 0
  let zone = [nx, ny, nz, 0, 0, 0], range = [0, N]
  const front = new Uint8Array(N), seen = new Int32Array(N)
  const poured = job.taps.map(() => 0), tmp = new Float64Array(6 * CONTACTS), V1 = (h * h * h) / PER_CELL
  const frames: Float32Array[] = [], total = Math.round(job.seconds * job.fps), g = job.gravity
  let time = 0, steps = 0, fast = 0

  type Drop = { tap: number; r: number; turn: number; born: number } | Loose
  const flying: Drop[] = [], mouths = job.taps.map(({ dir: d }) => { const a: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], u = v3.norm(v3.cross(a, d)); return { u, w: v3.cross(d, u) } })
  /** Dónde está y a qué velocidad va algo de un chorro que cae sin tocar nada. Al acelerar, el chorro se afina: pasa lo mismo por todas partes. */
  const flight = (f: Drop, now: number): [number, number, number, number, number, number] => {
    if ("p" in f) { const s = now - f.born, { p, v } = f; return [p[0] + v[0] * s + 0.5 * g[0] * s * s, p[1] + v[1] * s + 0.5 * g[1] * s * s, p[2] + v[2] * s + 0.5 * g[2] * s * s, v[0] + g[0] * s, v[1] + g[1] * s, v[2] + g[2] * s] }
    const { tap: t, r, turn, born } = f
    const tap = job.taps[t], { u, w } = mouths[t], s = Math.max(0, now - born), v = [0, 1, 2].map((c) => tap.dir[c] * tap.speed + g[c] * s), thin = r * Math.sqrt(tap.speed / Math.max(1e-9, Math.hypot(v[0], v[1], v[2]))), x = thin * Math.cos(turn), y = thin * Math.sin(turn)
    return [0, 1, 2].map((c) => tap.at[c] + tap.dir[c] * tap.speed * s + 0.5 * g[c] * s * s + u[c] * x + w[c] * y).concat(v) as [number, number, number, number, number, number]
  }
  /** ¿Puede seguir cayendo por ahí? No, si hay una pared cerca o agua que va a otra velocidad. */
  const free = (x: number, y: number, z: number, vx?: number, vy = 0, vz = 0): boolean => {
    const i = Math.floor((x - lo[0]) * inv), j = Math.floor((y - lo[1]) * inv), k = Math.floor((z - lo[2]) * inv)
    if (i < 2 || j < 2 || k < 2 || i > nx - 3 || j > ny - 3 || k > nz - 3) return false
    const o = i + X * j + XY * k
    if (about(o) < 0.9 * h) return false
    if (vx === undefined || !steps || !count[o]) return true
    const a = at(0, x, y, z) - vx, b = at(1, x, y, z) - vy, c = at(2, x, y, z) - vz
    return a * a + b * b + c * c < 0.04 * (vx * vx + vy * vy + vz * vz)
  }
  /** Las tres tablas de una velocidad, en un punto. */
  const at = (axis: number, x: number, y: number, z: number): number => {
    const fx = (x - lo[0]) * inv - (axis === 0 ? 0 : 0.5), fy = (y - lo[1]) * inv - (axis === 1 ? 0 : 0.5), fz = (z - lo[2]) * inv - (axis === 2 ? 0 : 0.5)
    let i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz)
    i = i < 0 ? 0 : i > nx - 1 ? nx - 1 : i; j = j < 0 ? 0 : j > ny - 1 ? ny - 1 : j; k = k < 0 ? 0 : k > nz - 1 ? nz - 1 : k
    const a = fx - i, b = fy - j, c = fz - k, o = i + X * j + XY * k, T = U[axis]
    return (1 - c) * ((1 - b) * ((1 - a) * T[o] + a * T[o + 1]) + b * ((1 - a) * T[o + X] + a * T[o + X + 1])) + c * ((1 - b) * ((1 - a) * T[o + XY] + a * T[o + XY + 1]) + b * ((1 - a) * T[o + XY + X] + a * T[o + XY + X + 1]))
  }

  const left: Loose[] = [], drops = job.drops ?? []
  let next = 0
  /** Lo que viene de fuera y aún no ha llegado a la caja. */
  const beyond = (x: number, y: number, z: number): boolean => { const i = (x - lo[0]) * inv, j = (y - lo[1]) * inv, k = (z - lo[2]) * inv; return i < 3 || j < 3 || k < 3 || i > nx - 3 || j > ny - 3 || k > nz - 3 }
  const step = (dt: number): void => {
    steps++
    while (next < drops.length && drops[next].born <= time + dt) flying.push(drops[next++])
    // Sale lo que toque de cada chorro, repartido por su boca y por lo que avanza en el paso
    job.taps.forEach((tap, t) => {
      const on = Math.max(0, Math.min(tap.to, time + dt) - Math.max(tap.from, time)), want = poured[t] + (Math.PI * tap.radius * tap.radius * tap.speed * on) / V1
      for (let i = Math.floor(poured[t]); i < Math.floor(want); i++) flying.push({ tap: t, r: tap.radius * Math.sqrt(((i * 0.7548776662) % 1) * 0.96 + 0.02), turn: i * GOLDEN, born: time + dt * (1 - (i + 1 - poured[t]) / Math.max(1e-9, want - poured[t])) })
      poured[t] = want
    })
    // Mientras caen sin tocar nada van por su sitio exacto; al llegar a algo pasan a ser agua como la demás
    let still = 0
    for (const f of flying) {
      const [x, y, z, vx, vy, vz] = flight(f, time)
      if ("p" in f && beyond(x, y, z)) { if (z > lo[2] + 3 * h) flying[still++] = f; else lost++; continue }
      const v = Math.sqrt(vx * vx + vy * vy + vz * vz), ahead = Math.max(1.3 * h, 1.5 * dt * v) / (v || 1)
      if (free(x, y, z) && free(x + vx * ahead, y + vy * ahead, z + vz * ahead, vx, vy, vz)) flying[still++] = f
      else add(x, y, z, vx, vy, vz)
    }
    flying.length = still
    if (stirred) stir(time, time + dt)
    if (!n) { time += dt; return }
    if (job.sway) swing(job.sway.at(time + dt / 2), dt, job.sway.mid, P, V, n)
    sort()
    part()
    deposit()
    for (let axis = 0; axis < 3; axis++) if (g[axis]) { const T = U[axis], K = known[axis], a = g[axis] * dt; for (let i = range[0]; i < range[1]; i++) if (K[i]) T[i] += a }
    surface()
    press(dt)
    if (job.thick * dt > 0.002 * h * h) thicken(dt)
    spread()
    collect(dt)
    if (job.calm && time > job.calm.from) { const k = Math.exp(-job.calm.rate * dt); for (let q = 0; q < n * 3; q++) V[q] *= k; for (let q = 0; q < n * 9; q++) C[q] *= k }
    time += dt
  }

  /**
   * Donde una pared fina parte una celda y hay agua a los dos lados (la de un vaso y una gota que resbala por fuera), la rejilla es de los más: los
   * menos van por su cuenta. Las partículas vienen ya ordenadas por celdas.
   */
  let loose = new Uint8Array(0)
  /** ¿Se ve el centro de una celda desde una partícula? */
  const clear = (i: number, t: number): boolean => { const d: Vec3 = [lo[0] + ((t % X) + 0.5) * h - P[i], lo[1] + ((Math.floor(t / X) % Y) + 0.5) * h - P[i + 1], lo[2] + (Math.floor(t / XY) + 0.5) * h - P[i + 2]], l = Math.hypot(...d); return !wall.probe!.cast([P[i], P[i + 1], P[i + 2]], [d[0] / l, d[1] / l, d[2] / l], l) }
  function part(): void {
    if (loose.length < cap) loose = new Uint8Array(cap)
    if (!wall.split) return
    loose.fill(0, 0, n)
    for (const o of wall.split) {
      const from = start[o], to = start[o + 1]
      if (to === from) continue
      const cx = lo[0] + ((o % X) + 0.5) * h, cy = lo[1] + ((Math.floor(o / X) % Y) + 0.5) * h, cz = lo[2] + (Math.floor(o / XY) + 0.5) * h
      let far = 0
      for (let q = from; q < to; q++) { const dx = cx - P[q * 3], dy = cy - P[q * 3 + 1], dz = cz - P[q * 3 + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz); if (l > 1e-9 && wall.probe!.cast([P[q * 3], P[q * 3 + 1], P[q * 3 + 2]], [dx / l, dy / l, dz / l], l)) { loose[q] = 1; far++ } }
      if (!far) continue
      // Los menos (o todas, si están todas detrás) van por su cuenta, pero solo si a su lado no hay más agua: si no, son del líquido, como siempre
      const less = far * 2 <= to - from || far === to - from ? 1 : 0
      let one = from
      while (loose[one] !== less) one++
      const most = strides.reduce((m, e) => { for (const t of [o - e, o + e]) if (start[t + 1] - start[t] > m && wall.sd[t] > 0 && clear(one * 3, t)) m = start[t + 1] - start[t]; return m }, 0)
      for (let q = from; q < to; q++) loose[q] = most < 5 && loose[q] === less ? 1 : 0
    }
  }
  const start = new Int32Array(N + 1), cell = (q: number): number => Math.floor((P[q * 3] - lo[0]) * inv) + X * Math.floor((P[q * 3 + 1] - lo[1]) * inv) + XY * Math.floor((P[q * 3 + 2] - lo[2]) * inv)
  let P2 = new Float64Array(0), V2 = P2, C2 = P2, push3 = P2, where = new Int32Array(0)
  /** Las de cada celda, seguidas: se encuentran sin buscar y la memoria se lee en orden. */
  function sort(): void {
    if (P2.length < cap * 3) (P2 = new Float64Array(cap * 3)), (V2 = new Float64Array(cap * 3)), (C2 = new Float64Array(cap * 9)), (push3 = new Float64Array(cap * 3)), (where = new Int32Array(cap))
    start.fill(0)
    for (let q = 0; q < n; q++) start[(where[q] = cell(q)) + 1]++
    for (let i = 0; i < N; i++) start[i + 1] += start[i]
    for (let q = 0; q < n; q++) {
      const t = start[where[q]]++
      for (let c = 0; c < 3; c++) (P2[t * 3 + c] = P[q * 3 + c]), (V2[t * 3 + c] = V[q * 3 + c])
      for (let c = 0; c < 9; c++) C2[t * 9 + c] = C[q * 9 + c]
    }
    for (let i = N; i > 0; i--) start[i] = start[i - 1]
    start[0] = 0
    ;[P, P2] = [P2, P]
    ;[V, V2] = [V2, V]
    ;[C, C2] = [C2, C]
  }
  /** Separa las que se han pegado: sin esto se hacen grumos, y entre ellos, huecos. */
  function loosen(): void {
    const least = 0.38 * h, least2 = least * least
    for (let q = 0; q < n; q++) {
      const o = cell(q), fx = (P[q * 3] - lo[0]) * inv, fy = (P[q * 3 + 1] - lo[1]) * inv, fz = (P[q * 3 + 2] - lo[2]) * inv, a = fx - Math.floor(fx), b = fy - Math.floor(fy), c = fz - Math.floor(fz)
      let ax = 0, ay = 0, az = 0
      // Solo las celdas a las que llega
      for (let k = c < 0.38 ? -1 : 0; k <= (c > 0.62 ? 1 : 0); k++) for (let j = b < 0.38 ? -1 : 0; j <= (b > 0.62 ? 1 : 0); j++) for (let i = a < 0.38 ? -1 : 0; i <= (a > 0.62 ? 1 : 0); i++) {
        const s = o + i + X * j + XY * k
        if (s < 0 || s >= N) continue
        for (let t = start[s]; t < start[s + 1]; t++) {
          const dx = P[q * 3] - P[t * 3], dy = P[q * 3 + 1] - P[t * 3 + 1], dz = P[q * 3 + 2] - P[t * 3 + 2], d2 = dx * dx + dy * dy + dz * dz
          if (d2 >= least2 || t === q) continue
          const d = Math.sqrt(d2), k1 = d > 1e-9 ? (0.25 * (least - d)) / d : 0
          ;(ax += dx * k1), (ay += dy * k1), (az += dz * k1)
        }
      }
      const l = Math.sqrt(ax * ax + ay * ay + az * az), most = l > 0.03 * h ? (0.03 * h) / l : 1
      push3[q * 3] = ax * most; push3[q * 3 + 1] = ay * most; push3[q * 3 + 2] = az * most
    }
  }

  /** De las partículas a la rejilla. */
  function deposit(): void {
    // Se limpia solo donde hubo agua y donde la hay
    const was = [...zone]
    zone = [nx, ny, nz, 0, 0, 0]
    for (let q = 0; q < n; q++) for (let c = 0; c < 3; c++) { const i = Math.floor((P[q * 3 + c] - lo[c]) * inv); if (i < zone[c]) zone[c] = i; if (i > zone[c + 3]) zone[c + 3] = i }
    const all = [0, 1, 2].map((c) => Math.max(0, Math.min(was[c], zone[c]) - 5)).concat([0, 1, 2].map((c) => Math.min([nx, ny, nz][c], Math.max(was[c + 3], zone[c + 3]) + 6)))
    for (let k = all[2]; k <= all[5]; k++) for (let j = all[1]; j <= all[4]; j++) { const a = all[0] + X * j + XY * k, b = all[3] + X * j + XY * k + 1; for (let axis = 0; axis < 3; axis++) (U[axis].fill(0, a, b), W[axis].fill(0, a, b), known[axis].fill(0, a, b)); dense.fill(0, a, b) }
    range = [all[0] + X * all[1] + XY * all[2], all[3] + X * all[4] + XY * all[5] + 1]
    for (let c = 0; c < m; c++) (count[cells[c]] = 0), (slot[cells[c]] = -1)
    m = 0
    for (let q = 0; q < n; q++) {
      if (loose[q]) continue
      const gx = (P[q * 3] - lo[0]) * inv, gy = (P[q * 3 + 1] - lo[1]) * inv, gz = (P[q * 3 + 2] - lo[2]) * inv, cell = Math.floor(gx) + X * Math.floor(gy) + XY * Math.floor(gz)
      if (!count[cell]++) { if (m === cells.length) { const c = new Int32Array(m * 2); c.set(cells); cells = c } cells[m++] = cell }
      {
        const fx = gx - 0.5, fy = gy - 0.5, fz = gz - 0.5, i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), a = fx - i, b = fy - j, c = fz - k, o = i + X * j + XY * k
        for (let e = 0; e < 8; e++) dense[o + (e & 1) + X * ((e >> 1) & 1) + XY * (e >> 2)] += (e & 1 ? a : 1 - a) * (e & 2 ? b : 1 - b) * (e & 4 ? c : 1 - c)
      }
      for (let axis = 0; axis < 3; axis++) {
        const fx = gx - (axis === 0 ? 0 : 0.5), fy = gy - (axis === 1 ? 0 : 0.5), fz = gz - (axis === 2 ? 0 : 0.5), i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), a = fx - i, b = fy - j, c = fz - k, T = U[axis], M = W[axis], o = i + X * j + XY * k, cx = C[q * 9 + axis * 3] * h, cy = C[q * 9 + axis * 3 + 1] * h, cz = C[q * 9 + axis * 3 + 2] * h, v = V[q * 3 + axis] - a * cx - b * cy - c * cz
        for (let e = 0; e < 8; e++) {
          const ei = e & 1, ej = (e >> 1) & 1, ek = e >> 2, w = (ei ? a : 1 - a) * (ej ? b : 1 - b) * (ek ? c : 1 - c), s = o + ei + X * ej + XY * ek
          T[s] += w * (v + ei * cx + ej * cy + ek * cz)
          M[s] += w
        }
      }
    }
    for (let axis = 0; axis < 3; axis++) { const T = U[axis], M = W[axis], K = known[axis]; for (let i = range[0]; i < range[1]; i++) if (M[i] > 1e-9) { T[i] /= M[i]; K[i] = 1 } }
  }

  /**
   * Lo lejos que está la superficie del centro de cada celda que toca el aire, y de las de aire que toca (dentro, en negativo). Sale de cuánta agua hay
   * alrededor, y no de la partícula más cercana: así un vaso en calma no queda a escalones y una ola más baja que una celda pesa lo que tiene que pesar.
   */
  function surface(): void {
    for (let i = 0; i < edges; i++) front[rim[i]] = 0
    edges = 0
    const mark = (o: number): void => { if (!front[o]) { front[o] = 1; phi[o] = 0; if (edges === rim.length) { const more = new Int32Array(edges * 2); more.set(rim); rim = more } rim[edges++] = o } }
    for (let c = 0; c < m; c++) { const o = cells[c]; for (const e of strides) { if (!count[o - e]) (mark(o), mark(o - e)); if (!count[o + e]) (mark(o), mark(o + e)) } }
    for (let q = 0; q < n; q++) {
      if (loose[q]) continue
      const gx = (P[q * 3] - lo[0]) * inv, gy = (P[q * 3 + 1] - lo[1]) * inv, gz = (P[q * 3 + 2] - lo[2]) * inv, o = Math.floor(gx) + X * Math.floor(gy) + XY * Math.floor(gz), fx = gx - Math.floor(gx) - 0.5, fy = gy - Math.floor(gy) - 0.5, fz = gz - Math.floor(gz) - 0.5
      for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const s = o + i + X * j + XY * k
        if (!front[s]) continue
        const u = 1 - ((i - fx) * (i - fx) + (j - fy) * (j - fy) + (k - fz) * (k - fz)) / (REACH * REACH)
        if (u > 0) phi[s] += u * u
      }
    }
    // Junto a una pared, de lo que cabe
    for (let i = 0; i < edges; i++) { const o = rim[i]; phi[o] = levelAt(phi[o] / (PER_CELL * WHOLE * Math.max(0.3, share(about(o) * inv)))) * h }
    // La celda que solo asoma por encima del agua, con su centro ya en el aire, es aire: la lleva la de al lado. Una gota suelta, no
    const deep = (o: number): boolean => count[o] > 0 && (!front[o] || phi[o] < 0)
    if (wet.length < m) wet = new Int32Array(cells.length)
    w = 0
    for (let c = 0; c < m; c++) { const o = cells[c]; if (!front[o] || phi[o] < 0 || !strides.some((e) => deep(o - e) || deep(o + e))) { slot[o] = w; wet[w++] = o } }
    for (let i = 0; i < edges; i++) if (slot[rim[i]] < 0) phi[rim[i]] = Math.max(phi[rim[i]], 0.02 * h)
  }

  let b = new Float64Array(0), x = b, r = b, z = b, d = b, q1 = b, diag = b, off = b
  /** La presión que deja el agua sin comprimir: la que hace que en cada celda entre lo que sale. */
  function press(dt: number): void {
    if (b.length < w) { const s = Math.max(1024, w * 2); (b = new Float64Array(s)), (x = new Float64Array(s)), (r = new Float64Array(s)), (z = new Float64Array(s)), (d = new Float64Array(s)), (q1 = new Float64Array(s)), (diag = new Float64Array(s)), (off = new Float64Array(s * 6)) }
    const inside = (o: number): number => (front[o] ? Math.min(-0.05 * h, phi[o]) : -h)
    for (let c = 0; c < w; c++) {
      const o = wet[c], here = inside(o)
      let div = 0, sum = 0
      for (let axis = 0; axis < 3; axis++) for (let side = 0; side < 2; side++) {
        const e = strides[axis], face = o + side * e, free = open[axis][face], other = side ? o + e : o - e, u = U[axis][face]
        div += (side ? 1 : -1) * (free * (known[axis][face] ? u : 0) + (stirred ? flux[axis][face] : 0))
        off[c * 6 + axis * 2 + side] = 0
        if (!(free > 0)) continue
        if (other >= 0 && other < N && slot[other] >= 0) { sum += free; off[c * 6 + axis * 2 + side] = free }
        else { const there = other >= 0 && other < N ? phi[other] : h, theta = Math.max(0.1, Math.min(1, here / (here - Math.max(1e-9, there)))); sum += free / theta }
      }
      // Lo que se haya apretado de más se va soltando: el nivel de un vaso no baja con el tiempo
      const crowd = dense[o] / PER_CELL - 1.02
      b[c] = -div + (crowd > 0 ? Math.min(0.5, crowd) * CROWD * (h / Math.max(dt, LEAST)) : 0)
      diag[c] = sum
      x[c] = p[o]
    }
    // Gradientes conjugados, empezando por la presión del paso anterior
    const mul = (v: Float64Array, out: Float64Array): void => {
      for (let c = 0; c < w; c++) {
        const o = wet[c], f = c * 6
        let s = diag[c] * v[c]
        if (off[f]) s -= off[f] * v[slot[o - 1]]
        if (off[f + 1]) s -= off[f + 1] * v[slot[o + 1]]
        if (off[f + 2]) s -= off[f + 2] * v[slot[o - X]]
        if (off[f + 3]) s -= off[f + 3] * v[slot[o + X]]
        if (off[f + 4]) s -= off[f + 4] * v[slot[o - XY]]
        if (off[f + 5]) s -= off[f + 5] * v[slot[o + XY]]
        out[c] = s
      }
    }
    mul(x, q1)
    let rz = 0, bb = 0
    for (let c = 0; c < w; c++) { const k = diag[c] > 0 ? 1 / diag[c] : 0; r[c] = diag[c] > 0 ? b[c] - q1[c] : 0; z[c] = r[c] * k; d[c] = z[c]; rz += r[c] * z[c]; bb = Math.max(bb, Math.abs(b[c])) }
    const goal = Math.max(1e-5, 2e-3 * bb)
    for (let it = 0; it < 200 && rz > 0; it++) {
      let most = 0
      for (let c = 0; c < w; c++) most = Math.max(most, Math.abs(r[c]))
      if (most < goal) break
      mul(d, q1)
      let dq = 0
      for (let c = 0; c < w; c++) dq += d[c] * q1[c]
      if (!(dq > 0)) break
      const alpha = rz / dq
      let next = 0
      for (let c = 0; c < w; c++) { x[c] += alpha * d[c]; r[c] -= alpha * q1[c]; z[c] = diag[c] > 0 ? r[c] / diag[c] : 0; next += r[c] * z[c] }
      const beta = next / rz
      rz = next
      for (let c = 0; c < w; c++) d[c] = z[c] + beta * d[c]
    }
    p.fill(0, range[0], range[1])
    for (let c = 0; c < w; c++) p[wet[c]] = x[c]
    // Y la presión empuja las caras
    for (let axis = 0; axis < 3; axis++) known[axis].fill(0, range[0], range[1])
    for (let c = 0; c < w; c++) {
      const o = wet[c], here = inside(o)
      for (let axis = 0; axis < 3; axis++) for (let side = 0; side < 2; side++) {
        const e = strides[axis], face = o + side * e, other = side ? o + e : o - e, free = open[axis][face]
        if (known[axis][face]) continue
        known[axis][face] = 1
        if (!(free > 0)) { U[axis][face] = stirred ? drag[axis][face] : 0; continue }
        let there = 0, theta = 1
        if (other >= 0 && other < N && slot[other] >= 0) there = x[slot[other]]
        else theta = Math.max(0.1, Math.min(1, here / (here - Math.max(1e-9, other >= 0 && other < N ? phi[other] : h))))
        U[axis][face] -= ((side ? there - x[c] : x[c] - there) / theta) * 1
      }
    }
  }

  /** Lo espeso frota: cada velocidad se acerca a la de al lado, y a la de la pared, que está quieta. */
  function thicken(dt: number): void {
    // Sobrerrelajado: llega en la tercera parte de vueltas
    const k = (job.thick * dt) / (h * h), over = 2 / (1 + Math.sqrt(1 - Math.min(0.97, (6 * k) / (1 + 6 * k)) ** 2)), near = strides.flatMap((e) => [-e, e])
    for (let axis = 0; axis < 3; axis++) {
      const T = U[axis], K = known[axis], clear = open[axis]
      let n = 0, top = 0
      for (let i = Math.max(range[0], XY + X + 1), end = Math.min(range[1], N - XY - X - 1); i < end; i++) if (K[i] && clear[i] > 0) { if (n === queue.length) { const more = new Int32Array(n * 2); more.set(queue); queue = more } queue[n] = i; W[axis][i] = T[i]; n++; top = Math.max(top, Math.abs(T[i])) }
      for (let it = 0; it < 60; it++) {
        let most = 0
        for (let q = 0; q < n; q++) {
          const i = queue[q]
          let sum = 0, w = 0
          for (let e = 0; e < 6; e++) { const s = i + near[e]; if (K[s]) { w++; sum += T[s] } }
          const d = over * ((W[axis][i] + k * sum) / (1 + k * w) - T[i])
          if (d > most) most = d
          else if (-d > most) most = -d
          T[i] += d
        }
        if (most < 1e-5 + 5e-4 * top) break
      }
    }
  }

  /** Las caras de al lado, que no toca el agua, toman la velocidad de las que sí: por ahí se moverá en este paso. */
  function spread(): void {
    const push = (at: number, s: number): number => { if (at === queue.length) { const more = new Int32Array(at * 2); more.set(queue); queue = more } queue[at] = s; return at + 1 }
    for (let axis = 0; axis < 3; axis++) {
      const T = U[axis], K = known[axis], own = strides[axis]
      let from = 0, to = 0
      stamp++
      for (let c = 0; c < w; c++) for (let side = 0; side < 2; side++) {
        const f = wet[c] + side * own
        for (let a = 0; a < 3; a++) for (let e = -strides[a], t = 0; t < 2; t++, e = -e) { const s = f + e; if (s >= 0 && s < N && !K[s] && seen[s] !== stamp) { seen[s] = stamp; to = push(to, s) } }
      }
      for (let layer = 1; layer <= 3; layer++) {
        const end = to
        for (let q = from; q < end; q++) {
          const s = queue[q]
          let sum = 0, near = 0
          for (let a = 0; a < 3; a++) for (let e = -strides[a], t = 0; t < 2; t++, e = -e) {
            const o = s + e
            if (o < 0 || o >= N) continue
            // Las de esta misma capa todavía no cuentan
            if (K[o] && K[o] <= layer) { sum += T[o]; near++ } else if (layer < 3 && !K[o] && seen[o] !== stamp) { seen[o] = stamp; to = push(to, o) }
          }
          T[s] = near ? sum / near : 0
          K[s] = layer + 1
        }
        from = end
      }
    }
  }

  // Lo más que puede llevar una gota: con lo que llega más lo que gana cayendo toda la caja, y algo de margen. Exprimida entre dos piezas que se cierran
  // saldría disparada a cientos de metros por segundo. Con el recipiente en movimiento no hay un tope claro
  const falls = Math.sqrt(2 * Math.hypot(...g) * Math.hypot(job.hi[0] - lo[0], job.hi[1] - lo[1], job.hi[2] - lo[2])), arrives = Math.max(0, ...job.taps.map((t) => t.speed), ...drops.slice(0, 20000).map((d) => Math.hypot(...d.v)))
  const roof = job.sway || !stirred ? Infinity : 1.6 * (falls + arrives)
  let most = Infinity
  /** De la rejilla a las partículas, y cada una a su sitio nuevo sin cruzar ninguna pared. */
  function collect(dt: number): void {
    fast = 0
    most = roof + 2 * swift
    loosen()
    // Pegado a una pared el líquido se para: lo espeso, al momento; el agua, poco a poco
    const gap = 0.12 * h, slow = (job.grip ?? 0) + job.thick / (0.0625 * h * h)
    for (let q = 0; q < n; q++) {
      const px = P[q * 3], py = P[q * 3 + 1], pz = P[q * 3 + 2]
      const alone = loose[q] === 1
      if (alone) for (let c = 0; c < 3; c++) V[q * 3 + c] += g[c] * dt
      else for (let axis = 0; axis < 3; axis++) {
        const fx = (px - lo[0]) * inv - (axis === 0 ? 0 : 0.5), fy = (py - lo[1]) * inv - (axis === 1 ? 0 : 0.5), fz = (pz - lo[2]) * inv - (axis === 2 ? 0 : 0.5), i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), a = fx - i, b = fy - j, c = fz - k, T = U[axis], o = i + X * j + XY * k
        const v000 = T[o], v100 = T[o + 1], v010 = T[o + X], v110 = T[o + X + 1], v001 = T[o + XY], v101 = T[o + XY + 1], v011 = T[o + XY + X], v111 = T[o + XY + X + 1]
        const x00 = v000 + a * (v100 - v000), x10 = v010 + a * (v110 - v010), x01 = v001 + a * (v101 - v001), x11 = v011 + a * (v111 - v011), y0 = x00 + b * (x10 - x00), y1 = x01 + b * (x11 - x01)
        V[q * 3 + axis] = y0 + c * (y1 - y0)
        C[q * 9 + axis * 3] = ((1 - c) * ((1 - b) * (v100 - v000) + b * (v110 - v010)) + c * ((1 - b) * (v101 - v001) + b * (v111 - v011))) * inv
        C[q * 9 + axis * 3 + 1] = ((1 - c) * (x10 - x00) + c * (x11 - x01)) * inv
        C[q * 9 + axis * 3 + 2] = (y1 - y0) * inv
      }
      if (most < Infinity) { const v = Math.hypot(V[q * 3], V[q * 3 + 1], V[q * 3 + 2]); if (!(v <= most)) { const k = v < Infinity ? most / v : 0; for (let c = 0; c < 3; c++) V[q * 3 + c] = k ? V[q * 3 + c] * k : 0; C.fill(0, q * 9, q * 9 + 9) } }
      const vx = V[q * 3], vy = V[q * 3 + 1], vz = V[q * 3 + 2], hx = px + 0.5 * dt * vx, hy = py + 0.5 * dt * vy, hz = pz + 0.5 * dt * vz
      let ax = px + dt * (alone ? vx : at(0, hx, hy, hz)) + push3[q * 3], ay = py + dt * (alone ? vy : at(1, hx, hy, hz)) + push3[q * 3 + 1], az = pz + dt * (alone ? vz : at(2, hx, hy, hz)) + push3[q * 3 + 2]
      if (most < Infinity) { const far = Math.hypot(ax - px, ay - py, az - pz), top = most * dt + h; if (!(far <= top)) { const k = far < Infinity ? top / far : 0; (ax = px + (k && (ax - px) * k)), (ay = py + (k && (ay - py) * k)), (az = pz + (k && (az - pz) * k)) } }
      // Lo que se mueve la aparta; la velocidad que le da ya ha llegado por la rejilla
      if (stirred) for (const s of solids) {
        if (s.far(ax, ay, az) > 1.5 * h && s.far(px, py, pz) > 1.5 * h) continue
        const to: Vec3 = [ax, ay, az]
        s.stop([px, py, pz], to, gap)
        ax = to[0]; ay = to[1]; az = to[2]
      }
      const dx = ax - px, dy = ay - py, dz = az - pz, far = Math.sqrt(dx * dx + dy * dy + dz * dz)
      const ci = Math.floor((px - lo[0]) * inv), cj = Math.floor((py - lo[1]) * inv), ck = Math.floor((pz - lo[2]) * inv), side = wall.sd[ci + X * cj + XY * ck]
      if (side < 0.8 * h) { const k = Math.exp(-dt * slow * Math.min(1, 1.2 - side / h)); for (let c = 0; c < 3; c++) V[q * 3 + c] *= k; for (let c = 0; c < 9; c++) C[q * 9 + c] *= k }
      // Del centro de su casilla a la pared hay `side`: de ella, como poco, eso menos lo que se aparta del centro
      const ux = px - lo[0] - (ci + 0.5) * h, uy = py - lo[1] - (cj + 0.5) * h, uz = pz - lo[2] - (ck + 0.5) * h
      if (wall.probe && side < Math.sqrt(ux * ux + uy * uy + uz * uz) + far + 1.5 * gap + 1e-9) {
        if (far > 1e-9) {
          const hit = wall.probe!.cast([px, py, pz], [dx / far, dy / far, dz / far], far + gap)
          if (hit) { const s = Math.max(0, hit.t - gap) / far; (ax = px + dx * s), (ay = py + dy * s), (az = pz + dz * s) }
        }
        const c = contactsOf(job.walls!, ax, ay, az, gap * 1.5, tmp, 0)
        // Atrapada dentro de una pared (en el canto de un vaso): no gana una velocidad que no lleva, y si está bien metida deja de contar
        if (c && DEPTH[0] < 0) { V.fill(0, q * 3, q * 3 + 3); if (DEPTH[0] < -0.02 * h) { P[q * 3] = -Infinity; continue } }
        for (let i = 0; i < c; i++) {
          const o = i * 6, nx = tmp[o + 3], ny = tmp[o + 4], nz = tmp[o + 5], deep = gap - ((ax - tmp[o]) * nx + (ay - tmp[o + 1]) * ny + (az - tmp[o + 2]) * nz)
          if (deep <= 0 || (i === 0 && DEPTH[0] < 0)) continue
          ;(ax += nx * deep), (ay += ny * deep), (az += nz * deep)
          const into = V[q * 3] * nx + V[q * 3 + 1] * ny + V[q * 3 + 2] * nz
          if (into < 0) (V[q * 3] -= nx * into), (V[q * 3 + 1] -= ny * into), (V[q * 3 + 2] -= nz * into)
        }
      }
      // La que va por su cuenta lleva la velocidad a la que ha ido: encajada en un rincón, ninguna
      if (alone) { V[q * 3] = (ax - px) / dt; V[q * 3 + 1] = (ay - py) / dt; V[q * 3 + 2] = (az - pz) / dt }
      fast = Math.max(fast, vx * vx + vy * vy + vz * vz)
      P[q * 3] = ax; P[q * 3 + 1] = ay; P[q * 3 + 2] = az
    }
    fast = Math.sqrt(fast)
    // Lo que se sale de la caja se pierde
    const edge = 1.01 * h
    for (let q = 0; q < n; q++) {
      const px = P[q * 3], py = P[q * 3 + 1], pz = P[q * 3 + 2]
      if (px > lo[0] + edge && py > lo[1] + edge && pz > lo[2] + edge && px < lo[0] + nx * h - edge && py < lo[1] + ny * h - edge && pz < lo[2] + nz * h - edge) continue
      n--
      lost++
      if (job.tell && px > -Infinity) left.push({ born: time + dt, p: [px, py, pz], v: [V[q * 3], V[q * 3 + 1], V[q * 3 + 2]] })
      for (let c = 0; c < 3; c++) (P[q * 3 + c] = P[n * 3 + c]), (V[q * 3 + c] = V[n * 3 + c])
      for (let c = 0; c < 9; c++) C[q * 9 + c] = C[n * 9 + c]
      q--
    }
  }

  /** Todas las partículas de ahora, también las que aún caen. */
  function shot(): Float32Array {
    // Lo que está a punto de llegar se ve ya, para que empalme con el chorro del que viene
    const all: Drop[] = [...flying]
    for (let i = next; i < drops.length && drops[i].born <= time + 0.04; i++) all.push(drops[i])
    const out = new Float32Array((n + all.length) * 3)
    out.set(P.subarray(0, n * 3))
    all.forEach((f, i) => out.set(flight(f, time).slice(0, 3), (n + i) * 3))
    return out
  }
  const speeds: Float32Array[] | undefined = job.swift ? [] : undefined
  const swiftly = (): void => {
    if (!speeds) return
    const all: Drop[] = [...flying]
    for (let i = next; i < drops.length && drops[i].born <= time + 0.04; i++) all.push(drops[i])
    const out = new Float32Array((n + all.length) * 3)
    out.set(V.subarray(0, n * 3))
    all.forEach((f, i) => out.set(flight(f, time).slice(3, 6), (n + i) * 3))
    speeds.push(out)
  }
  frames.push(shot())
  swiftly()
  for (let f = 1; f <= total; f++) {
    const until = f / job.fps
    while (time < until - 1e-9) {
      const quick = Math.max(fast + Math.hypot(...(job.sway?.at(time).pull ?? g)) * (until - time), 2 * swift, ...job.taps.filter((t) => t.to > time && t.from < until).map((t) => t.speed), ...(drops.length ? flying.map((f) => { const v = flight(f, time); return Math.hypot(v[3], v[4], v[5]) }) : []), 1e-6)
// Lo que falta hasta el fotograma, en pasos iguales: un resto minúsculo sería un paso que no mueve nada y lo desbarata todo
      const most = Math.max(1 / (job.fps * 40), (2 * h) / quick), rest = until - time
      step(rest / Math.max(1, Math.ceil(rest / most - 1e-6)))
    }
    frames.push(shot())
    swiftly()
  }
  let sum = 0
  for (let q = 0; q < n * 3; q++) sum += V[q] * V[q]
  const speed = Math.sqrt(sum / Math.max(1, n))
  return { frames, ...(speeds ? { speeds } : {}), left, stats: { particles: n + flying.length, lost, steps, speed, still: speed < 0.02 } }
}

type Walls = { /** De cada cara, qué parte está abierta. */ readonly open: Float32Array[]; /** Lo lejos que queda la pared del centro de cada celda, hasta dos celdas y media. */ readonly sd: Float32Array; /** Las celdas que una pared fina parte en dos. */ readonly split: Int32Array | null; readonly probe: Probe | null }
/**
 * Las paredes en la rejilla. Un punto de una cara está abierto si se ve desde el centro de las dos celdas que la comparten: así una pared más
 * fina que una celda separa igual, y una celda con el centro dentro de la pared está cerrada por todas partes.
 */
function wallsOf({ walls, lo, h }: FlowJob, nx: number, ny: number, nz: number): Walls {
  const X = nx + 1, Y = ny + 1, XY = X * Y, N = XY * (nz + 1), open = [0, 1, 2].map(() => new Float32Array(N).fill(1)), sd = new Float32Array(N).fill(1e9)
  if (!walls) return { open, sd, split: null, probe: null }
  const probe = new Probe(walls.tri, new Float32Array(walls.tri.length)), tmp = new Float64Array(6 * CONTACTS), depth = (x: number, y: number, z: number, r: number): number => (contactsOf(walls, x, y, z, r, tmp, 0) ? DEPTH[0] : r)
  const eyes = new Map<number, Vec3>(), S = [1, X, XY], Q = [-0.33, 0, 0.33]
  const sees = (a: Vec3, b: Vec3): boolean => { const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d); return l < 1e-12 || !probe.cast(a, [d[0] / l, d[1] / l, d[2] / l], l) }
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const o = i + X * j + XY * k, c: Vec3 = [lo[0] + (i + 0.5) * h, lo[1] + (j + 0.5) * h, lo[2] + (k + 0.5) * h], d = (sd[o] = depth(c[0], c[1], c[2], 2.6 * h))
    if (Math.abs(d) < 2.5 * h) eyes.set(o, c)
  }
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const o = i + X * j + XY * k, c: Vec3 = [lo[0] + (i + 0.5) * h, lo[1] + (j + 0.5) * h, lo[2] + (k + 0.5) * h]
    if (Math.abs(sd[o]) > 1.3 * h) { if (sd[o] < 0) { for (let axis = 0; axis < 3; axis++) (open[axis][o] = 0), (open[axis][o + S[axis]] = 0) } continue }
    for (let axis = 0; axis < 3; axis++) for (let side = 0; side < 2; side++) {
      const face = o + side * S[axis], other = side ? o + S[axis] : o - S[axis], a1 = (axis + 1) % 3, a2 = (axis + 2) % 3, mine = eyes.get(o)!, its = eyes.get(other)
      let ok = 0
      for (const a of Q) for (const b of Q) {
        const s = [...c] as Vec3
        s[axis] += (side ? 0.5 : -0.5) * h
        s[a1] += a * h
        s[a2] += b * h
        // Justo en la pared es la pared
        if (depth(s[0], s[1], s[2], 0.9 * h) > 0.02 * h && sees(mine, s) && (!its || sees(its, s))) ok++
      }
      open[axis][face] = ok / 9
    }
  }
  // En cuáles hay sitio también al otro lado
  const split: number[] = []
  for (const [o, c] of eyes) if (Math.abs(sd[o]) < 0.87 * h) corners: for (const a of [-0.45, 0, 0.45]) for (const b of [-0.45, 0, 0.45]) for (const e of [-0.45, 0, 0.45]) { const s: Vec3 = [c[0] + a * h, c[1] + b * h, c[2] + e * h]; if (depth(s[0], s[1], s[2], 0.3 * h) > 0 && !sees(c, s)) { split.push(o); break corners } }
  return { open, sd, split: Int32Array.from(split), probe }
}
