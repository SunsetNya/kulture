// Lo que se recuerda: repetir sale igual y al momento y, sobre todo, NUNCA se devuelve algo viejo. Un cambio mínimo en cualquiera de los datos de los que sale
// un resultado (un parámetro, un vértice en su último bit, el orden de una lista, otro mueble debajo) tiene que ser otra huella.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { Kulture } from "../src/engine.ts"
import type { Obj, State } from "../src/core/doc.ts"
import { Ink, Unfit, forgetKept, gauge, memo, pack, unpack, write, writeKept } from "../src/core/memo.ts"
import { keepMadeIn, recall, store } from "../src/core/made.ts"
import { Tx, runOp } from "../src/core/ops.ts"
import { redone } from "../src/core/redo.ts"
import { Desk } from "../src/side/desk.ts"
import * as prim from "../src/mesh/primitives.ts"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { weightsWait } from "../src/rig/rig.ts"
import { ok, paint, quarters } from "./ayuda.ts"

const homes: string[] = [], home = (): string => { homes.push(mkdtempSync(join(tmpdir(), "kulture-memoria-"))); return homes.at(-1)! }
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })
const print = (v: unknown): string => { const ink = new Ink(); write(ink, v); return ink.end() }
/** Todo lo que hay en un documento menos las versiones, para comparar (y nunca se le da a `assert` el documento: al fallar lo escribiría entero, con todo lo que cada malla calcula al mirarla). Aparte de la huella que se prueba: si fallara, aquí se vería. */
function whole(s: State): unknown {
  const seen = new Map<object, number>(), sum = (l: ArrayBufferView): string => `${l.constructor.name} ${createHash("md5").update(new Uint8Array(l.buffer, l.byteOffset, l.byteLength)).digest("hex")}`
  const go = (v: any): unknown => {
    if (typeof v !== "object" || v === null) return Object.is(v, -0) ? "-0" : v
    if (seen.has(v)) return { otra: seen.get(v) }
    if (v instanceof PolyMesh) return seen.set(v, seen.size), { malla: v.lists().map(sum), regions: v.regions }
    if (ArrayBuffer.isView(v)) return seen.set(v, seen.size), sum(v)
    if (Array.isArray(v)) return v.length > 50 && v.every((x) => typeof x === "number") ? sum(Float64Array.from(v)) : v.map(go)
    return Object.fromEntries(Object.keys(v).filter((k) => k !== "rev" && k !== "meshRev").map((k) => [k, go(v[k])]))
  }
  return { objects: [...s.objects].map(([id, o]) => [id, go(o)]), materials: [...s.materials].map(([id, m]) => [id, go(m)]), scene: go(s.scene) }
}
/** Hace algo y dice cuántas cuentas de verdad han hecho falta. */
let made = 0
const counted = <T>(args: unknown, value: () => T): T => memo("prueba", args, () => { made++; for (const t = performance.now(); performance.now() - t < 14; ); return value() })

test("dos datos distintos nunca dan la misma huella", () => {
  const box = prim.box([1, 1, 1]), sphere = prim.quadSphere(1, 4), up = (x: number): number => { const b = new Float64Array([x]), n = new BigInt64Array(b.buffer); n[0]++; return b[0] }
  const nudged = (i: number): PolyMesh => { const P = sphere.P.slice(); P[i] = up(P[i]); return new PolyMesh(P, sphere.FO, sphere.FV, sphere.FR, sphere.FM, sphere.regions) }
  const swapped = (k: "FO" | "FV" | "FR" | "FM"): PolyMesh => { const l = { P: sphere.P, FO: sphere.FO, FV: sphere.FV, FR: sphere.FR, FM: sphere.FM, [k]: sphere[k].map((v, i) => (i === 3 ? v + 1 : v)) }; return new PolyMesh(l.P, l.FO, l.FV, l.FR, l.FM, sphere.regions) }
  const twin = (): PolyMesh => new PolyMesh(sphere.P.slice(), sphere.FO.slice(), sphere.FV.slice(), sphere.FR.slice(), sphere.FM.slice(), [...sphere.regions])
  const all: [string, unknown][] = [
    ["nada", undefined], ["null", null], ["falso", false], ["cero", 0], ["menos cero", -0], ["uno", 1], ["el siguiente a uno", up(1)], ["uno en letra", "1"], ["texto vacío", ""], ["lista vacía", []], ["objeto vacío", {}], ["infinito", Infinity], ["no es un número", NaN],
    ["un número en una lista", [1]], ["dos listas", [[1], [2]]], ["una lista", [[1, 2]]], ["del revés", [[2, 1]]], ["con un hueco", [1, undefined]], ["textos", ["a", "bc"]], ["los mismos, cortados por otro sitio", ["ab", "c"]],
    ["a: 1", { a: 1 }], ["a sin valor", { a: undefined }], ["b: 1", { b: 1 }], ["a y b", { a: 1, b: 2 }], ["b y a", { b: 2, a: 1 }], ["dentro", { a: { b: 1 } }],
    ["reales", Float64Array.of(1, 2)], ["reales cortos", Float32Array.of(1, 2)], ["enteros", Int32Array.of(1, 2)], ["una lista corriente", [1, 2]], ["enteros sin signo", Uint32Array.of(1, 2)], ["conjunto", new Set([1, 2])], ["mapa", new Map([[1, 2]])],
    ["caja", box], ["esfera", sphere], ["un vértice, el último bit", nudged(7)], ["otro vértice", nudged(8)], ["FO", swapped("FO")], ["FV", swapped("FV")], ["FR", swapped("FR")], ["FM", swapped("FM")],
    ["otro nombre de región", new PolyMesh(sphere.P, sphere.FO, sphere.FV, sphere.FR, sphere.FM, sphere.regions.map((r, i) => (i ? `${r}x` : r)))], ["con redondeo apuntado", new PolyMesh(sphere.P, sphere.FO, sphere.FV, sphere.FR, sphere.FM, sphere.regions, new Float32Array(sphere.FV.length * 3))],
    ["la misma malla dos veces", [sphere, sphere]], ["dos mallas iguales", [sphere, twin()]], ["caja y esfera", [box, sphere]], ["esfera y caja", [sphere, box]],
  ]
  const by = new Map<string, string>()
  for (const [name, v] of all) { const p = print(v); assert.ok(!by.has(p), `«${name}» y «${by.get(p)}» dan la misma huella`); by.set(p, name) }
  // Y lo mismo, la misma, aunque sea otra copia
  assert.equal(print(twin()), print(sphere))
  assert.equal(print({ a: [1, "x", null], b: Float32Array.of(0.1) }), print({ a: [1, "x", null], b: Float32Array.of(0.1) }))
})

test("lo que se guarda sale igual hasta el último bit, y es de quien lo recibe", () => {
  const mesh = prim.torus(1, 0.3, 90, 40), big = Float64Array.from({ length: 20_000 }, (_, i) => Math.sin(i)), value = { mesh, same: mesh, far: { P: mesh.P }, big, small: Uint16Array.of(1, 2, 65_535), empty: new Uint8Array(0), numbers: Array.from({ length: 40 }, (_, i) => i / 3), odd: [-0, NaN, Infinity, -Infinity, 1e-320], none: undefined, nil: null, text: "ñ «»", yes: true, $: "cuidado", list: [undefined, { $: "m", v: 0 }] }
  const back = (): any => unpack(JSON.parse(JSON.stringify({ info: pack(value).info })).info && pack(value)) as any, a = back(), b = back()
  assert.ok(isDeepStrictEqual(a, value), "no ha salido igual")
  assert.ok(Object.is(a.odd[0], -0))
  assert.ok(a.mesh === a.same)
  assert.ok(a.far.P === a.mesh.P)
  assert.ok("none" in a)
  a.big[3] = 9
  a.small[0] = 9
  a.numbers[0] = 9
  assert.ok(isDeepStrictEqual(b, value), "lo que hizo uno con lo suyo lo ha visto otro")
  assert.equal(big[3], Math.sin(3))
})

