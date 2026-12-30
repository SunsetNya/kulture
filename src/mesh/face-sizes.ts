// Las medidas de una cara, aparte de quien la hace: las órdenes solo necesitan esta lista.

/** Las medidas de una cara, en milímetros, para una cabeza de 222 mm de la barbilla a la coronilla. */
export const FACE = {
  /** Medio ancho del cráneo, de los pómulos, del ángulo de la mandíbula y de la barbilla. */
  skull: 73, cheek: 40, jaw: 41, chin: 9.5,
  /** Lo llenas que son las mejillas. */
  full: 21,
  /** Cuánto baja la barbilla desde los ojos, y cuánto sale hacia delante. */
  chinDrop: 94, chinOut: 79,
  /** Ojos: de comisura a comisura (dónde empieza y dónde acaba cada uno), lo que se abren arriba y abajo, y lo que sube la de fuera y lo que bajan las dos respecto a la pupila. */
  eyeIn: 14.4, eyeOut: 51.5, eyeUp: 11.2, eyeDown: 6.4, eyeTilt: 4.6, eyeDrop: 0,
  /** El globo: dónde está su centro y su radio. */
  ballX: 31.8, ballY: -62.5, ballZ: 1.4, ball: 21.5,
  /** Radio del iris: 0, el que le toca al globo. */
  iris: 0,
  /** Lo alto que queda el pliegue por encima del párpado, y lo hondo que es (1, normal). */
  crease: 3.9, fold: 1,
  /** Con `mold`, las orejas: a qué distancia del centro nacen, lo que se echan hacia atrás y lo que bajan. */
  earIn: 66, earBack: 0, earDrop: 0,
  /** Con `mold`: con cuánto se funden los párpados con lo de alrededor. */
  lidBlend: 5.5,
  /** Nariz: lo que baja y lo que sale su punta, y medio ancho de las aletas. */
  noseDrop: 33.5, noseOut: 109, noseWide: 8.4,
  /** Boca: a qué altura, medio ancho y lo carnosos que son los labios (1, normales). */
  mouthDrop: 55.5, mouthWide: 20, lips: 0.88,
  /** Lo altos que son el labio de arriba y el de abajo, uno a uno, frente a lo que da `lips`. */
  lipUp: 1, lipLow: 1,
  /** Cuello: radio y largo por debajo de la barbilla. */
  neck: 45, neckLong: 92,
}
