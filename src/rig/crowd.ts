// Por dónde va cada uno de una multitud: hacia lo suyo, a su paso, y apartándose a tiempo de los demás y de lo que haya en medio. Cada uno mira unos segundos por delante
// y elige, de las direcciones que tiene a mano, la que menos lo desvía sin llevarlo a chocar.

export type Spot2 = readonly [x: number, y: number]
export type Walker = { readonly at: Spot2; readonly goal: Spot2; readonly speed: number; readonly wide: number }
export type Block = { readonly lo: Spot2; readonly hi: Spot2 }
/** `next`: a dónde va cada uno después de llegar; sin él, se quedan allí. */
export type CrowdJob = { readonly walkers: readonly Walker[]; readonly blocks: readonly Block[]; readonly seconds: number; readonly next: ((who: number) => Spot2) | null }
export type Route = { readonly points: Spot2[]; /** Cuándo llega, si se queda. */ readonly stops: number | null }

/** Cada cuánto se mira, en segundos: un punto del camino por vez. */
export const STEP = 0.1
const AHEAD = 3.2, TURN = (130 * Math.PI) / 180, WAYS = [0, 8, -8, 18, -18, 30, -30, 45, -45, 62, -62, 85, -85, 115, -115].map((d) => (d * Math.PI) / 180)
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))

export function crowd({ walkers, blocks, seconds, next }: CrowdJob): Route[] {
  const n = walkers.length, X = Float64Array.from(walkers, (w) => w.at[0]), Y = Float64Array.from(walkers, (w) => w.at[1]), goals = walkers.map((w) => w.goal), H = Float64Array.from(walkers, (w) => Math.atan2(w.goal[1] - w.at[1], w.goal[0] - w.at[0])), done: (number | null)[] = walkers.map(() => null), routes = walkers.map((w) => [w.at] as Spot2[])
  for (let t = 0; t < seconds; t += STEP) {
    const vx = Float64Array.from(walkers, (w, i) => (done[i] === null ? Math.cos(H[i]) * w.speed : 0)), vy = Float64Array.from(walkers, (w, i) => (done[i] === null ? Math.sin(H[i]) * w.speed : 0))
    for (let i = 0; i < n; i++) {
      if (done[i] !== null) continue
      const w = walkers[i], [gx, gy] = goals[i], far = Math.hypot(gx - X[i], gy - Y[i]), want = Math.atan2(gy - Y[i], gx - X[i])
      let best = Infinity, way = H[i]
      for (const off of WAYS) {
        const a = want + off, cx = Math.cos(a) * w.speed, cy = Math.sin(a) * w.speed, bent = Math.abs(wrap(a - H[i]))
        // Todos se apartan antes hacia su derecha: así dos que vienen de frente no dudan los dos hacia el mismo lado
        let cost = off * off * 1.1 + bent * bent * 0.5 + (off > 0 ? 0.04 : 0)
        for (let j = 0; j < n; j++) {
          if (j === i) continue
          // Cuándo estarían más cerca, y a cuánto
          const dx = X[j] - X[i], dy = Y[j] - Y[i], near = Math.hypot(dx, dy)
          if (near > 7) continue
          const rx = vx[j] - cx, ry = vy[j] - cy, vv = rx * rx + ry * ry, when = vv > 1e-6 ? Math.max(0, Math.min(AHEAD, -(dx * rx + dy * ry) / vv)) : 0, gap = Math.hypot(dx + rx * when, dy + ry * when), room = w.wide + walkers[j].wide
          if (gap < room) cost += (6 * (1 - gap / room) + 1.2) / (0.25 + when) + (near < room && dx * Math.cos(a) + dy * Math.sin(a) > 0 ? 9 : 0)
          else if (gap < 1.5 * room) cost += (0.5 * (1 - (gap - room) / (0.5 * room))) / (0.5 + when)
        }
        for (const b of blocks) for (const s of [0.25, 0.6, 1.1, 1.8]) {
          if (s * w.speed > far + w.wide) continue
          const px = X[i] + cx * s, py = Y[i] + cy * s, ox = Math.max(b.lo[0] - px, 0, px - b.hi[0]), oy = Math.max(b.lo[1] - py, 0, py - b.hi[1]), out = Math.hypot(ox, oy)
          if (out < w.wide) cost += (8 * (1 - out / w.wide) + 4) / (0.3 + s)
        }
        if (cost < best) (best = cost), (way = a)
      }
      const turn = wrap(way - H[i]), most = TURN * STEP
      H[i] += Math.abs(turn) > most ? Math.sign(turn) * most : turn
    }
    for (let i = 0; i < n; i++) {
      if (done[i] !== null) continue
      const w = walkers[i]
      X[i] += Math.cos(H[i]) * w.speed * STEP
      Y[i] += Math.sin(H[i]) * w.speed * STEP
    }
    // Y si aun así dos se fueran a tocar, un paso al lado cada uno
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
        const dx = X[i] - X[j], dy = Y[i] - Y[j], d = Math.hypot(dx, dy) || 1e-6, over = 0.96 * (walkers[i].wide + walkers[j].wide) - d
        if (over <= 0) continue
        const a = done[i] === null ? 1 : 0, b = done[j] === null ? 1 : 0, k = Math.min(0.035, (0.6 * over) / Math.max(1, a + b)) / d
        X[i] += dx * k * a
        Y[i] += dy * k * a
        X[j] -= dx * k * b
        Y[j] -= dy * k * b
      }
      for (let i = 0; i < n; i++) if (done[i] === null) for (const b of blocks) {
        const w = walkers[i].wide * 0.9, qx = Math.max(b.lo[0], Math.min(b.hi[0], X[i])), qy = Math.max(b.lo[1], Math.min(b.hi[1], Y[i])), dx = X[i] - qx, dy = Y[i] - qy, d = Math.hypot(dx, dy)
        if (d > 1e-6 && d < w) (X[i] += (dx / d) * Math.min(0.05, w - d)), (Y[i] += (dy / d) * Math.min(0.05, w - d))
      }
    }
    for (let i = 0; i < n; i++) {
      if (done[i] !== null) continue
      const w = walkers[i]
      routes[i].push([X[i], Y[i]])
      if (Math.hypot(goals[i][0] - X[i], goals[i][1] - Y[i]) < (next ? 0.6 : 0.12 + 0.05 * w.speed)) { if (next) goals[i] = next(i); else done[i] = t + STEP }
    }
  }
  return routes.map((points, i) => ({ points, stops: done[i] }))
}
/** El mismo camino con los puntos justos, sin apartarse de él más de `off`. */
export function simpler(p: readonly Spot2[], off: number): Spot2[] {
  const keep = new Uint8Array(p.length)
  keep[0] = keep[p.length - 1] = 1
  const work = [[0, p.length - 1]]
  while (work.length) {
    const [a, b] = work.pop()!, [ax, ay] = p[a], dx = p[b][0] - ax, dy = p[b][1] - ay, l = Math.hypot(dx, dy) || 1
    let most = 0, at = -1
    for (let i = a + 1; i < b; i++) { const d = Math.abs((p[i][0] - ax) * dy - (p[i][1] - ay) * dx) / l; if (d > most) (most = d), (at = i) }
    if (most > off) (keep[at] = 1), work.push([a, at], [at, b])
  }
  return p.filter((_, i) => keep[i])
}
