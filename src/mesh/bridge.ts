// Puente entre dos contornos de una misma malla: caras nuevas que unen dos caras, dos huecos o dos bordes sueltos.
//
// Un contorno guarda sus vértices en el sentido en que los recorren las caras nuevas (el de la cara que taparía el
// hueco). Con eso el puente sale siempre bien orientado: entre dos piezas hace un cuello; entre dos caras del mismo
// lado, un asa; entre dos caras opuestas de un sólido, un agujero pasante.

import { type Mat4, type Vec3, DEG, m4, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { collapseShort } from "./cleanup.ts"
import { type FaceMask, selectionBoundary } from "./edit.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

export type Rim = {
  /** Sus contornos, con los vértices en orden. Una tapa en forma de aro tiene dos. */
  loops: number[][]
  /** false: un borde suelto, con dos puntas. */
  closed: boolean
  /** Hacia dónde sale el puente. */
  out: Vec3
  center: Vec3
  /** Ranura de material de las caras que se quitan, o de las de al lado. */
  slot: number
}

const ZERO: Vec3 = [0, 0, 0]
const dist2 = (a: Vec3, b: Vec3): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
/** Grados entre dos direcciones unitarias. */
const angle = (a: Vec3, b: Vec3): number => Math.atan2(v3.len(v3.cross(a, b)), v3.dot(a, b)) / DEG

/** Hacia dónde mira un contorno cerrado, con el doble del área que encierra como longitud (fórmula de Newell). */
function facing(pts: Vec3[]): Vec3 {
  let n: Vec3 = [0, 0, 0]
  for (let i = 0; i < pts.length; i++) n = v3.add(n, v3.cross(v3.sub(pts[i], pts[0]), v3.sub(pts[(i + 1) % pts.length], pts[0])))
  return n
}

/** Centro de un contorno sin que pese más donde hay más vértices. */
function middle(pts: Vec3[], closed: boolean): Vec3 {
  let c: Vec3 = [0, 0, 0], total = 0
  for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], l = v3.dist(p, q)
    c = v3.add(c, v3.scale(v3.add(p, q), l / 2))
    total += l
  }
  return total > 0 ? v3.scale(c, 1 / total) : pts[0]
}

/** Encadena aristas dirigidas: contornos cerrados, sin pasar dos veces por un vértice, y tiras con dos puntas. */
function chains(edges: [number, number][]): { closed: number[][]; open: number[][] } {
  const next = new Map<number, number[]>(), balance = new Map<number, number>()
  for (const [a, b] of edges) {
    const l = next.get(a)
    if (l) l.push(b)
    else next.set(a, [b])
    balance.set(a, (balance.get(a) ?? 0) + 1)
    balance.set(b, (balance.get(b) ?? 0) - 1)
  }
  const closed: number[][] = [], open: number[][] = []
  const walk = (start: number): void => {
    const path = [start], at = new Map([[start, 0]])
    for (let v = next.get(start)?.pop(); v !== undefined; v = next.get(v)?.pop()) {
      const k = at.get(v)
      if (k === undefined) {
        at.set(v, path.length)
        path.push(v)
      } else {
        closed.push(path.slice(k))
        for (const u of path.splice(k + 1)) at.delete(u)
      }
    }
    if (path.length > 1) open.push(path)
  }
  // Las tiras empiezan donde sale una arista más de las que llegan
  for (const [v, n] of balance) for (let i = 0; i < n; i++) walk(v)
  for (const [v, l] of next) while (l.length) walk(v)
  return { closed: closed.filter((l) => l.length > 2), open }
}

function rimOf(m: PolyMesh, loops: number[][], closed: boolean, slot: number, out?: Vec3): Rim {
  const pts = loops.map((l) => l.map((v) => m.vert(v))), faces = pts.map(facing)
  let big = 0
  for (let i = 1; i < faces.length; i++) if (v3.len(faces[i]) > v3.len(faces[big])) big = i
  return { loops, closed, out: v3.norm(out ?? faces.reduce(v3.add, ZERO)), center: middle(pts[big], closed), slot }
}

