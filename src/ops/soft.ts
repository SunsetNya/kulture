// Cosas blandas que caen: gelatina, goma, espuma, masa. Lo que se ve es la malla de siempre, que se aplasta, bota y tiembla. Con `record`
// queda la caída entera: el sitio y el giro, como un movimiento, y lo que cambia de forma, en unas pocas formas clave.

import { forcesFor } from "../core/force.ts"
import { type Mat4, type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import type { Morph } from "../core/morph.ts"
import type { Motion, Track } from "../core/motion.ts"
import { without } from "../rig/cut.ts"
import { timeLength } from "../core/time.ts"
import { trianglesOf } from "../mesh/mesh.ts"
import { buildCollider } from "../cloth/collider.ts"
import { pathOf } from "../physics/record.ts"
import { Probe } from "../query/probe.ts"
import { type Quat, qconj, qrot } from "../rig/rig.ts"
import { fewShapes, turnOf } from "../soft/film.ts"
import type { Soft, SoftJob } from "../soft/solver.ts"
import { SOFTS } from "../soft/stuffs.ts"
import { FALL, type View, busyUntil, carry, densities, each, falling, family, movingBy, needsRigidParent, release, topmost, viewAt } from "./physics.ts"
import { lazily } from "../core/lazy.ts"

const solver = lazily(import.meta.url)<typeof import("../soft/solver.ts")>("../soft/solver.ts")

/** Las formas de una grabación llevan delante esta marca y el nombre: no son gestos que nadie vaya a pedir. */
export const markOf = (name: string): string => `~${name} `
/** Un movimiento sin lo que grabó una orden con ese nombre, y las formas que ya no son de nadie. */
export function withoutFilm(o: Obj, name: string): Pick<Obj, "motion" | "morphs"> {
  const mark = markOf(name), { plays: played, ...others } = o.motion ?? {}, plays = played && without(played, name), motion: Motion | undefined = o.motion && {
    // Sin nada sonando es como no haber puesto nunca nada; pero lo que ya estaba vacío a propósito sigue así
    ...others, ...(plays && (plays.length || !played!.length) ? { plays } : {}), ...(o.motion.moves ? { moves: o.motion.moves.filter((m) => m.part !== name && m.name !== name) } : {}),
    ...(o.motion.clips ? { clips: Object.fromEntries(Object.entries(o.motion.clips).filter(([k]) => k !== name || !o.motion!.plays?.some((p) => p.part === name && p.clip === k))) } : {}),
  }
  const keys = o.morphs && Object.fromEntries(Object.entries(o.morphs.keys).filter(([k]) => !k.startsWith(mark)))
  return { motion, morphs: o.morphs && keys && Object.keys(keys).length ? { ...o.morphs, keys } : keys ? undefined : o.morphs }
}

/**
 * Guarda una película de la forma de una malla: `frames`, dónde está cada vértice en cada fotograma, en su espacio; el primero es la malla
 * como está. `loop`: se repite. Devuelve cuántas formas han hecho falta y lo más que se aparta un vértice.
 */
export function playShapes(tx: Tx, id: string, { name, start, fps, frames, near, loop = false }: { name: string; start: number; fps: number; frames: readonly Float64Array[]; near: number; loop?: boolean }): { shapes: number; off: number } {
  const o = tx.obj(id), { shapes, weights, off } = fewShapes(frames, near), mark = markOf(name), tidy = 10 ** Math.max(3, Math.ceil(-Math.log10(near)) + 1), round = (v: number): number => Math.round(v * tidy) / tidy || 0
  if (!shapes.length) return { shapes: 0, off }
  const keys: { [k: string]: Morph } = { ...o.morphs?.keys }, tracks: { [k: string]: Track } = {}, t = frames.map((_, i) => r3(i / fps))
  shapes.forEach((S, k) => {
    const at: number[] = [], d: number[] = []
    for (let v = 0; v < S.length / 3; v++) { const p = [round(S[v * 3]), round(S[v * 3 + 1]), round(S[v * 3 + 2])]; if (p[0] || p[1] || p[2]) at.push(v), d.push(...p) }
    keys[`${mark}${k + 1}`] = { at, d }
    tracks[`morphs.${mark}${k + 1}`] = { t, v: weights[k].map((x) => Math.round(x * 1e5) / 1e5), ease: "linear" }
  })
  const duration = (frames.length - 1) / fps, { motion } = o
  tx.update(id, {
    morphs: { mesh: o.morphs?.mesh ?? o.mesh!, keys, on: o.morphs?.on ?? {} },
    motion: { ...motion, clips: { ...motion?.clips, [name]: { duration, loop, tracks } }, plays: [...(motion?.plays ?? []), { clip: name, part: name, start, ...(loop ? {} : { end: start + duration, hold: true }) }] },
  })
  return { shapes: shapes.length, off }
}

/** Dónde acaba dentro y dónde fuera: desde un punto se sale por la cara de detrás de algo. Se mira hacia tres lados y gana la mayoría. */
function insideOf(o: Obj, W: Mat4): (p: Vec3) => boolean {
  const t = trianglesOf(evaluatedMesh(o), 0), probe = new Probe(t.positions, t.normals, W), ways: Vec3[] = [[0.13, 0.05, 1], [1, 0.11, -0.07], [-0.09, 1, 0.12]].map((v) => v3.norm(v as Vec3))
  return (p) => ways.reduce((n, d) => { const hit = probe.cast(p, d); return n + (hit && v3.dot(hit.normal, d) > 0 ? 1 : 0) }, 0) >= 2
}
/** Puntos repartidos por la superficie, a `gap` unos de otros, además de los vértices. */
function between(o: Obj, W: Mat4, gap: number): Float64Array {
  const { positions: P, triFace } = trianglesOf(evaluatedMesh(o), 0), out: number[] = []
  for (let t = 0; t < triFace.length; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => m4.point(W, [P[t * 9 + k * 3], P[t * 9 + k * 3 + 1], P[t * 9 + k * 3 + 2]])), n = Math.min(40, Math.ceil(Math.max(v3.dist(a, b), v3.dist(b, c), v3.dist(c, a)) / gap))
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) if ((i || j) && i !== n && j !== n) out.push(...[0, 1, 2].map((k) => a[k] + ((b[k] - a[k]) * i + (c[k] - a[k]) * j) / n))
  }
  return Float64Array.from(out)
}
/** Los cubos por lado: ocho, o más si es largo y fino, para que haya al menos tres de grueso. */
const cubes = (size: Vec3): number => Math.round(Math.min(22, Math.max(8, (3 * Math.max(...size)) / Math.max(1e-6, Math.min(...size)))))
const kinds = Object.entries(SOFTS).map(([k, v]) => `${k} (${v.does})`).join("; ")

