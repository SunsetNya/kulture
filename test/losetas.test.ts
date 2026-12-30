// Losetas UDIM: una superficie en varias imágenes, una por cuadrado de sus UV. Las de test/datos y el .blend los hizo Blender 5.2: cuatro colores lisos (rojo, verde, azul y
// amarillo) con una esquina blanca abajo a la izquierda, y un panel de dos por dos con cada cara en su cuadrado.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { readImage } from "../src/io/image.ts"

const engines: Kulture[] = []
after(async () => { for (const k of engines) await k.close() })
const TILES = ["1001", "1002", "1011", "1012"]
const fresh = (...files: string[]): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-udim-"))); engines.push(k); mkdirSync(join(k.root, "proyectos", "u"), { recursive: true }); for (const f of files) copyFileSync(new URL(`./datos/${f}`, import.meta.url), join(k.root, "proyectos", "u", f)); return k }
const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** El color del centro de cada cara del panel, y el de su esquina de abajo a la izquierda, en sRGB de 0 a 255. */
const seen = async (k: Kulture): Promise<Map<string, number[]>> => {
  run(k, { op: "scene.environment", preset: "color", top: "#ffffff", bottom: "#ffffff", strength: 1 }, { op: "scene.set", tone: "neutral", exposure: 0 }, { op: "camera.create", name: "c", at: [1, -5, 1], lookAt: [1, 0, 1], ortho: 2 })
  const r = await k.render({ camera: "c", width: 80, aspect: "1:1", samples: 8, threads: 0, device: "cpu", denoise: false } as any) as any, im = readImage(r.png, "a"), at = (x: number, z: number): number[] => { const i = (Math.round((1 - z / 2) * 80) * im.width + Math.round((x / 2) * 80)) * im.channels; return Array.from(im.data.slice(i, i + 3)) }
  return new Map([[0, 0], [1, 0], [0, 1], [1, 1]].flatMap(([x, z]) => [[`${x}${z}`, at(x! + 0.6, z! + 0.6)], [`${x}${z} esquina`, at(x! + 0.12, z! + 0.12)]]))
}
const check = (m: Map<string, number[]>): void => {
  const top = (k: string): string => { const [r, g, b] = m.get(k) as [number, number, number], hi = Math.max(r, g, b); return [r, g, b].map((v) => (v > 0.75 * hi ? 1 : 0)).join("") }
  assert.deepEqual([top("00"), top("10"), top("01"), top("11")], ["100", "010", "001", "110"], JSON.stringify([...m]))
  // Cada una derecha: su esquina blanca, en su sitio
  for (const k of ["00", "10", "01", "11"]) assert.equal(top(`${k} esquina`), "111", `${k}: ${m.get(`${k} esquina`)}`)
}

test("un .blend con losetas entra con cada color en su cara, vayan dentro o al lado", async () => {
  const k = fresh("losetas.blend"), r = run(k, { op: "object.import", file: "u/losetas.blend", name: "panel" })
  assert.ok(!(r.warnings ?? []).some((w: string) => /foto/.test(w)), JSON.stringify(r.warnings))
  check(await seen(k))
  // Y con las imágenes al lado del archivo, sin meter dentro
  const out = fresh("losetas-fuera.blend", ...TILES.map((n) => `piel.${n}.png`)), q = run(out, { op: "object.import", file: "u/losetas-fuera.blend", name: "panel" })
  assert.ok(!(q.warnings ?? []).some((w: string) => /foto/.test(w)), JSON.stringify(q.warnings))
  check(await seen(out))
})

test("material.create con <UDIM>: junta las que haya, aunque midan distinto, y no las vuelve a juntar; sin ninguna, lo dice", async () => {
  const k = fresh("losetas.blend", ...TILES.map((n) => `piel.${n}.png`))
  run(k, { op: "object.import", file: "u/losetas.blend", name: "panel" })
  const id = [...k.doc.state.objects.values()].find((o) => o.mesh)!.id
  run(k, { op: "material.create", name: "nuevo", photo: { color: "u/piel.<UDIM>.png" } }, { op: "material.assign", target: id, material: "nuevo" })
  const p = (k.doc.state.materials.get("nuevo") as any).layers[0].set.photo
  assert.deepEqual([p.project, p.size, p.offset ?? [0, 0]], ["uv", [2, 2], [0, 0]])
  check(await seen(k))
  const made = (): string[] => readdirSync(join(k.root, "proyectos", "importados")).filter((f) => f.startsWith("udim-")), before = made()
  run(k, { op: "material.create", name: "otro", photo: { color: "u/piel.<UDIM>.png", roughness: "u/piel.<UDIM>.png" } })
  assert.ok(before.length === 1 && made().length === 2, `${made()}`)
  const im = readImage(readFileSync(join(k.root, "proyectos", "importados", before[0]!)), "a")
  assert.deepEqual([im.width, im.height], [128, 128], "la pequeña crece hasta la medida de las demás")
  const bad = k.do({ ops: [{ op: "material.create", name: "x", photo: { color: "u/nada.<UDIM>.png" } }] } as any) as any
  assert.ok(!bad.ok && /loseta/.test(bad.error.message), JSON.stringify(bad.error))
  assert.ok(!(k.do({ ops: [{ op: "material.create", name: "x", photo: { color: "../piel.<UDIM>.png" } }] } as any) as any).ok, "de su carpeta no sale")
})
