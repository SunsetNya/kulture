// De unos puntos que se siguen por un vídeo, por dónde ha ido la cámara y dónde están ellos: se busca el par de fotogramas que más dice, se saca de él la primera
// pareja de cámaras, y de ahí se va tirando del hilo; al final se ajusta todo a la vez (ajuste de haces: Triggs y otros, 2000), con lo que no cuadra, porque se mueve
// solo o se ha seguido mal, pesando cada vez menos. Aquí la x va a la derecha, la y hacia abajo y la z hacia delante, y todo se mide en puntos de la imagen.

import type { Track } from "./points.ts"

export type Pose = { /** Del mundo a la cámara, por filas. */ R: Float64Array; t: Float64Array }
export type Solved = {
  /** La focal, en puntos de la imagen de trabajo, y lo que la lente dobla las rectas (k1, como en core/eye.ts). */
  f: number; k: number
  poses: Pose[]
  points: { X: [number, number, number]; track: number }[]
  /** Lo que se desvía de media, en puntos; y si la cámara solo gira (en un trípode): entonces de los puntos solo se sabe hacia dónde están. */
  rms: number; still: boolean
}

const eye3 = (): Float64Array => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)
const mul = (a: ArrayLike<number>, b: ArrayLike<number>): Float64Array => { const o = new Float64Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; return o }
/** El giro que da un vector: su dirección es el eje y su largo, los radianes. */
export function turn(x: number, y: number, z: number): Float64Array {
  const a = Math.hypot(x, y, z)
  if (a < 1e-12) return Float64Array.of(1, -z, y, z, 1, -x, -y, x, 1)
  const u = x / a, v = y / a, w = z / a, s = Math.sin(a), c = Math.cos(a), k = 1 - c
  return Float64Array.of(c + u * u * k, u * v * k - w * s, u * w * k + v * s, v * u * k + w * s, c + v * v * k, v * w * k - u * s, w * u * k - v * s, w * v * k + u * s, c + w * w * k)
}
/** Resuelve A·x = b, con A simétrica y definida positiva (Cholesky), ahí mismo. false: no lo es. */
function solveIn(A: Float64Array, b: Float64Array, n: number): boolean {
  for (let j = 0; j < n; j++) {
    let d = A[j * n + j]
    for (let k = 0; k < j; k++) d -= A[j * n + k] ** 2
    if (!(d > 1e-14)) return false
    const l = (A[j * n + j] = Math.sqrt(d))
    for (let i = j + 1; i < n; i++) { let s = A[i * n + j]; for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k]; A[i * n + j] = s / l }
  }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k]; b[i] = s / A[i * n + i] }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k]; b[i] = s / A[i * n + i] }
  return true
}
/** Lo que pesa algo que se desvía `r2` (al cuadrado): lo que no cuadra deja de tirar. */
const trust = (r2: number, wide: number): number => 1 / (1 + r2 / (wide * wide))
/** Una imagen sin doblar: de dónde vendría el punto con una lente perfecta, en focales. */
function straight(u: number, v: number, f: number, k: number): [number, number] {
  const a = u / f, b = v / f
  if (!k) return [a, b]
  const r = Math.hypot(a, b)
  let q = r
  for (let i = 0; i < 5; i++) q -= (q * (1 + k * q * q) - r) / Math.max(0.1, 1 + 3 * k * q * q)
  const m = r > 1e-9 ? q / r : 1
  return [a * m, b * m]
}

