// Fundir caras vecinas en los menos polígonos que se pueda: lo que devuelve una booleana son triángulos, y una placa taladrada tiene que volver a ser una
// placa. Va con listas de números de principio a fin, porque pasa por aquí todo lo que se corta: cada esquina sabe cuál es la siguiente de su cara, y
// quitar un lado es soltar dos esquinas y atar las que quedan.

/** Las caras fundidas, como en PolyMesh, y de cuál de las de antes sale cada una (de varias, la primera). */
export type Melted = { FO: Int32Array; FV: Int32Array; from: Int32Array }

/**
 * Funde las caras vecinas del mismo grupo (los grupos negativos no se tocan). Una cara no puede tener agujeros ni pasar dos veces por un punto: donde los
 * hay quedan los cortes justos, y los más cortos. Devuelve null si no hay nada que fundir.
 */
export function melt(P: ArrayLike<number>, FO: Int32Array, FV: Int32Array, nv: number, group: ArrayLike<number>): Melted | null {
  const nf = FO.length - 1
  let groups = 0
  for (let f = 0; f < nf; f++) if (group[f] >= groups) groups = group[f] + 1
  const count = new Int32Array(groups), first = new Int32Array(groups).fill(-1)
  for (let f = 0; f < nf; f++) if (group[f] >= 0) count[group[f]]++
  // Casi todos los grupos son un cuadro partido en dos: esos se cosen solos. `sewn`: con qué esquina suya empieza el cuadro, y con qué cara y qué esquina sigue
  const sewn = new Int32Array(nf).fill(-1), gone = new Uint8Array(nf), rest = new Int32Array(nf)
  let left = 0, pairs = 0, corners = 0
  for (let f = 0; f < nf; f++) {
    const g = group[f]
    if (!(g >= 0) || count[g] < 2) continue
    if (count[g] > 2 || FO[f + 1] - FO[f] !== 3) {
      rest[left++] = f
      corners += FO[f + 1] - FO[f]
      gone[f] = 1
      continue
    }
    const e = first[g]
    if (e < 0) {
      first[g] = f
      continue
    }
    const a = FO[e], b = FO[f]
    let i = 0, j = 0, hits = 0
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) if (FV[a + x] === FV[b + ((y + 1) % 3)] && FV[a + ((x + 1) % 3)] === FV[b + y]) (i = x), (j = y), hits++
    if (hits !== 1 || FV[a + ((i + 2) % 3)] === FV[b + ((j + 2) % 3)]) continue
    sewn[e] = (b + ((j + 2) % 3)) * 3 + i
    gone[f] = 1
    pairs++
  }
  // Los demás, aparte
  const FO1 = new Int32Array(left + 1), FV1 = new Int32Array(corners), own = new Int32Array(left)
  for (let i = 0, n = 0; i < left; i++) {
    const f = rest[i]
    own[i] = group[f]
    for (let k = FO[f]; k < FO[f + 1]; k++) FV1[n++] = FV[k]
    FO1[i + 1] = n
  }
  const big = left ? meltAll(P, FO1, FV1, nv, own) : null
  if (!big && !pairs) return null
  // Todo junto, en el orden de la primera cara de cada una
  const B = big ?? { FO: FO1, FV: FV1, from: own.map((_, i) => i) }, faces = nf - left - pairs + B.from.length, FO2 = new Int32Array(faces + 1), FV2 = new Int32Array(FV.length - corners - 2 * pairs + B.FV.length), from = new Int32Array(faces)
  let n = 0, c = 0, r = 0
  const put = (): void => {
    from[n] = rest[B.from[r]]
    for (let k = B.FO[r]; k < B.FO[r + 1]; k++) FV2[c++] = B.FV[k]
    r++
    FO2[++n] = c
  }
  for (let f = 0; f < nf; f++) {
    while (r < B.from.length && rest[B.from[r]] <= f) put()
    if (gone[f]) continue
    const a = FO[f], s = sewn[f]
    if (s >= 0) {
      const i = s % 3
      FV2[c++] = FV[a + i]
      FV2[c++] = FV[(s - i) / 3]
      FV2[c++] = FV[a + ((i + 1) % 3)]
      FV2[c++] = FV[a + ((i + 2) % 3)]
    } else for (let k = a; k < FO[f + 1]; k++) FV2[c++] = FV[k]
    from[n] = f
    FO2[++n] = c
  }
  while (r < B.from.length) put()
  return { FO: FO2, FV: FV2, from }
}

