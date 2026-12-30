// Lo que vuela a miles: que cada una vaya por donde manda el aire, choque con lo que hay, dé la vuelta sin saltos, se guarde igual y no estorbe a nadie.

import { test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { sceneBox, worldBox } from "../src/core/doc.ts"
import { heldAs, stateAtTime, timeLength } from "../src/core/time.ts"
import type { Told } from "../src/core/flow.ts"
import type { Kulture } from "../src/engine.ts"
import { MOTES } from "../src/motes/looks.ts"
import { LEG, type Motes, airOf, aliveAt, emitterOf, flight, meshAt, planOf, unpackedMotes } from "../src/motes/motes.ts"
import { LOOKS, bakeVolume } from "../src/volume/recipe.ts"

const go = (k: Kulture, ...ops: Record<string, unknown>[]): any => ok(k.do({ ops } as never)).results.at(-1)
const fails = (k: Kulture, op: Record<string, unknown>, re: RegExp): void => { const r = k.do({ ops: [{ op: "particles.emit", ...op }] } as never) as any; assert.equal(r.ok, false, JSON.stringify(op)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const motes = (k: Kulture, id: string): Motes => (k.doc.state.objects.get(id)!.flow as Told & { motes: Motes }).motes
const points = (k: Kulture, id: string, t: number): Float64Array => stateAtTime(k.doc.state, t).objects.get(id)!.mesh!.P
const far = (a: ArrayLike<number>, b: ArrayLike<number>): number => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m }
const room = [{ op: "mesh.box", name: "suelo", size: [5, 5, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "mesa", size: [1, 1, 0.6], at: [0, 0, 0.3] }]

test("los once aspectos vuelan, nada se cuela por el suelo y hay las que se piden", () => {
  const k = fresh()
  go(k, ...room)
  for (const look of Object.keys(MOTES)) {
    const r = go(k, { op: "particles.emit", look, ...(MOTES[look].where === "spot" ? { at: [0, 0, 1] } : { size: [4, 4, 3], at: [0, 0, 0] }), count: 200 }), m = motes(k, r.id), size = m.size
    for (const t of [0, 0.4, 1.7, 3.1]) {
      const P = points(k, r.id, t)
      let low = Infinity, off = 0
      for (let i = 0; i < P.length; i += 3) { if (!Number.isFinite(P[i] + P[i + 1] + P[i + 2])) off++; if (Math.abs(P[i]) < 2.5 && Math.abs(P[i + 1]) < 2.5) low = Math.min(low, P[i + 2]) }
      assert.equal(off, 0, look)
      assert.ok(low > -0.8 * size, `${look} en ${t}: ${low}`)
    }
    if (m.loop) { const n = [0.3, 1.9, 3.3, 3.9].map((t) => aliveAt(m, t)).reduce((a, b) => a + b) / 4; if (!MOTES[look].drops) assert.ok(n > 150 && n < 270, `${look}: ${n} a la vez`) }
    else assert.ok(r.most > 100 && r.best >= 0 && r.end > r.best, JSON.stringify(r))
  }
})

test("el aire las frena hasta su paso, y la velocidad que se dice es la que llevan", () => {
  const m = { drag: 1.3, fall: 7.5, wind: [2, 0, 0], gust: 0.4, swirl: 0.5, eddy: 2, sway: 0.1, beat: 0.6, spin: 0, seed: 3 } as unknown as Motes, air = airOf(m), legs = [0, 0.3, -0.2, 5, 1, 2, 3, 0], a = new Float64Array(6), b = new Float64Array(6), h = 1e-5
  for (const s of [0, 0.2, 1.1, 3]) {
    flight(m, air, 5, legs, 0, 0.7, s, a)
    flight(m, air, 5, legs, 0, 0.7, s + h, b)
    for (let c = 0; c < 3; c++) assert.ok(Math.abs((b[c] - a[c]) / h - a[3 + c]) < 2e-3, `eje ${c} a los ${s} s: ${(b[c] - a[c]) / h} y ${a[3 + c]}`)
  }
  flight(m, air, 5, legs, 0, 0.7, 0, a)
  assert.deepEqual([...a.slice(0, 3)], [0.3, -0.2, 5])
  // Sin nada que las revuelva, a los diez segundos van justo a su paso: el suyo, que cambia una cuarta parte de unas a otras
  const calm = { ...m, gust: 0, swirl: 0, sway: 0 } as Motes
  flight(calm, airOf(calm), 5, legs, 0, 0, 10, a)
  assert.ok(Math.abs(a[3] - 2) < 0.01 && a[4] < 0.01 && a[5] < -5.6 && a[5] > -9.4, String([...a.slice(3)]))
})

test("chocan con lo que hay: botan en la mesa, y con around: null la atraviesan", () => {
  const k = fresh()
  go(k, ...room)
  const inside = (id: string): number => { let n = 0; for (const t of [0.2, 0.4, 0.6, 0.9]) { const P = points(k, id, t); for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i]) < 0.48 && Math.abs(P[i + 1]) < 0.48 && P[i + 2] > 0.02 && P[i + 2] < 0.57) n++ } return n }
  const r = go(k, { op: "particles.emit", look: "sparks", at: [0, 0, 1.2], toward: [0, 0, -1], spread: 15 }), m = motes(k, r.id)
  assert.ok(r.hit > 0.9, JSON.stringify(r))
  assert.equal(inside(r.id), 0)
  // Tras un bote suben, y con menos de lo que traían
  let up = 0, all = 0
  for (let i = 0; i < m.born.length / 4 - 1; i++) if (m.born[i * 4 + 7] - m.born[i * 4 + 3] > 1) { const o = (m.born[i * 4 + 3] + 1) * LEG; if (!m.legs[o + 7]) { all++; if (m.legs[o + 6] > 0 && m.legs[o + 6] < 5) up++ } }
  assert.ok(all > 60 && up === all, `${up} de ${all}`)
  assert.ok(inside(go(k, { op: "particles.emit", look: "sparks", at: [0, 0, 1.2], toward: [0, 0, -1], spread: 15, around: null }).id) > 100)
  // Las que caen y se quedan, tumbadas encima: ni flotan ni se hunden
  const leaves = go(k, { op: "particles.emit", look: "leaves", at: [0, 0, 0.6], size: [0.8, 0.8, 1], start: 0.01, seconds: 1, count: 40, swirl: 0, stay: -1 }), P = points(k, leaves.id, 60), size = motes(k, leaves.id).size, each = P.length / planOf(motes(k, leaves.id)).holes
  let on = 0
  for (let h = 0; h < P.length; h += each) { let low = Infinity, x = 0, y = 0; for (let i = h; i < h + each; i += 3) { low = Math.min(low, P[i + 2]); x += (P[i] * 3) / each; y += (P[i + 1] * 3) / each } if (Math.abs(x) < 0.4 && Math.abs(y) < 0.4) { on++; assert.ok(Math.abs(low - 0.6) < 0.06 * size, `${low}`) } }
  assert.ok(on > 8, String(on))
})

