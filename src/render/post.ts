// El revelado: de la película (sumas de luz por píxel) a la imagen que se ve. Exposición, curva de tono, filtro
// de ruido, fondo, sombras del suelo, resplandor, viñeta y números para que una IA juzgue la imagen sin mirarla.

import { lineOf } from "./lens.ts"
import { hexToLinear, srgbToLinear } from "../tex/color.ts"
import { own, room, scratch, share, still } from "../side/pool.ts"
import { COUNTS, type Level, type Print, SUMS, haloRows, printRows, sampleAt, seatOf, shrinkAcross, shrinkDown, spreadRows } from "./darkroom.ts"
import { skyFrom } from "./aerial.ts"
import { driftRows } from "./drift.ts"
import { makeEnv } from "./env.ts"
import { PART_STRIDE } from "./parts.ts"

export { toneMap } from "./tone.ts"
import type { Tone } from "../core/scene.ts"
import { type Clean, type Film, type DevelopSettings, type ImageStats, type PackedCamera, SEEN_STRIDE } from "./types.ts"

function buffer<T>(Type: { new (b: ArrayBufferLike): T; BYTES_PER_ELEMENT: number }, n: number, shared: boolean): T {
  const bytes = n * Type.BYTES_PER_ELEMENT
  return new Type(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes))
}

/** Película vacía. Con `shared`, sus arrays viven en SharedArrayBuffer para que los hilos sumen en ella. */
export function createFilm(width: number, height: number, shared = false, background = false, parts = false, adapts = false, picky = false): Film {
  const n = width * height
  return {
    width, height,
    colorA: buffer(Float32Array, n * 3, shared), colorB: buffer(Float32Array, n * 3, shared),
    albedo: buffer(Float32Array, n * 3, shared), normal: buffer(Float32Array, n * 3, shared),
    depth: buffer(Float32Array, n, shared), lum2: buffer(Float32Array, n, shared), alpha: buffer(Float32Array, n, shared),
    shadowNum: buffer(Float32Array, n * 3, shared), shadowDen: buffer(Float32Array, n * 3, shared), objId: buffer(Uint16Array, n, shared),
    ...(background ? { bg: buffer(Float32Array, n * 3, shared) } : {}),
    ...(parts ? { parts: buffer(Float32Array, n * PART_STRIDE, shared) } : {}),
    ...(adapts ? { ended: buffer(Uint16Array, n, shared) } : {}),
    ...(picky ? { seen: buffer(Float32Array, n * SEEN_STRIDE, shared) } : {}),
  }
}

/** Lo que solo hace falta si algo sale distinto (un fotograma limpio trazado con la tarjeta no lo mira): se reserva cuando alguien lo toque. A 2169 × 1300 son 240 MB. */
const SELDOM = ["colorA", "colorB", "albedo", "normal", "lum2", "shadowNum", "shadowDen", "objId"] as const
export function lightFilm(width: number, height: number, background = false): Film {
  const n = width * height, film = { width, height, slim: true, depth: buffer(Float32Array, n, true), alpha: buffer(Float32Array, n, true), ...(background ? { bg: buffer(Float32Array, n * 3, true) } : {}) }
  for (const k of SELDOM) Object.defineProperty(film, k, { configurable: true, enumerable: true, get() {
    const value = k === "objId" ? buffer(Uint16Array, n, true) : buffer(Float32Array, k === "lum2" ? n : n * 3, true)
    Object.defineProperty(film, k, { value, enumerable: true, writable: true, configurable: true })
    return value
  } })
  return film as unknown as Film
}

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** Dónde deja la exposición automática un blanco mate bien iluminado, en luz lineal: AgX tiene sitio de sobra por encima. */
const WHITE: Record<Tone, number> = { agx: 0.68, neutral: 0.5, filmic: 0.5 }

/**
 * Exposición automática: mide la LUZ que llega al sujeto (color dividido por su albedo), no su color, para que un
 * objeto negro siga negro y uno blanco, blanco. Manda lo iluminado, no los rincones: cuenta la mitad de la imagen que va
 * del 40 al 90 % más claro, como hace un fotógrafo al medir. EV = log2(objetivo / media geométrica de esa parte).
 * Una escena oscura se aclara, pero no del todo: la noche tiene que seguir pareciendo noche. `light`: la luz ya sin ruido
 * (por muestra), si la hay; el ruido baja la media de los logaritmos y daría una foto más clara cuantas menos muestras.
 */
