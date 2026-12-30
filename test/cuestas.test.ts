// Subir y bajar andando: escaleras, cuestas y bordillos. Se mide en los vértices de los zapatos y en el mundo, contra lo que hay debajo de verdad.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, isShown, shownTriangles, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { Probe } from "../src/query/probe.ts"
import { type Sweep, archAt, archOver, bodyLine, edgesOf, flightsOf, heightAt, isRelief, landingOn, lineOf, slopesOf } from "../src/rig/relief.ts"
import { evalPose } from "../src/rig/rig.ts"
import { type Pace, pacedOver } from "../src/rig/stride.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)

// Un muñeco de palo con zapatos de caja, de 1.75 m
const side = (s: number, x: string) => [
  { name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0, 0.1] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0, 0.1], tail: [0.1 * s, -0.16, 0.03] },
  { name: `brazo.${x}`, parent: "tronco", head: [0.2 * s, 0, 1.45], tail: [0.24 * s, 0.01, 1.17] }, { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.24 * s, 0.01, 1.17], tail: [0.26 * s, -0.02, 0.92] }, { name: `mano.${x}`, parent: `antebrazo.${x}`, head: [0.26 * s, -0.02, 0.92], tail: [0.27 * s, -0.03, 0.8] },
]
const BONES = [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.5] }, { name: "cabeza", parent: "tronco", head: [0, 0, 1.52], tail: [0, 0, 1.75] }, ...side(1, "l"), ...side(-1, "r")]
const FLOOR = { op: "mesh.box", name: "suelo", size: [12, 14, 0.2], at: [0, 0, -0.1] }
/** Alguien de pie en un sitio, mirando hacia +Y si `turn` es 180. */
const doll = (at: Vec3, turn: number, ...scene: object[]): Kulture => {
  const k = fresh()
  run(k, FLOOR, ...scene, { op: "rig.create", name: "ana", bones: BONES }, ...[[0.1, "l"], [-0.1, "r"]].flatMap(([x, s]) => [
    { op: "mesh.box", name: `zapato ${s}`, size: [0.09, 0.28, 0.08], at: [Number(x), -0.06, 0.04] }, { op: "rig.bind", target: `zapato-${s}`, rig: "ana", mode: "rigid", bone: `pie.${s}` },
  ]), { op: "object.transform", target: "ana", move: at, rotate: [0, 0, turn] })
  return k
}
/** Una escalera de `n` peldaños hacia +Y desde y = 0, y lo de arriba. */
const STAIRS = (n = 9, rise = 0.17, run = 0.28): object[] => [
  { op: "mesh.shape", name: "escalera", outline: { points: [[0, 0], ...Array.from({ length: n }, (_, i) => [[i * run, (i + 1) * rise], [(i + 1) * run, (i + 1) * rise]]).flat(), [n * run, 0]] }, depth: 1.2, rotate: [90, 0, 90] },
  { op: "mesh.box", name: "piso", size: [3, 3, 0.2], at: [0, n * run + 1.5 - 0.001, n * rise - 0.1] },
]
const RAMP = (rise: number, long = 4): object[] => [{ op: "mesh.shape", name: "rampa", outline: { points: [[0, 0], [long, 0], [long, rise], [0, 0.0001]] }, depth: 2, rotate: [90, 0, 90] }, { op: "mesh.box", name: "alto", size: [2, 2, rise], at: [0, long + 1, rise / 2] }]

