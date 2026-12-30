// Materiales PBR (los mismos parámetros que glTF): color base, metal, rugosidad, emisión, opacidad y vidrio.
// Un material puede llevar además CAPAS procedurales: cada una cambia propiedades donde dice su máscara
// (ruido, celdas, cantos, huecos, regiones…). Así se hace una textura sin imágenes ni UV.
// Un objeto tiene ranuras de material y cada cara apunta a una ranura.

import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { DEFAULT_MATERIAL, type Material, slug, nextRev } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { paintAll } from "../core/live.ts"
import * as edit from "../mesh/edit.ts"
import { r3 } from "../math/vec.ts"
import { hexToLinear, linearToHex } from "../tex/color.ts"
import { HAS } from "../tex/photo.ts"
import { loadShown } from "../tex/reel.ts"
import { footageInfo, normalizeLayers, normalizeLayer, normalizeLayerSet, normalizeMask, normalizePieces, tallestOn } from "../tex/grammar.ts"
import { PRESETS, PRESET_ALIASES, PRESET_GROUPS, findPreset, fitColor, scalePreset } from "../tex/presets.ts"
import { textureTrouble, unseenLayers } from "../tex/prepare.ts"
import { EXTRA_DEFAULTS, EXTRA_KEYS, type Layer, type MaterialExtra } from "../tex/types.ts"
import { readLook } from "../draw/pens.ts"
import { pick, selectionFocus } from "./util.ts"
import { isPromised } from "../side/ahead.ts"
import { FORMATS } from "../io/image.ts"
import { lazily } from "../core/lazy.ts"

const contact = lazily(import.meta.url)<typeof import("../query/contact.ts")>("../query/contact.ts")

const props = {
  color: S.color('Color base: "#rrggbb", nombre (steel, gold, rust, bone...) o [r, g, b].', { optional: true }),
  metallic: S.num("Metal: 0 no metal, 1 metal.", { optional: true, min: 0, max: 1 }),
  roughness: S.num("Rugosidad: 0 espejo, 1 mate.", { optional: true, min: 0, max: 1 }),
  emissive: S.color("Color de la luz que emite.", { optional: true }),
  emissiveStrength: S.num("Intensidad de la emisión.", { optional: true, min: 0 }),
  opacity: S.num("Opacidad: 1 opaco, 0 invisible. Para vidrio usa `transmission`, no esto.", { optional: true, min: 0, max: 1 }),
  transmission: S.num("Vidrio: 0 opaco, 1 deja pasar la luz refractándola (el objeto debe ser un sólido cerrado).", { optional: true, min: 0, max: 1 }),
  ior: S.num("Índice de refracción: vidrio 1.5, agua 1.33, diamante 2.4.", { optional: true, min: 1, max: 4 }),
  attenuationColor: S.color("Vidrio o líquido con color: el color que queda tras recorrer `attenuationDistance` por dentro (más grueso = más oscuro).", { optional: true }),
  attenuationDistance: S.num("Metros que recorre la luz hasta quedarse en `attenuationColor` (0.1).", { optional: true, min: 1e-5 }),
  coat: S.num("Barniz transparente por encima (coche, madera lacada, fruta), 0..1.", { optional: true, min: 0, max: 1 }),
  coatRoughness: S.num("Rugosidad del barniz (0.05).", { optional: true, min: 0, max: 1 }),
  sheen: S.num("Pelusilla que brilla de canto: terciopelo, tela, polvo. 0..1.", { optional: true, min: 0, max: 1 }),
  sheenColor: S.color("Color de esa pelusilla (blanco).", { optional: true }),
  sheenRoughness: S.num("Rugosidad de la pelusilla (0.4; menos = más de canto).", { optional: true, min: 0, max: 1 }),
  translucency: S.num("Lámina fina que deja pasar luz difundida: cortinas, hojas, papel, pantallas de lámpara. 0..1.", { optional: true, min: 0, max: 1 }),
  subsurface: S.num("Luz que entra y se dispersa por dentro: piel, cera, mármol, leche. 0..1 (el objeto debe ser un sólido cerrado). En un líquido con transmission, lo turbio que es.", { optional: true, min: 0, max: 1 }),
  subsurfaceRadius: S.any("Cuánto avanza la luz por dentro, en metros: un número o [rojo, verde, azul]. Piel [0.004, 0.0015, 0.0008], cera 0.006, mármol 0.008; un líquido turbio, de 0.004 (agua con leche) a 0.2 (cerveza). El color sale el pedido aunque la pieza mida menos que esto.", { optional: true }),
  diffuseRoughness: S.num("Mate polvoriento y plano: yeso, barro, tela gruesa. 0..1.", { optional: true, min: 0, max: 1 }),
  anisotropy: S.num("Reflejo alargado de lo cepillado o tejido, 0..1. La dirección de las hebras va en `grain`.", { optional: true, min: 0, max: 1 }),
  grain: S.enum(["auto", "x", "y", "z", "around"], "Dirección de las hebras: auto = el lado largo del objeto (o de cada pieza, con `pieces`); around = en círculo alrededor de Z (torneado, fondo de cazo).", { optional: true }),
  hair: S.num("Es pelo: lo que lleve este material son hebras (hair.create, hair.groom), y la luz las atraviesa y sale teñida. Lo que se abre el brillo a lo ancho, 0..1: 0.3, el de una persona; `roughness`, a lo largo: 0.25. `color`, el de la melena entera.", { optional: true, min: 0, max: 1 }),
  film: S.num("Lámina fina que da colores según el ángulo (pompa, aceite, acero o titanio calentado, nácar): su grosor en nanómetros, de 100 a 800. Con una capa que la cambie por zonas salen las aguas.", { optional: true, min: 0, max: 1000 }),
  filmIor: S.num("Índice de esa lámina: agua y jabón 1.33, aceite 1.47, óxido de un metal 2.2.", { optional: true, min: 1.01, max: 3 }),
  dispersion: S.num("Vidrio que separa los colores, como un prisma: 0.36 el diamante, 0.6 el cristal tallado; más de 1, exagerado. Con `transmission`.", { optional: true, min: 0, max: 5 }),
  specular: S.num("Fuerza del reflejo de lo no metálico (1). Bájalo para telas y tierra muy mates.", { optional: true, min: 0, max: 1 }),
  pieces: S.any('De qué piezas está hecho: "parts" (cada parte suelta del mueble, con su veta), "object", o { by: "tiles", size: [largo, ancho], gap, vary, along } para tablas, losas y ladrillos. "none" lo quita. Ver help { topic: \'pieces\' }.', { optional: true }),
  photo: S.any('Foto real con su relieve y su rugosidad, a tamaño real y sin UV: un nombre de la biblioteca ("oak_wood_planks"; búscalas con io { action: "library" }), una imagen de proyectos/ (' + FORMATS + '), o { file, size, turn, repeat, relief… }. Con { video, start, loop, glow }, una pantalla en marcha. "none" la quita. Ver help { topic: \'photos\' }.', { optional: true }),
  drawn: S.any("Cómo se ve DIBUJADO (render { drawn: true }), como en un anime: { shade: color a la sombra, ink: color de la línea, inkWidth, cut, deep, shine, rim, seam, flat… }. null lo quita. Ver help { topic: 'drawn' }.", { optional: true, nullable: true }),
  layers: S.any("Capas procedurales, de abajo arriba: [{ name, set, mask?, amount?, blend? }]. Ver help { topic: 'materials' }.", { optional: true }),
}

