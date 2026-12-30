// Líquidos que revientan en el aire: la receta, su malla en cada instante y las cuentas con las que se compara (la gravedad, lo que corre un agujero, lo
// que mide una gota). Y los líquidos turbios.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, shownTriangles, worldBox } from "../src/core/doc.ts"
import { type Told, passed, sceneTime } from "../src/core/flow.ts"
import { DEFAULT_SCENE } from "../src/core/scene.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Splash, meshAt, planOf, shapeAt } from "../src/fluid/splash.ts"
import { woven } from "../src/fluid/weave.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import type { Vec3 } from "../src/math/vec.ts"
import { type PolyMesh, toTriangles } from "../src/mesh/mesh.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { planShot } from "../src/video/shot.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, engines: Kulture[] = []
const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "kulture-")), k = new Kulture(dir); engines.push(k); return Object.assign(k, { dir }) }
after(async () => { for (const k of engines) await k.close(); closeGpu() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path: string) => { const r = k.do({ ops: [{ op: "fluid.splash", ...op }] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p] })
const ball = (V: number) => Math.cbrt((3 * V) / (4 * Math.PI))
const recipe = (more: Partial<Splash> = {}): Splash => { const volume = more.volume ?? 2e-4; return { how: "burst", volume, radius: ball(volume), dir: [0, 0, 1], side: [1, 0, 0], speed: 3, drift: [0, 0, 0], halves: false, pull: 7.2e-5, thick: 1e-6, seed: 1, detail: 0.4, floor: null, ...more } }
const CASES: Record<string, Splash> = { burst: recipe(), crown: recipe({ how: "crown", volume: 6e-5, speed: 2.6 }), cut: recipe({ how: "cut", volume: 1.2e-4, dir: [0.95, 0, 0.3122], side: [-0.3122, 0, 0.95], halves: true }), throw: recipe({ how: "throw", dir: [0.9, 0, 0.4359], side: [0, 1, 0] }) }
/** Los trozos sueltos de una malla: lo que miden y dónde tienen el centro. Lo que une dos gotas que ya se han partido no pesa nada. */
const litres = (m: PolyMesh) => m.volume() * 1000
/** Lo que se ve de lo que está en el suelo: la base de lo tendido va un poco metida en él. */
const over = (m: PolyMesh, floor: number) => m.withPositions(Float64Array.from(m.P, (v, i) => (i % 3 === 2 ? Math.max(v, floor) : v)))

test("es una lámina cerrada con el líquido justo, en cualquier instante y de las cuatro maneras", () => {
  for (const [name, s] of Object.entries(CASES)) {
    const plan = planOf(s), sides = new Map<number, number>()
    for (let i = 0; i < plan.FV.length; i += 3) for (let c = 0; c < 3; c++) { const k = plan.FV[i + c] * plan.nv + plan.FV[i + ((c + 1) % 3)]; sides.set(k, (sides.get(k) ?? 0) + 1) }
    assert.ok([...sides].every(([k, n]) => n === 1 && sides.get((k % plan.nv) * plan.nv + Math.floor(k / plan.nv)) === 1), `${name}: cada arista, una vez en cada sentido`)
    // Siempre son las mismas caras: por eso deja estela, y a cámara lenta no salta nada
    for (const t of [0, 0.004, 0.02, 0.05, 0.09, 0.14, 0.2, 0.3, 0.5]) { const m = meshAt(plan, t); assert.equal(m.FV, plan.FV); assert.ok(m.P.every(Number.isFinite), `${name} en ${t}`); near(litres(m) / (s.volume * 1000), 1, 0.006, `${name}: litros en ${t}`) }
  }
  // Y al llegar al suelo, casi
  for (const s of [recipe({ floor: -0.5 }), recipe({ how: "crown", volume: 6e-5, floor: 0 })]) { const plan = planOf(s); for (const t of [0.01, 0.1, 0.25, 0.4, plan.over]) { const m = meshAt(plan, t); near(litres(over(m, s.floor!)) / (s.volume * 1000), 1, 0.03, `en el suelo, en ${t}`); assert.ok(m.bbox().min[2] > s.floor! - 0.0034, `nada por debajo del suelo en ${t}`) } }
})

test("cae con su peso, y a la velocidad que se le da", () => {
  const mid = (s: Splash, t: number): Vec3 => { const { P, FV } = meshAt(planOf(s), t), c = [0, 0, 0]; let V = 0; for (let f = 0; f < FV.length; f += 3) { const [a, b, d] = [FV[f] * 3, FV[f + 1] * 3, FV[f + 2] * 3], w = P[a] * (P[b + 1] * P[d + 2] - P[b + 2] * P[d + 1]) + P[a + 1] * (P[b + 2] * P[d] - P[b] * P[d + 2]) + P[a + 2] * (P[b] * P[d + 1] - P[b + 1] * P[d]); V += w; for (let q = 0; q < 3; q++) c[q] += (w * (P[a + q] + P[b + q] + P[d + q])) / 4 } return c.map((v) => v / V) as Vec3 }
  for (const [name, s] of Object.entries(CASES)) {
    // La segunda diferencia del centro es la gravedad (lo que aún va unido reparte el líquido por su cuenta, y lo mueve algo)
    const [a, b, c] = [0.2, 0.35, 0.5].map((t) => mid(s, t)); near((a[2] - 2 * b[2] + c[2]) / 0.0225, -9.81, 1.1, name)
  }
  const v = mid(CASES.throw, 0.05), w = mid(CASES.throw, 0.1); near((w[0] - v[0]) / 0.05, 3 * 0.9, 0.3, "lo que se lanza va a donde se dice")
  // Lo que llevaba quien lo suelta
  const drift = mid(recipe({ drift: [1, 2, 0] }), 0.1), still = mid(recipe(), 0.1); near(drift[0] - still[0], 0.1, 0.012), near(drift[1] - still[1], 0.2, 0.012)
})

test("los tiempos y los tamaños son los de la tensión superficial", () => {
  const s = CASES.cut, plan = planOf(s), w = plan.webs[0], N = w.nv * 3
  // El borde de un agujero, en la malla, corre a √(2σ/ρh), quitando lo que se estira la lámina mientras tanto
  const ratios: number[] = []
  for (let a = 0, r = 0; r < w.R && !w.rayOut[a]; r++) if (w.raySeed[r + 1] !== w.raySeed[a]) {
    const k = w.raySeed[a] * 3, born = w.rayBorn[a], rays = [a, r + 1]; a = r + 1; if (born > 1) continue
    const J = (t: number) => { const [u, v] = [[w.A1, w.B1], [w.A2, w.B2]].map(([A, B]) => [0, 1, 2].map((c) => A[k + c] + B[k + c] * t)); return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) }
    const wide = (t: number) => { const P = new Float64Array(N), at = (q: number, c: number) => P[(2 * w.N + q * 9) * 3 + c]; woven(w, t, P, 0); const list = Array.from({ length: rays[1] - rays[0] }, (_, i) => rays[0] + i), mid = [0, 1, 2].map((c) => list.reduce((s, q) => s + at(q, c), 0) / list.length); return list.reduce((s, q) => s + Math.hypot(at(q, 0) - mid[0], at(q, 1) - mid[1], at(q, 2) - mid[2]), 0) / list.length }
    const [t1, t2] = [born + 0.004, born + 0.008], h = (2 * w.M[k / 3]) / J(born); ratios.push((wide(t2) - wide(t1) * Math.sqrt(J(t2) / J(t1))) / 0.004 / Math.sqrt((2 * s.pull) / h))
  }
  ratios.sort((a, b) => a - b); assert.ok(ratios.length > 8), near(ratios[ratios.length >> 1], 1, 0.2, "lo que corre un agujero")
  const slow = planOf(recipe({ pull: 7.2e-5 / 4, speed: 1.5 })), fast = planOf(recipe({ speed: 1.5 }))
  const pace = (p: typeof plan) => { const l = p.webs.flatMap((x) => [...x.rayPace].filter((_, r) => !x.rayOut[r])).sort((a, b) => a - b); return l[l.length >> 1] }; near(pace(slow) / pace(fast), 0.5, 0.06, "con la cuarta parte de tensión, los agujeros van a la mitad"), assert.ok(slow.best > fast.best)
  // Rayleigh y Plateau: un hilo de radio a se corta cada nueve radios y deja gotas de 1,89 a
  const wide: number[] = []
  for (const web of plan.webs) web.beads.forEach((b) => { if (!b.knot) { const n = b.nodes, A = web.rayPart, i = web.rayNode.indexOf(n[n.length >> 1]), j = web.rayNode.indexOf(n[n.length >> 1], i + 1); wide.push(b.r / Math.sqrt((A[i] + A[j]) / Math.PI)) } })
  wide.sort((a, b) => a - b); near(wide[wide.length >> 1], 1.89, 0.35, "gota entre hilo")
  // Y de muchos tamaños: la mayor pasa de cuatro veces la menor
  const sizes = [...w.beads.map((b) => b.r), ...plan.mist.map((d) => d.r)].sort((a, b) => a - b); assert.ok(sizes[Math.floor(0.95 * sizes.length)] > 4 * sizes[Math.floor(0.05 * sizes.length)])
  // La miel no se parte: sus hilos tardan muchísimo más
  const honey = planOf(recipe({ pull: 3.9e-5, thick: 4e-3, speed: 1.5 })), free = (p: typeof plan) => p.webs.flatMap((x) => x.beads.map((b) => b.free)).sort((a, b) => a - b)[10]; assert.ok(free(honey) > 5 * free(fast))
})

