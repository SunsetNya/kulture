// Kulture como programa instalado: que una versión nueva entre entera o no entre, que lo publicado por otro no cuele, que una que no arranca se retire sola, y
// que presentarse a las IAs de este equipo no estropee sus archivos.

import assert from "./asegura.ts"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { VERSION } from "../src/core/version.ts"
import { Kulture } from "../src/engine.ts"
import { APP } from "../src/home.ts"
import { startServer } from "../src/server/http.ts"
import { type Release, newer, openRelease } from "../src/update/feed.ts"
import { bring, settled, which } from "../src/update/install.ts"

const { publicKey, privateKey } = generateKeyPairSync("ed25519"), KEY = publicKey.export({ type: "spki", format: "der" }).toString("base64")
const seal = (r: object, key = privateKey): string => { const release = JSON.stringify(r); return JSON.stringify({ release, signature: sign(null, Buffer.from(release), key).toString("base64") }) }
const R: Release = { version: "9.0.0", file: "kulture-9.0.0.zip", size: 10, sha256: "a".repeat(64), notes: ["Algo"], node: "24.0.0", date: "2026-12-30" }

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "kulture-inst-"))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

test("solo vale lo que firma quien publica Kulture", () => {
  assert.deepEqual(openRelease(seal(R), KEY), R)
  const other = generateKeyPairSync("ed25519").privateKey
  assert.throws(() => openRelease(seal(R, other), KEY), /firma/)
  // Firmado, pero cambiado después
  assert.throws(() => openRelease(seal(R).replace("9.0.0", "9.0.1"), KEY), /firma/)
  assert.throws(() => openRelease(JSON.stringify({ release: JSON.stringify(R) }), KEY), /firma/)
  assert.throws(() => openRelease("<html>", KEY), /JSON/)
  // Con la llave de prueba no se entra en el Kulture de verdad
  assert.throws(() => openRelease(seal(R)), /firma/)
  // Los nombres acaban siendo carpetas
  for (const bad of [{ version: "../../x" }, { file: "../x.zip" }, { sha256: "" }, { size: 0 }]) assert.throws(() => openRelease(seal({ ...R, ...bad }), KEY), /incompleto/)
})
test("las versiones se comparan como números, no como letras", () => {
  assert.ok(newer("0.10.0", "0.9.9") && newer("1.0.0", "0.99.0") && newer("0.7.1", "0.7.0"))
  assert.ok(!newer("0.7.0", "0.7.0") && !newer("0.6.9", "0.7.0"))
})

/** Una instalación de mentira con una versión, y un sitio de donde bajar otra. */
async function place(t: { after(fn: () => void): void }, version = "9.0.0", says = version) {
  const dir = scratch(t), install = join(dir, "programa"), old = join(install, "versions", "0.1.0", "src"), raw = join(dir, "nueva")
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, "cli.ts"), "console.log('vieja', process.argv.slice(2).join(' '))")
  writeFileSync(join(install, "version.json"), JSON.stringify({ current: "0.1.0" }))
  cpSync(join(APP, "src", "update", "kulture.mjs"), join(install, "kulture.mjs"))
  mkdirSync(join(raw, "src"), { recursive: true })
  writeFileSync(join(raw, "package.json"), JSON.stringify({ version: says }))
  writeFileSync(join(raw, "src", "cli.ts"), "console.log('nueva', process.env.KULTURE_INSTALL ? 'instalada' : 'suelta')")
  const zip = join(dir, "p.zip"), tar = process.platform === "win32" ? join(process.env.SystemRoot!, "System32", "tar.exe") : "tar"
  execFileSync(tar, ["-a", "-cf", zip, "-C", raw, "."])
  const data = readFileSync(zip), server = createServer((_, res) => res.end(data))
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  t.after(() => void server.close())
  process.env.KULTURE_UPDATES = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  t.after(() => void delete process.env.KULTURE_UPDATES)
  const run = (...args: string[]): string => { const r = spawnSync(process.execPath, [join(install, "kulture.mjs"), ...args], { encoding: "utf8" }); return (r.stdout + r.stderr).trim() }
  return { install, run, r: { ...R, version, file: "p.zip", size: data.length, sha256: createHash("sha256").update(data).digest("hex") } }
}

