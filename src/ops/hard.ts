// Modelado duro: bisel de aristas, booleanas entre sólidos y limpieza de caras planas.

import { type Vec3, v3, m4, rv, sig, boxValid, emptyBox, boxGrow, boxCenter } from "../math/vec.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { type BevelAsk, bevelPlan, checkBevel } from "../mesh/bevelplan.ts"
import type { CornerSel } from "../mesh/corners.ts"
import { splitMeshes, type BoolPart, type BoolResult } from "../mesh/boolean.ts"
import { mergeFaces, dissolveCollinear, coplanarGroups } from "../mesh/cleanup.ts"
import { countMask } from "../mesh/edit.ts"
import { bendOf } from "../mesh/around.ts"
import { loose } from "../mesh/pieces.ts"
import { PROFILE_HELP, partsFor, profileShape } from "../mesh/profile.ts"
import { type EdgeSel, selectEdges } from "../mesh/select.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, DEFAULT_MATERIAL, evaluatedMesh, neutralMesh, worldMatrix, worldBox } from "../core/doc.ts"
import { absorb, selecting } from "../core/live.ts"
import { meshInfo, pick, pickEdges, pickPoints, putPieces, slotFor, tellEdge } from "./util.ts"
import { lazily } from "../core/lazy.ts"

const bevel = lazily(import.meta.url)<typeof import("../mesh/bevel.ts")>("../mesh/bevel.ts")
const cornersLater = lazily(import.meta.url)<typeof import("../mesh/corners.ts")>("../mesh/corners.ts")
const graft = lazily(import.meta.url)<typeof import("../mesh/graft.ts")>("../mesh/graft.ts")
const fine = lazily(import.meta.url)<typeof import("../mesh/fine.ts")>("../mesh/fine.ts")

const target = S.ref("Objeto de malla.")

/** Centro en el mundo de un conjunto de aristas (para el cursor del visor). */
function edgesFocus(tx: Tx, o: Obj & { mesh: PolyMesh }, keys: Set<number>): void {
  const box = emptyBox()
  for (const k of keys) {
    const [a, b] = o.mesh.edgeFromKey(k)
    boxGrow(box, o.mesh.vert(a))
    boxGrow(box, o.mesh.vert(b))
  }
  if (boxValid(box)) tx.focus(m4.point(worldMatrix(tx.state, o), boxCenter(box)))
}

/** Las esquinas que se piden, o por qué no hay ninguna. */
export function pickCorners(o: Obj & { mesh: PolyMesh }, sel: CornerSel | undefined): Set<number> {
  const list = selecting(o, () => cornersLater().selectCorners(o.mesh, sel))
  if (!list.size) throw new KultureError("empty_selection", `La selección \`corners\` no casa con ninguna esquina de "${o.id}".`, { path: "corners", received: sel, hint: `"${o.id}" tiene ${o.mesh.nv} vértices y ${cornersLater().selectCorners(o.mesh, true).size} esquinas vivas. Las coordenadas son locales: la malla va de ${JSON.stringify(rv(o.mesh.bbox().min))} a ${JSON.stringify(rv(o.mesh.bbox().max))}.` })
  return list
}
function corners(tx: Tx, o: Obj & { mesh: PolyMesh }, p: Record<string, any>): Record<string, unknown> {
  if (p.edges !== undefined) throw new KultureError("bad_params", "O `edges` o `corners`: las dos cosas, en dos órdenes.", { path: "corners" })
  const list = pickCorners(o, p.corners), tag = p.tag === "bevel" ? "corner" : p.tag, r = cornersLater().bevelCorners(o.mesh, list, { width: p.width, segments: p.segments, tag, clamp: p.clamp }), box = emptyBox(), mm = (x: number): number => Math.round(x * 1e5) / 1e5
  if (!r.corners) throw new KultureError("no_effect", `Ninguna de esas ${list.size} esquinas se puede matar: están en geometría no válida.`, { hint: "Arréglala con mesh.repair, y comprueba con ask { what: 'health' }." })
  for (const v of list) boxGrow(box, o.mesh.vert(v))
  tx.setMesh(o.id, r.mesh)
  tx.focus(m4.point(worldMatrix(tx.state, o), boxCenter(box)))
  if (r.clamped) tx.warnings.push(`mesh.bevel en "${o.id}": la anchura pedida (${p.width}) no cabía en algunas esquinas y ahí se estrechó hasta ${mm(r.minWidth)}.`)
  return { id: o.id, corners: r.corners, ...(r.skipped ? { skipped: r.skipped } : {}), width: mm(r.width), ...(r.clamped ? { clamped: true, minWidth: mm(r.minWidth) } : {}), newRegion: tag, ...meshInfo(r.mesh) }
}

