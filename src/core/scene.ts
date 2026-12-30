// Lo que hace falta para la imagen final además de las mallas: luces, cámaras y los ajustes de la escena
// (entorno, fondo, suelo, exposición). Son datos del documento, así que pasan por el historial como todo lo demás.
//
// ORIENTACIÓN (la de Blender): una luz o una cámara mira hacia su -Z local, con +Y local arriba.
// Nadie escribe esos ángulos a mano: las operaciones reciben `at` + `lookAt` y calculan la rotación (aimEuler).
//
// TABLA DE UNIDADES. Es el contrato entre el trazador (src/render), el visor (three.js) y la exportación a glTF.
// Coincide con Cycles (medido contra Blender 5.2) y con las fórmulas de three.js 0.187.
//
//   tipo    `power` es…              magnitud física                         en three.js (asignar .intensity)
//   point   vatios                   I = power / (4π)  W/sr                  PointLight.intensity = power / (4π), decay 2
//   spot    vatios (no se            I = power / (4π)  W/sr en el eje        SpotLight.intensity = power / (4π),
//           renormaliza al cerrar)   máscara = smoothstep(cos(a/2),          angle = rad(angle) / 2, penumbra = blend
//                                    cos((a/2)(1 − blend)), cos θ)
//   sun     W/m² de cara al sol      E = power                               DirectionalLight.intensity = power
//   area    vatios                   L = power / (π · ancho · alto), 1 cara  RectAreaLight.intensity = power / (π · w · h)
//
//   · point/spot con `radius` r > 0 son una esfera de radiancia L = power / (4π² r²) (sombras suaves).
//   · sun con `angle` a > 0 (diámetro angular en grados): disco de radiancia L = E / (π · sin²(a/2)).
//   · Ancla de exposición: con exposición 0, radiancia 1.0 = un blanco mate bajo E = π W/m².
//     Por eso existe `level` en las operaciones: level 1 = E = π W/m² en el punto al que se apunta («bien iluminado»).
//   · Entorno: su radiancia se multiplica por `strength`. En three: scene.environmentIntensity = strength.
//   · Exposición: factor = 2^EV antes de la curva de tono. En three: renderer.toneMappingExposure = 2^EV.
//   · Curva "agx" = AgXToneMapping de three, la de Blender por defecto; "neutral" = Khronos PBR Neutral (NeutralToneMapping de three); "filmic" = ACES de Hill con el ×1/0.6 de three.

import type { Night } from "../render/night.ts"
import type { LayerDef } from "./layers.ts"
import type { Title } from "./title.ts"
import { DEFAULT_MIX, type Mixdown, type Sound } from "./sound.ts"
import type { Vec3 } from "../math/vec.ts"
import type { DrawnSheet } from "../draw/pens.ts"
import type { Collections } from "./collections.ts"
import type { Footage } from "../tex/types.ts"
import type { Motion } from "./motion.ts"
import type { GasFilm } from "../gas/film.ts"

/** Lúmenes por vatio al pasar a glTF y al volver, que mide la luz como la ve el ojo. Los mismos que usa Blender. */
export const LUMENS = 683

export type LightType = "point" | "spot" | "sun" | "area"

