// Arcilla: modelado orgánico con formas implícitas. En vez de empujar vértices, la IA describe bultos
// (esferas, cápsulas, cajas redondeadas...) que se FUNDEN entre sí con suavidad, como barro. Cada forma es una
// función de distancia con signo (negativa dentro, positiva fuera) y la superficie es donde vale cero.
// Es el equivalente, para una IA, de «añadir barro aquí» y «quitar barro allá».

import { type Vec3, m4, v3, hypot, hypot2 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { lazily } from "../core/lazy.ts"
import { through } from "./through.ts"

const std = lazily(import.meta.url)<typeof import("../script/std.ts")>("../script/std.ts")

export const CLAY_SHAPES = ["sphere", "ellipsoid", "capsule", "box", "cylinder", "torus", "limb", "skin", "group"] as const
export const CLAY_MODES = ["add", "subtract", "intersect"] as const

export type ClayPart = {
  name: string
  shape: (typeof CLAY_SHAPES)[number]
  /** add suma barro, subtract lo quita, intersect se queda solo con lo que coincide. */
  mode: (typeof CLAY_MODES)[number]
  /** Radio de fusión de esta pieza con lo anterior, en metros (si falta, el de la arcilla). */
  blend?: number
  at?: Vec3
  rotate?: Vec3
  radius?: number | number[]
  radii?: Vec3
  from?: Vec3
  to?: Vec3
  radius2?: number
  size?: Vec3
  round?: number
  tube?: number
  /** limb: por dónde va, y en cada punto su medio ancho (radius), lo que sale hacia `facing` (front) y hacia el otro lado (back). */
  path?: Vec3[]
  front?: number | number[]
  back?: number | number[]
  facing?: Vec3 | Vec3[]
  square?: number | number[]
  ends?: number | [number, number]
  /** skin: por dónde pasa la piel, [x, y, z] o [x, y, z, lo que puede apartarse], en metros; se mira desde `at`. */
  points?: number[][]
  /** group: piezas que se funden entre ellas antes de juntarse con lo demás. */
  parts?: ClayPart[]
  /** Donde nace: cerca de ese punto se funde con otro radio. */
  joint?: { at: Vec3; radius: number; blend: number }
  /** limb sin `facing`: hacia dónde mira en su primer punto. Solo lo pone el espejo, para que la copia mire a su lado. */
  start?: Vec3
}

export type ClayDef = {
  parts: ClayPart[]
  /** Celdas a lo largo del lado más largo: 48 boceto, 96 normal, 160+ detalle. */
  resolution: number
  /** Radio de fusión por defecto, en metros. */
  blend: number
  /** Simetría: las piezas que no están en el plano se duplican reflejadas. */
  mirror: 0 | 1 | 2 | null
}

export type Compiled = {
  name: string
  mode: ClayPart["mode"]
  k: number
  /** Centro y radio de una esfera que contiene la forma. */
  cx: number
  cy: number
  cz: number
  bound: number
  eval: (x: number, y: number, z: number) => number
  /** Con qué radio se funde en ese punto, si no es el mismo en todas partes. `k` es el mayor. */
  kAt?: (x: number, y: number, z: number) => number
  /** A qué distancia está por lo menos, sin medirla: sirve para descartarla. Si falta, lo dice la esfera que la contiene. */
  apart?: (x: number, y: number, z: number) => number
  /** Si su distancia es aproximada: lo menos que puede medir a `far` de ella. Si falta, `far`. */
  low?: (far: number) => number
  /** Si lo que mide puede cambiar más deprisa que lo que se anda: algo que nunca es mayor y que no lo hace. Si falta, lo que mide. */
  floor?: (x: number, y: number, z: number) => number
  /** Lo mismo, más barato, para los puntos a menos de `half` de ese centro. `reach`: con cuánto se funde lo que salga. */
  narrow?: (x: number, y: number, z: number, half: number, reach?: number) => Compiled
  /** Lo que ya está hecho para un rincón, para un rincón de él: solo si sale a cuenta. */
  corner?: (x: number, y: number, z: number, half: number) => Compiled
}

const PARAMS: Record<ClayPart["shape"], { required: string[]; optional: string[]; example: Record<string, unknown> }> = {
  sphere: { required: ["at", "radius"], optional: [], example: { name: "cabeza", shape: "sphere", at: [0, 0, 1.7], radius: 0.12 } },
  ellipsoid: { required: ["at", "radii"], optional: ["rotate"], example: { name: "torso", shape: "ellipsoid", at: [0, 0, 1.3], radii: [0.2, 0.13, 0.28] } },
  capsule: { required: ["from", "to", "radius"], optional: ["radius2"], example: { name: "brazo", shape: "capsule", from: [0.24, 0, 1.5], to: [0.34, 0, 1.2], radius: 0.055, radius2: 0.045 } },
  box: { required: ["at", "size"], optional: ["round", "rotate"], example: { name: "pecho", shape: "box", at: [0, 0, 1.4], size: [0.4, 0.22, 0.3], round: 0.05 } },
  cylinder: { required: ["from", "to", "radius"], optional: ["round"], example: { name: "cuello", shape: "cylinder", from: [0, 0, 1.55], to: [0, 0, 1.68], radius: 0.05 } },
  torus: { required: ["at", "radius", "tube"], optional: ["rotate"], example: { name: "aro", shape: "torus", at: [0, 0, 1.1], radius: 0.2, tube: 0.03 } },
  limb: { required: ["path", "radius"], optional: ["front", "back", "facing", "square", "ends"], example: { name: "pierna", shape: "limb", path: [[0.1, 0, 0.9], [0.1, -0.01, 0.5], [0.1, 0.01, 0.32], [0.1, 0, 0.08]], radius: [0.08, 0.05, 0.052, 0.034], front: [0.08, 0.055, 0.045, 0.035], back: [0.09, 0.05, 0.07, 0.035], facing: [0, -1, 0] } },
  skin: { required: ["at", "points"], optional: [], example: { name: "cara", shape: "skin", at: [0, 0, 1.6], points: [[0, -0.09, 1.6], [0.07, 0, 1.6], [-0.07, 0, 1.6], [0, 0.1, 1.6], [0, 0, 1.72], [0, -0.02, 1.49], [0, -0.108, 1.57, 0.001]] } },
  group: { required: ["parts"], optional: [], example: { name: "dedo", shape: "group", blend: 0.001, joint: { at: [0, 0, 0], radius: 0.02, blend: 0.008 }, parts: [{ name: "falange", shape: "capsule", from: [0, 0, 0], to: [0.04, 0, 0], radius: 0.009 }] } },
}

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))
const isPos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0