test("nada salta: de un instante al siguiente todo va por donde iba, también cuando se rompe y cuando cae al suelo", () => {
  for (const [name, s] of Object.entries({ ...CASES, suelo: recipe({ floor: -0.5 }) })) {
    const plan = planOf(s), dt = 1 / 2400; let worst = 0
    for (let t = 0.01; t < 0.32; t += 0.0083) { const a = shapeAt(plan, t), b = shapeAt(plan, t + dt); for (let i = 0; i < a.length; i += 3) worst = Math.max(worst, Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2])) }
    assert.ok(worst / dt < 30, `${name}: ${(worst / dt).toFixed(1)} m/s`)
  }
})

test("a cámara lenta es lo mismo más despacio, también si el tiempo frena y vuelve", () => {
  const k = fresh(), at = (op: object, t: number) => { run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.1, burst: "all", detail: 0.3, name: "a", ...op }); return stateAtTime(k.doc.state, t).objects.get("a")!.mesh!.P }
  const real = at({}, 0.08), lento = at({ slow: 10 }, 0.8); let far = 0
  for (let i = 0; i < real.length; i++) far = Math.max(far, Math.abs(real[i] - lento[i])); assert.ok(far < 1e-9, `${far}`)
  // Normal, frena en una décima hasta veinte veces menos, y así sigue
  const pace: Told["pace"] = [[0, 1], [0.1, 0.05]]; near(passed(pace, 0.1), 0.0525, 1e-9), near(passed(pace, 2.1), 0.1525, 1e-9), near(sceneTime(pace, 0.1525), 2.1, 1e-6)
  const r = run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.1, burst: "all", detail: 0.3, name: "a", slow: [{ at: 0, by: 1 }, { at: 0.1, by: 20 }] }).results[0]; assert.ok(r.best > 0.5 && r.end > r.best, JSON.stringify(r))
})

