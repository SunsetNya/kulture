// Ropa a la medida de un cuerpo: una superficie que lo rodea a cierta distancia, cortada por donde acaban las mangas, el cuello y el bajo.
// Se dibuja en una rejilla: así la sisa y la entrepierna salen solas, sin coser. Todo en el espacio del esqueleto, en reposo, con Z hacia
// arriba y −Y al frente. Que caiga y haga arrugas es cosa de solver.ts.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { type Loose, net, relaxed } from "../mesh/net.ts"
import { MeshBuilder, type PolyMesh } from "../mesh/mesh.ts"
import { Probe } from "../query/probe.ts"

/** A qué parte del cuerpo pertenece cada triángulo. */
export type Part = "torso" | "head" | "arm.l" | "arm.r" | "hand.l" | "hand.r" | "leg.l" | "leg.r" | "foot.l" | "foot.r"
export type Limb = readonly [Vec3, Vec3, Vec3]
/** Un cuerpo abierto de brazos y piernas, como se prueba la ropa, y a la medida de una persona de 1,70. */
export type Figure = {
  /** Sus vértices, hacia dónde mira cada uno, sus triángulos y de qué parte es cada uno. */
  readonly P: Float64Array
  readonly N: ArrayLike<number>
  readonly tris: readonly number[]
  readonly part: readonly Part[]
  /** Cuántos triángulos son piel: los demás, de la ropa que ya lleva. */
  readonly bare: number
  /** Hombro, codo y muñeca; cadera, rodilla y tobillo. */
  readonly arms: { readonly l: Limb; readonly r: Limb } | null
  readonly legs: { readonly l: Limb; readonly r: Limb } | null
  /** Donde empieza el cuello, donde empieza la cabeza y la cintura. */
  readonly neck: Vec3
  readonly head: Vec3
  readonly waist: Vec3
}
export type Cut = {
  readonly kind: "shirt" | "jacket" | "trousers" | "skirt" | "dress" | "socks" | "gloves"
  /** Hasta dónde llegan las mangas: 0, sin mangas; 1, hasta la muñeca. */
  readonly sleeves: number
  /** De largo: 0, lo más corto; 1, lo más largo de esa prenda. */
  readonly length: number
  readonly neck: "round" | "v" | "high"
  /** Lo que se separa del cuerpo; lo que se abre una falda y lo que puede entrar por la cintura una camiseta, en partes de lo que baja. */
  readonly off: number
  readonly flare: number
  readonly hang: number
}
export type Garment = { readonly mesh: PolyMesh; /** Lo que la sujeta: la cinturilla. null: se aguanta sola. */ readonly held: ((p: Vec3) => boolean) | null }
type Field = (p: Vec3) => number
const SIDES = ["l", "r"] as const

const smooth = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Por dónde va un punto a lo largo de un brazo o una pierna: de 0, en el hombro, a 1, en la muñeca; y lo que mide entero. */
function along([a, b, c]: Limb, p: Vec3): { t: number; long: number } {
  const u = v3.dist(a, b), v = v3.dist(b, c), long = u + v, at = (x: Vec3, y: Vec3, l: number): number => v3.dot(v3.sub(p, x), v3.sub(y, x)) / (l * l || 1), s = at(a, b, u), t = at(b, c, v), off = (x: Vec3, y: Vec3, w: number): number => v3.dist(p, v3.lerp(x, y, Math.max(0, Math.min(1, w))))
  return { t: off(a, b, s) <= off(b, c, t) ? (Math.min(1, s) * u) / long : (u + Math.max(0, t) * v) / long, long }
}
/** Por dónde se corta para que, ya puesta, baje `down` desde la cintura: lo que va inclinado mide más al caer recto, y lo holgado baja hasta apoyarse en los hombros. */
const hanging = (cut: Cut, hips: number, down: number): number => { const skirt = cut.kind === "skirt" || cut.kind === "dress"; return hips - down / (skirt ? hypot2(1, cut.flare) : 1) + (cut.kind === "skirt" ? 0 : 0.8 * cut.off) }
/** Hasta dónde baja una prenda de abajo o una camiseta, y dónde se junta el cuerpo entre las piernas. */
function levels(f: Figure, cut: Cut): { hips: number; crotch: number; hem: number } {
  const { legs, waist } = f, hips = waist[2], joint = legs ? (legs.l[0][2] + legs.r[0][2]) / 2 : hips - 0.1, floor = legs ? (legs.l[2][2] + legs.r[2][2]) / 2 : hips - 0.9
  let low = Infinity
  f.part.forEach((x, i) => { if (i < f.bare && (x === "torso" || x.startsWith("leg"))) for (let c = 0; c < 3; c++) { const v = f.tris[i * 3 + c] * 3; if (Math.abs(f.P[v] - waist[0]) < 0.012) low = Math.min(low, f.P[v + 2]) } })
  return { hips, crotch: Number.isFinite(low) ? Math.max(joint - 0.14, Math.min(joint - 0.03, low)) : joint - 0.07, hem: hanging(cut, hips, cut.kind === "shirt" || cut.kind === "jacket" ? 0.02 + 0.3 * cut.length : (0.3 + 0.66 * cut.length) * (hips - floor)) }
}

