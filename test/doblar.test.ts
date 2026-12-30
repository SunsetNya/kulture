// Doblar sin perder carne (src/rig/midway.ts): entre dos huesos, pasos intermedios, y los mismos en el motor, en el render y en el visor.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, flexed, midwaysOf, neutralMesh, shownTriangles } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { m4 } from "../src/math/vec.ts"
import type { PolyMesh } from "../src/mesh/mesh.ts"
import { type Midways, STEPS, sharedOut, withMidways } from "../src/rig/midway.ts"
import { applySkin, skinMatrices } from "../src/rig/rig.ts"
// @ts-ignore: el visor no lleva tipos
import { midways } from "../viewer/js/midway.js"

const fresh = (dir = mkdtempSync(join(tmpdir(), "kulture-doblar-"))): Kulture => new Kulture(dir)
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const HALF = 0.3, R = 0.05
const arm = (extra: object = {}, k = fresh()): Kulture => {
  go(k, { op: "mesh.cylinder", name: "brazo", radius: R, height: 2 * HALF, segments: 32, rings: 60, at: [0, 0, 0], anchor: "bottom" }, { op: "rig.create", name: "h", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, HALF] }, { name: "b", parent: "a", head: [0, 0, HALF], tail: [0, 0, 2 * HALF] }] }, { op: "rig.bind", target: "brazo", rig: "h", ...extra })
  return k
}
const turn = (k: Kulture, rotate: number[]): void => void go(k, { op: "rig.pose", target: "h", reset: true, bones: { b: { rotate } } })
/** Lo gordo que queda el anillo más flaco de alrededor del codo, respecto a como era. */
function thinnest(k: Kulture, id = "brazo", radius = R): number {
  const o = k.doc.state.objects.get(id)!, rest = neutralMesh(o), B = o.skin!.bind, P = evaluatedMesh(o).P, rings = new Map<number, number[]>()
  for (let i = 0; i < rest.nv; i++) { const z = Math.round((rest.P[i * 3 + 2]! * B[10]! + B[14]!) * 1000); if (Math.hypot(rest.P[i * 3]!, rest.P[i * 3 + 1]!) > 0.98 * radius && Math.abs(z / 1000 - HALF) < 0.1) (rings.get(z) ?? rings.set(z, []).get(z)!).push(i) }
  assert.ok(rings.size > 10)
  return Math.min(...[...rings.values()].map((l) => { const c = [0, 1, 2].map((e) => l.reduce((s, i) => s + P[i * 3 + e]!, 0) / l.length); return l.reduce((s, i) => s + Math.hypot(P[i * 3]! - c[0]!, P[i * 3 + 1]! - c[1]!, P[i * 3 + 2]! - c[2]!), 0) / l.length / radius }))
}

test("un codo doblado no se hunde y una muñeca girada no se estrangula; con volume: false, la mezcla de siempre", () => {
  const full = arm(), plain = arm({ volume: false })
  for (const [what, pose, was] of [["doblado", [90, 0, 0], 0.88], ["girado", [0, 0, 90], 0.78], ["muy girado", [0, 0, 150], 0.4]] as const) {
    turn(full, [...pose]); turn(plain, [...pose])
    const now = thinnest(full), before = thinnest(plain)
    assert.ok(now > 0.96 && now < 1.03, `${what}: ${now}`)
    assert.ok(before < was, `la mezcla sencilla, ${what}: ${before}`)
  }
  // Y tampoco se hincha por fuera: nada se aleja del hueso más de lo que estaba
  turn(full, [100, 0, 0])
  assert.ok(thinnest(full) < 1.03)
})