test("con el obturador abierto deja estela, y la receta no pesa ni en el archivo ni en la memoria", async () => {
  const k = fresh(); run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.2, burst: "all", start: 1, name: "agua que salta" }, { op: "camera.create", name: "c", at: [0, -2, 1], lookAt: [0, 0, 1], active: true })
  const s = k.doc.state, at = (t: number) => stateAtTime(s, t), seen: string[] = [], packed = packScene(at(1.06), { width: 32, height: 32, motion: { from: at(1.05), to: at(1.07), at: (u) => at(1.05 + 0.02 * u) } }); seen.push(...packed.warnings)
  assert.ok(packed.scene.bvh.motion && packed.scene.bvh.motion.frames >= 2, "se mueve con el obturador abierto"); assert.ok(!seen.some((w) => /cambia de triángulos/.test(w)), seen.join())
  // Antes de empezar no se ve, y no viene de ningún sitio
  const before = at(0.9).objects.get("agua-que-salta")!, first = at(1).objects.get("agua-que-salta")!; assert.equal(before.visible, false), assert.equal(first.visible, true), assert.deepEqual(before.mesh!.bbox(), first.mesh!.bbox())
  // En un vídeo, siempre tiene los mismos puntos y no por eso es un bucle: el primer fotograma no trae la estela del último
  const shot = planShot(s, { from: 1.02, to: 1.2 }, { camera: "c", view: { azimuth: 0, elevation: 0 }, aspect: 1, named: String }); assert.equal(shot.loop, false)
  // Sus triángulos salen hechos: son los de siempre
  const m = first.mesh!, mine = shownTriangles(first), plain = toTriangles(m.withPositions(m.P), 180), normal = (t: typeof mine, c: number) => [0, 1, 2].map((q) => t.N[t.corner[c] * 3 + q]); assert.equal(mine.corner.length, plain.corner.length)
  // La media de sus caras, por lo que mide cada una, echada aquí: la de toTriangles aparta además las caras planas (flatPull)
  const mean = new Float64Array(m.nv * 3); for (let f = 0; f < m.nf; f++) { const n = m.faceNormal(f), w = m.faceArea(f); for (let i = m.FO[f]; i < m.FO[f + 1]; i++) for (let q = 0; q < 3; q++) mean[m.FV[i] * 3 + q] += n[q] * w }
  // En el filo de la lámina, donde se dobla sobre sí misma, no hay una media con la que comparar: ahí cada cara va por su lado
  const looks = new Uint8Array(m.nv); for (const v of plain.vert) looks[v]++
  const turns: number[] = []; let seenOnes = 0; for (let c = 0; c < mine.corner.length; c += 97) { const f = Math.floor(c / 3); if (m.faceArea(f) < 1e-9) continue; seenOnes++; if (looks[plain.vert[plain.corner[c]]] > 1) continue; const a = normal(mine, c), v = plain.vert[plain.corner[c]] * 3, l = Math.hypot(mean[v], mean[v + 1], mean[v + 2]) || 1; turns.push((a[0] * mean[v] + a[1] * mean[v + 1] + a[2] * mean[v + 2]) / l) }
  // En la tela miran hacia donde mira la lámina, no hacia la media de sus caras: parecido, y sin pliegues
  turns.sort((a, b) => a - b); assert.ok(turns.length > 0.9 * seenOnes && turns[0] > 0.45 && turns[Math.floor(0.05 * turns.length)] > 0.88, `${turns.length} ${turns[0]} ${turns[Math.floor(0.05 * turns.length)]}`)
  // Ida y vuelta por un archivo, sin la malla: sale de la receta
  const o = s.objects.get("agua-que-salta")!, saved = k.io({ action: "save", file: "salpica" }) as any; assert.ok(saved.ok !== false, JSON.stringify(saved))
  const path = walk(join(k.dir, "proyectos")).find((f) => /salpica/.test(f))!, size = statSync(path).size; assert.ok(size < 60_000, `${size} bytes`)
  assert.ok((k.io({ action: "open", file: "salpica", force: true }) as any).ok !== false); const back = k.doc.state.objects.get("agua-que-salta")!; assert.deepEqual(back.flow, o.flow)
  // Si no sale igual, que diga cuánto y cuál de las dos es la rara: así se encontró que Node estropeaba números (core/maglev.ts)
  const [A, B] = [o.mesh!.P, back.mesh!.P], apart = (x: ArrayLike<number>, y: ArrayLike<number>) => { let n = 0, far = 0; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++, (far = Math.max(far, Math.abs(x[i] - y[i]))); return `${n} de ${x.length}, hasta ${far}` }, again = () => { const p = planOf(structuredClone((o.flow as Told).splash)); return shapeAt(p, p.best) }
  assert.ok(A.length === B.length && A.every((v, i) => v === B[i]), `al abrir: ${apart(A, B)}; hecha otra vez, contra la de antes: ${apart(A, again())}; y contra la abierta: ${apart(B, again())}`)
  // Una receta imposible no se cuenta
  const text = readFileSync(path, "utf8"); if (text.includes('"speed":3')) { writeFileSync(path, text.replace('"speed":3', '"speed":-3')); const bad = k.io({ action: "open", file: "salpica", force: true }) as any; assert.equal(bad.error?.code, "bad_file", JSON.stringify(bad).slice(0, 300)) }
})