export function autoExposure(film: Film, samples: number, light?: Float32Array | null, tone: Tone = "neutral", glare = 0): number {
  const n = film.width * film.height, count = new Uint32Array(48 * STEPS), sums = new Float64Array(48 * STEPS)
  for (let i = 0; i < n; i++) {
    const a = film.alpha[i]
    if (a <= 0.5 * samples) continue
    const l = light ? (lum(light[i * 3], light[i * 3 + 1], light[i * 3 + 2]) * samples) / a : lum(film.colorA[i * 3] + film.colorB[i * 3], film.colorA[i * 3 + 1] + film.colorB[i * 3 + 1], film.colorA[i * 3 + 2] + film.colorB[i * 3 + 2]) / a
    const al = lum(film.albedo[i * 3], film.albedo[i * 3 + 1], film.albedo[i * 3 + 2]) / a
    if (!(l > 0) || !(al > 1e-4)) continue
    const e = Math.log2(l / al + 1e-6), b = Math.floor((e - LOW) * STEPS)
    const k = b < 0 ? 0 : b >= count.length ? count.length - 1 : b
    count[k]++
    sums[k] += e
  }
  return exposureOf(count, sums, tone, glare)
}
/** De cuánto en cuánto se cuenta la luz, en pasos, y desde dónde. */
const STEPS = 16, LOW = -24
/** La exposición, de cuántos puntos hay con cada luz. Sin `sums` (lo que suman sus logaritmos), se cuenta cada uno en el centro de su casilla. */
export function exposureOf(count: Uint32Array, sums: Float64Array | null, tone: Tone, glare: number): number {
  const total = count.reduce((s, n) => s + n, 0)
  // Con una llama en la foto, como un fotógrafo: se mide por ella, y el corazón queda claro pero con color
  const most = glare > 0 ? Math.log2(7 / glare) : 12
  if (!total) return glare > 0 ? Math.min(12, most) : 0
  let seen = 0, sum = 0, used = 0
  const from = 0.4 * total, to = 0.9 * total
  for (let k = 0; k < count.length; k++) {
    if (!count[k]) continue
    const take = Math.min(seen + count[k], to) - Math.max(seen, from)
    if (take > 0) {
      sum += (sums ? sums[k] / count[k] : LOW + (k + 0.5) / STEPS) * take
      used += take
    }
    seen += count[k]
  }
  let ev = Math.log2(WHITE[tone]) - sum / used
  if (ev > 3) ev = 3 + (ev - 3) * 0.75
  return ev > most ? most : ev > 12 ? 12 : ev < -12 ? -12 : ev
}

const KERNEL = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16]

/**
 * Filtro de ruido à-trous (5 pasadas) sobre la luz demodulada (color / albedo), guiado por la varianza de cada
 * píxel, la normal y la profundidad: alisa el ruido sin emborronar texturas ni bordes. Devuelve la radiancia
 * media filtrada del sujeto (3 por píxel, ya multiplicada por la cobertura). No toca el fondo.
 */