defineOp({
  name: "soft.drop",
  label: "Dejar caer algo blando",
  summary: `Deja caer una cosa blanda: se aplasta, bota, tiembla y se amolda a lo que tenga debajo. ${kinds}. Vale con cualquier malla que encierre algo. Con \`record\` se ve caer en la escena; sin él, se queda como acaba. Varias caen a la vez y se empujan y se aplastan entre ellas; una puede ser dura (hard): una bola de bolos en un cojín. Si todo es duro, object.drop.`,
  params: {
    target: S.refs("Qué cae: una malla o varias."),
    like: S.any(`De qué es: ${kinds}. Con varias, de cada una: { cojin: "marshmallow", bola: "hard" }.`, { default: "jelly" }),
    give: S.num("Cuánto se aplasta por su propio peso, en partes de su alto: 0.02 firme, 0.1 un flan, 0.3 casi líquido.", { optional: true, min: 0.001, max: 0.5 }),
    friction: S.num("Rozamiento.", { optional: true, min: 0, max: 3 }),
    push: S.any("Empujón de salida en m/s: [x, y, z], o a cada una el suyo: { bola: [2, 0, 0] }.", { optional: true }), spin: S.any("Giro de salida en grados por segundo alrededor de [x, y, z]; o { pieza: [x, y, z] }.", { optional: true }),
    density: S.any("Lo que pesa cada una para su tamaño, comparado con las demás: { bola: 8 }.", { optional: true }),
    against: S.refs("Con qué choca, además del suelo. Por defecto, con todo lo visible.", { optional: true }),
    seconds: S.num("Segundos como mucho. Acaba antes si se para.", { default: 4, min: 0.1, max: 20 }),
    record: S.bool("Guarda la caída como animación, desde el segundo `start`; en el documento sigue donde estaba.", { default: false }),
    start: S.num("Con record: en qué segundo empieza. Por defecto, cuando acabe lo que ya se moviera.", { optional: true, min: 0 }),
    detail: S.int("Cubos en los que se parte su lado mayor para calcularla. Más, más fiel y más lento.", { optional: true, min: 3, max: 30 }),
    name: S.str("Con record: nombre de la caída. Repetirlo la cambia; anim.delete { move } la quita.", { default: FALL }),
  },
  examples: [{ target: "flan", record: true, start: 0.5 }, { target: "pelota", like: "rubber", push: [1, 0, 0], record: true }, { target: "almohada", like: "marshmallow" }, { target: ["cojin", "bola"], like: { cojin: "marshmallow", bola: "hard" }, density: { bola: 6 }, record: true }],
  run(tx, p) {
    const film = p.record || p.start !== undefined, FPS = 48, kindOf = likes(p.like), pushOf = each(p.push, "push"), spinOf = each(p.spin, "spin"), heavy = densities(p.density)
    const softOf = (id: string): Soft => { const base = SOFTS[kindOf(id, ids)]; return { ...base, give: base.give && (p.give ?? base.give), friction: p.friction ?? base.friction } }
    if (film) for (const o of topmost(tx, p.target)) tx.update(o.id, withoutFilm(o, p.name))
    const roots = topmost(tx, p.target), ids = roots.map((o) => o.id), start = film ? (p.start ?? Math.max(0, ...roots.map(busyUntil))) : 0
    if (roots.length > 12) throw new KultureError("bad_params", `Son ${roots.length} piezas blandas (máximo 12).`, { path: "target" })
    for (const o of roots) {
      if (o.kind !== "mesh" || !o.mesh?.nf) throw new KultureError("wrong_kind", `"${o.id}" no es una malla.`, { path: "target", hint: "Un grupo entero no: une sus piezas con object.join, o di cuál." })
      if (o.skin) throw new KultureError("unsupported", `"${o.id}" va vinculada a un esqueleto: no puede caer por su cuenta.`, { path: "target" })
      if (o.component) tx.warnings.push(`"${o.id}" es un componente vivo: si se rehace, pierde la caída.`)
    }
    const hands = film ? roots.flatMap((o) => release(tx, o, start)) : [], lowest = (o: Obj): number => worldBox(tx.state, o).min[2], out: object[] = [], moving = family(tx, roots)
    let end = start
    const at: View = film ? viewAt(tx, start) : tx, skip = new Set([...moving, ...family(at, hands.map((id) => at.obj(id)))]), chosen = p.against && family(at, p.against.map((id: string) => tx.obj(id)))
    const still = [...at.objects.values()].filter((x) => x.kind === "mesh" && x.mesh?.nf && !skip.has(x.id) && (chosen ? chosen.has(x.id) : isShown(at.state, x) && !x.tags.includes("strands"))), ground = at.scene.floorHeight ?? still.reduce((z, x) => Math.min(z, worldBox(at.state, x).min[2]), 0)
    const cast = [...roots].sort((a, b) => lowest(a) - lowest(b)).map((root) => {
      const o = at.obj(root.id), W = worldMatrix(at.state, o), box = worldBox(at.state, o), size = v3.sub(box.max, box.min), mesh = o.mesh!, soft = softOf(root.id), push = pushOf(root.id, ids)
      needsRigidParent(at, o)
      if (soft.give) {
        let edge = 0
        for (const key of mesh.edges().keys()) { const [a, b] = mesh.edgeFromKey(key); edge = Math.max(edge, v3.dist(m4.point(W, mesh.vert(a)), m4.point(W, mesh.vert(b)))) }
        if (edge > Math.max(...size) / 2.5) tx.warnings.push(`"${root.id}" tiene caras tan grandes que no se verá doblarse: pártelas antes con mesh.refine { target: "${root.id}", size: ${r3(Math.max(...size) / 10)} }.`)
      }
      const forces = forcesFor(tx.state, root.id, start, p.seconds)
      const verts = new Float64Array(mesh.nv * 3), side = Math.max(0.3, 2 * Math.max(...size)) + v3.len(push) * p.seconds, near = still.filter((x) => { const b = worldBox(at.state, x); return [0, 1].every((k) => b.min[k] <= box.max[k] + side && b.max[k] >= box.min[k] - side) && b.min[2] <= box.max[2] + 0.5 * side })
      for (let v = 0; v < mesh.nv; v++) verts.set(m4.point(W, mesh.vert(v)), v * 3)
      const cubed = p.detail ?? cubes(size), job: SoftJob = { verts, more: between(o, W, Math.max(...size) / cubed / 2), inside: insideOf(o, W), soft, collider: buildCollider(near.map((x) => ({ mesh: evaluatedMesh(x), world: worldMatrix(at.state, x) }))), ground, gravity: 9.81, ...(forces ? { forces } : {}), v: push, w: v3.scale(spinOf(root.id, ids), Math.PI / 180), seconds: p.seconds, fps: FPS, detail: cubed, density: heavy(root.id, ids), skin: roots.length > 1 ? buildCollider([{ mesh: evaluatedMesh(o), world: W }]) : null }
      return { root, o, W, size, mesh, verts, job }
    }), results = solver().squashAll(cast.map((c) => c.job))
    for (const [k, { root, o, W, size, mesh, verts }] of cast.entries()) {
      const r = results[k]
      if (r.frames.some((f) => !Number.isFinite(f[0]))) throw new KultureError("internal", "La simulación se ha desbocado y no se ha guardado nada.", { hint: "Prueba con menos `give` o más `detail`." })
      // Lo que hace entera (irse y girar) y lo que cambia de forma, por separado
      const mean = (f: Float64Array): Vec3 => { const c: Vec3 = [0, 0, 0]; for (let i = 0; i < f.length; i++) c[i % 3] += f[i]; return v3.scale(c, 3 / f.length) }, c0 = mean(verts), back = m4.invert(W), notes: number[] = [], local: Float64Array[] = []
      let q: Quat = [0, 0, 0, 1]
      r.frames.forEach((f, k) => {
        const c = mean(f)
        q = turnOf(verts, f, c0, c, q)
        notes.push(k / FPS, ...c, ...q)
        const own = new Float64Array(f.length), qi = qconj(q)
        for (let i = 0; i < f.length; i += 3) own.set(m4.point(back, v3.add(c0, qrot(qi, [f[i] - c[0], f[i + 1] - c[1], f[i + 2] - c[2]]))), i)
        local.push(own)
      })
      const scale = v3.len(m4.dir(W, [1, 0, 0])), last = notes.length - 8, c1: Vec3 = [notes[last + 1], notes[last + 2], notes[last + 3]], turn = m4.mul(m4.translation(c1), m4.mul(turned(q), m4.translation(v3.scale(c0, -1)))), done = mesh.withPositions([...local[local.length - 1]])
      const b0 = r.frames[r.frames.length - 1].reduce((b, v, i) => { b[i % 3] = Math.min(b[i % 3], v); b[3 + (i % 3)] = Math.max(b[3 + (i % 3)], v); return b }, [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]), info = { id: root.id, squashed: Math.round(r.squash * 100) / 100, size: rv([b0[3] - b0[0], b0[4] - b0[1], b0[5] - b0[2]]), still: r.still }
      if (!film) {
        tx.setMesh(root.id, done)
        carry(tx, tx.obj(root.id), turn)
        out.push(info)
        continue
      }
      const long = Math.max(...size), move = falling(at, o, c0, pathOf(notes, long, Infinity), p.name, start), own = tx.obj(root.id), tolerance = Math.min(1e-3, 0.004 * long)
      if (move.end > move.start) tx.update(own.id, { motion: { ...own.motion, moves: [...(own.motion?.moves ?? []), { ...move, part: p.name }] } })
      const kept = playShapes(tx, root.id, { name: p.name, start, fps: FPS, frames: local, near: tolerance / Math.max(1e-9, scale) }), stops = start + (r.frames.length - 1) / FPS
      end = Math.max(end, stops)
      if (kept.off * scale > 4 * tolerance) tx.warnings.push(`"${root.id}" se mueve tanto que la película se aparta hasta ${r3(kept.off * scale * 1000)} mm de lo calculado.`)
      out.push({ ...info, shapes: kept.shapes, stops: r3(stops) })
    }
    const restless = out.filter((x) => !(x as { still: boolean }).still).length
    if (restless && p.seconds < 20) tx.warnings.push(`Aún temblaba al acabar: sube \`seconds\` (${r3(p.seconds)} ahora) si se nota.`)
    if (film) for (const id of movingBy(tx, new Set([...moving, ...hands]), start, end)) tx.warnings.push(`"${id}" se mueve mientras cae lo demás: choca con él donde está en el segundo ${r3(start)}.`)
    tx.focus(roots[roots.length - 1].id)
    return { ...(film ? { name: p.name, start: r3(start), end: r3(end), sceneLength: r3(timeLength(tx.state)) } : {}), pieces: out }
  },
})

/** De qué es cada una. */
function likes(v: unknown): (id: string, all: readonly string[]) => string {
  const names = Object.keys(SOFTS), check = (x: unknown): string => { if (typeof x === "string" && x in SOFTS) return x; throw new KultureError("bad_params", `No hay nada blando que se llame ${JSON.stringify(x)}.`, { path: "like", received: v, hint: `Son: ${names.join(", ")}.${typeof x === "string" ? suggest(x, names) : ""}` }) }
  if (typeof v !== "object" || v === null) { const one = check(v); return () => one }
  const map = v as Record<string, unknown>
  for (const x of Object.values(map)) check(x)
  return (id, all) => {
    const odd = Object.keys(map).find((k) => !all.includes(k))
    if (odd !== undefined) throw new KultureError("bad_params", `En \`like\`, "${odd}" no es de lo que cae.`, { path: "like", hint: `Caen: ${all.join(", ")}.` })
    return (map[id] as string | undefined) ?? "jelly"
  }
}

/** Un giro como matriz. */
function turned([x, y, z, w]: Quat): Mat4 {
  return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1]
}