/** Cómo pisa: lo más que se mete un zapato en algo, lo que resbala mientras pisa, lo que se separan del suelo los dos pies a la vez, el mayor tirón de la cadera y dónde se posa cada pisada. */
function steps(k: Kulture, until: number, from = 0): { deep: number; slip: number; float: number; jerk: number; treads: { t: number; foot: string; at: Vec3; up: Vec3 }[] } {
  const S = k.doc.state, P: number[] = [], DT = 1 / 60, out = { deep: 0, slip: 0, float: 0, jerk: 0, treads: [] as { t: number; foot: string; at: Vec3; up: Vec3 }[] }
  for (const o of S.objects.values()) if (o.kind === "mesh" && !o.skin && isShown(S, o)) { const { positions: T } = shownTriangles(o), W = worldMatrix(S, o); for (let i = 0; i < T.length; i += 3) P.push(...m4.point(W, [T[i], T[i + 1], T[i + 2]])) }
  const probe = new Probe(P, new Float32Array(P.length)), top = (p: Vec3): number => probe.cast([p[0], p[1], p[2] + 0.35], [0, 0, -1], 4)?.point[2] ?? -Infinity
  // Un punto metido en algo se saca hacia arriba o, junto a un borde, hacia un lado
  const free = (p: Vec3, deep: number): number => { for (const r of [0.005, 0.01, 0.02, 0.03, 0.05]) { if (r >= deep) return deep; for (let a = 0; a < 16; a++) if (top([p[0] + r * Math.cos((a * Math.PI) / 8), p[1] + r * Math.sin((a * Math.PI) / 8), p[2]]) <= p[2] + 0.002) return r } return deep }
  const was: Record<string, { p: Vec3[]; still: number }> = {}, hip: number[] = []
  for (let t = from; t <= until; t += DT) {
    const s = stateAtTime(S, t), rig = s.objects.get("ana")! as any, e = evalPose(rig.rig.bones, rig.rig.pose)
    hip.push(m4.point(worldMatrix(s, rig), e.head[e.index.get("cadera")!])[2])
    let low = Infinity
    for (const x of ["l", "r"]) {
      const o = s.objects.get(`zapato-${x}`)!, m = evaluatedMesh(o), M = worldMatrix(s, o), p = Array.from({ length: m.nv }, (_, v) => m4.point(M, m.vert(v))), gap = p.map((q) => q[2] - top(q)), before = was[x], least = Math.min(...gap)
      out.deep = Math.max(out.deep, ...p.map((q, i) => (gap[i] < -0.004 ? free(q, -gap[i]) : 0)))
      low = Math.min(low, least)
      const moved = before ? Math.max(...p.map((q, i) => v3.dist(q, before.p[i]))) : 0, still = moved < 2e-3 ? (before?.still ?? 0) + 1 : 0
      // Lo que toca el suelo y no se levanta, no se corre
      if (before && least < 0.0008) { const j = gap.indexOf(least); if (before.p[j][2] - top(before.p[j]) < 0.0008) out.slip = Math.max(out.slip, Math.hypot(p[j][0] - before.p[j][0], p[j][1] - before.p[j][1])) }
      // Lleva quieto un momento: se ha posado
      if (still === 4) {
        // La suela: las esquinas que en reposo están abajo
        const rest = evaluatedMesh(S.objects.get(o.id)!), under = p.filter((_, v) => rest.vert(v)[2] < 0.02), mid = v3.scale(under.reduce((a, b) => v3.add(a, b), [0, 0, 0] as Vec3), 1 / under.length), n = v3.norm(v3.cross(v3.sub(under[1], under[0]), v3.sub(under[2], under[0])))
        out.treads.push({ t, foot: x, at: mid, up: n[2] < 0 ? v3.scale(n, -1) : n })
      }
      was[x] = { p, still }
    }
    out.float = Math.max(out.float, low)
  }
  for (let i = 1; i + 1 < hip.length; i++) out.jerk = Math.max(out.jerk, Math.abs(hip[i + 1] - 2 * hip[i] + hip[i - 1]) / DT / DT)
  return out
}
const where = (s: State, id = "ana"): Vec3 => s.objects.get(id)!.t

// ------------------------------------------------------------------ cuentas

const stair = (s: number): number => (s < 1 ? 0 : s < 3.24 ? 0.17 * Math.min(8, 1 + Math.floor((s - 1) / 0.28)) : 1.36)

