// Formas hechas con siluetas (outline.ts): sólidos extruidos con el canto redondeado, perfiles que recorren un
// camino con sus esquinas a inglete, y transiciones entre secciones distintas.

import { type Vec3, v3 } from "../math/vec.ts"
import { type PolyMesh, MeshBuilder } from "./mesh.ts"
import { orientOutward } from "./edit.ts"
import { type P2, type Region, flaws, offsetLoop, matchLoop, resampleLoop, triangulateRegion } from "./outline.ts"

const loopsOf = (r: Region) => [r.outer, ...r.holes]

/** ¿Se puede meter la silueta `d` sin que se cruce consigo misma? */
function fits(r: Region, d: number): boolean {
  const loops = loopsOf(r), moved = loops.map((l) => offsetLoop(l, d)), limit = (d * 0.995) ** 2
  for (let a = 0; a < loops.length; a++) {
    const l = loops[a], q = moved[a], n = l.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      if ((l[j][0] - l[i][0]) * (q[j][0] - q[i][0]) + (l[j][1] - l[i][1]) * (q[j][1] - q[i][1]) < 0) return false
    }
    // Ningún punto metido queda más cerca de otra pared que de la suya
    for (let i = 0; i < n; i++)
      for (let b = 0; b < loops.length; b++) {
        const w = loops[b], m = w.length
        for (let k = 0; k < m; k++) {
          if (a === b && (k === i || (k + 1) % m === i)) continue
          const p = w[k], s = w[(k + 1) % m], ex = s[0] - p[0], ey = s[1] - p[1], px = q[i][0] - p[0], py = q[i][1] - p[1]
          const t = Math.min(1, Math.max(0, (px * ex + py * ey) / (ex * ex + ey * ey || 1))), dx = px - ex * t, dy = py - ey * t
          if (dx * dx + dy * dy < limit) return false
        }
      }
  }
  return true
}

/** Une dos contornos con la misma cantidad de puntos (los dos antihorarios vistos desde donde se avanza hacia el ojo). */
function skin(b: MeshBuilder, low: number[], high: number[], region: string): void {
  for (let i = 0; i < low.length; i++) {
    const j = (i + 1) % low.length
    b.face([low[i], low[j], high[j], high[i]], region)
  }
}
/** Tapa una región: una sola cara si no tiene agujeros, triángulos si los tiene. `ids`, sus vértices contorno a contorno. Dice si ha quedado entera. */
function cap(b: MeshBuilder, r: Region, ids: number[], region: string, back: boolean): boolean {
  if (!r.holes.length) {
    b.face(back ? ids.toReversed() : ids, region)
    return true
  }
  const t = triangulateRegion(r)
  for (let i = 0; i < t.length; i += 3) b.face(back ? [ids[t[i + 2]], ids[t[i + 1]], ids[t[i]]] : [ids[t[i]], ids[t[i + 1]], ids[t[i + 2]]], region)
  return flaws(r, t) < Infinity
}

/**
 * Silueta con grosor, centrada en Z. `bevel` redondea el canto; si no cabe en algún trazo fino se reduce ahí
 * (`reduced` dice hasta cuánto). Con `depth` 0 sale una lámina que mira a +Z. `torn`: alguna tapa no se ha podido cerrar (sus agujeros se pisan o se salen).
 */
