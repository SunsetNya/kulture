// Los fotogramas sueltos de un rodaje, a su PNG: comprimirlos y escribirlos lo hace otro hilo mientras se prepara el siguiente.

import { renameSync, writeFileSync } from "node:fs"
import { encodePNG } from "../look/png.ts"
import { crew } from "../side/crew.ts"

/** Cuántos esperan como mucho: cada uno son unos megas, y si el disco no da más hay que ir a su paso. */
const WAITING = 2

/** Escribe una imagen, RGB o RGBA, de golpe: quien mire la carpeta no debe encontrarse media. */
export function print({ file, px, width, height }: { file: string; px: Uint8Array; width: number; height: number }): number {
  const png = encodePNG(width, height, px, px.length === width * height * 4 ? 4 : 3, "photo")
  writeFileSync(`${file}.tmp`, png)
  renameSync(`${file}.tmp`, file)
  return png.length
}

export class Prints {
  private readonly width: number
  private readonly height: number
  private readonly under = new Set<Promise<void>>()
  /** Lo que pesan los que ya están en el disco. */
  bytes = 0
  private failed: Error | null = null

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }

  /** Encarga uno. Se queda con `px`, en RGB o, si no tapa del todo, en RGBA. La promesa se cumple cuando cabe otro; si alguno de antes falló, lo dice. */
  async add(file: string, px: Uint8Array): Promise<void> {
    const { width, height, under } = this, team = crew()
    if (!team) this.bytes += print({ file, px, width, height })
    else {
      const own = px.byteLength === px.buffer.byteLength && px.buffer instanceof ArrayBuffer ? px : new Uint8Array(px), job = team.do("print", { file, px: own, width, height }, { weight: Infinity, transfer: [own.buffer as ArrayBuffer] })
        .then((n) => void (this.bytes += n), (e) => void (this.failed ??= e as Error)).finally(() => under.delete(job))
      under.add(job)
    }
    while (under.size >= WAITING) await Promise.race(under)
    if (this.failed) throw this.failed
  }
  /** Espera a que estén todos en el disco. */
  async finish(): Promise<void> {
    await Promise.all(this.under)
    if (this.failed) throw this.failed
  }
}
