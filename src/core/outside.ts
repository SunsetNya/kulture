// Lo que se mira fuera del documento: una foto o un tipo de letra del disco, el reloj, el historial. Lo que sale de ahí puede ser otro la próxima vez aunque el
// documento y lo que se pide sean los mismos. Quien lo mire lo dice con `outside`, y lo que se recuerda (core/redo.ts) lo apunta: si es un archivo, con su
// fecha y su tamaño, y antes de darlo por bueno se comprueba que sigue igual; si no hay manera de comprobarlo, no se recuerda. Que nadie se olvide de decirlo
// lo vigila test/memoria2.test.ts.

export type Look = { readonly kind: string; readonly ref: string; readonly stamp: string }
type Watch = { looks: Map<string, Look>; sure: boolean }
const watches: Watch[] = [], stamps = new Map<string, (ref: string) => string>()

/** Cómo saber si algo de fuera sigue igual: una huella suya. */
export const stampWith = (kind: string, of: (ref: string) => string): void => void stamps.set(kind, of)
/** Se va a mirar algo que no está en el documento. `kind` y `ref`: qué, si hay manera de saber luego si ha cambiado (`stampWith`). Hay que decirlo antes de leerlo. */
export function outside(kind?: string, ref = ""): void {
  if (!watches.length) return
  const of = kind === undefined ? undefined : stamps.get(kind)
  if (!of) {
    for (const w of watches) w.sure = false
    return
  }
  const key = `${kind}|${ref}`
  let look: Look | undefined
  for (const w of watches) if (w.sure && !w.looks.has(key)) w.looks.set(key, (look ??= { kind: kind!, ref, stamp: of(ref) }))
}
/** Hace algo apuntando lo que mira fuera. `looks`: null si ha mirado algo que no se puede comprobar. */
export function watching<T>(work: () => T): { out: T; looks: () => Look[] | null } {
  const w: Watch = { looks: new Map(), sure: true }
  watches.push(w)
  try {
    return { out: work(), looks: () => (w.sure ? [...w.looks.values()] : null) }
  } finally {
    watches.splice(watches.indexOf(w), 1)
  }
}
/** ¿Sigue igual lo que se miró? */
export const sameOutside = (looks: readonly Look[]): boolean => looks.every(({ kind, ref, stamp }) => stamps.get(kind)?.(ref) === stamp)
