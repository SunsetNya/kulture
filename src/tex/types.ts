// CONTRATO del sistema de texturas de Kulture. Este archivo solo tiene tipos y constantes: lo importan el motor,
// los hilos de trabajo del render, el horneado, `look` y las consultas. Si cambias algo aquí, cambia a todos.
//
// LA IDEA. Una textura no es una imagen: es una RECETA. Un material tiene sus valores PBR de base y una lista de
// CAPAS; cada capa dice QUÉ cambia (`set`) y DÓNDE (`mask`, un campo de 0 a 1 sobre la superficie). Las capas se
// evalúan en 3D, en el «espacio de patrón» del objeto (metros reales), así que no hay costuras ni hacen falta UV.
// Las UV solo existen para hornear a imágenes (visor y GLB) y las calcula el atlas automático: la IA nunca las ve.
//
// REGLAS DEL CAMINO CALIENTE (todo lo que se ejecuta por rayo, por píxel o por texel):
//   · solo números locales y arrays tipados reservados de antemano; las funciones escriben en un `out` que reciben;
//   · prohibido v3.* y m4.* (crean arrays), literales [x, y, z], desestructurar y crear cierres dentro del bucle;
//   · nada de Math.min/Math.max donde pueda entrar un NaN (lo propagan): comparaciones explícitas.
// REGLA DE IMPORTS: src/tex/eval*, noise, fields, edgefield y color importan SOLO de src/math, src/tex y
// src/core/errors.ts (viajan a los hilos de trabajo). Lo que necesita la malla o el lenguaje de selección vive en
// src/tex/prepare.ts, que se ejecuta en un hilo del motor.

import type { Mat4, Vec3 } from "../math/vec.ts"
import type { FaceSel } from "../mesh/select.ts"
import type { Channel, PhotoData } from "./photo.ts"

// ------------------------------------------------------------------ gramática (lo que escribe la IA)

/** Lo que una capa cambia donde su máscara vale 1. Los colores son "#rrggbb" (ya normalizados). */
export type LayerSet = {
  /** Un color, o una lista de 2 a 8: una rampa, y el valor de la máscara dice por dónde (0 el primero, 1 el último). */
  color?: string | string[] | VertexColor
  metallic?: number
  roughness?: number
  /** Color de su luz, o una rampa que recorre la máscara (brasas, lava). */
  emissive?: string | string[]
  emissiveStrength?: number
  opacity?: number
  /** Vidrio: 0 en una capa tapa el cristal (una etiqueta, pintura, escarcha). */
  transmission?: number
  /** Las que solo ve el render (el visor y el GLB usan la media del material): ver MaterialExtra. */
  specular?: number
  coat?: number
  coatRoughness?: number
  sheen?: number
  translucency?: number
  subsurface?: number
  /** Grosor de la lámina fina, en nanómetros. */
  film?: number
  /**
   * Relieve de SOMBREADO en metros (0.0005 = medio milímetro; negativo hunde). La silueta no cambia.
   * SIEMPRE SE SUMA: H += a · height, sea cual sea `blend`. Se rechaza |height| > 0.05.
   */
  height?: number
  /** Cuánto llena el relieve de todo lo de debajo, juntas incluidas: 1 = queda liso (un charco, nieve, una mano gruesa de pintura). */
  fill?: number
  /** Una foto (color, relieve, rugosidad…) sobre la superficie. `color` es entonces el color medio que debe tener. */
  photo?: Photo
}

/** El color que la malla lleva pintado en sus vértices, con ese nombre. `alpha`: su opacidad también cuenta. */
export type VertexColor = { vertex: string; alpha?: true }
/** Las imágenes de una foto: rutas dentro de proyectos/. */
export type PhotoMaps = {
  color?: string
  opacity?: string
  roughness?: string
  gloss?: string
  metallic?: string
  height?: string
  normal?: string
  /** El mapa de normales es de tipo DirectX (verde hacia abajo). */
  normalDown?: true
  ao?: string
  /** Oclusión, rugosidad y metal en una imagen. */
  arm?: string
  /** Sin normales ni altura: relieve sacado de lo claro y lo oscuro del color. */
  bump?: true
  /** Lo transparente de la imagen no cuenta. */
  solid?: true
}
/**
 * Un vídeo: fotogramas numerados, uno por archivo. El fotograma k (de 0 a count − 1) es frames[0] + (first + k, con frames[1] cifras)
 * + frames[2]. Se ve a `fps`, desde el segundo `start` de la escena.
 */
