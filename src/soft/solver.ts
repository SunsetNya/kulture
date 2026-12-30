// Cosas blandas: gelatina, goma, espuma, masa. La malla va metida en una rejilla de cubos partidos en tetraedros, que es lo que se
// deforma; ella la sigue. Da igual cómo esté hecha la malla: basta con que encierre algo. Cada tetraedro resiste a cambiar de forma y de
// volumen (Macklin y Müller, 2021: neohookeano con dinámica basada en posiciones) y lo que choca son los puntos de la superficie.

import { AIR_WEIGHT, Field, type Placeds } from "../core/force.ts"
import { hypot } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import { type Collider, CONTACTS, DEPTH, contactsOf } from "../cloth/collider.ts"
import { SOFTS } from "./stuffs.ts"

export { SOFTS }

export type Soft = {
  /** Cuánto se aplasta por su propio peso: 0.1, un décimo de su alto. */
  readonly give: number
  /** Lo que se resiste a cambiar de volumen: 0.49, casi del todo (la gelatina); 0.1, poco (una esponja). */
  readonly poisson: number
  /** Lo que tarda en dejar de temblar, en partes de lo que se frena cada segundo. */
  readonly damp: number
  readonly friction: number
  /** Cuánto se queda deformado: 0, nada; 1, del todo (la masa). */
  readonly keep: number
  /** Kilos por metro cúbico, para saber cuánto lo mueve el aire. */
  readonly kg: number
}

export type SoftJob = {
  /** Los vértices, en el mundo, y cuánto de cada punto queda dentro de la pieza. */
  readonly verts: Float64Array
  /** Más puntos de su superficie, para que choque también donde la malla no tiene vértices. */
  readonly more?: Float64Array
  readonly inside: (p: Vec3) => boolean
  readonly soft: Soft
  readonly collider: Collider | null
  /** Altura del suelo sin fin; null, no lo hay. */
  readonly ground: number | null
  readonly gravity: number
  readonly v: Vec3
  readonly w: Vec3
  readonly seconds: number
  /** Cuántas posturas se apuntan por segundo. */
  readonly fps: number
  /** Cubos en su lado mayor. */
  readonly detail: number
  /** Su propia superficie, en el mundo y como está al empezar: con ella saben las demás hasta dónde llega. Solo hace falta si caen varias. */
  readonly skin?: Collider | null
  /** Lo que pesa para su tamaño, respecto a las demás. */
  readonly density?: number
  /** Las fuerzas de la escena que nota (core/force.ts). */
  readonly forces?: Placeds
}
export type SoftResult = { readonly frames: Float64Array[]; readonly still: boolean; readonly cells: number; /** Cuánto se ha llegado a aplastar, en partes de su alto. */ readonly squash: number; /** Lo que se mete en algo al acabar, en metros. */ readonly deep: number }

/** Cada cuántas partes del paso se mira quién toca a quién entre lo que se mueve, y a qué velocidad se separa lo que se ha metido. */
const LOOK = 4, APART = 0.6
const STEP = 1 / 60, SUBSTEPS = 20, SKIN = 5e-4
/** Los cinco tetraedros de un cubo; en los cubos impares, el dibujo en espejo, para que casen con sus vecinos. Un vértice es x + 2y + 4z. */
const TETS = [[[0, 1, 2, 4], [3, 2, 1, 7], [5, 4, 7, 1], [6, 7, 4, 2], [1, 2, 4, 7]], [[1, 3, 0, 5], [2, 0, 3, 6], [4, 5, 6, 0], [7, 6, 5, 3], [0, 3, 5, 6]]]

const AIR = new Float64Array(3)
/** Con el aire a 1 m/s, a cuánto acelera por cada m/s algo de ese tamaño y esos kilos: lo que asoma, de media entre sus tres lados. */
const caughtBy = ([a, b, c]: readonly number[], kilos: number): number => (0.5 * AIR_WEIGHT * 0.9 * 0.8 * (a * b + b * c + c * a)) / 3 / Math.max(1e-9, kilos)

/** Una cosa blanda que cae sola. */
export const squash = (job: SoftJob): SoftResult => squashAll([job])[0]

/** Varias a la vez: se paran, se empujan y se aplastan unas a otras. */
export function squashAll(jobs: readonly SoftJob[]): SoftResult[] {
  const all = jobs.map((j) => (j.soft.give ? blob(j) : rock(j))), dt = STEP / SUBSTEPS, steps = Math.ceil(Math.max(...jobs.map((j) => j.seconds)) / STEP)
  const pairs = all.flatMap((a) => all.filter((b) => b !== a).map((b) => ({ a, b, rubs: [] as Rub[], rough: Math.sqrt(a.job.soft.friction * b.job.soft.friction) })))
  for (let step = 0; step < steps && !all.every((b) => b.still); step++) {
    for (const b of all) (b.feel(step * STEP), b.look())
    for (let sub = 0; sub < SUBSTEPS; sub++) {
      for (const b of all) b.move()
      if (pairs.length && sub % LOOK === 0) {
        for (const b of all) b.bound()
        for (const b of all) b.measure(all)
        for (const p of pairs) p.rubs = seek(p.a, p.b)
      }
      for (const b of all) b.hold()
      for (const p of pairs) shoulder(p.a, p.b, p.rubs, p.rough, dt)
      for (const b of all) b.land()
    }
    for (const b of all) b.close(step)
  }
  return all.map((b) => b.result())
}
/** Un sitio de la superficie de una, como era al empezar: en qué cubo, con qué parte de cada esquina, por dónde de él y hacia dónde miraba. En lo duro, sin cubo: `u` es el sitio visto desde su centro. */
type Site = { readonly cell: number; readonly share: Float64Array; readonly u: readonly number[]; readonly n0: Vec3 }
/** Un roce entre un punto de una y un sitio de otra. `n`: hacia dónde mira ese sitio ahora. */
type Rub = { readonly k: number; readonly site: Site; readonly n: Vec3 }
/** Lo que cae, para las demás. Un punto suyo se pide por su número `k`, y un sitio cualquiera de su superficie, por `Site`. */
type Blob = {
  readonly still: boolean; readonly job: SoftJob; readonly h: number; readonly box: Float64Array; readonly probes: number
  feel(t: number): void; look(): void; move(): void; hold(): void; land(): void; close(step: number): void; result(): SoftResult; bound(): void; measure(all: readonly Blob[]): void
  /** Dónde está (en P) y dónde estaba al empezar esta parte del paso (en Q). */
  spotAt(k: number | Site, P: Float64Array, Q: Float64Array): void
  /** Lo poco que pesa ahí si se empuja hacia ese lado. */
  ease(k: number | Site, a: number, b: number, d: number): number
  /** Lo empuja: `g` mueve; `o`, además, no cuenta como velocidad. `s`: 1 o −1. */
  nudge(k: number | Site, s: number, g: Float64Array, o: Float64Array): void
  /** Hacia dónde mira. */
  faces(k: number | Site): Vec3
  /** El sitio de su superficie más cercano a un punto que se le ha metido dentro. */
  under(px: number, py: number, pz: number): Site | null
}