export function denoise(film: Film, samples: number): Float32Array {
  const w = film.width, h = film.height, n = w * h
  const out = new Float32Array(n * 3)
  let irr = new Float32Array(n * 3), tmp = new Float32Array(n * 3)
  let variance = new Float32Array(n), vtmp = new Float32Array(n)
  const nrm = new Float32Array(n * 3), dep = new Float32Array(n), alb = new Float32Array(n * 3), valid = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = film.alpha[i]
    if (!(a > 0)) continue
    valid[i] = 1
    const half = a / 2 > 0.5 ? a / 2 : 0.5
    let la = 0, lb = 0
    for (let c = 0; c < 3; c++) {
      const al = film.albedo[i * 3 + c] / a + 1e-3
      alb[i * 3 + c] = al
      irr[i * 3 + c] = (film.colorA[i * 3 + c] + film.colorB[i * 3 + c]) / a / al
      const wgt = c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722
      la += (wgt * film.colorA[i * 3 + c]) / half / al
      lb += (wgt * film.colorB[i * 3 + c]) / half / al
    }
    // Varianza de la media, estimada con las dos mitades de las muestras
    variance[i] = samples > 1 ? ((la - lb) * (la - lb)) / 4 : 1e4
    const nx = film.normal[i * 3], ny = film.normal[i * 3 + 1], nz = film.normal[i * 3 + 2]
    const nl = Math.hypot(nx, ny, nz) || 1
    nrm[i * 3] = nx / nl
    nrm[i * 3 + 1] = ny / nl
    nrm[i * 3 + 2] = nz / nl
    dep[i] = film.depth[i] / a
  }
  // La varianza de un solo píxel es muy ruidosa: se suaviza 3×3 antes de usarla
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!valid[i]) continue
      let s = 0, c = 0
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || !valid[yy * w + xx]) continue
          s += variance[yy * w + xx]
          c++
        }
      vtmp[i] = s / c
    }
  ;[variance, vtmp] = [vtmp, variance]
  // Pendiente de la profundidad: en una superficie inclinada la profundidad cambia de píxel a píxel sin que haya borde
  const slope = new Float32Array(n)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!valid[i]) continue
      let g = Infinity
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j < 0 || j >= n || !valid[j]) continue
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue
        const d = Math.abs(dep[j] - dep[i])
        if (d < g) g = d
      }
      slope[i] = g === Infinity ? 0 : g
    }
  for (let pass = 0; pass < 5; pass++) {
    const step = 1 << pass
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (!valid[i]) continue
        const lp = lum(irr[i * 3], irr[i * 3 + 1], irr[i * 3 + 2])
        const sigma = 4 * Math.sqrt(variance[i]) + 1e-4
        const zTol = slope[i] * step * 2 + dep[i] * 2e-3 + 1e-6
        let sr = 0, sg = 0, sb = 0, sw = 0, sv = 0
        for (let ky = -2; ky <= 2; ky++) {
          const yy = y + ky * step
          if (yy < 0 || yy >= h) continue
          for (let kx = -2; kx <= 2; kx++) {
            const xx = x + kx * step
            if (xx < 0 || xx >= w) continue
            const j = yy * w + xx
            if (!valid[j]) continue
            let wgt = KERNEL[kx + 2] * KERNEL[ky + 2]
            if (j !== i) {
              const nd = nrm[i * 3] * nrm[j * 3] + nrm[i * 3 + 1] * nrm[j * 3 + 1] + nrm[i * 3 + 2] * nrm[j * 3 + 2]
              if (nd <= 0) continue
              const n2 = nd * nd, n8 = n2 * n2 * n2 * n2
              const lq = lum(irr[j * 3], irr[j * 3 + 1], irr[j * 3 + 2])
              wgt *= n8 * n8 * n8 * n8 * n8 * n8 * n8 * n8 * Math.exp(-Math.abs(dep[i] - dep[j]) / zTol - Math.abs(lp - lq) / sigma)
            }
            sr += irr[j * 3] * wgt
            sg += irr[j * 3 + 1] * wgt
            sb += irr[j * 3 + 2] * wgt
            sv += variance[j] * wgt * wgt
            sw += wgt
          }
        }
        tmp[i * 3] = sr / sw
        tmp[i * 3 + 1] = sg / sw
        tmp[i * 3 + 2] = sb / sw
        vtmp[i] = sv / (sw * sw)
      }
    ;[irr, tmp] = [tmp, irr]
    ;[variance, vtmp] = [vtmp, variance]
  }
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue
    const cov = film.alpha[i] / samples
    for (let c = 0; c < 3; c++) out[i * 3 + c] = irr[i * 3 + c] * alb[i * 3 + c] * cov
  }
  return out
}

/**
 * Resplandor: la imagen repartida por una pirámide de tamaños cada vez menores y vuelta a sumar, como la luz que se
 * esparce dentro de un objetivo. Conserva la luz total. `src`: 3 números por píxel.
 */
