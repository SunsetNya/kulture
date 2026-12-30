// Las medidas de una cara, aparte de quien la hace: las órdenes solo necesitan esta lista.

/** Las medidas de una cara, en milímetros, para una cabeza de 222 mm de la barbilla a la coronilla. */
export const FACE = {
  /** Medio ancho del cráneo, de los pómulos, del ángulo de la mandíbula y de la barbilla. */
  skull: 73, cheek: 40, jaw: 41, chin: 9.5,
  /** Lo llenas que son las mejillas. */
  full: 21,
  /** Cuánto baja la barbilla desde los ojos, y cuánto sale hacia delante. */
  chinDrop: 94, chinOut: 79,
  /** Ojos: de comisura a comisura (dónde empieza y dónde acaba cada uno), lo que se abren arriba y abajo, y lo que sube la de fuera. */
  eyeIn: 14.4, eyeOut: 51.5, eyeUp: 11.2, eyeDown: 6.4, eyeTilt: 4.6,
  /** El globo: dónde está su centro y su radio. */
  ballX: 31.8, ballY: -62.5, ballZ: 1.4, ball: 21.5,
  /** Nariz: lo que baja y lo que sale su punta, y medio ancho de las aletas. */
  noseDrop: 33.5, noseOut: 109, noseWide: 8.4,
  /** Boca: a qué altura, medio ancho y lo carnosos que son los labios (1, normales). */
  mouthDrop: 55.5, mouthWide: 20, lips: 0.88,
  /** Cuello: radio y largo por debajo de la barbilla. */
  neck: 45, neckLong: 92,
}
