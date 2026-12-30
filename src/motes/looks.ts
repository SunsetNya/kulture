// Cómo es cada cosa que vuela a miles: cuánto pesa en el aire, qué la mueve, cuánto vive y de qué es. Los números son los de verdad: una gota de lluvia cae a
// siete metros y medio por segundo, un copo a uno, y una brasa sube con el aire caliente.

import type { Motes } from "./motes.ts"

export type MoteLook = Pick<Motes, "kind" | "size" | "flat" | "drag" | "fall" | "swirl" | "eddy" | "sway" | "beat" | "spin" | "streak" | "fade" | "shade"> & {
  readonly does: string
  /** Cuánto cambian de tamaño: la menor, respecto a la mayor. */
  readonly least: number
  /** Cuántas menudas hay por cada grande: 1.6 si no se dice; 4, casi todo menudo. */
  readonly fine?: number
  /** De dónde: de un punto, de cualquier sitio de una caja, o de lo alto de ella. */
  readonly where: "spot" | "air" | "top"
  readonly count: number
  /** Cuántos segundos están saliendo; null si no paran. */
  readonly seconds: number | null
  readonly life: readonly [number, number]
  /** Al salir: a qué velocidad, hacia dónde y cuánto se abren (grados). */
  readonly speed: number
  readonly toward: readonly [number, number, number]
  readonly spread: number
  /** Cuánto botan, y cuántos segundos se quedan donde caen (0, se van al tocar; −1, para siempre). */
  readonly bounce: number
  readonly stay: number
  /** Cada cuántos segundos se mira si chocan. */
  readonly step: number
  /** Las que revientan al final en otras menudas (de 0 a 1), y las gotas que salta cada una al dar en el suelo. */
  readonly forks?: number
  readonly drops?: number
  /** Los tonos que brillan, de lo más vivo a lo apagado: [color, fuerza]. */
  readonly glow?: readonly (readonly [string, number])[]
  /** O de qué son, y sus colores. */
  readonly made?: { readonly name: string; readonly colors?: readonly string[]; readonly set: Readonly<Record<string, unknown>> }
}

