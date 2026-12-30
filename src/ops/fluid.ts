// Líquidos: llenar un recipiente, con su forma exacta por dentro.

import { type Collider, CONTACTS, DEPTH, contactsOf } from "../cloth/collider.ts"
import { FROTHS } from "../fluid/froth.ts"
import { flowOf, toldStill, type Told } from "../core/flow.ts"
import { lazily } from "../core/lazy.ts"
import type { Motes } from "../motes/motes.ts"
import { type Mat4, type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, descendants, evaluatedMesh, isShown, worldMatrix } from "../core/doc.ts"
import type { Skin } from "../fluid/skin.ts"
import { Probe } from "../query/probe.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { type Shell, brim, levelFor, liquidOf, poolAt, shellOf } from "../mesh/vessel.ts"
import { brief } from "../core/rest.ts"

/**
 * Lo que lleva dentro un líquido: su material, de la biblioteca y con sus cambios. Los opacos de color se tragan el azul y el verde en décimas de milímetro: con
 * lo que anda la luz por la leche, todo el borde de arriba salía blanco.
 */
const frothLater = lazily(import.meta.url)<typeof import("../fluid/froth.ts")>("../fluid/froth.ts"), skinLater = lazily(import.meta.url)<typeof import("../fluid/skin.ts")>("../fluid/skin.ts"), skinsLater = lazily(import.meta.url)<typeof import("../fluid/skins.ts")>("../fluid/skins.ts"), motesLater = lazily(import.meta.url)<typeof import("../motes/motes.ts")>("../motes/motes.ts")
export const LIQUIDS: { readonly [name: string]: { readonly does: string; readonly from: string; readonly set?: Record<string, unknown> } } = {
  water: { does: "agua", from: "water" }, wine: { does: "vino tinto", from: "wine" }, milk: { does: "leche", from: "milk" }, honey: { does: "miel", from: "honey" },
  coffee: { does: "café solo", from: "wine", set: { attenuationColor: "#2a0f04", attenuationDistance: 0.004 } }, latte: { does: "café con leche", from: "milk", set: { color: "#b98a5e", subsurfaceRadius: [0.0009, 0.0005, 0.00025] } }, tea: { does: "té", from: "water", set: { attenuationColor: "#b4560f", attenuationDistance: 0.03 } },
  beer: { does: "cerveza rubia", from: "water", set: { attenuationColor: "#e2a11c", attenuationDistance: 0.05, subsurface: 1, subsurfaceRadius: 0.2 } }, lemonade: { does: "limonada turbia", from: "water", set: { attenuationColor: "#f2dc7a", attenuationDistance: 0.12, subsurface: 1, subsurfaceRadius: 0.012 } }, juice: { does: "zumo de naranja", from: "milk", set: { color: "#f8ab2a", subsurfaceRadius: [0.0012, 0.0006, 0.00015] } }, oil: { does: "aceite", from: "water", set: { ior: 1.47, attenuationColor: "#e2c238", attenuationDistance: 0.05 } },
  soup: { does: "sopa o puré", from: "milk", set: { color: "#c8641e", subsurfaceRadius: [0.0009, 0.0003, 0.00015] } },
}
/** Con esta etiqueta el trazador sabe que cede el sitio a lo sólido donde se encajan. */
export const LIQUID = "liquid"
const kinds = Object.entries(LIQUIDS).map(([k, v]) => `${k} (${v.does})`).join(", ")
export const foamParam = S.num("Espuma y burbujas: 0, ninguna; 1, la que le toca (el agua apenas la aguanta un segundo; una cerveza hace corona); 2, el doble. La miel, la sopa y el aceite no hacen.", { default: 0, min: 0, max: 5 })
/** Lo hondo que es el líquido en cada fotograma: la altura por debajo de la que está el 80 % de lo que hay. */
export const deepIn = (frames: readonly Float32Array[], low: number | null, h: number): ((f: number) => number) => {
  const all = frames.map((P) => { const z: number[] = []; for (let i = 2; i < P.length; i += 9) z.push(P[i]); if (z.length < 20 || low === null) return 0; z.sort((a, b) => a - b); return Math.max(0, z[Math.floor(z.length * 0.8)] - low) / 0.8 })
  return (f) => (all[f] > h ? all[f] : 0)
}
const carried = (m: PolyMesh, M: Mat4): PolyMesh => m.withPositions(Array.from({ length: m.nv }, (_, v) => m4.point(M, m.vert(v))).flat())
/** Pone la espuma de un líquido que se mueve: unas partículas que cuelgan de su recipiente. `into`: del mundo en que se calculó al espacio de él. Devuelve cuántas. */
export function foamed(tx: Tx, liquid: Obj, like: string, how: { frames: readonly Float32Array[]; speeds: readonly Float32Array[]; h: number; walls: Collider | null; box: { min: Vec3; max: Vec3 }; /** Lo hondo que es el líquido en cada fotograma, y qué parte del movimiento ha pasado. */ deep: (f: number) => number; down: (f: number) => readonly [number, number, number]; into: Mat4; start: number; fps: number; amount: number; rest?: { z: number; part: (f: number) => number } }): Record<string, unknown> {
  const name = `espuma de ${liquid.id}`
  for (const o of [...tx.objects.values()]) if (o.name === name || o.name === `corona de ${liquid.id}`) tx.remove(o.id)
  const kind = FROTHS[like]
  if (!how.amount) return {}
  if (!kind) { tx.warnings.push(`${LIQUIDS[like].does[0].toUpperCase()}${LIQUIDS[like].does.slice(1)} no hace espuma.`); return {} }
  const told: Record<string, unknown> = {}
  if (kind.head) {
    // La corona: la misma piel que el líquido, a su medida
    const { thick, lasts } = kind.head, deepest = Math.max(...how.frames.map((_, f) => how.deep(f))), most = Math.min(0.06, thick * deepest * how.amount), fine = Math.max(0.0012, Math.min(0.5 * how.h, most / 5)), wall = how.walls, tmp = new Float64Array(6 * CONTACTS)
    const thickAt = (f: number): number => { const t = f / how.fps, made = Math.min(1, how.deep(f) / Math.max(1e-9, 0.92 * deepest)), begun = how.frames.findIndex((_, q) => how.deep(q) > 0.05 * deepest) / how.fps; return most * made ** 1.3 * Math.min(1, (t - begun) / 0.4) * Math.exp(-Math.max(0, t - begun) / lasts) }
    // Dentro del vaso: desde el centro del líquido se llega sin cruzar una pared
    const end = how.frames[how.frames.length - 1], mid: Vec3 = [0, 0, 0], sight = wall ? new Probe(Float32Array.from(wall.tri), new Float32Array(wall.tri.length)) : null
    for (let i = 0; i < end.length; i++) mid[i % 3] += (3 * end[i]) / end.length
    const points = frothLater().headOf({ frames: how.frames, h: how.h, spacing: fine, thick: thickAt, down: how.down, ...(how.rest ? { rest: how.rest } : {}), inside: (x, y, z) => { if (!wall || !sight) return true; const d: Vec3 = [x - mid[0], y - mid[1], 0], l = Math.hypot(d[0], d[1]); if (l > 1e-9 && sight.cast([mid[0], mid[1], z], [d[0] / l, d[1] / l, 0], l + 0.3 * fine)) return false; return contactsOf(wall, x, y, z, 0.4 * fine, tmp, 0) === 0 || DEPTH[0] > 0.3 * fine } })
    const skins = skinsLater().skinsOf(skinLater().mouldOf(how.box.min, how.box.max, 2 * fine, wall), points), local = skins.map((s) => carried(meshFrom(s), how.into)), first = local.findIndex((m) => m.nf > 0)
    if (first >= 0) {
      const mat = `corona de ${LIQUIDS[like].does}`, film = flowOf(local, { start: how.start, fps: how.fps, region: "surface" })
      if (!tx.materials.has(mat)) runOp(tx, tx.state, { op: "material.create", name: mat, color: kind.color, roughness: 0.6, subsurface: 0.7, subsurfaceRadius: [0.004, 0.003, 0.0018], layers: [{ name: "burbujas", mask: { cells: { size: 0.0016 } }, set: { height: 0.00035 } }, { name: "ojos", mask: { cells: { mode: "dots", size: 0.006, radius: 0.28, vary: 0.8, soft: 0.6, seed: 4 } }, set: { height: -0.0006 }, amount: 0.8 }] }, `el material «${mat}»`, new Set())
      const o = tx.add({ name: `corona de ${liquid.id}`, mesh: local[local.length - 1], parent: liquid.parent, materials: [tx.material(mat).id], smooth: 180 })
      tx.update(o.id, { flow: film })
      told.head = { id: o.id, thick: r3(thickAt(how.frames.length - 1)) }
    }
  }
  const size = Math.min(kind.head ? 0.0022 : 0.005, 0.3 * how.h), out = frothLater().froth({ ...how, walls: how.walls ? Float32Array.from(how.walls.tri) : null, like: kind, size, most: Math.round(9000 * Math.min(1, how.amount)), seed: 3 })
  if (!out && told.head) return told
  if (!out) { tx.warnings.push("Se mueve tan despacio que no coge aire: no sale espuma. Échalo desde más alto o muévelo con más fuerza."); return {} }
  const { into } = how, k = v3.len([into[0], into[1], into[2]]), legs = out.legs
  for (let i = 0; i < legs.length; i += 8) { const p = m4.point(into, [legs[i + 1], legs[i + 2], legs[i + 3]]), v = m4.dir(into, [legs[i + 4], legs[i + 5], legs[i + 6]]); legs.set([...p, ...v], i + 1) }
  const mat = `espuma de ${LIQUIDS[like].does}`
  if (!tx.materials.has(mat)) runOp(tx, tx.state, { op: "material.create", name: mat, color: kind.color, roughness: 0.25, opacity: kind.opacity }, `el material «${mat}»`, new Set())
  const motes: Motes = { kind: "own", own: frothLater().bubble(), slots: 1, size: size * k, flat: false, drag: 1e-3, fall: 0, wind: [0, 0, 0], gust: 0, swirl: 0, eddy: 1, sway: 0, beat: 1, spin: 0, streak: 0, fade: [0.03, 0.12], tones: 1, shade: "cool", seed: 3, loop: 0, main: out.count, born: out.born, legs }
  const over = motesLater().planOf(motes).over, flow: Told = { start: how.start, end: Math.round((how.start + over) * 1e6) / 1e6, pace: [[0, 1]], motes }
  const o = tx.add({ name, kind: "particles", mesh: toldStill(flow), materials: [tx.material(mat).id], smooth: 180, parent: liquid.parent })
  tx.update(o.id, { flow })
  return { ...told, foam: { id: o.id, bubbles: out.count, top: out.top } }
}
/** El material de un líquido, creado la primera vez. */
export function liquidMaterial(tx: Tx, like: string): string {
  const { from, set, does } = LIQUIDS[like], name = does
  if (!tx.materials.has(name)) runOp(tx, tx.state, { op: "material.create", name, preset: from, ...set }, `el material «${name}»`, new Set())
  return name
}

