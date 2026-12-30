// Escultura por datos. Una persona esculpe arrastrando un pincel; una IA describe el trazo: un camino de puntos
// en 3D, un radio y una fuerza. El trazo se reparte en «toques» a lo largo del camino y cada toque mueve los
// vértices cercanos con una caída suave. La topología no cambia: solo se mueven vértices.

import { type Vec3, v3, hypot } from "../math/vec.ts"
import { PolyMesh } from "./mesh.ts"
import { refine, rounded } from "./refine.ts"
import { SCULPT_KINDS } from "./strokes.ts"

export { SCULPT_KINDS }

export type SculptKind = (typeof SCULPT_KINDS)[number]
export type Falloff = "smooth" | "sharp" | "flat"

export type StrokeOptions = {
  kind: SculptKind
  path: Vec3[]
  radius: number
  strength: number
  falloff: Falloff
  /** Eje de simetría (0, 1, 2) o null. */
  mirror: number | null
  /** Pega cada toque a la superficie más cercana. */
  snap: boolean
  /** Cuánto deja tocar cada vértice, de 0 a 1: una máscara. */
  allow?: ArrayLike<number>
  /** Qué parte del trazo, en cada punta, se va apagando y estrechando. */
  taper?: number
}

function weight(t: number, f: Falloff): number {
  if (t >= 1) return 0
  if (f === "smooth") return (1 - t * t) * (1 - t * t)
  if (f === "sharp") return (1 - t) * (1 - t)
  if (t < 0.8) return 1
  const u = (t - 0.8) / 0.2
  return 1 - u * u * (3 - 2 * u)
}

/**
 * Lo que un trazo puede llegar a tocar: los vértices de alrededor del camino y sus caras, en orden. En una malla de un millón de caras es un rincón, y
 * mirar solo ahí deja el mismo resultado hasta el último bit. `reach`: con holgura para lo que pega el camino a la superficie y lo que se mueve.
 */
type Zone = { verts: Uint32Array; faces: Uint32Array }
function zoneOf(m: PolyMesh, P: Float64Array, path: readonly Vec3[], reach: number): Zone {
  const lo = path.reduce((a, p) => v3.min(a, p), path[0]).map((v) => v - reach), hi = path.reduce((a, p) => v3.max(a, p), path[0]).map((v) => v + reach)
  const inside = new Uint8Array(m.nv), { FO, FV } = m
  let nv = 0, nf = 0
  for (let v = 0, i = 0; v < m.nv; v++, i += 3) if (P[i] >= lo[0] && P[i] <= hi[0] && P[i + 1] >= lo[1] && P[i + 1] <= hi[1] && P[i + 2] >= lo[2] && P[i + 2] <= hi[2]) inside[v] = 1, nv++
  const verts = new Uint32Array(nv), faces = new Uint32Array(m.nf)
  nv = 0
  for (let v = 0; v < m.nv; v++) if (inside[v]) verts[nv++] = v
  for (let f = 0; f < m.nf; f++) for (let k = FO[f], e = FO[f + 1]; k < e; k++) if (inside[FV[k]]) {
    faces[nf++] = f
    break
  }
  return { verts, faces: faces.subarray(0, nf) }
}

/** Normales de los vértices de una zona a partir de las posiciones actuales (ponderadas por área). */
function vertexNormals(m: PolyMesh, P: Float64Array, { verts, faces }: Zone): Float64Array {
  const N = new Float64Array(P.length)
  const { FO, FV } = m
  for (const f of faces) {
    let nx = 0, ny = 0, nz = 0
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const i = FV[k] * 3, j = FV[k + 1 < b ? k + 1 : a] * 3
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
      ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
      nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
    }
    for (let k = a; k < b; k++) {
      const i = FV[k] * 3
      N[i] += nx
      N[i + 1] += ny
      N[i + 2] += nz
    }
  }
  for (const v of verts) {
    const i = v * 3, l = hypot(N[i], N[i + 1], N[i + 2])
    if (l > 1e-20) {
      N[i] /= l
      N[i + 1] /= l
      N[i + 2] /= l
    }
  }
  return N
}