/** Comprueba y recoge las propiedades extra que vengan dichas (las que valen lo de siempre no se guardan). */
function extrasOf(p: Record<string, any>, base: MaterialExtra = {}): MaterialExtra {
  const out: Record<string, unknown> = {}
  for (const k of EXTRA_KEYS) {
    let v = p[k] ?? base[k]
    if (v === undefined) continue
    if (k === "subsurfaceRadius") {
      const list = Array.isArray(v) ? v : [v]
      if ((list.length !== 1 && list.length !== 3) || !list.every((n) => typeof n === "number" && n > 0 && n <= 10))
        throw new KultureError("bad_params", "`subsurfaceRadius` son metros: un número o [rojo, verde, azul], mayores que 0.", { path: k, received: v, example: { subsurface: 1, subsurfaceRadius: [0.004, 0.0015, 0.0008] } })
      v = list.length === 1 ? list[0] : list
    }
    if (JSON.stringify(v) !== JSON.stringify(EXTRA_DEFAULTS[k])) out[k] = v
  }
  return out as MaterialExtra
}

function uniqueMaterialId(tx: Tx, name: string): string {
  const base = slug(name)
  if (!tx.materials.has(base)) return base
  let n = 2
  while (tx.materials.has(`${base}.${n}`)) n++
  return `${base}.${n}`
}

/** Objetos que usan un material. `fresh`: si es nuevo, los que aún están por llegar (side/ahead.ts) no lo llevan. */
const usedBy = (tx: Tx, id: string, fresh = false): string[] => [...tx.objects.values()].filter((o) => !(fresh && isPromised(o, "materials")) && (o.materials.includes(id) || (id === "default" && o.kind === "mesh" && !o.materials.length))).map((o) => o.id)

