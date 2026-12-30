// Con qué forma choca un objeto que cae: la suya. Sus triángulos van en un árbol (una taza es hueca, un anillo entra en
// su eje) y sus cantos, esquinas y curvas se cubren con puntos de muestra. Dos cuerpos se tocan cuando un punto de uno
// llega a un triángulo del otro que lo mira de frente; por eso para igual una pared de un milímetro que una mesa.
//
// Dos caras planas no necesitan puntos en medio: donde se tocan siempre hay una esquina o un canto de alguna de las dos.
// Y dos cantos vivos que se cruzan se miran aparte (`links`), porque el cruce casi nunca cae en un punto de muestra.

import { type Box, type Mat4, type Vec3, m4, hypot } from "../math/vec.ts"
import { type PolyMesh, cutUp } from "../mesh/mesh.ts"
import { boxTree, soupTree } from "../query/split.ts"
import type { Tree } from "../render/bvh.ts"
import { rnd } from "../mesh/scatter.ts"

export type Shape = {
  /** Centro de masas, en los ejes en que llegaron las piezas. Todo lo demás se mide desde él. */
  center: Vec3
  mass: number
  /** Tensor de inercia respecto al centro: xx, yy, zz, xy, xz, yz. */
  inertia: Float64Array
  min: Vec3
  max: Vec3
  radius: number
  /** Lo que atraviesa de media una recta: el doble del grosor de una placa, 4/3 del radio de una bola. */
  chord: number
  /** Separación entre puntos de muestra. */
  step: number
  nodesF: Float32Array
  nodesI: Int32Array
  /** Por triángulo, en el orden del árbol: sus tres vértices (9), su normal (3), y qué aristas (3) y vértices (3) tiene. */
  tri: Float64Array
  face: Float64Array
  edge: Int32Array
  vert: Int32Array
  /** 1 = lámina abierta (una hoja, un plano): para por los dos lados. */
  open: Uint8Array
  /** Normales de aristas y vértices, que dicen sin dudas qué lado es fuera; `rim` marca las aristas de una sola cara. */
  edgeN: Float64Array
  vertN: Float64Array
  rim: Uint8Array
  /** Cantos y esquinas vivos: 1 si salen, 2 si se hunden, 0 si son suaves. */
  edgeKind: Uint8Array
  vertKind: Uint8Array
  /** ¿Tiene alguna lámina? */
  sheets: boolean
  /** Puntos de muestra: sitio, normal hacia fuera y hasta qué producto con ella vale la normal de un contacto. */
  count: number
  at: Float64Array
  out: Float64Array
  cone: Float64Array
  /** 1 = el punto está en un canto vivo o en una esquina; y 1 = es de una lámina. */
  hard: Uint8Array
  leaf: Uint8Array
  /**
   * Con qué radio rueda la superficie en cada punto y en cada triángulo: el de una bola, el de un tronco. 0 en un canto
   * vivo (sobre él se gira, no se rueda) e infinito en lo plano.
   */
  bow: Float64Array
  faceBow: Float64Array
  /** Cantos, en el orden de su árbol. LINK números: sus dos extremos, hacia dónde mira, hasta qué producto con esa dirección llega su abanico de normales, la dirección del canto y con qué radio rueda. */
  links: Float64Array
  linkTree: Tree
  /** La misma forma con los puntos más juntos, para afinar la postura final. */
  finer: () => Shape
  /**
   * Árbol de bolas sobre los puntos, en el orden en que se recorre: centro y radio de cada una (4), a cuál se salta si
   * está lejos, y qué puntos tiene (dos números; el primero es -1 si tiene otras bolas dentro).
   */
  balls: Float64Array
  skip: Int32Array
  range: Int32Array
}

export type Piece = { mesh: PolyMesh; world: Mat4 }

const DENSITY = 1000
/** Grosor con el que pesa una lámina abierta. */
const SHEET = 0.001

/** Numera las aristas: `E` da la de cada lado de cada triángulo; `A` y `B`, sus dos vértices. */
function edgesOf(T: Int32Array) {
  const n = T.length, cap = 1 << Math.ceil(Math.log2(Math.max(8, n * 2))), wrap = cap - 1
  const slot = new Int32Array(cap).fill(-1), E = new Int32Array(n), A = new Int32Array(n), B = new Int32Array(n)
  let count = 0
  for (let t = 0; t < n; t += 3)
    for (let c = 0; c < 3; c++) {
      const a = T[t + c], b = T[t + ((c + 1) % 3)], lo = a < b ? a : b, hi = a < b ? b : a
      let h = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & wrap, e = slot[h]
      while (e >= 0 && (A[e] !== lo || B[e] !== hi)) e = slot[(h = (h + 1) & wrap)]
      if (e < 0) {
        slot[h] = e = count++
        A[e] = lo
        B[e] = hi
      }
      E[t + c] = e
    }
  return { E, A, B, count }
}

type Options = {
  /** Como mucho, cuántos puntos de muestra. */
  samples?: number
  /** Separación máxima entre puntos: la de lo que va a caer encima. */
  step?: number
  /** Solo lo que toque esta caja (lo quieto puede ser una casa entera). */
  region?: Box
}