export const glow = (src: Float32Array, w: number, h: number): Float32Array => scratch(() => own(halo(src, w, h)))
function halo(src: Float32Array, w: number, h: number): Float32Array {
  const levels: Level[] = [{ w, h, d: src }]
  while (levels.length < 9) {
    const a = levels[levels.length - 1]
    if (Math.min(a.w, a.h) < 8) break
    const W = (a.w + 1) >> 1, H = (a.h + 1) >> 1, half = { w: W, h: a.h, d: room(Float32Array, W * a.h * 3, false) }, b = { w: W, h: H, d: room(Float32Array, W * H * 3, false) }
    share("shrinkAcross", shrinkAcross, { a, b: half }, a.h)
    share("shrinkDown", shrinkDown, { a: half, b }, H)
    levels.push(b)
  }
  let up = levels[levels.length - 1]
  for (let i = levels.length - 2; i >= 0 && levels.length > 1; i--) {
    const a = levels[i], out = { w: a.w, h: a.h, d: room(Float32Array, a.w * a.h * 3, false) }
    // En cada paso, cuatro quintos de la luz siguen hacia lo más ancho; de la imagen de partida no se suma nada
    share("spreadRows", spreadRows, { a, b: up, out, own: i ? 0.2 : 0, wide: i ? 0.8 : 1 }, a.h)
    up = out
  }
  return up.d
}

/** El resplandor de la imagen entera, que se midió en pequeño, en este trozo. */
function haloAt(a: Exclude<NonNullable<DevelopSettings["halo"]>, "tell">, crop: PackedCamera["crop"], w: number, h: number): Float32Array {
  const me = seatOf(crop, w, h), all = seatOf(a.crop, a.w, a.h), out = room(Float32Array, w * h * 3, false), kx = all.width / me.width, ky = all.height / me.height
  share("haloRows", haloRows, { a: { w: a.w, h: a.h, d: a.d }, out, w, x0: (me.x + 0.5) * kx - 0.5 - all.x, y0: (me.y + 0.5) * ky - 0.5 - all.y, dx: kx, dy: ky }, h)
  return out
}

/**
 * De la película a píxeles RGBA de 8 bits (sin premultiplicar), más las estadísticas de la imagen.
 * `clean`: lo que ya filtró la tarjeta gráfica (src/gpu/denoise.ts), en vez del filtro de aquí. `sixteen`: además, la misma imagen en 16 bits.
 */
export const develop = (film: Film, samples: number, s: DevelopSettings, clean?: Clean | null, sixteen = false): Developed => scratch(() => developed(film, samples, s, clean, sixteen))
export type Developed = { rgba: Uint8Array; hasAlpha: boolean; stats: ImageStats; deep?: Uint16Array; /** El resplandor, si se pide (`halo: "tell"`). */ halo?: Float32Array }
/** La luz por píxel, por su cobertura y con el entorno detrás si se ve; la que le queda al suelo invisible, y la exposición. */
function measured(film: Film, S: number, samples: number, s: DevelopSettings, clean?: Clean | null): { light: Float32Array; shade: Float32Array | null; ev: number; filtered: Float32Array | null } {
  const w = film.width, h = film.height, n = w * h
  const filtered = s.denoise && samples > 0 ? (clean?.light ?? denoise(film, S)) : null
  const ev = (s.exposure === "auto" ? autoExposure(film, S, filtered, s.tone, s.glare) : s.exposure) + (s.bias ?? 0)
  const shade = onlyThere(film, s.floor ? floorShade(film, filtered ? clean : null) : null, !!s.sheer)
  const light = room(Float32Array, n * 3, false)
  if (filtered) light.set(filtered)
  else for (let i = 0; i < n * 3; i++) light[i] = (film.colorA[i] + film.colorB[i]) / S
  if (s.background === "environment" && s.env && s.camera && !s.backdrop) addEnvironment(light, film, S, s, shade, filtered ? clean : null)
  if (s.drift && s.camera) share("driftRows", driftRows, { w, h, light, alpha: film.alpha, depth: film.depth, camera: s.camera, drift: s.drift }, h)
  return { light, shade, ev, filtered }
}
/** Los dos colores de un fondo en degradado, en sRGB. */
const ends = (g: { top: string; bottom: string }): Float64Array[] => [g.top, g.bottom].map((hex) => { const v = parseInt(hex.slice(1), 16); return Float64Array.of(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255) })

