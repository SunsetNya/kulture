// El núcleo del trazador de caminos. Por cada muestra de cada píxel lanza un rayo desde la cámara y lo sigue
// mientras rebota: en cada punto suma la luz directa (eligiendo una luz o el entorno) y elige por dónde continuar
// según el material. Corre igual en un hilo del motor y en los de trabajo; no reserva memoria por muestra.
// Convenios, película y reglas: src/render/types.ts.

import { unbent } from "../core/eye.ts"
import { compileTexture, setFootprint } from "../tex/eval.ts"
import { SURF, SURF_SIZE, type TexEval, type TexPrep } from "../tex/types.ts"
import { WAVES, iorAt, waveWeight } from "./thinfilm.ts"
import { FACE, FACE_SIZE, faceAt } from "./face.ts"
import { type Sieve, frameNow, openAt, sieve } from "./motion.ts"
import { sample2D, sample1D, sampleOpacity, sampleWalk, insidePixel } from "./sampler.ts"
import { AIM, AIM_SIZE, GLOWS, LIGHTS, SPOT_SIZE, aim, chances } from "./aim.ts"
import { bsdfSample, bsdfAlbedo } from "./bsdf.ts"
import { shine } from "./glow.ts"
import { LIGHT_STRIDE, dress, sampleLight, hitLights, sunsRadiance, lightWeight, lightCount, castsShadow, dimmed, picky } from "./lights.ts"
import { aerialAlong, skyFrom } from "./aerial.ts"
import { makeEnv, envRadiance, envSeen, sampleEnv, envPdf } from "./env.ts"
import { AT, FIRE, HIT_HAZE, TINT, beamPdf, beamPoint, hazeAt, hazeClear, hazeCover, hazeFire, hazeFlight, hazeRandom, hazeSeed, phase, phaseCos } from "./haze.ts"
import { TO, aimTo, aimed as aimedPart, airTo, credit, creditAim, creditGlow, firstTouch, PART_STRIDE, scattered, setAround, startParts, tally, turned } from "./parts.ts"
import { type PackedScene, type PackedObject, type Film, type TraceContext, type EnvData, HIT, HIT_SIZE, LS, LS_SIZE, DIM, BSDF_FLAG, RAY, SEEN_STRIDE, TEXEL, finest } from "./types.ts"

export { createFilm } from "./post.ts"
export { FACE, FACE_SIZE, faceAt } from "./face.ts"
import { lazily } from "../core/lazy.ts"

const bvhLater = lazily(import.meta.url)<typeof import("./bvh.ts")>("./bvh.ts")

type Ctx = TraceContext & {
  /** Recetas distintas, cuál es la de cada objeto y las que están compiladas ahora (con la lista de turnos). */
  preps: TexPrep[]; prepOf: Int32Array; tex: (TexEval | undefined)[]; turns: Int32Array; turn: number
  env: EnvData; nLights: number; pick: Float64Array; /** Lo último que ha tocado el camino es de los que alumbran las luces solo para algunos (`only`). */ chosen: boolean; pixelAngle: number; pixelWidth: number; envWeight: number; sieves: (Sieve | null)[]
}
/** Recetas compiladas a la vez en un hilo. En un bosque cada copia tiene la suya, y las 14 colecciones no cabrían. */
const COMPILED = 1024

/** Prepara un hilo para trazar: el entorno y las recetas de los objetos, que se compilan al tocarlos por primera vez. */
export function makeContext(scene: PackedScene): TraceContext {
  // Con movimiento, la cámara y las luces cambian en cada camino: este hilo lleva las suyas
  if (scene.motion) scene = { ...scene, lights: scene.lights.slice(), camera: { ...scene.camera, eye: [...scene.camera.eye], right: [...scene.camera.right], up: [...scene.camera.up], forward: [...scene.camera.forward] } }
  const env = makeEnv(scene.env, scene.envMap)
  const nLights = lightCount(scene.lights)
  const seen = new Map<TexPrep, number>()
  const prepOf = Int32Array.from(scene.objects, (o) => {
    let i = seen.get(o.prep)
    if (i === undefined) seen.set(o.prep, (i = seen.size))
    return i
  })
  const ctx: Ctx = {
    scene,
    preps: [...seen.keys()], prepOf, tex: new Array(seen.size).fill(undefined), turns: new Int32Array(COMPILED).fill(-1), turn: 0,
    env,
    nLights,
    pick: new Float64Array(nLights + 1), chosen: false,
    // Lo que mide un píxel: crece con la distancia o, en ortográfica, es siempre lo mismo
    pixelAngle: scene.camera.ortho || scene.camera.texels ? 0 : scene.camera.round ? (2 * Math.PI * scene.camera.tanX) / scene.width : (2 * scene.camera.tanX) / scene.width,
    pixelWidth: scene.camera.texels ? finest(scene.camera.texels) : scene.camera.ortho ? (2 * scene.camera.tanX) / scene.width : 0,
    envWeight: scene.env.strength > 0 ? env.power * 0.35 + 1e-6 : 0,
    sieves: sievesOf(scene),
  }
  return ctx
}

/** Las texturas de un objeto, listas para evaluar. */
function texOf(ctx: Ctx, obj: number): TexEval {
  const i = ctx.prepOf[obj]
  return ctx.tex[i] ?? compiled(ctx, i)
}
function compiled(ctx: Ctx, i: number): TexEval {
  const old = ctx.turns[ctx.turn]
  if (old >= 0) ctx.tex[old] = undefined
  ctx.turns[ctx.turn] = i
  ctx.turn = (ctx.turn + 1) % COMPILED
  return (ctx.tex[i] = compileTexture(ctx.preps[i]))
}

const MAX_DEPTH = 24
/** Choques, como mucho, de la luz que pasea por dentro de un sólido. */
const MAX_WALK = 256
/**
 * Lo que hay dentro de un sólido translúcido: de color y radio a extinción y albedo de cada choque. Chiang, Kutz y Burley, 2016.
 *
 * Su receta es para algo sin fondo. En una pieza de pocos milímetros la luz sale por el otro lado sin haber chocado lo bastante, y el color pedido salía casi
 * blanco (o gris, a media luz). Con `thin`, uno partido por lo que mide la pieza de cara a cara, cada choque se queda un poco más: lo que falta para que una bola,
 * un cilindro o una losa de cualquier grueso devuelvan ese color, sacado del paseo exacto (a menos del 3 % en los claros). Donde ni así llega, se choca antes.
 */
function medium(surf: Float64Array, thin: number, extinction: Float64Array, albedo: Float64Array): void {
  for (let c = 0; c < 3; c++) {
    const A = surf[c] > 0.999 ? 0.999 : surf[c], d = surf[SURF.RADIUS_R + c], deep = 1 - Math.exp(A * (-5.09406 + A * (2.61188 - A * 4.31805))), short = (1 - A) * (1.6 - 0.6 * A) * (1 - Math.exp(-A / 0.06)) * thin
    extinction[c] = Math.max(1 / ((d > 1e-6 ? d : 1e-6) * (1.9 - A + 3.5 * (A - 0.8) * (A - 0.8))), (2 * short) / Math.max(deep, 0.01))
    albedo[c] = Math.max(0, deep - (short * 20 * thin) / (extinction[c] * (20 * thin + extinction[c])))
  }
}
/** Lo turbio que es un líquido: cuántas veces por metro se desvía la luz que va por dentro. */
const murkOf = (surf: ArrayLike<number>, at = 0): number => (surf[at + SURF.SUBSURFACE] > 0 && surf[at + SURF.TRANSMISSION] > 0 ? surf[at + SURF.SUBSURFACE] / Math.max(1e-5, surf[at + SURF.RADIUS_G]) : 0)
/** Choques, como mucho, de un camino con lo que flota en el aire. */
const MAX_HOPS = 200
/** Una de cuántas veces se mira la luz directa en el choque número `hops` dentro de un líquido turbio (y vale por todas). En el primero, siempre: lo que se ve es casi todo suyo. */
const often = (hops: number): number => Math.min(12, 1 + hops)
const hit = new Float64Array(HIT_SIZE), shit = new Float64Array(HIT_SIZE)
const surf = new Float64Array(SURF_SIZE)
const bs = new Float64Array(8), ls = new Float64Array(LS_SIZE), lh = new Float64Array(LS_SIZE)
/** Dónde está el punto, y a dónde se apunta desde él (aim.ts). */
const spot = new Float64Array(SPOT_SIZE), aimed = new Float64Array(AIM_SIZE)
const u2 = new Float64Array(2), g3 = new Float64Array(3), a3 = new Float64Array(3), b3 = new Float64Array(3)
// Resultado de un camino: [0..2] radiancia, [3] cuánto tapa el fondo (1 si tocó geometría), [4..6] albedo, [7..9] normal, [10] profundidad,
// [12] qué hay en LIT, [13] objeto + 1, [14] si por un vidrio se ve el fondo y, entonces, [15..17] cuánto, por color
const RES = new Float64Array(18)
/** Un vidrio más áspero que esto ya no deja ver lo de detrás. */
const SHEER_ROUGH = 0.1
/** Lo que le llega al suelo invisible en esta muestra, por canal: 0-2 con los objetos y 3-5 sin ellos. Vale si RES[12] > 0; con 2, además, RES[0-2] es la luz que le devuelven los objetos. */
const LIT = new Float64Array(6)
const bgl = new Float64Array(3)

const fa = new Float64Array(FACE_SIZE), sfa = new Float64Array(FACE_SIZE)

/** Punto del diafragma: disco, o polígono de `blades` palas. */
function lensPoint(u: number, v: number, blades: number, out: Float64Array): void {
  if (blades < 3) {
    const r = Math.sqrt(u), a = 2 * Math.PI * v
    out[0] = r * Math.cos(a)
    out[1] = r * Math.sin(a)
    return
  }
  // Un triángulo del polígono al azar, y un punto repartido por igual dentro de él
  const k = Math.floor(v * blades), f = v * blades - k, r = Math.sqrt(u)
  const a0 = (2 * Math.PI * k) / blades, a1 = (2 * Math.PI * (k + 1)) / blades
  out[0] = r * ((1 - f) * Math.cos(a0) + f * Math.cos(a1))
  out[1] = r * ((1 - f) * Math.sin(a0) + f * Math.sin(a1))
}

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** Parte de la luz que refleja un dieléctrico al entrar desde el aire con ese coseno. */
function fresnel(c: number, ior: number): number {
  const ct = Math.sqrt(1 - (1 - c * c) / (ior * ior))
  const rs = (c - ior * ct) / (c + ior * ct), rp = (ior * c - ct) / (ior * c + ct)
  return (rs * rs + rp * rp) / 2
}

