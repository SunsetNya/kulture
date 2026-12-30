// El entorno: lo que rodea a la escena, la ilumina y se ve en los reflejos. Puede ser una fórmula (estudio, cúpula suave,
// degradado) o una imagen esférica (el cielo físico de sky.ts o una foto HDR). Como buena parte de la luz viene de aquí,
// se muestrea por importancia: una tabla de luminancia dice hacia dónde merece la pena lanzar rayos.
// Kulture es Z arriba y −Y es el frente: «delante» de la escena queda hacia −Y.

import { nightSky } from "./night.ts"
import { hexToLinear } from "../tex/color.ts"
import type { Environment } from "../core/scene.ts"
import { type EnvData, type EnvMap, type Veil, LS } from "./types.ts"
import { unpackRGB } from "./hdr.ts"

const PI = Math.PI
// aux: [0] cos del giro, [1] sin, [2] fuerza, [3] preset (0 studio, 1 soft, 2 cielo simple, 3 color, 4 imagen), [4..12] top, horizon, bottom
const PRESET: Record<string, number> = { studio: 0, soft: 1, sky: 2, color: 3 }

const smooth = (lo: number, hi: number, v: number): number => {
  const t = (v - lo) / (hi - lo)
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}

/** Caja de luz rectangular de bordes suaves centrada en la dirección c, con ejes t1 y t2 (proyección gnomónica). */
function softbox(x: number, y: number, z: number, cx: number, cy: number, cz: number, ux: number, uy: number, uz: number, halfU: number, halfV: number): number {
  const d = x * cx + y * cy + z * cz
  if (d <= 0.05) return 0
  // v = c × u
  const vx = cy * uz - cz * uy, vy = cz * ux - cx * uz, vz = cx * uy - cy * ux
  const a = Math.abs((x * ux + y * uy + z * uz) / d), b = Math.abs((x * vx + y * vy + z * vz) / d)
  return (1 - smooth(halfU * 0.8, halfU * 1.2, a)) * (1 - smooth(halfV * 0.8, halfV * 1.2, b))
}

// Cajas de luz del estudio: dirección del centro, eje horizontal, semitamaños (tangente) y radiancia.
// Principal: arriba, a la izquierda y por delante. Relleno: a la derecha, más débil. Tira cenital. Contra: detrás.
// Niveles elegidos para que, con fuerza 1, un plano que mira hacia arriba reciba unos 3 W/m² (un blanco mate ≈ 1).
const n3 = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z)
  return [x / l, y / l, z / l]
}
export const BOXES: { c: [number, number, number]; u: [number, number, number]; hu: number; hv: number; L: number }[] = [
  { c: n3(-0.62, -0.55, 0.56), u: n3(0.66, -0.75, 0), hu: 0.5, hv: 0.36, L: 3.6 },
  { c: n3(0.8, -0.42, 0.3), u: n3(0.46, 0.89, 0), hu: 0.42, hv: 0.6, L: 0.8 },
  { c: n3(0, 0.05, 1), u: n3(1, 0, 0), hu: 0.9, hv: 0.22, L: 1.5 },
  { c: n3(0.25, 0.85, 0.46), u: n3(0.96, -0.28, 0), hu: 0.3, hv: 0.5, L: 2 },
]

/** Radiancia del preset en una dirección unitaria ya girada (sin fuerza). */
function presetRadiance(aux: Float64Array, x: number, y: number, z: number, out: Float64Array, o: number): void {
  const preset = aux[3]
  if (preset === 0) {
    // Estudio: cúpula gris neutra, más clara arriba, con suelo oscuro; encima, las cajas de luz
    let g = z >= 0 ? 0.07 + 0.09 * z : 0.07 + 0.035 * z
    for (let i = 0; i < BOXES.length; i++) {
      const b = BOXES[i]
      g += b.L * softbox(x, y, z, b.c[0], b.c[1], b.c[2], b.u[0], b.u[1], b.u[2], b.hu, b.hv)
    }
    out[o] = g
    out[o + 1] = g
    out[o + 2] = g * 1.02
  } else if (preset === 1) {
    // Suave: cúpula casi uniforme; luz envolvente sin sombras marcadas
    const g = z >= 0 ? 0.62 + 0.4 * z : 0.62 + 0.32 * z
    out[o] = g
    out[o + 1] = g
    out[o + 2] = g
  } else if (preset === 2) {
    // Cielo de exterior: azul que aclara hacia el horizonte; suelo pardo. El sol es una luz aparte.
    if (z >= 0) {
      const t = Math.pow(1 - z, 3)
      out[o] = 0.32 + (1.05 - 0.32) * t
      out[o + 1] = 0.52 + (1.1 - 0.52) * t
      out[o + 2] = 1.0 + (1.2 - 1.0) * t
    } else {
      const t = smooth(0, 0.15, -z)
      out[o] = 1.05 + (0.2 - 1.05) * t
      out[o + 1] = 1.1 + (0.17 - 1.1) * t
      out[o + 2] = 1.2 + (0.14 - 1.2) * t
    }
  } else {
    // Degradado propio: suelo → horizonte → cielo
    const t = Math.sqrt(z < 0 ? -z : z), k = z >= 0 ? 4 : 10
    out[o] = aux[7] + (aux[k] - aux[7]) * t
    out[o + 1] = aux[8] + (aux[k + 1] - aux[8]) * t
    out[o + 2] = aux[9] + (aux[k + 2] - aux[9]) * t
  }
}

