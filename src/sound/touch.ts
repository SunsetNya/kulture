// Lo que les pasa a las cosas y suena: que se golpeen, que rocen, que rueden, que se partan, que caigan muchas a la vez; y lo que suena sin
// que haya cosa: el aire que corta una espada, una explosión, un chorro, la electricidad. Cada una es una capa de sound.design. Qué suena de
// cada objeto lo dice matter.ts; aquí, cómo se le hace sonar.

import { type Mode, type Thing, blunt, matterOf, modesOf, bell, power, sound, struckWeight, touching, weightOf } from "./matter.ts"
import { RATE } from "./aac.ts"
import { type Stereo, Sweep, TAU, blep, clamp, dice, drifting, drop, eq, eqBoth, grains, mix, puff, resonate, secs, silent, smooth } from "./dsp.ts"

export type Dice = () => number
const white = (rnd: Dice): number => 2 * rnd() - 1
/** De 0 a 1 a metros por segundo: de un roce a un martillazo. */
export const speedOf = (force: number): number => 0.25 * 60 ** clamp(force, 0, 1)
/** Un valor suelto, o una curva [[segundo, valor], …] que va suave de punto a punto. */
export type Curve = number | readonly (readonly [number, number])[]
export const along = (c: Curve): ((t: number) => number) => {
  if (typeof c === "number") return () => c
  return (t) => { if (t <= c[0][0]) return c[0][1]; for (let i = 1; i < c.length; i++) if (t < c[i][0]) return mix(c[i - 1][1], c[i][1], smooth((t - c[i - 1][0]) / Math.max(1e-4, c[i][0] - c[i - 1][0]))); return c.at(-1)![1] }
}
/** Ruido por un filtro que se mueve: `f(t)` da [hercios, estrecho, fuerza]. En estéreo, cada lado con su ruido. */
export function hiss(out: Stereo, rnd: Dice, f: (t: number, side: number) => readonly [number, number, number], { at = 0, long = out[0].length / RATE, low = false }: { at?: number; long?: number; low?: boolean } = {}): void {
  const from = Math.max(0, Math.round(at * RATE)), n = Math.min(out[0].length - from, secs(long)), same = Math.floor(rnd() * 1e6)
  // Lo que suena en un sitio llega casi igual a los dos oídos: con un ruido distinto en cada uno, parece que llueve alrededor
  out.forEach((x, c) => { const s = new Sweep(), both = dice(same), own = dice(same + 1 + c); for (let i = 0, a = 0, step = 0; i < n; i++) { if (i % 32 === 0) { const [hz, q, v] = f(i / RATE, c); s.set(hz, q); step = (v - a) / 32 } s.tick(0.86 * white(both) + 0.51 * white(own)); x[from + i] += a * (low ? s.low : s.band); a += step } })
}

// ------------------------------------------------------------------ golpear

