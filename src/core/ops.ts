// Registro y ejecución de operaciones. Una operación es una función con nombre, parámetros declarados y un
// resultado en datos. Se piden por lotes: un lote se aplica entero o no se aplica (atómico), se puede probar en
// seco, y queda como una sola entrada del historial. Mientras se ejecuta, cada operación se emite como evento
// para que el visor la enseñe en vivo.

import { soundsAfter } from "./sound.ts"
import { titlesAfter } from "./title.ts"
import { layersAfter } from "./layers.ts"
import { type Mat4, type Vec3, m4, rv, r3, boxSize, boxCenter, boxUnion, boxValid, emptyBox } from "../math/vec.ts"
import { type CurveDef, bakeCurve } from "../mesh/curve.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { transferUV } from "../mesh/uv.ts"
import { carrySheets } from "../mesh/sheets.ts"
import { unsettled } from "./collections.ts"
import { carryMorphs } from "./morph.ts"
import {
  type Obj, type Material, type Source, type State, Document, getObject, idOf, isShown, nextRev, slug, worldMatrix, worldBox, worldCurve, restMesh, descendants, sceneBox, formOf, gazing,
} from "./doc.ts"
import { digest } from "./ident.ts"
import { KultureError, suggest } from "./errors.ts"
import { MANY, expandIds, families, idRanges } from "./families.ts"
import { inShared, shareEqual } from "./share.ts"
import { type Look, watching } from "./outside.ts"
import { type Outcome, redone, remember } from "./redo.ts"
import type { Guard } from "./team.ts"
import { type Spec, validate, describeParams, mapNames } from "./schema.ts"
import type { ClayDef } from "../clay/sdf.ts"
import { type LightDef, type CameraDef, type SceneSettings, toldVolume } from "./scene.ts"
import { reconcileSkins } from "../rig/bind.ts"
import { type Linked, liveLinks, liveTrouble, refreshLive } from "./live.ts"
import type { Modifier } from "./modifiers.ts"
import { type Animated, idleIn, motionRefs } from "./motion.ts"
import { nameOf } from "./naming.ts"
import { marksAfter, withMoments } from "./marks.ts"
import { ownerOf, valuesOf } from "./component.ts"
import { timeLength } from "./time.ts"
import { evalPose } from "../rig/rig.ts"
import { Ahead, type LEAVES, Undone, isPromised, learn, tally } from "../side/ahead.ts"
import { lazily } from "./lazy.ts"

const mesher = lazily(import.meta.url)<typeof import("../clay/mesher.ts")>("../clay/mesher.ts")

export type OpDef = {
  /** Nombre con familia: "mesh.extrude". */
  name: string
  /** Etiqueta corta en español para el visor: "Extruir caras". */
  label: string
  /** Qué hace, en una o dos frases (para la ayuda de la IA). */
  summary: string
  params: Record<string, Spec>
  /** `given`: los parámetros que se escribieron (los demás de `p` traen su valor por defecto). */
  run: (ctx: Tx, p: Record<string, any>, given: ReadonlySet<string>) => Record<string, unknown> | void
  examples?: Record<string, unknown>[]
  /** Trabaja con el objeto y todo lo que cuelga de él: en una lista, lo que cuelga de otro de la lista no se repite. */
  tree?: boolean
  /** Crea una malla a partir de unas medidas: el objeto las recuerda y se puede rehacer con otras. Dice qué punto suyo va donde se pide. */
  shapes?: "center" | "origin"
  /** Los parámetros que faltan salen de lo que ya hay (los de la operación con la que se hizo lo que se cambia). */
  more?: (tx: Tx, raw: Record<string, unknown>) => Record<string, Spec>
  /** Opcionales que en un guion se pueden dar sueltos, detrás del principal: mesh.displace("roca", "noise", 0.05). */
  loose?: string[]
  /** Varias clases de lo mismo, cada una con sus propios parámetros además de los comunes (los tipos de modificador). */
  kinds?: Kinds
  /**
   * En un guion se puede encargar a otro hilo y seguir (side/ahead.ts): para lo que tarda. `leaves`: qué es lo único que cambia, y queda pendiente mientras. `shape`: la
   * forma de su `target`; `place`: el sitio de los suyos; `object`: hace un solo objeto, una malla llamada `name`. `home`: el archivo donde está (import.meta.url): el
   * hilo no carga más. `worth`: si compensa con esos parámetros; `faces`, las que tiene, infinitas si aún no se sabe.
   */
  ahead?: { home: string; leaves: keyof typeof LEAVES; worth: (p: Record<string, any>, faces: number) => boolean }
}
export type Kind = { does: string; params: Record<string, Spec>; examples?: Record<string, unknown>[] }
export type Kinds = {
  /** Qué parámetro dice la clase, y cuáles hay. */
  by: string
  of: Record<string, Kind>
  /** Se cambia algo ya hecho: sus parámetros son todos opcionales. */
  patch?: boolean
  /** La clase, cuando no hace falta escribirla porque sale de lo que ya hay. */
  known?: (tx: Tx, raw: Record<string, unknown>) => string | undefined
}

/** Los parámetros de una clase tal como se comprueban: al cambiar algo hecho, sin obligatorios ni valores por defecto. */
export const kindParams = (kinds: Kinds, kind: string): Record<string, Spec> => (kinds.patch ? Object.fromEntries(Object.entries(kinds.of[kind].params).map(([k, s]) => [k, { ...s, optional: true, default: undefined }])) : kinds.of[kind].params)

/** Todos los parámetros de una operación para lo que se pide. Uno que es de otra clase se dice: callarlo haría creer que se ha usado. */
function shapeOf(tx: Tx, def: OpDef, raw: Record<string, unknown>): Record<string, Spec> {
  const { kinds } = def
  if (def.more) return { ...def.more(tx, raw), ...def.params }
  if (!kinds) return def.params
  const said = raw[kinds.by], kind = typeof said === "string" ? said : kinds.known?.(tx, raw)
  if (kind === undefined || !Object.hasOwn(kinds.of, kind)) {
    if (def.params[kinds.by] && !(kinds.patch && said === undefined)) validate({ [kinds.by]: said }, { [kinds.by]: def.params[kinds.by] })
    // Sin saber cuál se cambia, eso es lo que hay que decir, y no que un parámetro no exista
    return kinds.patch ? { ...Object.fromEntries(Object.values(kinds.of).flatMap((k) => Object.entries(k.params)).map(([k, s]): [string, Spec] => [k, { type: "any", optional: true, ...(s.names ? { names: s.names } : {}) }])), ...def.params } : def.params
  }
  const own = kindParams(kinds, kind), alien = Object.keys(raw).find((k) => !(k in def.params) && !(k in own) && Object.values(kinds.of).some((x) => k in x.params))
  if (alien) throw new KultureError("bad_params", `Un ${kind} no lleva \`${alien}\`: lo suyo es ${Object.keys(own).join(", ") || "nada más"}.`, { path: alien, hint: `\`${alien}\` es de: ${Object.keys(kinds.of).filter((k) => alien in kinds.of[k].params).join(", ")}.` })
  return { ...def.params, ...own }
}

const registry = new Map<string, OpDef>()

