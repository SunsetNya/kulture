// Seguridad y cuidado del trabajo: quién puede hablar con el motor, qué pueden hacer las expresiones `where`,
// dónde se escriben los archivos y que cambiar de documento no tire cambios sin guardar.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, existsSync, readdirSync } from "node:fs"
import { constants, getPriority, setPriority, tmpdir } from "node:os"
import { join } from "node:path"
import { request } from "node:http"
import { Kulture } from "../src/engine.ts"
import { startServer, rejectReason } from "../src/server/http.ts"
import * as prim from "../src/mesh/primitives.ts"
import { selectFaces, selectEdges } from "../src/mesh/select.ts"
import { compileWhere } from "../src/mesh/where.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const cube = () => prim.box([1, 1, 1])
const count = (mask: Uint8Array) => mask.reduce((a, b) => a + b, 0)

// ------------------------------------------------------------------ where

test("where: lo documentado sigue funcionando", () => {
  const m = cube()
  assert.equal(count(selectFaces(m, { where: "c.z > 0.4" })), 1)
  assert.equal(count(selectFaces(m, { where: "Math.abs(c.x) > 0.4" })), 2)
  assert.equal(count(selectFaces(m, { where: "abs(c.x) > 0.4 || n.z < -0.9" })), 3, "funciones sueltas")
  assert.equal(count(selectFaces(m, { where: 'region == "top" || region.startsWith("bot")' })), 2)
  assert.equal(count(selectFaces(m, { where: "!(n.z > 0.5) && !(n.z < -0.5)" })), 4)
  assert.equal(count(selectFaces(m, { where: "sides == 4 && area > 0.99 && i >= 0" })), 6)
  assert.equal(count(selectFaces(m, { where: "(c.z > 0 ? n.z : -n.z) > 0.9" })), 2, "condicional")
  assert.equal(count(selectFaces(m, { where: "hypot(c.x, c.y) < 0.1 && c.z ** 2 > 0.2 - 1e-9" })), 2)
  assert.equal(selectEdges(m, { where: "d.z > 0.9 && length > 0.5 && angle > 80" }).size, 4)
  assert.equal(selectEdges(m, { where: "m.z > 0.4 && cos(angle * PI / 180) < 0.1" }).size, 4)
})

test("where: no se puede salir del intérprete", () => {
  const m = cube()
  const g = globalThis as Record<string, unknown>
  delete g.__salio
  const ataques = [
    // el que funcionaba con el filtro anterior: una comilla escapada desplazaba el fin del texto
    "'\\',' + (globalThis.__salio = typeof process)//'\n",
    "process.exit()",
    "c.constructor",
    "c.__proto__",
    "region.constructor.constructor('return process')()",
    "Math.constructor",
    "this",
    "globalThis",
    "c.x; process",
    "[1].map(x => x)",
    "`${1}`",
    "c.x = 3",
    "region['length']",
  ]
  for (const expr of ataques) {
    assert.throws(() => selectFaces(m, { where: expr }), (e: any) => e.code === "bad_selection", expr)
  }
  assert.equal(g.__salio, undefined, "no se ejecutó nada")
})

test("where: los errores dicen qué falta y dónde", () => {
  const opts = { args: ["c", "n"], help: "ayuda", example: {} }
  assert.throws(() => compileWhere("c.z >", opts), /se acaba|acabó/)
  assert.throws(() => compileWhere("c.w > 0", opts), (e: any) => /Propiedad no permitida/.test(e.message) && /posición 3/.test(e.message))
  assert.throws(() => compileWhere("cz > 0", opts), (e: any) => /no permitido/.test(e.message) && /"c"/.test(e.message), "sugiere un nombre parecido")
  assert.throws(() => compileWhere("x".repeat(4001), opts), /demasiado larga/)
  assert.throws(() => selectFaces(cube(), { where: "c.z.x > 0" }), /falló en la cara/, "error en tiempo de evaluación")
})

// ------------------------------------------------------------------ servidor

test("servidor: solo atiende a localhost y a su propio visor", () => {
  const ok = (h: Record<string, string>, method = "POST") => rejectReason({ method, headers: h }, 7717)
  const json = { "content-type": "application/json" }
  assert.equal(ok({ host: "127.0.0.1:7717", ...json }), null, "un agente (sin Origin)")
  assert.equal(ok({ host: "localhost:7717", origin: "http://localhost:7717", ...json }), null, "el visor")
  assert.equal(ok({ host: "localhost:7717" }, "GET"), null, "GET del visor sin Origin")
  assert.match(ok({ host: "localhost:7717", origin: "https://ejemplo.invalid", ...json })!, /Origen no permitido/)
  assert.match(ok({ host: "localhost:7717", origin: "http://localhost:9999", ...json })!, /Origen no permitido/, "otro puerto es otra web")
  assert.match(ok({ host: "localhost:7717", origin: "null", ...json })!, /Origen no permitido/)
  assert.match(ok({ host: "ejemplo.invalid:7717", ...json })!, /Host no permitido/, "DNS rebinding")
  assert.match(ok({ host: "localhost:7717", "content-type": "text/plain" })!, /JSON/, "formulario o fetch simple de otra web")
  assert.match(ok({ ...json })!, /Host no permitido/)
})