/** Unas piezas juntas y lo que se sabe de ellas sin mirar dónde van a tocarlas: es casi todo lo que cuesta su forma. */
export type Body = ReturnType<typeof bodyOf>
export function bodyOf(parts: Piece[]) {
  let nv = 0, nt = 0
  const lists = parts.map((p) => cutUp(p.mesh))
  parts.forEach((p, i) => {
    nv += p.mesh.nv
    nt += lists[i].length / 3
  })
  if (!nt) return null
  const V = new Float64Array(nv * 3), T = new Int32Array(nt * 3)
  let vo = 0, to = 0
  parts.forEach(({ mesh, world: m }, i) => {
    const L = lists[i], flip = m4.det3(m) < 0, P = mesh.P
    for (let v = 0; v < mesh.nv; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]
      for (let k = 0; k < 3; k++) V[(vo + v) * 3 + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]
    }
    for (let t = 0; t < L.length; t += 3) {
      T[to + t] = L[t] + vo
      T[to + t + 1] = L[flip ? t + 2 : t + 1] + vo
      T[to + t + 2] = L[flip ? t + 1 : t + 2] + vo
    }
    vo += mesh.nv
    to += L.length
  })

  // Trozos sueltos, por vértices compartidos
  const E = edgesOf(T), faces = new Uint8Array(E.count), root = Int32Array.from({ length: nv }, (_, i) => i)
  for (let c = 0; c < T.length; c++) if (faces[E.E[c]] < 3) faces[E.E[c]]++
  for (let e = 0; e < E.count; e++) join(root, E.A[e], E.B[e])
  const label = new Int32Array(nv).fill(-1), part = new Int32Array(nt)
  let pieces = 0
  for (let t = 0; t < nt; t++) {
    const r = find(root, T[t * 3])
    if (label[r] < 0) label[r] = pieces++
    part[t] = label[r]
  }

  // Normales y superficie de cada triángulo, y superficie y caja de cada trozo
  const N = new Float64Array(nt * 3), area = new Float64Array(nt), skin = new Float64Array(pieces), room = new Float64Array(pieces * 6).fill(Infinity)
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3, o = part[t] * 6
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], wx = V[c] - V[a], wy = V[c + 1] - V[a + 1], wz = V[c + 2] - V[a + 2]
    const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx, l = Math.sqrt(x * x + y * y + z * z)
    area[t] = l / 2
    skin[part[t]] += l / 2
    if (l > 0) {
      N[t * 3] = x / l
      N[t * 3 + 1] = y / l
      N[t * 3 + 2] = z / l
    }
    for (let k = 0; k < 3; k++) {
      room[o + k] = Math.min(room[o + k], V[a + k], V[b + k], V[c + k])
      room[o + 3 + k] = Math.min(room[o + 3 + k], -V[a + k], -V[b + k], -V[c + k])
    }
  }

  // Un trozo con agujeros pequeños para lo que es (una pata cortada donde se mete en el asiento) es macizo, y se tapan
  // para pesarlo. Con uno grande (una hoja, un vaso sin grosor) es una lámina
  type Hole = { length: number; at: Vec3; part: number }
  const holes = new Map<number, Hole>(), ring = Int32Array.from({ length: nv }, (_, i) => i), torn = new Float64Array(pieces), cut: number[] = []
  for (let c = 0; c < T.length; c++) if (faces[E.E[c]] === 1) {
    join(ring, E.A[E.E[c]], E.B[E.E[c]])
    cut.push(c)
  }
  for (const c of cut) {
    const t = (c / 3) | 0, i = T[c] * 3, j = T[t * 3 + ((c + 1) % 3)] * 3, l = hypot(V[i] - V[j], V[i + 1] - V[j + 1], V[i + 2] - V[j + 2]), k = find(ring, T[c])
    let h = holes.get(k)
    if (!h) holes.set(k, (h = { length: 0, at: [0, 0, 0], part: part[t] }))
    h.length += l
    for (let e = 0; e < 3; e++) h.at[e] += (l * (V[i + e] + V[j + e])) / 2
  }
  for (const h of holes.values()) {
    torn[h.part] += (h.length * h.length) / (4 * Math.PI)
    h.at = h.at.map((v) => v / (h.length || 1)) as Vec3
  }
  const loose = Uint8Array.from(torn, (v, p) => (v > 0.01 * skin[p] ? 1 : 0)), open = Uint8Array.from(part, (p) => loose[p])

  // Masa, centro e inercia de cada trozo: lo cerrado pesa por su volumen; las láminas, por su superficie
  const ref: Vec3 = [V[T[0] * 3], V[T[0] * 3 + 1], V[T[0] * 3 + 2]], sums = new Float64Array(pieces * 10)
  const weigh = (p: number, sheet: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void => {
    const sx = ax + bx + cx, sy = ay + by + cy, sz = az + bz + cz, o = p * 10
    const w = loose[p] ? sheet * SHEET : (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6, first = w / (loose[p] ? 3 : 4), second = w / (loose[p] ? 12 : 20)
    sums[o] += w
    sums[o + 1] += first * sx
    sums[o + 2] += first * sy
    sums[o + 3] += first * sz
    sums[o + 4] += second * (sx * sx + ax * ax + bx * bx + cx * cx)
    sums[o + 5] += second * (sy * sy + ay * ay + by * by + cy * cy)
    sums[o + 6] += second * (sz * sz + az * az + bz * bz + cz * cz)
    sums[o + 7] += second * (sx * sy + ax * ay + bx * by + cx * cy)
    sums[o + 8] += second * (sx * sz + ax * az + bx * bz + cx * cz)
    sums[o + 9] += second * (sy * sz + ay * az + by * bz + cy * cz)
  }
  const [rx, ry, rz] = ref
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3
    weigh(part[t], area[t], V[a] - rx, V[a + 1] - ry, V[a + 2] - rz, V[b] - rx, V[b + 1] - ry, V[b + 2] - rz, V[c] - rx, V[c + 1] - ry, V[c + 2] - rz)
  }
  for (const c of cut) {
    const t = (c / 3) | 0, i = T[c] * 3, j = T[t * 3 + ((c + 1) % 3)] * 3, [x, y, z] = holes.get(find(ring, T[c]))!.at
    if (!open[t]) weigh(part[t], 0, V[j] - rx, V[j + 1] - ry, V[j + 2] - rz, V[i] - rx, V[i + 1] - ry, V[i + 2] - rz, x - rx, y - ry, z - rz)
  }
  // Lo que está del revés (pasa con modelos importados) se vuelve. Pero el hueco de dentro de una pieza es un hueco
  const chords = new Float64Array(pieces), M = new Float64Array(10), sign = new Int8Array(pieces).fill(1)
  let whole = 0, solid = 0, hollow = 0
  for (let p = 0; p < pieces; p++) if (!loose[p]) whole += sums[p * 10]
  for (let p = 0; p < pieces; p++) {
    const v = sums[p * 10]
    if (!loose[p]) {
      sign[p] = whole < 0 ? -1 : 1
      if (v * sign[p] < 0) {
        let nested = false
        for (let q = 0; q < pieces && !nested; q++) nested = q !== p && !loose[q] && sums[q * 10] * sign[p] > -v * sign[p] && [0, 1, 2, 3, 4, 5].every((k) => room[q * 6 + k] < room[p * 6 + k])
        if (!nested) sign[p] = -sign[p]
      }
      chords[p] = skin[p] > 0 ? (4 * Math.abs(v)) / skin[p] : 0
      solid += v * sign[p]
      hollow += skin[p]
    }
    for (let i = 0; i < 10; i++) M[i] += sums[p * 10 + i] * sign[p]
  }
  for (let t = 0; t < nt; t++) if (sign[part[t]] < 0) for (let k = 0; k < 3; k++) N[t * 3 + k] = -N[t * 3 + k]
  const chord = hollow > 0 ? (4 * Math.max(0, solid)) / hollow : 0
  const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
  for (let c = 0; c < T.length; c++)
    for (let k = 0; k < 3; k++) {
      const x = V[T[c] * 3 + k]
      if (x < box.min[k]) box.min[k] = x
      if (x > box.max[k]) box.max[k] = x
    }
  const m0 = M[0] > 0 ? M[0] : 1e-12

  // Normales de aristas y vértices
  const edgeN = new Float64Array(E.count * 3), vertN = new Float64Array(nv * 3)
  for (let t = 0; t < nt; t++)
    for (let c = 0; c < 3; c++) {
      const e = E.E[t * 3 + c] * 3, i = T[t * 3 + c] * 3, j = T[t * 3 + ((c + 1) % 3)] * 3, l = T[t * 3 + ((c + 2) % 3)] * 3
      const ux = V[j] - V[i], uy = V[j + 1] - V[i + 1], uz = V[j + 2] - V[i + 2], wx = V[l] - V[i], wy = V[l + 1] - V[i + 1], wz = V[l + 2] - V[i + 2]
      const cos = (ux * wx + uy * wy + uz * wz) / (Math.sqrt((ux * ux + uy * uy + uz * uz) * (wx * wx + wy * wy + wz * wz)) || 1), angle = Math.acos(cos < -1 ? -1 : cos > 1 ? 1 : cos)
      for (let k = 0; k < 3; k++) {
        edgeN[e + k] += N[t * 3 + k]
        vertN[i + k] += N[t * 3 + k] * angle
      }
    }
  for (const A of [edgeN, vertN])
    for (let i = 0; i < A.length; i += 3) {
      const l = Math.sqrt(A[i] * A[i] + A[i + 1] * A[i + 1] + A[i + 2] * A[i + 2])
      if (l > 1e-9) {
        A[i] /= l
        A[i + 1] /= l
        A[i + 2] /= l
      }
    }

  // Lo cerrado que está cada canto (el menor producto entre su normal y las de sus caras) y si sale o se hunde
  const edgeDot = new Float64Array(E.count).fill(1), vertDot = new Float64Array(nv).fill(1), bulge = new Float64Array(E.count), lift = new Float64Array(nv)
  for (let t = 0; t < nt; t++) {
    if (!(area[t] > 0)) continue
    const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2]
    for (let c = 0; c < 3; c++) {
      const e = E.E[t * 3 + c], v = T[t * 3 + c], j = T[t * 3 + ((c + 1) % 3)], l = T[t * 3 + ((c + 2) % 3)]
      edgeDot[e] = Math.min(edgeDot[e], nx * edgeN[e * 3] + ny * edgeN[e * 3 + 1] + nz * edgeN[e * 3 + 2])
      vertDot[v] = Math.min(vertDot[v], nx * vertN[v * 3] + ny * vertN[v * 3 + 1] + nz * vertN[v * 3 + 2])
      for (let q = 0; q < 2; q++) {
        const w = q ? l : j, x = V[w * 3] - V[v * 3], y = V[w * 3 + 1] - V[v * 3 + 1], z = V[w * 3 + 2] - V[v * 3 + 2]
        lift[v] += (x * vertN[v * 3] + y * vertN[v * 3 + 1] + z * vertN[v * 3 + 2]) / (Math.sqrt(x * x + y * y + z * z) || 1)
        if (q) bulge[e] += x * edgeN[e * 3] + y * edgeN[e * 3 + 1] + z * edgeN[e * 3 + 2]
      }
    }
  }
  // Radio con el que rueda cada arista: lo que separa sus dos caras entre lo que giran de una a otra
  const edgeBow = new Float64Array(E.count), vertBow = new Float64Array(nv).fill(Infinity), sharp = new Uint8Array(nv)
  for (let c = 0; c < T.length; c++) {
    const e = E.E[c], a = E.A[e] * 3, b = E.B[e] * 3
    edgeBow[e] += area[(c / 3) | 0] / (hypot(V[a] - V[b], V[a + 1] - V[b + 1], V[a + 2] - V[b + 2]) || 1)
  }
  for (let e = 0; e < E.count; e++) {
    const live = faces[e] === 1 || edgeDot[e] < SHARP
    edgeBow[e] = live ? 0 : edgeDot[e] > FLAT || bulge[e] > 0 ? Infinity : edgeBow[e] / (2 * Math.acos(edgeDot[e]))
    for (const v of [E.A[e], E.B[e]]) {
      if (live) sharp[v] = 1
      else if (edgeBow[e] < vertBow[v]) vertBow[v] = edgeBow[e]
    }
  }
  // En el extremo de un tronco manda la arista larga, con la que rueda, y no el canto de su tapa
  for (let v = 0; v < nv; v++) if (sharp[v] && vertBow[v] === Infinity) vertBow[v] = 0
  // Cuánta superficie plana seguida toca cada vértice: las cosas se apoyan en los bordes de lo plano
  const plain = Int32Array.from({ length: nt }, (_, t) => t), beside = new Int32Array(E.count).fill(-1), spread = new Float64Array(nt), flat = new Float64Array(nv)
  for (let c = 0; c < T.length; c++) {
    const e = E.E[c], t = (c / 3) | 0
    if (edgeDot[e] < FLAT) continue
    if (beside[e] < 0) beside[e] = t
    else join(plain, beside[e], t)
  }
  for (let t = 0; t < nt; t++) spread[find(plain, t)] += area[t]
  for (let c = 0; c < T.length; c++) flat[T[c]] = Math.max(flat[T[c]], spread[find(plain, (c / 3) | 0)])
  const kind = (dot: Float64Array, side: Float64Array) => Uint8Array.from(dot, (d, i) => (d >= SHARP ? 0 : side[i] <= 0 ? 1 : 2))
  const rim = faces.map((k) => (k === 1 ? 1 : 0)), edgeKind = kind(edgeDot, bulge), vertKind = kind(vertDot, lift)
  const ofE = new Int32Array(E.count)
  for (let c = 0; c < T.length; c++) ofE[E.E[c]] = part[(c / 3) | 0]
  return { V, T, N, area, open, part, chords, flat, ofE, edgeBow, vertBow, E: E.E, A: E.A, B: E.B, faces, edgeN, vertN, edgeDot, vertDot, bulge, lift, ref, M, m0, chord, box, rim, edgeKind, vertKind }
}

