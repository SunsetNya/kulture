// Lo que refleja de la luz el paso del aire a algo transparente, según el ángulo.

/** Lo que refleja un dieléctrico al llegar la luz desde el aire con ese coseno. */
export function fresnel(c: number, ior: number): number {
  const ct = Math.sqrt(1 - (1 - c * c) / (ior * ior)), rs = (c - ior * ct) / (c + ior * ct), rp = (ior * c - ct) / (ior * c + ct)
  return (rs * rs + rp * rp) / 2
}
