// De las sumas que deja el trazador (parts.ts) a los pases de una imagen, punto a punto. Lo hacen los hilos del corro.

import { PART, PART_STRIDE, RANKS } from "./parts.ts"

export const LIGHTS = [PART.DIFFUSE_DIRECT, PART.DIFFUSE_INDIRECT, PART.GLOSSY_DIRECT, PART.GLOSSY_INDIRECT, PART.TRANSMISSION_DIRECT, PART.TRANSMISSION_INDIRECT, PART.VOLUME_DIRECT, PART.VOLUME_INDIRECT] as const
/** Dónde quedan los pases acabados, en el sitio de las sumas que ya no hacen falta. */
export const DONE = { SHADOW: PART.OPEN, POSITION: PART.LIT, AO: PART.AROUND, VECTOR: PART.TOUCH, OBJECTS: PART.OBJECTS, MATERIALS: PART.MATERIALS, NORMAL: PART.NORMAL, UV: 75, DEPTH: 77 } as const

export type Settling = { parts: Float32Array; S: number; colorA: Float32Array; colorB: Float32Array; light: Float32Array | null; clean: readonly (Float32Array | null)[]; objects: Float32Array; materials: Float32Array; sums: Float64Array }
/** Las filas de puntos [from, to), de mil en mil: la luz, repartida para que sume la imagen, y separada de su color; las sombras, y los recortes de más a menos. */
export const BUNCH = 1024
export function settleParts({ parts, S, colorA, colorB, light, clean, objects, materials, sums }: Settling, from: number, to: number): void {
  const n = parts.length / PART_STRIDE
  for (let b = from; b < to; b++) {
    const total = sums.subarray(b * 9, b * 9 + 9)
    for (let i = b * BUNCH, end = Math.min(n, i + BUNCH); i < end; i++) {
      const o = i * PART_STRIDE
      for (let c = 0; c < 3; c++) {
        const emit = (parts[o + PART.EMISSION + c] /= S), all = light ? light[i * 3 + c] : (colorA[i * 3 + c] + colorB[i * 3 + c]) / S, rest = all - emit > all * 2e-6 ? all - emit : 0
        if (all < emit) parts[o + PART.EMISSION + c] = all > 0 ? all : 0
        let sum = 0
        for (let k = 0; k < 8; k++) {
          const at = o + LIGHTS[k] + c, own = clean[k], v = own ? own[i * 3 + c] : parts[at] / S
          parts[at] = v > 0 ? v : 0
          sum += parts[at]
        }
        // Lo que limpia el filtro en cada parte no suma justo lo que limpia en la imagen: la diferencia se reparte
        const q = sum > 1e-9 ? rest / sum : 0
        for (let k = 0; k < 8; k++) parts[o + LIGHTS[k] + c] *= q
        if (!q) parts[o + PART.VOLUME_DIRECT + c] = rest
        for (let k = 0; k < 3; k++) {
          // Sin su color, como los da Blender: la luz por su color es lo que se ve. Donde apenas hay color (un borde) saldría una luz que no cabe en una mitad
          const at = o + PART.DIFFUSE_COLOR + k * 3 + c, d = o + k * 6 + c, color = parts[at] / S, lit = parts[d] + parts[d + 3]
          // Lo que queda de restar dos números casi iguales no es luz de nadie
          parts[at] = color > lit * 1e-3 ? color : color > 0 ? lit * 1e-3 : lit > 1e-5 * all + 1e-7 ? 1 : 0
          if (!parts[at]) parts[d] = parts[d + 3] = 0
          else if (lit) (parts[d] /= parts[at]), (parts[d + 3] /= parts[at])
          total[k] += lit * (c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722)
        }
        const w = c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722
        total[3] += (parts[o + PART.VOLUME_DIRECT + c] + parts[o + PART.VOLUME_INDIRECT + c]) * w
        total[4] += parts[o + PART.EMISSION + c] * w
        const open = parts[o + PART.OPEN + c]
        parts[o + DONE.SHADOW + c] = open > 1e-9 ? Math.min(1, parts[o + PART.LIT + c] / open) : 1
        parts[o + PART.NORMAL + c] /= S
      }
      parts[o + DONE.AO] /= S
      for (const [list, hash] of [[PART.OBJECTS, objects], [PART.MATERIALS, materials]] as const) {
        const a = o + list
        // De más a menos, por inserción: son seis
        for (let k = 2; k < RANKS * 2; k += 2) {
          const id = parts[a + k], many = parts[a + k + 1]
          let j = k - 2
          for (; j >= 0 && parts[a + j + 1] < many; j -= 2) (parts[a + j + 2] = parts[a + j]), (parts[a + j + 3] = parts[a + j + 1])
          parts[a + j + 2] = id
          parts[a + j + 3] = many
        }
        for (let k = 0; k < RANKS * 2; k += 2) (parts[a + k] = parts[a + k] ? hash[parts[a + k]] : 0), (parts[a + k + 1] /= S)
      }
    }
  }
}
