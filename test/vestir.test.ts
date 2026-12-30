// Vestir y dar cabeza a un personaje: paños que se apoyan sin meterse en el cuerpo, ribetes del mismo ancho vayan como vayan, pesos copiados de la
// piel, huesos que cuelgan sin tirar del cuerpo, pelo en mechones y una cabeza cuyos párpados no se pasan de cerrados.

import { test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { type PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { Probe } from "../src/query/probe.ts"
import { settledOn } from "../src/core/morph.ts"

type K = ReturnType<typeof fresh>
const run = (k: K, ...ops: object[]) => ok(k.do({ ops } as any)), obj = (k: K, id: string) => k.doc.state.objects.get(id)!
const world = (k: K, id: string): Vec3[] => { const o = obj(k, id), m = evaluatedMesh(o), W = worldMatrix(k.doc.state, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const probe = (k: K, id: string) => { const o = obj(k, id), t = trianglesOf(evaluatedMesh(o), 180); return new Probe(t.positions, t.normals, worldMatrix(k.doc.state, o)) }
const closed = (m: PolyMesh, what: string) => { for (const [, f] of m.edges()) assert.equal(f.length, 2, `${what}: arista con ${f.length} caras`); assert.ok(m.volume() > 0, `${what}: del revés`) }
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
/** Puntos de un aro de radio `r` a la altura `z`, mirado desde fuera de izquierda a derecha. */
const ring = (z: number, r: number, n = 12): Vec3[] => range(n).map((i) => { const a = (2 * Math.PI * i) / n; return [r * Math.sin(a), -r * Math.cos(a), z] })
const flat = (w: number, h: number): Vec3[][] => [h, h / 2, 0].map((z) => [[-w / 2, 0, z], [0, 0, z], [w / 2, 0, z]])

test("cloth.panel: un paño abierto y otro cerrado salen macizos, del derecho y con su grosor", () => {
  const k = fresh()
  run(k, { op: "cloth.panel", name: "pano", rows: flat(0.4, 0.3), thickness: 0.004, detail: 0.02 }, { op: "cloth.panel", name: "aro", closed: true, rows: [ring(0.3, 0.1), ring(0.2, 0.1)], thickness: 0.004, detail: 0.01 })
  closed(obj(k, "pano").mesh!, "abierto"); closed(obj(k, "aro").mesh!, "cerrado")
  const ys = world(k, "pano").map((p) => p[1])
  // Mira a −Y: su derecho queda delante
  assert.ok(Math.abs(Math.min(...ys) + 0.004) < 1e-4 && Math.abs(Math.max(...ys)) < 1e-4, `${Math.min(...ys)} ${Math.max(...ys)}`)
  const rs = world(k, "aro").filter((p) => p[2] > 0.21 && p[2] < 0.29).map((p) => Math.hypot(p[0], p[1]))
  assert.ok(Math.min(...rs) > 0.097 && Math.max(...rs) < 0.1045 && Math.max(...rs) > 0.1025, `${Math.min(...rs)} ${Math.max(...rs)}`)
})

test("cloth.panel: con `on` se aparta de todo lo que tiene debajo, también de otra prenda y de su orilla", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "cuerpo", radius: 0.15, segments: 64 })
  // Una tira por encima del cuerpo, y un paño que las cubre a las dos nacido por dentro
  run(k, { op: "cloth.panel", name: "tira", closed: true, on: "cuerpo", rows: [ring(0.03, 0.15), ring(-0.03, 0.15)], lift: 0.002, thickness: 0.004, detail: 0.008 })
  run(k, { op: "cloth.panel", name: "fajin", closed: true, on: ["cuerpo", "tira"], rows: [ring(0.07, 0.135), ring(0, 0.145), ring(-0.07, 0.135)], lift: 0.005, thickness: 0.002, detail: 0.004 })
  const inner = obj(k, "fajin"), W = worldMatrix(k.doc.state, inner), m = inner.mesh!, body = probe(k, "cuerpo"), strip = probe(k, "tira")
  let least = Infinity, most = 0
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "inner") for (const v of m.face(f)) {
    const p = m4.point(W, m.vert(v)), r = v3.len(p)
    for (const s of [body, strip]) { const n = s.nearest(p)!, d = v3.dist(p, n.point) * (v3.dot(v3.sub(p, n.point), v3.norm(p)) < 0 ? -1 : 1); if (Math.abs(p[2]) < 0.028 || s === body) least = Math.min(least, d) }
    most = Math.max(most, r)
  }
  assert.ok(least > 0.0009, `se queda a ${least} m de lo de debajo`)
  // La orilla de la tira no lo rasga: sus cuadros siguen siendo cuadros
  const cells = range(m.nf).filter((f) => m.regionOf(f) === "inner").map((f) => { const c = m.face(f).map((v) => m4.point(W, m.vert(v))); return v3.len(v3.cross(v3.sub(c[2], c[0]), v3.sub(c[3], c[1]))) / 2 }).sort((a, b) => a - b)
  assert.ok(cells[0] > 0.55 * cells[cells.length >> 1] && cells.at(-1)! < 1.8 * cells[cells.length >> 1], `de ${cells[0]} a ${cells.at(-1)}, y lo normal es ${cells[cells.length >> 1]}`)
  // Y no sale disparado: nada se separa más de lo que hace falta
  assert.ok(most < 0.17, `llega a ${most} m del centro`)
})

