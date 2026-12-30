// Los adelantos (side/ahead.ts): lo largo de un guion se hace en otros hilos mientras el guion sigue. Tiene que salir lo mismo, y los errores donde siempre.

import { after, beforeEach, test } from "node:test"
import { createHash } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import assert from "./asegura.ts"
import type { Obj } from "../src/core/doc.ts"
import { forgetKept } from "../src/core/memo.ts"
import { getOp } from "../src/core/ops.ts"
import { Kulture } from "../src/engine.ts"
import { aheadWith, isPromised, restAhead, tally } from "../src/side/ahead.ts"

const HANDS = 2
after(async () => { await restAhead() })
beforeEach(() => forgetKept())

/** Cómo queda la escena, en corto: todo lo que se ve de cada objeto, bit a bit. */
function mark(k: Kulture): string {
  const h = createHash("sha256")
  for (const o of k.doc.state.objects.values()) {
    const { mesh, pattern, rev: _, meshRev: __, source, ...rest } = o
    h.update(JSON.stringify([rest, source && { ...source, params: source.params }], (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v)))
    for (const l of [...(mesh?.lists() ?? []), ...(pattern ? [Float64Array.from(pattern.P)] : [])]) h.update(new Uint8Array(l.buffer, l.byteOffset, l.byteLength))
    h.update(JSON.stringify(mesh?.regions ?? null))
  }
  return h.digest("hex").slice(0, 16)
}
type Told = { r: any; mark: string; errands: number; again: number; k: Kulture }
/** Ejecuta un guion con esos hilos adelantando. `errands`: cuántas operaciones se han encargado, las acabe haciendo quien las acabe haciendo; `again`: si ha habido que repetirlo. */
function play(script: string, hands: number, watch?: (e: any) => void): Told {
  aheadWith(hands, true)
  forgetKept()
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  if (watch) k.on(watch)
  const { sent, here, again } = tally, r = k.do({ script })
  return { r, mark: mark(k), errands: tally.sent - sent + tally.here - here, again: tally.again - again, k }
}
/** Lo que se contesta, sin lo que se tarda. */
const said = ({ ms: _, seq: __, ...r }: any): unknown => r

const CLOTHS = `const telas = group("telas", () => { const l = []
  for (const i of range(3)) {
    const bola = mesh.sphere("bola", { radius: 0.25, at: [i * 2, 0, 0.6] }), p = mesh.plane("tela", { size: [1, 1], segments: [4, 40], at: [i * 2, 0, 1] })
    cloth.simulate(p, { detail: 0.06, seconds: 0.4, against: [bola] })
    mesh.decimate(p, { faces: 2500 })
    object.set(p, { smooth: 75 })
    object.transform(p, { move: [0, 0.1 * i, 0] })
    l.push(p)
  }
  return { l }
})`

test("un guion que adelanta trabajo deja la misma escena, contesta lo mismo y avisa de lo mismo, en el mismo orden", () => {
  const script = `${CLOTHS}
    log(telas.l[1].size, telas.l[2].faces); return telas.l.map((t) => t.faces)`
  const one = play(script, 0), many = play(script, HANDS)
  assert.ok(one.r.ok, JSON.stringify(one.r.error))
  assert.equal(one.errands, 0)
  assert.ok(many.errands >= 6, `${many.errands}`)
  assert.equal(many.again, 0)
  assert.ok(one.r.warnings.length >= 3, "el ejemplo tiene que avisar de algo")
  assert.deepEqual(said(many.r), said(one.r))
  assert.equal(many.mark, one.mark)
})

