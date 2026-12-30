// De los dos campos de flow.ts a las caras: los puntos que caen en el mismo cruce son un vértice, los de cruces seguidos se unen, y lo que queda entre las uniones
// son las caras. Casi todas salen de cuatro lados; donde la rejilla no puede seguir la forma sin romperse quedan unas pocas de tres o de cinco.

import { type Fields, between } from "./flow.ts"

export type Woven = { P: number[]; N: number[]; faces: number[][]; /** De qué vértices de la malla de partida sale cada uno. */ from: number[][] }

class Sets {
  readonly up: Int32Array
  constructor(n: number) {
    this.up = new Int32Array(n).map((_, i) => i)
  }
  of(i: number): number {
    const { up } = this
    while (up[i] !== i) i = up[i] = up[up[i]]
    return i
  }
}

/** Reparte una cara de muchos lados en cuadros, cortando cada vez por donde sale el más cuadrado. */
export function cutUp(loop: number[], P: number[], N: number[]): number[][] {
  const out: number[][] = [], square = (q: number[]): number => {
    let bad = 0
    for (let k = 0; k < 4; k++) {
      const a = q[(k + 3) % 4] * 3, b = q[k] * 3, c = q[(k + 1) % 4] * 3, ux = P[a] - P[b], uy = P[a + 1] - P[b + 1], uz = P[a + 2] - P[b + 2], vx = P[c] - P[b], vy = P[c + 1] - P[b + 1], vz = P[c + 2] - P[b + 2]
      const l = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1, turn = ((uz * vy - uy * vz) * N[b] + (ux * vz - uz * vx) * N[b + 1] + (uy * vx - ux * vy) * N[b + 2]) / l
      bad += Math.abs(Math.atan2(turn, (ux * vx + uy * vy + uz * vz) / l) - Math.PI / 2) + (turn < 0 ? 4 : 0)
    }
    return bad
  }
  while (loop.length > 5) {
    let at = 0, best = Infinity
    for (let k = 0; k < loop.length; k++) { const s = square([0, 1, 2, 3].map((i) => loop[(k + i) % loop.length])); if (s < best) (best = s), (at = k) }
    out.push([0, 1, 2, 3].map((i) => loop[(at + i) % loop.length]))
    const a = loop[(at + 1) % loop.length], b = loop[(at + 2) % loop.length]
    loop = loop.filter((v) => v !== a && v !== b)
  }
  out.push(loop)
  return out
}

