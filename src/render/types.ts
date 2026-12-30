// CONTRATO del render final de Kulture: un trazador de caminos en CPU, repartido en hilos de trabajo.
// Este archivo solo tiene tipos, constantes y la descripción de quién hace qué. Si cambias algo, cambia a todos.
//
// PIEZAS (cada una en su archivo; las firmas de abajo son las que las demás esperan):
//   bvh.ts         construir y atravesar el BVH (rayo más cercano y «¿hay algo en medio?»).
//   sampler.ts     números de muestreo deterministas (Sobol con barajado de Owen + hash).
//   bsdf.ts        el material físico: difuso + GGX con compensación de energía, y vidrio.
//   lights.ts      luces del documento: empaquetar, muestrear, intersecar.
//   env.ts         el entorno procedural: radiancia en una dirección y muestreo por importancia.
//   post.ts        revelado: exposición, curva de tono, filtro de ruido, estadísticas → píxeles de 8 bits.
//   scene.ts       (hilo del motor) pasa el documento a una PackedScene.
//   integrator.ts  el núcleo: makeContext(scene) y traceTile(ctx, film, …).
//   pool.ts / worker.ts / render.ts   hilos, trabajos, pasadas, presupuesto de tiempo, PNG e `info`.
//
// REGLAS DEL CAMINO CALIENTE (todo lo que corre por rayo o por píxel):
//   · solo números locales y arrays tipados reservados de antemano; las funciones escriben en un `out` que reciben;
//   · prohibido v3.* y m4.* (crean arrays), literales [x, y, z], desestructurar y crear cierres dentro del bucle;
//   · nada de Math.min/Math.max donde pueda entrar un NaN (lo propagan): comparaciones explícitas;
//   · geometría en Float32Array, pero rayos, impactos y acumuladores del camino en float64 (números de JS).
// REGLA DE IMPORTS: bvh, sampler, bsdf, lights, env, post, integrator y worker importan SOLO de src/math, src/tex
// (menos prepare.ts), src/render y src/core/scene.ts + src/core/errors.ts. Nada de core/doc, ops ni mesh: viajan a
// los hilos y cada import cuesta memoria en los 14.
// DETERMINISMO: el resultado depende solo de (escena, tamaño, nº de muestras hechas). Nunca del nº de hilos, del
// tamaño de tesela ni del reloj. El filtro de píxel solo mueve de sitio la muestra (hasta medio píxel fuera del suyo); nunca reparte a vecinos.

import type { Stage } from "./stage.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import type { Obj } from "../core/doc.ts"
import type { Mat4 } from "../math/vec.ts"
import type { TexPrep } from "../tex/types.ts"
import type { Glow } from "./glow.ts"
import type { PackedHaze } from "./haze.ts"
import type { Background, Environment, LightDef, Tone } from "../core/scene.ts"

// ------------------------------------------------------------------ BVH (bvh.ts)

/**
 * BVH sobre triángulos en el mundo. Todo en arrays planos (pueden vivir en un SharedArrayBuffer).
 * Nodo de 32 bytes, visto a la vez como float32 e int32 sobre el MISMO búfer:
 *   f32[0..2] = mínimo de la caja, f32[3..5] = máximo, i32[6] = a, i32[7] = n
 *   n > 0  → hoja con n triángulos, del a al a + n − 1 (en «orden de hoja»)
 *   n == 0 → interior; sus hijos son los nodos a y a + 1.  La raíz es el nodo 0.
 *   n < 0  → la copia a de una forma (ver Copies): se sigue por el árbol de la forma, en su espacio.
 * Las cajas se calculan con las posiciones YA redondeadas a float32. Hojas de 4 triángulos como mucho.
 */
export type BVH = {
  nodesF: Float32Array
  nodesI: Int32Array
  /** Triángulos en orden de hoja, 9 números cada uno: v0 (xyz), e1 = v1 − v0, e2 = v2 − v0. */
  tri: Float32Array
  /** Índice ORIGINAL (el de la entrada de buildBVH) de cada triángulo en orden de hoja. */
  triSrc: Uint32Array
  copies?: Copies
  /** Solo si algo se mueve con el obturador abierto. */
  motion?: Motion
  /** Cuántos nodos, los primeros, son del árbol que junta las piezas: es lo que cambia cuando una se mueve. */
  room?: number
  crown?: number
}

/**
 * Copias de una forma repetida: sus triángulos se guardan una vez, sin colocar, y aquí va dónde está cada una. Al
 * entrar en una, el rayo pasa al espacio de la forma sin cambiar de longitud: t vale lo mismo dentro y fuera.
 */
export type Copies = {
  /** 24 números por copia: del mundo a la forma y de la forma al mundo (3 filas de 4 cada matriz). */
  m: Float64Array
  /** 3 por copia: nodo raíz de su forma, objeto (índice en PackedScene.objects) y 1 si está reflejada. */
  at: Int32Array
}
export const COPY_STRIDE = 24

/**
 * Lo que se mueve con el obturador abierto (motion.ts lo recorre y shutter.ts lo prepara). El instante de un camino va de 0
 * (se abre) a 1 (se cierra); lo que se guarda por momentos va repartido por igual entre los dos.
 */
export type Motion = {
  /** Las cajas del árbol al cerrar (6 números por nodo). Las de `nodesF` son las de abrir, y a medias, lo de en medio. */
  close: Float32Array
  /** Lo que se mueve entero va siempre como copia: qué postura lleva cada una (−1: está quieta) y POSE_STRIDE números por postura y momento. */
  keys: number
  poseOf: Int32Array
  poses: Float64Array
  /** Lo que se deforma, del triángulo `from` en adelante: sus esquinas (como `tri`) y sus normales (en orden original) en cada momento. */
  from: number
  frames: number
  tri: Float32Array
  normals: Float32Array
  /** Las normales como las lee la tarjeta (y `tri`, de 12 en 12): lo que se deforma no pasa por las listas de aquí. */
  card?: Uint32Array
}
/**
 * Una postura: sitio (0-2), medio ángulo hasta la del momento siguiente (3), giro (4-7, un cuaternión), eje de ese ángulo en
 * los ejes de la forma ya girada (8-10) y estirón triangular (11 = t22, 12-16 = t00, t01, t02, t11, t12).
 */
export const POSE_STRIDE = 20
/** Una cámara en un momento: sitio y tanX, derecha y tanY, arriba, delante (el cuarto número de estas dos no se usa). */
export const CAMERA_STRIDE = 16

/** Posiciones dentro del `hit` de intersectBVH (Float64Array de HIT_SIZE). COPY = qué copia, o −1 si no es de ninguna. */
export const HIT = { T: 0, U: 1, V: 2, TRI: 3, COPY: 4 } as const
export const HIT_SIZE = 5

