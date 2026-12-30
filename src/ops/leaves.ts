// Qué es lo que se abre de una cosa. Se dice «abre la puerta» y la puerta es un marco con su hoja, sus bisagras y sus manillas; «abre la cómoda», y la
// cómoda son cuatro cajones y dos puertas. Aquí se decide cuál, de qué lado tiene la bisagra, qué va con ella (el pomo que está a su lado y no
// cuelga de ella) y hacia dónde puede girar sin chocar.

import { type Box, type Vec3, boxCenter, boxSize, boxValid, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { Probe } from "../query/probe.ts"
import { wholeBox } from "./motion.ts"

const LEAF = /^(hoja|puerta|puertecilla|portezuela|ventana|contraventana|door|leaf|shutter)\b/i, DRAWER = /^(caj[oó]n|gaveta|drawer)\b/i, FRAME = /jamba|marco|dintel|tapajuntas|cerco|frame|jamb/i, HINGE = /bisagra|gozne|hinge/i, KNOB = /mango|empu[nñ]adura|tirador|manija|manilla|pomo|picaporte|roseta|cerradura|handle|grip|knob/i
const has = (o: Obj, re: RegExp): boolean => re.test(o.id) || re.test(o.name)
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
const within = (state: State, o: Obj): Obj[] => [o, ...descendants(state, o.id)]
const shown = (state: State, list: readonly Obj[]): Obj[] => list.filter((x) => x.kind === "mesh" && !!x.mesh && isShown(state, x))

/** Lo que se abre de una cosa: ella misma o, si es un mueble o una puerta con su marco, sus cajones y sus hojas. */
export function openings(state: State, o: Obj): Obj[] {
  const out: Obj[] = [], see = (x: Obj): void => {
    for (const c of state.objects.values()) if (c.parent === x.id) { if ((has(c, LEAF) || has(c, DRAWER)) && !KNOB.test(c.id) && shown(state, within(state, c)).length) out.push(c); else see(c) }
  }
  see(o)
  // Un grupo que ya es la hoja, con su tablero y su pomo dentro: va entero
  if (out.length === 1 && has(o, LEAF) && !descendants(state, o.id).some((x) => has(x, FRAME))) return []
  return out
}
/** ¿Lo ha abierto alguien antes de ese segundo, y sigue abierto? */
export const isOpened = (o: Obj, t: number): boolean => { const all = (o.motion?.moves ?? []).filter((m) => /\/mover$/.test(m.name) && m.end <= t + 1e-6); return all.length % 2 === 1 }

/** Lo que va con una hoja aunque no cuelgue de ella: el pomo y las bisagras que tiene pegados. El pomo del cajón de al lado, no: es de quien lo tiene más cerca. */
export function matesOf(state: State, o: Obj): Obj[] {
  if (!o.parent) return []
  const mine = within(state, o), own = new Set(mine.map((x) => x.id)), b = wholeBox(state, o), thick = 0.06 + Math.min(...boxSize(b)), haft = mine.some((x) => x !== o && KNOB.test(x.id))
  const beside = [...state.objects.values()].filter((x) => x.parent === o.parent && !own.has(x.id)), others = beside.filter((x) => !KNOB.test(x.id) && !HINGE.test(x.id)).map((x) => wholeBox(state, x)).filter(boxValid)
  const far = (c: Vec3, q: Box): number => v3.len([0, 1, 2].map((k) => Math.max(q.min[k] - c[k], 0, c[k] - q.max[k])) as unknown as Vec3)
  return beside.filter((x) => (HINGE.test(x.id) || (KNOB.test(x.id) && !haft)) && (() => { const c = boxCenter(wholeBox(state, x)); return [0, 1, 2].every((k) => c[k] > b.min[k] - thick && c[k] < b.max[k] + thick) && (HINGE.test(x.id) || others.every((q) => far(c, q) > far(c, b) - 1e-4)) })())
}
/** Sus tiradores: los que cuelgan de ella y los de al lado. */
export const knobsOf = (state: State, o: Obj, mates: readonly Obj[]): Obj[] => [...within(state, o).slice(1), ...mates].filter((x) => x.kind === "mesh" && !!x.mesh && isShown(state, x) && KNOB.test(x.id) && !/roseta|cerradura/i.test(x.id))

/** Por qué lado gira una hoja, si se ve: donde tiene las bisagras o donde tiene su propio origen, en el canto. `c`: su centro; `wide`: a lo ancho. */
export function hingeOf(state: State, o: Obj, mates: readonly Obj[], c: Vec3, wide: Vec3, w: number, thin: Vec3, d: number): { at: Vec3; /** Hacia qué lado de `thin` se abre, si se nota; 0 si no. */ opens: number } | null {
  const pins = [...within(state, o), ...mates].filter((x) => HINGE.test(x.id) && x.kind === "mesh"), own = m4.point(worldMatrix(state, o), [0, 0, 0]), spots = [...(pins.length ? [v3.scale(pins.map((x) => boxCenter(worldBox(state, x))).reduce((a, b) => v3.add(a, b)), 1 / pins.length)] : []), own]
  const at = spots.find((p) => Math.abs(Math.abs(v3.dot(v3.sub(p, c), wide)) - w / 2) < 0.08 * w)
  if (!at) return null
  const off = v3.dot(v3.sub(at, c), thin)
  return { at: flat(at), opens: Math.abs(off) > 0.3 * d ? Math.sign(off) : 0 }
}

/** ¿Puede una hoja girar 90° alrededor de `H` hacia ese lado sin dar con nada? `out`: de la bisagra al otro canto; `way`: hacia dónde va. */
export function swings(state: State, H: Vec3, out: Vec3, way: Vec3, far: number, z: readonly [number, number], skip: ReadonlySet<string>): boolean {
  const near = [...state.objects.values()].filter((m) => { if (m.kind !== "mesh" || !m.mesh || skip.has(m.id) || m.skin || !isShown(state, m)) return false; const b = worldBox(state, m); return b.max[2] > z[0] && b.min[2] < z[1] && Math.hypot(Math.max(b.min[0] - H[0], 0, H[0] - b.max[0]), Math.max(b.min[1] - H[1], 0, H[1] - b.max[1])) < far })
  if (!near.length) return true
  const P: number[] = []
  for (const m of near) { const { positions: q } = shownTriangles(m), M = worldMatrix(state, m); for (let i = 0; i < q.length; i += 3) P.push(...m4.point(M, [q[i], q[i + 1], q[i + 2]])) }
  const probe = new Probe(P, new Float32Array(P.length)).many(), high = z[1] - z[0]
  for (const deg of [14, 32, 50, 66, 80]) for (const u of [0.14, 0.35, 0.6, 0.86]) {
    const a = (deg * Math.PI) / 180, d = v3.add(v3.scale(out, Math.cos(a)), v3.scale(way, Math.sin(a)))
    if (probe.cast(v3.add([H[0], H[1], z[0] + u * high], v3.scale(d, 0.14 * far)), d, 0.82 * far)) return false
  }
  return true
}

/** Qué hay que mover cuando se dice `o`. `here`: desde dónde; `t`: en qué segundo. `rest`: lo demás que se abre de esa misma cosa. */
export function partToMove(state: State, o: Obj, what: "open" | "close", here: Vec3, t: number, size: number): { o: Obj; rest: Obj[] } {
  const all = openings(state, o)
  if (!all.length) return { o, rest: [] }
  // Lo que se cierra es lo que está abierto; lo que se abre, lo que está cerrado y queda más a mano: a la altura de la cadera y delante
  const some = all.filter((x) => isOpened(state.objects.get(x.id)!, t) === (what === "close"))
  if (!some.length) throw new KultureError("no_effect", what === "close" ? `De "${o.id}" no hay nada abierto.` : `De "${o.id}" ya está todo abierto.`, { path: "target", hint: `Lo que se abre: ${all.map((x) => x.id).slice(0, 12).join(", ")}.` })
  const cost = (x: Obj): number => { const c = boxCenter(wholeBox(state, x)); return v3.dist(flat(c), flat(here)) + 1.2 * Math.abs(c[2] - here[2] - 0.55 * size) }
  const last = (x: Obj): number => Math.max(0, ...(x.motion?.moves ?? []).filter((m) => /\/mover$/.test(m.name) && m.end <= t + 1e-6).map((m) => m.end))
  const best = some.reduce((a, b) => (what === "close" ? last(b) > last(a) : cost(b) < cost(a)) ? b : a)
  return { o: best, rest: all.filter((x) => x.id !== best.id) }
}

/** ¿Es algo que se saca como un cajón? Si no lo parece, dice por qué no se abre. */
export function checkDrawer(state: State, o: Obj, knobs: number, d: { readonly w: number; readonly d: number; readonly low: number; readonly high: number }, size: number, told: boolean): void {
  const kin = o.parent !== null && o.parent !== undefined && [...state.objects.values()].some((x) => x.parent === o.parent && x.id !== o.id && x.kind === "mesh")
  if (d.w > 1.3 * size || d.d > 1.3 * size) throw new KultureError("bad_params", `"${o.id}" mide ${d.w.toFixed(2)} × ${d.d.toFixed(2)} m: ni es una hoja que gire ni un cajón que se saque.`, { path: "target", hint: "Di la pieza que se abre: la hoja, el cajón. Para mover algo por el suelo: do: \"push\"." })
  if (!knobs && !told && !kin && !has(o, DRAWER)) throw new KultureError("bad_params", `No veo qué se abre en "${o.id}": no es fina como una hoja, ni tiene tirador, ni es una pieza de un mueble.`, { path: "target", hint: "Si es un cajón, di cuánto sale (`distance`) o llámalo «cajon». Para moverla por el suelo: do: \"push\"." })
}
export { has as named, LEAF }
