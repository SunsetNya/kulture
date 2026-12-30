// Atlas UV automático. La IA nunca coloca islas: cuando hay que llevar una textura a una imagen (para el visor),
// este módulo despliega la malla solo. Como las texturas se evalúan en 3D, el desplegado no tiene que ser bonito,
// solo cumplir tres cosas: que ningún trozo de superficie comparta texels con otro, que la densidad sea pareja y
// que nada quede reflejado. Convenios (origen de las UV, tangentes): ver `Atlas` en src/tex/types.ts.
//
// Método: se agrupan caras vecinas que miran parecido (a menos de 45° de la cara semilla) en «cartas», cada carta
// se proyecta en plano sobre su eje, las que dejarían su caja casi vacía (un aro, un marco, un listón muy largo) se
// parten en tramos, y todas se encajan a la misma escala en un cuadrado.

import { derived } from "../core/attic.ts"
import { list } from "../core/shared.ts"
import type { PolyMesh, TriBuffers } from "../mesh/mesh.ts"
import type { Atlas } from "./types.ts"

/** Lado de referencia del empaquetado. Las UV van de 0 a 1, así que sirven para cualquier tamaño de imagen. */
export const ATLAS_SIZE = 1024
/** Margen alrededor de cada carta, en píxeles del tamaño de referencia (1/256 del lado). */
const MARGIN = 4
const COS_LIMIT = Math.cos((45 * Math.PI) / 180)
/** En algo rugoso (roca, corteza) manda hacia dónde mira la zona y no cada carita; pero ninguna se tumba más de 66° en su carta. */
const TILT = 0.4
/** Solo en mallas con al menos estas caras: en una pieza de pocas, cada una cuenta. */
const DENSE = 1000
/** Con más cartas que estas se colocan por filas: encajarlas de una en una tardaría más de lo que gana. */
const SNUG = 4000

type Chart = { faces: number[]; a: number[]; u: number[]; v: number[]; minU: number; maxV: number; w: number; h: number; x: number; y: number }

