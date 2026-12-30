// El material físico del trazador: cómo rebota la luz en una superficie con los parámetros de glTF (color base,
// metal, rugosidad), más vidrio, barniz, pelusilla, láminas translúcidas, reflejo alargado y difuso rugoso. Conserva la energía: un blanco no devuelve más luz de la que recibe (ni menos:
// los metales rugosos no se oscurecen), que es lo que falla en la suma ingenua de difuso + GGX.
// Direcciones en el marco de sombreado local (z = normal). Fórmulas y convenios: ver src/render/types.ts.

import { SURF } from "../tex/types.ts"
import { filmReflectance } from "./thinfilm.ts"
import { BSDF_FLAG } from "./types.ts"
import { fresnel } from "./fresnel.ts"
import { strandAim, strandEval, strandLook } from "./strand.ts"

const PI = Math.PI
const N = 32
// Tablas A y B en (cos del ángulo de vista, rugosidad): la energía del lóbulo especular con F0 = 0 y con F0 = 1
const TA = new Float32Array(N * N), TB = new Float32Array(N * N)
// Un dieléctrico no refleja como dice la aproximación de Schlick, que con un plástico (1,5) se queda un 7 % corta: se usa la fórmula exacta. Como la
// de Schlick, va de lo que devuelve de frente a 1, pero por otro camino según su índice. TD es la B de ese camino, una tabla por índice
const IORS = [1.02, 1.1, 1.2, 1.33, 1.5, 1.7, 2, 2.5, 3.5], TD = new Float32Array(N * N * IORS.length)


const lambda = (mu: number, a2: number): number => {
  const m2 = mu * mu
  return (-1 + Math.sqrt(1 + (a2 * (1 - m2)) / m2)) / 2
}

const H = new Float64Array(3)
/** Normal de microfaceta visible desde v (VNDF de Heitz 2018). v con z > 0. Escribe en H. */
function sampleVNDF(vx: number, vy: number, vz: number, alpha: number, u1: number, u2: number): void {
  let hx = alpha * vx, hy = alpha * vy, hz = vz
  let l = Math.sqrt(hx * hx + hy * hy + hz * hz)
  hx /= l
  hy /= l
  hz /= l
  const lensq = hx * hx + hy * hy
  let t1x = 1, t1y = 0
  if (lensq > 1e-14) {
    const inv = 1 / Math.sqrt(lensq)
    t1x = -hy * inv
    t1y = hx * inv
  }
  const t2x = -hz * t1y, t2y = hz * t1x, t2z = hx * t1y - hy * t1x
  const r = Math.sqrt(u1), phi = 2 * PI * u2
  const a = r * Math.cos(phi)
  let b = r * Math.sin(phi)
  const s = 0.5 * (1 + hz)
  b = (1 - s) * Math.sqrt(1 - a * a) + s * b
  const c = Math.sqrt(Math.max(0, 1 - a * a - b * b))
  const nx = a * t1x + b * t2x + c * hx, ny = a * t1y + b * t2y + c * hy, nz = b * t2z + c * hz
  hx = alpha * nx
  hy = alpha * ny
  hz = nz > 0 ? nz : 0
  l = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1
  H[0] = hx / l
  H[1] = hy / l
  H[2] = hz / l
}

/** Lo mismo con rugosidades distintas en x e y. */
function sampleVNDF2(vx: number, vy: number, vz: number, ax: number, ay: number, u1: number, u2: number): void {
  if (ax === ay) return sampleVNDF(vx, vy, vz, ax, u1, u2)
  // Estirar la dirección equivale a trabajar con una superficie de rugosidad 1 y deshacerlo en la normal
  sampleVNDF(ax * vx, ay * vy, vz, 1, u1, u2)
  const hx = ax * H[0], hy = ay * H[1], hz = H[2], l = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1
  H[0] = hx / l
  H[1] = hy / l
  H[2] = hz / l
}

// Las tablas se calculan una vez al cargar, con una secuencia fija (sin azar): unos milisegundos
{
  const S = 192, L = 512
  // El camino de cada índice, de una vez: hacen falta millones
  const way = IORS.map((n) => { const f0 = ((n - 1) / (n + 1)) ** 2; return Float32Array.from({ length: L + 1 }, (_, i) => (fresnel(i / L, n) - f0) / (1 - f0)) }), D = new Float64Array(IORS.length)
  for (let j = 0; j < N; j++) {
    // Los nodos de la tabla caen justo en los extremos (rugosidad 0 y 1, coseno 1): ahí no hay que extrapolar
    const rough = j / (N - 1)
    const alpha = Math.max(rough * rough, 0.002), a2 = alpha * alpha
    for (let i = 0; i < N; i++) {
      const mu = (i + 1) / N
      const vx = Math.sqrt(1 - mu * mu), vz = mu
      let A = 0, B = 0
      D.fill(0)
      for (let k = 0; k < S; k++) {
        // Hammersley
        let bits = k, rev = 0
        for (let q = 0; q < 16; q++) {
          rev = (rev << 1) | (bits & 1)
          bits >>= 1
        }
        sampleVNDF(vx, 0, vz, alpha, (k + 0.5) / S, rev / 65536)
        const vh = vx * H[0] + vz * H[2]
        const lz = 2 * vh * H[2] - vz
        if (lz <= 0 || vh <= 0) continue
        const w = (1 + lambda(vz, a2)) / (1 + lambda(vz, a2) + lambda(lz, a2))
        const fc = Math.pow(1 - vh, 5)
        A += w * (1 - fc)
        B += w * fc
        const at = Math.min(1, vh) * L, i0 = Math.min(L - 1, Math.floor(at)), u = at - i0
        for (let n = 0; n < IORS.length; n++) D[n] += w * (way[n][i0] * (1 - u) + way[n][i0 + 1] * u)
      }
      TA[j * N + i] = A / S
      TB[j * N + i] = B / S
      for (let n = 0; n < IORS.length; n++) TD[(n * N + j) * N + i] = D[n] / S
    }
  }
}