// bvh.ts exporta:
//   buildBVH(positions: Float32Array /* 9 por triángulo, mundo */, shared?: boolean): BVH
//   intersectBVH(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax, hit: Float64Array): boolean
//       el impacto más cercano con tMin < t < tMax; hit[TRI] es el índice en ORDEN DE HOJA; u, v baricéntricas
//       (el punto es v0 + u·e1 + v·e2). No hace falta que (dx, dy, dz) sea unitario: t va en unidades de d.
//   occludedBVH(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax): boolean      cualquier impacto en (tMin, tMax)
// Trampas ya medidas: la prueba de losas con Math.min/max falla cuando una componente de d es 0 (NaN); usar
// inv = 1 / (|d| < 1e-300 ? 1e-300 : d) y comparaciones. Sin caras traseras descartadas (los triángulos son de 2 caras).

// ------------------------------------------------------------------ muestreo (sampler.ts)

// sampler.ts exporta:
//   sample2D(pixel: number, sample: number, dim: number, out: Float64Array): void   → out[0], out[1] en [0, 1)
//   sample1D(pixel: number, sample: number, dim: number): number                    → [0, 1)
// `pixel` = y · ancho + x; `sample` = índice de la muestra (0, 1, 2…); `dim` = qué decisión del camino es.
// Las primeras dimensiones (DIM.*) usan Sobol 2D con barajado de Owen (Laine-Karras) por (píxel, dim): los prefijos
// 1, 2, 4, 8… de muestras quedan bien repartidos. A partir de DIM.HASH se usa un hash (ruido blanco).
// Nunca devuelven 1: (h >>> 8) · 2⁻²⁴.
export const DIM = { PIXEL: 0, LIGHT_PICK: 1, LIGHT: 2, BSDF: 3, BSDF_LOBE: 4, PER_BOUNCE: 5, HASH: 23 } as const

// ------------------------------------------------------------------ material físico (bsdf.ts)

// El material de un punto llega como el `out` de TexEval.surface (src/tex/types.ts, SURF): color base lineal,
// metallic, roughness, transmission, ior. Direcciones en el MARCO DE SOMBREADO local: z = normal de sombreado.
// wo apunta hacia fuera (hacia de donde vino el rayo); wi hacia donde sigue el camino o hacia la luz.
// ORIENTACIÓN DEL MARCO: en materiales sin transmisión el integrador voltea el marco para que wo.z > 0 (las
// superficies son de dos caras). Con transmission > 0 el marco NO se voltea: z apunta hacia FUERA del sólido
// (lado de la normal geométrica), así que wo.z < 0 significa que el rayo viaja por dentro y sale.
// `thin` = true: lámina fina (malla abierta): la luz transmitida sigue recta (wi = −wo), sin refracción.
//
// Modelo (con las fórmulas comprobadas en la revisión de diseño):
//   α = max(roughness², 0.002) ·  F0 = mix(((ior − 1)/(ior + 1))², baseColor, metallic)
//   GGX con Smith correlacionado en altura: Λ(μ) = (−1 + √(1 + α²(1 − μ²)/μ²)) / 2, G2 = 1/(1 + Λ(v) + Λ(l))
//   Tabla A, B de 32×32 en (n·v, roughness), calculada al cargar con VNDF:
//       A = E[(G2/G1)·(1 − (1 − v·h)⁵)],  B = E[(G2/G1)·(1 − v·h)⁵],  Ess = A + B
//   Compensación de dispersión múltiple (Turquin, la misma de three): k = 1 + F0·(1/Ess − 1)
//   E_spec = (F0·A + B)·k
//   f = k·F(v·h)·D·G2/(4·n·l·n·v) + (1 − E_spec)·(1 − metallic)·(1 − transmission)·baseColor/π
//   Muestreo: p_spec = lum(E_spec) / (lum(E_spec) + lum((1 − E_spec)(1 − metallic)·baseColor)); VNDF para el
//   especular, coseno para el difuso; SIEMPRE f total y pdf de mezcla.
//   Vidrio (la parte (1 − metallic)·transmission): Fresnel EXACTO de dieléctrico (ve la reflexión total interna),
//   h por VNDF, reflejar con probabilidad F y si no refractar; peso = tinte·G2/G1, tinte = √baseColor por cruce.
// bsdf.ts exporta:
//   bsdfEval(surf: Float64Array, wox, woy, woz, wix, wiy, wiz, thin: boolean, out: Float64Array): void
//       out[0..2] = f · |wi.z|   ·   out[3] = pdf de ángulo sólido de haber muestreado wi (para MIS)
//       (para la luz directa: evalúa reflexión y difuso; la transmisión hacia el otro lado puede valer 0)
//   bsdfSample(surf, wox, woy, woz, u1, u2, u3, thin: boolean, out: Float64Array): boolean      false = absorbido
//       out[0..2] = wi · out[3..5] = peso = f·|cos|/pdf · out[6] = pdf · out[7] = BSDF_FLAG (bits)
//       SPECULAR se marca cuando el lóbulo elegido es casi un espejo (roughness < 0.2 y no difuso).
//   bsdfAlbedo(surf, cosO, out: Float64Array): void
//       out[0..2] = albedo para DEMODULAR el filtro de ruido = (1 − E_spec)(1 − metallic)·baseColor + E_spec + 1e-3
/** SUBSURFACE: la luz entra en el sólido; el integrador la sigue por dentro hasta que sale. GLOSSY: se ha elegido un reflejo, sea o no nítido. */
export const BSDF_FLAG = { SPECULAR: 1, TRANSMIT: 2, SUBSURFACE: 4, GLOSSY: 8 } as const
export const BSDF_OUT_SIZE = 8

// ------------------------------------------------------------------ luces (lights.ts) y entorno (env.ts)

/** Una luz del documento lista para empaquetar: su definición y su matriz de mundo (mira hacia -Z local). */
export type LightInput = { id: string; def: LightDef; matrix: Mat4; /** Una puntual que en realidad está repartida por un sitio de estos metros (una llama): de cerca no deslumbra. */ soft?: number; /** Color lineal exacto, en vez del de `def` (el sol del cielo). */ rgb?: readonly [number, number, number]; /** Dónde está su dibujo en `masks`. */ mask?: { kind: number; at: number; w: number; h: number }; /** Qué clases de rayo no la ven, un bit por cada una (RAY). */ hidden?: number }

/** Posiciones dentro del `out` de sampleLight / hitLights / sampleEnv (Float64Array de LS_SIZE). */
export const LS = { DX: 0, DY: 1, DZ: 2, DIST: 3, R: 4, G: 5, B: 6, PDF: 7 } as const
export const LS_SIZE = 8