/**
 * Opacidad de una superficie para un rayo de sombra: la del recorte de su foto en ese punto (una hoja da sombra de
 * hoja), o la media de la ranura si no la decide una foto. La cara es la de `sfa`; (px, py, pz), el punto en el mundo.
 */
function opacityAt(ctx: Ctx, slot: number, px: number, py: number, pz: number): number {
  const obj = sfa[FACE.OBJ], o = ctx.scene.objects[obj], mean = o.slotMean[slot * SURF_SIZE + SURF.OPACITY]
  if (mean >= 1) return mean
  const u = sfa[FACE.U], v = sfa[FACE.V], t = sfa[FACE.SRC] - o.triStart, w = 1 - u - v, P = o.restP, N = o.restN
  let qx: number, qy: number, qz: number, nx: number, ny: number, nz: number
  if (P && N) {
    const k = t * 9, a = o.flip ? 6 : 3, b = 9 - a, s = 1 / o.prep.unit.k, T = o.prep.unit.t
    qx = (w * P[k] + u * P[k + a] + v * P[k + b]) * s + T[0]
    qy = (w * P[k + 1] + u * P[k + a + 1] + v * P[k + b + 1]) * s + T[1]
    qz = (w * P[k + 2] + u * P[k + a + 2] + v * P[k + b + 2]) * s + T[2]
    nx = w * N[k] + u * N[k + a] + v * N[k + b]
    ny = w * N[k + 1] + u * N[k + a + 1] + v * N[k + b + 1]
    nz = w * N[k + 2] + u * N[k + a + 2] + v * N[k + b + 2]
  } else {
    const F = sfa[FACE.POSE] < 0 ? o : frameNow(ctx.scene.bvh.motion!, sfa[FACE.POSE], o), m = F.worldToTex, q = F.normalToTex
    const gx = sfa[4] * sfa[8] - sfa[5] * sfa[7], gy = sfa[5] * sfa[6] - sfa[3] * sfa[8], gz = sfa[3] * sfa[7] - sfa[4] * sfa[6]
    qx = m[0] * px + m[4] * py + m[8] * pz + m[12]
    qy = m[1] * px + m[5] * py + m[9] * pz + m[13]
    qz = m[2] * px + m[6] * py + m[10] * pz + m[14]
    nx = q[0] * gx + q[4] * gy + q[8] * gz
    ny = q[1] * gx + q[5] * gy + q[9] * gz
    nz = q[2] * gx + q[6] * gy + q[10] * gz
  }
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
  const cut = texOf(ctx, obj).cut(slot, qx, qy, qz, nx / l, ny / l, nz / l, t)
  return cut < 0 ? mean : cut
}

/**
 * Dónde da un rayo de esa clase, sin contar lo que no ve (core/seers.ts); como intersectBVH. `only`: solo cuenta lo que recoge sombras.
 */
function sight(ctx: Ctx, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, ray: number, only: boolean, out: Float64Array): boolean {
  if (!ctx.scene.picky) return bvhLater().intersectBVH(ctx.scene.bvh, ox, oy, oz, dx, dy, dz, 0, tMax, out)
  sieve.now = ctx.sieves[only ? 6 : ray]
  const found = bvhLater().intersectBVH(ctx.scene.bvh, ox, oy, oz, dx, dy, dz, 0, tMax, out)
  sieve.now = null
  return found
}
/** Lo que no ve cada clase de rayo, para el árbol; y el 6, lo que no recoge sombras. */
function sievesOf(scene: PackedScene): (Sieve | null)[] {
  if (!scene.picky) return []
  const { objects, bvh } = scene, of = (tri: number, copy: number): PackedObject => objects[copy >= 0 ? bvh.copies!.at[copy * 3 + 1] : scene.triObj[bvh.triSrc[tri]]]
  return [0, 1, 2, 3, 4, 5].map((ray): Sieve | null => (objects.some((o) => ((o.hidden ?? 0) >> ray) & 1) ? (tri, copy) => (((of(tri, copy).hidden ?? 0) >> ray) & 1) === 1 : null)).concat((tri, copy) => of(tri, copy).role !== "catcher")
}

/** Para cuál de las dos cuentas de lo que recoge sombras va el camino (0: para ninguna, es uno corriente). Ver `caught` en path.wgsl. */
let world = 0
/** Luz que recoge el camino. */
function give(ctx: Ctx, r: number, g: number, b: number): void {
  if (world) return caught(world, r, g, b, r, g, b)
  RES[0] += r
  RES[1] += g
  RES[2] += b
}
/** La que le llega a algo que recoge sombras con todo puesto (r, g, b) y la que le llegaría si solo estuviera lo que las recoge. */
function caught(w: number, r: number, g: number, b: number, r0: number, g0: number, b0: number): void {
  if (w !== 3 && r + g + b < 1e30) {
    LIT[0] += r
    LIT[1] += g
    LIT[2] += b
  }
  if (w !== 2 && r0 + g0 + b0 < 1e30) {
    LIT[3] += r0
    LIT[4] += g0
    LIT[5] += b0
  }
}

/** Lo que deja pasar el último `visibility`, por color. */
const VIS = new Float64Array(3)
/**
 * ¿Llega luz a o desde d antes de tMax? Atraviesa lo que no es opaco y deja en VIS cuánto pasa de cada color: los
 * huecos de la opacidad, el tinte de los vidrios y lo que absorben por dentro (camino = salidas − entradas).
 */
/**
 * `solid`: el vidrio macizo tapa. Es lo que toca con cáusticas, si a esa luz se puede llegar por el camino. `within`: el objeto de vidrio en el que
 * está metido el punto; al salir de él, lo que llega muy de lado rebota entero hacia dentro.
 */
function visibility(ctx: Ctx, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, solid = false, within = -1): boolean {
  const scene = ctx.scene, bvh = scene.bvh
  VIS[0] = VIS[1] = VIS[2] = 1
  if (!bvhLater().occludedBVH(bvh, ox, oy, oz, dx, dy, dz, 0, tMax)) return true
  if (world === 3) return !sight(ctx, ox, oy, oz, dx, dy, dz, tMax, RAY.SHADOW, true, shit)
  let t0 = 0, ar = 0, ag = 0, ab = 0
  const skip = scene.picky ? ctx.sieves[RAY.SHADOW] : null
  for (let k = 0; k < 64; k++) {
    sieve.now = skip
    const found = bvhLater().intersectBVH(bvh, ox, oy, oz, dx, dy, dz, t0, tMax, shit)
    sieve.now = null
    if (!found) {
      if (ar > 0) VIS[0] *= Math.exp(-ar)
      if (ag > 0) VIS[1] *= Math.exp(-ag)
      if (ab > 0) VIS[2] *= Math.exp(-ab)
      return true
    }
    const src = bvh.triSrc[shit[HIT.TRI]]
    if (!(scene.triFlags[src] & 1)) return false
    faceAt(scene, shit, sfa)
    const o = scene.objects[sfa[FACE.OBJ]], mean = o.slotMean
    const m = scene.triSlot[src] * SURF_SIZE
    const op = opacityAt(ctx, scene.triSlot[src], ox + dx * shit[HIT.T], oy + dy * shit[HIT.T], oz + dz * shit[HIT.T])
    let tr = op * mean[m + SURF.TRANSMISSION] * (1 - mean[m + SURF.METALLIC])
    const ux = sfa[3], uy = sfa[4], uz = sfa[5], wx = sfa[6], wy = sfa[7], wz = sfa[8]
    const gx = uy * wz - uz * wy, gy = uz * wx - ux * wz, gz = ux * wy - uy * wx
    const across = (dx * gx + dy * gy + dz * gz) / (Math.sqrt(gx * gx + gy * gy + gz * gz) || 1)
    if (solid && !o.open) tr = 0
    if (tr > 0) {
      const ior = mean[m + SURF.IOR], c = across < 0 ? -across : across, F = fresnel(across > 0 && sfa[FACE.OBJ] === within ? Math.sqrt(Math.max(0, 1 - ior * ior * (1 - c * c))) : c, ior)
      tr *= o.open ? (1 - F) / (1 + F) : 1 - F
    }
    VIS[0] *= 1 - op + tr * Math.sqrt(mean[m])
    VIS[1] *= 1 - op + tr * Math.sqrt(mean[m + 1])
    VIS[2] *= 1 - op + tr * Math.sqrt(mean[m + 2])
    if (VIS[0] < 0.003 && VIS[1] < 0.003 && VIS[2] < 0.003) return false
    const t = shit[HIT.T]
    if (!o.open && mean[m + SURF.EXT] > 0) {
      // Un líquido turbio quita también la luz que desvía: llega por los caminos que chocan dentro
      const s = across > 0 ? t : -t, murk = o.liquid ? murkOf(mean, m) : 0
      ar += s * (mean[m + SURF.SIGMA_R] + murk)
      ag += s * (mean[m + SURF.SIGMA_G] + murk)
      ab += s * (mean[m + SURF.SIGMA_B] + murk)
    }
    t0 = t * (1 + 1e-6) + 1e-7
  }
  return false
}

/** Elige una luz (o el entorno, índice nLights) con probabilidad proporcional a su aporte en p. −1 si no hay luz. */
function pickLight(ctx: Ctx, px: number, py: number, pz: number, u: number): number {
  const L = ctx.scene.lights, n = ctx.nLights, pick = ctx.pick
  let total = ctx.envWeight
  pick[n] = ctx.envWeight
  for (let i = 0; i < n; i++) {
    const w = lightWeight(L, i, px, py, pz)
    pick[i] = w
    total += w
  }
  if (!(total > 0)) return -1
  let chosen = -1, acc = 0
  const target = u * total
  for (let i = 0; i <= n; i++) {
    const w = pick[i]
    pick[i] = w / total
    if (chosen < 0 && w > 0) {
      acc += w
      if (target < acc) chosen = i
    }
  }
  if (chosen < 0) for (let i = n; i >= 0; i--) if (pick[i] > 0) {
    chosen = i
    break
  }
  return chosen
}

