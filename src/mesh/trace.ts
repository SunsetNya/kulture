// Ir de un punto a otro por la superficie de una malla, en línea recta: qué caras se pisan y por dónde se cruza cada arista. Y encontrar el punto de la
// superficie que está más cerca de uno, o el primero que se ve desde fuera.

import { type Vec3, v3 } from "../math/vec.ts"
import { type PolyMesh, triangulateFace } from "./mesh.ts"

/** Un sitio de la superficie: en qué cara y dónde. */
export type Place = { readonly f: number; readonly p: Vec3 }
/** Un cruce con una arista: dónde, qué parte del camino se lleva, por qué cara se llega a ella y cómo la recorre esa cara. */
export type Crossing = { p: Vec3; t: number; f: number; edge: readonly [number, number] }
type Ways = {
  /** Las caras de una arista por la que se puede pasar, o null. */
  pass: (a: number, b: number) => readonly number[] | null
  /** Caras que no se pisan. */
  shut?: (f: number) => boolean
  /** Se acaba al llegar a una cara con este vértice, que es donde está `b`. */
  end?: number
  /** Hacia dónde se mira el corte; sin él, desde fuera de la superficie. */
  view?: Vec3
}

/** Las aristas que se cruzan yendo de `a` a `b` por la superficie, en orden. null si no se llega. */
export function crossSurface(m: PolyMesh, a: Place, b: Place, { pass, shut, end, view }: Ways): Crossing[] | null {
  const out: Crossing[] = [], way = v3.sub(b.p, a.p), long = v3.len(way), up = view ?? v3.norm(v3.add(m.faceNormal(a.f), b.f >= 0 ? m.faceNormal(b.f) : [0, 0, 0])), plane = v3.cross(way, up)
  const off = (v: number): number => v3.dot(v3.sub(m.vert(v), a.p), plane) || 1e-300
  let f = a.f, last = 0, from: readonly [number, number] = [-1, -1]
  for (let guard = 0; guard < 100_000; guard++) {
    if (shut?.(f)) return null
    const vs = m.face(f)
    // En la misma cara, y sin salirse por un entrante
    if ((f === b.f || (end !== undefined && vs.includes(end))) && (long < 1e-12 || !leaves(m, f, out.length ? out[out.length - 1].p : a.p, b.p, from))) return out
    // La primera salida que avance; si se pasa justo por un vértice, la que sale por él sin avanzar
    let best = Infinity, ea = -1, eb = -1, spot: Vec3 = a.p, ahead = false
    for (let i = 0; i < vs.length; i++) {
      const x = vs[i], y = vs[(i + 1) % vs.length]
      if ((x === from[0] && y === from[1]) || (x === from[1] && y === from[0])) continue
      const dx = off(x), dy = off(y)
      if (dx > 0 === dy > 0) continue
      const p = v3.lerp(m.vert(x), m.vert(y), dx / (dx - dy)), t = v3.dot(v3.sub(p, a.p), way) / (long * long)
      if (t >= last - 1e-9 && (t > last + 1e-9 ? !ahead || t < best : !ahead && t < best)) { best = t; ea = x; eb = y; spot = p; ahead = t > last + 1e-9 }
    }
    if (ea < 0 || best > 1.5) return null
    const near = pass(ea, eb)
    if (!near) return null
    out.push({ p: spot, t: Math.min(1, Math.max(0, best)), f, edge: [ea, eb] })
    last = best
    from = [ea, eb]
    f = near[0] === f ? near[1] : near[0]
  }
  return null
}

/** ¿Se sale de una cara el tramo recto de `p` a `q`? `from`: la arista por la que se ha entrado. */
function leaves(m: PolyMesh, f: number, p: Vec3, q: Vec3, from: readonly [number, number]): boolean {
  const d = v3.sub(q, p), side = v3.cross(m.faceNormal(f), d), l2 = v3.dot(d, d), vs = m.face(f)
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i], b = vs[(i + 1) % vs.length]
    if ((a === from[0] && b === from[1]) || (a === from[1] && b === from[0])) continue
    const A = v3.sub(m.vert(a), p), B = v3.sub(m.vert(b), p), x = v3.dot(A, side), y = v3.dot(B, side)
    if (x > 0 === y > 0) continue
    const t = (v3.dot(A, d) + (v3.dot(B, d) - v3.dot(A, d)) * (x / (x - y))) / l2
    if (t > 1e-9 && t < 1 - 1e-9) return true
  }
  return false
}