// Un vidrio esmerilado pierde luz si solo se cuenta un rebote entre sus asperezas: con rugosidad 0,5, hasta una quinta parte; con 1, más de la mitad.
// Aquí está lo que queda en (coseno, rugosidad), por índice y por cara, entrando o saliendo; al muestrear se divide por ello
const NG = 16, GIORS = [1.1, 1.33, 1.5, 1.8, 2.42]
let TG: Float32Array | null = null
/** Se calcula la primera vez que hace falta: unas centésimas de segundo. */
export function glassTable(): Float32Array {
  if (TG) return TG
  const S = 128, t = new Float32Array(NG * NG * GIORS.length * 2)
  GIORS.forEach((ior, n) => { for (let side = 0; side < 2; side++) for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) {
    const alpha = Math.max((j / (NG - 1)) ** 2, 0.002), a2 = alpha * alpha, mu = (i + 1) / NG, vx = Math.sqrt(1 - mu * mu), eta = side ? ior : 1 / ior, lv = lambda(mu, a2)
    let sum = 0
    for (let k = 0; k < S; k++) {
      let bits = k, rev = 0
      for (let q = 0; q < 16; q++) (rev = (rev << 1) | (bits & 1)), (bits >>= 1)
      sampleVNDF(vx, 0, mu, alpha, (k + 0.5) / S, rev / 65536)
      const c = vx * H[0] + mu * H[2]
      if (!(c > 0)) continue
      const s2 = eta * eta * (1 - c * c), ct = s2 < 1 ? Math.sqrt(1 - s2) : 0, F = s2 < 1 ? (((eta * c - ct) / (eta * c + ct)) ** 2 + ((c - eta * ct) / (c + eta * ct)) ** 2) / 2 : 1, up = 2 * c * H[2] - mu, down = eta * mu - (eta * c - ct) * H[2]
      if (up > 1e-6) sum += (F * (1 + lv)) / (1 + lv + lambda(up, a2))
      if (s2 < 1 && down > 1e-6) sum += ((1 - F) * (1 + lv)) / (1 + lv + lambda(down, a2))
    }
    t[((n * 2 + side) * NG + j) * NG + i] = sum / S
  } })
  return (TG = t)
}
/** Lo que queda de la luz al cruzar o reflejar en un vidrio rugoso. */
function glassKeeps(mu: number, rough: number, ior: number, inside: boolean): number {
  const t = TG ?? glassTable()
  let n = 0
  while (n < GIORS.length - 2 && GIORS[n + 1] < ior) n++
  const w = Math.min(1, Math.max(0, (ior - GIORS[n]) / (GIORS[n + 1] - GIORS[n]))), x = Math.min(NG - 1, Math.max(0, mu * NG - 1)), y = Math.min(NG - 1, Math.max(0, rough * (NG - 1))), x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(NG - 1, x0 + 1), y1 = Math.min(NG - 1, y0 + 1), fx = x - x0, fy = y - y0
  const at = (k: number): number => { const o = (k * 2 + (inside ? 1 : 0)) * NG * NG; return (t[o + y0 * NG + x0] * (1 - fx) + t[o + y0 * NG + x1] * fx) * (1 - fy) + (t[o + y1 * NG + x0] * (1 - fx) + t[o + y1 * NG + x1] * fx) * fy }
  return at(n) * (1 - w) + at(n + 1) * w
}

/** Las de los dieléctricos, una tras otra, para la GPU. */
export const dielectricTable = (): Float32Array => TD.slice()

/** Las tablas A y B intercaladas (A, B, A, B…), para subirlas a la GPU. */
export function ggxTable(): Float32Array {
  const out = new Float32Array(N * N * 2)
  for (let i = 0; i < N * N; i++) {
    out[i * 2] = TA[i]
    out[i * 2 + 1] = TB[i]
  }
  return out
}