/** Lo que llevan igual mesh.bevel y el modificador: cómo es el canto. */
export const bevelParams = {
  radius: S.num("En vez de `width`, el radio del redondeo: lo que retrocede cada cara sale de su ángulo, así que un canto abierto y uno cerrado quedan igual de redondos.", { optional: true, min: 1e-6 }),
  widths: S.any('Aristas con otra anchura: [{ edges: { boundaryOf: "top" }, width: 0.02 }, …]. El ancho puede ser una fórmula con el punto (x, y, z) y el ángulo (angle): "0.005 + 0.02 * z", y entonces cambia a lo largo del canto. Sin `edges`, solo se biselan estas.', { optional: true }),
  profile: S.any(`Cómo es el canto de lado a lado: ${PROFILE_HELP}.`, { optional: true }),
  from: S.faces('Con un perfil que no es igual por los dos lados, las caras por las que empieza (`"top"`). Por defecto, las que miran más hacia arriba.'),
  corner: S.enum(["round", "miter", "cut"], "Donde se juntan tres cantos: round, redondeada; miter, a inglete, con las líneas del perfil hasta el centro (molduras, muebles); cut, cortada.", { optional: true }),
  turn: S.enum(["sharp", "round"], "Donde el canto dobla hacia dentro de una cara (el rincón de una L): en punta o en arco.", { optional: true }),
}

