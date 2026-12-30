// Telas: cae, choca, se pliega y se queda quieta. Dinámica basada en posiciones (XPBD) con pasos muy pequeños.
//
// Se resuelve de grueso a fino: primero la caída con pocos triángulos, después los pliegues con los que se pidan. Es
// más rápido y además más fiel: una malla fina resuelta de golpe queda elástica porque no le da tiempo a converger.
//
// La tela resiste mucho al estirarla en la dirección de los hilos y poco al sesgo (`shear`), y casi nada al doblarla
// (`bend`): de esas tres cifras sale el aspecto de cada tejido.

import { Field, type Placeds } from "../core/force.ts"
import { type Vec3, hypot } from "../math/vec.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { refine } from "../mesh/refine.ts"
import { hashU32, noise3 } from "../tex/noise.ts"
import { Share, room, scratch, share, still } from "../side/pool.ts"
import { Body } from "./body.ts"
import { type Collider, type MovingWalls, CONTACTS, drift } from "./collider.ts"
import { type ContactTask, contacts } from "./contacts.ts"
import { BEND, EDGE, FACE, MID, PAIR, PIN, TETHER, TOUCH, VERT, machine } from "./steps.ts"
import { FABRICS } from "./fabrics.ts"

export { FABRICS }

export type Fabric = {
  /** kg/m². */
  density: number
  /** Rigidez al estirar por el hilo y al sesgo, en N/m. */
  stretch: number
  shear: number
  /** Rigidez al doblar, en N·m. */
  bend: number
  /** Grosor en metros. */
  thickness: number
  friction: number
}


export type ClothJob = {
  /** La tela plana (o como se cortó): de aquí salen las medidas de cada hilo. En metros. */
  pattern: PolyMesh
  /** Dónde empieza cada vértice, en el mundo. */
  start: Float64Array
  /** Lado de los triángulos con los que se simula, en metros (al alisar se parten en cuatro). */
  detail: number
  fabric: Fabric
  collider: Collider | null
  /** Distancia a la que se queda de lo que toca. */
  gap: number
  /** Dónde acaba sujeto un punto (se le da su sitio en el patrón y en el mundo al empezar), o null si va suelto. */
  pin?: (pattern: Vec3, origin: Vec3) => Vec3 | null
  gravity: Vec3
  /** Relleno de una pieza cerrada: 1 = todo lo que cabe. */
  fill?: number
  /** Cuánto tira el relleno hacia la forma con la que empieza (body.ts): la parte de lo que le falta que recorre en cada paso. Sin él, solo hay presión. */
  body?: number
  /** Segundos de caída como mucho. */
  seconds: number
  self: boolean
  seed?: number
  /** La malla ya está afinada y en su forma: un solo nivel. */
  single?: boolean
  /** Alisar al acabar (por defecto, sí). */
  polish?: boolean
  /** Otra postura a la que tiene que llegar sin dar de sí (un codo doblado), por los vértices del patrón: cada hilo mide lo más largo de las dos. */
  reach?: Float64Array
  /** Cuánto recuerda los pliegues con los que empieza: 0, ninguno, y tiende a ser lisa; 1, vuelve siempre a ellos, como una prenda muy usada. */
  keep?: number
  /** Viento, en m/s, y cuánto racheado lleva: 0, parejo; 1, a golpes. */
  wind?: { readonly v: Vec3; readonly gust: number }
  /** Las fuerzas de la escena que nota (core/force.ts). */
  forces?: Placeds
  /** Apuntar cómo va, tantas veces por segundo. Se calcula de una vez, con una sola malla: así va seguido de principio a fin. `from`: desde qué segundo se apunta. */
  film?: { readonly fps: number; readonly from: number }
  /**
   * Con `film`: aquello con lo que choca y lo sujeto se mueven mientras dura (la manga de un brazo que se dobla). `walls` hace de `collider`; `spot` dice dónde
   * está, `frame` fotogramas después de empezar (a 60 por segundo), un punto sujeto que al empezar estaba en `origin`.
   */
  moving?: {
    readonly walls: MovingWalls | null
    readonly spot: (origin: Vec3, frame: number) => Vec3
    /** Dónde la quiere en cada fotograma lo que lleva dentro (un forro, un relleno, las costuras), vértice a vértice del patrón, y con qué fuerza: a cuántas oscilaciones por segundo vuelve. */
    readonly hold?: { readonly to: (frame: number) => Float64Array; readonly hertz: number }
  }
}
export type ClothResult = {
  /** La tela ya afinada, plana y como ha quedado: mismas caras. */
  pattern: PolyMesh
  positions: Float64Array
  /** Con `film`: dónde estaba cada vértice en cada apunte. */
  frames?: Float64Array[]
  stats: { verts: number; faces: number; levels: number; simulated: number; still: boolean; speed: number; stretch: number; contacts: number; inside: number; depth: number }
}

const FRAME = 1 / 60, SUBSTEPS = 12
const CALM: NonNullable<ClothJob["wind"]> = { v: [0, 0, 0], gust: 0 }

/** Los números de 0 a `n`, en un orden cualquiera pero siempre el mismo. */
function scattered(n: number, b: number, c: number): Int32Array {
  if (n >= 2 ** 21) return Int32Array.from({ length: n }, (_, i) => i).sort((p, q) => hashU32(p, b, c) - hashU32(q, b, c))
  // Cada uno con su azar delante: así los ordena una lista de números, sin llamar a nadie por cada pareja
  const keys = new Float64Array(n)
  for (let i = 0; i < n; i++) keys[i] = hashU32(i, b, c) * 2 ** 21 + i
  keys.sort()
  return Int32Array.from(keys, (k) => k % 2 ** 21)
}

/** Cambia al azar la diagonal de los cuadros: con todas hacia el mismo lado, los pliegues saldrían torcidos. */
export function shuffle(m: PolyMesh, seed: number): PolyMesh {
  const { P, FR, FM } = m, FV = Int32Array.from(m.FV), touched = new Uint8Array(m.nf), rim = new Uint8Array(m.nv), N = m.faceNormals(), edges = m.edges(), { a: A, b: B, one, two, many } = edges.flat(), made = new Set<number>()
  /** Dos veces lo que ocupa un triángulo, con signo: negativo si mira al revés que la cara `f`. */
  const area = (f: number, i: number, j: number, k: number): number => {
    const x = P[j * 3] - P[i * 3], y = P[j * 3 + 1] - P[i * 3 + 1], z = P[j * 3 + 2] - P[i * 3 + 2], u = P[k * 3] - P[i * 3], v = P[k * 3 + 1] - P[i * 3 + 1], w = P[k * 3 + 2] - P[i * 3 + 2]
    return (y * w - z * v) * N[f * 3] + (z * u - x * w) * N[f * 3 + 1] + (x * v - y * u) * N[f * 3 + 2]
  }
  const flat = (e: number): number => { const f = one[e] * 3, g = two[e] * 3; return N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2] }, dist = (i: number, j: number): number => hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2])
  // Ninguna diagonal une dos puntos del borde: en una pieza cosida, las dos telas quedarían pegadas por ahí
  for (let e = 0; e < A.length; e++) if (many[e] !== 2 || flat(e) < 0.5) rim[A[e]] = rim[B[e]] = 1
  for (let e = 0; e < A.length; e++) {
    const f = one[e], g = two[e], a = A[e], b = B[e]
    if (many[e] !== 2 || touched[f] || touched[g] || FR[f] !== FR[g] || FM[f] !== FM[g] || flat(e) < 0.9999) continue
    const i = f * 3, j = g * 3, c = FV[i] + FV[i + 1] + FV[i + 2] - a - b, d = FV[j] + FV[j + 1] + FV[j + 2] - a - b
    if (rim[c] && rim[d]) continue
    const old = dist(a, b), next = dist(c, d)
    if (next > old * 1.06 || next < old * 0.94 || hashU32(a, b, seed) & 1) continue
    // f recorre a→b (o b→a); los nuevos triángulos conservan el giro
    const forward = (FV[i] === a ? FV[i + 1] : FV[i + 1] === a ? FV[i + 2] : FV[i]) === b, p = forward ? a : b, q = forward ? b : a, lo = Math.min(c, d), hi = Math.max(c, d), id = lo * m.nv + hi
    // Si esos dos puntos ya van unidos (alrededor de uno con solo tres vecinos) quedarían dos triángulos espalda con espalda; y si el cuadro no es convexo, uno del revés
    const s1 = area(f, p, d, c), s2 = area(f, q, c, d), least = (s1 + s2) * 0.01
    if (s1 <= least || s2 <= least || edges.between(lo, hi) >= 0 || made.has(id)) continue
    made.add(id)
    FV[i] = p
    FV[i + 1] = d
    FV[i + 2] = c
    FV[j] = q
    FV[j + 1] = c
    FV[j + 2] = d
    touched[f] = touched[g] = 1
  }
  return new PolyMesh(P, m.FO, FV, FR, FM, m.regions)
}