test("de una copa sale lo que llevaba, con su velocidad; un globo desaparece y una fruta no", () => {
  const k = fresh(), hidden = (id: string, t: number) => !stateAtTime(k.doc.state, t).objects.get(id)!.visible
  run(k, { op: "mesh.lathe", name: "copa", profile: [[0, 0], [0.034, 0], [0.034, 0.1], [0.03, 0.1], [0.03, 0.004], [0, 0.004]], segments: 48, at: [0, 0, 1] }, { op: "fluid.fill", in: "copa", like: "wine", level: 0.5, name: "vino" })
  const V = evaluatedMesh(k.doc.state.objects.get("vino")!).volume() * 1000, r = run(k, { op: "fluid.splash", from: "copa", throw: [2, 0, 1], like: "wine", start: 1, detail: 0.3, name: "sale" }).results[0]
  near(r.litres, V, 0.002), assert.deepEqual(r.hides, ["vino"]), assert.ok(!hidden("vino", 0.9) && hidden("vino", 1.1) && !hidden("copa", 1.1))
  // Otra vez con el mismo nombre: la cambia, y lo escondido antes vuelve
  run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.05, burst: true, detail: 0.3, name: "sale" }); assert.ok(!hidden("vino", 1.1)), assert.equal([...k.doc.state.objects.values()].filter((o) => o.flow).length, 1)
  // Con la que lleve la copa: a cámara lenta, lo que se ve ir a 0,4 m/s va a 4
  run(k, { op: "anim.tween", target: "copa", move: [0.4, 0, 0], start: 0, end: 1, ease: "linear" }); const t = run(k, { op: "fluid.splash", from: "copa", throw: true, like: "wine", start: 0.9, slow: 10, detail: 0.3, name: "sale" }), s = (k.doc.state.objects.get("sale")!.flow as Told).splash; near(s.speed, 4, 0.05), near(s.dir[0], 1, 1e-3); assert.ok(t.ok)
  run(k, { op: "mesh.sphere", name: "globo", radius: 0.04, at: [1, 0, 1] }, { op: "mesh.sphere", name: "pomelo", radius: 0.05, at: [2, 0, 1] })
  const b = run(k, { op: "fluid.splash", from: "globo", burst: "all", start: 0.5, detail: 0.3 }).results[0]; near(b.litres, 0.268, 0.01), assert.ok(hidden("globo", 0.6))
  const c = run(k, { op: "fluid.splash", from: "pomelo", cut: [1, 0, 0.2], like: "juice", start: 0.5, detail: 0.3 }).results[0], cut = (k.doc.state.objects.get(c.id)!.flow as Told).splash; assert.ok(c.litres > 0.02 && c.litres < 0.1 && !hidden("pomelo", 0.6) && !cut.halves), near(cut.radius, 0.05, 0.004, "sale por donde se corta")
  // Se ve desde que empieza, fuera del tiempo también, y con `seconds` se va
  const o = k.doc.state.objects.get(c.id)!; assert.ok(o.mesh!.nf > 1000 && worldBox(k.doc.state, o).max[0] > 2.05); run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.05, burst: "all", detail: 0.3, seconds: 0.2, name: "breve" }); assert.ok(!hidden("breve", 0.19) && hidden("breve", 0.21))
})

