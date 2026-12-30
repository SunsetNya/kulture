// El corte más barato de una imagen en dos partes: cada píxel paga por quedarse en un lado o en el otro, y cada pareja de
// vecinos, por quedar separada. Es el algoritmo de Boykov y Kolmogorov: dos árboles que crecen desde los dos lados y se
// aprovechan de un paso al siguiente.

/** Los ocho vecinos, y cuál es el contrario de cada uno. */
export const DX = [1, -1, 0, 0, 1, -1, -1, 1], DY = [0, 0, 1, -1, 1, -1, 1, -1]
const BACK = [1, 0, 3, 2, 5, 4, 7, 6]
const NONE = -1, ROOT = 8, ORPHAN = 9

/**
 * `side[p]`: lo que cuesta dejar el píxel fuera menos lo que cuesta dejarlo dentro (positivo = tira hacia dentro).
 * `link[p · 8 + d]`: lo que cuesta separarlo de su vecino d. Se modifica. Devuelve 1 en los de dentro.
 */
export function cheapestCut(w: number, h: number, side: Float32Array, link: Float32Array): Uint8Array {
  const n = w * h, tree = new Uint8Array(n), up = new Int8Array(n).fill(NONE), rest = side, dist = new Int32Array(n), stamp = new Int32Array(n), queued = new Uint8Array(n)
  const step = DX.map((dx, d) => dx + DY[d] * w)
  // Los activos, en una cola circular
  const queue = new Int32Array(n + 1)
  let head = 0, tail = 0, time = 0
  const push = (p: number) => {
    if (queued[p]) return
    queued[p] = 1
    queue[tail] = p
    tail = tail === n ? 0 : tail + 1
  }
  for (let p = 0; p < n; p++) {
    if (!rest[p]) continue
    tree[p] = rest[p] > 0 ? 1 : 2
    up[p] = ROOT
    dist[p] = 1
    push(p)
  }
  const inside = (p: number, d: number): boolean => {
    const x = p % w
    if (DX[d] === 1 && x === w - 1) return false
    if (DX[d] === -1 && x === 0) return false
    const q = p + step[d]
    return q >= 0 && q < n
  }
  let orphans: number[] = []
  /** Empuja todo lo que cabe por el camino que pasa del árbol de dentro (s) al de fuera por s → s + step[d]. */
  const augment = (s: number, d: number): void => {
    const t = s + step[d]
    let most = link[s * 8 + d]
    let p = s
    while (up[p] !== ROOT) {
      const k = up[p], q = p + step[k]
      most = Math.min(most, link[q * 8 + BACK[k]])
      p = q
    }
    most = Math.min(most, rest[p])
    p = t
    while (up[p] !== ROOT) {
      const k = up[p]
      most = Math.min(most, link[p * 8 + k])
      p += step[k]
    }
    most = Math.min(most, -rest[p])
    link[s * 8 + d] -= most
    link[t * 8 + BACK[d]] += most
    p = s
    while (up[p] !== ROOT) {
      const k = up[p], q = p + step[k], e = q * 8 + BACK[k]
      link[p * 8 + k] += most
      if ((link[e] -= most) <= 1e-7) {
        link[e] = 0
        up[p] = ORPHAN
        orphans.push(p)
      }
      p = q
    }
    if ((rest[p] -= most) <= 1e-7) {
      rest[p] = 0
      up[p] = ORPHAN
      orphans.push(p)
    }
    p = t
    while (up[p] !== ROOT) {
      const k = up[p], q = p + step[k], e = p * 8 + k
      link[q * 8 + BACK[k]] += most
      if ((link[e] -= most) <= 1e-7) {
        link[e] = 0
        up[p] = ORPHAN
        orphans.push(p)
      }
      p = q
    }
    if ((rest[p] += most) >= -1e-7) {
      rest[p] = 0
      up[p] = ORPHAN
      orphans.push(p)
    }
  }
  /** Le busca otro padre a un nodo que se ha quedado colgando; si no lo hay, queda libre. */
  const adopt = (p: number): void => {
    const own = tree[p]
    let best = NONE, near = Infinity
    for (let d = 0; d < 8; d++) {
      if (!inside(p, d)) continue
      const q = p + step[d]
      if (tree[q] !== own || !((own === 1 ? link[q * 8 + BACK[d]] : link[p * 8 + d]) > 0)) continue
      // ¿Llega de verdad hasta la raíz?
      let r = q, len = 0
      for (;;) {
        if (stamp[r] === time) {
          len += dist[r]
          break
        }
        const k = up[r]
        len++
        if (k === ROOT) {
          stamp[r] = time
          dist[r] = 1
          break
        }
        if (k === ORPHAN || k === NONE) {
          len = Infinity
          break
        }
        r += step[k]
      }
      if (len === Infinity) continue
      if (len < near) {
        near = len
        best = d
      }
      for (r = q; stamp[r] !== time; r += step[up[r]]) {
        stamp[r] = time
        dist[r] = len--
      }
    }
    if (best !== NONE) {
      up[p] = best
      stamp[p] = time
      dist[p] = near + 1
      return
    }
    for (let d = 0; d < 8; d++) {
      if (!inside(p, d)) continue
      const q = p + step[d]
      if (tree[q] !== own) continue
      if ((own === 1 ? link[q * 8 + BACK[d]] : link[p * 8 + d]) > 0) push(q)
      if (up[q] < 8 && up[q] >= 0 && q + step[up[q]] === p) {
        up[q] = ORPHAN
        orphans.push(q)
      }
    }
    tree[p] = 0
    up[p] = NONE
  }
  while (head !== tail) {
    const p = queue[head]
    if (!tree[p]) {
      queued[p] = 0
      head = head === n ? 0 : head + 1
      continue
    }
    let met = -1
    for (let d = 0; d < 8; d++) {
      if (!inside(p, d)) continue
      const q = p + step[d]
      if (!((tree[p] === 1 ? link[p * 8 + d] : link[q * 8 + BACK[d]]) > 0)) continue
      if (!tree[q]) {
        tree[q] = tree[p]
        up[q] = BACK[d]
        stamp[q] = stamp[p]
        dist[q] = dist[p] + 1
        push(q)
      } else if (tree[q] !== tree[p]) {
        met = d
        break
      } else if (stamp[q] <= stamp[p] && dist[q] > dist[p] && up[q] !== ROOT) {
        // Un camino más corto hasta la raíz
        up[q] = BACK[d]
        stamp[q] = stamp[p]
        dist[q] = dist[p] + 1
      }
    }
    if (met < 0) {
      queued[p] = 0
      head = head === n ? 0 : head + 1
      continue
    }
    time++
    if (tree[p] === 1) augment(p, met)
    else augment(p + step[met], BACK[met])
    while (orphans.length) {
      const list = orphans
      orphans = []
      for (const o of list) if (up[o] === ORPHAN) adopt(o)
    }
  }
  const out = new Uint8Array(n)
  for (let p = 0; p < n; p++) out[p] = tree[p] === 1 ? 1 : 0
  return out
}