test("un perfil encuentra sus cantos y sus tramos, y en una cuesta no ve ninguno", () => {
  const line = lineOf(stair, -0.5, 5, 0.035), edges = edgesOf(line), [f, ...more] = flightsOf(line, 0.9)
  assert.equal(edges.length, 8)
  edges.forEach((e, i) => { near(e.s, 1 + 0.28 * i, 1e-4, `canto ${i}`); near(e.up, 0.17, 1e-9) })
  assert.ok(line.length < 60, `${line.length / 2} puntos para ocho peldaños`)
  assert.equal(more.length, 0)
  assert.deepEqual([f.count, f.per], [8, 1])
  near(f.run, 0.28, 1e-4)
  near(f.rise, 0.17, 1e-6)
  assert.equal(flightsOf(line, 0.9, true)[0].per, 2, "corriendo, de dos en dos")
  assert.equal(flightsOf(line, 0.2).length, 0, "para un ratón no son una escalera: son paredes")
  assert.deepEqual(edgesOf(lineOf((s) => 0.4 * s, 0, 4, 0.035)), [])
  // Un bordillo suelto no es una escalera, y subir y bajar uno tampoco
  assert.equal(flightsOf(lineOf((s) => (s > 1 && s < 1.4 ? 0.15 : 0), 0, 3, 0.035), 0.9).length, 0)
  const [up, down, ...none] = slopesOf(lineOf((s) => (s < 1 ? 0 : s < 4 ? 0.3 * (s - 1) : s < 6 ? 0.9 : s < 8 ? 0.9 - 0.2 * (s - 6) : 0.5), 0, 10, 0.035), [], 10, 1.75)
  assert.equal(none.length, 0)
  near(up.rise, 0.3, 1e-3), near(down.rise, -0.2, 1e-3), near(up.from, 1, 0.4), near(up.to, 4, 0.4)
})

test("el cuerpo sube por la recta que pasa por el medio de los peldaños, algo agachado, y sale y llega de pie", () => {
  const line = lineOf(stair, -0.6, 5.6, 0.035), flights = flightsOf(line, 0.9), body = bodyLine(line, line, flights, 5, 1.75)
  near(heightAt(body, 0), 0, 1e-3, "al salir")
  near(heightAt(body, 5), 1.36, 1e-3, "al llegar")
  const low = [2, 3, 4, 5].map((i) => 0.17 * (i + 1) - heightAt(body, 1 + 0.28 * (i + 0.5)))
  for (const x of low) assert.ok(x > 0.02 && x < 0.1, `agachado ${x} m`)
  assert.ok(Math.max(...low) - Math.min(...low) < 2e-3, "sin ondas")
  for (let s = 1.6; s < 2.7; s += 0.05) near(heightAt(body, s + 0.05) - heightAt(body, s), (0.05 * 0.17) / 0.28, 1.5e-3, `a ${s} m`)
})

test("la suela no pisa el canto: entera en su peldaño si cabe y, si no, asoma por donde baja", () => {
  const line = lineOf(stair, -0.6, 5.6, 0.035), land = (s: number, heel: number, toe: number) => { const L = landingOn(line, line, -0.16, s, heel, toe); return [s + L.shift + heel, s + L.shift + toe, L.z, L.ahead] }
  // Un pie pequeño, a caballo del canto de 1.28: entero en el peldaño en el que cae su mitad
  const [a, b, z, slope] = land(1.27, -0.05, 0.1)
  assert.ok(a > 1.28 && b < 1.56, `${a} a ${b}`)
  near(z, 0.34, 1e-9), near(slope, 0, 1e-9)
  // Uno que no cabe, subiendo: la puntera antes del canto que sube y el talón asomando
  const up = land(1.4, -0.1, 0.2)
  assert.ok(up[1] < 1.56 && up[1] > 1.48 && up[0] < 1.28, `${up}`)
  // Bajando (el perfil al revés), la puntera asoma y el talón queda separado del canto de detrás
  const down = lineOf((s) => stair(5 - s), -0.5, 5.5, 0.035), L = landingOn(down, down, -0.16, 2.6, -0.1, 0.2), edges = edgesOf(down).map((e) => e.s), heel = 2.6 + L.shift - 0.1, back = Math.max(...edges.filter((e) => e <= heel + 1e-9))
  assert.ok(heel - back > 0.01 && heel - back < 0.05, `el talón, a ${heel - back} m del canto`)
  // En una cuesta se inclina como ella, también de lado
  const left = lineOf((s) => 0.3 * s + 0.02, 0, 4, 0.035), right = lineOf((s) => 0.3 * s - 0.02, 0, 4, 0.035), t = landingOn(left, right, -0.16, 2, -0.08, 0.2)
  near(t.ahead, 0.3, 1e-3), near(t.across, 0.25, 1e-3), near(t.z, 0.62, 2e-3), near(t.shift, 0, 1e-12)
})