/** Guarda un material cambiado y avisa de las capas que no hacen nada en los objetos que lo usan. */
/** `touched`: las capas que se acaban de poner o cambiar. */
function store(tx: Tx, m: Material, touched: readonly string[] = []): { id: string; layers: string[]; usedBy: string[] } {
  const next: Material = { ...m, rev: nextRev() }
  if (!next.layers?.length) delete (next as { layers?: unknown }).layers
  if (!next.pieces) delete (next as { pieces?: unknown }).pieces
  if (!next.drawn) delete (next as { drawn?: unknown }).drawn
  const fresh = !tx.materials.has(next.id)
  tx.materials.set(next.id, next)
  tx.materialsTouched.add(next.id)
  const users = usedBy(tx, next.id, fresh)
  if (next.layers?.length)
    for (const id of users.slice(0, 12)) {
      const o = tx.objects.get(id)
      if (o?.mesh) for (const w of textureTrouble(tx.state, o)) if (!tx.warnings.includes(w)) tx.warnings.push(w)
    }
  // Con una muestra basta: si en el primero no se ve, se dice
  const first = touched.length ? tx.objects.get(users.find((id) => tx.objects.get(id)?.mesh) ?? "") : undefined
  if (first) for (const { name, covers, asked } of unseenLayers(tx.state, first, next.id, touched)) {
    const got = `${Number((100 * covers).toPrecision(2))} %`
    tx.warnings.push(asked === null ? `La capa "${name}" casi no se verá en "${first.id}": su máscara tapa un ${got} de la superficie.` : `La capa "${name}" casi no se verá en "${first.id}": pide tapar un ${Math.round(100 * asked)} % y tapa un ${got}. \`coverage\` solo puede quitar de lo que ya hay: con puntos pequeños o con \`and\`, súbeles el tamaño (radius) o quítalo.`)
  }
  if ((next.opacity ?? 1) < 1 && !(next.transmission ?? 0)) {
    const w = `"${next.id}" usa opacity ${next.opacity}: eso es una rejilla semitransparente. Para vidrio, usa transmission: 1.`
    if (!tx.warnings.includes(w)) tx.warnings.push(w)
  }
  // La dispersión interior necesita saber dónde acaba el sólido; en una lámina no hay «dentro»
  if (next.subsurface)
    for (const id of users.slice(0, 12)) {
      const o = tx.objects.get(id)
      if (o?.mesh && !contact().isClosed(o.mesh)) {
        const w = `"${id}" es una superficie abierta: subsurface no hace nada ahí. Para una lámina que deja pasar luz (hoja, cortina, papel), usa translucency.`
        if (!tx.warnings.includes(w)) tx.warnings.push(w)
      }
    }
  return { id: next.id, layers: (next.layers ?? []).map((l) => l.name), usedBy: users }
}

/** Lo que cambia en un material hecho cuando se le pide un color: el base (para que la media salga ese) y lo que dependa de él. */
function recolor(preset: string, layers: readonly Layer[], color: string): Partial<Material> {
  const t = PRESETS[preset]?.tint?.(color) ?? {}
  return { ...t, color: fitColor(t.color ?? color, layers) } as Partial<Material>
}

/** Nombre de la capa que lleva la foto de un material. */
const PHOTO_LAYER = "foto"
/** La capa de la foto, con lo que se le pide de color, rugosidad y metal. */
function photoLayer(v: unknown, p: Record<string, any>, old?: Layer): Layer {
  const set = normalizeLayerSet({ ...(old ? { ...old.set } : {}), photo: v, ...definedOnly(p, ["color", "roughness", "metallic"]) }, "photo")
  return { ...(old ?? {}), name: old?.name ?? PHOTO_LAYER, set }
}
/** Valores lisos que mejor representan una foto: es lo que ve quien no sabe de texturas. */
function photoBase(set: Layer["set"]): Partial<Material> {
  const d = loadShown(set.photo!), m = d.mean
  return {
    color: typeof set.color === "string" ? set.color : d.has & HAS.COLOR ? linearToHex(m[0], m[1], m[2]) : "#b8b8b8",
    roughness: set.roughness ?? (d.has & HAS.ROUGH ? r3(m[3]) : 0.6),
    metallic: set.metallic ?? (d.has & HAS.METAL ? r3(m[4]) : 0),
  }
}
/** Lo que se cuenta de una foto al ponerla. */
const photoInfo = (set: Layer["set"]) => ({ ...(set.photo!.name ? { name: set.photo!.name } : {}), maps: Object.keys(set.photo!.maps), size: set.photo!.size, color: photoBase(set).color, ...(set.photo!.video ? { video: footageInfo(set.photo!.video) } : {}) })