defineOp({
  name: "mesh.bevel",
  label: "Biselar aristas",
  summary:
    "Mata las aristas vivas (o, con `corners`, solo las esquinas): cada arista elegida se convierte en una franja. `segments: 1` da un chaflán recto; 3 o más, un canto redondeado (donde se juntan tres biseles sale una esquina esférica). `width` es lo que retrocede cada cara desde la arista; con `widths`, cada grupo de aristas el suyo, y con `profile`, otra forma (media caña, S, escalones, la que dibujes). Sin `edges` bisela todas las aristas vivas. Por donde se juntan dos superficies curvas (un tubo en otro, un asa) el canto sale parejo aunque las aristas sean irregulares. Las caras nuevas quedan en la región `<tag>`. Donde la anchura no cabe se estrecha solo ahí y se avisa.",
  params: {
    target,
    edges: S.edges("Aristas a biselar (por defecto \"sharp\": las que tienen más de 30° entre sus caras)."),
    corners: S.any('En vez de aristas, esquinas: la punta se corta (segments: 1) o se redondea, y las aristas siguen vivas. true: todas las vivas; "boundary": las de una chapa abierta; { where: "z > 0.4" } (x, y, z del objeto), { near: [x, y, z], radius }, { of: caras }.', { optional: true }),
    width: S.num("Lo que retrocede cada cara desde la arista, en metros.", { optional: true, min: 1e-6 }),
    segments: S.int("Tramos de la franja: 1 = chaflán recto; 3 o más = redondeado. Con `profile`, 6 si no se dice.", { default: 1, min: 1, max: 32 }),
    ...bevelParams,
    tag: S.str("Nombre de región para las caras nuevas.", { default: "bevel" }),
    material: S.mat("Material de las caras nuevas. Por defecto, el de sus vecinas.", { optional: true }),
    clamp: S.bool("Estrechar el bisel donde no quepa (si no, las franjas pueden cruzarse).", { default: true }),
  },
  examples: [
    { target: "placa", width: 0.01, segments: 3 },
    { target: "caja", edges: { boundaryOf: "top" }, width: 0.02 },
    { target: "pieza", edges: { between: ["top", "front"] }, width: 0.05, segments: 4, tag: "canto" },
    { target: "tablero", edges: { boundaryOf: "top" }, width: 0.02, segments: 8, profile: "ogee" },
    { target: "taza", edges: { boundaryOf: "asa.side" }, radius: 0.004, segments: 4 },
    { target: "caja", segments: 3, widths: [{ edges: { where: "d.z > 0.9" }, width: 0.03 }, { edges: { boundaryOf: "top" }, width: 0.005 }], corner: "miter" },
    { target: "chapa", corners: true, width: 0.03, segments: 6 },
  ],
  run(tx, p, given) {
    const o = tx.meshObj(p.target)
    if (p.corners !== undefined && p.corners !== false) {
      const alien = Object.keys(bevelParams).concat("material").find((k) => given.has(k))
      if (alien) throw new KultureError("bad_params", `\`${alien}\` es de las aristas, no de \`corners\`.`, { path: alien })
      if (p.width === undefined) throw new KultureError("bad_params", "Con `corners` hace falta `width`: a cuánto de la punta se corta cada arista.", { path: "width" })
      return corners(tx, o, p)
    }
    checkBevel(p)
    if (!given.has("segments")) p.segments = partsFor(p.profile, 1)
    if (p.corner === "miter" && !profileShape(p.profile, p.segments).even) throw new KultureError("bad_params", "A inglete, el perfil tiene que ser igual por los dos lados: donde se juntan tres cantos, uno lo recorrería al revés.", { path: "corner", hint: 'Usa corner: "round", o un perfil simétrico: "round", "cove", "steps", "bead".' })
    const slot = p.material === undefined ? undefined : slotFor(tx, o.id, p.material)
    const picked = p.edges === undefined && p.widths?.length ? null : pickEdges(o, p.edges), { keys, opts } = selecting(o, () => bevelPlan(o.mesh, picked, p as BevelAsk))
    const r = bevel().bevelEdges(o.mesh, keys, { ...opts, segments: p.segments, tag: p.tag, clamp: p.clamp, slot, smooth: o.smooth })
    if (!r.edges)
      throw new KultureError("no_effect", r.skipped ? `Ninguna de las ${keys.size} aristas elegidas se puede biselar: están en un borde abierto o en geometría no válida.` : `En "${o.id}" no cabe ningún bisel en esas aristas.`, {
        hint: r.skipped ? "Cierra la malla con mesh.fill o arréglala con mesh.repair, y comprueba con ask { what: 'health' }." : "Las aristas vecinas son demasiado cortas.",
      })
    tx.setMesh(o.id, r.mesh)
    edgesFocus(tx, o, keys)
    const mm = (x: number): number => Math.round(x * 1e5) / 1e5
    tellEdge(tx, "mesh.bevel: ", o.id, r.mesh, p.tag, `${p.clamp ? "Prueba con menos `width`" : "Con clamp: true se estrecha donde no cabe"}${p.profile === undefined ? "" : ', con el perfil redondo o con corner: "miter"'}.`)
    if (r.clamped) tx.warnings.push(`mesh.bevel en "${o.id}": la anchura pedida (${mm(opts.width)}) no cabía junto a algunas aristas cortas y ahí se estrechó hasta ${mm(r.minWidth)}.`)
    return {
      id: o.id,
      edges: r.edges,
      ...(r.skipped ? { skipped: r.skipped } : {}),
      width: mm(r.width),
      ...(r.clamped ? { clamped: true, minWidth: mm(r.minWidth) } : {}),
      newRegion: p.tag,
      ...meshInfo(r.mesh),
    }
  },
})

/** Lo que conviene contar de unas piezas que no venían cerradas o venían del revés. */
function tellParts(tx: Tx, r: Pick<BoolResult, "open" | "turned">, names: readonly string[]): void {
  for (const { part, edges, as } of r.open) if (part || as === "solid") tx.warnings.push(`mesh.boolean: "${names[part]}" estaba abierta (${edges} aristas) y se ha tapado para operar${part ? "." : "; las tapas no quedan en el resultado."}`)
  if (r.turned.length) tx.warnings.push(`mesh.boolean: ${r.turned.map((i) => `"${names[i]}"`).join(", ")} tenía las caras hacia dentro: se le ha dado la vuelta para operar.`)
}