/** La prenda, sin coser y sin caer todavía. `size`: lado de la rejilla. */
export function garment(f: Figure, cut: Cut, size: number): Garment | null {
  const { arms, legs, neck, waist } = f, { kind, off } = cut, { hips, crotch, hem } = levels(f, cut), probes = new Map<string, Probe | null>()
  if (kind === "socks" || kind === "gloves") return peeled(f, cut)
  const of = (...parts: Part[]): Probe | null => {
    const key = parts.join()
    let p = probes.get(key)
    if (p === undefined) probes.set(key, (p = probeOf(f, (x) => parts.includes(x))))
    return p
  }
  // La piel entera dice si un punto está dentro; las partes, a cuánto le queda cada una
  const whole = probeOf(f, () => true)!
  let last: Vec3 | null = null, inside = -1
  const away = (probe: Probe | null, p: Vec3): number => {
    const hit = probe?.nearest(p)
    if (!hit) return Infinity
    if (last !== p) { const skin = whole.nearest(p)!; last = p; inside = v3.dot(v3.sub(p, skin.point), skin.normal) < 0 ? v3.dist(p, skin.point) : -1 }
    // Dentro de una pierna no se está dentro de la otra: solo de la que tiene la piel más cercana
    const d = v3.dist(hit.point, p)
    return d <= inside + 1e-6 ? -d : d
  }
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], limits: Field[] = [], bound = (test: (x: Part) => boolean): void => f.part.forEach((x, i) => { if (test(x)) for (let c = 0; c < 3; c++) { const v = f.tris[i * 3 + c] * 3; grow(box, [f.P[v], f.P[v + 1], f.P[v + 2]]) } })
  /** Lo que sujeta la prenda va ceñido: la cinturilla y, en lo de arriba, el cuello. De ahí para fuera, lo que diga el corte. */
  const loose = (z: number): number => off * (waisted ? 0.3 + 0.7 * smooth(0, 0.08, hips + 0.015 - z) : 1), waisted = kind === "trousers" || kind === "skirt"
  let field: Field, held: Garment["held"] = null
  if (waisted) held = (p) => p[2] > hips - 0.012
  if (kind === "trousers") {
    if (!legs) return null
    const sides = SIDES.map((s) => ({ limb: legs[s], probe: of(`leg.${s}`, `foot.${s}`) })), torso = of("torso"), low = crotch - 0.01 - off, hull = wrapped(f, hips + 0.03, low, loose, () => -0.12)
    // Por la cadera, el contorno de fuera, sin escalón donde acaba la camiseta que lleve metida; más abajo, cada pierna en su tubo: ni se tocan ni entran en la piel
    field = (p) => {
      const how = smooth(0.05, 0.11, crotch - p[2]), [a, b] = sides.map((x) => away(x.probe, p)), tube = (mine: number, other: number): number => Math.max(mine - loose(p[2]), Math.min((mine - other) / 2 + 0.6 * size - (1 - how) * 0.3, mine - 0.003))
      return blended(Math.min(tube(a, b), tube(b, a)), Math.max(hull(p), low - p[2]), 0.02)
    }
    limits.push((p) => p[2] - hips - 0.015, ...sides.map(({ limb, probe }): Field => (p) => { const { t, long } = along(limb, p); return away(probe, p) < away(torso, p) ? (t - 0.16 - 0.82 * cut.length) * long : -Infinity }))
    bound((x) => x === "torso" || x.startsWith("leg"))
  } else {
    // Desde el pecho hacia abajo cuelga: no entra por la cintura todo lo que entra el cuerpo, y de la cadera abajo se abre lo que se pida
    const skirt = kind === "skirt", top = skirt ? hips + 0.015 : arms ? (arms.l[0][2] + arms.r[0][2]) / 2 - 0.13 : neck[2] - 0.25, hull = wrapped(f, top, hem, loose, (z) => (kind === "skirt" || kind === "dress" ? (z < hips ? cut.flare : -cut.hang) : -cut.hang))
    if (skirt) field = hull
    else {
      const trunk = of("torso", "head"), body = of("torso", "head", "arm.l", "arm.r", "hand.l", "hand.r")
      // El escote: un plano inclinado hacia delante que pasa por la base del cuello, y que no muerde los hombros
      const wide = Math.max(0.045, ringAt(f, neck[2] + 0.35 * (f.head[2] - neck[2]))), up: Vec3 = v3.norm([0, -0.42, 1]), c: Vec3 = [neck[0], neck[1], neck[2] + 0.012 + off], high = neck[2] + 0.7 * (f.head[2] - neck[2])
      const collar: Field = cut.neck === "high" ? (p) => p[2] - high : (p) => { const d = v3.sub(p, c); return v3.dot(d, up) - 0.9 * Math.max(0, hypot2(d[0], d[1]) - wide - off - 0.035) }
      field = (p) => blended(p[2] > hips - 0.1 || arms ? away(body, p) - off * (0.3 + 0.7 * smooth(0, 0.09, -collar(p))) : Infinity, Math.max(hull(p), p[2] - top), 0.02)
      if (arms) for (const s of SIDES) {
        const limb = arms[s], probe = of(`arm.${s}`, `hand.${s}`), way = v3.norm([Math.sign(limb[0][0] - neck[0]) || 1, 0, -0.3])
        limits.push((p) => {
          const mine = away(probe, p) < away(trunk, p)
          // Sin mangas, la sisa: un corte recto a través del hombro
          if (cut.sleeves <= 0) { const over = v3.dot(v3.sub(p, limb[0]), way) + 0.03; return Math.max(Math.min(over, 0.115 - v3.dist(p, limb[0])), mine ? over : -Infinity) }
          const { t, long } = along(limb, p)
          return mine ? (t - Math.max(0.14, 0.97 * cut.sleeves)) * long : -Infinity
        })
      }
      limits.push(collar)
      held = (p) => collar(p) > -0.02
      if (cut.neck === "v") limits.push((p) => (p[1] < neck[1] ? 0.55 * (p[2] - neck[2] + 0.17) - Math.abs(p[0] - neck[0]) : -Infinity))
      // La chaqueta se abre por delante, más cuanto más abajo
      if (kind === "jacket") limits.push((p) => (p[1] < neck[1] - 0.02 ? Math.max(0.6 * size, 0.006) + 0.07 * Math.max(0, neck[2] - p[2]) - Math.abs(p[0] - neck[0]) : -Infinity))
      bound((x) => x === "torso" || x.startsWith("arm"))
    }
    limits.push(skirt ? (p) => p[2] - hips - 0.008 : () => -Infinity, (p) => (p[2] < hips + 0.05 && (!arms || SIDES.every((s) => along(arms[s], p).t < 0.05 || away(of(`arm.${s}`, `hand.${s}`), p) > 0.03 + off)) ? hem - p[2] : -Infinity))
    grow(box, [waist[0] - hull.wide, waist[1] - hull.wide, hem]), grow(box, [waist[0] + hull.wide, waist[1] + hull.wide, hips])
  }
  const pad = off + 3 * size, lo = [0, 1, 2].map((c) => box[c] - pad) as Vec3, n = [0, 1, 2].map((c) => Math.ceil((box[3 + c] + pad - lo[c]) / size) + 1), raw = netted(field, lo, n, size)
  const mesh = raw && trimmed(relaxed(raw, 8), (p) => limits.reduce((m, x) => Math.max(m, x(p)), -Infinity), size, kind)
  return mesh?.nf ? { mesh, held } : null
}
/** Calcetines y guantes: la misma piel, un poco más afuera. Con dedos y todo. */
function peeled(f: Figure, cut: Cut): Garment | null {
  const socks = cut.kind === "socks", limbs = socks ? f.legs : f.arms
  if (!limbs) return null
  const P: number[] = [], Q: number[][] = [], ids = new Map<number, number>(), from = socks ? 0.94 - 0.42 * cut.length : 0.97 - 0.4 * cut.length, names = socks ? ["leg", "foot"] : ["arm", "hand"]
  const at = (v: number): number => { let i = ids.get(v); if (i === undefined) { ids.set(v, (i = P.length / 3)); for (let c = 0; c < 3; c++) P.push(f.P[v * 3 + c] + f.N[v * 3 + c] * cut.off) } return i }
  for (let i = 0; i < f.bare; i++) if (names.includes(f.part[i].slice(0, -2))) Q.push([at(f.tris[i * 3]), at(f.tris[i * 3 + 1]), at(f.tris[i * 3 + 2])])
  const mesh = Q.length ? trimmed({ P, Q }, (p) => { const s = v3.dist(p, limbs.l[2]) < v3.dist(p, limbs.r[2]) ? limbs.l : limbs.r, { t, long } = along(s, p); return (from - t) * long }, 0.004, cut.kind) : null
  return mesh?.nf ? { mesh, held: null } : null
}
/** Una parte del cuerpo, para preguntarle por lo que tiene cerca. */
function probeOf(f: Figure, test: (x: Part) => boolean): Probe | null {
  const P: number[] = [], N: number[] = []
  f.part.forEach((x, i) => { if (test(x)) for (let c = 0; c < 3; c++) { const v = f.tris[i * 3 + c] * 3; P.push(f.P[v], f.P[v + 1], f.P[v + 2]); N.push(f.N[v], f.N[v + 1], f.N[v + 2]) } })
  return P.length ? new Probe(P, Float32Array.from(N)) : null
}
/** El menor de dos campos, con el rincón que hacen redondeado en `k` metros. */
const blended = (a: number, b: number, k: number): number => { const h = Math.max(0, k - Math.abs(a - b)); return Number.isFinite(a) && Number.isFinite(b) ? Math.min(a, b) - (h * h) / (4 * k) : Math.min(a, b) }
/** El contorno del cuerpo por fuera, sin entrar entre las piernas: a cada altura, lo que mide hacia cada lado. `opens`: lo que tiene que abrirse, o lo más que puede cerrarse, por cada metro que baja. */
function wrapped(f: Figure, from: number, to: number, off: (z: number) => number, opens: (z: number) => number): Field & { wide: number } {
  const N = 28, ways = Array.from({ length: N }, (_, i) => [Math.cos((2 * Math.PI * i) / N), Math.sin((2 * Math.PI * i) / N)]), step = 0.02, rows: number[][] = [], count = Math.max(2, Math.ceil((from - to) / step) + 3), [cx, cy] = f.waist
  for (let i = 0; i < count; i++) rows.push(ways.map(() => -Infinity))
  f.part.forEach((x, i) => {
    if (x.startsWith("arm") || x.startsWith("hand") || x === "head") return
    for (let c = 0; c < 3; c++) {
      const v = f.tris[i * 3 + c] * 3, z = (from - f.P[v + 2]) / step
      for (let r = Math.max(0, Math.ceil(z - 1.5)); r <= Math.min(count - 1, Math.floor(z + 1.5)); r++) ways.forEach(([a, b], j) => (rows[r][j] = Math.max(rows[r][j], (f.P[v] - cx) * a + (f.P[v + 1] - cy) * b)))
    }
  })
  rows.forEach((row, r) => { const z = from - r * step, more = opens(z) * step, room = off(z); row.forEach((v, j) => (row[j] = Math.max(v + room, r ? rows[r - 1][j] + more : -Infinity))) })
  const at = (p: Vec3): number => {
    const x = Math.max(0, Math.min(count - 1.001, (from - p[2]) / step)), i = Math.floor(x), s = x - i
    return ways.reduce((m, [a, b], j) => Math.max(m, (p[0] - cx) * a + (p[1] - cy) * b - (rows[i][j] + (rows[i + 1][j] - rows[i][j]) * s)), -Infinity)
  }
  return Object.assign(at, { wide: rows.reduce((m, r) => Math.max(m, ...r.filter(Number.isFinite)), 0) })
}
function grow(b: number[], p: ArrayLike<number>): void { for (let c = 0; c < 3; c++) (b[c] = Math.min(b[c], p[c])), (b[3 + c] = Math.max(b[3 + c], p[c])) }
/** Lo ancho que es el cuello a esa altura: su radio medio. */
function ringAt(f: Figure, z: number): number {
  let sum = 0, n = 0
  f.part.forEach((x, i) => { if (x === "head" || x === "torso") for (let c = 0; c < 3; c++) { const v = f.tris[i * 3 + c] * 3; if (Math.abs(f.P[v + 2] - z) < 0.012) (sum += hypot2(f.P[v] - f.neck[0], f.P[v + 1] - f.neck[1])), n++ } })
  return n ? Math.min(0.09, sum / n) : 0.055
}

