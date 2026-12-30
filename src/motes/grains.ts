// La forma de una sola partícula, que mide 1 y mira hacia +Z: lo que se repite por miles. Las de aire llevan pocas caras, porque se ven de unos píxeles; la
// hoja y el pétalo, las que hacen falta para que se les vea el nervio y la curva.

import { v3 } from "../math/vec.ts"

/** Sus esquinas ya partidas en las aristas vivas: dónde están, hacia dónde miran, sus triángulos y qué material lleva cada uno. */
export type Grain = { readonly P: Float32Array; readonly N: Float32Array; readonly T: Uint32Array; readonly S: Uint16Array }

const grain = (P: number[], N: number[], T: number[]): Grain => ({ P: Float32Array.from(P), N: Float32Array.from(N), T: Uint32Array.from(T), S: new Uint16Array(T.length / 3) })
/** De una lámina o un bulto, con la media de las caras en cada esquina. */
function smooth(P: number[], T: number[]): Grain {
  const N = new Array<number>(P.length).fill(0)
  for (let i = 0; i < T.length; i += 3) {
    const [a, b, c] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3], n = v3.cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]])
    for (const o of [a, b, c]) for (let k = 0; k < 3; k++) N[o + k] += n[k]
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; for (let k = 0; k < 3; k++) N[i + k] /= l }
  return grain(P, N, T)
}
/** Con las caras planas: cada una con sus tres esquinas. */
function facets(P: number[], T: number[]): Grain {
  const Q: number[] = []
  for (const v of T) Q.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
  return smooth(Q, Q.slice(0, T.length).map((_, i) => i))
}
const EIGHT = { P: [0.5, 0, 0, 0, 0.5, 0, -0.5, 0, 0, 0, -0.5, 0, 0, 0, 0.5, 0, 0, -0.5], T: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 1, 0, 5, 2, 1, 5, 3, 2, 5, 0, 3, 5] }
const G = (1 + Math.sqrt(5)) / 2
const TWENTY = { P: [-1, G, 0, 1, G, 0, -1, -G, 0, 1, -G, 0, 0, -1, G, 0, 1, G, 0, -1, -G, 0, 1, -G, G, 0, -1, G, 0, 1, -G, 0, -1, -G, 0, 1].map((v) => v / (2 * Math.hypot(1, G))), T: [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1] }

/** Una piedra partida: una bola a la que se le han quitado diez tajadas, más ancha que alta. */
function chip(): Grain {
  const P = [...TWENTY.P], T: number[] = [], mids = new Map<number, number>(), mid = (a: number, b: number): number => {
    const key = Math.min(a, b) * 64 + Math.max(a, b)
    let m = mids.get(key)
    if (m === undefined) { mids.set(key, (m = P.length / 3)); for (let c = 0; c < 3; c++) P.push(P[a * 3 + c] + P[b * 3 + c]) }
    return m
  }
  for (let i = 0; i < TWENTY.T.length; i += 3) { const [a, b, c] = TWENTY.T.slice(i, i + 3), x = mid(a, b), y = mid(b, c), z = mid(c, a); T.push(a, x, z, b, y, x, c, z, y, x, y, z) }
  const cuts = [[0.2, 0.1, 1, 0.62], [-0.15, 0.2, -1, 0.6], [1, 0.3, 0.2, 0.8], [-0.7, 0.9, 0.15, 0.78], [-0.8, -0.7, 0.3, 0.84], [0.5, -1, -0.1, 0.72], [0.7, 0.8, 0.7, 0.86], [-0.6, 0.1, 0.9, 0.8], [0.4, -0.7, 0.8, 0.82], [0.6, 0.2, -0.8, 0.8]].map(([x, y, z, far]) => ({ n: v3.norm([x, y, z]), far }))
  for (let i = 0; i < P.length; i += 3) {
    const d = v3.norm([P[i], P[i + 1], P[i + 2]])
    let r = 1
    for (const { n, far } of cuts) { const c = v3.dot(d, n); if (c > 0.05) r = Math.min(r, far / c) }
    P[i] = 0.55 * r * d[0]; P[i + 1] = 0.46 * r * d[1]; P[i + 2] = 0.42 * r * d[2]
  }
  return facets(P, T)
}

