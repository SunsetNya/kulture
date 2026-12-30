// Figuras básicas. Todas nacen centradas en el origen, con las caras mirando hacia fuera y con regiones
// con nombre, para que una IA pueda decir «extruye la región top» sin contar índices.
// Ejes: +X derecha, -Y frente, +Z arriba.

import { type Vec3, v3 } from "../math/vec.ts"
import { MeshBuilder, PolyMesh } from "./mesh.ts"

const TAU = Math.PI * 2

/** Caja. `segments` divide cada eje. Regiones: top, bottom, front, back, left, right. */
export function box(size: Vec3 = [1, 1, 1], segments: Vec3 = [1, 1, 1]): PolyMesh {
  const b = new MeshBuilder()
  const [nx, ny, nz] = segments.map((s) => Math.max(1, Math.round(s)))
  const ids = new Map<number, number>()
  const key = (i: number, j: number, k: number) => (i * (ny + 1) + j) * (nz + 1) + k
  const vert = (i: number, j: number, k: number) => {
    const kk = key(i, j, k)
    let id = ids.get(kk)
    if (id === undefined) {
      id = b.vertex([(i / nx - 0.5) * size[0], (j / ny - 0.5) * size[1], (k / nz - 0.5) * size[2]])
      ids.set(kk, id)
    }
    return id
  }
  for (let j = 0; j < ny; j++)
    for (let k = 0; k < nz; k++) {
      b.face([vert(nx, j, k), vert(nx, j + 1, k), vert(nx, j + 1, k + 1), vert(nx, j, k + 1)], "right")
      b.face([vert(0, j, k), vert(0, j, k + 1), vert(0, j + 1, k + 1), vert(0, j + 1, k)], "left")
    }
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++) {
      b.face([vert(i, ny, k), vert(i, ny, k + 1), vert(i + 1, ny, k + 1), vert(i + 1, ny, k)], "back")
      b.face([vert(i, 0, k), vert(i + 1, 0, k), vert(i + 1, 0, k + 1), vert(i, 0, k + 1)], "front")
    }
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      b.face([vert(i, j, nz), vert(i + 1, j, nz), vert(i + 1, j + 1, nz), vert(i, j + 1, nz)], "top")
      b.face([vert(i, j, 0), vert(i, j + 1, 0), vert(i + 1, j + 1, 0), vert(i + 1, j, 0)], "bottom")
    }
  return b.build()
}

/** Plano en XY mirando a +Z. Región: surface. */
export function plane(size: [number, number] = [1, 1], segments: [number, number] = [1, 1]): PolyMesh {
  const b = new MeshBuilder()
  const nx = Math.max(1, Math.round(segments[0])), ny = Math.max(1, Math.round(segments[1]))
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) b.vertex([(i / nx - 0.5) * size[0], (j / ny - 0.5) * size[1], 0])
  const id = (i: number, j: number) => j * (nx + 1) + i
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) b.face([id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)], "surface")
  return b.build()
}

/**
 * Cilindro a lo largo de Z. Con radiusTop distinto sale un tronco de cono; con radiusTop 0, un cono.
 * Regiones: side, top, bottom. `caps`: "ngon" (una cara por tapa), "fan" (triángulos al centro) o "none".
 */
export function cylinder(opts: {
  radius?: number
  radiusTop?: number
  height?: number
  segments?: number
  rings?: number
  caps?: "ngon" | "fan" | "none"
} = {}): PolyMesh {
  const r0 = opts.radius ?? 0.5
  const r1 = opts.radiusTop ?? r0
  const h = opts.height ?? 1
  const n = Math.max(3, Math.round(opts.segments ?? 24))
  const rings = Math.max(1, Math.round(opts.rings ?? 1))
  const caps = opts.caps ?? "ngon"
  const b = new MeshBuilder()
  const row: number[][] = []
  for (let k = 0; k <= rings; k++) {
    const t = k / rings
    const r = r0 + (r1 - r0) * t
    const z = (t - 0.5) * h
    if (r < 1e-9) {
      const apex = b.vertex([0, 0, z])
      row.push(new Array(n).fill(apex))
    } else {
      const ring: number[] = []
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU
        ring.push(b.vertex([Math.cos(a) * r, Math.sin(a) * r, z]))
      }
      row.push(ring)
    }
  }
  for (let k = 0; k < rings; k++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      b.face([row[k][i], row[k][j], row[k + 1][j], row[k + 1][i]], "side")
    }
  const cap = (ring: number[], z: number, up: boolean, region: string, r: number) => {
    if (caps === "none" || r < 1e-9) return
    const loop = up ? ring : [...ring].reverse()
    if (caps === "ngon") b.face(loop, region)
    else {
      const c = b.vertex([0, 0, z])
      for (let i = 0; i < n; i++) b.face([c, loop[i], loop[(i + 1) % n]], region)
    }
  }
  cap(row[rings], h / 2, true, "top", r1)
  cap(row[0], -h / 2, false, "bottom", r0)
  return b.build()
}