test("el guion no espera a lo que nadie mira; quien lo mira, espera", () => {
  const seen: boolean[] = [], look = getOp("object.set"), run = look.run
  look.run = (tx, p, given) => {
    const out = run(tx, p, given)
    seen.push(isPromised(tx.objects.get(p.target) as Obj))
    return out
  }
  try {
    const { r } = play(`const s = mesh.box("suelo", { size: [2, 2, 0.1] }), p = mesh.plane("tela", { size: [1, 1], at: [0, 0, 1] })
      cloth.simulate(p, { detail: 0.04, seconds: 1, against: s })
      object.set(p, { smooth: 60 })
      object.set(p, { tags: ["a"] })
      const caras = p.faces
      object.set(p, { tags: ["b"] })
      return caras`, HANDS)
    assert.ok(r.ok, JSON.stringify(r.error))
    assert.ok(r.value > 100)
    assert.deepEqual(seen, [true, true, false])
  } finally {
    look.run = run
  }
})

test("lo que mira más objetos de los que nombra ve los de su momento: ni los que se cambian después, ni los pendientes a medias", () => {
  const script = `const mesa = mesh.box("mesa", { size: [0.5, 0.5, 0.4], at: [0, 0, 0.2] }), a = mesh.plane("a", { size: [0.9, 0.9], at: [0, 0, 0.6] })
    cloth.simulate(a, { detail: 0.05, seconds: 0.6 })
    const b = mesh.plane("b", { size: [0.7, 0.7], at: [0.05, 0, 0.8] })
    cloth.simulate(b, { detail: 0.05, seconds: 0.8 })
    object.transform(mesa, { move: [3, 0, 0] })
    object.delete(a)`
  const one = play(script, 0), many = play(script, HANDS)
  assert.ok(one.r.ok, JSON.stringify(one.r.error))
  assert.ok(many.errands >= 2, `${many.errands}`)
  assert.equal(many.again, 0)
  assert.equal(many.mark, one.mark)
})

test("un fallo en lo que se adelanta sale en su línea, con su mensaje y las variables de entonces, y no queda nada hecho", () => {
  const script = `let paso = 1
    const p = mesh.box("caja", { size: [1, 1, 1], at: [0, 0, 1] })
    mesh.bevel(p, { width: 0.02 })
    mesh.delete(p, { faces: "top" })
    paso = 2
    cloth.simulate(p, { detail: 0.05, seconds: 0.2, fill: 0.5 })
    paso = 3
    mesh.box("otra", { size: [1, 1, 1] })
    paso = 4
    check(false, "este fallo es de después")`
  const one = play(script, 0), many = play(script, HANDS)
  assert.equal(one.r.ok, false)
  assert.match(one.r.error.message, /está abierta/)
  assert.equal(one.r.error.vars.paso, 2)
  assert.deepEqual(said(many.r), said(one.r))
  assert.equal(many.k.doc.state.objects.size, 0)
})

test("si un hilo se cae, el guion acaba igual: antes de empezar, lo hace quien lo pidió; a medias, se repite", async () => {
  const one = play(CLOTHS, 0), { ahead } = getOp("cloth.simulate"), was = ahead!.home, src = (f: string): string => new URL(`../src/${f}`, import.meta.url).href
  const broken = join(mkdtempSync(join(tmpdir(), "kulture-")), "se-cae.ts")
  writeFileSync(broken, `import { getOp } from "${src("core/ops.ts")}"\nimport "${was}"\ngetOp("cloth.simulate").run = () => process.exit(3)\n`)
  try {
    for (const [home, again] of [[src("no-existe.ts"), 0], [pathToFileURL(broken).href, 1]] as const) {
      // Con los hilos ya en marcha: si no, puede acabar haciéndolo todo quien lo pide
      ahead!.home = was
      play(CLOTHS, HANDS)
      ahead!.home = home
      const many = play(CLOTHS, HANDS)
      assert.ok(many.r.ok, JSON.stringify(many.r.error))
      assert.equal(many.again, again, home)
      assert.equal(many.mark, one.mark)
      assert.deepEqual(said(many.r), said(one.r))
    }
  } finally {
    ahead!.home = was
    await restAhead()
  }
})

