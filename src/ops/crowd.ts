// Multitudes: de uno o varios personajes, los que hagan falta, cada uno a lo suyo y sin chocar.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, descendants, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { partOf, placesAt } from "../core/time.ts"
import { rnd } from "../mesh/scatter.ts"
import { nextRev } from "../core/doc.ts"
import { type Route, STEP, type Spot2, type Walker, crowd, simpler } from "../rig/crowd.ts"
import { skinnedBy } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { legLong } from "../rig/plant.ts"
import { tall } from "../rig/rig.ts"

/** Segundos que llevan andando cuando empieza a verse: nadie arranca a la vez. */
const ALREADY = 1.6
type Zone = { lo: Spot2; hi: Spot2 }
function zoneOf(tx: Tx, v: unknown, path: string): Zone {
  if (typeof v === "string") { const b = worldBox(tx.state, tx.obj(v)); return { lo: [b.min[0], b.min[1]], hi: [b.max[0], b.max[1]] } }
  const q = v as number[][]
  if (!(Array.isArray(q) && q.length === 2 && q.every((p) => Array.isArray(p) && p.length >= 2 && p.every((x) => typeof x === "number" && Number.isFinite(x))))) throw new KultureError("bad_params", `\`${path}\` son dos esquinas en el suelo, [[x, y], [x, y]], o un objeto.`, { path, received: v, example: { op: "anim.crowd", target: "ana", area: [[-4, -6], [4, 6]] } })
  return { lo: [Math.min(q[0][0], q[1][0]), Math.min(q[0][1], q[1][1])], hi: [Math.max(q[0][0], q[1][0]), Math.max(q[0][1], q[1][1])] }
}

