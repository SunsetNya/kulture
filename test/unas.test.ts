// Una uña tiene que nacer del dedo: la raíz bajo la piel, la carne más alta a los lados, la lámina a la vista y el borde a la altura de la punta. Se mide
// tocando la carne y la lámina con rayos, no mirando.

import { test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { trianglesOf, type PolyMesh } from "../src/mesh/mesh.ts"
import { Probe } from "../src/query/probe.ts"

/** Un dedo de pie (de 5 cm, con el dorso hacia −Y y la yema hacia +Y), centrado en `x`. */
const finger = (name: string, x = 0, more: object = {}) => [
  { op: "clay.create", name, resolution: 150, blend: 0, parts: [{ name: "f", shape: "limb", path: [[x, 0, 0], [x, 0, 0.02], [x, 0, 0.026], [x, 0.0004, 0.033], [x, 0.0004, 0.039], [x, 0.0006, 0.045], [x, 0.0012, 0.049]], radius: [0.0081, 0.0079, 0.008, 0.00775, 0.0077, 0.0071, 0.0057], front: [0.0065, 0.0062, 0.0059, 0.0055, 0.005, 0.0043, 0.0031], back: [0.0079, 0.0069, 0.0064, 0.0069, 0.0073, 0.0066, 0.0046], facing: [0, -1, 0], square: 0.12, ends: 0.0032 }, ...((more as any).parts ?? [])] },
  { op: "clay.bake", target: name },
]
const closed = (m: PolyMesh, what: string) => { for (const [, f] of m.edges()) assert.equal(f.length, 2, `${what}: arista con ${f.length} caras`); assert.ok(m.volume() > 0, what) }
const touch = (k: ReturnType<typeof fresh>, id: string) => { const o = k.doc.state.objects.get(id)!, t = trianglesOf(evaluatedMesh(o), 180); return new Probe(t.positions, t.normals, worldMatrix(k.doc.state, o)) }

test("una uña nace del dedo: la raíz bajo la piel, la carne la abraza y el borde llega a la punta", () => {
  const k = fresh(); ok(k.do({ ops: [...finger("dedo"), { op: "object.duplicate", target: "dedo", name: "antes" }] } as any))
  const r = ok(k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: [0, -0.02, 0.042], along: [0, 0, 1], width: 0.0112, length: 0.012, name: "una" }] } as any)).results[0]
  closed(k.doc.state.objects.get("dedo")!.mesh!, "la carne"); closed(k.doc.state.objects.get("una")!.mesh!, "la lámina")
  const flesh = touch(k, "dedo"), before = touch(k, "antes"), plate = touch(k, "una"), box = k.ask({ what: "object", id: "una" }) as any
  /** Lo que sobresale la lámina de la carne en ese punto, mirando desde delante (negativo: está debajo). */
  const over = (x: number, z: number) => { const a = flesh.cast([x, -0.05, z], [0, 1, 0]), b = plate.cast([x, -0.05, z], [0, 1, 0]); return a && b ? a.t - b.t : NaN }
  // La punta del dedo está a 52,2 mm; el borde, a menos de un milímetro por debajo
  const top = 0.0522, edge = [...Array(400)].map((_, i) => 0.03 + i * 0.00006).filter((z) => plate.cast([0, -0.05, z], [0, 1, 0])).at(-1)!
  assert.ok(edge < top && edge > top - 0.0012, `el borde está a ${edge} y la punta a ${top}`)
  const root = edge - 0.012
  assert.ok(over(0, root + 0.0012) > 0.0002 && over(0, edge - 0.004) > 0.0002, `en medio, la lámina se ve: ${over(0, root + 0.0012)} y ${over(0, edge - 0.004)}`)
  assert.ok(over(0, root - 0.0008) < -0.0003, `la raíz sigue bajo la piel: ${over(0, root - 0.0008)}`)
  // A los lados la lámina queda tapada: se hunde bajo donde estaba la piel, y la carne de fuera sube por encima
  for (const s of [-1, 1]) {
    const seen = [...Array(80)].map((_, i) => s * (0.0035 + i * 0.00005)).filter((x) => over(x, edge - 0.006) > 0).at(-1)!
    assert.ok(Math.abs(Math.abs(seen) - 0.0056) < 0.0003, `se ve hasta ${seen} m del centro, y mide 11,2 mm`)
    const front = (p: Probe, x: number) => p.cast([x, -0.05, edge - 0.006], [0, 1, 0])!.t, sunk = front(plate, seen * 0.97) - front(before, seen * 0.97), raised = front(before, seen + s * 0.0011) - front(flesh, seen + s * 0.0011)
    assert.ok(sunk > 0.0004 && raised > 0.0001, `la lámina se hunde ${sunk} y la carne de al lado sube ${raised}`)
  }
  assert.equal(box.parent, "dedo"); assert.ok(r.fold > 0 && Math.abs(r.finger - 0.0155) < 0.001, JSON.stringify(r))
  // Más larga, el borde asoma lo que se pida
  k.history({ action: "undo" }); ok(k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: [0, -0.02, 0.042], along: [0, 0, 1], width: 0.0112, free: 0.004, name: "larga" }] } as any))
  const long = touch(k, "larga"), far = [...Array(400)].map((_, i) => 0.04 + i * 0.00006).filter((z) => long.cast([0, -0.05, z], [0, 1, 0])).at(-1)!
  assert.ok(Math.abs(far - edge - 0.004) < 0.0008, `asoma ${far - edge}`)
})