const AB = new Float64Array(2)
/** A y B interpolados en (cosO, roughness). Escribe en AB. */
function lookupAB(cosO: number, rough: number): void {
  let x = cosO * N - 1, y = rough * (N - 1)
  if (x < 0) x = 0
  if (x > N - 1) x = N - 1
  if (y < 0) y = 0
  if (y > N - 1) y = N - 1
  const x0 = Math.floor(x), y0 = Math.floor(y)
  const x1 = x0 < N - 1 ? x0 + 1 : x0, y1 = y0 < N - 1 ? y0 + 1 : y0
  const fx = x - x0, fy = y - y0
  const i00 = y0 * N + x0, i10 = y0 * N + x1, i01 = y1 * N + x0, i11 = y1 * N + x1
  AB[0] = (TA[i00] * (1 - fx) + TA[i10] * fx) * (1 - fy) + (TA[i01] * (1 - fx) + TA[i11] * fx) * fy
  AB[1] = (TB[i00] * (1 - fx) + TB[i10] * fx) * (1 - fy) + (TB[i01] * (1 - fx) + TB[i11] * fx) * fy
}

/** La energía del lóbulo de un dieléctrico, sin compensar. Llamar antes a lookupAB con lo mismo. */
function dielectric(cosO: number, rough: number, ior: number): number {
  let n = 0
  while (n < IORS.length - 2 && IORS[n + 1] < ior) n++
  const t = Math.min(1, Math.max(0, (ior - IORS[n]) / (IORS[n + 1] - IORS[n]))), x = Math.min(N - 1, Math.max(0, cosO * N - 1)), y = Math.min(N - 1, Math.max(0, rough * (N - 1))), x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1), fx = x - x0, fy = y - y0
  const at = (k: number): number => { const o = k * N * N; return (TD[o + y0 * N + x0] * (1 - fx) + TD[o + y0 * N + x1] * fx) * (1 - fy) + (TD[o + y1 * N + x0] * (1 - fx) + TD[o + y1 * N + x1] * fx) * fy }
  const B = at(n) * (1 - t) + at(n + 1) * t, f0 = ((ior - 1) / (ior + 1)) ** 2
  return f0 * (AB[0] + AB[1] - B) + B
}
/** Energía que refleja un dieléctrico sin color, con compensación: para pruebas. */
export function dielectricAlbedo(roughness: number, cosO: number, ior: number): number {
  lookupAB(cosO, roughness)
  return dielectric(cosO, roughness, ior) * (1 + ((ior - 1) / (ior + 1)) ** 2 * (1 / (AB[0] + AB[1]) - 1))
}

/** Energía que refleja el lóbulo especular (con compensación) para un F0 escalar: para pruebas. */
export function directionalAlbedo(roughness: number, cosO: number, f0: number, compensate = true): number {
  lookupAB(cosO, roughness)
  const ess = AB[0] + AB[1]
  const k = compensate && ess > 1e-6 ? 1 + f0 * (1 / ess - 1) : 1
  return (f0 * AB[0] + AB[1]) * k
}

// ------------------------------------------------------------------ pelusilla (sheen)
//
// El lóbulo «Charlie» de Estevez y Kulla con la visibilidad de Neubelt, como three.js y glTF. Brilla de canto, que es
// lo que delata una tela. `sheenAlbedo` es la luz que devuelve en total: lo que se lleva se le resta a lo de debajo.

const NS = 32
let TS: Float32Array | null = null
function charlie(r: number, hz: number, nl: number, nv: number): number {
  const a = r < 0.07 ? 0.07 * 0.07 : r * r, inv = 1 / a
  const s2 = 1 - hz * hz
  const D = ((2 + inv) * Math.pow(s2 < 0.0078125 ? 0.0078125 : s2, inv * 0.5)) / (2 * PI)
  const V = 1 / (4 * (nl + nv - nl * nv))
  return D * (V > 1 ? 1 : V)
}
/** Tabla de la energía de la pelusilla en (coseno, rugosidad). Se calcula la primera vez que hace falta. */
export function sheenTable(): Float32Array {
  if (TS) return TS
  const t = new Float32Array(NS * NS)
  const nt = 24, np = 12
  for (let j = 0; j < NS; j++)
    for (let i = 0; i < NS; i++) {
      const mu = (i + 1) / NS, r = j / (NS - 1), vx = Math.sqrt(1 - mu * mu)
      let sum = 0
      for (let a = 0; a < nt; a++) {
        const c = (a + 0.5) / nt, s = Math.sqrt(1 - c * c)
        for (let b = 0; b < np; b++) {
          const ph = ((b + 0.5) / np) * PI
          const hx = vx + s * Math.cos(ph), hy = s * Math.sin(ph), hz = mu + c
          sum += charlie(r, hz / Math.sqrt(hx * hx + hy * hy + hz * hz), c, mu) * c
        }
      }
      t[j * NS + i] = (sum * 2 * PI) / (nt * np)
    }
  TS = t
  return t
}
function sheenAlbedo(cosO: number, rough: number): number {
  const t = TS ?? sheenTable()
  let x = cosO * NS - 1, y = rough * (NS - 1)
  x = x < 0 ? 0 : x > NS - 1 ? NS - 1 : x
  y = y < 0 ? 0 : y > NS - 1 ? NS - 1 : y
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = x0 < NS - 1 ? x0 + 1 : x0, y1 = y0 < NS - 1 ? y0 + 1 : y0
  const fx = x - x0, fy = y - y0
  return (t[y0 * NS + x0] * (1 - fx) + t[y0 * NS + x1] * fx) * (1 - fy) + (t[y1 * NS + x0] * (1 - fx) + t[y1 * NS + x1] * fx) * fy
}