/** Qué asoma donde se desgasta un material: lo que suele haber debajo de él. */
function underneath(preset: string | undefined, color: string, metallic: number, roughness: number): Layer["set"] {
  const family = Object.keys(PRESET_GROUPS).find((g) => preset !== undefined && preset in PRESET_GROUPS[g])
  if (metallic > 0.5) return { roughness: Math.max(0.08, roughness * 0.4) } // el metal, donde se roza, brilla
  if (preset === "painted-metal" || preset === "car-paint") return { color: "#a2a8ae", metallic: 1, roughness: 0.32, height: -0.00008, coat: 0 }
  if (preset === "plaster" || preset === "stucco") return { color: "#9a948a", roughness: 0.95, height: -0.0006 }
  if (preset === "ceramic" || preset === "tiles") return { color: "#c9a98c", roughness: 0.92, height: -0.0002, coat: 0 }
  // Lo demás es lo mismo por dentro, en crudo: más claro y más mate
  if (family === "madera") return { color: faded(color, 2.1, 0.07), roughness: Math.max(0.78, roughness), height: -0.0001, coat: 0 }
  return { color: faded(color, 1.5, 0.12), roughness: Math.min(1, roughness + 0.25) }
}
/** Un color gastado: con más luz (`k` veces) y algo de blanco, sin cambiar de tono. */
function faded(color: string, k: number, white: number): string {
  const c: [number, number, number] = [0, 0, 0]
  hexToLinear(color, c)
  const top = Math.max(...c, 1e-4), gain = Math.min(k, 0.85 / top)
  return linearToHex(...(c.map((v) => Math.min(1, v * Math.max(1, gain) * (1 - white) + white)) as [number, number, number]))
}

/** Capas que añaden los mandos `wear` y `dirt`. */
function knobLayers(p: Record<string, any>, preset: string | undefined, color: string, metallic: number, roughness: number): Layer[] {
  const out: Layer[] = []
  const amount = (v: unknown, name: string): number => {
    const n = typeof v === "object" && v ? (v as any).amount : v
    if (typeof n !== "number" || !(n >= 0 && n <= 1)) throw new KultureError("bad_params", `\`${name}\` va de 0 a 1 (o { amount, … }).`, { path: name, example: { [name]: 0.5 } })
    return n
  }
  if (p.wear !== undefined && p.wear !== 0) {
    const a = amount(p.wear, "wear")
    const reveal = typeof p.wear === "object" && p.wear.reveal ? normalizeLayerSet(p.wear.reveal, "wear.reveal") : underneath(preset, color, metallic, roughness)
    // Cuanto más desgaste, más ancha y más rota la franja
    out.push({ name: "wear", set: reveal, mask: { edges: {}, breakup: 0.5 + a * 0.8, power: 1.6 - a } as Layer["mask"], amount: Math.min(1, 0.35 + a) })
  }
  if (p.dirt !== undefined && p.dirt !== 0) {
    const a = amount(p.dirt, "dirt")
    const color = typeof p.dirt === "object" && p.dirt.color ? (normalizeLayerSet({ color: p.dirt.color }, "dirt").color as string) : "#231f1b"
    out.push({ name: "dirt", set: { color, metallic: 0, roughness: 0.92 }, mask: { cavity: {}, breakup: 0.4 + a * 0.6 } as Layer["mask"], amount: Math.min(1, 0.3 + a) })
  }
  return out
}