test("una cuenta se repite solo si cambia algo de lo que sale, y lo que se recibe se puede cambiar", () => {
  forgetKept()
  keepMadeIn(null)
  made = 0
  const mesh = prim.quadSphere(1, 6), args = (): Record<string, any> => ({ mesh, at: Float64Array.of(1, 2, 3), names: ["a", "b"], set: { seed: 1, wide: 0.5 } }), run = (a: unknown) => counted(a, () => ({ list: Float64Array.of(1, 2, 3), plain: [1, 2, 3], mesh }))
  const first = run(args())
  first.list[0] = 99
  first.plain[0] = 99
  assert.deepEqual(run(args()).list, Float64Array.of(1, 2, 3), "quien recibió el primero lo ha cambiado para todos")
  const second = run(args())
  second.list[1] = 99
  second.plain.push(4)
  assert.deepEqual([...run(args()).list, ...run(args()).plain], [1, 2, 3, 1, 2, 3])
  assert.equal(made, 1)
  // Una lista en la que alguien escribe entre una vez y otra es otra lista
  const mine = args()
  run(mine)
  mine.at[2] = 4
  run(mine)
  assert.equal(made, 2)
  for (const change of [(a: any) => (a.names = ["b", "a"]), (a: any) => (a.set.seed = 2), (a: any) => delete a.set.wide, (a: any) => (a.set.more = undefined), (a: any) => (a.mesh = prim.quadSphere(1, 7)), (a: any) => (a.at = Float32Array.of(1, 2, 3)), (a: any) => (a.at = [1, 2, 3])]) {
    const a = args(), was = made
    change(a)
    run(a)
    assert.equal(made, was + 1, `no se ha enterado de ${change}`)
  }
  // Con una función no se puede saber si es la misma: se calcula siempre
  const was = made
  for (let i = 0; i < 2; i++) run({ ...args(), pin: () => i })
  assert.equal(made, was + 2)
  assert.throws(() => print({ f: () => 1 }), Unfit)
  assert.throws(() => print({ get later() { return 1 } }), Unfit)
  assert.throws(() => print(new Date()), Unfit)
})

/** Un guion que cuesta lo bastante para apuntarlo. */
const LONG = 'const { n = 240 } = args\nfor (const i of range(n)) mesh.sphere("bola", { radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] })\nconst g = group("grupo", { at: [0, 1, 0] }, () => { mesh.box("caja", { size: [1, 1, 1] }) })\nmaterial.create("rojo", { color: "#ff0000" })\nmaterial.assign("bola", { material: "rojo" })\nlog("hechas", n)\nreturn { n, grupo: g.id }'
const sameButTime = ({ ms: _, seq: __, ...r }: Record<string, any>): unknown => r

test("repetir un guion sobre el mismo documento lo deja igual, con versiones nuevas, y se puede deshacer", async () => {
  forgetKept()
  const root = home(), k = new Kulture(root), first = ok(k.do({ script: LONG }))
  writeKept(true)
  const state = k.doc.state, was = whole(state)
  k.history({ action: "undo" })
  assert.equal(k.doc.state.objects.size, 0)
  let events = 0
  k.on((e) => { if (e.type === "op") events++ })
  const t = performance.now(), again = ok(k.do({ script: LONG })), ms = performance.now() - t
  assert.ok(again.ms < first.ms / 3, `ha tardado ${again.ms} ms, y la primera vez ${first.ms} (${Math.round(ms)} en total)`)
  assert.deepEqual(sameButTime(again), sameButTime(first))
  assert.deepEqual(whole(k.doc.state), was)
  assert.equal(events, 1, "el visor tiene que enterarse")
  const top = Math.max(...[...state.objects.values()].map((o) => o.rev))
  for (const o of k.doc.state.objects.values()) assert.ok(o.rev > top && o.meshRev > top, `"${o.id}" lleva una versión vieja`)
  // Lo de antes de la prueba no se toca, y lo de después se deshace y se rehace
  k.history({ action: "undo" })
  k.history({ action: "redo" })
  assert.deepEqual(whole(k.doc.state), was)
  // En seco dice lo mismo y no cambia nada
  k.history({ action: "undo" })
  assert.deepEqual({ ...(sameButTime(k.do({ script: LONG, dryRun: true })) as object), dryRun: undefined }, { ...(sameButTime(first) as object), dryRun: undefined })
  assert.equal(k.doc.state.objects.size, 0)
  await k.close()
  // Y en otra ejecución, desde el disco
  forgetKept()
  const other = new Kulture(root)
  assert.ok(redone({ agent: "ia", ask: { script: LONG, args: undefined, library: undefined } }, other.doc.state), "en disco no está")
  assert.deepEqual(sameButTime(ok(other.do({ script: LONG }))), sameButTime(first))
  assert.deepEqual(whole(other.doc.state), was)
  await other.close()
})

test("un guion sobre un documento que ha cambiado en lo más mínimo se hace de verdad", () => {
  const box = (k: Kulture, more: object = {}): void => void ok(k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [1, 1, 1], ...more }] }))
  const base = (k: Kulture): void => { box(k); ok(k.do({ ops: [{ op: "mesh.sphere", name: "vaso", radius: 0.1 }, { op: "material.create", name: "azul", color: "#0000ff" }, { op: "material.assign", target: "vaso", material: "azul" }] })) }
  const ops = (...list: object[]) => (k: Kulture): void => { base(k); ok(k.do({ ops: list } as any)) }
  const changes: [string, (k: Kulture) => void, object?][] = [
    ["otro sitio, por un pelo", ops({ op: "object.transform", target: "mesa", set: { position: [0, 0, 1e-9] } })], ["otro nombre", ops({ op: "object.set", target: "mesa", name: "mesita" })], ["otra malla", ops({ op: "mesh.bevel", target: "mesa", width: 0.01 })], ["un color", ops({ op: "material.update", id: "azul", color: "#0000fe" })], ["otro material", ops({ op: "material.create", name: "verde", color: "#00ff00" }, { op: "material.assign", target: "vaso", material: "verde" })],
    ["escondido", ops({ op: "object.set", target: "vaso", visible: false })], ["una etiqueta", ops({ op: "object.set", target: "vaso", tags: ["x"] })], ["el suelo", ops({ op: "scene.set", floorHeight: -1 })], ["uno más", ops({ op: "object.empty", name: "x" })], ["uno menos", ops({ op: "object.delete", target: "vaso" })], ["colgado de otro", ops({ op: "object.parent", target: "vaso", parent: "mesa" })], ["un modificador", ops({ op: "modifier.add", target: "mesa", type: "array", count: 2, offset: [0.5, 0, 0] })],
    ["en otro orden", (k) => { ok(k.do({ ops: [{ op: "mesh.sphere", name: "vaso", radius: 0.1 }, { op: "material.create", name: "azul", color: "#0000ff" }, { op: "material.assign", target: "vaso", material: "azul" }] })); box(k) }],
    ["otro argumento", base, { args: { n: 241 } }], ["un argumento de más", base, { args: { n: 240, x: 1 } }], ["un espacio en el guion", base, { script: `${LONG} ` }], ["una función más en la biblioteca", base, { library: { f: "const cm = (n) => n / 100" } }], ["otro agente", base, { agent: "otra" }],
  ]
  forgetKept()
  const k = new Kulture(home())
  base(k)
  ok(k.do({ script: LONG }))
  writeKept(true)
  const asked = { agent: "ia", ask: { script: LONG, args: undefined, library: undefined } }, start = new Kulture(home())
  keepMadeIn(join(k.root, ".kulture", "hecho"))
  base(start)
  assert.ok(redone(asked, start.doc.state), "sin cambios tenía que estar")
  for (const [name, prepare, req] of changes) {
    const other = new Kulture(home())
    keepMadeIn(join(k.root, ".kulture", "hecho"))
    prepare(other)
    const { agent = "ia", script = LONG, args, library } = (req ?? {}) as any
    assert.ok(redone({ agent, ask: { script, args, library } }, other.doc.state) === null, `con ${name} ha dado lo de antes`)
  }
})

