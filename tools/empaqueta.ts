// Prepara una versión para publicar:  node tools/empaqueta.ts <carpeta de salida> --node <node.exe> --key <llave privada.pem> --notes notas.txt
//
//   Kulture-Windows.zip      lo que se baja una persona: el instalador, con todo dentro
//   kulture-<versión>.zip    lo que se baja un Kulture ya instalado para ponerse al día
//   version.json             qué versión es, con la huella del paquete, firmado
//   install.ps1              el instalador de una línea para la consola (y el mismo como instalar.ps1)
// Las novedades en inglés, si las hay, en el mismo sitio que las otras: notas.en.txt
//
// Si algo de lo que va a salir casa con una expresión de --private (una por línea), no se hace: ahí van los nombres y rutas que no se publican.

import { execFileSync } from "node:child_process"
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { VERSION } from "../src/core/version.ts"
import { APP } from "../src/home.ts"
import { openRelease } from "../src/update/feed.ts"

const given = process.argv.slice(2), flag = (n: string): string | undefined => { const i = given.indexOf(`--${n}`); return i < 0 ? undefined : given[i + 1] }
const out = resolve(given[0] ?? ""), node = flag("node"), keyFile = flag("key"), notesFile = flag("notes"), secret = flag("private"), libs = resolve(flag("modules") ?? join(APP, "node_modules"))
if (!given[0] || !node || !keyFile || !notesFile) throw new Error("node tools/empaqueta.ts <salida> --node <node.exe> --key <privada.pem> --notes <notas.txt> [--private <palabras.txt>] [--modules <node_modules>]")
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), work = join(out, ".obra"), app = join(work, "app"), setup = join(work, "setup")
rmSync(work, { recursive: true, force: true })
mkdirSync(app, { recursive: true })

// ------------------------------------------------------------------ el programa
for (const x of ["src", "viewer", "AGENTS.md", "README.md", "LICENSE", "LICENCIAS.md", "package.json"]) cpSync(join(APP, x), join(app, x), { recursive: true })
cpSync(join(APP, "native", "bin", "win32-x64"), join(app, "native", "bin", "win32-x64"), { recursive: true })
cpSync(join(APP, "native", "LICENCIAS.txt"), join(app, "native", "LICENCIAS.txt"))
// De las librerías, lo que se usa: enteras ocupan cinco veces más
const LIBS: Record<string, string[]> = {
  three: ["LICENSE", "package.json", "build/three.module.js", "build/three.core.js", "examples/jsm/controls/OrbitControls.js", "examples/jsm/environments/RoomEnvironment.js"],
  "manifold-3d": ["LICENSE", "package.json", "manifold.js", "manifold.wasm"],
  webgpu: ["LICENSE.md", "package.json", "index.js", "dist/win32-x64"],
}
for (const [lib, files] of Object.entries(LIBS)) for (const f of files) cpSync(join(libs, lib, f), join(app, "node_modules", lib, f), { recursive: true })

// ------------------------------------------------------------------ nada que no deba salir
const words = secret ? readFileSync(secret, "utf8").split(/\r?\n/).filter((w) => w.trim()).map((w) => new RegExp(w.trim(), "i")) : []
function sweep(dir: string): void {
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue
    const full = join(f.parentPath, f.name), text = `${full.slice(dir.length)}\n${readFileSync(full, "latin1")}`, wide = text.replaceAll("\0", "")
    for (const w of words) if (w.test(text) || w.test(wide)) throw new Error(`${w} está en ${full}: no se publica.`)
  }
}
sweep(app)

const zip = (file: string, dir: string): void => { rmSync(file, { force: true }); execFileSync(tar, ["-a", "-cf", file, "-C", dir, "."]) }
const pack = `kulture-${VERSION}.zip`
zip(join(out, pack), app)

// ------------------------------------------------------------------ el instalador
mkdirSync(join(setup, "archivos"), { recursive: true })
const win = join(APP, "tools", "windows"), crlf = (t: string): string => t.replace(/\r?\n/g, "\r\n")
// PowerShell 5 lee los acentos solo si el archivo lleva su marca; el .bat, al revés, no la entiende
for (const f of ["instalar.ps1", "desinstalar.ps1"]) writeFileSync(join(setup, "archivos", f), `\uFEFF${crlf(readFileSync(join(win, f), "utf8"))}`)
writeFileSync(join(setup, "INSTALL.bat"), crlf(readFileSync(join(win, "INSTALL.bat"), "utf8")))
writeFileSync(join(setup, "README - LEEME.txt"), `\uFEFF${crlf(readFileSync(join(win, "LEEME.txt"), "utf8"))}`)
cpSync(node, join(setup, "archivos", "node.exe"))
cpSync(join(win, "NODE-LICENSE.txt"), join(setup, "archivos", "NODE-LICENSE.txt"))
cpSync(join(APP, "src", "update", "kulture.mjs"), join(setup, "archivos", "kulture.mjs"))
cpSync(join(APP, "viewer", "kulture.ico"), join(setup, "archivos", "kulture.ico"))
cpSync(join(out, pack), join(setup, "archivos", pack))
sweep(setup)
zip(join(out, "Kulture-Windows.zip"), setup)

// ------------------------------------------------------------------ lo que se anuncia
const data = readFileSync(join(out, pack)), key = createPrivateKey(readFileSync(keyFile)), notes = readFileSync(notesFile, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
const english = notesFile.replace(/\.txt$/, ".en.txt"), notesEn = existsSync(english) ? readFileSync(english, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : undefined
const release = JSON.stringify({ version: VERSION, file: pack, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), notes, notesEn, node: "24.0.0", date: new Date().toISOString().slice(0, 10) })
const sealed = JSON.stringify({ release, signature: sign(null, Buffer.from(release), key).toString("base64") })
// Con la llave que llevan dentro los Kulture ya instalados, o no les valdría
openRelease(sealed, createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64"))
openRelease(sealed)
writeFileSync(join(out, "version.json"), sealed)
const web = readFileSync(join(win, "web.ps1"), "utf8")
if (/[^\x00-\x7f]/.test(web)) throw new Error("web.ps1 solo puede llevar letras sin acento: se lee desde la red")
// Con los dos nombres: el primero es el que salió en la 0.7.0
for (const f of ["instalar.ps1", "install.ps1"]) writeFileSync(join(out, f), crlf(web))
rmSync(work, { recursive: true, force: true })
for (const f of readdirSync(out)) if (existsSync(join(out, f)) && statSync(join(out, f)).isFile()) console.log(`${(statSync(join(out, f)).size / 1e6).toFixed(1).padStart(7)} MB  ${f}`)