/** Mitad de cada arista partida: los vértices nuevos toman la media de sus padres, en orden. */
function follow(values: Float64Array, parents: Int32Array, base: number, nv: number): Float64Array {
  const out = new Float64Array(nv * 3)
  out.set(values)
  for (let i = 0; i < parents.length; i += 2) for (let k = 0, v = (base + i / 2) * 3; k < 3; k++) out[v + k] = (out[parents[i] * 3 + k] + out[parents[i + 1] * 3 + k]) / 2
  return out
}

export function simulate(job: ClothJob): ClothResult {
  // Tamaños: del más grueso (unos cientos de triángulos) al pedido, de dos en dos
  let area = 0
  for (let f = 0; f < job.pattern.nf; f++) area += job.pattern.faceArea(f)
  if (job.film) return filmed(job, area)
  const sizes = [job.detail]
  while (!job.single && (area * 4) / (sizes[0] * sizes[0]) > 1600) sizes.unshift(sizes[0] * 2)
  let mesh = job.pattern, x = job.start, origin = job.start
  let levels = 0, simulated = 0, last: { still: boolean; speed: number } = { still: false, speed: 0 }
  sizes.forEach((size, level) => {
    const r = refine(mesh, size)
    // Una tela que ya venía más fina que esto no gana nada con repetir la misma malla
    if (levels && !r.parents.length) return
    levels++
    x = follow(x, r.parents, r.base, r.mesh.nv)
    origin = follow(origin, r.parents, r.base, r.mesh.nv)
    mesh = job.single ? r.mesh : shuffle(r.mesh, (job.seed ?? 1) + level)
    const seconds = level === 0 ? job.seconds : Math.max(0.35, Math.min(0.8, job.seconds * 0.3) * (level === sizes.length - 1 ? 1 : 0.8))
    const run = relax(job, mesh, x, origin, size, seconds, level === 0)
    simulated += run.seconds
    last = run
  })
  const stretch = strainOf(mesh, x)
  if (job.polish !== false) {
    ;({ mesh, x } = polish(job, mesh, x))
    nestle(job, mesh, x)
  }
  return { pattern: mesh, positions: x, stats: { verts: mesh.nv, faces: mesh.nf, levels, simulated, still: last.still, speed: last.speed, stretch, ...clashes(job, mesh, x) } }
}

/** La tela en marcha: una sola malla, el doble de gruesa que la que se ve, y cada apunte alisado igual. */
function filmed(job: ClothJob, area: number): ClothResult {
  const { fps, from } = job.film!, size = job.polish === false ? job.detail : Math.max(job.detail * 2, job.moving ? 0 : Math.sqrt((area * 4) / 2600)), r = refine(job.pattern, size), mesh = shuffle(r.mesh, job.seed ?? 1), x = follow(job.start, r.parents, r.base, r.mesh.nv), notes = from > 0 ? [] : [x.slice()]
  // Lo que la sostiene se da por los vértices del patrón: los de en medio van con los suyos
  const { moving } = job, hold = moving?.hold && r.parents.length ? { ...moving.hold, to: (frame: number) => follow(moving.hold!.to(frame), r.parents, r.base, r.mesh.nv) } : moving?.hold
  const reach = job.reach && r.parents.length ? follow(job.reach, r.parents, r.base, r.mesh.nv) : job.reach
  const run = relax(moving ? { ...job, ...(reach ? { reach } : {}), moving: { ...moving, ...(hold ? { hold } : {}) } } : job, mesh, x, x.slice(), size, job.seconds, true, (time) => { while (time >= from + notes.length / fps - 1e-9) notes.push(x.slice()) })
  if (!notes.length) notes.push(x.slice())
  const fine = moving && job.polish !== false ? rounding(mesh) : null, smoothed = job.polish === false ? null : notes.map((p) => (fine ? { mesh: fine.mesh, x: fine.loop(p) } : polish(job, mesh, p))), pattern = smoothed ? smoothed[0].mesh : mesh, frames = smoothed ? smoothed.map((q) => q.x) : notes, last = frames[frames.length - 1]
  return { pattern, positions: last, frames, stats: { verts: pattern.nv, faces: pattern.nf, levels: 1, simulated: run.seconds, still: run.still, speed: run.speed, stretch: strainOf(mesh, x), ...clashes(job, pattern, last) } }
}

/**
 * Alisa la tela partiendo cada triángulo en cuatro (subdivisión de Loop): quita los picos que deja una malla gruesa en
 * los pliegues. Costuras y bordes conservan su línea. Al patrón se le aplica lo mismo, para que el dibujo no se mueva
 * del sitio. Al final nada queda metido en lo que toca.
 */
