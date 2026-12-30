// Escribir un archivo sin que pueda quedar a medias: se escribe en uno aparte, al lado, y se cambia por el de verdad de golpe. Si el programa se cierra a mitad,
// el de antes sigue entero.

import { closeSync, copyFileSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { KultureError } from "../core/errors.ts"

/** Un nombre al lado de ese archivo, que nadie más vaya a usar. */
export const besides = (file: string): string => `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`
/** Lo que dejó a medias un programa que se cerró de golpe hace más de una hora. */
export function sweep(folder: string): void {
  try {
    for (const f of readdirSync(folder)) if (/\.\d+-[a-z0-9]{1,6}\.tmp$/.test(f) && Date.now() - statSync(join(folder, f)).mtimeMs > 3.6e6) rmSync(join(folder, f), { force: true })
  } catch {
    // Otro lo está limpiando, o la carpeta no está
  }
}
/**
 * Cambia uno por otro. En Windows no se puede mientras otro programa lo tenga abierto, aunque solo lo esté leyendo: se prueba unas cuantas veces, después se
 * escribe encima, que a veces sí deja, y si tampoco, se dice.
 */
export function swap(temp: string, file: string): void {
  for (let n = 0; ; n++) {
    try {
      return renameSync(temp, file)
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException
      if (n < 4 && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 << n)
        continue
      }
      try {
        copyFileSync(temp, file)
        return
      } catch {
        // Tampoco
      } finally {
        rmSync(temp, { force: true })
      }
      if (code === "EPERM" || code === "EACCES" || code === "EBUSY") throw new KultureError("bad_path", `No se puede escribir "${basename(file)}": lo tiene abierto otro programa o es de solo lectura.`, { path: "file", hint: "Ciérralo allí, o usa otro nombre. El que había sigue como estaba." })
      throw e
    }
  }
}
/** Escribe un archivo entero (de una pieza o por trozos) y crea su carpeta si hace falta. Devuelve lo que ocupa. */
export function writeSafe(file: string, data: string | Uint8Array | readonly Uint8Array[]): number {
  const parts: readonly Uint8Array[] = typeof data === "string" ? [Buffer.from(data, "utf8")] : data instanceof Uint8Array ? [data] : data
  return writeSafely(file, (fd) => {
    let at = 0
    for (const b of parts) for (let done = 0; done < b.length; ) {
      const n = writeSync(fd, b, done, b.length - done, at)
      done += n
      at += n
    }
    return at
  }, parts.reduce((n, b) => n + b.length, 0))
}
/** Lo mismo, escribiendo poco a poco: `put` recibe el archivo abierto y dice cuánto ha escrito. */
export function writeSafely(file: string, put: (fd: number) => number, size = 0): number {
  mkdirSync(dirname(file), { recursive: true })
  const temp = besides(file), fd = openSync(temp, "w")
  let at = 0
  try {
    at = put(fd)
    closeSync(fd)
  } catch (e) {
    try { closeSync(fd) } catch {}
    rmSync(temp, { force: true })
    const { code } = e as NodeJS.ErrnoException
    if (code === "ENOSPC") throw new KultureError("bad_path", `No queda sitio en el disco para "${basename(file)}"${size ? ` (hacen falta ${Math.ceil(size / 1e6)} MB)` : ""}.`, { path: "file", hint: "El que había sigue como estaba." })
    throw e
  }
  swap(temp, file)
  return at
}