const G = 9.81
const HOT = [["#ffe9c4", 90], ["#ffcb7d", 60], ["#ffa03c", 34], ["#ff6d1a", 16], ["#d63a0a", 6], ["#6e1604", 1.2]] as const
export const MOTES: { readonly [name: string]: MoteLook } = {
  sparks: {
    does: "chispas de un golpe, una radial o un cable: salen disparadas, botan, algunas revientan y se enfrían",
    kind: "mote", size: 0.0022, flat: false, least: 0.45, where: "spot", count: 140, seconds: 0.15, life: [0.3, 1.2], speed: 5, toward: [0, 0, 1], spread: 40,
    drag: 1.1, fall: G / 1.1, swirl: 0, eddy: 1, sway: 0, beat: 0, spin: 0, streak: 0.014, bounce: 0.38, stay: 0.25, step: 1 / 60, fade: [0, 0.35], shade: "cool", forks: 0.22, glow: HOT,
  },
  embers: {
    does: "brasas que suben de un fuego, dan vueltas y se apagan",
    kind: "scrap", size: 0.006, flat: true, least: 0.35, where: "spot", count: 70, seconds: null, life: [1.6, 4.5], speed: 0.9, toward: [0, 0, 1], spread: 30,
    drag: 2.4, fall: -0.85, swirl: 0.75, eddy: 0.9, sway: 0, beat: 0, spin: 1.1, streak: 0, bounce: 0, stay: 0, step: 1 / 20, fade: [0.03, 0.25], shade: "ember", glow: [["#ffc873", 42], ["#ff9a3a", 26], ["#ff6a1c", 14], ["#dd3f0c", 6], ["#8a1f07", 2], ["#2b120c", 0.1]],
  },
  dust: {
    does: "motas de polvo que flotan en la luz",
    kind: "mote", size: 0.009, flat: false, least: 0.22, fine: 1.9, where: "air", count: 1500, seconds: null, life: [6, 11], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 6, fall: 0.012, swirl: 0.055, eddy: 1.3, sway: 0, beat: 0, spin: 0, streak: 0, bounce: 0, stay: 0, step: 1, fade: [0.18, 0.18], shade: "cool", made: { name: "mota de polvo", set: { color: "#ded6c8", roughness: 1, specular: 0.1, translucency: 0.5 } },
  },
  ash: {
    does: "ceniza que cae despacio",
    kind: "scrap", size: 0.011, flat: true, least: 0.25, where: "air", count: 500, seconds: null, life: [6, 11], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 5, fall: 0.32, swirl: 0.16, eddy: 1.6, sway: 0.03, beat: 0.6, spin: 0.35, streak: 0, bounce: 0, stay: 3, step: 0.2, fade: [0.08, 0.12], shade: "cool", made: { name: "ceniza", colors: ["#8d8a86", "#5b5856", "#b5b1ab", "#3d3a39"], set: { color: "#8d8a86", roughness: 1, specular: 0.1, translucency: 0.15 } },
  },
  snow: {
    does: "nieve que cae y se posa un momento",
    kind: "flake", size: 0.013, flat: false, least: 0.3, fine: 2, where: "top", count: 4000, seconds: null, life: [4, 8], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 5, fall: 1.05, swirl: 0.3, eddy: 2.6, sway: 0.05, beat: 0.45, spin: 0.3, streak: 0, bounce: 0, stay: 1.2, step: 0.12, fade: [0.05, 0.08], shade: "cool", made: { name: "copo de nieve", set: { color: "#f4f7fb", roughness: 0.85, specular: 0.4, translucency: 0.45 } },
  },
  rain: {
    does: "lluvia, con las gotas que saltan donde da",
    kind: "mote", size: 0.0022, flat: false, least: 0.45, where: "top", count: 2200, seconds: null, life: [0.5, 3], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: G / 7.5, fall: 7.5, swirl: 0, eddy: 3, sway: 0, beat: 0, spin: 0, streak: 0.011, bounce: 0, stay: 0, step: 0.1, fade: [0, 0], shade: "cool", drops: 3, made: { name: "gota de lluvia", set: { color: "#ffffff", roughness: 0.02, transmission: 1, ior: 1.33 } },
  },
  leaves: {
    does: "hojas secas que caen balanceándose y se quedan en el suelo",
    kind: "leaf", size: 0.08, flat: true, least: 0.6, where: "top", count: 60, seconds: null, life: [5, 9], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 3.2, fall: 1.15, swirl: 0.25, eddy: 3, sway: 0.24, beat: 0.42, spin: 0.35, streak: 0, bounce: 0, stay: 4, step: 0.08, fade: [0.02, 0.04], shade: "cool", made: { name: "hoja seca", colors: ["#8a5a24", "#a8742c", "#6b3f1c", "#b8892f", "#7c3b1d", "#54371f"], set: { preset: "leaf", color: "#8a5a24", roughness: 0.7, specular: 0.35, translucency: 0.3 } },
  },
  petals: {
    does: "pétalos que caen dando vueltas",
    kind: "petal", size: 0.024, flat: true, least: 0.7, where: "top", count: 90, seconds: null, life: [5, 9], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 4, fall: 0.75, swirl: 0.3, eddy: 2.4, sway: 0.15, beat: 0.6, spin: 0.6, streak: 0, bounce: 0, stay: 4, step: 0.08, fade: [0.02, 0.04], shade: "cool", made: { name: "pétalo", colors: ["#f6c9d3", "#f1b3c3", "#fadfe4", "#eaa2b6"], set: { color: "#f6c9d3", roughness: 0.75, specular: 0.3, translucency: 0.45 } },
  },
  fireflies: {
    does: "luciérnagas que se encienden y se apagan",
    kind: "mote", size: 0.007, flat: false, least: 0.75, where: "air", count: 35, seconds: null, life: [7, 11], speed: 0, toward: [0, 0, 1], spread: 180,
    drag: 4, fall: 0, swirl: 0.38, eddy: 1.5, sway: 0.06, beat: 0.5, spin: 0, streak: 0, bounce: 0, stay: 0, step: 0.2, fade: [0.03, 0.03], shade: "blink", glow: [["#e6ff7a", 130], ["#d2f55a", 80], ["#b4dd3c", 40], ["#8fb52a", 14], ["#5a7320", 3], ["#1c1b12", 0]],
  },
  confetti: {
    does: "confeti que sale disparado y baja revoloteando",
    kind: "slip", size: 0.018, flat: true, least: 0.8, where: "spot", count: 500, seconds: 0.12, life: [6, 9], speed: 8, toward: [0, 0, 1], spread: 28,
    drag: 3, fall: 1.05, swirl: 0.35, eddy: 1.4, sway: 0.11, beat: 1.1, spin: 1.2, streak: 0, bounce: 0, stay: -1, step: 0.05, fade: [0, 0], shade: "cool", made: { name: "confeti", colors: ["#e23b4e", "#f6b93b", "#2f9e8f", "#3b6fd6", "#f2f2f2", "#e56fb0"], set: { color: "#e23b4e", roughness: 0.45, specular: 0.5, translucency: 0.15 } },
  },
  debris: {
    does: "piedrecillas y tierra que saltan de un golpe, botan y se quedan",
    kind: "chip", size: 0.045, flat: true, least: 0.07, fine: 3.4, where: "spot", count: 420, seconds: 0.06, life: [6, 9], speed: 4.2, toward: [0, 0, 1], spread: 48,
    drag: 0.35, fall: G / 0.35, swirl: 0, eddy: 1, sway: 0, beat: 0, spin: 2.4, streak: 0, bounce: 0.3, stay: -1, step: 1 / 60, fade: [0, 0], shade: "cool", made: { name: "piedrecilla", colors: ["#6f675d", "#544c43", "#857c70", "#3f3932"], set: { color: "#6f675d", roughness: 0.95, specular: 0.25 } },
  },
}