export type Hit = {
  readonly it: Thing
  /** Con qué. Sin decirlo, algo duro y pequeño que no se oye. */
  readonly with?: Thing
  /** De 0 a 1. */
  readonly force: number
  /** Dónde: 0, en la punta; 0,5, en medio. */
  readonly at: number
  /** Lo que tiemblan las piezas unas contra otras después del golpe, de 0 a 1. */
  readonly loose: number
  /** Cuántas veces rebota, y en cuánto. */
  readonly bounces: number
}
/** Un golpe seco en la muestra `at0`. Lo que cruje el contacto, lo que resuenan las dos cosas y el empujón de aire de lo que pesa. */
export function strike(out: Stereo, at0: number, { it, with: by, force, at }: Pick<Hit, "it" | "with" | "force" | "at">, k: number, rnd: Dice, kept?: { a?: Mode[]; b?: Mode[] }, off = 1): void {
  const A = matterOf(it.of), B = matterOf(by?.of ?? "stone", "with"), ma = weightOf(it) / (1 - 0.85 * (it.held ?? 0.3)) , mb = by ? weightOf(by) : 0.15, kilos = (ma * mb) / (ma + mb), v = speedOf(force), na = struckWeight(it), nb = by ? struckWeight(by) : 0.15, long = touching(A, B, (na * nb) / (na + nb), v) * (1 + 1.6 * Math.max(A.rough, by ? B.rough : 0) ** 2)
  const a0 = kept?.a ?? modesOf(it, { long, at, rnd }), a = off === 1 ? a0 : a0.map((m) => ({ ...m, hz: m.hz * off })), b = by ? kept?.b ?? modesOf(by, { long, at: 0.15 + 0.3 * rnd(), rnd }) : []
  if (kept) { kept.a = a0; kept.b = b }
  const pa = power(a), pb = by ? power(b) : 1, loud = k * (0.12 + 0.88 * clamp(force, 0, 1) ** 1.3), share = by ? clamp(0.5 + 0.5 * Math.log10(pa / pb), 0.15, 0.85) : 1
  // Lo que resuena: cuantos más modos y mejor se oyen, más; lo muy blando no resuena, solo empuja
  const dead = (m: typeof A): number => (m.loss > 0.12 ? 0.18 : m.rough > 0.55 ? 0.55 : m.loss > 0.03 ? 0.55 : 1), deadA = dead(A), deadB = by ? dead(B) : 0
  sound(out, at0, a, (loud * share * deadA * (1 - 0.45 * A.rough)) / pa, long, rnd)
  if (by) sound(out, at0, b, (loud * (1 - share) * deadB * (1 - 0.45 * B.rough)) / pb, long, rnd)
  // El contacto: ni un clic ni un tono, miles de puntas que se aplastan. Lo duro es corto y agudo; lo blando, largo y sordo
  const rough = Math.max(A.rough, by ? B.rough : 0.3), edge = clamp(0.42 / long, 160, 9500), hard = Math.min(1, 0.0012 / long)
  // El chasquido es uno, y llega igual a los dos oídos; lo que cruje detrás ya se abre
  const same = Math.floor(rnd() * 1e6)
  for (const x of out) {
    puff(x, at0, edge, 0.0006 + 1.6 * long, loud * (0.5 + 0.7 * rough), dice(same), 0.5, Math.min(0.0015, long * 0.3))
    puff(x, at0, clamp(edge * 0.35, 90, 3200), 0.002 + 3 * long * (0.4 + rough), loud * (0.35 + 0.5 * rough) * (1 - 0.6 * hard), rnd, 0.6, long * 0.3)
    if (rough > 0.4 && hard > 0.2) puff(x, at0 + secs(0.0015), 5200, 0.004 + 0.006 * rough, 0.22 * loud * rough, rnd, 0.5)
  }
  // Lo que pesa, contra algo que no cede (el suelo, una puerta, un cuerpo), empuja aire: un bulto grave y corto. Dos espadas, no
  const still = Math.max(ma > 40 ? it.held ?? 0.3 : 0, by && mb > 15 ? by.held ?? 0.3 : 0), heavy = clamp(Math.log10(kilos / 0.35) / 1.9, 0, 1) * smooth((still - 0.4) / 0.4) * (A.rough > 0.55 && (by ? B.rough : 0) > 0.55 && Math.min(A.E, B.E) > 1e9 ? 0.4 : 1), body = clamp(135 / Math.max(0.3, kilos) ** 0.2, 45, 180) * 2 ** (0.7 * (rnd() - 0.5))
  if (heavy > 0) for (const x of out) drop(x, at0, body, 0.05 + 0.09 * heavy, loud * heavy * (0.22 + 0.75 * (1 - hard)), 0.8, 0.014, 0.0008 + 0.4 * long)
}
/** El golpe entero, con lo que tiembla y lo que rebota. */
export function hit(out: Stereo, t: number, h: Hit, k: number, rnd: Dice): void {
  const kept = {}
  strike(out, secs(t), h, k, rnd, kept)
  // Dos cosas duras casi nunca se tocan una sola vez: repiquetean unos milisegundos
  const many = Math.round(h.loose * 9)
  for (let i = 0, s = t; i < many; i++) { s += (0.0025 + 0.011 * rnd()) * (1 + 0.35 * i); strike(out, secs(s), { ...h, force: clamp(h.force * (0.75 - 0.06 * i) * (0.6 + 0.6 * rnd()), 0.03, 1), at: clamp(h.at + 0.3 * (rnd() - 0.5), 0.03, 0.97) }, k * 0.5 * (1 - i / (many + 1)), rnd) }
  for (let i = 0, s = t, gap = 0.16 * (0.5 + 0.7 * h.force); i < h.bounces; i++) { s += gap * (0.92 + 0.16 * rnd()); gap *= 0.6 + 0.12 * rnd(); strike(out, secs(s), { ...h, force: clamp(h.force * 0.72 ** (i + 1), 0.02, 1), at: clamp(0.5 + 0.8 * (rnd() - 0.5), 0.03, 0.97) }, k * 0.8 * 0.72 ** (i + 1), rnd) }
}

// ------------------------------------------------------------------ rozar, arrastrar, rodar

