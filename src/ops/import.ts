// Traer modelos hechos en otro sitio: un archivo de proyectos/ o algo descargado de la biblioteca. Entran como objetos
// normales de Kulture (se mueven, se cortan, se les cambia el material), con sus fotos colocadas por sus propias UV.

import { type Box, type Mat4, type Vec3, boxCenter, boxSize, boxUnion, emptyBox, m4, r3, rv, v3 } from "../math/vec.ts"
import { PolyMesh, mergeMeshes } from "../mesh/mesh.ts"
import { turnMorphs } from "../core/morph.ts"
import { transferUV } from "../mesh/uv.ts"
import { byCorner, joinSheets, slim } from "../mesh/sheets.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Material, type Obj, meshId, nextRev, reachOf, sceneBox, slug, worldMatrix } from "../core/doc.ts"
import { MANY, idRanges } from "../core/families.ts"
import type { Model, ModelImage, ModelLight, MapRole, ModelMaterial, ModelNode, ModelPart } from "../io/model.ts"
import { MODEL_FILES } from "../io/model-files.ts"
import type { Motion } from "../core/motion.ts"
import { DEFAULT_CAMERA, DEFAULT_LIGHT, SENSOR } from "../core/scene.ts"
import { bonesKey, computeSkin, poseMats } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import type { Clip, Pose, RigDef } from "../rig/rig.ts"
import { linearToHex } from "../tex/color.ts"
import { HAS } from "../tex/photo.ts"
import { findModel, keepImage, loadPhoto, loadPhotos } from "../tex/photos.ts"
import type { Layer, Photo, PhotoMaps } from "../tex/types.ts"
import { placementDelta, placementParams } from "./util.ts"
import { reparent } from "../core/tree.ts"
import { lazily } from "../core/lazy.ts"

const modelLater = lazily(import.meta.url)<typeof import("../io/model.ts")>("../io/model.ts")
const gltfRig = lazily(import.meta.url)<typeof import("../io/gltf-rig.ts")>("../io/gltf-rig.ts")

const UNITS: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254 }

