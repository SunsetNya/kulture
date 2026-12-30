// Las fuerzas de la escena (src/core/force.ts, force.create): las notan todas las físicas, y contra fórmulas.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, worldBox } from "../src/core/doc.ts"
import { Field, forcesFor } from "../src/core/force.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { evalPose } from "../src/rig/rig.ts"

const fresh = (dir = mkdtempSync(join(tmpdir(), "kulture-fuerzas-"))): Kulture => new Kulture(dir)
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const at = (k: Kulture, id: string, t: number): number[] => [...stateAtTime(k.doc.state, t).objects.get(id)!.t]
/** Un brazo y una pierna. */
const side = (s: number, x: string): object[] => [
  { name: `clavicula.${x}`, parent: "pecho", head: [0.03 * s, 0, 1.4], tail: [0.17 * s, 0.01, 1.41] }, { name: `brazo.${x}`, parent: `clavicula.${x}`, head: [0.175 * s, 0.01, 1.405], tail: [0.215 * s, 0.03, 1.125] }, { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.215 * s, 0.03, 1.125], tail: [0.24 * s, 0, 0.88] },
  { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.24 * s, 0, 0.88], tail: [0.25 * s, -0.02, 0.7] }, { name: `muslo.${x}`, parent: "cadera", head: [0.09 * s, 0, 0.92], tail: [0.092 * s, -0.015, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.092 * s, -0.015, 0.5], tail: [0.095 * s, 0.01, 0.085] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.095 * s, 0.01, 0.085], tail: [0.1 * s, -0.16, 0.025] },
]
const middle = (k: Kulture, id: string, t: number): number[] => { const s = stateAtTime(k.doc.state, t), b = worldBox(s, s.objects.get(id)!); return b.min.map((v, i) => (v + b.max[i]!) / 2) }

test("un cuerpo en un sitio espeso cae a la velocidad que le toca, y el viento acaba llevando a su paso lo ligero", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "lastre", size: 0.2, at: [0, 0, 10] }, { op: "mesh.box", name: "suelta", size: 0.2, at: [3, 0, 10] }, { op: "force.create", kind: "drag", strength: 5, radius: 0, on: ["lastre"] })
  go(k, { op: "object.drop", target: ["lastre", "suelta"], record: true, seconds: 2 })
  // g / freno: 9,81 / 5
  const speed = (at(k, "lastre", 1)[2]! - at(k, "lastre", 1.4)[2]!) / 0.4
  assert.ok(Math.abs(speed / 1.962 - 1) < 0.03, `cae a ${speed}`)
  assert.ok(at(k, "suelta", 1)[2]! < 5.4, "a la otra no le afecta")
  const v = fresh()
  go(v, { op: "mesh.box", name: "pluma", size: 0.3, at: [0, 0, 60] }, { op: "force.create", kind: "wind", toward: [0, 1, 0], strength: 10, gust: 0 })
  go(v, { op: "object.drop", target: "pluma", record: true, density: { pluma: 0.01 }, seconds: 4 })
  const drift = at(v, "pluma", 3)[1]! - at(v, "pluma", 2)[1]!
  assert.ok(drift > 7.5 && drift < 12.5, `va a ${drift} m/s con un viento de 10`)
})

test("el imán atrae solo a lo suyo, el empuje aparta, y si la fuerza se mueve lo lleva detrás", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.1, at: [1, 0, 1] }, { op: "mesh.sphere", name: "otra", radius: 0.1, at: [-1, 0, 1] }, { op: "force.create", name: "iman", kind: "pull", at: [0, 0, 1], radius: 5, strength: 60, on: ["bola"] }, { op: "force.create", kind: "drag", strength: 3, radius: 0, on: ["bola"] })
  go(k, { op: "anim.keys", target: "iman", clip: "va", keys: [{ time: 0, position: [0, 0, 1] }, { time: 2, position: [0, 0, 1] }, { time: 4, position: [0, 3, 1] }] })
  go(k, { op: "object.drop", target: ["bola", "otra"], record: true, seconds: 5, start: 0 })
  const near = at(k, "bola", 2), later = at(k, "bola", 5)
  assert.ok(Math.hypot(near[0]!, near[1]!, near[2]! - 1) < 0.35, `flota junto al imán: ${near}`)
  assert.ok(Math.abs(later[1]! - 3) < 0.4, `y se va con él: ${later}`)
  assert.ok(at(k, "otra", 2)[2]! < 0.12, "la que no es suya cae")
  const p = fresh()
  go(p, { op: "mesh.sphere", name: "bola", radius: 0.1, at: [0.3, 0, 0.1] }, { op: "force.create", kind: "push", at: [0, 0, 0.1], radius: 2, strength: 40 })
  go(p, { op: "object.drop", target: "bola", record: true, seconds: 3 })
  assert.ok(at(p, "bola", 3)[0]! > 1.5)
})

test("el remolino gira a la velocidad que se dice a un tercio de su radio, y sube y se cierra", () => {
  const k = fresh()
  go(k, { op: "force.create", kind: "swirl", at: [1, 2, 0], radius: 3, strength: 10, lift: 4, inward: 2 })
  const f = new Field(forcesFor(k.doc.state, null)!), v = [0, 0, 0], far = [0, 0, 0], axis = [0, 0, 0]
  f.air(2, 2, 5, v)
  assert.ok(Math.abs(v[1]! - 10) < 1e-6 && v[0]! < 0 && v[2]! > 0, String(v))
  f.air(4.1, 2, 0, far)
  assert.deepEqual(far, [0, 0, 0])
  f.air(1, 2, 0, axis)
  assert.ok(Math.abs(axis[2]! - 4) < 1e-9 && Math.abs(axis[0]!) < 1e-9)
})