export type Negative = { light: Float32Array; hasAlpha: boolean; ev: number; behind?: Float32Array; shade?: Float32Array }

/**
 * El negativo: la luz sin curva ni retoques, ya expuesta, para guardarla entera. RGBA lineal y premultiplicada (como la quiere un EXR). Un fondo liso va con su
 * color, en lineal. `apart`: además, el fondo por su lado y lo que le quitan las sombras del suelo, tres números por punto cada uno.
 */
export const negative = (film: Film, samples: number, s: DevelopSettings, clean?: Clean | null, apart = false): Negative =>
  scratch(() => {
    const S = samples > 0 ? samples : 1, { width: w, height: h } = film, { light, shade, ev, filtered } = measured(film, S, samples, s, clean), gain = Math.pow(2, ev), out = new Float32Array(w * h * 4), clear = s.background === "transparent", env = s.background === "environment"
    const row = new Float64Array(3), two = typeof s.background === "object" ? ends(s.background) : null, seat = seatOf(s.camera?.crop, w, h)
    if (typeof s.background === "string" && !clear && !env) hexToLinear(s.background, row)
    let hasAlpha = false
    const behind = apart ? new Float32Array(w * h * 3) : null, own = (k: number): number => (filtered ? filtered[k] : (film.colorA[k] + film.colorB[k]) / S)
    for (let y = 0, i = 0; y < h; y++) {
      if (two) for (let c = 0; c < 3; c++) row[c] = srgbToLinear(two[0][c] + (two[1][c] - two[0][c]) * (seat.height > 1 ? (seat.y + y) / (seat.height - 1) : 0))
      for (let x = 0; x < w; x++, i++) {
        const k = i * 3, o = i * 4, miss = env ? 0 : Math.max(0, 1 - film.alpha[i] / S)
        if (s.backdrop && miss > 0) sampleAt(s.backdrop, ((seat.x + x + 0.5) * s.backdrop.w) / seat.width - 0.5, ((seat.y + y + 0.5) * s.backdrop.h) / seat.height - 0.5, row)
        for (let c = 0; c < 3; c++) {
          out[o + c] = light[k + c] * gain + (clear ? 0 : row[c] * miss * (shade ? shade[k + c] : 1))
          if (behind) behind[k + c] = Math.max(0, out[o + c] - own(k + c) * gain)
        }
        // En transparente, la sombra del suelo va como opacidad
        out[o + 3] = clear ? 1 - miss * (shade ? Math.min(1, lum(shade[k], shade[k + 1], shade[k + 2])) : 1) : 1
        if (out[o + 3] < 1) hasAlpha = true
      }
    }
    return { light: out, hasAlpha, ev, ...(behind ? { behind } : {}), ...(apart && shade ? { shade: Float32Array.from(shade) } : {}) }
  })
