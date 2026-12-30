// De qué color sale cada punto de una vista: lo que lleva puesto un objeto (`Coat`) y la luz de taller. Aparte del dibujado (render.ts) y sin conocer el
// documento, porque se reparte por filas entre los hilos del corro (side/pool.ts): a cada uno le llegan listas y materiales, y cada punto sale igual lo haga quien lo haga.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { linearToSrgb } from "../tex/color.ts"
import { compileTexture, setFootprint } from "../tex/eval.ts"
import { SURF, SURF_SIZE, type TexEval, type TexPrep } from "../tex/types.ts"

/** Marca de «visto por detrás» en el número de triángulo. */
export const BACK = 2 ** 31
/** Lo que se ve del revés, y lo resaltado. */
export const BACKFACE: Vec3 = [0.92, 0.18, 0.62], HIGHLIGHT: Vec3 = [1.0, 0.55, 0.1]
const GREY: Vec3 = [0.72, 0.73, 0.76]

type Corners = { corner: Uint32Array; P: Float32Array; N: Float32Array }
/** Lo que hace falta de un objeto para saber su color en cualquier punto. */
export type Coat = {
  /** Sus triángulos, como se ven. */
  corner: Uint32Array
  N: Float32Array
  triFace: Uint32Array
  triMaterial: Uint16Array
  /** De sus normales a las del mundo. */
  normal: Mat4
  /** Color de cada ranura de material. */
  mats: { c: Vec3; metal: number; rough: number; emissive: Vec3 | null }[]
  /** ¿Puede tener agujeros cada ranura? (solo si lleva capas o fotos) */
  cuts: boolean[] | null
  /** Si el dibujo de cada ranura es borroso de por sí (ruido, manchas): se calcula una vez cada cuatro píxeles. */
  soft: boolean[] | null
  /** Caras resaltadas. */
  marked: Uint8Array | null
  /** En magenta, lo que se ve del revés: delata agujeros y normales mal puestas. Un modelo importado trae láminas de una cara (hojas, papeles) hechas a propósito. */
  tint: boolean
  /** Su dibujo, y los triángulos donde se calcula: los mismos, en reposo. */
  prep: TexPrep | null
  rest: Corners | null
  /** Pintado de un color propio (un objeto, un color) o del de la región de cada cara, y qué número tiene cada una. */
  own: Vec3 | null
  regions: { of: ArrayLike<number>; colors: Vec3[]; numbers: number[] } | null
}

const compiled = new WeakMap<TexPrep, { tex: TexEval; nm: Mat4 }>()
/** El dibujo de un objeto, listo para preguntarle. */
function drawingOf(prep: TexPrep): { tex: TexEval; nm: Mat4 } {
  let d = compiled.get(prep)
  if (!d) compiled.set(prep, (d = { tex: compileTexture(prep), nm: m4.normalMatrix(prep.toTex) }))
  return d
}

/** Lo último que ha dicho `texel`: color, emisión, lo que tuerce el relieve (tres de cada), metal y rugosidad. */
const T = new Float64Array(11), out = new Float64Array(SURF_SIZE), slope = new Float64Array(3)
/**
 * Lo que tiene un punto de un objeto con capas: deja en T el color (sRGB, como el resto de la vista), la emisión y lo que el relieve tuerce la normal (en el
 * mundo), y devuelve su opacidad. `a` y `b`: el peso de las dos primeras esquinas de su triángulo. `width`: lo que mide el píxel, en metros; con 0, solo la opacidad.
 */