/** Un copo como caen: unos cuantos cristales de seis puntas enganchados, cada uno a su manera. */
function flake(): Grain {
  const P: number[] = [], T: number[] = []
  for (const [x, y, z, r, a, b] of [[0, 0, 0, 0.44, 0.3, 0.2], [0.09, 0.05, 0.06, 0.38, 1.5, 0.9], [-0.08, 0.07, -0.05, 0.36, 1.2, 2.4]]) {
    const n = v3.norm([Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)]), u = v3.norm(v3.cross(n, [0.3, 0.8, 0.52])), w = v3.cross(n, u), from = P.length / 3
    P.push(x, y, z)
    for (let k = 0; k < 12; k++) { const q = (k * Math.PI) / 6, l = k % 2 ? 0.34 * r : r; P.push(...[x, y, z].map((c, i) => c + l * (Math.cos(q) * u[i] + Math.sin(q) * w[i]))) }
    for (let k = 0; k < 12; k++) T.push(from, from + 1 + k, from + 1 + ((k + 1) % 12))
  }
  return smooth(P, T)
}

/** Una lámina a filas: `wide(s)`, media anchura a lo largo; `rise(s, x)`, lo que se levanta. `s` va de 0 (el rabo) a 1 (la punta), y `x` de −1 a 1. `round`: con más filas en los extremos, donde se cierra en redondo. */
function blade(rows: number, cols: number, wide: (s: number, side: number) => number, rise: (s: number, x: number) => number, round = false): { P: number[]; T: number[] } {
  const P: number[] = [], T: number[] = []
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { const s = round ? (1 - Math.cos((Math.PI * j) / rows)) / 2 : j / rows, x = (2 * i) / cols - 1; P.push(x * wide(s, Math.sign(x)), s - 0.5, rise(s, x)) }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const a = j * (cols + 1) + i, b = a + 1, c = b + cols + 1, d = a + cols + 1; if (i < cols / 2) T.push(a, b, c, a, c, d); else T.push(a, b, d, b, c, d) }
  return { P, T }
}
/** Una hoja seca: el nervio hundido, los lados levantados, la punta que se enrosca, el borde a dientes y el rabo. */
function leaf(): Grain {
  const rows = 14, edge = (s: number): number => 0.34 * Math.sin(Math.PI * Math.min(1, s) ** 0.82) ** 0.85 * (1 - 0.25 * s), lift = (s: number, x: number): number => 0.09 * Math.abs(x) ** 1.3 + 0.5 * (s - 0.42) ** 2 + 0.035 * Math.sin(9 * s + 2.4 * x) * Math.abs(x)
  const { P, T } = blade(rows, 6, (s, side) => (s <= 0 || s >= 1 ? 0.004 : edge(s) * (1 + 0.09 * (Math.round(s * rows) % 2 ? 1 : -1) * (side < 0 ? 1 : 0.8))), lift)
  // El rabo, una tira que sigue al nervio
  const from = P.length / 3, z = lift(0, 0)
  for (const [y, w, up] of [[-0.5, 0.013, 0], [-0.62, 0.01, 0.02], [-0.74, 0.012, 0.07]]) P.push(-w, y, z + up, w, y, z + up)
  T.push(from + 2, from + 3, from + 1, from + 2, from + 1, from, from + 4, from + 5, from + 3, from + 4, from + 3, from + 2)
  return smooth(P, T)
}
const petal = (): Grain => { const { P, T } = blade(9, 4, (s) => 0.012 + 0.74 * Math.sqrt(Math.max(0, s * (1 - s))) * (0.55 + 0.5 * s), (s, x) => 0.16 * x * x * (0.4 + s) * Math.min(1, 6 * (1 - s)) + 0.3 * (s - 0.5) ** 2 - 0.05 * Math.max(0, s - 0.85) * (1 - x * x), true); return smooth(P, T) }
/** Un trozo de papel quemado o una escama: seis picos desiguales, algo combada. */
function scrap(): Grain {
  const R = [0.5, 0.36, 0.47, 0.3, 0.49, 0.4], P = [0, 0, 0.05]
  R.forEach((r, i) => { const a = (i * Math.PI) / 3 + 0.3 * (i % 2); P.push(r * Math.cos(a), r * Math.sin(a), -0.09 * Math.cos(2 * a)) })
  return smooth(P, R.flatMap((_, i) => [0, 1 + i, 1 + ((i + 1) % 6)]))
}
const slip = (): Grain => { const { P, T } = blade(4, 1, () => 0.32, (s) => 0.35 * (s - 0.5) ** 2); return smooth(P, T) }

const made = new Map<string, Grain>()
const KINDS = {
  /** Una mota: ocho caras, y lisa. */
  mote: () => smooth(EIGHT.P, EIGHT.T),
  flake, chip, scrap, slip, leaf, petal,
} satisfies Record<string, () => Grain>
export type Kind = keyof typeof KINDS
export const isKind = (v: unknown): v is Kind => typeof v === "string" && Object.hasOwn(KINDS, v)
export function grainOf(kind: Kind): Grain {
  let g = made.get(kind)
  if (!g) made.set(kind, (g = KINDS[kind]()))
  return g
}