export function defineOp(def: OpDef): void {
  if (registry.has(def.name)) throw new Error(`Operación duplicada: ${def.name}`)
  registry.set(def.name, def)
}
export const allOps = (): OpDef[] => [...registry.values()]
/** Nombres que se escriben por costumbre de otros programas, y la operación que hace eso aquí. */
const HABITS: Record<string, string> = {
  "modifier.move": "modifier.update", "modifier.reorder": "modifier.update", "modifier.set": "modifier.update", "modifier.change": "modifier.update", "modifier.delete": "modifier.remove", "modifier.create": "modifier.add", "modifier.bake": "modifier.apply",
  "mesh.move": "mesh.transform", "mesh.translate": "mesh.transform", "mesh.rotate": "mesh.transform", "mesh.scale": "mesh.transform", "mesh.join": "object.join", "mesh.create": "mesh.box",
  group: "object.empty", ungroup: "object.parent", move: "object.transform", translate: "object.transform", rotate: "object.transform", scale: "object.transform",
  copy: "object.duplicate", clone: "object.duplicate", instance: "object.duplicate", remove: "object.delete", merge: "object.join", rename: "object.set", hide: "object.set", snap: "object.place", stack: "object.pile",
  drop: "object.drop", fall: "object.drop", settle: "object.drop", gravity: "object.drop", physics: "object.drop", rigidbody: "object.drop", rigid_body: "object.drop", simulate: "object.drop", tumble: "object.drop",
  shatter: "mesh.shatter", fracture: "mesh.shatter", cell_fracture: "mesh.shatter", break: "mesh.shatter", smash: "mesh.shatter", explode: "mesh.shatter", destroy: "mesh.shatter", "object.shatter": "mesh.shatter", "object.break": "mesh.shatter", joint: "object.drop", "physics.joint": "object.drop", constraint: "object.drop", chain: "object.drop", rope: "object.drop", pendulum: "object.drop", kick: "object.drop", push: "object.drop", collide: "object.drop",
  nail: "mesh.nail", fingernail: "mesh.nail", toenail: "mesh.nail", claw: "mesh.nail", nails: "mesh.nail",
  pile: "object.pile", heap: "object.pile",
  array: "modifier.add", radial_array: "modifier.add", path_array: "modifier.add", curve_array: "modifier.add", curve_deform: "modifier.add", bend_along: "modifier.add", lattice: "modifier.add", ffd: "modifier.add", cage: "modifier.add", shrinkwrap: "modifier.add", wrap: "modifier.add", wireframe: "modifier.add", wire: "modifier.add", crease: "modifier.add",
  mirror: "object.duplicate", spread: "object.scatter", distribute: "object.scatter", instances: "object.scatter",
  "material.remove": "material.delete", "material.purge": "material.delete", "material.clean": "material.delete", "material.erase": "material.delete",
  "mesh.points": "mesh.build", "mesh.vertices": "mesh.build", "mesh.from_pydata": "mesh.build", "mesh.from_points": "mesh.build", "mesh.custom": "mesh.build", "mesh.raw": "mesh.build", "mesh.faces": "mesh.build", from_pydata: "mesh.build", heightmap: "mesh.build", heightfield: "mesh.build",
  cube: "mesh.box", cone: "mesh.cylinder", grid: "mesh.plane", quad: "mesh.plane", icosphere: "mesh.sphere", pipe: "mesh.tube", curve: "curve.create", spline: "curve.create", bezier: "curve.create", nurbs: "curve.create", polyline: "curve.create", path: "curve.create", rail: "mesh.sweep", trim: "curve.create", revolve: "mesh.lathe", spin: "mesh.lathe", ring: "mesh.lathe", washer: "mesh.lathe", polygon: "mesh.shape", svg: "mesh.svg", "import.svg": "mesh.svg", "curve.svg": "mesh.svg", logo: "mesh.svg", icon: "mesh.svg", letters: "mesh.text",
  union: "mesh.boolean", subtract: "mesh.boolean", difference: "mesh.boolean", intersect: "mesh.boolean", cut: "mesh.boolean", bisect: "mesh.slice", engrave: "mesh.imprint", emboss: "mesh.imprint", knife: "mesh.knife", knife_project: "mesh.knife", "mesh.cut": "mesh.knife", vert_connect: "mesh.knife", connect_vertices: "mesh.knife", "mesh.connect": "mesh.knife", stamp: "mesh.imprint", carve: "mesh.imprint", etch: "mesh.imprint", split_face: "mesh.imprint", project: "mesh.imprint", groove: "mesh.imprint", chamfer: "mesh.bevel", fillet: "mesh.bevel", round: "mesh.bevel", shell: "mesh.solidify", thickness: "mesh.solidify", subsurf: "modifier.add", subdivision: "modifier.add",
  paint: "mesh.paint", vertex_paint: "mesh.paint", vertex_color: "mesh.paint", vertex_colors: "mesh.paint", vertexpaint: "mesh.paint", "mesh.vertex_paint": "mesh.paint", "mesh.vertex_colors": "mesh.paint", "mesh.color": "mesh.paint", "mesh.colors": "mesh.paint", color_attribute: "mesh.paint",
  collection: "object.collect", collections: "object.collect", "collection.create": "object.collect", "collection.add": "object.collect", "collection.link": "object.collect", "collection.set": "object.collect", "object.tag": "object.collect", "object.collection": "object.collect", tag: "object.collect", layer: "object.collect", isolate: "object.collect", solo: "object.collect",
  load: "object.import", import_model: "object.import", gltf: "object.import", glb: "object.import", obj: "object.import", stl: "object.import", asset: "object.import",
  separate: "mesh.separate", "object.separate": "mesh.separate", explode_mesh: "mesh.separate", split_parts: "mesh.separate", "mesh.split_parts": "mesh.separate", set_origin: "object.pivot", origin_set: "object.pivot", "object.origin": "object.pivot", "object.set_origin": "object.pivot", "object.origin_set": "object.pivot", pivot: "object.pivot", "mesh.pivot": "object.pivot",
  edge_slide: "mesh.slide", vert_slide: "mesh.slide", "mesh.edge_slide": "mesh.slide", "mesh.vert_slide": "mesh.slide", rip: "mesh.rip", "mesh.split": "mesh.rip", edge_split: "mesh.rip", "mesh.edge_split": "mesh.rip", edge_rotate: "mesh.edgeturn", "mesh.edge_rotate": "mesh.edgeturn", flip_edge: "mesh.edgeturn", "mesh.flip_edge": "mesh.edgeturn", merge_vertices: "mesh.merge", "mesh.merge_vertices": "mesh.merge", "mesh.collapse": "mesh.merge", weld_vertices: "mesh.weld",
  proportional_edit: "mesh.transform", "mesh.move_vertices": "mesh.transform", "mesh.shrink_fatten": "mesh.transform", shrink_fatten: "mesh.transform", push_pull: "mesh.transform", "mesh.flatten": "mesh.transform", extrude_edges: "mesh.extrude", "mesh.extrude_edges": "mesh.extrude", "mesh.extrude_vertices": "mesh.extrude", "mesh.spin": "mesh.extrude", "mesh.dissolve_edges": "mesh.dissolve", "mesh.dissolve_verts": "mesh.dissolve",
  "mesh.chamfer": "mesh.bevel", vertex_bevel: "mesh.bevel", "mesh.bevel_vertices": "mesh.bevel", bevel_vertices: "mesh.bevel", round_corners: "mesh.bevel", corners: "mesh.bevel", bridge_edge_loops: "mesh.bridge", bridge_loops: "mesh.bridge", connect: "mesh.bridge", handle: "mesh.bridge", tunnel: "mesh.bridge", stitch: "mesh.bridge", loop_cut: "mesh.loopcut", loopcut_slide: "mesh.loopcut", ring_cut: "mesh.loopcut", ringcut: "mesh.loopcut", edge_loop: "mesh.loopcut", insert_edge_loop: "mesh.loopcut", insert_loop: "mesh.loopcut", add_loop: "mesh.loopcut", support_loops: "mesh.loopcut",
  noise: "mesh.displace", relief: "mesh.displace", terrain: "mesh.terrain", mountain: "mesh.terrain", mountains: "mesh.terrain", landscape: "mesh.terrain", "mesh.landscape": "mesh.terrain", "mesh.mountain": "mesh.terrain", remesh: "mesh.remesh", voxel: "mesh.remesh", reduce: "mesh.decimate", simplify: "mesh.decimate", lod: "mesh.decimate", lowpoly: "mesh.decimate", optimize: "mesh.decimate", grass: "mesh.strands", hair: "hair.create", fur: "mesh.strands", tablecloth: "cloth.cover", drape: "cloth.cover", pillow: "cloth.cushion", flag: "cloth.simulate",
  reference: "camera.match", "reference.add": "camera.match", "reference.create": "camera.match", "background.image": "camera.match", background_image: "camera.match", blueprint: "camera.match", trace: "camera.match", match_photo: "camera.match", solve: "camera.match", camera_solve: "camera.match", fspy: "camera.match",
  animate: "anim.tween", animation: "anim.tween", tween: "anim.tween", motion: "anim.tween", orbit: "anim.tween", turntable: "anim.tween", hinge: "anim.tween", fade: "anim.tween", fade_in: "anim.tween", fade_out: "anim.tween", "anim.move": "anim.tween", "anim.rotate": "anim.tween", "anim.turn": "anim.tween", "anim.spin": "anim.tween", "anim.scale": "anim.tween", "anim.look": "anim.tween", "anim.look_at": "anim.tween", "anim.lookat": "anim.tween", "anim.add": "anim.tween", "anim.set": "anim.tween", "anim.object": "anim.tween", "anim.camera": "anim.tween",
  walk: "anim.walk", walk_to: "anim.walk", go_to: "anim.walk", goto: "anim.walk", go: "anim.walk", navigate: "anim.walk", run_to: "anim.walk", "anim.run": "anim.walk", "anim.go": "anim.walk", walk_cycle: "anim.gait", walkcycle: "anim.gait", run_cycle: "anim.gait", gait: "anim.gait", idle: "anim.gait", locomotion: "anim.gait", "anim.idle": "anim.gait",
  retarget: "anim.copy", "anim.retarget": "anim.copy", copy_animation: "anim.copy", copy_clip: "anim.copy", transfer_animation: "anim.copy", "anim.transfer": "anim.copy", "rig.retarget": "anim.copy",
  fingers: "rig.fingers", add_fingers: "rig.fingers", finger_bones: "rig.fingers", "rig.hands": "rig.fingers", "rig.hand": "rig.fingers", finger_rig: "rig.fingers", fist: "anim.pose", thumbs_up: "anim.pose", hand_pose: "anim.pose", "anim.hand": "anim.pose", "anim.fingers": "anim.pose", grip: "anim.pose",
  "rig.head": "rig.face", face_rig: "rig.face", facial_rig: "rig.face", eyelids: "rig.face", teeth: "rig.face", say: "anim.say", speak: "anim.say", talk: "anim.say", "anim.speak": "anim.say", "anim.talk": "anim.say", lip_sync: "anim.say", lipsync: "anim.say", "anim.lipsync": "anim.say", visemes: "anim.say",
  smile: "anim.face", expression: "anim.face", emotion: "anim.face", mood: "anim.face", blink: "anim.face", "anim.blink": "anim.face", "anim.mood": "anim.face", "anim.emotion": "anim.face", "anim.expression": "anim.face", "anim.smile": "anim.face",
  wear: "cloth.wear", dress: "cloth.wear", clothe: "cloth.wear", clothes: "cloth.wear", clothing: "cloth.wear", garment: "cloth.wear", shirt: "cloth.wear", "cloth.garment": "cloth.wear", "rig.wear": "cloth.wear",
  pour: "fluid.pour", "fluid.flow": "fluid.pour", "fluid.simulate": "fluid.pour", "liquid.pour": "fluid.pour", splash: "fluid.splash", "fluid.burst": "fluid.splash", "fluid.explode": "fluid.splash", "fluid.cut": "fluid.splash", "fluid.slice": "fluid.splash", "fluid.throw": "fluid.splash", "fluid.crown": "fluid.splash", "fluid.spray": "fluid.splash", "liquid.splash": "fluid.splash", burst: "fluid.splash", crown_splash: "fluid.splash", water_balloon: "fluid.splash", spill: "fluid.slosh", slosh: "fluid.slosh", "liquid.slosh": "fluid.slosh", "fluid.move": "fluid.slosh", "fluid.follow": "fluid.slosh", ripple: "fluid.slosh",
  unwrap: "uv.unwrap", "mesh.unwrap": "uv.unwrap", smart_project: "uv.unwrap", smart_uv: "uv.unwrap", "uv.smart_project": "uv.unwrap", "uv.create": "uv.unwrap", seams: "uv.unwrap", "uv.seams": "uv.unwrap", "uv.pack": "uv.unwrap", project_uv: "uv.project", "uv.planar": "uv.project", "uv.cylinder": "uv.project", "uv.sphere": "uv.project", "uv.move": "uv.transform", "uv.rotate": "uv.transform", "uv.scale": "uv.transform", "uv.fit": "uv.transform",
  fill: "fluid.fill", liquid: "fluid.fill", fluid: "fluid.fill", water: "fluid.fill", "liquid.fill": "fluid.fill", "fluid.create": "fluid.fill",
  vdb: "volume.load", openvdb: "volume.load", "volume.import": "volume.load", "mesh.volume": "volume.mesh", "volume.to_mesh": "volume.mesh", isosurface: "volume.mesh",
  data_transfer: "mesh.transfer", transfer: "mesh.transfer", "mesh.copy_uv": "mesh.transfer", "uv.transfer": "mesh.transfer", "uv.copy": "mesh.transfer", "morph.transfer": "mesh.transfer", "rig.transfer": "mesh.transfer",
  crowd: "anim.crowd", people: "anim.crowd", multitud: "anim.crowd", gente: "anim.crowd", flock: "anim.crowd", "rig.crowd": "anim.crowd", gallop: "anim.gait", "anim.gallop": "anim.gait", "anim.trot": "anim.gait",
  footprints: "mesh.tread", footprint: "mesh.tread", tracks: "mesh.tread", trail: "mesh.tread", huellas: "mesh.tread", dynamic_paint: "mesh.tread", "mesh.footprints": "mesh.tread", "mesh.tracks": "mesh.tread",
  soft: "soft.drop", softbody: "soft.drop", soft_body: "soft.drop", jelly: "soft.drop", squash: "soft.drop", jiggle: "soft.drop", deform: "soft.drop",
  title: "title.add", caption: "title.add", "text.overlay": "title.add", overlay: "title.add", lower_third: "title.add", credits: "title.add", "title.create": "title.add", subtitles: "title.subtitles", captions: "title.subtitles", "title.captions": "title.subtitles", karaoke: "title.subtitles", "title.set": "title.update", "title.remove": "title.delete",
  particles: "particles.emit", particle: "particles.emit", "particles.create": "particles.emit", "particles.add": "particles.emit", "particle.emit": "particles.emit", "particle.create": "particles.emit", "particles.simulate": "particles.emit", emitter: "particles.emit", emit: "particles.emit", sparks: "particles.emit", embers: "particles.emit", rain: "particles.emit", snowfall: "particles.emit", confetti: "particles.emit", fireflies: "particles.emit", falling_leaves: "particles.emit",
  "gas.simulate": "volume.simulate", "smoke.simulate": "volume.simulate", "fire.simulate": "volume.simulate", "volume.explode": "volume.simulate", "volume.burn": "volume.simulate", explosion: "volume.simulate", "fluid.gas": "volume.simulate", "fluid.smoke": "volume.simulate", "fluid.fire": "volume.simulate", fire: "volume.simulate", smoke: "volume.create", steam: "volume.create", cloud: "volume.create", "smoke.create": "volume.create", "fire.create": "volume.create",
  sound: "sound.add", audio: "sound.add", "sound.create": "sound.add", sfx: "sound.add", "sound.play": "sound.add", "audio.add": "sound.add", "scene.sound": "sound.add", foley: "sound.foley", footsteps: "sound.foley", "sound.auto": "sound.foley", "sound.steps": "sound.foley", "sound.set": "sound.update", "sound.remove": "sound.delete", mixer: "sound.mix", reverb: "sound.mix", volume: "sound.mix",
  "sound.make": "sound.design", "sound.layers": "sound.design", "sound.synth": "sound.design", "sound.build": "sound.design",
  music: "sound.music", score: "sound.music", melody: "sound.music", soundtrack: "sound.music", song: "sound.music", "audio.music": "sound.music", compose: "sound.music",
  head: "head.create", human_head: "head.create", "mesh.head": "head.create", portrait: "head.create", bangs: "hair.create", wig: "hair.create", "mesh.hair": "hair.create", hair_cards: "hair.create",
  panel: "cloth.panel", cape: "cloth.panel", cloak: "cloth.panel", sash: "cloth.panel", collar: "cloth.panel", belt: "cloth.panel", armor: "cloth.panel", "cloth.create": "cloth.panel", "cloth.cut": "cloth.panel", patch_surface: "cloth.panel",
  append: "object.append", append_file: "object.append", link: "object.append", import_project: "object.append", "scene.append": "object.append", "project.import": "object.append",
  inertia: "anim.inertia", weight_shift: "anim.inertia", follow_through: "anim.inertia", overlap: "anim.inertia", overlapping_action: "anim.inertia", ragdoll: "anim.ragdoll", collapse: "anim.ragdoll", knockout: "anim.ragdoll", swing: "anim.swing", sway: "anim.swing", spring_bones: "anim.swing", springbone: "anim.swing", wiggle: "anim.swing", jiggle_bones: "anim.swing", secondary_motion: "anim.swing", ponytail: "anim.swing", "rig.spring": "anim.swing", "anim.spring": "anim.swing", "anim.jiggle": "anim.swing",
  reach: "anim.pose", ik: "anim.pose", grasp: "anim.pose", point_at: "anim.pose", look_at: "anim.pose", lookat: "anim.pose", gaze: "anim.pose", nod: "anim.pose", wave: "anim.pose", "anim.reach": "anim.pose", "anim.ik": "anim.pose", "anim.bone": "anim.pose", "anim.gesture": "anim.pose",
  carry: "anim.carry", pick_up: "anim.carry", pickup: "anim.carry", pick: "anim.carry", put_down: "anim.carry", place_down: "anim.carry", bring: "anim.carry", fetch: "anim.carry", take: "anim.carry", "anim.pick": "anim.carry", "anim.take": "anim.carry", "anim.place": "anim.carry", "anim.drop": "anim.carry",
  follow: "anim.path", follow_path: "anim.path", motion_path: "anim.path", dolly: "anim.path", "anim.follow": "anim.path", "camera.path": "anim.path", "camera.move": "camera.update",
  attach: "anim.hold", child_of: "anim.hold", "anim.attach": "anim.hold", grab: "anim.carry", "anim.grab": "anim.carry", "anim.parent": "anim.hold",
  keyframe: "anim.keys", keyframes: "anim.keys", keyframe_insert: "anim.keys", insert_keyframe: "anim.keys", "anim.keyframe": "anim.keys", "anim.keyframes": "anim.keys", "anim.curve": "anim.keys",
  driver: "anim.drive", drivers: "anim.drive", add_driver: "anim.drive", driver_add: "anim.drive", "anim.driver": "anim.drive", "anim.formula": "anim.drive", "anim.link": "anim.drive", formula: "anim.drive", time_remap: "anim.drive", slow_motion: "anim.drive",
  constraints: "anim.rule", "constraint.add": "anim.rule", "object.constraint": "anim.rule", "rig.constraint": "anim.rule", "anim.constraint": "anim.rule", "anim.constrain": "anim.rule", copy_location: "anim.rule", copy_rotation: "anim.rule", copy_scale: "anim.rule", copy_transforms: "anim.rule", limit_location: "anim.rule", limit_rotation: "anim.rule", limit_scale: "anim.rule", limit_distance: "anim.rule", track_to: "anim.rule", damped_track: "anim.rule", locked_track: "anim.rule", stretch_to: "anim.rule", clamp_to: "anim.rule", spline_ik: "anim.rule", shrinkwrap_constraint: "anim.rule", transformation: "anim.rule", floor_constraint: "anim.rule", armature_constraint: "anim.rule", action_constraint: "anim.drive", hook: "anim.drive",
  set_vertices: "mesh.reshape", "mesh.set_points": "mesh.reshape", foreach_set: "mesh.reshape", set_position: "mesh.reshape",
  "anim.smooth": "anim.edit", "anim.simplify": "anim.edit", "anim.decimate": "anim.edit", "anim.clean": "anim.edit", "anim.retime": "anim.edit", "anim.shift": "anim.edit", "anim.reverse": "anim.edit", "anim.bake": "anim.edit", "anim.stretch": "anim.edit", "anim.update": "anim.edit", clean_keyframes: "anim.edit", decimate_keyframes: "anim.edit", smooth_keyframes: "anim.edit", "graph.smooth": "anim.edit", "graph.decimate": "anim.edit", "graph.clean": "anim.edit", retime: "anim.edit", mocap_cleanup: "anim.edit",
  shake: "anim.shake", camera_shake: "anim.shake", handheld: "anim.shake", jitter: "anim.shake", "anim.noise": "anim.shake", "camera.shake": "anim.shake", tremble: "anim.shake", vibrate: "anim.shake",
  marker: "anim.mark", markers: "anim.mark", timeline_marker: "anim.mark", "anim.marker": "anim.mark", "anim.cue": "anim.mark", cue: "anim.mark", bind_camera: "anim.mark", camera_switch: "anim.mark",
  time_of_day: "scene.environment", daylight: "scene.environment", sun_position: "scene.environment", "scene.sun": "scene.environment", "scene.time": "scene.environment",
  timeline: "anim.play", nla: "anim.play", crossfade: "anim.play", "anim.blend": "anim.play", "anim.start": "anim.play", "anim.sequence": "anim.play", "anim.layer": "anim.play", "anim.stop": "anim.delete", "anim.remove": "anim.delete", "anim.clear": "anim.delete",
  prefab: "component.create", geometry_nodes: "component.create", geonodes: "component.create", nodes: "component.create", procedural: "component.create", parametric: "component.create", template: "component.create", "component.add": "component.create", "component.new": "component.create", "component.define": "component.create", "component.instance": "component.create", instantiate: "component.create", "component.set": "component.update", "component.edit": "component.update", "component.args": "component.update", "component.bake": "component.detach", "component.apply": "component.detach", unlink: "component.detach", make_real: "component.detach",
  view_layer: "scene.layers", viewlayer: "scene.layers", "view_layer.add": "scene.layers", "render.layers": "scene.layers", "render.layer": "scene.layers", "scene.layer": "scene.layers", "layers.set": "scene.layers", layers: "scene.layers", sky: "scene.environment", hdri: "scene.environment", background: "scene.set", exposure: "scene.set", floor: "scene.set", texture: "layer.add",
}