/** La superficie donde el campo vale 0, en cuadros. Lo que no se alcanza desde fuera es dentro. */
function netted(field: (p: Vec3) => number, lo: Vec3, [nx, ny, nz]: readonly number[], h: number): Loose | null {
  const N = nx * ny * nz, id = (x: number, y: number, z: number): number => x + nx * (y + ny * z)
  if (N > 3e6) return null
  // Por bloques: donde el centro está lejos de la superficie, todo el bloque lo está
  const F = new Float32Array(N), B = 4
  for (let z = 0; z < nz; z += B) for (let y = 0; y < ny; y += B) for (let x = 0; x < nx; x += B) {
    const mid = field([lo[0] + (x + 1.5) * h, lo[1] + (y + 1.5) * h, lo[2] + (z + 1.5) * h]), far = Math.abs(mid) > 4.5 * h
    for (let c = z; c < Math.min(nz, z + B); c++) for (let b = y; b < Math.min(ny, y + B); b++) for (let a = x; a < Math.min(nx, x + B); a++) F[id(a, b, c)] = far ? mid : field([lo[0] + a * h, lo[1] + b * h, lo[2] + c * h])
  }
  const out = new Uint8Array(N), queue = new Int32Array(N)
  let a = 0, b = 0
  if (!(F[0] > 0)) return null
  queue[b++] = 0
  out[0] = 1
  while (a < b) {
    const i = queue[a++], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny))
    for (const [j, ok] of [[i - 1, x > 0], [i + 1, x + 1 < nx], [i - nx, y > 0], [i + nx, y + 1 < ny], [i - nx * ny, z > 0], [i + nx * ny, z + 1 < nz]] as const) if (ok && !out[j] && F[j] > 0) (out[j] = 1), (queue[b++] = j)
  }
  for (let i = 0; i < N; i++) if (!out[i]) F[i] = -Math.max(1e-6, Math.abs(F[i]))
  return net(F, lo, [nx, ny, nz], h)
}
/** Corta por donde el límite vale 0. Los vértices que caen casi encima se llevan antes a la línea: no deja astillas. */
function trimmed({ P, Q }: Loose, limit: (p: Vec3) => number, h: number, region: string): PolyMesh | null {
  const n = P.length / 3, X = P.slice(), g = new Float64Array(n), at = (i: number): Vec3 => [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]], clip = (v: number): number => Math.max(-1e3, Math.min(1e3, v))
  for (let i = 0; i < n; i++) g[i] = clip(limit(at(i)))
  // Hacia dónde mira la tela en cada punto: se corre por ella, no hacia fuera
  const N = new Float64Array(n * 3)
  for (const q of Q) for (let c = 2; c < q.length; c++) { const m = v3.cross(v3.sub(at(q[c - 1]), at(q[0])), v3.sub(at(q[c]), at(q[0]))); for (const v of [q[0], q[c - 1], q[c]]) for (let k = 0; k < 3; k++) N[v * 3 + k] += m[k] }
  for (let i = 0; i < n; i++) if (Math.abs(g[i]) < h) {
    const p = at(i), e = 0.02 * h, m = v3.norm([N[i * 3], N[i * 3 + 1], N[i * 3 + 2]]), d = [0, 1, 2].map((c) => { const a = [...p] as Vec3, b = [...p] as Vec3; (a[c] += e), (b[c] -= e); return (clip(limit(a)) - clip(limit(b))) / (2 * e) }) as Vec3, on = v3.sub(d, v3.scale(m, v3.dot(d, m))), l = v3.dot(on, on), far = Math.abs(g[i]) / Math.sqrt(l)
    if (l > 0.02 && l < 9 && far < 0.35 * h) { for (let c = 0; c < 3; c++) X[i * 3 + c] -= (g[i] * on[c]) / l; g[i] = 0 }
  }
  const b = new MeshBuilder(), ids = new Map<number, number>(), cuts = new Map<string, number>(), vertex = (i: number): number => { let v = ids.get(i); if (v === undefined) ids.set(i, (v = b.vertex(at(i)))); return v }
  const cross = (i: number, j: number): number => { const [p, q] = i < j ? [i, j] : [j, i], key = `${p}|${q}`; let v = cuts.get(key); if (v === undefined) { const t = Math.abs(g[p]) >= 999 || Math.abs(g[q]) >= 999 ? 0.5 : g[p] / (g[p] - g[q]); cuts.set(key, (v = b.vertex(v3.lerp(at(p), at(q), t)))) } return v }
  for (const q of Q) for (const t of q.length === 3 ? [q] : v3.dist(at(q[0]), at(q[2])) <= v3.dist(at(q[1]), at(q[3])) ? [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] : [[q[0], q[1], q[3]], [q[1], q[2], q[3]]]) {
    if (t.every((i) => g[i] >= 0)) continue
    const poly: number[] = []
    t.forEach((i, c) => { const j = t[(c + 1) % 3]; if (g[i] <= 0) poly.push(vertex(i)); if ((g[i] < 0 && g[j] > 0) || (g[i] > 0 && g[j] < 0)) poly.push(cross(i, j)) })
    for (let i = 1; i + 1 < poly.length; i++) b.face([poly[0], poly[i], poly[i + 1]], region)
  }
  return b.nf ? largest(b.build(), region) : null
}
/** Sin los recortes que hayan quedado sueltos: solo los trozos que cuentan. */
function largest(m: PolyMesh, region: string): PolyMesh {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), find = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }, area = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) { const v = m.face(f); for (const x of v) up[find(x)] = find(v[0]) }
  for (let f = 0; f < m.nf; f++) { const r = find(m.face(f)[0]); area.set(r, (area.get(r) ?? 0) + m.faceArea(f)) }
  const most = Math.max(...area.values()), b = new MeshBuilder(), ids = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) { const v = m.face(f); if (area.get(find(v[0]))! < 0.2 * most) continue; b.face(v.map((x) => { let i = ids.get(x); if (i === undefined) ids.set(x, (i = b.vertex(m.vert(x)))); return i }), region) }
  return b.build()
}
