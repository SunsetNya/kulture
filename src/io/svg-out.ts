// La escena vista desde un lado, como dibujo SVG en milímetros: de cada objeto, el contorno de lo que mira hacia quien lo ve, con el color de su material.
// Para cortar a láser, para un plano o para seguir en un programa de dibujo.

import { KultureError } from "../core/errors.ts"
import { DEFAULT_MATERIAL, type Obj, type State, evaluatedMesh, isShown, worldCurve, worldMatrix } from "../core/doc.ts"
import { VERSION } from "../core/version.ts"
import { type Vec3, m4 } from "../math/vec.ts"
import { filledLoops } from "../mesh/boolean.ts"
import type { P2 } from "../mesh/svgpath.ts"
import { linearToHex } from "../tex/color.ts"
import { sampledCorners } from "../tex/tinted.ts"
import { drawable } from "./files.ts"
import { writeSafe } from "./safe.ts"

/** De cada lado: qué queda a la derecha, qué arriba y hacia dónde está quien mira. */
const SIDES: Record<string, [Vec3, Vec3, Vec3]> = { top: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], bottom: [[1, 0, 0], [0, -1, 0], [0, 0, -1]], front: [[1, 0, 0], [0, 0, 1], [0, -1, 0]], back: [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], left: [[0, -1, 0], [0, 0, 1], [-1, 0, 0]], right: [[0, 1, 0], [0, 0, 1], [1, 0, 0]] }
/** Lo que gira como mucho cada tramo de algo redondo: un octógono es un octógono. En radianes. */
const STEP = (21 * Math.PI) / 180
/**
 * Un contorno, con arcos de verdad donde sus puntos van por uno: una máquina de cortar lo hace redondo, y en un programa de dibujo se edita con dos puntos y no con
 * cien. Va por un arco lo que gira siempre igual, a la misma distancia de un centro y con pasos iguales, al menos cuatro seguidos.
 */
export function pathOf(l: readonly P2[], closed: boolean, n: (v: number) => string): string {
  const N = l.length, at = (i: number): P2 => l[((i % N) + N) % N], last = closed ? N : N - 1, to = ([x, y]: P2): string => `${n(x)} ${n(y)}`
  /** Hasta qué tramo llega el arco que empieza en el punto `i`, con su radio y hacia dónde gira. */
  const arc = (i: number, room: number): { count: number; r: number; way: number } | null => {
    if (room < 4) return null
    const [ax, ay] = at(i), [bx, by] = at(i + 1), [cx, cy] = at(i + 2), d = 2 * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)), u = (bx - ax) ** 2 + (by - ay) ** 2, v = (cx - ax) ** 2 + (cy - ay) ** 2
    if (!(Math.abs(d) > 1e-9)) return null
    const X = ((cy - ay) * u - (by - ay) * v) / d, Y = ((bx - ax) * v - (cx - ax) * u) / d, r = Math.hypot(X, Y), ox = ax + X, oy = ay + Y, chord = Math.sqrt(u), tol = Math.max(2e-4, r * 2e-4), way = Math.sign(d)
    if (2 * Math.asin(Math.min(1, chord / 2 / r)) > STEP) return null
    let count = 0
    for (; count < room; count++) {
      const [px, py] = at(i + count), [qx, qy] = at(i + count + 1)
      if (Math.abs(Math.hypot(qx - ox, qy - oy) - r) > tol || Math.abs(Math.hypot(qx - px, qy - py) - chord) > 0.02 * chord || Math.sign((px - ox) * (qy - oy) - (py - oy) * (qx - ox)) !== way) break
    }
    return count >= 4 ? { count, r, way } : null
  }
  // Uno cerrado se empieza donde no parta un arco en dos
  let start = 0
  if (closed) { const whole = arc(0, N); if (whole && whole.count < N) start = whole.count; else if (!whole) for (let i = 1; i < N; i++) { const a = arc(i, N); if (a) { start = (i + a.count) % N; break } } }
  let out = `M${to(at(start))}`
  for (let i = 0; i < last; ) {
    const a = arc(start + i, last - i)
    if (!a) { i++; if (!(closed && i === last)) out += `L${to(at(start + i))}`; continue }
    // De menos de media vuelta cada trozo: así no hay dudas de por dónde va
    const each = Math.max(1, Math.floor((Math.PI * 0.9) / (2 * Math.asin(Math.min(1, Math.hypot(at(start + i + 1)[0] - at(start + i)[0], at(start + i + 1)[1] - at(start + i)[1]) / 2 / a.r)))))
    for (let k = 0; k < a.count; ) { k = Math.min(a.count, k + each); out += `A${n(a.r)} ${n(a.r)} 0 0 ${a.way > 0 ? 1 : 0} ${to(at(start + i + k))}` }
    i += a.count
  }
  return `${out}${closed ? "Z" : ""}`
}
const dot = (a: Vec3, x: number, y: number, z: number): number => a[0] * x + a[1] * y + a[2] * z, MOST = 400_000