test("cuentan también las cosas de un documento que no se ven: qué comparte con qué, y si un componente está al día", () => {
  forgetKept()
  const k = new Kulture(home()), change = (id: string, patch: (o: Obj) => object): State => { const s = k.doc.state, o = s.objects.get(id)!; return { ...s, objects: new Map([...s.objects].map(([i, x]) => [i, i === id ? { ...x, ...patch(o) } : x])) } }
  ok(k.do({ ops: [{ op: "mesh.box", name: "a" }, { op: "object.duplicate", target: "a", name: "b" }, { op: "component.create", name: "tapa", script: 'const b = bounds("a")\nmesh.box("tablero", { size: [b.size.x, b.size.y, 0.1] })' }] }))
  const script = 'for (const i of range(240)) mesh.sphere("bola", { radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] })', known = (from: State): boolean => redone({ agent: "ia", ask: { script, args: undefined, library: undefined } }, from) !== null
  const { a, b, tapa } = Object.fromEntries(k.doc.state.objects) as Record<string, Obj>
  assert.ok(a.mesh === b.mesh)
  assert.equal(tapa.component!.reads.length, 1)
  ok(k.do({ script }))
  writeKept(true)
  k.history({ action: "undo" })
  assert.ok(known(k.doc.state))
  assert.ok(known(change("a", () => ({}))), "un objeto igual es el mismo")
  assert.ok(!known(change("b", () => ({ mesh: a.mesh!.relisted(a.mesh!.lists().map((l) => l.slice())) }))), "dos mallas iguales no son la misma malla")
  assert.ok(!known(change("tapa", (o) => ({ component: { ...o.component!, reads: o.component!.reads.map((r) => ({ ...r, rev: r.rev - 8 })) } }))), "un componente sin poner al día no es uno al día")
  assert.ok(!known(change("a", (o) => ({ rev: o.rev + 8 }))), "lo que mira el componente ha cambiado")
})

/** Las clases de cuentas que han pasado por aquí con sus cambios. */
const tried = new Set<string>()
/**
 * Hace unas escenas con la memoria vacía y, después, con lo de todas las demás en memoria: tiene que salir lo mismo. `kinds`: las cuentas que prueba. Cada una
 * se tiene que haber aprovechado alguna vez, y cada escena tiene que dar otra cosa: así la prueba mira algo.
 */
function against<S>(kinds: string[], cases: [string, S][], build: (k: Kulture, s: S) => Record<string, any>): void {
  const run = (s: S, warm: boolean): unknown => {
    const k = new Kulture(home())
    keepMadeIn(null)
    if (!warm) forgetKept()
    // También lo que contesta: hay cuentas de las que solo sale un aviso
    const { ms: _, seq: __, ...answer } = build(k, s)
    return { answer, state: whole(k.doc.state) }
  }
  const { least } = gauge
  gauge.least = 0
  try {
    const cold = cases.map(([, s]) => run(s, false)), same = new Map<string, string>(), idle: string[] = []
    for (const [i, x] of cold.entries()) {
      const p = JSON.stringify(x), name = cases[i][0]
      if (same.has(p)) idle.push(`${name} = ${same.get(p)}`)
      else same.set(p, name)
    }
    assert.deepEqual(idle, [], "esos cambios dan lo mismo: no prueban nada")
    gauge.used.clear()
    forgetKept()
    run(cases[0][1], true)
    // Al revés que antes, para que cada uno encuentre en memoria lo de otros
    for (const i of [...cases.keys()].reverse()) assert.deepEqual(run(cases[i][1], true), cold[i], `cambiando ${cases[i][0]} ha salido algo de otro`)
    for (const kind of kinds) {
      assert.ok(gauge.used.has(kind), `«${kind}» no se ha aprovechado nunca`)
      tried.add(kind)
    }
  } finally {
    gauge.least = least
    forgetKept()
  }
}

test("telas, arcilla, pelo, cortes y reducir: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  type Scene = { mesa?: object; prev?: object[]; mid?: object[]; tela?: object; cojin?: object; menos?: object; barro?: object; pelo?: object; corte?: object; cortina?: object; pared?: object; swap?: boolean }
  against<Scene>(["tela", "ondas", "arcilla", "fibras", "corte", "reducir"], [
    ["nada", {}], ["la mesa, un pelo a un lado", { mesa: { at: [1e-9, 0, 0.2] } }], ["la mesa, un pelo más alta", { mesa: { size: [0.8, 0.8, 0.4 + 1e-12] } }], ["otro mueble al lado", { prev: [{ op: "mesh.box", name: "taburete", size: [0.3, 0.3, 0.35], at: [0.6, 0, 0.175] }] }], ["un mueble lejos", { prev: [{ op: "mesh.box", name: "armario", size: [1, 1, 2], at: [9, 9, 1] }] }], ["los muebles en otro orden", { swap: true }],
    ["la semilla", { tela: { seed: 2 } }], ["la finura", { tela: { detail: 0.06 } }], ["el tejido", { tela: { fabric: "wool" } }], ["lo que dura", { tela: { seconds: 0.35 } }], ["el viento", { tela: { wind: [1, 0, 0] } }], ["solo contra la mesa", { tela: { against: ["mesa"] } }], ["el relleno", { cojin: { fill: 0.7 } }], ["el cojín, girado", { cojin: { rotate: [0, 0, 1] } }], ["el cojín, en otro sitio", { cojin: { at: [1.2, 0, 0.2001] } }],
    ["menos caras", { menos: { ratio: 0.31 } }], ["con un tope", { menos: { ratio: undefined, error: 0.002 } }], ["la tela, estirada antes de reducir", { mid: [{ op: "object.transform", target: "tela", scale: [1, 1.0001, 1] }] }], ["el barro, más fino", { barro: { resolution: 71 } }], ["otro pelo", { pelo: { seed: 5 } }], ["más largo", { pelo: { length: 0.021 } }], ["un corte menos", { corte: { at: [-0.05, 0] } }], ["los cortes, del revés", { corte: { at: [0.03, 0, -0.05] } }], ["por otro eje", { corte: { axis: "x" } }], ["la cortina, otra semilla", { cortina: { seed: 9 } }], ["más pliegues", { cortina: { fullness: 2.1 } }], ["la cortina, en otro sitio", { cortina: { at: [0, 1.5001, 1.2] } }], ["recogida", { cortina: { tie: { height: 0.5, side: "left" } } }], ["la pared, más cerca", { pared: { at: [0, 1.6, 0.7] } }], ["la pared, un poco más cerca", { pared: { at: [0, 1.605, 0.7] } }], ["la pared, sin tocarla", { pared: { at: [0, 1.68, 0.7] } }],
  ], (k, s) => {
    const mesa = { op: "mesh.box", name: "mesa", size: [0.8, 0.8, 0.4], at: [0, 0, 0.2], ...s.mesa }, bola = { op: "mesh.sphere", name: "bola", radius: 0.12, at: [0.1, 0, 0.52], segments: 120, rings: 80 }
    ok(k.do({ ops: [...(s.prev ?? []), ...(s.swap ? [bola, mesa] : [mesa, bola])] } as any))
    return ok(k.do({ ops: [
      { op: "cloth.cover", name: "tela", on: ["mesa", "bola"], overhang: 0.15, detail: 0.05, seconds: 0.3, ...s.tela }, { op: "cloth.cushion", name: "cojin", size: [0.3, 0.3], detail: 0.05, at: [1.2, 0, 0.2], settle: true, seconds: 0.3, ...s.cojin }, ...(s.mid ?? []), { op: "mesh.decimate", target: "tela", ratio: 0.3, ...s.menos },
      { op: "clay.create", name: "barro", resolution: 70, parts: [{ name: "a", shape: "sphere", at: [0, 0, 0], radius: 0.1 }, { name: "b", shape: "capsule", from: [0, 0, 0], to: [0.2, 0, 0], radius: 0.05 }], at: [0.1, 0.1, 1.2], ...s.barro }, { op: "mesh.strands", name: "pelo", on: "mesa", faces: "top", length: 0.02, width: 0.002, density: 5000, ...s.pelo }, { op: "mesh.slice", target: "bola", axis: "z", at: [-0.05, 0, 0.03], ...s.corte },
      { op: "mesh.box", name: "pared", size: [1, 0.1, 1.4], at: [0, 1.62, 0.7], ...s.pared }, { op: "cloth.curtain", name: "cortina", width: 0.5, height: 1, at: [0, 1.5, 1.2], detail: 0.06, seconds: 0.2, ...s.cortina },
    ] } as any))
  })
})