/** `open`: la malla de partida tiene bordes; un hueco grande es entonces un hueco. */
export function weave(f: Fields, size: number, open: boolean): Woven {
  const { n, V, N, O, at, to, hold } = f, inv = 1 / size, same: { i: number; j: number; e: number }[] = [], next: number[] = []
  for (let i = 0; i < n; i++) for (let e = at[i]; e < at[i + 1]; e++) {
    const j = to[e]
    if (j <= i) continue
    const { step, error } = between(f, i, j, size)
    if (step === 0) same.push({ i, j, e: error })
    else if (step === 1) next.push(i, j)
  }
  same.sort((a, b) => a.e - b.e || a.i - b.i || a.j - b.j)
  // Juntar, los que mejor casan primero, sin juntar nunca dos que se sepan seguidos
  const sets = new Sets(n), beside: (Set<number> | null)[] = new Array(n).fill(null), corner = new Int32Array(n).fill(-1)
  const near = (i: number): Set<number> => (beside[i] ??= new Set())
  for (let k = 0; k < next.length; k += 2) (near(next[k]).add(next[k + 1]), near(next[k + 1]).add(next[k]))
  for (let i = 0; i < n; i++) if (hold[i] === 2) corner[i] = i
  for (const { i, j } of same) {
    let a = sets.of(i), b = sets.of(j)
    if (a === b || beside[a]?.has(b) || (corner[a] >= 0 && corner[b] >= 0)) continue
    if ((beside[a]?.size ?? 0) < (beside[b]?.size ?? 0)) [a, b] = [b, a]
    sets.up[b] = a
    if (corner[b] >= 0) corner[a] = corner[b]
    const B = beside[b]
    if (B) for (const c of B) { const C = near(c); C.delete(b); C.add(a); near(a).add(c) }
    beside[b] = null
  }
  // Cada conjunto, un vértice: en medio de sus cruces, y más cuanto más cerca del punto
  const id = new Int32Array(n).fill(-1), P: number[] = [], M: number[] = [], from: number[][] = [], sum: number[] = [], links: Set<number>[] = []
  for (let i = 0; i < n; i++) {
    const r = sets.of(i)
    if (id[r] < 0) { if (!beside[r]?.size) continue; id[r] = from.length; from.push([]); P.push(0, 0, 0); M.push(0, 0, 0); sum.push(0) }
    const v = id[r], k = i * 3, d = (O[k] - V[k]) ** 2 + (O[k + 1] - V[k + 1]) ** 2 + (O[k + 2] - V[k + 2]) ** 2, w = Math.exp(-d * 9 * inv * inv) * (hold[i] === 2 ? 1e6 : hold[i] === 1 ? 50 : 1)
    from[v].push(i)
    for (let c = 0; c < 3; c++) (P[v * 3 + c] += O[k + c] * w), (M[v * 3 + c] += N[k + c] * w)
    sum[v] += w
  }
  for (let v = 0; v < from.length; v++) {
    const l = Math.hypot(M[v * 3], M[v * 3 + 1], M[v * 3 + 2]) || 1
    for (let c = 0; c < 3; c++) (P[v * 3 + c] /= sum[v]), (M[v * 3 + c] /= l)
    links.push(new Set())
  }
  for (let i = 0; i < n; i++) if (sets.up[i] === i && id[i] >= 0) for (const j of beside[i]!) { const b = id[sets.of(j)]; if (b >= 0 && b !== id[i]) (links[id[i]].add(b), links[b].add(id[i])) }

  const dist = (a: number, b: number): number => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])
  const cut = (a: number, b: number): void => void (links[a].delete(b), links[b].delete(a))
  // Una unión que pasa casi por encima de un tercero sobra: ya están unidos por él
  for (let a = 0; a < links.length; a++) for (const b of [...links[a]]) if (b > a) {
    const l = dist(a, b)
    for (const c of links[a]) if (links[b].has(c)) {
      const x = dist(a, c), y = dist(b, c), s = (x + y + l) / 2, high = l > 0 ? (2 * Math.sqrt(Math.max(0, s * (s - x) * (s - y) * (s - l)))) / l : 0
      if ((l > x && l > y && high < 0.3 * size) || (l > 1.25 * size && l > 1.2 * Math.max(x, y))) { cut(a, b); break }
    }
  }
  // Puntas sueltas y vértices de paso, que no hacen esquina
  for (let again = true; again; ) {
    again = false
    for (let a = 0; a < links.length; a++) if (links[a].size === 1) { cut(a, [...links[a]][0]); again = true }
  }

  // Alrededor de cada uno, sus vecinos en orden; una cara es lo que se recorre girando siempre hacia el mismo lado
  const ring = links.map((s, a) => {
    if (!s.size) return []
    const x = M[a * 3], y = M[a * 3 + 1], z = M[a * 3 + 2], u = Math.abs(z) < 0.8 ? [-y, x, 0] : [1 - x * x, -x * y, -x * z], q = Math.hypot(u[0], u[1], u[2]) || 1, ux = u[0] / q, uy = u[1] / q, uz = u[2] / q, vx = y * uz - z * uy, vy = z * ux - x * uz, vz = x * uy - y * ux
    return [...s].map((b) => { const dx = P[b * 3] - P[a * 3], dy = P[b * 3 + 1] - P[a * 3 + 1], dz = P[b * 3 + 2] - P[a * 3 + 2]; return { b, t: Math.atan2(dx * vx + dy * vy + dz * vz, dx * ux + dy * uy + dz * uz) } }).sort((p, r) => p.t - r.t || p.b - r.b).map((p) => p.b)
  })
  const spot = ring.map((r) => new Map(r.map((b, k) => [b, k]))), done = ring.map((r) => new Uint8Array(r.length)), faces: number[][] = []
  for (let a = 0; a < ring.length; a++) for (let k = 0; k < ring[a].length; k++) {
    if (done[a][k]) continue
    const loop: number[] = []
    let i = a, e = k
    while (!done[i][e] && loop.length < 4000) {
      done[i][e] = 1
      loop.push(i)
      const j = ring[i][e], back = spot[j].get(i)!
      i = j
      e = (back + ring[j].length - 1) % ring[j].length
    }
    if (loop.length < 3) continue
    // Hacia dónde mira, frente a lo que dicen sus vértices
    let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0
    for (let q = 0; q < loop.length; q++) {
      const b = loop[q] * 3, c = loop[(q + 1) % loop.length] * 3
      x += (P[b + 1] - P[c + 1]) * (P[b + 2] + P[c + 2]); y += (P[b + 2] - P[c + 2]) * (P[b] + P[c]); z += (P[b] - P[c]) * (P[b + 1] + P[c + 1])
      nx += M[b]; ny += M[b + 1]; nz += M[b + 2]
    }
    if (x * nx + y * ny + z * nz <= 0) continue
    if (open && loop.length > 10) continue
    // Quien sale dos veces en la misma cara la ata por en medio: se parte ahí
    const parts: number[][] = [], walk: number[] = []
    for (const v of loop) { const was = walk.indexOf(v); if (was >= 0) parts.push(walk.splice(was)); walk.push(v) }
    parts.push(walk)
    for (const p of parts) if (p.length >= 3) faces.push(...cutUp(p, P, M))
  }
  return { P, N: M, faces, from }
}
