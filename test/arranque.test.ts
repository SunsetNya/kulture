// Lo que tarda la primera vez que se ve algo: hecho en varios hilos, o sacado del disco, tiene que salir igual que hecho aquí mismo.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { encodePNG } from "../src/look/png.ts"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { execFile, spawnSync } from "node:child_process"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { flexed, type Obj, neutralMesh, restMesh, restTriangles, textureTriangles, tiltOf, tiltTodo } from "../src/core/doc.ts"
import { slopesOf } from "../src/rig/slopes.ts"
import { forgetAll } from "../src/core/attic.ts"
import { forgetCommon, hearNews, newTurns, newsAfter, openCommon, sitDown } from "../src/core/common.ts"
import { adopt, crosses } from "../src/core/ident.ts"
import { keepMadeIn, mark, nameOf, recall, stampOf, store, sweep } from "../src/core/made.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Ground } from "../src/gpu/encode.ts"
import { gestured } from "../src/mesh/gesture.ts"
import { hasTriangles, toTriangles, trianglesOf } from "../src/mesh/mesh.ts"
import { hasTree, triangleTree, treeOf } from "../src/render/bvh.ts"
import { faceAt, FACE_SIZE, makeContext, traceTile } from "../src/render/integrator.ts"
import { setShutter } from "../src/render/motion.ts"
import { treeTriangles } from "../src/render/flesh.ts"
import { createFilm, develop } from "../src/render/post.ts"
import { crewOf } from "../src/side/pool.ts"
import { ready } from "../src/render/ready.ts"
import { packScene } from "../src/render/scene.ts"
import { Stage } from "../src/render/stage.ts"
import { HIT, HIT_SIZE } from "../src/render/types.ts"
import { intersectBVH } from "../src/render/bvh.ts"
import { Crew } from "../src/side/crew.ts"
import { headStart } from "../src/side/early.ts"
import { Desk } from "../src/side/desk.ts"
import { isOpen } from "../src/mesh/edges.ts"
import { hasMeans, isPlain, slotMeans } from "../src/render/means.ts"
import { prepareTexture } from "../src/tex/prepare.ts"