test("de lo que depende otro no se adelanta, ni lo que cambia algo más que la forma", () => {
  const live = play(`const a = mesh.sphere("a", { radius: 0.5, segments: 200, rings: 100 }), b = mesh.box("b", { size: [0.4, 0.4, 2] })
    modifier.add(a, { type: "boolean", tool: b })
    mesh.decimate(a, { faces: 9000 }); mesh.slice(b, { axis: "z", at: 0.3 })`, HANDS)
  assert.ok(live.r.ok, JSON.stringify(live.r.error))
  assert.equal(live.errands, 0)
  const film = play(`const p = mesh.plane("p", { size: [0.5, 0.5], at: [0, 0, 1] }); cloth.simulate(p, { pin: { where: "x < -0.24" }, detail: 0.08, seconds: 0.3, record: true })`, HANDS)
  assert.ok(film.r.ok, JSON.stringify(film.r.error))
  assert.equal(film.errands, 0)
})

test("lo que se borra o se rehace con el mismo nombre mientras se adelantaba no resucita", () => {
  const script = `const s = mesh.box("suelo", { size: [2, 2, 0.1] })
    for (const i of range(3)) { const p = mesh.plane("tela", { size: [1, 1], at: [0, 0, 1] }); cloth.simulate(p, { detail: 0.06 + i * 0.01, seconds: 0.3, against: s }); if (i < 2) object.delete(p) }
    mesh.box("fin", { size: [1, 1, 1] })`
  const one = play(script, 0), many = play(script, HANDS)
  assert.ok(many.r.ok, JSON.stringify(many.r.error))
  assert.equal(many.k.doc.state.objects.size, 3)
  assert.deepEqual(said(many.r), said(one.r))
  assert.equal(many.mark, one.mark)
})

test("al acabar se espera a todo lo pendiente, sin repetir el guion y sin que los encargos vayan y vengan", () => {
  for (const hands of [1, 2, 4]) {
    const script = `const s = mesh.box("suelo", { size: [9, 9, 0.1] })
      for (const i of range(7)) { const p = mesh.plane("tela", { size: [0.8, 0.8], at: [i, 0, 0.5] }); cloth.simulate(p, { detail: 0.045, seconds: 0.4, seed: i, against: s }); mesh.decimate(p, { faces: 2000 }) }`
    const { r, again, errands } = play(script, hands)
    assert.ok(r.ok, JSON.stringify(r.error))
    assert.equal(again, 0, `con ${hands}`)
    assert.ok(errands >= 7 && errands < 40, `${errands} con ${hands}`)
  }
})

test("una operación encargada que mira un archivo no se da por buena: el guion se repite, y lo que recuerda sabe que lo ha mirado", async () => {
  const def = getOp("cloth.simulate"), was = def.ahead!.home, run = def.run, src = (f: string): string => new URL(`../src/${f}`, import.meta.url).href
  const nosy = join(mkdtempSync(join(tmpdir(), "kulture-")), "mira.ts")
  writeFileSync(nosy, `import { getOp } from "${src("core/ops.ts")}"\nimport { outside } from "${src("core/outside.ts")}"\nimport "${was}"\nconst d = getOp("cloth.simulate"), run = d.run\nd.run = (...a) => (outside(), run(...a))\n`)
  // Con los hilos ya en marcha: si no, puede acabar haciéndolo todo quien lo pide
  play(CLOTHS, HANDS)
  def.ahead!.home = pathToFileURL(nosy).href
  try {
    const { r, again } = play(CLOTHS, HANDS)
    assert.ok(r.ok, JSON.stringify(r.error))
    assert.equal(again, 1)
  } finally {
    def.ahead!.home = was
    def.run = run
    await restAhead()
  }
})