/** Vecinos de cada vértice de una zona en formato compacto [offsets, lista]. */
function adjacency(m: PolyMesh, { faces }: Zone): [Uint32Array, Uint32Array] {
  const nv = m.nv
  const off = new Uint32Array(nv + 1)
  const { FO, FV } = m
  for (const f of faces) for (let k = FO[f]; k < FO[f + 1]; k++) off[FV[k] + 1] += 2
  for (let i = 0; i < nv; i++) off[i + 1] += off[i]
  const fill = off.slice(0, nv)
  const list = new Uint32Array(off[nv])
  for (const f of faces) {
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const v = FV[k], next = FV[k + 1 < b ? k + 1 : a], prev = FV[k > a ? k - 1 : b - 1]
      list[fill[v]++] = next
      list[fill[v]++] = prev
    }
  }
  return [off, list]
}

/** Rejilla espacial para encontrar rápido los vértices cercanos a un punto. */
class Grid {
  private cells = new Map<number, number[]>()
  private cell: number
  private ox: number
  private oy: number
  private oz: number
  private nx: number
  private ny: number

  constructor(P: Float64Array, cell: number, { verts }: Zone) {
    let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity
    for (let i = 0; i < P.length; i += 3) {
      if (P[i] < minx) minx = P[i]
      if (P[i + 1] < miny) miny = P[i + 1]
      if (P[i + 2] < minz) minz = P[i + 2]
      if (P[i] > maxx) maxx = P[i]
      if (P[i + 1] > maxy) maxy = P[i + 1]
    }
    this.cell = cell
    this.ox = minx - cell
    this.oy = miny - cell
    this.oz = minz - cell
    this.nx = Math.ceil((maxx - minx) / cell) + 4
    this.ny = Math.ceil((maxy - miny) / cell) + 4
    for (const v of verts) {
      const key = this.key(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
      const l = this.cells.get(key)
      if (l) l.push(v)
      else this.cells.set(key, [v])
    }
  }
  private key(x: number, y: number, z: number): number {
    return Math.floor((x - this.ox) / this.cell) + (Math.floor((y - this.oy) / this.cell) + Math.floor((z - this.oz) / this.cell) * this.ny) * this.nx
  }
  /** Llama a fn con cada vértice candidato dentro de `reach` del punto (el filtro fino lo hace quien llama). */
  near(x: number, y: number, z: number, reach: number, fn: (v: number) => void): void {
    const r = Math.ceil(reach / this.cell)
    const ix = Math.floor((x - this.ox) / this.cell), iy = Math.floor((y - this.oy) / this.cell), iz = Math.floor((z - this.oz) / this.cell)
    for (let dz = -r; dz <= r; dz++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const l = this.cells.get(ix + dx + (iy + dy + (iz + dz) * this.ny) * this.nx)
          if (l) for (let i = 0; i < l.length; i++) fn(l[i])
        }
  }
}

/** Reparte el camino en toques separados `spacing`. */
function resample(path: Vec3[], spacing: number): { p: Vec3; tangent: Vec3 }[] {
  if (path.length === 1) return [{ p: path[0], tangent: [0, 0, 0] }]
  const out: { p: Vec3; tangent: Vec3 }[] = []
  let carry = 0
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], b = path[i + 1]
    const len = v3.dist(a, b)
    if (len < 1e-12) continue
    const t = v3.scale(v3.sub(b, a), 1 / len)
    let d = carry
    while (d <= len) {
      out.push({ p: v3.lerp(a, b, d / len), tangent: t })
      d += spacing
    }
    carry = d - len
  }
  const last = path[path.length - 1]
  if (!out.length || v3.dist(out[out.length - 1].p, last) > spacing * 0.5) out.push({ p: last, tangent: out.length ? out[out.length - 1].tangent : [0, 0, 0] })
  return out.slice(0, 4000)
}

export type SculptResult = { mesh: PolyMesh; touched: number; dabs: number; maxMove: number }

