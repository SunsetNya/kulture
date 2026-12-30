// Preguntar por la imagen de una cámara: de quién es un punto y qué hay detrás (`pixel`), y qué sale, qué queda tapado y qué fuera (`seen`).
import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { eyeOf, onImage } from "../src/core/eye.ts"

const root = mkdtempSync(join(tmpdir(), "kulture-mirada-")), engines: any[] = []
after(async () => { for (const k of engines) await k.close?.(); rmSync(root, { recursive: true, force: true }) })
const scene = (...ops: object[]): any => {
  const k: any = new Kulture(root), r = k.do({ ops: [...ops, { op: "camera.create", name: "ojo", at: [0, -4, 1], lookAt: [0, 0, 1], lens: 50 }] })
  engines.push(k)
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
/** Dónde cae en la imagen un punto del mundo. */
const spot = (k: any, p: [number, number, number]): [number, number] => { const s = k.doc.state, [x, y] = onImage(eyeOf(s, s.objects.get("ojo"), s.scene.aspect), p); return [x, y] }
const wrong = (k: any, q: object): any => { try { k.ask(q) } catch (e) { return e } assert.fail("debería fallar") }

test("un punto de la imagen: de quién es, qué región, a qué distancia, y lo que tiene detrás por orden", () => {
  const k = scene({ op: "mesh.box", name: "caja", size: [1, 1, 1], at: [0, 0, 1] }, { op: "mesh.plane", name: "pared", size: [6, 6], at: [0, 2, 1], rotate: [90, 0, 0] }, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "material.assign", target: "caja", material: "rojo" })
  const r = k.ask({ what: "pixel", at: [[0.5, 0.5], spot(k, [2, 2, 1])] }), [mid, side] = r.points
  assert.equal(r.camera, "ojo")
  assert.deepEqual([mid.object, mid.material, mid.region, mid.distance, mid.point, mid.normal], ["caja", "rojo", "front", 3.5, [0, -0.5, 1], [0, -1, 0]])
  assert.equal(mid.side, undefined, "la cara de fuera no se avisa")
  assert.deepEqual(mid.behind.map((h: any) => [h.object, h.side, h.distance]).slice(0, 2), [["caja", "back", 4.5], ["pared", mid.behind[1].side, 6]])
  assert.equal(side.object, "pared")
  assert.ok(Math.abs(side.distance - Math.hypot(2, 6)) < 2e-3, `en línea recta desde el ojo: ${side.distance}`)
  // En píxeles, lo mismo que de 0 a 1
  const { aspect } = k.doc.state.scene, [x, y] = spot(k, [2, 2, 1])
  assert.equal(k.ask({ what: "pixel", at: [x * 800, (y * 800) / aspect], width: 800 }).points[0].face, side.face)
})

test("la cara de dentro se avisa, en espejo tampoco se confunde, y por un agujero se ve lo de detrás", () => {
  const k = scene({ op: "mesh.box", name: "caja", size: [1, 1, 1], at: [-0.8, 0, 1] }, { op: "object.duplicate", target: "caja", name: "espejo", mirror: "x" }, { op: "mesh.delete", target: "caja", faces: "front" },
    { op: "mesh.plane", name: "reja", size: [6, 6], at: [0, -2, 1], rotate: [90, 0, 0] }, { op: "material.create", name: "agujeros", color: "#808080", layers: [{ set: { opacity: 0 }, mask: 1 }] }, { op: "material.assign", target: "reja", material: "agujeros" })
  const at = [spot(k, [-0.8, 0.5, 1]), spot(k, [0.8, -0.5, 1])], r = k.ask({ what: "pixel", at })
  assert.deepEqual(r.points.map((p: any) => [p.object, p.side]), [["caja", "back"], ["espejo", undefined]])
  assert.match(r.note, /pieza abierta/)
  assert.ok(r.points.every((p: any) => ![p, ...(p.behind ?? [])].some((h: any) => h.object === "reja")), "la reja es toda agujero")
})

test("en otro segundo de la animación, y sin nada delante", () => {
  const k = scene({ op: "mesh.box", name: "caja", size: [1, 1, 1], at: [0, 0, 1] }, { op: "anim.tween", target: "caja", move: [5, 0, 0], start: 0, duration: 1 })
  assert.equal(k.ask({ what: "pixel", at: [0.5, 0.5], time: 0 }).points[0].object, "caja")
  assert.equal(k.ask({ what: "pixel", at: [0.5, 0.5], time: 1 }).points[0].object, null)
})