/** El contorno que dejan unas caras al quitarlas, o null si no dejan ninguno. */
export function rimOfFaces(m: PolyMesh, mask: FaceMask): Rim | null {
  const loops = chains(selectionBoundary(m, mask).map(([a, b]) => [a, b])).closed
  if (!loops.length) return null
  let out: Vec3 = [0, 0, 0]
  const slots = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) {
    if (!mask[f]) continue
    const area = m.faceArea(f)
    out = v3.add(out, v3.scale(m.faceNormal(f), area))
    slots.set(m.FM[f], (slots.get(m.FM[f]) ?? 0) + area)
  }
  return rimOf(m, loops, true, [...slots].sort((a, b) => b[1] - a[1])[0][0], out)
}

/** Los bordes abiertos de la malla (o solo los de las aristas pedidas), uno a uno. */
export function openRims(m: PolyMesh, only?: Set<number>): Rim[] {
  const list: [number, number][] = [], slot = new Map<number, number>()
  for (const [key, faces] of m.edges()) {
    if (faces.length !== 1 || (only && !only.has(key))) continue
    const [a, b] = m.edgeFromKey(key), v = m.face(faces[0]), forward = v[(v.indexOf(a) + 1) % v.length] === b
    // La cara que ya está recorre la arista en un sentido; la nueva, en el otro
    list.push(forward ? [b, a] : [a, b])
    slot.set(forward ? b : a, m.FM[faces[0]])
  }
  const { closed, open } = chains(list)
  return [...closed.map((l) => rimOf(m, [l], true, slot.get(l[0]) ?? 0)), ...open.map((l) => rimOf(m, [l], false, slot.get(l[0]) ?? 0))]
}

/** Varios contornos cerrados como uno solo: el borde de fuera y el de dentro de un tubo con grosor. */
export const mergeRims = (m: PolyMesh, rims: Rim[]): Rim => (rims.length === 1 ? rims[0] : rimOf(m, rims.flatMap((r) => r.loops), rims[0].closed, rims[0].slot))

/** Los grupos de caras de una selección que no se tocan entre sí. */
export function islands(m: PolyMesh, mask: FaceMask): FaceMask[] {
  const near: number[][] = Array.from({ length: m.nf }, () => []), done = new Uint8Array(m.nf), out: FaceMask[] = []
  for (const faces of m.edges().values()) for (const f of faces) for (const g of faces) if (f !== g && mask[f] && mask[g]) near[f].push(g)
  for (let f = 0; f < m.nf; f++) {
    if (!mask[f] || done[f]) continue
    const one = new Uint8Array(m.nf), stack = [f]
    done[f] = 1
    while (stack.length) {
      const g = stack.pop()!
      one[g] = 1
      for (const h of near[g]) {
        if (done[h]) continue
        done[h] = 1
        stack.push(h)
      }
    }
    out.push(one)
  }
  return out
}

// ------------------------------------------------------------------ qué vértice va con cuál

/** Un punto de un contorno cerrado, según la parte de su longitud que se lleva recorrida desde el vértice k. */
function walker(pts: Vec3[]): (k: number, part: number) => Vec3 {
  const n = pts.length, sum = [0]
  for (let i = 0; i < n; i++) sum.push(sum[i] + v3.dist(pts[i], pts[(i + 1) % n]))
  const total = sum[n] || 1
  return (k, part) => {
    const s = (sum[k] + part * total) % total
    let lo = 0, hi = n
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (sum[mid] <= s) lo = mid
      else hi = mid
    }
    return v3.lerp(pts[lo], pts[(lo + 1) % n], (s - sum[lo]) / (sum[lo + 1] - sum[lo] || 1))
  }
}

