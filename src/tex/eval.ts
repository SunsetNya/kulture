// El evaluador de materiales por capas en JavaScript. `compileTexture(prep)` convierte la receta de cada ranura de un
// objeto (ya resuelta a números por ir.ts) en un árbol de funciones creado una sola vez; evaluar un punto no reserva
// memoria. Se ejecuta igual en los hilos del motor (look, consultas, horneado) y en los hilos del render por CPU.
// Su gemelo de la GPU es src/gpu/wgsl/texture.wgsl: los dos parten de la misma forma intermedia.
// Las coordenadas que recibe van en ESPACIO DE PATRÓN (metros reales del objeto); ver TexEval en types.ts.

import { done, spends } from "./reckon.ts"
import { noise3, cells, hashU32, roundDots } from "./noise.ts"
import { edgesAt } from "./edgefield.ts"
import { type FieldNode, type LayerIR, type PiecesIR, type SlotIR, BREAKUP, equalize, lowerTexture, pieceAt, ringProfile, ringTone, ringYears, slubAt, smoothstep as smooth, tileAt, warpedFbm, weaveAt } from "./ir.ts"
import { type PhotoIR, HAS, PH, WANT, channelOf, samplePhoto, wantOf } from "./photo.ts"
import { EXTRA_AT, SURF, SURF_SIZE, type TexPrep, type TexEval } from "./types.ts"

export { faceMaskNodes, maxEdgeWidth } from "./ir.ts"

/**
 * Un campo compilado. (px, py, pz) es el punto en el marco del DIBUJO: el del objeto o, si el material va cortado en
 * piezas, el de la pieza (con la veta en z). Los campos que salen de la geometría (cantos, juntas, rampas…) leen el
 * punto del objeto, que está en G.
 */
type Field = (px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number, lod: number) => number

const tmp3 = new Float64Array(3)
/** El punto que se evalúa, en el espacio del objeto, y en el marco del dibujo. */
const G = new Float64Array(3), Q = new Float64Array(3)
/** Marco de la pieza en curso (ver pieceAt). */
const FR = new Float64Array(13)
/** ¿El material en curso va cortado en piezas? */
let cut = false
/**
 * Ancho de un píxel sobre la superficie, en metros, y cuántos rasgos de la última hoja evaluada caben en él: de 0.5 a
 * 1.5 el dibujo se va fundiendo en su media (nodo `fade`); por encima ya no se calcula.
 */
let foot = 0, FK = 0
/** Lo que mide un píxel para una raya: la vista rápida toma una sola muestra de cada uno y necesita que sea algo más. */
let line = 0
export const setFootprint = (metres: number, lines = metres): void => {
  foot = metres
  line = lines
}
/**
 * Lo ancha que se ve una raya (una junta) de ancho `w`. Más fina que el píxel, se vería a puntos: se ensancha hasta él, y quien la usa la
 * aclara en la misma proporción. `most`: lo que hay de una a la siguiente.
 */
const lineWidth = (w: number, most: number): number => Math.min(Math.max(line, w), Math.max(w, most))

