// Soltar un hilo no puede tirar el programa, haga lo que haga el hilo y se le suelte como se le suelte.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stripTypeScriptTypes } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dismiss, hire } from "../src/core/threads.ts"
import { deflateSync, inflateSync } from "../src/core/zip.ts"

const dir = mkdtempSync(join(tmpdir(), "kulture-soltar-")), SRC = fileURLToPath(new URL("../src/", import.meta.url)), from = (f: string): string => pathToFileURL(join(SRC, f)).href
after(() => rmSync(dir, { recursive: true, force: true }))
const file = (name: string, text: string): string => (writeFileSync(join(dir, name), text), join(dir, name))
/** Lo que dice el hilo, una vez. */
const says = (w: ReturnType<typeof hire>): Promise<any> => new Promise((ok, fail) => (w.once("message", ok), w.once("error", fail), w.ref()))

const HAND = pathToFileURL(file("mano.mjs", `
  import { parentPort } from "node:worker_threads"
  import { writeFileSync } from "node:fs"
  const { attend, given, hire, over } = await import(${JSON.stringify(from("core/threads.ts"))}), Z = await import(${JSON.stringify(from("core/zip.ts"))})
  const { how, out } = given(), b = new Uint8Array(12), say = () => parentPort.postMessage("ya")
  if (how === "carga") {
    // Avisa en cuanto Manifold está listo: detrás, y de un tirón, va todo lo que lo esperaba
    const was = WebAssembly.instantiate
    WebAssembly.instantiate = async (...a) => { const r = await was.apply(WebAssembly, a); say(); return r }
    await import(${JSON.stringify(from("engine.ts"))})
    attend(() => {})
  }
  if (how === "comprime") { say(); for (;;) Z.inflateSync(Z.deflateSync(b)) }
  if (how === "luego") { say(); for (;;) await Promise.all([Z.gzip(b), Z.zstdCompress(new Uint8Array(3e5)), Z.zstdDecompress(Z.zstdCompressSync(b))]) }
  if (how === "calcula") { say(); for (let x = 1; ; x = (x * 16807) % 2147483647); }
  if (how === "encargado") { const w = hire(new URL(import.meta.url), { how: "comprime" }); w.once("message", say); attend(() => {}) }
  if (how === "atiende") { attend(async (ms) => { if (!ms) return say(); for (const t = Date.now(); Date.now() - t < ms; ); await null; writeFileSync(out + ms, "entero") }); say() }
`))
const PROGRAM = file("programa.mjs", `
  const { dismiss, hire } = await import(${JSON.stringify(from("core/threads.ts"))}), { deflateSync } = await import(${JSON.stringify(from("core/zip.ts"))}), [how, end] = process.argv.slice(2)
  const busy = setInterval(() => deflateSync(new Uint8Array(100)), 3), wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
  await Promise.all(Array.from({ length: how === "carga" ? 3 : 6 }, async () => { const w = hire(new URL(${JSON.stringify(HAND.href)}), { how }); await new Promise((ok) => w.once("message", ok)); await wait(Math.random() * 40); if (end === "suelta") await dismiss(w) }))
  clearInterval(busy)
  console.log("vivo")
  if (end === "sale") process.exit(0)
`)

test("seis hilos que no paran de comprimir: se les suelte, se salga o se acabe el programa, nadie se cae", async () => {
  // Sin la compuerta se cae una de cada cuatro veces
  const jobs = ["comprime", "luego", "encargado"].flatMap((how) => ["suelta", "sale", "acaba"].flatMap((end) => Array.from({ length: how === "comprime" ? 5 : 2 }, () => [how, end]))), bad: string[] = []
  const run = ([how, end]: string[]): Promise<void> => new Promise((ok) => {
    const p = spawn(process.execPath, [PROGRAM, how, end], { stdio: ["ignore", "pipe", "pipe"] }), late = setTimeout(() => p.kill(), 30_000)
    let out = "", err = ""
    p.stdout.on("data", (d) => (out += d))
    p.stderr.on("data", (d) => (err += d))
    p.on("close", (code) => { clearTimeout(late); if (code !== 0 || !out.includes("vivo")) bad.push(`${how}, ${end}: ${code} ${err.trim().split("\n")[0]}`); ok() })
  })
  await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.pop()); ) await run(j) }))
  assert.deepEqual(bad, [])
})