const px4 = new Float64Array(3)
/** Color de la imagen esférica en una dirección unitaria, interpolado entre los cuatro píxeles vecinos. */
export function mapRadiance(m: EnvMap, x: number, y: number, z: number, out: Float64Array, o: number, data = m.data): void {
  const W = m.width, H = m.height
  const u = (Math.atan2(y, x) / (2 * PI)) * W - 0.5
  let v: number
  if (m.kind === 1) {
    const s = Math.sqrt((2 * Math.asin(Math.min(1, z < 0 ? -z : z))) / PI)
    v = (0.5 - (z < 0 ? -0.5 : 0.5) * s) * H - 0.5
  } else v = (Math.acos(z > 1 ? 1 : z < -1 ? -1 : z) / PI) * H - 0.5
  if (v < 0) v = 0
  let i0 = Math.floor(u), j0 = Math.floor(v)
  if (j0 > H - 2) j0 = H - 2
  const fu = u - i0, fv = v - j0 > 1 ? 1 : v - j0
  i0 = ((i0 % W) + W) % W
  const i1 = i0 + 1 === W ? 0 : i0 + 1
  let r = 0, g = 0, b = 0
  for (let k = 0; k < 4; k++) {
    const w = (k & 1 ? fu : 1 - fu) * (k & 2 ? fv : 1 - fv)
    unpackRGB(data[(j0 + (k >> 1)) * W + (k & 1 ? i1 : i0)], px4)
    r += px4[0] * w
    g += px4[1] * w
    b += px4[2] * w
  }
  out[o] = r
  out[o + 1] = g
  out[o + 2] = b
}

/** Radiancia lineal del entorno en una dirección unitaria del mundo, con su fuerza y su giro. */
export function envRadiance(env: EnvData, dx: number, dy: number, dz: number, out: Float64Array, o = 0): void {
  const a = env.aux
  // Girar el entorno +θ equivale a mirar la fórmula en la dirección girada −θ
  const x = a[0] * dx + a[1] * dy, y = -a[1] * dx + a[0] * dy
  if (env.map) mapRadiance(env.map, x, y, dz, out, o)
  else presetRadiance(a, x, y, dz, out, o)
  out[o] *= a[2]
  out[o + 1] *= a[2]
  out[o + 2] *= a[2]
}

const over = new Float64Array(3), sky3 = new Float64Array(3)
/** Lo que tapan las nubes altas en una dirección de su cielo. */
function veilAt(v: Veil, x: number, y: number, z: number): number {
  const W = v.width, H = v.height, u = (Math.atan2(y, x) / (2 * PI)) * W - 0.5
  let t = (Math.asin(z > 1 ? 1 : z) / (PI / 2)) * H - 0.5
  t = t < 0 ? 0 : t > H - 1.001 ? H - 1.001 : t
  const i = Math.floor(u), j = Math.floor(t), fu = u - i, fv = t - j, i0 = ((i % W) + W) % W, i1 = i0 + 1 === W ? 0 : i0 + 1, a = j * W, b = a + W, C = v.cover
  const k = ((C[a + i0] * (1 - fu) + C[a + i1] * fu) * (1 - fv) + (C[b + i0] * (1 - fu) + C[b + i1] * fu) * fv) / 255
  return k * k
}
/** Como envRadiance, para lo que se mira de frente o en un espejo: con las nubes altas en todo su detalle. */
export function envSeen(env: EnvData, dx: number, dy: number, dz: number, out: Float64Array, o = 0): void {
  const v = env.map?.veil, N = env.map?.night
  if (dz <= 0 || (!v && !N)) return envRadiance(env, dx, dy, dz, out, o)
  if (!v) {
    envRadiance(env, dx, dy, dz, out, o)
    const a = env.aux
    sky3[0] = sky3[1] = sky3[2] = 0
    nightSky(N!, a[0] * dx + a[1] * dy, -a[1] * dx + a[0] * dy, dz, env.pixel, 1, sky3)
    for (let c = 0; c < 3; c++) out[o + c] += sky3[c] * a[2]
    return
  }
  const a = env.aux, x = a[0] * dx + a[1] * dy, y = -a[1] * dx + a[0] * dy, k = veilAt(v, x, y, dz)
  mapRadiance(env.map!, x, y, dz, out, o, v.clear)
  if (k > 0) mapRadiance(env.map!, x, y, dz, over, 0, v.cloud)
  for (let c = 0; c < 3; c++) out[o + c] += k > 0 ? (over[c] - out[o + c]) * k : 0
  if (N) nightSky(N, x, y, dz, env.pixel, 1 - k, out, o)
  for (let c = 0; c < 3; c++) out[o + c] *= a[2]
}

