// Pelo de persona: la luz en una hebra (src/render/strand.ts), la cabellera pelo a pelo (hair.groom) y la piel que pasa por unos puntos (forma `skin` del barro).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { Probe } from "../src/query/probe.ts"
import { strandAim, strandEval, strandLook } from "../src/render/strand.ts"

const owner = {}, skip = (await openGpu(owner)) ? false : "no hay tarjeta gráfica"
test.after(() => closeGpu(owner))
const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-hebra-")))
const ok = (r: any): any => (assert.ok(r.ok, JSON.stringify(r.error)), r)

const probeOf = (k: Kulture, id: string): Probe => { const t = trianglesOf(k.doc.state.objects.get(id)!.mesh!, 180); return new Probe(t.positions, t.normals) }

/** Una suerte repetible. */
function dice(seed: number): () => number {
  let s = seed
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 }
}

test("una hebra no crea luz: la blanca la devuelve casi toda, la oscura se queda con parte, y se elige hacia dónde va como toca", () => {
  const rnd = dice(7), out = new Float64Array(4), dir = new Float64Array(3)
  for (const [tilt, rough, wide, off] of [[0, 0.25, 0.3, 0], [0.5, 0.25, 0.3, 0.4], [-0.8, 0.1, 0.2, -0.7], [0.3, 0.6, 0.6, 0.9]] as const) {
    const c = Math.sqrt(1 - tilt * tilt)
    for (const color of [[0.98, 0.98, 0.98], [0.3, 0.15, 0.06]] as const) {
      strandLook(0, tilt, c, rough, wide, off, 1.55, ...color)
      // Todas las direcciones por igual: lo que sale en total, y que la suerte sume uno
      let sent = 0, luck = 0, blue = 0
      const n = 120, m = 240
      for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        const y = -1 + (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = (2 * Math.PI * (j + 0.5)) / m
        strandEval(r * Math.cos(a), y, r * Math.sin(a), out)
        sent += (out[0]! * 4 * Math.PI) / (n * m)
        blue += (out[2]! * 4 * Math.PI) / (n * m)
        luck += (out[3]! * 4 * Math.PI) / (n * m)
      }
      assert.ok(Math.abs(luck - 1) < 0.04, `la suerte suma ${luck}`)
      assert.ok(sent < 1.03, `no sale más de lo que entra: ${sent}`)
      if (color[0] > 0.9) assert.ok(sent > 0.88, `la blanca lo devuelve: ${sent}`)
      else assert.ok(blue < 0.8 * sent, `la oscura se queda con el azul: ${blue} de ${sent}`)
      // Eligiendo como dice: la misma cuenta
      let picked = 0
      const N = 6000
      for (let i = 0; i < N; i++) if (strandAim(rnd(), rnd(), rnd(), dir)) {
        strandEval(dir[0]!, dir[1]!, dir[2]!, out)
        if (out[3]! > 0) picked += out[0]! / out[3]! / N
      }
      assert.ok(Math.abs(picked - sent) < 0.05, `eligiendo ${picked}, barriendo ${sent}`)
    }
  }
})

const guides = [-0.06, -0.03, 0, 0.03, 0.06].map((x) => [[x, -0.02, 0.118 - Math.abs(x) * 0.4], [x * 1.4, -0.09, 0.12], [x * 1.7, -0.135, 0.02], [x * 1.8, -0.14, -0.12]])
const melena = { op: "hair.groom", name: "melena", on: "cabeza", guides, count: 900, reach: 0.02, segments: 12, material: "pelo" }
const head = [{ op: "mesh.sphere", name: "cabeza", radius: 0.12, segments: 48, rings: 32 }, { op: "material.create", name: "pelo", color: "#8a5a34", roughness: 0.25, hair: 0.3 }]

