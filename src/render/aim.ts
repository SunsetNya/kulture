// La luz directa: a dónde apuntar desde un punto. Se prueban las luces, el entorno y varios sitios de lo que brilla sin ser una luz
// (glow.ts), cada uno con lo que daría AHÍ, con ese material y mirado desde donde se mira, y se echa a suertes entre ellos por lo que da cada
// uno. Solo el elegido lanza un rayo a ver si algo lo tapa. Elegir solo por la potencia y la distancia gasta la mitad de los rayos en luces
// que quedan detrás de la superficie. Es remuestreo por importancia: Talbot, Cline y Egbert, 2005.
//
// Al mismo sitio se puede llegar también rebotando. El reparto entre las dos maneras (Veach) necesita saber, desde el otro lado, con cuánta
// densidad se apuntó: `chances` para las luces y GLOWS para lo que brilla. Gemelo de emitters.wgsl.

import { SURF } from "../tex/types.ts"
import { bsdfEval, bsdfGloss } from "./bsdf.ts"
import { sampleEnv } from "./env.ts"
import { FACE_SIZE, faceAt } from "./face.ts"
import { GLOW_AT, shine } from "./glow.ts"
import { castsShadow, dimmed, dress, picky, lightWeight, sampleLight } from "./lights.ts"
import { sample1D, sample2D } from "./sampler.ts"
import { SURF_SIZE } from "../tex/types.ts"
import { DIM, type EnvData, HIT, HIT_SIZE, LS, LS_SIZE, type PackedScene, RAY } from "./types.ts"

/** Cuántas luces se prueban como mucho, y en cuántos sitios de lo que brilla: en lo que ve la cámara y en los rebotes. */
export const LIGHTS = [8, 4] as const, GLOWS = [8, 2] as const
/** Lo que brilla casi siempre es macizo, y la cara que da la espalda queda detrás de las otras: se prueba, pero se elige menos. */
const HIDDEN = 0.1
const KEY = 0x5f356495

type Ctx = { scene: PackedScene; env: EnvData; envWeight: number; nLights: number; pick: Float64Array; chosen: boolean }

/**
 * Deja en `ctx.pick` la probabilidad de que cada luz (y el entorno, el último) esté entre las que se prueban en un punto: 1 si caben todas;
 * si no, según lo que aporta.
 */
export function chances(ctx: Ctx, px: number, py: number, pz: number, most: number): void {
  const { pick, nLights: n } = ctx, L = ctx.scene.lights
  let total = (pick[n] = ctx.envWeight)
  for (let i = 0; i < n; i++) total += pick[i] = lightWeight(L, i, px, py, pz)
  const all = n + (ctx.envWeight > 0 ? 1 : 0) <= most
  for (let i = 0; i <= n; i++) pick[i] = pick[i] > 0 ? (all ? 1 : Math.min(1, (pick[i] * most) / total)) : 0
}

/** Lo que `aim` necesita del punto: sitio, normal, cara, marco (x e y) y hacia dónde se mira en él. */
export const SPOT = { P: 0, N: 3, F: 6, X: 9, Y: 12, W: 15 } as const, SPOT_SIZE = 18
/** Lo que devuelve: hacia dónde, hasta dónde, la luz que llega si nada la tapa, de qué lado de la cara, si da sombra y su densidad (0: una luz sin tamaño; −1: algo que brilla). */
export const AIM = { DX: 0, DY: 1, DZ: 2, FAR: 3, R: 4, G: 5, B: 6, SIDE: 7, SHADOW: 8, PDF: 9 } as const, AIM_SIZE = 10

const HUSHED = (1 << RAY.DIFFUSE) | (1 << RAY.REFLECTION), gloss = new Float64Array(3)
const u2 = new Float64Array(2), ls = new Float64Array(LS_SIZE), ev = new Float64Array(4), hit = new Float64Array(HIT_SIZE), fa = new Float64Array(FACE_SIZE)
const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** El primero cuya parte pasa de `u`. */
function find(upTo: Float32Array, u: number): number {
  let lo = 0, hi = upTo.length - 1
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (upTo[m] > u) hi = m
    else lo = m + 1
  }
  return lo
}

