// Biblioteca de materiales hechos. Cada uno es una receta normal (valores base + capas + piezas) que `material.create`
// expande: la IA puede leerla con `ask { what: "materials", id }` y cambiarle lo que quiera después.
// Los tamaños son los REALES, en metros (el anillo de un roble mide 4 mm, el hilo del lino 0.8 mm): un material se ve
// bien en cualquier objeto hecho a su tamaño. Para una maqueta o algo gigante, `material.create { scale }`.
// Las capas que matizan el color van en «multiply», así `color` tiñe el conjunto (ver fitColor).

import { compileTexture } from "./eval.ts"
import { hexToLinear, linearToHex } from "./color.ts"
import { type Layer, type MaterialExtra, type Pieces, SURF_SIZE } from "./types.ts"

export type Preset = {
  /** Qué es, en una línea (para la ayuda). */
  does: string
  /** Color medio que se ve. */
  color: string
  metallic: number
  roughness: number
  transmission?: number
  ior?: number
  emissive?: string
  emissiveStrength?: number
  layers?: Layer[]
  pieces?: Pieces
  /** Otros valores que salen del color pedido (la pelusilla de un terciopelo azul es azul claro). */
  tint?: (color: string) => Partial<Preset>
} & MaterialExtra

// ------------------------------------------------------------------ piezas de receta que se repiten

type N = { size: number; stretch?: number; octaves?: number; warp?: number; seed?: number; type?: "fbm" | "ridged" | "billow" }
/** Un matiz: el ruido oscurece el color entre los tonos dados (en multiplicar: blanco = sin cambio). */
const shade = (name: string, tones: string[], noise: N, amount = 1): Layer => ({ name, set: { color: tones }, blend: "multiply", mask: { noise }, amount })
/** Relieve de `height` metros con la forma de un ruido. */
const bumps = (name: string, height: number, noise: N, extra: Record<string, unknown> = {}): Layer => ({ name, set: { height, ...extra }, mask: { noise } })
/** Manchas que cubren una parte de la superficie. */
const spots = (name: string, set: Layer["set"], coverage: number, sharp: number, noise: N, amount = 1): Layer => ({ name, set, mask: { noise, coverage, sharp }, amount })

/** Madera: anillos de crecimiento, tono, fibra y poro. */
const wood = (ring: number, mid: string, dark: string, o: { rings?: number; fibre?: number; pore?: number; wobble?: number; rough?: number } = {}): Layer[] => [
  { name: "anillos", set: { color: ["#ffffff", mid, dark] }, blend: "multiply", mask: { rings: { size: ring, wobble: o.wobble ?? 0.7, profile: "wood" } }, amount: o.rings ?? 0.9 },
  shade("tono", ["#cbb9a8", "#ffffff"], { size: 0.07, stretch: 9, octaves: 2, seed: 3 }, 0.6),
  shade("fibra", ["#ab957d", "#ffffff"], { size: 0.0012, stretch: 55, octaves: 3, seed: 7 }, o.fibre ?? 0.6),
  { name: "poro", set: { color: "#6e5641", height: -0.00006 }, blend: "multiply", mask: { noise: { size: 0.0006, stretch: 22, octaves: 1, seed: 11 }, coverage: o.pore ?? 0.1, sharp: 0.5 }, amount: 0.8 },
  { name: "satinado", set: { roughness: o.rough ?? 0.66 }, mask: { noise: { size: 0.003, stretch: 40, octaves: 3, seed: 5 } }, amount: 0.8 },
]

/** Tela tejida: hilo con volumen, hebras más gruesas de vez en cuando y tono desigual. */
const cloth = (thread: number, mode: "plain" | "twill" | "basket" | "knit", dark: string, o: { height?: number; slub?: number } = {}): Layer[] => [
  { name: "tejido", set: { color: [dark, "#ffffff"], height: o.height ?? thread * 0.35 }, blend: "multiply", mask: { weave: { size: thread, mode } } },
  { name: "hebras", set: { color: ["#b9b1a6", "#ffffff"] }, blend: "multiply", mask: { weave: { size: thread * 2.2, mode: "slub" } }, amount: o.slub ?? 0.45 },
  shade("tono", ["#dcd7d0", "#ffffff"], { size: 0.12, octaves: 3, seed: 9 }, 0.3),
]

/** El uso de un metal liso: brillo desigual y rayas finas que solo se ven en el reflejo. */
const handled = (rough: number, amount = 0.8): Layer[] => [
  { name: "huellas", set: { roughness: rough }, mask: { noise: { size: 0.05, octaves: 5, warp: 0.4 } }, amount },
  { name: "rayas", set: { roughness: rough * 1.25 }, mask: { noise: { size: 0.0009, stretch: 70, octaves: 2, seed: 4 }, coverage: 0.25, sharp: 0.4 }, amount: 0.5 },
]

/** Aclara un color (0..1) para la pelusilla de una tela. */
const paler = (color: string, k: number): string => {
  const c: [number, number, number] = [0, 0, 0]
  hexToLinear(color, c)
  return linearToHex(c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k)
}

// ------------------------------------------------------------------ la biblioteca