export type Rub = { readonly it: Thing; readonly on?: string; readonly long: number; /** Lo deprisa que va, de 0 a 1, a lo largo del roce. */ readonly speed: Curve; /** Lo fuerte que aprieta. */ readonly press: number; /** A tirones: de 0, seguido, a 1, una puerta que cruje. */ readonly jerk: number; /** Rueda en vez de rozar. */ readonly roll?: boolean }
export function rub(out: Stereo, t0: number, { it, on = "stone", long, speed, press, jerk, roll }: Rub, k: number, rnd: Dice): void {
  const A = matterOf(it.of), B = matterOf(on, "on"), rough = 0.5 * (A.rough + B.rough), v = along(speed), n = secs(long), lead = modesOf(it, { long: 0.00012 + (roll ? 0.0012 : 0), at: 0.3, rnd }), p = power(lead), edge = drifting(17, rnd), slow = drifting(3.1, rnd), hum = drifting(9, rnd)
  out.forEach((o, c) => {
    // Lo áspero, leído a la velocidad que se va: más deprisa, más agudo y más fuerte
    const x = new Float32Array(n), f = new Sweep(), g = new Sweep()
    let phase = rnd(), stuck = 0, amp = 0, step = 0, rate = 0, give = 1
    for (let i = 0; i < n; i++) {
      const t = i / RATE
      if (i % 32 === 0) {
        const w = clamp(v(t), 0, 1.5), end = Math.min(1, t / 0.012, (long - t) / 0.03)
        f.set(clamp((roll ? 180 : 700) + (roll ? 900 : 5200) * w * (1.2 - 0.7 * rough), 90, 12000), 0.55)
        g.set(clamp(240 + 900 * w, 80, 4000), 0.7)
        step = (end * w ** 0.8 * (0.55 + 0.6 * edge(t)) * (0.7 + 0.5 * slow(t)) - amp) / 32
        // A tirones: se agarra, se tensa y se suelta, muchas veces por segundo. Eso tiene altura, y sube y baja con lo que cuesta
        rate = (18 + 620 * w ** 1.2 * (0.45 + 1.1 * hum(t) * slow(t))) / RATE
      }
      amp += step
      const grit = white(rnd)
      f.tick(grit)
      g.tick(grit)
      phase += rate * give
      if (phase >= 1) { phase -= 1; stuck = 5.5 * (0.7 + 0.5 * rnd()); give = 1 + 0.05 * (rnd() - 0.5) } else stuck *= 0.55
      x[i] = amp * ((1 - 0.93 * jerk) * (f.band * (0.4 + 0.9 * (1 - rough)) + g.band * (0.3 + rough)) + jerk * stuck)
    }
    // Rozar piedra o tierra salta granos: chasquidos sueltos
    const crumbs = (40 + 700 * rough * rough * press) * (1 - 0.9 * jerk)
    grains(0, n, crumbs, rnd, (at) => { const w = clamp(v(at / RATE), 0, 1.5); puff(x, at, 900 + 5200 * rnd() ** 1.5, 0.0004 + 0.0022 * rough * rnd(), 1.5 * rough * w * rnd() ** 3, rnd, 0.8) })
    const y = new Float32Array(n)
    resonate(y, x, lead.map((m) => [m.hz, Math.min(m.t60, 1.6), (c ? m.r : m.l) / p] as const))
    const from = secs(t0), dead = A.loss > 0.12 ? 0.15 : 1
    for (let i = 0; i < n && from + i < o.length; i++) o[from + i] += k * press ** 0.6 * (0.55 * x[i] + 2.6 * dead * y[i])
  })
}