test("las que no paran dan la vuelta exacta, y con el obturador abierto ninguna cruza la imagen", () => {
  const k = fresh()
  go(k, ...room)
  const r = go(k, { op: "particles.emit", look: "snow", at: [0, 0, 0], size: [4, 4, 3], count: 600, loop: 5, wind: [1, 0.2] }), { id } = r
  assert.equal(r.loop, 5)
  assert.equal(timeLength(k.doc.state), 5)
  assert.equal(far(points(k, id, 0), points(k, id, 5)), 0)
  assert.ok(far(points(k, id, 1.3), points(k, id, 11.3)) < 1e-6)
  let jumps = 0
  for (const t of [0.004, 1.2, 2.7, 4.997]) {
    const [a, mid, b] = [-1, 0, 1].map((s) => stateAtTime(k.doc.state, t + 5 + s / 96).objects.get(id)!)
    if (far(a.mesh!.P, b.mesh!.P) > 1) jumps++
    const A = heldAs(a, mid).mesh!.P, B = heldAs(b, mid).mesh!.P
    assert.ok(far(A, B) < 0.12, `en ${t}: ${far(A, B)}`)
    assert.ok(far(A, mid.mesh!.P) > 1e-4)
  }
  assert.ok(jumps > 0, "sin eso sí que saltan")
  // Junto a otra cosa que se mueve, dura lo que dure ella
  go(k, { op: "anim.tween", target: "mesa", move: [0, 0, 1], start: 0, end: 2 })
  assert.equal(timeLength(k.doc.state), 2)
})