/** La forma de unas piezas, enteras o donde diga la región. Devuelve null si ahí no tienen ningún triángulo. */
export function shapeOf(from: Piece[] | Body, opts: Options = {}): Shape | null {
  const body = Array.isArray(from) ? bodyOf(from) : from
  if (!body) return null
  const { V, T, N, area, open, edgeBow, E, edgeN, vertN, ref, M, m0, chord, box, rim, edgeKind, vertKind } = body, nt = area.length
  const center: Vec3 = opts.region ? [0, 1, 2].map((k) => (Math.max(box.min[k], opts.region!.min[k], -1e6) + Math.min(box.max[k], opts.region!.max[k], 1e6)) / 2) as Vec3 : [ref[0] + M[1] / m0, ref[1] + M[2] / m0, ref[2] + M[3] / m0]
  const gx = center[0] - ref[0], gy = center[1] - ref[1], gz = center[2] - ref[2]
  let r2 = 0
  for (let c = 0; c < T.length; c++) {
    const i = T[c] * 3, x = V[i] - center[0], y = V[i + 1] - center[1], z = V[i + 2] - center[2]
    r2 = Math.max(r2, x * x + y * y + z * z)
  }
  const xx = M[4] - m0 * gx * gx, yy = M[5] - m0 * gy * gy, zz = M[6] - m0 * gz * gz
  // Una aguja casi no opone resistencia a girar sobre sí misma y haría vibrar el cálculo: se le pone un mínimo
  const least = 0.02 * m0 * r2
  const inertia = Float64Array.of(yy + zz + least, xx + zz + least, xx + yy + least, -(M[7] - m0 * gx * gy), -(M[8] - m0 * gx * gz), -(M[9] - m0 * gy * gz)).map((v) => v * DENSITY)

  // Los triángulos que hacen falta, en el orden del árbol
  const R = opts.region, some = new Int32Array(nt), mine = new Uint8Array(nt)
  let n = 0
  for (let t = 0; t < nt; t++) {
    let hit = area[t] > 0
    if (R) for (let k = 0; k < 3 && hit; k++) {
      const a = V[T[t * 3] * 3 + k], b = V[T[t * 3 + 1] * 3 + k], c = V[T[t * 3 + 2] * 3 + k]
      if (Math.min(a, b, c) > R.max[k] || Math.max(a, b, c) < R.min[k]) hit = false
    }
    if (hit) (some[n++] = t), (mine[t] = 1)
  }
  if (!n) return null
  const soup = new Float32Array(n * 9)
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) soup[i * 9 + c * 3 + k] = V[T[some[i] * 3 + c] * 3 + k] - center[k]
  const tree = soupTree(soup), tri = new Float64Array(n * 9), face = new Float64Array(n * 3), edge = new Int32Array(n * 3), vert = new Int32Array(n * 3), sheet = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const t = some[tree.order[i]]
    sheet[i] = open[t]
    for (let c = 0; c < 3; c++) {
      edge[i * 3 + c] = E[t * 3 + c]
      vert[i * 3 + c] = T[t * 3 + c]
      face[i * 3 + c] = N[t * 3 + c]
      for (let k = 0; k < 3; k++) tri[i * 9 + c * 3 + k] = V[T[t * 3 + c] * 3 + k] - center[k]
    }
  }
  const faceBow = new Float64Array(n), bow = (e: number): number => edgeBow[e] || Infinity
  for (let i = 0; i < n; i++) faceBow[i] = Math.min(bow(edge[i * 3]), bow(edge[i * 3 + 1]), bow(edge[i * 3 + 2]))
  const raw: Raw = { ...body, mine, center, region: R }
  const o: Budget = { budget: opts.samples ?? 900, step: opts.step, flat: !R }, first = samplesOf(raw, o)
  const base = {
    center, mass: m0 * DENSITY, inertia, chord, radius: Math.sqrt(r2), min: box.min.map((v, k) => v - center[k]) as Vec3, max: box.max.map((v, k) => v - center[k]) as Vec3,
    nodesF: tree.nodesF, nodesI: tree.nodesI, tri, face, edge, vert, open: sheet, sheets: sheet.includes(1), faceBow, edgeN, vertN, rim, edgeKind, vertKind, ...linksOf(raw, edgeKind, first.steps),
  }
  // Lo curvo hecho de puntos separados se hunde un poco entre ellos: para la postura final se ponen más juntos
  let fine: Shape | undefined
  return { ...base, ...first.points, finer: () => (fine ??= { ...base, ...samplesOf(raw, { ...o, budget: o.budget * 6, steps: first.steps.map((s) => s / 2.5) }).points, finer: () => fine! }) }
}