/** Esfera de meridianos y paralelos. Región: surface. */
export function uvSphere(radius = 0.5, segments = 32, rings = 16): PolyMesh {
  const b = new MeshBuilder()
  const n = Math.max(3, Math.round(segments)), m = Math.max(2, Math.round(rings))
  const top = b.vertex([0, 0, radius])
  const rows: number[][] = []
  for (let k = 1; k < m; k++) {
    const phi = (k / m) * Math.PI
    const row: number[] = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU
      row.push(b.vertex([Math.sin(phi) * Math.cos(a) * radius, Math.sin(phi) * Math.sin(a) * radius, Math.cos(phi) * radius]))
    }
    rows.push(row)
  }
  const bottom = b.vertex([0, 0, -radius])
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    b.face([top, rows[0][i], rows[0][j]], "surface")
    for (let k = 0; k + 1 < rows.length; k++) b.face([rows[k][i], rows[k + 1][i], rows[k + 1][j], rows[k][j]], "surface")
    b.face([bottom, rows[rows.length - 1][j], rows[rows.length - 1][i]], "surface")
  }
  return b.build()
}

/** Esfera de quads (un cubo inflado): la mejor topología para subdividir y esculpir. Región: surface. */
export function quadSphere(radius = 0.5, segments = 8): PolyMesh {
  const cube = box([2, 2, 2], [segments, segments, segments])
  const P = cube.P.slice()
  for (let i = 0; i < P.length; i += 3) {
    // Reparto uniforme: mapeo cubo→esfera que conserva mejor el área que una normalización directa
    const x = P[i], y = P[i + 1], z = P[i + 2]
    const sx = x * Math.sqrt(1 - (y * y) / 2 - (z * z) / 2 + (y * y * z * z) / 3)
    const sy = y * Math.sqrt(1 - (z * z) / 2 - (x * x) / 2 + (z * z * x * x) / 3)
    const sz = z * Math.sqrt(1 - (x * x) / 2 - (y * y) / 2 + (x * x * y * y) / 3)
    P[i] = sx * radius
    P[i + 1] = sy * radius
    P[i + 2] = sz * radius
  }
  const FR = new Array(cube.nf).fill(1)
  return new PolyMesh(P, cube.FO, cube.FV, FR, cube.FM, ["", "surface"])
}

/** Icosfera: triángulos casi iguales. Región: surface. */
export function icoSphere(radius = 0.5, subdivisions = 2): PolyMesh {
  const t = (1 + Math.sqrt(5)) / 2
  let verts: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((p) => v3.norm(p as Vec3))
  let faces: number[][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ]
  for (let s = 0; s < Math.min(6, Math.max(0, Math.round(subdivisions))); s++) {
    const mid = new Map<number, number>()
    const midpoint = (a: number, c: number) => {
      const key = a < c ? a * 1e7 + c : c * 1e7 + a
      let id = mid.get(key)
      if (id === undefined) {
        id = verts.length
        verts.push(v3.norm(v3.add(verts[a], verts[c])))
        mid.set(key, id)
      }
      return id
    }
    const next: number[][] = []
    for (const [a, c, d] of faces) {
      const ac = midpoint(a, c), cd = midpoint(c, d), da = midpoint(d, a)
      next.push([a, ac, da], [c, cd, ac], [d, da, cd], [ac, cd, da])
    }
    faces = next
  }
  const b = new MeshBuilder()
  for (const p of verts) b.vertex(v3.scale(p, radius))
  for (const f of faces) b.face(f, "surface")
  return b.build()
}