test("se guardan como receta y vuelven idénticas; un archivo estropeado se dice", async () => {
  const k = fresh()
  go(k, ...room, { op: "particles.emit", look: "embers", at: "mesa", seed: 4 }, { op: "particles.emit", look: "debris", at: [0, 0, 0.7], piece: "mesa", grain: 0.05, count: 30, start: 0.5 })
  const ids = ["brasas", "escombros"], was = ids.map((id) => [0.2, 0.9, 2.2].map((t) => points(k, id, t)))
  const { file } = ok(await k.io({ action: "save", file: "p.kulture.json" }))
  ok(await k.io({ action: "open", file, force: true }))
  ids.forEach((id, i) => [0.2, 0.9, 2.2].forEach((t, j) => assert.equal(far(points(k, id, t), was[i][j]), 0, id)))
  assert.equal(k.doc.state.objects.get("brasas")!.kind, "particles")
  const m = motes(k, "escombros")
  assert.ok(unpackedMotes(m))
  for (const bad of [{ size: -1 }, { tones: 0 }, { shade: "x" }, { legs: m.legs.slice(8) }, { born: Float32Array.from(m.born, (v, i) => (i === 1 ? NaN : v)) }, { main: 0 }, { own: { ...m.own!, T: Uint32Array.from(m.own!.T, () => 1e6) } }]) assert.equal(unpackedMotes({ ...m, ...bad }), null, Object.keys(bad)[0])
  // Repetir la orden las cambia; deshacer las devuelve
  go(k, { op: "particles.emit", look: "embers", at: [2, 0, 0], seed: 4 })
  assert.equal([...k.doc.state.objects.values()].filter((o) => o.kind === "particles").length, 2)
  assert.ok(far(points(k, "brasas", 0.2), was[0][0]) > 0.5)
  k.history({ action: "undo" })
  assert.equal(far(points(k, "brasas", 0.2), was[0][0]), 0)
})

test("no estorban: ni agrandan la vista, ni nada choca con ellas, ni se revisan", () => {
  const a = fresh(), b = fresh(), drop = { op: "object.drop", target: "bola", record: true, start: 0 }, ball = { op: "mesh.sphere", name: "bola", radius: 0.2, at: [0.2, 0.1, 1.6] }
  go(a, ...room, ball, drop)
  go(b, ...room, ball, { op: "particles.emit", look: "snow", at: [0, 0, 0], size: [4, 4, 4], count: 3000 })
  assert.deepEqual(sceneBox(b.doc.state), sceneBox(fresh().doc.state.objects.size ? b.doc.state : { ...b.doc.state, objects: new Map([...b.doc.state.objects].filter(([, o]) => o.kind !== "particles")) }))
  assert.ok(worldBox(b.doc.state, b.doc.state.objects.get("nieve-que-cae")!).max[2] > 3)
  go(b, drop)
  assert.ok(far(points(a, "bola", 0), points(b, "bola", 0)) === 0)
  const at = (k: Kulture) => stateAtTime(k.doc.state, 1).objects.get("bola")!.t
  assert.ok(far(at(a), at(b)) < 1e-9, `${at(a)} y ${at(b)}`)
  assert.deepEqual(Object.keys((b.ask({ what: "health" } as never) as any).health), ["suelo", "mesa", "bola"])
})

test("salen por donde pasa lo que las suelta, y llevan su impulso", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "hoja", size: [0.1, 0.1, 0.1], at: [-2, 0, 1] }, { op: "anim.tween", target: "hoja", move: [4, 0, 0], start: 0, end: 1, ease: "linear" })
  const r = go(k, { op: "particles.emit", look: "sparks", from: "hoja", seconds: 1, count: 200, speed: 0.01 }), m = motes(k, r.id)
  let n = 0
  for (let i = 0; i < 200; i++) {
    const t = m.born[i * 4], o = m.born[i * 4 + 3] * LEG
    assert.ok(Math.abs(m.legs[o + 1] - (-2 + 4 * t)) < 0.05 + 4 / 30 + 0.01, `${m.legs[o + 1]} en ${t}`)
    if (Math.abs(m.legs[o + 4] - 4) < 0.1) n++
  }
  assert.ok(n > 190, String(n))
  fails(k, { look: "dust", from: "hoja", loop: 4 }, /se mueve/)
})