/** Comprueba y normaliza la descripción de una pieza de arcilla. Los errores dicen qué le falta a esa forma. */
export function normalizePart(raw: unknown, path: string): ClayPart {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new KultureError("bad_params", `"${path}" debe ser un objeto que describe una pieza de arcilla.`, { path, example: PARAMS.sphere.example })
  const p = raw as Record<string, unknown>
  const shapes = CLAY_SHAPES as readonly string[]
  if (typeof p.shape !== "string" || !shapes.includes(p.shape))
    throw new KultureError("bad_params", `"${path}.shape" debe ser una de: ${shapes.join(", ")}.`, {
      path: `${path}.shape`,
      received: p.shape,
      hint: typeof p.shape === "string" ? `Para un cono usa capsule con radius2: 0.${suggest(p.shape, [...shapes])}` : undefined,
      example: PARAMS.capsule.example,
    })
  const shape = p.shape as ClayPart["shape"]
  const spec = PARAMS[shape]
  if (typeof p.name !== "string" || !p.name) throw new KultureError("bad_params", `A "${path}" le falta \`name\`: cada pieza de arcilla lleva nombre (será su región al convertirla en malla).`, { path: `${path}.name`, example: spec.example })
  const mode = (p.mode ?? "add") as ClayPart["mode"]
  if (!(CLAY_MODES as readonly string[]).includes(mode))
    throw new KultureError("bad_params", `"${path}.mode" debe ser add, subtract o intersect.`, { path: `${path}.mode`, received: p.mode })
  const allowed = ["name", "shape", "mode", "blend", "joint", ...spec.required, ...spec.optional]
  for (const key of Object.keys(p))
    if (!allowed.includes(key))
      throw new KultureError("bad_params", `La forma ${shape} no admite "${key}" (en ${path}).`, {
        path: `${path}.${key}`,
        hint: `${shape} usa: ${[...spec.required, ...spec.optional.map((o) => o + "?")].join(", ")}; además name, mode, blend y joint.${suggest(key, allowed)}`,
        example: spec.example,
      })
  for (const key of spec.required)
    if (p[key] === undefined)
      throw new KultureError("bad_params", `A la pieza "${p.name}" (${shape}) le falta \`${key}\`.`, {
        path: `${path}.${key}`,
        hint: `${shape} necesita: ${spec.required.join(", ")}.`,
        example: spec.example,
      })
  const vec = (key: string) => {
    if (p[key] !== undefined && !isVec3(p[key])) throw new KultureError("bad_params", `"${path}.${key}" debe ser un vector [x, y, z].`, { path: `${path}.${key}`, received: p[key] })
  }
  const pos = (key: string, allowZero = false) => {
    const v = p[key]
    if (v === undefined) return
    if (!(isPos(v) || (allowZero && v === 0))) throw new KultureError("bad_params", `"${path}.${key}" debe ser un número ${allowZero ? "≥ 0" : "positivo"} (metros).`, { path: `${path}.${key}`, received: v })
  }
  for (const k of ["at", "rotate", "from", "to"]) vec(k)
  if (p.joint !== undefined) {
    const j = p.joint as { at?: unknown; radius?: unknown; blend?: unknown } | null
    if (!j || typeof j !== "object" || !isVec3(j.at) || !isPos(j.radius) || typeof j.blend !== "number" || !(j.blend >= 0)) throw new KultureError("bad_params", `"${path}.joint" es { at: [x, y, z], radius, blend }: a menos de \`radius\` de \`at\`, la pieza se funde con \`blend\`.`, { path: `${path}.joint`, received: p.joint, example: PARAMS.group.example })
  }
  if (shape === "limb") return limbPart(p, path)
  if (shape === "skin") {
    const pts = p.points, ok = (q: unknown): boolean => Array.isArray(q) && (q.length === 3 || (q.length === 4 && q[3] >= 0)) && q.every((n) => typeof n === "number" && Number.isFinite(n))
    if (!Array.isArray(pts) || pts.length < 6 || pts.length > 1500) throw new KultureError("bad_params", `"${path}.points" es una lista de 6 a 1500 puntos [x, y, z] por los que pasa la piel, por todos los lados de \`at\`.`, { path: `${path}.points`, received: Array.isArray(pts) ? pts.length : pts, example: spec.example })
    const odd = pts.findIndex((q) => !ok(q)), near = odd < 0 ? pts.findIndex((q: number[]) => v3.dist([q[0], q[1], q[2]], p.at as Vec3) < 1e-6) : -1
    if (odd >= 0 || near >= 0) throw new KultureError("bad_params", odd >= 0 ? `"${path}.points[${odd}]" es [x, y, z], o [x, y, z, lo que puede apartarse la piel de él] (metros).` : `"${path}.points[${near}]" está en el mismo centro: desde ahí no mira a ninguna parte.`, { path: `${path}.points[${Math.max(odd, near)}]`, received: pts[Math.max(odd, near)] })
  }
  if (shape === "group") {
    if (!Array.isArray(p.parts) || !p.parts.length) throw new KultureError("bad_params", `"${path}.parts" es la lista de piezas del grupo.`, { path: `${path}.parts`, example: spec.example })
    const parts = p.parts.map((q, i) => normalizePart(q, `${path}.parts[${i}]`))
    if (!parts.some((q) => q.mode === "add")) throw new KultureError("bad_params", `En el grupo "${p.name}" ninguna pieza suma: no hay nada que recortar.`, { path: `${path}.parts` })
    pos("blend", true)
    return { ...(p as unknown as ClayPart), name: p.name, shape, mode, parts }
  }
  for (const k of ["radius", "tube"]) pos(k)
  for (const k of ["radius2", "round", "blend"]) pos(k, true)
  if (p.radii !== undefined && !(isVec3(p.radii) && p.radii.every((n) => n > 0))) throw new KultureError("bad_params", `"${path}.radii" debe ser [rx, ry, rz] con los tres positivos.`, { path: `${path}.radii`, received: p.radii })
  if (p.size !== undefined) {
    if (typeof p.size === "number" && p.size > 0) p.size = [p.size, p.size, p.size]
    if (!(isVec3(p.size) && p.size.every((n) => n > 0))) throw new KultureError("bad_params", `"${path}.size" debe ser [x, y, z] con los tres positivos.`, { path: `${path}.size`, received: p.size })
  }
  if ((shape === "capsule" || shape === "cylinder") && v3.dist(p.from as Vec3, p.to as Vec3) < 1e-9) {
    if (shape === "cylinder") throw new KultureError("bad_params", `En la pieza "${p.name}", \`from\` y \`to\` son el mismo punto.`, { path: `${path}.to` })
  }
  return { ...(p as unknown as ClayPart), name: p.name, shape, mode }
}