/** La operación que hace aquí lo que en otros programas se llama así, o undefined. */
export function habitual(name: string): OpDef | undefined {
  const full = name.trim().toLowerCase().replace(/[\s-]+/g, "_"), to = [full, full.split(".").pop()!].find((k) => Object.hasOwn(HABITS, k))
  return to === undefined ? undefined : registry.get(HABITS[to])
}

export function getOp(name: string): OpDef {
  const def = registry.get(name)
  if (!def) {
    const other = habitual(name)
    throw new KultureError("unknown_op", `No existe la operación "${name}".`, other ? { hint: `Eso lo hace "${other.name}": ${other.summary}`, example: { op: other.name, ...other.examples[0] } } : { hint: `Pide la lista con help.${suggest(name, [...registry.keys()])}` })
  }
  return def
}

export type KEvent = Record<string, unknown> & { type: string }

const firstOf = <T>(all: Iterable<T>, n: number): T[] => { const out: T[] = []; for (const x of all) { if (out.length >= n) break; out.push(x) } return out }

/** ¿Hay que repasar este objeto tras cada operación, porque sigue a otro o lleva algo que depende de su malla? */
const follows = (o: Obj): boolean => !!(o.modifiers.length || o.skin || o.morphs || o.uv || o.sheets || o.motion || (!isPromised(o, "source") && o.source?.guide) || o.component?.reads.length)
/** Los objetos de una transacción. Se fija en lo que se pone, para no tener que mirarlos todos después de cada operación. */
class Objects extends Map<string, Obj> {
  /** Lo que se ha puesto, por orden, y lo que de eso no estaba. */
  readonly puts: string[] = []
  readonly born: string[] = []
  /** Los que siguen a otro. */
  readonly tied = new Set<string>()
  constructor(from: ReadonlyMap<string, Obj>) {
    super()
    for (const [id, o] of from) {
      super.set(id, o)
      if (follows(o)) this.tied.add(id)
    }
  }
  override set(id: string, o: Obj): this {
    this.puts.push(id)
    if (!this.has(id)) this.born.push(id)
    if (follows(o)) this.tied.add(id)
    else this.tied.delete(id)
    return super.set(id, o)
  }
  override delete(id: string): boolean {
    this.tied.delete(id)
    return super.delete(id)
  }
}

/** Unos nombres, por orden de llegada: cuáles son nuevos desde un momento. */
class Names extends Set<string> {
  readonly news: string[] = []
  override add(id: string): this {
    if (!this.has(id)) this.news?.push(id)
    return super.add(id)
  }
  since(n: number): string[] {
    return this.news.length > n ? [...new Set(this.news.slice(n))].filter((id) => this.has(id)) : []
  }
}

/** Una transacción: copia de trabajo del estado sobre la que escriben las operaciones de un lote. */
export class Tx {
  objects: Objects
  materials: Map<string, Material>
  scene: SceneSettings
  /** Se pone a true cuando una operación cambia los ajustes de la escena (para avisar al visor). */
  sceneTouched = false
  agent: string
  /**
   * Nombre → id de lo último creado con ese nombre en este lote (puede ser "pata.2"). Solo se usa al leer los
   * parámetros (runOp): dentro de las operaciones, un id es ese id.
   */
  aliases = { object: new Map<string, string>(), material: new Map<string, string>() }
  touched = new Set<string>()
  /** Lo que un grupo ha hecho suyo al cerrarse, que no es cosa de ninguna operación: quien mira puede haberlo visto antes, cuando aún no colgaba de nadie. */
  adopted = new Set<string>()
  removed = new Names()
  materialsTouched = new Set<string>()
  warnings: string[] = []
  /** De qué otros objetos depende la forma de cada uno, como quedó tras la última operación. */
  live: Map<string, Linked[]>
  /** En un guion, lo que se ha encargado a otros hilos. */
  ahead: Ahead | null = null
  /** Punto del mundo donde está trabajando la operación actual (para el cursor del visor). */
  focusPoint: Vec3 | null = null
  /** Lo mismo cuando es un objeto: dónde está solo se mira si hace falta. */
  private focusOn: string | null = null

