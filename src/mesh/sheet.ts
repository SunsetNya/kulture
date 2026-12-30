// Paños: una lámina que pasa por una red de puntos, se apoya en un cuerpo sin meterse en él y sale con grosor, ribetes, pespuntes y pliegues.
// Primero se calcula la red fina y después se vuelve a repartir, para que el canto de cada ribete caiga justo en una línea de la malla.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

export type Row = { readonly points: readonly Vec3[]; /** Con esquinas en sus puntos, en vez de curva. */ readonly sharp: boolean }
export type Edge = "top" | "bottom" | "left" | "right"
export type Trim = { readonly edges: readonly Edge[]; readonly width: number; readonly height: number; readonly material: number; readonly region: string }
export type Stitch = { readonly edges: readonly Edge[]; readonly inset: number; readonly line?: readonly (readonly [number, number])[]; readonly long: number; readonly gap: number; readonly radius: number; readonly material: number }
/** Un pliegue: una loma (o, negativa, un surco) de un punto a otro del paño, en partes de su ancho y de su alto. */
export type Fold = { readonly from: readonly [number, number]; readonly to: readonly [number, number]; readonly depth: number; readonly width: number }
export type Touched = { point: Vec3; normal: Vec3 }
export type Sheet = {
  readonly rows: readonly Row[]
  /** Las filas dan la vuelta: un cuello, un puño, un fajín. */
  readonly closed: boolean
  readonly detail: number; readonly thickness: number
  /** Lo más cercano a cada punto (tres números seguidos) de aquello en lo que se apoya. */
  readonly on: ((points: Float64Array, reach: number) => (Touched | null)[]) | null
  /** Lo que hay que subir desde cada punto, hacia donde mira ahí el paño, para quedar por encima de todo lo que tiene delante. */
  readonly cover: ((points: Float64Array, up: Float64Array) => Float64Array) | null
  /** Lo mínimo que se separa de lo que tiene debajo, y cuánto se le pega (0, cuelga; 1, ceñido). */
  readonly lift: number; readonly cling: number
  readonly folds: readonly Fold[]
  readonly crumple: { readonly size: number; readonly depth: number; readonly seed: number; readonly stretch: number; readonly angle: number } | null
  readonly trims: readonly Trim[]; readonly stitches: readonly Stitch[]
  readonly material: number; readonly lining: number
}

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], clamp = (x: number, a = 0, b = 1): number => (x < a ? a : x > b ? b : x)