test("de un peldaño al otro el pie sube antes de avanzar, libra el canto y no se levanta de más", () => {
  const line = lineOf(stair, -0.6, 5.6, 0.035), stride = { toe: [1.24, 1.8] as const, ankle: [1.04, 1.6] as const, z: [0.17, 0.51] as const, ground: line }, smooth = (x: number) => x * x * (3 - 2 * x)
  const sweep = Array.from({ length: 23 }, (_, k): Sweep => { const u = (k + 1) / 24; return { u, toe: 1.24 + 0.56 * smooth(u), ankle: -0.2, points: [0, -0.14, -0.28].map((s) => ({ s, z: 0.06 * Math.sin(Math.PI * u), line })) } })
  const arch = archOver(sweep, stride, 0.035, 0.45)
  let worst = Infinity, high = 0
  for (const x of sweep) {
    const at = archAt(arch, stride, x)
    if (x.u > 0.1 && x.u < 0.9) worst = Math.min(worst, ...x.points.map((p) => at.z + p.z - heightAt(line, at.s + p.s)))
    high = Math.max(high, at.z)
  }
  assert.ok(worst > 0, `pasa a ${worst} m`)
  assert.ok(high < 0.51 + 0.12, `se levanta hasta ${high}, y va a 0.51`)
  // Por llano y en cuesta, lo de la animación
  const slope = lineOf((s) => 0.2 * s, 0, 6, 0.035), plain = archOver(sweep.map((x) => ({ ...x, points: x.points.map((p) => ({ ...p, z: p.z + 0.2 * (p.s + 0.2), line: slope })) })), { ...stride, z: [0.208, 0.32], ground: slope }, 0.035, 0.45)
  assert.deepEqual([plain.go, plain.rise], [0, 0])
  assert.ok(plain.up < 0.03, `${plain.up}`)
})

test("los pasos cuadran con los peldaños: cada pisada, en mitad de uno, y se llega justo al final", () => {
  const flat: Pace = { speed: 1.33, lap: 1.14, beat: 0, at: 0, ahead: 0 }
  for (const [from, length] of [[2.1, 8], [3.37, 9], [0.3, 6], [1.2, 7]]) for (const per of [1, 2]) {
    const run = 0.28, n = 10, to = from + (n - 1) * run, lap = 1.2, pace: Pace = { speed: (2 * per * run) / lap, lap, beat: 0.1, at: 0, ahead: 0.05 }, plan = pacedOver(flat, [{ from, to, run, pace, mark: 0.35, off: 0.04 }], length)
    // Lo andado en cada instante, sumando las velocidades
    const sum = (x: number): number => (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x * (1 - x / 2)), far = (t: number): number => { let s = 0; for (let i = 1; i < plan.speeds.length; i++) { const [a, v] = plan.speeds[i - 1], [b, w] = plan.speeds[i], long = b - a, x = Math.min(1, (t - a) / long); if (x > 0) s += long * (v * x + (w - v) * sum(x)) } return s }
    near(far(plan.time), length, 1e-6, "llega")
    // Por qué momento de su vuelta va la de subir: desde que ha entrado del todo, a su ritmo
    const i = plan.which.indexOf(1), start = plan.plays[i].start + plan.plays[i].fade, laps = (t: number): number => { const { from: a } = plan, w0 = plan.which[0] ? pace : flat; return i === 0 ? a + t / w0.lap : a + plan.plays[1].start / flat.lap + (plan.plays[1].fade / 2) * (1 / flat.lap + 1 / lap) + pace.ahead + (t - start) / lap }
    const feet: number[] = [], end = plan.plays[i + 1]?.start ?? plan.time - plan.leave
    for (let t = start; t < end; t += 1e-3) for (const half of [0, 0.5]) { const a = laps(t) - pace.beat * 0 - 0.35 - half, b = laps(t + 1e-3) - 0.35 - half; if (Math.floor(a) !== Math.floor(b)) feet.push(far(t) + 0.04) }
    const on = feet.filter((s) => s > from && s < to)
    assert.ok(on.length >= (n - 2) / per - 1, `${on.length} pisadas en ${n - 1} peldaños`)
    for (const s of on) { const x = ((s - from) / run) % 1; near(x, 0.5, 0.03, `desde ${from}, de ${per} en ${per}: pisada a ${s.toFixed(3)}`) }
  }
})

