// Una rejilla de cuadros que sigue la forma de una superficie (Jakob y otros, «Instant Field-Aligned Meshes», 2015). Dos campos sobre la malla de partida: en
// cada punto, hacia dónde van las líneas (una cruz: da igual girarla 90°) y por dónde pasa la más cercana. Cada punto se pone de acuerdo con sus vecinos, primero
// en grueso y luego en fino, y al acabar los que caen en el mismo cruce de líneas son un vértice de la malla nueva, y los de cruces seguidos, una arista.
// Aquí, los campos; de ellos a las caras, weave.ts.

/** Una malla de triángulos vista como puntos con vecinos. `A`: la superficie que le toca a cada uno. */
type Level = {
  n: number; V: Float64Array; N: Float64Array; A: Float64Array
  /** Vecinos de cada uno, seguidos. */
  at: Int32Array; to: Int32Array; w: Float32Array
  Q: Float64Array; O: Float64Array
  /** Lo que ya viene decidido. `hold`: 0 nada, 1 la línea pasa por ahí y en esa dirección (un canto, un borde), 2 además ahí hay un cruce (una esquina), 3 solo la dirección (una guía). */
  hold: Uint8Array; D: Float64Array
  /** A qué punto del nivel más grueso va cada uno. */
  up: Int32Array | null
}
export type Fields = { n: number; V: Float64Array; N: Float64Array; Q: Float64Array; O: Float64Array; at: Int32Array; to: Int32Array; hold: Uint8Array; /** Las aristas que son un canto. */ wall?: Uint8Array; edges?: Edges; /** Cuánto van por donde se curva la forma, de 0 a 1. */ along?: number }

/** Normales de los vértices, por el ángulo de cada triángulo, y la superficie de cada uno. */
export function lay(V: Float64Array, T: Int32Array): { N: Float64Array; A: Float64Array } {
  const n = V.length / 3, N = new Float64Array(n * 3), A = new Float64Array(n)
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z)
    if (!(l > 0)) continue
    for (let k = 0; k < 3; k++) {
      const p = T[t + k] * 3, q = T[t + ((k + 1) % 3)] * 3, r = T[t + ((k + 2) % 3)] * 3
      const ax = V[q] - V[p], ay = V[q + 1] - V[p + 1], az = V[q + 2] - V[p + 2], bx = V[r] - V[p], by = V[r + 1] - V[p + 1], bz = V[r + 2] - V[p + 2]
      const g = Math.atan2(l, ax * bx + ay * by + az * bz)
      N[p] += (x / l) * g; N[p + 1] += (y / l) * g; N[p + 2] += (z / l) * g
      A[T[t + k]] += l / 6
    }
  }
  for (let i = 0; i < n * 3; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]); if (l > 0) (N[i] /= l), (N[i + 1] /= l), (N[i + 2] /= l); else N[i + 2] = 1 }
  return { N, A }
}

/** Los vecinos de cada vértice, sin repetir. */
export function neighbours(n: number, T: Int32Array): { at: Int32Array; to: Int32Array } {
  const at = new Int32Array(n + 1)
  for (let i = 0; i < T.length; i++) at[T[i] + 1] += 2
  for (let i = 0; i < n; i++) at[i + 1] += at[i]
  const to = new Int32Array(at[n]), fill = at.slice(0, n)
  for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) { const a = T[t + k]; to[fill[a]++] = T[t + ((k + 1) % 3)]; to[fill[a]++] = T[t + ((k + 2) % 3)] }
  const out = new Int32Array(n + 1)
  let m = 0
  for (let i = 0; i < n; i++) {
    const own = to.subarray(at[i], at[i + 1]).sort()
    const from = m
    for (let k = 0; k < own.length; k++) if (k === 0 || own[k] !== own[k - 1]) to[m++] = own[k]
    out[i] = from
  }
  out[n] = m
  return { at: out, to: to.slice(0, m) }
}

/** Las aristas de unos triángulos: sus puntas (la de número menor, primero), en qué lado de qué triángulo están (3·t + k; -1, en ninguno más) y cuál es cada lado. */
export type Edges = { n: number; a: Int32Array; b: Int32Array; left: Int32Array; right: Int32Array; of: Int32Array }
export function edgesOf(n: number, T: Int32Array): Edges {
  const { at, to } = neighbours(n, T), id = new Int32Array(to.length).fill(-1), of = new Int32Array(T.length)
  let ne = 0
  for (let i = 0; i < n; i++) for (let e = at[i]; e < at[i + 1]; e++) if (to[e] > i) id[e] = ne++
  const a = new Int32Array(ne), b = new Int32Array(ne), left = new Int32Array(ne).fill(-1), right = new Int32Array(ne).fill(-1)
  for (let i = 0; i < n; i++) for (let e = at[i]; e < at[i + 1]; e++) if (id[e] >= 0) (a[id[e]] = i), (b[id[e]] = to[e])
  for (let h = 0; h < T.length; h++) {
    const k = h % 3, p = T[h], q = T[k === 2 ? h - 2 : h + 1], lo = p < q ? p : q, hi = p < q ? q : p
    let x = at[lo], y = at[lo + 1] - 1
    while (x < y) { const m = (x + y) >> 1; if (to[m] < hi) x = m + 1; else y = m }
    const e = (of[h] = id[x])
    if (left[e] < 0) left[e] = h
    else if (right[e] < 0) right[e] = h
  }
  return { n: ne, a, b, left, right, of }
}