type Obs = { cam: number; pt: number; u: number; v: number }
/** Todo a la vez: cámaras, puntos y, si se pide, focal y curvatura. Devuelve lo que se desvía de media lo que cuadra. */
function adjust(cams: Pose[], pts: Float64Array[], obs: readonly Obs[], lens: { f: number; k: number }, o: { focal: boolean; bend: boolean; still: boolean; turns: number; usual: number }): number {
  const G = (o.focal ? 1 : 0) + (o.bend ? 1 : 0), C = cams.length, n = 6 * C + G, by: number[][] = pts.map(() => [])
  obs.forEach((x, i) => by[x.pt].push(i))
  const J = new Float64Array(2 * (6 + 3 + 2)), WIDE = 1
  const look = (c: Pose, X: ArrayLike<number>, f: number, k: number): [number, number, number, number, number, number] => {
    const { R, t } = c, y0 = R[0] * X[0] + R[1] * X[1] + R[2] * X[2], y1 = R[3] * X[0] + R[4] * X[1] + R[5] * X[2], y2 = R[6] * X[0] + R[7] * X[1] + R[8] * X[2], z = y2 + t[2], a = (y0 + t[0]) / z, b = (y1 + t[1]) / z, m = 1 + k * (a * a + b * b)
    return [f * a * m, f * b * m, z, y0, y1, y2]
  }
  const cost = (cs: Pose[], ps: Float64Array[], f: number, k: number): number => {
    let s = 0
    for (const { cam, pt, u, v } of obs) { const [p, q, z] = look(cs[cam], ps[pt], f, k), r2 = z > 1e-6 ? (p - u) ** 2 + (q - v) ** 2 : 1e6; s += WIDE * WIDE * Math.log(1 + r2 / (WIDE * WIDE)) }
    return s + (o.focal ? 40 * Math.log(f / o.usual) ** 2 : 0)
  }
  let now = cost(cams, pts, lens.f, lens.k), damp = 1e-3
  for (let turnNo = 0; turnNo < o.turns; turnNo++) {
    const S = new Float64Array(n * n), g = new Float64Array(n), keepV = new Float64Array(9 * pts.length), keepB = new Float64Array(3 * pts.length), parts: { cams: number[]; W: Float64Array; Wg: Float64Array }[] = []
    for (let p = 0; p < pts.length; p++) {
      const V = new Float64Array(9), bp = new Float64Array(3), list = by[p], W = new Float64Array(list.length * 18), Wg = new Float64Array(6), who: number[] = []
      list.forEach((i, e) => {
        const { cam, u, v } = obs[i], c = cams[cam], { R } = c, [pu, pv, z, y0, y1, y2] = look(c, pts[p], lens.f, lens.k)
        who.push(cam)
        if (!(z > 1e-6)) return
        const a = (y0 + c.t[0]) / z, b = (y1 + c.t[1]) / z, s = a * a + b * b, m = 1 + lens.k * s, f = lens.f, uu = f * (m + 2 * lens.k * a * a), uv = 2 * f * lens.k * a * b, vv = f * (m + 2 * lens.k * b * b), ru = pu - u, rv = pv - v, w = trust(ru * ru + rv * rv, WIDE)
        // Cómo cambia la imagen con el sitio del punto visto desde la cámara
        const X = [uu / z, uv / z, -(uu * a + uv * b) / z, uv / z, vv / z, -(uv * a + vv * b) / z]
        for (let r = 0; r < 2; r++) {
          const q = r * 3, d0 = X[q], d1 = X[q + 1], d2 = X[q + 2], at = r * 11
          J[at] = -d1 * y2 + d2 * y1
          J[at + 1] = d0 * y2 - d2 * y0
          J[at + 2] = -d0 * y1 + d1 * y0
          J[at + 3] = o.still ? 0 : d0
          J[at + 4] = o.still ? 0 : d1
          J[at + 5] = o.still ? 0 : d2
          for (let e2 = 0; e2 < 3; e2++) J[at + 6 + e2] = d0 * R[e2] + d1 * R[3 + e2] + d2 * R[6 + e2]
          let next = 9
          if (o.focal) J[at + next++] = ((r ? b : a) * m * f) // por el logaritmo de la focal
          if (o.bend) J[at + next] = f * (r ? b : a) * s
        }
        for (let r = 0; r < 2; r++) {
          const at = r * 11, e0 = r ? rv : ru, c0 = 6 * cam
          for (let i2 = 0; i2 < 6; i2++) { const k = w * J[at + i2]; g[c0 + i2] -= k * e0; for (let j = 0; j < 6; j++) S[(c0 + i2) * n + c0 + j] += k * J[at + j]; for (let j = 0; j < 3; j++) W[e * 18 + i2 * 3 + j] += k * J[at + 6 + j]; for (let j = 0; j < G; j++) { S[(6 * C + j) * n + c0 + i2] += k * J[at + 9 + j]; S[(c0 + i2) * n + 6 * C + j] += k * J[at + 9 + j] } }
          for (let i2 = 0; i2 < 3; i2++) { const k = w * J[at + 6 + i2]; bp[i2] -= k * e0; for (let j = 0; j < 3; j++) V[i2 * 3 + j] += k * J[at + 6 + j] }
          for (let i2 = 0; i2 < G; i2++) { const k = w * J[at + 9 + i2]; g[6 * C + i2] -= k * e0; for (let j = 0; j < G; j++) S[(6 * C + i2) * n + 6 * C + j] += k * J[at + 9 + j]; for (let j = 0; j < 3; j++) Wg[i2 * 3 + j] += k * J[at + 6 + j] }
        }
      })
      keepB.set(bp, 3 * p)
      keepV.set(V, 9 * p)
      parts.push({ cams: who, W, Wg })
    }
    if (o.focal) { const at = 6 * C; S[at * n + at] += 40; g[at] -= 40 * Math.log(lens.f / o.usual) }
    let done = false
    for (let attempt = 0; attempt < 8 && !done; attempt++) {
      const A = S.slice(), b = g.slice(), inv = new Float64Array(9 * pts.length)
      for (let i = 0; i < n; i++) A[i * n + i] += damp * A[i * n + i] + 1e-9
      // La primera cámara no se mueve: es desde donde se mira
      for (let i = 0; i < 6; i++) { for (let j = 0; j < n; j++) A[i * n + j] = A[j * n + i] = 0; A[i * n + i] = 1; b[i] = 0 }
      if (o.still) for (let c = 0; c < C; c++) for (let i = 6 * c + 3; i < 6 * c + 6; i++) { for (let j = 0; j < n; j++) A[i * n + j] = A[j * n + i] = 0; A[i * n + i] = 1; b[i] = 0 }
      for (let p = 0; p < pts.length; p++) {
        const v = keepV.subarray(9 * p, 9 * p + 9), a = v[0] * (1 + damp) + 1e-9, d = v[4] * (1 + damp) + 1e-9, f = v[8] * (1 + damp) + 1e-9, c = v[1], e = v[2], h = v[5], c0 = d * f - h * h, c1 = e * h - c * f, c2 = c * h - e * d, det = a * c0 + c * c1 + e * c2
        if (!(Math.abs(det) > 1e-24)) continue
        const I = [c0 / det, c1 / det, c2 / det, c1 / det, (a * f - e * e) / det, (c * e - a * h) / det, c2 / det, (c * e - a * h) / det, (a * d - c * c) / det], { cams: who, W, Wg } = parts[p], q0 = keepB[3 * p], q1 = keepB[3 * p + 1], q2 = keepB[3 * p + 2]
        inv.set(I, 9 * p)
        const E = who.length, Y = new Float64Array((E * 6 + G) * 3), row = (i: number): number => (i < E * 6 ? 6 * who[(i / 6) | 0] + (i % 6) : 6 * C + i - E * 6), src = (i: number, j: number): number => (i < E * 6 ? W[((i / 6) | 0) * 18 + (i % 6) * 3 + j] : Wg[(i - E * 6) * 3 + j])
        for (let i = 0; i < E * 6 + G; i++) { const x = src(i, 0), y = src(i, 1), z = src(i, 2); for (let j = 0; j < 3; j++) Y[i * 3 + j] = x * I[j] + y * I[3 + j] + z * I[6 + j] }
        for (let i = 0; i < E * 6 + G; i++) {
          const ri = row(i)
          if (ri < 6 || (o.still && ri < 6 * C && ri % 6 > 2)) continue
          const y0 = Y[i * 3], y1 = Y[i * 3 + 1], y2 = Y[i * 3 + 2]
          b[ri] -= y0 * q0 + y1 * q1 + y2 * q2
          for (let j = 0; j <= i; j++) { const rj = row(j); if (rj < 6 || (o.still && rj < 6 * C && rj % 6 > 2)) continue; const s = y0 * src(j, 0) + y1 * src(j, 1) + y2 * src(j, 2); A[ri * n + rj] -= s; if (i !== j) A[rj * n + ri] -= s }
        }
      }
      if (!solveIn(A, b, n)) { damp *= 10; continue }
      const cs = cams.map((c, i): Pose => ({ R: mul(turn(b[6 * i], b[6 * i + 1], b[6 * i + 2]), c.R), t: Float64Array.from(c.t, (v, j) => v + b[6 * i + 3 + j]) }))
      const ps = pts.map((X, p) => { const { cams: who, W, Wg } = parts[p], q = [keepB[3 * p], keepB[3 * p + 1], keepB[3 * p + 2]]; who.forEach((c, e) => { for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) q[j] -= W[e * 18 + i * 3 + j] * b[6 * c + i] }); for (let i = 0; i < G; i++) for (let j = 0; j < 3; j++) q[j] -= Wg[i * 3 + j] * b[6 * C + i]; const I = inv.subarray(9 * p, 9 * p + 9); return Float64Array.from(X, (v, j) => v + I[3 * j] * q[0] + I[3 * j + 1] * q[1] + I[3 * j + 2] * q[2]) })
      const f = o.focal ? lens.f * Math.exp(Math.max(-0.3, Math.min(0.3, b[6 * C]))) : lens.f, k = o.bend ? Math.max(-0.4, Math.min(0.4, lens.k + b[6 * C + (o.focal ? 1 : 0)])) : lens.k, next = cost(cs, ps, f, k)
      if (next < now) {
        const gain = (now - next) / now
        cs.forEach((c, i) => (cams[i] = c))
        ps.forEach((x, i) => (pts[i] = x))
        lens.f = f
        lens.k = k
        now = next
        damp = Math.max(1e-7, damp / 5)
        done = true
        if (gain < 1e-5) turnNo = o.turns
      } else damp *= 6
    }
    if (!done) break
  }
  let s = 0, m = 0
  for (const { cam, pt, u, v } of obs) { const [p, q, z] = look(cams[cam], pts[pt], lens.f, lens.k), r2 = (p - u) ** 2 + (q - v) ** 2; if (z > 0 && r2 < 16) (s += r2), m++ }
  return m ? Math.sqrt(s / m) : Infinity
}