/** Despliega una malla. `tri` = trianglesOf(mesh, smooth): las UV salen por esquina, alineadas con sus triángulos. */
export function buildAtlas(mesh: PolyMesh, tri: TriBuffers): Atlas {
  const nf = mesh.nf, nt = tri.triFace.length
  const out: Atlas = { size: ATLAS_SIZE, uv: list(Float32Array, nt * 6), tangent: new Float32Array(0), triChart: new Uint32Array(nt), charts: 0, texelsPerMeter: 0, used: 0 }
  if (!nf || !nt) return out
  const N = mesh.faceNormals(), P = mesh.P, FO = mesh.FO, FV = mesh.FV, dense = nf >= DENSE
  const area = new Float64Array(nf)
  let total = 0
  for (let f = 0; f < nf; f++) {
    area[f] = mesh.faceArea(f)
    total += area[f]
  }
  // Vecinas de cada cara (por aristas compartidas)
  const deg = new Uint32Array(nf + 1)
  const pairs: number[] = []
  for (const faces of mesh.edges().values())
    if (faces.length === 2 && faces[0] !== faces[1]) {
      pairs.push(faces[0], faces[1])
      deg[faces[0] + 1]++
      deg[faces[1] + 1]++
    }
  for (let f = 0; f < nf; f++) deg[f + 1] += deg[f]
  const fill = deg.slice(0, nf), adj = new Uint32Array(pairs.length)
  for (let i = 0; i < pairs.length; i += 2) {
    adj[fill[pairs[i]]++] = pairs[i + 1]
    adj[fill[pairs[i + 1]]++] = pairs[i]
  }

  // Triángulos de cada cara (toTriangles los emite en orden de cara) y su normal sin normalizar
  const faceTri = new Uint32Array(nf + 1)
  for (let t = 0; t < nt; t++) faceTri[tri.triFace[t] + 1]++
  for (let f = 0; f < nf; f++) faceTri[f + 1] += faceTri[f]
  const TNX = new Float64Array(nt * 3), { corner: C, P: Q } = tri
  for (let t = 0; t < nt; t++) {
    const p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3
    const ax = Q[q] - Q[p], ay = Q[q + 1] - Q[p + 1], az = Q[q + 2] - Q[p + 2], bx = Q[r] - Q[p], by = Q[r + 1] - Q[p + 1], bz = Q[r + 2] - Q[p + 2]
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx
    const l = Math.hypot(x, y, z)
    // Un triángulo sin área no decide nada: se da por bueno
    TNX[t * 3] = l > 1e-18 ? x / l : NaN
    TNX[t * 3 + 1] = l > 1e-18 ? y / l : NaN
    TNX[t * 3 + 2] = l > 1e-18 ? z / l : NaN
  }

  // Hacia dónde mira cada zona: la media con las vecinas que miran parecido. En un canto vivo no mezcla los dos lados
  let Z = N
  for (let turn = 0; dense && turn < 3; turn++) {
    const next = new Float64Array(nf * 3)
    for (let f = 0; f < nf; f++) {
      const i = f * 3
      let x = N[i] * area[f], y = N[i + 1] * area[f], z = N[i + 2] * area[f]
      for (let k = deg[f]; k < deg[f + 1]; k++) {
        const g = adj[k], j = g * 3
        if (N[i] * N[j] + N[i + 1] * N[j + 1] + N[i + 2] * N[j + 2] > 0.64) (x += Z[j] * area[g]), (y += Z[j + 1] * area[g]), (z += Z[j + 2] * area[g])
      }
      const l = Math.hypot(x, y, z)
      next[i] = l > 0 ? x / l : N[i]
      next[i + 1] = l > 0 ? y / l : N[i + 1]
      next[i + 2] = l > 0 ? z / l : N[i + 2]
    }
    Z = next
  }

  // ---- cartas: crecimiento desde las caras más grandes
  const order = Array.from({ length: nf }, (_, i) => i).sort((p, q) => area[q] - area[p])
  const chartOf = new Int32Array(nf).fill(-1)
  const charts: Chart[] = []
  const cell = Math.sqrt(total / nf) || 1e-6
  for (const seed of order) {
    if (chartOf[seed] >= 0) continue
    // La semilla, si la zona mira casi a donde ella; si no, su propia normal, que nada quede de espaldas
    const own = N[seed * 3] * Z[seed * 3] + N[seed * 3 + 1] * Z[seed * 3 + 1] + N[seed * 3 + 2] * Z[seed * 3 + 2] > 0.8 ? Z : N, a = [own[seed * 3], own[seed * 3 + 1], own[seed * 3 + 2]]
    if (!(Math.hypot(a[0], a[1], a[2]) > 0.5)) {
      // Cara sin área: va sola y no ocupará sitio
      a[0] = 0
      a[1] = 0
      a[2] = 1
    }
    // Base cualquiera perpendicular al eje (se girará al empaquetar)
    const ref = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
    let u = [ref[1] * a[2] - ref[2] * a[1], ref[2] * a[0] - ref[0] * a[2], ref[0] * a[1] - ref[1] * a[0]]
    const ul = Math.hypot(u[0], u[1], u[2])
    u = [u[0] / ul, u[1] / ul, u[2] / ul]
    const v = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]]
    const id = charts.length
    const chart: Chart = { faces: [], a, u, v, minU: 0, maxV: 0, w: 0, h: 0, x: 0, y: 0 }
    // Rejilla de profundidades: evita que dos zonas de la misma carta caigan una encima de otra al proyectar
    // (un muelle, una espiral): una cara no entra si donde cae ya hay superficie a otra profundidad
    const depth = new Map<number, number>()
    const claim = (f: number, write: boolean): boolean => {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
      const s = FO[f], e = FO[f + 1]
      for (let k = s; k < e; k++) {
        const i = FV[k] * 3
        const pu = P[i] * u[0] + P[i + 1] * u[1] + P[i + 2] * u[2], pv = P[i] * v[0] + P[i + 1] * v[1] + P[i + 2] * v[2]
        if (pu < u0) u0 = pu
        if (pu > u1) u1 = pu
        if (pv < v0) v0 = pv
        if (pv > v1) v1 = pv
      }
      // Profundidad del plano de la cara en cada celda (no la media de la cara: en una pendiente engañaría)
      const i0v = FV[s] * 3
      const nu = N[f * 3] * u[0] + N[f * 3 + 1] * u[1] + N[f * 3 + 2] * u[2], nv = N[f * 3] * v[0] + N[f * 3 + 1] * v[1] + N[f * 3 + 2] * v[2]
      let na = N[f * 3] * a[0] + N[f * 3 + 1] * a[1] + N[f * 3 + 2] * a[2]
      if (na < 0.3) na = 0.3
      const pu0 = P[i0v] * u[0] + P[i0v + 1] * u[1] + P[i0v + 2] * u[2], pv0 = P[i0v] * v[0] + P[i0v + 1] * v[1] + P[i0v + 2] * v[2], pa0 = P[i0v] * a[0] + P[i0v + 1] * a[1] + P[i0v + 2] * a[2]
      // Dos caras vecinas se separan como mucho una celda por cada lado dentro de la misma celda (pendiente ≤ 45°)
      const tol = 2.5 * cell
      const i0 = Math.floor(u0 / cell), i1 = Math.floor(u1 / cell), j0 = Math.floor(v0 / cell), j1 = Math.floor(v1 / cell)
      // Las caras enormes se comprueban a saltos: basta una muestra de celdas
      const step = Math.max(1, Math.ceil(Math.sqrt(((i1 - i0 + 1) * (j1 - j0 + 1)) / 1024)))
      for (let j = j0; j <= j1; j += step)
        for (let i = i0; i <= i1; i += step) {
          const key = (i + 1048576) * 2097152 + (j + 1048576)
          const d = pa0 - (nu * ((i + 0.5) * cell - pu0) + nv * ((j + 0.5) * cell - pv0)) / na
          const have = depth.get(key)
          if (write) {
            if (have === undefined) depth.set(key, d)
          } else if (have !== undefined && Math.abs(have - d) > tol) return false
        }
      return true
    }
    /** Ningún triángulo de la cara puede quedar de espaldas al eje (una cara alabeada lo haría salir reflejado). */
    const faces = (f: number): boolean => {
      for (let t = faceTri[f]; t < faceTri[f + 1]; t++) if (TNX[t * 3] * a[0] + TNX[t * 3 + 1] * a[1] + TNX[t * 3 + 2] * a[2] < 0.15) return false
      return true
    }
    const queue = [seed]
    chartOf[seed] = id
    claim(seed, true)
    for (let q = 0; q < queue.length; q++) {
      const f = queue[q]
      chart.faces.push(f)
      for (let k = deg[f]; k < deg[f + 1]; k++) {
        const g = adj[k]
        if (chartOf[g] >= 0 || !(area[g] > 0)) continue
        if (Z[g * 3] * a[0] + Z[g * 3 + 1] * a[1] + Z[g * 3 + 2] * a[2] < COS_LIMIT || N[g * 3] * a[0] + N[g * 3 + 1] * a[1] + N[g * 3 + 2] * a[2] < (dense ? TILT : COS_LIMIT)) continue
        if (!faces(g) || !claim(g, false)) continue
        chartOf[g] = id
        claim(g, true)
        queue.push(g)
      }
    }
    charts.push(chart)
  }

  // ---- cada carta: se gira para que su rectángulo sea lo más pequeño posible (girar sí, reflejar nunca)
  const fit = (c: Chart): void => {
    // Los puntos de fuera bastan para la caja; con todos sale lo mismo
    const pts: number[] = []
    for (const f of c.faces)
      for (let k = FO[f]; k < FO[f + 1]; k++) {
        const i = FV[k] * 3
        pts.push(P[i] * c.u[0] + P[i + 1] * c.u[1] + P[i + 2] * c.u[2], P[i] * c.v[0] + P[i + 1] * c.v[1] + P[i + 2] * c.v[2])
      }
    const box = (ang: number): [number, number, number, number] => {
      const cs = Math.cos(ang), sn = Math.sin(ang)
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i] * cs + pts[i + 1] * sn, y = -pts[i] * sn + pts[i + 1] * cs
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
      return [x0, x1, y0, y1]
    }
    let best = Infinity, ang = 0
    for (let step = 0; step < 6; step++) {
      const [x0, x1, y0, y1] = box((step * 15 * Math.PI) / 180), ar = (x1 - x0) * (y1 - y0)
      if (ar < best - 1e-12) (best = ar), (ang = (step * 15 * Math.PI) / 180)
    }
    let [x0, x1, y0, y1] = box(ang)
    // Tumbada (más ancha que alta) llena mejor las filas; si sale de pie, se gira otros 90°
    if (y1 - y0 > x1 - x0) [x0, x1, y0, y1] = box((ang += Math.PI / 2))
    const cs = Math.cos(ang), sn = Math.sin(ang), { u, v } = c
    c.u = [u[0] * cs + v[0] * sn, u[1] * cs + v[1] * sn, u[2] * cs + v[2] * sn]
    c.v = [-u[0] * sn + v[0] * cs, -u[1] * sn + v[1] * cs, -u[2] * sn + v[2] * cs]
    c.minU = x0
    c.maxV = y1
    c.w = Math.max(0, x1 - x0)
    c.h = Math.max(0, y1 - y0)
  }
  for (const c of charts) fit(c)

  // ---- las que dejan su caja casi vacía, o no caben a lo largo, se parten por la mitad mientras se gane sitio
  const guess = (0.75 * ATLAS_SIZE) / Math.sqrt(total || 1), edge = (2 * MARGIN) / guess, room = (0.5 * ATLAS_SIZE) / guess, cost = (c: Chart): number => (c.w + edge) * (c.h + edge)
  /** ¿Comparten una arista? */
  const touch = (f: number, g: number): boolean => {
    for (let k = deg[f]; k < deg[f + 1]; k++) if (adj[k] === g) return true
    return false
  }
  /** Los dos lados de una carta, y cada lado en trozos que se tocan. */
  const halves = (c: Chart): Chart[] => {
    const mid = c.minU + c.w / 2, side = new Map<number, number>(), out: Chart[] = []
    for (const f of c.faces) {
      let x = 0
      for (let k = FO[f]; k < FO[f + 1]; k++) { const i = FV[k] * 3; x += P[i] * c.u[0] + P[i + 1] * c.u[1] + P[i + 2] * c.u[2] }
      side.set(f, x / (FO[f + 1] - FO[f]) < mid ? 0 : 1)
    }
    for (const f of c.faces) {
      const s = side.get(f)
      if (s === undefined) continue
      side.delete(f)
      const faces = [f]
      for (let q = 0; q < faces.length; q++) for (let k = deg[faces[q]]; k < deg[faces[q] + 1]; k++) if (side.get(adj[k]) === s) (side.delete(adj[k])), faces.push(adj[k])
      out.push({ ...c, faces })
    }
    for (const x of out) fit(x)
    return out
  }
  const split = (c: Chart, depth: number): Chart[] => {
    if (c.faces.length < 2 || depth > 9) return [c]
    let solid = 0
    for (const f of c.faces) solid += area[f]
    const long = c.w > room, hollow = solid < 0.45 * c.w * c.h
    if (!long && !hollow) return [c]
    const parts = halves(c).flatMap((x) => split(x, depth + 1))
    return parts.length > 1 && (long || parts.reduce((n, x) => n + cost(x), 0) < 0.85 * cost(c)) ? parts : [c]
  }
  const whole = charts.splice(0)
  for (const c of whole) for (const x of split(c, 0)) { for (const f of x.faces) chartOf[f] = charts.length; charts.push(x) }

  // ---- en lo rugoso, una zona puede quedar encima de otra casi a la misma altura: se pinta cada carta, y la cara que pise a otra se va a una suya
  if (dense) {
    const fine = 1.5 * guess
    let grid = new Int32Array(0)
    for (let ci = 0, n = charts.length; ci < n; ci++) {
      const c = charts[ci], out = new Set<number>()
      // Sin ninguna cara más tumbada de 45°, no pasa: ya lo ha mirado la rejilla de profundidades
      if (!c.faces.some((f) => N[f * 3] * c.a[0] + N[f * 3 + 1] * c.a[1] + N[f * 3 + 2] * c.a[2] < COS_LIMIT)) continue
      const wide = Math.ceil(c.w * fine) + 2, size = wide * (Math.ceil(c.h * fine) + 2)
      if (grid.length < size) grid = new Int32Array(size)
      else grid.fill(0, 0, size)
      const x = (i: number): number => (P[i * 3] * c.u[0] + P[i * 3 + 1] * c.u[1] + P[i * 3 + 2] * c.u[2] - c.minU) * fine, y = (i: number): number => (c.maxV - P[i * 3] * c.v[0] - P[i * 3 + 1] * c.v[1] - P[i * 3 + 2] * c.v[2]) * fine
      for (const f of c.faces) {
        // Con el origen en su primera esquina, cada triángulo de la cara
        const mine: number[] = [], x0 = x(FV[FO[f]]), y0 = y(FV[FO[f]])
        for (let k = FO[f] + 1; k + 1 < FO[f + 1] && !out.has(f); k++) {
          const x1 = x(FV[k]), y1 = y(FV[k]), x2 = x(FV[k + 1]), y2 = y(FV[k + 1]), ar = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
          if (!(Math.abs(ar) > 1e-9)) continue
          for (let j = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)), j1 = Math.max(y0, y1, y2) - 0.5; j <= j1 && !out.has(f); j++)
            for (let i = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)), i1 = Math.max(x0, x1, x2) - 0.5; i <= i1; i++) {
              const px = i + 0.5, py = j + 0.5, a = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / ar, b = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / ar
              if (a < 0 || b < 0 || a + b > 1) continue
              const key = j * wide + i, had = grid[key] - 1
              if (had < 0) (grid[key] = f + 1), mine.push(key)
              else if (had !== f && !touch(had, f)) { out.add(f); break }
            }
        }
        if (out.has(f)) for (const key of mine) grid[key] = 0
      }
      if (!out.size) continue
      c.faces = c.faces.filter((f) => !out.has(f))
      for (const f of out) {
        const solo: Chart = { ...c, faces: [f] }
        fit(solo)
        chartOf[f] = charts.length
        charts.push(solo)
      }
      fit(c)
    }
  }
  let sumArea = 0
  for (const c of charts) sumArea += c.w * c.h

  // ---- encajadas, todas a la misma escala (texels por metro), buscada por bisección. Con muchas cartas, menos margen: si no, se lo llevaría todo
  const margin = charts.length > 400 ? 2 : charts.length > 100 ? 3 : MARGIN
  const sorted = charts.map((_, i) => i).sort((p, q) => charts[q].h - charts[p].h || charts[q].w - charts[p].w)
  /** Por filas. */
  const rows = (s: number, write: boolean): boolean => {
    let x = 0, y = 0, row = 0
    for (const i of sorted) {
      const c = charts[i]
      const cw = Math.max(2, Math.ceil(c.w * s)) + 2 * margin, ch = Math.max(2, Math.ceil(c.h * s)) + 2 * margin
      if (cw > ATLAS_SIZE) return false
      if (x + cw > ATLAS_SIZE) {
        y += row
        x = 0
        row = 0
      }
      if (y + ch > ATLAS_SIZE) return false
      if (write) (c.x = x), (c.y = y)
      x += cw
      if (ch > row) row = ch
    }
    return true
  }
  /** Cada una en el sitio más bajo que haya, sobre el perfil de las que ya están: las pequeñas llenan los escalones de las grandes. */
  const skyX = new Int32Array(ATLAS_SIZE + 2), skyY = new Int32Array(ATLAS_SIZE + 2)
  const snug = (s: number, write: boolean): boolean => {
    let n = 1
    skyX[0] = skyY[0] = 0
    skyX[1] = ATLAS_SIZE
    for (const i of sorted) {
      const c = charts[i], cw = Math.max(2, Math.ceil(c.w * s)) + 2 * margin, ch = Math.max(2, Math.ceil(c.h * s)) + 2 * margin
      let at = -1, low = ATLAS_SIZE - ch + 1
      for (let k = 0; k < n && skyX[k] + cw <= ATLAS_SIZE; k++) {
        let y = 0
        for (let q = k; q < n && skyX[q] < skyX[k] + cw; q++) if (skyY[q] > y && (y = skyY[q]) >= low) break
        if (y < low) (low = y), (at = k)
      }
      if (at < 0) return false
      const x = skyX[at], end = x + cw
      if (write) (c.x = x), (c.y = low)
      // El perfil sube ahí; lo que quedaba debajo deja de contar
      let last = at
      while (last + 1 < n && skyX[last + 1] < end) last++
      const right = last + 1 <= n ? skyX[last + 1] : ATLAS_SIZE, tail = right > end ? 1 : 0, tailY = skyY[last], drop = last - at + 1, put = 1 + tail
      if (put !== drop) { skyX.copyWithin(at + put, at + drop, n + 1); skyY.copyWithin(at + put, at + drop, n + 1) }
      n += put - drop
      skyX[at] = x
      skyY[at] = low + ch
      if (tail) (skyX[at + 1] = end), (skyY[at + 1] = tailY)
      skyX[n] = ATLAS_SIZE
    }
    return true
  }
  const pack = charts.length > SNUG ? rows : snug
  let hi = sumArea > 0 ? ATLAS_SIZE / Math.sqrt(sumArea) : 1, lo = 0
  for (let i = 0; i < 40 && !pack(hi, false); i++) hi /= 2
  lo = hi
  hi *= 2
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2
    if (pack(mid, false)) lo = mid
    else hi = mid
  }
  const s = lo
  pack(s, true)

  // ---- UV por esquina
  for (let t = 0; t < nt; t++) {
    const ci = chartOf[tri.triFace[t]]
    const c = charts[ci]
    out.triChart[t] = ci
    for (let k = 0; k < 3; k++) {
      const o = C[t * 3 + k] * 3, px = Q[o], py = Q[o + 1], pz = Q[o + 2]
      out.uv[t * 6 + k * 2] = (c.x + margin + (px * c.u[0] + py * c.u[1] + pz * c.u[2] - c.minU) * s) / ATLAS_SIZE
      out.uv[t * 6 + k * 2 + 1] = (c.y + margin + (c.maxV - (px * c.v[0] + py * c.v[1] + pz * c.v[2])) * s) / ATLAS_SIZE
    }
  }
  tangentsLater(out, tri, Float64Array.from(charts.flatMap((c) => [c.u[0], c.u[1], c.u[2]])))
  out.charts = charts.length
  out.texelsPerMeter = s
  out.used = (sumArea * s * s) / (ATLAS_SIZE * ATLAS_SIZE)
  return out
}