function texel(coat: Coat, t: number, a: number, b: number, width: number): number {
  const prep = coat.prep!, { P, N, corner } = coat.rest!, { tex, nm } = drawingOf(prep), i = corner[t * 3] * 3, j = corner[t * 3 + 1] * 3, k = corner[t * 3 + 2] * 3, c = 1 - a - b, m = prep.toTex, slot = coat.triMaterial[t]
  const lx = a * P[i] + b * P[j] + c * P[k], ly = a * P[i + 1] + b * P[j + 1] + c * P[k + 1], lz = a * P[i + 2] + b * P[j + 2] + c * P[k + 2]
  const ux = a * N[i] + b * N[j] + c * N[k], uy = a * N[i + 1] + b * N[j + 1] + c * N[k + 1], uz = a * N[i + 2] + b * N[j + 2] + c * N[k + 2]
  // El sitio y la normal, en el espacio del dibujo
  const qx = m[0] * lx + m[4] * ly + m[8] * lz + m[12], qy = m[1] * lx + m[5] * ly + m[9] * lz + m[13], qz = m[2] * lx + m[6] * ly + m[10] * lz + m[14]
  let nx = nm[0] * ux + nm[4] * uy + nm[8] * uz, ny = nm[1] * ux + nm[5] * uy + nm[9] * uz, nz = nm[2] * ux + nm[6] * uy + nm[10] * uz
  const l = Math.hypot(nx, ny, nz) || 1
  nx /= l
  ny /= l
  nz /= l
  setFootprint(width, width * 1.5)
  tex.surface(slot, qx, qy, qz, nx, ny, nz, t, 0, out)
  const opacity = out[SURF.OPACITY]
  if (!width) return opacity
  for (let k = 0; k < 3; k++) {
    T[k] = linearToSrgb(out[k])
    T[3 + k] = out[SURF.ER + k] > 0 ? Math.min(1, linearToSrgb(Math.min(1, out[SURF.ER + k]))) : 0
    T[6 + k] = 0
  }
  T[9] = out[SURF.METALLIC]
  T[10] = out[SURF.ROUGHNESS]
  if (tex.hasHeight(slot) || tex.hasSlope(slot)) {
    // El gradiente de la altura está en metros del dibujo: pasa a local con la traspuesta y de ahí al mundo
    const g = slope
    tex.heightGradient(slot, qx, qy, qz, nx, ny, nz, t, Math.max(1e-6, width), g, true)
    const d = g[0] * nx + g[1] * ny + g[2] * nz
    let gx = g[0] - d * nx, gy = g[1] - d * ny, gz = g[2] - d * nz
    const steep = Math.hypot(gx, gy, gz), k = steep > 1.5 ? 1.5 / steep : 1
    gx *= k
    gy *= k
    gz *= k
    const hx = m[0] * gx + m[1] * gy + m[2] * gz, hy = m[4] * gx + m[5] * gy + m[6] * gz, hz = m[8] * gx + m[9] * gy + m[10] * gz, M = coat.normal
    T[6] = M[0] * hx + M[4] * hy + M[8] * hz
    T[7] = M[1] * hx + M[5] * hy + M[9] * hz
    T[8] = M[2] * hx + M[6] * hy + M[10] * hz
  }
  setFootprint(0)
  return opacity
}
/** ¿Hay un agujero (una hoja recortada, una reja) en ese punto de un triángulo? null si no puede haber ninguno. */
export function holeIn(coat: Coat): ((t: number, a: number, b: number) => boolean) | null {
  const { cuts, triMaterial, triFace, marked } = coat
  return cuts?.some(Boolean) ? (t, a, b) => (cuts[triMaterial[t]] ?? cuts[0]) && !marked?.[triFace[t]] && texel(coat, t, a, b, 0) < 0.5 : null
}

export type Mode = "shaded" | "clay" | "objects" | "regions" | "normals"
/** Una vista por pintar, con lo que se ve en cada punto ya sabido (raster.ts): dos por dos puntos por píxel. */
export type Painting = {
  /** Los píxeles, y los puntos de una fila. */
  SW: number
  SH: number
  W: number
  depth: Float32Array
  who: Uint32Array
  tri: Uint32Array
  bary: Float32Array
  /** Donde se pinta: tres números por punto. */
  color: Float32Array
  mode: Mode
  /** El fondo, arriba del todo (de 0 a 255): hacia abajo se oscurece un poco. */
  back: readonly number[]
  /** De dónde vienen la luz principal y la de relleno, el brillo, y hacia dónde está el ojo. */
  key: Vec3
  fill: Vec3
  half: Vec3
  dir: Vec3
  /** Lo que mide un píxel: en metros o, en perspectiva, por cada metro de distancia. */
  metersPerPixel: number | null
  tan: number
  /** Lo que lleva cada objeto (el de número n, en el puesto n − 1). null si no se ve. */
  coats: (Coat | null)[]
  /** Cuánto se ve de cada uno, en puntos, y qué regiones se ven. */
  samples: Uint32Array
  seen: Uint8Array
}
let blockOf = new Float64Array(0), blockTex = new Float64Array(0)
/**
 * Pinta unas cuantas filas, de dos en dos píxeles. Las capas y las fotos, una vez por píxel (no por cada uno de sus cuatro puntos); y la luz también, si los
 * cuatro son de lo mismo y miran casi igual.
 */
