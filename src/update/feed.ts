// Qué versión hay publicada. Se pregunta a GitHub con una petición sin datos de nadie, y lo que contesta va firmado: aunque alguien entrara en la cuenta donde se
// publica, sin la llave no podría colar un programa en los equipos de los demás.

import { verify } from "node:crypto"
import { KultureError } from "../core/errors.ts"

export const REPO = "SunsetNya/kulture"
/** La mitad pública de la llave con la que se firma cada versión. La otra no está en el repositorio. */
const KEY = "MCowBQYDK2VwAyEAm8PQci095Vu7ADzGpvx5K21g5jRa7Tt1uU2BhzKimho="

export type Release = {
  readonly version: string
  /** El paquete, tal como se llama en la publicación. */
  readonly file: string
  readonly size: number
  readonly sha256: string
  /** Lo nuevo, en frases para una persona. */
  readonly notes: readonly string[]
  /** Lo mismo, en inglés. */
  readonly notesEn?: readonly string[]
  /** La versión de Node más vieja con la que funciona. */
  readonly node: string
  readonly date: string
}

const parts = (v: string): number[] => v.split(".").map(Number)
/** ¿Es `a` posterior a `b`? */
export function newer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

const bad = (why: string): KultureError => new KultureError("bad_update", `Lo publicado no vale: ${why}.`, { hint: "Kulture se queda como está. Se volverá a mirar más tarde." })

/** Abre lo publicado: comprueba la firma antes de creerse nada. */
export function openRelease(text: string, key = KEY): Release {
  let sealed: { release?: unknown; signature?: unknown }
  try {
    sealed = JSON.parse(text)
  } catch {
    throw bad("no es JSON")
  }
  if (typeof sealed?.release !== "string" || typeof sealed.signature !== "string") throw bad("le falta la firma")
  let right = false
  try {
    right = verify(null, Buffer.from(sealed.release), { key: Buffer.from(key, "base64"), format: "der", type: "spki" }, Buffer.from(sealed.signature, "base64"))
  } catch {
    // Una firma con otra forma tampoco es la nuestra
  }
  if (!right) throw bad("la firma no es de Kulture")
  const r = JSON.parse(sealed.release) as Release
  // Firmado está, pero estos nombres acaban siendo carpetas
  if (!/^\d+\.\d+\.\d+$/.test(r.version) || !/^[\w.-]+\.zip$/.test(r.file) || !/^[0-9a-f]{64}$/.test(r.sha256) || !(r.size > 0)) throw bad("está incompleto")
  return r
}

/** De dónde se baja algo. `KULTURE_UPDATES`: otra dirección, para probar; la firma tiene que ser la misma. */
export function address(file: string, version?: string): string {
  const other = process.env.KULTURE_UPDATES
  return other ? `${other.replace(/\/$/, "")}/${file}` : version ? `https://github.com/${REPO}/releases/download/v${version}/${file}` : `https://github.com/${REPO}/releases/latest/download/${file}`
}

/** Pregunta qué hay. null: aún no se ha publicado nada. */
export async function published(key?: string): Promise<Release | null> {
  let r: Response
  try {
    r = await fetch(address("version.json"), { headers: { "User-Agent": "Kulture" }, signal: AbortSignal.timeout(20_000) })
  } catch (e) {
    throw new KultureError("offline", "No se ha podido preguntar si hay una versión nueva: no hay conexión con GitHub.", { hint: `Se volverá a probar solo. Detalle: ${(e as Error).message}` })
  }
  if (r.status === 404) return null
  if (!r.ok) throw new KultureError("offline", `GitHub ha contestado ${r.status} al preguntar por la versión nueva.`, { hint: "Se volverá a probar solo." })
  return openRelease(await r.text(), key)
}