defineOp({
  name: "mesh.boolean",
  label: "Booleana",
  summary:
    "Combina sólidos. difference: quita del objetivo lo que ocupan las herramientas (taladros, ranuras, vaciados). union: los funde en un solo sólido sin caras interiores. intersect: deja solo lo que tienen en común. split: lo parte en dos, lo de fuera y lo de dentro (el tapón de un taladro, una tapa), o en los trozos que separe una lámina que lo atraviese. El resultado sustituye a la malla del objetivo y sale cerrado. Cien herramientas de una vez tardan lo que una docena: pásalas juntas en `tool`. Trabaja con lo que se ve: si el objetivo tiene modificadores, se aplican antes. Las caras que vienen de una herramienta quedan en regiones `<id de la herramienta>.<su región>` (o `<tag>.…`), así se pueden biselar o pintar después. Las herramientas se borran salvo `keepTool`. Si el objetivo es una lámina abierta (una tela, un terreno, un cuenco sin grosor), se recorta y sigue siendo una lámina. Para poder mover el corte después, usa modifier.add { type: \"boolean\" }.",
  params: {
    target: S.ref("Objeto que se queda con el resultado."),
    tool: S.refs("Objeto u objetos con los que se opera."),
    mode: S.enum(["difference", "union", "intersect", "split"], "Qué hacer con las herramientas."),
    keepTool: S.bool("Conservar las herramientas en la escena.", { default: false }),
    tag: S.str("Prefijo de región para las caras que vienen de las herramientas (por defecto, el id de cada una).", { optional: true }),
    material: S.mat("Material de las caras del corte. Por defecto, al cortar, el del objetivo; al unir, cada pieza conserva el suyo.", { optional: true }),
    open: S.enum(["sheet", "solid"], "Qué es el objetivo si tiene bordes abiertos: sheet, una lámina que se recorta; solid, un sólido al que le falta la tapa (el corte deja paredes por dentro, y la boca sigue abierta). Al unir, siempre un sólido.", { default: "sheet" }),
    name: S.str("split: nombre de los trozos que se separan.", { optional: true }),
  },
  examples: [
    { target: "placa", tool: "taladro", mode: "difference" },
    { target: "mango", tool: ["pomo", "guarda"], mode: "union" },
    { target: "calabaza", tool: "cono", mode: "split", name: "tapa" },
  ],
  run(tx, p, given) {
    const o = tx.meshObj(p.target)
    const tools = (p.tool as string[]).map((id) => tx.meshObj(id))
    if (tools.some((t) => t.id === o.id)) throw new KultureError("bad_params", `"${o.id}" no puede ser objetivo y herramienta a la vez.`, { path: "tool" })
    if (p.name !== undefined && p.mode !== "split") throw new KultureError("bad_params", "`name` es de mode: \"split\", que saca trozos nuevos.", { path: "name", hint: "El resultado se queda en el objetivo, con su nombre." })
    const base = o.modifiers.length ? neutralMesh(o) : o.mesh, torn = base.edges().tally.open > 0
    if (given.has("open") && !torn) throw new KultureError("bad_params", `"${o.id}" no tiene bordes abiertos: \`open\` no hace nada.`, { path: "open" })
    const inv = m4.invert(worldMatrix(tx.state, o)), cuts = p.mode === "difference" || p.mode === "split"
    // Materiales: al cortar, las paredes nuevas toman el material base del objetivo; al unir o cruzar, cada pieza conserva los suyos
    const anyOwn = !cuts && !p.material && tools.some((t) => t.materials.length), wall = p.material === undefined ? 0 : slotFor(tx, o.id, p.material)
    const own = tx.obj(o.id).materials, materials: string[] = anyOwn && !own.length ? [DEFAULT_MATERIAL.id] : [...own]
    const parts: BoolPart[] = [{ name: o.id, mesh: base, smooth: o.smooth }]
    for (const t of tools) {
      const prefix = p.tag ?? t.id
      let material = (_slot: number): number => wall
      if (anyOwn && t.materials.length) {
        const offset = materials.length
        materials.push(...t.materials)
        material = (slot) => offset + Math.min(slot, t.materials.length - 1)
      }
      parts.push({ name: t.id, mesh: evaluatedMesh(t), matrix: m4.mul(inv, worldMatrix(tx.state, t)), region: (name) => (name ? `${prefix}.${name}` : prefix), material, smooth: t.smooth })
    }
    const names = tools.map((t) => `"${t.id}"`).join(", "), applied = o.modifiers.map((mod) => mod.type), grown = Math.abs(m4.det3(worldMatrix(tx.state, o)))
    const miss = (): KultureError => {
      const bo = worldBox(tx.state, o), bt = worldBox(tx.state, tools[0])
      const gap: Vec3 = [0, 1, 2].map((a) => Math.max(0, bt.min[a] - bo.max[a], bo.min[a] - bt.max[a])) as Vec3
      return new KultureError("no_effect", `${names} no toca${tools.length > 1 ? "n" : ""} a "${o.id}": no hay nada que cortar.`, {
        hint: v3.len(gap) > 0 ? `Entre "${tools[0].id}" y "${o.id}" hay una separación de ${JSON.stringify(rv(gap))} m por eje. Colócalo con object.place o object.transform.` : "Sus cajas se solapan pero los sólidos no llegan a tocarse: compruébalo con look.",
      })
    }
    if (p.mode === "split") {
      const pieces = splitMeshes(parts, p.open)
      if (pieces.length < 2) {
        const sheet = tools.some((t) => evaluatedMesh(t).edges().tally.open)
        if (!sheet) throw pieces.length && pieces[0].nf === base.nf ? miss() : new KultureError("no_effect", `${names} cubre${tools.length > 1 ? "n" : ""} a "${o.id}" entero: no hay nada que separar.`)
        throw new KultureError("no_effect", `${names} no parte "${o.id}": una lámina tiene que atravesarlo de lado a lado.`, { hint: "Hazla más grande con object.transform { scale }, o dale grosor y usa mode: \"difference\" para una ranura." })
      }
      tx.update(o.id, { mesh: pieces[0], modifiers: [], materials })
      const made = putPieces(tx, o.id, pieces.slice(1), p.name ?? `${o.id}.corte`)
      const removed = p.keepTool ? [] : absorb(tx, tools.map((t) => t.id), o.id)
      tx.focus(made[0])
      const amount = (m: PolyMesh): number => sig(torn ? m.area() * grown ** (2 / 3) : m.volume() * grown)
      return { id: o.id, mode: p.mode, pieces: [o.id, ...made], [torn ? "areas" : "volumes"]: pieces.map(amount), ...meshInfo(pieces[0]), ...(applied.length ? { appliedModifiers: applied } : {}), ...(removed.length ? { removed } : {}) }
    }
    const r = graft().combine(p.mode, parts, p.open), before = r.volumes[0], sheet = r.open.some((x) => !x.part && x.as === "sheet")
    if (!r.mesh.nf)
      throw new KultureError("empty_result", p.mode === "intersect" ? `"${o.id}" y ${names} no tienen nada en común: la intersección queda vacía.` : `La operación deja "${o.id}" vacío: las herramientas lo cubren entero.`, {
        hint: "Mira dónde está cada uno con ask { what: 'measure' } o look antes de repetirla.",
      })
    const idle = tools.filter((_, i) => r.facesFrom[i + 1] === 0)
    if (p.mode === "difference" && idle.length === tools.length) throw miss()
    if (idle.length && p.mode === "difference") tx.warnings.push(`mesh.boolean: ${idle.map((t) => `"${t.id}"`).join(", ")} no tocaba a "${o.id}" y no ha cortado nada.`)
    if (p.mode === "union") {
      if (idle.length) tx.warnings.push(`mesh.boolean: ${idle.map((t) => `"${t.id}"`).join(", ")} quedaba dentro del resultado y no aporta ninguna cara.`)
      const sum = r.volumes.reduce((a, v) => a + v, 0)
      if (before > 0 && !r.open.length && Math.abs(r.volume - sum) <= sum * 1e-9 && loose(r.mesh).count > 1) tx.warnings.push(`mesh.boolean: los sólidos no se solapan; han quedado como piezas sueltas dentro de "${o.id}".`)
    }
    tellParts(tx, r, [o.id, ...tools.map((t) => t.id)])
    const n = tx.update(o.id, { mesh: r.mesh, modifiers: [], materials })
    const center = boxCenter(worldBox(tx.state, tools[0]))
    const removed = p.keepTool ? [] : absorb(tx, tools.map((t) => t.id), o.id)
    tx.focus(center)
    const prefixes = new Set(tools.map((t) => p.tag ?? t.id))
    const toolRegions = Object.keys(r.mesh.regionCounts()).filter((name) => [...prefixes].some((pre) => name === pre || name.startsWith(`${pre}.`)))
    return {
      id: n.id,
      mode: p.mode,
      ...meshInfo(r.mesh),
      ...(sheet ? { sheet: true, area: { before: sig(base.area() * grown ** (2 / 3)), after: sig(r.mesh.area() * grown ** (2 / 3)) } } : { volume: { before: sig(before * grown), after: sig(r.volume * grown) } }),
      ...(toolRegions.length ? { toolRegions: toolRegions.slice(0, 24) } : {}),
      ...(applied.length ? { appliedModifiers: applied } : {}),
      ...(removed.length ? { removed } : {}),
    }
  },
})