/** Desde dónde se ven unos puntos que ya se sabe dónde están. */
function resect(from: Pose, pts: readonly { X: ArrayLike<number>; u: number; v: number }[], { f, k }: { f: number; k: number }, still: boolean, turns = 25): { pose: Pose; off: number } {
  let pose = from, damp = 1e-3
  const run = (p: Pose, wide: number, H?: Float64Array, g?: Float64Array): number => {
    let sum = 0
    for (const { X, u, v } of pts) {
      const { R, t } = p, y0 = R[0] * X[0] + R[1] * X[1] + R[2] * X[2], y1 = R[3] * X[0] + R[4] * X[1] + R[5] * X[2], y2 = R[6] * X[0] + R[7] * X[1] + R[8] * X[2], z = y2 + t[2]
      if (!(z > 1e-6)) { sum += 20; continue }
      const a = (y0 + t[0]) / z, b = (y1 + t[1]) / z, s = a * a + b * b, m = 1 + k * s, ru = f * a * m - u, rv = f * b * m - v, r2 = ru * ru + rv * rv
      sum += wide * wide * Math.log(1 + r2 / (wide * wide))
      if (!H) continue
      const uu = f * (m + 2 * k * a * a), uv = 2 * f * k * a * b, vv = f * (m + 2 * k * b * b), w = trust(r2, wide)
      for (const [d0, d1, d2, e] of [[uu / z, uv / z, -(uu * a + uv * b) / z, ru], [uv / z, vv / z, -(uv * a + vv * b) / z, rv]]) {
        const J = [-d1 * y2 + d2 * y1, d0 * y2 - d2 * y0, -d0 * y1 + d1 * y0, still ? 0 : d0, still ? 0 : d1, still ? 0 : d2]
        for (let i = 0; i < 6; i++) { g![i] -= w * J[i] * e; for (let j = 0; j < 6; j++) H[i * 6 + j] += w * J[i] * J[j] }
      }
    }
    return sum
  }
  // Primero, de lejos; luego, solo lo que cuadra de verdad
  for (const wide of [12, 3, 1]) {
    let now = run(pose, wide)
    for (let i = 0; i < turns; i++) {
      const H = new Float64Array(36), g = new Float64Array(6)
      run(pose, wide, H, g)
      let ok = false
      for (let a = 0; a < 6 && !ok; a++) {
        const A = H.slice(), b = g.slice()
        for (let j = 0; j < 6; j++) A[j * 7] += damp * A[j * 7] + (still && j > 2 ? 1 : 1e-9)
        if (!solveIn(A, b, 6)) { damp *= 10; continue }
        const next: Pose = { R: mul(turn(b[0], b[1], b[2]), pose.R), t: Float64Array.from(pose.t, (v, j) => v + b[3 + j]) }, c = run(next, wide)
        if (c < now) { ok = true; damp = Math.max(1e-8, damp / 5); if ((now - c) / now < 1e-6) i = turns; pose = next; now = c } else damp *= 6
      }
      if (!ok) break
    }
  }
  return { pose, off: Math.sqrt(run(pose, 1) / Math.max(1, pts.length)) }
}