defineOp({
  name: "object.import",
  label: "Importar un modelo",
  summary:
    `Mete en la escena un modelo ya hecho: un archivo de proyectos/ (${MODEL_FILES.join(", ")}) o algo de la biblioteca libre (io { action: 'library', kind: 'model', query: 'armchair' } y luego io { action: 'fetch', id }). Llega con sus piezas, sus materiales y sus fotos, con Z arriba y el frente hacia -y, y se edita como cualquier otro objeto. Un USD trae también sus capas y referencias (si están al lado, dentro de proyectos/), sus variantes y sus copias. Un GLB trae además sus esqueletos, con los pesos y las animaciones: un personaje llega listo para anim.walk, anim.carry y anim.pose, con los huesos llamados como aquí (mano.r, cabeza, pie.l); comprimido con Draco o meshopt también vale. Un movimiento grabado (un .bvh, o un FBX o GLB que solo trae huesos) entra como un esqueleto que se mueve: anim.copy se lo pone a cualquier personaje. Los puntos sueltos, como puntos que se ven, y las líneas, como curvas. Un .svg va a mesh.svg.`,
  params: {
    file: S.str('Nombre de la biblioteca ("ArmChair_01") o ruta dentro de proyectos/ ("modelos/silla.glb").'),
    name: S.str("Nombre del objeto (o del grupo, si trae varias piezas).", { optional: true }),
    ...placementParams,
    anchor: S.str('Qué punto del modelo cae en `at`: "bottom" (el centro de su base, por defecto), "center", "top"…', { optional: true }),
    rotate: S.vec3("Rotación en grados [x, y, z]. Con [0, 0, 90] el frente pasa de -y a +x.", { default: [0, 0, 0] }),
    size: S.any("Metros que debe medir: un número para su lado más largo, o { x }, { y } o { z } para fijar ese lado. Crece por igual en todo.", { optional: true }),
    units: S.enum(Object.keys(UNITS), "En qué unidad está el archivo. Por defecto, metros (y milímetros en un .stl).", { optional: true }),
    up: S.enum(["y", "z"], "Qué eje va hacia arriba en un .obj, un .stl, un .ply o un .bvh (por defecto: y, z, z y el que deje de pie al cuerpo).", { optional: true }),
    join: S.bool("Todo en una sola malla, en vez de un objeto por pieza.", { default: false }),
    still: S.bool("Quieto: sin esqueletos ni animaciones, en la postura en que viene.", { default: false }),
    cameras: S.bool("Con las cámaras del archivo.", { default: false }),
    lights: S.bool("Con las luces del archivo.", { default: false }),
    points: S.num("De los puntos sueltos (un .ply sin caras, una nube), lo que mide cada uno, en unidades del archivo; y si trae tantas líneas que entran como varillas, su grosor. Sin decirlo, según lo que los separa.", { optional: true, min: 1e-9 }),
    variant: S.str("Con qué acabado de los que trae (KHR_materials_variants). Sin decirlo, el suyo; los que haya se dicen en la respuesta.", { optional: true }),
    material: S.mat("Un material de la escena en vez de los suyos.", { optional: true }),
    parent: S.ref("Objeto padre: se moverá con él. `at`, `on` y `rotate` siguen siendo del mundo; sin `at` ni `on` nace en el origen del padre.", { optional: true }),
  },
  examples: [{ file: "ArmChair_01", name: "sillon", at: [1.2, 0.5, 0], rotate: [0, 0, -30] }, { file: "modelos/jarron.glb", on: { object: "mesa" }, size: { z: 0.3 } }, { file: "modelos/zorro.glb", name: "zorro", size: { z: 0.6 } }, { file: "modelos/pieza.stl", units: "mm", material: "acero" }],
  run(tx, p) {
    // Un dibujo se abre con su propia orden, que sabe de grosores
    if (/\.svg$/i.test(p.file)) { const { file, name, at, on, anchor, rotate, size, parent, material, join } = p, { out } = runOp(tx, tx.state, Object.fromEntries(Object.entries({ op: "mesh.svg", file, name, at, on, anchor, rotate, size, parent, material, join }).filter(([, v]) => v !== undefined)) as { op: string }, "mesh.svg", new Set()); return out }
    // Lo que flota, también: de sus densidades y sus fotogramas sabe volume.load
    if (/\.vdb$/i.test(p.file)) { const { file, name, at, up, still } = p; return runOp(tx, tx.state, Object.fromEntries(Object.entries({ op: "volume.load", file, name, at, up, still, size: typeof p.size === "number" ? p.size : undefined }).filter(([, v]) => v !== undefined)) as { op: string }, "volume.load", new Set()).out }
    const found = findModel(p.file, MODEL_FILES), model = gathered(modelLater().readModel(found.file, found.root, { up: p.up, still: p.still, cameras: p.cameras, lights: p.lights, variant: p.variant, dot: p.points }), p.join), name = p.name ?? found.name
    if (p.material) tx.material(p.material)
    if (model.guess && !p.units && p.size === undefined) tx.warnings.push(model.guess)
    for (const n of model.notes) tx.warnings.push(`${n[0].toUpperCase()}${n.slice(1)}`)

    // 1) Tamaño: unidad del archivo y medida pedida, metidas en los vértices para que el objeto quede a escala 1
    let scale = p.units ? UNITS[p.units] : model.unit
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (const q of model.parts) {
      const box = reachOf(q.mesh.P, q.matrix)
      for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], box.min[k])), (hi[k] = Math.max(hi[k], box.max[k]))
    }
    // Un movimiento sin cuerpo mide lo que su esqueleto
    if (!model.parts.length) for (const { bones, at, yaw } of model.rigs ?? []) for (const b of bones) for (const p of [b.head, b.tail]) { const w = m4.point(m4.mul(m4.translation(at), m4.rotationEuler([0, 0, yaw])), p); for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], w[k])), (hi[k] = Math.max(hi[k], w[k])) }
    for (const { lines, matrix } of model.strands ?? []) for (const { points } of lines) for (const p of points) { const w = m4.point(matrix, p); for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], w[k])), (hi[k] = Math.max(hi[k], w[k])) }
    const raw = v3.sub(hi, lo)
    if (p.size !== undefined) scale = fitScale(p.size, raw)

    // 2) Materiales: los que se usan, y si ya se importaron antes iguales, los mismos
    if (!p.material) { const worn = new Set(model.parts.flatMap((q) => slotsIn(q.mesh.FM))); loadPhotos([...worn].flatMap((i) => (model.materials[i] ? photosOf(model.materials[i]) : []))) }
    const ids = new Map<string, string>(), idOf = (i: number, tint?: ModelPart["tint"]): string => {
      const key = `${i}${tint ? JSON.stringify(tint) : ""}`
      let id = ids.get(key)
      if (id === undefined) ids.set(key, (id = p.material ?? (model.materials[i] ? addMaterial(tx, name, model.materials[i], tint) : "default")))
      return id
    }

    // 3) Piezas. Una sola guarda las coordenadas del archivo; varias, cada una con su propio origen bajo un grupo
    const rigs = model.rigs ?? [], moving = !!model.tree?.some((n) => n.node !== undefined)
    const strands = (model.strands ?? []).flatMap(({ name, lines, matrix }) => lines.map((l, i) => ({ name: lines.length > 1 ? `${name}-${i + 1}` : name, closed: l.closed, points: l.points.map((q) => v3.scale(m4.point(matrix, q), scale)) }))), lone = strands.length === 1 && !model.parts.length && !rigs.length
    const strung = (name: string, { points, closed }: (typeof strands)[number], place: object): string => { const id = tx.add({ name, curve: { points, closed }, tags: ["import"], ...place }).id; made.push(id); return id }
    const whole = !rigs.length && !strands.length && (p.join || (model.parts.length === 1 && !model.parts[0].modifiers?.length && !moving && !model.tree?.some((n) => n.camera || n.light))), S0 = m4.scaling([scale, scale, scale]), shared = new Map<string, { mesh: PolyMesh; uv: Float32Array | null; slots: number[]; sheets?: Obj["sheets"]; morphs?: Obj["morphs"] }>(), made: string[] = []
    const add = (q: ModelPart, bake: Mat4, place: { t?: Vec3; r?: Vec3; s?: Vec3; parent?: string | null; visible?: boolean }): Obj => {
      const key = `${meshId(q.mesh)}|${bake.map((v) => v.toPrecision(7)).join()}|${q.tint ? q.tint.name : ""}`
      let own = shared.get(key)
      if (!own) {
        const used = slotsIn(q.mesh.FM), slot = Uint16Array.from({ length: (used.at(-1) ?? 0) + 1 }, (_, m) => (p.material ? 0 : Math.max(0, used.indexOf(m)))), kept = slot.every((v, m) => v === m)
        const base = new PolyMesh(q.mesh.P, q.mesh.FO, q.mesh.FV, q.mesh.FR, kept ? q.mesh.FM : q.mesh.FM.map((m) => slot[m]), q.mesh.regions.map((r) => (r ? slug(r) : "")), q.mesh.soft)
        const mesh = bake.every((v, i) => v === +(i % 5 === 0)) ? base : base.transformed(bake)
        shared.set(key, (own = { mesh, uv: q.uv && transferUV(base, q.uv, mesh), slots: used, ...(q.sheets?.length ? { sheets: { mesh, of: Object.fromEntries(q.sheets.map((s) => [s.name, slim(transferUV(base, s.data, mesh, s.wide), s.wide, mesh)])) } } : {}), ...(q.morphs ? { morphs: { mesh, keys: turnMorphs(q.morphs.keys, bake), on: q.morphs.on } } : {}) }))
      }
      const o = tx.add({ name: whole ? name : solo && slug(q.name) === slug(name) ? "cuerpo" : q.name, mesh: own.mesh, ...(own.uv ? { uv: { data: own.uv, mesh: own.mesh } } : {}), ...(own.sheets ? { sheets: own.sheets } : {}), ...(q.marks?.length && own.mesh.nv === q.mesh.nv ? { marks: { FV: own.mesh.FV, of: Object.fromEntries(q.marks.map((m) => [m.name, m.data])) } } : {}), ...(own.morphs ? { morphs: own.morphs } : {}), smooth: q.smooth, tags: ["import"], ...place, materials: p.material ? [p.material] : own.slots.map((i) => idOf(i, q.tint)) })
      made.push(o.id)
      return o
    }
    let group: Obj | null = null, solo = false
    const bodies: { id: string; clips: { [name: string]: Clip } }[] = []
    if (lone) strung(name, strands[0], { r: p.rotate })
    else if (whole) add(model.parts.length > 1 ? joined(model.parts) : model.parts[0], model.parts.length > 1 ? S0 : m4.mul(S0, model.parts[0].matrix), { r: p.rotate })
    else {
      const tree: ModelNode[] = model.tree ?? model.parts.map((q, part) => ({ name: q.name, matrix: q.matrix, part, parent: -1 }))
      solo = rigs.length === 1 && !strands.length && tree.every((n) => n.rig !== undefined || n.parent === 0)
      // Un personaje solo es su esqueleto, con sus mallas debajo; lo demás, un grupo con todo dentro
      if (!solo) group = tx.add({ name, kind: "empty", r: p.rotate, tags: ["import"] })
      // En una escena el doble de grande hace falta cuatro veces más luz para verla igual; el sol no pierde fuerza con la distancia
      const power = (l: ModelLight, watts: number): number => (l.type === "sun" ? watts : watts * scale * scale)
      const { aspect } = tx.scene, lens = (yfov: number): number => Math.min(400, Math.max(4, SENSOR / 2 / Math.tan(yfov / 2) / Math.max(1, aspect)))
      const holders = new Set(tree.map((n) => n.parent)), ids: string[] = []
      const places = tree.map((n) => placeOf(n.matrix)), uses = new Map<string, number[]>(), kin = (i: number): string => `${meshId(model.parts[tree[i].part!].mesh)}|${places[i].size?.map(Math.sign)}`
      tree.forEach((n, i) => {
        if (n.part === null || holders.has(i) || !places[i].size) return
        const k = kin(i)
        if (!uses.has(k)) uses.set(k, [])
        uses.get(k)!.push(i)
      })
      tree.forEach((n, i) => {
        const at = places[i], put = { t: v3.scale(at.t, scale), r: at.r, parent: group?.id ?? null, ...(n.hidden ? { visible: false } : {}) }
        if (n.rig !== undefined) {
          const { bones, pose, clips, limits } = rigs[n.rig], rig: RigDef = { ...(limits ? { limits } : {}), bones: bones.map((b) => ({ ...b, head: v3.scale(b.head, scale), tail: v3.scale(b.tail, scale) })), pose: sized(pose, scale), poses: {}, clips: {} }
          bodies[n.rig] = { id: tx.add({ name: solo ? name : n.name, kind: "rig", rig, ...put, tags: ["import"] }).id, clips }
          return void ids.push(bodies[n.rig].id)
        }
        const skin = n.part === null ? undefined : model.parts[n.part].skin
        if (skin && "w" in skin) {
          // Doblada por su esqueleto: en su mismo sitio, con los pesos que trae
          const owner = bodies[skin.rig].id, { rig } = tx.obj(owner), mats = poseMats(rig!), o = add(model.parts[n.part!], S0, { parent: owner })
          tx.update(o.id, { skin: { rig: owner, mode: "own", n: o.mesh!.nv, idx: skin.idx, w: skin.w, bind: m4.identity(), key: bonesKey(rig!), ...(mats ? { mats } : {}) } })
          return void ids.push(o.id)
        }
        if (n.camera || n.light) {
          // Mira hacia el modelo: a la altura por donde pasa de su centro
          const eye = v3.scale(at.t, scale), ray = v3.norm(m4.dir(n.matrix, [0, 0, -1])), away = v3.dot(v3.sub(v3.scale(v3.add(lo, hi), scale / 2), eye), ray), aim = v3.add(eye, v3.scale(ray, away > 0 ? away : 1))
          const { per: _p, ...light } = n.light ?? { per: 1 }
          const o = tx.add({ name: n.name, ...put, tags: ["import"], ...(n.camera ? { kind: "camera", camera: { ...DEFAULT_CAMERA, aim, ...("yfov" in n.camera ? { lens: lens(n.camera.yfov) } : "lens" in n.camera ? n.camera : { ortho: n.camera.ortho * scale }) } } : { kind: "light", light: { ...DEFAULT_LIGHT, ...light, power: power(n.light!, n.light!.power), aim } }) })
          return void ids.push(o.id)
        }
        if (n.part === null) return void ids.push(tx.add({ name: n.name, kind: "empty", ...put, tags: ["import"] }).id)
        // La escala va a la malla, para que el objeto quede a escala 1. Pero muchas copias, cada una de su tamaño, comparten
        // la malla de la primera y llevan el suyo en la escala
        const like = at.size && uses.get(kin(i)), twin = like && like.length >= MANY && !holders.has(i) ? places[like[0]].size! : null
        ids.push(add(model.parts[n.part], m4.mul(S0, twin ? m4.scaling(twin) : at.bake), { ...put, ...(twin ? { s: at.size!.map((v, k) => v / twin[k]).map((v) => (Math.abs(v - 1) < 1e-6 ? 1 : v)) as Vec3 } : {}) }).id)
      })
      // Los cambios vivos, cuando ya están todas: una resta necesita la pieza que resta
      tree.forEach((n, i) => {
        for (const { params, tool } of n.part === null ? [] : model.parts[n.part].modifiers ?? []) {
          const by = tool === undefined ? -1 : tree.findIndex((x) => x.key === tool)
          if (tool !== undefined && by < 0) { tx.warnings.push(`"${ids[i]}" se cortaba con una pieza que no ha entrado: queda sin cortar.`); continue }
          try { runOp(tx, tx.state, { op: "modifier.add", target: ids[i], ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)), ...(by >= 0 ? { tool: ids[by] } : {}) }, "object.import") } catch (e) { if (!(e instanceof KultureError)) throw e; tx.warnings.push(`"${ids[i]}" entra sin su modificador ${String(params.type)}: ${e.message}`) }
        }
      })
      // Lo que en el archivo cuelga de otra pieza, también aquí: al mover la puerta va detrás el pomo
      tree.forEach((n, i) => n.parent >= 0 && tx.obj(ids[i]).parent !== ids[n.parent] && reparent(tx, ids[i], ids[n.parent]))
      tree.forEach((n, i) => {
        const skin = n.part === null ? undefined : model.parts[n.part].skin
        // Lo que lleva en la mano va atado entero a ese hueso
        if (skin && "bone" in skin) tx.update(ids[i], { skin: computeSkin(tx.state, tx.obj(ids[i]), tx.obj(bodies[skin.rig].id), "rigid", skin.bone) })
        if (n.node === undefined || !model.takes) return
        // Sus sitios vienen en el espacio del nodo del que cuelga en el archivo, y sin el tamaño, que aquí va en la malla
        const inner = (j: number): Mat4 => { const m = tree[j], u = m.bake ? undefined : m.part === null ? undefined : uses.get(kin(j)); return u && u.length >= MANY && !holders.has(j) && places[j].size ? m4.scaling(places[u[0]].size!) : m.bake ?? places[j].bake }
        const turned = n.camera || n.light ? (model.upright ? m4.identity() : gltfRig().UP) : inner(i), frame = m4.mul(m4.mul(S0, n.parent < 0 ? m4.identity() : inner(n.parent)), model.between!(i, n.parent)), post = n.camera || n.light ? m4.mul(turned, m4.invert(S0)) : m4.invert(m4.mul(S0, turned))
        const clips = model.takes(n.node, frame, post, n.part === null ? [] : Object.keys(model.parts[n.part].morphs?.keys ?? {}), { lens, power })
        // De las que trae cada cosa suena la suya primera: hay programas que ponen lo que hace cada una en una animación aparte
        if (Object.keys(clips).length) tx.update(ids[i], { motion: { clips } as Motion })
      })
      // Las animaciones de cada esqueleto, con los gestos a nombre de sus mallas de aquí
      const byPart = new Map(tree.flatMap((n, i) => (n.part === null ? [] : [[String(n.part), ids[i]] as const])))
      for (const { id, clips } of bodies) {
        if (!Object.keys(clips).length) continue
        const o = tx.obj(id), done = Object.fromEntries(Object.entries(clips).map(([k, c]) => [k, { ...c, keys: c.keys.map((key) => ({ ...key, pose: sized(key.pose, scale), ...(key.morphs ? { morphs: Object.fromEntries(Object.entries(key.morphs).map(([part, on]) => { const names = Object.keys(model.parts[Number(part)].morphs?.keys ?? {}); return [byPart.get(part)!, Object.fromEntries(Object.entries(on).flatMap(([c, w]) => (names[Number(c)] ? [[names[Number(c)], w]] : [])))] })) } : {}) })) }]))
        tx.update(id, { rig: { ...o.rig!, clips: done } })
      }
      for (const s of strands) strung(s.name, s, { parent: group!.id })
      if (solo) { const o = tx.obj(ids[0]), R = m4.rotationEuler(p.rotate); tx.update(o.id, { t: m4.dir(R, o.t), r: m4.toEuler(m4.mul(R, m4.rotationEuler(o.r))).map((v) => Math.round(v * 1e6) / 1e6) as Vec3 }) }
    }

    // 4) Sitio
    const top = group?.id ?? bodies[0]?.id ?? made[0]
    // Sin cuerpo que mirar, la caja de sus huesos en reposo
    const boxOf = (): Box => (made.length ? sceneBox(tx.state, made) : bodies.reduce((all, { id }) => { const o = tx.obj(id), W = worldMatrix(tx.state, o); return boxUnion(all, reachOf(o.rig!.bones.flatMap((b) => [...b.head, ...b.tail]), W)) }, emptyBox()))
    let box = boxOf()
    const delta = placementDelta(tx, box, { ...p, anchor: p.anchor ?? (p.at ? "bottom" : undefined) })
    if (delta) {
      tx.update(top, { t: v3.add(tx.obj(top).t, delta) })
      box = boxOf()
    }
    if (p.parent) {
      if (delta) reparent(tx, top, p.parent)
      else tx.update(top, { parent: tx.obj(p.parent).id })
      box = boxOf()
    }
    tx.focus(top)
    const size = boxSize(box), longest = Math.max(...size), triangles = made.reduce((n, id) => n + (tx.obj(id).mesh?.nf ?? 0), 0)
    if (p.size === undefined && (longest > 60 || longest < 0.004))
      tx.warnings.push(`"${top}" mide ${r3(longest)} m: seguramente el archivo está en otra unidad. Repítelo con \`units\` ("cm", "mm") o con \`size\`.`)
    return {
      id: top, size: rv(size), center: rv(boxCenter(box)), faces: triangles,
      ...(!made.length ? {} : made.length > 1 ? { parts: idRanges(made).slice(0, 40), ...(idRanges(made).length > 40 ? { more: `${made.length} piezas en total` } : {}) } : tx.obj(made[0]).mesh ? { regions: Object.keys(tx.meshObj(made[0]).mesh.regionCounts()).slice(0, 24) } : {}),
      ...(strands.length ? { curves: strands.length } : {}),
      ...(bodies.length ? { skeletons: bodies.slice(0, 12).map(({ id }) => { const { rig } = tx.obj(id), legs = bodyOf(rig!)?.legs.length; return { id, bones: rig!.bones.length, ...(legs ? { body: legs === 2 ? "biped" : "quadruped" } : {}), ...(Object.keys(rig!.clips).length ? { clips: Object.entries(rig!.clips).map(([k, c]) => `${k} (${r3(c.duration)} s${c.loop ? ", en bucle" : ""})`) } : {}) } }) } : {}),
      ...(moving && model.animations?.length ? { animations: model.animations.slice(0, 24) } : {}),
      ...(model.variants ? { variants: model.variants } : {}),
      ...(p.material || !made.length ? {} : { materials: [...new Set(ids.values())].slice(0, 24) }),
      ...(found.source ? { source: found.source } : {}),
    }
  },
})