/** Comprueba un miembro: tantas medidas como puntos, o una para todos. */
function limbPart(p: Record<string, unknown>, path: string): ClayPart {
  const pts = p.path, example = PARAMS.limb.example
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 64 || !pts.every(isVec3)) throw new KultureError("bad_params", `"${path}.path" es una lista de 2 a 64 puntos [x, y, z].`, { path: `${path}.path`, received: Array.isArray(pts) ? pts.length : pts, example })
  for (let i = 1; i < pts.length; i++) if (v3.dist(pts[i - 1], pts[i]) < 1e-9) throw new KultureError("bad_params", `En "${path}.path", los puntos ${i - 1} y ${i} son el mismo.`, { path: `${path}.path[${i}]` })
  for (const [key, least, most, what] of [["radius", 0, Infinity, "metros"], ["front", 0, Infinity, "metros"], ["back", 0, Infinity, "metros"], ["square", 0, 1, "de 0, redondo, a 1, casi una caja"]] as const) {
    const v = p[key]
    if (v === undefined) continue
    const list = Array.isArray(v) ? v : [v]
    if (Array.isArray(v) && v.length !== pts.length) throw new KultureError("bad_params", `"${path}.${key}" tiene ${v.length} medidas y el camino ${pts.length} puntos.`, { path: `${path}.${key}`, hint: "Una por punto, o un solo número para todos.", example })
    if (!list.every((n) => typeof n === "number" && Number.isFinite(n) && n >= least && n <= most)) throw new KultureError("bad_params", `"${path}.${key}" debe ser un número o uno por punto (${what}).`, { path: `${path}.${key}`, received: v, example })
    if (key !== "square" && !list.some((n) => (n as number) > 0)) throw new KultureError("bad_params", `"${path}.${key}" no puede ser 0 en todo el camino.`, { path: `${path}.${key}`, received: v })
  }
  if (p.facing !== undefined && !isVec3(p.facing) && !(Array.isArray(p.facing) && p.facing.length === pts.length && p.facing.every(isVec3))) throw new KultureError("bad_params", `"${path}.facing" es hacia dónde mira \`front\`: un vector [x, y, z], o uno por punto si el miembro se dobla mucho.`, { path: `${path}.facing`, received: p.facing, example })
  if (p.ends !== undefined) { const e = Array.isArray(p.ends) ? p.ends : [p.ends]; if (e.length > 2 || !e.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) throw new KultureError("bad_params", `"${path}.ends" es cuánto sobresale la punta redonda, en metros: un número o [al principio, al final].`, { path: `${path}.ends`, received: p.ends }) }
  if (p.blend !== undefined && !(typeof p.blend === "number" && p.blend >= 0)) throw new KultureError("bad_params", `"${path}.blend" debe ser un número ≥ 0 (metros).`, { path: `${path}.blend`, received: p.blend })
  return { ...(p as unknown as ClayPart), mode: (p.mode ?? "add") as ClayPart["mode"] }
}

function rotation3(rotate: Vec3 | undefined): number[] | null {
  if (!rotate || rotate.every((a) => Math.abs(a) < 1e-9)) return null
  const m = m4.rotationEuler(rotate)
  // Inversa de una rotación = su traspuesta (filas = ejes locales)
  return [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]
}

/** Un valor por punto que pasa por todos sin salirse de los de al lado (Fritsch y Carlson), en `per` pasos por tramo. */
function between(v: number[], at: number[], per: number): Float64Array {
  const n = v.length, out = new Float64Array((n - 1) * per + 1), h = at.slice(1).map((x, i) => x - at[i]), d = h.map((x, i) => (v[i + 1] - v[i]) / x), m = v.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i])))
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < per; j++) { const t = j / per, t2 = t * t, t3 = t2 * t; out[i * per + j] = (2 * t3 - 3 * t2 + 1) * v[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * v[i + 1] + (t3 - t2) * h[i] * m[i + 1] }
  out[(n - 1) * per] = v[n - 1]
  return out
}

/**
 * Dónde tiembla el camino de un miembro: con los puntos mucho más juntos que su grosor (medidos en una foto, sacados de una silueta), una vuelta de nada entre
 * dos dobla más cerrado que el grueso, y por dentro de la curva la superficie se pliega: sale una grieta. Un codo no cuenta: ahí los puntos van separados.
 * Devuelve los puntos del camino en los que pasa.
 */
export function shaky(part: ClayPart): number[] {
  if (part.shape !== "limb" || part.path!.length < 5) return []
  const path = part.path!, per = 8, at = [0], list = (v: number | number[] | undefined): number[] => (v === undefined ? list(part.radius) : typeof v === "number" ? path.map(() => v) : v)
  for (let i = 1; i < path.length; i++) at.push(at[i - 1] + v3.dist(path[i - 1], path[i]))
  const P = std().smoothCurve(path, per) as Vec3[], thick = [part.radius, part.front, part.back].map((v) => between(list(v), at, per)), out = new Set<number>()
  for (let i = 1; i < P.length - 1; i++) {
    const k = Math.min(path.length - 2, Math.floor(i / per)), a = v3.sub(P[i], P[i - 1]), b = v3.sub(P[i + 1], P[i]), la = v3.len(a), lb = v3.len(b), r = Math.min(...thick.map((t) => t[i]))
    if (la < 1e-9 || lb < 1e-9 || at[k + 1] - at[k] > r / 2) continue
    if ((v3.dist(v3.scale(a, 1 / la), v3.scale(b, 1 / lb)) / ((la + lb) / 2)) * r > 1) out.add(Math.round(i / per))
  }
  return [...out]
}

/** Hacia dónde mira un miembro al que no se le dice: hacia arriba si empieza tumbado, al frente si empieza de pie. */
const startOf = (path: Vec3[]): Vec3 => (Math.abs(v3.norm(v3.sub(path[1], path[0]))[2]) < 0.9 ? [0, 0, 1] : [0, -1, 0])

/**
 * Un miembro: una curva suave con su ancho y, por separado, lo que sale por delante y por detrás en cada punto. Es lo que tienen un dedo, un antebrazo o una
 * pantorrilla: planos por un lado y llenos por el otro. De un punto del espacio se busca el más cercano de la curva y se mide en la sección de ese sitio.
 */