/** Dónde da lo que cae desde arriba en un punto: el triángulo y su altura. */
function under({ P, T }: Shell, x: number, y: number): { tri: number; z: number } | null {
  let best: { tri: number; z: number } | null = null
  for (let i = 0; i < T.length; i += 3) {
    const [a, b, c] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3], d = (P[b] - P[a]) * (P[c + 1] - P[a + 1]) - (P[b + 1] - P[a + 1]) * (P[c] - P[a])
    if (Math.abs(d) < 1e-18) continue
    const u = ((x - P[a]) * (P[c + 1] - P[a + 1]) - (y - P[a + 1]) * (P[c] - P[a])) / d, v = ((P[b] - P[a]) * (y - P[a + 1]) - (P[b + 1] - P[a + 1]) * (x - P[a])) / d
    if (u < 0 || v < 0 || u + v > 1) continue
    const z = P[a + 2] + u * (P[b + 2] - P[a + 2]) + v * (P[c + 2] - P[a + 2])
    if (!best || z > best.z) best = { tri: i / 3, z }
  }
  return best
}

/** El hueco de un recipiente: sus paredes en el mundo, por dónde se entra y entre qué alturas aguanta algo. */
export function hollowOf(tx: Pick<Tx, "state">, root: Obj, spot: readonly number[] | undefined, path: string): { shell: Shell; tri: number; low: number; top: number; lo: number[]; hi: number[] } {
  const parts = [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && o.mesh?.nf && isShown(tx.state, o) && !o.tags.includes(LIQUID)), P: number[] = []
  if (!parts.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path })
  for (const o of parts) { const t = trianglesOf(evaluatedMesh(o), 180).positions, W = worldMatrix(tx.state, o), flip = m4.det3(W) < 0; for (let i = 0; i < t.length; i += 9) for (const c of flip ? [0, 6, 3] : [0, 3, 6]) P.push(...m4.point(W, [t[i + c], t[i + c + 1], t[i + c + 2]])) }
  const shell = shellOf(P), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < P.length; i++) (lo[i % 3] = Math.min(lo[i % 3], P[i])), (hi[i % 3] = Math.max(hi[i % 3], P[i]))
  const tall = hi[2] - lo[2], mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], N = 11, spots: (readonly number[])[] = spot ? [spot] : [mid, ...Array.from({ length: N * N }, (_, i) => [lo[0] + (((i % N) + 0.5) / N) * (hi[0] - lo[0]), lo[1] + ((Math.floor(i / N) + 0.5) / N) * (hi[1] - lo[1])]).sort((a, b) => Math.hypot(a[0] - mid[0], a[1] - mid[1]) - Math.hypot(b[0] - mid[0], b[1] - mid[1]))]
  // El primer hueco que aguanta algo, empezando por el centro
  let found: { tri: number; low: number; top: number } | null = null
  for (const [x, y] of spots) {
    const hit = under(shell, x, y)
    if (!hit || !poolAt(shell, hit.tri, hit.z + 0.02 * tall)) continue
    const top = brim(shell, hit.tri, hit.z + 0.02 * tall, hi[2] + 1e-6 * tall)
    if (top - hit.z > 0.03 * tall) { found = { tri: hit.tri, low: lowest(shell, hit.tri, top), top }; break }
  }
  if (!found) throw new KultureError("no_effect", `En "${root.id}" no se puede echar nada${spot ? " por ahí" : ""}: no tiene un hueco abierto por arriba que lo aguante.`, { path: spot ? "at" : path, hint: shell.closed ? "Tiene que ser hueco por dentro: un torno con pared (mesh.lathe), o mesh.solidify. Y estar de pie." : "Su malla tiene agujeros por debajo del borde: ciérralos con mesh.fill." })
  return { shell, ...found, lo, hi }
}