// ------------------------------------------------------------------ difuso rugoso (EON, Portsmouth y otros, 2024)

const FON1 = 0.5 - 2 / (3 * PI), FON2 = 2 / 3 - 28 / (15 * PI)
/** Energía del difuso rugoso de una sola dispersión. */
function eonE(mu: number, r: number): number {
  const m = 1 - mu
  return (1 + r * m * (0.0571085289 + m * (0.491881867 + m * (-0.332181442 + m * 0.0714429953)))) / (1 + FON1 * r)
}

// ------------------------------------------------------------------ la parte opaca
//
// De arriba abajo: pelusilla, barniz y base (reflejo + difuso). Cada capa le quita a lo de debajo la luz que ya
// devolvió ella, así que la suma nunca pasa de 1. El difuso se reparte en tres: lo que vuelve, lo que atraviesa la
// lámina (translucency) y lo que entra y se dispersa por dentro (subsurface, que sigue en el integrador).

// Estado que deja prepare()
const M = new Float64Array(48)
const F0R = 0, KR = 3, ER = 6, DR = 9, DT = 12, SS = 15, SH = 18, RHO = 21
const PSPEC = 24, PCOAT = 25, PDIF = 26, PTRA = 27, ALPHA = 28, GLASS = 29, AX = 30, AY = 31, ACOAT = 32, KB = 33, KC = 34, F90 = 35, KD = 39, IOR = 40, DROUGH = 36, SHR = 37, TOTAL = 38
const COAT_IOR = 1.5
/** Si es una hebra de pelo (strand.ts): su `grain` pasa de 4, y lleva detrás por dónde de su ancho entra el rayo. */
const STRAND = 4, isStrand = (s: Float64Array): boolean => s[SURF.GRAIN] >= STRAND && s[SURF.ANISOTROPY] > 0 && s[SURF.EXT] > 0
export const strandOff = (off: number): number => STRAND + (Math.min(0.9999, Math.max(-0.9999, off)) + 1) / 4
const look = (s: Float64Array, x: number, y: number, z: number): void => strandLook(x, y, z, s[SURF.ROUGHNESS], s[SURF.ANISOTROPY], (s[SURF.GRAIN] - STRAND) * 4 - 1, Math.max(1.0001, s[SURF.IOR]), s[0], s[1], s[2])
/** Lo que devuelve la lámina fina, por canal. */
const FI = new Float64Array(3)