// ------------------------------------------------------------------ andando

/** Lo que aceleraba la cadera andando por llano con el paso de antes, en m/s²: con qué comparar. Es un número fijo para que un paso más suave no parezca una escalera peor. */
let calm = 0
const plain = (): number => { if (!calm) { const k = doll([0, -2, 0], 180), r = run(k, { op: "anim.walk", target: "ana", to: [0, 4, 0] }); assert.equal(r.results[0].climbs, undefined, "por llano no hay nada que contar"); assert.equal((k.doc.state.objects.get("ana") as any).motion.moves.some((m: any) => m.relief), false); calm = 10.4; const now = steps(k, r.results[0].end).jerk; assert.ok(now < 7, `por llano, ${now}`) } return calm }

test("sube una escalera: cada pie en su peldaño, sin tropezar, sin resbalar y tan suave como por llano", () => {
  const k = doll([0, -2, 0], 180, ...STAIRS()), r = run(k, { op: "anim.walk", target: "ana", to: [0, 3.6, 1.53] }), w = r.results[0], s = steps(k, w.end + 0.3)
  assert.deepEqual([w.climbs.stairs.length, w.climbs.stairs[0].treads, w.climbs.up], [1, 9, 1.53])
  near(w.climbs.stairs[0].rise, 0.17, 1e-3), near(w.climbs.stairs[0].run, 0.28, 1e-3)
  near(where(stateAtTime(k.doc.state, w.end))[2] - where(k.doc.state)[2], 1.53, 0.01, "arriba")
  assert.ok(s.deep < 0.012, `se mete ${s.deep} m`)
  assert.ok(s.slip < 4e-3, `resbala ${s.slip} m`)
  assert.ok(s.float < 0.02, `los dos pies a ${s.float} m del suelo`)
  assert.ok(s.jerk < 0.8 * plain(), `la cadera: ${s.jerk}, y por llano ${plain()}`)
  // Un pie en cada peldaño, uno detrás de otro
  const on = s.treads.filter((x) => x.at[1] > 0 && x.at[1] < 2.5), level = on.map((x) => Math.round(x.at[2] / 0.17))
  assert.deepEqual([...new Set(level)], [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => level.includes(n)))
  assert.ok(new Set(level).size >= 8, `pisa ${[...new Set(level)]}`)
  for (const x of on) { near(x.at[2], 0.17 * Math.round(x.at[2] / 0.17), 2e-3, `a los ${x.t} s`); assert.ok(x.up[2] > 0.9999, "plano") }
})

test("la baja igual de bien, y con dos tramos y un descansillo también", () => {
  const k = doll([0, 3.6, 1.53], 0, ...STAIRS()), w = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }).results[0], s = steps(k, w.end + 0.3)
  assert.equal(w.climbs.up, -1.53)
  assert.ok(s.deep < 0.015 && s.slip < 4e-3 && s.jerk < 4 * plain(), JSON.stringify({ ...s, treads: s.treads.length }))
  assert.ok(new Set(s.treads.filter((x) => x.at[1] > 0 && x.at[1] < 2.5).map((x) => Math.round(x.at[2] / 0.17))).size >= 7)
  const two = doll([0, -2, 0], 180, ...STAIRS(5), { op: "mesh.box", name: "rellano", size: [1.2, 1.3, 0.85], at: [0, 2.05, 0.425] }, ...Array.from({ length: 4 }, (_, i) => ({ op: "mesh.box", name: `b ${i}`, size: [1.2, 0.28, 0.85 + 0.17 * (i + 1)], at: [0, 2.7 + 0.14 + 0.28 * i, (0.85 + 0.17 * (i + 1)) / 2] })), { op: "mesh.box", name: "arriba", size: [2, 2, 1.53], at: [0, 4.82, 0.765] }, { op: "object.delete", target: "piso" })
  const v = run(two, { op: "anim.walk", target: "ana", to: [0, 5, 1.53] }).results[0], q = steps(two, v.end)
  assert.equal(v.climbs.stairs.length, 2)
  assert.ok(q.deep < 0.015 && q.slip < 4e-3 && q.jerk < 5 * plain(), JSON.stringify({ ...q, treads: q.treads.length }))
})