/** Un rayo de cámara llega al suelo invisible: apunta en RES cuánta luz le quitan los objetos. La niebla no cuenta, el humo sí. */
function floorShadow(ctx: Ctx, pixel: number, sample: number, px: number, py: number, pz: number): void {
  RES[12] = 1
  LIT.fill(0)
  const L = ctx.scene.lights, k = pickLight(ctx, px, py, pz, sample1D(pixel, sample, DIM.LIGHT_PICK))
  if (k < 0) return
  sample2D(pixel, sample, DIM.LIGHT, u2)
  let ok = true
  if (k === ctx.nLights) sampleEnv(ctx.env, u2[0], u2[1], ls)
  else ok = !picky(L, k) && sampleLight(L, k, px, py, pz, u2[0], u2[1], ls) && dress(L, ctx.scene.masks, k, px, py, pz, ls)
  if (!ok || !(ls[LS.DZ] > 1e-6)) return
  const pdf = ls[LS.PDF] > 0 ? ls[LS.PDF] * ctx.pick[k] : ctx.pick[k], U = ls[LS.DZ] / (Math.PI * pdf)
  if (!(U * lum(ls[LS.R], ls[LS.G], ls[LS.B]) > 0)) return
  const far = ls[LS.DIST] === Infinity ? 1e30 : ls[LS.DIST] * (1 - 1e-5), z = pz + 1e-6 * (1 + Math.abs(pz))
  const shaded = k === ctx.nLights || castsShadow(L, k)
  let V = 1
  if (shaded) {
    V = visibility(ctx, px, py, z, ls[LS.DX], ls[LS.DY], ls[LS.DZ], far) ? 1 : 0
    if (V > 0 && ctx.scene.haze) V = hazeClear(ctx.scene.haze, px, py, z, ls[LS.DX], ls[LS.DY], ls[LS.DZ], far, false)
  }
  for (let c = 0; c < 3; c++) {
    LIT[3 + c] = ls[LS.R + c] * U
    LIT[c] = V > 0 ? LIT[3 + c] * V * (shaded ? VIS[c] : 1) : 0
  }
}

/** Suma luz al camino. `limit`: recortada, para que un golpe de suerte no deje un punto blanco. `times`: por cuántas vale. El recorte va antes: si no, mirar menos veces quitaría luz. `to`: a qué parte de la imagen va, si se piden (parts.ts). */
function addLight(ctx: Ctx, r: number, g: number, b: number, limit: boolean, times = 1, to: number = TO.FAR): void {
  if (limit) {
    const l = lum(r, g, b)
    if (l > ctx.scene.clamp) {
      const s = ctx.scene.clamp / l
      r *= s
      g *= s
      b *= s
    }
  }
  if (world) return caught(world, r * times, g * times, b * times, r * times, g * times, b * times)
  RES[0] += r * times
  RES[1] += g * times
  RES[2] += b * times
  if (ctx.scene.parts) creditAim(to, r * times, g * times, b * times)
}

/**
 * Elige una luz para un punto del aire y mira si le llega. Deja en `ls` la luz y en VIS lo que pasa de ella por color.
 * Devuelve por cuánto hay que multiplicarla (1 / probabilidad de elegirla), o 0 si no llega nada. `within`: el líquido en el que está el punto.
 */
function airLight(ctx: Ctx, px: number, py: number, pz: number, pick: number, u: number, v: number, within = -1): number {
  const L = ctx.scene.lights, floor = ctx.scene.floor, k = pickLight(ctx, px, py, pz, pick)
  if (k < 0) return 0
  let ok = true
  if (k === ctx.nLights) sampleEnv(ctx.env, u, v, ls)
  else {
    ok = !picky(L, k) && !((dimmed(L, k) >> RAY.AIR) & 1) && sampleLight(L, k, px, py, pz, u, v, ls) && dress(L, ctx.scene.masks, k, px, py, pz, ls)
    // Dentro de una bombilla con tamaño no hay aire que alumbrar: da su luz hacia fuera
    if (!(ls[LS.PDF] > 0) && L[k * LIGHT_STRIDE] !== 2 && L[k * LIGHT_STRIDE + 17] > 0) return 0
  }
  if (!ok) return 0
  const wx = ls[LS.DX], wy = ls[LS.DY], wz = ls[LS.DZ], far = ls[LS.DIST] === Infinity ? 1e30 : ls[LS.DIST] * (1 - 1e-5)
  if (floor && wz < -1e-9 && pz > floor.z && (floor.z - pz) / wz < far) return 0
  VIS[0] = VIS[1] = VIS[2] = 1
  if (k === ctx.nLights || castsShadow(L, k)) {
    if (!visibility(ctx, px, py, pz, wx, wy, wz, far, !!ctx.scene.caustics && ls[LS.PDF] > 0 && ls[LS.PDF] < SMALL, within)) return 0
    if (ctx.scene.haze) {
      const T = hazeClear(ctx.scene.haze, px, py, pz, wx, wy, wz, far)
      VIS[0] *= T
      VIS[1] *= T
      VIS[2] *= T
    }
  }
  return 1 / (ls[LS.PDF] > 0 ? ls[LS.PDF] * ctx.pick[k] : ctx.pick[k])
}

/**
 * Con cáusticas, una luz tan pequeña vista desde ahí (menos de cuatro grados, como el sol) sigue cruzando el vidrio en línea recta: el camino
 * desviado casi nunca acertaría en ella, y el vidrio daría una sombra negra con cuatro puntos blancos. Es su densidad, por estereorradián.
 */
const SMALL = 250

/** Lo que se ha torcido un rayo al cruzar un vidrio para que lo que se ve por él cuente como vidrio: el coseno de unos 2 grados. */
const BENT = 0.9995

/** El aire del tramo que acaba de andar el rayo: lo que deja pasar y la luz que pone por delante. */
const AIR = new Float64Array(6)