  constructor(state: State, agent: string) {
    this.objects = new Objects(state.objects)
    this.materials = new Map(state.materials)
    this.scene = state.scene
    this.agent = agent
    this.live = liveLinks(state.objects)
  }

  get state(): State {
    return { objects: this.objects, materials: this.materials, scene: this.scene }
  }

  /** Cambia ajustes de la escena (entorno, fondo, suelo, exposición, cámara activa). */
  setScene(patch: Partial<SceneSettings>): SceneSettings {
    this.scene = { ...this.scene, ...patch }
    this.sceneTouched = true
    return this.scene
  }

  obj(id: string): Obj {
    const o = getObject(this.state, id)
    if (this.trial?.looking) this.trial.saw(o.id)
    return o
  }
  meshObj(id: string): Obj & { mesh: PolyMesh } {
    const o = this.obj(id)
    if (o.kind !== "mesh" || !o.mesh)
      throw new KultureError("wrong_kind", `"${o.id}" es un objeto de tipo ${o.kind}, no una malla.`, { hint: "Esta operación necesita un objeto con geometría." })
    return o as Obj & { mesh: PolyMesh }
  }

  uniqueId(name: string): string {
    const base = slug(name), own = this.trial?.ids.get(base), used = (id: string): boolean => this.objects.has(id) || !!this.trial?.taken.has(id)
    for (let id; (id = own?.shift()); ) if (!this.objects.has(id)) return id
    if (!used(base)) return base
    let n = this.taken.get(base) ?? 2
    while (used(`${base}.${n}`)) n++
    this.taken.set(base, n)
    return `${base}.${n}`
  }
  /**
   * Solo mientras se ejecuta el guion de un componente (src/ops/component.ts): qué ids tenían sus piezas, por su nombre, para que sigan teniéndolos; cuáles
   * no puede usar; cuáles ha hecho él; y a quién contarle lo que mira. `looking`: si lo que se consulta ahora es cosa del guion y no del repaso de después.
   */
  trial?: { ids: Map<string, string[]>; taken: ReadonlySet<string>; looking: boolean; own: (id: string) => boolean; saw: (id: string) => void }

  /** Por cada nombre, el primer número que puede estar libre: con mil copias no se cuenta mil veces desde el 2. */
  private taken = new Map<string, number>()

  add(init: { name: string; kind?: Obj["kind"]; visibleTo?: Obj["visibleTo"]; role?: Obj["role"]; mesh?: PolyMesh; clay?: ClayDef; light?: LightDef; camera?: CameraDef; force?: Obj["force"]; volume?: Obj["volume"]; curve?: Obj["curve"]; source?: Obj["source"]; component?: Obj["component"]; rig?: Obj["rig"]; skin?: Obj["skin"]; texFrame?: Obj["texFrame"]; pattern?: Obj["pattern"]; uv?: Obj["uv"]; sheets?: Obj["sheets"]; marks?: Obj["marks"]; morphs?: Obj["morphs"]; motion?: Obj["motion"]; t?: Vec3; r?: Vec3; s?: Vec3; parent?: string | null; visible?: boolean; materials?: string[]; smooth?: number; tags?: string[] }): Obj {
    const id = this.uniqueId(init.name)
    const rev = nextRev()
    const o: Obj = {
      id,
      name: init.name,
      kind: init.kind ?? (init.mesh ? "mesh" : init.light ? "light" : init.camera ? "camera" : init.rig ? "rig" : init.volume ? "volume" : init.curve ? "curve" : "empty"),
      parent: init.parent ?? null,
      t: init.t ?? [0, 0, 0],
      r: init.r ?? [0, 0, 0],
      s: init.s ?? [1, 1, 1],
      visible: init.visible ?? true,
      mesh: init.mesh,
      clay: init.clay,
      ...(init.texFrame ? { texFrame: init.texFrame } : {}),
      ...(init.pattern ? { pattern: init.pattern } : {}),
      ...(init.uv ? { uv: init.uv } : {}),
      ...(init.sheets ? { sheets: init.sheets } : {}),
      ...(init.marks ? { marks: init.marks } : {}),
      ...(init.morphs ? { morphs: init.morphs } : {}),
      ...(init.motion ? { motion: init.motion } : {}),
      ...(init.rig ? { rig: init.rig } : {}),
      ...(init.skin ? { skin: init.skin } : {}),
      ...(init.light ? { light: init.light } : {}),
      ...(init.camera ? { camera: init.camera } : {}),
      ...(init.volume ? { volume: init.volume } : {}),
      ...(init.force ? { force: init.force } : {}),
      ...(init.source ? { source: init.source } : {}),
      ...(init.component ? { component: init.component } : {}),
      ...(init.curve ? { curve: init.curve } : {}),
      ...(init.visibleTo ? { visibleTo: init.visibleTo } : {}),
      ...(init.role ? { role: init.role } : {}),
      modifiers: [],
      materials: init.materials ?? [],
      smooth: init.smooth ?? 30,
      tags: init.tags ?? [],
      by: this.agent,
      rev,
      meshRev: rev,
    }
    this.objects.set(id, o)
    this.touched.add(id)
    this.removed.delete(id)
    return o
  }

  /** Sustituye campos de un objeto. Si cambia la geometría visible, sube meshRev. */
  update(id: string, patch: Partial<Omit<Obj, "id" | "rev" | "meshRev">>): Obj {
    const old = this.obj(id)
    const rev = nextRev(), still = this.ahead?.amend(old, { ...patch, rev, ...("smooth" in patch ? { meshRev: rev } : {}) })
    if (still) return this.objects.set(old.id, still), this.touched.add(old.id), still
    if ("mesh" in patch && old.clay && !("clay" in patch) && patch.mesh !== old.mesh)
      throw new KultureError("clay_locked", `"${old.id}" es de arcilla: su malla sale de sus piezas y no se edita directamente.`, {
        hint: "Cambia sus piezas con clay.add / clay.update / clay.remove, o conviértela en malla editable con clay.bake (después ya valen mesh.* y sculpt.*).",
        example: { op: "clay.bake", target: old.id },
      })
    // La pose de un esqueleto llega a sus mallas como matrices nuevas en `skin`: también cambia lo que se ve
    // (y la de un esqueleto llega al visor como huesos que se dibujan)
    const geometryChanged = "mesh" in patch || "modifiers" in patch || "smooth" in patch || "skin" in patch || "rig" in patch || "morphs" in patch || "volume" in patch || "curve" in patch || "flow" in patch
    // Lo que se edita a mano ya no sale solo de las medidas con las que se hizo
    const edited = old.source && !old.source.edited && patch.mesh && patch.mesh !== old.mesh && !("source" in patch) ? { source: { ...old.source, edited: true as const } } : {}
    // Y un líquido al que se le cambia la forma deja de caer: su película era de la otra
    const dry = old.flow && patch.mesh && patch.mesh !== old.mesh && !("flow" in patch) ? { flow: undefined } : {}
    const o: Obj = { ...old, ...patch, ...edited, ...dry, rev, meshRev: geometryChanged ? rev : old.meshRev }
    this.objects.set(o.id, o)
    this.touched.add(o.id)
    return o
  }

  setMesh(id: string, mesh: PolyMesh): Obj {
    return this.update(id, { mesh })
  }

  /** Cambia las piezas de un objeto de arcilla y regenera su malla. */
  setClay(id: string, clay: ClayDef): Obj {
    return this.update(id, { clay, mesh: mesher().clayMesh(clay) })
  }

  /**
   * Los que había al empezar cada operación en marcha: cuántos y, si se quita alguno por el camino, cuáles. Los nuevos van al final de la lista, así que
   * mientras no se quite ninguno basta con contarlos; apuntarlos todos en cada operación, con mil objetos, costaba más que casi cualquiera de ellas.
   */
  private frames: { size: number; born: number; ids: Set<string> | null }[] = []
  /** Empieza una operación. Al acabar, `created` dice cuáles de unos objetos no estaban. */
  begin(): { created: (ids: string[]) => string[] } {
    const frame = { size: this.objects.size, born: this.objects.born.length, ids: null as Set<string> | null }
    this.frames.push(frame)
    return {
      created: (ids) => {
        this.frames.splice(this.frames.indexOf(frame))
        if (frame.ids) return ids.filter((id) => !frame.ids!.has(id))
        const born = new Set(this.objects.born.slice(frame.born))
        return born.size ? ids.filter((id) => born.has(id)) : []
      },
    }
  }
  /** Cuántas operaciones hay en marcha. */
  get running(): number {
    return this.frames.length
  }
  /** Una ha fallado a mitad y quien la pidió puede seguir: deja la cuenta como estaba antes de ella, con `painted`, los materiales tocados hasta entonces. */
  giveUp(running: number, painted: Set<string>): void {
    this.frames.length = running
    if (this.materialsTouched !== painted) for (const m of this.materialsTouched) painted.add(m)
    this.materialsTouched = painted
  }
  /** Quita un id de la lista. */
  forget(id: string): void {
    for (const f of this.frames) f.ids ??= new Set(firstOf(this.objects.keys(), f.size))
    this.objects.delete(id)
  }
  /** Lo mismo al renombrar o borrar: su número vuelve a estar libre. */
  drop(id: string): void {
    this.forget(id)
    this.taken.clear()
  }

  remove(id: string): string[] {
    const o = this.obj(id)
    const all = [o, ...descendants(this.state, o.id)]
    for (const x of all) {
      this.drop(x.id)
      this.touched.delete(x.id)
      this.removed.add(x.id)
    }
    // Si se borra la cámara activa, la escena se queda sin cámara (el render volverá a encuadrar solo)
    if (this.scene.camera && all.some((x) => x.id === this.scene.camera)) this.setScene({ camera: null })
    const sounds = all.reduce((l, x) => soundsAfter(l, x.id, null), this.scene.sounds)
    if (sounds !== this.scene.sounds) this.setScene({ sounds })
    const titles = all.reduce((l, x) => titlesAfter(l, x.id, null), this.scene.titles)
    if (titles !== this.scene.titles) this.setScene({ titles })
    const kept = this.scene.layers, layers = kept && all.reduce((l, x) => layersAfter(l, x.id, null), kept)
    if (layers !== kept) this.setScene({ layers })
    const marks = all.reduce((l, x) => marksAfter(l, x.id, null), this.scene.marks)
    if (marks !== this.scene.marks) this.setScene({ marks })
    return all.map((x) => x.id)
  }

  /** El id de lo último que este lote ha creado con ese nombre o, si no, el de lo que ya se llamaba así. */
  named(name: string, kind: "object" | "material" = "object"): string {
    return this.aliases[kind].get(name) ?? idOf(kind === "object" ? this.objects : this.materials, name)
  }