/** El nivel siguiente, más grueso: cada punto se junta con el vecino que más se le parece. */
function coarser(l: Level): Level | null {
  const { n, V, N, A, at, to } = l, mate = new Int32Array(n).fill(-1), most = to.length >> 1, a = new Int32Array(most), b = new Int32Array(most), rank = new Uint16Array(most), count = new Int32Array(65537)
  let m = 0
  for (let i = 0; i < n; i++) for (let e = at[i]; e < at[i + 1]; e++) {
    const j = to[e]
    if (j <= i) continue
    const d = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2], q = d * (A[i] > A[j] ? A[i] / A[j] : A[j] / A[i])
    // De mejor a peor, por casillas: ordenarlas del todo no cambia nada que se note
    const r = Math.min(65535, Math.max(0, Math.round(32768 - 16384 * Math.max(-2, Math.min(2, Math.log2(Math.max(q, 1e-9)) / 2)))))
    a[m] = i; b[m] = j; rank[m] = r; count[r + 1]++; m++
  }
  for (let r = 0; r < 65536; r++) count[r + 1] += count[r]
  const order = new Int32Array(m)
  for (let k = 0; k < m; k++) order[count[rank[k]]++] = k
  for (let q = 0; q < m; q++) { const i = a[order[q]], j = b[order[q]]; if (mate[i] >= 0 || mate[j] >= 0) continue; mate[i] = j; mate[j] = i }
  const up = new Int32Array(n).fill(-1), first = new Int32Array(n), second = new Int32Array(n).fill(-1)
  m = 0
  for (let i = 0; i < n; i++) if (up[i] < 0) { up[i] = m; first[m] = i; if (mate[i] >= 0) (up[mate[i]] = m), (second[m] = mate[i]); m++ }
  if (m >= n * 0.98) return null
  const o: Level = { n: m, V: new Float64Array(m * 3), N: new Float64Array(m * 3), A: new Float64Array(m), at: new Int32Array(m + 1), to: new Int32Array(0), w: new Float32Array(0), Q: new Float64Array(m * 3), O: new Float64Array(m * 3), hold: new Uint8Array(m), D: new Float64Array(m * 3), up: null }
  for (let i = 0; i < n; i++) {
    const u = up[i], s = Math.max(A[i], 1e-30)
    o.A[u] += s
    for (let c = 0; c < 3; c++) (o.V[u * 3 + c] += V[i * 3 + c] * s), (o.N[u * 3 + c] += N[i * 3 + c] * s)
    // De dos con algo decidido, el que más
    if (l.hold[i] && (!o.hold[u] || (l.hold[i] !== 3 && o.hold[u] === 3))) { o.hold[u] = l.hold[i]; for (let c = 0; c < 3; c++) o.D[u * 3 + c] = l.D[i * 3 + c] }
  }
  // En grueso, un canto manda en la dirección, pero su sitio exacto ya se verá en fino
  for (let u = 0; u < m; u++) {
    const l2 = Math.hypot(o.N[u * 3], o.N[u * 3 + 1], o.N[u * 3 + 2]) || 1
    for (let c = 0; c < 3; c++) (o.V[u * 3 + c] /= o.A[u]), (o.N[u * 3 + c] /= l2)
    if (o.hold[u]) o.hold[u] = 3
  }
  const seen = new Int32Array(m).fill(-1), slot = new Int32Array(m), T = new Int32Array(to.length), W = new Float32Array(to.length)
  let t = 0
  for (let u = 0; u < m; u++) {
    o.at[u] = t
    for (let half = 0; half < 2; half++) {
      const i = half ? second[u] : first[u]
      if (i < 0) continue
      for (let e = at[i]; e < at[i + 1]; e++) {
        const v = up[to[e]]
        if (v === u) continue
        if (seen[v] === u) W[slot[v]] += l.w[e]
        else (seen[v] = u), (slot[v] = t), (T[t] = v), (W[t++] = l.w[e])
      }
    }
  }
  o.at[m] = t
  o.to = T.slice(0, t)
  o.w = W.slice(0, t)
  l.up = up
  return o
}

