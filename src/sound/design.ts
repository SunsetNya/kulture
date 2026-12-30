// El taller de sonidos: cualquier sonido, por capas. Una capa es algo que pasa (un golpe, un roce, un montón de piezas, un tajo de aire, un
// chorro, un tono…) y lo que se le hace (franja, forma, saturar, doblarle la altura, darle la vuelta). Luego, el sitio donde suena y el estilo.
// Con cosas de nombre corriente basta: { hit: "sword", with: "greatsword", force: 0.8 }.

import { KultureError, suggest } from "../core/errors.ts"
import type { Design, Layer } from "../core/sound.ts"
import { RATE } from "./aac.ts"
import { type Stereo, Sweep, TAU, between, blep, clamp, dice, drifting, drop, edges, eq, eqBoth, hall, loudest, mix, place, secs, silent, smooth } from "./dsp.ts"
import { MATTER, SHAPES, type Thing, bell, matterOf } from "./matter.ts"
import { type Curve, type Dice, along, arc, blast, crack, creak, flow, gusts, hiss, hit, pile, rub, swish } from "./touch.ts"

// ------------------------------------------------------------------ las cosas de todos los días

const T = (of: string, shape: string, size: readonly number[], held = 0.3, more: Partial<Thing> = {}): Thing => ({ of, shape, size, held, ...more })
export const THINGS: { readonly [name: string]: Thing } = {
  sword: T("steel", "blade", [0.9, 0.045, 0.0045], 0.14), greatsword: T("steel", "blade", [1.45, 0.075, 0.0065], 0.16), dagger: T("steel", "blade", [0.28, 0.03, 0.0035], 0.35), axe: T("steel", "plate", [0.2, 0.15, 0.012], 0.4), hammer: T("steel", "block", [0.12, 0.05, 0.05], 0.4), spear: T("oak", "rod", [2.1, 0.028], 0.4),
  armor: T("steel", "shell", [0.3, 0.22, 0.0016], 0.55, { curve: 0.16 }), helmet: T("steel", "shell", [0.3, 0.24, 0.0018], 0.45, { curve: 0.11 }), breastplate: T("steel", "shell", [0.46, 0.38, 0.0018], 0.6, { curve: 0.22 }), shield: T("steel", "shell", [0.6, 0.5, 0.0022], 0.45, { curve: 0.7 }), "wooden-shield": T("pine", "plate", [0.6, 0.6, 0.012], 0.5), mail: T("iron", "ring", [0.018, 0.0016], 0.6), link: T("iron", "ring", [0.08, 0.013], 0.82), "big-link": T("iron", "ring", [0.16, 0.03], 0.86), buckle: T("brass", "ring", [0.03, 0.004], 0.6),
  coin: T("brass", "disc", [0.024, 0.0019], 0.04), key: T("brass", "blade", [0.06, 0.012, 0.0025], 0.2), nail: T("steel", "rod", [0.06, 0.003], 0.95), can: T("aluminium", "tube", [0.12, 0.066, 0.0002], 0.2), pan: T("iron", "plate", [0.28, 0.28, 0.003], 0.3), pipe: T("steel", "tube", [1.2, 0.05, 0.003], 0.2), sheet: T("steel", "plate", [1.6, 0.9, 0.0009], 0.15), anvil: T("steel", "block", [0.5, 0.2, 0.25], 0.5), girder: T("steel", "plate", [3, 0.3, 0.012], 0.4), "car-door": T("steel", "shell", [1.1, 0.8, 0.0009], 0.7, { curve: 1.2 }),
  plank: T("pine", "plate", [1.4, 0.2, 0.022], 0.4), floorboard: T("oak", "plate", [2.2, 0.16, 0.025], 0.8), door: T("oak", "plate", [2, 0.85, 0.04], 0.55), crate: T("pine", "box", [0.7, 0.5, 0.5], 0.4), chest: T("oak", "box", [0.8, 0.45, 0.45], 0.45), stick: T("oak", "rod", [0.8, 0.02], 0.3), branch: T("oak", "rod", [1.4, 0.05], 0.4), trunk: T("oak", "block", [4, 0.6, 0.6], 0.6), bamboo: T("bamboo", "tube", [1, 0.06, 0.006], 0.3),
  pebble: T("stone", "block", [0.035, 0.028, 0.02], 0.3), rock: T("stone", "block", [0.2, 0.16, 0.12], 0.4), boulder: T("stone", "block", [1.1, 0.9, 0.8], 0.7), slab: T("stone", "plate", [0.9, 0.6, 0.06], 0.96), "ice-floor": T("ice", "block", [2, 2, 0.2], 1), "stone-floor": T("stone", "block", [1.5, 1.5, 0.3], 1), brick: T("brick", "block", [0.24, 0.115, 0.06], 0.3), wall: T("concrete", "block", [2.4, 2, 0.2], 1), tile: T("ceramic", "plate", [0.3, 0.3, 0.009], 0.98),
  bottle: T("glass", "vessel", [0.075, 0.003], 0.35), glass: T("glass", "vessel", [0.07, 0.0016], 0.2), pane: T("glass", "plate", [1.1, 0.8, 0.004], 0.6), shard: T("glass", "plate", [0.05, 0.03, 0.003], 0.1), mug: T("ceramic", "vessel", [0.085, 0.004], 0.35), jar: T("ceramic", "vessel", [0.22, 0.007], 0.3), dish: T("ceramic", "plate", [0.24, 0.24, 0.005], 0.3), bell: T("bronze", "vessel", [0.3, 0.02], 0.05),
  fist: T("flesh", "block", [0.1, 0.08, 0.07], 0.7), knuckles: T("bone", "block", [0.08, 0.05, 0.03], 0.8), body: T("flesh", "block", [0.45, 0.32, 0.24], 0.7), head: T("bone", "shell", [0.18, 0.15, 0.007], 0.85, { curve: 0.09 }), bone: T("bone", "rod", [0.4, 0.025], 0.4), hand: T("flesh", "plate", [0.17, 0.09, 0.025], 0.7),
  boot: T("leather", "block", [0.28, 0.1, 0.03], 0.8), heel: T("rubber", "block", [0.07, 0.065, 0.025], 0.9), "iron-boot": T("steel", "shell", [0.28, 0.12, 0.002], 0.75, { curve: 0.08 }), hoof: T("bone", "block", [0.12, 0.11, 0.05], 0.9), paw: T("flesh", "block", [0.09, 0.08, 0.04], 0.9), ground: T("earth", "block", [1.2, 1.2, 0.5], 1), drum: T("leather", "skin", [0.55], 0.1, { pitch: 82 }), ball: T("rubber", "shell", [0.24, 0.24, 0.004], 0.1, { curve: 0.12 }), bucket: T("tin", "vessel", [0.28, 0.0007], 0.4), leaf: T("cardboard", "plate", [0.07, 0.045, 0.0003], 0.2), paper: T("cardboard", "plate", [0.29, 0.21, 0.0001], 0.3), book: T("cardboard", "block", [0.24, 0.17, 0.03], 0.6),
}
/** Una cosa por su nombre, o hecha: { of, shape, size }. */
export function thingOf(v: unknown, path: string): Thing {
  if (typeof v === "string") { const t = THINGS[v]; if (t) return t; throw new KultureError("bad_params", `No sé qué es "${v}".`, { path, received: v, hint: `Las que hay: ${Object.keys(THINGS).join(", ")}.${suggest(v, Object.keys(THINGS))} O hecha: { of: "steel", shape: "plate", size: [0.4, 0.3, 0.002] }.` }) }
  const o = v as Record<string, any>
  if (!o || typeof o !== "object") throw new KultureError("bad_params", "Una cosa es un nombre o { of, shape, size }.", { path, received: v })
  const base = typeof o.like === "string" ? thingOf(o.like, `${path}.like`) : undefined, of = o.of ?? base?.of, shape = o.shape ?? base?.shape, size = o.size ?? base?.size
  if (!of || !shape || !size) throw new KultureError("bad_params", "A una cosa hecha le hacen falta `of`, `shape` y `size`, o `like` y lo que cambie.", { path, received: v, example: { hit: { like: "sword", size: [1.2, 0.06, 0.005] } } })
  matterOf(of, `${path}.of`)
  if (!SHAPES[shape]) throw new KultureError("bad_params", `No hay forma "${shape}".`, { path: `${path}.shape`, hint: Object.entries(SHAPES).map(([k, d]) => `${k}: ${d}`).join("; ") })
  const list = Array.isArray(size) ? size : [size]
  if (!list.length || list.length > 3 || !list.every((x) => typeof x === "number" && x > 0 && x <= 60)) throw new KultureError("bad_params", "`size` son de uno a tres números en metros.", { path: `${path}.size`, received: size })
  return { of, shape, size: list, held: clamp(o.held ?? base?.held ?? 0.3, 0, 1), ...(o.curve ?? base?.curve ? { curve: o.curve ?? base?.curve } : {}), ...(o.pitch ?? base?.pitch ? { pitch: o.pitch ?? base?.pitch } : {}) }
}

