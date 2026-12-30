// Cambiar las caras de una malla: quitar las que sobran, rehacerla entera, unir contornos y añadir anillos.

import { transfer } from "./transfer.ts"
import { type Vec3, boxSize, m4, r3, rv, sig, v3 } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, descendants, evaluatedMesh, hasPattern, worldMatrix, neutralMesh } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { selecting } from "../core/live.ts"
import { memo } from "../core/memo.ts"
import { twins } from "../core/share.ts"
import { PolyMesh, cutUp, mergeMeshes, reals } from "../mesh/mesh.ts"
import type { FaceMask } from "../mesh/edit.ts"
import { type FaceSel, selectEdges, selectFaces } from "../mesh/select.ts"
import type { Rim } from "../mesh/bridge.ts"
import { loopCut } from "../mesh/loopcut.ts"
import { softened } from "../mesh/soft.ts"
import { pick, pickEdges, slotFor } from "./util.ts"
import { lazily } from "../core/lazy.ts"

const bridgeLater = lazily(import.meta.url)<typeof import("../mesh/bridge.ts")>("../mesh/bridge.ts")
const tangle = lazily(import.meta.url)<typeof import("../mesh/tangle.ts")>("../mesh/tangle.ts")
import type { retopo as RetopoOf } from "../mesh/retopo.ts"
const retopoLater = lazily(import.meta.url)<typeof import("../mesh/retopo.ts")>("../mesh/retopo.ts")
const hullLater = lazily(import.meta.url)<typeof import("../mesh/hull.ts")>("../mesh/hull.ts")
const remeshLater = lazily(import.meta.url)<typeof import("../mesh/remesh.ts")>("../mesh/remesh.ts")
const unwrapLater = lazily(import.meta.url)<typeof import("../mesh/unwrap.ts")>("../mesh/unwrap.ts")
const reduceLater = lazily(import.meta.url)<typeof import("../mesh/reduce.ts")>("../mesh/reduce.ts")

type MeshObj = Obj & { mesh: PolyMesh }

