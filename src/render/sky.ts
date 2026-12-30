// Cielo físico: la atmósfera de la Tierra (aire, bruma y ozono) iluminada por el sol. De aquí salen el azul de
// mediodía, el naranja del ocaso y el color del propio sol, sin que nadie los elija.
// Modelo de Hillaire (EGSR 2020): transmitancia exacta en tabla, luz dispersada una vez por integración y todas las
// demás veces por una tabla de dispersión múltiple. Se calcula una vez por cielo (unas décimas) y queda en una imagen.

import type { EnvMap } from "./types.ts"
import { hexToLinear } from "../tex/color.ts"
import { packRGB, unpackRGB } from "./hdr.ts"
import { type Night, packNight } from "./night.ts"
import type { Clouds } from "../core/scene.ts"
import { VEIL_H, VEIL_W, veilOf } from "./cirrus.ts"

// Longitudes en kilómetros; coeficientes por kilómetro, en rojo, verde y azul
const GROUND = 6360, TOP = 6460
const RAY = [5.802e-3, 13.558e-3, 33.1e-3]
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3]
// Bruma de un día claro de verdad (espesor óptico 0.06; el aire del modelo original, 0.005, es más limpio que el de la
// Antártida). Dispersa algo más el azul, como el polvo fino y la humedad de campo
const MIE_S = [3.8e-2, 4.8e-2, 6.2e-2], MIE_A = [4e-3, 5e-3, 6.5e-3], MIE_G = 0.78
const ALBEDO = [0.3, 0.27, 0.22]
const PI = Math.PI

/** Irradiancia del sol fuera de la atmósfera (W/m²), en la escala de las luces de Kulture: a mediodía deja `level` ≈ 3. */
const SUN = 11.5

export type SunInfo = {
  /** Dirección hacia el sol. */
  dir: [number, number, number]
  /** Irradiancia de cara al sol, ya a través del aire (W/m², lineal). */
  irradiance: [number, number, number]
  /** Diámetro del disco en grados. */
  angle: number
}
export type SkyParams = { elevation: number; azimuth: number; haze: number; size: number; altitude?: number; belt?: string; polarizer?: number; clouds?: Clouds | null; night?: Night }

/** Qué hay de cada cosa a una altura (km): [aire, bruma, ozono]. */
const air = (h: number) => Math.exp(-h / 8)
const mist = (h: number) => Math.exp(-h / 1.2)
const ozone = (h: number) => Math.max(0, 1 - Math.abs(h - 25) / 15)

/** Distancia hasta salir de la atmósfera o tocar el suelo, desde el radio r con coseno cenital mu. */
function reach(r: number, mu: number): { d: number; ground: boolean } {
  const g = r * r * (mu * mu - 1) + GROUND * GROUND
  if (mu < 0 && g >= 0) return { d: Math.max(0, -r * mu - Math.sqrt(g)), ground: true }
  return { d: Math.max(0, -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP))), ground: false }
}

const TH = 48, TM = 192
/** Transmitancia hasta el espacio. Filas = altura (raíz, más finas abajo); columnas = coseno (más finas en el horizonte). */
function transmittanceTable(haze: number): Float64Array {
  const t = new Float64Array(TH * TM * 3)
  for (let j = 0; j < TH; j++) {
    const h = (TOP - GROUND) * ((j / (TH - 1)) * (j / (TH - 1))), r = GROUND + h
    for (let i = 0; i < TM; i++) {
      const s = (i / (TM - 1)) * 2 - 1, mu = Math.sign(s) * s * s
      const { d, ground } = reach(r, mu)
      const o = (j * TM + i) * 3
      if (ground) continue
      let R = 0, M = 0, O = 0
      const n = 32
      for (let k = 0; k < n; k++) {
        // Pasos cortos cerca, donde el aire es denso
        const a = (k / n) * (k / n) * d, b = ((k + 1) / n) * ((k + 1) / n) * d, x = (a + b) / 2, w = b - a
        const q = Math.sqrt(r * r + x * x + 2 * r * mu * x) - GROUND
        R += air(q) * w
        M += mist(q) * w
        O += ozone(q) * w
      }
      for (let c = 0; c < 3; c++) t[o + c] = Math.exp(-(RAY[c] * R + (MIE_S[c] + MIE_A[c]) * haze * M + OZONE[c] * O))
    }
  }
  return t
}
/** Lee la transmitancia. Por debajo del horizonte geométrico se apaga en vez de cortarse en seco. */
function transmittance(t: Float64Array, r: number, mu: number, out: Float64Array): void {
  const fj = Math.sqrt(Math.max(0, r - GROUND) / (TOP - GROUND)) * (TH - 1), j = Math.min(TH - 2, Math.floor(fj)), v = Math.min(1, fj - j)
  const s = Math.sign(mu) * Math.sqrt(Math.abs(mu))
  const fi = ((s + 1) / 2) * (TM - 1), i = Math.min(TM - 2, Math.max(0, Math.floor(fi))), u = fi - i
  const a = (j * TM + i) * 3, b = a + TM * 3
  for (let c = 0; c < 3; c++) out[c] = (t[a + c] * (1 - u) + t[a + 3 + c] * u) * (1 - v) + (t[b + c] * (1 - u) + t[b + 3 + c] * u) * v
}

