// Cómo suena una cosa por ser como es: de qué está hecha, qué forma y qué medidas tiene, si está suelta o agarrada y con qué se le da. De ahí
// salen sus modos (decenas o cientos, no cuatro), lo que tarda en apagarse cada uno y cuánto de cada uno llega al aire. Las cuentas son las de
// un libro de acústica: placas y barras que se doblan, bloques, aros, láminas con curva y parches; el golpe, el de dos cosas que se aplastan.

import { KultureError, suggest } from "../core/errors.ts"
import { RATE } from "./aac.ts"
import { type Stereo, TAU, clamp, dice, mix, ring, secs, silent, smooth } from "./dsp.ts"

/** Una materia: a qué velocidad corre el sonido por ella (m/s), lo que pesa (kg/m³), lo que se come de cada vuelta, lo que aguanta que la aprieten (Pa) y lo áspera que es (0 a 1). */
export type Matter = { readonly does: string; readonly c: number; readonly rho: number; readonly loss: number; readonly E: number; readonly rough: number }
export const MATTER: { readonly [name: string]: Matter } = {
  steel: { does: "acero", c: 5100, rho: 7800, loss: 0.0002, E: 2e11, rough: 0.25 }, iron: { does: "hierro", c: 4600, rho: 7300, loss: 0.0045, E: 1.4e11, rough: 0.45 }, bronze: { does: "bronce", c: 3500, rho: 8700, loss: 0.0009, E: 1.1e11, rough: 0.2 },
  brass: { does: "latón, monedas", c: 3700, rho: 8500, loss: 0.0005, E: 1e11, rough: 0.2 }, aluminium: { does: "aluminio", c: 5050, rho: 2700, loss: 0.0018, E: 7e10, rough: 0.2 }, tin: { does: "hojalata", c: 4700, rho: 7600, loss: 0.004, E: 1.5e11, rough: 0.35 }, gold: { does: "oro", c: 2100, rho: 19000, loss: 0.003, E: 7.8e10, rough: 0.15 },
  glass: { does: "vidrio", c: 5300, rho: 2500, loss: 0.0016, E: 7e10, rough: 0.05 }, ceramic: { does: "cerámica, loza", c: 4700, rho: 2300, loss: 0.003, E: 6e10, rough: 0.15 }, ice: { does: "hielo", c: 3300, rho: 917, loss: 0.012, E: 9e9, rough: 0.25 },
  stone: { does: "piedra", c: 4200, rho: 2600, loss: 0.014, E: 5e10, rough: 0.8 }, concrete: { does: "hormigón", c: 3400, rho: 2300, loss: 0.022, E: 3e10, rough: 0.75 }, brick: { does: "ladrillo, teja", c: 2700, rho: 1900, loss: 0.016, E: 1.5e10, rough: 0.8 },
  oak: { does: "madera dura", c: 4000, rho: 720, loss: 0.014, E: 1.2e9, rough: 0.5 }, pine: { does: "madera blanda, tablas", c: 4700, rho: 460, loss: 0.019, E: 6e8, rough: 0.55 }, bamboo: { does: "bambú", c: 4800, rho: 700, loss: 0.01, E: 1.5e9, rough: 0.3 }, cardboard: { does: "cartón", c: 1700, rho: 650, loss: 0.06, E: 1e8, rough: 0.5 },
  bone: { does: "hueso", c: 3400, rho: 1900, loss: 0.03, E: 1.5e10, rough: 0.35 }, plastic: { does: "plástico", c: 1700, rho: 1150, loss: 0.045, E: 2.5e9, rough: 0.2 }, rubber: { does: "goma", c: 120, rho: 1150, loss: 0.2, E: 6e6, rough: 0.4 }, leather: { does: "cuero", c: 380, rho: 900, loss: 0.16, E: 6e7, rough: 0.5 },
  flesh: { does: "carne, un cuerpo", c: 60, rho: 1050, loss: 0.45, E: 3e5, rough: 0.3 }, cloth: { does: "tela", c: 90, rho: 300, loss: 0.5, E: 2e5, rough: 0.6 }, earth: { does: "tierra", c: 220, rho: 1500, loss: 0.35, E: 3e7, rough: 0.8 },
}
/** Nombres corrientes que llevan a una de ellas. */
const ALSO: { readonly [name: string]: string } = { metal: "steel", wood: "oak", acero: "steel", hierro: "iron", bronce: "bronze", madera: "oak", piedra: "stone", vidrio: "glass", cristal: "glass", marble: "stone", granite: "stone", copper: "bronze", silver: "brass", skin: "flesh", dirt: "earth", soil: "earth", mud: "earth", porcelain: "ceramic", clay: "ceramic", terracotta: "brick" }
export function matterOf(name: string, path = "of"): Matter {
  const m = MATTER[name] ?? MATTER[ALSO[name] ?? ""]
  if (!m) throw new KultureError("bad_params", `No sé cómo suena "${name}".`, { path, received: name, hint: `Hay: ${Object.keys(MATTER).join(", ")}.${suggest(name, Object.keys(MATTER))}` })
  return m
}

