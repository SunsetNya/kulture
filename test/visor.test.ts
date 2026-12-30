// El visor: lo que le manda el motor, y que sus páginas y módulos encajan entre sí (no hay compilador que lo mire).

import { test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { BOOT } from "../src/core/ident.ts"
import { KultureError } from "../src/core/errors.ts"
import { encodePNG } from "../src/look/png.ts"
import { readImage } from "../src/io/image.ts"
import { startServer } from "../src/server/http.ts"
import { aheadWith } from "../src/side/ahead.ts"
import { shownTriangles, textureMesh, textureTriangles } from "../src/core/doc.ts"
import { atlasOf } from "../src/tex/atlas.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const viewer = join(import.meta.dirname, "..", "viewer")

test("las copias iguales llevan la misma clave de forma, para que el visor la pida una sola vez", () => {
  const k = fresh()
  const r = k.do({ script: `
    mesh.box('hoja', { size: [0.1, 0.1, 0.01] })
    object.duplicate('hoja', { name: 'hoja-b', move: [1, 0, 0], scale: 2 })
    object.duplicate('hoja', { name: 'hoja-c', move: [2, 0, 0] })
    mesh.extrude('hoja-c', { faces: 'top', distance: 0.05 })` })
  assert.ok(r.ok, JSON.stringify(r.error))
  const geo = Object.fromEntries(k.viewState().objects.map((o: any) => [o.id, o.geo]))
  assert.equal(geo["hoja-b"], geo.hoja, "moverla y agrandarla no cambia su forma")
  assert.notEqual(geo["hoja-c"], geo.hoja, "extruirla sí")
  // El visor puede seguir abierto cuando el motor se reinicia: las claves no se repiten de una vez a otra
  const other = fresh()
  other.do({ script: "mesh.box('caja')" })
  assert.notEqual((other.viewState().objects[0] as any).geo, geo.hoja)
  assert.ok(geo.hoja.startsWith(BOOT), "lleva dentro la hora de arranque")
})

test("las copias parecidas llevan el color medio de una sola: no se calcula mil veces", () => {
  const k = fresh()
  k.do({ ops: [{ op: "material.create", name: "m", preset: "marble" }, { op: "mesh.sphere", name: "p", radius: 0.3 }, { op: "material.assign", target: "p", material: "m" }] })
  k.do({ ops: Array.from({ length: 40 }, (_, i) => [{ op: "object.duplicate", target: "p", name: `c${i}`, move: [i, 0, 0] }, { op: "object.transform", target: `c${i}`, scale: 1 + i * 0.002 }]).flat() })
  const recs = (k.viewState().objects as any[]).filter((o) => o.kind === "mesh"), kinds = new Set(recs.map((r) => JSON.stringify(r.tints)))
  assert.equal(recs.length, 41)
  assert.match(recs[0].tints[0].color, /^#/)
  assert.ok(kinds.size <= 3, `${kinds.size} colores medios distintos`)
  assert.equal(new Set(recs.map((r) => `${r.tex.key} ${JSON.stringify(r.tints)}`)).size, new Set(recs.map((r) => r.tex.key)).size, "el color medio va con su textura")
})

test("de una escena enorme va primero qué hay y dónde, y los colores se piden aparte", async () => {
  const k = fresh()
  k.do({ script: "material.create({ name: 'm', preset: 'marble' }); mesh.sphere('p', { radius: 0.3, segments: 12, rings: 6 }); material.assign('p', { material: 'm' }); object.duplicate('p', { name: 'c', count: 310, move: [1, 0, 0] }); mesh.box('lisa', { at: [0, 3, 0] })" })
  const bare = k.viewState() as any, dress = k.viewDress(k.doc.state) as any, by = new Map<string, any>(dress.pieces.map((p: any) => [p.id, p]))
  assert.equal(bare.bare, true)
  assert.equal(bare.objects.length, 312)
  assert.ok(bare.objects.every((o: any) => !o.tints && !o.tex && o.geo && o.matrix), "sin colores: calcularlos es lo que tarda")
  assert.equal(by.size, 311)
  assert.ok(!by.has("lisa") && /^#/.test(by.get("p").tints[0].color) && by.get("p").tex.maps.includes("color"))
  assert.ok(await k.textureMap(by.get("p").tex.key, "color", 256), "y sus texturas ya se pueden pedir")
  // Una corriente va entera, como siempre
  const one = fresh()
  one.do({ script: "material.create({ name: 'm', preset: 'marble' }); mesh.sphere('p'); material.assign('p', { material: 'm' })" })
  assert.ok(!(one.viewState() as any).bare && (one.viewState().objects[0] as any).tints)
})

/** Una respuesta con cabecera y listas: la cabecera y dónde empiezan. */
const opened = (b: Buffer) => { const n = b.readUInt32LE(0), h = JSON.parse(b.subarray(4, 4 + n).toString()); let at = 4 + n; return { h, take: <T>(Type: { new (b: ArrayBuffer): T; BYTES_PER_ELEMENT: number }, count: number): T => { const size = count * Type.BYTES_PER_ELEMENT, l = new Type(Uint8Array.from(b.subarray(at, at + size)).buffer); at += (size + 3) & ~3; return l } } }

test("las formas llegan listas para la tarjeta: esquinas sin repetir, triángulos por materiales, y sus UV en el mismo orden", () => {
  const k = fresh(), r = k.do({ script: "material.create({ name: 'a', preset: 'marble' }); material.create({ name: 'b', preset: 'marble' }); mesh.sphere('bola', { segments: 40, rings: 20 }); material.assign('bola', { material: 'a' }); material.assign('bola', { material: 'b', faces: { where: 'c.x > 0' } })" }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const o = k.doc.state.objects.get("bola")!, tri = shownTriangles(o), nt = tri.triFace.length, b = k.geometryBuffer("bola", o.meshRev)!, { h, take } = opened(b)
  assert.ok(b.length < 0.45 * nt * 74, `${b.length} bytes para ${nt} triángulos`)
  const P = take(Float32Array, h.corners * 3), N = take(Int16Array, h.corners * 4), index = take(h.wide ? Uint32Array : Uint16Array, h.tris * 3), order = [...tri.triMaterial.keys()].sort((x, y) => tri.triMaterial[x] - tri.triMaterial[y])
  assert.deepEqual(h.groups.map((g: number[]) => g[0]), [0, 1])
  assert.equal(h.groups[1][1] + h.groups[1][2], nt * 3)
  const uv = opened(k.uvBuffer("bola", o.meshRev)!), at = uv.take(Float32Array, uv.h.corners * 2), from = uv.take(Uint32Array, uv.h.corners), wedge = uv.take(uv.h.wide ? Uint32Array : Uint16Array, nt * 3), atlas = atlasOf(textureMesh(o), textureTriangles(o)).uv
  order.forEach((t, i) => {
    for (let c = 0; c < 3; c++) {
      const v = index[i * 3 + c], w = wedge[i * 3 + c], src = t * 3 + c
      assert.equal(from[w], v, "la misma esquina, con sus UV o sin ellas")
      for (let j = 0; j < 3; j++) assert.ok(P[v * 3 + j] === tri.positions[src * 3 + j] && Math.abs(N[v * 4 + j] / 32767 - tri.normals[src * 3 + j]) < 2e-5)
      assert.ok(at[w * 2] === atlas[src * 2] && at[w * 2 + 1] === atlas[src * 2 + 1])
    }
  })
  const far = Math.max(...Array.from({ length: h.corners }, (_, i) => Math.hypot(...[0, 1, 2].map((j) => P[i * 3 + j] - (h.min[j] + h.max[j]) / 2))))
  assert.ok(Math.abs(h.radius - far) < 1e-6 && h.chord > 0)
  // Las aristas, aparte: solo hacen falta con la malla a la vista
  const e = opened(k.edgesBuffer("bola", o.meshRev)!)
  assert.equal(e.h.edges, o.mesh!.edges().size)
})

test("al abrir otro documento no se guardan las formas del anterior", () => {
  const k = fresh()
  k.do({ script: "mesh.sphere('vieja')" })
  const { meshRev } = k.doc.state.objects.get("vieja")!
  k.viewState()
  assert.ok(k.version("vieja", meshRev))
  k.io({ action: "new", force: true })
  assert.equal(k.version("vieja", meshRev), undefined)
})

test("cada documento tiene su identidad, aunque se llame igual que otro", () => {
  const k = fresh()
  k.io({ action: "new", name: "radio", agent: "a" })
  k.do({ agent: "a", script: "mesh.box('caja')" })
  k.look({ agent: "a", view: "front", size: 128 })
  const one = k.viewState()
  k.io({ action: "new", name: "radio", agent: "a", force: true })
  k.do({ agent: "a", script: "mesh.sphere('bola')" })
  const two = k.viewState()
  assert.equal(one.document, two.document)
  assert.notEqual(one.doc, two.doc)
  assert.equal(one.engine, two.engine)
  assert.ok(one.look)
  assert.equal(two.look, null, "lo que miró una IA era del documento de antes")
  // El paso 2 de los dos tiene el mismo número: pedirlo con el documento de antes no devuelve el de ahora
  const seq = two.history.at(-1)!.seq
  assert.equal(seq, one.history.at(-1)!.seq)
  assert.deepEqual(k.viewStateAt(seq, two.doc).objects.map((o: any) => o.id), ["bola"])
  assert.throws(() => k.viewStateAt(seq, one.doc), KultureError)
})

test("la actividad reciente guarda los pasos y los avisos, no cada operación", () => {
  const k = fresh()
  const heard: any[] = []
  k.on((e) => heard.push(e))
  k.do({ agent: "Carpintero", label: "Tallar", script: "for (let i = 0; i < 30; i++) mesh.box('tabla', { at: [i, 0, 0] })" })
  k.do({ agent: "Carpintero", ops: [{ op: "mesh.extrude", target: "no-hay", faces: "top", distance: 1 }] })
  k.look({ agent: "Pintor", view: "front", size: 128 })
  const feed = k.viewState().feed as any[]
  assert.deepEqual(feed.map((e) => e.type).filter((t) => t !== "agent"), ["commit", "error", "look"])
  const step = feed.find((e) => e.type === "commit")
  assert.equal(step.ops, 30)
  assert.equal(step.touched, 30)
  assert.equal(step.pieces.length, 3)
  assert.ok(heard.some((e) => e.type === "op"), "en directo sí llega cada tanda")
  assert.ok(heard.every((e) => e.doc === k.viewState().doc))
})

test("al mover un grupo, a quien mira se le cuenta también lo que cuelga de él, y a nadie más", () => {
  const k = fresh(), shown = new Map<string, any>(), told: string[] = [], real = () => new Map<string, any>(k.viewState().objects.map((o: any) => [o.id, o]))
  k.do({ script: `const a = mesh.box("a", { at: [0, 0, 3] }), h = object.empty("h", { children: [a] }); object.empty("g", { children: [h] }); mesh.box("suelta", { at: [9, 0, 0] })` })
  k.on((e: any) => { for (const o of e.objects ?? []) (shown.set(o.id, o), told.push(o.id)) })
  const step = (what: string, req: object, ids: string[]): void => {
    told.length = 0
    const r = k.do(req as any)
    assert.ok(r.ok, JSON.stringify(r.error))
    assert.deepEqual([...new Set(told)].sort(), ids, what)
    const now = real()
    for (const id of ids) assert.deepEqual(shown.get(id).matrix, now.get(id).matrix, `${what}: ${id}`)
  }
  step("en un guion", { script: `object.transform("g", { move: [5, 0, 0] })` }, ["a", "g", "h"])
  step("en un lote", { ops: [{ op: "object.transform", target: "g", rotate: [0, 0, 90] }] }, ["a", "g", "h"])
  // Contado en varias tandas: cada una se compara con la anterior
  step("poco a poco", { script: `for (const i of range(60)) object.transform(i % 2 ? "g" : "h", { move: [0.1, 0, 0] })` }, ["a", "g", "h"])
  try {
    aheadWith(2, true)
    step("al caer, aunque llegue de otro hilo", { script: `object.drop("g", { seconds: 2 }); for (const i of range(30)) object.set("suelta", { tags: ["x" + i] })` }, ["a", "g", "h", "suelta"])
  } finally {
    aheadWith(2)
  }
  step("sin moverse", { script: `object.set("g", { tags: ["b"] })` }, ["g"])
  step("sin nada colgando", { script: `object.transform("suelta", { move: [1, 0, 0] })` }, ["suelta"])
  // Un grupo grande se cuenta en varias tandas, y lo de las primeras aún no colgaba de él
  for (const n of [23, 40]) {
    assert.ok(k.do({ script: `group("mucho${n}", () => { for (const i of range(${n})) mesh.box("pieza${n}", { size: 0.1, at: [i, 5, 0] }) })` }).ok)
    const now = real(), mine = [...now.values()].filter((o) => o.parent === `mucho${n}`)
    assert.equal(mine.length, n)
    for (const o of mine) assert.equal(shown.get(o.id).parent, o.parent, o.id)
  }
  // Sin nadie mirando no se busca
  k.recorded({ type: "op", changed: ["g"], carried: () => assert.fail("se ha buscado") }, k.doc.state, false)
})

test("cada IA tiene color y figura propios, y el motor no gasta ninguno", () => {
  const k = fresh()
  k.agent("kulture")
  const a = k.session({ agent: "uno" }), b = k.session({ agent: "dos" }), alone = fresh().session({ agent: "uno" })
  assert.notEqual(a.color, b.color)
  assert.notEqual(a.shape, b.shape)
  assert.equal(a.color, alone.color)
  assert.equal(a.shape, alone.shape)
})

test("el visor enseña los proyectos guardados sin tocar el documento de los agentes", async () => {
  const k = fresh(), renders = join(k.root, "proyectos", "renders")
  k.io({ action: "new", name: "Mesa Grande", agent: "a" })
  k.do({ agent: "a", script: "mesh.box('tablero', { size: [1, 0.6, 0.04] })" })
  k.io({ action: "save", file: "Mesa Grande.kulture.json", agent: "a" })
  k.io({ action: "new", name: "otra cosa", agent: "a" })
  k.do({ agent: "a", script: "mesh.sphere('bola')" })
  mkdirSync(renders, { recursive: true })
  writeFileSync(join(renders, "mesa-grande-01.png"), encodePNG(300, 200, new Uint8Array(300 * 200 * 3).fill(200), 3))
  writeFileSync(join(renders, "otra-cosa-01.png"), encodePNG(30, 20, new Uint8Array(30 * 20 * 3).fill(90), 3))

  const before = JSON.stringify(k.viewState().history), shelf = k.viewShelf()
  assert.deepEqual(shelf.projects.map((p) => [p.name, p.cover]), [["Mesa Grande", "renders/mesa-grande-01.png"]])
  assert.deepEqual(Object.fromEntries(shelf.renders.map((r) => [r.name, r.project])), { "mesa-grande-01": "Mesa Grande", "otra-cosa-01": "otra cosa" })

  const seen = k.viewProject(shelf.projects[0].file)
  assert.deepEqual(seen.objects.map((o: any) => o.id), ["tablero"])
  assert.equal(k.doc.name, "otra cosa")
  assert.deepEqual([...k.doc.state.objects.keys()], ["bola"])
  assert.equal(JSON.stringify(k.viewState().history), before)

  // Las imágenes llegan enteras o encogidas; de un proyecto, su portada
  const whole = await k.viewPicture("renders/mesa-grande-01.png"), small = await k.viewPicture("renders/mesa-grande-01.png", 90), cover = await k.viewPicture(shelf.projects[0].file, 128)
  assert.equal(readImage(whole!.data, "a.png").width, 300)
  assert.deepEqual([readImage(small!.data, "a.png").width, readImage(small!.data, "a.png").height], [90, 60])
  assert.equal(readImage(cover!.data, "a.png").width, 128)
  assert.equal(await k.viewPicture("renders/no-esta.png"), null)
  // Un vídeo sale en la lista como lo que es, y su miniatura es su portada
  const film: any = await k.render({ video: { seconds: 0.5, fps: 8 }, quality: "sketch", width: 64, wait: true, file: "renders/mesa-grande-02" }), [reel] = k.viewShelf().renders
  assert.equal(film.status, "done")
  assert.deepEqual([reel.name, reel.project, reel.video, shelf.renders[0].video], ["mesa-grande-02", "Mesa Grande", true, undefined])
  assert.equal(readImage((await k.viewPicture(reel.file, 90))!.data, "a.png").width, 90)
  assert.equal(k.viewShelf().projects[0].cover, "renders/mesa-grande-01.png", "de portada, antes una imagen")
  // Y nada de fuera de proyectos/, ni archivos que no sean imágenes
  for (const file of ["../../secreto.png", "..\\secreto.png", "C:/Windows/win.ini", "guiones/algo.js"]) await assert.rejects(k.viewPicture(file), KultureError, file)
  for (const file of ["../../secreto.mp4", "C:/Windows/algo.mp4", "renders/mesa-grande-01.png"]) assert.throws(() => k.viewVideo(file), KultureError, file)
  for (const file of ["../fuera.kulture.json", "renders/mesa-grande-01.png", "no-esta.kulture.json"]) assert.throws(() => k.viewProject(file), KultureError, file)
  await k.close()
})

test("el servidor sirve el visor nuevo y sus consultas", async () => {
  const k = fresh(), s = await startServer(k, 0), at = `http://127.0.0.1:${s.port}`
  try {
    k.do({ agent: "a", script: "mesh.box('caja')" })
    const get = async (path: string) => (await fetch(at + path)).json() as Promise<any>
    const state = await get("/api/state"), step = state.history.at(-1).seq
    assert.equal((await get(`/api/state?seq=${step}&doc=${state.doc}`)).objects.length, 1)
    assert.equal((await get(`/api/state?seq=${step}&doc=5`)).ok, false)
    assert.deepEqual((await get("/api/shelf")).projects, [])
    assert.equal((await get("/api/project?file=../x.kulture.json")).ok, false)
    for (const [file, type] of [["/", "text/html"], ["/js/main.js", "text/javascript"], ["/styles.css", "text/css"], ["/fonts/figtree.woff2", "font/woff2"], ["/favicon.svg", "image/svg+xml"]]) {
      const r = await fetch(at + file)
      assert.equal(r.status, 200, file)
      assert.ok(r.headers.get("content-type")!.startsWith(type), file)
    }
    assert.equal((await fetch(`${at}/js/..%2f..%2fpackage.json`)).status, 404)
    // Un vídeo se puede pedir a trozos: sin eso el navegador no deja saltar por él
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251), film = `${at}/api/video?file=renders/a.mp4`, part = async (range?: string) => { const r = await fetch(film, range ? { headers: { range } } : {}); return [r.status, r.headers.get("content-range"), r.headers.get("content-type"), new Uint8Array(await r.arrayBuffer())] as const }
    mkdirSync(join(k.root, "proyectos", "renders"), { recursive: true })
    writeFileSync(join(k.root, "proyectos", "renders", "a.mp4"), bytes)
    assert.deepEqual(await part(), [200, null, "video/mp4", bytes])
    assert.deepEqual(await part("bytes=100-199"), [206, "bytes 100-199/1000", "video/mp4", bytes.slice(100, 200)])
    assert.deepEqual(await part("bytes=900-"), [206, "bytes 900-999/1000", "video/mp4", bytes.slice(900)])
    assert.deepEqual(await part("bytes=-5"), [206, "bytes 995-999/1000", "video/mp4", bytes.slice(995)])
    assert.deepEqual((await part("bytes=5000-")).slice(0, 2), [416, "bytes */1000"])
    assert.equal((await fetch(`${at}/api/video?file=renders/otro.mp4`)).status, 404)
  } finally {
    s.close()
    await k.close()
  }
})

test("los módulos del visor encajan: nada pide un elemento, un icono o una función que no existe", () => {
  const html = readFileSync(join(viewer, "index.html"), "utf8"), css = readFileSync(join(viewer, "styles.css"), "utf8")
  const files = readdirSync(join(viewer, "js")), code = Object.fromEntries(files.map((f) => [f, readFileSync(join(viewer, "js", f), "utf8")]))
  const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1])
  const ids = all(html, /\sid="([^"]+)"/g), known = new Set(ids)
  assert.equal(known.size, ids.length, "sin ids repetidos")
  for (const [file, text] of Object.entries(code)) for (const id of all(text, /\$\("([^"]+)"\)/g)) assert.ok(known.has(id), `${file} busca #${id}`)
  for (const id of all(html, /(?:aria-controls|aria-labelledby|popovertarget|for)="([^"]+)"/g)) assert.ok(known.has(id), `index.html nombra #${id}`)

  const icons = new Set(all(code["dom.js"].slice(code["dom.js"].indexOf("const PATHS")), /^ {2}(\w+): '/gm))
  for (const name of [...all(html, /data-icon="([^"]+)"/g), ...Object.values(code).flatMap((t) => all(t, /\bicon\("(\w+)"\)/g))]) assert.ok(icons.has(name), `falta el icono ${name}`)

  // Un nombre repetido o una coma de menos dejan la página en blanco, y aquí no hay compilador
  for (const f of files) { const r = spawnSync(process.execPath, ["--check", join(viewer, "js", f)], { encoding: "utf8" }); assert.equal(r.status, 0, `${f}: ${r.stderr}`) }

  const exported = Object.fromEntries(files.map((f) => [f, new Set([...all(code[f], /^export (?:async )?(?:function|const|let|class) ([\w$]+)/gm), ...all(code[f], /^export \{ (.+) \}/gm).flatMap((l) => l.split(", "))])]))
  for (const [file, text] of Object.entries(code))
    for (const m of text.matchAll(/import \{([^}]+)\} from "\.\/([\w.-]+)"/g)) {
      assert.ok(exported[m[2]], `${file} importa ${m[2]}`)
      for (const name of m[1].split(",").map((s) => s.trim()).filter(Boolean)) assert.ok(exported[m[2]].has(name), `${file} pide ${name} a ${m[2]}`)
    }

  for (const url of [...all(css, /url\((fonts\/[^)]+)\)/g), ...all(html, /(?:href|src)="((?!\/)[\w./-]+\.\w+)"/g)]) assert.ok(existsSync(join(viewer, url)), `falta viewer/${url}`)
  assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html + css + Object.values(code).join("")), "el visor no pide nada a internet")
})

