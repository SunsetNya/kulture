// Trae una versión y la deja lista al lado de la que hay. La de ahora no se toca hasta que la nueva está entera y comprobada, y se queda guardada por si la nueva
// no arranca: entonces el lanzador (kulture.mjs) vuelve a ella solo.
//
//   <instalación>/kulture.mjs          el lanzador
//   <instalación>/runtime/node.exe     con lo que se ejecuta
//   <instalación>/versions/0.7.0/      una carpeta por versión
//   <instalación>/version.json         { current, previous, fresh, bad }

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createWriteStream, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { KultureError } from "../core/errors.ts"
import { type Release, address, newer } from "./feed.ts"

export type Which = {
  /** La que se usa. */
  current: string
  /** La de antes, por si acaso. */
  previous?: string
  /** Está recién puesta y aún no se sabe si va; 0 o nada, ya se sabe que sí. */
  fresh?: number
  /** Las que no arrancaron: no se vuelven a poner. */
  bad?: string[]
}
const file = (install: string): string => join(install, "version.json")
export const which = (install: string): Which => JSON.parse(readFileSync(file(install), "utf8"))
export function choose(install: string, w: Which): void {
  writeFileSync(`${file(install)}.nuevo`, JSON.stringify(w, null, 2))
  renameSync(`${file(install)}.nuevo`, file(install))
}

function unzip(zip: string, into: string): Promise<void> {
  // El tar de Windows (10 en adelante) y el de macOS abren también los .zip
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar"
  return new Promise((ok, fail) => {
    const p = spawn(tar, ["-xf", zip, "-C", into], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true })
    let said = ""
    p.stderr.on("data", (d) => (said += d))
    p.once("error", fail)
    p.once("close", (code) => (code ? fail(new Error(said.trim().split("\n")[0] || `tar acabó con ${code}`)) : ok()))
  })
}

/** Baja `r`, la comprueba y la deja puesta para el próximo arranque. `told`: cuánto lleva, de 0 a 1. */
export async function bring(install: string, r: Release, told: (done: number) => void = () => {}): Promise<void> {
  if (newer(r.node, process.versions.node)) throw new KultureError("needs_installer", `La versión ${r.version} necesita un Node más nuevo (${r.node}) que el que trajo tu instalador (${process.versions.node}).`, { hint: "Vuelve a pasar el instalador de Kulture: pone los dos al día sin tocar tus proyectos." })
  const all = join(install, "versions"), home = join(all, r.version), zip = join(all, `.${r.version}.zip`), raw = join(all, `.${r.version}`)
  mkdirSync(all, { recursive: true })
  if (!existsSync(home)) {
    for (const x of [zip, raw]) rmSync(x, { recursive: true, force: true })
    try {
      const res = await fetch(address(r.file, r.version), { headers: { "User-Agent": "Kulture" }, signal: AbortSignal.timeout(30 * 60_000) })
      if (!res.ok || !res.body) throw new KultureError("offline", `No se ha podido bajar la versión ${r.version}: GitHub ha contestado ${res.status}.`, { hint: "Se volverá a probar solo." })
      const hash = createHash("sha256")
      let got = 0
      const weigh = new Transform({
        transform(chunk, _, next) {
          got += chunk.length
          if (got > r.size) return next(new KultureError("bad_update", "Lo que llega ocupa más de lo que se publicó.", { hint: "Kulture se queda como está." }))
          hash.update(chunk)
          told(got / r.size)
          next(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), weigh, createWriteStream(zip))
      if (got !== r.size || hash.digest("hex") !== r.sha256) throw new KultureError("bad_update", "Lo que ha llegado no es lo que se publicó.", { hint: "Puede ser un corte de la conexión: se volverá a probar solo. Kulture se queda como está." })
      mkdirSync(raw)
      await unzip(zip, raw)
      if (JSON.parse(readFileSync(join(raw, "package.json"), "utf8")).version !== r.version || !existsSync(join(raw, "src", "cli.ts"))) throw new KultureError("bad_update", "El paquete no trae lo que dice.", { hint: "Kulture se queda como está." })
      renameSync(raw, home)
    } finally {
      for (const x of [zip, raw]) rmSync(x, { recursive: true, force: true })
    }
  }
  const now = which(install)
  if (now.current !== r.version) choose(install, { ...now, current: r.version, previous: now.current, fresh: 1 })
}

/** Esta versión ha arrancado bien: ya es la buena, y sobran las anteriores a la de antes. */
export function settled(install: string, version: string): void {
  const now = which(install)
  // Arrancada a mano, o ya hay otra esperando: no le toca
  if (now.current !== version) return
  // El lanzador va con cada versión, y el que está puesto es el de la anterior
  const own = readFileSync(new URL("./kulture.mjs", import.meta.url), "utf8"), put = join(install, "kulture.mjs")
  if (readFileSync(put, "utf8") !== own) {
    writeFileSync(`${put}.nuevo`, own)
    renameSync(`${put}.nuevo`, put)
  }
  if (now.fresh) choose(install, { ...now, fresh: 0 })
  for (const f of readdirSync(join(install, "versions"))) if (f !== now.current && f !== now.previous) try { rmSync(join(install, "versions", f), { recursive: true, force: true }) } catch {
    // La tiene abierta otro programa: caerá en la próxima
  }
}