test("uñas, pelo, paños, dibujos y pesos: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  type Scene = { dedo?: object; carne?: object[]; luego?: object[]; una?: object; craneo?: object; pelo?: object; tronco?: object; pano?: object; placa?: object; dibujo?: object; hueso?: number[]; primero?: object[]; huesos?: object[]; tubo?: object; vinculo?: object; manga?: object; como?: object }
  const loose = { name: "x", head: [5, 0, 0], tail: [5, 0, 1] }, lock = (x: number) => ({ path: [[1 + x, -0.05, 1.12], [1 + x, -0.13, 1.05], [1 + x, -0.14, 0.9]], width: 0.03 }), locks = [lock(-0.03), lock(0), lock(0.04)], rows = [[[1.8, -0.12, 0.9], [2, -0.19, 0.9], [2.2, -0.14, 0.9]], [[1.8, -0.12, 0.4], [2, -0.19, 0.4], [2.2, -0.14, 0.4]]]
  against<Scene>(["dedo", "yema", "una", "pelo", "pano", "dibujo", "pesos", "prestados"], [
    ["nada", {}], ["el dedo, un pelo más gordo", { dedo: { radius: [0.0081, 0.0079, 0.008, 0.00775, 0.0077, 0.0073, 0.00321] } }], ["el dedo, movido", { carne: [{ op: "object.transform", target: "dedo", move: [1e-6, 0, 0] }] }], ["el dedo, girado", { carne: [{ op: "object.transform", target: "dedo", rotate: [0, 0, 0.01] }] }], ["el suavizado del dedo", { carne: [{ op: "object.set", target: "dedo", smooth: 3 }] }],
    ["la uña, más ancha", { una: { width: 0.01121 } }], ["más larga", { una: { length: 0.0121 } }], ["un poco más allá", { una: { at: [0.0001, -0.02, 0.042] } }], ["torcida", { una: { along: [0.01, 0, 1] } }], ["mirando a otro lado", { una: { out: [0.05, -1, 0] } }], ["con más punta", { una: { free: 0.001 } }],
    ["el cráneo, un pelo más grande", { craneo: { radius: 0.1201 } }], ["el cráneo, en otro sitio", { craneo: { at: [1, 0, 1.0001] } }], ["los mechones, en otro orden", { pelo: { locks: [...locks].reverse() } }], ["un mechón más fino", { pelo: { locks: [{ ...locks[0], width: 0.0299 }, locks[1], locks[2]] } }], ["un punto de un mechón", { pelo: { locks: [locks[0], locks[1], lock(0.040001)] } }], ["otra semilla de pelo", { pelo: { seed: 2 } }], ["más hebras", { pelo: { strands: 9 } }], ["sin cráneo debajo", { pelo: { on: undefined } }],
    ["el tronco, más gordo", { tronco: { radius: 0.2001 } }], ["el paño, más separado", { pano: { lift: 0.0051 } }], ["un pliegue", { pano: { folds: [{ from: [0.5, 0], to: [0.5, 1], depth: 0.01, width: 0.05 }] } }], ["arrugas", { pano: { crumple: { size: 0.05, depth: 0.003 } } }], ["otras arrugas", { pano: { crumple: { size: 0.05, depth: 0.003, seed: 2 } } }], ["una fila, del revés", { pano: { rows: [rows[0], [...rows[1]].reverse()] } }],
    ["la placa, más fina", { placa: { segments: 49 } }], ["la placa, solo por detrás", { luego: [{ op: "mesh.transform", target: "placa", faces: { where: "c.y > 0.04 && c.y < 0.07" }, move: [0, 0.002, 0] }] }], ["el dibujo, más hondo", { dibujo: { depth: -0.0021 } }], ["más arriba", { dibujo: { at: [3, -0.1, 0.501] } }], ["otro trazo", { dibujo: { outline: { line: [[-0.03, 0], [0.03, 0.021]], width: 0.008 } } }], ["girado", { dibujo: { turn: 1 } }],
    ["un hueso, un pelo más arriba", { hueso: [4, 0, 0.5000001] }], ["con un hueso suelto que no cuenta, el último", { huesos: [loose], vinculo: { without: ["x"] }, como: { without: ["x"] } }], ["y el primero", { primero: [loose], vinculo: { without: ["x"] }, como: { without: ["x"] } }], ["un hueso más", { huesos: [{ name: "c", parent: "b", head: [4, 0, 1], tail: [4, 0, 1.2] }] }], ["el tubo, más gordo", { tubo: { radius: 0.1001 } }], ["menos liso", { vinculo: { smooth: 1 } }], ["sin un hueso", { vinculo: { without: ["b"] } }], ["la manga, más ancha", { manga: { radius: 0.1201 } }], ["la manga, más larga", { manga: { height: 0.7 } }], ["la manga, sin un hueso", { como: { without: ["b"] } }],
  ], (k, s) => {
    const mid = s.hueso ?? [4, 0, 0.5]
    ok(k.do({ ops: [
      { op: "clay.create", name: "dedo", resolution: 70, blend: 0, parts: [{ name: "f", shape: "limb", path: [[0, 0, 0], [0, 0, 0.02], [0, 0, 0.026], [0, 0.0004, 0.033], [0, 0.0004, 0.039], [0, 0.0006, 0.045], [0, 0.0012, 0.049]], radius: [0.0081, 0.0079, 0.008, 0.00775, 0.0077, 0.0073, 0.0032], ...s.dedo }] }, { op: "clay.bake", target: "dedo" }, ...(s.carne ?? []),
      { op: "mesh.sphere", name: "craneo", radius: 0.12, at: [1, 0, 1], ...s.craneo }, { op: "mesh.cylinder", name: "tronco", radius: 0.2, height: 1, at: [2, 0, 0.5], ...s.tronco }, { op: "mesh.sphere", name: "placa", radius: 0.1, segments: 48, rings: 32, at: [3, 0, 0.5], ...s.placa },
      { op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1, segments: 20, rings: 12, at: [4, 0, 0.5], ...s.tubo }, { op: "mesh.cylinder", name: "manga", radius: 0.12, height: 0.6, segments: 16, rings: 8, at: [4, 0, 0.5], ...s.manga },
      { op: "rig.create", name: "huesos", bones: [...(s.primero ?? []), { name: "a", head: [4, 0, 0], tail: mid }, { name: "b", parent: "a", head: mid, tail: [4, 0, 1] }, ...(s.huesos ?? [])] }, ...(s.luego ?? []),
    ] } as any))
    return ok(k.do({ ops: [
      { op: "mesh.nail", on: "dedo", at: [0, -0.02, 0.042], along: [0, 0, 1], width: 0.0112, length: 0.012, detail: 0.0006, name: "una", ...s.una }, { op: "hair.create", name: "pelo", on: "craneo", locks, strands: 8, ...s.pelo }, { op: "cloth.panel", name: "pano", rows, on: ["tronco"], lift: 0.005, detail: 0.02, ...s.pano },
      { op: "mesh.imprint", target: "placa", outline: { line: [[-0.03, 0], [0.03, 0.02]], width: 0.008 }, at: [3, -0.1, 0.5], depth: -0.002, ...s.dibujo }, { op: "rig.bind", target: "tubo", rig: "huesos", ...s.vinculo }, { op: "rig.bind", target: "manga", rig: "huesos", like: "tubo", ...s.como },
    ] } as any))
  })
})

