// Las cuentas de las máscaras (src/tex/reckon.ts): se leen, dan lo que deben, avisan de lo que no entienden y viajan con el archivo. Que la tarjeta dé lo mismo está en gpu.test.ts.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { packScene } from "../src/render/scene.ts"
import { compileTexture } from "../src/tex/eval.ts"
import { DEEDS, done, readReckoning } from "../src/tex/reckon.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"

const fresh = (dir = mkdtempSync(join(tmpdir(), "kulture-cuentas-"))): Kulture => new Kulture(dir)
/** Lo que vale una cuenta en un punto, con los campos ya sabidos. */
function worth(text: string, p: readonly number[] = [0, 0, 0], given: Record<string, number> = {}): number {
  const { steps, fields } = readReckoning(text, Object.keys(given)), st: number[] = [], kept: number[] = []
  for (const s of steps) {
    if ("put" in s) st.push(s.put)
    else if ("at" in s) st.push(p[s.at] ?? 0)
    else if ("field" in s) st.push(given[fields[s.field]!]!)
    else if ("keep" in s) kept[s.keep] = st.at(-1)!
    else if ("stash" in s) kept[s.stash] = st.pop()!
    else if ("take" in s) st.push(kept[s.take]!)
    else { const n = s.deed < 17 ? 1 : s.deed < 30 ? 2 : 3, a = st.splice(-n); st.push(done(s.deed, a[0]!, a[1]!, a[2]!)) }
  }
  assert.equal(st.length, 1, "la pila acaba con un solo número")
  return st[0]!
}

test("las cuentas dan lo mismo que en JavaScript, con sus precedencias y sus variables", () => {
  const cases: [string, (x: number, y: number, z: number) => number][] = [
    ["1 + 2 * 3 - 4 / 8", () => 6.5], ["-x ** 2 + y", (x, y) => -(x ** 2) + y], ["2 ** 3 ** 2", () => 512], ["(x + y) * (x - y)", (x, y) => (x + y) * (x - y)], ["x < y ? 1 : z > 0 ? 2 : 3", (x, y, z) => (x < y ? 1 : z > 0 ? 2 : 3)],
    ["x > 0 && y > 0 || !(z != 0)", (x, y, z) => ((x > 0 && y > 0) || !(z !== 0) ? 1 : 0)], ["r = length(x, y, z)\na = r * 2 // el doble\na + r / a", (x, y, z) => 2 * Math.hypot(x, y, z) + 0.5], ["let c = 3; const d = c * x; max(c, d, 1, z)", (x, _y, z) => Math.max(3, 3 * x, 1, z)],
    ["mix(x, y, 0.25) + clamp(z, 0, 1) + smoothstep(0, 2, 1) + step(0.5, x)", (x, y, z) => x + (y - x) * 0.25 + Math.min(1, Math.max(0, z)) + 0.5 + (x < 0.5 ? 0 : 1)], ["mod(x, 0.3) + (y % 0.7) + fract(z)", (x, y, z) => x - 0.3 * Math.floor(x / 0.3) + y - 0.7 * Math.floor(y / 0.7) + z - Math.floor(z)],
    ["atan2(y, x) + sin(x) * cos(y) + exp(z) + sqrt(abs(x)) + pi", (x, y, z) => Math.atan2(y, x) + Math.sin(x) * Math.cos(y) + Math.exp(z) + Math.sqrt(Math.abs(x)) + Math.PI],
  ]
  for (const [text, js] of cases) for (const p of [[0.3, -0.8, 0.5], [-1.2, 0.4, -0.9], [2, 3, 0.1]] as const) assert.ok(Math.abs(worth(text, p) - js(...(p as unknown as [number, number, number]))) < 1e-9, `${text} en ${p}: ${worth(text, p)} y debería ser ${js(...(p as unknown as [number, number, number]))}`)
  assert.equal(worth("a * a + b", [], { a: 3, b: 0.5 }), 9.5)
  // Lo que se repite se hace una vez, y una suma larga por el lado largo no llena la pila
  assert.equal(readReckoning("s = sin(x * 3 + y); s * s + s", []).steps.filter((s) => "deed" in s && DEEDS[s.deed] === "sin").length, 1)
  assert.ok(readReckoning("1 * x + (y * (z + x * (y + z * (x + y * (z + x * (y + z * (x + y * z)))))))", []).deep <= 3)
  for (const wild of ["1 / 0", "0 / x", "sqrt(-1)", "log(0)", "(-2) ** 0.5", "0 ** -1", "exp(1e9)", "asin(7)", "x % 0", "tan(pi / 2)"]) assert.ok(Number.isFinite(worth(wild)), wild)
})

