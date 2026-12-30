// Una uña que nace del dedo. Lo que delata a una uña hecha por ordenador es que está puesta encima: aquí se hunde un poco en la carne, la raíz se
// mete bajo la piel, a los lados la carne sube y la abraza, y solo el borde de delante queda libre.
// Todo se mide sobre el dorso, en metros del mundo: cuánto adelante está un punto (x), cuánto de lado (y) y a qué altura (z), desde donde se ha tocado la piel.

import { type Vec3, v3, hypot, hypot2 } from "../math/vec.ts"
import type { Probe } from "../query/probe.ts"
import { maskVertices } from "./edit.ts"
import { MeshBuilder, PolyMesh } from "./mesh.ts"
import { refine, refinedFaces, rounded } from "./refine.ts"

export type NailSpec = {
  /** Un punto de la piel del dorso; hacia la punta del dedo; y hacia fuera. Los dos últimos, de largo 1 y a escuadra. */
  at: Vec3
  along: Vec3
  out: Vec3
  /** Lo que se ve de lado a lado, y de la raíz a la punta de la carne. */
  width: number
  length: number
  /** Cuánto asoma por delante de la carne. */
  free: number
  /** A cuánto de `at` queda el borde de delante. */
  front: number
  /** 0, la punta recta; 1, redonda como la del dedo. */
  round: number
  /** Cuánto se hunde: 1, lo normal. */
  depth: number
  /** Lo grueso que es el dedo bajo `at`. */
  thick: number
  /** Aristas de la carne junto a la uña. */
  detail: number
}
export type Nail = {
  flesh: PolyMesh
  /** Los vértices que se han movido, además de los nuevos (que van al final). */
  touched: Uint8Array
  /** La lámina, con su centro en el origen: X hacia la punta, Z hacia fuera. */
  plate: PolyMesh
  /** La lámina extendida, vértice a vértice: ahí se lee su dibujo, y así el borde blanco sigue la curva del borde. */
  flat: number[]
  origin: Vec3
  axes: [Vec3, Vec3, Vec3]
  /** Lo más que sobresale la carne a los lados de la lámina, y lo más que se ha movido. */
  fold: number
  moved: number
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** Los coeficientes que mejor pasan por unas medidas (mínimos cuadrados). */
function fit(rows: number[][], values: number[]): number[] {
  const n = rows[0].length, A = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0))
  rows.forEach((r, q) => { for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j]; A[i][n] += r[i] * values[q] } })
  for (let i = 0; i < n; i++) {
    let p = i
    for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j
    ;[A[i], A[p]] = [A[p], A[i]]
    for (let j = 0; j < n; j++) if (j !== i && A[i][i]) { const f = A[j][i] / A[i][i]; for (let k = i; k <= n; k++) A[j][k] -= f * A[i][k] }
  }
  return A.map((r, i) => (r[i] ? r[n] / r[i] : 0))
}

/** El dedo que hay bajo un punto de su dorso: lo grueso, lo ancho y lo que falta hasta su punta. `size`: lo que mide la pieza entera. */
export function fingerAt(probe: Pick<Probe, "cast">, at: Vec3, along: Vec3, out: Vec3, size: number): { thick: number; width: number | null; tip: number | null } | null {
  const side = v3.cross(out, along), under = probe.cast(v3.sub(at, v3.scale(out, size * 1e-6)), v3.neg(out), size)
  if (!under) return null
  const inside = (q: number) => v3.sub(at, v3.scale(out, under.t * q))
  // A menos de un tercio de su grueso, donde un dedo aún no toca al de al lado: ahí mide nueve décimas de lo que mide en medio
  const a = probe.cast(inside(0.3), side, size), b = probe.cast(inside(0.3), v3.neg(side), size)
  let width: number | null = null, tip: number | null = null
  // Si por un lado sigue mucho más que por el otro, es que está pegado a otra cosa: vale el que se acaba
  if (a && b) { const least = Math.min(a.t, b.t); width = (Math.max(a.t, b.t) > least * 1.5 ? 2 * least : a.t + b.t) / 0.917 }
  for (const q of [0.25, 0.4, 0.55]) { const h = probe.cast(inside(q), along, size); if (h && (tip === null || h.t > tip)) tip = h.t }
  return { thick: under.t, width, tip }
}