export function extrudeOutline(regions: Region[], depth: number, opts: { bevel?: number; segments?: number; back?: boolean } = {}): { mesh: PolyMesh; reduced: number | null; torn: boolean } {
  const b = new MeshBuilder(), steps = Math.max(1, Math.round(opts.segments ?? 3))
  let reduced: number | null = null, torn = false
  for (const r of regions) {
    if (!(depth > 0)) {
      torn = !cap(b, r, loopsOf(r).flat().map(([x, y]) => b.vertex([x, y, 0])), "surface", false) || torn
      continue
    }
    let bevel = Math.min(opts.bevel ?? 0, (depth / (opts.back === false ? 1 : 2)) * 0.999)
    if (bevel > 0 && !fits(r, bevel)) {
      let lo = 0, hi = bevel
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2
        if (fits(r, mid)) lo = mid
        else hi = mid
      }
      bevel = lo
      reduced = Math.min(reduced ?? Infinity, bevel)
    }
    const h = depth / 2, levels: { z: number; inset: number }[] = []
    const edge = Array.from({ length: steps + 1 }, (_, k) => {
      const a = (k / steps) * (Math.PI / 2)
      return { z: bevel * (1 - Math.cos(a)), inset: bevel * (1 - Math.sin(a)) }
    })
    if (bevel > 0 && opts.back !== false) levels.push(...edge.map((e) => ({ z: -h + e.z, inset: e.inset })))
    else levels.push({ z: -h, inset: 0 })
    const flat = levels.length - 1
    if (bevel > 0) levels.push(...edge.toReversed().map((e) => ({ z: h - e.z, inset: e.inset })))
    else levels.push({ z: h, inset: 0 })
    const loops = loopsOf(r)
    const at = levels.map((l) => loops.map((loop) => (l.inset > 1e-12 ? offsetLoop(loop, l.inset) : loop)))
    const ids = at.map((ls, i) => ls.map((loop) => loop.map(([x, y]) => b.vertex([x, y, levels[i].z]))))
    for (let i = 0; i + 1 < ids.length; i++) ids[i].forEach((low, k) => skin(b, low, ids[i + 1][k], i === flat ? (k ? "hole" : "side") : "bevel"))
    const top = at[at.length - 1], bottom = at[0]
    const lid = cap(b, { outer: top[0], holes: top.slice(1) }, ids[ids.length - 1].flat(), "top", false), base = cap(b, { outer: bottom[0], holes: bottom.slice(1) }, ids[0].flat(), "bottom", true)
    torn ||= !lid || !base
  }
  return { mesh: b.build(), reduced, torn }
}

// ---------------------------------------------------------------- caminos

/** Lo que se sabe de un camino al hacerlo: con qué dirección exacta pasa por cada punto (null si es una esquina) y dónde queda cada uno de los puntos de los que sale. */
export type PathTrace = { dirs: (Vec3 | null)[]; marks: number[] }

/** Curva suave que pasa por los puntos (Catmull-Rom centrípeta), `n` tramos entre cada dos. */
export function smoothPath(pts: Vec3[], n: number, closed = false, trace?: PathTrace): Vec3[] {
  const m = pts.length
  if (m < 3 || n < 2) return pts
  const get = (i: number): Vec3 => {
    if (closed) return pts[((i % m) + m) % m]
    // Más allá de los extremos se sigue la misma curva, reflejada
    if (i < 0) return v3.sub(v3.scale(pts[0], 2), pts[1])
    return i >= m ? v3.sub(v3.scale(pts[m - 1], 2), pts[m - 2]) : pts[i]
  }
  const mix = (p: Vec3, q: Vec3, u: number, v: number, t: number): Vec3 => v3.add(v3.scale(p, (v - t) / (v - u)), v3.scale(q, (t - u) / (v - u)))
  const out: Vec3[] = []
  for (let i = 0; i < (closed ? m : m - 1); i++) {
    const a = get(i - 1), b = get(i), c = get(i + 1), d = get(i + 2)
    const gap = (p: Vec3, q: Vec3) => Math.max(1e-6, Math.sqrt(v3.dist(p, q)))
    const t1 = gap(a, b), t2 = t1 + gap(b, c), t3 = t2 + gap(c, d)
    trace?.marks.push(out.length)
    for (let k = 0; k < (closed || i < m - 2 || !trace ? n : n + 1); k++) {
      const t = t1 + ((t2 - t1) * k) / n
      const x = mix(a, b, 0, t1, t), y = mix(b, c, t1, t2, t), z = mix(c, d, t2, t3, t), l = mix(x, y, 0, t2, t), r = mix(y, z, t1, t3, t)
      if (k < n) out.push(mix(l, r, t1, t2, t))
      if (!trace) continue
      // La derivada de esa misma cuenta, paso a paso
      const slope = (p: Vec3, q: Vec3, dp: Vec3, dq: Vec3, u: number, v: number): Vec3 => v3.add(v3.scale(v3.sub(q, p), 1 / (v - u)), mix(dp, dq, u, v, t))
      const O: Vec3 = [0, 0, 0], dx = slope(a, b, O, O, 0, t1), dy = slope(b, c, O, O, t1, t2), dz = slope(c, d, O, O, t2, t3)
      trace.dirs.push(v3.norm(slope(l, r, slope(x, y, dx, dy, 0, t2), slope(y, z, dy, dz, t1, t3), t1, t2)))
    }
  }
  if (!closed) {
    trace?.marks.push(out.length)
    out.push(pts[m - 1])
  }
  return out
}