const madeFrom = {
  preset: S.str("Material hecho del que partir. Lista: help { topic: 'presets' }.", { optional: true }),
  scale: S.num("Multiplica los tamaños del preset, que son los reales en metros: 0.1 para una maqueta, 10 para algo gigante.", { optional: true, min: 0.001, max: 1000 }),
  ...props,
  wear: S.any("Desgaste en los cantos, de 0 a 1. Asoma lo que suele haber debajo: metal bajo la pintura, madera clara bajo el barniz… { amount, reveal: { color, metallic, roughness } } para elegirlo.", { optional: true }),
  dirt: S.any("Suciedad en los huecos, de 0 a 1 (o { amount, color }).", { optional: true }),
}
/** El material que piden los parámetros, desde uno hecho o desde nada. */
function recipe(id: string, p: Record<string, any>): { m: Material; photo: Layer | null; presetId: string | undefined } {
  let base: Partial<Material> = {}
  let layers: Layer[] = []
  let presetId: string | undefined
  if (p.preset !== undefined) {
    const found = findPreset(p.preset)
    if (!found) {
      const names = [...Object.keys(PRESETS), ...Object.keys(PRESET_ALIASES)]
      throw new KultureError("not_found", `No existe el material hecho "${p.preset}".`, { path: "preset", hint: `Materiales hechos: ${Object.keys(PRESETS).join(", ")}.${suggest(p.preset, names)}` })
    }
    presetId = found.id
    const { does: _d, tint: _t, layers: pl, ...rest } = p.scale ? scalePreset(found.preset, p.scale) : found.preset
    layers = structuredClone(pl ?? [])
    base = { ...rest, ...recolor(found.id, layers, p.color ?? found.preset.color) }
    // Sin color pedido, lo que depende de él se queda como viene en la receta
    if (p.color === undefined) base = { ...base, ...rest, color: base.color }
  } else if (p.scale !== undefined) throw new KultureError("bad_params", "`scale` cambia los tamaños de un `preset`: aquí no hay ninguno.", { path: "scale", hint: "En tus propias capas, pon los tamaños en metros que quieras." })
  let photo: Layer | null = null
  if (p.photo !== undefined && p.photo !== "none") {
    // La foto sustituye al dibujo del material hecho; se queda su forma de reflejar (pelusilla, barniz, luz por dentro)
    photo = photoLayer(p.photo, p)
    const flat = photoBase(photo.set)
    base = { ...base, ...(base.metallic !== undefined && !(loadShown(photo.set.photo!).has & HAS.METAL) ? { ...flat, metallic: base.metallic } : flat), pieces: undefined }
    layers = [photo]
  }
  if (p.layers !== undefined) layers = [...layers, ...normalizeLayers(p.layers)]
  const metallic = p.metallic ?? base.metallic ?? 0, roughness = p.roughness ?? base.roughness ?? 0.6
  layers = [...layers, ...knobLayers(p, presetId, base.color ?? p.color ?? "#b8b8b8", metallic, roughness)]
  const names = new Set<string>()
  for (const l of layers) {
    if (names.has(l.name)) throw new KultureError("bad_params", `Hay dos capas llamadas "${l.name}".`, { path: "layers", hint: "Cada capa necesita un nombre único; las del preset y las de wear/dirt también cuentan." })
    names.add(l.name)
  }
  const pieces = p.pieces === undefined ? base.pieces : normalizePieces(p.pieces), drawn = p.drawn ? readLook(p.drawn) : undefined
  const m: Material = {
    id,
    name: p.name,
    color: base.color ?? p.color ?? "#b8b8b8",
    metallic,
    roughness,
    emissive: p.emissive ?? base.emissive ?? "#000000",
    emissiveStrength: p.emissiveStrength ?? base.emissiveStrength ?? (p.emissive ? 1 : 0),
    opacity: p.opacity ?? 1,
    ...(p.transmission ?? base.transmission ? { transmission: p.transmission ?? base.transmission } : {}),
    ...(p.ior ?? base.ior ? { ior: p.ior ?? base.ior } : {}),
    ...extrasOf(p, base),
    ...(layers.length ? { layers } : {}),
    ...(pieces ? { pieces } : {}),
    ...(drawn ? { drawn } : {}),
    ...(presetId ? { preset: presetId } : {}),
  }
  return { m, photo, presetId }
}

defineOp({
  name: "material.create",
  label: "Crear material",
  summary:
    `Crea un material. Con \`preset\` parte de uno hecho, con detalle a tamaño real (${Object.keys(PRESETS).join(", ")}) y \`color\` lo tiñe. \`wear\` (0..1) desgasta los cantos y \`dirt\` (0..1) ensucia los huecos, con o sin preset. \`layers\` añade capas propias. Se asigna con material.assign.`,
  params: {
    name: S.str("Nombre del material; su id sale de aquí."),
    ...madeFrom,
  },
  examples: [
    { name: "acero", color: "steel", metallic: 1, roughness: 0.35 },
    { name: "carcasa", preset: "painted-metal", color: "#2c5aa0", wear: 0.5, dirt: 0.3 },
    { name: "pared", photo: { file: "fotos/ladrillo.jpg", size: 2 }, dirt: 0.2 },
    { name: "manchado", color: "#8a8f94", metallic: 1, roughness: 0.4, layers: [{ name: "oxido", set: { color: "rust", metallic: 0, roughness: 0.9 }, mask: { noise: { size: 0.03 }, coverage: 0.3 } }] },
  ],
  run(tx, p) {
    const { m, photo, presetId } = recipe(uniqueMaterialId(tx, p.name), p)
    const out = store(tx, m)
    return { id: out.id, ...(presetId ? { preset: presetId } : {}), ...(photo ? { photo: photoInfo(photo.set) } : {}), ...(out.layers.length ? { layers: out.layers } : {}) }
  },
})

const definedOnly = (p: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]))