/** Abre el sitio de la uña en la carne y hace su lámina. `probe`: la carne de partida, en el mismo espacio que su malla. */
/** Lo más lejos de `at` que se toca la carne para hacer una uña: con la que hay a menos de eso basta. */
export const nailReach = (s: NailSpec): number => { const back = s.front - s.free - s.length, L = s.length; return hypot(Math.max(Math.abs(back - 0.2 * L), Math.abs(back + 0.8 * L)), s.width / 2, s.thick * 0.8) }

export function growNail(mesh: PolyMesh, probe: Probe, s: NailSpec, sharp: number): Nail | null {
  const { at, along: X, out: Z, front, length: L } = s, Y = v3.cross(Z, X), half = s.width / 2, back = front - s.free - L, tip = front - s.free
  // Las medidas de la uña van con su ancho; pero en un dedo muy plano no se hunde más de lo que hay
  const u = Math.min(s.width / 0.011, s.thick / 0.0055) * s.depth, inside = s.thick * 0.35
  /** La altura de la piel en un punto, tocándola desde dentro: por encima puede pasar otro dedo. */
  const skin = (x: number, y: number): number | null => { const h = probe.cast(v3.add(at, v3.add(v3.add(v3.scale(X, x), v3.scale(Y, y)), v3.scale(Z, -inside))), Z, s.thick * 3); return h && v3.dot(h.normal, Z) > 0.1 ? h.t - inside : null }
  // La curva de la uña: la de la carne donde aún no se cae hacia la punta
  const knee = back + 0.78 * L, mid = back + 0.3 * L, rows: number[][] = [], got: number[] = []
  for (let i = 0; i <= 12; i++) for (let j = -5; j <= 5; j++) {
    const x = back + (-0.2 + i / 12.5) * L, y = (j / 5) * half * 0.92, h = skin(x, y)
    if (h === null || Math.abs(h) > s.thick * 0.8) continue
    rows.push([1, x - mid, (x - mid) ** 2, y, y * y, (x - mid) * y]); got.push(h)
  }
  if (rows.length < 40) return null
  const c = fit(rows, got), bend = Math.min(-1 / (12 * L), Math.max(-1 / (3 * L), c[2])), arch = Math.min(-1 / (6 * s.width), Math.max(-1 / (1.1 * s.width), c[4]))
  // Con las curvas recortadas, la altura y la caída se ajustan otra vez a lo medido
  const [h0, slope, lean, twist] = fit(rows.map((q) => [1, q[1], q[3], q[5]]), got.map((h, i) => h - bend * rows[i][2] - arch * rows[i][4]))
  // Desde ahí sigue ella sola, casi recta: así una uña larga no cae con la yema
  const level = (x: number, y: number) => { const q = Math.min(x, knee) - mid, more = Math.max(0, x - knee); return h0 + slope * q + bend * q * q + lean * y + arch * y * y + twist * q * y + (slope + 2 * bend * q + twist * y) * more + bend * 0.3 * more * more }
  const plate = (x: number, y: number) => level(x, y) - u * (0.00026 + 0.0008 * smooth(back + 0.03 * L, back - 0.13 * L, x) + 0.0004 * Math.min(1, Math.abs(y) / half) ** 4 * smooth(tip, back + 0.5 * L, x)) + u * 0.0001 * smooth(back + 0.5 * L, tip, x)
  const thick = u * 0.0003, corner = Math.min(half * 0.86, L * 0.45)
  /** Medio ancho de la uña en cada altura. Hacia la punta la carne de los lados baja y deja ver más lámina: si no se estrechara, asomaría en escalón. */
  const side = (x: number) => half - u * 0.0007 * smooth(back + 0.55 * L, tip, x)
  /** Fuera (más) o dentro (menos) de lo que ocupa la uña a la vista. Por delante no se cierra: ahí la carne solo se queda debajo. */
  const outside = (x: number, y: number) => { const a = back - x + corner, b = Math.abs(y) - side(x) + corner; return hypot2(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - corner }

  // La carne. Solo la piel de este dedo: la que cae cerca, mira hacia fuera y se alcanza desde la uña sin salirse. El de al lado puede estar a un pelo
  const reach = 0.0034 * u, drop = Math.min(0.24 * s.width, 0.6 * s.thick)
  const spotted: Vec3 = [0, 0, 0]
  /** ¿Es de ese trozo de piel? Deja en `spotted` dónde cae: adelante, de lado y a qué altura. */
  const mineAt = (P: ArrayLike<number>, o: number): boolean => {
    const dx = P[o] - at[0], dy = P[o + 1] - at[1], dz = P[o + 2] - at[2], x = dx * X[0] + dy * X[1] + dz * X[2], y = dx * Y[0] + dy * Y[1] + dz * Y[2]
    if (x < back - reach || x > tip + reach || Math.abs(y) > half + reach) return false
    const z = dx * Z[0] + dy * Z[1] + dz * Z[2], off = z - level(Math.min(x, knee), y)
    spotted[0] = x
    spotted[1] = y
    spotted[2] = z
    return off > -drop && off < 0.1 * s.width
  }
  const near = new Uint8Array(mesh.nf), faces = new Map<number, number[]>(), here = new Uint8Array(mesh.nv), { P: M, FO, FV } = mesh, N = mesh.faceNormals()
  for (let v = 0; v < here.length; v++) if (mineAt(M, v * 3)) here[v] = 1
  let first = -1, least = Infinity
  for (let f = 0; f < mesh.nf; f++) {
    let some = false
    for (let k = FO[f]; k < FO[f + 1] && !some; k++) some = here[FV[k]] === 1
    if (!some || N[f * 3] * Z[0] + N[f * 3 + 1] * Z[1] + N[f * 3 + 2] * Z[2] < -0.1) continue
    const V = mesh.face(f)
    near[f] = 2
    for (const v of V) { const list = faces.get(v); if (list) list.push(f); else faces.set(v, [f]) }
    const c = V.reduce((q, v) => v3.add(q, v3.scale(mesh.vert(v), 1 / V.length)), [0, 0, 0] as Vec3), far = v3.dist(c, at)
    if (far < least) (least = far), (first = f)
  }
  if (first < 0) return null
  near[first] = 1
  for (const line = [first]; line.length; ) for (const v of mesh.face(line.pop()!)) for (const f of faces.get(v) ?? []) if (near[f] === 2) (near[f] = 1), line.push(f)
  for (let f = 0; f < near.length; f++) if (near[f] === 2) near[f] = 0
  const cut = refine(mesh, s.detail, { mask: near, maxFaces: 4_000_000 }), fine = rounded(mesh, cut, sharp), mine = maskVertices(fine, refinedFaces(cut, near)), P = Float64Array.from(fine.P), touched = new Uint8Array(fine.nv)
  let fold = 0, moved = 0
  for (let i = 0; i < fine.nv; i++) {
    if (!mine[i] || !mineAt(P, i * 3)) continue
    const [x, y, z] = spotted, o = outside(x, y), ahead = smooth(back + 0.97 * L, back + 0.6 * L, x), bed = Math.min(z, plate(x, y) - thick * 1.15)
    // El rodete: la carne sube un poco antes de caer hacia la uña, más a los lados que en la raíz, y con un cuarto de redondo: sale de la lámina y se tumba
    // hacia fuera. En la raíz se afina hasta quedar encima de ella, sin escalón: la cutícula
    const sideways = smooth(back - 0.1 * L, back + 0.3 * L, x), rim = u * (0.00008 + 0.00018 * sideways) * ahead * Math.exp(-(((o - 0.0008 * u) / (0.0009 * u)) ** 2)), t = Math.min(1, Math.max(0, (o + 0.00014 * u) / (0.00115 * u)))
    const wall = sideways * (0.6 * Math.sqrt(1 - (1 - t) ** 2) + 0.4 * t) + (1 - sideways) * smooth(-0.00062 * u, 0.0006 * u, o), edge = z + rim
    // Al llegar a la punta ya no hay pared: la carne pasa por debajo
    const k = (bed + (edge - bed) * wall - z) * smooth(tip + reach, tip, x)
    if (o > 0 && ahead > 0.5) fold = Math.max(fold, edge - plate(x, Math.sign(y) * half))
    if (Math.abs(k) < 1e-12) continue
    moved = Math.max(moved, Math.abs(k)); touched[i] = 1
    for (let a = 0; a < 3; a++) P[i * 3 + a] += Z[a] * k
  }

  // La lámina: algo más ancha que su hueco, para que los bordes queden dentro, y con la raíz bajo la piel
  const b = new MeshBuilder(), nu = 40, nv = 56, w = half + 0.0003 * u, root = back - 0.13 * L, long = front - root, place = (x: number, y: number, z: number): Vec3 => v3.add(at, v3.add(v3.add(v3.scale(X, x), v3.scale(Y, y)), v3.scale(Z, z)))
  const cx = (back + front) / 2, O = place(cx, 0, plate(cx, 0)), flat: number[] = []
  // Las esquinas se comen el largo por los lados: entre las dos, nunca más de lo que hay
  const heel = Math.min(0.55 * w, long * 0.4), nose = Math.min((0.1 + 0.62 * s.round) * w, long * 0.42)
  const spot = (i: number, j: number, under: boolean): Vec3 => {
    const su = Math.sin((i / nu - 0.5) * Math.PI), t = 0.5 + 0.5 * Math.sin((j / nv - 0.5) * Math.PI), e = Math.abs(su), arc = 1 - Math.sqrt(1 - (0.995 * e) ** 2)
    const x0 = root + heel * (1 - Math.sqrt(Math.max(0, 1 - e ** 2.4))), x1 = front - nose * (arc * s.round + e ** 6 * (1 - s.round)), x = x0 + (x1 - x0) * t, y = su * (side(x) + 0.0003 * u)
    const rim = Math.sqrt(Math.max(0, 1 - Math.max(e, Math.abs(2 * t - 1)) ** 18)), steep = hypot2(1, 2 * arch * y), z = plate(x, y) - thick * steep * (under ? 0.5 + 0.5 * rim : 0.5 * (1 - rim)), p = v3.sub(place(x, y, z), O)
    flat.push((t - 0.5) * long, y, under ? -thick : 0)
    return [v3.dot(p, X), v3.dot(p, Y), v3.dot(p, Z)]
  }
  const id = [false, true].map((under) => Array.from({ length: nu + 1 }, (_, i) => Array.from({ length: nv + 1 }, (_, j) => b.vertex(spot(i, j, under)))))
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const [t, d] = id
    b.face([t[i][j], t[i][j + 1], t[i + 1][j + 1], t[i + 1][j]].reverse(), "top"); b.face([d[i][j], d[i][j + 1], d[i + 1][j + 1], d[i + 1][j]], "under")
  }
  const [t, d] = id, ring: [number, number][] = []
  for (let i = 0; i < nu; i++) ring.push([i, 0])
  for (let j = 0; j < nv; j++) ring.push([nu, j])
  for (let i = nu; i > 0; i--) ring.push([i, nv])
  for (let j = nv; j > 0; j--) ring.push([0, j])
  ring.forEach(([i, j], q) => { const [i2, j2] = ring[(q + 1) % ring.length]; b.face([t[i][j], d[i][j], d[i2][j2], t[i2][j2]], "edge") })
  let sheet = b.build()
  if (sheet.volume() < 0) sheet = sheet.flipped()
  return { flesh: fine.withPositions(P), touched, plate: sheet, flat, origin: O, axes: [X, Y, Z], fold, moved }
}
