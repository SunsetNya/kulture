// La nieve bajo una bota y bajo un piolet. No es un soplido ni una ristra de chasquidos: lo que se aprieta cede a tirones, y cada tirón son
// decenas de roturas en unas milésimas, que se tapan unas a otras. Al ir apretándose cruje un poco más agudo. Cuando el pie ya no baja, lo que
// queda son granos cada vez más pequeños y más juntos: un siseo que se va. Ninguna rotura se oye suelta: sola, en limpio, suena a interferencia.
// Todo sale del mismo sitio (los dos oídos oyen lo mismo) y al mismo aire libre.

import { RATE } from "./aac.ts"
import { type Stereo, Sweep, clamp, dice, drifting, drop, edges, eq, eqBoth, ring, secs, silent, smooth } from "./dsp.ts"

type Ask = { readonly seconds?: number; readonly size: number; readonly pitch?: number; readonly ground?: string; readonly rnd: () => number }
export const GROUND: { readonly [name: string]: string } = { crust: "costra helada, la que más cruje", packed: "nieve pisada, fría y prieta", deep: "nieve honda y blanda, más grave" }

/** Una campana de Gauss, de media 0. */
const bell = (rnd: () => number): number => rnd() + rnd() + rnd() + rnd() - 2

/** Una rotura en la muestra `at`: un golpe que excita dos o tres modos de su trozo, de `hz` para arriba. `off`: lo que se aparta del centro del pie, en muestras. */
function crack(s: Stereo, at: number, hz: number, amp: number, off: number, rnd: () => number, cycles = 5): void {
  const tilt = 1 + 0.06 * off
  // Cada modo, con su signo: todos a una dejarían un agujero entre modo y modo
  for (const [k, a] of [[1, 1], [1.75 + 0.7 * rnd(), 0.7 * rnd()], [3 + 1.4 * rnd(), 0.4 * rnd()]]) {
    const f = hz * k, t60 = (cycles * (0.7 + 0.7 * rnd())) / f, phase = 0.9 * rnd(), sign = rnd() < 0.5 ? -amp : amp
    ring(s[0], at + Math.max(0, off), f, t60, sign * a * (2 - tilt), phase, 0.00005)
    ring(s[1], at + Math.max(0, -off), f, t60, sign * a * tilt, phase, 0.00005)
  }
}
/** Ruido que sale del mismo sitio, con un filtro que se mueve: `at(t)` da [hercios, estrecho, fuerza]. */
function rub(s: Stereo, from: number, seconds: number, rnd: () => number, at: (t: number) => readonly [number, number, number]): void {
  const f = new Sweep(), first = Math.round(from * RATE), n = Math.min(s[0].length - first, secs(seconds))
  for (let i = 0, a = 0, step = 0; i < n; i++) { if (i % 32 === 0) { const [hz, q, v] = at(i / RATE); f.set(hz, q); step = (v - a) / 32 } f.tick(2 * rnd() - 1); const y = a * f.band * Math.min(1, (n - i) / 3000); s[0][first + i] += y; s[1][first + i] += y; a += step }
}