/** Mira qué puntos de A se han metido en B. */
function seek(A: Blob, B: Blob): Rub[] {
  const out: Rub[] = [], a = A.box, b = B.box
  if ([0, 1, 2].some((k) => a[k] > b[3 + k] || a[3 + k] < b[k])) return out
  for (let k = 0; k < A.probes; k++) {
    A.spotAt(k, P1, Q1)
    const x = P1[0], y = P1[1], z = P1[2]
    if (x < b[0] || x > b[3] || y < b[1] || y > b[4] || z < b[2] || z > b[5]) continue
    const site = B.under(x, y, z)
    if (!site) continue
    // Dos superficies se empujan si se miran: la tapa de una y el costado de la otra, junto a un canto, no
    const n = B.faces(site), m = A.faces(k)
    if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < -0.2) out.push({ k, site, n })
  }
  return out
}
/** Las que se tocan se empujan: cada una se aparta según lo que pesa, y mientras aprietan, rozan. */
function shoulder(A: Blob, B: Blob, rubs: readonly Rub[], rough: number, dt: number): void {
  for (const { k, site, n } of rubs) {
    A.spotAt(k, P1, Q1)
    B.spotAt(site, P2, Q2)
    const [a, b, d] = n, deep = SKIN - ((P1[0] - P2[0]) * a + (P1[1] - P2[1]) * b + (P1[2] - P2[2]) * d)
    if (deep <= 0) continue
    const d0 = P1[0] - Q1[0] - P2[0] + Q2[0], d1 = P1[1] - Q1[1] - P2[1] + Q2[1], d2 = P1[2] - Q1[2] - P2[2] + Q2[2], along = d0 * a + d1 * b + d2 * d
    // Lo que se está metiendo, fuera ya; lo que se ha metido de golpe, poco a poco
    const off = Math.min(deep, APART * dt - along)
    if (!(off > 0)) continue
    const soft = 1 / (A.ease(k, a, b, d) + B.ease(site, a, b, d)), t0 = d0 - along * a, t1 = d1 - along * b, t2 = d2 - along * d, slid = hypot(t0, t1, t2), grip = slid > 1e-12 ? Math.min(1, (rough * off) / slid) : 0
    // Frenar lo que se acerca cambia la velocidad; sacar lo que ya estaba metido solo cambia el sitio: si no, lo que descansa no pararía de temblar
    const out = (off - Math.min(off, Math.max(0, -along))) * soft
    G1[0] = (off * a - grip * t0) * soft
    G1[1] = (off * b - grip * t1) * soft
    G1[2] = (off * d - grip * t2) * soft
    O1[0] = out * a
    O1[1] = out * b
    O1[2] = out * d
    A.nudge(k, 1, G1, O1)
    B.nudge(site, -1, G1, O1)
  }
}
const P1 = new Float64Array(3), Q1 = new Float64Array(3), P2 = new Float64Array(3), Q2 = new Float64Array(3), G1 = new Float64Array(3), O1 = new Float64Array(3), NONE = new Float64Array(3)