const roots: string[] = []
after(() => { keepMadeIn(null); for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const fresh = (): string => (roots.push(mkdtempSync(join(tmpdir(), "kulture-arranque-"))), roots.at(-1)!)
const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }

/** Un puñado de formas densas con desgaste en los cantos, copias a dos tamaños, una en espejo, una doblada y una cara con gesto. */
function shop(root: string): Kulture {
  const k = new Kulture(root), r = k.do({ ops: [
    { op: "material.create", name: "gastado", color: "#7a5a3a", layers: [{ name: "canto", mask: { edges: { width: 0.02 } }, set: { color: "#ffffff" } }] },
    { op: "mesh.box", name: "caja", size: [1, 0.6, 0.4], at: [0, 0, 0.2] }, { op: "mesh.bevel", target: "caja", width: 0.03, segments: 3 }, { op: "mesh.subdivide", target: "caja", levels: 3 },
    { op: "object.duplicate", target: "caja", name: "mayor", move: [2, 0, 0], scale: 1.8 }, { op: "object.duplicate", target: "caja", name: "vuelta", mirror: "x", move: [-2, 0, 0] },
    { op: "mesh.sphere", name: "bola", radius: 0.5, rings: 120, segments: 240, at: [0, 2, 0.5] },
    { op: "mesh.sphere", name: "cara", radius: 0.4, rings: 60, segments: 90, at: [2, 2, 0.4] }, { op: "morph.make", target: "cara", morph: "pico", weight: 0.7, ops: [{ op: "sculpt.grab", from: [2, 1.6, 0.4], to: [2, 1.2, 0.5], radius: 0.3 }] },
    { op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1, at: [-2, 2, 0.5], segments: 64 }, { op: "mesh.loopcut", target: "tubo", edges: { where: "abs(d.z) > 0.9" }, cuts: 60 }, { op: "modifier.add", target: "tubo", type: "deform", kind: "bend", angle: 60 },
    { op: "material.assign", target: ["caja", "mayor", "vuelta", "bola", "cara", "tubo"], material: "gastado" },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
const meshes = (k: Kulture): Obj[] => [...k.doc.state.objects.values()].filter((o) => o.kind === "mesh")

test("las mallas se preparan en hilos, y del disco la segunda vez: los mismos triángulos, el mismo árbol y los mismos cantos que hechos aquí", async () => {
  const root = fresh(), dir = join(root, ".kulture", "hecho"), saved = shop(root).io({ action: "save", file: "tienda.kulture.json" }) as any
  /** Recién abierto no hay nada calculado. */
  const open = (): Kulture => {
    const k = new Kulture(root), r = k.io({ action: "open", file: "tienda.kulture.json" }) as any
    assert.ok(r.ok !== false, JSON.stringify(r.error))
    return k
  }
  assert.ok(saved.ok !== false, JSON.stringify(saved.error))
  const here = open()
  // Lo que se compara se hace aquí de verdad: ni sale del disco ni se deja en él. Y lo que guardó quien hizo la escena, fuera
  keepMadeIn(null)
  rmSync(dir, { recursive: true, force: true })
  const want = meshes(here).map((o) => {
    const tri = toTriangles(neutralMesh(o), o.smooth), tree = triangleTree(treeTriangles(o).positions), { edges } = prepareTexture(here.doc.state, o)
    return { id: o.id, tri, tree, edges: edges! }
  })
  assert.ok(want.reduce((n, w) => n + w.tri.triFace.length, 0) > 80_000 && want.every((w) => w.edges.maxWidth > 0))
  for (const turn of ["en hilos", "del disco"]) {
    const k = open(), crew = new Crew(2), all = meshes(k)
    assert.ok(!hasTriangles(neutralMesh(all[0]), all[0].smooth))
    const was = existsSync(dir) ? readdirSync(dir).map((f) => `${f} ${statSync(join(dir, f)).mtimeMs}`) : []
    await ready(k.doc.state, all, { team: crew })
    for (const [i, o] of all.entries()) {
      const { tri, tree, edges } = want[i], mesh = neutralMesh(o)
      assert.ok(hasTriangles(mesh, o.smooth) && hasTree(treeTriangles(o)), `${o.id} ya está, ${turn}`)
      const got = trianglesOf(mesh, o.smooth), T = treeOf(treeTriangles(o)), t = performance.now(), e = prepareTexture(k.doc.state, o).edges!
      assert.ok(performance.now() - t < 50, `${o.id}: los cantos ya estaban, ${turn}`)
      for (const l of ["positions", "normals", "triFace", "triMaterial", "triVert"] as const) assert.ok(same(got[l], tri[l]), `${o.id}.${l} ${turn}`)
      assert.ok(same(T.nodesI, tree.nodesI) && same(T.order, tree.order), `el árbol de ${o.id}, ${turn}`)
      for (const l of ["seg", "keys", "start", "list", "origin"] as const) assert.ok(same(e[l], edges[l]), `${o.id}: ${l} de sus cantos, ${turn}`)
      assert.deepEqual([e.cell, e.maxWidth, !!e.gathered], [edges.cell, edges.maxWidth, !!edges.gathered])
    }
    // Lo último que se guarda se guarda después de contestar
    await crew.do("sweep", null)
    await new Promise((r) => setTimeout(r, 300))
    const now = readdirSync(dir).map((f) => `${f} ${statSync(join(dir, f)).mtimeMs}`)
    if (was.length) assert.deepEqual(now, was, "la segunda vez no se escribe nada")
    else assert.ok(now.some((f) => f.startsWith("arbol-")) && now.some((f) => f.startsWith("cantos-")), now.join())
    crew.close()
  }
})

test("lo que se dobla llega con las cuestas de sus pesos hechas, y son las mismas que hechas aquí", async () => {
  const root = fresh(), k = new Kulture(root), r = k.do({ ops: [
    { op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1, at: [0, 0, 0.5], segments: 256 }, { op: "mesh.loopcut", target: "tubo", edges: { where: "abs(d.z) > 0.9" }, cuts: 180 }, { op: "mesh.sphere", name: "cara", radius: 0.2, rings: 60, segments: 90, at: [0, 0, 1.1] },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "rig.bind", target: ["tubo", "cara"], rig: "hueso" }, { op: "rig.pose", target: "hueso", bones: { b: { rotate: [0, 70, 0] } } },
    { op: "morph.make", target: "cara", morph: "pico", weight: 0.7, ops: [{ op: "mesh.transform", faces: "+z", move: [0, 0, 0.02] }] },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.ok((k.io({ action: "save", file: "tubo.kulture.json" }) as any).ok !== false)
  const here = new Kulture(root), crew = new Crew(2)
  try {
    here.io({ action: "open", file: "tubo.kulture.json" })
    const all = meshes(here)
    assert.ok(all.every((o) => o.skin?.mats) && !hasTriangles(neutralMesh(all[0]), all[0].smooth))
    await ready(here.doc.state, all, { team: crew, trees: false, means: false })
    for (const o of all) {
      assert.equal(tiltTodo(o), null, `${o.id}: ya no falta nada`)
      const tri = restTriangles(o), got = tiltOf(o, tri), bent = flexed(o)!, want = slopesOf(tri, neutralMesh(o).P, bent.idx, bent.w)
      assert.ok(want || o.id === "cara")
      assert.equal(!!got, !!want)
      for (const l of ["at", "bone", "tilt"] as const) if (want) assert.ok(same(got![l], want[l]), `${o.id}.${l}`)
    }
  } finally {
    crew.close()
  }
})

test("lo guardado: vuelve igual, no se confunde, uno roto no vale y lo viejo deja sitio", () => {
  const root = fresh(), dir = join(root, ".kulture", "hecho"), one = Float32Array.of(1.5, -2, 3), two = Uint16Array.of(7, 8, 9, 10, 11)
  keepMadeIn(dir)
  const name = (...parts: (Float32Array | number)[]): string => nameOf("prueba", mark(stampOf("prueba", import.meta.url), ...parts))
  assert.equal(recall(name(one)), null)
  store(name(one), { info: { a: 1, ñ: "sí" }, lists: { one, two, none: new Uint8Array(0) } })
  const back = recall(name(one))!
  assert.deepEqual([back.info, back.lists.one, back.lists.two, back.lists.none.length], [{ a: 1, ñ: "sí" }, one, two, 0])
  // Dos listas seguidas no son una sola, ni un número es su texto
  assert.equal(new Set([name(one), name(one.subarray(0, 2), one.subarray(2)), name(one.subarray(0, 2)), name(one, 1), name(1)]).size, 5)
  const file = join(dir, readdirSync(dir)[0])
  writeFileSync(file, "roto")
  assert.equal(recall(name(one)), null, "uno a medias no vale")
  for (let i = 0; i < 4; i++) (store(name(i), { info: {}, lists: { x: new Uint8Array(1000) } }), utimesSync(join(dir, `${name(i)}.hecho`), new Date(), new Date(Date.now() - (10 - i) * 1000)))
  sweep(2500)
  assert.deepEqual([0, 1, 2, 3].map((i) => !!recall(name(i))), [false, false, true, true], "se va lo que lleva más tiempo sin usarse")
  // Si alguien ha borrado la carpeta del proyecto, no vuelve a aparecer
  const gone = fresh()
  rmSync(gone, { recursive: true })
  keepMadeIn(join(gone, ".kulture", "hecho"))
  store(name(one), { info: {}, lists: { one } })
  assert.ok(!existsSync(gone))
  keepMadeIn(null)
  mkdirSync(gone)
})

test("un gesto se saca de los triángulos sin él, número a número como rehaciéndolos", () => {
  const k = shop(fresh()), o = meshes(k).find((x) => x.id === "cara")!
  for (const smooth of [180, 30, 6, 0]) {
    const flat = toTriangles(neutralMesh(o), smooth), got = gestured(restMesh(o), neutralMesh(o), flat, smooth), want = toTriangles(restMesh(o), smooth, flat)
    assert.ok(!same(want.positions, flat.positions) && !same(want.normals, flat.normals))
    assert.ok(same(got.positions, want.positions), `sitios, a ${smooth}°`)
    assert.ok(same(got.normals, want.normals), `normales, a ${smooth}°`)
    // Sin cantos nuevos valen las esquinas que ya había; si se parte alguna, se rehace entera
    assert.equal(got.corner === flat.corner, smooth >= 30, `a ${smooth}°`)
  }
  assert.equal(restTriangles(o).triFace, textureTriangles(o).triFace)
})

test("en un vídeo, una cara con gesto y con hueso: los rayos la ven igual, con sus normales, que sin nada hecho de antes", () => {
  const k = new Kulture(fresh()), r = k.do({ ops: [
    { op: "mesh.sphere", name: "cara", radius: 0.4, rings: 40, segments: 60, at: [0, 0, 0.4] }, { op: "object.set", target: "cara", smooth: 12 },
    { op: "morph.make", target: "cara", morph: "pico", weight: 0, ops: [{ op: "sculpt.grab", from: [0, -0.4, 0.4], to: [0, -0.8, 0.5], radius: 0.3 }] }, { op: "anim.tween", target: "cara", morph: { pico: 1 }, start: 0, end: 1, ease: "linear" },
    { op: "rig.create", name: "cuello", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.4] }, { name: "b", parent: "a", head: [0, 0, 0.4], tail: [0, 0, 0.8] }] }, { op: "rig.bind", target: "cara", rig: "cuello" }, { op: "anim.pose", target: "cuello", bones: { b: { rotate: [0, 40, 0] } }, start: 0, end: 1 },
    { op: "mesh.box", name: "suelo", size: [3, 3, 0.1], at: [0, 0, -0.05] },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const s = k.doc.state, stage = new Stage(), VIEW = { width: 40, height: 30, view: { azimuth: 20, elevation: 15 } }
  for (const t of [0.2, 0.24, 0.6]) {
    const state = stateAtTime(s, t), at = (u: number) => stateAtTime(s, t - 0.02 + 0.04 * u), motion = { from: at(0), to: at(1), at }, kept = packScene(state, { ...VIEW, motion, stage }).scene, whole = packScene(state, { ...VIEW, motion }).scene
    assert.ok(kept.bvh.motion?.card, "va por el camino corto")
    // De lo que se deforma no se guarda nada en las listas de siempre
    assert.equal(kept.normals.length, 9 * kept.objects.find((o) => o.id === "suelo")!.triCount)
    const cast = (sc: typeof kept, o: number[], d: number[]): number[] | null => { const h = new Float64Array(HIT_SIZE), f = new Float64Array(FACE_SIZE); if (!intersectBVH(sc.bvh, o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, Infinity, h)) return null; faceAt(sc, h, f); return [h[HIT.T], ...f] }
    let seen = 0, off = 0
    for (const u of [0, 0.3, 1]) for (let i = 0; i < 400; i++) {
      const a = i * 2.399963, o = [2 * Math.cos(a), 2 * Math.sin(a), 0.1 + (i % 20) / 20], to = [0.3 * Math.cos(3 * a), 0.3 * Math.sin(5 * a), 0.2 + 0.5 * ((i * 7) % 11) / 11], v = to.map((x, c) => x - o[c]), l = Math.hypot(...v), d = v.map((x) => x / l)
      setShutter(u)
      const p = cast(kept, o, d), q = cast(whole, o, d)
      if (!p !== !q) off++
      else if (p && q) {
        seen++
        // Justo en la arista de dos, cada uno puede quedarse con una; si es la misma cara, en el mismo sitio y con las mismas normales
        if (p[20] !== q[20]) off++
        else assert.ok(p.slice(0, 19).every((x, c) => Math.abs(x - q[c]) < (c < 10 ? 1e-5 : 2e-3)), `a los ${t} s, en ${u}: ${p.slice(0, 19)} y ${q.slice(0, 19)}`)
      }
    }
    setShutter(0.5)
    assert.ok(seen > 900 && off < 6, `${seen} tocan, ${off} distintos`)
  }
  stage.close()
})

test("el árbol: el de sin gesto vale para un gesto pequeño, y una forma que lo lleva todo a otro sitio hace el suyo", () => {
  const k = shop(fresh()), o = meshes(k).find((x) => x.id === "cara")!, on = (w: number): Obj => ({ ...o, morphs: { ...o.morphs!, on: { pico: w } } }), plain = trianglesOf(neutralMesh(o), o.smooth)
  assert.equal(treeTriangles(on(0.05)), plain)
  assert.equal(treeTriangles(on(0.9)), restTriangles(on(0.9)))
  assert.notEqual(treeTriangles(on(0.9)), plain)
})

test("el primer look: los cantos que hacen falta para una cámara, y nada más, y quedan guardados para otra sesión", async () => {
  const root = fresh(), k = shop(root), made = k.do({ ops: [{ op: "camera.create", name: "ojo", at: [0, -3, 0.3], lookAt: [0, 0, 0.3], lens: 200 }, { op: "camera.create", name: "nada", at: [0, -3, 1], lookAt: [0, -6, 1] }] } as any) as any
  assert.ok(made.ok, JSON.stringify(made.error))
  const all = meshes(k), seen = (req: object): string[] => all.filter(k.sighted(req)).map((o) => o.id)
  assert.deepEqual(seen({ camera: "ojo" }), ["caja", "bola"])
  assert.deepEqual([seen({ camera: "nada" }), seen({ camera: "no existe" }), seen({}), seen({ camera: "ojo", mode: "clay" })], [[], [], [], []])
  // Quien no pasa por ahí también los guarda, y los encuentra
  const saved = k.io({ action: "save", file: "tienda.kulture.json" }) as any
  assert.ok(saved.ok !== false)
  const look = (): Buffer => { const x = new Kulture(root); x.io({ action: "open", file: "tienda.kulture.json" }); return x.look({ camera: "ojo", size: 256 }).png }, one = look(), dir = join(root, ".kulture", "hecho"), files = readdirSync(dir)
  assert.ok(files.some((f) => f.startsWith("cantos-")), files.join())
  assert.equal(Buffer.compare(look(), one), 0)
  assert.deepEqual(readdirSync(dir), files)
})

test("en un vídeo, algo que se dobla y a la vez se vuelve transparente: la tarjeta se entera de que ya no es opaco", () => {
  const k = new Kulture(fresh()), r = k.do({ ops: [
    { op: "mesh.cylinder", name: "tallo", radius: 0.1, height: 1, at: [0, 0, 0.5], segments: 12 }, { op: "mesh.loopcut", target: "tallo", edges: { where: "abs(d.z) > 0.9" }, cuts: 6 }, { op: "material.create", name: "humo", color: "#ffffff" }, { op: "material.assign", target: "tallo", material: "humo" }, { op: "anim.tween", material: "humo", opacity: 0.3, start: 0.5, end: 1 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "rig.bind", target: "tallo", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 70, 0] } }, start: 0, end: 1 },
    { op: "mesh.box", name: "suelo", size: [3, 3, 0.1], at: [0, 0, -0.05] },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const s = k.doc.state, stage = new Stage(), clear: boolean[] = []
  let ground: Ground | null = null
  for (const t of [0.3, 0.4, 0.8]) {
    const at = (u: number) => stateAtTime(s, t - 0.02 + 0.04 * u), scene = packScene(stateAtTime(s, t), { width: 40, height: 30, view: "front", motion: { from: at(0), to: at(1), at }, stage }).scene
    if (ground) ground.update(scene, stage.moved)
    else ground = new Ground(scene)
    const want = new Ground(scene), of = (g: Ground): number[] => { const u = new Uint32Array(g.tris.buffer); return Array.from({ length: u.length / 12 }, (_, i) => u[i * 12 + 3]) }
    assert.deepEqual(of(ground), of(want), `a los ${t} s`)
    clear.push(of(ground).some((w) => w & (1 << 24)))
  }
  assert.deepEqual(clear, [false, false, true])
  assert.equal(stage.since, 1, "sin rehacer la escena")
  stage.close()
})

test("la cuadrilla: lo que falla lo dice cada uno por su cuenta, y si se cae un hilo nadie se queda esperando", async () => {
  const team = new Crew(3), dir = fresh(), px = (): Uint8Array => new Uint8Array(12).fill(200), files = Array.from({ length: 20 }, (_, i) => join(dir, i === 7 ? "no-existe" : "", `${i}.png`))
  // Repartida: cada uno coge el siguiente
  const all = await Promise.allSettled(team.share("print", files.map((file) => ({ file, px: px(), width: 2, height: 2 }))))
  assert.deepEqual(all.flatMap((r, i) => (r.status === "rejected" ? [i] : [])), [7])
  assert.equal(readdirSync(dir).length, 19)
  // Un error de los que se cuentan llega con su sitio
  const grey = join(dir, "gris.png")
  writeFileSync(grey, encodePNG(2, 2, new Uint8Array(4), 1))
  await assert.rejects(team.do("frame", { width: 2, height: 2, thumb: [1, 1], from: { file: files[0], name: "a.png", path: "video.join[3].file" }, veil: 0, as: "rgb", ...{ over: [{ from: { file: grey, name: "gris.png", path: "video.join[3].file" }, laid: { box: [0, 0, 1, 1], opacity: 1, round: 0, shade: 0 } }] } }), (e: any) => e.code === "bad_params" && e.details.path === "video.join[3].file")
  // Con encargos en la mano, se cae uno: lo suyo falla y lo de los demás sale. (Con árboles y no con imágenes: cortar a un hilo que comprime tira el programa)
  const some = (n: number): Float32Array => Float32Array.from({ length: 9 * n }, (_, i) => Math.sin(i * 7.1)), busy = team.share("tree", Array.from({ length: 300 }, () => some(200))), alone = Array.from({ length: 9 }, () => team.do("tree", some(200)))
  void (team as any).hands[0].worker.terminate()
  const ends = await Promise.allSettled([...busy, ...alone])
  assert.ok(ends.filter((r) => r.status === "fulfilled").length >= 290, `${ends.filter((r) => r.status === "fulfilled").length}`)
  // Y vuelve a haber quien trabaje
  assert.ok((await team.do("print", { file: join(dir, "d.png"), px: px(), width: 2, height: 2 })) > 50)
  // Al cerrarla, lo pendiente falla en vez de quedarse colgado, no se empieza nada más y cada hilo se va por su pie (0; con terminate() sería 1)
  const late = team.share("print", Array.from({ length: 2000 }, (_, i) => ({ file: join(dir, `e${i}.png`), px: px(), width: 2, height: 2 }))), one = team.do("print", { file: join(dir, "f.png"), px: px(), width: 2, height: 2 })
  const told = Promise.allSettled(late), gone = Promise.all((team as any).hands.map((h: any) => new Promise((r) => h.worker.once("exit", r))))
  await late[0]
  team.close()
  await assert.rejects(one, /se ha cerrado/)
  const lost = (await told).filter((r) => r.status === "rejected")
  assert.ok(lost.length > 1000 && lost.every((r) => /se ha cerrado/.test(String(r.reason))), `${lost.length}`)
  assert.deepEqual(await gone, [0, 0, 0])
  // Y ya cerrada, lo que se le pida falla en el acto: contratar a alguien para eso dejaba un encargo sin contestar y el programa sin terminar
  await assert.rejects(team.do("tree", some(20)), /se ha cerrado/)
  await assert.rejects(team.share("tree", [some(20)])[0], /se ha cerrado/)
  assert.equal((team as any).hands.length, 0)
  assert.ok(!existsSync(join(dir, "e1999.png")) && !readdirSync(dir).some((f) => f.endsWith(".tmp")))
})

test("en un vídeo, algo que brilla y se dobla alumbra lo mismo que en un fotograma suelto", () => {
  const k = new Kulture(fresh()), r = k.do({ ops: [
    { op: "mesh.cylinder", name: "tubo", radius: 0.08, height: 1, at: [0, 0, 0.5], segments: 12 }, { op: "mesh.loopcut", target: "tubo", edges: { where: "abs(d.z) > 0.9" }, cuts: 6 }, { op: "material.create", name: "neon", color: "#ffffff", emissive: "#ffb060", emissiveStrength: 6 }, { op: "material.assign", target: "tubo", material: "neon" },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b", parent: "a", head: [0, 0, 0.5], tail: [0, 0, 1] }] }, { op: "rig.bind", target: "tubo", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 80, 0] } }, start: 0, end: 1 },
    { op: "mesh.box", name: "suelo", size: [3, 3, 0.1], at: [0, 0, -0.05] }, { op: "camera.create", name: "ojo", at: [0, -3, 1.5], lookAt: [0, 0, 0.3], active: true },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const s = k.doc.state, stage = new Stage(), at = (t: number) => ({ from: stateAtTime(s, t - 0.02), to: stateAtTime(s, t + 0.02), at: (u: number) => stateAtTime(s, t - 0.02 + 0.04 * u) })
  const light = (t: number, own?: Stage): number[] => {
    const { scene } = packScene(stateAtTime(s, t), { width: 24, height: 16, motion: at(t), ...(own ? { stage: own } : {}) })
    assert.ok(scene.glow, "se le puede apuntar")
    const film = createFilm(24, 16, false, false)
    traceTile(makeContext(scene), film, 0, 0, 24, 16, 0, 16)
    return Array.from(film.colorA, (v, i) => v + film.colorB[i])
  }
  const sum = (l: number[]): number => l.reduce((a, b) => a + b, 0)
  for (const t of [0.2, 0.8]) {
    const film = light(t, stage), loose = light(t)
    assert.ok(film.every(Number.isFinite) && sum(loose) > 1, `${sum(loose)}`)
    assert.ok(Math.abs(sum(film) / sum(loose) - 1) < 0.03, `a los ${t} s: ${sum(film)} y suelto ${sum(loose)}`)
  }
  stage.close()
})

test("lo que lleva el dibujo de otra forma, las medias y los bordes también salen de los hilos, y son los mismos", async () => {
  const root = fresh(), k = shop(root), r = k.do({ ops: [
    { op: "material.create", name: "copa", color: "#ffffff", transmission: 1, roughness: 0 }, { op: "mesh.sphere", name: "vidrio", radius: 0.3, rings: 40, segments: 60, at: [4, 0, 0.3] }, { op: "mesh.sphere", name: "roto", radius: 0.3, rings: 40, segments: 60, at: [5, 0, 0.3] }, { op: "mesh.delete", target: "roto", faces: [0] }, { op: "material.assign", target: ["vidrio", "roto"], material: "copa" },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.ok((k.io({ action: "save", file: "tienda.kulture.json" }) as any).ok !== false)
  const open = (): Kulture => { const x = new Kulture(root); x.io({ action: "open", file: "tienda.kulture.json" }); return x }, a = open(), b = open(), crew = new Crew(2), one = (x: Kulture) => Object.fromEntries(packScene(x.doc.state, { width: 32, height: 24, view: "front" }).scene.objects.map((o) => [o.id, { mean: [...o.slotMean], open: o.open }]))
  await ready(b.doc.state, meshes(b), { team: crew })
  crew.close()
  // El tubo está doblado: su dibujo es el del tubo recto, cortado igual y con la misma lista de caras
  const bent = b.doc.state.objects.get("tubo")!, tri = textureTriangles(bent), want = textureTriangles(a.doc.state.objects.get("tubo")!)
  assert.notEqual(tri, restTriangles(bent))
  assert.equal(tri.triFace, restTriangles(bent).triFace)
  for (const l of ["corner", "vert", "P", "N", "triFace", "triMaterial"] as const) assert.ok(same(tri[l], want[l]), l)
  // Nada de esto se vuelve a calcular al montar
  for (const o of meshes(b)) { const prep = prepareTexture(b.doc.state, o); assert.ok(isPlain(prep) || ["mayor", "vuelta"].includes(o.id) || hasMeans(prep, textureTriangles(o)), o.id) }
  const got = one(b)
  assert.deepEqual(got, one(a))
  assert.deepEqual([got.vidrio.open, got.roto.open, isOpen(neutralMesh(b.doc.state.objects.get("roto")!))], [false, true, true])
  assert.ok(slotMeans(prepareTexture(b.doc.state, bent), tri).some((v) => v > 0))
})

test("el ayudante que se adelanta es el que atiende la primera pregunta", async () => {
  const root = fresh(), k = new Kulture(root)
  headStart(root, 1)
  const desk = new Desk(k), answer = await desk.ask({ what: "scene" }) as any
  assert.ok(answer.ok !== false)
  const [first] = (desk as any).helpers.all
  // El que se queda sin recoger no se queda guardado para otro motor
  assert.equal(first.slot, 1)
  assert.ok(first.worker.listenerCount("error") > 1, "es el adelantado, que ya tenía quien le escuchara")
  await desk.close()
  await k.close()
})

test("el ayudante que se adelanta usa el corro de todos, no uno suyo", () => {
  // En un programa aparte: aquí ya está todo cargado
  const early = new URL("../src/side/early.ts", import.meta.url).href, pool = new URL("../src/side/pool.ts", import.meta.url).href, code = `
    import { Worker, getEnvironmentData } from "node:worker_threads"
    await import(${JSON.stringify(early)})
    const w = new Worker(\`import { parentPort } from "node:worker_threads"; import(${JSON.stringify(pool)}).then(({ W }) => { W[15] = 7; parentPort.postMessage(0) })\`, { eval: true })
    await new Promise((ok) => w.once("message", ok))
    const { W } = await import(${JSON.stringify(pool)})
    console.log(W[15])`
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" })
  assert.equal(r.stdout.trim(), "7", r.stderr)
})

test("los módulos compilados se guardan en su carpeta y valen para la vez siguiente, también en los hilos", () => {
  const dir = join(fresh(), "compilado"), src = new URL("../src/", import.meta.url).href, run = (): any => {
    const code = `const { keepCompiled, saveCompiled } = await import("${src}core/compiled.ts"); keepCompiled(${JSON.stringify(dir)}); const t = performance.now(); await import("${src}engine.ts"); const { hire } = await import("${src}core/threads.ts"), w = hire(new URL("${src}side/hand.ts")); w.ref(); w.postMessage({ id: 1, what: "wake", data: null, made: null }); await new Promise((ok) => w.once("message", ok)); saveCompiled(0); await new Promise((r) => setTimeout(r, 300)); console.log(JSON.stringify({ ms: performance.now() - t, env: process.env.NODE_COMPILE_CACHE })); process.exit(0)`
    const { NODE_COMPILE_CACHE: _a, NODE_DISABLE_COMPILE_CACHE: _b, ...env } = process.env, p = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" })
    assert.equal(p.status, 0, p.stderr)
    return JSON.parse(p.stdout)
  }, files = (): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort()
  assert.equal(run().env, dir)
  const kept = files()
  assert.ok(kept.length > 300, `${kept.length}`)
  run()
  assert.deepEqual(files(), kept, "no se guarda dos veces lo mismo")
})

test("revelar entre varios hilos da la misma imagen, punto por punto, y los mismos números que uno solo", async () => {
  const W = 500, H = 380, S = 4, film = createFilm(W, H, true)
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i / W) | 0, cov = (x - 250) ** 2 + (y - 190) ** 2 < 22_000 ? 1 : (x + y) % 7 ? 0 : 0.5
    film.alpha[i] = cov * S
    for (let k = 0; k < 3; k++) {
      const l = cov * (0.01 + ((x * (k + 3) + y * 5) % 97) / 60 + (i % 991 ? 0 : 40)), o = i * 3 + k
      film.colorA[o] = l * 2.1
      film.colorB[o] = l * 1.9
      film.shadowDen[o] = cov === 1 ? 0 : 1
      film.shadowNum[o] = cov === 1 ? 0 : 0.3 + (y % 11) / 20
    }
  }
  const base = { exposure: 0.3, tone: "agx" as const, denoise: false, floor: true }, cases = [
    { ...base, background: { top: "#203040", bottom: "#080808" }, bloom: 0.4, vignette: 0.3, contrast: 1.1, saturation: 1.05, warmth: 0.1 },
    { ...base, tone: "neutral" as const, background: "transparent" }, { ...base, background: { top: "#ffffff", bottom: "#102030" }, haze: true, bloom: 0.5 }, { ...base, exposure: "auto" as const, floor: false, background: "#000000", vignette: 1 },
  ]
  try {
    crewOf(1)
    const alone = cases.map((s) => develop(film, S, s as never))
    crewOf(4)
    // La primera vez los hilos están arrancando: que lleguen a tiempo a alguna
    for (let turn = 0; turn < 3; turn++) {
      cases.forEach((s, i) => { const got = develop(film, S, s as never); assert.equal(Buffer.compare(got.rgba, alone[i].rgba), 0, `${i}`); assert.deepEqual({ ...got, rgba: 0 }, { ...alone[i], rgba: 0 }) })
      await new Promise((r) => setTimeout(r, 150))
    }
    assert.deepEqual(alone.map((a) => a.hasAlpha), [false, true, false, false])
    assert.ok(alone[0].stats.subjectBox![0] > 90 && alone[0].stats.clipped > 0 && alone[0].stats.noise > 0)
  } finally {
    crewOf(4)
  }
})

test("lo del dibujo de otra forma y las medias también se reparte entre ayudantes: lo que hace uno les vale a todos", async () => {
  const k = new Kulture(fresh()), r = k.do({ ops: [
    { op: "material.create", name: "gastado", color: "#7a5a3a", layers: [{ name: "canto", mask: { edges: { width: 0.02 } }, set: { color: "#ffffff" } }] },
    { op: "mesh.sphere", name: "tela", radius: 0.5, rings: 160, segments: 300 }, { op: "material.assign", target: "tela", material: "gastado" },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  // Una tela: sus texturas se calculan en el patrón, que son sus mismos vértices en otro sitio
  const ball = k.doc.state.objects.get("tela")!, P = ball.mesh!.P.map((v, i) => (i % 3 === 2 ? 0.2 * v : v)) as Float64Array, o: Obj = { ...ball, pattern: { P, FV: ball.mesh!.FV } }, state = { ...k.doc.state, objects: new Map([["tela", o]]) }
  // Ya se ha mirado una vez: lo que falta es su árbol, lo del patrón y las medias (crear una pieza no la corta en triángulos)
  restTriangles(ball)
  openCommon()
  sitDown(newTurns(), 1, "arranque")
  for (const x of [o.mesh!, o.mesh!.P, o.mesh!.FV, P]) crosses(x)
  /** Una cuadrilla que apunta lo que le piden. */
  const asked: string[] = [], crew = new Crew(2), team = { share: (what: any, all: any[]) => (asked.push(...all.map(() => what)), crew.share(what, all)), do: (what: any, d: any, how: any) => (what !== "sweep" && asked.push(what), crew.do(what, d, how)) } as unknown as Crew
  try {
    // Dos veces a la vez, como un render y un vídeo: cada cosa se encarga una
    await Promise.all([ready(state, [o], { team }), ready(state, [o], { team })])
    assert.deepEqual(asked.sort(), ["body", "means", "tree"])
    const tri = textureTriangles(o), prep = prepareTexture(state, o), values = slotMeans(prep, tri)
    assert.equal(tri.triFace, restTriangles(o).triFace)
    // Como si fuera otro hilo: sin nada suyo hecho, y con lo que le cuentan
    const news = structuredClone(newsAfter(0))
    forgetAll()
    forgetCommon()
    hearNews(news, adopt)
    const twin: Obj = { ...o, mesh: o.mesh }, again = textureTriangles(twin)
    assert.notEqual(again, tri)
    assert.equal(again.P, tri.P, "son los del otro, no otros iguales")
    const its = prepareTexture(state, twin)
    assert.ok(!hasMeans(its, again))
    asked.length = 0
    await ready(state, [twin], { team })
    assert.deepEqual(asked, ["tree"], "los árboles no se comparten; lo demás, sí")
    assert.ok(hasMeans(its, again))
    assert.deepEqual(slotMeans(its, again), values)
  } finally {
    crew.close()
    forgetCommon()
  }
})

test("«serve» sin --port arranca en el puerto de KULTURE_PORT, como las demás órdenes", async () => {
  // Con el puerto ya cogido, lo dice y acaba: así se ve cuál ha elegido sin dejar nada en marcha
  const busy = createServer(), port = await new Promise<number>((done) => busy.listen(0, "127.0.0.1", () => done((busy.address() as { port: number }).port)))
  try {
    const said = await new Promise<string>((done) => execFile(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "serve", "--empty"], { env: { ...process.env, KULTURE_PORT: String(port) }, timeout: 30_000 }, (_, out) => done(out)))
    assert.match(said, new RegExp(`El puerto ${port} ya está en uso`))
  } finally {
    busy.close()
  }
})