/** De qué grupo es un elemento, y juntar dos grupos. */
function find(root: Int32Array, i: number): number {
  while (root[i] !== i) i = root[i] = root[root[i]]
  return i
}
function join(root: Int32Array, i: number, j: number): void {
  const a = find(root, i), b = find(root, j)
  if (a !== b) root[a] = b
}
/** Números por canto. */
export const LINK = 14
/**
 * Los cantos vivos que salen y los bordes de las láminas, para encontrar dónde se cruzan con los de otro cuerpo. También
 * los suaves si son largos: dos troncos cruzados se tocan a mitad de sus aristas, donde no hay ningún vértice.
 */
function linksOf(m: Raw, kind: Uint8Array, steps: Float64Array): { links: Float64Array; linkTree: Tree } {
  const { V, T, N, area, ofE, edgeBow, E, A, B, faces, edgeN, edgeDot, bulge, center, region: R } = m, list: number[] = [], out: number[] = [], rimOut = new Map<number, Vec3>()
  for (let c = 0; c < T.length; c++) {
    const e = E[c], t = (c / 3) | 0
    if (faces[e] !== 1 || !(area[t] > 0)) continue
    // Un borde mira hacia fuera de su lámina, en su mismo plano
    const i = T[c] * 3, j = T[t * 3 + ((c + 1) % 3)] * 3, x = V[j] - V[i], y = V[j + 1] - V[i + 1], z = V[j + 2] - V[i + 2], nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2], l = hypot(x, y, z) || 1
    rimOut.set(e, [(y * nz - z * ny) / l, (z * nx - x * nz) / l, (x * ny - y * nx) / l])
  }
  for (let e = 0; e < kind.length; e++) {
    const rim = rimOut.get(e)
    if (!faces[e] || (!rim && kind[e] !== 1 && (edgeDot[e] > FLAT || bulge[e] > 0))) continue
    const a = A[e] * 3, b = B[e] * 3, x = V[b] - V[a], y = V[b + 1] - V[a + 1], z = V[b + 2] - V[a + 2], l = hypot(x, y, z)
    if (!(l > 0) || (!rim && kind[e] !== 1 && l < steps[ofE[e]])) continue
    if (R && [0, 1, 2].some((k) => Math.min(V[a + k], V[b + k]) > R.max[k] || Math.max(V[a + k], V[b + k]) < R.min[k])) continue
    // El abanico de normales va de una cara a la otra; se le dan tres grados de margen
    const half = rim ? Math.PI / 2 : Math.acos(Math.min(1, edgeDot[e])), n = rim ?? [edgeN[e * 3], edgeN[e * 3 + 1], edgeN[e * 3 + 2]]
    list.push(e)
    out.push(V[a] - center[0], V[a + 1] - center[1], V[a + 2] - center[2], V[b] - center[0], V[b + 1] - center[1], V[b + 2] - center[2], n[0], n[1], n[2], Math.cos(Math.min(Math.PI, half + 0.05)), x / l, y / l, z / l, edgeBow[e])
  }
  const n = list.length, boxes = new Float32Array(n * 6)
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      boxes[i * 6 + k] = Math.min(out[i * LINK + k], out[i * LINK + 3 + k])
      boxes[i * 6 + 3 + k] = Math.max(out[i * LINK + k], out[i * LINK + 3 + k])
    }
  const linkTree = boxTree(boxes, n), links = new Float64Array(n * LINK)
  for (let i = 0; i < n; i++) for (let k = 0; k < LINK; k++) links[i * LINK + k] = out[linkTree.order[i] * LINK + k]
  return { links, linkTree }
}

/** Producto por debajo del cual un canto es vivo (unos 40° entre sus dos caras). Y por encima del otro no hay canto: es plano. */
const SHARP = 0.94, FLAT = 0.99995