export type LightDef = {
  readonly type: LightType
  /** Color "#rrggbb". */
  readonly color: string
  /** Vatios (point, spot, area) o W/m² (sun). Ver la tabla de arriba. */
  readonly power: number
  /** point y spot: radio de la bombilla en metros (0 = sombras duras; más = más suaves). */
  readonly radius: number
  /** spot: abertura total del cono en grados. sun: diámetro angular del disco en grados (más = sombra más suave). */
  readonly angle: number
  /** spot: fracción del cono que se difumina en el borde (0 = corte seco, 1 = todo degradado). */
  readonly blend: number
  /** area: tamaño [ancho, alto] en metros del rectángulo (plano XY local; emite hacia -Z local). */
  readonly size: readonly [number, number]
  /** Si proyecta sombras. */
  readonly shadow: boolean
  /** Hasta cuántos metros llega: se apaga poco a poco y más allá no da nada. Sin él, como las de verdad. No va con el sol. */
  readonly reach?: number
  /** Solo alumbra a estos objetos y a lo que cuelga de ellos. Sin él, a todos. */
  readonly only?: readonly string[]
  /** Punto del mundo al que se apuntó al crearla o moverla (para volver a apuntar al cambiarla de sitio). */
  readonly aim: Vec3 | null
  /** Lo que lleva delante, o hacia dónde reparte su luz. */
  readonly pattern?: LightPattern
}
/**
 * Un dibujo que se pone delante de un foco o del sol (`gobo`, uno de los hechos, o `image`), o lo que da una bombilla hacia cada lado según su
 * catálogo (`ies`). `soft`: lo borroso, de 0 a 1; `dark`: lo que se cuela por lo tapado; `scale`: en el sol, los metros que mide el dibujo; en un
 * foco, qué parte del cono llena; `turn`: grados que gira.
 */
export type LightPattern = { readonly gobo?: string; readonly image?: string; readonly ies?: string; readonly soft: number; readonly dark: number; readonly invert: boolean; readonly seed: number; readonly scale: number; readonly turn: number }

export type CameraDef = {
  /** Distancia focal en milímetros sobre un sensor de 36 mm en el lado mayor (50 = normal, 85 = retrato, 24 = angular). */
  readonly lens: number
  /** Punto del mundo al que mira. */
  readonly aim: Vec3 | null
  /** Apertura (número f): 1.8 desenfoca mucho lo que no está a la distancia de enfoque, 16 casi nada. null = todo enfocado. */
  readonly fstop?: number | null
  /** Qué queda nítido: un objeto (id), un punto del mundo, o null = a donde mira. */
  readonly focus?: string | Vec3 | null
  /** Palas del diafragma: las luces desenfocadas salen con esa forma (0 = redondas). */
  readonly blades?: number
  /** Compensación de exposición en pasos: se suma a la de la escena. Animada, es una cámara en automático que se acostumbra a la luz. */
  readonly exposure?: number
  /** Ortográfica (planos, alzados): metros que abarca el lado mayor de la imagen. null = con perspectiva. */
  readonly ortho?: number | null
  /** Lo que la lente dobla las rectas (core/eye.ts, `Bend`). null = nada. */
  readonly bend?: readonly [k1: number, k2: number] | null
  /** Ojo de pez: los grados que abarca de esquina a esquina; con `circle`, los de su círculo entero, con negro alrededor. */
  readonly fisheye?: { readonly degrees: number; readonly circle: boolean } | null
  /** Lente corrida sin girar la cámara: a la derecha y hacia arriba, en partes del lado mayor de la imagen. */
  readonly shift?: readonly [number, number] | null
  /** Las verticales salen rectas: la cámara se queda a nivel y es la lente la que se corre hasta lo que mira (core/eye.ts). */
  readonly upright?: boolean
  /** Giro sobre su eje en grados, para volver a apuntarla igual. La orientación de verdad es la del objeto. */
  readonly roll?: number
  /** La foto que se hizo desde aquí: con ella se compara el modelo (camera.match). */
  readonly photo?: CameraPhoto | null
}

