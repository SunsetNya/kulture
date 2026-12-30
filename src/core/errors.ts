// Errores pensados para que una IA se corrija sola: dicen qué falló, dónde, qué se esperaba,
// qué llegó y, cuando se puede, cómo arreglarlo y un ejemplo correcto.

export type ErrorDetails = {
  /** Ruta del parámetro que falló, p. ej. "ops[2].distance". */
  path?: string
  expected?: string
  received?: unknown
  hint?: string
  example?: unknown
}

export class KultureError extends Error {
  code: string
  details: ErrorDetails
  constructor(code: string, message: string, details: ErrorDetails = {}) {
    super(message)
    this.code = code
    this.details = details
  }
  toJSON() {
    return { code: this.code, message: this.message, ...this.details }
  }
}

/** Distancia de edición entre dos textos (para «¿quisiste decir…?»). */
function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return dp[a.length][b.length]
}

/** Las opciones más parecidas a lo que se escribió. */
export function closest(word: string, options: string[], max = 3): string[] {
  const w = word.toLowerCase()
  return options
    .map((o) => ({ o, d: o.toLowerCase().includes(w) || w.includes(o.toLowerCase()) ? 0.5 : editDistance(w, o.toLowerCase()) }))
    .filter((x) => x.d <= Math.max(2, Math.ceil(w.length / 2)))
    .sort((a, b) => a.d - b.d)
    .slice(0, max)
    .map((x) => x.o)
}

/** Frase «¿Quisiste decir…?» lista para añadir a una pista (vacía si no hay nada parecido). */
export function suggest(word: string, options: string[]): string {
  const c = closest(word, options)
  return c.length ? ` ¿Quisiste decir ${c.map((x) => `"${x}"`).join(" o ")}?` : ""
}
