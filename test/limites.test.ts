// Límites de giro: codos y rodillas que solo se doblan hacia su lado, un `reach` que da posturas posibles y pies clavados.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { v3, type Vec3 } from "../src/math/vec.ts"
import { type Pose, evalPose, qaxis, qbetween, qconj, qmul, qnorm, qrot, reach, sortBones } from "../src/rig/rig.ts"
import { bipedBones } from "../src/rig/templates.ts"
import { enforce, reachWithin, templateLimits } from "../src/rig/limits.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-limites-")))
const ok = (r: any) => (assert.ok(r.ok, JSON.stringify(r.error)), r)
const run = (k: Kulture, ...ops: object[]) => ok(k.do({ ops } as any))
const near = (a: ArrayLike<number>, b: ArrayLike<number>, eps: number, what = "") => Array.from(a).forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${what}: ${Array.from(a)} ≠ ${Array.from(b)}`))
/** Una persona de palos de 1,75 m con los brazos caídos o en cruz, y su esqueleto. */
function person(arms: "t" | "down" = "down", more: object = {}): Kulture {
  const k = fresh(), limb = (name: string, a: number[], b: number[]) => ({ op: "mesh.tube", name, path: [a, b], radius: 0.05 })
  const hand = arms === "t" ? [0.85, 0, 1.41] : [0.2, 0, 0.71], other = [-hand[0], hand[1], hand[2]]
  run(k, limb("tronco", [0, 0, 0.9], [0, 0, 1.7]), limb("pl", [0.1, 0, 0.05], [0.1, 0, 0.95]), limb("pr", [-0.1, 0, 0.05], [-0.1, 0, 0.95]), limb("bl", [arms === "t" ? 0.17 : 0.2, 0, 1.41], hand), limb("br", [arms === "t" ? -0.17 : -0.2, 0, 1.41], other),
    { op: "object.join", target: ["tronco", "pl", "pr", "bl", "br"], name: "cuerpo" }, { op: "rig.create", name: "esqueleto", template: "biped", fit: "cuerpo", arms, ...more })
  return k
}
const pose = (k: Kulture, bones: object, more: object = {}) => run(k, { op: "rig.pose", target: "esqueleto", bones, ...more })
const rig = (k: Kulture) => k.doc.state.objects.get("esqueleto")!.rig!
/** Dónde queda un hueso, en el mundo. */
const at = (k: Kulture, name: string) => {
  const o = k.doc.state.objects.get("esqueleto")!, e = evalPose(o.rig!.bones, o.rig!.pose), i = e.index.get(name)!
  return { head: v3.add(e.head[i], o.t), tail: v3.add(e.tail[i], o.t), q: e.q[i] }
}

test("al sentarse, las rodillas van al frente y las espinillas bajan; sin límites también, porque siguen doblándose hacia su lado", () => {
  const k = person(), sit = { cadera: { move: [0, 0.1, -0.45] }, "pierna.l": { reach: [0.12, -0.38, 0.09] }, "pierna.r": { reach: [-0.12, -0.38, 0.09] } }
  const r = pose(k, sit)
  assert.equal(r.warnings, undefined)
  for (const s of ["l", "r"]) {
    const knee = at(k, `pierna.${s}`)
    near(knee.tail, [s === "l" ? 0.12 : -0.12, -0.38, 0.09], 1e-4, "el tobillo llega")
    assert.ok(knee.head[2] > 0.42 && knee.head[1] < -0.25, `rodilla ${s} en ${knee.head}`)
    assert.ok(Math.abs(knee.head[0]) < 0.25, `rodilla ${s} abierta: ${knee.head}`)
  }
  pose(k, sit, { reset: true, limits: false })
  assert.ok(at(k, "pierna.l").head[2] > 0.42 && at(k, "pierna.l").head[1] < -0.25, `sin límites, rodilla en ${at(k, "pierna.l").head}`)
})

test("la mano llega con el brazo entero y el codo queda abajo y afuera, también con el tronco girado", () => {
  for (const arms of ["t", "down"] as const) {
    const k = person(arms), wrist = rig(k).pose["mano.l"]
    for (const goal of [[0.17, -0.06, 1], [0.05, -0.16, 1.58], [0.1, -0.5, 1.15]]) {
      const r = pose(k, { "mano.l": { reach: goal } }, { reset: true }), e = at(k, "antebrazo.l").head, S = at(k, "brazo.l").head
      assert.equal(r.warnings, undefined, JSON.stringify(r.warnings))
      near(at(k, "mano.l").tail, goal, 2e-4, `la mano (${arms})`)
      // El codo se dobla en su plano porque el húmero ha girado sobre sí mismo, y el antebrazo no se ha retorcido por el camino
      const arm = at(k, "brazo.l"), fore = at(k, "antebrazo.l"), u = v3.norm(v3.sub(arm.tail, arm.head)), flat = (v: Vec3) => v3.norm(v3.sub(v, v3.scale(u, v3.dot(v, u))))
      const rest = evalPose(rig(k).bones, {}), front = qrot(qmul(arm.q, qconj(rest.q[rest.index.get("brazo.l")!])), [0, -1, 0])
      assert.ok(v3.dot(flat(front), flat(v3.sub(fore.tail, fore.head))) > 0.9999, `${arms}, a ${goal}: fuera de su plano`)
      assert.ok(Math.abs(rig(k).pose["antebrazo.l"].q![1]) < 1e-6)
      assert.ok(e[2] < S[2] - 0.02 && e[0] > 0.1, `${arms}, a ${goal}: codo en ${e}`)
      assert.deepEqual(rig(k).pose["mano.l"], wrist)
    }
  }
  // Mirando a +X, el mismo gesto es el mismo, girado
  const k = person(), goal: Vec3 = [0.17, -0.06, 1]
  pose(k, { "mano.l": { reach: goal } })
  const e = at(k, "antebrazo.l").head, turned = (p: Vec3): Vec3 => [-p[1], p[0], p[2]], hip = at(k, "cadera").head
  pose(k, { cadera: { rotate: [0, 0, 90] }, "mano.l": { reach: v3.add(hip, turned(v3.sub(goal, hip))) } }, { reset: true })
  near(at(k, "antebrazo.l").head, v3.add(hip, turned(v3.sub(e, hip))), 2e-3, "el codo gira con el cuerpo")
})

test("al hombro contrario, el codo pasa por delante del pecho y ni el brazo ni el antebrazo lo cruzan", () => {
  for (const arms of ["t", "down"] as const) {
    const k = person(arms)
    const goals: Vec3[] = [[-0.17, -0.1, 1.42], [-0.13, -0.14, 1.35], [-0.14, -0.1, 1.5], [-0.22, -0.1, 1.5], [-0.18, -0.1, 1.3]]
    for (const goal of goals) for (const bone of ["mano.l", "antebrazo.l"]) {
      const r = pose(k, { [bone]: { reach: goal } }, { reset: true })
      const top = at(k, "brazo.l").head, elbow = at(k, "antebrazo.l").head, say = `${arms}, ${bone} a ${goal}: codo en ${elbow}`
      near(at(k, bone).tail, goal, 1e-3, say)
      assert.equal(r.warnings, undefined, JSON.stringify(r.warnings))
      assert.ok(elbow[1] < -0.05, say)
      for (const [a, b] of [[top, elbow], [elbow, goal]]) for (const t of [0.25, 0.5, 0.75]) assert.ok(Math.hypot(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) > 0.07, `cruza el pecho: ${say}`)
    }
  }
})

test("por todo el pecho y el hombro contrario, si no se avisa de que cruza, el brazo no pasa por el eje del cuerpo", () => {
  const P: number[] = []
  for (const s of [1, -1]) for (let k = 0; k <= 20; k++) P.push(s * 0.2, 0, 1.41 - k * 0.035, s * 0.1, 0, k * 0.04)
  const bones = sortBones(bipedBones(P, { min: [-0.85, -0.15, 0], max: [0.85, 0.15, 1.75] }, "down").bones), L = templateLimits("biped", bones)
  let free = 0
  for (let x = -0.3; x < -0.05; x += 0.04) for (let y = -0.2; y < -0.04; y += 0.05) for (let z = 1.2; z < 1.55; z += 0.1) {
    const r = reachWithin(bones, L, {}, "antebrazo.l", [x, y, z], 2), e = evalPose(bones, r.pose), a = e.head[e.index.get("brazo.l")!], b = e.tail[e.index.get("brazo.l")!]
    if (r.distance > 0.001 || r.crosses) continue
    free++
    for (const t of [0.25, 0.5, 0.75]) assert.ok(Math.hypot(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) > 0.075, `a ${[x, y, z]}: codo en ${b}`)
  }
  assert.ok(free > 60, `${free}`)
})

test("detrás de la nuca, el brazo rodea el cuello en vez de atravesarlo", () => {
  for (const arms of ["t", "down"] as const) {
    const k = person(arms), goal = [0.03, 0.13, 1.6]
    pose(k, { "mano.l": { reach: goal } })
    near(at(k, "mano.l").tail, goal, 1.5e-3)
    const e = at(k, "antebrazo.l").head
    assert.ok(Math.hypot(e[0], e[1]) > 0.2, `${arms}: codo en ${e}`)
  }
})

test("lo que se pasa se queda en el tope y se dice cuánto; limits: false lo deja pasar", () => {
  const k = person("t"), fold = (deg: number) => pose(k, { "antebrazo.l": { rotate: [0, 0, deg] } }, { reset: true })
  const bend = () => { const a = at(k, "brazo.l"), b = at(k, "antebrazo.l"), u = v3.norm(v3.sub(a.tail, a.head)), v = v3.norm(v3.sub(b.tail, b.head)); return (Math.acos(v3.dot(u, v)) * 180) / Math.PI }
  assert.equal(fold(-90).warnings, undefined)
  assert.ok(bend() > 85)
  // Hacia atrás no: el codo se queda casi estirado
  const back = fold(60)
  assert.match(back.warnings[0], /«antebrazo\.l».*no se dobla/)
  assert.match(back.warnings[0], /limits: false/)
  assert.ok(bend() < 25, `se dobla ${bend()}`)
  assert.match(fold(-175).warnings[0], /se ha quedado en 152°/)
  assert.ok(Math.abs(bend() - 152) < 1)
  assert.equal(pose(k, { "antebrazo.l": { rotate: [0, 0, 60] } }, { reset: true, limits: false }).warnings, undefined)
  assert.ok(bend() > 50)
  // Un cuello que mira a la espalda, una pierna hacia atrás por encima de la cabeza
  assert.match(pose(k, { cabeza: { rotate: [0, 0, 170] } }, { reset: true }).warnings[0], /«cabeza» no gira tanto.*120°/)
  assert.match(pose(k, { "muslo.l": { aim: [0, 1, 0.5] } }, { reset: true }).warnings[0], /«muslo\.l» no llega tan lejos/)
  assert.match(pose(k, { "antebrazo.l": { reach: [0.2, -0.42, 1.38], pole: [-2, -0.2, 1.38] } }, { reset: true }).warnings[0], /pole.*se ha apartado/)
})

test("pin deja los pies donde estaban y como estaban mientras el cuerpo baja, y las rodillas se doblan solas al frente", () => {
  const k = person(), feet = ["pie.l", "pie.r"], before = feet.map((f) => at(k, f)), hip = at(k, "cadera").head
  const r = pose(k, { cadera: { move: [0.05, 0.05, -0.3] }, columna: { rotate: [15, 0, 0] } }, { pin: feet })
  assert.equal(r.warnings, undefined)
  near(at(k, "cadera").head, v3.add(hip, [0.05, 0.05, -0.3]), 1e-9)
  feet.forEach((f, i) => {
    near(at(k, f).head, before[i].head, 1e-4, f)
    near(at(k, f).tail, before[i].tail, 1e-4, `${f}, la punta`)
    assert.ok(at(k, f.replace("pie", "pierna")).head[1] < -0.15)
  })
  assert.ok(r.results[0].bones.find((b: any) => b.name === "pie.l").reach.reached)
  // Lo que no puede ser se dice: subir la cadera con los pies clavados
  assert.match(pose(k, { cadera: { move: [0, 0, 0.6] } }, { pin: feet }).warnings.join(" "), /«pie\.l» no puede quedarse en .*La cadena \(pierna\.l, muslo\.l\) mide/)
  assert.match(pose(k, { "mano.l": { reach: [2, 0, 1.4] } }, { reset: true }).warnings.join(" "), /«mano\.l» no llega.*La cadena \(mano\.l, antebrazo\.l, brazo\.l\) mide/)
  // Al alcance por largo, pero no por postura
  assert.match(pose(k, { "pierna.l": { reach: [0.1, 0.55, 1.2] } }, { reset: true }).warnings.join(" "), /Por largo llegaría/)
  assert.match(pose(k, { "mano.l": { reach: [-0.15, -0.12, 1.4], pole: [0, -0.05, 0.4] } }, { reset: true }).warnings.join(" "), /atraviesa el cuerpo con ese `pole`/)
  const bad = k.do({ ops: [{ op: "rig.pose", target: "esqueleto", bones: {}, pin: ["cadera"] }] } as any) as any
  assert.match(bad.error.message, /no se puede clavar/)
})

test("enforce siempre acaba dentro de los límites, y lo que ya está dentro no lo toca", () => {
  const k = person("t"), { bones, limits } = rig(k), all = Object.keys(limits!)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  let hit = 0
  for (let n = 0; n < 300; n++) {
    const p: Record<string, any> = {}
    for (const b of all) p[b] = { q: qnorm(qmul(qaxis(v3.norm([rnd(), rnd(), rnd()]), rnd() * 100), [0, 0, 0, 1])) }
    const a = enforce(bones, limits, p as Pose, all), b = enforce(bones, limits, a.pose, all)
    hit += a.over.length ? 1 : 0
    assert.deepEqual(b.over, [], `pose ${n}: ${JSON.stringify(b.over)}`)
  }
  assert.ok(hit > 250)
  assert.deepEqual(enforce(bones, limits, {}, all), { pose: {}, over: [] })
  // Un esqueleto sin límites da lo de siempre
  const goal: Vec3 = [0.3, -0.3, 1.2]
  assert.deepEqual(reachWithin(bones, undefined, {}, "antebrazo.l", goal, 2).pose, reach(bones, {}, "antebrazo.l", goal, 2).pose)
})

test("el giro más corto es exacto también en ángulos de una milésima: con un umbral, el brazo se quedaba a medio milímetro", () => {
  for (const a of [0, 1e-6, 1e-4, 1e-3, 0.5]) near(qrot(qbetween([0, 0, 2], [Math.sin(a), 0, Math.cos(a)]), [0, 0, 1]), [Math.sin(a), 0, Math.cos(a)], 1e-12, `${a} rad`)
})

test("rig.limits: bisagras propias, los de la plantilla en un esqueleto viejo, y siguen al hueso al renombrar, reflejar y guardar", () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "esqueleto", bones: [{ name: "caja", head: [0, 0, 0], tail: [0, -0.5, 0] }, { name: "tapa.l", parent: "caja", head: [0, -0.5, 0], tail: [0, -1, 0] }] })
  assert.equal(rig(k).limits, undefined)
  const old = k.do({ ops: [{ op: "rig.limits", target: "esqueleto", template: "biped" }] } as any) as any
  assert.match(old.warnings[0], /Ningún hueso/)
  run(k, { op: "rig.limits", target: "esqueleto", bones: { "tapa.l": { hinge: [0, 0, 1], range: [0, 110] } } })
  assert.match(pose(k, { "tapa.l": { rotate: [-150, 0, 0] } }).warnings[0], /se ha quedado en 110°/)
  assert.ok(at(k, "tapa.l").tail[2] > 0.4)
  assert.match(pose(k, { "tapa.l": { rotate: [40, 0, 0] } }, { reset: true }).warnings[0], /no se dobla/)
  run(k, { op: "rig.edit", target: "esqueleto", set: [{ bone: "tapa.l", name: "puerta.l" }], symmetrize: "l" }, { op: "rig.limits", target: "esqueleto", bones: { "puerta.l": { hinge: [1, 0, 0], twist: [-10, 40] } } }, { op: "rig.edit", target: "esqueleto", symmetrize: "l" })
  assert.deepEqual(Object.keys(rig(k).limits!).sort(), ["puerta.l", "puerta.r"])
  near(rig(k).limits!["puerta.r"].hinge!, [-1, 0, 0], 1e-9)
  assert.deepEqual(rig(k).limits!["puerta.r"].twist, [-40, 10])
  k.io({ action: "save", file: "cofre" })
  k.io({ action: "open", file: "cofre.kulture.json" })
  near(rig(k).limits!["puerta.l"].hinge!, [1, 0, 0], 1e-9)
  assert.deepEqual((k.ask({ what: "rig", bones: ["puerta.l"] } as any) as any).bones[0].limit, { hinge: [1, 0, 0], twist: [-10, 40] })
  run(k, { op: "rig.limits", target: "esqueleto", bones: { "puerta.r": null } })
  assert.deepEqual(Object.keys(rig(k).limits!), ["puerta.l"])
  run(k, { op: "rig.limits", target: "esqueleto", clear: true })
  assert.equal(rig(k).limits, undefined)
  assert.equal((k.ask({ what: "rig" } as any) as any).bones[1].limit, undefined)
  const p = person("down", { limits: false })
  assert.equal(rig(p).limits, undefined)
  assert.equal(run(p, { op: "rig.limits", target: "esqueleto", template: "biped" }).results[0].limited.length, 19 - 1)
})