export type Creak = { readonly it: Thing; /** Los hercios de lo que se agarra y se suelta, a lo largo: por debajo de 150, carraca; por encima de 400, chirrido. */ readonly hz: Curve; readonly long: number; /** De 0, seguido, a 1, a trompicones. */ readonly broken: number }
/** Algo que se agarra y se suelta muchas veces por segundo: una bisagra, una rama, un freno, un cuero. Es casi una nota, con sus armónicos, que resbala, se para y vuelve en otra altura; el cuerpo de la cosa le da el color. */
export function creak(out: Stereo, t0: number, { it, hz, long, broken }: Creak, k: number, rnd: Dice): void {
  const n = secs(long), f = along(hz), x = new Float32Array(n), body = modesOf(it, { long: 0.00012, at: 0.2, rnd }).sort((a, b) => b.l * b.l + b.r * b.r - a.l * a.l - a.r * a.r).slice(0, 60), p = power(body), wob = drifting(2.3, rnd), grip = drifting(13, rnd), air = new Sweep(), low = new Sweep()
  const legs: { a: number; b: number; up: number; k: number }[] = []
  for (let t = 0; t < long; ) { const go = Math.min(long - t, (0.07 + 0.5 * rnd() ** 1.4) * (1 + 3 * (1 - broken))); legs.push({ a: t, b: t + go, up: broken * 0.45 * bell(rnd), k: 0.45 + 0.55 * rnd() }); t += go + broken * 0.16 * rnd() ** 1.6 }
  let phase = 0, every = 1, hard = 1, leg = 0
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    while (leg < legs.length - 1 && t >= legs[leg + 1].a) leg++
    const L = legs[leg], on = clamp((t - L.a) / 0.007, 0, 1) * clamp((L.b - t) / 0.02, 0, 1), now = Math.max(12, f(t) * 2 ** (L.up + 0.22 * (wob(t) - 0.5) + 0.12 * ((t - L.a) / Math.max(0.05, L.b - L.a) - 0.5))), dt = Math.min(0.4, (now * every) / RATE)
    if (i % 32 === 0) { low.set(clamp(3.6 * now + 700, 300, 9000), 0.6); air.set(clamp(2.7 * now + 500, 400, 7000), 0.8) }
    phase += dt
    if (phase >= 1) { phase -= 1; every = clamp(1 + (0.02 + 0.13 * broken) * bell(rnd), 0.4, 1.8); hard = 1 - (now < 200 ? 0.85 : 0.5) * rnd() }
    // Se tensa despacio y salta de golpe
    const slip = Math.exp(-phase * (2.2 + 2.6 * broken)), grit = white(rnd), pull = hard * (slip - 0.32) * (1 + 0.55 * grit)
    low.tick(pull); air.tick(grit * slip)
    x[i] = on * L.k * (0.45 + 0.8 * grip(t)) * (0.8 * low.low + (0.3 + 0.35 * broken) * air.band)
  }
  const from = secs(t0)
  out.forEach((o, c) => { const y = new Float32Array(o.length - from); resonate(y, x, body.map((m) => [m.hz, Math.min(m.t60, 0.16), (c ? m.r : m.l) / p] as const)); for (let i = 0; i < y.length; i++) o[from + i] += k * ((i < n ? 0.5 * x[i] : 0) + 5 * y[i]) })
}

// ------------------------------------------------------------------ muchas cosas a la vez, y cosas que se parten