/** Qué parte de una foto es el sujeto, dicho por quien la ha mirado. En fracciones de la imagen (0 a 1). Sin nada, se busca solo. */
export type SubjectHint = { readonly all?: boolean; readonly box?: readonly [number, number, number, number]; readonly inside?: readonly (readonly [number, number])[]; readonly outside?: readonly (readonly [number, number])[]; /** El contorno a ojo, con unos cuantos puntos. */ readonly outline?: readonly (readonly [number, number])[] }
export type CameraPhoto = {
  /** Archivo dentro de proyectos/. */
  readonly image: string
  /** Sus píxeles, ancho y alto. */
  readonly pixels: readonly [number, number]
  readonly subject: SubjectHint | null
  /** Con qué se compara (ids). null = todo lo que se ve menos el suelo. */
  readonly target: readonly string[] | null
  /** Lo que se sabe del sujeto y de la cámara, para volver a ajustarla: metros de alto o de ancho, y la focal en mm. */
  readonly known?: { readonly height?: number; readonly width?: number; readonly lens?: number }
  /** Si es un vídeo (camera.track): sus fotogramas. Entonces `image` es el primero. */
  readonly video?: Footage
}

export type EnvironmentPreset = "studio" | "soft" | "sky" | "color" | "image"

/** Un mechón colocado: de la cabeza a la cola, en grados: [rumbo (como `sunAzimuth`), altura]. */
export type Wisp = {
  readonly from: readonly [number, number]
  readonly to: readonly [number, number]
  /** Ancho del haz en grados. */
  readonly width: number
  /** Lo que tapa donde es más denso, de 0 a 1. */
  readonly opacity: number
  /** Cuánto se arquea: lo que se aparta el centro, en largos (positivo, hacia arriba yendo de izquierda a derecha). */
  readonly bend: number
  /** 0 = parejo, se afina por las dos puntas; 1 = gancho: cabeza densa y cola que se abre y se deshace. */
  readonly hook: number
  /** 0 = fibras nítidas; 1 = velo difuso. */
  readonly soft: number
}
export const DEFAULT_WISP = { width: 3, opacity: 0.5, bend: 0, hook: 0, soft: 0.2 } as const

/** Las nubes altas de un cielo. */
export type Clouds = {
  /** Cuánto cielo ocupan los que salen solos: 0 ninguno, 0.3 unos pocos mechones, 1 cubierto. */
  readonly amount: number
  /** Hacia dónde los peina el viento, como `sunAzimuth`. */
  readonly heading: number
  /** Tamaño de los mechones: 1 = unos 4 km de largo a 9 km de alto. */
  readonly size: number
  readonly opacity: number
  readonly seed: number
  /** Mechones puestos a mano, además de los que salen solos. */
  readonly wisps: readonly Wisp[]
}
export const DEFAULT_CLOUDS: Clouds = { amount: 0.3, heading: 90, size: 1, opacity: 0.5, seed: 1, wisps: [] }

/** El sol de un cielo físico. Azimut como en `look`: 0 = de frente (−Y), 90 = por la derecha. */
export type SkySun = {
  /** Altura sobre el horizonte en grados (90 = cenit; negativo = ya se ha puesto). */
  readonly elevation: number
  readonly azimuth: number
  /** Bruma: 1 = día claro, 0 = aire de montaña, 5 = calima. */
  readonly haze: number
  /** Diámetro aparente en grados (0.53 el real; más = sombras más suaves, como con nubes finas). */
  readonly size: number
  /** Lo que tiene delante: la sombra de unas hojas, de una persiana. */
  readonly pattern?: LightPattern
  /** A cuántos metros se está: arriba hay menos aire por medio y el cielo es más oscuro. Sin él, casi a ras del mar. */
  readonly altitude?: number
  /** Color que tiñe la franja del horizonte: el polvo de un valle, el cinturón rosado frente a un sol bajo. */
  readonly belt?: string
  /** Filtro polarizador delante de la cámara, 0..1: oscurece el cielo a 90° del sol. No cambia lo que ilumina. */
  readonly polarizer?: number
  /** Nubes altas (ver src/render/cirrus.ts). */
  readonly clouds?: Clouds
  /** Estrellas y luna (src/render/night.ts). */
  readonly night?: Night
  /** Si se puso por la hora: de aquí salen la altura y el rumbo. `day`: del año, de 1 a 365; `north`: hacia dónde está el norte, como `azimuth`. */
  readonly when?: { readonly hour: number; readonly day: number; readonly latitude: number; readonly north: number; /** Con ellas la hora es la del reloj de ese sitio: los grados al este de Greenwich, y las horas de su huso. */ readonly longitude?: number; readonly utc?: number }
}
export const DEFAULT_SUN: SkySun = { elevation: 40, azimuth: -50, haze: 1, size: 0.53 }