/** Las mallas pedidas; de un grupo, todas las que lleva dentro. */
function meshesOf(tx: Tx, ids: string[]): MeshObj[] {
  const out = new Map<string, MeshObj>()
  for (const id of ids) {
    const root = tx.obj(id), list = root.kind === "mesh" ? [root] : descendants(tx.state, root.id).filter((o) => o.kind === "mesh")
    if (!list.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni un grupo con mallas.`, { path: "target" })
    for (const o of list) if (o.mesh?.nf) out.set(o.id, tx.meshObj(o.id))
  }
  return [...out.values()]
}

/** Si lo que antes se veía redondo quedaría facetado por tener las caras más grandes, sube el suavizado lo justo. */
export function keepRound(o: MeshObj, mesh: PolyMesh): number {
  if (o.smooth >= 180 || reduceLater().commonAngle(o.mesh) > o.smooth) return o.smooth
  const now = reduceLater().commonAngle(mesh)
  return now > o.smooth ? Math.min(180, Math.ceil(now) + 5) : o.smooth
}

defineOp({
  name: "mesh.decimate",
  label: "Quitar caras",
  summary:
    "Menos caras con casi la misma forma: aligera lo importado, lo esculpido y lo sacado de arcilla, o hace versiones para verse de lejos (LOD). Quita primero donde no se nota y respeta regiones, materiales, bordes y texturas. Di hasta cuántas caras, qué parte o cuánto puede apartarse la superficie; sin nada, quita solo lo que no se aprecia. Si con tan pocas se rompiera (los pliegues finos se cruzan y se ven agujeros), se para antes y lo dice. Devuelve el desvío medido.",
  params: {
    target: S.refs("Mallas o grupos. Con varias, `faces` es el total entre todas."),
    faces: S.int("Triángulos que quedan, como mucho.", { optional: true, min: 1 }),
    ratio: S.num("Parte de los triángulos que queda: 0.25 = la cuarta parte.", { optional: true, min: 0, max: 1 }),
    error: S.num("Lo más que puede apartarse la superficie, en metros. Vale solo o como freno de los otros.", { optional: true, min: 0 }),
    keep: S.faces("Caras que no se tocan (la cara de un personaje, un rótulo)."),
  },
  ahead: { home: import.meta.url, leaves: "shape", worth: (_, faces) => faces > 15_000 },
  examples: [
    { target: "estatua", faces: 5000 },
    { target: "planta", ratio: 0.2, error: 0.002 },
  ],
  run(tx, p) {
    const all = meshesOf(tx, p.target), tris = (m: PolyMesh): number => m.FV.length - 2 * m.nf
    // Las copias de una misma malla se reducen una vez y la siguen compartiendo
    const groups = new Map<string, { o: MeshObj; same: MeshObj[] }>(), twin = twins(), uvOf = (o: MeshObj): Float32Array | null => (o.uv?.mesh === o.mesh ? o.uv.data : null), flatOf = (o: MeshObj): ArrayLike<number> | null => (hasPattern(o) ? o.pattern!.P : null)
    for (const o of all) {
      const uv = uvOf(o), flat = flatOf(o), M = worldMatrix(tx.state, o), key = [twin(o.mesh, [...(uv ? [uv] : []), ...(flat ? [reals(flat)] : [])], `${!!uv} ${!!flat} ${o.smooth}`), ...[0, 4, 8].map((k) => Math.hypot(M[k], M[k + 1], M[k + 2]).toPrecision(5))].join()
      const g = groups.get(key)
      if (g) g.same.push(o)
      else groups.set(key, { o, same: [o] })
    }
    const list = [...groups.values()], before = all.reduce((a, o) => a + tris(o.mesh), 0)
    let size = 0
    for (const { o } of list) {
      const b = o.mesh.bbox(), M = worldMatrix(tx.state, o)
      size = Math.max(size, ...[0, 1, 2].map((k) => (b.max[k] - b.min[k]) * Math.hypot(M[k * 4], M[k * 4 + 1], M[k * 4 + 2])))
    }
    const free = p.faces === undefined && p.ratio === undefined && p.error === undefined, limit = free ? size * 0.0005 : p.error
    const goal = Math.min(p.faces ?? (p.ratio === undefined ? 0 : Infinity), p.ratio === undefined ? Infinity : Math.round(before * p.ratio))
    let kept = 0
    const inputs = list.map(({ o, same }) => {
      let keep: Uint8Array | undefined
      if (p.keep !== undefined)
        try {
          keep = selectFaces(o.mesh, p.keep)
          kept += keep.reduce((a, b) => a + b, 0)
        } catch (e) {
          if (all.length === 1) throw e
        }
      return { mesh: o.mesh, matrix: worldMatrix(tx.state, o), uv: uvOf(o), pattern: flatOf(o), keep, limit, copies: same.length }
    })
    if (p.keep !== undefined && !kept) throw new KultureError("empty_selection", "`keep` no casa con ninguna cara.", { path: "keep", received: p.keep })
    const { out, gone, smooths, torn } = memo("reducir", { inputs, goal, limit, smooths: list.map(({ o }) => o.smooth) }, () => { const r = reduceLater().reduceWithin(inputs, goal, limit); return { ...r, smooths: r.out.map((x, i) => keepRound(list[i].o, x.mesh)) } })
    let after = 0, max = 0, mean = 0
    const rounder: string[] = []
    list.forEach(({ o, same }, i) => {
      const r = out[i], smooth = smooths[i], d = gone[i], n = tris(r.mesh) * same.length
      after += n
      max = Math.max(max, d.max)
      mean += d.mean * n
      for (const s of same) {
        tx.update(s.id, { mesh: r.mesh, ...(r.uv ? { uv: { data: r.uv, mesh: r.mesh } } : {}), ...(r.pattern ? { pattern: { P: r.pattern, FV: r.mesh.FV } } : {}), ...(smooth !== s.smooth ? { smooth } : {}) })
        if (smooth !== s.smooth) rounder.push(s.id)
      }
    })
    if (after === before) throw new KultureError("no_effect", `No se puede quitar ninguna cara${limit === undefined ? "" : ` sin apartar la superficie más de ${sig(limit)} m`}: ya son ${before} triángulos.`, { hint: limit === undefined ? undefined : "Sube `error`." })
    if (goal > 0 && after > goal) {
      const why = torn ? "con menos, la superficie se cruza consigo misma y se verían agujeros. Si da igual (para verla de lejos), di también cuánto puede apartarse, con `error`" : limit === undefined ? "el resto son bordes, límites entre regiones y piezas sueltas que ya no pueden perder caras" : `quitar más apartaría la superficie más de ${sig(limit)} m`
      tx.warnings.push(`mesh.decimate: quedan ${after} triángulos y pedías ${goal}: ${why}.`)
    }
    tx.focus(all[0].id)
    return {
      ...(all.length === 1 ? { id: all[0].id } : { objects: all.length }),
      triangles: { before, after },
      moved: { max: sig(max), mean: sig(after ? mean / after : 0) },
      ...(rounder.length ? { smooth: tx.obj(rounder[0]).smooth } : {}),
      ...(all.length === 1 ? { min: rv(tx.meshObj(all[0].id).mesh.bbox().min), max: rv(tx.meshObj(all[0].id).mesh.bbox().max) } : {}),
    }
  },
})

defineOp({
  name: "mesh.proxy",
  label: "Sacar la versión ligera",
  summary: "Una malla nueva con la forma de una o varias piezas (también de arcilla, con sus modificadores y lo que cuelgue de ellas) y pocos triángulos, suave y ya desplegada: la que va al juego. Las originales no se tocan. Lo que se veía de cerca se le pasa después con io { action: 'capture' }; o las dos cosas de una vez, con `faces` en capture.",
  params: {
    from: S.refs("Las piezas finas, o grupos."),
    name: S.str("Nombre de la nueva."),
    faces: S.int("Triángulos, como mucho. Un personaje de juego, de 5000 a 20000 por pieza.", { default: 10000, min: 4 }),
  },
  examples: [{ from: ["cabeza"], name: "cabeza-ligera", faces: 12000 }, { from: ["bota.l", "suela.l", "cordones.l"], name: "bota-ligera", faces: 3000 }],
  run(tx, p) {
    const list = meshesOf(tx, (p.from as string[]).flatMap((id) => [id, ...descendants(tx.state, id).filter((o) => o.kind === "mesh").map((o) => o.id)])).filter((o) => evaluatedMesh(o).nf)
    if (!list.length) throw new KultureError("no_effect", "Ahí no hay ninguna malla.", { path: "from" })
    // Ni regiones ni materiales: eso va en las imágenes, y sus límites no dejarían quitar caras
    const all = mergeMeshes(list.map((o) => { const m = evaluatedMesh(o); return { mesh: new PolyMesh(m.P, m.FO, m.FV, new Uint16Array(m.nf), new Uint16Array(m.nf), ["pieza"]), matrix: worldMatrix(tx.state, o) } })), before = all.FV.length - 2 * all.nf, small = before > p.faces
    const r = small ? reduceLater().reduceWithin([{ mesh: all, matrix: m4.identity(), uv: null, pattern: null, keep: undefined, limit: undefined, copies: 1 }], p.faces, undefined) : null, mesh = r ? r.out[0].mesh : all
    const o = tx.add({ name: p.name, kind: "mesh", mesh, smooth: 180 }), after = mesh.FV.length - 2 * mesh.nf
    if (after > p.faces) tx.warnings.push(`mesh.proxy: quedan ${after} triángulos y pedías ${p.faces}: con menos, la superficie se cruzaría consigo misma.`)
    // Una costura en cada canto suave daría cientos de trozos; aquí solo en los de verdad
    const un = unwrapLater().unwrap(mesh, selectEdges(mesh, { sharp: 120 }), { limit: 1.25 })
    tx.update(o.id, { uv: { data: un.uv, mesh } })
    tx.focus(o.id)
    return { id: o.id, from: list.map((x) => x.id), triangles: { before, after }, ...(r ? { moved: { max: sig(r.gone[0].max), mean: sig(r.gone[0].mean) } } : {}), islands: un.islands, used: `${Math.round(un.used * 100)} %` }
  },
})

defineOp({
  name: "mesh.hull",
  label: "Hacer la cáscara para choques",
  summary:
    "La cáscara de una o varias piezas: la forma simple y convexa con la que un juego calcula los choques. Con `parts`, repartida en varias que casan, y entonces los huecos se respetan (una taza, una silla, un arco); parte por donde más se ahorra y no hace más de las que compensan. Sale aparte, en un grupo si son varias, y las originales no se tocan. Se exporta con lo demás, o sola con io { action: 'export', objects: [...] }.",
  params: {
    from: S.refs("Las piezas, o grupos."),
    name: S.str("Nombre de la cáscara, o del grupo si son varias: entonces, nombre.1, nombre.2… Unreal las reconoce si se llama UCX_ y el nombre de la pieza.", { default: "choque" }),
    parts: S.int("Cuántas como mucho. 1, una sola para todo.", { default: 1, min: 1, max: 64 }),
    corners: S.int("Vértices de cada una, como mucho: Unity admite 255; Unreal va mejor con 32.", { default: 64, min: 4, max: 255 }),
  },
  examples: [{ from: ["roca"], name: "choque-roca" }, { from: ["taza"], name: "choque-taza", parts: 12 }],
  run(tx, p) {
    const list = meshesOf(tx, (p.from as string[]).flatMap((id) => [id, ...descendants(tx.state, id).filter((o) => o.kind === "mesh").map((o) => o.id)])).filter((o) => evaluatedMesh(o).nf)
    if (!list.length) throw new KultureError("no_effect", "Ahí no hay ninguna malla.", { path: "from" })
    const S = new Float64Array(list.reduce((n, o) => n + 9 * (evaluatedMesh(o).FV.length - 2 * evaluatedMesh(o).nf), 0))
    let at = 0
    for (const o of list) { const m = evaluatedMesh(o), w = worldMatrix(tx.state, o); for (const v of cutUp(m)) { const q = m4.point(w, m.vert(v)); S[at++] = q[0]; S[at++] = q[1]; S[at++] = q[2] } }
    const { shells, hullMesh, insideOf } = hullLater(), made = shells(S, p.parts, p.corners)
    if (!made.length) throw new KultureError("empty_result", "Está todo en un plano: no encierra ningún volumen.", { path: "from", hint: "Dale grosor con mesh.solidify." })
    const group = made.length > 1 ? tx.add({ name: p.name }) : null, ids = made.map((h, i) => tx.add({ name: group ? `${group.id}.${i + 1}` : p.name, kind: "mesh", mesh: hullMesh(h), parent: group?.id ?? null, smooth: 1 }).id), sum = (l: number[]): number => l.reduce((a, b) => a + b, 0)
    tx.focus(group?.id ?? ids[0])
    const solid = Math.abs(insideOf(S)), full = sum(made.map((h) => h.volume))
    return { id: group?.id ?? ids[0], ...(group ? { parts: ids } : {}), triangles: sum(made.map((h) => h.T.length / 3)), volume: { pieces: sig(solid), hull: sig(full) }, extra: `${Math.max(0, Math.round((full / solid - 1) * 100))} %` }
  },
})

defineOp({
  name: "mesh.remesh",
  label: "Rehacer la malla",
  summary:
    "Rehace la malla entera con cuadros parecidos y conserva las aristas vivas: funde las piezas que se cruzan dentro del objeto, tapa los huecos (región `fill`) y deja una piel pareja para esculpir, alisar o deformar. Lo que sea más fino que `size` se pierde.",
  params: {
    target: S.ref("Objeto de malla. Para fundir varios, júntalos antes con object.join."),
    size: S.num("Lado de los cuadros, en metros del objeto. Por defecto, 1/80 de su lado mayor.", { optional: true, min: 1e-6 }),
    sharp: S.num("Se conservan las aristas de más grados que esto. 180 = ninguna, todo redondo.", { default: 35, min: 1, max: 180 }),
  },
  examples: [{ target: "estatua", size: 0.01 }, { target: "roca", size: 0.03, sharp: 180 }],
  run(tx, p) {
    const o = tx.meshObj(p.target), size: number = p.size ?? Math.max(...boxSize(o.mesh.bbox())) / 80, expected = o.mesh.area() / (size * size)
    if (expected > 1_500_000) throw new KultureError("too_heavy", `Con cuadros de ${sig(size)} m, "${o.id}" pasaría de ${Math.round(expected / 1e5) / 10} millones de caras.`, { path: "size", hint: "Sube `size`." })
    const r = remeshLater().remesh(o.mesh, size, { sharp: p.sharp })
    if (!r.mesh.nf)
      throw new KultureError("empty_result", `"${o.id}" no encierra ningún volumen con cuadros de ${sig(size)} m.`, { hint: "Si es una superficie abierta, dale grosor antes con mesh.solidify; si es una pieza fina, baja `size`." })
    const volume = { before: sig(Math.abs(o.mesh.volume())), after: sig(r.mesh.volume()) }
    tx.setMesh(o.id, r.mesh)
    if (r.filled) tx.warnings.push(`mesh.remesh: "${o.id}" estaba abierta; ${r.filled} caras nuevas tapan sus huecos (región "fill").`)
    if (o.uv) tx.warnings.push(`mesh.remesh: las fotos de "${o.id}" se han vuelto a proyectar; mira sus costuras.`)
    tx.focus(o.id)
    const b = r.mesh.bbox()
    return { id: o.id, size: sig(size), verts: r.mesh.nv, faces: r.mesh.nf, volume, min: rv(b.min), max: rv(b.max) }
  },
})

const INHERITED = ["uv", "colors", "marks", "morphs", "weights"] as const
defineOp({
  name: "mesh.retopo",
  label: "Rehacer con cuadros que siguen la forma",
  summary:
    "Una malla nueva, limpia y toda de cuadros, que sigue la forma: las líneas van por donde se curva, por los cantos y por los bordes, con los nudos justos. Es la que se anima, se subdivide y se retoca bien: para una escultura, algo escaneado, arcilla, o lo que sale de mesh.boolean. Con `name`, la nueva es otra pieza y la original no se toca (después, io { action: 'capture' } le pasa el detalle fino); sin él, la sustituye. Para una piel pareja que además funda lo que se cruza y tape huecos, mesh.remesh; para menos triángulos sin importar cómo vayan, mesh.decimate.",
  params: {
    target: S.ref("La malla, también de arcilla o con modificadores: cuenta lo que se ve."),
    faces: S.int("Cuántos cuadros, más o menos. Un personaje de juego, de 3000 a 10000.", { optional: true, min: 12, max: 400000 }),
    size: S.num("O el lado de cada cuadro, en metros del objeto.", { optional: true, min: 1e-6 }),
    sharp: S.num("Los cantos de más grados que esto se conservan, con una línea a cada lado. 180 = ninguno.", { default: 38, min: 1, max: 180 }),
    mirror: S.any("Simétrica: \"x\", \"y\" o \"z\", por el centro del objeto (su origen), o { axis: \"x\", at: 0.1 }. Una cara o un cuerpo, siempre \"x\".", { optional: true }),
    guides: S.any("Caminos por la superficie que las líneas tienen que seguir, en el mundo: [[[x, y, z], …], …]. Para un anillo alrededor del ojo o de la boca, el camino cerrado.", { optional: true }),
    name: S.str("Nombre de la nueva; la original se queda como está.", { optional: true }),
  },
  examples: [{ target: "cabeza", faces: 5000, mirror: "x" }, { target: "estatua", size: 0.02, name: "estatua-limpia" }],
  run(tx, p) {
    // Lo que tiene huesos o gestos se rehace en reposo: la postura no es su forma
    const o = tx.meshObj(p.target), mesh = o.skin || o.morphs ? neutralMesh(o) : evaluatedMesh(o), area = mesh.area(), axes = { x: 0, y: 1, z: 2 } as const
    if (!mesh.nf || !(area > 0)) throw new KultureError("no_effect", `"${o.id}" no tiene superficie.`, { path: "target" })
    if (p.faces !== undefined && p.size !== undefined) throw new KultureError("bad_params", "`faces` y `size` dicen lo mismo de dos maneras: deja una.", { path: "size" })
    let size: number = p.size ?? Math.sqrt(area / (p.faces ?? 4000))
    const expected = area / (size * size)
    if (expected > 400_000) throw new KultureError("too_heavy", `Con cuadros de ${sig(size)} m saldrían unos ${Math.round(expected / 1000)} mil.`, { path: "size", hint: `Sube \`size\` a ${sig(Math.sqrt(area / 200_000))}.` })
    let mirror: { axis: 0 | 1 | 2; at: number } | undefined
    if (p.mirror !== undefined && p.mirror !== false) {
      const w = typeof p.mirror === "string" ? { axis: p.mirror, at: 0 } : p.mirror as { axis?: unknown; at?: unknown }, axis = axes[w?.axis as "x"]
      if (axis === undefined || (w.at !== undefined && typeof w.at !== "number")) throw new KultureError("bad_params", "`mirror` es \"x\", \"y\", \"z\" o { axis, at }.", { path: "mirror", received: p.mirror, example: { mirror: "x" } })
      mirror = { axis, at: Number(w.at ?? 0) }
      const b = mesh.bbox()
      if (!(b.max[axis] - mirror.at > size && mirror.at - b.min[axis] > size)) throw new KultureError("bad_params", `"${o.id}" no llega a los dos lados de ese plano: va de ${sig(b.min[axis])} a ${sig(b.max[axis])} en ${"xyz"[axis]}.`, { path: "mirror", hint: "Se dice con { axis: 'x', at: donde esté su centro }." })
    }
    let guides: Vec3[][] | undefined
    if (p.guides !== undefined) {
      const back = m4.invert(worldMatrix(tx.state, o)), point = (q: unknown): boolean => Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number" && Number.isFinite(x))
      if (!Array.isArray(p.guides) || !p.guides.every((g: unknown) => Array.isArray(g) && g.length > 1 && g.every(point))) throw new KultureError("bad_params", "`guides` es una lista de caminos, cada uno con dos puntos [x, y, z] o más.", { path: "guides", example: { guides: [[[0, -0.1, 1.6], [0.03, -0.1, 1.6]]] } })
      guides = (p.guides as Vec3[][]).map((g) => g.map((q) => m4.point(back, q)))
    }
    const make = (size: number): ReturnType<typeof RetopoOf> => retopoLater().retopo(mesh, { size, sharp: p.sharp, ...(guides ? { guides } : {}), ...(mirror ? { mirror } : {}) })
    let r = make(size)
    // Al cerrar la cuenta se quitan y se ponen filas: si se ha ido mucho de lo pedido, otra vez con el lado corregido
    if (p.faces && r.mesh.nf && Math.abs(r.mesh.nf / p.faces - 1) > 0.15) { const again = make((size *= Math.sqrt(r.mesh.nf / p.faces))); if (again.mesh.nf && Math.abs(again.mesh.nf / p.faces - 1) < Math.abs(r.mesh.nf / p.faces - 1)) r = again }
    if (!r.mesh.nf) throw new KultureError("empty_result", `Con cuadros de ${sig(size)} m no queda nada de "${o.id}": son mayores que ella.`, { path: "size", hint: "Pide más caras." })
    const { gone } = r, id = p.name ? tx.add({ name: p.name, kind: "mesh", mesh: r.mesh, smooth: o.smooth, materials: [...o.materials], t: o.t, r: o.r, s: o.s, parent: o.parent }).id : o.id
    // La nueva hereda lo que llevaba la vieja: cómo estaba desplegada y pintada, sus gestos y sus huesos
    let got: string[] = []
    if (p.name) got = transfer(tx, o.id, id, INHERITED, true)
    else {
      const old = tx.add({ name: `~${o.id} vieja`, mesh, t: o.t, r: o.r, s: o.s, parent: o.parent, materials: [...o.materials], smooth: o.smooth, ...(o.uv ? { uv: o.uv } : {}), ...(o.sheets ? { sheets: o.sheets } : {}), ...(o.marks ? { marks: o.marks } : {}), ...(o.skin ? { skin: o.skin } : {}), ...(o.morphs && !o.modifiers.length ? { morphs: o.morphs } : {}) })
      tx.update(o.id, { modifiers: [], uv: undefined, sheets: undefined, marks: undefined, morphs: undefined, skin: undefined })
      tx.setMesh(o.id, r.mesh)
      got = transfer(tx, old.id, o.id, INHERITED, true)
      tx.remove(old.id)
    }
    if (r.odd) tx.warnings.push(`mesh.retopo: ${r.odd} caras no son cuadros: hay sitios más estrechos que un cuadro. Con más caras salen todas.`)
    tx.focus(id)
    return { id, size: sig(size), verts: r.mesh.nv, faces: r.mesh.nf, quads: `${Math.round((1000 * (r.mesh.nf - r.odd)) / r.mesh.nf) / 10} %`, knots: r.knots, moved: { max: sig(gone.max), mean: sig(gone.mean) }, ...(got.length ? { got } : {}) }
  },
})