/** Una pose con los huesos de otro tamaño: solo cambia lo que se mueven. */
const sized = (pose: Pose, k: number): Pose => (k === 1 ? pose : Object.fromEntries(Object.entries(pose).map(([b, p]) => [b, p.t ? { ...p, t: v3.scale(p.t, k) } : p])))

/** Con `join`, todas las mallas de cada esqueleto en una, con sus pesos; lo que va cogido a un hueso, también. */
function gathered(model: Model, join: boolean): Model {
  if (!join || !model.rigs?.length) return model
  const parts: ModelPart[] = [], tree: ModelNode[] = model.rigs.map((r, rig) => ({ name: r.name, matrix: m4.mul(m4.translation(r.at), m4.rotationEuler([0, 0, r.yaw])), part: null, parent: -1, rig })), clips = model.rigs.map((r) => ({ ...r }))
  model.rigs.forEach((r, rig) => {
    const own = model.parts.filter((q) => q.skin?.rig === rig), into = m4.invert(tree[rig].matrix)
    if (!own.length) return
    const all = joined(own.map((q) => (q.skin && "w" in q.skin ? { ...q, matrix: m4.identity() } : { ...q, matrix: m4.mul(into, q.matrix) }))), idx = new Uint16Array(all.mesh.nv * 4), w = new Float32Array(all.mesh.nv * 4)
    let n = 0
    for (const q of own) {
      const { skin } = q
      if (skin && "w" in skin) idx.set(skin.idx, n * 4), w.set(skin.w, n * 4)
      else for (let v = n; v < n + q.mesh.nv; v++) (idx[v * 4] = r.bones.findIndex((b) => b.name === (skin as { bone: string }).bone)), (w[v * 4] = 1)
      n += q.mesh.nv
    }
    // Los gestos de cada pieza están ahora en la misma: sus claves se juntan
    const names = Object.keys(all.morphs?.keys ?? {}), to = String(parts.length)
    clips[rig] = { ...r, clips: Object.fromEntries(Object.entries(r.clips).map(([k, c]) => [k, { ...c, keys: c.keys.map(({ morphs, ...key }) => (morphs ? { ...key, morphs: { [to]: Object.fromEntries(Object.entries(morphs).flatMap(([part, on]) => { const mine = Object.keys(model.parts[Number(part)].morphs?.keys ?? {}); return Object.entries(on).flatMap(([c, x]) => (mine[Number(c)] ? [[String(names.indexOf(mine[Number(c)])), x]] : [])) })) } } : key)) }])) }
    tree.push({ name: r.name === "esqueleto" ? "cuerpo" : `${r.name} cuerpo`, matrix: tree[rig].matrix, part: parts.length, parent: rig })
    parts.push({ ...all, name: tree.at(-1)!.name, skin: { rig, idx, w } })
  })
  const loose = model.parts.filter((q) => !q.skin)
  if (loose.length) {
    tree.push({ name: "lo demás", matrix: m4.identity(), part: parts.length, parent: -1 })
    parts.push(joined(loose))
  }
  return { ...model, parts, tree, rigs: clips }
}