test("quien mira ve lo pendiente como si aún no se hubiera hecho, no hace esperar al guion, y acaba viendo lo mismo", () => {
  // Con materiales con dibujo, que para el visor hay que medir en toda la escena, y bastantes operaciones para que se cuente varias veces por el camino
  const script = `const m = material.create("lana", { color: "#884433", layers: [{ name: "motas", set: { color: "#222222" }, mask: { noise: { size: 0.1 } } }] })
    const s = mesh.box("suelo", { size: [9, 9, 0.1], material: m })
    for (const i of range(3)) { const p = mesh.plane("tela", { size: [0.8, 0.8], at: [i, 0, 0.5], material: m }); cloth.simulate(p, { detail: 0.03, seconds: 0.6, seed: i, against: s }) }
    for (const i of range(60)) mesh.box("caja", { size: [0.1, 0.1, 0.1], at: [i * 0.2, 3, 0.1], material: m })`
  // Después de haber contado ya algo a quien mira, ¿sigue pendiente la última tela?
  const box = getOp("mesh.box"), run = box.run
  const view = (hands: number): { last: string; told: Told; early: number } => {
    const last = new Map<string, any>()
    let early = 0
    box.run = (tx, p, given) => {
      const cloth = tx.objects.get("tela.3")
      if (last.has("caja") && cloth && isPromised(cloth)) early++
      return run(tx, p, given)
    }
    const told = play(script, hands, (e) => {
      for (const o of e.objects ?? []) last.set(o.id, o)
    })
    box.run = run
    return { last: JSON.stringify([...last.values()].map(({ rev: _, meshRev: __, ...o }: any) => ({ id: o.id, faces: o.faces, t: o.t, name: o.name, materials: o.materials })).sort((a, b) => (a.id < b.id ? -1 : 1))), told, early }
  }
  const one = view(0), many = view(HANDS)
  assert.ok(many.told.r.ok, JSON.stringify(many.told.r.error))
  assert.equal(many.told.again, 0)
  assert.equal(many.last, one.last)
  assert.equal(many.told.mark, one.told.mark)
  assert.ok(many.early > 0, "contarlo ha hecho esperar")
})

/** Una tela pequeña, que tarda poco. */
const RAG = (name: string, x = 0): string => `const ${name} = mesh.plane("${name}", { size: [1, 1], segments: [6, 6], at: [${x}, 0, 1] })
    cloth.simulate(${name}, { detail: 0.2, seconds: 0.1 })`
const same = (script: string, hands = HANDS): Told => {
  const one = play(script, 0), many = play(script, hands)
  assert.ok(one.r.ok, JSON.stringify(one.r.error))
  assert.ok(many.errands > 0, "no se ha encargado nada")
  assert.deepEqual(said(many.r), said(one.r))
  assert.equal(many.mark, one.mark)
  assert.equal(many.again, 0, "se ha repetido")
  return many
}
/** Mientras dure, una caja que se llama «pausa» tarda: da tiempo a que los hilos acaben lo suyo. */
function pausing<T>(work: () => T): T {
  const box = getOp("mesh.box"), { run } = box
  box.run = (tx, p, given) => (p.name === "pausa" && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250), run(tx, p, given))
  try {
    return work()
  } finally {
    box.run = run
  }
}

test("lo que contesta una caída pendiente es un objeto como otro cualquiera: el guion puede escribir en él", () => {
  same(`const a = mesh.box("a", { size: [1, 1, 1], at: [0, 0, 2] }), r = object.drop(a, { seconds: 1 })
    r.nota = 7; r.still = "sí"
    const s = object.drop(a, { seconds: 1 })
    Object.assign(s, { otra: 8 })
    return { r, s, claves: Object.keys(r) }`)
})

test("de un grupo que cae con algo que cuelga de él, solo se mueve el grupo", () => {
  // En otro guion: si no, lo que cuelga cuenta como tocado de todas maneras
  for (const hands of [0, HANDS]) {
    aheadWith(hands, true)
    const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
    k.do({ script: `const a = mesh.box("a", { size: [1, 1, 1], at: [0, 0, 2] }); object.empty("g", { children: [a] })` })
    const was = k.doc.state.objects.get("a"), r = k.do({ script: `object.drop(["g", "a"], { seconds: 1 })` })
    assert.ok(r.ok, JSON.stringify(r.error))
    assert.deepEqual(r.objects.map((o: any) => [o.id, o.pieces]), [["g", undefined]], `con ${hands}`)
    assert.equal(k.doc.state.objects.get("a"), was, `con ${hands}`)
  }
})