function polish(job: ClothJob, m: PolyMesh, x: Float64Array): { mesh: PolyMesh; x: Float64Array } {
  const { mesh, x: X } = rounded(m, x), { collider, gap } = job
  if (collider) scratch(() => {
    const nv = X.length / 3, reach = gap * 1.5 + 0.005, first = touching(collider, X, nv, reach)
    /** Saca un punto de donde esté metido: mueve cada vértice de `ids` lo que falta. */
    const push = (t: ContactTask, k: number, px: number, py: number, pz: number, i: number, j: number): void => {
      for (let h = 0; h < t.count[k]; h++) {
        const c = (k * CONTACTS + h) * 6, nx = t.out[c + 3], ny = t.out[c + 4], nz = t.out[c + 5], deep = gap - ((px - t.out[c]) * nx + (py - t.out[c + 1]) * ny + (pz - t.out[c + 2]) * nz)
        if (deep > 0) for (let q = i; q >= 0; q = q === i ? j : -1) {
          X[q * 3] += nx * deep
          X[q * 3 + 1] += ny * deep
          X[q * 3 + 2] += nz * deep
        }
      }
    }
    for (let i = 0; i < nv; i++) push(first, i, X[i * 3], X[i * 3 + 1], X[i * 3 + 2], i, -1)
    // Donde la tela dobla un canto, también la mitad de cada arista
    const { a, b } = mesh.edges().flat(), some: number[] = [], Q: number[] = [], half = (e: number, k: number): number => (X[a[e] * 3 + k] + X[b[e] * 3 + k]) / 2
    for (let e = 0; e < a.length; e++) if (first.count[a[e]] || first.count[b[e]]) some.push(e), Q.push(half(e, 0), half(e, 1), half(e, 2))
    const mids = touching(collider, Q, some.length, reach)
    for (let k = 0; k < some.length; k++) { const e = some[k]; push(mids, k, half(e, 0), half(e, 1), half(e, 2), a[e], b[e]) }
  })
  return { mesh, x: X }
}
/** Qué tocan `n` puntos seguidos a menos de `reach`, repartido entre los hilos. Vale hasta que acabe el `scratch`. */
function touching(c: Collider, P: ArrayLike<number>, n: number, reach: number): ContactTask {
  const task: ContactTask = { nodesF: still(c.tree.nodesF), nodesI: c.tree.nodesI, tri: still(c.tri), nrm: still(c.nrm), Q: room(Float64Array, n * 4), count: room(Uint8Array, n), out: room(Float64Array, n * 6 * CONTACTS), depth: room(Float64Array, n) }
  for (let i = 0; i < n; i++) (task.Q[i * 4] = P[i * 3]), (task.Q[i * 4 + 1] = P[i * 3 + 1]), (task.Q[i * 4 + 2] = P[i * 3 + 2]), (task.Q[i * 4 + 3] = reach)
  share("contacts", contacts, task, n)
  return task
}
/** Cada triángulo en cuatro, por donde pasa una superficie suave. `ends`: de cada vértice nuevo, los dos entre los que ha salido (van detrás de los de antes). */
export function rounded(m: PolyMesh, x: ArrayLike<number>): { mesh: PolyMesh; x: Float64Array; ends: Int32Array } {
  const { mesh, loop, ends } = rounding(m)
  return { mesh, x: loop(x), ends }
}
/** Lo mismo, listo para muchas posturas de la misma malla: la fina, y lo que lleva los puntos de una a la otra. */
export function rounding(m: PolyMesh): { mesh: PolyMesh; loop: (x: ArrayLike<number>) => Float64Array; ends: Int32Array } {
  const { nv, nf, FV } = m, edges = m.edges(), { a: A, b: B, one, two, many } = edges.flat(), ne = A.length, N = m.faceNormals()
  // Por arista, los vértices de enfrente (−1 en un borde o una costura)
  const C = new Int32Array(ne).fill(-1), D = new Int32Array(ne).fill(-1), count = new Uint16Array(nv), rims = new Uint8Array(nv)
  for (let e = 0; e < ne; e++) {
    const a = A[e], b = B[e], f = one[e] * 3, g = two[e] * 3
    count[a]++
    count[b]++
    if (many[e] !== 2 || N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2] < 0.5) {
      rims[a]++
      rims[b]++
      continue
    }
    C[e] = FV[f] + FV[f + 1] + FV[f + 2] - a - b
    D[e] = FV[g] + FV[g + 1] + FV[g + 2] - a - b
  }
  const loop = (p: ArrayLike<number>): Float64Array => {
    const out = new Float64Array((nv + ne) * 3), sum = new Float64Array(nv * 3), rim = new Float64Array(nv * 3)
    for (let e = 0; e < ne; e++) {
      const a = A[e] * 3, b = B[e] * 3, c = C[e] * 3, d = D[e] * 3
      for (let k = 0; k < 3; k++) {
        const pa = p[a + k], pb = p[b + k]
        out[(nv + e) * 3 + k] = c < 0 ? (pa + pb) / 2 : (3 * (pa + pb) + p[c + k] + p[d + k]) / 8
        sum[a + k] += pb
        sum[b + k] += pa
        if (c < 0) {
          rim[a + k] += pb
          rim[b + k] += pa
        }
      }
    }
    for (let i = 0; i < nv; i++) {
      const n = count[i], beta = n === 3 ? 3 / 16 : 3 / (8 * Math.max(1, n)), corner = n === 2
      for (let k = i * 3; k < i * 3 + 3; k++)
        // En un borde sigue la línea; una esquina no se mueve
        out[k] = rims[i] === 2 && !corner ? 0.75 * p[k] + rim[k] / 8 : rims[i] ? p[k] : (1 - n * beta) * p[k] + beta * sum[k]
    }
    return out
  }
  const FO = Int32Array.from({ length: nf * 4 + 1 }, (_, i) => i * 3), V = new Int32Array(nf * 12), FR = new Int32Array(nf * 4), FM = new Int32Array(nf * 4), half = (a: number, b: number): number => nv + (a < b ? edges.between(a, b) : edges.between(b, a))
  for (let f = 0, o = 0; f < nf; f++, o += 12) {
    const a = FV[f * 3], b = FV[f * 3 + 1], c = FV[f * 3 + 2], ab = half(a, b), bc = half(b, c), ca = half(c, a)
    V[o] = a
    V[o + 1] = V[o + 3] = V[o + 9] = ab
    V[o + 2] = V[o + 6] = V[o + 11] = ca
    V[o + 4] = b
    V[o + 5] = V[o + 7] = V[o + 10] = bc
    V[o + 8] = c
    for (let k = f * 4; k < f * 4 + 4; k++) {
      FR[k] = m.FR[f]
      FM[k] = m.FM[f]
    }
  }
  return { mesh: new PolyMesh(loop(m.P), FO, V, FR, FM, m.regions), loop, ends: Int32Array.from({ length: ne * 2 }, (_, i) => (i & 1 ? B : A)[i >> 1]) }
}