test("una tela cualquiera que se suelta: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  type Scene = { pano?: object; antes?: object[]; mesa?: object; cae?: object; patron?: number }
  const once = { op: "cloth.simulate", target: "trapo", detail: 0.06, seconds: 0.1 }
  against<Scene>(["suelta"], [
    ["nada", {}], ["la tela, un pelo más ancha", { pano: { size: [0.6001, 0.6] } }], ["en otro sitio", { pano: { at: [0.0001, 0, 0.6] } }], ["un vértice", { antes: [{ op: "mesh.transform", target: "trapo", faces: "all", move: [0, 0, 0.0001] }] }], ["estirada", { antes: [{ op: "object.transform", target: "trapo", scale: [1.001, 1, 1] }] }], ["ya simulada una vez", { antes: [once] }], ["ya simulada y movida, con el mismo patrón", { antes: [once, { op: "mesh.transform", target: "trapo", faces: { where: "c.x > 0.1" }, move: [0, 0, 0.01] }] }], ["ya simulada, con otro patrón", { antes: [once], patron: 1.01 }],
    ["la mesa, un pelo más alta", { mesa: { size: [0.3, 0.3, 0.5001] } }], ["la mesa, escondida", { antes: [{ op: "object.set", target: "mesa", visible: false }] }], ["sujeta por otro lado", { cae: { pin: { where: "x > 0.29" } } }], ["sin sujetar", { cae: { pin: undefined } }], ["el tejido", { cae: { fabric: "silk" } }], ["con tope de caras", { cae: { faces: 700 } }], ["con el tope una cara más alto", { cae: { faces: 701 } }], ["con tope y grosor", { cae: { faces: 700, thickness: 0.004 } }], ["el grosor", { cae: { thickness: 0.0031 } }], ["la gravedad", { cae: { gravity: [0.1, 0, -9.81] } }], ["el viento", { cae: { wind: [1, 0, 0] } }], ["lo que dura", { cae: { seconds: 0.45 } }], ["la finura", { cae: { detail: 0.05 } }],
  ], (k, s) => {
    ok(k.do({ ops: [{ op: "mesh.plane", name: "trapo", size: [0.6, 0.6], at: [0, 0, 0.6], ...s.pano }, { op: "mesh.box", name: "mesa", size: [0.3, 0.3, 0.5], at: [0, 0, 0.25], ...s.mesa }, ...(s.antes ?? [])] } as any))
    if (s.patron) {
      const { state } = k.doc, o = state.objects.get("trapo")!, objects = new Map(state.objects).set("trapo", { ...o, pattern: { ...o.pattern!, P: o.pattern!.P.map((x) => x * s.patron!) } })
      k.doc.commit({ ...state, objects }, "otro patrón", "ia", [])
    }
    return ok(k.do({ ops: [{ op: "cloth.simulate", target: "trapo", pin: { where: "x < -0.29" }, detail: 0.06, seconds: 0.3, ...s.cae }] } as any))
  })
})

test("cabezas y dedos de una mano: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  against<object>(["rostro"], [["nada", {}], ["los ojos", { face: { eyeUp: 11 } }], ["la mandíbula", { face: { jaw: 38 } }], ["los pómulos", { face: { cheek: 40.5 } }], ["solo el cuello", { face: { neck: 40 } }], ["la estatura", { height: 0.2401 }]], (k, s) => ok(k.do({ ops: [{ op: "head.create", name: "cabeza", detail: 0.4, ...s }] } as any)))
  type Hand = { pulgar?: number; largo?: number; palma?: number[]; ancha?: number }
  against<Hand>(["dedos"], [["nada", {}], ["el pulgar, más abierto", { pulgar: -0.079 }], ["un dedo, más largo", { largo: 0.0835 }], ["la palma, un pelo a un lado", { palma: [0.2701, 0, 0.812] }], ["los mismos vértices, un poco más abiertos", { ancha: 1.02 }]], (k, { pulgar = -0.078, largo = 0.083, palma = [0.27, 0, 0.812], ancha = 1 }) => {
    return ok(k.do({ ops: [{ op: "clay.create", name: "mano", resolution: 84, blend: 0.004, parts: [
      { name: "palma", shape: "box", at: palma, size: [0.026, 0.084, 0.088], round: 0.013 }, { name: "muneca", shape: "capsule", from: [0.27, 0.004, 0.88], to: [0.27, 0, 0.83], radius: 0.024 }, { name: "tenar", shape: "ellipsoid", at: [0.262, -0.026, 0.822], radii: [0.018, 0.02, 0.034] }, { name: "pulgar", shape: "capsule", from: [0.264, -0.038, 0.818], to: [0.256, pulgar, 0.762], radius: 0.0115, radius2: 0.0095 },
      ...[0.074, largo, 0.076, 0.06].map((l, i) => { const y = -0.039 + 0.0195 * (i + 0.5); return { name: `dedo ${i}`, shape: "capsule", from: [0.27, y, 0.78], to: [0.27, y * 1.12, 0.772 - l], radius: 0.0088, radius2: 0.0076 } }),
    ] }, { op: "clay.bake", target: "mano" }, { op: "mesh.transform", target: "mano", faces: "all", scale: [1, ancha, 1] }, { op: "rig.create", name: "ana", bones: [{ name: "brazo", head: [0.24, 0.01, 1.13], tail: [0.27, 0, 0.87] }, { name: "mano.l", parent: "brazo", head: [0.27, 0, 0.87], tail: [0.27, -0.004, 0.68] }] }, { op: "rig.bind", target: "mano", rig: "ana", mode: "auto" }, { op: "rig.fingers", target: "ana", hands: ["mano.l"] }] } as any))
  })
})

test("una cabellera pelo a pelo: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  const guide = (x: number, end = 0.95): number[][] => [[x, -0.02, 1.118], [x * 1.4, -0.09, 1.12], [x * 1.7, -0.135, 1.02], [x * 1.8, -0.14, end]], guides = [guide(-0.03), guide(0.01), guide(0.04)]
  against<{ craneo?: object; pelo?: object }>(["melena"], [
    ["nada", {}], ["el cráneo, un pelo más grande", { craneo: { radius: 0.1201 } }], ["el cráneo, en otro sitio", { craneo: { at: [0, 0, 1.0001] } }], ["una guía, un pelo más larga", { pelo: { guides: [guides[0], guide(0.01, 0.9499), guides[2]] } }], ["una guía menos", { pelo: { guides: guides.slice(1) } }],
    ["un pelo más", { pelo: { count: 121 } }], ["más onda", { pelo: { wave: 0.0031 } }], ["otra semilla", { pelo: { seed: 2 } }], ["cada guía, un mechón", { pelo: { each: true } }], ["otro color en la punta", { pelo: { end: "#6b4328" } }], ["más finos", { pelo: { radius: 0.00004 } }],
  ], (k, s) => ok(k.do({ ops: [{ op: "mesh.sphere", name: "craneo", radius: 0.12, at: [0, 0, 1], segments: 32, rings: 20, ...s.craneo }, { op: "hair.groom", name: "melena", on: "craneo", guides, count: 120, reach: 0.02, segments: 6, ...s.pelo }] } as any)))
})

test("una cabellera repartida en mechones: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  const guide = (x: number, end = 0.9): number[][] => [[x, -0.02, 1.118], [x * 1.4, -0.09, 1.12], [x * 1.7, -0.135, 1.02], [x * 1.8, -0.14, end]]
  against<{ pelo?: object; huesos?: object; cuello?: number }>(["mechones"], [
    ["nada", {}], ["el pelo, un poco más largo", { pelo: { guides: [guide(-0.05), guide(0.0, 0.8999), guide(0.05)] } }], ["un mechón más", { huesos: { count: 5 } }], ["un hueso más en cada uno", { huesos: { joints: 4 } }], ["pegado hasta más abajo", { huesos: { hold: 0.2 } }],
  ], (k, s) => ok(k.do({ ops: [{ op: "mesh.sphere", name: "craneo", radius: 0.12, at: [0, 0, 1], segments: 32, rings: 20 }, { op: "hair.groom", name: "melena", on: "craneo", guides: [guide(-0.05), guide(0.0), guide(0.05)], count: 120, reach: 0.02, segments: 6, ...s.pelo }, { op: "rig.create", name: "ana", bones: [{ name: "cuello", head: [0, 0, 0.7], tail: [0, 0, 0.9] }, { name: "cabeza", parent: "cuello", head: [0, 0, 0.9], tail: [0, 0, 1.1] }] }, { op: "hair.rig", target: "melena", rig: "ana", bone: "cabeza", count: 4, joints: 3, ...s.huesos }] } as any)))
})

