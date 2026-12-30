// Padres e hijos: colgar algo de otra cosa nunca lo mueve, y `at` y `rotate` son siempre del mundo.

import { test } from "node:test"
import assert from "./asegura.ts"
import type { Kulture } from "../src/engine.ts"
import { m4, type Mat4 } from "../src/math/vec.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { fresh, ok } from "./ayuda.ts"

const run = (k: Kulture, ...ops: any[]) => ok(k.do({ ops })) as any
const get = (k: Kulture, id: string) => k.doc.state.objects.get(id) as Obj
const world = (k: Kulture, id: string) => worldMatrix(k.doc.state, get(k, id))
/** Los vértices de un objeto tal como se ven, en el mundo. */
function seen(k: Kulture, id: string): number[] {
  const o = get(k, id), M = world(k, id), m = evaluatedMesh(o), out: number[] = []
  for (let v = 0; v < m.nv; v++) out.push(...m4.point(M, [m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2]]))
  return out
}
function same(a: ArrayLike<number>, b: ArrayLike<number>, what: string, tol = 1e-6): void {
  assert.equal(a.length, b.length, what)
  let worst = 0
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
  assert.ok(worst <= tol, `${what}: se ha movido ${worst}`)
}

/** Un grupo dentro de otro, girados y a otra escala. */
const NEST = [
  { op: "object.empty", name: "fuera", at: [2, 1, 0.5] },
  { op: "object.empty", name: "dentro", at: [2.5, 1, 0.8], parent: "fuera" },
  { op: "object.transform", target: "dentro", rotate: [15, 0, 40] },
  { op: "object.transform", target: "fuera", rotate: [20, -10, 70], scale: 1.5 },
]

test("crear con `parent` deja cada figura donde dicen `at` y `rotate`, también dentro de un grupo girado", () => {
  const line = [[0, 0, 0], [0.2, 0, 0.1], [0.3, 0.1, 0.3]], square = [[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1]]
  const shapes: any[] = [
    { op: "mesh.box", size: [0.2, 0.3, 0.1] }, { op: "mesh.plane", size: [0.2, 0.3] }, { op: "mesh.cylinder", radius: 0.1, height: 0.4 }, { op: "mesh.sphere", radius: 0.1 },
    { op: "mesh.lathe", profile: [[0, 0], [0.1, 0], [0.12, 0.2]] }, { op: "mesh.tube", path: line, radius: 0.02 }, { op: "mesh.shape", outline: square, depth: 0.05 }, { op: "mesh.text", text: "K", size: 0.2, depth: 0.02 },
  ]
  const place = { at: [1, -2, 0.7], rotate: [10, 20, 30] }
  for (const s of shapes) {
    const k = fresh()
    run(k, ...NEST, { ...s, name: "suelta", ...place }, { ...s, name: "colgada", ...place, parent: "dentro" }, { ...s, name: "sinsitio", parent: "dentro" })
    assert.equal(get(k, "colgada").parent, "dentro", s.op)
    same(seen(k, "colgada"), seen(k, "suelta"), s.op)
    // Sin sitio propio nace en el origen del padre y girada como él
    assert.deepEqual([get(k, "sinsitio").t, get(k, "sinsitio").r], [[0, 0, 0], [0, 0, 0]], s.op)
  }
})

test("colgar y soltar no mueve, gira ni deforma nada: mallas con modificador, hijos, luces, cámaras y grupos", () => {
  const k = fresh()
  run(k, ...NEST,
    { op: "mesh.box", name: "caja", size: [0.4, 0.2, 0.1], at: [1, 1, 1], rotate: [10, 20, 30] }, { op: "object.transform", target: "caja", scale: [1, 2, -0.5] },
    { op: "modifier.add", target: "caja", type: "mirror", axis: "x", offset: 0.3 },
    { op: "mesh.sphere", name: "bola", radius: 0.1, at: [1.4, 1, 1], parent: "caja" },
    { op: "light.create", name: "foco", type: "spot", at: [0, 0, 3], lookAt: [1, 1, 0], power: 50 }, { op: "camera.create", name: "camara", at: [3, -3, 2], lookAt: [0, 0, 1] },
    { op: "object.empty", name: "grupo", at: [0, 1, 0] }, { op: "object.transform", target: "grupo", rotate: [0, 45, 0] }, { op: "mesh.box", name: "hijo", size: [0.1, 0.1, 0.1], at: [0.3, 1, 0.3], parent: "grupo" })
  const all = ["caja", "bola", "foco", "camara", "grupo", "hijo"], before = new Map(all.map((id) => [id, world(k, id)])), looks = new Map(["caja", "bola", "hijo"].map((id) => [id, seen(k, id)]))
  const mesh = get(k, "caja").mesh, check = (when: string) => {
    for (const id of all) same(world(k, id) as Mat4, before.get(id)!, `${id} ${when}`)
    for (const [id, P] of looks) same(seen(k, id), P, `${id} ${when}`)
  }
  run(k, { op: "object.parent", target: ["caja", "foco", "camara", "grupo"], parent: "dentro" })
  check("al colgar")
  assert.equal(get(k, "caja").mesh, mesh, "la malla no hacía falta tocarla")
  run(k, { op: "object.parent", target: ["caja", "foco", "camara", "grupo"], parent: "fuera" })
  check("al cambiar de padre")
  run(k, { op: "object.parent", target: ["caja", "foco", "camara", "grupo"], parent: null })
  check("al soltar")
  // Y los números vuelven a ser los de antes, sin decimales raros
  assert.deepEqual([get(k, "grupo").t.map((v) => Math.round(v * 1e9) / 1e9), get(k, "grupo").r, get(k, "grupo").s], [[0, 1, 0], [0, 45, 0], [1, 1, 1]])
})

