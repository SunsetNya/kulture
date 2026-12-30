// En qué orden se hacen los fotogramas de un trozo de vídeo sin cortes cuando cada uno se limpia con los de alrededor (src/gpu/temporal.ts):
// para acabar uno hay que haber trazado los cinco siguientes. Aquí se decide qué falta y se pide; no sabe nada de imágenes.
//
// Se puede empezar por cualquiera: se trazan los vecinos que hagan falta y sale lo mismo que si se hubiera hecho seguido.

/** Los que se juntan a cada lado antes del filtro, y los que se asientan después. */
export type Reach = { readonly reach: number; readonly settle: number }
/** De más a menos, según lo que quepa en la tarjeta: a 1440p los de siempre; a 4K, dos a cada lado, con más muestras de cada uno. */
export const REACHES: readonly Reach[] = [{ reach: 3, settle: 2 }, { reach: 2, settle: 1 }, { reach: 1, settle: 1 }]
/** Los fotogramas que hay que recordar a la vez: los que hacen falta para acabar uno, y los de antes de un salto de luz, que se nota al trazar el siguiente. */
export const keptBy = ({ reach, settle }: Reach): number => Math.max(reach + 2 * settle + 1, 2 * reach + 2)
/** Cuántos se juntan, con él mismo. Son las tandas de muestras distintas que hay en marcha. */
export const cycleOf = ({ reach }: Reach): number => 2 * reach + 1
/** Las muestras de más de un píxel sin historia: cuántas veces las que lleva cada fotograma, como mucho. */
export const MORE = 6

/** Los que se juntan con `t`. Siempre los mismos en número: junto a un extremo del trozo la ventana se corre hacia dentro, y así lo quieto recibe en todos las mismas muestras. */
export function windowOf(t: number, [a, b]: readonly [number, number], how = REACHES[0]): number[] {
  const n = Math.min(cycleOf(how), b - a + 1), from = Math.max(a, Math.min(t - how.reach, b - n + 1))
  return Array.from({ length: n }, (_, i) => from + i)
}
/** Con los que se asienta. */
export const aroundOf = (t: number, [a, b]: readonly [number, number], { settle } = REACHES[0]): number[] => Array.from({ length: Math.min(b, t + settle) - Math.max(a, t - settle) + 1 }, (_, i) => Math.max(a, t - settle) + i)

/** Quien hace el trabajo. `take` dice si en ese fotograma la luz de la escena ha pegado un salto; `since`: el primero con la misma luz. */
export type Hands<T> = { take(at: number, since: number): Promise<boolean>; join(at: number, window: number[]): Promise<void>; show(at: number, around: number[]): Promise<T> }

export class Strip<T> {
  readonly span: readonly [number, number]
  private readonly hands: Hands<T>
  private readonly how: Reach
  /** Los trazados seguidos, desde y hasta cuál, y el último juntado. */
  private from: number
  private to: number
  private joined: number
  /** Dónde ha saltado la luz. Es como un corte: lo de antes no sirve para lo de después, y a cada lado la ventana se corre hacia dentro. */
  private readonly jumps = new Set<number>()
  constructor(span: readonly [number, number], hands: Hands<T>, how = REACHES[0]) {
    this.span = span
    this.hands = hands
    this.how = how
    this.from = span[0]
    this.to = this.joined = span[0] - 1
  }
  /** El trozo con la misma luz en el que está. Del que aún no se ha trazado no se sabe. */
  private part(t: number): readonly [number, number] {
    let [a, b] = this.span
    for (const k of this.jumps) if (k <= t) a = Math.max(a, k)
    else b = Math.min(b, k - 1)
    return [a, b]
  }
  /** Lo que se va adelantando del fotograma siguiente. */
  private going: Promise<void> = Promise.resolve()
  /** El fotograma `t`, acabado. Los de antes hay que haberlos pedido ya o no pedirlos nunca. */
  async get(t: number): Promise<T> {
    await this.going
    await this.reach(t)
    return this.hands.show(t, aroundOf(t, this.part(t), this.how))
  }
  /** Va haciendo lo que hará falta para `t`. Si algo sale mal, lo dirá `get`. */
  ahead(t: number): void {
    if (t > this.span[1]) return
    this.going = this.reach(t)
    this.going.catch(() => {})
  }
  /** Espera a que no haya nada a medias. */
  async rest(): Promise<void> {
    await this.going.catch(() => {})
  }
  private async reach(t: number): Promise<void> {
    const { span, hands, how } = this, first = aroundOf(t, span, how)[0], need = windowOf(first, span, how)[0]
    if (this.joined < first - 1) {
      // Se ha saltado alguno que ya estaba hecho: si no queda cerca, se empieza de nuevo por el primero que hace falta
      if (need > this.to + 1 || need < this.from) (this.from = need), (this.to = need - 1)
      this.joined = first - 1
    }
    // Hasta dónde, se mira cada vez: por el camino puede aparecer un salto
    for (let k = this.joined + 1; k <= Math.min(t + how.settle, this.part(t)[1]); k++) {
      let window = windowOf(k, this.part(k), how)
      while (this.to < window[window.length - 1]) {
        if (await hands.take(this.to + 1, this.part(this.to + 1)[0])) this.jumps.add(this.to + 1)
        this.to++
        window = windowOf(k, this.part(k), how)
      }
      // Al empezar por la mitad, los de antes del primero no están
      await hands.join(k, window.filter((x) => x >= this.from))
      this.joined = k
    }
  }
}