export type Environment = {
  /**
   * Qué rodea a la escena, la ilumina y se ve en los reflejos:
   * studio = fondo gris suave con cajas de luz (foto de producto) · soft = cúpula uniforme, sin sombras marcadas ·
   * sky = cielo físico con su sol (`sun`) · image = foto esférica HDR (`image`) · color = degradado propio con top,
   * horizon y bottom.
   */
  readonly preset: EnvironmentPreset
  /** Multiplicador de la luz del entorno (0 = apagado). */
  readonly strength: number
  /** Giro del entorno alrededor de Z, en grados. */
  readonly rotation: number
  /** Solo con preset "color": cielo, horizonte y suelo. */
  readonly top: string
  readonly horizon: string
  readonly bottom: string
  /** Solo con "sky". null = el cielo sencillo de antes de la 0.6 (documentos antiguos): un degradado azul, sin sol. */
  readonly sun?: SkySun | null
  /** Solo con "image": archivo .hdr, .exr o .tif de reales dentro de proyectos/. */
  readonly image?: string | null
}

/**
 * Fondo de la imagen final: lo que ve la cámara donde no hay objetos. NO ilumina (eso lo hace el entorno).
 * Un color "#rrggbb", un degradado vertical { top, bottom }, "environment" (se ve el entorno) o "transparent".
 */
export type Background = "environment" | "transparent" | string | { readonly top: string; readonly bottom: string }

/**
 * De luz a imagen. agx = la de Blender: natural, las luces altas se apagan hacia el blanco · neutral = deja el color
 * del material tal cual (catálogo de producto con fondo claro) · filmic = más contraste y color, de cine.
 */
export type Tone = "agx" | "neutral" | "filmic"
export const TONES: readonly Tone[] = ["agx", "neutral", "filmic"]

/** Niebla de la escena: una capa pareja desde `base` hasta `height` metros más arriba que por encima se desvanece. */
export type FogDef = {
  /** Hasta dónde se ve, en metros: a esa distancia lo que hay detrás ha perdido el 98 % de su contraste. */
  readonly visibility: number
  readonly color: string
  /** Alto de la capa en metros; null = hasta lo más alto de lo que se ve. */
  readonly height: number | null
  /** En cuántos metros se desvanece por encima (cae a un tercio); null = un cuarto del alto. */
  readonly fade: number | null
  /** Dónde empieza; null = en el suelo. */
  readonly base: number | null
  /** Cuánto sigue la luz de frente al chocar: 0 = se reparte igual, 0.8 = niebla cerrada (brilla mirando hacia la luz). */
  readonly forward: number
}
export const DEFAULT_FOG: FogDef = { visibility: 30, color: "#ffffff", height: null, fade: null, base: null, forward: 0.35 }
/** Extinción por metro de una niebla en la que se ve hasta esa distancia (Koschmieder: queda un 2 % de contraste). */
export const fogDensity = (visibility: number): number => 3.912 / visibility

