// Lo que se hunde un suelo blando donde lo pisan: una rejilla vista desde arriba con lo más bajo que ha llegado cada cosa que ha pasado, y de ahí, lo que baja cada
// punto del suelo y lo que se levanta alrededor.

import type { PolyMesh } from "./mesh.ts"
import { fbm } from "../tex/noise.ts"

/** Cómo es lo que se pisa. `rim`: el reborde, en partes de lo hondo; `slump`: cuánto se desmorona la pared; `wide`: hasta dónde llega el reborde, en metros; `rough`: lo desigual. */
export type Bed = { readonly depth: number; readonly rim: number; readonly slump: number; readonly wide: number; readonly rough: number; readonly does: string }
export const BEDS: { readonly [name: string]: Bed } = {
  snow: { depth: 0.04, rim: 0.16, slump: 0.2, wide: 0.03, rough: 0.5, does: "nieve: paredes casi derechas y grumos en el borde" },
  sand: { depth: 0.02, rim: 0.4, slump: 0.9, wide: 0.035, rough: 0.15, does: "arena seca: el borde se cae hacia dentro y queda redondo" },
  mud: { depth: 0.025, rim: 0.55, slump: 0.35, wide: 0.02, rough: 0.12, does: "barro: se aprieta y sube por los lados" },
}

const SIDE = 64, MID = 1 << 20
type Tile = { ground: Float32Array; low: Float32Array; deep: Float32Array }
/** Lo pisado en un rato: qué casillas han bajado y hasta dónde. */
export type Step = { t: number; cells: Float64Array; low: Float32Array }

/** Los triángulos de una malla, en abanico: aquí solo importa por dónde pasan. */
export function fan(m: PolyMesh): Int32Array {
  const out: number[] = []
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f] + 2; k < m.FO[f + 1]; k++) out.push(m.FV[m.FO[f]], m.FV[k - 1], m.FV[k])
  return Int32Array.from(out)
}