test("las copias van en bandadas: una orden de dibujo por forma, material y lado del espejo, cada una en su sitio", async () => {
  const THREE = await import("three"), { flocksIn } = await import("../viewer/js/flocks.js" as string)
  const world = new THREE.Group(), flocks = flocksIn(world), geo = new THREE.BoxGeometry(), stone = new THREE.MeshStandardMaterial(), red = new THREE.MeshStandardMaterial(), glass = new THREE.MeshPhysicalMaterial({ transmission: 1 })
  const lines = new THREE.EdgesGeometry(geo), wire = new THREE.LineBasicMaterial(), shape = { id: 7, geo }
  const piece = (i: number, { material = stone as any, scale = [1, 1, 1], shear = 0 } = {}) => {
    const mesh = new THREE.Mesh(geo, material), m = new THREE.Matrix4().compose(new THREE.Vector3(i, i * 0.5, 1), new THREE.Quaternion().setFromEuler(new THREE.Euler(i, 0.3, i * 0.2)), new THREE.Vector3(...scale))
    mesh.matrixAutoUpdate = false
    if (shear) m.premultiply(new THREE.Matrix4().makeScale(1, 1 + shear, 1))
    mesh.matrix.copy(m)
    return { mesh, shape, wire: new THREE.LineSegments(lines, wire) }
  }
  const list = [
    ...Array.from({ length: 20 }, (_, i) => piece(i, { scale: [1, 2, 0.5] })), ...Array.from({ length: 10 }, (_, i) => piece(i + 20, { scale: [-1, 1, 1] })),
    ...Array.from({ length: 9 }, (_, i) => piece(i + 30, { shear: 1 })), ...Array.from({ length: 9 }, (_, i) => piece(i + 40, { material: glass })), ...Array.from({ length: 3 }, (_, i) => piece(i + 50, { material: red })),
  ]
  /** Las matrices de todo lo que se dibuja, contando la del grupo: tiene que salir cada pieza visible una vez, y solo una. */
  const drawn = (kind: "isMesh" | "isLineSegments") => world.children.flatMap((c: any) => {
    if (!c[kind] || !c.visible) return []
    if (!c.isInstancedMesh) return [c.matrix.elements]
    assert.ok(c.frustumCulled === false || c.boundingSphere === null, "la caja que decide si se dibuja se vuelve a medir")
    return Array.from({ length: c.count }, (_, i) => new THREE.Matrix4().fromArray(c.instanceMatrix.array, i * 16).premultiply(c.matrix).elements)
  }).map((e: number[]) => e.map((v) => (v + 0).toFixed(4)).join()).sort()
  const wanted = () => list.filter((e) => e.mesh.visible).map((e) => [...new Float32Array(e.mesh.matrix.elements)].map((v) => (v + 0).toFixed(4)).join()).sort()
  flocks.arrange(list)
  assert.deepEqual(flocks.stats(), { flocks: 2, pieces: 30 }, "ni las torcidas, ni el cristal, ni las tres rojas")
  assert.deepEqual(drawn("isMesh"), wanted())
  const mirror = world.children.filter((c: any) => c.isInstancedMesh && c.matrix.determinant() < 0) as any[]
  assert.equal(mirror.length, 1)
  assert.equal(mirror[0].count, 10)
  assert.ok(new THREE.Matrix4().fromArray(mirror[0].instanceMatrix.array).determinant() > 0, "a cada una se le quita el espejo que lleva la bandada")
  // Con la malla a la vista, las aristas de cada una en su sitio
  for (const e of list) e.wire.matrixAutoUpdate = false, e.wire.matrix.copy(e.mesh.matrix)
  flocks.arrange(list, () => lines)
  assert.deepEqual(drawn("isLineSegments"), wanted())
  // Se quitan y se ponen sin dibujar entre medias: las de antes ya se han soltado, y no se pueden volver a usar
  const again = lines.clone()
  for (const e of list) e.wire.geometry = again
  flocks.arrange(list, () => again)
  assert.deepEqual(drawn("isLineSegments"), wanted())
  assert.ok(world.children.every((c: any) => !c.isLineSegments || c.geometry === again))
  flocks.arrange(list.map((e) => ({ ...e, wire: null })))
  // Se ocultan quince: las cinco que quedan ya no hacen bandada; se mueven y se añaden otras
  for (const e of list.slice(0, 15)) e.mesh.visible = false
  list[25].mesh.matrix.setPosition(9, 9, 9)
  flocks.arrange(list)
  assert.deepEqual(flocks.stats(), { flocks: 1, pieces: 10 })
  assert.deepEqual(drawn("isMesh"), wanted())
  for (let i = 0; i < 40; i++) list.push(piece(60 + i, { scale: [-1, 1, 1] }))
  flocks.arrange(list)
  assert.deepEqual(flocks.stats(), { flocks: 1, pieces: 50 })
  assert.deepEqual(drawn("isMesh"), wanted())
  // Las tres rojas iban sueltas; con diez más hacen bandada, y no se dibujan además por su cuenta
  for (let i = 0; i < 10; i++) list.push(piece(110 + i, { material: red }))
  flocks.arrange(list)
  assert.deepEqual(flocks.stats(), { flocks: 2, pieces: 63 })
  assert.deepEqual(drawn("isMesh"), wanted())
  // Torcidas en un solo plano, el que sea: siguen yendo sueltas
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) for (let i = 0; i < 9; i++) {
    const e = piece(130 + i)
    e.mesh.matrix.identity().setPosition(i, a, b).elements[b * 4 + a] = 0.5
    list.push(e)
  }
  flocks.arrange(list)
  assert.deepEqual(flocks.stats(), { flocks: 2, pieces: 63 })
  assert.deepEqual(drawn("isMesh"), wanted())
})