  material(id: string): Material {
    const m = this.materials.get(idOf(this.materials, id))
    if (!m) {
      const ids = [...this.materials.keys()]
      throw new KultureError("not_found", `No existe el material "${id}".`, {
        hint: `Materiales: ${ids.length ? ids.join(", ") : "(ninguno; créalo con material.create)"}.${suggest(id, ids)}`,
      })
    }
    return m
  }

  /** Marca dónde se está trabajando: un punto del mundo o el centro de un objeto. */
  focus(target: Vec3 | string): void {
    if (typeof target !== "string") {
      this.focusPoint = target
      this.focusOn = null
    } else if (this.objects.has(target)) this.focusOn = target
  }
  /** Dónde se estaba trabajando, según lo que dijo `aim`. */
  aimed(aim: Vec3 | string | null): Vec3 | null {
    const o = typeof aim === "string" ? this.objects.get(aim) : undefined
    if (!o) return typeof aim === "string" ? null : aim
    const box = worldBox(this.state, o)
    return boxValid(box) ? boxCenter(box) : m4.point(worldMatrix(this.state, o), [0, 0, 0])
  }
  get aim(): Vec3 | string | null {
    return this.focusOn ?? this.focusPoint
  }
  noAim(): void {
    this.focusPoint = this.focusOn = null
  }

  /** Punto local de un objeto pasado al mundo (para focus). */
  toWorld(id: string, p: Vec3): Vec3 {
    return m4.point(worldMatrix(this.state, this.obj(id)), p)
  }
}

/** Resumen corto de un objeto para respuestas y eventos. */
export function summarize(state: State, o: Obj) {
  const box = o.component ? sceneBox(state, [o.id, ...descendants(state, o.id).map((d) => d.id)]) : worldBox(state, o)
  const mesh = o.kind === "mesh" && o.mesh ? restMesh(o) : null
  return {
    id: o.id,
    ...(o.name !== o.id ? { name: o.name } : {}),
    kind: o.kind,
    ...(o.parent ? { parent: o.parent } : {}),
    ...(boxValid(box) ? { size: rv(boxSize(box)), center: rv(boxCenter(box)), min: rv(box.min), max: rv(box.max) } : { position: rv(m4.point(worldMatrix(state, o), [0, 0, 0])) }),
    ...(mesh ? { verts: mesh.nv, faces: mesh.nf } : {}),
    ...(o.clay ? { clay: { parts: o.clay.parts.length, resolution: o.clay.resolution } } : {}),
    ...(o.light ? { light: { type: o.light.type, power: r3(o.light.power), ...(o.light.aim ? { aimsAt: rv(o.light.aim) } : {}) } } : {}),
    ...(o.camera ? { camera: { ...(o.camera.ortho ? { ortho: r3(o.camera.ortho) } : { lens: o.camera.lens }), ...(o.camera.aim ? { aimsAt: rv(o.camera.aim) } : {}), ...(state.scene.camera === o.id ? { active: true } : {}) } } : {}),
    ...(o.volume ? { volume: { shape: o.volume.shape, opacity: r3(o.volume.opacity), ...(o.volume.glow ? { glow: r3(o.volume.glow.strength) } : {}) } } : {}),
    ...(o.force ? { force: { kind: o.force.kind, strength: r3(o.force.strength), ...(o.force.radius ? { radius: r3(o.force.radius) } : {}) } } : {}),
    ...(o.component ? { component: o.component.recipe.id, args: valuesOf(o.component), pieces: Object.keys(o.component.made).length } : {}),
    ...(o.curve ? { curve: { length: r3(worldCurve(state, o).length), points: o.curve.points.length, ...(o.curve.closed ? { closed: true } : {}) } } : {}),
    ...(o.rig ? { rig: { bones: o.rig.bones.length, ...(Object.keys(o.rig.pose).length ? { posed: Object.keys(o.rig.pose).length } : {}), ...(Object.keys(o.rig.clips).length ? { clips: Object.keys(o.rig.clips) } : {}) } } : {}),
    ...(o.skin ? { skin: { rig: o.skin.rig, mode: o.skin.mode, ...(o.skin.mats ? { posed: true } : {}) } } : {}),
    ...(o.sheets ? { painted: Object.fromEntries(Object.entries(o.sheets.of).map(([k, s]) => [k, s.wide === 4 ? "color" : "uv"])) } : {}),
    ...(o.morphs ? { morphs: Object.fromEntries(Object.keys(o.morphs.keys).filter((k) => !k.startsWith("~")).map((k) => [k, r3(o.morphs!.on[k] ?? 0)])) } : {}),
    ...(o.modifiers.length ? { modifiers: o.modifiers.map((m: Modifier) => m.type) } : {}),
    ...(isShown(state, o) ? {} : { visible: false }),
  }
}

/** Unas copias en una línea: sus ids, dónde están todas y cómo es cada una. */
function summarizeCopies(state: State, list: Obj[], extra: Record<string, unknown>) {
  const { id: _i, name: _n, kind, parent: _p, size: _s, center: _c, min: _a, max: _b, position: _o, verts, faces, visible, args, ...rest } = summarize(state, list[0]) as Record<string, unknown>
  let all = emptyBox(), least: Vec3 | null = null, most: Vec3 | null = null
  for (const o of list) {
    const b = worldBox(state, o)
    if (!boxValid(b)) {
      const p = m4.point(worldMatrix(state, o), [0, 0, 0])
      all = boxUnion(all, { min: p, max: p })
      continue
    }
    const s = boxSize(b)
    all = boxUnion(all, b)
    if (!least || Math.max(...s) < Math.max(...least)) least = s
    if (!most || Math.max(...s) > Math.max(...most)) most = s
  }
  // Los valores de unos componentes, si todos tienen los mismos
  const parents = [...new Set(list.flatMap((o) => o.parent ?? []))], alike = args && list.every((o) => JSON.stringify(o.component && valuesOf(o.component)) === JSON.stringify(args)), each = { ...(verts !== undefined ? { verts, faces } : {}), ...rest, ...(alike ? { args } : {}), ...extra }
  return {
    ids: idRanges(list.map((o) => o.id)),
    copies: list.length,
    kind,
    ...(parents.length ? { parent: parents.length === 1 ? parents[0] : idRanges(parents) } : {}),
    min: rv(all.min),
    max: rv(all.max),
    ...(least && most ? { smallest: rv(least), largest: rv(most) } : {}),
    ...(Object.keys(each).length ? { each } : {}),
    ...(visible === false ? { visible } : {}),
  }
}

/** Resumen de una lista de objetos: una línea cada uno, y una sola por cada montón de copias. `max`: líneas como mucho. */
export function summarizeAll(state: State, objs: Obj[], o: { max?: number; extra?: (o: Obj) => Record<string, unknown> } = {}): { objects: Record<string, unknown>[]; more?: number } {
  const { max = Infinity, extra = () => ({}) } = o, listed = new Set(objs.map((x) => x.id))
  return gazing(state, () => {
    // Las piezas de un componente que ya sale van con él
    const groups = families(state, objs.filter((x) => { const owner = ownerOf(state, x); return !owner || !listed.has(owner.id) }).map((o) => ({ o, extra: extra(o) })), (x) => JSON.stringify(x.extra))
    const objects = groups.slice(0, max).map((g) => (g.length > 1 ? summarizeCopies(state, g.map((x) => x.o), g[0].extra) : { ...summarize(state, g[0].o), ...g[0].extra }))
    return { objects, ...(groups.length > max ? { more: groups.slice(max).reduce((n, g) => n + g.length, 0) } : {}) }
  })
}

/**
 * Qué forma se ve: las copias dicen lo mismo, y el visor la pide y la guarda una sola vez. Sale de lo que la decide (la malla,
 * sus modificadores, los gestos y la pose), no de haberla calculado: da igual qué hilo lo pregunte.
 */
const shapeKey = (o: Obj): string => digest(`${o.smooth}|${formOf(o)}`)

/** Lo que necesita el visor para pintar o actualizar un objeto. */
export function viewRecord(state: State, o: Obj) {
  return {
    ...(o.mesh ? { geo: shapeKey(o) } : {}),
    id: o.id,
    name: o.name,
    kind: o.kind,
    parent: o.parent,
    matrix: worldMatrix(state, o),
    visible: isShown(state, o),
    rev: o.rev,
    meshRev: o.meshRev,
    materials: o.materials,
    smooth: o.smooth,
    by: o.by,
    verts: o.mesh ? restMesh(o).nv : 0,
    faces: o.mesh ? restMesh(o).nf : 0,
    modifiers: o.modifiers.map((m) => m.type),
    clay: !!o.clay,
    ...(o.light ? { light: o.light } : {}),
    ...(o.camera ? { camera: o.camera } : {}),
    ...(o.force ? { force: o.force } : {}),
    ...(o.volume ? { volume: { ...toldVolume(o.volume), body: undefined } } : {}),
    ...(o.curve ? { curve: { points: worldCurve(state, o).route.points.map((p) => p.map((v) => Math.round(v * 1e5) / 1e5)), closed: o.curve.closed } } : {}),
    ...(o.component ? { component: { recipe: o.component.recipe.id, args: valuesOf(o.component) } } : {}),
    ...(o.rig ? { rig: rigRecord(state, o) } : {}),
    ...(o.skin ? { skin: { rig: o.skin.rig, posed: !!o.skin.mats } } : {}),
  }
}

/** Un esqueleto para el visor: sus huesos (posados, en el mundo; y en reposo, en su espacio) y sus animaciones. */
function rigRecord(state: State, o: Obj) {
  const rig = o.rig!
  const W = worldMatrix(state, o)
  const posed = evalPose(rig.bones, rig.pose)
  const r = (v: number) => Math.round(v * 1e5) / 1e5
  return {
    bones: rig.bones.map((b, i) => ({ name: b.name, parent: b.parent, head: m4.point(W, posed.head[i]).map(r), tail: m4.point(W, posed.tail[i]).map(r) })),
    rest: rig.bones.map((b) => ({ name: b.name, head: b.head, tail: b.tail })),
    clips: Object.entries(rig.clips).map(([name, c]) => ({ name, duration: c.duration, loop: c.loop, keys: c.keys.length, ...(c.spare ? { spare: true } : {}) })),
  }
}

export type BatchRequest = {
  ops?: Record<string, unknown>[]
  agent?: string
  dryRun?: boolean
  label?: string
  /** Mira lo que ha cambiado cada operación y se niega si es de otro. */
  guard?: Guard | undefined
}

export type BatchResult = {
  ok: boolean
  dryRun?: boolean
  seq?: number
  results?: Record<string, unknown>[]
  objects?: Record<string, unknown>[]
  /** Objetos que no han cabido en `objects`. */
  more?: number
  removed?: string[]
  warnings?: string[]
  ms?: number
  error?: Record<string, unknown>
}

/** Una operación hecha: lo que devolvió y qué objetos creó o cambió. */
export type Done = { op: string; label: string; out: Record<string, unknown>; changed: string[]; created: string[]; removed: string[]; ms: number }