/** Con qué vértice de b empieza el que mejor casa con el primero de a. `same`: vértice a vértice; si no, por lo recorrido. */
function bestStart(a: Vec3[], b: Vec3[], same: boolean): number {
  const n = same ? a.length : 96, step = same ? Math.ceil(n / 1500) : 1
  const wa = walker(a), wb = walker(b), A = Array.from({ length: n }, (_, i) => (same ? a[i] : wa(0, i / n)))
  let best = 0, least = Infinity
  for (let k = 0; k < b.length; k++) {
    let cost = 0
    for (let i = 0; i < n && cost < least; i += step) cost += dist2(A[i], same ? b[(k + i) % n] : wb(k, i / n))
    if (cost < least * (1 - 1e-9)) {
      least = cost
      best = k
    }
  }
  return best
}

/** Lo que cuesta cada travesaño, por poco que sea: sin él saldrían triángulos donde caben cuadros. */
const RUNG = 0.01

/**
 * Los travesaños del puente: qué vértice de `a` va con cuál de `b`, en orden. Con el mismo número de vértices y repartidos
 * parecido salen todo cuadros; si no, los triángulos justos, repartidos para que ninguno quede estirado.
 */
function rungs(a: Vec3[], b: Vec3[], closed: boolean): [number, number][] {
  const na = a.length, nb = b.length
  // Se empieza por un vértice del que tiene menos: seguro que el otro tiene alguno cerca
  if (na > nb) return rungs(b, a, closed).map(([i, j]) => [j, i])
  // De uno en uno, si casan. Dos contornos casi iguales con los vértices repartidos de otra forma saldrían torcidos
  const pair = na === nb && (!closed || na < 3000) ? (closed ? bestStart(a, b, true) : 0) : -1
  const straight = pair >= 0 ? a.reduce((s, p, i) => s + dist2(p, b[(pair + i) % nb]) + RUNG, 0) : Infinity
  const start = closed ? bestStart(a, b, false) : 0
  const ea = closed ? na : na - 1, eb = closed ? nb : nb - 1, w = eb + 1
  if (pair >= 0 && (straight <= na * RUNG * 1.5 || ea * eb > 5e7)) return a.map((_, i) => [i, (pair + i) % nb])
  if (ea * eb > 5e7) throw new KultureError("too_heavy", `Los contornos tienen ${na} y ${nb} vértices: son demasiados para emparejarlos.`, { hint: "Aligera la malla antes con mesh.decimate." })
  // El emparejamiento más corto de todos los posibles (programación dinámica)
  const move = new Uint8Array((ea + 1) * w)
  let prev = new Float64Array(w), cur = new Float64Array(w)
  for (let i = 0; i <= ea; i++) {
    for (let j = 0; j <= eb; j++) {
      const both = i && j ? prev[j - 1] : Infinity, onA = i ? prev[j] : Infinity, onB = j ? cur[j - 1] : Infinity, least = i || j ? Math.min(both, onA, onB) : 0
      move[i * w + j] = least === both ? 0 : least === onA ? 1 : 2
      cur[j] = least + dist2(a[i % na], b[(start + j) % nb]) + RUNG
    }
    ;[prev, cur] = [cur, prev]
  }
  if (straight <= prev[eb] * 1.6) return a.map((_, i) => [i, (pair + i) % nb])
  const out: [number, number][] = []
  for (let i = ea, j = eb; ; ) {
    out.push([i % na, (start + j) % nb])
    if (!i && !j) break
    const k = move[i * w + j]
    if (k !== 2) i--
    if (k !== 1) j--
  }
  out.reverse()
  if (closed) out.pop() // el último es otra vez el primero
  return out
}

// ------------------------------------------------------------------ el camino

/** Giros que acompañan a una curva sin retorcerse (doble reflexión, Wang 2008): llevan la base del principio a cada punto. */
function transport(points: Vec3[], tangents: Vec3[]): Mat4[] {
  const flip = (x: Vec3, v: Vec3): Vec3 => {
    const l = v3.dot(v, v)
    return l > 1e-24 ? v3.sub(x, v3.scale(v, (2 * v3.dot(v, x)) / l)) : x
  }
  let base: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const out: Mat4[] = [m4.identity()]
  for (let i = 1; i < points.length; i++) {
    const v1 = v3.sub(points[i], points[i - 1]), v2 = v3.sub(tangents[i], flip(tangents[i - 1], v1))
    base = base.map((x) => flip(flip(x, v1), v2))
    out.push([...base[0], 0, ...base[1], 0, ...base[2], 0, 0, 0, 0, 1])
  }
  return out
}

