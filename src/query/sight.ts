// Preguntas sobre lo que se ve por una cámara: qué hay en un punto de la imagen, y también lo que tiene detrás (de quién es esa mancha oscura, qué capa de
// la ropa asoma), y qué objetos salen, cuáles quedan tapados y cuáles fuera.

import { type Box, type Vec3, boxSize, boxValid, m4, r3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { type Material, type Obj, type State, isShown, sceneBox, worldBox } from "../core/doc.ts"
import { type Eye, aspectOf, eyeOf, fromImage, onImage } from "../core/eye.ts"
import { idRanges } from "../core/families.ts"
import { parseAspect } from "../core/scene.ts"
import type { Item } from "../look/render.ts"
import { slotMaterials } from "../tex/prepare.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")

type Hit = { t: number } & ({ it: Item; tri: number; back: boolean; normal: Vec3 } | { air: Obj } | { floor: true })
/** Cuántas capas se cuentan detrás de la primera. */
const DEEP = 6

/** Entre qué dos distancias cruza un rayo una caja, o null si no la toca. */
function crossed({ min, max }: Box, o: Vec3, d: Vec3): [number, number] | null {
  let lo = 0, hi = Infinity
  for (let k = 0; k < 3; k++) {
    const a = (min[k] - 1e-6 - o[k]) / (d[k] || 1e-300), b = (max[k] + 1e-6 - o[k]) / (d[k] || 1e-300)
    lo = Math.max(lo, Math.min(a, b))
    hi = Math.min(hi, Math.max(a, b))
  }
  return lo > hi ? null : [lo, hi]
}

/** Todo lo que cruza un rayo, de lo más cercano a lo más lejano. `t` va en largos de `d`. */
function through(items: Item[], o: Vec3, d: Vec3): Hit[] {
  const out: (Hit & { it: Item; back: boolean })[] = []
  for (const it of items) {
    // La caja, antes: casi ninguna está en el camino
    if (!crossed(it.box, o, d)) continue
    // Algo aplastado del todo no se puede deshacer: se cortan sus triángulos ya puestos en el mundo
    const W = it.world, { corner: C, vert: V } = it.tri, size = [0, 4, 8].reduce((n, k) => n * Math.hypot(W[k], W[k + 1], W[k + 2]), 1), flat = !(Math.abs(m4.det3(W)) > 1e-9 * size), back = flat ? m4.identity() : m4.invert(W)
    const P = flat ? Float64Array.from({ length: it.mesh.nv * 3 }, () => 0) : it.mesh.P, [ox, oy, oz] = m4.point(back, o), [dx, dy, dz] = m4.dir(back, d)
    if (flat) for (let v = 0; v < it.mesh.nv; v++) (P as Float64Array).set(m4.point(W, it.mesh.vert(v)), v * 3)
    for (let t = 0, c = 0; c < C.length; t++, c += 3) {
      const a = V[C[c]] * 3, b = V[C[c + 1]] * 3, e = V[C[c + 2]] * 3
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[e] - P[a], wy = P[e + 1] - P[a + 1], wz = P[e + 2] - P[a + 2]
      const px = dy * wz - dz * wy, py = dz * wx - dx * wz, pz = dx * wy - dy * wx, det = ux * px + uy * py + uz * pz
      if (Math.abs(det) < 1e-300) continue
      // Con una pizca de holgura: por la arista que comparten dos triángulos no se cuela nada
      const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2], u = (sx * px + sy * py + sz * pz) / det
      if (!(u >= -1e-7 && u <= 1 + 1e-7)) continue
      const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (dx * qx + dy * qy + dz * qz) / det
      if (!(v >= -1e-7 && u + v <= 1 + 1e-7)) continue
      const at = (wx * qx + wy * qy + wz * qz) / det
      if (!(at > 1e-9) || render().isHole(it, t, 1 - u - v, u)) continue
      const n = v3.norm(m4.dir(flat ? back : it.normal, [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]))
      out.push({ it, tri: t, t: at, back: v3.dot(n, d) > 0, normal: n })
    }
  }
  out.sort((a, b) => a.t - b.t || Number(a.back) - Number(b.back))
  // Justo en una arista la cuentan sus dos triángulos: es un solo cruce
  return out.filter((h, i) => { for (let j = i - 1; j >= 0 && h.t - out[j].t <= 1e-7 * h.t; j--) if (out[j].it === h.it && out[j].back === h.back) return false; return true })
}