/** El aire de aquí a lo lejos (perspectiva aérea): lo distante se aclara, se azulea y pierde contraste. */
export type AerialDef = {
  /** Hasta dónde se ve abajo, donde el aire es más denso, en metros. */
  readonly visibility: number
  /** En cuántos metros de subida el aire se queda en un tercio; null = igual de denso a cualquier altura. */
  readonly height: number | null
  /** Altura donde es más denso: el fondo del valle, el mar. */
  readonly base: number
  /** El aire de más abajo de la primera altura está a la sombra (un valle al amanecer) y toma el color del cielo; a la segunda ya le da el sol. null = todo al sol. */
  readonly shade: readonly [number, number] | null
  /** Tinte. Blanco = el color del propio cielo. */
  readonly color: string
  /** Cuánto más desvía el azul que el rojo: 0 = bruma gris, 1 = aire de campo, 4 = aire puro. */
  readonly blue: number
  /** Jirones de niebla, de bordes difusos: dónde está cada uno, lo que mide y cuánto tapa por su centro. */
  readonly banks?: readonly { readonly at: Vec3; readonly size: Vec3; readonly opacity: number }[]
}
export const DEFAULT_AERIAL: AerialDef = { visibility: 40000, height: 1500, base: 0, shade: null, color: "#ffffff", blue: 1 }

/** Lo que el viento arrastra a ras de suelo: nieve en polvo, arena, polvo. Hebras tenues que corren con él. */
export type DriftDef = {
  /** Hacia dónde sopla y a cuántos metros por segundo. */
  readonly wind: readonly [number, number]
  /** Cuánto tapa lo más espeso visto desde arriba, 0..1; o una lista de [segundo, cuánto], de menos a más. */
  readonly amount: number | readonly (readonly [number, number])[]
  /** En cuántos metros por encima del suelo cae a un tercio. */
  readonly height: number
  /** Lo que mide de largo una hebra, en metros. */
  readonly size: number
  /** 0 = pasa sin parar por todas partes; 1 = rachas sueltas. */
  readonly gust: number
  /** Los objetos por los que corre; null = un suelo llano. */
  readonly on: readonly string[] | null
  readonly color: string
  /** Hasta qué distancia de la cámara se mira, en metros. */
  readonly reach: number
  readonly seed: number
  /** El segundo en que se mira. Solo lo lleva una escena puesta en un instante. */
  readonly now?: number
}
export const DEFAULT_DRIFT: DriftDef = { wind: [6, 0], amount: 0.2, height: 0.12, size: 0.6, gust: 0.5, on: null, color: "#ffffff", reach: 25, seed: 1 }

/** "gas": lo que ha salido de una simulación (volume.simulate); su humo va en `film`. */
export type VolumeShape = "plume" | "flame" | "cloud" | "ball" | "box" | "cylinder" | "bank" | "body" | "gas"
/**
 * Humo, vapor, nube o fuego: una caja de `size` metros con el origen en el centro de su base. Lo que tapa no cambia al
 * escalarla. La rejilla de densidad sale de aquí (src/volume/recipe.ts).
 */
export type VolumeDef = {
  readonly shape: VolumeShape
  readonly size: Vec3
  /** Cuánto tapa mirado de frente en su parte espesa, de 0 a 0.999. */
  readonly opacity: number
  /** Color de lo que flota: blanco = no se come nada de luz. */
  readonly color: string
  readonly forward: number
  /** Cuánto se deshilacha (0 = forma lisa), lo que miden los remolinos en metros y cómo de difuso es el borde. */
  readonly billow: number
  readonly grain: number
  readonly soft: number
  readonly seed: number
  /** Celdas de la rejilla en su lado mayor. */
  readonly cells: number
  /**
   * Luz propia: color donde es denso, color en los bordes y fuerza (como la de un material que brilla). `reach`: cuántas
   * veces más ilumina alrededor de lo que se ve brillar; 1 es lo físico, pero entonces una llama sale quemada en
   * cualquier foto en la que se vea lo que alumbra.
   */
  readonly glow: { readonly color: string; readonly edge: string; readonly strength: number; readonly reach: number } | null
  /** Solo en "body": cuánto se está dentro de la malla de la que salió, en una rejilla pequeña. */
  readonly body?: { readonly cells: Vec3; readonly data: string }
  /** Cómo se mueve: a cuántos metros por segundo sube y lo que lo empuja el viento, y de qué segundo a cuál sale (null: siempre). Sin él, quieto. */
  readonly flow?: { readonly speed: number; readonly wind: readonly [number, number]; readonly start: number | null; readonly end: number | null }
  /** Solo en "gas": lo simulado, fotograma a fotograma. */
  readonly film?: GasFilm
  /** El segundo en que se mira. Solo lo lleva una escena puesta en un instante. */
  readonly now?: number
}
/** Lo mismo para contarlo o compararlo en letras: de una simulación, sus señas y no sus megas. */
export const toldVolume = (v: VolumeDef | undefined): object | undefined => (v?.film ? { ...v, film: { start: v.film.start, seconds: Math.round((v.film.frames.length / v.film.fps) * 1000) / 1000, loop: v.film.loop, frames: v.film.frames.length, cells: v.film.cells, bytes: v.film.data.length } } : v)