/** Por familias, para que la ayuda se lea de un vistazo. */
export const PRESET_GROUPS: Record<string, Record<string, Preset>> = {
  metal: {
    steel: { does: "acero limpio, satinado", color: "#b4b8bc", metallic: 1, roughness: 0.28, layers: handled(0.42) },
    "worn-steel": {
      does: "acero usado: arañazos, cantos pulidos y suciedad en los huecos",
      color: "#969ba0", metallic: 1, roughness: 0.4,
      layers: [
        spots("manchas", { color: "#84888c", roughness: 0.56 }, 0.5, 0, { size: 0.05, octaves: 5, warp: 0.5 }, 0.55),
        spots("arañazos", { roughness: 0.2, color: "#c0c4c8", height: -0.00003 }, 0.05, 0.6, { size: 0.02, stretch: 5, octaves: 1, warp: 0.5, type: "ridged" }, 0.7),
        { name: "cantos", set: { color: "#cfd3d7", roughness: 0.16 }, mask: { edges: {}, breakup: 0.7 } },
        { name: "suciedad", set: { color: "#2a2622", metallic: 0, roughness: 0.92 }, mask: { cavity: {}, breakup: 0.5 }, amount: 0.85 },
      ],
    },
    "brushed-aluminum": {
      does: "aluminio cepillado a lo largo de la pieza (el reflejo se alarga)", color: "#d2d5d8", metallic: 1, roughness: 0.34, anisotropy: 0.75,
      layers: [{ name: "cepillado", set: { color: ["#c4c6c8", "#ffffff"] }, blend: "multiply", mask: { noise: { size: 0.0005, stretch: 120, octaves: 2 } }, amount: 0.8 }, { name: "brillo", set: { roughness: 0.42 }, mask: { noise: { size: 0.0015, stretch: 90, octaves: 3, seed: 3 } } }],
    },
    chrome: { does: "cromo: espejo", color: "#e9ebec", metallic: 1, roughness: 0.03 },
    silver: { does: "plata pulida con huellas", color: "#f4f1ea", metallic: 1, roughness: 0.12, layers: handled(0.22, 0.7) },
    iron: {
      does: "hierro fundido, oscuro y granulado", color: "#5d6064", metallic: 1, roughness: 0.55,
      layers: [bumps("grano", 0.00025, { size: 0.0022, octaves: 3 }, { roughness: 0.72 }), shade("tono", ["#a5a5a5", "#ffffff"], { size: 0.04, octaves: 4 }, 0.8)],
    },
    "rusty-iron": {
      does: "hierro oxidado: costra en los huecos y a manchas",
      color: "#6a6d70", metallic: 1, roughness: 0.5,
      layers: [
        // Un velo pardo primero; encima, óxido de borde comido con su matiz desigual, y costra oscura donde es más viejo
        { name: "velo", set: { color: "#6b5242", metallic: 0.35, roughness: 0.72 }, mask: { noise: { size: 0.07, octaves: 6, warp: 0.6 }, coverage: 0.72 }, amount: 0.8 },
        { name: "oxido", set: { color: "#94532d", metallic: 0, roughness: 0.95, height: 0.0002 }, mask: { or: [{ cavity: {}, breakup: 0.9 }, { noise: { size: 0.07, octaves: 6, warp: 0.6 }, coverage: 0.55, sharp: 0.3 }] } },
        shade("tono", ["#6d4c40", "#ffffff"], { size: 0.012, octaves: 5, seed: 8 }, 0.9),
        { name: "costra", set: { color: "#3a1d10", metallic: 0, roughness: 1, height: 0.0004 }, mask: { and: [{ noise: { size: 0.07, octaves: 6, warp: 0.6 }, coverage: 0.42, sharp: 0.2 }, { noise: { size: 0.009, octaves: 5, seed: 15 }, coverage: 0.4, sharp: 0.3 }] }, amount: 0.85 },
      ],
    },
    gold: { does: "oro pulido con huellas", color: "#f7cd72", metallic: 1, roughness: 0.14, layers: handled(0.26, 0.7) },
    copper: { does: "cobre pulido, algo manoseado", color: "#e8a07c", metallic: 1, roughness: 0.18, layers: [...handled(0.3), shade("oxido", ["#c98f74", "#ffffff"], { size: 0.06, octaves: 5, warp: 0.8, seed: 6 }, 0.35)] },
    "burnt-steel": {
      does: "acero calentado: del pajizo al azul por zonas (un escape, una sartén, una soldadura)", color: "#cfccc6", metallic: 1, roughness: 0.22, film: 34, filmIor: 2.4,
      layers: [{ name: "calor", set: { film: 110 }, mask: { noise: { size: 0.35, octaves: 3, warp: 0.8 } } }],
    },
    brass: { does: "latón", color: "#dfc06c", metallic: 1, roughness: 0.2, layers: [...handled(0.33), shade("tono", ["#d6bf8d", "#ffffff"], { size: 0.05, octaves: 4, seed: 6 }, 0.35)] },
    bronze: {
      does: "bronce envejecido, con pátina en los huecos", color: "#b88a5a", metallic: 1, roughness: 0.34,
      layers: [...handled(0.45), { name: "patina", set: { color: "#3f6f5f", metallic: 0, roughness: 0.85 }, mask: { cavity: {}, breakup: 0.9 }, amount: 0.8 }, { name: "cantos", set: { color: "#e3b983", roughness: 0.2 }, mask: { edges: {}, breakup: 0.6 } }],
    },
  },
  pintura: {
    "painted-metal": { does: "metal pintado; con `wear` se desconcha en los cantos", color: "#2c5aa0", metallic: 0, roughness: 0.34, layers: [bumps("piel-de-naranja", 0.00006, { size: 0.0035, octaves: 2 }, { roughness: 0.44 }), shade("tono", ["#dddddd", "#ffffff"], { size: 0.2, octaves: 4 }, 0.6)] },
    "car-paint": { does: "pintura de coche: metalizada con barniz", color: "#a3121c", metallic: 0.55, roughness: 0.4, coat: 1, coatRoughness: 0.02, layers: [{ name: "metalizado", set: { color: ["#8f8f8f", "#ffffff"] }, blend: "multiply", mask: { cells: { size: 0.0007, mode: "random" } }, amount: 0.7 }] },
    plaster: {
      does: "pared pintada de blanco roto: rastro de rodillo y tono apenas desigual", color: "#e4dfd5", metallic: 0, roughness: 0.92, specular: 0.5, diffuseRoughness: 0.6,
      layers: [bumps("rodillo", 0.00035, { size: 0.0045, octaves: 3 }), bumps("aguas", 0.0012, { size: 0.35, octaves: 2, seed: 4 }), shade("tono", ["#efece7", "#ffffff"], { size: 0.8, octaves: 3 })],
    },
    "oil-slick": {
      // Aceite sobre agua: con el índice de un suelo (1.5), casi igual al suyo, no saldrían colores
      does: "charco con aceite o gasolina: negro mojado con aguas de colores", color: "#0c0d0f", metallic: 0, roughness: 0.06, ior: 1.333, film: 220, filmIor: 1.47,
      layers: [{ name: "aguas", set: { film: 760 }, mask: { noise: { size: 0.3, octaves: 4, warp: 1.8 } } }],
    },
    stucco: { does: "revoco rugoso de fachada", color: "#d8cbb2", metallic: 0, roughness: 0.96, specular: 0.4, diffuseRoughness: 0.8, layers: [bumps("grano", 0.0025, { size: 0.012, octaves: 5, type: "billow" }), shade("tono", ["#dcd4c8", "#ffffff"], { size: 0.5, octaves: 5 })] },
    plastic: { does: "plástico liso", color: "#d8d8d8", metallic: 0, roughness: 0.32, layers: [{ name: "roce", set: { roughness: 0.42 }, mask: { noise: { size: 0.04, octaves: 4 } }, amount: 0.7 }, bumps("piel", 0.00001, { size: 0.0012, octaves: 2 })] },
    rubber: { does: "goma negra mate", color: "#232325", metallic: 0, roughness: 0.8, specular: 0.7, layers: [bumps("grano", 0.00006, { size: 0.0011, octaves: 2 }, { roughness: 0.92 }), shade("polvo", ["#c9c6c2", "#ffffff"], { size: 0.06, octaves: 4 }, 0.5)] },
  },
  madera: {
    wood: { does: "roble al natural; cada tabla o pata con su veta", color: "#b18c60", metallic: 0, roughness: 0.52, specular: 0.7, layers: wood(0.0045, "#d0b08e", "#a07a55"), pieces: { by: "parts", vary: 0.1 } },
    pine: { does: "pino: anillos anchos y anaranjados", color: "#d6ac74", metallic: 0, roughness: 0.55, specular: 0.7, layers: wood(0.0085, "#e6b685", "#b87238", { fibre: 0.35, pore: 0.04, wobble: 0.8 }), pieces: { by: "parts", vary: 0.08 } },
    walnut: { does: "nogal, oscuro", color: "#6d4a33", metallic: 0, roughness: 0.46, specular: 0.8, layers: wood(0.0055, "#b8947a", "#6e4b36", { wobble: 1 }), pieces: { by: "parts", vary: 0.12 } },
    mahogany: { does: "caoba barnizada, rojiza y brillante", color: "#7d3d26", metallic: 0, roughness: 0.45, coat: 1, coatRoughness: 0.06, layers: wood(0.006, "#c9947c", "#8a5644", { rings: 0.6, wobble: 0.9 }), pieces: { by: "parts", vary: 0.08 } },
    "old-wood": {
      does: "madera vieja y gris, abierta por el sol", color: "#7f766a", metallic: 0, roughness: 0.9, specular: 0.4, diffuseRoughness: 0.5,
      layers: [
        ...wood(0.004, "#cfc6bc", "#8f857b", { fibre: 0.9, rough: 0.97 }),
        { name: "grietas", set: { color: "#3b342d", height: -0.0012 }, blend: "multiply", mask: { noise: { size: 0.007, stretch: 40, octaves: 2, type: "ridged", seed: 13 }, coverage: 0.07, sharp: 0.5 } },
        bumps("surcos", 0.0004, { size: 0.0022, stretch: 45, octaves: 2, seed: 17 }),
      ],
      pieces: { by: "parts", vary: 0.18 },
    },
    parquet: { does: "tarima de roble barnizada, a tablas de 1.2 × 0.12 m", color: "#a97f52", metallic: 0, roughness: 0.42, coat: 0.6, coatRoughness: 0.16, layers: wood(0.0045, "#d0b08e", "#a07a55"), pieces: { by: "tiles", size: [1.2, 0.12], gap: 0.0012, vary: 0.2, tilt: 0.003 } },
    bark: {
      does: "corteza de árbol", color: "#5f4c3b", metallic: 0, roughness: 1, specular: 0.3, diffuseRoughness: 0.8,
      layers: [{ name: "surcos", set: { color: ["#ffffff", "#cdbfae", "#54463a"], height: -0.011 }, blend: "multiply", mask: { noise: { size: 0.03, stretch: 3.5, octaves: 4, type: "ridged", warp: 0.45 } } }, bumps("costra", 0.002, { size: 0.008, octaves: 3 }), shade("tono", ["#a9a294", "#ffffff"], { size: 0.09, octaves: 3 }, 0.7)],
    },
  },
  piedra: {
    concrete: {
      does: "hormigón: manchas, poros y arena", color: "#9f9c96", metallic: 0, roughness: 0.9, specular: 0.5, diffuseRoughness: 0.4,
      layers: [
        shade("humedad", ["#d2cfc9", "#ffffff"], { size: 1.6, octaves: 6, warp: 0.35 }),
        shade("manchas", ["#dedbd6", "#ffffff"], { size: 0.16, octaves: 5, warp: 0.3, seed: 6 }),
        shade("arena", ["#cfccc6", "#ffffff"], { size: 0.0025, octaves: 2 }, 0.8),
        bumps("aguas", 0.0006, { size: 0.05, octaves: 5 }),
        { name: "poros", set: { color: "#6d6a64", height: -0.0012 }, mask: { and: [{ cells: { mode: "fill", size: 0.012 }, coverage: 0.05, sharp: 0.6 }, { noise: { size: 0.05, seed: 5 }, coverage: 0.4, sharp: 0.4 }] }, amount: 0.8 },
      ],
    },
    stone: {
      does: "piedra natural: relieve y manchas", color: "#8f8a80", metallic: 0, roughness: 0.88, specular: 0.5, diffuseRoughness: 0.4,
      layers: [bumps("relieve", 0.006, { size: 0.06, octaves: 7 }), shade("manchas", ["#a39c90", "#ffffff"], { size: 0.12, octaves: 5, warp: 0.8 }), shade("grano", ["#c4beb4", "#ffffff"], { size: 0.0022, octaves: 2 }), { name: "grietas", set: { color: "#3a352e", height: -0.0015 }, blend: "multiply", mask: { noise: { size: 0.13, octaves: 3, type: "ridged", warp: 0.6, seed: 3 }, coverage: 0.03, sharp: 0.5 } }],
    },
    marble: {
      does: "mármol blanco pulido con vetas grises", color: "#ebe8e3", metallic: 0, roughness: 0.12,
      layers: [
        shade("nubes", ["#d9d8d8", "#ffffff"], { size: 0.25, octaves: 5, warp: 0.9 }, 0.9),
        { name: "vetas", set: { color: "#7d7d82" }, mask: { noise: { size: 0.32, octaves: 5, warp: 1.1, type: "ridged", seed: 2 }, coverage: 0.1, sharp: 0 }, amount: 0.75 },
        { name: "vetas-finas", set: { color: "#96969b" }, mask: { noise: { size: 0.12, octaves: 4, warp: 1.3, type: "ridged", seed: 9 }, coverage: 0.05, sharp: 0.2 }, amount: 0.6 },
      ],
    },
    granite: {
      does: "granito pulido, moteado", color: "#8c8782", metallic: 0, roughness: 0.14,
      layers: [
        { name: "granos", set: { color: ["#3b3a3a", "#b4a69b", "#d9d2ca", "#ffffff"] }, blend: "multiply", mask: { cells: { size: 0.005, mode: "random" } } },
        spots("mica", { color: "#1d1c1c", roughness: 0.3 }, 0.12, 0.8, { size: 0.006, octaves: 2, seed: 4 }),
      ],
    },
    slate: { does: "pizarra oscura, hojosa", color: "#4a4e52", metallic: 0, roughness: 0.72, layers: [bumps("hojas", 0.0025, { size: 0.09, octaves: 6, type: "ridged", warp: 0.4 }), shade("tono", ["#a8aaa9", "#ffffff"], { size: 0.15, octaves: 5 })] },
    brick: {
      does: "pared de ladrillo visto con junta de mortero", color: "#9a5540", metallic: 0, roughness: 0.93, specular: 0.4, diffuseRoughness: 0.6,
      layers: [shade("manchas", ["#8f8178", "#ffffff"], { size: 0.05, octaves: 5 }, 0.6), bumps("relieve", 0.0016, { size: 0.012, octaves: 5 }), shade("grano", ["#c0b4aa", "#ffffff"], { size: 0.002, octaves: 2 })],
      pieces: { by: "tiles", size: [0.25, 0.065], offset: 0.5, gap: 0.011, gapColor: "#aaa297", vary: 0.28, tilt: 0.02 },
    },
    tiles: { does: "baldosa cerámica esmaltada de 20 cm con junta clara", color: "#e9e6de", metallic: 0, roughness: 0.12, layers: [shade("tono", ["#efece6", "#ffffff"], { size: 0.12, octaves: 3 }), bumps("aguas", 0.00025, { size: 0.05, octaves: 2 })], pieces: { by: "tiles", size: [0.2, 0.2], offset: 0, gap: 0.003, gapColor: "#c9c4ba", vary: 0.04, tilt: 0.004 } },
    terracotta: { does: "barro cocido (macetas, tejas)", color: "#b3694a", metallic: 0, roughness: 0.92, specular: 0.4, diffuseRoughness: 0.7, layers: [shade("cochura", ["#dcc3b4", "#ffffff"], { size: 0.14, octaves: 5, warp: 0.4 }, 0.8), shade("arena", ["#d8c4b8", "#ffffff"], { size: 0.0016, octaves: 2, seed: 8 }, 0.7), bumps("grano", 0.0002, { size: 0.0018, octaves: 3 }), spots("sales", { color: "#dcc8b8" }, 0.12, 0, { size: 0.08, octaves: 6, seed: 4 }, 0.1)] },
  },
  suelo: {
    asphalt: { does: "asfalto", color: "#48484a", metallic: 0, roughness: 0.94, diffuseRoughness: 0.5, layers: [{ name: "arido", set: { color: ["#8a8a8a", "#cbc9c5", "#ffffff"], height: 0.002 }, blend: "multiply", mask: { cells: { size: 0.008, mode: "fill" } } }, shade("manchas", ["#bdbdbd", "#ffffff"], { size: 0.5, octaves: 5 })] },
    sand: { does: "arena seca", color: "#cdb288", metallic: 0, roughness: 1, specular: 0.4, diffuseRoughness: 1, layers: [shade("granos", ["#a08c70", "#ffffff"], { size: 0.0012, octaves: 1 }), bumps("ondas", 0.012, { size: 0.12, octaves: 3 }), bumps("grano", 0.0006, { size: 0.0015, octaves: 1 })] },
    soil: { does: "tierra húmeda", color: "#4e3a29", metallic: 0, roughness: 0.95, diffuseRoughness: 0.8, layers: [bumps("terrones", 0.015, { size: 0.03, octaves: 6, type: "billow" }), shade("tono", ["#8d8074", "#ffffff"], { size: 0.04, octaves: 5 })] },
    snow: { does: "nieve recién caída", color: "#eef2f7", metallic: 0, roughness: 0.75, diffuseRoughness: 0.8, layers: [bumps("ondas", 0.02, { size: 0.3, octaves: 3 }), bumps("grano", 0.0008, { size: 0.003, octaves: 2 }), shade("sombra", ["#e3eaf5", "#ffffff"], { size: 0.2, octaves: 3 })] },
  },
  vidrio: {
    diamond: { does: "diamante: refracta mucho y separa los colores. Con caras planas y una luz pequeña salen los destellos", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 2.417, dispersion: 0.36 },
    crystal: { does: "cristal tallado (de plomo): prismas, lágrimas de lámpara", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 1.6, dispersion: 0.7 },
    "soap-bubble": {
      does: "pompa de jabón, con sus aguas: para una esfera cerrada", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 1, film: 260, filmIor: 1.33,
      layers: [{ name: "escurre", set: { film: 620 }, mask: { gradient: { axis: "z", from: "100%", to: "0%" } } }, { name: "aguas", set: { film: 480 }, mask: { noise: { size: 0.4, octaves: 4, warp: 1.6 } }, amount: 0.55 }],
    },
    glass: { does: "vidrio transparente (con grosor real: hazlo hueco)", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 1.5 },
    "frosted-glass": { does: "vidrio esmerilado", color: "#ffffff", metallic: 0, roughness: 0.4, transmission: 1, ior: 1.5 },
    "bottle-glass": { does: "vidrio verde de botella: más oscuro cuanto más grueso", color: "#ffffff", metallic: 0, roughness: 0.02, transmission: 1, ior: 1.52, attenuationColor: "#4f8a4a", attenuationDistance: 0.012, tint: (c) => ({ color: "#ffffff", attenuationColor: c }) },
    water: { does: "agua", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 1.333, attenuationColor: "#bfe3ea", attenuationDistance: 1.5, tint: (c) => ({ color: "#ffffff", attenuationColor: c }) },
    wine: { does: "vino tinto", color: "#ffffff", metallic: 0, roughness: 0, transmission: 1, ior: 1.344, attenuationColor: "#8c0f24", attenuationDistance: 0.012, tint: (c) => ({ color: "#ffffff", attenuationColor: c }) },
    honey: { does: "miel o ámbar", color: "#ffffff", metallic: 0, roughness: 0.02, transmission: 1, ior: 1.49, attenuationColor: "#e59a2a", attenuationDistance: 0.05, tint: (c) => ({ color: "#ffffff", attenuationColor: c }) },
    ice: { does: "hielo", color: "#ffffff", metallic: 0, roughness: 0.06, transmission: 1, ior: 1.31, attenuationColor: "#d5ecf4", attenuationDistance: 0.25, layers: [bumps("aguas", 0.0008, { size: 0.03, octaves: 3 })] },
    ceramic: { does: "loza esmaltada, brillante", color: "#f1ede5", metallic: 0, roughness: 0.09, layers: [bumps("aguas", 0.00012, { size: 0.03, octaves: 2 }), shade("tono", ["#f3efe8", "#ffffff"], { size: 0.06, octaves: 3 }, 0.8)] },
  },
  tela: {
    linen: { does: "lino: hilo desigual, mate", color: "#cbbca2", metallic: 0, roughness: 0.95, specular: 0.35, sheen: 0.25, sheenRoughness: 0.6, diffuseRoughness: 0.6, layers: cloth(0.0009, "plain", "#a3988a", { slub: 0.5 }) },
    cotton: { does: "algodón fino, liso (sábanas, camisas)", color: "#e6e3dc", metallic: 0, roughness: 0.92, specular: 0.35, sheen: 0.2, sheenRoughness: 0.5, diffuseRoughness: 0.5, layers: cloth(0.0004, "plain", "#c0bbb2") },
    curtain: { does: "visillo o cortina clara que deja pasar la luz (para láminas sin grosor)", color: "#e9e1d2", metallic: 0, roughness: 0.95, specular: 0.25, translucency: 0.5, layers: cloth(0.0011, "plain", "#c4b8a6", { slub: 0.5 }) },
    canvas: { does: "lona gruesa", color: "#b9aa8b", metallic: 0, roughness: 0.95, specular: 0.35, diffuseRoughness: 0.6, layers: cloth(0.0016, "basket", "#7d705c") },
    denim: { does: "tela vaquera: trama en diagonal con hilo blanco", color: "#33486a", metallic: 0, roughness: 0.93, specular: 0.35, sheen: 0.2, diffuseRoughness: 0.5, layers: [{ name: "hilo-blanco", set: { color: "#c3cbd6" }, mask: { weave: { size: 0.0008, mode: "twill" }, levels: [0.62, 0.3] }, amount: 0.6 }, ...cloth(0.0008, "twill", "#8d8d92"), { name: "gastado", set: { color: "#a7b4c8" }, mask: { edges: { width: 0.008 }, breakup: 0.35 }, amount: 0.3 }] },
    wool: { does: "punto de lana gruesa", color: "#a8493f", metallic: 0, roughness: 1, specular: 0.2, sheen: 0.35, sheenRoughness: 0.55, diffuseRoughness: 0.9, layers: [...cloth(0.007, "knit", "#6b625d", { height: 0.0022 }), bumps("pelo", 0.0004, { size: 0.0009, octaves: 2 })], tint: (c) => ({ sheenColor: paler(c, 0.45) }) },
    velvet: { does: "terciopelo: oscuro de frente y claro de canto", color: "#5b1230", metallic: 0, roughness: 1, specular: 0.15, sheen: 1, sheenRoughness: 0.32, sheenColor: "#c98aa0", diffuseRoughness: 0.4, layers: [shade("aguas", ["#8a8a8a", "#ffffff"], { size: 0.12, octaves: 3, warp: 0.6 }, 0.35), bumps("pelo", 0.0002, { size: 0.0008, octaves: 1 })], tint: (c) => ({ sheenColor: paler(c, 0.4) }) },
    silk: { does: "seda o satén: brillo alargado y suave", color: "#c8b7a0", metallic: 0, roughness: 0.36, sheen: 0.5, sheenRoughness: 0.3, anisotropy: 0.6, layers: [shade("hilo", ["#d8d3cb", "#ffffff"], { size: 0.0004, stretch: 60, octaves: 1 }, 0.6)], tint: (c) => ({ sheenColor: paler(c, 0.6) }) },
    carpet: { does: "alfombra de pelo corto", color: "#8a7a68", metallic: 0, roughness: 1, specular: 0.1, sheen: 0.5, sheenRoughness: 0.6, diffuseRoughness: 1, layers: [{ name: "pelo", set: { color: ["#4b443d", "#cfc8c0", "#ffffff"], height: 0.004 }, blend: "multiply", mask: { cells: { size: 0.0035, mode: "fill" } } }, shade("tono", ["#bdb4aa", "#ffffff"], { size: 0.012, octaves: 3 }, 0.6), shade("pisadas", ["#d3cdc6", "#ffffff"], { size: 0.25, octaves: 3 })], tint: (c) => ({ sheenColor: paler(c, 0.4) }) },
    leather: {
      does: "cuero: poro y arrugas", color: "#6b4329", metallic: 0, roughness: 0.48, specular: 0.8,
      layers: [
        { name: "poro", set: { height: -0.00022, color: "#8a7566" }, blend: "multiply", mask: { cells: { mode: "border", border: 0.14, size: 0.0022 } } },
        { name: "mate", set: { roughness: 0.68 }, mask: { cells: { mode: "border", border: 0.14, size: 0.0022 } } },
        bumps("arrugas", -0.0004, { size: 0.03, octaves: 3, type: "ridged", warp: 0.6 }),
        shade("tono", ["#a8968a", "#ffffff"], { size: 0.08, octaves: 4, warp: 0.4 }, 0.45),
        { name: "roce", set: { roughness: 0.36 }, mask: { edges: {}, breakup: 0.4 }, amount: 0.7 },
      ],
    },
  },
  organico: {
    skin: {
      does: "piel humana: poco viva, con zonas que tiran a rosa y a amarillo, líneas finas y poros; la luz entra y se tiñe de rojo. Lo de cada parte (yemas y nudillos rojos, venas, arrugas) va en capas con `spot`: help { topic: 'hands' }",
      color: "#d6b09c", metallic: 0, roughness: 0.46, ior: 1.4, subsurface: 0.85, subsurfaceRadius: [0.003, 0.0012, 0.0007],
      layers: [
        shade("zonas", ["#f4d2c8", "#ffffff", "#f4ebd4"], { size: 0.03, octaves: 3, seed: 3 }, 0.42),
        shade("moteado", ["#f0cabf", "#fdf6ee", "#ffffff"], { size: 0.0065, octaves: 3, seed: 6, warp: 0.6 }, 0.32),
        shade("grano", ["#e3b9a4", "#ffffff"], { size: 0.0013, octaves: 2, seed: 16 }, 0.22),
        bumps("ondas", 0.00026, { size: 0.0062, octaves: 3, seed: 51 }),
        { name: "red", set: { height: -0.00012 }, mask: { and: [{ cells: { mode: "border", border: 0.3, size: 0.00105, seed: 2 } }, { noise: { size: 0.006, octaves: 2, seed: 40 }, levels: [0.05, 0.75] }] } },
        { name: "red fina", set: { height: -0.00005 }, mask: { cells: { mode: "border", border: 0.32, size: 0.00055, seed: 8 } } },
        { name: "poros", set: { height: -0.00009, roughness: 0.6 }, mask: { and: [{ cells: { size: 0.0016, seed: 9 }, levels: [0.8, 0.96] }, { noise: { size: 0.009, seed: 41 }, levels: [0.2, 0.7] }] }, amount: 0.9 },
        spots("brillo", { roughness: 0.36 }, 0.35, 0.2, { size: 0.014, octaves: 3, seed: 15 }, 0.6),
      ],
    },
    nail: {
      does: "uña (la lámina que hace mesh.nail): rosa por el lecho, media luna clara en la raíz, borde blanco y estrías finas a lo largo de su eje x",
      color: "#e0b1a0", metallic: 0, roughness: 0.42, ior: 1.5, coat: 0.45, coatRoughness: 0.07,
      layers: [
        shade("lecho", ["#f1bdb0", "#ffffff"], { size: 0.004, octaves: 2, seed: 5 }, 0.4),
        { name: "media luna", set: { color: "#efd8cc" }, mask: { gradient: { axis: "x", from: "31%", to: "20%" } }, amount: 0.6 },
        { name: "raya", set: { color: "#e3a497" }, blend: "multiply", mask: { and: [{ gradient: { axis: "x", from: "80%", to: "87%" } }, { gradient: { axis: "x", from: "92%", to: "89%" } }] }, amount: 0.3 },
        { name: "borde", set: { color: "#ead8c6" }, mask: { gradient: { axis: "x", from: "90%", to: "96.5%" }, breakup: 0.3, breakupSize: 0.0045 }, amount: 0.42 },
        { name: "estrias", set: { height: -0.000022, roughness: 0.33 }, mask: { noise: { size: 0.0007, octaves: 2, stretch: 24, along: "x", seed: 3 } } },
        spots("mate", { roughness: 0.38 }, 0.4, 0.2, { size: 0.003, octaves: 3, seed: 7 }, 0.6),
      ],
    },
    scales: {
      does: "escamas (criaturas): celdas con borde oscuro y relieve; el tamaño sigue al del objeto",
      color: "#4f7a4a", metallic: 0, roughness: 0.42,
      layers: [
        { name: "escamas", set: { height: 0.0009, roughness: 0.32 }, mask: { cells: { mode: "fill" } } },
        { name: "tono", set: { color: ["#a2a59a", "#ffffff"] }, blend: "multiply", mask: { cells: { mode: "random" } }, amount: 0.7 },
        { name: "juntas", set: { color: "#54604d" }, blend: "multiply", mask: { cells: { mode: "border", border: 0.1 } } },
      ],
    },
    bone: { does: "hueso: marfil con suciedad en los huecos", color: "#e2dac7", metallic: 0, roughness: 0.5, layers: [shade("tono", ["#d6c8ad", "#ffffff"], { size: 0.04, octaves: 4 }, 0.45), { name: "suciedad", set: { color: "#8a7a5c", roughness: 0.8 }, mask: { cavity: {}, breakup: 0.6 }, amount: 0.75 }, { name: "poros", set: { color: "#b8a98b", height: -0.0001 }, mask: { noise: { size: 0.0016, octaves: 2 }, coverage: 0.18, sharp: 0.5 }, amount: 0.6 }] },
    wax: { does: "cera o vela: brilla por dentro", color: "#ead9b2", metallic: 0, roughness: 0.42, subsurface: 1, subsurfaceRadius: [0.012, 0.008, 0.005], layers: [bumps("aguas", 0.0003, { size: 0.02, octaves: 2 })] },
    jade: { does: "jade pulido, translúcido", color: "#5e9f78", metallic: 0, roughness: 0.12, subsurface: 0.9, subsurfaceRadius: 0.007, layers: [shade("nubes", ["#8fb79b", "#ffffff"], { size: 0.05, octaves: 5, warp: 1.2 }, 0.75)] },
    milk: { does: "leche o líquido blanco opaco", color: "#f7f3ea", metallic: 0, roughness: 0.03, ior: 1.35, subsurface: 1, subsurfaceRadius: [0.004, 0.003, 0.002] },
    leaf: {
      does: "hoja de planta que deja pasar la luz (para láminas sin grosor)", color: "#4f7d2f", metallic: 0, roughness: 0.42, specular: 0.8, translucency: 0.4,
      layers: [shade("tono", ["#b4c08a", "#ffffff"], { size: 0.05, octaves: 3 }, 0.5), { name: "nervios", set: { color: "#8fae5a", height: -0.0003 }, mask: { cells: { mode: "border", border: 0.1, size: 0.006 } }, amount: 0.45 }, shade("grano", ["#cfdcc0", "#ffffff"], { size: 0.0012, octaves: 2 }, 0.6)],
    },
    paper: { does: "papel (para láminas sin grosor)", color: "#f1ede2", metallic: 0, roughness: 0.95, specular: 0.4, translucency: 0.25, layers: [shade("fibra", ["#ebe6da", "#ffffff"], { size: 0.0012, octaves: 3 }), bumps("aguas", 0.0008, { size: 0.06, octaves: 2 })] },
    cardboard: { does: "cartón", color: "#b28a5f", metallic: 0, roughness: 0.95, specular: 0.4, diffuseRoughness: 0.6, layers: [shade("fibra", ["#c9b8a3", "#ffffff"], { size: 0.0016, stretch: 5, octaves: 3 }), { name: "canal", set: { height: 0.0002, color: ["#ece4da", "#ffffff"] }, blend: "multiply", mask: { stripes: { size: 0.007, axis: "x", soft: 1 } } }] },
  },
  luz: {
    lamp: { does: "pantalla o bombilla encendida, luz cálida", color: "#fff1dc", metallic: 0, roughness: 0.6, emissive: "#ffc98a", emissiveStrength: 6, tint: (c) => ({ color: paler(c, 0.7), emissive: c }) },
    neon: { does: "tubo de neón", color: "#ffffff", metallic: 0, roughness: 0.3, emissive: "#ff3d6e", emissiveStrength: 14, tint: (c) => ({ color: paler(c, 0.6), emissive: c }) },
  },
}
export const PRESETS: Record<string, Preset> = Object.assign({}, ...Object.values(PRESET_GROUPS))