const tmp = new Float64Array(3)
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** Prepara el entorno: constantes y tabla de importancia (luminancia · sin θ). `map`: su imagen, si es de imagen. Sin `tables`, solo para leer su color. */
export function makeEnv(e: Environment, map: EnvMap | null = null, tables = true, pixel = 5e-4): EnvData {
  const aux = new Float64Array(13)
  const r = (e.rotation * PI) / 180
  aux[0] = Math.cos(r)
  aux[1] = Math.sin(r)
  aux[2] = e.strength
  aux[3] = map ? 4 : PRESET[e.preset] ?? 0
  hexToLinear(e.top, aux, 4)
  hexToLinear(e.horizon, aux, 7)
  hexToLinear(e.bottom, aux, 10)
  // Una foto puede llevar una lámpara de pocos píxeles: su tabla es tan fina como ella (hasta 1024 × 512), y cada celda
  // suma todos los suyos. La tabla se hace en el espacio del mundo, con el giro ya dado
  const photo = !!map && map.kind === 0
  const fine = photo ? Math.max(1, Math.ceil(map!.width / 1024)) : 1
  const W = photo ? Math.max(16, Math.floor(map!.width / fine)) : 128, H = photo ? Math.max(8, Math.floor(map!.height / fine)) : 64
  const env: EnvData = { settings: e, map, width: W, height: H, marginal: new Float32Array(H + 1), conditional: new Float32Array(H * (W + 1)), power: 0, aux, pixel }
  if (!tables) return env
  let total = 0, flux = 0
  const n = photo ? fine : 1
  for (let j = 0; j < H; j++) {
    const st0 = Math.sin(((j + 0.5) / H) * PI)
    let row = 0
    for (let i = 0; i < W; i++) {
      let l = 0
      for (let b = 0; b < n; b++) {
        const theta = ((j + (b + 0.5) / n) / H) * PI, st = Math.sin(theta), ct = Math.cos(theta)
        for (let a = 0; a < n; a++) {
          const phi = ((i + (a + 0.5) / n) / W) * 2 * PI
          envRadiance(env, st * Math.cos(phi), st * Math.sin(phi), ct, tmp)
          l += lum(tmp[0], tmp[1], tmp[2])
        }
      }
      l /= n * n
      // El mínimo garantiza que cualquier dirección se pueda muestrear
      row += (l + 1e-4) * st0
      flux += l * st0
      env.conditional[j * (W + 1) + i + 1] = row
    }
    for (let i = 1; i <= W; i++) env.conditional[j * (W + 1) + i] /= row
    total += row
    env.marginal[j + 1] = total
  }
  for (let j = 1; j <= H; j++) env.marginal[j] /= total
  // Irradiancia que recibiría de media una superficie: radiancia media · π
  env.power = (flux / (W * H)) * ((2 * PI * PI) / (4 * PI)) * PI
  return env
}

