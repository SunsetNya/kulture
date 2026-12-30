// Operaciones sobre objetos enteros: mover, colocar, alinear, duplicar, borrar, agrupar, unir.

import { soundsAfter } from "../core/sound.ts"
import { titlesAfter } from "../core/title.ts"
import { layersAfter } from "../core/layers.ts"
import { type Vec3, type Mat4, type Box, v3, m4, rv, boxSize, boxCenter, boxValid, aimEuler } from "../math/vec.ts"
import { type PolyMesh, mergeMeshes } from "../mesh/mesh.ts"
import { transferUV } from "../mesh/uv.ts"
import { carrySheets, joinSheets } from "../mesh/sheets.ts"
import { bakeCurve } from "../mesh/curve.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { idRanges } from "../core/families.ts"
import { S, validate } from "../core/schema.ts"
import { morphBetween, turnMorphs } from "../core/morph.ts"
import { type Obj, type Source, type State, children, isShown, worldBox, worldMatrix, sceneBox, evaluatedMesh, hasMorphs, neutralMesh, uvOf, nextRev, descendants, texFrameAfterBake, bakedInto, markOf } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { SEERS, describeSeers, readVisibleTo } from "../core/seers.ts"
import { placementParams, placementDelta } from "./util.ts"
import { absorb, liveTools, remapLinks } from "../core/live.ts"
import { hang, into, keepingKids, moveWith, reparent, spotsWith } from "../core/tree.ts"
import { remapComponent } from "../core/component.ts"
import { isMoving, rehung, remapMotion } from "../core/motion.ts"
import { marksAfter } from "../core/marks.ts"
import { putMotion } from "./animate.ts"
import { isPromised } from "../side/ahead.ts"

const AXIS_INDEX: Record<string, number> = { x: 0, y: 1, z: 2 }

/** Caja de un objeto en el mundo; si no tiene geometría (vacío, luz, cámara), una caja sin tamaño en su posición. */
function boxOrPoint(state: State, o: Obj): Box {
  const b = worldBox(state, o)
  if (boxValid(b)) return b
  const p = m4.point(worldMatrix(state, o), [0, 0, 0])
  return { min: [...p] as Vec3, max: [...p] as Vec3 }
}

/** ¿Cuelga de alguno de estos? */
function descendsFrom(tx: Tx, o: Obj, ids: ReadonlySet<string>): boolean {
  for (let p = o.parent, n = 0; p && n < 256; p = tx.objects.get(p)?.parent ?? null, n++) if (ids.has(p)) return true
  return false
}

defineOp({
  name: "object.transform",
  label: "Transformar objeto",
  summary: "Mueve, gira o escala objetos. `move`, `rotate` y `scale` son cambios relativos; `set` fija valores absolutos. Los hijos acompañan al padre.",
  params: {
    target: S.refs("Objeto u objetos."),
    move: S.vec3("Desplazamiento [x, y, z].", { optional: true }),
    rotate: S.vec3("Giro que se suma, en grados [x, y, z].", { optional: true }),
    scale: S.vec3("Factor de escala (un número o [x, y, z]).", { optional: true }),
    set: S.obj(
      {
        position: S.vec3("Posición absoluta.", { optional: true }),
        rotation: S.vec3("Rotación absoluta en grados.", { optional: true }),
        scale: S.vec3("Escala absoluta.", { optional: true }),
      },
      "Valores absolutos en vez de relativos.",
      { optional: true },
    ),
  },
  examples: [{ target: "brazo.l", move: [0, 0, 0.1], rotate: [0, 15, 0] }, { target: "casco", set: { rotation: [0, 0, 45] } }],
  run(tx, p) {
    if (!p.move && !p.rotate && !p.scale && !p.set)
      throw new KultureError("bad_params", "Indica al menos uno de: move, rotate, scale o set.", { example: { op: "object.transform", target: p.target[0], move: [0, 0, 0.1] } })
    const out = [], all = new Set((p.target as string[]).map((id) => tx.obj(id).id)), carried: string[] = []
    for (const id of p.target as string[]) {
      const o = tx.obj(id)
      // Lo que cuelga de otro de la lista ya va con él: moverlo además lo movería dos veces
      if (!p.set && descendsFrom(tx, o, all)) {
        carried.push(o.id)
        continue
      }
      let t = p.set?.position ?? o.t, r = p.set?.rotation ?? o.r, s = p.set?.scale ?? o.s
      if (p.move) t = v3.add(t, p.move)
      if (p.rotate) r = v3.add(r, p.rotate)
      if (p.scale) s = v3.mul(s, p.scale)
      const n = tx.update(o.id, { t, r, s })
      out.push({ id: n.id, position: rv(n.t), rotation: rv(n.r), scale: rv(n.s) })
    }
    if (carried.length) tx.warnings.push(`${idRanges(carried).map((id) => `"${id}"`).join(", ")} ${carried.length > 1 ? "cuelgan" : "cuelga"} de otro objeto de la lista y ya ${carried.length > 1 ? "van" : "va"} con él: no se ${carried.length > 1 ? "han" : "ha"} movido dos veces.`)
    tx.focus(out[out.length - 1].id)
    return { objects: out }
  },
})