function blob(job: SoftJob): Blob {
  const { soft, collider, ground, gravity } = job, own = job.verts.length / 3, verts = job.more ? Float64Array.from([...job.verts, ...job.more]) : job.verts, nv = verts.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < verts.length; i++) (lo[i % 3] = Math.min(lo[i % 3], verts[i])), (hi[i % 3] = Math.max(hi[i % 3], verts[i]))
  const h = Math.max(...hi.map((x, c) => x - lo[c])) / job.detail, n = hi.map((x, c) => Math.max(1, Math.ceil((x - lo[c]) / h - 1e-6))), org = hi.map((x, c) => (x + lo[c]) / 2 - (n[c] * h) / 2), [nx, ny, nz] = n
  // Qué cubos hay: los que tienen algo dentro o algún vértice
  const fill = new Float64Array(nx * ny * nz), cell = (x: number, y: number, z: number): number => x + nx * (y + ny * z), at = (v: number, c: number): number => Math.min(n[c] - 1, Math.max(0, Math.floor((v - org[c]) / h)))
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { let k = 0; for (let s = 0; s < 27; s++) if (job.inside([org[0] + (x + ((s % 3) + 0.5) / 3) * h, org[1] + (y + ((Math.floor(s / 3) % 3) + 0.5) / 3) * h, org[2] + (z + (Math.floor(s / 9) + 0.5) / 3) * h])) k++; fill[cell(x, y, z)] = k / 27 }
  const home = new Int32Array(nv)
  for (let i = 0; i < nv; i++) { const c = cell(at(verts[i * 3], 0), at(verts[i * 3 + 1], 1), at(verts[i * 3 + 2], 2)); home[i] = c; fill[c] = Math.max(fill[c], 0.08) }
  const nodeOf = new Int32Array((nx + 1) * (ny + 1) * (nz + 1)).fill(-1), X: number[] = [], corners = new Int32Array(fill.length * 8).fill(-1)
  let cells = 0
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const c = cell(x, y, z)
    if (!fill[c]) continue
    cells++
    for (let k = 0; k < 8; k++) { const a = x + (k & 1), b = y + ((k >> 1) & 1), d = z + (k >> 2), id = a + (nx + 1) * (b + (ny + 1) * d); if (nodeOf[id] < 0) (nodeOf[id] = X.length / 3), X.push(org[0] + a * h, org[1] + b * h, org[2] + d * h); corners[c * 8 + k] = nodeOf[id] }
  }
  const x = Float64Array.from(X), N = x.length / 3, w = new Float64Array(N), T: number[] = [], V: number[] = []
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let xx = 0; xx < nx; xx++) {
    const c = cell(xx, y, z)
    if (!fill[c]) continue
    for (let k = 0; k < 8; k++) w[corners[c * 8 + k]] += (fill[c] * h ** 3) / 8
    TETS[(xx + y + z) & 1].forEach((t, i) => { T.push(...t.map((k) => corners[c * 8 + k])); V.push(((i === 4 ? 1 / 3 : 1 / 6) * h ** 3) * fill[c]) })
  }
  const heavy = job.density ?? 1
  for (let i = 0; i < N; i++) w[i] = 1 / (heavy * Math.max(w[i], 1e-3 * h ** 3))
  // En reposo: la inversa de sus aristas. Los pesos van por densidad 1: lo que cuenta es cuánto cede
  const nt = V.length, B = new Float64Array(nt * 9), rest = (t: number): void => {
    const [a, b, c, d] = [T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]].map((i) => i * 3), m = [x[b] - x[a], x[b + 1] - x[a + 1], x[b + 2] - x[a + 2], x[c] - x[a], x[c + 1] - x[a + 1], x[c + 2] - x[a + 2], x[d] - x[a], x[d + 1] - x[a + 1], x[d + 2] - x[a + 2]]
    const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[3] * (m[1] * m[8] - m[2] * m[7]) + m[6] * (m[1] * m[5] - m[2] * m[4]), k = 1 / det
    B.set([(m[4] * m[8] - m[5] * m[7]) * k, (m[2] * m[7] - m[1] * m[8]) * k, (m[1] * m[5] - m[2] * m[4]) * k, (m[5] * m[6] - m[3] * m[8]) * k, (m[0] * m[8] - m[2] * m[6]) * k, (m[2] * m[3] - m[0] * m[5]) * k, (m[3] * m[7] - m[4] * m[6]) * k, (m[1] * m[6] - m[0] * m[7]) * k, (m[0] * m[4] - m[1] * m[3]) * k], t * 9)
  }
  for (let t = 0; t < nt; t++) rest(t)
  const tall = hi[2] - lo[2], young = (9.81 * tall * heavy) / (2 * Math.max(1e-6, soft.give)), nu = soft.poisson, mu = young / (2 * (1 + nu)), la = (young * nu) / ((1 + nu) * (1 - 2 * nu)), gamma = 1 + mu / la, dt = STEP / SUBSTEPS, yields = 0.03 + 2 * soft.give
  // Quién es quién: cada vértice, en su cubo, con lo suyo de cada esquina
  const share = new Float64Array(nv * 8)
  for (let i = 0; i < nv; i++) { const c = home[i], o = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))], u = [0, 1, 2].map((k) => (verts[i * 3 + k] - org[k]) / h - o[k]); for (let k = 0; k < 8; k++) share[i * 8 + k] = (k & 1 ? u[0] : 1 - u[0]) * (k & 2 ? u[1] : 1 - u[1]) * (k & 4 ? u[2] : 1 - u[2]) }
  const place = (p: Float64Array): Float64Array => { const out = new Float64Array(own * 3); for (let i = 0; i < own; i++) for (let k = 0; k < 8; k++) { const s = share[i * 8 + k], j = corners[home[i] * 8 + k] * 3; out[i * 3] += s * p[j]; out[i * 3 + 1] += s * p[j + 1]; out[i * 3 + 2] += s * p[j + 2] } return out }
  // Los que chocan: unos cuantos repartidos por la superficie, y siempre los de las puntas
  const taken = new Set<string>(), probes: number[] = [], fine = h / 2.5
  for (let i = 0; i < nv; i++) { const key = `${Math.floor(verts[i * 3] / fine)},${Math.floor(verts[i * 3 + 1] / fine)},${Math.floor(verts[i * 3 + 2] / fine)}`; if (!taken.has(key)) taken.add(key), probes.push(i) }
  const v = new Float64Array(N * 3), prev = new Float64Array(N * 3), mid = [0, 1, 2].map((c) => (lo[c] + hi[c]) / 2)
  for (let i = 0; i < N; i++) { const r = [0, 1, 2].map((c) => x[i * 3 + c] - mid[c]); v[i * 3] = job.v[0] + job.w[1] * r[2] - job.w[2] * r[1]; v[i * 3 + 1] = job.v[1] + job.w[2] * r[0] - job.w[0] * r[2]; v[i * 3 + 2] = job.v[2] + job.w[0] * r[1] - job.w[1] * r[0] }
  const near = new Float64Array(probes.length * 6 * CONTACTS), hits = new Uint8Array(probes.length), frames: Float64Array[] = [job.verts.slice()], P = new Float64Array(3), F = new Float64Array(9), G = new Float64Array(12)
  const spot = (i: number, p: Float64Array): void => { P[0] = P[1] = P[2] = 0; for (let k = 0; k < 8; k++) { const s = share[i * 8 + k], j = corners[home[i] * 8 + k] * 3; P[0] += s * p[j]; P[1] += s * p[j + 1]; P[2] += s * p[j + 2] } }
  /** Mueve las esquinas de un cubo lo justo para que un punto suyo se mueva eso. */
  const shove = (i: number, dx: number, dy: number, dz: number): void => {
    let sum = 0
    for (let k = 0; k < 8; k++) sum += share[i * 8 + k] ** 2 * w[corners[home[i] * 8 + k]]
    if (!(sum > 0)) return
    for (let k = 0; k < 8; k++) { const j = corners[home[i] * 8 + k], q = (share[i * 8 + k] * w[j]) / sum; x[j * 3] += q * dx; x[j * 3 + 1] += q * dy; x[j * 3 + 2] += q * dz }
  }
  /** Un tetraedro vuelve hacia su sitio: `g` es cómo cambia lo que se pide con cada arista (3 × 3, por columnas). */
  const pull = (t: number, C: number, slack: number): void => {
    const a = T[t * 4], b = T[t * 4 + 1], c = T[t * 4 + 2], d = T[t * 4 + 3]
    G[0] = -G[3] - G[6] - G[9]
    G[1] = -G[4] - G[7] - G[10]
    G[2] = -G[5] - G[8] - G[11]
    const sum = w[a] * (G[0] ** 2 + G[1] ** 2 + G[2] ** 2) + w[b] * (G[3] ** 2 + G[4] ** 2 + G[5] ** 2) + w[c] * (G[6] ** 2 + G[7] ** 2 + G[8] ** 2) + w[d] * (G[9] ** 2 + G[10] ** 2 + G[11] ** 2)
    if (!(sum > 1e-30)) return
    const s = -C / (sum + slack / (dt * dt))
    for (let k = 0; k < 3; k++) (x[a * 3 + k] += s * w[a] * G[k]), (x[b * 3 + k] += s * w[b] * G[3 + k]), (x[c * 3 + k] += s * w[c] * G[6 + k]), (x[d * 3 + k] += s * w[d] * G[9 + k])
  }
  const shape = (t: number): void => {
    const a = T[t * 4] * 3, b = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3, o = t * 9
    for (let k = 0; k < 3; k++) { const p = x[b + k] - x[a + k], q = x[c + k] - x[a + k], r = x[d + k] - x[a + k]; for (let j = 0; j < 3; j++) F[j * 3 + k] = p * B[o + j * 3] + q * B[o + j * 3 + 1] + r * B[o + j * 3 + 2] }
  }
  const last = x.slice(), field = job.forces ? new Field(job.forces) : null, tug = field ? new Float64Array(N * 4) : null
  /** Lo que la frena el aire por cada metro por segundo: media cara de su caja contra lo que pesa. */
  const caught = field ? caughtBy([0, 1, 2].map((c) => hi[c] - lo[c]), w.reduce((s, q) => s + (q > 0 ? 1 / q : 0), 0) * soft.kg) : 0
  let quiet = 0, still = false, most = 0, done = 0
  const each = 1 / job.fps
  /** Lo que un punto se mete en algo que lo empuja hacia (nx, ny, nz), fuera; y mientras aprieta, roza. */
  const touch = (i: number, nx: number, ny: number, nz: number, deep: number): void => {
    if (deep <= 0) return
    shove(i, nx * deep, ny * deep, nz * deep)
    spot(i, x)
    const [ax, ay, az] = P
    spot(i, prev)
    let dx = ax - P[0], dy = ay - P[1], dz = az - P[2]
    const along = dx * nx + dy * ny + dz * nz
    ;(dx -= along * nx), (dy -= along * ny), (dz -= along * nz)
    const slid = hypot(dx, dy, dz), grip = slid > 1e-12 ? Math.min(1, (soft.friction * deep) / slid) : 0
    if (grip) shove(i, -dx * grip, -dy * grip, -dz * grip)
  }
  /** Hacia dónde mira ahora un trozo de su superficie que al empezar miraba a (a, b, d): `c`, en qué cubo está, y `u`, por dónde de él. */
  const facing = (c: number, u: readonly number[], a: number, b: number, d: number): Vec3 => {
    const D = new Float64Array(9), n0 = [a, b, d], out: [number, number, number] = [0, 0, 0]
    for (let k = 0; k < 8; k++) {
      const f = [k & 1 ? u[0] : 1 - u[0], k & 2 ? u[1] : 1 - u[1], k & 4 ? u[2] : 1 - u[2]], g = corners[c * 8 + k] * 3
      for (let e = 0; e < 3; e++) { const dw = (k >> e) & 1 ? f[(e + 1) % 3] * f[(e + 2) % 3] : -f[(e + 1) % 3] * f[(e + 2) % 3]; D[e * 3] += dw * x[g]; D[e * 3 + 1] += dw * x[g + 1]; D[e * 3 + 2] += dw * x[g + 2] }
    }
    for (let y = 0; y < 3; y++) { const i = (y + 1) % 3, j = (y + 2) % 3; for (let e = 0; e < 3; e++) { const p = ((e + 1) % 3) * 3, q = ((e + 2) % 3) * 3; out[y] += n0[e] * (D[p + i] * D[q + j] - D[p + j] * D[q + i]) } }
    const l = hypot(out[0], out[1], out[2]) || 1
    return [out[0] / l, out[1] / l, out[2] / l]
  }
  // Hacia dónde mira cada punto que choca, y por dónde de su cubo está
  const looks = new Float64Array(probes.length * 6)
  if (job.skin) probes.forEach((i, k) => {
    const c = home[i], o = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))]
    if (contactsOf(job.skin!, verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2], h, HIT, 0)) looks.set([HIT[3], HIT[4], HIT[5]], k * 6)
    for (let e = 0; e < 3; e++) looks[k * 6 + 3 + e] = (verts[i * 3 + e] - org[e]) / h - o[e]
  })
  const box = new Float64Array(6), span = new Float64Array(fill.length * 6), full: number[] = []
  for (let c = 0; c < fill.length; c++) if (fill[c]) full.push(c)
  /** Los cubos que pasan por cada casilla de una rejilla del mundo, para encontrar en cuál ha caído un punto. */
  let bins = new Map<number, number[]>()
  const bin = (a: number, b: number, c: number): number => (a + 512) + 1024 * ((b + 512) + 1024 * (c + 512)), wide = 1.5 * h
  const self = {
    get still(): boolean { return still },
    job, h, box, probes: probes.length,
    /** Qué quieto tiene cerca cada punto, para todo el paso. */
    look(): void {
      if (collider) probes.forEach((i, k) => { spot(i, x); const o = corners[home[i] * 8] * 3; hits[k] = contactsOf(collider, P[0], P[1], P[2], SKIN + hypot(v[o], v[o + 1], v[o + 2]) * STEP * 1.6 + 0.25 * h, near, k * 6 * CONTACTS) })
    },
    /** Avanza una parte del paso, sin mirar aún nada. */
    /** Lo que hacen las fuerzas de la escena en cada esquina, en este paso: el aire empuja por igual a toda ella, según lo que asoma y lo que pesa. */
    feel(t): void {
      if (!field || !tug) return
      field.at(t)
      tug.fill(0)
      for (let i = 0; i < N; i++) {
        const a = i * 4, X = x[i * 3], Y = x[i * 3 + 1], Z = x[i * 3 + 2]
        if (field.pulls) field.pull(X, Y, Z, tug, a)
        if (field.thicks) tug[a + 3] = field.thick(X, Y, Z)
        if (field.airy) { AIR.fill(0); field.air(X, Y, Z, AIR); for (let e = 0; e < 3; e++) AIR[e] -= v[i * 3 + e]; const k = (caught * hypot(AIR[0], AIR[1], AIR[2])) / (1 + caught * hypot(AIR[0], AIR[1], AIR[2]) * STEP); for (let e = 0; e < 3; e++) tug[a + e] += AIR[e] * k }
      }
    },
    move(): void {
      const slow = Math.exp(-0.1 * dt)
      if (tug) for (let i = 0; i < N; i++) { const k = tug[i * 4 + 3] ? Math.exp(-tug[i * 4 + 3] * dt) : 1; for (let e = 0; e < 3; e++) v[i * 3 + e] = (v[i * 3 + e] + tug[i * 4 + e] * dt) * k }
      for (let i = 0; i < N * 3; i++) { if (i % 3 === 2) v[i] -= gravity * dt; v[i] *= slow; prev[i] = x[i]; x[i] += v[i] * dt }
    },
    /** Vuelve hacia su forma. */
    hold(): void {
      for (let t = 0; t < nt; t++) {
        const o = t * 9
        shape(t)
        // Que no cambie de volumen
        const f = F, c0 = f[4] * f[8] - f[5] * f[7], c1 = f[5] * f[6] - f[3] * f[8], c2 = f[3] * f[7] - f[4] * f[6], det = f[0] * c0 + f[1] * c1 + f[2] * c2
        const H = [c0, c1, c2, f[7] * f[2] - f[8] * f[1], f[8] * f[0] - f[6] * f[2], f[6] * f[1] - f[7] * f[0], f[1] * f[5] - f[2] * f[4], f[2] * f[3] - f[0] * f[5], f[0] * f[4] - f[1] * f[3]]
        for (let e = 0; e < 3; e++) for (let k = 0; k < 3; k++) G[3 + e * 3 + k] = H[k] * B[o + e] + H[3 + k] * B[o + 3 + e] + H[6 + k] * B[o + 6 + e]
        pull(t, det - gamma, 1 / (la * V[t]))
        // Que no se estire
        shape(t)
        const r = Math.sqrt(f[0] ** 2 + f[1] ** 2 + f[2] ** 2 + f[3] ** 2 + f[4] ** 2 + f[5] ** 2 + f[6] ** 2 + f[7] ** 2 + f[8] ** 2)
        for (let e = 0; e < 3; e++) for (let k = 0; k < 3; k++) G[3 + e * 3 + k] = (f[k] * B[o + e] + f[3 + k] * B[o + 3 + e] + f[6 + k] * B[o + 6 + e]) / r
        pull(t, r, 1 / (mu * V[t]))
      }
    },
    /** Lo que se mete en lo quieto, fuera; y acaba la parte del paso. */
    land(): void {
      probes.forEach((i, k) => {
        spot(i, x)
        if (ground !== null) touch(i, 0, 0, 1, ground + SKIN - P[2])
        for (let c = 0; c < hits[k]; c++) { const o = (k * CONTACTS + c) * 6; spot(i, x); touch(i, near[o + 3], near[o + 4], near[o + 5], SKIN - ((P[0] - near[o]) * near[o + 3] + (P[1] - near[o + 1]) * near[o + 4] + (P[2] - near[o + 2]) * near[o + 5])) }
      })
      for (let i = 0; i < N * 3; i++) v[i] = (x[i] - prev[i]) / dt
      calm(v, x, w, N, 1 - Math.exp(-soft.damp * dt))
    },
    close(step: number): void {
      // La masa se queda como está: lo que es su reposo se va hacia donde ha quedado
      if (soft.keep) for (let t = 0; t < nt; t++) { shape(t); const off = Math.hypot(F[0] - 1, F[4] - 1, F[8] - 1, F[1], F[2], F[3], F[5], F[6], F[7]); if (off > yields) settle(B, t * 9, F, (soft.keep * 0.3 * (off - yields)) / off) }
      let fast = 0, z0 = Infinity, z1 = -Infinity
      // De un paso al siguiente, no lo que dice la velocidad: un punto apretado contra otro empuja sin moverse
      for (let i = 0; i < N * 3; i += 3) fast = Math.max(fast, ((x[i] - last[i]) ** 2 + (x[i + 1] - last[i + 1]) ** 2 + (x[i + 2] - last[i + 2]) ** 2) / STEP ** 2)
      last.set(x)
      const now = (step + 1) * STEP
      if (now >= (done + 1) * each - 1e-9) { const p = place(x); for (let i = 2; i < p.length; i += 3) (z0 = Math.min(z0, p[i])), (z1 = Math.max(z1, p[i])); most = Math.max(most, 1 - (z1 - z0) / tall); frames.push(p); done++ }
      quiet = Math.sqrt(fast) < 0.012 * Math.sqrt(9.81 * tall) ? quiet + 1 : 0
      still = quiet > 15
    },
    result(): SoftResult {
      let deep = 0
      for (const i of probes) { spot(i, x); if (ground !== null) deep = Math.max(deep, ground - P[2]) }
      return { frames, still, cells, squash: Math.max(0, most), deep }
    },

    // ---- unas con otras
    /** Hasta dónde llega ahora, ella y cada cubo suyo. */
    bound(): void {
      box.fill(Infinity, 0, 3)
      box.fill(-Infinity, 3)
      for (const c of full) {
        const L = c * 6
        for (let e = 0; e < 3; e++) {
          let lo1 = Infinity, hi1 = -Infinity
          for (let k = 0; k < 8; k++) { const q = x[corners[c * 8 + k] * 3 + e]; if (q < lo1) lo1 = q; if (q > hi1) hi1 = q }
          span[L + e] = lo1
          span[L + 3 + e] = hi1
          if (lo1 < box[e]) box[e] = lo1
          if (hi1 > box[3 + e]) box[3 + e] = hi1
        }
      }
    },
    /** Apunta por dónde pasan los cubos que pueden tocar a otra. */
    measure(all: readonly Blob[]): void {
      bins = new Map()
      const others = all.filter((b) => b !== self).map((b) => b.box)
      for (const c of full) {
        const L = c * 6
        if (!others.some((b) => span[L] <= b[3] && span[L + 3] >= b[0] && span[L + 1] <= b[4] && span[L + 4] >= b[1] && span[L + 2] <= b[5] && span[L + 5] >= b[2])) continue
        const i1 = Math.floor(span[L + 3] / wide), j1 = Math.floor(span[L + 4] / wide), k1 = Math.floor(span[L + 5] / wide)
        for (let i = Math.floor(span[L] / wide); i <= i1; i++) for (let j = Math.floor(span[L + 1] / wide); j <= j1; j++) for (let k = Math.floor(span[L + 2] / wide); k <= k1; k++) { const key = bin(i, j, k), l = bins.get(key); if (l) l.push(c); else bins.set(key, [c]) }
      }
    },
    /** Si un punto del mundo está dentro de sus cubos, cómo de cerca de su superficie, y por dónde: la busca como era al empezar y la trae a como está. */
    under(px: number, py: number, pz: number): Site | null {
      const list = bins.get(bin(Math.floor(px / wide), Math.floor(py / wide), Math.floor(pz / wide)))
      if (!list) return null
      for (const c of list) {
        const L = c * 6
        if (px < span[L] || px > span[L + 3] || py < span[L + 1] || py > span[L + 4] || pz < span[L + 2] || pz > span[L + 5]) continue
        const o0 = c % nx, o1 = Math.floor(c / nx) % ny, o2 = Math.floor(c / (nx * ny))
        for (const t of TETS[(o0 + o1 + o2) & 1]) {
          const a = corners[c * 8 + t[0]] * 3, b = corners[c * 8 + t[1]] * 3, d = corners[c * 8 + t[2]] * 3, e = corners[c * 8 + t[3]] * 3, ax = x[a], ay = x[a + 1], az = x[a + 2]
          const m0 = x[b] - ax, m1 = x[d] - ax, m2 = x[e] - ax, m3 = x[b + 1] - ay, m4 = x[d + 1] - ay, m5 = x[e + 1] - ay, m6 = x[b + 2] - az, m7 = x[d + 2] - az, m8 = x[e + 2] - az, r0 = px - ax, r1 = py - ay, r2 = pz - az
          const k0 = m4 * m8 - m5 * m7, k1 = m5 * m6 - m3 * m8, k2 = m3 * m7 - m4 * m6, det = m0 * k0 + m1 * k1 + m2 * k2
          if (!(Math.abs(det) > 1e-30)) continue
          const p = (r0 * k0 + r1 * (m2 * m7 - m1 * m8) + r2 * (m1 * m5 - m2 * m4)) / det
          if (p < -1e-6 || p > 1 + 1e-6) continue
          const q = (r0 * k1 + r1 * (m0 * m8 - m2 * m6) + r2 * (m2 * m3 - m0 * m5)) / det
          if (q < -1e-6 || p + q > 1 + 1e-6) continue
          const s = (r0 * k2 + r1 * (m1 * m6 - m0 * m7) + r2 * (m0 * m4 - m1 * m3)) / det
          if (s < -1e-6 || p + q + s > 1 + 1e-6) continue
          // Ese mismo punto, como era al empezar: en su cubo de entonces
          const z = 1 - p - q - s, was = (e: number): number => z * ((t[0] >> e) & 1) + p * ((t[1] >> e) & 1) + q * ((t[2] >> e) & 1) + s * ((t[3] >> e) & 1)
          if (!contactsOf(job.skin!, org[0] + (o0 + was(0)) * h, org[1] + (o1 + was(1)) * h, org[2] + (o2 + was(2)) * h, 3 * h, HIT, 0)) return null
          const near = cell(at(HIT[0], 0), at(HIT[1], 1), at(HIT[2], 2)), c1 = fill[near] ? near : c, u = [(HIT[0] - org[0]) / h - (c1 % nx), (HIT[1] - org[1]) / h - (Math.floor(c1 / nx) % ny), (HIT[2] - org[2]) / h - Math.floor(c1 / (nx * ny))], own = new Float64Array(8)
          for (let k = 0; k < 8; k++) own[k] = (k & 1 ? u[0] : 1 - u[0]) * (k & 2 ? u[1] : 1 - u[1]) * (k & 4 ? u[2] : 1 - u[2])
          return { cell: c1, share: own, u, n0: [HIT[3], HIT[4], HIT[5]] }
        }
      }
      return null
    },
    faces(k: number | Site): Vec3 { return typeof k === "number" ? facing(home[probes[k]], [looks[k * 6 + 3], looks[k * 6 + 4], looks[k * 6 + 5]], looks[k * 6], looks[k * 6 + 1], looks[k * 6 + 2]) : facing(k.cell, k.u, k.n0[0], k.n0[1], k.n0[2]) },
    spotAt(k: number | Site, P: Float64Array, Q: Float64Array): void {
      const num = typeof k === "number", i = num ? probes[k] : 0, c = num ? home[i] : k.cell, S = num ? share : k.share, o = num ? i * 8 : 0
      P[0] = P[1] = P[2] = Q[0] = Q[1] = Q[2] = 0
      for (let e = 0; e < 8; e++) { const s = S[o + e], j = corners[c * 8 + e] * 3; P[0] += s * x[j]; P[1] += s * x[j + 1]; P[2] += s * x[j + 2]; Q[0] += s * prev[j]; Q[1] += s * prev[j + 1]; Q[2] += s * prev[j + 2] }
    },
    ease(k: number | Site): number {
      const num = typeof k === "number", i = num ? probes[k] : 0, c = num ? home[i] : k.cell, S = num ? share : k.share, o = num ? i * 8 : 0
      let sum = 0
      for (let e = 0; e < 8; e++) sum += S[o + e] ** 2 * w[corners[c * 8 + e]]
      return sum
    },
    nudge(k: number | Site, s: number, g: Float64Array, out: Float64Array): void {
      const num = typeof k === "number", i = num ? probes[k] : 0, c = num ? home[i] : k.cell, S = num ? share : k.share, o = num ? i * 8 : 0
      for (let e = 0; e < 8; e++) { const j = corners[c * 8 + e], f = s * S[o + e] * w[j]; for (let a = 0; a < 3; a++) (x[j * 3 + a] += f * g[a]), (prev[j * 3 + a] += f * out[a]) }
    },
  }
  return self
}
const HIT = new Float64Array(6 * CONTACTS)