export type Pile = { readonly it: Thing; readonly on?: Thing; readonly count: number; readonly long: number; /** Cómo se reparten: 0, todas al principio; 0,5, parejas; 1, todas al final. */ readonly lean: number; readonly force: number; /** Lo que cambian de tamaño: 0, todas iguales; 1, de un cuarto al cuádruple. */ readonly vary: number }
/** Cada pieza es una pieza de verdad, con su tamaño y su golpe; de lejos, una cadena, una armadura, grava, monedas o cristales. */
export function pile(out: Stereo, t0: number, { it, on, count, long, lean, force, vary }: Pile, k: number, rnd: Dice): void {
  // De unas pocas piezas distintas salen todas: con cada una dada en un sitio y con una fuerza, no se nota
  const kinds = Math.min(18, Math.max(3, Math.round(count / 3))), pieceOf = (o: Thing): Thing => { const s = 4 ** (Math.max(0.08, vary) * (2 * rnd() - 1)); return { ...o, size: o.size.map((x) => x * s) } }, pieces = Array.from({ length: kinds }, () => pieceOf(it))
  // Si chocan entre ellas, tampoco chocan siempre contra la misma. Y cada una se da en dos o tres sitios, que ya se saben: calcularlos en cada golpe costaba diez veces más
  const spots = Array.from({ length: Math.min(count, kinds * 3) }, (_, i) => ({ piece: pieces[i % kinds], at: 0.05 + 0.9 * rnd(), kept: {}, on: on && (on.held ?? 0.3) < 0.8 && weightOf(on) < 5 ? pieceOf(on) : on }))
  const pow = lean < 0.5 ? 1 + 5 * (0.5 - lean) : 1 / (1 + 5 * (lean - 0.5)), each = k / Math.sqrt(Math.max(1, count / Math.max(0.4, long * 7)))
  // Lo que cae o se arrastra no llueve parejo: viene a rachas, y de cada racha se oyen dos o tres piezas y las demás apenas
  const bursts: { t: number; hard: number; n: number }[] = []
  for (let i = 0; i < count; i++) {
    let b = bursts.length && rnd() < clamp(0.25 + count / 90, 0.3, 0.78) ? bursts[Math.floor(rnd() ** 0.7 * bursts.length)] : undefined
    if (!b) bursts.push((b = { t: ((i + rnd()) / count) ** pow * long, hard: Math.exp(0.55 * bell(rnd)), n: 0 }))
    const t = b.t, u = t / long, f = clamp(force * b.hard * Math.exp(0.6 * bell(rnd) - 0.12 * b.n) * (lean < 0.5 ? 1 - 0.6 * u : 0.5 + 0.6 * u), 0.02, 1), spot = spots[Math.floor(rnd() * spots.length)]
    b.t = Math.min(long, b.t - 0.022 * Math.log(1 - rnd()) * (1 + 0.15 * b.n)); b.n++
    strike(out, secs(t0 + t), { it: spot.piece, ...(spot.on ? { with: spot.on } : {}), force: f, at: spot.at }, each * f ** 0.5, rnd, spot.kept, 2 ** (0.05 * (2 * rnd() - 1)))
  }
}
export type Crack = { readonly it: Thing; readonly long: number; /** De 0, un chasquido limpio, a 1, astillas y más astillas. */ readonly splinter: number; readonly force: number }
/** Algo que se parte: no es un golpe, es una avalancha de roturas pequeñas que empieza despacio, da el estallido y deja caer trozos. */
export function crack(out: Stereo, t0: number, { it, long, splinter, force }: Crack, k: number, rnd: Dice): void {
  const m = matterOf(it.of), brittle = m.loss < 0.006 ? 1 : 0, snap = 0.00004 + 0.00025 * m.rough, warn = long * 0.28 * splinter, modes = modesOf(it, { long: snap, at: 0.5, rnd }), p = power(modes), y = silent(long + 0.4), n = y[0].length
  const one = (t: number, a: number): void => {
    if (a < 0.004) return
    // Cada rotura deja la pieza de otro largo: no hay dos chasquidos a la misma altura
    const at = secs(t), cut = 0.5 + 1.1 * rnd(), some = modes.filter(() => rnd() < 0.5).map((q) => ({ ...q, hz: Math.min(17000, q.hz / cut ** 1.4), t60: Math.min(q.t60, 0.035 + 0.12 * a + 0.5 * brittle * rnd()) }))
    sound(y, at, some, (a * (brittle ? 1.5 : 0.9)) / p, snap, rnd)
    const same = Math.floor(rnd() * 1e6), hz = (brittle ? 2600 : 700) + (brittle ? 7000 : 3600) * rnd() ** 1.5
    for (const x of y) { puff(x, at, hz, 0.0006 + 0.006 * a * (0.3 + m.rough), 1.5 * a, dice(same), 0.5, 0.00012); if (!brittle) puff(x, at, 260 + 500 * rnd(), 0.004 + 0.016 * a, 1.1 * a, rnd, 0.6, 0.0004) }
  }
  // Avisa: chasquidos sueltos, cada vez más juntos. Estalla: no uno, decenas en unas centésimas. Y luego caen y se sueltan trozos, a rachas
  for (let i = 0, q = Math.round(3 + 12 * splinter); i < q; i++) one(warn * ((i + rnd()) / q) ** 0.5, 0.04 + 0.3 * rnd() ** 2.2)
  const burst = brittle ? 0.02 + 0.05 * splinter : 0.03 + 0.3 * long * splinter, dense = Math.round((brittle ? 16 : 12) + (brittle ? 40 : 90) * splinter * (0.4 + force))
  one(warn, 1)
  for (let i = 0; i < dense; i++) { const u = rnd() ** 1.5; one(warn + 0.002 + u * burst, (1 - 0.75 * u) * (0.1 + 0.9 * rnd() ** 2.6)) }
  const body = drifting(33, rnd)
  hiss(y, rnd, (t) => { const u = (t - warn) / burst; return [brittle ? 6500 : mix(2600, 900, clamp(u, 0, 1)), 0.4, u < 0 ? 0 : (brittle ? 0.5 : 0.22) * splinter * force * Math.exp(-1.6 * u) * smooth((t - warn) / 0.003) * (0.4 + 0.9 * body(t))] })
  for (let t = warn + burst; t < long; ) { t += -Math.log(1 - rnd()) * long * 0.13; const hard = 0.5 * rnd() ** 1.3 * (1 - 0.6 * clamp(t / long, 0, 1)); for (let i = 0, q = 1 + Math.floor(5 * splinter * rnd()), s = t; i < q && s < long; i++) { one(s, hard * (0.3 + 0.7 * rnd())); s += 0.004 + 0.03 * rnd() } }
  const w = weightOf(it)
  if (w > 1 && !brittle) for (const x of y) drop(x, secs(warn), clamp(130 / w ** 0.16, 52, 130), 0.1 + 0.05 * Math.log10(w), 0.8 * force, 0.6, 0.025)
  const g = 1 + 0.9 * splinter * force, a = secs(t0)
  out.forEach((x, c) => { for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += (k * Math.tanh(g * y[c][i])) / Math.tanh(g) })
}

// ------------------------------------------------------------------ aire

