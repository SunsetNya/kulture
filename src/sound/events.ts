// Lo que suena solo al moverse las cosas: cada vez que un pie pisa y cada golpe de lo que cae o choca, con su fuerza y de qué está hecho.
// Se saca de mirar la escena en el tiempo, así que si cambia la animación cambian los ruidos.

import { type Vec3, boxCenter, boxSize, boxValid, m4, v3 } from "../math/vec.ts"
import { type Material, type Obj, type State, descendants, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { isMoving } from "../core/motion.ts"
import { spaceIn, stateAtTime } from "../core/time.ts"
import { feetOf } from "../rig/plant.ts"
import { solesOf } from "../rig/play.ts"
import { tall } from "../rig/rig.ts"

export type Event = { readonly t: number; readonly kind: "step" | "hit"; readonly of: string; readonly stuff: string; readonly size: number; readonly gain: number; readonly at: Vec3 }

const NAMES: readonly (readonly [RegExp, string])[] = [
  [/nieve|snow/, "snow"], [/c[eé]sped|hierba|grass|leaves|hojas|heno|straw|hay/, "grass"], [/tierra|arena|barro|dirt|sand|mud|soil|gravel|grava|ground/, "earth"],
  [/alfombra|tela|carpet|fabric|cloth|cotton|wool|linen|velvet|denim|cuero|leather|cojin|cojín|pillow|piel|skin/, "cloth"], [/madera|wood|roble|oak|pino|pine|nogal|walnut|parquet|corcho|cork|cardboard|cart[oó]n/, "wood"],
  [/cer[aá]mica|ceramic|porcelana|porcelain|azulejo|tile|terracotta|loza|clay/, "ceramic"], [/vidrio|glass|cristal|crystal|ice|hielo/, "glass"], [/piedra|stone|m[aá]rmol|marble|granito|granite|hormig[oó]n|concrete|cemento|ladrillo|brick|asfalto|asphalt|yeso|plaster|rock|roca/, "stone"],
  [/metal|acero|steel|hierro|iron|oro|gold|plata|silver|cobre|copper|lat[oó]n|brass|bronce|bronze|alumin|chrome|cromo/, "metal"], [/pl[aá]stico|plastic|goma|rubber|vinilo|vinyl/, "plastic"],
]
/** De qué suena un material: por su receta, por su nombre o por cómo es. */
export function stuffOf(m: Material | undefined): string {
  if (!m) return "wood"
  for (const name of [m.preset, m.name]) if (name) { const hit = NAMES.find(([re]) => re.test(name.toLowerCase())); if (hit) return hit[1] }
  return m.metallic > 0.5 ? "metal" : (m.transmission ?? 0) > 0.5 ? "glass" : m.roughness < 0.35 ? "plastic" : "wood"
}
/** El material que más se ve de un objeto. */
function mainly(state: State, o: Obj): Material | undefined {
  const count = new Map<number, number>()
  if (o.mesh && o.materials.length > 1) for (let f = 0; f < o.mesh.nf; f += Math.max(1, o.mesh.nf >> 9)) { const m = o.mesh.FM[f]; count.set(m, (count.get(m) ?? 0) + 1) }
  const slot = [...count].reduce((a, b) => (b[1] > a[1] ? b : a), [0, 0] as [number, number])[0]
  return state.materials.get(o.materials[slot] ?? o.materials[0] ?? "")
}

const RATE = 60
const found = new WeakMap<State, Map<string, Event[]>>()
/** Todo lo que suena solo de un segundo a otro, en orden. `of`: de quién; null, de todos. `stuff`: el suelo, si no hay ninguno que mirar. */
export function eventsIn(state: State, from: number, to: number, { steps, hits, of, stuff = "wood" }: { readonly steps: boolean; readonly hits: boolean; readonly of: readonly string[] | null; readonly stuff?: string }): Event[] {
  const key = JSON.stringify([from, to, steps, hits, of, stuff]), known = found.get(state) ?? new Map<string, Event[]>(), done = known.get(key)
  if (done) return done
  const wanted = (o: Obj): boolean => !of || of.includes(o.id), walkers = steps ? [...state.objects.values()].filter((o) => o.rig && isMoving(o) && wanted(o) && feetOf(o.rig).length) : []
  const mine = (o: Obj): Obj[] => [o, ...descendants(state, o.id)].filter((x) => x.kind === "mesh" && x.mesh && isShown(state, x) && !x.skin)
  const movers = hits ? [...state.objects.values()].filter((o) => !o.rig && !o.skin && !o.light && !o.camera && isMoving(o) && wanted(o) && mine(o).length) : []
  // De cada grupo que se mueve, la pieza mayor: su centro dice cómo va todo
  const bulk = (o: Obj): number => { const b = worldBox(state, o); return boxValid(b) ? Math.max(...boxSize(b)) : 0 }, bodies = movers.map((o) => mine(o).reduce((a, x) => (bulk(x) > bulk(a) ? x : a)))
  // Un poco antes de empezar, para saber de dónde venía cada cosa
  const start = Math.max(0, from - 0.1), n = Math.ceil((to - start) * RATE) + 1, feet = walkers.map((o) => feetOf(o.rig!).map((bone) => ({ bone, at: [] as Vec3[], low: [] as number[] }))), paths = movers.map(() => [] as Vec3[])
  for (let k = 0; k < n; k++) {
    const s = stateAtTime(state, start + k / RATE)
    walkers.forEach((o, w) => {
      const now = s.objects.get(o.id)!, rig = now.rig!
      for (const f of feet[w]) {
        const F = spaceIn(s, { on: o.id, bone: f.bone, at: [0, 0, 0] })!, P = solesOf(rig, rig.bones.findIndex((b) => b.name === f.bone)).map((p) => m4.point(F, p))
        f.at.push(v3.scale(P.reduce((a, p) => v3.add(a, p), [0, 0, 0] as Vec3), 1 / P.length))
        f.low.push(Math.min(...P.map((p) => p[2])))
      }
    })
    bodies.forEach((o, w) => paths[w].push(boxCenter(worldBox(s, s.objects.get(o.id)!))))
  }
  const out: Event[] = [], floors = steps && walkers.length ? [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && !o.skin && isShown(state, o) && !isMoving(o)).map((o) => ({ o, b: worldBox(state, o) })) : []
  /** Lo que se pisa en un punto: lo que tenga su parte de arriba más cerca. */
  const under = (p: Vec3, slack: number): string => {
    let best: Obj | null = null, gap = Infinity
    for (const { o, b } of floors) {
      if (p[0] < b.min[0] - 0.02 || p[0] > b.max[0] + 0.02 || p[1] < b.min[1] - 0.02 || p[1] > b.max[1] + 0.02 || p[2] < b.min[2] - slack || p[2] > b.max[2] + slack) continue
      const d = Math.abs(b.max[2] - p[2])
      if (d < gap) (gap = d), (best = o)
    }
    return best ? stuffOf(mainly(state, best)) : stuff
  }
  walkers.forEach((o, w) => {
    const M = worldMatrix(state, o), size = tall(o.rig!) * v3.len(m4.dir(M, [0, 0, 1])), k = size / 1.7
    for (const { at, low } of feet[w]) {
      // Suena cuando deja de bajar, si antes se había levantado
      let top = low[0]
      for (let i = 2; i + 2 < n; i++) {
        top = Math.max(top, low[i])
        const down = Math.max(low[i - 2] - low[i - 1], low[i - 1] - low[i]) * RATE, next = (low[i] - low[i + 2]) * 0.5 * RATE
        if (top - low[i] < 0.012 * k || down < 0.12 * k ** 0.5 || Math.abs(next) > 0.3 * down || next > 0.08 * k) continue
        // El pie que pasa también baja hasta casi rozar el suelo. Si en el rato que dura una pisada baja más que ahí, todavía no pisaba
        if (Math.min(...low.slice(i, i + 1 + Math.round(0.3 * RATE))) < low[i] - 0.011 * k) continue
        const t = start + i / RATE, p: Vec3 = [at[i][0], at[i][1], low[i]]
        top = low[i]
        if (t >= from && t <= to) out.push({ t, kind: "step", of: o.id, stuff: under(p, 0.05 * k), size: 0.2 * k, gain: 20 * Math.log10(Math.min(1.6, Math.max(0.2, down / (0.55 * k ** 0.5)))), at: p })
      }
    }
  })
  movers.forEach((o, w) => {
    const P = paths[w], size = Math.max(0.01, bulk(bodies[w])), stuffed = stuffOf(mainly(state, bodies[w])), k = Math.min(1, Math.max(0.15, size)) ** 0.5
    const V = P.slice(1).map((p, i) => v3.scale(v3.sub(p, P[i]), RATE)), J = V.slice(1).map((v, i) => v3.len(v3.sub(v, V[i]))), held = (o.motion?.moves ?? []).filter((m) => m.held)
    let last = -1
    for (let i = 1; i + 1 < J.length; i++) {
      // Un golpe es un cambio de golpe: antes y después va seguido
      const t = start + (i + 1) / RATE, was = v3.len(V[i])
      if (J[i] < 0.5 * k || was < 0.35 * k || J[i] < 0.35 * was || J[i] < J[i - 1] || J[i] <= J[i + 1] || t - last < 0.045 || t < from || t > to) continue
      if (Math.max(J[i - 3] ?? 0, J[i + 3] ?? 0) > 0.6 * J[i] || held.some((m) => t > m.start - 0.05 && t < m.end + 0.05)) continue
      last = t
      out.push({ t, kind: "hit", of: o.id, stuff: stuffed, size, gain: 20 * Math.log10(Math.min(1.5, Math.max(0.08, J[i] / 3.5))) + Math.max(-9, Math.min(5, 3 * Math.log2(size / 0.3))), at: P[i + 1] })
    }
  })
  out.sort((a, b) => a.t - b.t)
  known.set(key, out)
  found.set(state, known)
  return out
}