/** Una cosa dura entre blandas: no se deforma, solo va y gira. Se resuelve como las demás, a base de sitios y no de fuerzas. */
function rock(job: SoftJob): Blob {
  const { verts, collider, ground, gravity, soft } = job, own = verts.length / 3, all = job.more ? Float64Array.from([...verts, ...job.more]) : verts, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < all.length; i++) (lo[i % 3] = Math.min(lo[i % 3], all[i])), (hi[i % 3] = Math.max(hi[i % 3], all[i]))
  const size = Math.max(...hi.map((v, c) => v - lo[c])), h = size / job.detail, tall = hi[2] - lo[2], dt = STEP / SUBSTEPS
  // Lo que pesa y cómo se reparte, por los cubitos que caen dentro
  let m = 0
  const c0: [number, number, number] = [0, 0, 0], I = [0, 0, 0, 0, 0, 0], g = size / 24, cubes: Vec3[] = []
  for (let z = lo[2] + g / 2; z < hi[2]; z += g) for (let y = lo[1] + g / 2; y < hi[1]; y += g) for (let x = lo[0] + g / 2; x < hi[0]; x += g) if (job.inside([x, y, z])) cubes.push([x, y, z])
  if (!cubes.length) cubes.push([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2])
  const each = (job.density ?? 1) * g ** 3
  for (const p of cubes) { m += each; for (let k = 0; k < 3; k++) c0[k] += p[k] / cubes.length }
  for (const p of cubes) { const [a, b, d] = [0, 1, 2].map((k) => p[k] - c0[k]), e = (g * g) / 6; I[0] += each * (b * b + d * d + e); I[1] += each * (a * a + d * d + e); I[2] += each * (a * a + b * b + e); I[3] -= each * a * b; I[4] -= each * a * d; I[5] -= each * b * d }
  const [A, B, C, D, E, F] = I, det = A * (B * C - F * F) - D * (D * C - F * E) + E * (D * F - B * E), J = [(B * C - F * F) / det, (E * F - D * C) / det, (D * F - B * E) / det, (E * F - D * C) / det, (A * C - E * E) / det, (D * E - A * F) / det, (D * F - B * E) / det, (D * E - A * F) / det, (A * B - D * D) / det]
  // Los puntos que chocan, vistos desde su centro, y hacia dónde miran
  const taken = new Set<string>(), ids: number[] = [], fine = h / 2.5
  for (let i = 0; i < all.length / 3; i++) { const key = [0, 1, 2].map((k) => Math.floor(all[i * 3 + k] / fine)).join(); if (!taken.has(key)) (taken.add(key), ids.push(i)) }
  const R0 = new Float64Array(ids.length * 3), N0 = new Float64Array(ids.length * 3)
  ids.forEach((i, k) => { for (let e = 0; e < 3; e++) R0[k * 3 + e] = all[i * 3 + e] - c0[e]; if (job.skin && contactsOf(job.skin, all[i * 3], all[i * 3 + 1], all[i * 3 + 2], h, HIT, 0)) N0.set([HIT[3], HIT[4], HIT[5]], k * 3) })
  const c = Float64Array.from(c0), was = c.slice(), q = Float64Array.of(0, 0, 0, 1), old = q.slice(), v = Float64Array.from(job.v), w = Float64Array.from(job.w), M = new Float64Array(9), L = new Float64Array(9), box = new Float64Array(6), P = new Float64Array(3), Q = new Float64Array(3)
  { const r = [0, 1, 2].map((k) => c0[k] - (lo[k] + hi[k]) / 2); v[0] += w[1] * r[2] - w[2] * r[1]; v[1] += w[2] * r[0] - w[0] * r[2]; v[2] += w[0] * r[1] - w[1] * r[0] }
  /** La matriz de un giro, por columnas. */
  const matrix = (t: Float64Array, o: Float64Array): void => { const [x, y, z, s] = t; o[0] = 1 - 2 * (y * y + z * z); o[1] = 2 * (x * y + z * s); o[2] = 2 * (x * z - y * s); o[3] = 2 * (x * y - z * s); o[4] = 1 - 2 * (x * x + z * z); o[5] = 2 * (y * z + x * s); o[6] = 2 * (x * z + y * s); o[7] = 2 * (y * z - x * s); o[8] = 1 - 2 * (x * x + y * y) }
  const spin = (t: Float64Array, x: number, y: number, z: number): void => { const [a, b, d, e] = t, X = x / 2, Y = y / 2, Z = z / 2, l = [a + X * e + Y * d - Z * b, b + Y * e + Z * a - X * d, d + Z * e + X * b - Y * a, e - X * a - Y * b - Z * d], n = 1 / Math.hypot(...l); for (let k = 0; k < 4; k++) t[k] = l[k] * n }
  matrix(q, M)
  matrix(old, L)
  const local = (k: number | Site, e: number): number => (typeof k === "number" ? R0[k * 3 + e] : k.u[e])
  /** La inercia al revés, en el mundo, por un vector. */
  const turned = (x: number, y: number, z: number): [number, number, number] => { const a = M[0] * x + M[1] * y + M[2] * z, b = M[3] * x + M[4] * y + M[5] * z, d = M[6] * x + M[7] * y + M[8] * z, p = J[0] * a + J[1] * b + J[2] * d, r = J[3] * a + J[4] * b + J[5] * d, s = J[6] * a + J[7] * b + J[8] * d; return [M[0] * p + M[3] * r + M[6] * s, M[1] * p + M[4] * r + M[7] * s, M[2] * p + M[5] * r + M[8] * s] }
  const hits = new Uint8Array(ids.length), near = new Float64Array(ids.length * 6 * CONTACTS), frames: Float64Array[] = [verts.slice()], posed = (): Float64Array => { const out = new Float64Array(own * 3); for (let i = 0; i < own; i++) { const x = verts[i * 3] - c0[0], y = verts[i * 3 + 1] - c0[1], z = verts[i * 3 + 2] - c0[2]; for (let k = 0; k < 3; k++) out[i * 3 + k] = c[k] + M[k] * x + M[3 + k] * y + M[6 + k] * z } return out }
  let quiet = 0, still = false, done = 0
  const last = new Float64Array(7), force = new Float64Array(3), field = job.forces ? new Field(job.forces) : null, tug = new Float64Array(4), caught = field ? caughtBy([0, 1, 2].map((k) => hi[k] - lo[k]), m * soft.kg) : 0
  last.set(c); last.set(q, 3)
  const self: Blob = {
    get still(): boolean { return still },
    job, h, box, probes: ids.length,
    spotAt(k, P, Q): void { const x = local(k, 0), y = local(k, 1), z = local(k, 2); for (let e = 0; e < 3; e++) { P[e] = c[e] + M[e] * x + M[3 + e] * y + M[6 + e] * z; Q[e] = was[e] + L[e] * x + L[3 + e] * y + L[6 + e] * z } },
    faces(k): Vec3 { const [x, y, z] = typeof k === "number" ? [N0[k * 3], N0[k * 3 + 1], N0[k * 3 + 2]] : k.n0; return [M[0] * x + M[3] * y + M[6] * z, M[1] * x + M[4] * y + M[7] * z, M[2] * x + M[5] * y + M[8] * z] },
    ease(k, a, b, d): number {
      const x = local(k, 0), y = local(k, 1), z = local(k, 2), r0 = M[0] * x + M[3] * y + M[6] * z, r1 = M[1] * x + M[4] * y + M[7] * z, r2 = M[2] * x + M[5] * y + M[8] * z, t0 = r1 * d - r2 * b, t1 = r2 * a - r0 * d, t2 = r0 * b - r1 * a, u = turned(t0, t1, t2)
      return 1 / m + t0 * u[0] + t1 * u[1] + t2 * u[2]
    },
    nudge(k, s, g, o): void {
      const x = local(k, 0), y = local(k, 1), z = local(k, 2), r0 = M[0] * x + M[3] * y + M[6] * z, r1 = M[1] * x + M[4] * y + M[7] * z, r2 = M[2] * x + M[5] * y + M[8] * z
      const u = turned(s * (r1 * g[2] - r2 * g[1]), s * (r2 * g[0] - r0 * g[2]), s * (r0 * g[1] - r1 * g[0]))
      for (let e = 0; e < 3; e++) c[e] += (s * g[e]) / m
      if (o[0] || o[1] || o[2]) { const t = turned(s * (r1 * o[2] - r2 * o[1]), s * (r2 * o[0] - r0 * o[2]), s * (r0 * o[1] - r1 * o[0])); for (let e = 0; e < 3; e++) was[e] += (s * o[e]) / m; spin(old, t[0], t[1], t[2]); matrix(old, L) }
      spin(q, u[0], u[1], u[2])
      matrix(q, M)
    },
    look(): void { if (collider) for (let k = 0; k < ids.length; k++) { self.spotAt(k, P, Q); hits[k] = contactsOf(collider, P[0], P[1], P[2], SKIN + (hypot(v[0], v[1], v[2]) + hypot(w[0], w[1], w[2]) * size) * STEP * 1.6 + 0.25 * h, near, k * 6 * CONTACTS) } },
    feel(t): void {
      if (!field) return
      field.at(t)
      tug.fill(0)
      if (field.pulls) field.pull(c[0], c[1], c[2], tug)
      if (field.thicks) tug[3] = field.thick(c[0], c[1], c[2])
      if (field.airy) { AIR.fill(0); field.air(c[0], c[1], c[2], AIR); for (let e = 0; e < 3; e++) AIR[e] -= v[e]; const k = (caught * hypot(AIR[0], AIR[1], AIR[2])) / (1 + caught * hypot(AIR[0], AIR[1], AIR[2]) * STEP); for (let e = 0; e < 3; e++) tug[e] += AIR[e] * k }
    },
    move(): void {
      const slow = Math.exp(-0.1 * dt)
      if (field) { const k = tug[3] ? Math.exp(-tug[3] * dt) : 1; for (let e = 0; e < 3; e++) (v[e] = (v[e] + tug[e] * dt) * k), (w[e] *= k) }
      v[2] -= gravity * dt
      for (let e = 0; e < 3; e++) { v[e] *= slow; w[e] *= slow; was[e] = c[e]; c[e] += v[e] * dt }
      old.set(q)
      L.set(M)
      spin(q, w[0] * dt, w[1] * dt, w[2] * dt)
      matrix(q, M)
    },
    hold(): void {},
    land(): void {
      const touch = (k: number, a: number, b: number, d: number, deep: number): void => {
        if (deep <= 0) return
        const e = 1 / self.ease(k, a, b, d), d0 = P[0] - Q[0], d1 = P[1] - Q[1], d2 = P[2] - Q[2], along = d0 * a + d1 * b + d2 * d, t0 = d0 - along * a, t1 = d1 - along * b, t2 = d2 - along * d, slid = hypot(t0, t1, t2), grip = slid > 1e-12 ? Math.min(1, (soft.friction * deep) / slid) : 0
        force[0] = (deep * a - grip * t0) * e
        force[1] = (deep * b - grip * t1) * e
        force[2] = (deep * d - grip * t2) * e
        self.nudge(k, 1, force, NONE)
      }
      for (let k = 0; k < ids.length; k++) {
        self.spotAt(k, P, Q)
        if (ground !== null) touch(k, 0, 0, 1, ground + SKIN - P[2])
        for (let i = 0; i < hits[k]; i++) { const o = (k * CONTACTS + i) * 6; self.spotAt(k, P, Q); touch(k, near[o + 3], near[o + 4], near[o + 5], SKIN - ((P[0] - near[o]) * near[o + 3] + (P[1] - near[o + 1]) * near[o + 4] + (P[2] - near[o + 2]) * near[o + 5])) }
      }
      for (let e = 0; e < 3; e++) v[e] = (c[e] - was[e]) / dt
      const [a, b, d, e] = q, x = -old[0], y = -old[1], z = -old[2], s = old[3], k = (e * s - a * x - b * y - d * z < 0 ? -2 : 2) / dt
      w[0] = k * (e * x + a * s + b * z - d * y); w[1] = k * (e * y - a * z + b * s + d * x); w[2] = k * (e * z + a * y - b * x + d * s)
    },
    close(step): void {
      const now = (step + 1) * STEP
      if (now >= (done + 1) / job.fps - 1e-9) { frames.push(posed()); done++ }
      const far = hypot(c[0] - last[0], c[1] - last[1], c[2] - last[2]) + size * Math.hypot(q[0] - last[3], q[1] - last[4], q[2] - last[5], q[3] - last[6])
      last.set(c)
      last.set(q, 3)
      quiet = far / STEP < 0.012 * Math.sqrt(9.81 * tall) ? quiet + 1 : 0
      still = quiet > 15
    },
    result(): SoftResult { let deep = 0; for (let k = 0; k < ids.length; k++) { self.spotAt(k, P, Q); if (ground !== null) deep = Math.max(deep, ground - P[2]) } return { frames, still, cells: cubes.length, squash: 0, deep } },
    bound(): void { box.fill(Infinity, 0, 3); box.fill(-Infinity, 3); for (let k = 0; k < ids.length; k++) { self.spotAt(k, P, Q); for (let e = 0; e < 3; e++) { if (P[e] < box[e]) box[e] = P[e]; if (P[e] > box[3 + e]) box[3 + e] = P[e] } } },
    measure(): void {},
    under(px, py, pz): Site | null {
      const x = px - c[0], y = py - c[1], z = pz - c[2], r = [M[0] * x + M[1] * y + M[2] * z, M[3] * x + M[4] * y + M[5] * z, M[6] * x + M[7] * y + M[8] * z]
      if (!contactsOf(job.skin!, r[0] + c0[0], r[1] + c0[1], r[2] + c0[2], 3 * h, HIT, 0) || DEPTH[0] > 0.25 * h) return null
      return { cell: -1, share: NONE, u: [HIT[0] - c0[0], HIT[1] - c0[1], HIT[2] - c0[2]], n0: [HIT[3], HIT[4], HIT[5]] }
    },
  }
  return self
}

