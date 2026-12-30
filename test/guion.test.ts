// Guiones: el lenguaje (comparado con JavaScript de verdad), sus fallos, sus límites y lo que hacen en la escena.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { worldBox, worldMatrix } from "../src/core/doc.ts"
import { allOps } from "../src/core/ops.ts"
import { m4 } from "../src/math/vec.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-guion-")))
const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} ≠ ${b}`)
const value = (script: string, args?: unknown): any => {
  const r = fresh().do({ script, args }) as any
  assert.ok(r.ok, `${JSON.stringify(r.error)}\n${script}`)
  return r.value
}
const failure = (script: string, k = fresh()): any => {
  const r = k.do({ script }) as any
  assert.equal(r.ok, false, `debería fallar: ${script}`)
  return r.error
}

test("guion: lo que calcula es lo que calcula JavaScript", () => {
  const programs = [
    "return 1 + 2 * 3 ** 2 - 8 / 4 % 3",
    "return 2 ** 3 ** 2",
    "return [1, 2, 3].map(x => x * 2).filter((x, i) => i > 0).reduce((a, b) => a + b, 10)",
    "const { a, b: { c = 5, ...resto }, ...mas } = { a: 1, b: { d: 2, e: 3 }, f: 4 }\nreturn [a, c, resto, mas]",
    "const [x, , y = 7, ...z] = [1, 2, undefined, 4, 5]\nreturn { x, y, z }",
    "let s = 0\nfor (let i = 0; i < 10; i++) { if (i === 3) continue; if (i > 7) break; s += i }\nreturn s",
    "const fs = []\nfor (let i = 0; i < 3; i++) fs.push(() => i * 10)\nreturn fs.map(f => f())",
    "const fs = []\nfor (const i of [1, 2, 3]) fs.push(() => i * 10)\nreturn fs.map(f => f())",
    "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }\nreturn fib(15)",
    "const cuenta = () => { let n = 0; return () => ++n }\nconst a = cuenta(), b = cuenta()\na(); a()\nreturn [a(), b()]",
    "let a = 1, b = 2;\n[a, b] = [b, a]\nreturn [a, b]",
    "const o = { a: { b: [1, 2] } }\no.a.c = o.a?.b[1] + (o.x?.y.z ?? 5)\nreturn o",
    "let n = 0\nwhile (true) { n += 2; if (n > 9) break }\ndo { n-- } while (n > 5)\nreturn n",
    "const t = `a${1 + 1}b${`c${3}`}`\nreturn t.toUpperCase().split('B').join('-').padStart(8, '*')",
    "const r = []\nfor (const [k, v] of Object.entries({ x: 1, y: 2 })) r.push(k + v)\nfor (const k in { p: 1, q: 2 }) r.push(k)\nreturn r",
    "const f = (a, b = a * 2, ...c) => a + b + c.length\nreturn [f(1), f(1, 1), f(1, 1, 1, 1), f(...[2, 3])]",
    "const f = (x) => { switch (x) { case 1: return 'uno'; case 2: case 3: { const y = x * 2; return y } default: return 'otro' } }\nreturn [1, 2, 3, 4].map(f)",
    "let r = ''\nswitch (2) { case 1: r += 'a'; case 2: r += 'b'; case 3: r += 'c'; break; default: r += 'd' }\nreturn r",
    "return [3, 1, 2].sort((a, b) => b - a).concat([9], 8).slice(1).reverse()",
    "return Array.from({ length: 4 }, (_, i) => i * i)",
    "const n = new Array(3).fill(0)\nn[1] = 5\nn.push(1, 2)\nreturn [n, n.length, n.indexOf(5), n.includes(7)]",
    "return [typeof 1, typeof 'a', typeof undefined, typeof (() => 1), !0, !!'', -(-3), +true]",
    "return [null ?? 1, 0 || 2, 0 ?? 3, 1 && 4, '' || 'x']",
    "let a = null, b = 0, c = 3\na ??= 1; b ||= 2; c &&= 4\nreturn [a, b, c]",
    "let i = 5\nconst a = i++ + ++i, b = i--\nreturn [a, b, i]",
    "return [1 < 2, 'a' < 'b', 3 >= 3, 1 === 1, 1 !== 2, 'x' in { x: 1 }]",
    "return [7 & 3, 4 | 1, 6 ^ 2, 1 << 4, -16 >> 2, ~5]",
    "return [0x1f, 1e-3, .5, 1_000, 5., 'a\\n\\u00f1\\x41']",
    "return arriba(2)\nfunction arriba(x) { return x + abajo }\nvar abajo",
    "const o = { suma(a, b) { return a + b }, 'con guion': 1, [`k${1}`]: 2, 3: 4 }\nreturn [o.suma(1, 2), o['con guion'], o.k1, o[3]]",
    "return [[1, [2, [3]]].flat(), [1, 2].flatMap(x => [x, x]), [1, 2, 3].find(x => x > 1), [..'añ', ...[1]].length]".replace("[..'añ'", "[...'añ'"),
    "return (((a) => a)(3)) + (function (b) { return b })(4)",
    "if (false) return 1\nelse if (0) return 2\nelse { return 3 }",
    "const a = [1, 2]\nconst b = a\nb.push(3)\nreturn a.length",
    "return Object.fromEntries([['a', 1], ['b', 2]])",
    "return [0.1 + 0.2, 1 / 3, (1.005).toFixed(1), Math.round(2.5), Math.max(1, 5, 3), Math.hypot(3, 4)]",
  ]
  for (const p of programs) {
    // El resultado de referencia sale del motor de JavaScript (el texto está escrito aquí mismo)
    const want = p.includes("arriba(2)") ? null : new Function(p)()
    if (want === null) assert.match(failure(p).message, /antes de tener valor/, "usar una variable antes de su línea")
    else assert.deepEqual(value(p), JSON.parse(JSON.stringify(want)), p)
  }
})

test("guion: vectores, azar repetible y puntos", () => {
  assert.deepEqual(value("return [1, 2, 3] + [0, 0, 1] * 2 - [1, 1, 1] / 2"), [0.5, 1.5, 4.5])
  assert.deepEqual(value("const p = [1, 2, 3]\nreturn [-p, p.x, p.z, p * 2]"), [[-1, -2, -3], 1, 3, [2, 4, 6]])
  assert.deepEqual(value("return [range(3), range(2, 8, 2), clamp(5), lerp([0, 0], [2, 4], 0.5), cross([1, 0, 0], [0, 1, 0]), dist([0, 0, 0], [3, 4, 0])]"), [[0, 1, 2], [2, 4, 6], 1, [1, 2], [0, 0, 1], 5])
  const g = value("return rotate([1, 0, 0], 90)")
  near(g[0], 0)
  near(g[1], 1)
  near(value("return rotate([2, 0, 0], 180, 'y', [1, 0, 0])")[0], 0)
  assert.deepEqual(value("return [random(), random(5), random(2, 3)]"), value("return [random(), random(5), random(2, 3)]"), "el mismo guion da lo mismo")
  assert.notDeepEqual(value("seed(1)\nreturn random()"), value("seed(2)\nreturn random()"))
  const r = value("return ring(4, 2, 1)")
  assert.equal(r.length, 4)
  for (const [x, y, z] of r) {
    near(Math.hypot(x, y), 2)
    assert.equal(z, 1)
  }
  assert.deepEqual(value("return grid(2, 2, 1, 2)"), [[-0.5, -1, 0], [0.5, -1, 0], [-0.5, 1, 0], [0.5, 1, 0]])
  // La curva pasa por sus puntos y `along` los reparte a la misma distancia
  const c = value("return curve([[0, 0, 0], [1, 1, 0], [2, 0, 0]], 4)")
  assert.equal(c.length, 9)
  c[4].forEach((v: number, i: number) => near(v, [1, 1, 0][i]))
  const a = value("return along([[0, 0, 0], [1, 0, 0], [1, 3, 0]], 5)")
  assert.deepEqual(a.map((q: any) => q.at), [[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 2, 0], [1, 3, 0]])
  assert.deepEqual(a[4].dir, [0, 1, 0])
})

test("guion: los fallos de escritura salen todos juntos, con su línea, y no se hace nada", () => {
  const k = fresh()
  const e = failure('mesh.box("a", { size: [1, 1, 1] })\nmesh.bx("b", {})\nmesh.box("c", { siz: 1, material: "x" })\nmesh.extrude("a", { faces: "top" })\nmesh.cylinder({ caps: "nada" })\nconst n = 1\nn = 2\nfoo(n)\nconst light = 3\nlight.create({})', k)
  assert.equal(e.code, "script")
  assert.deepEqual(e.problems.map((p: any) => p.line), [2, 3, 4, 5, 7, 8, 10])
  assert.match(e.problems[0].hint, /box/)
  assert.match(e.problems[1].message, /siz/)
  assert.match(e.problems[2].message, /distance/)
  assert.match(e.problems[6].message, /tapa la familia light/)
  assert.equal(k.doc.state.objects.size, 0)
  // La gramática: el sitio y el arreglo
  for (const [src, line, re] of [
    ["const a = 1\nconst b = [1, 2 3]", 2, /elementos de la lista/], ["for (const i of [1]) {\n log(i)", 1, /cerrar esta llave/], ["let x = 5cm", 1, /Número mal escrito/], ["class A {}", 1, /no existe en los guiones/],
    ["log('a", 1, /comillas/], ["const a", 1, /Falta el valor/], ["const a = b => {", 1, /cerrar esta llave/], ["a b", 1, /Sobra "b"/],
  ] as const) {
    const f = failure(src)
    assert.equal(f.line, line, src)
    assert.match(f.message, re, src)
  }
})

test("guion: un fallo al ejecutar dice línea, valores y camino, y lo deshace todo", () => {
  const k = fresh()
  const e = failure('mesh.box("suelo", { size: [1, 1, 1] })\nfunction pieza(i) {\n  const ancho = 1 - i\n  mesh.box("caja", { size: [1, 1, 1] })\n  mesh.extrude("caja", { faces: "nada", distance: ancho })\n}\nfor (const i of range(3)) pieza(i)', k)
  assert.equal(e.code, "bad_selection")
  assert.equal(e.line, 5)
  assert.match(e.source, /^mesh\.extrude/)
  assert.deepEqual([e.vars.i, e.vars.ancho], [0, 1])
  assert.match(e.calledFrom[0], /^línea 7/)
  assert.equal(k.doc.state.objects.size, 0)
  assert.equal(k.doc.history.length, 1)
  assert.match(failure("const p = { x: 1 }\nreturn p.y + 2").message, /p\.y vale undefined/)
  assert.match(failure("const p = { x: 1 }\nreturn p.y.z").message, /p\.y vale undefined/)
  assert.match(failure('mesh.box({ size: [1, 0 / 0, 1] })').message, /size\[1\] vale NaN/)
  assert.match(failure("return [1, 2].mapp(x => x)").hint, /map/)
  assert.match(failure('check(1 > 2, "el alto no llega")').message, /Línea 1: No se cumple: el alto no llega/)
  assert.match(failure('throw "no vale"').message, /no vale/)
  assert.match(failure("lerp([1, 2], 3, 0.5)").message, /^Línea 1: lerp/)
})

test("guion: no se puede salir del intérprete ni colgarlo", () => {
  const g = globalThis as Record<string, unknown>
  delete g.__salio
  const ataques = [
    "[].constructor.constructor('globalThis.__salio = 1')()", "(() => 1).constructor('globalThis.__salio = 1')()", "'a'.constructor.constructor('globalThis.__salio = 1')()", "ask['constructor']('globalThis.__salio = 1')()",
    "const k = 'constr' + 'uctor'\n;(() => 1)[k]('globalThis.__salio = 1')()", "mesh.box.constructor('globalThis.__salio = 1')()", "Math.abs.call.constructor('x')", "globalThis.__salio = 1", "process.exit(1)", "require('fs')", "eval('1')",
    "Object.assign({}, { a: 1 }).constructor('1')", "const o = {}\no['__proto__'] = { a: 1 }", "const o = { __proto__: { a: 1 } }", "const { constructor: c } = {}\nc('1')", "[1].map.call([], 1)", "Array.from.constructor('1')", "JSON.parse('{\"__proto__\": {\"x\": 1}}').x.y",
    "Object.fromEntries([['__proto__', { malo: 1 }]]).malo.x", "log.constructor('1')", "args.constructor('1')", "`${1}`.constructor('1')", "(1).constructor('1')", "import('fs')", "arguments", "this.x",
  ]
  for (const a of ataques) assert.equal((fresh().do({ script: a }) as any).ok, false, a)
  assert.equal(g.__salio, undefined)
  assert.equal(({} as any).malo, undefined)
  for (const [s, re] of [
    ["while (true) {}", /demasiadas vueltas/], ["const f = () => f()\nf()", /unas dentro de otras/], ["let a = [1]\nwhile (true) a = [...a, ...a]", /demasiado larg|demasiadas/], ["let s = 'a'\nwhile (true) s += s", /demasiado larg|demasiadas/],
    ["'a'.repeat(1e9)", /demasiado larg/], ["range(1e9)", /demasiado larg/], ["Array(1e9)", /demasiado larg/], ["const a = []\na[1e9] = 1", /demasiado larg/], ["const b = 'x'.repeat(1e6)\nconst l = []\nwhile (true) l.push(b.slice(1))", /demasiadas/],
    [`return ${"(".repeat(20000)}1${")".repeat(20000)}`, /niveles|dentro/],
  ] as [string, RegExp][]) {
    const t = performance.now()
    assert.match(failure(s).message, re, s.slice(0, 60))
    assert.ok(performance.now() - t < 4000, `tarda demasiado: ${s.slice(0, 40)}`)
  }
})

test("guion: objetos, grupos y nombres repetidos", () => {
  const k = fresh()
  const r = k.do({
    label: "Mesa",
    args: { patas: 4 },
    script: `const { patas = 3, alto = 0.7 } = args
      const madera = material.create("madera", { color: "#aa7744" })
      const mesa = group("mesa", () => {
        const tapa = mesh.box("tapa", { size: [1, 1, 0.04], at: [0, 0, alto], material: madera })
        const p = ring(patas, 0.4).map(q => mesh.cylinder("pata", { radius: 0.03, height: alto, at: q + [0, 0, alto / 2], material: madera }))
        object.transform(p[0], { move: [0, 0, 0.1] })          // la primera, aunque todas se llamen igual
        object.transform("pata", { move: [0, 0, 0.2] })        // por nombre, la última
        return { tapa, p }
      })
      object.transform(mesa, { move: [2, 0, 0] })
      log("alto", mesa.max.z, mesa.tapa)
      return { p: mesa.p.map(x => x.center.z), hijos: mesa.children.length, x: mesa.tapa.center.x, todas: find("pata*").length, id: mesa.p[1] }`,
  }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual(r.value.p.map((z: number) => Math.round(z * 100) / 100), [0.45, 0.35, 0.35, 0.55])
  assert.equal(r.value.hijos, 5)
  near(r.value.x, 2)
  assert.equal(r.value.todas, 4)
  assert.equal(r.value.id, "pata.2")
  assert.equal(r.log[0], "alto 0.9 tapa")
  // La respuesta es corta: el grupo, con sus medidas y cuántas piezas lleva
  assert.deepEqual(r.objects.map((o: any) => [o.id, o.pieces]), [["mesa", 5]])
  assert.deepEqual(r.objects[0].center[0], 2)
  assert.equal(r.ops, 10)
  // Un solo paso en el historial, y se deshace entero
  assert.equal(k.doc.history.length, 2)
  assert.equal(k.doc.history[1].label, "Mesa")
  k.history({ action: "undo" })
  assert.equal(k.doc.state.objects.size, 0)
  // En seco no cambia nada
  const dry = k.do({ dryRun: true, script: 'mesh.box("x", { size: 1 })\nreturn exists("x")' }) as any
  assert.equal(dry.value, true)
  assert.equal(k.doc.state.objects.size, 0)
})

test("guion: un grupo no acaba colgando de algo hecho dentro de él, ni nada de un grupo que ya no está", () => {
  // Con el `check`, porque sin avisar de esto lo siguiente que subía por los padres no acababa nunca
  const r = fresh().do({ script: 'group("q", () => { object.empty("caja", { children: ["q"] }) }); check(false, "ha seguido")' }) as any
  assert.match(r.error.message, /"caja" se ha hecho dentro del grupo "q" y a la vez lo lleva dentro/)
  const k = fresh(), gone = k.do({ script: 'group("g", () => { mesh.box("a"); object.delete("g") })' }) as any
  assert.ok(gone.ok, JSON.stringify(gone.error))
  assert.equal(k.doc.state.objects.get("a")!.parent, null)
})

test("guion: un grupo se coloca, se renombra, se mide y se copia en espejo con sus hijos", () => {
  const k = fresh()
  const r = k.do({
    script: `const a = group("lado", { at: [1, 0, 0], rotate: [0, 0, 90] }, () => { mesh.box("b", { size: [1, 0.2, 0.2], at: [0.5, 0, 0] }) })
      const c = object.duplicate(a, { name: "otro", mirror: "x" })
      object.transform(c, { move: [0, 0, 1] })
      object.set(a, { name: "derecha" })
      const m = ask({ what: "measure", a, b: c })
      return { a: a.id, min: a.min, cmin: c.min, cmax: c.max, hijos: c.children.length, grande: bounds([a, c]).size.x, hueco: m }`,
  }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.equal(r.value.a, "derecha")
  r.value.min.forEach((v: number, i: number) => near(v, [0.9, 0, -0.1][i], 1e-6))
  r.value.cmin.forEach((v: number, i: number) => near(v, [-1.1, 0, 0.9][i], 1e-6))
  r.value.cmax.forEach((v: number, i: number) => near(v, [-0.9, 1, 1.1][i], 1e-6))
  assert.equal(r.value.hijos, 1, "la copia reflejada sigue siendo un grupo")
  near(r.value.grande, 2.2, 1e-6)
  const child = [...k.doc.state.objects.values()].find((o) => o.parent === "otro")!
  near(m4.point(worldMatrix(k.doc.state, child), [0, 0, 0])[2], 1)
  assert.ok(worldBox(k.doc.state, k.doc.state.objects.get("otro")!).max[0] < 0)
})

test("lote: un nombre es lo último creado con él; un id, ese id; y null suelta", () => {
  const k = fresh()
  const ok = (...ops: Record<string, unknown>[]) => {
    const r = k.do({ ops })
    assert.ok(r.ok, JSON.stringify(r.error))
    return r
  }
  ok({ op: "material.create", name: "madera", color: "#ff0000" })
  // El documento ya tiene un «madera»: en este lote, «madera» es el nuevo
  ok({ op: "material.create", name: "madera", color: "#00ff00" }, { op: "mesh.box", name: "p", material: "madera" }, { op: "mesh.box", name: "p", at: [5, 0, 0] }, { op: "object.empty", name: "g", children: ["p"] })
  assert.equal(k.doc.state.objects.get("p")!.materials[0], "madera.2")
  assert.equal(k.doc.state.objects.get("p")!.parent, null)
  assert.equal(k.doc.state.objects.get("p.2")!.parent, "g")
  ok({ op: "object.parent", target: "p.2", parent: null })
  assert.equal(k.doc.state.objects.get("p.2")!.parent, null)
  ok({ op: "camera.create", name: "c", at: [0, -3, 1], lookAt: "p", fstop: 2, active: true }, { op: "camera.update", id: "c", fstop: null }, { op: "scene.set", camera: null })
  assert.equal(k.doc.state.scene.camera, null)
  assert.equal(k.doc.state.objects.get("c")!.camera!.fstop, null)
  // Renombrar dos veces en el mismo lote
  ok({ op: "mesh.box", name: "x" }, { op: "object.set", target: "x", name: "y" }, { op: "object.set", target: "x", name: "z" }, { op: "object.transform", target: "x", move: [1, 0, 0] })
  assert.equal(k.doc.state.objects.get("z")!.t[0], 1)
})

test("guion: el ejemplo de la ayuda funciona, y la imagen puede venir en la misma respuesta", () => {
  const k = fresh()
  const h = k.help("script") as any
  assert.ok(JSON.stringify(h).length < 7000, "la ayuda cabe en una lectura corta")
  const r = k.do({ script: h.example, args: { sillas: 5 }, look: { size: 200, view: "front" } })
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.equal(r.value.piezas, 24)
  assert.equal(r.png.readUInt32BE(16), 200)
  assert.deepEqual(r.objects.map((o: any) => o.id), ["mesa", "silla", "silla.2", "silla.3", "silla.4", "silla.5"])
  assert.throws(() => k.do({ scrip: "1" } as any), /scrip/)
  assert.throws(() => k.do({ script: "1", ops: [] }), /no los dos/)
})

test("los nombres que se escriben por costumbre llevan a la operación que lo hace aquí", () => {
  const k = fresh()
  const hint = (body: Record<string, unknown>) => (k.do(body as never) as any).error
  for (const [said, here] of [["mesh.cube", "mesh.box"], ["object.group", "object.empty"], ["object.move", "object.transform"], ["Mesh.Bisect", "mesh.slice"], ["modifier.move", "modifier.update"], ["mesh.scale", "mesh.transform"]]) {
    const e = hint({ ops: [{ op: said }] })
    assert.equal(e.code, "unknown_op")
    assert.ok(e.hint.includes(`"${here}"`), e.hint)
    assert.equal(e.example.op, here)
  }
  assert.match(JSON.stringify(hint({ script: 'mesh.cube("a")' })), /mesh\.box/)
  assert.match(JSON.stringify(hint({ script: 'object.group("a")' })), /const mesa = group/)
  // Ningún nombre de la tabla apunta a algo que no existe
  const src = readFileSync(new URL("../src/core/ops.ts", import.meta.url), "utf8").match(/const HABITS[^{]*\{([\s\S]*?)\n\}/)![1]
  const known = new Set(allOps().map((d) => d.name))
  for (const m of src.matchAll(/: "([a-z]+\.[a-z]+)"/g)) assert.ok(known.has(m[1]), m[1])
})

test("lo primero es lo que se copia o su nombre, según lo que vaya entre llaves", () => {
  const r = fresh().do({ script: `
    const bola = mesh.sphere("bola", { radius: 0.05, at: [3, 0, 0.05] }), suelo = mesh.box("suelo", { size: [2, 2, 0.1], at: [0, 0, -0.05] })
    const a = object.pile(bola, { on: suelo, count: 3 }), b = object.pile("con-nombre", { source: bola, on: suelo, at: [0.6, 0], count: 2 })
    const c = object.pile([bola, bola], { on: suelo, at: [-0.6, 0], count: 2, name: "lista" }), d = object.scatter(bola, suelo, { count: 4, name: "suelto" })
    return [a.copies, b.id, b.copies, c.id, d.id]
  ` }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual(r.value, [3, "con-nombre", 2, "lista", "suelto"])
  // Y si falta, lo dice antes de empezar
  assert.match(JSON.stringify((fresh().do({ script: 'object.pile("x", { name: "y", into: "z" }); object.pile({ into: "z" })' }) as any).error), /falta \\"source/)
})

test("los parámetros obligatorios se pueden dar sueltos, en su orden", () => {
  const r = fresh().do({ script: `
    const m = material.create("rojo", { color: "#aa2222" })
    const a = mesh.box("a"), b = mesh.box("b", { at: [2, 0, 0] })
    material.assign([a, b], m)
    material.assign(a, material.create("azul"), { faces: "top" })
    object.parent(b, a)
    const luz = light.create("luz", { at: [0, 0, 3], lookAt: a })
    light.update(luz, { level: 0.5 })
    return [a.materials, b.materials, b.parent.id]
  ` }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual(r.value, [["rojo", "azul"], ["rojo"], "a"])
  assert.match(JSON.stringify(failure('mesh.box("a", [1, 2, 3])')), /mesh\.box\(name, \{ parámetros \}\)/)
  assert.match(JSON.stringify(failure('mesh.box("a", 3, 4, {})')), /mesh\.box\(name, \{ parámetros \}\)/)
  assert.match(JSON.stringify(failure('material.assign("a")')), /material/)
})

test("la biblioteca: funciones guardadas en el proyecto que tienen todos los guiones", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), go = (r: object) => k.do(r as any) as any
  const mano = "// Medidas\nconst cm = (n) => n / 100\nfunction dedo(name, x) {\n  return mesh.box(name, { size: [cm(1), cm(1), cm(7)], at: [x, 0, 0] })\n}"
  let r = go({ library: { mano }, script: "dedo('a', 0); return cm(5)" })
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.equal(r.value, 0.05)
  // Sin volver a mandarla, y deshaciendo el paso de antes de usarla sigue ahí
  r = go({ script: "dedo('b', 1); return find('*').length" })
  assert.equal(r.value, 2)
  assert.deepEqual((k.ask({ what: "scene" }) as any).library, ["mano"])
  const seq = k.doc.history.length
  // La misma otra vez no cambia nada; un guion puede llamar a algo suyo con el mismo nombre
  assert.equal(go({ library: { mano }, script: "const cm = 7; return cm" }).value, 7)
  assert.equal(k.doc.state.scene.library!.mano, mano)
  assert.ok(k.doc.history.length - seq <= 1)
  // Los fallos dicen si son de la biblioteca o del guion, y en qué línea
  r = go({ script: "log(1)\ndedo('c')" })
  assert.equal(r.error.library, "mano", JSON.stringify(r.error))
  assert.equal(r.error.line, 4)
  assert.match(r.error.message, /Biblioteca "mano", línea 4/)
  assert.ok(r.error.calledFrom.some((c: string) => c.startsWith("línea 2")), JSON.stringify(r.error))
  assert.equal(go({ script: "log(1)\nlog(nada)" }).error.line, 2)
  for (const [bad, line] of [["function x( {", 1], ["const a = 1\nmesh.box('z')", 2], ["const a = 1\nconst b = noexiste + 1", 2]] as const) {
    r = go({ library: { otra: bad } })
    assert.ok(!r.ok && r.error.library === "otra" && r.error.line === line, JSON.stringify(r.error))
  }
  assert.deepEqual(Object.keys(k.doc.state.scene.library!), ["mano"], "si falla no se guarda")
  for (const bad of ["x", ["x"], { a: 3 }, { a: " " }]) assert.equal(go({ library: bad }).error.path.split(".")[0], "library")
  assert.throws(() => go({ library: { mano }, ops: [{ op: "mesh.box" }] }), (e: any) => e.details.path === "library")
  // Un componente también la usa, y vuelve con el proyecto
  r = go({ ops: [{ op: "component.create", name: "pieza", script: "const { largo = 7 } = args\ndedo('d', cm(largo))" }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.ok((k.io({ action: "save", file: "biblio" }) as any).ok)
  assert.ok((k.io({ action: "new" } as any) as any).ok)
  assert.equal(k.doc.state.scene.library, undefined)
  assert.ok((k.io({ action: "open", file: "biblio" }) as any).ok)
  assert.equal(go({ script: "return cm(3)" }).value, 0.03)
  // Con null se quita, y deshacer la devuelve
  const steps = k.doc.history.length
  assert.ok(go({ library: { mano: null } }).ok)
  assert.equal(k.doc.history.length, steps + 1, "cambiar solo la biblioteca también es un paso")
  assert.equal(go({ script: "return cm(3)" }).ok, false)
  k.history({ action: "undo" })
  assert.equal(go({ script: "return cm(3)" }).value, 0.03)
})

test("sum suma una lista", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  assert.equal((k.do({ script: "return sum([1, 2, 3.5])" } as any) as any).value, 6.5)
  assert.match((k.do({ script: "return sum(3)" } as any) as any).error.message, /lista/)
})

test("onto pega puntos a la piel de un objeto: lo más cercano, o lo primero que se ve desde un lado", () => {
  const k = fresh(), run = (script: string) => { const r = k.do({ script }) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.value }
  const near = (a: number[], b: number[], e = 0.002) => assert.ok(a.every((x, i) => Math.abs(x - b[i]) < e), `${a} en vez de ${b}`)
  run('object.empty("grupo", { at: [1, 0, 0] })\nmesh.sphere("bola", { radius: 0.5, segments: 96, rings: 64 })\nobject.parent("bola", { parent: "grupo" })\nobject.transform("grupo", { move: [1, 0, 0] })')
  // La bola está a 1 m, movida por su grupo
  near(run('return onto("bola", [1, 0, 0.9])'), [1, 0, 0.5])
  const list = run('return onto("bola", [[1, 0, 2], [3, 0, 0]], { lift: 0.1 })')
  near(list[0], [1, 0, 0.6]); near(list[1], [1.6, 0, 0])
  // Desde un lado: el punto no se mueve de través
  near(run('return onto("bola", [1.3, 0.2, 0], { from: [0, -1, 0] })'), [1.3, -0.4, 0])
  const n = run('return onto("bola", [1, 0, 9], { normals: true })'); near(n.normal, [0, 0, 1], 0.02)
  // Tras cambiarla en el mismo guion, vale la nueva
  near(run('const a = onto("bola", [1, 0, 9]); object.transform("bola", { scale: 2 }); return onto("bola", [1, 0, 9])'), [1, 0, 1])
  // Desde un lado también cuando el punto está lejísimos por el otro
  run('mesh.box("moneda", { size: [0.02, 0.02, 0.002], at: [0, 0, 5] })'); near(run('return onto("moneda", [0, 0, 0], { from: [0, 0, 1] })'), [0, 0, 5.001], 1e-6)
  assert.match((k.do({ script: 'onto("bola", [0 / 0, 0, 1])' }) as any).error.message, /no da un número/)
  assert.match((k.do({ script: 'onto("bola", [0, 0, 1], 0.1)' }) as any).error.message, /entre llaves/); assert.ok((k.do({ script: 'log(onto("bola", [0, 0, 1], null))' }) as any).ok)
  assert.match((k.do({ script: 'onto("bola", [1, 2])' }) as any).error.message, /onto se usa así/)
  assert.match((k.do({ script: 'onto("bola", [1, 2, 3], { form: [0, 0, 1] })' }) as any).error.message, /no tiene "form"/)
})

test("onto con local da los puntos donde los lee una máscara, esté como esté puesto el objeto", () => {
  const k = fresh(), spots = { recto: {}, movido: { set: { position: [2, 1, 3] } }, girado: { set: { position: [2, 1, 3], rotation: [30, 50, 70] } }, grande: { set: { position: [0, 0, 1] }, scale: 3 } }
  for (const [name, put] of Object.entries(spots)) {
    const r = k.do({ script: `mesh.sphere("${name}", { radius: 0.1, segments: 64, rings: 40 }); ${Object.keys(put).length ? `object.transform("${name}", ${JSON.stringify(put)});` : ""}
      const q = bounds("${name}"), p = onto("${name}", q.center + [0.3, 0.4, 0.5] * q.size[0], { local: true })
      material.create("m-${name}", { color: "#ffffff", layers: [{ name: "mancha", set: { color: "#000000" }, mask: { spot: { at: p, radius: 0.05 * q.size[0] / 0.2 } } }] }); material.assign("${name}", { material: "m-${name}" })` }) as any
    assert.ok(r.ok, JSON.stringify(r.error))
    // Cubre lo mismo en todos: un casquete del radio pedido, no un trozo de él ni nada
    const layer = (k.ask({ what: "texture", object: name, samples: 20000 }) as any).slots[0].layers[0], share = parseFloat(String(layer.coverage ?? layer.covers ?? layer.cover))
    assert.ok(share > 0, `${name}: ${JSON.stringify(layer)}`)
    spots[name as keyof typeof spots] = share as any
  }
  const all = Object.values(spots) as unknown as number[]
  assert.ok(Math.max(...all) / Math.min(...all) < 1.25, JSON.stringify(spots))
  assert.match((k.do({ script: 'onto("recto", [0, 0, 1], { local: true, lift: 0.1 })' }) as any).error.message, /no va con/)
})

test("mesh.displace se puede llamar con el dibujo y la altura sueltos", () => {
  const k = fresh(), r = k.do({ script: 'mesh.sphere("a", { radius: 0.1 }); mesh.displace("a", "noise", 0.01); mesh.sphere("b", { radius: 0.1 }); mesh.displace("b", { mask: "noise", height: 0.01 }); mesh.sphere("c", { radius: 0.1 }); mesh.displace("c", { layers: [{ mask: "noise", height: 0.01 }] })' }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const P = (id: string) => k.doc.state.objects.get(id)!.mesh!.P
  assert.deepEqual([...P("a")], [...P("b")]); assert.deepEqual([...P("c")], [...P("b")])
})