function compileLimb(part: ClayPart, base: Pick<Compiled, "name" | "mode" | "k" | "kAt">): Compiled {
  const path = part.path!, n = path.length, per = 8, M = (n - 1) * per, list = (v: number | number[] | undefined, or: number[]) => (v === undefined ? or : typeof v === "number" ? path.map(() => v) : v)
  const radius = list(part.radius, []), at = [0]
  for (let i = 1; i < n; i++) at.push(at[i - 1] + v3.dist(path[i - 1], path[i]))
  const least = 1e-7, W = between(radius, at, per).map((x) => Math.max(least, x)), F = between(list(part.front, radius), at, per).map((x) => Math.max(least, x)), B = between(list(part.back, radius), at, per).map((x) => Math.max(least, x)), Q = part.square === undefined ? null : between(list(part.square, []), at, per).map((x) => 2 / (1 - 0.75 * x))
  const P = Float64Array.from(std().smoothCurve(path, per).flat()), T = new Float64Array(P.length), U = new Float64Array(P.length)
  for (let i = 0; i <= M; i++) { const a = Math.max(0, i - 1) * 3, b = Math.min(M, i + 1) * 3, d: Vec3 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]]; T.set(v3.norm(d), i * 3) }
  // Hacia dónde mira en cada punto: lo pedido, sin lo que vaya a lo largo. Donde quede en nada (mira por donde va), vale el de al lado
  const flat = (v: ArrayLike<number>, i: number): Vec3 => { const o = i * 3, d = v[0] * T[o] + v[1] * T[o + 1] + v[2] * T[o + 2]; return [v[0] - d * T[o], v[1] - d * T[o + 1], v[2] - d * T[o + 2]] }
  if (part.facing === undefined) {
    // Sin pedirlo, lo del primer punto, y de ahí en adelante se dobla con él: elegir en cada punto haría girar la sección de golpe al pasar de tumbado a de pie
    let u: Vec3 = part.start ?? startOf(path)
    for (let i = 0; i <= M; i++) { const w = flat(u, i), back = v3.len(w) > 1e-3 ? w : flat(i ? T.slice(i * 3 - 3, i * 3) : [T[1], T[2], T[0]], i); u = v3.len(back) > 1e-6 ? v3.norm(back) : u; U.set(u, i * 3) }
  } else {
    const faces = Array.isArray(part.facing[0]) ? (part.facing as Vec3[]) : path.map(() => part.facing as Vec3), across: (Vec3 | null)[] = []
    for (let i = 0; i <= M; i++) { const s = Math.min(n - 2, Math.floor(i / per)), want = v3.lerp(faces[s], faces[s + 1], i / per - s), u = flat(want, i); across.push(v3.len(u) > 0.05 * (v3.len(want) || 1) ? v3.norm(u) : null) }
    for (let i = 0; i <= M; i++) {
      let u = across[i]
      for (let far = 1; !u && far <= M; far++) u = across[i - far] ?? across[i + far] ?? null
      const t: Vec3 = [T[i * 3], T[i * 3 + 1], T[i * 3 + 2]], w = u && flat(u, i)
      U.set(w && v3.len(w) > 1e-6 ? v3.norm(w) : v3.norm(v3.cross(t, Math.abs(t[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), i * 3)
    }
  }
  const cap = (e: number | undefined, i: number) => Math.max(least, e ?? Math.min(W[i], (F[i] + B[i]) / 2)), ends = Array.isArray(part.ends) ? part.ends : [part.ends, part.ends], c0 = cap(ends[0], 0), c1 = cap(ends[1], M)
  // La punta sigue la inclinación con la que llega el miembro: es el final de una elipse que empieza antes, no media bola pegada a un cono (quedaría un surco).
  // Cada lado llega con la suya (una yema cae más deprisa que el dorso): de cada uno, lo que esa elipse lleva ya recorrido y su semieje
  const dome = (i: number, j: number, c: number) => {
    const step = hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]) || 1, falls = [W, F, B].map((r) => Math.min(0, (r[i] - r[j]) / r[i] / step)), long = Math.min(c, 0.42 / -Math.min(-1e-9, ...falls))
    return falls.map((fall) => { const x0 = (-fall * long * long) / (1 + 2 * fall * long); return [x0, x0 + long] })
  }, D0 = dome(0, 1, c0), D1 = dome(M, M - 1, c1)
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i <= M; i++) for (let a = 0; a < 3; a++) { const r = Math.max(W[i], F[i], B[i], i === 0 ? c0 : 0, i === M ? c1 : 0); lo[a] = Math.min(lo[a], P[i * 3 + a] - r); hi[a] = Math.max(hi[a], P[i * 3 + a] + r) }
  const [cx, cy, cz] = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2)
  let bound = 0
  for (let i = 0; i <= M; i++) bound = Math.max(bound, hypot(P[i * 3] - cx, P[i * 3 + 1] - cy, P[i * 3 + 2] - cz) + Math.max(W[i], F[i], B[i], i === 0 ? c0 : 0, i === M ? c1 : 0) * (Q ? 1.42 : 1))
  // Cada tramo entre dos puntos del camino, en una esfera: descarta casi todo sin mirar la curva
  const balls = path.slice(1).map((_, q) => {
    const a = q * per, b = a + per, c = v3.scale(v3.add([P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]]), 0.5)
    let r = 0
    for (let i = a; i <= b; i++) r = Math.max(r, hypot(P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]) + Math.max(W[i], F[i], B[i], i === 0 ? c0 : 0, i === M ? c1 : 0) * (Q ? 1.42 : 1))
    return [...c, r]
  }).flat()
  const apart = (x: number, y: number, z: number): number => { let least = Infinity; for (let o = 0; o < balls.length; o += 4) { const dx = x - balls[o], dy = y - balls[o + 1], dz = z - balls[o + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) - balls[o + 3]; if (d < least) least = d } return least }
  // Cada muestra de la curva como una bola de su grueso medio, y cuánto puede engañar esa bola. Cuentan también las puntas
  const thick = new Float64Array(M + 1)
  let vary = 0, sure = 1
  for (let i = 0; i <= M; i++) { const all = [W[i], F[i], B[i], ...(i === 0 ? [c0] : i === M ? [c1] : [])], most = Math.max(...all), low = Math.min(...all); thick[i] = (most + low) / 2; vary = Math.max(vary, (most - low) * (Q ? 1.42 : 1)); sure = Math.min(sure, (low / most) * (Q ? 0.7 : 1)) }
  const far2 = (i: number, x: number, y: number, z: number) => { const o = i * 3, dx = x - P[o], dy = y - P[o + 1], dz = z - P[o + 2]; return dx * dx + dy * dy + dz * dz }, gap = new Float64Array(M + 1), few = new Int32Array(M + 1), every = Int32Array.from(gap, (_, i) => i)
  /**
   * Distancia desde un punto. Donde el miembro vuelve cerca de sí mismo hay más de un tramo a mano, y el más cercano no es el del eje más cercano sino el
   * de la piel: se miden todos los que pueden serlo y queda el menor. `some`: las únicas muestras de la curva que pueden contar.
   */
  const measure = (x: number, y: number, z: number, some: Int32Array, floor: boolean): number => {
    const m = some.length
    let least = Infinity, out = Infinity, last = -1
    for (let q = 0; q < m; q++) { const i = some[q], o = i * 3, dx = x - P[o], dy = y - P[o + 1], dz = z - P[o + 2], e = Math.sqrt(dx * dx + dy * dy + dz * dz) - thick[i]; gap[q] = e; if (e < least) least = e }
    for (let q = 0; q < m; q++) {
      const e = gap[q]
      if (e > least + vary) continue
      const i = some[q]
      if (i > 0 && (q > 0 && some[q - 1] === i - 1 ? gap[q - 1] : Math.sqrt(far2(i - 1, x, y, z)) - thick[i - 1]) < e) continue
      if (i < M && (q < m - 1 && some[q + 1] === i + 1 ? gap[q + 1] : Math.sqrt(far2(i + 1, x, y, z)) - thick[i + 1]) <= e) continue
      // Desde ahí, cuesta abajo hasta la muestra del eje más cercana de ese tramo
      let s = i, d = far2(i, x, y, z)
      for (let step = -1; step <= 1; step += 2) for (let j = s + step; j >= 0 && j <= M; j += step) { const e = far2(j, x, y, z); if (e >= d) break; (d = e), (s = j) }
      if (s === last) continue
      last = s
      out = Math.min(out, section(x, y, z, s, floor))
    }
    // Fuera del rincón para el que se eligieron, puede no quedar ninguna que valga
    return last < 0 && some !== every ? measure(x, y, z, every, floor) : out
  }
  /** Lo que mide un tramo desde un punto. `floor`: por lo menos, sin que cambie más deprisa que lo que se anda. */
  const long = Float64Array.from({ length: M }, (_, i) => { const o = i * 3; return hypot(P[o + 3] - P[o], P[o + 4] - P[o + 1], P[o + 5] - P[o + 2]) })
  const section = (x: number, y: number, z: number, s: number, floor: boolean): number => {
    // De la muestra más cercana a la curva: el punto en que la recta hasta aquí le sale de través (Newton)
    let vx = 0, vy = 0, vz = 0, tx = 0, ty = 0, tz = 0, i = 0, u = 0
    for (let turn = 0; ; turn++) {
      i = s >= M ? M - 1 : Math.floor(s); u = s - i
      const o = i * 3, e = o + 3, u2 = u * u, u3 = u2 * u, h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = 3 * u2 - 2 * u3, h11 = u3 - u2, L = long[i]
      vx = x - (h00 * P[o] + h01 * P[e] + L * (h10 * T[o] + h11 * T[e])); vy = y - (h00 * P[o + 1] + h01 * P[e + 1] + L * (h10 * T[o + 1] + h11 * T[e + 1])); vz = z - (h00 * P[o + 2] + h01 * P[e + 2] + L * (h10 * T[o + 2] + h11 * T[e + 2]))
      tx = T[o] + (T[e] - T[o]) * u; ty = T[o + 1] + (T[e + 1] - T[o + 1]) * u; tz = T[o + 2] + (T[e + 2] - T[o + 2]) * u
      const l = hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l
      if (turn === 4) break
      const g = vx * tx + vy * ty + vz * tz, bend = (vx * (T[e] - T[o]) + vy * (T[e + 1] - T[o + 1]) + vz * (T[e + 2] - T[o + 2])) / L, next = Math.min(M, Math.max(0, s + Math.max(-1, Math.min(1, g / (L * Math.max(0.25, 1 - bend))))))
      if (Math.abs(next - s) < 0.02) { s = next; turn = 3; continue }
      s = next
    }
    const o = i * 3, e = o + 3
    let ux = U[o] + (U[e] - U[o]) * u, uy = U[o + 1] + (U[e + 1] - U[o + 1]) * u, uz = U[o + 2] + (U[e + 2] - U[o + 2]) * u
    const l = hypot(ux, uy, uz) || 1; ux /= l; uy /= l; uz /= l
    const along = vx * tx + vy * ty + vz * tz, b = vx * ux + vy * uy + vz * uz, a = Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - b * b - along * along))
    const w = W[i] + (W[i + 1] - W[i]) * u, h = b > 0 ? F[i] + (F[i + 1] - F[i]) * u : B[i] + (B[i + 1] - B[i]) * u, out = s <= 0 ? Math.max(0, -along) : s >= M ? Math.max(0, along) : 0, A0 = a / w, H0 = Math.abs(b) / h
    let q = 1, c = 1, C = 0
    if (out > 0) { const E = s <= 0 ? D0 : D1, S = E[b > 0 ? 1 : 2], part = (A0 * A0) / (A0 * A0 + H0 * H0 || 1), x0 = S[0] + (E[0][0] - S[0]) * part; c = S[1] + (E[0][1] - S[1]) * part; q = Math.sqrt(1 - (x0 / c) ** 2); C = (out + x0) / c }
    const A = A0 * q, H = H0 * q, slim = out > 0 ? Math.min(w, h, c) : Math.min(w, h)
    if (!Q) { const k0 = Math.sqrt(A * A + H * H + C * C); if (floor) return (k0 - 1) * slim; return k0 < 1e-6 ? -Math.min(w, h) : (k0 * (k0 - 1)) / Math.sqrt(((A * q) / w) ** 2 + ((H * q) / h) ** 2 + (C / c) ** 2) }
    const m = Q[i] + (Q[i + 1] - Q[i]) * u, sec = (A ** m + H ** m) ** (1 / m), k0 = hypot2(sec, C)
    if (floor) return (k0 - 1) * slim
    if (k0 < 1e-6) return -Math.min(w, h)
    const f = sec < 1e-9 ? 0 : sec / k0, ga = (f * (A / (sec || 1)) ** (m - 1) * q) / w, gb = (f * (H / (sec || 1)) ** (m - 1) * q) / h, gc = C / (k0 * c)
    return (k0 - 1) / Math.sqrt(ga * ga + gb * gb + gc * gc)
  }
  const low = (far: number): number => far * sure, having = (list: Int32Array): Compiled => {
    // En un rincón solo pueden contar unas pocas muestras, y en un rincón del rincón, menos: las que quedan muy lejos, no; ni las que tienen al lado otra más
    // cerca se mire desde donde se mire. Lo que cambia la diferencia entre dos distancias al andar por él es, como mucho, el ángulo con que se ven las dos
    const narrow = (x: number, y: number, z: number, half: number): Compiled => {
      const wide = half * 1.3, beaten = (q: number, j: number, e2: number): boolean => {
        const i = list[q], sum = gap[q] + thick[i] + e2 + thick[j] - 2 * wide
        return e2 - gap[q] + wide * (sum > 0 ? Math.min(2, (2 * long[Math.min(i, j)]) / sum) : 2) < -1e-9 * bound
      }, away = (i: number): number => Math.sqrt(far2(i, x, y, z)) - thick[i]
      let least = Infinity, m = 0
      for (let q = 0; q < list.length; q++) { const i = list[q], o = i * 3, dx = x - P[o], dy = y - P[o + 1], dz = z - P[o + 2], e = Math.sqrt(dx * dx + dy * dy + dz * dz) - thick[i]; gap[q] = e; if (e < least) least = e }
      const most = least + 2 * half + vary
      for (let q = 0; q < list.length; q++) {
        const i = list[q]
        if (gap[q] > most || (i > 0 && beaten(q, i - 1, list[q - 1] === i - 1 ? gap[q - 1] : away(i - 1))) || (i < M && beaten(q, i + 1, list[q + 1] === i + 1 ? gap[q + 1] : away(i + 1)))) continue
        few[m++] = i
      }
      return m === list.length ? all : having(few.slice(0, m))
    }
    const all: Compiled = { ...base, cx, cy, cz, bound, apart, low, floor: (x, y, z) => measure(x, y, z, list, true), eval: (x, y, z) => measure(x, y, z, list, false), narrow, ...(list === every ? {} : { corner: narrow }) }
    return all
  }
  return having(every)
}