// lights.ts exporta (la disposición interna del búfer de luces es cosa suya; para los demás es opaco):
//   packLights(lights: LightInput[]): Float64Array            clonable; lightCount(L): number
//   sampleLight(L, i, px, py, pz, u1, u2, out): boolean       false si la luz i no puede iluminar p
//       out[DX..DZ] = dirección unitaria hacia la luz · out[DIST] = distancia (Infinity en el sol)
//       out[R..B] = RADIANCIA que llega por esa dirección si la luz no es delta; si es delta (PDF = 0),
//                   IRRADIANCIA perpendicular ya lista para multiplicar por f·cos (sin dividir por pdf)
//       out[PDF] = pdf de ángulo sólido (0 = luz delta: solo se ve por muestreo directo, peso MIS 1)
//   hitLights(L, ox, oy, oz, dx, dy, dz, tMax, out): number   para rayos de BSDF: la luz no delta más cercana que
//       toca el rayo antes de tMax (esfera o rectángulo, intersección analítica) o −1.
//       out[DIST] = t · out[R..B] = radiancia · out[PDF] = pdf de ángulo sólido con que sampleLight la habría elegido
//   sunsRadiance(L, dx, dy, dz, out): number   rayos que escapan: suma en out[R..B] la radiancia de los soles con
//       tamaño angular que cubren esa dirección y devuelve su pdf (0 si ninguno)
//   lightWeight(L, i, px, py, pz): number      aporte aproximado sin oclusión de la luz i en p (para elegir una luz
//       con probabilidad proporcional). Debe ser > 0 siempre que sampleLight pueda devolver true.
//   castsShadow(L, i): boolean
// Las luces de área y las esferas NO se ven en rayos de cámara (se ignoran en el primer rayo); sí en reflejos.
//
// env.ts exporta:
//   makeEnv(e: Environment): EnvData           tabla de importancia de 128×64 (luminancia · sin θ) + CDFs
//   envRadiance(env, dx, dy, dz, out: Float64Array, o?: number): void     radiancia lineal, con strength y rotation
//   sampleEnv(env, u1, u2, out: Float64Array): void     out[DX..DZ], out[DIST] = Infinity, out[R..B], out[PDF]
//   envPdf(env, dx, dy, dz): number
//   envEquirect(e: Environment, w: number, h: number): Float32Array      RGBA lineal para el visor: fila 0 = nadir
//       (−Z de Kulture), columna = longitud; ver la fórmula exacta en la cabecera de env.ts
/**
 * Imagen esférica del entorno (el cielo calculado o una foto HDR), empaquetada con packRGB. Columna = longitud desde +X
 * en sentido antihorario; fila 0 = cénit. kind 0: filas iguales; 1: apretadas hacia el horizonte (el cielo).
 */
export type EnvMap = { width: number; height: number; data: Uint32Array; kind: 0 | 1; veil?: Veil; /** Estrellas y luna, para lo que se mira de frente (night.ts). */ night?: Float32Array }
/**
 * Las nubes altas del cielo, finas: `cover` es la carta de lo que tapan (ver cirrus.ts) y `clear` y `cloud`, dos imágenes como la del entorno con lo que se
 * ve donde no hay nube y donde la hay cerrada. Solo para lo que se mira de frente o en un espejo: la luz sale de `data`, que ya las lleva, difusas.
 */
export type Veil = { width: number; height: number; cover: Uint8Array; clear: Uint32Array; cloud: Uint32Array }
/** De qué clase es un rayo: de la cámara, tras un rebote mate, tras un reflejo, por dentro o detrás de un vidrio, de sombra o desviado por el aire. En el orden de SEERS (core/seers.ts). */
export const RAY = { CAMERA: 0, DIFFUSE: 1, REFLECTION: 2, GLASS: 3, SHADOW: 4, AIR: 5 } as const
/** Datos del entorno listos para el trazador. Clonable. */
export type EnvData = {
  settings: Environment
  map: EnvMap | null
  width: number
  height: number
  /** CDF marginal por filas (height + 1) y condicional por columnas (height · (width + 1)). */
  marginal: Float32Array
  conditional: Float32Array
  /** Irradiancia aproximada sobre una superficie media (para elegir entre entorno y luces). */
  power: number
  /** Datos ya calculados del preset: giro, fuerza y colores en lineal (disposición interna de env.ts). */
  aux: Float64Array
  /** Lo que mide un píxel, en radianes: una estrella no puede ser más fina. */
  pixel: number
}

// ------------------------------------------------------------------ escena empaquetada (scene.ts → integrator.ts)

/** Números por píxel de PackedCamera.texels: dónde está el punto, su normal (ceros, ahí no hay nada) y cuánto se mueve por la superficie al pasar al píxel de la derecha y al de abajo. */
export const TEXEL = 12
/** Lo que mide un píxel de esos, de media, en metros: lo más fino que se puede mirar de una textura. */
export function finest(T: Float32Array): number {
  let sum = 0, n = 0
  for (let i = 0, step = Math.max(1, Math.floor(T.length / TEXEL / 4096)) * TEXEL; i < T.length; i += step) { const l = Math.hypot(T[i + 6], T[i + 7], T[i + 8]); if (l > 0) (sum += l), n++ }
  return n ? sum / n : 1e-3
}
/** Números por píxel de Film.seen. */
export const SEEN_STRIDE = 4
export type PackedObject = {
  id: string
  /**
   * Rango de sus triángulos en el orden ORIGINAL (el de `triObj`, `normals`…). `tri` del evaluador = i − triStart. Las
   * copias de una forma repetida comparten rango: sus triángulos y normales van sin colocar (ver Copies).
   */
  triStart: number
  triCount: number
  /** Está reflejado: al colocar sus triángulos se cambian la segunda y la tercera esquina, para que miren hacia fuera. */
  flip: boolean
  /** Datos de textura del objeto (src/tex/prepare.ts). */
  prep: TexPrep
  /** mundo → espacio de patrón (prep.toTex · mundo⁻¹), para puntos. */
  worldToTex: Mat4
  /** Matriz para llevar NORMALES del mundo al espacio de patrón (hay que normalizar después). */
  normalToTex: Mat4
  /** Matriz para llevar un GRADIENTE del espacio de patrón al mundo (traspuesta de la parte 3×3 de worldToTex). */
  gradToWorld: Mat4
  /** Valores medios de `surface` por ranura (SURF_SIZE cada una): lo que se usa en rebotes difusos. */
  slotMean: Float64Array
  /** La malla tiene bordes abiertos: el vidrio se trata como lámina fina (no desvía el rayo). */
  open: boolean
  /** Uno partido por lo que mide de cara a cara, de media y en metros, si la luz pasea por dentro (4 · volumen / superficie); si no, 0. */
  thin: number
  /** Es un líquido: donde se encaja con algo sólido (el agua en la pared de su vaso), manda lo sólido. */
  liquid?: boolean
  /** Es un líquido hecho de trozos que se solapan: por dentro no enseña los bordes de unos con otros. Solo el de `fluid.splash`. */
  merged?: boolean
  /** Brilla menos que el cielo (glow.ts): alumbra lo que se encuentre, pero no se le apunta como a una lámpara. */
  faint?: boolean
  /** Le alumbran las luces que solo alumbran a algunos (`only`). */
  chosen?: boolean
  /** Quién no lo ve, un bit por cada clase de rayo (RAY), y si solo recoge sombras o deja un hueco (core/seers.ts). */
  hidden?: number
  role?: "catcher" | "holdout"
  /**
   * Solo si el objeto está posado por un esqueleto (o es una tela con patrón): posición y normal de REPOSO de cada
   * esquina (9 números por triángulo, índice = i − triStart, en el orden de esquinas de la malla). La textura se evalúa
   * ahí, interpolando con las baricéntricas, para que no resbale sobre la piel al posar. Van a tamaño unidad, así que
   * las copias las comparten: el punto en el espacio de patrón es p / prep.unit.k + prep.unit.t.
   */
  restP?: Float32Array
  restN?: Float32Array
  /** Lo mismo, sin tener que calcularlas. */
  posed?: boolean
}