/** Traza un camino desde la cámara. Deja el resultado en RES. */
function tracePath(ctx: Ctx, pixel: number, sample: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): void {
  const scene = ctx.scene, bvh = scene.bvh, L = scene.lights, floor = scene.floor, parts = scene.parts
  RES.fill(0)
  world = 0
  let ray: number = RAY.CAMERA // de qué clase es el rayo
  if (parts) startParts()
  let tr = 1, tg = 1, tb = 1 // lo que el camino deja pasar hasta aquí
  let depth = 0 // rebotes hechos
  let covered = false
  // El color del espectro con el que se queda el camino al cruzar un vidrio que los separa (0 = todavía lleva todos)
  let wave = 0
  let lastPdf = 0, lastDelta = true, specChain = true, roughened = false
  let aovDone = false, travelled = 0
  // De la cámara hasta aquí solo ha cruzado vidrio pulido, y detrás de la imagen no hay nada, o una foto
  let sheer = !!scene.sheer
  /** El camino acaba en el fondo tras cruzar vidrio: no tapa más que lo que el vidrio se queda. */
  const seeThrough = (): void => { RES[3] = 1 - lum(tr, tg, tb); RES[14] = 1; RES[15] = tr; RES[16] = tg; RES[17] = tb }
  let passes = 0
  // Lo recorrido desde el último rebote de verdad a través de vidrios y rejillas, y dónde fue ese rebote. La luz
  // directa cruza los vidrios en línea recta; el camino también puede llegar a la misma luz: se reparten el trabajo
  // como si el vidrio no estuviera, y así no se cuenta dos veces
  let through = 0, vx = 0, vy = 0, vz = 0
  // Absorción por metro del vidrio o líquido en el que va el rayo (0 = aire)
  let sr = 0, sg = 0, sb = 0
  // En qué está metido: en un sólido de vidrio, en un líquido o en los dos, que se encajan un pelo (y entonces manda el sólido)
  let folds = 0, solid = -1, solidIor = 1, liquid = -1, liquidIor = 1, lr = 0, lg = 0, lb = 0, murk = 0
  // Paseo por dentro de un sólido (dispersión interior): objeto, extinción y albedo de cada choque
  let inside = -1, walk = 0, entered = 0, left = false
  let mr = 0, mg = 0, mb = 0, ar = 0, ag = 0, ab = 0
  // Lo que flota en el aire: tramos recorridos y choques
  const haze = scene.haze
  let segment = 0, hops = 0
  // Cómo se apuntó en el último rebote de verdad: cuántas luces se probaron como mucho (0: una sola, elegida por lo que aporta, como en el aire)
  // y en cuántos sitios de lo que brilla, por lo que brilla todo
  let tried = 0, lamps = 0
  // Hacia dónde salió de la cámara, y si ha cruzado algún vidrio macizo
  const dx0 = dx, dy0 = dy, dz0 = dz
  let crossed = false
  /** Mirar la luz en otro sitio ha cambiado las probabilidades de cada una: se vuelve a las del último rebote. */
  const recall = (): void => void (tried ? chances(ctx, vx, vy, vz, tried) : pickLight(ctx, vx, vy, vz, 0))
  while (depth < MAX_DEPTH) {
    let reach = 1e30, pr = 0, pg = 0, pb = 0
    if (inside >= 0) {
      // Cuánto avanza hasta el siguiente choque: se elige un canal de color y se compensa con los tres
      pr = tr * ar
      pg = tg * ag
      pb = tb * ab
      const sum = pr + pg + pb
      if (!(sum > 0) || walk - entered > MAX_WALK) return
      pr /= sum
      pg /= sum
      pb /= sum
      const c = sampleWalk(pixel, sample, walk, 0)
      reach = -Math.log(1 - sampleWalk(pixel, sample, walk, 1)) / (c < pr ? mr : c < pr + pg ? mg : mb)
    }
    let found = inside < 0 ? sight(ctx, ox, oy, oz, dx, dy, dz, reach, ray, world === 3, hit) : bvhLater().intersectBVH(bvh, ox, oy, oz, dx, dy, dz, 0, reach, hit)
    if (inside >= 0) {
      // Por dentro de la piel solo cuenta ella: un ojo, un hueso o la ropa que se le mete no se tragan la luz
      for (let n = 0; found && n < 12; n++) {
        faceAt(scene, hit, fa)
        if (fa[FACE.OBJ] === inside) break
        found = bvhLater().intersectBVH(bvh, ox, oy, oz, dx, dy, dz, hit[HIT.T] + 1e-6 * (1 + hit[HIT.T]), reach, hit)
      }
      const t = found ? hit[HIT.T] : reach
      const er = Math.exp(-mr * t), eg = Math.exp(-mg * t), eb = Math.exp(-mb * t)
      if (!found) {
        // Choca por dentro y sale en cualquier dirección
        const k = 1 / (pr * mr * er + pg * mg * eg + pb * mb * eb)
        tr *= ar * mr * er * k
        tg *= ag * mg * eg * k
        tb *= ab * mb * eb * k
        ox += dx * t
        oy += dy * t
        oz += dz * t
        const z = 1 - 2 * sampleWalk(pixel, sample, walk, 2), ph = 2 * Math.PI * sampleWalk(pixel, sample, walk, 3), q = Math.sqrt(Math.max(0, 1 - z * z))
        dx = q * Math.cos(ph)
        dy = q * Math.sin(ph)
        dz = z
        walk++
        // Los paseos que ya llevan poca luz se cortan al azar
        const m = tr > tg ? (tr > tb ? tr : tb) : tg > tb ? tg : tb
        if (m < 0.5) {
          const s = m < 0.05 ? 0.05 : m
          if (sample1D(pixel, sample, DIM.HASH + 1000 + walk) >= s) return
          tr /= s
          tg /= s
          tb /= s
        }
        continue
      }
      const k = 1 / (pr * er + pg * eg + pb * eb)
      tr *= er * k
      tg *= eg * k
      tb *= eb * k
      walk++
    }
    let tHit = found ? hit[HIT.T] : 1e30
    // ¿Toca antes el suelo?
    let onFloor = false
    if (inside < 0 && floor && dz < -1e-9 && oz > floor.z) {
      const tf = (floor.z - oz) / dz
      if (tf < tHit) {
        tHit = tf
        onFloor = true
      }
    }
    if (murk > 0 && liquid >= 0 && solid < 0 && inside < 0 && found && !onFloor) {
      // Un líquido turbio: la luz choca con lo que lleva y sale en cualquier dirección. La directa se mira ahí mismo
      const t = -Math.log(1 - sampleWalk(pixel, sample, walk, 0)) / murk
      if (t < tHit) {
        tr *= Math.exp(-sr * t)
        tg *= Math.exp(-sg * t)
        tb *= Math.exp(-sb * t)
        ox += dx * t
        oy += dy * t
        oz += dz * t
        travelled += t
        // En el primer choque, siempre; en los demás, solo en unos cuantos, que pesan lo suyo: cada mirada cuesta tanto como seguir andando
        const times = floor ? 1 : often(hops), w = times === 1 || sampleWalk(pixel, sample, walk + 1, 2) * times < 1 ? airLight(ctx, ox, oy, oz, sampleWalk(pixel, sample, walk, 1), sampleWalk(pixel, sample, walk, 2), sampleWalk(pixel, sample, walk, 3), liquid) / (4 * Math.PI) : 0
        if (w > 0) addLight(ctx, tr * w * ls[LS.R] * VIS[0], tg * w * ls[LS.G] * VIS[1], tb * w * ls[LS.B] * VIS[2], true, times)
        const z = 1 - 2 * sampleWalk(pixel, sample, walk + 1, 0), ph = 2 * Math.PI * sampleWalk(pixel, sample, walk + 1, 1), q = Math.sqrt(Math.max(0, 1 - z * z))
        dx = q * Math.cos(ph)
        dy = q * Math.sin(ph)
        dz = z
        walk += 2
        aovDone = roughened = true
        lastDelta = specChain = false
        lastPdf = through = tried = lamps = 0
        vx = ox
        vy = oy
        vz = oz
        if (depth < 2) depth++
        ray = RAY.AIR
        if (parts) scattered()
        if (++hops > MAX_HOPS) return
        const m = tr > tg ? (tr > tb ? tr : tb) : tg > tb ? tg : tb
        if (m < 0.5) {
          const s = m < 0.05 ? 0.05 : m
          if (sample1D(pixel, sample, DIM.HASH + 1000 + walk) >= s) return
          tr /= s
          tg /= s
          tb /= s
        }
        continue
      }
      walk++
    }
    let crash = -1
    if (haze && inside < 0) {
      hazeSeed(pixel, sample, segment)
      if (specChain) {
        // En lo que ve la cámara (y sus reflejos) la luz del aire se mira siempre, en un punto del tramo: los haces de
        // luz salen limpios aunque casi ningún rayo choque. Los choques traen la luz que rebota más veces
        const key = pixel ^ 0x1b873593, dim = segment * 3
        sample2D(key, sample, dim, u2)
        const t = beamPoint(haze, L, ctx.envWeight, ox, oy, oz, dx, dy, dz, tHit, u2[0], u2[1]), pdf = beamPdf
        if (t >= 0) {
          const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t, seen = hazeClear(haze, ox, oy, oz, dx, dy, dz, t) / pdf
          if (seen > 0) {
            const pick = sample1D(key, sample, dim + 1)
            sample2D(key, sample, dim + 2, u2)
            const w = airLight(ctx, px, py, pz, pick, u2[0], u2[1])
            hazeAt(haze, ox, oy, oz, dx, dy, dz, t, w > 0 ? dx * ls[LS.DX] + dy * ls[LS.DY] + dz * ls[LS.DZ] : 0)
            const k = w > 0 ? w : 0
            addLight(ctx, tr * seen * (AT[0] * k * ls[LS.R] * VIS[0] + AT[3]), tg * seen * (AT[1] * k * ls[LS.G] * VIS[1] + AT[4]), tb * seen * (AT[2] * k * ls[LS.B] * VIS[2] + AT[5]), depth >= 1, 1, parts ? airTo() : 0)
          }
          if (!covered && (!found || onFloor)) {
            // Detrás no hay nada: el aire tapa el fondo solo en parte
            const cov = hazeCover(haze, ox, oy, oz, dx, dy, dz, tHit)
            RES[3] = cov
            for (let c = 0; c < 3; c++) RES[4 + c] = cov * TINT[c]
            RES[7] = -dx * cov
            RES[8] = -dy * cov
            RES[9] = -dz * cov
            RES[10] = (travelled + t) * cov
          }
        }
        if (hazeFire(haze, ox, oy, oz, dx, dy, dz, tHit)) addLight(ctx, tr * FIRE[0], tg * FIRE[1], tb * FIRE[2], depth >= 1, 1, parts ? airTo() : 0)
      }
      if (!covered && onFloor && !floor!.elsewhere) floorShadow(ctx, pixel, sample, ox + dx * tHit, oy + dy * tHit, floor!.z)
      // Mirar la luz del aire ha cambiado las probabilidades de elegir cada luz
      if (specChain && !lastDelta) recall()
      crash = hazeFlight(haze, ox, oy, oz, dx, dy, dz, tHit)
      segment++
      if (crash >= 0) tHit = crash
      else if (!covered && onFloor) return
    }
    // Tras un choque cuya luz directa ya se miró en su tramo, el camino no vuelve a contar las luces que encuentre
    const blind = !lastDelta && !(lastPdf > 0)
    // Luces con forma por el camino (no se ven desde la cámara, sí en reflejos y rebotes)
    if (inside < 0 && covered && ctx.nLights && !sheer) {
      const k = hitLights(L, ox, oy, oz, dx, dy, dz, tHit, lh)
      if (k >= 0) dress(L, scene.masks, k, ox, oy, oz, lh)
      if (k >= 0) {
        let w = 1
        // Una luz solo para algunos no se ve desde los demás, ni en su reflejo
        if (blind || (through < 0 && lh[LS.PDF] >= SMALL) || (!ctx.chosen && picky(L, k)) || (dimmed(L, k) >> ray) & 1) w = 0
        else if (!lastDelta) {
          const far = 1 + through / Math.max(lh[LS.DIST], 1e-9)
          const pl = lh[LS.PDF] * ctx.pick[k] * far * far
          w = (lastPdf * lastPdf) / (lastPdf * lastPdf + pl * pl)
        }
        let cr = tr * lh[LS.R] * w, cg = tg * lh[LS.G] * w, cb = tb * lh[LS.B] * w
        if (depth >= 2 && through >= 0) {
          const l = lum(cr, cg, cb)
          if (l > scene.clamp) {
            const s = scene.clamp / l
            cr *= s
            cg *= s
            cb *= s
          }
        }
        give(ctx, cr, cg, cb)
        if (parts) credit(cr, cg, cb)
      }
    }
    if (crash >= 0) {
      sheer = false
      if (sr + sg + sb > 0) {
        tr *= Math.exp(-sr * crash)
        tg *= Math.exp(-sg * crash)
        tb *= Math.exp(-sb * crash)
      }
      ox += dx * crash
      oy += dy * crash
      oz += dz * crash
      travelled += crash
      if (!covered) {
        covered = aovDone = true
        if (found && !onFloor) {
          faceAt(scene, hit, fa)
          RES[3] = 1
          RES[13] = fa[FACE.OBJ] + 1
          for (let c = 0; c < 3; c++) RES[4 + c] = HIT_HAZE[c]
          RES[7] = -dx
          RES[8] = -dy
          RES[9] = -dz
          RES[10] = travelled
        }
      }
      tr *= HIT_HAZE[0]
      tg *= HIT_HAZE[1]
      tb *= HIT_HAZE[2]
      const g = HIT_HAZE[3], ahead = specChain
      if (!ahead) {
        // En los rebotes, la luz directa se mira donde choca, y se reparte con la dirección que tome el camino
        const pick = hazeRandom(), u = hazeRandom(), v = hazeRandom(), w = airLight(ctx, ox, oy, oz, pick, u, v)
        if (w > 0) {
          const p = phase(g, dx * ls[LS.DX] + dy * ls[LS.DY] + dz * ls[LS.DZ]), k = p * w * (ls[LS.PDF] > 0 ? 1 / (1 + p * w * p * w) : 1)
          addLight(ctx, tr * k * ls[LS.R] * VIS[0], tg * k * ls[LS.G] * VIS[1], tb * k * ls[LS.B] * VIS[2], true)
        }
      }
      // Sale desviada
      const z = phaseCos(g, hazeRandom()), ph = 2 * Math.PI * hazeRandom(), q = Math.sqrt(z * z < 1 ? 1 - z * z : 0), c = q * Math.cos(ph), s = q * Math.sin(ph)
      let ax = 0, ay = -1, az = 0
      if (dz > -0.99999) {
        const k = 1 / (1 + dz)
        ax = 1 - dx * dx * k
        ay = -dx * dy * k
        az = -dx
      }
      const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax
      const nx = ax * c + bx * s + dx * z, ny = ay * c + by * s + dy * z, nz = az * c + bz * s + dz * z
      dx = nx
      dy = ny
      dz = nz
      lastDelta = false
      ctx.chosen = false
      lastPdf = ahead ? 0 : phase(g, z)
      through = tried = lamps = 0
      vx = ox
      vy = oy
      vz = oz
      specChain = false
      roughened = true
      if (depth < 2) depth++
      ray = RAY.AIR
      if (parts) scattered()
      if (++hops > MAX_HOPS) return
      // Los caminos que ya llevan poca luz se cortan al azar
      const m = tr > tg ? (tr > tb ? tr : tb) : tg > tb ? tg : tb
      if (m < 0.5) {
        const s = m < 0.05 ? 0.05 : m
        if (hazeRandom() >= s) return
        tr /= s
        tg /= s
        tb /= s
      }
      continue
    }
    if (sr + sg + sb > 0 && found) {
      tr *= Math.exp(-sr * tHit)
      tg *= Math.exp(-sg * tHit)
      tb *= Math.exp(-sb * tHit)
    }
    if (!found && !onFloor) {
      // El rayo se escapa: lo que ve es el entorno (y los soles con tamaño)
      if (covered && sheer) seeThrough()
      else if (covered) {
        let w = blind || (through < 0 && ctx.envWeight > 0 && envPdf(ctx.env, dx, dy, dz) >= SMALL) ? 0 : 1
        if (!blind && !lastDelta && ctx.envWeight > 0) {
          const pe = envPdf(ctx.env, dx, dy, dz) * ctx.pick[ctx.nLights]
          w = (lastPdf * lastPdf) / (lastPdf * lastPdf + pe * pe)
        }
        if (lastDelta) envSeen(ctx.env, dx, dy, dz, a3)
        else envRadiance(ctx.env, dx, dy, dz, a3)
        let cr = tr * a3[0] * w, cg = tg * a3[1] * w, cb = tb * a3[2] * w
        if (ctx.nLights) {
          const ps = sunsRadiance(L, dx, dy, dz, through < 0 ? null : ctx.pick, lh, scene.masks, ox, oy, oz)
          if (ps > 0) {
            const ws = blind || (through < 0 && ps >= SMALL) ? 0 : lastDelta ? 1 : (lastPdf * lastPdf) / (lastPdf * lastPdf + ps * ps)
            cr += tr * lh[LS.R] * ws
            cg += tg * lh[LS.G] * ws
            cb += tb * lh[LS.B] * ws
          }
        }
        if (depth >= 2 && through >= 0) {
          const l = lum(cr, cg, cb)
          if (l > scene.clamp) {
            const s = scene.clamp / l
            cr *= s
            cg *= s
            cb *= s
          }
        }
        give(ctx, cr, cg, cb)
        if (parts) credit(cr, cg, cb)
      }
      break
    }

    // Lo que ve la cámara, a través del aire que haya por medio
    AIR[0] = AIR[1] = AIR[2] = 1
    if (scene.aerial && specChain && inside < 0 && (covered || !onFloor)) {
      aerialAlong(scene.aerial, ctx.env, ox, oy, oz, dx, dy, dz, tHit, AIR)
      RES[0] += tr * AIR[3]
      RES[1] += tg * AIR[4]
      RES[2] += tb * AIR[5]
      if (parts) credit(tr * AIR[3], tg * AIR[4], tb * AIR[5])
      tr *= AIR[0]
      tg *= AIR[1]
      tb *= AIR[2]
    }

    // ---- punto de impacto: posición, normales y material
    let px: number, py: number, pz: number, gx: number, gy: number, gz: number, nx: number, ny: number, nz: number
    let thin = false, obj = -1, frame: Pick<PackedObject, "worldToTex" | "normalToTex" | "gradToWorld"> | null = null
    let hox = 0, hoy = 0, hoz = 0 // desplazamiento que evita sombras falsas en mallas de pocos polígonos
    setFootprint((travelled + tHit) * ctx.pixelAngle + ctx.pixelWidth)
    if (onFloor) {
      px = ox + dx * tHit
      py = oy + dy * tHit
      pz = floor!.z
      if (floor!.elsewhere && (!covered || sheer)) {
        // La sombra va en otra capa. Lo que tuviera debajo no se ve
        if (covered) seeThrough()
        return
      }
      if (covered && sheer) {
        // Por un vidrio: su sombra, y el fondo
        floorShadow(ctx, pixel, sample, px, py, pz)
        return seeThrough()
      }
      if (!covered) {
        floorShadow(ctx, pixel, sample, px, py, pz)
        // Y lo que los objetos le devuelven: el color de una pared cercana, la luz de una pantalla. Las luces y el cielo ya están contados
        RES[12] = 2
        sample2D(pixel, sample, DIM.BSDF, u2)
        const r = Math.sqrt(u2[0]), a = 2 * Math.PI * u2[1]
        dx = r * Math.cos(a)
        dy = r * Math.sin(a)
        dz = Math.sqrt(1 - u2[0])
        ox = px
        oy = py
        oz = pz + 1e-6 * (1 + Math.abs(pz))
        covered = aovDone = roughened = true
        specChain = lastDelta = false
        travelled += tHit
        depth = 1
        ray = RAY.DIFFUSE
        continue
      }
      gx = nx = 0
      gy = ny = 0
      gz = nz = 1
      surf.fill(0)
      surf[0] = floor!.color[0]
      surf[1] = floor!.color[1]
      surf[2] = floor!.color[2]
      surf[SURF.ROUGHNESS] = 0.9
      surf[SURF.OPACITY] = 1
      surf[SURF.IOR] = 1.5
      if (floor!.sky) {
        // El suelo es el del entorno: mate del todo, y del color que hay ahí
        envRadiance(ctx.env, dx, dy, dz, a3)
        for (let c = 0; c < 3; c++) surf[c] = Math.min(specChain ? 4 : 0.95, a3[c] * floor!.sky[c])
        surf[SURF.IOR] = 1.0001
        surf[SURF.EXT] = 1
      }
    } else {
      faceAt(scene, hit, fa)
      const u = fa[FACE.U], v = fa[FACE.V], w0 = 1 - u - v
      const e1x = fa[3], e1y = fa[4], e1z = fa[5], e2x = fa[6], e2y = fa[7], e2z = fa[8]
      px = fa[0] + u * e1x + v * e2x
      py = fa[1] + u * e1y + v * e2y
      pz = fa[2] + u * e1z + v * e2z
      gx = e1y * e2z - e1z * e2y
      gy = e1z * e2x - e1x * e2z
      gz = e1x * e2y - e1y * e2x
      let l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1
      gx /= l
      gy /= l
      gz /= l
      const src = fa[FACE.SRC]
      nx = w0 * fa[9] + u * fa[12] + v * fa[15]
      ny = w0 * fa[10] + u * fa[13] + v * fa[16]
      nz = w0 * fa[11] + u * fa[14] + v * fa[17]
      l = Math.sqrt(nx * nx + ny * ny + nz * nz)
      if (l > 1e-12) {
        nx /= l
        ny /= l
        nz /= l
      } else {
        nx = gx
        ny = gy
        nz = gz
      }
      let nflip = false
      if (nx * gx + ny * gy + nz * gz < 0) {
        nx = -nx
        ny = -ny
        nz = -nz
        nflip = true
      }
      obj = fa[FACE.OBJ]
      const O = scene.objects[obj], slot = scene.triSlot[src]
      frame = fa[FACE.POSE] < 0 ? O : frameNow(bvh.motion!, fa[FACE.POSE], O)
      // Material: completo en lo que ve la cámara (y tras espejos); la media de la ranura en los rebotes
      if (specChain) {
        const tl2 = src - O.triStart, tex = texOf(ctx, obj)
        // En reposo: qué esquina es la segunda y la tercera, y del tamaño unidad al del objeto
        const RP = O.restP, RN = O.restN, ka = O.flip ? 6 : 3, kb = 9 - ka, rs = 1 / O.prep.unit.k
        let qx: number, qy: number, qz: number, tx: number, ty: number, tz: number
        if (RP && RN) {
          // Posado: el punto y la normal en reposo, interpolados con las baricéntricas del triángulo deformado
          const k = tl2 * 9, T = O.prep.unit.t
          qx = (w0 * RP[k] + u * RP[k + ka] + v * RP[k + kb]) * rs + T[0]
          qy = (w0 * RP[k + 1] + u * RP[k + ka + 1] + v * RP[k + kb + 1]) * rs + T[1]
          qz = (w0 * RP[k + 2] + u * RP[k + ka + 2] + v * RP[k + kb + 2]) * rs + T[2]
          tx = w0 * RN[k] + u * RN[k + ka] + v * RN[k + kb]
          ty = w0 * RN[k + 1] + u * RN[k + ka + 1] + v * RN[k + kb + 1]
          tz = w0 * RN[k + 2] + u * RN[k + ka + 2] + v * RN[k + kb + 2]
          if (nflip) {
            tx = -tx
            ty = -ty
            tz = -tz
          }
        } else {
          const m = frame.worldToTex, q = frame.normalToTex
          qx = m[0] * px + m[4] * py + m[8] * pz + m[12]
          qy = m[1] * px + m[5] * py + m[9] * pz + m[13]
          qz = m[2] * px + m[6] * py + m[10] * pz + m[14]
          tx = q[0] * nx + q[4] * ny + q[8] * nz
          ty = q[1] * nx + q[5] * ny + q[9] * nz
          tz = q[2] * nx + q[6] * ny + q[10] * nz
        }
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1
        tx /= tl
        ty /= tl
        tz /= tl
        tex.surface(slot, qx, qy, qz, tx, ty, tz, tl2, 0, surf)
        if (tex.hasHeight(slot)) {
          // Relieve: la normal se inclina con la pendiente de la altura
          const foot = ((travelled + tHit) * ctx.pixelAngle + ctx.pixelWidth) * 0.25, minEps = 2e-5 * O.prep.D
          tex.heightGradient(slot, qx, qy, qz, tx, ty, tz, tl2, foot > minEps ? foot : minEps, g3)
          let hx: number, hy: number, hz: number
          if (RP) {
            // Posado: no hay una matriz que lleve el patrón al mundo. Se conserva lo que sube la altura a lo largo de
            // las dos aristas del triángulo (en reposo y deformado) y se busca el vector del plano deformado que da
            // esas mismas subidas: h = a·e1 + b·e2 con h·e1 = g·E1 y h·e2 = g·E2
            const k = tl2 * 9
            const E1x = (RP[k + ka] - RP[k]) * rs, E1y = (RP[k + ka + 1] - RP[k + 1]) * rs, E1z = (RP[k + ka + 2] - RP[k + 2]) * rs
            const E2x = (RP[k + kb] - RP[k]) * rs, E2y = (RP[k + kb + 1] - RP[k + 1]) * rs, E2z = (RP[k + kb + 2] - RP[k + 2]) * rs
            const d1 = g3[0] * E1x + g3[1] * E1y + g3[2] * E1z, d2 = g3[0] * E2x + g3[1] * E2y + g3[2] * E2z
            const a11 = e1x * e1x + e1y * e1y + e1z * e1z, a12 = e1x * e2x + e1y * e2y + e1z * e2z, a22 = e2x * e2x + e2y * e2y + e2z * e2z
            const det = a11 * a22 - a12 * a12
            const ia = det > 1e-30 ? (d1 * a22 - d2 * a12) / det : 0, ib = det > 1e-30 ? (d2 * a11 - d1 * a12) / det : 0
            hx = ia * e1x + ib * e2x
            hy = ia * e1y + ib * e2y
            hz = ia * e1z + ib * e2z
          } else {
            const gm = frame.gradToWorld
            hx = gm[0] * g3[0] + gm[4] * g3[1] + gm[8] * g3[2]
            hy = gm[1] * g3[0] + gm[5] * g3[1] + gm[9] * g3[2]
            hz = gm[2] * g3[0] + gm[6] * g3[1] + gm[10] * g3[2]
          }
          const dn = hx * nx + hy * ny + hz * nz
          hx -= dn * nx
          hy -= dn * ny
          hz -= dn * nz
          const hl = Math.sqrt(hx * hx + hy * hy + hz * hz)
          if (hl > 1e-9) {
            const k = hl > 4 ? 4 / hl : 1
            nx -= hx * k
            ny -= hy * k
            nz -= hz * k
            const nl = Math.sqrt(nx * nx + ny * ny + nz * nz)
            nx /= nl
            ny /= nl
            nz /= nl
          }
        }
      } else surf.set(O.slotMean.subarray(slot * SURF_SIZE, slot * SURF_SIZE + SURF_SIZE))
      thin = O.open
      if (scene.camera.texels && !covered && inside < 0) {
        // La luz que llega, sea del color que sea lo que la recibe
        surf.fill(0)
        surf[SURF.R] = surf[SURF.G] = surf[SURF.B] = surf[SURF.ROUGHNESS] = surf[SURF.OPACITY] = surf[SURF.EXT] = 1
        surf[SURF.IOR] = 1.0001
        surf[SURF.FILM_IOR] = 1.5
        thin = false
      }
      // Opacidad: parte de los rayos pasan de largo, como a través de una rejilla fina
      if (surf[SURF.OPACITY] < 1 && inside < 0 && passes < 16 && sampleOpacity(pixel, sample, passes) >= surf[SURF.OPACITY]) {
        passes++
        const e = 1e-6 * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
        const s = dx * gx + dy * gy + dz * gz > 0 ? 1 : -1
        ox = px + gx * s * e
        oy = py + gy * s * e
        oz = pz + gz * s * e
        travelled += tHit
        through += tHit
        continue
      }
      if (scene.picky && inside < 0) {
        if (covered && sheer && O.role === "holdout") return seeThrough()
        if (!covered && O.role === "holdout") {
          // Un hueco: ni esto ni lo de detrás
          RES.fill(0)
          return
        }
        if (covered && sheer && O.role === "catcher") {
          // Por un vidrio se ve la foto, con las sombras que recoge
          seeThrough()
          sheer = false
          aovDone = true
          world = 1
          RES[12] = 1
          LIT.fill(0)
        } else if (!covered && O.role === "catcher") {
          covered = aovDone = true
          world = 1
          RES[12] = 1
          LIT.fill(0)
          // El aire hasta ahí ya está en la foto de detrás
          if (scene.aerial) RES[0] = RES[1] = RES[2] = 0
        } else if (world === 1 && O.role !== "catcher") {
          // Da con algo que solo está en una de las dos cuentas: se sigue por una, a suertes, y cuenta doble
          tr *= 2
          tg *= 2
          tb *= 2
          if (sample1D((pixel ^ 0x6c078965) >>> 0, sample, DIM.HASH + 40 + depth) < 0.5) world = 2
          else {
            world = 3
            const e = 1e-6 * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
            ox = px + dx * e
            oy = py + dy * e
            oz = pz + dz * e
            travelled += tHit
            through += tHit
            continue
          }
        }
      }
      // Empuja el origen de los rayos siguientes hacia fuera según las normales de los vértices
      const side = dx * gx + dy * gy + dz * gz > 0 !== inside >= 0 ? -1 : 1
      for (let c = 0; c < 3; c++) {
        const b = c === 0 ? w0 : c === 1 ? u : v
        const vx = fa[0] + (c === 1 ? e1x : c === 2 ? e2x : 0), vy = fa[1] + (c === 1 ? e1y : c === 2 ? e2y : 0), vz = fa[2] + (c === 1 ? e1z : c === 2 ? e2z : 0)
        const ax = fa[9 + c * 3] * side, ay = fa[10 + c * 3] * side, az = fa[11 + c * 3] * side
        const d = (px - vx) * ax + (py - vy) * ay + (pz - vz) * az
        if (d < 0) {
          hox -= b * d * ax
          hoy -= b * d * ay
          hoz -= b * d * az
        }
      }
    }
    travelled += tHit
    let cloud = 0
    const leaving = inside >= 0
    if (leaving) {
      // La luz que paseaba por dentro llega a la superficie. Si da con otro objeto metido en el sólido, se pierde
      if (obj !== inside) return
      inside = -1
      left = true
      surf.fill(0)
      surf[SURF.R] = surf[SURF.G] = surf[SURF.B] = surf[SURF.ROUGHNESS] = surf[SURF.OPACITY] = surf[SURF.EXT] = 1
      surf[SURF.IOR] = 1.0001
      // Desde aquí se sombrea como un difuso blanco visto desde fuera: la cara mira hacia donde iba el rayo
      if (dx * gx + dy * gy + dz * gz < 0) {
        gx = -gx
        gy = -gy
        gz = -gz
        nx = -nx
        ny = -ny
        nz = -nz
      }
      dx = -nx
      dy = -ny
      dz = -nz
    }
    else {
      if (left && !thin && surf[SURF.SUBSURFACE] > 0 && dx * gx + dy * gy + dz * gz > 0) {
        // Sale de un sólido y da por dentro con otro: estaban encajados (un brazo en su hombro, un párpado en la cara). La luz sigue
        // paseando por el segundo desde donde salió, en vez de quedarse a oscuras entre los dos
        left = false
        inside = obj
        entered = walk
        medium(surf, scene.objects[obj].thin, a3, b3)
        ;[mr, mg, mb] = a3
        ;[ar, ag, ab] = b3
        continue
      }
      left = false
      // La de un líquido es otra cosa: lo turbio que es
      if (obj >= 0 && scene.objects[obj].liquid) cloud = murkOf(surf)
      // La dispersión interior solo tiene sentido en un sólido cerrado, y tras un rebote difuso no se distingue
      if (thin || !specChain) surf[SURF.SUBSURFACE] = 0
    }
    const glassy = surf[SURF.TRANSMISSION] > 0 && surf[SURF.METALLIC] < 1
    // El lado de la superficie por el que llega el rayo
    const back = dx * gx + dy * gy + dz * gz > 0, dense = glassy && !thin && obj >= 0, weak = dense && !!scene.objects[obj].liquid
    if (weak && solid >= 0) {
      // El borde de un líquido dentro de la pared de su vaso: ahí no pasa nada, solo se apunta que al salir del vidrio estará el líquido
      const s = (back ? 1e-6 : -1e-6) * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
      liquid = back ? -1 : obj
      folds = 0
      liquidIor = surf[SURF.IOR]
      lr = surf[SURF.SIGMA_R]
      lg = surf[SURF.SIGMA_G]
      lb = surf[SURF.SIGMA_B]
      murk = cloud
      ox = px + gx * s
      oy = py + gy * s
      oz = pz + gz * s
      through += tHit
      continue
    }
    if (weak && liquid === obj && (!back || folds > 0) && scene.objects[obj].merged) {
      // Agua dentro de la misma agua: dos trozos que se solapan son uno. Solo se cuentan, para saber cuál es el último del que se sale
      const s = (back ? 1e-6 : -1e-6) * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
      folds += back ? -1 : 1
      ox = px + gx * s
      oy = py + gy * s
      oz = pz + gz * s
      through += tHit
      continue
    }
    // Lo que desvía y lo que refleja depende de lo que haya al otro lado: vidrio contra agua, mucho menos que contra aire
    const own = surf[SURF.IOR]
    if (dense) surf[SURF.IOR] /= !weak && liquid >= 0 ? liquidIor : 1
    else if (!glassy && (solid >= 0 || liquid >= 0)) surf[SURF.IOR] /= solid >= 0 ? solidIor : liquidIor
    let fgx = gx, fgy = gy, fgz = gz
    if (back) {
      fgx = -gx
      fgy = -gy
      fgz = -gz
    }
    if (back && !glassy) {
      nx = -nx
      ny = -ny
      nz = -nz
    }
    const wox = -dx, woy = -dy, woz = -dz
    if (!glassy) {
      // Con normales suavizadas y relieve, la normal puede dar la espalda a quien mira: se endereza lo justo
      const c = nx * wox + ny * woy + nz * woz
      if (c < 0.01) {
        nx += wox * (0.01 - c)
        ny += woy * (0.01 - c)
        nz += woz * (0.01 - c)
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz)
        nx /= nl
        ny /= nl
        nz /= nl
      }
    }
    if (roughened) {
      if (surf[SURF.ROUGHNESS] < 0.32) surf[SURF.ROUGHNESS] = 0.32
      if (surf[SURF.COAT_ROUGHNESS] < 0.32) surf[SURF.COAT_ROUGHNESS] = 0.32
    }
    // Base ortonormal alrededor de la normal de sombreado
    let t1x: number, t1y: number, t1z: number
    if (nz > -0.99999) {
      const k = 1 / (1 + nz)
      t1x = 1 - nx * nx * k
      t1y = -nx * ny * k
      t1z = -nx
    } else {
      t1x = 0
      t1y = -1
      t1z = 0
    }
    if (surf[SURF.EXT] > 0 && surf[SURF.ANISOTROPY] > 0 && obj >= 0 && specChain) {
      // Reflejo alargado: el eje y del marco sigue a la hebra (un eje del objeto, o en círculo alrededor de su Z)
      const W = frame!.worldToTex, grain = surf[SURF.GRAIN]
      let ax: number, ay: number, az: number
      if (grain < 2.5) {
        const r = grain < 0.5 ? 0 : grain < 1.5 ? 1 : 2
        ax = W[r]
        ay = W[r + 4]
        az = W[r + 8]
      } else {
        const qx = W[0] * px + W[4] * py + W[8] * pz + W[12], qy = W[1] * px + W[5] * py + W[9] * pz + W[13]
        ax = -qy * W[0] + qx * W[1]
        ay = -qy * W[4] + qx * W[5]
        az = -qy * W[8] + qx * W[9]
      }
      // Donde la veta casi sale de la superficie (la testa de una pletina) no marca ninguna dirección: el reflejo vuelve poco a poco a ser redondo
      const cx = ay * nz - az * ny, cy = az * nx - ax * nz, cz = ax * ny - ay * nx, cl = Math.sqrt(cx * cx + cy * cy + cz * cz)
      const lean = Math.min(1, (cl / Math.max(1e-12, Math.sqrt(ax * ax + ay * ay + az * az)) - 0.01) / 0.09)
      if (lean > 0) {
        t1x = cx / cl
        t1y = cy / cl
        t1z = cz / cl
        surf[SURF.ANISOTROPY] *= lean * lean * (3 - 2 * lean)
      } else surf[SURF.ANISOTROPY] = 0
    } else surf[SURF.ANISOTROPY] = 0
    const t2x = ny * t1z - nz * t1y, t2y = nz * t1x - nx * t1z, t2z = nx * t1y - ny * t1x
    const lwx = wox * t1x + woy * t1y + woz * t1z, lwy = wox * t2x + woy * t2y + woz * t2z, lwz = wox * nx + woy * ny + woz * nz

    if (!covered) {
      covered = true
      RES[3] = 1
      RES[13] = obj + 1
      if (parts && obj >= 0) {
        const O = scene.objects[obj], a = fa[FACE.U], b = fa[FACE.V]
        firstTouch(surf, lwz, obj + 1, fa[FACE.SRC] - O.triStart, O.flip ? b : a, O.flip ? a : b, parts.materials[obj][scene.triSlot[fa[FACE.SRC]]], nx, ny, nz)
        if (parts.around > 0) {
          // Cuánto le tapan alrededor
          sample2D((pixel ^ 0x3ad8025f) >>> 0, sample, DIM.PIXEL, u2)
          const own = nx * fgx + ny * fgy + nz * fgz > 0, X = own ? nx : fgx, Y = own ? ny : fgy, Z = own ? nz : fgz, r = Math.sqrt(u2[0]), ph = 2 * Math.PI * u2[1], c = r * Math.cos(ph), s = r * Math.sin(ph), z = Math.sqrt(1 - u2[0]), k = Z > -0.99999 ? 1 / (1 + Z) : 0
          const ax = k ? 1 - X * X * k : 0, ay = k ? -X * Y * k : -1, az = k ? -X : 0, bx = Y * az - Z * ay, by = Z * ax - X * az, bz = X * ay - Y * ax, e = 1e-6 * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
          setAround(visibility(ctx, px + hox + fgx * e, py + hoy + fgy * e, pz + hoz + fgz * e, ax * c + bx * s + X * z, ay * c + by * s + Y * z, az * c + bz * s + Z * z, parts.around) ? lum(VIS[0], VIS[1], VIS[2]) : 0)
        }
      }
    }
    if (!aovDone) {
      // Guía del filtro de ruido: el primer punto que no es un espejo ni un vidrio pulido
      const mirror = surf[SURF.ROUGHNESS] < 0.2 && (surf[SURF.METALLIC] > 0.5 || surf[SURF.TRANSMISSION] > 0.5)
      if (!mirror || depth >= 3) {
        bsdfAlbedo(surf, lwz, a3)
        // Lo que brilla se guía por su luz: una pantalla encendida no es una cosa negra bajo un foco enorme (la exposición también lo mira)
        for (let c = 0; c < 3; c++) RES[4 + c] = 1 - (1 - Math.max(a3[c], Math.min(1, surf[SURF.ER + c]))) * AIR[c]
        aovDone = true
      } else if (depth === 0) RES[4] = RES[5] = RES[6] = 1
      if (aovDone && depth > 0 && crossed && dx * dx0 + dy * dy0 + dz * dz0 < BENT) {
        // Se ha torcido al cruzar un vidrio macizo: una gota, un vaso. Lo que se ve es el vidrio, no lo de detrás, que llega deshecho
        RES[4] = RES[5] = RES[6] = 1
      } else if (aovDone || depth === 0) {
        RES[7] = nx
        RES[8] = ny
        RES[9] = nz
        RES[10] = travelled
      }
    }

    // Luz propia
    if (surf[SURF.ER] > 0 || surf[SURF.EG] > 0 || surf[SURF.EB] > 0) {
      let w = 1
      if (lamps > 0 && !lastDelta && obj >= 0 && !scene.objects[obj].liquid && !scene.objects[obj].faint) {
        // Aquí también se llega apuntando: se reparte
        const d = through + tHit, ps = (shine(scene.objects[obj].slotMean, scene.triSlot[fa[FACE.SRC]] * SURF_SIZE) * lamps * d * d) / Math.max(1e-6, Math.abs(dx * gx + dy * gy + dz * gz))
        w = (lastPdf * lastPdf) / (lastPdf * lastPdf + ps * ps)
      }
      let cr = tr * surf[SURF.ER] * w, cg = tg * surf[SURF.EG] * w, cb = tb * surf[SURF.EB] * w
      if (depth >= 2 && through >= 0) {
        const l = lum(cr, cg, cb)
        if (l > scene.clamp) {
          const s = scene.clamp / l
          cr *= s
          cg *= s
          cb *= s
        }
      }
      give(ctx, cr, cg, cb)
      if (parts) creditGlow(cr, cg, cb)
    }

    const eps = 1e-6 * (1 + Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)))
    const dim = depth * DIM.PER_BOUNCE
    ctx.chosen = obj >= 0 && !!scene.objects[obj].chosen
    // ---- luz directa: de las luces, el entorno y lo que brilla, el sitio elegido por lo que daría aquí (aim.ts)
    // (en un vidrio limpio no hay nada que iluminar: se sigue como si no estuviera)
    const clear = glassy && surf[SURF.TRANSMISSION] >= 1 && surf[SURF.METALLIC] <= 0, tried0 = tried, lamps0 = lamps
    if (!clear) {
      tried = LIGHTS[depth ? 1 : 0]
      lamps = scene.glow ? GLOWS[depth ? 1 : 0] / scene.glow.total : 0
      spot[0] = px
      spot[1] = py
      spot[2] = pz
      spot[3] = nx
      spot[4] = ny
      spot[5] = nz
      spot[6] = fgx
      spot[7] = fgy
      spot[8] = fgz
      spot[9] = t1x
      spot[10] = t1y
      spot[11] = t1z
      spot[12] = t2x
      spot[13] = t2y
      spot[14] = t2z
      spot[15] = lwx
      spot[16] = lwy
      spot[17] = lwz
      if (lwz > 0 ? aim(ctx, spot, surf, thin, depth, pixel, sample, tr, tg, tb, aimed) : void chances(ctx, px, py, pz, tried)) {
        const wx = aimed[AIM.DX], wy = aimed[AIM.DY], wz = aimed[AIM.DZ], far = aimed[AIM.FAR], front = aimed[AIM.SIDE] > 0, pdf = aimed[AIM.PDF]
        const sx = front ? px + hox + fgx * eps : px - fgx * eps, sy = front ? py + hoy + fgy * eps : py - fgy * eps, sz = front ? pz + hoz + fgz * eps : pz - fgz * eps
        let V = true
        if (parts) aimedPart(surf, lwx, lwy, lwz, wx * t1x + wy * t1y + wz * t1z, wx * t2x + wy * t2y + wz * t2z, wx * nx + wy * ny + wz * nz, aimed[AIM.R], aimed[AIM.G], aimed[AIM.B])
        VIS[0] = VIS[1] = VIS[2] = 1
        if (aimed[AIM.SHADOW]) {
          V = visibility(ctx, sx, sy, sz, wx, wy, wz, far, !!scene.caustics && pdf !== 0 && pdf < SMALL, liquid < 0 ? solid : -1)
          if (V && haze) {
            const T = hazeClear(haze, sx, sy, sz, wx, wy, wz, far)
            VIS[0] *= T
            VIS[1] *= T
            VIS[2] *= T
          }
        }
        if (world === 1) {
          // Lo recoge algo que recoge sombras: con todo puesto y, si algo lo tapa, también sin ello
          if (!V) VIS[0] = VIS[1] = VIS[2] = 0
          const r = aimed[AIM.R], g = aimed[AIM.G], b = aimed[AIM.B], full = VIS[0] >= 1 && VIS[1] >= 1 && VIS[2] >= 1, vr = VIS[0], vg = VIS[1], vb = VIS[2], l = lum(r, g, b), cut = depth >= 1 && l > scene.clamp ? scene.clamp / l : 1, bare = full || !sight(ctx, sx, sy, sz, wx, wy, wz, far, RAY.SHADOW, true, shit) ? cut : 0
          caught(1, r * vr * cut, g * vg * cut, b * vb * cut, r * bare, g * bare, b * bare)
        } else if (V) addLight(ctx, aimed[AIM.R] * VIS[0], aimed[AIM.G] * VIS[1], aimed[AIM.B] * VIS[2], depth >= 1, 1, parts ? aimTo(leaving) : 0)
      }
    }

    // ---- por dónde sigue el camino
    const splits = glassy && !thin && surf[SURF.EXT] > 0 && surf[SURF.DISPERSION] > 0
    let hue = wave
    if (splits) {
      if (!hue) hue = WAVES.from + (WAVES.to - WAVES.from) * sample1D((pixel ^ 0x2b7e1516) >>> 0, sample, DIM.PIXEL)
      surf[SURF.IOR] = iorAt(surf[SURF.IOR], surf[SURF.DISPERSION], hue)
    }
    sample2D(pixel, sample, DIM.BSDF + dim, u2)
    if (!bsdfSample(surf, lwx, lwy, lwz, u2[0], u2[1], sample1D(pixel, sample, DIM.BSDF_LOBE + dim), thin, bs)) break
    if (!(glassy && bs[7] & BSDF_FLAG.TRANSMIT && !(bs[7] & BSDF_FLAG.SUBSURFACE) && surf[SURF.ROUGHNESS] <= SHEER_ROUGH)) sheer = false
    if (parts) turned(surf, lwx, lwy, lwz, bs, (bs[7] & BSDF_FLAG.TRANSMIT) !== 0, (bs[7] & BSDF_FLAG.SUBSURFACE) !== 0, leaving)
    dx = bs[0] * t1x + bs[1] * t2x + bs[2] * nx
    dy = bs[0] * t1y + bs[1] * t2y + bs[2] * ny
    dz = bs[0] * t1z + bs[1] * t2z + bs[2] * nz
    tr *= bs[3]
    tg *= bs[4]
    tb *= bs[5]
    if (splits && !wave && bs[7] & BSDF_FLAG.TRANSMIT && !(bs[6] > 0)) {
      wave = hue
      waveWeight(wave, a3)
      tr *= a3[0]
      tg *= a3[1]
      tb *= a3[2]
    }
    if (scene.caustics && dense && bs[7] & BSDF_FLAG.TRANSMIT && !(bs[6] > 0)) {
      // Con cáusticas, a lo que haya detrás de un vidrio macizo solo se llega así: la luz que encuentre cuenta entera (y sin
      // recortar: poca y muy viva es justo lo que se busca; −1 lo apunta)
      if (!lastDelta) through = -1
      lastPdf = 0
      lastDelta = true
    } else if (glassy && bs[7] & BSDF_FLAG.TRANSMIT && !(bs[6] > 0)) {
      // Cruza un vidrio: a efectos del reparto con la luz directa, sigue siendo el rayo del último rebote
      through += tHit
      tried = tried0
      lamps = lamps0
      if (!clear && !lastDelta) recall()
    } else {
      lastPdf = bs[6]
      lastDelta = !(bs[6] > 0)
      through = 0
      vx = px
      vy = py
      vz = pz
    }
    if (bs[7] & BSDF_FLAG.SUBSURFACE) {
      // Entra en el sólido
      inside = obj
      entered = walk
      medium(surf, scene.objects[obj].thin, a3, b3)
      ;[mr, mg, mb] = a3
      ;[ar, ag, ab] = b3
    }
    ray = bs[7] & BSDF_FLAG.TRANSMIT && !(bs[6] > 0) && !(bs[7] & BSDF_FLAG.SUBSURFACE) ? RAY.GLASS : bs[7] & (BSDF_FLAG.GLOSSY | BSDF_FLAG.SPECULAR) ? RAY.REFLECTION : RAY.DIFFUSE
    const spec = (bs[7] & BSDF_FLAG.SPECULAR) !== 0
    if (!spec) {
      specChain = false
      roughened = true
    }
    let out = dx * fgx + dy * fgy + dz * fgz
    if (out > 0 && !glassy && bs[7] & BSDF_FLAG.TRANSMIT) {
      // La normal suavizada decía «por detrás» y la cara dice «por delante»: se refleja en la cara
      dx -= 2 * out * fgx
      dy -= 2 * out * fgy
      dz -= 2 * out * fgz
      out = -out
    }
    if (out > 0) {
      ox = px + hox + fgx * eps
      oy = py + hoy + fgy * eps
      oz = pz + hoz + fgz * eps
    } else {
      // Atraviesa la superficie (vidrio): el siguiente tramo sale por el otro lado
      if (!(bs[7] & BSDF_FLAG.TRANSMIT)) break
      if (glassy && !thin) {
        crossed = true
        // Dentro de un vidrio con color la luz se va tiñendo; al salir, deja de hacerlo, si no hay un líquido al otro lado
        const wet = !weak && back && liquid >= 0
        sr = back ? (wet ? lr : 0) : surf[SURF.SIGMA_R]
        sg = back ? (wet ? lg : 0) : surf[SURF.SIGMA_G]
        sb = back ? (wet ? lb : 0) : surf[SURF.SIGMA_B]
        if (weak) (folds = 0), (liquid = back ? -1 : obj), (liquidIor = surf[SURF.IOR]), (lr = surf[SURF.SIGMA_R]), (lg = surf[SURF.SIGMA_G]), (lb = surf[SURF.SIGMA_B]), (murk = cloud)
        else (solid = back ? -1 : obj), (solidIor = own)
      }
      ox = px - fgx * eps
      oy = py - fgy * eps
      oz = pz - fgz * eps
    }
    depth++
    // Ruleta rusa: los caminos que ya aportan poco se cortan al azar (y los que siguen pesan más)
    if (depth >= 3) {
      let q = tr > tg ? (tr > tb ? tr : tb) : tg > tb ? tg : tb
      q = q < 0.05 ? 0.05 : q > 0.95 ? 0.95 : q
      if (sample1D(pixel, sample, DIM.HASH + 20 + depth) >= q) break
      tr /= q
      tg /= q
      tb /= q
    }
    if (!(tr + tg + tb > 0)) break
  }
}