/** Los objetos de un `target` que admite uno solo y trae varios: una lista, un rango («pata.2..12») o un comodín. `null` si trae uno. */
function oneByOne(tx: Tx, target: unknown, many: (name: string) => string[] | null, one: (name: string) => string): string[] | null {
  if (typeof target === "string") return many(target)
  if (!Array.isArray(target) || !target.length || !target.every((t) => typeof t === "string")) return null
  return [...new Set((target as string[]).flatMap((t) => many(t) ?? one(t)))]
}

/** Lo que solo dice dónde va o cómo se ve, no qué forma tiene. */
export const PLACING: readonly string[] = ["name", "at", "anchor", "on", "rotate", "parent", "material", "smooth"]
const FACING: Record<string, string> = { top: "bottom", bottom: "top", left: "right", right: "left", front: "back", back: "front" }
/** La curva de la escena por la que va una forma, si va por alguna. */
const railOf = (params: Readonly<Record<string, unknown>>): string | undefined => { const c = (params.path as { curve?: unknown } | undefined)?.curve; return typeof c === "string" ? c : undefined }

/** Con qué se ha hecho una malla, para poder rehacerla. */
function sourceOf(tx: Tx, def: OpDef, p: Record<string, any>, given: ReadonlySet<string>, o: Obj): Source {
  const params = Object.fromEntries(Object.entries(p).filter(([k, v]) => given.has(k) && !PLACING.includes(k) && v !== undefined)), rail = railOf(params), c = rail === undefined ? undefined : tx.obj(rail)
  const hold = p.anchor ?? (p.on ? (FACING[p.on.side] ?? "center") : def.shapes!)
  if (!c?.curve) return { op: def.name, params, hold }
  const world = worldMatrix(tx.state, c)
  return { op: def.name, params, hold, guide: { id: c.id, curve: c.curve, matrix: m4.mul(m4.translation([-world[12], -world[13], -world[14]]), world), world, own: worldMatrix(tx.state, o) } }
}

/** La forma que da una operación con unas medidas, sin tocar la escena. `rail`: la curva por la que va, ya traída al espacio de la malla. */
export function shapeWith(tx: Tx, op: string, params: Record<string, unknown>, rail?: { id: string; curve: CurveDef }): { mesh: PolyMesh; smooth: number } {
  const def = getOp(op), scratch = new Tx(tx.state, tx.agent)
  // Lo que dice un archivo no vale para llamar a cualquier cosa
  if (!def.shapes) throw new KultureError("bad_file", `"${op}" no crea ninguna figura.`)
  if (rail) scratch.objects.set(rail.id, { ...tx.obj(rail.id), parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], curve: rail.curve })
  const p = validate(params, def.params), made = scratch.obj((def.run(scratch, p, new Set(Object.keys(params))) as { id: string }).id)
  for (const w of scratch.warnings) if (!tx.warnings.includes(w)) tx.warnings.push(w)
  return { mesh: made.mesh!, smooth: made.smooth }
}

/** Lo que se hizo siguiendo una curva de la escena la sigue si cambia de forma o de sitio, con lo que se hubiera apartado de ella. */
function followSources(tx: Tx): void {
  for (const o of [...tx.objects.values()]) followSource(tx, o)
}
/** Lo mismo con una sola: también cuando la curva se mueve en el tiempo. */
export function followSource(tx: Tx, o: Obj): void {
  const near = (a: Mat4, b: Mat4): boolean => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * (1 + Math.abs(v)))
  {
    const g = o.source?.guide
    if (!g) return
    const c = tx.objects.get(g.id), own = worldMatrix(tx.state, o), { guide: _g, ...alone } = o.source!
    if (!c?.curve) {
      if (!o.source!.edited) tx.warnings.push(`"${g.id}" ya no existe: "${o.id}", que iba por ella, se queda como está.`)
      tx.update(o.id, { source: alone })
      return
    }
    const world = worldMatrix(tx.state, c), still = near(world, g.world)
    if (c.curve === g.curve && still && near(own, g.own)) return
    // Se han movido las dos a la vez (el grupo que las lleva), o solo ella: sigue como estaba respecto a la curva
    const go = still ? m4.identity() : m4.mul(world, m4.invert(g.world)), along = still || near(go, m4.mul(own, m4.invert(g.own))), matrix = along ? g.matrix : m4.mul(g.matrix, m4.mul(m4.invert(g.world), world))
    if (c.curve === g.curve && along) { tx.update(o.id, { source: { ...o.source!, guide: { ...g, world, own } } }); return }
    const guide = { id: c.id, curve: c.curve, matrix, world, own }
    if (o.source!.edited) {
      tx.warnings.push(`"${o.id}" se hizo por la curva "${c.id}" y después se ha editado a mano: no la sigue.`)
      tx.update(o.id, { source: { ...o.source!, guide } })
    } else tx.update(o.id, { mesh: shapeWith(tx, o.source!.op, { ...o.source!.params }, { id: c.id, curve: bakeCurve(c.curve, matrix) }).mesh, source: { ...o.source!, guide } })
  }
}

/** Qué hay que repasar tras una operación: lo que sigue a otra cosa es raro, y buscarlo de nuevo en cada repaso, con mil objetos y mil operaciones, se nota. */
type Follows = { sources: boolean; live: boolean; skins: boolean; reads: boolean; uvs: boolean; morphs: boolean; motions: boolean }
function followsIn(tx: Tx): Follows {
  const f: Follows = { sources: false, live: tx.live.size > 0, skins: false, reads: false, uvs: false, morphs: false, motions: false }
  for (const id of tx.objects.tied) {
    const o = tx.objects.get(id)!
    if (o.source?.guide) f.sources = true
    if (o.modifiers.length) f.live = true
    if (o.motion) f.live = f.motions = true
    if (o.skin) f.skins = true
    if (o.component?.reads.length) f.reads = true
    if (o.uv || o.sheets) f.uvs = true
    if (o.morphs) f.morphs = true
  }
  return f
}

/** Lo que una orden deja animado en vano (quitar un bisel que crecía, editar a mano una figura a la que se le movía el radio): se dice al momento. */
function stilled(tx: Tx, base: State, puts: number, painted: ReadonlySet<string>): void {
  const tell = (now: Animated | undefined, was: Animated | undefined, whose: string, how: string): void => {
    if (!now?.motion || now === was) return
    const before = new Set(was ? idleIn(was).map((x) => x.name + x.what) : [])
    for (const x of idleIn(now)) {
      const said = `${whose}: ${x.kind === "drive" ? `la cuenta de «${nameOf(x.name)}»` : `«${x.name}»`} animaba ${x.kind === "drive" ? "algo" : x.what.map((p) => `«${nameOf(p)}»`).join(", ")} y ya no hará nada: ${x.why}. Se quita con anim.delete { ${how}, ${x.kind}: ${JSON.stringify(x.kind === "drive" ? nameOf(x.name) : x.name)} }.`
      if (!before.has(x.name + x.what) && !tx.warnings.includes(said)) tx.warnings.push(said)
    }
  }
  for (const id of new Set(tx.objects.puts.slice(puts))) tell(tx.objects.get(id), base.objects.get(id), `"${id}"`, `target: "${id}"`)
  for (const id of painted) tell(tx.materials.get(id), base.materials.get(id), `El material «${id}»`, `material: "${id}"`)
  if (tx.scene !== base.scene) tell(tx.scene, base.scene, "La escena", 'target: "scene"')
}

const sameList = (a: Int32Array, b: Int32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i])
/** Lo que hay que repasar después de cada operación y no es de este módulo. Devuelve si ha cambiado algo. */
export const afterEach: ((tx: Tx) => boolean)[] = []