/** Una resolución: mueve `x` hasta que se queda quieta o se acaba el tiempo. */
const relax = (...all: Parameters<typeof fall>): ReturnType<typeof fall> => scratch(() => fall(...all))
function fall(job: ClothJob, m: PolyMesh, x: Float64Array, origin: Float64Array, asked: number, seconds: number, first: boolean, watch?: (time: number) => void): { seconds: number; still: boolean; speed: number } {
  const field = job.forces ? new Field(job.forces) : null, tug = field?.pulls || field?.thicks ? new Float32Array(m.nv * 4) : null
  const { fabric, gravity, moving } = job, collider = moving ? (moving.walls?.now ?? null) : job.collider, nv = m.nv, nf = m.nf, FV = Int32Array.from(m.FV), P = m.P, dt = FRAME / SUBSTEPS, dt2 = dt * dt

  // Masa de cada vértice: un tercio de los triángulos que lo tocan
  const w = new Float64Array(nv), rest2 = new Float64Array(nf)
  for (let f = 0; f < nf; f++) {
    const a = m.faceArea(f)
    rest2[f] = a
    for (let c = 0; c < 3; c++) w[FV[f * 3 + c]] += (a * fabric.density) / 3
  }
  for (let i = 0; i < nv; i++) w[i] = w[i] > 0 ? 1 / w[i] : 0
  const pins: number[] = [], goal: number[] = [], from: number[] = []
  if (job.pin)
    for (let i = 0; i < nv; i++) {
      const g = job.pin([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], [origin[i * 3], origin[i * 3 + 1], origin[i * 3 + 2]])
      if (!g) continue
      pins.push(i)
      goal.push(...g)
      from.push(x[i * 3], x[i * 3 + 1], x[i * 3 + 2])
      w[i] = 0
    }

  // Hilos: las aristas. Al sesgo ceden mucho más que a lo largo
  const { a: EA, b: EB, one, two, many } = m.edges().flat(), ne = EA.length, EL = new Float64Array(ne), EC = new Float64Array(ne)
  // Dobleces: cada par de triángulos vecinos (energía de curvatura cuadrática de Bergou y otros, 2006)
  const bi = new Int32Array(ne * 4), bk = new Float64Array(ne * 4), bc = new Float64Array(ne), N = m.faceNormals()
  /** Cotangente del ángulo de un triángulo en `o`. */
  const cot = (o: number, p: number, q: number) => {
    const ux = P[p * 3] - P[o * 3], uy = P[p * 3 + 1] - P[o * 3 + 1], uz = P[p * 3 + 2] - P[o * 3 + 2], vx = P[q * 3] - P[o * 3], vy = P[q * 3 + 1] - P[o * 3 + 1], vz = P[q * 3 + 2] - P[o * 3 + 2]
    return (ux * vx + uy * vy + uz * vz) / (hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) || 1e-12)
  }
  let nb = 0, longest = 0
  for (let e = 0; e < ne; e++) {
    const a = EA[e], b = EB[e], dx = Math.abs(P[a * 3] - P[b * 3]), dy = Math.abs(P[a * 3 + 1] - P[b * 3 + 1]), dz = Math.abs(P[a * 3 + 2] - P[b * 3 + 2]), l = hypot(dx, dy, dz)
    const straight = Math.min(1, Math.max(0, (Math.max(dx, dy, dz) / (l || 1) - 0.7072) / 0.2928))
    EL[e] = l
    if (job.reach) { const Q = job.reach; EL[e] = Math.max(l, hypot(Q[a * 3] - Q[b * 3], Q[a * 3 + 1] - Q[b * 3 + 1], Q[a * 3 + 2] - Q[b * 3 + 2])) }
    EC[e] = 1 / (fabric.shear + (fabric.stretch - fabric.shear) * straight * straight) / dt2
    if (l > longest) longest = l
    if (many[e] !== 2) continue
    const f = one[e] * 3, g = two[e] * 3
    if (N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2] < 0.5) continue // costura
    const c = FV[f] + FV[f + 1] + FV[f + 2] - a - b, k = FV[g] + FV[g + 1] + FV[g + 2] - a - b, c01 = cot(a, b, c), c02 = cot(a, b, k), c03 = cot(b, a, c), c04 = cot(b, a, k), o = nb * 4
    bi[o] = a
    bi[o + 1] = b
    bi[o + 2] = c
    bi[o + 3] = k
    bk[o] = c03 + c04
    bk[o + 1] = c01 + c02
    bk[o + 2] = -c01 - c03
    bk[o + 3] = -c02 - c04
    bc[nb++] = (rest2[one[e]] + rest2[two[e]]) / (3 * fabric.bend) / dt2
  }
  // Una malla que ya viene más fina que lo pedido se mira a su medida
  const size = Math.min(asked, longest)
  // Orden repartido: si se resuelven de un lado a otro, la tela se tuerce hacia ese lado
  const order = scattered(ne, 7, 1), orderB = scattered(nb, 9, 2)

  // Correas: nada se aleja de donde cuelga más de lo que mide la tela hasta allí. Sin ellas, una cortina larga da de sí
  const { far: leash, from: hang } = pins.length ? along(EA, EB, EL, nv, pins) : { far: new Float64Array(0), from: new Int32Array(0) }

  const start = job.body ? x.slice() : null
  // Un soplo minúsculo: una tela perfectamente plana no sabe hacia qué lado doblarse
  if (first) for (let i = 0; i < nv; i++) if (w[i]) for (let k = 0; k < 3; k++) x[i * 3 + k] += ((hashU32(i, k, job.seed ?? 1) >>> 8) / 16777216 - 0.5) * size * 0.01

  // ---------------------------------------------------- todo a la memoria de los pasos (steps.ts), alrededor de su centro
  const org = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let i = k; i < nv * 3; i += 3) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i] } return (lo + hi) / 2 }), [ox, oy, oz] = org
  const X = 0, V = X + nv * VERT, O = V + nv * VERT, BENDS = O + nv * VERT, EDGES = BENDS + nb * BEND, FACES = EDGES + ne * EDGE, PINS = FACES + nf * FACE, TETHERS = PINS + pins.length * PIN, TOUCHES = TETHERS + (pins.length ? nv : 0) * TETHER, MIDS = TOUCHES + (collider ? nv * CONTACTS : 0) * TOUCH, PAIRS = MIDS + (collider ? ne : 0) * MID
  let { buffer, steps } = machine(PAIRS), F = new Float32Array(buffer), I = new Int32Array(buffer)
  F.fill(0, 0, PAIRS / 4)
  for (let i = 0; i < nv; i++) {
    F[i * 4] = x[i * 3] - ox
    F[i * 4 + 1] = x[i * 3 + 1] - oy
    F[i * 4 + 2] = x[i * 3 + 2] - oz
    F[i * 4 + 3] = w[i]
  }
  let bendEnd = BENDS, edgeEnd = EDGES, tetherEnd = TETHERS
  /** Lo que se curva cada doblez cuando nadie lo toca, y a dónde mira ahora: la suma de sus dos caras. */
  const curl = new Float32Array(job.keep ? nb : 0), face = (at: number, sum: Float64Array): number => {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => (I[at + k] - X) / 4), ux = F[b] - F[a], uy = F[b + 1] - F[a + 1], uz = F[b + 2] - F[a + 2], vx = F[c] - F[d], vy = F[c + 1] - F[d + 1], vz = F[c + 2] - F[d + 2]
    sum[0] = uy * vz - uz * vy
    sum[1] = uz * vx - ux * vz
    sum[2] = ux * vy - uy * vx
    return hypot(sum[0], sum[1], sum[2]) || 1
  }, look = new Float64Array(3)
  const bends = (): void => {
    for (let q = 0, at = BENDS / 4; q < curl.length; q++, at += BEND / 4) { if (at * 4 >= bendEnd) break; const k = curl[q] / face(at, look); F[at + 12] = look[0] * k; F[at + 13] = look[1] * k; F[at + 14] = look[2] * k }
  }
  for (let q = 0; q < nb; q++) {
    const h = orderB[q], o = h * 4
    let sum = 0
    for (let k = 0; k < 4; k++) sum += w[bi[o + k]] * bk[o + k] * bk[o + k]
    if (!sum) continue
    const l = -1 / (sum + bc[h]), at = bendEnd / 4
    for (let k = 0; k < 4; k++) {
      I[at + k] = X + bi[o + k] * VERT
      F[at + 4 + k] = bk[o + k]
      F[at + 8 + k] = l * w[bi[o + k]] * bk[o + k]
    }
    if (job.keep) {
      const l = face(at, look)
      let turn = 0
      for (let k = 0; k < 4; k++) for (let e = 0; e < 3; e++) turn += (bk[o + k] * F[bi[o + k] * 4 + e] * look[e]) / l
      curl[(bendEnd - BENDS) / BEND] = turn * job.keep
    }
    bendEnd += BEND
  }
  for (let q = 0; q < ne; q++) {
    const e = order[q], wa = w[EA[e]], wb = w[EB[e]], at = edgeEnd / 4
    if (wa + wb === 0) continue
    I[at] = X + EA[e] * VERT
    I[at + 1] = X + EB[e] * VERT
    F[at + 2] = EL[e]
    F[at + 3] = wa + wb + EC[e]
    F[at + 4] = wa
    F[at + 5] = wb
    edgeEnd += EDGE
  }
  for (let c = 0; c < nf * 3; c++) I[FACES / 4 + c] = X + FV[c] * VERT
  for (let i = 0; i < pins.length; i++) {
    const at = (PINS + i * PIN) / 4
    I[at] = X + pins[i] * VERT
    for (let k = 0; k < 3; k++) {
      F[at + 1 + k] = from[i * 3 + k] - org[k]
      F[at + 5 + k] = goal[i * 3 + k] - from[i * 3 + k]
    }
  }
  if (pins.length) for (let i = 0; i < nv; i++) {
    if (hang[i] < 0 || !w[i]) continue
    I[tetherEnd / 4] = X + i * VERT
    I[tetherEnd / 4 + 1] = X + hang[i] * VERT
    F[tetherEnd / 4 + 2] = leash[i]
    tetherEnd += TETHER
  }
  /** Lleva lo sujeto de donde está en este fotograma a donde estará en el siguiente. */
  const walk = (frame: number): void => {
    for (let i = 0; i < pins.length; i++) {
      const at = (PINS + i * PIN) / 4, q: Vec3 = [goal[i * 3], goal[i * 3 + 1], goal[i * 3 + 2]], a = moving!.spot(q, frame), b = moving!.spot(q, frame + 1)
      for (let k = 0; k < 3; k++) (F[at + 1 + k] = a[k] - org[k]), (F[at + 5 + k] = b[k] - a[k])
    }
  }
  /** Dónde está cada vértice ahora, en el mundo. */
  const back = (): void => { for (let i = 0; i < nv; i++) (x[i * 3] = F[i * 4] + ox), (x[i * 3 + 1] = F[i * 4 + 1] + oy), (x[i * 3 + 2] = F[i * 4 + 2] + oz) }

  const near = collider && new Near(collider, job.gap, nv, ne, Math.max(0.003, size * 0.25), job.gap + size * 0.5, moving?.walls ?? null), crowd = new Crowd(), P3 = Float64Array.from(P)
  // Entre capas de la propia tela
  const own = Math.min(size * 0.75, Math.max(size * 0.45, fabric.thickness * 2, job.gap))
  // Volumen al que tiende una pieza rellena: el máximo de un saco de esa tela por `fill`
  let total = 0
  for (let f = 0; f < nf; f++) total += rest2[f]
  const target = job.fill ? 0.66 * job.fill * (total ** 1.5 / (6 * Math.sqrt(Math.PI))) : 0
  const maxSpeed = watch ? 14 : 5, frames = Math.ceil(seconds / FRAME)
  let quiet = 0, speed = 0, frame = 0, pairEnd = PAIRS
  // Un muelle por vértice, con lo que frena una tela con cuerpo: un tercio de lo que haría falta para que no rebotara
  const hold = moving?.hold, omega = 2 * Math.PI * (hold?.hertz ?? 0), pull = (omega * omega * dt2) / (1 + omega * omega * dt2), calm = 1 - Math.exp(-2 * 0.35 * omega * dt)
  let here = hold ? hold.to(0) : x, there = here
  // Donde los huesos la aplastan contra sí misma (la cara de dentro de un codo) no la sostiene nadie: ahí se pliega ella sola, como pueda
  const firm = new Float32Array(hold ? nv : 0), loosen = (to: Float64Array): void => {
    firm.fill(1)
    for (let e = 0; e < ne; e++) {
      const i = EA[e] * 3, j = EB[e] * 3, r = hypot(to[i] - to[j], to[i + 1] - to[j + 1], to[i + 2] - to[j + 2]) / EL[e]
      if (r >= 0.8) continue
      const u = Math.max(0, (r - 0.4) / 0.4), f = u * u * (3 - 2 * u)
      if (f < firm[EA[e]]) firm[EA[e]] = f
      if (f < firm[EB[e]]) firm[EB[e]] = f
    }
  }
  const carry = new Float32Array(moving && collider ? nv * CONTACTS * 4 : 0), half = new Float32Array(moving && collider ? ne : 0)
  const body = start && new Body(Float32Array.from({ length: nv * 4 }, (_, i) => (i % 4 === 3 ? w[i >> 2] : start[(i >> 2) * 3 + (i % 4)] - org[i % 4])), nv, job.body!)
  for (; frame < frames; frame++) {
    // ---------------------------------------------------- qué hay cerca, una vez por fotograma
    let touchEnd = TOUCHES, midEnd = MIDS, pushed = 0, halves = 0
    if (moving) {
      if (frame) moving.walls?.step()
      walk(frame)
      if (hold) (here = there), (there = hold.to(frame + 1)), loosen(there)
    }
    if (near) {
      near.look(F, V / 4, org)
      for (let i = 0; i < nv; i++) for (let h = 0, o = i * CONTACTS * 4; h < near.count[i]; h++, o += 4) {
        const at = touchEnd / 4
        I[at] = X + i * VERT
        F[at + 1] = near.plane[o]
        F[at + 2] = near.plane[o + 1]
        F[at + 3] = near.plane[o + 2]
        F[at + 4] = near.plane[o + 3]
        if (moving) {
          // Lo que lleva consigo: su plano avanza, y el roce es con lo que se mueve
          const p = pushed++ * 4, q = (i * CONTACTS + h) * 3, x = near.push[q] / SUBSTEPS, y = near.push[q + 1] / SUBSTEPS, z = near.push[q + 2] / SUBSTEPS
          carry[p] = h ? 0 : x
          carry[p + 1] = h ? 0 : y
          carry[p + 2] = h ? 0 : z
          carry[p + 3] = x * F[at + 1] + y * F[at + 2] + z * F[at + 3]
        }
        touchEnd += TOUCH
      }
      near.lookBetween(F, EA, EB, org)
      for (let e = 0; e < ne; e++) {
        if (near.between[e] !== 1) continue
        const at = midEnd / 4, o = e * 4
        I[at] = X + EA[e] * VERT
        I[at + 1] = X + EB[e] * VERT
        F[at + 2] = near.middle[o]
        F[at + 3] = near.middle[o + 1]
        F[at + 4] = near.middle[o + 2]
        F[at + 5] = near.middle[o + 3]
        if (moving) half[halves++] = (near.pushMid[e * 3] * F[at + 2] + near.pushMid[e * 3 + 1] * F[at + 3] + near.pushMid[e * 3 + 2] * F[at + 4]) / SUBSTEPS
        midEnd += MID
      }
    }
    // Las parejas de antes valen mientras nadie se haya movido la mitad de lo que se mira de más
    if (job.self && (!frame || strayed(F, x, nv, org) > (own * 0.25) ** 2)) {
      back()
      const pairs = crowd.pairs(x, nv, own * 1.5, P3, own * 1.6)
      pairEnd = PAIRS + (pairs.length / 2) * PAIR
      if (pairEnd > buffer.byteLength) {
        ;({ buffer, steps } = machine(pairEnd * 1.5))
        F = new Float32Array(buffer)
        I = new Int32Array(buffer)
      }
      for (let q = 0, at = PAIRS / 4; q < pairs.length; q++) I[at + q] = X + pairs[q] * VERT
    }
    // Al final se frena, para que se asiente
    const time = frame / frames, drag = 1 / (1 + (watch ? 0.8 : time < 0.4 ? 1 : time < 0.75 ? 5 : 12) * dt), last = nv * VERT
    if (job.keep) bends()
    const held = !!(job.wind && moving), gusts = held || field?.airy ? blowing(job.wind ?? CALM, frame * FRAME, F, org, FV, nf) : null
    // Lo que hacen las fuerzas de la escena en este fotograma: el aire, a cada cara; lo que tira y lo que frena, a cada punto
    if (field) {
      field.at(frame * FRAME)
      if (field.airy) for (let f = 0; f < nf; f++) { const a = FV[f * 3] * 4; field.air(F[a] + org[0], F[a + 1] + org[1], F[a + 2] + org[2], gusts!, f * 3) }
      if (tug) { tug.fill(0); for (let i = 0; i < nv; i++) { const a = i * 4, x = F[a] + org[0], y = F[a + 1] + org[1], z = F[a + 2] + org[2]; if (field.pulls) field.pull(x, y, z, tug, a); if (field.thicks) tug[a + 3] = field.thick(x, y, z) } }
    }
    /** Con quién va cada uno de los que tocan, `k` veces (1, hacia delante; −1, de vuelta). */
    const along = (k: number): void => { for (let q = 0, at = TOUCHES / 4, d = O / 4; q < pushed * 4; q += 4, at += TOUCH / 4) { const v = d + I[at] / 4; F[v] += k * carry[q]; F[v + 1] += k * carry[q + 1]; F[v + 2] += k * carry[q + 2] } }
    for (let s = 0; s < SUBSTEPS; s++) {
      // Lo sujeto va a su sitio en la primera mitad; si se mueve, a la par
      const go = moving ? 0 : Math.min(1, ((frame + (s + 1) / SUBSTEPS) / frames) * 1.8)
      if (pins.length) steps.pins(PINS, PINS + pins.length * PIN, moving ? (s + 1) / SUBSTEPS : go * go * (3 - 2 * go))
      for (let q = 0, at = TOUCHES / 4 + 4; q < pushed; q++, at += TOUCH / 4) F[at] += carry[q * 4 + 3]
      for (let q = 0, at = MIDS / 4 + 5; q < halves; q++, at += MID / 4) F[at] += half[q]
      if (target) {
        // Presión de un relleno que se resiste a que lo aprieten, con tope para no reventar el paso
        const push = Math.min(60 * fabric.density * 9.8, 4000 * fabric.density * 9.8 * Math.max(0, target / Math.max(steps.volume(FACES, PINS) / 6, target * 0.02) - 1)) * dt / 6
        if (push > 0) steps.inflate(FACES, PINS, V, push)
      }
      // En una prenda en marcha, de un soplo por fotograma: son miles de caras y se mueve lo mismo
      if ((job.wind || field?.airy) && (!held || s === 0)) blow(job.wind ?? CALM, frame * FRAME + s * dt, F, V / 4, org, FV, nf, held ? FRAME : dt, gusts)
      if (tug) for (let i = 0, v = V / 4; i < nv; i++, v += 4) {
        if (!F[i * 4 + 3]) continue
        const k = tug[i * 4 + 3] ? Math.exp(-tug[i * 4 + 3] * dt) : 1
        for (let e = 0; e < 3; e++) F[v + e] = (F[v + e] + tug[i * 4 + e] * dt) * k
      }
      steps.advance(X, last, V, O, gravity[0] * dt, gravity[1] * dt, gravity[2] * dt, dt, drag, maxSpeed)
      steps.bends(BENDS, bendEnd)
      steps.threads(EDGES, edgeEnd)
      if (body) body.hold(F)
      if (hold) for (let i = 0, u = (s + 1) / SUBSTEPS, v = V / 4; i < nv; i++) {
        const o = i * 4, p = i * 3
        if (F[o + 3] && firm[i]) for (let k = 0; k < 3; k++) {
          const a = here[p + k], d = there[p + k] - a
          // La velocidad sale de lo que se mueve: frenar es quedarse corto respecto a quien la lleva
          F[o + k] += firm[i] * pull * (a + d * u - org[k] - F[o + k]) + calm * (d * 60 - F[v + o + k]) * dt
        }
      }
      if (pins.length) steps.tethers(TETHERS, tetherEnd)
      if (pairEnd > PAIRS) steps.layers(PAIRS, pairEnd, own)
      // Contra los objetos, siempre lo último
      if (midEnd > MIDS) steps.mids(MIDS, midEnd)
      if (touchEnd > TOUCHES) {
        if (pushed) along(1)
        steps.touches(TOUCHES, touchEnd, O, fabric.friction)
        if (pushed) along(-1)
      }
      steps.settle(X, last, V, O, 1 / dt)
    }
    speed = 0
    for (let i = V / 4; i < O / 4; i += 4) speed += F[i] * F[i] + F[i + 1] * F[i + 1] + F[i + 2] * F[i + 2]
    speed = Math.sqrt(speed / nv)
    if (!(speed < 1e6)) break
    if (watch) {
      back()
      watch((frame + 1) * FRAME)
    }
    quiet = speed < 0.012 ? quiet + 1 : 0
    if (quiet >= (watch ? 30 : 8) && !job.wind && !field && !moving && frame > 20 && time > (pins.length ? 0.62 : 0.15)) {
      frame++
      break
    }
  }
  near?.end()
  back()
  return { seconds: frame * FRAME, still: speed < 0.08, speed }
}