test("los errores de fluid.splash enseñan a pedirlo bien", () => {
  const k = fresh(); run(k, { op: "mesh.sphere", name: "bola", radius: 0.05 })
  assert.match(fails(k, { from: [0, 0, 1], volume: 0.1 }, "bad_params", "burst").hint, /cut: \[1, 0, 0\]/), fails(k, { from: [0, 0, 1], volume: 0.1, burst: true, cut: [1, 0, 0] }, "bad_params", "cut")
  assert.match(fails(k, { from: [0, 0, 1], burst: true }, "bad_params", "volume").message, /vaso/), fails(k, { from: [0, 0], volume: 0.1, burst: true }, "bad_params", "from"), fails(k, { from: [0, 0, 1], volume: 0.1, burst: "down" }, "bad_params", "burst")
  fails(k, { from: [0, 0, 1], volume: 0.1, cut: { toward: [1, 0, 0], normal: [2, 0, 0] } }, "bad_params", "cut.normal"), fails(k, { from: [0, 0, 1], volume: 0.1, cut: { towards: [1, 0, 0] } }, "bad_params", "cut.towards"), fails(k, { from: [0, 0, 1], volume: 0.1, throw: [2, 0, 0], speed: 3 }, "bad_params", "speed")
  assert.match(fails(k, { from: "bola", throw: true }, "no_effect", "throw").hint, /anim\.tween/), fails(k, { from: [0, 0, 1], volume: 0.1, burst: true, slow: 0 }, "bad_params", "slow"), fails(k, { from: [0, 0, 1], volume: 0.1, burst: true, slow: [{ at: 1, by: 2 }] }, "bad_params", "slow[0].at")
  // Y se encuentra con otros nombres
  const r = k.do({ ops: [{ op: "splash", from: [0, 0, 1], volume: 0.1, burst: true }] } as any) as any; assert.ok(!r.ok && /fluid\.splash/.test(JSON.stringify(r.error)), JSON.stringify(r.error))
})

