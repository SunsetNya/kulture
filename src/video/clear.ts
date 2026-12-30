// Fotogramas transparentes: el color va sin multiplicar por la opacidad, que es como lo guardan los PNG y los programas de montaje. Aquí, cómo se funden
// entre ellos, cómo se van y cómo se enseñan a quien solo ve imágenes opacas.

type Pixels = Uint8Array | Uint8ClampedArray

/** Mezcla un fotograma con otro: `k`, cuánto se ve lo segundo. Cada color pesa lo que tapa. */
export function dissolve(px: Pixels, other: ArrayLike<number>, k: number): void {
  if (k <= 0) return
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] * (1 - k), b = other[i + 3] * k, both = a + b
    if (both > 0) for (let c = 0; c < 3; c++) px[i + c] = (px[i + c] * a + other[i + c] * b) / both + 0.5
    px[i + 3] = both + 0.5
  }
}

/** Lo deja en parte: `k`, cuánto se ha ido. */
export function vanish(px: Pixels, k: number): void {
  if (k > 0) for (let i = 3; i < px.length; i += 4) px[i] = px[i] * (1 - k) + 0.5
}

/** Cómo se enseña: encima de un tablero de grises, y opaco. */
export function onBoard(px: ArrayLike<number>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 3), side = Math.max(4, Math.round(Math.max(width, height) / 60))
  for (let y = 0, i = 0, o = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4, o += 3) {
      const a = px[i + 3], back = ((x / side) ^ (y / side)) & 1 ? 118 : 146
      for (let c = 0; c < 3; c++) out[o + c] = (px[i + c] * a + back * (255 - a)) / 255 + 0.5
    }
  return out
}