/** El aire libre de alrededor, el mismo para todo lo que suena cerca: tres rebotes en la nieve y en la roca, y una cola corta. [segundos, cuánto] en cada oído. */
const AIR = [11, 12].map((seed) => {
  const rnd = dice(seed), taps: [number, number][] = [[0.0034, -0.13], [0.0083, 0.09], [0.0151, -0.07]].map(([t, k]) => [t * (0.94 + 0.12 * rnd()), k])
  for (let t = 0.016; t < 0.26; t += (0.4 + 1.2 * rnd()) / 1100) taps.push([t, (rnd() < 0.5 ? -1 : 1) * 0.021 * Math.exp(-t / 0.062)])
  return taps
})
/** Lo pone en ese aire. `k`: cuánto, sobre lo normal. */
export function outdoors(s: Stereo, k = 1): Stereo {
  s.forEach((x, c) => { const dry = eq(eq(x.slice(), "low", 3000, 0.6), "high", 180); for (const [t, a] of AIR[c]) { const d = secs(t), g = k * a; for (let i = d; i < x.length; i++) x[i] += g * dry[i - d] } })
  return s
}
/** Ninguna punta suelta: lo que en una milésima pasa de `top` decibelios sobre lo que suena a ±15 ms, baja a ese tope. Se mira de 300 Hz arriba, que es donde se oye el clic. */
function covered(s: Stereo, top = 8.5): Stereo {
  const n = s[0].length, step = 12, most = 10 ** (top / 10)
  for (let pass = 0; pass < 3; pass++) {
    const [l, r] = s.map((x) => eq(x.slice(), "high", 300)), sum = new Float64Array(n + 1), g = new Float32Array(Math.ceil(n / step) + 1).fill(1)
    for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + 0.5 * (l[i] * l[i] + r[i] * r[i])
    const mean = (a: number, b: number): number => (sum[clamp(b, 0, n)] - sum[clamp(a, 0, n)]) / (b - a)
    let any = false
    for (let i = 0; i < n; i += step) { const one = mean(i - 24, i + 24), near = 0.5 * (mean(i - 720, i - 96) + mean(i + 96, i + 720)); if (one > most * near + 1e-12) { any = true; const k = Math.sqrt((most * near + 1e-12) / one); for (let j = -3; j <= 3; j++) { const p = i / step + j; if (p >= 0 && p < g.length) g[p] = Math.min(g[p], k) } } }
    if (!any) break
    for (const x of s) for (let i = 0; i < n; i++) { const p = i / step, j = Math.floor(p); x[i] *= g[j] + ((g[j + 1] ?? g[j]) - g[j]) * (p - j) }
  }
  return s
}