const MH = 12, MS = 20
/** Luz que ya ha rebotado dos o más veces por el aire (y por el suelo), por unidad de sol: filas = altura, columnas = coseno del sol. */
function multipleTable(T: Float64Array, haze: number): Float64Array {
  const out = new Float64Array(MH * MS * 3)
  const ts = new Float64Array(3)
  const N = 32
  // Direcciones repartidas por la esfera (espiral de Fibonacci)
  const dirs = Array.from({ length: N }, (_, k) => {
    const z = 1 - (2 * k + 1) / N, a = k * PI * (3 - Math.sqrt(5)), s = Math.sqrt(1 - z * z)
    return [s * Math.cos(a), s * Math.sin(a), z]
  })
  for (let j = 0; j < MH; j++)
    for (let i = 0; i < MS; i++) {
      const r = GROUND + 0.01 + (TOP - GROUND - 0.02) * ((j / (MH - 1)) * (j / (MH - 1)))
      const sz = (i / (MS - 1)) * 1.4 - 0.4, sx = Math.sqrt(Math.max(0, 1 - sz * sz))
      const L2 = [0, 0, 0], f = [0, 0, 0]
      for (const [dx, , dz] of dirs) {
        const { d, ground } = reach(r, dz)
        const thr = [1, 1, 1], n = 14
        for (let k = 0; k < n; k++) {
          const a = (k / n) * (k / n) * d, b = ((k + 1) / n) * ((k + 1) / n) * d, x = (a + b) / 2, w = b - a
          const px = dx * x, pz = r + dz * x, q = Math.sqrt(px * px + pz * pz), h = q - GROUND
          const R = air(h), M = mist(h) * haze, O = ozone(h)
          transmittance(T, q, (px * sx + pz * sz) / q, ts)
          for (let c = 0; c < 3; c++) {
            const sc = RAY[c] * R + MIE_S[c] * M, ex = sc + MIE_A[c] * M + OZONE[c] * O
            const st = Math.exp(-ex * w), g = ex > 1e-12 ? (1 - st) / ex : w
            // Fase uniforme: tras muchos rebotes la luz ya no recuerda de dónde venía
            L2[c] += (thr[c] * sc * g * ts[c]) / (4 * PI) / N
            f[c] += (thr[c] * sc * g) / N
            thr[c] *= st
          }
        }
        if (ground) {
          const px = dx * d, pz = r + dz * d, q = Math.sqrt(px * px + pz * pz), mu = (px * sx + pz * sz) / q
          if (mu > 0) {
            transmittance(T, q, mu, ts)
            for (let c = 0; c < 3; c++) L2[c] += (thr[c] * ts[c] * mu * ALBEDO[c]) / PI / N
          }
        }
      }
      for (let c = 0; c < 3; c++) out[(j * MS + i) * 3 + c] = L2[c] / (1 - Math.min(0.98, f[c]))
    }
  return out
}
function multiple(t: Float64Array, h: number, mu: number, out: Float64Array): void {
  const fj = Math.sqrt(Math.max(0, h) / (TOP - GROUND)) * (MH - 1), j = Math.min(MH - 2, Math.floor(fj)), v = Math.min(1, fj - j)
  const fi = Math.min(1, Math.max(0, (mu + 0.4) / 1.4)) * (MS - 1), i = Math.min(MS - 2, Math.floor(fi)), u = fi - i
  const a = (j * MS + i) * 3, b = a + MS * 3
  for (let c = 0; c < 3; c++) out[c] = (t[a + c] * (1 - u) + t[a + 3 + c] * u) * (1 - v) + (t[b + c] * (1 - u) + t[b + 3 + c] * u) * v
}

