// La estantería: los modelos y renders guardados en proyectos/, para que el visor los enseñe. Solo lee: mirar un proyecto
// no cambia el documento con el que trabajan los agentes. Las miniaturas se hacen en un hilo aparte y se guardan en
// .kulture/miniaturas/, así que el motor no espera por ellas y solo se hacen una vez.

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Worker } from "node:worker_threads"
import { slug } from "../core/doc.ts"
import { dismiss, hire } from "../core/threads.ts"

/** Algo guardado. `file` va desde proyectos/, con barras normales. */
export type Shelved = { file: string; name: string; time: number; bytes: number; video?: true }
export type ShelfList = {
  /** `cover`: el render más nuevo de ese proyecto (de un vídeo, su portada), si hay alguno; si no, su portada se dibuja al pedirla. */
  projects: (Shelved & { cover: string | null })[]
  /** `project`: el nombre del proyecto del que parece ser, por cómo se llama. */
  renders: (Shelved & { project: string | null })[]
}

const PROJECT = ".kulture.json", PICTURE = /\.(png|jpe?g|webp|tiff?|exr|hdr|bmp|tga|dpx|cin|sgi|mp4)$/i, VIDEO = /\.mp4$/i
/** Carpetas de proyectos/ que no guardan modelos terminados. */
const SKIP = new Set(["biblioteca", "autoguardado", "guiones", "fuentes", "node_modules"])
const KEEP = 400
/** Desde cuántos bytes un proyecto (comprimido) es demasiado para dibujarlo solo por la miniatura. */
const GIANT = 25e6

export class Shelf {
  private root: string
  private worker: Worker | null = null
  private waiting = new Map<number, (png: Buffer | null) => void>()
  private jobs = new Map<string, Promise<Buffer | null>>()
  private next = 0
  private rest: ReturnType<typeof setTimeout> | null = null

  constructor(root: string) {
    this.root = root
  }

  /** Lo que hay, lo más nuevo primero. `extra`: nombres de documentos que aún no están guardados, para saber de quién es cada render. */
  list(extra: string[] = []): ShelfList {
    const all: Shelved[] = []
    this.walk("", 0, all)
    all.sort((a, b) => b.time - a.time)
    const projects = all.filter((f) => f.file.endsWith(PROJECT)), images = all.filter((f) => PICTURE.test(f.file) && f.file.startsWith("renders/"))
    // «soporte-acabado-02.png» es de «soporte-acabado», no de «soporte»: gana el nombre más largo
    const names = [...new Set([...projects.map((p) => p.name), ...extra])].map((name) => [slug(name), name] as const).sort((a, b) => b[0].length - a[0].length)
    const owner = (name: string): string | null => {
      const s = slug(name)
      return names.find(([n]) => s === n || s.startsWith(`${n}-`))?.[1] ?? null
    }
    const renders = images.map((r) => ({ ...r, project: owner(r.name) }))
    // De portada, una imagen antes que un vídeo
    const cover = (name: string): string | null => (renders.find((r) => r.project === name && !r.video) ?? renders.find((r) => r.project === name))?.file ?? null
    return { projects: projects.map((p) => ({ ...p, cover: cover(p.name) })), renders }
  }

  private walk(dir: string, depth: number, out: Shelved[]): void {
    const full = join(this.root, "proyectos", dir)
    if (!existsSync(full)) return
    for (const e of readdirSync(full, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue
      const file = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (depth < 3 && !SKIP.has(e.name)) this.walk(file, depth + 1, out)
      } else if (e.name.endsWith(PROJECT) || PICTURE.test(e.name)) {
        const st = statSync(join(full, e.name))
        out.push({ file, name: e.name.endsWith(PROJECT) ? e.name.slice(0, -PROJECT.length) : e.name.replace(PICTURE, ""), time: Math.round(st.mtimeMs), bytes: st.size, ...(VIDEO.test(e.name) ? { video: true as const } : {}) })
      }
    }
  }

  /** Miniatura de una imagen, o la portada de un vídeo o de un proyecto, de `width` píxeles de ancho. null si no se puede hacer. */
  thumb(full: string, width: number): Promise<Buffer | null> {
    if (!existsSync(full)) return Promise.resolve(null)
    const st = statSync(full), key = createHash("sha1").update(`${full}|${st.mtimeMs}|${st.size}|${width}`).digest("hex")
    const dir = join(this.root, ".kulture", "miniaturas"), cached = join(dir, `${key}.png`)
    if (existsSync(cached)) return Promise.resolve(readFileSync(cached))
    // Dibujar la de un proyecto enorme es abrirlo entero, y con docenas en la lista no se acabaría nunca: se queda sin ella (o con la de su último render)
    if (full.endsWith(PROJECT) && st.size > GIANT) return Promise.resolve(null)
    let job = this.jobs.get(key)
    if (!job) {
      job = this.ask(full, width).then((png) => {
        this.jobs.delete(key)
        if (png) {
          mkdirSync(dir, { recursive: true })
          this.prune(dir)
          writeFileSync(cached, png)
        }
        return png
      })
      this.jobs.set(key, job)
    }
    return job
  }

  private prune(dir: string): void {
    const files = readdirSync(dir).filter((f) => f.endsWith(".png"))
    if (files.length < KEEP) return
    const old = files.map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t)
    for (const { f } of old.slice(0, files.length - KEEP + 40)) unlinkSync(join(dir, f))
  }

  private ask(file: string, width: number): Promise<Buffer | null> {
    if (this.rest) clearTimeout(this.rest)
    if (!this.worker) {
      const w = (this.worker = hire(new URL("./thumb-worker.ts", import.meta.url)))
      w.on("message", (m: { id: number; png?: Uint8Array }) => {
        this.waiting.get(m.id)?.(m.png ? Buffer.from(m.png.buffer, m.png.byteOffset, m.png.byteLength) : null)
        this.waiting.delete(m.id)
        // Sin nada que hacer se cierra solo: un proyecto grande deja mucha memoria ocupada
        if (this.waiting.size) return
        w.unref()
        this.rest = setTimeout(() => void this.close(), 8000).unref()
      })
      const lost = (): void => {
        if (this.worker === w) this.worker = null
        for (const done of this.waiting.values()) done(null)
        this.waiting.clear()
      }
      w.on("error", lost)
      w.on("exit", () => this.worker === w && lost())
    }
    const id = ++this.next
    return new Promise((ok) => {
      this.waiting.set(id, ok)
      this.worker!.ref()
      this.worker!.postMessage({ id, file, width })
    })
  }

  async close(): Promise<void> {
    if (this.rest) clearTimeout(this.rest)
    const w = this.worker
    this.worker = null
    for (const done of this.waiting.values()) done(null)
    this.waiting.clear()
    if (w) await dismiss(w)
  }
}
