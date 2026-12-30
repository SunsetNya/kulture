// Conversión de color. UNA sola pareja sRGB ↔ lineal para todo Kulture (evaluador, horneado, trazador,
// exportador): la curva exacta del estándar, no pow(2.2), que oscurece los tonos bajos hasta un 28 %.
// Regla: los colores se guardan y se muestran en sRGB ("#rrggbb"); toda mezcla y toda luz se calcula en lineal.

/** Un canal sRGB (0..1) a lineal. */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** Un canal lineal (0..1) a sRGB. Los valores fuera de rango se recortan. */
export function linearToSrgb(c: number): number {
  if (!(c > 0)) return 0
  if (c >= 1) return 1
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

/** "#rrggbb" → lineal, escrito en out[o..o+2]. */
export function hexToLinear(hex: string, out: Float64Array | number[], o = 0): void {
  const n = parseInt(hex.slice(1), 16)
  out[o] = srgbToLinear(((n >> 16) & 255) / 255)
  out[o + 1] = srgbToLinear(((n >> 8) & 255) / 255)
  out[o + 2] = srgbToLinear((n & 255) / 255)
}

/** Lineal (0..1 por canal) → "#rrggbb". */
export function linearToHex(r: number, g: number, b: number): string {
  const h = (c: number) => Math.max(0, Math.min(255, Math.round(linearToSrgb(c) * 255))).toString(16).padStart(2, "0")
  return `#${h(r)}${h(g)}${h(b)}`
}

/** Luminancia relativa de un color lineal (Rec. 709). */
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