test("lo que toca hacer en mitad de una pregunta del guion no sale con todos sus decimales", () => {
  const { r } = same(`${[0, 1, 2, 3].map((i) => RAG(`p${i}`, i * 2)).join("\n")}
    return ask({ what: "scene" }).objects.length`, 1)
  assert.ok(r.warnings.length >= 4, "el ejemplo tiene que avisar de algo")
})

test("un encargo que espera detrás de otro no se pierde por muchos que se hagan mientras", () => {
  // Con sesenta y tres por medio y lo primero aún sin acabar, el último usaba las señales del segundo. Un cojín no mira lo demás: no espera a nadie
  same(`const a = mesh.plane("a", { size: [1.5, 1.5], at: [0, 0, 1] })
    cloth.simulate(a, { detail: 0.04, seconds: 2, seed: 5, wind: [3, 0, 0], pin: { border: true } })
    mesh.decimate(a, { ratio: 0.5 })
    let n = 0
    for (const i of range(63)) { const c = cloth.cushion("c", { size: [0.2, 0.2], detail: 0.1, at: [3 + i, 0, 1] }); n += c.faces }
    mesh.decimate(a, { ratio: 0.5 })
    return [n, a.faces]`)
})

test("lo que solo cambia de sitio no se toma por otra malla: el guion no se repite", () => pausing(() => {
  play(CLOTHS, HANDS)
  // La primera vez se aprende que mira toda la escena; la segunda la acaba el hilo, con una malla recién hecha
  const { errands } = same(`const c = mesh.box("c", { at: [9, 0, 1] }); object.drop(c, { seconds: 0.5 }); mesh.box("pausa"); mesh.box("pausa")
    const b = mesh.sphere("b", { radius: 0.3, segments: 32, rings: 32, at: [3, 0, 1] }); object.drop(b, { seconds: 0.5 }); mesh.box("pausa")
    return b.center`)
  assert.ok(errands >= 2)
}))

test("quien mira ve en su sitio lo que cuelga de un grupo que cae, aunque se lo cuenten antes de que caiga", () => {
  const last = new Map<string, any>(), { k } = play(`const a = mesh.box("a", { size: [1, 1, 1], at: [0, 0, 2] }), g = object.empty("g", { children: [a] })
    object.drop(g, { seconds: 1 })
    for (const i of range(60)) mesh.box("caja", { size: [0.1, 0.1, 0.1], at: [i * 0.2, 9, 0.1] })`, HANDS, (e) => { for (const o of e.objects ?? []) last.set(o.id, o) })
  assert.ok(Math.abs(k.ask({ what: "object", id: "a" } as any).min[2] as number) < 0.01, "ha caído")
  assert.ok(Math.abs(last.get("a").matrix[14] - 0.5) < 0.01, `${last.get("a").matrix[14]}`)
})

test("las operaciones que cuentan sus avisos por el puesto cuentan bien aunque llegue algo mientras", () => {
  const set = getOp("object.set"), { run } = set
  // Como rig.face: quita de los suyos los que ya se sabían
  set.run = (tx, p, given) => {
    const told = tx.warnings.length
    void tx.objects.get("p")!.mesh
    tx.warnings.push("de más", "de verdad")
    tx.warnings.push(...tx.warnings.splice(told).filter((w) => w !== "de más"))
    return run(tx, p, given)
  }
  try {
    // Sujeta entera no avisa de nada: su sitio en la lista se queda vacío
    const { r } = same(`const p = mesh.plane("p", { size: [1, 1], segments: [6, 6], at: [0, 0, 1] }), b = mesh.box("b")
      cloth.simulate(p, { detail: 0.2, seconds: 0.1, pin: { faces: "all" } })
      object.set(b, { smooth: 10 })`)
    assert.deepEqual(r.warnings, ["de verdad"])
  } finally {
    set.run = run
  }
})