test("la cabellera nace de la piel, no se mete en ella, sale igual cada vez y con `each` cada guía es un mechón", () => {
  const k = fresh()
  ok(k.do({ ops: [...head, melena] as any }))
  const o = k.doc.state.objects.get("melena")!, P = o.mesh!.P
  const each = P.length / 3 / 900
  assert.ok(Number.isInteger(each), `${P.length / 3} puntos para 900 pelos`)
  let deep = 0, far = 0
  for (let i = 0; i < 900; i += 7) {
    const root = [P[i * each * 3]!, P[i * each * 3 + 1]!, P[i * each * 3 + 2]!]
    far = Math.max(far, Math.abs(Math.hypot(...root) - 0.12))
    for (let j = 0; j < each; j++) deep = Math.max(deep, 0.12 - Math.hypot(P[(i * each + j) * 3]!, P[(i * each + j) * 3 + 1]!, P[(i * each + j) * 3 + 2]!))
  }
  assert.ok(far < 0.0025, `la raíz, a ${far} de la piel`)
  assert.ok(deep < 0.003, `lo más hondo, ${deep}`)
  const again = fresh()
  ok(again.do({ ops: [...head, melena] as any }))
  assert.deepEqual(again.doc.state.objects.get("melena")!.mesh!.P, P)
  // Una guía larga y otra corta, cada una a lo suyo: con `each`, a las dos les toca lo mismo
  const two = [guides[0]!, guides[4]!.map(([x, y, z]) => [x! * 0.9, y! * 0.9, z! * 0.95 + 0.004])]
  ok(k.do({ ops: [{ ...melena, name: "dos", guides: two, count: 200, each: true }] as any }))
  const Q = k.doc.state.objects.get("dos")!.mesh!.P, per = Q.length / 3 / 200, left = Array.from({ length: 200 }, (_, i) => Q[(i * per + per - 1) * 3]! < 0).filter(Boolean).length
  assert.equal(left, 100)
})

test("el pelo se ve igual trazado con la tarjeta que con el procesador", { skip }, async (t) => {
  const k = fresh()
  t.after(() => k.close())
  ok(k.do({ ops: [...head, { ...melena, count: 2500, radius: 0.0006 }, { op: "light.create", name: "sol", type: "sun", at: [0, -1, 1], lookAt: [0, 0, 0], power: 3 }, { op: "camera.create", name: "cam", at: [0, -0.9, 0.1], lookAt: [0, 0, 0], lens: 60 }, { op: "scene.set", exposure: 0 }] as any }))
  const shots: any[] = []
  for (const device of ["gpu", "cpu"]) shots.push(readImage((await k.render({ camera: "cam", width: 96, aspect: 1, samples: device === "gpu" ? 256 : 64, denoise: false, wait: true, device } as any)).png, "r"))
  // Por cuadros de 12 puntos: punto a punto manda el ruido
  const seen = (i: any): number[] => Array.from({ length: 64 }, (_, b) => { let s = 0; for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) for (let c = 0; c < 3; c++) s += i.data[((Math.floor(b / 8) * 12 + y) * 96 + (b % 8) * 12 + x) * i.channels + c]; return s / 432 })
  const [a, b] = shots.map(seen) as [number[], number[]], apart = a.map((v, i) => Math.abs(v - b[i]!))
  assert.ok(Math.max(...apart) < 9, `el cuadro que más se separa: ${Math.max(...apart)}`)
  assert.ok(apart.reduce((x, y) => x + y) / 64 < 2, `de media: ${apart.reduce((x, y) => x + y) / 64}`)
})

test("la piel `skin` pasa por los puntos medidos, y donde se dice que hay holgura puede apartarse", () => {
  const k = fresh(), at = [0, 0, 1], points: number[][] = []
  // Un huevo con una punta delante, medido en 80 sitios
  const far = (x: number, y: number, z: number): number => 0.1 * (1 + 0.25 * z) + 0.03 * Math.exp(-((x * x + z * z) / 0.05)) * (y < 0 ? 1 : 0)
  for (let i = 0; i < 80; i++) { const z = 1 - (2 * (i + 0.5)) / 80, a = i * 2.399963, r = Math.sqrt(1 - z * z), d = [r * Math.cos(a), r * Math.sin(a), z] as const, l = far(...d); points.push([d[0] * l, d[1] * l, 1 + d[2] * l]) }
  points.push([0, -0.13, 1])
  ok(k.do({ ops: [{ op: "clay.create", name: "cara", resolution: 110, parts: [{ name: "piel", shape: "skin", at, points }] }, { op: "clay.bake", target: "cara" }] as any }))
  const probe = probeOf(k, "cara")
  let worst = 0
  for (const p of points) worst = Math.max(worst, Math.hypot(...probe.nearest(p as any)!.point.map((v: number, i: number) => v - p[i]!)))
  assert.ok(worst < 0.0022, `lo que más se aparta: ${worst}`)
  const bad = k.do({ ops: [{ op: "clay.create", name: "mal", parts: [{ name: "piel", shape: "skin", at, points: points.slice(0, 3) }] }] as any })
  assert.equal((bad as any).error.code, "bad_params")
})