/** Cambia cada esquina del camino por un arco de radio `radius` (o el mayor que quepa). */
export function roundPath(pts: Vec3[], radius: number, closed = false, steps = 8, trace?: PathTrace): Vec3[] {
  const m = pts.length, out: Vec3[] = []
  if (m < 3 || !(radius > 0)) return pts
  for (let i = 0; i < m; i++) {
    const p = pts[i], first = out.length
    if (!closed && (i === 0 || i === m - 1)) {
      out.push(p)
      trace?.marks.push(first)
      trace?.dirs.push(null)
      continue
    }
    const a = pts[(i + m - 1) % m], c = pts[(i + 1) % m]
    const u = v3.norm(v3.sub(a, p)), w = v3.norm(v3.sub(c, p)), cos = v3.dot(u, w)
    if (cos < -0.9999) {
      out.push(p)
      trace?.marks.push(first)
      trace?.dirs.push(null)
      continue
    }
    // Distancia de la esquina al principio del arco; nunca más de media arista (entera si el vecino es un extremo)
    const half = Math.acos(Math.min(1, Math.max(-1, cos))) / 2
    const room = (q: Vec3, end: boolean) => v3.dist(q, p) * (end ? 0.999 : 0.499)
    const cut = Math.min(radius / Math.tan(half), room(a, !closed && i === 1), room(c, !closed && i === m - 2)), r = cut * Math.tan(half)
    const mid = v3.norm(v3.add(u, w)), centre = v3.add(p, v3.scale(mid, r / Math.sin(half)))
    const from = v3.sub(v3.add(p, v3.scale(u, cut)), centre), to = v3.sub(v3.add(p, v3.scale(w, cut)), centre)
    const turn = Math.PI - 2 * half, n = Math.max(2, Math.ceil((turn / (Math.PI / 2)) * steps)), s = Math.sin(turn)
    trace?.marks.push(first + n / 2)
    for (let k = 0; k <= n; k++) {
      const t = k / n
      out.push(v3.add(centre, v3.add(v3.scale(from, Math.sin((1 - t) * turn) / s), v3.scale(to, Math.sin(t * turn) / s))))
      trace?.dirs.push(v3.norm(v3.add(v3.scale(from, -Math.cos((1 - t) * turn)), v3.scale(to, Math.cos(t * turn)))))
    }
  }
  return out
}

/** Un vector girado `a` radianes alrededor de otro (de largo 1). */
export const turnAbout = (v: Vec3, k: Vec3, a: number): Vec3 => {
  const c = Math.cos(a), s = Math.sin(a)
  return v3.add(v3.add(v3.scale(v, c), v3.scale(v3.cross(k, v), s)), v3.scale(k, v3.dot(k, v) * (1 - c)))
}

/**
 * Perfil que recorre un camino. En el perfil, X es la derecha de quien avanza y Y es arriba (`up`). Las esquinas van a
 * inglete, como en un marco. Si el camino llega a ponerse vertical, el perfil gira lo mínimo en vez de seguir a `up`. Con
 * `ups`, un «arriba» por tramo ya decidido.
 */