/** Aplica un trazo de escultura y devuelve la malla nueva. */
export function sculptStroke(m: PolyMesh, o: StrokeOptions): SculptResult {
  const P = new Float64Array(m.P)
  const start = P.slice()
  const touched = new Uint8Array(m.nv)
  let dabs = 0
  const allow = o.allow, free = (v: number): number => (allow ? allow[v] : 1)
  // Una capa sube lo mismo por donde pase, aunque el trazo se cruce: cada vértice, según el toque que más de lleno le ha dado
  const other = o.mirror === null ? null : o.path.map((p) => p.map((c, i) => (i === o.mirror ? -c : c)) as Vec3)
  const N0 = o.kind === "layer" ? vertexNormals(m, P, zoneOf(m, P, [...o.path, ...(other ?? [])], o.radius * 8)) : null, most = N0 && new Float64Array(m.nv)
  const cap = o.kind === "draw" || o.kind === "inflate" ? Math.abs(o.strength) : o.kind === "crease" ? Math.abs(o.strength) * 1.6 : 0
  const run = (path: Vec3[]) => {
    const spacing = o.radius * 0.3, zone = zoneOf(m, P, path, o.radius * 8)
    let grid = new Grid(P, o.radius, zone)
    let samples = resample(path, spacing)
    if (o.snap) {
      // El camino se pega primero a la superficie y luego se vuelve a repartir a distancias iguales. Si se pegara
      // toque a toque, un camino que pasa lejos de la malla amontonaría los toques en grupos (un trazo «a cuentas»).
      const snapped: Vec3[] = []
      for (const sm of samples) {
        const [x, y, z] = sm.p
        let best = -1, bd = Infinity
        grid.near(x, y, z, o.radius * 3, (v) => {
          const d = hypot(P[v * 3] - x, P[v * 3 + 1] - y, P[v * 3 + 2] - z)
          if (d < bd) {
            bd = d
            best = v
          }
        })
        const q: Vec3 = best >= 0 ? [P[best * 3], P[best * 3 + 1], P[best * 3 + 2]] : sm.p
        if (!snapped.length || v3.dist(snapped[snapped.length - 1], q) > spacing * 0.2) snapped.push(q)
      }
      samples = resample(snapped, spacing)
    }
    // Con toques solapados, cada uno aporta una fracción para que el total en el centro del trazo sea `strength`
    let overlap = 0
    for (let i = -3; i <= 3; i++) overlap += weight(Math.abs(i) * 0.3, o.falloff)
    const perDab = samples.length === 1 ? 1 : 1 / overlap
    let drift = 0
    let N = vertexNormals(m, P, zone)
    const refresh = Math.max(4, Math.ceil(samples.length / (m.nv > 200_000 ? 4 : 16)))
    const adj = o.kind === "smooth" ? adjacency(m, zone) : null
    const near: number[] = []
    for (let s = 0; s < samples.length; s++) {
      const [cx, cy, cz] = samples[s].p
      const tan = samples[s].tangent
      if (s > 0 && s % refresh === 0) N = vertexNormals(m, P, zone)
      if (drift > o.radius * 0.5) {
        grid = new Grid(P, o.radius, zone)
        drift = 0
      }
      near.length = 0
      let ax = 0, ay = 0, az = 0
      grid.near(cx, cy, cz, o.radius + drift, (v) => {
        const d = hypot(P[v * 3] - cx, P[v * 3 + 1] - cy, P[v * 3 + 2] - cz)
        if (d >= o.radius) return
        near.push(v)
        const w = weight(d / o.radius, o.falloff)
        ax += N[v * 3] * w
        ay += N[v * 3 + 1] * w
        az += N[v * 3 + 2] * w
      })
      if (!near.length) continue
      dabs++
      // Las puntas se pierden: el trazo entra y sale fino y flojo
      const near0 = o.taper && samples.length > 2 ? Math.min(1, Math.min(s, samples.length - 1 - s) / (samples.length - 1) / o.taper) : 1, ends = near0 * near0 * (3 - 2 * near0), wide = o.radius * (0.4 + 0.6 * ends)
      const al = hypot(ax, ay, az) || 1
      ax /= al
      ay /= al
      az /= al
      let moved = 0
      const amount = o.strength * perDab
      const soft = Math.min(1, Math.abs(o.strength))
      // El plano medio de lo que toca, para lo que rellena o raspa
      let level = 0
      if (o.kind === "clay" || o.kind === "scrape") {
        let sum = 0
        for (const v of near) { const w = weight(hypot(P[v * 3] - cx, P[v * 3 + 1] - cy, P[v * 3 + 2] - cz) / o.radius, o.falloff); level += w * ((P[v * 3] - cx) * ax + (P[v * 3 + 1] - cy) * ay + (P[v * 3 + 2] - cz) * az); sum += w }
        level = level / (sum || 1) + (o.kind === "clay" ? o.strength : -Math.abs(o.strength))
      }
      for (const v of near) {
        const i = v * 3
        const dx = P[i] - cx, dy = P[i + 1] - cy, dz = P[i + 2] - cz
        const w = weight(hypot(dx, dy, dz) / wide, o.falloff) * free(v) * ends
        if (w <= 0) continue
        let mx = 0, my = 0, mz = 0
        if (N0 && most) {
          if (w <= most[v]) continue
          most[v] = w
          mx = start[i] + N0[i] * o.strength * w - P[i]
          my = start[i + 1] + N0[i + 1] * o.strength * w - P[i + 1]
          mz = start[i + 2] + N0[i + 2] * o.strength * w - P[i + 2]
        }
        // Barro a espátula: sube lo que queda por debajo de un plano. Raspar: baja lo que queda por encima
        if (o.kind === "clay" || o.kind === "scrape") {
          const d = dx * ax + dy * ay + dz * az - level, f = o.kind === "clay" ? (o.strength >= 0 ? Math.min(0, d) : Math.max(0, d)) : Math.max(0, d)
          mx -= ax * f * w * 0.5
          my -= ay * f * w * 0.5
          mz -= az * f * w * 0.5
        }
        if (o.kind === "twist") {
          // Gira alrededor de la normal: los grados de `strength`, en el centro
          const a = (o.strength * perDab * w * Math.PI) / 180, c = Math.cos(a), n = Math.sin(a), k = (ax * dx + ay * dy + az * dz) * (1 - c)
          mx += dx * (c - 1) + (ay * dz - az * dy) * n + ax * k
          my += dy * (c - 1) + (az * dx - ax * dz) * n + ay * k
          mz += dz * (c - 1) + (ax * dy - ay * dx) * n + az * k
        }
        if (o.kind === "draw" || o.kind === "crease") {
          const k = (o.kind === "crease" ? -Math.abs(amount) : amount) * w
          mx += ax * k
          my += ay * k
          mz += az * k
        }
        if (o.kind === "inflate") {
          mx += N[i] * amount * w
          my += N[i + 1] * amount * w
          mz += N[i + 2] * amount * w
        }
        if (o.kind === "smooth" && adj) {
          const [off, list] = adj
          let sx = 0, sy = 0, sz = 0
          const n = off[v + 1] - off[v]
          if (n) {
            for (let k = off[v]; k < off[v + 1]; k++) {
              const u = list[k] * 3
              sx += P[u]
              sy += P[u + 1]
              sz += P[u + 2]
            }
            const f = soft * 0.5 * w
            mx += (sx / n - P[i]) * f
            my += (sy / n - P[i + 1]) * f
            mz += (sz / n - P[i + 2]) * f
          }
        }
        if (o.kind === "flatten") {
          const d = dx * ax + dy * ay + dz * az
          const f = soft * 0.5 * w
          mx -= ax * d * f
          my -= ay * d * f
          mz -= az * d * f
        }
        if (o.kind === "pinch" || o.kind === "crease") {
          // Hacia el eje del trazo: se quita la componente a lo largo de la tangente
          const along = dx * tan[0] + dy * tan[1] + dz * tan[2]
          const f = soft * (o.kind === "crease" ? 0.25 : 0.35) * w
          mx -= (dx - tan[0] * along) * f
          my -= (dy - tan[1] * along) * f
          mz -= (dz - tan[2] * along) * f
        }
        P[i] += mx
        P[i + 1] += my
        P[i + 2] += mz
        if (cap > 0) {
          // Tope: por mucho que se solapen los toques (curvas cerradas, simetría junto al plano), ningún vértice
          // se aleja de donde empezó más de lo pedido. Así la altura del trazo es predecible.
          const ex = P[i] - start[i], ey = P[i + 1] - start[i + 1], ez = P[i + 2] - start[i + 2]
          const e = hypot(ex, ey, ez)
          if (e > cap) {
            const f = cap / e
            P[i] = start[i] + ex * f
            P[i + 1] = start[i + 1] + ey * f
            P[i + 2] = start[i + 2] + ez * f
          }
        }
        touched[v] = 1
        const mv = hypot(mx, my, mz)
        if (mv > moved) moved = mv
      }
      drift += moved
    }
  }
  run(o.path)
  if (other) run(other)
  return finish(m, P, start, touched, dabs)
}