/** La dirección de cada punto se acerca a la de sus vecinos, girando la cruz lo que haga falta. */
function comb(l: Level, times: number): void {
  const { n, N, at, to, w, Q, hold, D } = l
  for (let it = 0; it < times; it++) for (let i = 0; i < n; i++) {
    const k = i * 3, nx = N[k], ny = N[k + 1], nz = N[k + 2]
    let x = Q[k], y = Q[k + 1], z = Q[k + 2], sum = 0
    if (hold[i]) {
      x = D[k]; y = D[k + 1]; z = D[k + 2]
    } else for (let e = at[i]; e < at[i + 1]; e++) {
      const j = to[e] * 3, W = w[e]
      const tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x, qx = Q[j], qy = Q[j + 1], qz = Q[j + 2], mx = N[j], my = N[j + 1], mz = N[j + 2]
      const rx = my * qz - mz * qy, ry = mz * qx - mx * qz, rz = mx * qy - my * qx
      const a = x * qx + y * qy + z * qz, b = x * rx + y * ry + z * rz, c = tx * qx + ty * qy + tz * qz, d = tx * rx + ty * ry + tz * rz
      const A = Math.abs(a), B = Math.abs(b), C = Math.abs(c), E = Math.abs(d)
      let px = x, py = y, pz = z, gx = qx, gy = qy, gz = qz, s = a
      if (B > A && B >= C && B >= E) (gx = rx), (gy = ry), (gz = rz), (s = b)
      else if (C > A && C > B && C >= E) (px = tx), (py = ty), (pz = tz), (s = c)
      else if (E > A && E > B && E > C) (px = tx), (py = ty), (pz = tz), (gx = rx), (gy = ry), (gz = rz), (s = d)
      if (s < 0) (gx = -gx), (gy = -gy), (gz = -gz)
      x = px * sum + gx * W; y = py * sum + gy * W; z = pz * sum + gz * W
      const h = nx * x + ny * y + nz * z
      x -= nx * h; y -= ny * h; z -= nz * h
      sum += W
      const q = Math.sqrt(x * x + y * y + z * z)
      if (q > 1e-12) (x /= q), (y /= q), (z /= q)
    }
    const h = nx * x + ny * y + nz * z
    x -= nx * h; y -= ny * h; z -= nz * h
    const q = Math.sqrt(x * x + y * y + z * z)
    if (q > 1e-9) (Q[k] = x / q), (Q[k + 1] = y / q), (Q[k + 2] = z / q)
  }
}

/** Unos ejes cualesquiera, siempre los mismos, en el plano de cada punto. */
function axesOf(N: Float64Array): Float64Array {
  const B = new Float64Array(N.length)
  for (let k = 0; k < N.length; k += 3) {
    const x = N[k], y = N[k + 1], z = N[k + 2]
    if (Math.abs(z) < 0.8) { const l = Math.sqrt(x * x + y * y) || 1; B[k] = -y / l; B[k + 1] = x / l } else { const l = Math.sqrt(1 - x * x) || 1; B[k] = (1 - x * x) / l; B[k + 1] = (-x * y) / l; B[k + 2] = (-x * z) / l }
  }
  return B
}
/** Cuánto tira la curvatura (0, nada; 1, del todo), cuántas veces se promedia con la de alrededor, y en trozos de cuántos cuadros de lado manda. */
const PULL = 0.35, CALM = 8, WIDE = 1.5
/**
 * Las direcciones, de una vez para toda la superficie. Una cruz es un número complejo (su ángulo, por cuatro), y el promedio con los vecinos es una cuenta lineal:
 * si no se estira cada una hasta medir uno, los remolinos que sobran se encuentran y se anulan. Tira de ellas la curvatura, más donde más distinta es según hacia
 * dónde se mire: así las líneas van a lo largo y a lo ancho de un brazo, y no de través.
 */
