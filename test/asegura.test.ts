// Que una prueba que falla no pueda llenar la memoria: lo grande no se escribe entero en el error, y todas las pruebas usan esas comprobaciones.
import { test } from "node:test"
import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import assert, { isBig } from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"

const broken = (f: () => void): Error & { actual: unknown; expected: unknown } => { try { f() } catch (e) { return e as any } return assert.fail("tenía que fallar") }

test("al fallar con un documento o una malla dentro, dice dónde está la diferencia y no los escribe", () => {
  const k = fresh(), ball = (radius: number) => ok(k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius, segments: 200, rings: 120 }] }))
  ball(1)
  const one = k.doc.state
  ball(1)
  const two = k.doc.state, a = one.objects.get("bola")!, b = two.objects.get("bola.2")!
  let looked = 0
  const trap = Object.defineProperty({ id: "x" }, "lista", { enumerable: true, get: () => (looked++, new Float64Array(1e6)) }), before = process.memoryUsage().rss
  for (const [f, what] of [
    [() => assert.equal(one, null), /no es el mismo: Object \(\d+\) y null/], [() => assert.equal(one, two, "ha cambiado"), /^ha cambiado · no es el mismo/], [() => assert.deepEqual(one, two), /objects: Map \(1\) y Map \(2\)/], [() => assert.deepEqual(a.mesh, { ...a.mesh }), /PolyMesh/], [() => assert.notEqual(a.mesh, a.mesh), /son iguales: PolyMesh/],
    [() => assert.notDeepEqual(a.mesh!.P, b.mesh!.P), /son iguales: Float64Array/], [() => assert.deepEqual(a.mesh!.P, a.mesh!.P.map((x, i) => (i === 70_000 ? x + 1 : x))), /^\[70000\]: /], [() => assert.equal(trap, null), /no es el mismo/],
  ] as [() => void, RegExp][]) {
    const e = broken(f)
    assert.ok(e.message.length < 300, `${e.message.length} letras`)
    assert.ok(what.test(e.message), e.message)
    assert.ok([e.actual, e.expected].every((x) => typeof x === "string" && x.length < 100), "el error se lleva el documento a cuestas")
  }
  assert.equal(looked, 0, "ha calculado lo que solo se calcula al mirarlo")
  assert.ok(process.memoryUsage().rss - before < 2e8)
})

test("lo demás contesta como siempre", () => {
  assert.equal(1, 1)
  assert.deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })
  assert.notEqual(0, -0)
  assert.match(broken(() => assert.deepEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] })).message, /strictly deep-equal[\s\S]*2[\s\S]*3/)
  assert.match(broken(() => assert.equal(3, 4, "tres no es cuatro")).message, /^tres no es cuatro/)
  assert.match(broken(() => assert(false, "no")).message, /^no$/)
  assert.throws(() => { throw new Error("vale") }, /vale/)
  assert.ok(!isBig({ a: new Float64Array(1000), b: "corto" }) && isBig(new Float64Array(10_000)) && isBig("x".repeat(1e6)))
})

test("ninguna prueba usa node:assert por su cuenta", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url)), own = readdirSync(dir).filter((f) => f.endsWith(".ts") && !/^asegura\./.test(f) && /from "(?:node:)?assert/.test(readFileSync(dir + f, "utf8")))
  assert.deepEqual(own, [], 'aquí se importa con: import assert from "./asegura.ts"')
})