/**
 * Tira de la superficie por un camino, como quien saca un cuerno del barro: la punta va por él y lo de detrás se estira. `size`: la malla se
 * afina según se estira, hasta que ninguna arista pase de eso; sin él, solo se estiran las que hay.
 */
export function sculptHook(m: PolyMesh, o: { path: Vec3[]; radius: number; strength: number; falloff: Falloff; mirror: number | null; size: number | null; sharp: number; allow?: ArrayLike<number> }): SculptResult {
  let mesh = m, allow = o.allow, touched = 0, dabs = 0, most = 0
  const total = o.path.slice(1).reduce((s, p, i) => s + v3.dist(p, o.path[i]), 0), step = 0.25 * o.radius, count = Math.max(1, Math.ceil(total / step))
  /** Un punto del camino, de 0 a 1. */
  const at = (u: number): Vec3 => { let left = u * total; for (let i = 0; i + 1 < o.path.length; i++) { const l = v3.dist(o.path[i], o.path[i + 1]); if (left <= l || i + 2 === o.path.length) return v3.lerp(o.path[i], o.path[i + 1], l ? Math.min(1, left / l) : 1); left -= l } return o.path[0] }
  const run = (flip: (p: Vec3) => Vec3): void => {
    for (let s = 0; s < count; s++) {
      const a = flip(at(s / count)), b = flip(at((s + 1) / count)), r = sculptGrab(mesh, { from: a, to: b, radius: o.radius * (1 - 0.35 * (s / count)), strength: o.strength, falloff: o.falloff, mirror: null, ...(allow ? { allow } : {}) })
      mesh = r.mesh
      touched = Math.max(touched, r.touched)
      dabs++
      most = Math.max(most, v3.dist(a, flip(at(0))))
      if (!o.size) continue
      const near = new Uint8Array(mesh.nf)
      for (let f = 0; f < mesh.nf; f++) for (const v of mesh.face(f)) if (v3.dist(mesh.vert(v), b) < 1.6 * o.radius) { near[f] = 1; break }
      if (!near.some((x) => x)) continue
      const fine = refine(mesh, o.size, { mask: near })
      if (allow && fine.mesh.nv > mesh.nv) { const old = allow, more = new Float64Array(fine.mesh.nv); for (let v = 0; v < mesh.nv; v++) more[v] = old[v]; for (let i = 0; i < fine.parents.length; i += 2) more[mesh.nv + i / 2] = (more[fine.parents[i]] + more[fine.parents[i + 1]]) / 2; allow = more }
      mesh = rounded(mesh, fine, o.sharp)
    }
  }
  run((p) => p)
  if (o.mirror !== null) { const axis = o.mirror; run((p) => p.map((c, i) => (i === axis ? -c : c)) as Vec3) }
  return { mesh, touched, dabs, maxMove: most }
}