function steer(levels: Level[], size: number, how: "form" | "calm" | "near"): number {
  const B = levels.map((l) => axesOf(l.N)), U: Float64Array[] = [], C: Float64Array[] = []
  /** Lo que gira (por cuatro) pasar una cruz de los ejes de `j`, en un nivel, a los de `i`, en otro. */
  const R = [0, 0], across = (Ni: Float64Array, Bi: Float64Array, i: number, Nj: Float64Array, Bj: Float64Array, j: number): void => {
    const nx = Ni[i], ny = Ni[i + 1], nz = Ni[i + 2], x = Bi[i], y = Bi[i + 1], z = Bi[i + 2], tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x
    const mx = Nj[j], my = Nj[j + 1], mz = Nj[j + 2], X = Bj[j], Y = Bj[j + 1], Z = Bj[j + 2], rx = my * Z - mz * Y, ry = mz * X - mx * Z, rz = mx * Y - my * X
    let c = x * X + y * Y + z * Z + tx * rx + ty * ry + tz * rz, s = tx * X + ty * Y + tz * Z - (x * rx + y * ry + z * rz)
    const l = c * c + s * s
    if (l < 1e-12) { R[0] = 1; R[1] = 0; return }
    const c2 = (c * c - s * s) / l, s2 = (2 * c * s) / l
    c = c2 * c2 - s2 * s2; s = 2 * c2 * s2
    R[0] = c; R[1] = s
  }
  const angle = (l: Level, B: Float64Array, i: number, D: Float64Array): [number, number] => {
    const k = i * 3, { N } = l, x = B[k], y = B[k + 1], z = B[k + 2], c = D[k] * x + D[k + 1] * y + D[k + 2] * z, s = D[k] * (N[k + 1] * z - N[k + 2] * y) + D[k + 1] * (N[k + 2] * x - N[k] * z) + D[k + 2] * (N[k] * y - N[k + 1] * x), q = c * c + s * s || 1, c2 = (c * c - s * s) / q, s2 = (2 * c * s) / q
    return [c2 * c2 - s2 * s2, 2 * c2 * s2]
  }
  const turns: Float32Array[] = []
  /** Lo que gira pasar la cruz de cada vecino a los ejes de cada punto. */
  const turning = (g: number): Float32Array => {
    if (turns[g]) return turns[g]
    const l = levels[g], t = (turns[g] = new Float32Array(l.to.length * 2))
    for (let i = 0; i < l.n; i++) for (let e = l.at[i]; e < l.at[i + 1]; e++) { across(l.N, B[g], i * 3, l.N, B[g], l.to[e] * 3); t[e * 2] = R[0]; t[e * 2 + 1] = R[1] }
    return t
  }
  /** Promedia unas cruces con las de alrededor. */
  const ease = (l: Level, turn: Float32Array, c: Float64Array, times: number): void => {
    for (let it = 0; it < times; it++) for (let i = 0; i < l.n; i++) {
      let a = 0, b = 0, w = 0
      for (let e = l.at[i]; e < l.at[i + 1]; e++) { const j = l.to[e] * 2, k = l.w[e]; a += (c[j] * turn[e * 2] - c[j + 1] * turn[e * 2 + 1]) * k; b += (c[j] * turn[e * 2 + 1] + c[j + 1] * turn[e * 2]) * k; w += k }
      if (w > 0) (c[i * 2] = 0.3 * c[i * 2] + (0.7 * a) / w), (c[i * 2 + 1] = 0.3 * c[i * 2 + 1] + (0.7 * b) / w)
    }
  }
  /** Cuánto van las líneas por donde se curva la forma: 1, del todo; 0, de cualquier manera. */
  const along = (): number => {
    let s = 0, w = 0
    for (let i = 0; i < f.n; i++) { const h = Math.hypot(c0[i * 2], c0[i * 2 + 1]), [x, y] = angle(f, B[0], i, f.Q); s += x * c0[i * 2] + y * c0[i * 2 + 1]; w += h }
    return w > 0 ? s / w : 1
  }
  // En fino, hacia dónde se curva más: cada vecino dice cuánto se inclina la superficie en su dirección
  const f = levels[0], c0 = new Float64Array(f.n * 2)
  for (let i = 0; i < f.n; i++) {
    const k = i * 3, nx = f.N[k], ny = f.N[k + 1], nz = f.N[k + 2], x = B[0][k], y = B[0][k + 1], z = B[0][k + 2], tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x
    let a = 0, b = 0, w = 0
    for (let e = f.at[i]; e < f.at[i + 1]; e++) {
      const j = f.to[e] * 3, dx = f.V[j] - f.V[k], dy = f.V[j + 1] - f.V[k + 1], dz = f.V[j + 2] - f.V[k + 2], u = dx * x + dy * y + dz * z, v = dx * tx + dy * ty + dz * tz, q = u * u + v * v
      if (!(q > 0)) continue
      const bend = ((f.N[j] - nx) * dx + (f.N[j + 1] - ny) * dy + (f.N[j + 2] - nz) * dz) / q
      a += (bend * (u * u - v * v)) / q; b += (bend * 2 * u * v) / q; w++
    }
    if (!w) continue
    // Cuánto manda: nada en lo plano y en lo redondo por igual; del todo donde se dobla un cuarto de vuelta en cuatro cuadros
    a /= w; b /= w
    const l = Math.hypot(a, b), pull = l > 0 ? PULL * Math.min(1, 2.5 * l * size) ** 1.5 : 0
    if (l > 0) { c0[i * 2] = ((a * a - b * b) / (l * l)) * pull; c0[i * 2 + 1] = ((2 * a * b) / (l * l)) * pull }
  }
  // Solo cuenta la que comparte todo un vecindario: la de una arruga suelta se anula con la de al lado
  ease(f, turning(0), c0, CALM)
  if (how === "near") return along()
  C.push(how === "form" ? c0.slice() : new Float64Array(f.n * 2))
  for (let g = 1; g < levels.length; g++) {
    const l = levels[g], p = levels[g - 1], c = new Float64Array(l.n * 2), n = new Float64Array(l.n)
    for (let i = 0; i < p.n; i++) { const u = p.up![i]; across(l.N, B[g], u * 3, p.N, B[g - 1], i * 3); c[u * 2] += C[g - 1][i * 2] * R[0] - C[g - 1][i * 2 + 1] * R[1]; c[u * 2 + 1] += C[g - 1][i * 2] * R[1] + C[g - 1][i * 2 + 1] * R[0]; n[u]++ }
    for (let u = 0; u < l.n; u++) (c[u * 2] /= n[u]), (c[u * 2 + 1] /= n[u])
    C.push(c)
  }
  // Manda la forma en conjunto, no cada arruga: se promedia en grueso, donde un punto son varios cuadros, y se vuelve a llevar a lo fino
  if (how === "form") {
    let area = 0, top = 0
    for (const a of f.A) area += a
    while (top + 1 < levels.length && levels[top].n > area / (WIDE * WIDE * size * size)) top++
    ease(levels[top], turning(top), C[top], 4)
    for (let g = top - 1; g >= 0; g--) {
      const l = levels[g], p = levels[g + 1], c = C[g], was = C[g + 1]
      for (let i = 0; i < l.n; i++) { const j = l.up![i]; across(l.N, B[g], i * 3, p.N, B[g + 1], j * 3); c[i * 2] = was[j * 2] * R[0] - was[j * 2 + 1] * R[1]; c[i * 2 + 1] = was[j * 2] * R[1] + was[j * 2 + 1] * R[0] }
      ease(l, turning(g), c, 2)
    }
  }
  for (let g = levels.length - 1; g >= 0; g--) {
    const l = levels[g], u = (U[g] = new Float64Array(l.n * 2)), turn = turning(g), c = C[g], fixed = new Uint8Array(l.n)
    for (let i = 0; i < l.n; i++) {
      if (l.hold[i]) { const [a, b] = angle(l, B[g], i, l.D); u[i * 2] = a; u[i * 2 + 1] = b; fixed[i] = 1 }
    }
    if (g === levels.length - 1) { for (let i = 0; i < l.n; i++) if (!fixed[i]) { u[i * 2] = c[i * 2] || 1e-3; u[i * 2 + 1] = c[i * 2 + 1] } } else {
      const p = levels[g + 1], was = U[g + 1]
      for (let i = 0; i < l.n; i++) if (!fixed[i]) { const j = l.up![i]; across(l.N, B[g], i * 3, p.N, B[g + 1], j * 3); u[i * 2] = was[j * 2] * R[0] - was[j * 2 + 1] * R[1]; u[i * 2 + 1] = was[j * 2] * R[1] + was[j * 2 + 1] * R[0] }
    }
    const times = l.n < 20_000 ? 60 : l.n < 80_000 ? 24 : 10
    for (let it = 0; it < times; it++) for (let i = 0; i < l.n; i++) {
      if (fixed[i]) continue
      let a = 0, b = 0, w = 0
      for (let e = l.at[i]; e < l.at[i + 1]; e++) { const j = l.to[e] * 2, x = turn[e * 2] * l.w[e], y = turn[e * 2 + 1] * l.w[e]; a += u[j] * x - u[j + 1] * y; b += u[j] * y + u[j + 1] * x; w += l.w[e] }
      const h = i * 2, p = Math.hypot(c[h], c[h + 1])
      if (w > 0) { u[h] = (a / w) * (1 - p) + c[h]; u[h + 1] = (b / w) * (1 - p) + c[h + 1] }
    }
    // Que no se apague: solo cuenta lo que mide una frente a otra
    let most = 0
    for (let i = 0; i < u.length; i++) most = Math.max(most, Math.abs(u[i]))
    if (most > 0 && most < 0.5) for (let i = 0; i < l.n; i++) if (!fixed[i]) (u[i * 2] /= most), (u[i * 2 + 1] /= most)
  }
  const u = U[0]
  for (let i = 0; i < f.n; i++) {
    const k = i * 3, a = Math.atan2(u[i * 2 + 1], u[i * 2]) / 4, c = Math.cos(a), s = Math.sin(a), { N } = f, x = B[0][k], y = B[0][k + 1], z = B[0][k + 2]
    f.Q[k] = x * c + (N[k + 1] * z - N[k + 2] * y) * s; f.Q[k + 1] = y * c + (N[k + 2] * x - N[k] * z) * s; f.Q[k + 2] = z * c + (N[k] * y - N[k + 1] * x) * s
  }
  comb(f, 3)
  return along()
}

