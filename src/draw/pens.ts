// Lo que hace falta decir para dibujar en vez de fotografiar: de cada material, su sombra y su tinta (`drawn` en material.create); y de la escena, de dónde
// viene la luz y cómo es la línea (`drawn` en scene.set). Lo que no se diga sale del color del material.

import type { Material, State } from "../core/doc.ts"
import type { Vec3 } from "../math/vec.ts"
import { v3 } from "../math/vec.ts"
import { hexToLinear } from "../tex/color.ts"
import { FINISH_RULES, type Finish, whole, withFinish } from "./finish.ts"
import { PAINT_RULES, type PaintSpec, sunIn } from "./paint.ts"
import { COLOR, DIRECTION, GROUP, NUMBER, type Rule, YES, read } from "./read.ts"

/** Cómo se dibuja un material. Todo opcional. */
export type DrawnLook = {
  shade?: string; cut?: number; deep?: string; deepCut?: number; shine?: string; shineCut?: number; rim?: string; rimWidth?: number
  ink?: string; inkWidth?: number; seam?: number; touch?: number; flat?: boolean; shadows?: boolean
  soft?: number; through?: string; fluff?: number; mirror?: number; glass?: number; water?: WaterLook; sway?: number
}
/** Agua pintada. */
export type WaterLook = { wave?: number; high?: number; clear?: number; deep?: string; foam?: number; sheen?: number; glow?: number }
/** Cómo se dibuja la escena. */
export type DrawnSheet = { sun?: Vec3; tint?: string; dusk?: string; rim?: Vec3 | false; ink?: number; near?: number; crease?: number; fine?: number; hold?: number; /** null: ninguno, aunque la escena lo lleve. */ finish?: Finish | null; /** Pintada, y no entintada en plano. */ paint?: PaintSpec | null }

export const WATER_RULES: Record<keyof WaterLook, Rule> = {
  wave: { kind: NUMBER, lo: 0.001, hi: 1000, what: "metros que mide una onda (0.6)" },
  high: { kind: NUMBER, lo: 0, hi: 2, what: "lo movida que está: 0, un espejo; 0.05, un charco; 0.25, el mar (0.12)" },
  clear: { kind: NUMBER, lo: 0, hi: 1000, what: "metros a los que se deja de ver el fondo; 0, no se ve (3)" },
  deep: { kind: COLOR, what: "el color de lo hondo (#0b4f9e)" },
  sheen: { kind: NUMBER, lo: 0, hi: 1, what: "lo que refleja mirada de refilón: 0.9, como la de verdad; 0.3, para que se vea el fondo hasta lejos (0.9)" },
  glow: { kind: NUMBER, lo: 0, hi: 4, what: "lo que brilla lo poco hondo, con la luz que baila en el fondo: más, más turquesa (1)" },
  foam: { kind: NUMBER, lo: 0, hi: 100, what: "espuma donde cubre menos de estos metros: la orilla, una roca (0)" },
}