function fitScale(size: unknown, raw: Vec3): number {
  const example = { size: { z: 0.9 } }, bad = () => new KultureError("bad_params", `\`size\` son los metros de su lado más largo, o { x }, { y } o { z }, y llegó ${JSON.stringify(size)}.`, { path: "size", example })
  let want: number, have: number
  if (typeof size === "number") [want, have] = [size, Math.max(...raw)]
  else if (size && typeof size === "object" && !Array.isArray(size)) {
    const k = Object.keys(size), axis = { x: 0, y: 1, z: 2 }[k[0]]
    if (k.length !== 1 || axis === undefined) throw bad()
    ;[want, have] = [(size as Record<string, number>)[k[0]], raw[axis]]
  } else throw bad()
  if (!(typeof want === "number" && want > 0) || !(have > 0)) throw bad()
  return want / have
}

/**
 * Una pieza conserva su origen y su giro; la escala y el espejo van a la malla. `size` es la escala de cada eje (con signo),
 * o `null` si la matriz está torcida y va entera a la malla.
 */
function placeOf(m: Mat4): { t: Vec3; r: Vec3; bake: Mat4; size: Vec3 | null } {
  const x: Vec3 = [m[0], m[1], m[2]], y: Vec3 = [m[4], m[5], m[6]], z: Vec3 = [m[8], m[9], m[10]], t: Vec3 = [m[12], m[13], m[14]], det = m4.det3(m)
  const s: Vec3 = [v3.len(x), v3.len(y), v3.len(z)], square = Math.abs(v3.dot(x, y)) < 1e-4 * s[0] * s[1] && Math.abs(v3.dot(x, z)) < 1e-4 * s[0] * s[2] && Math.abs(v3.dot(y, z)) < 1e-4 * s[1] * s[2]
  if (!square || !det) return { t, r: [0, 0, 0], size: null, bake: [m[0], m[1], m[2], 0, m[4], m[5], m[6], 0, m[8], m[9], m[10], 0, 0, 0, 0, 1] }
  // En espejo: se refleja la malla de izquierda a derecha y lo demás es un giro como otro cualquiera
  if (det < 0) s[0] *= -1
  const turn = m4.toEuler(det < 0 ? [-m[0], -m[1], -m[2], 0, ...m.slice(4)] : m)
  return { t, r: turn.map((v) => Math.round(v * 1e6) / 1e6) as Vec3, size: s, bake: m4.scaling(s) }
}

