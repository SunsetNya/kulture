// El cielo pintado (wgsl/sky.wgsl), visto desde Node: lee lo que se pide, amontona las bolas de cada nube y manda pintar la lámina. Se guarda en la tarjeta mientras no cambie.

import { type Vec3, v3 } from "../math/vec.ts"
import { hexToLinear } from "../tex/color.ts"
import { CHOICE, COLOR, DIRECTION, GROUP, LIST, NUMBER, PAIR, type Rule } from "./read.ts"

export type CloudSpec = { kind?: string; at?: [number, number]; size?: number; tall?: number; seed?: number; light?: Vec3; tones?: string[]; blush?: string; detail?: number; soft?: number; fade?: number; fray?: number; lumps?: [number, number, number][]; tilt?: number }
export type SkySpec = { sun?: [number, number]; sunSize?: number; sunColor?: string; halo?: number; zenith?: string; middle?: string; horizon?: string; curve?: number; mist?: number; wisps?: number; wispColor?: string; wispTurn?: number; specks?: number; seed?: number; fine?: number; drift?: number; clouds?: CloudSpec[] }

const KINDS = ["tower", "heap", "puff", "scrap", "bank", "flock"] as const
export const CLOUD_RULES: Record<keyof CloudSpec, Rule> = {
  kind: { kind: CHOICE, among: KINDS, what: "tower, la torre de coliflor del verano; heap, un montón ancho de panza lisa; puff, una suelta; scrap, un jirón deshilachado; bank, una hilera baja en el horizonte; flock, una bandada de jirones y nubecillas en `size` grados a la redonda (heap)" },
  at: { kind: PAIR, lo: -360, hi: 360, what: "dónde: [acimut, altura de su base], en grados. Acimut 0 es +Y y crece hacia +X" },
  size: { kind: NUMBER, lo: 0.5, hi: 170, what: "grados que ocupa de ancho (30)" },
  tall: { kind: NUMBER, lo: 0.1, hi: 6, what: "lo alta que es frente a lo ancha (según la clase: 1.9 la torre, 0.55 el montón)" },
  seed: { kind: NUMBER, lo: 0, hi: 1e6, what: "otra semilla, otra nube" },
  light: { kind: DIRECTION, what: "de dónde le da la luz, si no es del sol: [derecha, fondo, arriba], visto por quien la mira" },
  tones: { kind: LIST, of: { kind: COLOR, what: "un tono" }, lo: 4, hi: 4, what: "sus cuatro tonos, de la luz a lo hondo" },
  blush: { kind: COLOR, what: "lo que tiñe a manchas sus sombras: un rosa o un malva muy claros" },
  detail: { kind: NUMBER, lo: 0, hi: 2.5, what: "lo abultada que es: 0, lisa; 1, coliflor" },
  soft: { kind: NUMBER, lo: 0, hi: 1, what: "lo blando que es el paso de un tono a otro (0.35)" },
  fade: { kind: NUMBER, lo: 0, hi: 1, what: "lo que se hunde en el color del horizonte, como si estuviera lejos (0)" },
  fray: { kind: NUMBER, lo: 0, hi: 3, what: "lo deshilachado del borde (0.5)" },
  lumps: { kind: LIST, of: { kind: LIST, of: { kind: NUMBER, lo: -20, hi: 20, what: "un número" }, lo: 3, hi: 3, what: "[x, y, radio]" }, lo: 1, hi: 200, what: "su forma a mano, con bolas: [[x, y, radio], …], en medias anchuras de la nube, con la base en y = 0" },
  tilt: { kind: NUMBER, lo: -180, hi: 180, what: "grados que se inclina" },
}
export const SKY_RULES: Record<keyof SkySpec, Rule> = {
  sun: { kind: PAIR, lo: -360, hi: 360, what: "dónde está el sol en el cielo: [acimut, altura] en grados. Sin decirlo, de donde viene la luz" },
  sunSize: { kind: NUMBER, lo: 0, hi: 30, what: "grados que mide el disco (1.1); 0, no se ve" },
  sunColor: { kind: COLOR, what: "color del sol y de su halo (blanco cálido)" },
  halo: { kind: NUMBER, lo: 0, hi: 4, what: "cuánto aclara el cielo a su alrededor (0.5)" },
  zenith: { kind: COLOR, what: "el azul de arriba (#07297d)" },
  middle: { kind: COLOR, what: "el azul de en medio (#1a5fce)" },
  horizon: { kind: COLOR, what: "el color del horizonte, y el de lo que está lejos (#86c6f2)" },
  curve: { kind: NUMBER, lo: 0.2, hi: 4, what: "a qué altura llega el azul de arriba: menor, antes (0.8)" },
  mist: { kind: NUMBER, lo: 0, hi: 1, what: "calima junto al horizonte (0.35)" },
  wisps: { kind: NUMBER, lo: 0, hi: 1.5, what: "hebras altas, peinadas por el viento (0.7)" },
  wispColor: { kind: COLOR, what: "su color" },
  wispTurn: { kind: NUMBER, lo: -360, hi: 360, what: "hacia dónde las peina el viento, en grados" },
  specks: { kind: NUMBER, lo: 0, hi: 4, what: "chispas sueltas de luz (0)" },
  seed: { kind: NUMBER, lo: 0, hi: 1e6, what: "otra semilla" },
  fine: { kind: NUMBER, lo: 0.1, hi: 1, what: "lo fina que es la lámina: 1, la mejor; 0.25, para ensayar" },
  drift: { kind: NUMBER, lo: -100, hi: 100, what: "lo que se corren las hebras altas" },
  clouds: { kind: LIST, of: { kind: GROUP, inside: CLOUD_RULES, what: "una nube" }, lo: 0, hi: 60, what: "las nubes, de la más lejana a la más cercana" },
}