export class Tread {
  readonly cell: number
  private readonly tiles = new Map<number, Tile>()
  private readonly bins = new Map<number, number[]>()
  private readonly P: Float64Array
  private readonly F: Int32Array
  /** `P`: el suelo, en el mundo; `F`: sus triángulos. */
  constructor(P: Float64Array, F: Int32Array, cell: number) {
    this.P = P
    this.F = F
    this.cell = cell
    const wide = cell * SIDE
    for (let t = 0; t < F.length; t += 3) {
      const [a, b, c] = [F[t] * 3, F[t + 1] * 3, F[t + 2] * 3], x0 = Math.floor(Math.min(P[a], P[b], P[c]) / wide), x1 = Math.floor(Math.max(P[a], P[b], P[c]) / wide), y0 = Math.floor(Math.min(P[a + 1], P[b + 1], P[c + 1]) / wide), y1 = Math.floor(Math.max(P[a + 1], P[b + 1], P[c + 1]) / wide)
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const k = (y + MID) * 2 * MID + x + MID, l = this.bins.get(k); if (l) l.push(t); else this.bins.set(k, [t]) }
    }
  }
  private tile(tx: number, ty: number): Tile | undefined {
    const k = (ty + MID) * 2 * MID + tx + MID
    let q = this.tiles.get(k)
    if (q) return q
    const own = this.bins.get(k)
    if (!own) return undefined
    q = { ground: new Float32Array(SIDE * SIDE).fill(NaN), low: new Float32Array(SIDE * SIDE).fill(Infinity), deep: new Float32Array(SIDE * SIDE) }
    const g = q.ground
    for (const t of own) this.over(this.P, this.F[t] * 3, this.F[t + 1] * 3, this.F[t + 2] * 3, tx * SIDE, ty * SIDE, tx * SIDE + SIDE - 1, ty * SIDE + SIDE - 1, (x, y, z) => { const i = (y - ty * SIDE) * SIDE + x - tx * SIDE; if (!(g[i] >= z)) g[i] = z })
    this.tiles.set(k, q)
    return q
  }
  /** Recorre las casillas que tapa un triángulo visto desde arriba, con la altura a la que pasa por cada una. */
  private over(P: Float64Array, a: number, b: number, c: number, X0: number, Y0: number, X1: number, Y1: number, each: (x: number, y: number, z: number) => void): void {
    const s = 1 / this.cell, ax = P[a] * s - 0.5, ay = P[a + 1] * s - 0.5, bx = P[b] * s - 0.5, by = P[b + 1] * s - 0.5, cx = P[c] * s - 0.5, cy = P[c + 1] * s - 0.5, area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-12) return
    const x0 = Math.max(X0, Math.ceil(Math.min(ax, bx, cx) - 1e-9)), x1 = Math.min(X1, Math.floor(Math.max(ax, bx, cx) + 1e-9)), y0 = Math.max(Y0, Math.ceil(Math.min(ay, by, cy) - 1e-9)), y1 = Math.min(Y1, Math.floor(Math.max(ay, by, cy) + 1e-9)), k = 1 / area
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) * k, v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) * k, w = 1 - u - v
      if (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) each(x, y, u * P[a + 2] + v * P[b + 2] + w * P[c + 2])
    }
  }
  /**
   * Pasa algo por encima (sus puntos en el mundo y sus triángulos): lo que baje por debajo de `above` sobre el suelo se apunta en `out`. `was`: dónde estaba un momento
   * antes, y `far`, lo que se puede haber movido de lado. Lo que pasa de largo sin llegar al suelo (el pie que va por el aire) no hunde; lo que se arrastra por él, sí.
   */
  pass(P: Float64Array, F: Int32Array, above: number, top: number, out: Map<number, number>, was?: Float64Array, far = Infinity): void {
    for (let t = 0; t < F.length; t += 3) {
      const a = F[t] * 3, b = F[t + 1] * 3, c = F[t + 2] * 3
      if (P[a + 2] > top && P[b + 2] > top && P[c + 2] > top) continue
      const over = was && Math.hypot(P[a] - was[a], P[a + 1] - was[a + 1]) > far ? 0.002 : above
      this.over(P, a, b, c, -MID, -MID, MID, MID, (x, y, z) => {
        const tx = Math.floor(x / SIDE), ty = Math.floor(y / SIDE), q = this.tile(tx, ty)
        if (!q) return
        const i = (y - ty * SIDE) * SIDE + x - tx * SIDE
        if (!(z < q.ground[i] + over) || z >= q.low[i] - 1e-5) return
        q.low[i] = z
        out.set((y + MID) * 2 * MID + x + MID, z)
      })
    }
  }
  /** Lo más que se mete algo bajo el suelo tal como está. */
  sunk(): number { let most = -Infinity; for (const q of this.tiles.values()) for (let i = 0; i < q.low.length; i++) if (q.low[i] < Infinity) most = Math.max(most, q.ground[i] - q.low[i]); return most }
  /** Hunde las casillas de un rato, con el suelo `raise` más alto que al pasar. */
  press(step: Step, raise: number): void {
    step.cells.forEach((k, i) => { const y = Math.floor(k / (2 * MID)) - MID, x = k - (y + MID) * 2 * MID - MID, ty = Math.floor(y / SIDE), tx = Math.floor(x / SIDE), q = this.tile(tx, ty)!, c = (y - ty * SIDE) * SIDE + x - tx * SIDE; q.deep[c] = Math.max(q.deep[c], q.ground[c] + raise - step.low[i]) })
  }
  private spot = { x: 0, y: 0, w: 0, h: 0, deep: new Float32Array(0) }
  /** Trae a mano lo hundido en un trozo del suelo (en metros), para preguntar por muchos puntos suyos seguidos. */
  look(x0: number, y0: number, x1: number, y1: number, margin: number): void {
    const X = Math.floor((x0 - margin) / this.cell) - 2, Y = Math.floor((y0 - margin) / this.cell) - 2, w = Math.ceil((x1 + margin) / this.cell) + 3 - X, h = Math.ceil((y1 + margin) / this.cell) + 3 - Y, deep = new Float32Array(w * h)
    for (let ty = Math.floor(Y / SIDE); ty * SIDE < Y + h; ty++) for (let tx = Math.floor(X / SIDE); tx * SIDE < X + w; tx++) {
      const q = this.tiles.get((ty + MID) * 2 * MID + tx + MID)
      if (!q) continue
      const a = Math.max(X, tx * SIDE), b = Math.min(X + w, (tx + 1) * SIDE)
      for (let y = Math.max(Y, ty * SIDE); y < Math.min(Y + h, (ty + 1) * SIDE); y++) deep.set(q.deep.subarray((y - ty * SIDE) * SIDE + a - tx * SIDE, (y - ty * SIDE) * SIDE + b - tx * SIDE), (y - Y) * w + a - X)
    }
    this.spot = { x: X, y: Y, w, h, deep }
  }
  /** Entre casillas. */
  private smoothAt(x: number, y: number): number {
    const { x: X, y: Y, w, h, deep } = this.spot, u = x / this.cell - 0.5 - X, v = y / this.cell - 0.5 - Y, i = Math.floor(u), j = Math.floor(v)
    if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return 0
    const a = u - i, b = v - j, k = j * w + i
    return (deep[k] * (1 - a) + deep[k + 1] * a) * (1 - b) + (deep[k + w] * (1 - a) + deep[k + w + 1] * a) * b
  }
  private anyAt(x: number, y: number): number { const { x: X, y: Y, w, h, deep } = this.spot, i = Math.floor(x / this.cell) - X, j = Math.floor(y / this.cell) - Y; return i < 0 || j < 0 || i >= w || j >= h ? 0 : deep[j * w + i] }
  /** Lo que baja (negativo) o sube un punto del suelo con lo que se ha pisado hasta ahora. Antes, `look` del trozo en que está. */
  drop(x: number, y: number, { depth, rim, slump, wide, rough }: Bed): number {
    const r = Math.max(this.cell, slump * depth)
    const here = this.smoothAt(x, y)
    let sum = 4 * here, all = 4, least = here
    for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4, u = this.smoothAt(x + 0.5 * r * Math.cos(a), y + 0.5 * r * Math.sin(a)), v = this.smoothAt(x + r * Math.cos(a), y + r * Math.sin(a)); sum += 2 * u + v; all += 3; least = Math.min(least, u, v) }
    // La pared se desmorona; en el fondo, donde todo está hondo, queda el dibujo de la suela tal cual
    const floor = Math.min(1, Math.max(0, (least / depth - 0.35) / 0.25)), down = (sum / all) * (1 - floor) + here * floor, edge = down / (0.4 * depth)
    if (rim <= 0 || edge >= 1) return -down * (1 + 0.12 * rough * fbm(x * 90, y * 90, 3.1, 2, 0.5, 2, 5))
    // Cuánto pisado hay alrededor: a la orilla, la mitad
    let near = 0
    const far = 0.55 * wide
    for (let k = 1; k <= 3; k++) for (let i = 0; i < 12; i++) { const a = ((i + k / 3) * Math.PI) / 6; near += Math.min(1, this.anyAt(x + far * k * Math.cos(a), y + far * k * Math.sin(a)) / depth) * (4 - k) }
    if (near === 0) return -down
    const b = Math.min(1, (near / 72) * 2.4), lump = 1 + rough * (1.6 * fbm(x * 38, y * 38, 7.7, 3, 0.55, 2.1, 9) + 0.5 * fbm(x * 130, y * 130, 1.3, 2, 0.5, 2, 4))
    return rim * depth * b * b * (3 - 2 * b) * (1 - Math.max(0, edge)) * Math.max(0, lump) - down
  }
}