/** Lo que se comparte para casar dos rejillas: los cruces de cada una que quedan más juntos, cerca de en medio de los dos puntos. */
const G = new Float64Array(6), I = new Int32Array(4)
function match(V: Float64Array, N: Float64Array, Q: Float64Array, O: Float64Array, i: number, ox: number, oy: number, oz: number, j: number, size: number): number {
  const inv = 1 / size, ax = V[i], ay = V[i + 1], az = V[i + 2], bx = V[j], by = V[j + 1], bz = V[j + 2], nx = N[i], ny = N[i + 1], nz = N[i + 2], mx = N[j], my = N[j + 1], mz = N[j + 2]
  // El punto que está a la vez cerca de los dos planos
  const dx = bx - ax, dy = by - ay, dz = bz - az, nd = nx * dx + ny * dy + nz * dz, md = -(mx * dx + my * dy + mz * dz), nm = nx * mx + ny * my + nz * mz, den = 1 / (1 - nm * nm + 1e-4)
  const l0 = 2 * (nd - nm * md) * den, l1 = 2 * (md - nm * nd) * den
  const px = 0.5 * (ax + bx) - 0.25 * (nx * l0 + mx * l1), py = 0.5 * (ay + by) - 0.25 * (ny * l0 + my * l1), pz = 0.5 * (az + bz) - 0.25 * (nz * l0 + mz * l1)
  const qx = Q[i], qy = Q[i + 1], qz = Q[i + 2], tx = ny * qz - nz * qy, ty = nz * qx - nx * qz, tz = nx * qy - ny * qx
  const rx = Q[j], ry = Q[j + 1], rz = Q[j + 2], sx = my * rz - mz * ry, sy = mz * rx - mx * rz, sz = mx * ry - my * rx, cx = O[j], cy = O[j + 1], cz = O[j + 2]
  const u0 = Math.floor((qx * (px - ox) + qy * (py - oy) + qz * (pz - oz)) * inv), v0 = Math.floor((tx * (px - ox) + ty * (py - oy) + tz * (pz - oz)) * inv)
  const u1 = Math.floor((rx * (px - cx) + ry * (py - cy) + rz * (pz - cz)) * inv), v1 = Math.floor((sx * (px - cx) + sy * (py - cy) + sz * (pz - cz)) * inv)
  // Los cuatro cruces de alrededor en cada rejilla, y los dos que queden más juntos
  const Ax = ox + (qx * u0 + tx * v0) * size, Ay = oy + (qy * u0 + ty * v0) * size, Az = oz + (qz * u0 + tz * v0) * size, Bx = cx + (rx * u1 + sx * v1) * size, By = cy + (ry * u1 + sy * v1) * size, Bz = cz + (rz * u1 + sz * v1) * size
  const Qx = qx * size, Qy = qy * size, Qz = qz * size, Tx = tx * size, Ty = ty * size, Tz = tz * size, Rx = rx * size, Ry = ry * size, Rz = rz * size, Sx = sx * size, Sy = sy * size, Sz = sz * size
  let best = Infinity, pick = 0
  for (let a = 0; a < 4; a++) {
    const g = a & 1, h = a >> 1, x = Ax - Bx + Qx * g + Tx * h, y = Ay - By + Qy * g + Ty * h, z = Az - Bz + Qz * g + Tz * h, d0 = x * x + y * y + z * z
    if (d0 < best) (best = d0), (pick = a * 4)
    const x1 = x - Rx, y1 = y - Ry, z1 = z - Rz, d1 = x1 * x1 + y1 * y1 + z1 * z1
    if (d1 < best) (best = d1), (pick = a * 4 + 1)
    const x2 = x - Sx, y2 = y - Sy, z2 = z - Sz, d2 = x2 * x2 + y2 * y2 + z2 * z2
    if (d2 < best) (best = d2), (pick = a * 4 + 2)
    const x3 = x1 - Sx, y3 = y1 - Sy, z3 = z1 - Sz, d3 = x3 * x3 + y3 * y3 + z3 * z3
    if (d3 < best) (best = d3), (pick = a * 4 + 3)
  }
  const g = (pick >> 2) & 1, h = pick >> 3, k = pick & 1, l = (pick >> 1) & 1
  G[0] = Ax + Qx * g + Tx * h; G[1] = Ay + Qy * g + Ty * h; G[2] = Az + Qz * g + Tz * h
  G[3] = Bx + Rx * k + Sx * l; G[4] = By + Ry * k + Sy * l; G[5] = Bz + Rz * k + Sz * l
  I[0] = u0 + g; I[1] = v0 + h; I[2] = u1 + k; I[3] = v1 + l
  return best
}