test("cloth.panel: el ribete mide lo mismo de través aunque la orilla vaya inclinada, y sobresale lo pedido", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "oro", color: "#c49a5c" }, { op: "cloth.panel", name: "pico", rows: [[[-0.2, 0, 0.3], [0, 0, 0.3], [0.2, 0, 0.3]], [[-0.2, 0, 0.2], [0, 0, 0.1], [0.2, 0, 0]]], trim: { edges: ["bottom"], width: 0.02, height: 0.003, material: "oro" }, thickness: 0.002, detail: 0.01 })
  const o = obj(k, "pico"), m = o.mesh!, W = worldMatrix(k.doc.state, o), n = v3.norm([0.2, 0, 0.4]), far: number[] = [], ys: number[] = []
  closed(m, "con ribete")
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "trim") for (const v of m.face(f)) { const p = m4.point(W, m.vert(v)); if (Math.abs(p[0]) < 0.15) far.push(v3.dot(v3.sub(p, [0, 0, 0.1]), n)), ys.push(p[1]) }
  assert.ok(Math.abs(Math.max(...far) - 0.02) < 0.0012, `mide ${Math.max(...far)} de ancho`)
  assert.ok(Math.abs(Math.min(...ys) + 0.005) < 2e-4, `sobresale hasta ${Math.min(...ys)}`)
  assert.deepEqual([...o.materials].sort(), ["oro"])
})

test("cloth.panel: un pliegue levanta la tela donde se pide, y los puntos de cada fila se corresponden", () => {
  const k = fresh()
  run(k, { op: "cloth.panel", name: "liso", rows: flat(0.4, 0.4), folds: [{ from: [0.5, 0], to: [0.5, 1], depth: 0.02, width: 0.03 }], detail: 0.01, thickness: 0.001 })
  const P = world(k, "liso"), top = (x: number) => Math.min(...P.filter((p) => Math.abs(p[0] - x) < 0.011 && Math.abs(p[2] - 0.2) < 0.03).map((p) => p[1]))
  assert.ok(top(0) < -0.018 && top(0.15) > -0.0025, `${top(0)} ${top(0.15)}`)
  // Con los mismos puntos en las dos filas, la esquina de abajo queda debajo de su punto de arriba aunque los tramos midan distinto
  run(k, { op: "cloth.panel", name: "esquina", rows: [{ points: [[-0.2, 0, 0.2], [-0.1, 0, 0.2], [0.2, 0, 0.2]], sharp: true }, { points: [[-0.2, 0, 0], [-0.1, 0, -0.1], [0.2, 0, 0]], sharp: true }], detail: 0.02, thickness: 0.001 })
  const low = world(k, "esquina").reduce((a, p) => (p[2] < a[2] ? p : a))
  assert.ok(Math.abs(low[0] + 0.1) < 1e-3 && low[2] < -0.0995, `la punta está en ${low}`)
  const line = new Set(world(k, "esquina").filter((p) => Math.abs(p[0] + 0.1) < 1e-4).map((p) => Math.round(p[2] * 1000)))
  assert.ok(line.size >= 15, `la columna de la esquina sube recta: ${line.size} alturas`)
})

