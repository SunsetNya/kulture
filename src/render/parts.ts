// La imagen por partes: de dónde viene la luz de cada píxel y qué se ve en él. Aquí, lo que apunta el trazador mientras sigue un camino; qué se hace luego con
// ello, en passes.ts. Gemelo de src/gpu/wgsl/passes.wgsl.
//
// La luz se reparte por lo que hizo en el PRIMER sitio que toca la cámara: devolverla mate (difuso), reflejarla o dejarla pasar; si no ha tocado nada, es del
// aire. Y es directa si a ese sitio le llega derecha de una luz, o indirecta si antes ha rebotado en algo. Un material refleja y devuelve mate a la vez: cuando el
// camino sigue por ahí, lo que traiga se parte entre los dos según lo que pese cada uno en esa dirección. Por eso las partes suman la imagen, sin que falte nada.

import { bsdfEval, bsdfGloss, bsdfTints } from "./bsdf.ts"

/** Dónde está cada cosa entre los números de un píxel (son sumas, como en la película): PASS_STRIDE en passes.wgsl. `TOUCH`: objeto + 1, su triángulo y lo que pesan ahí su segunda esquina y la tercera, de la primera muestra que da en algo. `IDS`: seis objetos y seis materiales, cada uno con las muestras que lleva. */
export const PART = {
  DIFFUSE_DIRECT: 0, DIFFUSE_INDIRECT: 3, GLOSSY_DIRECT: 6, GLOSSY_INDIRECT: 9, TRANSMISSION_DIRECT: 12, TRANSMISSION_INDIRECT: 15, VOLUME_DIRECT: 18, VOLUME_INDIRECT: 21, EMISSION: 24,
  DIFFUSE_COLOR: 27, GLOSSY_COLOR: 30, TRANSMISSION_COLOR: 33, OPEN: 36, LIT: 39, AROUND: 42, HITS: 43, TOUCH: 44, OBJECTS: 48, MATERIALS: 60, NORMAL: 72,
} as const
export const PART_STRIDE = 78, RANKS = 6
/** Los números que van detrás de los de siempre en la película de la tarjeta: los pases, o tres por grupo de luces. */
export const apartOf = (scene: { parts?: unknown; groups?: { count: number } }): number => (scene.groups ? scene.groups.count * 3 : scene.parts ? PART_STRIDE : 0)
/** Los que son sumas de todas las muestras: los demás dicen qué se toca y de quién es cada recorte. */
export const PART_SUMS: readonly number[] = Array.from({ length: PART_STRIDE }, (_, i) => i).filter((i) => i < 44 || (i > 48 && i < 72 && i & 1) || (i > 71 && i < 75))

/** A qué va una luz a la que se ha apuntado: a lo que ya va rebotando, al primer sitio, al aire que ve la cámara o a lo que sale de la piel. */
export const TO = { FAR: 0, FIRST: 1, AIR: 2, SKIN: 3 } as const
const SURFACE = 1, THROUGH = 2, IN_AIR = 3
const EMIT = 0, DIFF = 3, GLOSS = 6, AIR = 9, NEAR = 12, FAR = 15, SHARE = 18, AIMED = 21, OPEN = 24, COLORS = 27, N = 36, SIZE = 40
const w = new Float64Array(SIZE), g3 = new Float64Array(3), e4 = new Float64Array(4)
let events = 0, kind = 0, tri = -1, u = 0, v = 0, object = 0, material = 0, around = 0