export type Swish = { /** Lo gordo de lo que corta el aire, en metros: una hoja, 0,006; un palo, 0,03; un cuerpo, 0,3. */ readonly thick: number; /** Metros por segundo en lo más rápido. */ readonly speed: number; readonly long: number; /** En qué parte va más deprisa, de 0 a 1. */ readonly peak: number; /** De dónde a dónde pasa: −1 a 1. */ readonly from: number; readonly to: number }
/** Lo que corta el aire deja remolinos, y suenan a una altura que sale de lo gordo que es y lo deprisa que va (Strouhal). Una hoja fina silba; un mazo, ruge. */
export function swish(out: Stereo, t0: number, { thick, speed, long, peak, from, to }: Swish, k: number, rnd: Dice): void {
  const v = (t: number): number => { const u = clamp(t / long, 0, 1), p = clamp(peak, 0.05, 0.95); return (u < p ? smooth(u / p) : smooth((1 - u) / (1 - p))) ** 1.3 }, flutter = drifting(27, rnd), wob = drifting(6, rnd), pass = (t: number, c: number): number => { const s = mix(from, to, smooth(t / long)); return Math.sqrt(0.5 * (1 + (c ? s : -s) * 0.85)) * Math.SQRT2 }
  const top = (t: number): number => (0.2 * speed * v(t)) / thick
  hiss(out, rnd, (t, c) => [clamp(top(t) * (0.92 + 0.16 * wob(t)), 60, 9000), 1.5, 1.15 * k * v(t) ** 2.4 * pass(t, c) * (0.75 + 0.5 * flutter(t))], { at: t0, long })
  hiss(out, rnd, (t, c) => [clamp(2.1 * top(t), 90, 12000), 0.8, 0.5 * k * v(t) ** 3.2 * pass(t, c)], { at: t0, long })
  hiss(out, rnd, (t, c) => [clamp(0.45 * top(t), 45, 2500), 0.7, 0.55 * k * v(t) ** 1.8 * pass(t, c)], { at: t0, long })
}
export type Blast = { /** De 0, un petardo, a 1, una bomba. */ readonly size: number; /** Metros: de lejos llega sin agudos, blando y con ecos. */ readonly far: number; readonly long: number; /** Lo que cae después. */ readonly debris: number; /** El fuego que rueda detrás, de 0 a 1. */ readonly rumble: number }
/** Bocanadas de fuerza y de largo desiguales, de 0 a 1: lo que ruge no late a compás. */
export function gusts(rnd: Dice, long: number, least: number, most: number): (t: number) => number {
  const at = [0], v = [0.5 + 0.5 * rnd()]
  while (at.at(-1)! < long) { at.push(at.at(-1)! + least + (most - least) * rnd() ** 1.8); v.push(rnd()) }
  let k = 1
  return (t) => { while (k < at.length - 1 && t >= at[k]) k++; while (k > 1 && t < at[k - 1]) k--; return mix(v[k - 1], v[k], smooth((t - at[k - 1]) / (at[k] - at[k - 1]))) }
}
/** Cada franja de una explosión: sus hercios, lo fuerte que sale y lo que tarda en irse. Lo agudo es un latigazo; lo grave se queda. */
const FADING = [[48, 0.9, 1.9], [90, 1, 1.6], [170, 1, 1.25], [330, 0.95, 0.95], [650, 0.85, 0.68], [1300, 0.72, 0.46], [2600, 0.58, 0.3], [5200, 0.42, 0.19], [9500, 0.28, 0.12]] as const
export function blast(out: Stereo, t0: number, { size, far, long, debris, rumble }: Blast, k: number, rnd: Dice): void {
  const away = clamp(Math.log10(1 + far / 12) / 1.6, 0, 1), a = secs(t0), y = silent(long), n = y[0].length, dry = 1 - 0.85 * away, stretch = (0.65 + 1.05 * size) * Math.min(1.3, long / 2.6), soft = 0.0008 + 0.035 * away ** 2
  // El suelo, las paredes y las lomas la devuelven a destiempo: no es un golpe, son varios que se pisan
  const back: { t: number; k: number }[] = [{ t: 0, k: 1 }]
  for (let i = 0, t = 0; i < 5; i++) { t += (0.035 + 0.3 * rnd() ** 1.6) * (0.6 + 0.8 * size); back.push({ t, k: (0.62 - 0.08 * i) * (0.45 + 0.7 * rnd()) }) }
  for (const [hz, g, t60] of FADING) {
    const lose = Math.exp(-away * (hz / 900) ** 0.75), wob = gusts(rnd, long, 0.02 + 6 / hz, 0.08 + 40 / hz), fall = 6.9 / (t60 * stretch)
    if (lose < 0.01) continue
    hiss(y, rnd, (t) => { let e = 0; back.forEach((b, i) => { if (t >= b.t) { const u = t - b.t; e = Math.max(e, b.k * Math.exp(-0.75 * Math.min(i, 2) * (hz / 700) ** 0.7) * Math.min(1, u / (soft + 0.022 * Math.min(i, 3))) * Math.exp(-u * fall)) } }); return [hz, 0.75, 2.4 * g * lose * e * (0.6 + 0.75 * wob(t)) * Math.min(1, (long - t) / (0.1 * long))] }, { low: hz < 60 })
  }
  y.forEach((x) => {
    const wide = 0.0015 + 0.008 * size; for (let i = 0; i < secs(wide * 7) && i < n; i++) { const u = i / RATE / wide; x[i] += 2.2 * dry ** 2 * (1 - u) * Math.exp(-u) }
    drop(x, 0, mix(88, 42, size), 0.35 + 0.8 * size, 1.1, 1.3, 0.05, 0.001 + 0.02 * away)
  })
  if (rumble) { const roll = gusts(rnd, long, 0.03, 0.42), roll2 = gusts(rnd, long, 0.02, 0.2); hiss(y, rnd, (t) => { const u = t / long; return [mix(2100 - 700 * size, 190, smooth(u * 1.25) ** 0.6) * (1 - 0.7 * away) + 60, 0.4, 2.2 * rumble * (u < 0.35 ? 1 : ((1 - u) / 0.65) ** 1.6) * smooth(t / (0.01 + 0.1 * away)) * (0.45 + 0.7 * roll(t) + 0.35 * roll2(t))] }, { low: true }) }
  if (debris) pile(y, 0.25, { it: { of: "stone", shape: "block", size: [0.07, 0.055, 0.04], held: 0.5 }, on: { of: "earth", shape: "block", size: [0.4, 0.4, 0.2], held: 1 }, count: Math.round(46 * debris * (0.4 + size)), long: long * 0.75, lean: 0.35, force: 0.5, vary: 0.7 }, 0.9 * debris * dry, rnd)
  out.forEach((x, c) => { for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += 1.3 * k * Math.tanh(y[c][i] / 1.3) })
}