/** Lo mismo, con las caras de los grupos de tres o más. */
function meltAll(P: ArrayLike<number>, FO: Int32Array, FV: Int32Array, nv: number, group: Int32Array): Melted | null {
  const nf = FO.length - 1, nc = FV.length, next = new Int32Array(nc), prev = new Int32Array(nc), faceOf = new Int32Array(nc)
  for (let f = 0; f < nf; f++) {
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      faceOf[k] = f
      next[k] = k + 1 < b ? k + 1 : a
      prev[k] = k > a ? k - 1 : b - 1
    }
  }
  // Las esquinas de cada vértice van juntas, entre `at[v]` y `at[v + 1]`, y dentro, cerca de donde diga el vértice al que van
  const at = new Int32Array(nv + 1), slot = new Int32Array(nc).fill(-1), twin = new Int32Array(nc).fill(-1)
  for (let k = 0; k < nc; k++) at[FV[k] + 1]++
  for (let v = 0; v < nv; v++) at[v + 1] += at[v]
  for (let k = 0; k < nc; k++) {
    const u = FV[k], start = at[u], end = at[u + 1]
    let s = start + (FV[next[k]] % (end - start))
    while (slot[s] >= 0) if (++s === end) s = start
    slot[s] = k
  }
  let inner = 0
  for (let k = 0; k < nc; k++) {
    const u = FV[k], v = FV[next[k]], start = at[v], end = at[v + 1]
    if (start === end) continue
    let s = start + (u % (end - start)), found = -1
    for (let left = end - start; found < 0 && left > 0; left--) {
      if (FV[next[slot[s]]] === u) found = slot[s]
      else if (++s === end) s = start
    }
    if (found >= 0 && group[faceOf[found]] === group[faceOf[k]] && faceOf[found] !== faceOf[k]) (twin[k] = found), inner++
  }
  if (!inner) return null
  // Lo que un lado cree de otro, el otro lo tiene que creer de él: donde se juntan tres, uno se queda solo
  for (let k = 0; k < nc; k++) if (twin[k] >= 0 && twin[twin[k]] !== k) twin[k] = -1

  // Grupos de caras seguidas
  const patch = new Int32Array(nf).fill(-1), stack = new Int32Array(nf), alive = new Uint8Array(nc).fill(1), up = Int32Array.from({ length: nf }, (_, f) => f), sides = new Int32Array(nf), some = new Int32Array(nf), stamp = new Int32Array(nv).fill(-1)
  const root = (f: number): number => {
    while (up[f] !== f) f = up[f] = up[up[f]]
    return f
  }
  for (let f = 0; f < nf; f++) (sides[f] = FO[f + 1] - FO[f]), (some[f] = FO[f])
  for (let seed = 0; seed < nf; seed++) {
    if (patch[seed] >= 0) continue
    let top = 0, seen = 0, rim = 0, open = -1
    patch[seed] = seed
    stack[top++] = seed
    // `stack` hace de cola: al acabar, sus primeras `top` son las caras del grupo
    while (seen < top) {
      const f = stack[seen++]
      for (let k = FO[f]; k < FO[f + 1]; k++) {
        const t = twin[k]
        if (t < 0) (rim++, (open = k))
        else if (patch[faceOf[t]] < 0) (patch[faceOf[t]] = seed), (stack[top++] = faceOf[t])
      }
    }
    if (top === 1 || open < 0) continue
    // Casi siempre todo su borde es una vuelta que no se toca: ese es el polígono
    let steps = 0, k = open, once = true
    do {
      if (stamp[FV[k]] === seed) once = false
      stamp[FV[k]] = seed
      steps++
      let n = next[k]
      while (twin[n] >= 0) n = next[twin[n]]
      k = n
    } while (once && k !== open && steps < rim)
    if (once && k === open && steps === rim && rim > 2) {
      let first = k
      do {
        let n = next[k]
        while (twin[n] >= 0) n = next[twin[n]]
        next[k] = n
        k = n
      } while (k !== first)
      for (let i = 0; i < top; i++) up[stack[i]] = seed
      sides[seed] = rim
      some[seed] = open
      continue
    }
    // Con agujeros: se van quitando lados mientras lo que quede siga siendo un polígono, primero los largos, para que los cortes que queden sean cortos
    const edges: number[] = [], long: number[] = []
    for (let i = 0; i < top; i++) for (let a = FO[stack[i]], b = FO[stack[i] + 1], e = a; e < b; e++) if (twin[e] > e) {
      const u = FV[e] * 3, v = FV[e + 1 < b ? e + 1 : a] * 3, x = P[u] - P[v], y = P[u + 1] - P[v + 1], z = P[u + 2] - P[v + 2]
      edges.push(e)
      long.push(x * x + y * y + z * z)
    }
    let left = Array.from(edges.keys()).sort((i, j) => long[j] - long[i] || i - j).map((i) => edges[i])
    for (let before = -1; left.length && left.length !== before; ) {
      before = left.length
      left = left.filter((e) => alive[e] && !joined(e))
    }
  }

  /** Quita el tramo de lados que pasa por `e` y une las dos caras, si lo que sale es un polígono simple. */
  function joined(e: number): boolean {
    let a = root(faceOf[e]), b = root(faceOf[twin[e]])
    if (a === b) return false
    let k0 = e, k1 = e, chain = 1
    const most = Math.min(sides[a], sides[b])
    while (chain < most && twin[next[k1]] >= 0 && twin[next[k1]] === prev[twin[k1]]) (k1 = next[k1]), chain++
    while (chain < most && twin[prev[k0]] >= 0 && twin[prev[k0]] === next[twin[k0]]) (k0 = prev[k0]), chain++
    if (chain >= most || sides[a] + sides[b] - 2 * chain < 3) return false
    // Fuera del tramo no pueden compartir ningún punto: se miran los de la que tenga menos
    const t0 = twin[k0], t1 = twin[k1], other = sides[a] <= sides[b] ? b : a
    for (let k = other === b ? next[next[k1]] : next[next[t0]], end = other === b ? k0 : t1; k !== end; k = next[k]) {
      const v = FV[k]
      for (let s = at[v]; s < at[v + 1]; s++) if (alive[slot[s]] && root(faceOf[slot[s]]) === other) return false
    }
    const tie = (p: number, n: number): void => { next[p] = n; prev[n] = p }
    for (let k = k0, i = 0; i < chain; i++) {
      const n = next[k]
      alive[k] = alive[twin[k]] = 0
      k = n
    }
    const p0 = prev[k0], n0 = next[t0], p1 = prev[t1], n1 = next[k1]
    tie(p0, n0)
    tie(p1, n1)
    const total = sides[a] + sides[b] - 2 * chain
    if (a > b) [a, b] = [b, a]
    up[b] = a
    sides[a] = total
    some[a] = n0
    return true
  }

  let faces = 0, corners = 0
  for (let f = 0; f < nf; f++) if (root(f) === f) faces++, (corners += sides[f])
  if (faces === nf) return null
  const FO2 = new Int32Array(faces + 1), FV2 = new Int32Array(corners), from = new Int32Array(faces)
  for (let f = 0, n = 0, c = 0; f < nf; f++) {
    if (up[f] !== f) continue
    from[n] = f
    for (let k = some[f], i = sides[f]; i > 0; i--, k = next[k]) FV2[c++] = FV[k]
    FO2[++n] = c
  }
  return { FO: FO2, FV: FV2, from }
}

