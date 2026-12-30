// Una cara que gesticula, a partir de dónde están sus ojos y su boca. Cada gesto es un campo: cuánto se mueve cada punto de la piel según
// dónde cae respecto a ellos, con las medidas de esa cara. Así vale para una persona, un muñeco o un monstruo, y lo que lleve pegado (cejas,
// bigote) se mueve con la piel. Los párpados son gajos que giran sobre el ojo; los dientes y la lengua van con su mandíbula.
//
// Todo va en el espacio del esqueleto, con el frente hacia −Y y su izquierda en +X.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { MeshBuilder, type PolyMesh } from "../mesh/mesh.ts"
import type { Mouth } from "./speech.ts"

export type Eye = { readonly at: Vec3; readonly r: number; /** 1, el izquierdo; −1, el derecho; 0, solo hay uno. */ readonly side: number }
/** `gap`: lo que hay de un ojo a otro. `back`: lo honda que es la cabeza desde la boca. */
export type Face = { readonly eyes: readonly Eye[]; readonly mouth: { readonly at: Vec3; readonly width: number }; readonly gap: number; readonly back: number }

const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** Una colina de radio 1: 1 en el centro, 0 desde el borde. */
const hill = (d: number): number => (d >= 1 ? 0 : (1 - d * d) ** 2)
export const suffix = (side: number): string => (side > 0 ? ".l" : side < 0 ? ".r" : "")

/** Lo que se abre la boca del todo, en anchos de boca, y lo hondo que es el hueco. */
export const GAPE = 0.56, DEEP = 0.42
/** A qué altura (en anchos de boca) está la línea en la que se juntan los labios, a `u` medias bocas del centro. */
const SAG = 0.012
export const seam = (u: number): number => -SAG * Math.max(0, 1 - u * u)
/** Cuánto sigue a la mandíbula cada punto de la cara: 0, el labio de arriba; 1, la barbilla. En la comisura, algo menos de la mitad. */
function jawed({ mouth: { at, width: W } }: Face, p: Vec3): number {
  const x = (p[0] - at[0]) / (W / 2), z = (p[2] - at[2]) / W - seam(x), side = Math.min(1, Math.abs(x)), corner = 0.38, far = 1 - smooth((v3.dist(p, at) / W - 1.6) / 1.3)
  const lip = z >= 0 ? corner * side ** 5 : corner + (1 - corner) * Math.sqrt(Math.max(0, 1 - side ** 3)), over = Math.max(0, Math.abs(x) - 1), hold = 1 - smooth(over / 2.2)
  return far * hold * (z >= 0 ? lip * (1 - smooth(z / 0.32)) : lip + (1 - lip) * smooth(-z / 0.6))
}
/** El giro de la mandíbula: por dónde pasa su eje y lo que gira con la boca abierta del todo, en radianes. */
function hinge({ mouth: { at, width }, back }: Face): { at: Vec3; turn: number } {
  const H: Vec3 = [at[0], at[1] + 0.62 * back, at[2] + 0.75 * width]
  return { at: H, turn: Math.min(0.42, (GAPE * width) / hypot2(at[1] - H[1], at[2] - H[2])) }
}
const opened = (f: Face, p: Vec3, much = 1): Vec3 => {
  const { at, turn } = hinge(f), y = p[1] - at[1], z = p[2] - at[2], c = Math.cos(turn), s = Math.sin(turn)
  return [0, much * (c * y - s * z - y), much * (s * y + c * z - z)]
}