/** Nombres alternativos que una IA probará. */
export const PRESET_ALIASES: Record<string, string> = {
  metal: "steel", "stainless-steel": "steel", aluminum: "brushed-aluminum", aluminium: "brushed-aluminum", "brushed-metal": "brushed-aluminum", "brushed-steel": "brushed-aluminum", mirror: "chrome",
  "cast-iron": "iron", rust: "rusty-iron", rusty: "rusty-iron", paint: "painted-metal", painted: "painted-metal", carpaint: "car-paint", "metallic-paint": "car-paint",
  wall: "plaster", drywall: "plaster", "wall-paint": "plaster", oak: "wood", cherry: "mahogany", "varnished-wood": "mahogany", "weathered-wood": "old-wood", "wood-floor": "parquet", planks: "parquet", "hardwood-floor": "parquet",
  cement: "concrete", rock: "stone", bricks: "brick", tile: "tiles", clay: "terracotta", porcelain: "ceramic", dirt: "soil", mud: "soil", ground: "soil", road: "asphalt",
  fabric: "linen", cloth: "linen", tablecloth: "linen", bedding: "cotton", napkin: "linen", jeans: "denim", satin: "silk", rug: "carpet", knit: "wool", sweater: "wool",
  "human-skin": "skin", flesh: "skin", fingernail: "nail", toenail: "nail", claw: "nail", horn: "nail", candle: "wax", reptile: "scales", "dragon-scales": "scales", foliage: "leaf", leaves: "leaf", amber: "honey", bottle: "bottle-glass", "red-wine": "wine", bulb: "lamp", light: "lamp", lampshade: "lamp",
}