function prepare(surf: Float64Array, cosO: number): void {
  const metal = surf[SURF.METALLIC], rough = surf[SURF.ROUGHNESS]
  const mu = cosO < 1e-4 ? 1e-4 : cosO > 1 ? 1 : cosO
  let ior = surf[SURF.IOR]
  if (!(ior > 1.0001)) ior = 1.0001
  const ext = surf[SURF.EXT] > 0
  const level = ext ? surf[SURF.SPECULAR] : 1
  const f0d = ((ior - 1) / (ior + 1)) * ((ior - 1) / (ior + 1)) * level
  // El reflejo son dos: el del metal, con color, y el del dieléctrico, con su índice
  let f90 = metal, kd = (1 - metal) * level
  let kb = 1, kc = 0, wC = 0, wH = 0, tl = 0, ss = 0
  M[SH] = M[SH + 1] = M[SH + 2] = 0
  M[DROUGH] = 0
  if (ext) {
    tl = surf[SURF.TRANSLUCENCY]
    ss = surf[SURF.SUBSURFACE]
    M[DROUGH] = surf[SURF.DIFFUSE_ROUGHNESS]
    const sheen = surf[SURF.SHEEN]
    if (sheen > 0) {
      const r = surf[SURF.SHEEN_ROUGHNESS], e = sheenAlbedo(mu, r)
      const k = e > 1 ? sheen / e : sheen, got = e > 1 ? 1 : e
      let top = 0
      for (let c = 0; c < 3; c++) {
        const v = k * surf[SURF.SHEEN_R + c]
        M[SH + c] = v
        if (surf[SURF.SHEEN_R + c] > top) top = surf[SURF.SHEEN_R + c]
        wH += (c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722) * sheen * surf[SURF.SHEEN_R + c] * got
      }
      kb = 1 - sheen * top * got
      M[SHR] = r
    }
    const coat = surf[SURF.COAT]
    if (coat > 0) {
      const r = surf[SURF.COAT_ROUGHNESS]
      lookupAB(mu, r)
      const e = dielectric(mu, r, COAT_IOR)
      kc = coat * kb
      kb *= 1 - coat * e
      wC = kc * e
      M[ACOAT] = Math.max(r * r, 0.002)
    }
  }
  const alpha = Math.max(rough * rough, 0.002)
  const an = ext ? surf[SURF.ANISOTROPY] : 0
  M[ALPHA] = M[AX] = M[AY] = alpha
  let even = rough
  if (an > 0) {
    // Más rugoso a través de la hebra (x) y más liso a lo largo (y). La energía se mide con la rugosidad media
    const asp = Math.sqrt(1 - 0.9 * an)
    M[AX] = Math.min(1, alpha / asp)
    M[AY] = Math.max(0.002, alpha * asp)
    even = Math.sqrt((M[AX] + M[AY]) / 2)
  }
  lookupAB(mu, even)
  // Con una lámina fina, el reflejo es el suyo: visto desde aquí, como si de frente devolviera lo justo para dar eso a este ángulo
  const film = ext ? surf[SURF.FILM] : 0
  if (film > 0) {
    filmReflectance(mu, film * 1000, surf[SURF.FILM_IOR], f0d + (surf[0] - f0d) * metal, f0d + (surf[1] - f0d) * metal, f0d + (surf[2] - f0d) * metal, FI)
    const g = Math.pow(1 - mu, 5), q = g > 0.999 ? 0.999 : g
    for (let c = 0; c < 3; c++) {
      const v = (FI[c] - q) / (1 - q)
      FI[c] = v < 0 ? 0 : v
    }
    f90 = 1
    kd = 0
  }
  const plain = kd > 0 ? kd * dielectric(mu, even, ior) : 0
  const ess = AB[0] + AB[1], comp = ess > 1e-6 ? 1 / ess - 1 : 0
  let wS = 0, wR = wH, wT = 0, wX = 0
  for (let c = 0; c < 3; c++) {
    const base = surf[c]
    const f0 = film > 0 ? FI[c] : base * metal
    const k = 1 + (film > 0 ? f0 : f0 + f0d * (1 - metal)) * comp
    let e = (f0 * AB[0] + f90 * AB[1] + plain) * k
    if (e > 1) e = 1
    const under = kb * (1 - e) * (1 - metal)
    M[F0R + c] = f0
    M[KR + c] = k
    M[ER + c] = kb * e
    M[DR + c] = under * base * (1 - tl) * (1 - ss)
    M[DT + c] = under * base * tl
    M[SS + c] = under * (1 - tl) * ss
    M[RHO + c] = base
    const w = c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722
    wS += w * M[ER + c]
    wR += w * M[DR + c]
    wT += w * M[DT + c]
    wX += w * M[SS + c] * base
  }
  const sum = wS + wC + wR + wT + wX
  const inv = sum > 1e-9 ? 1 / sum : 0
  M[PSPEC] = sum > 1e-9 ? wS * inv : 1
  M[PCOAT] = wC * inv
  M[PDIF] = wR * inv
  M[PTRA] = wT * inv
  M[TOTAL] = sum
  M[KB] = kb
  M[KC] = kc
  M[F90] = f90
  M[KD] = kd
  M[IOR] = ior
  M[GLASS] = (1 - metal) * surf[SURF.TRANSMISSION]
}

/** Λ de Smith para una dirección cualquiera con rugosidades distintas en x e y. */
const lambda2 = (x: number, y: number, z: number, ax: number, ay: number): number => (-1 + Math.sqrt(1 + (ax * ax * x * x + ay * ay * y * y) / (z * z))) / 2

/**
 * f·|cos| y pdf de la parte opaca para wo por encima de la superficie. wi por debajo solo recibe algo si la lámina deja
 * pasar luz. Usa M (prepare ya llamado).
 */
