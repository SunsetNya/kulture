// Colocar una imagen a mano: desplegar una malla por sus costuras, proyectarla desde un lado y mover, girar o encajar lo desplegado.

import { type Vec3, DEG, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, worldMatrix } from "../core/doc.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import type { FaceMask } from "../mesh/edit.ts"
import { selectEdges } from "../mesh/select.ts"
import { pick } from "./util.ts"
import { lazily } from "../core/lazy.ts"

const unwrapLater = lazily(import.meta.url)<typeof import("../mesh/unwrap.ts")>("../mesh/unwrap.ts")

type MeshObj = Obj & { mesh: PolyMesh }
/** Las UV que ya tiene, o ninguna colocada. */
const now = (o: MeshObj): Float32Array => (o.uv && o.uv.mesh.FV === o.mesh.FV ? o.uv.data.slice() : new Float32Array(o.mesh.FV.length * 2))
function locked(o: Obj): void {
  if (o.clay) throw new KultureError("clay_locked", `"${o.id}" todavía es arcilla: sus caras cambian al tocarla.`, { hint: "Hornéala antes.", example: { op: "clay.bake", target: o.id } })
}
/** Los datos de una colocación: cómo se usa después con una foto. */
function put(tx: Tx, o: MeshObj, data: Float32Array, metres: number | null): Record<string, unknown> {
  tx.update(o.id, { uv: { data, mesh: o.mesh } })
  const size = metres && Math.round((1 / metres) * 1e4) / 1e4
  return { id: o.id, ...(metres ? { square: r3(metres), use: `Una foto que mida M metros, con project: "uv" y size: ${size} · M.` } : { use: 'Una foto con project: "uv" y size: 1 llena el cuadrado entero.' }), look: { mode: "uv", focus: o.id } }
}

defineOp({
  name: "uv.unwrap",
  label: "Desplegar",
  summary: "Corta la malla por sus costuras y la tumba como un patrón, deformándola lo menos posible, con el mismo grano en todas partes. Por defecto corta por las aristas vivas; un tubo o una bola se abren solos por donde menos se nota, y lo que no se puede tumbar bien se parte. Se ve con look { mode: 'uv' }.",
  params: {
    target: S.ref("Objeto de malla."), seams: S.edges('Por dónde se corta: "sharp", { between: ["top", "side"] }, { where: "abs(m.x) < 0.001" }… Por defecto, las aristas con más de `angle` grados.'),
    angle: S.num("Desde cuántos grados una arista es costura, si no se dan `seams`.", { default: 40, min: 1, max: 180 }), stretch: S.num("Cuánto se deja estirar un trozo, de media, antes de partirlo en dos: 1.15, un 15 %. 0, no se parte nunca.", { default: 1.15, min: 0, max: 10 }),
    faces: S.faces("Solo estas caras; las demás se quedan como estén."), margin: S.num("Separación entre trozos, en partes del cuadrado.", { default: 0.004, min: 0, max: 0.1 }),
  },
  examples: [{ target: "caja" }, { target: "taza", seams: { between: ["outside", "inside"] } }, { target: "cara", stretch: 0, seams: { where: "abs(m.x) < 0.002 && m.y > 0" } }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    locked(o)
    if (p.stretch > 0 && p.stretch < 1.01) throw new KultureError("bad_params", "`stretch` es 1 cuando nada se estira: de 1.01 para arriba, o 0 para no partir.", { path: "stretch", received: p.stretch })
    const faces: FaceMask | undefined = p.faces === undefined ? undefined : pick(o, p.faces), seams = selectEdges(o.mesh, p.seams ?? { sharp: p.angle }), r = unwrapLater().unwrap(o.mesh, seams, { faces, margin: p.margin, limit: p.stretch }), data = now(o)
    for (let f = 0; f < o.mesh.nf; f++) if (!faces || faces[f]) for (let c = o.mesh.FO[f] * 2; c < o.mesh.FO[f + 1] * 2; c++) data[c] = r.uv[c]
    if (r.flipped) tx.warnings.push(`En "${o.id}" ${r.flipped} triángulos han quedado del revés: añade costuras o baja \`stretch\`.`)
    if (r.stretch.mean > 1.25) tx.warnings.push(`"${o.id}" se estira de media un ${Math.round((r.stretch.mean - 1) * 100)} %: le faltan costuras.`)
    tx.focus(o.id)
    return { ...put(tx, o, data, r.metres), islands: r.islands, ...(r.split ? { split: r.split } : {}), ...(r.opened ? { opened: r.opened } : {}), stretch: { mean: r3(r.stretch.mean), worst: r3(r.stretch.worst) }, used: `${Math.round(r.used * 100)} %` }
  },
})

