// Fundidos: una imagen que se ve a través de otra, o de un color.

/** Mezcla un fotograma con otro, o con un color: `k`, cuánto se ve lo segundo. */
export function blend(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, other: ArrayLike<number> | string, k: number, theirs: 3 | 4 = channels): void {
  if (k <= 0) return
  const flat = typeof other === "string" ? [1, 3, 5].map((i) => parseInt(other.slice(i, i + 2), 16)) : null
  for (let i = 0, j = 0; i + 2 < px.length; i += channels, j += theirs) for (let c = 0; c < 3; c++) { const v = flat ? flat[c] : (other as ArrayLike<number>)[j + c]; px[i + c] = px[i + c] + (v - px[i + c]) * k + 0.5 }
}