test("qué sale por una cámara: lo visto, lo tapado y lo de fuera; detrás de un cristal se ve", () => {
  const k = scene({ op: "mesh.box", name: "muro", size: [1, 0.2, 1], at: [-1, 0, 1] }, { op: "mesh.box", name: "escondida", size: [0.3, 0.3, 0.3], at: [-1.2, 1, 1] }, { op: "mesh.box", name: "vidrio", size: [1, 0.02, 1], at: [0.6, 0, 1] }, { op: "mesh.sphere", name: "tras", radius: 0.2, at: [0.7, 1, 1] },
    { op: "mesh.box", name: "lejos", size: [1, 1, 1], at: [30, 0, 1] }, { op: "mesh.box", name: "detras", size: [1, 1, 1], at: [0, -8, 1] }, { op: "material.create", name: "cristal", color: "#ffffff", transmission: 1, roughness: 0 }, { op: "material.assign", target: "vidrio", material: "cristal" })
  const r = k.ask({ what: "seen" })
  assert.deepEqual([[...r.seen].sort(), r.covered, [...r.outside].sort()], [["muro", "tras", "vidrio"], ["escondida"], ["detras", "lejos"]])
  assert.match(r.most.muro, /^\d+(\.\d)? %$/)
})

test("lo que no se entiende se explica", () => {
  const k = scene({ op: "mesh.box", name: "caja", size: [1, 1, 1], at: [0, 0, 1] })
  assert.match(wrong(k, { what: "pixel", at: [640, 360] }).details.hint, /width/)
  assert.match(wrong(k, { what: "pixel", at: [900, 10], width: 800 }).message, /fuera de la imagen/)
  assert.match(wrong(k, { what: "pixel", at: "centro" }).message, /punto de la imagen/)
  assert.match(wrong(k, { what: "pixel", at: [0.5, 0.5], id: "caja" }).message, /no es una cámara/)
})

test("justo por la arista que comparten dos triángulos no se cuela nada, ni sale dos veces lo mismo", () => {
  const k = scene({ op: "mesh.box", name: "caja", size: [1.2, 0.7, 0.8], at: [-0.5, 0, 1] }, { op: "mesh.sphere", name: "bola", radius: 0.4, segments: 24, rings: 16, at: [0.7, 0, 1] }), eye = [0, -4, 1]
  const spots: [number, number, number][] = [], m = k.doc.state.objects.get("bola").mesh
  // Los vértices y los medios de las aristas de la mitad de delante de la bola, y puntos de la diagonal de la cara de la caja
  for (let i = 0; i < 40; i++) spots.push([-1.1 + (1.2 * i) / 40 + 0.001, -0.35, 0.6 + (0.8 * i) / 40 + 0.001 * (2 / 3)])
  for (const [key] of m.edges()) { const [a, b] = m.edgeFromKey(key), p = m.vert(a), q = m.vert(b), c = [0, 1, 2].map((n) => (p[n] + q[n]) / 2); if (c[0] * (eye[0] - 0.7) + c[1] * eye[1] > 0.6 * Math.hypot(...c) * 4.1) spots.push([c[0] + 0.7, c[1], c[2] + 1]) }
  let told = 0
  for (let i = 0; i < spots.length; i += 60) for (const [n, p] of k.ask({ what: "pixel", at: spots.slice(i, i + 60).map((q) => spot(k, q)) }).points.entries()) {
    told++
    assert.deepEqual([p.object, p.side], [i + n < 40 ? "caja" : "bola", undefined], `${spots[i + n]}`)
    assert.ok(!(p.behind ?? []).some((h: any) => h.object === p.object && h.side === p.side && Math.abs(h.distance - p.distance) < 1e-6), `repetido en ${spots[i + n]}`)
  }
  assert.ok(told > 120, `${told}`)
})

test("lo que hay detrás de varios cristales se ve, también si solo es de cristal una parte de la pieza", () => {
  const k = scene({ op: "material.create", name: "cristal", color: "#ffffff", transmission: 1, roughness: 0 }, { op: "material.create", name: "agua", preset: "water" }, { op: "material.create", name: "madera", color: "#805030" },
    { op: "mesh.box", name: "hoja1", size: [1, 0.02, 1], at: [-1, 0, 1], material: "cristal" }, { op: "mesh.box", name: "hoja2", size: [1, 0.02, 1], at: [-1, 0.2, 1], material: "cristal" }, { op: "mesh.box", name: "liquido", size: [0.4, 0.2, 0.4], at: [-1, 0.6, 1], material: "agua" }, { op: "mesh.box", name: "fondo", size: [0.1, 0.1, 0.1], at: [-1, 0.6, 1] },
    { op: "mesh.box", name: "puerta", size: [1, 0.04, 1.6], at: [1, 0, 1], material: "madera" }, { op: "material.assign", target: "puerta", faces: ["front", "back"], material: "cristal" }, { op: "mesh.sphere", name: "bola", radius: 0.2, at: [1.1, 1, 1] },
    { op: "mesh.box", name: "muro", size: [0.5, 0.1, 0.5], at: [0, 0, 1] }, { op: "mesh.box", name: "tapado", size: [0.2, 0.1, 0.2], at: [0, 0.5, 1] })
  const r = k.ask({ what: "seen" })
  assert.deepEqual([[...r.seen].sort(), r.covered, r.outside], [["bola", "fondo", "hoja1", "hoja2", "liquido", "muro", "puerta"], ["tapado"], undefined], JSON.stringify(r))
})