defineOp({
  name: "object.place",
  label: "Colocar objeto",
  summary: "Coloca un objeto por relación en vez de por coordenadas: pegado a un lado de otro (`on`) o llevando uno de sus puntos (`anchor`) a un punto del mundo (`at`).",
  params: { target: S.ref("Objeto que se coloca."), ...placementParams },
  examples: [{ target: "cabeza", on: { object: "torso", side: "top", gap: 0.02 } }, { target: "mesa", at: [0, 0, 0], anchor: "bottom" }],
  run(tx, p) {
    const o = tx.obj(p.target)
    const box = worldBox(tx.state, o)
    if (!boxValid(box)) throw new KultureError("bad_params", `"${o.id}" no tiene geometría: muévelo con object.transform.`)
    const delta = placementDelta(tx, box, p)
    if (!delta) throw new KultureError("bad_params", "Indica `on` o `at` (con `anchor` opcional).", { example: { op: "object.place", target: o.id, on: { object: "otro", side: "top" } } })
    const local = o.parent ? m4.dir(m4.invert(worldMatrix(tx.state, tx.obj(o.parent))), delta) : delta
    const n = tx.update(o.id, { t: v3.add(o.t, local) })
    tx.focus(n.id)
    const nb = worldBox(tx.state, n)
    return { id: n.id, moved: rv(delta), center: rv(boxCenter(nb)), min: rv(nb.min), max: rv(nb.max) }
  },
})

defineOp({
  name: "object.align",
  label: "Alinear objetos",
  summary: "Alinea objetos con otro (o con el origen) en los ejes indicados: por el mínimo, el centro o el máximo de sus cajas.",
  params: {
    target: S.refs("Objetos que se mueven."),
    to: S.ref("Objeto de referencia (sin él, el origen del mundo).", { optional: true }),
    axes: S.str('Ejes: "x", "xy", "z"...', { default: "xyz" }),
    mode: S.enum(["min", "center", "max"], "Qué parte de las cajas se alinea.", { default: "center" }),
  },
  examples: [{ target: ["ojo.l", "ojo.r"], to: "cabeza", axes: "z", mode: "center" }],
  run(tx, p) {
    const axes = [...new Set((p.axes as string).toLowerCase().split(""))]
    if (!axes.length || axes.some((a) => !(a in AXIS_INDEX))) throw new KultureError("bad_params", `\`axes\` solo admite las letras x, y, z (llegó "${p.axes}").`, { path: "axes" })
    const ref = p.to ? boxOrPoint(tx.state, tx.obj(p.to)) : { min: [0, 0, 0] as Vec3, max: [0, 0, 0] as Vec3 }
    const point = (b: { min: Vec3; max: Vec3 }) => (p.mode === "min" ? b.min : p.mode === "max" ? b.max : boxCenter(b))
    const goal = point(ref)
    const out = []
    for (const id of p.target as string[]) {
      const o = tx.obj(id)
      const mine = point(boxOrPoint(tx.state, o))
      const delta: Vec3 = [0, 0, 0]
      for (const a of axes) delta[AXIS_INDEX[a]] = goal[AXIS_INDEX[a]] - mine[AXIS_INDEX[a]]
      const local = o.parent ? m4.dir(m4.invert(worldMatrix(tx.state, tx.obj(o.parent))), delta) : delta
      const n = tx.update(o.id, { t: v3.add(o.t, local) })
      out.push({ id: n.id, moved: rv(delta) })
    }
    tx.focus(out[0].id)
    return { objects: out }
  },
})

defineOp({
  name: "object.duplicate",
  label: "Duplicar objeto",
  summary: "Copia un objeto (con sus hijos), movido, girado o escalado. Con `count`, varias copias que acumulan ese cambio: una fila, una escalera o, con `around`, un corro (sillas alrededor de una mesa). `mirror` crea la copia reflejada al otro lado del mundo en ese eje: la forma rápida de sacar el brazo o la pierna contraria.",
  params: {
    target: S.ref("Objeto a copiar."),
    name: S.str("Nombre de la copia (con varias: nombre, nombre.2…).", { optional: true }),
    move: S.vec3("Desplazamiento de cada copia respecto a la anterior.", { optional: true }),
    rotate: S.vec3("Giro que se suma, en grados. Sobre su origen, o alrededor de `around`.", { optional: true }),
    scale: S.vec3("Factor de tamaño (un número o [x, y, z]).", { optional: true }),
    around: S.any("Punto [x, y, z] u objeto (su centro) alrededor del que gira.", { optional: true, names: "object" }),
    count: S.int("Cuántas copias, sin contar el original.", { default: 1, min: 1, max: 500 }),
    mirror: S.axis('Refleja la copia respecto al plano del mundo de ese eje ("x": izquierda/derecha).', { optional: true }),
  },
  examples: [{ target: "brazo.l", name: "brazo.r", mirror: "x" }, { target: "silla", count: 5, rotate: [0, 0, 60], around: "mesa" }, { target: "peldano", count: 11, move: [0, 0.28, 0.18] }],
  tree: true,
  run(tx, p) {
    if (p.around !== undefined && !p.rotate) throw new KultureError("bad_params", "`around` necesita `rotate`: cuánto gira cada copia alrededor de ese punto.", { path: "around", example: { rotate: [0, 0, 60], around: p.around } })
    const center: Vec3 | null = p.around === undefined ? null : typeof p.around === "string" ? boxCenter(boxOrPoint(tx.state, tx.obj(p.around))) : (validate({ around: p.around }, { around: S.vec3("Punto u objeto alrededor del que gira.") }).around as Vec3)
    const first = tx.obj(p.target), made: string[] = []
    let out = duplicateOnce(tx, first, p, center)
    made.push(out.id)
    for (let i = 1; i < p.count; i++) {
      out = duplicateOnce(tx, tx.obj(out.id), { ...p, name: p.name ?? copyName(first.name) }, center)
      made.push(out.id)
    }
    const box = sceneBox(tx.state, p.count > 1 ? made : [out.id])
    return { id: made[0], ...(p.count > 1 ? { ids: made } : { copies: out.copies }), center: rv(boxCenter(box)), size: rv(boxSize(box)) }
  },
})