const SIDES: { readonly [k: string]: Vec3 } = { front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] }
defineOp({
  name: "uv.project",
  label: "Proyectar",
  summary: "Coloca la imagen como si se echara desde un lado con un proyector (front, top… o una dirección), enrollada como la etiqueta de una lata (cylinder) o como un mapa del mundo (sphere).",
  params: {
    target: S.ref("Objeto de malla."), from: S.any("front, back, left, right, top, bottom, una dirección [x, y, z] del mundo, cylinder o sphere.", { default: "front" }), faces: S.faces("Solo estas caras; las demás se quedan como estén."),
    axis: S.axis("cylinder y sphere: alrededor de qué eje del objeto.", { default: 2 }), size: S.num("Metros que mide el cuadrado entero. Por defecto, lo justo para que quepa lo elegido (y se estira para llenarlo si `fill`).", { optional: true, min: 1e-6 }), fill: S.bool("Llenar el cuadrado a lo ancho y a lo alto, aunque se estire.", { default: false }),
  },
  examples: [{ target: "cuadro", from: "front", faces: "front", fill: true }, { target: "lata", from: "cylinder", faces: "side", fill: true }, { target: "globo", from: "sphere", fill: true }],
  run(tx, p) {
    const o = tx.meshObj(p.target), m = o.mesh, data = now(o), on = p.faces === undefined ? undefined : pick(o, p.faces), W = worldMatrix(tx.state, o), round = p.from === "cylinder" || p.from === "sphere", dir = round ? null : Array.isArray(p.from) ? (p.from as Vec3) : SIDES[p.from as string]
    locked(o)
    if (!round && (!dir || dir.length !== 3 || !(v3.len(dir) > 1e-9))) throw new KultureError("bad_params", "`from` es un lado, una dirección [x, y, z], cylinder o sphere.", { path: "from", received: p.from, hint: Object.keys(SIDES).join(", ") })
    const put2 = new Map<number, [number, number]>()
    if (dir) {
      // Mirando hacia el objeto desde ese lado, con la imagen derecha
      const n = v3.norm(dir), up: Vec3 = Math.abs(n[2]) > 0.99 ? [0, n[2] > 0 ? 1 : -1, 0] : [0, 0, 1], u = v3.norm(v3.cross(up, n)), v = v3.cross(n, u)
      for (let f = 0; f < m.nf; f++) if (!on || on[f]) for (let c = m.FO[f]; c < m.FO[f + 1]; c++) { const q = m4.point(W, m.vert(m.FV[c])); put2.set(c, [v3.dot(q, u), v3.dot(q, v)]) }
    } else {
      const a = p.axis as number, b = (a + 1) % 3, d = (a + 2) % 3, box = m.bbox(), mid = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2), scale = Math.cbrt(Math.abs(m4.det3(W)))
      let wide = 0
      for (let i = 0; i < m.nv; i++) wide = Math.max(wide, Math.hypot(m.P[i * 3 + b] - mid[b], m.P[i * 3 + d] - mid[d]))
      for (let f = 0; f < m.nf; f++) {
        if (on && !on[f]) continue
        const list = Array.from({ length: m.FO[f + 1] - m.FO[f] }, (_, i) => m.FO[f] + i), q = list.map((c) => [0, 1, 2].map((k) => m.P[m.FV[c] * 3 + k] - mid[k])), core = [0, 1, 2].map((k) => q.reduce((s, x) => s + x[k] / q.length, 0)), middle = Math.atan2(core[d], core[b])
        list.forEach((c, i) => {
          const [x, y] = [q[i][b], q[i][d]], polar = Math.hypot(x, y) < 1e-9 * wide
          // La cara que cruza la costura no da la vuelta entera, y en el polo cada una tira hacia su mitad
          let t = polar ? middle : Math.atan2(y, x)
          t += 2 * Math.PI * Math.round((middle - t) / (2 * Math.PI))
          const lat = p.from === "sphere" ? Math.atan2(q[i][a], Math.hypot(x, y)) * wide : q[i][a]
          put2.set(c, [t * wide * scale, lat * scale])
        })
      }
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const [x, y] of put2.values()) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y))
    if (!(x1 - x0 > 1e-12) || !(y1 - y0 > 1e-12)) throw new KultureError("no_effect", `Desde ahí esas caras de "${o.id}" se ven de canto.`, { path: "from" })
    const side = p.size ?? Math.max(x1 - x0, y1 - y0), sx = p.fill ? x1 - x0 : side, sy = p.fill ? y1 - y0 : side
    for (const [c, [x, y]] of put2) (data[c * 2] = (x - x0) / sx), (data[c * 2 + 1] = (y - y0) / sy)
    tx.focus(o.id)
    return put(tx, o, data, p.fill ? null : side)
  },
})