export const SHAPES: { readonly [name: string]: string } = {
  plate: "una chapa o una tabla [largo, ancho, grueso]", blade: "una hoja o una barra larga y fina [largo, ancho, grueso]", rod: "un palo o una vara [largo, grueso]", tube: "un tubo hueco [largo, grueso, pared]", shell: "una chapa con curva: un casco, un escudo, una hombrera [largo, ancho, grueso]", block: "un bloque macizo [largo, ancho, alto]",
  ring: "un aro, un eslabón [diámetro, grueso]", disc: "un disco, una moneda [diámetro, grueso]", skin: "un parche tenso [diámetro]; `pitch`, su tono", vessel: "un cacharro hueco de boca abierta: un vaso, un cuenco, una campana [diámetro, pared]", box: "una caja o un cajón de tablas [largo, ancho, alto]; por dentro, aire",
}
export type Thing = {
  readonly of: string
  readonly shape: string
  /** En metros, según la forma. */
  readonly size: readonly number[]
  /** De 0, colgando suelta, a 1, atada, agarrada o apoyada del todo. */
  readonly held?: number
  /** Lo que se curva, en metros de radio: solo `shell`. */
  readonly curve?: number
  /** Hercios de su primer tono, para afinarla. */
  readonly pitch?: number
}
export type Mode = { hz: number; t60: number; l: number; r: number }