/** Lo más que engordan `n` piezas que se funden en el mismo sitio, en partes de la fusión: un cuarto las dos primeras, y cada una más algo menos. */
const swelling = (n: number): number => { let u = 0; for (let i = 1; i < n; i++) u += (1 - u) ** 2 / 4; return u }

const apart = (p: Compiled, x: number, y: number, z: number): number => (p.apart ? p.apart(x, y, z) : hypot(x - p.cx, y - p.cy, z - p.cz) - p.bound)

/** Un grupo es una arcilla dentro de otra: sus piezas se combinan entre ellas y lo que sale cuenta como una sola. */
function compileGroup(part: ClayPart, k: number, axis: number | null, base: Pick<Compiled, "name" | "mode" | "k" | "kAt">): Compiled {
  const inner = compileParts(part.parts!, k, axis), adds = inner.filter((q) => q.mode === "add"), lo = [0, 1, 2].map((a) => Math.min(...adds.map((q) => [q.cx, q.cy, q.cz][a] - q.bound))), hi = [0, 1, 2].map((a) => Math.max(...adds.map((q) => [q.cx, q.cy, q.cz][a] + q.bound)))
  const most = Math.max(0, ...inner.map((q) => q.k)), swell = most * swelling(adds.length)
  const [cx, cy, cz] = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2), bound = Math.max(...adds.map((q) => hypot(q.cx - cx, q.cy - cy, q.cz - cz) + q.bound)) + most * 0.3
  const all: Compiled = { ...base, cx, cy, cz, bound, apart: (x, y, z) => { let least = Infinity; for (const q of adds) least = Math.min(least, apart(q, x, y, z)); return least - swell }, eval: (x, y, z) => evalClay(inner, x, y, z) }
  // Lo que se le resta solo la aleja: por lo menos, lo que mida la más cercana de las que suman, menos lo que engorden al fundirse
  const rough = adds.filter((q) => q.low)
  if (rough.length) all.low = (far) => { let least = far; for (const q of rough) least = Math.min(least, q.low!(far + swell) - swell); return least }
  const floor = (of: Compiled[]) => (x: number, y: number, z: number) => { let least = Infinity; for (const q of of) if (q.mode === "add") least = Math.min(least, (q.floor ?? q.eval)(x, y, z)); return least - swell }
  if (inner.some((q) => q.floor || q.kAt)) all.floor = floor(inner)
  all.narrow = (x, y, z, half, reach) => { const near = nearby(inner, x, y, z, half, reach).near; return near.some((q) => q.mode === "add") ? { ...all, narrow: undefined, ...(all.floor ? { floor: floor(near) } : {}), eval: (x2, y2, z2) => evalClay(near, x2, y2, z2) } : all }
  return all
}