/** Una línea por unos puntos (curva o con esquinas), en `n` tramos iguales; las esquinas caen siempre en un punto. */
export function evenLine(pts: readonly Vec3[], n: number, o: { closed?: boolean; sharp?: boolean; /** Tramos de cada lado, de punto a punto. */ share?: readonly number[] } = {}): Vec3[] {
  const q = o.closed ? [...pts, pts[0]] : [...pts], m = q.length
  if (m === 1) return Array.from({ length: n + 1 }, () => q[0])
  const at = (i: number): Vec3 => (i < 0 ? (o.closed ? q[m - 2] : v3.sub(v3.scale(q[0], 2), q[1])) : i >= m ? (o.closed ? q[1] : v3.sub(v3.scale(q[m - 1], 2), q[m - 2])) : q[i]), gap = (a: Vec3, b: Vec3): number => Math.max(1e-6, Math.sqrt(v3.dist(a, b)))
  const spans: Vec3[][] = []
  for (let i = 0; i + 1 < m; i++) {
    if (o.sharp) { spans.push([q[i], q[i + 1]]); continue }
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)], t1 = gap(p0, p1), t2 = t1 + gap(p1, p2), t3 = t2 + gap(p2, p3), span: Vec3[] = []
    for (let k = 0; k <= 16; k++) {
      const t = t1 + ((t2 - t1) * k) / 16, w = (a: Vec3, b: Vec3, u: number, v: number): Vec3 => mix(a, b, (t - u) / (v - u)), a = w(p0, p1, 0, t1), b = w(p1, p2, t1, t2), c = w(p2, p3, t2, t3)
      span.push(w(w(a, b, 0, t2), w(b, c, t1, t3), t1, t2))
    }
    spans.push(span)
  }
  const walk = (line: readonly Vec3[], k: number): Vec3[] => {
    const long = [0], out: Vec3[] = []
    for (let i = 1; i < line.length; i++) long.push(long[i - 1] + v3.dist(line[i], line[i - 1]))
    for (let j = 0, i = 0; j <= k; j++) { const d = (long[long.length - 1] * j) / k; while (i + 2 < line.length && long[i + 1] < d) i++; out.push(mix(line[i], line[i + 1], clamp((d - long[i]) / Math.max(1e-12, long[i + 1] - long[i])))) }
    return out
  }
  if (o.share) return spans.flatMap((s, i) => { const w = walk(s, o.share![i]); return i ? w.slice(1) : w })
  if (!o.sharp || spans.length > n) return walk(spans.flatMap((s, i) => (i ? s.slice(1) : s)), n)
  // Con esquinas: a cada lado le tocan tramos según lo que mide, uno como poco
  const longs = spans.map((s) => v3.dist(s[0], s[1])), all = longs.reduce((a, b) => a + b, 0) || 1, share = longs.map((l) => Math.max(1, Math.round((n * l) / all)))
  for (let extra = share.reduce((a, b) => a + b, 0) - n; extra !== 0; extra -= Math.sign(extra)) { const step = Math.sign(extra); let best = -1; for (let i = 0; i < share.length; i++) if ((step < 0 || share[i] > 1) && (best < 0 || step * (share[i] / longs[i] - share[best] / longs[best]) > 0)) best = i; share[best] -= step }
  return spans.flatMap((s, i) => { const w = walk(s, share[i]); return i ? w.slice(1) : w })
}
/** Unos puntos, con sus números seguidos. */
const inRow = (l: readonly Vec3[]): Float64Array => { const out = new Float64Array(l.length * 3); for (let k = 0; k < l.length; k++) (out[k * 3] = l[k][0]), (out[k * 3 + 1] = l[k][1]), (out[k * 3 + 2] = l[k][2]); return out }
const lengthOf = (l: readonly Vec3[], closed = false): number => l.reduce((s, p, i) => (i ? s + v3.dist(p, l[i - 1]) : s), 0) + (closed ? v3.dist(l[l.length - 1], l[0]) : 0)

const chance = (x: number, y: number, s: number): number => { const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return n - Math.floor(n) }
const noise = (x: number, y: number, s: number): number => { const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * f * (f * (f * 6 - 15) + 10), v = g * g * g * (g * (g * 6 - 15) + 10), a = chance(i, j, s), b = chance(i + 1, j, s), c = chance(i, j + 1, s), d = chance(i + 1, j + 1, s); return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v }

