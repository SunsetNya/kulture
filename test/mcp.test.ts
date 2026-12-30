// El puente MCP de verdad: se arranca como lo arranca un agente y se le habla por la entrada estándar.

import { test } from "node:test"
import assert from "./asegura.ts"
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createInterface } from "node:readline"
import { Kulture } from "../src/engine.ts"
import { startServer } from "../src/server/http.ts"

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "mcp", "server.ts")

/** Lanza el puente contra un motor de prueba. `ask(method, params)` espera la respuesta. */
async function bridge(other?: { k: Kulture; port: number }) {
  const k = other?.k ?? new Kulture(mkdtempSync(join(tmpdir(), "kulture-mcp-")))
  const s = other ? null : await startServer(k, 0), port = other?.port ?? s!.port
  const child = spawn(process.execPath, [BRIDGE], { env: { ...process.env, KULTURE_PORT: String(port), KULTURE_AGENT: "" }, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.on("data", (d) => (stderr += d))
  const waiting = new Map<number, (v: any) => void>()
  createInterface({ input: child.stdout }).on("line", (l) => {
    const m = JSON.parse(l)
    waiting.get(m.id)?.(m)
  })
  let id = 0
  const ask = (method: string, params: unknown = {}) =>
    new Promise<any>((done, fail) => {
      const n = ++id
      waiting.set(n, done)
      child.once("exit", () => fail(new Error(`El puente se cerró: ${stderr.slice(0, 600)}`)))
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n")
    })
  return {
    k,
    port,
    ask,
    /** El agente se cierra: al puente se le acaba la entrada. */
    hangUp: () => new Promise((done) => (child.removeAllListeners("exit"), child.once("exit", done), child.stdin.end())),
    tool: (name: string, args: unknown = {}) => ask("tools/call", { name, arguments: args }).then((r) => r.result),
    close: async () => {
      child.removeAllListeners("exit")
      child.kill()
      if (!s) return
      s.close()
      await k.close()
    },
  }
}

test("MCP: el puente arranca, enseña sus herramientas y modela, mide y mira", async () => {
  const b = await bridge()
  try {
    const init = await b.ask("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Agente De Prueba" } })
    assert.equal(init.result.serverInfo.name, "kulture")
    const { tools } = (await b.ask("tools/list")).result
    assert.deepEqual(
      tools.map((t: any) => t.name),
      ["kulture_help", "kulture_do", "kulture_ask", "kulture_look", "kulture_history", "kulture_render", "kulture_io", "kulture_session"],
    )
    for (const t of tools) assert.ok(t.description.length > 40 && t.inputSchema.type === "object", t.name)
    // Lo que anuncian las herramientas es lo que el motor sabe hacer: ni falta una consulta ni sobra un tema
    const say = (name: string): any => tools.find((t: any) => t.name === name), words = (s: string): string[] => s.split(",").map((w) => w.trim()).sort(), wrongAsk = JSON.parse((await b.tool("kulture_ask", { what: "nada-de-esto" })).content[0].text), wrongTopic = JSON.parse((await b.tool("kulture_help", { topic: "nada-de-esto" })).content[0].text)
    assert.deepEqual([...say("kulture_ask").inputSchema.properties.what.enum].sort(), words(/debe ser una de: ([\w, ]+)/.exec(JSON.stringify(wrongAsk))![1]))
    assert.deepEqual(words(/o un tema \(([\w, ]+)\)/.exec(say("kulture_help").description)![1]), words(/Temas: ([\w, ]+)/.exec(JSON.stringify(wrongTopic))![1]))
    const help = JSON.parse((await b.tool("kulture_help")).content[0].text)
    assert.ok(help.families.mesh.length > 20)
    assert.deepEqual(words(/detalla una familia \(([\w, ]+)\)/.exec(say("kulture_help").description)![1]), Object.keys(help.families).sort())
    const done = JSON.parse((await b.tool("kulture_do", { ops: [{ op: "mesh.box", name: "caja", size: [1, 1, 1] }] })).content[0].text)
    assert.ok(done.ok)
    assert.equal(b.k.doc.state.objects.get("caja")!.by, "agente-de-prueba", "el agente sale del cliente MCP")
    const made = await b.tool("kulture_do", { script: 'for (const p of ring(3, 1)) mesh.sphere("bola", { radius: 0.2, at: p })\nreturn find("bola*").length', look: { size: 128, view: "top" } })
    assert.equal(made.content[0].type, "image", "la imagen llega con el guion")
    assert.equal(JSON.parse(made.content[1].text).value, 3)
    const wrong = await b.tool("kulture_do", { ops: [{ op: "mesh.bx" }] })
    assert.equal(wrong.isError, true)
    assert.match(wrong.content[0].text, /mesh\.box/)
    const scene = JSON.parse((await b.tool("kulture_ask", { what: "scene" })).content[0].text)
    assert.ok(JSON.stringify(scene).includes("caja"))
    const seen = await b.tool("kulture_look", { size: 128, view: "front" })
    assert.equal(seen.content[0].type, "image")
    assert.equal(Buffer.from(seen.content[0].data, "base64").readUInt32BE(16), 128, "ancho del PNG")
    const unknown = await b.tool("kulture_nada")
    assert.equal(unknown.isError, true)
  } finally {
    await b.close()
  }
})