test("la uña no toca el dedo de al lado, y mide bien un dedo pegado a otro", () => {
  const k = fresh()
  // Dos dedos en la misma malla: uno a medio milímetro y otro que se funde con él por un lado
  ok(k.do({ ops: finger("mano", 0, { parts: [{ name: "vecino", shape: "capsule", from: [0.0165, 0, 0], to: [0.0165, 0, 0.06], radius: 0.0083 }, { name: "roza", shape: "capsule", from: [0.0098, -0.0025, 0.02], to: [0.0098, -0.0025, 0.06], radius: 0.0015 }, { name: "pegado", shape: "capsule", from: [-0.0145, 0.002, 0], to: [-0.0145, 0.002, 0.06], radius: 0.008 }] }) } as any))
  const before = k.doc.state.objects.get("mano")!.mesh!, r = ok(k.do({ ops: [{ op: "mesh.nail", on: "mano", at: [0, -0.02, 0.042], along: [0, 0, 1] }] } as any)).results[0], after = k.doc.state.objects.get("mano")!.mesh!
  assert.ok(Math.abs(r.width - 0.0104) < 0.001, `un dedo de 15,5 mm lleva una uña de 10, no de ${r.width}`)
  // Los vértices de antes conservan su número: los de los vecinos no se han movido
  let moved = 0, own = 0
  for (let v = 0; v < before.nv; v++) { const d = Math.hypot(...[0, 1, 2].map((a) => after.P[v * 3 + a] - before.P[v * 3 + a])); if (Math.abs(before.P[v * 3]) > 0.0085) moved = Math.max(moved, d); else own = Math.max(own, d) }
  // Ni se les han partido las caras: solo se afina la carne del dedo que la lleva
  const beside = (m: typeof before) => { let n = 0; for (let v = 0; v < m.nv; v++) if (m.P[v * 3] > 0.0084) n++; return n }
  assert.equal(beside(after), beside(before))
  assert.ok(moved < 1e-6 && own > 0.0003, `los vecinos se mueven ${moved} y el dedo ${own}`)
})