test("lo que no se entiende se dice con su sitio y su arreglo", () => {
  const k = fresh(), bad = (mask: unknown): any => { const r = k.do({ ops: [{ op: "material.create", name: "m", layers: [{ name: "a", mask, set: { color: "#ff0000" } }] }] } as any) as any; assert.ok(!r.ok, JSON.stringify(mask)); return r.error }
  assert.match(bad({ formula: "x + ruido" }).message, /«ruido» no es nada.*⟨r⟩/)
  assert.match(bad({ formula: "x + ruido" }).hint, /with/)
  assert.match(bad({ formula: "sen(x)" }).message, /ninguna función «sen»/)
  assert.match(bad({ formula: "clamp(x, 1)" }).message, /lleva 3 números, y hay 2/)
  assert.match(bad({ formula: "(x + 1" }).message, /falta «\)» al final/)
  assert.match(bad({ formula: "a = 3;" }).message, /última línea/)
  assert.match(bad({ formula: "x = 3; x" }).message, /ya es otra cosa/)
  assert.match(bad({ formula: "x", with: { a: "noise" } }).message, /no lo usa/)
  assert.equal(bad({ formula: "a", with: { a: { noise: { talla: 3 } } } }).path, "layers[0].mask.with.a.noise.talla")
  assert.match(bad({ noise: {}, with: { a: 1 } }).message, /va con `formula`/)
  assert.match(bad({ expression: "x" }).hint, /formula/)
  // Doce variables que siguen haciendo falta hasta el final caben; muchas más, no, y se dice
  const many = (n: number): string => `${Array.from({ length: n }, (_, i) => `v${i} = sin(x * ${i + 1})`).join("; ")}; ${Array.from({ length: n }, (_, i) => `v${i} * v${i}`).join(" + ")}`
  assert.ok((k.do({ ops: [{ op: "material.create", name: "bien", layers: [{ name: "a", mask: { formula: many(12) }, set: { color: "#ff0000" } }] }] } as any) as any).ok)
  assert.match(bad({ formula: many(20) }).message, /caben 12/)
})

test("pinta donde dice, con caras y regiones dentro, y vuelve igual de un archivo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kulture-cuentas-")), k = fresh(dir)
  const r = k.do({ ops: [{ op: "material.create", name: "m", color: "#000000", layers: [{ name: "a", mask: { formula: "bz > 0.5 ? arriba : lado * 0.5", with: { arriba: { faces: "+x" }, lado: { facing: "-y", within: 10 } } }, set: { color: "#ffffff" } }] }, { op: "mesh.box", name: "caja", size: [1, 1, 2], at: [0, 0, 1], material: "m" }] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const seen = (e: Kulture): number[] => {
    const { scene } = packScene(e.doc.state, { width: 8, height: 8 }), o = scene.objects.find((x) => x.id === "caja")!, tex = compileTexture(o.prep), out = new Float64Array(SURF_SIZE), T = trianglesOf(e.doc.state.objects.get("caja")!.mesh!, 30)
    return [[[1, 0, 0], 0.5], [[1, 0, 0], -0.5], [[0, -1, 0], 0.5], [[0, -1, 0], -0.5]].map(([n, z]) => {
      const N = n as number[]
      let t = 0
      while (!(T.N[T.corner[t * 3]! * 3]! * N[0]! + T.N[T.corner[t * 3]! * 3 + 1]! * N[1]! > 0.9)) t++
      tex.surface(0, N[0]! * 0.5 + (N[0] ? 0 : 0.1), N[1]! * 0.5 + (N[1] ? 0 : 0.1), z as number, N[0]!, N[1]!, N[2]!, t, 0, out)
      return Math.round(out[SURF.R]! * 1000) / 1000
    })
  }
  assert.deepEqual(seen(k), [1, 0, 0, 0.5])
  await k.io({ action: "save", file: "g" } as any)
  const l = fresh(dir)
  await l.io({ action: "open", file: "g" } as any)
  assert.deepEqual(seen(l), [1, 0, 0, 0.5])
  assert.deepEqual(l.doc.state.materials.get("m")!.layers![0]!.mask, k.doc.state.materials.get("m")!.layers![0]!.mask)
})