/** De un campo resuelto a una función. */
function build(n: FieldNode): Field {
  switch (n.op) {
    case "const": {
      const v = n.v
      return () => v
    }
    case "noise": {
      const { ix, iy, iz, dir: [dx, dy, dz], lean, freq, oct, gain, lac, warp, seed, kind, table, low, tableLow } = n
      return (px, py, pz, _nx, _ny, _nz, _tri, lod) => {
        FK = foot * freq
        if (FK >= 1.5) return 0.5
        const by = lean * (dx * px + dy * py + dz * pz), x = px * ix - dx * by, y = py * iy - dy * by, z = pz * iz - dz * by
        return lod ? equalize(tableLow, warpedFbm(x, y, z, low, gain, lac, warp, seed, kind, FK)) : equalize(table, warpedFbm(x, y, z, oct, gain, lac, warp, seed, kind, FK))
      }
    }
    case "cellsRandom": {
      const { inv, jitter, seed } = n
      return (px, py, pz) => {
        FK = foot * inv
        if (FK >= 1.5) return 0.5
        cells(px * inv, py * inv, pz * inv, jitter, seed, tmp3)
        return tmp3[2]
      }
    }
    case "cellsBorder": {
      const { inv, jitter, seed, border } = n
      return (px, py, pz) => {
        cells(px * inv, py * inv, pz * inv, jitter, seed, tmp3)
        return 1 - smooth(0.5 * border, 1.5 * border, tmp3[1] - tmp3[0])
      }
    }
    case "cellsDots": {
      const { inv, jitter, seed, r, vary, soft } = n
      return (px, py, pz, nx, ny, nz) => roundDots(px * inv, py * inv, pz * inv, nx, ny, nz, jitter, r, vary, soft, seed)
    }
    case "cellsFill": {
      const { inv, jitter, seed, table } = n
      return (px, py, pz) => {
        FK = foot * inv
        if (FK >= 1.5) return 0.5
        cells(px * inv, py * inv, pz * inv, jitter, seed, tmp3)
        return equalize(table, tmp3[1] - tmp3[0])
      }
    }
    case "stripes": {
      const { ax, ay, az, duty, soft } = n
      return (px, py, pz) => {
        const c = px * ax + py * ay + pz * az
        let x = c - Math.floor(c) - duty / 2
        x -= Math.round(x)
        return 1 - smooth(duty / 2 - soft / 2, duty / 2 + soft / 2, x < 0 ? -x : x)
      }
    }
    case "rings": {
      const { k, c1, c2, inv, wi, wz, wobble, seed, wood } = n
      const wx = k === 0 ? wz : wi, wy = k === 1 ? wz : wi, w3 = k === 2 ? wz : wi
      const i1 = (k + 1) % 3, i2 = (k + 2) % 3
      return (px, py, pz, nx, ny, nz) => {
        const a = (i1 === 0 ? px : i1 === 1 ? py : pz) - c1, b = (i2 === 0 ? px : i2 === 1 ? py : pz) - c2
        const d = Math.sqrt(a * a + b * b)
        // Lo juntos que se ven los anillos depende de cómo los corta la cara: de plano, se abren
        const o1 = cut ? FR[i1] : i1, o2 = cut ? FR[i2] : i2
        const out = (a * (o1 === 0 ? nx : o1 === 1 ? ny : nz) + b * (o2 === 0 ? nx : o2 === 1 ? ny : nz)) / (d + 1e-9)
        FK = foot * inv * Math.sqrt(1 - Math.min(1, out * out))
        if (FK >= 1.5) return 0.5
        let r = d * inv
        if (wobble > 0) r += wobble * 2.2 * noise3(px * wx, py * wy, pz * w3, seed + 5)
        if (wood) r = ringYears(r, seed)
        const year = Math.floor(r)
        return wood ? ringProfile(r - year, true) * ringTone(year, seed) : ringProfile(r - year, false)
      }
    }
    case "checker": {
      const inv = n.inv
      return (px, py, pz) => (Math.floor(px * inv) + Math.floor(py * inv) + Math.floor(pz * inv)) & 1
    }
    case "dots": {
      const { inv, r } = n
      return (px, py, pz) => {
        const x = px * inv, y = py * inv, z = pz * inv
        const dx = x - Math.floor(x) - 0.5, dy = y - Math.floor(y) - 0.5, dz = z - Math.floor(z) - 0.5
        return 1 - smooth(r * 0.9, r * 1.1, Math.sqrt(dx * dx + dy * dy + dz * dz))
      }
    }
    case "bricks": {
      const { L, W, H, off, mw } = n
      const mortar = (d: number, facing: number, size: number): number => {
        const seen = facing * facing > 0.5 ? mw : lineWidth(2 * mw, size) / 2
        return (mw / seen) * (1 - smooth(seen * 0.8, seen * 1.2, d))
      }
      return (px, py, pz, nx, ny, nz) => {
        const w = pz / H, row = Math.floor(w)
        const shift = row & 1 ? off : 0
        const u = px / L + shift, v = py / W + shift
        const fu = u - Math.floor(u), fv = v - Math.floor(v), fw = w - row
        const du = (fu < 0.5 ? fu : 1 - fu) * L, dv = (fv < 0.5 ? fv : 1 - fv) * W, dw = (fw < 0.5 ? fw : 1 - fw) * H
        if (!(mw > 0)) return 1
        // La junta que queda detrás de la cara, paralela a ella, no se ensancha: no se vería aunque el píxel fuera enorme
        return 1 - Math.max(mortar(du, nx, L), mortar(dv, ny, W), mortar(dw, nz, H))
      }
    }
    case "bricksRandom": {
      const { L, W, H, off, seed } = n
      const freq = 1 / Math.min(L, W, H)
      return (px, py, pz) => {
        FK = foot * freq
        const row = Math.floor(pz / H), shift = row & 1 ? off : 0
        return (hashU32(Math.floor(px / L + shift), Math.floor(py / W + shift), (row * 31 + seed) | 0) >>> 8) / 16777216
      }
    }
    case "weave": {
      const { inv, mode, table } = n
      return (_px, _py, _pz, nx, ny, nz) => {
        const ax = nx < 0 ? -nx : nx, ay = ny < 0 ? -ny : ny, az = nz < 0 ? -nz : nz
        const top = az >= ax && az >= ay, side = !top && ax >= ay
        if (table) {
          FK = foot * inv
          return FK >= 1.5 ? 0.5 : equalize(table, slubAt((side ? G[1] : G[0]) * inv, (top ? G[1] : G[2]) * inv, top ? 0.5 : side ? 10.5 : 20.5))
        }
        // Un hilo tiene canto: se pierde antes que una nube del mismo tamaño
        FK = foot * inv * 1.5
        return weaveAt((side ? G[1] : G[0]) * inv, (top ? G[1] : G[2]) * inv, mode)
      }
    }
    case "joint": {
      const P = n.p, { gap } = P, thin = Math.min(P.W, P.L)
      return (_px, _py, _pz, nx, ny, nz) => {
        const seen = lineWidth(gap, thin)
        return (gap / seen) * (1 - smooth(seen * 0.3, seen * 0.6, tileAt(P, G[0], G[1], G[2], nx, ny, nz).edge))
      }
    }
    case "gradient": {
      const { k, from, inv } = n
      return () => {
        const t = (G[k] - from) * inv
        return t <= 0 ? 0 : t >= 1 ? 1 : t
      }
    }
    case "spot": {
      const { P, r0, r1, k } = n, last = Math.max(1, P.length / 3 - 1) * 3, one = P.length === 3
      return () => {
        const x = k === 0 ? Math.abs(G[0]) : G[0], y = k === 1 ? Math.abs(G[1]) : G[1], z = k === 2 ? Math.abs(G[2]) : G[2]
        let best = Infinity
        for (let i = 0; i < last; i += 3) {
          const j = one ? 0 : i + 3, ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2], wx = x - P[i], wy = y - P[i + 1], wz = z - P[i + 2], l = ux * ux + uy * uy + uz * uz
          const t = l > 0 ? Math.max(0, Math.min(1, (wx * ux + wy * uy + wz * uz) / l)) : 0, dx = wx - ux * t, dy = wy - uy * t, dz = wz - uz * t
          best = Math.min(best, dx * dx + dy * dy + dz * dz)
        }
        return 1 - smooth(r0, r1, Math.sqrt(best))
      }
    }
    case "edges": {
      const { field, w, ch, k, t } = n, tx = t[0], ty = t[1], tz = t[2]
      return (_px, _py, _pz, _nx, _ny, _nz, _tri, lod) => {
        if (lod) return 0
        return edgesAt(field, (G[0] - tx) * k, (G[1] - ty) * k, (G[2] - tz) * k, w, ch)
      }
    }
    case "facing": {
      const { dx, dy, dz, lo, hi } = n
      return (_px, _py, _pz, nx, ny, nz) => smooth(lo, hi, nx * dx + ny * dy + nz * dz)
    }
    case "faces": {
      const mask = n.mask
      return (_px, _py, _pz, _nx, _ny, _nz, tri) => (mask[tri] | 0) / 255
    }
    case "mark": {
      const { at, P, corner, m } = n, q = new Float64Array(9)
      return (_px, _py, _pz, _nx, _ny, _nz, tri) => {
        for (let c = 0; c < 3; c++) {
          const s = corner[tri * 3 + c] * 3
          for (let k = 0; k < 3; k++) q[c * 3 + k] = m[k] * P[s] + m[k + 4] * P[s + 1] + m[k + 8] * P[s + 2] + m[k + 12]
        }
        // Lo que pesa cada esquina en el punto en curso
        const ax = q[3] - q[0], ay = q[4] - q[1], az = q[5] - q[2], bx = q[6] - q[0], by = q[7] - q[1], bz = q[8] - q[2], dx = G[0] - q[0], dy = G[1] - q[1], dz = G[2] - q[2]
        const aa = ax * ax + ay * ay + az * az, ab = ax * bx + ay * by + az * bz, bb = bx * bx + by * by + bz * bz, da = dx * ax + dy * ay + dz * az, db = dx * bx + dy * by + dz * bz, det = aa * bb - ab * ab
        const u = det > 0 ? Math.max(0, Math.min(1, (bb * da - ab * db) / det)) : 0, v = det > 0 ? Math.max(0, Math.min(1 - u, (aa * db - ab * da) / det)) : 0, w = at[tri]
        return ((w & 1023) * (1 - u - v) + ((w >>> 10) & 1023) * u + ((w >>> 20) & 1023) * v) / 1023
      }
    }
    case "image": {
      const { p, ch, table } = n, want = wantOf(ch)
      return (_px, _py, _pz, nx, ny, nz, tri) => {
        const c = photoHere(p, nx, ny, nz, tri, want), v = channelOf(ch)
        return c * (table ? equalize(table, v) : v)
      }
    }
    case "and": {
      const list = n.items.map(build)
      return (px, py, pz, nx, ny, nz, tri, lod) => {
        let v = 1
        for (let i = 0; i < list.length && v > 0; i++) v *= list[i](px, py, pz, nx, ny, nz, tri, lod)
        return v
      }
    }
    case "or": {
      const list = n.items.map(build)
      return (px, py, pz, nx, ny, nz, tri, lod) => {
        let v = 1
        for (let i = 0; i < list.length; i++) v *= 1 - list[i](px, py, pz, nx, ny, nz, tri, lod)
        return 1 - v
      }
    }
    case "not": {
      const a = build(n.a)
      return (px, py, pz, nx, ny, nz, tri, lod) => 1 - a(px, py, pz, nx, ny, nz, tri, lod)
    }
    case "breakup": {
      const a = build(n.a), { inv, amount, table } = n
      return (px, py, pz, nx, ny, nz, tri, lod) => {
        const v = a(px, py, pz, nx, ny, nz, tri, lod)
        if (lod || v <= 0) return v
        const r = equalize(table, warpedFbm(px * inv, py * inv, pz * inv, BREAKUP.octaves, BREAKUP.gain, BREAKUP.lacunarity, 0, BREAKUP.seed, 0, foot * inv))
        return smooth(-0.05, 0.05, v - 0.5 - amount * (r - 0.5))
      }
    }
    case "smooth": {
      const a = build(n.a), { lo, hi } = n
      return (px, py, pz, nx, ny, nz, tri, lod) => smooth(lo, hi, a(px, py, pz, nx, ny, nz, tri, lod))
    }
    case "power": {
      const a = build(n.a), e = n.e
      return (px, py, pz, nx, ny, nz, tri, lod) => Math.pow(a(px, py, pz, nx, ny, nz, tri, lod), e)
    }
    case "reckon": {
      const fields = n.fields.map(build), stack = new Float64Array(16), slots = new Float64Array(Math.max(1, n.slots)), code = n.steps
      return (px, py, pz, nx, ny, nz, tri, lod) => {
        let sp = 0
        for (let i = 0; i < code.length; i++) {
          const s = code[i]
          if ("deed" in s) { const k = spends(s.deed); sp -= k; stack[sp] = done(s.deed, stack[sp], stack[sp + 1], stack[sp + 2]); sp++ }
          else if ("put" in s) stack[sp++] = s.put
          else if ("at" in s) stack[sp++] = s.at === 0 ? px : s.at === 1 ? py : s.at === 2 ? pz : s.at === 3 ? nx : s.at === 4 ? ny : nz
          else if ("field" in s) stack[sp++] = fields[s.field](px, py, pz, nx, ny, nz, tri, lod)
          else if ("keep" in s) slots[s.keep] = stack[sp - 1]
          else if ("stash" in s) slots[s.stash] = stack[--sp]
          else stack[sp++] = slots[s.take]
        }
        const v = stack[0]
        return v > 0 ? (v < 1 ? v : 1) : 0
      }
    }
    case "fade": {
      const a = build(n.a), mean = n.mean
      return (px, py, pz, nx, ny, nz, tri, lod) => {
        const v = a(px, py, pz, nx, ny, nz, tri, lod)
        return FK <= 0.5 ? v : FK >= 1.5 ? mean : v + (mean - v) * (FK - 0.5)
      }
    }
  }
}