test("tampoco se cae si se acaba mientras un hilo termina de cargar el motor", async () => {
  // Sin protegerlo se cae una de cada diez veces: V8 no aguanta que corten a un hilo que está ejecutando los módulos que esperaban a uno con `await`
  const bad: string[] = [], run = (end: string): Promise<void> => new Promise((ok) => {
    const p = spawn(process.execPath, [PROGRAM, "carga", end], { stdio: ["ignore", "pipe", "pipe"] }), late = setTimeout(() => p.kill(), 60_000)
    let err = ""
    p.stderr.on("data", (d) => (err += d))
    p.on("close", (code) => { clearTimeout(late); if (code !== 0) bad.push(`${end}: ${code} ${/Check failed.*/.exec(err)?.[0] ?? err.trim().split("\n")[0]}`); ok() })
  }), jobs = Array.from({ length: 24 }, (_, i) => (i % 6 ? "sale" : "acaba"))
  await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.pop()); ) await run(j) }))
  assert.deepEqual(bad, [])
})

test("cada hilo nace limpio: recoge antes de cargar su programa, y los que esperan en la raíz avisan", async () => {
  // Que traiga `gc` es lo que deja destruir a tiempo el envoltorio con el que nace (core/cradle.ts). Medido con un depurador: sin esto, una de cada cuatro salidas escribía en memoria soltada
  const w = hire(pathToFileURL(file("limpio.mjs", `import { parentPort } from "node:worker_threads"; parentPort.postMessage(typeof gc)`)))
  assert.equal(await says(w), "function")
  const cradle = readFileSync(join(SRC, "core/cradle.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "")
  assert.ok(cradle.indexOf("collect?.()") > 0 && cradle.indexOf("collect?.()") < cradle.indexOf("void import("), "primero recoge")
  // Un módulo con `await` en la raíz no compila como función corriente. Al acabar de esperar tiene que llamar a wholeTurn
  const waits = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replaceAll("\\", "/")).filter((f) => {
    const js = stripTypeScriptTypes(readFileSync(join(SRC, f), "utf8")).replace(/^\s*import\s(?!\()[^\n]*$/gm, "").replace(/import\.meta/g, "({})").replace(/^export\s+(\{[^}]*\}|\*)[^\n]*$/gm, "").replace(/^export\s+(default\s+)?/gm, "")
    try { new Function(js); return false } catch (e) { return /await/.test((e as Error).message) }
  })
  assert.deepEqual(waits, ["mesh/manifold.ts"])
  assert.match(readFileSync(join(SRC, "mesh/manifold.ts"), "utf8"), /^wholeTurn\(\)$/m)
})

test("a quien está con algo se le deja acabar, no empieza nada más, y el que no acaba nunca se va igual", async () => {
  const out = join(dir, "hecho-"), w = hire(HAND, { how: "atiende", out })
  let code: number | null = null
  w.once("exit", (c) => (code = c))
  await says(w)
  // Uno en la mano y otros dos esperando
  for (const ms of [300, 301, 302]) w.postMessage(ms)
  await new Promise((r) => setTimeout(r, 100))
  await Promise.all([dismiss(w), dismiss(w)])
  assert.equal(code, 0, "se ha ido por su pie")
  assert.equal(readFileSync(`${out}300`, "utf8"), "entero")
  assert.deepEqual([existsSync(`${out}301`), existsSync(`${out}302`)], [false, false])
  // Sin nada que hacer, se va enseguida
  const idle = hire(HAND, { how: "atiende", out }), t = performance.now()
  await says(idle)
  const told = performance.now()
  await dismiss(idle)
  assert.ok(performance.now() - told < 1000, `${performance.now() - told} ms (${told - t} en arrancar)`)
  // Y con una cuenta sin fin, a los dos segundos
  const endless = hire(HAND, { how: "calcula" })
  await says(endless)
  const asked = performance.now()
  await dismiss(endless)
  assert.ok(performance.now() - asked < 8000)
  assert.equal(endless.threadId, -1)
})

test("un hilo que se va con otro a su cargo no deja la compuerta cerrada", async () => {
  const w = hire(HAND, { how: "encargado" })
  await says(w)
  await dismiss(w)
  const t = performance.now()
  assert.equal(inflateSync(deflateSync(new Uint8Array(1000).fill(7)))[999], 7)
  assert.ok(performance.now() - t < 500, "sin esperar a nadie")
})

test("en el motor hay una sola manera de cortar un hilo y una sola puerta a zlib", () => {
  const all = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replaceAll("\\", "/")), having = (what: RegExp): string[] => all.filter((f) => what.test(readFileSync(join(SRC, f), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""))).sort()
  assert.deepEqual(having(/\.terminate\(/), ["core/threads.ts"])
  assert.deepEqual(having(/["']node:zlib["']/), ["core/zip.ts"])
  // Todos nacen en `born`: los del corro (side/pool.ts), que se van solos, también
  assert.deepEqual(having(/new Worker\(/), ["core/threads.ts"])
  // Un hilo que usa node:vm deja envoltorios que Node destruye tarde al desmontarlo (core/cradle.ts). En manners.ts solo se llega a él en el hilo principal
  assert.deepEqual(having(/["'](node:)?vm["']/), ["core/manners.ts"])
})