/** Agarra la zona alrededor de `from` y la lleva hacia `to`, arrastrando la superficie con caída suave. */
export function sculptGrab(m: PolyMesh, o: { from: Vec3; to: Vec3; radius: number; strength: number; falloff: Falloff; mirror: number | null; allow?: ArrayLike<number> }): SculptResult {
  const P = new Float64Array(m.P)
  const start = P.slice()
  const touched = new Uint8Array(m.nv)
  let dabs = 0
  const run = (from: Vec3, to: Vec3) => {
    const d = v3.scale(v3.sub(to, from), o.strength)
    let any = false
    for (let v = 0; v < m.nv; v++) {
      const i = v * 3
      // Se mide sobre las posiciones originales para que la simetría no arrastre dos veces la costura
      const dist = hypot(start[i] - from[0], start[i + 1] - from[1], start[i + 2] - from[2])
      if (dist >= o.radius) continue
      const w = weight(dist / o.radius, o.falloff) * (o.allow ? o.allow[v] : 1)
      if (!w) continue
      P[i] += d[0] * w
      P[i + 1] += d[1] * w
      P[i + 2] += d[2] * w
      touched[v] = 1
      any = true
    }
    if (any) dabs++
  }
  run(o.from, o.to)
  if (o.mirror !== null) {
    const axis = o.mirror
    const flip = (p: Vec3) => p.map((c, i) => (i === axis ? -c : c)) as Vec3
    run(flip(o.from), flip(o.to))
  }
  return finish(m, P, start, touched, dabs)
}

function finish(m: PolyMesh, P: Float64Array, start: Float64Array, touched: Uint8Array, dabs: number): SculptResult {
  let count = 0, maxMove = 0
  for (let v = 0; v < m.nv; v++) {
    if (!touched[v]) continue
    count++
    const d = hypot(P[v * 3] - start[v * 3], P[v * 3 + 1] - start[v * 3 + 1], P[v * 3 + 2] - start[v * 3 + 2])
    if (d > maxMove) maxMove = d
  }
  return { mesh: m.withPositions(Array.from(P)), touched: count, dabs, maxMove }
}