/** Lo más que se ha apartado un vértice de donde estaba en `x`, al cuadrado. */
function strayed(F: Float32Array, x: Float64Array, nv: number, [ox, oy, oz]: readonly number[]): number {
  let most = 0
  for (let i = 0, o = 0; i < nv; i++, o += 3) {
    const dx = F[i * 4] + ox - x[o], dy = F[i * 4 + 1] + oy - x[o + 1], dz = F[i * 4 + 2] + oz - x[o + 2], d = dx * dx + dy * dy + dz * dz
    if (d > most) most = d
  }
  return most
}

/** Lo que empuja el aire a una lámina que se le pone delante, por m² y (m/s)². */
const AIR = 0.75
/**
 * El viento sobre cada triángulo: empuja lo que le da de cara, contando lo que él ya se mueve. No sopla parejo: lleva remolinos que viajan
 * con él, y al pasar es lo que hace ondear una bandera.
 */
function blow({ v: [ax, ay, az], gust }: NonNullable<ClothJob["wind"]>, t: number, F: Float32Array, V: number, [ox, oy, oz]: readonly number[], FV: Int32Array, nf: number, dt: number, gusts: Float32Array | null = null): void {
  const speed = hypot(ax, ay, az), k = 1.6, swirl = (0.18 + 0.5 * gust) * speed, gale = 1 + 0.6 * gust * noise3(t * 0.9, 3.3, 7.7, 5)
  for (let f = 0; f < nf; f++) {
    const i = FV[f * 3], j = FV[f * 3 + 1], l = FV[f * 3 + 2], a = i * 4, b = j * 4, c = l * 4, p = V + a, q = V + b, r = V + c, o = f * 3
    const cx = gusts ? 0 : (F[a] + F[b] + F[c]) / 3 + ox - ax * t, cy = gusts ? 0 : (F[a + 1] + F[b + 1] + F[c + 1]) / 3 + oy - ay * t, cz = gusts ? 0 : (F[a + 2] + F[b + 2] + F[c + 2]) / 3 + oz - az * t
    const rx = (gusts ? gusts[o] : ax * gale + swirl * noise3(cx * k, cy * k, cz * k, 11)) - (F[p] + F[q] + F[r]) / 3, ry = (gusts ? gusts[o + 1] : ay * gale + swirl * noise3(cx * k, cy * k, cz * k, 12)) - (F[p + 1] + F[q + 1] + F[r + 1]) / 3, rz = (gusts ? gusts[o + 2] : az * gale + 0.6 * swirl * noise3(cx * k, cy * k, cz * k, 13)) - (F[p + 2] + F[q + 2] + F[r + 2]) / 3
    const ux = F[b] - F[a], uy = F[b + 1] - F[a + 1], uz = F[b + 2] - F[a + 2], tx = F[c] - F[a], ty = F[c + 1] - F[a + 1], tz = F[c + 2] - F[a + 2], nx = uy * tz - uz * ty, ny = uz * tx - ux * tz, nz = ux * ty - uy * tx, len = hypot(nx, ny, nz)
    if (!(len > 1e-14)) continue
    // len es el doble del área; un tercio de la fuerza, a cada esquina
    const facing = (rx * nx + ry * ny + rz * nz) / len, push = (AIR * Math.abs(facing) * facing * len * dt) / 6 / len
    for (const o of [a, b, c]) { const m = push * F[o + 3]; F[V + o] += nx * m; F[V + o + 1] += ny * m; F[V + o + 2] += nz * m }
  }
}