/** Lo mismo, hecho por la curva que ahora se llama así. */
const onCurve = (s: Source, id: string): Source => ({ ...s, params: { ...s.params, path: { curve: id } }, guide: { ...s.guide!, id } })

/**
 * Copia un objeto con todo lo que cuelga de él, en el mismo sitio. Devuelve qué copia es de quién; la primera es la raíz.
 * La copia se ve aunque el objeto estuviera oculto (un modelo guardado para copiarlo); sus piezas ocultas siguen ocultas.
 */
export function copyTree(tx: TxT, src: Obj, parent: string | null, name: (o: Obj) => string): Map<string, string> {
  const map = new Map<string, string>(), all = [src, ...descendants(tx.state, src.id)], tools = new Set([...liveTools(tx.objects).values()].flat())
  // En los proyectos de antes, un modelo guardado tenía ocultas sus piezas una a una
  const stored = !src.visible && all.every((o) => !o.visible)
  for (const o of all) {
    const c = tx.add({ name: name(o), kind: o.kind, visibleTo: o.visibleTo, role: o.role, mesh: o.mesh, clay: o.clay, light: o.light, camera: o.camera, volume: o.volume, force: o.force, curve: o.curve, source: o.source, component: o.component, rig: o.rig, skin: o.skin, texFrame: o.texFrame, pattern: o.pattern, uv: o.uv, sheets: o.sheets, marks: o.marks, morphs: o.morphs, motion: o.motion, t: [...o.t], r: [...o.r], s: [...o.s], parent: o === src ? parent : map.get(o.parent!)!, materials: [...o.materials], smooth: o.smooth, tags: [...o.tags] })
    const visible = o === src || o.visible || (stored && !tools.has(o.id))
    // La lista de modificadores es la misma, no otra igual: así las copias comparten también la malla evaluada
    if (o.modifiers.length || !visible) tx.update(c.id, { modifiers: o.modifiers, visible })
    map.set(o.id, c.id)
  }
  // Las copias de mallas vinculadas siguen a la copia de su esqueleto, y sus modificadores a la de su herramienta o su curva, si también se copió
  for (const id of map.values()) {
    const c = tx.obj(id), modifiers = remapLinks(c.modifiers, map)
    // La copia de una fuerza empuja a las copias de lo suyo, si van con ella
    if (c.force?.on?.some((x) => map.has(x))) tx.update(id, { force: { ...c.force, on: c.force.on.map((x) => map.get(x) ?? x) } })
    if (c.component) tx.update(id, { component: remapComponent(c.component, map) })
    if (c.source?.guide && map.has(c.source.guide.id)) tx.update(id, { source: onCurve(c.source, map.get(c.source.guide.id)!) })
    if (c.skin && map.has(c.skin.rig)) tx.update(id, { skin: { ...c.skin, rig: map.get(c.skin.rig)! } })
    if (modifiers !== c.modifiers) tx.update(id, { modifiers })
    // Los gestos de una animación, a la copia de la cara
    const rig = c.rig && retarget(c.rig, (mesh) => map.get(mesh) ?? mesh)
    if (rig !== c.rig) tx.update(id, { rig })
    // Y lo que nombra a otro (enfocar la taza, seguir al gato), a la copia de ese otro
    const motion = c.motion && remapMotion(c.motion, (x) => map.get(x) ?? x)
    if (motion !== c.motion) tx.update(id, { motion })
  }
  return map
}

/** El espacio en el que está escrito el sitio de un objeto: el de su padre. */
const frameOf = (world: Mat4, o: Obj): Mat4 => m4.mul(world, m4.invert(m4.compose(o.t, o.r, o.s)))
/** Una matriz sin su desplazamiento. */
const turnOf = (m: Mat4): Mat4 => [...m.slice(0, 12), 0, 0, 0, 1]

const copyName = (name: string): string => (name.endsWith(".copia") ? name : `${name}.copia`)