test("vale en un dedo girado, movido y agrandado, y los errores dicen qué pasa", () => {
  const k = fresh(); ok(k.do({ ops: [...finger("dedo"), { op: "object.transform", target: "dedo", set: { position: [1, 2, 3], rotation: [30, 40, 50] }, scale: 3 }] } as any))
  const w = worldMatrix(k.doc.state, k.doc.state.objects.get("dedo")!), o = k.doc.state.objects.get("dedo")!, inner = (p: Vec3) => m4.point(m4.mul(w, m4.identity()), p), low = o.mesh!.bbox(), base: Vec3 = [(low.min[0] + low.max[0]) / 2, low.min[1], low.min[2] + 0.042]
  const r = ok(k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: inner(base), along: v3.norm(m4.dir(w, [0, 0, 1])), width: 0.033 }] } as any)).results[0], una = k.doc.state.objects.get("una")!, uw = worldMatrix(k.doc.state, una)
  // La lámina mide lo pedido en el mundo y su eje X va hacia la punta
  const size = una.mesh!.bbox(), scale = Math.hypot(uw[0], uw[1], uw[2]), wide = (size.max[1] - size.min[1]) * scale
  assert.ok(wide > 0.033 && wide < 0.039 && Math.abs(r.width - 0.033) < 1e-9, `mide ${wide}`)
  assert.ok(v3.dot(v3.norm(m4.dir(uw, [1, 0, 0])), v3.norm(m4.dir(w, [0, 0, 1]))) > 0.97, "el eje X no va hacia la punta")
  const bad = (more: object) => (k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: inner(base), along: v3.norm(m4.dir(w, [0, 0, 1])), ...more }] } as any) as any).error
  assert.match(bad({ along: v3.norm(m4.dir(w, [0, -1, 0])) }).message, /hacia fuera de la piel/)
  assert.match(bad({ width: 0.2 }).message, /y el dedo/)
  ok(k.do({ ops: [finger("barro")[0]] } as any)); assert.match(bad({ on: "barro" }).hint, /clay\.bake/)
})

test("la receta de la guía de manos hace un dedo cerrado, con su uña, del color de la piel, también doblado", () => {
  let k = fresh()
  const guide = k.help({ topic: "hands" }) as any
  assert.equal((k.help("uñas") as any).recipe, guide.recipe); assert.equal((k.help({ topic: "manos" }) as any).recipe, guide.recipe)
  for (const doblez of [[14, 22, 12], [50, 80, 52]]) {
    k = fresh()
    const r = ok(k.do({ script: guide.recipe, args: { doblez, resolution: 170 } } as any)), id = k.doc.state.objects.has("dedo") ? "dedo" : ""
    assert.ok(id && !r.warnings?.length, JSON.stringify(r.warnings))
    closed(k.doc.state.objects.get("dedo")!.mesh!, `doblado ${doblez}`); closed(k.doc.state.objects.get("una-dedo")!.mesh!, "su uña")
    // Las capas con sitio caen en la piel: se nota el rojo y hay arrugas
    const t = k.ask({ what: "texture", object: "dedo", samples: 4000 }) as any, share = (name: string) => t.slots[0].layers.find((l: any) => l.name === name)
    assert.ok(share("rojo") && share("arrugas") && !(t.warnings ?? []).some((w: string) => /no se ve/.test(w)), JSON.stringify(t).slice(0, 600))
  }
})

/** ¿Se cruza la lámina consigo misma? Ninguna cara de arriba puede mirar hacia dentro (las del canto, casi de pie, sí valen). */
const flatOK = (m: PolyMesh, what: string) => { let bad = 0; for (let f = 0; f < m.nf; f++) { const r = m.regions[m.FR[f]]; if ((r === "top" && m.faceNormal(f)[2] < -0.02) || (r === "under" && m.faceNormal(f)[2] > 0.02)) bad++ } assert.equal(bad, 0, `${what}: ${bad} caras del revés`) }
/** Cuánto se ve de la lámina de lado a lado, mirando de frente al dedo: lo que queda por encima de la carne. */
const seen = (k: ReturnType<typeof fresh>, flesh: string, plate: string) => {
  const a = touch(k, flesh), b = touch(k, plate), o = k.doc.state.objects.get(plate)!, w = worldMatrix(k.doc.state, o), X = v3.norm(m4.dir(w, [1, 0, 0])), Y = v3.norm(m4.dir(w, [0, 1, 0])), Z = v3.cross(X, Y), O = m4.point(w, [0, 0, 0])
  let wide = 0
  for (let i = -200; i <= 200; i++) { const from = v3.add(v3.add(O, v3.scale(Y, i * 0.0001)), v3.scale(Z, 0.02)), f = a.cast(from, v3.neg(Z), 0.03), n = b.cast(from, v3.neg(Z), 0.03); if (n && (!f || n.t < f.t)) wide += 0.0001 }
  return wide
}
const nail = (k: ReturnType<typeof fresh>, more: object = {}) => k.do({ ops: [{ op: "mesh.nail", on: "dedo", at: [0, -0.02, 0.042], along: [0, 0, 1], width: 0.0104, name: "una", ...more }] } as any) as any