defineOp({
  name: "fluid.fill",
  label: "Llenar",
  summary: `Llena un vaso, una taza, un cuenco, una botella o una piscina hasta donde se diga, con la forma exacta de sus paredes por dentro y su menisco, sin simular nada: ${kinds}. El recipiente tiene que tener hueco y estar abierto por arriba. El líquido va con él si se mueve.`,
  params: {
    in: S.ref("El recipiente: una malla o un grupo."),
    like: S.enum(Object.keys(LIQUIDS), `Qué líquido: ${kinds}.`, { default: "water" }),
    level: S.num("Hasta dónde, en partes de lo que cabe de alto: 0.5 medio vaso, 1 a ras del borde.", { optional: true, min: 0.01, max: 1 }),
    volume: S.num("En vez de `level`: cuántos litros.", { optional: true, min: 1e-6 }),
    at: S.vec2("Por dónde se echa, [x, y] en el mundo, si tiene varios huecos. Por defecto, en el centro.", { optional: true }),
    material: S.mat("Otro material.", { optional: true }), name: S.str("Nombre.", { optional: true }),
  },
  examples: [{ in: "copa", like: "wine", level: 0.45 }, { in: "taza", like: "coffee" }, { in: "botella", volume: 0.5 }],
  run(tx, p) {
    if (p.level !== undefined && p.volume !== undefined) throw new KultureError("bad_params", "`level` y `volume` dicen lo mismo de dos maneras: pon uno.", { path: "volume" })
    const root = tx.obj(p.in), { shell, tri, low, top } = hollowOf(tx, root, p.at, "in")
    const most = poolAt(shell, tri, top)!.volume, litres = p.volume !== undefined ? p.volume / 1000 : null
    if (litres !== null && litres > most * 1.0001) throw new KultureError("bad_params", `En "${root.id}" caben ${r3(most * 1000)} litros.`, { path: "volume", received: p.volume })
    const level = litres !== null ? levelFor(shell, tri, low, top, litres) : low + (p.level ?? 0.8) * (top - low), pool = poolAt(shell, tri, level)
    if (!pool) throw new KultureError("no_effect", "Con tan poco no se llega a mojar el fondo.", { path: "level" })
    const across = Math.sqrt(Math.abs(pool.loops.reduce((s, l) => s + l.reduce((a, i, k) => { const j = l[(k + 1) % l.length]; return a + (pool.P[i * 3] * pool.P[j * 3 + 1] - pool.P[i * 3 + 1] * pool.P[j * 3]) / 2 }, 0), 0)))
    // El menisco mide un par de milímetros, sea el recipiente el que sea; en una piscina no se ve
    const climb = Math.min(0.0016, 0.03 * across, Math.max(0, top - level) * 0.5 + 2e-4), mesh = liquidOf(pool, level, Math.min(2e-4, 2e-3 * across), climb), at: Vec3 = [0, 1, 2].map((c) => { let a = Infinity, b = -Infinity; for (let i = c; i < pool.P.length; i += 3) (a = Math.min(a, pool.P[i])), (b = Math.max(b, pool.P[i])); return c === 2 ? a : (a + b) / 2 }) as Vec3
    const material = p.material ?? liquidMaterial(tx, p.like), o: Obj = tx.add({ name: p.name ?? LIQUIDS[p.like].does, mesh: mesh.withPositions(Array.from(mesh.P, (v, i) => v - at[i % 3])), t: at, materials: [tx.material(material).id], smooth: 60, tags: [LIQUID] })
    runOp(tx, tx.state, { op: "object.parent", target: o.id, parent: root.id }, "va con su recipiente", new Set())
    tx.focus(o.id)
    return { id: o.id, in: root.id, litres: r3(pool.volume * 1000), level: Math.round(((level - low) / (top - low)) * 100) / 100, surface: r3(level), holds: r3(most * 1000) }
  },
})
/** Lo más hondo del hueco. */
function lowest(shell: Shell, tri: number, top: number): number {
  const p = poolAt(shell, tri, top)!
  let z = Infinity
  for (let i = 2; i < p.P.length; i += 3) z = Math.min(z, p.P[i])
  return z
}