export type PackedCamera = {
  /** Posición y ejes unitarios en el mundo: derecha, arriba y hacia DELANTE (a donde mira). */
  eye: [number, number, number]
  right: [number, number, number]
  up: [number, number, number]
  forward: [number, number, number]
  /** tan del semiángulo horizontal y vertical. En ortográfica, media anchura y media altura en metros. */
  tanX: number
  tanY: number
  /** Si solo se traza un trozo de la imagen: qué parte es del ancho y del alto (`w`, `h`) y cuánto se corre el centro, en medias anchuras del trozo. `tanX` y `tanY` son ya los del trozo. */
  crop?: { x: number; y: number; w: number; h: number }
  ortho: boolean
  /** Mira a todas partes: la imagen es la esfera entera desenrollada (equirectangular), con lo de delante en el centro. `tanX` y `tanY`: qué parte de ella es el trozo (1, entera). */
  round?: boolean
  /** Un ojo de pez: `tanX` y `tanY` son ángulos (en radianes) y no tangentes. `cut`: hasta qué ángulo llega su círculo; 0, llena la imagen. */
  fish?: { cut: number }
  /** Dos ojos en la misma imagen: los metros de cada uno al medio, uno partido por la distancia a la que coinciden (0: miran en paralelo) y si van uno encima del otro, y no al lado. */
  stereo?: { half: number; converge: number; over: boolean }
  /** Lo que se corre la lente, en medias anchuras y medias alturas de la imagen entera (`Eye` en core/eye.ts). */
  shift?: readonly [number, number]
  /** No es una cámara: cada píxel mira a un punto de una superficie, desde encima, y apunta la luz que le llega (lightmap.ts). TEXEL números por píxel. */
  texels?: Float32Array
  /** Lo que la lente dobla las rectas (core/eye.ts). */
  bend?: readonly [number, number]
  /** Radio del diafragma en metros (0 = todo enfocado), distancia de enfoque sobre el eje y palas (menos de 3 = redondo). */
  lensR: number
  focusD: number
  blades: number
  /** Compensación de exposición, en pasos. */
  ev?: number
}

/** Una malla de la escena como está en el documento, sin colocar ni posar: lo que necesita quien hace eso en la tarjeta (src/gpu/rays.ts). */
export type Figure = {
  id: string
  /** Sus triángulos. Quienes comparten la lista comparten malla. De lo que se deforma, los de reposo. */
  tri: TriBuffers
  /** Los mismos, donde se calculan sus texturas, si es en otro sitio. */
  rest: TriBuffers | null
  world: Mat4
  /** Por ranura: 1 si puede no ser opaca. */
  clear: readonly number[]
  away: boolean
  /** Usa la misma malla que otras muchas, o se mueve: en el árbol va por su cuenta. */
  apart: boolean
  /** Dónde está en cada momento del obturador, si se mueve entera. */
  at: readonly Mat4[] | null
  /** Qué clases de rayo lo ven, un bit por cada una (RAY; y el 6, los que solo buscan lo que recoge sombras). Sin decir, todas. */
  mask?: number
  /** Se deforma en algún fotograma del plano: cómo está en el momento k. Con uno solo, ahora está quieta. */
  soft: { frames: number; pose: (k: number) => { o: Obj; world: Mat4 } } | null
}

/**
 * Todo lo que el trazador necesita. Clonable, menos `figures` y `stage`; los arrays grandes van en SharedArrayBuffer cuando hay hilos. `bvh`,
 * `normals` y los `tri…` se calculan la primera vez que alguien los lee: con las unidades de trazado de la tarjeta, nadie.
 */