type Snow = {
  /** Tirones por segundo con el pie bajando a su paso, lo que dura cada uno (segundos), cuántas roturas lleva y lo fuertes. */
  readonly pulls: number
  readonly burst: number
  readonly many: number
  readonly snap: number
  /** A qué altura cruje, y lo que sube al apretarse (0,3: un 30 %). */
  readonly hz: number
  readonly squeeze: number
  /** Los granos: cuántos por segundo, lo fuertes y a qué altura, en veces `hz`. */
  readonly grains: number
  readonly grit: number
  readonly bright: number
  /** La suela que roza, la nieve que se aprieta (300–500 Hz) y el hundimiento (100–250 Hz). */
  readonly rub: number
  readonly press: number
  readonly weight: number
  /** Lo que tarda en deshacerse cuando el pie ya no baja, en segundos, y por dónde se acaban los agudos. */
  readonly settle: number
  readonly top: number
}
export const SNOW: { readonly [ground: string]: Snow } = {
  crust: { pulls: 62, burst: 0.0015, many: 14, snap: 0.62, hz: 1900, squeeze: 0.35, grains: 7000, grit: 0.05, bright: 1.8, rub: 0.17, press: 0.75, weight: 0.5, settle: 0.17, top: 7500 },
  packed: { pulls: 100, burst: 0.0018, many: 14, snap: 0.45, hz: 1600, squeeze: 0.45, grains: 8000, grit: 0.05, bright: 1.7, rub: 0.22, press: 0.85, weight: 0.6, settle: 0.2, top: 6800 },
  deep: { pulls: 85, burst: 0.0045, many: 18, snap: 0.24, hz: 860, squeeze: 0.3, grains: 7000, grit: 0.035, bright: 2, rub: 0.25, press: 0.9, weight: 1, settle: 0.27, top: 5200 },
}
type Push = { readonly from?: number; readonly seconds: number; /** Lo deprisa que baja (1, lo normal) y lo que pesa encima, en cada momento. */ readonly sink: (t: number) => number; readonly load: (t: number) => number; readonly hz: number; readonly settle: number; readonly into: number }
/** La nieve cede bajo algo que baja: tirones, granos, lo que roza y, al parar, lo que se asienta. */
function givesWay(s: Stereo, k: Snow, { from = 0, seconds, sink, load, hz, settle, into }: Push, rnd: () => number): void {
  const n = secs(seconds + 1.7 * settle), step = 16, first = from * RATE, shut = 0.5 * seconds, patch = drifting(17, rnd), drag = drifting(23, rnd)
  /** Lo que se asienta: empieza con el pie, manda cuando para y se va sin escalón. */
  const calm = (t: number): number => 0.3 * smooth(t / into) * Math.exp((-2.6 * Math.max(0, t - shut)) / settle) * smooth((seconds + 1.7 * settle - t) / (0.6 * settle))
  let strain = 0, hold = 0.3 + 0.5 * rnd(), tight = 0, down = 0
  for (let i = 0; i < n; i += step) down += sink(i / RATE)
  for (let i = 0; i < n; i += step) {
    const t = i / RATE, v = sink(t), w = load(t)
    tight += v / down
    // Se carga con lo que baja el pie; al pasar de lo que aguanta, cede. Lo que más ha aguantado cede más fuerte y más grave
    strain += (v * k.pulls * step) / RATE
    // Casi parado ya no da tirones: uno tardío, encima del siseo, se oiría suelto
    if (strain > hold && v > 0.24) {
      const f = hz * (1 + k.squeeze * (tight - 0.35)) * Math.exp(0.22 * bell(rnd)) * hold ** -0.25, off = 1.6 * bell(rnd), long = k.burst * (0.7 + 0.6 * rnd()), a = (k.snap * hold ** 0.7 * w * Math.min(1, 1.9 * v)) / Math.sqrt(k.many / 12)
      for (let j = Math.round(k.many * (0.7 + 0.6 * rnd())); j > 0; j--) crack(s, first + i - long * Math.log((1 - rnd()) * (1 - rnd())) * RATE, f * Math.exp(0.6 * bell(rnd)), a * (0.3 + 0.7 * rnd()), off + bell(rnd), rnd)
      strain = 0
      hold = 0.55 + 0.9 * rnd() ** 1.5
    }
    // Los granos: con el pie, gruesos y a rodales; después, cada vez más finos, más flojos y más juntos
    const fall = calm(t), loud = v ** 0.8 * (0.45 + 1.1 * patch(t)) * w + fall, fine = fall / (v + fall + 1e-9)
    for (let left = k.grains * (1 + 0.9 * fine) * smooth(t / into) * (step / RATE); left > 0 && rnd() < left; left--) crack(s, first + i + step * rnd(), k.bright * hz * (1 + 0.25 * fine) * Math.exp(0.5 * bell(rnd)), k.grit * loud * (0.35 + 0.65 * rnd()) * (1 - 0.3 * fine), 2.2 * bell(rnd), rnd, 4)
  }
  rub(s, from, n / RATE, rnd, (t) => [1.5 * k.bright * hz * (0.8 + 0.4 * drag(t)), 0.6, k.rub * (sink(t) ** 0.8 * (0.5 + 0.8 * drag(t)) + 0.8 * calm(t))])
}
/** Una curva que sube hasta 1 en `up` y cae con `down`. */
const hump = (t: number, up: number, down: number): number => (t <= 0 ? 0 : smooth(t / up) * Math.exp(-Math.max(0, t - up) / down))