test("por una cuesta los pies se inclinan con ella y los pasos son más cortos; si es demasiado empinada, no se sube", () => {
  const k = doll([0, -2, 0], 180, ...RAMP(1.4)), w = run(k, { op: "anim.walk", target: "ana", to: [0, 5, 1.4] }).results[0], s = steps(k, w.end)
  near(w.climbs.slopes[0].degrees, 19.3, 0.2)
  assert.ok(s.deep < 0.012 && s.slip < 4e-3 && s.jerk < 4 * plain(), JSON.stringify({ ...s, treads: s.treads.length }))
  const on = s.treads.filter((x) => x.at[1] > 0.5 && x.at[1] < 3.5)
  assert.ok(on.length > 5)
  for (const x of on) { near((Math.acos(x.up[2]) * 180) / Math.PI, 19.3, 1.5, `a los ${x.t} s`); assert.ok(x.up[1] < 0, "hacia el lado que toca") }
  const steep = doll([0, -2, 0], 180, ...RAMP(6)), e = steep.do({ ops: [{ op: "anim.walk", target: "ana", to: [0, 5, 6] }] } as any) as any
  assert.equal(e.ok, false)
  assert.equal(e.error.code, "blocked")
})

test("un bordillo se sube de un paso, corriendo se sube de dos en dos y una escalera de caracol se sigue entera", () => {
  const curb = doll([0, -2, 0], 180, { op: "mesh.box", name: "acera", size: [4, 4, 0.14], at: [0, 2, 0.07] }), a = run(curb, { op: "anim.walk", target: "ana", to: [0, 2, 0.14] }).results[0], s = steps(curb, a.end)
  assert.deepEqual([a.climbs.up, a.climbs.stairs], [0.14, undefined])
  assert.ok(s.deep < 0.012 && s.slip < 4e-3 && s.jerk < 1.6 * plain(), JSON.stringify({ ...s, treads: s.treads.length }))
  for (const x of s.treads) { const z = x.at[2]; assert.ok(Math.abs(z) < 2e-3 || Math.abs(z - 0.14) < 2e-3, `pisa a ${z}`) }
  const fast = doll([0, -2, 0], 180, ...STAIRS(12)), b = run(fast, { op: "anim.walk", target: "ana", to: [0, 4.4, 2.04], run: true }).results[0]
  assert.equal(b.climbs.stairs[0].by, 2)
  assert.ok(steps(fast, b.end).deep < 0.03)
  const spiral = doll([0.45, -1.2, 0], 180, { op: "component.create", name: "caracol", kind: "spiral-stairs" }), tops = [...spiral.doc.state.objects.values()].filter((o) => /^peldano/.test(o.id)).map((o) => { const m = evaluatedMesh(o), W = worldMatrix(spiral.doc.state, o), p = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))); return [0, 1].map((k) => (Math.min(...p.map((q) => q[k])) + Math.max(...p.map((q) => q[k]))) / 2).concat(Math.max(...p.map((q) => q[2]))) as Vec3 }).sort((x, y) => x[2] - y[2])
  const c = run(spiral, { op: "anim.walk", target: "ana", path: tops }).results[0], q = steps(spiral, c.end)
  near(c.stands[2], tops.at(-1)![2], 0.02, "llega al último")
  assert.ok(q.deep < 0.03 && q.jerk < 5 * plain(), JSON.stringify({ ...q, treads: q.treads.length }))
})