/** Toro en el plano XY. Región: surface. */
export function torus(radius = 0.5, tube = 0.15, segments = 32, sides = 12): PolyMesh {
  const b = new MeshBuilder()
  const n = Math.max(3, Math.round(segments)), m = Math.max(3, Math.round(sides))
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU
    for (let j = 0; j < m; j++) {
      const c = (j / m) * TAU
      const r = radius + Math.cos(c) * tube
      b.vertex([Math.cos(a) * r, Math.sin(a) * r, Math.sin(c) * tube])
    }
  }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < m; j++) {
      const i2 = (i + 1) % n, j2 = (j + 1) % m
      b.face([i * m + j, i2 * m + j, i2 * m + j2, i * m + j2], "surface")
    }
  return b.build()
}

/** Cápsula a lo largo de Z: cilindro con dos semiesferas. `height` es la altura total. Regiones: side, top, bottom. */
export function capsule(radius = 0.25, height = 1, segments = 24, rings = 8): PolyMesh {
  const b = new MeshBuilder()
  const n = Math.max(3, Math.round(segments)), m = Math.max(1, Math.round(rings))
  const half = Math.max(0, height / 2 - radius)
  const rows: { ring: number[]; region: string }[] = []
  const top = b.vertex([0, 0, half + radius])
  for (let k = 1; k <= m; k++) {
    const phi = (k / m) * (Math.PI / 2)
    const ring: number[] = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU
      ring.push(b.vertex([Math.sin(phi) * Math.cos(a) * radius, Math.sin(phi) * Math.sin(a) * radius, half + Math.cos(phi) * radius]))
    }
    rows.push({ ring, region: "top" })
  }
  for (let k = 0; k < m; k++) {
    const phi = Math.PI / 2 + (k / m) * (Math.PI / 2)
    const ring: number[] = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU
      ring.push(b.vertex([Math.sin(phi) * Math.cos(a) * radius, Math.sin(phi) * Math.sin(a) * radius, -half + Math.cos(phi) * radius]))
    }
    rows.push({ ring, region: k === 0 ? "side" : "bottom" })
  }
  const bottom = b.vertex([0, 0, -half - radius])
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    b.face([top, rows[0].ring[i], rows[0].ring[j]], "top")
    for (let k = 0; k + 1 < rows.length; k++)
      b.face([rows[k].ring[i], rows[k + 1].ring[i], rows[k + 1].ring[j], rows[k].ring[j]], rows[k + 1].region)
    const last = rows[rows.length - 1].ring
    b.face([bottom, last[j], last[i]], "bottom")
  }
  return b.build()
}

/**
 * Torno: gira un perfil (puntos [radio, altura]) alrededor de Z. Para copas, columnas, botellas, cascos...
 * Regiones: surface, y top/bottom si se cierran las tapas.
 */
export function lathe(profile: [number, number][], segments = 32, opts: { caps?: boolean; angle?: number } = {}): PolyMesh {
  const b = new MeshBuilder(), n = Math.max(3, Math.round(segments)), angle = Math.min(360, Math.max(1, opts.angle ?? 360)), whole = angle >= 359.999, caps = opts.caps !== false
  const eps = 1e-7 * Math.max(...profile.flat().map(Math.abs)), onAxis = (p: [number, number]) => Math.abs(p[0]) <= eps, same = (p: [number, number], q: [number, number]) => Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps
  let line = profile.filter((p, i) => !i || !same(p, profile[i - 1]))
  // Si acaba donde empieza es un anillo: no tiene extremos que tapar
  const shut = line.length > 3 && same(line[0], line[line.length - 1]), ring = shut && !onAxis(line[0])
  if (shut) line.pop()
  // Hacia fuera, según por qué lado deja su área el perfil una vez cerrado por el eje
  const loop: [number, number][] = ring ? line : [...line, [0, line[line.length - 1][1]], [0, line[0][1]]]
  const up = loop.reduce((a, p, i) => a + p[0] * loop[(i + 1) % loop.length][1] - loop[(i + 1) % loop.length][0] * p[1], 0) >= -eps * eps
  // Un corte incompleto se tapa de verdad: por arriba, por abajo y por los dos lados
  const slice = caps && !whole, extra = { first: false, last: false }
  if (slice && !ring) {
    if (!onAxis(line[0])) (line = [[0, line[0][1]], ...line]), (extra.first = true)
    if (!onAxis(line[line.length - 1])) (line = [...line, [0, line[line.length - 1][1]]]), (extra.last = true)
  }
  const cols = whole ? n : n + 1
  const rows = line.map(([r, z]) => {
    if (Math.abs(r) <= eps) return new Array<number>(cols).fill(b.vertex([0, 0, z]))
    return Array.from({ length: cols }, (_, i) => {
      const a = (i / n) * angle * (Math.PI / 180)
      return b.vertex([Math.cos(a) * r, Math.sin(a) * r, z])
    })
  })
  const last = rows.length - 1
  for (let k = 0; k < (ring ? rows.length : last); k++) {
    const p = rows[k], q = rows[(k + 1) % rows.length], region = extra.first && !k ? (up ? "bottom" : "top") : extra.last && k === last - 1 ? (up ? "top" : "bottom") : "surface"
    for (let i = 0; i < n; i++) {
      const j = whole ? (i + 1) % n : i + 1, quad = [p[i], p[j], q[j], q[i]]
      b.face(up ? quad : quad.reverse(), region)
    }
  }
  if (caps && whole && !ring) {
    const lo = up ? rows[0] : rows[last], hi = up ? rows[last] : rows[0]
    if (new Set(hi).size > 2) b.face(hi, "top")
    if (new Set(lo).size > 2) b.face([...lo].reverse(), "bottom")
  }
  if (slice) {
    const start = rows.map((r) => r[0]), end = rows.map((r) => r[n])
    b.face(up ? start : start.reverse(), "start")
    b.face(up ? end.reverse() : end, "end")
  }
  return b.build()
}