/** Lo menos que mide una pieza a menos de `r` de un punto. Dentro de una de distancia aproximada no se sabe. */
export const atLeast = (p: Compiled, x: number, y: number, z: number, r: number): number => { if (!p.floor) return p.eval(x, y, z) - r; const d = p.floor(x, y, z) - r; return d > 0 ? d : -Infinity }

/**
 * Las piezas que pueden influir a menos de `half` de un punto, en su orden. Una llega más lejos que su propia fusión: cambia lo que hay, y con eso funden las
 * siguientes; por eso un grupo tiene que saber también con cuánto se funde él (`outside`).
 */
export function nearby(parts: Compiled[], x: number, y: number, z: number, half: number, outside = 0): { near: Compiled[]; hasAdd: boolean } {
  const near: Compiled[] = []
  let hasAdd = false, reach = 0
  for (let q = parts.length - 1; q >= 0; q--) {
    const p = parts[q], room = half + p.k + reach + outside, away = apart(p, x, y, z) - half
    if (away >= room && (!p.low || p.low(away) >= room || atLeast(p, x, y, z, half) >= room)) {
      // Lejos de una pieza que recorta no queda nada de lo anterior; solo cuenta lo que se añada después
      if (p.mode === "intersect") break
      continue
    }
    near.push(p.narrow ? p.narrow(x, y, z, half, p.k + reach + outside) : p)
    reach = Math.max(reach, p.k)
    if (p.mode === "add") hasAdd = true
  }
  return { near: near.reverse(), hasAdd }
}

/** Las piezas que pueden influir en algún sitio a menos de `half` de un punto, tal cual: lo que `nearby` descartaría desde cualquiera de ellos no está. */
export function within(parts: Compiled[], x: number, y: number, z: number, half: number): Compiled[] {
  const some: Compiled[] = []
  let reach = 0
  for (let q = parts.length - 1; q >= 0; q--) {
    const p = parts[q], room = half + p.k + reach, away = apart(p, x, y, z) - half
    if (away >= room && (!p.low || p.low(away) >= room || atLeast(p, x, y, z, half) >= room)) {
      if (p.mode === "intersect") break
      continue
    }
    some.push(p)
    reach = Math.max(reach, p.k)
  }
  return some.reverse()
}