/** Ejecuta una operación sobre la transacción. `exact`: ids que se piden tal cual, no por su nombre. */
export function runOp(tx: Tx, base: State, raw: Record<string, unknown>, where: string, exact?: Set<string>): Done {
  const { running, materialsTouched } = tx
  try {
    return perform(tx, base, raw, where, exact)
  } catch (e) {
    tx.giveUp(running, materialsTouched)
    throw e
  }
}
function perform(tx: Tx, base: State, raw: Record<string, unknown>, where: string, exact?: Set<string>): Done {
  const t0 = performance.now(), { trial } = tx
  if (trial) trial.looking = true
  if (!raw || typeof raw !== "object" || typeof raw.op !== "string")
    throw new KultureError("bad_params", `${where} no tiene el campo "op" con el nombre de la operación.`, {
      example: { op: "mesh.extrude", target: "torso", faces: "top", distance: 0.2 },
    })
  const { op, as, ...params } = raw as { op: string; as?: string } & Record<string, unknown>
  const def = getOp(op)
  if (as !== undefined && typeof as !== "string") throw new KultureError("bad_params", `${where}.as debe ser un texto.`)
  if (as && "name" in def.params && params.name === undefined) params.name = as
  const one = (name: string, kind: "object" | "material" = "object") => (exact?.has(name) ? name : tx.named(name, kind))
  // Lo que este lote acaba de crear con ese nombre va por delante de lo que parezca un comodín
  const many = (name: string) => (tx.aliases.object.has(name) ? null : expandIds(name, tx.objects))
  const read = (params: Record<string, unknown>): Record<string, any> => {
    try {
      const shape = shapeOf(tx, def, (def.kinds || def.more) && typeof params.target === "string" ? { ...params, target: one(params.target) } : params)
      return mapNames(validate(withMoments(params, shape, tx.scene.marks), shape), { type: "object", props: shape }, one, many) as Record<string, any>
    } catch (e) {
      if (e instanceof KultureError && def.examples?.length && !e.details.example) e.details.example = { op, ...(def.examples.find((x) => x.type !== undefined && x.type === params.type) ?? def.examples[0]) }
      throw e
    }
  }
  tx.noAim()
  // Los materiales que toque esta operación, aparte: lo que los lleva hay que repintarlo
  const painted = new Set<string>(), before = tx.materialsTouched
  tx.materialsTouched = painted
  if (!trial) tx.ahead?.poll()
  const start = nextRev(), puts = tx.objects.puts.length, frame = tx.begin(), gone = tx.removed.news.length, given = new Set(Object.keys(params).filter((k) => params[k] !== undefined && params[k] !== null))
  // Lo que trabaja sobre un solo objeto, con una lista (o un rango) se hace a cada uno
  const main = ["target", "id"].find((k) => def.params[k]?.type === "ref" && def.params[k].names === "object" && !def.params[k].optional)
  let each = main ? oneByOne(tx, params[main], many, one) : null
  let p: Record<string, any>, out: Record<string, unknown>, source: string | null = null
  if (main && each) {
    p = params
    if (def.tree) {
      const all = new Set(each), carried = each.filter((id) => {
        for (let up = tx.objects.get(id)?.parent, n = 0; up && n < 256; up = tx.objects.get(up)?.parent, n++) if (all.has(up)) return true
        return false
      })
      if (carried.length) {
        each = each.filter((id) => !carried.includes(id))
        tx.warnings.push(`${op}: ${idRanges(carried).map((id) => `"${id}"`).join(", ")} ${carried.length > 1 ? "cuelgan" : "cuelga"} de otro objeto de la lista y ya ${carried.length > 1 ? "van" : "va"} con él.`)
      }
    }
    // El id ya está resuelto: no se vuelve a buscar por su nombre, que en este lote puede haber pasado a otra copia. Una
    // herramienta que se gasta sirve para todos y se gasta en el último
    const last = each.length - 1, spare = ("keepTool" in def.params || params.type === "boolean") && !params.keepTool
    out = { objects: each.map((id, i) => ({ id, ...(def.run(tx, { ...read({ ...params, [main]: id, ...(spare && i < last ? { keepTool: true } : {}) }), [main]: id }, given) ?? {}) })) }
  } else {
    p = read(params)
    // Copiar «ficha» y llamar «ficha» a la copia (en un bucle, por ejemplo): el nombre sigue siendo el de la primera
    const from = p.target ?? p.source, asked = def.shapes ? { ...p } : p
    if (typeof from === "string" && typeof p.name === "string" && tx.named(p.name) === from) source = from
    // Las de dentro de otra no se adelantan: quien la hace mira enseguida lo que ha salido
    const later = tx.running === 1 && !trial ? tx.ahead?.take(def, p, given) : null, t = performance.now()
    out = later ?? ((def.run(tx, p, given) ?? {}) as Record<string, unknown>)
    if (def.ahead && !later) learn(def, performance.now() - t)
    if (def.shapes && typeof out.id === "string") tx.update(out.id, { source: sourceOf(tx, def, asked, given, tx.obj(out.id)) })
  }
  if (trial) trial.looking = false
  let has = followsIn(tx)
  const follow = (): void => {
    if (has.sources) followSources(tx)
    // Las booleanas vivas siguen a sus herramientas. Vínculos con esqueletos: soltar los huérfanos, volver a vincular lo que cambió y seguir la pose
    if (has.live) refreshLive(tx)
    if (has.skins) reconcileSkins(tx, base)
  }
  follow()
  // Y los componentes, a lo que mira su guion
  if (!trial && has.reads && afterEach.some((follow) => follow(tx))) {
    has = followsIn(tx)
    follow()
  }
  // Lo que se movía pendiente de algo que ya no está: se queda quieto cuando le toque
  const lost = has.motions ? tx.removed.since(gone).filter((id) => !tx.objects.has(id)) : []
  if (lost.length) for (const o of tx.objects.values()) {
    const on = [...new Set(motionRefs(o.motion))].filter((id) => lost.includes(id))
    if (on.length) tx.warnings.push(`"${o.id}" se mueve pendiente de ${on.map((id) => `"${id}"`).join(", ")}, que ya no existe: ${o.motion!.moves?.filter((m) => motionRefs({ moves: [m] }).some((id) => on.includes(id))).map((m) => `«${m.name}»`).join(", ") || "una de sus animaciones"} ya no hará nada. Quítalo con anim.delete, o vuelve a hacerlo.`)
  }
  if (!trial) stilled(tx, base, puts, painted)
  // Una herramienta que sigue a un esqueleto acaba de cambiar de forma
  if (has.live && refreshLive(tx)) reconcileSkins(tx, base)
  // Las UV de un modelo importado siguen a su malla
  if (has.uvs) for (const o of tx.objects.values()) {
    if (o.uv && o.mesh && o.uv.mesh !== o.mesh) tx.update(o.id, { uv: { data: transferUV(o.uv.mesh, o.uv.data, o.mesh), mesh: o.mesh } })
    // Y lo que lleve pintado
    if (o.sheets && o.mesh && o.sheets.mesh !== o.mesh) tx.update(o.id, { sheets: carrySheets(o.sheets, o.mesh) })
  }
  // Lo que está en una colección apagada
  if (tx.scene.collections || tx.scene.only) for (const [id, off] of unsettled(tx.state)) tx.update(id, off === null ? {} : { off: off || undefined })
  // Y las formas clave: si solo se han movido vértices, valen igual; si han cambiado las caras, se pasan a las nuevas
  if (has.morphs) for (const o of tx.objects.values()) {
    if (!o.morphs || o.morphs.mesh === o.mesh) continue
    if (!o.mesh) tx.update(o.id, { morphs: undefined })
    else {
      const { mesh, keys, on } = o.morphs, moved = mesh.FV === o.mesh.FV || (mesh.nv === o.mesh.nv && sameList(mesh.FV, o.mesh.FV))
      tx.update(o.id, { morphs: { mesh: o.mesh, keys: moved ? keys : carryMorphs(mesh, keys, o.mesh), on, ...(moved && o.morphs.take ? { take: o.morphs.take } : {}) } })
      if (o.morphs.take && !moved) tx.warnings.push(`"${o.id}" ha cambiado de caras y ha perdido cómo se movía su tela: vuelve a simularla.`)
      const put = Object.entries(on).filter(([, w]) => w !== 0).map(([k]) => `«${k}»`)
      if (put.length && op !== "morph.make" && base.objects.get(o.id)?.mesh === mesh) tx.warnings.push(`"${o.id}": se ha editado la forma neutra; ${put.join(", ")} sigue${put.length > 1 ? "n" : ""} puesta${put.length > 1 ? "s" : ""} encima. Para verla sola, morph.set { target: "${o.id}", reset: true }.`)
    }
  }
  const id = typeof out.id === "string" ? out.id : undefined
  // `name` no siempre es el del objeto: el de un movimiento o el de una pose no tapan a otro objeto que se llame así
  const called = as ?? p.name, its = as !== undefined || (id !== undefined && (tx.objects.get(id) ?? tx.materials.get(id))?.name === called)
  if (id && its && typeof called === "string" && !(source && id !== source)) tx.aliases[op.startsWith("material.") ? "material" : "object"].set(called, id)
  // Solo lo que cambió ESTA operación (el visor lo usa para decir qué pieza se acaba de tocar)
  const changed: string[] = [], newer: string[] = []
  tx.materialsTouched = before
  for (const m of painted) before.add(m)
  // Lo que ha cambiado, en el orden de la escena. Casi siempre es una cosa sola, y no hace falta buscarla
  const put = new Set(tx.objects.puts.slice(puts)), few = put.size < 2 && !painted.size
  for (const o of few ? [...put].flatMap((id) => tx.objects.get(id) ?? []) : tx.objects.values())
    if (o.rev > start) {
      changed.push(o.id)
      newer.push(o.id)
    } else if (painted.size && !isPromised(o, "materials") && o.materials.some((m) => painted.has(m))) changed.push(o.id) // hay que repintarlo
  return { op, label: def.label, out, changed, created: frame.created(newer), removed: tx.removed.since(gone), ms: performance.now() - t0 }
}

/**
 * Lo que hace un lote que no es una lista de operaciones (un guion): llama a `run` por cada una. Lo que devuelve se
 * añade a la respuesta.
 */
export type Body = ((tx: Tx, run: (raw: Record<string, unknown>, exact?: Set<string>) => Done) => Record<string, unknown>) & {
  /** Todo de lo que sale lo que hace, además del documento. Sin decirlo, no se recuerda (core/redo.ts). */
  asks?: unknown
}

/** Lo que devuelve una operación, sin las listas largas de copias: los ids seguidos, como un rango; de `objects`, las primeras copias. */
function brief(out: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(out).map(([key, v]) => {
    if (!Array.isArray(v) || v.length < MANY) return [key, v]
    if (v.every((x) => typeof x === "string")) return [key, idRanges(v)]
    const ids = v.map((x) => (x as { id?: unknown } | null)?.id)
    if (key !== "objects" || !ids.every((id) => typeof id === "string") || idRanges(ids).length * 4 > ids.length) return [key, v]
    return [key, [...v.slice(0, 3), { more: idRanges(ids.slice(3)) }]]
  }))
}

/** Los objetos que cuentan en la respuesta de un guion: los de más arriba que ha tocado, con cuántas piezas llevan. */
function outline(state: State, touched: Set<string>, max = 24): { objects: Record<string, unknown>[]; more?: number } {
  const roots: Obj[] = [], pieces = new Map<string, number>()
  for (const id of touched) {
    let o = state.objects.get(id)
    if (!o) continue
    while (o.parent && touched.has(o.parent) && state.objects.has(o.parent)) o = state.objects.get(o.parent)!
    if (o.id === id) roots.push(o)
    else pieces.set(o.id, (pieces.get(o.id) ?? 0) + 1)
  }
  return summarizeAll(state, roots, { max, extra: (o) => (pieces.has(o.id) ? { pieces: pieces.get(o.id) } : {}) })
}

/**
 * Ejecuta un lote. `emit` recibe un evento por operación (para el visor) con el estado provisional;
 * si el lote falla, se emite un "sync" para que el visor vuelva al estado real.
 */
export function execute(doc: Document, req: BatchRequest, emit: Emit = () => {}, body?: Body): BatchResult {
  const { answer, change } = attempt(doc.state, req, emit, body)
  return change ? { ...answer, seq: settle(doc, change, emit) } : answer
}

type Emit = (e: KEvent, state: State) => void
/** Cómo queda el documento después de un lote, y lo que se apunta de él en el historial. */
export type Change = { state: State; label: string; agent: string; ops: string[]; pieces: string[] }

/** Lo apunta en el historial y lo cuenta. Devuelve el número de su paso. */
export function settle(doc: Document, { state, label, agent, ops, pieces }: Change, emit: Emit = () => {}): number {
  const { seq } = doc.commit(state, label, agent, ops)
  emit({ type: "commit", agent, seq, label, ops: ops.length, pieces: pieces.slice(0, 3), touched: pieces.length, length: timeLength(state) }, state)
  return seq
}

/** Lo que tarda menos que estos milisegundos se hace otra vez: apuntarlo no compensa. */
const WORTH = 150

/** Pone en una transacción lo que ya se sabe cómo queda, y dice qué cambia a la vista: también lo que solo cambia porque otro ha cambiado su material. */
function place(tx: Tx, known: Outcome): Outcome & { changed: string[] } {
  const { state, touched, removed, materials, scene } = known, painted = new Set(materials)
  tx.objects = new Objects(state.objects)
  tx.materials = new Map(state.materials)
  tx.scene = state.scene
  tx.sceneTouched = scene
  tx.touched = new Set(touched)
  for (const id of removed) tx.removed.add(id)
  tx.materialsTouched = painted
  return { ...known, changed: [...new Set([...touched, ...[...state.objects.values()].filter((o) => o.materials.some((m) => painted.has(m))).map((o) => o.id)])] }
}

