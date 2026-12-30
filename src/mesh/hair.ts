// Pelo en mechones: cada uno es un cuerpo estriado que sigue una curva y acaba en punta, con hebras sueltas por encima. El cuerpo da la forma y las hebras,
// el brillo y el borde deshilachado. Un pelo hecho solo de hebras necesita cien veces más caras para tapar lo mismo.

import { type Vec3, v3 } from "../math/vec.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

export type Lock = {
  readonly path: readonly Vec3[]
  /** Metros en lo más ancho; grueso, en partes de su ancho. */
  readonly width: number; readonly thick: number
  /** Ancho en la raíz y en la punta, en partes del mayor, y dónde está lo más ancho (de 0 a 1). */
  readonly root: number; readonly tip: number; readonly belly: number
  /** Hacia dónde queda la cara ancha en la raíz. */
  readonly out: Vec3
  /** Grados que gira sobre sí mismo de la raíz a la punta. */
  readonly twist: number
  /** Hebras sueltas, y lo que se abren, en partes del ancho. */
  readonly strands: number; readonly spread: number
  readonly seed: number; readonly region: string
  /** Tramos de la raíz a la punta; sin decirlo, según lo largo que sea. Con los mismos (y las mismas hebras y semilla), dos mechones tienen los mismos vértices, vayan por donde vayan. */
  readonly segments?: number | undefined
}

const chance = (n: number): number => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const mix = (a: number, b: number, t: number): number => a + (b - a) * t, smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

/** Una curva suave por unos puntos, en `n` tramos iguales de largo. */
export function evenCurve(pts: readonly Vec3[], n: number): Vec3[] {
  const at = (i: number): Vec3 => (i < 0 ? v3.sub(v3.scale(pts[0], 2), pts[1]) : i >= pts.length ? v3.sub(v3.scale(pts[pts.length - 1], 2), pts[pts.length - 2]) : pts[i]), fine: Vec3[] = []
  const gap = (a: Vec3, b: Vec3): number => Math.max(1e-6, Math.sqrt(v3.dist(a, b))), per = 12
  for (let i = 0; i + 1 < pts.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)], t1 = gap(p0, p1), t2 = t1 + gap(p1, p2), t3 = t2 + gap(p2, p3)
    for (let k = 0; k < per; k++) {
      const t = t1 + ((t2 - t1) * k) / per, m = (a: Vec3, b: Vec3, u: number, v: number): Vec3 => v3.add(v3.scale(a, (v - t) / (v - u)), v3.scale(b, (t - u) / (v - u))), a = m(p0, p1, 0, t1), b = m(p1, p2, t1, t2), c = m(p2, p3, t2, t3)
      fine.push(m(m(a, b, 0, t2), m(b, c, t1, t3), t1, t2))
    }
  }
  fine.push([...pts[pts.length - 1]])
  const long = [0]
  for (let i = 1; i < fine.length; i++) long.push(long[i - 1] + v3.dist(fine[i], fine[i - 1]))
  const out: Vec3[] = []
  for (let k = 0, i = 0; k <= n; k++) { const d = (long[long.length - 1] * k) / n; while (i + 2 < fine.length && long[i + 1] < d) i++; const u = (d - long[i]) / Math.max(1e-12, long[i + 1] - long[i]); out.push(v3.add(fine[i], v3.scale(v3.sub(fine[i + 1], fine[i]), Math.min(1, Math.max(0, u))))) }
  return out
}

/** El ancho a `t` de la raíz, en partes del mayor. */
const girth = (l: Lock, t: number): number => Math.sqrt(Math.min(1, (t + 0.002) / 0.05)) * (t < l.belly ? mix(l.root, 1, smooth(t / l.belly)) : mix(l.tip, 1, Math.max(0, 1 - ((t - l.belly) / (1 - l.belly)) ** 1.7)))

/** Los tramos que le tocan a un mechón por su largo. */
export function segmentsOf(path: readonly Vec3[]): number {
  let far = 0
  for (let i = 1; i < path.length; i++) far += v3.dist(path[i], path[i - 1])
  return Math.max(10, Math.min(64, Math.round(far / 0.0065)))
}