/** Largo de los tiradores de una curva que gira `turn` grados entre dos puntos separados una unidad, para que sea un arco. */
const reach = (turn: number): number => (turn < 0.1 ? 1 / 3 : ((2 / 3) * Math.tan((turn / 4) * DEG)) / Math.sin((turn / 2) * DEG))

/** Punto y dirección de una curva de Bézier que sale de p hacia `a` y llega a q viniendo de `b`. */
function arc(p: Vec3, a: Vec3, q: Vec3, b: Vec3, t: number): { at: Vec3; along: Vec3 } {
  const s = 1 - t, c = [p, v3.add(p, a), v3.add(q, b), q], w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t], d = [s * s, 2 * s * t, t * t]
  let at: Vec3 = [0, 0, 0], along: Vec3 = [0, 0, 0]
  for (let i = 0; i < 4; i++) at = v3.add(at, v3.scale(c[i], w[i]))
  for (let i = 0; i < 3; i++) along = v3.add(along, v3.scale(v3.sub(c[i + 1], c[i]), d[i]))
  return { at, along: v3.norm(along) }
}

export type BridgeOptions = { segments?: number; curve?: number; twist?: number; tag: string; slot?: number; /** Cuánto mide la sección a lo largo del puente, respecto a la de los extremos: un número (en el medio) o una lista. */ waist?: number | readonly number[] }

/** El tamaño de la sección en un punto del puente: una curva suave por los números de la lista. */
function girth(waist: BridgeOptions["waist"]): (t: number) => number {
  if (waist === undefined) return () => 1
  const l = typeof waist === "number" ? [1, waist, 1] : [1, ...waist, 1], n = l.length - 1
  return (t) => { const x = Math.min(n - 1e-9, t * n), i = Math.floor(x), u = x - i, s = u * u * (3 - 2 * u); return l[i] + (l[i + 1] - l[i]) * s }
}
export type Bridge = { mesh: PolyMesh; faces: number; segments: number; curve: number; twist: number; length: number; welded: number }

