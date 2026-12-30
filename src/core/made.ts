// Lo que cuesta calcular y sale solo de lo que lleva dentro (el árbol de una malla, su campo de aristas) se queda en disco, en
// .kulture/hecho: el primer fotograma de un plano y el primer look de un proyecto grande no lo repiten, tampoco en otra sesión ni en otro
// proyecto con el mismo personaje. Un archivo por cosa, con su huella por nombre: el contenido y el código que lo hace. Si cambia
// cualquiera de los dos, es otro archivo; el viejo se va cuando hace falta sitio. Nada de esto falla: sin disco se calcula y ya está.

import { createHash, type Hash } from "node:crypto"
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { threadId } from "node:worker_threads"
import { block } from "./shared.ts"

type List = Float32Array | Float64Array | Int32Array | Uint32Array | Uint16Array | Uint8Array
type Lists = { [name: string]: List }
/** Unas listas y lo que haya que saber de ellas (se guarda como JSON). */
export type Made = { info: Record<string, unknown>; lists: Lists }

const KINDS = { Float32Array, Float64Array, Int32Array, Uint32Array, Uint16Array, Uint8Array } as const
const EXT = ".hecho"
/** Lo que ocupa todo como mucho, y cuánto se guarda lo que nadie pide. */
const ROOM = 3e9, DAYS = 45
const DAY = 864e5

let home: string | null = null
/** Dónde se guarda. Sin decirlo no se guarda nada. */
export const keepMadeIn = (dir: string | null): void => void (home = dir)
export const madeIn = (): string | null => home

const sources = new Map<string, string>()
/** El código de un archivo del motor y de todo lo que usa, en corto: si cambia la manera de hacerlo, lo hecho antes no vale. */
function recipe(url: string): string {
  let s = sources.get(url)
  if (!s) {
    const h = createHash("sha256"), seen = new Set<string>(), read = (u: string): void => {
      if (seen.has(u)) return
      seen.add(u)
      const code = readFileSync(new URL(u), "utf8")
      h.update(code)
      for (const [, only, from] of code.matchAll(/^(?:import|export)\s+(type\s)?[^"\n]*from "(\.[^"]+)"/gm)) if (!only) read(new URL(from, u).href)
    }
    read(url)
    sources.set(url, (s = h.digest("hex")))
  }
  return s
}
/** Una huella a medio hacer: de qué es y con qué código se hace. */
export const stampOf = (kind: string, url: string): Hash => createHash("sha256").update(`${kind};${recipe(url)};`)
/** Añade unas listas a una huella, con lo que miden: así dos seguidas no se confunden con una sola. */
export function mark(h: Hash, ...parts: (ArrayBufferView | string | number)[]): Hash {
  for (const p of parts) typeof p === "object" ? h.update(`${p.byteLength};`).update(new Uint8Array(p.buffer, p.byteOffset, p.byteLength)) : h.update(`${typeof p}${p};`)
  return h
}
export const nameOf = (kind: string, h: Hash): string => `${kind}-${h.digest("hex").slice(0, 32)}`

const up8 = (n: number): number => Math.ceil(n / 8) * 8
/** Lo que hay guardado con ese nombre, en memoria compartida; null si no está o no se entiende. */
export function recall(name: string): Made | null {
  if (!home) return null
  const file = join(home, name + EXT)
  let fd = -1
  try {
    fd = openSync(file, "r")
  } catch {
    return null
  }
  try {
    const { size, mtimeMs } = fstatSync(fd), all = new Uint8Array(block(size))
    for (let at = 0; at < size; ) {
      const n = readSync(fd, all, at, size - at, at)
      if (!n) return null
      at += n
    }
    const head = new Uint32Array(all.buffer, 0, 2), { info, lists, size: whole } = JSON.parse(Buffer.from(all.subarray(8, 8 + head[0])).toString()) as { info: Made["info"]; size: number; lists: { name: string; kind: keyof typeof KINDS; at: number; n: number }[] }
    if (whole !== size) return null
    // Que se vea que sigue sirviendo: lo que lleva más tiempo sin pedirse es lo primero que se va
    if (Date.now() - mtimeMs > DAY) utimesSync(file, new Date(), new Date())
    return { info, lists: Object.fromEntries(lists.map((l) => [l.name, new KINDS[l.kind](all.buffer as unknown as ArrayBuffer, l.at, l.n)])) }
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

/** Guarda unas listas con ese nombre. */
export function store(name: string, { info, lists }: Made): void {
  if (!home) return
  const file = join(home, name + EXT), tmp = `${file}.${process.pid}-${threadId}.tmp`
  try {
    const names = Object.entries(lists)
    // La cabecera dice dónde empieza cada lista y lo que mide todo: su propia longitud depende de esos números, así que se le deja sitio de sobra
    const room = up8(8 + JSON.stringify(info).length * 3 + names.length * 120 + 80)
    let at = room
    const places = names.map(([name, l]) => { const p = { name, kind: l.constructor.name, at, n: l.length }; at += up8(l.byteLength); return p }), out = new Uint8Array(at), head = Buffer.from(JSON.stringify({ info, size: at, lists: places }))
    new Uint32Array(out.buffer, 0, 1)[0] = head.length
    out.set(head, 8)
    names.forEach(([, l], i) => out.set(new Uint8Array(l.buffer, l.byteOffset, l.byteLength), places[i].at))
    try {
      writeFileSync(tmp, out)
    } catch {
      // Es lo primero que se guarda. Si la carpeta del proyecto ya no está, no se vuelve a crear
      if (!existsSync(dirname(dirname(home)))) return
      mkdirSync(home, { recursive: true })
      writeFileSync(tmp, out)
    }
    renameSync(tmp, file)
  } catch {
    rmSync(tmp, { force: true })
  }
}

/** Hace sitio: se va lo que lleva más tiempo sin usarse, y lo que alguien dejó a medio escribir. */
export function sweep(room = ROOM): void {
  if (!home) return
  try {
    let used = 0
    const now = Date.now(), dir = home
    readdirSync(dir).map((f) => ({ f: join(dir, f), st: statSync(join(dir, f)) })).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).forEach(({ f, st }) => {
      const age = now - st.mtimeMs, half = f.endsWith(".tmp")
      if (half ? age > DAY / 24 : f.endsWith(EXT) && ((used += st.size) > room || age > DAYS * DAY)) rmSync(f, { force: true })
    })
  } catch {
    // Otro puede estar haciendo lo mismo a la vez
  }
}
