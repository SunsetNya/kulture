// Que la rejilla cuadre. Los campos de flow.ts dicen, en cada arista de la malla de partida, cuántos pasos de rejilla hay de una punta a la otra. Al dar la
// vuelta a un triángulo la cuenta tiene que volver a cero; donde no vuelve, en la malla sale un nudo: una fila de cuadros que empieza de la nada. Cada nudo se
// lleva hasta otro que lo deshaga, cambiando en un paso las aristas del camino más barato (la idea es la de «QuadriFlow», Huang y otros, 2018). Quedan solo los
// que pide la forma: ocho en una bola, ninguno en un aro. Con la cuenta bien, las caras se leen solas y son todas de cuatro lados.

import { type Fields, edgesOf, stepsOf } from "./flow.ts"
import { type Woven, cutUp } from "./weave.ts"

/** Un vector de pasos girado `r` cuartos de vuelta. */
const turned = (x: number, y: number, r: number): [number, number] => (r === 0 ? [x, y] : r === 1 ? [-y, x] : r === 2 ? [-x, -y] : [y, -x])
const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1]

/** Montículo de estados por lo que cuesta llegar. */
class Heap {
  key: number[] = []
  val: number[] = []
  push(k: number, v: number): void {
    const { key, val } = this
    let i = key.length
    key.push(k); val.push(v)
    while (i) { const p = (i - 1) >> 1; if (key[p] <= k) break; key[i] = key[p]; val[i] = val[p]; i = p }
    key[i] = k; val[i] = v
  }
  pop(): number {
    const { key, val } = this, top = val[0], k = key.pop()!, v = val.pop()!, n = key.length
    if (n) {
      let i = 0
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && key[c + 1] < key[c]) c++; if (key[c] >= k) break; key[i] = key[c]; val[i] = val[c]; i = c }
      key[i] = k; val[i] = v
    }
    return top
  }
}

export type Knitted = Woven & { /** Nudos que había en la cuenta y los que no se han podido deshacer. */ knots: number; left: number }

/** Quita las caras que se pisan y cierra los huecos que hayan quedado. `open`: los de la malla de partida se respetan (son grandes). */
export function seal(P: number[], N: number[], faces: number[][], open: boolean): number[][] {
  const big = P.length / 3, key = (a: number, b: number): number => a * big + b
  // La misma cara dos veces, una de cada lado, no es nada; dos veces del mismo, una
  const seen = new Map<string, number>()
  let list = faces.filter((f, i) => { const k = [...f].sort((a, b) => a - b).join(); if (seen.has(k)) { const j = seen.get(k)!, g = faces[j], q = g.indexOf(f[0]); if (g[(q + 1) % g.length] !== f[1]) seen.set(k, -1); return false } seen.set(k, i); return true })
  list = list.filter((f) => seen.get([...f].sort((a, b) => a - b).join()) !== -1)
  for (let round = 0; round < 4; round++) {
    // Una arista recorrida dos veces en el mismo sentido: sobra la cara peor puesta
    const owner = new Map<number, number>(), drop = new Set<number>(), size = (f: number[]): number => { let x = 0, y = 0, z = 0; for (let q = 0; q < f.length; q++) { const b = f[q] * 3, c = f[(q + 1) % f.length] * 3; x += (P[b + 1] - P[c + 1]) * (P[b + 2] + P[c + 2]); y += (P[b + 2] - P[c + 2]) * (P[b] + P[c]); z += (P[b] - P[c]) * (P[b + 1] + P[c + 1]) } return x * N[f[0] * 3] + y * N[f[0] * 3 + 1] + z * N[f[0] * 3 + 2] }
    list.forEach((f, i) => f.forEach((a, q) => { const k = key(a, f[(q + 1) % f.length]), j = owner.get(k); if (j === undefined || drop.has(j)) owner.set(k, i); else if (size(list[j]) < size(f)) (drop.add(j), owner.set(k, i)); else drop.add(i) }))
    if (drop.size) list = list.filter((_, i) => !drop.has(i))
    // Los contornos sin cara al otro lado, uno a uno
    const next = new Map<number, number[]>()
    owner.clear()
    list.forEach((f, i) => f.forEach((a, q) => owner.set(key(a, f[(q + 1) % f.length]), i)))
    for (const f of list) for (let q = 0; q < f.length; q++) { const a = f[q], b = f[(q + 1) % f.length]; if (!owner.has(key(b, a))) next.set(b, [...(next.get(b) ?? []), a]) }
    let filled = 0
    for (const start of [...next.keys()]) {
      while (next.get(start)?.length) {
        const loop: number[] = [], walk = new Map<number, number>()
        let v = start, ok = true
        for (;;) {
          if (walk.has(v)) break
          walk.set(v, loop.length)
          loop.push(v)
          const to = next.get(v)
          if (!to?.length) { ok = false; break }
          v = to.pop()!
        }
        if (!ok) continue
        // Lo de antes de cerrar la vuelta vuelve a la lista
        const cut = loop.slice(walk.get(v)!)
        for (let q = 0; q < walk.get(v)!; q++) next.set(loop[q], [...(next.get(loop[q]) ?? []), loop[q + 1] ?? v])
        if (cut.length < 3 || cut.length > (open ? 8 : 60)) continue
        for (const f of cutUp(cut, P, N)) (list.push(f), filled++)
      }
    }
    if (!drop.size && !filled) break
  }
  return list
}