test("cloth.panel: los pespuntes van a su distancia de la orilla", () => {
  const k = fresh()
  run(k, { op: "cloth.panel", name: "cosido", rows: flat(0.3, 0.2), stitch: { edges: ["bottom"], inset: 0.015 }, detail: 0.02, thickness: 0.002 })
  const o = obj(k, "cosido"), m = o.mesh!, W = worldMatrix(k.doc.state, o), z: number[] = [], x: number[] = []
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "stitch") for (const v of m.face(f)) { const p = m4.point(W, m.vert(v)); z.push(p[2]), x.push(p[0]) }
  assert.ok(Math.abs((Math.min(...z) + Math.max(...z)) / 2 - 0.015) < 3e-4, `${Math.min(...z)} ${Math.max(...z)}`)
  assert.ok(Math.min(...x) < -0.145 && Math.max(...x) > 0.145)
})

/** Un brazo de dos huesos dentro de un tubo, y un hueso suelto que cuelga a su lado. */
const arm = (k: K) => run(k, { op: "mesh.tube", name: "brazo", path: range(41).map((i) => [0, 0, i / 40]), radius: 0.06, segments: 16 }, { op: "rig.create", name: "r", bones: [{ name: "a", head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }, { name: "borla", parent: "b", head: [0.07, 0, 0.9], tail: [0.07, 0, 0.6], apart: true }] }, { op: "rig.bind", target: "brazo", rig: "r" })
const share = (k: K, id: string, bone: string): number => { const o = obj(k, id), i = obj(k, "r").rig!.bones.findIndex((b) => b.name === bone); let n = 0; for (let q = 0; q < o.skin!.idx.length; q++) if (o.skin!.idx[q] === i) n += o.skin!.w[q]; return n / o.skin!.n }

test("rig.bind: un hueso suelto no tira de lo que se vincula solo, y `only` lo elige", () => {
  const k = fresh(); arm(k)
  assert.equal(share(k, "brazo", "borla"), 0)
  run(k, { op: "mesh.tube", name: "flecos", path: range(9).map((i) => [0.09, 0, 0.9 - 0.3 * i / 8]), radius: 0.01 }, { op: "rig.bind", target: "flecos", rig: "r", only: ["borla"] })
  assert.ok(share(k, "flecos", "borla") > 0.999, String(share(k, "flecos", "borla")))
  // Sigue así aunque la malla cambie y se tenga que vincular otra vez
  run(k, { op: "mesh.subdivide", target: "flecos" })
  assert.ok(share(k, "flecos", "borla") > 0.999)
})

test("rig.bind { like }: la ropa sigue a la piel sin atravesarla, y lo rígido no se deforma", () => {
  const k = fresh(); arm(k)
  run(k, { op: "cloth.panel", name: "manga", closed: true, on: "brazo", rows: [ring(0.9, 0.065), ring(0.5, 0.065), ring(0.1, 0.065)], lift: 0.003, detail: 0.012, thickness: 0.002 }, { op: "mesh.box", name: "broche", size: [0.03, 0.01, 0.03], at: [0, -0.075, 0.56] })
  run(k, { op: "rig.bind", target: "manga", rig: "r", like: "brazo" }, { op: "rig.bind", target: "broche", rig: "r", like: "brazo", mode: "rigid" })
  const w = obj(k, "broche").skin!; for (let v = 1; v < w.n; v++) assert.deepEqual([...w.w.slice(v * 4, v * 4 + 4)], [...w.w.slice(0, 4)])
  run(k, { op: "rig.pose", target: "r", bones: { b: { rotate: [70, 0, 0] } } })
  const skin = probe(k, "brazo"); let worst = Infinity
  for (const p of world(k, "manga")) { const n = skin.nearest(p)!; worst = Math.min(worst, v3.dist(p, n.point) * (v3.dot(v3.sub(p, n.point), n.normal) < 0 ? -1 : 1)) }
  assert.ok(worst > 0, `se mete ${worst} m`)
  // Sin un hueso, lo suyo pasa al que lo sujeta: la prenda no se va detrás de él
  run(k, { op: "rig.pose", target: "r", reset: true }, { op: "rig.bind", target: "manga", rig: "r", like: "brazo", without: ["b"] })
  assert.equal(share(k, "manga", "b"), 0); assert.ok(Math.abs(share(k, "manga", "a") - 1) < 1e-6)
  const bad = k.do({ ops: [{ op: "rig.bind", target: "manga", rig: "r", like: "broche", bone: "a" }] } as any) as any
  assert.equal(bad.ok, false); assert.equal(bad.error.path, "like")
})