export type SceneSettings = {
  readonly environment: Environment
  readonly background: Background
  /** "shadow": suelo invisible que solo recoge sombras (y rebota algo de luz). "none": sin suelo. */
  /** "elsewhere": en una capa, el suelo está pero su sombra va en otra (core/layers.ts). No se guarda ni se pide. */
  readonly floor: "shadow" | "none" | "elsewhere"
  /** Altura del suelo; null = el punto más bajo de lo que se ve. */
  readonly floorHeight: number | null
  /** Niebla en toda la escena; null = aire limpio. */
  readonly fog: FogDef | null
  /** El aire de aquí a lo lejos; null = ninguno. */
  readonly aerial: AerialDef | null
  /** Lo que el viento arrastra a ras de suelo; null = nada. */
  readonly drift: DriftDef | null
  /** Exposición en pasos (EV): +1 duplica la luz. "auto" la calcula midiendo la luz que llega al sujeto. */
  readonly exposure: number | "auto"
  /** Curva de la imagen (ver Tone). */
  readonly tone: Tone
  /** Retoques de cámara. Contraste y saturación: 1 = sin tocar. Calidez −1 (azul) a 1 (ámbar), 0 = sin tocar. */
  readonly contrast: number
  readonly saturation: number
  readonly warmth: number
  /** Tinte: −1 verde, 1 magenta, 0 sin tocar. */
  readonly tint: number
  /** Cuánto color pierde lo oscuro, como en una película: 0 (nada) a 1 (sombras grises). */
  readonly faded: number
  /** Luz que se esparce dentro del objetivo y levanta los negros, en luz ya expuesta (el gris medio es 0.18). 0 = ninguna. */
  readonly lift: number
  /** Cuánto se libran de `saturation` los colores ya puros (una tela naranja), de 0 a 1. */
  readonly vivid: number
  /** Resplandor alrededor de lo muy brillante, como en un objetivo de verdad, 0..1 (0 = ninguno). */
  readonly bloom: number
  /** Esquinas más oscuras, 0..1. */
  readonly vignette: number
  /** Cámara activa (id) o null: sin cámara, el render encuadra solo. */
  readonly camera: string | null
  /** Proporción ancho/alto de la imagen final (1.333 = 4:3). Única fuente: la usan render, look por cámara y el visor. */
  readonly aspect: number
  /** Cómo se dibuja (render { drawn: true }): de dónde viene la luz y cómo es la línea. */
  readonly drawn?: DrawnSheet
  /** Lo que suena, y cómo se mezcla. */
  readonly sounds: readonly Sound[]
  readonly mix: Mixdown
  /** Lo que se escribe encima de la imagen. */
  readonly titles: readonly Title[]
  /** Las capas en que se reparte la imagen (render { layers: true }), de atrás adelante. */
  readonly layers?: readonly LayerDef[]
  /** Las funciones que se guardan para todos los guiones: { mano: "function dedo(…) { … }" }. */
  readonly library?: Readonly<Record<string, string>>
  /** Las colecciones que se han hecho, encendidas o apagadas, y si se ven solo algunas (core/collections.ts). */
  readonly collections?: Collections
  readonly only?: readonly string[]
  /** Cómo cambia la propia escena en el tiempo: el sol, la niebla, la exposición. */
  readonly motion?: Motion
  /** Momentos con nombre: valen como segundo en cualquier orden, y pueden cambiar de cámara. */
  readonly marks?: readonly Mark[]
}