test("un padre estirado más en un eje que en otro tampoco deforma lo que se cuelga de él, ni a sus hijos", () => {
  const k = fresh()
  run(k, { op: "object.empty", name: "raro", at: [1, 0, 0] }, { op: "object.transform", target: "raro", rotate: [0, 0, 30], scale: [1, 3, 0.5] },
    { op: "mesh.box", name: "a", size: [0.4, 0.2, 0.1], at: [2, 1, 1], rotate: [25, 0, 10] }, { op: "mesh.box", name: "b", size: [0.1, 0.1, 0.1], at: [2, 1, 1.2], rotate: [0, 30, 0], parent: "a" },
    { op: "object.empty", name: "g", at: [0, 2, 0] }, { op: "object.transform", target: "g", rotate: [0, 40, 0] }, { op: "mesh.box", name: "c", size: [0.1, 0.2, 0.3], at: [0.2, 2, 0.2], rotate: [5, 6, 7], parent: "g" })
  const looks = new Map(["a", "b", "c"].map((id) => [id, seen(k, id)]))
  run(k, { op: "object.parent", target: ["a", "g"], parent: "raro" })
  for (const [id, P] of looks) same(seen(k, id), P, `${id} al colgar`)
  run(k, { op: "object.parent", target: ["a", "g"], parent: null })
  for (const [id, P] of looks) same(seen(k, id), P, `${id} al soltar`)
})

test("duplicar dentro de un grupo girado mueve, gira y refleja en el mundo", () => {
  const twin = (parent?: string) => {
    const k = fresh(), leg = { op: "mesh.box", name: "pata", size: [0.05, 0.08, 0.4], at: [0.3, 0.2, 0.5], rotate: [5, 10, 0], ...(parent ? { parent } : {}) }
    run(k, ...NEST, leg, { op: "object.duplicate", target: "pata", name: "movida", move: [0.1, 0, 0.2] }, { op: "object.duplicate", target: "pata", name: "corro", count: 3, rotate: [0, 0, 90], around: [0, 0, 0] }, { op: "object.duplicate", target: "pata", name: "espejo", mirror: "x" })
    return ["movida", "corro", "corro.2", "corro.3", "espejo"].map((id) => ({ id, parent: get(k, id).parent ?? undefined, P: seen(k, id) }))
  }
  const free = twin(), hung = twin("dentro")
  free.forEach((f, i) => {
    assert.equal(hung[i].parent, "dentro", f.id)
    same(hung[i].P, f.P, f.id)
  })
})

test("hornear la transformación deja en su sitio lo que cuelga, y funciona con padre", () => {
  const k = fresh()
  run(k, ...NEST, { op: "mesh.box", name: "a", size: [0.4, 0.2, 0.1], at: [1, 1, 1], rotate: [10, 20, 30], parent: "dentro" }, { op: "mesh.box", name: "b", size: [0.1, 0.1, 0.1], at: [1, 1, 1.2], parent: "a" })
  const looks = new Map(["a", "b"].map((id) => [id, seen(k, id)]))
  run(k, { op: "object.apply", target: "a" })
  for (const [id, P] of looks) same(seen(k, id), P, id)
  same(world(k, "a") as Mat4, m4.identity(), "a no queda en el origen del mundo", 1e-9)
  assert.equal(get(k, "a").parent, "dentro")
})