/** El cruce más cercano a cada punto se acerca al de sus vecinos. */
function settle(l: Level, size: number, times: number): void {
  const { n, V, N, at, to, w, Q, O, hold } = l, inv = 1 / size
  for (let it = 0; it < times; it++) for (let i = 0; i < n; i++) {
    const k = i * 3, nx = N[k], ny = N[k + 1], nz = N[k + 2]
    if (hold[i] === 2) { O[k] = V[k]; O[k + 1] = V[k + 1]; O[k + 2] = V[k + 2]; continue }
    let x = O[k], y = O[k + 1], z = O[k + 2], sum = 0
    for (let e = at[i]; e < at[i + 1]; e++) {
      const W = w[e]
      match(V, N, Q, O, k, x, y, z, to[e] * 3, size)
      x = G[0] * sum + G[3] * W; y = G[1] * sum + G[4] * W; z = G[2] * sum + G[5] * W
      sum += W
      x /= sum; y /= sum; z /= sum
      const h = nx * (x - V[k]) + ny * (y - V[k + 1]) + nz * (z - V[k + 2])
      x -= nx * h; y -= ny * h; z -= nz * h
    }
    const qx = Q[k], qy = Q[k + 1], qz = Q[k + 2]
    if (hold[i] === 1) {
      // En un canto, el cruce está en el canto
      const s = qx * (x - V[k]) + qy * (y - V[k + 1]) + qz * (z - V[k + 2]), r = s - Math.round(s * inv) * size
      O[k] = V[k] + qx * r; O[k + 1] = V[k + 1] + qy * r; O[k + 2] = V[k + 2] + qz * r
      continue
    }
    const tx = ny * qz - nz * qy, ty = nz * qx - nx * qz, tz = nx * qy - ny * qx, dx = V[k] - x, dy = V[k + 1] - y, dz = V[k + 2] - z
    const a = Math.round((qx * dx + qy * dy + qz * dz) * inv) * size, b = Math.round((tx * dx + ty * dy + tz * dz) * inv) * size
    O[k] = x + qx * a + tx * b; O[k + 1] = y + qy * a + ty * b; O[k + 2] = z + qz * a + tz * b
  }
}

