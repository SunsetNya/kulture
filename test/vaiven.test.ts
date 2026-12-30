// Lo que cuelga y va detrás: que se quede atrás, se pase y se pare; que no se estire; que a velocidad constante vaya en su sitio; y que se quite y se
// rehaga sin dejar rastro.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { CONTACTS, DEPTH, buildCollider, contactsOf, nearestOf } from "../src/cloth/collider.ts"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { evalPose } from "../src/rig/rig.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const N = 4, L = 0.15
/** Una cabeza con una coleta de cuatro huesos que cuelga por detrás. */
const head = (...ops: object[]): any => { const k: any = new Kulture(root); engines.push(k); go(k, { op: "rig.create", name: "r", bones: [{ name: "cabeza", parent: null, head: [0, 0, 1], tail: [0, 0, 1.2] }, ...Array.from({ length: N }, (_, i) => ({ name: `coleta.${i}`, parent: i ? `coleta.${i - 1}` : "cabeza", head: [0, 0.1, 1.1 - i * L], tail: [0, 0.1, 1.1 - (i + 1) * L] }))] }, ...ops); return k }
/** Las puntas de los huesos de la coleta en un segundo, y desde dónde cuelga. */
const hair = (k: any, t: number): Vec3[] => { const s = stateAtTime(k.doc.state, t), o = s.objects.get("r")!, p = evalPose(o.rig!.bones, o.rig!.pose), W = worldMatrix(s, o), a = o.rig!.bones.findIndex((b) => b.name === "coleta.0"); return [m4.point(W, p.head[a]), ...Array.from({ length: N }, (_, i) => m4.point(W, p.tail[a + i]))] }
const lag = (k: any, t: number): Vec3 => { const h = hair(k, t); return v3.sub(h[N], h[0]) }
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)

test("al arrancar se queda atrás, al frenar se pasa, y acaba quieta donde estaba; sin estirarse nunca ni dar saltos", () => {
  const k = head({ op: "anim.tween", target: "r", move: [1.2, 0, 0], start: 0.5, duration: 0.7 }), r = go(k, { op: "anim.swing", target: "r" }).results[0]
  assert.deepEqual(r.bones, ["coleta.0", "coleta.1", "coleta.2", "coleta.3"])
  near(lag(k, 0.5)[0], 0, 1e-6, "antes, quieta")
  const xs = Array.from({ length: 160 }, (_, i) => lag(k, 0.5 + i / 60)[0]), back = Math.min(...xs.slice(0, 40)), over = Math.max(...xs.slice(30, 80))
  assert.ok(back < -0.12 && over > 0.08, `se queda ${back} y se pasa ${over}`)
  near(lag(k, 2.7)[0], 0, 0.012, "se para")
  let was = hair(k, 0)
  for (let t = 0; t < 3; t += 1 / 60) {
    const now = hair(k, t)
    for (let i = 1; i <= N; i++) near(v3.dist(now[i], now[i - 1]), L, 1e-4, `largo ${i} en ${t}`)
    assert.ok(v3.dist(now[N], was[N]) < 0.09, `salta en ${t}`)
    was = now
  }
})

test("a velocidad constante va en su sitio; al inclinar la cabeza cae hacia el suelo; y lo tieso tiembla más deprisa que el pelo", () => {
  const steady = head({ op: "anim.tween", target: "r", move: [6, 0, 0], start: 0, duration: 6, ease: "linear" })
  go(steady, { op: "anim.swing", target: "r" })
  near(lag(steady, 4.5)[0], 0, 0.006, "ya no se queda atrás")
  const bow = { op: "anim.pose", target: "r", bones: { cabeza: { rotate: [60, 0, 0] } }, start: 0.2, duration: 0.6 }, stiff = head(bow), loose = head(bow)
  go(loose, { op: "anim.swing", target: "r", end: 6 })
  assert.ok(lag(loose, 5)[2] < lag(stiff, 5)[2] - 0.08, `cae: ${lag(loose, 5)} contra ${lag(stiff, 5)}`)
  assert.deepEqual(lag(loose, 8).map((v) => Math.round(v * 1e4)), lag(loose, 6).map((v) => Math.round(v * 1e4)), "y así se queda al acabar")
  // Cuántas veces cruza su sitio en el segundo y medio de después
  const beats = (like: string): number => { const k = head({ op: "anim.tween", target: "r", move: [0.5, 0, 0], start: 0, duration: 0.2 }); go(k, { op: "anim.swing", target: "r", like, end: 3 }); let n = 0; for (let i = 0; i < 90; i++) if (lag(k, 0.25 + i / 60)[0] * lag(k, 0.25 + (i + 1) / 60)[0] < 0) n++; return n }
  assert.ok(beats("antenna") > 2 * beats("hair"), `${beats("antenna")} y ${beats("hair")}`)
})