export type PackedScene = {
  figures?: readonly Figure[]
  width: number
  height: number
  bvh: BVH
  /** Solo si algo se mueve con el obturador abierto: la cámara y las luces que se mueven, en `keys` momentos. Lo demás, en `bvh.motion`. */
  motion?: { keys: number; camera?: Float64Array; /** Qué luces. */ lit: Int32Array; lights: Float64Array }
  /** Un fotograma de un vídeo: lo que comparte con el anterior (stage.ts). */
  stage?: Stage
  /** Por triángulo, en orden ORIGINAL: 9 números, la normal unitaria de cada esquina (en el mundo o, si es de una forma repetida, en su espacio). */
  normals: Float32Array
  /** Objeto (índice en `objects`) y ranura de material de cada triángulo, en orden ORIGINAL. El objeto de una copia sale de Copies. */
  triObj: Uint16Array
  triSlot: Uint8Array
  /** Bit 0: el material de este triángulo puede no ser opaco (opacity < 1 o transmission > 0 en base o capas). */
  triFlags: Uint8Array
  objects: PackedObject[]
  /** Los dibujos de las luces, uno detrás de otro: tres números por punto. */
  masks?: Float32Array
  /** Búfer de packLights. */
  lights: Float64Array
  /** Lo que brilla sin ser una luz, para poder apuntarle (glow.ts). Sin él, el camino solo lo encuentra por casualidad. */
  glow?: Glow | null
  env: Environment
  /** La imagen del entorno, si es de imagen (cielo físico o foto HDR). */
  envMap: EnvMap | null
  /** El sol del cielo: su disco se dibuja en el fondo. `cos` = coseno de su radio aparente. */
  sun: { dir: [number, number, number]; radiance: [number, number, number]; cos: number } | null
  camera: PackedCamera
  /**
   * Suelo que recoge sombras: plano z = floor.z. null = sin suelo. `color` lineal: lo que rebota hacia los objetos. Con el entorno de fondo
   * el suelo es el que se ve en él, también en un espejo o a través de un vidrio: `sky` es por cuánto se multiplica lo que hay ahí en el
   * entorno para tener el color de un suelo que, sin sombras, devuelva justo eso.
   */
  floor: { z: number; color: [number, number, number]; sky?: [number, number, number]; /** Su sombra va en otra capa: está, pero la cámara ve ahí un hueco. */ elsewhere?: boolean } | null
  /** Lo que flota en el aire: niebla y volúmenes. null = aire limpio. */
  /** Lo que brilla la llama más viva que ve la cámara, para la exposición automática. */
  glare?: number
  haze: PackedHaze | null
  /** El aire de aquí a lo lejos (aerial.ts): solo en lo que ve la cámara y en sus espejos. */
  aerial?: Float64Array | null
  /** Lo que el viento arrastra a ras de suelo en este instante (drift.ts): se suma al revelar. */
  drift?: Float32Array | null
  /** Lo hay en algún momento, aunque ahora no pase nada. */
  windy?: boolean
  /** Hay algo que da luz sin tapar del todo (un destello, un rayo, un cristal encendido): su luz se suma al fondo antes de la curva, como la de una llama. */
  veils?: boolean
  /** Cáusticas: la luz que un vidrio macizo o un líquido desvía y junta. El vidrio deja de dejar pasar la luz en línea recta y es el camino, desviado, el que llega a ella. */
  caustics?: boolean
  /** Se va a parar en cada punto cuando esté limpio: hace falta sitio para apuntar cuáles siguen. */
  adapts?: boolean
  /** Hay algo que no todos ven, que recoge sombras o que deja un hueco; y si hay algo que las recoge. */
  picky?: boolean
  catches?: boolean
  /** Lo de detrás de la imagen es transparente o una foto, y por un vidrio pulido se ve. */
  sheer?: boolean
  /** Recorte de la contribución indirecta por muestra (luminancia). Infinity = sin recorte. */
  clamp: number
  /** Semilla global (cambia el patrón de ruido sin cambiar la imagen convergida). */
  seed: number
  /** Si es un trozo de una imagen mayor: el ancho de ella y por qué píxel suyo empieza. Así salen en él las mismas muestras que saldrían en la entera. */
  spot?: readonly [wide: number, corner: number]
  /** La imagen se quiere también por partes (parts.ts): los materiales de cada objeto, por su número (de 1 en adelante), y hasta dónde mira la oclusión (0: no se pide). */
  /** La imagen por luces: cuántos grupos, y de cuál es cada luz (en su orden), el entorno y cada objeto que brille. Solo sabe la tarjeta. */
  groups?: { count: number; lights: readonly number[]; sky: number; things: readonly number[] }
  parts?: { materials: readonly (readonly number[])[]; around: number; /** false: solo qué se toca, sin repartir la luz. */ light?: boolean; /** Se quieren las guías del filtro de ruido. */ guides?: boolean }
}

// ------------------------------------------------------------------ película (integrator.ts escribe; post.ts lee)

/**
 * Acumuladores por píxel. Todo son SUMAS sobre las muestras hechas (el revelado divide por `samples`).
 * Los píxeles van por filas de arriba abajo: índice = y · width + x.
 *  · colorA / colorB: radiancia de las muestras pares / impares (su diferencia mide el ruido). Solo lo que viene
 *    de la GEOMETRÍA: si el rayo de cámara no toca nada, no suma (el fondo se compone al revelar).
 *  · albedo, normal, depth: guía del filtro de ruido, del primer impacto NO especular (siguiendo espejos y vidrio).
 *  · lum2: suma de (luminancia demodulada)² por muestra, para la varianza.
 *  · alpha: nº de muestras cuyo rayo de cámara tocó geometría. Si solo cruzó niebla o humo suma la parte que tapan.
 *  · shadowNum / shadowDen: suelo de sombras: luz que llega al punto del suelo con y sin oclusión, por canal (la sombra del sol es del color del cielo).
 *    Solo suman las muestras cuyo rayo de cámara no toca geometría y sí el plano del suelo.
 *  · objId: objeto (índice + 1; 0 = nada) que ve el CENTRO del píxel. Se escribe una vez, con la muestra 0.
 */
export type Film = {
  /** Solo tiene de verdad la opacidad y la distancia (`lightFilm`): lo demás se reserva si alguien lo toca. */
  slim?: boolean
  width: number
  height: number
  colorA: Float32Array // 3 por píxel
  colorB: Float32Array // 3 por píxel
  albedo: Float32Array // 3 por píxel
  normal: Float32Array // 3 por píxel
  depth: Float32Array // 1 por píxel
  lum2: Float32Array // 1 por píxel
  alpha: Float32Array // 1 por píxel
  shadowNum: Float32Array // 3 por píxel
  shadowDen: Float32Array // 3 por píxel
  objId: Uint16Array // 1 por píxel
  /** Si hay algo que no todos los rayos ven (PackedScene.picky), SEEN_STRIDE por píxel: qué parte del fondo que se ve recoge sombras, y cuánto se ve de él, por color (menos de 1 donde lo tapa algo o lo tiñe un vidrio). */
  seen?: Float32Array
  /** Con desenfoque: entorno que ven las muestras que no tocan nada (3 por píxel). Sin él, el fondo se calcula al revelar. */
  bg?: Float32Array
  /** La imagen por partes: PART_STRIDE números por píxel (parts.ts). */
  parts?: Float32Array
  /** Los pases que se van a guardar, si los ha acabado la tarjeta: cada número de `parts` (por su sitio en él), seguido para todos los puntos. `gain`: por cuánto va multiplicada la luz. */
  sheets?: Sheets
  /** Si se para en cada punto cuando esté limpio: 0 mientras sigue, y luego con cuántas muestras se dejó (clean.ts). */
  ended?: Uint16Array
}

/** Qué se quiere de los pases: en mitades (primero las `lights` que son luz) y en reales. */
export type SheetPlan = { halves: readonly number[]; lights: number; reals: readonly number[]; gain: number | Promise<number> }
export type Sheets = { gain: number; at: Map<number, Float16Array | Float32Array> }

// integrator.ts exporta:
//   makeContext(scene: PackedScene): TraceContext      una vez por hilo: compila texturas, tablas de la BSDF, entorno
//   traceTile(ctx: TraceContext, film: Film, x0, y0, x1, y1, s0, s1): void
//       traza las muestras [s0, s1) de cada píxel del rectángulo [x0, x1) × [y0, y1) y SUMA en `film`.
//   createFilm(width, height, shared?: boolean): Film
/** Opaco para los demás: lo que makeContext prepara para un hilo. */
export type TraceContext = { scene: PackedScene; [k: string]: unknown }

// ------------------------------------------------------------------ revelado (post.ts)