/** El plano que recoge las sombras en el render, si lo hay: a la misma altura que allí. */
function floorOf(state: State): number | null {
  if (state.scene.floor !== "shadow") return null
  const box = sceneBox(state), some = boxValid(box)
  return (state.scene.floorHeight ?? (some ? box.min[2] : 0)) - Math.max(1e-6, (some ? Math.max(...boxSize(box)) : 1) * 2e-4)
}

/** La mirada de una cámara para una imagen de esa proporción, o de la suya. */
function lookThrough(state: State, camera: Obj, asked: unknown): { eye: Eye; aspect: number } {
  const aspect = asked === undefined ? aspectOf(state, camera) : parseAspect(asked)
  if (!aspect) throw new KultureError("bad_params", "No entiendo esa proporción.", { path: "aspect", received: asked, hint: 'La del render: "16:9", "1:1" o un número (ancho entre alto).' })
  return { eye: eyeOf(state, camera, aspect), aspect }
}

/** Los puntos de la pregunta, de 0 a 1. */
function spots(at: unknown, width: number | undefined, aspect: number): { said: number[]; x: number; y: number }[] {
  const list = (Array.isArray(at) && at.every((v) => typeof v === "number") ? [at] : at) as unknown[], example = { what: "pixel", at: [0.5, 0.4] }
  if (!Array.isArray(list) || !list.length || list.length > 60 || !list.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0)))
    throw new KultureError("bad_params", "`at` es un punto de la imagen, [x, y], o una lista de hasta 60.", { path: "at", received: at, hint: "De 0 a 1 desde la esquina de arriba a la izquierda, o en píxeles diciendo también `width`, el ancho de la imagen.", example })
  const points = list as number[][]
  if (width === undefined && points.some((p) => p.some((v) => v > 1))) throw new KultureError("bad_params", "Esos puntos parecen píxeles: falta de qué ancho es la imagen.", { path: "width", hint: "Pon `width` (el del render), o da los puntos de 0 a 1.", example: { what: "pixel", at: points[0], width: 1280 } })
  const k = width ?? 1, high = width === undefined ? 1 : width / aspect
  return points.map((p) => {
    const x = p[0] / k, y = p[1] / high
    if (x > 1 || y > 1.002) throw new KultureError("bad_params", `[${p.join(", ")}] cae fuera de la imagen.`, { path: "at", hint: `Con la proporción de la escena mide ${width} × ${Math.round(high)}. Si la has hecho con otra, dila: aspect: "1:1".` })
    return { said: p, x, y }
  })
}

const clear = (m: Material | undefined): boolean => !!m && ((m.opacity ?? 1) < 0.9 || (m.transmission ?? 0) > 0.5)
/** ¿Encierra algo esta malla? En una lámina abierta, verla por detrás es lo normal. */
const encloses = (it: Item): boolean => { for (const [, faces] of it.mesh.edges()) if (faces.length === 1) return false; return true }