export type Footage = {
  frames: [head: string, digits: number, tail: string]
  first: number
  count: number
  fps: number
  start?: number
  loop?: true
  /** El vídeo del que se sacaron, si no venían sueltos. */
  file?: string
}
/** Una foto puesta sobre la superficie en metros reales, sin UV. */
export type Photo = {
  /** Con `video`, `color` es el fotograma que toca: el primero en el documento y, en un instante de la escena, el suyo. */
  maps: PhotoMaps
  video?: Footage
  name?: string
  /** Metros que mide la foto entera: [ancho, alto]. Con project "uv", partes de la imagen (1 = entera). */
  size: [number, number]
  /** Grados que se gira, y metros que se corre. */
  turn?: number
  offset?: [number, number]
  /** box: desde los tres ejes, cada cara la ve de frente · x, y, z: desde un eje · uv: la colocación que trae una malla importada. */
  project?: "box" | "x" | "y" | "z" | "uv"
  /** Con project "uv", otro juego de UV de los que lleva la malla. */
  sheet?: string
  /** tile: seguida · mirror: en espejo (si la foto no casa) · random: trozos al azar mezclados, sin que se note la repetición. */
  repeat?: "tile" | "mirror" | "random" | "clamp"
  /** Fuerza del relieve (1 = la de la foto). */
  relief?: number
  /** Metros entre lo más hondo y lo más alto, cuando el relieve sale de una altura y no de un mapa de normales. */
  depth?: number
  /** La foto da luz con sus propios colores (pantallas, letreros): cuánta. */
  glow?: number
  /** Qué hace lo transparente: cut agujerea el objeto · blend deja ver las capas de debajo · ignore. */
  alpha?: "cut" | "blend" | "ignore"
  /** Pegada en un sitio (material.decal), en el espacio de patrón: centro, derecha, arriba y hacia fuera (unitarios). */
  place?: { center: Vec3; right: Vec3; up: Vec3; out: Vec3; depth: number; radius?: number }
}

/** Cómo se mezclan color, metallic, roughness y emisión con lo de debajo (a = clamp(amount · máscara, 0, 1)):
 *  mix: v = lerp(v, set, a) · multiply: v *= lerp(1, set, a) · add: v += set · a. La mezcla de color es en lineal. */
export type Blend = "mix" | "multiply" | "add"

export type Layer = {
  /** Único dentro del material. */
  name: string
  set: LayerSet
  /** Dónde actúa. Sin máscara: en todas partes. */
  mask?: Mask
  /** Opacidad de la capa, 0..1 (por defecto 1). */
  amount?: number
  blend?: Blend
}

/** Tamaño en metros o "auto" (relativo al objeto, ver AUTO_SIZES). */
export type Size = number | "auto"
export type AxisName = "x" | "y" | "z"

/**
 * Ajustes comunes de cualquier máscara escrita como objeto. Van como claves hermanas del campo:
 *   { noise: { size: 0.02 }, coverage: 0.3, sharp: 0.8 }
 * ORDEN FIJO de aplicación: campo → breakup → (coverage | levels) → power → invert.
 */
export type MaskMods = {
  /** Fracción de superficie cubierta (0..1). El campo se ecualiza (tabla de cuantiles) y se corta en 1 − coverage. */
  coverage?: number
  /** Dureza del borde de `coverage`, 0..1 (por defecto 0.7). Media anchura del borde = 0.25 · (1 − sharp). */
  sharp?: number
  /** Ajuste fino a mano: smoothstep(lo, hi, v). Excluyente con `coverage`. */
  levels?: [number, number]
  /** Rompe el borde con ruido: m' = smoothstep(−0.05, 0.05, m − 0.5 − breakup · (n − 0.5)). 0..2. */
  breakup?: number
  /** Tamaño del ruido de `breakup` en metros (por defecto, 1.5 · anchura en edges/cavity; D/20 en el resto). */
  breakupSize?: Size
  power?: number
  invert?: boolean
}