type Pair = { a: [number, number]; b: [number, number] }
/** El giro que mejor lleva unas direcciones a otras, y lo que se desvían (la mediana, en puntos): lo que queda es lo que se ha movido la cámara de sitio. */
function turned(pairs: readonly Pair[], f: number): { R: Float64Array; off: number } {
  let R = eye3()
  const far = (R: Float64Array): number[] => pairs.map(({ a, b }) => { const z = R[6] * a[0] + R[7] * a[1] + R[8]; return Math.hypot((R[0] * a[0] + R[1] * a[1] + R[2]) / z - b[0], (R[3] * a[0] + R[4] * a[1] + R[5]) / z - b[1]) * f }), mid = (l: number[]): number => l.sort((x, y) => x - y)[l.length >> 1] ?? 0
  for (let i = 0; i < 12; i++) {
    const wide = Math.max(1, 1.5 * mid(far(R))), H = new Float64Array(9), g = new Float64Array(3)
    for (const { a, b } of pairs) {
      const x = R[0] * a[0] + R[1] * a[1] + R[2], y = R[3] * a[0] + R[4] * a[1] + R[5], z = R[6] * a[0] + R[7] * a[1] + R[8], p = x / z, q = y / z, ru = (p - b[0]) * f, rv = (q - b[1]) * f, w = trust(ru * ru + rv * rv, wide)
      for (const [J, e] of [[[-f * p * q, f * (1 + p * p), -f * q], ru], [[-f * (1 + q * q), f * p * q, f * p], rv]] as [number[], number][]) for (let r = 0; r < 3; r++) { g[r] -= w * J[r] * e; for (let c = 0; c < 3; c++) H[r * 3 + c] += w * J[r] * J[c] }
    }
    for (let r = 0; r < 3; r++) H[r * 4] += 1e-9
    if (!solveIn(H, g, 3)) break
    R = mul(turn(g[0], g[1], g[2]), R)
    if (Math.hypot(...g) < 1e-8) break
  }
  return { R, off: mid(far(R)) }
}
/** El sitio que mejor explica varias miradas: a cada una le pasa lo más cerca posible. */
function meet(rays: readonly { c: ArrayLike<number>; d: ArrayLike<number> }[]): Float64Array | null {
  const A = new Float64Array(9), b = new Float64Array(3)
  for (const { c, d } of rays) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const m = (i === j ? 1 : 0) - d[i] * d[j]; A[i * 3 + j] += m; b[i] += m * c[j] }
  return solveIn(A, b, 3) ? b : null
}
const rayOf = ({ R, t }: Pose, [a, b]: readonly [number, number]): { c: number[]; d: number[] } => {
  const l = Math.hypot(a, b, 1), d = [0, 1, 2].map((i) => (R[i] * a + R[3 + i] * b + R[6 + i]) / l)
  return { c: [0, 1, 2].map((i) => -(R[i] * t[0] + R[3 + i] * t[1] + R[6 + i] * t[2])), d }
}