// ------------------------------------------------------------------ unir contornos

type End = { rim: Rim; drop?: FaceMask }

const aboutRims = (rims: Rim[]): string => rims.slice(0, 12).map((r) => `${JSON.stringify(rv(r.center))} (${r.loops[0].length} vértices)`).join(", ") + (rims.length > 12 ? "…" : "")
const facesEnd = (o: MeshObj, mask: FaceMask, what: string): End => {
  const rim = bridgeLater().rimOfFaces(o.mesh, mask)
  if (!rim) throw new KultureError("bad_selection", `\`${what}\` abarca una pieza entera de "${o.id}": al quitar esas caras no queda ningún contorno.`, { path: what })
  return { rim, drop: mask }
}

/** Los contornos que describe `from` o `to`: caras (se quitarán), el hueco más cercano a un punto o un borde abierto. */
function ends(o: MeshObj, sel: unknown, what: "from" | "to"): End[] {
  const s = sel as { hole?: unknown; edges?: any }
  if (sel && typeof sel === "object" && "hole" in sel) {
    const at = s.hole as Vec3, holes = bridgeLater().openRims(o.mesh).filter((r) => r.closed)
    if (!Array.isArray(at) || at.length !== 3 || at.some((n) => typeof n !== "number")) throw new KultureError("bad_params", "`hole` es un punto [x, y, z] cerca del centro del hueco, en coordenadas del objeto.", { path: `${what}.hole`, example: { [what]: { hole: [0, 0, 1] } } })
    if (!holes.length) throw new KultureError("bad_selection", `"${o.id}" no tiene ningún hueco abierto.`, { path: what, hint: "Elige caras: se quitan y el puente sale de su contorno." })
    return [{ rim: holes.reduce((a, b) => (v3.dist(b.center, at) < v3.dist(a.center, at) ? b : a)) }]
  }
  if (sel && typeof sel === "object" && "edges" in sel) {
    const rims = bridgeLater().openRims(o.mesh, selecting(o, () => selectEdges(o.mesh, s.edges)))
    if (!rims.length) throw new KultureError("bad_selection", `Las aristas de \`${what}\` no son un borde abierto de "${o.id}".`, { path: what, hint: "Un puente sale de donde falta superficie: elige caras (se quitan) o el borde de un hueco." })
    return rims.map((rim) => ({ rim }))
  }
  return bridgeLater().islands(o.mesh, pick(o, sel as FaceSel, what)).map((mask) => facesEnd(o, mask, what))
}

