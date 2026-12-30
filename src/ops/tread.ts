// Huellas: lo que pasa por encima de un suelo blando lo deja hundido, y se ve hundirse a la vez que pasa.

import { type Mat4, m4, r3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { descendants, evaluatedMesh, worldMatrix } from "../core/doc.ts"
import type { Morph } from "../core/morph.ts"
import type { Track } from "../core/motion.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { skinnedBy } from "../rig/bind.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { refine } from "../mesh/refine.ts"
import { BEDS, type Bed, type Step, Tread, fan } from "../mesh/tread.ts"
import { markOf, withoutFilm } from "./soft.ts"

const FPS = 30, MOST = 160, MAX_FACES = 600_000
/** Los puntos de una malla en el mundo. */
function placed(m: PolyMesh, W: Mat4): Float64Array {
  const { P } = m, out = new Float64Array(P.length)
  for (let i = 0; i < P.length; i += 3) { const x = P[i], y = P[i + 1], z = P[i + 2]; out[i] = W[0] * x + W[4] * y + W[8] * z + W[12]; out[i + 1] = W[1] * x + W[5] * y + W[9] * z + W[13]; out[i + 2] = W[2] * x + W[6] * y + W[10] * z + W[14] }
  return out
}
const kinds = Object.entries(BEDS).map(([k, v]) => `${k} (${v.does})`).join("; ")

defineOp({
  name: "mesh.tread",
  label: "Dejar huellas",
  summary: "Un suelo blando se hunde donde lo pisan, y a la vez que lo pisan: las pisadas de alguien que anda, las rodadas de un coche, el surco de un trineo, el hoyo de una pelota que cae. Mira lo que hacen en la escena, así que va después de animarlos; si cambian, se repite. Parte la malla solo por donde pasan. Para que lo pisado tenga otro color (nieve apretada, barro mojado), una capa del material con { mask: { mark: \"huellas\" } }.",
  params: {
    target: S.ref("El suelo: una malla."),
    by: S.refs("Quién lo pisa: personajes, ruedas, pelotas…"),
    like: S.str(`Qué es: ${kinds}.`, { default: "snow" }),
    depth: S.num("Lo que se hunde, en metros. Por defecto, según lo que sea.", { optional: true, min: 0.001, max: 1 }),
    rim: S.num("Lo que sube el borde, en partes de lo hondo. 0, nada.", { optional: true, min: 0, max: 2 }),
    raise: S.bool("Sube el suelo lo que haga falta para que los pies se metan `depth` en él: quien anda, anda por encima. false, se queda donde está y solo se hunde donde algo ya se mete.", { default: true }),
    start: S.num("Desde qué segundo mira.", { default: 0, min: 0 }),
    end: S.num("Hasta cuál. Por defecto, lo que dure la escena.", { optional: true, min: 0 }),
    detail: S.num("Lado de los triángulos en lo pisado, en metros. Por defecto, según lo hondo.", { optional: true, min: 0.002, max: 0.5 }),
    name: S.str("Nombre de las huellas y de su marca. Repetirlo las rehace; anim.delete { move } las quita.", { default: "huellas" }),
  },
  examples: [{ target: "nieve", by: ["ana"] }, { target: "playa", by: ["ana", "perro"], like: "sand", depth: 0.015 }, { target: "camino", by: ["rueda.del", "rueda.tras"], like: "mud", rim: 0.8 }],
  run(tx, p) {
    const kind = BEDS[p.like]
    if (!kind) throw new KultureError("bad_params", `No sé pisar «${p.like}».${suggest(p.like, Object.keys(BEDS))}`, { path: "like", hint: `Hay: ${kinds}.` })
    const o0 = tx.meshObj(p.target)
    if (o0.skin) throw new KultureError("unsupported", `"${o0.id}" va vinculada a un esqueleto: no puede hacer de suelo.`, { path: "target" })
    tx.update(o0.id, withoutFilm(o0, p.name))
    const bed: Bed = { ...kind, depth: p.depth ?? kind.depth, rim: p.rim ?? kind.rim }, end = Math.max(p.start, p.end ?? timeLength(tx.state)), W = worldMatrix(tx.state, tx.obj(o0.id)), back = m4.invert(W), base = tx.obj(o0.id).mesh!, ground = placed(base, W), detail = p.detail ?? Math.min(0.03, Math.max(0.005, 0.2 * bed.depth))
    // Quién pisa: cada uno con lo que cuelga de él y lo que lleva puesto
    const who = [...new Set((p.by as string[]).flatMap((id) => [id, ...descendants(tx.state, id).map((d) => d.id)]).flatMap((id) => [id, ...skinnedBy(tx.state, id).map((s) => s.id)]))].filter((id) => id !== o0.id && tx.obj(id).kind === "mesh" && tx.obj(id).mesh?.nf)
    if (!who.length) throw new KultureError("bad_params", "Nadie de `by` tiene cuerpo con el que pisar.", { path: "by" })
    let top = -Infinity
    for (let i = 2; i < ground.length; i += 3) top = Math.max(top, ground[i])
    const sand = new Tread(ground, fan(base), Math.max(0.003, 0.7 * detail)), fans = new Map<Int32Array, Int32Array>(), before = new Map<string, Float64Array>(), count = Math.max(1, Math.round((end - p.start) * FPS) + 1)
    if (count > 36_000) throw new KultureError("bad_params", `Son ${Math.round(end - p.start)} segundos: demasiado para mirarlos todos.`, { path: "end", hint: "Di `start` y `end`." })
    let steps: Step[] = []
    for (let k = 0; k < count; k++) {
      const t = p.start + k / FPS, s = stateAtTime(tx.state, t), hit = new Map<number, number>()
      for (const id of who) {
        const x = s.objects.get(id)!
        if (x.visible === false) continue
        const m = evaluatedMesh(x), at = worldMatrix(s, x)
        let F = fans.get(m.FV)
        if (!F) fans.set(m.FV, (F = fan(m)))
        const now = placed(m, at), old = before.get(id)
        sand.pass(now, F, bed.depth, top + bed.depth, hit, old?.length === now.length ? old : undefined, 0.35 / FPS)
        before.set(id, now)
      }
      if (hit.size) steps.push({ t, cells: Float64Array.from(hit.keys()), low: Float32Array.from(hit.values()) })
    }
    if (!steps.length) throw new KultureError("bad_params", `Nadie llega a pisar "${o0.id}" entre el segundo ${r3(p.start)} y el ${r3(end)}.`, { path: "by", hint: "Las huellas miran lo que ya está animado: primero que ande (anim.goto, anim.walk, object.drop { record })." })
    const raise = p.raise ? Math.max(0, bed.depth - Math.max(0, sand.sunk())) : 0
    // Demasiados ratos sueltos (una rueda que no para): se juntan de dos en dos
    while (steps.length > MOST) steps = steps.flatMap((a, i) => { if (i % 2) return []; const b = steps[i + 1]; return b ? [{ t: b.t, cells: Float64Array.from([...a.cells, ...b.cells]), low: Float32Array.from([...a.low, ...b.low]) }] : [a] })

    // La malla, fina solo donde se pisa, de grande a pequeño
    const reach = 1.65 * bed.wide + 2 * sand.cell, scale = Math.cbrt(Math.abs(m4.det3(W))), block = Math.max(detail, reach / 3), wide = Math.ceil(reach / block), hash = (x: number, y: number): number => (y + (1 << 20)) * (1 << 21) + x + (1 << 20), apart = (k: number): readonly [number, number] => { const y = Math.floor(k / (1 << 21)) - (1 << 20); return [k - (y + (1 << 20)) * (1 << 21) - (1 << 20), y] }
    /** Los cuadros del suelo que toca lo pisado en un rato, con lo de alrededor. */
    const reached = (cells: Float64Array): Set<number> => { const own = new Set<number>(), out = new Set<number>(); for (const k of cells) { const [x, y] = apart(k); own.add(hash(Math.floor((x * sand.cell) / block), Math.floor((y * sand.cell) / block))) } for (const k of own) { const [x, y] = apart(k); for (let j = -wide; j <= wide; j++) for (let i = -wide; i <= wide; i++) out.add(hash(x + i, y + j)) } return out }
    const zones = steps.map((s) => reached(s.cells)), hot = new Set(zones.flatMap((z) => [...z])), blocks = [...hot].map(apart)
    let mesh = base, stopped = false
    const size0 = mesh.bbox(), long = Math.max(size0.max[0] - size0.min[0], size0.max[1] - size0.min[1]) * scale
    for (let s = Math.max(detail, long / 2); ; s = Math.max(detail, s / 2)) {
      const P = placed(mesh, W), mask = new Uint8Array(mesh.nf)
      for (let f = 0; f < mesh.nf; f++) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (let k = mesh.FO[f]; k < mesh.FO[f + 1]; k++) { const v = mesh.FV[k] * 3; x0 = Math.min(x0, P[v]); x1 = Math.max(x1, P[v]); y0 = Math.min(y0, P[v + 1]); y1 = Math.max(y1, P[v + 1]) }
        const a = Math.floor(x0 / block), b = Math.floor(x1 / block), c = Math.floor(y0 / block), d = Math.floor(y1 / block)
        if ((b - a + 1) * (d - c + 1) > blocks.length) mask[f] = blocks.some(([x, y]) => x >= a && x <= b && y >= c && y <= d) ? 1 : 0
        else for (let y = c; y <= d && !mask[f]; y++) for (let x = a; x <= b; x++) if (hot.has(hash(x, y))) { mask[f] = 1; break }
      }
      const r = refine(mesh, s / scale, { mask, maxFaces: MAX_FACES })
      mesh = r.mesh
      stopped ||= r.stopped
      if (s <= detail || stopped) break
    }
    if (mesh !== base) tx.setMesh(o0.id, mesh)
    if (stopped) tx.warnings.push(`"${o0.id}" se quedó en ${mesh.nf} caras, el máximo: las huellas salen menos finas. Con \`detail\` más grande o en menos rato, bien.`)

    // Lo que baja cada punto en cada rato
    const P = placed(mesh, W), near = new Map<number, number[]>()
    for (let v = 0; v < mesh.nv; v++) { const k = hash(Math.floor(P[v * 3] / block), Math.floor(P[v * 3 + 1] / block)); if (!hot.has(k)) continue; const l = near.get(k); if (l) l.push(v); else near.set(k, [v]) }
    const was = new Float32Array(mesh.nv), mark = markOf(p.name), first = steps[0].t, keys: { [k: string]: Morph } = { ...tx.obj(o0.id).morphs?.keys }, tracks: { [k: string]: Track } = {}, on: { [k: string]: number } = { ...tx.obj(o0.id).morphs?.on }, from = m4.dir(back, [0, 0, 1]), alone = count === 1
    let n = 0, deepest = 0
    steps.forEach((s, i) => {
      sand.press(s, raise)
      // Por trozos de un metro o así: de cada uno se trae a mano lo hundido
      const groups = new Map<number, number[]>(), at: number[] = [], d: number[] = []
      for (const k of zones[i]) { const [x, y] = apart(k), g = hash(x >> 5, y >> 5), l = groups.get(g); if (l) l.push(k); else groups.set(g, [k]) }
      for (const around of groups.values()) {
        const inside: number[] = []
        for (const k of around) for (const v of near.get(k) ?? []) inside.push(v)
        if (!inside.length) continue
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const v of inside) { x0 = Math.min(x0, P[v * 3]); x1 = Math.max(x1, P[v * 3]); y0 = Math.min(y0, P[v * 3 + 1]); y1 = Math.max(y1, P[v * 3 + 1]) }
        sand.look(x0, y0, x1, y1, reach + bed.depth)
        for (const v of inside) {
          const z = sand.drop(P[v * 3], P[v * 3 + 1], bed), more = z - was[v]
          if (Math.abs(more) < 1e-4) continue
          was[v] = z
          deepest = Math.min(deepest, z)
          at.push(v)
          d.push(Number((more * from[0]).toPrecision(4)), Number((more * from[1]).toPrecision(4)), Number((more * from[2]).toPrecision(4)))
        }
      }
      if (!at.length) return
      const key = `${mark}${++n}`, b = r3(s.t - first + 1 / FPS), a = r3(Math.max(0, (i ? steps[i - 1].t : s.t - 1 / FPS) - first + 1 / FPS, b - 2 / FPS))
      keys[key] = { at, d }
      if (alone) on[key] = 1
      else tracks[`morphs.${key}`] = { t: [a, Math.max(b, a + 0.001)], v: [0, 1], ease: "linear" }
    })
    const o = tx.obj(o0.id), start = Math.max(0, first - 1 / FPS), duration = r3(Math.max(0.1, steps.at(-1)!.t - first + 2 / FPS))
    tx.update(o.id, {
      morphs: { mesh: o.morphs?.mesh ?? o.mesh!, keys, on },
      ...(raise > 1e-5 ? { t: [o.t[0], o.t[1], o.t[2] + raise] as const } : {}),
      ...(alone ? {} : { motion: { ...o.motion, clips: { ...o.motion?.clips, [p.name]: { duration, loop: false, tracks } }, plays: [...(o.motion?.plays ?? []), { clip: p.name, part: p.name, start, end: start + duration, hold: true }] } }),
    })
    tx.focus(o.id)
    return { id: o.id, verts: mesh.nv, faces: mesh.nf, prints: n, from: r3(first), to: r3(steps.at(-1)!.t), depth: r3(-deepest), ...(raise > 1e-5 ? { raised: r3(raise) } : {}), mark: p.name }
  },
})
