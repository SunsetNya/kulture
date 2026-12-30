// El motor de Kulture: un documento vivo y las siete acciones con las que lo maneja una IA.
//   help · do · ask · look · history · io · session
// El servidor HTTP, el servidor MCP y la línea de comandos son solo puertas a esta clase.

import "./core/maglev.ts"
import "./mesh/manifold.ts"
import { GOBOS } from "./light/pattern.ts"
import { LIQUIDS } from "./ops/fluid.ts"
import { SOFTS } from "./soft/stuffs.ts"
import { FINISH_RULES } from "./draw/finish.ts"
import { PAINT_RULES } from "./draw/paint.ts"
import { LOOK_RULES, SHEET_RULES, WATER_RULES } from "./draw/pens.ts"
import { CLOUD_RULES, SKY_RULES } from "./draw/sky.ts"
import { told } from "./draw/read.ts"
import type { Plate } from "./lab/image.ts"
import { encodePNG } from "./look/png.ts"
import { MOVES } from "./video/moves.ts"
import type { Shot as Take } from "./video/shot.ts"
import { RATE } from "./sound/aac.ts"
import { writeWAV } from "./sound/wav.ts"
import { createRequire } from "node:module"
import { basename, resolve, isAbsolute, join, extname, dirname, relative, sep } from "node:path"
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, statSync, renameSync } from "node:fs"
import "./ops/index.ts"
import { type Box, type Vec3, rv, r3, emptyBox, boxCenter, boxSize, boxUnion, boxValid, m4, v3 } from "./math/vec.ts"
import { addFontDir } from "./mesh/font.ts"
import { Document, UNNAMED, type Obj, type State, descendants, weightOf, evaluatedMesh, gazing, getObject, hasPattern, idOf, isShown, restMesh, shownTriangles, textureMesh, textureTriangles, worldBox, worldMatrix, morphsThrough, uvOf } from "./core/doc.ts"
import { aspectOf, eyeOf, type Eye } from "./core/eye.ts"
import { SEERS, onCamera } from "./core/seers.ts"
import { inLayer, readLayers, sortLayers } from "./core/layers.ts"
import type { Band } from "./io/save.ts"
import { type Around, eyeShape, panoramaXMP, readAround, shapeOf, tagOf } from "./render/around.ts"
import type { Long } from "./render/huge.ts"
import type { Mosaic } from "./render/mosaic.ts"
import type { splitting as Splitting } from "./render/passes.ts"
import type { packScene as PackScene } from "./render/scene.ts"
import type { Stage } from "./render/stage.ts"
import type { Made, Taking } from "./render/stack.ts"
import { MOODS } from "./rig/face.ts"
import { KNOWN as LAYERS, MEANS, SPACES, STYLES, THINGS } from "./sound/design.ts"
import { KINDS as NOISES, STUFF } from "./sound/make.ts"
import { MATTER, SHAPES } from "./sound/matter.ts"
import { RECIPES } from "./sound/recipes.ts"
import { THROUGH } from "./sound/through.ts"
import { VOICES } from "./sound/voices.ts"
import { evalPose, skinMatrices } from "./rig/rig.ts"
import { playPose } from "./rig/play.ts"
import { footwork } from "./rig/plant.ts"
import { morphsAt, skinnedBy, stateAt } from "./rig/bind.ts"
import { findRig } from "./query/rig.ts"
import { alwaysOn, atRest, stateAtTime, timeLength } from "./core/time.ts"
import { filmOf } from "./core/film.ts"
import { forgetAll } from "./core/attic.ts"
import { forgetCommon } from "./core/common.ts"
import { tidy, tidySoon } from "./core/manners.ts"
import { writeKept } from "./core/memo.ts"
import { type Change, attempt, execute, help as opsHelp, settle, viewRecord, type BatchRequest, type KEvent } from "./core/ops.ts"
import { KultureError, suggest } from "./core/errors.ts"
import { keepMadeIn } from "./core/made.ts"
import { gid, nextRev } from "./core/ident.ts"
import { filmed } from "./core/flow.ts"
import { takeFilm } from "./core/take.ts"
import { expandIds, spotLines } from "./core/families.ts"
import { AWAY, Claims, crossed, ownSteps, stepOwn } from "./core/team.ts"
import { restAhead } from "./side/ahead.ts"
import { type Tried, type Variant, bestOf, readVariants, tryVariants, variantBody } from "./script/variants.ts"
import { LOOKS, bakeVolume } from "./volume/recipe.ts"
import { GAS } from "./gas/looks.ts"
import { MOTES } from "./motes/looks.ts"
import type { LookOptions, LookMode } from "./look/render.ts"
import { VIEWS } from "./look/views.ts"
import { FAMILY, FAMILY_ALIAS } from "./guides.ts"
import { FORMULAS } from "./ops/drive.ts"
import { PACE_HELP } from "./core/pace.ts"
import { KINDS, catalogue } from "./script/library.ts"
import { saveProject, type saveProjectSoon, titleOf, loadProject, drawable } from "./io/files.ts"
import type { Gltf } from "./io/gltf-read.ts"
import { lazily } from "./core/lazy.ts"
import { recovered } from "./io/journal.ts"
import { Diary, rescue } from "./side/diary.ts"
import { shotOf } from "./core/collections.ts"
import { writeSafe } from "./io/safe.ts"
import { keepVersion, versionAt, versionsOf } from "./io/versions.ts"
import { export3MF } from "./io/prints.ts"
import { isEvenlyTinted, shapesOBJ, strandsOBJ, shapesPLY, shapesSTL } from "./io/shapes.ts"
import { drawUV } from "./look/flat.ts"
import { islandsOf } from "./mesh/uv.ts"
import type { ExportTexture, GlbMade, GlbOptions } from "./io/glb.ts"
import { unrolled } from "./io/unroll.ts"
import { hexToLinear, linearToSrgb } from "./tex/color.ts"
import { mapsFor } from "./tex/bake.ts"
import { isTextured, prepareTexture, slotMaterials, textureSummary } from "./tex/prepare.ts"
import { isTintedOnly } from "./tex/tinted.ts"
import { type Background, type SceneSettings, type Tone, TONES, parseAspect } from "./core/scene.ts"
import { cutsOf, momentOf } from "./core/marks.ts"
import { graphsOf, spanFor, toldGraph, whoseCurves } from "./query/curves.ts"
import { drawCurves } from "./look/curves.ts"
import { maskGrammar, photoHelp, piecesHelp } from "./tex/grammar.ts"
import { footageHeld, frameAt, frameFile } from "./tex/footage.ts"
import { LIBRARY, addPhotoDir, readFicha } from "./tex/photos.ts"
import { Baker, textureInfo, textureModels, textureSizes, toneOver, bakeInput, LOW_SIZE } from "./tex/baker.ts"
import { atlasOf } from "./tex/atlas.ts"
import type { BakeMap } from "./tex/types.ts"
import type { BakeInput } from "./tex/bake.ts"
import { presetList } from "./tex/presets.ts"
import { alsoCalled, normalizeColor } from "./core/schema.ts"
import { Shelf } from "./server/shelf.ts"
import { edgeBytes, shapeBytes, skinBytes, uvBytes } from "./server/shapes.ts"
import type { Filmed } from "./video/answer.ts"
import type { Order } from "./video/shoot.ts"
import { CLEAN, QUALITY, STILL, type EnvMap, type Renderer, type RenderOutcome, type RenderQuality, type DevelopSettings } from "./render/types.ts"
import type { Gaze } from "./core/gaze.ts"
import type { Glimpse, LiveView } from "./render/live.ts"
import type { Shutter } from "./render/shutter.ts"
import { makeToner } from "./render/tone.ts"
import { FORMATS, READABLE, readImage } from "./io/image.ts"
import { resized } from "./ref/picture.ts"
import { boxIn, openImage, referenceOf } from "./ref/reference.ts"
import type { Comparison, Shot } from "./ref/report.ts"
import { askReference } from "./ref/ruler.ts"
import { compareSheet, referenceSheet } from "./ref/sheet.ts"

const stepsLater = lazily(import.meta.url)<typeof import("./lab/steps.ts")>("./lab/steps.ts")
const titlesLater = lazily(import.meta.url)<typeof import("./video/titles.ts")>("./video/titles.ts")
const trackLater = lazily(import.meta.url)<typeof import("./sound/track.ts")>("./sound/track.ts")
const soundLater = lazily(import.meta.url)<typeof import("./sound/drawn.ts")>("./sound/drawn.ts")
const motionLater = lazily(import.meta.url)<typeof import("./query/motion.ts")>("./query/motion.ts")
const captureLater = lazily(import.meta.url)<typeof import("./tex/capture.ts")>("./tex/capture.ts")
const gasSmall = lazily(import.meta.url)<typeof import("./gas/small.ts")>("./gas/small.ts")
const askLater = lazily(import.meta.url)<typeof import("./query/ask.ts")>("./query/ask.ts")
const host = lazily(import.meta.url)<typeof import("./script/host.ts")>("./script/host.ts")
const renderLater = lazily(import.meta.url)<typeof import("./look/render.ts")>("./look/render.ts")
const glb = lazily(import.meta.url)<typeof import("./io/glb.ts")>("./io/glb.ts")
const libraryLater = lazily(import.meta.url)<typeof import("./io/library.ts")>("./io/library.ts")
const reportLater = lazily(import.meta.url)<typeof import("./ref/report.ts")>("./ref/report.ts")

/** Lo que admite cada acción de io. */
const IO_PARAMS: Record<string, string[]> = {
  save: ["file"], open: ["file", "version", "force"], new: ["name", "force"], recover: ["id", "step", "steps", "drop", "force"], versions: ["file"], export: ["format", "file", "objects", "textureSize", "textures", "uv", "fps", "lights", "compress", "variants", "attributes", "clip", "view"],
  capture: ["target", "from", "faces", "size", "reach", "cut", "shade", "file"],
  library: ["query", "kind", "limit", "preview"], fetch: ["id", "name", "kind", "resolution"],
}
/** Lo que se ve en la lámina de una foto. */
const CUT_SHEET = ["la foto, con su cuadrícula de 0 a 1", "el sujeto, tal como se ha separado del fondo; con número, las zonas dudosas (naranja: tomada por sujeto; azul: por fondo)"]
/** Con qué se distingue a cada agente en el visor: un color y una figura básica, por orden de llegada. */
const AGENT_COLORS = ["#7ee2a8", "#a88beb", "#f2a98a", "#74c8f0", "#efc865", "#ef8cb6", "#5fd6cb", "#f0837c", "#b9d96c", "#8fa4f6", "#d68fe6", "#d9b48f"]
export const AGENT_SHAPES = ["cube", "pyramid", "sphere", "ring", "cylinder", "gem", "capsule", "cone"]

/** Una imagen hecha: lo que se ve en ella, en números, y cómo contarla en el visor. */
export type Picture = { png: Buffer; info: Record<string, unknown>; what: string }
/** Lo que el visor necesita para dibujar unos objetos, y de qué objeto sale cada textura que pedirá después. */
export type Records = { objects: Record<string, any>[]; textures: [key: string, id: string][]; /** Falta de qué color y con qué texturas va cada pieza: se pide después (`dress`). */ bare?: boolean }
export type Trial = { doc: number; list: Variant[]; best?: string | undefined }
/** `do` ya hecho y sin guardar. `into`: qué parte de la respuesta es la del lote que se guarda (con variantes, la que se queda). */
export type Plan = { answer: Record<string, any>; change?: Change; into?: "answer" | "kept"; trial?: Trial; sheet?: { png: Buffer; what: string } }
export type DoRequest = BatchRequest & { script?: unknown; library?: unknown; args?: unknown; look?: unknown; variants?: unknown; ask?: unknown; keep?: unknown }
type Live = (e: KEvent, state: State) => void
/** Cómo quedó una cámara con foto al compararla. La foto y el estado, por su número, que vale en cualquier hilo; `stamp`: cuándo, para saber cuál es la última. */
export type Mark = { photo: number; state: number; score: number; before?: number | undefined; stamp: number }

/** Sin noticias del puente durante este rato, su programa se ha cerrado de golpe. Él avisa cada 45 segundos. */
const SILENCE = 150_000
export type Agent = { name: string; color: string; shape: string; ops: number; lastSeen: number; /** Cuándo ha dicho su puente que sigue ahí, aunque no pida nada. */ heard?: number; current: string | null; focus: Vec3 | null }

export const CONVENTIONS = {
  units: "metros",
  axes: "Z arriba; -Y es el frente del modelo; +X es la derecha en la vista frontal (la izquierda anatómica de un personaje que mira al frente)",
  angles: "grados",
  ids: "cada objeto tiene un id legible que sale de su nombre; úsalo para referirte a él",
  regions: "las caras tienen regiones con nombre (top, side, cuello.side...); úsalas en `faces` en vez de índices",
  batches: "do aplica un lote o un guion entero, o nada; dryRun lo prueba sin tocar el documento",
}

/** Otros nombres con los que se piden algunos temas de la ayuda. */
/** Un dedo entero, para copiar y adaptar (help { topic: "hands" }). test/unas.test.ts lo ejecuta. */
const FINGER = `// Un índice algo doblado, de pie sobre el origen: el dorso mira a -Y y se dobla hacia +Y. Todo en mm hasta el final
const { doblez = [14, 22, 12], g = 1, L = [44, 25, 24] } = args
const mm = (v) => v * 0.001, dir = (a) => [0, sin(rad(a)), cos(rad(a))], dorso = (a) => [0, -cos(rad(a)), sin(rad(a))]
const a1 = doblez[0], a2 = a1 + doblez[1], a3 = a2 + doblez[2], d1 = dir(a1), d2 = dir(a2), d3 = dir(a3), n1 = dorso(a1), n2 = dorso(a2), n3 = dorso(a3)
const m = [0, 0, 0], pip = m + d1 * L[0], dip = pip + d2 * L[1], n12 = norm(n1 + n2), n23 = norm(n2 + n3)
const filas = [ // punto, medio ancho, dorso, palma, hacia dónde mira el dorso, cuadrado
  [m, 8.6, 7, 8.4, n1, 0.05], [m + d1 * L[0] * 0.3, 9, 7.6, 9.2, n1, 0.1], [m + d1 * L[0] * 0.58, 8.7, 7.3, 8.8, n1, 0.15], [pip - d1 * 6.5, 8.9, 7.3, 7.9, n1, 0.25],
  [pip + n12 * 0.9, 9.1, 7, 7.2, n12, 0.3], [pip + d2 * 6, 8.5, 6.9, 7.4, n2, 0.22], [pip + d2 * L[1] * 0.5, 8.1, 6.5, 7.9, n2, 0.12], [dip - d2 * 5, 7.9, 6.2, 6.9, n2, 0.2],
  [dip + n23 * 0.4, 8, 5.9, 6.4, n23, 0.25], [dip + d3 * L[2] * 0.27, 7.75, 5.5, 6.9, n3, 0.12], [dip + d3 * L[2] * 0.52, 7.7, 5, 7.3, n3, 0.08], [dip + d3 * L[2] * 0.7 - n3 * 0.2, 7.5, 4.6, 7, n3, 0.05], [dip + d3 * (L[2] - 4.6) - n3 * 0.5, 6.7, 3.8, 6.1, n3, 0]]
const col = (k) => filas.map((f) => f[k] * g * 0.001)
const dedo = clay.create("dedo", { resolution: args.resolution ?? 300, blend: 0, parts: [{ name: "indice", shape: "limb", path: filas.map((f) => mm(f[0])), radius: col(1), front: col(2), back: col(3), facing: filas.map((f) => f[4]), square: filas.map((f) => f[5]), ends: [0.004, 0.0046] }] })
clay.bake(dedo, {})
material.create("una", { preset: "nail" })
mesh.nail({ on: dedo, at: mm(dip + d3 * L[2] * 0.55 + n3 * 6), along: d3, out: n3, name: "una-dedo", material: "una" })
// Piel: la base, el rojo de la yema y los nudillos, y las arrugas que cruzan cada articulación
const lado = [1, 0, 0], en = (p) => onto(dedo, mm(p), { local: true }), mancha = (p, r, soft = 1) => ({ spot: { at: en(p), radius: r * 0.001, soft } })
const arrugas = (p, r, size, seed) => ({ and: [mancha(p, r, 0.75), { noise: { size, octaves: 2, type: "ridged", stretch: 7, along: lado, warp: 0.25, seed }, levels: [0.42, 0.95] }] })
material.create("piel", { preset: "skin" })
layer.add("piel", { name: "rojo", blend: "multiply", amount: 0.45, set: { color: "#f1aea4" }, mask: { or: [mancha(dip + d3 * L[2] * 0.7 - n3 * 7, 12), mancha(pip + n12 * 8, 11), mancha(dip + n23 * 6, 7)] } })
layer.add("piel", { name: "arrugas", set: { height: -0.00034 }, mask: { or: [arrugas(pip + n12 * 8, 10.5, 0.0023, 3), arrugas(dip + n23 * 6, 7.5, 0.0017, 5)] } })
material.assign(dedo, { material: "piel" })`

const SAME: [RegExp, string][] = [
  [/^(view.?layers?|render.?layers?|capas?|composit(e|ing|or)|composici[oó]n|shadow.?catchers?|catchers?|holdouts?|mattes?|visibility|visible.?to|visibilidad|ray.?visibility|transparen(t|cy|cia|te)|alpha|light.?(groups?|mix(er)?)|grupos? de luces|mezclar? (las )?luces|relight(ing)?)$/, "layers"],
  [/^(aovs?|render.?passes|cryptomattes?|pases?|z.?depth)$/, "passes"],
  [/^(hand|manos?|fingers?|dedos?|(finger|toe)?nails?|uñas?|foot|feet|pies?|claws?|garras?|skin|piel)$/, "hands"],
  [/^(aerial|drift|ventisca|spindrift|bruma|fog|niebla|haze|mist|smoke|humo|fire|fuego|flames?|llamas?|explosions?|explosi[oó]n(es)?|gas|clouds?|steam|volumetrics?|god ?rays)$/, "air"],
  [/^(particles?|part[ií]culas?|emitters?|emisor(es)?|particle.?(systems?|emitters?)|motes?|motas?|sparks?|chispas?|embers?|brasas?|ash|ceniza|rain|lluvia|snow(fall|ing)?|nevada|(falling.?)?leaves|hojas|petals?|p[eé]talos?|fireflies|luci[eé]rnagas?|confetti|confeti|debris|escombros)$/, "particles"],
  [/^(flip_?books?|sprite_?sheets?|sprites?|hojas? de fotogramas|texture_?sheets?)$/, "video"],
  [/^(timeline|motion|movement|animations?|animate|time|keyframes?|tween(ing)?|movimiento|animaci[oó]n|tiempo)$/, "animation"],
  [/^(drivers?|formulas?|f[oó]rmulas?|cuentas?|reckon)$/, "formulas"],
  [/^(ease|eas(ing|ings|es)|curves?_?ease|f-?curves?|graph_?editor|ritmos?|bezier_ease|interpolation)$/, "easing"],
  [/^(act|actor|actuar|walk(ing)?|andar|carry(ing)?|coger|llevar|reach(ing)?|locomotion|navigation|choreography|perform(ance)?|sit(ting)?|sentar(se)?|stand(ing)?|jump(ing)?|saltar|danc(e|ing)|bailar|lie|tumbar(se)?|acostar(se)?|crouch|agachar(se)?|wav(e|ing)|saludar|clap(ping)?|aplaudir)$/, "acting"],
  [/^(gobos?|ies|patterns?|dibujos?|persianas?|blinds|shadows?|sombras?)$/, "lights"],
  [/^(clothes|clothing|ropa|garments?|prendas?|dress(ing)?|vestir|vestidos?|outfits?|wear|wardrobe|camisetas?|pantal[oó]n(es)?|faldas?|chaquetas?)$/, "clothes"],
  [/^(uvs?|unwrap(ping)?|desplegar|desplegado|seams?|costuras?)$/, "unwrap"],
  [/^(liquids?|l[ií]quidos?|fluids?|water|agua|fill|llenar|drinks?|bebidas?|dew|condensation|condensaci[oó]n|droplets?|drops|gotas?|roc[ií]o|wet|mojado)$/, "liquids"],
  [/^(physics|f[ií]sica|rigid_?bod(y|ies)|joints?|hinges?|bisagras?|chains?|cadenas?|ropes?|cuerdas?|break(ing)?|roturas?|romper|shatter(ing)?|fractures?|collisions?|choques?|caer|kick|push)$/, "physics"],
  [/^(soft|soft_?bod(y|ies)|blandos?|jelly|gelatina|flags?|banderas?|wind|viento)$/, "soft"],
  [/^(title|titles|r[oó]tulos?|subtitles?|subt[ií]tulos?|captions?|credits?|cr[eé]ditos|text_?overlay|karaoke)$/, "titles"],
  [/^(sfx|(sound|audio)[ ._-]?(design|effects?|fx|layers?)|efectos? de sonido|foley[ ._-]?design|synth(esi[sz]er)?)$/, "sfx"],
  [/^(sounds?|sonidos?|audio|music|m[uú]sica|foley|noises?|ruidos?|voice|voz|mix(er|ing)?)$/, "sound"],
  [/^(faces?_?rig|caras?|expressions?|expresi[oó]n(es)?|emotions?|moods?|talk(ing)?|speak(ing)?|speech|lip_?-?sync|hablar|habla|blink(ing)?|smile)$/, "face"],
  [/^(characters?|personajes?|skeletons?|esqueletos?|rigging|poses?|bones?|huesos|gestures?|gestos)$/, "characters"],
]

// Lo que se usa de vez en cuando se carga entonces
const load = lazily(import.meta.url), fbxOut = load<typeof import("./io/fbx-out.ts")>("./io/fbx-out.ts"), usdOut = load<typeof import("./io/usd.ts")>("./io/usd.ts"), meshOut = load<typeof import("./io/mesh-out.ts")>("./io/mesh-out.ts"), bvhOut = load<typeof import("./io/bvh.ts")>("./io/bvh.ts")

type CaptureStep = Required<Pick<DoRequest, "label" | "ops">>
const CAPTURE_SIZES = [256, 512, 1024, 2048, 4096, 8192], BAD_CAPTURE_SIZE = "`size` es el lado de las imágenes: 256, 512, 1024, 2048, 4096 u 8192."
const badCapture = (path: string, why: string, hint?: string): never => { throw new KultureError("bad_params", why, { path, ...(hint ? { hint } : {}), example: { action: "capture", target: "cabeza-ligera", from: ["cabeza"], size: 2048 } }) }
/** Lo que toda captura tiene que decir. */
function askedToCapture(req: Record<string, any>): void {
  if (typeof req.target !== "string") badCapture("target", "Falta `target`: la malla ligera que se va a quedar con el detalle.")
  if (req.from === undefined) badCapture("from", "Falta `from`: de qué pieza o piezas finas sale el detalle.")
}

export class Kulture {
  doc = new Document()
  /** De qué archivo es cada documento: ahí se guarda si no se dice otro. `state`: lo que hay escrito en él, si se sabe. */
  readonly homes = new WeakMap<Document, { file: string; state: State | null; /** La fecha que tenía el archivo entonces. */ stamp?: number }>()
  /** Lo que se va a pisar al guardar en ese archivo sin haberlo visto: lo que otro ha escrito en él, o un proyecto distinto con el mismo nombre. */
  strange(file: string, doc = this.doc): string[] {
    const now = statSync(file, { throwIfNoEntry: false })?.mtimeMs, home = this.homes.get(doc), own = home?.file === file
    if (now === undefined || (own && (home.stamp === undefined || home.stamp === now))) return []
    return [`${own ? `"${basename(file)}" ha cambiado en el disco desde que se abrió aquí (otro programa, u otro Kulture)` : `Ya había otro proyecto en "${basename(file)}"`}, y se ha guardado encima. Lo que había queda como versión 1: io { action: 'open', file: '${basename(file)}', version: 1 }.`]
  }
  agents = new Map<string, Agent>()
  /** Lo que cada agente tiene reservado. */
  claims = new Claims((name) => this.isHere(name))
  private isHere = (name: string): boolean => Date.now() - (this.agents.get(name)?.lastSeen ?? 0) < AWAY
  /** ¿Está conectada? Quien viene por el puente, mientras su programa siga abierto; quien llama por su cuenta, un rato desde la última vez. */
  private present = (a: Agent | undefined): boolean => !!a?.lastSeen && (a.heard ? Date.now() - Math.max(a.heard, a.lastSeen) < SILENCE : Date.now() - a.lastSeen < AWAY)
  /** Las que el visor cree que están. */
  private inView = new Set<string>()
  root: string
  private listeners = new Set<(e: KEvent) => void>()
  private eventId = 0
  /** Cambia cada vez que se arranca: un visor que seguía abierto sabe así que lo que tenía ya no vale. */
  private born = Date.now()
  /** Últimos eventos, para que un visor que se conecta tarde vea la actividad reciente. */
  feed: KEvent[] = []
  /** Objetos por versión de geometría (también los provisionales de un lote en curso). Un esqueleto, con su estado: al moverse cambia los gestos de otros. */
  private geometry = new Map<string, { o: Obj; state?: State }>()
  lastLook: { agent: string; png: Buffer; id: number; doc: number } | null = null
  /** El trazador (se crea la primera vez que alguien pide un render) y sus trabajos. */
  private renderer: Renderer | null = null
  /** La vista en directo con la luz de verdad: guarda puesta la escena de una mirada a la siguiente. */
  private window: LiveView | null = null
  /** Los encargos largos: imágenes por capas (src/render/stack.ts) y enormes (huge.ts). */
  private readonly longs = new Map<string, Long>()
  private renderJobs = new Map<string, { /** Es una capa de ese trabajo: la guarda él. */ stack?: string; written?: (png: Buffer) => Buffer; /** Cómo se guarda, si no es en un PNG corriente, y mientras se escribe. */ keep?: Keeper; writing?: Promise<number>; /** Los pases: en qué archivo y qué hay en ellos. */ passes?: Record<string, unknown>; agent: string; file: string; seq: number; document: string; camera: unknown; lights: number; air: object[]; packWarnings: string[]; time?: number; shutter?: number; done: Promise<RenderOutcome>; saved: boolean; against?: { state: State; camera: Obj; look: DevelopSettings } }>()
  /** Horneado de texturas para el visor, y los objetos (con su estado) de cada clave de textura pedible. */
  private baker = new Baker()
  private texObjects = new Map<string, { obj: Obj; state: State }>()
  /** Lo guardado en proyectos/, para el visor, y los últimos proyectos que alguien ha mirado en él. */
  shelf: Shelf
  looked = new Map<string, { name: string; state: State }>()
  /** Estado del último render (lo enseña el panel del visor). */
  lastRender: { job: string; agent: string; document: string; status: string; samples: number; of: number; seconds: number; saved?: string; /** Es un vídeo: `samples` y `of` son fotogramas. */ video?: true } | null = null
  /** Los vídeos que se están rodando y los últimos hechos. */
  private films = new Map<string, Filmed>()
  private filmCount = 0

  constructor(root: string) {
    this.root = root
    this.shelf = new Shelf(root)
    addFontDir(join(root, "proyectos", "fuentes"))
    addPhotoDir(join(root, "proyectos"))
    keepMadeIn(join(root, ".kulture", "hecho"))
  }

  // ------------------------------------------------------------------ eventos

  on(fn: (e: KEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private kept: Diary | null = null
  /**
   * Para quien usa el motor en un guion, sin servidor: desde aquí, cada paso queda apuntado en el disco, y si el guion se cae se recupera con
   * io { action: "recover" }. El servidor ya lo hace solo. Devuelve el diario, que `close` cierra.
   */
  keepDiary(): Diary {
    if (this.kept) return this.kept
    this.kept = new Diary(this)
    // Un guion que acaba sin ceder el turno no le ha dejado escribir: se guarda entero en proyectos/autoguardado/
    const { kept } = this
    process.once("exit", () => { if (this.kept === kept && this.doc.isDirty() && !kept.upToDate) try { saveProject(this.doc, this.path(`autoguardado/${this.doc.name}-guion.kulture.json`, "")) } catch { /* Sin sitio o sin permiso */ } })
    return kept
  }
  private emit(e: KEvent, state?: State): void {
    this.kept?.touch()
    const { event, textures } = this.recorded(e, state, this.watched)
    this.publish(event, state, textures)
  }
  /** ¿Hay alguien mirando? */
  get watched(): boolean {
    return this.listeners.size > 0
  }

  /** Un suceso con lo que hace falta para dibujar lo que cambia. Cuesta (hay que evaluar texturas): sin nadie mirando, solo los nombres. `carried`: lo que se mueve con ello, que también hay que dibujar otra vez. */
  recorded({ changed, carried, ...event }: KEvent, state: State | undefined, watched: boolean): { event: KEvent; textures: Records["textures"] } {
    if (!state || !Array.isArray(changed)) return { event, textures: [] }
    return gazing(state, () => {
      const objects = (watched && carried ? [...new Set([...changed as string[], ...(carried as () => string[])()])] : changed as string[]).map((id) => (watched ? viewRecord(state, state.objects.get(id)!) : { id }))
      return { event: { ...event, objects }, textures: watched ? this.textured(state, objects) : [] }
    })
  }

  publish(e: KEvent, state?: State, textures: Records["textures"] = []): void {
    const ev: KEvent = { ...e, id: ++this.eventId, doc: this.doc.uid, time: Date.now() }
    if (state && this.watched && Array.isArray(ev.objects)) this.recall(state, (ev.objects as { id: string }[]).map((r) => r.id), textures)
    // De lo reciente se guarda lo que se lee: los pasos y los avisos, no cada operación ni cada muestra de un render
    if (ev.type !== "op" && ev.type !== "sync" && !(ev.type === "render" && ev.samples)) this.feed.push(ev)
    if (this.feed.length > 200) this.feed.shift()
    for (const fn of this.listeners) fn(ev)
  }

  /**
   * Añade a los registros del visor los datos de textura de los objetos con capas: el color y el brillo medios de cada ranura
   * (lo que pinta mientras llega la imagen; las copias parecidas comparten los de una), la clave (cambia cuando cambia
   * su aspecto), qué mapas tiene y a qué tamaño hornearlos. Devuelve de qué objeto sale cada clave.
   */
  private textured(state: State, records: Record<string, unknown>[]): Records["textures"] {
    const list = records.flatMap((rec) => {
      const o = state.objects.get(rec.id as string)
      return o?.mesh && isTextured(state, o) ? [{ rec, o }] : []
    })
    if (!list.length) return []
    // El color de mientras llega la textura se saca con unos pocos puntos y sin el desgaste de los cantos, que apenas lo mueve y es casi todo lo que cuesta. En una
    // escena de miles de piezas, con menos: si no, abrirla son quince segundos de más
    const points = Math.round(Math.min(600, Math.max(160, 8000 / list.length))), out = new Map<string, string>(), sizes = textureSizes(state), models = textureModels(state, list.map((x) => x.o))
    for (const { rec, o: own } of list) {
      const o = models.get(own.id)!, info = textureInfo(state, o)!, tone = toneOver(state, own, o)
      rec.tints = textureSummary(state, o, points, true).slots.map((s) => ({ color: tone ? toned(s.color, tone) : s.color, metallic: r3(s.metallic), roughness: r3(s.roughness) }))
      if (tone) rec.tone = tone.map(r3)
      rec.tex = { ...info, size: sizes.get(o.id) ?? LOW_SIZE, low: LOW_SIZE }
      out.set(info.key, o.id)
    }
    return [...out]
  }

  /** Cómo se dibuja todo lo de un estado. En una escena enorme, primero solo qué hay y dónde está: así se ve en un momento, y los colores llegan después. */
  records(state: State): Records {
    return gazing(state, () => this.told(state))
  }
  private told(state: State): Records {
    const objects = [...state.objects.values()].map((o) => viewRecord(state, o)), dressed = [...state.objects.values()].filter((o) => o.mesh && isTextured(state, o))
    if (dressed.length > 300 || dressed.reduce((n, o) => n + o.mesh!.nf, 0) > 6e5) return { objects, textures: [], bare: true }
    return { objects, textures: this.textured(state, objects) }
  }
  /** Lo que le faltaba: los colores medios y las texturas de cada pieza. */
  dress(state: State): Records {
    const objects = [...state.objects.values()].filter((o) => o.mesh && isTextured(state, o)).map((o): Record<string, any> => ({ id: o.id }))
    return { objects, textures: gazing(state, () => this.textured(state, objects)) }
  }
  viewDress(state: State, { objects, textures }: Records = this.dress(state)) {
    this.recall(state, [], textures)
    return { pieces: objects }
  }

  /** Tiene a mano lo que el visor va a pedir enseguida: las formas de unos objetos y con qué hornear sus texturas. */
  private recall(state: State, ids: Iterable<string>, textures: Records["textures"], whole = false): void {
    for (const id of ids) this.remember(state.objects.get(id), whole ? state : undefined)
    for (const [key, id] of textures) {
      this.texObjects.delete(key)
      this.texObjects.set(key, { obj: state.objects.get(id)!, state })
      // Las de esta escena caben todas, y algo de las de antes: con menos, media habitación se quedaba sin sus texturas
      while (this.texObjects.size > Math.max(600, 1.25 * textures.length)) this.texObjects.delete(this.texObjects.keys().next().value!)
    }
  }
  private drawn(state: State, { objects, textures }: Records): Record<string, any>[] {
    this.recall(state, state.objects.keys(), textures, true)
    return objects
  }

  /** Que el visor vuelva a pedirlo todo. */
  resync(reason: string): void {
    this.emit({ type: "sync", reason })
  }

  /** Al cambiar de documento, las formas del anterior no se guardan para el visor: solo las del nuevo y las de los proyectos que se miran. */
  private leaveOld(): void {
    const live = new Set([this.doc.state, ...[...this.looked.values()].map((d) => d.state)].flatMap((s) => [...s.objects.values()]))
    for (const [key, { o }] of this.geometry) if (!live.has(o)) this.geometry.delete(key)
    for (const [key, { obj }] of this.texObjects) if (!live.has(obj)) this.texObjects.delete(key)
  }

  private remember(o: Obj | undefined, state?: State): void {
    if (!o || (o.kind !== "mesh" && o.kind !== "rig" && o.kind !== "volume" && o.kind !== "particles")) return
    const key = `${o.id}@${o.meshRev}`
    this.geometry.delete(key)
    this.geometry.set(key, { o, ...(state && o.kind === "rig" ? { state } : {}) })
    if (this.geometry.size > 4000) this.geometry.delete(this.geometry.keys().next().value!)
  }

  agent(name: string): Agent {
    const key = (name || "ia").slice(0, 40)
    let a = this.agents.get(key)
    const was = this.present(a)
    if (!a) {
      // El motor también abre documentos, en su propio nombre: no gasta un color
      const n = this.agents.size - (this.agents.has("kulture") ? 1 : 0)
      a = { name: key, color: AGENT_COLORS[n % AGENT_COLORS.length], shape: AGENT_SHAPES[n % AGENT_SHAPES.length], ops: 0, lastSeen: Date.now(), current: null, focus: null }
      this.agents.set(key, a)
    }
    a.lastSeen = Date.now()
    // Acaba de llegar, o vuelve: que se vea ya, aunque aún no haya tocado nada
    if (!was) this.tellPresence(a)
    return a
  }
  private tellPresence(a: Agent): void {
    if (this.present(a)) this.inView.add(a.name)
    else this.inView.delete(a.name)
    this.emit({ type: "agent", agent: this.card(a) })
  }
  /** El puente de una IA dice que su programa sigue abierto. No cuenta como que haya pedido algo: lo que tenga reservado caduca igual. */
  stillHere(name: string, client?: string): void {
    const own = client ? this.nameFor(name, client) : name.slice(0, 40), a = this.agents.get(own), was = this.present(a)
    // Un motor recién arrancado no la conoce: se ha cambiado de versión con ella delante
    const now = a ?? this.agent(own)
    if (!now.lastSeen) now.lastSeen = Date.now()
    now.heard = Date.now()
    if (a && !was) this.tellPresence(now)
  }
  /** Las que ya no están sin haberse despedido: se cayó su programa, o hace rato que no llaman. */
  missing(): void {
    for (const name of this.inView) { const a = this.agents.get(name); if (a && !this.present(a)) this.tellPresence(a) }
  }

  // ------------------------------------------------------------------ las siete acciones

  help(topic?: string | string[] | { topic?: string | string[] }): Record<string, any> {
    // Hay quien pasa el objeto entero, como en las demás acciones
    if (topic && typeof topic === "object" && !Array.isArray(topic)) topic = topic.topic
    // Varios de una vez: { topic: ["mesh.loft", "clay", "script"] } o "mesh.loft, clay". Uno que no exista no estropea los demás
    const many = (Array.isArray(topic) ? topic : typeof topic === "string" && topic.includes(",") ? topic.split(",") : []).map((t) => String(t).trim()).filter(Boolean)
    if (many.length > 1) {
      const one = (t: string): unknown => { try { return this.help(t) } catch (e) { if (e instanceof KultureError) return { error: e.toJSON() }; throw e } }
      return { topics: Object.fromEntries([...new Set(many)].slice(0, 40).map((t) => [t, one(t)])) }
    }
    if (Array.isArray(topic)) topic = many[0]
    if (!topic || typeof topic !== "string")
      return {
        kulture: "Modelado 3D y animación para IAs. Acciones: help, do, ask, look, render, history, io, session.",
        conventions: CONVENTIONS,
        workflow: [
          "1. session { agent } para presentarte (opcional: te da un color en el visor y dice quién más hay). Con otros en el mismo documento, session { reserve: ['personaje'] } antes de tocarlo. help { topic: 'team' }.",
          "2. do { script } para crear y editar: un guion con variables, bucles y funciones (help { topic: 'script' }); o do { ops: [...] } para pocas cosas sueltas. Con look: true la imagen llega en la misma respuesta.",
          "3. look {} para ver el resultado (hoja de 4 vistas) y ask { what: 'scene' } para medirlo en números.",
          "4. Acabado: material.create { preset, wear, dirt } o capas con layer.add; scene.studio monta fondo, luces y cámara; render {} da la imagen final.",
          "5. Para que algo se mueva (una puerta, una cámara, una luz que se enciende): anim.tween, anim.path y anim.hold; look { times: 6 } lo enseña y ask { what: 'motion' } dice qué falla. help { topic: 'animation' }. Y en vídeo, render { video: true }: help { topic: 'video' }. Un personaje: rig.create con plantilla ajustada a la malla, rig.pose con intenciones (aim, reach) y anim.key; los gestos de la cara, con morph.make. help { topic: 'characters' }. Y que haga cosas (ir a un sitio, coger algo y llevarlo, mirar, señalar), con una orden cada una: anim.walk, anim.carry, anim.pose. help { topic: 'acting' }.",
          "6. ¿Hay una foto o un dibujo de lo que se pide? camera.match { image, view: 'front', height: 0.9 } la engancha a una cámara, y look { compare: true } dice en centímetros qué sobra, qué falta y qué operación lo arregla. help { topic: 'reference' }.",
          "¿Dudas entre varios valores? do { script, variants: [{ name, args }, …] } los prueba sin tocar la escena y los enseña juntos. help { topic: 'variants' }.",
          "7. Antes del render bueno, ask { what: 'critique' }: qué delata a la imagen (cantos vivos, materiales lisos, cosas que flotan…), con la operación que lo arregla.",
          "8. history { action: 'undo' } si algo salió mal; io { action: 'export', format: 'glb' } al terminar.",
          "Las copias salen juntas en las respuestas, con sus ids en un rango: 'roca.2..300' (o 'roca.*') vale después como objetivo. help { topic: 'copies' }.",
        ],
        approaches: {
          duro: "Objetos, armas, armaduras, máquinas, edificios: figuras básicas (mesh.box, mesh.cylinder, mesh.lathe, mesh.tube...), edición (mesh.extrude, mesh.inset, mesh.slice, mesh.loopcut, mesh.transform), mesh.bridge para cuellos, asas y agujeros pasantes, booleanas para taladrar, ranurar y fundir piezas (mesh.boolean), mesh.imprint para grabar o resaltar textos, logotipos y juntas, y bisel para matar los cantos vivos (mesh.bevel). Todo eso existe también como modificador, que se cambia después sin rehacer nada, y hay más: repetir, doblar, pegar a otra superficie, hacer rejas (help { topic: 'modifier' }). mesh.remake cambia las medidas de una figura ya hecha.",
          componentes: `Muebles y piezas ya hechos, a tamaño real y con parámetros, en una orden: component.create { kind: 'chair', args: { slats: 5 }, at }. Hay ${KINDS.join(", ")}. Y los tuyos: un guion con sus parámetros que se queda en la escena y se rehace al cambiarlos. help { topic: 'component' }.`,
          curvas: "Lo que va por una línea (cables, raíles, molduras, vallas, cadenas, correas, trenes): curve.create le pone nombre a la línea y tubos, perfiles, filas, piezas dobladas y movimientos la siguen aunque cambie. help { topic: 'curve' }.",
          organico: "Cuerpos, caras, criaturas: clay.create con piezas que se funden (elipsoides, cápsulas...) y mirror: 'x'; se ajusta con clay.add / clay.update; clay.bake la convierte en malla y sculpt.stroke / sculpt.grab añaden el detalle. Cada pieza de arcilla queda como región para asignar materiales. Dedos, brazos, piernas y cuellos, con la forma `limb`: plana por un lado y llena por el otro. Una mano o un pie que se vaya a ver de cerca: help { topic: 'hands' }.",
          animacion: "Esqueleto y animación sin ángulos ni pesos a mano: rig.create { template: 'biped' | 'quadruped' | 'chain', fit, bind } se ajusta a la malla y deduce los pesos; rig.pose posa con intenciones (aim, aimAt, rotate en ejes del mundo, reach con pole); rig.flip voltea una pose; anim.create y anim.key ponen poses clave en el tiempo y anim.plant clava los pies al suelo; morph.make y morph.set, gestos. look { anim } lo enseña en fotogramas. help { topic: 'characters' }. Lo que no es un personaje se mueve sin esqueleto: help { topic: 'animation' }.",
          biblioteca: "Muebles, plantas, objetos y materiales ya hechos y de uso libre: io { action: 'library', kind: 'model', query: 'armchair' } los enseña con su medida, io { action: 'fetch', id } descarga y object.import(id, { at }) los pone. Ahorra modelar lo que no es el protagonista. También importa un .glb, .gltf, .obj o .stl tuyo.",
          acabado: "Materiales con capas (material.create { preset, wear, dirt }, layer.add), luces y cámara (scene.studio lo monta todo) y la imagen final con render {}. help { topic: 'materials' | 'masks' | 'lights' | 'render' }.",
        },
        ...opsHelp(),
        more: "help { topic: ['mesh.loft', 'clay', 'script'] } trae varios temas de una vez: pide juntos los que vayas a usar. help { topic: 'mesh' } lista una familia con sus parámetros; help { topic: 'mesh.extrude' } una operación; help { topic: 'script' | 'component' | 'copies' | 'curve' | 'modifier' | 'faces' | 'edges' | 'physics' | 'soft' | 'clothes' | 'liquids' | 'particles' | 'air' | 'materials' | 'photos' | 'unwrap' | 'masks' | 'pieces' | 'presets' | 'lights' | 'render' | 'passes' | 'video' | 'reference' | 'animation' | 'characters' | 'acting' | 'face' | 'hands' | 'sound' | 'titles' | 'look' | 'ask' | 'history' | 'io' } el resto.",
      }
    const guides: Record<string, unknown> = {
      script: host().scriptHelp(),
      variants: {
        summary: "Probar varias versiones de lo mismo en una llamada, sin tocar la escena, y quedarse con una. Mejor que adivinar un número: se ven juntas, con el mismo encuadre y con sus medidas.",
        how: [
          "do { script, variants: [{ name, args }, …] }: el guion común usa args.x y cada variante da los suyos. También { name, ops } (operaciones que se añaden) o { name, script } (un guion propio). De 2 a 12.",
          "ask: { what: 'compare' } puntúa el parecido con la foto de una cámara, recolocándola en cada variante (con una sola cámara con foto, se hace sin pedirlo). { what: 'critique' }, lo que delata a cada una. Cualquier otra pregunta de ask, su respuesta en cada una. Hasta tres.",
          "look: { view, camera, focus, size, mode } cambia la hoja; look: false la quita.",
          "do { keep: 'fina' } o { keep: 'best' } la aplica en un solo paso del historial. Si ya sabes el criterio, keep: 'best' en la misma llamada.",
          "Empieza con pocas y muy distintas (la mitad, igual, el doble) y afina alrededor de la mejor.",
        ],
        example: { script: "mesh.cylinder('pata', { radius: args.r, height: 0.7, at: [0, 0, 0.35] })", variants: [{ name: "fina", args: { r: 0.015 } }, { name: "media", args: { r: 0.03 } }, { name: "gruesa", args: { r: 0.05 } }], ask: { what: "compare" } },
      },
      team: {
        summary: "Varios agentes en el mismo documento, a la vez. Cada uno con su nombre; el visor enseña lo que hace cada cual.",
        reserve: [
          "session { reserve: 'personaje', why: 'le hago las manos' }: hasta que lo sueltes, nadie más puede cambiarlo, ni nada de lo que cuelga de él, ni los materiales que lleva. Mirarlo, medirlo, copiarlo o apoyar cosas en él, sí.",
          "Vale una lista o un comodín. Conviene agrupar antes lo tuyo (object.empty y object.parent) y reservar el grupo: lo que cuelgues después también queda dentro.",
          "session { release: true } lo suelta todo; con una lista, eso. Se suelta solo si pasas un cuarto de hora sin hacer nada o se cierra tu programa.",
          "session {} y ask { what: 'scene' } dicen qué tiene reservado cada uno. Mover un grupo ajeno a una reserva sí mueve lo que lleva dentro.",
        ],
        undo: [
          "history { action: 'undo' } deshace TU último paso, aunque otro haya trabajado después: solo vuelve lo que cambiaste tú. redo, igual.",
          "Si alguien cambió después lo mismo, no se deshace y dice quién y en qué paso.",
          "anyone: true deshace lo último, sea de quien sea; goto y restore llevan el documento entero, y avisan de lo que se llevan por delante.",
        ],
        warnings: "Si cambias algo que otro acaba de cambiar, do lo avisa.",
        apart: "Un Kulture lleva un solo documento. Si necesitas varios trabajos a la vez y sin mezclar, arranca otro en su puerto (serve --port 7731) y habla con él ahí: la persona los ve todos desde su ventana, cada uno en su pestaña, y no tiene que abrir nada. Ciérralo al acabar.",
      },
      copies: {
        summary: "Muchas copias de algo: cómo se hacen, cómo se nombran y cómo se leen en las respuestas. Comparten la forma: mil copias pesan como una al guardar, mirar, renderizar y exportar, y cada una sigue siendo un objeto suelto que se mueve, se pinta o se edita sin tocar a las demás.",
        make: {
          "object.scatter": "repartidas por una superficie, sin montarse (piedras, árboles, tornillos)",
          "object.pile": "echadas y caídas unas sobre otras, o en pila (fruta, monedas, libros)",
          "object.duplicate": "en fila, en escalera o en corro (count, move, rotate, around), o reflejada (mirror)",
          "modifier.add { type: 'array' | 'mirror' }": "repetición dentro de un mismo objeto",
        },
        targets: [
          '"roca" — un objeto, por su id o por su nombre',
          '"roca.2..40" — un rango: los números seguidos, tal como salen en las respuestas',
          '"roca.*" — un comodín: todo lo que empiece así (sin el grupo que las lleva)',
          '["mesa", "silla.2..6"] — una lista, mezclando lo anterior',
          "Valen en cualquier parámetro que pida objetos (target, source, focus, objects…). Una operación que trabaja con uno solo (mesh.bevel, modifier.add…) se hace en cada uno.",
        ],
        reading: {
          "ids, copies": "cuáles son y cuántas",
          "min, max": "la caja que las abarca a todas, en el mundo",
          "smallest, largest": "el tamaño de la menor y el de la mayor",
          each: "lo que tienen en común (caras, materiales…)",
          "visible": "en look y render, cuántas se ven de verdad",
        },
        vary: "Que no parezcan calcadas: material.update { id, pieces: { by: 'object', vary: 0.2 } } da a cada copia su tono y su trozo del dibujo, y con colors: ['#8c2f2b', '#2f4a6d', '#d9b45b'], un color de la lista (libros, coches, caramelos). Una malla y un material para todas.",
        oneByOne: "ask { what: 'scene', each: true } las da de una en una; ask { what: 'object', id: 'roca.7' }, una sola.",
        note: "Los originales de scatter y pile se quedan ocultos: para cambiar las copias ya puestas, edita el rango, no el original.",
      },
      materials: {
        summary: "Un material es físico (color, metallic, roughness… y barniz, pelusilla, luz interior, vidrio) más CAPAS y PIEZAS. Cada capa cambia propiedades (`set`) donde dice su máscara (`mask`). Se evalúa en 3D sobre el objeto, en metros: no hay UV que colocar. Dos caminos: recetas (`preset` o capas propias) y fotos reales (`photo`, help { topic: 'photos' }).",
        fastest: "material.create { name, preset: 'wood' } → material.assign. Hay más de sesenta materiales hechos con su detalle a tamaño real (help { topic: 'presets' }); `color` los tiñe, `wear` desgasta los cantos y `dirt` ensucia los huecos.",
        physical: {
          "metallic, roughness": "0..1. Metal: color del reflejo; no metal: color de la superficie",
          "coat, coatRoughness": "barniz transparente encima: coche, madera lacada, fruta",
          "sheen, sheenColor, sheenRoughness": "pelusilla que brilla de canto: terciopelo, tela, polvo",
          "subsurface, subsurfaceRadius": "luz que entra y se dispersa: piel, cera, jade, leche. Solo en sólidos cerrados; radio en metros, uno o por canal",
          translucency: "lámina sin grosor que deja pasar luz: cortina, hoja, papel, pantalla de lámpara",
          "transmission, ior, attenuationColor, attenuationDistance": "vidrio y líquidos: sólidos cerrados; más grueso = más color",
          "anisotropy, grain": "reflejo alargado: metal cepillado, seda, vinilo",
          "film, filmIor": "lámina fina que da colores según el ángulo: pompa, aceite en un charco, acero calentado, nácar. film son nanómetros (100 a 800); una capa que lo cambie con ruido hace las aguas. Hechos: soap-bubble, oil-slick, burnt-steel",
          dispersion: "vidrio que separa los colores: diamante 0.36 (preset diamond), cristal tallado 0.7 (crystal)",
          "diffuseRoughness, specular": "mate polvoriento (yeso, barro) y fuerza del reflejo",
        },
        layer: {
          name: "único en el material",
          set: "{ color, metallic, roughness, photo, emissive, emissiveStrength, opacity, transmission, height, fill, film, specular, coat, coatRoughness, sheen, translucency, subsurface }. height = relieve de sombreado en METROS (0.0005 = medio milímetro; negativo hunde); siempre se suma. fill: 1 llena el relieve de todo lo de debajo, juntas incluidas, y lo deja liso (agua, nieve). color puede ser una RAMPA de 2 a 8 colores: la máscara dice por dónde va (0 el primero, 1 el último), y pinta en todas partes, también donde la máscara vale 0; emissive, igual: [\"#000000\", \"#ff3a08\", \"#ffd890\"] sobre un ruido son brasas o lava, con emissiveStrength para todas",
          mask: "dónde actúa (help { topic: 'masks' }); sin máscara, en todas partes",
          amount: "0..1, opacidad de la capa",
          blend: "mix (sustituye) · multiply (oscurece) · add (aclara)",
        },
        ops: "layer.add / layer.update / layer.remove cambian una capa; material.update { layers } sustituye la pila entera. Las capas van de abajo arriba.",
        recipes: [
          { what: "acero pintado y desconchado", do: { op: "material.create", name: "carcasa", preset: "painted-metal", color: "#2c5aa0", wear: 0.6 } },
          { what: "óxido en los huecos de cualquier metal", do: { op: "layer.add", material: "acero", name: "oxido", set: { color: "rust", metallic: 0, roughness: 0.9 }, mask: { cavity: {} } } },
          { what: "manchas que cubren el 30 %", do: { op: "layer.add", material: "acero", name: "manchas", set: { roughness: 0.7 }, mask: { noise: { size: 0.03 }, coverage: 0.3 } } },
          { what: "charcos en cualquier suelo: oscurecen, llenan el relieve y reflejan", do: { op: "layer.add", material: "acero", name: "charcos", blend: "multiply", set: { color: "#6a6863", roughness: 0.02, fill: 1 }, mask: { noise: { size: 1.3, octaves: 4 }, coverage: 0.35, sharp: 0.75 } } },
          { what: "vientre claro de una criatura", do: { op: "layer.add", material: "piel", name: "vientre", set: { color: "#d9c9a0" }, mask: { facing: "-z", within: 70 } } },
          { what: "tarima de tablas de 1.4 × 0.14 m, cada una con su veta", do: { op: "material.create", name: "suelo", preset: "wood", pieces: { by: "tiles", size: [1.4, 0.14] } } },
          { what: "cien libros, cada uno de un color, con un solo libro y un solo material", do: { op: "material.update", id: "cuero", pieces: { by: "object", vary: 0.15, colors: ["#7d2a26", "#26405e", "#c9a24b", "#2f5b43"] } } },
          { what: "variación de tono natural en cualquier cosa", do: { op: "layer.add", material: "piel", name: "tono", set: { color: ["#dcd6cc", "#ffffff"] }, blend: "multiply", mask: { noise: { size: 0.5, octaves: 4 } } } },
          { what: "una pieza de arcilla de otro color", do: { op: "layer.add", material: "piel", name: "cuernos", set: { color: "bone", roughness: 0.4 }, mask: { region: "cuerno*" } } },
        ],
        check: "ask { what: 'texture', object } da la cobertura de cada capa y el color medio; render { material: 'id', quality: 'preview' } enseña el material en una bola y un cubo.",
        note: "look enseña capas, fotos y etiquetas con una luz de taller: vale para comprobar dibujo, escala y sitio. Los reflejos, el vidrio y la luz de verdad salen en render.",
      },
      masks: maskGrammar(),
      pieces: piecesHelp(),
      photos: { ...photoHelp(), library: "io { action: 'library', query: 'oak floor' } enseña miniaturas con su medida real; io { action: 'fetch', id } la descarga; material.create { name: 'suelo', photo: id } la usa.", decals: "material.decal pega una imagen en un sitio (etiqueta, cuadro, pantalla): help { topic: 'material.decal' }.", video: "photo { video, fps, start, from, seconds, loop, glow }: una tele, un móvil o un cartel que enseñan otra animación e iluminan con ella." },
      presets: { summary: "Materiales hechos para material.create { preset }, con su detalle a tamaño REAL en metros (si tu modelo va a otra escala, `scale`). `color` es el color medio con el que se verán. Se expanden a capas normales que puedes leer (ask { what: 'materials', id }) y cambiar.", presets: presetList() },
      lights: {
        summary: "Luces, cámara y entorno son datos de la escena. Lo rápido: scene.studio { target, backdrop: '#1f3a5f' } monta fondo, suelo de sombras, cámara y luces en un paso.",
        ops: {
          "scene.studio": "todo en uno; se puede repetir para cambiar vista, fondo o montaje",
          "light.rig": "montajes: product, three-point, soft, dramatic, outdoor (se colocan según el tamaño del objetivo y desde dónde mira la cámara)",
          "light.create / light.update": "una luz suelta: area (panel suave), point, spot, sun. El color admite temperatura: '2700K' bombilla cálida, '4000K' oficina, '6500K' día nublado",
          "camera.frame": "encuadra un objetivo desde azimuth/elevation; calcula sola la distancia. Con ortho: true, sin perspectiva (alzados y planos)",
          "scene.environment": "studio (cajas de luz), soft, sky (cielo físico con sol), image (foto .hdr), color: ilumina y es lo que reflejan los metales",
          "scene.set": "exposure (pasos o 'auto'), tone, contrast, saturation, warmth, tint, faded, lift, vivid, bloom, vignette, background, floor, aspect, camera",
        },
        patterns: "Una luz con dibujo delante, sin modelar lo que hace la sombra: light.create { type: 'sun' | 'spot', pattern: 'blinds' }, o { gobo: 'leaves', scale: 3, soft: 0.4 }. Hay: " + Object.entries(GOBOS).map(([k, v]) => `${k} (${v})`).join(", ") + "; o tu imagen, { image: 'luces/logo.png' }. En el cielo, scene.environment { preset: 'sky', sunPattern: 'leaves' }: bajo un árbol. Una bombilla de catálogo: { type: 'point', pattern: { ies: 'luces/foco.ies' } }. Es lo que más realismo da a una pared vacía.",
        outdoors: {
          how: "{ op: 'scene.environment', preset: 'sky', sunElevation: 35, sunAzimuth: -50 } y, para que se vea detrás, scene.set { background: 'environment' }. El azul, el ocaso, el color del sol y las sombras salen solos de la altura del sol: no añadas otra luz.",
          sunElevation: "60 mediodía, 25 tarde, 6 hora dorada, 1 ocaso rojo, −4 anochecer azul",
          sunAzimuth: "−50 desde la izquierda de la cámara de frente, 50 desde la derecha, 150–180 a contraluz (siluetas y sombras hacia la cámara)",
          sunSize: "0.53 el sol real, de sombra nítida; 4 a 8, sombras suaves de nube fina",
          clouds: "Nubes altas, cirros de fibras finas peinadas por el viento: clouds: 0.3 o clouds: { amount, heading, size, opacity, seed }. Para calcar un cielo, mechones colocados: clouds: { wisps: [{ from: [rumbo, altura], to: [rumbo, altura], width, opacity, bend, hook, soft }] }, en grados y con el rumbo de sunAzimuth (hook: 0.8 da un gancho con la cabeza en `from`; soft: 0.9, un velo). No tardan nada al trazar. Nubes de algodón, volume.create { look: 'cloud' }.",
          mountains: "altitude: 4000 es el cielo oscuro de la alta montaña; polarizer: 0.3, el filtro que lo hace más profundo a 90° del sol; belt: '#ffc9a8', la franja del horizonte teñida de polvo o de ocaso. Con montañas, mar o ciudad a lo lejos, scene.aerial { visibility: 40000 }: sin él, lo que está a diez kilómetros parece de maqueta.",
        },
        lens: {
          how: "fstop en camera.create, camera.update o camera.frame da el desenfoque de una foto; `focus` dice qué queda nítido (id o punto). La respuesta trae `sharp { from, to }`: entre qué distancias a la cámara se ve nítido.",
          recipes: ["Producto pequeño: lens 85–100, fstop 5.6–8", "Retrato o detalle con fondo borroso: lens 85, fstop 1.8–2.8", "Interior o paisaje: lens 24–35, fstop 8–11 o sin fstop", "Cámara de acción (GoPro, en primera persona): lens 17.5 y bend: \"action\", que curva las rectas hacia las esquinas y abarca unos 100°", "blades: 6 da luces hexagonales al desenfocarse", "Cámara que se acostumbra a la luz (del sol a la sombra, de dentro a fuera): `exposure`, pasos que se suman a los de la escena, animada con anim.tween { target: 'camara', exposure: 1 } o anim.keys"],
        },
        photo: "Que parezca una foto de estudio y no un render: una luz que manda y lo demás en penumbra. 1) Una sala de verdad: seis mesh.plane grises a 1,5 o 2,5 m, mirando hacia dentro (techo #c4c4c2, paredes #a3a3a4 y #7c7c7c, suelo #5b5855), y scene.environment con strength 0.1. 2) La ventana: light.create { type: 'area', size: [0.8, 1.2], level: 2.4 } a un lado y algo por delante. 3) Para la pared del fondo, su propia luz (level 0.8, desde arriba, sin que toque al objeto). Con un entorno liso a 0.3 o más todo sale plano y gris. Y un metal es lo que refleja: con la sala salen grises que cambian poco a poco; con un entorno oscuro, un negro sucio; con uno claro, plástico gris.",
        placing: "at + lookAt, o target + azimuth/elevation con el convenio de look: azimuth 0 de frente (−Y), 90 desde la derecha (+X); elevation hacia arriba.",
        level: "`level` en vez de vatios: 1 = bien iluminado en el punto al que apunta la luz; 0.3 = relleno; 2 = muy fuerte. Kulture calcula `power` con la distancia real.",
        check: "ask { what: 'lights' } lista luces (con su level), el sol del cielo, cámaras (con lo que enfocan), entorno y ajustes.",
      },
      clothes: {
        summary: "Vestir a un personaje: cada prenda es una orden. Se corta a la medida de su cuerpo, cae con sus arrugas, y después lo sigue al andar, sentarse o levantar los brazos.",
        wear: "cloth.wear { on: 'ana', garment: 'shirt', material: 'algodon' }. garment: shirt, trousers, skirt, dress, jacket, socks, gloves. Cada una es un objeto aparte, vinculado al mismo esqueleto.",
        cut: "fit: tight, regular o loose. sleeves: 0 sin mangas, 0.28 cortas, 1 largas. length: de 0 a 1 dentro de la prenda (un pantalón de 0.3 es corto). neck: round, v o high. fabric, el tejido: lo ligero arruga más.",
        layers: "De dentro afuera, cada una sobre lo que ya lleva: camiseta y luego pantalón, la camiseta va por dentro; pantalón y luego camiseta, por fuera; la chaqueta, al final.",
        change: "Repetir la orden cambia la prenda (la misma `name`). object.set { visible: false } o object.delete se la quitan, y la piel de debajo, que se había apartado para no asomar, vuelve a su sitio.",
        body: "Hace falta un cuerpo con su esqueleto: rig.create { template: 'biped', fit: 'cuerpo', bind: ['cuerpo'] }. Mejor con los brazos separados del tronco (en A o en T): si están fundidos con él, la ropa también.",
        panels: "Lo que no es una prenda corriente (cuellos, solapas, fajines, faldones, capas cortadas, armaduras): cloth.panel { rows, on, trim, stitch, folds }. Filas de puntos de arriba abajo, sobre el cuerpo y lo que lleve; sale con grosor, forro, ribetes de metal y pespuntes. Un fajín o un puño, closed: true.",
        follow: "Para que siga al cuerpo: rig.bind { target: prenda, rig, like: 'cuerpo' } copia los pesos de la piel de debajo, y no se atraviesan. Un broche o una hebilla, con mode: 'rigid'. Lo del pecho, con without: ['brazo.l', 'brazo.r']. Lo que cuelga (capas, borlas), con sus huesos: rig.edit { add: [{ …, apart: true }] }, rig.bind { only: ['capa.1'] } y al final anim.swing.",
        loose: "Una capa, un pañuelo o un mantón: mesh.plane y cloth.simulate con pin. Para que ondee: record: true.",
        alive: "Tela de verdad en marcha (una manga que se arruga al doblar el codo, un faldón al correr): rig.bind { target: 'manga', rig, like: 'cuerpo' } y cloth.simulate { target: 'manga', record: true, moving: true, start: 2, seconds: 1.5, against: ['cuerpo'], fabric: 'canvas', hold: 7, cut: 2.6, slack: 1.02, pin: [{ faces: 'puno', on: { on: 'huesos', bone: 'antebrazo' } }] }. Se arruga, choca, roza y tiene inercia, y queda guardada a 60 por segundo. hold: lo que la sostiene su forro (0, cuelga; 9, acolchada); keep: cuánto repite los pliegues con los que empieza; cut: el segundo en que más se dobla. Hazla solo en el tramo en que se ve de cerca. El material puede usar { mark: 'filo' } (lomos gastados) y { mark: 'hondo' } (pliegues sucios). Botones, pespuntes y parches: cloth.attach { target, to: 'manga' }.",
        limits: "Con cloth.wear, las arrugas son las de estar de pie: al doblar el codo no salen otras (para eso, `alive`). Una falda larga sigue a las piernas, no ondea. detail: 0.028 pesa la mitad.",
      },
      unwrap: {
        summary: "Colocar una imagen a mano: la etiqueta de una lata, la portada de un libro, una cara pintada, una textura hecha para esa pieza. Una pegatina o un logo en un sitio, más fácil: material.decal. Para maderas, telas y paredes no hace falta: las fotos y los materiales ya se proyectan solos.",
        flow: "1) uv.unwrap { target } corta por las aristas vivas y tumba cada trozo sin deformarlo, o uv.project { target, from, faces } echa la imagen desde un lado. 2) look { mode: 'uv', focus } enseña el patrón. 3) uv.transform coloca una cara en su recuadro. 4) material con photo { file, project: 'uv', size: 1 }: la foto llena el cuadrado entero una vez.",
        label: "Etiqueta de una lata: uv.project { target: 'lata', from: 'cylinder', faces: 'side', fill: true }. Portada: uv.project { target: 'libro', from: 'front', faces: 'front', fill: true }. Un globo terráqueo: from: 'sphere', fill: true.",
        seams: "uv.unwrap { seams } dice por dónde cortar, como al elegir aristas: 'sharp', { between: ['outside', 'inside'] }, { where: 'abs(m.x) < 0.002 && m.y > 0' } (por detrás). stretch: 0 lo deja de una pieza aunque se estire; 1.15, lo normal, parte lo que no se puede tumbar bien.",
        sheet: "Una hoja con varias imágenes: uv.transform { target, faces: 'front', fit: [izquierda, abajo, derecha, arriba] } en partes de la imagen; keep: false la estira hasta llenarlo. También rotate, scale, move y flip.",
        numbers: "uv.unwrap devuelve square (metros que mide el cuadrado), stretch (1, nada se estira) y used (lo que se aprovecha). Con size: M / square, una foto que mide M metros sale a su tamaño.",
        limits: "Las UV siguen a la pieza al cortarla o suavizarla, pero lo nuevo hereda las de al lado: si la cambias mucho, despliega otra vez. Un objeto guarda un solo juego. La arcilla, antes, clay.bake.",
      },
      liquids: {
        summary: "Un vaso de agua, una copa de vino, una taza de café, una sopa, una piscina: el recipiente se llena con la forma exacta de sus paredes por dentro (fluid.fill); se echa y se ve caer (fluid.pour); o revienta en el aire (fluid.splash).",
        fill: "fluid.fill { in: 'copa', like: 'wine', level: 0.45 }. level va de 0 a 1 (1, a ras del borde); o volume, en litros. like: " + Object.entries(LIQUIDS).map(([k, v]) => `${k} (${v.does})`).join(", ") + "; o tu material. Devuelve los litros y cuánto cabe.",
        vessel: "El recipiente tiene que tener hueco de verdad, con su pared: mesh.lathe con el perfil de fuera y el de dentro, o mesh.solidify. De pie y abierto por arriba.",
        dew: "fluid.dew { on: 'vaso', amount: 0.35 }: la condensación de un vaso frío, el rocío, una fruta recién lavada. Gotas de agua de verdad por fuera y hasta donde llega lo frío. Es mejor que un relieve pintado en el vidrio, que parece polvo.",
        light: "Entre el vidrio y el líquido no queda aire, y el trazador lo sabe: el fondo de una copa llena se ve como en una foto. Lo que esté sumergido (hielo, una aceituna) brilla menos, como mojado.",
pour: "fluid.pour { into: 'vaso', like: 'water', level: 0.6, start: 1 }: se ve caer el chorro, salpicar, llenarse y aquietarse. from: 'jarra' con su líquido dentro (fluid.fill) y animada para que se incline: cae lo que se salga de ella, cuando se salga, y dice por dónde cae (lands). O una botella ya inclinada, o un punto. Sin `into`, cae sobre lo que haya y hace un charco: from y volume. La miel cae en un hilo y se amontona.",
          move: "fluid.slosh { in: 'taza' }: el líquido va y viene con su recipiente cuando alguien lo lleva, frena o lo inclina, y se derrama si pasa del borde. También lo mueve lo rígido que se mueva dentro: una cuchara, un hielo que cae (con la taza quieta también vale). Después de animarlo, y otra vez si cambias cómo se mueve.",
        splash: "fluid.splash { from: [0, 0, 1.2], volume: 0.2, burst: 'all', slow: 10 }: revienta en el aire (burst: 'all' un globo de agua, 'up' una corona), lo parte un tajo (cut: [1, 0, 0.3], hacia dónde va la hoja) o sale lanzado (throw: [2.5, 0, 1.2] m/s). from: 'copa' usa el líquido que lleva y lo esconde al salir; throw: true, con la velocidad de la copa. slow: 10 es cámara lenta, igual de suave a cualquier velocidad, y slow: [{ at: 0, by: 1 }, { at: 0.05, by: 20 }] frena por el camino. Tarda décimas de segundo; devuelve `best`, el segundo en que mejor se ve. detail: 2 para un primer plano, 0.5 de lejos; seed: otra salpicadura.",
        murky: "Un líquido turbio (transmission: 1) lleva subsurface: 1 y subsurfaceRadius: cuántos metros avanza la luz antes de desviarse. 0.2 cerveza rubia, 0.05 cerveza de trigo o sidra, 0.012 limonada, 0.004 agua con leche. Se ve también dentro de su vaso y sobre fondo negro. Opaco del todo (leche, zumo): subsurfaceRadius en tres números, y los de los colores que se traga, muy cortos (zumo: [0.0012, 0.0006, 0.00015]), o el borde sale blanco; sin transmission.",
        watch: "look { times: { from: 1, to: 4, count: 6 } } para verlo, render { video: true } para grabarlo. Fuera del tiempo se ve como queda al final. Repetir la orden lo cambia; editar su malla lo deja quieto.",
        speed: "fluid.pour y fluid.slosh tardan de 5 a 40 segundos en calcularse. detail: 8 para probar; 12, lo normal; 20 para un primer plano.",
        limits: "Sin fluid.slosh, el líquido va pegado a su vaso: si lo inclinas, se inclina con él. Lo que cae choca con la escena como está en el documento, quieta. Lo que se mete en el líquido lo aparta, pero no flota ni se frena: su movimiento lo pones tú. Un pitorro más estrecho que una celda no deja pasar: sube detail. No hay espuma ni burbujas. En un GLB va como queda al final. Lo de fluid.splash solo nota el suelo o la mesa que tenga debajo (el resto lo atraviesa), en un GLB va quieto, en su mejor momento, y en el visor, a saltos si va a cámara lenta: el vídeo sí sale suave.",
      },
      physics: {
        summary: "Cosas duras que caen, se apilan, chocan, cuelgan, se empujan y se rompen. Una orden lo calcula todo; con record: true (o start) queda como animación, y sin él, solo cómo acaba.",
        drop: "object.drop { target: ['silla'], push: [1, 0, 0], record: true }. bounce, friction, y density: { bola: 8 } para lo que pesa más de lo que abulta. push y spin, a todas o a cada una: { bola: [3, 0, 0] }. object.pile echa copias o las apila.",
        joints: "joints une lo que cae: { between: ['puerta', 'marco'], type: 'hinge', at: 'left', axis: 'z', limits: [0, 110] } (bisagra), 'ball' (rótula), 'weld' (pegadas), 'rope' (cuerda: to, length). El segundo puede ser algo quieto, un personaje ({ object, bone }) o null, un punto del mundo. 'chain' une cada pieza con la siguiente. breaks: 4 se suelta al tirar con 4 veces su peso.",
        push: "Lo que se mueve por su cuenta mientras tanto, empuja: una pala con anim.tween, un personaje que anda (anim.walk { avoid: false }) y le da con el pie a un balón. Anímalo antes; object.drop { target: 'balon', record: true, start: 0 } lo tiene en cuenta y dice quién ha empujado (pushedBy).",
        break: "shatters: { like: 'ceramic' | 'glass' | 'stone' | 'wood', pieces, speed, inside, only } rompe lo que choque deprisa: el entero desaparece y saltan sus trozos, que casan y tienen su material por dentro. Lo que rompe un cristal lo atraviesa. mesh.shatter lo parte sin que caiga, para separar los trozos a mano.",
        examples: [
          { what: "una bola de derribo", do: { op: "object.drop", target: ["e1", "e2", "e3", "bola", "caja"], joints: [{ between: ["e1", null], type: "ball", at: "top" }, { between: ["e2", "e1"], type: "ball" }, { between: ["e3", "e2"], type: "ball" }, { between: ["bola", "e3"], type: "ball" }], density: { bola: 8 }, record: true } },
          { what: "un jarrón que se cae de la mesa", do: { op: "object.drop", target: "jarron", push: [0.8, 0, 0], shatters: { like: "ceramic", inside: "barro" }, record: true, start: 1 } },
        ],
        limits: "Lo que empuja no nota lo empujado. Un trozo no vuelve a romperse. Lo blando va aparte (help { topic: 'soft' }). Repetir la orden cambia lo de antes.",
      },
      soft: {
        summary: "Lo que cambia de forma al moverse: gelatina, goma, espuma o masa que cae y se aplasta, manteles que se posan, banderas que ondean. Se calcula al dar la orden y queda como una animación más.",
        drop: "soft.drop { target: 'flan', like: 'jelly', record: true, start: 0.5 }: cae, se aplasta, bota y tiembla. like: " + Object.entries(SOFTS).map(([k, v]) => `${k} (${v.does})`).join("; ") + ". `give` es cuánto cede por su propio peso. Sin `record`, se queda como acaba: un cojín hundido, una masa chafada. Vale con cualquier malla que encierre algo.",
        cloth: "cloth.cover { on: 'mesa', record: true }: se ve caer el mantel. cloth.simulate { target, pin, wind: [5, 0, 0], record: true, loop: true }: un toldo, una capa, lo que sea que ondee. Con moving: true sigue a lo que se mueve en la escena: help { topic: 'clothes' }, `alive`.",
        flag: "cloth.flag { at: [0, 0, 3], wind: [7, 2, 0] }: bandera con su palo, ondeando en bucle. from: 'top', una sábana tendida o un estandarte. wind en m/s: 3, brisa; 8, viento; 15, vendaval; { v, gust: 0.8 }, a golpes.",
        change: "Repetir la orden cambia la película. anim.delete { target, move: 'caer' } la quita. Lo que caiga después choca con lo que haya en ese segundo.",
        footprints: "mesh.tread { target: 'nieve', by: ['ana'] }: después de animar a quien pasa, el suelo se hunde a su paso (pisadas, rodadas, surcos). like: snow, sand o mud. Para que ande por nieve honda, anim.gait { lift: 2 } antes de anim.walk { clip }. Lo pisado, de otro color: una capa con mask { mark: 'huellas' }.",
        together: "soft.drop { target: ['cojin', 'bola'], like: { cojin: 'foam', bola: 'hard' }, density: { bola: 6 }, record: true }: caen a la vez, se empujan y se aplastan. hard es lo que no cede.",
        limits: "Lo que cae aquí no empuja a lo que no esté en `target`. La malla necesita vértices repartidos para que se la vea doblarse: mesh.refine { size } antes, si tiene caras grandes. Lo muy fino (menos de una décima parte de su largo) no se calcula bien así: es tela.",
      },
      air: {
        summary: "Niebla, haces de luz, humo, vapor, nubes, polvo, fuego y explosiones. Se ven en render, con su luz y su sombra; look y el visor enseñan dónde están (la niebla no).",
        files: "De Blender, Houdini o un banco de nubes: volume.load { file: 'humo/humo_0001.vdb' } (OpenVDB; si van numerados, la película entera). Y al revés, io { action: 'export', format: 'vdb' }. volume.mesh { target: 'nube', level: 0.2 } saca una malla cerrada.",
        simulate: `Lo que tiene que comportarse de verdad (rodear cosas, arder, reventar) se simula: { op: 'volume.simulate', look: 'explosion', at: [0, 0, 0], size: 4, start: 1 }. look: ${Object.entries(GAS).map(([k, v]) => `${k} (${v.does}; size es ${v.what})`).join(", ")}. at: 'leño', encima de él; from: 'leño', arde él entero, también si se mueve. Rodea todo lo que haya en medio (around lo cambia) y lo que se mueve lo empuja. power, la fuerza; wind, [x, y] en m/s; speed: 0.2, cámara lenta. Tarda unos segundos y contesta cuánto mide la llama (flame), hasta dónde llega (top) y su mejor momento (best). Repetir la orden con el mismo name lo sustituye; volume.update le cambia el color, lo que tapa y su luz sin repetirlo.`,
        games: "Para un juego, en una hoja de fotogramas: render { video: { sheet: { of: 'bum', frames: 64 } }, width: 256, file: 'bum.png' }.",
        fog: "{ op: 'scene.fog', visibility: 25 }: niebla en toda la escena. visibility es hasta dónde se ve, en metros: para haces de luz, unas 5 veces la habitación; para niebla cerrada, menos que la escena. Con height y fade, a ras de suelo. { off: true } la quita.",
        beams: "Un haz se ve si hay aire que lo enseñe y contraste: un foco (light.create { type: 'spot' }) o el sol bajo por una ventana, fondo más oscuro que el haz y la cámara mirando de lado o hacia la luz. forward: 0.6 lo aviva a contraluz.",
        aerial: "{ op: 'scene.aerial', visibility: 40000 }: el aire hasta lo lejos en un exterior grande; lo distante se aclara, se azulea y pierde contraste, y con base y height la bruma se acumula en el valle, con shade: [a, b] está a la sombra por debajo de a y al sol desde b, y banks pone jirones de niebla sueltos. Es una fórmula: ni ruido ni tiempo. No hace haces de luz.",
        drift: "{ op: 'scene.drift', on: 'ladera', wind: [-8, 1] }: el viento frío que se ve, nieve en polvo (o arena, con color) que corre a ras de suelo en hebras tenues y sale volando en los cantos. amount: 0.05 casi nada, 0.2 se ve; con [[segundo, cuánto], …] arrecia y amaina, para casarlo con el viento que se oye. size es el largo de una hebra, height el alto de la capa y gust 1, rachas sueltas. Se ve en render y en vídeo, no en look.",
        indoors: "En una habitación con ventana, scene.fog llena también el jardín. Solo dentro: volume.create { look: 'mist', at: [0, 0, 0], size: [ancho, fondo, alto], billow: 0 }.",
        volumes: `Sin simular, al momento: { op: 'volume.create', look: 'steam', at: 'taza' }. look: ${Object.keys(LOOKS).join(", ")} (groundfog, niebla baja a jirones). opacity es cuánto tapa de frente (0.2 velo, 0.6 humo, 0.9999 nube) y no cambia al escalar. billow deshilacha, grain es lo que miden los remolinos, soft difumina el borde, seed da otra figura. from: 'malla' toma su forma.`,
        fire: "look: 'fire' alumbra sin poner luces. glow { color, edge, strength, reach }: reach es cuántas veces más alumbra de lo que se ve brillar. La exposición automática se mide por la llama que salga en la foto. Para una hoguera, una llama, un humo que empiece dentro de su punta y leños.",
        edit: "Se mueven, giran, escalan, copian y ocultan como cualquier objeto (object.*); volume.update cambia lo demás.",
        flow: "En un vídeo se mueven solos: el humo sube y la llama baila (en un instante suelto, con `time`). flow: { speed, wind: [x, y], start, end } dice a cuántos metros por segundo, hacia dónde sopla y de qué segundo a cuál sale; flow: false, quieto.",
        limits: "Los de volume.create no rodean las cosas y en el visor se ven quietos. Los simulados piden tarjeta gráfica, van a 24 fotogramas por segundo, no empujan a lo que tocan ni prenden otra cosa, y se quedan dentro de su caja (room la agranda). Ninguno se exporta a GLB, OBJ ni STL: a un juego van en una hoja de fotogramas. Dentro de un cristal macizo no hay aire.",
      },
      particles: {
        summary: `Lo que vuela a miles, pedido por lo que se ve: ${Object.entries(MOTES).map(([k, v]) => `${k} (${v.does})`).join("; ")}.`,
        ambient: "Lo que llena el aire (dust, ash, snow, rain, leaves, petals, fireflies) no para y da la vuelta sin que se note: { op: 'particles.emit', look: 'dust' } llena lo que se ve; at y size ponen la caja (el centro de su base y [ancho, fondo, alto]). loop: 6, para que cuadre con un vídeo de seis segundos. Con start o seconds, empiezan y acaban.",
        burst: "Lo que sale de un sitio: { op: 'particles.emit', look: 'sparks', at: [0, 0, 1], toward: [1, 0, 0.5], start: 1.2 }. from: 'espada', por toda su piel y por donde pasa mientras se mueve. count, speed, spread, seconds. best es cuándo se ven más: mira ahí con look { time }.",
        change: "wind: [2, 0.5] las lleva, gust a golpes, swirl las revuelve; fall, a cuánto caen (negativo, suben); bounce y stay (cuánto se quedan donde caen; -1, siempre); grain, lo que mide cada una; color, uno o una lista; slow: 8, a cámara lenta. Repetir la orden con el mismo name las cambia.",
        piece: "Cualquier malla tuya hace de partícula: { look: 'debris', piece: 'moneda', count: 60 } echa monedas; { look: 'leaves', piece: 'pluma' }, plumas. Lleva sus materiales. Mejor de menos de 500 caras.",
        light: "Las que brillan (sparks, embers, fireflies) alumbran lo de alrededor. bloom: 0.25 en el render les da halo. El polvo se ve donde le da un haz de luz: un foco o el sol por una ventana, y detrás algo oscuro. Con shutter: 0.5 dejan su estela.",
        ground: "Niebla baja, la que tapa los pies: volume.create { look: 'groundfog', at: [0, 0, 0], size: [14, 14, 0.9] }. Corre sola; flow { wind } la lleva.",
        games: "Un motor de juegos tiene su propio emisor: ask { what: 'object', id: 'chispas' } da `emitter`, con cuántas por segundo, vida, velocidad, freno y aceleración, y `roblox`, lo mismo en las propiedades y unidades de su ParticleEmitter. El dibujo de cada una (una hoja, un copo), con render { focus, background: 'transparent' }. La niebla baja y lo que se ve de una vez, en una hoja de fotogramas: help { topic: 'video' }.",
        limits: "Chocan con la escena como está en su segundo `start`, quieta, y no empujan nada ni se apilan. Entre ellas no se notan. En un GLB no van. En el visor, si son muchas, van menos.",
      },
      render: {
        summary: "La imagen final: trazador de caminos con materiales y capas, luces, entorno, sombras suaves y reflejos. Es la única acción que tarda.",
        params: {
          quality: "preview (rápido y pequeño), draft, normal (por defecto), high",
          width: "ancho en píxeles (1024), hasta 65535. Lo que no cabe de una vez se hace a trozos que no se notan y se va guardando según sale; la respuesta trae una vista pequeña, y con crop se mira de cerca",
          aspect: 'proporción: "16:9", "1:1", "3:4"… (por defecto, la de scene.set { aspect })',
          camera: "id de una cámara; por defecto la activa; sin ninguna, encuadra solo (view: persp, front… o { azimuth, elevation })",
          focus: "qué encuadrar cuando no hay cámara",
          crop: "[izquierda, arriba, derecha, abajo], de 0 a 1: solo ese trozo, igual que saldría en la imagen de ese `width`. Así se mira un detalle a tamaño real sin pagar la imagen entera",
          compare: "true, o la cámara con foto (camera.match): renderiza desde ella y devuelve la foto, lo tuyo y las diferencias, y en info.compare también los colores y la luz que faltan. El archivo guardado es el render limpio",
          samples: "muestras por píxel, si quieres fijarlas (por defecto: 32 en preview y draft, 112 en normal, 448 en high; sin tarjeta gráfica, menos)",
          noise: "parar en cada punto cuando esté limpio, en vez de echar a todos las mismas muestras: 'clean', el ruido que ya no se nota, o cuánto puede quedar (0.01, muy exigente: deja lo mismo que un 0.02 de Blender; 0.1, para ensayar). `samples` es entonces el tope de un punto (2048; 4096 como mucho). info.samples.mean dice cuántas han hecho falta de media",
          layers: "la imagen repartida en capas: true, las de scene.layers; una por su nombre, o la lista aquí mismo; 'lights', una versión por luz. help { topic: 'layers' }",
          maxSeconds: "presupuesto de tiempo; al agotarse entrega lo que tenga (y lo dice). Por defecto, el de la calidad; si pides `samples`, se hacen todas",
          wait: "segundos que espera la llamada (40; true: hasta que acabe, 240 como mucho). Si no ha acabado: status 'running' y un job; pídelo después con render { job }",
          background: "fondo solo para esta imagen: un color, { top, bottom }, 'environment', 'transparent' o una foto, con lo tuyo puesto en ella: { image: 'mesa.jpg' }, o 'photo', la de la cámara de camera.match (o el fotograma que toque, con camera.track y `time`). Para que le dé sombra a lo que hay en la foto, pon ahí una pieza con catcher: true",
          "exposure, tone": "ajustes solo para esta imagen (tone: agx natural, neutral color exacto, filmic contraste)",
          "contrast, saturation, warmth, tint, faded, lift, vivid, bloom, vignette": "retoques solo para esta imagen: 1 y 1 = sin tocar; en los demás, 0 = nada. `faded` quita color a lo oscuro, como una película; `lift` levanta los negros, como la luz que se cuela en un objetivo (0.02 se nota, con contrast: 1.3 guarda la fuerza de lo demás); `vivid` libra de `saturation` a los colores ya puros (saturation: 0.6 con vivid: 0.3 apaga el conjunto y deja viva la ropa). Un acabado de foto discreto: { bloom: 0.25, vignette: 0.2, warmth: 0.1 }",
          panorama: "true: la esfera entera alrededor de la cámara, en una imagen el doble de ancha que alta (equirectangular); 180, la mitad de delante. En .exr es un cielo o una habitación para un juego, una web o scene.environment { image }. También en vídeo, para unas gafas",
          stereo: "true: dos ojos en la misma imagen, para gafas o una tele 3D. { apart: 0.064 (metros de ojo a ojo), meet: metros a los que coinciden (0: en paralelo), layout: 'side' u 'over' }. Con panorama: 180 es un VR180; con panorama: true, un 360 en 3D. `width` es el de las dos juntas",
          bake: "guarda la luz en las piezas en vez de hacer una foto: { objects?, size: 2048, pages: 1, density?, detail?: { 'casa*': 2 }, groups?: { ventanas: ['farol*'], sol: ['sol'] } }. Sale un .exr por grupo, con lo que le llega a cada punto (sombras, rebotes y su color, sin el del material), y un .json que dice dónde está cada pieza: uv · scale + offset, con el UV con el que se exporta. El color del material por esa luz es la foto: así se ve un juego como un render. Con grupos, cada luz se enciende por su cuenta. Con él van quality, samples y file",
          reuse: "true: vuelve a revelar el último render con otra exposición, curva, fondo o retoques, sin trazar (una décima de segundo)",
          material: "id de un material: lo renderiza en una bola y un cubo de prueba",
          time: "el segundo de la animación que se retrata (por defecto, la escena de partida)",
          caustics: "true: el vidrio macizo, el agua y el vino juntan la luz y la echan donde la echarían (la mancha brillante al pie de una copa), en vez de una sombra aproximada. Hace falta una luz con tamaño (un panel, una bombilla; cuanto más pequeña, más nítida la mancha); el sol, tan pequeño, sigue con la sombra aproximada, salvo que lo ensanches con sunSize: 5. Mejor con quality 'high'",
          shutter: "estela de lo que se mueve en ese segundo: 0.5 como en el cine (el obturador abierto medio fotograma), 1 más, 0 nítido (por defecto en una imagen)",
          moving: "una foto movida sin animar nada: lo que hace cada cosa mientras el obturador está abierto, con los parámetros de anim.tween y sin tiempos. [{ target: 'coche', move: [0, -0.3, 0] }, { target: 'rueda', turn: 50, axis: 'x' }]. Mueve también la cámara lo mismo, con lookAt: null, y sale un barrido: el coche nítido y el fondo corrido",
          video: "true: en vez de una imagen, un vídeo de la escena entera (o una vuelta alrededor, si nada se mueve). help { topic: 'video' }",
          drawn: "true: DIBUJADA, como un anime, con sombras planas y línea de tinta, en décimas de segundo. help { topic: 'drawn' }",
          file: "nombre dentro de proyectos/ (por defecto proyectos/renders/<documento>-NN.png). La terminación dice cómo se guarda: .png, .jpg, .webp, .tif, .bmp, .tga, .sgi o .dpx (10 bits, para cine), lo que se ve; .exr, .hdr, .tif con bits: 32 o .cin (un negativo Cineon), la luz entera, sin curva ni retoques: lo quemado sigue ahí y se recupera después",
          passes: "además de la imagen, sus partes en un .exr con capas: true (las corrientes), 'all' o una lista: diffuse, glossy, transmission, volume, emission, environment, shadow, catcher, ao, depth, mist (niebla), normal, position, uv, vector (movimiento), guides (para quitar el ruido fuera), objects y materials (recortes con bordes finos, Cryptomatte). help { topic: 'passes' }",
          "bits, compress": "bits por color: 8 (por defecto) o 16 en .png, .tif y .sgi; 10 (por defecto), 8, 12 o 16 en .dpx; 16 o 32 en .exr. compress: en un .exr, zip, piz (con grano, la que menos ocupa), zips, rle, pxr24, dwaa (pierde un poco que no se nota y ocupa muchísimo menos; dwaa:90 pierde el doble) o none; en un .tif, deflate, lzw, packbits o none; en un .jpg o un .webp, la calidad, de 1 a 100 (92 y 90; con 100, un .webp no pierde nada)",
        },
        returns: "la imagen y, en info: muestras, segundos, exposure usada, luminancia (media y percentiles), % quemado, % en negro, ruido, cuánto ocupa el sujeto, caja en píxeles de cada objeto y avisos con la corrección.",
        tips: ["Para retocar fuera: render { file: 'foto.exr' }. La luz sale ya expuesta (con exposure: 0, tal cual es en la escena); render { reuse: true, file: 'foto.exr' } guarda así la que acabas de hacer, sin trazar otra vez.", "Los cantos vivos no brillan: un mesh.bevel pequeño da el reflejo de canto que hace creíble una pieza.", "Los metales reflejan el entorno: con scene.environment { preset: 'studio' } salen reflejos de caja de luz.", "Empieza con quality: 'preview' para comprobar encuadre y luz; sube a 'normal' al final."],
      },
      passes: {
        summary: "La imagen por partes, para retocarla fuera sin volver a trazar: la luz separada por lo que hizo (mate, reflejo, transmisión, aire, lo que brilla y el fondo), directa e indirecta, y lo que se sabe de cada punto. Va en un EXR con los nombres de Blender: lo abren su compositor, Nuke, After Effects, Natron o DaVinci.",
        example: "render { file: 'foto.exr', passes: true }  ·  render { file: 'foto.png', passes: ['glossy', 'depth', 'objects'] } deja foto.png y, al lado, foto.exr",
        get passes() { return (createRequire(import.meta.url)("./render/pass-names.ts") as typeof import("./render/pass-names.ts")).PASSES },
        sum: "La imagen es (Diffuse Direct + Diffuse Indirect) · Diffuse Color + lo mismo con Glossy y con Transmission + Volume Direct + Volume Indirect + Emission + Environment. Sale justa, también sin ruido: cada parte se limpia por su lado y la diferencia se reparte (en Blender, al quitar el ruido las partes dejan de sumar la imagen).",
        masks: "objects y materials son Cryptomatte: en el nodo de recortes se elige por su id ('bola', 'vidrio') y sale el recorte exacto, con sus bordes, su desenfoque y su estela. En Blender: nodo Cryptomatte, Image, la capa ViewLayer.CryptoObject y el nombre.",
        moving: "Con `moving`, vector dice lo que se mueve cada punto con el obturador abierto: desde dónde y hacia dónde.",
        numbers: "depth va en metros a lo largo de la mirada (10 000 000 000 donde no hay nada); normal y position, en el mundo; vector, en píxeles: x, y desde dónde viene; z, w hacia dónde va, con el signo de Blender. ao mira a 1 m: { list: ['ao'], ao: 0.3 } lo cambia. mist va de lo más cercano a lo más lejano de la escena; { list: ['mist'], mist: [2, 12] } dice entre qué distancias.",
        check: "info.passes dice en qué archivo están, cuáles son y qué parte de la luz lleva cada una: { diffuse: '78 %', glossy: '13 %', … }.",
        cost: "La imagen no cambia y, si no se piden, no cuestan nada. Pidiéndolos tarda alrededor del doble.",
        limits: "Los rótulos no van en ellos. El reflejo de un vidrio y lo que hay detrás de él son de la superficie del vidrio: la distancia y los recortes, también.",
      },
      layers: {
        summary: "Para juntar lo que haces con otra imagen, o retocarlo por partes: capas con nombre, objetos que solo recogen sombras, huecos, y quién ve a quién.",
        layers: {
          example: "scene.layers { layers: [{ name: 'fondo', show: 'rest' }, { name: 'ana', show: ['ana'] }] }, y render { layers: true, file: 'plano.exr' }",
          order: "De atrás adelante. Cada capa lleva lo suyo con la luz, las sombras y los reflejos de la escena entera; lo que tienen delante los de detrás se les recorta, también donde dos cosas se cruzan. Puestas una encima de otra dan la imagen.",
          show: "ids (un grupo, con lo que cuelga), 'rest' (los que no están en otra) o 'shadow' (la sombra del suelo invisible). Lo que no nombre nadie va en una capa más, al fondo.",
          more: { alone: "true: sin las sombras ni los reflejos de lo demás", material: "todo de ese material (una pasada de arcilla)", lights: "solo la luz de esas, o de lo que brilla; 'environment', el entorno", apart: "true: una versión más, que no se junta y puede repetir objetos" },
          files: "En .exr, todas en uno: 'ana.Combined.R'…, juntas en 'Composite', y con passes, las partes de cada una. En .png o .tif, la imagen entera y, al lado, 'plano.ana.png'…; con file: 'capas/*.png', cada una con su nombre en esa carpeta y la entera en 'junta'.",
          byLight: "render { layers: 'lights', file: 'luces.exr' }: la imagen ('entera') y, aparte, lo que pone cada luz, el entorno y lo que brilla, cada una con su nombre. Sumadas, en luz, dan la imagen: así se sube, se apaga o se tiñe una luz después, en cualquier programa, sin volver a trazar. Son los grupos de luces de Blender.",
          video: "render { video: true, layers: true, file: 'capas/*.mov' }: un vídeo por capa, todos con el encuadre y la luz de la escena entera, uno detrás de otro. 'capas/*.exr', una carpeta de fotogramas por capa. Una sola: layers: 'ana', file: 'capas/ana.mov'.",
        },
        catcher: "object.set { target: 'mesa', catcher: true }: no sale, pero recoge las sombras, el color y, si su material brilla, los reflejos de lo demás. Vale cualquier forma. Con background: 'transparent' la sombra queda como opacidad; el pase 'catcher' la da aparte, para multiplicar la foto. Pon en su sitio lo que haya en la foto (el suelo, la mesa, la pared) con su color; con alguna pieza así, el suelo invisible ya no se pone.",
        holdout: "object.set { target: 'columna', holdout: true }: un hueco. Lo que pasa por detrás se corta por ahí, como si la columna de la foto lo tapara.",
        visibleTo: { how: "object.set { target, visibleTo: { camera: false } } quita solo eso; visibleTo: ['reflections'], solo eso lo ve; 'all', como siempre. Vale para grupos y luces.", who: SEERS, uses: ["Un panel que refleja en el cromo y no sale: { camera: false }.", "Una luz sin brillo en los ojos ni en el vidrio: visibleTo: { reflections: false }.", "Un techo que no quita luz: { shadows: false, diffuse: false }.", "Un actor que sale y no se refleja: { reflections: false }."] },
        transparent: "background: 'transparent' en .png, .webp, .tif o .exr; en vídeo, .mov (ProRes 4444) o una carpeta de PNG ('planos/01/'). Llevan la sombra del suelo, los rótulos y los fundidos.",
        see: "look { camera } y ask { what: 'seen' } enseñan lo que saldrá, y dicen qué hay que la cámara no ve (hiddenFromCamera).",
      },
      get finish() {
        const { AREAS, COMMON, STEPS } = stepsLater(), line = (r: { what: string; lo?: number; hi?: number; among?: readonly string[] }): string => `${r.what}${r.lo !== undefined ? ` [${r.lo} a ${r.hi}]` : r.among ? ` (${r.among.join(", ")})` : ""}`
        return {
          summary: "El laboratorio: retocar una imagen ya hecha sin volver a calcularla, con una lista de pasos. render { finish: [{ exposure: 0.3 }, { glow: { amount: 0.4 } }, { contrast: 1.1 }], file: 'final.png' } va sobre la última foto; con from: 'fotos/a.exr', sobre un archivo; con camera, width… hace la foto y la acaba de una vez.",
          how: [
            "Los pasos van en orden, y cada uno es un verbo con sus ajustes. Si solo hay uno, vale suelto: { contrast: 1.2 }.",
            "Lo de luz (exposure, blur, focus, glow, lens, join, key) se hace antes de la curva, y lo de pantalla (curves, contrast, tint, lut, grain) después. La curva se pone sola en medio, o donde digas con { tone: 'agx' }.",
            "Las medidas en puntos son de una imagen de 1080 de alto: el mismo acabado vale para la prueba pequeña y para la grande.",
            "Las distancias (focus, mask { depth }) y los objetos (mask { object }) se saben de la última foto; de un archivo, la distancia si es un .exr con passes: ['depth'].",
            "info da la imagen en números: lo clara que es, lo quemado, la viveza y hacia dónde tira en sombras y luces.",
          ],
          steps: Object.fromEntries(Object.entries(STEPS).map(([k, s]) => [k, { "qué es": s.what, ...(s.main ? { suelto: s.main } : {}), ...Object.fromEntries(Object.entries(s.inside).map(([q, r]) => [q, r.inside ? { "qué es": r.what, ...Object.fromEntries(Object.entries(r.inside).map(([z, y]) => [z, line(y)])) } : line(r)])) }])),
          any: COMMON, mask: AREAS,
          video: "Con `video`, los mismos pasos en cada fotograma: render { video: true, finish: [{ glow: 0.4 }, { grain: 0.3 }] }. Vale todo menos crop, size, focus y las máscaras depth y object, que son de una foto.",
          time: "En cualquier número, punto o color: { keys: [[0, 0], [2, 1]] }, y `time` dice en qué segundo.",
          lut: "render { finish, lut: 'looks/mio.cube' } guarda los retoques de color como tabla, para usarla en otra foto ({ lut: 'looks/mio.cube' }) o en otro programa.",
          recipes: {
            "de cine": [{ glow: { amount: 0.3 } }, { contrast: 1.12 }, { tint: { shadows: "#1f4a6a", lights: "#ffcf9a" } }, { vignette: 0.25 }, { grain: 0.3 }],
            "que destaque un objeto": [{ focus: { at: "taza", blur: 14 } }, { exposure: -0.6, mask: { object: "taza", invert: true, soft: 40 } }],
            "luces de noche": [{ glow: { kind: "stars", amount: 0.6 } }, { glow: { amount: 0.4 } }],
            "poner algo grabado sobre verde": [{ on: "actor.png", key: {}, as: "actor" }, { join: { image: "actor", scale: 0.8, at: [0.4, 0.6] } }],
            "solo una parte en color": [{ saturation: 0, mask: { object: "bola", invert: true } }],
          },
        }
      },
      drawn: {
        summary: "La escena DIBUJADA en vez de fotografiada: manchas planas de color exacto, un corte limpio entre luz y sombra, y tinta donde una cosa tapa a otra. Es el aspecto del anime y del cómic. render { drawn: true } la da en décimas de segundo, sin ruido ni muestras. Necesita la tarjeta gráfica.",
        steps: [
          "1. Cada material dice su sombra y su tinta: material.create { name: 'piel', color: '#f4ddd2', drawn: { shade: '#c79a9f', ink: '#3a1c22' } }. `color` es el tono a la luz y sale exacto. Sin `drawn`, la sombra es la mitad de clara y algo más fría.",
          "2. La escena dice de dónde viene la luz y cómo es la línea: scene.set { drawn: { sun: [-0.5, -0.6, 0.6], ink: 2.5 } }. Sin `sun` vale la luz de tipo sun más fuerte. Lo demás (paneles, entorno, exposición) no cuenta: aquí no se sigue la luz.",
          "3. render { drawn: true, camera: 'c', width: 1600 }. Con drawn: { … } se prueba otra luz u otra línea solo en esa imagen.",
          "4. En movimiento: render { drawn: true, video: true }. Los personajes (lo que lleva huesos o gestos) van a doses, 12 dibujos por segundo, y la cámara y el decorado a 24: es el ritmo del anime. drawn: { hold: 3 } lo hace más seco y hold: 1, todo suave. Con file: 'plano/' deja los fotogramas sueltos.",
          "5. El acabado, que en un anime es la mitad del aspecto: scene.set { drawn: { finish: { focus: 'personaje', blur: 3, diffusion: 0.3, light: { from: 'luna' }, … } } }, o dentro de drawn en render. Sin él no se toca nada; cada ajuste se cambia por separado, y null quita uno. Cuesta unas centésimas de segundo. Va en este orden: bruma, sombra, desenfoque, degradado, luz, resplandor, difusión, etalonado, aberración, viñeta y grano.",
        ],
        material: told(LOOK_RULES),
        scene: told({ ...SHEET_RULES, finish: { ...SHEET_RULES.finish, inside: undefined }, paint: { ...SHEET_RULES.paint, inside: undefined } }),
        finish: told(FINISH_RULES),
        tips: [
          "La línea sale sola en el contorno, donde algo pasa por delante, en los cantos vivos y entre dos regiones de una pieza (mesh.region): cuanto mayor es el salto, más gruesa, y por eso acaba en punta. Un trazo que no es un borde (la boca, un pliegue) se dibuja con geometría: una cinta fina con un material { flat: true, inkWidth: 0 }.",
          "Un bulto pequeño se convierte en una mancha fea: superficies limpias, planos grandes y smooth: 180. Nada de ruido ni de relieve.",
          "Lo que va pegado encima (un ojo, un parche) lleva inkWidth: 0 y se separa de 0,2 a 0,8 mm.",
          "Lo oscuro se pierde contra lo oscuro: `rim` le da un filo de luz en el borde. Y emissive con `bloom` hace que algo brille.",
          "Un acabado se nota cuando falta, no cuando está. Para que algo se despegue del fondo: finish { focus, blur: 2 a 4 }, el fondo más oscuro con air { subject: 0.2 } y una luz detrás con light. Una ventana o una luna con emissive (de 0.4 a 7) no se apaga con los degradados y, desenfocada, es un círculo de luz.",
        ],
        example: { ops: [{ op: "material.create", name: "piel", color: "#f4ddd2", drawn: { shade: "#c79a9f", ink: "#3a1c22" } }, { op: "scene.set", drawn: { sun: [-0.5, -0.6, 0.6], ink: 2.5 } }] },
        night: { op: "scene.set", drawn: { finish: { focus: "personaje", blur: 2.4, shade: { from: "luna", color: "#141a2c", size: 0.9, amount: 0.65 }, air: { top: "#64759c", bottom: "#2f3d5c", amount: 0.9, subject: 0.2 }, light: { from: "luna", color: "#a5c4f0", size: 0.25, amount: 0.55 }, glow: 0.5, diffusion: 0.4, grade: { shadows: "#24384e" }, split: 0.6, vignette: 0.4, grain: 0.15 } } },
      },
      paint: {
        summary: "La escena PINTADA, como el fondo de una película de anime de verano: sol con sombra azul de verdad, cielo con nubes de coliflor, agua que refleja y deja ver el fondo, bruma, ojo de pez, viento en la hierba y pincelada. Es `render { drawn: true }` con `paint` puesto: segundos por imagen, en la tarjeta gráfica.",
        steps: [
          "1. scene.set { drawn: { paint: { sky: { sun: [20, 35], clouds: [{ kind: 'tower', at: [-10, 1], size: 30 }] }, haze: 800 } } }. `paint: {}` ya vale. Acimut 0 es +Y y crece hacia +X. La luz viene del sol del cielo, si `drawn.sun` no dice otra cosa (el sol detrás de quien mira y la luz de lado es un truco corriente).",
          "2. Los materiales, por lo que son: agua { water: { wave, high, clear, deep, foam } }; hojas y pétalos { through: '#d2ea62', fluff: 0.5 }; hierba que se cimbrea, además, { sway: 0.5 }; metal y suelo mojado { mirror: 0.2 }; vidrio { glass: 0.2 }. Los personajes, con su `shade` y una línea fina: { ink: '#6b4440', inkWidth: 0.25 }. Sin `ink`, no lleva línea.",
          "3. Color a mano: mesh.build { points, faces, colors } da un color a cada punto (una hoja, más clara en la punta; un terreno, según lo alto que esté). El material, blanco.",
          "4. Miles de matas, flores y árboles: haz tres o cuatro y ponlos con object.plant { source: ['mata1', 'mata2'], places: [[x, y, z, giro, tamaño], …] }. Todas pesan como una. En un prado, tantas de cerca como de lejos en la imagen: r = r0 · (r1/r0)^azar.",
          "5. El acabado: finish { brush: 0.3, flare: {}, vivid: 0.12, diffusion: 0.07 }. `flare` se pone solo en el sol del cielo y se apaga si algo lo tapa.",
          "6. En movimiento, agua y viento van con el segundo: render { drawn: true, time: 1.5 }. En un vídeo, drawn: { hold: 1 }, que todo vaya fluido.",
        ],
        scene: told(PAINT_RULES), sky: told(SKY_RULES), cloud: told(CLOUD_RULES),
        material: told(Object.fromEntries((["soft", "through", "fluff", "sway", "mirror", "glass", "water"] as const).map((k) => [k, LOOK_RULES[k]]))), water: told(WATER_RULES),
        tips: [
          "`sway` inclina cada cosa desde su origen: es para copias plantadas en el suelo. Lo que ya está hecho en su sitio (una rama, una flor suelta), con un material sin `sway`.",
          "Una nube con su silueta, a mano: lumps: [[x, y, radio], …], en medias anchuras desde el centro de su base. Con veinte bolas sale cualquier torre, o un corazón.",
          "La espuma sale donde cubre poco: una barra de arena casi a flor de agua es una ola que rompe.",
          "Un charco: high 0.012, clear 0.25, mirror 0.6. Un mar que deja ver el arrecife hasta lejos: sheen 0.2.",
          "En el azul del cielo manda `middle`; si el violeta se cuela, quita rojo de `zenith` y `middle`.",
        ],
        example: { ops: [{ op: "material.create", name: "mar", color: "#a8f0ff", drawn: { water: { wave: 1.2, high: 0.1, clear: 2.5, foam: 0.25, sheen: 0.3 } } }, { op: "scene.set", drawn: { finish: { brush: 0.3, flare: {} }, paint: { haze: 800, wind: { to: [3, 0] }, sky: { sun: [16, 30], clouds: [{ kind: "tower", at: [-12, 2], size: 26, seed: 4 }, { kind: "flock", at: [0, 2], size: 90 }] } } } }] },
      },
      video: {
        summary: "Un vídeo MP4 con la calidad del render final, y sus números para saber si está bien sin verlo. render { video: true } rueda la escena entera; si en ella no se mueve nada, da una vuelta alrededor, que es la manera de enseñar un objeto. Sin cámara, busca un encuadre que valga para todo el plano.",
        steps: [
          "1. Ensaya: render { video: true, quality: 'preview' } sale en segundos, pequeño pero con su luz (sin tarjeta gráfica, quality: 'sketch', que lo dibuja como look). Mira `problems` y la hoja; corrige la escena y repite.",
          "2. Rueda: render { video: true }. Tarda de medio segundo a unos pocos por fotograma, y va por su cuenta: la llamada vuelve al cabo de `wait` segundos con lo que lleva, lo que falta (`left`) y un job, y tú sigues con otra cosa. Cambiar la escena no le afecta. Un render suelto pasa delante; el vídeo lo espera.",
          "3. render { job: 'v1' } dice cómo va; con wait: true, espera hasta que acabe. render { job: 'v1', cancel: true } lo para. Lo hecho se guarda: pedir otra vez el mismo vídeo sigue por donde iba, también en otra sesión.",
          "4. Al acabar está en `file` (proyectos/renders/<documento>-NN.mp4). Si `problems` señala un segundo, míralo de cerca: render { job: 'v1', times: { from: 1.2, to: 1.6, count: 8 } }.",
        ],
        params: {
          "video: { from, to }": "qué trozo de la escena, en segundos (por defecto, entera)",
          "video: { turntable }": "true, una vuelta; 180, media; −360, hacia el otro lado. Gira la pieza sobre un plato, con la cámara y las luces quietas. También con la escena en marcha",
          "video: { seconds }": "lo que dura (una vuelta, 6 si no se dice)",
          "video: { fps }": "fotogramas por segundo: 24 (por defecto), 12 para ensayar, 30 o 60 más fluido y más caro",
          "video: { cuts }": "cortes a otra cámara: [{ at: 2.5, camera: 'detalle' }, …], con el segundo de la escena. Con `mix: 0.6`, se funden en 0,6 s en vez de cortar. Cada plano mide su exposición",
          "video: { fade }": "aparece y se va: { in: 0.5, out: 1 }, o true. Negro si no se dice `color`. El sonido, con ella",
          "video: { join }": "una película con planos ya rodados, en orden: [{ file: 'planos/01' }, { file: 'renders/dos.mp4', from: 1, to: 4, mix: 0.5 }]. Cada uno es una carpeta de fotogramas numerados o un vídeo de proyectos/. `mix` son los segundos que tarda en pasar del anterior a él, y `way` cómo: fade (se funden), dip (a un color y vuelta), wipe, slide, push, circle, zoom o whip (un latigazo), con `toward: 'left'`. `speed: 0.25` es cámara lenta de verdad (los fotogramas que faltan se hacen, no se funden), 6 es cámara rápida, −1 hacia atrás, y [[0, 1], [1, 0.2], [2, 1]] frena y vuelve. `steady: true` le quita el temblor a una toma hecha a mano (1, casi como con trípode). Si uno mide otra cosa se ajusta (`fit`: cover, contain o stretch). Encima van los rótulos y el sonido de la escena; `fade`, `width` y `aspect` valen igual",
          "video: { join, over }": "algo encima de la película: [{ file: 'logo.png', at: [0.9, 0.1], width: 0.12 }, { file: 'planos/cara', start: 2, end: 6, width: 0.3, round: 0.1, border: 0.003, shadow: 0.5, fade: 0.3 }]. Con `pin: [[0.31, 0.2], [0.6, 0.22], [0.6, 0.48], [0.31, 0.47]]`, en vez de `at`, va puesto en una pantalla o un cartel del vídeo: son sus cuatro esquinas en el fotograma en que empieza, y lo sigue mientras se mueva la cámara. Una imagen (con su transparencia) o un vídeo; `at` es su centro, de 0 a 1, y sin decirlo un vídeo va en la esquina de abajo a la derecha. También speed, from, loop y opacity",
          "video: { sheet }": "en vez de un vídeo, todos los fotogramas en una sola imagen, para un juego (flipbook, sprite sheet): { of: 'bum', frames: 64, columns: 8, elevation: 10 }. Con `of` sale solo eso, de frente, recortado a lo que ocupa y con el fondo transparente. width es el ancho de cada cuadro (256). La respuesta trae tiles: columnas, filas, fotogramas por segundo, los metros que mide cada cuadro y a qué altura de él está su base. file: un .png",
          "video: { sound }": "false, mudo; el archivo de un vídeo ya hecho, para cambiarle solo el sonido. help { topic: 'sound' }",
          "background: 'photo'": "encima de un vídeo real: camera.track { video: 'tomas/calle.mp4', height: 1.6 } saca del vídeo la cámara que lo rodó, con el suelo en z = 0; pon algo en él, scene.set { floor: 'shadow' }, un cielo o unas luces como las del sitio (scene.environment { sunAzimuth… }) y render { video: true, background: 'photo' }. Con otro vídeo o una foto detrás: background: { image: 'tomas/otra.mp4' }. Si delante de lo tuyo hay algo del vídeo (un banco, una esquina), pon una pieza sencilla en su sitio con object.set { catcher: true }",
          "camera, view, focus": "por dónde se mira, como en una imagen. Con `focus` y sin cámara, el encuadre va con quien se aleja",
          "quality, samples": "draft (por defecto; ya no se ve grano), normal, high. En la tarjeta gráfica cada fotograma se limpia con los tres de antes y los tres de después: `samples` son las que junta cada píxel entre todos (56 en draft, 112 en normal, 256 en high), y cada fotograma se traza con la séptima parte. Súbelas si lo que se mueve deprisa, o lo que cambia de luz de golpe, sale con grano",
          "width, aspect": "como en una imagen. width: 1280 el lado mayor; hasta 3840 en .mp4, y 16 megapíxeles en .mov o en fotogramas sueltos",
          shutter: "lo que se mueve deja estela, como en el cine: 0.5 por defecto; 0, nítido. En el ensayo (preview) no se pone. La vuelta del plato sale siempre nítida",
          caustics: "como en una imagen: la luz que juntan el vidrio y los líquidos. Con quality normal o high",
          "exposure, tone, background, bloom…": "como en una imagen. La exposición automática se mide una vez y es la misma en todo el plano",
          maxSeconds: "si no le da tiempo, entrega lo hecho; pedirlo otra vez lo acaba",
          file: "nombre del .mp4 dentro de proyectos/; acabado en / ('planos/01/'), una carpeta con los fotogramas en PNG, para montarlos con video { join }: los que ya estén no se repiten; con .gif, un GIF que se repite (480 de ancho y 15 por segundo si no se dice); con .mov, ProRes 4444, para los programas de montaje",
          "bits, compress, passes": "los fotogramas sueltos con toda la luz, para montar o retocar fuera: file: 'planos/01/*.exr' (o *.tif, *.webp…), y en un .exr, passes: true. Cada uno se hace con todas sus muestras, sin apoyarse en los de alrededor: tarda más",
          transparent: "background: 'transparent' con un .mov o una carpeta: cada fotograma lleva su opacidad, con la sombra que recoge el suelo (scene.set { floor: 'shadow' }, o object.set { catcher: true }) y los rótulos, para ponerlo encima de otra cosa",
        },
        returns: {
          image: "una hoja con los fotogramas que cuentan el vídeo: el primero, el último y los de en medio repartidos por lo que va cambiando; `sheet` dice sus segundos",
          problems: "lo que está mal, en qué segundo y, si es de cómo se ha calculado, con qué se arregla (`try`): salta (un golpe de un fotograma a otro), parpadea, no empalma (una vuelta o un bucle que da un tirón al repetirse), oscuro, quemado, quieto (un rato sin que pase nada), fuera del cuadro, cortado y no se ve (con quién)",
          "light, motion": "luz media, mínima y máxima; cuánto cambia cada fotograma de media y dónde más",
          "video.loops": "true si el final empalma con el principio",
        },
        tips: ["Lo que se mueve se comprueba antes y más barato con ask { what: 'motion' } y look { times: 6 }.", "Para enseñar un objeto: scene.studio y render { video: { turntable: true, seconds: 6 } }.", "Un plano con intención pide su cámara: anim.path o anim.tween la mueven, y lookAt la deja mirando a alguien."],
      },
      reference: {
        summary: "Modelar a partir de una foto o un dibujo, sabiendo en centímetros cuánto falta para parecerse. La foto se guarda en una cámara puesta donde se hizo: desde ella se mide, se compara y se renderiza.",
        steps: [
          `1. La imagen (${FORMATS}) va dentro de proyectos/. Un alzado (de frente, de lado, en planta): camera.match { image: 'silla.png', view: 'front', height: 0.9 }. Una foto con perspectiva: camera.match { image: 'silla.jpg', azimuth: 30, elevation: 15, height: 0.9 }, con los ángulos a ojo (azimuth 0 de frente, 90 desde la derecha). height o width es lo que mide de verdad.`,
          "2. look { reference: true } enseña la foto con una cuadrícula de 0 a 1 y qué se ha entendido que es el sujeto. Míralo siempre: de ahí salen todas las medidas. Si coge de más o de menos, señálalo: camera.match { id, subject: { outside: [[0.5, 0.86]] } } (una sombra, el hueco de un asa) o inside: un punto vale por toda su zona, y se suma a lo ya dicho. Si el objeto es del color del fondo, dibuja su contorno a ojo con 10 a 20 puntos, subject: { outline: [[x, y], …] }: se ajusta solo al borde.",
          "3. look { reference: true, crop: [0.4, 0.1, 0.7, 0.4] } acerca un trozo de la foto, con su cuadrícula: así se leen bien los detalles y sus coordenadas. Mide antes de modelar: ask { what: 'reference', at: [[0.3, 0.2], [0.7, 0.2]], rows: 12 } dice dónde cae cada punto en la escena y de qué color es, lo que hay entre dos, y el ancho a cada altura.",
          "4. Modela primero lo grande. El contorno de la foto ya es un dibujo: mesh.lathe { profile: { photo: 'foto' } } hace un jarrón, una copa o una pata torneada (side: 'left' si el otro lado tiene un asa) y mesh.shape { outline: { photo: 'foto' }, depth: 0.02 }, una placa con sus agujeros, a su tamaño y en su sitio; crop: [izq, arriba, der, abajo] coge solo un trozo. Si la foto tiene perspectiva, camera.match { id } afina entonces la cámara con tu modelo; repítelo cuando el modelo se parezca más.",
          "5. look { compare: true }: la foto, lo tuyo y las diferencias, con la nota (0 a 100) y los arreglos listos para copiar en do. Haz los que tengan `sure` alto y vuelve a comparar: `before` es la nota de la vez anterior.",
          "6. Con materiales y luces, render { compare: true } compara también colores y luz.",
        ],
        camera: {
          "view: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom'": "un alzado o un plano: sin perspectiva, a escala exacta",
          "azimuth, elevation": "una foto: a ojo basta, y con el modelo empezado se corrige sola (hasta unos 25° de error)",
          "view: 'auto'": "la busca por la silueta; hace falta un modelo que ya se parezca. `rivals` avisa de otras vistas que casan casi igual: en algo simétrico, de frente y por detrás son la misma silueta",
          points: "la cámara exacta con 4 o más puntos reconocidos: [{ at: [x, y, z], px: [0.31, 0.88] }]. Lo mejor si sabes dónde están las esquinas de algo de medida conocida",
          note: "Con un modelo de solo bloques la vista mejora poco y se queda cerca de lo que digas; da `lens` si la sabes.",
        },
        reading: {
          score: "0 a 100: cuánto coinciden las siluetas (85 %) y los bordes de dentro (15 %). `before`: la vez anterior",
          "missing, extra": "qué parte del sujeto te falta y qué parte de lo tuyo sobra, en %",
          "gapCm": "a cuánto está tu contorno del de la foto: de media y en el peor sitio",
          fixes: "de más a menos importante: `why` lo explica, `sure` dice cuánto fiarse (0 a 1) y `do` es la operación lista. Están probados: cada uno sube la nota. `afterFixes` es la nota si los haces todos",
          zones: "dónde sobra o falta algo, con su número en la lámina: `at` y `from`–`to` en el mundo, `thick` lo gruesa que es",
          widths: "[altura, ancho en la foto, ancho tuyo]: para perfiles de torno y para saber por dónde te pasas",
          "colors, light": "solo se fía del tono con look; con render { compare } da el color que falta y cuánta luz",
          unseen: "piezas tuyas que desde ahí no se ven: de esas la foto no dice nada",
        },
        limits: [
          "Solo se sabe lo que se ve: lo que hay detrás y el fondo de cada cosa los decides tú. Con dos fotos (de frente y de lado), una cámara para cada una.",
          "Los arreglos mueven, escalan o quitan piezas enteras; lo que falta lo tienes que modelar tú.",
          "`subject.sure` bajo (menos de 0.75) o con `doubts`: el fondo se confunde con el sujeto. Una sombra marcada, un cristal o un objeto del color del fondo pueden salir mal incluso con `sure` alto: mira el recorte.",
        ],
      },
      formulas: FORMULAS,
      easing: {
        summary: "Cómo va de un valor a otro: `ease` en anim.tween, anim.path, anim.keys… Sin decirlo, arranca y frena suave.",
        ease: PACE_HELP,
        keys: "En anim.keys cada clave lleva su `ease` (cómo se llega a ella) o sus mandos: in: [segundos, valor] y out: [segundos, valor] desde la clave, como en un editor de curvas. Sin nada, las del medio se pasan sin pararse y sin pasarse (flow). Cada eje puede llevar sus claves y su ritmo: set: { 'position.z': 1 }, y en otras claves, 'position.x'.",
        repeat: "anim.tween { repeat, back, loop }; anim.keys { loop: true | 'offset' (cada vuelta sigue desde donde acabó la otra) | 'mirror' (ida y vuelta) }.",
        see: "look { curves: true, focus: 'pelota' } las dibuja; ask { what: 'curves', id: 'pelota', count: 9 } dice cuánto vale en cada instante, su máximo, su mínimo y lo más deprisa que cambia.",
        examples: [{ op: "anim.tween", target: "caja", move: [2, 0, 0], ease: [0.7, 0, 0.2, 1] }, { op: "anim.tween", target: "caja", move: [0, 0, -1], ease: { bounce: 3, keep: 0.5 } }, { op: "anim.tween", target: "caja", scale: 1.4, ease: { points: [[0, 0], [0.4, 1.2], [0.7, 0.95], [1, 1]] } }, { op: "anim.tween", target: "aguja", turn: 360, ease: { steps: 60 }, duration: 60 }],
      },
      animation: {
        summary: "La escena entera en el tiempo: cosas que se mueven, giran, siguen un camino, se encienden, aparecen o van en la mano de alguien, cámaras incluidas. No se ponen claves: se dice qué hace cada cosa y de qué segundo a cuál. Los personajes, sus poses y sus pasos: help { topic: 'characters' }.",
        idea: "Lo que hay en el documento es el punto de partida y no cambia: cada movimiento guarda solo lo que cambia desde ahí, así que el objeto se puede recolocar, colgar de otro o copiar, y se sigue moviendo igual. Los movimientos de un objeto se suman, en el orden en que empiezan. Repetir un `name` sustituye a aquel.",
        steps: [
          "1. anim.tween { target, start, end, … }: de un segundo a otro, algo se mueve (move: cuánto; to: a qué punto; on: { object, side }: encima o al lado de algo), gira (turn: los grados que sean, axis, pivot: 'left' es una bisagra y el id de otro objeto, una órbita), crece (scale), mira (lookAt: un objeto, y lo persigue), aparece o desaparece (visible), o cambia un valor: power, color, lens, focus, fstop, opacity… Con { material } en vez de target: color, emissiveStrength, roughness… Devuelve cómo acaba.",
          "2. Cómo va: ease (smooth, linear, in, out, bounce, spring, step), repeat, back (ida y vuelta), loop (sin fin), arrive (del revés: viene de ahí y acaba como está en la escena), lift (en arco: un salto), stagger (varios objetos, uno detrás de otro).",
          "3. anim.path { target, path: [[x, y, z], …], speed }: recorre un camino a velocidad constante y con el frente por delante; dice a qué segundo pasa por cada punto. Varios con gap son un tren; closed y loop, un circuito.",
          "4. anim.hold { target, by, bone?, start, end }: desde que lo coge hasta que lo suelta va con quien lo lleva, sin despegarse, y se queda donde lo suelte. Que un personaje ande hasta una cosa, la coja y la deje en otra parte es una sola orden, anim.carry: help { topic: 'acting' }.",
          "4b. Lo que cae de verdad: object.drop { target, start: 1 } lo suelta en ese segundo y graba la caída, con sus botes y sus choques; bounce, push y spin lo lanzan. Si va en la mano de alguien, lo suelta y sale con su velocidad. object.pile { …, start } se ve echar pieza a pieza.",
          "5. Si nada de eso basta: anim.keys { target, clip, keys: [{ time, position, rotation, power… }] } (valores absolutos en cada instante) y anim.play para decir cuándo suena cada animación y fundir unas con otras.",
          "5b. Cualquier otro valor, por su nombre: anim.tween { target: 'caja', set: { 'bevel.width': 0.04 } }, { target: 'silla', set: { height: 1.2 } }, { material: 'chapa', set: { 'oxido.amount': 1 } }, { target: 'scene', set: { hour: 20, 'fog.visibility': 60, exposure: 1 } }. ask { what: 'animatable', id } dice todos los de algo. O una orden entera hecha poco a poco: anim.tween { change: { op: 'modifier.update', target: 'caja', type: 'bevel', width: 0.04 } }.",
          "5c. Sin claves, una cosa manda sobre otra: anim.drive { target: 'rueda', set: { 'turn.z': \"travel('coche') / 0.3 * 57.3\" } } (help { topic: 'formulas' }); anim.rule { target, type }: copia a otro, no se aleja, no se hunde, lo mira, se estira hasta él, va por una curva, se pega a una superficie; vale para huesos. anim.shake: cámara en mano, un golpe, una luz que titila.",
          "5d. Con el ritmo a mano: ease admite [x1, y1, x2, y2], { points }, { steps }, { bounce }, { spring }… (help { topic: 'easing' }), y las claves, mandos (`in`, `out`). look { curves: true, focus } dibuja las curvas y ask { what: 'curves', id } las dice en números.",
          "5e. Retocar lo hecho o lo capturado: anim.edit { target, clip, spikes, smooth, simplify, close, reverse, stretch, shift }. Dice cuántas claves quedan y cuántos milímetros se aparta. insert: [1.2] pone una clave ahí sin que cambie nada, para retocar desde ella.",
          "5f. Momentos con nombre: anim.mark { name: 'golpe', time: 1.4 }; después, start: 'golpe', end: 'golpe+0.5' en cualquier orden, en look, en render y en ask. Con camera, el vídeo cambia ahí de cámara.",
          "5g. Saber por qué se mueve algo: ask { what: 'motion' } y ask { what: 'object', id } dicen sus movimientos, sus reglas (`rules`) y sus cuentas (`drives`), con el nombre con el que se quitan (anim.delete) o se cambian.",
          "6. Mirar: look { times: 6 } es una hoja con seis instantes de toda la escena, desde la misma vista (o por una cámara: camera), y en números lo que cambia cada cosa. { from, to, count } mira un tramo; look { time: 1.5 }, un solo segundo con cualquier opción de look. Para juzgar un gesto: look { times: 6, ghosts: true, trails: 'ana/mano.r' }, las posturas una sobre otra y el arco que hace la mano.",
          "7. Comprobar sin ojos: ask { what: 'motion' }: qué hace cada cosa y a qué velocidad, y en `problems` lo que falla y en qué segundo: saltos, cosas que se atraviesan, que se hunden en el suelo o acaban en el aire, bucles que no cierran. Casi todas las preguntas admiten `time`: ask { what: 'measure', a: 'mano', b: 'taza', time: 2 }.",
          "8. render { time: 1.5 }: la imagen final de ese segundo; con shutter: 0.5, lo que se mueve deja estela. render { video: true }: la escena entera en un vídeo. help { topic: 'video' }.",
        ],
        recipes: [
          { what: "una puerta que se abre", do: { op: "anim.tween", target: "puerta", turn: 100, pivot: "left", start: 0.5, end: 1.6 } },
          { what: "dejar una caja sobre la mesa (se levanta lo justo para no atravesarla)", do: { op: "anim.tween", target: "caja", on: { object: "mesa", side: "top" }, start: 1, end: 2 } },
          { what: "una vuelta de cámara alrededor de algo", do: { op: "anim.tween", target: "camara", turn: 360, pivot: "estatua", duration: 8, ease: "linear" } },
          { what: "una cámara que avanza sin perder de vista a alguien", do: { op: "anim.path", target: "camara", path: [[2, -3, 1.5], [3, 0, 1.6]], lookAt: "gato", duration: 5, ease: "smooth" } },
          { what: "una pelota que da tres saltos", do: { op: "anim.tween", target: "pelota", move: [0.8, 0, 0], lift: 0.5, repeat: 3, ease: "linear", duration: 1.8 } },
          { what: "una pelota que cae de la mesa y bota", do: { op: "object.drop", target: "pelota", push: [0.8, 0, 0], bounce: 0.7, start: 1 } },
          { what: "una pantalla que se enciende", do: { op: "anim.tween", material: "pantalla", emissiveStrength: 5, start: 1, duration: 0.2 } },
          { what: "un día entero en diez segundos (antes, scene.environment { hour: 7, latitude: 40 })", do: { op: "anim.tween", target: "scene", hour: 21, duration: 10, ease: "linear" } },
          { what: "una caja que se redondea", do: { op: "anim.tween", target: "caja", set: { "bevel.width": 0.2 }, duration: 1, ease: "back-out" } },
          { what: "un muro que se levanta ladrillo a ladrillo (con sus filas hechas con array)", do: [{ op: "modifier.add", target: "muro", type: "build", shown: 0, by: "pieces", order: "z" }, { op: "anim.tween", target: "muro", set: { "build.shown": 1 }, duration: 3, ease: "linear" }] },
          { what: "agua que ondula sola", do: { op: "modifier.add", target: "estanque", type: "wave", height: 0.03, length: 0.6, push: [0, 0, 1], speed: 0.5 } },
          { what: "una torre que se dobla, más cuanto más arriba, y se endereza", do: [{ op: "modifier.add", target: "torre", type: "deform", kind: "bend", angle: 60, toward: "x", where: { gradient: { axis: "z" } } }, { op: "anim.tween", target: "torre", set: { "deform.strength": 0 }, duration: 2 }] },
          { what: "un muelle que va del techo a la pesa, por mucho que se mueva", do: { op: "anim.rule", target: "muelle", type: "stretch", from: { object: "techo", at: "bottom" }, to: { object: "pesa", at: "top" }, volume: 1 } },
          { what: "una cámara en mano", do: { op: "anim.shake", target: "camara", like: "handheld" } },
          { what: "un ventilador", do: { op: "anim.tween", target: "aspas", turn: 360, loop: true, ease: "linear", duration: 0.7 } },
          { what: "un coche que arranca y frena suave, a velocidad fija en medio", do: { op: "anim.path", target: "coche", path: [[0, -20, 0]], speed: 8, soft: [2, 1.5] } },
          { what: "pasar el foco de una cosa a otra", do: { op: "anim.tween", target: "camara", focus: "fondo", start: 2, duration: 1 } },
          { what: "piezas que aparecen una tras otra creciendo desde el suelo", do: { op: "anim.tween", target: ["torre.1", "torre.2", "torre.3"], scale: [1, 1, 0.01], pivot: "bottom", arrive: true, stagger: 0.2, duration: 0.6, ease: "spring" } },
        ],
        limits: "En el visor se mueve todo menos la luz: el sol, la niebla y la exposición animados se ven en look, render y vídeo. En un GLB, lo que cambia de caras en cada fotograma (un taladro que avanza) son mallas que se relevan; si pesan mucho, se relevan menos veces por segundo, y se avisa. Un componente animado se rehace en cada instante: uno de cien piezas tarda unas centésimas por fotograma. Lo que se repite sin fin cuenta una vuelta en lo que dura la escena. Las telas no se graban: solo queda cómo acaban. Lo que cae choca con lo demás donde esté al soltarlo: una puerta que se cierra a mitad no lo empuja.",
      },
      titles: {
        summary: "Letras encima de la imagen: títulos, carteles, créditos y subtítulos. Salen en el vídeo y el GIF; en una foto, con render { time, titles: true }.",
        steps: [
          "1. title.add { text: 'El último tren', start: 0.5, duration: 2.5, font: 'georgia bold' }: se reparte solo en líneas. `at`: 'center', 'top', 'bottom', 'lower', las esquinas o [x, y] de 0 a 1.",
          "2. title.subtitles {}: los de lo que dicen los personajes con anim.say, cada palabra a su hora. Para un vídeo corto: { words: 3, lit: '#ffd23f', font: 'arial black' }. Si cambias lo que dicen, cambian solos.",
          "3. Mira cómo queda: look { camera: 'cam', time: 1.2, titles: true }; o todo seguido, render { video: true, quality: 'sketch' }. En `problems` sale lo que no se podrá leer: pequeño, sin tiempo, encima de otro, o del color del fondo.",
        ],
        style: "size (0.04 subtítulo, 0.09 título), color, font, upper, stroke (borde), box (fondo), shadow, enter y leave.",
        enter: MOVES,
        limits: "Son letras planas sobre la imagen. Para letras con volumen dentro de la escena, mesh.text. Sin emojis ni letras que no tenga la fuente.",
      },
      sound: {
        summary: "Lo que suena en la escena y va en el vídeo: archivos, ruidos hechos al momento, música escrita con notas, y los pasos y golpes de lo que se mueve, que salen solos. No lo puedes oír, así que se mezcla solo a un volumen corriente y se cuenta en números.",
        steps: [
          "1. sound.foley {}: pone un ruido en cada paso (según el suelo que se pisa) y en cada golpe (según el material, el tamaño y la fuerza). Si cambias la animación, cambian con ella.",
          "2. sound.add { make: 'rain', gain: -10 }: un ruido hecho, sin archivo. sound.add { make: 'hit', stuff: 'glass', size: 0.1, start: 2.4, at: 'copa' }: un golpe, desde un objeto. Con `at` se oye según lo lejos que esté de la cámara, y por su lado.",
          "3. sound.design { name: 'choque', like: 'clash' } o { name, layers: [{ hit: 'sword', with: 'shield', force: 0.9, loose: 0.5 }, { thump: 80, long: 0.1 }] }: cualquier otro sonido, por capas. Contesta qué se oye y avisa si suena a hecho con cuentas; con el mismo nombre y `change: { 0: { gain: -6 }, 2: null }` se afina. Cómo, en help { topic: 'sfx' }.",
          "4. sound.add { file: 'sonidos/musica.wav', gain: -14, loop: true, leave: 2 }: un archivo de proyectos/. WAV siempre; mp3, ogg o m4a, si está ffmpeg.",
          "5. anim.say { target, text, voice: 'voces/hola.wav' }: una voz grabada que dice ese texto. La boca va con lo que se oye.",
          "6. sound.music { tempo: 92, parts: [{ play: 'strings', notes: 'p d3 a3 | < f3:2 | ff d3+a3:4' }] }: una pieza tocada al momento. Devuelve cuándo cae cada compás. Cómo se escribe, en `music`.",
          "7. Lo que le pasa a un sonido: `through: 'tv'` lo saca por el altavoz de una tele; `speed: 0.5`, el doble de lento y grave. sound.slow { start, end, rate: 0.25 } frena el tiempo en la mezcla y lo devuelve; sound.duck { id: 'musica', under: 'voz' } aparta uno mientras suena otro. `level: [[0, -12], [3, 0], [8, -12]]` le lleva el volumen a mano por la escena, `band: [null, 300]` deja solo una franja de hercios (un viento por capas, cada una con sus rachas), y `pan: -0.6` lo lleva a la izquierda sin ponerlo en un sitio. Pisar nieve: `crampon`, con `ground: 'crust'` (costra helada), `'packed'` (pisada y prieta) o `'deep'` (honda y blanda); cambia `seed`, `pan` y `duration` en cada paso, que dos iguales cantan.",
          "8. Que algo se mueva a su ritmo: anim.drive { target: 'altavoz', set: { scale: '1 + 0.2 * sound(\"musica\", \"low\")' } }. beat('musica') da 1 en cada golpe y se apaga; beats('musica') los cuenta. Si cambias la música, cambia con ella.",
          "9. ask { what: 'sound' }: qué suena, cuándo, a cuánto y qué está mal (algo que no se va a oír, dos voces a la vez, ratos en silencio). Con `id`, qué oiría una persona en ese. look { sound: 'choque' } lo dibuja, y look { sound: ['a', 'b'] } los compara.",
          "9. render { video: true } ya lo lleva. Si luego solo cambias el sonido, render { video: { sound: 'renders/plano.mp4' } } (con el mismo trozo) se lo pone a ese vídeo sin volver a calcular la imagen. video: { sound: false }, mudo. io { action: 'export', format: 'wav' }, solo el sonido.",
        ],
        make: NOISES, stuff: Object.keys(STUFF), through: THROUGH,
        music: {
          notes: "En un texto: letra y octava, d4 f#3 bb2 (c4 es el do central). Un acorde con mayúscula, Dm Bb C/E A7@3 (@3, la octava), o sus notas juntas, d3+a3+f4. - silencio, _ alarga la anterior, x golpe de percusión y k el otro golpe (aro, abierto, apagado).",
          length: "Sin decir nada, `step` tiempos (1, una negra). d4:2 son dos; d4:1/2, medio.",
          how: "Detrás de la nota: ! acento, ' picada, ~ temblando o redoble, ^ llega resbalando. d3..d6:1, un barrido por la escala.",
          force: "ppp pp p mp mf f ff fff valen desde donde se ponen; p < … ff crece de una a otra, y > mengua.",
          repeat: "(d4 e4)x4. Los | comprueban que cada compás cuadra, y dicen cuál no.",
          parts: "Cada parte: play, notes, y si hace falta bar (en qué compás entra), step, gain, pan, transpose, wet (más o menos sala), sing (la vocal del coro).",
          time: "tempo son negras por minuto, o [{ bar: 1, bpm: 90 }, { bar: 9, bpm: 120, ramp: true }]. Para casarla con la imagen: segundos = tiempos · 60 / tempo.",
          instruments: Object.fromEntries([...new Set(Object.values(VOICES).map((v) => v.family))].map((f) => [f, Object.fromEntries(Object.entries(VOICES).filter(([, v]) => v.family === f).map(([k, v]) => [k, v.does]))])),
        },
        levels: "gain son decibelios: −6, la mitad de fuerte. De guía: voz 0, ruidos de 0 a −6, ambiente de −10 a −18, música de −12 a −20 si hay voz. sound.mix { room: 0.5 } le da eco al sitio.",
        limits: "No lo puedes oír: `hears` es una cuenta. Si es para alguien, que lo escuche antes de darlo por bueno. No hay voz que hable: la grabación la traes tú. La música es de orquesta y percusión: no hay cantantes con letra ni guitarra eléctrica. La cámara no cambia el tono de lo que pasa rápido.",
      },
      sfx: {
        summary: "Cómo montar cualquier sonido por capas con sound.design: de verdad, de cine, de anime, de dibujos o de consola vieja.",
        how: [
          "Un sonido de verdad casi nunca es una cosa: un puñetazo es carne, hueso, un empujón de aire y la manga que roza. Piensa qué se toca con qué, qué tiembla después, qué cae y dónde está; una capa para cada una, y la que manda, más fuerte.",
          "Con `gain: 0` todas las capas salen igual de fuertes a igual `force`, `press` o `level`, sea una canica o un portón: deja la que manda en 0 y baja las demás, de −4 (se nota) a −20 (solo se echa de menos).",
          "Una receta (`like`) es de dónde partir, no el sonido de siempre: una espada no suena igual en una cueva que en un duelo a dos metros. Piensa en la escena y cambia la hoja, la fuerza, con qué da, el sitio, la distancia y el estilo.",
          "Lo que mejor sale: golpes, pasos, armas, aire, explosiones, energía, máquinas y sonidos de juego. Lo que peor: las voces de animales y de personas, que quedan de máquina, y lo que son muchas piezas a la vez (cadenas, grava, cristales). Para eso, si hay una grabación, úsala de capa, { file: 'sonidos/lobo.wav' }, y ponle encima lo demás.",
          "Lo que delata a un sonido hecho con cuentas son tres o cuatro notas limpias que se apagan solas: un tarro. No apiles golpes de metal o de vidrio para dar fuerza; lo que da fuerza es `thump`, ruido corto, más `force` y algo pesado. El metal, agarrado (`held`) y repiqueteando (`loose`).",
          "Dos golpes iguales seguidos cantan: usa `times`, que da otra toma cada vez, o cambia `seed`.",
          "Lee `hears`: `centre`, el centro de lo que se oye. En grabaciones: puñetazo y cuerpo que cae, 600–1400 Hz; pasos, 700–2500; explosión, 500–1200; espadas y cadenas, 2000–4000; aire, 400–1700; monedas y cristales, 2000–5000.",
          "Fuera de la realidad: `style`, y capas de tone, flow, arc y throat. Una curva [[segundo, valor], …] vale en casi todo número que se mueva.",
        ],
        layers: Object.fromEntries(Object.entries(LAYERS).map(([k, v]) => [k, `${v.does}. Lleva: ${v.takes.join(", ")}`])), any: "at, gain, pan, times, band, eq, drive, bend, reverse, fade, leave y seed, en todas.", means: MEANS,
        things: `Por su nombre: ${Object.keys(THINGS).join(", ")}. O hechas: { of, shape, size, held }, con size en metros y held de 0 (suelta) a 1 (agarrada); o { like: 'sword', size: [1.2, 0.06, 0.005] }.`,
        of: Object.fromEntries(Object.entries(MATTER).map(([k, m]) => [k, m.does])), shape: SHAPES, space: SPACES, style: STYLES, recipes: Object.fromEntries(Object.entries(RECIPES).map(([k, r]) => [k, r.does])),
      },
      hands: {
        summary: "Una mano, un pie o una garra que aguanten de cerca. Lo que delata a una mano hecha por ordenador, por orden: dedos como salchichas (todo redondo y con bultos en las articulaciones), uñas puestas encima, dorso liso sin huesos ni tendones, piel de un solo color y demasiado viva.",
        order: [
          "1. El esqueleto, en números y ya en su postura: para cada dedo, el nudillo, las dos articulaciones y la punta. Modelar la mano abierta y doblarla después estropea los pliegues. Si agarra algo, dobla cada falange hasta que su distancia al objeto sea el grueso de la carne menos 1 mm (bisección en el guion).",
          "2. La carne, en arcilla. Cada dedo es UN `limb` de la raíz a la punta con la tabla de `finger`, y con `facing` en cada punto; nada de una cápsula por falange con bolas en las articulaciones: eso da los bultos. Va en un `group` con blend: 0 y joint: { at: nudillo, radius: 0.035, blend: 0.0075 }: se funde con la palma y no con el dedo de al lado.",
          "3. La palma: un `limb` por metacarpiano (de dentro de la muñeca a pasado el nudillo, medio ancho 9,5 mm, dorso 6 a 9, palma 8 a 12), una bola en cada nudillo, la almohadilla de debajo de los dedos, el músculo del pulgar (el bulto grande, por el lado de la palma) y el del meñique, y una lámina entre el pulgar y el índice. Muñeca y antebrazo, otro `limb`: 25 mm de medio ancho y 16 de grueso a cada lado en la muñeca, 27 y 18 a 6 cm, 34 y 25 a 15 cm.",
          "4. Los tendones del dorso son lo que la hace creíble: cuatro `limb` finos (radius 2 a 2,5 mm, blend 5 mm) de la muñeca a cada nudillo, asomando 1 mm, y que pasen por encima del nudillo. Y la cabeza del cúbito, un bulto suave en la muñeca del lado del meñique.",
          "5. Lo que agarra: réstalo a la arcilla con blend 1 mm y la carne se amolda. Después clay.bake con resolution 500 o más (medio milímetro).",
          "6. Uñas: mesh.nail, una orden por dedo, con `along` hacia la punta y `out` hacia el dorso. Cada una con su `free`, de 0 a 0.0005: cuatro bordes blancos iguales son una manicura postiza.",
          "7. Piel: preset 'skin' y encima capas con sitio (abajo). Vello muy fino con mesh.strands: 0,045 mm de ancho, 7 mm, unos mil en el antebrazo.",
          "8. Míralo sin color antes de pintar (look { mode: 'clay' } por delante, por detrás y por el canto) y, al final, un trozo a tamaño real: render { width: 1600, crop: [0.4, 0.4, 0.7, 0.7] }.",
        ],
        measures: {
          hand: "Adulta, 19 cm de la muñeca a la punta del corazón, 8 de ancho en los nudillos. En mm, con x hacia los dedos, y hacia el pulgar y z hacia el dorso, los nudillos: índice [86, 23, -1], corazón [88, 3, 2], anular [81, -16, 0], meñique [72, -34, -6]. La base del pulgar, [21, 20, -13].",
          bones: "Falanges, mm: índice 44, 25, 24; corazón 48, 29, 25; anular 45, 27, 25; meñique 35, 20, 22; pulgar 46 (metacarpiano), 33, 29. La última dobla unos dos tercios de lo que dobla la de en medio. Los dedos juntos convergen al cerrarse.",
          finger: {
            what: "Índice, mm: a qué altura, medio ancho (radius), dorso (front), palma (back) y square. Corazón ×1,02; anular ×0,96; meñique ×0,85.",
            rows: [["16 dentro de la palma", 6.4, 3.8, 7, 0], ["nudillo", 8.6, 7, 8.4, 0.05], ["30 % de la 1.ª falange", 9, 7.6, 9.2, 0.1], ["58 %", 8.7, 7.3, 8.8, 0.15], ["6 antes de la articulación", 8.9, 7.3, 7.9, 0.25], ["1.ª articulación, 0,9 hacia fuera del doblez", 9.1, 7, 7.2, 0.3], ["6 después", 8.5, 6.9, 7.4, 0.22], ["mitad de la 2.ª", 8.1, 6.5, 7.9, 0.12], ["5 antes de la siguiente", 7.9, 6.2, 6.9, 0.2], ["2.ª articulación", 8, 5.9, 6.4, 0.25], ["27 % de la última", 7.75, 5.5, 6.9, 0.12], ["52 %", 7.7, 5, 7.3, 0.08], ["70 %, 0,2 hacia la palma", 7.5, 4.6, 7, 0.05], ["4,6 antes de la punta, 0,5 hacia la palma", 6.7, 3.8, 6.1, 0]],
            ends: "0.0046 en la punta: por arriba baja recta hacia la uña y por abajo queda la yema.",
          },
          thumb: "Más ancho que grueso: 9,8 de medio ancho en la articulación, 10 a media uña y 7 en la punta; dorso 7,5, 5,8 y 3,4; palma 8, 8,6 y 5.",
        },
        skin: [
          "Base poco viva (#d6b09c en una piel clara): en sombra la viveza se dobla, y una base que de frente parece bien sale naranja por detrás.",
          "Pega antes a la piel los puntos de cada capa, onto('mano', curve(puntos, 6), { local: true }), o la mancha saldrá a trozos.",
          "Rojo (#f1aea4, multiply, 0.4 a 0.55) con `spot` de 8 a 12 mm en yemas (hasta 0.7), nudillos y alrededor de las uñas. Venas: { spot: { at: puntos, radius: 0.0023 } } con color #b9d0cf en multiply 0.24 y, en otra capa, height 0.0005.",
          "Arrugas de cada articulación, a lo ancho del dedo: { and: [{ spot: { at, radius: 0.0105, soft: 0.75 } }, { noise: { size: 0.0023, octaves: 2, type: 'ridged', stretch: 7, along: ladoDelDedo, warp: 0.25 }, levels: [0.35, 1] }] } con height -0.0002 y, en otra capa con la misma máscara, color #d18f7a en multiply 0.45: un pliegue es un surco oscuro. Si salen rayas claras, como arañazos, sobra height. En una articulación muy doblada, tres rayas finas cruzadas (`spot` de 0,42 mm por una curva pegada a la piel) y nada más.",
          "Líneas de la palma y pliegues de la muñeca: `spot` de 0,7 mm por una curva, height -0.00045.",
        ],
        example: { do: "help { topic: 'hands' }.recipe es un dedo entero con su uña y su piel: do { script: recipe }. El resto de la mano se hace igual, dedo a dedo." },
        recipe: FINGER,
        feet: "Un pie: mismos pasos. Dedos cortos (el gordo, 30 mm y 11 de medio ancho; los demás, 20 a 12), uñas con width y length a mano y el talón y la planta más llenos por debajo (back). Una garra: mesh.nail con length y free grandes y round: 1.",
      },
      face: {
        summary: "Caras que gesticulan y hablan. A una cabeza con dos ojos (dos bolas) se le da todo en una orden: boca que se abre con dientes y lengua, párpados, ojos que giran, y sus gestos.",
        create: "Una persona para verla de cerca: head.create { name: 'cabeza', at: [0, 0, 1.6], eye: '#c97f10', face: { eyeUp: 12, jaw: 37 } } hace la cabeza entera (párpados y labios de verdad, ojos, pestañas, cejas, dientes, orejas) con sus medidas en milímetros, y rig.face la cuelga del esqueleto. El pelo, en mechones: hair.create { on: 'cabeza', locks: [{ path, width }] }. Los párpados son de la piel: `parpado` de 0 a 1, y lo demás se ajusta solo.",
        steps: [
          "1. rig.face { target: 'cabeza' }: encuentra los ojos y pone la boca donde la tendría una persona. Devuelve dónde; si no te gusta, deshaz y di mouth: { at, width }. La cabeza mira a −Y y no puede ser arcilla (clay.bake antes). Vale también con el cuerpo entero en una pieza. Las cejas o el bigote que lleve pegados se mueven con la piel.",
          "2. anim.face { target, mood: 'happy', start }: una cara, que dura hasta la siguiente (o hasta `until`). Con `skin`, gestos sueltos: { sonrisa: 0.5, 'cejas.l': 1 }. `strength` la exagera o la deja en nada. Parpadea sola.",
          "3. anim.say { target, text: 'Hola, ¿qué tal?' }: mueve la boca con lo que dice y devuelve cuándo suena cada palabra. Se suma a la cara que tenga y a lo que esté haciendo. Con `voice`, una voz grabada (help { topic: 'sound' }).",
          "4. Al mirar algo, anim.pose { bones: { cabeza: { lookAt: 'luis' } } } mueve la cabeza y los ojos, que llegan antes.",
          "5. Míralo de cerca: look { times: 6, focus: 'cabeza', zoom: 1.5 }.",
        ],
        moods: Object.keys(MOODS),
        recipes: [
          { what: "se da un susto y se echa a reír", do: [{ op: "anim.face", target: "ana", mood: "surprised", start: 1, duration: 0.12 }, { op: "anim.face", target: "ana", mood: "laugh", start: 2.2 }] },
          { what: "lo dice enfadada, señalando la puerta", do: [{ op: "anim.face", target: "ana", mood: "angry" }, { op: "anim.say", target: "ana", text: "¡Fuera de aquí!", start: 0.5 }, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "puerta", hand: "point" }, cabeza: { lookAt: "puerta" } }, start: 0.6 }] },
        ],
        limits: "Sin `voice` no hay voz: es la boca. Los ojos tienen que ser objetos aparte para girar y tener párpados; pintados, solo hay boca y cejas. Un hocico o un pico, con cut: false.",
      },
      acting: {
        summary: "Personajes que hacen cosas: andar hasta un sitio rodeando lo que haya en medio, sentarse, levantarse, saltar, bailar, tumbarse, saludar, hablar con las manos, coger, llevar y dejar, abrir puertas y cajones, empujar. Una orden cada cosa, y ninguna clave. Hace falta un esqueleto (rig.create, o el que traiga un modelo importado): personas y animales de cuatro patas.",
        idea: "Cada orden decide lo que decidiría una persona (con qué pie sale, por dónde pasa, de qué lado coge la taza, cuánto se agacha) y devuelve los segundos en que pasa cada cosa, para casar lo demás. Van una detrás de otra si no dices `start`. Los pies no resbalan y la mano toca justo donde debe en cualquier instante. Repetir un `name` cambia esa orden; anim.delete { move: name } la quita entera.",
        steps: [
          "1. anim.walk { target, to }: `to` es un punto, un objeto (se para delante, mirándolo; si está sobre una mesa, se arrima a la mesa) o { object, side }. Sube y baja escaleras y cuestas, un pie en cada peldaño, y va a lo que esté en otro piso. Rodea lo que haya en medio; si no cabe, lo dice. run: true corre, change: [{ at: 3, run: true }] cambia de paso por el camino, path obliga a pasar por unos puntos y face dice a qué queda mirando. Quien no tenga animación de andar la recibe hecha a sus medidas, y también la de estar de pie respirando.",
          "2. anim.act { target: 'ana', do }: lo que sabe hacer cualquiera. Con todo el cuerpo: sit { on: 'silla' } (sin on, en el suelo), stand, crouch, kneel, lie (con on: 'cama', se acuesta), crawl, climb { on }, jump { to | distance | height }, fall, dance { style, seconds }, wait. Encima de lo que esté haciendo (andar, estar sentada): wave, clap, talk, point { at }, look { at }, nod, shake, shrug, cheer. Va andando si está lejos, se levanta sola antes de andar, y si donde se le manda no cabe, dice qué estorba.",
          "2b. anim.use { target: 'puerta', by: 'ana' }: abre (o do: 'close' cierra) una puerta, una ventana, un cajón o un armario, con la mano en el tirador: se le puede dar la puerta entera, con su marco, o el mueble, y abre lo que tenga más a mano. do: 'push' empuja algo pesado por el suelo.",
          "2c. anim.carry { target: 'taza', by: 'ana', on: 'estanteria' }: va hasta la taza si no la alcanza, la coge (con las dos manos si es grande, por el mango si lo tiene; grip lo cambia), la lleva, también a otra planta, y la deja en un hueco libre, o en un punto con `to`. Sin `on` ni `to` se queda con ella, también al sentarse o al saltar; otra anim.carry de la misma cosa la deja después.",
          "3. anim.pose { target, bones: { 'mano.r': { reach: 'puerta' }, cabeza: { lookAt: 'puerta' } }, start, until }: encima de lo que esté haciendo, también andando. reach a un objeto pone la mano como toca (grip: side, top o press, si quieres otra) y a un punto lleva la punta (palm dice hacia dónde mira la palma). Si el brazo no llega, se inclina o se agacha. null suelta. { object: 'ana', bone: 'cabeza', at: 'front' } es tocarse la cara.",
          "4. Los dedos: rig.fingers { target: 'ana' } los busca en la malla de las manos y les pone huesos (una vez). Desde entonces la mano se abre al ir a coger algo, se cierra hasta tocarlo, con el pulgar enfrente, y va suelta al andar. Gestos: anim.pose { bones: { 'mano.r': { hand: 'point' } } } (fist, thumb, victory, open, pinch… o dedo a dedo, { index: 0, middle: 1 }).",
          "5. Lo que no es de andar suena encima solo donde se diga: anim.play { clip: 'saludo', bones: ['brazo.r'] }. anim.gait { kind: 'walk' | 'run' | 'stand' | 'turn', bounce, sway, arms, lean } hace una manera de andar propia: un viejo encorvado, un soldado. A cuatro patas, run trota y, a más velocidad, galopa (un perro, a 5 m/s; un caballo, a 7).",
          "6. Mucha gente: anim.crowd { target: 'ana', count: 30, area: [[-5, -8], [5, 8]], dress: { abrigo: ['#b0402c', '#2f5d8a'] } }: treinta como ella, cada una a lo suyo, sin chocar y ya andando al empezar. Con `to`, todas de un lado a otro. Y si el suelo es nieve o arena, después mesh.tread { target: 'nieve', by: ['ana'] } deja las huellas.",
          "6. Lo que cuelga: anim.swing { target: 'ana', bones: ['coleta'] } hace que la coleta, la cola, las orejas o una antena se queden atrás y vuelvan solas, resbalando por la espalda sin atravesarla. Lo último, cuando ya ande y gesticule; y otra vez si cambias algo.",
          "7. Que pese: anim.inertia { target: 'ana' } rehace todo lo que ya hace con un cuerpo de verdad: al arrancar, el pecho, la cabeza y los brazos se quedan un poco atrás, y al frenar se pasan y se asientan. Es lo que separa a una persona de un muñeco: ponlo siempre, después de animar, y antes de anim.swing. hits: [{ t, bone, push }] encaja golpes sin caerse. anim.ragdoll { target, start, push } lo suelta: se desploma o sale lanzado, y choca con lo que haya.",
          "8. Mirar: look { times: 6, focus: 'ana' } va con el personaje. ask { what: 'motion' } dice si los pies patinan, si una mano no llega, si atraviesa algo.",
        ],
        recipes: [
          { what: "ir a la mesa y coger la taza", do: { op: "anim.carry", target: "taza", by: "ana" } },
          { what: "llevar una caja del suelo a la mesa", do: { op: "anim.carry", target: "caja", by: "ana", on: "mesa" } },
          { what: "sentarse en una silla, y luego levantarse", do: [{ op: "anim.act", target: "ana", do: "sit", on: "silla" }, { op: "anim.act", target: "ana", do: "stand" }] },
          { what: "que no parezca un muñeco: que el cuerpo pese", do: { op: "anim.inertia", target: "ana" } },
          { what: "que le den un empujón y ruede por la escalera", do: { op: "anim.ragdoll", target: "ana", start: 2, push: [0, 2, 0.4], bone: "cabeza" } },
          { what: "saludar a alguien sin dejar de andar", do: { op: "anim.act", target: "ana", do: "wave", at: "luis", start: 1 } },
          { what: "decir que sí con la cabeza", do: { op: "anim.act", target: "ana", do: "nod" } },
          { what: "señalar algo con el dedo, mirándolo", do: { op: "anim.act", target: "ana", do: "point", at: "luis", seconds: 2 } },
          { what: "abrir la puerta y pasar", do: [{ op: "anim.use", target: "puerta", by: "ana" }, { op: "anim.walk", target: "ana", to: [0, -4, 0] }] },
          { what: "llamar a la puerta", do: { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "puerta" } }, start: 2, until: 2.6 } },
          { what: "cruzarse de brazos: cada mano, al costado del otro brazo", do: { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: { object: "ana", bone: "brazo.l", at: "left" } }, "mano.l": { reach: { object: "ana", bone: "brazo.r", at: "right" } } } } },
          { what: "los brazos en jarras", do: { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: { object: "ana", bone: "cadera", at: "right" } }, "mano.l": { reach: { object: "ana", bone: "cadera", at: "left" } } } } },
        ],
        limits: "Si mueves la escalera por la que ya sube alguien, repite su orden de andar: los pies se posan donde estaba. Sin huesos en los dedos, la mano no se cierra: rig.fingers se los pone. Lo que se está moviendo cuando sale no se rodea. anim.act y anim.use son de dos piernas; una falda atada a la cadera no se dobla al sentarse (se avisa).",
      },
      characters: {
        summary: "Personajes: esqueletos, poses, gestos y animaciones. Nadie escribe ángulos de huesos ni pinta pesos: el esqueleto se ajusta a la malla, los pesos los deduce el motor y los huesos se posan con intenciones del mundo.",
        steps: [
          "1. rig.create { name: 'esqueleto', template: 'biped', fit: 'cuerpo', bind: ['cuerpo'] }: bípedo de pie mirando a −Y (también quadruped y chain para colas o tentáculos). Devuelve dónde quedó cada hueso; corrígelos con rig.edit { set, add, remove, symmetrize }.",
          "2. Comprueba: look { bones: 'names' } los dibuja (izquierda .l naranja, derecha .r azul, centro amarillo); ask { what: 'skin', object } dice qué mueve cada hueso y qué pasa al doblar cada articulación 60°.",
          "3. rig.pose { target, bones: { hueso: {...} } }. Se suma a la pose actual; reset: true parte del reposo; from: una pose guardada; pin: ['pie.l', 'pie.r'] deja los pies donde están mientras el cuerpo se mueve. Devuelve dónde queda cada hueso y avisa si un objetivo no se alcanza (y por qué).",
          "4. Animar: anim.create { name, duration, loop }, posar, anim.key { clip, time } (la pose actual; flip: true la pone volteada). ease: flow pasa por la clave sin pararse (por defecto), smooth se para en ella, linear, step. anim.goto { clip, time } la pone en el esqueleto.",
          "4b. Si anda, corre o baila: anim.plant { clip }. Mira qué pie pisa en cada tramo, lo lleva al suelo y lo clava: rueda del talón a la punta sin resbalar ni hundirse, y la rodilla se dobla sola. Devuelve cuánto resbalaba y a cuántos m/s hay que mover el personaje si anda en el sitio. Para una mano en la mesa o agacharse, anim.key { pin: ['mano.l'] }.",
          "5. Mirar: look { anim: { clip, frames: 6 }, view: 'right' }: los fotogramas con la misma cámara, la posición de las puntas (manos, pies, cabeza) el punto más bajo en cada instante y cuánto resbala cada pie al pisar. El visor la reproduce en su panel «Animaciones».",
          "6. Cuándo suena cada una, a qué velocidad y fundida con qué: anim.play { target, clip, start, fade, speed, times }. Sin decir nada, suena la primera desde el segundo 0. Con bones: ['brazo.r'] solo manda en ese brazo: saludar mientras anda. Dos de andar se funden al mismo paso. Con lo demás de la escena: help { topic: 'animation' }.",
          "7. Que vaya a un sitio, se siente, salte, baile, salude, coja una cosa, abra una puerta, mire o señale, sin claves: anim.walk, anim.act, anim.use, anim.carry, anim.pose. help { topic: 'acting' }.",
        ],
        bone: {
          aim: "[x, y, z] dirección del MUNDO hacia la que apunta el hueso (de su cabeza a su punta): [0, -1, 0] al frente, [0, 0, -1] abajo",
          aimAt: "[x, y, z] punto del mundo al que apunta",
          rotate: "[x, y, z] grados alrededor de los ejes del MUNDO (se suma)",
          twist: "grados sobre su propio eje",
          reach: "[x, y, z] punto al que llega la PUNTA del hueso girando `chain` huesos (2 por defecto). Lo normal: la mano con el brazo entero (reach en mano.l) o el tobillo (reach en pierna.l), sin más: codo y rodilla buscan solos una postura natural. `pole`, solo si quieres otra: punto hacia el que se dobla",
          move: "[x, y, z] desplazamiento en el mundo (la cadera: agacharse)",
          scale: "escala del hueso y lo que cuelga de él",
          reset: "true: el hueso vuelve a su reposo antes de lo demás",
        },
        limits: "Bípedos y cuadrúpedos nacen con límites: codos y rodillas solo se doblan hacia su lado, y cuello, hombros y caderas giran lo que giran de verdad. Lo que se pasa se queda en el tope y se avisa con los grados. limits: false en rig.pose los salta; rig.limits los cambia o se los pone a un esqueleto propio o antiguo (template: 'biped'). ask { what: 'rig' } los dice.",
        gestures: "Gestos y músculos: morph.make { target: 'cabeza', morph: 'sonrisa', ops: [{ op: 'sculpt.grab', … }] } esculpe la forma con las órdenes de siempre, sin tocar la malla neutra; lo que haces en un lado hazlo con symmetry: 'x' y sepáralo con morph.edit { split: true } (.l y .r). morph.set { weights: { sonrisa: 0.6, 'guiño.l': 1 } } las mezcla (hasta 2 exagera; en negativo, la contraria). anim.key las guarda con la pose. Una forma puede seguir a un hueso: morph.edit { morph: 'biceps', drive: { bone: 'antebrazo.l', from: 20, to: 110 } }. Esculpe primero la cara entera y haz los gestos al final.",
        rigid: "Un cráneo no se dobla: la cabeza de las plantillas es rígida (rigid: true) y la cara gira entera, sin torcerse con el cuello. En un esqueleto propio o antiguo: rig.edit { set: [{ bone: 'cabeza', rigid: true }] }.",
        order: "Dentro de un rig.pose se procesan los padres antes que los hijos y los reach al final; un aim pedido dentro de una cadena que movió un reach se vuelve a aplicar (la mano sigue apuntando donde se pidió).",
        names: "Los huesos con «.l» y «.r» son parejas: rig.mirror copia un lado al otro y rig.flip voltea la pose entera (la otra mitad de un paso).",
        binding: "rig.bind { target, rig, mode: 'auto' | 'rigid', bone? }: rígido para piezas que no se doblan (espada a la mano). La malla pasa a ser hija del esqueleto. Si cambia su geometría o los huesos, se vuelve a vincular sola (lo dice en warnings). Las texturas van pegadas a la piel: se evalúan en reposo.",
        recipes: [
          { what: "andar: contacto y paso, y la otra mitad volteada", do: [{ op: "rig.pose", target: "esqueleto", reset: true, bones: { "pierna.l": { reach: [0.09, -0.2, 0.1], pole: [0.09, -0.8, 0.5] }, "pierna.r": { reach: [-0.09, 0.18, 0.12], pole: [-0.09, -0.8, 0.5] } } }, { op: "anim.key", target: "esqueleto", clip: "andar", time: 0 }, { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.5, flip: true }] },
          { what: "que los pies no resbalen (con las cuatro claves puestas: contacto, paso y sus volteos)", do: { op: "anim.plant", target: "esqueleto", clip: "andar" } },
          { what: "mano a la cadera", do: { op: "rig.pose", target: "esqueleto", bones: { "mano.l": { reach: [0.17, -0.04, 1] } } } },
          { what: "sentarse: bajar la cadera y poner los tobillos delante", do: { op: "rig.pose", target: "esqueleto", bones: { cadera: { move: [0, 0.1, -0.45] }, "pierna.l": { reach: [0.12, -0.38, 0.09] }, "pierna.r": { reach: [-0.12, -0.38, 0.09] } } } },
          { what: "agacharse sin mover los pies", do: { op: "rig.pose", target: "esqueleto", bones: { cadera: { move: [0, 0.05, -0.3] }, columna: { rotate: [15, 0, 0] } }, pin: ["pie.l", "pie.r"] } },
          { what: "sonreír mientras gira la cabeza", do: [{ op: "morph.make", target: "cabeza", morph: "sonrisa", weight: 0, ops: [{ op: "sculpt.grab", from: [0.027, -0.09, 1.58], to: [0.033, -0.085, 1.59], radius: 0.026, symmetry: "x" }] }, { op: "anim.key", target: "esqueleto", clip: "saludo", time: 0 }, { op: "rig.pose", target: "esqueleto", bones: { cabeza: { rotate: [0, 0, 25] } } }, { op: "morph.set", target: "cabeza", weights: { sonrisa: 1 } }, { op: "anim.key", target: "esqueleto", clip: "saludo", time: 1 }] },
          { what: "mirar a un punto", do: { op: "rig.pose", target: "esqueleto", bones: { cabeza: { aimAt: [1, -2, 1.7] } } } },
        ],
        import: "Un personaje de otro programa: object.import { file: 'modelos/zorro.glb', name: 'zorro' } lo trae con sus huesos, sus pesos, sus gestos y sus animaciones. Si es de dos o cuatro patas, sus huesos toman los nombres de las plantillas (mano.r, cabeza) y le valen las mismas órdenes: anim.walk, anim.carry, anim.pose; con anim.walk { clip: 'Walk' } anda con la suya. Al exportar recuperan el nombre que traían.",
        copy: "Las animaciones de un personaje le valen a otro: anim.copy { target: 'ana', from: 'zorro', clip: 'Walk' }, aunque midan distinto o en reposo estén en otra postura. Trae un modelo animado, copia lo que te guste a tu muñeco y borra el modelo.",
        export: "io { action: 'export', format: 'glb' } (o fbx, o usdz) lleva el esqueleto, los pesos, las formas clave, cada animación suelta y, si algo se mueve en la escena, una llamada «escena» con todo a la vez. Blender las importa como acciones.",
      },
      faces: {
        summary: "Cómo se eligen caras en el parámetro `faces` (espacio local del objeto).",
        forms: [
          '"top" — una región por su nombre; admite comodín: "*.side"',
          '"+z" — caras que miran hacia ese eje (también -z, +x, -x, +y, -y), con 45° de margen',
          "{ facing: [0,0,1], within: 20 } — por dirección y margen en grados",
          "{ box: { min: [x,y,z], max: [x,y,z] } } — centro de la cara dentro de la caja",
          "{ near: [x,y,z] } — la cara más cercana a un punto; con count, las n más cercanas; con radius, las que tengan su centro a esa distancia",
          '{ where: "c.z > 0.5 && n.z > 0.7" } — expresión: c centro, n normal, area, sides, i, region',
          "{ patch: <selección>, angle: 30 } — la superficie seguida: todo lo que se alcanza sin cruzar una arista de más de ese ángulo",
          "{ piece: <selección> } — la pieza suelta entera; { ring: <aristas> } — la tira de cuadros que cruza una arista; { touching: <aristas> } — las caras de esas aristas",
          "{ and: [...] }, { or: [...] }, { not: ... }, { grow: <selección>, steps: 1 }",
          '{ facing: "+z", near: [x,y,z] } — varias claves a la vez: las que las cumplan todas (de las que miran arriba, la más cercana). Una clave que no existe da error',
          "[0, 4, 7] — índices, como último recurso",
        ],
        tip: "Comprueba una selección antes de usarla: ask { what: 'select', object, faces } o look { highlight: { object, faces } }.",
      },
      edges: {
        summary: "Cómo se eligen aristas en el parámetro `edges` (mesh.bevel, mesh.loopcut, mesh.transform, mesh.slide…). Espacio local del objeto.",
        forms: [
          '"sharp" — aristas vivas: más de 30° entre sus dos caras (es el valor por defecto)',
          "{ sharp: 60 } — lo mismo con otro umbral en grados",
          '{ between: ["top", "front"] } — las que separan dos regiones (admiten comodín)',
          '{ boundaryOf: "top" } — el contorno de una selección de caras (cualquier forma de `faces`)',
          '{ of: "top" } — todas las aristas de esas caras, también las interiores',
          "{ near: [x,y,z] } — la más cercana a ese punto; con count, las n más cercanas; con radius, todas las que estén a esa distancia",
          "{ loop: { near: [x,y,z] } } — la línea entera que sigue a una arista (un anillo; si el sitio es un punto donde se cruzan dos, la que da la vuelta; con { near, along: \"z\" }, la que va así); { ring: … } — las que tiene enfrente, de cuadro en cuadro; { chain: …, angle: 40 } — la línea que sigue sin torcer, también entre triángulos",
          "{ path: [[x,y,z], [x,y,z]] } — el camino más corto por la malla entre dos sitios o más (closed: true vuelve al primero)",
          '{ along: "z", within: 10 } — las que van en esa dirección; { box: { min, max } } — las que caen enteras dentro',
          '{ where: "m.z > 0.5 && angle > 80" } — expresión: m punto medio, d dirección (unitaria), length en metros, angle en grados',
          '"all", "boundary" (bordes abiertos), { and: [...] }, { or: [...] }, { not: ... }, { grow: …, steps }, o una lista de selecciones',
          '{ along: "z", near: [x,y,z] } — varias claves a la vez: las que las cumplan todas (la vertical más cercana)',
        ],
        tip: "Comprueba una selección antes de usarla: ask { what: 'select', object, edges } o look { highlight: { object, edges } }.",
      },
      points: {
        summary: "Cómo se eligen puntos en el parámetro `points` (mesh.transform, mesh.slide, mesh.extrude, mesh.merge, mesh.dissolve). Espacio local del objeto.",
        forms: [
          "{ near: [x,y,z] } — el más cercano a un sitio; con count, los n más cercanos; con radius, todos los que estén a esa distancia",
          '{ farthest: "+z" } — los que llegan más lejos en una dirección (la punta, el borde de arriba); con count, los n primeros; con within, los que estén a esos metros del más lejano',
          '{ where: "z > 0.4 && nx > 0.5" } — fórmula: x y z en metros, u v w de 0 a 1 en su caja, nx ny nz hacia dónde mira, edges cuántas aristas le llegan',
          "{ box: { min: [x,y,z], max: [x,y,z] } }",
          '"top", "+z", { of: <caras> } — los puntos de esas caras; { edges: <aristas> } — los de esas aristas',
          '"sharp" (esquinas vivas), "boundary" (bordes abiertos), "all"',
          "{ grow: <selección>, steps: 2 } o { grow: <selección>, distance: 0.05 } — y los de alrededor",
          "{ and: [...] }, { or: [...] }, { not: ... }, varias claves a la vez (los que las cumplan todas), o una lista de selecciones o de números",
        ],
        recipes: [
          { what: "llevar un punto concreto a otro sitio", do: { op: "mesh.transform", target: "pieza", points: { near: [0.5, 0, 0.5] }, to: [0.6, 0, 0.55] } },
          { what: "sacar un bulto suave, igual a los dos lados", do: { op: "mesh.transform", target: "cara", points: { near: [0.04, -0.09, 0.02] }, move: [0, -0.01, 0], soft: 0.03, mirror: "x" } },
          { what: "afilar una punta", do: { op: "mesh.merge", target: "cuerno", points: { farthest: "+z" } } },
          { what: "acercar un anillo a un canto", do: { op: "mesh.slide", target: "vaso", edges: { loop: { near: [0.04, 0, 0.05] } }, toward: "+z", distance: 0.01 } },
        ],
        tip: "Comprueba una selección antes de usarla: ask { what: 'select', object, points } dice dónde está cada uno; look { highlight: { object, points } } los enseña.",
      },
      look: {
        summary: "Devuelve una imagen de la escena. Sin parámetros: hoja con frente, derecha, arriba y perspectiva.",
        params: {
          view: `una vista: ${Object.keys(VIEWS).join(", ")}, o { azimuth, elevation }`,
          camera: "id de una cámara de la escena: el mismo encuadre que tendrá el render, al momento",
          crop: "con camera, [izquierda, arriba, derecha, abajo], de 0 a 1: solo ese trozo, llenando la imagen. Para mirar de cerca cómo encajan dos cosas; el material y la luz, igual pero en render { crop }",
          compare: "true, o la cámara con foto (camera.match): la foto, lo tuyo y las diferencias, con lo que hay que arreglar en números. help { topic: 'reference' }",
          reference: "true, o la cámara con foto: la foto con una cuadrícula de 0 a 1 para señalar puntos, y qué se ha tomado por sujeto. Con crop: [izq, arriba, der, abajo], ese trozo de cerca",
          views: "lista de vistas para una hoja",
          focus: "id, rango ('roca.2..40') o lista de lo que encuadrar; con only: true se ocultan los demás",
          mode: "shaded (materiales), clay (gris), objects (un color por objeto), regions (un color por región, con leyenda), normals, uv (cómo está desplegado un objeto: { mode: 'uv', focus })",
          wire: "true para dibujar las aristas",
          highlight: "{ object, faces } pinta en naranja esas caras; { object, edges } marca esas aristas; { object, points }, esos puntos",
          size: "píxeles por vista (256 a 1024; por defecto 512 en hoja y 768 en vista única)",
          zoom: "1 encuadra justo; 2 acerca",
          labels: "nombres de los objetos: por defecto solo si hay 14 piezas o menos a la vista; true los fuerza, false los quita",
          grid: "false para quitar la rejilla del suelo",
          bones: "true (por defecto) dibuja los huesos encima, izquierda naranja y derecha azul; \"names\" con sus nombres; false sin ellos",
          time: "un segundo de la animación: la escena tal como está entonces. Vale con cualquier otra opción",
          times: "una hoja con varios instantes: cuántos (6, repartidos por toda la escena), cuáles ([0, 0.5, 1]) o un tramo ({ from, to, count }), hasta 16; todos desde la misma `view` o por la misma `camera`; con `focus` en algo que se va de su sitio, la vista va con él. En info, moving: lo que cambia de cada cosa, un valor por instante",
          ghosts: "con times: true, los instantes uno encima de otro, de azul a naranja, en una sola imagen: se ven las posturas y los espacios entre ellas",
          trails: "con ghosts, de qué se dibuja el camino en el aire: 'pelota', 'ana/mano.r' (un hueso) o una lista. En info, cuánto anda y dónde se quiebra",
          curves: "true, o { values?, from?, to?, material? }: las curvas de lo que se anima, una gráfica por valor con sus claves; con `focus`, las de esos objetos (o \"scene\"). info dice de cada una de dónde a dónde va, su máximo y su mínimo y lo más deprisa que cambia",
          anim: "{ clip, rig?, frames? }: hoja de fotogramas de una animación suelta de un esqueleto (6 por defecto, de 2 a 12) desde `view` (persp por defecto), con la misma cámara en todos; info trae dónde están las puntas (manos, pies, cabeza) y el punto más bajo de la malla en cada instante",
        },
        returns: "la imagen y, en info: por cada vista, objects con lo que se ve de más a menos (px = [izquierda, arriba, derecha, abajo] en píxeles; pixels = cuántos se le ven; las copias, juntas, con visible = cuántas asoman), cmPerPixel en las ortográficas y framed (qué trozo del mundo encuadra). unseen: lo que está dentro de la imagen y no se ve porque algo lo tapa. legend: qué es cada color.",
        notes: ["Las vistas frente/derecha/arriba son ortográficas y llevan barra de escala.", "Las caras vistas por detrás salen en magenta: indica un hueco o normales invertidas."],
      },
      ask: {
        summary: "Consultas en números.",
        what: {
          scene: "todos los objetos con tamaño y posición; las copias de algo, juntas en una línea (each: true, de una en una)",
          object: "{ id }: transformación, regiones, materiales, modificadores, salud de la malla y, en `made`, con qué operación y qué medidas se hizo (mesh.remake las cambia)",
          measure: "{ object }: su tamaño y su caja. { a, b }: distancia entre objetos, anclas { object, anchor } o puntos; hueco entre cajas y, entre dos objetos, surface: distancia real entre superficies y sus puntos más cercanos",
          select: "{ object, faces }: qué caras casa una selección; { object, edges }: qué aristas; { object, points }: qué puntos, y dónde está cada uno",
          health: "{ object? }: mallas abiertas, aristas no válidas, caras sin área, dobladas o pegadas unas encima de otras, normales invertidas y si la malla se atraviesa (dónde y cuánto); las copias, juntas",
          contacts: "{ object?, tolerance? }: medido en las superficies. pairs: «tocan» (a menos de tolerance, 2 mm) o «se atraviesan» (volumeCm3 y zone); floating + nearest (qué tiene más cerca y a cuánto); floatingTogether (grupos que se tocan entre sí y no se apoyan en nada); belowGround (lo que asoma bajo el suelo)",
          materials: "lista corta de materiales; con { id }, uno entero con sus capas",
          texture: "{ object }: color y rugosidad medios por ranura y cuánta superficie cubre cada capa",
          lights: "luces (con su nivel), cámaras, entorno y ajustes de la imagen",
          rig: "{ id?, bones? }: huesos con su cabeza, punta y dirección actuales en el mundo y cuánto gira cada uno respecto al reposo; poses guardadas, animaciones y mallas vinculadas",
          skin: "{ object, bones? }: calidad del vínculo: qué vértices mueve cada hueso y a qué distancia, huesos que no mueven nada, y qué pasa al doblar cada articulación 60° (cuánto se estira o aplasta la malla y si se pliega)",
          reference: "{ id?, at?, rows? }: la foto de una cámara (camera.match): cuánto mide el sujeto, sus colores, dónde cae cada punto `at` de la imagen en la escena y qué ancho tiene a `rows` alturas. No hace falta modelo",
          compare: "{ id? }: lo mismo que look { compare }, sin la imagen: nota, qué sobra, qué falta y las operaciones que lo arreglan",
          critique: "{ id? }: qué delata a la imagen de una cámara como hecha por ordenador, de más a menos sitio en ella: cantos vivos, materiales lisos, colores imposibles, copias calcadas, fotos repetidas, cosas que flotan o cortadas por poco, luz de frente, sombras a cuchillo, lo retratado que se confunde con el fondo, una imagen sin claros ni oscuros y colores que se pelean. Cada apunte trae lo que ocupa (% de la imagen), por qué y, si se puede, la operación que lo arregla (`do`). Antes de gastar un render bueno",
          pixel: "{ at: [x, y], id?, width?, aspect? }: qué se ve en ese punto de la imagen de una cámara: objeto, región, material, si es la cara de dentro, a qué distancia y, en `behind`, lo que tiene detrás. Para saber de quién es una mancha oscura o qué capa asoma, sin gastar un render. De 0 a 1, o en píxeles con `width`; hasta 60 puntos de una vez. Si la imagen se hizo con otra proporción que la de la escena, di `aspect`",
          seen: "{ id?, aspect? }: qué objetos salen por una cámara (y cuánto ocupan los que más), cuáles quedan tapados y cuáles fuera del encuadre. Lo de detrás de un cristal cuenta como visto",
          component: "{ id }: un componente: su guion, lo que vale cada parámetro, sus copias, lo que sigue y lo que se le ha cambiado a mano",
          curve: "{ object, at? | count? }: lo que mide una curva, a qué longitud queda cada uno de sus puntos y, a tantos metros de su principio, el sitio, la dirección y los giros que ponen un objeto mirando hacia ahí",
          animatable: "{ id | material } (id: \"scene\", la escena): todo lo que se le puede animar, con el nombre con el que se pide en anim.tween { set } y lo que vale ahora",
          curves: "{ id?, material?, values?, from?, to?, count? }: cómo va cada valor animado: de dónde a dónde, su máximo y su mínimo, lo más deprisa que cambia y lo que vale en unos cuantos instantes",
          motion: "{ id?, from?, to?, camera? }: lo que está animado: qué hace cada cosa y cuándo, cuánto recorre, lo más rápido que va, cuándo se sale de la imagen, y en problems lo que va mal: saltos, choques, cosas bajo el suelo o que acaban en el aire, bucles que no cierran, lo que depende de algo borrado",
          history: "{ last? }: últimas entradas del historial",
        },
        time: "Con `time`, la pregunta es sobre la escena en ese segundo de la animación: vale en scene, object, measure, contacts, materials, lights, rig, critique, pixel y seen",
      },
      history: { summary: "Deshacer y puntos de control.", actions: { undo: "{ steps? }", redo: "{ steps? }", goto: "{ seq }", checkpoint: "{ name }", restore: "{ name }", list: "{ last? }" } },
      io: {
        summary: "Archivos.",
        actions: {
          save: "{ file? } guarda el proyecto (.kulture.json). Sin `file`, en el suyo. Si ya había uno, el de antes se queda como versión anterior",
          open: "{ file, version?, force? } abre un proyecto; con version: 1, tal como estaba antes de la última vez que se guardó (2, dos veces antes…; también una fecha)",
          versions: "{ file? } las versiones anteriores de un proyecto, con su fecha",
          recover: "{ id?, step?, steps?, drop? } lo que se quedó sin guardar en una sesión que se cerró de golpe. Con el servidor en marcha cada paso queda apuntado en el disco al cuarto de segundo, sin pedirlo: al volver, la primera respuesta lo dice en `unsaved`. Sin nada, lo abre (o dice cuáles hay); step: -2, dos pasos antes; steps: true, sus pasos; drop, deja de ofrecerlo. Recuperar un paso no quita los de después: lo recuperado o descartado se abre aún por su id durante catorce días. En un guion sin servidor, k.keepDiary() hace lo mismo",
          new: "{ name?, force? } documento vacío",
          export: "{ format: glb | gltf | fbx | usdz | obj | stl | 3mf | ply | bvh | svg | vdb (humo, fuego y nubes), file?, objects?, textureSize?, textures?, uv?, lights?, fps?, compress?, variants? }: sin terminación, al nombre se le pone la del formato, y `replaced` dice si ya había uno. El glb lleva cada objeto con su eje y colgado de lo mismo que aquí, las copias con una sola malla, las texturas horneadas (UV, imágenes y tangentes), los esqueletos con sus pesos y animaciones (también sin malla, en glb y fbx: un movimiento suelto), las cámaras y una animación «escena» con todo lo que se mueve; textureSize (256 a 4096, por defecto 1024) es la imagen de la pieza más grande; por piezas, { 'casa*': 2048, mesa: 4096, resto: 1024 }; con uv: true, también lo que no lleva texturas lleva su UV, que es la de la luz guardada con render { bake }; textures: false las omite; lights: true añade las luces (casi todo lo que abre un GLB trae las suyas); fps (30) es cuántas veces por segundo se mira lo que se mueve; compress: true comprime mallas y animaciones con meshopt (una tercera parte; lo abren las webs, los juegos y Blender 5.2), y compress: 'draco', solo las mallas, a la mitad de eso (tarda más, y lo abre casi todo). gltf es lo mismo con el .bin y las imágenes al lado. variants: { nogal: { silla: 'madera-oscura' }, … } mete en el mismo glb otros acabados entre los que se puede elegir al abrirlo (por objeto, grupo o material). obj, stl y ply salen con la pose de ahora; el obj, con su .mtl y las imágenes horneadas al lado; el ply, con el color de cada vértice y, con attributes: true, además sus normales, UV y marcas. fbx y usdz llevan lo mismo que el glb (fbx, para Unity, Unreal, Maya y 3ds Max: con las caras enteras, sus cantos suaves y vivos, y el metal, la rugosidad y el vidrio como material físico; usdz, para ver en realidad aumentada en un iPhone). 3mf, para imprimir en 3D con sus colores. bvh: el movimiento de un esqueleto, en centímetros (objects: cuál; clip: qué animación, o todas, una por archivo; clip: 'escena', lo que hace en ella, con lo que anda). svg: lo que se ve desde un lado (view: top, front…), en milímetros, para cortar o para un plano.",
          library: "{ query, kind?: 'texture' | 'hdri' | 'model', limit? }: busca en la biblioteca de Poly Haven (fotos de materiales, cielos y modelos, licencia CC0) y devuelve una hoja de miniaturas con el id y la medida real de cada cosa. Mejor en inglés: 'oak floor', 'red brick', 'rough plaster', 'velvet', 'overcast sky'",
          fetch: "{ id, resolution?: '1k' | '2k' | '4k' }: la descarga en proyectos/biblioteca/ (una vez; 2k por defecto). Después: material.create { photo: id }, scene.environment { image: id } u object.import { file: id }",
        },
        note: "Solo library y fetch usan la red. Todos los archivos van dentro de la carpeta proyectos/ de Kulture (las rutas son relativas a ella). Si el documento tiene cambios sin guardar, open y new se niegan; con force: true guardan antes una copia en proyectos/autoguardado/.",
      },
    }
    const word = topic.trim().toLowerCase(), guide = guides[SAME.find(([names]) => names.test(word))?.[1] ?? word]
    if (guide) return guide as Record<string, unknown>
    const family = FAMILY_ALIAS.find(([names]) => names.test(word))?.[1] ?? word
    try {
      return { ...FAMILY[family], ...(family === "component" ? { kinds: catalogue() } : {}), ...opsHelp(FAMILY[family] ? family : topic) }
    } catch (e) {
      const plural = guides[`${topic.trim().toLowerCase()}s`]
      if (plural) return plural as Record<string, unknown>
      if (e instanceof KultureError) e.details.hint = `Temas: ${Object.keys(guides).join(", ")}. ${e.details.hint ?? ""}`
      throw e
    }
  }

  /** Lo último que ha probado cada agente, para que pueda quedarse con una sin volver a escribirla. */
  trials = new Map<string, Trial>()

  /** do { variants }: varias versiones de lo mismo, vistas juntas y con sus números. No toca el documento (salvo con `keep`). */
  private tryThem(req: Record<string, any>, name: string, live: Live): Plan {
    if (req.dryRun) throw new KultureError("bad_params", "Con `variants` sobra `dryRun`: probar variantes no toca nada.", { path: "dryRun" })
    const list = readVariants(req), { state } = this.doc, photos = [...state.objects.values()].filter((o) => o.camera?.photo)
    const questions: Record<string, unknown>[] = req.ask === undefined ? (photos.length === 1 ? [{ what: "compare" }] : []) : Array.isArray(req.ask) ? req.ask : [req.ask]
    if (questions.length > 3 || !questions.every((q) => q && typeof q === "object" && typeof q.what === "string")) throw new KultureError("bad_params", "`ask` es una pregunta de la acción ask (o hasta tres), que se hace en cada variante.", { path: "ask", example: { ask: { what: "compare" } } })
    // Con la cámara puesta para otra cosa manda ella y no el modelo: cada variante se compara desde donde mejor encaja
    const against = questions.find((q) => q.what === "compare"), camera = against && (against.id ?? against.camera ?? (photos.length === 1 ? photos[0].id : photos.find((o) => o.id === state.scene.camera)?.id))
    if (camera !== undefined) for (const v of list) if (!v.ops.some((op) => op?.op === "camera.match")) v.ops.push({ op: "camera.match", id: camera })
    const tried = tryVariants(this.doc, list, questions, name, this.claims.guard(this.doc, name)), best = bestOf(tried), done = tried.filter((t) => t.state)
    const trial: Trial = { doc: this.doc.uid, list, best: best?.variant.name }
    const answer: Record<string, any> = {
      ok: done.length > 0,
      variants: tried.map((t) => ({ name: t.variant.name, ...t.answer })),
      ...(best ? { best: best.variant.name } : {}),
    }
    if (!done.length) return { trial, answer: { ...answer, error: { code: "no_effect", message: "Ninguna variante se ha podido hacer.", hint: "El motivo de cada una está en `variants`." } } }
    const keep = req.keep === undefined ? null : this.keepOne(req.keep, trial, name, live, req.label), { look, ...sheet } = req.look === false ? {} as Partial<ReturnType<Kulture["sheetOf"]>> : this.sheetOf(done, req.look)
    return {
      trial,
      answer: { ...answer, ...(keep ? { kept: keep.answer } : { note: `La escena no ha cambiado. do { keep: ${JSON.stringify(best?.variant.name ?? done[0].variant.name)} } se queda con una.` }), ...(look ? { look } : {}) },
      ...(keep ? { into: "kept", ...(keep.change ? { change: keep.change } : {}) } : {}),
      ...(look ? { sheet: sheet as Plan["sheet"] } : {}),
    }
  }
  /** Las variantes en una hoja, todas con el mismo encuadre: el de lo que cambia, o el que se pida. */
  private sheetOf(tried: Tried[], look: unknown): { png: Buffer; what: string; look: Record<string, unknown> } {
    const o = (look && typeof look === "object" ? look : {}) as Record<string, any>, known = ["view", "camera", "focus", "only", "size", "mode", "zoom"]
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "look.${k}" con variants.`, { path: `look.${k}`, hint: `Con variantes, look admite ${known.join(", ")}.${suggest(k, known)}` })
    const { state } = this.doc, asked = o.focus === undefined ? null : [o.focus].flat().map(String)
    const photo = o.view === undefined && o.camera === undefined ? [...state.objects.values()].filter((x) => x.camera?.photo) : [], camera = o.camera !== undefined ? String(o.camera) : photo.length === 1 ? photo[0].id : null
    let box = emptyBox()
    for (const t of tried) for (const x of t.state!.objects.values()) if ((x.kind === "mesh" || (asked && x.kind === "particles")) && isShown(t.state!, x) && (asked ? asked.some((f) => x.id === f || isUnder(t.state!, x, f)) : t.changed.includes(x.id))) box = boxUnion(box, worldBox(t.state!, x))
    const frames = tried.map((t) => {
      const eye = camera === null ? null : t.state!.objects.get(idOf(t.state!.objects, camera))
      if (camera !== null && eye?.kind !== "camera") throw new KultureError("not_found", `No existe la cámara "${camera}".`, { path: "look.camera" })
      const aspect = eye ? aspectOf(t.state!, eye) : 1
      return { state: t.state!, title: t.variant.name + (t.score !== undefined && t.score >= 0 ? ` · ${t.score}` : ""), ...(eye ? { through: { name: eye.id, eye: eyeOf(t.state!, eye, aspect), aspect } } : {}) }
    })
    const size = Math.round(Math.min(768, Math.max(128, Number(o.size) || (tried.length <= 4 ? 448 : 352))))
    const { canvas } = renderLater().renderFrames(frames, o.view ?? "persp", { size, mode: (o.mode ?? "shaded") as LookMode, wire: false, grid: true, labels: false, zoom: Number(o.zoom) || 1, ...(asked && o.only ? { focus: asked, only: true } : {}), ...(boxValid(box) ? { box } : {}) }, tried.length <= 3 ? tried.length : tried.length === 4 ? 2 : tried.length <= 9 ? 3 : 4)
    return { png: canvas.toPNG(), what: `${tried.length} variantes`, look: { sheet: tried.map((t) => t.variant.name), order: "de izquierda a derecha y de arriba abajo, todas con el mismo encuadre" } }
  }
  /** Aplica una de las variantes que se probaron: se vuelve a hacer sobre la escena de ahora, en un solo paso del historial. */
  private keepOne(which: unknown, last: Trial | undefined, name: string, live: Live, label?: string, dryRun = false): Plan {
    const names = last?.list.map((v) => v.name) ?? []
    if (!last || last.doc !== this.doc.uid) throw new KultureError("not_found", "No has probado ninguna variante en este documento.", { path: "keep", hint: "Pruébalas con do { variants: [...] }.", example: { script: "…", variants: [{ name: "A", args: { r: 0.02 } }, { name: "B", args: { r: 0.03 } }] } })
    const wanted = which === "best" || which === true ? last.best : String(which), v = last.list.find((x) => x.name === wanted)
    if (!v) throw new KultureError("not_found", wanted === undefined ? "No hay con qué decir cuál es la mejor." : `Ninguna variante se llama "${wanted}".`, { path: "keep", hint: wanted === undefined ? `Di cuál (${names.join(", ")}), o pregunta al probarlas algo que dé una nota: ask: { what: "compare" } o { what: "critique" }.` : `Probaste: ${names.join(", ")}.${suggest(wanted, names)}` })
    const { answer, change } = this.tryOut(name, { label: label ?? `Variante «${v.name}»`, dryRun }, live, variantBody(this.doc, v))
    return { answer: { variant: v.name, ...answer }, into: "answer", ...(change ? { change } : {}) }
  }

  do(req: DoRequest): Record<string, any> {
    const agent = this.agent(req.agent ?? "ia"), result = this.carryOut(this.plan(req, agent.name, (e, state) => (this.working(agent, e), this.emit({ ...e, color: agent.color }, state))), agent)
    tidySoon()
    if (!wantsPicture(req, result)) return result
    // La imagen en la misma respuesta: es lo que se pide casi siempre a continuación
    try {
      const { png, info } = this.look({ agent: agent.name, ...pictureOf(req) })
      return { ...result, png, look: info }
    } catch (e) {
      if (!(e instanceof KultureError)) throw e
      return { ...result, look: { error: e.toJSON() } }
    }
  }
  /** `do` sin tocar el documento: qué contestar, cómo queda todo y qué hoja enseñar. De guardarlo se encarga `carryOut`. */
  plan(req: DoRequest, name: string, live: Live): Plan {
    const known = ["agent", "ops", "script", "library", "args", "dryRun", "label", "look", "variants", "ask", "keep"], extra = Object.keys(req).find((k) => !known.includes(k))
    if (extra) throw new KultureError("bad_params", `Parámetro desconocido "${extra}" en do.`, { path: extra, hint: `Parámetros: ${known.slice(1).join(", ")}.${suggest(extra, known)}` })
    if (req.ops && req.script !== undefined && req.variants === undefined) throw new KultureError("bad_params", "Usa `ops` o `script`, no los dos.")
    if (req.variants !== undefined) return this.tryThem(req, name, live)
    if (req.ask !== undefined) throw new KultureError("bad_params", "`ask` en do se hace a cada una de las `variants`. Suelta, es la acción ask.", { path: "ask" })
    if (req.keep !== undefined && (req.ops || req.script !== undefined)) throw new KultureError("bad_params", "`keep` aplica una variante que ya probaste: va solo, o con `variants`.", { path: "keep" })
    if (req.keep !== undefined) return this.keepOne(req.keep, this.trials.get(name), name, live, req.label, !!req.dryRun)
    if (req.library !== undefined && req.ops) throw new KultureError("bad_params", "`library` es para los guiones: va con `script`, o sola.", { path: "library" })
    const body = req.script !== undefined || req.library !== undefined ? host().scriptBody(this.doc, req.script, { args: req.args, library: req.library }) : undefined
    return { ...this.tryOut(name, req.script === undefined && body ? { label: "Biblioteca", ...req } : req, live, body), into: "answer" }
  }
  /** Hace un lote o un guion sobre el documento de ahora, sin guardarlo. */
  private tryOut(name: string, req: BatchRequest, live: Live, body?: Parameters<typeof attempt>[3]): { answer: Record<string, any>; change?: Change } {
    return attempt(this.doc.state, { ...req, agent: name, guard: this.claims.guard(this.doc, name) }, live, body)
  }
  /** Apunta en qué está un agente. */
  working(agent: Agent, e: KEvent): void {
    if (e.type !== "op") return
    agent.current = e.label as string
    agent.focus = (e.focus as Vec3 | null) ?? agent.focus
    agent.ops++
  }
  /** Guarda lo que `plan` dejó hecho y lo cuenta en el visor. */
  carryOut({ answer, change, into, trial, sheet }: Plan, agent: Agent): Record<string, any> {
    agent.current = null
    if (trial) this.trials.set(agent.name, trial)
    const batch = into === "kept" ? answer.kept : answer
    if (into && !batch.ok) this.emit({ type: "error", agent: agent.name, color: agent.color, message: batch.error.message, op: batch.error.op })
    if (change) {
      batch.seq = settle(this.doc, change, (e, state) => this.emit({ ...e, color: agent.color }, state))
      const both = this.agents.size > 1 && crossed(this.doc, agent.name)
      if (both) batch.warnings = [...(batch.warnings ?? []), both]
    }
    if (sheet) answer.png = this.shown(sheet.png, {}, agent, sheet.what).png
    return answer
  }

  ask(q: Record<string, unknown>) {
    if (q?.agent) this.agent(String(q.agent))
    return this.withClaims(q, this.answer(q))
  }
  /** Lo que se contesta mirando solo el documento. */
  answer(q: Record<string, unknown>): Record<string, unknown> {
    const { agent: _a, ...rest } = q ?? {}
    return askLater().ask(this.doc, rest, (camera) => this.compared(this.doc.state, camera).info)
  }
  /** Al preguntar por la escena se dice también qué está reservado. */
  withClaims(q: Record<string, unknown>, answer: Record<string, unknown>): Record<string, unknown> {
    const reserved = q?.what === "scene" ? this.claims.others(this.doc) : []
    return reserved.length ? { ...answer, reserved } : answer
  }

  /** Cómo quedó cada cámara con foto la última vez que se comparó, para decir si se va a mejor. */
  marks = new Map<string, Mark>()
  private compared(state: State, camera: Obj, shot: Shot | null = null): Comparison {
    const key = `${this.doc.uid}|${camera.id}`, photo = gid(camera.camera!.photo!), now = gid(state), known = this.marks.get(key), last = known?.photo === photo ? known : undefined
    // Mirar dos veces lo mismo no es avanzar
    const before = last?.state === now ? last.before : last?.score, c = reportLater().compareTo(state, camera, { shot, before })
    this.marks.delete(key)
    this.marks.set(key, { photo, state: now, score: c.score, before, stamp: nextRev() })
    if (this.marks.size > 16) this.marks.delete(this.marks.keys().next().value!)
    return c
  }

  /** look { compare }: la foto, lo tuyo y las diferencias. Sin modelo todavía, la foto y qué se ha entendido que es el sujeto. */
  private lookCompare(req: Record<string, any>): Picture {
    for (const k of Object.keys(req)) if (!["agent", "compare", "camera", "size"].includes(k)) throw new KultureError("bad_params", `\`compare\` y \`${k}\` no van juntos: se mira desde donde se hizo la foto y se recorta al sujeto.`, { path: k, hint: "Con compare solo va size (el tamaño de cada lámina). Qué se compara se dice en camera.match { id, target }.", example: { compare: req.compare } })
    const { state } = this.doc, camera = reportLater().photoCamera(state, req.compare === true ? req.camera : typeof req.compare === "string" ? idOf(state.objects, req.compare) : req.compare, "compare"), size = Math.round(Math.min(1024, Math.max(160, Number(req.size) || 512)))
    let png: Buffer, info: Record<string, unknown>
    if (!reportLater().targetsOf(state, camera).length) {
      png = referenceSheet(referenceOf(camera.camera!.photo!), size).toPNG()
      info = { sheet: CUT_SHEET, ...askReference(state, camera, {}), note: "Todavía no hay modelo que comparar. Mide en la foto con ask { what: \"reference\", at: [[x, y], …] } y empieza por los volúmenes grandes." }
    } else {
      const c = this.compared(state, camera)
      png = compareSheet(state, c, { size }).toPNG()
      info = { sheet: ["la foto", "lo tuyo, desde la misma cámara", "las diferencias"], ...c.info }
    }
    return { png, info, what: `comparado con la foto de «${camera.id}»` }
  }
  /** look { reference }: la foto y qué se ha entendido que es el sujeto, con una cuadrícula para señalar en ella; entera o un trozo de cerca. */
  private lookReference(req: Record<string, any>): Picture {
    for (const k of Object.keys(req)) if (!["agent", "reference", "camera", "crop", "size"].includes(k)) throw new KultureError("bad_params", `\`reference\` y \`${k}\` no van juntos: enseña la foto, no el modelo.`, { path: k, hint: "Con reference van crop (un trozo de la foto, de cerca) y size.", example: { reference: req.reference, crop: [0.4, 0.1, 0.7, 0.4] } })
    const { state } = this.doc, camera = reportLater().photoCamera(state, req.reference === true ? req.camera : typeof req.reference === "string" ? idOf(state.objects, req.reference) : req.reference, "reference"), photo = camera.camera!.photo!, size = Math.round(Math.min(1024, Math.max(160, Number(req.size) || 640)))
    const crop = req.crop === undefined ? undefined : boxIn(req.crop, photo.pixels, "crop", { reference: camera.id, crop: [0.4, 0.1, 0.7, 0.4] })
    return { png: referenceSheet(referenceOf(photo), size, crop).toPNG(), info: { sheet: CUT_SHEET, ...askReference(state, camera, {}), ...(crop ? { crop } : {}) }, what: `mirando la foto de «${camera.id}»` }
  }
  /** Enseña en el visor lo que ha mirado un agente. */
  shown(png: Buffer, info: Record<string, unknown>, agent: { name: string; color: string }, what: string, doc = this.doc.uid) {
    this.lastLook = { agent: agent.name, png, id: ++this.eventId, doc }
    this.emit({ type: "look", agent: agent.name, color: agent.color, look: this.lastLook.id, what })
    return { png, info }
  }

  look(req: Record<string, any> = {}) {
    const agent = this.agent(req.agent ?? "ia"), { png, info, what } = this.picture(req)
    return this.shown(png, info, agent, what)
  }
  /** Cómo está desplegado un objeto: sus UV sobre el cuadrado de la imagen. */
  private pictureUV(req: Record<string, any>): Picture {
    const extra = Object.keys(req).find((k) => !["agent", "mode", "focus", "only", "size"].includes(k)), ids = this.asked(typeof req.only === "string" || Array.isArray(req.only) ? req.only : req.focus)
    if (extra) throw new KultureError("bad_params", `Con mode: "uv" solo valen \`focus\` y \`size\`: sobra \`${extra}\`.`, { path: extra })
    if (ids?.length !== 1) throw new KultureError("bad_params", "Di de qué objeto se miran las UV: uno.", { path: "focus", example: { mode: "uv", focus: "caja" } })
    const o = getObject(this.doc.state, ids[0]), size = Math.round(Math.min(1024, Math.max(128, Number(req.size) || 640)))
    if (!o.mesh || !o.uv) throw new KultureError("no_effect", `"${o.id}" no tiene UV.`, { path: "focus", hint: "uv.unwrap { target } lo despliega; uv.project lo proyecta desde un lado.", example: { op: "uv.unwrap", target: o.id } })
    const uv = uvOf({ ...o, modifiers: [], morphs: undefined, skin: undefined })!, box = [Infinity, Infinity, -Infinity, -Infinity]
    for (let c = 0; c < uv.length; c += 2) (box[0] = Math.min(box[0], uv[c])), (box[1] = Math.min(box[1], uv[c + 1])), (box[2] = Math.max(box[2], uv[c])), (box[3] = Math.max(box[3], uv[c + 1]))
    return { png: drawUV(o.mesh, uv, size, islandsOf(o.mesh, uv)), info: { uv: o.id, box: box.map(r3), note: "El cuadrado es la imagen entera, de 0 a 1, con la v hacia arriba. Cada trozo, un color; en rojo, lo que está del revés." }, what: `las UV de «${o.id}»` }
  }
  /** Lo que se vería, sin contárselo a nadie. */
  picture(req: Record<string, any>): Picture {
    if (typeof req.time === "string") req = { ...req, time: momentOf(this.doc.state.scene.marks, req.time, "time") }
    if (req.mode === "uv") return this.pictureUV(req)
    const modes: LookMode[] = ["shaded", "clay", "objects", "regions", "normals"]
    const mode = (req.mode ?? "shaded") as LookMode
    if (!modes.includes(mode)) throw new KultureError("bad_params", `Modo desconocido: "${req.mode}".`, { path: "mode", hint: `Modos: ${modes.join(", ")}, uv.${suggest(String(req.mode), modes)}` })
    const known = ["agent", "view", "views", "camera", "compare", "reference", "crop", "focus", "only", "size", "mode", "wire", "grid", "labels", "ortho", "zoom", "highlight", "bones", "anim", "time", "times", "ghosts", "trails", "titles", "curves", "sound"]
    for (const k of Object.keys(req)) if (!known.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "${k}" en look.`, { path: k, hint: k === "video" ? "El vídeo lo hace render { video: true } (quality: 'preview' para ensayar). Aquí, times: 6 enseña seis instantes en una hoja." : `Parámetros: ${known.slice(1).join(", ")}.${suggest(k, known)}` })
    if (req.curves !== undefined && req.curves !== false) return this.lookCurves(req)
    if (req.sound !== undefined && req.sound !== false) return this.lookSound(req)
    if (req.compare !== undefined && req.compare !== false) return this.lookCompare(req)
    if (req.reference !== undefined && req.reference !== false) return this.lookReference(req)
    if (req.crop !== undefined && (req.camera === undefined || req.titles)) throw new KultureError("bad_params", req.titles ? "Los rótulos son de la imagen entera: `crop` y `titles` no van juntos." : "`crop` es un trozo de lo que ve una cámara: di cuál. Sin cámara, acércate con focus y zoom.", { path: "crop", hint: "Para un trozo de la foto de referencia, look { reference }: { reference: true, crop: [0.4, 0.1, 0.7, 0.4] }.", example: { camera: this.doc.state.scene.camera ?? "camara", crop: [0.4, 0.1, 0.7, 0.4] } })
    if (req.camera !== undefined) for (const k of ["view", "views", "ortho", "zoom", "anim"]) if (req[k] !== undefined) throw new KultureError("bad_params", `\`camera\` y \`${k}\` no van juntos: la cámara ya dice desde dónde se mira.`, { path: k, hint: "Para acercarte sin mover la cámara, usa view: { azimuth, elevation } con focus y zoom.", example: { camera: req.camera } })
    if (req.times !== undefined) for (const k of ["time", "views", "anim"]) if (req[k] !== undefined) throw new KultureError("bad_params", `\`times\` y \`${k}\` no van juntos.`, { path: k, hint: "`times` hace una hoja con varios instantes de la escena, todos desde la misma vista (view) o por la misma cámara (camera).", example: { times: 6, view: "persp" } })
    if (req.time !== undefined && req.anim !== undefined) throw new KultureError("bad_params", "`time` y `anim` no van juntos: `anim` mira una animación suelta de un esqueleto, y `time`, la escena entera en un segundo.", { path: "time", example: { time: 1.5 } })
    const whole = req.time === undefined ? atRest(this.doc.state) : stateAtTime(this.doc.state, motionLater().timeOf(this.doc.state, req.time)), times = req.times === undefined ? null : motionLater().timesOf(this.doc.state, req.times)
    const eye = req.camera === undefined ? null : this.cameraNamed(req.camera)
    // Por una cámara, lo que saldrá en su imagen
    const { state: now, unseen } = eye ? onCamera(whole) : { state: whole, unseen: [] }
    const single = !times && (eye !== null || (req.view !== undefined && !req.views && req.anim === undefined))
    const size = Math.round(Math.min(1024, Math.max(128, Number(req.size) || (single ? 768 : req.anim !== undefined || times ? 384 : 512))))
    if (req.bones !== undefined && req.bones !== true && req.bones !== false && req.bones !== "names")
      throw new KultureError("bad_params", '`bones` es true (dibuja los huesos), "names" (con sus nombres) o false.', { path: "bones", example: { bones: "names" } })
    // `only` con nombres: solo eso, sin tener que repetirlo en `focus`
    const focus = this.asked(typeof req.only === "string" || Array.isArray(req.only) ? req.only : req.focus)
    if (req.titles && !eye) throw new KultureError("bad_params", "Los rótulos se ven por una cámara: look { camera, time, titles: true }.", { path: "titles", hint: "Para verlos todos seguidos, render { video: true, quality: \"sketch\" }." })
    const base: Omit<LookOptions, "view"> = {
      focus,
      only: !!req.only,
      size,
      mode,
      wire: !!req.wire,
      grid: req.grid !== false,
      labels: typeof req.labels === "boolean" ? req.labels : "auto",
      ortho: typeof req.ortho === "boolean" ? req.ortho : undefined,
      zoom: Math.min(20, Math.max(0.1, Number(req.zoom) || 1)),
      highlight: req.highlight,
      bones: req.bones ?? true,
      ...(eye ? { through: this.through(now, eye.id) } : {}),
    }
    if (req.crop !== undefined && base.through) {
      const { through } = base, crop = boxIn(req.crop, [size * Math.min(1, through.aspect), size / Math.max(1, through.aspect)], "crop", { camera: eye!.id, crop: [0.4, 0.1, 0.7, 0.4] })
      base.through = { ...through, crop, aspect: (through.aspect * (crop[2] - crop[0])) / (crop[3] - crop[1]) }
    }
    if (base.highlight) {
      if (typeof base.highlight.object !== "string" || (base.highlight.faces === undefined && base.highlight.edges === undefined && base.highlight.points === undefined))
        throw new KultureError("bad_params", "`highlight` necesita { object, faces }, { object, edges } o { object, points }.", { path: "highlight", example: { highlight: { object: "caja", edges: "sharp" } } })
      const o = this.doc.state.objects.get(base.highlight.object)
      if (o?.modifiers.length)
        throw new KultureError("unsupported", `No se puede resaltar caras ni aristas de "${o.id}" mientras tenga modificadores.`, { hint: "Usa ask { what: 'select' } para comprobar la selección en números." })
    }
    let png: Buffer, info: Record<string, unknown>
    if (req.anim !== undefined) {
      const r = this.lookAnim(req.anim, req.view ?? "persp", base)
      png = r.png
      info = r.info
    } else if (times) {
      const r = req.ghosts ? this.lookGhosts(times, req.view ?? "persp", base, req.trails, eye?.id) : this.lookTimes(times, req.view ?? "persp", base, eye?.id)
      png = r.png
      info = r.info
    } else if (single) {
      const r = renderLater().renderView(now, { ...base, view: req.view ?? "persp" })
      if (req.titles) titlesLater().titlesOf(now, r.canvas.w, r.canvas.h)?.draw(r.canvas.px, 3, req.time === undefined ? 0 : motionLater().timeOf(this.doc.state, req.time))
      png = r.canvas.toPNG()
      info = r.info
    } else {
      const views = Array.isArray(req.views) && req.views.length ? req.views.slice(0, 9) : ["front", "right", "top", "persp"]
      const r = renderLater().renderSheet(now, views, base)
      png = r.canvas.toPNG()
      info = { sheet: views, ...r.info }
    }
    if (unseen.length) info = { ...info, hiddenFromCamera: unseen }
    if (req.time !== undefined) info = { time: req.time, sceneLength: r3(timeLength(this.doc.state)), ...motionLater().timeTable(this.doc.state, [now]), ...info }
    if (times) return { png, info, what: `${times.length} instantes, de ${r3(times[0])} a ${r3(times[times.length - 1])} s` }
    return { png, info, what: req.anim !== undefined ? `fotogramas de «${(req.anim as { clip?: string }).clip}»` : eye ? `por la cámara «${eye.id}»` : single ? req.view : "hoja de vistas" }
  }

  /** Las curvas de lo que se anima: cómo va cada valor, dibujado y en números. */
  private lookCurves(req: Record<string, any>): Picture {
    const q = req.curves === true ? {} : req.curves, example = { curves: { values: ["position"], from: 0, to: 2 }, focus: "pelota" }, known = ["values", "from", "to", "material"]
    if (!q || typeof q !== "object" || Array.isArray(q)) throw new KultureError("bad_params", "`curves` es true (todo lo que cambia) o { values, from, to, material }.", { path: "curves", received: req.curves, example })
    for (const k of Object.keys(q)) if (!known.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "curves.${k}".`, { path: `curves.${k}`, hint: `Lleva ${known.join(", ")}; de qué objetos, con focus.${suggest(k, known)}`, example })
    const state = this.doc.state, [from, to] = spanFor(state, q.from, q.to), N = 480, times = Array.from({ length: N + 1 }, (_, i) => from + ((to - from) * i) / N), named = (v: unknown): string[] | undefined => (v === undefined ? undefined : (Array.isArray(v) ? v : [v]).map(String))
    const who = whoseCurves(state, req.focus === undefined ? undefined : named(req.focus)!.flatMap((id) => (id === "scene" ? [id] : this.asked(id)!)), q.material === undefined ? undefined : idOf(state.materials, String(q.material)), 12), all = graphsOf(state, who, times, named(q.values)), shown = all.slice(0, 12), out: Record<string, Record<string, unknown>> = {}
    for (const g of shown) (out[g.who] ??= {})[g.name] = toldGraph(g, times)
    return { png: drawCurves(shown, times, Math.round(Math.min(1400, Math.max(480, Number(req.size) || 960))), state.scene.marks).toPNG(), info: { from: r3(from), to: r3(to), curves: out, ...(all.length > shown.length ? { more: all.slice(shown.length).map((g) => `${g.who} · ${g.name}`) } : {}), note: "Rombos: las claves. Rayas azules de abajo: los tramos de cada movimiento. Verticales moradas: las marcas. En números y en los instantes que se quiera: ask { what: \"curves\" }." }, what: `${shown.length} curvas, de ${r3(from)} a ${r3(to)} s` }
  }

  /** Cómo es un sonido por dentro, o varios para compararlos: quien los hace no los oye, pero los puede ver. */
  private lookSound(req: Record<string, any>): Picture {
    const extra = Object.keys(req).find((k) => !["agent", "sound", "size"].includes(k)), ids = [req.sound].flat()
    if (extra) throw new KultureError("bad_params", `Con \`sound\` solo vale \`size\`: sobra \`${extra}\`.`, { path: extra })
    if (!ids.length || ids.length > 6 || !ids.every((x) => typeof x === "string")) throw new KultureError("bad_params", "`sound` es el nombre de un sonido de la escena, o hasta seis para compararlos.", { path: "sound", received: req.sound, example: { sound: "golpe" } })
    const all = (ids as string[]).map((id) => ({ name: id, ...trackLater().alone(this.doc.state, id) }))
    return { png: soundLater().drawSounds(all, Math.round(Math.min(1400, Math.max(480, Number(req.size) || 960)))).toPNG(), info: { sounds: Object.fromEntries(all.map((x) => [x.name, x.heard])), note: "De izquierda a derecha, el tiempo; de abajo arriba, de grave a agudo. Una raya larga es una nota que se queda; una columna, un golpe; una mancha, ruido o aire." }, what: `cómo suena ${ids.map((x) => `«${x}»`).join(", ")}` }
  }

  /** Mirar por una cámara tal como está en ese estado. */
  /**
   * Qué objetos van a enseñar sus texturas en una vista: los que caen dentro del cuadro de su cámara. De las que lo encuadran todo no se sabe sin
   * dibujarlas, y a los que hagan falta se les hacen los cantos entonces.
   */
  sighted(req: Record<string, any>): (o: Obj) => boolean {
    const { state } = this.doc
    if ((req.mode ?? "shaded") !== "shaded" || req.camera === undefined || req.time !== undefined || req.times !== undefined) return () => false
    try {
      const { eye: e } = this.through(state, this.cameraNamed(req.camera).id), [sx, sy] = e.shift ?? [0, 0]
      return (o) => {
        const { min, max } = worldBox(state, o), out = [0, 0, 0, 0, 0]
        for (let i = 0; i < 8; i++) {
          const d = v3.sub([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]], e.eye), z = v3.dot(d, e.forward), k = e.ortho ? 1 : z, x = v3.dot(d, e.right), y = v3.dot(d, e.up)
          if (z <= 0) out[0]++
          if (x > k * e.tanX * (1 + sx)) out[1]++
          if (x < k * e.tanX * (sx - 1)) out[2]++
          if (y > k * e.tanY * (1 + sy)) out[3]++
          if (y < k * e.tanY * (sy - 1)) out[4]++
        }
        return !out.includes(8)
      }
    } catch {
      // Si la cámara no existe, ya lo dirá la vista
      return () => false
    }
  }
  private through(state: State, id: string): NonNullable<LookOptions["through"]> {
    const o = state.objects.get(id)!, aspect = aspectOf(state, o)
    return { name: id, eye: eyeOf(state, o, aspect), aspect }
  }
  /** look { times }: la escena entera en varios instantes, con el mismo encuadre en todos (o por la cámara, que va por donde le toque). */
  private lookTimes(times: number[], view: LookOptions["view"], base: Omit<LookOptions, "view">, camera?: string) {
    const { state } = this.doc, states = times.map((t) => stateAtTime(state, t)), box = framing(states, base.focus), after = base.focus && !camera ? following(states, base.focus, box) : null
    const r = renderLater().renderFrames(states.map((st, i) => ({ state: st, title: `${r3(times[i])} s`, ...(camera ? { through: this.through(st, camera) } : after ? { box: after[i] } : {}) })), view, { ...base, ...(boxValid(box) ? { box } : {}) })
    const said = [...new Set(r.infos.flatMap((i) => (i as { warnings?: string[] }).warnings ?? [])), ...r.notes], one = r.infos[0] as { view?: unknown; cmPerPixel?: number }
    return {
      png: r.canvas.toPNG(),
      info: {
        times: times.map(r3), sceneLength: r3(timeLength(state)), ...(camera ? { camera } : { view: one.view, ...(one.cmPerPixel ? { cmPerPixel: one.cmPerPixel } : {}) }), ...(after ? { follows: base.focus } : {}), ...motionLater().timeTable(state, states),
        ...(said.length ? { warnings: said } : {}),
        note: "moving = lo que cambia de cada cosa que se mueve por su cuenta, un valor por instante, en el orden de times. Qué hace cada una y si algo va mal: ask { what: \"motion\" }.",
      },
    }
  }

  /** look { times, ghosts: true }: los instantes uno encima de otro, como el papel cebolla de un animador, y el camino que hace en el aire lo que se diga. */
  private lookGhosts(times: number[], view: LookOptions["view"], base: Omit<LookOptions, "view">, trails: unknown, camera?: string) {
    const { state } = this.doc, asked = trails === undefined ? [] : Array.isArray(trails) ? trails : [trails], from = times[0], to = times[times.length - 1], N = 48, ticks = Array.from({ length: N + 1 }, (_, i) => stateAtTime(state, from + ((to - from) * i) / N))
    const ways = asked.map((x, i) => {
      const [id0, bone] = String(x).split("/"), id = idOf(state.objects, id0), o = state.objects.get(id), path = `trails[${i}]`
      if (!o) throw new KultureError("not_found", `No existe "${id0}".`, { path, hint: "Un objeto, o un hueso de un esqueleto: \"ana/mano.r\"." })
      if (bone && !o.rig?.bones.some((b) => b.name === bone)) throw new KultureError("not_found", `"${id}" no tiene ningún hueso "${bone}".`, { path, hint: o.rig ? `Huesos: ${o.rig.bones.slice(0, 40).map((b) => b.name).join(", ")}.` : `"${id}" no es un esqueleto.` })
      const points = ticks.map((s): Vec3 => { const q = s.objects.get(id)!; if (bone) { const p = evalPose(q.rig!.bones, q.rig!.pose); return m4.point(worldMatrix(s, q), p.tail[p.index.get(bone)!]) } const b = worldBox(s, q); return boxValid(b) ? boxCenter(b) : m4.point(worldMatrix(s, q), [0, 0, 0]) })
      let long = 0, turn = 0, at = 0
      for (let k = 1; k <= N; k++) long += v3.dist(points[k - 1], points[k])
      // Dónde se quiebra: un arco no hace esquinas
      for (let k = 2; k <= N - 2; k++) { const a = v3.sub(points[k], points[k - 2]), b = v3.sub(points[k + 2], points[k]), la = v3.len(a), lb = v3.len(b); if (Math.min(la, lb) < (0.7 * long) / N) continue; const d = Math.acos(Math.min(1, Math.max(-1, v3.dot(a, b) / (la * lb)))) * 57.29578; if (d > turn) (turn = d), (at = k) }
      return { name: String(x), points: points.filter((p, k) => !k || v3.dist(p, points[k - 1]) > 1e-6), long, turn, at: from + ((to - from) * at) / N }
    })
    const lined = (s: State): State => { if (!ways.length) return s; const objects = new Map(s.objects); ways.forEach((w, i) => { if (w.points.length > 1) objects.set(`~camino.${i}`, { ...state.objects.values().next().value!, id: `~camino.${i}`, name: w.name, kind: "curve", parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], visible: true, mesh: undefined, modifiers: [], materials: [], tags: [], motion: undefined, skin: undefined, rig: undefined, light: undefined, camera: undefined, volume: undefined, force: undefined, component: undefined, curve: { points: w.points, closed: false } } as unknown as Obj) }); return { ...s, objects } }
    const states = times.map((t) => stateAtTime(state, t)), box = framing(states, base.focus)
    const drawn = states.map((s) => renderLater().renderView(lined(s), { ...base, labels: base.labels === true, view, ...(camera ? { through: this.through(s, camera) } : boxValid(box) ? { box } : {}) }).canvas), one = drawn[0], n = drawn.length, px = one.px, bg = new Uint8ClampedArray(px.length), few = new Array<number>(n)
    // Lo que no se mueve: en cada punto, lo que se ve en la mayoría de los instantes
    for (let i = 0; i < px.length; i++) { for (let k = 0; k < n; k++) few[k] = drawn[k].px[i]; few.sort((a, b) => a - b); bg[i] = few[n >> 1] }
    const out = Float32Array.from(bg)
    drawn.forEach((c, k) => {
      const last = k === n - 1, u = n > 1 ? k / (n - 1) : 1, tint = [40 + 215 * u, 120 + 30 * u, 255 - 215 * u], much = last ? 1 : 0.38 + 0.3 * u
      for (let i = 0; i < px.length; i += 3) {
        const d = Math.max(Math.abs(c.px[i] - bg[i]), Math.abs(c.px[i + 1] - bg[i + 1]), Math.abs(c.px[i + 2] - bg[i + 2])), a = Math.min(1, Math.max(0, (d - 5) / 22)) * much
        if (a > 0) for (let e = 0; e < 3; e++) out[i + e] += ((last ? c.px[i + e] : c.px[i + e] * 0.6 + tint[e] * 0.4) - out[i + e]) * a
      }
    })
    px.set(out)
    return { png: one.toPNG(), info: { times: times.map(r3), sceneLength: r3(timeLength(state)), ...(camera ? { camera } : { view }), ...(ways.length ? { trails: ways.map((w) => ({ of: w.name, metres: r3(w.long), sharpest: `${Math.round(w.turn)}° en ${r3(w.at)} s` })) } : {}), note: "De azul (lo primero) a naranja, y lo último a todo color. sharpest: dónde más se quiebra un camino; un gesto de verdad va en arcos." } }
  }

  /** Una cámara de la escena, por su id o su nombre. */
  private cameraNamed(ref: unknown): Obj {
    const { objects } = this.doc.state, id = typeof ref === "string" ? idOf(objects, ref) : "", o = objects.get(id)
    if (o?.kind === "camera" && o.camera) return o
    const ids = [...objects.values()].filter((x) => x.kind === "camera").map((x) => x.id)
    throw new KultureError(o ? "wrong_kind" : "not_found", o ? `"${id}" no es una cámara.` : `No existe la cámara ${JSON.stringify(ref)}.`, { path: "camera", hint: `Cámaras: ${ids.join(", ") || "(ninguna; créala con camera.frame)"}.${suggest(String(ref), ids)}` })
  }

  /**
   * Hoja de fotogramas de una animación: el mismo encuadre en todos (así se ve el movimiento) y, en números, dónde
   * están en cada instante las puntas de las cadenas (manos, pies, cabeza) y el punto más bajo de la malla.
   */
  private lookAnim(anim: unknown, view: LookOptions["view"], base: Omit<LookOptions, "view">) {
    if (!anim || typeof anim !== "object" || Array.isArray(anim))
      throw new KultureError("bad_params", "`anim` es { clip, rig?, frames? }.", { path: "anim", example: { anim: { clip: "andar", frames: 6 }, view: "right" } })
    const a = anim as Record<string, unknown>
    for (const k of Object.keys(a)) if (!["clip", "rig", "frames"].includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "anim.${k}".`, { path: `anim.${k}`, hint: "anim admite clip, rig y frames." })
    const state = this.doc.state
    const rigObj = findRig(state, a.rig)
    const names = Object.keys(rigObj.rig.clips)
    const clip = typeof a.clip === "string" ? rigObj.rig.clips[a.clip] : undefined
    if (!clip) throw new KultureError("not_found", `«${rigObj.id}» no tiene ninguna animación "${a.clip}".`, { path: "anim.clip", hint: `Animaciones: ${names.join(", ") || "(ninguna; créala con anim.create)"}.${suggest(String(a.clip), names)}` })
    if (!clip.keys.length) throw new KultureError("no_effect", `«${a.clip}» no tiene claves todavía.`, { hint: "Posa con rig.pose y pon claves con anim.key." })
    const n = Math.round(Math.min(12, Math.max(2, Number(a.frames) || 6)))
    const times = Array.from({ length: n }, (_, i) => (clip.loop ? (i * clip.duration) / n : (i * clip.duration) / (n - 1)))
    const states = times.map((t) => stateAt(state, rigObj.id, clip, t))
    // Un solo encuadre para todos: la unión de lo que se ve en cada fotograma
    const box = framing(states, base.focus)
    const r = renderLater().renderFrames(states.map((st, i) => ({ state: st, title: `${a.clip} · ${Math.round(times[i] * 100) / 100} s` })), view, { ...base, ...(boxValid(box) ? { box } : {}) })
    // Puntas de las cadenas (huesos sin hijos) en cada fotograma, y lo más bajo de las mallas del esqueleto
    const bones = rigObj.rig.bones
    const leaves = bones.filter((b) => !bones.some((c) => c.parent === b.name)).map((b) => b.name)
    const W = worldMatrix(state, rigObj)
    const ends: Record<string, number[][]> = {}
    const lowest: number[] = []
    states.forEach((st) => {
      const rig = st.objects.get(rigObj.id)!.rig!
      const posed = evalPose(rig.bones, rig.pose)
      for (const l of leaves) (ends[l] ??= []).push(m4.point(W, posed.tail[posed.index.get(l)!]).map((v) => Math.round(v * 1000) / 1000))
      let z = Infinity
      for (const o of st.objects.values()) if (o.skin?.rig === rigObj.id && isShown(st, o)) z = Math.min(z, worldBox(st, o).min[2])
      lowest.push(Number.isFinite(z) ? Math.round(z * 1000) / 1000 : NaN)
    })
    const mm = (v: number) => Math.round(v * 1000) / 1000, feet = footwork(state, rigObj, clip).map((s) => ({ foot: s.foot, from: mm(s.from), to: mm(s.to), slides: mm(s.slides), ...(s.pinned ? { pinned: true } : {}) })), loose = feet.filter((s) => s.slides >= 0.005)
    return {
      png: r.canvas.toPNG(),
      info: {
        anim: { rig: rigObj.id, clip: a.clip, duration: clip.duration, loop: clip.loop, times: times.map((t) => Math.round(t * 1000) / 1000) },
        ends,
        ...(lowest.some((z) => !Number.isNaN(z)) ? { lowest } : {}),
        ...(feet.length ? { feet } : {}),
        ...(loose.length ? { advice: `Resbala al pisar: ${[...new Set(loose.map((s) => s.foot))].join(", ")} (hasta ${Math.max(...loose.map((s) => s.slides))} m). anim.plant { target: "${rigObj.id}", clip: "${a.clip}" } los clava.` } : {}),
        note: "ends = punta de cada cadena (huesos sin hijos) en el mundo, un punto por fotograma; lowest = punto más bajo de las mallas vinculadas en cada fotograma (por debajo de 0 se hunden en el suelo)." + (feet.length ? " feet = en qué tramos pisa cada pie y cuánto resbala ahí, en metros." : ""),
        views: r.infos.map((i) => ({ view: i.view, ...(i.cmPerPixel ? { cmPerPixel: i.cmPerPixel } : {}) })).slice(0, 1),
      },
    }
  }

  history(req: Record<string, any> = {}) {
    const agent = this.agent(req.agent ?? "ia")
    const actions = ["undo", "redo", "goto", "checkpoint", "restore", "list"], known = ["agent", "action", "steps", "seq", "name", "last", "anyone"]
    for (const k of Object.keys(req))
      if (!known.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "${k}" en history.`, { path: k, hint: `Parámetros: ${known.slice(1).join(", ")}.${suggest(k, known)}`, example: actions.includes(k) ? { action: k, ...(k === "undo" || k === "redo" ? { steps: 1 } : {}) } : { action: "undo", steps: 1 } })
    const action = req.action ?? "list"
    if (!actions.includes(action)) throw new KultureError("bad_params", `Acción de historial desconocida: "${action}".`, { path: "action", hint: `Acciones: ${actions.join(", ")}.${suggest(String(action), actions)}` })
    const doc = this.doc
    const done = (label: string) => {
      this.emit({ type: "history", agent: agent.name, color: agent.color, label, seq: doc.history[doc.cursor].seq })
      this.emit({ type: "sync", reason: action })
      return { ok: true, seq: doc.history[doc.cursor].seq, now: doc.history[doc.cursor].label, ...ownSteps(doc, agent.name), objects: doc.state.objects.size }
    }
    /** Va a un paso de todos. Lo de otros que se deshace por el camino, se dice. */
    const travel = (to: number) => {
      const lost = new Map<string, number>()
      for (let i = doc.cursor; i > to; i--) if (![agent.name, "kulture"].includes(doc.history[i].agent)) lost.set(doc.history[i].agent, (lost.get(doc.history[i].agent) ?? 0) + 1)
      this.claims.allow(doc, agent.name, doc.history[to].state)
      doc.goto(doc.history[to].seq)
      return lost.size ? { warnings: [`Con esto se ha deshecho también trabajo de otros: ${[...lost].map(([who, n]) => `${n} ${n > 1 ? "pasos" : "paso"} de «${who}»`).join(", ")}. history { action: "redo", anyone: true } lo devuelve.`] } : {}
    }
    if (action === "undo" || action === "redo") {
      const steps = Math.max(1, Number(req.steps) || 1), back = action === "undo"
      if (req.anyone === true) {
        if (!(back ? doc.canUndo() : doc.canRedo())) throw new KultureError("no_effect", `No hay nada que ${back ? "deshacer" : "rehacer"}.`)
        const undone = doc.history[doc.cursor].label, note = travel(back ? Math.max(0, doc.cursor - steps) : Math.min(doc.history.length - 1, doc.cursor + steps))
        return { ...done(back ? `Deshacer: ${undone}` : `Rehacer: ${doc.history[doc.cursor].label}`), ...(back ? { undone } : {}), ...note }
      }
      // Todo o nada: si el tercero no se puede, los otros dos tampoco se quedan a medias
      const { history, cursor, state, seq } = doc, was = history.slice(), labels: string[] = []
      try {
        for (let i = 0; i < steps && (i === 0 || ownSteps(doc, agent.name)[back ? "canUndo" : "canRedo"]); i++) labels.push(stepOwn(doc, agent.name, action, (to) => this.claims.allow(doc, agent.name, to)).label)
      } catch (err) {
        Object.assign(doc, { history: was, cursor, state, seq })
        throw err
      }
      return { ...done(`${back ? "Deshacer" : "Rehacer"}: ${labels[0]}`), ...(back ? { undone: labels.length > 1 ? labels : labels[0] } : {}) }
    }
    if (action === "goto") {
      if (typeof req.seq !== "number") throw new KultureError("bad_params", "`goto` necesita `seq` (número de entrada del historial).", { path: "seq" })
      const at = doc.history.findIndex((h) => h.seq === req.seq), note = at < 0 ? void doc.goto(req.seq) : travel(at)
      return { ...done(`Volver a la entrada ${req.seq}`), ...note }
    }
    if (action === "checkpoint") {
      if (typeof req.name !== "string" || !req.name) throw new KultureError("bad_params", "`checkpoint` necesita `name`.", { path: "name" })
      doc.checkpoints.set(req.name, doc.history[doc.cursor])
      this.emit({ type: "history", agent: agent.name, color: agent.color, label: `Punto de control «${req.name}»`, seq: doc.history[doc.cursor].seq })
      return { ok: true, checkpoint: req.name, seq: doc.history[doc.cursor].seq }
    }
    if (action === "restore") {
      const point = doc.checkpoints.get(req.name)
      if (!point)
        throw new KultureError("not_found", `No existe el punto de control "${req.name}".`, { hint: `Puntos de control: ${[...doc.checkpoints.keys()].join(", ") || "(ninguno)"}.` })
      if (doc.history.includes(point)) {
        const note = travel(doc.history.indexOf(point))
        return { ...done(`Restaurar «${req.name}»`), ...note }
      }
      this.claims.allow(doc, agent.name, point.state)
      // Se deshizo hasta antes de él y se siguió por otro lado: vuelve como un paso nuevo
      doc.commit(point.state, `Restaurar «${req.name}»`, agent.name, [])
      return { ...done(`Restaurar «${req.name}»`), note: "Ese punto ya no estaba en el historial (se deshizo y se siguió por otro camino): se ha recuperado como un paso nuevo, que se puede deshacer." }
    }
    return askLater().ask(doc, { what: "history", last: req.last })
  }

  // ------------------------------------------------------------------ render final

  private painter(create: typeof import("./render/render.ts").createRenderer): Renderer {
    return (this.renderer ??= create({
      onProgress: (p) => {
        if (this.lastRender?.job === p.job) this.lastRender = { ...this.lastRender, ...p }
        this.emit({ type: "render", agent: this.renderJobs.get(p.job)?.agent ?? this.lastRender?.agent ?? "ia", ...p })
      },
    }))
  }
  /** La escena con la luz de verdad, desde donde mira la persona (src/render/live.ts). No deja archivo ni cuenta como render. null: hay uno en marcha, y ese va primero. */
  async live(g: Gaze): Promise<Glimpse | null> {
    if (this.busy) return null
    const [{ LiveView }, { createRenderer }, { openGpu, gpuUnavailableReason }] = await Promise.all([import("./render/live.ts"), import("./render/render.ts"), import("./gpu/device.ts")])
    // Con el procesador sería tenerlo a tope todo el rato para ver algo a tirones
    const card = !!(await openGpu(this))
    if (!card && g.width * g.height * g.samples > 300_000) throw new KultureError("unsupported", `Sin tarjeta gráfica: ${gpuUnavailableReason()}.`, { hint: "El visor sigue con su dibujo rápido." })
    return (this.window ??= new LiveView()).shoot(this.doc.state, this.painter(createRenderer), g, (f) => this.environmentPhoto(f), card)
  }

  /**
   * La imagen final: un trazador de caminos repartido en hilos. Es la única acción que tarda: trabaja con un
   * presupuesto de tiempo y, si no ha terminado al cabo de `wait` segundos, devuelve lo que lleva y sigue en
   * segundo plano (se consulta con `render { job }`).
   */
  async render(req: Record<string, any> = {}) {
    const agent = this.agent(req.agent ?? "ia"), { marks } = this.doc.state.scene
    if (marks && req.time !== undefined) {
      // Un momento por su nombre; y si desde ahí se mira por una cámara, por esa
      const time = momentOf(marks, req.time, "time"), by = typeof time === "number" && ["camera", "view", "video", "material"].every((k) => req[k] === undefined) ? cutsOf(marks, time, time).first : null
      req = { ...req, time, ...(by ? { camera: by } : {}) }
    }
    const known = ["agent", "drawn", "camera", "compare", "view", "focus", "width", "aspect", "crop", "quality", "samples", "maxSeconds", "wait", "denoise", "file", "job", "cancel", "reuse", "exposure", "tone", "contrast", "saturation", "warmth", "tint", "faded", "lift", "vivid", "bloom", "vignette", "background", "material", "threads", "device", "time", "shutter", "moving", "video", "times", "titles", "layers", "noise", "caustics", "bits", "compress", "passes", "panorama", "stereo", "bake", "finish", "from", "lut"]
    const alias: Record<string, string> = { noise_threshold: "noise", adaptive_threshold: "noise", threshold: "noise", adaptive: "noise", adaptive_sampling: "noise", use_adaptive_sampling: "noise", layer: "layers", view_layer: "layers", view_layers: "layers", viewLayer: "layers", light_groups: "layers", lightgroups: "layers", light_group: "layers", pass: "passes", aovs: "passes", aov: "passes", render_passes: "passes", cryptomatte: "passes", depth: "bits", color_depth: "bits", codec: "compress", compression: "compress", exr_codec: "compress", format: "file", file_format: "file", resolution: "width", size: "width", height: "width", spp: "samples", timeout: "maxSeconds", second: "time", at: "time", denoiser: "denoise", output: "file", path: "file", object: "focus", target: "focus", preset: "quality", gpu: "device", backend: "device", movie: "video", mp4: "video", animation: "video", blur: "shutter", motionBlur: "shutter", motion_blur: "shutter", obturador: "shutter", caustic: "caustics", causticas: "caustics" }
    const inside = ["fps", "from", "to", "seconds", "duration", "turntable", "orbit"]
    for (const k of Object.keys(req))
      if (!known.includes(k))
        throw new KultureError("bad_params", `Parámetro desconocido "${k}" en render.`, {
          path: k,
          hint: inside.includes(k) ? "Va dentro de `video`: { video: { from: 0, to: 4, fps: 24 } } o { video: { turntable: true, seconds: 6 } }." : alias[k] ? `¿Quisiste decir "${alias[k]}"?${alias[k] === "width" ? ' El alto sale de aspect ("16:9", "1:1"…).' : ""}` : `Parámetros: ${known.slice(1).join(", ")}.${suggest(k, known)}`,
          example: { quality: "draft", width: 1024 },
        })
    // En un vídeo, los mismos pasos en cada fotograma
    const reel = (req.video !== undefined && req.video !== false) || (req.job !== undefined && this.films.has(req.job))
    if ((req.finish !== undefined && !reel) || req.from !== undefined || req.lut !== undefined) return this.finished(req, agent)
    if (req.device !== undefined && !["auto", "gpu", "cpu"].includes(req.device)) throw new KultureError("bad_params", `Dispositivo desconocido: "${req.device}".`, { path: "device", hint: '"auto" (por defecto: la tarjeta gráfica si la hay), "gpu" o "cpu".' })
    if (req.device === "gpu") {
      // Quien la pide a propósito quiere saberlo ahora, no en un aviso cuando ya ha esperado al procesador
      const { openGpu, gpuUnavailableReason } = await import("./gpu/device.ts")
      if (!(await openGpu(this))) throw new KultureError("unsupported", `Sin tarjeta gráfica: ${gpuUnavailableReason()}.`, { path: "device", hint: 'Con device: "auto" lo traza el procesador, unas treinta veces más lento.' })
    }
    const [{ createRenderer }, { soon }] = await Promise.all([import("./render/render.ts"), import("./render/ready.ts")])
    if (!req.job && req.quality !== "sketch" && req.video?.join === undefined) soon(this.doc.state)
    const renderer = this.painter(createRenderer)
    // `true` es lo que escribe quien quiere la imagen acabada; `false`, quien la pedirá después
    const asked = req.wait === true ? 240 : req.wait === false ? 0 : req.wait ?? 40
    if (typeof asked !== "number" || !(asked >= 0)) throw new KultureError("bad_params", "`wait` son los segundos que espera la llamada (o true: hasta que acabe).", { path: "wait", received: req.wait, example: { wait: 60 } })
    const wait = Math.min(240, asked)

    // Una foto de fondo: la de la cámara o cualquier otra
    const plate = req.background === "photo" || (!!req.background && typeof req.background === "object" && (req.background as { image?: unknown }).image !== undefined)
    if (plate) for (const [k, hint] of [["reuse", "Quita `reuse`: con otro fondo hay que renderizar de nuevo."], ["drawn", "Un dibujo se pone sobre una foto con background: \"transparent\"."], ["material", "Pon un color."]] as const) if (req[k]) throw new KultureError("bad_params", `Una foto de fondo no va con \`${k}\`.`, { path: "background", hint })
    // Ajustes de revelado: los de la escena, con lo que se pida en esta llamada por encima
    const scene = this.doc.state.scene, moment = req.time !== undefined && scene.motion ? stateAtTime(this.doc.state, motionLater().timeOf(this.doc.state, req.time)).scene : scene
    const develop = (scene: SceneSettings = moment): DevelopSettings => {
      let exposure = scene.exposure, tone = scene.tone, background: Background = scene.background
      if (req.exposure !== undefined) {
        if (req.exposure !== "auto" && (typeof req.exposure !== "number" || !Number.isFinite(req.exposure)))
          throw new KultureError("bad_params", "`exposure` es un número de pasos (EV) o \"auto\".", { path: "exposure", example: { exposure: 0.5 } })
        exposure = req.exposure
      }
      if (req.tone !== undefined) {
        if (!TONES.includes(req.tone as Tone)) throw new KultureError("bad_params", `Curva desconocida: "${req.tone}".`, { path: "tone", hint: 'Curvas: "agx" (natural, la de siempre), "neutral" (color exacto del material) o "filmic" (contraste de cine).' })
        tone = req.tone as Tone
      }
      if (req.background !== undefined) background = plate ? (req.video || req.job ? "transparent" : "#000000") : parseBackground(req.background)
      const look = {} as Record<"contrast" | "saturation" | "warmth" | "tint" | "faded" | "lift" | "vivid" | "bloom" | "vignette", number>
      for (const [k, lo, hi] of [["contrast", 0.2, 3], ["saturation", 0, 3], ["warmth", -1, 1], ["tint", -1, 1], ["faded", 0, 1], ["lift", 0, 0.2], ["vivid", 0, 1], ["bloom", 0, 1], ["vignette", 0, 1]] as const) {
        const v = req[k] ?? scene[k]
        if (typeof v !== "number" || !(v >= lo && v <= hi)) throw new KultureError("bad_params", `\`${k}\` va de ${lo} a ${hi} y llegó ${JSON.stringify(v)}.`, { path: k, example: { [k]: k === "contrast" ? 1.2 : k === "lift" ? 0.02 : 0.3 } })
        look[k] = v
      }
      return { exposure, tone, ...look, background, denoise: req.denoise !== false, floor: scene.floor === "shadow" }
    }

    if (req.drawn !== undefined && req.drawn !== false) {
      // Dibujada no se sigue la luz: lo que es de una foto no hace nada, y callárselo sería devolver otra cosa
      const other = ["compare", "material", "quality", "samples", "noise", "layers", "maxSeconds", "denoise", "caustics", "shutter", "moving", "exposure", "tone", "contrast", "saturation", "warmth", "tint", "faded", "lift", "vivid", "vignette", "threads", "reuse", "job", "bits", "passes"].filter((k) => req[k] !== undefined && req[k] !== false)
      if (other.length) throw new KultureError("bad_params", `Con \`drawn\` no ${other.length > 1 ? "van" : "va"} ${other.map((k) => `\`${k}\``).join(", ")}: un dibujo no sigue la luz.`, { path: other[0], hint: "Con él van camera, view, focus, width, aspect, crop, time, titles, background y bloom. El color de todo se tiñe con drawn: { tint }.", example: { drawn: true, camera: "camara", width: 1600 } })
      if (req.video) {
        const { readSheet } = await import("./draw/pens.ts"), asked = req.drawn === true ? {} : readSheet(req.drawn), look = develop()
        return this.film(req, agent, undefined, { renderer, develop, wait }, { who: this, asked, hold: Math.round(asked.hold ?? this.doc.state.scene.drawn?.hold ?? 2), background: look.background, bloom: look.bloom ?? 0 })
      }
      return this.drawing(req, agent, develop(), wait)
    }
    const film = typeof req.job === "string" ? this.films.get(req.job === "last" ? this.lastRender?.job ?? "" : req.job) : undefined
    if (film || (req.video !== undefined && req.video !== false)) return this.film(req, agent, film, { renderer, develop, wait })
    const long = typeof req.job === "string" ? this.longs.get(req.job === "last" ? this.lastRender?.job ?? "" : req.job) : undefined
    if (long && req.cancel) long.cancel()
    if (long) return this.attend(long, wait)
    if (req.bake !== undefined && req.bake !== false) return this.baked(req, agent, renderer)
    if (req.layers !== undefined && req.layers !== false) return this.layered(req, agent, { renderer, develop, wait })
    if (req.times !== undefined) throw new KultureError("bad_params", "`times` es para mirar un vídeo por dentro.", { path: "times", hint: "Dile cuál: render { job: \"v1\", times: { from: 1, to: 1.5 } }. Para una imagen de un instante, `time`; para varios instantes dibujados, look { times }." })

    const finish = async (job: string, o: RenderOutcome) => {
      const meta = this.renderJobs.get(job)
      if (meta && o.status === "done" && !meta.saved) {
        meta.saved = true
        if (meta.written) o = { ...o, png: meta.written(o.png) }
        if (!meta.stack) mkdirSync(dirname(meta.file), { recursive: true })
        if (!meta.keep) writeSafe(meta.file, o.png)
        else meta.writing = meta.keep(job, meta.file, o.png)
        await meta.writing
        const saved = basename(meta.file)
        if (this.lastRender?.job === job) this.lastRender = { ...this.lastRender, saved }
        if (!meta.stack) this.emit({ type: "file", kind: "render", job, saved, agent: meta.agent, color: this.agents.get(meta.agent)?.color, label: `Render guardado ${meta.file}` })
      }
      await meta?.writing
      const answer = { ok: o.status !== "failed", status: o.status, job, ...(meta?.saved ? { file: meta.file } : {}), png: o.png, info: { ...renderInfo(this.doc.state, o, meta), ...(meta?.passes?.file ? { passes: meta.passes } : {}) } as Record<string, unknown> }
      if (!meta?.against || o.status !== "done") return answer
      // Contra la foto: en la hoja va el render, y en los números, además, los colores y la luz
      const { state, camera } = meta.against, { w, h } = referenceOf(camera.camera!.photo!).sample.picture, image = readImage(o.png, "render"), c = this.compared(state, camera, { rgb: resized(image, w, h).rgb, tone: makeToner(meta.against.look.tone, 1, { contrast: 1, saturation: 1, warmth: 0, ...meta.against.look }), ev: o.stats.exposure.ev })
      return { ...answer, png: compareSheet(state, c, { size: 512, render: image }).toPNG(), info: { ...answer.info, compare: { sheet: ["la foto", "tu render", "las diferencias"], ...c.info } } }
    }
    const settle = async (job: string, done: Promise<RenderOutcome>) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const first = await Promise.race([done, new Promise<null>((r) => (timer = setTimeout(() => r(null), wait * 1000)))])
      clearTimeout(timer)
      const outcome = first ?? renderer.peek(job)
      if (!outcome) throw new KultureError("not_found", `El trabajo de render "${job}" ya no existe.`)
      return finish(job, outcome)
    }

    // 1) Consultar o cancelar un trabajo
    if (req.job !== undefined) {
      const job = String(req.job === "last" ? this.lastRender?.job ?? "" : req.job)
      const meta = this.renderJobs.get(job)
      if (!meta) throw new KultureError("not_found", `No existe el trabajo de render "${req.job}".`, { hint: `Trabajos: ${[...this.renderJobs.keys()].slice(-5).join(", ") || "(ninguno)"}. Lanza uno con render {}.` })
      if (req.cancel) renderer.cancel(job)
      return settle(job, meta.done)
    }
    // 2) Revelar otra vez la última película con otra exposición, curva o fondo: no vuelve a trazar
    if (req.reuse) {
      // Lo que cambia lo que se ve pide trazar de nuevo: callárselo sería devolver la imagen de antes como si fuera la pedida
      const other = ["time", "shutter", "moving", "caustics", "passes", "camera", "view", "focus", "aspect", "width", "material", "compare", "quality", "samples"].filter((k) => req[k] !== undefined)
      if (other.length) throw new KultureError("bad_params", `\`reuse\` revela otra vez el último render: no puede cambiar ${other.map((k) => `\`${k}\``).join(", ")}.`, { path: other[0], hint: "Quita `reuse` para renderizar de nuevo. Con él se cambian exposure, tone, contrast, saturation, warmth, tint, faded, lift, vivid, bloom, vignette, background y denoise.", example: { [other[0]]: req[other[0]] } })
      // La que se acaba de hacer no se puede volver a revelar: decirlo, y no dar otra de antes
      const last = this.lastStill, before = last && last.what !== "un dibujo" ? null : renderer.redevelop(develop())
      if (last && !before) throw new KultureError("no_effect", `La última imagen (${last.job}) ${last.what === "un dibujo" ? "es un dibujo, y no guarda luz que revelar" : last.what === "enorme" ? "es enorme: se escribió según salía, y su luz no se queda en memoria" : "se hizo por capas, y su luz no se queda en memoria"}.`, { path: "reuse", hint: last.what === "por capas" ? "Repítela con lo que cambie (exposure, tone, file…): render { layers: …, file: 'plano.exr' } guarda en uno toda la luz de todas, y ya no hace falta repetir nada." : "Repítela con lo que cambie. Para afinar exposición y curva, hazla antes pequeña y con reuse; y en .exr queda toda la luz, para cambiarlas después donde sea.", example: { width: 1600, quality: "draft" } })
      const o = before
      if (!o) throw new KultureError("no_effect", "No hay ningún render terminado que volver a revelar.", { hint: "Lanza uno con render {} y después usa render { reuse: true, exposure: … }." })
      const meta = this.renderJobs.get(o.job)
      if (meta) {
        if (meta.against) meta.against.look = develop()
        meta.saved = false
        const { file, keep, passes } = await this.keeper(req, meta.document, renderer, develop().background, !!meta.written, !!meta.passes)
        delete meta.keep
        delete meta.writing
        Object.assign(meta, { file, passes }, keep && { keep })
        if (last) meta.packWarnings = [...meta.packWarnings.filter((w) => !/^Es la foto/.test(w)), `Es la foto ${o.job}, la última que se trazó: lo último que has hecho es un dibujo (${last.job}).`]
      }
      return finish(o.job, o)
    }

    // 3) Trabajo nuevo
    const own = req[TAKING as unknown as string] as (Taking & { job: string }) | undefined
    let against: Obj | null = null
    if (req.compare !== undefined && req.compare !== false) {
      for (const k of ["view", "focus", "aspect", "crop", "material", "time", "shutter", "moving"]) if (req[k] !== undefined) throw new KultureError("bad_params", `\`compare\` y \`${k}\` no van juntos: se renderiza por la cámara de la foto, con su encuadre.`, { path: k, example: { compare: true, quality: "draft" } })
      against = reportLater().photoCamera(this.doc.state, req.compare === true ? req.camera : typeof req.compare === "string" ? idOf(this.doc.state.objects, req.compare) : req.compare, "compare")
      req = { ...req, camera: against.id }
    }
    const qualities = Object.keys(QUALITY)
    const quality = (req.quality ?? "normal") as RenderQuality, told: string[] = []
    if (!qualities.includes(quality)) throw new KultureError("bad_params", `Calidad desconocida: "${req.quality}".`, { path: "quality", hint: `Calidades: ${qualities.join(", ")}.${suggest(String(req.quality), qualities)}` })
    const q = QUALITY[quality]
    const samples = req.samples === undefined ? (req.noise ? MOST : q.samples) : Math.round(Math.min(4096, Math.max(1, Number(req.samples) || q.samples)))
    if (Number(req.samples) > 4096) told.push(`Un punto recibe 4096 muestras como mucho: \`samples: ${req.samples}\` se queda en eso.`)
    // Parar en cada punto cuando esté limpio: entonces las muestras son las que como mucho recibe uno
    const noise = noiseOf(req.noise) || (own?.clear && !own.small ? STILL : 0)
    const maxSeconds = req.maxSeconds === undefined ? (req.noise ? Math.max(q.maxSeconds, 600) : req.samples === undefined ? q.maxSeconds : 3600) : Math.min(3600, Math.max(0, Number(req.maxSeconds) || 0))
    if (Number(req.width) > WIDEST) throw new KultureError("bad_params", `Una imagen no pasa de ${WIDEST} puntos de ancho.`, { path: "width", received: req.width, example: { width: WIDEST } })
    const width = Math.round(Math.max(64, (Number(req.width) || 1024) * (req.width === undefined ? q.scale : 1)))
    const still = own ? own.state : req.material !== undefined ? this.materialBall(String(req.material)) : shotOf(req.time === undefined ? atRest(this.doc.state) : this.doc.state), open = shutterOf(req.shutter, 0)
    const { state, motion } = req.moving !== undefined ? inMotion(req.time === undefined ? still : stateAtTime(still, motionLater().timeOf(still, req.time)), req.moving) : opened(still, req.time === undefined ? null : motionLater().timeOf(still, req.time), open)
    const through = req.material !== undefined || (req.view !== undefined && req.camera === undefined) ? null : state.objects.get(req.camera === undefined || req.camera === null ? scene.camera ?? "" : idOf(state.objects, String(req.camera)))
    const around = readAround(req)
    const one = req.aspect === undefined ? (req.material !== undefined ? 4 / 3 : aspectOf(state, through)) : parseAspect(req.aspect), aspect = one === null || !around ? one : shapeOf(around, one)
    if (aspect === null) throw new KultureError("bad_params", `Proporción no válida: ${JSON.stringify(req.aspect)}.`, { path: "aspect", hint: 'Usa "4:3", "16:9", "1:1", "3:4", "9:16" o un número entre 0.2 y 5 (ancho/alto).' })
    const height = Math.max(16, Math.round(width / aspect))
    if (height > WIDEST) throw new KultureError("bad_params", `Con ese ancho mide ${height} de alto, y una imagen no pasa de ${WIDEST}.`, { path: "width", received: req.width, example: { width: Math.floor(WIDEST * aspect) } })
    const crop = req.crop === undefined ? undefined : boxIn(req.crop, [width, height], "crop", { crop: [0.4, 0.3, 0.6, 0.5], width: 1600 }), cut = crop && ([Math.floor(crop[0] * width), Math.floor(crop[1] * height), Math.ceil(crop[2] * width), Math.ceil(crop[3] * height)] as const)
    const focus = this.asked(req.focus), { scene: written } = state
    if (req.caustics !== undefined && typeof req.caustics !== "boolean") throw new KultureError("bad_params", "`caustics` es true o false.", { path: "caustics", received: req.caustics })
    if (req.titles !== undefined && typeof req.titles !== "boolean") throw new KultureError("bad_params", "`titles` es true para que la foto lleve los rótulos de ese segundo.", { path: "titles", received: req.titles })
    if (req.titles && !written.titles.length) throw new KultureError("no_effect", "En la escena no hay ningún rótulo.", { path: "titles", hint: "title.add pone uno." })
    const dev = own ? { ...develop(), floor: own.state.scene.floor === "shadow", ...(own.clear ? { background: "transparent" as const } : {}), ...(own.ev === undefined ? {} : { exposure: own.ev }) } : develop(), passing = req.passes === undefined ? null : await import("./render/passes.ts"), wanted = passing?.readPasses(req.passes) ?? null, kept = own ? { file: "", stack: own.job, keep: this.layerKeeper(req, own, renderer) } : await this.keeper(req, req.material !== undefined ? `material-${req.material}` : this.doc.name, renderer, dev.background, !!req.titles, !!wanted, around)
    if (plate && !own?.clear) {
      const photo = req.background === "photo" ? (through?.camera ?? state.objects.get(req.camera ?? scene.camera ?? "")?.camera)?.photo : null, name = photo?.video ? frameFile(photo.video, frameAt(photo.video, req.time === undefined ? 0 : motionLater().timeOf(still, req.time))) : photo ? photo.image : req.background === "photo" ? undefined : String((req.background as { image: unknown }).image)
      if (!name) throw new KultureError("bad_params", "La cámara no tiene ninguna foto.", { path: "background", hint: "camera.match { image: 'mesa.jpg', … } le pone una, y mira la escena desde donde se hizo. O di cuál: background: { image: 'mesa.jpg' }." })
      if (state.scene.fog || [...state.objects.values()].some((o) => o.volume && isShown(state, o))) throw new KultureError("unsupported", "Con humo, fuego o niebla no se puede poner una foto de fondo.", { path: "background", hint: 'background: "transparent", y ponla después.' })
      dev.backdrop = (await import("./render/plate.ts")).plateOf(openImage(name, "background").image, width, height)
    }
    const { name: document } = this.doc, { seq } = this.doc.history[this.doc.cursor], [{ packScene, varied }, { ready }] = await Promise.all([import("./render/scene.ts"), import("./render/ready.ts")])
    await ready(state, [...state.objects.values()].filter((o) => isShown(state, o)), { trees: (await renderer.needsTrees?.(req)) ?? true })
    // Lo que no cabe de una vez se hace a trozos; entre uno y otro, la escena se queda colocada en la tarjeta
    const big = (cut ? (cut[2] - cut[0]) * (cut[3] - cut[1]) : width * height) * (wanted ? 412 : 100) > LARGE, stage = big ? new (await import("./render/stage.ts")).Stage() : undefined
    if (big && against) throw new KultureError("bad_params", "Con `compare`, la imagen no puede ser tan grande.", { path: "width", received: req.width, hint: "Hasta 4096 de ancho." })
    // Con las luces apuntadas por separado, tres números más por punto y grupo: si no cabe de una vez, de una en una
    const groups = own?.groups && !wanted && !big && width * height * (100 + 12 * own.groups.count) <= LARGE ? own.groups : undefined
    const packed = packScene(state, { width, height, ...(groups ? { groups } : {}), ...(cut ? { crop: cut } : {}), camera: req.camera, view: req.view, focus, ...(stage ? { stage } : {}), ...(own?.whole ? { seen: own.whole } : {}), ...(plate || develop().background === "transparent" ? { sheer: true } : {}), ...(motion ? { motion } : {}), ...(req.caustics ? { caustics: true } : {}), ...around, image: (file) => this.environmentPhoto(file) })
    packed.warnings.unshift(...told)
    if (motion && !packed.scene.motion) packed.warnings.push(req.moving !== undefined ? "Lo de `moving` no cambia nada de sitio: la imagen sale nítida." : `Con el obturador abierto no se mueve nada${req.time === undefined ? " (di en qué segundo con `time`)" : ""}: la imagen sale nítida.`)
    if (own && !groups) Object.assign(packed.scene, { picky: true })
    if (noise) Object.assign(packed.scene, { adapts: true })
    const threads = req.threads === undefined ? undefined : Math.max(0, Math.round(Number(req.threads) || 0))
    if (cut && dev.exposure === "auto") {
      // La exposición automática mira la imagen entera, aunque solo se pida un trozo: así sale con la luz que tendrá en ella
      const { crop: c, ...camera } = packed.scene.camera, small = Math.min(1, 200 / Math.max(width, height)), whole = varied(packed.scene, { spot: undefined, width: Math.max(16, Math.round(width * small)), height: Math.max(16, Math.round(height * small)), camera: { ...camera, tanX: camera.tanX / c!.w, tanY: camera.tanY / c!.h }, ...(packed.scene.motion ? { motion: { ...packed.scene.motion, camera: undefined } } : {}) })
      const seen = await renderer.frame(whole, { samples: 16, maxSeconds: 0, denoise: false, develop: dev, threads, device: req.device })
      if (seen) dev.exposure = seen.stats.exposure.ev
    }
    const second = req.time === undefined ? null : motionLater().timeOf(still, req.time), split = wanted && passing!.splitting(wanted, packed.scene, state, { width, height }, (packed.camera as { id?: string }).id ?? null, !wanted.passes.has("vector") ? null : req.moving !== undefined && motion ? { before: motion.at(0), after: motion.at(1) } : second !== null ? { before: stateAtTime(still, Math.max(0, second - 1 / 24)), after: stateAtTime(still, second + 1 / 24) } : null)
    if (stage) {
      const long = await this.enormous(req, own, { stage, packed: { ...packed, scene: split ? varied(packed.scene, { parts: split.parts }) : packed.scene }, split, samples, gpuSamples: req.samples === undefined ? (req.noise ? MOST : q.gpu) : undefined, ...(noise ? { noise } : {}), dev, threads, renderer, kept, state, seq, agent })
      if (own) {
        own.started?.(() => long.cancel())
        await long.done
      }
      return own ? long.answer() : this.attend(long, wait)
    }
    const { job, done } = renderer.start(split ? varied(packed.scene, { parts: split.parts }) : packed.scene, { ...(split ? { finish: split.finish } : {}), samples, ...(req.samples === undefined ? { gpuSamples: req.noise ? MOST : q.gpu } : {}), ...(noise ? { noise } : {}), ...(own ? { raw: true } : {}), maxSeconds, denoise: req.denoise !== false, develop: dev, threads, device: req.device })
    this.renderJobs.set(job, {
      agent: agent.name,
      ...kept,
      seq,
      document,
      camera: packed.camera,
      lights: packed.lights, air: packed.air,
      packWarnings: [...packed.warnings, ...(req.time > timeLength(still) && !alwaysOn(still) ? [`La animación acaba en el segundo ${r3(timeLength(still))}: a partir de ahí todo se queda como en ese instante. (\`time\` es el segundo de la escena; el límite de tiempo del render es \`maxSeconds\`.)`] : [])],
      ...(req.titles ? { written: (png: Buffer) => this.written(png, state, Number(req.time) || 0) } : {}),
      ...(req.time !== undefined ? { time: req.time } : {}), ...(open && packed.scene.motion ? { shutter: open } : {}),
      done,
      saved: false,
      ...(against ? { against: { state, camera: against, look: develop() } } : {}),
    })
    if (this.renderJobs.size > 24) this.renderJobs.delete(this.renderJobs.keys().next().value!)
    if (own) {
      own.started?.(() => void renderer.cancel(job))
      return finish(job, await done)
    }
    this.lastRender = { job, agent: agent.name, document: this.doc.name, status: "running", samples: 0, of: samples, seconds: 0 }
    this.emit({ type: "render", color: agent.color, ...this.lastRender })
    // Aunque esta llamada vuelva antes, la imagen se guarda cuando el trabajo acabe
    done.then((o) => { if (o.status === "done") this.lastStill = null; return finish(job, o) }).catch(() => {})
    return settle(job, done)
  }

  /** La luz de la escena, guardada en las piezas (src/render/lightmap.ts). */
  private async baked(req: Record<string, any>, agent: Agent, renderer: Renderer) {
    const { bake, agent: _a, samples: asked, file, denoise, threads, device, wait: _w, quality, ...other } = req, example = { bake: { objects: ["casa*"], size: 2048, groups: { ventanas: ["farol*"] } }, file: "luz/casa.exr" }
    const bad = (path: string, why: string, hint = ""): never => { throw new KultureError("bad_params", why, { path, ...(hint ? { hint } : {}), example }) }
    if (Object.keys(other).length) bad(Object.keys(other)[0], `Con \`bake\` no va \`${Object.keys(other)[0]}\`: no es una foto, es la luz que llega a cada pieza.`, "Con él van quality, samples, denoise, file, device y threads.")
    const b = (bake === true ? {} : bake) as Record<string, any>, known = ["objects", "size", "pages", "density", "detail", "groups"]
    if (!b || typeof b !== "object" || Array.isArray(b)) bad("bake", "`bake` es true o { objects, size, pages, density, detail, groups }.")
    for (const k of Object.keys(b)) if (!known.includes(k)) bad(`bake.${k}`, `\`bake\` no tiene "${k}".`, `Tiene ${known.join(", ")}.${suggest(k, known)}`)
    const size = b.size ?? 2048, pages = b.pages ?? 1, { density } = b, groups = (b.groups ?? {}) as Record<string, unknown>
    if (![256, 512, 1024, 2048, 4096, 8192].includes(size)) bad("bake.size", "`size` es el lado de cada hoja: 256, 512, 1024, 2048, 4096 u 8192.")
    if (!Number.isInteger(pages) || pages < 1 || pages > 64) bad("bake.pages", "`pages` es cuántas hojas, de 1 a 64.")
    if (density !== undefined && !(typeof density === "number" && density > 0)) bad("bake.density", "`density` son los píxeles por metro.")
    if (typeof groups !== "object" || Array.isArray(groups) || Object.keys(groups).length > 7) bad("bake.groups", "`groups` son hasta siete: { nombre: [luces y cosas que brillan] }. Lo que no esté en ninguno va en «resto»; el cielo se llama environment.")
    const state = shotOf(this.doc.state), { scene } = state, started = performance.now()
    const list = (b.objects === undefined ? [...state.objects.values()] : this.asked(b.objects)!.flatMap((id) => [state.objects.get(id)!, ...descendants(state, id)])).filter((o, i, all) => o.kind === "mesh" && o.mesh?.nf && isShown(state, o) && all.indexOf(o) === i)
    if (!list.length) throw new KultureError("no_effect", "No hay ninguna pieza a la vista en la que guardar la luz.", { path: "bake.objects" })
    // Más o menos detalle que las demás: { "casa*": 2, hierba: 0.3 }
    const detail = new Map<string, number>()
    if (b.detail !== undefined && (typeof b.detail !== "object" || !b.detail || Array.isArray(b.detail))) bad("bake.detail", "`detail` es cuánto detalle lleva cada pieza frente a las demás: { \"casa*\": 2, hierba: 0.3 }.")
    for (const [who, k] of Object.entries((b.detail ?? {}) as Record<string, unknown>)) {
      if (!(typeof k === "number" && k > 0 && k <= 16)) bad(`bake.detail.${who}`, "Es un número: 1 es como las demás; 2, el doble de píxeles por metro.")
      for (const q of this.asked([who])!) for (const x of [q, ...descendants(state, q).map((o) => o.id)]) detail.set(x, k as number)
    }
    const names = Object.keys(groups), member = new Map<string, number>()
    names.forEach((name, g) => { for (const id of [groups[name]].flat() as string[]) for (const x of id === "environment" ? [id] : this.asked([id])!.flatMap((q) => [q, ...descendants(state, q).map((o) => o.id)])) member.set(x, g + 1) })
    const [{ layoutOf, texelsOf, spreadOut, CELL }, { packScene, varied }, { ready }, { savePicture, specOf }] = await Promise.all([import("./render/lightmap.ts"), import("./render/scene.ts"), import("./render/ready.ts"), import("./io/save.ts")])
    await ready(state, [...state.objects.values()].filter((o) => isShown(state, o)), { trees: (await renderer.needsTrees?.(req)) ?? true })
    const { layout, spreads } = layoutOf(state, list, size, pages, density, (id) => detail.get(id) ?? 1), cell = Math.min(CELL, size), count = names.length + 1
    // Desde dónde se mira da igual: solo hace falta una cámara cualquiera para colocar la escena
    const packed = packScene(state, { width: cell, height: cell, view: "persp", focus: undefined, image: (f) => this.environmentPhoto(f), ...(names.length ? { groups: { count, of: (id) => member.get(id) ?? 0 } } : {}), sheer: true })
    const samples = asked === undefined ? ({ preview: 64, draft: 128, normal: 384, high: 1024 } as Record<string, number>)[quality ?? "normal"] ?? 384 : Math.round(Math.min(16384, Math.max(1, Number(asked) || 256)))
    const base = this.renderFile(typeof file === "string" ? file : undefined, `${this.doc.name}-luz`, ".exr").replace(/\.\w+$/, ""), files: string[] = [], spec = specOf("x.exr", 16, undefined), cells = Math.max(1, Math.floor(size / CELL)), warnings = packed.warnings.filter((w) => /luz|luces/i.test(w))
    for (let page = 0; page < layout.pages; page++) {
      const sheets = Array.from({ length: count }, () => new Float32Array(size * size * 3))
      for (let cy = 0; cy < cells; cy++) for (let cx = 0; cx < cells; cx++) {
        const x0 = cx * cell, y0 = cy * cell
        if (!layout.seats.some((s) => s.page === page && s.x >= x0 && s.x < x0 + cell && s.y >= y0 && s.y < y0 + cell)) continue
        const texels = texelsOf(layout, spreads, page, x0, y0, cell, cell), { crop: _c, bend: _b, round: _r, ...camera } = packed.scene.camera
        const { job, done } = renderer.start(varied(packed.scene, { width: cell, height: cell, seed: 1 + page * 64 + cy * cells + cx, camera: { ...camera, ortho: false, lensR: 0, texels }, floor: scene.floor === "shadow" ? packed.scene.floor : null, spot: undefined }), { samples, maxSeconds: 0, denoise: denoise !== false, develop: { exposure: 0, tone: "neutral", background: "transparent", floor: false }, raw: true, ...(threads === undefined ? {} : { threads }), ...(device ? { device } : {}) })
        const o = await done
        if (o.status !== "done") throw new KultureError("render_failed", `No se ha podido guardar la luz: ${o.error ?? o.status}.`, {})
        for (const w of o.warnings) if (!warnings.includes(w)) warnings.push(w)
        const seen = renderer.covered(job)!, lamps = names.length ? renderer.lamps(job, { light: "bare", eight: false, sixteen: false }) : null, whole = lamps ? null : renderer.picture(job, "light")!.light!, wide = whole ? whole.length / (cell * cell) : 3
        if (names.length && !lamps) throw new KultureError("unsupported", "Los grupos de luces los separa la tarjeta gráfica, y aquí no hay.", { path: "bake.groups", hint: "Sin `groups` sale toda la luz junta." })
        for (let g = 0; g < count; g++) {
          const from = lamps ? lamps[g].bare!.light : whole!, light = new Float32Array(cell * cell * 3), full = new Uint8Array(cell * cell)
          for (let i = 0; i < full.length; i++) if (seen[i] > 0.05) { full[i] = 1; for (let c = 0; c < 3; c++) light[i * 3 + c] = Math.max(0, from[i * wide + c]) / seen[i] }
          spreadOut(light, full, cell, cell)
          for (let y = 0; y < cell; y++) sheets[g].set(light.subarray(y * cell * 3, (y + 1) * cell * 3), ((y0 + y) * size + x0) * 3)
        }
      }
      for (let g = 0; g < count; g++) {
        const name = `${base}${count > 1 ? `-${g ? names[g - 1] : "resto"}` : ""}${layout.pages > 1 ? `-${page + 1}` : ""}.exr`, rgba = new Float32Array(size * size * 4)
        for (let i = 0; i < size * size; i++) { for (let c = 0; c < 3; c++) rgba[i * 4 + c] = sheets[g][i * 3 + c]; rgba[i * 4 + 3] = 1 }
        await savePicture(name, spec, { width: size, height: size, alpha: false }, { light: rgba })
        files.push(name)
      }
    }
    // Dónde ha quedado cada pieza: su UV por `scale`, más `offset`, con el origen arriba a la izquierda como en un GLB
    const map = { size, pages: layout.pages, density: Math.round(layout.density), groups: count > 1 ? ["resto", ...names] : [], files: files.map((f) => basename(f)), objects: Object.fromEntries(layout.seats.map((s) => [s.id, { page: s.page, scale: s.side / size, offset: [s.x / size, s.y / size] }])) }
    writeSafe(`${base}.json`, JSON.stringify(map))
    this.emit({ type: "file", kind: "render", saved: basename(files[0]), agent: agent.name, color: agent.color, label: `Luz guardada en ${files.length} ${files.length > 1 ? "imágenes" : "imagen"}` })
    return { ok: true, status: "done", files, map: `${base}.json`, info: { size: [size, size], pages: layout.pages, objects: list.length, density: Math.round(layout.density), samples, seconds: Number(((performance.now() - started) / 1000).toPrecision(3)), ...(count > 1 ? { groups: map.groups } : {}), note: "En `map`, dónde ha quedado cada pieza: uv · scale + offset, con el mismo UV con el que se exporta. El color del material se multiplica por esta luz.", ...(warnings.length ? { warnings } : {}) } as Record<string, unknown> }
  }

  /**
   * El laboratorio (src/lab/): unos pasos sobre la foto que se acaba de hacer, sobre la que se pida aquí mismo o sobre la de un archivo. No vuelve a trazar.
   */
  private async finished(req: Record<string, any>, agent: Agent) {
    const { finish: asked, from, lut, file: to, bits, compress, agent: _a, reuse: _r, wait: _w, ...ask } = req, [{ readSteps, atTime }, { develop, tinted }, { openPlate, openTable, isPicture, objectsOf, savePlate, shotPlate }, { isLight, specOf }, { countsOf }] = await Promise.all([import("./lab/steps.ts"), import("./lab/lab.ts"), import("./lab/open.ts"), import("./io/save.ts"), import("./lab/counts.ts")])
    // Antes de trazar nada: si los pasos están mal, que se sepa ya
    const steps = asked === undefined ? [] : readSteps(atTime(asked, typeof req.time === "number" ? req.time : 0)), started = performance.now()
    if (from !== undefined && (typeof from !== "string" || !from)) throw new KultureError("bad_params", '`from` es "last" (la última foto) o un archivo de proyectos/.', { path: "from", received: from, example: { from: "renders/salon-01.png", finish: [{ contrast: 1.2 }] } })
    const other = Object.keys(ask), outside = from !== undefined && from !== "last"
    if (from !== undefined && other.length) throw new KultureError("bad_params", `Con \`from\` la imagen ya está hecha: no ${other.length > 1 ? "van" : "va"} ${other.map((k) => `\`${k}\``).join(", ")}.`, { path: other[0], hint: "Quita `from` para hacer una foto nueva y acabarla de una vez." })
    const read = (name: string, path: string): Plate => {
      const full = this.path(name, "")
      if (!existsSync(full)) throw new KultureError("not_found", `No existe la imagen "${name}".`, { path, hint: "Un archivo de proyectos/, o el nombre que le diste con `as` en un paso de antes." })
      if (!isPicture(full)) throw new KultureError("bad_params", `"${name}" no es una imagen que se pueda leer.`, { path })
      return openPlate(full, name)
    }
    let job: string | undefined, told: string[] = [], source: string | undefined
    if (outside) source = from
    else if (other.length) {
      // Una foto nueva: se hace como siempre, y a lo que sale se le dan los pasos
      const r = (await this.render({ ...ask, agent: req.agent, wait: true })) as any
      if (r.status !== "done") return r
      told = r.info?.warnings ?? []
      if (req.drawn || req.layers || !this.renderer?.shot(r.job)) source = relative(join(this.root, "proyectos"), r.file)
      else job = r.job
    }
    const shot = source === undefined ? (this.renderer?.shot(job) ?? null) : null
    if (source === undefined && !shot) throw new KultureError("no_effect", "No hay ninguna foto hecha a la que darle un acabado.", { hint: "Pide aquí mismo cómo se hace (render { camera, width, finish }), haz una antes, o di un archivo con `from`." })
    const lit = isLight(specOf(typeof to === "string" && /\.[a-z0-9]+$/i.test(to) ? to : "a.png", bits, compress)) && !steps.some((s) => s.verb === "tone")
    const all = this.doc.state.objects, plate = shot ? shotPlate(shot, !lit) : read(source!, "from"), scene = this.doc.state.scene, look = shot?.look ?? { tone: scene.tone, contrast: scene.contrast, saturation: scene.saturation }
    const things = shot ? objectsOf(shot, (id, path) => { const list = expandIds(id, all) ?? [idOf(all, id)]; for (const k of list) if (!all.has(k)) throw new KultureError("not_found", `No existe el objeto "${id}".`, { path }); return list.flatMap((k) => [k, ...descendants(this.doc.state, k).map((o) => o.id)]) }) : null
    const spec = specOf(typeof to === "string" && /\.[a-z0-9]+$/i.test(to) ? to : "a.png", bits, compress), file = this.renderFile(to, `${this.doc.name}-acabado`, `.${spec.kind === "jpg" ? (/\.jpe?g$/i.exec(String(to))?.[0].slice(1) ?? "jpg") : spec.kind === "tif" ? (/\.tiff?$/i.exec(String(to))?.[0].slice(1) ?? "tif") : spec.kind}`)
    const made = develop(plate, steps, {
      image: read, table: (name, path) => { const full = this.path(name, ""); if (!existsSync(full)) throw new KultureError("not_found", `No existe la tabla "${name}".`, { path }); return openTable(full, name) },
      ...(things ? { objects: things.mask, distance: things.distance } : {}),
      curve: { name: look.tone ?? "agx", look: { contrast: look.contrast ?? 1, saturation: look.saturation ?? 1, warmth: shot?.look.warmth ?? 0, tint: shot?.look.tint ?? 0, faded: shot?.look.faded ?? 0, lift: shot?.look.lift ?? 0, vivid: shot?.look.vivid ?? 0 } },
    }, lit ? "light" : "screen")
    const { rgba, clear } = await savePlate(file, spec, made.plate), warnings = [...told, ...made.notes]
    let table: string | undefined
    if (lut !== undefined) {
      if (typeof lut !== "string" || !lut) throw new KultureError("bad_params", "`lut` es el nombre de la tabla que se guarda.", { path: "lut", received: lut, example: { lut: "looks/mi-look.cube" } })
      if (!made.colors?.length) throw new KultureError("no_effect", "En una tabla solo caben retoques de color de la imagen entera.", { path: "lut", hint: "Quita los que miran alrededor (blur, glow…), las máscaras y `amount`, o guárdala con otra lista." })
      const { makeCube } = await import("./lab/cube.ts")
      table = this.path(/\.cube$/i.test(lut) ? lut : `${lut}.cube`, "")
      mkdirSync(dirname(table), { recursive: true })
      writeSafe(table, makeCube(33, tinted(made.colors), basename(table).replace(/\.cube$/i, "")))
    }
    const { w, h } = made.plate, png = encodePNG(w, h, clear ? rgba : rgba.filter((_, i) => i % 4 !== 3), clear ? 4 : 3, "photo")
    this.emit({ type: "file", kind: "render", saved: basename(file), agent: agent.name, color: agent.color, label: `Acabado guardado ${file}` })
    return { ok: true, status: "done", file, png, info: { size: [w, h], steps: steps.map((s) => s.verb), seconds: Number(((performance.now() - started) / 1000).toPrecision(2)), ...countsOf(made.plate), ...(table ? { lut: table } : {}), ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}) } as Record<string, unknown> }
  }
  /** Una imagen por capas: un render detrás de otro, y al final juntas (src/render/stack.ts). */
  private async layered(req: Record<string, any>, agent: Agent, { renderer, develop, wait }: { renderer: Renderer; develop: () => DevelopSettings; wait: number }) {
    for (const [k, why] of [["material", "la muestra de un material es una sola cosa"], ["compare", "se compara una imagen entera"], ["reuse", "cada capa se calcula de nuevo"], ["titles", "los rótulos van encima de todo: ponlos en la imagen entera"]]) if (req[k] !== undefined && req[k] !== false) throw new KultureError("bad_params", `\`layers\` y \`${k}\` no van juntos: ${why}.`, { path: k })
    const { name: document } = this.doc, state = shotOf(this.doc.state), { all, wanted } = readLayers(req.layers, state), look = develop(), [{ Stack, free }, { isClear, isDeep, isLight, specOf }, { VERSION }] = await Promise.all([import("./render/stack.ts"), import("./io/save.ts"), import("./core/version.ts")])
    // En un archivo, juntas y al lado cada una con su nombre; en una carpeta, cada una con el suyo; en un .exr, todas dentro
    const asked = typeof req.file === "string" ? req.file : "", folder = /[\\/](\*\.\w+)?$/.test(asked), deep = !!req.passes || req.bits === 32 || String(req.layers) === "lights", kind = /\.\w+$/.exec(asked)?.[0].toLowerCase() ?? (deep ? ".exr" : ".png")
    const base = folder ? `${this.path(`${asked.replace(/[^\\/]*$/, "")}x`, "").slice(0, -1)}` : this.renderFile(asked || undefined, document, kind).replace(/\.\w+$/, ""), spec = specOf(`x${kind}`, req.bits, req.compress), light = isLight(spec), one = spec.kind === "exr" && !folder
    if (!isClear(spec)) throw new KultureError("bad_params", `Un ${kind} no guarda transparencia, y las capas la necesitan.`, { path: "file", hint: "En .exr van todas en un archivo; en .png o .tif, cada una en el suyo.", example: { layers: true, file: `${document}.exr` } })
    const job = `c${++this.longCount}`
    let now: (() => void) | null = null
    const tell = (): void => {
      const { status, seconds, kept, todo } = stack, event = { job, agent: agent.name, document, status, samples: kept.length, of: todo.length, seconds }
      if (this.lastRender?.job === job) this.lastRender = status === "done" ? { ...event, saved: basename(stack.files.at(-1)!) } : event
      this.emit({ type: "render", color: agent.color, ...event })
      if (status === "done") this.emit({ type: "file", kind: "render", job, saved: basename(stack.files.at(-1)!), agent: agent.name, color: agent.color, label: `${kept.length} capas guardadas en ${stack.files.at(-1)}` })
    }
    const stack = new Stack({
      job, state, layers: all, wanted, spec, one, version: VERSION, auto: look.exposure === "auto", clear: look.background === "transparent", tell, halt: () => now?.(),
      place: (name) => (name === null ? `${base}${folder ? free("junta", stack.sorted.layers.map((l) => l.name)) : ""}${kind}` : `${base}${folder ? "" : "."}${name}${kind}`),
      take: async ({ small, ...t }) => {
        let made: Made | null = null
        const { layers: _, file: _f, ...rest } = req, sub: Record<string | symbol, unknown> = { ...rest, wait: true, ...(small ? { width: 256, samples: 16, quality: undefined, denoise: false, passes: undefined, crop: undefined } : {}), [TAKING]: { ...t, job, light: light || !!req.passes, one, sixteen: isDeep(spec), keep: (m: Made) => (made = m), started: (stop: () => void) => (now = stop) } }
        const r = (await this.render(sub as Record<string, any>)) as { status: string; info: Record<string, unknown> }
        if (!made) throw new Error((r.info.error as string | undefined) ?? "cancelado")
        return { ...(made as Made), info: r.info }
      },
    })
    return this.attend(this.begin(job, stack, agent, stack.todo.length), wait)
  }
  /** Apunta un encargo largo que acaba de empezar. */
  private begin<T extends Long>(job: string, long: T, agent: Agent, of: number): T {
    this.longs.set(job, long)
    void long.done.then(() => { if (long.status === "done") this.lastStill = { job, what: { c: "por capas", g: "enorme", d: "un dibujo" }[job[0]] ?? "otra" } })
    for (const [k, s] of this.longs) if (this.longs.size > 3 && s.status !== "running") this.longs.delete(k)
    this.lastRender = { job, agent: agent.name, document: this.doc.name, status: "running", samples: 0, of, seconds: 0 }
    this.emit({ type: "render", color: agent.color, ...this.lastRender })
    return long
  }
  /** Espera por él lo que se pida, y contesta con lo que haya. */
  private async attend(long: Long, wait: number): Promise<ReturnType<Long["answer"]>> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([long.done, new Promise<void>((r) => (timer = setTimeout(r, wait * 1000)))])
    clearTimeout(timer)
    return long.answer()
  }
  private longCount = 0
  /** La última imagen hecha, si no es una foto corriente de las que `reuse` sabe volver a revelar. */
  private lastStill: { job: string; what: string } | null = null
  private spools = 0
  /** Un vídeo es de una sola capa: la escena vista desde ella. `only`: cuál, si se han pedido más. */
  private oneLayer(v: unknown, only?: string): { state: State; clear: boolean } {
    const state = shotOf(this.doc.state), { all, wanted: asked } = readLayers(v, state), wanted = only === undefined ? asked : new Set([only])
    if (wanted.size !== 1) throw new KultureError("bad_params", "De un vídeo se saca una capa cada vez.", { path: "layers", hint: `Pide cada una por su nombre y con su archivo: ${[...wanted].map((n) => `layers: "${n}"`).join(", ")}. Con scene.layers guardadas, cada una sabe a quién tapa.`, example: { video: true, layers: [...wanted][0] ?? "personaje", file: "capas/personaje.mov" } })
    const sorted = sortLayers(state, all), k = sorted.layers.findIndex((l) => wanted.has(l.name))
    // Los rótulos van encima de todo, y no en cada una
    const seen = inLayer(state, sorted, k)
    return { state: seen.scene.titles.length ? { ...seen, scene: { ...seen.scene, titles: [] } } : seen, clear: k !== sorted.back }
  }
  /** Lo que se guarda de una capa mientras se hacen las otras: lo que se ve, la luz si hace falta, y sus pases. */
  private layerKeeper(req: Record<string, any>, own: Taking & { light?: boolean; sixteen?: boolean; /** Va a un EXR con todas. */ one?: boolean }, renderer: Renderer): Keeper {
    return async (job) => {
      const o = renderer.peek(job)!, { width, height } = o, eight = o.rgba!, p = own.light && !own.small ? renderer.picture(job, "light") : null, deep = own.sixteen && !own.small ? renderer.picture(job, "sixteen") : null, whole: Band = { rows: height, eight, ...(deep ? { sixteen: deep.sixteen! } : {}), ...(p ? { light: p.light! } : {}) }, made: Made = { width, height, whole, look: { width, height, px: eight }, covers: 0, outcome: o, info: {} }
      let sum = 0
      for (let i = 3; i < eight.length; i += 4) sum += eight[i]
      made.covers = sum / 255 / (width * height)
      const lamps = own.groups && renderer.lamps(job, { light: own.light ? (own.one ? "bare" : true) : false, eight: !own.light && !own.sixteen, sixteen: !!own.sixteen })
      if (lamps) made.lamps = lamps.map((l): Made => ({ width, height, whole: { rows: height, eight: l.eight ?? eight, ...(l.sixteen ? { sixteen: l.sixteen } : {}), ...(l.light ? { light: l.light } : {}) }, ...(l.bare && p ? { bare: { ...l.bare, alpha: p.light! } } : {}), look: l.look, covers: made.covers, outcome: { ...o, seconds: { ...o.seconds, total: 0 } }, info: {} }))
      if (p?.split) {
        const { passChannels, kept } = await import("./render/passes.ts"), { channels, notes } = passChannels(p.split.film, p.split.done as Parameters<typeof passChannels>[1], own.name!, 2 ** p.ev, p.split.behind, p.split.shade)
        whole.layers = channels.map((c) => kept(c, width * height))
        made.notes = notes
      }
      own.keep(made)
      return 0
    }
  }

  /** Una imagen que no cabe de una vez: a trozos, y escribiéndola según sale (src/render/mosaic.ts). */
  private async enormous(req: Record<string, any>, own: (Taking & { job: string }) | undefined, { stage, packed, split, samples, gpuSamples, noise, dev, threads, renderer, kept, state, seq, agent }: { stage: Stage; noise?: number; packed: ReturnType<typeof PackScene>; split: ReturnType<typeof Splitting> | null; samples: number; gpuSamples: number | undefined; dev: DevelopSettings; threads: number | undefined; renderer: Renderer; kept: { file: string; passes?: Record<string, unknown> }; state: State; seq: number; agent: Agent }): Promise<Long> {
    const [{ huge }, { specOf }, { VERSION }, { passChannels }] = await Promise.all([import("./render/huge.ts"), import("./io/save.ts"), import("./core/version.ts"), import("./render/passes.ts")]), { name: document } = this.doc, { scene } = packed, layer = own?.name ?? "ViewLayer", n = scene.width * scene.height
    if (req.titles && n > 1.5e8) throw new KultureError("unsupported", "Los rótulos no caben en memoria a ese tamaño.", { path: "titles", hint: "Sin `titles`, o hasta 16000 de ancho." })
    const job = own ? own.job : `g${++this.longCount}`, spec = specOf(own ? "a.exr" : kept.file, own ? undefined : req.bits, own ? undefined : req.compress), main = `${layer}.Combined.`, passes: Record<string, unknown> = kept.passes ?? {}
    const files = own ? [] : [{ file: kept.file, spec, ...(split && spec.kind === "exr" ? { layers: true, main } : {}) }, ...(split && spec.kind !== "exr" ? [{ file: kept.file.replace(/\.[^.]+$/, ".exr"), spec: specOf("a.exr", undefined, undefined), layers: true, main }] : [])]
    const long: Long & { mosaic: Mosaic } = huge({
      job, scene, renderer, files, version: VERSION,
      opts: { samples, ...(gpuSamples ? { gpuSamples } : {}), ...(noise ? { noise } : {}), ...(split ? { finish: split.finish } : {}), maxSeconds: req.maxSeconds === undefined ? 0 : Math.max(0, Number(req.maxSeconds) || 0), denoise: dev.denoise, develop: dev, ...(threads === undefined ? {} : { threads }), ...(req.device ? { device: req.device } : {}) },
      layers: split ? (p) => {
        const done = p.split!.done as Parameters<typeof passChannels>[1], got = passChannels(p.split!.film, done, layer, 2 ** p.ev, p.split!.behind, p.split!.shade)
        if (!passes.has) Object.assign(passes, { file: files.at(-1)?.file, layer, has: [...new Set(got.channels.map((c) => c.name.slice(layer.length + 1, c.name.lastIndexOf("."))))], light: Object.fromEntries(Object.entries(done.shares).map(([k, v]) => [k, `${pct(v)} %`])) })
        return got
      } : null,
      titles: req.titles ? { titles: titlesLater().titlesOf(state, scene.width, scene.height)!, at: Number(req.time) || 0 } : null,
      ...(own ? { into: { file: join(this.root, ".kulture", "capas", `${process.pid}-${job}-${++this.spools}.tmp`), deep: !!(own as { sixteen?: boolean }).sixteen, lit: !!(own as { light?: boolean }).light, keep: (m) => own.keep({ ...m, info: {}, outcome: { ...m.outcome, status: "done" } }) } } : {}),
      info: (o) => ({ ...renderInfo(this.doc.state, o, { seq, camera: packed.camera, lights: packed.lights, air: packed.air, packWarnings: packed.warnings, ...(req.time !== undefined ? { time: req.time } : {}) }), ...(split && !own ? { passes } : {}) }),
      tell: () => {
        if (own) return
        const { status, seconds, made, of } = long.mosaic, event = { job, agent: agent.name, document, status, samples: made, of, seconds }, saved = basename(kept.file)
        if (this.lastRender?.job === job) this.lastRender = status === "done" ? { ...event, saved } : event
        this.emit({ type: "render", color: agent.color, ...event })
        if (status === "done") this.emit({ type: "file", kind: "render", job, saved, agent: agent.name, color: agent.color, label: `Render guardado ${kept.file}` })
      },
    })
    void long.done.then(() => stage.close())
    return own ? long : this.begin(job, long, agent, 1)
  }

  /** La escena dibujada, como un fotograma de anime (src/draw/). */
  private async drawing(req: Record<string, any>, agent: Agent, look: DevelopSettings, wait: number) {
    const [{ sketch }, { leaning }, { joinSheet, readSheet }, { marginOf }, { packScene }, { ready }] = await Promise.all([import("./draw/sketch.ts"), import("./draw/sway.ts"), import("./draw/pens.ts"), import("./draw/finish.ts"), import("./render/scene.ts"), import("./render/ready.ts")]), still = shotOf(req.time === undefined ? atRest(this.doc.state) : this.doc.state)
    const asked = req.drawn === true ? {} : readSheet(req.drawn), state = req.time === undefined ? still : stateAtTime(still, motionLater().timeOf(still, req.time)), width = Math.round(Math.max(64, Number(req.width) || 1280))
    if (width > WIDEST) throw new KultureError("bad_params", `Una imagen no pasa de ${WIDEST} puntos de ancho.`, { path: "width", received: req.width, example: { drawn: true, width: 8192 } })
    const through = req.view !== undefined && req.camera === undefined ? null : state.objects.get(req.camera === undefined || req.camera === null ? still.scene.camera ?? "" : idOf(state.objects, String(req.camera))), aspect = req.aspect === undefined ? aspectOf(state, through) : parseAspect(req.aspect)
    if (aspect === null) throw new KultureError("bad_params", `Proporción no válida: ${JSON.stringify(req.aspect)}.`, { path: "aspect", hint: 'Usa "4:3", "16:9", "1:1", "3:4", "9:16" o un número entre 0.2 y 5 (ancho/alto).' })
    const height = Math.max(16, Math.round(width / aspect)), crop = req.crop === undefined ? undefined : boxIn(req.crop, [width, height], "crop", { crop: [0.4, 0.3, 0.6, 0.5], width: 1600 }), cut = crop && ([Math.floor(crop[0] * width), Math.floor(crop[1] * height), Math.ceil(crop[2] * width), Math.ceil(crop[3] * height)] as const)
    if (height > WIDEST) throw new KultureError("bad_params", `Con ese ancho mide ${height} de alto, y una imagen no pasa de ${WIDEST}.`, { path: "width", received: req.width, example: { drawn: true, width: Math.floor(WIDEST * aspect) } })
    // Un dibujo es de color plano, ya de pantalla: en cualquier formato de 8 bits
    const ext = /\.(jpe?g|webp|tiff?|bmp|tga|exr|hdr|dpx|cin|sgi|rgb)$/i.exec(typeof req.file === "string" ? req.file : "")?.[0].toLowerCase() ?? ".png", file = this.renderFile(req.file, this.doc.name, ext), { savePicture, specOf, isLight } = await import("./io/save.ts"), spec = specOf(file, ext === ".dpx" ? 8 : undefined, req.compress), clear = look.background === "transparent"
    if (isLight(spec)) throw new KultureError("bad_params", `Un dibujo no lleva luz que guardar en un ${ext}.`, { path: "file", hint: "Va en .png, .jpg, .webp, .tif, .bmp, .tga, .dpx o .sgi.", example: { drawn: true, file: "dibujo.png" } })
    if (clear && spec.kind === "jpg") throw new KultureError("bad_params", "Un .jpg no guarda transparencia.", { path: "file", hint: "Con fondo transparente, .png, .webp o .tif." })
    if (req.titles && !state.scene.titles.length) throw new KultureError("no_effect", "En la escena no hay ningún rótulo.", { path: "titles", hint: "title.add pone uno." })
    await ready(state, [...state.objects.values()].filter((o) => isShown(state, o)), { trees: true })
    // Un trozo con acabado se dibuja con lo que mira alrededor, para que salga como en la imagen entera
    const worn = joinSheet(state.scene.drawn, asked).finish, { asked: _, ...how } = { asked, height, background: look.background, bloom: look.bloom ?? 0, time: Number(req.time) || 0 }, lean = leaning(state, joinSheet(state.scene.drawn, asked).paint?.wind, how.time) ?? undefined
    if ((cut ? (cut[2] - cut[0]) * (cut[3] - cut[1]) : width * height) > SHEET) {
      // Lo que no cabe de una vez, a trozos
      const all = cut ?? ([0, 0, width, height] as const), look1 = packScene(state, { width: 320, height: Math.max(16, Math.round(320 / aspect)), camera: req.camera, view: req.view, focus: this.asked(req.focus), lean }), W = Math.min(1280, width), H = Math.max(16, Math.round(W / aspect))
      const halo = how.bloom > 0 && !worn ? (await sketch(this, state, packScene(state, { width: W, height: H, camera: req.camera, view: req.view, focus: this.asked(req.focus), lean }).scene, { asked, ...how, height: H, halo: "tell" })).halo : null
      const [{ Mural }, { VERSION }] = await Promise.all([import("./draw/mural.ts"), import("./core/version.ts")]), job = `d${++this.longCount}`, { name: document } = this.doc
      const mural: InstanceType<typeof Mural> = new Mural({
        job, cut: all, whole: [width, height], margin: Math.max(worn ? marginOf(worn, height) : 0, 64 + Math.ceil((height / 1080) * 24)), alpha: clear, file, spec, ...(spec.kind === "tif" ? { shape: { notes: { software: `Kulture ${VERSION}` } } } : {}),
        draw: async (i, w) => {
          const { scene } = packScene(state, { width, height, crop: w, camera: req.camera, view: req.view, focus: this.asked(req.focus), lean }), inner = [i[0] - w[0], i[1] - w[1], i[2] - w[0], i[3] - w[1]] as const, got = await sketch(this, state, scene, { asked, ...how, at: { whole: [width, height], corner: [w[0], w[1]], inner }, ...(halo ? { halo: { w: W, h: H, d: halo } } : {}) }), iw = inner[2] - inner[0], ih = inner[3] - inner[1]
          if (got.rgba.length === iw * ih * 4) return got
          const rgba = new Uint8Array(iw * ih * 4), wide = w[2] - w[0]
          for (let y = 0; y < ih; y++) rgba.set(got.rgba.subarray(((inner[1] + y) * wide + inner[0]) * 4, ((inner[1] + y) * wide + inner[2]) * 4), y * iw * 4)
          return { rgba, covered: got.covered }
        },
        titles: req.titles ? { titles: titlesLater().titlesOf(state, all[2] - all[0], all[3] - all[1])!, at: Number(req.time) || 0 } : null,
        info: () => ({ camera: look1.camera, warnings: look1.warnings.filter((x) => !/luz|luces|entorno/i.test(x)) }),
        tell: () => {
          const { status, seconds, made, of } = mural, event = { job, agent: agent.name, document, status, samples: made, of, seconds }, saved = basename(file)
          if (this.lastRender?.job === job) this.lastRender = status === "done" ? { ...event, saved } : event
          this.emit({ type: "render", color: agent.color, ...event })
          if (status === "done") this.emit({ type: "file", kind: "render", job, saved, agent: agent.name, color: agent.color, label: `Dibujo guardado ${file}` })
        },
      })
      return this.attend(this.begin(job, mural, agent, 1), wait)
    }
    const more = cut && worn ? marginOf(worn, height) : 0, wide = cut && ([Math.max(0, cut[0] - more), Math.max(0, cut[1] - more), Math.min(width, cut[2] + more), Math.min(height, cut[3] + more)] as const)
    const at = cut && wide ? { whole: [width, height] as const, corner: [wide[0], wide[1]] as const, inner: [cut[0] - wide[0], cut[1] - wide[1], cut[2] - wide[0], cut[3] - wide[1]] as const } : undefined
    const packed = packScene(state, { width, height, ...(wide ? { crop: wide } : {}), camera: req.camera, view: req.view, focus: this.asked(req.focus), lean }), { rgba, hasAlpha, covered, seconds, device, finish } = await sketch(this, state, packed.scene, { asked, ...how, ...(at ? { at } : {}) })
    const [w, h] = cut ? [cut[2] - cut[0], cut[3] - cut[1]] : [width, height]
    let data = rgba
    if (!hasAlpha) {
      data = new Uint8Array(w * h * 3)
      for (let i = 0, a = 0, b = 0; i < w * h; i++, a += 4, b += 3) (data[b] = rgba[a]), (data[b + 1] = rgba[a + 1]), (data[b + 2] = rgba[a + 2])
    }
    let png = encodePNG(w, h, data, hasAlpha ? 4 : 3, "photo")
    if (req.titles) png = this.written(png, state, Number(req.time) || 0)
    const saved = basename(file)
    if (spec.kind === "png") writeSafe(file, png)
    else await savePicture(file, spec, { width: w, height: h, alpha: hasAlpha }, req.titles ? seen(png) : { eight: rgba })
    this.lastStill = { job: saved, what: "un dibujo" }
    this.emit({ type: "file", kind: "render", job: "", saved, agent: agent.name, color: agent.color, label: `Dibujo guardado ${file}` })
    const warnings = packed.warnings.filter((x) => !/luz|luces|entorno/i.test(x))
    return { ok: true, status: "done", file, png, info: { size: [w, h], drawn: true, seconds: r3(seconds), ...(finish === undefined ? {} : { finish: r3(finish) }), device, camera: packed.camera, covered: `${Math.round(100 * covered)} %`, ...(warnings.length ? { warnings } : {}) } }
  }

  /** Un vídeo por capas: uno por cada una, seguidos y del mismo encuadre y la misma luz. */
  private async strips(req: Record<string, any>, agent: Agent, names: readonly string[], kit: { renderer: Renderer; develop: () => DevelopSettings; wait: number }) {
    const [, dir, end = ""] = /^(.*[\\/])(\*\.\w+)?$/.exec(typeof req.file === "string" ? req.file : `capas/${this.doc.name}/*.mov`) ?? []
    if (dir === undefined) throw new KultureError("bad_params", `Son ${names.length} capas, y cada una va en su vídeo: di dónde con un *.`, { path: "file", received: req.file, hint: "'capas/*.mov' da capas/fondo.mov, capas/ana.mov…; 'capas/' o 'capas/*.exr', una carpeta de fotogramas por capa.", example: { video: true, layers: true, file: "capas/*.mov" } })
    const film = /\.(mov|mp4)$/i.exec(end)?.[0], series: Filmed[] = []
    try {
      for (const name of names) await this.film({ ...req, file: film ? `${dir}${name}${film}` : `${dir}${name}/${end}`, [STRIP]: { name, series } }, agent, undefined, { ...kit, wait: 0 })
    } catch (e) {
      // O todas o ninguna
      for (const f of series) f.shoot.cancel()
      throw e
    }
    const last = series.at(-1)!
    return this.film({ agent: req.agent, job: last.job, ...(req.times ? { times: req.times } : {}) }, agent, last, kit)
  }

  /** Un vídeo: se rueda por su cuenta, fotograma a fotograma, y se contesta con cómo va (src/video/). */
  private async film(req: Record<string, any>, agent: Agent, known: Filmed | undefined, { renderer, develop, wait }: { renderer: Renderer; develop: (scene?: SceneSettings) => DevelopSettings; wait: number }, ink?: Order["ink"]) {
    const [{ Shoot }, { answerFor }, { planShot }] = await Promise.all([import("./video/shoot.ts"), import("./video/answer.ts"), import("./video/shot.ts")])
    if (!known && (req.video as Record<string, unknown> | undefined)?.join !== undefined) return this.montage(req, agent)
    let film = known
    if (film) {
      if (req.cancel) for (const f of film.series ?? [film]) f.shoot.cancel()
    } else {
      const strip = (req as Record<symbol, unknown>)[STRIP] as { name: string; series: Filmed[] } | undefined
      if (!strip && !ink && req.layers !== undefined && req.layers !== false) {
        const { all, wanted } = readLayers(req.layers, this.doc.state), names = sortLayers(shotOf(this.doc.state), all).layers.map((l) => l.name).filter((n) => wanted.has(n))
        if (names.length > 1) return this.strips(req, agent, names, { renderer, develop, wait })
      }
      // En una carpeta, los fotogramas sueltos: en PNG o en lo que se diga ('planos/01/*.exr'), que puede llevar la luz entera y los pases
      const loose = typeof req.file === "string" ? /^(.*[\\/])(?:\*\.(\w+))?$/.exec(req.file) : null, rich = req.bits !== undefined || req.compress !== undefined || (req.passes !== undefined && req.passes !== false) || (!!loose?.[2] && loose[2].toLowerCase() !== "png")
      if (rich && !loose) throw new KultureError("bad_params", "En un vídeo, `bits`, `compress` y `passes` son de los fotogramas sueltos.", { path: req.passes ? "passes" : "file", hint: "Pide una carpeta y en qué se guardan.", example: { video: true, file: "planos/01/*.exr", passes: true } })
      if (rich && (ink || req.quality === "sketch")) throw new KultureError("bad_params", "Un dibujo o un boceto no llevan luz que guardar.", { path: "file", hint: "Con ellos, .mp4, .gif o una carpeta de PNG ('planos/01/')." })
      const deep = rich ? { spec: (await import("./io/save.ts")).specOf(`x.${loose![2] ?? (req.passes || req.bits === 32 ? "exr" : "png")}`, req.bits, req.compress), passes: (await import("./render/passes.ts")).readPasses(req.passes), version: (await import("./core/version.ts")).VERSION } : undefined
      if (deep?.passes && deep.spec.kind !== "exr") throw new KultureError("bad_params", "Los pases van en un EXR.", { path: "file", example: { video: true, file: `${loose![1]}*.exr`, passes: true } })
      if (loose?.[2]) req = { ...req, file: loose[1] }
      const seen = shotOf(this.doc.state), { scene } = seen, layer = req.layers === undefined || req.layers === false ? null : this.oneLayer(req.layers, strip?.name)
      // Una hoja con todos los fotogramas: con el fondo transparente, sin estela y, si se dice de qué, solo eso
      const wants = (req.video as Record<string, unknown> | undefined)?.sheet, tiled = wants === undefined || wants === false || req.video === true ? null : (await import("./video/sheet.ts")).readSheetAsk(seen, req.video as Record<string, unknown>, !!req.camera || req.view !== undefined), state = layer?.state ?? tiled?.state ?? seen
      if (tiled) {
        for (const k of ["layers", "drawn", "titles"]) if (req[k] !== undefined && req[k] !== false) throw new KultureError("bad_params", `Una hoja de fotogramas no lleva \`${k}\`.`, { path: k, example: { video: { sheet: { of: "bum", frames: 64 } }, file: "bum.png" } })
        if (req.file !== undefined && !/\.png$/i.test(String(req.file))) throw new KultureError("bad_params", "La hoja de fotogramas es una imagen: un .png.", { path: "file", received: req.file, example: { video: { sheet: { of: "bum", frames: 64 } }, file: "bum.png" } })
      }
      if (layer && ink) throw new KultureError("unsupported", "Las capas son de una imagen con su luz: un dibujo no se reparte.", { path: "layers" })
      for (const [k, why] of [["time", "para un solo instante, `time` sin `video`; para un trozo, video { from, to }"], ["titles", "en un vídeo los rótulos salen siempre"], ["crop", "un vídeo sale entero; para un trozo, otra cámara"], ["reuse", "un vídeo se calcula entero"], ["compare", "se compara una imagen"], ["material", "la muestra de un material es una imagen"], ["moving", "en un vídeo se mueve lo que esté animado (anim.tween)"], ["times", "`times` mira un vídeo ya empezado: render { job, times }"], ["noise", "en un vídeo las muestras se reparten solas donde hacen falta (samples las sube)"]])
        if (req[k] !== undefined && req[k] !== false) throw new KultureError("bad_params", `\`video\` y \`${k}\` no van juntos: ${why}.`, { path: k, example: { video: true, quality: "draft" } })
      const quality = ink ? "sketch" : req.quality ?? (tiled ? "normal" : "draft"), qualities = ["sketch", ...Object.keys(QUALITY)]
      if (!qualities.includes(quality)) throw new KultureError("bad_params", `Calidad desconocida: "${quality}".`, { path: "quality", hint: `Para un vídeo: ${qualities.join(", ")}. preview es el ensayo (pequeño, pero con su luz) y sketch lo dibuja como look, para cuando no hay tarjeta gráfica.${suggest(String(quality), qualities)}` })
      const camera = tiled?.camera ? tiled.camera : req.view !== undefined && !req.camera ? null : req.camera ? this.cameraNamed(req.camera).id : scene.camera, view = req.view ?? "persp", preset = typeof view === "string" ? VIEWS[view] : null
      const look = preset ? { azimuth: preset.az, elevation: preset.el } : view
      if (typeof look !== "object" || !Number.isFinite(look?.azimuth) || !Number.isFinite(look?.elevation)) throw new KultureError("bad_params", `Vista desconocida: ${JSON.stringify(view)}.`, { path: "view", hint: `Vistas: ${Object.keys(VIEWS).join(", ")}, o { azimuth, elevation } en grados.` })
      const around = readAround(req)
      if (around && (tiled || quality === "sketch")) throw new KultureError("bad_params", `${tiled ? "Una hoja de fotogramas" : "Un boceto"} es de una cámara normal.`, { path: around.round ? "panorama" : "stereo", hint: "quality: 'preview' es rápida, y sí." })
      const one = req.aspect === undefined ? tiled ? (tiled.aspect ?? 1) : (camera ? aspectOf(state, state.objects.get(camera)) : 16 / 9) : parseAspect(req.aspect), aspect = one === null || !around ? one : shapeOf(around, one)
      if (aspect === null) throw new KultureError("bad_params", `Proporción no válida: ${JSON.stringify(req.aspect)}.`, { path: "aspect", hint: 'Usa "16:9", "4:3", "1:1", "9:16" o un número entre 0.2 y 5 (ancho/alto).' })
      // El lado mayor, si no se dice el ancho. El formato pide medidas pares
      const gif = typeof req.file === "string" && /\.gif$/i.test(req.file), mov = typeof req.file === "string" && /\.mov$/i.test(req.file), side = tiled ? 256 : gif ? 480 : ink ? 1280 : quality === "sketch" ? 960 : quality === "preview" ? 640 : 1280, even = (v: number): number => Math.max(16, 2 * Math.round(v / 2))
      const width = even(Math.max(64, Number(req.width) || (around ? 2 : 1) * side * Math.min(1, aspect))), height = even(width / aspect), frames = typeof req.file === "string" && /[\\/]$/.test(req.file)
      // Un .mp4 pasa de 4K en muy pocos sitios; un máster y los fotogramas sueltos, hasta lo que cabe de una vez en la tarjeta. Recortarlo sin decirlo sería dar otra cosa
      if (Math.max(width, height) > (mov || frames ? 8192 : 3840) || width * height > 16e6) { const most = mov || frames ? Math.min(8192, Math.sqrt(16e6 * aspect)) : 3840; throw new KultureError("bad_params", `${gif ? "Un GIF" : mov ? "Un .mov" : frames ? "Un fotograma de vídeo" : "Un .mp4"} no pasa de ${mov || frames ? "16 megapíxeles" : "3840 puntos de lado"}, y pides ${width} × ${height}.`, { path: "width", received: req.width, hint: mov || frames ? "Más grande, foto a foto: render { time, width }." : "En .mov o en una carpeta de fotogramas ('planos/01/') llega a 16 megapíxeles (5300 de ancho en 16:9).", example: { video: true, width: 2 * Math.floor((aspect >= 1 ? most : most * aspect) / 2) } }) }
      const plan = (state: State): Take => {
        const ask = { camera, view: look, ...(req.camera || req.view !== undefined || tiled ? { fixed: true } : {}), ...(gif ? { fps: 15 } : {}), ...(req.focus !== undefined ? { focus: this.asked(req.focus)! } : {}), aspect: around ? eyeShape(around, width / height) : width / height, named: (ref: string) => this.cameraNamed(ref).id }
        if (!tiled) return planShot(state, req.video, ask)
        // Los fotogramas justos: si da la vuelta, el último no repite el primero
        const { from, to, loop } = planShot(state, tiled.video, ask), fps = (loop ? tiled.count : tiled.count - 1) / (to - from)
        if (fps < 1 || fps > 60) throw new KultureError("bad_params", `${tiled.count} fotogramas en ${r3(to - from)} s son ${r3(fps)} por segundo: van de 1 a 60.`, { path: "video.sheet.frames", hint: `De ${Math.max(2, Math.ceil(to - from))} a ${Math.floor(60 * (to - from))} en ese rato, o cambia \`from\` y \`to\`.` })
        return planShot(state, { ...tiled.video, fps }, ask)
      }, shot = plan(state), tiles = tiled?.tiles(shot.frames)
      if (tiles && (Math.max(tiles.columns * width, tiles.rows * height) > 16384 || tiles.columns * width * tiles.rows * height > 6.8e7)) throw new KultureError("too_heavy", `La hoja mediría ${tiles.columns * width} × ${tiles.rows * height} puntos.`, { path: "width", hint: "Los juegos suelen admitir 4096 de lado (y Roblox, 1024): menos `width`, o menos fotogramas." })
      if (gif && shot.frames * width * height > 3e8) throw new KultureError("bad_params", `Un GIF de ${shot.frames} fotogramas a ${width} × ${height} pesaría demasiado.`, { path: "file", hint: "Más pequeño (width), con menos fps, más corto, o en .mp4: pesa diez veces menos." })
      // En la tarjeta son las que junta cada píxel contando las de los fotogramas de alrededor: 56 son ocho suyas. Al que va suelto, las de una foto (lone)
      const { denoise, ...rest } = { ...develop(), ...(layer ? { floor: state.scene.floor === "shadow", ...(layer.clear ? { background: "transparent" as const } : {}) } : {}) }, q = { ...QUALITY[quality as RenderQuality], lone: QUALITY[quality as RenderQuality]?.gpu, ...({ preview: { samples: 4, gpu: 28, lone: 8 }, draft: { gpu: 56 }, normal: { gpu: 112 }, high: { gpu: 256 } } as Record<string, object>)[quality] }
      if (tiled && req.background === undefined) rest.background = "transparent"
      const behind = req.background === "photo" || (!!req.background && typeof req.background === "object" && "image" in req.background) ? await this.footageBehind(req, state, camera, width, height, around !== null) : undefined
      if (rest.background === "transparent" && !behind && !mov && !tiled && !(typeof req.file === "string" && /[\\/]$/.test(req.file)))
        throw new KultureError("bad_params", `Un ${gif ? "GIF no guarda medias transparencias" : "MP4 no puede ser transparente"}.`, { path: "background", hint: "En .mov (ProRes 4444, para montar) o en una carpeta de PNG (acabada en /), sí.", example: { video: true, background: "transparent", file: "capas/personaje.mov" } })
      if (rest.background === "transparent" && quality === "sketch" && !ink) throw new KultureError("bad_params", "Un boceto no sabe ser transparente.", { path: "quality", hint: 'quality: "preview" es rápida, y sí.' })
      // Lo que se mueve deja estela, como en el cine; en el ensayo no, que es más rápido
      const shutter = shutterOf(req.shutter, tiled || quality === "preview" || quality === "sketch" ? 0 : 0.5)
      const busy = [...this.films.values()].filter((f) => f.shoot.status === "running"), mine = busy.filter((f) => f.agent === agent.name && !strip?.series.includes(f)), notes = [...shot.notes, ...(around && scene.titles.length ? ["Los rótulos no van en un vídeo para gafas: no saben curvarse ni partirse en dos ojos."] : [])]
      // Quien pide otro vídeo ha cambiado de idea sobre el suyo; al de otro se le espera
      for (const f of mine) (f.shoot.cancel(), notes.push(`He parado ${f.job}, que iba por el fotograma ${f.shoot.frames} de ${f.shoot.order.shot.frames}.`))
      const others = busy.filter((f) => f.agent !== agent.name || strip?.series.includes(f))
      if (layer && scene.titles.length) notes.push("Los rótulos no van en las capas: ponlos al juntarlas, o rueda el vídeo entero.")
      // Que lo que suena no suene una vez por capa
      const mute = !!strip?.series.length
      if (mute && scene.sounds.length) notes.push(`Lo que suena va solo en la primera, "${strip!.series[0].layer}".`)
      if (others.length && !strip?.series.length && quality !== "sketch") notes.push(`Espera a que acabe ${others.map((f) => `${f.job}, de ${f.agent}`).join(" y ")}.`)
      if (deep && (state.scene.titles.length || shot.fade || shot.cuts.some((c) => c.mix))) notes.push("Los rótulos y los fundidos no van en estos fotogramas: llevan la luz de la escena, para montarla después.")
      const voice = (req.video as Record<string, unknown>)?.sound
      if (voice !== undefined && typeof voice !== "boolean" && typeof voice !== "string") throw new KultureError("bad_params", "`video.sound` es false (mudo) o el archivo de un vídeo ya hecho, para cambiarle solo el sonido.", { path: "video.sound", received: voice, example: { video: { sound: "renders/plano.mp4" } } })
      if (typeof voice === "string") return this.resound(voice, shot, width / height, agent)
      let finish: import("./lab/reel.ts").Finish | undefined
      if (req.finish !== undefined && req.finish !== false) {
        if (deep) throw new KultureError("bad_params", "El acabado es de la imagen como se ve, y estos fotogramas llevan su luz entera.", { path: "finish", hint: "Acábalos después: render { from: 'planos/01/00001.exr', finish }." })
        const [{ tryFinish }, { openPlate, openTable, isPicture }] = await Promise.all([import("./lab/reel.ts"), import("./lab/open.ts")]), held = new Map<string, any>()
        // Lo que se junta y las tablas se abren una vez para todo el vídeo
        const once = <T>(name: string, path: string, open: (full: string) => T): T => {
          if (held.has(name)) return held.get(name)
          const full = this.path(name, "")
          if (!existsSync(full)) throw new KultureError("not_found", `No existe "${name}".`, { path, hint: "Un archivo de proyectos/, o el nombre que le diste con `as` en un paso de antes." })
          const made = open(full)
          held.set(name, made)
          return made
        }
        finish = {
          asked: req.finish, table: (name, path) => once(name, path, (full) => openTable(full, name)),
          image: (name, path) => once(name, path, (full) => { if (!isPicture(full)) throw new KultureError("bad_params", `"${name}" no es una imagen que se pueda leer.`, { path }); return openPlate(full, name) }),
        }
        tryFinish(finish, shot.from, shot.to)
      }
      const job = `v${++this.filmCount}`, { name: document } = this.doc, file = this.renderFile(req.file, around && req.file === undefined ? `${document}${tagOf(around)}` : document, tiled ? ".png" : gif ? ".gif" : mov ? ".mov" : ".mp4"), samples = req.samples === undefined ? null : Math.round(Math.min(4096, Math.max(1, Number(req.samples) || 32)))
      let told = 0
      const tell = (): void => {
        const { status, frames, seconds } = shoot, now = Date.now()
        // De sobra para una barra que avanza
        if (status === "running" && now - told < 300) return
        told = now
        const event = { job, agent: agent.name, document, status, samples: frames, of: shot.frames, seconds, video: true as const }
        if (status === "done") {
          const saved = basename(file)
          if (this.lastRender?.job === job) this.lastRender = { ...event, saved }
          this.emit({ type: "file", kind: "render", job, saved, agent: agent.name, color: agent.color, label: `Vídeo guardado ${file}` })
        } else if (this.lastRender?.job === job) this.lastRender = event
        this.emit({ type: "render", color: agent.color, ...event })
      }
      const shoot: Filmed["shoot"] = new Shoot({
        state, shot, width, height, ...(around ? { around } : {}), ...(behind ? { behind } : {}), ...(voice === false || mute || tiled ? { mute: true } : {}), ...(tiles ? { tiles } : {}), ...(finish ? { finish } : {}), maxSeconds: Math.max(0, Number(req.maxSeconds) || 0), file, keep: join(this.root, ".kulture", "rodajes"), renderer: quality === "sketch" ? null : renderer, image: (f) => this.environmentPhoto(f),
        ...(quality === "sketch" ? {} : { after: Promise.all([...mine, ...others].map((f) => f.shoot.done)) }),
        ...(ink ? { ink } : {}), ...(layer ? { gauge: plan(seen) } : {}), ...(deep ? { deep } : {}),
        ...(state.scene.motion ? { vary: (scene: SceneSettings) => { const { denoise: _, ...look } = develop(scene); return look } } : {}),
        render: quality === "sketch" ? null : { samples: samples ?? q.samples, ...(samples ? {} : { gpuSamples: q.gpu, loneSamples: q.lone }), denoise, shutter, ...(req.caustics ? { caustics: true } : {}), develop: rest, ...(req.device ? { device: req.device } : {}), ...(req.threads === undefined ? {} : { threads: Math.max(0, Math.round(Number(req.threads) || 0)) }) },
      }, tell)
      this.films.set(job, (film = { job, agent: agent.name, document, seq: this.doc.history[this.doc.cursor].seq, quality, shoot, notes, ...(strip ? { layer: strip.name, series: strip.series } : {}) }))
      strip?.series.push(film)
      for (const [k, f] of this.films) if (this.films.size > 6 && f.shoot.status !== "running") this.films.delete(k)
      this.lastRender = { job, agent: agent.name, document, status: "running", samples: 0, of: shot.frames, seconds: 0, video: true }
      this.emit({ type: "render", color: agent.color, ...this.lastRender })
    }
    if ((req as Record<symbol, unknown>)[STRIP]) return answerFor(film)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([film.shoot.done, new Promise<void>((r) => (timer = setTimeout(r, wait * 1000)))])
    clearTimeout(timer)
    // Sin nada que enseñar aún, la hoja son dos bocetos. Se dibujan cuando la escena ya está montada, y si en diez segundos no ha salido el primer fotograma,
    // que dice más: dibujarlos tiene al rodaje parado. Con otro vídeo delante no se espera
    const { shoot } = film, still = (): boolean => shoot.status === "running" && !shoot.frames, after = (ms: number): Promise<void> => new Promise((r) => (timer = setTimeout(r, ms)))
    if (still() && shoot.order.render && !req.job && ![...this.films.values()].some((f) => f !== film && f.shoot.status === "running")) {
      await Promise.race([shoot.laid, after(20_000)])
      clearTimeout(timer)
      for (const end = performance.now() + 10_000; still() && performance.now() < end; ) await after(50)
    }
    return answerFor(film, req.times)
  }

  /** Lo que va detrás de lo que se rueda: el vídeo de la cámara (camera.track), u otro vídeo u otra foto. */
  private async footageBehind(req: Record<string, any>, state: State, camera: string | null, width: number, height: number, around: boolean): Promise<{ name: string; at: (t: number) => Uint8Array }> {
    if (around) throw new KultureError("bad_params", "Para gafas no va una foto detrás: la foto es de una cámara normal.", { path: "background" })
    if (req.quality === "sketch") throw new KultureError("bad_params", "Un boceto no sabe ir encima de una foto.", { path: "quality", hint: 'quality: "preview" es rápida, y sí.' })
    if (state.scene.fog || [...state.objects.values()].some((o) => o.volume && isShown(state, o))) throw new KultureError("unsupported", "Con humo, fuego o niebla no se puede poner una foto de fondo.", { path: "background", hint: 'Rueda background: "transparent" a una carpeta de PNG y ponlo encima con video { join, over }.' })
    const [{ fit }, { findReel }] = await Promise.all([import("./video/fit.ts"), import("./tex/reel.ts")]), said = req.background === "photo" ? null : String((req.background as { image: unknown }).image), photo = said === null && camera ? state.objects.get(camera)?.camera?.photo : null
    if (said === null && !photo) throw new KultureError("bad_params", "La cámara no tiene ninguna foto ni ningún vídeo.", { path: "background", hint: "camera.track { video } le pone un vídeo, y hace lo que hizo quien lo rodó. O di cuál: background: { image: 'tomas/calle.mp4' }." })
    const still = said !== null && /\.(png|jpe?g|webp|tiff?|bmp|tga)$/i.test(said), reel = said !== null && !still ? findReel(said, "background.image") : null, film = reel ? { ...reel, fps: reel.fps ?? 24 } : photo?.video ?? null
    let last = "", px: Uint8Array = new Uint8Array(0)
    const at = (t: number): Uint8Array => {
      const name = film ? frameFile(film, frameAt(film, t)) : said ?? photo!.image
      if (name === last) return px
      const { image: i } = openImage(name, "background"), src = i.bits === 16 ? Uint8Array.from(i.data, (v) => v >> 8) : (i.data as Uint8Array)
      px = fit(src, i.width, i.height, i.channels as 3 | 4, width, height, "cover")
      last = name
      return px
    }
    return { name: JSON.stringify(film ?? said ?? photo!.image), at }
  }

  /** Junta planos ya rodados en una película, con los rótulos y el sonido de la escena. */
  private async montage(req: Record<string, any>, agent: Agent) {
    const [{ montage }, { soundInfo }] = await Promise.all([import("./video/montage.ts"), import("./video/answer.ts")]), q = req.video as Record<string, unknown>, keys = ["join", "over", "fps", "fade", "sound"]
    const odd = Object.keys(q).find((k) => !keys.includes(k)) ?? Object.keys(req).find((k) => !["agent", "video", "file", "wait", "width", "aspect"].includes(k) && req[k] !== undefined)
    if (odd) throw new KultureError("bad_params", `Con \`video.join\` no va \`${odd}\`: los planos ya están rodados.`, { path: odd in q ? `video.${odd}` : odd, hint: `Lleva ${keys.join(", ")}, y fuera, file, width y aspect.` })
    if (q.sound !== undefined && typeof q.sound !== "boolean") throw new KultureError("bad_params", "Con `join`, `video.sound` es false (mudo) o nada: suena lo que haya en la escena.", { path: "video.sound", received: q.sound })
    const file = this.renderFile(req.file, this.doc.name, ".mp4"), aspect = req.aspect === undefined ? undefined : parseAspect(req.aspect)
    if (aspect === null || (req.width !== undefined && !(Number(req.width) >= 16 && Number(req.width) <= 3840))) throw new KultureError("bad_params", aspect === null ? `Proporción no válida: ${JSON.stringify(req.aspect)}.` : "`width` va de 16 a 3840.", { path: aspect === null ? "aspect" : "width", example: { video: { join: ["planos/01", "planos/02"] }, width: 1920, aspect: "16:9" } })
    const m = await montage({ state: this.doc.state, clips: q.join, over: q.over, ...(req.width === undefined ? {} : { width: Math.round(Number(req.width)) }), ...(aspect === undefined ? {} : { aspect }), fps: q.fps, fade: q.fade, file, ...(q.sound === false ? { mute: true } : {}) })
    this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Montaje guardado en ${file}` })
    return { ok: true, status: "done", file, png: m.png, info: { size: [m.width, m.height], video: { seconds: m.seconds, frames: m.frames, MB: Math.round(m.bytes / 1e4) / 100 }, ...m.report, clips: m.plan, sound: m.track ? soundInfo(m.track) : null } }
  }

  /** Le pone a un vídeo ya hecho lo que suena ahora en la escena, sin volver a calcular la imagen. */
  private async resound(name: string, shot: Take, aspect: number, agent: Agent) {
    const [{ voiceOf }, { readMP4, writeMP4 }, { soundInfo }] = await Promise.all([import("./video/shoot.ts"), import("./video/mp4.ts"), import("./video/answer.ts")])
    const file = [this.path(name, ""), this.path(`renders/${name}`, "")].map((f) => (/\.mp4$/i.test(f) ? f : `${f}.mp4`)).find((f) => existsSync(f))
    if (!file) throw new KultureError("not_found", `No existe el vídeo "${name}".`, { path: "video.sound", hint: "Se nombra desde proyectos/: \"renders/plano.mp4\"." })
    const film = readMP4(readFileSync(file)), { frames, fps } = shot
    if (!film) throw new KultureError("bad_params", `"${name}" no es un vídeo hecho aquí.`, { path: "video.sound" })
    const same = film.fps[0] * fps[1] === film.fps[1] * fps[0]
    if (!same || film.frames.length !== frames) throw new KultureError("bad_params", `Ese vídeo tiene ${film.frames.length} fotogramas a ${r3(film.fps[0] / film.fps[1])} por segundo, y lo que pides, ${frames} a ${r3(fps[0] / fps[1])}: pide el mismo trozo.`, { path: "video", hint: "Repite `from`, `to`, `fps` y la cámara con los que se hizo." })
    const heard = await voiceOf(this.doc.state, shot, aspect), b = writeMP4({ ...film, ...(heard ? { sound: heard.voice } : {}) })
    writeFileSync(`${file}.tmp`, b)
    renameSync(`${file}.tmp`, file)
    this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Sonido cambiado en ${file}` })
    return { ok: true, status: "done", file, info: { video: { seconds: r3((frames * fps[1]) / fps[0]), frames, MB: Math.round(b.length / 1e4) / 100 }, sound: heard ? soundInfo(heard.track) : null } }
  }

  /** Lee una foto de entorno (.hdr, .exr o .tif de reales) de proyectos/. Se guarda ya preparada mientras el archivo no cambie. */
  private environmentPhoto(file: string): EnvMap {
    let full = this.path(file, "")
    // El nombre de un cielo de la biblioteca también vale
    const card = existsSync(full) ? null : readFicha(this.path(`${LIBRARY}/${file}`, ""))
    if (card?.kind === "hdri" && card.file) full = this.path(card.file, "")
    if (!existsSync(full)) {
      const dir = dirname(full), near = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(hdr|exr)$/i.test(f)) : []
      throw new KultureError("not_found", `No existe la foto de entorno "${file}".`, { path: "image", hint: `Las fotos van dentro de proyectos/. ${near.length ? `En esa carpeta hay: ${near.slice(0, 12).join(", ")}.` : "En esa carpeta no hay ningún .hdr ni .exr."}` })
    }
    return (createRequire(import.meta.url)("./io/skyphoto.ts") as typeof import("./io/skyphoto.ts")).skyPhoto(full, file)
  }

  /** PNG de lo que lleva un trabajo de render (para el visor). */
  renderImage(job?: string): Buffer | null {
    const id = job || this.lastRender?.job
    if (!id) return null
    return this.films.get(id)?.shoot.picture() ?? this.longs.get(id)?.picture() ?? this.renderer?.peek(id)?.png ?? null
  }

  /**
   * Dónde y cómo se guarda una imagen, según la terminación de `file` y lo que se pida. Un PNG corriente es la misma imagen que se enseña; para lo demás se
   * vuelve a la película, y lo que sabe escribirlo se carga ahora.
   */
  private async keeper(req: Record<string, any>, base: string, renderer: Renderer, background: Background, titles: boolean, apart = false, around: Around | null = null): Promise<{ file: string; keep?: Keeper; passes?: Record<string, unknown> }> {
    const ext = /\.(tiff?|jpe?g|webp|exr|hdr|bmp|tga|dpx|cin|sgi|rgb)$/i.exec(typeof req.file === "string" ? req.file : "")?.[0]
    if (around && req.file === undefined) base += tagOf(around)
    if (!ext && !apart && !around && req.bits === undefined && req.compress === undefined) return { file: this.renderFile(req.file, base) }
    const file = this.renderFile(ext ? String(req.file).slice(0, -ext.length) + ext.toLowerCase() : req.file, base, ext?.toLowerCase() ?? (apart && !/\.png$/i.test(String(req.file ?? "")) ? ".exr" : ".png")), [{ isClear, isLight, savePicture, specOf }, { VERSION }] = await Promise.all([import("./io/save.ts"), import("./core/version.ts")]), spec = specOf(file, req.bits, req.compress), light = isLight(spec)
    if (background === "transparent" && !isClear(spec)) throw new KultureError("bad_params", `Un .${spec.kind} no guarda transparencia.`, { path: "file", hint: "Con fondo transparente, .png, .tif o .exr.", example: { file: file.replace(/\.[^.]+$/, light ? ".exr" : ".png").replace(/\\/g, "/").split("/proyectos/").pop(), background: "transparent" } })
    if (titles && (light || spec.bits > 8)) throw new KultureError("bad_params", "Los rótulos se dibujan sobre la imagen ya revelada, en 8 bits.", { path: "titles", hint: "Con `titles`, guárdala en .png, .jpg o .tif de 8 bits." })
    // Los pases van en un EXR: el que se pide o, si se pide otra cosa, uno a su lado
    const passes: Record<string, unknown> = {}, layer = "ViewLayer", { passChannels } = apart ? await import("./render/passes.ts") : { passChannels: null }
    const splitTo = async (job: string, to: string, codec: typeof spec): Promise<number> => {
      const p = renderer.picture(job, "light"), split = p?.split
      if (!p || !split) throw new KultureError("not_found", `Los pases del trabajo "${job}" ya no están en memoria.`, { hint: "Repite el render." })
      const done = split.done as Parameters<NonNullable<typeof passChannels>>[1], { channels, notes } = passChannels!(split.film, done, layer, 2 ** p.ev, split.behind, split.shade)
      Object.assign(passes, { file: to, layer, has: [...new Set(channels.map((c) => c.name.slice(layer.length + 1, c.name.lastIndexOf("."))))], light: Object.fromEntries(Object.entries(done.shares).map(([k, v]) => [k, `${pct(v)} %`])) })
      return savePicture(to, codec, { width: p.width, height: p.height, alpha: true, notes: { software: `Kulture ${VERSION}`, "kulture:exposure": p.ev, ...notes }, main: `${layer}.Combined.`, layers: channels.map(({ name, as }) => ({ name, ...(as ? { as } : {}) })) }, { light: p.light!, layers: channels })
    }
    return { file, ...(apart ? { passes } : {}), keep: async (job, to, png) => {
      if (apart && spec.kind === "exr") return splitTo(job, to, spec)
      if (apart) await splitTo(job, to.replace(/\.[^.]+$/, ".exr"), specOf("a.exr", undefined, undefined))
      const p = light || spec.bits > 8 ? renderer.picture(job, light ? "light" : "sixteen") : seen(png)
      if (!p) throw new KultureError("not_found", `La luz del trabajo "${job}" ya no está en memoria.`, { hint: "Repite el render." })
      const xmp = around && panoramaXMP(around, p.width, p.height)
      return savePicture(to, spec, { width: p.width, height: p.height, alpha: p.hasAlpha, ...(xmp ? { xmp } : {}), ...(light ? { notes: { software: `Kulture ${VERSION}`, "kulture:exposure": p.ev } } : {}) }, p)
    } }
  }
  private renderFile(file: unknown, base: string, ext = ".png"): string {
    if (typeof file === "string" && ext === ".mp4" && /[\\/]$/.test(file)) return join(this.path(`${file}x`, ""), "..") + "/"
    if (typeof file === "string" && file) {
      const other = FOREIGN.exec(file)?.[0].toLowerCase(), film = ext === ".mp4" || ext === ".mov" || ext === ".gif"
      if (other && other !== ext) throw new KultureError("bad_params", film ? `Un vídeo se guarda en .mp4, .mov, .gif o una carpeta, no en ${other}.` : `Una imagen se guarda en ${(createRequire(import.meta.url)("./io/save.ts") as typeof import("./io/save.ts")).KEPT}, no en ${other}.`, { path: "file", hint: film ? "El .mov es ProRes 4444, con transparencia; en una carpeta van los fotogramas sueltos: 'planos/01/', o 'planos/01/*.exr'." : /^\.(mp4|mov|avi|mkv|webm|m4v|gif)$/.test(other) ? "Un vídeo se pide con video: true." : "El .exr guarda más que ninguno; el .webp es el que menos ocupa.", example: { ...(film ? { video: true } : {}), file: file.slice(0, -other.length) + (film ? ".mp4" : /^\.(avif|heic|jxl|jp2|j2k)$/.test(other) ? ".webp" : /^\.(dpx|cin|pfm)$/.test(other) ? ".exr" : ".png") } })
      return this.path(other ? file : `${file}${ext}`, "")
    }
    const dir = join(this.root, "proyectos", "renders")
    const used = existsSync(dir) ? readdirSync(dir) : []
    const taken = new Set([...used, ...[...this.renderJobs.values()].map((j) => basename(j.file)), ...[...this.films.values()].map((f) => basename(f.shoot.order.file))])
    let n = 1
    const name = (): string => `${base}-${String(n).padStart(2, "0")}${ext}`
    while (taken.has(name())) n++
    return join(dir, name())
  }

  /** Desde dónde se oye la escena: su cámara, esté donde esté en cada segundo. Sin cámara, sin sitio. */
  private earIn(state: State): (t: number) => Eye | null {
    const { camera } = state.scene
    return (t) => { const s = stateAtTime(state, t), o = camera ? s.objects.get(camera) : undefined; return o?.camera ? eyeOf(s, o, aspectOf(s, o)) : null }
  }

  /** Los objetos que se piden, por su id o por su nombre tal como se escribió. */
  private asked(list: unknown): string[] | undefined {
    const all = this.doc.state.objects
    return list === undefined ? undefined : [...new Set((Array.isArray(list) ? list : [list]).flatMap((id) => expandIds(String(id), all) ?? [idOf(all, String(id))]))]
  }

  /** Escena de prueba para ver un material aislado: una bola y un cubo biselado sobre el estudio por defecto. */
  private materialBall(id: string): State {
    const mat = this.doc.state.materials.get(idOf(this.doc.state.materials, id))
    if (!mat) {
      const ids = [...this.doc.state.materials.keys()]
      throw new KultureError("not_found", `No existe el material "${id}".`, { path: "material", hint: `Materiales: ${ids.join(", ")}.${suggest(id, ids)}` })
    }
    const tmp = new Document("bola")
    const r = execute(tmp, {
      agent: "kulture",
      ops: [
        { op: "mesh.sphere", name: "bola", radius: 0.08, segments: 64, rings: 32, at: [-0.095, 0, 0.08], smooth: 180 },
        { op: "mesh.box", name: "cubo", size: 0.13, at: [0.095, 0.01, 0.065], rotate: [0, 0, 28] },
        { op: "mesh.bevel", target: "cubo", width: 0.008, segments: 3 },
      ],
    })
    if (!r.ok) throw new KultureError("internal", "No se pudo montar la escena de prueba del material.", { hint: JSON.stringify(r.error).slice(0, 300) })
    const objects = new Map(tmp.state.objects)
    for (const [k, o] of objects) objects.set(k, { ...o, materials: [mat.id] })
    return { objects, materials: new Map([...tmp.state.materials, [mat.id, mat]]), scene: tmp.state.scene }
  }

  /**
   * Ruta de un archivo de proyecto, exportación o render. Siempre dentro de proyectos/: un agente (o una petición
   * que no debería haber llegado) no puede leer ni escribir en otro sitio del disco.
   */
  path(file: string | undefined, fallback: string): string {
    const f = file && typeof file === "string" ? file : fallback
    const dir = resolve(join(this.root, "proyectos"))
    const full = isAbsolute(f) ? resolve(f) : resolve(dir, f)
    const rel = relative(dir, full)
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new KultureError("bad_path", `"${f}" queda fuera de la carpeta de proyectos de Kulture.`, {
        path: "file",
        hint: `Los archivos van dentro de ${dir}. Usa una ruta relativa ("mi-modelo.glb", "exportes/mesa.stl") y, si lo necesitas en otro sitio, cópialo después.`,
        example: { action: "export", format: "glb", file: "mesa.glb" },
      })
    // Windows no admite algunas letras ni algunos nombres, y su error no dice cuál es el problema
    const wrong = process.platform === "win32" ? rel.split(sep).find((s) => /[<>:"|?*\x00-\x1f]|[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) : undefined
    if (wrong !== undefined) {
      const mended = rel.split(sep).map((s) => s.replace(/[<>:"|?*\x00-\x1f]+/g, "-").replace(/[. ]+$/, "").replace(/^-+|-+(?=\.|$)/g, "").replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, "$1-1") || "sin-nombre").join("/")
      throw new KultureError("bad_path", `"${wrong}" no vale como nombre de archivo en Windows.`, { path: "file", hint: `No admite < > : " | ? * ni acabar en punto o espacio, y algunos nombres (con, aux, nul…) son del sistema. Por ejemplo: "${mended}".`, example: { file: mended } })
    }
    return full
  }

  /** Antes de cambiar de documento: si hay cambios sin guardar, se niega, o con `force` guarda una copia y sigue. */
  private guardUnsaved(req: Record<string, any>, action: string): string | undefined {
    const busy = req.force === true ? [] : this.claims.others(this.doc, this.agent(req.agent ?? "ia").name)
    if (busy.length)
      throw new KultureError("reserved", `En «${this.doc.name}» están trabajando ${busy.map((b) => `«${b.name}» (${b.reserved.join(", ")})`).join(" y ")}, y \`${action}\` les cambiaría el documento.`, {
        hint: "El documento abierto es el mismo para todos. Espera a que suelten lo suyo, o repite con force: true si te lo han pedido.",
      })
    if (!this.doc.isDirty()) return undefined
    if (req.force !== true)
      throw new KultureError("unsaved", `El documento «${this.doc.name}» tiene cambios sin guardar y \`${action}\` los perdería (no se puede deshacer).`, {
        hint: "Guárdalo antes con io { action: 'save' }, o repite con force: true: se guarda una copia en proyectos/autoguardado/ y se sigue.",
        example: { action, ...(action === "open" ? { file: req.file ?? "modelo.kulture.json" } : {}), force: true },
      })
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
    return saveProject(this.doc, this.path(`autoguardado/${this.doc.name}-${stamp}.kulture.json`, "")).file
  }

  /** El nombre de un proyecto, con su terminación. */
  private projectFile(file: unknown): string | undefined {
    return typeof file === "string" && file ? (/\.json$/i.test(file) ? file : `${file}.kulture.json`) : undefined
  }
  /** Dónde se guarda. Siempre con su extensión, para que la lista de proyectos lo encuentre; sin decir dónde, en el archivo del que salió. */
  saveAt(req: Record<string, any>): string {
    return this.path(this.projectFile(req.file) ?? this.homes.get(this.doc)?.file, `${this.doc.name}.kulture.json`)
  }
  /** El archivo que hay que leer para abrir lo que se pide. */
  toOpen(req: Record<string, any>): string {
    if (req.version === undefined) return this.path(req.file, "")
    return versionAt(this.root, this.path(this.projectFile(req.file), ""), req.version).path
  }

  /** Qué se pide a io, ya comprobado. */
  ioAction(req: Record<string, any>): string {
    const actions = ["save", "open", "new", "recover", "versions", "export", "capture", "library", "fetch"]
    const action = req.action
    if (!actions.includes(action)) throw new KultureError("bad_params", `Acción de archivo desconocida: "${action}".`, { path: "action", hint: `Acciones: ${actions.join(", ")}.${suggest(String(action), actions)}` })
    // Un parámetro que no existe se dice: `save { name }` guardaría con otro nombre sin que nadie se entere
    for (const k of Object.keys(req)) {
      const own = ["agent", "action", ...IO_PARAMS[action]], same = alsoCalled(k, own, req)
      if (!own.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "${k}" en io ${action}.${same ? ` Aquí se llama \`${same}\`.` : ""}`, { path: k, hint: `Parámetros de ${action}: ${IO_PARAMS[action].join(", ")}.${same ? "" : suggest(k, own)}` })
    }
    return action
  }
  /** Lo que se ve en unas piezas finas, pasado a imágenes sobre las UV de una ligera (src/tex/capture.ts), y la ligera, vestida con ellas. En tres pasos, porque el servidor da el de en medio, que es el largo, a un ayudante, y lo que cambia el documento lo hace él (Desk.io). */
  private captured(req: Record<string, any>, agent: Agent) {
    const first = this.captureFirst(req), made = first && this.do({ agent: agent.name, ...first }), { answer, dress } = this.captureImages(first ? this.captureNext(req, made as Record<string, any>) : req)
    return this.captureDone(answer, this.do({ agent: agent.name, ...dress }) as Record<string, any>, made as Record<string, any> | undefined)
  }
  /** Con `faces`, la ligera se saca aquí mismo de las finas: de la escultura al juego en una orden. Lo que hay que hacer para tenerla; sin `faces`, nada. */
  captureFirst(req: Record<string, any>): CaptureStep | undefined {
    askedToCapture(req)
    if (req.faces === undefined) return undefined
    const there = [...this.doc.state.objects.values()].find((o) => o.id === req.target || o.name === req.target)
    if (there) badCapture("target", `Ya hay un objeto "${there.id}", y con \`faces\` la ligera se hace nueva.`, "Dale otro nombre, bórralo antes, o quita `faces` para usar la que hay.")
    if (!CAPTURE_SIZES.includes(req.size ?? 2048)) badCapture("size", BAD_CAPTURE_SIZE)
    return { label: `Sacar "${req.target}" ligera`, ops: [{ op: "mesh.proxy", from: this.asked(req.from)!, name: req.target, faces: req.faces }] }
  }
  /** Lo que queda por pedir cuando la ligera ya está hecha. */
  captureNext(req: Record<string, any>, made: Record<string, any>): Record<string, any> {
    if (!made.ok) throw new KultureError(made.error.code, made.error.message, { ...(made.error.path ? { path: made.error.path } : {}), ...(made.error.hint ? { hint: made.error.hint } : {}) })
    // Lo que más se ha apartado la ligera, con holgura: si no, por ahí no encontraría a la fina
    const { id, moved } = made.results[0] as { id: string; moved?: { max: number } }
    return { ...req, faces: undefined, target: id, ...(req.reach === undefined && moved ? { reach: Math.max(2 * moved.max, 0.004 * Math.max(...boxSize(worldBox(this.doc.state, this.doc.state.objects.get(id)!)))) } : {}) }
  }
  /** La respuesta, con lo que haya dicho cada paso. */
  captureDone(answer: Record<string, any>, dressed: Record<string, any>, made?: Record<string, any>): Record<string, any> {
    const warnings = [...(made?.warnings ?? []), ...(answer.warnings ?? [])]
    return { ...answer, ...(dressed.ok ? {} : { dress: dressed.error }), ...(made ? { triangles: made.results[0].triangles } : {}), ...(warnings.length ? { warnings } : {}) }
  }
  /** Las imágenes, y lo que hay que hacer para que la ligera se quede puesta con ellas. No cambia el documento. */
  captureImages(req: Record<string, any>): { answer: Record<string, any>; dress: CaptureStep } {
    const bad = badCapture
    askedToCapture(req)
    const { state } = this.doc, low = state.objects.get(this.asked(req.target)![0])!, { size = 2048, cut = false, shade = 0.5 } = req, ids = this.asked(req.from)!, fine = [...new Set(ids.flatMap((id) => [id, ...descendants(state, id).map((o) => o.id)]))].map((id) => state.objects.get(id)!).filter((o) => o.kind === "mesh" && o.id !== low.id && evaluatedMesh(o).nf)
    if (low.kind !== "mesh" || !low.mesh) bad("target", `"${low.id}" no es una malla.`)
    if (!fine.length) bad("from", "Ahí no hay ninguna malla de la que copiar.")
    if (!CAPTURE_SIZES.includes(size)) bad("size", BAD_CAPTURE_SIZE)
    if (!(typeof shade === "number" && shade >= 0 && shade <= 1)) bad("shade", "`shade` es cuánto se oscurece lo hundido, de 0 a 1.")
    const uv = uvOf(low)
    if (!uv) bad("target", `"${low.id}" no tiene UV: no hay dónde poner las imágenes.`, `Antes, do { ops: [{ op: "uv.unwrap", target: "${low.id}" }] }.`)
    const box = worldBox(state, low), long = Math.max(...boxSize(box)), reach = req.reach ?? 0.02 * long
    if (!(typeof reach === "number" && reach > 0)) bad("reach", "`reach` son los metros que se busca por fuera y por dentro de la ligera.")
    const started = performance.now(), smooth = { ...low, smooth: 180 }, mesh = textureMesh(smooth), slots = (o: Obj) => slotMaterials(state, o)
    // Una uña o una tela leen su dibujo en la lámina extendida, pero se buscan donde están
    const high = fine.map((o) => { const tri = textureTriangles(o), real = hasPattern(o) ? shownTriangles(o) : undefined; return { corner: tri.corner, P: tri.P, N: tri.N, slot: tri.triMaterial, world: worldMatrix(state, o), prep: prepareTexture(state, o), ...(real ? { real: { corner: real.corner, P: real.P, N: real.N } } : {}) } })
    const got = captureLater().capture({ mesh, tri: hasPattern(smooth) ? shownTriangles(smooth) : textureTriangles(smooth), uv: uv!, world: worldMatrix(state, low) }, high, { size, reach, cut: !!cut, shade: shade > 0 ? 0.12 * long : 0, emits: fine.some((o) => mapsFor(slots(o)).includes("emissive")) })
    if (!(got.found > 0)) throw new KultureError("no_effect", `Alrededor de "${low.id}" no se ha encontrado nada de ${fine.map((o) => `"${o.id}"`).slice(0, 4).join(", ")}.`, { path: "from", hint: "Tienen que estar en el mismo sitio, una encima de otra; o sube `reach`." })
    // Lo hundido, algo más oscuro: en un juego no llega ahí la luz que rebota
    if (got.shade && shade > 0) for (let i = 0; i < got.shade.length; i++) { const k = 1 - shade * (1 - got.shade[i] / 255); for (let c = 0; c < 3; c++) got.color[i * 4 + c] = Math.round(got.color[i * 4 + c] * k) }
    const base = `${(typeof req.file === "string" && req.file ? req.file : `capturas/${low.id}`).replace(/\.png$/i, "")}`, files: Record<string, string> = {}, n = size * size, put = (kind: string, px: Uint8Array, channels: 1 | 3 | 4): void => { const file = this.path(`${base}-${kind}.png`, ""); mkdirSync(dirname(file), { recursive: true }); writeSafe(file, encodePNG(size, size, px, channels, "photo")); files[kind] = `${base}-${kind}.png` }
    const one = (from: Uint8Array, wide: number, at: number): Uint8Array => { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = from[i * wide + at]; return o }, rgb = (): Uint8Array => { const o = new Uint8Array(n * 3); for (let i = 0; i < n; i++) (o[i * 3] = got.color[i * 4]), (o[i * 3 + 1] = got.color[i * 4 + 1]), (o[i * 3 + 2] = got.color[i * 4 + 2]); return o }
    put("color", cut ? got.color : rgb(), cut ? 4 : 3)
    put("normal", got.normal, 3)
    put("roughness", one(got.matter, 2, 0), 1)
    put("metallic", one(got.matter, 2, 1), 1)
    if (got.emissive) put("emissive", got.emissive, 3)
    // La ligera se queda puesta con ellas, para mirarla y para exportarla
    const name = `${low.id}-captura`, photo = { color: files.color, normal: files.normal, roughness: files.roughness, metallic: files.metallic, project: "uv", size: 1, ...(cut ? { alpha: "cut" } : {}) }
    const dress = { label: `Pasar el detalle a ${low.id}`, ops: [...(state.materials.has(name) ? [] : [{ op: "material.create", name }]), { op: "material.update", id: name, layers: [{ name: "captura", set: { photo } }] }, { op: "material.assign", target: low.id, material: name }] }
    return { answer: { ok: true, target: low.id, from: fine.map((o) => o.id), size, files, material: name, found: Math.round(got.found * 1000) / 10, millimetresPerPixel: r3(got.texel * 1000), ms: Math.round(performance.now() - started), ...(got.found < 0.97 && !cut ? { warnings: [`Un ${Math.round((1 - got.found) * 100)} % de "${low.id}" no ha encontrado nada delante: sube \`reach\` (ahora ${r3(reach)} m) o acércala a la fina.`] } : {}) }, dress }
  }
  /** `loaded`: el documento que se abre, si ya se ha leído. `save`: con qué se guarda, si puede ir a su ritmo. */
  io(req: Record<string, any> = {}, loaded?: Document, save: typeof saveProject | typeof saveProjectSoon = saveProject) {
    const agent = this.agent(req.agent ?? "ia"), action = this.ioAction(req)
    if (action === "capture") return this.captured(req, agent)
    if (action === "library") return libraryLater().searchLibrary(join(this.root, "proyectos"), req)
    if (action === "fetch")
      return libraryLater().fetchAsset(join(this.root, "proyectos"), req).then((r) => {
        if (!r.already) this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Descargado «${r.name}» de Poly Haven` })
        return r
      })
    if (action === "recover") {
      const found = rescue(this.root, req, this.kept?.dir)
      if ("answer" in found) return found.answer
      const doc = loaded ?? recovered(found.dir, found.step), autosaved = this.guardUnsaved(req, "recover"), { file } = found.card
      // Nadie lo ha guardado todavía
      doc.savedSeq = -1
      doc.history[doc.cursor].label = `Recuperar «${doc.name}»`
      this.doc = doc
      if (file) this.homes.set(doc, { file, state: null })
      this.leaveOld()
      this.kept?.settledOne(found.dir)
      this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Recuperado «${doc.name}»` })
      this.emit({ type: "sync", reason: "open" })
      return { ok: true, document: doc.name, objects: doc.state.objects.size, ...(found.step ? { step: found.step, of: found.card.steps } : {}), ...(file ? { file } : {}), ...(autosaved ? { autosaved } : {}), note: `Aún no está guardado: io { action: 'save' }.${found.step && found.step < found.card.steps ? ` Los ${found.card.steps - found.step} pasos de después siguen en su diario: io { action: 'recover', id: '${found.id}' } abre el último.` : ""}` }
    }
    if (action === "versions") {
      const file = this.path(this.projectFile(req.file) ?? this.homes.get(this.doc)?.file, `${this.doc.name}.kulture.json`), all = versionsOf(this.root, file)
      return { ok: true, file, versions: all.map((v) => ({ version: v.version, saved: new Date(v.time).toLocaleString("es-ES"), bytes: v.bytes })), ...(all.length ? { hint: "io { action: 'open', file, version: 1 } abre la de antes de la última vez que se guardó.", example: { action: "open", file: basename(file), version: 1 } } : { note: "Se guarda una cada vez que se guarda encima." }) }
    }
    if (action === "save") {
      const file = this.saveAt(req)
      const warnings = this.strange(file)
      keepVersion(this.root, file)
      // Guardarlo con un nombre es ponerle ese nombre
      if (this.doc.name === UNNAMED) this.doc.name = titleOf(file)
      const { doc } = this, { state } = doc, made = save(doc, file), done = (r: Awaited<typeof made>) => {
        doc.markSaved()
        this.homes.set(doc, { file, state, stamp: statSync(file).mtimeMs })
        this.kept?.saved()
        this.emit({ type: "file", kind: "save", agent: agent.name, color: agent.color, label: `Guardado ${r.file}` })
        return { ok: true, document: doc.name, ...r, ...(warnings.length ? { warnings } : {}) }
      }
      return made instanceof Promise ? made.then(done) : done(made)
    }
    if (action === "open") {
      if (!req.file) throw new KultureError("bad_params", "`open` necesita `file`.", { path: "file" })
      const file = this.toOpen(req), doc = loaded ?? loadProject(file)
      const autosaved = this.guardUnsaved(req, "open")
      this.doc = doc
      // Una copia o una versión de antes no es su sitio: al guardar va al del proyecto
      const own = this.path(this.projectFile(req.file), "")
      if (!relative(join(this.root, "proyectos"), own).startsWith("autoguardado")) this.homes.set(doc, { file: own, state: req.version === undefined ? doc.state : null, stamp: statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? 0 })
      this.leaveOld()
      this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Abierto ${req.file}` })
      this.emit({ type: "sync", reason: "open" })
      return { ok: true, document: this.doc.name, objects: this.doc.state.objects.size, ...(autosaved ? { autosaved } : {}) }
    }
    if (action === "new") {
      const autosaved = this.guardUnsaved(req, "new")
      this.doc = new Document(typeof req.name === "string" && req.name ? req.name : UNNAMED)
      this.leaveOld()
      this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Documento nuevo «${this.doc.name}»` })
      this.emit({ type: "sync", reason: "new" })
      return { ok: true, document: this.doc.name, ...(autosaved ? { autosaved } : {}) }
    }
    const formats = ["glb", "gltf", "fbx", "usdz", "obj", "stl", "3mf", "ply", "bvh", "svg", "vdb", "wav"], tail = typeof req.file === "string" ? extname(req.file).slice(1).toLowerCase() : ""
    const format = req.format ?? (tail || "glb")
    if (!formats.includes(format)) throw new KultureError("bad_params", `Formato desconocido: "${format}".`, { path: "format", hint: /^(mp4|mov|avi|webm|mkv|gif|video|vídeo)$/i.test(format) ? "Un vídeo se hace con render { video: true }. help { topic: 'video' }." : `Formatos: ${formats.join(", ")}.` })
    // Siempre con su terminación: sin ella, siete formatos acababan uno encima de otro
    if (tail !== format && formats.includes(tail)) throw new KultureError("bad_params", `"${req.file}" acaba en .${tail} y \`format\` dice ${format}.`, { path: "file", hint: "Quita uno de los dos: con el nombre basta, y sin terminación se le pone la del formato.", example: { action: "export", file: String(req.file).slice(0, -tail.length) + format } })
    const file = this.path(typeof req.file === "string" && req.file && tail !== format ? `${req.file}.${format}` : req.file, `${this.doc.name}.${format}`), replaced = existsSync(file) ? { replaced: true } : {}
    if (format === "wav") {
      // Lo que dure la escena, y lo que falte para que acabe de sonar
      const now = this.doc.state, to = Math.max(1, timeLength(now), trackLater().soundsUntil(now)), t = trackLater().soundtrack(now, { from: 0, to, eye: this.earIn(now) })
      if (!t) throw new KultureError("no_effect", "En la escena no suena nada.", { path: "format", hint: "sound.add o sound.foley." })
      writeSafe(file, writeWAV({ rate: RATE, channels: t.channels }))
      this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Exportado ${file}` })
      return { ok: true, format, file, ...replaced, seconds: r3(t.seconds), sounds: t.sounds.map((x) => x.id), loudness: r3(t.lufs), ...(t.warnings.length ? { warnings: t.warnings } : {}) }
    }
    const written = <T extends { file: string }>(r: T): Record<string, unknown> => { this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Exportado ${r.file}` }); return { ok: true, format, ...r, ...replaced } }
    if (format === "svg") {
      const { state } = this.doc, ids = this.asked(req.objects)
      return import("./io/svg-out.ts").then(({ exportSVG }) => written(exportSVG(state, file, ids, req.view)))
    }
    if (format === "vdb") {
      const { state } = this.doc, ids = req.objects === undefined || req.objects === null ? undefined : this.asked(req.objects)
      return import("./io/vdb-out.ts").then(({ exportVDB }) => written(exportVDB(state, file, ids)))
    }
    if (format === "bvh") {
      const { state } = this.doc, ids = this.asked(req.objects)
      return import("./io/moves.ts").then(({ exportBVH }) => written(exportBVH(state, file, ids, { clip: req.clip, fps: req.fps }, bvhOut().bvhText)))
    }
    // Como se ve: con sus reglas y sus cuentas puestas. Y si va a llevar el movimiento, lo que cambia de malla, en formas clave
    const now = atRest(this.doc.state), ids = req.objects === undefined || req.objects === null ? undefined : this.asked(req.objects), inFilm = ["glb", "fbx", "usdz"].includes(format) && [...now.objects.values()].some((o) => o.motion) ? unrolled(now, ids, typeof req.fps === "number" ? req.fps : 30) : null, state = inFilm?.state ?? now
    if (ids && !ids.length) throw new KultureError("bad_params", "`objects` está vacío: sin él se exporta todo lo que se ve.", { path: "objects" })
    const hidden = (ids ?? []).filter((id) => !isShown(state, getObject(state, id)))
    // Un GLB lleva la escena en movimiento: también lo que ahora no se ve y aparece después
    const web = format === "glb" || format === "gltf", rich = web || format === "fbx" || format === "usdz", shapes = drawable(state, ids, rich)
    const strands = format === "obj" ? strandsOBJ(state, ids) : [], bare = !shapes.length && (strands.length > 0 || (web || format === "fbx") && drawable(state, ids, true, ["rig", "camera", "light"]).length > 0)
    if (ids && !shapes.length && !bare) throw new KultureError("no_effect", `No hay ninguna malla que exportar en ${ids.map((id) => `"${id}"`).join(", ")}.`, { path: "objects", hint: `Mallas a la vista: ${drawable(state).slice(0, 40).map((o) => o.id).join(", ") || "(ninguna)"}.` })
    // Lo que flota en el aire no tiene malla, y estos formatos no lo admiten
    const air = [...state.objects.values()].filter((o) => o.volume && isShown(state, o) && (!ids || ids.includes(o.id))).map((o) => `"${o.id}"`), lines = format === "obj" ? [] : [...state.objects.values()].filter((o) => o.curve && isShown(state, o) && (!ids || ids.includes(o.id))).map((o) => `"${o.id}"`)
    const lost = [...(inFilm?.lost ?? []), ...(hidden.length ? [`${hidden.map((id) => `"${id}"`).join(", ")} ${hidden.length > 1 ? "estaban ocultos y se han exportado" : "estaba oculto y se ha exportado"} porque lo pides por su nombre.`] : []),
      ...(air.length ? [`${air.slice(0, 8).join(", ")} no ${air.length > 1 ? "van" : "va"} en el archivo: ${format.toUpperCase()} no lleva humo, nubes ni fuego. Aparte, con format: "vdb".`] : []),
      ...(lines.length ? [`${lines.slice(0, 8).join(", ")} no ${lines.length > 1 ? "van" : "va"} en el archivo: ${lines.length > 1 ? "son curvas" : "es una curva"}, sin grosor. Para que ${lines.length > 1 ? "vayan" : "vaya"}, haz un tubo con ${lines.length > 1 ? "cada una" : "ella"}: mesh.tube { path: { curve } }.`] : [])]
    const done = <T extends { file: string }>(r: T, extra: Record<string, unknown> = {}): Record<string, unknown> => {
      this.emit({ type: "file", agent: agent.name, color: agent.color, label: `Exportado ${r.file}` })
      return { ok: true, format, ...r, ...replaced, ...extra, ...(lost.length ? { warnings: lost } : {}) }
    }
    const compress = req.compress === true ? "meshopt" as const : (req.compress ?? false) as false | "meshopt" | "draco"
    if (![false, "meshopt", "draco"].includes(compress) || (compress && !web)) throw new KultureError("bad_params", web ? '`compress` es "meshopt" (o true): mallas y animaciones, rápido de abrir; o "draco": solo las mallas, la mitad de grandes que con meshopt y más lento.' : `\`compress\` es para glb y gltf: ${format.toUpperCase()} va siempre como va.`, { path: "compress", received: req.compress, example: { action: "export", file: "escena.glb", compress: true } })
    if (req.variants !== undefined && !web) this.dressed(state, shapes, req.variants, web)
    if (req.attributes !== undefined && (format !== "ply" || typeof req.attributes !== "boolean")) throw new KultureError("bad_params", "`attributes` es para ply, true o false: con las normales, las UV, las marcas y los demás juegos de color de cada vértice.", { path: "attributes", received: req.attributes, example: { action: "export", file: "escaneo.ply", attributes: true } })
    const dressed = !rich && drawable(state, ids).some((o) => isTextured(state, o))
    if (!rich && !shapes.length && !bare) throw new KultureError("no_effect", "No hay ninguna malla visible que exportar.")
    if (format === "stl" || format === "3mf") return done(format === "stl" ? meshOut().writeSTL(file, shapesSTL(state, shapes)) : export3MF(state, file, ids), dressed ? { note: `El formato ${format} no lleva texturas: para conservarlas, exporta a glb.` } : {})
    if (format === "ply") { const { shapes: list, face } = shapesPLY(state, shapes, !!req.attributes); return done(meshOut().writePLY(file, list, face), dressed ? { note: "Los colores van en los vértices: lo fino de una foto se pierde donde la malla tiene pocos. Para conservarlo, exporta a glb." } : {}) }
    const told = format === "fbx" ? { told: (g: Gltf) => fbxOut().gltfToFBX(g, this.doc.name), solid: true } : format === "usdz" ? { told: usdOut().gltfToUSDZ } : {}, known = [256, 512, 1024, 2048, 4096]
    // Un número, o por piezas: { "casa*": 2048, mesa: 4096, resto: 1024 }
    const perPiece = req.textureSize && typeof req.textureSize === "object" && !Array.isArray(req.textureSize) ? (req.textureSize as Record<string, unknown>) : null, size = req.textureSize === undefined ? 1024 : Number(perPiece ? perPiece.resto ?? 1024 : req.textureSize), fixed = new Map<string, number>()
    if (perPiece) for (const [who, px] of Object.entries(perPiece)) if (who !== "resto") { if (!known.includes(px as number)) throw new KultureError("bad_params", `\`textureSize["${who}"]\` debe ser uno de: ${known.join(", ")}.`, { path: `textureSize.${who}`, received: px }); for (const id of this.asked([who])!) for (const x of [id, ...descendants(state, id).map((o) => o.id)]) fixed.set(x, px as number) }
    if (!known.includes(size)) throw new KultureError("bad_params", `\`textureSize\` debe ser uno de: ${known.join(", ")}.`, { path: "textureSize", received: req.textureSize, hint: "Es el lado en píxeles de la imagen de la pieza más grande; las demás reciben menos según su tamaño. Por piezas: { \"casa*\": 2048, mesa: 4096, resto: 1024 }." })
    const fps = req.fps === undefined ? 30 : req.fps, lights = req.lights ?? false
    if (typeof fps !== "number" || !(fps >= 1 && fps <= 120)) throw new KultureError("bad_params", "`fps` es cuántas veces por segundo se mira lo que se mueve: de 1 a 120 (30 si no se dice).", { path: "fps", received: req.fps, example: { action: "export", format: "glb", fps: 60 } })
    if (typeof lights !== "boolean") throw new KultureError("bad_params", "`lights` es true o false: si las luces van en el archivo.", { path: "lights", received: req.lights, example: { action: "export", format: "glb", lights: true } })
    // Un OBJ, con lo mismo horneado que un GLB, pero quieto
    const plainly = (list?: ReadonlyMap<string, ExportTexture>) => { const { shapes: S, paints } = shapesOBJ(state, shapes, basename(file).replace(/\.obj$/i, ""), list); return meshOut().writeOBJ(file, S, paints, strands) }
    const lamps = rich ? [...state.objects.values()].filter((o) => o.light && isShown(state, o)).length : 0, dark = lamps && !lights && !ids ? `${lamps > 1 ? `Las ${lamps} luces no van` : "La luz no va"} en el archivo, porque casi todo lo que abre un GLB pone las suyas. Con lights: true, sí.` : ""
    const wrote = ({ lost: more, ...r }: GlbMade, extra: Record<string, unknown> = {}) => {
      lost.push(...more)
      const note = [extra.note, dark].filter((x) => x).join(" ")
      return done(r, { ...extra, ...(note ? { note } : {}) })
    }
    const others = req.variants === undefined ? new Map<string, State>() : this.dressed(state, shapes, req.variants, web), dressing = new Set([...others.values()].flatMap((s) => shapes.filter((o) => s.objects.get(o.id) !== o).map((o) => o.id)))
    // En un GLB, lo que solo lleva colores en los vértices los lleva en los vértices
    const textured = req.textures === false ? [] : shapes.filter((o) => isTextured(state, o) && !(format === "obj" ? isEvenlyTinted(state, o) : web && !dressing.has(o.id) && isTintedOnly(state, o)))
    const worn = [...others].map(([name, s]) => ({ name, s, list: req.textures === false ? [] : shapes.filter((o) => dressing.has(o.id) && isTextured(s, s.objects.get(o.id)!)).map((o) => s.objects.get(o.id)!) }))
    const varied = (made: ReadonlyMap<string, ExportTexture>[] = []): Partial<GlbOptions> => (others.size ? { variants: new Map(worn.map(({ name, s }, i) => [name, { materials: new Map([...dressing].map((id) => { const o = s.objects.get(id)!; return [id, o.materials.length ? o.materials : ["default"]] as const })), textures: made[i] ?? new Map() }])) } : {})
    if (format === "obj" && !textured.length) return done(plainly())
    if (typeof (req.uv ?? false) !== "boolean" || (req.uv && !web)) throw new KultureError("bad_params", web ? "`uv` es true o false." : "`uv` es para glb y gltf: los demás llevan las que tenga la pieza.", { path: "uv", example: { action: "export", file: "casa.gltf", uv: true } })
    const laying = req.uv ? { uv: (o: Obj) => atlasOf(textureMesh(o), textureTriangles(o)).uv } : {}
    if (!textured.length && !worn.some((w) => w.list.length)) return wrote(glb().exportGLB(state, file, { ids, fps, lights, compress, ...laying, ...varied(), at: inFilm?.at, ...told }))
    // Con texturas hay que hornear: se hace en hilos aparte y la exportación devuelve una promesa.
    // El estado es el de ahora (es inmutable): lo que se modele mientras tanto no entra.
    const images = (state: State, textured: Obj[]): Promise<(readonly [string, ExportTexture])[]> => {
    const models = textureModels(state, textured), sizes = textureSizes(state, size, [...new Set([...textured, ...models.values()])])
    return Promise.all(
      textured.map(async (own) => {
        const o = models.get(own.id)!
        const key = textureInfo(state, o)!.key, px = fixed.get(own.id) ?? sizes.get(o.id) ?? size
        const atlas = atlasOf(textureMesh(o), textureTriangles(o))
        const baked = await this.baker.bake(`${key}:${px}:glb`, () => bakeInput(state, o, px, true))
        // glTF no admite aclarar: la textura es la de la más clara de cada color
        const tone = toneOver(state, own, o)?.map((v) => Math.min(1, v)) as [number, number, number] | undefined
        return [own.id, { key: `${key}-${px}`, baked, uv: atlas.uv, tangent: atlas.tangent, ...(tone ? { tone } : {}) }] as const
      }),
    )
    }
    return Promise.all([images(state, textured), ...worn.map(({ s, list }) => images(s, list))]).then(([list, ...more]) =>
      format === "obj" ? done(plainly(new Map(list)), { textures: { objects: list.length, sets: new Set(list.map(([, t]) => t.key)).size, largest: Math.max(...list.map(([, t]) => t.baked.size)) }, note: "Las imágenes van al lado, y el .mtl las nombra." }) : wrote(glb().exportGLB(state, file, { ids, textures: new Map(list), fps, lights, compress, ...laying, ...varied(more.map((l) => new Map(l))), at: inFilm?.at, ...told }), {
        textures: { objects: list.length, sets: new Set([list, ...more].flat().map(([, t]) => t.key)).size, largest: Math.max(...[list, ...more].flat().map(([, t]) => t.baked.size)), maps: [...new Set([list, ...more].flat().flatMap(([, t]) => Object.keys(t.baked.maps)))] },
        note: `Las imágenes van ${format === "gltf" ? "al lado" : "dentro"} del archivo, con sus UV y sus tangentes. El relieve viaja como mapa de normales.`,
      }),
    )
  }

  /** La escena como se vería con otros materiales: { nombre: { objeto, grupo o material: otro material } }. */
  private dressed(state: State, shapes: readonly Obj[], given: unknown, web: boolean): Map<string, State> {
    const example = { action: "export", file: "silla.glb", variants: { nogal: { silla: "madera-oscura" }, roja: { "madera-clara": "laca-roja" } } }
    const bad = (message: string, path: string, hint?: string): never => { throw new KultureError("bad_params", message, { path, example, ...(hint ? { hint } : {}) }) }
    if (!web) bad("`variants` es para glb y gltf: los demás formatos no llevan variantes.", "variants")
    if (!given || typeof given !== "object" || Array.isArray(given) || !Object.keys(given).length) bad("`variants` es un objeto: por cada variante, qué lleva cada cosa.", "variants")
    const out = new Map<string, State>()
    for (const [name, swaps] of Object.entries(given as object)) {
      const path = `variants.${name}`, objects = new Map(state.objects)
      if (!swaps || typeof swaps !== "object" || Array.isArray(swaps) || !Object.keys(swaps).length) bad(`\`${path}\` dice qué material se pone a qué: { "silla": "madera-oscura" }.`, path)
      for (const [what, to] of Object.entries(swaps as Record<string, unknown>)) {
        if (typeof to !== "string" || !state.materials.has(to)) bad(`No hay ningún material "${String(to)}".`, `${path}.${what}`, `Hay: ${[...state.materials.keys()].slice(0, 40).join(", ")}.${suggest(String(to), [...state.materials.keys()])}`)
        // Un objeto (con lo que cuelga de él), o el material que se cambia
        const own = state.objects.has(what) ? new Set([what, ...descendants(state, what).map((o) => o.id)]) : null
        if (!own && !state.materials.has(what)) bad(`"${what}" no es ni un objeto ni un material.`, `${path}.${what}`, suggest(what, [...state.objects.keys(), ...state.materials.keys()]).trim() || undefined)
        for (const s of shapes) {
          const o = objects.get(s.id)!, had = o.materials.length ? o.materials : ["default"], materials = own ? (own.has(o.id) ? [...had.map(() => to as string)] : had) : had.map((m) => (m === what ? (to as string) : m))
          if (materials.some((m, i) => m !== had[i])) objects.set(o.id, { ...o, materials })
        }
      }
      out.set(name, { ...state, objects })
    }
    return out
  }

  session(req: Record<string, any> = {}) {
    const known = ["agent", "reserve", "release", "why"], extra = Object.keys(req).find((k) => !known.includes(k))
    if (extra) throw new KultureError("bad_params", `Parámetro desconocido "${extra}" en session.`, { path: extra, hint: `Lleva \`agent\` (tu nombre, corto y único) y, si quieres, \`reserve\`, \`release\` y \`why\`.${suggest(extra, known)}`, example: { agent: "escultor", reserve: ["personaje"], why: "le hago las manos" } })
    const a = this.agent(req.agent ?? "ia"), change = req.reserve !== undefined || req.release !== undefined
    if (req.why !== undefined && typeof req.why !== "string") throw new KultureError("bad_params", "`why` es un texto corto que acompaña a `reserve`: para qué lo quieres.", { path: "why", example: { reserve: ["personaje"], why: "le hago las manos" } })
    const named = (list: unknown, path: string): string[] => {
      const ids = this.asked(list)!
      if (!ids.length) throw new KultureError("bad_params", `\`${path}\` está vacío.`, { path, example: { [path]: ["personaje"] } })
      return ids.map((id) => getObject(this.doc.state, id).id)
    }
    // Primero se suelta: cambiar una cosa por otra es una sola llamada
    if (req.release !== undefined && req.release !== false) this.claims.drop(this.doc, a.name, req.release === true ? undefined : this.asked(req.release))
    if (req.reserve !== undefined) this.claims.take(this.doc, a.name, named(req.reserve, "reserve"), req.why?.slice(0, 80))
    if (change) this.emit({ type: "agent", agent: this.card(a) })
    const reserved = this.claims.of(this.doc, a.name), held = new Map(this.claims.others(this.doc, a.name).map(({ name, ...h }) => [name, h]))
    return {
      agent: a.name,
      color: a.color,
      shape: a.shape,
      document: this.doc.name,
      objects: this.doc.state.objects.size,
      ...(reserved.length ? { reserved } : {}),
      others: [...this.agents.values()].filter((x) => x.name !== a.name && (held.has(x.name) || Date.now() - x.lastSeen < 120_000)).map((x) => ({ name: x.name, ...held.get(x.name) })),
      ...(change ? {} : { conventions: CONVENTIONS }),
    }
  }
  /** Lo que el visor sabe de un agente. */
  /** Quién está aquí ahora y qué hace, para quien mire desde otro Kulture. */
  faces(): { name: string; color: string; shape: string; current: string | null }[] {
    return [...this.agents.values()].filter((a) => a.name !== "kulture" && this.present(a)).map(({ name, color, shape, current }) => ({ name, color, shape, current }))
  }
  private card = (a: Agent) => ({ ...a, holds: this.claims.of(this.doc, a.name), here: this.present(a) })

  /** Dos programas iguales llegan con el mismo nombre, el de su cliente: el segundo se llama «claude-code-2», y cada uno deshace y reserva lo suyo. */
  private clients = new Map<string, string>()
  nameFor(name: string, client: string): string {
    const known = this.clients.get(client)
    if (known) return known
    let own = name.slice(0, 36)
    for (let n = 2; this.present(this.agents.get(own)); n++) own = `${name.slice(0, 36)}-${n}`
    this.clients.set(client, own)
    return own
  }
  /** Un programa se cierra: suelta lo suyo, y su nombre queda libre para cuando vuelva. */
  leave(client: string, name?: unknown): void {
    const a = this.agents.get(this.clients.get(client) ?? String(name ?? ""))
    this.clients.delete(client)
    if (!a) return
    a.lastSeen = 0
    a.heard = undefined
    this.claims.drop(this.doc, a.name)
    this.tellPresence(a)
  }

  // ------------------------------------------------------------------ para el visor

  /** Estado de un paso anterior del historial, para la repetición del visor. */
  viewStateAt(seq: number, doc = this.doc.uid, records?: Records) {
    const state = this.stateAt(seq, doc), all = records ?? this.records(state)
    return { document: this.doc.name, seq, length: timeLength(state), ...(all.bare ? { bare: true } : {}), objects: this.drawn(state, all), materials: [...state.materials.values()], scene: state.scene }
  }
  stateAt(seq: number, doc = this.doc.uid): State {
    const entry = doc === this.doc.uid ? this.doc.history.find((h) => h.seq === seq) : undefined
    if (!entry) throw new KultureError("not_found", `No hay ninguna entrada ${seq} en el historial.`)
    return entry.state
  }

  /** Un proyecto guardado, para mirarlo en el visor sin cambiar el documento con el que trabajan los agentes. */
  viewProject(file: string) {
    const { full, key } = this.projectAt(file), doc = this.looked.get(key) ?? loadProject(full)
    return this.viewDocument(file, key, doc, this.records(doc.state))
  }
  /** Dónde está un proyecto, y una clave que cambia si cambia el archivo. */
  projectAt(file: string): { full: string; key: string } {
    const full = this.path(file, "")
    if (!full.endsWith(".kulture.json") || !existsSync(full)) throw new KultureError("not_found", `No existe el proyecto "${file}".`, { path: "file", hint: `Proyectos: ${this.shelf.list().projects.slice(0, 30).map((p) => p.file).join(", ") || "(ninguno)"}.` })
    return { full, key: `${full}|${statSync(full).mtimeMs}` }
  }
  viewDocument(file: string, key: string, doc: { name: string; state: State }, records: Records) {
    this.looked.delete(key)
    this.looked.set(key, doc)
    // El de antes se guarda por si se vuelve a él, si no pesa mucho
    for (const [old, { state }] of [...this.looked].slice(0, -1)) if (this.looked.size > 2 || weightOf(state) > 100e6) this.looked.delete(old)
    this.leaveOld()
    const { state } = doc
    return { document: doc.name, project: file, length: timeLength(state), ...(records.bare ? { bare: true } : {}), objects: this.drawn(state, records), materials: [...state.materials.values()], scene: state.scene }
  }

  /** Lo que hay guardado, y qué documento está abierto ahora. */
  viewShelf() {
    return { document: this.doc.name, ...this.shelf.list([this.doc.name]) }
  }

  /** Dónde está un vídeo de proyectos/; null si no existe. */
  viewVideo(file: string): string | null {
    const full = this.path(file, "")
    if (!/\.mp4$/i.test(full)) throw new KultureError("bad_params", `"${file}" no es un vídeo.`, { path: "file" })
    return existsSync(full) ? full : null
  }

  /** Una imagen de proyectos/, entera o (con `width`) en miniatura; de un proyecto o de un vídeo, su portada. */
  async viewPicture(file: string, width?: number): Promise<{ data: Buffer; type: string } | null> {
    const full = this.path(file, ""), project = full.endsWith(".kulture.json"), video = /\.mp4$/i.test(full)
    if (!project && !video && !READABLE.test(full)) throw new KultureError("bad_params", `"${file}" no es una imagen ni un proyecto.`, { path: "file" })
    if (!existsSync(full)) return null
    // Lo que un navegador no sabe enseñar, en PNG
    const plain = /\.(png|jpe?g|webp)$/i.test(full)
    if (project || video || width || !plain) {
      const png = await this.shelf.thumb(full, Math.round(Math.min(plain || video || project ? 1024 : 2048, Math.max(64, width || (plain || video || project ? 420 : 2048)))))
      return png && { data: png, type: "image/png" }
    }
    return { data: readFileSync(full), type: /\.png$/i.test(full) ? "image/png" : /\.webp$/i.test(full) ? "image/webp" : "image/jpeg" }
  }

  viewState(records?: Records) {
    const state = this.doc.state, all = records ?? this.records(state)
    return {
      engine: this.born,
      doc: this.doc.uid,
      document: this.doc.name,
      dirty: this.doc.isDirty(),
      seq: this.doc.history[this.doc.cursor].seq,
      length: timeLength(state),
      ...(all.bare ? { bare: true } : {}),
      objects: this.drawn(state, all),
      materials: [...state.materials.values()],
      scene: state.scene,
      render: this.lastRender,
      agents: [...this.agents.values()].map(this.card),
      history: this.doc.history.map((h, i) => ({ seq: h.seq, label: h.label, agent: h.agent, time: h.time, ops: h.ops.length, current: i === this.doc.cursor })),
      feed: this.feed,
      look: this.lastLook?.doc === this.doc.uid ? { id: this.lastLook.id, agent: this.lastLook.agent } : null,
    }
  }

  /** Abre la tarjeta gráfica y compila sus sombreadores en segundo plano, para que el primer render no espere. */
  async warmUp(): Promise<void> {
    try {
      const { openGpu } = await import("./gpu/device.ts")
      const gpu = await openGpu(this)
      if (!gpu) return
      const [{ warmUp }, { warmUpDenoiser }] = await Promise.all([import("./gpu/tracer.ts"), import("./gpu/denoise.ts")])
      await Promise.all([warmUp(gpu), warmUpDenoiser(gpu)])
      // Detrás, el de los vídeos, y lo que hace falta para la niebla y el humo, que casi ninguna escena lo pide lo primero
      await warmUp(gpu, { motion: true, stirs: true })
      await warmUp(gpu, { air: true })
    } catch {
      // Sin tarjeta se traza con el procesador, y el render lo dice en sus avisos
    }
  }

  /** Suelta lo que ha horneado para exportar: a un ayudante no se le va a pedir otra vez. */
  async forgetBakes(): Promise<void> {
    await this.baker.close()
    this.baker = new Baker()
  }

  /** ¿Hay una imagen o un vídeo a medias? */
  get busy(): boolean {
    return this.lastRender?.status === "running" || [...this.films.values()].some((f) => f.shoot.status === "running")
  }
  /** Suelta lo calculado (triángulos, cantos, árboles) y los restos: se rehace cuando haga falta. Con un render en marcha no hace nada, y dice false. */
  rest(): boolean {
    if (this.busy) return false
    forgetAll()
    forgetCommon()
    if (this.baker.idle) void this.forgetBakes()
    tidy()
    return true
  }

  /** Cierra los hilos de trabajo (horneado y render) y suelta la tarjeta. Para tests y para apagar limpio. */
  async close(): Promise<void> {
    writeKept(true)
    await this.kept?.close()
    this.kept = null
    await this.baker.close()
    await this.shelf.close()
    await restAhead()
    for (const f of this.films.values()) f.shoot.cancel()
    this.window?.drop()
    await this.renderer?.close()
    await (await import("./gpu/device.ts")).closeGpu(this)
  }

  /** Un objeto tal como era en una versión de su geometría, si aún se recuerda. */
  version(id: string, meshRev: number): { o: Obj; state: State } | undefined {
    const known = this.geometry.get(`${id}@${meshRev}`), o = known?.o ?? [...this.doc.state.objects.values()].find((x) => x.id === id && x.meshRev === meshRev)
    return o && { o, state: known?.state ?? this.doc.state }
  }

  /** Las UV del atlas de un objeto en una versión concreta de su geometría. */
  uvBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    if (!o || !o.mesh) return null
    return uvBytes(o)
  }

  /** Un mapa horneado (RGBA de 8 bits, filas de arriba abajo) de la textura con esa clave. Hornea en segundo plano. */
  async textureMap(key: string, map: string, size: number, input: (of: { obj: Obj; state: State }) => BakeInput | Promise<BakeInput> = ({ obj, state }) => bakeInput(state, obj, size)): Promise<{ data: Buffer; size: number; maxEmission: number; alpha: "opaque" | "mask" | "blend"; glass: boolean } | null> {
    const entry = this.texObjects.get(key)
    if (!entry || ![256, 512, 1024].includes(size)) return null
    const baked = await this.baker.bake(`${key}:${size}`, () => input(entry))
    const data = baked.maps[map as BakeMap]
    if (!data) return null
    return { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength), size, maxEmission: baked.maxEmission, alpha: baked.alpha, glass: baked.glass }
  }

  /** Lo que el navegador necesita para doblar él mismo una malla vinculada, o con gestos, al reproducir una animación. */
  skinBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    return o?.mesh && (!o.skin || o.skin.n === restMesh(o).nv) ? skinBytes(o) : null
  }

  /** Matrices de piel de una animación, fotograma a fotograma (16 por hueso, espacio del esqueleto). */
  clipBuffer(id: string, rev: number, clip: string, fps: number, at = this.version(id, rev)): Buffer | null {
    const o = at?.o, c = o?.rig?.clips[clip]
    if (!o?.rig || !c || !c.keys.length) return null
    const rate = Math.min(60, Math.max(1, Math.round(fps) || 30))
    const frames = Math.max(2, Math.round(c.duration * rate) + 1)
    const nb = o.rig.bones.length
    const out = new Float32Array(frames * nb * 16)
    for (let f = 0; f < frames; f++) out.set(skinMatrices(o.rig.bones, playPose(o.rig, c, (f / (frames - 1)) * c.duration)), f * nb * 16)
    // Y los pesos de los gestos de cada malla, fotograma a fotograma, en el orden de sus nombres
    const faces = skinnedBy(at!.state, id).flatMap((x) => { const m = morphsThrough(x); return m && Object.keys(m.keys).length ? [{ id: x.id, m: x.morphs!, names: Object.keys(m.keys) }] : [] }), row = faces.reduce((n, x) => n + x.names.length, 0)
    const weights = new Float32Array(frames * row)
    for (let f = 0; f < frames && row; f++) {
      let at = f * row
      for (const x of faces) {
        const { on } = morphsAt(x.m, x.id, o.rig, c, (f / (frames - 1)) * c.duration)
        for (const k of x.names) weights[at++] = on[k] ?? 0
      }
    }
    let header = Buffer.from(JSON.stringify({ frames, bones: nb, duration: c.duration, loop: c.loop, ...(row ? { morphs: faces.map((x) => ({ id: x.id, names: x.names })) } : {}) }))
    header = Buffer.concat([header, Buffer.alloc((4 - (header.length % 4)) % 4, 0x20)])
    const len = Buffer.alloc(4)
    len.writeUInt32LE(header.length, 0)
    return Buffer.concat([len, header, Buffer.from(out.buffer, out.byteOffset, out.byteLength), Buffer.from(weights.buffer, weights.byteOffset, weights.byteLength)])
  }

  /** La escena entera en movimiento, para que el visor la reproduzca (src/core/film.ts). null si está quieta. */
  filmBuffer(state: State, fps = 30): Buffer | null {
    const film = filmOf(state, Math.min(60, Math.max(1, Math.round(fps) || 30)))
    if (!film) return null
    const { data, shapes, extras, ...head } = film, made = shapes.map(shapeBytes)
    let at = data.byteLength
    // Las formas van detrás, cada una como la pide el visor de un objeto cualquiera: aquí, dónde empieza
    const forms = made.map((b) => [at, (at += b.length)][0])
    let header = Buffer.from(JSON.stringify({ ...head, ...(made.length ? { forms } : {}), ...(extras.length ? { extras } : {}), ...(state.scene.sounds.length ? { sound: true } : {}) }))
    header = Buffer.concat([header, Buffer.alloc((4 - (header.length % 4)) % 4, 0x20)])
    const len = Buffer.alloc(4)
    len.writeUInt32LE(header.length, 0)
    return Buffer.concat([len, header, Buffer.from(data.buffer, data.byteOffset, data.byteLength), ...made])
  }

  /** Una foto con los rótulos de ese segundo encima. */
  private written(png: Buffer, state: State, t: number): Buffer {
    const i = readImage(png), rgb = new Uint8Array(i.width * i.height * 3), k = i.channels
    if (k === 4) {
      const px = Uint8Array.from(i.data)
      titlesLater().titlesOf(state, i.width, i.height)?.draw(px, 4, t)
      return encodePNG(i.width, i.height, px, 4, "photo")
    }
    for (let p = 0, o = 0; o < rgb.length; p += k, o += 3) for (let c = 0; c < 3; c++) rgb[o + c] = i.data[p + (k > 2 ? c : 0)]
    titlesLater().titlesOf(state, i.width, i.height)?.draw(rgb, 3, t)
    return encodePNG(i.width, i.height, rgb, 3, "photo")
  }

  /** Lo que suena en la escena entera, en un WAV. null si no suena nada. */
  filmSound(state: State): Buffer | null {
    const t = trackLater().soundtrack(state, { from: 0, to: Math.max(0.1, timeLength(state)), eye: this.earIn(state) })
    return t && Buffer.from(writeWAV({ rate: RATE, channels: t.channels }))
  }

  /** Un volumen para el visor: su receta resuelta y su rejilla de densidad, un byte por celda. */
  airBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    if (!o?.volume) return null
    const v = o.volume, small = v.film && gasSmall().smallFilm(v), b = small ? null : bakeVolume(v)
    let header = Buffer.from(JSON.stringify({ ...(small ? small.head : { cells: b!.cells, sigma: b!.sigma }), size: v.size, color: v.color, glow: v.glow }))
    header = Buffer.concat([header, Buffer.alloc((4 - (header.length % 4)) % 4, 0x20)])
    const len = Buffer.alloc(4)
    len.writeUInt32LE(header.length, 0)
    return Buffer.concat([len, header, small ? small.data : b!.grid])
  }

  /** La película de un líquido, para el visor: de cada fotograma, sus vértices y sus cuadros, tal como se guardan. */
  flowBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    const film = o?.flow ? filmed(o.flow) : o?.morphs?.take && o.mesh ? takeFilm(o.morphs.take, o.mesh) : null
    if (!film) return null
    const { frames, lo, unit } = film, pad = (b: Buffer): Buffer => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]), raw = (a: Uint16Array | Uint32Array): Buffer => pad(Buffer.from(a.buffer, a.byteOffset, a.byteLength))
    const header = Buffer.from(JSON.stringify({ lo, unit, ...(film.groups ? { groups: film.groups } : {}), frames: frames.map(({ P, Q }, i) => [P.length / 3, i && Q === frames[i - 1].Q ? -1 : Q.length / 4, Q instanceof Uint32Array ? 4 : 2]) })), head = Buffer.concat([header, Buffer.alloc((4 - (header.length % 4)) % 4, 0x20)]), len = Buffer.alloc(4)
    len.writeUInt32LE(head.length, 0)
    // Las caras que se repiten van una vez
    return Buffer.concat([len, head, ...frames.flatMap(({ P, Q }, i) => (i && Q === frames[i - 1].Q ? [raw(P)] : [raw(P), raw(Q)]))])
  }

  /** Geometría de un objeto en una versión concreta, lista para WebGL. */
  geometryBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    if (!o || !o.mesh) return null
    return shapeBytes(o)
  }
  /** Sus aristas: solo se piden si se quiere ver la malla. */
  edgesBuffer(id: string, meshRev: number, o = this.version(id, meshRev)?.o): Buffer | null {
    return o?.mesh ? edgeBytes(o) : null
  }
}

/** ¿Pide `do` una imagen de cómo queda? */
export const wantsPicture = (req: DoRequest, result: Record<string, any>): boolean => result.ok && !!req.look && !req.dryRun && req.variants === undefined
export const pictureOf = (req: DoRequest): Record<string, any> => (typeof req.look === "object" ? req.look! : { view: "persp" })

/** Un solo encuadre para varios instantes: la unión de lo que se ve en cada uno (o de lo que se pide). */
function framing(states: readonly State[], focus: string[] | undefined): Box {
  let box = emptyBox()
  // Lo que no se mueve es el mismo objeto en todos: se mide una vez
  const seen = new Set<Obj>()
  for (const st of states) for (const o of st.objects.values()) {
    if (o.kind !== "mesh" || !isShown(st, o) || (focus && !focus.includes(o.id) && !(o.skin && focus.includes(o.skin.rig)) && !(o.parent && focus.some((f) => isUnder(st, o, f))))) continue
    if (seen.has(o) && !o.parent) continue
    seen.add(o)
    box = boxUnion(box, worldBox(st, o))
  }
  return box
}
/** Si aquello en lo que uno se fija se va de su sitio (alguien que anda), un encuadre por instante que va con él, todos del mismo tamaño; si no, null. */
function following(states: readonly State[], focus: string[], all: Box): Box[] | null {
  const each = states.map((st) => framing([st], focus))
  if (!boxValid(all) || !each.every(boxValid)) return null
  const half = [0, 1, 2].map((k) => Math.max(...each.map((b) => b.max[k] - b.min[k])) / 2) as Vec3, wide = Math.hypot(...half)
  if (Math.hypot(...boxSize(all)) / 2 < 1.5 * wide) return null
  return each.map((b) => { const c = boxCenter(b); return { min: v3.sub(c, half), max: v3.add(c, half) } })
}
function isUnder(state: State, o: Obj, ancestor: string): boolean {
  let p = o.parent, guard = 0
  while (p && guard++ < 256) {
    if (p === ancestor) return true
    p = state.objects.get(p)?.parent ?? null
  }
  return false
}

/** Un color multiplicado por un tono. */
function toned(hex: string, tone: readonly number[]): string {
  const c = new Float64Array(3)
  hexToLinear(hex, c)
  return `#${[0, 1, 2].map((k) => Math.round(255 * linearToSrgb(Math.min(1, c[k] * tone[k]))).toString(16).padStart(2, "0")).join("")}`
}

/** Qué parte de un fotograma está abierto el obturador. */
function shutterOf(v: unknown, usual: number): number {
  if (v === undefined || v === null) return usual
  if (typeof v === "boolean") return v ? 0.5 : 0
  if (typeof v !== "number" || !(v >= 0 && v <= 4)) throw new KultureError("bad_params", "`shutter` es cuánto rastro deja lo que se mueve: la parte de un fotograma (1/24 de segundo) que está abierto el obturador, de 0 (nítido) a 4.", { path: "shutter", received: v, example: { time: 1.2, shutter: 0.5 } })
  return v
}
/** La escena en un segundo y lo que se mueve mientras se hace la foto. */
function opened(state: State, time: number | null, shutter: number): { state: State; motion?: Shutter } {
  if (!shutter) return { state: time === null ? state : stateAtTime(state, time) }
  const half = shutter / 48, t = Math.max(half, time ?? half), at = (u: number): State => stateAtTime(state, t + (2 * u - 1) * half)
  return { state: at(0.5), motion: { from: at(0), to: at(1), at } }
}
/** Una foto movida sin animar nada: `moving` dice lo que hace cada cosa mientras el obturador está abierto, como en anim.tween. */
function inMotion(now: State, moving: unknown): { state: State; motion: Shutter } {
  const example = { moving: [{ target: "rueda", turn: 200, axis: "x" }, { target: "coche", move: [0, -0.4, 0] }] }
  if (!Array.isArray(moving) || !moving.length || !moving.every((m) => m && typeof m === "object" && !Array.isArray(m))) throw new KultureError("bad_params", "`moving` es una lista con lo que hace cada cosa mientras se hace la foto, como en anim.tween pero sin tiempos.", { path: "moving", received: moving, example })
  for (const m of moving) for (const k of ["start", "end", "duration", "loop", "repeat", "stagger", "op"]) if (k in m) throw new KultureError("bad_params", `En \`moving\` no va \`${k}\`: todo pasa a la vez, mientras el obturador está abierto.`, { path: `moving.${k}`, example })
  // Lo que ya estuviera animado, quieto como está ahora
  const parked: State = { ...now, objects: new Map([...now.objects].map(([id, o]) => [id, o.motion ? { ...o, motion: undefined } : o])), materials: new Map([...now.materials].map(([id, m]) => [id, footageHeld(m.motion ? { ...m, motion: undefined } : m)])) }
  const { answer, change } = attempt(parked, { ops: moving.map((m) => ({ ease: "linear", ...m, op: "anim.tween", start: 0, end: 1 })) } as BatchRequest)
  if (!answer.ok || !change) {
    const { code, message, ...rest } = answer.error as { code: string; message: string; path?: string }
    throw new KultureError(code, message, { ...rest, path: `moving${rest.path ? `.${rest.path}` : ""}`, example })
  }
  const at = (u: number): State => stateAtTime(change.state, u)
  return { state: at(0.5), motion: { from: at(0), to: at(1), at } }
}

/** Lee `noise`: cuánto ruido puede quedar en cada punto. true o "clean", el que ya no se nota. 0, sin mirarlo. */
function noiseOf(v: unknown): number {
  if (v === undefined || v === null || v === false) return 0
  if (v === true || v === "clean") return CLEAN
  if (typeof v !== "number" || !(v >= 0.002 && v <= 0.5)) throw new KultureError("bad_params", "`noise` es cuánto ruido puede quedar en un punto, de 0.002 a 0.5, o \"clean\": el que ya no se nota.", { path: "noise", received: v, hint: "0.01, muy exigente (deja lo mismo que un 0.02 de Blender); 0.02, limpio una vez quitado el ruido; 0.1, para ensayar.", example: { noise: "clean" } })
  return v
}
/** Lee un fondo: color, { top, bottom }, "environment" o "transparent". */
export function parseBackground(v: unknown): Background {
  if (v === "environment" || v === "transparent") return v
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const top = normalizeColor((v as any).top), bottom = normalizeColor((v as any).bottom)
    if (top && bottom) return { top, bottom }
  } else {
    const c = normalizeColor(v)
    if (c) return c
  }
  throw new KultureError("bad_params", "`background` no es un fondo válido.", {
    path: "background",
    received: v,
    hint: 'Un color ("#d9dce1", "navy"), un degradado { top, bottom }, "environment" (se ve el entorno) o "transparent". En render, también una foto: { image: "mesa.jpg" } o "photo", la de la cámara.',
    example: { background: { top: "#46566b", bottom: "#1b212b" } },
  })
}

const pct = (n: number) => Math.round(n * 1000) / 10

/** Escribe la imagen de un trabajo acabado, de la que ya se tiene el PNG. Devuelve lo que ocupa. */
/** Lo que mide una imagen como mucho, de ancho o de alto: lo que admite un archivo; y los bytes de película a partir de los que se hace a trozos. */
/** Terminaciones de imagen y de vídeo conocidas, se sepa o no escribirlas: con las demás, el punto es parte del nombre. */
const FOREIGN = /\.(png|jpe?g|jpe|webp|avif|heic|heif|jxl|jp2|j2k|jpx|tiff?|exr|hdr|bmp|tga|psd|psb|dds|dpx|cin|pfm|ppm|pgm|pnm|sgi|rgb|ico|svg|pdf|raw|dng|mp4|m4v|mov|avi|mkv|webm|gif)$/i
const WIDEST = 65535, LARGE = 2 ** 24 * 100
/** Los puntos de un dibujo a partir de los que se hace a trozos. */
const SHEET = 14e6
/** Las muestras que como mucho recibe un punto si se para cuando esté limpio. */
const MOST = 2048
/** Con lo que una capa pide su render: no es de fuera, y por eso no es una palabra. */
const TAKING = Symbol("capa")
/** Y con lo que se rueda una de las capas de un vídeo. */
const STRIP = Symbol("tira")
type Keeper = (job: string, file: string, png: Buffer) => Promise<number>
/** Los puntos de un PNG, siempre con su opacidad. */
function seen(png: Buffer): { width: number; height: number; hasAlpha: boolean; ev: number; eight: Uint8Array } {
  const { width, height, channels: k, data } = readImage(png), n = width * height, eight = new Uint8Array(n * 4)
  for (let i = 0, a = 0, b = 0; i < n; i++, a += k, b += 4) (eight[b] = data[a]), (eight[b + 1] = data[a + 1]), (eight[b + 2] = data[a + 2]), (eight[b + 3] = k === 4 ? data[a + 3] : 255)
  return { width, height, hasAlpha: k === 4, ev: 0, eight }
}

/** ¿Hay a la vista algún objeto que dé luz? */
const glowing = (state: State): boolean => [...state.objects.values()].some((o) => (o.kind === "mesh" || o.kind === "particles") && isShown(state, o) && slotMaterials(state, o).some((m) => (m.emissiveStrength ?? 0) > 0 || m.layers?.some((l) => (l.set.emissiveStrength ?? 0) > 0 || l.set.emissive !== undefined || (l.set.photo?.glow ?? 0) > 0)))

/** Lo que una IA necesita saber de un render sin mirarlo: números y avisos en claro. */
function renderInfo(state: State, o: RenderOutcome, meta?: { seq: number; camera: unknown; lights: number; air: object[]; packWarnings: string[]; time?: number; shutter?: number }) {
  const s = o.stats
  const warnings = [...(meta?.packWarnings ?? []), ...o.warnings]
  if (o.status === "running") warnings.push(`Sigue calculando: ${o.samples} de ${o.of} muestras. Pide el resultado con render { job: "${o.job}" }.`)
  if (o.truncated) warnings.push(`Cortado por tiempo: ${o.samples} de ${o.of} muestras. Sube maxSeconds o baja la calidad si quieres menos ruido.`)
  if (meta && meta.lights === 0 && !glowing(state)) warnings.push(state.scene.environment.strength > 0 ? "No hay luces en la escena: ilumina solo el entorno. light.rig o scene.studio montan unas en un paso." : "No hay nada que dé luz: ni luces, ni entorno (strength 0), ni materiales que brillen. light.rig o scene.studio montan unas luces en un paso.")
  if (o.samples > 0 && s.coverage < 0.08) warnings.push(`El sujeto ocupa solo el ${pct(s.coverage)} % de la imagen: acerca la cámara con camera.frame.`)
  if (s.coverage > 0 && s.luminance.mean < 0.1) warnings.push(`Imagen oscura (luminancia media ${Math.round(s.luminance.mean * 100) / 100}): sube la exposición con render { reuse: true, exposure: ${Math.round((s.exposure.ev + 1) * 10) / 10} } o da más luz.`)
  if (s.clipped > 0.05) warnings.push(`El ${pct(s.clipped)} % del sujeto está quemado: baja la exposición con render { reuse: true, exposure: ${Math.round((s.exposure.ev - 1) * 10) / 10} }.`)
  const seen = spotLines(state, o.objects, 40)
  if (o.status === "done" && s.noise > 0.03) warnings.push(`Queda ruido visible (${pct(s.noise)} %): usa quality "high" o más muestras.`)
  return {
    size: [o.width, o.height],
    ...(meta?.time !== undefined ? { time: meta.time } : {}),
    ...(meta?.shutter !== undefined ? { shutter: meta.shutter } : {}),
    samples: o.spread ? { mean: Math.round(o.spread.mean), most: o.samples, limit: o.of } : { done: o.samples, asked: o.of }, ...(o.spread ? { clean: `${pct(o.spread.clean)} %` } : {}),
    seconds: Math.round(o.seconds.total * 10) / 10,
    device: o.device.name,
    ...(o.raysPerSecond ? { raysPerSecond: Math.round(o.raysPerSecond) } : {}),
    exposure: { ev: Math.round(s.exposure.ev * 100) / 100, auto: s.exposure.auto },
    luminance: { mean: r3(s.luminance.mean), p5: r3(s.luminance.p5), p50: r3(s.luminance.p50), p95: r3(s.luminance.p95) },
    clipped: `${pct(s.clipped)} %`,
    dark: `${pct(s.dark)} %`,
    noise: `${pct(s.noise)} %`,
    subject: { coverage: `${pct(s.coverage)} %`, ...(s.subjectBox ? { px: s.subjectBox } : {}) },
    objects: [...seen.objects, ...(meta?.air ?? [])],
    ...(seen.more ? { more: seen.more } : {}),
    ...(meta ? { camera: meta.camera, lights: meta.lights, documentSeq: meta.seq } : {}),
    ...(o.error ? { error: o.error } : {}),
    ...(warnings.length ? { warnings } : {}),
  }
}