/** Las dos cámaras de un par de fotogramas: de la mejor a la peor, las que se tienen en pie. Mirando al suelo o a una pared salen dos, y solo un tercer fotograma dice cuál. */
function pairPoses(pairs: readonly Pair[], f: number): { pose: Pose; cost: number }[] {
  const { R: R0 } = turned(pairs, f), some = pairs.length > 140 ? pairs.filter((_, i) => i % Math.ceil(pairs.length / 140) === 0) : pairs, found: { pose: Pose; cost: number }[] = []
  const cost = (R: Float64Array, t: ArrayLike<number>, list: readonly Pair[], wide: number, out?: Float64Array): number => {
    // E = [t]× R
    const E = [t[1] * R[6] - t[2] * R[3], t[1] * R[7] - t[2] * R[4], t[1] * R[8] - t[2] * R[5], t[2] * R[0] - t[0] * R[6], t[2] * R[1] - t[0] * R[7], t[2] * R[2] - t[0] * R[8], t[0] * R[3] - t[1] * R[0], t[0] * R[4] - t[1] * R[1], t[0] * R[5] - t[1] * R[2]]
    let s = 0
    list.forEach(({ a, b }, i) => { const x = E[0] * a[0] + E[1] * a[1] + E[2], y = E[3] * a[0] + E[4] * a[1] + E[5], z = E[6] * a[0] + E[7] * a[1] + E[8], p = E[0] * b[0] + E[3] * b[1] + E[6], q = E[1] * b[0] + E[4] * b[1] + E[7], e = (f * (b[0] * x + b[1] * y + z)) / Math.sqrt(x * x + y * y + p * p + q * q + 1e-18); if (out) out[i] = e; s += wide * wide * Math.log(1 + (e * e) / (wide * wide)) })
    return s
  }
  const refine = (R: Float64Array, t: number[], list: readonly Pair[], turns: number, wide: number): { R: Float64Array; t: number[]; c: number } => {
    let c = cost(R, t, list, wide), damp = 1e-3
    const e0 = new Float64Array(list.length), e1 = new Float64Array(list.length)
    for (let i = 0; i < turns; i++) {
      const side = Math.abs(t[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0], p = [t[1] * side[2] - t[2] * side[1], t[2] * side[0] - t[0] * side[2], t[0] * side[1] - t[1] * side[0]], l = Math.hypot(...p), u = p.map((v) => v / l), v = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]]
      const step = (d: ArrayLike<number>): [Float64Array, number[]] => { const q = t.map((x, k) => x + d[3] * u[k] + d[4] * v[k]), m = Math.hypot(...q); return [mul(turn(d[0], d[1], d[2]), R), q.map((x) => x / m)] }
      cost(R, t, list, wide, e0)
      const H = new Float64Array(25), g = new Float64Array(5), J: Float64Array[] = []
      for (let k = 0; k < 5; k++) { const d = [0, 0, 0, 0, 0]; d[k] = 1e-6; const [r, q] = step(d); cost(r, q, list, wide, e1); J.push(Float64Array.from(e1, (x, j) => (x - e0[j]) / 1e-6)) }
      for (let j = 0; j < list.length; j++) { const w = trust(e0[j] ** 2, wide); for (let a = 0; a < 5; a++) { g[a] -= w * J[a][j] * e0[j]; for (let b = 0; b < 5; b++) H[a * 5 + b] += w * J[a][j] * J[b][j] } }
      let ok = false
      for (let k = 0; k < 6 && !ok; k++) { const A = H.slice(), b = g.slice(); for (let a = 0; a < 5; a++) A[a * 6] += damp * A[a * 6] + 1e-9; if (!solveIn(A, b, 5)) { damp *= 10; continue } const [r, q] = step(b), n = cost(r, q, list, wide); if (n < c) { ok = true; damp = Math.max(1e-8, damp / 5); if ((c - n) / c < 1e-6) i = turns; R = r; t = q; c = n } else damp *= 6 }
      if (!ok) break
    }
    return { R, t, c }
  }
  // Hacia dónde se ha movido no se sabe: se prueba por todas partes
  const starts = Array.from({ length: 40 }, (_, i) => { const z = 1 - (i + 0.5) / 40, a = i * 2.399963, r = Math.sqrt(1 - z * z); return [r * Math.cos(a), r * Math.sin(a), z] }).map((t) => refine(R0, t, some, 10, 2)).sort((a, b) => a.c - b.c)
  for (const s of starts.slice(0, 12)) {
    const { R, t, c } = refine(s.R, s.t, pairs, 30, 1)
    if (found.some((x) => { const d = x.pose.t[0] * t[0] + x.pose.t[1] * t[1] + x.pose.t[2] * t[2], w = mul(x.pose.R, [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]]); return Math.abs(d) > 0.999 && w[0] + w[4] + w[8] > 2.9999 })) continue
    // De los dos sentidos, en el que los puntos quedan delante de las dos
    let front = 0, back = 0
    for (const { a, b } of pairs) { const P = { R, t: Float64Array.from(t) }, X = meet([rayOf({ R: eye3(), t: new Float64Array(3) }, a), rayOf(P, b)]); if (!X) continue; const z = R[6] * X[0] + R[7] * X[1] + R[8] * X[2] + t[2]; if (X[2] > 0 && z > 0) front++; else if (X[2] < 0 && z < 0) back++ }
    const sign = front >= back ? 1 : -1
    if (Math.max(front, back) < 0.6 * pairs.length) continue
    found.push({ pose: { R, t: Float64Array.from(t, (v) => v * sign) }, cost: c })
  }
  return found.sort((a, b) => a.cost - b.cost)
}