export function sweepOutline(regions: Region[], path: Vec3[], opts: { closed?: boolean; up?: Vec3; ups?: Vec3[]; twist?: number; scale?: (t: number) => number; caps?: boolean } = {}): PolyMesh {
  const n = path.length, closed = !!opts.closed, segs = closed ? n : n - 1, up = v3.norm(opts.up ?? [0, 0, 1])
  const dir = Array.from({ length: segs }, (_, i) => v3.norm(v3.sub(path[(i + 1) % n], path[i])))
  const facing = (d: Vec3, ref: Vec3): Vec3 => v3.norm(v3.sub(ref, v3.scale(d, v3.dot(ref, d))))
  const upright = dir.every((d) => Math.abs(v3.dot(d, up)) < 0.95)
  // «Arriba» del perfil en cada tramo
  const V: Vec3[] = []
  if (opts.ups) dir.forEach((d, i) => V.push(facing(d, opts.ups![i])))
  else if (upright) for (const d of dir) V.push(facing(d, up))
  else {
    const side = Math.abs(v3.dot(dir[0], up)) < 0.95 ? up : Math.abs(dir[0][1]) < 0.9 ? ([0, 1, 0] as Vec3) : ([1, 0, 0] as Vec3)
    V.push(facing(dir[0], side))
    const carry = (v: Vec3, a: Vec3, b: Vec3): Vec3 => {
      const axis = v3.cross(a, b), s = v3.len(axis)
      return s < 1e-9 ? v : facing(b, turnAbout(v, v3.scale(axis, 1 / s), Math.atan2(s, v3.dot(a, b))))
    }
    for (let i = 1; i < segs; i++) V.push(carry(V[i - 1], dir[i - 1], dir[i]))
    if (closed) {
      // Lo que falta para cerrar se reparte por todo el recorrido
      const last = carry(V[segs - 1], dir[segs - 1], dir[0]), miss = Math.atan2(v3.dot(v3.cross(last, V[0]), dir[0]), v3.dot(last, V[0]))
      for (let i = 0; i < segs; i++) V[i] = turnAbout(V[i], dir[i], (miss * i) / segs)
    }
  }
  const acc = [0]
  for (let i = 0; i < segs; i++) acc.push(acc[i] + v3.dist(path[i], path[(i + 1) % n]))
  const total = acc[segs] || 1, twist = ((opts.twist ?? 0) * Math.PI) / 180

  const b = new MeshBuilder()
  for (const r of regions) {
    const pts = loopsOf(r).flat()
    const rings: number[][] = []
    for (let i = 0; i < n; i++) {
      const t = acc[i] / total, k = opts.scale ? opts.scale(t) : 1, a = twist * t, cos = Math.cos(a) * k, sin = Math.sin(a) * k
      const before = closed || i > 0 ? (i + segs - 1) % segs : -1, after = closed || i < n - 1 ? i % segs : -1
      const cut = before >= 0 && after >= 0 ? v3.norm(v3.add(dir[before], dir[after])) : dir[Math.max(before, after)]
      const place = (s: number, x: number, y: number): Vec3 => {
        const w = v3.add(v3.scale(v3.cross(dir[s], V[s]), x), v3.scale(V[s], y))
        return v3.add(w, v3.scale(dir[s], -v3.dot(w, cut) / Math.max(0.25, v3.dot(dir[s], cut))))
      }
      if (k < 1e-9) {
        rings.push(new Array(pts.length).fill(b.vertex(path[i])))
        continue
      }
      rings.push(pts.map(([px, py]) => {
        const x = px * cos - py * sin, y = px * sin + py * cos
        const w = before < 0 ? place(after, x, y) : after < 0 ? place(before, x, y) : v3.scale(v3.add(place(before, x, y), place(after, x, y)), 0.5)
        return b.vertex(v3.add(path[i], w))
      }))
    }
    for (let i = 0; i < segs; i++) {
      const low = rings[i], high = rings[(i + 1) % n]
      let base = 0
      loopsOf(r).forEach((loop, h) => {
        skin(b, high.slice(base, base + loop.length), low.slice(base, base + loop.length), h ? "hole" : "side")
        base += loop.length
      })
    }
    if (!closed && opts.caps !== false) {
      if (new Set(rings[0]).size > 2) cap(b, r, rings[0], "start", false)
      if (new Set(rings[n - 1]).size > 2) cap(b, r, rings[n - 1], "end", true)
    }
  }
  return b.build()
}

export type Section = { outline: P2[]; at: Vec3; rotate: Vec3; scale: [number, number] }

