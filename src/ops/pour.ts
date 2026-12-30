// Echar un líquido: el chorro cae, choca, salpica, sube por el vaso y se aquieta. Se calcula al dar la orden y queda como una película.

import { type Box, type Vec3, boxGrow, emptyBox, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, descendants, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { flowEnd, flowOf } from "../core/flow.ts"
import { buildCollider } from "../cloth/collider.ts"
import type { Loose, Tap } from "../fluid/solver.ts"
import { skinsOf } from "../fluid/skins.ts"
import { levelFor, liquidOf, poolAt } from "../mesh/vessel.ts"
import { LIQUID, LIQUIDS, THICK, deepIn, foamParam, foamed, hollowOf, inside, levelled, liquidMaterial, meshFrom } from "./fluid.ts"
import { type Sloshed, pours, sloshed } from "./slosh.ts"
import { lazily } from "../core/lazy.ts"

const solver = lazily(import.meta.url)<typeof import("../fluid/solver.ts")>("../fluid/solver.ts")
const skin = lazily(import.meta.url)<typeof import("../fluid/skin.ts")>("../fluid/skin.ts")

const kinds = Object.entries(LIQUIDS).map(([k, v]) => `${k} (${v.does})`).join(", "), FPS = 24
const smooth = (u: number): number => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t) }

