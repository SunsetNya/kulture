// Lo que se escribe encima de la imagen: rótulos y subtítulos, tal como se guardan. Las medidas van en partes de la imagen, para que
// valgan a cualquier tamaño. Cómo se dibujan lo dice src/video/titles.ts.

export type Look = {
  /** Alto de una mayúscula, en partes del alto de la imagen. */
  readonly size: number
  readonly color: string
  readonly font: string | null
  /** Dónde: [x, y] de 0 a 1 desde arriba a la izquierda. Según `align`, ahí empieza, se centra o acaba. */
  readonly at: readonly [number, number]
  readonly align: "left" | "center" | "right"
  readonly upper: boolean
  /** Un borde alrededor de las letras: su color y lo ancho que es, en partes del alto de una mayúscula. */
  readonly stroke: { readonly color: string; readonly width: number } | null
  readonly shadow: boolean
  /** Un fondo detrás. */
  readonly box: { readonly color: string; readonly opacity: number } | null
  readonly enter: string
  readonly leave: string
}
export type Title = Look & {
  readonly id: string
  /** Un texto fijo, de un segundo a otro. */
  readonly text?: string
  readonly start?: number
  readonly end?: number
  /** Lo que van diciendo los personajes (anim.say). `of`: de quién; null, de todos. `words`: de cuántas en cuántas palabras; 0, por frases. `lit`: el color de la que suena. */
  readonly live?: { readonly of: readonly string[] | null; readonly words: number; readonly lit: string | null }
}
/** Los rótulos cuando un esqueleto cambia de nombre (`to`) o se borra (null). */
export function titlesAfter(titles: readonly Title[], id: string, to: string | null): readonly Title[] {
  if (!titles.some((t) => t.live?.of?.includes(id))) return titles
  return titles.flatMap((t): Title[] => {
    if (!t.live?.of?.includes(id)) return [t]
    const of = to === null ? t.live.of.filter((x) => x !== id) : t.live.of.map((x) => (x === id ? to : x))
    return of.length ? [{ ...t, live: { ...t.live, of } }] : []
  })
}
