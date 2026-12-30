// El desván: qué pasa con lo que ya no está en la escena pero sigue en el historial. Deshacer guarda cada versión de cada malla, y de una malla cuelgan
// cálculos (sus aristas, sus triángulos, sus árboles) que pesan diez veces más que ella. Los que se piden con `derived` se sueltan todos de una vez con
// `clear`, y se rehacen solos si esa malla vuelve. `forgetAll` suelta los de todas: tras un rato sin trabajo no tienen por qué seguir ocupando sitio.

/** Una caché que cuelga de cosas del documento. */
export type Derived<K extends object, V> = Pick<WeakMap<K, V>, "get" | "set" | "has" | "delete">

class Cache<K extends object, V> {
  private map = new WeakMap<K, V>()
  get(key: K): V | undefined {
    return this.map.get(key)
  }
  has(key: K): boolean {
    return this.map.has(key)
  }
  set(key: K, value: V): WeakMap<K, V> {
    stir(key)
    return this.map.set(key, value)
  }
  delete(key: K): boolean {
    return this.map.delete(key)
  }
  forget(): void {
    this.map = new WeakMap()
  }
}
const caches: Cache<any, unknown>[] = []

const stowed = new WeakSet<object>()
/** Lo del desván de lo que se ha vuelto a calcular algo desde la última vez que se miró: alguien lo ha enseñado sin sacarlo de ahí. */
export const woken = new Set<object>()
/** Una cosa se va al desván. */
export const stow = (key: object): void => void stowed.add(key)
/** Se va a calcular algo de una cosa: si estaba en el desván, habrá que volver a soltarlo. */
export function stir(key: object): void {
  if (stowed.delete(key)) woken.add(key)
}

/** Un sitio donde guardar lo que se calcula de algo que puede acabar en el desván: una malla, un objeto, su lista de modificadores. */
export function derived<K extends object, V>(): Derived<K, V> {
  const cache = new Cache<K, V>()
  caches.push(cache)
  return cache
}

const recents: Recent<any>[] = []
let watching = false
/** Lo que se calcule a partir de ahora se apunta, para soltarlo entre un trabajo y otro. Mientras corre un guion, no: hace y deshace miles de mallas, y apuntarlas sería no soltarlas. */
export const watch = (on: boolean): void => void (watching = on)
/** Lo que pesa y cuelga de cada malla por si se vuelve a pedir enseguida (sus normales, sus aristas): se quedan los últimos `room` bytes. */
export class Recent<T extends object> {
  private list: { of: T; bytes: number }[] = []
  private sum = 0
  private room: number
  private drop: (of: T) => void
  constructor(room: number, drop: (of: T) => void) {
    this.room = room
    this.drop = drop
    recents.push(this)
  }
  /** Se acaba de calcular lo de `of`. */
  add(of: T, bytes: number): void {
    if (!watching) return
    this.list.push({ of, bytes })
    this.sum += bytes
    // A medio trabajo se espera más: puede volver a hacer falta
    this.trim(3 * this.room, 1)
  }
  trim(room = this.room, least = 0): void {
    let n = 0
    for (; this.sum > room && n < this.list.length - least; n++) {
      this.sum -= this.list[n].bytes
      this.drop(this.list[n].of)
    }
    if (n) this.list.splice(0, n)
  }
}
/** Un hilo ha acabado un trabajo: de lo reciente, que quede poco. */
export function trim(): void {
  for (const r of recents) r.trim()
}

/** `to` es lo mismo que `from` en otro sitio: lo calculado de una vale para la otra. */
export function inherit(from: object, to: object): void {
  for (const c of caches) if (c.has(from) && !c.has(to)) c.set(to, c.get(from))
}
/** Suelta todo lo calculado de una cosa. */
export function clear(key: object): void {
  for (const c of caches) c.delete(key)
}
/** Suelta lo calculado de todas. Se rehará lo que haga falta. */
export function forgetAll(): void {
  for (const c of caches) c.forget()
}
