// El perfil de un canto: por dónde va la superficie desde una cara hasta la otra. Se dibuja en un cuadro de 0 a 1: [0, 0] es donde empieza, en la
// primera cara; [1, 0], la arista que había; [1, 1], donde acaba, en la segunda. Así vale para cualquier ángulo: se estira hasta el suyo.

import { KultureError, suggest } from "../core/errors.ts"

/** Un nombre, cuánto se redondea (1 redondo, 0 recto, -1 hacia dentro) o los puntos del dibujo. */
export type Profile = string | number | readonly (readonly [number, number])[]
/** Cuánto pesan, en cada punto de en medio, el principio, la arista y el final. */
export type Weights = readonly (readonly [number, number, number])[]
export type Shape = {
  /** En cuántos tramos se parte. */
  readonly parts: number
  /** Los puntos de en medio, para un canto que gira `beta` radianes. */
  at(beta: number): Weights
  /** ¿Es igual empezando por el otro lado? */
  readonly even: boolean
  /** Lo que se redondea, si es solo eso: las esquinas se redondean igual. */
  readonly bulge?: number
}

/** Un arco de `beta` radianes que sale tangente a las dos caras. */
function arc(beta: number, n: number, bulge: number): [number, number, number][] {
  const out: [number, number, number][] = [], b = Math.min(beta, (170 * Math.PI) / 180)
  for (let j = 1; j < n; j++) {
    const t = j / n
    if (b < 1e-3) {
      out.push([1 - t, 0, t])
      continue
    }
    const d = (1 - Math.cos(t * b)) / (1 - Math.cos(b)), k = (Math.sin(t * b) - d * Math.sin(b)) / Math.tan(b / 2)
    if (bulge === 1) out.push([1 - k - d, k, d])
    else {
      // Lo que se aparta de la recta de punta a punta, más o menos, o hacia el otro lado
      const e = k * bulge, f = d + k / 2 - e / 2
      out.push([1 - e - f, e, f])
    }
  }
  return out
}

const quarter = (n: number, fn: (c: number, s: number) => [number, number]): [number, number][] => Array.from({ length: n + 1 }, (_, i) => fn(Math.cos((i * Math.PI) / (2 * n)), Math.sin((i * Math.PI) / (2 * n))))
/** Los que tienen nombre y no son solo un arco. `n`: los tramos que se piden. */
const DRAWN: Readonly<Record<string, (n: number) => [number, number][]>> = {
  // Una S: sale de la primera cara hacia fuera y entra en la segunda hacia dentro
  ogee: (n) => {
    const h = Math.max(2, Math.round(n / 2))
    return [...quarter(h, (c, s) => [s / 2, (1 - c) / 2]), ...quarter(h, (c, s) => [0.5 + (1 - c) / 2, 0.5 + s / 2]).slice(1)]
  },
  steps: (n) => Array.from({ length: 2 * n + 1 }, (_, i): [number, number] => [Math.ceil(i / 2) / n, Math.floor(i / 2) / n]),
  notch: () => [[0, 0], [0, 1], [1, 1]],
  // Un cordón entre dos rebajes
  bead: (n) => {
    const m = Math.max(4, n), out: [number, number][] = [[0, 0], [0, 0.2]]
    for (let i = 0; i <= m; i++) { const t = (i / m) * Math.PI, u = -Math.cos(t), v = Math.sin(t); out.push([0.5 + 0.3 * u + 0.42 * v, 0.5 + 0.3 * u - 0.42 * v]) }
    return [...out, [0.8, 1], [1, 1]]
  },
}
const ARCS: Readonly<Record<string, number>> = { round: 1, flat: 0, cove: -1 }
export const PROFILE_NAMES = [...Object.keys(ARCS), ...Object.keys(DRAWN)]
export const PROFILE_HELP = '"round" (redondo), "flat" (recto), "cove" (hacia dentro, de media caña), "ogee" (en S), "steps" (escalones, uno por tramo), "notch" (un rebaje a escuadra) o "bead" (un cordón); un número, cuánto se redondea (1 redondo, 0 recto, 1.5 más lleno, -1 media caña); o tu dibujo, [[0, 0], …, [1, 1]]: de la primera cara a la segunda, con [1, 0] en la arista que había'

/** Los tramos con los que se ve lo que es, si no se dice cuántos: con uno solo, una media caña sería un chaflán. `plain`: los de un canto corriente. */
export const partsFor = (p: Profile | undefined, plain: number): number => (p === undefined || p === "flat" || p === 0 ? plain : p === "steps" ? 2 : 6)

export function profileShape(p: Profile | undefined, segments: number): Shape {
  const n = Math.max(1, Math.min(64, Math.floor(segments))), bad = (message: string): never => { throw new KultureError("bad_params", message, { path: "profile", received: p, hint: `${PROFILE_HELP}.` }) }
  const bend = p === undefined ? 1 : typeof p === "number" ? p : typeof p === "string" ? ARCS[p] : undefined
  if (bend !== undefined) {
    if (!(bend >= -2 && bend <= 2)) bad("`profile`, como número, va de -2 a 2.")
    return { parts: n, at: (beta) => arc(beta, n, bend), even: true, bulge: bend }
  }
  if (typeof p === "string" && !DRAWN[p]) bad(`No hay ningún perfil "${p}".${suggest(p, PROFILE_NAMES)}`)
  let line = typeof p === "string" ? DRAWN[p](n) : [...(p as readonly (readonly [number, number])[])]
  if (!Array.isArray(p) && typeof p !== "string") bad("`profile` es un nombre, un número o una lista de puntos.")
  if (line.some((q) => !Array.isArray(q) || q.length !== 2 || !q.every((x) => typeof x === "number" && x >= -1 && x <= 2))) bad("Los puntos de `profile` son parejas de números entre -1 y 2.")
  // Las dos puntas las ponen las caras
  if (line.length && Math.hypot(...(line[0] as [number, number])) < 1e-9) line = line.slice(1)
  const last = line[line.length - 1]
  if (last && Math.hypot(last[0] - 1, last[1] - 1) < 1e-9) line = line.slice(0, -1)
  if (line.length > 63) bad("`profile` lleva 63 puntos como mucho.")
  const w = line.map(([x, y]): [number, number, number] => [1 - x, x - y, y]), even = line.every(([x, y], i) => { const [u, v] = line[line.length - 1 - i]; return Math.abs(x - (1 - v)) < 1e-9 && Math.abs(y - (1 - u)) < 1e-9 })
  return { parts: w.length + 1, at: () => w, even }
}