/** La cámara de cada fotograma. `lens`: la focal, en anchos del lado mayor de la imagen (sin decir, se busca). null: no hay de dónde sacarla. */
export function solveCamera(tracks: readonly Track[], count: number, w: number, h: number, o: { focal?: number; bend?: boolean } = {}): Solved | null {
  const long = Math.max(w, h), cx = (w - 1) / 2, cy = (h - 1) / 2, at = (t: Track, k: number): [number, number] | null => { const i = k - t.first; return i >= 0 && i < t.x.length ? [t.x[i] - cx, t.y[i] - cy] : null }
  // Fotogramas que cuentan: cada vez que la imagen ha cambiado un poco
  const shift = (a: number, b: number): { much: number; both: number } => { const d: number[] = []; for (const t of tracks) { const p = at(t, a), q = at(t, b); if (p && q) d.push(Math.hypot(p[0] - q[0], p[1] - q[1])) } return { much: d.sort((x, y) => x - y)[d.length >> 1] ?? Infinity, both: d.length } }
  let keys: number[] = []
  for (let least = 0.02 * long; ; least *= 1.35) { keys = [0]; for (let k = 1; k < count; k++) { const { much, both } = shift(keys.at(-1)!, k); if (much > least || both < 60) keys.push(k) } if (keys.at(-1) !== count - 1) keys.push(count - 1); if (keys.length <= 36) break }
  const pairsOf = (a: number, b: number, f: number, k = 0): { pairs: Pair[]; who: number[] } => { const pairs: Pair[] = [], who: number[] = []; tracks.forEach((t, i) => { const p = at(t, a), q = at(t, b); if (p && q) pairs.push({ a: straight(p[0], p[1], f, k), b: straight(q[0], q[1], f, k) }), who.push(i) }); return { pairs, who } }
  const usual = (o.focal ?? 28 / 36) * long, guesses = o.focal ? [usual] : [16, 20, 25, 32, 42, 60, 95].map((mm) => (mm / 36) * long)
  // El par que más dice: el que, quitado el giro, más se mueve, y con bastantes puntos en común
  let best = { a: 0, b: keys.at(-1)!, value: -1, off: 0 }, seen = 0
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const { pairs } = pairsOf(keys[i], keys[j], usual)
    if (pairs.length < 24) continue
    const off = turned(pairs.length > 90 ? pairs.filter((_, q) => q % Math.ceil(pairs.length / 90) === 0) : pairs, usual).off, value = Math.min(off, 0.1 * long) * Math.min(1, pairs.length / 90)
    seen = Math.max(seen, off)
    if (value > best.value) best = { a: keys[i], b: keys[j], value, off }
  }
  if (best.value < 0) return null

  const run = (f: number, k: number, first: Pose, few: boolean): Solved & { cams: Map<number, Pose> } | null => {
    const still = false, lens = { f, k }, cams = new Map<number, Pose>([[best.a, { R: eye3(), t: new Float64Array(3) }], [best.b, first]]), pts = new Map<number, Float64Array>(), chosen = few ? pickSome(keys, best.a, best.b) : keys
    const grow = (least: number): void => tracks.forEach((t, i) => {
      if (pts.has(i)) return
      const rays: { c: number[]; d: number[] }[] = []
      for (const [c, p] of cams) { const q = at(t, c); if (q) rays.push(rayOf(p, straight(q[0], q[1], lens.f, lens.k))) }
      if (rays.length < 2) return
      let wide = 1
      for (const a of rays) for (const b of rays) wide = Math.min(wide, a.d[0] * b.d[0] + a.d[1] * b.d[1] + a.d[2] * b.d[2])
      if (Math.acos(Math.min(1, wide)) * 57.3 < least) return
      const X = meet(rays)
      if (!X) return
      // Delante de todas, y donde toca en cada una
      for (const [c, p] of cams) { const q = at(t, c); if (!q) continue; const z = p.R[6] * X[0] + p.R[7] * X[1] + p.R[8] * X[2] + p.t[2], a = (p.R[0] * X[0] + p.R[1] * X[1] + p.R[2] * X[2] + p.t[0]) / z, b = (p.R[3] * X[0] + p.R[4] * X[1] + p.R[5] * X[2] + p.t[1]) / z, m = 1 + lens.k * (a * a + b * b); if (!(z > 0) || Math.hypot(lens.f * a * m - q[0], lens.f * b * m - q[1]) > 6) return }
      pts.set(i, X)
    })
    let rms = Infinity
    const settle = (turns: number, focal: boolean, bend = false): void => {
      const ks = [...cams.keys()].sort((a, b) => (a === best.a ? -1 : b === best.a ? 1 : a - b)), list = ks.map((c) => cams.get(c)!), ids = [...pts.keys()], X = ids.map((i) => pts.get(i)!), obs: Obs[] = []
      ks.forEach((c, i) => ids.forEach((id, j) => { const q = at(tracks[id], c); if (q) obs.push({ cam: i, pt: j, u: q[0], v: q[1] }) }))
      rms = adjust(list, X, obs, lens, { focal, bend, still, turns, usual })
      // El largo del primer paso es la medida: si no, todo encoge o crece sin que se note
      const s = 1 / Math.max(1e-9, Math.hypot(...cams.get(best.b)!.t) || 1)
      ks.forEach((c, i) => cams.set(c, { R: list[i].R, t: list[i].t.map((v) => v * s) }))
      ids.forEach((id, j) => pts.set(id, X[j].map((v) => v * s)))
      // Lo que se queda lejos de donde debería, fuera
      for (const id of ids) { let bad = 0, all = 0; for (const [c, p] of cams) { const q = at(tracks[id], c), P = pts.get(id)!; if (!q) continue; all++; const z = p.R[6] * P[0] + p.R[7] * P[1] + p.R[8] * P[2] + p.t[2], a = (p.R[0] * P[0] + p.R[1] * P[1] + p.R[2] * P[2] + p.t[0]) / z, b = (p.R[3] * P[0] + p.R[4] * P[1] + p.R[5] * P[2] + p.t[1]) / z, m = 1 + lens.k * (a * a + b * b); if (!(z > 0) || Math.hypot(lens.f * a * m - q[0], lens.f * b * m - q[1]) > 3) bad++ } if (bad > 0.35 * all) pts.delete(id) }
    }
    grow(0.4)
    if (pts.size < 16) return null
    settle(15, !o.focal)
    const place = (c: number): boolean => {
      const near = [...cams.keys()].sort((a, b) => Math.abs(a - c) - Math.abs(b - c))[0], list: { X: Float64Array; u: number; v: number }[] = []
      for (const [i, X] of pts) { const q = at(tracks[i], c); if (q) list.push({ X, u: q[0], v: q[1] }) }
      if (list.length < 10) return false
      const { pose, off } = resect(cams.get(near)!, list, lens, still)
      if (off > 4) return false
      cams.set(c, pose)
      return true
    }
    const rest = chosen.filter((c) => !cams.has(c))
    for (let added = 0; rest.length; ) {
      // Siempre el más cercano a los que ya se saben
      rest.sort((a, b) => Math.min(...[...cams.keys()].map((c) => Math.abs(c - a))) - Math.min(...[...cams.keys()].map((c) => Math.abs(c - b))))
      const c = rest.shift()!
      if (!place(c)) { if (few) continue; return null }
      grow(1)
      if (++added < 6 || added % 5 === 0) settle(8, !o.focal)
    }
    settle(25, !o.focal, o.bend ?? false)
    grow(0.7)
    settle(20, !o.focal, o.bend ?? false)
    return { f: lens.f, k: lens.k, poses: [], points: [...pts].map(([track, X]) => ({ track, X: [X[0], X[1], X[2]] })), rms, still, cams }
  }

  // Un trípode: nada se mueve de sitio, solo gira. Con la focal que no es, un giro parece un paso: se mira con todas
  if (seen < 0.02 * long && !o.focal) { const { pairs } = pairsOf(best.a, best.b, usual); for (let mm = 14; mm < 130; mm *= 1.09) seen = Math.min(seen, turned(pairs.map(({ a, b }) => { const k = (usual / long) * (36 / mm); return { a: [a[0] * k, a[1] * k], b: [b[0] * k, b[1] * k] } }), (mm / 36) * long).off) }
  if (seen < 0.0009 * long) return spun(tracks, count, keys, at, guesses, usual, !o.focal)

  // Con cada focal, y con cada una de las dos salidas de un plano, unos pocos fotogramas; y las que mejor lo explican, hasta el final. Casi siempre queda una
  const starts: { f: number; pose: Pose; rms: number }[] = []
  for (const f of guesses) for (const { pose } of pairPoses(pairsOf(best.a, best.b, f).pairs, f).slice(0, 2)) {
    const s = run(f, 0, pose, true)
    if (s && s.points.length >= 16) starts.push({ f: s.f, pose: s.cams.get(best.b)!, rms: s.rms / Math.sqrt(s.points.length) })
  }
  starts.sort((a, b) => a.rms - b.rms)
  const same = (a: Pose, b: Pose): boolean => a.t[0] * b.t[0] + a.t[1] * b.t[1] + a.t[2] * b.t[2] > 0.99 * Math.hypot(...a.t) * Math.hypot(...b.t), tried: typeof starts = []
  let got: ReturnType<typeof run> = null
  for (const s of starts) {
    if (tried.length >= 5 || s.rms > 2.5 * starts[0].rms) break
    if (tried.some((x) => Math.abs(Math.log(x.f / s.f)) < 0.08 && same(x.pose, s.pose))) continue
    tried.push(s)
    const r = run(s.f, 0, s.pose, false)
    // Que cuadre, y que cuadren muchos: una salida mala se queda con los pocos que le vienen bien
    if (r && (!got || r.rms * Math.sqrt(got.points.length) < got.rms * Math.sqrt(r.points.length))) got = r
  }
  if (!got) return null
  // Una lente que dobla las rectas: solo si con ella cuadra bastante mejor
  if (o.bend === undefined && got.rms > 0.25) { o = { ...o, bend: true }; const other = run(got.f, 0, got.cams.get(best.b)!, false); if (other && other.rms < 0.8 * got.rms) got = other; o = { ...o, bend: undefined } }
  const poses: Pose[] = [], X = new Map(got.points.map((p) => [p.track, p.X]))
  for (let k = 0; k < count; k++) {
    const own = got.cams.get(k)
    if (own) { poses.push(own); continue }
    const list: { X: number[]; u: number; v: number }[] = []
    for (const [i, P] of X) { const q = at(tracks[i], k); if (q) list.push({ X: P, u: q[0], v: q[1] }) }
    if (list.length < 8) return null
    poses.push(resect(poses.at(-1) ?? got.cams.get(best.a)!, list, got, false).pose)
  }
  const { cams: _, ...out } = got
  return { ...out, poses }
}
/** El par y unos cuantos repartidos por lo demás: bastan para saber qué focal es. */
function pickSome(keys: readonly number[], a: number, b: number): number[] {
  const out = new Set([a, b])
  for (let i = 0; i < 6; i++) out.add(keys[Math.round((i * (keys.length - 1)) / 5)])
  return [...out]
}