type Raw = {
  /** De qué trozo es cada triángulo, lo que atraviesa de media una recta cada trozo, y qué triángulos cuentan. */
  part: Int32Array
  chords: Float64Array
  mine: Uint8Array
  /** La mayor superficie plana que toca cada vértice. */
  flat: Float64Array
  /** De qué trozo es cada arista, y con qué radio ruedan aristas y vértices. */
  ofE: Int32Array
  edgeBow: Float64Array
  vertBow: Float64Array
  V: Float64Array; T: Int32Array; N: Float64Array; area: Float64Array; open: Uint8Array; E: Int32Array; A: Int32Array; B: Int32Array; faces: Uint8Array; edgeN: Float64Array; vertN: Float64Array; edgeDot: Float64Array; vertDot: Float64Array; bulge: Float64Array; lift: Float64Array; center: Vec3; region?: Box
}

type Budget = { budget: number; step?: number; steps?: Float64Array; flat: boolean }

/** Reparte los elementos por su etiqueta (-1 = ninguna): la lista de `p` va de `from[p]` a `from[p + 1]`. */
function bucket(label: Int32Array, count: number): { from: Int32Array; list: Int32Array } {
  const from = new Int32Array(count + 1)
  for (const l of label) if (l >= 0) from[l + 1]++
  for (let i = 0; i < count; i++) from[i + 1] += from[i]
  const next = from.slice(), list = new Int32Array(from[count])
  for (let i = 0; i < label.length; i++) if (label[i] >= 0) list[next[label[i]]++] = i
  return { from, list }
}

/** Los puntos ya puestos, por la casilla en la que caen y en el orden en que llegaron. Cada uno es el puesto de su primer número. */
class Cells {
  private at = new Int32Array(1 << 12).fill(-1)
  private x = new Int32Array(1 << 12)
  private y = new Int32Array(1 << 12)
  private z = new Int32Array(1 << 12)
  private last = new Int32Array(1 << 12)
  private used: number[] = []
  /** El siguiente de su casilla (−1, ninguno), por punto. */
  next = new Int32Array(1 << 11)
  clear(): void {
    for (const h of this.used) this.at[h] = -1
    this.used = []
  }
  private spot(x: number, y: number, z: number): number {
    const mask = this.at.length - 1
    let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
    for (h = (h ^ (h >>> 13)) & mask; this.at[h] >= 0 && (this.x[h] !== x || this.y[h] !== y || this.z[h] !== z); ) h = (h + 1) & mask
    return h
  }
  first(x: number, y: number, z: number): number {
    return this.at[this.spot(x, y, z)]
  }
  add(x: number, y: number, z: number, i: number): void {
    if (this.used.length * 2 >= this.at.length) this.grow()
    if (i / 3 >= this.next.length) {
      const more = new Int32Array(this.next.length * 2)
      more.set(this.next)
      this.next = more
    }
    const h = this.spot(x, y, z)
    this.next[i / 3] = -1
    if (this.at[h] < 0) {
      this.at[h] = i
      this.x[h] = x
      this.y[h] = y
      this.z[h] = z
      this.used.push(h)
    } else this.next[this.last[h] / 3] = i
    this.last[h] = i
  }
  private grow(): void {
    const { at, x, y, z, last, used } = this, n = at.length * 2
    this.at = new Int32Array(n).fill(-1)
    this.x = new Int32Array(n)
    this.y = new Int32Array(n)
    this.z = new Int32Array(n)
    this.last = new Int32Array(n)
    this.used = used.map((h) => {
      const to = this.spot(x[h], y[h], z[h])
      this.at[to] = at[h]
      this.x[to] = x[h]
      this.y[to] = y[h]
      this.z[to] = z[h]
      this.last[to] = last[h]
      return to
    })
  }
}
const CELLS = new Cells()

/**
 * Reparte los puntos de muestra: primero esquinas, después cantos, después curvas y unos pocos en lo plano. Cada trozo
 * suelto recibe los suyos según su superficie: las mil hojas de una planta no pueden dejar sin puntos a su maceta.
 */