export type NoiseParams = {
  /** Tamaño del rasgo en metros (periodo de la primera octava). OJO: no es la «escala» de Blender. */
  size?: Size
  octaves?: number // 1..8, por defecto 4
  gain?: number // 0.5
  lacunarity?: number // 2
  /** Deforma el dominio con otro ruido (0 = nada, 1 = mucho): vetas, mármol. */
  warp?: number
  /** Un número alarga los rasgos a lo largo de la veta (ver Pieces); un vector, por eje: [1, 1, 8] = 8 veces más en Z. */
  stretch?: number | Vec3
  /** Hacia dónde alarga `stretch` si es un número: un eje o una dirección cualquiera. */
  along?: AxisName | Vec3
  /** fbm = nubes · ridged = crestas finas (vetas de mármol, arrugas, grietas) · billow = bultos redondos. */
  type?: "fbm" | "ridged" | "billow"
  seed?: number
}
export type CellsParams = {
  size?: Size
  jitter?: number // 0..1, por defecto 1
  /** fill: 1 en el centro de la celda, 0 en la junta · border: 1 en la junta · random: un valor por celda · dots: puntos redondos sueltos. */
  mode?: "fill" | "border" | "random" | "dots"
  /** Anchura de la junta como fracción de la celda (solo mode border; por defecto 0.08). */
  border?: number
  /** Solo mode dots: radio (fracción de la celda; 0.25), cuánto más pequeños pueden ser unos que otros (0..1; 0) y qué parte del radio ocupa el borde (0..1; 0.2). */
  radius?: number
  vary?: number
  soft?: number
  seed?: number
}
export type StripesParams = { size?: Size; axis?: AxisName | Vec3; duty?: number; soft?: number }
export type RingsParams = {
  size?: Size
  axis?: AxisName | "auto"
  center?: Vec3
  wobble?: number
  /** wave = sube y baja suave · wood = oscurece poco a poco y corta de golpe, como un anillo de crecimiento. */
  profile?: "wave" | "wood"
  seed?: number
}
export type CheckerParams = { size?: Size }
export type DotsParams = { size?: Size; radius?: number }
export type BricksParams = { size?: Vec3 | Size; gap?: number; mortar?: number; offset?: number; mode?: "fill" | "random"; seed?: number }
/** Tejido: 1 en lo alto de cada hilo, 0 en los huecos. Se dibuja sobre cada cara según hacia dónde mira. */
export type WeaveParams = { size?: Size; mode?: "plain" | "twill" | "basket" | "knit" | "slub" }
/** Rampa lineal por posición: 0 en `from`, 1 en `to`. Metros del espacio de patrón o "0%".."100%" de la caja del objeto. */
export type GradientParams = { axis?: AxisName; from?: number | string; to?: number | string }
/** Una mancha suave: 1 en un punto o a lo largo de un trazo, y 0 a `radius` metros de él. Coordenadas del objeto. */
export type SpotParams = { at?: Vec3 | Vec3[]; radius?: number; soft?: number; mirror?: AxisName }
export type EdgeParams = { width?: Size }
/** Una imagen como máscara: lo claro vale 1. */
export type ImageParams = Photo & { channel?: Channel }

/**
 * Una máscara: un campo de 0 a 1 sobre la superficie.
 *  · número: constante.
 *  · cadena: SOLO vocabulario cerrado (MASK_WORDS: un campo con sus valores por defecto, o una dirección "+z").
 *    Cualquier otra cadena es un error `bad_mask` con sugerencia. Las regiones van siempre como { region }.
 *  · objeto: exactamente una clave de campo o de combinación, más los ajustes MaskMods.
 */
export type Mask =
  | number
  | string
  | ({ noise: NoiseParams } & MaskMods)
  | ({ cells: CellsParams } & MaskMods)
  | ({ stripes: StripesParams } & MaskMods)
  | ({ rings: RingsParams } & MaskMods)
  | ({ checker: CheckerParams } & MaskMods)
  | ({ dots: DotsParams } & MaskMods)
  | ({ bricks: BricksParams } & MaskMods)
  | ({ weave: WeaveParams } & MaskMods)
  | ({ gradient: GradientParams } & MaskMods)
  | ({ spot: SpotParams } & MaskMods)
  /** Cantos convexos (desgaste). Por defecto breakup 0.6. */
  | ({ edges: EdgeParams } & MaskMods)
  /** Huecos cóncavos (suciedad). Por defecto breakup 0.6. */
  | ({ cavity: EdgeParams } & MaskMods)
  /** Por orientación de la normal suavizada: smoothstep(cos(within + soft/2), cos(within − soft/2), n·d). within 45, soft 15. */
  | ({ facing: Vec3 | string; within?: number; soft?: number } & MaskMods)
  /** Un canal de una foto. */
  | ({ image: ImageParams } & MaskMods)
  /** Caras de una región (admite comodín "cuerno*"). Si el objeto no la tiene: vale 0 y se avisa, nunca error. */
  | ({ region: string | string[] } & MaskMods)
  /** Cualquier selección de caras del lenguaje de `faces` (menos listas de índices). */
  | ({ faces: FaceSel } & MaskMods)
  /** Una marca de la malla: un número por vértice (la nieve de mesh.terrain). Si el objeto no la lleva: vale 0 y se avisa. */
  | ({ mark: string } & MaskMods)
  /** Una cuenta (reckon.ts), con los campos que use puestos por su nombre. */
  | ({ formula: string; with?: Readonly<Record<string, Mask>> } & MaskMods)
  /** and = producto · or = 1 − Π(1 − m) · not = 1 − m. */
  | ({ and: Mask[] } & MaskMods)
  | ({ or: Mask[] } & MaskMods)
  | ({ not: Mask } & MaskMods)