function evalOpaque(wox: number, woy: number, woz: number, wix: number, wiy: number, wiz: number, out: Float64Array): void {
  if (wiz < 0) {
    const c = -wiz / PI
    out[0] = M[DT] * c
    out[1] = M[DT + 1] * c
    out[2] = M[DT + 2] * c
    out[3] = M[PTRA] * c
    return
  }
  let hx = wox + wix, hy = woy + wiy, hz = woz + wiz
  const hl = Math.sqrt(hx * hx + hy * hy + hz * hz)
  if (!(hl > 1e-12)) {
    out[0] = out[1] = out[2] = out[3] = 0
    return
  }
  hx /= hl
  hy /= hl
  hz /= hl
  let vh = wox * hx + woy * hy + woz * hz
  vh = vh < 0 ? 0 : vh > 1 ? 1 : vh
  const ax = M[AX], ay = M[AY]
  const ex = hx / ax, ey = hy / ay, dd = ex * ex + ey * ey + hz * hz
  const D = 1 / (PI * ax * ay * dd * dd)
  const lv = lambda2(wox, woy, woz, ax, ay), ll = lambda2(wix, wiy, wiz, ax, ay)
  const fc = Math.pow(1 - vh, 5)
  // especular·cos = k·F·D·G2 / (4·n·v)
  const spec = (M[KB] * D) / ((1 + lv + ll) * 4 * woz)
  const lam = wiz / PI
  let d0 = lam, ms = 0, av = 0
  const dr = M[DROUGH]
  if (dr > 0) {
    const s = wox * wix + woy * wiy, AF = 1 / (1 + FON1 * dr)
    const t = s > 0 ? s / (wiz > woz ? wiz : woz) : s
    d0 = lam * AF * (1 + dr * t)
    av = AF * (1 + FON2 * dr)
    ms = (lam * Math.max(1e-7, 1 - eonE(woz, dr)) * Math.max(1e-7, 1 - eonE(wiz, dr))) / Math.max(1e-7, 1 - av)
  }
  const f90 = M[F90], plain = M[KD] > 0 ? M[KD] * fresnel(vh, M[IOR]) : 0
  for (let c = 0; c < 3; c++) {
    const f0 = M[F0R + c]
    out[c] = M[KR + c] * (f0 + (f90 - f0) * fc + plain) * spec + M[DR + c] * d0
    if (ms > 0) out[c] += (M[DR + c] * ms * M[RHO + c] * av) / (1 - M[RHO + c] * (1 - av))
  }
  let pdf = M[PSPEC] * (D / ((1 + lv) * 4 * woz)) + M[PDIF] * lam
  if (M[KC] > 0) {
    const a = M[ACOAT], a2 = a * a, q = a2 * hz * hz + hx * hx + hy * hy
    const Dc = a2 / (PI * q * q), cv = lambda(woz, a2), cl = lambda(wiz, a2)
    const v = (M[KC] * fresnel(vh, COAT_IOR) * Dc) / ((1 + cv + cl) * 4 * woz)
    out[0] += v
    out[1] += v
    out[2] += v
    pdf += M[PCOAT] * (Dc / ((1 + cv) * 4 * woz))
  }
  if (M[SH] + M[SH + 1] + M[SH + 2] > 0) {
    const v = charlie(M[SHR], hz, wiz, woz) * wiz
    out[0] += M[SH] * v
    out[1] += M[SH + 1] * v
    out[2] += M[SH + 2] * v
  }
  out[3] = pdf
}

/**
 * Evalúa el material para una pareja de direcciones (luz directa): out[0..2] = f·|wi.z|, out[3] = pdf. wi puede venir
 * de detrás: llega algo si el material es una lámina translúcida. La luz que cruza un vidrio llega por el camino.
 */
export function bsdfEval(surf: Float64Array, wox: number, woy: number, woz: number, wix: number, wiy: number, wiz: number, _thin: boolean, out: Float64Array): void {
  if (!(woz > 1e-6) || !(wiz > 1e-6 || wiz < -1e-6)) {
    out[0] = out[1] = out[2] = out[3] = 0
    return
  }
  if (isStrand(surf)) { look(surf, wox, woy, woz); strandEval(wix, wiy, wiz, out); return }
  prepare(surf, woz)
  evalOpaque(wox, woy, woz, wix, wiy, wiz, out)
  const w = 1 - M[GLASS]
  out[0] *= w
  out[1] *= w
  out[2] *= w
  out[3] *= w
}

/** De lo que da `bsdfEval` en esa dirección, lo que es reflejo (el de la base y el del barniz): lo demás es mate. */
export function bsdfGloss(surf: Float64Array, wox: number, woy: number, woz: number, wix: number, wiy: number, wiz: number, out: Float64Array): void {
  out[0] = out[1] = out[2] = 0
  if (!(woz > 1e-6) || !(wiz > 1e-6)) return
  prepare(surf, woz)
  const hx = wox + wix, hy = woy + wiy, hz = woz + wiz, l = Math.sqrt(hx * hx + hy * hy + hz * hz)
  if (!(l > 1e-12)) return
  const x = hx / l, y = hy / l, z = hz / l, d = wox * x + woy * y + woz * z, vh = d < 0 ? 0 : d > 1 ? 1 : d, ax = M[AX], ay = M[AY], ex = x / ax, ey = y / ay, dd = ex * ex + ey * ey + z * z, keep = 1 - M[GLASS]
  const spec = (keep * M[KB]) / (PI * ax * ay * dd * dd * (1 + lambda2(wox, woy, woz, ax, ay) + lambda2(wix, wiy, wiz, ax, ay)) * 4 * woz), fc = Math.pow(1 - vh, 5), plain = M[KD] > 0 ? M[KD] * fresnel(vh, M[IOR]) : 0
  let coat = 0
  if (M[KC] > 0) {
    const a2 = M[ACOAT] * M[ACOAT], q = a2 * z * z + x * x + y * y
    coat = (keep * M[KC] * fresnel(vh, COAT_IOR) * a2) / (PI * q * q * (1 + lambda(woz, a2) + lambda(wiz, a2)) * 4 * woz)
  }
  for (let c = 0; c < 3; c++) out[c] = M[KR + c] * (M[F0R + c] + (M[F90] - M[F0R + c]) * fc + plain) * spec + coat
}
/** De qué color es una superficie por partes, mirada con ese coseno: lo que devuelve mate, lo que refleja y lo que deja pasar (nueve números desde `at`). */
export function bsdfTints(surf: Float64Array, cosO: number, out: Float64Array, at: number): void {
  const mu = Math.min(1, Math.max(1e-3, Math.abs(cosO)))
  prepare(surf, mu)
  const g = M[GLASS], F = g > 0 ? fresnel(mu, M[IOR]) : 0, coat = M[PCOAT] * M[TOTAL], sheen = M[SH] + M[SH + 1] + M[SH + 2] > 0 ? Math.min(1, sheenAlbedo(mu, M[SHR])) : 0
  for (let c = 0; c < 3; c++) {
    out[at + c] = (1 - g) * (M[DR + c] + M[DT + c] + M[SS + c] * M[RHO + c] + M[SH + c] * sheen)
    out[at + 3 + c] = (1 - g) * (M[ER + c] + coat) + g * F
    out[at + 6 + c] = g * (1 - F) * M[RHO + c]
  }
}