test("servidor: una web ajena no puede crear objetos", async () => {
  const k = fresh()
  const s = await startServer(k, 0)
  const post = (headers: Record<string, string>) =>
    new Promise<number>((done, fail) => {
      const r = request({ host: "127.0.0.1", port: s.port, path: "/api/do", method: "POST", headers }, (res) => {
        res.resume()
        res.on("end", () => done(res.statusCode!))
      })
      r.on("error", fail)
      r.end(JSON.stringify({ ops: [{ op: "mesh.box", name: "intruso", size: 1 }] }))
    })
  try {
    assert.equal(await post({ "Content-Type": "text/plain", Origin: "https://ejemplo.invalid" }), 403)
    assert.equal(await post({ "Content-Type": "application/json", Origin: "https://ejemplo.invalid" }), 403)
    assert.equal(await post({ "Content-Type": "application/json", Host: "ejemplo.invalid" }), 403)
    assert.equal(k.doc.state.objects.size, 0)
    assert.equal(await post({ "Content-Type": "application/json" }), 200, "un agente local sí")
    assert.deepEqual([...k.doc.state.objects.keys()], ["intruso"])
  } finally {
    s.close()
  }
})

// ------------------------------------------------------------------ archivos

test("archivos: siempre dentro de proyectos/", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "caja", size: 0.1 }] })
  const out = k.io({ action: "export", format: "stl", file: "exportes/caja.stl" }) as any
  assert.ok(out.file.startsWith(join(k.root, "proyectos")))
  const absDentro = k.io({ action: "save", file: join(k.root, "proyectos", "dentro.kulture.json") }) as any
  assert.ok(existsSync(absDentro.file), "una ruta absoluta dentro de proyectos/ vale")
  for (const file of ["../fuera.glb", "exportes/../../fuera.glb", join(k.root, "fuera.glb"), join(tmpdir(), "fuera.glb")])
    assert.throws(() => k.io({ action: "export", format: "glb", file }), (e: any) => e.code === "bad_path", file)
  assert.throws(() => k.io({ action: "open", file: "../../algo.kulture.json" }), (e: any) => e.code === "bad_path")
  assert.equal(existsSync(join(k.root, "fuera.glb")), false)
})

test("new y open no tiran cambios sin guardar", () => {
  const k = fresh()
  assert.equal((k.io({ action: "new" }) as any).ok, true, "un documento vacío se puede sustituir")
  k.do({ label: "Caja", ops: [{ op: "mesh.box", name: "caja", size: 0.1 }] })
  assert.throws(() => k.io({ action: "new", agent: "otro" }), (e: any) => e.code === "unsaved" && e.details.example.force === true)
  assert.equal(k.doc.state.objects.size, 1, "el documento sigue ahí")

  // Deshacer hasta lo guardado también cuenta como «sin cambios»
  k.history({ action: "undo" })
  assert.equal(k.doc.isDirty(), false)
  k.history({ action: "redo" })

  // Con force se guarda una copia y se sigue
  const r = k.io({ action: "new", force: true }) as any
  assert.ok(r.autosaved && existsSync(r.autosaved), "copia de seguridad")
  assert.equal(k.doc.state.objects.size, 0)
  const back = k.io({ action: "open", file: `autoguardado/${readdirSync(join(k.root, "proyectos", "autoguardado"))[0]}` }) as any
  assert.equal(back.objects, 1, "la copia se puede abrir")

  // Guardar deja el documento limpio
  k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.1 }] })
  k.io({ action: "save", file: "limpio.kulture.json" })
  assert.equal(k.doc.isDirty(), false)
  assert.equal((k.io({ action: "open", file: "limpio.kulture.json" }) as any).ok, true)
})

test("mientras trabaja de fondo, Kulture va por debajo de los programas de quien está delante", async () => {
  const { stepAside } = await import("../src/core/manners.ts"), { PRIORITY_NORMAL, PRIORITY_BELOW_NORMAL } = constants.priority, was = getPriority()
  try { setPriority(PRIORITY_NORMAL) } catch { return } // sin permiso para subirla no hay nada que mirar
  if (getPriority() !== PRIORITY_NORMAL) return
  const k = fresh(), { close } = await startServer(k, 0)
  assert.equal(getPriority(), PRIORITY_BELOW_NORMAL)
  await close()
  await k.close()
  setPriority(PRIORITY_NORMAL)
  process.env.KULTURE_PRIORITY = "normal"
  stepAside()
  assert.equal(getPriority(), PRIORITY_NORMAL, "y se puede evitar")
  delete process.env.KULTURE_PRIORITY
  setPriority(was)
})