/** Todos los triángulos de una malla, uno a uno: su cara y dónde empieza en P cada esquina. `skip`: las caras que no hace falta mirar. */
export function eachTriangle(m: PolyMesh, fn: (f: number, a: number, b: number, c: number) => void, skip?: (f: number) => boolean): void {
  const { FO, FV } = m, some: number[] = []
  for (let f = 0; f < m.nf; f++) {
    if (skip?.(f)) continue
    const k = FO[f]
    if (FO[f + 1] - k === 3) { fn(f, FV[k] * 3, FV[k + 1] * 3, FV[k + 2] * 3); continue }
    some.length = 0
    triangulateFace(m, f, some)
    for (let i = 0; i < some.length; i += 3) fn(f, some[i] * 3, some[i + 1] * 3, some[i + 2] * 3)
  }
}

/** El punto de la superficie más cercano a otro. */
export function nearestOn(m: PolyMesh, [px, py, pz]: Vec3): Place & { d: number } {
  const { P, FO, FV } = m
  let least = Infinity, best = -1, x = 0, y = 0, z = 0
  eachTriangle(m, (f, a, b, c) => {
    const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b] - ax, by = P[b + 1] - ay, bz = P[b + 2] - az, cx = P[c] - ax, cy = P[c + 1] - ay, cz = P[c + 2] - az, qx = px - ax, qy = py - ay, qz = pz - az
    // Coordenadas dentro del triángulo (Ericson, Real-Time Collision Detection, 5.1.5)
    const d1 = bx * qx + by * qy + bz * qz, d2 = cx * qx + cy * qy + cz * qz
    let u = 0, w = 0
    if (!(d1 <= 0 && d2 <= 0)) {
      const rx = qx - bx, ry = qy - by, rz = qz - bz, d3 = bx * rx + by * ry + bz * rz, d4 = cx * rx + cy * ry + cz * rz, sx = qx - cx, sy = qy - cy, sz = qz - cz, d5 = bx * sx + by * sy + bz * sz, d6 = cx * sx + cy * sy + cz * sz
      const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4
      if (d3 >= 0 && d4 <= d3) u = 1
      else if (vc <= 0 && d1 >= 0 && d3 <= 0) u = d1 / (d1 - d3)
      else if (d6 >= 0 && d5 <= d6) w = 1
      else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6)
      else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); u = 1 - w }
      else { const k = 1 / (va + vb + vc); u = vb * k; w = vc * k }
    }
    const hx = ax + bx * u + cx * w, hy = ay + by * u + cy * w, hz = az + bz * u + cz * w, d = (hx - px) ** 2 + (hy - py) ** 2 + (hz - pz) ** 2
    if (d < least) { least = d; best = f; x = hx; y = hy; z = hz }
  }, (f) => {
    // Su caja ya está más lejos que lo que se ha encontrado
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (let k = FO[f], end = FO[f + 1]; k < end; k++) { const o = FV[k] * 3, a = P[o], b = P[o + 1], c = P[o + 2]; if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; if (c < z0) z0 = c; if (c > z1) z1 = c }
    const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0, dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0, dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0
    return dx * dx + dy * dy + dz * dz >= least
  })
  return { f: best, p: [x, y, z], d: Math.sqrt(least) }
}

/** Lo primero que toca un rayo, o null. */
export function firstHit(m: PolyMesh, o: Vec3, d: Vec3): Place | null {
  const P = m.P
  let least = Infinity, best = -1
  eachTriangle(m, (f, a, b, c) => {
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2]
    const px = d[1] * wz - d[2] * wy, py = d[2] * wx - d[0] * wz, pz = d[0] * wy - d[1] * wx, det = ux * px + uy * py + uz * pz
    if (Math.abs(det) < 1e-300) return
    const tx = o[0] - P[a], ty = o[1] - P[a + 1], tz = o[2] - P[a + 2], u = (tx * px + ty * py + tz * pz) / det
    if (u < -1e-12 || u > 1 + 1e-12) return
    const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux, w = (d[0] * qx + d[1] * qy + d[2] * qz) / det
    if (w < -1e-12 || u + w > 1 + 1e-12) return
    const t = (wx * qx + wy * qy + wz * qz) / det
    if (t >= 0 && t < least) { least = t; best = f }
  })
  return best < 0 ? null : { f: best, p: [o[0] + d[0] * least, o[1] + d[1] * least, o[2] + d[2] * least] }
}