test("un suelo de cerca: con lo de antes en memoria sale lo mismo que de cero, se cambie lo que se cambie", () => {
  const rows = (up = 0) => Array.from({ length: 12 }, (_, j) => Array.from({ length: 12 }, (_, i) => 0.9 * Math.max(0, Math.min(1, (i - 3) / 4)) ** 2 + 0.01 * j + (i === 3 && j === 4 ? up : 0))), relief = [{ kind: "chips", size: 0.1, height: 0.02, where: { tilt: [10, 30] } }], marks = { hielo: [{ weight: 1, where: { hollow: [0, 0.05] } }] }
  against<object>(["suelo"], [
    ["nada", {}], ["una altura, un pelo", { heights: { cell: 0.1, rows: rows(1e-4) } }], ["la casilla", { heights: { cell: 0.1001, rows: rows() } }], ["la esquina", { heights: { cell: 0.1, from: [0.01, 0], rows: rows() } }], ["el camino", { path: [[0.3, 0], [0.8, 1]] }], ["lo fino", { finest: 0.031 }], ["lo basto", { coarsest: 0.14 }], ["hasta dónde", { near: 0.21 }], ["cómo crece", { spread: 0.6 }],
    ["los cantos vivos", { crisp: 0.4 }], ["un mapa más fino", { heights: { cell: 0.1, rows: rows(), finer: [{ cell: 0.05, from: [0.2, 0.2], rows: [[0, 0, 0], [0, 0.01, 0], [0, 0, 0]] }] } }], ["una marca dibujada", { marks: { a: [{ kind: "map", map: { cell: 0.05, from: [0.2, 0.2], rows: [[0, 1], [1, 0]] }, weight: 1 }] } }], ["otro camino fino", { detail: [{ path: [[1, 0.2], [1, 1]], size: 0.031 }] }], ["los contornos", { fray: [{ size: 0.2, by: 0.02 }] }], ["el relieve, más alto", { relief: [{ ...relief[0], height: 0.021 }] }], ["dónde actúa", { relief: [{ ...relief[0], where: { tilt: [10, 31] } }] }], ["en unos sitios", { relief: [{ ...relief[0], where: { at: [[0.5, 0.5, 0.2]] } }] }], ["otra semilla", { relief: [{ ...relief[0], seed: 9 }] }],
    ["la marca", { marks: { hielo: [{ weight: 0.9, where: { hollow: [0, 0.05] } }] } }], ["con otro nombre", { marks: { agua: marks.hielo } }], ["una pisada", { prints: [{ at: [0.3, 0.5] }] }], ["la pisada, girada", { prints: [{ at: [0.3, 0.5], turn: 20 }] }], ["cerrado", { depth: 0.1 }],
  ], (k, more) => ok(k.do({ ops: [{ op: "mesh.ground", name: "suelo", heights: { cell: 0.1, rows: rows() }, path: [[0.3, 0], [0.3, 1]], finest: 0.03, coarsest: 0.08, near: 0.2, spread: 0.3, relief, marks, ...more }] } as any)))
})

test("una caída con lo de antes en memoria acaba igual que de cero, se cambie lo que se cambie", () => {
  type Scene = { mesa?: object; libro?: object; bola?: object; mid?: object[]; cae?: object; after?: object[] }
  against<Scene>(["caida"], [
    ["nada", {}], ["la mesa, un pelo a un lado", { mesa: { at: [1e-6, 0, 0.2] } }], ["la mesa, un pelo más alta", { mesa: { size: [0.8, 0.8, 0.4 + 1e-6] } }], ["lo de debajo, dos décimas más alto", { libro: { at: [0.1, 0.05, 0.4152] } }], ["lo de debajo, un poco girado", { libro: { rotate: [0, 3, 20] } }], ["la bola, desde otro sitio", { bola: { at: [0.1001, 0, 0.9] } }], ["la bola, más grande", { bola: { radius: 0.1201 } }], ["escondido lo de debajo", { mid: [{ op: "object.set", target: "libro", visible: false }] }], ["la mesa, con un modificador", { mid: [{ op: "modifier.add", target: "mesa", type: "array", count: 2, offset: [0.7, 0, 0] }] }],
    ["el suelo, más bajo", { mid: [{ op: "object.delete", target: "mesa" }, { op: "object.delete", target: "libro" }, { op: "scene.set", floorHeight: -0.3 }] }], ["más rozamiento", { cae: { friction: 0.6 } }], ["contra la mesa sola", { cae: { against: ["mesa"] } }], ["otra que cae con ella", { cae: { target: ["bola", "dado"] } }], ["las dos, del revés", { cae: { target: ["dado", "bola"] } }], ["una más pesada", { cae: { target: ["bola", "dado"], density: { dado: 20 } } }], ["que empuja", { cae: { push: [0.3, 0, 0] } }],
  ], (k, s) => {
    ok(k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [0.8, 0.8, 0.4], at: [0, 0, 0.2], ...s.mesa }, { op: "mesh.box", name: "libro", size: [0.2, 0.15, 0.03], at: [0.1, 0.05, 0.415], rotate: [0, 0, 20], ...s.libro }, { op: "mesh.sphere", name: "bola", radius: 0.12, at: [0.1, 0, 0.9], segments: 120, rings: 80, ...s.bola }, { op: "mesh.box", name: "dado", size: [0.1, 0.1, 0.1], at: [0.12, 0.02, 1.3], rotate: [10, 20, 30] }, ...(s.mid ?? [])] } as any))
    return ok(k.do({ ops: [{ op: "object.drop", target: ["bola"], seconds: 0.5, ...s.cae }] } as any))
  })
})

test("todas las cuentas que se recuerdan tienen arriba sus cambios mínimos", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url)), kinds = new Set(readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).flatMap((f) => [...readFileSync(join(src, f), "utf8").matchAll(/\b(?:memo|kept)\("([a-z]+)", /g)].map((m) => m[1])))
  assert.ok(kinds.size >= 15)
  assert.deepEqual([...kinds].filter((k) => !tried.has(k)).sort(), [], "les faltan casos: con otro dato podrían devolver algo viejo sin que nadie lo viera")
})

test("lo que mira fuera del documento solo se recuerda si se puede comprobar que sigue igual", () => {
  forgetKept()
  const k = new Kulture(home()), full = paint(k, "pared.png", 64, 64, quarters), long = (more: string): string => `for (const i of range(240)) mesh.sphere("bola", { radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] })\n${more}`
  const kept = (script: string): boolean => {
    const empty = new Kulture(k.root)
    ok(empty.do({ script }))
    writeKept(true)
    return redone({ agent: "ia", ask: { script, args: undefined, library: undefined } }, new Kulture(k.root).doc.state) !== null
  }, again = (script: string): boolean => redone({ agent: "ia", ask: { script, args: undefined, library: undefined } }, new Kulture(k.root).doc.state) !== null
  const wall = long('material.create("pared", { photo: { color: "pared.png", size: 1 } })\nmaterial.assign("bola", { material: "pared" })')
  // En segundos justos, para poder dejarla luego con la misma fecha
  const atime = new Date(1.7e12), mtime = new Date(1.7e12)
  utimesSync(full, atime, mtime)
  assert.ok(kept(wall), "con la foto igual tenía que estar")
  utimesSync(full, atime, new Date(mtime.getTime() + 2000))
  assert.ok(!again(wall), "la foto es otra y ha dado lo de antes")
  utimesSync(full, atime, mtime)
  assert.ok(again(wall))
  writeFileSync(full, Buffer.concat([readFileSync(full), Buffer.of(0)]))
  utimesSync(full, atime, mtime)
  assert.ok(!again(wall), "la foto mide otra cosa y ha dado lo de antes")
  assert.ok(kept(long('mesh.text("rotulo", { text: "HOLA", size: 0.1, depth: 0.01 })')), "un tipo de letra que sigue igual se comprueba")
  // El historial y el nombre del proyecto no están en el documento
  for (const what of ["history", "scene"]) assert.ok(!kept(long(`return ask({ what: "${what}" })`)), `ha recordado lo que contó ask ${what}`)
  assert.ok(kept(long('return ask({ what: "health", object: "bola" })')))
})

