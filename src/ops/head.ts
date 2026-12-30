// head.create: una cabeza de personaje entera, lista para gesticular y hablar. Las cuentas, en src/mesh/head.ts y src/mesh/facehair.ts.

import { type Vec3, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { Morph } from "../core/morph.ts"
import type { FaceSize, Lids, Placed } from "../mesh/head.ts"
import { FACE } from "../mesh/face-sizes.ts"
import { brows, lashes, tears } from "../mesh/facehair.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { quadSphere } from "../mesh/primitives.ts"
import { type Face, teethMesh } from "../rig/face.ts"
import { lazily } from "../core/lazy.ts"

const headLater = lazily(import.meta.url)<typeof import("../mesh/head.ts")>("../mesh/head.ts")

const MADE_FOR = 0.222
/** Cuánto se mueve cada vértice, sin los que no se mueven. */
const morphOf = (d: Float64Array, scale: number): Morph => {
  const at: number[] = [], out: number[] = []
  for (let i = 0; i < d.length; i += 3) if (Math.abs(d[i]) + Math.abs(d[i + 1]) + Math.abs(d[i + 2]) > 2e-6) at.push(i / 3), out.push(d[i] * scale, d[i + 1] * scale, d[i + 2] * scale)
  return { at, d: out }
}
/** Unos puntos en una sola lista, tres números por cada uno: son decenas de gestos de una piel de cien mil. */
const spread = (a: readonly Vec3[]): Float64Array => { const out = new Float64Array(a.length * 3); for (let i = 0; i < a.length; i++) out.set(a[i], i * 3); return out }
const minus = (a: Float64Array, b: Float64Array, k = 1): Float64Array => a.map((x, i) => x - k * b[i])
const dots = (m: PolyMesh): Vec3[] => Array.from({ length: m.nv }, (_, v) => m.vert(v))
const BROW: readonly (readonly [number, number, number])[] = [[10.5, 17.6, 4.2], [18, 20.4, 5.2], [28, 24.4, 4.8], [38, 27.6, 3.9], [47, 27.2, 2.9], [57, 22, 1.4]]

/** La oreja izquierda, en arcilla. `u`: hacia atrás; `v`: hacia arriba; `w`: hacia fuera. */
function earClay(x: number): object[] {
  const ear = (u: number, v: number, w = 0): number[] => [x + u * 0.42 + w * 0.9, 0.006 + u * 0.9 - w * 0.42, -0.016 + v], tube = (name: string, rows: number[][], blend: number): object => ({ name, shape: "limb", path: rows.map(([u, v, , w = 0]) => ear(u, v, w)), radius: rows.map((q) => q[2]), blend, ends: 0.002 }), E = (name: string, at: number[], radii: number[], rotate: number[], blend: number, o: object = {}): object => ({ name, shape: "ellipsoid", at, radii, rotate, blend, ...o })
  return [
    E("base", ear(0.013, 0.001), [0.0042, 0.0135, 0.0245], [-8, 0, -25], 0.006), tube("helix", [[0.006, 0, 0.0024], [0.0015, 0.012, 0.0028], [0.005, 0.023, 0.0031], [0.0135, 0.029, 0.0032], [0.023, 0.0265, 0.0032], [0.0285, 0.017, 0.0031], [0.0285, 0.005, 0.0029], [0.0245, -0.0075, 0.0027], [0.0185, -0.017, 0.003]], 0.0022),
    E("lobulo", ear(0.0105, -0.025), [0.004, 0.007, 0.0085], [0, 0, -25], 0.005), E("concha", ear(0.0125, -0.0035, 0.0062), [0.007, 0.0078, 0.0115], [-10, 0, -25], 0.0028, { mode: "subtract" }), E("fosa", ear(0.015, 0.0195, 0.0052), [0.0045, 0.007, 0.0042], [-10, 0, -25], 0.0025, { mode: "subtract" }),
    tube("antihelix", [[0.017, -0.014, 0.0026, 0.0015], [0.0218, -0.002, 0.0028, 0.002], [0.0205, 0.01, 0.0027, 0.002], [0.0125, 0.016, 0.0018, 0.001]], 0.0026), E("trago", ear(0.0025, -0.0045, 0.003), [0.003, 0.004, 0.0052], [0, 0, -25], 0.003), E("raiz", ear(-0.004, 0.002, -0.006), [0.006, 0.012, 0.02], [0, 0, -20], 0.006),
  ]
}

/** La oreja izquierda de una persona, en milímetros: `y`, hacia atrás; `z`, hacia arriba; `w`, hacia fuera de su plano, que se abre 27° de la cabeza. `x`: por dónde nace. */
function realEar(x: number, back: number, drop: number): object[] {
  const at = (y: number, z: number, w = 0): number[] => [x + (y - 13) * 0.48 + w * 0.88, y + back - w * 0.46, z - drop].map((v) => v * 0.001), mm = (...v: number[]): number[] => v.map((q) => q * 0.001)
  const tube = (name: string, rows: number[][], blend: number, o: object = {}): object => ({ name, shape: "limb", path: rows.map(([y, z, , w = 0]) => at(y, z, w)), radius: rows.map((q) => q[2] * 0.001), blend: blend * 0.001, ends: 0.0015, ...o })
  const E = (name: string, p: number[], r: number[], lean: number, blend: number, o: object = {}): object => ({ name, shape: "ellipsoid", at: at(p[0], p[1], p[2]), radii: mm(...r), rotate: [lean, 0, -26], blend: blend * 0.001, ...o }), less = { mode: "subtract" }
  return [
    E("raiz", [23, -15, -7], [7, 10, 19], 14, 5), E("lamina", [31, -13, 0], [2.7, 14, 22], 14, 4), E("lobulo", [21, -40, 0.4], [3.3, 7.4, 7.6], 0, 5), E("lobulo.atras", [27.5, -37, 0.6], [3, 6, 7], 20, 4),
    tube("helix", [[25, -9.5, 1.8, 0.4], [20.6, -5, 2.3, 1.2], [18.8, 1.4, 2.8, 1.6], [23, 7, 3.1, 2.2], [31.5, 8.2, 3.2, 2.6], [39.6, 4.2, 3.2, 2.8], [44.8, -4, 3, 2.8], [46, -12, 2.8, 2.8], [44, -20, 2.7, 2.5], [39.6, -28, 2.6, 2.1], [34, -34.6, 2.6, 1.6], [28.6, -40, 2.6, 1]], 1.8),
    E("concha", [29.4, -16.5, 4.6], [5.6, 7.6, 9.6], 24, 2.2, less), E("canal", [22.6, -17.5, 1.5], [6, 4.4, 5], 0, 2.4, less), tube("surco", [[33, 3, 1.6, 4.2], [38.6, -1, 2, 4.4], [41.6, -7.5, 2.1, 4.4], [42, -14.5, 2, 4.2], [39.6, -21.5, 1.8, 3.8], [35.4, -28, 1.4, 3.4]], 1.6, less), E("fosa", [29, 0.4, 4.4], [3, 6, 2.9], -18, 1.6, less),
    tube("antihelix", [[25.5, -28.6, 2, 1.6], [31, -28.6, 2.3, 2.2], [36.4, -24, 2.5, 2.8], [38.8, -17, 2.6, 3.1], [38, -10, 2.4, 3], [35.4, -5, 2, 2.6], [32.4, 0.6, 1.6, 2]], 1.8), tube("antihelix.baja", [[36.6, -8, 2, 2.6], [31, -4.6, 1.9, 2.2], [25, -3.6, 1.7, 1.6]], 1.8),
    tube("trago", [[13, -16, 1.6, -1.6], [16.4, -19.4, 2.5, 0.2], [17.2, -23.4, 2.4, 0.4], [14.6, -28, 1.6, -1.4]], 5), E("antitrago", [25.4, -29, 2], [2.2, 3.4, 2.6], 0, 2.2),
  ]
}

/** Unas piezas de arcilla, `k` veces más grandes. Los giros no crecen. */
const grownParts = (parts: readonly object[], k: number): object[] => { const grow = (v: unknown): unknown => (typeof v === "number" ? v * k : Array.isArray(v) ? v.map(grow) : v); return parts.map((q) => Object.fromEntries(Object.entries(q).map(([n, v]) => [n, n === "rotate" ? v : grow(v)]))) }

/** El ojo: globo con el iris hundido y, por delante, la córnea. Perfiles de torno alrededor de +Z, que después mira a −Y. */
function eyeParts(R: number, wide = 0): { ball: number[][]; iris: number[][]; cornea: number[][]; limbus: number; z0: number } {
  const k = R / 0.0119, limbus = wide || 0.0047 * k, z0 = Math.sqrt(R * R - limbus * limbus), ball: number[][] = [[0, -R]], cornea: number[][] = [[0, z0 - 0.00015 * k], [limbus - 0.0005 * k, z0 - 0.00015 * k]], n = 36
  for (let i = 1; i <= n; i++) { const a = Math.PI - (i / n) * (Math.PI - Math.asin(limbus / R)); ball.push([R * Math.sin(a), R * Math.cos(a)]) }
  ball.push([limbus - 0.0002 * k, z0 - 0.0014 * k], [0, z0 - 0.0014 * k])
  const p = limbus / 0.0058, iris = [[0, z0 - 0.0013 * k], [limbus - 0.00005 * k, z0 - 0.0013 * k], [limbus - 0.00005 * k, z0 - 0.0005 * k], [0.004 * p, z0 - 0.0006 * k], [0.0022 * p, z0 - 0.0004 * k], [0.0018 * p, z0 - 0.0004 * k], [0.0017 * p, z0 - 0.001 * k], [0, z0 - 0.0011 * k]]
  const out = R + 0.0001 * k, join = limbus + 0.0006 * k, Rc = wide ? 1.23 * join : 0.0098 * k, zj = Math.sqrt(out * out - join * join), zc = zj - Math.sqrt(Rc * Rc - join * join)
  cornea.push([join, zj])
  for (let i = 1; i <= 14; i++) { const a = Math.asin(join / Rc) * (1 - i / 14); cornea.push([Rc * Math.sin(a), zc + Rc * Math.cos(a)]) }
  return { ball, iris, cornea, limbus, z0 }
}

/** Los materiales de los ojos, del color pedido. */
function paintEyes(tx: Tx, name: string, color: string, R: number, wide: number, real: boolean, only: Set<string>): { sclera: string; iris: string; cornea: string } {
  const { limbus, z0 } = eyeParts(R, wide), k = R / 0.0119, spot = (z: number, radius: number, soft = 1): object => ({ spot: { at: [0, 0, z], radius, soft } }), make = (id: string, def: object): string => { const full = `${name}-${id}`; if (!tx.materials.has(full)) runOp(tx, tx.state, { op: "material.create", name: full, ...def }, `el material «${full}»`, only); return full }
  const hex = (f: (x: number) => number): string => "#" + [1, 3, 5].map((i) => Math.round(Math.max(0, Math.min(255, f(Number.parseInt(color.slice(i, i + 2), 16))))).toString(16).padStart(2, "0")).join("")
  // Bajo el párpado de arriba y sus pestañas siempre hay sombra: sin ella el ojo parece una canica
  const shade = real ? [{ name: "sombra del párpado", set: { color: "#6b5750" }, blend: "multiply", mask: { gradient: { axis: "y", from: 0.0002 * k, to: 0.0052 * k } }, amount: 0.9 }] : []
  return {
    sclera: make("esclera", { color: real ? "#cdbcb2" : "#e9e2da", roughness: 0.35, coat: 1, coatRoughness: 0.03, subsurface: 0.4, subsurfaceRadius: [0.002, 0.001, 0.0007], layers: [
      { name: "rojez", set: { color: "#dca79a" }, blend: "multiply", mask: { not: spot(R, 1.06 * R, 0.6) }, amount: 0.8 },
      { name: "venas", set: { color: "#c25a50" }, mask: { and: [{ noise: { size: 0.0035 * k, octaves: 3, type: "ridged", warp: 1.5 }, levels: [0.82, 0.99] }, { not: spot(R, 0.8 * R, 0.5) }] }, amount: 0.25 },
      { name: "limbo", set: { color: "#4a3f38" }, mask: spot(z0 + 0.0014 * k, limbus * 1.2, real ? 0.4 : 0.22), amount: real ? 0.6 : 0.75 }, ...shade] }),
    iris: make("iris", { color, roughness: 0.55, ...(real ? { specular: 0 } : {}), layers: [
      { name: "tonos", set: { color: (real ? [[0.35, 0], [0.7, 0], [0.95, 0], [1.05, 0], [1.08, 0], [1, 0], [0.85, 0]] : [[0.12, 0], [0.45, 0], [0.85, 0], [1.05, 12], [1.1, 34], [0.8, 0], [0.3, 0]]).map(([a, b]) => hex((x) => x * a + b)) }, mask: spot(z0 - 0.0005 * k, limbus * 1.05) },
      { name: "fibras", set: { color: hex((x) => x * 0.35) }, mask: { and: [{ not: spot(z0 - 0.0005 * k, limbus * 0.42, 0.5) }, { noise: { size: 0.0006 * k, octaves: 3, seed: 3, warp: 0.6 }, levels: [0.45, 0.85] }] }, amount: 0.45 },
      { name: "claras", set: { color: hex((x) => x * 0.6 + 110) }, blend: "add", mask: { noise: { size: 0.0005 * k, octaves: 2, seed: 9 }, levels: [0.6, 0.95] }, amount: real ? 0.07 : 0.16 },
      // La luz que entra por la córnea se junta abajo: un iris parejo parece pintado
      { name: "luz de abajo", set: { color: hex((x) => x * 0.7 + 70) }, blend: "add", amount: real ? 0.06 : 0.3, mask: { gradient: { axis: "y", from: limbus * 0.1, to: -limbus * 0.95 } } },
      { name: "pupila", set: { color: "#020202", roughness: 0.9 }, mask: spot(z0 - 0.0006 * k, limbus * (real ? 0.36 : 0.4), 0.1) }, ...shade] }),
    cornea: make("cornea", { color: "#ffffff", transmission: 1, roughness: 0, ior: real ? 1.2 : 1.376 }),
  }
}

/** Cómo se llevan entre ellas las formas de los párpados: basta con pedir `parpado`, y sumarle lo que sea. */
const lidTie = (name: string): { with?: Morph["with"] } => { const m = /^(parpado|parpado-medio|parpado-bajo|inclina)(\.[lr])$/.exec(name); return m ? { with: { of: `parpado${m[2]}`, how: ({ parpado: "cap", "parpado-medio": "between", "parpado-bajo": "rest", inclina: "open" } as const)[m[1] as "parpado"] } } : {} }

defineOp({
  name: "head.create",
  shapes: "origin",
  label: "Crear cabeza",
  summary:
    "Una cabeza de personaje entera y a medida, lista para un primer plano: malla ordenada, con párpados y labios de verdad (se cierran y se abren por dentro), ojos con su iris y su córnea, pestañas, cejas, dientes, lengua, orejas y cuello. Trae ya todos sus gestos: rig.face { target } la cuelga de su esqueleto, y desde ahí anim.face { mood } y anim.say { text }. `face` cambia sus proporciones en milímetros; `shape` le suma piezas de arcilla. Mira a −Y.",
  params: {
    name: S.str("Nombre de la cabeza; sus piezas lo llevan delante.", { default: "cabeza" }),
    at: S.vec3("Dónde quedan los ojos: el punto entre los dos, en el eje de la cabeza.", { default: [0, 0, 0] }),
    height: S.num("De la barbilla a la coronilla, sin pelo, en metros.", { default: MADE_FOR, min: 0.01 }),
    face: S.any(`Medidas de la cara, en milímetros para una cabeza de 222: ${Object.entries(FACE).map(([k, v]) => `${k} ${v}`).join(", ")}.`, { optional: true }),
    shape: S.any("Piezas de arcilla que se suman a su volumen: las de clay.create, en metros para una cabeza de 0,222, con el origen entre los ojos. Se reflejan solas.", { optional: true }),
    mold: S.any("Las facciones de una persona: puntos por los que pasa su piel, [x, y, z] o [x, y, z, lo que puede apartarse], en milímetros desde el punto entre los ojos (frente, −y; su izquierda, +x), medidos en una foto de frente y otra de perfil. Sustituye al volumen de serie. Los de un lado se reflejan solos.", { optional: true }),
    lashes: S.obj({ long: S.num("La más larga, en milímetros.", { default: 9, min: 0 }), count: S.int("Cuántas arriba, en cada ojo.", { default: 60, min: 0, max: 400 }), liner: S.num("Grueso de la raya de ojos, en milímetros.", { default: 1.5, min: 0.05 }), wing: S.num("Lo que sale la raya por fuera, en milímetros.", { default: 5, min: 0 }), thick: S.num("Radio de una pestaña, en milímetros: 0.13, de dibujo; 0.045, de persona.", { default: 0.13, min: 0.01 }) }, "Pestañas y raya de ojos.", { optional: true }),
    brows: S.obj({ line: S.any("Por dónde van, de dentro afuera: [[x, z, alto], …] en milímetros desde el punto entre los ojos.", { optional: true }), count: S.int("Hebras en cada una.", { default: 260, min: 1, max: 3000 }), long: S.num("Largo de una hebra, en milímetros.", { default: 7.5, min: 0.5 }), thick: S.num("Radio de una hebra, en milímetros.", { default: 0.16, min: 0.01 }) }, "Cejas.", { optional: true }),
    ears: S.bool("Orejas.", { default: true }),
    eye: S.color("Color del iris.", { default: "#6b4a2a" }),
    detail: S.num("Finura de la malla.", { default: 1, min: 0.4, max: 2 }),
    skin: S.mat("Material de la piel.", { optional: true }),
    lips: S.mat("Material de los labios. Sin él, del de la piel.", { optional: true }),
    hair: S.mat("Material de cejas y pestañas.", { optional: true }),
  },
  examples: [{ name: "cabeza", at: [0, 0, 1.6] }, { name: "ana", at: [0, 0, 1.58], eye: "#e0a020", face: { eyeUp: 12, jaw: 38, chin: 8 }, lashes: { long: 10, wing: 6 } }],
  run(tx, p) {
    const own = (p.face ?? {}) as Record<string, unknown>
    if (typeof own !== "object" || Array.isArray(own)) throw new KultureError("bad_params", "`face` es { medida: milímetros }.", { path: "face", received: p.face, example: { face: { eyeUp: 12, jaw: 38 } } })
    for (const [k, v] of Object.entries(own)) {
      if (!(k in FACE)) throw new KultureError("bad_params", `No hay ninguna medida «${k}» en una cara.`, { path: `face.${k}`, hint: `Hay: ${Object.keys(FACE).join(", ")}.${suggest(k, Object.keys(FACE))}` })
      if (typeof v !== "number" || !Number.isFinite(v)) throw new KultureError("bad_params", `face.${k} es un número (milímetros).`, { path: `face.${k}`, received: v })
    }
    if (p.mold !== undefined) {
      if (!Array.isArray(p.mold) || p.mold.length < 6 || !p.mold.every((q: unknown) => Array.isArray(q) && (q.length === 3 || q.length === 4) && q.every((n) => typeof n === "number" && Number.isFinite(n)))) throw new KultureError("bad_params", "`mold` es una lista de puntos [x, y, z] en milímetros, por todos los lados de la cabeza.", { path: "mold", example: { mold: [[0, -89, 18], [20, -88.5, 18], [0, -108, -34]] } })
      p.mold = p.mold.flatMap((q: number[]) => (Math.abs(q[0]) < 1e-6 ? [[0, ...q.slice(1)]] : [q, [-q[0], ...q.slice(1)]]))
    }
    const k = p.height / MADE_FOR, f: FaceSize = { ...FACE, ...(own as Partial<FaceSize>) }, h = headLater().makeHead(f, p.shape ?? [], p.detail, p.mold), P0 = dots(h.mesh), grown = (m: PolyMesh): PolyMesh => m.withPositions(m.P.map((x) => x * k)), only = new Set<string>()
    // ---- todos los gestos: los de la piel, y los párpados
    const side = (s: 0 | 1, u: number): [number, number] => (s ? [0, u] : [u, 0]), moved: { [name: string]: Float64Array } = { ...h.gestures }, open = spread(P0), lids = (l: Lids): Float64Array => minus(spread(h.posed(l)), open)
    for (const s of [0, 1] as const) {
      const tag = s ? ".r" : ".l", shut = lids({ up: side(s, 1), low: [0, 0] })
      moved[`parpado${tag}`] = shut
      // A medio cerrar no va por la recta entre abierto y cerrado: rodea el ojo
      moved[`parpado-medio${tag}`] = minus(lids({ up: side(s, 0.5), low: [0, 0] }), shut, 0.5)
      moved[`parpado-bajo${tag}`] = lids({ up: [0, 0], low: side(s, 1) })
      moved[`inclina${tag}`] = lids({ up: [0, 0], low: [0, 0], slant: side(s, 1) })
    }
    const names = Object.keys(moved), still: Placed = (v) => P0[v], after = (n: string): Placed => { const d = moved[n]; return (v) => [P0[v][0] + d[v * 3], P0[v][1] + d[v * 3 + 1], P0[v][2] + d[v * 3 + 2]] }
    const made: string[] = [], put = (name: string, mesh: PolyMesh, materials: string[], morphs: { [n: string]: Float64Array }, smooth: number, parent?: string): string => {
      const o = tx.add({ name, kind: "mesh", mesh: grown(mesh), t: parent ? [0, 0, 0] : p.at, materials, smooth, ...(parent ? { parent } : {}) }), keys = Object.fromEntries(Object.entries(morphs).map(([n, d]) => [n, { ...morphOf(d, k), ...lidTie(n) }] as const).filter(([, m]) => m.at.length))
      if (Object.keys(keys).length) tx.update(o.id, { morphs: { mesh: tx.meshObj(o.id).mesh, keys, on: {} } })
      made.push(o.id); only.add(o.id)
      return o.id
    }
    const paint = (name: string, def: Record<string, unknown>): string => { if (!tx.materials.has(name)) runOp(tx, tx.state, { op: "material.create", name, ...def }, `el material «${name}»`, only); return name }
    const skin = p.skin ?? paint("piel", { preset: "skin" }), dark = p.hair ?? paint("pestanas", { color: "#15110f", roughness: 0.45 }), inside = paint("boca", { color: "#4a1416", roughness: 0.45 })
    const slots = [skin, p.mold ? skin : (p.lips ?? skin), inside], M = h.mesh.regions.map((r) => (r === "labios" ? 1 : r === "boca" ? 2 : 0))
    const head = put(p.name, new PolyMesh(h.mesh.P, h.mesh.FO, h.mesh.FV, h.mesh.FR, h.mesh.FR.map((r) => M[r]), h.mesh.regions), slots, moved, 180)

    // Cuánto es labio cada punto, para que el color se pierda en la piel y no se corte: { mark: "labios" } en una capa del material
    tx.update(head, { marks: { FV: tx.meshObj(head).mesh.FV, of: { labios: h.lip, pliegue: h.crease } } })

    // ---- pestañas y cejas, con los mismos gestos
    const L = { long: 9, count: 60, liner: 1.5, wing: 5, thick: 0.13, ...p.lashes }, B = { count: 260, long: 7.5, thick: 0.16, ...p.brows }, mm = 0.001, stuck = (name: string, a: ReturnType<typeof lashes>, keep: (n: string) => boolean): void => { const Q0 = spread(dots(a.mesh)); put(name, a.mesh, [dark], Object.fromEntries(names.flatMap((n) => (keep(n) ? [[n, minus(spread(a.posed(after(n))), Q0)]] : []))), 60, head) }
    stuck(`${p.name}-pestanas`, lashes(h, still, { long: L.long * mm, count: L.count, liner: L.liner * mm, wing: L.wing * mm, thick: L.thick * mm }), (n) => /parpado|inclina|entorna|cejas|ceno|pena/.test(n))
    const line = (B.line ?? BROW) as unknown
    if (!Array.isArray(line) || line.length < 2 || !line.every((q) => Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number" && Number.isFinite(x)))) throw new KultureError("bad_params", "`brows.line` es una lista de [x, z, alto], en milímetros.", { path: "brows.line", received: line, example: { brows: { line: BROW } } })
    stuck(`${p.name}-cejas`, brows(h, still, { line: (line as number[][]).map((q) => [q[0] * mm, q[1] * mm, q[2] * mm] as const), count: B.count, long: B.long * mm, thick: B.thick * mm }), (n) => /cejas|ceno|pena|parpado/.test(n))

    if (p.mold) {
      // Lo que hace que un ojo esté vivo: la carúncula en el lagrimal y el hilo de lágrima sobre el párpado de abajo
      const wet = paint(`${p.name}-lagrima`, { color: "#ffffff", transmission: 1, roughness: 0.02, ior: 1.336 }), flesh = paint(`${p.name}-caruncula`, { color: "#a55a4e", roughness: 0.4, coat: 0.35, coatRoughness: 0.15, subsurface: 0.6, subsurfaceRadius: [0.0015, 0.0006, 0.0004] }), O = h.ball.at
      stuck(`${p.name}-lagrima`, tears(h, still, 0.00028), (n) => /parpado|inclina/.test(n)); tx.update(made[made.length - 1], { materials: [wet] })
      const ball = quadSphere(1, 10)
      for (const s of [1, -1] as const) { const e = h.rim(still, s, false, 0).at, c = v3.add(e, [s * 0.0018, 0.0038, 0.0008]); void O; put(`${p.name}-caruncula.${s > 0 ? "l" : "r"}`, ball.withPositions(dots(ball).flatMap(([x, y, z]) => [c[0] + 0.0036 * x, c[1] + 0.0032 * y - s * 0.001 * x, c[2] + 0.003 * z])), [flesh], {}, 180, head) }
    }

    // ---- dientes y lengua
    const W = 2 * h.mouth.half, F: Face = { eyes: [], mouth: { at: [h.mouth.at[0], h.mouth.at[1] + 0.0035, h.mouth.at[2]], width: W * 1.02 }, gap: W, back: 0.1 }, white = paint("dientes", { color: "#efe9dd", roughness: 0.18, subsurface: 0.3, subsurfaceRadius: [0.001, 0.0008, 0.0006] }), pink = paint("lengua", { color: "#b0545a", roughness: 0.32, subsurface: 0.4, subsurfaceRadius: [0.002, 0.0008, 0.0006] })
    const falls = (m: PolyMesh): { abre: Float64Array } => ({ abre: spread(dots(m).map((q) => h.jaw(q, 1))) }), up = teethMesh(F, true), low = teethMesh(F, false), ball = quadSphere(1, 14), c = F.mouth.at, tongue = ball.withPositions(dots(ball).flatMap(([x, y, z]) => { const u = Math.max(0, y + 0.2); return [c[0] + 0.24 * W * x * (1 - 0.12 * u), c[1] + 0.36 * W + 0.22 * W * y, c[2] - 0.05 * W + 0.06 * W * z - 0.012 * W * Math.exp(-((x / 0.18) ** 2)) * (z > 0 ? 1 : 0)] }))
    put(`${p.name}-dientes-arriba`, up, [white], {}, 40, head); put(`${p.name}-dientes-abajo`, low, [white], falls(low), 40, head); put(`${p.name}-lengua`, tongue, [pink], falls(tongue), 180, head)

    // ---- ojos
    const R = h.ball.r * k, wide = f.iris * 0.001 * k, part = eyeParts(R, wide), color = paintEyes(tx, p.name, p.eye, R, wide, !!p.mold, only), eyes: string[] = []
    for (const s of [1, -1]) {
      const tag = s > 0 ? "l" : "r", at = v3.add(p.at, v3.scale([s * h.ball.at[0], h.ball.at[1], h.ball.at[2]], k)), rotate = [90, 0, 0], turn = (name: string, profile: number[][], material: string, smooth: number): string => { const r = runOp(tx, tx.state, { op: "mesh.lathe", name: `${p.name}-${name}.${tag}`, profile, segments: 96, at, rotate, material, smooth, parent: head }, name, only).out as { id: string }; made.push(r.id); only.add(r.id); return r.id }
      eyes.push(turn("ojo", part.ball, color.sclera, 40)); turn("iris", part.iris, color.iris, 40); turn("cornea", part.cornea, color.cornea, 180)
    }
    if (p.ears) {
      const r = runOp(tx, tx.state, { op: "clay.create", name: `${p.name}-orejas`, mirror: "x", resolution: p.mold ? 420 : 260, blend: 0.004 * k, parts: grownParts(p.mold ? realEar(f.earIn, f.earBack, f.earDrop) : earClay((f.skull - 2.5) * mm), k), at: [0, 0, 0], material: skin }, "las orejas", only).out as { id: string }
      runOp(tx, tx.state, { op: "clay.bake", target: r.id }, "las orejas", new Set([...only, r.id]))
      tx.update(r.id, { parent: head })
      made.push(r.id)
    }
    tx.focus(head)
    return { id: head, pieces: made.slice(1), faces: h.mesh.nf, morphs: names, eyes: rv(v3.add(p.at, v3.scale(h.ball.at, k))), radius: r3(R) }
  },
})
