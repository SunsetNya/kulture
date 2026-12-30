// Una cabeza a medida, con la malla ordenada como la de un personaje de cine: filas que siguen los párpados y los labios, el hueco del ojo y el de la
// boca por dentro, y cada gesto calculado sobre la forma (un párpado que se cierra resbala por el ojo; no se empuja la piel a bulto).
//
// La forma es arcilla (las mismas piezas de clay.create). Desde el centro de la cabeza sale un rayo por cada columna y cada fila, y donde toca la
// arcilla va el vértice. Las filas pasan por unas líneas guía: cejas, pliegue y bordes de los párpados, base de la nariz, labios, mandíbula. Donde el
// ojo o la boca se acaban, las filas de dentro se juntan en la comisura.
//
// Metros. El origen está entre los dos ojos, en el eje de la cabeza; el frente, −Y; su izquierda, +X.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"
import { type ClayDef, type ClayPart, normalizePart } from "../clay/sdf.ts"
import { memo } from "../core/memo.ts"
import { block } from "../core/shared.ts"
import { share } from "../side/pool.ts"
import { type ColumnsTask, cast as castIn, castColumns, dirOf, lumpAt } from "./rays.ts"
import { FACE } from "./face-sizes.ts"

export { FACE }

export type FaceSize = typeof FACE

const RAD = Math.PI / 180, clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x)
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)), hill = (d: number): number => (d >= 1 || d <= -1 ? 0 : (1 - d * d) ** 2), mix = (a: number, b: number, t: number): number => a + (b - a) * t
const mixed = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]

/** Una curva por unos puntos (x creciente) que no se pasa de ninguno. */
function through(pts: readonly (readonly [number, number])[]): (x: number) => number {
  const n = pts.length, h = pts.slice(1).map((p, i) => p[0] - pts[i][0]), d = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / Math.max(1e-12, h[i]))
  const m = pts.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i])))
  return (x) => {
    if (x <= pts[0][0]) return pts[0][1]
    if (x >= pts[n - 1][0]) return pts[n - 1][1]
    let i = 0
    while (x > pts[i + 1][0]) i++
    const t = (x - pts[i][0]) / h[i], t2 = t * t, t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * pts[i][1] + (t3 - 2 * t2 + t) * h[i] * m[i] + (3 * t2 - 2 * t3) * pts[i + 1][1] + (t3 - t2) * h[i] * m[i + 1]
  }
}

/** El volumen: cráneo, cara y cuello, en piezas de arcilla. `more`: las que añada quien la pide. */
export function headClay(f: FaceSize, more: readonly unknown[] = [], mold?: readonly (readonly number[])[]): ClayPart[] {
  const mm = (...p: number[]): number[] => p.map((x) => x * 0.001), E = (name: string, at: number[], radii: number[], blend: number, o: object = {}): object => ({ name, shape: "ellipsoid", at: mm(...at), radii: mm(...radii), blend: blend * 0.001, ...o })
  const C = (name: string, from: number[], to: number[], r: number, r2: number, blend: number, o: object = {}): object => ({ name, shape: "capsule", from: mm(...from), to: mm(...to), radius: r * 0.001, radius2: r2 * 0.001, blend: blend * 0.001, ...o })
  const d = -f.chinDrop, m = -f.mouthDrop, no = -f.noseDrop, k = f.lips, L = f.mouthWide / 21
  // Lo que cruza la cara de lado a lado o la recorre, en un miembro: una fila de bolas saldría a bultos
  const T = (name: string, rows: number[][], blend: number, o: object = {}): object => ({ name, shape: "limb", path: rows.map((q) => mm(q[0], q[1], q[2])), radius: mm(...rows.map((q) => q[3])), front: mm(...rows.map((q) => q[4] ?? q[3])), back: mm(...rows.map((q) => q[5] ?? q[4] ?? q[3])), blend: blend * 0.001, ...o })
  const both = (half: number[][]): number[][] => [...half.slice(1).toReversed().map(([x, ...q]) => [-x, ...q]), ...half], FRONT = [0, -1, 0]
  const lids = { name: "parpados", shape: "sphere", at: mm(f.ballX, f.ballY, f.ballZ), radius: (f.ball + 1.7) * 0.001, blend: 0.0055 }
  // Con molde, la piel pasa por lo medido, y solo se le añade lo que no se ve desde el centro
  if (mold) return [{ name: "cara", shape: "skin", at: [0, 0, -0.012], points: mold.map((q) => mm(...q)), blend: 0 }, C("cuello", [0, 24, -96], [0, 46, d - f.neckLong - 30], f.neck, f.neck + 3, 16), ...more, { ...lids, blend: f.lidBlend * 0.001 }].map((p, i) => normalizePart(p, `shape[${i}]`))
  const parts = [
    E("craneo", [0, 8, 41], [f.skull, 96, 80], 0), E("frente", [0, -34, 34], [f.skull - 14, 54, 50], 32), E("medio", [0, -25, -22], [f.skull - 14, 58, 48], 30),
    T("mandibula", [[f.jaw + 10, 10, -14, 11], [f.jaw + 5, 2, d + 48, 11], [f.jaw - 2, -16, d + 31, 11.5], [f.jaw * 0.6, -46, d + 19, 11], [f.chin, -f.chinOut + 9, d + 12.5, 9.5]], 24, { facing: FRONT }),
    E("mejilla", [f.cheek - 7, -56, -35], [f.full, f.full + 2.5, f.full + 3.5], 26), E("pomulo", [f.cheek, -56, -18], [18, 18, 12], 22, { rotate: [0, 14, 28] }),
    E("suelo", [0, -24, d + 33], [36, 46, 22], 28), E("hocico", [0, -60, m], [25, 28, 23.5], 22), E("menton", [0, -f.chinOut + 1.5, d + 11.5], [f.chin, 11.5, 11], 16),
    C("cuello", [0, 20, -46], [0, 36, d - f.neckLong - 30], f.neck + 1, f.neck + 4, 22),
    E("cuenca", [33, -101, 0.5], [22, 16, 12.5], 16, { mode: "subtract", rotate: [0, 0, 16] }),
    T("nariz", [[0, -80, 8, 5, 4.5], [0, -84.5, -2, 4.6, 4.4], [0, -(f.noseOut - 15), no * 0.62, 4.4, 4.6], [0, -(f.noseOut - 7.5), no + 1, 5.6, 6]], 13, { facing: FRONT }), E("punta", [0, -(f.noseOut - 6.6), no], [5.6, 6.4, 5.4], 6),
    E("ala", [f.noseWide - 3.8, -(f.noseOut - 14.5), no - 3.2], [3.6, 7, 4], 7, { rotate: [14, 0, 16] }), E("narina", [3.9, -(f.noseOut - 12), no - 8], [1.7, 3.8, 2.4], 1.5, { mode: "subtract", rotate: [22, 0, 22] }),
    T("labio.arriba", both([[0, -90.6 - 3 * k, m + 3.5 * k, 2.8 * k], [3.2, -90.7 - 3 * k, m + 3.9 * k, 3 * k], [9 * L, -89.7 - 2.7 * k, m + 3.2 * k, 2.8 * k], [15.5 * L, -86.6 - 2 * k, m + 1.9 * k, 2 * k], [20.5 * L, -84, m + 0.8, 1 * k]]), 5, { facing: FRONT, ends: 0.001 }),
    T("labio.abajo", both([[0, -89.4 - 3.2 * k, m - 4.2 * k, 3.8 * k], [8 * L, -88.6 - 3 * k, m - 3.9 * k, 3.6 * k], [15 * L, -86 - 2 * k, m - 2.3 * k, 2.4 * k], [19.8 * L, -84, m - 0.5, 1 * k]]), 5, { facing: FRONT, ends: 0.001 }),
    ...more, lids,
  ]
  return parts.map((p, i) => normalizePart(p, `shape[${i}]`))
}