/** Qué se ve en un punto de la imagen y qué hay detrás. */
export function pixel(state: State, camera: Obj, at: unknown, width?: number, asked?: unknown): Record<string, unknown> {
  const { eye, aspect } = lookThrough(state, camera, asked), { items, air } = render().setStage(state, { mode: "shaded" }), points = spots(at, width, aspect), ground = floorOf(state)
  let solid = false, sheet = false
  const lines = points.map(({ said, x, y }) => {
    const from = eye.ortho ? fromImage(eye, x, y, 0) : eye.eye, d = eye.ortho ? eye.forward : v3.sub(fromImage(eye, x, y, 1), eye.eye), long = v3.len(d)
    const hits: Hit[] = through(items, from, d)
    for (const o of air) { const c = crossed(worldBox(state, o), from, d); if (c) hits.push({ t: c[0], air: o }) }
    if (ground !== null && from[2] > ground && d[2] < -1e-9) hits.push({ t: (ground - from[2]) / d[2], floor: true })
    // El suelo tapa lo que tenga debajo
    hits.sort((a, b) => a.t - b.t)
    const under = hits.findIndex((h) => "floor" in h), seen = under < 0 ? hits : hits.slice(0, under + 1)
    if (!seen.length) return { at: said, object: null, note: "No hay nada: se ve el fondo." }
    const tell = (h: Hit, full: boolean): Record<string, unknown> => {
      const where = full ? { point: v3.add(from, v3.scale(d, h.t)).map(r3) } : {}, distance = r3(h.t * long)
      if ("floor" in h) return { object: null, floor: true, distance, ...where, ...(full ? { note: "El suelo que recoge las sombras: si ahí está oscuro, es la sombra de algo." } : {}) }
      if ("air" in h) return { object: h.air.id, seeThrough: true, distance, ...where }
      const { it, tri } = h, { mesh } = it, face = it.tri.triFace[tri], region = mesh.regions[mesh.FR[face]], mats = slotMaterials(state, it.obj), m = mats[it.tri.triMaterial[tri]] ?? mats[0], glass = m && ((m.opacity ?? 1) < 1 || (m.transmission ?? 0) > 0)
      if (full && h.back) { if (encloses(it)) solid = true; else sheet = true }
      return {
        object: it.obj.id, ...(region ? { region } : {}), ...(m ? { material: m.id } : {}), ...(h.back ? { side: "back" } : {}), ...(glass ? { seeThrough: true } : {}), distance, ...where,
        // El número de cara solo vale para editar si la malla es la que se edita, sin modificadores encima
        ...(full ? { ...(it.obj.modifiers?.length ? {} : { face }), normal: h.normal.map(r3) } : {}),
      }
    }
    return { at: said, ...tell(seen[0], true), ...(seen.length > 1 ? { behind: seen.slice(1, 1 + DEEP).map((h) => tell(h, false)) } : {}) }
  })
  const notes = [
    ...(solid ? ["`side: \"back\"` en una pieza cerrada: se está viendo su interior (la cámara está dentro, o sus caras miran al revés: mesh.flip)."] : []),
    ...(sheet ? ["`side: \"back\"` en una pieza abierta: es el envés de la lámina, o se ve su interior por el hueco. Si tenía que estar tapado, falta cerrarla (mesh.fill, mesh.solidify)."] : []),
  ]
  return { camera: camera.id, points: lines, ...(notes.length ? { note: notes.join(" ") } : {}) }
}