const EV = new Float64Array(4)

/**
 * Elige hacia dónde sigue el camino. out[0..2] = wi, out[3..5] = peso (f·|cos|/pdf), out[6] = pdf,
 * out[7] = banderas (BSDF_FLAG). Devuelve false si el camino se absorbe.
 */
export function bsdfSample(surf: Float64Array, wox: number, woy: number, woz: number, u1: number, u2: number, u3: number, thin: boolean, out: Float64Array): boolean {
  const inside = woz < 0
  const az = inside ? -woz : woz
  if (!(az > 1e-6)) return false
  if (isStrand(surf)) {
    look(surf, wox, woy, az)
    if (!strandAim(u1, u2, u3, out)) return false
    strandEval(out[0], out[1], out[2], EV)
    if (!(EV[3] > 1e-9)) return false
    for (let c = 0; c < 3; c++) out[3 + c] = EV[c] / EV[3]
    out[6] = EV[3]
    out[7] = out[2] < 0 ? BSDF_FLAG.TRANSMIT : BSDF_FLAG.GLOSSY
    return true
  }
  prepare(surf, az)
  const glass = M[GLASS]
  if (u3 < glass) {
    // ---- vidrio: reflejar o refractar en una microfaceta, con Fresnel exacto
    u3 /= glass
    const alpha = M[ALPHA], a2 = alpha * alpha
    // Se trabaja del lado del rayo (z > 0) y al final se deshace el volteo
    const sgn = inside ? -1 : 1
    sampleVNDF(wox, woy, az, alpha, u1, u2)
    const hx = H[0], hy = H[1], hz = H[2]
    const c = wox * hx + woy * hy + az * hz
    if (!(c > 0)) return false
    let ior = surf[SURF.IOR]
    if (!(ior > 1.0001)) ior = 1.0001
    const ni = inside ? ior : 1, nt = inside ? 1 : ior
    const eta = ni / nt
    const sin2 = eta * eta * (1 - c * c)
    let F = 1, ct = 0
    if (sin2 < 1 && !thin) {
      ct = Math.sqrt(1 - sin2)
      const rs = (ni * c - nt * ct) / (ni * c + nt * ct), rp = (nt * c - ni * ct) / (nt * c + ni * ct)
      F = (rs * rs + rp * rp) / 2
    } else if (thin) {
      const iorT = ior
      const s2 = (1 - c * c) / (iorT * iorT)
      const ct2 = Math.sqrt(1 - s2)
      const rs = (c - iorT * ct2) / (c + iorT * ct2), rp = (iorT * c - ct2) / (iorT * c + ct2)
      const r1 = (rs * rs + rp * rp) / 2
      // Lámina: las dos caras con sus rebotes internos
      F = (2 * r1) / (1 + r1)
    }
    // Con una lámina fina encima, cada canal devuelve lo suyo. Desde dentro es lo mismo que desde fuera por el otro lado del rayo; y una
    // lámina de vidrio con ella es la lámina sola, en el aire: una pompa
    const film = surf[SURF.EXT] > 0 ? surf[SURF.FILM] : 0, filmed = film > 0 && (thin || sin2 < 1)
    if (filmed) {
      const r = thin ? 0 : ((ior - 1) / (ior + 1)) ** 2
      filmReflectance(inside && !thin ? ct : c, film * 1000, surf[SURF.FILM_IOR], r, r, r, FI)
      F = 0.2126 * FI[0] + 0.7152 * FI[1] + 0.0722 * FI[2]
      F = F < 0.02 ? 0.02 : F > 0.98 ? 0.98 : F
    }
    const lv = lambda(az, a2), whole = !thin && surf[SURF.ROUGHNESS] > 0.05 ? 1 / glassKeeps(az, surf[SURF.ROUGHNESS], ior, inside) : 1
    out[7] = BSDF_FLAG.SPECULAR
    if (u3 < F) {
      const lx = 2 * c * hx - wox, ly = 2 * c * hy - woy, lz = 2 * c * hz - az
      if (!(lz > 1e-6)) return false
      const w = (whole * (1 + lv)) / (1 + lv + lambda(lz, a2))
      out[0] = lx
      out[1] = ly
      out[2] = lz * sgn
      out[3] = out[4] = out[5] = w
      if (filmed) for (let k = 0; k < 3; k++) out[3 + k] *= FI[k] / F
    } else {
      out[7] = BSDF_FLAG.SPECULAR | BSDF_FLAG.TRANSMIT
      let lx: number, ly: number, lz: number
      if (thin) {
        lx = -wox
        ly = -woy
        lz = -az
      } else {
        const k = eta * c - ct
        lx = -eta * wox + k * hx
        ly = -eta * woy + k * hy
        lz = -eta * az + k * hz
      }
      if (!(lz < -1e-6)) return false
      const w = thin ? 1 : (whole * (1 + lv)) / (1 + lv + lambda(-lz, a2))
      out[0] = lx
      out[1] = ly
      out[2] = lz * sgn
      out[3] = w * Math.sqrt(surf[0])
      out[4] = w * Math.sqrt(surf[1])
      out[5] = w * Math.sqrt(surf[2])
      if (filmed) for (let k = 0; k < 3; k++) out[3 + k] *= (1 - FI[k]) / (1 - F)
    }
    out[6] = 0
    return true
  }
  // ---- parte opaca
  if (inside) return false
  u3 = glass < 1 ? (u3 - glass) / (1 - glass) : 0
  let wix: number, wiy: number, wiz: number
  let flags = 0
  if (u3 < M[PSPEC] + M[PCOAT]) {
    const coat = u3 >= M[PSPEC]
    if (coat) sampleVNDF(wox, woy, woz, M[ACOAT], u1, u2)
    else sampleVNDF2(wox, woy, woz, M[AX], M[AY], u1, u2)
    const c = wox * H[0] + woy * H[1] + woz * H[2]
    wix = 2 * c * H[0] - wox
    wiy = 2 * c * H[1] - woy
    wiz = 2 * c * H[2] - woz
    if (!(wiz > 1e-6)) return false
    flags = surf[coat ? SURF.COAT_ROUGHNESS : SURF.ROUGHNESS] < 0.2 ? BSDF_FLAG.SPECULAR | BSDF_FLAG.GLOSSY : BSDF_FLAG.GLOSSY
  } else {
    const r = Math.sqrt(u1), phi = 2 * PI * u2
    wix = r * Math.cos(phi)
    wiy = r * Math.sin(phi)
    wiz = Math.sqrt(Math.max(0, 1 - u1))
    if (!(wiz > 1e-6)) return false
    if (u3 >= M[PSPEC] + M[PCOAT] + M[PDIF]) {
      wiz = -wiz
      flags = BSDF_FLAG.TRANSMIT
      const q = M[PSPEC] + M[PCOAT] + M[PDIF] + M[PTRA]
      if (u3 >= q && q < 1) {
        // La luz entra: el integrador la hace rebotar por dentro hasta que sale. El color lo pone ese paseo
        out[0] = wix
        out[1] = wiy
        out[2] = wiz
        out[3] = M[SS] / (1 - q)
        out[4] = M[SS + 1] / (1 - q)
        out[5] = M[SS + 2] / (1 - q)
        out[6] = 0
        out[7] = flags | BSDF_FLAG.SUBSURFACE
        return true
      }
    }
  }
  evalOpaque(wox, woy, woz, wix, wiy, wiz, EV)
  const pdf = EV[3]
  if (!(pdf > 1e-12)) return false
  out[0] = wix
  out[1] = wiy
  out[2] = wiz
  out[3] = EV[0] / pdf
  out[4] = EV[1] / pdf
  out[5] = EV[2] / pdf
  out[6] = pdf * (1 - glass)
  out[7] = flags
  return out[3] === out[3] && out[4] === out[4] && out[5] === out[5]
}

/** Albedo con el que se demodula el filtro de ruido: lo que la superficie devuelve en total, por canal. */
export function bsdfAlbedo(surf: Float64Array, cosO: number, out: Float64Array): void {
  if (isStrand(surf)) { for (let c = 0; c < 3; c++) out[c] = surf[c] + 0.03; return }
  prepare(surf, cosO < 0 ? -cosO : cosO)
  const g = M[GLASS]
  const coat = M[PCOAT] * M[TOTAL], k = M[SH] + M[SH + 1] + M[SH + 2] > 0 ? sheenAlbedo(cosO < 0 ? -cosO : cosO, M[SHR]) : 0
  for (let c = 0; c < 3; c++) out[c] = (1 - g) * (M[ER + c] + M[DR + c] + M[DT + c] + M[SS + c] * M[RHO + c] + M[SH + c] * k + coat) + g + 1e-3
}