/** Pone el punto y busca su pieza. */
function enter(P: PiecesIR | null, px: number, py: number, pz: number, nx: number, ny: number, nz: number, tri: number): void {
  G[0] = px
  G[1] = py
  G[2] = pz
  cut = P !== null
  if (P) pieceAt(P, px, py, pz, nx, ny, nz, tri, FR)
  place(P)
}
/** Del punto del objeto (G) al del dibujo (Q), en la pieza ya elegida. */
function place(P: PiecesIR | null): void {
  if (P) {
    const z = G[FR[2]] + FR[5]
    Q[0] = G[FR[0]] + FR[3] + FR[9] * z
    Q[1] = G[FR[1]] + FR[4] + FR[10] * z
    Q[2] = z + FR[11]
  } else Q.set(G)
}

/**
 * Una foto en el punto en curso (deja sus valores en PH). La que cubre el objeto va en el marco del dibujo, así que cada
 * tabla sale de otro trozo; la pegada en un sitio y la que sigue UV, en el del objeto.
 */
function photoHere(p: PhotoIR, nx: number, ny: number, nz: number, tri: number, want: number): number {
  if (p.proj > 3) return samplePhoto(p, G[0], G[1], G[2], nx, ny, nz, tri, foot, want)
  if (!cut) return samplePhoto(p, Q[0], Q[1], Q[2], nx, ny, nz, tri, foot, want)
  const a = FR[0], b = FR[1], c = FR[2]
  const u = a === 0 ? nx : a === 1 ? ny : nz, v = b === 0 ? nx : b === 1 ? ny : nz, w = c === 0 ? nx : c === 1 ? ny : nz
  return samplePhoto(p, Q[0], Q[1], Q[2], u, v, w, tri, foot, want)
}