function samplesOf(m: Raw, o: Budget): { points: Pick<Shape, "step" | "count" | "at" | "out" | "cone" | "hard" | "leaf" | "bow" | "balls" | "skip" | "range">; steps: Float64Array } {
  const { V, T, N, area, open, part, chords, mine, flat, edgeBow, vertBow, E, A, B, faces, edgeN, vertN, edgeDot, vertDot, bulge, lift, center } = m, nt = area.length, nv = V.length / 3, ne = edgeN.length / 3, pieces = chords.length
  const sheet = new Uint8Array(nv), ofV = new Int32Array(nv).fill(-1), edgeOf = new Int32Array(ne).fill(-1), ofT = new Int32Array(nt).fill(-1), bent = new Uint8Array(nt)
  const R = m.region, inside = (x: number, y: number, z: number) => !R || (x >= R.min[0] && y >= R.min[1] && z >= R.min[2] && x <= R.max[0] && y <= R.max[1] && z <= R.max[2])
  // Superficie de cada trozo, y la que es curva (sus vértices no miran como la cara). De un triángulo enorme solo cuenta lo que puede caber en la región
  const total = new Float64Array(pieces), curved = new Float64Array(pieces), [rx, ry, rz] = R ? [0, 1, 2].map((k) => R.max[k] - R.min[k]) : [0, 0, 0], widest = R ? Math.max(rx * ry, ry * rz, rx * rz) : Infinity
  for (let t = 0; t < nt; t++) {
    if (!mine[t]) continue
    const p = (ofT[t] = part[t]), size = Math.min(area[t], widest)
    for (let c = 0; c < 3; c++) {
      const e = E[t * 3 + c], v = T[t * 3 + c]
      edgeOf[e] = ofV[v] = p
      if (open[t]) sheet[v] = 1
      if (edgeDot[e] < FLAT && edgeDot[e] >= SHARP) bent[t] = 1
    }
    total[p] += size
    if (bent[t]) curved[p] += size
  }
  const level = Int32Array.from(flat, (a, v) => (ofV[v] < 0 ? 0 : Math.round(2 * Math.log2(a / total[ofV[v]] + 1e-9))))
  const tris = bucket(ofT, pieces), verts = bucket(ofV, pieces), edges = bucket(edgeOf, pieces), all = total.reduce((a, b) => a + b, 0), steps = new Float64Array(pieces)

  const P: number[] = [], Q: number[] = [], C: number[] = [], H: number[] = [], L: number[] = [], W: number[] = []
  let main = 0
  for (let p = 0; p < pieces; p++) {
    if (!(total[p] > 0)) continue
    if (total[p] > total[main]) main = p
    const share = total[p] / all, budget = Math.max(6, o.budget * share), start = C.length
    let step = Math.min(Math.max(chords[p] / 2, Math.sqrt(curved[p] / budget), Math.sqrt(total[p] / (budget * 8))), Math.sqrt(total[p] / Math.max(6, 250 * share)))
    const most = o.steps?.[p] ?? o.step
    if (most !== undefined) step = Math.max(Math.min(step, most), Math.sqrt(curved[p] / budget))
    if (!(step > 0)) step = Math.sqrt(total[p]) || 1e-3
    for (let round = 0; round < 10; round++) {
      P.length = Q.length = start * 3
      C.length = H.length = L.length = W.length = start
      let live = 1
      const inv = 1 / step
      CELLS.clear()
      const full = () => C.length - start >= budget * 1.5
      /** Acepta el punto si no hay otro parecido a menos de `gap`. Si lo hay, ese pasa a valer también por este. */
      const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, cone: number, gap: number, leaf: number, bow: number): void => {
        if (!inside(x, y, z)) return
        const ix = Math.floor(x * inv), iy = Math.floor(y * inv), iz = Math.floor(z * inv), reach = Math.ceil(gap * inv)
        for (let dx = -reach; dx <= reach; dx++)
          for (let dy = -reach; dy <= reach; dy++)
            for (let dz = -reach; dz <= reach; dz++) {
              for (let i = CELLS.first(ix + dx, iy + dy, iz + dz); i >= 0; i = CELLS.next[i / 3]) {
                const dot = Q[i] * nx + Q[i + 1] * ny + Q[i + 2] * nz
                if (dot <= 0.5 || (P[i] - x) ** 2 + (P[i + 1] - y) ** 2 + (P[i + 2] - z) ** 2 >= gap * gap) continue
                const reach = Math.acos(Math.min(1, dot)) + Math.acos(-cone)
                C[i / 3] = Math.max(C[i / 3], reach > 2.09 ? 0.5 : -Math.cos(reach))
                return
              }
            }
        CELLS.add(ix, iy, iz, P.length)
        P.push(x, y, z)
        Q.push(nx, ny, nz)
        C.push(cone)
        H.push(live)
        L.push(leaf)
        W.push(bow)
      }
      const both = (two: boolean, x: number, y: number, z: number, nx: number, ny: number, nz: number, cone: number, gap: number, bow: number) => {
        put(x, y, z, nx, ny, nz, cone, gap, two ? 1 : 0, bow)
        if (two) put(x, y, z, -nx, -ny, -nz, cone, gap, 1, bow)
      }
      const wide = (dot: number) => Math.min(0.5, 0.3 - dot)

      // Vértices que salen: antes los del borde de algo plano (cuanto más plano, antes) y los más afilados. Son lo que más
      // sobresale de una malla fina; en una de pocas caras hacen falta también puntos por sus cantos
      const order = verts.list.subarray(verts.from[p], verts.from[p + 1]).filter((v) => vertDot[v] < FLAT && (lift[v] < 1e-6 || sheet[v]))
      order.sort((a, b) => level[b] - level[a] || vertDot[a] - vertDot[b] || a - b)
      for (let i = 0; i < order.length && !full(); i++) {
        const v = order[i]
        live = vertDot[v] < SHARP ? 1 : 0
        both(!!sheet[v], V[v * 3], V[v * 3 + 1], V[v * 3 + 2], vertN[v * 3], vertN[v * 3 + 1], vertN[v * 3 + 2], wide(vertDot[v]), step * (live ? 0.1 : 0.25), vertBow[v])
      }
      // Cantos: los vivos y los bordes de una lámina; después, los suaves de una curva hecha de tiras largas
      for (const sharp of [true, false]) {
        live = sharp ? 1 : 0
        for (let q = edges.from[p]; q < edges.from[p + 1] && !full(); q++) {
          const e = edges.list[q], rim = faces[e] === 1, dot = edgeDot[e]
          if ((sharp ? !rim && dot >= SHARP : rim || dot < SHARP || dot > FLAT) || (!rim && bulge[e] > 0 && !sheet[A[e]])) continue
          const a = A[e] * 3, b = B[e] * 3, x = V[b] - V[a], y = V[b + 1] - V[a + 1], z = V[b + 2] - V[a + 2], len = Math.sqrt(x * x + y * y + z * z), n = len > step ? Math.ceil(len / step) + 1 : 1
          if (!sharp && len < step) continue
          const cone = rim ? 0.3 : wide(dot), two = !!sheet[A[e]]
          for (let i = 0; i < n; i++) {
            const u = n === 1 ? 0.5 : i / (n - 1)
            both(two, V[a] + x * u, V[a + 1] + y * u, V[a + 2] + z * u, edgeN[e * 3], edgeN[e * 3 + 1], edgeN[e * 3 + 2], cone, step * (sharp ? 0.55 : 0.75), edgeBow[e])
          }
        }
      }
      // Y unos pocos en lo plano, por si lo de enfrente es más fino que sus propios puntos
      if (o.flat && C.length - start < budget) {
        const want = Math.min(Math.ceil(400 * share), Math.ceil(total[p] / (step * step * 6)))
        let sum = 0, k = 0
        for (let i = tris.from[p]; i < tris.from[p + 1] && k < want; i++) {
          const t = tris.list[i]
          sum += area[t]
          while (k < want && sum >= ((k + 0.5) / want) * total[p]) {
            let r = rnd(k, 31, 7), s = rnd(k, 32, 7)
            if (r + s > 1) {
              r = 1 - r
              s = 1 - s
            }
            const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3, q = 1 - r - s
            both(!!open[t], V[a] * q + V[b] * r + V[c] * s, V[a + 1] * q + V[b + 1] * r + V[c + 1] * s, V[a + 2] * q + V[b + 2] * r + V[c + 2] * s, N[t * 3], N[t * 3 + 1], N[t * 3 + 2], -0.7, step * (bent[t] ? 0.8 : 1.6), Math.min(...[0, 1, 2].map((c) => edgeBow[E[t * 3 + c]] || Infinity)))
            k++
          }
        }
      }
      steps[p] = step
      if (!full()) break
      step *= 1.4
    }
  }

  // Árbol de bolas: lo que está lejos se descarta de una vez
  const n = C.length, order = Int32Array.from({ length: n }, (_, i) => i), balls: number[] = [], skip: number[] = [], range: number[] = []
  const split = (from: number, to: number): void => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], id = skip.length
    for (let i = from; i < to; i++)
      for (let k = 0; k < 3; k++) {
        const x = P[order[i] * 3 + k]
        if (x < lo[k]) lo[k] = x
        if (x > hi[k]) hi[k] = x
      }
    const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2)
    let r = 0
    for (let i = from; i < to; i++) r = Math.max(r, (P[order[i] * 3] - c[0]) ** 2 + (P[order[i] * 3 + 1] - c[1]) ** 2 + (P[order[i] * 3 + 2] - c[2]) ** 2)
    balls.push(c[0] - center[0], c[1] - center[1], c[2] - center[2], Math.sqrt(r))
    skip.push(0)
    range.push(from, to)
    if (to - from > 12) {
      const d = [0, 1, 2].map((k) => hi[k] - lo[k]), axis = d[0] >= d[1] && d[0] >= d[2] ? 0 : d[1] >= d[2] ? 1 : 2, mid = (from + to) >> 1
      order.subarray(from, to).sort((a, b) => P[a * 3 + axis] - P[b * 3 + axis] || a - b)
      range[id * 2] = -1
      split(from, mid)
      split(mid, to)
    }
    skip[id] = skip.length
  }
  if (n) split(0, n)
  const at = new Float64Array(n * 3), out = new Float64Array(n * 3), cone = new Float64Array(n), hard = new Uint8Array(n), leaf = new Uint8Array(n), bow = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const j = order[i]
    cone[i] = C[j]
    hard[i] = H[j]
    leaf[i] = L[j]
    bow[i] = W[j]
    for (let k = 0; k < 3; k++) {
      at[i * 3 + k] = P[j * 3 + k] - center[k]
      out[i * 3 + k] = Q[j * 3 + k]
    }
  }
  return { steps, points: { step: steps[main], count: n, at, out, cone, hard, leaf, bow, balls: Float64Array.from(balls), skip: Int32Array.from(skip), range: Int32Array.from(range) } }
}

