// Pestañas, raya de ojos y cejas de una cabeza hecha con makeHead: hebras afiladas que nacen de su sitio en la piel y van con ella. La malla es siempre la
// misma; con otras posiciones de la cabeza (un gesto, un párpado cerrado) solo cambian de sitio sus vértices.

import { type Vec3, v3 } from "../math/vec.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"
import type { Head, Placed } from "./head.ts"

type Hair = { readonly path: readonly Vec3[]; readonly r: readonly number[]; /** Aplastada: cuánto mide de alto frente a su ancho, y hacia dónde queda plana. */ readonly flat?: number; readonly up?: Vec3 }
const chance = (n: number): number => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const mix = (a: number, b: number, t: number): number => a + (b - a) * t, smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

/** Las posiciones de unas hebras: anillos de `sides` puntos a lo largo de cada una, y su punta. */
function points(hairs: readonly Hair[], sides: number): Vec3[] {
  const out: Vec3[] = []
  for (const { path, r, flat = 1, up } of hairs) {
    let u: Vec3 = up ?? [0, 0, 1]
    path.forEach((p, i) => {
      if (i === path.length - 1) { out.push(p); return }
      const t = v3.norm(v3.sub(path[i + 1], path[Math.max(0, i - 1)])), w = v3.cross(t, u), side = v3.len(w) < 1e-6 ? v3.norm(v3.cross(t, [1, 0, 0])) : v3.norm(w)
      u = v3.cross(side, t)
      for (let k = 0; k < sides; k++) { const a = (2 * Math.PI * k) / sides; out.push(v3.add(p, v3.add(v3.scale(side, r[i] * Math.cos(a)), v3.scale(u, r[i] * flat * Math.sin(a))))) }
    })
  }
  return out
}
function skinOf(hairs: readonly Hair[], sides: number, region: (i: number) => string): PolyMesh {
  const b = new MeshBuilder()
  for (const p of points(hairs, sides)) b.vertex(p)
  let at = 0
  hairs.forEach(({ path }, h) => {
    const n = path.length - 1, tip = at + n * sides, name = region(h)
    b.face(Array.from({ length: sides }, (_, k) => at + k), name)
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) { const j = (k + 1) % sides, a = at + i * sides; b.face([a + j, a + k, a + sides + k, a + sides + j].toReversed(), name) }
    for (let k = 0; k < sides; k++) b.face([at + (n - 1) * sides + k, at + (n - 1) * sides + ((k + 1) % sides), tip], name)
    at = tip + 1
  })
  const m = b.build()
  return m.volume() < 0 ? m.flipped() : m
}

export type Attached = { readonly mesh: PolyMesh; readonly posed: (P: Placed) => Vec3[] }
const attached = (P0: Placed, sides: number, make: (P: Placed) => { hairs: Hair[]; names: string[] }): Attached => { const { hairs, names } = make(P0); return { mesh: skinOf(hairs, sides, (i) => names[i]), posed: (P) => points(make(P).hairs, sides) } }

/** Pestañas de los dos ojos. `long`: la más larga, en metros; `liner`: lo gruesa que es la raya; `wing`: lo que sale por fuera. */
export function lashes(h: Head, P0: Placed, o: { long: number; count: number; liner: number; wing: number; thick: number }): Attached {
  return attached(P0, 5, (P) => {
    const hairs: Hair[] = [], names: string[] = [], put = (x: Hair, name: string): void => void (hairs.push(x), names.push(name))
    for (const s of [1, -1] as const) {
      const go = (at: Vec3, ...d: [Vec3, number][]): Vec3 => d.reduce((p, [q, k]) => v3.add(p, v3.scale(q, k)), at)
      // La raya: un cordón aplastado sobre el borde, más grueso hacia fuera, que sigue más allá de la comisura
      const line: Vec3[] = [], r: number[] = [], M = 26
      for (let i = 0; i <= M; i++) { const u = mix(0.035, 0.995, i / M), e = h.rim(P, s, true, u); line.push(go(e.at, [e.out, 0.00012 + o.liner * 0.10 * u], [e.down, -o.liner * mix(0.08, 0.42, smooth(u))])); r.push(o.liner * mix(0.16, 0.62, smooth(u / 0.8))) }
      const e = h.rim(P, s, true, 0.985), dir = v3.norm(v3.sub(line[M], line[M - 3])), rise = v3.norm(v3.add(v3.scale(e.down, -1), v3.scale(e.out, 0.15)))
      for (const [k, thick] of [[0.35, 0.5], [0.7, 0.3], [1, 0]]) { line.push(go(line[M], [dir, o.wing * k], [rise, o.wing * 0.55 * k ** 1.5])); r.push(o.liner * thick) }
      put({ path: line, r, flat: 0.45, up: e.out }, "raya")
      for (let i = 0; i < o.count; i++) {
        const u = 0.05 + (0.96 * (i + 0.5 * chance(i + 7))) / o.count, q = h.rim(P, s, true, u), L = o.long * mix(0.42, 1, smooth((u - 0.1) / 0.75)) * mix(0.72, 1, chance(i * 3 + 1)), lean = mix(-0.25, 0.95, u) + 0.16 * (chance(i * 5 + 2) - 0.5)
        const base = go(q.at, [q.out, 0.0001], [q.down, -0.0002]), path = [0, 0.2, 0.45, 0.72, 1].map((t) => go(base, [q.out, L * (0.80 * t - 0.18 * t * t)], [q.down, L * (0.20 * t - 0.78 * t * t)], [q.along, L * lean * (0.35 * t + 0.35 * t * t)]))
        put({ path, r: [1, 0.92, 0.77, 0.46, 0].map((x) => x * o.thick) }, "pestana")
      }
      const low = Math.round(o.count * 0.5)
      for (let i = 0; i < low; i++) {
        const u = 0.3 + (0.66 * (i + 0.5 * chance(i + 31))) / low, q = h.rim(P, s, false, u), L = o.long * 0.34 * mix(0.5, 1, u) * mix(0.7, 1, chance(i * 3 + 9)), base = go(q.at, [q.out, 0.00005], [q.down, 0.0002])
        put({ path: [0, 0.3, 0.65, 1].map((t) => go(base, [q.out, L * (0.62 * t - 0.12 * t * t)], [q.down, -L * (0.15 * t + 0.62 * t * t)], [q.along, L * mix(-0.1, 0.7, u) * t])), r: [0.62, 0.54, 0.38, 0].map((x) => x * o.thick) }, "pestana")
      }
    }
    return { hairs, names }
  })
}