/** Lo que deja en el suelo cada imagen de entorno, a fuerza 1: girarla no lo cambia. */
const OPEN = new WeakMap<EnvMap, [number, number, number]>()
/** La luz que el entorno deja en un suelo sin nada encima, por canal. */
export function envOnGround(env: EnvData): [number, number, number] {
  const k = env.aux[2], kept = env.map && OPEN.get(env.map), sum: [number, number, number] = [0, 0, 0]
  if (kept) return [kept[0] * k, kept[1] * k, kept[2] * k]
  if (!(k > 0)) return sum
  // Como la tabla: cada celda lee todos sus píxeles, que una lámpara puede caber en uno
  const n = env.map?.kind === 0 ? Math.max(1, Math.ceil(env.map.width / 1024)) : 1, W = env.width * n, H = env.height * n
  for (let j = 0; j < H / 2; j++) {
    const theta = ((j + 0.5) / H) * PI, st = Math.sin(theta), ct = Math.cos(theta), w = ((st * ct * PI) / H) * ((2 * PI) / W)
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * 2 * PI
      envRadiance(env, st * Math.cos(phi), st * Math.sin(phi), ct, tmp)
      for (let c = 0; c < 3; c++) sum[c] += tmp[c] * w
    }
  }
  if (env.map) OPEN.set(env.map, [sum[0] / k, sum[1] / k, sum[2] / k])
  return sum
}

function findCdf(cdf: Float32Array, base: number, n: number, u: number): number {
  let lo = 0, hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cdf[base + mid] <= u) lo = mid
    else hi = mid
  }
  return lo
}

/** Densidad (por ángulo sólido) con que sampleEnv elige una dirección. */
export function envPdf(env: EnvData, dx: number, dy: number, dz: number): number {
  const W = env.width, H = env.height
  const theta = Math.acos(dz > 1 ? 1 : dz < -1 ? -1 : dz)
  let phi = Math.atan2(dy, dx)
  if (phi < 0) phi += 2 * PI
  let j = Math.floor((theta / PI) * H), i = Math.floor((phi / (2 * PI)) * W)
  if (j >= H) j = H - 1
  if (i >= W) i = W - 1
  const st = Math.sin(theta)
  if (!(st > 1e-9)) return 0
  const pv = env.marginal[j + 1] - env.marginal[j]
  const pu = env.conditional[j * (W + 1) + i + 1] - env.conditional[j * (W + 1) + i]
  return (pv * pu * W * H) / (2 * PI * PI * st)
}

/** Elige una dirección del entorno por importancia. Escribe en out (LS): dirección, radiancia y pdf. */
export function sampleEnv(env: EnvData, u1: number, u2: number, out: Float64Array): void {
  const W = env.width, H = env.height
  const j = findCdf(env.marginal, 0, H, u1)
  const m0 = env.marginal[j], m1 = env.marginal[j + 1]
  const fv = m1 > m0 ? (u1 - m0) / (m1 - m0) : 0.5
  const base = j * (W + 1)
  const i = findCdf(env.conditional, base, W, u2)
  const c0 = env.conditional[base + i], c1 = env.conditional[base + i + 1]
  const fu = c1 > c0 ? (u2 - c0) / (c1 - c0) : 0.5
  const theta = ((j + fv) / H) * PI, phi = ((i + fu) / W) * 2 * PI
  const st = Math.sin(theta)
  const dx = st * Math.cos(phi), dy = st * Math.sin(phi), dz = Math.cos(theta)
  out[LS.DX] = dx
  out[LS.DY] = dy
  out[LS.DZ] = dz
  out[LS.DIST] = Infinity
  envRadiance(env, dx, dy, dz, out, LS.R)
  out[LS.PDF] = st > 1e-9 ? ((m1 - m0) * (c1 - c0) * W * H) / (2 * PI * PI * st) : 0
}

/**
 * El entorno como imagen equirectangular para el visor (three.js, que es Y arriba). RGBA float32 lineal, alfa 1.
 * Píxel (i, j): lon = ((i + 0.5)/w − 0.5)·2π, lat = ((j + 0.5)/h − 0.5)·π (la fila 0 es el nadir);
 * dirección de three = (cos lat·cos lon, sin lat, cos lat·sin lon) → dirección de Kulture = (x, −z, y).
 */
export function envEquirect(e: Environment, w: number, h: number, map: EnvMap | null = null): Float32Array {
  const env = makeEnv(e, map)
  const out = new Float32Array(w * h * 4)
  for (let j = 0; j < h; j++) {
    const lat = ((j + 0.5) / h - 0.5) * PI
    const cl = Math.cos(lat), sl = Math.sin(lat)
    for (let i = 0; i < w; i++) {
      const lon = ((i + 0.5) / w - 0.5) * 2 * PI
      const tx = cl * Math.cos(lon), ty = sl, tz = cl * Math.sin(lon)
      envRadiance(env, tx, -tz, ty, tmp)
      const o = (j * w + i) * 4
      out[o] = tmp[0]
      out[o + 1] = tmp[1]
      out[o + 2] = tmp[2]
      out[o + 3] = 1
    }
  }
  return out
}