function developed(film: Film, samples: number, s: DevelopSettings, clean?: Clean | null, sixteen = false): Developed {
  const w = film.width, h = film.height, n = w * h
  const S = samples > 0 ? samples : 1
  // 1) La luz de la escena por píxel. Si se ve el entorno, ya con él detrás
  const { light, shade, ev, filtered } = measured(film, S, samples, s, clean)
  const look = { contrast: s.contrast ?? 1, saturation: s.saturation ?? 1, warmth: s.warmth ?? 0, tint: s.tint ?? 0, faded: s.faded ?? 0, lift: s.lift ?? 0, vivid: s.vivid ?? 0 }
  const transparent = s.background === "transparent" && !s.backdrop
  const gradient = typeof s.background === "object" && !s.backdrop
  const useEnv = s.background === "environment" && !!s.env && !!s.camera && !s.backdrop
  const bloom = transparent ? 0 : Math.min(1, Math.max(0, s.bloom ?? 0)) * 0.3
  const vignette = transparent ? 0 : Math.min(1, Math.max(0, s.vignette ?? 0))
  const around = bloom > 0 ? (typeof s.halo === "object" ? haloAt(s.halo, s.camera?.crop, w, h) : halo(light, w, h)) : null

  // 2) A la pantalla
  const bg = new Float64Array(3), [top, bottom] = gradient ? ends(s.background as { top: string; bottom: string }) : [new Float64Array(3), new Float64Array(3)]
  if (!gradient && !transparent && !useEnv && typeof s.background === "string") hexToLinear(s.background, bg)
  const print: Print = {
    w, h, S, alpha: film.alpha, ...(film.slim ? { colorA: light, colorB: light } : { colorA: film.colorA, colorB: film.colorB }), light, halo: around, shade, bloom, vignette, tone: s.tone, gain: Math.pow(2, ev), look,
    transparent, gradient, useEnv, mixed: !!s.haze && !useEnv && !s.backdrop, bg, backdrop: s.backdrop ?? null, top, bottom, crop: s.camera?.crop ?? null,
    rgba: room(Uint8Array, n * 4, false), deep: sixteen ? room(Uint16Array, n * 4, false) : null, hist: room(Uint32Array, 256), counts: room(Int32Array, COUNTS), sums: room(Float64Array, h * SUMS), reach: room(Int32Array, h * 2, false),
  }
  // Por filas, entre los hilos del corro. Las sumas van fila a fila, y así salen iguales con los que sean
  share("printRows", printRows, print, h)
  const rgba = own(print.rgba), { hist } = print, [subj, clipped, dark, probes, seeThrough] = print.counts
  let lumSum = 0, noise = 0, cover = 0, x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) {
    lumSum += print.sums[y * SUMS]
    noise += print.sums[y * SUMS + 1]
    cover += print.sums[y * SUMS + 2]
    const a = print.reach[y * 2], b = print.reach[y * 2 + 1]
    if (b < 0) continue
    x0 = Math.min(x0, a)
    x1 = Math.max(x1, b)
    y0 = Math.min(y0, y)
    y1 = y
  }
  const pct = (p: number): number => {
    if (!subj) return 0
    let acc = 0
    for (let k = 0; k < 256; k++) {
      acc += hist[k]
      if (acc >= p * subj) return k / 255
    }
    return 1
  }
  // Con filtro, el ruido que queda es bastante menor que el medido entre mitades: se estima por el nº de píxeles que
  // promedia (la red neuronal quita bastante más que el filtro de aquí)
  const residual = probes ? (noise / probes) * (filtered ? (clean ? 0.1 : 0.25) : 1) * (samples > 1 ? 1 : 0) : 0
  return {
    rgba,
    ...(print.deep ? { deep: own(print.deep) } : {}), ...(s.halo === "tell" && around ? { halo: still(own(around)) } : {}),
    hasAlpha: seeThrough > 0,
    stats: {
      exposure: { ev, auto: s.exposure === "auto" },
      luminance: { mean: subj ? lumSum / subj : 0, p5: pct(0.05), p50: pct(0.5), p95: pct(0.95) },
      clipped: subj ? clipped / subj : 0,
      dark: subj ? dark / subj : 0,
      noise: residual,
      coverage: cover / n,
      subjectBox: subj ? [x0, y0, x1, y1] : null,
    },
  }
}

/** Hasta cuánto puede aclarar el suelo invisible lo que le devuelven los objetos (lo mismo que en src/gpu/wgsl/denoise-io.wgsl). */
const GLOW = 100
/**
 * Cuánta luz tiene el suelo invisible en cada píxel, por canal, frente a la que tendría vacío: menos de 1 a la sombra, más de 1 junto a una
 * pared clara o una pantalla encendida. null si no se ve.
 */