const STACK = new Int32Array(256), FAR = new Float64Array(256)
/** Distancia al cuadrado de un punto a la caja de un nodo. */
function toBox(F: Float32Array, o: number, x: number, y: number, z: number): number {
  let d2 = 0, d = F[o] - x
  if (d > 0) d2 = d * d
  else if ((d = x - F[o + 3]) > 0) d2 = d * d
  d = F[o + 1] - y
  if (d > 0) d2 += d * d
  else if ((d = y - F[o + 4]) > 0) d2 += d * d
  d = F[o + 2] - z
  if (d > 0) d2 += d * d
  else if ((d = z - F[o + 5]) > 0) d2 += d * d
  return d2
}

/** ¿Puede haber algún triángulo a menos de `r` de un punto? (Mira solo las cajas: puede decir que sí de más.) */
export function near(s: Shape, x: number, y: number, z: number, r: number): boolean {
  const F = s.nodesF, I = s.nodesI, r2 = r * r
  let sp = 1
  STACK[0] = 0
  while (sp) {
    const o = STACK[--sp] * 8
    if (toBox(F, o, x, y, z) > r2) continue
    if (I[o + 7]) return true
    STACK[sp++] = I[o + 6]
    STACK[sp++] = I[o + 6] + 1
  }
  return false
}

/** El último triángulo que encontró `behind`. */
export const SEEN = new Int32Array(1)
/** Cuánto hay desde un punto hasta el siguiente triángulo en una dirección (0 si no hay ninguno). */
export function behind(s: Pick<Shape, "nodesF" | "nodesI" | "tri">, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
  const F = s.nodesF, I = s.nodesI, T = s.tri, ix = 1 / (dx || 1e-300), iy = 1 / (dy || 1e-300), iz = 1 / (dz || 1e-300)
  let best = Infinity, sp = 1
  STACK[0] = 0
  while (sp) {
    const o = STACK[--sp] * 8
    const x0 = (F[o] - ox) * ix, x1 = (F[o + 3] - ox) * ix, y0 = (F[o + 1] - oy) * iy, y1 = (F[o + 4] - oy) * iy, z0 = (F[o + 2] - oz) * iz, z1 = (F[o + 5] - oz) * iz
    const lo = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), 0), hi = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1), best)
    if (lo > hi * 1.000001 + 1e-9) continue
    const first = I[o + 6], count = I[o + 7]
    if (!count) {
      STACK[sp++] = first
      STACK[sp++] = first + 1
      continue
    }
    for (let i = first * 9; i < (first + count) * 9; i += 9) {
      const ax = T[i], ay = T[i + 1], az = T[i + 2], ux = T[i + 3] - ax, uy = T[i + 4] - ay, uz = T[i + 5] - az, vx = T[i + 6] - ax, vy = T[i + 7] - ay, vz = T[i + 8] - az
      const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz
      if (det === 0) continue
      const k = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az, u = (sx * px + sy * py + sz * pz) * k
      if (u < 0 || u > 1) continue
      const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (dx * qx + dy * qy + dz * qz) * k
      if (v < 0 || u + v > 1) continue
      const t = (vx * qx + vy * qy + vz * qz) * k
      if (t > 0 && t < best) {
        best = t
        SEEN[0] = i / 9
      }
    }
  }
  return best === Infinity ? 0 : best
}

const far = new Float64Array(64), way = new Int8Array(64)
/**
 * Cuánto material hay desde un punto en una dirección hasta salir de lo macizo, aunque sean varias piezas metidas unas en
 * otras; 0 si el punto está fuera. Las láminas no cuentan.
 */
export function matter(s: Pick<Shape, "nodesF" | "nodesI" | "tri" | "face" | "open">, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
  const F = s.nodesF, I = s.nodesI, T = s.tri, N = s.face, ix = 1 / (dx || 1e-300), iy = 1 / (dy || 1e-300), iz = 1 / (dz || 1e-300)
  let n = 0, sp = 1, inside = 0
  STACK[0] = 0
  while (sp) {
    const o = STACK[--sp] * 8
    const x0 = (F[o] - ox) * ix, x1 = (F[o + 3] - ox) * ix, y0 = (F[o + 1] - oy) * iy, y1 = (F[o + 4] - oy) * iy, z0 = (F[o + 2] - oz) * iz, z1 = (F[o + 5] - oz) * iz
    const lo = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), 0), hi = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1))
    if (lo > hi * 1.000001 + 1e-9) continue
    const first = I[o + 6], count = I[o + 7]
    if (!count) {
      STACK[sp++] = first
      STACK[sp++] = first + 1
      continue
    }
    for (let f = first; f < first + count; f++) {
      if (s.open[f]) continue
      const i = f * 9, ax = T[i], ay = T[i + 1], az = T[i + 2], ux = T[i + 3] - ax, uy = T[i + 4] - ay, uz = T[i + 5] - az, vx = T[i + 6] - ax, vy = T[i + 7] - ay, vz = T[i + 8] - az
      const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz
      if (det === 0) continue
      const k = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az, u = (sx * px + sy * py + sz * pz) * k
      if (u < 0 || u > 1) continue
      const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (dx * qx + dy * qy + dz * qz) * k
      if (v < 0 || u + v > 1) continue
      const t = (vx * qx + vy * qy + vz * qz) * k
      if (!(t > 0) || n >= 64) continue
      const w = N[f * 3] * dx + N[f * 3 + 1] * dy + N[f * 3 + 2] * dz > 0 ? 1 : -1
      // Se guardan ordenados
      let e = n++
      for (; e > 0 && far[e - 1] > t; e--) {
        far[e] = far[e - 1]
        way[e] = way[e - 1]
      }
      far[e] = t
      way[e] = w
      inside += w
    }
  }
  // Tantas piezas lo rodean como salidas haya de más; está fuera de todas cuando las ha dejado atrás
  for (let e = 0; e < n && inside > 0; e++) if ((inside -= way[e]) === 0) return far[e]
  return 0
}