/** Los gestos sueltos de la piel y cuánto mueve cada uno un punto. Los que llevan `.l` y `.r` son de un lado. */
export function fieldsOf(f: Face): { readonly [name: string]: (p: Vec3) => Vec3 } {
  const { mouth: { at: M, width: W }, gap, eyes } = f, h = W / 2
  // Lo de la nuca no se mueve con la boca
  const front = (p: Vec3): number => 1 - smooth((p[1] - M[1] - 0.6 * W) / (0.9 * W)), low = (p: Vec3): number => smooth(0.5 - ((p[2] - M[2]) / W - seam((p[0] - M[0]) / h)) / 0.003)
  const lips = (p: Vec3, tall: number, wide = 1.15): number => { const x = (p[0] - M[0]) / (h * wide), z = (p[2] - M[2]) / (W * tall); return hill(hypot2(x, z)) * front(p) }
  const out: { [name: string]: (p: Vec3) => Vec3 } = {
    abre: (p) => { const k = jawed(f, p) * front(p), d = opened(f, p, k), up = lips(p, 0.35, 0.95) * (1 - low(p)); return [d[0] - 0.09 * (p[0] - M[0]) * lips(p, 0.6), d[1], d[2] + 0.05 * W * up] },
    ancha: (p) => { const x = (p[0] - M[0]) / h, k = Math.min(1, Math.abs(x)) ** 1.3 * hill(hypot2(Math.max(0, Math.abs(x) - 1) / 1.1, (p[2] - M[2]) / (0.75 * W))) * front(p); return [Math.sign(x) * 0.15 * W * k, 0.07 * W * k, 0.01 * W * k] },
    redonda: (p) => { const x = p[0] - M[0], k = lips(p, 0.62, 1.7), mid = lips(p, 0.55, 1.05); return [-0.46 * x * k, -0.17 * W * mid, 0.03 * W * mid * (low(p) > 0.5 ? -1 : 1)] },
    cierra: (p) => { const k = lips(p, 0.16, 1.05), s = low(p); return [0, 0.035 * W * k, (s > 0.5 ? 0.035 : -0.03) * W * k] },
    muerde: (p) => { const k = lips(p, 0.26, 0.9) * low(p); return [0, 0.09 * W * k, 0.085 * W * k] },
    muestra: (p) => { const k = lips(p, 0.42, 1.05) * (1 - low(p)); return [0, 0.02 * W * k, 0.17 * W * k] },
  }
  for (const s of [1, -1]) {
    const tag = suffix(s), C: Vec3 = [M[0] + s * h, M[1], M[2]], cheek: Vec3 = [M[0] + s * 1.75 * h, M[1], M[2] + 0.72 * W], near = (p: Vec3, c: Vec3, rx: number, rz: number): number => hill(hypot2((p[0] - c[0]) / rx, (p[2] - c[2]) / rz)) * front(p)
    out[`sonrisa${tag}`] = (p) => { const k = near(p, C, 0.95 * h, 0.6 * W), c = near(p, cheek, 1.1 * h, 0.5 * W); return [s * 0.13 * W * k, 0.05 * W * k - 0.045 * W * c, 0.17 * W * k + 0.05 * W * c] }
    out[`triste${tag}`] = (p) => { const k = near(p, C, 0.9 * h, 0.55 * W); return [s * 0.02 * W * k, 0.02 * W * k, -0.15 * W * k] }
  }
  for (const { at: E, r, side } of eyes) {
    const tag = suffix(side), away = side || 1, B = E[2] + Math.max(1.25 * r, 0.3 * gap), face = (p: Vec3): number => 1 - smooth((p[1] - E[1] - 0.3 * gap) / (0.6 * gap))
    // `x`: de −1, junto a la nariz, a 1, hacia la sien
    const brow = (p: Vec3, tall: number): { k: number; x: number } => { const x = (away * (p[0] - E[0])) / (0.52 * gap); return { x, k: hill(hypot2(x / 1.35, (p[2] - B) / (tall * gap))) * face(p) } }
    out[`cejas${tag}`] = (p) => { const { k } = brow(p, 0.42); return [0, -0.01 * gap * k, 0.16 * gap * k] }
    out[`ceno${tag}`] = (p) => { const { k, x } = brow(p, 0.36), i = smooth(0.75 - 0.6 * (x + 0.35)); return [-away * 0.09 * gap * k * i, -0.025 * gap * k * i, -0.14 * gap * k * (0.25 + 0.75 * i)] }
    out[`pena${tag}`] = (p) => { const { k, x } = brow(p, 0.4), i = smooth(0.8 - 0.75 * (x + 0.5)); return [-away * 0.03 * gap * k * i, 0, gap * k * (0.17 * i - 0.06 * (1 - i))] }
  }
  return out
}

/** Cuánto se mueven los dientes de abajo y la lengua al abrir la boca: enteros con la mandíbula. */
export const jawMove = (f: Face) => (p: Vec3): Vec3 => opened(f, p)