// ------------------------------------------------------------------ lo que se le puede hacer a una capa

export type { Design, Layer, Thing }
const num = (v: unknown, d: number, lo: number, hi: number, path: string): number => { if (v === undefined) return d; if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw new KultureError("bad_params", `\`${path.split(".").at(-1)}\` va de ${lo} a ${hi}.`, { path, received: v }); return v }
function curve(v: unknown, d: Curve, lo: number, hi: number, path: string): Curve {
  if (v === undefined) return d
  if (typeof v === "number") return num(v, 0, lo, hi, path)
  if (!Array.isArray(v) || !v.length || !v.every((p, i) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x)) && p[1] >= lo && p[1] <= hi && (!i || p[0] > v[i - 1][0]))) throw new KultureError("bad_params", `\`${path.split(".").at(-1)}\` es un número o [[segundo, valor], …] en orden, con valores de ${lo} a ${hi}.`, { path, received: v })
  return v as Curve
}
export const KNOWN: { readonly [name: string]: { readonly does: string; readonly takes: readonly string[] } } = {
  hit: { does: "un golpe a una cosa", takes: ["with", "force", "where", "loose", "bounces"] },
  rub: { does: "algo que roza o se arrastra", takes: ["on", "long", "speed", "press", "jerk"] },
  roll: { does: "algo que rueda", takes: ["on", "long", "speed", "press"] },
  creak: { does: "algo que cruje o chirría: una puerta, una rama, un freno, cuero", takes: ["squeal", "long", "broken", "level"] },
  pile: { does: "muchas piezas que chocan: cadenas, armaduras, grava, monedas, hojas", takes: ["on", "count", "long", "lean", "force", "vary"] },
  crack: { does: "algo que se parte", takes: ["long", "splinter", "force"] },
  swish: { does: "algo que corta el aire", takes: ["thick", "speed", "long", "peak", "from", "to"] },
  blast: { does: "una explosión; su valor, lo grande, de 0 a 1", takes: ["far", "long", "debris", "rumble"] },
  arc: { does: "electricidad; su valor, lo grande, de 0 a 1", takes: ["long", "rate", "hum"] },
  flow: { does: "un chorro o un remolino de energía; su valor, los hercios del centro", takes: ["long", "level", "spin", "tonal", "comb"] },
  noise: { does: "ruido por una franja; su valor, los hercios del centro", takes: ["long", "q", "level", "flutter"] },
  tone: { does: "un tono de sintetizador; su valor, los hercios", takes: ["long", "wave", "level", "voices", "detune", "fm", "vibrato"] },
  throat: { does: "una garganta: gruñidos, rugidos, gritos; su valor, los hercios", takes: ["long", "vowel", "to", "rough", "breath", "level", "big"] },
  thump: { does: "un empujón grave que se hunde; su valor, los hercios", takes: ["long", "drop"] },
  file: { does: "una grabación de proyectos/, para lo que no sale de cuentas (un animal, una voz) o para sumarle capas", takes: ["from", "long", "speed"] },
  make: { does: "uno de los ruidos ya hechos de sound.add", takes: ["long", "stuff", "size", "pitch", "ground"] },
}
const WAVES = ["sine", "triangle", "saw", "square", "pulse", "steps"]
/** Qué es cada cosa que lleva una capa, para quien la escribe. */
export const MEANS: { readonly [name: string]: string } = {
  with: "con qué se le da: otra cosa", force: "de 0, un roce, a 1, con toda el alma", where: "dónde se le da: 0, en la punta; 0.5, en medio", loose: "de 0 a 1, lo que repiquetean las piezas después: armaduras, cadenas, hojas que resbalan", bounces: "cuántas veces rebota",
  on: "contra qué: en rub y roll, una materia; en pile, una cosa", long: "segundos que dura", speed: "lo deprisa que va, de 0 a 1.5 (en swish, metros por segundo; en file, cuántas veces más deprisa)", press: "lo que aprieta, de 0 a 1", jerk: "de 0, seguido, a 1, a tirones: así cruje una puerta o chirría un freno", count: "cuántas piezas", lean: "cómo se reparten: 0, todas al principio; 1, todas al final", vary: "lo que cambian de tamaño, de 0 a 1", squeal: "los hercios de lo que chirría: 40–150, madera o cuero que cruje; 400–1500, una bisagra; 2000–4000, un freno", broken: "de 0, seguido, a 1, a trompicones", splinter: "de 0, un chasquido, a 1, astillas",
  thick: "lo gordo de lo que corta el aire, en metros: una hoja, 0.007; un palo, 0.03; un cuerpo, 0.3", peak: "en qué parte va más deprisa, de 0 a 1", from: "de qué lado viene, de −1 a 1", to: "a qué lado va (en throat, la vocal en que acaba)", far: "metros", debris: "lo que cae después, de 0 a 1", rumble: "el fuego que rueda detrás, de 0 a 1", rate: "descargas por segundo", hum: "lo que zumba, de 0 a 1",
  level: "lo fuerte, de 0 a 1", spin: "vueltas por segundo", tonal: "de 0, solo aire, a 1, solo nota: la energía de cine lleva mucha nota", comb: "el barrido de reactor, de 0 a 1", q: "lo estrecho de la franja: 0.5, ancha; 20, casi un silbido", flutter: "lo que tiembla, de 0 a 1", wave: `la onda: ${WAVES.join(", ")}`, voices: "cuántas a la vez", detune: "cuánto desafinan, en centésimas de semitono", fm: "[veces, hondura]: otra onda que le mueve la altura; metálico o de campana", vibrato: "[veces por segundo, semitonos]",
  vowel: "la boca: ah, oh, oo, eh, ee, mm", rough: "lo que raspa, de 0 a 1", breath: "lo que sopla, de 0 a 1", big: "el tamaño de la garganta: 1, una persona; 3, un monstruo", drop: "octavas que baja al hundirse", stuff: "como en sound.add", size: "como en sound.add", pitch: "como en sound.add", ground: "como en sound.add",
  at: "segundo en que entra", gain: "decibelios", pan: "de −1 a 1", times: "en vez de `at`, todos los segundos en que suena: cada vez, otra toma", band: "solo de tantos a tantos hercios: [200, null]", eq: "[[hercios, decibelios, estrecho], …]", drive: "lo que se aprieta, de 0 a 1", bend: "semitonos, o [[segundo, semitonos], …]", reverse: "del revés: lo que chupa antes de un golpe", fade: "segundos que tarda en entrar", leave: "segundos que tarda en irse", seed: "otra toma",
}
const SOLID = new Set(["hit", "rub", "roll", "pile", "crack", "creak"])
const SHAPING = ["at", "gain", "pan", "times", "band", "eq", "drive", "bend", "reverse", "fade", "leave", "seed"]
/** Un tono: varias voces algo desafinadas, con su onda, y otra que le mueve la altura si se pide. `steps` es el ruido de las consolas viejas. */
function tone(out: Stereo, l: Layer, long: number, rnd: Dice, path: string): void {
  const hz = along(curve(l.tone, 440, 1, 20000, `${path}.tone`)), lev = along(curve(l.level, [[0, 1], [long, 0]], 0, 1, `${path}.level`)), wave = l.wave ?? "sine", voices = Math.round(num(l.voices, 1, 1, 24, `${path}.voices`)), detune = num(l.detune, 12, 0, 1200, `${path}.detune`), [ratio, depth] = l.fm ?? [1, 0], [rate, deep] = l.vibrato ?? [5, 0], n = out[0].length
  if (!WAVES.includes(wave)) throw new KultureError("bad_params", `No hay onda "${wave}".`, { path: `${path}.wave`, hint: WAVES.join(", ") })
  for (let v = 0; v < voices; v++) {
    const off = 2 ** ((detune * (voices > 1 ? (2 * v) / (voices - 1) - 1 : 0)) / 1200), side = voices > 1 ? 0.8 * ((2 * ((v * 3) % voices)) / (voices - 1) - 1) : 0, l0 = Math.cos(((side + 1) * Math.PI) / 4) * Math.SQRT2, r0 = Math.sin(((side + 1) * Math.PI) / 4) * Math.SQRT2, k = 0.5 / Math.sqrt(voices)
    let p = voices > 1 ? rnd() : 0, q = 0, last = 0, a = 0, b = 0, h = 0, f = 0, s1 = 0
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) { const t = i / RATE; f = hz(t) * off * 2 ** ((deep * Math.sin(TAU * rate * t)) / 1200); b = lev(t); h = (b - a) / 32 }
      a += h
      const w = f * (1 + (depth ? depth * Math.sin(TAU * q) : 0)), dt = Math.min(0.49, Math.max(0, w / RATE))
      let y = 0
      if (wave === "sine") y = Math.sin(TAU * p)
      else if (wave === "triangle") y = 4 * Math.abs(p - 0.5) - 1
      else if (wave === "saw") y = 2 * p - 1 - blep(p, dt)
      else if (wave === "steps") { if (p < last) s1 = 2 * rnd() - 1; y = s1 }
      else { const wd = wave === "pulse" ? 0.22 : 0.5, p2 = (p + 1 - wd) % 1; y = (p < wd ? 1 : -1) + blep(p, dt) - blep(p2, dt) }
      last = p
      p += dt
      if (p >= 1) p -= 1
      q = (q + (f * ratio) / RATE) % 1
      out[0][i] += k * l0 * a * y
      out[1][i] += k * r0 * a * y
    }
  }
}
/** Dónde resuena la boca con cada vocal, en hercios, y lo fuerte que sale cada sitio. */
const MOUTHS: { readonly [vowel: string]: readonly number[] } = { ah: [730, 1090, 2440, 3400, 4500], oh: [520, 860, 2410, 3300, 4400], oo: [310, 780, 2240, 3200, 4300], eh: [540, 1780, 2480, 3500, 4600], ee: [280, 2250, 3010, 3700, 4800], mm: [240, 900, 2100, 3100, 4200] }, SPOTS = [1, 0.7, 0.42, 0.28, 0.16], WIDE = [95, 120, 170, 240, 330]
/** Una garganta: las cuerdas se abren despacio y se cierran de golpe, desiguales si raspa; el aire que se escapa sopla con ellas; y la boca se mueve de una forma a otra y se abre más cuanto más fuerte. `big`: 1, una persona; 3, un monstruo. */
function throat(out: Stereo, l: Layer, long: number, rnd: Dice, path: string): void {
  const hz = along(curve(l.throat, 110, 15, 2000, `${path}.throat`)), lev = along(curve(l.level, [[0, 0], [0.12 * long, 0.8], [0.3 * long, 1], [0.7 * long, 0.7], [long, 0]], 0, 1, `${path}.level`)), rough = num(l.rough, 0.4, 0, 1, `${path}.rough`), breath = num(l.breath, 0.25, 0, 1, `${path}.breath`), big = num(l.big, 1, 0.3, 6, `${path}.big`), n = out[0].length
  for (const k of ["vowel", "to"]) if (l[k] !== undefined && !MOUTHS[l[k]]) throw new KultureError("bad_params", `No hay boca "${l[k]}".`, { path: `${path}.${k}`, received: l[k], hint: Object.keys(MOUTHS).join(", ") })
  const from = MOUTHS[l.vowel ?? "ah"], to = MOUTHS[l.to ?? l.vowel ?? "ah"], wob = drifting(1.6, rnd), slow = drifting(3.7, rnd), F = from.map(() => new Sweep()), sway = from.map(() => drifting(3 + 9 * rough * rnd(), rnd)), chest = new Sweep(), dark = new Sweep(), G = 1 + 2 * rough
  // Lo que delata a una máquina es que sus pulsos son iguales. Los de una bestia no se parecen ni en lo que duran ni en lo fuertes que son, y se
  // atascan y se sueltan sin compás; en una voz limpia, apenas
  const choke = gusts(rnd, long, 0.018, 0.09), swell = gusts(rnd, long, 0.09, 0.4)
  let p = 0, every = 1, luck = 0, hard = 1, e = 0, hold = 0, q = 0.58
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    if (i % 32 === 0) {
      hold = lev(t)
      const u = smooth(t / long), open = 0.84 + 0.32 * hold
      F.forEach((f, j) => { const w = mix(from[j], to[j], u); f.set(clamp((w * (j ? 0.95 + 0.1 * hold : open) * (1 + (0.05 + 0.55 * rough) * (sway[j](t) - 0.5))) / big, 40, 11000), Math.max(0.7, w / big / ((WIDE[j] * (1 + 4.5 * rough * rough)) / Math.sqrt(big)))) })
      chest.set(clamp(2.2 * hz(t), 40, 900), 0.7); dark.set(clamp((900 + 8500 * hold ** 1.4) / Math.sqrt(big), 300, 12000), 0.6)
    }
    e += (hold - e) * 0.002
    const now = hz(t) * every * 2 ** ((0.9 * (wob(t) - 0.5) + 0.22 * (1 - rough) * e * Math.sin(TAU * 5.4 * t)) / 12)
    p += now / RATE
    if (p >= 1) { p -= 1; luck = 0.55 * luck + 0.83 * bell(rnd); every = Math.exp((0.005 + 0.2 * rough * rough) * luck); hard = Math.exp(-0.08 + (0.05 + 0.75 * rough * rough) * bell(rnd)); q = 0.58 + 0.2 * rough * (rnd() - 0.5) }
    const shut = mix(0.3, 0.07, e), x = p / q, flowing = p < q ? x * x * (3 - 2 * x) : 0, pull = p < q ? (6 / q) * (x - x * x) * 0.1 : p < q + shut ? -(0.09 / shut) * (1 - Math.cos((TAU * (p - q)) / shut)) : 0
    const stuck = 1 - 0.8 * rough * (1 - choke(t)) ** 1.3 * (0.4 + 0.8 * swell(t)), w = 2 * rnd() - 1, gasp = w * (0.55 * breath * (0.15 + 0.85 * flowing) + rough * rough * e * (0.3 + 0.55 * flowing * Math.min(2, hard)))
    dark.tick(e * stuck * ((1 - 0.55 * breath) * (1 - 0.35 * rough * rough) * Math.min(3, hard) * pull + 0.36 * gasp))
    const src = dark.low
    let y = 0
    for (let j = 0; j < F.length; j++) { F[j].tick(src); y += (j & 1 ? -1 : 1) * SPOTS[j] * F[j].band }
    chest.tick(src); y = 2.6 * (y + 0.5 * chest.low)
    const v = rough > 0.05 ? Math.tanh(G * y) / Math.tanh(G) : y
    out[0][i] += v; out[1][i] += v
  }
}
/** Lo que dura una capa por sí sola, sin su cola. */
const spanOf = (l: Layer): number => l.long ?? (l.hit !== undefined ? 0.02 : l.crack !== undefined ? 0.5 : l.thump !== undefined ? 0.3 : l.blast !== undefined ? 2.5 : l.swish !== undefined ? 0.35 : 1)
const TAIL = (l: Layer): number => (l.hit !== undefined ? 0.35 + 3.5 * (1 - (typeof l.hit === "object" ? l.hit.held ?? 0.3 : 0.4)) + 0.4 * (l.bounces ?? 0) : l.pile !== undefined || l.crack !== undefined ? 1.2 : l.rub !== undefined || l.roll !== undefined || l.creak !== undefined ? 0.8 : l.make !== undefined ? 3.5 : 0.12)
/** Los ruidos ya hechos de sound.add, para usarlos de capa: los da quien llama, que este archivo no los conoce. */
export type Made = { /** Las muestras de un archivo, a la velocidad de aquí. */ readonly file?: (path: string) => readonly Float32Array[]; readonly names: string[]; readonly play: (l: Layer, long: number, seed: number) => readonly Float32Array[] }
/** Lo fuerte del rato más fuerte: el oído suma unas cinco centésimas. */
export function strongest(s: Stereo): number {
  const n = s[0].length, w = Math.min(n, secs(0.05)), hop = 240
  let best = 0
  for (let at = 0; at === 0 || at + w <= n; at += hop) { let e = 0; for (const x of s) for (let i = at, z = Math.min(n, at + w); i < z; i += 2) e += x[i] * x[i]; if (e > best) best = e }
  return Math.sqrt(best / w)
}
const peakOf = (c: Curve | undefined, d: number): number => (c === undefined ? d : typeof c === "number" ? c : Math.max(...c.map((p) => p[1])))
/** Lo fuerte que tiene que salir una capa con `gain: 0`: las de toda la fuerza, todas igual; las demás, según lo que se les pida. */
function wanted(l: Layer, kind: string): number {
  if (kind === "hit" || kind === "pile" || kind === "crack") return 0.12 + 0.88 * (l.force ?? { hit: 0.6, pile: 0.4, crack: 0.7 }[kind]) ** 1.3
  if (kind === "rub" || kind === "roll") return clamp(peakOf(l.speed, 0.5), 0, 1.5) ** 0.8 * (l.press ?? 0.6) ** 0.6
  return peakOf(l.level, 1)
}
/** Con `gain: 0`, lo fuerte que sale el rato más fuerte de una capa. */
const EVEN = 0.16
const leveled = (s: Stereo, l: Layer, kind: string, raw: boolean): Stereo => { if (raw) return s; const is = strongest(s), k = is > 1e-7 ? (EVEN * wanted(l, kind)) / is : 0; for (const x of s) for (let j = 0; j < x.length; j++) x[j] *= k; return s }
function played(l: Layer, i: number, seed: number, made?: Made, raw = false): Stereo {
  const path = `layers.${i}`, kinds = Object.keys(KNOWN).filter((k) => l[k] !== undefined)
  if (kinds.length !== 1) throw new KultureError("bad_params", kinds.length ? `Una capa es una sola cosa, y esta dice ${kinds.join(" y ")}.` : "A esta capa le falta decir qué suena.", { path, hint: Object.entries(KNOWN).map(([k, v]) => `${k}: ${v.does}`).join("; "), example: { hit: "sword", with: "greatsword", force: 0.8 } })
  const kind = kinds[0], known = KNOWN[kind], odd = Object.keys(l).find((k) => k !== kind && !known.takes.includes(k) && !SHAPING.includes(k))
  if (odd) throw new KultureError("bad_params", `Una capa \`${kind}\` no lleva \`${odd}\`.`, { path: `${path}.${odd}`, hint: `Lleva: ${[...known.takes, ...SHAPING].join(", ")}.${suggest(odd, [...known.takes, ...SHAPING])}` })
  const long = num(l.long, spanOf(l), 0.005, 60, `${path}.long`), rnd = dice((l.seed ?? 0) * 131 + seed * 7919 + i * 101 + 17), out = silent(long + TAIL(l)), f01 = (k: string, d: number): number => num(l[k], d, 0, 1, `${path}.${k}`)
  if (kind === "hit") hit(out, 0, { it: thingOf(l.hit, `${path}.hit`), ...(l.with !== undefined ? { with: thingOf(l.with, `${path}.with`) } : {}), force: f01("force", 0.6), at: f01("where", 0.35), loose: f01("loose", 0), bounces: Math.round(num(l.bounces, 0, 0, 30, `${path}.bounces`)) }, 1, rnd)
  else if (kind === "rub" || kind === "roll") { const on = l.on ?? "stone"; matterOf(on, `${path}.on`); rub(out, 0, { it: thingOf(l[kind], `${path}.${kind}`), on, long, speed: curve(l.speed, 0.5, 0, 1.5, `${path}.speed`), press: f01("press", 0.6), jerk: f01("jerk", 0), ...(kind === "roll" ? { roll: true } : {}) }, 1, rnd) }
  else if (kind === "creak") { const lev = along(curve(l.level, 1, 0, 1, `${path}.level`)); creak(out, 0, { it: thingOf(l.creak, `${path}.creak`), hz: curve(l.squeal, [[0, 500], [long, 800]], 12, 9000, `${path}.squeal`), long, broken: f01("broken", 0.5) }, 1, rnd); if (l.level !== undefined) for (const x of out) for (let j = 0; j < x.length; j++) x[j] *= lev(j / RATE) }
  else if (kind === "pile") pile(out, 0, { it: thingOf(l.pile, `${path}.pile`), ...(l.on !== undefined ? { on: thingOf(l.on, `${path}.on`) } : {}), count: Math.round(num(l.count, 20, 1, 1500, `${path}.count`)), long, lean: f01("lean", 0.5), force: f01("force", 0.4), vary: f01("vary", 0.4) }, 1, rnd)
  else if (kind === "crack") crack(out, 0, { it: thingOf(l.crack, `${path}.crack`), long, splinter: f01("splinter", 0.5), force: f01("force", 0.7) }, 1, rnd)
  else if (kind === "swish") swish(out, 0, { thick: num(l.thick, 0.012, 0.0005, 3, `${path}.thick`), speed: num(typeof l.swish === "number" ? l.swish : l.speed, 25, 1, 200, `${path}.swish`), long, peak: f01("peak", 0.55), from: num(l.from, -0.5, -1, 1, `${path}.from`), to: num(l.to, 0.5, -1, 1, `${path}.to`) }, 1, rnd)
  else if (kind === "blast") blast(out, 0, { size: num(l.blast, 0.5, 0, 1, `${path}.blast`), far: num(l.far, 8, 0, 5000, `${path}.far`), long, debris: f01("debris", 0), rumble: f01("rumble", 0) }, 1, rnd)
  else if (kind === "arc") arc(out, 0, { long, rate: curve(l.rate, 30, 0, 2000, `${path}.rate`), size: num(l.arc, 0.5, 0, 1, `${path}.arc`), hum: f01("hum", 0) }, 1, rnd)
  else if (kind === "flow") flow(out, 0, { long, pitch: curve(l.flow, 500, 20, 12000, `${path}.flow`), level: curve(l.level, [[0, 0], [0.15 * long, 1], [0.8 * long, 0.8], [long, 0]], 0, 1, `${path}.level`), spin: curve(l.spin, 1, 0, 40, `${path}.spin`), tonal: f01("tonal", 0.4), comb: f01("comb", 0) }, 1, rnd)
  else if (kind === "noise") { const hz = along(curve(l.noise, 1000, 20, 18000, `${path}.noise`)), lev = along(curve(l.level, [[0, 1], [long, 0]], 0, 1, `${path}.level`)), q = num(l.q, 0.8, 0.2, 60, `${path}.q`), fl = f01("flutter", 0.2), w = drifting(21, rnd); hiss(out, rnd, (t) => [hz(t), q, lev(t) * (1 - fl + 2 * fl * w(t))], { long }) }
  else if (kind === "tone") tone(out.map((x) => x.subarray(0, secs(long))) as unknown as Stereo, l, long, rnd, path)
  else if (kind === "throat") throat(out.map((x) => x.subarray(0, secs(long))) as unknown as Stereo, l, long, rnd, path)
  else if (kind === "thump") { const hz = num(l.thump, 60, 15, 600, `${path}.thump`), d = num(l.drop, 1, 0, 6, `${path}.drop`); for (const x of out) drop(x, 0, hz, long, 1, d, 0.03 + 0.05 * long, 0.001) }
  else if (kind === "file") {
    if (typeof l.file !== "string") throw new KultureError("bad_params", "`file` es un archivo dentro de proyectos/.", { path: `${path}.file`, received: l.file, example: { file: "sonidos/lobo.wav", from: 1.2, long: 2 } })
    if (!made?.file) throw new KultureError("bad_params", "Aquí no se pueden leer archivos.", { path: `${path}.file` })
    const all = made.file(l.file), rate = num(l.speed, 1, 0.1, 8, `${path}.speed`), start = num(l.from, 0, 0, 36000, `${path}.from`) * RATE
    if (start >= all[0].length) throw new KultureError("bad_params", `El archivo dura ${(all[0].length / RATE).toFixed(2)} s.`, { path: `${path}.from`, received: l.from })
    const n = Math.min(secs(l.long ?? 60), Math.ceil((all[0].length - start) / rate)), y = [0, 1].map((c) => { const x = all[c] ?? all[0]; return Float32Array.from({ length: n }, (_, j) => between(x as Float32Array, start + j * rate)) }) as Stereo
    edges(y, 0.002, Math.min(0.03, n / RATE / 4))
    return treated(leveled(y, l, kind, raw), l, path)
  }
  else { const names = made?.names ?? []; if (!made || !names.includes(l.make)) throw new KultureError("bad_params", `No hay ruido "${l.make}".`, { path: `${path}.make`, hint: `Hay: ${names.join(", ")}.${suggest(String(l.make), names)}` }); place(out, made.play(l, long, (l.seed ?? 0) + seed), 0, 1, 0) }
  // Lo que se toca de cerca llega con más cuerpo y menos siseo que lo que sale de las cuentas: así miden las grabaciones de golpes y de pasos
  if (SOLID.has(kind)) eqBoth(eqBoth(eqBoth(out, "lowshelf", 520, 0.6, 3.5), "highshelf", 3400, 0.6, -4), "highshelf", 8000, 0.7, -4)
  // Una canica y un portón, con la misma fuerza, salen igual de fuertes: cuánto de cada uno lo dice `gain`, y así se puede acertar sin oírlo
  return treated(leveled(out, l, kind, raw), l, path)
}
/** Una altura que cambia a lo largo: se lee más deprisa o más despacio. En semitonos. */
export function bentBy(s: Stereo, c: Curve): Stereo {
  const st = along(c), n = s[0].length
  let need = 0
  for (let p = 0; p < n && need < n * 4; need += 64) p += 64 * 2 ** (st(need / RATE) / 12)
  return s.map((x) => { const y = new Float32Array(Math.min(need, n * 4)); for (let i = 0, p = 0, r = 1; i < y.length && p < n; i++) { if (i % 64 === 0) r = 2 ** (st(i / RATE) / 12); y[i] = between(x, p); p += r } return y }) as Stereo
}
/** Satura: lo aprieta contra un techo blando, que es como suena fuerte lo que se graba de cerca. */
export function driven(s: Stereo, k: number): Stereo { const g = 1 + 11 * k * k, top = loudest(s) || 1; for (const x of s) for (let i = 0; i < x.length; i++) x[i] = (Math.tanh((g * x[i]) / top) / Math.tanh(g)) * top; return s }
function treated(s: Stereo, l: Layer, path: string): Stereo {
  let y = s
  if (l.bend !== undefined) y = bentBy(y, curve(l.bend, 0, -48, 48, `${path}.bend`))
  if (l.drive) y = driven(y, num(l.drive, 0, 0, 1, `${path}.drive`))
  if (l.band) { const [lo, hi] = l.band as [number | null, number | null]; for (const q of [0.5412, 1.3066]) { if (lo) eqBoth(y, "high", lo, q); if (hi) eqBoth(y, "low", hi, q) } }
  for (const e of l.eq ?? []) { const [hz, db, q = 1] = e as number[]; eqBoth(y, "peak", hz, q, db) }
  if (l.reverse) y = y.map((x) => { let e = x.length; const top = loudest([x]) * 0.002; while (e > 1 && Math.abs(x[e - 1]) < top) e--; return x.slice(0, e).reverse() }) as Stereo
  if (l.fade) for (const x of y) { const n = Math.min(x.length, secs(l.fade)); for (let i = 0; i < n; i++) x[i] *= smooth(i / n) }
  if (l.leave) for (const x of y) { const n = Math.min(x.length, secs(l.leave)); for (let i = 0; i < n; i++) x[x.length - 1 - i] *= smooth(i / n) }
  return y
}