/** Lo que cambia la forma de los párpados: cuánto se cierra cada uno (0, como están; 1, cerrado; negativo, más abierto) y cuánto se inclinan. */
export type Lids = { readonly up: readonly [number, number]; readonly low: readonly [number, number]; readonly slant?: readonly [number, number] }
const OPEN: Lids = { up: [0, 0], low: [0, 0] }
type Row = { readonly part: "skin" | "eye" | "mouth" | "neck"; /** Entre qué guías va (skin), o cuántos pasos lleva dentro. */ readonly seg: number; readonly t: number }

export type Head = {
  readonly mesh: PolyMesh
  /** Dónde queda cada vértice con unos párpados. */
  readonly posed: (lids: Lids) => Vec3[]
  /** Cada gesto de la piel: cuánto se mueve cada vértice, tres números por cada uno. */
  readonly gestures: { readonly [name: string]: Float64Array }
  /** El sitio de un punto de la cara, para lo que vaya pegado a ella; y ese punto con otras posiciones de la malla. */
  readonly pin: (p: Vec3) => Pin
  readonly at: (P: Placed, pin: Pin, lift?: number) => Vec3
  /** El borde del párpado de arriba (o de abajo) de un ojo: de 0, el lagrimal, a 1. Con lo que mira hacia fuera, hacia el borde y hacia la sien. */
  readonly rim: (P: Placed, side: 1 | -1, upper: boolean, u: number) => { at: Vec3; out: Vec3; down: Vec3; along: Vec3 }
  readonly ball: { readonly at: Vec3; readonly r: number }
  readonly mouth: { readonly at: Vec3; readonly half: number }
  /** El giro de la mandíbula de un punto, abierta del todo por `k`. */
  readonly jaw: (p: Vec3, k: number) => Vec3
  readonly touch: (x: number, z: number) => Vec3 | null
  /** De cada vértice, cuánto es labio (0..1): el borde se pierde en la piel en un milímetro y medio. */
  readonly lip: Float32Array
  /** Y cuánto es pliegue del párpado: medio milímetro a cada lado de la raya. */
  readonly crease: Float32Array
}
export type Pin = { readonly r: number; readonly c: number }
/** Dónde está cada vértice de la piel, con el gesto que sea. */
export type Placed = (v: number) => Vec3