test("cámara ortográfica dentro de una sala, imagen de otra proporción, humo, suelo y piezas aplastadas", () => {
  const k = scene({ op: "mesh.box", name: "techo", size: [4, 4, 0.1], at: [0, 0, 3] }, { op: "mesh.box", name: "mesa", size: [1, 1, 0.1], at: [0, 0, 0.7] }, { op: "mesh.box", name: "suelo", size: [4, 4, 0.1], at: [0, 0, -0.05] }, { op: "camera.create", name: "planta", at: [0, 0, 2.5], lookAt: [0, 0, 0], ortho: 5 })
  const plan = k.ask({ what: "seen", id: "planta" })
  assert.deepEqual([[...plan.seen].sort(), plan.covered, plan.outside], [["mesa", "suelo"], undefined, ["techo"]], "el techo queda detrás de la cámara")
  assert.equal(k.ask({ what: "pixel", at: [0.5, 0.45], id: "planta" }).points[0].object, "mesa")
  // La misma cámara en una imagen cuadrada ve más por arriba y por abajo, y sus píxeles caen en otro sitio
  const tall = scene({ op: "mesh.box", name: "alta", size: [0.4, 0.4, 0.4], at: [0, 0, 2.1] }), at = [320, 320 * (1 - 1.1 / (4 * tallness(tall)))] as [number, number]
  assert.equal(tall.ask({ what: "pixel", at, width: 640, aspect: "1:1" }).points[0].object, "alta")
  assert.notEqual(tall.ask({ what: "pixel", at, width: 640 }).points[0].object, "alta")
  assert.match(wrong(tall, { what: "pixel", at: [320, 630], width: 640 }).details.hint, /aspect/)
  const more = scene({ op: "volume.create", name: "humo", look: "smoke", at: [0, 0, 1], size: [1, 1, 1] }, { op: "mesh.box", name: "caja", size: [0.2, 0.2, 0.2], at: [0, 1, 1] }, { op: "mesh.sphere", name: "disco", radius: 0.3, at: [1, 0, 1] }, { op: "object.transform", target: "disco", scale: [1, 0, 1] })
  const [smoke, disc] = more.ask({ what: "pixel", at: [spot(more, [0, 1, 1]), spot(more, [1.05, 0, 1.05])] }).points
  assert.deepEqual([smoke.object, smoke.seeThrough, smoke.behind[0].object], ["humo", true, "caja"])
  assert.deepEqual([disc.object, disc.point], ["disco", [1.05, 0, 1.05]])
  assert.ok(more.ask({ what: "seen" }).seen.includes("humo"))
  // El suelo de las sombras: ahí no hay objeto, pero tampoco es el fondo, y tapa lo enterrado
  const low = scene({ op: "mesh.sphere", name: "enterrada", radius: 0.15, at: [0, 1.5, -0.2] }, { op: "mesh.box", name: "caja", size: [0.4, 0.4, 0.4], at: [1.5, 0, 0.2] }, { op: "scene.set", floorHeight: 0 })
  const ground = low.ask({ what: "pixel", at: spot(low, [0, 1.5, -0.2]) }).points[0]
  assert.deepEqual([ground.object, ground.floor, ground.behind], [null, true, undefined])
  assert.match(ground.note, /sombra/)
})

test("el número de cara solo se da si vale para editar, y lo que no sale por poco está fuera, no tapado", () => {
  const k = scene({ op: "mesh.sphere", name: "bola", radius: 0.5, segments: 24, rings: 16, at: [0, 0, 1] })
  assert.ok(Number.isInteger(k.ask({ what: "pixel", at: [0.51, 0.52] }).points[0].face))
  assert.ok(k.do({ ops: [{ op: "modifier.add", target: "bola", type: "subdivision", levels: 1 }] }).ok)
  const p = k.ask({ what: "pixel", at: [0.51, 0.52] }).points[0]
  assert.deepEqual([p.object, p.face], ["bola", undefined])
  assert.equal(wrong(k, { what: "pixel", at: [0.5, 0.5], id: "bola" }).details.example.what, "pixel")
  const big = scene({ op: "mesh.sphere", name: "luna", radius: 1, at: [2.6, 0, 3.2] })
  const [x, y] = spot(big, [1.6, 1, 2.2])
  assert.ok(x < 1 && y > 0, "la esquina de su caja entra en la imagen")
  assert.deepEqual([big.ask({ what: "seen" }).covered, big.ask({ what: "seen" }).outside], [undefined, ["luna"]])
})
/** La tangente de media imagen en vertical, en una imagen cuadrada. */
function tallness(k: any): number { return eyeOf(k.doc.state, k.doc.state.objects.get("ojo"), 1).tanY }