test("ninguna operación mira fuera del documento sin decirlo", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url)), seen = new Map<string, string>(), read = (file: string): void => {
    if (seen.has(file)) return
    const code = readFileSync(file, "utf8")
    seen.set(file, code)
    for (const [, from] of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?"(\.[^"]+)"/gm)) read(join(dirname(file), from))
  }
  for (const f of ["core/ops.ts", "ops/index.ts", "script/host.ts"]) read(join(src, f))
  assert.ok(seen.size > 200)
  // Estos sí leen algo, y no cambia lo que sale: cuánta memoria hay, cuántos hilos, cuánto se tarda, o son ellos los que recuerdan
  const fine = ["core/common.ts", "core/compiled.ts", "core/doc.ts", "core/ident.ts", "core/made.ts", "core/manners.ts", "core/memo.ts", "core/ops.ts", "fluid/skins.ts", "ops/clay.ts", "script/run.ts", "side/ahead.ts", "side/pool.ts", "core/threads.ts", "io/binary.ts", "io/files.ts", "io/prints.ts", "io/safe.ts", "sound/files.ts"]
  const outs = [...seen].filter(([, code]) => /node:(?:fs|os|child_process|net|http)"|Date\.now\(|new Date\(|performance\.now\(|Math\.random\(|process\.env/.test(code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")) && !/\boutside\(/.test(code)).map(([f]) => relative(src, f).replaceAll("\\", "/")).filter((f) => !fine.includes(f))
  assert.deepEqual(outs, [], "leen de fuera y no lo dicen con outside() (core/outside.ts)")
})

test("los pesos que esperan a que alguien los mire se recuerdan sin calcularlos", () => {
  forgetKept()
  const k = new Kulture(home()), script = `for (const i of range(240)) mesh.sphere("bola", { radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] })
mesh.cylinder("tubo", { radius: 0.1, height: 1, segments: 64, rings: 60, at: [0, 0, 0.5] })
rig.create("huesos", { bones: [{ name: "a", head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] })
rig.bind("tubo", { rig: "huesos" })
rig.edit("huesos", { set: [{ bone: "b", head: [0, 0, 0.4] }] })`
  const first = ok(k.do({ script })), skin = k.doc.state.objects.get("tubo")!.skin!
  assert.ok(weightsWait(skin), "la prueba no llega a lo que quiere probar")
  writeKept(true)
  k.history({ action: "undo" })
  const again = ok(k.do({ script })), back = k.doc.state.objects.get("tubo")!.skin!
  assert.ok(again.ms < first.ms / 3)
  assert.ok(weightsWait(back) && back !== skin)
  assert.deepEqual([...back.w], [...skin.w])
  assert.deepEqual([...back.idx], [...skin.idx])
  // Y el siguiente guion, que parte de ahí, reconoce el documento
  const next = `${LONG}\nobject.set("tubo", { name: "otro" })`
  ok(k.do({ script: next }))
  writeKept(true)
  k.history({ action: "undo" })
  k.history({ action: "undo" })
  ok(k.do({ script }))
  assert.ok(redone({ agent: "ia", ask: { script: next, args: undefined, library: undefined } }, k.doc.state))
})

test("un componente que mira a otro objeto se rehace si ese ha cambiado, aunque todo venga de la memoria", () => {
  forgetKept()
  const script = `for (const i of range(240)) mesh.sphere("bola", { radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] })
mesh.box("caja", { size: [1, 1, 1] })
component.create("tapa", { script: 'const b = bounds("caja")\\nmesh.box("tablero", { size: [b.size.x, b.size.y, 0.1], at: [0, 0, 0.05] })' })`
  const root = home(), k = new Kulture(root), grow = (k: Kulture): number => {
    ok(k.do({ ops: [{ op: "object.transform", target: "caja", scale: [2, 1, 1] }] }))
    return [...k.doc.state.objects.values()].find((o) => o.name === "tablero")!.mesh!.bbox().max[0]
  }
  ok(k.do({ script }))
  writeKept(true)
  const other = new Kulture(root)
  assert.ok(redone({ agent: "ia", ask: { script, args: undefined, library: undefined } }, other.doc.state))
  ok(other.do({ script }))
  assert.equal(grow(other), grow(k))
  assert.ok(grow(other) > 0.9, "el tablero no ha seguido a la caja")
})

test("lo que se recuerda respeta lo que otro ha reservado después, también si solo cambia de color, y dice en qué operación tropieza", () => {
  forgetKept()
  const k = new Kulture(home()), many = Array.from({ length: 240 }, (_, i) => ({ op: "mesh.sphere", name: "bola", radius: 0.1, segments: 96, rings: 64, at: [i * 0.3, 0, 0] }))
  ok(k.do({ agent: "a", ops: [{ op: "material.create", name: "piel", color: "#aa7755" }, { op: "mesh.box", name: "mano", material: "piel" }, { op: "mesh.box", name: "pie", at: [2, 0, 0] }] }))
  for (const [last, what] of [[{ op: "material.update", id: "piel", color: "#00ff00" }, /material "piel" lo lleva "mano"/], [{ op: "object.transform", target: "mano", move: [0, 0, 1] }, /"mano"/]] as [object, RegExp][]) {
    const ops = [...many, last] as any, seen: string[][] = []
    ok(k.do({ agent: "b", ops }))
    writeKept(true)
    k.history({ action: "undo", agent: "b" })
    assert.ok(redone({ agent: "b", ask: ops }, k.doc.state), "no se ha apuntado")
    // Sin nada reservado sale, y al visor se le dice lo que hay que volver a pintar
    const off = k.on((e: any) => { if (e.type === "op") seen.push(e.objects.map((o: { id: string }) => o.id)) })
    ok(k.do({ agent: "b", ops }))
    off()
    assert.ok(seen.at(-1)!.includes("mano"))
    k.history({ action: "undo", agent: "b" })
    k.session({ agent: "a", reserve: "mano" })
    const before = k.doc.state, { error } = k.do({ agent: "b", ops }) as any
    assert.equal(error?.code, "reserved")
    assert.match(error.message, what)
    assert.equal(error.opIndex, 240)
    assert.ok(k.doc.state === before, "ha cambiado el documento")
    k.session({ agent: "a", release: true })
  }
})

test("una operación que falla a mitad no deja la cuenta de las demás a medias", () => {
  const tx = new Tx(new Kulture(home()).doc.state, "ia"), base = tx.state, touched = tx.materialsTouched
  runOp(tx, base, { op: "material.create", name: "rojo", color: "#ff0000" }, "")
  assert.throws(() => runOp(tx, base, { op: "mesh.box", name: "mal", size: "grande" }, ""))
  assert.equal(tx.running, 0)
  assert.equal(tx.materialsTouched, touched)
  assert.deepEqual([...touched], ["rojo"])
  assert.deepEqual(runOp(tx, base, { op: "mesh.box", name: "bien" }, "").created, ["bien"])
})

