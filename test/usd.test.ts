// Leer USD: que cada punto caiga donde dice la biblioteca oficial de USD (`usd/verdad.json` salió de ella), en cada instante; que se entiendan los
// materiales, las luces y la cámara; y que un archivo roto o que se muerde la cola se rechace o se corte, sin colgarse.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, type State, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { encodePNG } from "../src/look/png.ts"
import { readLayer } from "../src/io/usd-read.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-")), folder = join(root, "proyectos"), kept = new URL("./usd/", import.meta.url)
mkdirSync(folder, { recursive: true })
for (const f of readdirSync(kept)) copyFileSync(new URL(f, kept), join(folder, f))
after(async () => { for (const k of engines) await k.close() })
const load = (file: string, more: object = {}): { k: any; r: any; s: State } => { const k: any = new Kulture(root); engines.push(k); const r = k.do({ ops: [{ op: "object.import", file, ...more }] }); return { k, r, s: k.doc.state } }
const good = (file: string, more: object = {}): { k: any; r: any; s: State; notes: string } => { const x = load(file, more); assert.ok(x.r.ok, JSON.stringify(x.r.error)); return { ...x, notes: `${x.r.warnings ?? ""}` } }
/** Un USD de texto, con lo que se le ponga dentro. */
const text = (name: string, body: string, head = 'upAxis = "Z"\n metersPerUnit = 1'): string => { writeFileSync(join(folder, name), `#usda 1.0\n(\n ${head}\n)\n${body}`); return name }
const SQUARE = "int[] faceVertexCounts = [4]\nint[] faceVertexIndices = [0, 1, 2, 3]\npoint3f[] points = [(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)]\nuniform token subdivisionScheme = \"none\"\n"
const points = (s: State, o: Obj): Vec3[] => { const m = evaluatedMesh(o), W = worldMatrix(s, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const box = (P: readonly Vec3[]): Vec3[] => [Math.min, Math.max].map((f) => [0, 1, 2].map((c) => P.reduce((m, p) => f(m, p[c]), f === Math.min ? Infinity : -Infinity)) as Vec3)
const truth = JSON.parse(readFileSync(new URL("verdad.json", kept), "utf8")), near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)
const meshesAt = (k: any, t: number): Vec3[] => { const s = stateAtTime(k.doc.state, t); return [...s.objects.values()].filter((o) => o.kind === "mesh").flatMap((o) => points(s, o)) }

for (const file of ["sala.usda", "tarde.usda"]) test(`${file}: cada punto donde dice la biblioteca oficial, en cada instante, con sus capas, referencias, variantes y copias`, () => {
  const { k } = good(file), { tps, start, times } = truth[file]
  let shift: Vec3 | null = null
  for (const [t, flat] of Object.entries(times) as [string, number[]][]) {
    const want = Array.from({ length: flat.length / 3 }, (_, i) => flat.slice(i * 3, i * 3 + 3) as Vec3), got = meshesAt(k, (+t - start) / tps)
    if (!shift) { const [a, b] = [box(got), box(want)]; shift = [(a[0][0] + a[1][0] - b[0][0] - b[1][0]) / 2, (a[0][1] + a[1][1] - b[0][1] - b[1][1]) / 2, a[0][2] - b[0][2]] }
    const far = want.reduce((m, p) => Math.max(m, got.reduce((n, q) => Math.min(n, v3.dist(v3.add(p, shift!), q)), Infinity)), 0)
    assert.ok(far < 2e-4, `en ${t} se aparta ${far}`)
  }
})

test("de la sala entra lo que se ve y nada más, con sus materiales, y las sillas comparten sus mallas", () => {
  const { s, notes } = good("sala.usda"), all = [...s.objects.values()].filter((o) => o.kind === "mesh"), named = (n: string): Obj[] => all.filter((o) => o.id.replace(/\.\d+$/, "") === n)
  assert.equal(notes, "")
  assert.deepEqual([named("escondida").length, named("guia").length, named("suelo").length], [0, 0, 1])
  // Tres sillas de cuatro patas, menos la que se ha quitado
  assert.equal(all.filter((o) => /^pata\d/.test(o.id)).length, 11)
  assert.equal(named("respaldo").length, 3)
  const tall = named("respaldo").map((o) => { const [lo, hi] = box(points(s, o)); return Math.round((hi[2] - lo[2]) * 1000) }).sort()
  assert.deepEqual(tall, [200, 600, 600], "una silla ha elegido el respaldo bajo")
  assert.equal(new Set(named("respaldo").map((o) => o.mesh)).size, 2)
  const paint = (o: Obj) => s.materials.get(o.materials[0])!
  assert.ok(named("respaldo").every((o) => paint(o).metallic === 1) && named("asiento").every((o) => paint(o).metallic === 0 && Math.abs(paint(o).roughness - 0.7) < 1e-6))
  // Veinte copias menos una escondida, de dos modelos
  assert.deepEqual([named("a").length, named("b").length], [10, 9])
  for (const [n, at, size] of [["bola", -2, [0.4, 0.4, 0.4]], ["dado", -1.5, [0.3, 0.3, 0.3]], ["bote", -1, [0.4, 0.2, 0.2]], ["cono", -0.5, [0.3, 0.3, 0.3]], ["pildora", 0, [0.16, 0.16, 0.36]]] as const) {
    const [lo, hi] = box(points(s, named(n)[0]))
    near(lo[0] + hi[0], -4, 0.01, n); near(lo[1] + hi[1], at * 2, 0.01, n)
    size.forEach((v, c) => near(hi[c] - lo[c], v, 0.012, `${n}, lado ${c}`))
  }
  // En una malla zurda la cara mira hacia el otro lado: esta, escrita como las demás, queda vuelta hacia dentro
  const z = named("zurda")[0], m = evaluatedMesh(z), P = points(s, z), mid = v3.scale(v3.add(...(box(P) as [Vec3, Vec3])), 0.5)
  for (let f = 0; f < m.nf; f++) { const [a, b, c] = Array.from(m.FV.slice(m.FO[f], m.FO[f] + 3), (v) => P[v]); assert.ok(v3.dot(v3.cross(v3.sub(b, a), v3.sub(c, a)), v3.sub(a, mid)) < 0, `cara ${f}`) }
})

test("materiales: valores que llegan por la interfaz, fotos con su colocación, canales por separado y colores sin material", () => {
  const dot = (c: number[]) => encodePNG(2, 2, new Uint8Array(Array.from({ length: 4 }, () => c).flat()), 4)
  mkdirSync(join(folder, "fotos"), { recursive: true })
  for (const [n, c] of [["color", [200, 40, 40, 255]], ["aspero", [90, 90, 90, 255]], ["metal", [255, 255, 255, 255]]] as const) writeFileSync(join(folder, "fotos", `${n}.png`), dot([...c]))
  const pic = (n: string): string => `def Shader "${n}" { uniform token info:id = "UsdUVTexture"\nasset inputs:file = @./fotos/${n}.png@\nfloat2 inputs:st.connect = </M/mover.outputs:result>\nfloat3 outputs:rgb\nfloat outputs:r }\n`
  const { s, notes } = good(text("pintura.usda", `def Mesh "uno" { ${SQUARE} texCoord2f[] primvars:mapa = [(0, 0), (1, 0), (1, 1), (0, 1)] ( interpolation = "vertex" )\nrel material:binding = </M> }
def Xform "grupo" { rel material:binding = </N>\n def Mesh "dos" { ${SQUARE} } }
def Mesh "tres" { ${SQUARE} color3f[] primvars:displayColor = [(0, 1, 0)] }
def Material "M" { token outputs:surface.connect = </M/s.outputs:surface>
 def Shader "s" { uniform token info:id = "UsdPreviewSurface"\ncolor3f inputs:diffuseColor.connect = </M/color.outputs:rgb>\nfloat inputs:roughness.connect = </M/aspero.outputs:r>\nfloat inputs:metallic.connect = </M/metal.outputs:r>\ntoken outputs:surface }
 ${pic("color")}${pic("aspero")}${pic("metal")}
 def Shader "mover" { uniform token info:id = "UsdTransform2d"\nfloat2 inputs:in.connect = </M/lee.outputs:result>\nfloat2 inputs:scale = (3, 2)\nfloat2 inputs:translation = (0.25, 0.5)\nfloat2 outputs:result }
 def Shader "lee" { uniform token info:id = "UsdPrimvarReader_float2"\nstring inputs:varname = "mapa"\nfloat2 outputs:result } }
def Material "N" { float inputs:brillo = 0.2\n color3f inputs:tinte = (0, 0, 1)\n token outputs:surface.connect = </N/s.outputs:surface>
 def Shader "s" { uniform token info:id = "UsdPreviewSurface"\ncolor3f inputs:diffuseColor.connect = </N.inputs:tinte>\nfloat inputs:roughness.connect = </N.inputs:brillo>\nfloat inputs:clearcoat = 0.6\nfloat inputs:ior = 1.7\ncolor3f inputs:emissiveColor = (4, 2, 0)\ntoken outputs:surface } }`)), one = s.objects.get("uno")!, M = s.materials.get(one.materials[0])!, N = s.materials.get(s.objects.get("grupo")!.materials[0])!
  assert.equal(notes, "")
  assert.deepEqual([N.color, Math.round(N.roughness * 100), N.coat, N.ior, N.emissive, N.emissiveStrength], ["#0000ff", 20, 0.6, 1.7, "#ffbc00", 4])
  assert.equal(s.materials.get(s.objects.get("tres")!.materials[0])!.color, "#00ff00")
  // La esquina (1, 1) del dibujo acaba en (3.25, 2.5): tamaño, y luego corrimiento
  const uv = one.uv!.data, all = Array.from({ length: uv.length / 2 }, (_, i) => `${uv[i * 2].toFixed(2)},${uv[i * 2 + 1].toFixed(2)}`)
  assert.deepEqual([...new Set(all)].sort(), ["0.25,0.50", "0.25,2.50", "3.25,0.50", "3.25,2.50"])
  const maps = JSON.stringify(M.layers)
  for (const role of ["color", "roughness", "metallic"]) assert.match(maps, new RegExp(`"${role}"`), maps.slice(0, 400))
})

test("luces y cámara con su fuerza, y también si solo hay una pieza; lo que no se importa se dice", () => {
  const { s, notes } = good(text("luz.usda", `def Mesh "suelo" { ${SQUARE} }
def SphereLight "bola" { float inputs:intensity = 10\nbool inputs:normalize = 1\nfloat inputs:radius = 0.2\ndouble3 xformOp:translate = (0, 0, 3)\nuniform token[] xformOpOrder = ["xformOp:translate"] }
def RectLight "panel" { float inputs:intensity = 5\nfloat inputs:exposure = 1\nfloat inputs:width = 3\nfloat inputs:height = 0.5 }
def SphereLight "foco" { float inputs:intensity = 10\nbool inputs:normalize = 1\nfloat inputs:shaping:cone:angle = 20 }
def DistantLight "sol" { float inputs:intensity = 50000 }
def DomeLight "cielo" { asset inputs:texture:file = @cielo.hdr@ }
def BasisCurves "pelo" { }
def Camera "ojo" { float focalLength = 50\nfloat horizontalAperture = 36\nfloat verticalAperture = 24 }`), { cameras: true, lights: true }), of = (n: string) => s.objects.get(n)!.light!
  near(of("bola").power, 10 * Math.PI, 0.01, "vatios"); near(of("bola").radius, 0.2, 1e-6)
  near(of("panel").power, 15 * Math.PI, 0.01, "el panel, por sus metros"); assert.deepEqual([of("panel").type, ...of("panel").size], ["area", 3, 0.5])
  assert.equal(of("foco").type, "spot"); near(of("foco").angle, 40, 0.01)
  // Lo que llega de un disco de medio grado que brilla 50 000
  near(of("sol").power, 50000 * Math.PI * Math.sin((0.265 * Math.PI) / 180) ** 2, 0.01, "el sol")
  // Abarca lo mismo de alto: 24 de fotograma a 50 son 27 a 56.25
  near(s.objects.get("ojo")!.camera!.lens, 56.25, 0.05)
  assert.match(notes, /DomeLight/); assert.match(notes, /curvas \(BasisCurves\)/)
})

test("el texto y el binario de una misma capa dicen lo mismo, y el texto entiende comentarios, comillas triples y caminos relativos", () => {
  const l = readLayer(readFileSync(new URL("silla.usdc", kept))), chair = l.root.kids.get("Silla")!
  assert.deepEqual([l.meta.defaultPrim, l.meta.upAxis, [...chair.kids.keys()].slice(0, 2), chair.picks, [...chair.sets.get("respaldo")!.keys()]], ["Silla", "Z", ["Looks", "pata0"], { respaldo: "alto" }, ["alto", "bajo"]])
  assert.deepEqual(chair.kids.get("pata0")!.inherits, ["/_pata"])
  assert.equal(l.root.kids.get("_pata")!.how, "class")
  // Dos piezas escritas aparte que son iguales gastan una sola malla
  const twins = good(text("iguales.usda", `def Mesh "a" { ${SQUARE} }\ndef Mesh "b" { ${SQUARE} double3 xformOp:translate = (2, 0, 0)\nuniform token[] xformOpOrder = ["xformOp:translate"] }`)).s
  assert.equal(twins.objects.get("a")!.mesh, twins.objects.get("b")!.mesh)
  const { s } = good(text("raro.usda", `# un comentario (con paréntesis {
def Xform "a" ( doc = """dos
líneas ) }""" customData = { string x = "}" int[] y = [1, 2] } ) {
  def Mesh "m" { ${SQUARE} rel material:binding = <../../verde> # </otra>
  custom string nota = 'con "comillas" y \\' escapada' }
}
def Material "verde" { token outputs:surface.connect = <s.outputs:surface>\n def Shader "s" { uniform token info:id = "UsdPreviewSurface"\ncolor3f inputs:diffuseColor = (0, 1, 0)\ntoken outputs:surface } }`))
  assert.equal(s.materials.get([...s.objects.values()].find((o) => o.kind === "mesh")!.materials[0])!.color, "#00ff00")
})

test("lo que se referencia a sí mismo se corta, lo que falta se dice, y un archivo roto se rechaza con un motivo", () => {
  assert.match(good(text("vuelta.usda", `def Xform "a" ( references = @./vuelta2.usda@</b> ) { def Mesh "m" { ${SQUARE} } }`)).notes, /Falta «\.\/vuelta2/)
  text("vuelta2.usda", 'def Xform "b" { def "c" ( references = @./vuelta.usda@</a> ) { } }')
  assert.match(good("vuelta.usda").notes, /se referencian a sí mismas/)
  assert.match(good(text("padre.usda", `def Xform "a" { def "b" ( references = </a> ) { }\n def Mesh "m" { ${SQUARE} } }`)).notes, /se referencian a sí mismas/)
  assert.match(good(text("fuera.usda", `def Xform "a" ( references = @../../secreto.usda@ ) { def Mesh "m" { ${SQUARE} } }`)).notes, /Falta/)
  const why = (file: string): string => { const { r } = load(file); assert.ok(!r.ok); return r.error.message }
  assert.match(why(text("cortado.usda", 'def Mesh "m" {\n point3f[] points = [(0, 0')), /línea 7: una lista sin cerrar/)
  assert.match(why(text("vacio.usda", 'def Xform "a" ( references = @./nohay.usda@ ) { }')), /ninguna malla.*Falta «\.\/nohay/)
  assert.match(why(text("nada.usda", 'def Xform "a" ( references = [nada] ) { }')), /una referencia que no dice a qué/)
  const whole = readFileSync(new URL("silla.usdc", kept)), t = performance.now()
  for (let i = 0; i < 60; i++) { const b = i % 3 ? Buffer.from(whole) : whole.subarray(0, i * 45); if (i % 3) b.fill(i % 3 === 1 ? 255 : 0, i * 45, i * 45 + 9); try { readLayer(b) } catch (e) { assert.equal((e as Error).constructor.name, "BadUSD", `${i}: ${(e as Error).stack}`) } }
  assert.ok(performance.now() - t < 5000)
})