defineOp({
  name: "fluid.pour",
  label: "Echar",
  summary: `Echa un líquido y se ve caer: el chorro, el choque, las salpicaduras y cómo se aquieta: ${kinds}. En un recipiente (\`into\`) queda al nivel que se pida; sin él, cae donde caiga y se extiende. Es una película en el tiempo de la escena: look { times } y render { time } o { video: true }.`,
  params: {
    into: S.ref("Dónde cae: un vaso, una taza, una bañera… Con hueco y abierto por arriba.", { optional: true }),
    from: S.any("De dónde sale: un punto [x, y, z], o la botella o la jarra. Si lleva líquido (fluid.fill) y se inclina en su animación, cae lo que se salga, cuando se salga; si no, tiene que estar ya inclinada y sale por lo más bajo de su boca. Por defecto, desde encima del recipiente.", { optional: true }),
    like: S.enum(Object.keys(LIQUIDS), `Qué líquido: ${kinds}.`, { default: "water" }),
    level: S.num("Hasta dónde acaba lleno, de 0 a 1 de lo que cabe de alto.", { optional: true, min: 0.02, max: 0.98 }),
    volume: S.num("En vez de `level`: cuántos litros.", { optional: true, min: 1e-6 }),
    start: S.num("En qué segundo empieza a caer.", { default: 0, min: 0 }),
    seconds: S.num("Cuánto dura el chorro. Por defecto, lo que tarde con un chorro normal.", { optional: true, min: 0.1, max: 60 }),
    stream: S.num("Grosor del chorro en metros.", { optional: true, min: 1e-4 }),
    settle: S.num("Segundos que se deja después para que se aquiete.", { default: 2, min: 0.2, max: 20 }),
    detail: S.num("Celdas que caben a lo ancho del recipiente: 8 para probar, 12 normal, 20 fino (tarda unas seis veces más).", { default: 12, min: 6, max: 48 }),
    foam: foamParam,
    material: S.mat("Otro material.", { optional: true }), name: S.str("Nombre. Si ya hay uno que se llama así en el mismo sitio, lo cambia.", { optional: true }),
  },
  examples: [{ into: "vaso", like: "water", level: 0.6 }, { into: "copa", from: "botella", like: "wine", level: 0.4, start: 1 }, { from: [0, 0, 0.5], volume: 0.2, like: "honey" }],
  run(tx, p) {
    if (p.level !== undefined && p.volume !== undefined) throw new KultureError("bad_params", "`level` y `volume` dicen lo mismo de dos maneras: pon uno.", { path: "volume" })
    const jug = typeof p.from === "string" && pours(tx, tx.obj(p.from).id) ? tx.obj(p.from) : null
    if (jug && (p.level !== undefined || p.volume !== undefined || p.seconds !== undefined || p.stream !== undefined)) throw new KultureError("bad_params", `"${jug.id}" lleva líquido y se mueve: cuánto sale, y cuándo, lo dice cómo se inclina.`, { path: ["level", "volume", "seconds", "stream"].find((k) => p[k] !== undefined)!, hint: "Quita `level`, `volume`, `seconds` y `stream`; para que caiga más, inclínala más o más rato." })
    if (!jug && !p.into && p.volume === undefined) throw new KultureError("bad_params", "Sin recipiente hay que decir cuánto se echa: `volume`, en litros.", { path: "volume", example: { op: "fluid.pour", from: [0, 0, 0.5], volume: 0.2 } })
    if (!p.into && p.from === undefined) throw new KultureError("bad_params", "Di dónde cae (`into`) o desde dónde (`from`).", { path: "from" })
    const root = p.into ? tx.obj(p.into) : null, name = p.name ?? LIQUIDS[p.like].does, old = [...tx.objects.values()].find((o) => o.flow && o.name === name && o.parent === (root?.id ?? null))
    if (old) tx.remove(old.id)
    // De una jarra que se inclina: primero, lo que se mueve y se sale de ella
    const from: Sloshed | null = jug ? sloshed(tx, { in: jug.id, settle: 1, detail: p.detail }) : null
    if (from && from.left.length < 20) throw new KultureError("no_effect", `De "${jug!.id}" no llega a caer nada: el líquido se queda a ${r3(Math.max(0, from.room - from.rise))} m del borde.`, { path: "from", hint: "Inclínala más, o llénala más antes." })
    // Cuánto, y a qué altura queda
    const hollow = root && hollowOf(tx, root, undefined, "into"), most = hollow && poolAt(hollow.shell, hollow.tri, hollow.top)!.volume, wanted = from ? from.left.length * from.drop : hollow ? (p.volume !== undefined ? p.volume / 1000 : poolAt(hollow.shell, hollow.tri, hollow.low + (p.level ?? 0.6) * (hollow.top - hollow.low))?.volume ?? 0) : p.volume! / 1000
    if (!from && most !== null && wanted > 0.97 * most!) throw new KultureError("bad_params", `En "${root!.id}" caben ${r3(most! * 1000)} litros.`, { path: "volume", received: p.volume })
    if (!(wanted > 0)) throw new KultureError("no_effect", "Con tan poco no se llega a mojar el fondo.", { path: "level" })
    const wide = hollow ? 2 * Math.sqrt((poolAt(hollow.shell, hollow.tri, hollow.low + 0.6 * (hollow.top - hollow.low))?.volume ?? most!) / (Math.PI * 0.6 * (hollow.top - hollow.low))) : 2 * Math.sqrt(wanted / (Math.PI * 0.006)), h = hollow ? wide / p.detail : wide / (3 * p.detail), first = from ? from.left[0].born : p.start, drops = from ? parted(from.left, from.drop, (h * h * h) / solver().PER_CELL, first) : []
    const mid: Vec3 = hollow ? [(hollow.lo[0] + hollow.hi[0]) / 2, (hollow.lo[1] + hollow.hi[1]) / 2, hollow.top] : [0, 0, 0], { at, push } = from ? { at: from.left[0].p, push: [0, 0] as [number, number] } : spout(tx, p.from, mid, hollow ? Math.max(0.6 * (hollow.top - hollow.low), 0.8 * wide) : 0)
    const radius = Math.max(0.6 * h, (p.stream ?? (p.seconds ? 0 : 0.17 * wide)) / 2), drop = Math.max(0.02, at[2] - (hollow ? hollow.low : 0)), speed = p.seconds ? wanted / (Math.PI * radius * radius * p.seconds) : Math.min(1.2, 0.35 * Math.sqrt(9.81 * wide) + 0.25), lasts = from ? drops[drops.length - 1].born : p.seconds ?? wanted / (Math.PI * radius * radius * speed)
    // La caja: el recipiente con lo que pueda salpicar, y el chorro
    const box = emptyBox(), pad = hollow ? 0.35 * wide : 0.9 * wide
    if (hollow) (boxGrow(box, [hollow.lo[0] - pad, hollow.lo[1] - pad, hollow.lo[2] - 3 * h]), boxGrow(box, [hollow.hi[0] + pad, hollow.hi[1] + pad, hollow.top + 0.5 * wide]))
    if (!hollow || !from) for (const s of [-1, 1]) boxGrow(box, [at[0] + s * (hollow ? 4 * h : pad), at[1] + s * (hollow ? 4 * h : pad), at[2] + 4 * h])
    if (!hollow) boxGrow(box, [at[0], at[1], floorUnder(tx, at) - 4 * h])
    const cells = [0, 1, 2].reduce((n, c) => (n * (box.max[c] - box.min[c])) / h, 1)
    if (cells > 6e6) throw new KultureError("too_heavy", `Son ${Math.round(cells / 1e6)} millones de celdas.`, { path: "detail", hint: "Baja `detail`, o echa el líquido desde más cerca." })
    const walls = buildCollider(wallsIn(tx, box).map((o) => ({ mesh: evaluatedMesh(o), world: worldMatrix(tx.state, o) }))), tap: Tap = { at, dir: v3.norm([push[0], push[1], -speed]), radius, speed: Math.hypot(push[0], push[1], speed), from: 0, to: lasts }, falls = Math.sqrt((2 * drop) / 9.81)
    const seconds = lasts + falls + p.settle, r = solver().flow({ lo: box.min, hi: box.max, h, walls, gravity: [0, 0, -9.81], thick: THICK[p.like] ?? 1e-6, grip: hollow ? 0 : 5, taps: from ? [] : [tap], drops, calm: { from: lasts + 0.6 * falls, rate: 2.2 / p.settle }, seconds, fps: FPS, ...(p.foam ? { swift: true } : {}) })
    // Donde queda: lo que ha entrado, a su nivel justo. La superficie va hacia él mientras se aquieta, y al final es lisa del todo
    const V1 = (h * h * h) / solver().PER_CELL, last = r.frames[r.frames.length - 1], kept = hollow ? inside(last, hollow, mid) * V1 : 0, flat = hollow && kept > 0.02 * wanted ? levelFor(hollow.shell, hollow.tri, hollow.low, hollow.top, Math.min(kept, 0.99 * most!)) : null, pool = flat === null ? null : poolAt(hollow!.shell, hollow!.tri, flat)
    // La piel, también de lo que aún viene por el aire
    const seen: Box = { min: [...box.min], max: [...box.max] }
    for (const { p: q } of drops) for (const s of [-1, 1]) boxGrow(seen, [q[0] + s * 5 * h, q[1] + s * 5 * h, q[2] + s * 5 * h])
    if ([0, 1, 2].reduce((n, c) => (n * (seen.max[c] - seen.min[c])) / h, 1) > 6e6) throw new KultureError("too_heavy", "Cae desde demasiado lejos para tanto detalle.", { path: "detail", hint: "Baja `detail`, o acerca la jarra." })
    const calm0 = lasts + falls + 0.25 * p.settle, meshes = skinsOf(skin().mouldOf(seen.min, seen.max, h, walls), r.frames).map((s, i) => { const m = meshFrom(s), w = flat === null ? 0 : smooth((i / FPS - calm0) / (0.7 * p.settle)); return w > 0 ? levelled(m, flat!, w, 5 * h, hollow!) : m })
    if (pool && r.stats.lost + last.length / 3 - kept / V1 < 0.02 * (last.length / 3)) meshes[meshes.length - 1] = liquidOf(pool, flat!, Math.min(2e-4, 2e-3 * wide), Math.min(0.0016, 0.03 * wide))
    // En el espacio de su recipiente: si se mueve, el líquido va con él
    const inv = root ? m4.invert(worldMatrix(tx.state, root)) : m4.identity(), local = meshes.map((m) => (root ? m.withPositions(Array.from({ length: m.nv }, (_, v) => m4.point(inv, m.vert(v))).flat()) : m)), film = flowOf(local, { start: first, fps: FPS, region: "surface" })
    const material = p.material ?? liquidMaterial(tx, p.like), o: Obj = tx.add({ name, mesh: local[local.length - 1], parent: root?.id ?? null, materials: [tx.material(material).id], smooth: 180, tags: [LIQUID] })
    tx.update(o.id, { flow: film })
    const froth = foamed(tx, tx.obj(o.id), p.like, { frames: r.frames, speeds: r.speeds ?? [], h, walls, box, deep: deepIn(r.frames, hollow ? hollow.low : null, h), down: () => [0, 0, -9.81], into: inv, start: first, fps: FPS, amount: p.foam, ...(flat !== null ? { rest: { z: flat, part: (f: number) => smooth((f / FPS - calm0) / (0.7 * p.settle)) } } : {}) })
    // Por dónde pasa el chorro a la altura del borde: lo que hay que saber para poner el vaso
    const lands = from && hollow ? landing(drops, hollow.top).map(r3) : null
    if (hollow && kept < 0.93 * wanted) tx.warnings.push(`De ${r3(wanted * 1000)} litros, ${r3((wanted - kept) * 1000)} han caído fuera de "${root!.id}"${lands ? `: el chorro cae por [${lands}] (x, y) a la altura del borde; pon ahí "${root!.id}"` : push[0] || push[1] ? ": acerca la botella" : ": baja el chorro o hazlo más fino (`stream`)"}.`)
    tx.focus(o.id)
    return { id: o.id, ...(root ? { into: root.id } : {}), ...(from ? { from: from.root } : {}), litres: r3(wanted * 1000), start: r3(first), ...(lands ? { lands } : {}), end: r3(flowEnd(film)), stream: r3(lasts), ...froth, ...(flat !== null ? { surface: r3(flat), level: Math.round(((flat - hollow!.low) / (hollow!.top - hollow!.low)) * 100) / 100 } : {}), spilt: r3(Math.max(0, wanted - (hollow ? kept : wanted)) * 1000), particles: r.stats.particles, frames: film.frames.length }
  },
})