/** Una copia movida, girada, escalada o reflejada. */
function duplicateOnce(tx: TxT, src: Obj, p: Record<string, any>, center: Vec3 | null): { id: string; copies: string[] } {
  const map = copyTree(tx, src, src.parent, (o) => (o === src && p.name ? p.name : copyName(o.name)))
  // Todo se hace en el mundo: se suelta del padre y al final vuelve a colgar de él
  if (src.parent) reparent(tx, map.get(src.id)!, null)
  let root = tx.obj(map.get(src.id)!)
  if (p.mirror !== undefined) {
    // Refleja el objeto entero respecto al plano del mundo: se hornea la transformación en la malla
    const axis = p.mirror as number
    const s: Vec3 = [1, 1, 1]
    s[axis] = -1
    const reflect = m4.scaling(s)
    // Las matrices se toman antes de tocar nada: reflejar un padre cambiaría la de sus hijos
    const worlds = new Map([...map.values()].map((id) => [id, worldMatrix(tx.state, tx.obj(id))])), loose = [...map.values()].filter((id) => tx.obj(id).component)
    // Una receta no sabe hacerse del revés
    for (const id of loose) tx.update(id, { component: undefined })
    if (loose.length) tx.warnings.push(`${loose.map((id) => `"${id}"`).join(", ")}: una copia reflejada ya no se rehace con su guion, se queda como un grupo normal.`)
    for (const id of map.values()) {
      const o = tx.obj(id)
      const world = worlds.get(id)!
      if (!o.mesh) {
        // Vacíos, luces y cámaras: se refleja su posición y, si apuntan a algo, el punto al que apuntan
        const t = m4.point(reflect, m4.point(world, [0, 0, 0]))
        const aim = o.light?.aim ?? o.camera?.aim ?? null
        const aim2 = aim ? m4.point(reflect, aim) : null
        tx.update(id, {
          t, parent: null,
          // Una cámara o una luz sigue siendo zurda o diestra: su eje X va al otro lado
          ...(o.motion ? { motion: moveWith(tx, o, m4.mul(reflect, frameOf(world, o)), o.kind === "empty" ? turnOf(m4.mul(reflect, world)) : m4.scaling([-1, 1, 1]), reflect) } : {}),
          ...(o.kind === "empty" ? { r: [0, 0, 0] as Vec3, s: [1, 1, 1] as Vec3 } : {}),
          ...(aim2 ? { r: aimEuler(t, aim2) } : {}),
          ...(o.light ? { light: { ...o.light, aim: aim2 } } : {}),
          ...(o.camera ? { camera: { ...o.camera, aim: aim2 } } : {}),
          // Una curva lleva el espejo en sus puntos, como una malla en los suyos
          ...(o.curve ? { curve: bakeCurve(o.curve, m4.mul(m4.translation(v3.neg(t)), m4.mul(reflect, world))), r: [0, 0, 0] as Vec3, s: [1, 1, 1] as Vec3 } : {}),
        })
        continue
      }
      // Su eje va al otro lado, como todo lo demás: en la malla entran el giro, la escala y el espejo, pero no el sitio. Así se
      // puede girar por la bisagra, y las copias de piezas iguales siguen siendo iguales
      const baked = m4.mul(reflect, world), t: Vec3 = [baked[12], baked[13], baked[14]]
      baked[12] = baked[13] = baked[14] = 0
      // La copia reflejada queda como malla (si era arcilla, se hornea: sus piezas no se pueden reflejar con una matriz)
      // Una copia reflejada ya no casa con los pesos del original: queda sin vincular
      tx.update(id, { ...bakedInto(o, baked), clay: undefined, skin: undefined, t, r: [0, 0, 0], s: [1, 1, 1], parent: null, texFrame: texFrameAfterBake(o.texFrame, world, baked, m4.identity()), ...(o.motion ? { motion: moveWith(tx, o, m4.mul(reflect, frameOf(world, o)), baked, reflect) } : {}) })
      spotsWith(tx, id, baked)
    }
    // Y cada copia vuelve a colgar de la de su padre: sin giros ni escalas, basta con restar la posición de este
    const at = new Map([...map.values()].map((id) => [id, tx.obj(id).t]))
    for (const [from, id] of map) {
      const parent = map.get(tx.obj(from).parent ?? "")
      if (!parent || tx.obj(parent).r.some((a) => a)) continue
      const { motion } = tx.obj(id), t = v3.neg(at.get(parent)!)
      tx.update(id, { parent, t: v3.add(at.get(id)!, t), ...(motion ? { motion: rehung(motion, m4.translation(t)) } : {}) })
    }
    root = tx.obj(root.id)
  }
  const was = root
  if (p.rotate || p.scale) {
    // Alrededor de un punto se compone el giro de verdad; sobre sí mismo se suman los grados, como en object.transform
    const turn = p.rotate && center ? m4.compose([0, 0, 0], p.rotate, [1, 1, 1]) : null
    root = tx.update(root.id, {
      ...(turn ? { t: v3.add(center!, m4.point(turn, v3.sub(root.t, center!))), r: m4.toEuler(m4.mul(turn, m4.compose([0, 0, 0], root.r, [1, 1, 1]))) } : p.rotate ? { r: v3.add(root.r, p.rotate) } : {}),
      ...(p.scale ? { s: v3.mul(root.s, p.scale) } : {}),
    })
  }
  if (p.move) root = tx.update(root.id, { t: v3.add(root.t, p.move) })
  // La copia hace lo mismo que el original, corrido y girado como ella
  if (root.motion && (p.rotate || p.move)) root = tx.update(root.id, { motion: rehung(root.motion, m4.mul(m4.compose(root.t, root.r, [1, 1, 1]), m4.invert(m4.compose(was.t, was.r, [1, 1, 1])))) })
  if (src.parent) reparent(tx, root.id, src.parent)
  tx.focus(root.id)
  return { id: root.id, copies: [...map.values()] }
}

defineOp({
  name: "object.delete",
  label: "Borrar objeto",
  summary: "Borra objetos y todos sus hijos.",
  params: { target: S.refs("Objeto u objetos.") },
  examples: [{ target: "caja.2" }],
  run(tx, p) {
    const removed: string[] = []
    for (const id of p.target as string[]) {
      if (!tx.objects.has(id) && removed.includes(id)) continue // ya se fue con su padre
      tx.focus(id)
      removed.push(...tx.remove(id))
    }
    return { removed }
  },
})

defineOp({
  name: "object.empty",
  label: "Crear grupo",
  summary: "Crea un objeto vacío para agrupar: emparenta otros objetos a él y se moverán juntos.",
  params: {
    name: S.str("Nombre del grupo."),
    at: S.vec3("Punto del mundo donde va su origen: sobre él girará el grupo.", { default: [0, 0, 0] }),
    children: S.refs("Objetos que pasan a ser sus hijos (conservan su posición en el mundo).", { optional: true }),
    parent: S.ref("Otro grupo u objeto del que cuelga.", { optional: true }),
  },
  examples: [{ name: "brazo-izq", at: [0.3, 0, 1.4], children: ["hombro.l", "antebrazo.l", "mano.l"] }],
  run(tx, p) {
    const g = tx.add({ name: p.name, kind: "empty", t: p.at })
    if (p.parent) reparent(tx, g.id, p.parent)
    for (const id of (p.children ?? []) as string[]) reparent(tx, id, g.id)
    tx.focus(p.at)
    return { id: g.id, children: p.children ?? [] }
  },
})

