// Los proyectos grandes, a granel: vuelven iguales hasta el último bit, un Kulture de antes dice que son de uno más nuevo, los comprimidos de antes se
// siguen abriendo, y un archivo cortado o amañado se rechaza sin tumbar nada ni pedir memoria sin medida.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync, gzipSync, zstdCompressSync, zstdDecompressSync } from "node:zlib"
import { Document, type Obj, weightOf } from "../src/core/doc.ts"
import { flowOf } from "../src/core/flow.ts"
import { Kulture } from "../src/engine.ts"
import { Bulk, atOnce, isBulk, readBulk } from "../src/io/binary.ts"
import { loadProject, loadProjectSoon, saveProject, saveProjectSoon } from "../src/io/files.ts"
import { quadSphere } from "../src/mesh/primitives.ts"
import { Desk } from "../src/side/desk.ts"

const dir = mkdtempSync(join(tmpdir(), "kulture-granel-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const run = (k: Kulture, script: string) => { const r = k.do({ script }) as any; assert.ok(r.ok, JSON.stringify(r.error)); return k }
/** Una escena con todo lo que lleva listas largas: mallas, copias, gestos, pesos, UV, patrón de tela, cantos redondos y un líquido. */
function heavy(): Document {
  const { doc } = run(new Kulture(dir), `
    mesh.sphere('luna', { radius: 1, segments: 240, rings: 120 })
    object.duplicate('luna', { name: 'copia', move: [3, 0, 0] })
    morph.make('luna', { morph: 'gorda', ops: [{ op: 'mesh.transform', faces: 'all', scale: 1.4 }], weight: 0.5 })
    mesh.cylinder('brazo', { radius: 0.05, height: 1, segments: 48, at: [5, 0, 0.5] })
    mesh.loopcut('brazo', { edges: { where: 'abs(d.z) > 0.9' }, cuts: 60 })
    rig.create('huesos', { bones: [{ name: 'alto', head: [5, 0, 0], tail: [5, 0, 0.5] }, { name: 'bajo', parent: 'alto', head: [5, 0, 0.5], tail: [5, 0, 1] }], bind: ['brazo'] })
    rig.pose('huesos', { bones: { bajo: { rotate: [35, 0, 0] } } })
    mesh.box('mesa', { size: 0.4, at: [8, 0, 0.2] })
    cloth.cover('trapo', { on: 'mesa', overhang: 0.08, detail: 0.02 })
  `), { state } = doc, objects = new Map(state.objects), o = objects.get("copia")!
  const uv = { data: Float32Array.from({ length: o.mesh!.FV.length * 2 }, (_, i) => Math.sin(i)), mesh: o.mesh! }, flow = flowOf([quadSphere(0.1, 4), quadSphere(0.2, 9)], { start: 0, fps: 24, region: "agua" })
  objects.set("copia", { ...o, uv, flow, source: { op: "mesh.sphere", params: { sections: Array.from({ length: 3 }, (_, k) => ({ outline: Array.from({ length: 40 }, (_, i) => [i / 3, k - 1 / 7]) })), long: Array.from({ length: 200 }, (_, i) => i / 7), whole: Array.from({ length: 200 }, (_, i) => i - 100) }, hold: "center" } })
  return Document.opened("pesado", { ...state, objects }, "prueba")
}
const doc = heavy()
/** Un objeto, sin sus números de versión, con cada lista y su tipo. */
const plain = (d: Document) => [...d.state.objects.values()].map(({ rev: _r, meshRev: _m, by: _b, mesh, uv, pattern, morphs, skin, ...o }: Obj) => ({ ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)), mesh: mesh && [...mesh.lists(), mesh.regions], uv: uv?.data, pattern: pattern?.P, morphs: morphs && { keys: morphs.keys, on: morphs.on }, skin: skin && { ...skin, shape: null } }))

test("un proyecto grande vuelve igual hasta el último bit, de un tirón y repartido en hilos", async () => {
  assert.ok(weightOf(doc.state) > 3e6)
  const one = join(dir, "uno.kulture.json"), two = join(dir, "dos.kulture.json"), saved = saveProject(doc, one)
  assert.ok(isBulk(readFileSync(one).subarray(0, 64)) && saved.bytes === readFileSync(one).length)
  assert.ok(saved.bytes < 0.8 * weightOf(doc.state), `${saved.bytes} de ${weightOf(doc.state)}`)
  await saveProjectSoon(doc, two)
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "no deja nada a medias")
  const was = plain(doc)
  for (const back of [loadProject(one), await loadProjectSoon(two)]) {
    assert.deepEqual(plain(back), was)
    const [a, b] = ["luna", "copia"].map((id) => back.state.objects.get(id)!)
    assert.equal(a.mesh!.FV, b.mesh!.FV, "las copias siguen compartiendo sus caras")
    assert.ok([a.mesh!.P, a.mesh!.FV, b.uv!.data].every((l) => l.buffer instanceof SharedArrayBuffer), "en memoria que ven todos los hilos")
  }
})