defineOp({
  name: "anim.crowd",
  label: "Llenar de gente",
  summary: "De un personaje (o de varios) saca los que hagan falta y los pone a andar por un sitio, cada uno a su paso, a lo suyo y apartándose a tiempo de los demás y de lo que haya en medio. Cuando empieza la escena ya van andando. Con `to`, todos van de un lado a otro; sin él, van y vienen. `dress` les cambia la ropa de color.",
  params: {
    target: S.refs("Esqueletos que hacen de modelo; ellos también andan."),
    count: S.int("Cuántos en total.", { default: 20, min: 2, max: 300 }),
    area: S.any("Por dónde andan: dos esquinas en el suelo, [[x, y], [x, y]], o un objeto (lo que ocupa). Con `to`, de dónde salen."),
    to: S.any("A dónde van, si van todos hacia el mismo lado: otras dos esquinas, u otro objeto. Al llegar se quedan.", { optional: true }),
    seconds: S.num("Cuánto dura.", { default: 10, min: 1, max: 120 }),
    speed: S.num("A cuántos m/s, de media. Por defecto, lo cómodo para sus piernas. Cada uno va hasta un 15 % más deprisa o más despacio.", { optional: true, min: 0.05, max: 20 }),
    gap: S.num("Sitio que quiere cada uno a su alrededor, en metros. Por defecto, según su cuerpo.", { optional: true, min: 0.05, max: 5 }),
    vary: S.num("Cuánto cambian de estatura, en partes: 0.06, un 6 % arriba o abajo.", { default: 0.05, min: 0, max: 0.5 }),
    dress: S.any("Colores por pieza: { abrigo: [\"#b0402c\", \"#2f5d8a\"], pantalon: […] }. A cada uno le toca uno.", { optional: true }),
    seed: S.int("Otra semilla, otra gente.", { default: 1, min: 0, max: 1e6 }),
    name: S.str("Nombre de la multitud. Repetirlo la rehace entera.", { default: "gente" }),
  },
  examples: [{ target: "ana", count: 24, area: [[-5, -8], [5, 8]], dress: { abrigo: ["#b0402c", "#2f5d8a", "#5b6b3a", "#d8cdb8"] } }, { target: ["ana", "luis"], count: 40, area: [[-8, -3], [-6, 3]], to: [[6, -3], [8, 3]], seconds: 12 }],
  run(tx, p) {
    const tag = `crowd:${p.name}`, models = (p.target as string[]).map((id) => tx.obj(id)), area = zoneOf(tx, p.area, "area"), goal = p.to === undefined ? null : zoneOf(tx, p.to, "to")
    for (const o of models) if (!o.rig || !bodyOf(o.rig)) throw new KultureError("wrong_kind", `"${o.id}" no es un personaje que sepa andar: hace falta un esqueleto con sus pies y su cabeza.`, { path: "target" })
    if (p.dress !== undefined && !(p.dress && typeof p.dress === "object" && !Array.isArray(p.dress) && Object.values(p.dress).every((l) => Array.isArray(l) && l.length && l.every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))))) throw new KultureError("bad_params", "`dress` son colores por pieza: { abrigo: [\"#b0402c\", \"#2f5d8a\"] }.", { path: "dress", received: p.dress })
    // La que hubiera con ese nombre se va; los modelos se quedan
    const old = [...tx.objects.values()].filter((o) => o.tags.includes(tag) && o.rig && !models.some((m) => m.id === o.id))
    if (old.length) runOp(tx, tx.state, { op: "object.delete", target: old.map((o) => o.id) }, "anim.crowd")
    const metre = (o: Obj): number => v3.len(m4.dir(worldMatrix(tx.state, o), [0, 0, 1])), usual = (o: Obj): number => p.speed ?? Math.sqrt(0.2 * 9.81 * legLong(o.rig!) * metre(o))
    let k = 0
    const dice = (): number => rnd(p.seed, ++k, 77), between = (a: number, b: number): number => a + (b - a) * dice()

    // Lo que hay en medio: lo que levanta un palmo y no pasa por encima de sus cabezas
    const mine = new Set(models.flatMap((m) => [m.id, ...descendants(tx.state, m.id).map((d) => d.id), ...skinnedBy(tx.state, m.id).map((s) => s.id)])), floor = models[0].t[2], high = Math.max(...models.map((m) => tall(m.rig!) * metre(m)))
    const blocks = [...tx.objects.values()].filter((o) => o.kind === "mesh" && o.mesh?.nf && !o.skin && !mine.has(o.id) && isShown(tx.state, o)).map((o) => worldBox(tx.state, o)).filter((b) => b.max[2] > floor + 0.12 * high && b.min[2] < floor + high).map((b) => ({ lo: [b.min[0], b.min[1]] as const, hi: [b.max[0], b.max[1]] as const })).filter((b) => !(b.lo[0] < Math.min(area.lo[0], goal?.lo[0] ?? Infinity) && b.lo[1] < Math.min(area.lo[1], goal?.lo[1] ?? Infinity) && b.hi[0] > Math.max(area.hi[0], goal?.hi[0] ?? -Infinity) && b.hi[1] > Math.max(area.hi[1], goal?.hi[1] ?? -Infinity)))
    const cast = Array.from({ length: p.count }, (_, i) => ({ model: models[i % models.length], size: i < models.length ? 1 : 1 + between(-p.vary, p.vary) })), wideOf = (c: (typeof cast)[0]): number => (p.gap !== undefined ? p.gap / 2 : 0.19 * tall(c.model.rig!) * metre(c.model) * c.size)
    /** Un sitio libre en una zona: lejos de los que ya hay y de lo que estorba. */
    const free = (z: Zone, taken: readonly Spot2[], room: number, wide: number): Spot2 | null => {
      let best: Spot2 | null = null, most = -Infinity
      for (let n = 0; n < 60; n++) {
        const q: Spot2 = [between(z.lo[0], z.hi[0]), between(z.lo[1], z.hi[1])], out = Math.min(Infinity, ...blocks.map((b) => Math.hypot(Math.max(b.lo[0] - q[0], 0, q[0] - b.hi[0]), Math.max(b.lo[1] - q[1], 0, q[1] - b.hi[1]))))
        if (out < 1.3 * wide) continue
        const d = Math.min(Infinity, ...taken.map((t) => Math.hypot(t[0] - q[0], t[1] - q[1])))
        if (d >= room) return q
        if (d > most) (most = d), (best = q)
      }
      return most > 2 * wide ? best : null
    }
    const starts: Spot2[] = [], ends: Spot2[] = [], walkers = cast.map((c): Walker => {
      const wide = wideOf(c), at = free(area, starts, 5 * wide, wide), to = goal ? free(goal, ends, 3 * wide, wide) : free(area, [], 0, wide)
      if (!at || !to) throw new KultureError("bad_params", `No caben ${p.count} ${!at ? "en `area`" : "en `to`"}: el ${starts.length + 1} ya no tiene sitio.`, { path: !at ? "area" : "to", hint: "Menos gente, un sitio más grande o `gap` más pequeño." })
      starts.push(at)
      ends.push(to)
      return { at, goal: to, speed: usual(c.model) * Math.sqrt(c.size) * between(0.85, 1.15), wide }
    }), total = p.seconds + ALREADY, tight = Math.min(...walkers.map((w) => w.wide))
    /** Lo más cerca que pasan, mirado cada décima. */
    const closest = (l: readonly Route[]): number => { let least = Infinity; for (let n = 0; n * STEP < total; n++) for (let a = 0; a < l.length; a++) for (let b = 0; b < a; b++) { const P = l[a].points, Q = l[b].points, x = P[Math.min(n, P.length - 1)], y = Q[Math.min(n, Q.length - 1)]; least = Math.min(least, Math.hypot(x[0] - y[0], x[1] - y[1])) } return least }
    // Si van y vienen, se prueba a dónde va cada uno unas cuantas veces, y se queda la vez que pasan más holgados
    let routes: Route[] = [], most = -1
    for (let n = 0; n < (goal ? 1 : 5) && most < 1.75 * tight; n++) {
      const now = crowd({ walkers, blocks, seconds: total + 1.5, next: goal ? null : (i) => { for (;;) { const q = free(area, [], 0, walkers[i].wide); if (q) return q } } }), d = closest(now)
      if (d > most) (most = d), (routes = now)
    }

    // Las copias, cada una andando por lo suyo. Se hacen primero todas: del modelo quieto
    const ids = cast.map((c, i) => {
      if (i < models.length) return c.model.id
      const id = runOp(tx, tx.state, { op: "object.duplicate", target: c.model.id, name: `${p.name} ${i + 1}`, scale: [c.size, c.size, c.size] }, "anim.crowd").out.id as string
      tx.update(id, { tags: [...tx.obj(id).tags, tag] })
      return id
    })
    const dyed = new Map<string, string>()
    if (p.dress) ids.forEach((id, i) => {
      // Las piezas que comparten colores van a juego
      const picked = new Map<string, string>(), parts = [...descendants(tx.state, id), ...skinnedBy(tx.state, id)]
      for (const [part, colors] of Object.entries(p.dress as Record<string, string[]>)) {
        const stem = tx.objects.get(part)?.name ?? part, own = parts.filter((o) => o.materials.length && (o.id === part || o.name === stem || o.name.startsWith(`${stem} `) || o.id.startsWith(`${part}.`) || o.id.startsWith(`${part}-`)))
        if (!own.length && i === 0) tx.warnings.push(`"${id}" no lleva nada que se llame "${part}": nadie cambia ese color.`)
        const set = colors.join(), color = picked.get(set) ?? colors[Math.floor(dice() * colors.length)]
        picked.set(set, color)
        for (const o of new Set(own)) {
          const key = `${o.materials[0]} ${color}`
          let made = dyed.get(key)
          if (!made) {
            // El mismo material, de otro color; si ya se hizo para otra multitud, ese
            const from = tx.materials.get(o.materials[0])!, id = `${o.materials[0].replace(/-[0-9a-f]{6}$/, "")}-${color.replace("#", "").toLowerCase()}`
            if (!tx.materials.has(id)) tx.materials.set(id, { ...from, id, name: id, color, rev: nextRev() })
            dyed.set(key, (made = id))
          }
          tx.update(o.id, { materials: [made, ...o.materials.slice(1)] })
        }
      }
    })
    ids.forEach((id, i) => {
      // A la velocidad que lo lleva a tiempo a todas partes: los pasos al lado también cuentan
      const path = simpler(routes[i].points, 0.02), long = path.reduce((s, q, n) => (n ? s + Math.hypot(q[0] - path[n - 1][0], q[1] - path[n - 1][1]) : 0), 0), [a, b] = path, yaw = b ? (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI : 0, o = tx.obj(id), up = o.t[2]
      tx.update(id, { t: [a[0], a[1], up] as Vec3, r: [0, 0, yaw], ...(o.motion ? { motion: { ...o.motion, moves: [], plays: [] } } : {}) })
      if (path.length < 2) return
      runOp(tx, tx.state, { op: "anim.walk", target: id, name: p.name, path: path.slice(1).map(([x, y]) => [x, y, up]), avoid: false, face: null, start: 0, speed: Math.max(0.05, long / ((routes[i].points.length - 1) * STEP)), bend: 0.3 }, "anim.crowd", new Set([id]))
    })

    // Ya iban andando. Y como cada uno puede ir unas décimas antes o después, a los que pasarían más justos se les busca el momento que mejor les va a los dos
    const SPAN = 9, /* Solo por dónde van: sin huesos, que aquí no hacen falta */ frames = Math.round(p.seconds / STEP) + 1, bare = partOf(tx.state, ids), objects = new Map([...bare.objects].filter(([id]) => ids.includes(id)).map(([id, { rig: _, ...o }]) => [id, { ...o, kind: "empty" as const, motion: { moves: o.motion?.moves ?? [] } }])), lane = ids.map(() => new Float64Array((frames + 2 * SPAN) * 2))
    for (let k = 0; k < frames + 2 * SPAN; k++) { const s = placesAt({ ...bare, objects }, Math.max(0, (k - SPAN) * STEP + ALREADY)); ids.forEach((id, i) => { const W = worldMatrix(s, s.objects.get(id)!); lane[i][k * 2] = W[12]; lane[i][k * 2 + 1] = W[13] }) }
    const late = ids.map(() => 0), between2 = (a: number, la: number, b: number, lb: number): number => { let d = Infinity; for (let k = 0; k < frames; k++) { const x = (k + SPAN - la) * 2, y = (k + SPAN - lb) * 2; d = Math.min(d, Math.hypot(lane[a][x] - lane[b][y], lane[a][x + 1] - lane[b][y + 1])) } return d }, room = (a: number, la: number): readonly [d: number, who: number] => { let d = Infinity, who = -1; for (let b = 0; b < ids.length; b++) if (b !== a) { const q = between2(a, la, b, late[b]); if (q < d) (d = q), (who = b) } return [d, who] }
    const now = ids.map((_, a) => room(a, 0))
    for (let n = 0; n < 4 * ids.length; n++) {
      const a = now.reduce((m, q, i) => (q[0] < now[m][0] ? i : m), 0), [d, b] = now[a]
      if (d > 1.7 * tight) break
      let best = d + 0.01, who = -1, when = 0
      for (const c of [a, b]) for (let l = -SPAN; l <= SPAN; l++) { const q = room(c, l)[0]; if (q > best) (best = q), (who = c), (when = l) }
      if (who < 0) break
      late[who] = when
      ids.forEach((_, i) => { if (i === who || now[i][1] === who || between2(i, late[i], who, when) < now[i][0]) now[i] = room(i, late[i]) })
    }
    ids.forEach((id, i) => {
      const back = ALREADY - late[i] * STEP, { motion } = tx.obj(id), sooner = <T extends { start: number; end?: number }>(l: readonly T[] | undefined): T[] => (l ?? []).map((x) => ({ ...x, start: x.start - back, ...(x.end !== undefined ? { end: x.end - back } : {}) }))
      if (motion) tx.update(id, { motion: { ...motion, ...(motion.moves ? { moves: sooner(motion.moves) } : {}), ...(motion.plays ? { plays: sooner(motion.plays) } : {}) } })
    })
    const pair = now.reduce((m, q, i) => (q[0] < now[m][0] ? i : m), 0), near = now[pair][0], where = `"${ids[pair]}" y "${ids[now[pair][1]]}"`
    if (near < 1.1 * tight) tx.warnings.push(`Dos pasan demasiado cerca, a ${r3(near)} m: ${where}. Con menos gente, más sitio u otra \`seed\`, no.`)
    return { name: p.name, count: ids.length, ids: ids.length > 12 ? [...ids.slice(0, 11), `y ${ids.length - 11} más`] : ids, seconds: p.seconds, nearest: r3(near), ...(goal ? { arrived: routes.filter((r) => r.stops !== null && r.stops <= total).length } : {}) }
  },
})