/** Qué objetos ve una cámara, cuáles tiene delante pero tapados y cuáles quedan fuera. */
export function seen(state: State, camera: Obj, asked?: unknown): Record<string, unknown> {
  const { eye, aspect } = lookThrough(state, camera, asked), LONG = 960, W = aspect >= 1 ? LONG : Math.round(LONG * aspect), H = aspect >= 1 ? Math.round(LONG / aspect) : LONG, stage = render().setStage(state, { mode: "shaded" })
  const mats = new Map(stage.items.map((it) => [it, slotMaterials(state, it.obj).map(clear)])), pierced = new Set<Item>(), count = new Map<string, number>()
  const glassy = (it: Item, t: number): boolean => { const m = mats.get(it)!; return m[it.tri.triMaterial[t]] ?? m[0] ?? false }
  // Con una cámara ortográfica el dibujo rápido pinta también lo que queda detrás de ella: el render empieza en su plano
  const behind = (it: Item, t: number, a: number, b: number): boolean => {
    const [p, q, r] = [0, 1, 2].map((k) => it.mesh.vert(it.tri.vert[it.tri.corner[t * 3 + k]])), c = 1 - a - b
    return v3.dot(v3.sub(m4.point(it.world, [a * p[0] + b * q[0] + c * r[0], a * p[1] + b * q[1] + c * r[1], a * p[2] + b * q[2] + c * r[2]]), eye.eye), eye.forward) < 0
  }
  const look = (items: Item[]): Map<Item, number> => {
    const { who } = render().sightOf({ ...stage, items }, eye, W, H, false, (it) => (eye.ortho || pierced.has(it) ? (t, a, b) => (pierced.has(it) && glassy(it, t)) || (eye.ortho && behind(it, t, a, b)) : null)).seen, here = new Map<Item, number>()
    for (const id of who) if (id) here.set(items[id - 1], (here.get(items[id - 1]) ?? 0) + 1)
    return here
  }
  // Cristal a cristal: el que se ve se quita de en medio y se vuelve a mirar, hasta que no queden
  for (let turn = 0; turn < 12; turn++) {
    let glass = 0
    for (const [it, n] of look(stage.items)) { if (!count.has(it.obj.id)) count.set(it.obj.id, n); if (!pierced.has(it) && mats.get(it)!.some(Boolean)) { pierced.add(it); glass++ } }
    if (!glass) break
  }
  pierced.clear()
  const framed = (box: Box): boolean => {
    const { min, max } = box, c = [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]).map((p) => { const d = v3.sub(p, eye.eye), z = v3.dot(d, eye.forward), k = eye.ortho ? 1 : z; const x = v3.dot(d, eye.right), y = v3.dot(d, eye.up), [sx, sy] = eye.shift ?? [0, 0]; return [z, x - eye.tanX * k * (1 + sx), eye.tanX * k * (sx - 1) - x, y - eye.tanY * k * (1 + sy), eye.tanY * k * (sy - 1) - y] })
    return !c.every((q) => q[0] <= 0) && ![1, 2, 3, 4].some((k) => c.every((q) => q[k] > 0))
  }
  // La caja puede entrar en el encuadre y la pieza no: si ninguno de sus vértices cae dentro, se dibuja sola
  const inside = (it: Item): boolean => {
    if (!framed(it.box)) return false
    for (let v = 0; v < it.mesh.nv; v++) { const [x, y, z] = onImage(eye, m4.point(it.world, it.mesh.vert(v))); if (z > 0 && x >= 0 && x <= 1 && y >= 0 && y <= 1) return true }
    return look([it]).size > 0
  }
  const left = stage.items.filter((it) => !count.has(it.obj.id)), hidden = left.filter(inside), out = new Set(hidden), away = left.filter((it) => !out.has(it)), all = [...count].sort((a, b) => b[1] - a[1])
  const smoke = stage.air.filter((o) => framed(worldBox(state, o))).map((o) => o.id), off = [...state.objects.values()].filter((o) => o.kind === "mesh" && !isShown(state, o)).length, ids = (items: Item[]): string[] => idRanges(items.map((it) => it.obj.id))
  const far = [...ids(away), ...stage.air.map((o) => o.id).filter((id) => !smoke.includes(id))]
  return {
    camera: camera.id, seen: idRanges([...all.map(([id]) => id), ...smoke]), most: Object.fromEntries(all.slice(0, 12).map(([id, n]) => [id, `${Math.round((n * 1000) / (W * H)) / 10} %`])),
    ...(hidden.length ? { covered: ids(hidden) } : {}), ...(far.length ? { outside: far } : {}), ...(off ? { switchedOff: off } : {}),
    note: "`covered`: dentro del encuadre pero tapados, o de menos de un punto. No salen, pero pueden dar sombra, reflejo o luz: antes de quitar algo para aligerar un plano, compáralo con un fotograma entero.",
  }
}
