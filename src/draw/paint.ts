// Pintar en vez de entintar (`drawn: { paint }`): cómo es la luz, el aire y el cielo de una escena pintada como el fondo de un anime de verano. Lo que se pide, con sus
// reglas, y lo que se le escribe a la tarjeta (wgsl/painted.wgsl).

import type { Vec3 } from "../math/vec.ts"
import { COLOR, GROUP, LIST, NUMBER, PAIR, type Rule } from "./read.ts"
import type { WindSpec } from "./sway.ts"
import { SKY_RULES, type SkySpec, toward } from "./sky.ts"

export type PaintSpec = { sky?: SkySpec; shade?: string; soft?: number; over?: string; under?: string; warm?: string; sunColor?: string; hollow?: number; hollowFar?: number; haze?: number; hazeMost?: number; hazeFrom?: number; hazeColor?: string; fisheye?: number; mottle?: number; glint?: number; rings?: number[][]; wind?: WindSpec }
const WIND_RULES: Record<keyof WindSpec, Rule> = {
  to: { kind: PAIR, lo: -60, hi: 60, what: "hacia dónde sopla y a cuánto, en m/s: [x, y] ([3, 0])" },
  gust: { kind: NUMBER, lo: 0.1, hi: 1000, what: "metros que mide una racha (6)" },
}
export const PAINT_RULES: Record<keyof PaintSpec, Rule> = {
  sky: { kind: GROUP, inside: SKY_RULES, what: "el cielo y sus nubes. Se ve donde no hay nada, y en lo que refleja" },
  shade: { kind: COLOR, what: "por lo que se multiplica lo que está a la sombra: un azul (#7f95d6)" },
  soft: { kind: NUMBER, lo: 0, hi: 1, what: "lo blando que es el paso de la luz a la sombra: 0, a cuchillo; 0.5, redondeado (0.12)" },
  over: { kind: COLOR, what: "lo que llega del cielo a la sombra de lo que mira hacia arriba (#c4d8ff)" },
  under: { kind: COLOR, what: "lo que rebota del suelo en la sombra de lo que mira hacia abajo (#a99f95)" },
  warm: { kind: COLOR, what: "el filo entre luz y sombra, que se enciende (#ffc9a0)" },
  sunColor: { kind: COLOR, what: "color de la luz (#fff4dc)" },
  hollow: { kind: NUMBER, lo: 0, hi: 1, what: "cuánto se oscurece un hueco o donde dos cosas se tocan (0.6)" },
  hollowFar: { kind: NUMBER, lo: 0.001, hi: 1000, what: "hasta cuántos metros se mira para saber si es un hueco (0.8)" },
  haze: { kind: NUMBER, lo: 0, hi: 1e6, what: "metros en los que lo lejano se va hundiendo en el azul; 0, nada (0)" },
  hazeMost: { kind: NUMBER, lo: 0, hi: 1, what: "cuánto se hunde como mucho (0.75)" },
  hazeFrom: { kind: NUMBER, lo: 0, hi: 1e6, what: "desde cuántos metros empieza (0)" },
  hazeColor: { kind: COLOR, what: "en qué color se hunde, si no es el del horizonte del cielo" },
  fisheye: { kind: NUMBER, lo: 0, hi: 220, what: "ojo de pez: los grados que abarca de alto. El horizonte se curva. 0, la lente de la cámara (0)" },
  mottle: { kind: NUMBER, lo: 0, hi: 1, what: "lo que cambia cada color a manchas, más cálido o más frío, como pintado a mano (0.12)" },
  glint: { kind: NUMBER, lo: 0, hi: 4, what: "chispas de sol en el agua (0.6)" },
  wind: { kind: GROUP, inside: WIND_RULES, what: "el viento que mueve lo que lleva `sway` en su material: hierba, hojas, flores" },
  rings: { kind: LIST, of: { kind: LIST, of: { kind: NUMBER, lo: -1e6, hi: 1e6, what: "un número" }, lo: 4, hi: 4, what: "[x, y, segundo en que nace, fuerza]" }, lo: 0, hi: 8, what: "ondas redondas en el agua, como de una gota: [[x, y, segundo en que nace, fuerza (0.3)], …]" },
}

/** Hacia el sol del cielo, si lo dice. */
export const sunIn = (p: PaintSpec | undefined): Vec3 | null => (p?.sky?.sun ? toward(p.sky.sun) : null)