/** Un momento con nombre. `camera`: desde ahí se mira por esa. */
export type Mark = { readonly name: string; readonly time: number; readonly camera?: string; readonly mix?: number; readonly note?: string }

export const DEFAULT_LIGHT: LightDef = { type: "point", color: "#ffffff", power: 100, radius: 0.05, angle: 45, blend: 0.15, size: [1, 1], shadow: true, aim: null }
export const DEFAULT_CAMERA: CameraDef = { lens: 50, aim: null, fstop: null, focus: null, blades: 0 }

export const DEFAULT_SCENE: SceneSettings = {
  environment: { preset: "studio", strength: 1, rotation: 0, top: "#bcd3f2", horizon: "#e8eef5", bottom: "#4a4f57", sun: null, image: null },
  background: { top: "#46566b", bottom: "#1b212b" },
  floor: "shadow",
  floorHeight: null,
  fog: null,
  aerial: null,
  drift: null,
  exposure: "auto",
  tone: "agx",
  contrast: 1,
  saturation: 1,
  warmth: 0,
  tint: 0,
  faded: 0,
  lift: 0,
  vivid: 0,
  bloom: 0,
  vignette: 0,
  camera: null,
  aspect: 4 / 3,
  sounds: [],
  mix: DEFAULT_MIX,
  titles: [],
}

/** Lado del sensor en milímetros que se usa para pasar de distancia focal a ángulo de visión (sobre el lado mayor). */
export const SENSOR = 36

/** tan del semiángulo de visión horizontal y vertical de una focal, para una proporción ancho/alto. */
export function lensTangents(lens: number, aspect: number): { tanX: number; tanY: number } {
  const t = SENSOR / 2 / lens
  return aspect >= 1 ? { tanX: t, tanY: t / aspect } : { tanX: t * aspect, tanY: t }
}

/** Entre qué distancias se ve nítido (círculo de confusión de 0.03 mm sobre 36 mm). `far` = Infinity si llega al infinito. */
export function sharpRange(lens: number, fstop: number, focus: number): { near: number; far: number } {
  const f = lens / 1000, H = (f * f) / (fstop * 0.00003) + f
  return { near: (focus * (H - f)) / (H + focus - 2 * f), far: focus >= H ? Infinity : (focus * (H - f)) / (H - focus) }
}

/**
 * Irradiancia (W/m²) que una luz de `power` da en un punto a distancia `d` sobre su eje, en una superficie que la
 * mira de frente. Es la inversa de `powerForIrradiance`; la usa `ask { what: "lights" }`.
 */
export function irradianceOnAxis(l: Pick<LightDef, "type" | "power" | "size">, d: number): number {
  if (l.type === "sun") return l.power
  const dd = Math.max(d, 1e-6)
  if (l.type === "area") {
    const a = l.size[0] / 2, b = l.size[1] / 2
    const A = Math.hypot(a, dd), B = Math.hypot(b, dd)
    const L = l.power / (Math.PI * l.size[0] * l.size[1])
    return 2 * L * ((a / A) * Math.atan(b / A) + (b / B) * Math.atan(a / B))
  }
  return l.power / (4 * Math.PI * dd * dd)
}

/** `power` que hace falta para que la luz dé la irradiancia `E` (W/m²) a distancia `d` sobre su eje. */
export function powerForIrradiance(type: LightType, size: readonly [number, number], d: number, E: number): number {
  if (type === "sun") return E
  const one = irradianceOnAxis({ type, power: 1, size }, d)
  return one > 0 ? E / one : 0
}