test("el visor la reproduce sin traer las caras en cada fotograma", () => {
  const k = fresh(), id = run(k, { op: "fluid.splash", from: [0, 0, 1], volume: 0.1, burst: "all", detail: 0.3 }).results[0].id, o = k.doc.state.objects.get(id)!, b = k.flowBuffer(id, o.meshRev)!, head = JSON.parse(b.subarray(4, 4 + b.readUInt32LE(0)).toString()), plan = planOf((o.flow as Told).splash)
  assert.ok(head.frames.length > 7 && head.frames[0][1] === plan.FV.length / 3 && head.frames.slice(1).every((f: number[]) => f[0] === plan.nv && f[1] === -1)), assert.ok(b.length < 60e6)
})

// ------------------------------------------------------------------ líquidos turbios

const flat = (c: string) => ({ ...DEFAULT_SCENE.environment, preset: "color" as const, top: c, horizon: c, bottom: c }), CAM = { op: "camera.create", name: "c", at: [0, -2, 0], lookAt: [0, 0, 0], lens: 400, active: true }
/** El color medio de lo que ve la cámara, en los dos trazadores. */
async function seen(ops: object[], env: string, N: number, merged = false): Promise<{ cpu: number[]; gpu: number[] | null }> {
  const k = fresh(); run(k, ...ops, CAM)
  const s = k.doc.state, { scene } = packScene({ ...s, scene: { ...s.scene, environment: flat(env), floor: "none" } } as State, { width: 6, height: 6 }), mean = (f: ReturnType<typeof createFilm>) => [0, 1, 2].map((q) => { let a = 0; for (let i = q; i < 108; i += 3) a += (f.colorA[i] + f.colorB[i]) / N; return a / 36 }), c = createFilm(6, 6)
  if (merged) scene.objects.forEach((o) => void (o.liquid && (o.merged = true)))
  traceTile(makeContext(scene), c, 0, 0, 6, 6, 0, N)
  if (!gpu) return { cpu: mean(c), gpu: null }
  const t = await GpuTracer.create(gpu, scene), g = createFilm(6, 6); try { await t.trace(0, N), await t.read(g) } finally { t.dispose() }
  return { cpu: mean(c), gpu: mean(g) }
}
const murky = (more: object = {}) => [{ op: "material.create", name: "turbio", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.333, ...more }, { op: "mesh.sphere", name: "bola", radius: 0.3, segments: 96, rings: 48, material: "turbio" }, { op: "object.set", target: "bola", tags: ["liquid"] }]