/** De la postura de la boca al hablar, los gestos que la hacen. */
export const mouthing = ({ open, wide, round, shut, bite }: Mouth): { readonly [morph: string]: number } => ({ abre: open * (1 - 0.9 * shut), ancha: wide, redonda: round, cierra: shut, muerde: bite })

// ------------------------------------------------------------------ párpados

/** Grados que están abiertos el párpado de arriba y el de abajo (desde el frente del ojo hacia arriba y hacia abajo), y dónde se juntan. */
const UPPER = 31, LOWER = 33, MEET = 14
/** Lo que gira cada uno para cerrarse, alrededor de +X. */
export const SHUT = { upper: UPPER + MEET, lower: -(LOWER - MEET) } as const
/** Un párpado: un gajo macizo alrededor del ojo, que lo tapa por dentro, con el borde redondeado. No es una lámina para que la piel translúcida lo sea de verdad. En el espacio del esqueleto, abierto. */
export function lidMesh({ at, r }: Eye, upper: boolean): PolyMesh {
  const b = new MeshBuilder(), N = 28, K = 14, outer = 1.1 * r, soft = 0.035 * r, from = upper ? UPPER : -LOWER, to = upper ? UPPER + 118 : -LOWER - 112, rad = Math.PI / 180
  // Por fuera hasta el borde, que se redondea, y de ahí al eje: radio y grados
  const way = Math.sign(to - from), edge = (k: number): [number, number] => { const a = (k * Math.PI) / 8; return [outer - soft + soft * Math.cos(a), from + (way * soft * (1 - Math.sin(a))) / outer / rad] }
  const ring: [number, number][] = [...Array.from({ length: K }, (_, k): [number, number] => [outer, to + ((edge(0)[1] - to) * k) / (K - 1)]), ...[1, 2, 3, 4].map(edge), [0.55 * outer, from], [0.05 * outer, from], [0.05 * outer, to], [0.55 * outer, to]]
  const spot = (a: number, [d, deg]: [number, number]): Vec3 => [at[0] + d * Math.cos(a), at[1] - d * Math.sin(a) * Math.cos(deg * rad), at[2] + d * Math.sin(a) * Math.sin(deg * rad)]
  const ends = [0, Math.PI].map((a) => b.vertex([at[0] + outer * Math.cos(a), at[1], at[2]])), rows = Array.from({ length: N - 1 }, (_, i) => ring.map((q) => b.vertex(spot((Math.PI * (i + 1)) / N, q)))), n = ring.length
  const put = (v: number[]): void => void b.face(upper ? v : v.toReversed(), "parpado")
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n
    put([ends[0], rows[0][k], rows[0][j]])
    for (let i = 0; i + 1 < rows.length; i++) put([rows[i][k], rows[i + 1][k], rows[i + 1][j], rows[i][j]])
    put([ends[1], rows[rows.length - 1][j], rows[rows.length - 1][k]])
  }
  return b.build()
}

// ------------------------------------------------------------------ lo de dentro de la boca