/** Una pieza. `axis`: es su propio reflejo en ese eje, y lo que tenga a un lado (dónde nace, una pieza de su grupo) lo tiene también al otro. */
function compileOne(part: ClayPart, k: number, axis: number | null = null): Compiled {
  const own = part.blend ?? k, j = part.joint, twin = j && axis !== null ? flipped(j.at, axis) : null, base: Pick<Compiled, "name" | "mode" | "k" | "kAt"> = { name: part.name, mode: part.mode, k: j ? Math.max(own, j.blend) : own }
  // Junto a donde nace, entero hasta media distancia y de ahí a nada
  if (j) base.kAt = (x, y, z) => { const off = hypot(x - j.at[0], y - j.at[1], z - j.at[2]), t = Math.min(1, Math.max(0, 2 - (2 * (twin ? Math.min(off, hypot(x - twin[0], y - twin[1], z - twin[2])) : off)) / j.radius)); return own + (j.blend - own) * t * t * (3 - 2 * t) }
  if (part.shape === "limb") return compileLimb(part, base)
  if (part.shape === "group") return compileGroup(part, k, axis, base)
  if (part.shape === "sphere") {
    const [cx, cy, cz] = part.at!, r = part.radius as number
    return { ...base, cx, cy, cz, bound: r, eval: (x, y, z) => hypot(x - cx, y - cy, z - cz) - r }
  }
  if (part.shape === "capsule") {
    // Cono redondeado: una cápsula con un radio distinto en cada extremo (radius2: 0 acaba en punta)
    const [ax, ay, az] = part.from!, [bx, by, bz] = part.to!
    const r1 = part.radius as number, r2 = part.radius2 ?? r1
    const bax = bx - ax, bay = by - ay, baz = bz - az
    const l2 = bax * bax + bay * bay + baz * baz
    const bound = Math.sqrt(l2) / 2 + Math.max(r1, r2)
    const cx = (ax + bx) / 2, cy = (ay + by) / 2, cz = (az + bz) / 2
    if (l2 < 1e-18) return { ...base, cx, cy, cz, bound: Math.max(r1, r2), eval: (x, y, z) => hypot(x - ax, y - ay, z - az) - Math.max(r1, r2) }
    const rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2
    return {
      ...base, cx, cy, cz, bound,
      eval(x, y, z) {
        const pax = x - ax, pay = y - ay, paz = z - az
        const yy = pax * bax + pay * bay + paz * baz
        const zz = yy - l2
        const qx = pax * l2 - bax * yy, qy = pay * l2 - bay * yy, qz = paz * l2 - baz * yy
        const x2 = qx * qx + qy * qy + qz * qz
        const y2 = yy * yy * l2, z2 = zz * zz * l2
        const kk = Math.sign(rr) * rr * rr * x2
        if (Math.sign(zz) * a2 * z2 > kk) return Math.sqrt(x2 + z2) * il2 - r2
        if (Math.sign(yy) * a2 * y2 < kk) return Math.sqrt(x2 + y2) * il2 - r1
        return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1
      },
    }
  }
  if (part.shape === "cylinder") {
    const [ax, ay, az] = part.from!, [bx, by, bz] = part.to!
    const radius = part.radius as number, round = Math.min(part.round ?? 0, radius * 0.95)
    const r = radius - round
    const bax = bx - ax, bay = by - ay, baz = bz - az
    const baba = bax * bax + bay * bay + baz * baz
    const len = Math.sqrt(baba)
    // Con bordes redondeados se encoge el cilindro y se infla lo mismo
    const shrink = len > 2 * round ? round / len : 0
    const sax = ax + bax * shrink, say = ay + bay * shrink, saz = az + baz * shrink
    const sbx = bax * (1 - 2 * shrink), sby = bay * (1 - 2 * shrink), sbz = baz * (1 - 2 * shrink)
    const sb = sbx * sbx + sby * sby + sbz * sbz
    return {
      ...base, cx: (ax + bx) / 2, cy: (ay + by) / 2, cz: (az + bz) / 2, bound: hypot2(len / 2, radius),
      eval(x, y, z) {
        const pax = x - sax, pay = y - say, paz = z - saz
        const paba = pax * sbx + pay * sby + paz * sbz
        const qx = pax * sb - sbx * paba, qy = pay * sb - sby * paba, qz = paz * sb - sbz * paba
        const xx = Math.sqrt(qx * qx + qy * qy + qz * qz) - r * sb
        const yy = Math.abs(paba - sb * 0.5) - sb * 0.5
        const x2 = xx * xx, y2 = yy * yy * sb
        const d = Math.max(xx, yy) < 0 ? -Math.min(x2, y2) : (xx > 0 ? x2 : 0) + (yy > 0 ? y2 : 0)
        return (Math.sign(d) * Math.sqrt(Math.abs(d))) / sb - round
      },
    }
  }
  const [cx, cy, cz] = part.at!
  if (part.shape === "skin") {
    const a = through(part.at!, part.points!)
    return {
      ...base, cx, cy, cz, bound: a.most,
      // Lo que falta hasta la piel va por el rayo: de través es menos, según lo que se incline ahí
      eval: (x, y, z) => { const dx = x - cx, dy = y - cy, dz = z - cz, d = hypot(dx, dy, dz); if (d < 1e-9) return -a.least; const X = dx / d, Y = dy / d, Z = dz / d, l = a.lean(X, Y, Z); return (d - a.far(X, Y, Z)) / Math.sqrt(1 + l * l) },
      floor: (x, y, z) => { const dx = x - cx, dy = y - cy, dz = z - cz, d = hypot(dx, dy, dz); return d < 1e-9 ? -a.least : (d - a.far(dx / d, dy / d, dz / d)) / 3 }, low: (far) => far / 3,
    }
  }
  const R = rotation3(part.rotate)
  // Pasa un punto al espacio local de la pieza (deshace traslación y rotación)
  const local = R
    ? (x: number, y: number, z: number): Vec3 => {
        const dx = x - cx, dy = y - cy, dz = z - cz
        return [R[0] * dx + R[1] * dy + R[2] * dz, R[3] * dx + R[4] * dy + R[5] * dz, R[6] * dx + R[7] * dy + R[8] * dz]
      }
    : (x: number, y: number, z: number): Vec3 => [x - cx, y - cy, z - cz]
  if (part.shape === "ellipsoid") {
    const [rx, ry, rz] = part.radii!
    const minR = Math.min(rx, ry, rz)
    return {
      ...base, cx, cy, cz, bound: Math.max(rx, ry, rz),
      ...(minR < Math.max(rx, ry, rz) ? { low: (far: number) => (far * minR) / Math.max(rx, ry, rz), floor: (x: number, y: number, z: number) => { const [px, py, pz] = local(x, y, z); return (hypot(px / rx, py / ry, pz / rz) - 1) * minR } } : {}),
      eval(x, y, z) {
        // Como `local`, sin hacer una lista cada vez: es la forma que más se mide
        const dx = x - cx, dy = y - cy, dz = z - cz
        const px = R ? R[0] * dx + R[1] * dy + R[2] * dz : dx, py = R ? R[3] * dx + R[4] * dy + R[5] * dz : dy, pz = R ? R[6] * dx + R[7] * dy + R[8] * dz : dz
        const k0 = hypot(px / rx, py / ry, pz / rz)
        const k1 = hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz))
        return k1 < 1e-12 ? -minR : (k0 * (k0 - 1)) / k1
      },
    }
  }
  if (part.shape === "box") {
    const half = v3.scale(part.size!, 0.5)
    const round = Math.min(part.round ?? 0, Math.min(...half) * 0.999)
    const hx = half[0] - round, hy = half[1] - round, hz = half[2] - round
    return {
      ...base, cx, cy, cz, bound: v3.len(half),
      eval(x, y, z) {
        const [px, py, pz] = local(x, y, z)
        const qx = Math.abs(px) - hx, qy = Math.abs(py) - hy, qz = Math.abs(pz) - hz
        return hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - round
      },
    }
  }
  // torus: anillo en el plano XY local
  const R0 = part.radius as number, tube = part.tube!
  return {
    ...base, cx, cy, cz, bound: R0 + tube,
    eval(x, y, z) {
      const [px, py, pz] = local(x, y, z)
      return hypot2(hypot2(px, py) - R0, pz) - tube
    },
  }
}

const flipped = (v: Vec3, axis: number): Vec3 => v.map((x, i) => (i === axis ? -x : x)) as Vec3