export function hairMesh(locks: readonly Lock[], o: { strand: number; ridge: number }): PolyMesh {
  const b = new MeshBuilder(), SIDES = 22
  locks.forEach((l, li) => {
    const n = l.segments ?? segmentsOf(l.path), P = evenCurve(l.path, n), T = P.map((_, i) => v3.norm(v3.sub(P[Math.min(n, i + 1)], P[Math.max(0, i - 1)]))), rnd = (k: number): number => chance(l.seed * 31.7 + k)
    // Dos ejes que van con la curva sin retorcerse: `S`, a lo ancho; `O`, hacia fuera
    const O: Vec3[] = [], S: Vec3[] = []
    let u = l.out
    for (let i = 0; i <= n; i++) {
      let w = v3.sub(u, v3.scale(T[i], v3.dot(u, T[i])))
      if (v3.len(w) < 1e-5) w = v3.cross(T[i], Math.abs(T[i][0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])
      u = v3.norm(w); const a = (l.twist * Math.PI * (i / n)) / 180, s = v3.cross(T[i], u)
      O.push(v3.add(v3.scale(u, Math.cos(a)), v3.scale(s, Math.sin(a)))); S.push(v3.add(v3.scale(s, Math.cos(a)), v3.scale(u, -Math.sin(a))))
    }
    const half = l.width / 2, waves = [0, 1, 2, 3].map((k) => ({ f: 3 + Math.round(k * 2.6 + 2 * rnd(k)), p: 6.28 * rnd(k + 10), a: [0.5, 0.35, 0.25, 0.2][k] }))
    /** Un punto de la piel del mechón: `a`, alrededor (0 a un lado, 90° por fuera). */
    const skin = (i: number, a: number, lift = 0): Vec3 => {
      const t = i / n, g = girth(l, t) * half, x = Math.cos(a), y = Math.sin(a), rib = waves.reduce((s, w) => s + w.a * Math.cos(w.f * a + w.p + 1.3 * t * (w.f % 3)), 0) * o.ridge * Math.min(1, g / 0.004)
      // La sección abraza la cabeza: los bordes van más adentro que el centro
      const wide = g * (1 + rib), tall = g * l.thick * (y > 0 ? 1 : 0.6) * (1 + rib)
      return v3.add(P[i], v3.add(v3.scale(S[i], x * wide), v3.scale(O[i], y * tall - 0.28 * g * x * x + lift)))
    }
    const base = b.nv
    for (let i = 0; i < n; i++) for (let k = 0; k < SIDES; k++) b.vertex(skin(i, (2 * Math.PI * k) / SIDES))
    const tip = b.vertex(P[n]), root = b.vertex(P[0])
    for (let k = 0; k < SIDES; k++) {
      const j = (k + 1) % SIDES
      b.face([base + j, base + k, root], l.region)
      for (let i = 0; i + 1 < n; i++) { const a = base + i * SIDES; b.face([a + k, a + j, a + SIDES + j, a + SIDES + k], l.region) }
      b.face([base + (n - 1) * SIDES + k, base + (n - 1) * SIDES + j, tip], l.region)
    }
    // Hebras: triangulares, pegadas a la cara de fuera; unas pocas se despegan y asoman por los bordes y la punta
    for (let q = 0; q < l.strands; q++) {
      const r = (k: number): number => rnd(100 + q * 9 + k), a0 = Math.PI * (0.5 + 0.62 * (2 * r(0) - 1)), wild = r(1) > 0.72 ? (r(2) - 0.35) * l.spread : 0.12 * l.spread * r(2), start = 0.5 * r(3) ** 2, end = mix(0.72, 1, r(4)), steps = Math.max(6, Math.round(n * (end - start) * 0.55)), rad = o.strand * mix(0.7, 1.25, r(5)), sway = 6.28 * r(6), line: Vec3[] = []
      for (let k = 0; k <= steps; k++) {
        const t = mix(start, end, k / steps), i = Math.min(n - 1, t * n), i0 = Math.floor(i), f = i - i0, a = a0 + 0.25 * Math.sin(sway + 3 * t) * (r(7) - 0.5), lift = rad * 0.8 + l.width * 0.2 * wild * smooth((t - start) / 0.6) * (0.6 + 0.4 * Math.sin(sway + 5 * t)), p = v3.add(v3.scale(skin(i0, a, lift), 1 - f), v3.scale(skin(Math.min(n - 1, i0 + 1), a, lift), f))
        line.push(v3.add(p, v3.scale(S[i0], l.width * 0.28 * wild * smooth((t - start) / 0.7) * Math.sign(Math.cos(a0)))))
      }
      const s0 = b.nv
      for (let k = 0; k < steps; k++) {
        const d = v3.norm(v3.sub(line[k + 1], line[k])), i = Math.min(n, Math.round(mix(start, end, k / steps) * n)), x = v3.norm(v3.cross(d, O[i])), y = v3.cross(x, d), w = rad * Math.min(1, 0.35 + 6 * (k / steps)) * (1 - 0.75 * (k / steps) ** 2)
        for (let m = 0; m < 3; m++) { const g = (2 * Math.PI * m) / 3 + Math.PI / 2; b.vertex(v3.add(line[k], v3.add(v3.scale(x, w * Math.cos(g)), v3.scale(y, w * Math.sin(g))))) }
      }
      const end0 = b.vertex(line[steps])
      b.face([s0 + 2, s0 + 1, s0], l.region)
      for (let k = 0; k + 1 < steps; k++) for (let m = 0; m < 3; m++) { const j = (m + 1) % 3, a = s0 + k * 3; b.face([a + m, a + j, a + 3 + j, a + 3 + m], l.region) }
      for (let m = 0; m < 3; m++) b.face([s0 + (steps - 1) * 3 + m, s0 + (steps - 1) * 3 + ((m + 1) % 3), end0], l.region)
    }
    void li
  })
  // Las caras se han escrito mirando hacia dentro. Siempre, sea como sea la curva: si dependiera de ella, dos mechones iguales podrían salir con las caras en otro orden
  return b.build().flipped()
}