export const LOOK_RULES: Record<keyof DrawnLook, Rule> = {
  shade: { kind: COLOR, what: "color a la sombra (sin él, uno más oscuro y frío)" },
  cut: { kind: NUMBER, lo: -1, hi: 1, what: "dónde cae el corte entre luz y sombra: 0 donde la superficie está de canto a la luz, 0.3 más sombra, −0.3 menos (0.08)" },
  deep: { kind: COLOR, what: "un tercer tono, más hondo, donde se aparta más de la luz" },
  deepCut: { kind: NUMBER, lo: -1, hi: 1, what: "dónde empieza el tono hondo (−0.5)" },
  shine: { kind: COLOR, what: "mancha de brillo: cuero, metal, un ojo" },
  shineCut: { kind: NUMBER, lo: 0, hi: 1, what: "lo pequeña que es esa mancha (0.95; más cerca de 1, menor)" },
  rim: { kind: COLOR, what: "filo de luz en el borde, del lado de scene.set { drawn: { rim } }: despega lo oscuro del fondo" },
  rimWidth: { kind: NUMBER, lo: 0, hi: 1, what: "ancho de ese filo (0.18)" },
  ink: { kind: COLOR, what: "color de la línea (sin él, el del material casi negro)" },
  inkWidth: { kind: NUMBER, lo: 0, hi: 6, what: "grosor de la línea, en veces el de la escena; 0, sin línea: lo que va pintado encima, como un ojo o una costura" },
  seam: { kind: NUMBER, lo: 0, hi: 1, what: "línea entre dos regiones de la misma pieza: de 0 (solo si una pasa por delante) a 1 (0.45)" },
  touch: { kind: NUMBER, lo: 0, hi: 1, what: "línea donde toca otra pieza: de 0 a 1 (0.45)" },
  flat: { kind: YES, what: "siempre su color exacto, sin luz ni sombra: tinta, iris, pantallas" },
  shadows: { kind: YES, what: "false: no recoge la sombra de lo demás" },
  soft: { kind: NUMBER, lo: 0, hi: 1, what: "pintando: lo blando que es su paso de la luz a la sombra, si no es el de la escena" },
  through: { kind: COLOR, what: "pintando: el color que toma con la luz detrás, porque la atraviesa: hojas, pétalos, una oreja, una tela fina" },
  fluff: { kind: NUMBER, lo: 0, hi: 1, what: "pintando: 1, se ilumina como si mirara hacia arriba; para que un prado no sea un montón de láminas (0)" },
  mirror: { kind: NUMBER, lo: 0, hi: 1, what: "pintando: lo que refleja de frente: metal, un charco, un suelo mojado (0; el agua, 0.03)" },
  glass: { kind: NUMBER, lo: 0, hi: 1, what: "pintando: transparente, y lo que tiñe con su color: 0.1, un cristal limpio; 1, una botella de color (0: no es cristal)" },
  water: { kind: GROUP, inside: WATER_RULES, what: "pintando: es agua, con sus ondas, lo que refleja y lo que deja ver del fondo. `color` tiñe lo que se ve a través" },
  sway: { kind: NUMBER, lo: 0, hi: 2, what: "pintando: lo que se inclina con el viento de la escena, en metros por metro de alto; en cada copia, a su tiempo (0)" },
}
export const SHEET_RULES: Record<keyof DrawnSheet, Rule> = {
  sun: { kind: DIRECTION, what: "hacia dónde está la luz, [x, y, z] (sin decirlo, el sol de la escena; sin sol, arriba, delante y a la izquierda)" },
  tint: { kind: COLOR, what: "lo que tiñe todo: #8fa3d9 de noche, #ffd9b0 al atardecer" },
  dusk: { kind: COLOR, what: "lo que tiñe además las sombras" },
  rim: { kind: DIRECTION, off: false, what: "de dónde viene el filo de luz de los materiales que lo llevan; false, de ningún sitio" },
  ink: { kind: NUMBER, lo: 0, hi: 60, what: "grosor de la línea en píxeles, en una imagen de 1080 de alto: escala con ella (2.5)" },
  near: { kind: NUMBER, lo: 0, hi: 1e6, what: "metros a los que la línea mide lo suyo: más cerca engorda y más lejos adelgaza. 0, igual a cualquier distancia (0)" },
  crease: { kind: NUMBER, lo: 5, hi: 180, what: "grados a partir de los que un canto vivo lleva línea (42)" },
  fine: { kind: NUMBER, lo: 1, hi: 6, what: "puntos por píxel en cada eje (4)" },
  hold: { kind: NUMBER, lo: 1, hi: 12, what: "en un vídeo, fotogramas que dura cada dibujo de los personajes: 2 es el ritmo del anime, 3 más seco, 1 todo suave (2). La cámara y el decorado se mueven siempre en todos" },
  finish: { kind: GROUP, off: null, inside: FINISH_RULES, what: "el acabado, como en la composición de un anime: desenfoque, bruma, luz que se derrama, difusión, etalonado, grano… Ver `finish`" },
  paint: { kind: GROUP, off: null, inside: PAINT_RULES, what: "pintada como el fondo de un anime, y no en plano: sol con sombra azul, cielo con nubes, agua, bruma, ojo de pez. Ver `paint`. {} vale" },
}

export const readLook = (v: unknown, path = "drawn"): DrawnLook => read<DrawnLook>(v, LOOK_RULES, path, { drawn: { shade: "#c79a9f", ink: "#3a1c22" } })
export const readSheet = (v: unknown, path = "drawn"): DrawnSheet => read<DrawnSheet>(v, SHEET_RULES, path, { drawn: { sun: [-0.5, -0.6, 0.6], ink: 2.5 } })
/** Lo de la escena con lo que se pide ahora por encima, de uno en uno; el acabado, también. */
export function joinSheet(old: DrawnSheet | undefined, asked: DrawnSheet, path = "drawn"): DrawnSheet {
  const { finish, paint, ...rest } = { ...old, ...asked }, f = asked.finish === undefined ? finish : withFinish(old?.finish, asked.finish), had = old?.paint, now = asked.paint
  // La pintura, y el cielo dentro de ella, también se cambian de uno en uno
  const p = now === undefined ? paint : now === null ? null : { ...had, ...now, ...(had?.sky || now.sky ? { sky: { ...had?.sky, ...now.sky } } : {}) }
  return { ...rest, ...(f ? { finish: whole(f, `${path}.finish`) } : {}), ...(p ? { paint: p } : {}) }
}