/** Cadenas válidas como máscara. */
export const MASK_WORDS = ["noise", "cells", "stripes", "rings", "checker", "dots", "bricks", "weave", "gradient", "edges", "cavity", "+x", "-x", "+y", "-y", "+z", "-z"] as const
/** Claves de campo o combinación de una máscara-objeto (exactamente una por objeto). */
export const MASK_KEYS = ["noise", "cells", "stripes", "rings", "checker", "dots", "bricks", "weave", "gradient", "spot", "edges", "cavity", "facing", "image", "region", "faces", "mark", "formula", "and", "or", "not"] as const
/** Las máscaras que lleva otra dentro, en orden. */
export const masksIn = (m: Mask): readonly Mask[] => { if (typeof m !== "object") return []; const o = m as Record<string, any>; return [...(o.and ?? o.or ?? []), ...(o.not !== undefined ? [o.not] : []), ...Object.values((o.with ?? {}) as Record<string, Mask>)] }
export const MASK_MOD_KEYS = ["with", "coverage", "sharp", "levels", "breakup", "breakupSize", "power", "invert", "within", "soft"] as const

/**
 * Tamaños "auto": divisor de D, con D = √(área de la superficie del objeto / 6) en el espacio de patrón
 * (el lado de un cubo con la misma superficie). size = D / AUTO_SIZES[campo].
 */
export const AUTO_SIZES: Record<string, number> = { noise: 8, cells: 8, stripes: 10, checker: 10, dots: 10, bricks: 10, weave: 120, rings: 40, edges: 36, cavity: 18, breakup: 20 }

/**
 * Nombres que una IA probará y que no existen: se consultan ANTES que la distancia de edición para proponer el
 * correcto («¿Quisiste decir "edges"?»). Clave en minúsculas.
 */
export const SYNONYMS: Record<string, string> = {
  curvature: "edges", pointiness: "edges", wear: "edges", edge: "edges", borders: "edges",
  ao: "cavity", occlusion: "cavity", dirt: "cavity", crevice: "cavity", cavities: "cavity",
  voronoi: "cells", worley: "cells", cell: "cells", perlin: "noise", fbm: "noise", clouds: "noise", musgrave: "noise",
  wood: "rings", wave: "stripes", waves: "stripes", lines: "stripes", brick: "bricks", checkerboard: "checker",
  fabric: "weave", cloth: "weave", threads: "weave", knit: "weave", tejido: "weave", hilos: "weave",
  bump: "height", displacement: "height", normal: "height", relief: "height",
  metalness: "metallic", metal: "metallic", albedo: "color", basecolor: "color", diffuse: "color", alpha: "opacity",
  rough: "roughness", glossiness: "roughness", emission: "emissive", strength: "amount",
  scale: "size", frequency: "size", spacing: "size", width: "size", period: "size",
  expression: "formula", expr: "formula", math: "formula", script: "formula", osl: "formula", code: "formula", function: "formula",
  attribute: "mark", attr: "mark", vertex: "mark", vertexcolor: "mark", marca: "mark",
  sphere: "spot", point: "spot", blob: "spot", falloff: "spot", distance: "spot", mancha: "spot", path: "spot",
  all: "and", any: "or", mul: "and", multiply: "and", max: "or", sub: "not",
}

// ------------------------------------------------------------------ material tal como viaja al evaluador

/** El registro de un material (src/core/doc.ts `Material`) reducido a lo que el evaluador necesita. Clonable. */
export type MaterialJSON = {
  id: string
  color: string
  metallic: number
  roughness: number
  emissive: string
  emissiveStrength: number
  opacity: number
  transmission?: number
  ior?: number
  layers?: readonly Layer[]
  pieces?: Pieces
} & MaterialExtra

/**
 * Cómo está CORTADO el material: en qué piezas se reparte. Cada pieza sale de otro sitio del mismo bloque (su dibujo
 * no continúa en la vecina) y tiene la veta a lo largo de su lado más largo. Sin esto, el dibujo es uno solo para
 * todo el objeto, en sus propios ejes.
 *  · by "object": el objeto entero es una pieza · "parts": cada parte suelta de la malla (las patas y los travesaños de
 *    una silla) · "tiles": tablas, losas o ladrillos dibujados sobre las caras, de `size` = [largo, ancho] metros.
 */