/**
 * Qué vértices sobran: los que solo tocan dos lados y están en mitad de una recta. Ninguno que deje a una cara sin tres esquinas. `sin`: el seno del ángulo
 * hasta el que cuenta como recta. Devuelve null si no sobra ninguno.
 */
export function straight(P: ArrayLike<number>, FO: Int32Array, FV: Int32Array, nv: number, sin: number): { drop: Uint8Array; count: number } | null {
  // De cada vértice, sus dos vecinos; con un tercero ya no puede sobrar
  const one = new Int32Array(nv).fill(-1), two = new Int32Array(nv).fill(-1), drop = new Uint8Array(nv)
  for (let f = 0, nf = FO.length - 1; f < nf; f++) for (let a = FO[f], b = FO[f + 1], k = a; k < b; k++) {
    const v = FV[k]
    if (two[v] === -2) continue
    for (let side = 0; side < 2; side++) {
      const u = side ? FV[k + 1 < b ? k + 1 : a] : FV[k > a ? k - 1 : b - 1]
      if (one[v] < 0) one[v] = u
      else if (one[v] !== u) {
        if (two[v] === -1) two[v] = u
        else if (two[v] !== u) {
          two[v] = -2
          break
        }
      }
    }
  }
  let count = 0
  for (let v = 0; v < nv; v++) {
    if (two[v] < 0) continue
    const o = v * 3, a = one[v] * 3, b = two[v] * 3
    const x1 = P[o] - P[a], y1 = P[o + 1] - P[a + 1], z1 = P[o + 2] - P[a + 2], x2 = P[b] - P[o], y2 = P[b + 1] - P[o + 1], z2 = P[b + 2] - P[o + 2]
    const l1 = Math.sqrt(x1 * x1 + y1 * y1 + z1 * z1), l2 = Math.sqrt(x2 * x2 + y2 * y2 + z2 * z2)
    if (l1 < 1e-12 || l2 < 1e-12 || x1 * x2 + y1 * y2 + z1 * z2 <= 0) continue
    const cx = y1 * z2 - z1 * y2, cy = z1 * x2 - x1 * z2, cz = x1 * y2 - y1 * x2
    if (Math.sqrt(cx * cx + cy * cy + cz * cz) > sin * l1 * l2) continue
    drop[v] = 1
    count++
  }
  // Una cara que se quedaría en nada conserva los suyos, y entonces también los conservan sus vecinas
  for (let again = count > 0; again; ) {
    again = false
    for (let f = 0, nf = FO.length - 1; f < nf; f++) {
      let stay = 0
      for (let k = FO[f]; k < FO[f + 1]; k++) if (!drop[FV[k]]) stay++
      if (stay >= 3) continue
      for (let k = FO[f]; k < FO[f + 1]; k++) if (drop[FV[k]]) (drop[FV[k]] = 0), count--, (again = true)
    }
  }
  return count ? { drop, count } : null
}
