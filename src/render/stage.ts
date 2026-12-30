// El escenario de un vídeo: lo que un fotograma deja hecho para el siguiente. Colocar los triángulos de una habitación, ajustar su árbol
// y subirlos a la tarjeta cuesta casi un segundo, y de un fotograma a otro casi todo sigue donde estaba. Quien prepara la escena
// (scene.ts) toca solo lo que se ha movido, en las mismas listas, y apunta aquí qué tramos son; la tarjeta (tracer.ts) sube solo esos.
//
// Las listas son siempre las mismas: preparar un fotograma cambia también el anterior. Vale para calcularlos uno detrás de otro.

import type { Box, Mat4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import type { Forest, Placed } from "./bvh.ts"

/** Las listas de triángulos de una escena, en el orden en que se colocan las mallas (ver PackedScene). */
export type Lists = { /** Lo que se deforma no está en `positions` ni en `normals`: va en Stage.cardOf. */ card: boolean; positions: Float32Array; normals: Float32Array; triObj: Uint16Array; triSlot: Uint8Array; triFlags: Uint8Array; forest: Forest }
/** Cómo quedó colocada una malla. `look`: qué ranuras suyas no son opacas; `once`: es una copia de una forma repetida; `bent`: se deformaba. */
export type Laid = { id: string; tri: TriBuffers; world: Mat4; look: string; once: boolean; own: Box; part: Placed; bent: boolean; sig?: readonly unknown[] | null }

export class Stage {
  lists: Lists | null = null
  laid: Laid[] = []
  /** Cuenta los fotogramas preparados, y desde cuál valen las listas: se rehacen cuando cambia lo que hay, no cuando se mueve. */
  turn = 0
  since = 0
  /** Las piezas que han cambiado del fotograma anterior a este. */
  moved: readonly Placed[] = []
  /**
   * Lo que en algún fotograma se mueve entero o se deforma con el obturador abierto: va guardado como copia o al final de las listas
   * en todos, para no rehacerlas cada vez que algo arranca o se para.
   */
  readonly riders = new Set<string>()
  readonly benders = new Set<string>()
  /** Lo que se ve en algún fotograma del plano: tiene su sitio en las listas en todos. */
  readonly cast = new Set<string>()
  /** ¿Se mueve algo en algún fotograma? Entonces se trazan todos con el mismo sombreador, el que sabe de movimiento: compilar otro a mitad son segundos. */
  moving = false
  /** ¿Y es algo de la escena, y no solo la cámara? */
  stirs = false
  /** Los triángulos que se deforman, en cada momento, ya como los lee la tarjeta. */
  private card = { tris: new Float32Array(0), norms: new Uint32Array(0) }
  cardOf(frames: number, each: number): { tris: Float32Array; norms: Uint32Array } {
    const n = frames * each
    if (this.card.norms.length < n * 3) this.card = { tris: new Float32Array(n * 12), norms: new Uint32Array(n * 3) }
    return { tris: this.card.tris.subarray(0, n * 12), norms: this.card.norms.subarray(0, n * 3) }
  }
  /** Los datos de las texturas ya escritos (encode.ts). */
  keep: unknown = null
  /** De qué tamaño eran las listas de lo que se deforma. */
  size = ""
  private ends: (() => void)[] = []

  /** Para quien guarde algo suyo mientras dure el vídeo: se le avisa al acabar. */
  onClose(end: () => void): void {
    this.ends.push(end)
  }
  close(): void {
    for (const end of this.ends) end()
    this.ends = []
    this.lists = null
    this.laid = []
  }
}