/** Una pluma, resuelta: lo que se escribe para la tarjeta. Los tonos son lo que se multiplica el color del material, en lineal. */
export type Pen = {
  shade: Vec3; edge: number
  /** null: no lleva. */
  deep: Vec3 | null; deepEdge: number; shine: Vec3 | null; shineEdge: number
  rim: Vec3; rimWidth: number
  line: Vec3; width: number; seam: number; touch: number
  flat: boolean; open: boolean
  /** Pintando. `ownShade`: su sombra es la que dice, no la de la escena. `soft` −1: la de la escena. */
  ownShade: boolean; soft: number; through: Vec3 | null; fluff: number; mirror: number; glass: number; water: { wave: number; high: number; clear: number; deep: Vec3; foam: number; sheen: number; glow: number } | null; sway: number
}
const linear = (hex: string): Vec3 => { const c: Vec3 = [0, 0, 0]; hexToLinear(hex, c as [number, number, number]); return c }
/** Lo que se multiplica la sombra de quien no dice la suya: la mitad de luz y un poco hacia el azul. */
const AUTO: Vec3 = [0.44, 0.4, 0.52]
/** Por debajo de esto un canal no se puede llevar a otro color multiplicando: se cuenta como si lo tuviera. */
const DARK = 1e-3

export function penOf(m: Pick<Material, "color" | "drawn">, painted = false): Pen {
  const d = m.drawn ?? {}, base = linear(m.color), over = (hex: string): Vec3 => { const c = linear(hex); return [0, 1, 2].map((i) => c[i] / Math.max(DARK, base[i])) as unknown as Vec3 }
  return {
    shade: d.shade ? over(d.shade) : AUTO, edge: d.cut ?? 0.08, deep: d.deep ? over(d.deep) : null, deepEdge: d.deepCut ?? -0.5, shine: d.shine ? over(d.shine) : null, shineEdge: d.shineCut ?? 0.95,
    rim: d.rim ? linear(d.rim) : [0, 0, 0], rimWidth: d.rim ? d.rimWidth ?? 0.18 : 0,
    line: d.ink ? linear(d.ink) : (base.map((v) => 0.004 + 0.035 * v) as unknown as Vec3), width: d.inkWidth ?? (painted && !d.ink ? 0 : 1), seam: d.seam ?? 0.45, touch: d.touch ?? 0.45, flat: !!d.flat, open: d.shadows === false,
    ownShade: !!d.shade, soft: d.soft ?? -1, through: d.through ? over(d.through) : null, fluff: d.fluff ?? 0, mirror: d.mirror ?? (d.water ? 0.03 : 0), glass: d.glass ?? 0, sway: d.sway ?? 0,
    water: d.water ? { wave: d.water.wave ?? 0.6, high: d.water.high ?? 0.12, clear: d.water.clear ?? 3, deep: linear(d.water.deep ?? "#0b4f9e"), foam: d.water.foam ?? 0, sheen: d.water.sheen ?? 0.9, glow: d.water.glow ?? 1 } : null,
  }
}

/** Los ajustes de la hoja, resueltos para una imagen de ese alto. */
export type Sheet = { sun: Vec3; soft: number; tint: Vec3; dusk: Vec3; rim: Vec3; rimForce: number; lift: number; line: number; crease: number; reach: number; near: number; fine: number }
export function sheetOf(state: State, asked: DrawnSheet, height: number, sun: Vec3 | null): Sheet {
  const d = joinSheet(state.scene.drawn, asked), rim = d.rim ?? [0.75, 0.55, 0.35]
  return {
    sun: v3.norm(d.sun ?? sunIn(d.paint ?? undefined) ?? sun ?? [-0.45, -0.62, 0.64]), soft: 0.0015, tint: d.tint ? linear(d.tint) : [1, 1, 1], dusk: d.dusk ? linear(d.dusk) : [1, 1, 1],
    rim: rim ? v3.norm(rim) : [0, 0, 1], rimForce: rim ? 1 : 0, lift: 0.0015, line: ((d.ink ?? 2.5) * height) / 1080, crease: d.crease ?? 42, reach: 2.2, near: d.near ?? 0, fine: Math.round(d.fine ?? 4),
  }
}