test("los pesos repartidos suman lo mismo, no hay saltos al entrar otro hueso, y con todos los huesos a una no cambia nada", () => {
  // Tres huesos que se abren desde un punto, y puntos con pesos que van de unos a otros
  const bones = [["a", [0, 0, 0], [0, 0, 1]], ["b", [0, 0, 1], [1, 0, 1.5]], ["c", [0, 0, 1], [-1, 0, 1.5]], ["d", [0, 0, 1], [0, 1, 1.5]]].map(([name, head, tail], i) => ({ name, parent: i ? "a" : null, head, tail })) as any
  const n = 4000, idx = new Uint16Array(n * 4), w = new Float32Array(n * 4), P: number[] = [], path = (t: number): number[] => { const q = [0, 1, 2, 3].map((k) => Math.max(0, Math.sin(t * (1.1 + 0.37 * k) + k * 1.7) + 0.15 * k) + (k === 1 ? 0.05 : 0)), s = q.reduce((a, b) => a + b, 0) || 1; return q.map((v) => v / s) }
  for (let i = 0; i < n; i++) { P.push(0.1, 0.05, 1 + 0.2 * (i / n)); path((i / n) * 3).forEach((v, k) => { idx[i * 4 + k] = [2, 0, 3, 1][k]!; w[i * 4 + k] = v }) }
  const mesh = { nv: n, nf: 0, P, FO: [0], FV: [], faceAreas: () => new Float64Array(0) } as unknown as PolyMesh, S = sharedOut(mesh, { idx, w }, 4, m4.identity())!
  for (let i = 0; i < n; i++) assert.ok(Math.abs([0, 1, 2, 3].reduce((s, k) => s + S.w[i * 4 + k]!, 0) - 1) < 1e-5 && [0, 1, 2, 3].every((k) => S.w[i * 4 + k]! >= 0))
  const skin = (mats: Float32Array): Float64Array => applySkin(P, { rig: "", mode: "auto", n, idx: S.idx, w: S.w, bind: m4.identity(), mats: withMidways(mats, 4, S.mid) })
  const q = (x: number, y: number, z: number, a: number): any => { const s = Math.sin((a * Math.PI) / 360); return [x * s, y * s, z * s, Math.cos((a * Math.PI) / 360)] }
  const bent = skin(skinMatrices(bones, { b: { q: q(1, 0, 0, 80) }, c: { q: q(0, 1, 0, -70) }, d: { q: q(0, 0, 1, 60) } }))
  // Lo que ponen los pasos de cada punto, juntado otra vez por huesos, son sus pesos de antes
  for (let i = 0; i < n; i++) {
    const back = [0, 0, 0, 0], was = [0, 0, 0, 0]
    for (let k = i * 4; k < i * 4 + 4; k++) { was[idx[k]!]! += w[k]!; const s = S.idx[k]! - 4; if (s < 0) back[S.idx[k]!]! += S.w[k]!; else for (let j = s * 4; j < s * 4 + 4; j++) back[S.mid.bone[j]!]! += (S.w[k]! * S.mid.part[j]!) / STEPS }
    back.forEach((v, b) => assert.ok(Math.abs(v - was[b]!) < 1e-5, `punto ${i}: ${back} y eran ${was}`))
  }
  // Puntos en fila con pesos que van de unos huesos a otros: donde uno entra o sale no hay ningún salto
  let jump = 0
  for (let i = 2; i < n; i++) jump = Math.max(jump, Math.hypot(...[0, 1, 2].map((k) => bent[i * 3 + k]! - 2 * bent[i * 3 - 3 + k]! + bent[i * 3 - 6 + k]!)))
  assert.ok(jump < 0.002, `entre dos puntos vecinos, un salto de ${jump}`)
  // Todo el esqueleto girado y a la mitad: la malla va entera, igual que con la mezcla sencilla
  const all = skinMatrices(bones, { a: { q: q(0, 0, 1, 90), s: 0.5 } }), whole = skin(all), plain = applySkin(P, { rig: "", mode: "auto", n, idx, w, bind: m4.identity(), mats: all })
  whole.forEach((v, i) => assert.ok(Math.abs(v - plain[i]!) < 1e-5, `${i}: ${v} y ${plain[i]}`))
})