type TxT = Parameters<Parameters<typeof defineOp>[0]["run"]>[0]

/** Cambia el nombre de un objeto y, con él, su id. Los hijos y los alias del lote siguen apuntando bien. */
function rename(tx: TxT, o: Obj, name: string): Obj {
  const oldId = o.id
  tx.drop(oldId)
  tx.touched.delete(oldId)
  tx.removed.add(oldId)
  const id = tx.uniqueId(name)
  const rev = nextRev()
  const renamed: Obj = { ...o, id, name, rev, meshRev: rev }
  tx.objects.set(id, renamed)
  tx.touched.add(id)
  tx.removed.delete(id)
  for (const c of [...tx.objects.values()]) if (c.parent === oldId) tx.update(c.id, { parent: id })
  if (tx.scene.camera === oldId) tx.setScene({ camera: id })
  if (tx.scene.drift?.on?.includes(oldId)) tx.setScene({ drift: { ...tx.scene.drift, on: tx.scene.drift.on.map((x) => (x === oldId ? id : x)) } })
  const sounds = soundsAfter(tx.scene.sounds, oldId, id)
  if (sounds !== tx.scene.sounds) tx.setScene({ sounds })
  const titles = titlesAfter(tx.scene.titles, oldId, id)
  if (titles !== tx.scene.titles) tx.setScene({ titles })
  const kept = tx.scene.layers, layers = kept && layersAfter(kept, oldId, id)
  if (layers !== kept) tx.setScene({ layers })
  const marks = marksAfter(tx.scene.marks, oldId, id)
  if (marks !== tx.scene.marks) tx.setScene({ marks })
  // Lo que nota una fuerza
  for (const c of [...tx.objects.values()]) if (c.kind === "empty" && c.force?.on?.includes(oldId)) tx.update(c.id, { force: { ...c.force, on: c.force.on.map((x) => (x === oldId ? id : x)) } })
  // Las mallas vinculadas a un esqueleto lo siguen por su id
  for (const c of [...tx.objects.values()]) if (c.skin?.rig === oldId) tx.update(c.id, { skin: { ...c.skin, rig: id } })
  // Y la piel que tapaba una prenda, a la prenda
  for (const c of [...tx.objects.values()]) if (c.morphs && Object.values(c.morphs.keys).some((k) => k.worn === oldId)) tx.update(c.id, { morphs: { ...c.morphs, keys: Object.fromEntries(Object.entries(c.morphs.keys).map(([n, k]) => [n, k.worn === oldId ? { ...k, worn: id } : k])) } })
  for (const c of [...tx.objects.values()]) if (c.rig && Object.values(c.rig.clips).some((x) => x.keys.some((k) => k.morphs?.[oldId]))) tx.update(c.id, { rig: retarget(c.rig, (mesh) => (mesh === oldId ? id : mesh)) })
  // Y lo que se mueve pendiente de él
  for (const c of [...tx.objects.values()]) {
    const motion = c.motion && remapMotion(c.motion, (x) => (x === oldId ? id : x))
    if (motion !== c.motion) tx.update(c.id, { motion })
  }
  // Un material o la escena también pueden ir por una cuenta que lo mire
  for (const [w, thing] of [...[...tx.materials.values()].map((m) => [{ of: "material" as const, id: m.id }, m] as const), [{ of: "scene" as const, id: "" }, tx.scene] as const]) {
    const motion = thing.motion && remapMotion(thing.motion, (x) => (x === oldId ? id : x))
    if (motion && motion !== thing.motion) putMotion(tx, w, motion)
  }
  // Y los modificadores, a su herramienta, su curva o la superficie a la que se pegan
  const to = new Map([[oldId, id]])
  for (const c of [...tx.objects.values()]) {
    const component = c.component && remapComponent(c.component, to)
    if (component !== c.component) tx.update(c.id, { component })
  }
  for (const c of [...tx.objects.values()]) if (!isPromised(c, "source") && c.source?.guide?.id === oldId) tx.update(c.id, { source: onCurve(c.source, id) })
  for (const c of [...tx.objects.values()]) {
    const modifiers = remapLinks(c.modifiers, to)
    if (modifiers !== c.modifiers) tx.update(c.id, { modifiers })
  }
  // Quien lo conociera por su nombre de antes lo sigue encontrando
  const known = tx.aliases.object
  for (const [k, v] of known) if (v === oldId) known.set(k, id)
  known.set(oldId, id)
  return renamed
}

defineOp({
  name: "object.parent",
  label: "Emparentar",
  summary: "Hace que unos objetos sean hijos de otro (se moverán con él) o los suelta con parent: null. Conservan su sitio en el mundo.",
  params: {
    target: S.refs("Objetos hijos."),
    parent: S.any("Id del padre, o null para soltarlos.", { names: "object", nullable: true }),
  },
  examples: [{ target: ["mano.l", "espada"], parent: "antebrazo.l" }],
  run(tx, p) {
    if (p.parent !== null && typeof p.parent !== "string") throw new KultureError("bad_params", "`parent` debe ser el id de un objeto o null.", { path: "parent" })
    for (const id of p.target as string[]) reparent(tx, id, p.parent)
    tx.focus(p.target[0])
    return { parent: p.parent, children: p.target }
  },
})