/**
 * Tubo a lo largo de un camino de puntos, con radio constante o uno por punto. Para cuernos, tentáculos,
 * cables, brazos, colas... Regiones: side, start, end.
 */
export function tube(path: Vec3[], radius: number | number[] = 0.1, segments = 12, opts: { caps?: boolean } = {}): PolyMesh {
  const b = new MeshBuilder()
  const n = Math.max(3, Math.round(segments))
  const rAt = (i: number) => (Array.isArray(radius) ? radius[Math.min(i, radius.length - 1)] : radius)
  // Marco que se transporta a lo largo del camino para que el tubo no se retuerza
  let tangent: Vec3 = v3.norm(v3.sub(path[1], path[0]))
  let normal: Vec3 = Math.abs(tangent[2]) < 0.9 ? v3.norm(v3.cross(tangent, [0, 0, 1])) : v3.norm(v3.cross(tangent, [1, 0, 0]))
  const rings: number[][] = []
  for (let i = 0; i < path.length; i++) {
    const prev = path[Math.max(0, i - 1)], next = path[Math.min(path.length - 1, i + 1)]
    const t = v3.norm(v3.sub(next, prev))
    const axis = v3.cross(tangent, t)
    const s = v3.len(axis)
    if (s > 1e-9) {
      // Rota la normal lo mismo que giró la tangente (fórmula de Rodrigues)
      const k = v3.scale(axis, 1 / s)
      const c = Math.min(1, Math.max(-1, v3.dot(tangent, t)))
      const ang = Math.atan2(s, c)
      const cosA = Math.cos(ang), sinA = Math.sin(ang)
      normal = v3.norm(
        v3.add(v3.add(v3.scale(normal, cosA), v3.scale(v3.cross(k, normal), sinA)), v3.scale(k, v3.dot(k, normal) * (1 - cosA))),
      )
    }
    tangent = t
    const binormal = v3.cross(tangent, normal)
    const r = rAt(i)
    if (r < 1e-9) {
      rings.push(new Array(n).fill(b.vertex(path[i])))
      continue
    }
    const ring: number[] = []
    for (let j = 0; j < n; j++) {
      const a = (j / n) * TAU
      ring.push(b.vertex(v3.add(path[i], v3.add(v3.scale(normal, Math.cos(a) * r), v3.scale(binormal, Math.sin(a) * r)))))
    }
    rings.push(ring)
  }
  for (let i = 0; i + 1 < rings.length; i++)
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n
      b.face([rings[i][j], rings[i][k], rings[i + 1][k], rings[i + 1][j]], "side")
    }
  if (opts.caps !== false) {
    if (new Set(rings[0]).size > 2) b.face([...rings[0]].reverse(), "start")
    const last = rings[rings.length - 1]
    if (new Set(last).size > 2) b.face(last, "end")
  }
  return b.build()
}