/** El aire que le llega a cada triángulo en un fotograma: en una prenda de miles de caras no se vuelve a contar en cada paso. */
function blowing({ v: [ax, ay, az], gust }: NonNullable<ClothJob["wind"]>, t: number, F: Float32Array, [ox, oy, oz]: readonly number[], FV: Int32Array, nf: number): Float32Array {
  const speed = hypot(ax, ay, az), k = 1.6, swirl = (0.18 + 0.5 * gust) * speed, gale = 1 + 0.6 * gust * noise3(t * 0.9, 3.3, 7.7, 5), out = new Float32Array(nf * 3)
  for (let f = 0; f < nf; f++) {
    const a = FV[f * 3] * 4, x = (F[a] + ox - ax * t) * k, y = (F[a + 1] + oy - ay * t) * k, z = (F[a + 2] + oz - az * t) * k
    out[f * 3] = ax * gale + swirl * noise3(x, y, z, 11)
    out[f * 3 + 1] = ay * gale + swirl * noise3(x, y, z, 12)
    out[f * 3 + 2] = az * gale + 0.6 * swirl * noise3(x, y, z, 13)
  }
  return out
}

/** Lo que hay por la tela desde cada vértice hasta el más cercano de `starts`, y cuál es (−1, ninguno). A más de `most` no se sigue. */
function along(A: Int32Array, B: Int32Array, L: Float64Array, nv: number, starts: readonly number[], most = Infinity): { far: Float64Array; from: Int32Array } {
  const far = new Float64Array(nv).fill(Infinity), from = new Int32Array(nv).fill(-1), at = new Int32Array(nv + 1), to = new Int32Array(A.length * 2), long = new Float64Array(A.length * 2)
  for (let e = 0; e < A.length; e++) at[A[e] + 1]++, at[B[e] + 1]++
  for (let i = 0; i < nv; i++) at[i + 1] += at[i]
  const fill = at.slice(0, nv), next = new Uint8Array(nv)
  for (let e = 0; e < A.length; e++) {
    const p = fill[A[e]]++, q = fill[B[e]]++
    to[p] = B[e]
    to[q] = A[e]
    long[p] = long[q] = L[e]
  }
  for (const s of starts) (far[s] = 0), (from[s] = s)
  // Por oleadas
  for (let front = starts; front.length; ) {
    const more: number[] = []
    for (const a of front) next[a] = 0
    for (const a of front) for (let k = at[a]; k < at[a + 1]; k++) {
      const b = to[k], l = far[a] + long[k]
      if (!(l < far[b] - 1e-12) || l > most) continue
      far[b] = l
      from[b] = from[a]
      if (!next[b]) (next[b] = 1), more.push(b)
    }
    front = more
  }
  return { far, from }
}