/** Todas las piezas en una malla, en las coordenadas del archivo. */
function joined(parts: ModelPart[]): ModelPart {
  const placed = parts.map((q) => ({ q, mesh: q.mesh.transformed(q.matrix) })), mesh = mergeMeshes(placed.map((x) => ({ mesh: x.mesh }))), any = parts.some((q) => q.uv), uv = any ? new Float32Array(mesh.FV.length * 2) : null
  const keys: { [k: string]: { at: number[]; d: number[] } } = {}, on: { [k: string]: number } = {}
  let at = 0, first = 0
  for (const { q, mesh: m } of placed) {
    for (const [k, move] of Object.entries(turnMorphs(q.morphs?.keys ?? {}, q.matrix))) {
      const to = (keys[k] ??= { at: [], d: [] })
      for (const v of move.at) to.at.push(v + first)
      for (const v of move.d) to.d.push(v)
    }
    Object.assign(on, q.morphs?.on)
    first += m.nv
    if (uv && q.uv) uv.set(transferUV(q.mesh, q.uv, m), at)
    at += m.FV.length * 2
  }
  const kin = placed.map(({ q, mesh: m }) => ({ mesh: m, sheets: q.sheets?.length ? { mesh: m, of: Object.fromEntries(q.sheets.map((s) => [s.name, { data: transferUV(q.mesh, s.data, m, s.wide), wide: s.wide, by: "corner" as const }])) } : undefined })), sheets = joinSheets(kin, mesh), tint = parts.find((q) => q.tint)?.tint
  const biggest = parts.reduce((a, b) => (b.mesh.nf > a.mesh.nf ? b : a))
  return { name: "", mesh, uv, matrix: m4.identity(), smooth: biggest.smooth, ...(sheets ? { sheets: Object.entries(sheets.of).map(([name, s]) => ({ name, data: byCorner(s, mesh.FV), wide: s.wide })) } : {}), ...(tint ? { tint } : {}), ...(Object.keys(keys).length ? { morphs: { keys, on } } : {}) }
}