export function exportSVG(state: State, file: string, ids: string[] | undefined, view: unknown): { file: string; bytes: number; view: string; figures: number; size: [number, number]; note: string } {
  const side = view ?? "top"
  if (typeof side !== "string" || !SIDES[side]) throw new KultureError("bad_params", `\`view\` es desde dónde se mira: ${Object.keys(SIDES).join(", ")}.`, { path: "view", received: view, example: { action: "export", format: "svg", view: "top" } })
  const [R, U, F] = SIDES[side], objs = drawable(state, ids), curves = [...state.objects.values()].filter((o) => o.curve && isShown(state, o) && (!ids || ids.includes(o.id)))
  if (!objs.length && !curves.length) throw new KultureError("no_effect", "No hay nada visible que dibujar.", { path: "objects" })
  if (objs.reduce((n, o) => n + evaluatedMesh(o).nf, 0) > MOST) throw new KultureError("too_heavy", `Son demasiadas caras para un dibujo (máximo ${MOST}).`, { path: "objects", hint: "Di en `objects` qué quieres, o aligera antes con mesh.decimate." })
  const out: { name: string; depth: number; text: string }[] = [], n = (v: number): string => String(Math.round(v * 1e4) / 1e4 + 0), reach = [Infinity, Infinity, -Infinity, -Infinity]
  const see = ([x, y]: P2, r = 0): void => { reach[0] = Math.min(reach[0], x - r); reach[1] = Math.min(reach[1], y - r); reach[2] = Math.max(reach[2], x + r); reach[3] = Math.max(reach[3], y + r) }, path = (l: readonly P2[], closed = true): string => pathOf(l, closed, n)
  const safe = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
  for (const o of objs) {
    const mesh = evaluatedMesh(o), W = m4.mul(m4.scaling([1000, 1000, 1000]), worldMatrix(state, o)), { FO, FV, FM, nf, nv } = mesh, Q = new Float64Array(nv * 3)
    for (let v = 0; v < nv; v++) { const [x, y, z] = m4.point(W, mesh.vert(v)); Q[v * 3] = dot(R, x, y, z); Q[v * 3 + 1] = -dot(U, x, y, z); Q[v * 3 + 2] = dot(F, x, y, z) }
    const bySlot = new Map<number, { loops: P2[][]; depth: number; faces: number[] }>()
    for (let f = 0; f < nf; f++) {
      let a = 0
      const loop: P2[] = []
      for (let k = FO[f], j = FO[f + 1] - 1; k < FO[f + 1]; j = k++) { const p = FV[j] * 3, q = FV[k] * 3; a += Q[p] * Q[q + 1] - Q[q] * Q[p + 1]; loop.push([Q[q], Q[q + 1]]) }
      // Con la Y hacia abajo, lo que mira hacia aquí gira al revés; en un objeto en espejo, al derecho
      if ((m4.det3(W) < 0 ? a : -a) <= 1e-9) continue
      let s = bySlot.get(FM[f])
      if (!s) bySlot.set(FM[f], (s = { loops: [], depth: -Infinity, faces: [] }))
      s.loops.push(loop)
      s.faces.push(f)
      for (let k = FO[f]; k < FO[f + 1]; k++) s.depth = Math.max(s.depth, Q[FV[k] * 3 + 2])
    }
    // Lo que no es de un color liso, con su color medio
    const C = sampledCorners(state, o)
    for (const [slot, { loops, depth, faces }] of bySlot) {
      const m = state.materials.get(o.materials[slot] ?? o.materials[0] ?? "") ?? DEFAULT_MATERIAL, merged = filledLoops(loops, "NonZero", null, 1e-4)
      if (!merged.length) continue
      let color = m.color
      if (C) { const W_ = mesh.faceAreas(); let r = 0, g = 0, b = 0, w = 0; for (const f of faces) for (let k = FO[f]; k < FO[f + 1]; k++) { const t = W_[f] / (FO[f + 1] - FO[f]); r += C[k * 4] * t; g += C[k * 4 + 1] * t; b += C[k * 4 + 2] * t; w += t } if (w > 0) color = linearToHex(r / w, g / w, b / w) }
      merged.flat().forEach((p) => see(p))
      out.push({ name: o.id, depth, text: `<path id="${safe(bySlot.size > 1 ? `${o.id}.${out.length + 1}` : o.id)}" fill="${color}"${m.opacity < 1 ? ` fill-opacity="${n(m.opacity)}"` : ""} fill-rule="evenodd" d="${merged.map((l) => path(l)).join("")}"/>` })
    }
  }
  for (const o of curves) {
    const c = worldCurve(state, o), pts = c.route.points.map((p): Vec3 => [p[0] * 1000, p[1] * 1000, p[2] * 1000]), flat = pts.map(([x, y, z]): P2 => [dot(R, x, y, z), -dot(U, x, y, z)])
    flat.forEach((p) => see(p, 0.25))
    out.push({ name: o.id, depth: Math.max(...pts.map(([x, y, z]) => dot(F, x, y, z))), text: `<path id="${safe(o.id)}" fill="none" stroke="#000000" stroke-width="0.5" d="${path(flat, c.closed)}"/>` })
  }
  // De lo más lejano a lo más cercano: lo de delante tapa lo de detrás
  out.sort((a, b) => a.depth - b.depth)
  const [x, y] = reach, w = reach[2] - x, h = reach[3] - y
  if (!(w > 0) && !(h > 0)) throw new KultureError("no_effect", "Desde ese lado no se ve nada con superficie.", { path: "view", hint: `Prueba otro: ${Object.keys(SIDES).filter((s) => s !== side).join(", ")}.` })
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Kulture ${VERSION}, ${side}, en milímetros -->\n<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}mm" height="${n(h)}mm" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}">\n${out.map((p) => p.text).join("\n")}\n</svg>\n`
  return { file, bytes: writeSafe(file, text), view: side, figures: out.length, size: [Math.round(w * 1e3) / 1e6, Math.round(h * 1e3) / 1e6], note: "En milímetros, a tamaño real. Los objetos se pintan enteros, de atrás adelante: si dos se cruzan, el más cercano tapa." }
}