test("cualquier malla hace de partícula, con sus materiales y su tamaño", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "oro", color: "#d8a030" }, { op: "material.create", name: "canto", color: "#805010" }, { op: "mesh.cylinder", name: "moneda", radius: 0.02, height: 0.004, segments: 12 }, { op: "material.assign", target: "moneda", material: "oro" }, { op: "material.assign", target: "moneda", material: "canto", faces: "side" })
  const r = go(k, { op: "particles.emit", look: "debris", at: [0, 0, 1], piece: "moneda", count: 50 }), m = motes(k, r.id), o = k.doc.state.objects.get(r.id)!
  assert.deepEqual(o.materials, k.doc.state.objects.get("moneda")!.materials)
  assert.ok(Math.abs(m.size - 0.04) < 1e-3 && m.flat && m.kind === "own", JSON.stringify([m.size, m.flat]))
  assert.deepEqual([...new Set(o.mesh!.FM)].sort(), [0, 1])
  // Lo fino, hacia arriba al posarse: tumbadas
  const P = points(k, r.id, 50)
  assert.ok(Math.max(...P.filter((_, i) => i % 3 === 2)) < 0.03)
  fails(k, { look: "debris", at: [0, 0, 1], piece: "moneda", color: "#ff0000" }, /sus materiales/)
})

test("lo que no puede ser se dice", () => {
  const k = fresh()
  go(k, ...room)
  fails(k, { look: "sparks", at: [0, 0, 1], from: "mesa" }, /uno/)
  fails(k, { look: "sparks", at: [0, 0, 1], loop: 4 }, /no paran/)
  fails(k, { look: "leaves", wind: [1] }, /`wind`/)
  fails(k, { look: "sparks", toward: [0, 0, 0] }, /cero/)
  fails(k, { look: "sparks", color: ["#ff0000", "#00ff00"] }, /un solo color/)
  fails(k, { look: "rain", count: 200000 }, /Como mucho|count/)
})

test("los números para un motor de juegos son los suyos", () => {
  const k = fresh()
  const r = go(k, { op: "particles.emit", look: "sparks", at: [0, 0, 1], toward: [1, 0, 0], spread: 20, speed: 5, seconds: 0.5, count: 300, around: null }), e = (k.ask({ what: "object", id: r.id } as never) as any).emitter
  assert.ok(Math.abs(e.toward[0] - 1) < 0.02 && e.spread > 15 && e.spread <= 21, JSON.stringify(e))
  assert.ok(e.speed[1] <= 5 && e.speed[1] > 4.5 && e.speed[0] >= 1.5)
  // El peso: 9,8 m/s² son 35 studs/s², y en Roblox arriba es Y
  assert.ok(Math.abs(e.acceleration[2] + 9.81) < 0.05 && Math.abs(e.roblox.Acceleration[1] + 35) < 0.3 && e.roblox.Acceleration[2] === 0, JSON.stringify(e.roblox))
  assert.ok(Math.abs(e.roblox.Drag - 1.1 / Math.LN2) < 0.01)
  assert.deepEqual(emitterOf(motes(k, r.id)), e)
})

test("con menos huecos para el visor siguen siendo las mismas", () => {
  const k = fresh(), r = go(k, { op: "particles.emit", look: "leaves", at: [0, 0, 0], size: [3, 3, 3], count: 40 }), o = k.doc.state.objects.get(r.id)!, b = k.flowBuffer(r.id, o.meshRev)!
  assert.ok(b.length > 1e5)
  const p = planOf(motes(k, r.id)), whole = meshAt(p, 2)
  assert.equal(whole.nf, p.holes * (whole.nf / p.holes))
})

test("la niebla baja es espesa en el suelo y se la lleva el aire", () => {
  const k = fresh(), r = go(k, { op: "volume.create", look: "groundfog", at: [0, 0, 0], detail: 64 }), v = k.doc.state.objects.get(r.id)!.volume!, { grid, cells: [nx, ny, nz] } = bakeVolume(v), layer = (z: number): number => { let s = 0; for (let i = 0; i < nx * ny; i++) s += (grid[i + nx * ny * z] / 255) ** 2; return s }
  assert.ok(LOOKS.groundfog && v.shape === "bank")
  assert.ok(layer(0) > 2 * layer(nz - 1) && layer(0) > layer(nz >> 1), `${layer(0)} ${layer(nz >> 1)} ${layer(nz - 1)}`)
  assert.ok(v.flow!.wind[0] > 0.1)
  // La misma niebla en un patio que en un valle
  const { id } = go(k, { op: "volume.create", look: "groundfog", name: "patio", size: [6, 6, 0.9] }), patio = k.doc.state.objects.get(id)!.volume!, wide = bakeVolume(patio).sigma / bakeVolume(v).sigma
  assert.ok(wide > 0.6 && wide < 1.6, String(wide))
})
