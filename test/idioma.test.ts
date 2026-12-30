// El visor en español y en inglés: que todo lo que lee una persona tenga su traducción, y que el idioma sea el del ordenador (español, o inglés para los demás).

import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { tongueOf } from "../src/core/tongue.ts"
import { Kulture } from "../src/engine.ts"
import { startServer } from "../src/server/http.ts"
import { App } from "../src/update/app.ts"

const here = join(import.meta.dirname, ".."), read = (...p: string[]): string => readFileSync(join(here, ...p), "utf8")
const { EN, RULES } = (await import("../viewer/js/en.js" as string)) as { EN: Record<string, string>; RULES: [RegExp, string][] }

test("cada texto del visor está en los dos idiomas, y no sobra ninguno", () => {
  const html = read("viewer", "index.html"), used = new Set<string>()
  // La página: lo que se ve y lo que se lee al pasar por encima
  for (const [, s] of html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").matchAll(/>([^<]*[A-Za-zÁ-ú][^<]*)</g)) used.add(s.trim())
  for (const [, s] of html.matchAll(/\s(?:title|aria-label|placeholder|alt|content)="([^"]*[A-Za-zÁ-ú]{3,}[^"]*)"/g)) if (!/^width=|^dark$/.test(s)) used.add(s)
  for (const same of ["Kulture", "English", "Español", "Shift", ..."FWASDQE"]) used.delete(same)
  // Los módulos: tell`…` y say("…")
  const known = new Set(Object.keys(EN)), code = readdirSync(join(here, "viewer", "js")).filter((f) => !["en.js", "words.js"].includes(f)).map((f) => read("viewer", "js", f)).join("\n")
  for (let i = code.indexOf("tell`"); i >= 0; i = code.indexOf("tell`", i + 5)) {
    let key = "", holes = 0
    for (let j = i + 5; code[j] !== "`"; j++) if (code[j] === "$" && code[j + 1] === "{") {
      let deep = 1
      for (j += 2; deep; j++) deep += code[j] === "{" ? 1 : code[j] === "}" ? -1 : 0
      j--
      key += `{${holes++}}`
    } else key += code[j]
    used.add(key)
  }
  for (const [, inside] of code.matchAll(/\bsay\(((?:[^()"]|"[^"]*"|\([^()]*\))*)\)/g)) for (const [, s] of inside.matchAll(/"([^"]*[A-Za-zÁ-ú]{2,}[^"]*)"/g)) if (!/^(old|live|look|project|replay|ready|available|cancelled|component)$/.test(s)) used.add(s)
  // Lo escrito a pelo entre etiquetas no pasa por el diccionario: tiene que ir con say
  assert.deepEqual([...code.matchAll(/>([^<>${}`"'=]*[a-zá-ú]{3,}[^<>${}`"'=]*)<\//g)].map(([, s]) => s.trim()).filter((s) => s && !/^(Kulture)$/.test(s)), [], "texto suelto en un módulo")
  // Cómo se llama cada operación, tal como sale en la actividad
  for (const f of readdirSync(join(here, "src", "ops"))) for (const [, s] of read("src", "ops", f).matchAll(/^\s*label: "([^"]+)"/gm)) used.add(s)
  assert.deepEqual([...used].filter((s) => !known.has(s) && !RULES.some(([re]) => re.test(s))), [], "sin traducir")
  assert.deepEqual(Object.entries(EN).filter(([es, en]) => (es.match(/\{\d\}/g) ?? []).sort().join() !== (en.match(/\{\d\}/g) ?? []).sort().join()).map(([es]) => es), [], "con los mismos huecos")
})

test("varias operaciones seguidas también se dicen en inglés", () => {
  // `say` mira el idioma de la página al cargarse: aquí, una de mentira
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `globalThis.document = { documentElement: { lang: "en", querySelectorAll: () => [], classList: { add() {} } }, createTreeWalker: () => ({ nextNode: () => false }) }; globalThis.NodeFilter = {}
    const { say } = await import(${JSON.stringify(pathToFileURL(join(here, "viewer", "js", "words.js")).href)}); console.log(say("Crear caja, Crear esfera…"), "|", say("mesa, silla"))`], { encoding: "utf8" })
  assert.equal(run.stdout.trim(), `${EN["Crear caja"]}, ${EN["Crear esfera"]}… | mesa, silla`, run.stderr)
})

test("lo que escribe el motor con un nombre dentro también se dice en inglés", () => {
  const src = read("src", "engine.ts"), left = ["Sin guardar de antes: «mesa»", "Sin guardar de antes: «mesa» y 2 más", "Deshacer: Crear caja", "Volver a la entrada 3"].filter((s) => !RULES.some(([re]) => re.test(s)))
  for (const [, s] of src.matchAll(/type: "(?:file|history)"[^\n]*?label: `((?:[^`$]|\$\{(?:[^{}`]|`[^`]*`)*\})*)`/g)) {
    const made = s.replace(/\$\{files\.length\} \$\{[^}]*\}/, "3 imágenes").replace(/\$\{\w+\.length\}/g, "3").replace(/\$\{[^}]*\}(?=$| )/g, "x.png").replace(/\$\{[^}]*\}/g, "x")
    if (!RULES.some(([re]) => re.test(made))) left.push(made)
  }
  assert.deepEqual(left, [])
})

test("en español si el ordenador está en español; en cualquier otro, inglés", () => {
  for (const tag of ["es", "es-MX", "es-ES", "es_AR.UTF-8", "ES-es"]) assert.equal(tongueOf(tag), "es", tag)
  for (const tag of ["en-US", "fr-FR", "pt-BR", "ja", "est-EE", "C", "", undefined]) assert.equal(tongueOf(tag), "en", tag)
})

test("la página sale en el idioma elegido, y «auto» vuelve al del ordenador", async (t) => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), app = new App(k, null), s = await startServer(k, 0, app), at = `http://127.0.0.1:${s.port}`
  t.after(() => s.close())
  const page = async (): Promise<string> => /<html lang="(\w+)">/.exec(await (await fetch(`${at}/`)).text())![1]
  const order = async (language: string): Promise<any> => (await fetch(`${at}/api/app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "language", language }) })).json()
  const own = await page()
  assert.equal((await order("en")).tongue, "en")
  assert.equal(await page(), "en")
  await order("es")
  assert.equal(await page(), "es")
  assert.equal((await order("fr")).error.code, "bad_params")
  // Elegir idioma no toca lo demás que se haya elegido
  await app.order({ action: "auto", on: false })
  await order("auto")
  assert.deepEqual([await page(), app.auto], [own, false])
})