defineOp({
  name: "material.update",
  label: "Cambiar material",
  summary: "Cambia propiedades de un material; se actualizan todos los objetos que lo usan. `layers` sustituye TODA la pila de capas ([] las quita); para tocar una sola, usa layer.add / layer.update / layer.remove. `wear` y `dirt` cambian su desgaste y su suciedad. Con `preset` se hace de nuevo desde ese material hecho, sin cambiar de id ni soltarse de sus objetos, y ahí `layers` se suma a las suyas.",
  params: { id: S.mat("Id del material."), ...madeFrom },
  examples: [{ id: "acero", roughness: 0.2 }, { id: "cuero", preset: "leather", wear: 0.3 }],
  run(tx, p) {
    const old = tx.material(p.id)
    if (p.preset !== undefined) return store(tx, { ...recipe(old.id, p).m, name: old.name, ...(old.motion ? { motion: old.motion } : {}) } as Material)
    if (p.scale !== undefined) throw new KultureError("bad_params", "`scale` cambia los tamaños de un `preset`, y aquí no lo dices.", { path: "scale", hint: `Repite el preset${old.preset ? "" : " (este material no salió de ninguno)"} y lo demás que quieras: se hace de nuevo.`, example: { op: "material.update", id: old.id, preset: old.preset ?? "oak", ...(old.preset ? { color: old.color } : {}), scale: p.scale } })
    const patch: Record<string, unknown> = {}
    for (const k of Object.keys(props)) if (k !== "layers" && k !== "photo" && k !== "drawn" && p[k] !== undefined) patch[k] = p[k]
    extrasOf(p)
    if (p.layers !== undefined) patch.layers = normalizeLayers(p.layers)
    // Desgaste y suciedad: su capa, encima de las demás, en lugar de la que tuviera
    const knobs = (["wear", "dirt"] as const).filter((k) => p[k] !== undefined)
    if (knobs.length) patch.layers = [...((patch.layers ?? old.layers ?? []) as Layer[]).filter((l) => !knobs.includes(l.name as "wear")), ...knobLayers(p, old.preset, p.color ?? old.color, p.metallic ?? old.metallic, p.roughness ?? old.roughness)]
    // La foto tapa el color liso: lo que se pida de color, rugosidad o metal también es para ella
    const stack = [...((patch.layers ?? old.layers ?? []) as Layer[])], at = stack.findIndex((l) => l.name === PHOTO_LAYER && l.set.photo)
    if (p.photo === "none") {
      if (at >= 0) patch.layers = stack.filter((_, i) => i !== at)
      else throw new KultureError("no_effect", `El material "${old.id}" no lleva ninguna foto.`, { path: "photo" })
    } else if (p.photo !== undefined || (at >= 0 && (p.color ?? p.roughness ?? p.metallic) !== undefined)) {
      const next = photoLayer(p.photo ?? stack[at].set.photo, p, stack[at])
      if (at >= 0) stack[at] = next
      else stack.unshift(next)
      Object.assign(patch, photoBase(next.set))
      patch.layers = stack
    }
    if (p.color !== undefined && old.preset) Object.assign(patch, recolor(old.preset, (patch.layers ?? old.layers ?? []) as Layer[], p.color), definedOnly(p, ["sheenColor", "attenuationColor", "emissive"]))
    if (p.pieces !== undefined) patch.pieces = normalizePieces(p.pieces)
    // Lo que no se diga del dibujo sigue como estaba
    if (p.drawn !== undefined) patch.drawn = p.drawn === null ? undefined : { ...old.drawn, ...readLook(p.drawn) }
    if (!Object.keys(patch).length) throw new KultureError("bad_params", "Indica qué cambia del material.", { example: { op: "material.update", id: old.id, roughness: 0.3 } })
    return store(tx, { ...old, ...patch } as Material)
  },
})

defineOp({
  name: "material.delete",
  label: "Borrar material",
  summary: "Quita materiales que ya no usa nadie. Con `unused: true`, todos los que sobran.",
  params: { id: S.any("Id del material, o una lista.", { optional: true, names: "material" }), unused: S.bool("Todos los que no usa ningún objeto.", { default: false }) },
  examples: [{ id: "prueba" }, { unused: true }],
  run(tx, p) {
    if ((p.id === undefined) === !p.unused) throw new KultureError("bad_params", "Di cuál (`id`) o `unused: true`.", { path: "id", example: { op: "material.delete", unused: true } })
    const maker = new Map([...tx.objects.values()].flatMap((o) => (o.component ? [...o.component.paints, ...Object.values(o.component.made).flatMap((x) => x.materials)].map((m) => [m, o.id] as const) : []))), busy = new Set([...tx.objects.values()].flatMap((o) => o.materials).concat([...maker.keys()])), ids = p.unused ? [...tx.materials.keys()].filter((id) => id !== DEFAULT_MATERIAL.id && !busy.has(id)) : [...new Set(([p.id].flat() as string[]).map((id) => tx.material(id).id))]
    for (const id of ids) {
      if (id === DEFAULT_MATERIAL.id) throw new KultureError("unsupported", `"${id}" es el material de lo que no lleva ninguno: no se puede borrar.`, { path: "id" })
      const users = usedBy(tx, id)
      if (!users.length && maker.has(id)) throw new KultureError("unsupported", `"${id}" lo usa el guion del componente "${maker.get(id)}": al rehacerlo le haría falta.`, { path: "id", hint: "Se va con él: object.delete quita el componente entero." })
      if (users.length) throw new KultureError("unsupported", `"${id}" lo usan ${users.length} objetos: ${users.slice(0, 8).join(", ")}${users.length > 8 ? "…" : ""}.`, { path: "id", hint: "Ponles antes otro.", example: { op: "material.assign", target: users.slice(0, 8), material: DEFAULT_MATERIAL.id } })
    }
    if (!ids.length) throw new KultureError("no_effect", "No sobra ningún material.", { path: "unused" })
    for (const id of ids) tx.materials.delete(id)
    return { deleted: ids }
  },
})