test("un Kulture de antes contesta que es de uno más nuevo", () => {
  const file = join(dir, "nuevo.kulture.json")
  saveProject(doc, file)
  // Lo que hacía hasta la 0.6: abrir el gzip, una línea por objeto, y mirar la versión
  const lines = gunzipSync(readFileSync(file)).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  assert.equal(lines.length - 1, lines[0].lines, "no le parece incompleto")
  assert.ok(lines[0].kulture > 2, "«es de un Kulture más nuevo que este»")
})

test("los comprimidos de antes se siguen abriendo, y uno que creciera sin fin no", () => {
  const k = run(new Kulture(dir), "mesh.sphere('a', { radius: 1 }); object.duplicate('a', { move: [2, 0, 0] })"), json = JSON.parse(readFileSync((k.io({ action: "save", file: "chico" }) as any).file, "utf8"))
  const { shapes, objects, ...head } = json, old = join(dir, "viejo.kulture.json"), text = [{ ...head, lines: objects.length, shapes: shapes.length }, ...shapes, ...objects].map((l) => JSON.stringify(l))
  writeFileSync(old, Buffer.concat(text.map((l) => gzipSync(l + "\n"))))
  assert.deepEqual(plain(loadProject(old)), plain(k.doc))
  writeFileSync(old, Buffer.concat(text.slice(0, -1).map((l) => gzipSync(l + "\n"))))
  assert.throws(() => loadProject(old), /incompleto/)
})

/** El archivo como se escribía al principio: los índices con sus bytes por orden, y no lo que va de cada uno al siguiente. */
function firstDraft(from: Buffer): Buffer {
  let at = 64 + from.readDoubleLE(48), changed = 0
  const parts: Buffer[] = []
  const text = forged(from, ([head]) => {
    for (const c of head.chunks) {
      const b = from.subarray(at, (at += c[2]))
      if (c[1] !== 3) { parts.push(b); continue }
      const raw = zstdDecompressSync(b), size = c[0] === "s" ? 2 : 4, l = size === 2 ? new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)) : new Int32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), bytes = Buffer.from(l.buffer), out = Buffer.alloc(raw.length)
      for (let i = 1; i < l.length; i++) l[i] += l[i - 1]
      for (let k = 0; k < size; k++) for (let i = 0; i < l.length; i++) out[k * l.length + i] = bytes[i * size + k]
      const small = zstdCompressSync(out)
      ;[c[1], c[2]] = [2, small.length]
      parts.push(small)
      changed++
    }
  })
  assert.ok(changed > 2, "había índices que cambiar")
  return Buffer.concat([text.subarray(0, 64 + text.readDoubleLE(48)), ...parts])
}
test("los índices ocupan muy poco, y los archivos que los llevaban de la otra manera se siguen abriendo", () => {
  const file = join(dir, "indices.kulture.json"), first = join(dir, "primero.kulture.json"), small = join(dir, "bola.kulture.json"), made = run(new Kulture(dir), "mesh.sphere('b', { segments: 200, rings: 100 })").doc, { FV } = made.state.objects.get("b")!.mesh!
  saveProject(doc, file)
  writeFileSync(first, firstDraft(readFileSync(file)))
  assert.deepEqual(plain(loadProject(first)), plain(doc))
  saveProject(Document.opened("b", { ...made.state, objects: new Map([...made.state.objects, ...doc.state.objects]) }, ""), small)
  assert.ok(readFileSync(small).length - readFileSync(file).length < made.state.objects.get("b")!.mesh!.P.byteLength + FV.byteLength / 8, "las caras, en menos de la octava parte")
})

/** El archivo con otra cabecera u otras líneas. */
function forged(from: Buffer, change: (lines: any[]) => void, trust = true): Buffer {
  const n = from.readDoubleLE(48), lines = zstdDecompressSync(from.subarray(64, 64 + n)).toString("utf8").split("\n").map((l) => JSON.parse(l))
  change(lines)
  const text = Buffer.from(lines.map((l) => JSON.stringify(l)).join("\n")), body = zstdCompressSync(text), sizes = Buffer.alloc(16)
  sizes.writeDoubleLE(body.length, 0)
  sizes.writeDoubleLE(trust ? text.length : 1e15, 8)
  return Buffer.concat([from.subarray(0, 48), sizes, body, from.subarray(64 + n)])
}