const W = 256, H = 128
/** Vector hacia el sol con el convenio de `look`: azimut 0 = de frente (−Y), 90 = por la derecha (+X). */
export function sunDirection(azimuth: number, elevation: number): [number, number, number] {
  const a = (azimuth * PI) / 180, e = (elevation * PI) / 180
  return [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
}

/** Las dos tablas de un aire: no dependen de dónde esté el sol. Un cielo que cambia de hora las hacía en cada fotograma, y eran la mitad de lo que cuesta. */
const airs = new Map<number, { T: Float64Array; M: Float64Array }>()
function tablesFor(haze: number): { T: Float64Array; M: Float64Array } {
  let a = airs.get(haze)
  if (!a) {
    const T = transmittanceTable(haze)
    if (airs.size > 7) airs.delete(airs.keys().next().value!)
    airs.set(haze, (a = { T, M: multipleTable(T, haze) }))
  }
  return a
}

const cache = new Map<string, { map: EnvMap; sun: SunInfo; moon?: SunInfo }>()
/** El cielo y el sol para una altura del sol, un azimut, una bruma (1 = día claro) y un tamaño de disco. */
export function makeSky(p: SkyParams): { map: EnvMap; sun: SunInfo; moon?: SunInfo } {
  const key = `${p.elevation}|${p.azimuth}|${p.haze}|${p.size}|${p.altitude ?? 0}|${p.polarizer ?? 0}|${p.belt ?? ""}|${p.clouds ? JSON.stringify(p.clouds) : ""}|${p.night ? JSON.stringify(p.night) : ""}`
  const old = cache.get(key)
  if (old) return old
  const { T, M } = tablesFor(p.haze)
  const dir = sunDirection(p.azimuth, p.elevation)
  const phiS = Math.atan2(dir[1], dir[0])
  const r0 = GROUND + 0.2 + (p.altitude ?? 0) / 1000
  const ts = new Float64Array(3), ms = new Float64Array(3)
  const sinE = dir[2], cosE = Math.hypot(dir[0], dir[1])
  transmittance(T, r0, sinE, ts)
  // Al ponerse, el disco se esconde poco a poco tras el horizonte
  const up = Math.min(1, Math.max(0, 0.5 + p.elevation / 0.8))
  const sun: SunInfo = { dir, angle: p.size, irradiance: [ts[0] * SUN * up, ts[1] * SUN * up, ts[2] * SUN * up] }
  // El cielo es simétrico respecto al plano del sol: se integra media vuelta y se refleja
  const half = W / 2 + 1, rad = new Float64Array(half * H * 3)
  // Con nubes altas, otra imagen con lo que se vería si estuvieran cerradas: el aire de delante y, detrás, el hielo al sol
  const { clouds } = p, over = clouds ? new Float64Array(rad.length) : null, clear9 = clouds ? new Float64Array(rad.length) : null, ice = new Float64Array(3), rc = GROUND + CLOUDS
  if (over) transmittance(T, rc, sinE, ice)
  const phaseM = (3 / (8 * PI)) * ((1 - MIE_G * MIE_G) / (2 + MIE_G * MIE_G))
  // A cada paso de una fila le toca el mismo aire mire hacia donde mire: lo que hay ahí se calcula una vez, y por cada dirección solo la luz que le llega
  const STEPS = 28, row = new Float64Array(STEPS * 17)
  for (let j = 0; j < H; j++) {
    const s = 1 - (2 * (j + 0.5)) / H, lat = (Math.sign(s) * s * s * PI) / 2, dz = Math.sin(lat), ch = Math.cos(lat)
    const { d, ground } = reach(r0, dz)
    for (let k = 0; k < STEPS; k++) {
      const a = (k / STEPS) * (k / STEPS) * d, b = ((k + 1) / STEPS) * ((k + 1) / STEPS) * d, x = (a + b) / 2, w = b - a, pz = r0 + dz * x, q = Math.sqrt(ch * ch * x * x + pz * pz), h = q - GROUND, o = k * 17
      const R = air(h), Mi = mist(h) * p.haze, O = ozone(h), fj = Math.sqrt(Math.max(0, h) / (TOP - GROUND)), ft = fj * (TH - 1), jt = Math.min(TH - 2, Math.floor(ft)), fm = fj * (MH - 1), jm = Math.min(MH - 2, Math.floor(fm))
      row[o] = x
      row[o + 1] = pz
      row[o + 2] = q
      row[o + 3] = h
      row[o + 4] = jt * TM * 3
      row[o + 5] = Math.min(1, ft - jt)
      row[o + 6] = jm * MS * 3
      row[o + 7] = Math.min(1, fm - jm)
      for (let c = 0; c < 3; c++) {
        const e = RAY[c] * R + (MIE_S[c] + MIE_A[c]) * Mi + OZONE[c] * O, st = Math.exp(-e * w)
        // Lo que dispersa cada cosa en ese paso, y lo que deja pasar
        row[o + 8 + c] = (RAY[c] * R * (1 - st)) / e
        row[o + 11 + c] = (MIE_S[c] * Mi * (1 - st)) / e
        row[o + 14 + c] = st
      }
    }
    for (let i = 0; i < half; i++) {
      const phi = (i / (W / 2)) * PI, dx = ch * Math.cos(phi)
      const cs = dx * cosE + dz * sinE
      const pr = (3 / (16 * PI)) * (1 + cs * cs), pm = (phaseM * (1 + cs * cs)) / Math.pow(1 + MIE_G * MIE_G - 2 * MIE_G * cs, 1.5)
      let tr = 1, tg = 1, tb = 1, Lr = 0, Lg = 0, Lb = 0
      const o = (j * half + i) * 3
      let above = !over || ground || r0 >= rc
      for (let k = 0; k < STEPS; k++) {
        const g = k * 17, mu = (dx * row[g] * cosE + row[g + 1] * sinE) / row[g + 2], h = row[g + 3]
        if (!above && h > CLOUDS) {
          // El hielo manda la luz del sol sobre todo hacia delante; lo que rebota dentro la reparte
          const f = 0.09 + 0.05 * icePhase(cs)
          above = true
          over![o] = (Lr + tr * ice[0] * f) * SUN
          over![o + 1] = (Lg + tg * ice[1] * f) * SUN
          over![o + 2] = (Lb + tb * ice[2] * f) * SUN
          clear9![o] = tr
          clear9![o + 1] = tg
          clear9![o + 2] = tb
        }
        // Lo mismo que `transmittance` y `multiple`, con la fila de cada tabla ya buscada
        const root = mu < 0 ? -Math.sqrt(-mu) : Math.sqrt(mu), fi = ((root + 1) / 2) * (TM - 1), it = Math.min(TM - 2, Math.max(0, Math.floor(fi))), u = fi - it, ta = row[g + 4] + it * 3, tz = ta + TM * 3, v = row[g + 5], uu = 1 - u, vv = 1 - v
        const fs = Math.min(1, Math.max(0, (mu + 0.4) / 1.4)) * (MS - 1), is = Math.min(MS - 2, Math.floor(fs)), us = fs - is, ma = row[g + 6] + is * 3, mz = ma + MS * 3, vs = row[g + 7], uus = 1 - us, vvs = 1 - vs
        const t0 = (T[ta] * uu + T[ta + 3] * u) * vv + (T[tz] * uu + T[tz + 3] * u) * v, t1 = (T[ta + 1] * uu + T[ta + 4] * u) * vv + (T[tz + 1] * uu + T[tz + 4] * u) * v, t2 = (T[ta + 2] * uu + T[ta + 5] * u) * vv + (T[tz + 2] * uu + T[tz + 5] * u) * v
        const m0 = (M[ma] * uus + M[ma + 3] * us) * vvs + (M[mz] * uus + M[mz + 3] * us) * vs, m1 = (M[ma + 1] * uus + M[ma + 4] * us) * vvs + (M[mz + 1] * uus + M[mz + 4] * us) * vs, m2 = (M[ma + 2] * uus + M[ma + 5] * us) * vvs + (M[mz + 2] * uus + M[mz + 5] * us) * vs
        Lr += tr * (row[g + 8] * (pr * t0 + m0) + row[g + 11] * (pm * t0 + m0))
        Lg += tg * (row[g + 9] * (pr * t1 + m1) + row[g + 12] * (pm * t1 + m1))
        Lb += tb * (row[g + 10] * (pr * t2 + m2) + row[g + 13] * (pm * t2 + m2))
        tr *= row[g + 14]
        tg *= row[g + 15]
        tb *= row[g + 16]
      }
      if (ground) {
        // El terreno de alrededor, iluminado por el sol y por el cielo
        transmittance(T, GROUND, sinE, ts)
        multiple(M, 0, sinE, ms)
        const mu = Math.max(0, sinE)
        Lr += (tr * ALBEDO[0] * (ts[0] * mu + ms[0] * PI * 1.6)) / PI
        Lg += (tg * ALBEDO[1] * (ts[1] * mu + ms[1] * PI * 1.6)) / PI
        Lb += (tb * ALBEDO[2] * (ts[2] * mu + ms[2] * PI * 1.6)) / PI
      }
      rad[o] = Lr * SUN
      rad[o + 1] = Lg * SUN
      rad[o + 2] = Lb * SUN
    }
  }
  if (over) {
    // Y les llega también la del cielo que las rodea, por arriba y por abajo
    const mean = [0, 0, 0]
    let all = 0
    for (let j = 0; j < H; j++) {
      const s = 1 - (2 * (j + 0.5)) / H, w = Math.cos((s * s * PI) / 2) * Math.abs(s)
      all += w
      for (let c = 0; c < 3; c++) {
        let row = 0
        for (let i = 0; i < half; i++) row += rad[(j * half + i) * 3 + c]
        mean[c] += (row / half) * w
      }
    }
    for (let k = 0; k < over.length; k++) over[k] += (clear9![k] * mean[k % 3]) / all
  }
  if (p.belt) {
    // La franja del horizonte, teñida: entera a ras y un tercio a unos 2,5° de altura
    const tint = new Float64Array(3)
    hexToLinear(p.belt, tint)
    for (let j = 0; j < H; j++) {
      const s = 1 - (2 * (j + 0.5)) / H, lat = s * Math.abs(s) * 90, k = Math.exp(-Math.abs(lat) / 2.5)
      for (let i = 0; i < half * 3; i++) rad[j * half * 3 + i] *= 1 + (tint[i % 3] - 1) * k
    }
  }
  // Un filtro polarizador delante de la cámara: oscurece el cielo donde su luz está más polarizada, a 90° del sol, y deja igual las nubes y lo que ilumina
  const cover = clouds ? veilOf(clouds) : p.polarizer ? NONE : null, mean = cover && (clouds ? coarse(cover) : new Float32Array(W * H)), pol = p.polarizer ?? 0
  const data = new Uint32Array(W * H), clear = cover ? new Uint32Array(W * H) : data, cloud = cover ? new Uint32Array(W * H) : data, c3 = [0, 0, 0], n3 = [0, 0, 0]
  for (let j = 0; j < H; j++) {
    const s = 1 - (2 * (j + 0.5)) / H, lat = (Math.sign(s) * s * s * PI) / 2, up = Math.sin(lat) * sinE, flat = Math.cos(lat) * cosE
    for (let i = 0; i < W; i++) {
      // Columna → ángulo respecto al sol, plegado a media vuelta
      let a = Math.abs(((i + 0.5) / W) * 2 * PI - phiS) % (2 * PI)
      if (a > PI) a = 2 * PI - a
      const f = (a / PI) * (W / 2), k = Math.min(half - 2, Math.floor(f)), u = f - k, o = (j * half + k) * 3, at = j * W + i
      for (let c = 0; c < 3; c++) c3[c] = rad[o + c] * (1 - u) + rad[o + 3 + c] * u
      const cs = up + flat * Math.cos(a), low = Math.min(1, Math.max(0, lat / 0.2)), q = 1 - (pol * low * low * (3 - 2 * low) * (1 - cs * cs)) / (1 + cs * cs)
      clear[at] = packRGB(c3[0] * q, c3[1] * q, c3[2] * q)
      if (!mean) continue
      const t = mean[at]
      if (over && j < H / 2) for (let c = 0; c < 3; c++) n3[c] = over[o + c] * (1 - u) + over[o + 3 + c] * u
      else for (let c = 0; c < 3; c++) n3[c] = c3[c]
      cloud[at] = packRGB(n3[0], n3[1], n3[2])
      data[at] = packRGB(c3[0] + (n3[0] - c3[0]) * t, c3[1] + (n3[1] - c3[1]) * t, c3[2] + (n3[2] - c3[2]) * t)
    }
  }
  // La luna alumbra el aire igual que el sol, solo que muchísimo menos: es el mismo cielo, a su fuerza y algo más azul a la vista
  let moon: SunInfo | undefined
  const m = p.night?.moon
  if (m && m.light > 0 && m.elevation > -2) {
    const lit = Math.min(1, Math.abs(m.phase)), k = m.light * lit * lit * (0.3 + 0.7 * lit), s = makeSky({ elevation: m.elevation, azimuth: m.azimuth, haze: p.haze, size: Math.max(0.5, m.size), ...(p.altitude ? { altitude: p.altitude } : {}) })
    const add = (list: Uint32Array, by: number): void => { for (let i = 0; i < list.length; i++) { unpackRGB(list[i], ts); unpackRGB(s.map.data[i], ms); list[i] = packRGB(ts[0] + ms[0] * by * MOONLIT[0], ts[1] + ms[1] * by * MOONLIT[1], ts[2] + ms[2] * by * MOONLIT[2]) } }
    add(data, k)
    if (cover) { add(clear, k); add(cloud, 1.6 * k) }
    moon = { dir: s.sun.dir, angle: s.sun.angle, irradiance: s.sun.irradiance.map((v, c) => v * k * MOONLIT[c]) as [number, number, number] }
  }
  const out = { map: { width: W, height: H, data, kind: 1 as const, ...(cover ? { veil: { width: clouds ? VEIL_W : 2, height: clouds ? VEIL_H : 2, cover, clear, cloud } } : {}), ...(p.night ? { night: packNight(p.night, p.elevation, sunDirection) } : {}) }, sun, ...(moon ? { moon } : {}) }
  cache.set(key, out)
  if (cache.size > 8) cache.delete(cache.keys().next().value!)
  return out
}

/** Cómo se ve la luz de la luna con el ojo hecho a la noche. */
const MOONLIT = [0.8, 0.95, 1.22]
/** Una carta sin nubes. */
const NONE = new Uint8Array(4)
/** Altura de las nubes de hielo, en km. */
const CLOUDS = 9
/** Hacia dónde manda la luz un cirro: un pico hacia delante sobre un reparto casi parejo (1 = parejo). */
const icePhase = (cos: number): number => (1 - 0.49) / Math.pow(1 + 0.49 - 1.4 * cos, 1.5)
/** Lo que tapan de media en cada cuadro de la imagen del cielo. */
function coarse(cover: Uint8Array): Float32Array {
  const out = new Float32Array(W * H), kx = VEIL_W / W
  for (let j = 0; j < H / 2; j++) {
    const s0 = 1 - (2 * j) / H, s1 = 1 - (2 * (j + 1)) / H, r1 = Math.min(VEIL_H, Math.max(1, Math.round(s0 * s0 * VEIL_H))), r0 = Math.min(r1 - 1, Math.round(s1 * s1 * VEIL_H))
    for (let i = 0; i < W; i++) {
      let t = 0
      for (let r = r0; r < r1; r++) for (let c = i * kx, e = c + kx; c < e; c++) {
        const v = cover[r * VEIL_W + c]
        t += v * v
      }
      out[j * W + i] = t / ((r1 - r0) * kx * 65025)
    }
  }
  return out
}