// ------------------------------------------------------------------ capas

const layerOf = (m: Material, name: string): number => {
  const i = (m.layers ?? []).findIndex((l) => l.name === name)
  if (i < 0) {
    const names = (m.layers ?? []).map((l) => l.name)
    throw new KultureError("not_found", `El material "${m.id}" no tiene ninguna capa "${name}".`, { path: "layer", hint: `Capas, de abajo arriba: ${names.join(", ") || "(ninguna)"}.${suggest(name, names)}` })
  }
  return i
}

/** Coloca una capa encima o debajo de otra (por defecto, encima de todas). */
function insert(m: Material, layers: Layer[], layer: Layer, p: Record<string, any>): Layer[] {
  if (p.above !== undefined && p.below !== undefined) throw new KultureError("bad_params", "Usa `above` o `below`, no los dos.")
  const rest = layers.filter((l) => l !== layer)
  if (p.above === undefined && p.below === undefined) return [...rest, layer]
  const ref = String(p.above ?? p.below)
  const i = rest.findIndex((l) => l.name === ref)
  if (i < 0) throw new KultureError("not_found", `El material "${m.id}" no tiene ninguna capa "${ref}".`, { hint: `Capas, de abajo arriba: ${rest.map((l) => l.name).join(", ") || "(ninguna)"}.` })
  rest.splice(p.above !== undefined ? i + 1 : i, 0, layer)
  return rest
}

const layerParams = {
  set: S.any("Qué cambia: { color (o una rampa, o { vertex: 'color' }: lo pintado en los vértices con mesh.paint), metallic, roughness, photo, emissive, emissiveStrength, opacity, transmission, height, coat, coatRoughness, sheen, translucency, subsurface, specular }. `height` es relieve en metros (0.0005 = medio milímetro).", { optional: true }),
  mask: S.any("Dónde actúa: una máscara (help { topic: 'masks' }). Sin ella, en todas partes.", { optional: true }),
  amount: S.num("Opacidad de la capa, de 0 a 1.", { optional: true, min: 0, max: 1 }),
  blend: S.enum(["mix", "multiply", "add"], "mix sustituye, multiply oscurece, add aclara.", { optional: true }),
  above: S.str("Colocarla justo encima de esta capa.", { optional: true }),
  below: S.str("Colocarla justo debajo de esta capa.", { optional: true }),
}

defineOp({
  name: "layer.add",
  label: "Añadir capa",
  summary: "Añade una capa a un material: cambia unas propiedades (`set`) donde dice su máscara (`mask`). Va encima de las demás salvo que se diga `above` o `below`. Es la forma de texturizar: óxido en los huecos, desgaste en los cantos, manchas, vetas, una franja por región…",
  params: { material: S.mat("Id del material."), name: S.str("Nombre de la capa (único en el material).", { optional: true }), ...layerParams },
  examples: [
    { material: "acero", name: "oxido", set: { color: "rust", metallic: 0, roughness: 0.9 }, mask: { cavity: {} } },
    { material: "acero", name: "desgaste", set: { roughness: 0.15 }, mask: "edges" },
    { material: "piel", name: "vientre", set: { color: "#d9c9a0" }, mask: { facing: "-z", within: 70 } },
  ],
  run(tx, p) {
    const m = tx.material(p.material)
    const layers = [...(m.layers ?? [])]
    let n = layers.length + 1
    while (layers.some((l) => l.name === `capa-${n}`)) n++
    const layer = normalizeLayer({ name: p.name, set: p.set, mask: p.mask, amount: p.amount, blend: p.blend }, "layer", `capa-${n}`)
    if (layers.some((l) => l.name === layer.name)) throw new KultureError("duplicate", `El material "${m.id}" ya tiene una capa "${layer.name}".`, { hint: "Cámbiala con layer.update o dale otro nombre." })
    return { material: m.id, layer: layer.name, ...store(tx, { ...m, layers: insert(m, layers, layer, p) }, [layer.name]) }
  },
})