/** Antes de qué capa se tiñe una ranura con paleta: de la junta o de lo que la cubra (un charco) y, si no hay, al final. −1 = no hay paleta. */
export const dyeAt = (s: SlotIR): number => {
  if (!s.pieces?.dyes) return -1
  const over = s.layers.findIndex((l) => l.mask?.op === "joint" || l.fill > 0)
  return over < 0 ? s.layers.length : over
}

/** ¿Tiene esa capa una foto con relieve? */
const embossed = (l: { photo: PhotoIR | null }): boolean => !!l.photo && !!(l.photo.data.has & HAS.SLOPE) && !!l.photo.ku
/** Qué relieve tiene una ranura: 1 de capas, 2 de fotos, 4 losas inclinadas, 8 y alguna capa que lo llena. */
export const reliefOf = (s: SlotIR): number => {
  const kind = (s.layers.some((l) => l.height !== 0) ? 1 : 0) | (s.layers.some(embossed) ? 2 : 0) | ((s.pieces?.tilt ?? 0) > 0 ? 4 : 0)
  return kind && s.layers.some((l) => l.fill > 0) ? kind | 8 : kind
}

/** Compila los materiales de un objeto. Ver TexEval (src/tex/types.ts). */
export function compileTexture(prep: TexPrep): TexEval {
  type CL = Omit<LayerIR, "mask" | "color" | "emission"> & { mask: Field | null; color: boolean; r: number; g: number; b: number; em: boolean; er: number; eg: number; eb: number }
  type CS = { base: Float64Array; layers: CL[]; relief: CL[]; slopes: CL[]; pieces: PiecesIR | null; cut: SlotIR["cut"]; /** Con paleta, antes de qué capa se tiñe: la junta, que va encima, no cambia de color. */ dye: number }
  const slots = lowerTexture(prep).map((s): CS => {
    const layers = s.layers.map((l): CL => ({
      mask: l.mask ? build(l.mask) : null, amount: l.amount, blend: l.blend, metallic: l.metallic, roughness: l.roughness, opacity: l.opacity, transmission: l.transmission, height: l.height, fill: l.fill, extra: l.extra, ramp: l.ramp, embers: l.embers, photo: l.photo,
      color: !!l.color, r: l.color?.[0] ?? 0, g: l.color?.[1] ?? 0, b: l.color?.[2] ?? 0,
      em: !!l.emission, er: l.emission?.[0] ?? 0, eg: l.emission?.[1] ?? 0, eb: l.emission?.[2] ?? 0,
    }))
    // Las que llenan solo cuentan donde hay algo que llenar
    const kind = reliefOf(s)
    return { base: s.base, layers, relief: kind & 1 ? layers.filter((l) => l.height !== 0 || l.fill > 0) : [], slopes: kind & 6 ? layers.filter((l) => embossed(l) || l.fill > 0) : [], pieces: s.pieces, cut: s.cut, dye: dyeAt(s) }
  })
  const none: CS = slots[0] ?? { base: new Float64Array(SURF_SIZE), layers: [], relief: [], slopes: [], pieces: null, cut: null, dye: -1 }
  const slotOf = (i: number): CS => slots[i] ?? none

  /** Valor de la máscara de una capa en el punto en curso. */
  const maskOf = (l: CL, nx: number, ny: number, nz: number, tri: number, lod: number): number => (l.mask ? l.mask(Q[0], Q[1], Q[2], nx, ny, nz, tri, lod) : 1)
  const clamp01 = (a: number): number => (a <= 0 ? 0 : a >= 1 ? 1 : a)
  const mixv = (v: number, s: number, a: number, blend: number): number => (blend === 0 ? v + (s - v) * a : blend === 1 ? v * (1 + (s - 1) * a) : v + s * a)

  /** Altura del relieve en el punto en curso (con G puesto y la pieza elegida). */
  const heightHere = (s: CS, nx: number, ny: number, nz: number, tri: number): number => {
    place(s.pieces)
    const rl = s.relief
    let h = 0
    for (let i = 0; i < rl.length; i++) {
      const l = rl[i], a = clamp01(l.amount * maskOf(l, nx, ny, nz, tri, 0))
      h = h * (1 - a * l.fill) + a * l.height
    }
    return h
  }

  /** Cuánto de una capa con foto se ve en el punto en curso: su máscara, dónde está pegada y lo que deja ver. */
  const photoAmount = (l: CL, p: PhotoIR, a: number, cover: number): number => a * cover * (p.data.has & HAS.ALPHA && !p.cut ? PH[3] : 1)

  return {
    flat: (slot) => slotOf(slot).layers.length === 0 && !slotOf(slot).pieces,
    hasHeight: (slot) => slotOf(slot).relief.length > 0 || slotOf(slot).slopes.length > 0 || (slotOf(slot).pieces?.tilt ?? 0) > 0,
    hasSlope: (slot) => slotOf(slot).slopes.length > 0 || slotOf(slot).pieces !== null,
    surface(slot, px, py, pz, nx, ny, nz, tri, lod, out) {
      const s = slotOf(slot)
      const b = s.base
      for (let i = 11; i < SURF_SIZE; i++) out[i] = b[i]
      let r = b[0], g = b[1], bl = b[2], me = b[3], ro = b[4], er = b[5], eg = b[6], eb = b[7], op = b[8], tr = b[9], h = 0
      const L = s.layers
      if (L.length || s.pieces) enter(s.pieces, px, py, pz, nx, ny, nz, tri)
      for (let i = 0; i <= L.length; i++) {
        if (i === s.dye) {
          const D = s.pieces!.dyes!, k = FR[12] * 3
          r *= D[k]
          g *= D[k + 1]
          bl *= D[k + 2]
        }
        if (i === L.length) break
        const l = L[i]
        const m = maskOf(l, nx, ny, nz, tri, lod)
        let a = clamp01(l.amount * m)
        const bm = l.blend
        const p = l.photo
        if (p && a > 0) {
          const cover = photoHere(p, nx, ny, nz, tri, WANT.COLOR | WANT.DATA), has = p.data.has
          a = photoAmount(l, p, a, cover)
          if (a > 0) {
            if (has & HAS.COLOR) {
              r = mixv(r, PH[0] * p.gain[0], a, bm)
              g = mixv(g, PH[1] * p.gain[1], a, bm)
              bl = mixv(bl, PH[2] * p.gain[2], a, bm)
            }
            if (has & HAS.ROUGH) ro = mixv(ro, clamp01(PH[4] + p.rough), a, 0)
            if (has & HAS.METAL) me = mixv(me, PH[5], a, 0)
            if (p.cut) op = mixv(op, PH[3], a, 0)
            if (p.glow) {
              er = mixv(er, PH[0] * p.gain[0] * p.glow, a, 0)
              eg = mixv(eg, PH[1] * p.gain[1] * p.glow, a, 0)
              eb = mixv(eb, PH[2] * p.gain[2] * p.glow, a, 0)
            }
          }
        }
        const rp = l.ramp
        if (rp) {
          // Rampa: la máscara dice qué color toca; cuánto se nota lo dice `amount`
          const n = rp.length / 3 - 1, t = clamp01(m) * n, k = t >= n ? n - 1 : Math.floor(t), f = t - k, o = k * 3
          r = mixv(r, rp[o] + (rp[o + 3] - rp[o]) * f, l.amount, bm)
          g = mixv(g, rp[o + 1] + (rp[o + 4] - rp[o + 1]) * f, l.amount, bm)
          bl = mixv(bl, rp[o + 2] + (rp[o + 5] - rp[o + 2]) * f, l.amount, bm)
        }
        const em = l.embers
        if (em) {
          const n = em.length / 3 - 1, t = clamp01(m) * n, k = t >= n ? n - 1 : Math.floor(t), f = t - k, o = k * 3
          er = mixv(er, em[o] + (em[o + 3] - em[o]) * f, l.amount, bm)
          eg = mixv(eg, em[o + 1] + (em[o + 4] - em[o + 1]) * f, l.amount, bm)
          eb = mixv(eb, em[o + 2] + (em[o + 5] - em[o + 2]) * f, l.amount, bm)
        }
        if (a <= 0) continue
        if (l.color) {
          r = mixv(r, l.r, a, bm)
          g = mixv(g, l.g, a, bm)
          bl = mixv(bl, l.b, a, bm)
        }
        if (l.metallic === l.metallic) me = mixv(me, l.metallic, a, bm)
        if (l.roughness === l.roughness) ro = mixv(ro, l.roughness, a, bm)
        if (l.opacity === l.opacity) op = mixv(op, l.opacity, a, bm)
        if (l.transmission === l.transmission) tr = mixv(tr, l.transmission, a, bm)
        if (l.em) {
          er = mixv(er, l.er, a, bm)
          eg = mixv(eg, l.eg, a, bm)
          eb = mixv(eb, l.eb, a, bm)
        }
        h = h * (1 - a * l.fill) + a * l.height
        const x = l.extra
        if (x)
          for (let k = 0; k < x.length; k++) if (x[k] === x[k]) out[EXTRA_AT[k]] = clamp01(mixv(out[EXTRA_AT[k]], x[k], a, bm))
      }
      if (s.pieces) {
        r *= FR[6]
        g *= FR[6]
        bl *= FR[6]
        if (s.pieces.grain) out[SURF.GRAIN] = FR[2]
      }
      out[0] = r < 0 ? 0 : r
      out[1] = g < 0 ? 0 : g
      out[2] = bl < 0 ? 0 : bl
      out[3] = clamp01(me)
      out[4] = clamp01(ro)
      out[5] = er < 0 ? 0 : er
      out[6] = eg < 0 ? 0 : eg
      out[7] = eb < 0 ? 0 : eb
      out[8] = clamp01(op)
      out[9] = clamp01(tr)
      out[10] = b[10]
      out[11] = h
    },
    height(slot, px, py, pz, nx, ny, nz, tri) {
      const s = slotOf(slot)
      enter(s.pieces, px, py, pz, nx, ny, nz, tri)
      return heightHere(s, nx, ny, nz, tri)
    },
    heightGradient(slot, px, py, pz, nx, ny, nz, tri, eps, out, quick = false) {
      const s = slotOf(slot), k = 1 / (2 * eps)
      // La pieza se elige una vez: los pasos a los lados no saltan a la vecina
      enter(s.pieces, px, py, pz, nx, ny, nz, tri)
      // El relieve de las fotos se lee directamente; donde una tapa a otra, el suyo la sustituye
      let gx = 0, gy = 0, gz = 0, bare = 1
      for (let i = 0; i < s.slopes.length; i++) {
        const l = s.slopes[i], m = clamp01(l.amount * maskOf(l, nx, ny, nz, tri, 0))
        if (m <= 0) continue
        if (l.fill > 0) {
          const left = 1 - m * l.fill
          gx *= left
          gy *= left
          gz *= left
          bare *= left
        }
        if (!embossed(l)) continue
        const p = l.photo!
        const a = photoAmount(l, p, m, photoHere(p, nx, ny, nz, tri, WANT.SLOPE | WANT.COLOR))
        if (a <= 0) continue
        let x = PH[7], y = PH[8], z = PH[9]
        if (s.pieces && p.proj <= 3) {
          Q[FR[0]] = x
          Q[FR[1]] = y
          Q[FR[2]] = z
          x = Q[0]
          y = Q[1]
          z = Q[2]
          place(s.pieces)
        }
        gx += (x - gx) * a
        gy += (y - gy) * a
        gz += (z - gz) * a
      }
      if (!s.relief.length) out[0] = out[1] = out[2] = 0
      else if (quick) {
        // Para una vista rápida: la altura de aquí y la de dos pasos a lo largo de la cara. Tres cuentas en vez de seis
        const X = G[0], Y = G[1], Z = G[2], flat = Math.abs(nz) < 0.9, l = 1 / Math.sqrt(flat ? nx * nx + ny * ny : ny * ny + nz * nz)
        const tx = flat ? -ny * l : 0, ty = flat ? nx * l : -nz * l, tz = flat ? 0 : ny * l, ux = ny * tz - nz * ty, uy = nz * tx - nx * tz, uz = nx * ty - ny * tx
        const h = heightHere(s, nx, ny, nz, tri)
        G[0] = X + eps * tx
        G[1] = Y + eps * ty
        G[2] = Z + eps * tz
        const a = (heightHere(s, nx, ny, nz, tri) - h) / eps
        G[0] = X + eps * ux
        G[1] = Y + eps * uy
        G[2] = Z + eps * uz
        const b = (heightHere(s, nx, ny, nz, tri) - h) / eps
        G[0] = X
        G[1] = Y
        G[2] = Z
        out[0] = a * tx + b * ux
        out[1] = a * ty + b * uy
        out[2] = a * tz + b * uz
      } else for (let c = 0; c < 3; c++) {
        const at = G[c]
        G[c] = at + eps
        const a = heightHere(s, nx, ny, nz, tri)
        G[c] = at - eps
        out[c] = (a - heightHere(s, nx, ny, nz, tri)) * k
        G[c] = at
      }
      out[0] += gx
      out[1] += gy
      out[2] += gz
      if (s.pieces) {
        out[FR[0]] += FR[7] * bare
        out[FR[2]] += FR[8] * bare
      }
    },
    cut(slot, px, py, pz, nx, ny, nz, tri) {
      const s = slotOf(slot), h = s.cut
      if (!h) return -1
      enter(null, px, py, pz, nx, ny, nz, tri)
      const a = h.amount * photoHere(h.photo, nx, ny, nz, tri, WANT.COLOR), o = s.base[SURF.OPACITY]
      return clamp01(a > 0 ? o + (PH[3] - o) * a : o)
    },
    layerAmount(slot, layer, px, py, pz, nx, ny, nz, tri) {
      const s = slotOf(slot), l = s.layers[layer]
      if (!l) return 0
      enter(s.pieces, px, py, pz, nx, ny, nz, tri)
      const a = clamp01(l.amount * maskOf(l, nx, ny, nz, tri, 0))
      return l.photo && a > 0 ? photoAmount(l, l.photo, a, photoHere(l.photo, nx, ny, nz, tri, WANT.COLOR)) : a
    },
  }
}