test("un guion escribe en una copia de sus `args`: si hay que repetirlo, o recordarlo, son los que se dieron", () => {
  const args = { l: [1] }, { r } = { r: new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))).do({ script: "args.l.push(2); args.n = 3; return args", args }) }
  assert.deepEqual(r.value, { l: [1, 2], n: 3 })
  assert.deepEqual(args, { l: [1] })
})

test("lo que dice que ha tardado un guion que se repite es lo de las dos vueltas", () => {
  const box = getOp("mesh.box"), { run } = box
  box.run = (tx, p, given) => (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100), run(tx, p, given))
  try {
    const { r, again } = play(`mesh.box("a"); ${RAG("p")}; cloth.simulate(p, { detail: 0.2, seconds: 0.1, pin: { where: "x > 9" } }); return p.faces`, HANDS)
    assert.equal(r.ok, false)
    assert.equal(again, 1)
    assert.ok(r.ms >= 195, `${r.ms}`)
  } finally {
    box.run = run
  }
})

test("quien espera no se pone con algo que depende de lo que tiene a medias", () => pausing(() => {
  play(CLOTHS, 1)
  // El único hilo está con la primera tela y tiene «y» en la cola. «x» mira toda la escena, así que la espera; mientras, no puede ponerse con «z», que mira «x»
  same(`const p = mesh.plane("p", { size: [1.5, 1.5], at: [0, 0, 1] }), b = mesh.box("b", { at: [5, 0, 0] }), c = mesh.box("c", { at: [9, 0, 0] })
    cloth.simulate(p, { detail: 0.04, seconds: 2 })
    mesh.box("pausa", { at: [0, 9, 0] })
    const x = cloth.cover("x", { on: b, detail: 0.2, seconds: 0.1, turn: 3 }), y = cloth.cover("y", { on: c, detail: 0.2, seconds: 0.1, turn: 3 }), z = cloth.cover("z", { on: c, detail: 0.3, seconds: 0.1, turn: 3 })
    return [x.faces, y.faces, z.faces]`, 1)
}))

test("en cuanto se sabe que algo encargado ha fallado se vuelve a empezar, sin acabar antes lo que queda de guion", () => {
  const box = getOp("mesh.box"), { run } = box
  let n = 0
  box.run = (tx, p, given) => (n++, Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50), run(tx, p, given))
  try {
    play(CLOTHS, HANDS)
    const { r, again } = play(`const p = mesh.plane("p", { size: [1, 1], at: [0, 0, 1] }); cloth.simulate(p, { detail: 0.2, seconds: 0.1, pin: { where: "x > 9" } })
      for (const i of range(40)) mesh.box("b")`, HANDS)
    assert.match(r.error.message, /no sujeta/)
    assert.equal(again, 1)
    assert.ok(n < 40, `${n}`)
  } finally {
    box.run = run
  }
})

test("copias iguales que acaban hilos distintos cuentan como la misma: ni se reducen de otra manera ni se cuentan aparte", () => pausing(() => {
  play(CLOTHS, HANDS)
  // De una en una, el segundo corte igual se recuerda, y el tercero es LA MISMA malla que el segundo; adelantando, depende de qué hilo haga cada uno
  same(`const a = mesh.sphere("a", { radius: 0.5, segments: 160, rings: 100 }); object.duplicate(a, { name: "a", move: [2, 0, 0], count: 9 })
    for (const x of find("a*")) mesh.slice(x, { axis: "z", at: [0.1, 0.2, 0.3, 0.05, 0.15, 0.25] })
    mesh.box("pausa", { at: [0, 9, 0] })
    const antes = ask({ what: "scene" }), r = mesh.decimate(["a", "a.2", "a.3", "a.4"], { ratio: 0.9 })
    return { antes, r, caras: find("a*").map((x) => x.faces) }`)
}))
