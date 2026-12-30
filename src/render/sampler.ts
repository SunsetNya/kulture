// Números de muestreo del trazador. Deterministas: salen de (píxel, muestra, dimensión), nunca de un estado
// global, así que la imagen es la misma con cualquier número de hilos.
// Las primeras dimensiones usan Sobol con barajado de Owen: los puntos de un píxel se reparten mucho mejor que
// con ruido blanco (bordes, sombras suaves y luz directa convergen varias veces antes). El resto, un hash.

import { DIM } from "./types.ts"

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35)
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  h ^= h >>> 16
  return h >>> 0
}
export const hashU32 = hash

function reverseBits(x: number): number {
  x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1)
  x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2)
  x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4)
  x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8)
  return ((x >>> 16) | (x << 16)) >>> 0
}
/** Barajado de Owen aproximado (Laine y Karras): mezcla los bits bajos sin tocar la estratificación. */
function owen(x: number, seed: number): number {
  x = reverseBits(x)
  x = (x + seed) | 0
  x ^= Math.imul(x, 0x6c50b47c)
  x ^= Math.imul(x, 0xb82f1e52)
  x ^= Math.imul(x, 0xc7afe638)
  x ^= Math.imul(x, 0x8d22f6e6)
  return reverseBits(x >>> 0)
}
/** Segunda dimensión de Sobol. */
function sobol1(i: number): number {
  let v = 0x80000000, r = 0
  for (; i; i >>>= 1) {
    if (i & 1) r ^= v
    v ^= v >>> 1
  }
  return r >>> 0
}

const U = 1 / 16777216

/**
 * Por dónde de su píxel sale una muestra, de −0,5 a 1,5: más por el centro y cada vez menos hacia los de al lado (un coseno). Repartidas por igual, el canto de
 * un brillo fuerte sale a escalones: con una vigésima parte del píxel cubierta ya se ve blanco entero.
 */
export function insidePixel(u: number): number {
  const q = u < 0.5 ? u : 1 - u
  let s = Math.cbrt(1.2158542 * q)
  if (s > 1e-4) for (let i = 0; i < 2; i++) s -= (s - Math.sin(Math.PI * s) / Math.PI - 2 * q) / (1 - Math.cos(Math.PI * s))
  return u < 0.5 ? s - 0.5 : 1.5 - s
}

/** Dos números en [0, 1) para la decisión `dim` de la muestra `sample` del píxel `pixel`. */
export function sample2D(pixel: number, sample: number, dim: number, out: Float64Array): void {
  if (dim < DIM.HASH) {
    const seed = hash(pixel, dim, 0x3c6e)
    const idx = owen(sample, seed)
    out[0] = (owen(reverseBits(idx), hash(seed, 1, 0)) >>> 8) * U
    out[1] = (owen(sobol1(idx), hash(seed, 2, 0)) >>> 8) * U
  } else {
    out[0] = (hash(pixel, sample, dim * 2) >>> 8) * U
    out[1] = (hash(pixel, sample, dim * 2 + 1) >>> 8) * U
  }
}

/** Un número en [0, 1). En las primeras dimensiones, 2^k muestras seguidas caen una en cada 2^k-ésima parte. */
export function sample1D(pixel: number, sample: number, dim: number): number {
  if (dim < DIM.HASH) {
    const seed = hash(pixel ^ 0x5bd1e995, dim, 0x51ed)
    return (owen(reverseBits(owen(sample, seed)), hash(seed, 1, 0)) >>> 8) * U
  }
  return (hash(pixel ^ 0x5bd1e995, sample, dim) >>> 8) * U
}
/** El número que decide si un rayo atraviesa la superficie semitransparente nº `pass` de su camino. */
export const sampleOpacity = (pixel: number, sample: number, pass: number): number => sample1D(pixel ^ 0x71c9, sample, pass)
/** Números del paseo de la luz dentro de un sólido: `step` = paso del camino, `k` = 0, 1, 2 o 3 en ese paso. */
export const sampleWalk = (pixel: number, sample: number, step: number, k: number): number => (hash(pixel ^ 0x3ad1f, sample, step * 4 + k) >>> 8) * U