export type Pieces = {
  by: "object" | "parts" | "tiles"
  /** Solo "tiles": [largo, ancho] en metros. */
  size?: [number, number]
  /** Solo "tiles": hacia dónde va el largo. "auto" = lo más largo del suelo, horizontal en las paredes. */
  along?: AxisName | "auto"
  /** Solo "tiles": cuánto se corre cada hilada respecto a la anterior, en fracciones del largo (0.5 ladrillo, 0.37 tarima). */
  offset?: number
  /** Solo "tiles": anchura de la junta en metros (0 = sin junta) y su color. */
  gap?: number
  gapColor?: string
  /** Cuánto cambia el tono de una pieza a otra, 0..1. */
  vary?: number
  /** Una paleta: cada pieza, uno de estos colores en vez del del material. Las capas quedan encima, teñidas igual. */
  colors?: string[]
  /** Solo "tiles": inclinación al azar de cada pieza (pendiente): rompe el reflejo como en un suelo de verdad. */
  tilt?: number
  seed?: number
}
export const PIECES_DEFAULTS = { along: "auto", offset: 0.37, gap: 0.0015, gapColor: "#17120d", vary: 0.1, tilt: 0.004, seed: 0 } as const

export const DEFAULT_IOR = 1.5

/** Hacia dónde van las hebras o el cepillado: el lado largo del objeto (o de su pieza), un eje, o en círculo alrededor de su Z (torneado). */
export type Grain = "auto" | "x" | "y" | "z" | "around"
/** El `grain` con el que viaja el pelo: la hebra va por el lado largo de cada triángulo. */
export const STRAND_GRAIN = 4

/**
 * Lo que un material puede tener además de lo básico. Todo opcional; el valor por defecto es EXTRA_DEFAULTS.
 * Los nombres y los significados son los de glTF y three.js (MeshPhysicalMaterial) donde existen allí.
 */
export type MaterialExtra = {
  /** Fuerza del reflejo de lo que no es metal, 0..1. */
  specular?: number
  /** Barniz transparente por encima, 0..1, y su rugosidad. */
  coat?: number
  coatRoughness?: number
  /** Pelusilla que brilla de canto (terciopelo, tela, polvo), 0..1, con su color y su rugosidad. */
  sheen?: number
  sheenColor?: string
  sheenRoughness?: number
  /** Lámina fina que deja pasar la luz difundida (cortina, hoja, papel, pantalla de lámpara), 0..1. */
  translucency?: number
  /** Luz que entra y se dispersa por dentro (piel, cera, mármol), 0..1, y cuánto avanza, en metros (o por canal). */
  subsurface?: number
  subsurfaceRadius?: number | [number, number, number]
  /** Difuso rugoso: 0 liso, 1 polvoriento y plano (yeso, barro, tela gruesa). */
  diffuseRoughness?: number
  /** Reflejo alargado de lo cepillado o lo tejido, 0..1, y la dirección de las hebras. */
  anisotropy?: number
  grain?: Grain
  /** Es pelo: cada triángulo, un trozo de hebra que la luz atraviesa. Lo rugosa que es a lo ancho, 0..1 (`roughness`, a lo largo). */
  hair?: number
  /** Vidrio o líquido con color: el color que queda tras recorrer `attenuationDistance` metros por dentro. */
  attenuationColor?: string
  attenuationDistance?: number
  /** Lámina fina por encima que da colores según el ángulo (pompa, aceite, metal calentado): su grosor en NANÓMETROS (0 = no hay) y su índice. */
  film?: number
  filmIor?: number
  /** Vidrio que separa los colores (prisma, diamante): 20 entre su número de Abbe, como en glTF. 0.36 el diamante, 0.6 el cristal de plomo. */
  dispersion?: number
}
export const EXTRA_DEFAULTS = { specular: 1, coat: 0, coatRoughness: 0.05, sheen: 0, sheenColor: "#ffffff", sheenRoughness: 0.4, translucency: 0, subsurface: 0, subsurfaceRadius: 0.01, diffuseRoughness: 0, anisotropy: 0, grain: "auto", hair: 0, attenuationColor: "#ffffff", attenuationDistance: 0.1, film: 0, filmIor: 1.33, dispersion: 0 } as const
export const EXTRA_KEYS = Object.keys(EXTRA_DEFAULTS) as (keyof MaterialExtra)[]
/** Las que una capa puede cambiar punto a punto, en el orden en que viajan (LayerIR.extra y SURF.SPECULAR en adelante). */
export const LAYER_EXTRAS = ["specular", "coat", "coatRoughness", "sheen", "translucency", "subsurface", "film"] as const
/** El grosor de la lámina viaja en micras: así, como las demás, va de 0 a 1. */
export const carried = (k: (typeof LAYER_EXTRAS)[number], v: number): number => (k === "film" ? v / 1000 : v)

