// El lanzador de Kulture instalado. Es lo único que no cambia de sitio: los accesos directos, la consola y las IAs lo llaman a él, y él abre la versión que toca.
// La primera vez que arranca una recién puesta la vigila: si cae o no contesta, abre la de antes en ese momento. Tiene que entenderse solo: no puede usar nada de
// una versión.
//
//   node kulture.mjs mcp            el puente para las IAs
//   node kulture.mjs <orden> …      lo mismo que la consola (open, help, do, update, connect…)

import { spawn } from "node:child_process"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

/** Lo que se espera a que una versión nueva empiece a atender. */
const PATIENCE = 120_000
const self = fileURLToPath(import.meta.url), home = dirname(self), file = join(home, "version.json"), args = process.argv.slice(2)
const read = () => JSON.parse(readFileSync(file, "utf8"))
const put = (w) => {
  writeFileSync(`${file}.nuevo`, JSON.stringify(w, null, 2))
  renameSync(`${file}.nuevo`, file)
}
const there = (v) => !!v && existsSync(join(home, "versions", v, "src", "cli.ts"))
let which = read()

/** De vuelta a la anterior, y esta no se intenta más. */
function back() {
  which = { current: which.previous, fresh: 0, bad: [...new Set([...(which.bad ?? []), which.current])] }
  put(which)
}
/** Arranca la nueva aparte. true en cuanto atiende: el servidor pone entonces `fresh` a cero (install.ts). */
function tryOut() {
  return new Promise((ok) => {
    const trial = spawn(process.execPath, [self, ...args], { env: { ...process.env, KULTURE_TRIAL: "1" }, detached: true, stdio: "ignore", windowsHide: true })
    let watch, limit
    const end = (good) => {
      clearInterval(watch)
      clearTimeout(limit)
      if (!good) trial.kill()
      trial.unref()
      ok(good)
    }
    const fine = () => { const w = read(); return w.current === which.current && !w.fresh }
    watch = setInterval(() => fine() && end(true), 200)
    limit = setTimeout(() => end(fine()), PATIENCE)
    // Salir por las buenas también vale: el puerto podía estar ya ocupado
    trial.once("exit", (code) => end(code === 0 || fine()))
    trial.once("error", () => end(false))
  })
}

if (!there(which.current) && there(which.previous)) back()
let done = false
if (args[0] === "serve" && which.fresh && there(which.previous) && !process.env.KULTURE_TRIAL) {
  done = await tryOut()
  if (!done) back()
}
delete process.env.KULTURE_TRIAL
if (!done) {
  process.env.KULTURE_INSTALL = home
  await import(pathToFileURL(join(home, "versions", which.current, "src", ...(args[0] === "mcp" ? ["mcp", "server.ts"] : ["cli.ts"]))).href)
}