export function startParts(): void {
  w.fill(0)
  events = kind = 0
  tri = -1
  around = 0
}
const add = (at: number, r: number, g: number, b: number): void => {
  w[at] += r
  w[at + 1] += g
  w[at + 2] += b
}
/** Luz que llega siguiendo el camino. */
export const credit = (r: number, g: number, b: number): void => add(events ? (events === 1 ? NEAR : FAR) : AIR, r, g, b)
/** Lo que brilla donde da. */
export const creditGlow = (r: number, g: number, b: number): void => (events ? credit(r, g, b) : add(EMIT, r, g, b))
/** La de una luz a la que se ha apuntado. */
export function creditAim(to: number, r: number, g: number, b: number): void {
  if (to !== TO.FIRST) return add(to === TO.AIR ? AIR : to === TO.SKIN ? NEAR : FAR, r, g, b)
  add(GLOSS, r * w[AIMED], g * w[AIMED + 1], b * w[AIMED + 2])
  add(DIFF, r * (1 - w[AIMED]), g * (1 - w[AIMED + 1]), b * (1 - w[AIMED + 2]))
}
export const airTo = (): number => (events ? TO.FAR : TO.AIR)
export const aimTo = (leaving: boolean): number => (!events ? TO.FIRST : leaving && events === 1 ? TO.SKIN : TO.FAR)
/** Una luz a la que se apunta: cuánta es sin sombras, y qué parte se reflejaría. (x, y, z), hacia dónde está, en el marco de la superficie. */
export function aimed(surf: Float64Array, wx: number, wy: number, wz: number, x: number, y: number, z: number, r: number, g: number, b: number): void {
  if (events) return
  add(OPEN, r, g, b)
  bsdfEval(surf, wx, wy, wz, x, y, z, false, e4)
  bsdfGloss(surf, wx, wy, wz, x, y, z, g3)
  for (let c = 0; c < 3; c++) w[AIMED + c] = part(g3[c], e4[c])
}
const part = (gloss: number, all: number): number => (all > 1e-20 ? (gloss < all ? gloss / all : 1) : 0)
/** El primer sitio que toca: objeto, triángulo de su malla, lo que pesan ahí la segunda esquina y la tercera, material y normal. */
export function firstTouch(surf: Float64Array, mu: number, o: number, t: number, a: number, b: number, m: number, nx: number, ny: number, nz: number): void {
  object = o
  tri = t
  u = a
  v = b
  material = m
  w[N] = nx
  w[N + 1] = ny
  w[N + 2] = nz
  bsdfTints(surf, mu, w, COLORS)
}
export const setAround = (x: number): void => void (around = x)
/** Por dónde sigue el camino. `weight` en `bs[3..5]` y su densidad en `bs[6]`, como los deja bsdfSample. */
export function turned(surf: Float64Array, wx: number, wy: number, wz: number, bs: Float64Array, transmits: boolean, enters: boolean, leaving: boolean): void {
  if (events) {
    if (!(leaving && events === 1)) events++
    return
  }
  const sharp = !(bs[6] > 0)
  kind = transmits && sharp && !enters ? THROUGH : SURFACE
  events = 1
  if (transmits || sharp) w.fill(transmits ? 0 : 1, SHARE, SHARE + 3)
  else {
    bsdfGloss(surf, wx, wy, wz, bs[0], bs[1], bs[2], g3)
    for (let c = 0; c < 3; c++) w[SHARE + c] = part(g3[c], bs[3 + c] * bs[6])
  }
}
/** Un choque con lo que flota en el aire o en un líquido turbio. */
export function scattered(): void {
  if (!events) kind = IN_AIR
  events++
}

/** Suma la muestra en su píxel, que empieza en `o`. */
export function tally(film: Float32Array, o: number, sound: boolean): void {
  const put = (to: number, from: number, times: 0 | 1 | 2): void => {
    for (let c = 0; c < 3; c++) film[o + to + c] += w[from + c] * (times === 0 ? 1 : times === 1 ? w[SHARE + c] : 1 - w[SHARE + c])
  }
  // Una muestra rota no estropea el píxel: cuenta como negra, igual que en la película
  if (sound) {
    put(PART.DIFFUSE_DIRECT, DIFF, 0)
    put(PART.GLOSSY_DIRECT, GLOSS, 0)
    put(PART.VOLUME_DIRECT, AIR, 0)
    put(PART.EMISSION, EMIT, 0)
    if (kind === SURFACE) {
      put(PART.DIFFUSE_DIRECT, NEAR, 2)
      put(PART.DIFFUSE_INDIRECT, FAR, 2)
      put(PART.GLOSSY_DIRECT, NEAR, 1)
      put(PART.GLOSSY_INDIRECT, FAR, 1)
    } else {
      put(kind === THROUGH ? PART.TRANSMISSION_DIRECT : PART.VOLUME_DIRECT, NEAR, 0)
      put(kind === THROUGH ? PART.TRANSMISSION_INDIRECT : PART.VOLUME_INDIRECT, FAR, 0)
    }
    put(PART.OPEN, OPEN, 0)
    put(PART.LIT, DIFF, 0)
    put(PART.LIT, GLOSS, 0)
  }
  if (tri < 0) return
  for (let c = 0; c < 9; c++) film[o + PART.DIFFUSE_COLOR + c] += w[COLORS + c]
  film[o + PART.AROUND] += around
  film[o + PART.HITS]++
  for (let c = 0; c < 3; c++) film[o + PART.NORMAL + c] += w[N + c]
  if (!film[o + PART.TOUCH]) {
    film[o + PART.TOUCH] = object
    film[o + PART.TOUCH + 1] = tri
    film[o + PART.TOUCH + 2] = u
    film[o + PART.TOUCH + 3] = v
  }
  for (const [list, id] of [[PART.OBJECTS, object], [PART.MATERIALS, material]])
    for (let k = o + list; k < o + list + RANKS * 2; k += 2) if (film[k] === id || !film[k]) {
      film[k] = id
      film[k + 1]++
      break
    }
}