/** Lo que se acerca la tela a lo que toca, una vez quieta, y en cuántas veces lo que baja se reparte la rampa: más corta, se ve el contorno de lo posado. */
const LOOSE = 0.0012, RAMP = 25
/**
 * Posa la tela sobre aquello en lo que descansa. La simulación la deja a milímetro y medio, para que ninguna esquina asome
 * entre dos hilos; donde lo de abajo es liso no hace falta, y ese hueco se ve como una raya negra bajo el borde.
 */
function nestle(job: ClothJob, m: PolyMesh, x: Float64Array): void {
  const { collider, gap } = job
  if (!collider) return
  scratch(() => {
    const nv = m.nv, { a, b } = m.edges().flat(), { count, out, depth } = touching(collider, x, nv, gap * 1.6), side = (i: number): number => i * 6 * CONTACTS + 3
    let drop = Float64Array.from({ length: nv }, (_, i) => (count[i] === 1 ? Math.max(0, depth[i] - gap + LOOSE) : 0))
    // Solo si alrededor también descansa y mirando al mismo lado
    const lies = Uint8Array.from(drop, (d) => (d > 0 ? 1 : 0)), near = new Uint16Array(nv)
    for (let e = 0; e < a.length; e++) {
      const i = a[e], j = b[e], p = side(i), q = side(j)
      if (!drop[i] || !drop[j] || out[p] * out[q] + out[p + 1] * out[q + 1] + out[p + 2] * out[q + 2] < 0.98) lies[i] = lies[j] = 0
      near[i]++
      near[j]++
    }
    // De lo que no descansa a lo posado se baja poco a poco: un escalón de tres milímetros se vería como una marca en la tela
    const up: number[] = [], wide = RAMP * Math.max(0, gap - LOOSE), L = Float64Array.from(a, (i, e) => hypot(x[i * 3] - x[b[e] * 3], x[i * 3 + 1] - x[b[e] * 3 + 1], x[i * 3 + 2] - x[b[e] * 3 + 2]))
    for (let i = 0; i < nv; i++) if (!lies[i]) up.push(i)
    const { far } = along(a, b, L, nv, up, wide)
    for (let i = 0; i < nv; i++) if (far[i] < wide) { const u = far[i] / wide; drop[i] *= u * u * (3 - 2 * u) }
    for (let k = 0; k < 4; k++) {
      const sum = new Float64Array(nv)
      for (let e = 0; e < a.length; e++) (sum[a[e]] += drop[b[e]]), (sum[b[e]] += drop[a[e]])
      drop = drop.map((d, i) => Math.min(d, sum[i] / Math.max(1, near[i])))
    }
    for (let i = 0; i < nv; i++) if (drop[i]) for (let k = 0; k < 3; k++) x[i * 3 + k] -= out[side(i) + k] * drop[i]
  })
}

/** Cuánto se han estirado de media los hilos (al sesgo una tela cede de forma natural y no cuenta). */
function strainOf(m: PolyMesh, x: Float64Array): number {
  const P = m.P
  // Lo que ha crecido entre lo que medía, y no la media de cada arista: una de una milésima de milímetro que se mueve un pelo daría millones
  let strain = 0, long = 0
  for (const key of m.edges().keys()) {
    const [a, b] = m.edgeFromKey(key), dx = Math.abs(P[a * 3] - P[b * 3]), dy = Math.abs(P[a * 3 + 1] - P[b * 3 + 1]), dz = Math.abs(P[a * 3 + 2] - P[b * 3 + 2]), l0 = hypot(dx, dy, dz)
    if (!l0 || Math.max(dx, dy, dz) < l0 * 0.98) continue
    strain += Math.max(0, hypot(x[a * 3] - x[b * 3], x[a * 3 + 1] - x[b * 3 + 1], x[a * 3 + 2] - x[b * 3 + 2]) - l0)
    long += l0
  }
  return strain / Math.max(1e-12, long)
}
/** Triángulos que tocan algo y los que se han metido dentro. */
function clashes(job: ClothJob, m: PolyMesh, x: Float64Array): { contacts: number; inside: number; depth: number } {
  let contacts = 0, inside = 0, depth = 0
  const { collider } = job, { FV, nf } = m
  if (collider) scratch(() => {
    const Q = new Float64Array(nf * 3)
    for (let f = 0; f < nf; f++) for (let k = 0; k < 3; k++) Q[f * 3 + k] = (x[FV[f * 3] * 3 + k] + x[FV[f * 3 + 1] * 3 + k] + x[FV[f * 3 + 2] * 3 + k]) / 3
    const t = touching(collider, Q, nf, job.gap * 2.5)
    for (let f = 0; f < nf; f++) {
      if (!t.count[f]) continue
      contacts++
      if (t.depth[f] >= -1e-4) continue
      inside++
      depth = Math.max(depth, -t.depth[f])
    }
  })
  return { contacts, inside, depth }
}

/**
 * Lo que tiene cerca cada vértice, y la mitad de las aristas que doblan por encima de un canto. No se vuelve a preguntar por lo que apenas se ha movido: se
 * mira un poco más lejos de lo que hace falta, y mientras no se salga de ese margen vale lo de antes. Lo demás se reparte entre los hilos.
 */
class Near {
  /** De cada vértice, cuántos contactos y sus planos: hacia dónde miran y a qué altura queda la tela apoyada. */
  readonly count: Uint8Array
  readonly plane: Float32Array
  /** De cada arista: 1, hay plano; 0, no hay nada cerca; 2, no hace falta mirarla. */
  readonly between: Uint8Array
  readonly middle: Float32Array
  /** Si lo que toca se mueve: cuánto, hasta el fotograma siguiente, en cada contacto y en la mitad de cada arista. */
  readonly push: Float32Array
  readonly pushMid: Float32Array
  private walls: MovingWalls | null
  private asked: Float32Array
  private askedMid: Float32Array
  private gap: number
  private pad: number
  private span: number
  private slip: number
  private ids: Int32Array
  private task: ContactTask
  private crew: Share<ContactTask>