defineOp({
  name: "mesh.dissolve",
  label: "Limpiar caras planas",
  summary:
    "Funde en una sola las caras vecinas que están en el mismo plano (y comparten región y material) y quita los vértices que sobran en mitad de las aristas rectas. Deja la malla con menos caras y la misma forma: útil tras triangular, cortar o importar. Nunca crea caras con agujeros. Con `edges` o `points` quita justo esas aristas o esos puntos, estén en un plano o no, y no deja hueco: deshacer un anillo es { edges: { loop: { near: [x, y, z] } } }.",
  params: {
    target,
    faces: S.faces("Caras a limpiar (por defecto, todas)."),
    edges: S.edges("Aristas que se quitan: las dos caras de cada una pasan a ser una."),
    points: S.points("Puntos que se quitan: las caras que los rodean pasan a ser una."),
    angle: S.num("Tolerancia en grados para considerar dos caras en el mismo plano.", { default: 1, min: 0, max: 30 }),
  },
  examples: [{ target: "pieza" }, { target: "caja", edges: { loop: { near: [0.5, 0, 0.2] } } }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target)
    if (p.edges !== undefined || p.points !== undefined) {
      const alien = ["faces", "angle"].find((k) => given.has(k))
      if (alien) throw new KultureError("bad_params", `\`${alien}\` es para limpiar lo plano: no va con \`edges\` ni con \`points\`.`, { path: alien })
      const edges = p.edges === undefined ? undefined : pickEdges(o, p.edges), points = p.points === undefined ? undefined : pickPoints(o, p.points), r = fine().dissolve(o.mesh, { edges, points })
      if (!r.removed) throw new KultureError("no_effect", "No se puede quitar ninguna de esas: son de un borde abierto, o al fundir sus caras quedaría una con agujero.")
      // Lo que doblaban las caras que ahora son una: con eso la forma ya no es la misma
      let bend = 0
      const gone = new Set(edges ?? []), all = o.mesh.edges()
      if (points) for (const [e, f] of all) if (f.length === 2 && o.mesh.edgeFromKey(e).some((v) => points.has(v))) gone.add(e)
      for (const e of gone) { const f = all.get(e)!; if (f.length === 2) bend = Math.max(bend, bendOf(o.mesh, f)) }
      if (bend > 30) tx.warnings.push(`mesh.dissolve: las caras que se han unido doblaban hasta ${Math.round(bend)}°: ahí la forma de "${o.id}" cambia, y queda una cara alabeada.`)
      tx.setMesh(o.id, r.mesh)
      tx.focus(o.id)
      return { id: o.id, removedEdges: r.removed, ...(bend > 1 ? { bend: Math.round(bend * 10) / 10 } : {}), ...meshInfo(r.mesh) }
    }
    const mask = pick(o, p.faces)
    const merged = mergeFaces(o.mesh, coplanarGroups(o.mesh, mask, p.angle))
    const clean = dissolveCollinear(merged.mesh, Math.max(p.angle, 0.01))
    if (!merged.merged && !clean.removed) throw new KultureError("no_effect", `"${o.id}" ya está limpia: no hay caras vecinas en el mismo plano ni vértices sobrantes.`, { hint: countMask(mask) < o.mesh.nf ? "Prueba sin `faces` o sube `angle`." : "Sube `angle` si las caras están casi en el mismo plano." })
    tx.setMesh(o.id, clean.mesh)
    tx.focus(o.id)
    return { id: o.id, mergedFaces: merged.merged, removedVerts: clean.removed, ...meshInfo(clean.mesh) }
  },
})
