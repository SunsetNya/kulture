// OpenVDB: abrir lo que hacen otros, sacar lo de aquí, y pasar de algo que flota a una malla. Los archivos de test/datos los escribió el OpenVDB 13 que trae Blender 5.2, y los
// números con los que se comparan son los que él mismo dio.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { worldBox } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { type VdbGrid, readVDB, writeVDB } from "../src/io/vdb.ts"
import { netOf } from "../src/mesh/nets.ts"

const file = (name: string): Buffer => readFileSync(new URL(`./datos/${name}`, import.meta.url)), sum = (g: VdbGrid): number => g.data.reduce((a, b) => a + b, 0), top = (g: VdbGrid): number => g.data.reduce((a, b) => Math.max(a, b), -Infinity), at = (g: VdbGrid, x: number, y: number, z: number): number => g.data[((x - g.lo[0]) * g.n[1] + y - g.lo[1]) * g.n[2] + z - g.lo[2]]!
const near = (a: number, b: number, e: number, what = ""): void => assert.ok(Math.abs(a - b) <= e, `${what} ${a}, y es ${b}`)
const engines: Kulture[] = []
after(async () => { for (const k of engines) await k.close() })
const fresh = (...names: string[]): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-vdb-"))); engines.push(k); mkdirSync(join(k.root, "proyectos", "h"), { recursive: true }); for (const n of names) copyFileSync(new URL(`./datos/${n}`, import.meta.url), join(k.root, "proyectos", "h", n)); return k }
const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }

test("lee lo que escribe OpenVDB: comprimido con Blosc, con números de medio tamaño, con bloques enteros iguales y con superficies", () => {
  const [den, tem] = readVDB(file("humo.vdb"))
  assert.deepEqual([den!.name, den!.kind, den!.lo, den!.n, tem!.name], ["density", "fog volume", [-4, 10, 9], [59, 31, 79], "temperature"])
  near(sum(den!), 28135.91, 0.05), near(top(den!), 1.95243, 1e-5), near(sum(tem!), 49320.18, 0.05)
  // Puntos sueltos, por su casilla
  for (const [x, y, z, a, b] of [[25, 25, 48, 1.8125, 1.525], [10, 20, 33, 0.2316, 0.9115], [40, 30, 73, 0.1478, 0.1189]] as const) near(at(den!, x, y, z), a, 1e-4), near(at(tem!, x, y, z), b, 1e-4)
  assert.deepEqual(Array.from(den!.matrix, (v) => Math.round(v * 1e6) / 1e6), [0.05, 0, 0, 0, 0, 0.05, 0, 0, 0, 0, 0.05, 0, 0.3, -0.2, 0.1, 1])
  near(sum(readVDB(file("humo-medio.vdb"))[0]!), 28135.9, 1, "a medio tamaño")
  const [block] = readVDB(file("humo-bloque.vdb"))
  near(sum(block!), 44519.91, 0.05, "con un bloque macizo"), near(at(block!, 75, 75, 75), 0.5, 1e-6)
  const [ball] = readVDB(file("bola.vdb"))
  assert.equal(ball!.kind, "level set")
  near(ball!.background, 0.12, 1e-6)
  // Solo lo que se pida; y lo cortado, con un error y no con otra cosa
  assert.deepEqual(readVDB(file("humo.vdb"), (n) => n === "temperature").map((g) => g.name), ["temperature"])
  for (const n of [0, 30, 200, 5000, 60000, 200000]) assert.throws(() => readVDB(file("humo.vdb").subarray(0, n)), Error)
})

test("lo que escribe se vuelve a leer igual, también con casillas negativas y torcido", () => {
  const n = [20, 9, 33] as const, data = Float32Array.from({ length: 20 * 9 * 33 }, (_, i) => (i * 7919) % 13 < 5 ? ((i * 31) % 97) / 40 : 0), matrix = [0, 0.1, 0, 0, -0.1, 0, 0, 0, 0, 0, 0.3, 0, 5, -2, 1, 1] as unknown as VdbGrid["matrix"]
  const [g] = readVDB(writeVDB([{ name: "density", kind: "fog volume", background: 0, lo: [-130, 3, -4], n: [...n], data, matrix }]))
  near(sum(g!), data.reduce((a, b) => a + b, 0), 1e-2)
  for (let i = 0; i < data.length; i += 37) { const x = Math.floor(i / 297), y = Math.floor(i / 33) % 9, z = i % 33; if (data[i]) assert.equal(at(g!, x - 130, y + 3, z - 4), data[i]) }
  assert.deepEqual(Array.from(g!.matrix), Array.from(matrix))
})