// ------------------------------------------------------------------ gotas, chispas y energía

export type Arc = { readonly long: number; /** Descargas por segundo a lo largo: por encima de 40 ya no se separan, y fríe. */ readonly rate: Curve; /** De 0, una chispa de enchufe, a 1, un rayo. */ readonly size: number; /** Lo que zumba por debajo: 0 a 1. */ readonly hum: number }
/** Electricidad: cada descarga no es un chasquido, es una fritura de unas centésimas con sus cortes, y debajo la red, que tiembla. */
export function arc(out: Stereo, t0: number, { long, rate, size, hum }: Arc, k: number, rnd: Dice): void {
  const r = along(rate), a = secs(t0), n = secs(long), gate = new Float32Array(n), y = silent(long)
  for (let t = 0; ; ) {
    t += -Math.log(1 - rnd()) / Math.max(0.5, r(t)); if (t >= long) break
    const big = 0.25 + 0.75 * rnd() ** 1.8, dur = (0.008 + (0.03 + 0.13 * size) * rnd() ** 1.7) * (0.6 + big), at = secs(t) - 1, same = Math.floor(rnd() * 1e6)
    // Dentro de cada una se corta y vuelve
    for (let i = at, z = Math.min(n, at + secs(dur)), off = 0, cut = 1; i < z; i++) { if (--off < 0) { off = secs(0.0015 + 0.02 * rnd() ** 2); cut = rnd() < 0.22 ? 0.12 : 0.55 + 0.45 * rnd() } const u = (i - at) / Math.max(1, z - at); gate[i] = Math.max(gate[i], big * cut * (1 - u) ** 0.6) }
    for (const x of y) { puff(x, at, 1500 + 3000 * rnd(), 0.0008 + 0.004 * size, 1.6 * big, dice(same), 0.45, 0.00008); if (size > 0.3) puff(x, at, 320 + 260 * rnd(), 0.006 + 0.03 * size, 1.5 * big * size, dice(same + 1), 0.55, 0.0003) }
  }
  // La red enciende y apaga el arco cien veces por segundo, y cada vez es un latigazo de ruido que se apaga en dos milésimas: eso es el «bzzz»
  const whip = new Float32Array(n)
  for (let i = 0, e = 0, next = 0; i < n; i++) { if (i >= next) { e = 0.45 + 0.55 * rnd(); next = i + RATE / (100 * (1 + 0.05 * bell(rnd))) } whip[i] = e; e *= 0.9885 }
  y.forEach((x, c) => {
    const f = new Sweep().set(5200 - 1600 * size, 0.5), g = new Sweep().set(1500, 0.6), h = new Sweep().set(420, 0.8), both = dice(4111), own = dice(977 + c)
    let e = 0
    for (let i = 0; i < n; i++) {
      const t = i / RATE; e += (gate[i] - e) * 0.05
      const w = 0.86 * white(both) + 0.5 * white(own), v = whip[i]; f.tick(w * v); g.tick(w * v); h.tick(v - 0.4)
      x[i] += e * (2.4 * f.band + 1.4 * g.band + (0.3 + 0.5 * size) * h.band) + 0.55 * hum * Math.min(1, t / 0.02, (long - t) / 0.03) * h.band
    }
  })
  out.forEach((x, c) => { for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += k * Math.tanh(1.5 * y[c][i]) })
}
export type Flow = { readonly long: number; /** Hercios del centro, a lo largo. */ readonly pitch: Curve; /** Lo fuerte a lo largo, de 0 a 1. */ readonly level: Curve; /** Lo que gira: vueltas por segundo del remolino. */ readonly spin: Curve; /** Cuánto es nota y cuánto soplo: 0, solo aire; 1, solo voz de la máquina. */ readonly tonal: number; /** Lo que se come y devuelve de sí mismo, de 0 a 1: el barrido de un reactor. */ readonly comb: number }
/** Energía: varias notas pegadas que laten unas con otras y resbalan juntas, con aire alrededor. Más fuerte es más brillante, como en todo lo que suena de verdad. */
export function flow(out: Stereo, t0: number, { long, pitch, level, spin, tonal, comb }: Flow, k: number, rnd: Dice): void {
  const n = secs(long), hz = along(pitch), lev = along(level), turn = along(spin), y = silent(long), rough = gusts(rnd, long, 0.03, 0.25), slow = drifting(0.9, rnd), air = 1 - 0.8 * tonal
  hiss(y, rnd, (t) => [clamp(hz(t) * (0.85 + 0.3 * slow(t)), 40, 9000), 1.4, 1.5 * air * lev(t) * (0.55 + 0.6 * rough(t))])
  hiss(y, rnd, (t) => [clamp(2.6 * hz(t), 80, 10000), 0.9, 0.4 * air * lev(t) ** 2 * (0.4 + 0.8 * rough(t))])
  hiss(y, rnd, (t) => [clamp(0.42 * hz(t), 30, 1200), 0.8, 0.8 * air * lev(t)], { low: true })
  if (tonal) y.forEach((x, c) => {
    // Tres sierras casi iguales y una quinta, por un filtro que se abre con la fuerza
    const parts = [[1, 1], [1.0063, 0.8], [0.9941, 0.8], [1.5, 0.35], [0.5, 0.6]].map(([q, g]) => ({ q: q * (1 + 0.0015 * bell(rnd)), g, p: rnd(), d: drifting(0.6 + rnd(), rnd) })), f = new Sweep()
    let g = 0
    for (let i = 0, a = 0, h = 0; i < n; i++) {
      if (i % 32 === 0) { const t = i / RATE; a = lev(t); h = hz(t); f.set(clamp(h * (1.4 + 7 * a * a), 80, 12000), 0.9) }
      g += (a - g) * 0.004
      let s = 0
      for (const o of parts) { const dt = Math.min(0.4, (h * o.q * (1 + 0.006 * (o.d(i / RATE) - 0.5))) / RATE); o.p += dt; if (o.p >= 1) o.p -= 1; s += o.g * (2 * o.p - 1 - blep(o.p, dt)) }
      f.tick(s); x[i] += 0.42 * tonal * g * f.low * (c ? 1 : 0.97)
    }
  })
  const from = secs(t0), D = 1024, lines = [new Float32Array(D), new Float32Array(D)]
  for (let i = 0, p = rnd(); i < n && from + i < out[0].length; i++) {
    const t = i / RATE
    p += turn(t) / RATE
    const w = 0.5 + 0.5 * Math.sin(TAU * p), a = y[0][i], b = y[1][i]
    out.forEach((x, c) => {
      // Al girar va y viene de un lado a otro, y también de fuerza
      const s = c ? w : 1 - w, dry = (0.62 + 0.5 * s) * (c ? b : a) + 0.12 * (c ? a : b), d = 24 + 470 * (0.5 + 0.5 * Math.sin(TAU * (0.5 * p + 0.25 * c))) ** 1.5, q = Math.floor(d), f = d - q, L = lines[c], back = L[(i - q + D * 4) % D] * (1 - f) + L[(i - q - 1 + D * 4) % D] * f
      L[i % D] = dry + 0.55 * comb * back
      x[from + i] += k * Math.tanh(1.3 * (dry * (1 - 0.3 * comb) + 0.8 * comb * back))
    })
  }
}
export { blunt, eq, eqBoth }