test("también lo notan la tela, lo blando, las partículas y un muñeco que cae", () => {
  const cloth = (force: object[]): number => {
    const k = fresh()
    go(k, { op: "mesh.plane", name: "trapo", size: [1, 1], at: [0, 0, 2], rotate: [90, 0, 0] }, ...force)
    go(k, { op: "cloth.simulate", target: "trapo", pin: { where: "y > 0.49" }, detail: 0.08, seconds: 1.5 })
    const o = k.doc.state.objects.get("trapo")!, b = worldBox(k.doc.state, o)
    return b.max[1] + b.min[1]
  }
  const calm = cloth([]), blown = cloth([{ op: "force.create", kind: "wind", toward: [0, 1, 0], strength: 9, gust: 0 }]), drawn = cloth([{ op: "force.create", kind: "pull", at: [0, -2, 1.5], radius: 6, strength: 25 }])
  assert.ok(Math.abs(calm) < 0.12 && blown > 0.3 && drawn < -0.3, `quieta ${calm}, con viento ${blown}, con imán ${drawn}`)
  const soft = (force: object[]): number => { const k = fresh(); go(k, { op: "mesh.sphere", name: "flan", radius: 0.2, at: [0, 0, 1.5] }, ...force); go(k, { op: "soft.drop", target: "flan", like: "jelly", detail: 6, seconds: 0.6 }); return middle(k, "flan", 0)[0]! }
  assert.ok(Math.abs(soft([])) < 0.02 && soft([{ op: "force.create", kind: "pull", at: [3, 0, 1], radius: 8, strength: 20 }]) > 0.5)
  const motes = (force: object[]): number[] => {
    const k = fresh()
    go(k, ...force, { op: "particles.emit", name: "chispas", look: "sparks", at: [0, 0, 1], count: 60, start: 0 })
    const s = stateAtTime(k.doc.state, 0.6), P = evaluatedMesh(s.objects.get("chispas")!).P, c = [0, 0, 0]
    P.forEach((v, i) => (c[i % 3] += (3 * v) / P.length))
    return c
  }
  // Un cuerpo que se desploma: el imán lo arrastra hacia su lado
  const fall = (force: object[]): number => {
    const k = fresh()
    go(k, { op: "rig.create", name: "ana", bones: [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.03] }, { name: "columna", parent: "cadera", head: [0, 0, 1.03], tail: [0, 0, 1.2] }, { name: "pecho", parent: "columna", head: [0, 0, 1.2], tail: [0, 0.01, 1.44] }, { name: "cuello", parent: "pecho", head: [0, 0.01, 1.44], tail: [0, 0, 1.53] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.53], tail: [0, 0, 1.74] }, ...side(1, "l"), ...side(-1, "r")] }, { op: "rig.limits", target: "ana", template: "biped" }, ...force)
    go(k, { op: "anim.ragdoll", target: "ana", start: 0, seconds: 1.5 })
    const s = stateAtTime(k.doc.state, 1.5)
    return evalPose(s.objects.get("ana")!.rig!.bones, s.objects.get("ana")!.rig!.pose).head[0]![0]!
  }
  const still = fall([]), dragged = fall([{ op: "force.create", kind: "pull", at: [4, 0, 1], radius: 10, strength: 12 }])
  assert.ok(Math.abs(still) < 0.4 && dragged > still + 0.8, `cae en ${still}; con el imán, en ${dragged}`)
  const free = motes([]), carried = motes([{ op: "force.create", kind: "wind", toward: [1, 0, 0], strength: 12, gust: 0 }])
  assert.ok(carried[0]! > free[0]! + 0.3, `chispas en ${free[0]}, con viento en ${carried[0]}`)
})

test("se guarda, se vuelve a abrir, se cambia y se avisa de lo que no puede ser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kulture-fuerzas-")), k = fresh(dir)
  go(k, { op: "mesh.box", name: "a" }, { op: "force.create", name: "aire", kind: "wind", toward: [0, 1, 0], strength: 7, gust: 0.6, on: ["a"] })
  const was = k.doc.state.objects.get("aire")!.force!
  assert.ok((await k.io({ action: "save", file: "f" } as any) as any).ok !== false)
  const l = fresh(dir)
  await l.io({ action: "open", file: "f" } as any)
  assert.deepEqual(l.doc.state.objects.get("aire")!.force, was)
  const r = go(l, { op: "force.update", target: "aire", strength: 12, toward: [0, 0, 1] })
  assert.ok(r.strength === 12 && r.toward[2] === 1 && l.doc.state.objects.get("aire")!.force!.gust === 0.6)
  assert.equal(forcesFor(l.doc.state, null), null, "solo es de «a»")
  const bad = (o: object): any => (l.do({ ops: [o] } as any) as any).error
  assert.equal(bad({ op: "force.create", kind: "pull", radius: 0 }).path, "radius")
  assert.equal(bad({ op: "force.update", target: "a", strength: 2 }).code, "wrong_kind")
  go(l, { op: "force.update", target: "aire", on: ["a", "aire"] }, { op: "object.set", target: "aire", visible: false })
  assert.equal(forcesFor(l.doc.state, "a"), null, "apagada no sopla")
})