/** La cámara que solo gira. */
function spun(tracks: readonly Track[], count: number, keys: readonly number[], at: (t: Track, k: number) => [number, number] | null, guesses: readonly number[], usual: number, focal: boolean): Solved | null {
  let best: (Solved & { cams: Map<number, Pose> }) | null = null
  for (const f0 of guesses) {
    const lens = { f: f0, k: 0 }, cams = new Map<number, Pose>([[keys[0], { R: eye3(), t: new Float64Array(3) }]])
    // Una detrás de otra, y luego todas a la vez
    for (let i = 1; i < keys.length; i++) { const pairs: Pair[] = []; for (const t of tracks) { const p = at(t, keys[i - 1]), q = at(t, keys[i]); if (p && q) pairs.push({ a: [p[0] / f0, p[1] / f0], b: [q[0] / f0, q[1] / f0] }) } if (pairs.length < 8) return null; cams.set(keys[i], { R: mul(turned(pairs, f0).R, cams.get(keys[i - 1])!.R), t: new Float64Array(3) }) }
    const pts: Float64Array[] = [], who: number[] = [], obs: Obs[] = []
    tracks.forEach((t, id) => { const mine = keys.flatMap((k, i) => { const q = at(t, k); return q ? [{ i, q }] : [] }); if (mine.length < 2) return; const { d } = rayOf(cams.get(keys[mine[0].i])!, [mine[0].q[0] / f0, mine[0].q[1] / f0]); for (const { i, q } of mine) obs.push({ cam: i, pt: pts.length, u: q[0], v: q[1] }); pts.push(Float64Array.from(d, (v) => v * 10)); who.push(id) })
    if (pts.length < 12) return null
    const list = keys.map((k) => cams.get(k)!), rms = adjust(list, pts, obs, lens, { focal, bend: false, still: true, turns: 25, usual })
    if (!best || rms < best.rms) best = { f: lens.f, k: 0, poses: [], rms, still: true, cams: new Map(keys.map((k, i) => [k, list[i]])), points: pts.map((X, i) => ({ track: who[i], X: [X[0], X[1], X[2]] })) }
  }
  if (!best) return null
  const poses: Pose[] = []
  for (let k = 0; k < count; k++) { const own = best.cams.get(k); if (own) { poses.push(own); continue } const list = best.points.flatMap(({ track, X }) => { const q = at(tracks[track], k); return q ? [{ X, u: q[0], v: q[1] }] : [] }); poses.push(resect(poses.at(-1)!, list, best, true).pose) }
  const { cams: _, ...out } = best
  return { ...out, poses }
}