test("el cráneo no sigue a la coleta: avisa, y con without queda duro, también al volver a vincular", () => {
  const k = head({ op: "mesh.sphere", name: "craneo", radius: 0.14, at: [0, 0, 1.08], segments: 24, rings: 16 }, { op: "rig.bind", target: "craneo", rig: "r" }, { op: "anim.tween", target: "r", move: [1.2, 0, 0], start: 0.2, duration: 0.5 }), chain = (): number => { const s = k.doc.state.objects.get("craneo").skin; let w = 0; for (let i = 0; i < s.idx.length; i++) if (s.idx[i] > 0) w += s.w[i]; return w }
  assert.ok(chain() > 1)
  const told = `${go(k, { op: "anim.swing", target: "r" }).warnings}`
  assert.match(told, /«craneo» sigue en parte.*without: \["coleta\.0"/)
  go(k, { op: "rig.bind", target: "craneo", rig: "r", without: ["coleta.0"] })
  assert.equal(chain(), 0)
  assert.doesNotMatch(`${go(k, { op: "anim.swing", target: "r" }).warnings}`, /craneo/)
  go(k, { op: "mesh.subdivide", target: "craneo" })
  assert.equal(chain(), 0, "al cambiar de forma, igual")
  assert.match(k.do({ ops: [{ op: "rig.bind", target: "craneo", rig: "r", without: ["moño"] }] }).error.hint, /coleta/)
})

test("la coleta no se mete en el cuerpo: ni andando, ni al inclinarse, ni por el medio de un hueso; y no se estira ni sale disparada", () => {
  const bones = [{ name: "tronco", parent: null, head: [0, 0, 0.2], tail: [0, 0, 1] }, { name: "cabeza", parent: "tronco", head: [0, 0, 1], tail: [0, 0, 1.2] }, ...Array.from({ length: N }, (_, i) => ({ name: `coleta.${i}`, parent: i ? `coleta.${i - 1}` : "cabeza", head: [0, 0.1, 1.1 - i * L], tail: [0, 0.1, 1.1 - (i + 1) * L] }))]
  const post = { op: "mesh.cylinder", name: "espalda", radius: 0.07, height: 0.9, segments: 32, at: [0, 0, 0.6] }, bar = { op: "mesh.cylinder", name: "espalda", radius: 0.02, height: 0.6, segments: 16, at: [0, 0.03, 0.725], rotate: [0, 90, 0] }, walk = { op: "anim.tween", target: "r", move: [0, 1.2, 0], start: 0.2, duration: 0.5 }
  const deep = (body: object, moves: object[], through = false): { deep: number; jump: number; k: any } => {
    const k: any = new Kulture(root), tmp = new Float64Array(6 * CONTACTS)
    engines.push(k)
    go(k, { op: "rig.create", name: "r", bones }, body, { op: "rig.bind", target: "espalda", rig: "r", bone: "tronco" }, ...moves, { op: "anim.swing", target: "r", through, end: 3 })
    let deep = 0, jump = 0, was = hair(k, 0)
    for (let t = 0; t < 2.9; t += 1 / 30) {
      const s = stateAtTime(k.doc.state, t), e = s.objects.get("espalda")!, c = buildCollider([{ mesh: evaluatedMesh(e), world: worldMatrix(s, e) }])!, H = hair(k, t)
      for (let i = 0; i < N; i++) { near(v3.dist(H[i], H[i + 1]), L, 1e-4, `largo ${i} en ${t}`); for (let u = 0; u <= 1; u += 0.1) { const p = v3.lerp(H[i], H[i + 1], u); if (contactsOf(c, p[0], p[1], p[2], 0.3, tmp, 0)) deep = Math.max(deep, -DEPTH[0]) } }
      jump = Math.max(jump, v3.dist(H[N], was[N]))
      was = H
    }
    return { deep, jump, k }
  }
  const bow = { op: "anim.pose", target: "r", bones: { tronco: { rotate: [70, 0, 0] } }, start: 0.2, duration: 0.5 }, turn = { op: "anim.pose", target: "r", bones: { cabeza: { rotate: [0, 0, 70] } }, start: 1.4, duration: 0.4 }
  assert.ok(deep(post, [walk], true).deep > 0.03, "sin mirar el cuerpo lo atravesaría")
  for (const [name, body, moves] of [["anda y gira", post, [walk, turn]], ["se inclina", post, [bow]], ["una barra a media altura de un hueso", bar, [walk]]] as const) {
    const r = deep(body, [...moves])
    assert.ok(r.deep < 0.002, `${name}: se mete ${r.deep}`)
    assert.ok(r.jump < 0.17, `${name}: salta ${r.jump}`)
    assert.ok(v3.dist(lag(r.k, 2.8), lag(r.k, 2.95)) < 0.01, `${name}: al final se queda quieta`)
  }
})

test("se suma a lo que ya hace, se rehace sin acumularse, se quita entero, y lo que no puede ser se explica", () => {
  const k = head({ op: "anim.tween", target: "r", move: [1, 0, 0], start: 0.2, duration: 0.5 }), plays = (): number => k.doc.state.objects.get("r").motion.plays?.length ?? 0, clips = (): string[] => Object.keys(k.doc.state.objects.get("r").rig.clips)
  go(k, { op: "anim.swing", target: "r" })
  const first = lag(k, 0.5)
  go(k, { op: "anim.swing", target: "r" })
  assert.deepEqual([plays(), clips()], [1, ["vaivén"]])
  assert.deepEqual(lag(k, 0.5), first)
  go(k, { op: "anim.delete", target: "r", clip: "vaivén" })
  assert.equal(plays(), 0)
  near(lag(k, 0.5)[0], 0, 1e-9, "quitado")
  const fails = (o: object): any => { const r = k.do({ ops: [{ op: "anim.swing", target: "r", ...o }] }); assert.ok(!r.ok); return r.error }
  assert.match(fails({ bones: ["coleta"] }).hint, /coleta\.0/)
  assert.match(fails({ bones: ["cabeza"] }).message, /raíz del esqueleto/)
  assert.match(`${go(head(), { op: "anim.swing", target: "r" }).warnings}`, /no se mueve nada todavía/)
})

test("el punto más cercano de una malla tupida es el mismo que mirando todos los de alrededor, y sale mucho antes", () => {
  const k: any = new Kulture(root)
  engines.push(k)
  go(k, { op: "mesh.sphere", name: "bola", radius: 1, segments: 128, rings: 96 }, { op: "mesh.box", name: "caja", size: [1, 1, 1] })
  const mirror = [-1, 0, 0, 0, 0, 1.3, 0.2, 0, 0, 0, 2, 0, 0.3, 0, 0, 1] as any, of = (id: string) => k.doc.state.objects.get(id), c = buildCollider([{ mesh: of("bola").mesh, world: worldMatrix(k.doc.state, of("bola")) }, { mesh: of("caja").mesh, world: mirror }])!
  const all = new Float64Array(6 * CONTACTS), one = new Float64Array(6), took = [0, 0]
  let seed = 7, hits = 0
  const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 3000; i++) {
    const p = [rnd() * 2.4 - 1.2, rnd() * 2.4 - 1.2, rnd() * 2.4 - 1.2] as const, t0 = performance.now(), a = contactsOf(c, ...p, 0.3, all, 0) > 0, da = DEPTH[0], t1 = performance.now(), b = nearestOf(c, ...p, 0.3, one, 0)
    took[0] += t1 - t0
    took[1] += performance.now() - t1
    assert.equal(b, a, `${p}`)
    if (!b) continue
    hits++
    near(DEPTH[0], da, 1e-12, `a la misma distancia y por el mismo lado, en ${p}`)
    near(Math.hypot(one[3], one[4], one[5]), 1, 1e-9, "hacia dónde queda fuera")
  }
  assert.ok(hits > 1000, `${hits}`)
  assert.ok(took[1] * 2 < took[0], `todos ${took[0]} ms, el más cercano ${took[1]} ms`)
})