export function makeHead(f: FaceSize, more: readonly unknown[] = [], detail = 1, mold?: readonly (readonly number[])[]): Head {
  const mm = 0.001, def: ClayDef = { parts: headClay(f, more, mold), blend: 0.02, resolution: 64, mirror: 0 }, lump = { def, key: JSON.stringify(def.parts) }, sdf = lumpAt(lump), C: Vec3 = [0, 0, -0.012]
  const B: Vec3 = [f.ballX * mm, f.ballY * mm, f.ballZ * mm], R = f.ball * mm
  const cast = (o: Vec3, d: Vec3, near?: number): Vec3 => castIn(sdf, o, d, near)
  const touch = (x: number, z: number): Vec3 | null => { let y = -0.2; for (let i = 0; i < 200; i++) { const d = sdf([x, y, z]); if (d < 1e-6) return [x, y, z]; y += Math.max(1e-5, d * 0.9); if (y > 0.05) return null } return [x, y, z] }
  const polar = (p: Vec3): [number, number] => { const x = p[0] - C[0], y = p[1] - C[1]; return [Math.atan2(x, -y), Math.atan2(p[2] - C[2], hypot2(x, y))] }

  // ---- los bordes de los ojos y de la boca, vistos de frente
  const xi = f.eyeIn * mm, xo = f.eyeOut * mm, zi = (-f.eyeTilt * 0.42 - f.eyeDrop) * mm, zo = (f.eyeTilt * 0.58 - f.eyeDrop) * mm
  const almond = (s: number, p: number, q: number): number => (s <= 0 || s >= 1 ? 0 : (s ** p * (1 - s) ** q) / ((p / (p + q)) ** p * (q / (p + q)) ** q))
  /** Altura del borde a `s` (de 0, el lagrimal, a 1) con los párpados así. */
  const rimZ = (s: number, upper: boolean, l: Lids, side: 0 | 1): number => {
    const base = mix(zi, zo, s), U = almond(s, 0.62, 0.8) * f.eyeUp * mm, D = -almond(s, 0.85, 0.62) * f.eyeDown * mm, shut = D + 0.16 * (U - D), lean = (l.slant?.[side] ?? 0) * (s - 0.5) * 0.004 * almond(s, 0.7, 0.7)
    const up = l.up[side], low = Math.max(l.low[side], Math.min(1, up))
    return base + (upper ? (up >= 0 ? mix(U, shut, up) : U * (1 - 0.32 * up)) + lean * (1 - Math.max(0, up)) : low >= 0 ? mix(D, shut, low) : D * (1 - 0.4 * low))
  }
  const eyeIn = touch(xi, zi)!, eyeOut = touch(xo, zo)!, aIn = polar(eyeIn)[0], aOut = polar(eyeOut)[0], xm = f.mouthWide * mm, zm = -f.mouthDrop * mm, corner = touch(xm, zm + 0.0006)!, aM = polar(corner)[0]

  // ---- columnas: las mismas a los dos lados, con una justo en cada comisura
  const n = (k: number): number => Math.max(3, Math.round(k * detail)), stops: [number, number][] = [[0, 0], ...([[aIn, n(26)], [aM, n(12)], [aOut, n(44)]] as [number, number][]).sort((p, q) => p[0] - q[0]), [1.3, n(30)], [Math.PI, n(46)]], half: number[] = [0]
  for (let i = 1; i < stops.length; i++) for (let j = 1; j <= stops[i][1]; j++) half.push(mix(stops[i - 1][0], stops[i][0], j / stops[i][1]))
  const H = half.length - 1, cols = [...half.slice(1, H).toReversed().map((a) => -a), ...half], N = cols.length, mid = H - 1, find = (a: number): number => half.reduce((b, x, i) => (Math.abs(x - a) < Math.abs(half[b] - a) ? i : b), 0), cIn = find(aIn), cOut = find(aOut), cM = find(aM)
  const inEye = (c: number): boolean => { const k = Math.abs(c - mid); return k > cIn && k < cOut }, inMouth = (c: number): boolean => Math.abs(c - mid) < cM

  // ---- guías: a cada columna, el ángulo por el que pasa cada una
  type Mark = { x?: number; z?: number; a?: number; e?: number }
  const solve = (a: number, z: (p: Vec3) => number): number => { let e = 0, p: Vec3 = [0, 0, 0]; for (let i = 0; i < 7; i++) { p = cast(C, dirOf(a, e)); const next = Math.atan2(z(p) - C[2], hypot2(p[0] - C[0], p[1] - C[1])); if (next === e) break; e = next } return e }
  const guide = (marks: Mark[]): ((a: number) => number) => {
    const pts = marks.map((m): [number, number] => { if (m.e !== undefined) return [m.a! * RAD, m.e * RAD]; if (m.a !== undefined) return [m.a * RAD, solve(m.a * RAD, () => m.z! * mm)]; const p = touch(m.x! * mm, m.z! * mm); return p ? polar(p) : [Math.PI / 2, 0] }), g = through(pts.sort((p, q) => p[0] - q[0]))
    return (a) => g(Math.abs(a))
  }
  const canthus = guide([{ x: 0, z: 2.6 }, { x: f.eyeIn - 5, z: 0.4 }, { x: f.eyeIn, z: zi / mm }]), temple = guide([{ x: f.eyeOut, z: zo / mm }, { x: f.eyeOut + 6, z: zo / mm + 0.6 }, { a: 75, z: 2 }, { a: 180, z: 2 }])
  /** El borde de un párpado en cada columna; fuera del ojo, la línea que une las comisuras. */
  const rims = (upper: boolean, l: Lids): number[] => cols.map((a, c) => {
    const k = Math.abs(c - mid), side = c > mid ? 0 : 1
    if (l !== OPEN && l.up[side] === 0 && l.low[side] === 0 && !l.slant?.[side]) return (upper ? up0 : low0)[c]
    if (k <= cIn) return canthus(a)
    if (k >= cOut) return temple(a)
    return solve(Math.abs(a), (p) => rimZ(clamp((p[0] - xi) / (xo - xi), 0, 1), upper, l, side))
  })
  const near = (c: number): number => { const k = Math.abs(c - mid); if (mold && k > cIn) return 1 - smooth((k - cOut + 0.16 * (cOut - cIn)) / (0.2 * (cOut - cIn))); return k <= cIn ? smooth((k - cIn * 0.72) / (cIn * 0.45)) : k >= cOut ? 1 - smooth((k - cOut + 4) / (0.3 * (cOut - cIn))) : 1 }, span = (c: number): number => { const k = Math.abs(c - mid); return k <= cIn ? smooth((k - cIn * 0.35) / (cIn * 0.65)) : k >= cOut ? 1 - smooth((k - cOut) / (0.9 * (cOut - cIn))) : 1 }
  const m = -f.mouthDrop, L = f.mouthWide / 21, V = f.lips ** 0.8, nb = -f.noseDrop - 8, up0 = rims(true, OPEN), low0 = rims(false, OPEN)
  const brow = guide([{ x: 0, z: 31 }, { x: 30, z: 33 }, { x: 54, z: 28 }, { a: 90, z: 22 }, { a: 180, z: 24 }]), base = guide([{ x: 0, z: nb }, { x: 12, z: nb + 0.5 }, { x: 34, z: nb + 6 }, { a: 80, z: nb + 14 }, { a: 180, z: nb + 14 }])
  const A = V * f.lipUp, Z = V * f.lipLow, lipUp = guide([...(mold ? [{ x: 0, z: m + 5.7 * A }, { x: 2.4, z: m + 5.95 * A }, { x: 5.6, z: m + 6.7 * A }, { x: 8, z: m + 6.5 * A }, { x: 12.5 * L, z: m + 5.1 * A }] : [{ x: 0, z: m + 5.5 * A }, { x: 3.4, z: m + 6.9 * A }, { x: 10 * L, z: m + 5.7 * A }]), { x: 17 * L, z: m + 2.8 * A }, { x: 21 * L, z: m + 1.5 }, { x: 27 * L, z: m + 4 }, { a: 80, z: m + 12 }, { a: 180, z: m + 12 }])
  const seam = guide([{ x: 0, z: m - 0.2 }, { x: 3, z: m + 0.1 }, { x: 9 * L, z: m + 0.5 }, { x: 16 * L, z: m + 0.2 }, { x: 21 * L, z: m + 0.6 }, { x: 28 * L, z: m + 0.6 }, { a: 80, z: m + 3 }, { a: 180, z: m + 3 }])
  const lipLow = guide([{ x: 0, z: m - 9.6 * Z }, { x: 8 * L, z: m - (mold ? 8.7 : 9) * Z }, { x: 15 * L, z: m - (mold ? 4.7 : 5.6) * Z }, { x: 21 * L, z: m - 0.5 }, { x: 28 * L, z: m - 3 }, { a: 80, z: m - 4 }, { a: 180, z: m - 3 }])
  const chin = guide([{ x: 0, z: -f.chinDrop + 16 }, { x: 14, z: -f.chinDrop + 17 }, { a: 45, e: -41 }, { a: 90, e: -46 }, { a: 180, e: -34 }]), under = guide([{ a: 0, e: -74 }, { a: 45, e: -67 }, { a: 90, e: -58 }, { a: 180, e: -42 }])
  /** Todas las guías de piel, de arriba abajo, con unos párpados: a cada columna, su ángulo. */
  const lines = (l: Lids): number[][] => {
    const U = l === OPEN ? up0 : rims(true, l), D = l === OPEN ? low0 : rims(false, l), all = (g: (a: number) => number): number[] => cols.map(g)
    // El pliegue va por encima del párpado abierto y casi no se mueve; la ojera, por debajo
    const crease = cols.map((_, c) => up0[c] + (f.crease / 75) * (0.45 + 0.55 * span(c)) + 0.12 * Math.max(0, U[c] - up0[c])), bag = cols.map((_, c) => low0[c] - 0.075 + 0.35 * Math.max(0, D[c] - low0[c]))
    return [cols.map(() => Math.PI / 2 - 0.012), all(brow), crease, U, D, bag, all(base), all(lipUp), all(seam), all(seam), all(lipLow), all(chin), all(under)]
  }
  // `skip`: entre las guías 3 y 4 va el hueco del ojo; entre la 8 y la 9, el de la boca
  const count: (number | null)[] = [50, 24, 16, null, 14, 34, 14, 14, null, 14, 22, 26], EYE = 12, MOUTH = 16, NECK = 40, rows: Row[] = []
  const pieces: { [name: string]: number } = {}
  count.forEach((k, seg) => { pieces[`g${seg}`] = rows.length; if (k === null) { const part = seg === 3 ? "eye" : "mouth", many = seg === 3 ? EYE : MOUTH; rows.push({ part: "skin", seg, t: 0 }); for (let i = 1; i <= many; i++) rows.push({ part, seg: i, t: i / (many + 1) }) } else for (let i = 0; i < n(k); i++) rows.push({ part: "skin", seg, t: i / n(k) }) })
  pieces.g12 = rows.length
  rows.push({ part: "skin", seg: 12, t: 0 })
  for (let i = 1; i <= n(NECK); i++) rows.push({ part: "neck", seg: i, t: i / n(NECK) })
  const M = rows.length, rowU = pieces.g3, rowD = pieces.g4, rowS = pieces.g8, rowT = pieces.g9, rowCrease = pieces.g2, zEnd = -(f.chinDrop + f.neckLong) * mm
  const S = [1, -1] as const

  /** La rejilla entera con unos párpados: M filas de N puntos. */
  const place = (l: Lids, from?: Vec3[][]): Vec3[][] => {
    const side = (c: number): boolean => { const s = c > mid ? 0 : 1; return Math.abs(c - mid) < cOut + n(30) && (l.up[s] !== 0 || l.low[s] !== 0 || (l.slant?.[s] ?? 0) !== 0) }
    // Con otros párpados solo cambia lo que hay entre la ceja y la mejilla, por ese lado
    const first = from ? pieces.g1 : 0, some = rows.slice(first, from ? pieces.g6 : M), which = Int32Array.from(cols.keys()).filter((c) => !from || side(c))
    const task: Omit<ColumnsTask, "out"> = { lump, C, which, cols: Float64Array.from(cols), guides: Float64Array.from(lines(l).flat()), kind: Uint8Array.from(some, (w) => (w.part === "skin" ? 0 : w.part === "neck" ? 1 : 2)), seg: Int32Array.from(some, (w) => w.seg), t: Float64Array.from(some, (w) => w.t), low: { z: zEnd, long: f.chinDrop + f.neckLong - 16, row: pieces.g12 - first } }, out = memo("rostro", task, () => {
      // Siempre compartida: lo escriben varios hilos
      const out = new Float64Array(block(which.length * some.length * 24))
      share("castColumns", castColumns, { ...task, out }, which.length)
      return out
    })
    const P = rows.map((w, r): Vec3[] => (from && (r < first || r >= first + some.length) ? [...from[r]] : cols.map((_, c) => (w.part === "eye" || w.part === "mouth" ? [0, 0, 0] : from ? from[r][c] : [0, 0, 0]))))
    which.forEach((c, i) => some.forEach((w, r) => { const o = (i * some.length + r) * 3; if (w.part === "skin" || w.part === "neck") P[first + r][c] = [out[o], out[o + 1], out[o + 2]] }))
    detailed(P, from); hollow(P)
    return P
  }
  /** Lo que la arcilla no dice: el pliegue del párpado, los labios que se meten hacia su raya y el surco bajo la nariz. */
  const detailed = (P: Vec3[][], from?: Vec3[][]): void => {
    for (let c = 0; c < N; c++) {
      if (from && P[rowCrease][c] === from[rowCrease][c]) continue
      const d = (r: number): Vec3 => dirOf(cols[c], polar(P[r][c])[1]), push = (r: number, k: number): void => { P[r][c] = v3.add(P[r][c], v3.scale(d(r), k)) }, z = P.map((q) => q[c][2]), e = near(c)
      const zc = z[rowCrease + 2]
      for (let r = pieces.g1; r < rowU; r++) push(r, -0.0011 * f.fold * e * Math.exp(-(((z[r] - zc) / 0.0007) ** 2)) + 0.0005 * f.fold * e * Math.exp(-(((z[r] - zc - 0.0022) / 0.0016) ** 2)))
      if (from) continue
      if (inMouth(c)) {
        if (mold) fleshy(c, z, push)
        const zs = z[rowS], edge = smooth((cM - Math.abs(c - mid)) / (0.22 * cM)), roll = 0.0021 * f.lips * (0.35 + 0.65 * edge)
        for (let r = pieces.g7; r <= rowS; r++) { const h = clamp(1 - (z[r] - zs) / roll, 0, 1); push(r, -roll * (1 - Math.sqrt(Math.max(0, 1 - h * h)))) }
        for (let r = rowT; r < pieces.g11; r++) { const h = clamp(1 - (zs - z[r]) / (roll * 1.15), 0, 1); push(r, -roll * (1 - Math.sqrt(Math.max(0, 1 - h * h)))) }
        P[rowT][c] = [...P[rowS][c]]
      } else P[rowT][c] = [...P[rowS][c]]
    }
  }
  /** Con molde, los labios: llenos entre su borde y la raya, con el borde marcado, y las dos columnas que suben de él a la nariz. */
  const fleshy = (c: number, z: number[], push: (r: number, k: number) => void): void => {
    const k = Math.abs(c - mid) / cM, full = smooth((1 - k) / 0.45), up = z[pieces.g7], low = z[pieces.g10], x = Math.abs(cols[c]) * 0.108, bump = (d: number, wide: number): number => Math.exp(-((d / wide) ** 2))
    for (let r = pieces.g6; r <= pieces.g11; r++) {
      let d = 0
      if (r >= pieces.g7 && r < rowS) d += 0.0009 * f.lips * full * Math.sin(Math.PI * ((r - pieces.g7) / (rowS - pieces.g7)) ** 0.8)
      if (r > rowT && r <= pieces.g10) d += 0.0013 * f.lips * full * Math.sin(Math.PI * ((r - rowT) / (pieces.g10 - rowT)) ** 0.85)
      if (r < rowS) d += full * (0.0004 * bump(z[r] - up, 0.0009) - 0.0006 * bump(z[r] - up - 0.0024, 0.0014))
      if (r > rowT) d += full * (0.00025 * bump(z[r] - low, 0.0009) - 0.0004 * bump(z[r] - low + 0.0022, 0.0016))
      if (r < pieces.g7) d += (0.00075 * bump(x - 0.0046, 0.0018) - 0.0008 * bump(x, 0.0026)) * smooth((r - pieces.g6) / (0.35 * (pieces.g7 - pieces.g6)))
      if (d) push(r, d)
    }
  }
  /** Los dos huecos: detrás de los párpados, alrededor del globo; y la boca por dentro. */
  const hollow = (P: Vec3[][]): void => {
    for (let c = 0; c < N; c++) {
      if (inEye(c)) {
        const O: Vec3 = [Math.sign(c - mid) * B[0], B[1], B[2]], from = v3.norm(v3.sub(P[rowU][c], O)), to = v3.norm(v3.sub(P[rowD][c], O)), rim = R * 1.006
        const put = (i: number, q: Vec3): void => void (P[rowU + i][c] = q), spot = (d: Vec3, r: number): Vec3 => v3.add(O, v3.scale(d, r))
        // El canto del párpado, redondeado, hasta tocar el globo; por detrás de él, y vuelta por abajo
        // El canto del de arriba mira hacia abajo: con el frente de una persona no se ve
        const low = v3.norm(mold ? [from[0], from[1], from[2] + 0.085] : from), ru = v3.dist(P[rowU][c], O), rd = v3.dist(P[rowD][c], O), inner = (a: number): number => Math.min(rim, a - 0.0004)
        put(1, spot(mold ? v3.norm(v3.lerp(from, low, 0.4)) : from, mix(ru, inner(ru), 0.45))); put(2, spot(low, inner(ru)))
        put(EYE - 1, spot(to, inner(rd))); put(EYE, spot(to, mix(rd, inner(rd), 0.45)))
        const x = clamp(from[0], -0.95, 0.95), h = Math.sqrt(1 - x * x), a0 = Math.atan2(from[2], -from[1]), a1 = Math.atan2(to[2], -to[1]) + 2 * Math.PI
        for (let i = 3; i <= EYE - 2; i++) { const u = (i - 2) / (EYE - 3), a = mix(a0, a1, u), g = R * mix(1.006, 1.07, smooth(Math.min(u, 1 - u) / 0.12)); put(i, spot([x, -h * Math.cos(a), h * Math.sin(a)], g)) }
      }
      if (inMouth(c)) {
        const s = P[rowS][c], u = Math.abs(c - mid) / cM, w = Math.sqrt(Math.max(0, 1 - u ** 3)), k = (x: number, y: number, z: number): Vec3 => [s[0] * (1 - x), s[1] + y * mm * (0.25 + 0.75 * w), s[2] + z * mm * w]
        const way: [number, number, number][] = [[0, 0.9, 0.05], [0.01, 2.4, 1.6], [0.02, 4.6, 6.5], [0.03, 8.5, 10.5], [0.1, 18, 13], [0.2, 32, 11], [0.3, 42, 4], [0.32, 44, -3], [0.3, 40, -9], [0.2, 30, -12], [0.12, 18, -13], [0.05, 9.5, -12.5], [0.03, 5.4, -9], [0.02, 3.4, -4.6], [0.01, 2.2, -1.6], [0, 0.9, -0.05]]
        way.forEach((q, i) => void (P[rowS + 1 + i][c] = k(...q)))
      }
    }
  }

  // ---- la malla
  const flat = (P: Vec3[][]): Vec3[] => { const out: Vec3[] = []; P.forEach((line, r) => line.forEach((p, c) => { if (id[r][c] === out.length) out.push(p) })); return [...out, top(P)] }
  const top = (P: Vec3[][]): Vec3 => cast(C, [0, 0, 1], P[0][0][2] - C[2])
  const id: number[][] = []
  let many = 0
  rows.forEach((w, r) => id.push(cols.map((_, c) => (w.part === "eye" && !inEye(c) ? -1 : w.part === "mouth" && !inMouth(c) ? -1 : r === rowD && !inEye(c) ? id[rowU][c] : r === rowT && !inMouth(c) ? id[rowS][c] : many++))))
  // Fuera del ojo y de la boca, las filas de dentro son la del borde
  for (let r = 0; r < M; r++) for (let c = 0; c < N; c++) if (id[r][c] < 0) id[r][c] = id[rows[r].part === "eye" ? rowU : rowS][c]
  const P0 = place(OPEN), b = new MeshBuilder()
  for (const p of flat(P0)) b.vertex(p)
  const face = (v: number[], region: string): void => { const u = v.filter((x, i) => x !== v[(i + 1) % v.length]); if (new Set(u).size > 2 && new Set(u).size === u.length) b.face(u, region) }
  const lipRow = (r: number): boolean => r >= pieces.g7 && r < pieces.g10
  for (let c = 0; c < N; c++) {
    const d = (c + 1) % N, k = Math.max(Math.abs(c - mid), Math.abs(d - mid))
    face([many, id[0][c], id[0][d]], "piel")
    for (let r = 0; r + 1 < M; r++) face([id[r][c], id[r + 1][c], id[r + 1][d], id[r][d]], rows[r].part === "eye" || r === rowU ? "ojo.hueco" : rows[r].part === "mouth" || r === rowS ? "boca" : lipRow(r) && k < cM ? "labios" : r >= rowCrease && r < rowU && inEye(c) ? "parpado" : rows[r].part === "neck" ? "cuello" : "piel")
  }
  // El cuello se cierra por abajo
  b.face(cols.map((_, c) => id[M - 1][c]), "corte")
  let mesh = b.build()
  if (mesh.volume() < 0) mesh = mesh.flipped()
  const rowAt = new Int32Array(many + 1), colAt = new Int32Array(many + 1)
  id.forEach((line, r) => line.forEach((v, c) => { if (!rowAt[v] || rows[r].part === "skin") (rowAt[v] = r), (colAt[v] = c) }))
  rowAt[many] = 0

  // ---- los gestos
  const back = (p: Vec3): number => 1 - smooth((p[1] + 0.045) / 0.05), hinge: Vec3 = [0, 0.004, -0.02], GAPE = 15 * RAD
  const jaw = (p: Vec3, k: number): Vec3 => { const t = GAPE * k, y = p[1] - hinge[1], z = p[2] - hinge[2], co = Math.cos(t), si = Math.sin(t); return [0, co * y - si * z - y, si * y + co * z - z] }
  // Cuánto va cada punto con la mandíbula. Se decide por filas, no por sitio: los labios se tocan, y uno baja y el otro no
  const hang: number[][] = rows.map((w, r) => cols.map((a, c) => {
    const k = Math.abs(c - mid) / cM, x = Math.abs(a), low = r >= rowT || (w.part === "mouth" && w.seg > MOUTH / 2)
    if (low) {
      const d = w.part === "mouth" ? 0 : clamp((r - rowT) / (pieces.g11 - rowT), 0, 1), lip = k < 1 ? 0.42 + 0.58 * Math.sqrt(1 - k ** 3) : 0.42, side = 1 - smooth((x - mix(aM, 0.95, d)) / mix(0.75, 0.6, d)), body = mix(lip, 1, smooth(d / 0.55)) * side
      return w.part === "neck" ? side * (1 - smooth(w.t / 0.5)) : r >= pieces.g12 - n(26) ? side : body
    }
    if (r < pieces.g5 || w.part === "eye") return 0
    const d = w.part === "mouth" ? 0 : clamp((rowS - r) / (rowS - pieces.g5), 0, 1)
    return 0.42 * Math.min(1, k) ** 4 * (1 - smooth(d / 0.8)) * (1 - smooth((x - aM) / 0.75))
  }))
  const blur = (F: number[][], times: number): void => { for (let t = 0; t < times; t++) { const A = F.map((l) => [...l]); for (let r = pieces.g5 + 1; r < M - 1; r++) for (let c = 0; c < N; c++) { if (rows[r].part === "mouth" || r === rowS || r === rowT) { if (Math.abs(c - mid) < cM) continue } const up = r === rowT + 1 && Math.abs(c - mid) >= cM ? rowS - 1 : r - 1, dn = r === rowS ? rowT + 1 : r + 1; if (rows[Math.min(M - 1, dn)].part === "mouth" || rows[up].part === "mouth") continue; F[r][c] = 0.4 * A[r][c] + 0.15 * (A[up][c] + A[dn][c] + A[r][(c + 1) % N] + A[r][(c + N - 1) % N]) } } }
  blur(hang, 46)
  const mz = P0[rowS][mid][2], W = 2 * xm, lowOf = (v: number): number => { const r = rowAt[v]; return r > rowT || (rows[r].part === "mouth" && rows[r].seg > MOUTH / 2) || (r === rowT && inMouth(colAt[v])) ? 1 : 0 }
  const lips = (p: Vec3, tall: number, wide = 1.15): number => hill(hypot2(p[0] / (xm * wide), (p[2] - mz) / (W * tall))) * back(p), field: { [name: string]: (p: Vec3, v: number) => Vec3 } = {
    abre: (p, v) => { const k = hang[rowAt[v]][colAt[v]], d = jaw(p, k), u = lips(p, 0.35, 0.95) * (1 - lowOf(v)); return [d[0] - 0.1 * p[0] * lips(p, 0.6) * k, d[1], d[2] + 0.02 * W * u] },
    ancha: (p) => { const x = p[0] / xm, k = Math.min(1, Math.abs(x)) ** 1.3 * hill(hypot2(Math.max(0, Math.abs(x) - 1) / 1.1, (p[2] - mz) / (0.75 * W))) * back(p); return [Math.sign(x) * 0.13 * W * k, 0.06 * W * k, 0.008 * W * k] },
    redonda: (p, v) => { const k = lips(p, 0.62, 1.7), q = lips(p, 0.5, 1.05); return [-0.42 * p[0] * k, -0.13 * W * q, 0.022 * W * q * (lowOf(v) ? -1 : 1)] },
    cierra: (p, v) => { const k = lips(p, 0.16, 1.05); return [0, 0.03 * W * k, (lowOf(v) ? 0.03 : -0.025) * W * k] },
    muerde: (p, v) => { const k = lips(p, 0.26, 0.9) * lowOf(v); return [0, 0.08 * W * k, 0.07 * W * k] },
    muestra: (p, v) => { const k = lips(p, 0.42, 1.05) * (1 - lowOf(v)); return [0, 0.015 * W * k, 0.13 * W * k] },
    baja: (p, v) => { const k = lips(p, 0.42, 1.0) * lowOf(v); return [0, 0.01 * W * k, -0.11 * W * k] },
    morros: (p, v) => { const k = lips(p, 0.45, 1.3), q = lips(p, 0.3, 0.8); return [-0.22 * p[0] * k, -0.08 * W * q, (lowOf(v) ? 0.03 : 0.01) * W * q] },
    infla: (p) => { let k = 0; for (const s of S) k += hill(hypot2((p[0] - s * 0.037) / 0.026, (p[2] + 0.052) / 0.026)) * back(p); return [Math.sign(p[0]) * 0.0045 * k, -0.0035 * k, 0] },
  }
  const lash = rimZ(0.5, false, OPEN, 0) + 0.001
  const hump = (p: Vec3, c: Vec3, rx: number, rz: number): number => hill(hypot2((p[0] - c[0]) / rx, (p[2] - c[2]) / rz)) * back(p)
  for (const s of S) {
    const tag = s > 0 ? ".l" : ".r", K: Vec3 = [s * xm, corner[1], zm], apple: Vec3 = [s * 0.036, 0, -0.031], E: Vec3 = [s * B[0], B[1], B[2]], own = (p: Vec3): number => smooth(0.5 + (s * p[0]) / 0.004)
    // La sonrisa tira de la comisura hacia el pómulo, la mejilla se junta y sube, y entre las dos se marca el pliegue
    field[`sonrisa${tag}`] = (p) => { const k = hump(p, K, 0.95 * xm, 0.026) * smooth(0.5 + (s * p[0]) / (0.9 * xm)), a = hump(p, apple, 0.022, 0.019), g = hump(p, [s * (xm + 0.0085), 0, zm + 0.0125], 0.006, 0.015); return [s * (0.0056 * k + 0.0008 * a), 0.0024 * k - 0.0030 * a + 0.0008 * g, 0.0054 * k + 0.0028 * a] }
    field[`triste${tag}`] = (p) => { const k = hump(p, K, 0.9 * xm, 0.023) * smooth(0.5 + (s * p[0]) / (0.9 * xm)); return [s * 0.0008 * k, 0.0006 * k, -0.0055 * k] }
    field[`desden${tag}`] = (p, v) => { const k = hump(p, [s * 0.012, 0, zm + 0.004], 0.014, 0.02) * (1 - lowOf(v)), q = hump(p, [s * f.noseWide * mm, 0, -(f.noseDrop + 4) * mm], 0.01, 0.012); return [s * 0.0008 * q, 0, 0.0042 * k + 0.0022 * q] }
    const over = (p: Vec3, v: number): { k: number; x: number } => { const x = (s * p[0] - 0.031) / 0.03, r = rowAt[v], c = colAt[v], free = r >= rowU ? 0 : r >= rowCrease ? 0.3 * (rowU - r) / (rowU - rowCrease) : 0.3 + 0.7 * smooth((rowCrease - r) / n(16)); return { x, k: hill(hypot2(x / 1.35, (p[2] - 0.024) / 0.026)) * back(p) * own(p) * mix(smooth((p[2] - 0.006) / 0.012), free, span(c)) } }
    field[`cejas${tag}`] = (p, v) => { const { k } = over(p, v); return [0, -0.0006 * k, 0.0088 * k] }
    field[`ceno${tag}`] = (p, v) => { const { k, x } = over(p, v), i = smooth(0.75 - 0.6 * (x + 0.35)); return [-s * 0.0050 * k * i, -0.0014 * k * i, -0.0068 * k * (0.3 + 0.7 * i)] }
    field[`pena${tag}`] = (p, v) => { const { k, x } = over(p, v), i = smooth(0.8 - 0.75 * (x + 0.5)); return [-s * 0.0018 * k * i, 0, k * (0.0095 * i - 0.0035 * (1 - i))] }
    // Entornar: la mejilla empuja el párpado de abajo
    field[`entorna${tag}`] = (p) => { const k = hump(p, [E[0], 0, -0.013], 0.024, 0.0105) * (p[2] < lash ? 1 : 0); return [0, -0.0010 * k, 0.0014 * k] }
  }
  const neutral = flat(P0), gestures: { [name: string]: Float64Array } = {}
  for (const [name, g] of Object.entries(field)) {
    const by = (gestures[name] = new Float64Array(neutral.length * 3))
    for (let v = 0; v < neutral.length; v++) if (rows[rowAt[v]].part !== "eye") by.set(g(neutral[v], v), v * 3)
  }

  // ---- lo que va pegado
  const angles = P0.map((line, r) => (rows[r].part === "skin" ? line.map((p) => polar(p)[1]) : [])), skinRows = rows.flatMap((w, r) => (w.part === "skin" && r !== rowD && r !== rowT ? [r] : []))
  const pin = (p: Vec3): Pin => {
    const [a, e] = polar(p), x = clamp(a, cols[0], cols[N - 1])
    let c = 0
    while (c + 2 < N && cols[c + 1] < x) c++
    const u = clamp((x - cols[c]) / (cols[c + 1] - cols[c]), 0, 1), at = (r: number): number => mix(angles[r][c], angles[r][c + 1], u)
    let i = 0
    while (i + 2 < skinRows.length && at(skinRows[i + 1]) > e) i++
    const r0 = skinRows[i], r1 = skinRows[i + 1], t = clamp((at(r0) - e) / Math.max(1e-9, at(r0) - at(r1)), 0, 1)
    return { r: r0 + (r1 === r0 + 1 ? t : t < 0.5 ? 0 : r1 - r0), c: c + u }
  }
  const grab = (P: Placed, r: number, c: number): Vec3 => P(id[clamp(r, 0, M - 1)][((c % N) + N) % N])
  const spotAt = (P: Placed, q: Pin): Vec3 => { const r = Math.floor(q.r), c = Math.floor(q.c), u = q.r - r, w = q.c - c; return mixed(mixed(grab(P, r, c), grab(P, r, c + 1), w), mixed(grab(P, r + 1, c), grab(P, r + 1, c + 1), w), u) }
  const at = (P: Placed, q: Pin, lift = 0): Vec3 => {
    const p = spotAt(P, q)
    if (!lift) return p
    const x = v3.sub(spotAt(P, { r: q.r, c: q.c + 0.6 }), spotAt(P, { r: q.r, c: q.c - 0.6 })), y = v3.sub(spotAt(P, { r: Math.min(M - 1.01, q.r + 0.6), c: q.c }), spotAt(P, { r: Math.max(0, q.r - 0.6), c: q.c })), k = v3.norm(v3.cross(y, x))
    return v3.add(p, v3.scale(v3.dot(k, v3.sub(p, C)) < 0 ? v3.scale(k, -1) : k, lift))
  }
  const rim = (P: Placed, side: 1 | -1, upper: boolean, u: number): { at: Vec3; out: Vec3; down: Vec3; along: Vec3 } => {
    const c = mid + side * mix(cIn, cOut, clamp(u, 0, 1)), r = upper ? rowU : rowD, p = spotAt(P, { r, c }), O: Vec3 = [side * B[0], B[1], B[2]], out = v3.norm(v3.sub(p, O)), prev = spotAt(P, { r, c: c - side * 0.7 }), next = spotAt(P, { r, c: c + side * 0.7 }), along = v3.norm(v3.sub(next, prev)), raw = v3.cross(along, out), down = v3.norm(raw[2] > 0 === upper ? v3.scale(raw, -1) : raw)
    return { at: p, out, down, along }
  }
  const lip = new Float32Array(many + 1)
  rows.forEach((w, r) => cols.forEach((_, c) => {
    if (w.part !== "skin" || r < pieces.g6 || r > pieces.g11) return
    const z = P0[r][c][2], out = r <= rowS ? z - P0[pieces.g7][c][2] : P0[pieces.g10][c][2] - z, side = (Math.abs(c - mid) / cM - 0.94) * xm
    lip[id[r][c]] = smooth(0.62 - Math.max(out, side) / 0.0016)
  }))
  const crease = new Float32Array(many + 1)
  for (let r = pieces.g1; r < rowU; r++) for (let c = 0; c < N; c++) crease[id[r][c]] = near(c) * Math.exp(-(((P0[r][c][2] - P0[rowCrease + 2][c][2]) / 0.0006) ** 2))
  return { mesh, lip, crease, posed: (l) => flat(place(l, P0)), gestures, pin, at, rim, ball: { at: B, r: R }, mouth: { at: P0[rowS][mid], half: xm }, jaw, touch }
}