test("por el servidor, en sus hilos, también se recuerda de una vez para otra: el primer guion y el que va encima", async () => {
  const root = home(), made = join(root, ".kulture", "hecho"), next = LONG.replaceAll("bola", "canica"), asked = (): number => (existsSync(made) ? readdirSync(made).filter((f) => f.startsWith("pedido-")).length : 0)
  const life = async (): Promise<{ answers: Record<string, any>[]; state: unknown }> => {
    const k = new Kulture(root), desk = new Desk(k), answers: Record<string, any>[] = []
    // Lo que hace un hilo le llega a otro con sus medidas apretadas
    ok(k.do({ ops: [{ op: "mesh.box", name: "suelo" }] }))
    for (const [n, script] of [LONG, next].entries()) {
      answers.push(ok(await desk.do({ script })))
      for (let i = 0; i < 100 && asked() <= n; i++) await new Promise((r) => setTimeout(r, 50))
    }
    const state = whole(k.doc.state)
    await desk.close()
    await k.close()
    return { answers, state }
  }
  const first = await life()
  assert.equal(asked(), 2, "no se han apuntado los dos")
  // El reloj baila con el ordenador ocupado: de lo recordado vale la vez más rápida de tres. Sin recordar, las tres tardarían como la primera
  const best = first.answers.map(() => Infinity), quick = (): boolean => best.every((ms, n) => ms < first.answers[n].ms / 2)
  for (let turn = 0; turn < 3 && !quick(); turn++) {
    const again = await life()
    assert.deepEqual(again.state, first.state)
    again.answers.forEach((a, n) => { assert.deepEqual(sameButTime(a), sameButTime(first.answers[n])); best[n] = Math.min(best[n], a.ms) })
  }
  assert.ok(quick(), `recordando, ${best.join(" y ")} ms; la primera vez, ${first.answers.map((a) => a.ms).join(" y ")}`)
})

test("sobre un proyecto abierto del disco se recuerda igual, y las medidas de cada malla siguen ahí", async () => {
  forgetKept()
  const root = home(), k = new Kulture(root), curve = Array.from({ length: 60 }, (_, i) => [i * 0.05, Math.sin(i), 0.1]), next = LONG.replaceAll("bola", "canica")
  ok(k.do({ ops: [{ op: "mesh.tube", name: "tubo", path: curve, radius: 0.02 }, { op: "mesh.sphere", name: "grande", segments: 500, rings: 300, at: [0, 3, 0] }] } as any))
  const loose = k.doc.state.objects.get("tubo")!.source!, was = print(loose), params = structuredClone(loose.params)
  k.io({ action: "save", file: "tubo.kulture.json" })
  const open = (): Kulture => { const o = new Kulture(root); o.io({ action: "open", file: "tubo.kulture.json" }); return o }, one = open()
  assert.ok(Object.getOwnPropertyDescriptor(one.doc.state.objects.get("tubo")!.source!, "params")!.get, "la prueba no llega a lo que quiere probar")
  assert.equal(print(one.doc.state.objects.get("tubo")!.source!), was, "apretadas y sin apretar son las mismas")
  ok(one.do({ script: next }))
  writeKept(true)
  forgetKept()
  const two = open()
  assert.ok(redone({ agent: "ia", ask: { script: next, args: undefined, library: undefined } }, two.doc.state) !== null, "no se ha apuntado")
  ok(two.do({ script: next }))
  assert.deepEqual(two.doc.state.objects.get("tubo")!.source!.params, params)
  assert.deepEqual(two.doc.state.objects.get("canica.7")!.source!.params, one.doc.state.objects.get("canica.7")!.source!.params)
  assert.equal(print({ ...loose, params: { ...params, radius: 0.0200001 } }) === was, false)
  for (const x of [k, one, two]) await x.close()
})

test("un archivo dañado se rechaza antes de reservar nada, se calcula otra vez y se deja bien escrito", () => {
  const root = home(), dir = join(root, ".kulture", "hecho"), Shared = globalThis.SharedArrayBuffer
  mkdirSync(join(root, ".kulture"))
  keepMadeIn(dir)
  const args = { a: 1 }, right = () => ({ big: Float64Array.from({ length: 20_000 }, (_, i) => i / 7), small: Float32Array.from({ length: 300 }, (_, i) => i), mesh: prim.quadSphere(1, 6), text: "hola" }), want = right()
  let most = 0
  class Watched extends Shared { constructor(n: number) { super(n > 1e8 ? 8 : n); most = Math.max(most, n) } }
  /** Lo pide como en otra ejecución: sin nada en memoria. Dice si ha tenido que hacer la cuenta. */
  const ask = (what: string): boolean => {
    forgetKept()
    const was = made
    most = 0
    globalThis.SharedArrayBuffer = Watched as unknown as typeof SharedArrayBuffer
    let got: unknown
    try {
      got = counted(args, right)
    } finally {
      globalThis.SharedArrayBuffer = Shared
    }
    assert.ok(isDeepStrictEqual(got, want), `${what}: ha dado otra cosa`)
    assert.ok(most < 2e6, `${what}: ha pedido ${most} bytes`)
    writeKept(true)
    return made > was
  }
  assert.ok(ask("la primera"))
  assert.ok(!ask("otra ejecución"), "no se ha guardado")
  const files = readdirSync(dir), main = files.find((f) => f.startsWith("prueba-"))!, loose = files.find((f) => f.startsWith("lista-"))!, name = main.replace(".hecho", "")
  const hurt = (what: string, file: string, change: () => void): void => {
    const good = readFileSync(join(dir, file))
    change()
    assert.ok(ask(what), `${what}: lo ha dado por bueno`)
    assert.ok(!ask(`${what}, después`), `${what}: no se ha vuelto a escribir bien`)
    assert.ok(readFileSync(join(dir, file)).equals(good) || file === main)
  }
  // Bien escrito y con una medida imposible dentro: es lo que haría reservar sin límite
  for (const n of [2 ** 31 - 1, 5e8, -1]) hurt(`una lista de ${n}`, main, () => { const m = recall(name)!; m.lists.table[5] = n; store(name, m) })
  hurt("otra medida dicha en la cabecera", main, () => { const m = recall(name)!; store(name, { ...m, info: { ...m.info, big: ["0".repeat(64)] } }) })
  for (const file of [main, loose]) {
    const size = statSync(join(dir, file)).size
    hurt("vacío", file, () => writeFileSync(join(dir, file), ""))
    hurt("a medias", file, () => truncateSync(join(dir, file), size >> 1))
    hurt("basura", file, () => writeFileSync(join(dir, file), Buffer.alloc(size, 255)))
    // Un byte cualquiera, en doce sitios: en la cabecera, en las medidas y en los datos. En el hueco entre ellos no cambia nada, y entonces vale
    for (let k = 0; k < 12; k++) {
      const all = readFileSync(join(dir, file)), at = Math.floor((k / 12) ** 2 * size), m = recall(file.replace(".hecho", ""))!
      all[at] ^= 0x41
      writeFileSync(join(dir, file), all)
      ask(`el byte ${at} de ${size}`)
      writeKept(true)
      assert.ok(recall(file.replace(".hecho", "")) && m, `el byte ${at}: no se ha vuelto a escribir`)
    }
  }
  // Y un guion entero, lo mismo: no se pone un documento a medias
  const k = new Kulture(root), known = (): boolean => (forgetKept(), redone({ agent: "ia", ask: { script: LONG, args: undefined, library: undefined } }, new Kulture(root).doc.state) !== null)
  ok(k.do({ script: LONG }))
  writeKept(true)
  assert.ok(known())
  const script = readdirSync(dir).find((f) => f.startsWith("guion-"))!, m = recall(script.replace(".hecho", ""))!
  m.lists.table[2] = 2 ** 31 - 1
  store(script.replace(".hecho", ""), m)
  assert.ok(!known())
  // Uno entero, con el nombre de otro
  hurt("cambiado por otro", loose, () => store(loose.replace(".hecho", ""), { info: {}, lists: { l: Float64Array.from({ length: 20_000 }, () => 3) } }))
  keepMadeIn(null)
  forgetKept()
})

test("lo que espera a escribirse no crece sin fin: un guion largo, que no descansa, también lo va dejando en disco", () => {
  const root = home(), dir = join(root, ".kulture", "hecho"), files = (): number => (existsSync(dir) ? readdirSync(dir).length : 0)
  mkdirSync(join(root, ".kulture"))
  keepMadeIn(dir)
  forgetKept()
  writeKept(true)
  const big = (i: number): Float64Array => counted({ grande: i }, () => new Float64Array(1.1e6).fill(i))
  for (let i = 0; i < 3; i++) big(i)
  assert.equal(files(), 0, "se escribe al descansar")
  big(3)
  assert.ok(files() >= 8, `hay ${files()} archivos`)
  keepMadeIn(null)
  forgetKept()
})