  /** `pad`: lo que se mira de más por si acaso. `span`: hasta dónde se mira desde la mitad de una arista. */
  constructor(c: Collider, gap: number, nv: number, ne: number, pad: number, span: number, walls: MovingWalls | null = null) {
    this.walls = walls
    this.push = new Float32Array(walls ? nv * CONTACTS * 3 : 0)
    this.pushMid = new Float32Array(walls ? ne * 3 : 0)
    this.gap = gap
    this.pad = pad
    this.span = span
    this.slip = pad * 0.2
    this.count = new Uint8Array(nv)
    this.plane = new Float32Array(nv * CONTACTS * 4)
    this.between = new Uint8Array(ne)
    this.middle = new Float32Array(ne * 4)
    this.asked = new Float32Array(nv * 4).fill(-1)
    this.askedMid = new Float32Array(ne * 4).fill(-1)
    const most = Math.max(nv, ne)
    this.ids = new Int32Array(most)
    this.task = { nodesF: still(c.tree.nodesF), nodesI: c.tree.nodesI, tri: still(c.tri), nrm: still(c.nrm), Q: room(Float64Array, most * 4), count: room(Uint8Array, most), out: room(Float64Array, most * 6 * CONTACTS), depth: room(Float64Array, most), ...(walls ? { which: room(Int32Array, most * CONTACTS) } : {}) }
    this.crew = new Share("contacts", contacts, this.task)
  }

  look(F: Float32Array, V: number, [ox, oy, oz]: readonly number[]): void {
    const { asked, count, plane, slip, ids, gap, walls, push } = this, { Q, out, which } = this.task, s2 = walls ? -1 : slip * slip, more = walls?.reach ?? 0
    let n = 0
    for (let i = 0, o = 0; i < count.length; i++, o += 4) {
      if (!F[o + 3]) continue
      const vx = F[V + o], vy = F[V + o + 1], vz = F[V + o + 2], need = gap + Math.sqrt(vx * vx + vy * vy + vz * vz) * FRAME * 1.5 + this.pad + more
      const dx = F[o] - asked[o], dy = F[o + 1] - asked[o + 1], dz = F[o + 2] - asked[o + 2], d2 = dx * dx + dy * dy + dz * dz
      if (d2 <= s2 && asked[o + 3] >= need + Math.sqrt(d2)) continue
      asked[o] = F[o]
      asked[o + 1] = F[o + 1]
      asked[o + 2] = F[o + 2]
      asked[o + 3] = need + slip
      Q[n * 4] = F[o] + ox
      Q[n * 4 + 1] = F[o + 1] + oy
      Q[n * 4 + 2] = F[o + 2] + oz
      Q[n * 4 + 3] = need + slip
      ids[n++] = i
    }
    this.crew.run(n)
    for (let q = 0; q < n; q++) {
      const i = ids[q]
      count[i] = this.task.count[q]
      for (let h = 0; h < count[i]; h++) {
        const o = (q * CONTACTS + h) * 6
        flat(out, o, plane, (i * CONTACTS + h) * 4, gap, ox, oy, oz)
        if (walls) drift(walls, which![q * CONTACTS + h], out[o], out[o + 1], out[o + 2], push, (i * CONTACTS + h) * 3, 1)
      }
    }
  }

  lookBetween(F: Float32Array, EA: Int32Array, EB: Int32Array, [ox, oy, oz]: readonly number[]): void {
    const { askedMid: asked, between, count, plane, middle, slip, span, ids, gap, walls, pushMid } = this, { Q, out, which } = this.task, s2 = walls ? -1 : slip * slip
    let n = 0
    for (let e = 0; e < between.length; e++) {
      const a = EA[e], b = EB[e], ca = count[a], cb = count[b], i = a * 4, j = b * 4, p = a * CONTACTS * 4, q = b * CONTACTS * 4
      if ((!ca && !cb) || (!F[i + 3] && !F[j + 3]) || (ca && cb && plane[p] * plane[q] + plane[p + 1] * plane[q + 1] + plane[p + 2] * plane[q + 2] > 0.95)) {
        between[e] = 2
        continue
      }
      const o = e * 4, x = (F[i] + F[j]) / 2, y = (F[i + 1] + F[j + 1]) / 2, z = (F[i + 2] + F[j + 2]) / 2, dx = x - asked[o], dy = y - asked[o + 1], dz = z - asked[o + 2]
      if (between[e] !== 2 && asked[o + 3] > 0 && dx * dx + dy * dy + dz * dz <= s2) continue
      asked[o] = x
      asked[o + 1] = y
      asked[o + 2] = z
      asked[o + 3] = 1
      Q[n * 4] = x + ox
      Q[n * 4 + 1] = y + oy
      Q[n * 4 + 2] = z + oz
      Q[n * 4 + 3] = span + slip
      ids[n++] = e
    }
    this.crew.run(n)
    for (let q = 0; q < n; q++) {
      const e = ids[q]
      between[e] = this.task.count[q] ? 1 : 0
      if (!between[e]) continue
      const o = q * CONTACTS * 6
      flat(out, o, middle, e * 4, gap, ox, oy, oz)
      if (walls) drift(walls, which![q * CONTACTS], out[o], out[o + 1], out[o + 2], pushMid, e * 3, 1)
    }
  }
  end(): void {
    this.crew.end()
  }
}
/** Un contacto (punto y hacia dónde mira) como plano alrededor del centro: su lado y a qué altura queda la tela, ya con su hueco. */
function flat(from: Float64Array, a: number, to: Float32Array, b: number, gap: number, ox: number, oy: number, oz: number): void {
  const x = from[a + 3], y = from[a + 4], z = from[a + 5]
  to[b] = x
  to[b + 1] = y
  to[b + 2] = z
  to[b + 3] = gap + (from[a] - ox) * x + (from[a + 1] - oy) * y + (from[a + 2] - oz) * z
}

/** Quién está cerca de quién: los vértices repartidos en cubos, en tablas que se reutilizan. Salen en el mismo orden que mirándolos uno a uno. */
class Crowd {
  private out = new Int32Array(4096)
  private head = new Int32Array(0)
  private cellX = new Int32Array(0)
  private cellY = new Int32Array(0)
  private cellZ = new Int32Array(0)
  private tail = new Int32Array(0)
  private next = new Int32Array(0)
  pairs(x: Float64Array, nv: number, cell: number, P: Float64Array, apart: number): Int32Array {
    let size = 64
    while (size < nv * 2) size *= 2
    if (this.head.length !== size || this.next.length < nv) {
      this.head = new Int32Array(size)
      this.tail = new Int32Array(size)
      this.next = new Int32Array(nv)
      this.cellX = new Int32Array(nv)
      this.cellY = new Int32Array(nv)
      this.cellZ = new Int32Array(nv)
    }
    const { head, tail, next, cellX: X, cellY: Y, cellZ: Z } = this, mask = size - 1, inv = 1 / cell, r2 = cell * cell, a2 = apart * apart
    let out = this.out, n = 0
    head.fill(-1)
    for (let i = 0; i < nv; i++) {
      const o = i * 3, px = x[o], py = x[o + 1], pz = x[o + 2], cx = Math.floor(px * inv), cy = Math.floor(py * inv), cz = Math.floor(pz * inv)
      for (let a = cx - 1; a <= cx + 1; a++)
        for (let b = cy - 1; b <= cy + 1; b++) {
          const hab = Math.imul(a, 73856093) ^ Math.imul(b, 19349663)
          for (let c = cz - 1; c <= cz + 1; c++) {
            for (let j = head[(hab ^ Math.imul(c, 83492791)) & mask]; j >= 0; j = next[j]) {
              if (X[j] !== a || Y[j] !== b || Z[j] !== c) continue
              const q = j * 3, dx = px - x[q], dy = py - x[q + 1], dz = pz - x[q + 2]
              if (dx * dx + dy * dy + dz * dz > r2) continue
              const ex = P[o] - P[q], ey = P[o + 1] - P[q + 1], ez = P[o + 2] - P[q + 2]
              if (ex * ex + ey * ey + ez * ez < a2) continue
              if (n + 2 > out.length) {
                const more = new Int32Array(out.length * 2)
                more.set(out)
                out = this.out = more
              }
              out[n++] = i
              out[n++] = j
            }
          }
        }
      X[i] = cx
      Y[i] = cy
      Z[i] = cz
      next[i] = -1
      const k = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & mask
      if (head[k] < 0) head[k] = i
      else next[tail[k]] = i
      tail[k] = i
    }
    return out.subarray(0, n)
  }
}