test("una escena de miles de piezas: ninguna se queda sin su textura, y su color de mientras tanto se parece al bueno", () => {
  const k: any = fresh(), many = 700
  const r = k.do({ script: `material.create("pintura", { color: "#8a4a2a", wear: 0.5, layers: [{ name: "manchas", set: { color: "#2a5a8a" }, mask: { noise: { size: 0.05 }, coverage: 0.4 } }] })
    for (let i = 0; i < ${many}; i++) mesh.box("pieza", { size: [0.1 + i * 0.001, 0.1, 0.1], at: [(i % 30) * 2, Math.floor(i / 30) * 2, 0], material: "pintura" })` })
  assert.ok(r.ok, JSON.stringify(r.error))
  // Los colores de tantas van aparte de la lista de piezas
  k.viewState()
  const recs = k.viewDress(k.doc.state).pieces.filter((o: any) => o.tex)
  assert.equal(recs.length, many)
  assert.deepEqual(recs.filter((o: any) => !k.texObjects.has(o.tex.key)).map((o: any) => o.id), [], "sin textura")
  // Sola, con todos sus puntos y sus cantos
  const one: any = fresh()
  assert.ok(one.do({ script: `material.create("pintura", { color: "#8a4a2a", wear: 0.5, layers: [{ name: "manchas", set: { color: "#2a5a8a" }, mask: { noise: { size: 0.05 }, coverage: 0.4 } }] }); mesh.box("pieza", { size: [0.5, 0.1, 0.1], material: "pintura" })` }).ok)
  const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)), good = rgb(one.viewState().objects.find((o: any) => o.tex).tints[0].color), mean = [0, 1, 2].map((c) => recs.reduce((n: number, o: any) => n + rgb(o.tints[0].color)[c], 0) / many)
  mean.forEach((v, c) => assert.ok(Math.abs(v - good[c]) < 26, `${mean.map(Math.round)} y ${good}`))
})

test("un proyecto enorme no se abre solo para dibujar su miniatura", async () => {
  const k: any = fresh(), dir = join(k.root, "proyectos")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "gigante.kulture.json"), Buffer.alloc(26e6))
  const t = performance.now()
  assert.equal(await k.viewPicture("gigante.kulture.json", 200), null)
  assert.ok(performance.now() - t < 500, "sin leerlo")
  await k.close()
})