/** Una fila de dientes: un arco que sigue los labios por detrás, con las muelas hacia dentro y una marca entre diente y diente. */
export function teethMesh({ mouth: { at, width: W } }: Face, upper: boolean): PolyMesh {
  const b = new MeshBuilder(), many = 10, each = 5, N = many * each, wide = (upper ? 0.36 : 0.33) * W, back = 0.3 * W, front = (upper ? 0.075 : 0.105) * W, thick = 0.045 * W, tall: [number, number] = upper ? [-0.075 * W, 0.12 * W] : [-0.14 * W, 0.065 * W]
  const rows = Array.from({ length: N + 1 }, (_, i) => {
    const a = (Math.PI * i) / N, x = Math.cos(a), y = Math.sin(a), u = (i % each) / each, notch = Math.min(1, 6 * Math.min(u, 1 - u)), bulge = 0.8 + 0.2 * Math.sqrt(notch), tip = 0.018 * W * (1 - notch)
    const ring = (k: number, z: number): number => b.vertex([at[0] + (wide - k) * x, at[1] + front + back - (back - k) * y, at[2] + z]), t = thick * bulge, bite = upper ? tall[0] + tip : tall[1] - tip, root = upper ? tall[1] : tall[0]
    return [ring(thick - t, root), ring(thick - t, bite + (upper ? 1 : -1) * 0.014 * W), ring(thick - t / 2, bite), ring(thick, bite + (upper ? 1 : -1) * 0.014 * W), ring(thick, root)]
  })
  const put = (v: number[]): void => void b.face(upper ? v : v.toReversed(), "dientes")
  for (let i = 0; i < N; i++) for (let k = 0; k < 5; k++) put([rows[i][k], rows[i + 1][k], rows[i + 1][(k + 1) % 5], rows[i][(k + 1) % 5]])
  put(rows[0])
  put(rows[N].toReversed())
  return b.build()
}
/** El contorno de la boca cerrada, en metros y alrededor de su centro: una rendija un poco más alta por el medio. */
export function slit(W: number, tall = 0.03): [number, number][] {
  const n = 18, up = Array.from({ length: n + 1 }, (_, i): [number, number] => { const u = -1 + (2 * i) / n; return [(u * W) / 2, W * (tall * 0.5 * Math.sqrt(1 - u * u * 0.96) + seam(u))] })
  return [...up, ...up.slice(1, -1).toReversed().map(([x, z]): [number, number] => [x, z - W * tall * Math.sqrt(1 - ((2 * x) / W) ** 2 * 0.96)])].toReversed()
}

// ------------------------------------------------------------------ caras con nombre

/** Un gesto entero: los de la piel (sin lado, a los dos), cuánto se cierran los párpados de arriba y de abajo (negativo, más abiertos) y los grados que se inclinan (positivo, hacia la nariz: enfadado; negativo, hacia la sien: triste). */
export type Mood = { readonly skin: { readonly [name: string]: number }; readonly lids?: readonly [number, number]; readonly slant?: number }
export const MOODS: { readonly [name: string]: Mood } = {
  neutral: { skin: {} }, happy: { skin: { sonrisa: 0.85, cejas: 0.2, ancha: 0.1 }, lids: [0.08, 0.45] }, laugh: { skin: { sonrisa: 1.05, abre: 0.62, muestra: 0.3, cejas: 0.45 }, lids: [0.3, 0.7] }, sad: { skin: { triste: 0.9, pena: 0.95 }, lids: [0.2, 0], slant: -13 },
  angry: { skin: { ceno: 1, triste: 0.35, cierra: 0.5, muestra: 0.1 }, lids: [0.12, 0.35], slant: 14 }, surprised: { skin: { cejas: 1.05, abre: 0.55, redonda: 0.25 }, lids: [-0.42, -0.15] }, scared: { skin: { pena: 0.9, cejas: 0.6, ancha: 0.7, abre: 0.22, triste: 0.3 }, lids: [-0.38, 0], slant: -8 },
  disgust: { skin: { muestra: 0.85, ceno: 0.6, triste: 0.5 }, lids: [0.22, 0.45], slant: 6 }, thinking: { skin: { ceno: 0.45, redonda: 0.35, "cejas.l": 0.5 }, lids: [0.12, 0.2] }, smirk: { skin: { "sonrisa.l": 0.9, "cejas.l": 0.45 }, lids: [0.18, 0.15] }, sleepy: { skin: { cejas: 0.25 }, lids: [0.55, 0.1] }, asleep: { skin: { abre: 0.06 }, lids: [1, 1] },
}
/** Unos gestos con los que hay de verdad: «sonrisa» son «sonrisa.l» y «sonrisa.r». Los que no existen se devuelven aparte. */
export function spreadOut(said: { readonly [name: string]: number }, has: ReadonlySet<string>): { on: { [name: string]: number }; lost: string[] } {
  const on: { [name: string]: number } = {}, lost: string[] = []
  // Primero los de los dos lados: el de un lado, si también se dice, manda
  for (const [k, v] of Object.entries(said).sort((a, b) => Number(/\.[lr]$/.test(a[0])) - Number(/\.[lr]$/.test(b[0])))) {
    const names = has.has(k) ? [k] : [`${k}.l`, `${k}.r`].filter((x) => has.has(x))
    if (names.length) for (const n of names) on[n] = v
    else lost.push(k)
  }
  return { on, lost }
}