test("una versión nueva entra entera, y la de antes se queda por si acaso", async (t) => {
  const { install, run, r } = await place(t), seen: number[] = []
  assert.match(run("help"), /^vieja help/)
  await bring(install, r, (d) => seen.push(d))
  assert.equal(seen.at(-1), 1)
  assert.deepEqual(which(install), { current: "9.0.0", previous: "0.1.0", fresh: 1 })
  assert.equal(run("help"), "nueva instalada")
  assert.deepEqual(readdirSync(join(install, "versions")).sort(), ["0.1.0", "9.0.0"])
  // Ya va: deja de estar a prueba, y solo sobra lo más viejo
  mkdirSync(join(install, "versions", "0.0.9"))
  settled(install, "9.0.0")
  assert.equal(which(install).fresh, 0)
  assert.deepEqual(readdirSync(join(install, "versions")).sort(), ["0.1.0", "9.0.0"])
})
test("un paquete cambiado, cortado o que no es lo que dice no se pone, y no deja restos", async (t) => {
  const { install, r } = await place(t)
  for (const bad of [{ sha256: "b".repeat(64) }, { size: r.size - 1 }, { size: r.size + 1 }]) await assert.rejects(bring(install, { ...r, ...bad }), { code: "bad_update" })
  const liar = await place(t, "9.0.0", "8.0.0")
  await assert.rejects(bring(liar.install, liar.r), /no trae lo que dice/)
  await assert.rejects(bring(install, { ...r, node: "99.0.0" }), { code: "needs_installer" })
  for (const i of [install, liar.install]) {
    assert.deepEqual(which(i), { current: "0.1.0" })
    assert.deepEqual(readdirSync(join(i, "versions")), ["0.1.0"])
  }
})
test("si la nueva no llega a arrancar, el lanzador vuelve a la de antes y no insiste", async (t) => {
  const { install, run, r } = await place(t)
  await bring(install, r)
  writeFileSync(join(install, "versions", "9.0.0", "src", "cli.ts"), "throw new Error('rota')")
  assert.match(run("serve", "--port", "1"), /^vieja serve --port 1$/, "a la primera, y con lo mismo que se le pidió")
  assert.deepEqual(which(install), { current: "0.1.0", fresh: 0, bad: ["9.0.0"] })
  assert.match(run("serve"), /^vieja serve/)
  // Una que sí atiende se queda, y el lanzador se retira
  await bring(install, { ...r, version: "9.0.0" })
  writeFileSync(join(install, "versions", "9.0.0", "src", "cli.ts"), `import { writeFileSync } from "node:fs"\nwriteFileSync(process.env.KULTURE_INSTALL + "/version.json", JSON.stringify({ current: "9.0.0", previous: "0.1.0", fresh: 0 }))\nsetTimeout(() => {}, 1500)`)
  assert.equal(run("serve"), "")
  assert.equal(which(install).current, "9.0.0")
  // Y si su carpeta desaparece, tampoco se queda sin Kulture
  await bring(install, r)
  rmSync(join(install, "versions", "9.0.0"), { recursive: true })
  assert.match(run("help"), /^vieja help/)
})

