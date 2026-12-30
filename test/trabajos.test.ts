// Varios Kulture abiertos a la vez: el visor de uno los encuentra, dice qué lleva cada uno, deja verlos y no deja tocarlos; y si uno se cierra, se espera a que vuelva.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

const place = mkdtempSync(join(tmpdir(), "kulture-abiertos-")), roots = [place]
process.env.KULTURE_OPEN = place
const { Kulture } = await import("../src/engine.ts"), { startServer } = await import("../src/server/http.ts"), { announce } = await import("../src/server/works.ts")
const open = new Set<{ close(): Promise<void> }>()
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
async function motor(port = 0): Promise<{ k: any; port: number; close(): Promise<void> }> {
  const root = mkdtempSync(join(tmpdir(), "kulture-trabajo-")), k = new Kulture(root), s = await startServer(k, port), leave = announce(s.port), x = { k, port: s.port, close: async () => { open.delete(x); leave(); await s.close(); await k.close() } }
  roots.push(root); open.add(x); return x
}
const get = (port: number, path: string, o: object = {}): Promise<Response> => fetch(`http://127.0.0.1:${port}${path}`, o)
const works = async (port: number): Promise<any[]> => (await (await get(port, "/api/works")).json()).works
const until = async (what: string, ok: () => Promise<boolean> | boolean): Promise<void> => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 100)) } assert.fail(what) }

test("desde un Kulture se ven los demás que hay abiertos, con lo que lleva cada uno, y solo se mira", async () => {
  const a = await motor(), b = await motor()
  b.k.do({ agent: "Ana", ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5 }] }); b.k.doc.name = "luna"; b.k.look({ agent: "Ana", size: 64 })
  const l = await works(a.port), w = l.find((x) => x.port === b.port); assert.equal(l[0].port, a.port); assert.equal(l[0].own, true)
  assert.equal(w.name, "luna"); assert.equal(w.objects, 1); assert.equal(w.open, true); assert.equal(w.own, false); assert.deepEqual(w.agents.map((x: any) => x.name), ["Ana"]); assert.ok(Date.now() - w.changed < 60e3)
  // Lo último que miró su IA, sin pedirle que calcule nada
  await until("sale su imagen", async () => (await get(a.port, `/api/works/${b.port}.png`)).status === 200)
  // Lo mismo que si se le preguntara a él
  const por = await (await get(a.port, `/trabajo/${b.port}/api/state`)).json(), suyo = await (await get(b.port, "/api/state")).json(); assert.deepEqual(por.objects, suyo.objects); assert.equal(por.document, "luna")
  const rev = suyo.objects[0].meshRev, [g1, g2] = await Promise.all([get(a.port, `/trabajo/${b.port}/api/geometry/bola?rev=${rev}`), get(b.port, `/api/geometry/bola?rev=${rev}`)]); assert.equal(g1.status, 200); assert.deepEqual(new Uint8Array(await g1.arrayBuffer()), new Uint8Array(await g2.arrayBuffer()))
  // Cambiarlo, no; ni sus ajustes, ni pasar por él a otro
  const post = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ops: [{ op: "object.delete", target: "bola" }] }) }
  for (const path of ["api/do", "api/io", "api/history", "api/session"]) assert.equal((await get(a.port, `/trabajo/${b.port}/${path}`, post)).status, 404, path)
  for (const path of ["api/app", "api/works", `trabajo/${a.port}/api/state`]) assert.equal((await get(a.port, `/trabajo/${b.port}/${path}`)).status, 404, path)
  assert.equal(b.k.doc.state.objects.has("bola"), true)
})
test("lo que no es un Kulture no se enseña ni se le pregunta nada", async () => {
  const a = await motor(), asked: string[] = [], otro = createServer((req, res) => { asked.push(req.url!); res.setHeader("Content-Type", "text/html"); res.end("<script>alert(1)</script>") })
  await new Promise<void>((r) => otro.listen(0, "127.0.0.1", r)); const port = (otro.address() as { port: number }).port
  writeFileSync(join(place, `${port}.json`), "{}"); assert.equal((await works(a.port)).some((w) => w.port === port), false); assert.equal((await get(a.port, `/trabajo/${port}/api/state`)).status, 404); assert.deepEqual([...new Set(asked)], ["/api/health"])
  otro.close(); rmSync(join(place, `${port}.json`))
})
/** Un Kulture de verdad, en su propio proceso: se cierra de golpe, como cuando una IA lo apaga. */
async function aparte(port: number): Promise<() => Promise<void>> {
  const root = mkdtempSync(join(tmpdir(), "kulture-aparte-")); roots.push(root)
  const p = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "serve", "--port", String(port), "--empty"], { env: { ...process.env, KULTURE_HOME: root, KULTURE_OPEN: place }, stdio: "ignore" }), end = once(p, "exit"), stop = async (): Promise<void> => { p.kill(); await end }
  open.add({ close: stop }); await until("arranca", async () => (await get(port, "/api/health").catch(() => null))?.status === 200); return stop
}
test("en directo a través de otro: si se cierra se dice, y al volver a abrirse sigue sin recargar", { timeout: 60_000 }, async () => {
  const a = await motor(), libre = createServer(); await new Promise<void>((r) => libre.listen(0, "127.0.0.1", r)); const at = (libre.address() as { port: number }).port; await new Promise((r) => libre.close(r))
  const cierra = await aparte(at); await until("se encuentra", async () => (await works(a.port)).some((w) => w.port === at))
  const stop = new AbortController(), r = await get(a.port, `/trabajo/${at}/events`, { signal: stop.signal }), seen: any[] = []
  void (async () => { let rest = ""; try { for await (const c of r.body as any) { rest += Buffer.from(c).toString("utf8"); const parts = rest.split("\n\n"); rest = parts.pop()!; for (const p of parts) if (p.trim().startsWith("data: ")) seen.push(JSON.parse(p.trim().slice(6))) } } catch { /* se corta al acabar */ } })()
  const haz = (): Promise<Response> => get(at, "/api/do", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "Ana", ops: [{ op: "mesh.box", name: "caja" }] }) })
  await until("llega", () => seen.some((e) => e.type === "back")); await haz(); await until("se ve lo que hace", () => seen.some((e) => e.type === "commit"))
  await cierra(); await until("se dice que se ha cerrado", () => seen.at(-1)?.type === "away"); await until("sale en pausa", async () => (await works(a.port)).find((x) => x.port === at)?.open === false); assert.equal((await get(a.port, `/trabajo/${at}/api/state`)).status, 503)
  const n = seen.length, otra = await aparte(at); await until("vuelve solo", () => seen.slice(n).some((e) => e.type === "back")); await haz(); await until("y se ve lo nuevo", () => seen.slice(n).some((e) => e.type === "commit")); stop.abort(); await otra()
})