test("hair.create: el mechón nace donde se dice, no se mete en la cabeza y va del derecho", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "craneo", radius: 0.1, segments: 48 }, { op: "hair.create", name: "pelo", on: "craneo", locks: [{ path: [[0, 0, 0.1], [0.05, 0, 0.07], [0.09, 0, 0], [0.09, 0, -0.08]], width: 0.02 }], strands: 12, lift: 0.004 })
  const m = obj(k, "pelo").mesh!, P = world(k, "pelo")
  assert.ok(m.volume() > 0, "del revés"); assert.ok(Math.min(...P.map((p) => v3.dist(p, [0, 0, 0.1]))) < 0.008)
  const tip = P.reduce((a, p) => (p[2] < a[2] ? p : a)); assert.ok(Math.abs(tip[2] + 0.08) < 0.012, `la punta está en ${tip}`)
  // El eje va por fuera del cráneo: pocos puntos quedan por dentro, los del canto que lo abraza
  const deep = P.filter((p) => v3.len(p) < 0.094).length / P.length
  assert.ok(deep < 0.04, `un ${(100 * deep).toFixed(1)} % se mete más de 6 mm`)
})

test("hair.create: con los mismos tramos, dos mechones por caminos distintos tienen los mismos vértices y se pasa de uno a otro", () => {
  const k = fresh(), short = [[0, 0, 0.3], [0.02, -0.03, 0.2], [0.01, -0.05, 0.1]], long = [[0, 0, 0.3], [0.08, -0.05, 0.27], [0.16, -0.02, 0.16], [0.15, 0.03, 0.02]]
  const hair = (name: string, path: number[][], more: object = {}) => ({ op: "hair.create", name, locks: [{ path, width: 0.03 }, { path: path.map(([x, y, z]) => [x + 0.05, y, z]), width: 0.02, strands: 9 }], strands: 15, ...more })
  // Sin decir nada, cada uno los que le tocan por su largo, y la respuesta los da
  const free = (k.do({ ops: [hair("a", short), hair("b", long)] } as any) as any).results.map((r: any) => r.segments)
  assert.ok(free[0] < free[1], `tramos: ${free}`)
  const no = k.do({ ops: [{ op: "morph.make", target: "a", morph: "soplo", from: "b" }] } as any) as any
  assert.match(no.error?.details?.hint ?? no.error?.hint ?? "", /segments/)
  run(k, hair("c", short, { segments: 30 }), hair("d", long, { segments: 30 }), { op: "morph.make", target: "c", morph: "soplo", from: "d" }, { op: "morph.set", target: "c", weights: { soplo: 1 } })
  const [c, d] = [obj(k, "c"), obj(k, "d")]
  assert.deepEqual([...c.mesh!.FV], [...d.mesh!.FV])
  // Puesta entera, es el otro mechón
  const P = evaluatedMesh(c).P, off = d.mesh!.P.reduce((m, x, i) => Math.max(m, Math.abs(x - P[i])), 0)
  assert.ok(off < 1e-5, `se aparta ${off}`)
  assert.equal((k.do({ ops: [hair("e", short, { segments: 2 })] } as any) as any).ok, false)
})

test("los párpados de una cabeza no se pasan de cerrados al sumar parpadeo y gesto, y rodean el ojo", () => {
  const key = (how?: "cap" | "between" | "rest" | "open") => ({ at: [0], d: [0, 0, 1], ...(how ? { with: { of: "parpado.l", how } } : {}) })
  const keys = { "parpado.l": key("cap"), "parpado-medio.l": key("between"), "parpado-bajo.l": key("rest"), "inclina.l": key("open") }, at = (on: Record<string, number>) => settledOn({ keys, on })
  assert.deepEqual(at({ "parpado.l": 1.3, "parpado-bajo.l": 0.4, "inclina.l": 1 }), { "parpado.l": 1, "parpado-bajo.l": 0, "inclina.l": 0 })
  const half = at({ "parpado.l": 0.5, "parpado-bajo.l": 0.8 }); assert.equal(half["parpado-medio.l"], 1); assert.ok(Math.abs(half["parpado-bajo.l"] - 0.3) < 1e-9)
  assert.equal(at({ "parpado.l": -0.4 })["parpado.l"], -0.4)
})