/** Una pisada con crampones: el pie se posa, el talón se hunde crujiendo y se frena, la puntera aprieta, y la nieve se asienta. */
export function crampon({ seconds: asked = 0.3, size, pitch, ground = "crust", rnd }: Ask): Stereo {
  const k = SNOW[ground] ?? SNOW.crust, seconds = Math.max(0.08, asked), settle = k.settle * (0.8 + 0.5 * rnd()), s = silent(seconds + 1.7 * settle + 0.25), heft = clamp(0.75 + 0.5 * size, 0.6, 1.8), hz = (pitch ?? k.hz) / heft ** 0.5
  // Cada pie cae a su manera: más de golpe o más posado; el talón manda, o la puntera
  const into = 0.016 + 0.02 * rnd(), toe = seconds * (0.32 + 0.2 * rnd()), push = 0.45 + 0.65 * rnd(), slow = seconds * (0.2 + 0.12 * rnd()), roll = 0.02 + 0.1 * seconds
  const sink = (t: number): number => hump(t, into, slow) + push * hump(t - toe, roll, 0.2 * seconds), load = (t: number): number => 0.65 + 0.5 * smooth(t / (0.7 * seconds))
  givesWay(s, k, { seconds, sink, load, hz, settle, into }, rnd)
  // El cuerpo: la nieve que se aprieta debajo y el peso que llega, sin retumbar
  const press = drifting(21, rnd), sway = drifting(13, rnd)
  rub(s, 0, seconds + settle, rnd, (t) => [330 + 170 * press(t), 0.9, k.press * heft * sink(t) ** 0.8 * (0.35 + 0.9 * press(t + 1))])
  rub(s, 0, seconds + settle, rnd, (t) => [135 + 70 * sway(t), 1, k.weight * heft * (hump(t, 1.5 * into, 1.3 * slow) + push * hump(t - toe, 1.3 * roll, 0.25 * seconds))])
  for (const [at, a] of [[0.3 * into, 1], [toe, 0.8 * push]]) for (const x of s) drop(x, at * RATE, 104, 0.11, 0.16 * k.weight * a * heft, 0.6, 0.025, 0.007)
  // Entre el cuerpo de la nieve (400 Hz) y el crujido hay un hueco: la bota lo tapa. Y el siseo de arriba, a raya
  eqBoth(eqBoth(eqBoth(s, "peak", 760, 1.2, -2.5), "highshelf", 5500, 0.7, -2), "low", k.top, 0.6)
  return edges(outdoors(covered(s)), 0.002, 0.08)
}
/** El piolet que se clava: la punta rompe la costra, el mango entra raspando y se frena, el golpe sordo del brazo y un «clac» que la nieve apaga. Con `seconds`, a ese tiempo se saca, y roza al salir. */
export function axe({ seconds, size, pitch = 1000, rnd }: Ask): Stereo {
  const s = silent((seconds ?? 0) + 0.75), k = (0.5 / clamp(size, 0.1, 2)) ** 0.5, hz = pitch * k, long = 0.13 + 0.05 * rnd(), lag = 0.02 + 0.035 * rnd(), ice: Snow = { ...SNOW.crust, pulls: 110, burst: 0.002, snap: 0.5, bright: 2.1, rub: 0.42, squeeze: -0.2, grit: 0.07 }
  for (let i = 0; i < 26; i++) crack(s, -0.0024 * Math.log((1 - rnd()) * (1 - rnd())) * RATE, hz * (0.8 + 2.2 * rnd() ** 1.5), 0.34 * (0.35 + 0.65 * rnd()), 1.5 * bell(rnd), rnd, 6)
  // La punta para un instante en lo duro y el mango entra detrás, más largo que el golpe
  const sink = (t: number): number => 0.75 * hump(t, 0.005, 0.03) + 0.85 * hump(t - lag, 0.028, 0.28 * long)
  givesWay(s, ice, { seconds: long, sink, load: () => 1, hz: 1.15 * hz, settle: 0.13, into: 0.004 }, rnd)
  rub(s, 0, 0.09, rnd, (t) => [360 * k, 0.9, 0.7 * hump(t, 0.004, 0.02)])
  for (const x of s) { drop(x, 0, 150 * k, 0.09, 0.32, 0.7, 0.014, 0.002); for (const [f, t60, a] of [[318, 0.045, 0.15], [474, 0.036, 0.13], [2150, 0.03, 0.035], [3480, 0.024, 0.028], [5230, 0.018, 0.018]]) ring(x, 0.0006 * RATE, f * k * (0.98 + 0.04 * rnd()), t60, a, 0, 0.0006) }
  // Al salir: el mango resbala por el agujero, cada vez más suelto, y caen unos granos
  if (seconds) { const out = 0.17 + 0.06 * rnd(), slip = drifting(19, rnd), from = Math.max(0, seconds - 0.4 * out), way = (t: number): number => Math.sin(Math.PI * clamp(t / out, 0, 1) ** 0.8) ** 2; givesWay(s, { ...ice, pulls: 60, snap: 0.05, grit: 0.022, rub: 0.12 }, { from, seconds: out, sink: (t) => way(t) + 1e-4, load: () => 1, hz: 0.95 * hz, settle: 0.12, into: 0.03 }, rnd); rub(s, from, out, rnd, (t) => [1500 + 1700 * (t / out), 0.8, 0.13 * way(t) * (0.5 + slip(t))]) }
  eqBoth(eqBoth(s, "peak", 4800, 0.7, 2), "low", 10000, 0.6)
  return edges(outdoors(covered(s)), 0.0003, 0.08)
}