test("un líquido turbio devuelve toda la luz que le llega, y se ve cuando le da de lado", { skip: false }, async () => {
  // Horno blanco: lo turbio no se queda con nada
  for (const radius of [0.5, 0.1]) { const { cpu, gpu: g } = await seen(murky({ subsurface: 1, subsurfaceRadius: radius }), "#ffffff", 1024); near(cpu[1], 1, 0.02, `procesador, ${radius}`), g && near(g[1], 1, 0.02, `tarjeta, ${radius}`) }
  // Una lámpara de lado sobre negro: lo claro no se ve; lo turbio, sí, y de su color
  const lamp = { op: "light.create", type: "area", name: "l", at: [2, 0, 0], lookAt: [0, 0, 0], size: [1, 1], power: 60 }, clear = await seen([...murky(), lamp], "#000000", 512), beer = await seen([...murky({ subsurface: 1, subsurfaceRadius: 0.2, attenuationColor: "#e2a11c", attenuationDistance: 0.4 }), lamp], "#000000", 4096)
  assert.ok(clear.cpu[0] < 1e-3 && beer.cpu[0] > 0.05 && beer.cpu[0] > 2 * beer.cpu[1] && beer.cpu[1] > 5 * beer.cpu[2], JSON.stringify(beer)); if (beer.gpu) for (const c of [0, 1]) near(beer.gpu[c] / beer.cpu[c], 1, 0.03, "tarjeta y procesador")
})

test("un vaso de cerveza turbia da lo mismo en el procesador y en la tarjeta", { skip }, async () => {
  const k = fresh()
  run(k, { op: "material.create", name: "vidrio", preset: "glass" }, { op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.033, 0], [0.033, 0.083], [0.03, 0.083], [0.03, 0.003], [0, 0.003]], segments: 96, material: "vidrio" }, { op: "fluid.fill", in: "vaso", like: "beer", level: 0.8 }, { op: "light.create", type: "area", name: "l", at: [0.5, 0.1, 0.2], lookAt: [0, 0, 0.04], size: [0.2, 0.2], level: 2 }, { op: "camera.create", name: "c", at: [0, -0.4, 0.12], lookAt: [0, 0, 0.04], lens: 90, active: true })
  const { scene } = packScene(k.doc.state, { width: 32, height: 32 }), N = 512, c = createFilm(32, 32), g = createFilm(32, 32); traceTile(makeContext(scene), c, 0, 0, 32, 32, 0, N)
  const t = await GpuTracer.create(gpu!, scene); try { await t.trace(0, N), await t.read(g) } finally { t.dispose() }
  let worst = 0, sum = 0, n = 0
  for (let y = 0; y < 32; y += 8) for (let x = 0; x < 32; x += 8) for (let q = 0; q < 3; q++) { let a = 0, b = 0; for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const o = ((y + j) * 32 + x + i) * 3 + q; a += (c.colorA[o] + c.colorB[o]) / N; b += (g.colorA[o] + g.colorB[o]) / N } const e = Math.abs(a - b) / Math.max(a, b, 64 * 0.05); (worst = Math.max(worst, e)), (sum += e), n++ }
  assert.ok(sum / n < 0.02 && worst < 0.08, `media ${sum / n}, peor ${worst}`)
})