// ------------------------------------------------------------------ datos por objeto (hilo del motor → cualquier hilo)

/**
 * Campo de aristas de un objeto, en el espacio de patrón: lo usan las máscaras `edges` y `cavity`.
 * Todo son arrays tipados (clonables y compartibles). Lo construye y lo consulta src/tex/edgefield.ts; para el
 * resto es opaco. Fórmula (por arista e, ángulo diedro θ_e con signo: + convexo, − cóncavo):
 *   S(p) = Σ_e θ_e · (w / w_e) · ∫_segmento k(d(p, t) / w_e) dt / (16 · w_e / 15),   k(u) = (1 − u²)²,  u < 1
 * con w_e = w para aristas vivas (θ_e > ángulo de suavizado del objeto) y w_e = max(w, h_e) para las que se sombrean
 * lisas, h_e = (área_f0 + área_f1) / (2 · longitud_e). Convexas y cóncavas se suman por separado (radianes).
 */
export type EdgeFieldData = {
  /** Lado de la celda de la rejilla dispersa, en metros. */
  cell: number
  /** Anchura máxima de consulta para la que se construyó. */
  maxWidth: number
  /** 8 números por arista: ax, ay, az, bx, by, bz, θ (radianes, con signo), h_e (0 si es viva). */
  seg: Float32Array
  /** Tabla hash abierta de celdas: clave de celda por ranura (−1 = vacía) … */
  keys: Int32Array
  /** … y por ranura el tramo [start[i], start[i + 1]) dentro de `list`. Longitud = keys.length + 1. */
  start: Uint32Array
  /** Índices de arista de cada celda, seguidos: primero las de ángulo positivo y, desde el final hacia atrás, las de negativo. */
  list: Uint32Array
  /** Origen de la rejilla (esquina mínima de la caja del objeto, en el mismo espacio que `seg`). */
  origin: [number, number, number]
  /** Las aristas pequeñas van juntas (una malla muy densa): para anchuras bastante menores que `maxWidth` ya no es exacto. */
  gathered?: true
}

/**
 * Todo lo que el evaluador necesita de UN objeto. Lo calcula `prepareTexture` (src/tex/prepare.ts) en el hilo
 * principal; es clonable (structuredClone / postMessage) y no contiene funciones.
 */
export type TexPrep = {
  /** Material de cada ranura del objeto (al menos una: sin materiales, el de por defecto). */
  slots: MaterialJSON[]
  /** Matriz local → espacio de patrón: texFrame · diag(escala del objeto en el mundo). Identidad casi siempre. */
  toTex: Mat4
  /** Tamaño característico D y caja del objeto, en espacio de patrón (resuelven los "auto" y los "%"). */
  D: number
  min: Vec3
  max: Vec3
  /**
   * Una máscara por nodo { region } o { faces } de las capas, EN EL ORDEN en que los devuelve
   * `faceMaskNodes(slots)` (src/tex/grammar.ts). Un byte por TRIÁNGULO de toTriangles(evaluatedMesh(o)): 0 o 255.
   */
  faceMasks: Uint8Array[]
  /**
   * De un punto del patrón (q) al espacio en el que están `edges` y `uv`: (q − t) · k. Ese espacio tiene la forma del
   * objeto a tamaño unidad, así que las copias de una malla a distinto tamaño comparten los datos.
   */
  unit: { k: number; t: Vec3 }
  /** Campo de aristas (a tamaño unidad), o null si ninguna capa usa edges ni cavity. */
  edges: EdgeFieldData | null
  /** Número propio del objeto (sale de su id): hace distintas dos piezas con el mismo material. */
  rnd: number
  /** Solo si algún material va por partes: la de cada triángulo y, de cada una, su eje más largo (0, 1, 2) y su centro. */
  parts: { of: Uint16Array; axis: Uint8Array; centre: Float32Array } | null
  /** Las fotos que usan sus materiales, por la clave de sus mapas (photoKey). Las que faltan no están. */
  photos: Record<string, PhotoData>
  /** Solo si alguna foto sigue las UV de la malla: 8 números por triángulo, a tamaño unidad (ver PhotoIR.uv). */
  uv: Float32Array | null
  /** Las marcas que usan sus materiales, por nombre: lo que valen en las tres esquinas de cada triángulo, 10 bits cada una. Las que faltan no están. Y dónde están las esquinas. */
  marks: Record<string, Uint32Array>
  /** De cada juego de colores que se usa, lo que vale el 1 de cada canal: van repartidos entre cero y su mayor valor, para no perder los oscuros. Su cuarto número, si alguno deja ver lo de debajo. */
  tops?: Record<string, readonly number[]>
  /** Como `uv`, de los juegos de UV de más que piden sus fotos. */
  sheets?: Record<string, Float32Array>
  spots?: { P: Float32Array; corner: Uint32Array }
  /** Avisos para la IA («la capa "vientre" no hace nada en "dragon": no tiene la región ...»). */
  warnings: string[]
  /** Igual en dos objetos con la misma malla y los mismos materiales, aunque estén en otro sitio o tengan otro tamaño. */
  kin: string
  /** Igual que `kin`, y también en dos copias que solo se distinguen en su tono y en qué trozo del dibujo les toca. */
  like: string
  /** Ese tono (ver ownTone en prepare.ts). */
  tone: [number, number, number]
}

