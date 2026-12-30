// Lo que un vídeo lleva hecho, en disco. Calcularlo puede costar media hora: si se corta la luz, se cierra el motor o se cancela, al
// volver a pedir el mismo sigue por donde iba. «El mismo» es la misma escena, vista igual y con los mismos ajustes: de todo eso sale su
// huella, que da nombre al archivo. Cada fotograma se añade al final según sale; al acabar el vídeo, se borra.

import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PolyMesh } from "../mesh/mesh.ts"
import type { Coded } from "./tape.ts"
import type { Note } from "./watch.ts"

export type Done = { readonly note: Note; readonly thumb: Uint8Array; readonly coded: Coded }

/** Cuántos vídeos a medias se guardan, y cuánto pueden ocupar entre todos. */
const MOST = 8, ROOM = 2e9
const EXT = ".rodaje"

const STAMPS = new Set(["rev", "meshRev", "by"])
/** La huella de cualquier cosa del documento: igual contenido, igual huella, también en otra sesión. */
export function fingerprint(...values: unknown[]): string {
  const h = createHash("sha1"), known = new Map<object, number>()
  const put = (v: unknown): void => {
    if (v === null || typeof v !== "object") return void h.update(`${typeof v}:${String(v)};`)
    // Lo que llevan mil copias se mira una vez
    const seen = known.get(v)
    if (seen !== undefined) return void h.update(`=${seen};`)
    known.set(v, known.size)
    if (ArrayBuffer.isView(v)) return void h.update(`b${v.byteLength};`).update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
    if (Array.isArray(v)) {
      h.update(`[${v.length};`)
      if (v.length > 64 && v.every((x) => typeof x === "number")) h.update(new Uint8Array(Float64Array.from(v).buffer))
      else v.forEach(put)
      return
    }
    if (v instanceof PolyMesh) return [v.P, v.FO, v.FV, v.FR, v.FM, v.regions].forEach(put)
    if (v instanceof Map) return void [...v].forEach(([k, x]) => (put(k), put(x)))
    // Los números de versión y `by` cuentan cuándo y quién, no cómo es
    for (const k of Object.keys(v).sort()) if (!STAMPS.has(k) && (v as Record<string, unknown>)[k] !== undefined) h.update(`${k}=`), put((v as Record<string, unknown>)[k])
    h.update("};")
  }
  values.forEach(put)
  return h.digest("hex").slice(0, 24)
}

/** Lo hecho de un vídeo. `head`: lo que se decidió al empezar y tiene que seguir igual (la exposición). */
export class Kept<Head extends object> {
  readonly file: string
  readonly head: Head
  readonly done: readonly Done[]
  private constructor(file: string, head: Head, done: readonly Done[]) {
    this.file = file
    this.head = head
    this.done = done
  }

  /** Lo que haya de ese vídeo. `whole`: de unos cuantos fotogramas hechos, cuántos forman grupos enteros, que son los que valen. */
  static open<Head extends object>(dir: string, key: string, whole: (count: number) => number): Kept<Head> | null {
    const file = join(dir, `${key}${EXT}`)
    if (!existsSync(file)) return null
    const b = readFileSync(file), done: Done[] = [], ends: number[] = []
    let at = 0
    const next = (): Buffer | null => {
      if (at + 4 > b.length) return null
      const n = b.readUInt32LE(at)
      if (at + 4 + n > b.length) return null
      at += 4 + n
      return b.subarray(at - n, at)
    }
    try {
      const head = JSON.parse(next()!.toString()) as Head
      ends.push(at)
      for (;;) {
        const note = next(), thumb = note && next(), data = thumb && next()
        // El último pudo quedarse a medias
        if (!note || !thumb || !data) break
        const { key: k, sets, ...rest } = JSON.parse(note.toString()) as Note & { key: boolean; sets?: [string, string] }
        done.push({ note: rest, thumb: new Uint8Array(thumb), coded: { data: new Uint8Array(data), key: k, ...(sets ? { sets: [new Uint8Array(Buffer.from(sets[0], "base64")), new Uint8Array(Buffer.from(sets[1], "base64"))] as const } : {}) } })
        ends.push(at)
      }
      const good = whole(done.length)
      truncateSync(file, ends[good])
      return new Kept<Head>(file, head, done.slice(0, good))
    } catch {
      rmSync(file, { force: true })
      return null
    }
  }

  static start<Head extends object>(dir: string, key: string, head: Head): Kept<Head> {
    mkdirSync(dir, { recursive: true })
    // Los que se dejaron a medias hace más tiempo van dejando sitio
    let room = 0
    readdirSync(dir).filter((f) => f.endsWith(EXT)).map((f) => ({ f: join(dir, f), st: statSync(join(dir, f)) })).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).forEach(({ f, st }, i) => {
      if (i >= MOST - 1 || (room += st.size) > ROOM) rmSync(f, { force: true })
    })
    const file = join(dir, `${key}${EXT}`)
    writeFileSync(file, packed(Buffer.from(JSON.stringify(head))))
    return new Kept(file, head, [])
  }

  add({ note, thumb, coded }: Done): void {
    appendFileSync(this.file, Buffer.concat([packed(Buffer.from(JSON.stringify({ ...note, key: coded.key, ...(coded.sets ? { sets: coded.sets.map((s) => Buffer.from(s).toString("base64")) } : {}) }))), packed(thumb), packed(coded.data)]))
  }
  drop(): void {
    rmSync(this.file, { force: true })
  }
}

function packed(b: Uint8Array): Buffer {
  const n = Buffer.alloc(4)
  n.writeUInt32LE(b.length)
  return Buffer.concat([n, b])
}