test("sale desde el mismo pie de la escalera, y al volver a bajar en otra orden cada una pisa lo suyo", () => {
  const k = doll([0, -0.35, 0], 180, ...STAIRS(6)), a = run(k, { op: "anim.walk", target: "ana", to: [0, 2.8, 1.02] }).results[0], b = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }).results[0], up = steps(k, a.end), down = steps(k, b.end, b.start)
  assert.deepEqual([a.climbs.up, b.climbs.up], [1.02, -1.02])
  assert.ok(up.deep < 0.012 && up.float < 0.02 && up.slip < 4e-3, `subiendo: ${JSON.stringify({ ...up, treads: up.treads.length })}`)
  assert.ok(down.deep < 0.015 && down.slip < 4e-3, `bajando: ${JSON.stringify({ ...down, treads: down.treads.length })}`)
  assert.ok(new Set(up.treads.filter((x) => x.at[1] > 0).map((x) => Math.round(x.at[2] / 0.17))).size >= 6, "sin saltarse el primero")
  near(where(stateAtTime(k.doc.state, b.end))[2], where(k.doc.state)[2], 0.01, "abajo otra vez")
  // Casi tocándola con la puntera
  for (const y of [-0.24, -0.45, -0.7]) { const near = doll([0, y, 0], 180, ...STAIRS(4)), w = run(near, { op: "anim.walk", target: "ana", to: [0, 2.2, 0.68] }).results[0], s = steps(near, w.end); assert.ok(s.deep < 0.015 && s.float < 0.02 && s.jerk < 3 * plain(), `desde ${y}: ${JSON.stringify({ ...s, treads: s.treads.length })}`) }
})

test("va a lo que está en otro piso, sube una escalera hecha de cajas sueltas y no toma por suelo una mesa", () => {
  const boxes = Array.from({ length: 6 }, (_, i) => ({ op: "mesh.box", name: `escalon ${i}`, size: [0.8, 0.3, 0.17 * (i + 1)], at: [0, 0.15 + 0.3 * i, 0.085 * (i + 1)] })), terrace = { op: "mesh.box", name: "terraza", size: [3, 2, 1.19], at: [0, 2.8, 0.595] }
  const k = doll([1.5, -2, 0], 90, ...boxes, terrace, { op: "mesh.box", name: "banco", size: [1, 0.4, 0.45], at: [0.8, 3.4, 1.415] }), w = run(k, { op: "anim.walk", target: "ana", to: "banco" }).results[0]
  near(w.stands[2], 1.19, 0.02, "arriba, con el banco")
  assert.ok(steps(k, w.end).deep < 0.015)
  // Saliendo de detrás de la terraza, el lado de fuera del banco cae a la calle y está a un paso: sube igual
  const behind = doll([0.8, 4.6, 0], 0, ...boxes, terrace, { op: "mesh.box", name: "banco", size: [1, 0.4, 0.45], at: [0.8, 3.4, 1.415] })
  near(run(behind, { op: "anim.walk", target: "ana", to: { object: "banco", gap: 0.5 } }).results[0].stands[2], 1.19, 0.02, "dando la vuelta")
  const mesa = doll([0, -2, 0], 180, { op: "mesh.box", name: "mesa", size: [2, 1.2, 0.75], at: [0, 1, 0.375] }, { op: "mesh.box", name: "taza", size: [0.1, 0.1, 0.1], at: [0, 0.6, 0.8] }), m = run(mesa, { op: "anim.walk", target: "ana", to: "taza" }).results[0]
  near(m.stands[2], 0, 1e-3, "a la taza de una mesa se llega desde el suelo")
})