export function sheetMesh(s: Sheet): PolyMesh {
  const { closed } = s, wide = Math.max(...s.rows.map((r) => lengthOf(evenLine(r.points, 64, { closed, sharp: r.sharp })))), even = s.rows[0].points.length > 2 && s.rows.every((r) => r.points.length === s.rows[0].points.length)
  // Con los mismos puntos en todas las filas, cada columna va de punto a punto: así una esquina de abajo cae debajo de la de arriba
  const share = even ? Array.from({ length: s.rows[0].points.length - (closed ? 0 : 1) }, (_, k, m = s.rows[0].points.length) => Math.max(1, Math.round(Math.max(...s.rows.map((r) => v3.dist(r.points[k], r.points[(k + 1) % m]))) / s.detail))) : undefined
  const NU = share ? share.reduce((a, b) => a + b, 0) : Math.max(closed ? 8 : 2, Math.round(wide / s.detail))
  const rows = s.rows.map((r) => evenLine(r.points, NU, { closed, sharp: r.sharp, share })), cols0 = Array.from({ length: NU + 1 }, (_, i) => rows.map((r) => r[i]))
  const tall = Math.max(...cols0.map((c) => lengthOf(c))), NV = Math.max(2, Math.round(tall / s.detail))
  if (NU * NV > 1_500_000) throw new KultureError("too_heavy", `Ese paño tendría ${NU} × ${NV} cuadros.`, { path: "detail", hint: "Sube `detail`: es el lado de cada cuadro, en metros." })
  // La red: P[j][i], con j de arriba abajo (la primera fila es la de arriba)
  const W = NU + 1, cols = cols0.map((c) => evenLine(c, NV)), P: Vec3[] = []
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) P.push(cols[i][j])
  const left = (i: number): number => (closed ? (i + NU - 1) % NU : Math.max(0, i - 1)), right = (i: number): number => (closed ? (i % NU) + 1 : Math.min(NU, i + 1)), id = (i: number, j: number): number => j * W + i
  const normals = (): Vec3[] => { const N: Vec3[] = []; for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) { const u = v3.sub(P[id(right(i), j)], P[id(left(i), j)]), v = v3.sub(P[id(i, Math.min(NV, j + 1))], P[id(i, Math.max(0, j - 1))]), n = v3.cross(v, u); N.push(v3.len(n) > 1e-14 ? v3.norm(n) : [0, 0, 0]) }
    for (let k = 0; k < N.length; k++) if (!N[k][0] && !N[k][1] && !N[k][2]) { const i = k % W, j = (k - i) / W; N[k] = N[id(i, Math.min(NV, j + 1))] ?? N[id(i, Math.max(0, j - 1))]; if (v3.len(N[k]) < 0.5) N[k] = N[id(right(i), j)] }
    return N }
  const spread = (f: Float64Array, times: number): Float64Array => { let a = f; for (let t = 0; t < times; t++) { const b = new Float64Array(a.length); for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) b[id(i, j)] = (2 * a[id(i, j)] + a[id(left(i), j)] + a[id(right(i), j)] + a[id(i, Math.max(0, j - 1))] + a[id(i, Math.min(NV, j + 1))]) / 6; a = b } return a }
  // Apoyarlo: lo que se mete sale, y arrastra a lo de alrededor para que no quede un bulto
  const settle = (lift: number, cling: number, passes: number): void => {
    if (!s.on) return
    // Lo que cuelga solo mira lo que tiene más cerca que `lift` (con un pelo de margen); lo que se ciñe, esté donde esté
    const reach = cling ? Infinity : lift * 1.001 + 1e-6
    for (let t = 0; t < passes; t++) {
      const push: Float64Array = new Float64Array(P.length), way: Vec3[] = [], N = normals(), at = inRow(P), touched = s.on(at, reach), covered = cling ? null : s.cover?.(at, inRow(N))
      for (let k = 0; k < P.length; k++) {
        const near = touched[k]
        if (cling) {
          way.push(near?.normal ?? [0, 0, 0])
          if (near) { const d = v3.sub(P[k], near.point), far = v3.len(d) * (v3.dot(d, near.normal) < 0 ? -1 : 1); push[k] = far < lift ? lift - far : (lift - far) * cling }
          continue
        }
        // Lo que cuelga sale siempre hacia donde mira el paño: por encima de todo lo que lo tape, y a su distancia de lo que tenga justo debajo
        way.push(N[k])
        const over = covered?.[k] ?? 0, face = near ? v3.dot(N[k], near.normal) : 0, far = near ? v3.dist(P[k], near.point) : Infinity
        push[k] = over > 0 ? over + lift : face > 0.2 && far < lift ? (lift - far) / Math.max(0.5, face) : 0
      }
      // Ceñido, cada punto va a su piel y ya
      if (cling === 1) { for (let k = 0; k < P.length; k++) P[k] = v3.add(P[k], v3.scale(way[k], push[k])); continue }
      let soft = push
      for (let q = Math.max(2, Math.round(0.02 / s.detail)); q > 0; q--) { const b = spread(soft, 1); for (let k = 0; k < b.length; k++) b[k] = Math.max(b[k], push[k]); soft = b }
      for (let k = 0; k < P.length; k++) P[k] = v3.add(P[k], v3.scale(way[k], cling && push[k] < 0 && soft[k] <= 0 ? push[k] : soft[k]))
    }
  }
  settle(s.lift, s.cling, 3)
  if (s.folds.length || s.crumple) {
    const N = normals()
    for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
      const x = (i / NU) * wide, y = (j / NV) * tall
      let up = 0
      for (const f of s.folds) for (const turn of closed ? [-1, 0, 1] : [0]) {
        const ax = (f.from[0] + turn) * wide, ay = f.from[1] * tall, bx = (f.to[0] + turn) * wide - ax, by = f.to[1] * tall - ay, l2 = bx * bx + by * by || 1e-12, t = clamp(((x - ax) * bx + (y - ay) * by) / l2), dx = x - ax - t * bx, dy = y - ay - t * by, r = (dx * dx + dy * dy) / (f.width * f.width)
        if (r < 9) up += f.depth * Math.exp(-2.2 * r) * (0.35 + 0.65 * Math.sin(Math.PI * clamp(t, 0.02, 0.98)))
      }
      if (s.crumple) {
        const c = s.crumple, a = (c.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a), k = closed ? Math.max(1, Math.round((wide / c.size) * Math.abs(ca))) / wide : 1 / c.size
        const u = (x * ca + y * sa) * (closed && Math.abs(ca) > 0.5 ? k : 1 / c.size) / (Math.abs(ca) > 0.5 ? c.stretch : 1), v = (y * ca - x * sa) / c.size, ridge = (q: number): number => 1 - Math.abs(2 * q - 1)
        up += c.depth * (ridge(noise(u, v * 1.0, c.seed)) ** 1.6 + 0.45 * ridge(noise(u * 2.1 + 5, v * 2.1, c.seed + 7)) ** 1.5 - 0.6)
      }
      if (up) P[id(i, j)] = v3.add(P[id(i, j)], v3.scale(N[id(i, j)], up))
    }
    if (closed) for (let j = 0; j <= NV; j++) P[id(NU, j)] = P[id(0, j)]
    settle(s.lift * 0.6, 0, 2)
  }
  const N = normals(), sample = (F: readonly Vec3[], u: number, v: number): Vec3 => { const x = clamp(u) * NU, y = clamp(v) * NV, i = Math.min(NU - 1, Math.floor(x)), j = Math.min(NV - 1, Math.floor(y)), f = x - i, g = y - j; return mix(mix(F[id(i, j)], F[id(i + 1, j)], f), mix(F[id(i, j + 1)], F[id(i + 1, j + 1)], f), g) }
  // Dónde caen las líneas de la malla que sale: junto a cada orilla con ribete, las de su canto
  const trimOf = (e: Edge): Trim | undefined => s.trims.find((t) => t.edges.includes(e)), EPS = 1e-9
  /** Distancias a la orilla, en metros, de las líneas del ribete y lo que levanta cada una (de 0 a 1). */
  const bands = (t: Trim | undefined): [number, number][] => { if (!t) return [[0, 0]]; const e = Math.min(t.height, t.width / 4); return [[0, 0.55], [e * 0.6, 0.92], [e * 1.5, 1], ...Array.from({ length: Math.max(0, Math.round(t.width / s.detail) - 1) }, (_, k, a = Math.max(1, Math.round(t.width / s.detail) - 1)): [number, number] => [e * 1.5 + ((t.width - e * 3) * (k + 1)) / (a + 1), 1]), [t.width - e * 1.5, 1], [t.width - e * 0.6, 0.9], [t.width, 0.45], [t.width + e * 0.12, 0]] }
  const A = closed ? [[0, 0] as [number, number]] : bands(trimOf("left")), B = closed ? [[0, 0] as [number, number]] : bands(trimOf("right")), C = bands(trimOf("top")), D = bands(trimOf("bottom"))
  type Line = { side: -1 | 0 | 1; off: number; up: number; f: number }
  const lines = (a: [number, number][], b: [number, number][], n: number): Line[] => [...a.map(([off, up]): Line => ({ side: -1, off, up, f: 0 })), ...Array.from({ length: Math.max(1, n - 1) }, (_, k): Line => ({ side: 0, off: 0, up: 0, f: (k + 1) / Math.max(2, n) })), ...[...b].reverse().map(([off, up]): Line => ({ side: 1, off, up, f: 1 }))]
  const LU = lines(A, B, NU), LV = lines(C, D, NV)
  // Lo que miden cada fila y cada columna, y lo torcida que va la orilla respecto a ellas: un ribete tiene el mismo ancho de través, vaya como vaya
  const rowLong = (v: number): number => { let l = 0; for (let k = 0; k < 24; k++) l += v3.dist(sample(P, k / 24, v), sample(P, (k + 1) / 24, v)); return Math.max(1e-6, l) }, colLong = (u: number): number => { let l = 0; for (let k = 0; k < 24; k++) l += v3.dist(sample(P, u, k / 24), sample(P, u, (k + 1) / 24)); return Math.max(1e-6, l) }
  const slant = (u: number, v: number, along: "u" | "v"): number => { const h = 0.5 / (along === "u" ? NU : NV), a = along === "u" ? v3.sub(sample(P, u + h, v), sample(P, u - h, v)) : v3.sub(sample(P, u, v + h), sample(P, u, v - h)), e = 1.5 / (along === "u" ? NV : NU), b = along === "u" ? v3.sub(sample(P, u, clamp(v + e)), sample(P, u, clamp(v - e))) : v3.sub(sample(P, clamp(u + e), v), sample(P, clamp(u - e), v)), la = v3.len(a), lb = v3.len(b); return la < 1e-9 || lb < 1e-9 ? 1 : Math.max(0.35, v3.len(v3.cross(a, b)) / (la * lb)) }
  const place = (l: Line, long: number, aEnd: number, bEnd: number, sa: number, sb: number): number => { const a = Math.min(0.48, aEnd / sa / long), b = Math.min(0.48, bEnd / sb / long); return l.side < 0 ? Math.min(0.48, l.off / sa / long) : l.side > 0 ? 1 - Math.min(0.48, l.off / sb / long) : a + (1 - a - b) * l.f }
  const endOf = (b: [number, number][]): number => b[b.length - 1][0], nu = LU.length, nv = LV.length, b = new MeshBuilder(), Q: { p: Vec3; n: Vec3; u: number; v: number }[] = []
  const ideal = LU.map((l) => (l.side < 0 ? 0 : l.side > 0 ? 1 : l.f)), rowsLong = LV.map((l) => rowLong(l.side < 0 ? 0 : l.side > 0 ? 1 : l.f)), sideA = LV.map((l) => slant(0, l.side < 0 ? 0.01 : l.side > 0 ? 0.99 : l.f, "v")), sideB = LV.map((l) => slant(1, l.side < 0 ? 0.01 : l.side > 0 ? 0.99 : l.f, "v")), colsLong = ideal.map(colLong), topS = ideal.map((u) => slant(u, 0, "u")), botS = ideal.map((u) => slant(u, 1, "u"))
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const u = place(LU[i], rowsLong[j], endOf(A), endOf(B), sideA[j], sideB[j]), v = place(LV[j], colsLong[i], endOf(C), endOf(D), topS[i], botS[i]), n = sample(N, u, v)
    Q.push({ p: sample(P, u, v), n: v3.len(n) > 1e-9 ? v3.norm(n) : [0, 0, 1], u, v })
  }
  const T = { left: trimOf("left"), right: trimOf("right"), top: trimOf("top"), bottom: trimOf("bottom") }
  /** Lo que levanta el ribete en un punto, y de qué ribete es. */
  const raised = (i: number, j: number): [number, Trim | undefined] => { let h = 0, own: Trim | undefined; for (const [l, t] of [[LU[i], LU[i].side < 0 ? T.left : T.right], [LV[j], LV[j].side < 0 ? T.top : T.bottom]] as const) if (l.side && t && l.up * t.height > h) { h = l.up * t.height; own = t } return [h, own] }
  const within = (i: number, j: number): Trim | undefined => { for (const [a, c, lo, hi] of [[LU[i], LU[i + 1], T.left, T.right], [LV[j], LV[j + 1], T.top, T.bottom]] as const) { if (lo && a.side < 0 && c.side < 0) return lo; if (hi && a.side > 0 && c.side > 0) return hi } return undefined }
  const idx = (i: number, j: number): number => j * nu + (closed && i === nu - 1 ? 0 : i), outer: number[] = [], inner: number[] = []
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const q = Q[j * nu + i], [h] = raised(i, j); outer.push(closed && i === nu - 1 ? outer[j * nu] : b.vertex(v3.add(q.p, v3.scale(q.n, s.thickness + h)))) }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const q = Q[j * nu + i], [h] = raised(i, j); inner.push(closed && i === nu - 1 ? inner[j * nu] : b.vertex(v3.add(q.p, v3.scale(q.n, -h)))) }
  for (let j = 0; j + 1 < nv; j++) for (let i = 0; i + 1 < nu; i++) {
    const t = within(i, j), a = idx(i, j), c = idx(i + 1, j), d = idx(i + 1, j + 1), e = idx(i, j + 1)
    b.face([outer[a], outer[e], outer[d], outer[c]], t ? t.region : "top", t ? t.material : s.material)
    b.face([inner[a], inner[c], inner[d], inner[e]], t ? t.region : "inner", t ? t.material : s.lining)
  }
  // El canto, redondo: sale medio grosor hacia fuera. En una esquina los dos cantos comparten punto
  const mids = new Map<number, number>()
  const away = (i: number, j: number, di: number, dj: number): Vec3 => { const a = Q[j * nu + i].p; let q = Q[(j + dj) * nu + i + di].p; for (let k = 2; v3.dist(a, q) < EPS && k < 6; k++) q = Q[clamp(j + dj * k, 0, nv - 1) * nu + clamp(i + di * k, 0, nu - 1)].p; const d = v3.sub(a, q); return v3.len(d) > 1e-12 ? v3.norm(d) : [0, 0, 0] }
  const rim = (list: [number, number][], out: (i: number, j: number) => Vec3, t: Trim | undefined, flip: boolean): void => {
    const mid = list.map(([i, j]): number => {
      const known = mids.get(idx(i, j))
      if (known !== undefined) return known
      const q = Q[j * nu + i], [h] = raised(i, j), corner = !closed && (i === 0 || i === nu - 1) && (j === 0 || j === nv - 1), way = corner ? v3.norm(v3.add(away(i, j, i ? -1 : 1, 0), away(i, j, 0, j ? -1 : 1))) : out(i, j)
      const v = b.vertex(v3.add(v3.add(q.p, v3.scale(q.n, s.thickness / 2)), v3.scale(way, (s.thickness + 2 * h) * (corner ? 0.5 : 0.38))))
      mids.set(idx(i, j), v)
      return v
    })
    for (let k = 0; k + 1 < list.length; k++) {
      const a = idx(...list[k]), c = idx(...list[k + 1]), m0 = mid[k], m1 = mid[k + 1], put = (f: number[]): void => void b.face(flip ? f.reverse() : f, t ? t.region : "rim", t ? t.material : s.material)
      put([outer[a], outer[c], m1, m0]); put([m0, m1, inner[c], inner[a]])
    }
  }
  const all = (n: number): number[] => Array.from({ length: n }, (_, k) => k)
  rim(all(nu).map((i) => [i, 0]), (i, j) => away(i, j, 0, 1), T.top, false)
  rim(all(nu).map((i) => [i, nv - 1]), (i, j) => away(i, j, 0, -1), T.bottom, true)
  if (!closed) { rim(all(nv).map((j) => [0, j]), (i, j) => away(i, j, 1, 0), T.left, true); rim(all(nv).map((j) => [nu - 1, j]), (i, j) => away(i, j, -1, 0), T.right, false) }
  // Pespuntes: puntadas sueltas, medio hundidas
  for (const st of s.stitches) {
    const paths: [number, number][][] = []
    if (st.line) paths.push(st.line.map((q) => [q[0], q[1]]))
    for (const e of st.edges) {
      const n = 80, has = (x: Edge): boolean => st.edges.includes(x), line: [number, number][] = [], a0 = e === "top" || e === "bottom" ? (has("left") && !closed ? 1 : 0) : has("top") ? 1 : 0, a1 = e === "top" || e === "bottom" ? (has("right") && !closed ? 1 : 0) : has("bottom") ? 1 : 0
      for (let k = 0; k <= n; k++) {
        const t = k / n
        if (e === "top" || e === "bottom") { const v = e === "top" ? 0 : 1, l = rowLong(v), lo = (a0 * st.inset) / l, u = lo + (1 - lo - (a1 * st.inset) / l) * t, d = st.inset / colLong(u) / slant(u, v, "u"); line.push([u, e === "top" ? d : 1 - d]) }
        else { const u = e === "left" ? 0 : 1, l = colLong(u), lo = (a0 * st.inset) / l, v = lo + (1 - lo - (a1 * st.inset) / l) * t, d = st.inset / rowLong(v) / slant(u, v, "v"); line.push([e === "left" ? d : 1 - d, v]) }
      }
      paths.push(line)
    }
    for (const path of paths) {
      const fine: [number, number][] = []
      for (let k = 0; k + 1 < path.length; k++) for (let q = 0; q < 6; q++) fine.push([path[k][0] + ((path[k + 1][0] - path[k][0]) * q) / 6, path[k][1] + ((path[k + 1][1] - path[k][1]) * q) / 6])
      fine.push(path[path.length - 1])
      const pts = fine.map(([u, v]) => { const n = v3.norm(sample(N, u, v)); return { p: v3.add(sample(P, u, v), v3.scale(n, s.thickness + st.radius * 0.25)), n } }), long = [0]
      for (let k = 1; k < pts.length; k++) long.push(long[k - 1] + v3.dist(pts[k].p, pts[k - 1].p))
      const total = long[long.length - 1], n = Math.max(1, Math.round(total / (st.long + st.gap)))
      let at = 0
      const on = (d: number): { p: Vec3; n: Vec3 } => { while (at + 2 < pts.length && long[at + 1] < d) at++; while (at > 0 && long[at] > d) at--; const f = clamp((d - long[at]) / Math.max(1e-12, long[at + 1] - long[at])); return { p: mix(pts[at].p, pts[at + 1].p, f), n: v3.norm(mix(pts[at].n, pts[at + 1].n, f)) } }
      for (let k = 0; k < n; k++) {
        const c = (total * (k + 0.5)) / n, h = (st.long * Math.min(1, total / n / (st.long + st.gap))) / 2, ring: number[][] = [], SIDES = 5
        for (const [f, r] of [[-1, 0.45], [-0.6, 1], [0.6, 1], [1, 0.45]] as const) { const q = on(c + f * h), a = on(c + f * h - 1e-4), z = on(c + f * h + 1e-4), d = v3.norm(v3.sub(z.p, a.p)), x = v3.norm(v3.cross(d, q.n)), sink = Math.abs(f) === 1 ? -st.radius * 0.7 : 0; ring.push(all(SIDES).map((m) => { const g = (2 * Math.PI * m) / SIDES; return b.vertex(v3.add(q.p, v3.add(v3.scale(x, st.radius * r * Math.cos(g)), v3.scale(q.n, st.radius * r * Math.sin(g) + sink)))) })) }
        for (let r = 0; r + 1 < ring.length; r++) for (let m = 0; m < SIDES; m++) { const z = (m + 1) % SIDES; b.face([ring[r][m], ring[r + 1][m], ring[r + 1][z], ring[r][z]], "stitch", st.material) }
        b.face(ring[0], "stitch", st.material); b.face([...ring[3]].reverse(), "stitch", st.material)
      }
    }
  }
  return b.build()
}