/** Frena lo que tiembla sin frenar lo que cae ni lo que gira: cada punto se acerca a la velocidad que tendría si fuera de piedra. */
function calm(v: Float64Array, x: Float64Array, w: Float64Array, n: number, k: number): void {
  if (!(k > 0)) return
  let m = 0
  const c = [0, 0, 0], u = [0, 0, 0], L = [0, 0, 0], I = [0, 0, 0, 0, 0, 0]
  for (let i = 0; i < n; i++) { const q = 1 / w[i]; m += q; for (let a = 0; a < 3; a++) (c[a] += q * x[i * 3 + a]), (u[a] += q * v[i * 3 + a]) }
  for (let a = 0; a < 3; a++) (c[a] /= m), (u[a] /= m)
  for (let i = 0; i < n; i++) {
    const q = 1 / w[i], a = x[i * 3] - c[0], b = x[i * 3 + 1] - c[1], d = x[i * 3 + 2] - c[2], p = v[i * 3], r = v[i * 3 + 1], s = v[i * 3 + 2]
    ;(L[0] += q * (b * s - d * r)), (L[1] += q * (d * p - a * s)), (L[2] += q * (a * r - b * p))
    ;(I[0] += q * (b * b + d * d)), (I[1] += q * (a * a + d * d)), (I[2] += q * (a * a + b * b)), (I[3] -= q * a * b), (I[4] -= q * a * d), (I[5] -= q * b * d)
  }
  const [A, B, C, D, E, F] = I, det = A * (B * C - F * F) - D * (D * C - F * E) + E * (D * F - B * E)
  if (!(Math.abs(det) > 1e-40)) return
  const ox = ((B * C - F * F) * L[0] + (E * F - D * C) * L[1] + (D * F - B * E) * L[2]) / det, oy = ((E * F - D * C) * L[0] + (A * C - E * E) * L[1] + (D * E - A * F) * L[2]) / det, oz = ((D * F - B * E) * L[0] + (D * E - A * F) * L[1] + (A * B - D * D) * L[2]) / det
  for (let i = 0; i < n; i++) {
    const a = x[i * 3] - c[0], b = x[i * 3 + 1] - c[1], d = x[i * 3 + 2] - c[2]
    v[i * 3] += k * (u[0] + oy * d - oz * b - v[i * 3])
    v[i * 3 + 1] += k * (u[1] + oz * a - ox * d - v[i * 3 + 1])
    v[i * 3 + 2] += k * (u[2] + ox * b - oy * a - v[i * 3 + 2])
  }
}
/** El reposo de un tetraedro da un paso hacia su forma de ahora, sin cambiar de volumen: B ← B · (I + k (F⁻¹ − I)). */
function settle(B: Float64Array, o: number, F: Float64Array, k: number): void {
  const c = [F[4] * F[8] - F[5] * F[7], F[2] * F[7] - F[1] * F[8], F[1] * F[5] - F[2] * F[4], F[5] * F[6] - F[3] * F[8], F[0] * F[8] - F[2] * F[6], F[2] * F[3] - F[0] * F[5], F[3] * F[7] - F[4] * F[6], F[1] * F[6] - F[0] * F[7], F[0] * F[4] - F[1] * F[3]], det = F[0] * c[0] + F[3] * c[1] + F[6] * c[2]
  if (!(det > 0.05)) return
  // Lo que se guarda es cómo se ha estirado, no lo que ha girado: con F⁻¹ entera, el giro también se iría al reposo, y no pasa nada: es un sistema de ejes
  const q = Math.cbrt(det), M = c.map((x, i) => (i % 4 ? 0 : 1 - k) + (k * q * x) / det), was = B.slice(o, o + 9)
  // B va por filas de aristas (columna j de D⁻¹ en was[j·3 …]); el producto deja F' = F · (I + k (F⁻¹ − I))
  for (let j = 0; j < 3; j++) for (let e = 0; e < 3; e++) { let s = 0; for (let m = 0; m < 3; m++) s += was[m * 3 + e] * M[j * 3 + m]; B[o + j * 3 + e] = s }
}