test("head.create + rig.face: ojos en sus huesos, parpadeo con la piel y cara que cambia", () => {
  const k = fresh()
  const made = run(k, { op: "head.create", name: "cabeza", at: [0, 0, 1.6], detail: 0.5, lashes: { count: 12 }, brows: { count: 40 } }).results[0]
  assert.ok(made.morphs.includes("parpado.l") && made.morphs.includes("sonrisa.r"))
  closed(obj(k, "cabeza-ojo.l").mesh!, "ojo")
  const r = run(k, { op: "rig.face", target: "cabeza" }).results[0], rig = r.id as string
  const bones = obj(k, rig).rig!.bones, eye = bones.find((b) => b.name === "ojo.l")!
  assert.ok(eye?.apart, "el hueso del ojo es suelto"); assert.equal(obj(k, "cabeza-iris.l").skin!.bone, "ojo.l"); assert.equal(obj(k, "cabeza-cejas").skin!.bone, "cabeza")
  const again = k.do({ ops: [{ op: "rig.face", target: "cabeza" }] } as any) as any; assert.equal(again.ok, false); assert.equal(again.error.code, "no_effect")
  // Cerrar los ojos: el borde del párpado de arriba baja hasta tapar el iris, sin meterse en el ojo
  const front = (id: string, x: number, z: number) => probe(k, id).cast([x, -1, z], [0, 1, 0]), at = { x: made.eyes[0], z: made.eyes[2] }
  assert.ok(front("cabeza-cornea.l", at.x, at.z)!.t < front("cabeza", at.x, at.z)!.t, "abierto se ve el ojo")
  const w = (o: Record<string, number>) => run(k, { op: "morph.set", target: "cabeza", weights: o })
  w({ "parpado.l": 1.4 }); const shut = front("cabeza", at.x, at.z)!.t, ball = front("cabeza-cornea.l", at.x, at.z)!.t
  assert.ok(shut < ball && ball - shut < 0.006, `cerrado, la piel queda a ${ball - shut} m del ojo`)
  w({ "parpado.l": 1 }); assert.ok(Math.abs(front("cabeza", at.x, at.z)!.t - shut) < 1e-9, "pedir más de 1 no cierra más")
  w({ "parpado.l": 0 })
  const f = run(k, { op: "anim.face", target: "cabeza", mood: "smirk" }).results[0]; assert.ok(f.lids[0] > 0)
  const clip = obj(k, rig).rig!.clips["cara smirk"], on = clip.keys[0].morphs!["cabeza"]; assert.ok(on["parpado.l"] > 0 && on["sonrisa.l"] > 0.5)
  const life = Object.entries(obj(k, rig).rig!.clips).find(([n]) => n.startsWith("vida"))![1]; assert.ok(life.keys.some((q) => q.morphs?.["cabeza"]?.["parpado.l"] === 1), "parpadea con la piel")
})

test("object.append trae un personaje de otro proyecto con su esqueleto, su material y su sitio", async () => {
  const k = fresh(); arm(k)
  run(k, { op: "material.create", name: "piel", color: "#c08060" }, { op: "material.assign", target: "brazo", material: "piel" }, { op: "object.empty", name: "grupo", at: [1, 0, 0] }, { op: "mesh.box", name: "caja", size: 0.1, at: [1.5, 0, 0.2], parent: "grupo" }, { op: "rig.pose", target: "r", bones: { b: { rotate: [40, 0, 0] } } })
  const was = world(k, "brazo"); ok(await k.io({ action: "save", file: "ana" }))
  ok(await k.io({ action: "new", name: "plano" } as any)); run(k, { op: "mesh.box", name: "suelo", size: 1 })
  const r = run(k, { op: "object.append", file: "ana", objects: ["brazo", "caja"] }).results[0]
  // El esqueleto viene aunque no se pida; el grupo, no, y la caja se queda donde estaba
  assert.deepEqual([...k.doc.state.objects.keys()].sort(), ["brazo", "caja", "r", "suelo"]); assert.equal(r.objects, 3)
  const now = world(k, "brazo"); assert.ok(was.every((p, i) => v3.dist(p, now[i]) < 1e-6), "la pose es la misma")
  assert.equal(k.doc.state.materials.get("piel")?.color, "#c08060"); assert.ok(Math.abs((k.ask({ what: "object", id: "caja" }) as any).center[0] - 1.5) < 1e-6)
  const again = k.do({ ops: [{ op: "object.append", file: "ana", objects: ["caja"] }] } as any) as any; assert.equal(again.ok, false); assert.match(again.error.hint, /replace/)
  run(k, { op: "object.append", file: "ana", objects: ["ca*"], replace: true })
  const lost = k.do({ ops: [{ op: "object.append", file: "ana", objects: ["cajon"] }] } as any) as any; assert.equal(lost.error.code, "not_found")
})
