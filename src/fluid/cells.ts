// Por dónde se rasga una lámina: cada agujero crece hasta encontrarse con los de al lado, y donde se encuentran queda un hilo. Es un reparto de
// Voronoi en el que los que nacen antes, o corren más, se llevan más sitio. La lámina, sin estirar, es un disco de radio 1 con su borde.

export type Vec2 = [number, number]
/** Un hilo: entre qué dos agujeros (`j` = −1: el aire de fuera) y qué dos nudos une. Va de `a` a `b` dejando a `i` a la izquierda. */
export type Thread = { readonly i: number; readonly j: number; a: number; b: number }
export type Cells = {
  readonly corners: Vec2[]
  readonly threads: Thread[]
  /** El contorno de cada agujero: sus hilos, en orden. El último es el de fuera, con el aire a su izquierda. */
  readonly loops: { readonly thread: number; readonly back: boolean }[][]
}

/** `reach`: hasta dónde llega cada agujero a la vez que los demás. `rim`: dónde acaban y empieza el borde. null si el reparto no casa: hay que mover un poco los puntos. */
export function cellsOf(seeds: readonly Vec2[], reach: readonly number[], rim: number): Cells | null {
  const corners: Vec2[] = [], sums: number[] = [], known = new Map<string, number>(), sides = new Map<string, Thread>(), order: { i: number; j: number }[][] = []
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i]
    let poly = Array.from({ length: 72 }, (_, k) => ({ x: rim * Math.cos((k / 72) * 2 * Math.PI), y: rim * Math.sin((k / 72) * 2 * Math.PI), to: -1 }))
    for (let j = 0; j < seeds.length; j++) {
      if (j === i) continue
      const q = seeds[j], a = 2 * (s[0] - q[0]), b = 2 * (s[1] - q[1]), c = q[0] ** 2 + q[1] ** 2 - s[0] ** 2 - s[1] ** 2 + reach[i] ** 2 - reach[j] ** 2, side = poly.map((p) => a * p.x + b * p.y + c), next: typeof poly = []
      if (side.every((v) => v >= 0)) continue
      poly.forEach((p, k) => {
        const m = (k + 1) % poly.length, q = poly[m], u = side[k], v = side[m]
        if (u >= 0) next.push(p)
        if (u >= 0 !== v >= 0) { const t = u / (u - v); next.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y), to: u >= 0 ? j : p.to }) }
      })
      poly = next
      if (poly.length < 3) return null
    }
    // Los lados del borde de fuera van seguidos: son uno
    const kept = poly.filter((p, k) => p.to !== poly[(k + poly.length - 1) % poly.length].to)
    if (kept.length < 3) return null
    const ids = kept.map((p, k) => {
      const key = [i, p.to, kept[(k + kept.length - 1) % kept.length].to].sort((a, b) => a - b).join()
      let id = known.get(key)
      if (id === undefined) known.set(key, (id = corners.length)), corners.push([0, 0]), sums.push(0)
      corners[id][0] += p.x
      corners[id][1] += p.y
      sums[id]++
      return id
    })
    if (new Set(kept.map((p) => p.to)).size !== kept.length) return null
    kept.forEach((p, k) => sides.set(`${i},${p.to}`, { i, j: p.to, a: ids[k], b: ids[(k + 1) % ids.length] }))
    order.push(kept.map((p) => ({ i, j: p.to })))
  }
  const threads: Thread[] = [], which = new Map<string, number>()
  for (const [key, s] of sides) {
    if (s.j >= 0) {
      const back = sides.get(`${s.j},${s.i}`)
      if (!back || back.a !== s.b || back.b !== s.a) return null
      if (s.i > s.j) continue
    }
    which.set(key, threads.length)
    threads.push({ ...s })
  }
  corners.forEach((c, k) => { c[0] /= sums[k]; c[1] /= sums[k] })
  const loops = order.map((l) => l.map(({ i, j }) => { const own = which.get(`${i},${j}`); return own !== undefined ? { thread: own, back: false } : { thread: which.get(`${j},${i}`)!, back: true } }))
  // El contorno de fuera, del revés
  const from = new Map<number, number>(), ring: { thread: number; back: boolean }[] = []
  threads.forEach((t, k) => { if (t.j < 0) from.set(t.b, k) })
  for (let k: number | undefined = threads.findIndex((t) => t.j < 0); k !== undefined && k >= 0 && ring.length < from.size; k = from.get(threads[k].a)) ring.push({ thread: k, back: true })
  if (ring.length !== from.size || ring.length < 3) return null
  loops.push(ring)
  return { corners, threads, loops }
}

/** Quita los hilos demasiado cortos: sus dos nudos pasan a ser uno. Un agujero no se queda con menos de tres. `short`: lo que mide cada uno, en partes de lo que tiene que medir. */
export function tidied({ corners, threads, loops }: Cells, short: (t: Thread) => number): Cells {
  const root = corners.map((_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]))), left = loops.map((l) => l.length), out = new Set<number>(), holds = threads.map(() => [] as number[])
  loops.forEach((l, c) => l.forEach((s) => holds[s.thread].push(c)))
  for (const { k } of threads.map((t, k) => ({ k, d: short(t) })).filter(({ d }) => d < 1).sort((a, b) => a.d - b.d)) {
    const a = find(threads[k].a), b = find(threads[k].b)
    if (a === b || holds[k].some((c) => left[c] <= 3)) continue
    corners[a] = [(corners[a][0] + corners[b][0]) / 2, (corners[a][1] + corners[b][1]) / 2]
    root[b] = a
    out.add(k)
    for (const c of holds[k]) left[c]--
  }
  const now = new Map<number, number>(), kept: Thread[] = []
  threads.forEach((t, k) => { if (!out.has(k)) now.set(k, kept.length), kept.push({ ...t, a: find(t.a), b: find(t.b) }) })
  return { corners, threads: kept, loops: loops.map((l) => l.filter((s) => !out.has(s.thread)).map((s) => ({ ...s, thread: now.get(s.thread)! }))) }
}