export const linear = (hex: string): Vec3 => { const c: Vec3 = [0, 0, 0]; hexToLinear(hex, c as [number, number, number]); return c }
export const toward = ([az, el]: readonly number[]): Vec3 => { const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180; return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)] }
export const dice = (seed: number): (() => number) => { let s = (Math.imul(seed + 1, 2654435761) ^ 0x9e3779b9) >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/** Las bolas de una nube, en medias anchuras: x a la derecha, y hacia arriba desde la base, z hacia el fondo. */
export function blobsOf(c: CloudSpec): [number, number, number, number][] {
  const r = dice(Math.round(c.seed ?? 1)), kind = c.kind ?? "heap", tall = 2 * (c.tall ?? { tower: 1.9, heap: 0.55, puff: 0.6, scrap: 0.5, bank: 0.22 }[kind]!), out: [number, number, number, number][] = []
  if (c.lumps) {
    // A mano: cada bola lleva otras por encima, para que no se le vea la cuenta
    // Cada una es un racimo: unas más adelante que otras, con coles redondas por arriba y por delante, y en ellas otras menores. Así se leen sueltas y no como una sola masa
    const knobs = (x: number, y: number, z: number, s: number, n: number, a0: number, a1: number, deep: number): void => {
      for (let i = 0; i < n; i++) {
        const up = mix(-0.35, 1, (i + r()) / n), a = 2.4 * i + r(), flat = Math.sqrt(Math.max(0, 1 - up * up)), k = s * mix(a0, a1, r()), d = s * 0.86, q = [x + Math.cos(a) * flat * d, y + up * d, z - Math.abs(Math.sin(a)) * flat * d * 0.9]
        out.push([q[0], q[1], q[2], k])
        if (deep && k > 0.055) knobs(q[0], q[1], q[2], k, 4, 0.34, 0.52, 0)
      }
    }
    for (const [x, y, s] of c.lumps) { const z = (r() - 0.5) * 0.9 * s; out.push([x, y, z, s * 0.84]); knobs(x, y, z, s * 0.84, 8, 0.34, 0.56, 1) }
    return out
  }
  if (kind === "tower") {
    // De abajo arriba: un pie ancho, una cintura, y la cabeza que se abre; cada piso, varias bolas alrededor de un eje que serpentea
    const floors = Math.max(4, Math.round(3.2 * tall)), lean = (r() - 0.5) * 0.5
    let x = 0
    for (let f = 0; f < floors; f++) {
      const u = f / (floors - 1), y = u * (tall - 0.35), wide = 0.78 * (1 - 0.42 * Math.sin(Math.PI * Math.min(1, u * 1.15))) * (u > 0.85 ? 0.8 : 1) * (0.85 + 0.3 * r()), n = 4 + Math.round(3 * r())
      x += (r() - 0.5) * 0.24 + lean / floors
      out.push([x, y, 0, wide * 0.62])
      for (let i = 0; i < n; i++) { const a = 2 * Math.PI * (i / n + 0.3 * r()), s = wide * (0.3 + 0.26 * r()); out.push([x + Math.cos(a) * (wide - s * 0.75), y + (r() - 0.4) * 0.34, Math.sin(a) * (wide - s) * 0.8, s]) }
    }
    for (let i = 0; i < 7; i++) { const s = 0.2 + 0.2 * r(); out.push([mix(-1, 1, (i + r()) / 7) * 0.95, s * 0.4, (r() - 0.5) * 0.5, s]) }
  } else {
    const n = { heap: 22, puff: 9, scrap: 8, bank: 26 }[kind]!, flat = kind === "scrap"
    for (let i = 0; i < n; i++) {
      const u = mix(-1, 1, (i + r()) / n), dome = kind === "bank" ? 0.35 + 0.65 * r() ** 1.5 : Math.sqrt(Math.max(0, 1 - u * u)) * (0.55 + 0.45 * r()), s = Math.min(0.42, tall * (0.24 + 0.2 * r())) * (flat ? 0.6 : 1) * (0.55 + 0.45 * Math.sqrt(Math.max(0.05, 1 - Math.abs(u))))
      for (let y = s * 0.45; y < Math.max(s * 0.6, tall * dome - s * 0.6); y += s * 0.95) out.push([u * (1 - s * 0.6) + (r() - 0.5) * 0.12, y, (r() - 0.5) * 0.5, s * (0.8 + 0.4 * r())])
    }
  }
  return lobed(out, r)
}
/** A cada bola le nacen otras más pequeñas por fuera, y a esas, otras: lóbulos dentro de lóbulos, sobre todo hacia arriba y hacia quien mira. */
function lobed(list: [number, number, number, number][], r: () => number): [number, number, number, number][] {
  const out = [...list]
  for (const [x, y, z, s] of list) if (s > 0.12) for (let i = 0; i < 6; i++) {
    const a = 2 * Math.PI * r(), up = mix(-0.35, 1, r()), flat = Math.sqrt(1 - up * up), k = s * (0.3 + 0.24 * r()), d = s * 0.92
    out.push([x + Math.cos(a) * flat * d, y + up * d, z + Math.sin(a) * flat * d - 0.15 * s, k])
  }
  return out
}