/** Las tangentes solo las quiere quien exporta, y pesan más que las UV: se hacen si se piden. Aparte, para no quedarse con nada de lo de hacer el atlas. */
function tangentsLater(out: Atlas, tri: TriBuffers, axes: Float64Array): void {
  let tangent: Float32Array | undefined
  Object.defineProperty(out, "tangent", { enumerable: true, get: () => (tangent ??= tangentsOf(tri, out.triChart, axes)) })
}
/** Hacia dónde crece u en cada esquina, apoyado en la superficie. `axes`: esa dirección en cada carta. */
function tangentsOf(tri: TriBuffers, triChart: Uint32Array, axes: Float64Array): Float32Array {
  const { corner, N } = tri, out = new Float32Array(corner.length * 3)
  for (let i = 0; i < corner.length; i++) {
    const s = corner[i] * 3, c = triChart[(i / 3) | 0] * 3, nx = N[s], ny = N[s + 1], nz = N[s + 2], ux = axes[c], uy = axes[c + 1], uz = axes[c + 2]
    const d = ux * nx + uy * ny + uz * nz
    let x = ux - d * nx, y = uy - d * ny, z = uz - d * nz
    const l = Math.hypot(x, y, z)
    if (l > 1e-9) {
      x /= l
      y /= l
      z /= l
    } else {
      x = ux
      y = uy
      z = uz
    }
    out[i * 3] = x
    out[i * 3 + 1] = y
    out[i * 3 + 2] = z
  }
  return out
}

const cache = derived<TriBuffers, WeakRef<Atlas>>()
/** Los últimos, sujetos, y lo que pueden ocupar entre todos: al hornear se pide cada uno dos o tres veces seguidas. Guardar los de una escena entera eran cientos de megas. */
const last: Atlas[] = [], ROOM = 24e6
/** El atlas de una malla, memorizado: depende solo de la geometría, no de los materiales. Mientras alguien lo use, es siempre el mismo. */
export function atlasOf(mesh: PolyMesh, tri: TriBuffers): Atlas {
  const known = cache.get(tri)?.deref()
  if (known) return known
  const a = buildAtlas(mesh, tri), size = (x: Atlas): number => x.uv.byteLength + x.triChart.byteLength
  cache.set(tri, new WeakRef(a))
  last.push(a)
  for (let sum = last.reduce((n, x) => n + size(x), 0); sum > ROOM && last.length > 1; ) sum -= size(last.shift()!)
  return a
}