export function findPreset(name: string): { id: string; preset: Preset } | null {
  const key = name.trim().toLowerCase().replace(/[ _]+/g, "-")
  const id = PRESETS[key] ? key : PRESET_ALIASES[key]
  return id && PRESETS[id] ? { id, preset: PRESETS[id] } : null
}

/** Para la ayuda: una línea por material hecho, por familias. */
export function presetList(): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(PRESET_GROUPS).map(([group, list]) => [group, Object.fromEntries(Object.entries(list).map(([k, p]) => [k, p.does]))]))
}

// ------------------------------------------------------------------ ajustar una receta

/** Color medio (lineal) que dejan las capas en «multiply» sobre un blanco. */
function meanTint(layers: readonly Layer[]): [number, number, number] {
  const tints = layers.filter((l) => l.blend === "multiply" && l.set.color !== undefined).map((l): Layer => ({ ...l, set: { color: l.set.color } }))
  const sum: [number, number, number] = [0, 0, 0]
  if (!tints.length) return [1, 1, 1]
  const slot = { id: "x", name: "x", color: "#ffffff", metallic: 0, roughness: 0.5, emissive: "#000000", emissiveStrength: 0, opacity: 1, layers: tints }
  const tex = compileTexture({ slots: [slot], toTex: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], D: 1, min: [0, 0, 0], max: [1, 1, 1], unit: { k: 1, t: [0, 0, 0] }, faceMasks: [], photos: {}, marks: {}, uv: null, edges: null, rnd: 0, parts: null, warnings: [], kin: "", like: "", tone: [1, 1, 1] })
  const out = new Float64Array(SURF_SIZE)
  const n = 800
  for (let i = 0; i < n; i++) {
    // Puntos repartidos sin azar (sucesión de Kronecker) por las tres caras de un cubo de un metro
    const a = (i * 0.7548776662) % 1, b = (i * 0.5698402909) % 1, c = (i * 0.3819660113) % 1, k = i % 3
    tex.surface(0, a, b, c, k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0, 0, 0, out)
    for (let q = 0; q < 3; q++) sum[q] += out[q] / n
  }
  return sum
}

/** El color base que hace falta para que, con sus capas, el material se vea de media del color pedido. */
export function fitColor(color: string, layers: readonly Layer[]): string {
  const m = meanTint(layers), c: [number, number, number] = [0, 0, 0]
  hexToLinear(color, c)
  return linearToHex(c[0] / m[0], c[1] / m[1], c[2] / m[2])
}

/** La misma receta con todos sus tamaños (y relieves) multiplicados: para maquetas o cosas gigantes. */
export function scalePreset<T extends Partial<Preset>>(p: T, k: number): T {
  const LENGTHS = new Set(["size", "width", "breakupSize", "height", "gap", "subsurfaceRadius", "attenuationDistance"])
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "number") return LENGTHS.has(key) ? v * k : v
    if (Array.isArray(v)) return v.map((x) => walk(x, key))
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([q, x]) => [q, walk(x, q)]))
    return v
  }
  return walk(p, "") as T
}