/** Lo mojado del ojo: el hilo de lágrima que hay donde el párpado de abajo toca el globo. */
export function tears(h: Head, P0: Placed, thick: number): Attached {
  return attached(P0, 6, (P) => {
    const hairs: Hair[] = ([1, -1] as const).map((s) => {
      const path: Vec3[] = [], r: number[] = [], n = 30, O: Vec3 = [s * h.ball.at[0], h.ball.at[1], h.ball.at[2]]
      for (let i = 0; i <= n; i++) { const u = mix(0.1, 0.97, i / n), e = h.rim(P, s, false, u), d = v3.norm(v3.sub(e.at, O)); path.push(v3.add(v3.add(O, v3.scale(d, h.ball.r + thick * 0.35)), v3.scale(e.down, -thick * 0.9))); r.push(thick * Math.sqrt(Math.max(0, Math.sin(Math.PI * (i / n))))) }
      r[n] = 0
      return { path, r }
    })
    return { hairs, names: ["lagrima", "lagrima"] }
  })
}

/** Cejas: hebras a lo largo de una línea [x, z] (de dentro afuera, en metros), con lo que mide de alto en cada punto. */
export function brows(h: Head, P0: Placed, o: { line: readonly (readonly [number, number, number])[]; count: number; long: number; thick: number }): Attached {
  const n = o.line.length, at = (u: number): [number, number, number] => { const x = Math.min(0.99999, Math.max(0, u)) * (n - 1), i = Math.floor(x), t = x - i, p = (k: number) => o.line[Math.max(0, Math.min(n - 1, k))], c = (k: 0 | 1 | 2): number => { const [a, b, q, d] = [p(i - 1)[k], p(i)[k], p(i + 1)[k], p(i + 2)[k]]; return b + 0.5 * t * (q - a + t * (2 * a - 5 * b + 4 * q - d + t * (3 * (b - q) + d - a))) }; return [c(0), c(1), c(2)] }
  // Cada hebra se clava una vez en la cara neutra: después va con la piel
  const plan = ([1, -1] as const).flatMap((s) => Array.from({ length: o.count }, (_, i) => {
    const u = (i + chance(i + 3)) / o.count, v = 2 * chance(i * 7 + 5) - 1, [x, z, tall] = at(u), [x2, z2] = at(u + 0.03), T = Math.atan2(z2 - z, x2 - x), L = o.long * mix(0.75, 1.1, chance(i + 90)) * mix(0.8, 1, smooth(u / 0.2)) * mix(1, 0.62, smooth((u - 0.7) / 0.3)), tilt = T + mix(0.75, 0.05, smooth(u / 0.35)) - 0.38 * v * smooth(u / 0.25)
    const x0 = x - Math.sin(T) * v * tall * 0.5, z0 = z + Math.cos(T) * v * tall * 0.5, bend = mix(-0.35, -0.1, u)
    return { r: o.thick * mix(0.75, 1.1, chance(i + 200)), lift: mix(0.0003, 0.0009, chance(i + 400)), pins: [0, 0.3, 0.65, 1].map((t) => { const a = tilt + bend * t, p = h.touch(s * (x0 + Math.cos(a) * L * t), z0 + Math.sin(a) * L * t); return h.pin(p ?? [s * x0, -0.08, z0]) }) }
  }))
  return attached(P0, 4, (P) => ({ hairs: plan.map(({ r, lift, pins }) => ({ path: pins.map((q, k) => h.at(P, q, [0.00002, lift * 0.7, lift, lift * 0.8][k])), r: [r, r, r * 0.65, 0] })), names: plan.map(() => "ceja") }))
}