// ------------------------------------------------------------------ el sitio y el estilo

export const SPACES: { readonly [name: string]: string } = { dry: "sin sitio: pegado al oído", field: "campo abierto: el rebote del suelo", forest: "un bosque: mil rebotes pequeños en los troncos", street: "una calle: las fachadas devuelven el golpe", room: "un cuarto", hall: "una sala grande de piedra", cave: "una cueva", tunnel: "un túnel, un pasillo de metal", mountain: "montañas: el eco vuelve" }
/** Lo que el sitio le hace: rebotes sueltos y cola. Un sonido sin ningún rebote no existe: suena a ordenador. */
export function placedIn(s: Stereo, where: string, far: number, rnd: Dice): Stereo {
  const away = clamp(Math.log2(1 + far / 4) / 6, 0, 1), tail = { dry: 0, field: 0.25, forest: 1.1, street: 1.4, room: 0.55, hall: 2.2, cave: 3.4, tunnel: 2.4, mountain: 3.2 }[where] ?? 0, n = s[0].length + secs(tail), out: Stereo = [new Float32Array(n), new Float32Array(n)]
  out.forEach((x, c) => x.set(s[c]))
  // Lo agudo se queda por el camino
  if (away > 0.05) eqBoth(out, "low", 17000 * (1 - away) ** 2 + 700, 0.6)
  if (where === "dry") return out
  const echo = (t: number, k: number, top: number): void => { const d = secs(t), y = s.map((x) => eq(x.slice(), "low", top, 0.6)); place(out, y, d, k, 1.6 * (rnd() - 0.5)) }
  // Lo que devuelve el suelo no es una copia: son mil piedrecitas y briznas, cada una a destiempo. Con una copia limpia a 4 milésimas, todo lo que
  // dura suena por dentro de un tubo, que es lo que hacía robóticos los rugidos, los motores y las explosiones
  if (where !== "room") {
    const y = s.map((x) => eq(x.slice(), "low", 5200, 0.6)), taps = 46
    out.forEach((x, c) => { for (let j = 0; j < taps; j++) { const t = secs(0.0012 + 0.034 * ((j + rnd()) / taps) ** 1.4), g = (rnd() < 0.5 ? -1 : 1) * 0.105 * Math.exp((-2.2 * j) / taps) * (0.6 + 0.8 * rnd()), from = y[c]; for (let i = 0, z = Math.min(from.length, n - t); i < z; i++) x[t + i] += g * from[i] } })
  }
  if (where === "forest") { for (let i = 0; i < 16; i++) { const t = 0.018 + 0.3 * rnd() ** 1.5; echo(t, 0.16 * Math.exp(-t / 0.13) * (0.5 + rnd()), 1500 + 3500 * rnd()) } place(out, eqBoth(hall(padded(s, tail), { time: 0.7, size: 0.9, before: 0.03, damp: 0.75 }), "high", 220), 0, 0.2 + 0.35 * away) }
  if (where === "street") { for (const [t, k] of [[0.031, 0.34], [0.058, 0.26], [0.093, 0.2], [0.141, 0.15], [0.21, 0.1]]) echo(t * (0.9 + 0.2 * rnd()), k, 4200); place(out, hall(padded(s, tail), { time: 1, size: 0.8, before: 0.02, damp: 0.6 }), 0, 0.22 + 0.3 * away) }
  if (where === "room") place(out, eqBoth(hall(padded(s, tail), { time: 0.38, size: 0.3, before: 0.002, damp: 0.6 }), "high", 130), 0, 0.3 + 0.3 * away)
  if (where === "hall") place(out, hall(padded(s, tail), { time: 1.9, size: 0.95, before: 0.014, damp: 0.5 }), 0, 0.32 + 0.4 * away)
  if (where === "cave") place(out, hall(padded(s, tail), { time: 3, size: 1.15, before: 0.02, damp: 0.35 }), 0, 0.42 + 0.4 * away)
  if (where === "tunnel") { place(out, eqBoth(hall(padded(s, tail), { time: 2, size: 0.45, before: 0.004, damp: 0.4 }), "peak", 420, 1.2, 5), 0, 0.4 + 0.4 * away) }
  if (where === "mountain") for (const [t, k, top] of [[0.42, 0.26, 1500], [0.78, 0.2, 1000], [1.25, 0.14, 750], [1.9, 0.09, 520]]) { const y = hall(padded(s, 0.5), { time: 0.8, size: 1.1, before: 0.001, damp: 0.7 }); place(out, eqBoth(y, "low", top), secs(t * (0.94 + 0.12 * rnd())), k * 1.6, 1.6 * (rnd() - 0.5)) }
  return out
}
const padded = (s: Stereo, more: number): Stereo => s.map((x) => { const y = new Float32Array(x.length + secs(more)); y.set(x); return y }) as Stereo
export const STYLES: { readonly [name: string]: string } = { real: "como lo oiría un micrófono", cine: "más grande que en la vida: apretado, con un empujón debajo y sala detrás", anime: "apretado y con filo: brillo, golpe seco y poca sala", cartoon: "exagerado y elástico", retro: "de consola vieja: pocos escalones y pocas muestras", lofi: "de cinta gastada" }
export function styled(s: Stereo, style: string, rnd: Dice): Stereo {
  if (style === "real") return s
  if (style === "cine" || style === "anime") {
    // El cine lo hace más grande: el golpe se aprieta, debajo va un empujón que lo sigue y detrás queda sala. El anime, lo mismo con filo en vez de peso
    const film = style === "cine", y = driven(s, film ? 0.5 : 0.62), n = y[0].length, out: Stereo = [new Float32Array(n + secs(0.9)), new Float32Array(n + secs(0.9))], env = new Float32Array(n)
    for (let i = 0, e = 0; i < n; i++) { const a = Math.abs(y[0][i]) + Math.abs(y[1][i]); e += (a - e) * (a > e ? 0.02 : 0.00045); env[i] = e }
    place(out, y, 0, 1)
    if (film) for (let i = 0, p = 0; i < n; i++) { p += (TAU * 52) / RATE; const v = 0.62 * env[i] * Math.sin(p); out[0][i] += v; out[1][i] += v }
    else { const edge = y.map((x) => eq(x.slice(), "high", 2300)) as Stereo; place(out, driven(edge, 0.5), 0, 0.9) }
    const tail = hall(padded(y, 0.9), { time: film ? 1 : 0.6, size: film ? 0.8 : 0.5, before: 0.012, damp: film ? 0.55 : 0.35 })
    place(out, eqBoth(tail, "high", film ? 120 : 400), 0, film ? 0.3 : 0.22)
    return film ? eqBoth(eqBoth(out, "lowshelf", 110, 0.7, 2.5), "highshelf", 7000, 0.7, 1.5) : eqBoth(eqBoth(out, "peak", 2900, 0.8, 4), "lowshelf", 160, 0.7, 2)
  }
  if (style === "cartoon") return eqBoth(driven(bentBy(s, [[0, 2.5], [0.07, -1.5], [0.25, 0]]), 0.3), "peak", 1500, 0.7, 4)
  if (style === "retro") { const top = loudest(s) || 1, step = 6; for (const x of s) { eq(x, "low", 5200); let h = 0; for (let i = 0; i < x.length; i++) { if (i % step === 0) h = Math.round((x[i] / top) * 11) / 11; x[i] = h * top } } return s }
  const y = bentBy(s, Array.from({ length: 40 }, (_, i) => [i * 0.13, 0.35 * (rnd() - 0.5)] as const)); return eqBoth(eqBoth(driven(y, 0.35), "low", 4600), "high", 140)
}
/** Todo el sonido, en estéreo. */
export function designed({ layers, space = "field", far = 1.5, style = "real", seconds, drive, bend, lap, seed = 0 }: Design, made?: Made, raw = false): Stereo {
  if (!SPACES[space]) throw new KultureError("bad_params", `No hay sitio "${space}".`, { path: "space", hint: Object.entries(SPACES).map(([k, d]) => `${k}: ${d}`).join("; ") })
  if (!STYLES[style]) throw new KultureError("bad_params", `No hay estilo "${style}".`, { path: "style", hint: Object.entries(STYLES).map(([k, d]) => `${k}: ${d}`).join("; ") })
  const all = layers.map((l, i) => { const g = 10 ** (num(l.gain, 0, -90, 40, `layers.${i}.gain`) / 20), pan = num(l.pan, 0, -1, 1, `layers.${i}.pan`), times: number[] = l.times ?? [num(l.at, 0, 0, 120, `layers.${i}.at`)]; const luck = dice(seed * 7919 + i * 613 + 29)
    // Lo que se repite no sale calcado: cada vez, un poco más o menos fuerte
    return times.map((t, k) => ({ t, g: times.length > 1 && !raw ? g * 10 ** ((0.12 * bell(luck))) : g, pan, s: played(k ? { ...l, seed: (l.seed ?? 0) + k * 13 } : l, i, seed, made, raw) })) }).flat()
  const end = Math.max(...all.map(({ t, s }) => t + s[0].length / RATE)), n = secs(seconds ? Math.min(end, seconds) : end), sum: Stereo = [new Float32Array(n), new Float32Array(n)], rnd = dice(seed * 7919 + 5)
  for (const { t, g, pan, s } of all) place(sum, s, secs(t) - 1, g, pan)
  let y: Stereo = sum
  if (bend !== undefined) y = bentBy(y, curve(bend, 0, -48, 48, "bend"))
  if (drive) y = driven(y, num(drive, 0, 0, 1, "drive"))
  y = placedIn(styled(y, style, rnd), space, num(far, 1.5, 0, 5000, "far"), rnd)
  if (lap) {
    // Para que se repita: el último cuarto se funde con el principio, y lo que queda es una vuelta entera
    const len = Math.min(y[0].length, secs(Math.max(...layers.flatMap((l) => (l.times ?? [l.at ?? 0]).map((t: number) => t + spanOf(l)))))), over = Math.min(secs(1), len >> 2), turn = len - over
    return y.map((x) => { const z = x.slice(0, turn); for (let i = 0; i < over; i++) { const a = ((i / over) * Math.PI) / 2; z[i] = x[i] * Math.sin(a) + x[turn + i] * Math.cos(a) } return z }) as Stereo
  }
  // Se quita la cola que ya no se oye
  const top = loudest(y) * 0.0006
  let last = y[0].length - 1
  while (last > 480 && Math.abs(y[0][last]) < top && Math.abs(y[1][last]) < top) last--
  y = y.map((x) => x.slice(0, last + 1)) as Stereo
  for (const x of y) eq(x, "high", 22)
  return edges(y, 0.0002, Math.min(0.05, y[0].length / RATE / 6))
}
export { MATTER }
export const SHAPES_OF = Object.keys(SHAPES)