/** Las gotas de un cálculo, en las de otro con celdas de distinto tamaño: las mismas en litros, repartidas alrededor de donde iban. El tiempo, desde `first`. */
function parted(left: readonly Loose[], was: number, now: number, first: number): Loose[] {
  const out: Loose[] = [], wide = 0.35 * Math.cbrt(was), v = [0.7548776662, 0.5698402909, 0.8191725134]
  let owed = 0
  left.forEach((d) => {
    owed += was / now
    for (; owed >= 1; owed--) { const n = out.length + 1; out.push({ born: d.born - first, p: was > 1.2 * now ? (d.p.map((x, c) => x + wide * (2 * ((n * v[c]) % 1) - 1)) as Vec3) : d.p, v: d.v }) }
  })
  return out
}
/** Por dónde pasan de media unas gotas al bajar a una altura. */
function landing(drops: readonly Loose[], z: number): [number, number] {
  let x = 0, y = 0, n = 0
  for (const { p, v } of drops) { const d = v[2] * v[2] + 2 * 9.81 * (p[2] - z); if (d < 0) continue; const t = (v[2] + Math.sqrt(d)) / 9.81; x += p[0] + v[0] * t; y += p[1] + v[1] * t; n++ }
  return n ? [x / n, y / n] : [0, 0]
}
/** De dónde sale el chorro y lo que lleva de lado. De una botella, por lo más bajo de su boca: el borde que queda más cerca de donde cae. */
function spout(tx: Tx, from: unknown, mid: Vec3, above: number): { at: Vec3; push: [number, number] } {
  if (from === undefined || from === null) return { at: [mid[0], mid[1], mid[2] + above], push: [0, 0] }
  if (Array.isArray(from)) {
    if (from.length !== 3 || from.some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new KultureError("bad_params", "`from` es un punto [x, y, z] o un objeto.", { path: "from", received: from })
    return { at: from as Vec3, push: [0, 0] }
  }
  if (typeof from !== "string") throw new KultureError("bad_params", "`from` es un punto [x, y, z] o un objeto.", { path: "from", received: from })
  const root = tx.obj(from), P: Vec3[] = []
  for (const o of [root, ...descendants(tx.state, root.id)]) if (o.kind === "mesh" && o.mesh?.nf && isShown(tx.state, o) && !o.tags.includes(LIQUID)) { const m = evaluatedMesh(o), W = worldMatrix(tx.state, o); for (let v = 0; v < m.nv; v++) P.push(m4.point(W, m.vert(v))) }
  if (!P.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path: "from" })
  const c = P.reduce((s, q) => v3.add(s, v3.scale(q, 1 / P.length)), [0, 0, 0] as Vec3), way = v3.norm([mid[0] - c[0], mid[1] - c[1], 0]), tip = P.reduce((a, b) => (v3.dot(v3.sub(b, c), way) > v3.dot(v3.sub(a, c), way) ? b : a))
  if (v3.len([mid[0] - c[0], mid[1] - c[1], 0]) < 1e-6) return { at: [tip[0], tip[1], Math.min(...P.map((q) => q[2]))], push: [0, 0] }
  return { at: [tip[0] + way[0] * 0.004, tip[1] + way[1] * 0.004, tip[2] - 0.002], push: [way[0] * 0.12, way[1] * 0.12] }
}
/** Lo que se ve y pilla dentro de la caja: contra eso choca el líquido. */
function wallsIn(tx: Tx, box: Box): Obj[] {
  return [...tx.objects.values()].filter((o) => {
    if (o.kind !== "mesh" || !o.mesh?.nf || !isShown(tx.state, o) || o.tags.includes(LIQUID)) return false
    const b = worldBox(tx.state, o)
    return [0, 1, 2].every((c) => b.min[c] < box.max[c] && b.max[c] > box.min[c])
  })
}
/** Lo primero que hay debajo de un punto; si no hay nada, el suelo. */
export function floorUnder(tx: Pick<Tx, "objects" | "state">, at: Vec3, but: ReadonlySet<string> = new Set()): number {
  let z = Math.min(0, at[2] - 0.1)
  for (const o of tx.objects.values()) { if (o.kind !== "mesh" || !o.mesh?.nf || !isShown(tx.state, o) || but.has(o.id)) continue; const b = worldBox(tx.state, o); if (at[0] > b.min[0] && at[0] < b.max[0] && at[1] > b.min[1] && at[1] < b.max[1] && b.max[2] < at[2]) z = Math.max(z, b.max[2]) }
  return z
}
