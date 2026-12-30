// Lo que un fotograma de un vídeo deja hecho para el siguiente: tocar solo lo que se ha movido tiene que dar la misma escena que
// prepararla entera, para el trazador de JavaScript y para la tarjeta.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { Ground, encodeScene } from "../src/gpu/encode.ts"
import { GpuTracer, LONG, SHORT, paceFor } from "../src/gpu/tracer.ts"
import { intersectBVH } from "../src/render/bvh.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { Stage } from "../src/render/stage.ts"
import { HIT, HIT_SIZE, type PackedScene } from "../src/render/types.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
const roots: string[] = []
after(async () => {
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

/** Una habitación quieta con una caja que se mueve, un personaje que se dobla, un gesto, copias (una que anda) y un cristal que aparece. */
function story(): Kulture {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-escenario-")))
  const k = new Kulture(roots.at(-1)!), r = k.do({ ops: [
    { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05] }, { op: "mesh.cylinder", name: "columna", radius: 0.3, height: 2, at: [-2, 1, 1] }, { op: "anim.tween", target: "columna", move: [0.5, 0, 0], start: 1.15, end: 1.25 },
    { op: "mesh.box", name: "caja", size: 0.5, at: [-1, -1, 0.25] }, { op: "anim.tween", target: "caja", move: [2, 0, 0.3], turn: 80, axis: "z", start: 0.5, end: 2 },
    { op: "mesh.sphere", name: "bola", radius: 0.12, rings: 24, segments: 48, at: [-2, -2, 0.12] }, { op: "object.duplicate", target: "bola", count: 5, move: [0.5, 0, 0] }, { op: "anim.tween", target: "bola.copia.3", move: [0, 1, 0.5], start: 0, end: 2 },
    { op: "mesh.cylinder", name: "tallo", radius: 0.1, height: 1, at: [1.5, 1, 0.5], segments: 12 }, { op: "mesh.loopcut", target: "tallo", edges: { where: "abs(d.z) > 0.9" }, cuts: 6 },
    { op: "rig.create", name: "hueso", bones: [{ name: "a", parent: null, head: [1.5, 1, 0], tail: [1.5, 1, 0.5] }, { name: "b", parent: "a", head: [1.5, 1, 0.5], tail: [1.5, 1, 1] }] }, { op: "rig.bind", target: "tallo", rig: "hueso" }, { op: "anim.pose", target: "hueso", bones: { b: { rotate: [0, 70, 0] } }, start: 0.2, end: 1.8 },
    { op: "mesh.sphere", name: "cara", radius: 0.4, at: [0, 2, 0.4] }, { op: "morph.make", target: "cara", morph: "pico", weight: 0, ops: [{ op: "sculpt.grab", from: [0, 1.6, 0.4], to: [0, 1.2, 0.5], radius: 0.3 }] }, { op: "anim.tween", target: "cara", morph: { pico: 1 }, start: 0, end: 2 },
    { op: "mesh.box", name: "cristal", size: [0.6, 0.1, 0.6], at: [0, -2, 0.3] }, { op: "material.create", name: "vidrio", color: "#ffffff" }, { op: "material.assign", target: "cristal", material: "vidrio" }, { op: "anim.tween", material: "vidrio", opacity: 0.3, start: 1, end: 1.5 },
    { op: "mesh.box", name: "aparece", size: 0.3, at: [2, -1, 0.15] }, { op: "anim.tween", target: "aparece", visible: false, start: 1.7, end: 1.7 },
  ] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return k
}
/** Una escena ya colocada: los triángulos y el árbol se hacen al leerlos, y hasta entonces el escenario no apunta qué ha cambiado. */
const laid = (...a: Parameters<typeof packScene>): { scene: PackedScene } => {
  const { scene } = packScene(...a)
  void scene.bvh
  return { scene }
}
const VIEW = { width: 64, height: 48, view: { azimuth: 30, elevation: 30 }, worth: 500 }
const times = [0, 0.3, 0.6, 1.1, 1.3, 1.6, 1.8, 2, 0.4]

/** Lo que toca un rayo: a qué distancia, de quién y hacia dónde mira ahí. */
function touched(s: PackedScene, o: number[], d: number[]): [number, string, number[]] | null {
  const hit = new Float64Array(HIT_SIZE)
  if (!intersectBVH(s.bvh, o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, Infinity, hit)) return null
  const src = s.bvh.triSrc[hit[HIT.TRI]], c = hit[HIT.COPY], obj = c < 0 ? s.triObj[src] : s.bvh.copies!.at[c * 3 + 1]
  return [hit[HIT.T], `${s.objects[obj].id} ${s.triFlags[src]}`, [...s.normals.subarray(src * 9, src * 9 + 3)]]
}

test("un fotograma puesto al día es la misma escena que uno hecho entero", () => {
  const k = story(), stage = new Stage()
  let x = 5
  const rnd = (): number => (((x = (Math.imul(x, 1103515245) + 12345) | 0) >>> 16) & 1023) / 1023
  const seen = new Set<string>(), log: [number, number, boolean][] = []
  for (const t of times) {
    const state = stateAtTime(k.doc.state, t), kept = laid(state, { ...VIEW, stage }).scene, whole = packScene(state, VIEW).scene
    log.push([t, stage.moved.length, stage.since === stage.turn])
    assert.deepEqual(kept.objects.map((o) => [o.id, o.triStart, o.triCount, o.worldToTex]), whole.objects.map((o) => [o.id, o.triStart, o.triCount, o.worldToTex]))
    assert.deepEqual(kept.normals, whole.normals)
    let hits = 0
    for (let i = 0; i < 3000; i++) {
      const a = rnd() * 2 * Math.PI, o = [4 * Math.cos(a), 4 * Math.sin(a), 0.2 + 3 * rnd()], to = [5 * rnd() - 2.5, 5 * rnd() - 2.5, 1.2 * rnd()], v = to.map((p, c) => p - o[c]), l = Math.hypot(...v), d = v.map((p) => p / l)
      const got = touched(kept, o, d), want = touched(whole, o, d)
      if (want) (hits++, seen.add(want[1]))
      assert.equal(got?.[1], want?.[1], `a los ${t} s`)
      assert.ok(!want || (Math.abs(got![0] - want[0]) < 1e-5 && Math.hypot(...got![2].map((n, c) => n - want[2][c])) < 1e-5), `a los ${t} s: ${got} y ${want}`)
    }
    assert.ok(hits > 1500, `solo ${hits}`)
  }
  // Se ha visto de todo: lo quieto, lo que se mueve, la copia que anda, el doblado, el gesto y el cristal, opaco y transparente
  for (const id of ["suelo 0", "caja 0", "bola.copia.3 0", "tallo 0", "cara 0", "cristal 0", "cristal 1", "aparece 0"]) assert.ok(seen.has(id), `${id}: ${[...seen]}`)
  // Y solo se ha rehecho entera al empezar, y cada vez que algo desaparece o vuelve
  assert.deepEqual(log.map((l) => l[2]), [true, false, false, false, false, false, true, false, true], JSON.stringify(log))
  assert.ok(log.slice(1, 6).every((l) => l[1] >= 1 && l[1] <= 5), JSON.stringify(log))
  stage.close()
})

test("lo que se sube a la tarjeta, puesto al día por tramos, es lo mismo que traducirlo entero", () => {
  const k = story(), stage = new Stage()
  let ground: Ground | null = null
  for (const t of times) {
    const { scene } = laid(stateAtTime(k.doc.state, t), { ...VIEW, stage })
    if (!ground || stage.since === stage.turn) {
      ground = new Ground(scene)
      continue
    }
    // Lo que diría la tarjeta, que solo recibe los tramos
    const card = { nodes: ground.nodes.slice(), tris: ground.tris.slice(), norms: ground.norms.slice() }, { nodes, tris } = ground.update(scene, stage.moved), whole = new Ground(scene)
    for (const [a, b] of nodes) card.nodes.set(ground.nodes.subarray(a * 4, b * 4), a * 4)
    for (const [a, b] of tris) (card.tris.set(ground.tris.subarray(a * 12, b * 12), a * 12), card.norms.set(ground.norms.subarray(a * 3, b * 3), a * 3))
    const bits = (f: Float32Array | Uint32Array): Buffer => Buffer.from(f.buffer, f.byteOffset, f.byteLength)
    for (const key of ["nodes", "tris", "norms"] as const) assert.equal(Buffer.compare(bits(card[key]), bits(whole[key])), 0, `${key} a los ${t} s`)
    assert.deepEqual([ground.root, ground.copies], [whole.root, whole.copies])
    assert.ok(ground.depth >= whole.depth && ground.depth <= whole.depth + 6, `${ground.depth} y ${whole.depth} niveles`)
    // Es para no subirlo todo
    assert.ok(tris.reduce((n, [a, b]) => n + b - a, 0) < 0.6 * scene.bvh.triSrc.length)
  }
  stage.close()
})

test("GPU: los fotogramas seguidos dan la misma imagen que sueltos, también si se repite uno o se salta otro", { skip }, async () => {
  const k = story(), stage = new Stage()
  const shoot = async (scene: PackedScene): Promise<Float32Array> => {
    const t = await GpuTracer.create(gpu!, scene), film = createFilm(scene.width, scene.height)
    await t.trace(0, 2)
    await t.read(film)
    t.dispose()
    return Float32Array.from([...film.colorA, ...film.objId])
  }
  // La cara cambia de forma: su árbol se conserva y las muestras caen igual, pero no al último bit
  const alone = (state: State): PackedScene => packScene(state, VIEW).scene
  for (const t of times) {
    const state = stateAtTime(k.doc.state, t), { scene } = packScene(state, { ...VIEW, stage })
    // Uno que se prepara y no llega a la tarjeta: solo en él se mueve la columna
    if (t === 1.3) continue
    const got = await shoot(scene), want = await shoot(alone(state)), off = got.reduce((n, v, i) => n + (Math.abs(v - want[i]) > 1e-3 * Math.max(1, Math.abs(want[i])) ? 1 : 0), 0)
    assert.ok(off < got.length * 0.002, `a los ${t} s cambian ${off} de ${got.length}`)
    if (t === 0.6) assert.deepEqual(await shoot(scene), got)
  }
  stage.close()
  assert.equal(gpu!.error, null)
})

test("de un fotograma a otro solo se vuelve a subir lo que cambia, y lo que sale nuevo en cada uno no se acumula", () => {
  const k = story(), stage = new Stage(), sizes: number[] = [], from: number[] = []
  for (const t of [0.1, 0.14, 0.18, 0.22, 0.26, 0.3, 0.34, 0.38, 0.42]) {
    const { scene } = laid(stateAtTime(k.doc.state, t), { ...VIEW, stage })
    // Como un líquido: su malla en reposo es otra en cada fotograma. Las demás son siempre las mismas
    const o = scene.objects[0]
    Object.defineProperties(o, { restP: { value: new Float32Array(o.triCount * 9) }, restN: { value: new Float32Array(o.triCount * 9) } })
    const e = encodeScene(scene, new Ground(scene))
    sizes.push(e.data.n)
    from.push(e.from)
  }
  assert.equal(from[0], 0, "el primero, entero")
  assert.ok(from[2] > sizes[2] / 2, `del tercero se sube desde ${from[2]} de ${sizes[2]}`)
  // Entre medias el tallo empieza a doblarse, y su malla en reposo se guarda también: una vez
  assert.equal(from.at(-1), from[5], "ya no crece lo que se queda")
  assert.equal(sizes.at(-1), sizes[5])
  stage.close()
})

test("lo que aparece y desaparece a mitad de un plano tiene su sitio desde el principio: no se rehace la escena ni se ve cuando no toca", () => {
  const k = story(), stage = new Stage(), who = [...k.doc.state.objects.values()].find((o) => o.name === "aparece")!.id
  stage.cast.add(who)
  const seen: boolean[] = [], redone: boolean[] = []
  for (const t of [1.8, 1.6, 1.8, 1.9]) {
    const state = stateAtTime(k.doc.state, t), kept = laid(state, { ...VIEW, stage }).scene, whole = packScene(state, VIEW).scene
    redone.push(stage.since === stage.turn)
    // Un rayo a lo largo de la caja, y unos cuantos por toda la escena
    const hit = touched(kept, [2, -5, 0.15], [0, 1, 0])
    seen.push(!!hit && hit[1].startsWith(who + " "))
    for (let i = 0; i < 400; i++) {
      const o = [Math.sin(i * 12.9898) * 4, -5, Math.abs(Math.sin(i * 78.233)) * 2], [a, b] = [kept, whole].map((s) => touched(s, o, [0, 1, 0]))
      assert.equal(a?.[1].split(" ")[0], b?.[1].split(" ")[0], `a los ${t} s, el rayo ${i}`)
      if (a) assert.ok(Math.abs(a[0] - b![0]) < 1e-4)
    }
  }
  assert.deepEqual(seen, [false, true, false, false])
  assert.deepEqual(redone.map(Number), [1, 0, 0, 0])
  stage.close()
})

test("las órdenes a la tarjeta son cortas salvo que salgan caras: se prueban los dos tamaños y se queda el que conviene", () => {
  const tried = new Map([[LONG, { ms: 900, work: 100 }]])
  assert.deepEqual(paceFor(new Map(), 100), { pace: LONG, sure: false })
  assert.deepEqual(paceFor(tried, 100), { pace: SHORT, sure: false })
  assert.deepEqual(paceFor(new Map([...tried, [SHORT, { ms: 950, work: 100 }]]), 100), { pace: SHORT, sure: true }, "por un poco más, la pantalla suelta")
  assert.deepEqual(paceFor(new Map([...tried, [SHORT, { ms: 2500, work: 100 }]]), 100), { pace: LONG, sure: true })
})
