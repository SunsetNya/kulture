// De una forma grabada fotograma a fotograma a unas pocas formas clave con sus pesos. Un trapo que cae son cientos de posturas, pero casi
// todas son mezcla de una docena: se buscan esas (componentes principales) y se guarda cuánto hay de cada una en cada momento. Así lo
// mueven el trazador, el visor y un GLB, que ya saben de formas clave.

/** Autovalores y autovectores de una matriz simétrica (Jacobi), de mayor a menor. `V[k]` es el k-ésimo. */
function eigen(A: Float64Array, n: number): { values: number[]; vectors: Float64Array[] } {
  const V = new Float64Array(n * n)
  for (let i = 0; i < n; i++) V[i * n + i] = 1
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0, all = 0
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) (all += A[i * n + j] ** 2), i !== j && (off += A[i * n + j] ** 2)
    if (off <= 1e-22 * all) break
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      const a = A[p * n + q]
      if (Math.abs(a) < 1e-300) continue
      const th = (A[q * n + q] - A[p * n + p]) / (2 * a), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < n; k++) { const x = A[k * n + p], y = A[k * n + q]; A[k * n + p] = c * x - s * y; A[k * n + q] = s * x + c * y }
      for (let k = 0; k < n; k++) { const x = A[p * n + k], y = A[q * n + k]; A[p * n + k] = c * x - s * y; A[q * n + k] = s * x + c * y }
      for (let k = 0; k < n; k++) { const x = V[p * n + k], y = V[q * n + k]; V[p * n + k] = c * x - s * y; V[q * n + k] = s * x + c * y }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => A[b * n + b] - A[a * n + a])
  return { values: order.map((i) => A[i * n + i]), vectors: order.map((i) => V.slice(i * n, i * n + n)) }
}

/** Lo más que se guarda: con más, pesa y no se nota. */
const MOST = 64
/**
 * Las formas y sus pesos: `frames[f]` ≈ `frames[0]` + Σ weights[k][f] · shapes[k], sin que ningún vértice se aparte más de `near` (si caben).
 * Los pesos van de −1 a 1. `off`: lo más que se aparta uno.
 */
export function fewShapes(frames: readonly Float64Array[], near: number): { shapes: Float64Array[]; weights: number[][]; off: number } {
  const F = frames.length - 1, n = frames[0].length, D = frames.slice(1).map((x) => { const d = new Float64Array(n); for (let i = 0; i < n; i++) d[i] = x[i] - frames[0][i]; return d })
  if (F < 1) return { shapes: [], weights: [], off: 0 }
  const G = new Float64Array(F * F)
  for (let a = 0; a < F; a++) for (let b = a; b < F; b++) { let s = 0; const x = D[a], y = D[b]; for (let i = 0; i < n; i++) s += x[i] * y[i]; G[a * F + b] = G[b * F + a] = s }
  const { values, vectors } = eigen(G, F), shapes: Float64Array[] = [], weights: number[][] = [], rest = D.map((d) => d.slice()), worst = (): number => { let m = 0; for (const r of rest) for (let i = 0; i < n; i += 3) m = Math.max(m, r[i] ** 2 + r[i + 1] ** 2 + r[i + 2] ** 2); return Math.sqrt(m) }
  let off = worst()
  for (let k = 0; k < F && k < MOST && off > near && values[k] > 1e-18 * values[0]; k++) {
    const u = vectors[k], size = Math.sqrt(values[k]), top = u.reduce((m, x) => Math.max(m, Math.abs(x)), 0) * size, S = new Float64Array(n)
    // La forma, a la medida del mayor peso que alcanza: así los pesos no pasan de 1
    for (let f = 0; f < F; f++) { const c = (u[f] / size) * top, d = D[f]; if (c) for (let i = 0; i < n; i++) S[i] += c * d[i] }
    const w = Array.from(u, (x) => (x * size) / top)
    for (let f = 0; f < F; f++) { const c = w[f], r = rest[f]; for (let i = 0; i < n; i++) r[i] -= c * S[i] }
    shapes.push(S)
    weights.push([0, ...w])
    off = worst()
  }
  return { shapes, weights, off }
}

/** Cuánto ha girado una nube de puntos respecto a otra, las dos alrededor de su centro: el giro que mejor la lleva. `q`: desde dónde se empieza a buscar (Müller y otros, 2016). */
export function turnOf(from: Float64Array, to: Float64Array, a: ArrayLike<number>, b: ArrayLike<number>, q: readonly number[]): [number, number, number, number] {
  const M = new Float64Array(9)
  for (let i = 0; i < from.length; i += 3) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[c * 3 + r] += (to[i + r] - b[r]) * (from[i + c] - a[c])
  let [x, y, z, w] = q
  for (let n = 0; n < 60; n++) {
    const R = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]
    let ox = 0, oy = 0, oz = 0, d = 0
    for (let c = 0; c < 3; c++) {
      const [rx, ry, rz] = R.slice(c * 3, c * 3 + 3), mx = M[c * 3], my = M[c * 3 + 1], mz = M[c * 3 + 2]
      ;(ox += ry * mz - rz * my), (oy += rz * mx - rx * mz), (oz += rx * my - ry * mx), (d += rx * mx + ry * my + rz * mz)
    }
    const k = 1 / (Math.abs(d) + 1e-30), l = Math.hypot(ox, oy, oz) * k
    if (l < 1e-10) break
    const s = Math.sin(l / 2) / (l / k), c = Math.cos(l / 2), ax = ox * s, ay = oy * s, az = oz * s
    ;[x, y, z, w] = [c * x + ax * w + ay * z - az * y, c * y + ay * w + az * x - ax * z, c * z + az * w + ax * y - ay * x, c * w - ax * x - ay * y - az * z]
    const e = 1 / Math.hypot(x, y, z, w)
    ;(x *= e), (y *= e), (z *= e), (w *= e)
  }
  return [x, y, z, w]
}