/** Piel que pasa por varias secciones cerradas, en orden. `steps` tramos entre cada dos, con curva suave si hay tres o más. */
export function loftSections(sections: Section[], opts: { segments: number; steps: number; caps?: boolean; closed?: boolean }): PolyMesh {
  const n = opts.segments, m = sections.length, b = new MeshBuilder()
  const flat: P2[][] = []
  // Todas con los puntos pedidos: quien las ha calculado ya sabe cuál va con cuál. Repartirlos otra vez los correría un poco en cada una, y un canto fino saldría a dientes
  if (sections.every((s) => s.outline.length === n)) sections.forEach((s) => flat.push(s.outline))
  else sections.forEach((s, i) => flat.push(!i ? resampleLoop(s.outline, n) : s.outline === sections[i - 1].outline ? flat[i - 1] : matchLoop(flat[i - 1], s.outline)))
  const rings = sections.map((s, i) => {
    const [rx, ry, rz] = s.rotate.map((a) => (a * Math.PI) / 180)
    return flat[i].map(([x, y]) => {
      const p = turnAbout(turnAbout(turnAbout([x * s.scale[0], y * s.scale[1], 0], [1, 0, 0], rx), [0, 1, 0], ry), [0, 0, 1], rz)
      return v3.add(p, s.at)
    })
  })
  // Cada punto de la silueta sigue su propia curva; el ritmo lo marcan los centros, igual para todos
  // Entre dos siluetas distintas también hacen falta tramos: una cara de punta a punta tendría que retorcerse
  const steps = m > 2 || sections[0].outline !== sections[1].outline ? Math.max(1, opts.steps) : 1, closed = !!opts.closed
  const all: Vec3[][] = []
  if (steps === 1) all.push(...rings)
  else {
    const get = (i: number) => (closed ? rings[((i % m) + m) % m] : i < 0 ? rings[0].map((p, k) => v3.sub(v3.scale(p, 2), rings[1][k])) : i >= m ? rings[m - 1].map((p, k) => v3.sub(v3.scale(p, 2), rings[m - 2][k])) : rings[i])
    const gap = (p: Vec3[], q: Vec3[]) => Math.max(1e-6, Math.sqrt(p.reduce((s, v, k) => s + v3.dist(v, q[k]), 0) / n))
    for (let i = 0; i < (closed ? m : m - 1); i++) {
      const A = get(i - 1), B = get(i), C = get(i + 1), D = get(i + 2), t1 = gap(A, B), t2 = t1 + gap(B, C), t3 = t2 + gap(C, D)
      const mix = (p: Vec3, q: Vec3, u: number, v: number, t: number): Vec3 => v3.add(v3.scale(p, (v - t) / (v - u)), v3.scale(q, (t - u) / (v - u)))
      for (let k = 0; k < steps; k++) {
        const t = t1 + ((t2 - t1) * k) / steps
        all.push(B.map((_, j) => {
          const x = mix(A[j], B[j], 0, t1, t), y = mix(B[j], C[j], t1, t2, t), z = mix(C[j], D[j], t2, t3, t)
          return mix(mix(x, y, 0, t2, t), mix(y, z, t1, t3, t), t1, t2, t)
        }))
      }
    }
    if (!closed) all.push(rings[m - 1])
  }
  const ids = all.map((ring) => {
    const c = v3.scale(ring.reduce((s, p) => v3.add(s, p), [0, 0, 0] as Vec3), 1 / n)
    return ring.every((p) => v3.dist(p, c) < 1e-9) ? new Array<number>(n).fill(b.vertex(c)) : ring.map((p) => b.vertex(p))
  })
  for (let i = 0; i < (closed ? ids.length : ids.length - 1); i++) skin(b, ids[i], ids[(i + 1) % ids.length], "side")
  if (!closed && opts.caps !== false) {
    if (new Set(ids[0]).size > 2) b.face(ids[0].toReversed(), "start")
    if (new Set(ids[ids.length - 1]).size > 2) b.face(ids[ids.length - 1], "end")
  }
  return orientOutward(b.build()).mesh
}