defineOp({
  name: "object.set",
  label: "Ajustar objeto",
  summary: "Cambia propiedades de un objeto: nombre (cambia también su id), si se ve y quién lo ve (cámara, reflejos, vidrio, sombras…), si solo recoge sombras o recorta lo de detrás, suavizado o etiquetas.",
  params: {
    target: S.ref("Objeto."),
    name: S.str("Nombre nuevo; el id cambia con él.", { optional: true }),
    visible: S.bool("Si se ve, con todo lo que cuelga de él.", { optional: true }),
    visibleTo: S.any(`Quién lo ve en el render, por separado: ${Object.entries(SEERS).map(([k, v]) => `${k} (${v})`).join("; ")}. { camera: false } quita solo eso: un panel que se refleja y no sale. ["reflections"], solo los reflejos. "all", todos. Vale también para lo que cuelga de él.`, { optional: true, nullable: true }),
    catcher: S.bool("No sale en el render, pero recoge las sombras y los reflejos de lo demás: para poner cosas en una foto (el suelo, la mesa o la pared de verdad). Con cualquier forma. Su material dice de qué color devuelve la luz y si brilla.", { optional: true }),
    holdout: S.bool("Deja un hueco: no sale y borra lo que tiene detrás, hasta el fondo. Con background: 'transparent', el sitio de algo que ya está en otra imagen.", { optional: true }),
    smooth: S.num("Ángulo de suavizado (0 facetado, 180 todo suave).", { optional: true, min: 0, max: 180 }),
    tags: S.arr(S.str("Etiqueta."), "Las colecciones en las que está (object.collect), en vez de las que tenía.", { optional: true }),
  },
  examples: [{ target: "esfera", name: "cabeza", smooth: 180 }, { target: "panel", visibleTo: { camera: false } }, { target: "mesa", catcher: true }],
  run(tx, p) {
    let o = tx.obj(p.target)
    const patch: Record<string, unknown> = {}
    if (p.visible !== undefined) patch.visible = p.visible
    if (p.visibleTo !== undefined) patch.visibleTo = readVisibleTo(p.visibleTo, o.visibleTo)
    if (p.catcher && p.holdout) throw new KultureError("bad_params", "O recoge sombras (`catcher`) o deja un hueco (`holdout`), no las dos cosas.", { path: "holdout" })
    if (p.catcher || p.holdout) patch.role = p.catcher ? "catcher" : "holdout"
    else if ((p.catcher === false && o.role === "catcher") || (p.holdout === false && o.role === "holdout")) patch.role = undefined
    if ((patch.visibleTo || patch.role) && o.kind !== "mesh" && o.kind !== "empty" && o.kind !== "rig" && o.kind !== "light") throw new KultureError("bad_params", `"${o.id}" no es una pieza: ${o.kind === "volume" ? "el humo y el fuego los ve todo el mundo" : "no se ve en ningún sitio"}.`, { path: patch.role ? (p.catcher ? "catcher" : "holdout") : "visibleTo" })
    if (patch.role && o.kind === "light") throw new KultureError("bad_params", `"${o.id}" es una luz: no recoge sombras ni recorta nada.`, { path: p.catcher ? "catcher" : "holdout" })
    if (p.smooth !== undefined) patch.smooth = p.smooth
    if (p.tags) patch.tags = p.tags
    if (Object.keys(patch).length) o = tx.update(o.id, patch)
    // Lo que cuelga de él se ve o deja de verse con él: hay que avisar al visor
    if (p.visible !== undefined) for (const d of descendants(tx.state, o.id)) tx.update(d.id, {})
    if (p.name && p.name !== o.name) o = rename(tx, o, p.name)
    tx.focus(o.id)
    return { id: o.id, visible: o.visible, smooth: o.smooth, ...describeSeers(tx.state, o) }
  },
})