// ------------------------------------------------------------------ evaluador (cualquier hilo)

/**
 * Posiciones dentro del `out` de `TexEval.surface` (Float64Array de SURF_SIZE). De SPECULAR a SUBSURFACE las pueden
 * cambiar las capas; de SHEEN_R en adelante son del material entero. EXT = 1 si algo de SPECULAR en adelante no vale lo
 * de siempre: con 0, quien sombrea se ahorra mirarlo.
 */
export const SURF = {
  R: 0, G: 1, B: 2, METALLIC: 3, ROUGHNESS: 4, ER: 5, EG: 6, EB: 7, OPACITY: 8, TRANSMISSION: 9, IOR: 10, HEIGHT: 11,
  SPECULAR: 12, COAT: 13, COAT_ROUGHNESS: 14, SHEEN: 15, TRANSLUCENCY: 16, SUBSURFACE: 17,
  SHEEN_R: 18, SHEEN_G: 19, SHEEN_B: 20, SHEEN_ROUGHNESS: 21, DIFFUSE_ROUGHNESS: 22, ANISOTROPY: 23,
  /** 0, 1, 2 = eje x, y, z del objeto; 3 = alrededor de z. */
  GRAIN: 24,
  /** Radio de dispersión (metros) y absorción por metro, por canal. */
  RADIUS_R: 25, RADIUS_G: 26, RADIUS_B: 27, SIGMA_R: 28, SIGMA_G: 29, SIGMA_B: 30,
  EXT: 31,
  /** Lámina fina: grosor en micras e índice. Y cuánto separa los colores el vidrio. */
  FILM: 32, FILM_IOR: 33, DISPERSION: 34,
} as const
export const SURF_SIZE = 36
/** Dónde va cada una de LAYER_EXTRAS. */
export const EXTRA_AT = [SURF.SPECULAR, SURF.COAT, SURF.COAT_ROUGHNESS, SURF.SHEEN, SURF.TRANSLUCENCY, SURF.SUBSURFACE, SURF.FILM] as const

/**
 * El evaluador compilado de un objeto: `compileTexture(prep)` en src/tex/eval.ts. Un árbol de cierres creado una
 * vez; evaluar no reserva memoria. Determinista: mismos argumentos → mismos números en cualquier hilo.
 *
 * COORDENADAS: (px, py, pz) y (nx, ny, nz) van en ESPACIO DE PATRÓN. Quien llama multiplica antes por la matriz que
 * le convenga (prep.toTex desde local; prep.toTex · mundo⁻¹ desde el mundo). La normal es la suavizada, unitaria.
 * `tri` es el índice de triángulo de toTriangles(evaluatedMesh(o)) (para las máscaras por caras).
 */