export function paintRows(v: Painting, first: number, last: number): void {
  const { SW, SH, W, depth, who, tri: whichTri, bary, color, mode, key, fill, half, dir, coats, seen } = v, plain = mode === "clay" || mode === "normals", rows = Math.ceil(SH / 2), samples = new Uint32Array(coats.length + 1)
  // De cada bloque de 2 × 2 píxeles, lo último calculado: de quién era y qué salió
  const block = Math.ceil(SW / 2)
  if (blockOf.length < block) (blockOf = new Float64Array(block)), (blockTex = new Float64Array(block * T.length))

  /** Pinta un punto con la luz de taller de esta vista. */
  const shade = (i: number, cr: number, cg: number, cb: number, metal: number, rough: number, er: number, eg: number, eb: number, nx: number, ny: number, nz: number, back: boolean): void => {
    const kd = Math.max(0, nx * key[0] + ny * key[1] + nz * key[2])
    const fd = Math.max(0, nx * fill[0] + ny * fill[1] + nz * fill[2])
    const amb = 0.32 + 0.1 * nz
    const diffuse = (amb + kd * 0.72 + fd * 0.22) * (1 - metal * 0.35)
    const nh = Math.max(0, nx * half[0] + ny * half[1] + nz * half[2])
    // Lejos del brillo sale menos de una diezmilmillonésima: ni se calcula
    const sharp = 8 + (1 - rough) * 120, spec = sharp * (1 - nh) > 23 ? 0 : Math.pow(nh, sharp) * (0.12 + metal * 0.75) * (1 - rough * 0.7)
    // Reflejo de un cielo imaginario (claro arriba) y un contraluz en los bordes: sin esto, un metal oscuro
    // sobre fondo oscuro no se distingue, y esta imagen está hecha para leerse
    const nv = Math.max(0, nx * dir[0] + ny * dir[1] + nz * dir[2])
    const sky = (0.2 + 0.5 * (nz * 0.5 + 0.5)) * metal * (1 - rough * 0.5)
    const rim = (1 - nv) * (1 - nv) * (1 - nv) * 0.3
    const lift = 0.03
    if (back) {
      cr = cr * 0.35 + BACKFACE[0] * 0.65
      cg = cg * 0.35 + BACKFACE[1] * 0.65
      cb = cb * 0.35 + BACKFACE[2] * 0.65
    } else {
      cr += lift
      cg += lift
      cb += lift
    }
    color[i * 3] = cr * diffuse + spec * (metal ? cr + 0.3 : 1) + sky * (cr * 0.6 + 0.4) + rim + er * 0.8
    color[i * 3 + 1] = cg * diffuse + spec * (metal ? cg + 0.3 : 1) + sky * (cg * 0.6 + 0.4) + rim + eg * 0.8
    color[i * 3 + 2] = cb * diffuse + spec * (metal ? cb + 0.3 : 1) + sky * (cb * 0.6 + 0.4) + rim + eb * 0.8
  }
  /** Del píxel en curso, de qué objeto y ranura es lo que hay en T. */
  let held = -1, lastSlot = -1
  /** Pinta un punto: lo que tiene su objeto ahí, con su luz. La normal, en los ejes del objeto. */
  const paint = (i: number, x: number, y: number, w: number, a: number, b: number, lx: number, ly: number, lz: number): void => {
    const it = coats[w - 1]!, raw = whichTri[i], back = raw >= BACK, t = back ? raw - BACK : raw, slot = it.triMaterial[t], marked = it.marked !== null && it.marked[it.triFace[t]], M = it.normal
    let nx = M[0] * lx + M[4] * ly + M[8] * lz, ny = M[1] * lx + M[5] * ly + M[9] * lz, nz = M[2] * lx + M[6] * ly + M[10] * lz
    let l = (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1) * (back ? -1 : 1)
    const tint = back && it.tint
    if (it.cuts && !marked) {
      if (held !== w || lastSlot !== slot) {
        held = w
        lastSlot = slot
        const wide = v.metersPerPixel ?? v.tan / depth[i]
        if (it.soft![slot]) {
          const q = x >> 1, at = q * T.length, mine = ((y >> 1) * 1048576 + w) * 64 + slot
          if (blockOf[q] === mine) for (let c = 0; c < T.length; c++) T[c] = blockTex[at + c]
          else {
            texel(it, t, a, b, wide * 2)
            blockOf[q] = mine
            for (let c = 0; c < T.length; c++) blockTex[at + c] = T[c]
          }
        } else texel(it, t, a, b, wide)
      }
      // La normal, la de este punto; el relieve, el del píxel
      l = Math.abs(l)
      nx = nx / l - T[6]
      ny = ny / l - T[7]
      nz = nz / l - T[8]
      l = (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1) * (back ? -1 : 1)
      shade(i, T[0], T[1], T[2], T[9], T[10], T[3], T[4], T[5], nx / l, ny / l, nz / l, tint)
      return
    }
    if (mode === "normals") {
      color[i * 3] = (nx / l) * 0.5 + 0.5
      color[i * 3 + 1] = (ny / l) * 0.5 + 0.5
      color[i * 3 + 2] = (nz / l) * 0.5 + 0.5
      return
    }
    let base = GREY, metal = 0, rough = 0.7, glow: Vec3 | null = null
    if (mode === "shaded") {
      const m = it.mats[slot] ?? it.mats[0]
      base = m.c
      metal = m.metal
      rough = m.rough
      glow = m.emissive
    } else if (!plain) {
      if (it.own) base = it.own
      else {
        const { of, colors, numbers } = it.regions!, r = of[it.triFace[t]]
        base = colors[r]
        seen[numbers[r]] = 1
      }
    }
    if (marked) base = HIGHLIGHT
    shade(i, base[0], base[1], base[2], metal, rough, glow ? glow[0] : 0, glow ? glow[1] : 0, glow ? glow[2] : 0, nx / l, ny / l, nz / l, tint)
  }
  /** Del último píxel que era todo de lo mismo: en qué parte del triángulo cae su centro y su normal. */
  const mid = new Float64Array(5)
  /** ¿Son los cuatro puntos de un píxel la misma cara, o caras del mismo material que miran casi igual? */
  const together = (at: number, it: Coat): boolean => {
    const { N, corner: C } = it, t = whichTri[at] & 0x7fffffff, below = at + W
    if (whichTri[at] === whichTri[at + 1] && whichTri[at] === whichTri[below] && whichTri[at] === whichTri[below + 1]) {
      const a = (bary[at * 2] + bary[at * 2 + 2] + bary[below * 2] + bary[below * 2 + 2]) / 4, b = (bary[at * 2 + 1] + bary[at * 2 + 3] + bary[below * 2 + 1] + bary[below * 2 + 3]) / 4, c = 1 - a - b
      const p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3
      mid[0] = a
      mid[1] = b
      for (let k = 0; k < 3; k++) mid[2 + k] = a * N[p + k] + b * N[q + k] + c * N[r + k]
      return true
    }
    if (it.marked || mode === "regions") return false
    const slot = it.triMaterial[t], side = whichTri[at] >= BACK
    let nx = 0, ny = 0, nz = 0
    for (let k = 0; k < 4; k++) {
      const i = at + (k >> 1) * W + (k & 1), t = whichTri[i] & 0x7fffffff, p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3, a = bary[i * 2], b = bary[i * 2 + 1], c = 1 - a - b
      if (it.triMaterial[t] !== slot || whichTri[i] >= BACK !== side) return false
      nx += a * N[p] + b * N[q] + c * N[r]
      ny += a * N[p + 1] + b * N[q + 1] + c * N[r + 1]
      nz += a * N[p + 2] + b * N[q + 2] + c * N[r + 2]
    }
    // Cuatro direcciones que se separan más de unos diez grados suman menos de esto
    if (nx * nx + ny * ny + nz * nz < 15.5) return false
    mid[0] = bary[at * 2]
    mid[1] = bary[at * 2 + 1]
    mid[2] = nx
    mid[3] = ny
    mid[4] = nz
    return true
  }
  for (let k = first; k < last; k++) {
    const row = fromMiddle(k, rows) * 2, H = SH * 2
    blockOf.fill(-1)
    for (let y = row * 2, i = y * W * 3; y < Math.min(H, row * 2 + 4); y++) {
      // Fondo con un degradado muy leve: ayuda a separar la silueta
      const g = (1 - (y / H) * 0.3) / 255, r0 = v.back[0] * g, g0 = v.back[1] * g, b0 = v.back[2] * g
      for (const end = i + W * 3; i < end; i += 3) {
        color[i] = r0
        color[i + 1] = g0
        color[i + 2] = b0
      }
    }
    for (let y = row; y < Math.min(SH, row + 2); y++)
      for (let x = 0, at = y * 2 * W; x < SW; x++, at += 2) {
        const w = who[at], below = at + W, same = w === who[at + 1] && w === who[below] && w === who[below + 1]
        if (same && !w) continue
        held = -1
        if (same && together(at, coats[w - 1]!)) {
          samples[w] += 4
          paint(at, x, y, w, mid[0], mid[1], mid[2], mid[3], mid[4])
          for (let c = at * 3, d = below * 3, k = 0; k < 3; k++, c++, d++) color[c + 3] = color[d] = color[d + 3] = color[c]
          continue
        }
        for (let k = 0; k < 4; k++) {
          const i = at + (k >> 1) * W + (k & 1), w = who[i]
          if (!w) continue
          samples[w]++
          const { N, corner: C } = coats[w - 1]!, o = (whichTri[i] & 0x7fffffff) * 3, p = C[o] * 3, q = C[o + 1] * 3, r = C[o + 2] * 3, a = bary[i * 2], b = bary[i * 2 + 1], c = 1 - a - b
          paint(i, x, y, w, a, b, a * N[p] + b * N[q] + c * N[r], a * N[p + 1] + b * N[q + 1] + c * N[r + 1], a * N[p + 2] + b * N[q + 2] + c * N[r + 2])
        }
      }
  }
  for (let w = 1; w < samples.length; w++) if (samples[w]) Atomics.add(v.samples, w, samples[w])
}
/** El puesto `k` de `n` empezando por el del medio, que es donde suele haber algo: los primeros dicen cuánto va a costar el resto. */
export const fromMiddle = (k: number, n: number): number => (n >> 1) + (k & 1 ? -((k + 1) >> 1) : k >> 1)

/** La imagen final, con sus dos por dos puntos por píxel ya juntos: tres bytes de cada uno. */
export type Shrinking = { SW: number; SH: number; color: Float32Array; px: Uint8Array }
export function shrinkRows({ SW, color, px }: Shrinking, first: number, last: number): void {
  const row = SW * 6, to = new Uint8ClampedArray(px.buffer, px.byteOffset, px.length)
  for (let y = first, o = first * SW * 3; y < last; y++)
    for (let i = y * 2 * row, j = i + row, end = j; i < end; i += 6, j += 6, o += 3) {
      to[o] = (color[i] + color[i + 3] + color[j] + color[j + 3]) * 63.75
      to[o + 1] = (color[i + 1] + color[i + 4] + color[j + 1] + color[j + 4]) * 63.75
      to[o + 2] = (color[i + 2] + color[i + 5] + color[j + 2] + color[j + 5]) * 63.75
    }
}