/**
 * Los dos campos de una malla de triángulos para cuadros de `size`. `hold` y `D`: lo que ya viene decidido en cada vértice (ver Level). `how`: las direcciones, de una
 * vez para toda la superficie, siguiendo por dónde se curva ("form") o con los menos remolinos ("calm"), o de vecino en vecino ("near"), que va mejor donde mandan los cantos.
 */
export function fieldsOf(V: Float64Array, T: Int32Array, size: number, hold: Uint8Array, D: Float64Array, how: "form" | "calm" | "near" = "form"): Fields {
  const n = V.length / 3, { N, A } = lay(V, T), { at, to } = neighbours(n, T), levels: Level[] = [{ n, V, N, A, at, to, w: new Float32Array(to.length).fill(1), Q: new Float64Array(n * 3), O: new Float64Array(n * 3), hold, D, up: null }]
  while (levels[levels.length - 1].n > 1 && levels.length < 40) { const next = coarser(levels[levels.length - 1]); if (!next) break; levels.push(next) }
  const top = levels[levels.length - 1]
  const down = (g: Level, f: Level): void => {
    for (let i = 0; i < f.n; i++) { const u = f.up![i] * 3, k = i * 3, x = g.O[u], y = g.O[u + 1], z = g.O[u + 2], h = f.N[k] * (x - f.V[k]) + f.N[k + 1] * (y - f.V[k + 1]) + f.N[k + 2] * (z - f.V[k + 2]); f.O[k] = x - f.N[k] * h; f.O[k + 1] = y - f.N[k + 1] * h; f.O[k + 2] = z - f.N[k + 2] * h }
  }
  let along = 0
  if (how === "near") {
    // Cualquier dirección vale para empezar; esta es siempre la misma
    top.Q.set(axesOf(top.N))
    for (let l = levels.length - 1; l >= 0; l--) {
      comb(levels[l], l ? 6 : 12)
      if (!l) break
      const g = levels[l], f = levels[l - 1], B = axesOf(f.N)
      for (let i = 0; i < f.n; i++) {
        const u = f.up![i] * 3, k = i * 3, nx = f.N[k], ny = f.N[k + 1], nz = f.N[k + 2], h = nx * g.Q[u] + ny * g.Q[u + 1] + nz * g.Q[u + 2], a = g.Q[u] - nx * h, b = g.Q[u + 1] - ny * h, c = g.Q[u + 2] - nz * h, q = Math.sqrt(a * a + b * b + c * c)
        if (q > 1e-6) (f.Q[k] = a / q), (f.Q[k + 1] = b / q), (f.Q[k + 2] = c / q)
        else (f.Q[k] = B[k]), (f.Q[k + 1] = B[k + 1]), (f.Q[k + 2] = B[k + 2])
      }
    }
    for (const g of levels.slice(1)) g.Q.fill(0)
  }
  along = steer(levels, size, how)
  // La posición también se busca de grueso a fino, y en cada nivel hace falta la dirección
  for (let l = 0; l + 1 < levels.length; l++) {
    const f = levels[l], g = levels[l + 1]
    for (let i = 0; i < f.n; i++) {
      const u = f.up![i] * 3, k = i * 3, x = f.Q[k], y = f.Q[k + 1], z = f.Q[k + 2], X = g.Q[u], Y = g.Q[u + 1], Z = g.Q[u + 2]
      if (!X && !Y && !Z) { g.Q[u] = x; g.Q[u + 1] = y; g.Q[u + 2] = z; continue }
      // La del segundo, girada como la del primero
      const nx = f.N[k], ny = f.N[k + 1], nz = f.N[k + 2], tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x, a = x * X + y * Y + z * Z, b = tx * X + ty * Y + tz * Z, own = Math.abs(a) >= Math.abs(b), s = (own ? a : b) < 0 ? -1 : 1
      g.Q[u] += s * (own ? x : tx); g.Q[u + 1] += s * (own ? y : ty); g.Q[u + 2] += s * (own ? z : tz)
    }
    for (let i = 0; i < g.n; i++) { const k = i * 3, h = g.N[k] * g.Q[k] + g.N[k + 1] * g.Q[k + 1] + g.N[k + 2] * g.Q[k + 2]; for (let c = 0; c < 3; c++) g.Q[k + c] -= g.N[k + c] * h; const q = Math.hypot(g.Q[k], g.Q[k + 1], g.Q[k + 2]) || 1; for (let c = 0; c < 3; c++) g.Q[k + c] /= q }
  }
  top.O.set(top.V)
  for (let l = levels.length - 1; l >= 0; l--) {
    settle(levels[l], size, 6)
    if (l) down(levels[l], levels[l - 1])
  }
  return { n, V, N, Q: levels[0].Q, O: levels[0].O, at, to, hold, along }
}