test("uno cortado o amañado se rechaza al abrirlo, sin pedir memoria sin medida", () => {
  const file = join(dir, "bueno.kulture.json"), bad = join(dir, "malo.kulture.json")
  saveProject(doc, file)
  const good = readFileSync(file), refused = (b: Buffer, says: RegExp, what: string) => {
    writeFileSync(bad, b)
    const before = process.memoryUsage().arrayBuffers
    assert.throws(() => loadProject(bad), (e: any) => (e.code === "bad_file" && says.test(e.message)) || assert.fail(`${what}: ${e.code} ${e.message}`), what)
    assert.ok(process.memoryUsage().arrayBuffers - before < 60e6, what)
  }
  writeFileSync(bad, forged(good, () => {}))
  assert.deepEqual(plain(loadProject(bad)), plain(doc), "rehacerlo sin cambiar nada vale")
  for (const n of [50, 63, 70, 2000, good.length >> 1, good.length - 1]) refused(good.subarray(0, n), /incompleto|no se entiende|no es un proyecto/, `cortado en ${n}`)
  refused(Buffer.concat([good, Buffer.alloc(9)]), /le sobra/, "con algo detrás")
  refused(forged(good, () => {}, false), /cabecera/, "un texto que dice medir un millón de gigas")
  refused(forged(good, (l) => (l[0].chunks[0][3][0] = 1e14)), /no mide|no caben/, "una lista que dice medir cien billones")
  refused(forged(good, (l) => l[0].chunks.forEach((c: any) => { if (c[1]) c[3] = c[3].map((n: number) => n * 1000) })), /no mide|no caben|no cuadra/, "todas mil veces mayores")
  refused(forged(good, (l) => (l[0].chunks[0][2] = -5)), /no se entiende/, "un trozo de menos cinco bytes")
  refused(forged(good, (l) => (l[0].chunks[0][0] = "constructor")), /no se entiende/, "un tipo que no hay")
  refused(forged(good, (l) => (l[0].order[1] = l[0].order[0])), /cuenta/, "dos listas en el mismo sitio")
  refused(forged(good, (l) => (l[0].chunks = null)), /cabecera/, "sin listas")
  refused(forged(good, (l) => l.pop()), /incompleto/, "un objeto de menos")
  refused(forged(good, (l) => l.forEach((x) => { if (x.P) x.P = { "#list": 1e9 } })), /le falta una lista/, "una lista que no está")
  refused(forged(good, (l) => l.forEach((x) => { if (x.FV) [x.P, x.FV] = [x.FV, x.P] })), /estropeado/, "las listas cambiadas")
  // Un bit cambiado en cada parte: o se nota, o abre algo que sigue cuadrando
  for (let i = 0; i < 60; i++) {
    const b = Buffer.from(good), at = 48 + Math.floor(((i + 0.5) / 60) * (b.length - 48))
    b[at] ^= 1 << i % 8
    writeFileSync(bad, b)
    try {
      for (const o of loadProject(bad).state.objects.values()) if (o.mesh) assert.ok(o.mesh.P.every(Number.isFinite) && o.mesh.FV.every((v) => v < o.mesh!.nv))
    } catch (e: any) {
      assert.equal(e.code, "bad_file", e.stack)
    }
  }
})

test("las listas sueltas: lo corto y lo que no es solo números se queda en el texto", () => {
  const file = join(dir, "suelto"), long = Array.from({ length: 100 }, (_, i) => i), odd = { short: [1, 2, -0.5], long, again: long, real: long.map((i) => (i === 7 ? -0 : i / 3)), mixed: [...long, "x"], points: long.map((i) => [i, i / 3, -i]), uneven: long.map((i) => (i ? [i, 1] : [1, 2, 3])), bytes: Uint8Array.of(1, 2, 255), wide: Uint32Array.of(4e9), none: null, empty: [], floats: new Float32Array(0) }
  const bulk = new Bulk(), line = bulk.lean(odd) as any
  assert.deepEqual([line.short, line.mixed, line.uneven], [odd.short, odd.mixed, odd.uneven])
  assert.ok(odd.long === long && line.long["#plain"] === line.again["#plain"])
  atOnce(bulk.write(file, { kulture: 3 }, [line]))
  const { lines: [back] } = atOnce(readBulk(file))
  assert.deepEqual(back, odd)
  assert.ok(Object.is(back.real[7], -0) && back.long === back.again)
  assert.throws(() => new Bulk().lean({ big: new BigInt64Array(2) }), /No se sabe guardar/)
})

test("por la mesa: lo que se abre y lo que hace un ayudante está en la misma memoria, no copiado", async () => {
  const k = new Kulture(dir), desk = new Desk(k), mine = (id: string) => k.doc.state.objects.get(id)!.mesh!
  try {
    saveProject(doc, join(dir, "proyectos", "mesa.kulture.json"))
    assert.equal((await desk.io({ action: "open", file: "mesa" }) as any).ok, true)
    assert.ok(mine("luna").P.buffer instanceof SharedArrayBuffer)
    assert.deepEqual(plain(k.doc), plain(doc))
    const { P, FV } = mine("copia")
    await desk.do({ ops: [{ op: "mesh.deform", target: "copia", kind: "inflate", amount: 0.01 }] })
    assert.ok(mine("copia").P !== P && mine("copia").P.buffer instanceof SharedArrayBuffer)
    assert.equal(mine("copia").FV, FV, "las caras son las mismas, y no han vuelto a cruzar")
    // Guardado desde otro hilo, sin tocar el documento
    const { file } = await desk.io({ action: "save", file: "mesa2" }) as any
    assert.deepEqual(plain(loadProject(file)), plain(k.doc))
  } finally {
    await desk.close()
    await k.close()
  }
})