test("el borde de la uña sale de los lados en arco: sin esquina que asome", () => {
  const k = fresh(); ok(k.do({ ops: finger("dedo") } as any)); ok(nail(k, {}))
  const m = k.doc.state.objects.get("una")!.mesh!, top = new Map<string, number>(), next = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) if (m.regions[m.FR[f]] === "top") { const V = m.face(f); V.forEach((a, i) => top.set(`${a}_${V[(i + 1) % V.length]}`, 1)) }
  for (const e of top.keys()) { const [a, b] = e.split("_").map(Number); if (!top.has(`${b}_${a}`)) next.set(a, b) }
  // El contorno visto desde arriba, por la mitad de delante: cuánto tuerce en un tramo de medio milímetro
  const loop = [next.keys().next().value!]; for (let v = next.get(loop[0])!; v !== loop[0]; v = next.get(v)!) loop.push(v)
  const P = loop.map((v) => m.vert(v)), n = P.length, front = Math.max(...P.map((p) => p[0])), back = Math.min(...P.map((p) => p[0])); let worst = 0
  for (let i = 0; i < n; i++) {
    if (P[i][0] < (front + back) / 2) continue
    const walk = (dir: number) => { let j = i, far = 0; while (far < 0.0005) { const q = (j + dir + n) % n; far += Math.hypot(P[q][0] - P[j][0], P[q][1] - P[j][1]); j = q } return [P[j][0] - P[i][0], P[j][1] - P[i][1]] }, a = walk(-1), b = walk(1)
    worst = Math.max(worst, 180 - (Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]))))) * 180) / Math.PI)
  }
  assert.ok(n > 60 && worst < 24, `tuerce ${worst} grados de golpe, en un contorno de ${n} puntos`)
  // Y lo que se ve de ella no se ensancha donde la carne de los lados baja hacia la punta
  const flesh = touch(k, "dedo"), plate = touch(k, "una"), w = worldMatrix(k.doc.state, k.doc.state.objects.get("una")!), X = v3.norm(m4.dir(w, [1, 0, 0])), Y = v3.norm(m4.dir(w, [0, 1, 0])), Z = v3.cross(X, Y)
  const wide = (x: number) => { let sum = 0; for (let i = -300; i <= 300; i++) { const from = v3.add(v3.add(m4.point(w, [x, 0, 0]), v3.scale(Y, i * 0.00002)), v3.scale(Z, 0.02)), a = flesh.cast(from, v3.neg(Z), 0.04), b = plate.cast(from, v3.neg(Z), 0.04); if (b && (!a || b.t < a.t)) sum += 0.00002 } return sum }
  const mid = wide(0), ahead = [0.5, 0.56, 0.62].map((q) => wide(front * q))
  assert.ok(mid > 0.009 && ahead.every((x) => x < mid + 0.00012), `en medio se ven ${(mid * 1000).toFixed(2)} mm, y hacia la punta ${ahead.map((x) => (x * 1000).toFixed(2))}`)
})

test("uñas cortas, largas y garras: la lámina no se cruza ni se estrecha, y mide lo pedido", () => {
  for (const [what, more] of [["corta y ancha", { length: 0.0045 }], ["corta y redonda", { length: 0.005, round: 1 }], ["larga", { free: 0.008 }], ["garra", { length: 0.014, free: 0.02, round: 1 }]] as const) {
    const k = fresh(); ok(k.do({ ops: finger("dedo") } as any)); const r = ok(nail(k, more)), m = k.doc.state.objects.get("una")!.mesh!, box = m.bbox()
    assert.ok(!r.warnings?.length, JSON.stringify(r.warnings)); closed(m, what); closed(k.doc.state.objects.get("dedo")!.mesh!, what); flatOK(m, what)
    const long = ((more as any).length ?? 0.0104 * 1.25) + ((more as any).free ?? 0)
    // Lo que asoma sigue adelante, casi recto: no cae con la yema
    assert.ok(-box.min[2] < 0.0035 + ((more as any).free ?? 0) * 0.27, `${what}: baja ${-box.min[2]}`)
    assert.ok(Math.abs(box.max[0] - box.min[0] - long * 1.0) < long * 0.2 && Math.abs(seen(k, "dedo", "una") - 0.0104) < 0.0009, `${what}: ${box.max[0] - box.min[0]} de largo y ${seen(k, "dedo", "una")} a la vista`)
  }
})