/** Junta lo que casó con un lado en un solo contorno: las dos caras de un aro partido, el borde de fuera y el de dentro. */
function oneEnd(o: MeshObj, list: End[], what: string): End {
  if (list.length === 1) return list[0]
  if (list.some((e) => !e.rim.closed)) throw new KultureError("bad_selection", `\`${what}\` casa con ${list.length} bordes sueltos y hace falta uno solo.`, { path: what, hint: `Están en ${aboutRims(list.map((e) => e.rim))}. Acótalo con { edges: { where: "…" } }.` })
  if (!list[0].drop) return { rim: bridgeLater().mergeRims(o.mesh, list.map((e) => e.rim)) }
  return facesEnd(o, list[0].drop.map((_, f) => (list.some((e) => e.drop![f]) ? 1 : 0)), what)
}

defineOp({
  name: "mesh.bridge",
  label: "Unir contornos",
  summary:
    "Une dos contornos de la misma malla con caras nuevas. Si eliges caras, se quitan y el puente sale de su contorno: entre dos piezas hace un cuello; entre dos caras del mismo lado, un asa; entre dos caras opuestas de un sólido, un agujero pasante (antes, mesh.inset para dejarles marco). También une dos huecos abiertos o dos bordes sueltos. Si los contornos no se miran, sale en arco, perpendicular a los dos. Pueden tener distinto número de vértices. Para unir dos objetos, júntalos antes con object.join.",
  params: {
    target: S.ref("Objeto de malla."),
    from: S.any('Primer contorno: una selección de caras ("top", { where }…), { hole: [x, y, z] } (el hueco abierto más cercano) o { edges: … } (un borde abierto). Sin `from` ni `to` une los dos únicos huecos; sin `to`, `from` tiene que casar con dos grupos separados.', { optional: true }),
    to: S.any("Segundo contorno, de las mismas formas.", { optional: true }),
    segments: S.int("Tramos a lo largo. Por defecto, 1 si es recto y uno cada 11° si gira.", { optional: true, min: 1, max: 256 }),
    curve: S.num("0 = recto; 1 = arco; más = arco más largo. Por defecto, 0 si los contornos se miran y 1 si no.", { optional: true, min: 0, max: 10 }),
    twist: S.num("Grados que se retuerce de un extremo al otro. Se ajusta para que casen los vértices.", { optional: true, min: -3600, max: 3600 }),
    waist: S.any("Cuánto mide la sección por el camino respecto a la de los extremos: 0.6, más fino en medio; 1.4, más grueso; o una lista repartida de punta a punta, [0.7, 1.2, 0.7].", { optional: true }),
    material: S.mat("Material de las caras nuevas. Por defecto, el del primer contorno.", { optional: true }),
    tag: S.str("Región de las caras nuevas.", { default: "bridge" }),
  },
  examples: [
    { target: "taza", from: { where: "n.x > 0.9 && c.z > 0.07" }, to: { where: "n.x > 0.9 && c.z < 0.03" }, segments: 16, tag: "asa" },
    { target: "bloque", from: "top", to: "bottom", tag: "tunel" },
    { target: "tubos", from: { hole: [0, 0, 1] }, to: { hole: [0, 0, 1.4] }, segments: 4 },
  ],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    let A: End, B: End
    if (p.to === undefined) {
      const all = p.from === undefined ? bridgeLater().openRims(o.mesh).filter((r) => r.closed).map((rim): End => ({ rim })) : ends(o, p.from, "from")
      if (all.length !== 2)
        throw new KultureError("bad_selection", p.from === undefined ? `"${o.id}" tiene ${all.length} huecos abiertos: di cuáles unir con \`from\` y \`to\`.` : `\`from\` casa con ${all.length} ${all.length === 1 ? "contorno" : "contornos"}: sin \`to\` tienen que ser dos.`, {
          path: "to",
          hint: all.length ? `Están en ${aboutRims(all.map((e) => e.rim))}.` : "Elige caras: se quitan y el puente sale de su contorno.",
          example: { op: "mesh.bridge", target: o.id, from: "top", to: "bottom" },
        })
      ;[A, B] = all
    } else {
      if (p.from === undefined) throw new KultureError("bad_params", "Con `to` hace falta `from`.", { path: "from" })
      A = oneEnd(o, ends(o, p.from, "from"), "from")
      B = oneEnd(o, ends(o, p.to, "to"), "to")
    }
    if (A.rim.closed !== B.rim.closed) throw new KultureError("bad_params", "Uno de los contornos está cerrado y el otro es un borde con dos puntas: no se pueden unir.", { path: "to" })
    if (A.rim.loops.length !== B.rim.loops.length) throw new KultureError("bad_params", `\`from\` tiene ${A.rim.loops.length} contornos y \`to\`, ${B.rim.loops.length}: tienen que ser los mismos.`, { path: "to", hint: "Una tapa con agujero tiene dos contornos; una lisa, uno." })
    const mine = new Set(A.rim.loops.flat())
    if (B.rim.loops.some((l) => l.some((v) => mine.has(v)))) throw new KultureError("bad_params", "Los dos contornos se tocan: entre ellos no cabe un puente.", { path: "to", hint: "Encógelos antes con mesh.inset." })
    const drop = A.drop || B.drop ? new Uint8Array(o.mesh.nf).map((_, f) => (A.drop?.[f] || B.drop?.[f] ? 1 : 0)) : null
    const list = p.waist === undefined ? [] : Array.isArray(p.waist) ? p.waist : [p.waist]
    if (p.waist !== undefined && (!list.length || !list.every((x: unknown) => typeof x === "number" && x > 0 && x <= 20))) throw new KultureError("bad_params", "`waist` es un número mayor que 0, o una lista de ellos: 1 es lo que miden los extremos.", { path: "waist", received: p.waist })
    if (p.waist !== undefined && !A.rim.closed) throw new KultureError("bad_params", "`waist` es para un puente entre contornos cerrados, no entre dos bordes sueltos.", { path: "waist" })
    const r = bridgeLater().bridge(o.mesh, A.rim, B.rim, drop, { segments: p.segments, curve: p.curve, twist: p.twist, tag: p.tag, waist: p.waist, slot: p.material === undefined ? undefined : slotFor(tx, o.id, p.material) })
    tx.setMesh(o.id, r.mesh)
    tx.focus(m4.point(worldMatrix(tx.state, o), v3.lerp(A.rim.center, B.rim.center, 0.5)))
    let open = 0, crowded = 0
    for (const f of r.mesh.edges().values()) if (f.length === 1) open++
      else if (f.length > 2) crowded++
    const volume = open ? 0 : r.mesh.volume(), b = r.mesh.bbox()
    if (p.segments === 1 && r.segments === 2) tx.warnings.push(`mesh.bridge: con un solo tramo las paredes nuevas compartirían aristas con las que ya hay; se han puesto 2.`)
    if (crowded) tx.warnings.push(`mesh.bridge: ${crowded} aristas de "${o.id}" tienen más de dos caras: no vale como sólido. Míralo con ask health.`)
    // Un puente puede salir bien cosido y atravesar la pieza por el camino
    const added = r.faces ? tangle().tangleWith(r.mesh, Uint8Array.from({ length: r.mesh.nf }, (_, f) => +(f >= r.mesh.nf - r.faces))).spots : []
    if (added.length) tx.warnings.push(`mesh.bridge: el puente atraviesa la pieza en ${added.length} sitio${added.length > 1 ? "s" : ""} (${added.slice(0, 3).map((x) => JSON.stringify(rv(v3.lerp(x.min, x.max, 0.5)))).join(", ")}, en coordenadas del objeto). ${r.curve ? "Prueba con más `curve` (un arco más abierto) o con contornos más pequeños." : "Con `curve: 1` sale en arco."}`)
    if (r.welded && !r.faces) tx.warnings.push(`mesh.bridge: los dos contornos ya coincidían; se han soldado sus vértices, sin caras nuevas.`)
    return {
      id: o.id, added: r.faces, newRegion: p.tag, sides: [A, B].map((e) => e.rim.loops.reduce((n, l) => n + l.length, 0)), segments: r.segments, length: r3(r.length),
      ...(r.curve ? { curve: r.curve } : {}), ...(p.twist !== undefined ? { twist: Math.round(r.twist * 10) / 10 } : {}),
      ...(r.welded ? { welded: r.welded } : {}), ...(added.length ? { crosses: added.length } : {}), ...(open ? { openEdges: open } : crowded ? { closed: false, nonManifoldEdges: crowded } : { closed: true, volume: sig(volume) }), verts: r.mesh.nv, faces: r.mesh.nf, min: rv(b.min), max: rv(b.max),
    }
  },
})