defineOp({
  name: "uv.transform",
  label: "Mover las UV",
  summary: "Mueve, gira, escala o encaja en un recuadro de la imagen lo que ya está colocado: poner una cara sobre el trozo de foto que le toca (una hoja con varios adornos, la etiqueta de un bote).",
  params: {
    target: S.ref("Objeto con UV (uv.unwrap, uv.project o un modelo importado)."), faces: S.faces("Solo estas caras."),
    fit: S.any("Recuadro de la imagen donde encajarlo: [izquierda, abajo, derecha, arriba], de 0 a 1.", { optional: true }), keep: S.bool("Con `fit`, no deformar: ocupa lo que quepa.", { default: true }),
    rotate: S.num("Grados, alrededor de su centro.", { default: 0 }), scale: S.any("Por cuánto: un número o [ancho, alto].", { optional: true }), move: S.vec2("Lo que se desplaza, en partes de la imagen.", { optional: true }), flip: S.bool("En espejo, de lado a lado.", { default: false }),
  },
  examples: [{ target: "libro", faces: "front", fit: [0, 0.5, 0.5, 1] }, { target: "caja", faces: "top", rotate: 90 }],
  run(tx, p) {
    const o = tx.meshObj(p.target), m = o.mesh, on = p.faces === undefined ? undefined : pick(o, p.faces)
    if (!o.uv) throw new KultureError("no_effect", `"${o.id}" no tiene UV todavía.`, { hint: "Primero uv.unwrap o uv.project.", example: { op: "uv.unwrap", target: o.id } })
    const data = now(o), list: number[] = [], pair = (v: unknown, path: string): [number, number] => { const x = typeof v === "number" ? [v, v] : v; if (!Array.isArray(x) || x.length !== 2 || !x.every((n) => typeof n === "number" && Number.isFinite(n) && n !== 0)) throw new KultureError("bad_params", `\`${path}\` es un número o [ancho, alto], sin ceros.`, { path, received: v }); return x as [number, number] }
    for (let f = 0; f < m.nf; f++) if (!on || on[f]) for (let c = m.FO[f]; c < m.FO[f + 1]; c++) list.push(c)
    const box = (): number[] => list.reduce((b, c) => [Math.min(b[0], data[c * 2]), Math.min(b[1], data[c * 2 + 1]), Math.max(b[2], data[c * 2]), Math.max(b[3], data[c * 2 + 1])], [Infinity, Infinity, -Infinity, -Infinity]), map = (fn: (x: number, y: number) => [number, number]): void => { for (const c of list) { const [x, y] = fn(data[c * 2], data[c * 2 + 1]); data[c * 2] = x; data[c * 2 + 1] = y } }
    const [a, b, c, d] = box(), cx = (a + c) / 2, cy = (b + d) / 2, s = p.scale === undefined ? [1, 1] : pair(p.scale, "scale"), cos = Math.cos(p.rotate * DEG), sin = Math.sin(p.rotate * DEG), side = p.flip ? -1 : 1
    map((x, y) => { const u = (x - cx) * s[0] * side, v = (y - cy) * s[1]; return [cx + u * cos - v * sin + (p.move?.[0] ?? 0), cy + u * sin + v * cos + (p.move?.[1] ?? 0)] })
    if (p.fit !== undefined) {
      if (!Array.isArray(p.fit) || p.fit.length !== 4 || !p.fit.every((v: unknown) => typeof v === "number" && Number.isFinite(v)) || !(p.fit[2] > p.fit[0]) || !(p.fit[3] > p.fit[1])) throw new KultureError("bad_params", "`fit` es [izquierda, abajo, derecha, arriba].", { path: "fit", received: p.fit, example: { fit: [0, 0.5, 0.5, 1] } })
      const [l, u, r, t] = p.fit as number[], q = box(), w = q[2] - q[0] || 1, h = q[3] - q[1] || 1, k = p.keep ? Math.min((r - l) / w, (t - u) / h) : 0, kx = p.keep ? k : (r - l) / w, ky = p.keep ? k : (t - u) / h
      map((x, y) => [(l + r) / 2 + (x - (q[0] + q[2]) / 2) * kx, (u + t) / 2 + (y - (q[1] + q[3]) / 2) * ky])
    }
    tx.update(o.id, { uv: { data, mesh: o.mesh } })
    tx.focus(o.id)
    return { id: o.id, corners: list.length, box: box().map((v) => r3(v) + 0), look: { mode: "uv", focus: o.id } }
  },
})