/** Elige a dónde apuntar. `tr, tg, tb`: lo que el camino deja pasar hasta el punto. false: no llega nada de ningún sitio. */
export function aim(ctx: Ctx, S: Float64Array, surf: Float64Array, thin: boolean, depth: number, pixel: number, sample: number, tr: number, tg: number, tb: number, out: Float64Array): boolean {
  const { scene, pick } = ctx, L = scene.lights, n = ctx.nLights, glow = scene.glow, floor = scene.floor, far = depth ? 1 : 0, dim = depth * DIM.PER_BOUNCE, key = (pixel ^ KEY) >>> 0
  const px = S[0], py = S[1], pz = S[2]
  // Uno a uno: el nuevo se queda con el sitio con probabilidad lo suyo entre lo que va sumado. El mismo número al azar vale para todos
  let luck = sample1D(pixel, sample, DIM.LIGHT_PICK + dim), sum = 0, won = 0, hush = 0
  /** Prueba un sitio: `r, g, b`, lo que da por su lado, ya dividido por lo raro que es probarlo. `density`: para el reparto con el rebote (0: solo se llega apuntando). */
  const tryOne = (dx: number, dy: number, dz: number, dist: number, r: number, g: number, b: number, density: number, liked: number, shadow: number, pdf: number): void => {
    const z = dx * S[3] + dy * S[4] + dz * S[5], side = dx * S[6] + dy * S[7] + dz * S[8]
    // Por delante, o por detrás si es una lámina que deja pasar la luz
    if (!((z > 1e-6 && side > 0) || (z < -1e-6 && side < 0 && (surf[SURF.TRANSLUCENCY] > 0 || surf[SURF.GRAIN] >= 4)))) return
    if (floor && dz < -1e-9 && pz > floor.z && (floor.z - pz) / dz < dist) return
    bsdfEval(surf, S[15], S[16], S[17], dx * S[9] + dy * S[10] + dz * S[11], dx * S[12] + dy * S[13] + dz * S[14], z, thin, ev)
    if (hush & HUSHED) {
      // Quien no la ve: sin los rebotes mates solo se nota en el brillo, y sin los reflejos, en todo menos en él
      bsdfGloss(surf, S[15], S[16], S[17], dx * S[9] + dy * S[10] + dz * S[11], dx * S[12] + dy * S[13] + dz * S[14], z, gloss)
      for (let c = 0; c < 3; c++) {
        const g = gloss[c] < ev[c] ? gloss[c] : ev[c]
        ev[c] = (hush & (1 << RAY.DIFFUSE) ? 0 : ev[c] - g) + (hush & (1 << RAY.REFLECTION) ? 0 : g)
      }
    }
    const w = density > 0 ? (density * density) / (density * density + ev[3] * ev[3]) : 1, cr = tr * ev[0] * r * w, cg = tg * ev[1] * g * w, cb = tb * ev[2] * b * w, give = lum(cr, cg, cb) * liked
    if (!(give > 1e-30) || !(give < 1e30)) return
    sum += give
    if (luck * sum < give) {
      luck = (luck * sum) / give
      won = give
      out[AIM.DX] = dx
      out[AIM.DY] = dy
      out[AIM.DZ] = dz
      out[AIM.FAR] = dist
      out[AIM.R] = cr
      out[AIM.G] = cg
      out[AIM.B] = cb
      out[AIM.SIDE] = side
      out[AIM.SHADOW] = shadow
      out[AIM.PDF] = pdf
    } else luck = (luck * sum - give) / (sum - give)
  }

  chances(ctx, px, py, pz, LIGHTS[far])
  sample2D(pixel, sample, DIM.LIGHT + dim, u2)
  const a0 = u2[0], b0 = u2[1]
  // Si no caben todas, se cogen a intervalos iguales: las que más dan entran siempre
  let along = n + 1 > LIGHTS[far] ? sample1D(key, sample, DIM.HASH + depth) : 0
  for (let i = 0; i <= n; i++) {
    const q = pick[i], from = Math.floor(along)
    if (!(q > 0) || (i < n && !ctx.chosen && picky(L, i))) continue
    along += q
    if (Math.floor(along) === from) continue
    // Cada una, con su propio punto
    const u = (a0 + i * 0.7548776662466927) % 1, v = (b0 + i * 0.5698402909980532) % 1
    if (i === n) sampleEnv(ctx.env, u, v, ls)
    else if (!(sampleLight(L, i, px, py, pz, u, v, ls) && dress(L, scene.masks, i, px, py, pz, ls))) continue
    const pdf = ls[LS.PDF], k = 1 / (pdf > 0 ? pdf * q : q)
    hush = i < n ? dimmed(L, i) : 0
    tryOne(ls[LS.DX], ls[LS.DY], ls[LS.DZ], ls[LS.DIST] === Infinity ? 1e30 : ls[LS.DIST] * (1 - 1e-5), ls[LS.R] * k, ls[LS.G] * k, ls[LS.B] * k, pdf * q, 1, i === n || castsShadow(L, i) ? 1 : 0, pdf)
  }

  if (glow) {
    const M = GLOWS[far], g0 = sample1D(key, sample, depth)
    sample2D(key, sample, depth, u2)
    const g1 = u2[0], g2 = u2[1]
    for (let j = 0; j < M; j++) {
      const u = (g0 + j) / M, k = find(glow.upTo, u), low = k ? glow.upTo[k - 1] : 0, part = glow.upTo[k] - low, table = glow.tables[glow.at[k * GLOW_AT + 1]], seat = glow.seats[k]
      const w = Math.min(1 - 1e-7, (u - low) / part), t = find(table.upTo, w), chance = part * (table.upTo[t] - (t ? table.upTo[t - 1] : 0))
      hit[HIT.TRI] = seat.start + seat.place[t]
      hit[HIT.COPY] = seat.copy
      faceAt(scene, hit, fa)
      // Un punto cualquiera del triángulo
      const s = Math.sqrt((g1 + j * 0.7548776662466927) % 1), f = (g2 + j * 0.5698402909980532) % 1, a = s * (1 - f), b = s * f
      let dx = fa[0] + a * fa[3] + b * fa[6] - px, dy = fa[1] + a * fa[4] + b * fa[7] - py, dz = fa[2] + a * fa[5] + b * fa[8] - pz
      const nx = fa[4] * fa[8] - fa[5] * fa[7], ny = fa[5] * fa[6] - fa[3] * fa[8], nz = fa[3] * fa[7] - fa[4] * fa[6], l = Math.sqrt(nx * nx + ny * ny + nz * nz), d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2)
      if (!(d > 1e-6) || !(l > 0)) continue
      dx /= d
      dy /= d
      dz /= d
      const lean = (dx * nx + dy * ny + dz * nz) / l, c = Math.abs(lean)
      if (!(c > 1e-6)) continue
      hush = scene.objects[glow.at[k * GLOW_AT]].hidden ?? 0
      const m = scene.objects[glow.at[k * GLOW_AT]].slotMean, o = scene.triSlot[scene.bvh.triSrc[hit[HIT.TRI]]] * SURF_SIZE, pdf = (chance * 2 * d2) / (l * c), e = m[o + SURF.OPACITY] / (pdf * M)
      tryOne(dx, dy, dz, d * (1 - 1e-4), m[o + SURF.ER] * e, m[o + SURF.EG] * e, m[o + SURF.EB] * e, ((shine(m, o) * M) / glow.total) * (d2 / c), lean < 0 ? 1 : HIDDEN, 1, -1)
    }
  }
  if (!(sum > 0)) return false
  const k = sum / won
  out[AIM.R] *= k
  out[AIM.G] *= k
  out[AIM.B] *= k
  return true
}