// ------------------------------------------------------------------ lo común de los que se mueven

/** Lo espeso que es cada uno, en m²/s. */
export const THICK: { readonly [name: string]: number } = { oil: 8e-5, honey: 4e-3, soup: 4e-4, milk: 2e-6 }
/** La superficie de un fotograma, como malla. */
export const meshFrom = ({ P, Q }: Skin): PolyMesh => { const n = Q.length / 4; return new PolyMesh(Array.from(P), Array.from({ length: n + 1 }, (_, i) => i * 4), Array.from(Q), new Array(n).fill(1), new Array(n).fill(0), ["", "surface"]) }
export type Hollow = ReturnType<typeof hollowOf>
/** Cuántas partículas han acabado dentro del recipiente. */
export function inside(P: Float32Array, { low, top, lo, hi }: Hollow, mid: Vec3): number {
  let n = 0
  for (let q = 0; q < P.length; q += 3) if (P[q + 2] > low - 1e-3 && P[q + 2] < top && Math.abs(P[q] - mid[0]) < (hi[0] - lo[0]) / 2 && Math.abs(P[q + 1] - mid[1]) < (hi[1] - lo[1]) / 2) n++
  return n
}
/** Desde dónde se mira y contra qué, para no salirse de un recipiente: el medio de su líquido a esa altura, y sus paredes. */
const seen = brief<object, { mid: Vec3; probe: Probe } | null>()
function within({ shell, tri }: Hollow, flat: number): { mid: Vec3; probe: Probe } | null {
  let got = seen.get(shell)
  if (got === undefined) {
    const pool = poolAt(shell, tri, flat), mid: Vec3 = [0, 0, flat], loop = pool?.loops[0]
    if (loop) for (const i of loop) for (const c of [0, 1]) mid[c] += pool!.P[i * 3 + c] / loop.length
    seen.set(shell, (got = loop ? { mid, probe: new Probe(Array.from(shell.T, (i) => [shell.P[i * 3], shell.P[i * 3 + 1], shell.P[i * 3 + 2]]).flat(), new Float32Array(shell.T.length * 3)) } : null))
  }
  return got
}
/** La superficie, `w` partes de camino a su nivel de reposo. Solo lo de arriba: las paredes se quedan, y la orilla sube y baja pegada a ellas. */
export function levelled(m: PolyMesh, flat: number, w: number, reach: number, hollow: Hollow): PolyMesh {
  const { lo, hi } = hollow, up = new Float64Array(m.nv), P = Array.from(m.P), room = within(hollow, flat), into = 2e-4
  for (let f = 0; f < m.nf; f++) { const v = m.face(f), a = m.vert(v[0]), n = v3.cross(v3.sub(m.vert(v[1]), a), v3.sub(m.vert(v[2]), a)); for (const i of v) up[i] += n[2] }
  /** Hasta la pared, en horizontal, hacia donde está un punto. */
  const wall = (x: number, y: number, z: number): { to: number; own: number; d: Vec3 } | null => { const { mid, probe } = room!, d: Vec3 = [x - mid[0], y - mid[1], 0], own = v3.len(d); if (own < 1e-6) return null; const u = v3.scale(d, 1 / own), hit = probe.cast([mid[0], mid[1], z], u, own + reach); return { to: hit ? hit.t : Infinity, own, d: u } }
  for (let v = 0; v < m.nv; v++) {
    const [x, y, z] = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]
    if (!((up[v] > 0 || z > flat) && Math.abs(z - flat) < reach && x > lo[0] && x < hi[0] && y > lo[1] && y < hi[1])) continue
    const next = z + (flat - z) * w, was = room && wall(x, y, z)
    P[v * 3 + 2] = next
    if (!was) continue
    const now = wall(x, y, next)!, touches = Math.abs(was.own - was.to) < 6 * into
    // La orilla va a donde esté la pared a esa altura; lo demás, como mucho, hasta ella
    if (Number.isFinite(now.to) && was.own < was.to + 6 * into && (touches || now.own > now.to)) { const k = now.to + into; P[v * 3] = room!.mid[0] + now.d[0] * k; P[v * 3 + 1] = room!.mid[1] + now.d[1] * k }
  }
  return m.withPositions(P)
}