/** Une dos contornos. `drop` son las caras que se quitan (las que tapaban los contornos). */
export function bridge(m: PolyMesh, A: Rim, B: Rim, drop: FaceMask | null, o: BridgeOptions): Bridge {
  const slot = o.slot ?? A.slot, make = A.closed ? tube : ribbon
  let made = make(m, A, B, o)
  // Un travesaño puede caer sobre una arista que ya está. La punta de una tira que cierra un hueco, sobre la de su lado:
  // la comparten las dos caras y queda cosida. Si no cabe otra cara, un tramo de más evita que la compartan cuatro
  const edges = m.edges(), left = (key: number): number[] => (edges.get(key) ?? []).filter((f) => !drop?.[f])
  const goes = (f: number, p: number, q: number): boolean => {
    const v = m.face(f)
    return v[(v.indexOf(p) + 1) % v.length] === q
  }
  const uses = new Map<number, number>()
  for (const s of made.strips) for (const [i, j] of s.steps) uses.set(m.edgeKey(s.a[i], s.b[j]), (uses.get(m.edgeKey(s.a[i], s.b[j])) ?? 0) + 1)
  /** La cara a la que se cose la punta r de una tira suelta, o −1. */
  const seam = (s: Strip, r: number): number => {
    if (A.closed || (r > 0 && r < s.steps.length - 1)) return -1
    const p = s.a[s.steps[r][0]], q = s.b[s.steps[r][1]], f = left(m.edgeKey(p, q))
    return f.length === 1 && (r ? goes(f[0], q, p) : goes(f[0], p, q)) ? f[0] : -1
  }
  const taken = made.strips.map((s) => s.steps.filter(([i, j], r) => {
    const key = m.edgeKey(s.a[i], s.b[j])
    return uses.get(key)! > 1 || (left(key).length > 0 && seam(s, r) < 0)
  }).length)
  if (made.strips.every((s, k) => taken[k] === s.steps.length))
    throw new KultureError("bad_params", "Las paredes nuevas coincidirían con las que ya hay: el hueco ocuparía la cara entera y no quedaría nada alrededor.", { path: "from", hint: "Deja antes un marco en las dos caras con mesh.inset; el puente sale de lo que queda dentro." })
  if (made.segments === 1 && taken.some((n) => n)) made = make(m, A, B, { ...o, segments: 2 })
  const S = made.segments, out = new MeshBuilder(), sewn = new Map<number, Map<number, number[]>>()
  out.appendVertices(m)
  const box = m.bbox(), tiny = Math.max(1e-9, v3.dist(box.min, box.max) * 1e-7)
  let short = false
  const walls = made.strips.map((strip) => {
    const { a, b, steps, ring } = strip
    // Cada travesaño, de un contorno al otro
    const lines = steps.map(([i, j], r) => [a[i], ...Array.from({ length: S - 1 }, (_, s) => out.vertex(ring(r, (s + 1) / S))), b[j]])
    if (steps.some(([i, j]) => v3.dist(m.vert(a[i]), m.vert(b[j])) <= tiny)) short = true
    // Una tira recta de varios tramos: sus puntas van por la arista de al lado, que se parte por los mismos sitios
    if (S > 1 && !made.curve) for (const r of [0, lines.length - 1]) {
      const f = seam(strip, r), inside = lines[r].slice(1, -1)
      if (f < 0) continue
      if (!sewn.has(f)) sewn.set(f, new Map())
      sewn.get(f)!.set(r ? b[steps[r][1]] : a[steps[r][0]], r ? inside.reverse() : inside)
    }
    return lines
  })
  for (let f = 0; f < m.nf; f++) {
    const extra = sewn.get(f)
    if (drop?.[f]) continue
    if (extra) out.face(m.face(f).flatMap((v) => [v, ...(extra.get(v) ?? [])]), m.regionOf(f), m.FM[f])
    else out.copyFace(m, f)
  }
  const before = out.nf
  for (const lines of walls)
    for (let r = 0; r < lines.length - (A.closed ? 0 : 1); r++) {
      const p = lines[r], q = lines[(r + 1) % lines.length]
      for (let s = 0; s < S; s++) out.face([p[s], q[s], q[s + 1], p[s + 1]], o.tag, slot)
    }
  let mesh = out.build()
  // Contornos que ya se tocaban: donde el travesaño no mide nada, sus dos puntas pasan a ser una
  const nv = mesh.nv
  if (short) mesh = collapseShort(mesh, tiny)
  return { mesh, faces: mesh.nf - before, segments: S, curve: made.curve, twist: made.twist, length: made.length, welded: nv - mesh.nv }
}

type Strip = { a: number[]; b: number[]; steps: [number, number][]; ring: (rung: number, t: number) => Vec3 }
type Made = { strips: Strip[]; segments: number; curve: number; twist: number; length: number }