// ------------------------------------------------------------------ anillos

const SIDES = [["izquierda (−x)", "derecha (+x)"], ["frente (−y)", "fondo (+y)"], ["abajo (−z)", "arriba (+z)"]]
const numbers = (v: unknown, path: string, good: (n: number) => boolean, what: string): number[] | undefined => {
  if (v === undefined) return undefined
  const list = Array.isArray(v) ? v : [v]
  if (!list.length || list.length > 256 || !list.every((n) => typeof n === "number" && good(n)) || new Set(list).size !== list.length) throw new KultureError("bad_params", `\`${path}\` ${what}`, { path, received: v })
  return list
}

defineOp({
  name: "mesh.loopcut",
  label: "Cortar en anillo",
  summary:
    "Añade anillos de aristas siguiendo la malla: di una arista y se parten ella y todas las que tiene enfrente, cuadro a cuadro, hasta cerrar la vuelta. Sirve en formas curvas, donde mesh.slice (un plano) no llega: dar más tramos para doblar o esculpir, ceñir los cantos antes de subdividir (`distance`), marcar franjas (`bands`) o sacar un reborde (`push`). Solo cruza caras de cuatro lados.",
  params: {
    target: S.ref("Objeto de malla."),
    edges: S.edges('Una arista de cada anillo que se quiere cortar (con una basta; si casan todas las del anillo, da igual): { near: [x, y, z] }, { where: "abs(d.z) > 0.9" }, { between: ["front", "right"] }…', { optional: false }),
    at: S.any("Dónde se corta, de 0 a 1 a lo largo de la arista: un número o varios. 0 es el extremo de menor coordenada (abajo, izquierda, frente); en un aro, el de dentro.", { optional: true }),
    cuts: S.int("En vez de `at`: cuántos cortes, repartidos por igual.", { default: 1, min: 1, max: 256 }),
    distance: S.any("En vez de `at`: a cuántos metros del extremo 0; en negativo, del otro extremo. [0.005, -0.005] ciñe los dos cantos.", { optional: true }),
    bands: S.arr(S.str("Región."), "Nombre de cada franja, del extremo 0 al 1: una más que cortes.", { optional: true }),
    round: S.bool("Seguir la curva de la superficie: para dar más lados a algo redondo.", { default: false }),
    push: S.num("Saca los anillos nuevos hacia fuera esos metros (en negativo los hunde): un reborde, una cintura.", { optional: true }),
  },
  examples: [
    { target: "pata", edges: { where: "abs(d.z) > 0.9" }, at: [0.1, 0.9], bands: ["pie", "caña", "capitel"] },
    { target: "caja", edges: { near: [0.5, -0.5, 0] }, distance: [0.01, -0.01] },
    { target: "tubo", edges: { boundaryOf: "top" }, round: true },
  ],
  run(tx, p, given) {
    const o = tx.meshObj(p.target), ways = ["at", "distance", "cuts"].filter((k) => given.has(k))
    if (ways.length > 1) throw new KultureError("bad_params", `Usa solo uno de estos: ${ways.map((k) => `\`${k}\``).join(" o ")}.`, { path: ways[1], hint: "`cuts` reparte cortes por igual; `at` y `distance` ya dicen dónde va cada uno (con una lista, varios)." })
    const metres = numbers(p.distance, "distance", (n) => Number.isFinite(n) && n !== 0, "son metros distintos de 0: un número o una lista.")
    const at = numbers(p.at, "at", (n) => n > 0 && n < 1, "va entre 0 y 1, sin llegar a ellos: un número o una lista.") ?? Array.from({ length: p.cuts }, (_, i) => (i + 1) / (p.cuts + 1))
    const cuts = (metres ?? at).length
    if (p.bands && p.bands.length !== cuts + 1) throw new KultureError("bad_params", `Con ${cuts} ${cuts === 1 ? "corte" : "cortes"} salen ${cuts + 1} franjas y \`bands\` trae ${p.bands.length}.`, { path: "bands" })
    const keys = pickEdges(o, p.edges), r = loopCut(o.mesh, keys, { at, metres, bands: p.bands, round: p.round, push: p.push })
    if (!r.rings.length)
      throw new KultureError("no_effect", `Esas aristas de "${o.id}" no tocan ninguna cara de cuatro lados: no hay anillo que seguir.`, { hint: "Corta con un plano (mesh.slice) o rehaz la malla con cuadros (mesh.remesh)." })
    if (r.mesh.nf > 3_000_000) throw new KultureError("too_heavy", `"${o.id}" pasaría a ${r.mesh.nf} caras.`, { path: "cuts" })
    // Al ras, lo redondo se sigue viendo igual; redondeado o empujado, tiene otra forma
    tx.setMesh(o.id, p.round || p.push ? r.mesh : softened(r.mesh, (f) => ({ mesh: o.mesh, face: r.from[f] }), o.smooth))
    tx.focus(m4.point(worldMatrix(tx.state, o), v3.lerp(r.rings[0].ends[0], r.rings[0].ends[1], 0.5)))
    const b = r.mesh.bbox()
    return {
      id: o.id, cuts, rings: r.rings.length,
      // Con muchos anillos basta con los primeros
      ring: r.rings.slice(0, 6).map((x) => ({ edges: x.edges, closed: x.closed, from: x.axis === null ? "dentro" : SIDES[x.axis][0], to: x.axis === null ? "fuera" : SIDES[x.axis][1], length: sig(x.shortest) })),
      ...(p.bands ? { bands: p.bands } : {}), added: r.faces, verts: r.mesh.nv, faces: r.mesh.nf, min: rv(b.min), max: rv(b.max),
    }
  },
})