const AIR = 343, TOP = 17500, MOST = 420
/** Lo que mide de verdad una cosa según su forma: [largo, ancho, grueso], con lo que falte puesto a ojo. */
function sized({ shape, size }: Thing): readonly [number, number, number] {
  const [a, b, c] = size
  if (shape === "rod") { const t = b ?? a / 30; return [a, t, t] }
  if (shape === "tube") { const t = b ?? a / 20; return [a, t, c ?? t / 14] }
  if (shape === "ring" || shape === "vessel") return [a, a, b ?? a / (shape === "ring" ? 7 : 40)]
  if (shape === "disc") return [a * 0.89, a * 0.89, b ?? a / 14]
  if (shape === "skin") return [a, a, 0.001]
  if (shape === "block" || shape === "box") return [a, b ?? a * 0.8, c ?? (b ?? a) * 0.65]
  if (shape === "blade") return [a, b ?? a / 20, c ?? a / 220]
  return [a, b ?? a * 0.7, c ?? a / 160]
}
/** Lo que pesa, en kilos. */
export function weightOf(o: Thing): number {
  const [L, W, H] = sized(o), { rho } = matterOf(o.of), v = o.shape === "rod" ? 0.785 * L * W * W : o.shape === "tube" ? Math.PI * L * W * H : o.shape === "ring" ? Math.PI * L * 0.785 * H * H : o.shape === "vessel" ? 2.6 * L * L * H : o.shape === "box" ? 2 * 0.012 * (L * W + L * H + W * H) : L * W * H
  return Math.max(1e-4, rho * v)
}
/** Lo que de ella nota el golpe: de una chapa fina, solo el trozo al que le da tiempo a llegar la onda mientras se tocan. Por eso una chapa grande suena a chapa y no a bulto. */
export function struckWeight(o: Thing): number {
  const [, , H] = sized(o), m = matterOf(o.of), whole = weightOf(o) / (1 - 0.85 * (o.held ?? 0.3))
  return o.shape === "block" || o.shape === "rod" || o.shape === "ring" || m.loss > 0.12 ? whole : Math.min(whole, 8.5e-4 * m.rho * m.c * (o.shape === "box" ? 0.012 : H) ** 2)
}
/** Los hercios de cada modo, con lo que se nota que se le dé en un sitio o en otro: [hz, cuánto]. */
function pitches(o: Thing, at: number, rnd: () => number): [number, number][] {
  const m = matterOf(o.of), [L, W, H] = sized(o), out: [number, number][] = [], off = (): number => 1 + 0.05 * (rnd() - 0.5), K = 0.4534 * m.c
  /** Lo que se mueve la cosa en el punto del golpe: la forma del modo ahí. */
  const there = (n: number, u: number): number => Math.abs(Math.cos(Math.PI * n * u + 0.35 * (rnd() - 0.5))), u = clamp(at, 0.02, 0.98), v = 0.18 + 0.64 * rnd()
  const push = (hz: number, k: number): void => { if (hz > 18 && hz < TOP && k > 0.02) out.push([hz * off(), k]) }
  if (o.shape === "block") {
    for (let a = 0; a < 26; a++) for (let b = 0; b < 26; b++) for (let c = 0; c < 26; c++) { if (!(a + b + c)) continue; const hz = (m.c / 2) * Math.hypot(a / L, b / W, c / H) * 0.62; if (hz > TOP) break; push(hz, there(a, u) * there(b, v) * (0.5 + 0.5 * rnd())) }
  } else if (o.shape === "ring" || o.shape === "vessel") {
    // Un aro se hace ovalado, trébol, cuadrado… Un cacharro, igual, y además por alturas
    const R = L / 2, k = (m.c * H) / (Math.sqrt(12) * TAU * R * R)
    for (let n = 2; n < 40; n++) { const f = (k * n * (n * n - 1)) / Math.sqrt(n * n + 1); if (f > TOP) break; for (const s of [1, 1.012 + 0.02 * rnd()]) push(f * s, there(n, u)); if (o.shape === "vessel") for (let q = 1; q < 5; q++) push(f * Math.sqrt(1 + (q * 1.9) ** 2 / n), there(n, u) * 0.6 / q); else for (const [q, g] of [[0.74, 0.7], [1.22, 0.8], [1.63, 0.7], [2.08, 0.5], [2.71, 0.4]]) push(f * q * (0.94 + 0.12 * rnd()), g * there(n, u)) }
    // El culo de un cacharro es un disco grueso, y también suena
    if (o.shape === "vessel") for (const l of [10.2, 21.3, 34.9, 39.8, 51, 60.8, 69.7, 84.6, 88.9, 111, 120, 140]) push((m.c * 1.6 * H * l) / (3.3 * TAU * (0.42 * L) ** 2), 0.3 + 0.3 * rnd())
  } else if (o.shape === "disc") {
    // Un disco suelto: sus dibujos son de abanico y de anillo (los números son los de Leissa)
    const k = (m.c * H) / (3.3 * TAU * (o.size[0] / 2) ** 2)
    for (const l of [5.36, 9, 12.4, 20.5, 21.8, 33.5, 35.2, 38.4, 47.4, 52.9, 59.8, 63.5, 73.5, 84.4, 87.8, 97, 102, 113, 125, 134, 148, 160, 172, 190]) for (const s of [1, 1.006 + 0.01 * rnd()]) push(k * l * s, 0.45 + 0.55 * rnd())
  } else if (o.shape === "skin") {
    for (const [r, k] of [[1, 1], [1.594, 0.8], [2.136, 0.7], [2.296, 0.75], [2.653, 0.6], [2.918, 0.6], [3.156, 0.5], [3.5, 0.5], [3.6, 0.45], [4.06, 0.4], [4.15, 0.4], [4.6, 0.35], [4.83, 0.3], [5.13, 0.3], [5.54, 0.25], [6.1, 0.22], [6.75, 0.2], [7.4, 0.16], [8.2, 0.13]] as const) push(((o.pitch ?? 60 / L) * r), k * (0.7 + 0.6 * rnd()))
  } else if (o.shape === "blade" || o.shape === "rod" || o.shape === "tube") {
    const soft = o.shape === "tube" ? Math.sqrt(2) * W * 0.87 : H, side = o.shape === "blade" ? W : soft
    for (let n = 1; n < 90; n++) { const f = (K * soft * (n + 0.5) ** 2) / (L * L); if (f > TOP) break; push(f / Math.sqrt(1 + (f * soft) / (0.55 * m.c)), there(n, u)) }
    for (let n = 1; n < 60; n++) { const f = (K * side * (n + 0.5) ** 2) / (L * L); if (f > TOP) break; push((f * 1.013) / Math.sqrt(1 + (f * side) / (0.35 * m.c)), there(n, u) * 0.8) }
    // Se retuerce, y cuando es ancha se dobla también a lo ancho
    if (o.shape === "blade") { for (let n = 1; n < 120; n++) { const f = (n * 0.62 * m.c * H * 2) / (2 * L * W); if (f > TOP) break; push(f, there(n, u) * 0.75) } for (let q = 1; q < 8; q++) for (let n = 0; n < 40; n++) { const f = K * H * ((n / L) ** 2 + ((q + 0.5) / W) ** 2); if (f > TOP) break; push(f, 0.8 * there(n, u)) } }
    if (o.shape === "tube") { const R = W / 2, k = (m.c * H) / (Math.sqrt(12) * TAU * R * R); for (let n = 2; n < 14; n++) for (let q = 0; q < 12; q++) { const f = ((k * n * (n * n - 1)) / Math.sqrt(n * n + 1)) * Math.sqrt(1 + (q * R * 1.4) / L); if (f > TOP) break; push(f, 0.7 * there(n, u) * there(q, v)) } }
  } else {
    // Placas. Con curva, las ondas que la cruzan van mucho más tiesas que las que la siguen
    const w = o.shape === "box" ? 0.012 : H, bend = o.shape === "shell" ? m.c / (TAU * (o.curve ?? 0.45 * Math.min(L, W))) : 0, faces = o.shape === "box" ? [[L, W], [L, H], [W, H]] : [[L, W]]
    for (const [A, B] of faces) for (let a = 0; a < 90; a++) for (let b = 0; b < 90; b++) {
      if (a + b < (o.shape === "plate" ? 2 : 1)) continue
      const x = (a + 0.25) / A, y = (b + 0.25) / B, flat = K * w * (x * x + y * y), f = Math.hypot(flat, bend * (x * x) / (x * x + y * y))
      if (flat > TOP) break
      push(f, there(a, u) * there(b, v))
    }
    // El aire de dentro de una caja: un «bum» hueco, corto
    if (o.shape === "box") for (const [a, b, c, k] of [[0, 0, 0, 1.6], [1, 0, 0, 1], [0, 1, 0, 0.8], [0, 0, 1, 0.6], [1, 1, 0, 0.5]]) push(a + b + c ? (AIR / 2) * Math.hypot(a / L, b / W, c / H) : 55 / Math.cbrt(L * W * H), 2.2 * k)
  }
  if (o.pitch && out.length) { const base = Math.min(...out.map((x) => x[0])), k = o.pitch / base; for (const x of out) x[0] *= k }
  return out
}
/** Lo que tarda un golpe entre dos cosas, de que se tocan a que se separan, en segundos (Hertz). */
export function touching(a: Matter, b: Matter, kilos: number, speed: number, point = 0.012): number {
  const E = 1 / (1 / a.E + 1 / b.E)
  return clamp(2.87 * (kilos ** 2 / (point * E * E * Math.max(0.05, speed))) ** 0.2, 0.00004, 0.022)
}
/** Lo que le queda a un tono de `hz` cuando el golpe dura `long`: un golpe largo y blando no mueve lo agudo. */
export function blunt(hz: number, long: number): number { const x = hz * long; return Math.abs(x - 0.5) < 0.02 ? 0.785 : 1 / (1 + 3.2 * x * x) + 0.12 * Math.abs(Math.cos(Math.PI * x) / (1 - 4 * x * x)) }