test("se guarda y se abre igual, un archivo estropeado se rechaza y en un espejo se cambian los pies", async () => {
  const k = doll([0, -1, 0], 180, ...STAIRS(4), { op: "object.transform", target: "escalera", rotate: [0, 6, 0] }), w = run(k, { op: "anim.walk", target: "ana", to: [0, 2.4, 0.68] }).results[0], pose = (x: Kulture, t: number) => JSON.stringify((stateAtTime(x.doc.state, t).objects.get("ana") as any).rig.pose), move = (x: Kulture, id = "ana") => (x.doc.state.objects.get(id) as any).motion.moves.find((m: any) => m.relief)
  assert.ok(isRelief(move(k).relief))
  await k.io({ action: "save", file: "sube" } as any)
  const b = fresh(), { cpSync, mkdirSync } = await import("node:fs")
  mkdirSync(join(b.root, "proyectos"), { recursive: true })
  cpSync(join(k.root, "proyectos"), join(b.root, "proyectos"), { recursive: true })
  await b.io({ action: "open", file: "sube" } as any)
  for (const t of [0.4, w.end / 2, w.end]) assert.equal(pose(b, t), pose(k, t), `a los ${t} s`)
  // El archivo, con el relieve roto
  const { readdirSync, readFileSync, writeFileSync } = await import("node:fs"), dir = join(b.root, "proyectos"), file = readdirSync(dir).find((f) => f.startsWith("sube"))!, text = readFileSync(join(dir, file), "utf8")
  assert.ok(text.includes('"side"'), "va escrito en el archivo")
  writeFileSync(join(dir, file), text.replace(/"side":\s*[0-9.]+/, '"side":-1'))
  await assert.rejects(async () => b.io({ action: "open", file: "sube", force: true } as any), (e: any) => e.code === "bad_file")
  for (const bad of [{ side: 0.1 }, { side: -1, left: [0, 0], right: [0, 0], body: [0, 0] }, { side: 0.1, left: [1, 0, 0, 0], right: [0, 0], body: [0, 0] }, { side: 0.1, left: [0], right: [0, 0], body: [0, 0] }]) assert.equal(isRelief(bad), false, JSON.stringify(bad))
})

test("a cuatro patas el cuerpo se inclina con el suelo", () => {
  const k = fresh(), leg = (s: number, y: number, x: string, [top, low, end]: string[]) => [
    { name: `${top}.${x}`, parent: y < 0 ? "pecho" : "cadera", head: [0.08 * s, y, 0.44], tail: [0.08 * s, y + (y < 0 ? 0.03 : -0.03), 0.24] }, { name: `${low}.${x}`, parent: `${top}.${x}`, head: [0.08 * s, y + (y < 0 ? 0.03 : -0.03), 0.24], tail: [0.08 * s, y, 0.05] }, { name: `${end}.${x}`, parent: `${low}.${x}`, head: [0.08 * s, y, 0.05], tail: [0.08 * s, y - 0.06, 0.01] },
  ]
  run(k, FLOOR, ...RAMP(1.2, 3), { op: "rig.create", name: "ana", bones: [
    { name: "cadera", parent: null, head: [0, 0.22, 0.46], tail: [0, 0.02, 0.48] }, { name: "pecho", parent: "cadera", head: [0, 0.02, 0.48], tail: [0, -0.22, 0.48] }, { name: "cuello", parent: "pecho", head: [0, -0.22, 0.48], tail: [0, -0.34, 0.62] }, { name: "cabeza", parent: "cuello", head: [0, -0.34, 0.62], tail: [0, -0.5, 0.6] },
    ...leg(1, -0.2, "l", ["brazo", "antebrazo", "mano"]), ...leg(-1, -0.2, "r", ["brazo", "antebrazo", "mano"]), ...leg(1, 0.2, "l", ["muslo", "pierna", "pie"]), ...leg(-1, 0.2, "r", ["muslo", "pierna", "pie"]),
  ] }, { op: "object.transform", target: "ana", move: [0, -1.5, 0], rotate: [0, 0, 180] })
  const w = run(k, { op: "anim.walk", target: "ana", to: [0, 4, 1.2] }).results[0], tilt = (t: number): number => { const s = stateAtTime(k.doc.state, t), o = s.objects.get("ana")! as any, W = worldMatrix(s, o), a = m4.dir(W, [0, -1, 0]); return (Math.atan2(a[2], Math.hypot(a[0], a[1])) * 180) / Math.PI }
  near(tilt(0), 0, 0.01), near(tilt(w.end), 0, 0.5)
  near(Math.max(...Array.from({ length: 40 }, (_, i) => tilt((w.end * i) / 40))), 21.8, 1, "en la cuesta")
})
