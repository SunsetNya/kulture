// La vista del visor con la luz de verdad (src/render/live.ts): encuadra como el render, no deja rastro y no le quita el sitio a nadie.

import { test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Gaze } from "../src/core/gaze.ts"
import { Kulture } from "../src/engine.ts"
import { readImage } from "../src/io/image.ts"
import { startServer } from "../src/server/http.ts"

const eye: [number, number, number] = [2, -3, 1.6], aim: [number, number, number] = [0, 0, 0.4], W = 96, H = 72
/** Un objetivo de 50 mm en una imagen de 4:3. */
const gaze: Gaze = { eye, aim, tan: 18 / 50 / (W / H), width: W, height: H, shift: [0, 0], samples: 24 }
function scene(): Kulture {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-vivo-")))
  const r = k.do({ ops: [
    { op: "material.create", name: "rojo", color: "#c02010" }, { op: "mesh.box", name: "caja", size: [0.8, 0.8, 0.8], at: [0, 0, 0.4], material: "rojo" }, { op: "mesh.sphere", name: "bola", radius: 0.3, at: [0.8, 0.2, 0.3] },
    { op: "camera.create", name: "cam", at: eye, lookAt: aim, lens: 50 }, { op: "scene.set", exposure: 0 },
  ] })
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
/** Cuánto se separan dos imágenes de media, de 0 a 255, con la segunda corrida `dx` puntos. */
function apart(a: Uint8Array, b: Uint8Array, ca: number, cb: number, dx = 0): number {
  let s = 0, n = 0
  for (let y = 0; y < H; y++) for (let x = Math.max(0, dx); x < Math.min(W, W + dx); x++) for (let c = 0; c < 3; c++, n++) s += Math.abs(a[(y * W + x) * ca + c]! - b[(y * W + x - dx) * cb + c]!)
  return s / n
}

test("se ve lo mismo que en el render hecho desde ahí, y con el centro apartado, lo mismo corrido", async (t) => {
  const k = scene()
  t.after(() => k.close())
  const shot = (await k.live(gaze))!, side = (await k.live({ ...gaze, shift: [12, 0] }))!
  assert.equal(shot.rgba.length, W * H * 4)
  const from = await k.render({ camera: "cam", width: W, aspect: W / H, samples: 24, wait: true }), image = readImage(from.png, "render"), px = image.data as Uint8Array
  assert.ok(apart(shot.rgba, px, 4, image.channels) < 4, `como el render: ${apart(shot.rgba, px, 4, image.channels)}`)
  assert.ok(apart(side.rgba, shot.rgba, 4, 4, 12) < 4, `corrido 12 puntos: ${apart(side.rgba, shot.rgba, 4, 4, 12)}`)
  assert.ok(apart(side.rgba, shot.rgba, 4, 4) > 8, "y no es la misma sin correr")
  // Al cambiar la escena no se queda con la de antes
  k.do({ ops: [{ op: "object.delete", target: "caja" }] })
  assert.ok(apart((await k.live(gaze))!.rgba, shot.rgba, 4, 4) > 8, "sin la caja, otra imagen")
})

test("no cuenta como render ni deja archivo, y si una IA tiene uno en marcha, ese va primero", async (t) => {
  const k = scene(), heard: string[] = []
  t.after(() => k.close())
  k.on((e) => heard.push(e.type))
  assert.ok(await k.live(gaze))
  assert.equal(k.lastRender, null)
  assert.deepEqual(heard.filter((x) => x === "render" || x === "file"), [])
  const renders = join(k.root, "proyectos", "renders")
  assert.ok(!existsSync(renders) || !readdirSync(renders).length)
  const { job } = await k.render({ width: 640, samples: 2000, wait: 0 })
  assert.equal(await k.live(gaze), null, "con otro en marcha, nada")
  assert.equal((await k.render({ job, wait: 0 })).status, "running", "y el suyo sigue")
  await k.render({ job, cancel: true })
})

test("por la red: los puntos tal cual, y nada para una página de internet", async (t) => {
  const k = scene(), s = await startServer(k, 0)
  t.after(async () => (await s.close(), k.close()))
  const ask = (q: string, headers: Record<string, string> = {}, to = ""): Promise<{ status: number; body: Buffer; size: unknown }> => new Promise((done, fail) => {
    request({ host: "127.0.0.1", port: s.port, path: `${to}/api/live?${q}`, headers }, (res) => {
      const parts: Buffer[] = []
      res.on("data", (d) => parts.push(d)).on("end", () => done({ status: res.statusCode!, body: Buffer.concat(parts), size: res.headers["x-kulture-size"] }))
    }).on("error", fail).end()
  })
  const q = `eye=${eye}&aim=${aim}&tan=0.27&size=${W},${H}&samples=2`, ok = await ask(q)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.length, W * H * 4)
  assert.equal(ok.size, `${W},${H}`)
  for (const to of ["", "/trabajo/7777"]) assert.equal((await ask(q, { "sec-fetch-site": "cross-site" }, to)).status, 403, `desde fuera${to}`)
  for (const bad of ["", q.replace("tan=0.27", "tan=0"), q.replace(`size=${W},${H}`, "size=90000,90000"), q.replace("samples=2", "samples=9999"), q.replace(`aim=${aim}`, `aim=${eye}`)]) {
    // Un encargo mal escrito se contesta como los demás: con lo que falla, y no con una imagen
    const no = await ask(bad)
    assert.equal(no.size, undefined, bad || "sin nada")
    assert.equal(JSON.parse(String(no.body)).error.code, "bad_params", bad || "sin nada")
  }
})

test("sin tarjeta gráfica no pone el procesador a tope: dice que no puede", () => {
  const code = `import { Kulture } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "engine.ts")).href)}
    const k = new Kulture(${JSON.stringify(mkdtempSync(join(tmpdir(), "kulture-vivo-")))}); k.do({ ops: [{ op: "mesh.box", name: "caja" }] })
    const g = ${JSON.stringify(gaze)}
    console.log(await k.live({ ...g, width: 640, height: 480 }).then(() => "la hace", (e) => e.code), !!(await k.live(g))); await k.close()`
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, KULTURE_GPU: "off" } })
  assert.equal(run.stdout.trim(), "unsupported true", run.stderr)
})