/** Lo suyo de cada cosa: la misma espada tiene siempre las mismas notas, se le dé donde se le dé y las veces que sea. */
const ownDice = ({ of, shape, size, curve = 0 }: Thing): (() => number) => dice([...`${of} ${shape} ${size.map((x) => x.toPrecision(5))} ${curve}`].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7) % 1_000_003)
/** Una campana de Gauss, de media 0 y ancho 1. */
export const bell = (rnd: () => number): number => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(TAU * rnd())
/** Los modos de una cosa a la que se le da un golpe de `long` segundos en `at` (0, la punta; 0,5, el centro), ya con lo que tardan en irse y lo que llega a cada oído. */
export function modesOf(o: Thing, { long, at = 0.3, rnd }: { readonly long: number; readonly at?: number; readonly rnd: () => number }): Mode[] {
  const m = matterOf(o.of), [L, W, H] = sized(o), held = o.held ?? 0.3, big = o.shape === "blade" || o.shape === "rod" || o.shape === "tube" ? 0.5 * W : o.shape === "ring" ? H : 0.5 * Math.sqrt(L * W), thin = o.shape === "block" ? Math.min(L, W, H) : o.shape === "box" ? 0.012 : H
  // Una tira da al aire la mitad que una chapa: lo que empuja por delante se le escapa por los lados
  const mine = ownDice(o), own = pitches(o, at, mine), deep = Math.min(MOST / 2, own.reduce((s, x) => s + (x[0] <= 900 ? 1 : 0), 0)), keep = own.length > MOST ? (MOST - deep) / (own.length - deep) : 1, air = (AIR * AIR * Math.sqrt(12)) / (TAU * m.c * thin), shed = ((o.shape === "blade" || o.shape === "rod" ? 0.5 : 1) * 415) / (m.rho * thin)
  const out: Mode[] = [], slim = o.shape === "blade" || o.shape === "rod" || o.shape === "tube" ? 0.7 : 0.35
  for (const [hz, k] of own) {
    // De las que se amontonan arriba bastan unas cuantas, algo más fuertes
    const some = keep < 1 && hz > 900
    if (some && mine() > keep) continue
    // Por debajo de cierta altura el aire le da la vuelta y casi no suena; por encima, suena mucho y se apaga antes
    const x = hz / air, loud = x < 1 ? 0.06 + 0.94 * x ** 1.1 : 1, ka = (TAU * hz * big) / AIR, reach = (ka * ka) / (1 + ka * ka)
    const grip = held * held * (30 + 900 * (260 / (hz + 260)) + 0.012 * hz) + Math.max(0, held - 0.85) * 2400, slow = 1.2 + Math.PI * hz * m.loss + shed * loud * reach * reach + grip
    // No todas llegan igual: en las grabaciones de espadas y cadenas mandan unas pocas, veinte decibelios por encima de la mayoría. Y de un golpe a otro cambia algo
    const luck = Math.exp(slim * bell(mine) + 0.22 * bell(rnd))
    const a = (k * luck * Math.sqrt(loud * reach + 0.002) * blunt(hz, long)) / (some ? Math.sqrt(keep) : 1), far = smooth((hz - 350) / 1500), side = far * (mine() - 0.5) * 1.5, flip = mine() < 0.5 * far ? -1 : 1
    out.push({ hz, t60: (6.91 / slow) * Math.exp(0.35 * bell(mine)), l: a * (1 - side), r: a * (1 + side) * flip })
  }
  return out
}
/** Lo fuerte que sale, para que dos cosas distintas se puedan comparar. */
export const power = (modes: readonly Mode[]): number => Math.sqrt(modes.reduce((s, { l, r }) => s + 0.5 * (l * l + r * r), 0)) || 1
/** Suma los modos en `out` desde la muestra `at`. */
export function sound(out: Stereo, at: number, modes: readonly Mode[], k: number, long: number, rnd: () => number): void {
  for (const { hz, t60, l, r } of modes) { const p = rnd() * TAU, soft = Math.min(0.002, long * 0.35); ring(out[0], at, hz, t60, k * l, p, soft); ring(out[1], at, hz, t60, k * r, p + (hz > 900 ? 0.9 * (rnd() - 0.5) : 0), soft) }
}
export const seeded = dice
export { RATE, clamp, mix, secs, silent }