defineOp({
  name: "layer.update",
  label: "Cambiar capa",
  summary: "Cambia una capa: `set` se fusiona campo a campo (null quita ese campo), `mask` se sustituye entera; también `amount`, `blend`, `name` y su posición con `above`/`below`.",
  params: { material: S.mat("Id del material."), layer: S.str("Nombre de la capa."), name: S.str("Nombre nuevo.", { optional: true }), ...layerParams },
  examples: [{ material: "acero", layer: "oxido", amount: 0.5 }, { material: "acero", layer: "oxido", mask: { noise: { size: 0.02 }, coverage: 0.4 } }],
  run(tx, p) {
    const m = tx.material(p.material)
    const layers = [...(m.layers ?? [])]
    const i = layerOf(m, p.layer)
    const old = layers[i]
    const next: Layer = { ...old }
    if (p.set !== undefined) {
      if (!p.set || typeof p.set !== "object" || Array.isArray(p.set)) throw new KultureError("bad_params", "`set` es un objeto con lo que cambia.", { path: "set" })
      const merged: Record<string, unknown> = { ...old.set }
      for (const [k, v] of Object.entries(p.set as Record<string, unknown>)) {
        if (v === null) delete merged[k]
        else merged[k] = v
      }
      next.set = normalizeLayerSet(merged, "set", tallestOn(p.mask ?? old.mask))
    }
    if (p.mask !== undefined) next.mask = normalizeMask(p.mask, "mask")
    if (p.amount !== undefined) next.amount = p.amount
    if (p.blend !== undefined) next.blend = p.blend
    if (p.name !== undefined && p.name !== old.name) {
      if (layers.some((l) => l.name === p.name)) throw new KultureError("duplicate", `El material "${m.id}" ya tiene una capa "${p.name}".`)
      next.name = p.name
    }
    layers[i] = next
    const ordered = p.above !== undefined || p.below !== undefined ? insert(m, layers, next, p) : layers
    return { material: m.id, layer: next.name, ...store(tx, { ...m, layers: ordered }, [next.name]) }
  },
})

defineOp({
  name: "layer.remove",
  label: "Quitar capa",
  summary: "Quita una capa de un material.",
  params: { material: S.mat("Id del material."), layer: S.str("Nombre de la capa.", { optional: true }), name: S.str("Lo mismo que `layer`: así se llama en layer.add.", { optional: true }) },
  examples: [{ material: "acero", layer: "oxido" }],
  run(tx, p) {
    const m = tx.material(p.material), called = p.layer ?? p.name
    if (called === undefined || (p.layer !== undefined && p.name !== undefined && p.layer !== p.name)) throw new KultureError("bad_params", called === undefined ? "Falta el nombre de la capa." : "`layer` y `name` dicen dos capas distintas.", { path: "layer", hint: `Capas de "${m.id}": ${(m.layers ?? []).map((l) => l.name).join(", ") || "(ninguna)"}.`, example: { material: m.id, layer: m.layers?.[0]?.name ?? "oxido" } })
    const i = layerOf(m, called)
    return { material: m.id, removed: called, ...store(tx, { ...m, layers: (m.layers ?? []).filter((_, k) => k !== i) }) }
  },
})

defineOp({
  name: "material.assign",
  label: "Asignar material",
  summary: "Asigna un material a objetos enteros o solo a las caras seleccionadas (por ejemplo, el filo de una espada).",
  params: {
    target: S.refs("Objeto u objetos de malla."),
    material: S.mat("Id del material."),
    faces: S.faces("Solo estas caras (por defecto, todo el objeto)."),
  },
  examples: [{ target: "espada", material: "acero" }, { target: "espada", material: "cuero", faces: "empunadura" }],
  run(tx, p) {
    const mat = tx.material(p.material)
    const out = []
    for (const id of p.target as string[]) {
      const o = tx.meshObj(id)
      if (!p.faces) {
        // Todo el objeto: una sola ranura (en arcilla la malla ya nace con una sola y no se toca)
        if (o.clay) tx.update(o.id, { materials: [mat.id] })
        else tx.update(o.id, { materials: [mat.id], mesh: edit.setMaterialSlot(o.mesh, edit.allFaces(o.mesh), 0), ...(o.modifiers.length ? { modifiers: paintAll(o.modifiers) } : {}) })
        out.push({ id: o.id, faces: o.mesh.nf })
        tx.focus(o.id)
      } else {
        const mask = pick(o, p.faces)
        const materials = [...o.materials]
        if (!materials.length) materials.push("default")
        let slot = materials.indexOf(mat.id)
        if (slot < 0) {
          slot = materials.length
          materials.push(mat.id)
        }
        tx.update(o.id, { materials, mesh: edit.setMaterialSlot(o.mesh, mask, slot) })
        selectionFocus(tx, o, mask)
        out.push({ id: o.id, faces: edit.countMask(mask) })
      }
      // Las capas que nombran regiones que este objeto no tiene no hacen nada: se avisa al asignar
      if (mat.layers?.length) for (const w of textureTrouble(tx.state, tx.obj(o.id))) if (!tx.warnings.includes(w)) tx.warnings.push(w)
    }
    return { material: mat.id, objects: out }
  },
})