defineOp({
  name: "object.join",
  label: "Unir objetos",
  summary: "Funde varias mallas en un solo objeto (el primero). Las geometrías no se sueldan entre sí: quedan como piezas dentro de la misma malla, cada una con su material. Se une lo que se ve: una pieza oculta (el molde de un reparto, la herramienta de un corte) no entra, y se avisa; si están ocultas todas, se unen y siguen ocultas. El origen (el punto sobre el que gira) queda en [0, 0, 0] si lo modelaste alrededor de él; si no, en el centro de la base.",
  params: {
    target: S.refs("Objetos; el primero es el que queda."),
    name: S.str("Nombre del resultado.", { optional: true }),
    pivot: S.any('Dónde queda el origen: "base" (centro de la base), "center", o un punto del mundo [x, y, z].', { optional: true }),
  },
  examples: [{ target: ["peto", "hombrera.l", "hombrera.r"], name: "armadura" }, { target: ["asiento", "patas", "respaldo"], name: "silla", pivot: [0, 0, 0] }],
  run(tx, p) {
    const all = [...new Set(p.target as string[])]
    if (all.length < 2) throw new KultureError("bad_params", "Hacen falta al menos dos objetos para unir.", { path: "target" })
    // Al unir no puede aparecer nada que no se viera: ni el molde escondido de las copias, ni lo que cuelga de un grupo escondido
    const seen = all.filter((id) => isShown(tx.state, tx.meshObj(id))), unseen = seen.length ? all.filter((id) => !seen.includes(id)) : [], ids = unseen.length ? seen : all
    const first = tx.meshObj(ids[0]), box = sceneBox(tx.state, ids), pivot = pivotOf(p.pivot, box), visible = ids.some((id) => tx.meshObj(id).visible)
    const toPivot = m4.translation(v3.scale(pivot, -1))
    // Si alguna pieza tiene materiales, las que no tienen ocupan una ranura con el material por defecto. El mismo
    // material en varias piezas es una sola ranura
    const anyMaterial = ids.some((id) => tx.meshObj(id).materials.length > 0), materials: string[] = []
    const parts = ids.map((id) => {
      const o = tx.meshObj(id), slots = (o.materials.length || !anyMaterial ? o.materials : ["default"]).map((m) => {
        if (!materials.includes(m)) materials.push(m)
        return materials.indexOf(m)
      })
      return { mesh: evaluatedMesh(plain(o)), matrix: m4.mul(toPivot, worldMatrix(tx.state, o)), slots, regionPrefix: o.id === first.id ? "" : `${o.id}.` }
    })
    const mesh = mergeMeshes(parts), uv = joinedUV(ids.map((id, i) => ({ o: tx.meshObj(id), matrix: parts[i].matrix })), mesh), wasSkinned = ids.some((id) => tx.meshObj(id).skin), morphs = joinedMorphs(ids.map((id, i) => ({ o: tx.meshObj(id), matrix: parts[i].matrix })), mesh)
    const texFrame = texFrameAfterBake(first.texFrame, worldMatrix(tx.state, first), parts[0].matrix, m4.translation(pivot))
    const sheets = joinSheets(ids.map((id, i) => { const o = tx.meshObj(id), m = neutralMesh(o), turned = m4.det3(parts[i].matrix) < 0 ? m.flipped() : m, own = o.sheets && carrySheets(o.sheets, m); return { mesh: turned, sheets: own && carrySheets(own, turned) } }), mesh)
    const marks = joinedMarks(tx, ids.map((id, i) => ({ o: tx.meshObj(id), nv: parts[i].mesh.nv })), mesh)
    // Si la primera colgaba de otra de las que se unen, el resultado cuelga de lo que hubiera por encima
    let parent = first.parent
    for (let up = first.parent; up; up = tx.obj(up).parent) if (ids.includes(up)) parent = tx.obj(up).parent
    reparent(tx, first.id, parent)
    // El resultado se mueve como la primera; quien seguía a otra de las piezas la sigue ahora en él
    const lead = tx.obj(first.id), place = worldMatrix(tx.state, lead), motion = lead.motion && moveWith(tx, lead, frameOf(place, lead), m4.mul(toPivot, place)), still = ids.slice(1).filter((id) => isMoving(tx.obj(id)))
    if (still.length) tx.warnings.push(`${idRanges(still).map((id) => `"${id}"`).join(", ")} se movía${still.length > 1 ? "n" : ""} por su cuenta: dentro de "${first.id}" ya no puede${still.length > 1 ? "n" : ""}.`)
    ids.forEach((id, i) => spotsWith(tx, id, parts[i].matrix, first.id))
    absorb(tx, ids.slice(1), first.id)
    // El resultado lleva ya la pose dentro (se unen las mallas tal como se ven): queda sin vínculo, o la pose
    // se aplicaría dos veces. Para volver a moverlo con el esqueleto, rig.bind.
    keepingKids(tx, first.id, () => tx.update(first.id, { mesh, clay: undefined, modifiers: [], materials, skin: undefined, pattern: undefined, uv, sheets, marks, morphs, texFrame, motion, t: pivot, r: [0, 0, 0], s: [1, 1, 1], parent: null, visible }))
    if (parent) reparent(tx, first.id, parent)
    let out = tx.obj(first.id)
    if (wasSkinned) tx.warnings.push(`«${out.id}» queda sin vínculo con su esqueleto (se unió tal como se veía, con la pose dentro). Vuelve a vincularlo con rig.bind si debe seguir moviéndose.`)
    if (unseen.includes(all[0])) {
      // El primero es el que queda, aunque estuviera escondido: el resultado se llama como él
      const { id, name } = tx.obj(all[0])
      absorb(tx, [id], out.id)
      out = tx.update(rename(tx, out, id).id, { name })
      tx.warnings.push(`"${id}" estaba oculta: da su nombre al resultado, pero su forma no entra. Si la querías dentro, enséñala antes: object.set { target: "${id}", visible: true }.`)
    }
    const left = unseen.filter((id) => id !== all[0])
    if (left.length) tx.warnings.push(`${idRanges(left).map((id) => `"${id}"`).join(", ")}: ${left.length > 1 ? "estaban ocultas y no entran; se quedan como estaban. Si las querías dentro, enséñalas" : "estaba oculta y no entra; se queda como estaba. Si la querías dentro, enséñala"} antes con object.set { visible: true }.`)
    if (p.name && p.name !== out.name) out = rename(tx, out, p.name)
    tx.focus(out.id)
    return { id: out.id, verts: mesh.nv, faces: mesh.nf, pivot: rv(pivot), regions: Object.keys(mesh.regionCounts()).slice(0, 40) }
  },
})

type MeshObj = Obj & { mesh: PolyMesh }
/** Sin sus formas clave puestas. */
const plain = (o: MeshObj): MeshObj => (o.morphs ? { ...o, morphs: { ...o.morphs, on: {} } } : o)

/** Las marcas de varias piezas unidas, seguidas como sus vértices: las que se llaman igual son una sola, y quien no la lleva tiene cero. */
function joinedMarks(tx: Tx, parts: { o: MeshObj; nv: number }[], mesh: PolyMesh): Obj["marks"] {
  const names = new Set(parts.flatMap(({ o }) => Object.keys(o.marks?.of ?? {}).filter((n) => markOf(o, n)))), of: Record<string, Float32Array> = {}
  if (!names.size) return undefined
  for (const name of names) {
    const data = of[name] = new Float32Array(mesh.nv)
    let at = 0
    for (const { o, nv } of parts) {
      const own = markOf(o, name)
      if (own?.length === nv) data.set(own, at)
      else if (own) tx.warnings.push(`"${o.id}" pierde la marca "${name}" al unirse: sus modificadores cambian los vértices que la llevan.`)
      at += nv
    }
  }
  return { FV: mesh.FV, of }
}