/** Hace el lote sobre un estado, sin tocar ningún documento: qué contestar y, si cambia algo, cómo queda todo. `ahead` y `started` son de la segunda vuelta de uno que se ha adelantado y hay que repetir. */
export function attempt(from: State, req: BatchRequest, emit: Emit = () => {}, body?: Body, ahead = true, started = performance.now()): { answer: BatchResult; change?: Change } {
  const agent = req.agent || "ia"
  if (!body && (!Array.isArray(req.ops) || !req.ops.length)) {
    const error = new KultureError("bad_params", "Falta `ops` (una lista con al menos una operación) o `script` (un guion).", {
      example: { ops: [{ op: "mesh.box", name: "torso", size: [0.6, 0.35, 0.8] }] },
    }).toJSON()
    return { answer: { ok: false, error } }
  }
  const base = from
  let tx = new Tx(from, agent)
  const opNames: string[] = [], labels: string[] = []
  const elapsed = () => Math.round(performance.now() - started)
  /** Dónde estaba cada cosa la última vez que se enseñó, si no es donde al empezar. */
  const spots = new Map<string, string>(), spotOf = (o: Obj | undefined): string | undefined => o && `${o.parent} ${o.t} ${o.r} ${o.s}`
  /** Lo que cuelga de lo que se ha movido de estos: va con ello sin haber cambiado. Lo que aún no ha llegado, no: se enseña cuando llegue. */
  const carriedBy = (ids: string[], state: State): string[] => ids.flatMap((id) => {
    const was = spots.get(id) ?? spotOf(base.objects.get(id)), now = spotOf(tx.objects.get(id))!
    spots.set(id, now)
    return was === undefined || was === now ? [] : descendants(state, id).flatMap((o) => (isPromised(tx.objects.get(o.id)!) ? [] : o.id))
  })
  const show = (d: Done, index: number, total: number, focus: Vec3 | null) => {
    // Lo que se enseña puede cruzar a otro hilo: que ya esté donde se va a quedar
    for (const id of d.changed) {
      const o = tx.objects.get(id), own = o && inShared(o)
      if (own !== o) tx.objects.set(id, own!)
    }
    const state = tx.ahead?.view() ?? tx.state
    emit(
      {
        type: "op", agent, op: d.op, label: d.label, index, total,
        focus: focus ? rv(focus) : null,
        changed: d.changed,
        // Solo le importa a quien lo dibuja, y solo entonces se busca (engine.ts, `recorded`)
        carried: () => carriedBy(d.changed, state),
        removed: d.removed,
        materials: [...tx.materialsTouched].map((id) => tx.materials.get(id)),
        ...(tx.sceneTouched ? { scene: tx.scene } : {}),
        ms: Math.round(d.ms),
      },
      state,
    )
  }
  // Un guion puede hacer miles de operaciones: al visor se le cuentan por tandas
  let batch: { last: Done; n: number; changed: Set<string>; removed: Set<string>; aim: Vec3 | string | null } | null = null
  let latest: Done | null = null
  const flush = () => {
    if (tx.adopted.size && latest) {
      batch ??= { last: latest, n: 0, changed: new Set(), removed: new Set(), aim: null }
      for (const id of tx.adopted) batch.changed.add(id)
      tx.adopted.clear()
    }
    if (!batch) return
    const { last, changed, removed, aim } = batch, waits = (id: unknown): boolean => typeof id === "string" && !!tx.ahead?.waits(id)
    for (const id of removed) changed.delete(id)
    // Lo que aún no ha llegado se enseña cuando llegue
    const late = [...changed].filter(waits)
    show({ ...last, changed: [...changed].filter((id) => tx.objects.has(id) && !waits(id)), removed: [...removed] }, opNames.length - 1, opNames.length, waits(aim) ? null : tx.aimed(aim))
    batch = late.length ? { last, n: 0, changed: new Set(late), removed: new Set(), aim: null } : null
  }
  const run = (raw: Record<string, unknown>, exact?: Set<string>): Done => {
    const index = opNames.length
    const d = runOp(tx, base, raw, body ? "La operación" : `ops[${index}]`, exact)
    req.guard?.(tx, d.changed, d.removed)
    opNames.push(d.op)
    labels.push(d.label)
    // Una prueba en seco no se enseña en el visor: no cambia nada
    if (req.dryRun) return d
    if (!body) show(d, index, req.ops!.length, tx.aimed(tx.aim))
    else {
      batch ??= { last: d, n: 0, changed: new Set(), removed: new Set(), aim: null }
      batch.last = latest = d
      batch.aim = tx.aim ?? batch.aim
      for (const id of d.changed) batch.changed.add(id), batch.removed.delete(id)
      for (const id of d.removed) batch.removed.add(id)
      if (++batch.n >= 24) flush()
    }
    return d
  }
  const results: Record<string, unknown>[] = []
  let extra: Record<string, unknown> = {}
  // Lo mismo, sobre el mismo documento, ya se sabe cómo queda
  const what = body && body.asks === undefined ? null : { agent, ask: body ? body.asks : req.ops }, before = what && redone(what, from)
  let looks: Look[] | null = null, known = before && place(tx, before)
  if (known && req.guard)
    try {
      req.guard(tx, known.changed, known.removed)
    } catch {
      // Toca algo que tiene reservado otro: se hace de verdad, para decir en qué operación
      tx = new Tx(from, agent)
      known = null
    }
  try {
    if (known) {
      const { ops, label, changed, removed } = known
      opNames.push(...ops)
      if (!req.dryRun && ops.length) show({ op: ops.at(-1)!, label, out: {}, changed: changed.filter((id) => tx.objects.has(id)), created: [], removed, ms: elapsed() }, ops.length - 1, ops.length, null)
    } else looks = watching(() => {
      if (body) {
        if (ahead) tx.ahead = new Ahead(tx, (state, who) => new Tx(state, who))
        extra = body(tx, run)
        if (tx.ahead && !tx.ahead.sound()) throw new Undone()
        flush()
      } else
        for (const raw of req.ops!) {
          const d = run(raw)
          results.push({ op: d.op, ...brief(d.out) })
        }
    }).looks()
  } catch (e) {
    if (!req.dryRun && opNames.length) emit({ type: "sync", reason: "rollback" }, from)
    // Algo de lo que se adelantó no ha ido bien: de una en una, y si falla, falla donde toca
    if (tx.ahead && !tx.ahead.sound()) return tally.again++, attempt(from, req, emit, body, false, started)
    const err = e instanceof KultureError ? e : new KultureError("internal", `Fallo interno en la operación: ${(e as Error).message}`, { hint: (e as Error).stack?.split("\n").slice(1, 4).join(" | ") })
    const at = opNames.length
    return { answer: {
      ok: false,
      error: { ...err.toJSON(), ...(body ? {} : { opIndex: at, op: (req.ops![at] as any)?.op }), note: `No se aplicó nada: ${body ? "un guion" : "un lote"} se hace entero o no se hace.` },
      ...(results.length ? { results } : {}),
      ms: elapsed(),
    } }
  }
  const final = (): State => ({ ...tx.state, objects: new Map(tx.objects) }), change = (state: State, label: string): Change => ({ state, label: req.label ?? label, agent, ops: opNames, pieces: [...tx.touched].filter((id) => tx.objects.has(id)) })
  if (known) {
    if (req.dryRun) return { answer: { ...known.answer, ok: true, dryRun: true, ms: elapsed() } }
    return { answer: { ...known.answer, ok: true, ms: elapsed() }, ...(opNames.length || tx.sceneTouched ? { change: change(final(), known.label) } : {}) }
  }
  // Lo que haya quedado igual (pintar cien copias, reflejar una pieza que ya estaba reflejada) se guarda una vez
  for (const o of shareEqual(tx.objects, tx.touched)) tx.objects.set(o.id, o)
  const state = final()
  for (const id of tx.touched) {
    const o = tx.objects.get(id), old = base.objects.get(id)
    if (!o?.modifiers.length || (old && old.mesh === o.mesh && old.modifiers === o.modifiers)) continue
    const t = liveTrouble(state, o)
    if (t) tx.warnings.push(t.warning ?? `Un modificador de "${id}" no se puede hacer ahora y se ve sin él. ${t.error!.message}`)
  }
  const answer: BatchResult = {
    ok: true,
    ...(body ? { ops: opNames.length, ...extra, ...outline(state, tx.touched) } : { results, ...summarizeAll(state, [...tx.touched].flatMap((id) => tx.objects.get(id) ?? []), { max: 60 }) }),
    ...(tx.removed.size ? { removed: idRanges(tx.removed).slice(0, 100) } : {}),
    ...(tx.warnings.length ? { warnings: tx.warnings } : {}),
  }
  // Lo que se ha hecho, sin repetirlo: tres cajas seguidas son «Crear caja»
  const different = [...new Set(labels)], label = `${different.slice(0, 3).join(", ")}${different.length > 3 ? "…" : ""}`
  if (what && looks && elapsed() > WORTH) remember(what, from, looks, { state, touched: [...tx.touched], removed: [...tx.removed], materials: [...tx.materialsTouched], scene: tx.sceneTouched, ops: opNames, label, answer })
  if (req.dryRun) return { answer: { ...answer, dryRun: true, ms: elapsed() } }
  // Sin operaciones también puede haber cambiado algo: la biblioteca de los guiones
  if (!opNames.length && !tx.sceneTouched) return { answer: { ...answer, ms: elapsed() } }
  return { answer: { ...answer, ms: elapsed() }, change: change(state, label) }
}

/** Ayuda generada del registro: familias, y el detalle de una operación o familia cuando se pide. */
export function help(topic?: string) {
  const defs = allOps()
  if (!topic) {
    const families: Record<string, string[]> = {}
    for (const d of defs) (families[d.name.split(".")[0]] ??= []).push(`${d.name}: ${d.summary.split(". ")[0]}`)
    return { families }
  }
  const families = [...new Set(defs.map((d) => d.name.split(".")[0]))], asked = topic.trim().toLowerCase().replace(/[\s-]+/g, "_"), exact = registry.get(asked)
  const family = [asked, asked.replace(/s$/, "")].find((f) => families.includes(f))
  // Una operación, una familia, el nombre suelto de una operación ("bridge") o como la llaman otros programas ("fillet")
  let list = exact ? [exact] : defs.filter((d) => (family ? d.name.split(".")[0] === family : d.name.split(".")[1] === asked.replaceAll("_", "")))
  const other = list.length ? undefined : habitual(asked)
  if (other) list = [other]
  if (!list.length || (!family && list.length > 3))
    throw new KultureError("not_found", list.length ? `"${topic}" lo hacen varias operaciones: ${list.map((d) => d.name).join(", ")}.` : `No hay ayuda para "${topic}".`, {
      hint: `Pide una familia (${families.join(", ")}) o una operación.${list.length ? "" : suggest(topic, [...families, ...defs.map((d) => d.name)])}`,
    })
  // Lo que además existe como modificador, que se rehace solo
  const live = registry.get("modifier.add")?.kinds!.of ?? {}, kind = Object.keys(live).find((k) => k === asked || (list.length === 1 && list[0].name === `mesh.${k}`))
  return {
    ...(other ? { note: `Lo que en otros programas es "${topic}" aquí lo hace ${other.name}.` } : {}),
    ...(kind ? { also: `Como modificador, que se rehace solo si cambia la forma: modifier.add { target, type: "${kind}" }.` } : {}),
    ops: list.map((d) => ({
      op: d.name,
      summary: d.summary,
      params: describeParams(d.params),
      // Con una sola operación, cada clase con lo suyo; en la lista de una familia, solo para qué sirve
      ...(d.kinds ? { [`by ${d.kinds.by}`]: Object.fromEntries(Object.entries(d.kinds.of).map(([k, x]) => [k, d.kinds!.patch || list.length > 1 ? x.does : { does: x.does, params: Object.fromEntries(describeParams(x.params).map(({ name, type, required, default: usual, desc }) => [name, `${type}${required ? ", obligatorio" : ""}${usual !== undefined ? `, ${JSON.stringify(usual)}` : ""}. ${desc}`])), ...(x.examples ? { examples: x.examples.map((e) => ({ op: d.name, ...e })) } : {}) }])) } : {}),
      ...(d.examples?.length ? { examples: d.examples.map((e) => ({ op: d.name, ...e })) } : {}),
    })),
  }
}