export type DevelopSettings = {
  /** Hay niebla, humo o fuego: el fondo se mezcla con la luz, no con el color ya revelado. */
  haze?: boolean
  /** Lo que brilla la llama más viva que se ve (0 = ninguna). */
  glare?: number
  /** EV fijo, o "auto": se mide la luz que llega al sujeto y se devuelve el EV usado. */
  exposure: number | "auto"
  tone: Tone
  background: Background
  /** Una foto de fondo, que ocupa toda la imagen aunque aquí se revele un trozo: en lineal, tres números por punto. Manda sobre `background`. */
  backdrop?: { w: number; h: number; d: Float32Array }
  /** Para background "environment": hace falta la cámara y el entorno. */
  env?: Environment
  envMap?: EnvMap | null
  /** El aire hasta lo lejos: sus jirones también tapan el cielo. */
  aerial?: Float64Array | null
  /** Lo que arrastra el viento, por delante de todo lo demás. */
  drift?: Float32Array | null
  sun?: PackedScene["sun"]
  camera?: PackedCamera
  /** Retoques de cámara (ver SceneSettings). Sin decir, neutros. */
  contrast?: number
  saturation?: number
  warmth?: number
  /** Lo que la cámara añade a la exposición, en pasos: también a la automática. */
  bias?: number
  /** −1 verde … 1 magenta. */
  tint?: number
  /** Cuánto color pierde lo oscuro, 0..1. */
  faded?: number
  /** Luz que se esparce en el objetivo, ya expuesta. */
  lift?: number
  /** Cuánto se libran de `saturation` los colores ya puros. */
  vivid?: number
  bloom?: number
  vignette?: number
  /** El resplandor de la imagen entera, en pequeño (sin exponer), para un trozo suyo: solo no sabría lo que brilla fuera. "tell": que lo devuelva. */
  halo?: "tell" | { w: number; h: number; d: Float32Array; /** Qué trozo es, si no es toda la que ve la cámara. */ crop?: PackedCamera["crop"] }
  denoise: boolean
  /** Si hay suelo de sombras. */
  floor: boolean
  /** Por un vidrio se ve el fondo (PackedScene.sheer). */
  sheer?: boolean
}

/** Números para que la IA juzgue la imagen sin mirarla. */
export type ImageStats = {
  /** EV aplicado y si fue automático. */
  exposure: { ev: number; auto: boolean }
  /** Luminancia de la imagen final (0..1, ya con curva): media y percentiles 5, 50 y 95, sobre el sujeto. */
  luminance: { mean: number; p5: number; p50: number; p95: number }
  /** Fracción de píxeles del sujeto quemados (≥ 0.98) y en negro (≤ 0.02). */
  clipped: number
  dark: number
  /** Ruido estimado: media de |mitad par − mitad impar| / 2 tras la curva (0.01 = 1 %). Antes y después del filtro. */
  noise: number
  /** Fracción de la imagen que ocupa el sujeto, y su caja en píxeles [x0, y0, x1, y1]. */
  coverage: number
  subjectBox: [number, number, number, number] | null
}

// post.ts exporta:
//   toneMap(mode: Tone, r, g, b, out: Float64Array): void     entrada lineal YA expuesta; salida
//       lineal 0..1 lista para pasar a sRGB. "agx", "neutral" y "filmic" = AgX, Neutral y ACESFilmicToneMapping de three
//       (con su ×1/0.6). Copiadas de node_modules/three y comprobadas contra ellas.
//   autoExposure(film, samples, luz sin ruido?, curva?): number   EV = log2(blanco / G), G = media geométrica, sobre los
//       píxeles con geometría, de la luminancia DEMODULADA (color / albedo): mide la luz, no el color del sujeto.
//   denoise(film: Film, samples: number): Float32Array      à-trous guiado por varianza, albedo, normal y profundidad
//       sobre la irradiancia demodulada; devuelve radiancia media filtrada (3 por píxel). No toca el fondo ni el alfa.
//   develop(film: Film, samples: number, s: DevelopSettings): { rgba: Uint8Array; hasAlpha: boolean; stats: ImageStats }
//       exposición → curva → sRGB → fondo (color y degradado se componen DESPUÉS de la curva; "environment" antes)
//       → sombras del suelo → tramado de ±1 nivel por hash de píxel → 8 bits. RGBA sin premultiplicar.

// ------------------------------------------------------------------ trabajos (render.ts)

export type RenderQuality = "preview" | "draft" | "normal" | "high"

/**
 * Muestras y presupuesto por calidad. `gpu`: las muestras cuando traza la tarjeta gráfica, que hace unas treinta veces
 * más en el mismo tiempo. `scale` multiplica el ancho pedido (preview trabaja a la mitad). Con 32 y el filtro ya no se ve grano; con 112 se conserva lo
 * fino. En un vídeo cuentan de otra manera: las que junta cada píxel con los fotogramas de alrededor (src/gpu/temporal.ts).
 */
export const QUALITY: Record<RenderQuality, { samples: number; gpu: number; maxSeconds: number; scale: number }> = {
  preview: { samples: 8, gpu: 32, maxSeconds: 10, scale: 0.5 },
  draft: { samples: 16, gpu: 32, maxSeconds: 20, scale: 1 },
  normal: { samples: 64, gpu: 112, maxSeconds: 60, scale: 1 },
  high: { samples: 256, gpu: 448, maxSeconds: 300, scale: 1 },
}

/** Cuánto ruido se deja en un punto si no se dice (clean.ts): con la red quitándolo después, no se nota. */
export const CLEAN = 0.02
/** Ruido que solo dejan los puntos en los que no pasa nada: lo que está vacío en una capa. Se mira una vez, y los demás reciben todas las suyas. */
export const STILL = 1e-4

/** Lo que sale del filtro neuronal: la luz (3 números por píxel, por la cobertura) y la sombra del suelo (1 por píxel). */
export type Clean = { light: Float32Array; /** Qué parte de la luz le queda al suelo invisible (3 por píxel). */ shade: Float32Array | null; /** El fondo desenfocado (3 por píxel). */ back?: Float32Array | null }

/**
 * Quien traza una escena: los hilos de JavaScript (src/render/cpu.ts) o la tarjeta gráfica (src/gpu/backend.ts).
 * render.ts lleva el trabajo (pasadas, presupuesto, revelado) sin saber cuál es.
 */