function floorShade(film: Film, clean?: Clean | null): Float32Array | null {
  if (clean?.shade) return clean.shade
  const w = film.width, h = film.height, n = w * h, D = film.shadowDen
  const shade = new Float32Array(n * 3).fill(1)
  /** ¿Se ve el suelo en ese píxel? */
  const floor = new Uint8Array(n)
  for (let i = 0; i < n; i++) if (D[i * 3] + D[i * 3 + 1] + D[i * 3 + 2] > 1e-9) {
    floor[i] = 1
    for (let k = i * 3; k < i * 3 + 3; k++) shade[k] = D[k] > 1e-9 ? Math.min(GLOW, Math.max(0, film.shadowNum[k] / D[k])) : 1
  }
  if (!floor.includes(1)) return null
  // El cociente de las dos sumas llega con pocas muestras: se suaviza un poco
  const t = new Float32Array(n * 3)
  for (let pass = 0; pass < 2; pass++) {
    t.set(shade)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (!floor[i]) continue
        let r = 0, g = 0, b = 0, wt = 0
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx, yy = y + dy, j = yy * w + xx
            if (xx < 0 || yy < 0 || xx >= w || yy >= h || !floor[j]) continue
            const k = KERNEL[dx + 2] * KERNEL[dy + 2]
            r += shade[j * 3] * k
            g += shade[j * 3 + 1] * k
            b += shade[j * 3 + 2] * k
            wt += k
          }
        t[i * 3] = r / wt
        t[i * 3 + 1] = g / wt
        t[i * 3 + 2] = b / wt
      }
    shade.set(t)
  }
  return shade
}

/**
 * Lo que se le hace al fondo en cada punto. En un canto, solo parte de lo que se ve de él está en algo que recoge sombras: lo demás (un hueco, el aire) no se
 * oscurece. Y por un vidrio con color se ve teñido.
 */
function onlyThere(film: Film, shade: Float32Array | null, sheer: boolean): Float32Array | null {
  const { seen } = film
  if (!seen || (!shade && !sheer)) return shade
  const n = film.width * film.height, out = new Float32Array(n * 3)
  for (let i = 0, k = 0, o = 0; i < n; i++, k += 3, o += SEEN_STRIDE) {
    // Casi todos: se ve igual de cada color, y nada recoge ahí sombras
    if (!(seen[o] > 0) && seen[o + 1] === seen[o + 2] && seen[o + 2] === seen[o + 3]) {
      out[k] = out[k + 1] = out[k + 2] = 1
      continue
    }
    const all = lum(seen[o + 1], seen[o + 2], seen[o + 3]), f = all > 1e-6 ? seen[o] / all : 0
    for (let c = 0; c < 3; c++) out[k + c] = (shade ? 1 - (f < 1 ? f : 1) * (1 - shade[k + c]) : 1) * (sheer && all > 1e-6 ? seen[o + 1 + c] / all : 1)
  }
  return out
}

/** Pone el entorno detrás de lo que no cubren los objetos. Con desenfoque viene de la película; sin él, se calcula. */
function addEnvironment(light: Float32Array, film: Film, S: number, s: DevelopSettings, shade: Float32Array | null, clean?: Clean | null): void {
  const w = film.width, h = film.height
  const back = clean?.back ?? null
  if (film.bg) {
    for (let i = 0; i < w * h; i++) {
      const k = back ? 1 : 1 / S, src = back ?? film.bg
      for (let q = i * 3; q < i * 3 + 3; q++) light[q] += src[q] * k * (shade ? shade[q] : 1)
    }
    return
  }
  const env = makeEnv(s.env!, s.envMap ?? null, false, (2 * s.camera!.tanX) / w), cam = s.camera!, sun = s.sun
  const c = new Float64Array(3)
  const line = new Float64Array(6)
  // Medio píxel de ángulo, para que el borde del disco del sol no salga a escalones
  const soft = cam.ortho ? 1e-3 : cam.tanX / w
  const sunA = sun ? Math.acos(sun.cos) : 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, miss = 1 - film.alpha[i] / S
      if (!(miss > 0)) continue
      lineOf(cam, (x + 0.5) / w, (y + 0.5) / h, 0, line)
      const dx = line[3], dy = line[4], dz = line[5]
      skyFrom(s.aerial, env, cam.eye[0], cam.eye[1], cam.eye[2], dx, dy, dz, c)
      if (sun) {
        const ex = dx - sun.dir[0], ey = dy - sun.dir[1], ez = dz - sun.dir[2], a = Math.sqrt(ex * ex + ey * ey + ez * ez)
        if (a < sunA + soft) {
          const t = Math.min(1, (sunA + soft - a) / (2 * soft))
          for (let q = 0; q < 3; q++) c[q] += sun.radiance[q] * t
        }
      }
      for (let q = 0; q < 3; q++) light[i * 3 + q] += c[q] * miss * (shade ? shade[i * 3 + q] : 1)
    }
}