/** Une contornos cerrados con un tubo. La sección gira con el camino, así que conserva su grosor en las curvas. */
function tube(m: PolyMesh, A: Rim, B: Rim, o: BridgeOptions): Made {
  const points = (l: number[]): Vec3[] => l.map((v) => m.vert(v)), D = v3.sub(B.center, A.center), gap = v3.len(D)
  // Sin una dirección clara (caras que se anulan), se sale hacia el otro contorno
  const from = v3.len(A.out) > 0.5 ? A.out : v3.norm(D), to = v3.len(B.out) > 0.5 ? v3.neg(B.out) : v3.norm(D), turn = angle(from, to)
  const curve = o.curve ?? (turn > 20 ? 1 : 0), asked = o.twist ?? 0
  const wide = girth(o.waist), segments = o.segments ?? Math.max(curve ? Math.max(8, Math.ceil(turn / 11.25)) : 1, Math.ceil(Math.abs(asked) / 11.25), o.waist === undefined ? 1 : 8 * (typeof o.waist === "number" ? 1 : o.waist.length))
  const size = Math.max(...[A, B].map((r) => Math.max(...r.loops.flatMap((l) => points(l).map((p) => v3.dist(p, r.center))))))
  if (turn > 135 && (!curve || gap < size * 1e-3))
    throw new KultureError("bad_params", "Los dos contornos miran hacia el mismo lado: un puente recto entre ellos se cruzaría consigo mismo.", {
      path: "curve",
      hint: gap < size * 1e-3 ? "Están uno dentro del otro y uno de los dos está del revés: la superficie de dentro tiene que mirar al hueco." : "Quita `curve: 0`: saldrá en arco, como un asa.",
    })
  // El camino del centro y cómo gira la sección al recorrerlo, con pasos finos para que el giro sea exacto
  const fine = Math.ceil(48 / segments), n = segments * fine, h = curve * gap * reach(turn)
  const spine = Array.from({ length: n + 1 }, (_, i) => (curve ? arc(A.center, v3.scale(from, h), B.center, v3.scale(to, -h), i / n) : { at: v3.lerp(A.center, B.center, i / n), along: from }))
  const axis = v3.cross(from, to), frames = curve ? transport(spine.map((s) => s.at), spine.map((s) => s.along)) : spine.map((_, i) => (v3.len(axis) > 1e-9 ? m4.rotationAxis(axis, (turn * i) / n) : m4.identity()))
  const back = m4.invert(frames[n]), spin = (deg: number): Mat4 => m4.rotationAxis(from, deg)
  // Los contornos de una tapa con agujeros se emparejan por tamaño y sitio, el de fuera primero
  const side = (r: Rim, local: (p: Vec3) => Vec3) => r.loops.map((l) => {
    const pts = points(l).map((p) => local(v3.sub(p, r.center))), area = facing(pts)
    return { l, pts, c: middle(pts, true), area: v3.len(area) * Math.sign(v3.dot(area, from) || 1) }
  })
  const first = side(A, (p) => m4.dir(spin(asked), p)).sort((x, y) => Math.abs(y.area) - Math.abs(x.area))
  // Del revés: al recorrer un contorno hacia delante, el otro va hacia atrás
  const rest = side({ ...B, loops: B.loops.map((l) => [...l].reverse()) }, (p) => m4.dir(back, p))
  let twist = asked, settled = false
  const strips = first.map((x): Strip => {
    const cost = (y: (typeof rest)[number]): number => v3.dist(x.c, y.c) + Math.abs(Math.sqrt(Math.abs(x.area)) - Math.sqrt(Math.abs(y.area))) + (x.area * y.area < 0 ? size * 1e3 : 0)
    let k = 0
    for (let i = 1; i < rest.length; i++) if (cost(rest[i]) < cost(rest[k])) k = i
    const [y] = rest.splice(k, 1)
    // Se comparan solo las formas: centradas y del mismo tamaño
    const shape = (pts: Vec3[], c: Vec3): Vec3[] => {
      const r = Math.sqrt(pts.reduce((s, p) => s + dist2(p, c), 0) / pts.length) || 1
      return pts.map((p) => v3.scale(v3.sub(p, c), 1 / r))
    }
    const a = shape(x.pts, x.c), b = shape(y.pts, y.c), steps = rungs(a, b, true)
    if (!settled) {
      // Lo que queda por girar para que los travesaños no vayan torcidos, medido en el contorno de fuera
      let s = 0, c = 0
      for (const [i, j] of steps) {
        s += v3.dot(from, v3.cross(a[i], b[j]))
        c += v3.dot(a[i], b[j]) - v3.dot(a[i], from) * v3.dot(b[j], from)
      }
      const left = Math.atan2(s, c) / DEG
      if (Math.abs(left) > 1e-6) twist += left
      settled = true
    }
    const near = points(x.l).map((p) => v3.sub(p, A.center)), back = spin(-twist), far = y.pts.map((p) => m4.dir(back, p)), A3 = points(x.l), B3 = points(y.l)
    // Recto y sin giro pedido, cada travesaño es una línea recta: las paredes salen planas
    const ring = !curve && o.twist === undefined && o.waist === undefined
      ? (r: number, t: number) => v3.lerp(A3[steps[r][0]], B3[steps[r][1]], t)
      : (r: number, t: number) => {
          const i = Math.round(t * n)
          return v3.add(spine[i].at, v3.scale(m4.dir(frames[i], m4.dir(spin(twist * t), v3.lerp(near[steps[r][0]], far[steps[r][1]], t))), wide(t)))
        }
    return { a: x.l, b: y.l, steps, ring }
  })
  // Si los contornos están girados entre sí, las paredes se tuercen: también eso pide tramos
  const want = Math.min(256, Math.ceil(Math.abs(twist) / 11.25 - 1e-6))
  if (o.segments === undefined && want > segments) return tube(m, A, B, { ...o, segments: want })
  let length = 0
  for (let i = 1; i <= n; i++) length += v3.dist(spine[i].at, spine[i - 1].at)
  return { strips, segments, curve, twist, length }
}