/** Traza las muestras [s0, s1) de cada píxel del rectángulo [x0, x1) × [y0, y1) y las suma en la película. */
export function traceTile(context: TraceContext, film: Film, x0: number, y0: number, x1: number, y1: number, s0: number, s1: number): void {
  const ctx = context as Ctx
  const scene = ctx.scene, cam = scene.camera, W = scene.width, H = scene.height, moving = !!scene.motion, cx = cam.crop?.x ?? 0, cy = cam.crop?.y ?? 0, [wide, corner] = scene.spot ?? [W, 0], { ended } = film
  let ex = cam.eye[0], ey = cam.eye[1], ez = cam.eye[2]
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = y * W + x
      if (ended && ended[i]) continue
      const pixel = (corner + y * wide + x + Math.imul(scene.seed, 0x9e3779b1)) | 0
      for (let s = s0; s < s1; s++) {
        if (moving) {
          // El instante de esta muestra, repartido por igual entre las del píxel
          openAt(scene, sample1D((pixel ^ 0x51633e2d) >>> 0, s, DIM.PIXEL))
          ex = cam.eye[0]
          ey = cam.eye[1]
          ez = cam.eye[2]
        }
        sample2D(pixel, s, DIM.PIXEL, u2)
        const u = ((x + insidePixel(u2[0])) / W) * 2 - 1 + cx, v = 1 - ((y + insidePixel(u2[1])) / H) * 2 + cy
        // A dónde se desvía el píxel desde el centro de la imagen: el rayo o, en ortográfica, el sitio del que sale
        let px = cam.tanX * u, py = cam.tanY * v
        if (cam.bend) {
          const k = unbent(cam.bend, px * px + py * py)
          px *= k
          py *= k
        }
        const sx = cam.right[0] * px + cam.up[0] * py, sy = cam.right[1] * px + cam.up[1] * py, sz = cam.right[2] * px + cam.up[2] * py
        let dx = cam.forward[0], dy = cam.forward[1], dz = cam.forward[2], ox = ex, oy = ey, oz = ez
        if (cam.ortho) {
          ox += sx
          oy += sy
          oz += sz
        } else {
          dx += sx
          dy += sy
          dz += sz
          const l = Math.sqrt(dx * dx + dy * dy + dz * dz)
          dx /= l
          dy /= l
          dz /= l
        }
        if (cam.round) {
          const across = u * cam.tanX * Math.PI, up = (v * cam.tanY * Math.PI) / 2, a = Math.cos(up) * Math.cos(across), b = Math.cos(up) * Math.sin(across), c = Math.sin(up)
          dx = cam.forward[0] * a + cam.right[0] * b + cam.up[0] * c
          dy = cam.forward[1] * a + cam.right[1] * b + cam.up[1] * c
          dz = cam.forward[2] * a + cam.right[2] * b + cam.up[2] * c
        }
        if (cam.texels) {
          const T = cam.texels, o = i * TEXEL, nx = T[o + 3], ny = T[o + 4], nz = T[o + 5]
          if (!(nx * nx + ny * ny + nz * nz > 0)) continue
          const a = insidePixel(u2[0]) - 0.5, b = insidePixel(u2[1]) - 0.5
          ox = T[o] + T[o + 6] * a + T[o + 9] * b
          oy = T[o + 1] + T[o + 7] * a + T[o + 10] * b
          oz = T[o + 2] + T[o + 8] * a + T[o + 11] * b
          const lift = 2e-5 + 4e-6 * Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz))
          ox += nx * lift
          oy += ny * lift
          oz += nz * lift
          dx = -nx
          dy = -ny
          dz = -nz
        }
        if (cam.lensR > 0) {
          // Lente con tamaño: todos los rayos del píxel se cruzan en el plano de enfoque
          sample2D((pixel ^ 0x2f6e2b1) >>> 0, s, DIM.PIXEL, u2)
          lensPoint(u2[0], u2[1], cam.blades, u2)
          const t = cam.focusD / (dx * cam.forward[0] + dy * cam.forward[1] + dz * cam.forward[2])
          const lx = u2[0] * cam.lensR, ly = u2[1] * cam.lensR
          ox += cam.right[0] * lx + cam.up[0] * ly
          oy += cam.right[1] * lx + cam.up[1] * ly
          oz += cam.right[2] * lx + cam.up[2] * ly
          dx = ex + dx * t - ox
          dy = ey + dy * t - oy
          dz = ez + dz * t - oz
          const k = Math.sqrt(dx * dx + dy * dy + dz * dz)
          dx /= k
          dy /= k
          dz /= k
        }
        tracePath(ctx, pixel, s, ox, oy, oz, dx, dy, dz)
        const r = RES[0], g = RES[1], b = RES[2], onFloor = RES[12] === 2
        // Con aire por medio puede llegar luz de una muestra que no tapa nada: cuenta igual
        if (!onFloor && (RES[3] > 0 || RES[14] > 0 || r + g + b > 0)) {
          film.alpha[i] += RES[3]
          // Una muestra rota (NaN o infinito) no debe estropear el píxel: cuenta como negra
          if (r === r && g === g && b === b && r + g + b < 1e30) {
            const c = s & 1 ? film.colorB : film.colorA
            c[i * 3] += r
            c[i * 3 + 1] += g
            c[i * 3 + 2] += b
            const lm = lum(r, g, b)
            film.lum2[i] += lm * lm
          }
          film.albedo[i * 3] += RES[4]
          film.albedo[i * 3 + 1] += RES[5]
          film.albedo[i * 3 + 2] += RES[6]
          film.normal[i * 3] += RES[7]
          film.normal[i * 3 + 1] += RES[8]
          film.normal[i * 3 + 2] += RES[9]
          film.depth[i] += RES[10]
          if (s === 0) film.objId[i] = RES[13]
          if (film.parts && !world) tally(film.parts, i * PART_STRIDE, r === r && g === g && b === b && r + g + b < 1e30)
        }
        if (film.seen) {
          const o = i * SEEN_STRIDE, k = RES[3] < 1 ? 1 - RES[3] : 0, sr = RES[14] ? RES[15] : k, sg = RES[14] ? RES[16] : k, sb = RES[14] ? RES[17] : k
          film.seen[o + 1] += sr
          film.seen[o + 2] += sg
          film.seen[o + 3] += sb
          if (RES[12] > 0) film.seen[o] += lum(sr, sg, sb)
        }
        if (RES[3] < 1) {
          // El fondo: con aire por medio, solo la parte que no tapa
          const left = 1 - RES[3]
          if (RES[12] > 0) for (let c = 0; c < 3; c++) {
            film.shadowNum[i * 3 + c] += LIT[c] + (onFloor && r + g + b < 1e30 ? RES[c] : 0)
            film.shadowDen[i * 3 + c] += LIT[3 + c]
          }
          if (film.bg) {
            skyFrom(scene.aerial, ctx.env, cam.eye[0], cam.eye[1], cam.eye[2], dx, dy, dz, bgl)
            film.bg[i * 3] += bgl[0] * left
            film.bg[i * 3 + 1] += bgl[1] * left
            film.bg[i * 3 + 2] += bgl[2] * left
          }
        }
      }
    }
  setFootprint(0)
}