test("vincular a un esqueleto una malla girada y a escala da la misma pose que si estuviera horneada", () => {
  const pose = (apply: boolean) => {
    const k = fresh()
    run(k, { op: "mesh.box", name: "brazo", size: [0.1, 0.6, 0.1], segments: [2, 12, 2] }, { op: "object.transform", target: "brazo", rotate: [0, 0, 90], scale: [2, 1, 0.5], move: [0.3, 0, 1] }, ...(apply ? [{ op: "object.apply", target: "brazo" }] : []),
      { op: "rig.create", name: "huesos", bones: [{ name: "uno", head: [0, 0, 1], tail: [0.3, 0, 1] }, { name: "dos", parent: "uno", head: [0.3, 0, 1], tail: [0.6, 0, 1] }] }, { op: "rig.bind", target: "brazo", rig: "huesos" }, { op: "rig.pose", target: "huesos", bones: { dos: { rotate: [0, -60, 0] } } })
    return seen(k, "brazo")
  }
  const a = pose(false), b = pose(true)
  assert.ok(Math.max(...a.filter((_, i) => i % 3 === 2)) > 1.15, "no se ha doblado")
  same(a, b, "pose", 1e-5)
})

test("al colgar de algo estirado, una pieza girada conserva su eje", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "casa", size: 1 }, { op: "object.transform", target: "casa", scale: [4, 1, 2], move: [1, 0, 0] }, { op: "mesh.box", name: "puerta", size: [1, 0.1, 2], at: [2, 3, 0], rotate: [0, 0, 30] })
  const before = seen(k, "puerta"), axis = world(k, "puerta").slice(12, 15)
  run(k, { op: "object.parent", target: "puerta", parent: "casa" })
  same(seen(k, "puerta"), before, "la forma")
  same(world(k, "puerta").slice(12, 15), axis, "el eje", 1e-9)
})

test("una luz y una cámara que cuelgan de un grupo girado se recolocan con sitios del mundo, y siguen colgando", () => {
  const k = fresh()
  run(k, ...NEST, { op: "light.create", name: "luz", type: "spot", at: [0, 0, 2], lookAt: [0, 1, 0] }, { op: "camera.create", name: "ojo", at: [0, -3, 1], lookAt: [0, 0, 1] }, { op: "object.parent", target: ["luz", "ojo"], parent: "dentro" })
  run(k, { op: "light.update", id: "luz", at: [0, 0, 3] }, { op: "camera.update", id: "ojo", at: [1, -4, 2], lookAt: [2, 0, 1] })
  for (const [id, at, aim] of [["luz", [0, 0, 3], [0, 1, 0]], ["ojo", [1, -4, 2], [2, 0, 1]]] as const) {
    const w = world(k, id), long = Math.hypot(...at.map((v, i) => aim[i] - v)), look = m4.dir(w, [0, 0, -1])
    assert.equal(get(k, id).parent, "dentro")
    same(m4.point(w, [0, 0, 0]), at, `${id}: dónde está`)
    same(look, at.map((v, i) => (aim[i] - v) / long), `${id}: a dónde mira, y sin escala`)
  }
  const before = m4.point(world(k, "ojo"), [0, 0, 0])
  run(k, { op: "object.transform", target: "fuera", move: [1, 0, 0] })
  same(m4.point(world(k, "ojo"), [0, 0, 0]), [before[0] + 1, before[1], before[2]], "al mover el grupo, va con él")
})

test("una cámara o una luz que han ido con su grupo siguen mirando a donde miran al retocarlas; y si el padre está estirado, se dice", () => {
  const k = fresh(), look = (id: string) => m4.dir(world(k, id), [0, 0, -1])
  run(k, { op: "object.empty", name: "grua", at: [0, 0, 0] }, { op: "mesh.box", name: "coche", size: [1, 1, 1], at: [10, 0, 1] }, { op: "camera.create", name: "ojo", at: [0, -3, 1], lookAt: [0, 0, 1] }, { op: "light.create", name: "luz", type: "spot", at: [0, 0, 4], lookAt: [0, 0, 1] }, { op: "object.parent", target: ["ojo", "luz"], parent: "grua" })
  run(k, { op: "object.transform", target: "grua", move: [10, 0, 0] })
  const was = look("ojo")
  run(k, { op: "camera.update", id: "ojo", roll: 10 }, { op: "light.update", id: "luz", at: [10, 3, 4] })
  same(look("ojo"), was, "la cámara solo se inclina")
  const d = look("luz"), long = Math.hypot(3, 3)
  same(d, [0, -3 / long, -3 / long], "la luz sigue apuntando al coche")
  // De una caja estirada en un solo eje no se puede colgar algo que apunte: ni torcida ni callando
  run(k, { op: "object.transform", target: "coche", scale: [3, 1, 1] }, { op: "camera.create", name: "otra", at: [10, -4, 2], lookAt: "coche" }, { op: "object.parent", target: "otra", parent: "coche" })
  const r = k.do({ ops: [{ op: "camera.update", id: "otra", at: [13, -4, 2], lookAt: "coche" }] }) as any
  assert.match(r.error.message, /estirado más en un eje/)
  run(k, r.error.example, { op: "camera.update", id: "otra", at: [13, -4, 2], lookAt: "coche" })
})