/** Une dos bordes sueltos con una tira. Con `curve`, sale siguiendo la superficie de cada lado. */
function ribbon(m: PolyMesh, A: Rim, B: Rim, o: BridgeOptions): Made {
  const edges = m.edges()
  const side = (l: number[]) => {
    const ways = l.map((): Vec3 => [0, 0, 0])
    for (let i = 0; i + 1 < l.length; i++) {
      const f = edges.get(m.edgeKey(l[i], l[i + 1]))![0], w = v3.norm(v3.cross(m.faceNormal(f), v3.sub(m.vert(l[i + 1]), m.vert(l[i]))))
      ways[i] = v3.add(ways[i], w)
      ways[i + 1] = v3.add(ways[i + 1], w)
    }
    return { p: l.map((v) => m.vert(v)), w: ways.map(v3.norm) }
  }
  const a = A.loops[0], b = [...B.loops[0]].reverse(), x = side(a), y0 = side(B.loops[0]), y = { p: y0.p.reverse(), w: y0.w.reverse() }
  // Se mira el sentido de los dos bordes, no lo lejos que están
  const ends = (p: Vec3[], q: Vec3[]) => dist2(v3.sub(p[p.length - 1], p[0]), v3.sub(q[q.length - 1], q[0]))
  if (ends(x.p, y.p) > ends(x.p, [...y.p].reverse()) * 1.25)
    throw new KultureError("bad_params", "Los dos bordes son de superficies que miran a lados contrarios: la tira saldría retorcida.", { path: "to", hint: "Da la vuelta a una de las dos con mesh.flip antes de juntarlas en un objeto." })
  const curve = o.curve ?? 0, unit = Math.max(v3.dist(x.p[0], x.p[x.p.length - 1]), 1e-9), steps = rungs(x.p.map((p) => v3.scale(v3.sub(p, A.center), 1 / unit)), y.p.map((p) => v3.scale(v3.sub(p, B.center), 1 / unit)), false)
  const turns = steps.map(([i, j]) => angle(x.w[i], v3.neg(y.w[j]))), segments = o.segments ?? (curve ? Math.max(4, Math.ceil(Math.max(...turns) / 11.25)) : 1)
  const ring = (r: number, t: number): Vec3 => {
    const [i, j] = steps[r], h = curve * v3.dist(x.p[i], y.p[j]) * reach(turns[r])
    return arc(x.p[i], v3.scale(x.w[i], h), y.p[j], v3.scale(y.w[j], h), t).at
  }
  const mid = steps.length >> 1, path = Array.from({ length: 17 }, (_, i) => (curve ? ring(mid, i / 16) : v3.lerp(x.p[steps[mid][0]], y.p[steps[mid][1]], i / 16)))
  return {
    strips: [{ a, b, steps, ring: curve ? ring : (r, t) => v3.lerp(x.p[steps[r][0]], y.p[steps[r][1]], t) }],
    segments, curve, twist: 0, length: path.slice(1).reduce((s, p, i) => s + v3.dist(p, path[i]), 0),
  }
}