/**
 * De un vértice a su vecino: en `out`, cuántos pasos de rejilla hay entre el cruce de uno y el del otro, en los ejes del primero, y cuántos cuartos de vuelta hay que
 * girar esos ejes para tener los del segundo. Devuelve lo mal que casan.
 */
export function stepsOf(f: Fields, i: number, j: number, size: number, out: number[]): number {
  const { V, N, Q, O } = f, a = i * 3, b = j * 3, nx = N[a], ny = N[a + 1], nz = N[a + 2], mx = N[b], my = N[b + 1], mz = N[b + 2], x = Q[a], y = Q[a + 1], z = Q[a + 2], X = Q[b], Y = Q[b + 1], Z = Q[b + 2]
  const tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x, rx = my * Z - mz * Y, ry = mz * X - mx * Z, rz = mx * Y - my * X
  const c = x * X + y * Y + z * Z + tx * rx + ty * ry + tz * rz, s = tx * X + ty * Y + tz * Z - (x * rx + y * ry + z * rz), turn = ((Math.round(Math.atan2(s, c) / (Math.PI / 2)) % 4) + 4) % 4
  const error = match(V, N, Q, O, a, O[a], O[a + 1], O[a + 2], b, size)
  let u = I[2], v = I[3]
  for (let k = 0; k < turn; k++) [u, v] = [-v, u]
  out[0] = I[0] - u
  out[1] = I[1] - v
  out[2] = turn
  return error
}
const STEP = [0, 0, 0]
/** Dos vecinos: a cuántos cruces están el uno del otro (0, el mismo; 1, seguidos; 2, ni lo uno ni lo otro), y lo mal que casan. */
export function between(f: Fields, i: number, j: number, size: number): { step: number; error: number } {
  const error = stepsOf(f, i, j, size, STEP), d = Math.abs(STEP[0]) + Math.abs(STEP[1])
  return { step: d > 1 ? 2 : d, error }
}