export interface Backend {
  device: "gpu" | "cpu"
  /** Para enseñarlo: el nombre de la tarjeta o «14 hilos». */
  name: string
  /** Suma las muestras [s0, s1) a la película. false = se canceló a medias y la película no sirve. */
  pass(s0: number, s1: number): Promise<boolean>
  /** Total de muestras tras la siguiente pasada. `perSample`: segundos por muestra medidos en la anterior (0 = aún no). */
  nextTotal(done: number, of: number, perSample: number): number
  /** Pone la película de memoria al día (los hilos ya escriben en ella). `thin`: solo lo que tapa cada punto y su distancia, que con la imagen ya limpia es lo único que hace falta. */
  sync(thin?: boolean, /** Sin lo que solo usa el filtro de ruido de post.ts. */ lean?: boolean): Promise<void>
  /** La imagen sin ruido, con la red neuronal. Quien no la tenga usa el filtro de post.ts. */
  denoise?(samples: number, /** Las que lleva el punto que menos. */ least?: number): Promise<Clean>
  /** Lo mismo con una de las partes de la imagen: la luz que empieza en el número `at` de las de cada píxel (parts.ts). */
  denoisePart?(samples: number, at: number): Promise<Float32Array>
  /** Acaba por su cuenta los pases de una imagen por partes (lo que hace settle.ts) y deja en la película los que se pidan (Film.sheets). `light`: la imagen ya limpia, si se limpia; y los nombres en número. Devuelve cuánta luz lleva cada cosa. */
  parts?(samples: number, light: Float32Array | null, objects: Float32Array, materials: Float32Array, plan: SheetPlan, least?: number): Promise<number[]>
  /** Lo que pone cada grupo de luces (PackedScene.groups), de media por punto. `light`: la imagen ya limpia, si se limpia: entonces, ellos también, y suman eso. */
  lamps?(samples: number, light: Float32Array | null, least?: number): Promise<Float32Array[]>
  /** Para parar en cada punto cuando esté limpio. No lo hay si la escena no se ha preparado para ello (PackedScene.adapts). */
  adapt?: {
    /** De cuántas en cuántas salen las muestras del mismo sitio del punto. */
    split: number
    /** Qué exposición automática le tocaría a lo que hay. */
    meter(samples: number, tone: Tone, glare: number): Promise<number>
    /** Cuántos puntos siguen, tras dar por acabados los que bailan menos que `noise`. */
    judge(samples: number, noise: number, gain: number, /** Qué hay detrás (clean.ts). */ behind?: { back: number; veil: number; edge: number; wide?: boolean }): Promise<number>
    /** Las muestras [s0, s1) solo a los que siguen, y lo de los demás estirado hasta `s1`. false = cancelado. */
    more(s0: number, s1: number, count: number): Promise<boolean>
  }
  close(): void
  /** Tras un fallo: ¿queda otra manera de usar la tarjeta gráfica? Si la hay, la próxima vez que se pida ya será esa. */
  spare?(): boolean
}

/** Lo que pide quien lanza un trabajo (ya validado por el motor). */
export type RenderOptions = {
  samples: number
  /** Muestras si acaba trazando la tarjeta gráfica (por defecto, las mismas). */
  gpuSamples?: number
  /** "auto" (por defecto): la tarjeta gráfica si la hay y el trabajo lo merece; si no, los hilos. */
  device?: "auto" | "gpu" | "cpu"
  /** Presupuesto TOTAL en segundos (empaquetar + trazar + filtrar + codificar). 0 = sin límite. */
  maxSeconds: number
  denoise: boolean
  develop: Omit<DevelopSettings, "denoise">
  /** Hilos de JavaScript: fijarlos obliga a trazar con el procesador. 0 = todo en el hilo principal (tests). Por defecto, núcleos − 2. */
  threads?: number
  /** Con la imagen por partes (PackedScene.parts): qué hacer con ellas en cuanto está trazada, antes de soltar la escena. `denoise`: le quita el ruido a la parte que empieza en ese número. */
  finish?: (film: Film, samples: number, clean: Clean | null, how: { denoise?: (at: number) => Promise<Float32Array>; /** Si quien traza sabe acabarlos por su cuenta (Backend.parts). */ parts?: (light: Float32Array | null, objects: Float32Array, materials: Float32Array, plan: SheetPlan) => Promise<number[]>; /** La exposición con la que se revela, en luz. Puede llegar cuando lo demás ya esté en marcha. */ gain: number | Promise<number> }) => Promise<unknown>
  /** Parar en cada punto cuando su ruido, a ojo, baje de esto (clean.ts); `samples` son entonces las que como mucho recibe uno. */
  noise?: number
  /** Un `frame` limpio del que solo interesa la imagen: ni su ruido, ni qué objeto hay en cada punto. */
  thin?: boolean
  /** Con `thin`: sin reservar siquiera sitio para lo que no se mira. */
  slim?: boolean
  /** Sin hacer el PNG al acabar: los puntos, tal cual (`rgba` en lo que se devuelve). */
  raw?: boolean
  /** Se llama en cuanto quien traza tiene su encargo: mientras lo hace, quien lo pidió puede ir haciendo otra cosa. */
  launched?: () => void
  /** Un `frame`: que devuelva también la imagen como la da `picture`. */
  want?: "sixteen" | "light" | "both"
  /** Con cuánta luz entra en la red cada cosa que se limpia. La que ya esté se respeta: los trozos de una imagen grande, todos igual. */
  scales?: Map<string, number>
  /** Reloj inyectable (ms) para probar el presupuesto sin esperar. */
  now?: () => number
}

export type RenderProgress = { job: string; samples: number; of: number; seconds: number; status: "running" | "done" | "cancelled" | "failed" }

export type RenderOutcome = {
  job: string
  status: "running" | "done" | "cancelled" | "failed"
  width: number
  height: number
  /** Muestras hechas (todas las teselas tienen las mismas) y pedidas. */
  samples: number
  of: number
  /** Los puntos de la imagen, si se pidieron con `raw`. */
  rgba?: Uint8Array
  /** Si se ha parado en cada punto cuando estaba limpio: las que ha recibido uno de media, y qué parte de la imagen ha llegado a estarlo. */
  spread?: { mean: number; clean: number }
  /** true si se paró por presupuesto antes de llegar a `of`. */
  truncated: boolean
  /** Segundos: total y desglose. */
  seconds: { total: number; prepare: number; trace: number; denoise: number; encode: number }
  raysPerSecond: number
  /** Quién trazó: "gpu" o "cpu", y su nombre. */
  device: { kind: "gpu" | "cpu"; name: string }
  stats: ImageStats
  /** Objetos que se ven: su caja en píxeles [x0, y0, x1, y1] y cuántos píxeles ocupan (de film.objId). */
  objects: { id: string; px: [number, number, number, number]; pixels: number }[]
  /** PNG de la imagen con lo acumulado hasta ahora. */
  png: Buffer
  warnings: string[]
  error?: string
}

/** Lo que se sabe de un fotograma de vídeo, con sus píxeles (RGBA). */
export type FrameOutcome = Omit<RenderOutcome, "png" | "job"> & { rgba: Uint8Array; /** Si se pidió con `want`. */ picture?: Picture; /** Si se pidió con `halo: "tell"`. */ halo?: Float32Array }