/** Irradiancia de `level`: level 1 = π W/m² = un blanco mate de cara a la luz sale con radiancia 1 a exposición 0. */
export const LEVEL_IRRADIANCE = Math.PI

/** Lee una proporción: número (1.5), "4:3", "16:9"... Devuelve null si no se entiende. */
export function parseAspect(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0.2 && v <= 5) return v
  if (typeof v === "string") {
    const m = /^\s*(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)\s*$/.exec(v)
    if (m && Number(m[2]) > 0) {
      const r = Number(m[1]) / Number(m[2])
      if (r >= 0.2 && r <= 5) return r
    }
  }
  return null
}

/**
 * Dónde poner una cámara para que una caja ocupe la fracción `fill` del encuadre. Ángulos con el convenio de
 * `look`: azimut 0 = desde el frente (−Y), +90 = desde la derecha (+X); elevación positiva = desde arriba.
 */
export function frameBox(min: Vec3, max: Vec3, azimuth: number, elevation: number, lens: number, aspect: number, fill: number, points?: ArrayLike<number> | ((nx: number, ny: number, nz: number) => number)): { eye: Vec3; aim: Vec3; distance: number } {
  const a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180
  const dir: Vec3 = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
  // Mismos ejes que dará aimEuler: derecha = arriba_del_mundo × dir (con +Y como arriba al mirar en vertical)
  const up0: Vec3 = Math.abs(dir[2]) > 0.999999 ? [0, 1, 0] : [0, 0, 1]
  let rx = up0[1] * dir[2] - up0[2] * dir[1], ry = up0[2] * dir[0] - up0[0] * dir[2], rz = up0[0] * dir[1] - up0[1] * dir[0]
  const rl = Math.hypot(rx, ry, rz) || 1
  rx /= rl
  ry /= rl
  rz /= rl
  const ux = dir[1] * rz - dir[2] * ry, uy = dir[2] * rx - dir[0] * rz, uz = dir[0] * ry - dir[1] * rx
  const { tanX, tanY } = lensTangents(lens, aspect)
  const c: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  const f = Math.min(1, Math.max(0.05, fill))
  let d = 1e-3
  const fit = (px: number, py: number, pz: number) => {
    const x = Math.abs(px * rx + py * ry + pz * rz), y = Math.abs(px * ux + py * uy + pz * uz), z = px * dir[0] + py * dir[1] + pz * dir[2]
    const need = z + Math.max(x / tanX, y / tanY) / f
    if (need > d) d = need
  }
  // Con los puntos de la malla el encuadre se ciñe a la silueta; con la caja sola sobra aire en las piezas redondas
  if (typeof points === "function") {
    // Cuatro planos que pasan por el ojo y tocan la silueta: arriba, abajo y a los lados
    for (const k of [1 / (tanX * f), -1 / (tanX * f)]) {
      const nx = dir[0] + k * rx, ny = dir[1] + k * ry, nz = dir[2] + k * rz
      d = Math.max(d, points(nx, ny, nz) - (nx * c[0] + ny * c[1] + nz * c[2]))
    }
    for (const k of [1 / (tanY * f), -1 / (tanY * f)]) {
      const nx = dir[0] + k * ux, ny = dir[1] + k * uy, nz = dir[2] + k * uz
      d = Math.max(d, points(nx, ny, nz) - (nx * c[0] + ny * c[1] + nz * c[2]))
    }
  } else if (points && points.length >= 3) for (let i = 0; i + 2 < points.length; i += 3) fit(points[i] - c[0], points[i + 1] - c[1], points[i + 2] - c[2])
  else for (let k = 0; k < 8; k++) fit((k & 1 ? max[0] : min[0]) - c[0], (k & 2 ? max[1] : min[1]) - c[1], (k & 4 ? max[2] : min[2]) - c[2])
  return { eye: [c[0] + dir[0] * d, c[1] + dir[1] * d, c[2] + dir[2] * d], aim: c, distance: d }
}