/** Las formas clave de varias piezas unidas: las que se llaman igual (la boca de la cara y la de los dientes) son una sola. */
function joinedMorphs(parts: { o: MeshObj; matrix: Mat4 }[], mesh: PolyMesh): Obj["morphs"] {
  if (!parts.some((p) => hasMorphs(p.o))) return undefined
  const keys: { [k: string]: { at: number[]; d: number[] } } = {}, on: { [k: string]: number } = {}
  let from = 0
  for (const { o, matrix } of parts) {
    const base = evaluatedMesh(plain(o))
    if (hasMorphs(o)) {
      // Tal como mueven lo que se ve, con sus modificadores y su pose
      const seen = Object.fromEntries(Object.keys(o.morphs!.keys).map((k) => [k, morphBetween(base, evaluatedMesh({ ...o, morphs: { ...o.morphs!, on: { [k]: 1 } } }))]))
      for (const [k, m] of Object.entries(turnMorphs(seen, matrix))) {
        const to = (keys[k] ??= { at: [], d: [] })
        for (const v of m.at) to.at.push(v + from)
        for (const v of m.d) to.d.push(v)
      }
      Object.assign(on, o.morphs!.on)
    }
    from += base.nv
  }
  return { mesh, keys, on }
}

/** Un esqueleto cuyas animaciones hablan de otras mallas. */
function retarget(rig: NonNullable<Obj["rig"]>, to: (mesh: string) => string): NonNullable<Obj["rig"]> {
  if (!Object.values(rig.clips).some((c) => c.keys.some((k) => k.morphs))) return rig
  return { ...rig, clips: Object.fromEntries(Object.entries(rig.clips).map(([n, c]) => [n, { ...c, keys: c.keys.map((k) => (k.morphs ? { ...k, morphs: Object.fromEntries(Object.entries(k.morphs).map(([id, on]) => [to(id), on])) } : k)) }])) }
}

/** Las UV de varias piezas unidas, en el orden en que se juntan sus caras; lo que no traía, a cero. */
function joinedUV(parts: { o: Obj; matrix: Mat4 }[], mesh: PolyMesh): Obj["uv"] {
  if (!parts.some((p) => p.o.uv)) return undefined
  const data = new Float32Array(mesh.FV.length * 2)
  let at = 0
  for (const { o, matrix } of parts) {
    const m = neutralMesh(o), uv = uvOf(o)
    if (uv) data.set(m4.det3(matrix) < 0 ? transferUV(m, uv, m.flipped()) : uv, at)
    at += m.FV.length * 2
  }
  return { data, mesh }
}

/** El origen de algo hecho de piezas: el del mundo si se modeló alrededor de él; si no, el centro de su base. */
function pivotOf(asked: unknown, b: Box): Vec3 {
  const base: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]]
  if (Array.isArray(asked) && asked.length === 3 && asked.every((v) => Number.isFinite(v))) return asked as Vec3
  if (asked === "center") return boxCenter(b)
  if (asked === "base") return base
  if (asked !== undefined) throw new KultureError("bad_params", '`pivot` es "base", "center" o un punto [x, y, z].', { path: "pivot", example: { pivot: "base" } })
  // Alrededor del origen: cae hacia el centro de la planta y a la altura de la pieza
  const s = boxSize(b), near = [0, 1].every((k) => Math.abs(base[k]) <= s[k] * 0.25) && b.min[2] <= s[2] * 0.05 && b.max[2] >= 0
  return near ? [0, 0, 0] : base
}

defineOp({
  name: "object.apply",
  label: "Aplicar transformación",
  summary: "Hornea posición, rotación y escala dentro de la malla (o de los puntos de una curva): el objeto queda en el origen sin girar ni escalar y con el mismo aspecto. Útil antes de un espejo o de un corte por plano.",
  params: { target: S.refs("Objeto u objetos. Lo que cuelga de ellos no se mueve.") },
  examples: [{ target: "torso" }],
  run(tx, p) {
    for (const id of p.target as string[]) {
      const o = tx.obj(id).curve ? tx.obj(id) : tx.meshObj(id), world = worldMatrix(tx.state, o), kids = children(tx.state, id).map((c) => ({ id: c.id, world: worldMatrix(tx.state, c) }))
      tx.update(o.id, { ...(o.curve ? { curve: bakeCurve(o.curve, world), t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } : into(o, world, world, m4.identity())), parent: null, ...(o.motion ? { motion: moveWith(tx, o, frameOf(world, o), world) } : {}) })
      spotsWith(tx, o.id, world)
      if (o.parent) hang(tx, o.id, o.parent, m4.identity())
      for (const c of kids) hang(tx, c.id, o.id, c.world)
    }
    tx.focus(p.target[0])
    return { applied: p.target }
  },
})

defineOp({
  name: "scene.ground",
  label: "Apoyar en el suelo",
  summary: "Sube o baja objetos (o toda la escena) para que su punto más bajo quede en z = 0.",
  params: { target: S.refs("Objetos (por defecto, toda la escena como un bloque).", { optional: true }) },
  examples: [{}],
  run(tx, p) {
    const ids: string[] = p.target ?? [...tx.objects.values()].filter((o) => !o.parent).map((o) => o.id)
    if (!ids.length) return { moved: 0 }
    const box = p.target ? null : sceneBox(tx.state)
    let moved = 0
    for (const id of ids) {
      const o = tx.obj(id)
      const b = box ?? worldBox(tx.state, o)
      if (!boxValid(b)) continue
      const dz = -b.min[2]
      if (Math.abs(dz) < 1e-9) continue
      const local = o.parent ? m4.dir(m4.invert(worldMatrix(tx.state, tx.obj(o.parent))), [0, 0, dz]) : ([0, 0, dz] as Vec3)
      tx.update(o.id, { t: v3.add(o.t, local) })
      moved++
    }
    return { moved }
  },
})