test("un globo recién roto es una bola entera, rizada: las láminas están dentro, y el líquido no enseña lo que tiene dentro de sí mismo", async () => {
  const s = recipe({ detail: 1 }), plan = planOf(s), webs = plan.webs.reduce((n, w) => n + w.nv, 0), far = (P: Float64Array, a: number, b: number) => { let lo = Infinity, hi = 0; for (let i = a; i < b; i++) { const d = Math.hypot(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); (lo = Math.min(lo, d)), (hi = Math.max(hi, d)) } return [lo / s.radius, hi / s.radius] }
  for (const t of [0, 0.002]) { const P = shapeAt(plan, t), inside = far(P, 0, webs), [lo, hi] = far(P, webs, webs + 10242); assert.ok(inside[1] < lo && lo > 0.8 && hi < 1.05, `${t}: ${inside} ${lo} ${hi}`) }
  const wild = far(shapeAt(plan, 0.003), webs, webs + 10242), calm = far(shapeAt(plan, 0), webs, webs + 10242); assert.ok(calm[1] - calm[0] < 0.01 && wild[1] - wild[0] > 0.03, "la goma deja la superficie rizada")
  // Una bola de agua con otra dentro, en la misma malla, se ve igual que sola: por mucho que se solapen, es una sola agua
  const two = (more: object[]) => [{ op: "material.create", name: "turbio", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.333 }, { op: "mesh.sphere", name: "bola", radius: 0.3, segments: 64, rings: 32, material: "turbio" }, ...more, { op: "object.set", target: "bola", tags: ["liquid"] }], lamp = { op: "light.create", type: "area", name: "l", at: [1, 2, 0.6], lookAt: [0, 0, 0], size: [1.5, 1.5], power: 60 }
  const one = await seen([...two([]), lamp], "#203040", 256), both = await seen([...two([{ op: "mesh.sphere", name: "otra", radius: 0.17, at: [0.05, 0, 0], segments: 48, rings: 24, material: "turbio" }, { op: "object.join", target: ["bola", "otra"] }]), lamp], "#203040", 256, true)
  for (const c of [0, 1, 2]) near(both.cpu[c] / one.cpu[c], 1, 0.01, "procesador"), both.gpu && near(both.gpu[c] / one.gpu![c], 1, 0.02, "tarjeta")
})

test("la leche en la mesa: lo que llega al suelo frena, no se agujerea y moja; y en el aire un hilo se queda sin tela por los dos lados a la vez", () => {
  const s = recipe({ how: "crown", volume: 4.5e-5, speed: 2.6, floor: 0, detail: 1 }), plan = planOf(s), w = plan.webs[0]; let dry = 0, wet = 0
  for (let r = 0; r < w.R; r++) if (w.lands[w.raySeed[r]] < w.rayBorn[r]) wet++, assert.ok(w.rayBorn[r] >= 1e9, "en el suelo no nace ninguno"); else if (!w.rayOut[r]) dry++
  assert.ok(wet > 500 && dry > 500, `${wet} ${dry}`)
  const when = new Map<number, number>(); for (let r = 0; r < w.R; r++) if (!w.rayOut[r] && w.rayEnd[r] < 1e9 && w.rayBorn[r] < 1e9) { const n = w.rayNode[r], was = when.get(n); if (was !== undefined) near(w.rayEnd[r], was, 1e-9, "los dos lados a la vez"); when.set(n, w.rayEnd[r]) }
  // Lo tendido se queda donde cayó, con la base metida en la mesa
  const wide = (t: number) => { const { P } = meshAt(plan, t), low = 0.0008; let far = 0, deep = 0; for (let i = 0; i < 2 * w.N; i += 2) if (w.lands[w.base + (i >> 1)] < 0.05 && P[i * 3 + 2] < low) far = Math.max(far, Math.hypot(P[i * 3], P[i * 3 + 1])); for (let i = 2; i < P.length; i += 3) deep = Math.min(deep, P[i]); return [far, deep] }
  const [a, d] = wide(0.2), [b] = wide(0.3); assert.ok(a > 0.02 && b - a < 0.02 && d < -0.002 && d > -0.0034, `${a} ${b} ${d}`)
})