test("la luz sigue a la forma doblada, y el visor hace la misma cuenta", () => {
  const k = arm()
  turn(k, [80, 0, 25])
  const o = k.doc.state.objects.get("brazo")!, shown = shownTriangles(o), m = evaluatedMesh(o), rest = neutralMesh(o), N = new Float64Array(m.nv * 3), worst: number[] = []
  // La de verdad: la media de las caras ya dobladas. Lejos de las tapas, que tienen canto
  for (let f = 0; f < m.nf; f++) { const n = m.faceNormal(f), a = m.faceArea(f); for (let i = m.FO[f]!; i < m.FO[f + 1]!; i++) for (let e = 0; e < 3; e++) N[m.FV[i]! * 3 + e]! += n[e]! * a }
  for (let u = 0; u < shown.vert.length; u++) {
    const v = shown.vert[u]! * 3, l = Math.hypot(N[v]!, N[v + 1]!, N[v + 2]!)
    if (Math.abs(rest.P[v + 2]! + o.skin!.bind[14]! - HALF) < 0.2) worst.push(Math.acos(Math.min(1, (shown.N[u * 3]! * N[v]! + shown.N[u * 3 + 1]! * N[v + 1]! + shown.N[u * 3 + 2]! * N[v + 2]!) / l)) * 57.3)
  }
  worst.sort((a, b) => a - b)
  assert.ok(worst.at(-1)! < 4 && worst[Math.floor(worst.length * 0.95)]! < 1.5, `peor ${worst.at(-1)}°, 95 % ${worst[Math.floor(worst.length * 0.95)]}°`)
  const S = midwaysOf(o)!, sk = flexed(o)!, seen = midways(o.skin!.mats!, S.bones, S.mid) as Float32Array
  assert.equal(seen.length, sk.mats!.length)
  seen.forEach((v, i) => assert.ok(Math.abs(v - sk.mats![i]!) < 2e-6, `${i}: ${v} y ${sk.mats![i]}`))
})

test("una manga ceñida gira alrededor de los mismos centros que el brazo y no lo deja asomar; y todo vuelve igual de un archivo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kulture-doblar-")), k = arm({}, fresh(dir))
  // Media manga: solo por un lado, así que sus propios centros serían otros
  go(k, { op: "mesh.cylinder", name: "manga", radius: R + 0.004, height: 0.4, segments: 32, rings: 40, caps: "none", at: [0, 0, 0.1], anchor: "bottom" }, { op: "mesh.delete", target: "manga", faces: { where: "c.x < 0" } }, { op: "rig.bind", target: "manga", rig: "h", like: "brazo" })
  turn(k, [90, 0, 40])
  const gap = (e: Kulture): number => {
    const [skin, cloth] = ["brazo", "manga"].map((id) => e.doc.state.objects.get(id)!), a = evaluatedMesh(skin!), b = evaluatedMesh(cloth!), ra = neutralMesh(skin!), rb = neutralMesh(cloth!)
    let least = Infinity
    // Cada punto de la manga y el de la piel que tenía justo debajo
    for (let i = 0; i < rb.nv; i++) {
      let j = 0, best = Infinity
      const za = skin!.skin!.bind[14]!, zb = cloth!.skin!.bind[14]!
      for (let q = 0; q < ra.nv; q++) { const d = Math.hypot(ra.P[q * 3]! - rb.P[i * 3]!, ra.P[q * 3 + 1]! - rb.P[i * 3 + 1]!, ra.P[q * 3 + 2]! + za - rb.P[i * 3 + 2]! - zb); if (d < best) (best = d), (j = q) }
      const N = [0, 1, 2].map((c) => b.P[i * 3 + c]! - a.P[j * 3 + c]!)
      least = Math.min(least, Math.hypot(...N) / best)
    }
    return least
  }
  assert.ok(gap(k) > 0.7, `lo que queda de holgura: ${gap(k)}`)
  await k.io({ action: "save", file: "g" } as any)
  const l = fresh(dir)
  await l.io({ action: "open", file: "g" } as any)
  for (const id of ["brazo", "manga"]) {
    const a = evaluatedMesh(k.doc.state.objects.get(id)!).P, b = evaluatedMesh(l.doc.state.objects.get(id)!).P
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-4, `${id} ${i}`))
  }
  const mid = l.doc.state.objects.get("manga")!.skin!.mid as Midways
  assert.ok(mid.part.length > 0)
  const { warnings } = (await k.io({ action: "export", format: "glb", file: "g.glb" } as any)) as any
  assert.ok(/volume: false/.test(JSON.stringify(warnings)), JSON.stringify(warnings))
})
