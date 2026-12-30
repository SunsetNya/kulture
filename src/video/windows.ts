// El codificador de vídeo que trae Windows, en un proceso aparte: veinte veces menos trabajo que el de aquí (encoder.ts) y mejor imagen en lo mismo.
// Lo lleva windows.cs, que PowerShell compila en medio segundo; no hay nada que instalar. Si no está (las ediciones «N», otro sistema, un PC que no deja
// ejecutar scripts) o falla, quien lo usa sigue con el de aquí.

import { type ChildProcess, spawn } from "node:child_process"
import { availableParallelism, release } from "node:os"
import { fileURLToPath } from "node:url"
import { type Cut, cut } from "./packets.ts"

const SCRIPT = fileURLToPath(new URL("./windows.cs", import.meta.url))
/**
 * Cuánta calidad se le pide, de 0 a 100. A 87 pesa lo que el de aquí y se parece 5 dB más; lo que manda es un degradado casi negro, que por debajo de 84 ya
 * hace escalones más grandes que los de antes (se ven subiendo seis veces el contraste).
 */
const QUALITY = 87
/** Lo que pueden ocupar allí los fotogramas que esperan. */
const WAITING = 300e6

export type Reel = { width: number; height: number; fps: readonly [number, number] }
const LATE = "no arranca"
/** Un fallo del codificador de Windows: se puede seguir con el de aquí. */
export class CoderLost extends Error {}

/** Por qué no se puede usar en este equipo, si ya se ha visto. Y cuántas veces seguidas ha tardado demasiado en arrancar: con el PC muy ocupado, una no quiere decir nada. */
let missing: string | null = process.platform === "win32" ? null : "no es Windows", slow = 0
/** ¿Merece la pena intentarlo? Admite medidas pares, desde 64 píxeles y hasta 4096. */
export const windowsMay = ({ width, height }: { width: number; height: number }): boolean => !missing && process.env.KULTURE_VIDEO !== "own" && [width, height].every((v) => v >= 64 && v <= 4096 && v % 2 === 0)
/** Con qué se ha hecho: dos trozos del mismo vídeo solo casan si es lo mismo. */
export const CODER = `windows ${release()} ${QUALITY}`

export class WindowsCoder {
  /** Milésimas que se le dan para arrancar, y para dar señales de vida cuando alguien le espera. */
  static limits = { start: 20_000, silence: 30_000 }
  private readonly child: ChildProcess
  private readonly fps: readonly [number, number]
  private readonly on: { packet: (c: Cut) => void; lost: (e: Error) => void }
  private read: Buffer[] = []
  private have = 0
  private errors = ""
  private up = false
  private ended = false
  private over = false
  private full: Promise<void> | null = null
  private readonly gone: Promise<void>
  private leave: () => void = () => {}
  /** Cuántos le están esperando, y hasta cuándo. */
  private waits = 0
  /** Fotogramas que se le han dado y no ha devuelto. */
  private owed = 0
  private limit: ReturnType<typeof setTimeout> | undefined
  private readonly start: ReturnType<typeof setTimeout>

  /** `packet`: un fotograma hecho, en orden. `lost`: se ha parado y no va a dar más. */
  constructor({ width, height, fps }: Reel, on: WindowsCoder["on"]) {
    const size = width * height * 1.5, workers = Math.max(1, Math.min(4, availableParallelism() >> 2)), waiting = Math.max(2, Math.min(24 * workers, Math.floor(WAITING / size)))
    this.fps = fps
    this.on = on
    // La ruta va entre comillas simples; las que lleve dentro, dobles
    const say = `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition ([IO.File]::ReadAllText('${SCRIPT.replace(/'/g, "''")}')); [KultureH264]::Run(${width}, ${height}, ${fps[0]}, ${fps[1]}, ${QUALITY}, ${workers}, ${waiting})`
    this.child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", say], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    const { stdin, stdout, stderr } = this.child
    this.start = setTimeout(() => this.fail(LATE), WindowsCoder.limits.start)
    this.child.on("error", (e) => this.fail(e.message))
    stdin!.on("error", () => {})
    stderr!.setEncoding("utf8").on("data", (d: string) => (this.errors += d.slice(0, 2000)))
    stdout!.on("data", (d: Buffer) => {
      this.take(d)
      // Listo es cuando lo dice, no cuando llega cualquier cosa
      if (this.up) clearTimeout(this.start)
      this.hope()
    })
    this.gone = new Promise((ok) => (this.leave = ok))
    this.child.on("close", (code) => {
      clearTimeout(this.start)
      // Si lo han cerrado desde fuera no hay código, y sin haberle dicho que no hay más, o debiendo alguno, no tenía por qué irse
      if (code !== 0 || this.have || !this.up || !this.ended || this.owed) this.fail(this.errors.trim().split("\n")[0] || `ha salido con ${code}`)
      this.over = true
      this.leave()
    })
  }