/**
 * Un trozo de vídeo que se limpia con los fotogramas de alrededor (src/gpu/temporal.ts). Quien lo usa los pide en su orden (src/video/strip.ts).
 */
export interface Reel {
  /** Para enseñarlo: el nombre de la tarjeta. */
  readonly name: string
  /** Con cuántos de alrededor se junta cada fotograma: los que quepan en la tarjeta. */
  readonly how: { readonly reach: number; readonly settle: number }
  /**
   * Traza el fotograma `at` con `samples` muestras, a partir de la `from`. `more`: las que se añaden donde no hay historia. `past`: con cuántos de los
   * de antes se puede contar (tras un corte, con ninguno). `environment`: detrás se ve el entorno. Dice si desde el de antes la luz de la escena ha
   * pegado un salto. null: lo ha cortado un render suelto, hay que volver a pedirlo. `meanwhile`: se llama en cuanto está encargado, para ir haciendo
   * otra cosa mientras la tarjeta trabaja.
   */
  take(scene: PackedScene, at: number, how: { from: number; samples: number; more: { from: number; samples: number }; past: number; ev: number; environment: boolean; meanwhile?: () => void }): Promise<{ jumped: boolean } | null>
  /** Lo junta con los de su ventana y le quita el ruido. */
  join(at: number, window: readonly number[], ev: number): Promise<void>
  /** La imagen definitiva: lo asienta con los de al lado, ya limpios, y la revela. Al volver está encargada, y se puede encargar otra cosa detrás; `image` llega cuando esté. */
  show(at: number, window: readonly number[], ev: number, develop: Omit<DevelopSettings, "denoise">): Promise<{ image: Promise<{ rgba: Uint8Array; objects: RenderOutcome["objects"] }> }>
  close(): void
}

// render.ts exporta:
//   createRenderer(opts?: { threads?: number; onProgress?: (p: RenderProgress) => void }): Renderer
//   Pasadas: las decide cada Backend (1, 2, 4, 8, 16… muestras). No se empieza una pasada si transcurrido + estimación
//   > maxSeconds: SIEMPRE se termina en pasada completa. Un solo trabajo a la vez: lanzar otro cancela el anterior.
//   Si la tarjeta gráfica o los hilos fallan, el trabajo empieza de nuevo con lo siguiente que haya y avisa en `warnings`.
/** Lo que lleva una escena que cambia el sombreador: aire, algo que se mueve con el obturador abierto (`stirs`: y no solo la cámara), fotos, y huecos recortados por ellas. */
export type Needs = { /** Hay algo que no todos los rayos ven (PackedScene.picky). */ picky?: boolean; air: boolean; motion: boolean; stirs: boolean; photos: boolean; cutout: boolean; denoise: boolean }
/** La imagen que da un grupo de luces solo. */
export type Lamp = { light?: Float32Array; /** En vez de `light`, lo que ya hay: la luz media por punto (tres números), por cuánto va multiplicada y qué opacidad lleva. */ bare?: { light: Float32Array; gain: number }; eight?: Uint8Array; sixteen?: Uint16Array; look: { width: number; height: number; px: Uint8Array } }
/** La imagen de un trabajo acabado, para guardarla. */
export type Picture = { width: number; height: number; hasAlpha: boolean; ev: number; sixteen?: Uint16Array; light?: Float32Array; /** Si iba por partes: lo que dejó `finish`, la película, el fondo por su lado y las sombras que recoge el suelo. */ split?: { done: unknown; film: Film; behind: Float32Array; shade: Float32Array | null } }
/** Lo que queda de una foto acabada: su película, su escena, con qué se ha revelado y su luz sin curva, ya expuesta (RGBA premultiplicada). */
export type Shot = { job: string; film: Film; scene: PackedScene; samples: number; width: number; height: number; light: Float32Array; hasAlpha: boolean; /** Qué parte de esa luz es del fondo pedido (un color, un degradado, una foto), tres números por punto. */ behind: Float32Array; look: Omit<DevelopSettings, "denoise"> }

export interface Renderer {
  /**
   * Un fotograma de un vídeo: espera a que no haya otro trabajo y da sus píxeles, sin PNG. null si un render suelto lo ha cortado:
   * pasa delante, y el fotograma hay que volver a pedirlo.
   */
  frame(scene: PackedScene, opts: RenderOptions): Promise<FrameOutcome | null>
  /** Para un vídeo de ese tamaño. null si no hay tarjeta gráfica, o si en ella no cabe lo que hay que recordar: entonces, `frame`. */
  reel(width: number, height: number): Promise<Reel | null>
  /** Corta el fotograma de vídeo que esté a medias. */
  halt(): void
  /** Suelta la película del último fotograma, que se guarda por si el siguiente mide lo mismo. */
  forget(): void
  /** Va compilando lo que hará falta, mientras se prepara la escena. No falla: si no se puede, ya se verá al trazar. */
  warm(needs: Needs): Promise<void>
  /** ¿Va a hacer falta el árbol de cada malla? Con una tarjeta que traza rayos por su cuenta, no: levanta los suyos. */
  needsTrees(opts: Pick<RenderOptions, "device" | "threads">): Promise<boolean>
  /** Lanza un trabajo. La promesa se resuelve cuando termina (o se cancela). */
  start(scene: PackedScene, opts: RenderOptions): { job: string; done: Promise<RenderOutcome> }
  /** Estado actual de un trabajo, con la imagen de lo acumulado (se revela al pedirla). null si no existe. */
  peek(job: string): RenderOutcome | null
  cancel(job: string): boolean
  /** La imagen de un trabajo terminado para guardarla de otra manera: la que se ve, en 16 bits, o la luz sin curva (ver `negative` en post.ts). null si ya no está. */
  picture(job: string, how: "sixteen" | "light"): Picture | null
  /** De una imagen por luces, la de cada grupo, sobre transparente y con la exposición de la entera: como `picture`, lo que se pida, y siempre una pequeña para enseñar. null si no se hizo así. */
  lamps(job: string, want: { light: boolean | "bare"; eight: boolean; sixteen: boolean }): Lamp[] | null
  /** Qué parte de las muestras de cada punto ha dado con algo, de 0 a 1. null si el trabajo ya no está. */
  covered(job: string): Float32Array | null
  /** Vuelve a revelar la película del último trabajo terminado con otros ajustes, sin trazar. null si no hay. */
  redevelop(s: DevelopSettings): RenderOutcome | null
  /** Todo lo que se sabe de una foto acabada, para seguir trabajando sobre ella (src/lab/). `job` sin decir: la última. null si ya no está. */
  shot(job?: string): Shot | null
  /** Cierra los hilos. */
  close(): Promise<void>
}