const kept = new WeakMap<ModelImage, string>()
const ref = (i: ModelImage): string => { let r = kept.get(i); if (r === undefined) kept.set(i, (r = keepImage(i))); return r }
/** Los juegos de fotos de un material: las que van colocadas igual, juntas; las que llevan otra escala o giro, aparte. */
function photoSets(m: ModelMaterial): { maps: PhotoMaps; place: Partial<Photo> }[] {
  const d = m.maps
  const sets = new Map<string, { maps: PhotoMaps; place: Partial<Photo> }>()
  const add = (role: MapRole, as: keyof PhotoMaps) => {
    const at = m.apart[role], key = JSON.stringify(at ?? "")
    let s = sets.get(key)
    if (!s) sets.set(key, (s = { maps: m.alpha === "ignore" ? { solid: true } : {}, place: at ? { size: at.size, ...(at.turn ? { turn: at.turn } : {}), ...(at.offset.some((v) => v) ? { offset: at.offset } : {}) } : {} }))
    ;(s.maps as Record<string, unknown>)[as] = ref(d[role]!)
  }
  if (d.color) add("color", "color")
  if (d.opacity) add("opacity", "opacity")
  if (d.normal) add("normal", "normal")
  else if (d.height) add("height", "height")
  // glTF junta rugosidad (verde) y metal (azul) en una imagen: si solo cuenta el metal, se nombra también la rugosidad
  const rough = d.roughness && (m.roughness > 0.01 || d.metallic === d.roughness), metal = d.metallic && m.metallic > 0.01
  if (rough && (m.roughness > 0.01 || metal)) add("roughness", "roughness")
  if (metal) add("metallic", "metallic")
  return [...sets.values()]
}
/** Todas las que va a hacer falta leer. */
const photosOf = (m: ModelMaterial): PhotoMaps[] => [...photoSets(m).map((s) => s.maps), ...(glowing(m) && m.maps.emissive ? [{ color: ref(m.maps.emissive) }] : [])]
const glowing = (m: ModelMaterial): boolean => m.emissiveStrength > 0 && m.emissive.some((v) => v > 0)