test("MCP: dos programas iguales son dos agentes, lo reservado por uno lo respeta el otro y se suelta al cerrarse", async () => {
  const a = await bridge()
  const b = await bridge(a)
  try {
    for (const x of [a, b]) await x.ask("initialize", { clientInfo: { name: "claude-code" } })
    const read = (r: any) => JSON.parse(r.content.at(-1).text)
    assert.equal(read(await a.tool("kulture_do", { ops: [{ op: "mesh.box", name: "caja", size: [1, 1, 1] }] })).ok, true)
    assert.deepEqual(read(await a.tool("kulture_session", { reserve: "caja", why: "la tallo" })).reserved, ["caja"])
    const s = read(await b.tool("kulture_session", {}))
    assert.equal(s.agent, "claude-code-2")
    assert.deepEqual(s.others, [{ name: "claude-code", reserved: ["caja"], why: "la tallo" }])
    const move = { ops: [{ op: "object.transform", target: "caja", move: [0, 0, 1] }] }, no = await b.tool("kulture_do", move)
    assert.equal(no.isError, true)
    assert.equal(read(no).error.code, "reserved")
    await a.hangUp()
    assert.equal(read(await b.tool("kulture_do", move)).ok, true)
  } finally {
    await b.close()
    await a.close()
  }
})

test("MCP: una IA aparece en cuanto llama, aunque solo lea la ayuda; al presentarse lleva su nombre y no son dos; y al cerrarse, se va", async () => {
  const b = await bridge(), told: [string, boolean][] = [], off = b.k.on((e: any) => { if (e.type === "agent") told.push([e.agent.name, e.agent.here]) })
  const here = (): string[] => b.k.viewState().agents.filter((a: any) => a.here).map((a: any) => a.name)
  try {
    await b.ask("initialize", { clientInfo: { name: "claude-code" } })
    assert.deepEqual(here(), [], "abrir el programa no es usar Kulture")
    await b.tool("kulture_help")
    assert.deepEqual(here(), ["claude-code"])
    // Tal como lo hacen: con un motivo que no hacía falta
    const s = await b.tool("kulture_session", { agent: "Claude Brasa", why: "me presento" })
    assert.ok(!s.isError, s.content[0].text)
    assert.deepEqual(here(), ["Claude Brasa"])
    assert.deepEqual(told, [["claude-code", true], ["claude-code", false], ["Claude Brasa", true]], "al visor se le dice en el momento")
    await b.hangUp()
    assert.deepEqual([here(), told.at(-1)], [[], ["Claude Brasa", false]])
  } finally {
    off()
    await b.close()
  }
})

test("quien está por el puente sigue conectada aunque calle; quien se cae o deja de llamar, no", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), here = (): string[] => k.viewState().agents.filter((a: any) => a.here).map((a: any) => a.name), ago = (min: number): number => Date.now() - min * 60_000
  k.stillHere("callada")
  k.agent("suelta")
  k.agents.get("callada")!.lastSeen = ago(40)
  k.agents.get("suelta")!.lastSeen = ago(5)
  k.missing()
  assert.deepEqual(here(), ["callada", "suelta"])
  k.agents.get("callada")!.heard = ago(3)
  k.agents.get("suelta")!.lastSeen = ago(16)
  const gone: string[] = [], off = k.on((e: any) => { if (e.type === "agent") gone.push(`${e.agent.name} ${e.agent.here}`) })
  k.missing()
  k.missing()
  assert.deepEqual([here(), gone], [[], ["callada false", "suelta false"]], "se dice una vez")
  k.stillHere("callada")
  assert.deepEqual([here(), gone.at(-1)], [["callada"], "callada true"], "y si vuelve, también")
  off()
})