/** Lo que encontró `touch`: punto de la superficie (3), normal hacia fuera (3) y distancia (negativa = dentro). Y en qué triángulo. */
export const HIT = new Float64Array(7), HITS = new Int32Array(1)

/**
 * El punto de la superficie más cercano a `p`, a menos de `radius`, entre los triángulos que miran de frente a la
 * normal `n` con la que llega (producto menor que `cone`) y tienen el punto delante, o detrás a menos de `deep`. Así,
 * algo que se ha hundido en una pared fina vuelve por donde vino en vez de salir por el otro lado.
 *
 * Si lo más cercano es un canto vivo, el punto está fuera de la cara. A menos de `grace` cuenta como dentro (dos cajas
 * alineadas se sostienen por las esquinas); más lejos, un punto que también es de un canto (`hard`) no toca nada.
 */
export function touch(s: Shape, px: number, py: number, pz: number, nx: number, ny: number, nz: number, cone: number, radius: number, deep: number, grace: number, hard: boolean): boolean {
  const F = s.nodesF, I = s.nodesI, T = s.tri, N = s.face, open = s.open
  let best = radius * radius, bt = -1, code = 0, bx = 0, by = 0, bz = 0, flip = 1, sp = 1
  STACK[0] = 0
  FAR[0] = toBox(F, 0, px, py, pz)
  while (sp) {
    if (FAR[--sp] >= best) continue
    const o = STACK[sp] * 8, count = I[o + 7], first = I[o + 6]
    if (!count) {
      const l = toBox(F, first * 8, px, py, pz), r = toBox(F, first * 8 + 8, px, py, pz), left = l <= r
      if ((left ? r : l) < best) {
        STACK[sp] = left ? first + 1 : first
        FAR[sp++] = left ? r : l
      }
      if ((left ? l : r) < best) {
        STACK[sp] = left ? first : first + 1
        FAR[sp++] = left ? l : r
      }
      continue
    }
    for (let t = first; t < first + count; t++) {
      const f = t * 3
      let d = nx * N[f] + ny * N[f + 1] + nz * N[f + 2], sign = 1
      if (d > 0 && open[t]) {
        d = -d
        sign = -1
      }
      if (d > cone) continue
      const i = t * 9, ax = T[i], ay = T[i + 1], az = T[i + 2], apx = px - ax, apy = py - ay, apz = pz - az, h = apx * N[f] + apy * N[f + 1] + apz * N[f + 2]
      if (h * h >= best || h * sign < -deep) continue
      // Punto más cercano del triángulo (Ericson)
      const abx = T[i + 3] - ax, aby = T[i + 4] - ay, abz = T[i + 5] - az, acx = T[i + 6] - ax, acy = T[i + 7] - ay, acz = T[i + 8] - az
      const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
      let u = 0, v = 0, part = 0
      if (d1 <= 0 && d2 <= 0) part = 4
      else {
        const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz
        if (d3 >= 0 && d4 <= d3) {
          u = 1
          part = 5
        } else {
          const vc = d1 * d4 - d3 * d2
          if (vc <= 0 && d1 >= 0 && d3 <= 0) {
            u = d1 / (d1 - d3)
            part = 1
          } else {
            const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz
            if (d6 >= 0 && d5 <= d6) {
              v = 1
              part = 6
            } else {
              const vb = d5 * d2 - d1 * d6
              if (vb <= 0 && d2 >= 0 && d6 <= 0) {
                v = d2 / (d2 - d6)
                part = 3
              } else {
                const va = d3 * d6 - d5 * d4
                if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                  v = (d4 - d3) / (d4 - d3 + (d5 - d6))
                  u = 1 - v
                  part = 2
                } else {
                  const k = 1 / (va + vb + vc)
                  u = vb * k
                  v = vc * k
                }
              }
            }
          }
        }
      }
      const cx = ax + abx * u + acx * v, cy = ay + aby * u + acy * v, cz = az + abz * u + acz * v, ex = px - cx, ey = py - cy, ez = pz - cz, e2 = ex * ex + ey * ey + ez * ez
      if (e2 >= best) continue
      best = e2
      bt = t
      code = part
      flip = sign
      bx = cx
      by = cy
      bz = cz
    }
  }
  if (bt < 0) return false
  HITS[0] = bt
  let mx: number, my: number, mz: number, dist: number
  if (code === 0) {
    mx = N[bt * 3] * flip
    my = N[bt * 3 + 1] * flip
    mz = N[bt * 3 + 2] * flip
    dist = (px - bx) * mx + (py - by) * my + (pz - bz) * mz
  } else {
    const A = code < 4 ? s.edgeN : s.vertN, e = code < 4 ? s.edge[bt * 3 + code - 1] : s.vert[bt * 3 + code - 4], j = e * 3
    const live = (code < 4 ? s.edgeKind[e] === (flip > 0 ? 1 : 2) || s.rim[e] === 1 : s.vertKind[e] === (flip > 0 ? 1 : 2)), f = bt * 3
    const h = ((px - bx) * N[f] + (py - by) * N[f + 1] + (pz - bz) * N[f + 2]) * flip
    if (live && best - h * h < grace * grace) {
      HIT[0] = px - N[f] * h * flip
      HIT[1] = py - N[f + 1] * h * flip
      HIT[2] = pz - N[f + 2] * h * flip
      HIT[3] = N[f] * flip
      HIT[4] = N[f + 1] * flip
      HIT[5] = N[f + 2] * flip
      HIT[6] = h
      return true
    }
    if (live && hard) return false
    const sx = A[j] * flip, sy = A[j + 1] * flip, sz = A[j + 2] * flip, l = Math.sqrt(best)
    if (l < 1e-9) {
      mx = sx
      my = sy
      mz = sz
      dist = 0
    } else {
      // Fuera del borde de una lámina siempre es fuera. Y desde dentro, lo más cercano nunca es un canto que sale: si lo
      // parece, el punto está al lado de la pieza y no debajo
      const out = (code < 4 && s.rim[e]) || (px - bx) * sx + (py - by) * sy + (pz - bz) * sz >= 0, k = (out ? 1 : -1) / l
      if (!out && (code < 4 ? s.edgeKind[e] : s.vertKind[e]) === (flip > 0 ? 1 : 2)) return false
      mx = (px - bx) * k
      my = (py - by) * k
      mz = (pz - bz) * k
      dist = out ? l : -l
    }
    if (mx * nx + my * ny + mz * nz > cone + 0.05) return false
  }
  HIT[0] = bx
  HIT[1] = by
  HIT[2] = bz
  HIT[3] = mx
  HIT[4] = my
  HIT[5] = mz
  HIT[6] = dist
  return true
}