test("volume.load: el humo, en su sitio y con lo que tapa; una superficie sale en malla; una película, entera; y de vuelta, la misma masa", async () => {
  const k = fresh("humo.vdb", "bola.vdb"), r = run(k, { op: "volume.load", file: "h/humo.vdb", name: "humo" }).results[0]
  assert.deepEqual([r.size, r.min, r.max, r.glows], [[2.95, 1.55, 3.95], [0.075, 0.275, 0.525], [3.025, 1.825, 4.475], true])
  const ball = run(k, { op: "object.import", file: "h/bola.vdb", name: "bola" }).results[0], b = worldBox(k.doc.state, k.doc.state.objects.get("bola")!)
  assert.ok(ball.faces > 5000)
  for (const [c, want] of [[0, 0.2], [1, 0.1], [2, 1]] as const) near((b.min[c] + b.max[c]) / 2, want, 2e-3), near(b.max[c] - b.min[c], 1.6, 4e-3)
  const out = await k.io({ action: "export", format: "vdb", file: "h/sale.vdb", objects: ["humo"] } as any) as any
  assert.ok(out.ok, JSON.stringify(out))
  const [den] = readVDB(readFileSync(join(k.root, "proyectos", "h", "sale.vdb")))
  near(sum(den!), 28135.91, 30, "la misma masa"), near(top(den!), 1.95243, 1e-3)
  // Tres archivos seguidos son una película; con `still`, solo el primero
  for (const i of [1, 2, 3]) writeFileSync(join(k.root, "proyectos", "h", `nube_000${i}.vdb`), writeVDB([{ name: "density", kind: "fog volume", background: 0, lo: [4 * i, 0, 0], n: [8, 8, 8], data: new Float32Array(512).fill(i), matrix: [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1] as any }]))
  const film = run(k, { op: "volume.load", file: "h/nube_0001.vdb", fps: 2, start: 1 }).results[0]
  assert.deepEqual([film.id, film.frames, film.cells, film.start, film.end], ["nube", 3, [16, 8, 8], 1, 2])
  assert.equal(run(k, { op: "volume.load", file: "h/nube_0002.vdb", still: true, name: "una" }).results[0].frames, 1)
  const all = await k.io({ action: "export", format: "vdb", file: "h/peli.vdb", objects: ["nube"] } as any) as any
  assert.ok(all.files === 3 && existsSync(join(k.root, "proyectos", "h", "peli_0003.vdb")), JSON.stringify(all))
  const bad = k.do({ ops: [{ op: "volume.load", file: "h/no-esta.vdb" }] } as any) as any
  assert.ok(!bad.ok)
})

test("volume.mesh: de una nube, una malla cerrada, en su sitio y del tamaño que toca", () => {
  const k = fresh()
  run(k, { op: "volume.create", name: "nube", look: "cloud", shape: "ball", at: [3, 0, 1], size: [2, 2, 2], billow: 0, soft: 0.3 })
  const r = run(k, { op: "volume.mesh", target: "nube", level: 0.5, name: "piel" }).results[0], h = (k.ask({ what: "health", id: "piel" } as any) as any).health.piel
  assert.ok(h.closed && h.ok && h.volume > 1, JSON.stringify(h))
  for (const c of [0, 1, 2]) assert.ok(r.min[c] > [2, -1, 1][c]! - 0.05 && r.max[c] < [4, 1, 3][c]! + 0.05, JSON.stringify(r))
  assert.equal((k.do({ ops: [{ op: "volume.mesh", target: "piel" }] } as any) as any).error.code, "wrong_kind")
  // Una bola: su volumen, con una casilla de 1/20
  const m = netOf([44, 44, 44], (x, y, z) => Math.hypot(x - 21.5, y - 21.5, z - 21.5) - 18, 0, "a")!
  let vol = 0
  for (let f = 0; f < m.nf; f++) for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]] as const) { const [A, B, C] = [a, b, c].map((i) => m.vert(m.FV[m.FO[f]! + i]!)) as [number[], number[], number[]]; vol += (A[0]! * (B[1]! * C[2]! - B[2]! * C[1]!) - A[1]! * (B[0]! * C[2]! - B[2]! * C[0]!) + A[2]! * (B[0]! * C[1]! - B[1]! * C[0]!)) / 6 }
  near(vol / ((4 / 3) * Math.PI * 18 ** 3), 1, 0.01)
})