  /** Espera algo que depende de él, pero no para siempre: si no da señales de vida, se le da por perdido. */
  async expect(what: Promise<void>): Promise<void> {
    if (++this.waits === 1) this.hope()
    try {
      await what
    } finally {
      if (!--this.waits) clearTimeout(this.limit)
    }
  }
  private hope(): void {
    clearTimeout(this.limit)
    // Mientras arranca ya cuenta el otro plazo
    if (this.waits && this.up && !this.over) this.limit = setTimeout(() => this.fail(`lleva ${Math.round(WindowsCoder.limits.silence / 1000)} s sin contestar`), WindowsCoder.limits.silence)
  }

  private take(d: Buffer): void {
    this.read.push(d)
    this.have += d.length
    if (this.have < 4) return
    let b = Buffer.concat(this.read), at = 0
    try {
      while (b.length - at >= 4 && b.length - at >= 4 + b.readUInt32LE(at)) {
        const n = b.readUInt32LE(at), one = b.subarray(at + 4, at + 4 + n)
        at += 4 + n
        // El primero viene vacío: está listo
        if (!this.up) (this.up = true), (slow = 0)
        else if (!this.over) (this.owed--, this.on.packet(cut(one, this.fps)))
      }
    } catch (e) {
      this.fail((e as Error).message)
    }
    b = b.subarray(at)
    this.read = b.length ? [b] : []
    this.have = b.length
  }
  private fail(why: string): void {
    if (this.over) return
    // Si ni siquiera ha llegado a estar listo, en este equipo no se puede: no se intenta más
    if (!this.up && (why !== LATE || ++slow > 1)) missing = why
    this.stop()
    this.on.lost(new CoderLost(`el codificador de Windows no puede (${why})`))
  }

  /** Da un fotograma: un byte (1: empieza un grupo) y la imagen en NV12. La promesa se cumple cuando cabe otro. */
  async write(frame: Uint8Array): Promise<void> {
    const pipe = this.child.stdin!
    this.owed++
    // Si se acaba de cerrar, aún no se ha enterado nadie: no hay a quién esperar, y lo que no haya devuelto se le dará a otro
    if (this.over || !pipe.writable || pipe.write(frame) || pipe.destroyed) return
    await this.expect((this.full ??= new Promise<void>((ok) => {
      const go = (): void => {
        this.hope()
        this.full = null
        pipe.off("drain", go)
        pipe.off("close", go)
        ok()
      }
      pipe.on("drain", go)
      pipe.on("close", go)
    })))
  }
  /** No hay más: espera a que salgan los últimos. */
  async end(): Promise<void> {
    this.ended = true
    this.child.stdin!.end()
    await this.expect(this.gone)
  }
  /** Lo deja a medias. */
  close(): void {
    this.stop()
  }
  private stop(): void {
    this.over = true
    clearTimeout(this.start)
    clearTimeout(this.limit)
    this.child.kill()
    // Y a quien le esté esperando se le suelta ya: uno que no contesta puede tardar también en irse
    this.child.stdin!.destroy()
    this.leave()
  }
}