/** Refleja la descripción de una pieza respecto al plano de un eje. `null`: es su propio reflejo, o un grupo con alguna pieza que lo es, y se refleja por dentro. */
function mirrored(part: ClayPart, axis: number): ClayPart | null {
  const flip = (v: Vec3 | undefined): Vec3 | undefined => v && flipped(v, axis), onPlane = (v: Vec3 | undefined) => !v || Math.abs(v[axis]) < 1e-9
  const name = `${part.name}.mirror`, joint = part.joint ? { joint: { ...part.joint, at: flip(part.joint.at)! } } : {}
  if (part.shape === "group") {
    // Con una pieza en el plano, dos grupos la tendrían dos veces y engordaría al fundirse consigo misma
    const pairs = part.parts!.map((q) => mirrored(q, axis))
    return pairs.some((q) => q === null) ? null : { ...part, name, parts: pairs as ClayPart[], ...joint }
  }
  if (part.shape === "limb") {
    const start = part.start ?? startOf(part.path!), each = Array.isArray(part.facing?.[0]), faces = part.facing === undefined ? [start] : each ? (part.facing as Vec3[]) : [part.facing as Vec3]
    // En el plano, se ve igual al otro lado si mira a lo largo de él; o derecho hacia fuera, si por delante y por detrás es lo mismo
    const n = part.path!.length, across = part.path!.every((v, i) => v3.dist(flipped(v, axis), part.path![n - 1 - i]) < 1e-9), level = (v: unknown) => !Array.isArray(v) || v.every((x, i) => x === v[v.length - 1 - i])
    if (across && [part.radius, part.front, part.back, part.square, part.ends].every(level) && faces.every((v, i) => v3.dist(flipped(v, axis), faces[faces.length - 1 - i]) < 1e-9)) return null
    const all = (v: number | number[]) => (Array.isArray(v) ? v : Array<number>(n).fill(v)), front = all(part.front ?? (part.radius as number)), back = all(part.back ?? (part.radius as number)), wide = all(part.radius!)
    const even = front.every((f, i) => f === back[i]), round = even && part.square === undefined && front.every((f, i) => f === wide[i])
    if (part.path!.every(onPlane) && (round || faces.every(onPlane) || (even && faces.every((v) => v.every((x, i) => i === axis || Math.abs(x) < 1e-9))))) return null
    return { ...part, name, path: part.path!.map((v) => flip(v)!), ...(part.facing === undefined ? { start: flip(start) } : { facing: each ? faces.map((v) => flip(v)!) : flip(faces[0]) }), ...joint }
  }
  if (part.shape === "skin") {
    // Cada punto con su reflejo ya puesto: es su propia pareja
    const twin = (q: number[]): boolean => part.points!.some((o) => o.every((x, i) => Math.abs(x - (i === axis ? -q[i] : q[i])) < 1e-9))
    if (onPlane(part.at) && part.points!.every(twin)) return null
    return { ...part, name, at: flip(part.at), points: part.points!.map((q) => q.map((x, i) => (i === axis ? -x : x))), ...joint }
  }
  const tilted = part.rotate?.some((a, i) => i !== axis && Math.abs(a) > 1e-9) ?? false
  const across = part.from && part.to && v3.dist(flipped(part.from, axis), part.to) < 1e-9 && (part.radius2 === undefined || part.radius2 === part.radius)
  if (across || (onPlane(part.at) && onPlane(part.from) && onPlane(part.to) && !tilted)) return null
  const rotate = part.rotate ? (part.rotate.map((a, i) => (i === axis ? a : -a)) as Vec3) : undefined
  return { ...part, name, at: flip(part.at), from: flip(part.from), to: flip(part.to), rotate, ...joint }
}

/** Prepara unas piezas para evaluarlas rápido. Con simetría, añade las copias reflejadas. */
function compileParts(parts: ClayPart[], k: number, axis: number | null): Compiled[] {
  const out: Compiled[] = []
  for (const part of parts) {
    const m = axis === null ? null : mirrored(part, axis)
    if (!m) { out.push(compileOne(part, k, axis)); continue }
    const one = compileOne(part, k), two = compileOne(m, k)
    if (part.mode !== "intersect") { out.push(one, two); continue }
    // Una que recorta y su reflejo dejan lo que cae en cualquiera de las dos: una detrás de otra no dejarían nada
    const a = one.kAt, b = two.kAt
    out.push({
      ...one, cx: (one.cx + two.cx) / 2, cy: (one.cy + two.cy) / 2, cz: (one.cz + two.cz) / 2, bound: one.bound + hypot(one.cx - two.cx, one.cy - two.cy, one.cz - two.cz) / 2, narrow: undefined, ...(one.floor && two.floor ? { floor: (x: number, y: number, z: number) => Math.min(one.floor!(x, y, z), two.floor!(x, y, z)) } : {}),
      ...(one.apart ? { apart: (x: number, y: number, z: number) => Math.min(apart(one, x, y, z), apart(two, x, y, z)) } : {}), ...(a && b ? { kAt: (x: number, y: number, z: number) => Math.max(a(x, y, z), b(x, y, z)) } : {}),
      eval: (x, y, z) => Math.min(one.eval(x, y, z), two.eval(x, y, z)),
    })
  }
  return out
}

/** Prepara la arcilla para evaluarla rápido. */
export const compileClay = (def: ClayDef): Compiled[] => compileParts(def.parts, def.blend, def.mirror)

/** Mínimo suave: funde dos distancias con un radio k (k = 0 es un mínimo normal). */
export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return a < b ? a : b
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return (a < b ? a : b) - h * h * k * 0.25
}

/** Distancia de la arcilla entera en un punto, combinando las piezas dadas en orden. */
export function evalClay(parts: Compiled[], x: number, y: number, z: number): number {
  let d = Infinity
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const dp = p.eval(x, y, z), k = p.kAt ? p.kAt(x, y, z) : p.k
    if (p.mode === "add") d = d === Infinity ? dp : smin(d, dp, k)
    else if (d === Infinity) continue
    else if (p.mode === "subtract") d = -smin(-d, dp, k)
    else d = -smin(-d, -dp, k)
  }
  return d
}

/**
 * Lo mismo que `evalClay`, sin medir las piezas que ahí no pueden cambiar nada: `least` es lo menos que mide cada una a menos de `r` del centro de donde se
 * pregunta (`atLeast`). Fundir con algo que queda más lejos que su fusión deja lo que había.
 */
export function evalNear(parts: Compiled[], least: Float64Array, r: number, x: number, y: number, z: number): number {
  let d = Infinity
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (d !== Infinity && (p.mode === "add" ? least[i] >= d + p.k : p.mode === "subtract" ? least[i] + d >= p.k : !p.floor && least[i] + 2 * r <= d - p.k)) continue
    if (d === Infinity && p.mode !== "add") continue
    const dp = p.eval(x, y, z), k = p.kAt ? p.kAt(x, y, z) : p.k
    if (p.mode === "add") d = d === Infinity ? dp : smin(d, dp, k)
    else if (p.mode === "subtract") d = -smin(-d, dp, k)
    else d = -smin(-d, -dp, k)
  }
  return d
}