export interface TexEval {
  /** true si la ranura no tiene capas: `surface` devuelve siempre los valores base (se puede evaluar una sola vez). */
  flat(slot: number): boolean
  /** true si alguna capa de la ranura tiene `height` (solo entonces merece la pena pedir el gradiente). */
  hasHeight(slot: number): boolean
  /** true si el relieve de la ranura solo se conoce por su gradiente (fotos, losas inclinadas): `height` no lo da. */
  hasSlope(slot: number): boolean
  /**
   * Evalúa la ranura en un punto. Escribe en `out` (SURF): color y emisión en LINEAL (emisión ya multiplicada por
   * su fuerza), metallic, roughness, opacity, transmission, ior y la altura en metros.
   * `lod` 0 = completo. `lod` 1 = barato, para rebotes: como mucho 2 octavas de ruido, sin breakup, y
   * edges/cavity valen 0.
   */
  surface(slot: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number, lod: 0 | 1, out: Float64Array): void
  /** Solo la altura (metros) de las capas con `height`. 0 si no hay. */
  height(slot: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number): number
  /**
   * Gradiente de la altura en espacio de patrón por diferencias centrales de paso `eps` (6 tomas de `height`).
   * Escribe (∂h/∂x, ∂h/∂y, ∂h/∂z) en out[0..2]. Relieve: n' = normalize(n − (g − (g·n) n)), con |g tangente| ≤ 4.
   * `quick`: para una vista rápida, solo lo que cambia a lo largo de la cara, con 3 tomas.
   */
  heightGradient(slot: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number, eps: number, out: Float64Array, quick?: boolean): void
  /** Opacidad de una ranura cuando la decide solo el recorte de una foto; −1 si hay que evaluar el material entero. */
  cut(slot: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number): number
  /**
   * Valor (0..1, ya con `amount`) de la capa `layer` de la ranura en un punto: para `ask { what: "texture" }` y
   * para resaltar una capa en `look`.
   */
  layerAmount(slot: number, layer: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number): number
}

// ------------------------------------------------------------------ atlas y horneado

/**
 * Atlas UV automático de una malla (src/tex/atlas.ts). CONVENCIÓN ÚNICA para horneado, visor y GLB:
 *  · UV en [0, 1] con el origen ARRIBA-IZQUIERDA y v hacia abajo (como glTF). El píxel (0, 0) de la imagen es la
 *    esquina superior izquierda. Las mismas UV sirven al visor (texturas con flipY = false) y al GLB.
 *  · Cada cara pertenece a una carta. Las cartas se proyectan en ortográfica sobre el plano perpendicular a su eje
 *    A (unitario, hacia fuera) con base U_c, V_c = A × U_c; se giran, NUNCA se reflejan (jacobiano UV positivo).
 *  · Misma escala para todas las cartas: densidad de texel uniforme.
 *  · Tangente por esquina al estilo MikkTSpace: T = normalize(S − (S·N) N), con S la suma, ponderada por el ángulo,
 *    de ∂p/∂u de los triángulos que comparten vértice, carta y normal. Bitangente B = cross(N, T) · w, con w = +1.
 *    El mapa de normales es tipo OpenGL: +verde = +B.
 */
export type Atlas = {
  /** Lado del atlas en píxeles para el que se empaquetó. */
  size: number
  /** 6 números por triángulo de toTriangles: u, v de cada esquina. */
  uv: Float32Array
  /** 9 números por triángulo: tangente unitaria (espacio local) de cada esquina. w es siempre +1. */
  tangent: Float32Array
  /** Carta de cada triángulo. */
  triChart: Uint32Array
  charts: number
  /** Texels por metro (espacio local) del empaquetado. */
  texelsPerMeter: number
  /** Fracción del atlas ocupada por cartas (0..1). */
  used: number
}

export type BakeMap = "color" | "orm" | "normal" | "emissive"

/**
 * Resultado de hornear un objeto (src/tex/bake.ts). Cada mapa es RGBA de 8 bits, filas de arriba abajo.
 *  · color: sRGB, alfa = opacidad (sin premultiplicar).
 *  · orm: lineal; R = 255 (o la transmisión, si `glass`), G = rugosidad, B = metal.
 *  · normal: lineal, espacio tangente (ver Atlas); plano = (128, 128, 255).
 *  · emissive: sRGB de emisión_lineal / maxEmission.
 * Solo se generan los mapas que hacen falta: sin relieve no hay `normal`; sin emisión no hay `emissive`.
 * TODOS los texels quedan rellenos (también fuera de las cartas) para que los mipmaps no sangren.
 */
export type BakeResult = {
  size: number
  maps: Partial<Record<BakeMap, Uint8Array>>
  /** Emisión máxima (lineal) por la que se dividió el mapa `emissive`; 0 si no hay. */
  maxEmission: number
  /** "mask": recortada (se ve o no se ve: hojas, rejas). "blend": translúcida en alguna parte. */
  alpha: "opaque" | "mask" | "blend"
  /** true si el canal R de `orm` lleva la transmisión (vidrio) de cada punto, porque no es la misma en todo el objeto. */
  glass: boolean
}