test("la uña sale bien en un dedo plano, con otro dedo por encima, o reflejado; y si está estirado, dice cómo arreglarlo", () => {
  const near = (k: ReturnType<typeof fresh>, want: number, what: string) => { const got = seen(k, "dedo", "una"); assert.ok(Math.abs(got - want) < want * 0.12, `${what}: se ven ${got} m y se pidieron ${want}`); flatOK(k.doc.state.objects.get("una")!.mesh!, what); closed(k.doc.state.objects.get("dedo")!.mesh!, what) }
  // Plano: la cuarta parte de grueso que de ancho
  let k = fresh(); ok(k.do({ ops: [{ op: "clay.create", name: "dedo", resolution: 150, blend: 0, parts: [{ name: "f", shape: "limb", path: [[0, 0, 0], [0, 0, 0.025], [0, 0, 0.046]], radius: [0.008, 0.008, 0.0065], front: 0.002, back: 0.002, facing: [0, -1, 0], ends: 0.004 }] }, { op: "clay.bake", target: "dedo" }] } as any)); ok(nail(k)); near(k, 0.0104, "plano")
  // Con un pulgar cruzado 3 mm por encima, en la misma malla: la uña va en su dedo, y el de arriba no se entera
  k = fresh(); ok(k.do({ ops: finger("dedo", 0, { parts: [{ name: "pulgar", shape: "capsule", from: [-0.02, -0.0165, 0.044], to: [0.02, -0.0165, 0.044], radius: 0.009 }] }) } as any))
  const r = ok(nail(k, { at: [0, -0.0035, 0.044] })).results[0]; assert.ok(r.at[1] > -0.005 && r.moved > 0.0005, JSON.stringify(r))
  // Reflejado y girado; y colgado de un grupo reflejado
  k = fresh(); ok(k.do({ ops: [...finger("dedo"), { op: "object.empty", name: "grupo" }, { op: "object.parent", target: "dedo", parent: "grupo" }, { op: "object.transform", target: "grupo", set: { rotation: [30, 40, 50], scale: [-2, 2, 2] } }] } as any))
  const w = worldMatrix(k.doc.state, k.doc.state.objects.get("dedo")!)
  ok(nail(k, { at: m4.point(w, [0, -0.004, 0.042]), along: v3.norm(m4.dir(w, [0, 0, 1])), width: 0.0208 })); near(k, 0.0208, "reflejado")
  // Estirado: object.apply y ya vale
  k = fresh(); ok(k.do({ ops: [...finger("dedo"), { op: "object.transform", target: "dedo", set: { scale: [1.3, 1, 1] } }] } as any)); assert.match(nail(k).error.hint, /object\.apply/)
  ok(k.do({ ops: [{ op: "object.apply", target: "dedo" }] } as any)); const s = k.ask({ what: "object", id: "dedo" }) as any
  ok(nail(k, { at: [s.center?.[0] ?? 0, -0.02, 0.042] })); near(k, 0.0104, "estirado")
})

test("una segunda uña en el mismo sitio, un dedo con modificadores o unas medidas en milímetros: el error dice qué hacer", () => {
  const k = fresh(); ok(k.do({ ops: finger("dedo") } as any)); ok(nail(k))
  assert.match(nail(k, { width: 0.009, name: "otra" }).error.message, /ya tiene una uña, "una"/); assert.match(nail(k, { width: 0.009 }).error.hint, /undo/)
  k.history({ action: "undo" }); ok(nail(k, { width: 0.009 }))
  k.history({ action: "undo" })
  for (const width of [0.02, 2, 11]) { const e = nail(k, { width }).error; assert.ok(/y el dedo, 0\.01[56]/.test(e.message) && /metros/.test(e.hint), `${width}: ${JSON.stringify(e)}`) }
  assert.match(nail(k, { length: 12 }).error.hint, /`free`/)
  ok(k.do({ ops: [{ op: "modifier.add", target: "dedo", type: "deform", kind: "twist", amount: 30 }] } as any)); assert.match(nail(k).error.hint, /modifier\.apply/)
})