/** Convierte un material del archivo y lo añade a la escena (o devuelve el que ya hubiera igual). */
function addMaterial(tx: Tx, owner: string, m: ModelMaterial, tint?: ModelPart["tint"]): string {
  const d = m.maps
  const layers: Layer[] = [], photo = (maps: PhotoMaps, more: Partial<Photo> = {}): Photo => ({ maps, size: [1, 1], project: "uv", repeat: m.repeat, ...more })
  let color = linearToHex(...m.color), roughness = r3(m.roughness), metallic = r3(m.metallic)
  for (const { maps, place } of photoSets(m)) {
    try {
      const data = loadPhoto(maps), set: Layer["set"] = { photo: photo(maps, { ...place, ...(m.bump !== 1 && maps.normal ? { relief: Math.max(-10, Math.min(10, m.bump)) } : {}), alpha: m.alpha }) }, mean = data.mean
      if (data.has & HAS.COLOR) {
        color = linearToHex(mean[0] * m.color[0], mean[1] * m.color[1], mean[2] * m.color[2])
        if (m.color.some((v) => Math.abs(v - 1) > 0.004)) set.color = color
      }
      if (data.has & HAS.ROUGH) {
        roughness = r3(mean[3] * m.roughness)
        if (Math.abs(m.roughness - 1) > 0.01) set.roughness = roughness
      }
      if (maps.metallic) metallic = data.has & HAS.METAL ? r3(mean[4] * m.metallic) : 0
      layers.push({ name: layers.length ? `foto-${layers.length + 1}` : "foto", set })
    } catch (e) {
      tx.warnings.push(`Las fotos de "${m.name}" no se pueden usar y se queda su color liso: ${(e as Error).message}.`)
    }
  }
  // Los colores de sus vértices, encima
  if (tint) layers.push({ name: "pintado", set: { color: { vertex: tint.name, ...(tint.alpha ? { alpha: true } : {}) } }, ...(tint.blend === "multiply" ? { blend: "multiply" } : {}) })
  const glows = glowing(m)
  let emissive = "#000000", emissiveStrength = 0
  if (glows && d.emissive) {
    // La imagen dice dónde da luz; el color, el medio de lo que brilla
    try {
      const own: PhotoMaps = { color: ref(d.emissive) }, mean = loadPhoto(own).mean, top = Math.max(mean[0] * m.emissive[0], mean[1] * m.emissive[1], mean[2] * m.emissive[2])
      if (top > 1e-4) layers.push({ name: "luz", set: { emissive: linearToHex((mean[0] * m.emissive[0]) / top, (mean[1] * m.emissive[1]) / top, (mean[2] * m.emissive[2]) / top), emissiveStrength: r3(m.emissiveStrength) }, mask: { image: photo(own, m.apart.emissive) } as Layer["mask"] })
    } catch (e) {
      tx.warnings.push(`La imagen de luz de "${m.name}" no se puede usar: ${(e as Error).message}.`)
    }
  } else if (glows) {
    const top = Math.max(1, ...m.emissive)
    emissive = linearToHex(m.emissive[0] / top, m.emissive[1] / top, m.emissive[2] / top)
    emissiveStrength = r3(m.emissiveStrength * top)
  }
  const extra = Object.fromEntries(Object.entries(m.extra).map(([k, v]) => [k, Array.isArray(v) ? linearToHex(...v) : r3(v)]))
  const body = { color, metallic, roughness, emissive, emissiveStrength, opacity: r3(m.opacity), ...extra, ...(layers.length ? { layers } : {}) }
  // Con el nombre del modelo delante, salvo que ya lo lleve
  const own = m.name.toLowerCase().startsWith(owner.toLowerCase()) && !/[a-z0-9]/i.test(m.name[owner.length] ?? "")
  const base = slug(own ? m.name : `${owner}-${m.name}`), same = JSON.stringify(body)
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}.${n}`, old = tx.materials.get(id)
    if (!old) {
      tx.materials.set(id, { id, name: m.name, ...body, rev: nextRev() } as Material)
      tx.materialsTouched.add(id)
      return id
    }
    const { id: _i, name: _n, rev: _r, ...rest } = old as Material & { rev?: number }
    if (JSON.stringify(rest) === same) return id
  }
}

/** Qué ranuras de material usan sus caras, de menor a mayor. */
function slotsIn(FM: Uint16Array): number[] {
  const seen = new Uint8Array(65536), out: number[] = []
  for (let f = 0; f < FM.length; f++) seen[FM[f]] = 1
  for (let m = 0; m < seen.length; m++) if (seen[m]) out.push(m)
  return out
}
