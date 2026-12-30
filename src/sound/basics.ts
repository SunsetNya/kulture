// Los ruidos de siempre (un golpe, un paso, un tajo, algo que se rompe), montados con cosas de verdad: aquí se dice qué cosa es un golpe de
// «madera de medio metro» y qué se oye al pisar cada suelo. Los toca design.ts.

import { type Layer, type Thing, designed } from "./design.ts"
import { type Stereo, clamp, dice } from "./dsp.ts"

const T = (of: string, shape: string, size: readonly number[], held: number, more: Partial<Thing> = {}): Thing => ({ of, shape, size, held, ...more })
type Stuff = { /** La cosa de `s` metros que se golpea. */ readonly body: (s: number) => Thing; /** Lo que suena además del golpe: hojas, granos, tela. */ readonly also?: (s: number) => readonly Layer[]; /** El suelo, y lo que lleva encima. */ readonly floor: Thing; readonly over?: readonly Layer[]; /** Lo duro que cae el pie ahí. */ readonly tread: number; /** En un suelo duro, el tacón también repica: a cuántos decibelios. */ readonly hard?: number }
const grit = (count: number, size: number, gain: number, of = "stone", on = "stone-floor"): Layer => ({ pile: T(of, "block", [size, 0.8 * size, 0.6 * size], 0.4), on, count, long: 0.13, lean: 0.25, force: 0.25, vary: 0.6, gain })
const GROUND = T("earth", "block", [1.2, 1.2, 0.5], 1), LEAF = T("cardboard", "plate", [0.07, 0.045, 0.0003], 0.2)
const blades = (count: number, gain: number): readonly Layer[] => [{ pile: LEAF, count, long: 0.15, lean: 0.3, force: 0.2, vary: 0.6, gain }, { noise: [[0, 2200], [0.15, 1100]], long: 0.16, q: 0.5, flutter: 0.8, level: [[0, 0], [0.012, 1], [0.06, 0.4], [0.16, 0]], gain: gain - 7 }]
const crunch = (gain: number): readonly Layer[] => [{ pile: T("ice", "block", [0.006, 0.005, 0.004], 0.6), count: 130, long: 0.17, lean: 0.35, force: 0.2, vary: 0.8, gain: gain - 4 }, { noise: [[0, 1500], [0.06, 2300], [0.2, 900]], long: 0.21, q: 0.6, flutter: 1, level: [[0, 0], [0.02, 0.8], [0.09, 1], [0.21, 0]], gain: gain - 6 }]
/** De qué puede ser lo que se golpea o se pisa. */
export const STUFF: { readonly [name: string]: Stuff } = {
  wood: { body: (s) => (s < 0.25 ? T("oak", "block", [s, 0.6 * s, 0.35 * s], 0.35) : T("oak", "box", [s, 0.7 * s, 0.6 * s], 0.45)), floor: T("oak", "plate", [2.2, 0.16, 0.025], 0.8), tread: 0.5, hard: -3 },
  metal: { body: (s) => (s < 0.05 ? T("steel", "disc", [s, 0.08 * s], 0.05) : T("steel", "shell", [1.4 * s, s, 0.0005 + 0.0016 * s], 0.17, { curve: 1.2 * s })), also: (s) => (s < 0.05 ? [] : [{ noise: [[0, 4600], [0.09, 2600]], long: 0.1, q: 0.45, flutter: 0.5, level: [[0, 1], [0.02, 0.4], [0.1, 0]], gain: -9 }, { hit: T("steel", "plate", [0.6 * s, 0.35 * s, 0.0008 + 0.002 * s], 0.3), force: 0.45, loose: 0.5, at: 0.003, gain: -3 }]), floor: T("steel", "plate", [2, 1.2, 0.004], 0.5), over: [{ hit: T("steel", "plate", [0.5, 0.4, 0.004], 0.5), force: 0.25, loose: 0.5, at: 0.02, gain: -10 }], tread: 0.45, hard: 2 },
  glass: { body: (s) => T("glass", "vessel", [s, 0.0012 + 0.012 * s], 0.18), floor: T("glass", "plate", [1.2, 0.8, 0.012], 0.8), tread: 0.4, hard: 4 },
  ceramic: { body: (s) => T("ceramic", "vessel", [s, 0.002 + 0.025 * s], 0.3), floor: T("ceramic", "plate", [0.4, 0.4, 0.01], 0.97), over: [grit(8, 0.005, -18)], tread: 0.5, hard: 4 },
  stone: { body: (s) => T("stone", "block", [s, 0.8 * s, 0.6 * s], 0.5), also: (s) => [grit(Math.round(clamp(40 * s, 3, 40)), 0.006, -16)], floor: T("stone", "block", [1.5, 1.5, 0.3], 1), over: [grit(22, 0.006, -11), { rub: "boot", on: "stone", at: 0.06, long: 0.09, speed: [[0, 0.4], [0.09, 0]], press: 0.3, gain: -17 }], tread: 0.5, hard: 2 },
  plastic: { body: (s) => T("plastic", "shell", [s, 0.7 * s, 0.0015 + 0.004 * s], 0.4, { curve: 0.6 * s }), floor: T("plastic", "plate", [1.5, 1.5, 0.004], 0.95), tread: 0.45 },
  cloth: { body: (s) => T("cloth", "block", [s, 0.7 * s, 0.4 * s], 0.9), also: () => [{ noise: [[0, 900], [0.12, 400]], long: 0.12, q: 0.5, flutter: 0.6, level: [[0, 0], [0.006, 1], [0.12, 0]], gain: -10 }], floor: T("cloth", "block", [1.5, 1.5, 0.03], 1), over: [{ rub: T("leather", "block", [0.28, 0.1, 0.03], 0.9), on: "cloth", at: 0.03, long: 0.13, speed: [[0, 0.35], [0.13, 0]], press: 0.4, gain: -12 }], tread: 0.4 },
  earth: { body: (s) => T("earth", "block", [s, 0.8 * s, 0.6 * s], 0.8), also: () => [grit(26, 0.008, -9, "earth", "ground")], floor: GROUND, over: [grit(26, 0.007, -9, "stone", "ground")], tread: 0.55 },
  grass: { body: (s) => T("earth", "block", [s, 0.8 * s, 0.6 * s], 0.9), also: () => blades(30, -3), floor: GROUND, over: blades(26, -5), tread: 0.5 },
  snow: { body: (s) => T("cloth", "block", [s, 0.8 * s, 0.6 * s], 1), also: () => crunch(2), floor: T("cloth", "block", [1.2, 1.2, 0.3], 1), over: crunch(2), tread: 0.5 },
  gravel: { body: (s) => T("stone", "block", [s, 0.8 * s, 0.6 * s], 0.7), also: () => [grit(40, 0.014, -2, "stone", "pebble")], floor: GROUND, over: [grit(60, 0.015, 3, "stone", "pebble")], tread: 0.45 },
  ice: { body: (s) => T("ice", "block", [s, 0.8 * s, 0.5 * s], 0.4), also: () => [grit(14, 0.008, -9, "ice", "ice-floor")], floor: T("ice", "block", [2, 2, 0.2], 1), over: [grit(14, 0.006, -10, "ice", "ice-floor")], tread: 0.45 },
  rubber: { body: (s) => T("rubber", "block", [s, 0.8 * s, 0.6 * s], 0.5), floor: T("rubber", "block", [1.5, 1.5, 0.02], 1), over: [{ rub: T("rubber", "block", [0.07, 0.06, 0.02], 0.9), on: "rubber", at: 0.05, long: 0.06, speed: 0.12, press: 0.5, jerk: 0.8, gain: -14 }], tread: 0.45 },
  bone: { body: (s) => T("bone", "rod", [s, 0.09 * s + 0.004], 0.35), floor: T("bone", "plate", [0.6, 0.4, 0.015], 0.8), tread: 0.45 },
  flesh: { body: (s) => T("flesh", "block", [s, 0.7 * s, 0.5 * s], 0.7), also: () => [{ noise: [[0, 1300], [0.05, 500]], long: 0.055, q: 0.5, level: [[0, 1], [0.055, 0]], gain: -9 }], floor: T("flesh", "block", [1, 0.5, 0.3], 1), tread: 0.5 },
}
/** Lo que se oye de una de esas cosas al darle, y de un pie que pisa. Cada `seed`, otro golpe: ni la fuerza, ni el sitio ni el tiempo son iguales. */
function struck(stuff: string, size: number, rnd: () => number): readonly Layer[] {
  const S = STUFF[stuff] ?? STUFF.wood, s = clamp(size, 0.008, 4)
  return [{ hit: S.body(s), ...(s > 0.05 ? { with: "stone-floor" } : {}), force: 0.6 + 0.1 * rnd(), where: 0.15 + 0.3 * rnd(), loose: stuff === "metal" && s > 0.05 ? 0.5 : 0.1 }, ...(S.also?.(s) ?? [])]
}
function trod(stuff: string, size: number, rnd: () => number): readonly Layer[] {
  // `size`: 0,2 es el pie de alguien; un gigante pisa más hondo y más despacio
  const S = STUFF[stuff] ?? STUFF.wood, big = clamp(size / 0.2, 0.3, 12), gap = (0.062 + 0.03 * rnd()) * big ** 0.4, f = S.tread * (0.94 + 0.12 * rnd()), foot = (l: Thing): Thing => ({ ...l, size: l.size.map((x) => x * big) })
  return [
    { hit: S.floor, with: foot(T("rubber", "block", [0.07, 0.065, 0.025], 0.9)), force: f, where: 0.2 + 0.4 * rnd(), gain: 1 }, ...(S.hard === undefined ? [] : [{ hit: S.floor, with: foot(T("plastic", "block", [0.05, 0.02, 0.012], 0.8)), force: 0.8 * f, where: 0.2 + 0.4 * rnd(), at: 0.001, gain: S.hard }, { hit: S.floor, with: foot(T("plastic", "block", [0.04, 0.03, 0.008], 0.8)), force: 0.5 * f, where: 0.3 + 0.4 * rnd(), at: gap + 0.002, gain: S.hard - 3 }]), { thump: 92 / big ** 0.45, long: 0.08 * big ** 0.3, drop: 0.6, gain: -9 + 5 * Math.log2(Math.max(1, big)) },
    { hit: S.floor, with: foot(T("leather", "block", [0.28, 0.1, 0.03], 0.8)), force: 0.72 * f, where: 0.3 + 0.4 * rnd(), at: gap, gain: -4 }, ...(S.over ?? []), ...(S.over ?? []).filter((l) => l.pile || l.noise).map((l) => ({ ...l, at: gap, gain: l.gain - 4, seed: 7 })),
  ]
}
type Ask = { readonly stuff?: string; readonly size?: number; readonly pitch?: number; readonly seconds?: number; readonly seed: number }
/** Los que se tocan así. Los demás de sound.add son de close.ts y de make.ts. */
export const BASIC: { readonly [kind: string]: (a: Ask, rnd: () => number) => { readonly layers: readonly Layer[]; readonly space?: string } } = {
  hit: ({ stuff = "wood", size = 0.1 }, rnd) => ({ layers: struck(stuff, size, rnd) }),
  step: ({ stuff = "wood", size = 0.2 }, rnd) => ({ layers: trod(stuff, size, rnd) }),
  whoosh: ({ seconds = 0.5 }) => ({ layers: [{ swish: 14, thick: 0.012, long: seconds }, { swish: 14, thick: 0.05, long: seconds, gain: -3 }] }),
  chime: ({ pitch = 1046 }) => ({ space: "room", layers: [{ hit: { of: "bronze", shape: "vessel", size: [0.09, 0.003], held: 0.02, pitch }, with: "nail", force: 0.35 }] }),
  slash: ({ seconds = 0.6 }) => ({ layers: [{ swish: 30, thick: 0.0075, long: seconds, peak: 0.5, from: -0.7, to: 0.7 }, { swish: 30, thick: 0.03, long: seconds, peak: 0.5, from: -0.7, to: 0.7, gain: -5 }] }),
  unsheathe: ({ seconds = 1 }) => ({ space: "room", layers: [{ hit: "buckle", force: 0.3, loose: 0.3, gain: -8 }, { rub: { like: "sword", held: 0.6 }, on: "leather", at: 0.03, long: seconds, speed: [[0, 0.12], [0.6 * seconds, 0.5], [seconds, 1.2]], press: 0.5, gain: -4 }, { rub: { like: "sword", held: 0.5 }, on: "steel", at: 0.05, long: seconds - 0.03, speed: [[0, 0.1], [0.6 * seconds, 0.6], [seconds - 0.03, 1.4]], press: 0.6, gain: -3 }, { hit: { of: "steel", shape: "blade", size: [0.9, 0.045, 0.0045], held: 0.015 }, with: "nail", force: 0.5, where: 0.96, at: seconds, gain: 10 }] }),
  // Lo agudo sale de lo pequeño y fino que es: `pitch` encoge o agranda el vaso
  glass: ({ pitch = 2150 }, rnd) => { const k = clamp(2150 / pitch, 0.2, 8) ** 0.5, of = "glass", shard = (a: number, b: number, c: number): Thing => T(of, "plate", [a * k, b * k, c], 0.15); return { space: "room", layers: [{ crack: T(of, "vessel", [0.07 * k, 0.0016], 0.2), long: 0.16, splinter: 0.35, gain: -2 }, { crack: T(of, "vessel", [0.075 * k, 0.003], 0.35), long: 0.2, splinter: 0.5, gain: -8 }, { pile: shard(0.05, 0.03, 0.003), on: "tile", at: 0.04, count: 90 + Math.round(40 * rnd()), long: 0.9, lean: 0.12, force: 0.42, vary: 0.6, gain: 6, eq: [[5200, 6, 0.5]] }, { pile: shard(0.02, 0.012, 0.002), on: "tile", at: 0.08, count: 60, long: 1.2, lean: 0.2, force: 0.3, vary: 0.6, gain: 3, eq: [[6500, 5, 0.5]] }] } },
  crash: ({ size = 0.5 }) => { const s = clamp(size, 0.1, 6); return { space: "room", layers: [{ hit: { of: "pine", shape: "box", size: [s, 0.7 * s, 0.6 * s], held: 0.5 }, with: "stone-floor", force: 0.85, loose: 0.3, gain: 3 }, { thump: 78 / (s / 0.5) ** 0.35, long: 0.2, drop: 0.9 }, { crack: { of: "pine", shape: "plate", size: [s, 0.2 * s, 0.015], held: 0.4 }, long: 0.35, splinter: 0.8 }, { pile: { of: "pine", shape: "plate", size: [0.35 * s, 0.08 * s, 0.012], held: 0.3 }, on: "stone-floor", at: 0.08, count: 20, long: 1.25, lean: 0.08, force: 0.5, vary: 0.6, gain: -4 }, { pile: { of: "steel", shape: "rod", size: [0.05, 0.003], held: 0.2 }, on: "stone-floor", at: 0.15, count: 11, long: 1.3, lean: 0.2, force: 0.3, vary: 0.4, gain: -14 }, { pile: { of: "pine", shape: "plate", size: [0.2 * s, 0.05 * s, 0.01], held: 0.3 }, on: "stone-floor", at: 0.95, count: 5, long: 0.5, lean: 0.2, force: 0.3, vary: 0.4, gain: -9 }] } },
  slide: ({ seconds = 1.6, size = 0.6 }) => ({ space: "room", layers: [{ rub: { of: "pine", shape: "box", size: [size, 0.7 * size, 0.6 * size], held: 0.6 }, on: "stone", long: seconds, speed: [[0, 0.08], [0.6 * seconds, 0.4], [seconds, 0.9]], press: 0.9, jerk: 0.15 }, { rub: { of: "oak", shape: "plate", size: [size, 0.5 * size, 0.02], held: 0.5 }, on: "oak", long: seconds, speed: [[0, 0.04], [seconds, 0.3]], press: 0.8, jerk: 0.7, gain: -9 }] }),
}
/** Aquí las capas ya están medidas entre sí tal como salen: no se igualan. */
export function basic(kind: string, a: Ask): Stereo { const rnd = dice(a.seed * 5381 + kind.length * 97 + 3); return designed({ far: 1.5, seed: a.seed, ...BASIC[kind](a, rnd) }, undefined, true) }