test("se presenta a las IAs del equipo sin tocar lo demás de sus archivos", (t) => {
  const home = scratch(t), roaming = join(home, "AppData", "Roaming"), at = (...p: string[]): string => join(home, ...p)
  const write = (text: string, ...p: string[]): void => { mkdirSync(join(at(...p), ".."), { recursive: true }); writeFileSync(at(...p), text) }
  const cursor = `{\n    "mcpServers": {\n        "otra": { "command": "x", "args": ["1"] }\n    },\n    "suyo": true\n}\n`
  const codex = `model = "gpt"\n\n[mcp_servers.blender]\ncommand = 'C:\\blender.exe'\nargs = ["a"]\n\n[mcp_servers.kulture]\ncommand = "viejo"\nargs = ["mcp"]\n\n[mcp_servers.kulture.env]\nX = "1"\n\n[features]\nweb = true\n`
  write(cursor, ".cursor", "mcp.json")
  write(codex, ".codex", "config.toml")
  write(`{ // comentario\n "mcpServers": {} }`, ".gemini", "settings.json")
  mkdirSync(join(roaming, "Claude"), { recursive: true })
  write("", ".config", "opencode", "opencode.json")
  // Sin la consola de Claude a mano, se edita su archivo
  write(`{"numStartups":3}`, ".claude.json")
  const env = { SystemRoot: process.env.SystemRoot, PATH: "", HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: at("AppData", "Local"), KULTURE_HOME: at("datos") }
  const go = (...args: string[]): Record<string, { state: string; trouble?: string }> => {
    const r = spawnSync(process.execPath, [join(APP, "src", "cli.ts"), "connect", ...args], { encoding: "utf8", env: env as NodeJS.ProcessEnv })
    assert.equal(r.status, 0, r.stderr)
    return Object.fromEntries(JSON.parse(r.stdout).agents.map((a: { id: string }) => [a.id, a]))
  }
  assert.equal(go("--list").codex.state, "old")
  assert.equal(readFileSync(at(".cursor", "mcp.json"), "utf8"), cursor, "mirar no escribe")

  const now = go()
  assert.deepEqual(Object.entries(now).map(([id, a]) => `${id} ${a.state}`).sort(), ["claude-code connected", "claude-desktop connected", "codex connected", "cursor connected", "gemini off", "opencode connected"])
  assert.match(now.gemini.trouble!, /no se ha tocado/)
  assert.match(readFileSync(at(".gemini", "settings.json"), "utf8"), /comentario/)
  const c = JSON.parse(readFileSync(at(".cursor", "mcp.json"), "utf8"))
  assert.deepEqual([c.mcpServers.otra, c.suyo], [{ command: "x", args: ["1"] }, true])
  assert.equal(c.mcpServers.kulture.command, process.execPath)
  assert.ok(existsSync(c.mcpServers.kulture.args[0]))
  assert.equal(JSON.parse(readFileSync(at(".claude.json"), "utf8")).numStartups, 3)
  const toml = readFileSync(at(".codex", "config.toml"), "utf8")
  assert.ok(toml.includes("[mcp_servers.blender]\ncommand = 'C:\\blender.exe'") && toml.includes("[features]\nweb = true") && !toml.includes("viejo") && !toml.includes("kulture.env"))
  assert.equal(toml.match(/\[mcp_servers\.kulture\]/g)!.length, 1)
  assert.equal(readFileSync(at(".codex", "config.toml.antes-de-kulture"), "utf8"), codex, "queda la copia de lo que había")

  // Claude de escritorio se ha mudado de carpeta, y deja la vieja con una marca: vale la nueva
  write("", "AppData", "Roaming", "Claude", ".user-data-left.claude_x")
  write(`{"mcpServers":{"suyo":{"command":"y"}}}`, "AppData", "Local", "Claude-Data", "claude_x", "claude_desktop_config.json")
  assert.equal(go("--list")["claude-desktop"].state, "off")
  assert.equal(go()["claude-desktop"].state, "connected")
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(at("AppData", "Local", "Claude-Data", "claude_x", "claude_desktop_config.json"), "utf8")).mcpServers), ["suyo", "kulture"])

  // Otra vez no cambia nada, y quitarlo lo deja como estaba
  go()
  assert.equal(readFileSync(at(".codex", "config.toml"), "utf8"), toml)
  const off = go("--remove")
  assert.ok(Object.values(off).every((a) => a.state === "off"))
  assert.deepEqual(JSON.parse(readFileSync(at(".cursor", "mcp.json"), "utf8")), JSON.parse(cursor))
  assert.ok(!readFileSync(at(".codex", "config.toml"), "utf8").includes("kulture"))
})

test("al volver tras cambiar de versión, lo que había sin guardar ya está cuando se contesta a la primera pregunta", async (t) => {
  // El de antes es otro programa, y ya se ha cerrado
  const root = scratch(t), url = (f: string): string => JSON.stringify(pathToFileURL(join(APP, "src", f)).href)
  const said = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const { Kulture } = await import(${url("engine.ts")}), { startServer } = await import(${url("server/http.ts")}), s = await startServer(new Kulture(${JSON.stringify(root)}), 0)
    await s.desk.do({ agent: "ia", ops: [{ op: "mesh.box", name: "mesa", size: [1, 1, 1] }] })
    await s.desk.diary.flush()
    console.log(s.desk.diary.dir)
    process.exit(0)`], { encoding: "utf8" })
  const id = basename(said.stdout.trim())
  assert.ok(id, said.stderr)
  const two = new Kulture(root), order: string[] = []
  const after = await startServer(two, 0, undefined, async (desk) => { await desk.io({ action: "recover", id, agent: "kulture" }); order.push("recuperado") })
  t.after(() => after.close())
  order.push("contesta")
  assert.deepEqual(order, ["recuperado", "contesta"])
  assert.equal((await (await fetch(`http://127.0.0.1:${after.port}/api/health`)).json()).objects, 1)
})

test("la versión es la misma en todas partes", () => {
  assert.equal(JSON.parse(readFileSync(join(APP, "package.json"), "utf8")).version, VERSION)
  assert.equal(JSON.parse(readFileSync(join(APP, "package-lock.json"), "utf8")).version, VERSION)
})