/** Lo que cuesta, en lados de cuadro, apartarse de la forma en una arista, y perder (o ganar) cuadros frente a los que había. */
const SHAPE = 0.3, LEAN = 6

export function knit(f: Fields, T: Int32Array, size: number, open: boolean): Knitted {
  const { n, V, N, Q, O, hold } = f, nt = T.length / 3
  // ---------------- aristas: de qué vértice a cuál, qué triángulos tiene, y sus pasos en los ejes del primero
  const { n: ne, a: eA, b: eB, left, right, of: edge } = f.edges ?? edgesOf(n, T)
  const du = new Int8Array(ne), dv = new Int8Array(ne), rot = new Uint8Array(ne), xu = new Float32Array(ne), xv = new Float32Array(ne), out = [0, 0, 0]
  for (let e = 0; e < ne; e++) {
    const a = eA[e] * 3, b = eB[e] * 3
    stepsOf(f, eA[e], eB[e], size, out)
    du[e] = Math.max(-2, Math.min(2, out[0])); dv[e] = Math.max(-2, Math.min(2, out[1])); rot[e] = out[2]
    const nx = N[a], ny = N[a + 1], nz = N[a + 2], x = Q[a], y = Q[a + 1], z = Q[a + 2], tx = ny * z - nz * y, ty = nz * x - nx * z, tz = nx * y - ny * x, dx = V[b] - V[a], dy = V[b + 1] - V[a + 1], dz = V[b + 2] - V[a + 2]
    // Lo que hay de verdad entre las dos puntas: lo que cuesta un cambio es alejarse de esto
    xu[e] = (x * dx + y * dy + z * dz) / size; xv[e] = (tx * dx + ty * dy + tz * dz) / size
  }
  // ---------------- cómo entra cada arista en la cuenta de su triángulo, en los ejes de su primer vértice
  const how = new Uint8Array(nt * 3), odd = new Uint8Array(nt), ru = new Int16Array(nt), rv = new Int16Array(nt)
  /** Giro de los ejes de `a` a los de `b`, por la arista `e`. */
  const spin = (e: number, a: number): number => (eA[e] === a ? rot[e] : (4 - rot[e]) % 4)
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], [e0, e1, e2] = [edge[t * 3], edge[t * 3 + 1], edge[t * 3 + 2]], r01 = spin(e0, a), r12 = spin(e1, b), r20 = spin(e2, c), toB = r01, toC = (4 - r20) % 4
    how[t * 3] = eA[e0] === a ? 0 : (6 - rot[e0]) % 4
    how[t * 3 + 1] = eA[e1] === b ? toB : (toB + 6 - rot[e1]) % 4
    how[t * 3 + 2] = eA[e2] === c ? toC : (toC + 6 - rot[e2]) % 4
    odd[t] = (r01 + r12 + r20) % 4
    for (let k = 0; k < 3; k++) { const e = edge[t * 3 + k], [x, y] = turned(du[e], dv[e], how[t * 3 + k]); ru[t] += x; rv[t] += y }
  }
  // ---------------- deshacer los nudos
  /** Lo que se anda al cruzar cada arista: de un triángulo al de al lado. */
  const step = new Float32Array(ne)
  for (let e = 0; e < ne; e++) {
    const p = (left[e] / 3) | 0, q = right[e] < 0 ? p : (right[e] / 3) | 0
    let s = 0
    for (let c = 0; c < 3; c++) { let g = 0; for (let k = 0; k < 3; k++) g += V[T[p * 3 + k] * 3 + c] - V[T[q * 3 + k] * 3 + c]; s += (g / 3) ** 2 }
    step[e] = Math.max(0.02, Math.sqrt(s) / size)
  }
  /** ¿Es la arista un canto o un borde? Entonces no puede dejar de ir por la línea. */
  const along = new Uint8Array(ne)
  for (let e = 0; e < ne; e++) if (hold[eA[e]] && hold[eB[e]] && hold[eA[e]] !== 3 && hold[eB[e]] !== 3) along[e] = right[e] < 0 ? 2 : f.wall?.[e] ? 1 : 0
  const cost = (e: number, x: number, y: number): number => {
    const u = du[e] + x, v = dv[e] + y
    if (u > 1 || u < -1 || v > 1 || v < -1) return Infinity
    if (along[e]) {
      // Los pasos de un canto van todos por el canto
      const flat = Math.abs(xu[e]) > Math.abs(xv[e])
      if (flat ? y : x) return Infinity
    }
    // Poner una fila o quitarla deforma lo mismo: lo que cuenta es lo largo que es el camino. Un poco, además, que no se aleje de lo que hay en esa arista
    const now = (du[e] - xu[e]) ** 2 + (dv[e] - xv[e]) ** 2, then = (u - xu[e]) ** 2 + (v - xv[e]) ** 2
    return step[e] + SHAPE * Math.max(0, then - now)
  }
  /** Los medios cuadros que tapa `t` (negativo: la rejilla se dobla sobre sí misma), si entra un cambio por una arista y sale otro por la otra. */
  const cover = (t: number, inE: number, inG: number, outE: number, outG: number): number => {
    let x0 = 0, y0 = 0
    for (let k = 0; k < 2; k++) {
      const e = edge[t * 3 + k], m = how[t * 3 + k]
      let u = du[e], v = dv[e]
      if (e === inE) (u += DX[inG]), (v += DY[inG])
      if (e === outE) (u += DX[outG]), (v += DY[outG])
      const x = m === 0 ? u : m === 1 ? -v : m === 2 ? -u : v, y = m === 0 ? v : m === 1 ? u : m === 2 ? -v : -u
      if (k) return x0 * y - x * y0
      x0 = x; y0 = y
    }
    return 0
  }
  let total = 0
  for (let t = 0; t < nt; t++) total += Math.abs(cover(t, -1, 0, -1, 0))
  const first = total || 1, far = new Float64Array(nt * 4).fill(Infinity), came = new Int32Array(nt * 4), via = new Int32Array(nt * 4), needs = (t: number): number => (odd[t] ? (ru[t] + rv[t]) & 1 : Math.abs(ru[t]) + Math.abs(rv[t]))
  let spent = 0
  /** Lleva un paso de más de `t`, en la dirección `d`, hasta donde haga falta. */
  const send = (t: number, dirs: number[], reach: number): boolean => {
    const heap = new Heap(), touched: number[] = []
    let sealed = 0
    let end = -1, edgeEnd = -1
    for (const d of dirs) { const s = t * 4 + d; far[s] = 0; came[s] = -1; via[s] = -1; touched.push(s); heap.push(0, s) }
    while (heap.key.length) {
      const c = heap.key[0], s = heap.pop()
      if (c > far[s]) continue
      sealed++
      const u = s >> 2, d = s & 3
      // ¿Aquí hace falta justo lo que se trae? Lo que sobra es (DX, DY)[d]: vale si allí falta
      if (u !== t && (odd[u] ? (ru[u] + rv[u]) & 1 : ru[u] * DX[d] + rv[u] * DY[d] < 0)) { end = s; break }
      if (sealed > reach) break
      spent++
      for (let k = 0; k < 3; k++) {
        const e = edge[u * 3 + k], m = how[u * 3 + k], g = (d + 2 - m + 8) % 4, x = DX[g], y = DY[g]
        let w = cost(e, x, y)
        if (w === Infinity) continue
        const h = left[e] === u * 3 + k ? right[e] : left[e]
        if (via[s] >= 0 && !odd[u]) {
          // Si falta superficie, se prefiere pasar por donde se gana; doblarse, casi nunca
          const area = cover(u, via[s] >> 2, via[s] & 3, e, g)
          w = Math.max(0.3 * step[e], w + LEAN * (total / first - 1) * (area - cover(u, -1, 0, -1, 0))) + (area < 0 ? 6 : 0)
        }
        if (h < 0) {
          // Un borde: la cuenta no tiene que cerrar al otro lado
          if (c + w < bestRim) { bestRim = c + w; rimAt = s; rimEdge = e * 4 + g }
          continue
        }
        const to = ((h / 3) | 0) * 4 + ((g + how[h]) % 4), z = c + w
        if (z < far[to]) { if (far[to] === Infinity) touched.push(to); far[to] = z; came[to] = s; via[to] = e * 4 + g; heap.push(z, to) }
      }
      if (bestRim < Infinity && heap.key.length && heap.key[0] > bestRim) { edgeEnd = rimAt; break }
    }
    if (end < 0 && bestRim < Infinity) edgeEnd = rimAt
    const last = end >= 0 ? end : edgeEnd
    let done = false
    if (last >= 0) {
      const path: number[] = end >= 0 ? [] : [rimEdge]
      for (let s = last; via[s] >= 0; s = came[s]) path.push(via[s])
      // Si el camino pasa dos veces por la misma arista podría salirse: entonces, no
      if (new Set(path.map((p) => p >> 2)).size === path.length) {
        for (const p of path) {
          const e = p >> 2, g = p & 3
          for (const h of [left[e], right[e]]) if (h >= 0) total -= Math.abs(cover((h / 3) | 0, -1, 0, -1, 0))
          du[e] += DX[g]; dv[e] += DY[g]
          for (const h of [left[e], right[e]]) if (h >= 0) total += Math.abs(cover((h / 3) | 0, -1, 0, -1, 0))
          for (const h of [left[e], right[e]]) if (h >= 0) { const q = Math.floor(h / 3), r = (g + how[h]) % 4; ru[q] += DX[r]; rv[q] += DY[r] }
        }
        done = true
      }
    }
    for (const s of touched) far[s] = Infinity
    bestRim = Infinity
    return done
  }
  let bestRim = Infinity, rimAt = -1, rimEdge = -1, knots = 0
  const list: number[] = []
  for (let t = 0; t < nt; t++) if (needs(t)) { list.push(t); knots += needs(t) }
  // Primero los que tienen pareja cerca. Los que no la encuentran, hasta gastar lo que se tarda en mirar la malla unas cuantas veces
  for (const reach of [400, 5000, 25000]) for (const t of list) for (let guard = 0; guard < 6 && needs(t) && spent < 12 * nt; guard++) {
    const dirs = odd[t] ? [0, 1, 2, 3] : [...(ru[t] > 0 ? [0] : ru[t] < 0 ? [2] : []), ...(rv[t] > 0 ? [1] : rv[t] < 0 ? [3] : [])]
    if (!send(t, dirs, reach)) break
  }
  let still = 0
  for (const t of list) still += needs(t)

  // ---------------- las caras: cada triángulo con dos lados de un paso y uno en diagonal es medio cuadro; el otro medio está al otro lado de la diagonal
  const up = new Int32Array(n).map((_, i) => i), of = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (let e = 0; e < ne; e++) if (!du[e] && !dv[e]) { const a = of(eA[e]), b = of(eB[e]); if (a !== b) up[Math.max(a, b)] = Math.min(a, b) }
  const id = new Int32Array(n).fill(-1), P: number[] = [], M: number[] = [], sum: number[] = [], from: number[][] = [], inv = 1 / size
  for (let i = 0; i < n; i++) {
    const r = of(i)
    if (id[r] < 0) { id[r] = from.length; from.push([]); P.push(0, 0, 0); M.push(0, 0, 0); sum.push(0) }
    const v = id[r], k = i * 3, d = (O[k] - V[k]) ** 2 + (O[k + 1] - V[k + 1]) ** 2 + (O[k + 2] - V[k + 2]) ** 2, w = Math.exp(-d * 9 * inv * inv) * (hold[i] === 2 ? 1e6 : hold[i] === 1 ? 50 : 1)
    from[v].push(i); sum[v] += w
    for (let c = 0; c < 3; c++) (P[v * 3 + c] += O[k + c] * w), (M[v * 3 + c] += N[k + c] * w)
  }
  for (let v = 0; v < from.length; v++) { const l = Math.hypot(M[v * 3], M[v * 3 + 1], M[v * 3 + 2]) || 1; for (let c = 0; c < 3; c++) (P[v * 3 + c] /= sum[v]), (M[v * 3 + c] /= l) }
  const kind = (e: number): number => Math.abs(du[e]) + Math.abs(dv[e]), faces: number[][] = [], used = new Uint8Array(nt), at = (i: number): number => id[of(i)]
  for (let t = 0; t < nt; t++) {
    if (used[t]) continue
    const s = [0, 1, 2].map((k) => kind(edge[t * 3 + k])), k = s.indexOf(2)
    if (k < 0) {
      // Un triángulo con sus tres vértices seguidos: solo donde la cuenta no se ha podido arreglar
      if (s.every((x) => x === 1)) { const q = [0, 1, 2].map((c) => at(T[t * 3 + c])); if (new Set(q).size === 3) faces.push(q) }
      continue
    }
    if (s[(k + 1) % 3] !== 1 || s[(k + 2) % 3] !== 1) continue
    used[t] = 1
    const a = at(T[t * 3 + k]), b = at(T[t * 3 + ((k + 1) % 3)]), c = at(T[t * 3 + ((k + 2) % 3)])
    // Al otro lado de la diagonal, saltando los triángulos que solo la repiten
    let h = t * 3 + k, d = -1
    for (let hop = 0; hop < 200; hop++) {
      const e = edge[h], o = left[e] === h ? right[e] : left[e]
      if (o < 0) break
      const q = Math.floor(o / 3), j = o % 3, sides = [kind(edge[q * 3 + ((j + 1) % 3)]), kind(edge[q * 3 + ((j + 2) % 3)])]
      if (used[q]) break
      used[q] = 1
      if (sides[0] === 1 && sides[1] === 1) { d = at(T[q * 3 + ((j + 2) % 3)]); break }
      if (sides[0] === 2 && sides[1] === 0) h = q * 3 + ((j + 1) % 3)
      else if (sides[1] === 2 && sides[0] === 0) h = q * 3 + ((j + 2) % 3)
      else break
    }
    const face = d >= 0 ? [a, d, b, c] : [a, b, c]
    if (new Set(face).size === face.length) faces.push(face)
  }
  return { P, N: M, faces: seal(P, M, faces, open), from, knots, left: still }
}
